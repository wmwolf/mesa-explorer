"""Variables: quantities built from columns. Run with the other tests:

    python3 -m unittest discover prototype/tests
"""

import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
from mesa_script import (  # noqa: E402
    build_script,
    check_variables,
    parse_expression,
    to_mathtext,
    translate,
)
from test_mesa_script import METADATA, plt, run, spec  # noqa: E402

try:
    import numpy as np
except ImportError:
    np = None


def code(expression, variables=(), arrays=None):
    """An expression as script code for a history file, and whether it is a column."""
    tree, quoted = parse_expression(expression)
    arrays = arrays or dict.fromkeys(variables, True)
    return translate(tree, quoted, "history", set(variables), arrays, set())


def with_variables(plot, *definitions):
    plot["variables"] = [{"name": n, "expression": e} for n, e in definitions]
    return plot


class TranslationTest(unittest.TestCase):
    def test_columns_operators_and_indexing(self):
        self.assertEqual(code("mass[0] - mass"), ("history.mass[0] - history.mass", True))
        self.assertEqual(code("10^log_L")[0], "10 ** history.log_L")  # ^ means power
        self.assertEqual(code("log_L[-1]"), ("history.log_L[-1]", False))
        self.assertEqual(code("-x**2")[0], "-history.x ** 2")

    def test_awkward_column_names(self):
        self.assertEqual(code("`Re(freq)` * 2")[0], 'history.data("Re(freq)") * 2')
        self.assertEqual(code("data + 1")[0], 'history.data("data") + 1')  # hidden by MesaData

    def test_functions_follow_numpy(self):
        self.assertEqual(code("max(x)"), ("np.max(history.x)", False))
        self.assertEqual(code("max(x, 0)"), ("np.maximum(history.x, 0)", True))
        self.assertEqual(code("minimum(x, y)")[0], "np.minimum(history.x, history.y)")
        self.assertEqual(code("log10(abs(x))")[0], "np.log10(np.abs(history.x))")
        self.assertEqual(code("gradient(y, x)"), ("np.gradient(history.y, history.x)", True))
        self.assertEqual(code("trapz(y, x)"), ("np.trapezoid(history.y, history.x)", False))
        self.assertEqual(code("cumtrapz(y, x)")[0], "cumtrapz(history.y, history.x)")
        self.assertEqual(code("y[len(y) - 2]")[0], "history.y[len(history.y) - 2]")

    def test_constants_and_other_variables(self):
        self.assertEqual(code("pi * r**2")[0], "np.pi * history.r ** 2")
        self.assertEqual(code("L / Lsun", ["L"]), ("L(history) / Lsun", True))
        self.assertEqual(code("L - 1", ["L"], {"L": False}), ("L(history) - 1", False))


class CheckTest(unittest.TestCase):
    def problem(self, expression, name="v", others=()):
        variables = [{"name": n, "expression": e} for n, e in [(name, expression), *others]]
        return check_variables(variables)[0]

    def test_good_definitions_pass(self):
        for expression in ("10**log_L", "gradient(y, x)", "x - x[0]", "`Re(freq)`", "max(a, b) / pi"):
            self.assertIsNone(self.problem(expression), expression)

    def test_mistakes_explain_themselves(self):
        for expression, message in [
            ("", "empty"),
            ("x +", "not a valid expression"),
            ("`x", "backtick"),
            ("foo(x)", "Unknown function 'foo'"),
            ("sqrt(x, y)", "takes 1 argument"),
            ("gradient(y, x, 2)", "takes 1 or 2 arguments"),
            ("x > 0", "Comparisons"),
            ("history.x", "Dots"),
            ("x[1:5]", "Slices"),
            ("max(x, axis=0)", "keyword"),
            ("[x, y]", "not supported"),
        ]:
            with self.subTest(expression):
                self.assertIn(message, self.problem(expression))

    def test_names(self):
        for name, message in [
            ("2x", "not a valid name"),
            ("lambda", "not a valid name"),
            ("_x", "not a valid name"),
            ("ax", "already used"),
            ("max", "already used"),
            ("Msun", "already used"),
        ]:
            with self.subTest(name):
                self.assertIn(message, self.problem("x", name))
        self.assertIn("already named", check_variables([{"name": "a", "expression": "x"}] * 2)[1])

    def test_loops(self):
        self.assertIn("loop: a → a", self.problem("a + 1", "a"))
        self.assertIn("loop", self.problem("b", "a", [("b", "a * 2")]))


