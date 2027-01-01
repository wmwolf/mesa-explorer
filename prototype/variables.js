// Variables: quantities built from columns, such as `xm = mass[0] - mass`.
//
// Python (mesa_script.py) is the authority on expressions: it checks them and
// writes them into the script. This module only does what the page needs
// before Python answers: which names an expression uses, so a variable can be
// shown as available only when every selected file has its columns.

// Must match CONSTANTS in mesa_script.py
export const CONSTANTS = new Set(['pi', 'e', 'G', 'c', 'Msun', 'Rsun', 'Lsun', 'au', 'yr']);

// Names as they appear in an expression: {value, start, quoted, call}
function tokens(expression) {
	const found = [];
	const pattern = /`([^`]*)`|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|([A-Za-z_]\w*)/g;
	for (const match of expression.matchAll(pattern)) {
		if (match[1] !== undefined) {
			found.push({ value: match[1], start: match.index, quoted: true, call: false });
		} else if (match[2] !== undefined) {
			const after = expression.slice(match.index + match[0].length);
			found.push({ value: match[2], start: match.index, quoted: false, call: /^\s*\(/.test(after) });
		}
	}
	return found;
}

// Column, variable and constant names an expression uses (not functions)
export function namesIn(expression) {
	return tokens(expression ?? '').filter(t => !t.call);
}

// Rewrite references to a renamed variable, leaving functions and quoted columns alone
export function renameIn(expression, from, to) {
	let result = expression;
	for (const t of tokens(expression).reverse()) {
		if (!t.quoted && !t.call && t.value === from) {
			result = result.slice(0, t.start) + to + result.slice(t.start + from.length);
		}
	}
	return result;
}

// For each usable variable, whether the selected files can supply it:
//   {ok: true} or {ok: false, missing: [column, ...]}
// `columns` holds the columns every selected file has. Only variables with an
// applied (checked) expression take part.
export function availability(variables, columns) {
	const byName = new Map(variables.filter(v => v.applied).map(v => [v.name, v]));
	const result = new Map();
	const visiting = new Set();
	function visit(name) {
		if (result.has(name)) return result.get(name);
		if (visiting.has(name)) return { ok: false, missing: [] }; // a loop; Python reports it
		visiting.add(name);
		const missing = new Set();
		// Same order as mesa_script.py: quoted columns, variables, constants, columns
		for (const t of namesIn(byName.get(name).applied)) {
			if (!t.quoted && byName.has(t.value)) {
				const used = visit(t.value);
				if (!used.ok) (used.missing.length ? used.missing : [t.value]).forEach(m => missing.add(m));
			} else if ((t.quoted || !CONSTANTS.has(t.value)) && !columns.has(t.value)) {
				missing.add(t.value);
			}
		}
		visiting.delete(name);
		const state = missing.size ? { ok: false, missing: [...missing] } : { ok: true };
		result.set(name, state);
		return state;
	}
	byName.forEach((_, name) => visit(name));
	return result;
}
