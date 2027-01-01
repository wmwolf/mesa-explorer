// The page only edits a plot description. worker.js turns that into a Python
// script, runs it, and sends back the picture (and the script, for those who
// ask to see it).

import { columnPicker, description, loadDescriptions } from './columns.js';
import { compact, interact, tidy, valueAt } from './figure.js';
import { NAME_PATTERNS, clue, defaultLabel, distinct, fillName, neighbor, stem, valuesIn } from './files.js';
import { highlighted } from './highlight.js';
import { FREQUENCIES, KIPP_NEEDS, availablePlots, isShown, quickPlots, unlogAxes } from './quick-plots.js';
import { availability, renameIn } from './variables.js';

const $ = selector => document.querySelector(selector);
const LINESTYLES = ['-', '--', ':', '-.'];
const DASHES = { '--': '6 3', ':': '2 3', '-.': '6 3 2 3', points: '0 6' };
const TAB10 = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf'];
const SIDES = { x: 'x-axis', left: 'Left y-axis', right: 'Right y-axis' };

const VARIABLES_KEY = 'mesa-explorer-variables';
const STYLE_KEY = 'mesa-explorer-style';
let nextVariable = 1;

const files = []; // {name, original, type, columns, values, clue, label, color, use}
let plot = {
	x: { column: '' },
	left: { series: [] },
	right: { series: [] },
	notes: [], // labels on the figure; see mesa_script.py
	variables: loadVariables(), // {name, expression, applied, label, units}; see variables.js
	figure: { width: 6.4, height: 4.8, title: '', font: 10, legend: 'best' },
	trho: { burning: true, degeneracy: true, radiation: true, gamma1: true, bands: true, mixing: true }, // see "T-rho"
	hr: { radius: true }, // see "HR diagram"
	kipp: { mixing: false, burning: false }, // see "Kippenhahn"
	echelle: { delta_nu: null }, // see "Echelle diagrams"
	style: loadStyle(), // see "style" below
};
let columns = new Set(); // columns that every selected file has
let linear = new Map(); // un-logged names mesa_reader provides, such as Rho -> logRho
let usable = new Map(); // variable name -> {ok} or {ok: false, missing}, for the selected files
let view; // where things are on the figure, and the axis limits, from Python
let script = '';
const openDetails = new Set();

// ---------------------------------------------------------------- helpers

function element(tag, className = '', properties = {}, ...children) {
	const node = Object.assign(document.createElement(tag), { className }, properties);
	node.append(...children);
	return node;
}

function button(text, className, onclick, properties = {}) {
	return element('button', className, { type: 'button', textContent: text, onclick, ...properties });
}

function checkbox(text, checked, onchange) {
	const box = element('input', 'form-check-input me-1', { type: 'checkbox', checked });
	box.onchange = () => onchange(box.checked);
	return element('label', '', {}, box, text);
}

function textbox(name, value, oninput, properties = {}) {
	const input = element('input', 'form-control form-control-sm', { value, ariaLabel: name, ...properties });
	input.oninput = () => oninput(input);
	return input;
}

function labeled(text, control) {
	return element('label', 'd-block mb-2', {}, text, control);
}

function choice(name, options, value, onchange) {
	const select = element('select', 'form-select form-select-sm', { ariaLabel: name });
	select.append(...options.map(([v, text]) => new Option(text, v, false, v === value)));
	select.onchange = () => onchange(select.value);
	return select;
}

// A few short options, all in view. Each is [value, text, tip].
function segmented(name, options, value, onchange) {
	return element('div', 'btn-group btn-group-sm segmented', { role: 'radiogroup', ariaLabel: name }, ...options.map(([v, text, tip]) => {
		const input = element('input', 'btn-check', { type: 'radio', name, checked: v === value, ariaLabel: `${name}: ${text}` });
		input.onchange = () => onchange(v);
		return element('label', 'btn btn-outline-secondary', { title: tip }, input, text);
	}));
}

const usedFiles = () => files.filter(f => f.use);
const colorHex = color => (/^C\d+$/.test(color) ? TAB10[color.slice(1) % 10] : color);
// Name matplotlib's own colors the way matplotlib does
const colorName = hex => (TAB10.includes(hex) ? `C${TAB10.indexOf(hex)}` : hex);
// mesa_reader un-logs on request: history.L is 10**log_L when only log_L exists
const LOG_PREFIX = /^(?:log_|log|lg_|lg)(?=[A-Za-z])/;
function linearVersions(names) {
	const found = new Map();
	for (const name of names) {
		const plain = name.replace(LOG_PREFIX, '');
		if (plain !== name && !names.has(plain) && !found.has(plain)) found.set(plain, name);
	}
	return found;
}

// Columns (real or un-logged) every selected file has
const known = () => new Set([...columns, ...linear.keys()]);
// ... or a variable they can all supply
const has = name => columns.has(name) || linear.has(name) || usable.get(name)?.ok === true;
// An axis showing only un-logged quantities starts out logarithmic
const logByDefault = names => names.length > 0 && names.every(name => linear.has(name));
const plotted = axis => axis.series.filter(s => has(s.column));
const allSeries = () => [...plotted(plot.left), ...plotted(plot.right)];

function message(text) {
	$('#message').textContent = text;
	$('#message').hidden = !text;
}

// A passing remark at the bottom of the page, with a way back to an earlier state
let toastTimer;
function hideToast() {
	clearTimeout(toastTimer);
	$('#toast').hidden = true;
}
function toast(text, target) {
	hideToast();
	$('#toast').replaceChildren(element('span', '', { textContent: text }),
		button('Undo', 'undo', () => { remember(); travel(target - position); }),
		button('×', '', hideToast, { ariaLabel: 'Dismiss' }));
	$('#toast').hidden = false;
	toastTimer = setTimeout(hideToast, 15_000);
}

// Panels open beside whatever button opened them
function showPanel(panel, anchor) {
	const box = anchor.getBoundingClientRect();
	const left = Math.min(box.left, innerWidth - panel.offsetWidth - 8);
	const top = Math.min(box.bottom + 4, innerHeight - panel.offsetHeight - 8);
	Object.assign(panel.style, { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` });
}
for (const name of ['files', 'download', 'theme', 'help']) {
	$(`#${name}-panel`).addEventListener('toggle', event => {
		if (event.newState === 'open') showPanel(event.target, $(`#${name}-button`));
	});
}

// index.html applies the theme before the page is drawn; this changes the choice
const THEME_KEY = 'mesa-explorer-theme';
function stored(key) {
	try { return localStorage.getItem(key); } catch { return null; }
}
$('#theme-panel').append(segmented('Theme', [
	['light', 'Light'], ['dark', 'Dark'], ['system', 'System', 'Follow this computer’s setting'],
], stored(THEME_KEY) ?? 'system', choice => {
	try { localStorage.setItem(THEME_KEY, choice); } catch { /* it lasts until the page closes */ }
	document.documentElement.dataset.bsTheme = choice === 'system' ? (dark.matches ? 'dark' : 'light') : choice;
}));

// ------------------------------------------------------------------ files

// Read only the top of the file: enough for the column pickers to work while
// Python is still loading.
async function inspect(file) {
	if (/\.(h5|hdf5?)$/i.test(file.name)) {
		throw new Error(`${file.name} is an HDF5 file, which MESA Explorer cannot read. For GYRE, set summary_file_format = 'TXT' in gyre.in and rerun.`);
	}
	const lines = (await file.slice(0, 2 ** 20).text()).split('\n');
	const names = (lines[5] ?? '').trim().split(/\s+/);
	const values = (lines[6] ?? '').trim().split(/\s+/);
	if (names[0] === '' || values[0] === '' || !Number.isNaN(Number(names[0])) || names.length !== values.length) {
		throw new Error(`${file.name} does not look like a MESA history or profile file.`);
	}
	const type = names.includes('zone') ? 'profile'
		: names.includes('model_number') || names.includes('star_age') ? 'history' : 'gyre';
	const inside = valuesIn(type, lines);
	return { type, columns: names, values: inside, clue: clue(type, inside), ...(type === 'gyre' ? gyreHeader(lines) : {}) };
}

// GYRE's header, if it has one, sits a line lower than MESA's, which mesa_reader needs to be told
function gyreHeader(lines) {
	const [names, values] = [lines[2], lines[3]].map(line => (line ?? '').trim().split(/\s+/));
	return { freq_units: values[names.indexOf('freq_units')], header: Number.isNaN(Number(names[0])) };
}

// Runs often share the name history.data, so later copies become history_2.data
function uniqueName(name) {
	const [, stem, extension] = name.match(/^(.*?)(\.[^.]*)?$/s);
	let candidate = name;
	for (let n = 2; files.some(f => f.name === candidate); n++) {
		candidate = `${stem}_${n}${extension ?? ''}`;
	}
	return candidate;
}

// More files than this at once are added without plotting them all
const MANY_FILES = 10;
const natural = new Intl.Collator(undefined, { numeric: true }).compare;

async function addFiles(list) {
	const problems = [];
	const added = [];
	let first = null;
	// profile2 before profile10
	for (const file of [...list].sort((a, b) => natural(a.name, b.name))) {
		try {
			const info = await inspect(file);
			const buffer = await file.arrayBuffer();
			const name = uniqueName(file.name);
			first ??= info.type;
			const entry = { ...info, name, original: file.name, label: defaultLabel(file.name, files.map(f => f.label)), use: true };
			files.push(entry);
			added.push(entry);
			worker.postMessage({ type: 'add', name, buffer }, [buffer]);
		} catch (error) {
			problems.push(error.message);
		}
	}
	// A big batch (a folder of profiles, say) is for choosing from, so plot
	// only its first file, and only if nothing else is plotted
	const many = added.length > MANY_FILES;
	if (many) {
		const showing = files.some(f => f.use && !added.includes(f));
		added.forEach((f, i) => (f.use = !showing && i === 0));
	}
	// Histories and profiles share almost no columns, so plot one type at a time
	const type = usedFiles().at(-1)?.type ?? first;
	if (first) files.forEach(f => (f.use &&= f.type === type));
	message(problems.join(' '));
	if (!first) return;
	filesChanged();
	if (many) {
		message(`Added ${added.length} files and plotted the first. Step through them with ‹ and › (or the arrow keys), or choose which to plot in the files menu.`);
		$('#files-panel').showPopover();
	}
}

function removeFile(file) {
	files.splice(files.indexOf(file), 1);
	worker.postMessage({ type: 'remove', name: file.name });
	filesChanged();
}

