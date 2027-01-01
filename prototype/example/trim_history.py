"""Trim a MESA history file to a small one that still makes good plots.

    python3 trim_history.py LOGS/history.data history.data --models 1200

Keeps the columns the quick plots use, and the models where the star changes
most. "Change" is distance traveled through the quantities in TRACK, each scaled
to its own range, so a long quiet stretch keeps few models and a helium flash
keeps many. What is kept is copied, never interpolated, though most numbers are
rounded. Needs numpy.
"""

import argparse
import re

import numpy as np

KEEP = """
    model_number star_age star_mass log_abs_mdot log_L log_Teff log_R log_g
    log_LH log_LHe log_LZ log_Lnuc log_Lneu pp cno tri_alpha
    log_center_T log_center_Rho log_center_P log_cntr_T log_cntr_Rho log_cntr_P center_degeneracy
    center_h1 center_he4 center_c12 center_n14 center_o16 surface_h1 surface_he4 surface_c12 surface_n14 surface_o16
    he_core_mass co_core_mass delta_nu nu_max
""".split()
TRACK = """
    log_L log_Teff log_R log_LH log_LHe log_center_T log_center_Rho log_cntr_T log_cntr_Rho
    center_h1 center_he4 center_c12 star_mass he_core_mass co_core_mass
""".split()
REGION = re.compile(r"(mix|burn)_(type|qtop)_(\d+)$")
EXACT = {"model_number", "star_age"}  # late ages differ only in their last digits


def read(path):
    with open(path, encoding="utf-8") as file:
        header = [next(file).rstrip("\n") for _ in range(6)]
        rows = [line.split() for line in file if line.strip()]
    names = header[5].split()
    # A restart rewrites some models: keep the last version of each
    column = names.index("model_number")
    kept, least = [], float("inf")
    for row in reversed(rows):
        if int(row[column]) < least:
            least = int(row[column])
            kept.append(row)
    return header, names, kept[::-1]


def choose_columns(names, rows):
    """The columns worth keeping, leaving out region slots that no model uses."""
    used = {"mix": 0, "burn": 0}
    for i, name in enumerate(names):
        found = REGION.match(name)
        if found and found[2] == "type" and any(float(row[i]) not in (-1, -9999) for row in rows):
            used[found[1]] = max(used[found[1]], int(found[3]))

    def wanted(name):
        found = REGION.match(name)
        return int(found[3]) <= used[found[1]] if found else name in KEEP

    return [i for i, name in enumerate(names) if wanted(name)]


def choose_models(names, rows, count):
    """Row numbers, evenly spaced along the star's path through TRACK."""
    if len(rows) <= count:
        return list(range(len(rows)))
    steps = np.full(len(rows) - 1, 1 / len(rows))  # so that quiet stretches keep some
    for name in TRACK:
        if name in names:
            i = names.index(name)
            values = np.array([float(row[i]) for row in rows])
            values = np.maximum(values, values.max() - 12)  # log(0) is -99, which is not a real change
            if np.ptp(values) > 0:
                steps += np.abs(np.diff(values)) / np.ptp(values)
    path = np.concatenate([[0], np.cumsum(steps)])
    # Crowded targets share a model, so ask for more until there are enough
    low, high = count, len(rows) * 50
    while low < high:
        middle = (low + high) // 2
        if len(np.unique(np.searchsorted(path, np.linspace(0, path[-1], middle)).clip(0, len(rows) - 1))) < count:
            low = middle + 1
        else:
            high = middle
    return np.unique(np.searchsorted(path, np.linspace(0, path[-1], low)).clip(0, len(rows) - 1)).tolist()


def shorten(name, text):
    value = float(text)
    if name in EXACT or value.is_integer():
        return str(int(value)) if value.is_integer() and abs(value) < 1e15 else text
    return f"{value:.6g}"


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("history")
    parser.add_argument("output")
    parser.add_argument("--models", type=int, default=1200, help="how many to keep (default: 1200)")
    options = parser.parse_args()

    header, names, rows = read(options.history)
    columns = choose_columns(names, rows)
    models = choose_models(names, rows, options.models)
    header[4] = " ".join(str(i + 1) for i in range(len(columns)))
    header[5] = " ".join(names[i] for i in columns)
    lines = header + [" ".join(shorten(names[i], rows[m][i]) for i in columns) for m in models]
    with open(options.output, "w", encoding="utf-8") as file:
        file.write("\n".join(lines) + "\n")
    size = sum(len(line) + 1 for line in lines) / 1e6
    print(f"Kept {len(models)} of {len(rows)} models and {len(columns)} of {len(names)} columns: {size:.1f} MB")


if __name__ == "__main__":
    main()
