import { type Analysis, analyzePlan } from './analyze.js';
import { extractGeometry } from './extract.js';
import { prepareImage } from './image.js';
import { renderViewer } from './render.js';
import { buildScene } from './scene.js';

export interface ProcessOptions {
	/** Claude model id. Leave apiKey unset to use the SDK's default credential lookup. */
	model: string;
	apiKey?: string;
	/** Skip the AI step entirely (walls and openings only). */
	skipAnalysis?: boolean;
	/** Use this analysis instead of calling the API (examples and tests). */
	analysis?: Analysis | null;
	log?: (msg: string) => void;
}

export class NotAFloorPlanError extends Error {}

export interface ProcessResult {
	html: string;
	basic: boolean;
}

export async function processPlan(image: Buffer, opts: ProcessOptions): Promise<ProcessResult> {
	const log = opts.log ?? (() => {});
	const img = await prepareImage(image);
	const ex = extractGeometry(img.gray, img.w, img.h);
	log(`extracted ${ex.walls.length} wall rects, ${ex.gaps.length} openings, ${ex.floor.length} floor rects`);
	if (ex.walls.length < 4 || ex.floor.length === 0) throw new NotAFloorPlanError('no walls found');

	let analysis: Analysis | null = opts.analysis ?? null;
	if (analysis === null && opts.analysis === undefined && !opts.skipAnalysis) {
		try {
			analysis = await analyzePlan(img.analysisPng, ex, { model: opts.model, apiKey: opts.apiKey });
			log(analysis ? `analysis: ${analysis.rooms.length} rooms, ${analysis.furniture.length} items` : 'analysis declined');
		} catch (err) {
			// The traced geometry is still worth delivering; the page says it is the basic version.
			log(`analysis failed: ${err instanceof Error ? err.message : String(err)}`);
			analysis = null;
		}
	}
	if (analysis && !analysis.is_floor_plan) throw new NotAFloorPlanError('model says this is not a floor plan');

	const scene = buildScene(ex, analysis);
	return { html: renderViewer(scene, img.thumbJpeg), basic: scene.basic };
}
