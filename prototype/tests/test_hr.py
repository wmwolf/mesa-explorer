"""HR diagrams: lines of constant radius."""

import math
import os
import re
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
from mesa_script import build_script, hr_axes  # noqa: E402
from test_mesa_script import plt  # noqa: E402

WIDE = [(3.75, 0.0), (3.76, 0.3), (3.65, 1.0), (3.5, 3.4), (4.9, 3.6), (5.0, 2.0), (4.3, -1.5)]  # a whole life
NARROW = [(3.750, -0.15), (3.755, -0.05), (3.760, 0.05), (3.762, 0.10)]  # part of the main sequence


def history_text(track):
    columns = ["model_number", "log_Teff", "log_L", "effective_T", "luminosity"]
    rows = [[i + 1, t, l, 10**t, 10**l] for i, (t, l) in enumerate(track)]
    text = ["1", "version_number", "1", "", " ".join(str(i + 1) for i in range(len(columns))), " ".join(columns)]
    return "\n".join(text + [" ".join(map(str, row)) for row in rows]) + "\n"


def hr_spec(x="log_Teff", y="log_L", lines=("radius",), log=True):
    return {
        "files": [{"name": "history.data", "type": "history"}],
        "x": {"column": x, "flip": True, "log": log and not x.startswith("log")},
        "left": {"series": [{"column": y}], "log": log and not y.startswith("log")},
        "hr": {"lines": list(lines)},
    }


class HRTest(unittest.TestCase):
    def draw(self, spec, track):
        source = build_script(spec)
        compile(source, "figure.py", "exec")
        if plt is None:
            self.skipTest("matplotlib and mesa_reader are not installed")
        plt.close("all")
        start = os.getcwd()
        with tempfile.TemporaryDirectory() as folder:
            os.chdir(folder)
            try:
                Path("history.data").write_text(history_text(track))
                with warnings.catch_warnings():
                    warnings.simplefilter("error")
                    warnings.filterwarnings("ignore", message=".*non-interactive.*")
                    exec(compile(source, "figure.py", "exec"), {})
                    plt.gcf().canvas.draw()
            finally:
                os.chdir(start)
        return plt.gcf().axes[0]

    def test_recognizes_hr_diagrams(self):
        self.assertEqual(hr_axes(hr_spec()), (True, True))
        self.assertEqual(hr_axes(hr_spec("Teff", "log_L")), (False, True))
        self.assertIsNone(hr_axes(hr_spec("star_age", "log_L")))
        self.assertNotIn("reference_line", build_script(hr_spec("star_age", "log_L")))

    def test_off_means_no_trace(self):
        without = hr_spec()
        del without["hr"]
        self.assertEqual(build_script(hr_spec(lines=())), build_script(without))

    def test_lines_have_the_radius_they_say(self):
        for track in (WIDE, NARROW):
            for x, y, log in [("log_Teff", "log_L", True), ("Teff", "L", True), ("effective_T", "luminosity", False)]:
                with self.subTest(x=x, y=y, log=log, wide=track is WIDE):
                    plain = self.draw(hr_spec(x, y, (), log), track)
                    limits = plain.get_xlim(), plain.get_ylim()
                    ax = self.draw(hr_spec(x, y, log=log), track)
                    self.assertEqual((ax.get_xlim(), ax.get_ylim()), limits)
                    self.assertGreater(limits[0][0], limits[0][1])  # still flipped
                    radii = []
                    for line in ax.get_lines()[1:]:
                        t, l = (v[100] for v in line.get_data())
                        t, l = 10**t if x.startswith("log") else t, 10**l if y.startswith("log") else l
                        radii.append(math.sqrt(l) * (5772 / t) ** 2)
                    self.assertTrue(3 <= len(radii) <= 12, radii)
                    labels = [float(re.match(r"\$([\d.e+-]+)", t.get_text())[1]) for t in ax.texts]
                    self.assertGreaterEqual(len(labels), 2)
                    for label in labels:
                        self.assertTrue(any(math.isclose(label, r, rel_tol=1e-5) for r in radii), (label, radii))

    def test_several_files(self):
        spec = hr_spec()
        spec["files"].append({"name": "history.data", "type": "history", "label": "again"})
        self.assertGreaterEqual(len(self.draw(spec, WIDE).get_lines()), 2 + 3)


if __name__ == "__main__":
    unittest.main()
