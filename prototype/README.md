# Python-powered prototype

A trial rewrite of MESA Explorer in which the page builds a Python script. The
figure you see is drawn by that script, using
[mesa_reader](https://github.com/wmwolf/py_mesa_reader) and matplotlib running
in the browser through [Pyodide](https://pyodide.org). Users can download the
figure (PDF or PNG) or the script, and carry on with the script on their own
machine. Data files never leave the browser.

## Try it

From the repository root:

```bash
python3 -m http.server
```

Then open <http://localhost:8000/prototype/>. There is no build step and no
dev/production switch, because every local path is relative.

## How it works

| File | Job |
|---|---|
| `app.js` | Controls. Only edits a plot description (a small JSON object). |
| `mesa_script.py` | Turns a plot description into a readable script. Plain Python, no dependencies. |
| `worker.js` | Loads Pyodide, runs the script unmodified, returns the picture. |
| `vendor/` | The mesa_reader wheel, unmodified from PyPI. |

Column labels come from the CSV files in `../data`.

Dragging a box on the figure fills in the Min and Max controls, then redraws
once, as matplotlib's own zoom tool does. Panning is left out on purpose: it
would need a redraw for every mouse movement.

## Tests

```bash
pip install matplotlib mesa_reader
python3 -m unittest discover prototype/tests
```

## Not here yet

Compared with the main app: per-series colors and styles, data transformations
other than log axes, the inspector, and saving plots. GYRE summaries are
accepted but have not been tested.
