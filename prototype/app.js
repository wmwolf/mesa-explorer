// The page only edits a plot description ("spec"). worker.js turns that into a
// Python script, runs it, and sends back the script and the picture.

const $ = selector => document.querySelector(selector);

const files = []; // {name, original, type, columns, label, use}
const axes = {
	x: { title: 'x-axis', columns: [''] },
	left: { title: 'Left y-axis', columns: [''], many: true },
	right: { title: 'Right y-axis', columns: [], many: true },
};
// First plot to show for each file type, if the columns exist
const DEFAULTS = {
	history: [['log_Teff', 'log_L', true], ['star_age', 'log_L'], ['model_number', 'log_L']],
	profile: [['mass', 'logT'], ['mass', 'logRho'], ['zone', 'logT']],
};

const worker = new Worker('worker.js', { type: 'module' });
let ready = false;
let script = '';
let columns = new Set(); // columns that every selected file has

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
	$('#file-error').textContent = problems.join(' ');
	filesChanged();
}

function removeFile(file) {
	files.splice(files.indexOf(file), 1);
	worker.postMessage({ type: 'remove', name: file.name });
	filesChanged();
}

function filesChanged() {
	const used = files.filter(f => f.use);
	columns = new Set(used[0]?.columns.filter(c => used.every(f => f.columns.includes(c))));
	$('#columns').replaceChildren(...[...columns].map(c => new Option(c, c)));

	// Start from a sensible plot if nothing currently chosen applies
	if (used.length && !columns.has(axes.x.columns[0]) && !axes.left.columns.some(c => columns.has(c))) {
		const [x, y, flip] = DEFAULTS[used[0].type]?.find(([a, b]) => columns.has(a) && columns.has(b))
			?? [...columns];
		axes.x = { title: axes.x.title, columns: [x], flip: flip === true };
		axes.left = { title: axes.left.title, many: true, columns: [y ?? ''] };
		axes.right = { title: axes.right.title, many: true, columns: [] };
	}
	drawFiles();
	drawAxes();
	update();
}

function drawFiles() {
	$('#file-list').replaceChildren(...files.map(file => {
		const row = element('div', 'input-group input-group-sm mb-1');
		const box = element('div', 'input-group-text');
		const use = element('input', 'form-check-input mt-0', {
			type: 'checkbox', checked: file.use, ariaLabel: `Plot ${file.name}`,
		});
		use.onchange = () => { file.use = use.checked; filesChanged(); };
		box.append(use);
		const label = element('input', 'form-control', {
			value: file.label, title: `${file.name} (${file.type})`, ariaLabel: `Legend label for ${file.name}`,
		});
		label.oninput = () => { file.label = label.value; update(); };
		const remove = element('button', 'btn btn-outline-secondary', {
			type: 'button', textContent: '×', ariaLabel: `Remove ${file.name}`,
		});
		remove.onclick = () => removeFile(file);
		row.append(box, label, remove);
		return row;
	}));
}

// ------------------------------------------------------------------- axes

function element(tag, className, properties = {}) {
	return Object.assign(document.createElement(tag), { className }, properties);
}

function columnPicker(axis, index) {
	const row = element('div', 'input-group input-group-sm mb-1');
	const input = element('input', 'form-control font-monospace', {
		value: axis.columns[index], placeholder: 'column name', ariaLabel: `${axis.title} column`,
	});
	input.setAttribute('list', 'columns');
	const mark = () => input.classList.toggle('is-invalid', input.value !== '' && !columns.has(input.value));
	mark();
	// Browsers filter the list by the current text, so clear it while choosing
	input.onfocus = () => { input.placeholder = input.value || 'column name'; input.value = ''; };
	input.oninput = () => { if (columns.has(input.value)) choose(); };
	input.onchange = () => { if (input.value) choose(); };
	input.onblur = () => { input.value = axis.columns[index]; mark(); };
	function choose() {
		if (axis.columns[index] === input.value) return;
		axis.columns[index] = input.value;
		mark();
		if (!axis.many) {
			// limits and direction belonged to the old column
			Object.assign(axis, { label: '', min: null, max: null, log: false, flip: false });
			drawAxes('x');
		}
		update();
	}
	row.append(input);
	if (axis.many && (axis !== axes.left || axis.columns.length > 1)) {
		const remove = element('button', 'btn btn-outline-secondary', {
			type: 'button', textContent: '×', ariaLabel: `Remove ${axis.columns[index] || 'column'}`,
		});
		remove.onclick = () => { axis.columns.splice(index, 1); drawAxes(); update(); };
		row.append(remove);
	}
	return row;
}

