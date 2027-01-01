"""T-rho diagrams: pgstar's reference lines, and burning and mixing along a profile."""

import os
import shutil
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
from mesa_script import build_script, trho_axes  # noqa: E402
from test_mesa_script import plt  # noqa: E402

COLUMNS = ["zone", "mass", "logT", "logRho", "eps_nuc", "mixing_type", "pp", "cno", "tri_alpha"]
ALL_LINES = ["burning", "degeneracy", "radiation", "gamma1"]


def profile_text():
    """Ten zones from the surface in: hot, dense, burning and convective near the center."""
    rows = []
    for k in range(1, 11):
        depth = k / 10
        eps = 10 ** (8 * depth**4) if depth > 0.5 else 0
        rows.append([k, 1 - depth + 0.01, 4 + 3 * depth, -6 + 8 * depth, eps, 1 if depth > 0.7 else 0, eps / 2, eps / 2, 0])
    text = ["1 2", "model_number num_zones", "1 10", ""]
    text += [" ".join(str(i + 1) for i in range(len(COLUMNS))), " ".join(COLUMNS)]
    text += [" ".join(map(str, row)) for row in rows]
    return "\n".join(text) + "\n"


def trho_spec(x="Rho", y="T", **trho):
    return {
        "files": [{"name": "profile1.data", "type": "profile"}],
        "x": {"column": x, "log": not x.startswith("log")},
        "left": {"series": [{"column": y}], "log": not y.startswith("log")},
        "trho": trho,
    }


class AxesTest(unittest.TestCase):
    def test_recognizes_temperature_against_density(self):
        self.assertEqual(trho_axes(trho_spec()), (False, False))
        self.assertEqual(trho_axes(trho_spec("logRho", "logT")), (True, True))
        self.assertEqual(trho_axes(trho_spec("log_cntr_Rho", "cntr_T")), (True, False))
        self.assertIsNone(trho_axes(trho_spec("mass", "logT")))
        self.assertNotIn("reference_line", build_script(trho_spec("mass", "logT", lines=ALL_LINES)))


