// Names for the loaded files, and moving through them one at a time.

// A name for the legend, without the extension and unlike any already taken:
// a second history.data becomes "history (2)".
export function defaultLabel(fileName, taken) {
	return distinct(stem(fileName), taken);
}

export const stem = fileName => fileName.replace(/(?<=.)\.[^.]*$/, '');

export function distinct(name, taken) {
	let label = name;
	for (let n = 2; taken.includes(label); n++) label = `${name} (${n})`;
	return label;
}

// Single values in a file, as written there: what its header holds and, for a
// history, its first row (which wins). `lines` are the top of the file.
export function valuesIn(type, lines) {
	const row = i => (lines[i] ?? '').match(/"[^"]*"|\S+/g) ?? [];
	const found = {};
	const add = (names, values) => {
		if (names.length === values.length) names.forEach((name, i) => (found[name] = values[i].replace(/^"|"$/g, '').trim()));
	};
	if (type === 'gyre') add(row(2), row(3)); // GYRE's header sits a line lower
	else add(row(1), row(2));
	if (type === 'history') add(row(5), row(6));
	return found;
}

// A number as Fortran may write it (1.5D+001), or NaN
const number = text => (/^[-+]?(\d+\.?\d*|\.\d+)([deDE][-+]?\d+)?$/.test(text ?? '') ? Number(text.replace(/d/i, 'e')) : NaN);

// Something from inside the file to tell it from others of the same name
export function clue(type, values) {
	const [mass, model] = [number(values.star_mass), number(values.model_number)];
	if (type === 'history' && !Number.isNaN(mass)) return `starts at ${Number(mass.toPrecision(4))} M☉`;
	return type === 'profile' && !Number.isNaN(model) ? `model ${model}` : '';
}

// Like Python's .4g, but with exponents as short as they can be: 4.568e9.
// Exponents begin at 10^`large`.
function general(value, digits, large = digits) {
	if (!value) return '0';
	const [mantissa, exponent] = value.toExponential(digits - 1).split('e').map(Number);
	return exponent < -4 || exponent >= large ? `${mantissa}e${exponent}` : String(Number(value.toPrecision(digits)));
}

function formatted(value, spec) {
	const [, digits, kind = 'g'] = spec.match(/^(?:\.(\d{1,2}))?([defg])?$/);
	if (kind === 'd') return String(Math.round(value));
	const places = Number(digits ?? 6);
	if (kind === 'f') return value.toFixed(places);
	if (kind === 'e') return value.toExponential(places).replace('+', '');
	return general(value, Math.max(1, places));
}

// Fill in a pattern such as "Model {model_number}" or "{star_age/1e9:.2f} Gyr".
// Returns {text}, or {missing: name} or {problem: message} if it cannot.
export function fillName(pattern, values) {
	let missing, problem;
	const text = pattern.replace(/\{([^{}]*)\}/g, (whole, inside) => {
		const parts = inside.match(/^\s*([^\s*/:]+)\s*(?:([*/])\s*([^\s:]+)\s*)?(?::\s*((?:\.\d{1,2})?[defg]?)\s*)?$/);
		const factor = parts?.[2] ? number(parts[3]) : 1;
		if (!parts || !factor) {
			problem ??= `${whole} is not understood.`;
			return '';
		}
		const [, name, operator, , spec] = parts;
		const raw = Object.hasOwn(values, name) ? values[name] : undefined;
		if (raw === undefined) { missing ??= name; return ''; }
		if (!operator && !spec && /^[-+]?\d+$/.test(raw)) return raw; // whole numbers stay whole
		const value = number(raw);
		if (Number.isNaN(value)) {
			if (operator || spec) problem ??= `${name} is not a number.`;
			return raw;
		}
		const scaled = operator === '/' ? value / factor : value * factor;
		return spec ? formatted(scaled, spec) : general(scaled, 4, 6);
	}).trim();
	if (/[{}]/.test(pattern.replace(/\{[^{}]*\}/g, ''))) problem ??= 'A { or } has no partner.';
	if (problem) return { problem };
	if (missing) return { missing };
	return text ? { text } : { problem: 'The name is empty.' };
}

// Patterns to start from, as [what to call it, pattern]
export const NAME_PATTERNS = {
	profile: [['Model number', 'Model {model_number}'], ['Age', '{star_age/1e6:.4g} Myr'], ['Mass', '{star_mass:.3g} Msun'], ['File name', '{file}']],
	history: [['Starting mass', '{star_mass:.3g} Msun'], ['File name', '{file}']],
	gyre: [['File name', '{file}']],
};

// The file to show alone after moving by `step` (1 or -1), or undefined at the
// end. Only files of the type on screen count. With several plotted, the first
// (or last) of them comes first.
export function neighbor(files, step) {
	const used = files.filter(f => f.use);
	const same = files.filter(f => f.type === (used[0] ?? files[0])?.type);
	if (used.length !== 1) return (used.length ? used : same).at(step > 0 ? 0 : -1);
	return same[same.indexOf(used[0]) + step];
}
