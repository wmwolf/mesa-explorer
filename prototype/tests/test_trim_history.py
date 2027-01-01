"""The script that makes a small example history out of a full one."""

import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "example"))
try:
    import trim_history as trim
except ImportError:
    trim = None  # no numpy

NAMES = "model_number star_age log_L boring mix_type_1 mix_qtop_1 mix_type_2 mix_qtop_2".split()


@unittest.skipIf(trim is None, "numpy is not installed")
class TrimTest(unittest.TestCase):
    def rows(self):
        """Quiet for 1000 models, except that L climbs from model 501 to 520."""
        return [[str(n), str(n * 1e6), str(min(max(n - 500, 0), 20) / 20), "7", "1", "0.5", "-1", "1"]
                for n in range(1, 1001)]

    def test_keeps_the_ends_and_the_action(self):
        rows = self.rows()
        kept = trim.choose_models(NAMES, rows, 100)
        self.assertEqual((kept[0], kept[-1]), (0, 999))
        self.assertLess(len(kept), 110)
        self.assertTrue(set(range(501, 519)) <= set(kept))

    def test_drops_dull_columns_and_unused_regions(self):
        kept = [NAMES[i] for i in trim.choose_columns(NAMES, self.rows())]
        self.assertEqual(kept, ["model_number", "star_age", "log_L", "mix_type_1", "mix_qtop_1"])

    def test_models_redone_after_a_restart_appear_once(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "history.data"
            path.write_text("1\na\n1\n\n1 2\nmodel_number log_L\n1 0\n2 0\n3 0\n2 5\n3 5\n")
            self.assertEqual(trim.read(path)[2], [["1", "0"], ["2", "5"], ["3", "5"]])

    def test_ages_keep_every_digit(self):
        self.assertEqual(trim.shorten("star_age", "1.2345678901234567E+010"), "1.2345678901234567E+010")
        self.assertEqual(trim.shorten("log_L", "1.2345678901234567E+000"), "1.23457")


if __name__ == "__main__":
    unittest.main()
