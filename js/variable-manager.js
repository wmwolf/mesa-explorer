// Variable Manager - user-defined variables built from data columns
// Each variable is computed per file and injected into the file's data as an
// extra column (keyed with a `$` prefix so it can never clash with a real MESA
// column). Everything downstream (dropdowns, multi-file column intersection,
// plotting, inspector) then works on variables exactly as on columns. A
// variable is only computed for files that have all of its ingredients, so it
// appears and disappears as files are selected.

const variable_manager = {
	prefix: '$',
	storage_key: 'mesa_explorer_variables',
	name_pattern: /^[A-Za-z_][A-Za-z0-9_]*$/,

	// Each variable: { uid, name, expression, label, units }. The applied
	// (last valid) expression is `applied_expression`; edits that don't parse
	// are shown as errors but don't disturb what's currently plotted.
	variables: [],
	next_uid: 0,
	// Bumped whenever applied definitions change, so files know to recompute
	version: 0,

	setup: () => {
		variable_manager.load();
		d3.select('#add-variable').on('click', () => {
			const variable = variable_manager.add_variable();
			variable_manager.render();
			const nameInput = document.querySelector(`#variable-${variable.uid}-name`);
			if (nameInput) nameInput.focus();
		});
		variable_manager.render();
	},

	// ---------------------------------------------------------------------
	// Keys and lookup
	// ---------------------------------------------------------------------
	key_for: (name) => `${variable_manager.prefix}${name}`,
	is_variable_key: (key) => typeof key === 'string' && key.startsWith(variable_manager.prefix),
	get_by_key: (key) => {
		if (!variable_manager.is_variable_key(key)) return null;
		const name = key.slice(variable_manager.prefix.length);
		return variable_manager.variables.find(v => v.applied_name === name) || null;
	},
	get_by_name: (name) => variable_manager.variables.find(v => v.applied_name === name) || null,

	// Metadata for labels, in the same shape as metadata_manager entries
	get_metadata: (key) => {
		const variable = variable_manager.get_by_key(key);
		if (!variable) return null;
		const name = variable.label || variable.applied_name;
		return {
			data_logarithmic: false,
			display_logarithmic: false,
			series_name: name,
			axis_name: name,
			units: variable.units || '',
		};
	},

	// Raw-name line used in column dropdowns
	column_label_html: (key) => {
		if (!variable_manager.is_variable_key(key)) return `<samp>${key}</samp>`;
		const name = key.slice(variable_manager.prefix.length);
		return `<samp>${name}</samp> <span class="badge text-bg-info align-text-top">variable</span>`;
	},

	// ---------------------------------------------------------------------
	// Definitions
	// ---------------------------------------------------------------------
	add_variable: (fields = {}) => {
		const variable = {
			uid: variable_manager.next_uid++,
			name: fields.name || variable_manager.unique_default_name(),
			expression: fields.expression || '',
			label: fields.label || '',
			units: fields.units || '',
			applied_name: null,
			applied_expression: null,
			ast: null,
			edit_error: null,
		};
		variable_manager.variables.push(variable);
		variable_manager.apply_name(variable, variable.name);
		variable_manager.apply_expression(variable, variable.expression);
		variable_manager.definitions_changed();
		return variable;
	},

	unique_default_name: () => {
		let i = 1;
		while (variable_manager.variables.some(v => v.name === `var${i}`)) i++;
		return `var${i}`;
	},

	remove_variable: (uid) => {
		variable_manager.variables = variable_manager.variables.filter(v => v.uid !== uid);
		variable_manager.definitions_changed();
		variable_manager.render();
	},

	// Names of every column in any loaded file (not just selected ones)
	all_column_names: () => {
		const names = new Set();
		file_manager.files.forEach(file => {
			if (!file.data) return;
			file.data.bulk_names.forEach(d => {
				if (!variable_manager.is_variable_key(d.key)) names.add(d.key);
			});
		});
		return names;
	},

	validate_name: (variable, name) => {
		if (!variable_manager.name_pattern.test(name)) {
			return 'Names must start with a letter or underscore and contain only letters, digits, and underscores';
		}
		if (name in expression_engine.functions || name in expression_engine.constants) {
			return `'${name}' is a built-in function or constant`;
		}
		if (variable_manager.variables.some(v => v !== variable && v.applied_name === name)) {
			return `Another variable is already named '${name}'`;
		}
		if (variable_manager.all_column_names().has(name)) {
			return `'${name}' is already a column in a loaded file`;
		}
		return null;
	},

	// Returns an error message, or null if the name was applied
	apply_name: (variable, name) => {
		variable.name = name;
		const error = variable_manager.validate_name(variable, name);
		variable.name_error = error;
		if (error || name === variable.applied_name) return error;
		const oldName = variable.applied_name;
		variable.applied_name = name;
		if (oldName) {
			variable_manager.migrate_key(variable_manager.key_for(oldName), variable_manager.key_for(name));
			variable_manager.rename_references(oldName, name);
		}
		return null;
	},

	// Rewrite other variables' expressions that refer to a renamed variable
	rename_references: (oldName, newName) => {
		const rewrite = (expression) => {
			let tokens;
			try {
				tokens = expression_engine.tokenize(expression);
			} catch (e) {
				return expression; // Leave untokenizable drafts alone
			}
			// Replace from the end so earlier positions stay valid; skip function
			// calls and backtick-quoted names (those always mean columns)
			for (let i = tokens.length - 1; i >= 0; i--) {
				const tok = tokens[i];
				const next = tokens[i + 1];
				const isCall = next && next.type === 'op' && next.value === '(';
				if (tok.type === 'name' && tok.value === oldName && !isCall && expression[tok.pos] !== '`') {
					expression = expression.slice(0, tok.pos) + newName + expression.slice(tok.pos + oldName.length);
				}
			}
			return expression;
		};
		variable_manager.variables.forEach(other => {
			if (!other.expression) return;
			const expression = rewrite(other.expression);
			if (other.applied_expression) {
				const applied = rewrite(other.applied_expression);
				if (applied !== other.applied_expression) {
					other.applied_expression = applied;
					other.ast = expression_engine.parse(applied);
				}
			}
			if (expression === other.expression) return;
			other.expression = expression;
			const input = document.querySelector(`#variable-${other.uid}-expression`);
			if (input) input.value = expression;
		});
	},

	// Apply an expression only if it parses and refers to known names, so
	// half-typed edits don't make a plotted variable vanish
	apply_expression: (variable, expression) => {
		variable.expression = expression;
		if (expression.trim() === '') {
			variable.edit_error = null;
			variable.applied_expression = null;
			variable.ast = null;
			return;
		}
		try {
			const ast = expression_engine.parse(expression);
			const columns = variable_manager.all_column_names();
			const unknown = expression_engine.referenced_names(ast).filter(name =>
				!columns.has(name) && !(name in expression_engine.constants) && !variable_manager.get_by_name(name)
			);
			if (unknown.length > 0 && file_manager.files.length > 0) {
				variable.edit_error = `Unknown name${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`;
				// With no previously applied version, there's nothing to keep
				if (variable.applied_expression === null) variable.ast = null;
				return;
			}
			variable.edit_error = null;
			variable.applied_expression = expression;
			variable.ast = ast;
		} catch (e) {
			if (!(e instanceof expression_engine.ExpressionError)) throw e;
			const where = e.position !== null ? ` (at character ${e.position + 1})` : '';
			variable.edit_error = `${e.message}${where}`;
		}
	},

	// Point anything that referenced a renamed variable at its new key
	migrate_key: (oldKey, newKey) => {
		if (vis.axes && vis.axes.x.data_name === oldKey) vis.axes.x.data_name = newKey;
		['y', 'yOther'].forEach(axis => {
			if (vis.axes && vis.axes[axis].data_name === oldKey) vis.axes[axis].data_name = newKey;
			series_manager.series_definitions[axis].forEach(def => {
				if (def.column === oldKey) def.column = newKey;
			});
		});
	},

	definitions_changed: () => {
		variable_manager.version++;
		variable_manager.order = variable_manager.dependency_order();
		variable_manager.save();
	},

	// Topological order so variables can be built from other variables.
	// Variables in a dependency cycle get `cycle_error` and are never computed.
	dependency_order: () => {
		const order = [];
		const state = new Map(); // uid -> 'visiting' | 'done'
		variable_manager.variables.forEach(v => (v.cycle_error = null));
		const visit = (v, stack) => {
			if (state.get(v.uid) === 'done') return;
			if (state.get(v.uid) === 'visiting') {
				const cycle = stack.slice(stack.indexOf(v)).map(s => s.applied_name);
				stack.slice(stack.indexOf(v)).forEach(s => (s.cycle_error = `Circular reference: ${cycle.join(' → ')} → ${v.applied_name}`));
				return;
			}
			state.set(v.uid, 'visiting');
			if (v.ast) {
				expression_engine.referenced_names(v.ast).forEach(name => {
					const dep = variable_manager.get_by_name(name);
					if (dep) visit(dep, [...stack, v]);
				});
			}
			state.set(v.uid, 'done');
			order.push(v);
		};
		variable_manager.variables.forEach(v => visit(v, []));
		return order;
	},
	order: [],

	// ---------------------------------------------------------------------
	// Computing variables into file data
	// ---------------------------------------------------------------------

	// Bring every loaded file up to date with the current definitions
	sync_files: () => {
		file_manager.files.forEach(file => {
			if (file.data && file.variables_version !== variable_manager.version) {
				variable_manager.compute_for_file(file);
				file.variables_version = variable_manager.version;
			}
		});
	},

	strip_file: (file) => {
		const oldKeys = file.data.bulk_names.filter(d => variable_manager.is_variable_key(d.key)).map(d => d.key);
		if (oldKeys.length === 0) return;
		file.data.bulk_names = file.data.bulk_names.filter(d => !variable_manager.is_variable_key(d.key));
		file.data.bulk.forEach(row => oldKeys.forEach(key => delete row[key]));
	},

	compute_for_file: (file) => {
		variable_manager.strip_file(file);
		const rows = file.data.bulk;
		const n = rows.length;
		const columnNames = new Set(file.data.bulk_names.map(d => d.key));
		const columnCache = new Map();
		const getColumn = (name) => {
			if (!columnCache.has(name)) columnCache.set(name, Float64Array.from(rows, row => row[name]));
			return columnCache.get(name);
		};

		const results = new Map(); // variable name -> Float64Array
		const status = new Map(); // uid -> { missing: [...] } | { error } | { ok, min, max }

		variable_manager.order.forEach(variable => {
			if (!variable.ast || !variable.applied_name) return;
			if (variable.cycle_error) {
				status.set(variable.uid, { error: variable.cycle_error });
				return;
			}
			// Collect missing ingredients, following dependencies on other variables
			const missing = new Set();
			expression_engine.referenced_names(variable.ast).forEach(name => {
				const dep = variable_manager.get_by_name(name);
				if (dep) {
					const depStatus = status.get(dep.uid);
					if (!results.has(name)) {
						(depStatus && depStatus.missing ? depStatus.missing : [name]).forEach(m => missing.add(m));
					}
				} else if (!columnNames.has(name) && !(name in expression_engine.constants)) {
					missing.add(name);
				}
			});
			if (missing.size > 0) {
				status.set(variable.uid, { missing: [...missing] });
				return;
			}
			try {
				const values = expression_engine.evaluate(variable.ast, name => {
					if (results.has(name)) return results.get(name);
					if (columnNames.has(name)) return getColumn(name);
					return undefined;
				}, n);
				results.set(variable.applied_name, values);
				let min = Infinity, max = -Infinity;
				values.forEach(v => {
					if (isFinite(v)) {
						if (v < min) min = v;
						if (v > max) max = v;
					}
				});
				status.set(variable.uid, { ok: true, min, max });
			} catch (e) {
				if (!(e instanceof expression_engine.ExpressionError)) throw e;
				status.set(variable.uid, { error: e.message });
			}
		});

		// Inject results as columns, listed ahead of the file's own columns
		const newNames = [];
		results.forEach((values, name) => {
			const key = variable_manager.key_for(name);
			rows.forEach((row, i) => (row[key] = values[i]));
			newNames.push({ key, scale: 'linear', variable: true });
		});
		file.data.bulk_names = [...newNames, ...file.data.bulk_names];
		file.variable_status = status;
	},

	// ---------------------------------------------------------------------
	// Persistence (per-browser convenience; definitions only, not data)
	// ---------------------------------------------------------------------
	save: () => {
		try {
			const data = variable_manager.variables.map(v => ({
				name: v.name, expression: v.expression, label: v.label, units: v.units,
			}));
			localStorage.setItem(variable_manager.storage_key, JSON.stringify(data));
		} catch (e) {
			// Storage can be unavailable (private browsing); variables still work for this session
		}
	},

	load: () => {
		let data = [];
		try {
			data = JSON.parse(localStorage.getItem(variable_manager.storage_key) || '[]');
		} catch (e) {
			data = [];
		}
		if (!Array.isArray(data)) return;
		data.forEach(fields => variable_manager.add_variable(fields));
	},

	// ---------------------------------------------------------------------
	// Panel UI
	// ---------------------------------------------------------------------

	// Rebuild the list of variable cards (on add/remove only, so typing keeps focus)
	render: () => {
		const list = d3.select('#variable-list');
		if (list.empty()) return;
		list.selectAll('*').remove();
		d3.select('#variables-empty').classed('d-none', variable_manager.variables.length > 0);

		variable_manager.variables.forEach(variable => {
			const id = `variable-${variable.uid}`;
			const card = list.append('div')
				.attr('class', 'card mb-2 variable-item')
				.attr('id', id);
			const body = card.append('div').attr('class', 'card-body p-2');

			const header = body.append('div').attr('class', 'd-flex gap-2 align-items-center mb-1');
			header.append('input')
				.attr('type', 'text')
				.attr('class', 'form-control form-control-sm font-monospace')
				.attr('id', `${id}-name`)
				.attr('placeholder', 'name')
				.attr('aria-label', 'Variable name')
				.property('value', variable.name)
				.on('keydown', function(event) {
					if (event.key === 'Enter') this.blur(); // the app blocks Enter, so blur to apply
				})
				.on('change', function() {
					variable_manager.apply_name(variable, this.value.trim());
					variable_manager.after_edit(variable);
				});
			header.append('span')
				.attr('class', 'badge variable-state');
			header.append('button')
				.attr('type', 'button')
				.attr('class', 'btn btn-outline-danger btn-sm')
				.attr('title', 'Delete variable')
				.attr('aria-label', 'Delete variable')
				.html('<i class="bi bi-trash"></i>')
				.on('click', () => {
					variable_manager.remove_variable(variable.uid);
					file_manager.invoke_file_change_callbacks();
				});

			let debounce = null;
			body.append('input')
				.attr('type', 'text')
				.attr('class', 'form-control form-control-sm font-monospace mb-1')
				.attr('id', `${id}-expression`)
				.attr('placeholder', 'e.g. 10**log_L - max(10**log_L)')
				.attr('aria-label', 'Variable expression')
				.attr('spellcheck', 'false')
				.attr('autocomplete', 'off')
				.property('value', variable.expression)
				.on('input', function() {
					clearTimeout(debounce);
					const value = this.value;
					debounce = setTimeout(() => {
						variable_manager.apply_expression(variable, value);
						variable_manager.after_edit(variable);
					}, 400);
				});

			const details = body.append('div').attr('class', 'd-flex gap-2 mb-1');
			[['label', 'Label', 'Plot label, e.g. L_{nuc}'], ['units', 'Units', 'Units, e.g. L_{☉}']].forEach(([field, placeholder, title]) => {
				details.append('input')
					.attr('type', 'text')
					.attr('class', 'form-control form-control-sm')
					.attr('id', `${id}-${field}`)
					.attr('placeholder', placeholder)
					.attr('title', title)
					.attr('aria-label', `Variable ${field}`)
					.property('value', variable[field])
					.on('keydown', function(event) {
						if (event.key === 'Enter') this.blur(); // the app blocks Enter, so blur to apply
					})
					.on('change', function() {
						const oldName = variable_manager.display_name(variable);
						variable[field] = this.value;
						variable_manager.save();
						variable_manager.refresh_labels(variable, oldName);
						file_manager.invoke_file_change_callbacks();
						variable_manager.refresh_selectors();
					});
			});

			body.append('div').attr('class', 'small variable-status');
		});
		variable_manager.update_status();
	},

	display_name: (variable) => variable.label || variable.applied_name,

	after_edit: (variable) => {
		variable_manager.definitions_changed();
		file_manager.invoke_file_change_callbacks();
		variable_manager.refresh_selectors();
		// With no files loaded the callback doesn't reach the panel
		variable_manager.update_status();
	},

	// Column buttons keep the menu entry they were set from, so after a rename or
	// label change copy the rebuilt entry back into any button showing a variable
	refresh_selectors: () => {
		const copy = (optionsSelector, key, buttonSelector) => {
			const option = document.querySelector(`${optionsSelector} a[data-name="${CSS.escape(key)}"]`);
			const button = document.querySelector(buttonSelector);
			if (option && button) button.innerHTML = option.innerHTML;
		};
		const xKey = vis.axes && vis.axes.x.data_name;
		if (variable_manager.is_variable_key(xKey)) copy('#x-choices', xKey, '#x-label');
		['y', 'yOther'].forEach(axis => {
			series_manager.series_definitions[axis].forEach(def => {
				if (variable_manager.is_variable_key(def.column)) {
					copy(`#${def.id}-options`, def.column, `#${def.id}-dropdown`);
				}
			});
		});
	},

	// Update series and axis labels that were auto-generated from this variable
	refresh_labels: (variable, oldName) => {
		const key = variable_manager.key_for(variable.applied_name);
		const newName = variable_manager.display_name(variable);
		['y', 'yOther'].forEach(axis => {
			let used = false;
			series_manager.series_definitions[axis].forEach(def => {
				if (def.column !== key) return;
				used = true;
				if (def.label === oldName) {
					def.label = newName;
					d3.select(`#${def.id}-label`).property('value', newName);
				}
			});
			if (used) series_manager.update_axis_label_direct(axis);
		});
		if (vis.axes.x.data_name === key) {
			const units = variable.units ? ` [${variable.units}]` : '';
			d3.select('#x-axis-label').property('value', `${newName}${units}`);
		}
	},

	// Refresh each card's availability badge and status line for the selected files
	update_status: () => {
		const activeFiles = (file_manager.active_files || []).filter(f => f.data);
		variable_manager.variables.forEach(variable => {
			const card = d3.select(`#variable-${variable.uid}`);
			if (card.empty()) return;
			const badge = card.select('.variable-state');
			const statusLine = card.select('.variable-status');
			card.select(`#variable-${variable.uid}-name`).classed('is-invalid', !!variable.name_error);
			card.select(`#variable-${variable.uid}-expression`).classed('is-invalid', !!variable.edit_error);

			const messages = [];
			if (variable.name_error) messages.push({ cls: 'text-danger', text: variable.name_error });
			if (variable.edit_error) {
				const kept = variable.applied_expression !== null ? ' (still using the previous expression)' : '';
				messages.push({ cls: 'text-danger', text: `${variable.edit_error}${kept}` });
			}
			if (variable.cycle_error) messages.push({ cls: 'text-danger', text: variable.cycle_error });

			let state;
			if (!variable.ast || !variable.applied_name || variable.cycle_error) {
				state = variable.expression.trim() === '' ? 'empty' : 'error';
			} else if (activeFiles.length === 0) {
				state = 'idle';
				messages.push({ cls: 'text-body-secondary', text: 'No files selected' });
			} else {
				const problems = [];
				let min = Infinity, max = -Infinity;
				activeFiles.forEach(file => {
					const status = file.variable_status && file.variable_status.get(variable.uid);
					if (!status) {
						problems.push(`${file.local_name}: not computed`);
					} else if (status.missing) {
						problems.push(`${file.local_name} is missing ${status.missing.join(', ')}`);
					} else if (status.error) {
						problems.push(`${file.local_name}: ${status.error}`);
					} else {
						min = Math.min(min, status.min);
						max = Math.max(max, status.max);
					}
				});
				if (problems.length > 0) {
					state = 'unavailable';
					problems.forEach(text => messages.push({ cls: 'text-body-secondary', text }));
				} else {
					state = 'available';
					const fmt = d3.format('.4~g');
					messages.push({
						cls: 'text-body-secondary',
						text: min <= max ? `Range: ${fmt(min)} to ${fmt(max)}` : 'No finite values',
					});
				}
			}

			const badges = {
				available: ['text-bg-success', 'available'],
				unavailable: ['text-bg-secondary', 'unavailable'],
				error: ['text-bg-danger', 'error'],
				empty: ['text-bg-light border', 'empty'],
				idle: ['text-bg-light border', 'no files'],
			};
			badge.attr('class', `badge variable-state ${badges[state][0]}`).text(badges[state][1]);
			card.classed('bg-body-tertiary', state !== 'available')
				.classed('text-body-secondary', state === 'unavailable' || state === 'idle');
			statusLine.selectAll('*').remove();
			messages.forEach(m => statusLine.append('div').attr('class', m.cls).text(m.text));
		});
	},
};
