// The page only edits a plot description. worker.js turns that into a Python
// script, runs it, and sends back the picture (and the script, for those who
// ask to see it).

import { columnPicker, description, loadDescriptions } from './columns.js';
import { compact, interact, tidy, valueAt } from './figure.js';
import { availablePlots } from './quick-plots.js';

const $ = selector => document.querySelector(selector);
const LINESTYLES = ['-', '--', ':', '-.'];
const DASHES = { '--': '6 3', ':': '2 3', '-.': '6 3 2 3', points: '0 6' };
const TAB10 = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf'];
const SIDES = { x: 'x-axis', left: 'Left y-axis', right: 'Right y-axis' };

const files = []; // {name, original, type, columns, label, color, use}
let plot = {
	x: { column: '' },
	left: { series: [] },
	right: { series: [] },
	notes: [], // labels on the figure; see mesa_script.py
	figure: { width: 6.4, height: 4.8, title: '', font: 10, legend: 'best' },
};
let columns = new Set(); // columns that every selected file has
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

const usedFiles = () => files.filter(f => f.use);
const colorHex = color => (/^C\d+$/.test(color) ? TAB10[color.slice(1) % 10] : color);
// Name matplotlib's own colors the way matplotlib does
const colorName = hex => (TAB10.includes(hex) ? `C${TAB10.indexOf(hex)}` : hex);
const plotted = axis => axis.series.filter(s => columns.has(s.column));
const allSeries = () => [...plotted(plot.left), ...plotted(plot.right)];

function message(text) {
	$('#message').textContent = text;
	$('#message').hidden = !text;
}

// Panels open beside whatever button opened them
function showPanel(panel, anchor) {
	const box = anchor.getBoundingClientRect();
	const left = Math.min(box.left, innerWidth - panel.offsetWidth - 8);
	const top = Math.min(box.bottom + 4, innerHeight - panel.offsetHeight - 8);
	Object.assign(panel.style, { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` });
}
for (const name of ['files', 'download']) {
	$(`#${name}-panel`).addEventListener('toggle', event => {
		if (event.newState === 'open') showPanel(event.target, $(`#${name}-button`));
	});
}

// ------------------------------------------------------------------ files

