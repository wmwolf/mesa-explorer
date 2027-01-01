// Tests for js/expression-engine.js. Run with: node tests/expression-engine.test.js
const assert = require('assert');
const ee = require('../js/expression-engine.js');

const columns = {
	x: Float64Array.from([0, 1, 3, 6, 10]),
	y: Float64Array.from([1, 2, 3, 4, 5]),
	log_L: Float64Array.from([0, 1, 2, 3, 4]),
	'Re(freq)': Float64Array.from([5, 4, 3, 2, 1]),
};
const run = (src) => ee.evaluate(ee.parse(src), (name) => columns[name], 5);
const close = (actual, expected, tol = 1e-12) => {
	assert.strictEqual(actual.length, expected.length);
	expected.forEach((v, i) => assert.ok(Math.abs(actual[i] - v) <= tol, `index ${i}: ${actual[i]} != ${v}`));
};
const throwsMessage = (src, pattern) => assert.throws(() => run(src), (e) => e instanceof ee.ExpressionError && pattern.test(e.message));

let passed = 0;
const test = (name, fn) => { fn(); passed++; };

test('arithmetic and precedence', () => {
	close(run('1 + 2 * 3'), [7, 7, 7, 7, 7]);
	close(run('-2**2'), Array(5).fill(-4));
	close(run('2**3**2'), Array(5).fill(512));
	close(run('2^3'), Array(5).fill(8));
	close(run('(y - 1) / 2'), [0, 0.5, 1, 1.5, 2]);
	close(run('-7 % 3'), Array(5).fill(2));
	close(run('1.5e2 + .5'), Array(5).fill(150.5));
});
test('columns and constants', () => {
	close(run('10**log_L'), [1, 10, 100, 1000, 10000]);
	close(run('`Re(freq)` * 2'), [10, 8, 6, 4, 2]);
	close(run('pi'), Array(5).fill(Math.PI));
});
test('indexing', () => {
	close(run('y - y[0]'), [0, 1, 2, 3, 4]);
	close(run('y[-1]'), Array(5).fill(5));
	close(run('y[len(y) - 2]'), Array(5).fill(4));
	throwsMessage('y[5]', /out of range/);
	throwsMessage('y[1.5]', /integer/);
	throwsMessage('3[0]', /Cannot index/);
});
test('reductions and max/min overloading', () => {
	close(run('y - max(y)'), [-4, -3, -2, -1, 0]);
	close(run('min(x)'), Array(5).fill(0));
	close(run('max(y, 3)'), [3, 3, 3, 4, 5]);
	close(run('minimum(y, 2)'), [1, 2, 2, 2, 2]);
	close(run('mean(y)'), Array(5).fill(3));
	close(run('sum(y)'), Array(5).fill(15));
	close(run('median(x)'), Array(5).fill(3));
	close(run('std(y)'), Array(5).fill(Math.sqrt(2)));
});
test('gradient matches numpy', () => {
	// np.gradient([1,2,3,4,5], [0,1,3,6,10]) -> exact for y = x**2 interior check below
	const yq = Float64Array.from(columns.x, (v) => v * v);
	const g = ee.gradient(yq, columns.x);
	// interior points are exact for quadratics on uneven grids: dy/dx = 2x
	close(g.slice(1, 4), [2, 6, 12]);
	// endpoints are first-order one-sided
	close([g[0], g[4]], [1, 16]);
	// unit spacing when x is omitted
	close(run('gradient(y)'), [1, 1, 1, 1, 1]);
});
test('integrals and cumsum', () => {
	close(run('cumsum(y)'), [1, 3, 6, 10, 15]);
	close(run('cumtrapz(y, x)'), [0, 1.5, 6.5, 17, 35]);
	close(run('trapz(y, x)'), Array(5).fill(35));
	close(run('cumtrapz(2 * x, x)[-1]'), Array(5).fill(100)); // trapezoid is exact for linear
});
test('errors', () => {
	throwsMessage('', /empty/);
	throwsMessage('y +', /Unexpected end/);
	throwsMessage('(y', /Expected '\)'/);
	throwsMessage('foo(y)', /Unknown function 'foo'/);
	throwsMessage('sqrt(y, x)', /takes 1 argument/);
	throwsMessage('nope + 1', /Unknown name 'nope'/);
	throwsMessage('y $ 2', /Unexpected character/);
});
test('referenced names', () => {
	assert.deepStrictEqual(ee.referenced_names(ee.parse('gradient(log_L, x) + pi * y[0]')).sort(), ['log_L', 'pi', 'x', 'y']);
});

console.log(`${passed} test groups passed`);
