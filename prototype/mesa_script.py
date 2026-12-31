"""Turn a plot description (a JSON-friendly dict) into a readable Python script.

This module is pure Python with no dependencies, so it can be tested without a
browser. The web page runs the script it returns, exactly as the user sees it.

A plot description ("spec") looks like this; anything marked * is optional:

    {
      "files": [{"name": "history.data", "type": "history",
                 "label"*: "1 Msun", "original"*: "history.data", "color"*: "C3"}],
      "x":      {"column": "log_Teff", <axis options>},
      "left":   {"series": [{"column": "log_L", <series options>}], <axis options>},
      "right"*: {"series": [], <axis options>},
      "notes"*: [{"file": "history.data", "column": "log_L", "text": "TAMS",
                  "row": 211, "model"*: 212, "dx"*: 0, "dy"*: 30}],
      "figure"*: {"width": 6.4, "height": 4.8, "title": "", "font": 10},
      "legend"*: {"show": true, "loc": "best"}
    }

    axis options*:   "label", "log", "flip", "min", "max"
    series options*: "label", "color", "style" (a line style or "points"), "width"

A note labels one row of one file, not a fixed position, so it stays on the
right model when the plotted columns change. dx and dy place its text, in
points, relative to the data.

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
    right = spec.get("right") or {}
    return {
        "x": auto_label([spec["x"]["column"]], metadata),
        "left": auto_label([s["column"] for s in spec["left"]["series"]], metadata),
        "right": auto_label([s["column"] for s in right.get("series", [])], metadata),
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


def all_series(spec):
    """Every series as (axes variable, series), in drawing order."""
    right = spec.get("right") or {}
    return [("ax", s) for s in spec["left"]["series"]] + [
        ("ax2", s) for s in right.get("series", [])
    ]


def grouped_notes(spec):
    """Notes as [((file index, series index), [note, ...]), ...] in drawing order.

    A note whose column is no longer plotted moves to the first series. One
    whose file is not plotted is left out.
    """
    names = [f["name"] for f in spec["files"]]
    columns = [s["column"] for _, s in all_series(spec)]
    groups = {}
    for note in spec.get("notes") or []:
        if note["file"] in names and note["text"]:
            series = columns.index(note["column"]) if note["column"] in columns else 0
            groups.setdefault((names.index(note["file"]), series), []).append(note)
    return sorted(groups.items(), key=lambda item: item[0])


def line_options(series, color=None, style=None):
    """Keyword arguments for one line, leaving out matplotlib's defaults."""
    style = series.get("style") or style
    out = [f"color={color}"] if color else []
    if style == "points":
        out.append('linestyle="none", marker="."')
    elif style:
        out.append(f"linestyle={py_str(style)}")
    if series.get("width") and style != "points":
        out.append(f'linewidth={py_num(series["width"])}')
    return out


def note_lines(spec, var, group, labels):
    """Code that labels chosen models."""
    out, x = [], spec["x"]["column"]
    for (file, index), notes in grouped_notes(spec):
        ax, series = all_series(spec)[index]
        by_model = all(n.get("model") is not None for n in notes)
        if len(spec["files"]) > 1:
            out.append(f"{var} = {group}[{py_str(labels[file])}]")
        out.append(f'for {"model" if by_model else "i"}, text, offset in [')
        for note in notes:
            where = py_num(note["model"]) if by_model else str(int(note["row"]))
            offset = f'({py_num(round(note.get("dx", 0)))}, {py_num(round(note.get("dy", 30)))})'
            out.append(f'    ({where}, {py_str(note["text"])}, {offset}),')
        out.append("]:")
        if by_model:
            out.append(f"    i = {var}.index_of_model_number(model)")
        point = f'({column(var, x)}[i], {column(var, series["column"])}[i])'
        out.append(f"    point = {point}")
        out.append(
            f'    {ax}.annotate(text, point, offset, textcoords="offset points", ha="center",'
        )
        out.append(f'                {" " if ax == "ax2" else ""}arrowprops={{"arrowstyle": "->"}})')
    if out:
        out.insert(0, "# labels: which row, what to write, and how far away (in points)")
        if any(n.get("model") is not None for n in spec["notes"]):
            out[0] = "# labels: which model, what to write, and how far away (in points)"
    return out


