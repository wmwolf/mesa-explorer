// Runs Python off the main thread so the page never freezes.
//
// Messages in:  {type: 'add', name, buffer} | {type: 'remove', name}
//               {type: 'render', id, spec, dpi} | {type: 'export', id, spec, format, dpi}
//               {type: 'point', id, near: [x, y]} | {type: 'point', id, file, column, row}
//               {type: 'check', id, variables: [{name, expression}, ...]}
//               {type: 'ranges', id, files: [name, ...], columns: [name, ...]}
//               {type: 'styles', id, keys} | {type: 'read-style', id, text} | {type: 'style-file', id, style}
// Messages out: {type: 'status', text} | {type: 'ready'} | {type: 'fatal', text}
//               {type: 'result', id, script?, labels?, image?, view?, error?}
//               {type: 'result', id, point: {file, column, row, model, place, info} | null}
//               {type: 'result', id, problems: [{name, expression} (messages or null), ...]}
//               {type: 'result', id, ranges: {column: [min, max]}}
//               {type: 'result', id, bases, values} | {type: 'result', id, rc, dropped} | {type: 'result', id, text}
// Places on the figure are fractions of its width and height from bottom left.
import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';

const here = path => new URL(path, import.meta.url).href;

const DRIVER = `
import csv, functools, io, json, os, sys, traceback, warnings
import matplotlib
matplotlib.use("agg")
import matplotlib.pyplot as plt
import mesa_reader
import mkipp2

# Scripts find pgstar's reference lines in MESA's data, so put a copy where MESA would be
os.environ["MESA_DIR"] = "/mesa"
os.makedirs("/work", exist_ok=True)
os.chdir("/work")
sys.path.insert(0, "/app")
from mesa_script import (all_series, auto_labels, build_script, check_variables, grouped_notes, is_echelle,
                         name_problems, parse_style, style_problem, style_value)

# Scripts end with plt.show(), which has nothing to do in here.
warnings.filterwarnings("ignore", message=".*non-interactive.*")

# Scripts are run verbatim; remembering parsed files just makes reruns quick.
mesa_reader.MesaData = functools.lru_cache(maxsize=None)(mesa_reader.MesaData)

# (a cached function has none of the class's own methods, and scripts may use this one)
def set_header_name_line(line=2):
    mesa_reader.MesaData.header_names_line = line
mesa_reader.MesaData.set_header_name_line = set_header_name_line

# Likewise for mkipp2, which traces every region when it reads a history.
class Diagrams(dict):
    def __call__(self, **options):
        key = repr(sorted(options.items()))
        if key not in self:
            self.clear()  # one is enough for redrawing, and they are big
            self[key] = found = Diagram(**options)
            # mkipp2 traces the burning regions again for every figure
            found._build_buring_zones = functools.cache(found._build_buring_zones)
        return self[key]

Diagram = mkipp2.KippenhahnDiagram
mkipp2.KippenhahnDiagram = Diagrams()

# Where a name appears in more than one table, the plotted file type wins.
tables = {
    kind: {r["column_name"]: r for r in csv.DictReader(io.StringIO(text))}
    for kind, text in json.loads(metadata_json).items()
}

import numpy as np
from matplotlib.text import Annotation, Text

current = {}  # the figure on screen, the spec that made it, and the script's names

def view(fig, spec):
    """Where the axes and labels sit in the picture, and what the axes span."""
    ax = fig.axes[0]
    found = {"box": [float(v) for v in ax.get_position().extents]}
    axes = {"x": ax.xaxis, "left": ax.yaxis}
    if (spec.get("right") or {}).get("series"):  # not merely a color bar
        axes["right"] = fig.axes[1].yaxis
    for key, axis in axes.items():
        start, end = axis.get_view_interval()
        if axis.get_inverted():
            start, end = max(start, end), min(start, end)
        found[key] = {"start": float(start), "end": float(end), "log": axis.get_scale() == "log"}

    found["notes"] = []
    renderer = fig.canvas.get_renderer()
    drawn = [iter([t for t in a.texts if isinstance(t, Annotation)]) for a in fig.axes]
    for (_, index), notes in grouped_notes(spec):
        which = 1 if all_series(spec)[index][0] == "ax2" else 0
        for note in notes:
            text = next(drawn[which])
            if text._check_xy(renderer):  # hidden when its point is out of view
                text.update_positions(renderer)  # still scaled for the saved picture's dpi
                box = Text.get_window_extent(text, renderer)
                corners = fig.transFigure.inverted().transform(box.corners()[[0, 3]])
                found["notes"].append({"id": note["id"], "box": [float(v) for v in corners.ravel()]})
    return found

FACTS = {
    "history": ["model_number", "star_age", "star_mass", "center_h1", "center_he4",
                "log_Teff", "log_L", "log_center_T", "log_center_Rho"],
    "profile": ["zone", "mass", "logR", "logT", "logRho", "h1", "he4"],
    "gyre": ["l", "m", "n_pg", "n_p", "n_g"],
}

def read(file):
    known = file["name"].endswith((".data", ".log"))
    return mesa_reader.MesaData(file["name"], **({} if known else {"file_type": "log"}))

def curves():
    """Every drawn curve as (file, column, axes, line, which row each of its points is)."""
    fig, spec = current["fig"], current["spec"]
    if is_echelle(spec):  # one curve for each degree
        lines = iter(fig.axes[0].get_lines())
        for file in spec["files"]:
            degrees = read(file).l
            for degree, line in zip(np.unique(degrees), lines):
                yield file, spec["x"]["column"], fig.axes[0], line, np.flatnonzero(degrees == degree)
        return
    for i, side in enumerate(("left", "right")):
        series = (spec.get(side) or {}).get("series", [])
        if series:
            pairs = [(f, s["column"]) for f in spec["files"] for s in series]
            for (file, column), line in zip(pairs, fig.axes[i].get_lines()):
                yield file, column, fig.axes[i], line, np.arange(len(line.get_xdata()))

def find_point(query_json):
    query = json.loads(query_json)
    if not current:
        return None
    size = current["fig"].bbox.size
    best = None
    for file, column, ax, line, rows in curves():
        with np.errstate(all="ignore"):
            pixels = ax.transData.transform(np.column_stack(line.get_data()).astype(float))
        if "near" in query:
            distance = np.hypot(*(pixels - np.array(query["near"]) * size).T)
            inside = ax.bbox.padded(1)
            seen = (pixels >= inside.min).all(axis=1) & (pixels <= inside.max).all(axis=1)
            distance[~seen | ~np.isfinite(distance)] = np.inf
            at = int(distance.argmin())
            if distance[at] < (best[0] if best else 0.06 * size[0]):
                best = distance[at], file, column, int(rows[at]), pixels[at]
        elif file["name"] == query["file"] and column == query["column"]:
            row = min(max(query["row"], 0), int(rows[-1]))
            if row in rows:
                best = 0, file, column, row, pixels[int(np.flatnonzero(rows == row)[0])]
                break
    if best is None:
        return None
    _, file, column, row, pixel = best
    data = read(file)
    shown = [current["spec"]["x"]["column"], column]
    facts = [c for c in FACTS.get(file["type"], []) if data.in_data(c)]
    number = lambda v: str(int(v)) if float(v).is_integer() and abs(v) < 1e7 else f"{v:.5g}"
    # A variable is a function the script defined, and wins over a column of the same name
    variables = {v["name"] for v in current["spec"].get("variables") or []}
    value = lambda c: (current["names"][c](data) if c in variables and c in current["names"] else data.data(c))[row]
    place = pixel / size
    return {
        "file": file["name"], "column": column, "row": row,
        "model": int(data.model_number[row]) if data.in_data("model_number") else None,
        "place": [float(v) if np.isfinite(v) else -1.0 for v in place],
        "info": [[c, number(value(c))] for c in dict.fromkeys(facts + shown)],
    }

def check(variables_json):
    """Problems with each variable's name and with its definition as a whole."""
    variables = json.loads(variables_json)
    pairs = zip(name_problems(variables), check_variables(variables))
    return json.dumps([{"name": name, "expression": problem} for name, problem in pairs])

def ranges(query_json):
    """The smallest and largest finite value of each column, over all the files."""
    query = json.loads(query_json)
    found = {}
    for name in query["files"]:
        known = name.endswith((".data", ".log"))
        data = mesa_reader.MesaData(name, **({} if known else {"file_type": "log"}))
        for column in query["columns"]:
            if not data.in_data(column):
                continue
            values = np.asarray(data.data(column), dtype=float)
            values = values[np.isfinite(values)]
            if values.size:
                low, high = found.get(column, (np.inf, -np.inf))
                found[column] = [float(min(low, values.min())), float(max(high, values.max()))]
    return json.dumps(found)

def styles(keys_json):
    """matplotlib's styles, and what each sets the given keys to (for the style controls)."""
    keys = json.loads(keys_json)
    bases = ["default"] + sorted(b for b in plt.style.available if not b.startswith("_"))
    values = {}
    for base in bases:
        params = dict(matplotlib.rcParamsDefault) | dict(plt.style.library.get(base, {}))
        values[base] = {k: style_value(params[k]) for k in keys if k in params}
    return json.dumps({"bases": bases, "values": values})

def read_style(text):
    """An uploaded .mplstyle file: the settings that can be used, and the rest with reasons."""
    settings, dropped = parse_style(text)
    kept = {}
    for key, value in settings.items():
        if key not in matplotlib.rcParams:
            dropped.append([key, "not a matplotlib setting"])
            continue
        try:
            matplotlib.rcParams.validate[key](value)
            kept[key] = value
        except Exception:
            dropped.append([key, f"matplotlib did not understand {value!r}"])
    return json.dumps({"rc": kept, "dropped": dropped})

def style_file(style_json):
    """The whole style, flattened into one .mplstyle file."""
    style = json.loads(style_json)
    base = style.get("base") or "default"
    params = dict(plt.style.library.get(base, {})) | (style.get("rc") or {})
    lines = ["# Made with MESA Explorer" + (f", starting from matplotlib's {base} style" if base != "default" else ""),
             '# Use it with plt.style.use("this_file.mplstyle")', ""]
    lines += [f"{k}: {style_value(v)}" for k, v in params.items() if not style_problem(k)]
    return "".join(line + chr(10) for line in lines)  # (this Python sits in a JS string)

def make(spec_json, format, dpi):
    out = {}
    try:
        spec = json.loads(spec_json)
        kind = spec["files"][0]["type"] if spec["files"] else ""
        known = {k: v for t in tables.values() for k, v in t.items()} | tables.get(kind, {})
        out["script"] = build_script(spec, known)
        out["labels"] = auto_labels(spec, known)
        plt.close("all")
        buffer = io.BytesIO()
        names = {"__name__": "__main__"}
        set_header_name_line()
        with matplotlib.rc_context():  # settings in one script must not reach the next
            exec(compile(out["script"], "figure.py", "exec"), names)
            plt.gcf().savefig(buffer, format=format, dpi=dpi)
        out["image"] = buffer.getvalue()
        current.update(fig=plt.gcf(), spec=spec, names=names)
        out["view"] = view(plt.gcf(), spec)
        if is_echelle(spec) and np.isfinite(names["delta_nu"]):
            out["view"]["deltaNu"] = float(names["delta_nu"])
    except Exception as error:
        out["error"] = "".join(traceback.format_exception_only(error)).strip()
    return out
`;