let plottedBefore = []; // the files that were plotted until now

function filesChanged() {
	const used = usedFiles();
	const before = plottedBefore;
	plottedBefore = used;
	columns = new Set(used[0]?.columns.filter(c => used.every(f => f.columns.includes(c))));
	linear = linearVersions(columns);
	refreshUsable();
	if (!files.length) plot.echelle.delta_nu = null; // the next star has its own

	// Start from a sensible plot if nothing currently chosen applies
	if (used.length && !(has(plot.x.column) && plotted(plot.left).length)) {
		const [first] = availablePlots(used[0].type, plottable(), columns);
		const [x, y] = columns;
		explainReplacement(used, before);
		if (first) useQuickPlot(first);
		else usePlot({ x, left: y ? [y] : [] });
	}
	drawFiles();
	drawControls();
	update();
}

// Say why the plot is about to give way to a default one, if there was a plot
// that can be brought back
function explainReplacement(used, before) {
	const wanted = [plot.x.column, ...plot.left.series.map(s => s.column)].filter(Boolean);
	const lacking = [...new Set(wanted.filter(name => !has(name)))];
	if (position < 0 || !lacking.length || !before.length || !before.every(f => files.includes(f))) return;
	const some = lacking.length > 3 ? [...lacking.slice(0, 2), `${lacking.length - 2} more`] : lacking;
	const list = some.length === 1 ? some[0] : `${some.slice(0, -1).join(', ')} or ${some.at(-1)}`;
	const who = used.length === 1 ? `${used[0].label} has` : 'These files do not all have';
	toast(`${who}${used.length === 1 ? ' no' : ''} ${list}, so this is a default plot. `
		+ `Undo returns to your plot of ${before.length === 1 ? before[0].label : `${before.length} files`}.`, position);
}

let fileFilter = '';
let lastClicked = null; // for shift-clicking a run of files

const shownFiles = () => files.filter(f => `${f.original} ${f.label} ${f.clue}`.toLowerCase().includes(fileFilter.toLowerCase()));

function setUse(chosen, use) {
	remember(); // include a change that has not been drawn yet
	chosen.forEach(f => (f.use = use));
	// One file type at a time: the most recently chosen wins
	const type = use ? chosen.at(-1)?.type : usedFiles()[0]?.type;
	files.forEach(f => (f.use &&= f.type === type));
	filesChanged();
}

function drawFileTools() {
	const many = files.length > MANY_FILES;
	const tools = $('#file-tools');
	const search = tools.querySelector('input') ?? element('input', 'form-control form-control-sm', {
		type: 'search', placeholder: 'Filter', ariaLabel: 'Filter files',
		oninput: event => { fileFilter = event.target.value; drawFiles(); },
	});
	search.hidden = !many;
	if (!many && fileFilter) { fileFilter = ''; search.value = ''; }
	const shown = shownFiles();
	const count = element('small', 'text-body-secondary', {
		textContent: `${usedFiles().length} of ${files.length} plotted${shown.length < files.length ? `, ${shown.length} shown` : ''}`,
	});
	const all = button('All', 'btn btn-sm btn-link p-0', () => setUse(shownFiles(), true), { ariaLabel: 'Plot every file shown' });
	const none = button('None', 'btn btn-sm btn-link p-0', () => setUse(shownFiles(), false), { ariaLabel: 'Plot none of the files shown' });
	const more = button('⋯', 'btn btn-sm btn-link p-0 text-decoration-none', () => {
		$('#file-namer').hidden = !$('#file-namer').hidden;
		more.ariaExpanded = String(!$('#file-namer').hidden);
		drawNamer();
	}, { ariaLabel: 'Name files from their contents', title: 'Name files from their contents', ariaExpanded: String(!$('#file-namer').hidden) });
	tools.replaceChildren(search, element('div', 'file-tools-row', {}, count, all, none, more));
	drawNamer();
}

// Name every file listed from values inside it, by a pattern such as
// "Model {model_number}"
const patterns = {}; // what was last typed, for each file type
const filled = (file, pattern) => fillName(pattern, { ...file.values, file: stem(file.original) });

function drawNamer() {
	const panel = $('#file-namer');
	const listed = shownFiles();
	const sample = listed.find(f => f.use) ?? listed[0];
	if (panel.hidden || !sample || panel.contains(document.activeElement)) return;
	const { type } = sample;
	const same = listed.filter(f => f.type === type);
	const presets = NAME_PATTERNS[type].filter(([, pattern]) => filled(sample, pattern).text);
	const kinds = { history: ['history', 'histories'], profile: ['profile', 'profiles'], gyre: ['GYRE file', 'GYRE files'] };

	const input = textbox('Pattern for names', patterns[type] ?? presets[0][1], () => { patterns[type] = input.value; preview(); }, { spellcheck: false });
	const result = element('div', 'form-text mt-1', { role: 'status' });
	const apply = button(`Name ${same.length} ${kinds[type][same.length === 1 ? 0 : 1]}`, 'btn btn-sm btn-primary', () => {
		const names = new Map(same.map(f => [f, filled(f, input.value).text]).filter(([, text]) => text));
		const taken = files.filter(f => !names.has(f)).map(f => f.label);
		for (const [file, text] of names) {
			file.label = distinct(text, taken);
			taken.push(file.label);
		}
		const left = same.length - names.size;
		drawFiles();
		update();
		// (in Safari a clicked button has no focus, so this panel was just drawn anew)
		panel.querySelector('[role=status]').textContent = `Named ${names.size}.${left ? ` ${left} lacked a value and kept ${left === 1 ? 'its name' : 'their names'}.` : ''} Undo brings the old names back.`;
	});
	const preview = () => {
		const { text, missing, problem } = filled(sample, input.value);
		input.classList.toggle('is-invalid', !text);
		apply.disabled = !text;
		result.textContent = text ? `${sample.original} becomes “${text}”` : problem ?? `${sample.original} has no value called ${missing}.`;
	};
	input.onkeydown = event => { if (event.key === 'Enter' && !apply.disabled) { event.preventDefault(); apply.click(); } };
	const use = pattern => { input.value = patterns[type] = pattern; preview(); };
	const insert = choice('Insert a value', [['', 'Insert a value…'], ...['file', ...Object.keys(sample.values)].map(name => [name, name])], '', name => {
		const [from, to] = [input.selectionStart, input.selectionEnd];
		input.setRangeText(`{${name}}`, from, to, 'end');
		insert.value = '';
		use(input.value);
		input.focus();
	});
	panel.replaceChildren(
		element('div', 'presets', {}, ...presets.map(([name, pattern]) => button(name, 'btn btn-sm btn-link p-0', () => use(pattern), { title: pattern }))),
		input, result,
		element('div', 'apply', {}, insert, apply),
		element('div', 'form-text mb-0', { textContent: `Values come from each file’s header${type === 'history' ? ' and first row' : ''}. You can scale and round them: {star_age/1e9:.2f} Gyr` }));
	preview();
}

function drawFiles() {
	const used = usedFiles();
	document.body.classList.toggle('empty', !files.length);
	if (!files.length) $('#files-panel').hidePopover();
	$('#files-button').textContent = used.length === 1 ? used[0].label : `${used.length} of ${files.length} files`;
	drawSteps();
	drawFileTools();
	$('#file-list').replaceChildren(...shownFiles().map(file => {
		const use = element('input', 'form-check-input m-0', { type: 'checkbox', checked: file.use, ariaLabel: `Plot ${file.name}` });
		use.onclick = event => {
			// Shift-click sets every file between this one and the last one clicked
			const shown = shownFiles();
			const [a, b] = [shown.indexOf(lastClicked), shown.indexOf(file)];
			const run = event.shiftKey && a >= 0 ? shown.slice(Math.min(a, b), Math.max(a, b) + 1) : [file];
			lastClicked = file;
			setUse(run, use.checked);
		};
		const index = used.indexOf(file);
		const color = element('input', '', {
			type: 'color', value: colorHex(file.color ?? `C${Math.max(0, index)}`), ariaLabel: `Color for ${file.name}`,
		});
		// With one file, color belongs to each series instead
		color.style.visibility = used.length > 1 && file.use ? '' : 'hidden';
		color.oninput = () => { file.color = colorName(color.value); update(); };
		const label = textbox(`Name for ${file.name} in the legend`, file.label, input => {
			file.label = input.value;
			drawSteps();
			$('#files-button').textContent = used.length === 1 ? used[0].label : `${used.length} of ${files.length} files`;
			update();
		}, {
			title: `${file.original} (${file.type})`,
			onkeydown: event => { // on to the next name
				if (event.key !== 'Enter') return;
				event.preventDefault();
				event.target.closest('.file').nextElementSibling?.querySelector('input.form-control').select();
			},
		});
		const about = element('small', 'text-body-secondary', { textContent: [file.original, file.clue].filter(Boolean).join(', ') });
		const remove = button('×', 'remove', () => removeFile(file), { ariaLabel: `Remove ${file.name}` });
		return element('div', 'file', {}, use, color, label, remove, about);
	}));
}

// The same plot for one file after another
function drawSteps() {
	const type = usedFiles()[0]?.type ?? files[0]?.type;
	const several = files.filter(f => f.type === type).length > 1;
	for (const [id, step, which] of [['previous-file', -1, 'Previous'], ['next-file', 1, 'Next']]) {
		const next = neighbor(files, step);
		const at = $(`#${id}`);
		at.hidden = !several;
		at.disabled = !next;
		at.title = next ? `${usedFiles().length === 1 ? which : 'Show only'}: ${next.label} (${step < 0 ? '←' : '→'} key)` : '';
	}
}

