// Runs Python off the main thread so the page never freezes.
//
// Messages in:  {type: 'add', name, buffer} | {type: 'remove', name}
//               {type: 'render', id, spec, dpi} | {type: 'export', id, spec, format, dpi}
// Messages out: {type: 'status', text} | {type: 'ready'} | {type: 'fatal', text}
//               {type: 'result', id, script?, labels?, image?, view?, error?}
import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';

const here = path => new URL(path, import.meta.url).href;

const DRIVER = `
import csv, functools, io, json, os, sys, traceback, warnings
import matplotlib
matplotlib.use("agg")
import matplotlib.pyplot as plt
import mesa_reader

os.makedirs("/work", exist_ok=True)
os.chdir("/work")
sys.path.insert(0, "/app")
from mesa_script import auto_labels, build_script

# Scripts end with plt.show(), which has nothing to do in here.
warnings.filterwarnings("ignore", message=".*non-interactive.*")

# Scripts are run verbatim; remembering parsed files just makes reruns quick.
mesa_reader.MesaData = functools.lru_cache(maxsize=None)(mesa_reader.MesaData)

# Where a name appears in more than one table, the plotted file type wins.
tables = {
    kind: {r["column_name"]: r for r in csv.DictReader(io.StringIO(text))}
    for kind, text in json.loads(metadata_json).items()
}

def view(fig):
    """Where the axes sit in the picture and what they span, for the page's zoom."""
    ax = fig.axes[0]
    found = {"box": [float(v) for v in ax.get_position().extents]}
    axes = {"x": ax.xaxis, "left": ax.yaxis}
    if len(fig.axes) > 1:
        axes["right"] = fig.axes[1].yaxis
    for key, axis in axes.items():
        start, end = axis.get_view_interval()
        if axis.get_inverted():
            start, end = max(start, end), min(start, end)
        found[key] = {"start": float(start), "end": float(end), "log": axis.get_scale() == "log"}
    return found

def make(spec_json, format, dpi):
    out = {}
    try:
        spec = json.loads(spec_json)
        kind = spec["files"][0]["type"] if spec["files"] else ""
        known = {k: v for t in tables.values() for k, v in t.items()} | tables.get(kind, {})
        out["script"] = build_script(spec, known)
        out["labels"] = auto_labels(spec, known)
        plt.close("all")
        exec(compile(out["script"], "figure.py", "exec"), {"__name__": "__main__"})
        buffer = io.BytesIO()
        plt.gcf().savefig(buffer, format=format, dpi=dpi)
        out["image"] = buffer.getvalue()
        out["view"] = view(plt.gcf())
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
			['numpy', 'pandas', 'matplotlib', here('vendor/mesa_reader-0.4.1-py3-none-any.whl')],
			{ messageCallback: () => {} }
		),
	]);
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
		pyodide.runPython('mesa_reader.MesaData.cache_clear()');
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
