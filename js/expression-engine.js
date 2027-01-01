// Expression Engine - parses and evaluates user-defined variable expressions
// Syntax follows Python/numpy: expressions operate on whole columns at once,
// so `log_L[-1]`, `max(x)`, and `gradient(y, x)` behave as they would in numpy.
// Pure logic with no DOM or app dependencies.

const expression_engine = {
	// Physical constants in cgs, matching MESA's const_def values
	constants: {
		pi: Math.PI,
		e: Math.E,
		G: 6.67430e-8,
		c: 2.99792458e10,
		Msun: 1.988409870698051e33,
		Rsun: 6.957e10,
		Lsun: 3.828e33,
		au: 1.495978707e13,
		yr: 3.15576e7,
	},

	// Function table. `arity` is [min, max] argument count.
	functions: {},

	ExpressionError: class extends Error {
		constructor(message, position = null) {
			super(message);
			this.position = position;
		}
	},

	// ---------------------------------------------------------------------
	// Tokenizer
	// ---------------------------------------------------------------------
	tokenize: (source) => {
		const tokens = [];
		let i = 0;
		while (i < source.length) {
			const ch = source[i];
			if (/\s/.test(ch)) {
				i++;
				continue;
			}
			const start = i;
			if (/[0-9.]/.test(ch)) {
				const match = source.slice(i).match(/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/);
				if (!match) throw new expression_engine.ExpressionError(`Invalid number`, start);
				tokens.push({ type: 'num', value: parseFloat(match[0]), pos: start });
				i += match[0].length;
			} else if (/[A-Za-z_]/.test(ch)) {
				const match = source.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
				tokens.push({ type: 'name', value: match[0], pos: start });
				i += match[0].length;
			} else if (ch === '`') {
				// Backtick-quoted column names, for names like Re(freq)
				const end = source.indexOf('`', i + 1);
				if (end === -1) throw new expression_engine.ExpressionError('Unclosed backtick', start);
				tokens.push({ type: 'name', value: source.slice(i + 1, end), pos: start });
				i = end + 1;
			} else if (source.startsWith('**', i)) {
				tokens.push({ type: 'op', value: '**', pos: start });
				i += 2;
			} else if ('+-*/%^()[],'.includes(ch)) {
				tokens.push({ type: 'op', value: ch === '^' ? '**' : ch, pos: start });
				i++;
			} else {
				throw new expression_engine.ExpressionError(`Unexpected character '${ch}'`, start);
			}
		}
		tokens.push({ type: 'end', pos: source.length });
		return tokens;
	},

	// ---------------------------------------------------------------------
	// Parser (recursive descent, Python operator precedence)
	//   additive := term (('+'|'-') term)*
	//   term     := unary (('*'|'/'|'%') unary)*
	//   unary    := ('-'|'+') unary | power
	//   power    := postfix ('**' unary)?        (right-associative, -x**2 == -(x**2))
	//   postfix  := primary ('[' additive ']')*
	//   primary  := num | name | name '(' args ')' | '(' additive ')'
	// ---------------------------------------------------------------------
	parse: (source) => {
		if (!source || source.trim() === '') {
			throw new expression_engine.ExpressionError('Expression is empty', 0);
		}
		const tokens = expression_engine.tokenize(source);
		let p = 0;
		const peek = () => tokens[p];
		const isOp = (value) => peek().type === 'op' && peek().value === value;
		const expect = (value) => {
			if (!isOp(value)) {
				const tok = peek();
				const found = tok.type === 'end' ? 'end of expression' : `'${tok.value}'`;
				throw new expression_engine.ExpressionError(`Expected '${value}' but found ${found}`, tok.pos);
			}
			return tokens[p++];
		};

		const additive = () => {
			let node = term();
			while (isOp('+') || isOp('-')) {
				const op = tokens[p++];
				node = { type: 'binop', op: op.value, left: node, right: term(), pos: op.pos };
			}
			return node;
		};
		const term = () => {
			let node = unary();
			while (isOp('*') || isOp('/') || isOp('%')) {
				const op = tokens[p++];
				node = { type: 'binop', op: op.value, left: node, right: unary(), pos: op.pos };
			}
			return node;
		};
		const unary = () => {
			if (isOp('-') || isOp('+')) {
				const op = tokens[p++];
				const arg = unary();
				return op.value === '-' ? { type: 'neg', arg, pos: op.pos } : arg;
			}
			return power();
		};
		const power = () => {
			const base = postfix();
			if (isOp('**')) {
				const op = tokens[p++];
				return { type: 'binop', op: '**', left: base, right: unary(), pos: op.pos };
			}
			return base;
		};
		const postfix = () => {
			let node = primary();
			while (isOp('[')) {
				const open = tokens[p++];
				const index = additive();
				expect(']');
				node = { type: 'index', target: node, index, pos: open.pos };
			}
			return node;
		};
		const primary = () => {
			const tok = peek();
			if (tok.type === 'num') {
				p++;
				return { type: 'num', value: tok.value, pos: tok.pos };
			}
			if (tok.type === 'name') {
				p++;
				if (isOp('(')) {
					p++;
					const args = [];
					if (!isOp(')')) {
						args.push(additive());
						while (isOp(',')) {
							p++;
							args.push(additive());
						}
					}
					expect(')');
					return { type: 'call', name: tok.value, args, pos: tok.pos };
				}
				return { type: 'name', name: tok.value, pos: tok.pos };
			}
			if (isOp('(')) {
				p++;
				const node = additive();
				expect(')');
				return node;
			}
			const found = tok.type === 'end' ? 'end of expression' : `'${tok.value}'`;
			throw new expression_engine.ExpressionError(`Unexpected ${found}`, tok.pos);
		};

		const ast = additive();
		if (peek().type !== 'end') {
			throw new expression_engine.ExpressionError(`Unexpected '${peek().value}'`, peek().pos);
		}
		expression_engine.check_calls(ast);
		return ast;
	},

	// Validate function names and argument counts once, at parse time
	check_calls: (node) => {
		if (node.type === 'call') {
			const fn = expression_engine.functions[node.name];
			if (!fn) {
				throw new expression_engine.ExpressionError(`Unknown function '${node.name}'`, node.pos);
			}
			const [min, max] = fn.arity;
			if (node.args.length < min || node.args.length > max) {
				const expected = min === max ? `${min}` : `${min}-${max}`;
				throw new expression_engine.ExpressionError(
					`${node.name}() takes ${expected} argument${max === 1 ? '' : 's'}, got ${node.args.length}`, node.pos);
			}
			node.args.forEach(expression_engine.check_calls);
		} else if (node.type === 'binop') {
			expression_engine.check_calls(node.left);
			expression_engine.check_calls(node.right);
		} else if (node.type === 'neg') {
			expression_engine.check_calls(node.arg);
		} else if (node.type === 'index') {
			expression_engine.check_calls(node.target);
			expression_engine.check_calls(node.index);
		}
	},

	// Names referenced by an expression (columns, other variables, or constants)
	referenced_names: (ast) => {
		const names = new Set();
		const walk = (node) => {
			if (node.type === 'name') names.add(node.name);
			else if (node.type === 'call') node.args.forEach(walk);
			else if (node.type === 'binop') { walk(node.left); walk(node.right); }
			else if (node.type === 'neg') walk(node.arg);
			else if (node.type === 'index') { walk(node.target); walk(node.index); }
		};
		walk(ast);
		return [...names];
	},

	// ---------------------------------------------------------------------
	// Evaluation. Values are numbers (scalars) or Float64Arrays (columns).
	// `resolve(name)` returns a column array, or undefined if unknown.
	// `length` is the number of rows, so scalars can broadcast.
	// ---------------------------------------------------------------------
	evaluate: (ast, resolve, length) => {
		const err = (message, pos) => new expression_engine.ExpressionError(message, pos);
		const ev = (node) => {
			switch (node.type) {
				case 'num':
					return node.value;
				case 'name': {
					const value = resolve(node.name);
					if (value !== undefined) return value;
					if (node.name in expression_engine.constants) return expression_engine.constants[node.name];
					throw err(`Unknown name '${node.name}'`, node.pos);
				}
				case 'neg':
					return expression_engine.map1(ev(node.arg), v => -v);
				case 'binop': {
					const op = expression_engine.binary_ops[node.op];
					return expression_engine.map2(ev(node.left), ev(node.right), op, length);
				}
				case 'index': {
					const target = ev(node.target);
					const index = ev(node.index);
					if (typeof target === 'number') throw err('Cannot index a single number', node.pos);
					if (typeof index !== 'number' || !Number.isInteger(index)) {
						throw err('Index must be a single integer', node.pos);
					}
					const i = index < 0 ? target.length + index : index;
					if (i < 0 || i >= target.length) {
						throw err(`Index ${index} is out of range for ${target.length} rows`, node.pos);
					}
					return target[i];
				}
				case 'call': {
					const fn = expression_engine.functions[node.name];
					try {
						return fn.apply(node.args.map(ev), length);
					} catch (e) {
						if (e instanceof expression_engine.ExpressionError && e.position === null) e.position = node.pos;
						throw e;
					}
				}
			}
		};
		const result = ev(ast);
		// A scalar result is broadcast to a constant column
		if (typeof result === 'number') return new Float64Array(length).fill(result);
		return result;
	},

	binary_ops: {
		'+': (a, b) => a + b,
		'-': (a, b) => a - b,
		'*': (a, b) => a * b,
		'/': (a, b) => a / b,
		'%': (a, b) => ((a % b) + b) % b, // Python-style modulo (sign follows divisor)
		'**': (a, b) => Math.pow(a, b),
	},

	// Elementwise helpers with scalar broadcasting
	map1: (a, f) => (typeof a === 'number' ? f(a) : a.map(f)),
	map2: (a, b, f, length) => {
		if (typeof a === 'number' && typeof b === 'number') return f(a, b);
		const out = new Float64Array(length);
		for (let i = 0; i < length; i++) {
			out[i] = f(typeof a === 'number' ? a : a[i], typeof b === 'number' ? b : b[i]);
		}
		return out;
	},
	as_array: (a, length) => (typeof a === 'number' ? new Float64Array(length).fill(a) : a),

	// ---------------------------------------------------------------------
	// Calculus helpers
	// ---------------------------------------------------------------------

	// Same as np.gradient(y, x) with the default edge_order=1: second-order
	// central differences in the interior (exact for quadratics, even with
	// uneven spacing) and first-order one-sided differences at the endpoints.
	gradient: (y, x) => {
		const n = y.length;
		const out = new Float64Array(n);
		if (n < 2) return out.fill(NaN);
		out[0] = (y[1] - y[0]) / (x[1] - x[0]);
		out[n - 1] = (y[n - 1] - y[n - 2]) / (x[n - 1] - x[n - 2]);
		for (let i = 1; i < n - 1; i++) {
			const hs = x[i] - x[i - 1];
			const hd = x[i + 1] - x[i];
			out[i] = (hs * hs * y[i + 1] + (hd * hd - hs * hs) * y[i] - hd * hd * y[i - 1]) / (hs * hd * (hd + hs));
		}
		return out;
	},

	// Same as scipy.integrate.cumulative_trapezoid(y, x, initial=0)
	cumtrapz: (y, x) => {
		const n = y.length;
		const out = new Float64Array(n);
		for (let i = 1; i < n; i++) {
			out[i] = out[i - 1] + 0.5 * (y[i] + y[i - 1]) * (x[i] - x[i - 1]);
		}
		return out;
	},

	index_array: (length) => Float64Array.from({ length }, (_, i) => i),
};

