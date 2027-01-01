import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NAME_PATTERNS, clue, defaultLabel, fillName, neighbor, valuesIn } from '../files.js';

test('names drop the extension and never repeat', () => {
	assert.equal(defaultLabel('history.data', []), 'history');
	assert.equal(defaultLabel('history.data', ['history']), 'history (2)');
	assert.equal(defaultLabel('history.data', ['history', 'history (2)']), 'history (3)');
	assert.equal(defaultLabel('1.5Msun.history.data', []), '1.5Msun.history');
	assert.equal(defaultLabel('summary', []), 'summary');
	assert.equal(defaultLabel('.data', []), '.data');
});

test('clues come from inside the file', () => {
	const history = ['1 2', 'version_number date', '"26.4.1" "20270101"', '', '1 2', 'model_number star_mass', '1 1.5000000000000000D+001'];
	const from = (type, lines) => clue(type, valuesIn(type, lines));
	assert.equal(from('history', history), 'starts at 15 M☉');
	assert.equal(from('history', [...history.slice(0, 5), 'model_number log_L', '1 2']), '');
	assert.equal(from('profile', ['1 2', 'model_number num_zones', '1200 900', '', '1', 'zone', '1']), 'model 1200');
	assert.equal(from('profile', []), '');
	assert.equal(from('gyre', history), '');
});

test('values come from the header, and a history\'s first row', () => {
	const lines = ['1 2', 'date model_number', '"Jan 1" 7', '', '1', 'model_number star_mass', '1 2.5'];
	assert.deepEqual(valuesIn('profile', lines), { date: 'Jan 1', model_number: '7' });
	assert.deepEqual(valuesIn('history', lines), { date: 'Jan 1', model_number: '1', star_mass: '2.5' });
	assert.deepEqual(valuesIn('gyre', ['', '1', 'freq_units M_star', 'UHZ 2E+033', '', '', '']), { freq_units: 'UHZ', M_star: '2E+033' });
});

test('patterns fill in names', () => {
	const values = { model_number: '1234567', star_age: '4.5678D+009', star_mass: '1.0000000000000000E+000', date: '20270101', compiler: 'gfortran', file: 'profile8' };
	const text = pattern => fillName(pattern, values).text;
	assert.equal(text('Model {model_number}'), 'Model 1234567');
	assert.equal(text('{star_age}'), '4.568e9');
	assert.equal(text('{star_age / 1e9:.2f} Gyr'), '4.57 Gyr');
	assert.equal(text('{star_age*2:.1e}'), '9.1e9');
	assert.equal(text('{star_age:.3g}, {star_mass:.3g}'), '4.57e9, 1');
	assert.equal(text('{file} {compiler} {star_mass:d}'), 'profile8 gfortran 1');
	assert.equal(text('{star_age/1e6:.4g} Myr'), '4568 Myr');
	assert.deepEqual(fillName('{nope} {star_mass}', values), { missing: 'nope' });
	assert.deepEqual(fillName('{toString}', values), { missing: 'toString' });
	for (const bad of ['{star_mass', 'a}', '{}', '{star_age/0}', '{star_age:5x}', '{compiler:.2f}', '', '  ']) {
		assert.ok(fillName(bad, values).problem, bad);
	}
	for (const [, pattern] of NAME_PATTERNS.profile) assert.ok(text(pattern), pattern);
});

test('moving shows one file of the same type at a time', () => {
	const make = (...list) => list.map(([name, type, use]) => ({ name, type, use: Boolean(use) }));
	const at = (files, step) => neighbor(files, step)?.name;
	const mixed = make(['a', 'profile', 1], ['h', 'history'], ['b', 'profile']);
	assert.equal(at(mixed, 1), 'b');
	assert.equal(at(mixed, -1), undefined);
	const several = make(['a', 'profile'], ['b', 'profile', 1], ['c', 'profile', 1], ['d', 'profile']);
	assert.equal(at(several, 1), 'b');
	assert.equal(at(several, -1), 'c');
	assert.equal(at(make(['h', 'history'], ['a', 'profile'], ['k', 'history']), -1), 'k'); // none plotted
	assert.equal(at([], 1), undefined);
});