class ScriptTest(unittest.TestCase):
    def test_only_used_variables_appear_in_order(self):
        plot = with_variables(spec(left=("dL",)), ("dL", "gradient(L, star_age)"), ("L", "10**log_L"), ("spare", "log_Teff"))
        source = build_script(plot, METADATA)
        self.assertLess(source.index("def L(history):"), source.index("def dL(history):"))
        self.assertNotIn("spare", source)
        self.assertIn("import numpy as np", source)

    def test_plain_plots_need_no_numpy(self):
        self.assertNotIn("numpy", build_script(spec(), METADATA))
        self.assertNotIn("numpy", build_script(with_variables(spec(left=("L",)), ("L", "10**log_L")), METADATA))

    def test_values_match_numpy(self):
        if np is None:
            self.skipTest("numpy is not installed")
        plot = with_variables(
            spec(left=("L", "dL", "total", "area")),
            ("L", "10**log_L / 2"),
            ("dL", "gradient(L, star_age)"),
            ("total", "cumtrapz(L, star_age)"),
            ("area", "trapz(L, star_age)"),  # a single number plots as a flat line
        )
        lines = run(self, build_script(plot, METADATA)).axes[0].get_lines()
        age = np.arange(1, 9) * 1e6
        L = 10 ** (np.arange(1, 9) / 10) / 2
        steps = (L[1:] + L[:-1]) / 2 * np.diff(age)
        expected = [L, np.gradient(L, age), np.concatenate([[0], np.cumsum(steps)]), np.full(8, steps.sum())]
        for line, values in zip(lines, expected):
            np.testing.assert_allclose(line.get_ydata(), values)

    def test_every_layout(self):
        # several files, the right-hand axis, and a variable on the x-axis
        plot = with_variables(spec(3, left=("L",), right=("h",)), ("L", "10**log_L"), ("h", "1 - center_h1"), ("t", "star_age / yr"))
        plot["x"]["column"] = "t"
        fig = run(self, build_script(plot, METADATA))
        self.assertEqual([len(ax.get_lines()) for ax in fig.axes], [3, 3])
        self.assertAlmostEqual(fig.axes[0].get_lines()[0].get_xdata()[0], 1e6 / 3.15576e7)

    def test_labels_and_units(self):
        plot = with_variables(spec(left=("L",)), ("L", "10**log_L"))
        plot["variables"][0].update(label="L_nuc", units="L_\\odot")
        self.assertIn(r'ax.set_ylabel(r"$L_{\mathrm{nuc}}$ [$L_{\odot}$]")', build_script(plot, METADATA))
        plot["style"] = {"units": "()"}
        self.assertIn(r'ax.set_ylabel(r"$L_{\mathrm{nuc}}$ ($L_{\odot}$)")', build_script(plot, METADATA))

    def test_notes_on_variables(self):
        note = {"file": "history_0.data", "column": "L", "text": "here", "row": 2}
        plot = {**with_variables(spec(left=("L",)), ("L", "10**log_L")), "notes": [note]}
        source = build_script(plot, METADATA)
        self.assertIn("point = (history.star_age[i], L(history)[i])", source)
        (text,) = run(self, source).axes[0].texts
        self.assertAlmostEqual(text.xy[1], 10**0.3)

    def test_bad_variables_stop_the_script(self):
        with self.assertRaisesRegex(ValueError, "Variable L: Unknown function"):
            build_script(with_variables(spec(left=("L",)), ("L", "foo(log_L)")), METADATA)


class LabelTest(unittest.TestCase):
    def test_markup_without_braces(self):
        for text, expected in [
            ("M_\\odot", r"$M_{\odot}$"),
            ("L_He", r"$L_{\mathrm{He}}$"),
            ("10^33", "10$^{33}$"),
            ("T_eff_polar", r"$T_{\mathrm{eff\ polar}}$"),
            ("L_{H burning}", r"$L_{\mathrm{H\ burning}}$"),
            ("\\rho_c", r"$\rho_{c}$"),
            ("S_l²", "$S_{l}^{2}$"),
            ("g/cm³", "g/cm$^{3}$"),
            ("M_{☉}", r"$M_{\odot}$"),
            ("∇ T and ∇T", r"$\nabla$ T and $\nabla$T"),
            ("|Ṁ|", r"|$\dot{M}$|"),
            ("t_{Ṁ}", r"$t_{\dot{M}}$"),
            ("\\dot{M}_Edd", r"$\dot{M}_{\mathrm{Edd}}$"),
            ("\\dot J", r"$\dot{J}$"),
            ("γ₁", r"$\gamma_{1}$"),
            ("∫k_r dr", r"$\int k_{r}$ dr"),
            ("$x_1$ as typed", "$x_1$ as typed"),
        ]:
            self.assertEqual(to_mathtext(text), expected)

    def test_typed_labels_use_the_markup(self):
        plot = spec()
        plot["x"]["label"] = "t_age"
        plot["left"]["series"][0]["label"] = "L_He"
        plot["left"]["series"].append({"column": "log_Teff"})
        source = build_script(plot, METADATA)
        self.assertIn(r'ax.set_xlabel(r"$t_{\mathrm{age}}$")', source)
        self.assertIn(r'label=r"$L_{\mathrm{He}}$"', source)
        if plt is not None:
            run(self, source)  # matplotlib can draw them


if __name__ == "__main__":
    unittest.main()
