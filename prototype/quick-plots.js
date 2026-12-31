// One-click starting points. Each axis lists columns to use; an inner array
// means "the first of these the files have". A plot is offered only if its x
// column and at least one left-hand column exist.

export const QUICK_PLOTS = {
	history: [
		{ name: 'HR diagram', x: 'log_Teff', flip: true, left: ['log_L'] },
		{ name: 'Center T–ρ', x: ['log_center_Rho', 'log_cntr_Rho'], left: [['log_center_T', 'log_cntr_T']] },
		{ name: 'Center composition', x: 'star_age', left: ['center_h1', 'center_he4', 'center_c12', 'center_o16'] },
		{ name: 'Burning', x: 'model_number', left: ['log_LH', 'log_LHe', 'log_L'] },
		{ name: 'Radius', x: 'star_age', left: ['log_R'] },
	],
	profile: [
		{ name: 'T–ρ', x: 'logRho', left: ['logT'] },
		{ name: 'Composition', x: 'mass', left: ['h1', 'he4', 'c12', 'n14', 'o16'] },
		{ name: 'Structure', x: 'mass', left: ['logT'], right: ['logRho'] },
		{ name: 'Gradients', x: 'mass', left: ['gradr', 'grada', 'gradT'] },
	],
	gyre: [],
};

export function availablePlots(type, columns) {
	const find = names => [names].flat().find(name => columns.has(name));
	const findAll = list => (list ?? []).map(find).filter(Boolean);
	return (QUICK_PLOTS[type] ?? [])
		.map(plot => ({ ...plot, x: find(plot.x), left: findAll(plot.left), right: findAll(plot.right) }))
		.filter(plot => plot.x && plot.left.length);
}
