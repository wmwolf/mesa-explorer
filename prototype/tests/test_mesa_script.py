"""Run with: python3 -m unittest discover prototype/tests

The generated scripts are really executed if matplotlib and mesa_reader are
installed; otherwise only their text is checked.
"""

import csv
import itertools
import os
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from mesa_script import build_script, py_num, py_str, to_mathtext  # noqa: E402

try:
    import matplotlib

    matplotlib.use("agg")
    import matplotlib.pyplot as plt
    import mesa_reader  # noqa: F401
except ImportError:
    plt = None

with open(HERE.parents[1] / "data" / "history_columns.csv", encoding="utf-8") as f:
    METADATA = {row["column_name"]: row for row in csv.DictReader(f)}

COLUMNS = ["model_number", "star_age", "log_Teff", "log_L", "center_h1", "data", "a-b"]


def write_file(path):
    rows = [[n, n * 1e6, 3.7 + n / 100, n / 10, 0.7 - n / 100, n, n] for n in range(1, 9)]
    text = ["1 2", "version_number initial_mass", '"24.08.1" 1.0', ""]
    text += [" ".join(str(i + 1) for i in range(len(COLUMNS))), " ".join(COLUMNS)]
    text += [" ".join(map(str, row)) for row in rows]
    Path(path).write_text("\n".join(text) + "\n")


def spec(n_files=1, left=("log_L",), right=(), **axis):
    files = [{"name": f"history_{i}.data", "type": "history"} for i in range(n_files)]
    return {
        "files": files,
        "x": {"column": "star_age", **axis},
        "left": {"series": [{"column": c} for c in left]},
        "right": {"series": [{"column": c} for c in right]},
    }


def run(test, source):
    """Run a generated script on small made-up files and return its figure."""
    compile(source, "figure.py", "exec")
    if plt is None:
        test.skipTest("matplotlib and mesa_reader are not installed")
    plt.close("all")
    start = os.getcwd()
    with tempfile.TemporaryDirectory() as folder:
        os.chdir(folder)
        try:
            for name in ("history_0.data", "history_1.data", "history_2.data", "odd"):
                write_file(name)
            with warnings.catch_warnings():
                warnings.simplefilter("error")
                warnings.filterwarnings("ignore", message=".*non-interactive.*")
                exec(compile(source, "figure.py", "exec"), {})
                plt.gcf().canvas.draw()
        finally:
            os.chdir(start)
    return plt.gcf()


