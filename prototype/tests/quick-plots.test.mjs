// Run with: node --test prototype/tests/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KIPP_NEEDS, isShown, quickPlots, unlogAxes } from '../quick-plots.js';

const unlogged = new Map([['log_Teff', 'Teff'], ['log_L', 'L'], ['log_LH', 'LH'], ['log_R', 'R']]);
const HR = [['log_Teff'], ['log_L'], []];

test('one wide axis un-logs them all', () => {
	assert.deepEqual(unlogAxes(HR, unlogged, { log_Teff: [3.5, 3.8], log_L: [0, 3.4] }), [['Teff'], ['L'], []]);
	assert.deepEqual(unlogAxes(HR, unlogged, { log_Teff: [3.5, 5], log_L: [3, 3.4] }), [['Teff'], ['L'], []]);
	assert.deepEqual(unlogAxes(HR, unlogged, { log_Teff: [3.7, 3.8], log_L: [0, 1] }), [['Teff'], ['L'], []]);
});

test('without a full decade, all stay as they are', () => {
	assert.deepEqual(unlogAxes(HR, unlogged, { log_Teff: [3.7, 3.8], log_L: [0, 0.9] }), HR);
});

test('a column that cannot be un-logged keeps the rest logged', () => {
	assert.deepEqual(unlogAxes(HR, unlogged, { log_Teff: [3.5, 5], log_L: [-99, 3] }), HR);
	assert.deepEqual(unlogAxes(HR, unlogged, { log_L: [0, 3] }), HR);
	const axes = [['log_L'], ['log_mine'], []]; // such as a variable
	assert.deepEqual(unlogAxes(axes, unlogged, { log_L: [0, 3] }), axes);
});

test('linear columns are left alone', () => {
	assert.deepEqual(unlogAxes([['star_age'], ['log_R'], ['star_mass']], unlogged, { log_R: [0, 2] }), [['star_age'], ['R'], ['star_mass']]);
	assert.deepEqual(unlogAxes([['star_age'], ['star_mass'], []], unlogged, {}), [['star_age'], ['star_mass'], []]);
});

test('columns sharing an axis are measured together', () => {
	assert.deepEqual(unlogAxes([['model_number'], ['log_L', 'log_LH'], []], unlogged, { log_L: [0, 0.5], log_LH: [0.9, 1.2] }), [['model_number'], ['L', 'LH'], []]);
});

test('a Kippenhahn diagram needs its regions to be in the file itself', () => {
	const others = KIPP_NEEDS.slice(1);
	const kipp = (columns, inFiles) => quickPlots('history', new Set(columns), new Set(inFiles)).find(plot => plot.kipp);
	assert.equal(kipp([...others, 'mix_type_1'], [...others, 'mix_type_1']).missing, undefined);
	assert.equal(kipp([...others, 'burn_type_1'], [...others, 'burn_type_1']).missing, undefined);
	assert.deepEqual(kipp([...others, 'mix_type_1'], others).missing, [['mix_type_1', 'burn_type_1']]); // a variable is no help
});

test('the quick plot on screen is recognized, un-logged or not', () => {
	const plain = name => (name === 'L' ? 'log_L' : name === 'Teff' ? 'log_Teff' : name);
	const hr = { x: 'log_Teff', left: ['log_L'], right: [] };
	assert.ok(isShown(hr, { x: 'Teff', left: ['L'], right: [] }, false, plain));
	assert.ok(!isShown(hr, { x: 'Teff', left: ['L', 'star_mass'], right: [] }, false, plain));
	assert.ok(!isShown({ ...hr, missing: [['log_L']] }, { x: 'Teff', left: ['L'], right: [] }, false, plain));
	// core masses become a Kippenhahn diagram once regions are shown
	const masses = { x: 'model_number', left: ['star_mass'], right: [] };
	assert.ok(isShown({ ...masses, kipp: true }, masses, true) && !isShown({ ...masses, kipp: true }, masses, false));
	assert.ok(!isShown(masses, masses, true));
});

test('composition shows trace elements', () => {
	const plot = quickPlots('profile', new Set(['mass', 'h1', 'c12'])).find(({ name }) => name === 'Composition');
	assert.deepEqual([plot.left, plot.log, plot.min, plot.max], [['h1', 'c12'], ['left'], { left: 7e-6 }, { left: 1.5 }]);
});

test('an echelle diagram needs frequencies and degrees in the GYRE file', () => {
	const echelle = names => quickPlots('gyre', new Set(names))[0];
	const ready = echelle(['Re(freq)', 'Im(freq)', 'l']);
	assert.equal(ready.missing, undefined);
	assert.deepEqual([ready.x, ready.left], ['Re(freq)', ['Re(freq)']]);
	assert.ok(isShown(ready, { x: 'Re(freq)', left: ['Re(freq)'], right: [] }, false));
	assert.deepEqual(echelle(['Re(freq)']).missing, [['l']]);
	assert.deepEqual(echelle(['l']).missing, [['Re(freq)', 'freq_re', 'freq']]);
});
