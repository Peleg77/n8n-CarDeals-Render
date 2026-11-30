/**
 * Geometry extraction from a floor-plan raster.
 *
 * Works on a grayscale image normalised so its longest side is EXTRACT_SIZE px.
 * Walls in estate-agent plans are drawn as thick solid black bands, while text,
 * furniture symbols and dimension lines are thin. A morphological opening keeps
 * only the thick strokes; straight gaps between wall pieces (doors, windows)
 * are found by directional closing.
 */

export const EXTRACT_SIZE = 600;

export type Rect = [x0: number, y0: number, x1: number, y1: number];

export interface Gap {
	id: number;
	rect: Rect;
}

export interface Extracted {
	w: number;
	h: number;
	walls: Rect[];
	gaps: Gap[];
	floor: Rect[];
	/** Most common wall thickness in px, used to guess the scale when nothing else is known. */
	wallThicknessPx: number;
}

type Mask = Uint8Array;

/** Sliding-window count along one axis; returns pixels whose window [x+lo, x+hi] satisfies `test`. */
function slide(src: Mask, w: number, h: number, lo: number, hi: number, horizontal: boolean, erode: boolean): Mask {
	const out = new Uint8Array(w * h);
	const len = horizontal ? w : h;
	const lines = horizontal ? h : w;
	const k = hi - lo + 1;
	const prefix = new Int32Array(len + 1);
	for (let line = 0; line < lines; line++) {
		const at = (i: number) => (horizontal ? line * w + i : i * w + line);
		for (let i = 0; i < len; i++) prefix[i + 1] = prefix[i] + src[at(i)];
		for (let i = 0; i < len; i++) {
			const a = i + lo;
			const b = i + hi;
			const ca = Math.max(0, a);
			const cb = Math.min(len - 1, b);
			const count = cb >= ca ? prefix[cb + 1] - prefix[ca] : 0;
			// Out-of-bounds cells count as background (scipy's border_value=0).
			out[at(i)] = erode ? (a >= 0 && b < len && count === k ? 1 : 0) : count > 0 ? 1 : 0;
		}
	}
	return out;
}

/** Closing with a line of 2r+1 pixels along direction (dx, dy). */
function closeLine(m: Mask, w: number, h: number, dx: number, dy: number, r: number): Mask {
	const pass = (src: Mask, any: boolean) => {
		const out = new Uint8Array(w * h);
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w; x++) {
				let hit = !any;
				for (let t = -r; t <= r; t++) {
					const xx = x + t * dx;
					const yy = y + t * dy;
					const v = xx >= 0 && yy >= 0 && xx < w && yy < h ? src[yy * w + xx] : 0;
					if (any && v) {
						hit = true;
						break;
					}
					if (!any && !v) {
						hit = false;
						break;
					}
				}
				out[y * w + x] = hit ? 1 : 0;
			}
		return out;
	};
	return pass(pass(m, true), false);
}

function erode(m: Mask, w: number, h: number, kw: number, kh: number): Mask {
	const ax = Math.floor(kw / 2);
	const ay = Math.floor(kh / 2);
	let r = kw > 1 ? slide(m, w, h, -ax, kw - 1 - ax, true, true) : m;
	r = kh > 1 ? slide(r, w, h, -ay, kh - 1 - ay, false, true) : r;
	return r;
}

function dilate(m: Mask, w: number, h: number, kw: number, kh: number): Mask {
	const ax = Math.floor(kw / 2);
	const ay = Math.floor(kh / 2);
	let r = kw > 1 ? slide(m, w, h, -(kw - 1 - ax), ax, true, false) : m;
	r = kh > 1 ? slide(r, w, h, -(kh - 1 - ay), ay, false, false) : r;
	return r;
}

const open = (m: Mask, w: number, h: number, kw: number, kh: number) => dilate(erode(m, w, h, kw, kh), w, h, kw, kh);
const close = (m: Mask, w: number, h: number, kw: number, kh: number) => erode(dilate(m, w, h, kw, kh), w, h, kw, kh);

/** 4-connected component labelling. Returns labels (0 = background) and component sizes. */
function label(m: Mask, w: number, h: number): { labels: Int32Array; sizes: number[] } {
	const labels = new Int32Array(w * h);
	const sizes = [0];
	const stack = new Int32Array(w * h);
	let next = 0;
	for (let i = 0; i < w * h; i++) {
		if (!m[i] || labels[i]) continue;
		next++;
		let size = 0;
		let sp = 0;
		stack[sp++] = i;
		labels[i] = next;
		while (sp) {
			const p = stack[--sp];
			size++;
			const x = p % w;
			const y = (p - x) / w;
			const visit = (q: number) => {
				if (m[q] && !labels[q]) {
					labels[q] = next;
					stack[sp++] = q;
				}
			};
			if (x > 0) visit(p - 1);
			if (x < w - 1) visit(p + 1);
			if (y > 0) visit(p - w);
			if (y < h - 1) visit(p + w);
		}
		sizes.push(size);
	}
	return { labels, sizes };
}

function fillHoles(m: Mask, w: number, h: number): Mask {
	const bg = new Uint8Array(w * h);
	for (let i = 0; i < w * h; i++) bg[i] = m[i] ? 0 : 1;
	const { labels } = label(bg, w, h);
	const outside = new Set<number>();
	for (let x = 0; x < w; x++) {
		outside.add(labels[x]);
		outside.add(labels[(h - 1) * w + x]);
	}
	for (let y = 0; y < h; y++) {
		outside.add(labels[y * w]);
		outside.add(labels[y * w + w - 1]);
	}
	outside.delete(0);
	const out = new Uint8Array(w * h);
	for (let i = 0; i < w * h; i++) out[i] = m[i] || !outside.has(labels[i]) ? 1 : 0;
	return out;
}