def build_script(spec, metadata=None):
    """Return Python source that draws the plot described by `spec`."""
    metadata = metadata or {}
    files, x = spec["files"], spec["x"]
    left, right = spec["left"], spec.get("right") or {}
    if not files:
        raise ValueError("Choose at least one file.")
    if not x.get("column"):
        raise ValueError("Choose a column for the x-axis.")
    if not left["series"]:
        raise ValueError("Choose at least one column for the left y-axis.")

    figure = spec.get("figure") or {}
    legend = {"show": True, "loc": "best", **(spec.get("legend") or {})}
    labels = auto_labels(spec, metadata)
    series = all_series(spec)
    names = [s.get("label") or describe(s["column"], metadata)[0] for _, s in series]
    file_labels = unique_labels(files)
    twin = bool(right.get("series"))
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
        for file, label in zip(files, file_labels):
            read.append(f"    {py_str(label)}: {read_call(file)},{rename_note(file)}")
        read.append("}")
    else:
        read.append(f"{var} = {read_call(files[0])}{rename_note(files[0])}")

    # ---- draw
    size = f'{figure.get("width") or 6.4:g}, {figure.get("height") or 4.8:g}'
    draw = []
    if (figure.get("font") or 10) != 10:
        draw.append(f'plt.rcParams["font.size"] = {py_num(figure["font"])}')
    draw.append(f'fig, ax = plt.subplots(figsize=({size}), layout="constrained")')
    if twin:
        draw.append("ax2 = ax.twinx()")

    def plot(ax, one, options):
        args = [column(var, x["column"]), column(var, one["column"]), *options]
        return f'{ax}.plot({", ".join(args)})'

    handles = []
    if many_files:
        custom = any(f.get("color") for f in files)
        if custom:
            colors = [f.get("color") or f"C{i}" for i, f in enumerate(files)]
            draw.append(f'colors = [{", ".join(map(py_str, colors))}]')
        if not many_series:
            values = f"zip({group}.items(), colors)" if custom else f"{group}.items()"
            target = f"(label, {var}), color" if custom else f"label, {var}"
            draw += ["", f"for {target} in {values}:"]
            options = line_options(series[0][1], "color" if custom else None)
            draw.append("    " + plot(*series[0], [*options, "label=label"]))
        else:
            styles = [LINESTYLES[i % len(LINESTYLES)] for i in range(len(series))]
            color = "color" if custom else 'f"C{i}"'
            draw += ["", "# color shows the file; line style shows the quantity"]
            if custom:
                draw.append(f"for {var}, color in zip({group}.values(), colors):")
            else:
                draw.append(f"for i, {var} in enumerate({group}.values()):")
            for (ax, one), style in zip(series, styles):
                draw.append("    " + plot(ax, one, line_options(one, color, style)))
            handles.append("handles = [")
            for (_, one), name, style in zip(series, names, styles):
                options = ", ".join(line_options(one, '"gray"', style))
                handles.append(f"    Line2D([], [], {options}, label={py_str(name)}),")
            handles.append("]")
            each = "for label, color in zip(%s, colors)" if custom else "for i, label in enumerate(%s)"
            handles.append(f"handles += [Line2D([], [], color={color}, label=label) {each % group}]")
    else:
        # Each axes has its own color cycle, and a hand-picked color does not
        # advance it, so in either case give every line its color.
        explicit = twin or (many_series and any(s.get("color") for _, s in series))
        for i, ((ax, one), name) in enumerate(zip(series, names)):
            color = one.get("color") or (f"C{i}" if explicit else None)
            options = line_options(one, py_str(color) if color else None)
            if many_series:
                options.append(f"label={py_str(name)}")
            draw.append(plot(ax, one, options))
        if twin:
            handles = ["handles = ax.get_lines() + ax2.get_lines()"]

    # ---- axes
    axes = axis_lines("ax", "x", x, labels["x"]) + axis_lines("ax", "y", left, labels["left"])
    if twin:
        axes += axis_lines("ax2", "y", right, labels["right"])
    if figure.get("title"):
        axes.append(f'ax.set_title({py_str(figure["title"])})')

    # ---- legend (on the right-hand axes if present, which is drawn on top)
    key = []
    if show_legend:
        options = ["handles=handles"] if handles else []
        if legend["loc"] != "best":
            options.append(f'loc={py_str(legend["loc"])}')
        key = handles + [f'{"ax2" if twin else "ax"}.legend({", ".join(options)})']

    about = [
        '"""Made with MESA Explorer.',
        "",
        "Run this in the folder that holds your data files. It needs two packages:",
        "    pip install mesa_reader matplotlib",
        '"""',
    ]
    imports = ["import matplotlib.pyplot as plt", "import mesa_reader as mr"]
    if any("Line2D" in line for line in key):
        imports.append("from matplotlib.lines import Line2D")
    notes = note_lines(spec, var, group, file_labels)
    save = ['# fig.savefig("figure.pdf")', "plt.show()"]
    blocks = [about, imports, read, draw, axes, notes, key, save]
    return "\n\n".join("\n".join(block) for block in blocks if block) + "\n"