// Build the function table
(() => {
	const ee = expression_engine;
	const fns = ee.functions;
	const elementwise = (f) => ({ arity: [1, 1], apply: ([a]) => ee.map1(a, f) });
	const reduce = (name, f) => ({
		arity: [1, 1],
		apply: ([a]) => {
			if (typeof a === 'number') return a;
			if (a.length === 0) throw new ee.ExpressionError(`${name}() of an empty column`);
			return f(a);
		},
	});

	Object.entries({
		abs: Math.abs, sqrt: Math.sqrt, exp: Math.exp, log: Math.log, log10: Math.log10, log2: Math.log2,
		sin: Math.sin, cos: Math.cos, tan: Math.tan, arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan,
		sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, floor: Math.floor, ceil: Math.ceil, sign: Math.sign,
	}).forEach(([name, f]) => (fns[name] = elementwise(f)));

	// max/min: one argument reduces a column (np.max); two are elementwise (np.maximum)
	const extreme = (name, pick) => ({
		arity: [1, 2],
		apply: (args, length) => {
			if (args.length === 2) return ee.map2(args[0], args[1], (a, b) => (isNaN(a) || isNaN(b) ? NaN : pick(a, b)), length);
			return reduce(name, (a) => a.reduce((m, v) => (isNaN(m) || isNaN(v) ? NaN : pick(m, v)))).apply(args);
		},
	});
	fns.max = extreme('max', Math.max);
	fns.min = extreme('min', Math.min);
	fns.maximum = { arity: [2, 2], apply: fns.max.apply };
	fns.minimum = { arity: [2, 2], apply: fns.min.apply };

	const sum = (a) => a.reduce((s, v) => s + v, 0);
	fns.sum = reduce('sum', sum);
	fns.mean = reduce('mean', (a) => sum(a) / a.length);
	fns.median = reduce('median', (a) => {
		const sorted = Float64Array.from(a).sort();
		const mid = sorted.length >> 1;
		return sorted.length % 2 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
	});
	fns.std = reduce('std', (a) => {
		const m = sum(a) / a.length;
		return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / a.length);
	});
	fns.len = { arity: [1, 1], apply: ([a]) => (typeof a === 'number' ? 1 : a.length) };

	// Calculus. The x argument is optional; without it, unit spacing is used (row index).
	const withX = (f) => ({
		arity: [1, 2],
		apply: (args, length) => {
			const y = ee.as_array(args[0], length);
			const x = args.length > 1 ? ee.as_array(args[1], length) : ee.index_array(length);
			return f(y, x);
		},
	});
	fns.gradient = withX(ee.gradient);
	fns.cumtrapz = withX(ee.cumtrapz);
	fns.cumulative_trapezoid = fns.cumtrapz;
	fns.trapz = withX((y, x) => {
		const c = ee.cumtrapz(y, x);
		return c.length ? c[c.length - 1] : 0;
	});
	fns.trapezoid = fns.trapz;
	fns.cumsum = {
		arity: [1, 1],
		apply: ([a], length) => {
			const y = ee.as_array(a, length);
			const out = new Float64Array(y.length);
			let s = 0;
			for (let i = 0; i < y.length; i++) out[i] = s += y[i];
			return out;
		},
	};
})();

if (typeof module !== 'undefined') module.exports = expression_engine;
