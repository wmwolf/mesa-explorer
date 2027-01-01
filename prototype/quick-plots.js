// One-click starting points. Each axis lists columns to use; an inner array
// means "the first of these the files have". A plot can be drawn if its x
// column and at least one left-hand column exist; otherwise it is offered
// grayed out, with what is missing.
//
// If any axis's log columns span a full decade in the files at hand, every log
// column in the plot is shown un-logged on a log axis instead (see unlogAxes),
// so the same list suits a main-sequence model and a giant. `log` forces log
// axes, and `min` and `max` set limits, for columns that are already linear.
// `needs` lists columns the files themselves must have, though no axis shows
// them, and `kipp` shades mixing and burning regions.

// What mkipp2 reads from a history, besides the regions of one kind or the other
export const KIPP_NEEDS = [['mix_type_1', 'burn_type_1'], 'star_mass', 'star_age', 'model_number', 'log_R'];

// How GYRE's text summaries name mode frequencies: as the real part, or as some scripts rename it
export const FREQUENCIES = ['Re(freq)', 'freq_re', 'freq'];

export const QUICK_PLOTS = {
	history: [
		{ name: 'HR diagram', x: 'log_Teff', flip: true, left: ['log_L'] },
		{ name: 'Center T–ρ', x: ['log_center_Rho', 'log_cntr_Rho'], left: [['log_center_T', 'log_cntr_T']] },
		{ name: 'Center composition', x: 'star_age', left: ['center_h1', 'center_he4', 'center_c12', 'center_o16'] },
		{ name: 'Burning', x: 'model_number', left: ['log_LH', 'log_LHe', 'log_L'] },
		{ name: 'Radius', x: 'star_age', left: ['log_R'] },
		{ name: 'Core masses', x: 'star_age', left: ['star_mass', 'he_core_mass', 'co_core_mass'] },
		{
			name: 'Kippenhahn', x: 'model_number', left: ['star_mass', 'he_core_mass', 'co_core_mass'], kipp: true,
			needs: KIPP_NEEDS,
		},
		{ name: 'Mass loss', x: 'star_age', left: ['star_mass'], right: ['log_abs_mdot'] },
	],
	profile: [
		{ name: 'T–ρ', x: 'logRho', left: ['logT'] },
		{ name: 'Composition', x: 'mass', left: ['h1', 'he4', 'c12', 'n14', 'o16'], log: ['left'], min: { left: 7e-6 }, max: { left: 1.5 } },
		{ name: 'X, Y, Z', x: 'mass', left: ['x_mass_fraction_H', 'y_mass_fraction_He', 'z_mass_fraction_metals'] },
		{ name: 'Structure', x: 'mass', left: ['logT'], right: ['logRho'] },
		{ name: 'Pressure and entropy', x: 'mass', left: ['logP'], right: ['entropy'] },
		{ name: 'Burning', x: 'mass', left: ['pp', 'cno', 'tri_alpha', 'eps_nuc'], log: ['left'], min: { left: 1 } },
		{ name: 'Gradients', x: 'mass', left: ['gradr', 'grada', 'gradT'] },
		{ name: 'Mixing', x: 'mass', left: ['log_D_mix'] },
		{ name: 'Propagation', x: 'mass', left: ['log_brunt_nu', 'log_lamb_Sl1'] },
	],
	// Frequency against itself: see "Echelle diagrams" in app.js
	gyre: [{ name: 'Echelle', x: FREQUENCIES, left: [FREQUENCIES], needs: [FREQUENCIES, 'l'] }],
};

// Every quick plot for this file type, with the columns it can use, and
// `missing` (what it would need) when it cannot be drawn
// (`inFiles` is the columns really in the files, without variables and such)
export function quickPlots(type, columns, inFiles = columns) {
	const find = names => [names].flat().find(name => columns.has(name));
	const findAll = list => (list ?? []).map(find).filter(Boolean);
	return (QUICK_PLOTS[type] ?? []).map(plot => {
		const ready = { ...plot, x: find(plot.x), left: findAll(plot.left), right: findAll(plot.right) };
		const missing = [];
		if (!ready.x) missing.push([plot.x].flat());
		if (!ready.left.length) missing.push(plot.left.map(names => [names].flat()[0]));
		const absent = (plot.needs ?? []).map(names => [names].flat()).filter(names => !names.some(name => inFiles.has(name)));
		if (absent.length) return { ...ready, missing: absent, fixed: true }; // variables cannot fill in
		return missing.length ? { ...ready, missing } : ready;
	});
}

// Is this quick plot what the figure shows? `plain` turns L back into log_L, and
// `regions` says whether mixing or burning regions are shown.
export function isShown(quick, { x, left, right }, regions, plain = name => name) {
	const same = (a, b) => a.length === b.length && a.every((name, i) => plain(name) === plain(b[i]));
	return !quick.missing && same([quick.x], [x]) && same(quick.left, left) && same(quick.right, right)
		&& Boolean(quick.kipp) === Boolean(regions);
}

export function availablePlots(type, columns, inFiles) {
	return quickPlots(type, columns, inFiles).filter(plot => !plot.missing);
}

// Columns for each axis, un-logged if the data are wide enough to label a log
// axis well. All the plot's log columns change or none do: a log axis beside a
// linear axis of logs is confusing. `unlogged` maps log_L to L, and `ranges`
// maps log_L to its [low, high].
const DECADES = 1;

export function unlogAxes(axes, unlogged, ranges) {
	const logged = axes.map(list => list.filter(c => unlogged.has(c) || /^log/.test(c))).filter(list => list.length);
	// -99 is MESA's log(0), which a log axis cannot show
	const possible = logged.flat().every(c => unlogged.has(c) && ranges[c]?.[0] > -90);
	const wide = list => Math.max(...list.map(c => ranges[c][1])) - Math.min(...list.map(c => ranges[c][0])) >= DECADES;
	if (!possible || !logged.some(wide)) return axes;
	return axes.map(list => list.map(c => unlogged.get(c) ?? c));
}