function stepFile(step) {
	const next = neighbor(files, step);
	if (!next) return;
	remember();
	files.forEach(f => (f.use = f === next));
	lastClicked = next;
	message('');
	filesChanged();
}
$('#previous-file').onclick = () => stepFile(-1);
$('#next-file').onclick = () => stepFile(1);
document.addEventListener('keydown', event => {
	const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
	if (!step || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
	if (event.target.closest?.('input, select, textarea, dialog, pre')) return; // the arrows mean something else there
	event.preventDefault();
	stepFile(step);
});

// --------------------------------------------------------------- controls

function usePlot({ x, flip = false, left, right = [], log = [], min = {}, max = {}, kipp = false }) {
	plot.x = { column: x, flip, log: log.includes('x') || logByDefault([x]), min: min.x ?? null, max: max.x ?? null };
	plot.left = { series: left.map(column => ({ column })), log: log.includes('left') || logByDefault(left), min: min.left ?? null, max: max.left ?? null };
	plot.right = { series: right.map(column => ({ column })), log: log.includes('right') || logByDefault(right), min: min.right ?? null, max: max.right ?? null };
	plot.kipp = { mixing: kipp, burning: kipp };
	plot.echelle = { delta_nu: null };
}

// Columns, un-logged columns and usable variables: anything a quick plot can use
const plottable = () => new Set([...known(), ...plot.variables.filter(v => usable.get(v.name)?.ok).map(v => v.name)]);

function missingTip(quick, type) {
	const list = names => (names.length === 1 ? names[0] : `one of ${names.slice(0, -1).join(', ')} or ${names.at(-1)}`);
	const needs = quick.missing.map(list).join(', and ');
	if (type === 'gyre') {
		return `${quick.name} needs ${needs}, which ${usedFiles().length > 1 ? 'these files lack' : 'this file lacks'}. `
			+ 'Add freq and l to summary_item_list in gyre.in and rerun GYRE.';
	}
	if (quick.fixed) {
		return `${quick.name} needs ${needs}, which ${usedFiles().length > 1 ? 'these files lack' : 'this file lacks'}. `
			+ `Add what is missing to ${type}_columns.list and rerun MESA. Lines such as "mixing_regions 40" and `
			+ '"burning_regions 40" supply the mix_type and burn_type columns.';
	}
	const several = quick.missing.length > 1 || quick.missing[0].length > 1;
	return `${quick.name} needs ${needs}, which ${usedFiles().length > 1 ? 'these files lack' : 'this file lacks'}. `
		+ `Add ${several ? 'them' : 'it'} to ${type}_columns.list and rerun MESA, or build ${several ? 'one' : 'it'} `
		+ `from other columns: a variable named ${quick.missing[0][0]} unlocks this plot.`;
}

// Quick plots name log columns. Once Python has measured them, unlogAxes may
// swap in the un-logged columns, on log axes.
const plotColumns = () => [plot.x.column, ...plot.left.series.map(s => s.column), ...plot.right.series.map(s => s.column)];

async function useQuickPlot(quick) {
	const start = position;
	usePlot(quick); // right away; Python may take a moment to measure the data
	drawControls();
	update();
	const unlogged = new Map([...linear].map(([plain, source]) => [source, plain]));
	const right = quick.right ?? [];
	const logs = [quick.x, ...quick.left, ...right].filter(c => unlogged.has(c));
	if (!logs.length) return;
	const shown = JSON.stringify(plotColumns());
	const { ranges } = await ask({ type: 'ranges', files: usedFiles().map(f => f.name), columns: logs });
	if (!ranges || JSON.stringify(plotColumns()) !== shown) return; // changed meanwhile
	const [[x], left, rightColumns] = unlogAxes([[quick.x], quick.left, right], unlogged, ranges);
	const better = { ...quick, x, left, right: rightColumns };
	if (JSON.stringify([better.x, ...better.left, ...better.right]) === shown) return;
	amend = position > start; // one step to undo, not two
	usePlot(better);
	drawControls();
	update();
}

function drawControls() {
	const focused = document.activeElement?.closest?.('#controls') && document.activeElement.ariaLabel;
	drawQuick();
	$('#controls').replaceChildren(axisControls('x'), axisControls('left'), axisControls('right'), ...trhoControls(), ...hrControls(), ...kippControls(), ...echelleControls(), variableControls(), ...noteControls(), figureControls(), styleControls());

	// Redrawing replaces the focused control, so put keyboard users back on it
	const again = focused && [...$('#controls').querySelectorAll('[aria-label]')].find(n => n.ariaLabel === focused);
	if (again) {
		again.focus();
		again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
	}
}

function drawQuick() {
	const type = usedFiles()[0]?.type;
	$('#quick').replaceChildren(...quickPlots(type, plottable(), columns).map(quick => {
		if (!quick.missing) return button(quick.name, 'btn btn-sm btn-outline-secondary', () => useQuickPlot(quick));
		// Offered anyway, so people learn what their output lacks and how to fill the gap
		const tip = missingTip(quick, type);
		return button(quick.name, 'btn btn-sm btn-outline-secondary unavailable', () => message(tip),
			{ title: tip, ariaDisabled: 'true' });
	}));
	markQuick();
}

// Fill in the button of the quick plot on screen, if it is one
function markQuick() {
	const names = axis => axis.series.map(s => s.column);
	const shown = { x: plot.x.column, left: names(plot.left), right: names(plot.right) };
	const regions = Object.values(kippSpec() ?? {}).some(Boolean);
	const current = quickPlots(usedFiles()[0]?.type, plottable(), columns)
		.find(quick => isShown(quick, shown, regions, name => linear.get(name) ?? name));
	for (const b of $('#quick').children) b.ariaPressed = b.textContent === current?.name ? 'true' : null;
}

function picker(value, label, pick) {
	const type = usedFiles()[0]?.type;
	return columnPicker({
		value, label, pick,
		options: () => [
			...plot.variables.filter(v => usable.get(v.name)?.ok).map(v => ({ name: v.name, about: [about(v.name), `= ${v.applied}`].filter(Boolean).join(' ') })),
			...[...columns].filter(name => !variableNamed(name)).flatMap(name => {
				const plain = [...linear].find(([, source]) => source === name)?.[0];
				const options = [{ name, about: description(name, type) }];
				if (plain && !variableNamed(plain)) options.push({ name: plain, about: about(plain) });
				return options;
			}),
		],
	});
}

function clearLimits(axis) {
	axis.min = axis.max = null;
}

// Each group of controls is a card headed by a mathematical glyph
const GLYPHS = { x: 'x', left: 'y', right: 'y′', trho: 'ρ', hr: 'R', kipp: 'M', echelle: 'ν', variables: 'ƒ', notes: '¶', figure: '□', style: '◐' };
const SECTION_IDS = { x: 'axis-x', left: 'axis-left', right: 'axis-right', figure: 'figure-settings' };

function section(key, title, ...extras) {
	const head = element('div', 'section-head', {},
		element('span', `glyph glyph-${key}`, { textContent: GLYPHS[key], ariaHidden: 'true' }),
		element('strong', '', { textContent: title }), ...extras);
	const set = element('fieldset', `section section-${key}`, { id: SECTION_IDS[key] ?? key }, head);
	return set;
}

function axisControls(side) {
	const axis = plot[side];
	const title = SIDES[side];
	const set = section(side, title);
	const head = set.firstChild;

	if (side === 'x') {
		set.append(picker(axis.column, `${title} column`, column => {
			// Hot stars go on the left
			plot.x = { column, flip: /^(log_)?Teff$/.test(column), log: logByDefault([column]) };
			drawControls();
			update();
		}));
	} else {
		axis.series.forEach((series, i) => set.append(seriesRow(side, series, i)));
		set.append(button('+ Add series', 'btn btn-sm btn-link px-0 add', () => {
			axis.series.push({ column: '' });
			drawControls();
			$(`#axis-${side} .series:last-of-type input`).focus();
		}, { ariaLabel: `Add series to ${title}` }));
	}

	if (side !== 'x' && !axis.series.length) {
		set.classList.add('unused');
		return set;
	}
	head.append(
		checkbox('Log', Boolean(axis.log), on => {
			axis.log = on;
			if (on && [axis.min, axis.max].some(v => v != null && v <= 0)) clearLimits(axis); // impossible on a log axis
			drawControls();
			update();
		}),
		checkbox('Flip', Boolean(axis.flip), on => { axis.flip = on; update(); }),
	);
	const label = textbox(`${title} label`, axis.label ?? '', box => { axis.label = box.value; update(); });
	label.dataset.auto = side;
	set.append(rangeRow(side), element('div', 'field', {}, element('span', '', { textContent: 'Label' }), label));
	queueMicrotask(showHints);
	return set;
}

// The axis range, always in view. An empty box shows matplotlib's choice;
// focusing it starts from that value, and the arrow keys nudge it.
function rangeRow(side) {
	const axis = plot[side];
	const title = SIDES[side];
	const reset = button('↺', 'reset', () => {
		clearLimits(axis);
		drawControls();
		update();
	}, { ariaLabel: `Automatic range for ${title}`, title: 'Automatic range' });
	const showReset = () => { reset.hidden = axis.min == null && axis.max == null; };
	showReset();

	const box = name => {
		const shown = () => (axis[name] == null ? '' : compact(axis[name]));
		const input = textbox(`${title} ${name}`, shown(), () => {
			prefilled = false;
			const text = input.value.trim();
			const value = text === '' ? null : Number(text);
			const bad = value !== null && !Number.isFinite(value);
			input.classList.toggle('is-invalid', bad);
			if (bad || value === axis[name]) return;
			axis[name] = value;
			showReset();
			update();
		}, { inputMode: 'decimal', placeholder: name, title: 'Type a value, or use ↑ and ↓ to nudge it' });
		input.dataset.limit = `${side}-${name}`;
		let prefilled = false;
		input.onfocus = () => {
			if (input.value === '' && input.placeholder !== name) {
				input.value = input.placeholder;
				prefilled = true;
			}
			input.select();
		};
		input.onblur = () => {
			if (prefilled) input.value = ''; // looked but did not change: stay automatic
			prefilled = false;
		};
		input.onkeydown = event => {
			const range = view?.[side];
			if (event.key === 'Escape') {
				input.value = shown();
				input.classList.remove('is-invalid');
				prefilled = false;
			}
			if (!range || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
			event.preventDefault();
			const now = Number(input.value || input.placeholder);
			if (!Number.isFinite(now)) return;
			// A tenth of the axis (of its decades, on a log axis); shift for a hundredth
			const fraction = (event.key === 'ArrowUp' ? 1 : -1) / (event.shiftKey ? 100 : 10);
			const next = range.log
				? now * Math.abs(range.end / range.start) ** fraction
				: now + Math.abs(range.end - range.start) * fraction;
			input.value = compact(tidy(next, range));
			input.oninput();
		};
		return input;
	};
	return element('div', 'field range', {},
		element('span', '', { textContent: 'Range' }), box('min'), element('span', 'to', { textContent: 'to' }), box('max'), reset);
}

function foldout(key, title, ...content) {
	const details = element('details', '', { open: openDetails.has(key) }, element('summary', '', { textContent: title }), ...content);
	details.ontoggle = () => openDetails[details.open ? 'add' : 'delete'](key);
	return details;
}

// matplotlib math as plain text, for hints: $\log_{10}$(ρ / g/cm$^{3}$) -> log₁₀(ρ / g/cm³)
const MATH_SYMBOLS = { odot: '☉', rho: 'ρ', nabla: '∇', chi: 'χ', Gamma: 'Γ', Omega: 'Ω', nu: 'ν', Delta: 'Δ', delta: 'δ', epsilon: 'ε', eta: 'η', kappa: 'κ', lambda: 'λ', mu: 'μ', sigma: 'σ', tau: 'τ', omega: 'ω', alpha: 'α', beta: 'β', gamma: 'γ', theta: 'θ', phi: 'φ', psi: 'ψ', pi: 'π', xi: 'ξ', zeta: 'ζ', infty: '∞', int: '∫', pm: '±', times: '×', partial: '∂', log: 'log' };
const SCRIPT = (text, digits) => [...text].map(c => digits['0123456789+-'.indexOf(c)] ?? c).join('');
function plainMath(text) {
	if (!text?.includes('$')) return text;
	return text.replace(/\$([^$]*)\$/g, (_, math) => math
		.replace(/\\dot\{(\w)\}/g, (m, c) => `${c}\u0307`.normalize('NFC'))
		.replace(/\\mathrm\{([^}]*)\}/g, '$1').replace(/\\ /g, ' ')
		.replace(/\\([A-Za-z]+)/g, (m, name) => MATH_SYMBOLS[name] ?? m)
		.replace(/\^\{([^}]*)\}/g, (m, t) => (/^[\d+-]+$/.test(t) ? SCRIPT(t, '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻') : `^${t}`))
		.replace(/_\{([^}]*)\}/g, (m, t) => (/^[\d+-]+$/.test(t) ? SCRIPT(t, '₀₁₂₃₄₅₆₇₈₉₊₋') : [...t].length === 1 ? t : `_${t}`)));
}