const status = text => postMessage({ type: 'status', text });

async function start() {
	status('Downloading Python (about 24 MB the first time)…');
	const pyodide = await loadPyodide();
	const fetchText = async path => {
		const response = await fetch(here(path));
		if (!response.ok) throw new Error(`Could not load ${path} (${response.status})`);
		return response.text();
	};
	const [generator, history, profile, gyre] = await Promise.all([
		fetchText('mesa_script.py'),
		fetchText('../data/history_columns.csv'),
		fetchText('../data/profile_columns.csv'),
		fetchText('../data/gyre_summary_columns.csv'),
		pyodide.loadPackage(
			['numpy', 'pandas', 'matplotlib', here('vendor/mesa_reader-0.4.1-py3-none-any.whl'),
				here('vendor/mkipp2-0.3.post2-py3-none-any.whl')],
			{ messageCallback: () => {} }
		),
	]);
	const references = ['hydrogen_burn', 'helium_burn', 'carbon_burn', 'oxygen_burn', 'psi4', 'gamma_4_thirds'];
	pyodide.FS.mkdirTree('/mesa/data/star_data/plot_info');
	await Promise.all(references.map(async name => {
		const text = await fetchText(`plot_info/${name}.data`);
		pyodide.FS.writeFile(`/mesa/data/star_data/plot_info/${name}.data`, text);
	}));
	status('Starting matplotlib…');
	pyodide.FS.mkdirTree('/app');
	pyodide.FS.writeFile('/app/mesa_script.py', generator);
	pyodide.globals.set('metadata_json', JSON.stringify({ gyre, profile, history }));
	await pyodide.runPythonAsync(DRIVER);
	postMessage({ type: 'ready' });
	return pyodide;
}

