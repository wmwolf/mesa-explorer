"""Turn a plot description (a JSON-friendly dict) into a readable Python script.

This module is pure Python with no dependencies, so it can be tested without a
browser. The web page runs the script it returns, exactly as the user sees it.

A plot description ("spec") looks like this; anything marked * is optional:

    {
      "files": [{"name": "history.data", "type": "history",
                 "label"*: "1 Msun", "original"*: "history.data"}],
      "x":     {"column": "log_Teff", <axis options>},
      "left":  {"columns": ["log_L"], <axis options>},
      "right"*: {"columns": [], <axis options>},
      "figure"*: {"width": 6.4, "height": 4.8},
      "legend"*: {"show": true, "loc": "best"}
    }

    axis options*: "label", "log", "flip", "min", "max"

`metadata` maps column names to rows of data/*_columns.csv.
"""

import keyword
import re

LINESTYLES = ["-", "--", ":", "-."]

# MesaData's own attributes and methods, which hide columns of the same name
RESERVED = {
    "bulk_data", "bulk_names", "bulk_names_line", "data", "data_at_model_number",
    "file_name", "file_type", "header", "header_data", "header_names",
    "header_names_line", "in_data", "in_header", "index_of_model_number",
    "is_history", "read_data", "read_log_data", "read_model_data",
    "remove_backups", "set_data_rows", "set_header_name_line",
}  # fmt: skip


# ---------------------------------------------------------------- literals


def py_str(text):
    """Python source for a string, preferring "..." and raw strings for math."""
    text = str(text)
    if text.isprintable() and '"' not in text:
        if "\\" not in text:
            return f'"{text}"'
        if not text.endswith("\\"):
            return f'r"{text}"'
    return repr(text)


def py_num(value):
    """Exact but compact source for a number: 3.5, 100, 5e9."""
    value = float(value)
    for digits in range(6, 18):
        text = f"{value:.{digits}g}"
        if float(text) == value:
            break
    return re.sub(r"e([+-])0*", lambda m: "e" + m[1].strip("+"), text)


def column(var, name):
    """Source for one column: `history.log_L`, or `history.data("...")`."""
    plain = name.isidentifier() and not keyword.iskeyword(name)
    if plain and name not in RESERVED and not name.startswith("_"):
        return f"{var}.{name}"
    return f"{var}.data({py_str(name)})"


# ------------------------------------------------------------------ labels


def to_mathtext(text):
    """Convert the metadata's markup (`M_{☉}`, `^{1}H`) to matplotlib math."""

    def convert(match):
        base, mark, inner = match.groups(default="")
        inner = inner.replace("☉", r"\odot")
        if not re.fullmatch(r"\\odot|[-+\d.]+|\w", inner):
            inner = rf"\mathrm{{{inner}}}"
        return f"${base}{mark}{{{inner}}}$"

    return re.sub(r"(\b[A-Za-z])?([_^])\{([^}]*)\}", convert, text)


def describe(name, metadata):
    """(series name, axis name, units, is log) for a column."""
    row = metadata.get(name)
    if row:
        return (
            to_mathtext(row["series_name"]) or name,
            to_mathtext(row["axis_name"]),
            to_mathtext(row["units"]),
            str(row["data_logarithmic"]).lower() == "true",
        )
    isotope = re.fullmatch(r"([a-z]{1,2})(\d+)", name)
    if isotope:
        element, mass = isotope.groups()
        return f"$^{{{mass}}}${element.capitalize()}", "Mass Fraction", "", False
    return name, "", "", False


def with_units(name, units, is_log):
    if is_log:
        return rf"$\log_{{10}}$({name} / {units})" if units else rf"$\log_{{10}}$ {name}"
    return f"{name} ({units})" if units else name


def auto_label(columns, metadata):
    """A sensible axis label for whatever columns share the axis."""
    info = [describe(c, metadata) for c in columns]
    if not info:
        return ""
    series, axis, units, is_log = info[0]
    if len(info) == 1:
        return with_units(series, units, is_log)
    if axis and all(i[1:] == info[0][1:] for i in info):
        return with_units(axis, units, is_log)
    return ", ".join(with_units(s, u, log) for s, _, u, log in info)


def auto_labels(spec, metadata):
    """The labels used where the user has not typed one."""
    return {
        "x": auto_label([spec["x"]["column"]], metadata),
        "left": auto_label(spec["left"]["columns"], metadata),
        "right": auto_label((spec.get("right") or {}).get("columns", []), metadata),
    }


# ------------------------------------------------------------------ script


def read_call(file):
    # mesa_reader recognizes .data and .log; anything else must be spelled out
    known = file["name"].endswith((".data", ".log"))
    extra = "" if known else ', file_type="log"'
    return f'mr.MesaData({py_str(file["name"])}{extra})'


def rename_note(file):
    original = file.get("original") or file["name"]
    # py_str keeps odd characters (such as newlines) from escaping the comment
    return "" if original == file["name"] else f"  # your {py_str(original)}"


def unique_labels(files):
    """Legend labels double as dict keys in the script, so keep them distinct."""
    seen, labels = set(), []
    for file in files:
        base = label = file.get("label") or file["name"]
        n = 2
        while label in seen:
            label, n = f"{base} ({n})", n + 1
        seen.add(label)
        labels.append(label)
    return labels