class ScriptTest(unittest.TestCase):
    def run_script(self, source):
        compile(source, "figure.py", "exec")
        if plt is None:
            self.skipTest("matplotlib and mesa_reader are not installed")
        plt.close("all")
        start, mesa_dir = os.getcwd(), os.environ.get("MESA_DIR")
        with tempfile.TemporaryDirectory() as folder:
            shutil.copytree(HERE.parent / "plot_info", Path(folder) / "mesa" / "data" / "star_data" / "plot_info")
            os.environ["MESA_DIR"] = str(Path(folder) / "mesa")
            os.chdir(folder)
            try:
                Path("profile1.data").write_text(profile_text())
                with warnings.catch_warnings():
                    warnings.simplefilter("error")
                    warnings.filterwarnings("ignore", message=".*non-interactive.*")
                    exec(compile(source, "figure.py", "exec"), {})
                    plt.gcf().canvas.draw()
            finally:
                os.chdir(start)
                if mesa_dir is None:
                    os.environ.pop("MESA_DIR")
                else:
                    os.environ["MESA_DIR"] = mesa_dir
        return plt.gcf()

    def test_reference_lines_keep_the_data_limits(self):
        for x, y in [("Rho", "T"), ("logRho", "logT")]:
            with self.subTest(x=x, y=y):
                plain = self.run_script(build_script(trho_spec(x, y)))
                limits = plain.axes[0].get_xlim(), plain.axes[0].get_ylim()
                fig = self.run_script(build_script(trho_spec(x, y, lines=ALL_LINES)))
                ax = fig.axes[0]
                self.assertEqual((ax.get_xlim(), ax.get_ylim()), limits)
                self.assertEqual(len(ax.get_lines()), 1 + 4 + 1 + 1 + 1)  # profile, burning, psi4, gamma1, radiation
                self.assertTrue({t.get_text() for t in ax.texts} & {"H burn", "He burn"})
                self.assertIn(r"$P_\mathrm{rad} \approx P_\mathrm{gas}$", {t.get_text() for t in ax.texts})
                self.assertIsNone(ax.get_legend())  # one series, nothing to explain

    def test_burning_and_mixing_along_the_profile(self):
        source = build_script(trho_spec(burning="eps_nuc", mixing=True))
        self.assertIn("eps = profile.eps_nuc", source)
        ax = self.run_script(source).axes[0]
        labels = [t.get_text() for t in ax.get_legend().get_texts()]
        self.assertEqual(labels[-2:], ["no mixing", "convection"])
        self.assertEqual(len(labels), 3 + 2)  # eps above 1, 1e3 and 1e7; two mixing types present
        self.assertEqual(ax.get_lines()[0].get_color(), "seagreen")  # beneath, as "no mixing"
        widths = [line.get_linewidth() for line in ax.get_lines()]
        self.assertEqual(widths[1:], [2.5 * widths[0], 3.25 * widths[0], 4 * widths[0], widths[0], widths[0]])
        self.assertTrue(all(line.get_zorder() > 2 for line in ax.get_lines()[-2:]))  # on top of the profile
        self.assertEqual(ax.get_lines()[1].get_solid_capstyle(), "round")

    def test_labels_stay_inside_and_apart(self):
        plot = trho_spec(burning="eps_nuc", mixing=True, lines=ALL_LINES)
        figure = self.run_script(build_script(plot))
        figure.draw_without_rendering()
        ax = figure.axes[0]
        inside = ax.get_window_extent()
        boxes = [t.get_window_extent() for t in ax.texts]
        self.assertTrue(boxes)
        for i, box in enumerate(boxes):
            self.assertTrue(inside.contains(box.x0, box.y0) and inside.contains(box.x1, box.y1))
            self.assertFalse(any(box.overlaps(other) for other in boxes[i + 1:]))
            self.assertFalse(box.overlaps(ax.get_legend().get_window_extent()))

    def test_widths_follow_the_line_width(self):
        plot = trho_spec(burning="eps_nuc", mixing=True, lines=ALL_LINES)
        plot["left"]["series"][0]["width"] = 0.5
        plot["style"] = {"rc": {"lines.linewidth": "2"}}
        ax = self.run_script(build_script(plot)).axes[0]
        widths = [line.get_linewidth() for line in ax.get_lines()]
        self.assertEqual(widths[:6], [0.5, 1.25, 1.625, 2, 0.5, 0.5])  # profile, bands, mixing: from the series width
        self.assertEqual(widths[6:], [1.2] * 4 + [1.2, 3, 1.2])  # reference lines: from the style
        legend = [h.get_linewidth() for h in ax.get_legend().legend_handles]
        self.assertTrue(all(w <= 6 for w in legend))

    def test_burning_categories_stand_in_for_eps_nuc(self):
        source = build_script(trho_spec(burning=["pp", "cno", "tri_alpha"]))
        self.assertIn("eps = profile.pp + profile.cno + profile.tri_alpha", source)
        self.run_script(source)

    def test_a_variable_can_stand_in_for_eps_nuc(self):
        plot = trho_spec(burning="eps_nuc")
        plot["variables"] = [{"name": "eps_nuc", "expression": "pp + cno"}]
        source = build_script(plot)
        self.assertIn("def eps_nuc(profile):", source)
        self.assertIn("eps = eps_nuc(profile)", source)
        self.run_script(source)

    def test_several_files_get_reference_lines_only(self):
        plot = trho_spec(burning="eps_nuc", mixing=True, lines=["radiation"])
        plot["files"].append({"name": "profile1.data", "type": "profile", "label": "again"})
        source = build_script(plot)
        self.assertNotIn("mixes", source)
        self.assertIn("reference_line(log_rho", source)


if __name__ == "__main__":
    unittest.main()
