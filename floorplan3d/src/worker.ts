import { readFile } from 'node:fs/promises';

import { config } from './config.js';
import { getOrder, listOrders, saveResult, updateOrder, uploadFile } from './orders.js';
import { NotAFloorPlanError, processPlan } from './pipeline/index.js';

const queue: string[] = [];
const queued = new Set<string>();
let running = 0;

const log = (id: string, msg: string) => console.log(`[order ${id.slice(0, 6)}] ${msg}`);

/** Marks an order paid (idempotent) and queues it for processing. */
export async function markPaid(id: string, paymentRef: string) {
	const order = await updateOrder(id, (o) =>
		o.status === 'awaiting_payment' ? { ...o, status: 'paid', paidAt: new Date().toISOString(), paymentRef } : o,
	);
	if (order && order.status === 'paid') enqueue(id);
	return order;
}

export function enqueue(id: string) {
	if (queued.has(id)) return;
	queued.add(id);
	queue.push(id);
	pump();
}

function pump() {
	while (running < config.workerConcurrency && queue.length) {
		const id = queue.shift() as string;
		running++;
		run(id)
			.catch((err) => log(id, `worker crashed: ${err instanceof Error ? err.stack : String(err)}`))
			.finally(() => {
				running--;
				queued.delete(id);
				pump();
			});
	}
}

async function run(id: string) {
	const order = await getOrder(id);
	if (!order || (order.status !== 'paid' && order.status !== 'processing')) return;
	await updateOrder(id, (o) => ({ ...o, status: 'processing' }));
	const started = Date.now();
	try {
		const image = await readFile(uploadFile(id));
		const result = await processPlan(image, { model: config.model, log: (m) => log(id, m) });
		await saveResult(id, result.html);
		await updateOrder(id, (o) => ({ ...o, status: 'done', basic: result.basic, finishedAt: new Date().toISOString() }));
		log(id, `done in ${((Date.now() - started) / 1000).toFixed(1)}s${result.basic ? ' (basic)' : ''}`);
	} catch (err) {
		const notPlan = err instanceof NotAFloorPlanError;
		log(id, `failed: ${err instanceof Error ? err.message : String(err)}`);
		await updateOrder(id, (o) => ({
			...o,
			status: 'failed',
			error: notPlan ? 'not_a_plan' : 'internal',
			finishedAt: new Date().toISOString(),
		}));
	}
}

/** Re-queues work that was paid for but interrupted by a restart. */
export async function resumePending() {
	for (const o of await listOrders()) if (o.status === 'paid' || o.status === 'processing') enqueue(o.id);
}
