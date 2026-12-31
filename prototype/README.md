# Python-powered prototype

A trial rewrite of MESA Explorer, built for exploring: the figure fills the
page, series are quick to add and restyle, and files and code stay out of the
way until asked for.

Behind the scenes the page writes a Python script, and the figure you see is
drawn by that script, using
[mesa_reader](https://github.com/wmwolf/py_mesa_reader) and matplotlib running
in the browser through [Pyodide](https://pyodide.org). Users can download the
figure (PNG or PDF) or the script, and carry on with the script on their own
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
| `app.js` | Page and controls. Only edits a plot description (a small JSON object). |
| `columns.js` | Column descriptions and the searchable column picker. |
| `figure.js` | Dragging and clicking on the figure. |
| `quick-plots.js` | The one-click plots. Add to the list to offer more. |
| `mesa_script.py` | Turns a plot description into a readable script. Plain Python, no dependencies. |
| `worker.js` | Loads Pyodide, runs the script unmodified, returns the picture. |
| `vendor/` | The mesa_reader wheel, unmodified from PyPI. |

Column labels come from the CSV files in `../data`.

Dragging a box on the figure sets the axis limits and redraws once, as
matplotlib's own zoom tool does. Panning is left out on purpose: it would need
a redraw for every mouse movement.

Clicking a curve shows that model's properties and offers to label it. A label
belongs to a model, not a position, so "TAMS" marked on an HR diagram lands in
the right place on any other plot of the same history.

## Tests

```bash
pip install matplotlib mesa_reader
python3 -m unittest discover prototype/tests
```

## Not here yet

Compared with the main app: color schemes, data transformations other than log
axes, and panning. Plots cannot be saved and reopened. GYRE summaries are
accepted but have not been tested.