/** Greedy decomposition of a mask into rectangles: horizontal runs merged downwards. */
function toRects(m: Mask, w: number, h: number, step = 1): Rect[] {
	const sw = Math.ceil(w / step);
	const sh = Math.ceil(h / step);
	const out: Rect[] = [];
	let active = new Map<string, number>();
	for (let y = 0; y <= sh; y++) {
		const runs: [number, number][] = [];
		if (y < sh) {
			let x = 0;
			while (x < sw) {
				if (m[y * step * w + x * step]) {
					const s = x;
					while (x < sw && m[y * step * w + x * step]) x++;
					runs.push([s, x]);
				} else x++;
			}
		}
		const next = new Map<string, number>();
		for (const [s, e] of runs) {
			const key = `${s},${e}`;
			next.set(key, active.get(key) ?? y);
			active.delete(key);
		}
		for (const [key, y0] of active) {
			const [s, e] = key.split(',').map(Number);
			out.push([s * step, y0 * step, Math.min(w, e * step), Math.min(h, y * step)]);
		}
		active = next;
	}
	return out;
}

function modeThickness(m: Mask, w: number, h: number): number {
	const hist = new Array<number>(41).fill(0);
	const scan = (len: number, lines: number, at: (line: number, i: number) => number) => {
		for (let line = 0; line < lines; line += 2) {
			let run = 0;
			for (let i = 0; i <= len; i++) {
				if (i < len && m[at(line, i)]) run++;
				else {
					if (run >= 3 && run <= 40) hist[run]++;
					run = 0;
				}
			}
		}
	};
	scan(w, h, (line, i) => line * w + i);
	scan(h, w, (line, i) => i * w + line);
	let best = 6;
	for (let t = 3; t <= 40; t++) if (hist[t] > hist[best]) best = t;
	return best;
}

export function extractGeometry(gray: Uint8Array, w: number, h: number): Extracted {
	const n = w * h;
	const dark = new Uint8Array(n);
	for (let i = 0; i < n; i++) dark[i] = gray[i] < 110 ? 1 : 0;

	// Thick strokes only, then drop small isolated blobs (compass roses, bold text).
	// Small pieces close to real walls stay: they are wall stubs between windows, e.g. in a bay.
	const wall = open(dark, w, h, 4, 4);
	{
		const { labels, sizes } = label(wall, w, h);
		const big = new Uint8Array(n);
		for (let i = 0; i < n; i++) big[i] = wall[i] && sizes[labels[i]] > 150 ? 1 : 0;
		const near = dilate(big, w, h, 31, 31);
		const keep = new Set<number>();
		for (let i = 0; i < n; i++) if (wall[i] && (big[i] || (near[i] && sizes[labels[i]] >= 20))) keep.add(labels[i]);
		for (let i = 0; i < n; i++) if (wall[i] && !keep.has(labels[i])) wall[i] = 0;
	}

	// Bridge straight gaps up to ~K px: these are door and window openings.
	const K = 34;
	const hc = close(wall, w, h, K, 1);
	const vc = close(wall, w, h, 1, K);
	let gapMask: Mask = new Uint8Array(n);
	for (let i = 0; i < n; i++) gapMask[i] = (hc[i] || vc[i]) && !wall[i] ? 1 : 0;
	gapMask = open(gapMask, w, h, 2, 2);

	const gaps: Gap[] = [];
	{
		const { labels, sizes } = label(gapMask, w, h);
		const boxes = sizes.map(() => [Infinity, Infinity, -Infinity, -Infinity]);
		for (let i = 0; i < n; i++) {
			const l = labels[i];
			if (!l) continue;
			const x = i % w;
			const y = (i - x) / w;
			const b = boxes[l];
			b[0] = Math.min(b[0], x);
			b[1] = Math.min(b[1], y);
			b[2] = Math.max(b[2], x + 1);
			b[3] = Math.max(b[3], y + 1);
		}
		for (let l = 1; l < sizes.length; l++) {
			if (sizes[l] < 12) continue;
			const [x0, y0, x1, y1] = boxes[l];
			gaps.push({ id: gaps.length + 1, rect: [x0, y0, x1, y1] });
		}
	}

	// Footprint: everything enclosed by walls + openings. Wide openings (patio doors,
	// window bands drawn as thin lines) are bridged with a longer directional closing
	// so the outside does not flood in through them.
	const K2 = 72;
	const hc2 = close(wall, w, h, K2, 1);
	const vc2 = close(wall, w, h, 1, K2);
	// Diagonal walls (bay windows, chamfered corners) need diagonal bridging.
	const d1 = closeLine(wall, w, h, 1, 1, 10);
	const d2 = closeLine(wall, w, h, 1, -1, 10);
	const shell = new Uint8Array(n);
	for (let i = 0; i < n; i++) shell[i] = wall[i] || gapMask[i] || hc2[i] || vc2[i] || d1[i] || d2[i] ? 1 : 0;
	for (const g of gaps) {
		const [x0, y0, x1, y1] = g.rect;
		for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) shell[y * w + x] = 1;
	}
	let fp = fillHoles(close(shell, w, h, 25, 25), w, h);
	fp = open(fp, w, h, 5, 5);

	return {
		w,
		h,
		walls: toRects(wall, w, h),
		gaps,
		floor: toRects(fp, w, h, 2),
		wallThicknessPx: modeThickness(wall, w, h),
	};
}