def axis_lines(ax, which, axis, label):
    """Settings for one axis. Only non-default choices produce code."""
    out = []
    if axis.get("log"):
        out.append(f'{ax}.set_{which}scale("log")')
    low, high = axis.get("min"), axis.get("max")
    if low is not None and high is not None:
        out.append(f"{ax}.set_{which}lim({py_num(low)}, {py_num(high)})")
    elif low is not None or high is not None:
        side = {"x": ("left", "right"), "y": ("bottom", "top")}[which][low is None]
        out.append(f"{ax}.set_{which}lim({side}={py_num(low if high is None else high)})")
    if axis.get("flip"):
        out.append(f"{ax}.invert_{which}axis()")
    label = axis.get("label") or label
    if label:
        out.append(f"{ax}.set_{which}label({py_str(label)})")
    return out


def build_script(spec, metadata=None):
    """Return Python source that draws the plot described by `spec`."""
    metadata = metadata or {}
    files, x = spec["files"], spec["x"]
    left, right = spec["left"], spec.get("right") or {"columns": []}
    if not files:
        raise ValueError("Choose at least one file.")
    if not x.get("column"):
        raise ValueError("Choose a column for the x-axis.")
    if not left["columns"]:
        raise ValueError("Choose at least one column for the left y-axis.")

    figure = spec.get("figure") or {}
    legend = {"show": True, "loc": "best", **(spec.get("legend") or {})}
    labels = auto_labels(spec, metadata)
    twin = bool(right["columns"])
    # every line to draw, as (axes variable, column name)
    series = [("ax", c) for c in left["columns"]] + [("ax2", c) for c in right["columns"]]
    names = [describe(c, metadata)[0] for _, c in series]
    many_files, many_series = len(files) > 1, len(series) > 1
    show_legend = legend["show"] and (many_files or many_series)

    types = {f.get("type") for f in files}
    kind = types.pop() if len(types) == 1 else None
    var = kind if kind in ("history", "profile") else "run"
    group = {"history": "histories", "profile": "profiles"}.get(var, "runs")

    # ---- read
    read = []
    if many_files:
        read.append(f"{group} = {{")
        for file, label in zip(files, unique_labels(files)):
            read.append(f"    {py_str(label)}: {read_call(file)},{rename_note(file)}")
        read.append("}")
    else:
        read.append(f"{var} = {read_call(files[0])}{rename_note(files[0])}")

    # ---- draw
    size = f'{figure.get("width") or 6.4:g}, {figure.get("height") or 4.8:g}'
    draw = [f'fig, ax = plt.subplots(figsize=({size}), layout="constrained")']
    if twin:
        draw.append("ax2 = ax.twinx()")

    def plot(ax, name, *options):
        args = ", ".join([column(var, x["column"]), column(var, name), *options])
        return f"{ax}.plot({args})"

    handles = None
    if many_files and many_series:
        draw += ["", "# color shows the file; line style shows the quantity"]
        draw.append(f"for i, {var} in enumerate({group}.values()):")
        styles = [LINESTYLES[i % len(LINESTYLES)] for i in range(len(series))]
        for (ax, name), style in zip(series, styles):
            draw.append("    " + plot(ax, name, 'color=f"C{i}"', f'linestyle="{style}"'))
        if show_legend:
            handles = ["handles = ["]
            for name, style in zip(names, styles):
                handles.append(
                    f'    Line2D([], [], color="gray", linestyle="{style}", label={py_str(name)}),'
                )
            handles.append("]")
            handles.append(
                f'handles += [Line2D([], [], color=f"C{{i}}", label=label) '
                f"for i, label in enumerate({group})]"
            )
    elif many_files:
        draw += ["", f"for label, {var} in {group}.items():"]
        draw.append("    " + plot(*series[0], "label=label"))
    elif many_series:
        for i, ((ax, name), label) in enumerate(zip(series, names)):
            # each axes has its own color cycle, so two axes need explicit colors
            color = [f'color="C{i}"'] if twin else []
            draw.append(plot(ax, name, *color, f"label={py_str(label)}"))
        if twin and show_legend:
            handles = ["handles = ax.get_lines() + ax2.get_lines()"]
    else:
        draw.append(plot(*series[0]))

    # ---- axes
    axes = axis_lines("ax", "x", x, labels["x"]) + axis_lines("ax", "y", left, labels["left"])
    if twin:
        axes += axis_lines("ax2", "y", right, labels["right"])

    # ---- legend (on the right-hand axes if present, which is drawn on top)
    key = []
    if show_legend:
        options = ["handles=handles"] if handles else []
        if legend["loc"] != "best":
            options.append(f'loc={py_str(legend["loc"])}')
        key = (handles or []) + [f'{"ax2" if twin else "ax"}.legend({", ".join(options)})']

    imports = ["import matplotlib.pyplot as plt", "import mesa_reader as mr"]
    if any("Line2D" in line for line in key):
        imports.append("from matplotlib.lines import Line2D")
    save = ['# fig.savefig("figure.pdf")', "plt.show()"]
    blocks = [imports, read, draw, axes, key, save]
    return "\n\n".join("\n".join(block) for block in blocks if block) + "\n"