function drawAxes(only) {
	for (const [key, axis] of Object.entries(axes)) {
		if (only && key !== only) continue;
		const set = element('fieldset', '', { id: `axis-${key}` });
		set.append(element('legend', '', { textContent: axis.title }));
		axis.columns.forEach((_, i) => set.append(columnPicker(axis, i)));
		if (axis.many) {
			const add = element('button', 'btn btn-sm btn-link px-0', { type: 'button', textContent: '+ Add column' });
			add.onclick = () => {
				axis.columns.push('');
				drawAxes();
				[...document.querySelectorAll(`#axis-${key} [list]`)].at(-1).focus();
			};
			set.append(add);
		}
		if (axis.columns.length) set.append(...axisOptions(key, axis));
		const old = $(`#axis-${key}`);
		old ? old.replaceWith(set) : $('#axes').append(set);
	}
}

function axisOptions(key, axis) {
	const label = element('input', 'form-control form-control-sm mb-1', {
		value: axis.label ?? '', placeholder: axis.auto || 'Axis label', ariaLabel: `${axis.title} label`,
	});
	label.dataset.auto = key;
	label.oninput = () => { axis.label = label.value; update(); };

	const row = element('div', 'd-flex align-items-center gap-2');
	for (const [name, text] of [['min', 'Min'], ['max', 'Max']]) {
		const input = element('input', 'form-control form-control-sm', {
			type: 'number', step: 'any', placeholder: text, value: axis[name] == null ? '' : compact(axis[name]), ariaLabel: `${axis.title} ${name}`,
		});
		input.dataset.limit = `${key}-${name}`;
		input.oninput = () => { axis[name] = input.value === '' ? null : input.valueAsNumber; update(); };
		row.append(input);
	}
	for (const [name, text] of [['log', 'Log'], ['flip', 'Flip']]) {
		const wrap = element('label', 'small text-nowrap');
		const box = element('input', 'form-check-input me-1', { type: 'checkbox', checked: Boolean(axis[name]) });
		box.onchange = () => { axis[name] = box.checked; update(); };
		wrap.append(box, text);
		row.append(wrap);
	}
	queueMicrotask(() => showAutoLimits(key));
	return [label, row];
}

// ------------------------------------------------------------ description

function describePlot() {
	const options = ({ label, min, max, log, flip }) => ({ label, min, max, log, flip });
	const valid = axis => axis.columns.filter(c => columns.has(c));
	return {
		files: files.filter(f => f.use).map(({ name, original, type, label }) => ({ name, original, type, label })),
		x: { column: valid(axes.x)[0] ?? '', ...options(axes.x) },
		left: { columns: valid(axes.left), ...options(axes.left) },
		right: { columns: valid(axes.right), ...options(axes.right) },
		figure: { width: size('width', 6.4), height: size('height', 4.8) },
		legend: { show: $('#legend').value !== '', loc: $('#legend').value || 'best' },
	};
}

function size(id, fallback) {
	const input = $(`#${id}`);
	const value = input.valueAsNumber;
	return value >= Number(input.min) && value <= Number(input.max) ? value : fallback;
}

// ---------------------------------------------------------- talk to Python

let nextId = 1;
const waiting = new Map();
function ask(message) {
	return new Promise(resolve => {
		waiting.set(nextId, resolve);
		worker.postMessage({ ...message, id: nextId++ });
	});
}

// Only one redraw runs at a time. Changes made meanwhile collapse into one more.
let timer, drawing = false, stale = false;
function update() {
	clearTimeout(timer);
	timer = setTimeout(redraw, 120);
}

