// Run with: node --test prototype/tests/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availability, namesIn, renameIn } from '../variables.js';

const names = expression => namesIn(expression).map(t => (t.quoted ? `\`${t.value}\`` : t.value));

test('names skip functions and numbers', () => {
	assert.deepEqual(names('gradient(L, star_age) * 1e5 + max(x)'), ['L', 'star_age', 'x']);
	assert.deepEqual(names('`Re(freq)` / 2.5e-3 + mass[0]'), ['`Re(freq)`', 'mass']);
	assert.deepEqual(names('sqrt (y)'), ['y']);
});

test('renames touch only references', () => {
	assert.equal(renameIn('L - max(L) + L_He + `L`', 'L', 'Lum'), 'Lum - max(Lum) + L_He + `L`');
	assert.equal(renameIn('max(max)', 'max', 'top'), 'max(top)');
});

test('availability follows ingredients through other variables', () => {
	const variables = [
		{ name: 'L', applied: '10**log_L' },
		{ name: 'T', applied: '10**log_Teff' },
		{ name: 'R', applied: 'sqrt(L * Lsun / (4 * pi * T**4))' },
		{ name: 'draft', applied: null },
		{ name: 'odd', applied: '`Re(freq)` * c' },
	];
	const state = availability(variables, new Set(['log_L', 'star_age']));
	assert.deepEqual(state.get('L'), { ok: true });
	assert.deepEqual(state.get('T'), { ok: false, missing: ['log_Teff'] });
	assert.deepEqual(state.get('R'), { ok: false, missing: ['log_Teff'] });
	assert.equal(state.has('draft'), false);
	assert.deepEqual(state.get('odd'), { ok: false, missing: ['Re(freq)'] });
	assert.deepEqual(availability(variables, new Set(['Re(freq)'])).get('odd'), { ok: true });
});

test('loops do not hang', () => {
	const state = availability([{ name: 'a', applied: 'b' }, { name: 'b', applied: 'a' }], new Set());
	assert.equal(state.get('a').ok, false);
});
