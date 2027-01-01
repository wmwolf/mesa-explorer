"""Echelle diagrams: GYRE frequencies folded by the large separation."""

import os
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
from mesa_script import auto_labels, build_script, is_echelle  # noqa: E402
from test_mesa_script import plt  # noqa: E402

try:
    import mesa_reader
except ImportError:
    mesa_reader = None

FREQ = "Re(freq)"


def summary_text(separation=100.0, header=False, degrees=(0, 1, 2)):
    """A summary as GYRE writes it: nu = separation * (n + l/2 + 1.3) - 3 l (l + 1)."""
    def row(values):
        return "".join(f"{v:>26.16E}" if isinstance(v, float) else f"{v:>26}" for v in values)

    names = [FREQ, "Im(freq)", "l", "n_pg"]
    text = [" " * 100]
    text += [row([1, 2, 3]), row(["freq_frame", "freq_units", "M_star"]), row(["INERTIAL", "UHZ", 2e33])] if header else [""] * 3
    text += [row([1, 2, 3, 4]), row(names)]
    for l in degrees:
        text += [row([separation * (n + l / 2 + 1.3) - 3.0 * l * (l + 1), 0.0, l, n]) for n in range(5, 15)]
    return "\n".join(text) + "\n"


def echelle_spec(*names, delta_nu=None, **file):
    return {
        "files": [{"name": n, "type": "gyre", **file} for n in names or ["summary.txt"]],
        "x": {"column": FREQ},
        "left": {"series": [{"column": FREQ, "style": "points"}]},
        "echelle": {"delta_nu": delta_nu},
    }


def run(test, spec, texts):
    source = build_script(spec)
    compile(source, "figure.py", "exec")
    if plt is None or mesa_reader is None:
        test.skipTest("matplotlib or mesa_reader is not available")
    plt.close("all")
    start, names = os.getcwd(), {}
    with tempfile.TemporaryDirectory() as folder:
        os.chdir(folder)
        try:
            for file, text in zip(spec["files"], texts):
                Path(file["name"]).write_text(text)
            with warnings.catch_warnings():
                warnings.simplefilter("error")
                warnings.filterwarnings("ignore", message=".*non-interactive.*")
                exec(source, names)
                plt.gcf().canvas.draw()
        finally:
            os.chdir(start)
            mesa_reader.MesaData.set_header_name_line()
    return plt.gcf(), names


class EchelleTest(unittest.TestCase):
    def test_only_for_gyre_frequencies_against_themselves(self):
        self.assertTrue(is_echelle(echelle_spec()))
        self.assertFalse(is_echelle({**echelle_spec(), "x": {"column": "l"}}))
        self.assertFalse(is_echelle({**echelle_spec(), "echelle": None}))
        self.assertFalse(is_echelle({**echelle_spec(), "right": {"series": [{"column": "l"}]}}))
        history = echelle_spec()
        history["files"][0]["type"] = "history"
        self.assertFalse(is_echelle(history))

    def test_ridges_are_straight_at_the_estimated_separation(self):
        fig, names = run(self, echelle_spec(), [summary_text()])
        self.assertAlmostEqual(names["delta_nu"], 100)
        ax, = fig.axes
        self.assertEqual([t.get_text() for t in ax.get_legend().get_texts()], [rf"$\ell = {l}$" for l in range(3)])
        for line, where in zip(ax.get_lines(), (30, 74, 12)):
            self.assertEqual(len(line.get_xdata()), 10)
            for x in line.get_xdata():
                self.assertAlmostEqual(x, where)
        self.assertEqual(ax.get_xlim(), (0, 100))

    def test_chosen_separation_and_limits_win(self):
        spec = echelle_spec(delta_nu=99.5)
        spec["x"]["max"] = 50
        fig, names = run(self, spec, [summary_text()])
        self.assertEqual(names["delta_nu"], 99.5)
        self.assertEqual(fig.axes[0].get_xlim(), (0, 50))

    def test_without_radial_modes_the_lowest_degree_is_used(self):
        _, names = run(self, echelle_spec(), [summary_text(degrees=(1, 2))])
        self.assertAlmostEqual(names["delta_nu"], 100)

    def test_one_mode_is_too_few_to_estimate_from(self):
        text = "\n".join(summary_text(degrees=(0,)).split("\n")[:7]) + "\n"
        with self.assertRaisesRegex(ValueError, "too few modes"):
            run(self, echelle_spec(), [text])
        run(self, echelle_spec(delta_nu=100), [text])

    def test_headers_mesa_reader_cannot_read(self):
        fig, _ = run(self, echelle_spec(header=True, freq_units="UHZ"), [summary_text(header=True)])
        self.assertEqual(len(fig.axes[0].get_lines()), 3)
        self.assertIn("Hz]", fig.axes[0].get_ylabel())
        self.assertNotIn("set_header_name_line", build_script(echelle_spec()))

    def test_several_files_share_one_separation(self):
        fig, names = run(self, echelle_spec("a.txt", "b.txt"), [summary_text(degrees=(0, 1)), summary_text(101.0)])
        self.assertAlmostEqual(names["delta_nu"], 100)
        ax, = fig.axes
        self.assertEqual([line.get_color() for line in ax.get_lines()], ["C0"] * 2 + ["C1"] * 3)
        self.assertEqual([line.get_marker() for line in ax.get_lines()], list("o^o^s"))
        self.assertEqual(len(ax.get_legend().get_texts()), 5)  # three degrees, two files

    def test_labels_claim_units_only_when_known(self):
        self.assertEqual(auto_labels(echelle_spec(), {})["left"], "Frequency")
        self.assertEqual(auto_labels(echelle_spec(freq_units="NONE"), {})["left"], "Frequency")
        self.assertEqual(auto_labels(echelle_spec(freq_units="CYC_PER_DAY"), {})["left"], "Frequency [cycles/day]")

    def test_a_note_lands_on_its_folded_mode(self):
        spec = echelle_spec()
        spec["notes"] = [{"file": "summary.txt", "column": FREQ, "text": "here", "row": 12}]
        fig, _ = run(self, spec, [summary_text()])
        x, y = fig.axes[0].texts[0].xy
        self.assertAlmostEqual(x, 74)
        self.assertAlmostEqual(y, 874)


if __name__ == "__main__":
    unittest.main()
