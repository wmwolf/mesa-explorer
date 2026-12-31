// Names and descriptions of MESA columns, and a searchable column picker.

const tables = { history: new Map(), profile: new Map(), gyre: new Map() };

export async function loadDescriptions() {
	const names = { history: 'history_columns', profile: 'profile_columns', gyre: 'gyre_summary_columns' };
	await Promise.all(Object.entries(names).map(async ([type, file]) => {
		const response = await fetch(new URL(`../data/${file}.csv`, import.meta.url));
		if (!response.ok) return; // descriptions are a nicety; names still work
		for (const line of (await response.text()).trim().split(/\r?\n/).slice(1)) {
			const [name, , , description] = line.split(',');
			tables[type].set(name, plain(description));
		}
	}));
}

const raised = text => [...text].map(c => '⁰¹²³⁴⁵⁶⁷⁸⁹'[c] ?? c).join('');

function plain(markup) {
	return markup.replace(/\^\{([^}]*)\}/g, (_, t) => raised(t)).replace(/_\{([^}]*)\}/g, ' $1');
}

export function description(name, type) {
	for (const table of [tables[type], ...Object.values(tables)]) {
		if (table?.has(name)) return table.get(name);
	}
	const isotope = name.match(/^([a-z]{1,2})(\d+)$/);
	return isotope ? raised(isotope[2]) + isotope[1][0].toUpperCase() + isotope[1].slice(1) : '';
}

const ELEMENTS = {
	h: 'hydrogen', he: 'helium', c: 'carbon', n: 'nitrogen', o: 'oxygen', ne: 'neon', na: 'sodium',
	mg: 'magnesium', al: 'aluminum', si: 'silicon', s: 'sulfur', ar: 'argon', ca: 'calcium', ti: 'titanium',
	cr: 'chromium', fe: 'iron', ni: 'nickel',
};

// What a column can be found by: "Central ⁴He" also answers to "4he", "he4" and "helium"
function keywords(name, about) {
	const flat = about.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, digit => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(digit)).toLowerCase();
	const isotopes = [...flat.matchAll(/(\d+)([a-z]{1,2})\b/g)].map(([, mass, el]) => `${el}${mass} ${ELEMENTS[el] ?? ''}`);
	return `${flat} ${about.toLowerCase()} ${isotopes.join(' ')}`;
}

// Every word typed must match the name or description. Best matches first.
function search(options, text) {
	const words = text.toLowerCase().split(/\s+/).filter(Boolean);
	const score = ({ name, about }) => {
		const [n, a] = [name.toLowerCase(), keywords(name, about)];
		if (!words.every(w => n.includes(w) || a.includes(w))) return -1;
		if (!words.length) return 0;
		return n === words[0] ? 4 : n.startsWith(words[0]) ? 3 : a.startsWith(words[0]) ? 2 : n.includes(words[0]) ? 1 : 0;
	};
	return options.map(o => ({ ...o, score: score(o) })).filter(o => o.score >= 0).sort((a, b) => b.score - a.score);
}

let nextPicker = 1;

// A text box that suggests columns. `options()` lists {name, about}; `pick(name)`
// is called when the user settles on one.
export function columnPicker({ value, label, options, pick }) {
	const root = document.createElement('div');
	root.className = 'picker';
	const input = document.createElement('input');
	const list = document.createElement('ul');
	const id = `picker-${nextPicker++}`;
	Object.assign(input, { value, className: 'form-control form-control-sm', placeholder: 'Search columns', spellcheck: false });
	Object.assign(list, { id, hidden: true });
	list.setAttribute('role', 'listbox');
	for (const [key, text] of [['role', 'combobox'], ['aria-label', label], ['aria-controls', id], ['aria-expanded', 'false'], ['aria-autocomplete', 'list']]) {
		input.setAttribute(key, text);
	}
	let matches = [];
	let active = -1;

	function open(text) {
		const all = options();
		matches = search(all, text).slice(0, 300);
		active = text ? 0 : matches.findIndex(m => m.name === value);
		list.replaceChildren(...matches.map(({ name, about }, i) => {
			const item = document.createElement('li');
			item.id = `${id}-${i}`;
			item.setAttribute('role', 'option');
			const code = document.createElement('span');
			const detail = document.createElement('small');
			code.textContent = name;
			detail.textContent = about;
			item.append(code, detail);
			item.onpointerdown = event => event.preventDefault(); // keep focus in the box
			item.onclick = () => choose(i);
			return item;
		}));
		if (!matches.length) {
			const none = document.createElement('li');
			none.className = 'none';
			none.textContent = all.length ? 'No matching column' : 'No file selected';
			list.append(none);
		}
		list.hidden = false;
		input.setAttribute('aria-expanded', 'true');
		highlight();
	}
	function highlight() {
		[...list.children].forEach((item, i) => item.setAttribute('aria-selected', String(i === active)));
		if (matches[active]) {
			input.setAttribute('aria-activedescendant', `${id}-${active}`);
			list.children[active].scrollIntoView({ block: 'nearest' });
		} else {
			input.removeAttribute('aria-activedescendant');
		}
	}
	function close() {
		list.hidden = true;
		input.setAttribute('aria-expanded', 'false');
		input.value = value;
		mark();
	}
	function choose(i) {
		if (!matches[i]) return;
		const changed = matches[i].name !== value;
		value = matches[i].name;
		close();
		if (changed) pick(value);
	}
	function mark() {
		input.classList.toggle('is-invalid', value !== '' && !options().some(o => o.name === value));
	}

	input.onfocus = () => { input.select(); open(''); };
	input.onclick = () => { if (list.hidden) open(''); };
	input.oninput = () => open(input.value);
	input.onblur = close;
	input.onkeydown = event => {
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (list.hidden) return open('');
			const step = event.key === 'ArrowDown' ? 1 : -1;
			active = Math.min(matches.length - 1, Math.max(0, active + step));
			highlight();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			if (!list.hidden) choose(active);
		} else if (event.key === 'Escape' && !list.hidden) {
			event.stopPropagation();
			close();
		}
	};
	mark();
	root.append(input, list);
	return root;
}