async function redraw() {
	if (drawing) { stale = true; return; }
	const spec = describePlot();
	const hint = !spec.files.length ? 'Choose one or more MESA files to begin.'
		: !spec.x.column ? 'Choose a column for the x-axis.'
		: !spec.left.columns.length ? 'Choose a column for the left y-axis.'
		: null;
	if (hint) return show({ hint });

	drawing = true;
	$('#preview').classList.add('busy');
	if (!ready) $('#hint').textContent = 'Your plot will appear when Python has loaded.';
	const pixels = $('#preview').clientWidth * devicePixelRatio;
	const dpi = Math.min(250, Math.max(72, Math.round(pixels / spec.figure.width)));
	const result = await ask({ type: 'render', spec, dpi });
	drawing = false;
	if (stale) { stale = false; redraw(); }
	show(result);
}

let imageUrl;
function show({ hint, script: source, labels, image, view: newView, error }) {
	$('#preview').classList.remove('busy');
	script = source ?? '';
	$('#script code').textContent = script;
	$('#error').hidden = !error;
	$('#error').textContent = error ?? '';
	for (const [key, text] of Object.entries(labels ?? {})) {
		axes[key].auto = text;
		const input = $(`[data-auto=${key}]`);
		if (input) input.placeholder = text || 'Axis label';
	}
	view = newView;
	for (const key of Object.keys(axes)) showAutoLimits(key);
	$('#reset').disabled = !Object.values(axes).some(a => a.min != null || a.max != null);
	for (const button of document.querySelectorAll('[data-format]')) button.disabled = !image;
	$('#save-script').disabled = $('#copy-script').disabled = !script;

	if (image) {
		URL.revokeObjectURL(imageUrl);
		imageUrl = URL.createObjectURL(new Blob([image], { type: 'image/png' }));
		const picture = $('#preview img') ?? element('img', '', { alt: 'Preview of the figure', draggable: false });
		picture.src = imageUrl;
		$('#preview').style.aspectRatio = `${size('width', 6.4)} / ${size('height', 4.8)}`;
		if (!picture.isConnected) $('#preview').replaceChildren(picture);
	} else {
		$('#preview').replaceChildren(element('span', '', {
			id: 'hint', textContent: hint ?? 'The figure could not be drawn.',
		}));
	}
}

worker.onmessage = ({ data }) => {
	if (data.type === 'status') $('#status').textContent = data.text;
	else if (data.type === 'ready') { ready = true; $('#status').textContent = 'Ready'; }
	else if (data.type === 'fatal') failed(data.text);
	else if (waiting.has(data.id)) { waiting.get(data.id)(data); waiting.delete(data.id); }
	else if (data.error) $('#file-error').textContent = data.error;
};
worker.onerror = event => failed(event.message);
function failed(reason) {
	$('#status').textContent = `Python could not start. Check your connection and reload. ${reason ?? ''}`;
	$('#status').className = 'small text-danger';
}

// ------------------------------------------------------------------- zoom
// Like matplotlib's own zoom tool: dragging only draws a box, and the plot is
// redrawn once on release. The result lands in the Min and Max controls.

let view; // where the axes are in the picture, and their limits, from Python

// Round to about a thousandth of the axis, so scripts get tidy numbers
function tidy(value, { start, end, log }) {
	if (log) return Number(value.toPrecision(4));
	const digits = Math.ceil(3 - Math.log10(Math.abs(end - start)));
	return digits > 0 ? Number(value.toFixed(Math.min(digits, 100)))
		: Math.round(value / 10 ** -digits) * 10 ** -digits;
}

function valueAt(fraction, { start, end, log }) {
	return log ? start * (end / start) ** fraction : start + (end - start) * fraction;
}

// 10500000000 does not fit in the box, but 1.05e10 does
function compact(value) {
	return Math.abs(value) >= 1e6 ? value.toExponential().replace('+', '') : String(value);
}

