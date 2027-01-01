"""Figure styles: matplotlib's, uploaded .mplstyle files, and settings made on the page."""

import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
from mesa_script import build_script, parse_style, style_value  # noqa: E402
from test_mesa_script import METADATA, run, spec  # noqa: E402

FILE = """\
# a comment
axes.facecolor   : E5E5E5
axes.edgecolor   : "#333333"   # quoted, so # is a color
axes.prop_cycle  : cycler('color', ['348ABD', 'E24A33'])
xtick.direction  : in
text.usetex      : True
text.latex.preamble : \\usepackage{amsmath}
figure.figsize   : 3, 2
backend          : Agg
what is this
"""


class ParseTest(unittest.TestCase):
    def test_keeps_settings_as_written(self):
        settings, _ = parse_style(FILE)
        self.assertEqual(
            settings,
            {
                "axes.facecolor": "E5E5E5",
                "axes.edgecolor": "#333333",
                "axes.prop_cycle": "cycler('color', ['348ABD', 'E24A33'])",
                "xtick.direction": "in",
            },
        )

    def test_leaves_out_latex_and_our_settings_with_reasons(self):
        reasons = dict(parse_style(FILE)[1])
        self.assertIn("LaTeX", reasons["text.usetex"])
        self.assertIn("LaTeX", reasons["text.latex.preamble"])
        self.assertIn("sets this itself", reasons["figure.figsize"])
        self.assertIn("not a style setting", reasons["backend"])
        self.assertIn("key: value", reasons["what is this"])

    def test_values_as_style_text(self):
        self.assertEqual(style_value("#E5E5E5"), "E5E5E5")
        self.assertEqual(style_value(["cmr10", "DejaVu Serif"]), "cmr10, DejaVu Serif")
        self.assertEqual(style_value("cycler('color', ['#E24A33'])"), "\"cycler('color', ['#E24A33'])\"")
        self.assertEqual(style_value(True), "True")


class ScriptTest(unittest.TestCase):
    def test_default_style_adds_nothing(self):
        self.assertNotIn("style", build_script(spec(), METADATA))

    def test_base_then_settings(self):
        plot = spec()
        plot["style"] = {"base": "ggplot", "rc": {**parse_style(FILE)[0], "text.usetex": "True"}}
        source = build_script(plot, METADATA)
        self.assertIn('plt.style.use("ggplot")\nplt.style.use({\n    "axes.facecolor": "E5E5E5",', source)
        self.assertNotIn("usetex", source)  # even if it gets past the page
        fig = run(self, source)
        ax = fig.axes[0]
        self.assertEqual(ax.get_facecolor()[:3], (0xE5 / 255,) * 3)
        self.assertEqual(ax.get_lines()[0].get_color(), "#348ABD")
        self.assertEqual(ax.xaxis.get_major_ticks()[0]._tickdir, "in")


if __name__ == "__main__":
    unittest.main()