class ScriptTest(unittest.TestCase):
    def run_script(self, source):
        return run(self, source)

    def test_simplest_script_is_minimal(self):
        source = build_script(spec(flip=True), METADATA)
        self.assertEqual(
            source,
            """\
\"""Made with MESA Explorer.

Set LOGS below to the folder that holds your data files. It needs two packages:
    pip install mesa_reader matplotlib
\"""

from pathlib import Path

import matplotlib.pyplot as plt
import mesa_reader as mr

# The folder that holds the data files, such as Path("LOGS") or
# Path("~/runs/1Msun/LOGS").expanduser()
LOGS = Path(".")

history = mr.MesaData(LOGS / "history_0.data")

fig, ax = plt.subplots(figsize=(6.4, 4.8), layout="constrained")
ax.plot(history.star_age, history.log_L)

ax.invert_xaxis()
ax.set_xlabel("Star Age [yr]")
ax.set_ylabel(r"$\\log_{10}$ Luminosity [$L_{\\odot}$]")

# fig.savefig("figure.pdf")
plt.show()
""",
        )
        self.run_script(source)

    def test_every_layout_draws_the_right_lines_and_legend(self):
        lefts, rights = [("log_L",), ("log_L", "log_Teff")], [(), ("center_h1",)]
        for n, left, right in itertools.product((1, 3), lefts, rights):
            with self.subTest(files=n, left=left, right=right):
                fig = self.run_script(build_script(spec(n, left, right), METADATA))
                counts = [len(ax.get_lines()) for ax in fig.axes]
                self.assertEqual(counts, [n * len(c) for c in (left, right) if c])
                columns = len(left) + len(right)
                entries = 0 if n == columns == 1 else n if columns == 1 else columns if n == 1 else n + columns
                legend = fig.axes[-1].get_legend()
                self.assertEqual(len(legend.get_texts()) if legend else 0, entries)

    def test_axis_options(self):
        for scale, low, high in itertools.product((True, False), (None, 2e6), (None, 6e6)):
            fig = self.run_script(build_script(spec(log=scale, min=low, max=high), METADATA))
            ax = fig.axes[0]
            self.assertEqual(ax.get_xscale(), "log" if scale else "linear")
            for wanted, got in zip((low, high), ax.get_xlim()):
                if wanted is not None:
                    self.assertAlmostEqual(got, wanted)

    def test_series_styles(self):
        plot = spec(left=("log_L", "log_Teff", "center_h1"))
        plot["left"]["series"][0].update(color="#123456", style="--", width=3)
        plot["left"]["series"][2].update(style="points", label="mine")
        lines = self.run_script(build_script(plot, METADATA)).axes[0].get_lines()
        self.assertEqual([line.get_color() for line in lines], ["#123456", "C1", "C2"])
        self.assertEqual([line.get_linestyle() for line in lines], ["--", "-", "None"])
        self.assertEqual(lines[0].get_linewidth(), 3)
        self.assertEqual(lines[2].get_label(), "mine")

    def test_file_colors(self):
        for left in (("log_L",), ("log_L", "log_Teff")):
            plot = spec(3, left)
            plot["files"][1]["color"] = "#123456"
            ax = self.run_script(build_script(plot, METADATA)).axes[0]
            colors = [line.get_color() for line in ax.get_lines()][:: len(left)]
            self.assertEqual(colors, ["C0", "#123456", "C2"])
            legend = [line.get_color() for line in ax.get_legend().get_lines()][-3:]
            self.assertEqual(legend, ["C0", "#123456", "C2"])

    def test_title_and_text_size(self):
        plot = spec()
        plot["figure"] = {"title": "A star", "font": 14}
        if plt is None:
            self.skipTest("matplotlib is not installed")
        with matplotlib.rc_context():
            ax = self.run_script(build_script(plot, METADATA)).axes[0]
            self.assertEqual((ax.get_title(), ax.xaxis.label.get_size()), ("A star", 14))

    def test_notes_follow_their_model(self):
        note = {"file": "history_0.data", "column": "log_L", "text": "TAMS", "row": 4, "model": 5}
        # log_L is plotted, then not plotted; the note stays on model 5
        for left, y in ((("log_Teff", "log_L"), 0.5), (("center_h1",), 0.65)):
            plot = {**spec(2, left), "notes": [note]}
            (text,) = self.run_script(build_script(plot, METADATA)).axes[0].texts
            self.assertEqual(text.get_text(), "TAMS")
            self.assertAlmostEqual(text.xy[0], 5e6)
            self.assertAlmostEqual(text.xy[1], y)

    def test_notes_on_the_right_axis_and_without_models(self):
        note = {"file": "history_0.data", "column": "center_h1", "text": "here", "row": 2}
        plot = {**spec(1, right=("center_h1",)), "notes": [note]}
        fig = self.run_script(build_script(plot, METADATA))
        self.assertAlmostEqual(fig.axes[1].texts[0].xy[1], 0.67)
        plot["notes"] = [{**note, "file": "not plotted"}]
        self.assertNotIn("annotate", build_script(plot, METADATA))

    def test_awkward_names(self):
        plot = spec(left=("data", "a-b"))
        plot["files"][0].update(name="odd", original='x"\nimport os')
        source = build_script(plot, METADATA)
        self.assertIn('history.data("data")', source)
        self.assertIn('history.data("a-b")', source)
        self.assertIn('file_type="log"', source)
        self.assertNotIn("\nimport os", source)
        self.run_script(source)

    def test_repeated_labels_keep_every_file(self):
        plot = spec(3)
        for file in plot["files"]:
            file["label"] = "run"
        self.assertEqual(len(self.run_script(build_script(plot, METADATA)).axes[0].get_lines()), 3)

    def test_strings_survive_quoting(self):
        for text in ["plain", r"$\log L$", 'say "hi"', "it's", "ends\\", "a\nb", "\\", 'r"\\']:
            self.assertEqual(eval(py_str(text)), text)

    def test_numbers_are_compact_and_exact(self):
        for value, text in [(3.5, "3.5"), (100, "100"), (5e9, "5e9"), (-2e-7, "-2e-7"), (0, "0")]:
            self.assertEqual(py_num(value), text)
        for value in (0.1 + 0.2, 1234567890.125, 1e10 / 3):
            self.assertEqual(float(py_num(value)), value)

    def test_incomplete_plots_explain_themselves(self):
        with self.assertRaisesRegex(ValueError, "left y-axis"):
            build_script(spec(left=()), METADATA)

    def test_all_metadata_labels_render(self):
        if plt is None:
            self.skipTest("matplotlib is not installed")
        from matplotlib.mathtext import MathTextParser

        parser = MathTextParser("path")
        for table in (HERE.parents[1] / "data").glob("*_columns.csv"):
            with open(table, encoding="utf-8") as f:
                for row in csv.DictReader(f):
                    for key in ("series_name", "axis_name", "units"):
                        text = to_mathtext(row[key])
                        self.assertNotRegex(text, r"[_^]\{[^}]*$")
                        # Outside math, only characters that every text font has
                        self.assertTrue(all(ord(c) < 256 for c in "".join(text.split("$")[::2])), text)
                        if "$" in text:
                            parser.parse(text)


if __name__ == "__main__":
    unittest.main()