// Show the limits matplotlib picked as hints in the empty Min and Max boxes
function showAutoLimits(key) {
	const range = view?.[key];
	for (const [name, pick, text] of [['min', Math.min, 'Min'], ['max', Math.max, 'Max']]) {
		const input = $(`[data-limit=${key}-${name}]`);
		if (input) input.placeholder = range ? compact(tidy(pick(range.start, range.end), range)) : text;
	}
}

$('#preview').onpointerdown = down => {
	if (!view || down.button !== 0 || down.target.tagName !== 'IMG') return;
	const preview = $('#preview');
	const frame = down.target.getBoundingClientRect();
	const [x0, y0, x1, y1] = view.box; // fractions of the picture, from bottom left
	const area = view;
	// position within the axes, 0 to 1 from bottom left
	const locate = event => [
		((event.clientX - frame.left) / frame.width - x0) / (x1 - x0),
		(1 - (event.clientY - frame.top) / frame.height - y0) / (y1 - y0),
	].map(v => Math.min(1, Math.max(0, v)));
	const from = locate(down);
	const band = element('div', '', { id: 'band' });
	preview.append(band);
	preview.setPointerCapture(down.pointerId);

	const span = event => locate(event).map((v, i) => [Math.min(v, from[i]), Math.max(v, from[i])]);
	const finish = () => {
		band.remove();
		preview.onpointermove = preview.onpointerup = preview.onpointercancel = null;
	};
	preview.onpointermove = event => {
		const [[left, right], [bottom, top]] = span(event);
		Object.assign(band.style, {
			left: `${100 * (x0 + left * (x1 - x0))}%`,
			width: `${100 * (right - left) * (x1 - x0)}%`,
			bottom: `${100 * (y0 + bottom * (y1 - y0))}%`,
			height: `${100 * (top - bottom) * (y1 - y0)}%`,
		});
	};
	preview.onpointercancel = finish;
	preview.onpointerup = event => {
		finish();
		const [across, up] = span(event);
		if (across[1] - across[0] < 0.02 || up[1] - up[0] < 0.02) return; // just a click
		for (const [key, range] of [['x', across], ['left', up], ['right', up]]) {
			if (!area[key]) continue;
			const ends = range.map(f => tidy(valueAt(f, area[key]), area[key])).sort((a, b) => a - b);
			if (ends[0] < ends[1]) [axes[key].min, axes[key].max] = ends;
		}
		drawAxes();
		update();
	};
};

$('#reset').onclick = () => {
	for (const axis of Object.values(axes)) axis.min = axis.max = null;
	drawAxes();
	update();
};

// -------------------------------------------------------------- downloads

function save(content, type, name) {
	const url = URL.createObjectURL(new Blob([content], { type }));
	element('a', '', { href: url, download: name }).click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

for (const button of document.querySelectorAll('[data-format]')) {
	button.onclick = async () => {
		const { format } = button.dataset;
		button.disabled = true;
		const { image, error } = await ask({ type: 'export', spec: describePlot(), format, dpi: 300 });
		button.disabled = false;
		if (image) save(image, format === 'pdf' ? 'application/pdf' : 'image/png', `figure.${format}`);
		else { $('#error').hidden = false; $('#error').textContent = error; }
	};
}
$('#save-script').onclick = () => save(script, 'text/x-python', 'figure.py');
$('#copy-script').onclick = async event => {
	const button = event.currentTarget;
	await navigator.clipboard.writeText(script);
	button.textContent = 'Copied';
	setTimeout(() => (button.textContent = 'Copy'), 1500);
};

// ----------------------------------------------------------------- set up

$('#files').onchange = async event => {
	const chosen = [...event.target.files];
	event.target.value = ''; // so the same file can be chosen again
	await addFiles(chosen);
};
$('#controls').onsubmit = event => event.preventDefault();
for (const id of ['width', 'height', 'legend']) $(`#${id}`).oninput = update;

document.ondragover = event => { event.preventDefault(); document.body.classList.add('dropping'); };
document.ondragleave = event => { if (!event.relatedTarget) document.body.classList.remove('dropping'); };
document.ondrop = event => {
	event.preventDefault();
	document.body.classList.remove('dropping');
	addFiles([...event.dataTransfer.files]);
};

drawAxes();