// Read only the top of the file: enough for the column pickers to work while
// Python is still loading.
async function inspect(file) {
	const lines = (await file.slice(0, 2 ** 20).text()).split('\n');
	const names = (lines[5] ?? '').trim().split(/\s+/);
	const values = (lines[6] ?? '').trim().split(/\s+/);
	if (names[0] === '' || values[0] === '' || !Number.isNaN(Number(names[0])) || names.length !== values.length) {
		throw new Error(`${file.name} does not look like a MESA history or profile file.`);
	}
	const type = names.includes('zone') ? 'profile'
		: names.includes('model_number') || names.includes('star_age') ? 'history' : 'gyre';
	return { type, columns: names };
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

async function addFiles(list) {
	const problems = [];
	let first = null;
	for (const file of list) {
		try {
			const info = await inspect(file);
			const buffer = await file.arrayBuffer();
			const name = uniqueName(file.name);
			first ??= info.type;
			files.push({ ...info, name, original: file.name, label: name, use: true });
			worker.postMessage({ type: 'add', name, buffer }, [buffer]);
		} catch (error) {
			problems.push(error.message);
		}
	}
	// Histories and profiles share almost no columns, so plot one type at a time
	if (first) files.forEach(f => (f.use &&= f.type === first));
	message(problems.join(' '));
	if (first) filesChanged();
}

function removeFile(file) {
	files.splice(files.indexOf(file), 1);
	worker.postMessage({ type: 'remove', name: file.name });
	filesChanged();
}

function filesChanged() {
	const used = usedFiles();
	columns = new Set(used[0]?.columns.filter(c => used.every(f => f.columns.includes(c))));

	// Start from a sensible plot if nothing currently chosen applies
	if (used.length && !(columns.has(plot.x.column) && plotted(plot.left).length)) {
		const [first] = availablePlots(used[0].type, columns);
		const [x, y] = columns;
		usePlot(first ?? { x, left: y ? [y] : [] });
	}
	drawFiles();
	drawControls();
	update();
}

function drawFiles() {
	const used = usedFiles();
	document.body.classList.toggle('empty', !files.length);
	if (!files.length) $('#files-panel').hidePopover();
	$('#files-button').textContent = used.length === 1 ? used[0].label : `${used.length} files`;
	$('#file-list').replaceChildren(...files.map(file => {
		const use = element('input', 'form-check-input m-0', { type: 'checkbox', checked: file.use, ariaLabel: `Plot ${file.name}` });
		use.onchange = () => { file.use = use.checked; filesChanged(); };
		const index = used.indexOf(file);
		const color = element('input', '', {
			type: 'color', value: colorHex(file.color ?? `C${Math.max(0, index)}`), ariaLabel: `Color for ${file.name}`,
		});
		// With one file, color belongs to each series instead
		color.style.visibility = used.length > 1 && file.use ? '' : 'hidden';
		color.oninput = () => { file.color = colorName(color.value); update(); };
		const label = textbox(`Name for ${file.name} in the legend`, file.label, input => {
			file.label = input.value;
			$('#files-button').textContent = used.length === 1 ? used[0].label : `${used.length} files`;
			update();
		}, { title: `${file.original} (${file.type})` });
		const remove = button('×', 'remove', () => removeFile(file), { ariaLabel: `Remove ${file.name}` });
		return element('div', 'file', {}, use, color, label, remove);
	}));
}

// --------------------------------------------------------------- controls

function usePlot({ x, flip = false, left, right = [] }) {
	plot.x = { column: x, flip };
	plot.left = { series: left.map(column => ({ column })) };
	plot.right = { series: right.map(column => ({ column })) };
}

function drawControls() {
	const focused = document.activeElement?.closest?.('#controls') && document.activeElement.ariaLabel;
	const type = usedFiles()[0]?.type;
	$('#quick').replaceChildren(...availablePlots(type, columns).map(quick =>
		button(quick.name, 'btn btn-sm btn-outline-secondary', () => { usePlot(quick); drawControls(); update(); })));

	$('#controls').replaceChildren(axisControls('x'), axisControls('left'), axisControls('right'), ...noteControls(), figureControls());

	// Redrawing replaces the focused control, so put keyboard users back on it
	const again = focused && [...$('#controls').querySelectorAll('[aria-label]')].find(n => n.ariaLabel === focused);
	if (again) {
		again.focus();
		again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
	}
}

function picker(value, label, pick) {
	const type = usedFiles()[0]?.type;
	return columnPicker({
		value, label, pick,
		options: () => [...columns].map(name => ({ name, about: description(name, type) })),
	});
}

function clearLimits(axis) {
	axis.min = axis.max = null;
}

function axisControls(side) {
	const axis = plot[side];
	const title = SIDES[side];
	const set = element('fieldset', '', { id: `axis-${side}` });
	const head = element('div', 'axis-head', {}, element('strong', '', { textContent: title }));
	set.append(head);

	if (side === 'x') {
		set.append(picker(axis.column, `${title} column`, column => {
			// Hot stars go on the left
			plot.x = { column, flip: /^(log_)?Teff$/.test(column) };
			clearLimits(plot.left);
			clearLimits(plot.right);
			drawControls();
			update();
		}));
	} else {
		axis.series.forEach((series, i) => set.append(seriesRow(side, series, i)));
		set.append(button('+ Add series', 'btn btn-sm btn-link px-0', () => {
			axis.series.push({ column: '' });
			drawControls();
			$(`#axis-${side} .series:last-of-type input`).focus();
		}, { ariaLabel: `Add series to ${title}` }));
	}

	if (side !== 'x' && !axis.series.length) return set;
	head.append(
		checkbox('Log', Boolean(axis.log), on => { axis.log = on; update(); }),
		checkbox('Flip', Boolean(axis.flip), on => { axis.flip = on; update(); }),
	);
	const limits = ['min', 'max'].map(name => {
		const input = textbox(`${title} ${name}`, axis[name] == null ? '' : compact(axis[name]), box => {
			axis[name] = box.value === '' ? null : box.valueAsNumber;
			update();
		}, { type: 'number', step: 'any' });
		input.dataset.limit = `${side}-${name}`;
		return input;
	});
	const label = textbox(`${title} label`, axis.label ?? '', box => { axis.label = box.value; update(); });
	label.dataset.auto = side;
	set.append(foldout(`${side}`, 'Limits and label', element('div', 'pair mb-1', {}, ...limits), label));
	queueMicrotask(showHints);
	return set;
}

function foldout(key, title, ...content) {
	const details = element('details', '', { open: openDetails.has(key) }, element('summary', '', { textContent: title }), ...content);
	details.ontoggle = () => openDetails[details.open ? 'add' : 'delete'](key);
	return details;
}

// Limits and labels matplotlib or the script chose appear as hints in empty boxes
function showHints() {
	for (const side of Object.keys(SIDES)) {
		const range = view?.[side];
		for (const [name, pick] of [['min', Math.min], ['max', Math.max]]) {
			const input = $(`[data-limit=${side}-${name}]`);
			if (input) input.placeholder = range ? compact(tidy(pick(range.start, range.end), range)) : name;
		}
		const label = $(`[data-auto=${side}]`);
		if (label) label.placeholder = plot[side].auto || 'Axis label';
	}
}

// How a series will look, including anything chosen automatically
function appearance(series) {
	const at = allSeries().indexOf(series);
	const index = at < 0 ? allSeries().length : at;
	const many = usedFiles().length > 1;
	return {
		many,
		color: many ? '#666666' : colorHex(series.color ?? `C${index}`),
		style: series.style ?? (many ? LINESTYLES[index % 4] : '-'),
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
	const column = picker(series.column, name, chosen => {
		Object.assign(series, { column: chosen, label: '' });
		Object.assign(axis, { label: '', log: false });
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
			{ placeholder: description(series.column, usedFiles()[0]?.type) || series.column });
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
	return [element('fieldset', '', { id: 'notes' }, element('div', 'axis-head', {}, element('strong', '', { textContent: 'Labels' })), ...rows, hint)];
}

function figureControls() {
	const { figure } = plot;
	const set = key => value => { figure[key] = value; update(); };
	const sized = key => textbox(`Figure ${key}`, figure[key], input => {
		const value = input.valueAsNumber;
		if (value >= 1 && value <= 20) { figure[key] = value; fit(); update(); }
	}, { type: 'number', min: 1, max: 20, step: 0.1 });
	const places = [['best', 'Automatic'], ...['upper left', 'upper right', 'lower left', 'lower right'].map(p => [p, p[0].toUpperCase() + p.slice(1)]), ['', 'Hidden']];
	return foldout('figure', 'Title, legend and size',
		labeled('Title', textbox('Title', figure.title, input => set('title')(input.value))),
		element('div', 'pair', {},
			labeled('Legend', choice('Legend', places, figure.legend, set('legend'))),
			labeled('Text size', choice('Text size', [['8', 'Small'], ['10', 'Normal'], ['12', 'Large'], ['14', 'Extra large']], String(figure.font), v => set('font')(Number(v)))),
			labeled('Width (in)', sized('width')),
			labeled('Height (in)', sized('height'))));
}

// ---------------------------------------------------------- undo and redo

const past = [];
let position = -1;

function snapshot() {
	return JSON.stringify({ plot, files: files.map(({ name, label, color, use }) => ({ name, label, color, use })) },
		(key, value) => (key === 'auto' ? undefined : value));
}

function remember() {
	const now = snapshot();
	if (now === past[position]) return;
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
	if (!past[position + step]) return;
	position += step;
	const saved = JSON.parse(past[position]);
	plot = saved.plot;
	for (const file of files) {
		Object.assign(file, { color: undefined }, saved.files.find(f => f.name === file.name) ?? { use: false });
	}
	showHistory();
	filesChanged();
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
	const side = axis => ({ ...axis, series: plotted(axis) });
	return {
		files: usedFiles().map(({ name, original, type, label, color }) => ({ name, original, type, label, color })),
		x: { ...plot.x, column: columns.has(plot.x.column) ? plot.x.column : '' },
		left: side(plot.left),
		right: side(plot.right),
		notes,
		figure,
		legend: { show: figure.legend !== '', loc: figure.legend || 'best' },
	};
}

// Only one redraw runs at a time. Changes made meanwhile collapse into one more.
let timer, drawing = false, stale = false, drawnWidth = 0;
function update() {
	closePoint();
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
	const result = await ask({ type: 'render', spec, dpi });
	drawing = false;
	if (stale) { stale = false; redraw(); }
	show(result);
}

let imageUrl;
function show({ hint, script: source, labels, image, view: newView, error }) {
	script = source ?? '';
	view = newView;
	$('#script').textContent = script;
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
		element('dt', '', { textContent: name, title: description(name) }), element('dd', '', { textContent: value }),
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
			save(await exported(format, 300), format === 'pdf' ? 'application/pdf' : 'image/png', format);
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
$('#code-button').onclick = () => $('#code').showModal();
$('#close-code').onclick = () => $('#code').close();
$('#code').onclick = event => { if (event.target === $('#code')) $('#code').close(); };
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
