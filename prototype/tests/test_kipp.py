"""Kippenhahn diagrams: mixing and burning regions behind a history's masses."""

import os
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
try:
    import mkipp2
except ImportError:
    sys.path.insert(0, str(next((HERE.parent / "vendor").glob("mkipp2-*.whl"))))  # as the page does
    try:
        import mkipp2
    except ImportError:
        mkipp2 = None
from mesa_script import build_script, kipp_regions  # noqa: E402
from test_mesa_script import plt  # noqa: E402

COLUMNS = ["model_number", "star_age", "star_mass", "he_core_mass", "log_R", "log_L",
           "mix_type_1", "mix_qtop_1", "mix_type_2", "mix_qtop_2",
           "burn_type_1", "burn_qtop_1", "burn_type_2", "burn_qtop_2"]  # fmt: skip


def history_text(columns=COLUMNS):
    """A 2 Msun star with a convective core (q < 0.3), burning strongly inside q = 0.2."""
    rows = []
    for n in range(1, 9):
        values = [n, n * 1e6, 2, n / 20, 0, n / 10, 1, 0.3, 0, 1, 3, 0.2, 0, 1]
        rows.append([value for name, value in zip(COLUMNS, values) if name in columns])
    text = ["1 2", "version_number initial_mass", '"24.08.1" 2.0', ""]
    text += [" ".join(str(i + 1) for i in range(len(columns))), " ".join(columns)]
    text += [" ".join(map(str, row)) for row in rows]
    return "\n".join(text) + "\n"


def kipp_spec(x="model_number", left=("star_mass",), right=(), **kipp):
    return {
        "files": [{"name": "history.data", "type": "history"}],
        "x": {"column": x},
        "left": {"series": [{"column": c} for c in left]},
        "right": {"series": [{"column": c} for c in right]},
        "kipp": kipp,
    }


def run(test, spec, columns=COLUMNS):
    source = build_script(spec)
    compile(source, "figure.py", "exec")
    if plt is None or mkipp2 is None:
        test.skipTest("matplotlib, mesa_reader or mkipp2 is not available")
    plt.close("all")
    start = os.getcwd()
    with tempfile.TemporaryDirectory() as folder:
        os.chdir(folder)
        try:
            Path("history.data").write_text(history_text(columns))
            with warnings.catch_warnings():
                warnings.simplefilter("error")
                warnings.filterwarnings("ignore", message=".*non-interactive.*")
                exec(source, {})
                plt.gcf().canvas.draw()
            test.assertEqual(os.listdir(), ["history.data"])  # mkipp2 saves a picture unless told not to
        finally:
            os.chdir(start)
    return plt.gcf()


def legend(ax):
    return [text.get_text() for text in ax.get_legend().get_texts()]


class KippTest(unittest.TestCase):
    def test_only_for_masses_over_time_from_one_history(self):
        both = {"mixing": True, "burning": True}
        self.assertEqual(kipp_regions(kipp_spec(**both)), {"mixing", "burning"})
        self.assertEqual(kipp_regions(kipp_spec("star_age", ("star_mass", "co_core_mass"), **both)), {"mixing", "burning"})
        self.assertFalse(kipp_regions(kipp_spec()))
        self.assertFalse(kipp_regions(kipp_spec("log_Teff", **both)))
        self.assertFalse(kipp_regions(kipp_spec(left=("star_mass", "log_L"), **both)))
        two = kipp_spec(**both)
        two["files"] = [*two["files"], {"name": "other.data", "type": "history"}]
        self.assertFalse(kipp_regions(two))

    def test_scripts_ask_for_mkipp2_only_when_used(self):
        self.assertNotIn("mkipp2", build_script(kipp_spec()))
        script = build_script(kipp_spec(mixing=True))
        self.assertIn("import mkipp2", script)
        self.assertIn("three packages", script)

    def test_legend_is_not_left_to_a_slow_search(self):
        self.assertIn('ax.legend(loc="upper right")', build_script(kipp_spec(mixing=True)))
        chosen = {**kipp_spec(mixing=True), "legend": {"show": True, "loc": "lower left"}}
        self.assertIn('ax.legend(loc="lower left")', build_script(chosen))

    def test_mixing_alone(self):
        columns = [c for c in COLUMNS if not c.startswith("burn")]
        fig = run(self, kipp_spec(mixing=True), columns)
        ax, = fig.axes
        self.assertEqual(legend(ax), ["Convection"])
        box = ax.patches[0].get_path().get_extents()
        self.assertAlmostEqual(box.y1, 0.6)  # 0.3 of 2 Msun
        self.assertEqual(ax.get_xlim(), (1, 8))

    def test_regions_share_the_curves_ages(self):
        for kinds in ({"mixing": True}, {"burning": True}):
            ax = run(self, kipp_spec("star_age", **kinds)).axes[0]
            drawn = ax.patches[0].get_path() if "mixing" in kinds else ax.collections[0].get_paths()[0]
            box = drawn.get_extents()
            self.assertEqual((box.x0, box.x1), (1e6, 8e6))
            self.assertEqual(ax.get_xlim(), (1e6, 8e6))

    def test_burning_alone(self):
        columns = [c for c in COLUMNS if not c.startswith("mix")]
        fig = run(self, kipp_spec("star_age", burning=True), columns)
        ax, bar = fig.axes
        self.assertIsNone(ax.get_legend())
        self.assertIn("epsilon", bar.get_ylabel())

    def test_burning_without_the_mixing_in_the_file(self):
        fig = run(self, kipp_spec(left=("star_mass", "he_core_mass"), burning=True))
        self.assertNotIn("Convection", legend(fig.axes[0]))

    def test_curves_come_first_and_on_top(self):
        # the page matches clicks to curves by their order
        fig = run(self, kipp_spec(left=("star_mass", "he_core_mass"), mixing=True, burning=True))
        ax = fig.axes[0]
        mass, core, *others = ax.get_lines()
        self.assertEqual(list(core.get_ydata()), [n / 20 for n in range(1, 9)])
        self.assertTrue(all(line.get_zorder() < mass.get_zorder() for line in others))
        self.assertEqual(len(legend(ax)), 3)

    def test_with_a_right_hand_axis(self):
        fig = run(self, kipp_spec(right=("log_L",), mixing=True, burning=True))
        ax, ax2, _ = fig.axes
        self.assertIn("Convection", legend(ax2))
        self.assertEqual(len(legend(ax2)), 3)


if __name__ == "__main__":
    unittest.main()