function handle(pyodide, message) {
	const path = `/work/${message.name}`;
	if (message.type === 'add') {
		pyodide.FS.writeFile(path, new Uint8Array(message.buffer));
	} else if (message.type === 'remove') {
		pyodide.FS.unlink(path);
		pyodide.runPython('mesa_reader.MesaData.cache_clear(); mkipp2.KippenhahnDiagram.clear()');
	} else if (message.type === 'check') {
		const check = pyodide.globals.get('check');
		const problems = JSON.parse(check(JSON.stringify(message.variables)));
		check.destroy();
		postMessage({ type: 'result', id: message.id, problems });
	} else if (message.type === 'ranges') {
		const run = pyodide.globals.get('ranges');
		const ranges = JSON.parse(run(JSON.stringify(message)));
		run.destroy();
		postMessage({ type: 'result', id: message.id, ranges });
	} else if (['styles', 'read-style', 'style-file'].includes(message.type)) {
		const name = { styles: 'styles', 'read-style': 'read_style', 'style-file': 'style_file' }[message.type];
		const run = pyodide.globals.get(name);
		const input = message.type === 'styles' ? JSON.stringify(message.keys)
			: message.type === 'read-style' ? message.text : JSON.stringify(message.style);
		const output = run(input);
		run.destroy();
		const result = message.type === 'style-file' ? { text: output } : JSON.parse(output);
		postMessage({ type: 'result', id: message.id, ...result });
	} else if (message.type === 'point') {
		const find = pyodide.globals.get('find_point');
		const proxy = find(JSON.stringify(message));
		const point = proxy?.toJs({ dict_converter: Object.fromEntries }) ?? null;
		proxy?.destroy();
		find.destroy();
		postMessage({ type: 'result', id: message.id, point });
	} else {
		const make = pyodide.globals.get('make');
		const proxy = make(JSON.stringify(message.spec), message.format ?? 'png', message.dpi);
		const result = proxy.toJs({ dict_converter: Object.fromEntries });
		proxy.destroy();
		make.destroy();
		postMessage({ type: 'result', id: message.id, ...result });
	}
}

const started = start();
started.catch(error => postMessage({ type: 'fatal', text: error.message }));

// Messages that arrive while Python loads wait here, in order.
onmessage = async ({ data }) => {
	const pyodide = await started;
	try {
		handle(pyodide, data);
	} catch (error) {
		postMessage({ type: 'result', id: data.id, error: error.message });
	}
};