// Limits and labels matplotlib or the script chose appear as hints in empty boxes
function showHints() {
	for (const side of Object.keys(SIDES)) {
		const range = view?.[side];
		for (const [name, pick] of [['min', Math.min], ['max', Math.max]]) {
			const input = $(`[data-limit=${side}-${name}]`);
			if (input) input.placeholder = range ? compact(tidy(pick(range.start, range.end), range)) : name;
		}
		const separation = $('#delta-nu');
		if (separation) separation.placeholder = view?.deltaNu ? compact(Number(view.deltaNu.toPrecision(5))) : 'Type a value';
		const label = $(`[data-auto=${side}]`);
		if (label) label.placeholder = plainMath(plot[side].auto) || 'Axis label';
	}
}

// How a series will look, including anything chosen automatically
// Oscillation modes are separate things, so GYRE's are drawn as points. With
// several files and several columns, only line styles tell the columns apart.
const unconnected = () => (usedFiles()[0]?.type === 'gyre' && !(usedFiles().length > 1 && allSeries().length > 1) ? 'points' : undefined);

function appearance(series) {
	const at = allSeries().indexOf(series);
	const index = at < 0 ? allSeries().length : at;
	const many = usedFiles().length > 1;
	return {
		many,
		color: many ? '#666666' : colorHex(series.color ?? (index === 0 && trhoSpec()?.mixing ? '#2e8b57' : `C${index}`)),
		style: series.style ?? unconnected() ?? (many ? LINESTYLES[index % 4] : '-'),
		width: series.width ?? 1.5,
	};
}

function drawSwatch(swatch, series) {
	const { color, style, width } = appearance(series);
	const dots = style === 'points';
	swatch.innerHTML = `<svg width="26" height="14" aria-hidden="true"><line x1="3" x2="23" y1="7" y2="7"
		stroke-width="${dots ? 4 : width + 0.5}" stroke-linecap="${dots ? 'round' : 'butt'}"
		stroke-dasharray="${DASHES[style] ?? ''}"/></svg>`;
	swatch.querySelector('line').setAttribute('stroke', color);
}

function seriesRow(side, series, i) {
	const axis = plot[side];
	const name = `${SIDES[side]} series ${i + 1}`;
	const swatch = button('', 'swatch', () => openStyle(series, swatch), { ariaLabel: `Style of ${name}`, title: 'Color and line style' });
	drawSwatch(swatch, series);
	if (isEchelle()) Object.assign(swatch, { disabled: true, title: `Markers show the degree l, and colors show the ${usedFiles().length > 1 ? 'file' : 'degree too'}` });
	const column = picker(series.column, name, chosen => {
		Object.assign(series, { column: chosen, label: '' });
		Object.assign(axis, { label: '', log: logByDefault(axis.series.map(s => s.column).filter(Boolean)) });
		clearLimits(axis);
		drawControls();
		update();
	});
	const remove = button('×', 'remove', () => {
		axis.series.splice(i, 1);
		clearLimits(axis);
		drawControls();
		update();
	}, { ariaLabel: `Remove ${name}` });
	return element('div', 'series', {}, swatch, column, remove);
}

function openStyle(series, swatch) {
	const panel = $('#style-panel');
	const change = changes => {
		Object.assign(series, changes);
		drawSwatch(swatch, series);
		drawPanel();
		update();
	};
	function drawPanel() {
		const { many, color, style, width } = appearance(series);
		const custom = element('input', 'form-control form-control-sm form-control-color', { type: 'color', value: color, ariaLabel: 'Custom color', title: 'Custom color' });
		custom.onchange = () => change({ color: colorName(custom.value) });
		const colors = many
			? [element('p', 'small mb-2', { textContent: 'With several files, color shows the file. Change it in the files menu.' })]
			: [element('div', 'palette', {}, ...TAB10.map((hex, n) => {
				const dot = button('', '', () => change({ color: `C${n}` }), { ariaLabel: `Color ${n + 1}` });
				dot.style.background = hex;
				dot.setAttribute('aria-pressed', String(hex === color));
				return dot;
			}), custom)];
		const styles = [['-', 'Solid'], ['--', 'Dashed'], [':', 'Dotted'], ['-.', 'Dash-dot'], ['points', 'Points']];
		const widths = [0.75, 1.5, 2.5, 4].map((w, n) => [String(w), ['Thin', 'Normal', 'Thick', 'Extra thick'][n]]);
		const label = textbox('Name in legend', series.label ?? '', input => { series.label = input.value; update(); },
			{ placeholder: about(series.column) || series.column });
		panel.replaceChildren(
			...colors,
			element('div', 'pair', {},
				labeled('Line', choice('Line', styles, style, value => change({ style: value }))),
				labeled('Width', choice('Width', widths, String(width), value => change({ width: value === '1.5' ? null : Number(value) })))),
			labeled('Name in legend', label),
		);
	}
	drawPanel();
	panel.showPopover();
	showPanel(panel, swatch);
}

function noteControls() {
	const shown = plot.notes.filter(n => usedFiles().some(f => f.name === n.file));
	if (!shown.length) return [];
	const rows = shown.map((note, i) => element('div', 'd-flex gap-1 mb-1', {},
		textbox(`Label ${i + 1}`, note.text, input => { note.text = input.value; update(); }),
		button('×', 'remove', () => removeNote(note.id), { ariaLabel: `Remove label ${i + 1}` })));
	const hint = element('div', 'form-text mt-0', { textContent: 'Labels stay on their model when you change columns. Drag them on the figure.' });
	const set = section('notes', 'Labels');
	set.append(...rows, hint);
	return [set];
}

function figureControls() {
	const { figure } = plot;
	const set = key => value => { figure[key] = value; update(); };
	const sized = key => textbox(`Figure ${key}`, figure[key], input => {
		const value = input.valueAsNumber;
		if (value >= 1 && value <= 20) { figure[key] = value; fit(); update(); }
	}, { type: 'number', min: 1, max: 20, step: 0.1 });
	const places = [['best', 'Automatic'], ...['upper left', 'upper right', 'lower left', 'lower right'].map(p => [p, p[0].toUpperCase() + p.slice(1)]), ['', 'Hidden']];
	const card = section('figure', 'Figure');
	card.append(
		element('div', 'field', {}, element('span', '', { textContent: 'Title' }), textbox('Title', figure.title, input => set('title')(input.value))),
		element('div', 'pair', {},
			labeled('Legend', choice('Legend', places, figure.legend, set('legend'))),
			labeled('Text size', choice('Text size', [['8', 'Small'], ['10', 'Normal'], ['12', 'Large'], ['14', 'Extra large']], String(figure.font), v => set('font')(Number(v)))),
			labeled('Width (in)', sized('width')),
			labeled('Height (in)', sized('height'))));
	return card;
}

// -------------------------------------------------------------- variables

// Variables are kept between visits, like the main app's
function loadVariables() {
	try {
		const saved = JSON.parse(localStorage.getItem(VARIABLES_KEY)) ?? [];
		return saved.map(({ name, expression, applied, label, units }) =>
			({ id: nextVariable++, name, expression, applied: applied ?? null, label: label ?? '', units: units ?? '' }));
	} catch {
		return [];
	}
}

function saveVariables() {
	try {
		const kept = plot.variables.map(({ name, expression, applied, label, units }) => ({ name, expression, applied, label, units }));
		localStorage.setItem(VARIABLES_KEY, JSON.stringify(kept));
	} catch {
		// private browsing; variables last for this visit only
	}
}

// Which variables the selected files can supply. A variable with a bad name
// cannot be used at all (Python has already said why).
function refreshUsable() {
	usable = availability(plot.variables.filter(v => !v.problem?.name), known());
}

const variableNamed = name => plot.variables.find(v => v.name === name && usable.get(name)?.ok);

// A column's description, or a variable's label and units
function about(name) {
	const v = variableNamed(name);
	if (!v && linear.has(name)) {
		const source = linear.get(name);
		const what = description(source, usedFiles()[0]?.type);
		return `${what ? `${what}, ` : ''}10^${source}`;
	}
	if (!v) return description(name, usedFiles()[0]?.type);
	return [v.label, v.units && `(${v.units})`].filter(Boolean).join(' ');
}

