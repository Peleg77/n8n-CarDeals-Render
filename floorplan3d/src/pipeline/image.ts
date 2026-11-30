import sharp from 'sharp';

import { EXTRACT_SIZE } from './extract.js';

export interface PreparedImage {
	/** Size of the extraction frame (longest side = EXTRACT_SIZE). All scene coordinates use it. */
	w: number;
	h: number;
	/** Grayscale pixels in the extraction frame. */
	gray: Uint8Array;
	/** JPEG in the extraction frame, embedded in the viewer as the source-plan minimap. */
	thumbJpeg: Buffer;
	/** PNG at exactly 2x the extraction frame, sent to Claude so dimension labels stay readable. */
	analysisPng: Buffer;
}

export const ANALYSIS_FACTOR = 2;

/** Rejects anything that is not a decodable raster image. */
export async function assertImage(buf: Buffer): Promise<void> {
	const meta = await sharp(buf).metadata();
	if (!meta.width || !meta.height) throw new Error('not an image');
	if (meta.width < 200 || meta.height < 200) throw new Error('image too small');
}

export async function prepareImage(input: Buffer): Promise<PreparedImage> {
	// Apply EXIF rotation and drop transparency onto white before measuring.
	const base = await sharp(input).rotate().flatten({ background: '#ffffff' }).toBuffer();
	const meta = await sharp(base).metadata();
	const w0 = meta.width ?? 0;
	const h0 = meta.height ?? 0;
	if (!w0 || !h0) throw new Error('unreadable image');
	const scale = EXTRACT_SIZE / Math.max(w0, h0);
	const w = Math.max(1, Math.round(w0 * scale));
	const h = Math.max(1, Math.round(h0 * scale));

	const fitted = sharp(base).resize({ width: w, height: h, fit: 'fill' });
	const gray = await fitted.clone().grayscale().raw().toBuffer();
	const thumbJpeg = await fitted.clone().jpeg({ quality: 80 }).toBuffer();
	const analysisPng = await sharp(base)
		.resize({ width: w * ANALYSIS_FACTOR, height: h * ANALYSIS_FACTOR, fit: 'fill' })
		.png()
		.toBuffer();

	return { w, h, gray: new Uint8Array(gray.buffer, gray.byteOffset, gray.length), thumbJpeg, analysisPng };
}
