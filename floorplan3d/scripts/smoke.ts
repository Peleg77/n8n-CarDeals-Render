/**
 * Offline check of the pipeline: runs the sample plan through extraction, the stored
 * example analysis and the viewer renderer, plus the no-AI fallback. No API calls.
 * Usage: pnpm smoke [out-dir]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { AnalysisSchema } from '../src/pipeline/analyze.js';
import { processPlan } from '../src/pipeline/index.js';

const out = process.argv[2] ?? 'tmp';
mkdirSync(out, { recursive: true });
const img = readFileSync('examples/sample-plan.jpg');
const analysis = AnalysisSchema.parse(JSON.parse(readFileSync('examples/sample-analysis.json', 'utf8')));

const full = await processPlan(img, { model: 'unused', analysis, log: console.log });
writeFileSync(`${out}/sample-full.html`, full.html);
const basic = await processPlan(img, { model: 'unused', skipAnalysis: true, log: console.log });
writeFileSync(`${out}/sample-basic.html`, basic.html);
console.log(`ok: full ${full.html.length} bytes (basic=${full.basic}), basic ${basic.html.length} bytes (basic=${basic.basic})`);