// Python checks every definition; a good one becomes the version that is plotted
let checking = 0;
let checkTimer;
async function checkVariables() {
	clearTimeout(checkTimer);
	const id = ++checking;
	const { problems } = await ask({ type: 'check', variables: plot.variables.map(({ name, expression }) => ({ name, expression })) });
	if (id !== checking || problems?.length !== plot.variables.length) return; // a newer check is coming
	const before = JSON.stringify(plot.variables.map(v => [v.name, v.applied, usable.get(v.name)?.ok]));
	plot.variables.forEach((v, i) => {
		const { name, expression } = problems[i];
		v.problem = name || expression ? { name, expression } : null;
		if (!v.problem) v.applied = v.expression;
		if (!v.expression.trim()) v.applied = null;
	});
	refreshUsable();
	showVariableStatus();
	saveVariables();
	if (JSON.stringify(plot.variables.map(v => [v.name, v.applied, usable.get(v.name)?.ok])) !== before) {
		drawQuick();
		update();
	}
}

function checkSoon() {
	clearTimeout(checkTimer);
	checkTimer = setTimeout(checkVariables, 300);
}

// One line under each variable: what is wrong with it, or whether it can be plotted
function variableStatus(v) {
	if (v.problem?.name) return [v.problem.name, 'text-danger'];
	if (!v.expression.trim()) return ['Type a definition, such as mass[0] - mass.', ''];
	if (v.problem?.expression) {
		const kept = v.applied ? ` Plotting the last working version, ${v.applied}.` : '';
		return [v.problem.expression + kept, 'text-danger'];
	}
	if (!v.applied) return ['Checking…', ''];
	if (!usedFiles().length) return ['', ''];
	const state = usable.get(v.name);
	if (!state?.ok) {
		const files = usedFiles().length > 1 ? 'not every selected file has' : 'this file does not have';
		return [state?.missing.length ? `Needs ${state.missing.join(', ')}, which ${files}.` : 'Needs a variable that cannot be used.', ''];
	}
	if (known().has(v.name)) return [`Ready. It hides the column ${v.name}; write \`${v.name}\` for the column.`, 'text-success'];
	return ['Ready to plot: choose it like a column.', 'text-success'];
}

function showVariableStatus() {
	for (const v of plot.variables) {
		const status = $(`#variables [data-status="${v.id}"]`);
		if (!status) continue;
		const [text, className] = variableStatus(v);
		status.textContent = text;
		status.className = `form-text mt-0 mb-1 ${className}`;
		status.closest('.variable').classList.toggle('unavailable', !usable.get(v.name)?.ok);
	}
}

function uniqueVariableName() {
	const taken = new Set([...plot.variables.map(v => v.name), ...known()]);
	let n = 1;
	while (taken.has(`v${n}`)) n++;
	return `v${n}`;
}

// A new name also changes every place the old one was used
function renameVariable(v, input) {
	const old = v.name;
	const name = input.value.trim();
	if (name === old) return;
	const status = $(`#variables [data-status="${v.id}"]`);
	const refuse = text => {
		input.value = old;
		status.textContent = text;
		status.className = 'form-text mt-0 mb-1 text-danger';
	};
	if (!/^[A-Za-z]\w*$/.test(name)) return refuse(`'${name}' is not a valid name: use letters, digits and _, starting with a letter.`);
	if (plot.variables.some(other => other !== v && other.name === name)) return refuse(`Another variable is already named '${name}'.`);

	const wasUsable = usable.get(old)?.ok;
	for (const other of plot.variables) {
		if (other === v) continue;
		other.expression = renameIn(other.expression, old, name);
		if (other.applied) other.applied = renameIn(other.applied, old, name);
	}
	if (wasUsable) {
		for (const thing of [plot.x, ...plot.left.series, ...plot.right.series, ...plot.notes]) {
			if (thing.column === old) thing.column = name;
		}
	}
	v.name = name;
	v.problem = null;
	refreshUsable();
	saveVariables();
	drawControls();
	update();
	checkVariables();
}

function variableRow(v, i) {
	const title = `variable ${i + 1}`;
	const name = element('input', 'form-control form-control-sm', { value: v.name, ariaLabel: `Name of ${title}`, spellcheck: false });
	name.onchange = () => renameVariable(v, name);
	const expression = textbox(`Definition of ${title}`, v.expression, input => {
		v.expression = input.value;
		checkSoon();
	}, { placeholder: 'mass[0] - mass', spellcheck: false });
	expression.onchange = () => checkVariables();
	const remove = button('×', 'remove', () => {
		plot.variables.splice(plot.variables.indexOf(v), 1);
		refreshUsable();
		saveVariables();
		drawControls();
		update();
		checkVariables();
	}, { ariaLabel: `Remove ${title}` });

	const described = key => textbox(`${key === 'label' ? 'Label' : 'Units'} of ${title}`, v[key], input => {
		v[key] = input.value;
		saveVariables();
		if (usable.get(v.name)?.ok) update();
	}, { placeholder: key === 'label' ? v.name : 'M_\\odot' });
	const [text, className] = variableStatus(v);
	const status = element('div', `form-text mt-0 mb-1 ${className}`, { textContent: text, ariaLive: 'polite' });
	status.dataset.status = v.id;
	return element('div', `variable${usable.get(v.name)?.ok ? '' : ' unavailable'}`, {},
		element('div', 'variable-definition', {}, name, element('span', '', { textContent: '=' }), expression, remove),
		status,
		foldout(`variable-${v.id}`, 'Label and units',
			element('div', 'pair', {}, labeled('Label', described('label')), labeled('Units', described('units')))));
}

function variableControls() {
	const add = button('+ Add', 'btn btn-sm btn-link p-0', () => {
		plot.variables.push({ id: nextVariable++, name: uniqueVariableName(), expression: '', applied: null, label: '', units: '' });
		saveVariables();
		drawControls();
		$('#variables .variable:last-of-type [aria-label^="Definition"]').focus();
	}, { ariaLabel: 'Add a variable' });
	const set = section('variables', 'Variables', add);
	const intro = plot.variables.length ? [] : [element('div', 'form-text mt-0', { textContent: 'Build new quantities from columns, then plot them like columns.' })];
	const code = text => element('code', '', { textContent: text });
	const help = foldout('variables-help', 'How to write them',
		element('ul', 'variable-help', {},
			element('li', '', {}, 'Columns and other variables by name; numbers; ', code('+ - * / **'), ' (or ', code('^'), ').'),
			element('li', '', {}, code('mass[0]'), ' is the first row, ', code('mass[-1]'), ' the last.'),
			element('li', '', {}, 'numpy functions: ', code('sqrt exp log log10 abs sin cos …'), ', ', code('max(x)'), ' (largest value) and ',
				code('max(x, 0)'), ' (row by row), ', code('mean median std sum'), '.'),
			element('li', '', {}, 'Calculus: ', code('gradient(y, x)'), ', ', code('cumsum(y)'), ', ', code('trapz(y, x)'), ', ', code('cumtrapz(y, x)'), '.'),
			element('li', '', {}, 'Constants (cgs): ', code('pi e G c Msun Rsun Lsun au yr'), '.'),
			element('li', '', {}, 'Backticks quote awkward column names: ', code('`Re(freq)`'), '.'),
			element('li', '', {}, 'Labels and units take ', code('L_nuc'), ', ', code('M_\\odot'), ', ', code('10^33'), ', ', code('\\rho'), '.'),
			element('li', '', {}, 'Each variable you plot becomes a small function in the Python script.')));
	set.append(...intro, ...plot.variables.map(variableRow), help);
	return set;
}

// ------------------------------------------------------------------ style
//
// A figure's style is one of matplotlib's or an uploaded .mplstyle file, plus
// changes made here. The changes are .mplstyle text too, which the quick
// controls write into. Everything is kept between visits.

const FONTS = [
	['dejavusans', 'DejaVu Sans', { 'font.family': 'sans-serif', 'font.sans-serif': 'DejaVu Sans', 'mathtext.fontset': 'dejavusans' }],
	['dejavuserif', 'DejaVu Serif', { 'font.family': 'serif', 'font.serif': 'DejaVu Serif', 'mathtext.fontset': 'dejavuserif' }],
	['stix', 'STIX (Times-like)', { 'font.family': 'STIXGeneral', 'mathtext.fontset': 'stix' }],
	// cmr10 lacks many symbols; DejaVu Serif fills in for them
	['cm', 'Computer Modern', { 'font.family': 'cmr10, DejaVu Serif', 'mathtext.fontset': 'cm', 'axes.formatter.use_mathtext': 'True' }],
];
const TICKS_INSIDE = { 'xtick.direction': 'in', 'ytick.direction': 'in', 'xtick.top': 'True', 'ytick.right': 'True' };
const TICKS_OUTSIDE = { 'xtick.direction': 'out', 'ytick.direction': 'out', 'xtick.top': 'False', 'ytick.right': 'False' };
// matplotlib's defaults for what the controls show, until Python says otherwise
const STYLE_DEFAULTS = {
	'mathtext.fontset': 'dejavusans', 'xtick.direction': 'out', 'xtick.minor.visible': 'False',
	'axes.grid': 'False', 'legend.frameon': 'True', 'lines.linewidth': '1.5',
};
const UPLOADED = 'file'; // the style menu's value for the uploaded file
let styleInfo = null; // {bases, values: {base: {key: value}}} from Python
let styleDropped = []; // what the upload or the changes could not use, and why

function emptyStyle() {
	return { base: 'default', file: null, text: '', custom: {}, units: '[]' };
}

function loadStyle() {
	try {
		const saved = JSON.parse(localStorage.getItem(STYLE_KEY));
		return saved?.custom && typeof saved.text === 'string' ? { ...emptyStyle(), ...saved } : emptyStyle();
	} catch {
		return emptyStyle();
	}
}

function saveStyle() {
	try {
		localStorage.setItem(STYLE_KEY, JSON.stringify(plot.style));
	} catch {
		// private browsing
	}
}

const styleName = () => (plot.style.base === UPLOADED ? plot.style.file?.name : plot.style.base);

// A setting in the chosen style, before and after the changes made here
function styleBeneath(key) {
	const { base, file } = plot.style;
	const values = styleInfo?.values ?? { default: STYLE_DEFAULTS };
	return base === UPLOADED ? file?.rc[key] ?? values.default?.[key] : values[base]?.[key];
}
const styleValue = key => plot.style.custom[key] ?? styleBeneath(key);
const isTrue = value => /^true$/i.test(String(value ?? ''));

// For the script and the style file
function styleSpec() {
	const { base, file, custom } = plot.style;
	const { units } = plot.style;
	return base === UPLOADED
		? { base: 'default', rc: { ...file?.rc, ...custom }, units }
		: { base, rc: { ...custom }, units };
}

function styleChanged() {
	saveStyle();
	drawControls();
	update();
}

