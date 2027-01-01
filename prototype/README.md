# Python-powered prototype

A trial rewrite of MESA Explorer, built for exploring: the figure fills the
page, series are quick to add and restyle, and files and code stay out of the
way until asked for.

Behind the scenes the page writes a Python script, and the figure you see is
drawn by that script, using
[mesa_reader](https://github.com/wmwolf/py_mesa_reader) and matplotlib running
in the browser through [Pyodide](https://pyodide.org). Users can download the
figure (PNG, PDF or SVG) or the script, and carry on with the script on their own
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
| `highlight.js` | Syntax highlighting for the script preview. |
| `files.js` | Names for files, and the order of stepping through them. |
| `quick-plots.js` | The one-click plots. Add to the list to offer more. |
| `variables.js` | Which columns a variable needs, so the page knows which files can plot it. |
| `mesa_script.py` | Turns a plot description into a readable script. Plain Python, no dependencies. |
| `worker.js` | Loads Pyodide, runs the script unmodified, returns the picture. |
| `vendor/` | The mesa_reader wheel, unmodified from PyPI, and an mkipp2 wheel (see below). |
| `icon.svg` | The tab icon: the M of the word mark. |
| `brand/` | Bill Wolf’s colors, typefaces and the start page’s texture, a convective star computed by `convective_star.py`. `brand.css` sets the colors and type for the whole page. |
| `example/` | `trim_history.py`, which cuts a full history down to a small example. |
| `plot_info/` | pgstar's T–ρ reference lines, copied from MESA (see its README). |

Column labels come from the CSV files in `../data`.

Dragging a box on the figure sets the axis limits and redraws once, as
matplotlib's own zoom tool does. Panning is left out on purpose: it would need
a redraw for every mouse movement.

Clicking a curve shows that model's properties and offers to label it. A label
belongs to a model, not a position, so "TAMS" marked on an HR diagram lands in
the right place on any other plot of the same history.

Variables are quantities built from columns with numpy-style expressions, such
as `xm = mass[0] - mass` or `dLdt = gradient(10**log_L, star_age)`. They are
picked like columns, and each one the figure uses becomes a small function in
the script (`def xm(profile): return profile.mass[0] - profile.mass`).
`mesa_script.py` checks and translates the expressions with Python's `ast`
module; the page only works out which columns each needs. Variables are kept in
the browser between visits.

Every log column also offers its un-logged version, just as mesa_reader does:
`Rho` next to `logRho`, read in the script as `profile.Rho` (that is,
`10**logRho`). An axis showing only un-logged quantities starts out
logarithmic; the Log box overrides it. Quick plots use un-logged quantities on
every axis once any axis spans a full decade, and log quantities on linear axes
otherwise, so the two are never mixed. Scripts read files from a `LOGS` folder
set once at the top.

The Style card picks one of matplotlib's styles or an uploaded .mplstyle file
(settings that need LaTeX, or that would fight the page, are left out and
listed). Changes on top are .mplstyle text, which the quick controls also write;
"Start from …" copies the chosen style's settings in to edit. The figure
redraws as you type, and Download > Style file saves the result. Scripts apply
the style with `plt.style.use`.

Quick plots that need columns the files lack are grayed out; hovering (or
clicking) says what is missing and that a variable of that name fills the gap.

Temperature against density gets pgstar's reference lines (burning, degeneracy,
P_rad ≈ P_gas, Γ₁ < 4/3), and a single profile can show its burning regions
(from `eps_nuc`, or the reaction categories in MESA's default output) and its
mixing regions (from `mixing_type`). Scripts read the reference lines from
`$MESA_DIR/data/star_data/plot_info`.

Luminosity against effective temperature gets lines of constant radius, at round
radii chosen to suit the axis limits.

Masses against age or model number can show one history's mixing and burning
regions, as the Kippenhahn quick plot does. These come from the history file
alone, so it needs `mixing_regions` and/or `burning_regions` in
`history_columns.list` (40 is a good value), along with `star_mass`,
`star_age`, `model_number` and `log_R`. The regions are found by
[mkipp2](https://github.com/zingale/mkipp2), which scripts for these plots
need as well. For shading from profiles, density contours, or radius in place
of mass, use mkipp2 directly.

GYRE frequencies plotted against themselves become an echelle diagram, as the
Echelle quick plot does: they are folded by the large separation Δν, and markers
show the degree l. Left alone, Δν is the median spacing of the l = 0 modes (of
the first file, if there are several). It needs `freq` and `l` in GYRE's
`summary_item_list`, and `summary_file_format = 'TXT'`. Adding `freq_units` puts
units on the axes. Summaries that save values for the whole star, such as
`M_star`, have a header mesa_reader cannot read, so scripts have it skip that.

mkipp2 is not on PyPI, so `vendor/` has a wheel built from its unmodified
source at commit 937484f, two commits after version 0.3 and much faster at
drawing. mkipp2 is under the GPL, version 2, not this project's MIT license;
the wheel contains its license and its complete source. To update it, run
`pip wheel --no-deps git+https://github.com/zingale/mkipp2` and change the
file name in `worker.js`.

‹ and › beside the files menu, or the left and right arrow keys, show the same
plot for one file after another, keeping any zoom. Each file's name in the menu
is the one legends use. To name many at once, ⋯ in the menu takes a pattern such
as `Model {model_number}` or `{star_age/1e9:.2f} Gyr`, filled in from each
file's header (and a history's first row).

With more than ten files added at once, only the first is plotted; the files
menu has All and None, a filter, and shift-click to choose a run of files.

Labels typed into the page, and variables' labels and units, use the same
markup as the metadata: `L_nuc` or `L_{nuc}`, `10^33`, `M_\odot`, `\rho`.

## Tests

```bash
pip install matplotlib mesa_reader  # mesa_reader 0.4.1 or later
python3 -m unittest discover prototype/tests
node --test prototype/tests/*.test.mjs
```

## Not here yet

Compared with the main app: color schemes, opacity, marker sizes and panning.
Plots cannot be saved and reopened. There is no period echelle diagram for
g modes.
