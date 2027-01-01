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
      "variables"*: [{"name": "xm", "expression": "mass[0] - mass",
                      "label"*: "m_ext", "units"*: "M_\\odot"}],
      "figure"*: {"width": 6.4, "height": 4.8, "title": "", "font": 10},
      "style"*: {"base": "ggplot", "rc": {"xtick.direction": "in"}, "units": "[]" or "()"},
      "trho"*: {"lines": ["burning", "degeneracy", "radiation", "gamma1"],
                "burning": "eps_nuc" or ["pp", "cno", "tri_alpha"], "mixing": true},
      "hr"*: {"lines": ["radius"]},
      "kipp"*: {"mixing": true, "burning": true},
      "echelle"*: {"delta_nu": 135.1 or null (estimate it)},
      "legend"*: {"show": true, "loc": "best"}
    }

    A GYRE file may also have "freq_units"* (GYRE's name for them, such as "UHZ")
    and "header"* (true if it saves values for the whole star, such as M_star).

    axis options*:   "label", "log", "flip", "min", "max"
    series options*: "label", "color", "style" (a line style or "points"), "width"

A note labels one row of one file, not a fixed position, so it stays on the
right model when the plotted columns change. dx and dy place its text, in
points, relative to the data.

A variable is a quantity built from columns with a numpy-style expression. Any
column name above may name a variable instead. Each variable the plot uses
becomes a small function in the script, such as `def xm(history): ...`.

`metadata` maps column names to rows of data/*_columns.csv.
"""

import ast
import keyword
import re
import unicodedata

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


# --------------------------------------------------------------- variables

# Constants a variable may use, in cgs with MESA's values: (source, comment)
CONSTANTS = {
    "pi": ("np.pi", None),
    "e": ("np.e", None),
    "G": ("6.6743e-8", "cm^3 g^-1 s^-2"),
    "c": ("2.99792458e10", "cm/s"),
    "Msun": ("1.988409870698051e33", "g"),
    "Rsun": ("6.957e10", "cm"),
    "Lsun": ("3.828e33", "erg/s"),
    "au": ("1.495978707e13", "cm"),
    "yr": ("3.15576e7", "s"),
}

ELEMENTWISE = [
    "abs", "sqrt", "exp", "log", "log10", "log2", "sin", "cos", "tan", "arcsin",
    "arccos", "arctan", "sinh", "cosh", "tanh", "floor", "ceil", "sign",
]  # fmt: skip
REDUCTIONS = ["mean", "median", "std", "sum"]

# name: (fewest arguments, most arguments)
FUNCTIONS = {name: (1, 1) for name in ELEMENTWISE + REDUCTIONS + ["cumsum", "len"]}
FUNCTIONS.update(
    max=(1, 2), min=(1, 2), maximum=(2, 2), minimum=(2, 2), gradient=(1, 2),
    trapz=(1, 2), trapezoid=(1, 2), cumtrapz=(1, 2), cumulative_trapezoid=(1, 2),
)  # fmt: skip

# Names the script itself uses, which a variable must not hide
SCRIPT_NAMES = {
    "plt", "mr", "np", "fig", "ax", "ax2", "Line2D", "history", "histories", "profile",
    "profiles", "run", "runs", "colors", "color", "handles", "label", "i", "model",
    "text", "offset", "point", "cumtrapz", "len", "LOGS", "Path", "os", "PLOT_INFO",
    "reference_line", "place_label", "data", "taken", "order", "along", "covers", "guides", "labels", "points", "others", "guide", "text", "rotate", "log_rho", "density", "temperature", "eps", "limit", "width", "times", "mixes",
    "code", "name",
}  # fmt: skip

CUMTRAPZ = '''\
def cumtrapz(y, x=None):
    """Running integral of y over x from the first row (scipy's cumulative_trapezoid)."""
    x = np.arange(len(y)) if x is None else x
    return np.concatenate([[0], np.cumsum((y[1:] + y[:-1]) / 2 * np.diff(x))])'''


class ExpressionError(ValueError):
    pass


def parse_expression(expression):
    """Parse an expression, returning (tree, {placeholder: quoted column name}).

    Backtick-quoted names such as `Re(freq)` always mean columns.
    """
    quoted = {}

    def hold(match):
        key = f"_quoted_{len(quoted)}"
        quoted[key] = match[1]
        return key

    source = re.sub(r"`([^`]*)`", hold, expression.strip())
    if not source:
        raise ExpressionError("The expression is empty.")
    if "`" in source:
        raise ExpressionError("A backtick is not closed.")
    try:
        return ast.parse(source, mode="eval").body, quoted
    except SyntaxError as error:
        where = f" at character {error.offset}" if error.offset else ""
        raise ExpressionError(f"This is not a valid expression{where}.") from None


def referenced_names(tree, quoted):
    """Bare names an expression uses (not functions or quoted columns)."""
    calls = {id(n.func) for n in ast.walk(tree) if isinstance(n, ast.Call)}
    return {
        n.id
        for n in ast.walk(tree)
        if isinstance(n, ast.Name) and id(n) not in calls and n.id not in quoted
    }


OPERATORS = (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Mod, ast.Pow, ast.BitXor)
SCALAR_CALLS = set(REDUCTIONS) | {"len", "trapz", "trapezoid"}


def translate(tree, quoted, var, variables, arrays, needs):
    """Rewrite an expression as numpy code for one run, named `var`.

    Returns (source, is_array). `variables` are the names of other variables,
    `arrays` says which of them are whole columns, and `needs` collects what
    the script must define ("numpy", "cumtrapz", and constant names).
    """

    def code(source):
        return ast.parse(source, mode="eval").body

    # Columns go back in as finished text, so they keep the script's quoting
    columns = {}

    def column_code(name):
        key = f"_column_{len(columns)}"
        columns[key] = column(var, name)
        return ast.Name(key)

    def go(node):
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            return node, False
        if isinstance(node, ast.Name):
            name = node.id
            if name in quoted:
                return column_code(quoted[name]), True
            if name in variables:
                return code(f"{name}({var})"), arrays[name]
            if name in CONSTANTS:
                source, _ = CONSTANTS[name]
                if source.startswith("np."):
                    needs.add("numpy")
                    return code(source), False
                needs.add(name)  # defined once at the top of the script
                return ast.Name(name), False
            return column_code(name), True
        if isinstance(node, ast.BinOp) and isinstance(node.op, OPERATORS):
            (left, a), (right, b) = go(node.left), go(node.right)
            op = ast.Pow() if isinstance(node.op, ast.BitXor) else node.op  # ^ means power
            return ast.BinOp(left, op, right), a or b
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            operand, is_array = go(node.operand)
            return ast.UnaryOp(node.op, operand), is_array
        if isinstance(node, ast.Subscript):
            if isinstance(node.slice, ast.Slice):
                raise ExpressionError("Slices such as x[1:5] are not supported; use x[0] or x[-1].")
            (value, _), (index, _) = go(node.value), go(node.slice)
            return ast.Subscript(value, index, ast.Load()), False
        if isinstance(node, ast.Call):
            return call(node)
        what = {
            ast.Compare: "Comparisons such as x > 0",
            ast.Attribute: "Dots such as history.mass (use column names directly)",
            ast.BoolOp: "and/or",
        }.get(type(node), f"'{ast.unparse(node)}'")
        raise ExpressionError(f"{what} are not supported in variables.")

    def call(node):
        name = node.func.id if isinstance(node.func, ast.Name) else None
        if name not in FUNCTIONS:
            raise ExpressionError(f"Unknown function '{name or ast.unparse(node.func)}'.")
        if node.keywords:
            raise ExpressionError(f"{name}() takes no keyword arguments.")
        low, high = FUNCTIONS[name]
        if not low <= len(node.args) <= high:
            count = low if low == high else f"{low} or {high}"
            raise ExpressionError(f"{name}() takes {count} argument{'s' * (high > 1)}, not {len(node.args)}.")
        args, arrays_in = zip(*map(go, node.args))
        args = list(args)
        if name == "len":
            return ast.Call(ast.Name("len"), args, []), False
        if name in ("cumtrapz", "cumulative_trapezoid"):
            needs.update({"numpy", "cumtrapz"})
            return ast.Call(ast.Name("cumtrapz"), args, []), True
        needs.add("numpy")
        target = {"trapz": "trapezoid", "cumulative_trapezoid": "cumtrapz"}.get(name, name)
        if name in ("max", "min"):
            target = {"max": "maximum", "min": "minimum"}[name] if len(args) == 2 else name
        is_array = any(arrays_in) and not (name in SCALAR_CALLS or (name in ("max", "min") and len(args) == 1))
        return ast.Call(code(f"np.{target}"), args, []), is_array

    tree, is_array = go(tree)
    source = ast.unparse(ast.fix_missing_locations(tree))
    return re.sub(r"_column_\d+", lambda m: columns[m[0]], source), is_array


def name_problem(name, taken):
    """Why `name` cannot name a variable, or None."""
    if not name.isidentifier() or keyword.iskeyword(name) or name.startswith("_"):
        return f"'{name}' is not a valid name: use letters, digits and _, starting with a letter."
    if name in FUNCTIONS or name in CONSTANTS or name in SCRIPT_NAMES:
        return f"'{name}' is already used by MESA Explorer's scripts."
    if name in taken:
        return f"Another variable is already named '{name}'."
    return None


def name_problems(variables):
    """A problem message (or None) for each variable's name, in order."""
    taken, problems = set(), []
    for v in variables:
        problems.append(name_problem(v["name"], taken))
        taken.add(v["name"])
    return problems


def check_variables(variables):
    """A problem message (or None) for each variable definition, in order."""
    problems, parsed, taken = [], {}, set()
    for v in variables:
        problem = name_problem(v["name"], taken)
        taken.add(v["name"])
        if not problem:
            try:
                parsed[v["name"]] = parse_expression(v["expression"])
            except ExpressionError as error:
                problem = str(error)
        problems.append(problem)
    names = set(parsed)
    for i, v in enumerate(variables):
        if problems[i]:
            continue
        try:
            tree, quoted = parsed[v["name"]]
            translate(tree, quoted, "run", names, dict.fromkeys(names, True), set())
            dependency_order(parsed, [v["name"]])
        except ExpressionError as error:
            problems[i] = str(error)
    return problems


def dependency_order(parsed, wanted):
    """The variables `wanted` needs, each after the ones it uses."""
    order, state = [], {}

    def visit(name, path):
        if state.get(name) == "done":
            return
        if state.get(name) == "visiting":
            loop = path[path.index(name):] + [name]
            raise ExpressionError(f"Variables refer to each other in a loop: {' → '.join(loop)}.")
        state[name] = "visiting"
        for used in sorted(referenced_names(*parsed[name]) & set(parsed)):
            visit(used, path + [name])
        state[name] = "done"
        order.append(name)

    for name in wanted:
        visit(name, [])
    return order


def variable_code(spec, var, used):
    """Definitions for the variables among `used`: (lines, needs)."""
    defined = {v["name"]: v for v in spec.get("variables") or [] if v.get("expression")}
    wanted = [name for name in dict.fromkeys(used) if name in defined]
    if not wanted:
        return [], set()
    parsed = {}
    for name, v in defined.items():
        try:
            parsed[name] = parse_expression(v["expression"])
        except ExpressionError as error:
            raise ExpressionError(f"Variable {name}: {error}") from None
    needs, arrays, lines = set(), {}, []
    for name in dependency_order(parsed, wanted):
        try:
            source, arrays[name] = translate(*parsed[name], var, set(defined), arrays, needs)
        except ExpressionError as error:
            raise ExpressionError(f"Variable {name}: {error}") from None
        if not arrays[name]:
            # A single number, such as trapz(y, x), plots as a flat line
            needs.add("numpy")
            source = f"np.full(len({var}.bulk_data), {source})"
        lines += ["", f"def {name}({var}):", f"    return {source}"]
    return lines[1:], needs


def quantity(var, name, variables):
    """Source for a column or a variable of one run."""
    return f"{name}({var})" if name in variables else column(var, name)


def variable_names(spec):
    return {v["name"] for v in spec.get("variables") or [] if v.get("expression")}


def with_variable_labels(spec, metadata):
    """Metadata extended with each variable's label and units."""
    rows = dict(metadata)
    for v in spec.get("variables") or []:
        name = v.get("label") or v["name"]
        rows[v["name"]] = {
            "series_name": name, "axis_name": name,
            "units": v.get("units") or "", "data_logarithmic": "false",
        }  # fmt: skip
    return rows


# -------------------------------------------------------- T-rho diagrams
#
# Plots of temperature against density can carry pgstar's reference lines
# (where burning starts, degeneracy, radiation pressure, instability), and a
# single profile can show where the star burns and how it mixes.

DENSITY = {"logRho", "Rho", "log_center_Rho", "center_Rho", "log_cntr_Rho", "cntr_Rho"}
TEMPERATURE = {"logT", "T", "log_center_T", "center_T", "log_cntr_T", "cntr_T"}

# pgstar's reference lines: family -> (file in $MESA_DIR/data/star_data/plot_info, label, style)
REFERENCE_LINES = {
    "burning": [
        ("hydrogen_burn", "H burn", "gray_dashed"),
        ("helium_burn", "He burn", "gray_dashed"),
        ("carbon_burn", "C burn", "gray_dashed"),
        ("oxygen_burn", "O burn", "gray_dashed"),
    ],
    "degeneracy": [("psi4", r"$\epsilon_\mathrm{F} / kT \approx 4$", 'color="gray", linestyle=":", rotate=True')],
    "gamma1": [("gamma_4_thirds", r"$\Gamma_1 < 4/3$", 'color="goldenrod", times=1.5')],
}
GRAY_DASHED = 'color="gray", linestyle="--"'
RADIATION_LABEL = r"$P_\mathrm{rad} \approx P_\mathrm{gas}$"

# MESA's mixing types (const_def.f90) and pgstar's colors for them
MIXING = [
    (0, "no mixing", "seagreen"),
    (1, "convection", "lightskyblue"),
    (2, "overshoot", "tan"),
    (3, "semiconvection", "slategray"),
    (4, "thermohaline", "plum"),
    (5, "rotation", "mediumseagreen"),
    (9, "leftover convection", "royalblue"),
]
MIXING_LINE = "seagreen"  # the profile beneath its mixing colors, as pgstar's "no mixing"
# Widths are multiples of the profile's own line width
BURNING = [
    (1, "gold", 2.5, r"$\epsilon_\mathrm{nuc} > 1$ erg g$^{-1}$ s$^{-1}$"),
    (1e3, "coral", 3.25, r"$\epsilon_\mathrm{nuc} > 10^3$ erg g$^{-1}$ s$^{-1}$"),
    (1e7, "crimson", 4, r"$\epsilon_\mathrm{nuc} > 10^7$ erg g$^{-1}$ s$^{-1}$"),
]


def trho_axes(spec):
    """(x is logged, y is logged) if the plot is temperature against density, else None."""
    x = spec["x"]["column"]
    left = [s["column"] for s in spec["left"]["series"]]
    if x in DENSITY and left and all(c in TEMPERATURE for c in left):
        return x.startswith("log"), left[0].startswith("log")
    return None


def trho_decorations(spec, var, x_source, y_source):
    """Burning bands and mixing colors along one profile: (lines, needs)."""
    extras = spec.get("trho") or {}
    burning, mixing = extras.get("burning"), extras.get("mixing")
    if not (burning or mixing) or len(spec["files"]) != 1 or not trho_axes(spec):
        return [], set()
    lines = [
        "",
        "# Where the star burns (bands behind) and how it mixes (colors along it), as pgstar shows them",
        f"density, temperature = {x_source}, {y_source}",
        "width = ax.get_lines()[0].get_linewidth()  # the profile's, so the bands follow it",
    ]
    if burning:
        if isinstance(burning, list):
            lines.append("# eps_nuc is not in this file, so its reaction categories stand in")
            lines.append(f"eps = {' + '.join(column(var, c) for c in burning)}")
        else:
            lines.append(f"eps = {quantity(var, burning, variable_names(spec))}")
        lines += [
            "for order, (limit, color, times, label) in enumerate([",
            *(f"    ({py_num(a)}, {py_str(b)}, {c}, {py_str(d)})," for a, b, c, d in BURNING),
            "]):",
            "    if (eps > limit).any():  # stronger burning is wider, and goes on top",
            "        ax.plot(density, np.where(eps > limit, temperature, np.nan), color=color,",
            '                linewidth=times * width, solid_capstyle="round", zorder=0.5 + order / 100, label=label)',
        ]
    if mixing:
        lines += [
            "for code, name, color in [",
            *(f"    ({a}, {py_str(b)}, {py_str(c)})," for a, b, c in MIXING),
            "]:",
            f"    mixes = {column(var, 'mixing_type')} == code",
            "    if mixes.any():",
            "        ax.plot(density, np.where(mixes, temperature, np.nan), color=color,",
            '                linewidth=width, solid_capstyle="butt", zorder=2.5, label=name)',
        ]
    return lines, {"numpy"}


# Helpers every script with reference lines gets. LOG_X, LOG_Y, X, Y and QUANTITIES are filled in.
REFERENCE_HELPERS = r'''
def along(line):
    """Points every two pixels along a line, in display coordinates."""
    xy = line.get_transform().transform(line.get_xydata())
    xy = xy[np.isfinite(xy).all(axis=1)]
    t = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(xy, axis=0).T))])  # distance from the start
    s = np.arange(0, t[-1], 2)
    return np.column_stack([np.interp(s, t, xy[:, 0]), np.interp(s, t, xy[:, 1])])


def covers(box, points):
    """How many points lie under a box, both in display coordinates."""
    return np.count_nonzero((points[:, 0] > box.x0) & (points[:, 0] < box.x1)
                            & (points[:, 1] > box.y0) & (points[:, 1] < box.y1))


def place_label(text, x, y, taken, points, lines, rotate):
    """Slide a label along its line to where it covers the least data (then fewest other
    reference lines), inside the plot and clear of other labels. A rotated label lies along it."""
    inside, best = ax.get_window_extent(), None
    xy = ax.transData.transform(np.column_stack([x, y]))
    for i in np.linspace(len(x) - 1, 0, 25).astype(int):  # from where the line leaves the plot
        # Ways to put the label at this point: alignment, offset in points, angle
        if rotate:  # along the line, just above or just below it
            dx, dy = xy[min(i + 1, len(x) - 1)] - xy[max(i - 1, 0)]
            angle = np.degrees(np.arctan2(dy, dx))
            angle = (angle + 90) % 180 - 90  # never upside down
            normal = 3 * np.array([-np.sin(np.radians(angle)), np.cos(np.radians(angle))])
            choices = [("center", "bottom", tuple(normal), angle), ("center", "top", tuple(-normal), angle)]
        else:  # level, in any of the four corners around the point
            choices = [("right", "top", (-3, -3), 0), ("left", "bottom", (3, 3), 0),
                       ("right", "bottom", (-3, 3), 0), ("left", "top", (3, -3), 0)]
        for ha, va, offset, angle in choices:
            text.xy, text.xyann = (x[i], y[i]), offset
            text.set(ha=ha, va=va, rotation=angle, rotation_mode="anchor")
            box = text.get_window_extent().expanded(1.1, 1.3)
            if not (inside.contains(box.x0, box.y0) and inside.contains(box.x1, box.y1)):
                continue
            # Covering data is bad, a reference line a tenth as bad, and another label out of the question
            covered = covers(box, points) + covers(box, lines) / 10 + 10**6 * sum(map(box.overlaps, taken))
            if best is None or covered < best[0]:
                best = covered, (x[i], y[i]), offset, ha, va, angle
    if best is None:
        text.remove()  # no room for it
        return
    _, text.xy, text.xyann, ha, va, angle = best
    text.set(ha=ha, va=va, rotation=angle, rotation_mode="anchor")
    taken.append(text.get_window_extent())


def reference_line(LOG_X, LOG_Y, label, times=0.6, rotate=False, **style):
    """Draw a line given in QUANTITIES, and label it (along the line, if rotate).

    Its width is `times` the style's line width."""
    x, y = X, Y
    ax.plot(x, y, linewidth=times * plt.rcParams["lines.linewidth"], zorder=1, **style)
    guides.append(ax.get_lines()[-1])
    # Only the part in view can hold the label, which place_label positions later
    (x0, x1), (y0, y1) = sorted(ax.get_xlim()), sorted(ax.get_ylim())
    seen = (x > x0) & (x < x1) & (y > y0) & (y < y1)
    if seen.any():
        text = ax.annotate(label, (0, 0), xytext=(0, 0), textcoords="offset points", color=style.get("color"), fontsize="small")
        labels.append((text, x[seen], y[seen], guides[-1], rotate))
'''

LOG_LIMITS = '''
def log_limits(limits, least):
    """Log of an axis's limits. A linear axis may reach zero, so stop at `least` times its top."""
    low, high = sorted(limits)
    return np.log10([low if low > 0 else least * high, high])
'''

ROUND_RADII = '''
def round_radii(low, high):
    """Round numbers between two radii: powers of ten, or closer together if few of those fit."""
    decades = 10.0 ** np.arange(np.floor(np.log10(low)), np.ceil(np.log10(high)) + 1)
    choices = [np.outer(decades, steps).ravel() for steps in ([1], [1, 3], [1, 2, 5])]
    for radii in [*choices, MaxNLocator(6).tick_values(low, high)]:
        radii = radii[(radii > low) & (radii < high)]
        if len(radii) >= 4:
            break
    return radii
'''


def reference_script(x_name, y_name, axes, quantities, draw, extra=()):
    """Lines of script that define the helpers, draw reference lines with `draw`, then label them.

    `extra` holds more helpers, as (name, what it does, source)."""
    x_log, y_log = axes
    filled = {
        "LOG_X": x_name, "LOG_Y": y_name, "QUANTITIES": quantities,
        "x, y = X, Y": f"x, y = {x_name if x_log else f'10**{x_name}'}, {y_name if y_log else f'10**{y_name}'}",
    }  # fmt: skip
    helpers = REFERENCE_HELPERS
    for blank, text in filled.items():
        helpers = helpers.replace(blank, text)
    about = [
        ("reference_line", "draws one line, and saves its label for later"),
        ("place_label", "moves a label along its line to the clearest spot"),
        ("along, covers", "used by place_label to measure what a label would hide"),
        *((name, what) for name, what, _ in extra),
    ]
    return [
        "# ------------------------- helpers for the reference lines -------------------------",
        "#",
        "# The reference lines are guides drawn behind the data. Most of the work is in their",
        "# labels: each should sit on its own line without hiding the data or another label.",
        "# That depends on the finished layout, so all lines are drawn first and labeled last.",
        "#",
        *(f"#   {name:<16}{what}" for name, what in about),
        "#",
        "# To change which lines appear or how they look, skip to \"draw the reference lines\".",
        "",
        *"\n".join([helpers, *(source for _, _, source in extra)]).splitlines(),
        "",
        "",
        "# ---------------------------- draw the reference lines -----------------------------",
        "",
        "ax.set(xlim=ax.get_xlim(), ylim=ax.get_ylim())  # keep the data's limits",
        "data = [line for a in fig.axes for line in a.get_lines()]  # everything drawn so far",
        "guides, labels = [], []  # filled in by reference_line",
        "",
        *draw,
        "",
        "# Label them, now that everything is drawn",
        "fig.draw_without_rendering()  # settle the layout, so labels can see where everything is",
        "points = np.vstack([line.get_transform().transform(line.get_xydata()) for line in data])",
        "taken = [ax.get_legend().get_window_extent()] if ax.get_legend() else []  # boxes labels must avoid",
        "for text, x, y, line, rotate in labels:",
        "    others = [along(guide) for guide in guides if guide is not line]",
        "    place_label(text, x, y, taken, points, np.vstack(others) if others else np.empty((0, 2)), rotate)",
    ]


def trho_reference_lines(spec):
    """pgstar's reference lines, drawn from MESA's own data: (lines, needs)."""
    axes = trho_axes(spec)
    families = (spec.get("trho") or {}).get("lines") or []
    if not axes or not families:
        return [], set()
    lines = [
        "# These lines come from pgstar. They need MESA's data: set MESA_DIR, or point",
        "# PLOT_INFO at a copy of $MESA_DIR/data/star_data/plot_info.",
        'PLOT_INFO = Path(os.environ.get("MESA_DIR", "")) / "data" / "star_data" / "plot_info"',
        "",
    ]
    load = "*np.loadtxt(PLOT_INFO / f\"{name}.data\", unpack=True)"
    if "burning" in families:
        lines.append("for name, label in [")
        lines += [f"    ({py_str(name)}, {py_str(label)})," for name, label, _ in REFERENCE_LINES["burning"]]
        lines += ["]:", f"    reference_line({load}, label, {GRAY_DASHED})"]
    for family in ("degeneracy", "gamma1"):
        if family in families:
            for name, label, style in REFERENCE_LINES[family]:
                lines.append(f"reference_line(*np.loadtxt(PLOT_INFO / {py_str(name + '.data')}, unpack=True), {py_str(label)}, {style})")
    if "radiation" in families:
        lines += [
            "log_rho = np.linspace(-12, 12, 241)  # P_rad = P_gas, as pgstar draws it",
            "reference_line(log_rho, np.log10(3.2e7) + (log_rho - np.log10(0.7)) / 3,",
            f'               {py_str(RADIATION_LABEL)}, color="gray", linestyle="-.", rotate=True)',
        ]
    return reference_script("log_rho", "log_T", axes, "log density and log temperature", lines), {"numpy", "os"}


# ----------------------------------------------------------- HR diagrams
#
# Luminosity (in L_sun) against effective temperature can carry lines of
# constant radius, from L = 4 pi R^2 sigma Teff^4.

EFFECTIVE_TEMPERATURE = {"log_Teff", "Teff", "effective_T"}
LUMINOSITY = {"log_L", "L", "luminosity"}


def hr_axes(spec):
    """(x is logged, y is logged) if the plot is luminosity against effective temperature, else None."""
    x = spec["x"]["column"]
    left = [s["column"] for s in spec["left"]["series"]]
    if x in EFFECTIVE_TEMPERATURE and left and all(c in LUMINOSITY for c in left):
        return x.startswith("log"), left[0].startswith("log")
    return None


def hr_reference_lines(spec):
    """Lines of constant radius, at round radii that suit the axis limits: (lines, needs)."""
    axes = hr_axes(spec)
    if not axes or "radius" not in ((spec.get("hr") or {}).get("lines") or []):
        return [], set()

    def log_limits(which, logged):
        if logged:
            return f"np.sort(ax.get_{which}lim())"
        return f"log_limits(ax.get_{which}lim(), {1e-2 if which == 'x' else 1e-3:g})"

    draw = [
        "# Constant radius: L = R^2 (Teff / Teff_sun)^4 in solar units, a straight line in the logs",
        "LOG_TEFF_SUN = np.log10(5772)",
        f"log_Teff, log_L = {log_limits('x', axes[0])}, {log_limits('y', axes[1])}  # what is in view",
        "log_R = log_L / 2 - 2 * (log_Teff[::-1] - LOG_TEFF_SUN)  # smallest and largest in view, in R_sun",
        "for radius in round_radii(*10**log_R):",
        "    ends = np.clip(LOG_TEFF_SUN + (log_L - 2 * np.log10(radius)) / 4, *log_Teff)  # where it leaves the plot",
        "    line = np.linspace(*ends, 200)",
        "    reference_line(line, 2 * np.log10(radius) + 4 * (line - LOG_TEFF_SUN),",
        '                   rf"${radius:g}\\,R_\\odot$", color="gray", linestyle="--", rotate=True)',
    ]
    extra = [("round_radii", "picks round radii that suit the axis limits", ROUND_RADII)]
    if not all(axes):
        extra.insert(0, ("log_limits", "log of an axis's limits, even if it reaches zero", LOG_LIMITS))
    script = reference_script(
        "log_Teff", "log_L", axes, "log effective temperature and log luminosity", draw, extra)
    return script, {"numpy", "MaxNLocator"}


def reference_lines(spec):
    """Reference lines for the kinds of plot that have them: (lines, needs)."""
    return hr_reference_lines(spec) if hr_axes(spec) else trho_reference_lines(spec)


# --------------------------------------------------------- Kippenhahn diagrams
#
# Masses against age or model number can show where one history's star mixes and
# burns. mkipp2 finds the regions (and draws them, if burning is shown).

KIPP_X = {"star_age", "model_number"}

# MESA's mixing types, with mkipp2's colors and hatching for them
KIPP_MIXING = [
    (1, "Convection", "chartreuse", "//"),
    (2, "Overshooting", "purple", "x"),
    (3, "Semiconvection", "hotpink", r"\\"),
    (4, "Thermohaline", "gold", "||"),
]
BURNING_LABEL = (r"$\mathrm{sgn}(\epsilon_\mathrm{net})\,\log_{10}\max(1, |\epsilon_\mathrm{net}|)$"
                 r"  [erg g$^{-1}$ s$^{-1}$]")


def kipp_regions(spec):
    """Which of "mixing" and "burning" to shade: none unless one history's masses are plotted over time."""
    left = [s["column"] for s in spec["left"]["series"]]
    suits = (len(spec["files"]) == 1 and spec["files"][0].get("type") == "history" and spec["x"]["column"] in KIPP_X
             and left and all(c == "star_mass" or c.endswith("core_mass") for c in left))
    return {k for k in ("mixing", "burning") if suits and (spec.get("kipp") or {}).get(k)}


def kipp_decorations(spec, twin):
    """Mixing and burning regions behind the curves: (lines, needs)."""
    regions = kipp_regions(spec)
    if not regions:
        return [], set()
    years = 'time_units="yr", ' if spec["x"]["column"] == "star_age" else ""  # not mkipp2's usual Myr
    shown = " and ".join(name for name in ("mixing", "burning") if name in regions)
    lines = [
        "",
        f"# Where the star is {shown}, from the regions in the history file",
        "for line in ax.get_lines():",
        "    line.set_zorder(3)  # keep the curves above the regions",
        f"kipp = mkipp2.KippenhahnDiagram(history_paths=[LOGS / {py_str(spec['files'][0]['name'])}],",
        f"                                xaxis={py_str(spec['x']['column'])}, {years}load_profiles=False)",
    ]
    if "burning" in regions:
        hide = "" if "mixing" in regions else (
            "\n                                 show_conv=False, show_over=False, show_semi=False, show_therm=False,")
        lines += [
            f"regions = kipp.plot_burning_regions(axis=ax, core_masses=[], show_mixing_legend=False,{hide}",
            "                                 decorate_plot=False, save_file=False)",
            f"fig.colorbar(regions.contour_plot, ax={'[ax, ax2]' if twin else 'ax'},",
            f"             label={py_str(BURNING_LABEL)})",
        ]
        return lines, {"mkipp2"}
    lines += [
        "for code, name, color, hatch in [",
        *(f"    ({a}, {py_str(b)}, {py_str(c)}, {py_str(d)})," for a, b, c, d in KIPP_MIXING),
        "]:",
        "    zones = [zone for zone, kind in zip(kipp.mixing_zones.zones, kipp.mixing_zones.mix_types) if kind == code]",
        "    if zones:",
        '        ax.add_patch(PathPatch(Outline.make_compound_path(*zones), facecolor="none", edgecolor=color,',
        "                               hatch=hatch, alpha=0.8, label=name))",
        "ax.margins(0)",
    ]
    return lines, {"mkipp2", "PathPatch"}


# ----------------------------------------------------------- echelle diagrams
#
# GYRE frequencies against themselves would be a diagonal line, so that choice
# of columns means an echelle diagram: frequencies folded by the large
# separation, which stacks the modes of each degree l into a ridge.

FREQUENCIES = {"Re(freq)", "freq_re", "freq"}
FREQ_UNITS = {"HZ": "Hz", "UHZ": "μHz", "RAD_PER_SEC": "rad/s", "CYC_PER_DAY": "cycles/day"}
MARKERS = "o^sDv<P*"  # for l = 0, 1, 2, ...


def is_echelle(spec):
    """Whether the plot is GYRE frequencies folded by the large separation."""
    x, left = spec["x"]["column"], [s["column"] for s in spec["left"]["series"]]
    return (spec.get("echelle") is not None and x in FREQUENCIES and left == [x] and x not in variable_names(spec)
            and not (spec.get("right") or {}).get("series") and all(f.get("type") == "gyre" for f in spec["files"]))


def echelle_labels(spec):
    """Axis labels (x, y), with units if every file says it uses the same ones."""
    units = {FREQ_UNITS.get(f.get("freq_units")) for f in spec["files"]}
    units = to_mathtext(units.pop() or "") if len(units) == 1 else ""
    brackets = (spec.get("style") or {}).get("units", "[]") == "[]"
    return tuple(with_units(name, units, False, brackets) for name in (r"Frequency modulo $\Delta\nu$", "Frequency"))


def echelle_lines(spec, var, group):
    """Code that draws the modes: (drawing, legend handles)."""
    freq = column(var, spec["x"]["column"])
    files, chosen = spec["files"], spec["echelle"].get("delta_nu")
    many = len(files) > 1
    lines = ["", "# Echelle diagram: folding by the large separation stacks the modes of each degree l into a ridge"]
    if chosen:
        lines.append(f"delta_nu = {py_num(chosen)}  # large separation, in the units of the frequencies")
    else:
        one = "first" if many else var
        if many:
            lines.append(f"first = next(iter({group}.values()))  # one separation for all, so the ridges can be compared")
        lines += [
            f"lowest = np.unique({column(one, spec['x']['column'])}[{one}.l == {one}.l.min()])  # the lowest degree, usually l = 0",
            "if len(lowest) < 2:",
            '    raise ValueError("There are too few modes to estimate the large separation, so set it yourself.")',
            "delta_nu = np.median(np.diff(lowest))  # their typical spacing; adjust it to straighten the ridges",
        ]
    lines.append(f"markers = {py_str(MARKERS)}  # for l = 0, 1, 2, ...")

    def modes(color, label=""):
        return [
            f"for degree in np.unique({var}.l):",
            f"    freq = {freq}[{var}.l == degree]",
            f'    ax.plot(freq % delta_nu, freq, color={color}, linestyle="none", marker=markers[degree % len(markers)],',
            f"            markersize=5{label})",
        ]

    handles = []
    if many:
        colors = [f.get("color") or f"C{i}" for i, f in enumerate(files)]
        lines += [f"colors = [{', '.join(map(py_str, colors))}]", "", "# color shows the file; the marker shows the degree",
                  f"for {var}, color in zip({group}.values(), colors):"]
        lines += ["    " + line for line in modes("color")]
        handles = [
            f"degrees = np.unique(np.concatenate([{var}.l for {var} in {group}.values()]))",
            'handles = [Line2D([], [], color="gray", linestyle="none", marker=markers[degree % len(markers)],',
            '                  label=rf"$\\ell = {degree}$") for degree in degrees]',
            f"handles += [Line2D([], [], color=color, label=label) for label, color in zip({group}, colors)]",
        ]
    else:
        lines += modes('f"C{degree % 10}"', ', label=rf"$\\ell = {degree}$"')
    return [*lines, "ax.set_xlim(0, delta_nu)"], handles


# ------------------------------------------------------------------- style

# Settings a style may not change here, and why
NEEDS_LATEX = "needs LaTeX, which is not available in the browser"
OURS = "MESA Explorer sets this itself"
NOT_STYLE = "not a style setting"
FIXED = {
    "figure.figsize": OURS, "figure.dpi": OURS, "savefig.dpi": OURS, "savefig.bbox": OURS,
    "savefig.pad_inches": OURS, "savefig.format": OURS, "figure.autolayout": OURS,
    "figure.constrained_layout.use": OURS, "text.usetex": NEEDS_LATEX,
}  # fmt: skip
# matplotlib's own list of settings styles ignore
NOT_STYLES = {
    "backend", "backend_fallback", "interactive", "toolbar", "timezone", "date.epoch",
    "savefig.directory", "tk.window_focus", "docstring.hardcopy", "figure.max_open_warning",
    "figure.raise_window",
}  # fmt: skip


def style_problem(key):
    """Why a style may not set `key`, or None."""
    if key in FIXED:
        return FIXED[key]
    if key.startswith(("text.latex.", "pgf.")):
        return NEEDS_LATEX
    if key in NOT_STYLES or key.startswith("webagg."):
        return NOT_STYLE
    return None


def strip_comment(line):
    """Everything before the first # that is not inside double quotes."""
    inside = False
    for i, char in enumerate(line):
        if char == '"':
            inside = not inside
        elif char == "#" and not inside:
            return line[:i].strip()
    return line.strip()


def parse_style(text):
    """Read an .mplstyle file: ({key: value}, [[key or line, why it was left out], ...]).

    Values stay as the text the file gave; matplotlib understands them so.
    """
    settings, dropped = {}, []
    for line in text.splitlines():
        line = strip_comment(line)
        if not line:
            continue
        key, colon, value = (part.strip() for part in line.partition(":"))
        if not colon or not key:
            dropped.append([line, "not a setting (expected key: value)"])
            continue
        if len(value) > 1 and value[0] == value[-1] == '"':
            value = value[1:-1]
        problem = style_problem(key)
        if problem:
            dropped.append([key, problem])
        else:
            settings[key] = value
    return settings, dropped


def style_value(value):
    """A setting as .mplstyle text."""
    if isinstance(value, (list, tuple)):
        return ", ".join(style_value(v) for v in value)
    text = str(value)
    if re.fullmatch(r"#[0-9A-Fa-f]{3,8}", text):
        return text[1:]  # colors need no #, which would start a comment
    return f'"{text}"' if "#" in text else text


def style_lines(spec):
    """Lines that give the figure its look, or none for matplotlib's defaults."""
    style = spec.get("style") or {}
    base = style.get("base") or "default"
    settings = {k: v for k, v in (style.get("rc") or {}).items() if not style_problem(k)}
    lines = []
    if base != "default":
        lines.append(f"plt.style.use({py_str(base)})")
    if settings:
        lines += ["plt.style.use({", *(f"    {py_str(k)}: {py_str(v)}," for k, v in settings.items()), "})"]
    if lines:
        lines.insert(0, "# The look of the figure. Download > Style file saves it as an .mplstyle file.")
    return lines


# ------------------------------------------------------------------ labels


# LaTeX-style commands people type in labels, and their Unicode look-alikes
SYMBOLS = {
    "odot": "☉", "sun": "☉", "nabla": "∇", "partial": "∂", "infty": "∞", "int": "∫", "pm": "±",
    "times": "×", "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ",
    "epsilon": "ε", "zeta": "ζ", "eta": "η", "theta": "θ", "kappa": "κ",
    "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ", "pi": "π", "rho": "ρ",
    "sigma": "σ", "tau": "τ", "phi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω",
    "Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Sigma": "Σ",
    "Phi": "Φ", "Omega": "Ω",
}  # fmt: skip

# Letters in any alphabet and ASCII digits, but not _ or ² (Python counts ² as a letter)
WORD = r"(?:(?![⁰¹²³⁴⁵⁶⁷⁸⁹₀-₉])[^\W\d_]|[0-9])+"


# Unicode the metadata uses, as math commands: every font set can draw those
COMMANDS = {char: name for name, char in SYMBOLS.items() if name != "sun"}
RAISED = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻", "0123456789+-")
LOWERED = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")


def dotted(letter):
    """One character for a letter with a dot: Ṁ for M, or a private stand-in for the few Unicode lacks (J, L)."""
    both = unicodedata.normalize("NFC", letter + "\u0307")
    return both if len(both) == 1 else chr(0xE000 + ord(letter))


DOTTED = {dotted(c): c for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"}


def to_mathtext(text):
    """Convert label markup to matplotlib math.

    Accepts `M_{☉}`, `M_\\odot`, `L_He`, `10^33` and `^{1}H`. As in the main
    app, a bare _ or ^ takes the whole following word or number (what the
    metadata's `L_He` and `T_surf` mean), and a chain like `T_eff_polar` is one
    subscript. Symbols (ρ, ∇, Ṁ), superscripts (cm³) and subscripts (γ₁) become
    math too, since fonts such as Times and Computer Modern lack them. Text that already contains `$` is
    left for matplotlib as is.
    """
    if "$" in text:
        return text
    text = re.sub(r"\\dot\s*(?:\{([A-Za-z])\}|([A-Za-z]))", lambda m: dotted(m[1] or m[2]), text)
    text = re.sub("([A-Za-z])\u0307", lambda m: dotted(m[1]), text)
    text = re.sub(r"[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+", lambda m: f"^{{{m[0].translate(RAISED)}}}", text)
    text = re.sub(r"[₀₁₂₃₄₅₆₇₈₉]+", lambda m: f"_{{{m[0].translate(LOWERED)}}}", text)
    # \0 ends a command that came from a symbol: a space if a letter follows, else nothing
    text = "".join(f"\\{COMMANDS[c]}\0" if c in COMMANDS else c for c in text)
    bare = rf"([_^])(\\[A-Za-z]+|[+-]?\d+(?:\.\d+)?|{WORD}(?:_{WORD})*)"
    text = re.sub(bare, lambda m: f"{m[1]}{{{m[2].replace('_', ' ')}}}", text)

    def convert(match):
        base, mark, inner = match.groups(default="")
        inner = re.sub("\0(?=[A-Za-z])", " ", inner).replace("\0", "")
        if not re.fullmatch(r"\\[A-Za-z]+|[-+\d.]+|\w", inner):
            inner = r"\mathrm{" + inner.strip().replace(" ", r"\ ") + "}"
        return f"${base}{mark}{{{inner}}}$"

    text = re.sub(r"(\b[A-Za-z])?([_^])\{([^}]*)\}", convert, text)
    # Commands left outside math become math of their own
    parts = text.split("$")
    parts[::2] = [re.sub(r"\\[A-Za-z]+\0?", lambda m: f"${m[0].rstrip(chr(0))}$", p) for p in parts[::2]]
    # Ṁ has stood for \dot{M} so far, so that it counted as one letter
    parts = "$".join(parts).split("$")
    for i, part in enumerate(parts):
        wrap = "" if i % 2 else "$"
        parts[i] = "".join(rf"{wrap}\dot{{{DOTTED[c]}}}{wrap}" if c in DOTTED else c for c in part)
    # Join neighbouring math, keeping a command apart from a letter after it
    text = re.sub(r"(\\[A-Za-z]+)\$\$(?=[A-Za-z])", r"\1 ", "$".join(parts)).replace("$$", "")
    return re.sub("\0(?=[A-Za-z])", " ", text).replace("\0", "")


# mesa_reader un-logs on request: `profile.Rho` is 10**logRho when only logRho exists
LOG_PREFIXES = ["log_", "log", "lg_", "lg"]


def describe(name, metadata):
    """(series name, axis name, units, is log) for a column."""
    row = metadata.get(name)
    linear = not row and next((metadata[p + name] for p in LOG_PREFIXES if p + name in metadata), None)
    row = row or linear
    if row:
        return (
            to_mathtext(row["series_name"]) or name,
            to_mathtext(row["axis_name"]),
            to_mathtext(row["units"]),
            not linear and str(row["data_logarithmic"]).lower() == "true",
        )
    isotope = re.fullmatch(r"([a-z]{1,2})(\d+)", name)
    if isotope:
        element, mass = isotope.groups()
        return f"$^{{{mass}}}${element.capitalize()}", "Mass Fraction", "", False
    return name, "", "", False


def with_units(name, units, is_log, brackets=True):
    """`Luminosity [erg/s]`, or in parentheses; logs as `log10 L [L☉]` or `log10(L / L☉)`."""
    if not units:
        return rf"$\log_{{10}}$ {name}" if is_log else name
    if brackets:
        return rf"$\log_{{10}}$ {name} [{units}]" if is_log else f"{name} [{units}]"
    return rf"$\log_{{10}}$({name} / {units})" if is_log else f"{name} ({units})"


def auto_label(columns, metadata, brackets=True):
    """A sensible axis label for whatever columns share the axis."""
    info = [describe(c, metadata) for c in columns]
    if not info:
        return ""
    series, axis, units, is_log = info[0]
    if len(info) == 1:
        return with_units(series, units, is_log, brackets)
    if axis and all(i[1:] == info[0][1:] for i in info):
        return with_units(axis, units, is_log, brackets)
    return ", ".join(with_units(s, u, log, brackets) for s, _, u, log in info)


def auto_labels(spec, metadata):
    """The labels used where the user has not typed one."""
    metadata = with_variable_labels(spec, metadata)
    brackets = (spec.get("style") or {}).get("units", "[]") == "[]"
    right = spec.get("right") or {}
    if is_echelle(spec):
        x, left = echelle_labels(spec)
        return {"x": x, "left": left, "right": ""}
    return {
        "x": auto_label([spec["x"]["column"]], metadata, brackets),
        "left": auto_label([s["column"] for s in spec["left"]["series"]], metadata, brackets),
        "right": auto_label([s["column"] for s in right.get("series", [])], metadata, brackets),
    }


# ------------------------------------------------------------------ script


def read_call(file):
    # mesa_reader recognizes .data and .log; anything else must be spelled out
    known = file["name"].endswith((".data", ".log"))
    extra = "" if known else ', file_type="log"'
    return f'mr.MesaData(LOGS / {py_str(file["name"])}{extra})'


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
    label = to_mathtext(axis["label"]) if axis.get("label") else label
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
        variables = variable_names(spec)
        fold = " % delta_nu" if is_echelle(spec) else ""
        point = f'({quantity(var, x, variables)}[i]{fold}, {quantity(var, series["column"], variables)}[i])'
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
    metadata = with_variable_labels(spec, metadata or {})
    files, x = spec["files"], spec["x"]
    left, right = spec["left"], spec.get("right") or {}
    if not files:
        raise ValueError("Choose at least one file.")
    if not x.get("column"):
        raise ValueError("Choose a column for the x-axis.")
    if not left["series"]:
        raise ValueError("Choose at least one column for the left y-axis.")

    extras = spec.get("trho") or {}
    if extras.get("mixing") and len(files) == 1 and trho_axes(spec) and not left["series"][0].get("color"):
        # Beneath the mixing colors, the profile shows as pgstar's "no mixing"
        left = {**left, "series": [{**left["series"][0], "color": MIXING_LINE}, *left["series"][1:]]}
        spec = {**spec, "left": left}

    figure = spec.get("figure") or {}
    legend = {"show": True, "loc": "best", **(spec.get("legend") or {})}
    labels = auto_labels(spec, metadata)
    series = all_series(spec)
    variables = variable_names(spec)
    names = [to_mathtext(s["label"]) if s.get("label") else describe(s["column"], metadata)[0] for _, s in series]
    file_labels = unique_labels(files)
    twin = bool(right.get("series"))
    many_files, many_series = len(files) > 1, len(series) > 1
    decorated = bool(trho_axes(spec)) and len(files) == 1 and any((spec.get("trho") or {}).get(k) for k in ("burning", "mixing"))
    regions = kipp_regions(spec)
    echelle = is_echelle(spec)
    show_legend = legend["show"] and (echelle or many_files or many_series or decorated or "mixing" in regions)

    types = {f.get("type") for f in files}
    kind = types.pop() if len(types) == 1 else None
    var = kind if kind in ("history", "profile") else "run"
    group = {"history": "histories", "profile": "profiles"}.get(var, "runs")

    # ---- read
    read = []
    if any(f.get("header") for f in files):
        read += ["# GYRE's header is laid out differently from MESA's, so have mesa_reader skip it",
                 "mr.MesaData.set_header_name_line(1)"]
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
        args = [quantity(var, x["column"], variables), quantity(var, one["column"], variables), *options]
        return f'{ax}.plot({", ".join(args)})'

    handles = []
    if echelle:
        modes, handles = echelle_lines(spec, var, group)
        draw += modes
    elif many_files:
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
            if regions:  # the regions have legend entries too, and mkipp2's own lines have none
                handles = ["handles = ax.get_legend_handles_labels()[0] + ax2.get_legend_handles_labels()[0]"]

    # ---- T-rho extras
    decorations, decoration_needs = [], set()
    if not many_files:
        decorations, decoration_needs = trho_decorations(
            spec, var, quantity(var, x["column"], variables), quantity(var, left["series"][0]["column"], variables))
    draw += decorations
    kipp, kipp_needs = kipp_decorations(spec, twin)
    draw += kipp
    references, reference_needs = reference_lines(spec)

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
        if regions and legend["loc"] == "best":
            legend["loc"] = "upper right"  # matplotlib's search for the best place is slow with so many regions
        if legend["loc"] != "best":
            options.append(f'loc={py_str(legend["loc"])}')
        key = handles + [f'{"ax2" if twin else "ax"}.legend({", ".join(options)})']
        if decorated:
            key[-1] = "legend = " + key[-1]
            key += [
                "for handle in legend.legend_handles:  # keep the wide bands from swamping the legend",
                "    handle.set_linewidth(min(handle.get_linewidth(), 6))",
                '    handle.set_solid_capstyle("butt")',
            ]

    about = [
        '"""Made with MESA Explorer.',
        "",
        f"Set LOGS below to the folder that holds your data files. It needs {'three' if kipp else 'two'} packages:",
        "    pip install mesa_reader matplotlib",
        *(["    pip install git+https://github.com/zingale/mkipp2"] if kipp else []),
        '"""',
    ]
    # ---- variables: one small function each, plus what they need
    plotted = [x["column"]] + [one["column"] for _, one in series]
    if decorations and isinstance((spec.get("trho") or {}).get("burning"), str):
        plotted.append(spec["trho"]["burning"])  # a variable standing in for eps_nuc
    functions, needs = variable_code(spec, var, plotted)
    definitions = [f"{name} = {CONSTANTS[name][0]}  # {CONSTANTS[name][1]}" for name in CONSTANTS if name in needs]
    if "cumtrapz" in needs:
        definitions += ([""] if definitions else []) + CUMTRAPZ.splitlines()
    if functions:
        definitions += ([""] if definitions else []) + ["# quantities built from columns"] + functions

    needs |= decoration_needs | reference_needs | kipp_needs | ({"numpy"} if echelle else set())
    imports = ["from pathlib import Path", "", "import matplotlib.pyplot as plt", "import mesa_reader as mr"]
    if "os" in needs:
        imports.insert(0, "import os")
    if "mkipp2" in needs:
        imports.append("import mkipp2")
    if "numpy" in needs:
        imports.append("import numpy as np")
    if any("Line2D" in line for line in key):
        imports.append("from matplotlib.lines import Line2D")
    if "PathPatch" in needs:
        imports += ["from matplotlib.patches import PathPatch", "from matplotlib.path import Path as Outline"]
    if "MaxNLocator" in needs:
        imports.append("from matplotlib.ticker import MaxNLocator")
    notes = note_lines(spec, var, group, file_labels)
    save = ['# fig.savefig("figure.pdf")', "plt.show()"]
    folder = [
        "# The folder that holds the data files, such as Path(\"LOGS\") or",
        "# Path(\"~/runs/1Msun/LOGS\").expanduser()",
        'LOGS = Path(".")',
    ]
    blocks = [about, imports, folder, definitions, style_lines(spec), read, draw, axes, notes, key, references, save]
    return "\n\n".join("\n".join(block) for block in blocks if block) + "\n"
