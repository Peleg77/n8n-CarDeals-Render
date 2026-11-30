import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { SceneData } from './scene.js';

const templatePath = fileURLToPath(new URL('../../viewer/template.html', import.meta.url));
let template: string | undefined;

const escapeHtml = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** JSON that is safe to inline inside a <script> element. */
const scriptJson = (v: unknown) =>
	JSON.stringify(v).replace(/</g, '\\u003c');

/** Produces the self-contained viewer page (one HTML file, plan image embedded). */
export function renderViewer(scene: SceneData, thumbJpeg: Buffer): string {
	template ??= readFileSync(templatePath, 'utf8');
	// Function replacers: the payload may contain "$" sequences that String.replace would interpret.
	return template
		.replace('__TITLE__', () => escapeHtml(scene.title))
		.replace('__SCENE__', () => scriptJson(scene))
		.replace('__IMG__', () => thumbJpeg.toString('base64'));
}