// Quick controls rewrite their lines of the changes, or add them
function setStyle(settings) {
	const lines = plot.style.text ? plot.style.text.split('\n') : [];
	for (const [key, value] of Object.entries(settings)) {
		const at = lines.findIndex(line => line.split('#')[0].split(':')[0].trim() === key);
		if (at >= 0) lines[at] = `${key}: ${value}`;
		else lines.push(`${key}: ${value}`);
		plot.style.custom[key] = String(value);
	}
	plot.style.text = lines.join('\n');
	styleChanged();
}

// Python reads the changes as it reads any style file, and says what it cannot use
let styleTimer;
async function readChanges() {
	const text = plot.style.text;
	const { rc, dropped } = await ask({ type: 'read-style', text });
	if (!rc || text !== plot.style.text) return; // more typing since
	plot.style.custom = rc;
	styleDropped = [...styleDropped.filter(([, , where]) => where !== 'changes'), ...dropped.map(([key, why]) => [key, why, 'changes'])];
	saveStyle();
	showStyleProblems();
	update();
}

async function loadStyleInfo() {
	const keys = [...new Set([...Object.keys(STYLE_DEFAULTS), ...Object.keys(TICKS_INSIDE)])];
	const { bases, values } = await ask({ type: 'styles', keys });
	if (!bases) return;
	styleInfo = { bases, values };
	drawControls();
}

async function readStyle(file) {
	const { rc, dropped, error } = await ask({ type: 'read-style', text: await file.text() });
	if (error) return message(`${file.name} could not be read: ${error}`);
	if (!Object.keys(rc).length) return message(`${file.name} has no matplotlib settings that can be used here, so the style is unchanged.`);
	plot.style.file = { name: file.name, rc };
	plot.style.base = UPLOADED;
	styleDropped = dropped.map(([key, why]) => [key, why, file.name]);
	styleChanged();
}

// Put the chosen style's own settings into the changes, to edit from there
async function startFromStyle() {
	const style = plot.style.base === UPLOADED
		? { base: 'default', rc: plot.style.file?.rc ?? {} }
		: { base: plot.style.base, rc: {} };
	const { text } = await ask({ type: 'style-file', style });
	// The style's settings, with the changes already made taking their places
	const keyOf = line => line.split('#')[0].split(':')[0].trim();
	const mine = new Map(plot.style.text.split('\n').filter(keyOf).map(line => [keyOf(line), line]));
	const settings = text.split('\n').filter(line => line && !line.startsWith('#'))
		.map(line => mine.get(keyOf(line)) ?? line);
	const rest = [...mine].filter(([key]) => !settings.some(line => keyOf(line) === key)).map(([, line]) => line);
	plot.style.text = [`# from ${styleName()}`, ...settings, ...rest].join('\n');
	styleChanged();
	readChanges();
}

