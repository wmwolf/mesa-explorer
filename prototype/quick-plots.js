// One-click starting points. Each axis lists columns to use; an inner array
// means "the first of these the files have". A plot can be drawn if its x
// column and at least one left-hand column exist; otherwise it is offered
// grayed out, with what is missing.
//
// Log columns that span more than 1.5 decades in the files at hand are shown
// un-logged on a log axis instead (see useQuickPlot in app.js), so the same
// list suits a main-sequence model and a giant. `log` forces log axes, and
// `min` sets lower limits, for columns that are already linear.

export const QUICK_PLOTS = {
	history: [
		{ name: 'HR diagram', x: 'log_Teff', flip: true, left: ['log_L'] },
		{ name: 'Center T–ρ', x: ['log_center_Rho', 'log_cntr_Rho'], left: [['log_center_T', 'log_cntr_T']] },
		{ name: 'Center composition', x: 'star_age', left: ['center_h1', 'center_he4', 'center_c12', 'center_o16'] },
		{ name: 'Burning', x: 'model_number', left: ['log_LH', 'log_LHe', 'log_L'] },
		{ name: 'Radius', x: 'star_age', left: ['log_R'] },
		{ name: 'Core masses', x: 'star_age', left: ['star_mass', 'he_core_mass', 'co_core_mass'] },
		{ name: 'Mass loss', x: 'star_age', left: ['star_mass'], right: ['log_abs_mdot'] },
	],
	profile: [
		{ name: 'T–ρ', x: 'logRho', left: ['logT'] },
		{ name: 'Composition', x: 'mass', left: ['h1', 'he4', 'c12', 'n14', 'o16'] },
		{ name: 'X, Y, Z', x: 'mass', left: ['x_mass_fraction_H', 'y_mass_fraction_He', 'z_mass_fraction_metals'] },
		{ name: 'Structure', x: 'mass', left: ['logT'], right: ['logRho'] },
		{ name: 'Pressure and entropy', x: 'mass', left: ['logP'], right: ['entropy'] },
		{ name: 'Burning', x: 'mass', left: ['pp', 'cno', 'tri_alpha', 'eps_nuc'], log: ['left'], min: { left: 1 } },
		{ name: 'Gradients', x: 'mass', left: ['gradr', 'grada', 'gradT'] },
		{ name: 'Mixing', x: 'mass', left: ['log_D_mix'] },
		{ name: 'Propagation', x: 'mass', left: ['log_brunt_nu', 'log_lamb_Sl1'] },
	],
	gyre: [],
};

// Every quick plot for this file type, with the columns it can use, and
// `missing` (what it would need) when it cannot be drawn
export function quickPlots(type, columns) {
	const find = names => [names].flat().find(name => columns.has(name));
	const findAll = list => (list ?? []).map(find).filter(Boolean);
	return (QUICK_PLOTS[type] ?? []).map(plot => {
		const ready = { ...plot, x: find(plot.x), left: findAll(plot.left), right: findAll(plot.right) };
		const missing = [];
		if (!ready.x) missing.push([plot.x].flat());
		if (!ready.left.length) missing.push(plot.left.map(names => [names].flat()[0]));
		return missing.length ? { ...ready, missing } : ready;
	});
}

export function availablePlots(type, columns) {
	return quickPlots(type, columns).filter(plot => !plot.missing);
}
