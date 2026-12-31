// Direct interaction with the figure, in the style of matplotlib's own window:
// dragging only moves an outline, and the figure is redrawn once on release.
//
//   drag on the plot   -> zoom(box)          box: axis fractions {x: [a, b], y: [a, b]}
//   drag a label       -> moveNote(id, dx, dy)   as fractions of the figure
//   click a label      -> openNote(id)
//   click elsewhere    -> click([x, y])      as fractions of the figure

export function interact(figure, getView, actions) {
	figure.onpointerdown = down => {
		const view = getView();
		if (!view || down.button !== 0 || down.target.tagName !== 'IMG') return;
		down.preventDefault();
		document.activeElement?.blur();
		const frame = figure.querySelector('img').getBoundingClientRect();
		const at = event => [
			(event.clientX - frame.left) / frame.width,
			1 - (event.clientY - frame.top) / frame.height,
		];
		const start = at(down);
		const [x0, y0, x1, y1] = view.box;
		// A little slack makes short labels easier to grab
		const note = view.notes.findLast(({ box }) =>
			start[0] > box[0] - 0.01 && start[0] < box[2] + 0.01 && start[1] > box[1] - 0.01 && start[1] < box[3] + 0.01);

		const outline = document.createElement('div');
		outline.className = 'outline';
		const place = ([a, b, c, d]) => Object.assign(outline.style, {
			left: `${100 * a}%`, bottom: `${100 * b}%`, width: `${100 * (c - a)}%`, height: `${100 * (d - b)}%`,
		});
		const inAxes = ([x, y]) => [Math.min(x1, Math.max(x0, x)), Math.min(y1, Math.max(y0, y))];
		const zoomBox = event => {
			const [a, b] = [inAxes(start), inAxes(at(event))];
			return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
		};
		const shift = event => at(event).map((v, i) => v - start[i]);
		const moved = event => Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 5;

		figure.setPointerCapture(down.pointerId);
		const finish = () => {
			outline.remove();
			figure.onpointermove = figure.onpointerup = figure.onpointercancel = null;
		};
		figure.onpointermove = event => {
			if (!moved(event)) return outline.remove();
			figure.append(outline);
			const [dx, dy] = shift(event);
			place(note ? note.box.map((v, i) => v + (i % 2 ? dy : dx)) : zoomBox(event));
		};
		figure.onpointercancel = finish;
		figure.onpointerup = event => {
			finish();
			if (!moved(event)) return note ? actions.openNote(note.id) : actions.click(start);
			if (note) return actions.moveNote(note.id, ...shift(event));
			const [a, b, c, d] = zoomBox(event);
			const x = [(a - x0) / (x1 - x0), (c - x0) / (x1 - x0)];
			const y = [(b - y0) / (y1 - y0), (d - y0) / (y1 - y0)];
			if (x[1] - x[0] > 0.02 && y[1] - y[0] > 0.02) actions.zoom({ x, y });
		};
	};
}

export function valueAt(fraction, { start, end, log }) {
	return log ? start * (end / start) ** fraction : start + (end - start) * fraction;
}

// Round to about a thousandth of the axis, so scripts get tidy numbers
export function tidy(value, { start, end, log }) {
	if (log) return Number(value.toPrecision(4));
	const digits = Math.ceil(3 - Math.log10(Math.abs(end - start)));
	return digits > 0 ? Number(value.toFixed(Math.min(digits, 100)))
		: Math.round(value / 10 ** -digits) * 10 ** -digits;
}

// 10500000000 does not fit in a small box, but 1.05e10 does
export function compact(value) {
	return Math.abs(value) >= 1e6 ? value.toExponential().replace('+', '') : String(value);
}
