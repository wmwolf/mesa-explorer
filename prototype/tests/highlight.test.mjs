// Run with: node --test prototype/tests/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { tokens } from '../highlight.js';

const kinds = source => tokens(source).filter(([kind]) => kind).map(([kind, text]) => `${kind}:${text}`);

test('nothing is lost or changed', () => {
	const source = readFileSync(new URL('../mesa_script.py', import.meta.url), 'utf8');
	assert.equal(tokens(source).map(([, text]) => text).join(''), source);
	assert.deepEqual(tokens(''), []);
});

test('each kind of token', () => {
	assert.deepEqual(kinds('def f(x):  # note "a"'), ['keyword:def', 'definition:f', 'comment:# note "a"']);
	assert.deepEqual(kinds('ax.plot(x, None, 1.5e-3, C0)'), ['call:plot', 'constant:None', 'number:1.5e-3']);
	assert.deepEqual(kinds('x2 = 10**log_T'), ['number:10']);
});

test('strings', () => {
	assert.deepEqual(kinds('"""two\n# lines""" + 1'), ['string:"""two\n# lines"""', 'number:1']);
	assert.deepEqual(kinds(String.raw`rf"${'$'}{r:g}\,R_\odot$"`), [String.raw`string:rf"${'$'}{r:g}\,R_\odot$"`]);
	assert.deepEqual(kinds(String.raw`'it\'s' if "#" else ""`), [String.raw`string:'it\'s'`, 'keyword:if', 'string:"#"', 'keyword:else', 'string:""']);
});
