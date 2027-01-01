# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Mesa Explorer is a web-based visualization tool for MESA (Modules for Experiments in Stellar Astrophysics) stellar simulation data. It's a client-side web application (Bootstrap 5 + D3.js v7) with no build process that runs entirely in the browser. Users upload MESA history files, profile files, or GYRE summary files and create interactive plots.

## MESA File Format

MESA files have header data in lines 1-3, column names in line 6, and data starting at line 7. Parsed column metadata is merged with known column information from the CSV files in `data/`.

## Development vs Production Mode

`index.html` contains commented-out script tags for two path sets: development (`/js/...`) and production (`/mesa-explorer/js/...`, for the deployed site). Switch between them with:

```bash
python3 switch-to-dev.py
python3 switch-to-prod.py
```

**IMPORTANT**: Always switch to production mode before committing changes so production paths are active in the repository.

Serve the files from a local web server for development (required for loading the CSV data files).

Script load order in `index.html` matters: the manager objects depend on each other at initialization, so new scripts must be added in dependency order (core utilities → data processing → UI managers → `mesa-explorer.js`).

Column metadata in `data/*_columns.csv` (labels, units, log flags) is hand-curated; there is no generator. Edit the CSVs directly. Columns missing from them get an automatic label (isotopes such as `he4` get proper ones). Labels use the markup in `js/text-markup.js`: `L_{nuc}` or `L_nuc`, `10^33`, `M_\odot`.

## Multi-File Plotting Conventions

- **Single-file mode**: series are distinguished by color cycling with solid lines.
- **Multi-file mode**: color encodes the file; linestyle (solid, dashed, dotted, dash-dot) encodes the data column, assigned consistently across files and across both y-axes (left Y first, then right Y).
- Multi-file legend: a "data types" section (neutral gray + linestyle) followed by a "files" section (file color + solid line). The data-types section is shown only when 2+ distinct columns are plotted.
- Mode transitions: multi → single selects the top file, switches to color cycling, and clears linestyle assignments; single → multi starts fresh with the first file getting the first color.

## Known Bugs

1. **X-axis label positioning**: In small viewports, the x-axis label is pushed up into the x-axis tick labels.
