import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

import type { Extracted } from './extract.js';
import { ANALYSIS_FACTOR } from './image.js';

export const FLOOR_TYPES = ['oak', 'walnut', 'tile_light', 'tile_grey', 'carpet'] as const;
export const FURNITURE_TYPES = [
	'bed_double',
	'bed_single',
	'nightstand',
	'wardrobe',
	'sofa',
	'armchair',
	'coffee_table',
	'dining_table',
	'desk',
	'tv_unit',
	'kitchen_counter',
	'hob',
	'fridge',
	'toilet',
	'bathtub',
	'sink',
	'shower',
	'plant',
	'rug',
] as const;
export const FACINGS = ['up', 'down', 'left', 'right'] as const;

const Box = { x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() };

export const AnalysisSchema = z.object({
	is_floor_plan: z.boolean().describe('false if the image is not an architectural floor plan or sketch of one'),
	title: z.string().describe('Short Hebrew title, e.g. "דירת 4 חדרים, קומה שנייה"'),
	summary: z.string().describe('One Hebrew sentence: total area if shown, number of bedrooms and bathrooms'),
	pixels_per_meter: z.number().describe('Scale in this image, measured from dimension labels against the drawn room size'),
	north_degrees: z.number().describe('Compass north, degrees clockwise from image-up. 0 if there is no compass'),
	rooms: z.array(
		z.object({
			name: z.string().describe('Room name in Hebrew'),
			size_label: z.string().describe('Dimensions as printed, in metres, e.g. "5.16 × 3.48 מ׳"; empty if none'),
			...Box,
			floor: z.enum(FLOOR_TYPES),
		}),
	),
	opening_types: z.array(z.object({ id: z.number(), kind: z.enum(['door', 'window', 'not_an_opening']) })),
	extra_windows: z
		.array(z.object(Box))
		.describe('Windows NOT in the detected-openings list, as a segment along the wall centre line'),
	furniture: z.array(
		z.object({
			type: z.enum(FURNITURE_TYPES),
			x: z.number(),
			y: z.number(),
			facing: z.enum(FACINGS),
			width: z.number().describe('metres, side to side as seen from the front'),
			length: z.number().describe('metres, front to back (a bed: head to foot)'),
		}),
	),
	walk_start: z.object({ x: z.number(), y: z.number(), facing: z.enum(FACINGS) }),
});

export type Analysis = z.infer<typeof AnalysisSchema>;

const SYSTEM = `You read architectural floor plans and describe them precisely so a program can rebuild them in 3D.
Walls have already been traced by a separate program; your job is the parts that need understanding: scale, room names, which openings are windows, and a sensible furniture layout.

Rules:
- Every coordinate is in pixels of the image you are given, origin top-left, x to the right, y down.
- pixels_per_meter: pick one or two rooms with printed metric dimensions, measure their drawn interior width in pixels, divide. If only feet/inches are printed, convert. If nothing is printed, assume an interior door opening is 0.85 m wide.
- rooms: one entry per labelled space (include hallways and entrance halls), with the rectangle of its interior. Use tile floors for kitchens, bathrooms and toilets; wood elsewhere.
- opening_types: classify every detected opening id. A window is an opening in an exterior wall, usually drawn as thin parallel lines. A door has a swing arc or leads between rooms.
- extra_windows: windows that the detector missed (no id covers them), as a line segment along the middle of the wall.
- furniture: place what the plan draws (beds, sofas, baths, toilets, sinks, kitchen runs, wardrobes); add a few plausible pieces where a room is empty. Keep every item inside its room and off door swings. "facing" is the direction the front of the item looks toward in the image: a bed's foot, a sofa's seat, a toilet's bowl, the open side of a kitchen counter. Items stand with their back against a wall. Use real-world sizes.
- walk_start: a free spot just inside the front door (or in the hall), facing into the home.
- Room names, title and summary are in Hebrew. Do not invent details the plan contradicts.`;

function describeOpenings(ex: Extracted): string {
	const f = ANALYSIS_FACTOR;
	if (!ex.gaps.length) return 'No openings were detected.';
	return ex.gaps
		.map((g) => `id ${g.id}: x0=${g.rect[0] * f} y0=${g.rect[1] * f} x1=${g.rect[2] * f} y1=${g.rect[3] * f}`)
		.join('\n');
}

export interface AnalyzeOptions {
	model: string;
	apiKey?: string;
}

/** Asks Claude to read the plan. Returns null when the model declines or the output is unusable. */
export async function analyzePlan(png: Buffer, ex: Extracted, opts: AnalyzeOptions): Promise<Analysis | null> {
	const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
	const W = ex.w * ANALYSIS_FACTOR;
	const H = ex.h * ANALYSIS_FACTOR;

	const response = await client.beta.messages.parse({
		model: opts.model,
		max_tokens: 16000,
		betas: ['server-side-fallback-2026-07-01'],
		fallbacks: 'default',
		output_config: { effort: 'high', format: betaZodOutputFormat(AnalysisSchema) },
		system: SYSTEM,
		messages: [
			{
				role: 'user',
				content: [
					{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
					{
						type: 'text',
						text: `The image is ${W} × ${H} px.\n\nDetected openings (gaps between wall segments), as bounding boxes:\n${describeOpenings(ex)}\n\nDescribe this plan.`,
					},
				],
			},
		],
	});

	if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') return null;
	return response.parsed_output ?? null;
}