async function saveStyleFile() {
	$('#download-panel').hidePopover();
	const style = styleSpec();
	if ((plot.figure.font ?? 10) !== 10) style.rc = { 'font.size': String(plot.figure.font), ...style.rc };
	const { text } = await ask({ type: 'style-file', style });
	const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
	element('a', '', { href: url, download: 'mesa-explorer.mplstyle' }).click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function showStyleProblems() {
	const list = $('#style .style-dropped');
	if (!list) return;
	list.replaceChildren(...styleDropped.map(([key, why, where]) =>
		element('li', '', {}, element('code', '', { textContent: key }), ` (${where}) left out: ${why}`)));
	list.hidden = !styleDropped.length;
}

function styleControls() {
	const { style } = plot;
	const reset = button('Reset', 'btn btn-sm btn-link p-0', () => {
		plot.style = emptyStyle();
		styleDropped = [];
		styleChanged();
	}, { ariaLabel: 'Back to matplotlib’s default style', hidden: style.base === 'default' && !style.text.trim() && style.units === '[]' });
	const set = section('style', 'Style', reset);

	// Built-in styles, then the uploaded file, then a way to upload one
	const bases = (styleInfo?.bases ?? [style.base === UPLOADED ? 'default' : style.base]).map(b => [b, b === 'default' ? 'matplotlib default' : b]);
	if (style.file) bases.push([UPLOADED, `${style.file.name} (uploaded)`]);
	bases.push(['upload', 'Upload a .mplstyle file…']);
	const upload = element('input', '', { type: 'file', accept: '.mplstyle,.txt,text/plain', hidden: true });
	upload.onchange = () => { if (upload.files[0]) readStyle(upload.files[0]); upload.value = ''; };
	const base = choice('Style', bases, style.base, value => {
		if (value === 'upload') {
			base.value = style.base;
			upload.click();
			return;
		}
		style.base = value;
		styleDropped = styleDropped.filter(([, , where]) => where === 'changes');
		styleChanged();
	});

	const fontset = styleValue('mathtext.fontset');
	const known = FONTS.some(([key]) => key === fontset);
	const font = choice('Font', [...(known ? [] : [['', 'As the style sets it']]), ...FONTS.map(([key, name]) => [key, name])],
		known ? fontset : '', value => setStyle(FONTS.find(([key]) => key === value)?.[2] ?? {}));

	const width = textbox('Line width', styleValue('lines.linewidth') ?? '', () => {}, { type: 'number', min: 0.1, max: 20, step: 0.25 });
	width.onchange = () => { if (width.valueAsNumber > 0) setStyle({ 'lines.linewidth': width.valueAsNumber }); };

	// How axis labels set off their units, whatever those are
	const units = segmented('Units in axis labels', [
		['[]', '[brackets]', 'Such as Luminosity [erg/s]'],
		['()', '(parentheses)', 'Such as Luminosity (erg/s)'],
	], style.units, value => {
		style.units = value;
		styleChanged();
	});

	const both = (x, y) => on => setStyle({ [x]: on ? 'True' : 'False', ...(y ? { [y]: on ? 'True' : 'False' } : {}) });
	const checks = element('div', 'style-checks', {},
		checkbox('Inward ticks', styleValue('xtick.direction') === 'in', on => setStyle(on ? TICKS_INSIDE : TICKS_OUTSIDE)),
		checkbox('Minor ticks', isTrue(styleValue('xtick.minor.visible')), both('xtick.minor.visible', 'ytick.minor.visible')),
		checkbox('Grid', isTrue(styleValue('axes.grid')), both('axes.grid')),
		checkbox('Legend frame', isTrue(styleValue('legend.frameon')), both('legend.frameon')));

	// The changes, as .mplstyle text: edit freely, the figure follows
	const editor = element('textarea', 'form-control form-control-sm style-text', {
		value: style.text, rows: Math.min(14, Math.max(3, style.text.split('\n').length + 1)), spellcheck: false,
		ariaLabel: 'Style changes', wrap: 'off', placeholder: 'axes.linewidth: 1.2\nxtick.labelsize: small',
	});
	editor.oninput = () => {
		style.text = editor.value;
		clearTimeout(styleTimer);
		styleTimer = setTimeout(readChanges, 400);
	};
	// matplotlib's default style has no settings of its own to start from
	const start = button(`Start from ${styleName()}’s settings`, 'btn btn-sm btn-link p-0',
		startFromStyle, { title: 'Copy every setting of the chosen style here, to edit', hidden: style.base === 'default' });
	const changes = foldout('style-changes', 'Changes, as .mplstyle settings',
		editor, element('div', 'style-tools', {}, start,
			element('a', 'small', { href: 'https://matplotlib.org/stable/users/explain/customizing.html#the-default-matplotlibrc-file', target: '_blank', rel: 'noopener', textContent: 'All settings' })));
	const problems = element('ul', 'style-dropped form-text', { hidden: true });

	set.append(
		element('div', 'field', {}, element('span', '', { textContent: 'Style' }), base),
		element('div', 'field', {}, element('span', '', { textContent: 'Font' }), font),
		element('div', 'field', {}, element('span', '', { textContent: 'Lines' }), width),
		element('div', 'field', {}, element('span', '', { textContent: 'Units in' }), units),
		checks, changes, problems, upload,
		element('div', 'style-files', {}, button('Save as .mplstyle', 'btn btn-sm btn-outline-secondary', saveStyleFile,
			{ title: 'Download this style, changes included, to use with plt.style.use' })));
	queueMicrotask(showStyleProblems);
	return set;
}

// ------------------------------------------------------------------ T-rho
//
// Temperature against density can carry pgstar's reference lines, and one
// profile can show where it burns and how it mixes. Must match mesa_script.py.

const DENSITY = new Set(['logRho', 'Rho', 'log_center_Rho', 'center_Rho', 'log_cntr_Rho', 'cntr_Rho']);
const TEMPERATURE = new Set(['logT', 'T', 'log_center_T', 'center_T', 'log_cntr_T', 'cntr_T']);
// Profile columns of energy generation by reaction category (erg/g/s), which add up to about eps_nuc
const CATEGORIES = ['pp', 'cno', 'tri_alpha', 'c_alpha', 'n_alpha', 'o_alpha', 'ne_alpha', 'na_alpha', 'mg_alpha',
	'si_alpha', 's_alpha', 'ar_alpha', 'ca_alpha', 'ti_alpha', 'cr_alpha', 'fe_co_ni', 'c12_c12', 'c12_o16', 'o16_o16',
	'pnhe4', 'ni56_co56', 'co56_fe56'];
const REFERENCES = [
	['burning', 'Burning lines (H, He, C, O)'],
	['degeneracy', 'Degeneracy (ε_F ≈ 4kT)'],
	['radiation', 'P_rad ≈ P_gas'],
	['gamma1', 'Γ₁ < 4/3'],
];

const isTrho = () => DENSITY.has(plot.x.column) && plotted(plot.left).length > 0
	&& plotted(plot.left).every(s => TEMPERATURE.has(s.column));
const oneProfile = () => usedFiles().length === 1 && usedFiles()[0].type === 'profile';
const burningSource = () => (has('eps_nuc') ? 'eps_nuc' : CATEGORIES.filter(c => columns.has(c)));

function trhoSpec() {
	if (!isTrho()) return null;
	const { trho } = plot;
	const source = burningSource();
	return {
		lines: REFERENCES.map(([key]) => key).filter(key => trho[key]),
		burning: trho.bands && oneProfile() && source.length ? source : null,
		mixing: trho.mixing && oneProfile() && columns.has('mixing_type'),
	};
}

function trhoControls() {
	if (!isTrho()) return [];
	const { trho } = plot;
	const set = section('trho', 'T–ρ extras');
	const toggle = (key, text, { disabled = false, tip = '' } = {}) => {
		const box = checkbox(text, trho[key] && !disabled, on => { trho[key] = on; update(); });
		box.querySelector('input').disabled = disabled;
		if (tip) box.title = tip;
		box.classList.toggle('text-body-secondary', disabled);
		return box;
	};
	const references = element('div', 'reference-checks', {}, ...REFERENCES.map(([key, text]) => toggle(key, text)));
	const profile = oneProfile();
	const bandsTip = !profile ? 'For a single profile file.'
		: !burningSource().length ? 'Needs eps_nuc (or reaction categories such as pp and cno) in profile_columns.list, or a variable named eps_nuc.' : '';
	const mixingTip = !profile ? 'For a single profile file.'
		: !columns.has('mixing_type') ? 'Needs mixing_type in profile_columns.list.' : '';
	const along = element('div', 'reference-checks', {},
		toggle('bands', 'Burning regions', { disabled: Boolean(bandsTip), tip: bandsTip || 'Wide bands where ε_nuc exceeds 1, 10³ and 10⁷ erg/g/s' }),
		toggle('mixing', 'Mixing regions', { disabled: Boolean(mixingTip), tip: mixingTip || 'Colors the profile by mixing type, as pgstar does' }));
	set.append(
		element('div', 'form-text mt-0 mb-1', { textContent: 'Reference lines (from MESA’s pgstar)' }), references,
		element('div', 'form-text mt-2 mb-1', { textContent: 'Along the profile' }), along);
	return [set];
}

// ------------------------------------------------------------- HR diagram
//
// Luminosity against effective temperature can carry lines of constant
// radius. Must match mesa_script.py.

const EFFECTIVE_TEMPERATURE = new Set(['log_Teff', 'Teff', 'effective_T']);
const LUMINOSITY = new Set(['log_L', 'L', 'luminosity']);

const isHR = () => EFFECTIVE_TEMPERATURE.has(plot.x.column) && plotted(plot.left).length > 0
	&& plotted(plot.left).every(s => LUMINOSITY.has(s.column));
const hrSpec = () => (isHR() ? { lines: plot.hr.radius ? ['radius'] : [] } : null);

function hrControls() {
	if (!isHR()) return [];
	const { hr } = plot;
	const radius = checkbox('Constant radius', hr.radius, on => { hr.radius = on; update(); });
	radius.title = 'Lines of constant R, from L = 4πR²σT⁴, at round radii that suit the axis limits';
	const set = section('hr', 'HR diagram extras');
	set.append(
		element('div', 'form-text mt-0 mb-1', { textContent: 'Reference lines' }),
		element('div', 'reference-checks', {}, radius));
	return [set];
}

// ------------------------------------------------------------- Kippenhahn
//
// Masses against age or model number can show where one history's star mixes
// and burns, using mkipp2. Must match mesa_script.py.

const isKipp = () => ['star_age', 'model_number'].includes(plot.x.column) && plotted(plot.left).length > 0
	&& plotted(plot.left).every(s => /^star_mass$|core_mass$/.test(s.column)) && usedFiles()[0]?.type === 'history';

// Why regions of one kind cannot be shown, if they cannot
function kippProblem(kind) {
	if (usedFiles().length !== 1) return 'For a single history file.';
	const [, ...others] = KIPP_NEEDS;
	const lacking = others.filter(name => !columns.has(name));
	if (lacking.length) return `Needs ${lacking.join(', ')} in history_columns.list.`;
	return columns.has(`${kind === 'mixing' ? 'mix' : 'burn'}_type_1`) ? '' : `Needs a line such as "${kind}_regions 40" in history_columns.list.`;
}

const kippSpec = () => (isKipp() ? Object.fromEntries(['mixing', 'burning'].map(kind => [kind, plot.kipp[kind] && !kippProblem(kind)])) : null);

function kippControls() {
	if (!isKipp()) return [];
	const toggle = (kind, text, tip) => {
		const problem = kippProblem(kind);
		const box = checkbox(text, plot.kipp[kind] && !problem, on => { plot.kipp[kind] = on; update(); });
		box.querySelector('input').disabled = Boolean(problem);
		box.title = problem || tip;
		box.classList.toggle('text-body-secondary', Boolean(problem));
		return box;
	};
	const set = section('kipp', 'Kippenhahn extras');
	set.append(
		element('div', 'form-text mt-0 mb-1', { textContent: 'Regions of the star (drawn with mkipp2)' }),
		element('div', 'reference-checks', {},
			toggle('mixing', 'Mixing regions', 'Hatching where the star convects, overshoots and so on'),
			toggle('burning', 'Burning regions', 'Color by net energy generation: red for heating, blue for neutrino cooling')));
	return [set];
}

// ------------------------------------------------------ Echelle diagrams
//
// GYRE frequencies against themselves, folded by the large separation. Must
// match mesa_script.py.

const isEchelle = () => usedFiles()[0]?.type === 'gyre' && FREQUENCIES.includes(plot.x.column) && columns.has(plot.x.column)
	&& columns.has('l') && !variableNamed(plot.x.column) && !plotted(plot.right).length
	&& plotted(plot.left).length === 1 && plotted(plot.left)[0].column === plot.x.column;
const echelleSpec = () => (isEchelle() ? { delta_nu: plot.echelle.delta_nu } : null);

function echelleControls() {
	if (!isEchelle()) return [];
	const input = textbox('Large separation', plot.echelle.delta_nu ?? '', () => {
		const text = input.value.trim();
		const value = text === '' ? null : Number(text);
		const bad = value !== null && !(Number.isFinite(value) && value > 0);
		input.classList.toggle('is-invalid', bad);
		if (bad || value === plot.echelle.delta_nu) return;
		plot.echelle.delta_nu = value;
		update();
	}, { id: 'delta-nu', inputMode: 'decimal', title: 'In the units of the frequencies. Use ↑ and ↓ to nudge it' });
	input.onkeydown = event => {
		if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
		event.preventDefault();
		const now = Number(input.value || input.placeholder);
		if (!(now > 0)) return;
		// A thousandth at a time, or a tenth of that with shift: ridges tilt quickly
		const step = 10 ** Math.floor(Math.log10(now)) / (event.shiftKey ? 1000 : 100);
		input.value = Number((now + (event.key === 'ArrowUp' ? step : -step)).toPrecision(8));
		input.oninput();
	};
	const set = section('echelle', 'Echelle extras');
	set.append(
		element('div', 'field', {}, element('span', '', { textContent: 'Δν' }), input),
		element('div', 'form-text mt-1 mb-0', {
			textContent: 'The large separation. Left empty, it is the typical spacing of the l = 0 modes. Adjust it until the ridges stand straight.',
		}));
	queueMicrotask(showHints);
	return [set];
}

// ---------------------------------------------------------- undo and redo

const past = [];
let position = -1;
let amend = false; // whether the next state replaces the latest one

function snapshot() {
	return JSON.stringify({ plot, files: files.map(({ name, label, color, use }) => ({ name, label, color, use })) },
		(key, value) => (key === 'auto' || key === 'problem' ? undefined : value));
}

function remember() {
	const now = snapshot();
	const replace = amend;
	amend = false;
	if (now === past[position]) return;
	if (replace) position--;
	past.splice(position + 1, Infinity, now);
	position = past.length - 1;
	showHistory();
}

function showHistory() {
	$('#undo').disabled = position <= 0;
	$('#redo').disabled = position >= past.length - 1;
}

function travel(step) {
	clearTimeout(timer);
	if (step < 0) remember(); // include a change that has not been drawn yet
	hideToast();
	amend = false;
	if (!step || !past[position + step]) return;
	position += step;
	const saved = JSON.parse(past[position]);
	plot = saved.plot;
	for (const file of files) {
		Object.assign(file, { color: undefined }, saved.files.find(f => f.name === file.name) ?? { use: false });
	}
	showHistory();
	saveVariables();
	saveStyle();
	plottedBefore = []; // nothing to explain
	filesChanged();
	checkVariables();
}

$('#undo').onclick = () => travel(-1);
$('#redo').onclick = () => travel(1);
document.addEventListener('keydown', event => {
	const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName);
	if (typing || $('#code').open || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
	event.preventDefault();
	travel(event.shiftKey ? 1 : -1);
});

// ---------------------------------------------------------- talk to Python

const worker = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
let starting = 'Starting Python…';
let nextId = 1;
const waiting = new Map();

function ask(question) {
	return new Promise(resolve => {
		waiting.set(nextId, resolve);
		worker.postMessage({ ...question, id: nextId++ });
	});
}

worker.onmessage = ({ data }) => {
	if (data.type === 'status') showStarting(data.text);
	else if (data.type === 'ready') starting = null;
	else if (data.type === 'fatal') failed(data.text);
	else if (waiting.has(data.id)) { waiting.get(data.id)(data); waiting.delete(data.id); }
	else if (data.error) message(data.error);
};
worker.onerror = event => failed(event.message);
checkVariables(); // saved variables, against this version of the checker
loadStyleInfo();

function showStarting(text) {
	starting = text;
	if ($('#hint')) $('#hint').textContent = text;
}
function failed(reason) {
	showStarting('Python could not start.');
	message(`Python could not start. Check your connection and reload the page. ${reason ?? ''}`);
}

function describePlot() {
	const { figure, notes } = plot;
	const side = axis => ({ ...axis, series: plotted(axis).map(s => ({ ...s, style: s.style ?? unconnected() })) });
	return {
		files: usedFiles().map(({ name, original, type, label, color, freq_units, header }) => ({ name, original, type, label, color, freq_units, header })),
		x: { ...plot.x, column: has(plot.x.column) ? plot.x.column : '' },
		left: side(plot.left),
		right: side(plot.right),
		notes,
		trho: trhoSpec(),
		hr: hrSpec(),
		kipp: kippSpec(),
		echelle: echelleSpec(),
		variables: plot.variables
			.filter(v => usable.get(v.name)?.ok)
			.map(({ name, applied, label, units }) => ({ name, expression: applied, label, units })),
		figure,
		style: styleSpec(),
		legend: { show: figure.legend !== '', loc: figure.legend || 'best' },
	};
}

// Only one redraw runs at a time. Changes made meanwhile collapse into one more.
let timer, drawing = false, stale = false, drawnWidth = 0;
function update() {
	closePoint();
	markQuick();
	clearTimeout(timer);
	timer = setTimeout(redraw, 120);
}

async function redraw() {
	if (!files.length) return;
	remember();
	if (drawing) { stale = true; return; }
	const spec = describePlot();
	const hint = !spec.files.length ? 'Choose a file to plot from the files menu.'
		: !spec.x.column ? 'Choose a column for the x-axis.'
		: !spec.left.series.length ? 'Choose a column for the left y-axis.'
		: null;
	if (hint) return show({ hint });

	drawing = true;
	if (starting && $('#hint')) $('#hint').textContent = starting;
	drawnWidth = $('#figure').clientWidth;
	const dpi = Math.min(220, Math.max(72, Math.round((drawnWidth * devicePixelRatio) / spec.figure.width)));
	const slow = setTimeout(() => $('#figure').classList.add('drawing'), 400); // most plots are quicker
	const result = await ask({ type: 'render', spec, dpi });
	clearTimeout(slow);
	$('#figure').classList.remove('drawing');
	drawing = false;
	if (stale) { stale = false; redraw(); }
	show(result);
}

let imageUrl;
function show({ hint, script: source, labels, image, view: newView, error }) {
	script = source ?? '';
	view = newView;
	$('#script').replaceChildren(...highlighted(script));
	$('#error').hidden = !error;
	$('#error').textContent = error ?? '';
	for (const [side, text] of Object.entries(labels ?? {})) plot[side].auto = text;
	showHints();
	$('#download-button').disabled = !image;
	$('#code-button').disabled = !script;
	$('#tip').hidden = !image;
	if (image) {
		URL.revokeObjectURL(imageUrl);
		imageUrl = URL.createObjectURL(new Blob([image], { type: 'image/png' }));
		const picture = $('#figure img') ?? element('img', '', { draggable: false });
		picture.alt = `${allSeries().map(s => s.column).join(', ')} against ${plot.x.column}`;
		picture.src = imageUrl;
		$('#hint')?.remove();
		if (!picture.isConnected) $('#figure').prepend(picture);
	} else {
		$('#figure').replaceChildren(element('p', '', { id: 'hint', textContent: hint ?? 'This figure could not be drawn.' }));
	}
	drawZoomReset();
}

// Make the figure as large as the space allows, keeping its shape
function fit() {
	const stage = $('#stage');
	const ratio = plot.figure.width / plot.figure.height;
	const tall = matchMedia('(max-width: 767px)').matches;
	const width = Math.floor(tall ? stage.clientWidth : Math.min(stage.clientWidth, stage.clientHeight * ratio));
	Object.assign($('#figure').style, { width: `${width}px`, height: `${Math.floor(width / ratio)}px` });
	if (drawnWidth && Math.abs(width / drawnWidth - 1) > 0.15) update();
}
new ResizeObserver(fit).observe($('#stage'));

// ------------------------------------------------- zooming and labeling

function drawZoomReset() {
	$('#reset')?.remove();
	const zoomed = Object.keys(SIDES).some(side => plot[side].min != null || plot[side].max != null);
	if (!zoomed) return;
	$('#quick').append(button('Reset zoom', 'btn btn-sm btn-primary', () => {
		Object.keys(SIDES).forEach(side => clearLimits(plot[side]));
		drawControls();
		update();
	}, { id: 'reset' }));
}

function closePoint() {
	$('#point')?.remove();
	$('#figure .dot')?.remove();
}

function removeNote(id) {
	plot.notes = plot.notes.filter(n => n.id !== id);
	drawControls();
	update();
}

// A card about one point on a curve, where it can also be given a label
function showPoint(point, note) {
	const typed = $('#point input')?.value;
	closePoint();
	if (!point) return;
	const [x, y] = point.place;
	const dot = element('div', 'dot');
	Object.assign(dot.style, { left: `${100 * x}%`, bottom: `${100 * y}%` });

	const text = textbox('Label for this point', typed ?? note?.text ?? '', () => {}, { placeholder: 'Label, such as ZAMS' });
	const step = by => async () => showPoint((await ask({ type: 'point', file: point.file, column: point.column, row: point.row + by })).point, note);
	const save = () => {
		const { file, column, row, model } = point;
		if (note) Object.assign(note, { file, column, row, model, text: text.value });
		else if (text.value) {
			const [, bottom, , top] = view.box;
			const high = (y - bottom) / (top - bottom) > 0.75;
			const id = Math.max(0, ...plot.notes.map(n => n.id)) + 1;
			plot.notes.push({ id, file, column, row, model, text: text.value, dx: 0, dy: high ? -35 : 30 });
		}
		drawControls();
		update();
	};
	const facts = element('dl', '', {}, ...point.info.flatMap(([name, value]) => [
		element('dt', '', { textContent: name, title: about(name) }), element('dd', '', { textContent: value }),
	]));
	const title = usedFiles().length > 1 ? files.find(f => f.name === point.file).label : point.model != null ? 'Model' : 'Point';
	const card = element('div', '', { id: 'point' },
		element('div', 'd-flex align-items-center gap-1', {},
			element('strong', 'me-auto text-truncate', { textContent: title }),
			button('‹', 'btn btn-sm btn-outline-secondary py-0', step(-1), { ariaLabel: 'Previous point' }),
			button('›', 'btn btn-sm btn-outline-secondary py-0', step(1), { ariaLabel: 'Next point' }),
			button('×', 'remove', closePoint, { ariaLabel: 'Close' })),
		facts,
		element('div', 'd-flex gap-1', {}, text, button(note ? 'Save' : 'Add', 'btn btn-sm btn-primary', save)));
	if (note) card.append(button('Remove label', 'btn btn-sm btn-link text-danger px-0', () => removeNote(note.id)));
	card.onkeydown = event => {
		if (event.key === 'Escape') closePoint();
		if (event.key === 'Enter' && event.target === text) { event.preventDefault(); save(); }
	};
	$('#figure').append(dot, card);
	// Beside the point, on whichever side has room, and inside the figure
	const { clientWidth: width, clientHeight: height } = $('#figure');
	const left = x > 0.5 ? x * width - card.offsetWidth - 18 : x * width + 18;
	const top = (1 - y) * height - card.offsetHeight / 2;
	Object.assign(card.style, {
		left: `${Math.max(4, Math.min(width - card.offsetWidth - 4, left))}px`,
		top: `${Math.max(4, Math.min(height - card.offsetHeight - 4, top))}px`,
	});
	text.focus({ preventScroll: true });
}

interact($('#figure'), () => view, {
	async click(near) {
		if ($('#point')) return closePoint();
		showPoint((await ask({ type: 'point', near })).point);
	},
	async openNote(id) {
		closePoint();
		const note = plot.notes.find(n => n.id === id);
		const shown = allSeries().map(s => s.column);
		const column = shown.includes(note.column) ? note.column : shown[0];
		showPoint((await ask({ type: 'point', file: note.file, column, row: note.row })).point, note);
	},
	moveNote(id, dx, dy) {
		const note = plot.notes.find(n => n.id === id);
		note.dx += dx * plot.figure.width * 72; // 72 points to the inch
		note.dy += dy * plot.figure.height * 72;
		update();
	},
	zoom({ x, y }) {
		for (const [side, range] of [['x', x], ['left', y], ['right', y]]) {
			if (!view[side]) continue;
			const ends = range.map(f => tidy(valueAt(f, view[side]), view[side])).sort((a, b) => a - b);
			if (ends[0] < ends[1]) [plot[side].min, plot[side].max] = ends;
		}
		drawControls();
		update();
	},
});

// --------------------------------------------------------- code, downloads

function save(content, type, extension) {
	const names = [allSeries().map(s => s.column).slice(0, 3).join('-'), plot.x.column];
	const name = names.join('-vs-').replace(/[^\w.-]+/g, '_');
	const url = URL.createObjectURL(new Blob([content], { type }));
	element('a', '', { href: url, download: `${name}.${extension}` }).click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function exported(format, dpi) {
	const { image, error } = await ask({ type: 'export', spec: describePlot(), format, dpi });
	if (!image) throw new Error(error);
	return image;
}

for (const item of document.querySelectorAll('[data-format]')) {
	item.onclick = async () => {
		$('#download-panel').hidePopover();
		const { format } = item.dataset;
		try {
			save(await exported(format, 300), { png: 'image/png', pdf: 'application/pdf', svg: 'image/svg+xml' }[format], format);
		} catch (error) {
			message(error.message);
		}
	};
}

function briefly(target, text) {
	const before = target.textContent;
	target.textContent = text;
	setTimeout(() => (target.textContent = before), 1500);
}

$('#copy-image').onclick = async () => {
	$('#download-panel').hidePopover();
	try {
		// Safari insists on receiving a promise, made during the click
		const picture = exported('png', 200).then(image => new Blob([image], { type: 'image/png' }));
		await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })]);
		briefly($('#download-button'), 'Copied');
	} catch {
		message('This browser would not copy the image. Download the PNG instead.');
	}
};
const saveScript = () => { $('#download-panel').hidePopover(); save(script, 'text/x-python', 'py'); };
$('#save-script').onclick = $('#save-script-2').onclick = saveScript;
$('#save-style').onclick = saveStyleFile;
$('#code-button').onclick = () => $('#code').showModal();
$('#about-button').onclick = () => { $('#help-panel').hidePopover(); $('#about').showModal(); };
for (const name of ['code', 'about']) {
	const dialog = $(`#${name}`);
	$(`#close-${name}`).onclick = () => dialog.close();
	dialog.onclick = event => { if (event.target === dialog) dialog.close(); }; // a click outside it
}
$('#copy-citation').onclick = async () => {
	await navigator.clipboard.writeText($('#citation').textContent);
	briefly($('#copy-citation'), 'Copied');
};
$('#copy-script').onclick = async () => {
	await navigator.clipboard.writeText(script);
	briefly($('#copy-script'), 'Copied');
};

// ----------------------------------------------------------------- set up

document.querySelectorAll('.choose-files').forEach(b => (b.onclick = () => $('#files').click()));
$('#files').onchange = async event => {
	const chosen = [...event.target.files];
	event.target.value = ''; // so the same file can be chosen again
	await addFiles(chosen);
};
$('#controls').onsubmit = event => event.preventDefault();

const hasFiles = event => event.dataTransfer?.types.includes('Files');
document.ondragover = event => {
	if (!hasFiles(event)) return;
	event.preventDefault();
	document.body.classList.add('dropping');
};
document.ondragleave = event => { if (!event.relatedTarget) document.body.classList.remove('dropping'); };
document.ondrop = event => {
	if (!hasFiles(event)) return;
	event.preventDefault();
	document.body.classList.remove('dropping');
	addFiles([...event.dataTransfer.files]);
};

loadDescriptions().catch(() => {});
