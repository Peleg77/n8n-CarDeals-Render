import type { Analysis } from './analyze.js';
import type { Extracted, Rect } from './extract.js';
import { ANALYSIS_FACTOR } from './image.js';

/** Everything the 3D viewer needs. Coordinates are in the extraction frame (px). */
export interface SceneData {
	w: number;
	h: number;
	ppm: number;
	north: number;
	title: string;
	summary: string;
	walls: Rect[];
	floor: Rect[];
	headers: Rect[];
	windows: Rect[];
	rooms: { n: string; s: string; r: Rect; m: string }[];
	furniture: { t: string; x: number; y: number; f: string; w: number; l: number }[];
	start: { x: number; y: number; f: string };
	/** True when the AI step was skipped or failed and only traced geometry is shown. */
	basic: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function inFloor(floor: Rect[], x: number, y: number) {
	return floor.some(([a, b, c, d]) => x >= a && x <= c && y >= b && y <= d);
}

function distToWalls(walls: Rect[], x: number, y: number) {
	let best = Infinity;
	for (const [a, b, c, d] of walls) {
		const dx = Math.max(a - x, 0, x - c);
		const dy = Math.max(b - y, 0, y - d);
		best = Math.min(best, Math.hypot(dx, dy));
	}
	return best;
}

/** The floor point farthest from any wall: a safe place to stand. */
function openestPoint(ex: Extracted) {
	let best = { x: ex.w / 2, y: ex.h / 2, d: -1 };
	for (let y = 0; y < ex.h; y += 4)
		for (let x = 0; x < ex.w; x += 4) {
			if (!inFloor(ex.floor, x, y)) continue;
			const d = distToWalls(ex.walls, x, y);
			if (d > best.d) best = { x, y, d };
		}
	return best;
}

function segFromGap([x0, y0, x1, y1]: Rect): Rect {
	if (x1 - x0 >= y1 - y0) {
		const cy = (y0 + y1) / 2;
		return [x0, cy, x1, cy];
	}
	const cx = (x0 + x1) / 2;
	return [cx, y0, cx, y1];
}

function overlapsSegment(r: Rect, s: Rect, pad: number) {
	const [a, b, c, d] = r;
	const steps = 12;
	for (let i = 0; i <= steps; i++) {
		const x = s[0] + ((s[2] - s[0]) * i) / steps;
		const y = s[1] + ((s[3] - s[1]) * i) / steps;
		if (x >= a - pad && x <= c + pad && y >= b - pad && y <= d + pad) return true;
	}
	return false;
}

export function buildScene(ex: Extracted, an: Analysis | null): SceneData {
	const f = 1 / ANALYSIS_FACTOR;
	const sc = (v: number, max: number) => clamp(v * f, 0, max);
	const xs = ex.floor.flatMap((r) => [r[0], r[2]]);
	const ys = ex.floor.flatMap((r) => [r[1], r[3]]);
	const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1);

	// Fallback scale: the typical opening is a ~0.9 m door; without openings, walls are ~0.25 m thick.
	const lengths = ex.gaps.map((g) => Math.max(g.rect[2] - g.rect[0], g.rect[3] - g.rect[1])).sort((a, b) => a - b);
	const guess = lengths.length >= 3 ? lengths[lengths.length >> 1] / 0.9 : ex.wallThicknessPx / 0.25;
	let ppm = clamp(guess, span / 40, span / 5);
	if (an && an.pixels_per_meter > 0) {
		const candidate = an.pixels_per_meter * f;
		const metres = span / candidate;
		if (metres >= 4 && metres <= 60) ppm = candidate;
	}

	const windows: Rect[] = [];
	const kinds = new Map((an?.opening_types ?? []).map((o) => [o.id, o.kind]));
	for (const g of ex.gaps) if (kinds.get(g.id) === 'window') windows.push(segFromGap(g.rect));
	for (const s of an?.extra_windows ?? []) {
		const seg: Rect = [sc(s.x0, ex.w), sc(s.y0, ex.h), sc(s.x1, ex.w), sc(s.y1, ex.h)];
		if (Math.hypot(seg[2] - seg[0], seg[3] - seg[1]) >= 0.4 * ppm) windows.push(seg);
	}
	const pad = 0.15 * ppm;
	const headers = ex.gaps
		.filter((g) => kinds.get(g.id) !== 'window' && !windows.some((s) => overlapsSegment(g.rect, s, pad)))
		.map((g) => g.rect);

	const rooms = (an?.rooms ?? [])
		.map((r) => {
			const rect: Rect = [sc(r.x0, ex.w), sc(r.y0, ex.h), sc(r.x1, ex.w), sc(r.y1, ex.h)];
			if (rect[2] < rect[0]) [rect[0], rect[2]] = [rect[2], rect[0]];
			if (rect[3] < rect[1]) [rect[1], rect[3]] = [rect[3], rect[1]];
			return { n: r.name.slice(0, 40), s: r.size_label.slice(0, 40), r: rect, m: r.floor };
		})
		.filter((r) => r.r[2] - r.r[0] > 0.6 * ppm && r.r[3] - r.r[1] > 0.6 * ppm);

	const furniture = (an?.furniture ?? [])
		.map((it) => ({
			t: it.type,
			x: sc(it.x, ex.w),
			y: sc(it.y, ex.h),
			f: it.facing,
			w: clamp(it.width, 0.2, 6),
			l: clamp(it.length, 0.2, 6),
		}))
		.filter((it) => inFloor(ex.floor, it.x, it.y))
		.slice(0, 120);

	let start: SceneData['start'];
	const ws = an?.walk_start;
	const sx = ws ? ws.x * f : -1;
	const sy = ws ? ws.y * f : -1;
	if (ws && inFloor(ex.floor, sx, sy) && distToWalls(ex.walls, sx, sy) > 0.3 * ppm) {
		start = { x: sx, y: sy, f: ws.facing };
	} else {
		const p = openestPoint(ex);
		start = { x: p.x, y: p.y, f: 'up' };
	}

	return {
		w: ex.w,
		h: ex.h,
		ppm,
		north: an ? ((an.north_degrees % 360) + 360) % 360 : 0,
		title: (an?.title || 'הבית שלכם בתלת-ממד').slice(0, 80),
		summary: (an?.summary || 'נבנה אוטומטית מתוך השרטוט שהועלה.').slice(0, 200),
		walls: ex.walls,
		floor: ex.floor,
		headers,
		windows,
		rooms,
		furniture,
		start,
		basic: !an,
	};
}
