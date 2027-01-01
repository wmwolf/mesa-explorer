// Syntax highlighting for the Python scripts mesa_script.py writes.

const KEYWORDS = new Set(('and as assert async await break class continue def del elif else except finally for from global '
	+ 'if import in is lambda nonlocal not or pass raise return try while with yield').split(' '));
const CONSTANTS = new Set(['True', 'False', 'None']);

// In order: comments, strings (triple-quoted first), numbers, names. Anything else is left plain.
const TOKEN = new RegExp([
	String.raw`(?<comment>#.*)`,
	String.raw`(?<string>\b[rbfu]{1,2}(?=["'])(?:"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')`,
	String.raw`(?<number>\b\d[\d_]*(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)`,
	String.raw`(?<name>[\p{L}_][\p{L}\p{N}_]*)`,
].join('|'), 'giu');

// Split source into [kind, text] pairs that join back into it exactly.
// Kinds: comment, string, number, keyword, constant, definition, call, or '' for plain text.
export function tokens(source) {
	const out = [];
	const add = (kind, text) => {
		if (!text) return;
		if (!kind && out.at(-1)?.[0] === '') out.at(-1)[1] += text;
		else out.push([kind, text]);
	};
	let end = 0;
	let last = ''; // the previous name, to spot what def and class introduce
	for (const match of source.matchAll(TOKEN)) {
		const [text] = match;
		add('', source.slice(end, match.index));
		end = match.index + text.length;
		let kind = Object.keys(match.groups).find(key => match.groups[key] !== undefined);
		if (kind === 'name') {
			kind = KEYWORDS.has(text) ? 'keyword'
				: CONSTANTS.has(text) ? 'constant'
				: last === 'def' || last === 'class' ? 'definition'
				: source[end] === '(' ? 'call' : '';
			last = text;
		}
		add(kind, text);
	}
	add('', source.slice(end));
	return out;
}

// The same, as nodes for a <pre>
export function highlighted(source) {
	return tokens(source).map(([kind, text]) => {
		if (!kind) return text;
		const span = document.createElement('span');
		span.className = `py-${kind}`;
		span.textContent = text;
		return span;
	});
}
