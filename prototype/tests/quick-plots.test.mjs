// Run with: node --test prototype/tests/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unlogAxes } from '../quick-plots.js';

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
