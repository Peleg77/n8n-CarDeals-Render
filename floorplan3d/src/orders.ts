import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { config } from './config.js';

export type OrderStatus = 'awaiting_payment' | 'paid' | 'processing' | 'done' | 'failed';

export interface Order {
	id: string;
	status: OrderStatus;
	createdAt: string;
	email?: string;
	paidAt?: string;
	paymentRef?: string;
	finishedAt?: string;
	/** Set when status is failed. */
	error?: 'not_a_plan' | 'internal';
	/** True when only walls/openings could be produced. */
	basic?: boolean;
}

const dirs = {
	orders: path.join(config.dataDir, 'orders'),
	uploads: path.join(config.dataDir, 'uploads'),
	results: path.join(config.dataDir, 'results'),
};

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const isOrderId = (id: string) => ID_RE.test(id);

export async function initStore() {
	await Promise.all(Object.values(dirs).map((d) => mkdir(d, { recursive: true })));
}

async function writeAtomic(file: string, data: string | Buffer) {
	const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
	await writeFile(tmp, data);
	await rename(tmp, file);
}

const orderFile = (id: string) => path.join(dirs.orders, `${id}.json`);
export const uploadFile = (id: string) => path.join(dirs.uploads, `${id}.img`);
export const resultFile = (id: string) => path.join(dirs.results, `${id}.html`);

export async function createOrder(image: Buffer, email?: string): Promise<Order> {
	const order: Order = {
		id: randomBytes(16).toString('base64url'),
		status: 'awaiting_payment',
		createdAt: new Date().toISOString(),
		...(email ? { email } : {}),
	};
	await writeAtomic(uploadFile(order.id), image);
	await writeAtomic(orderFile(order.id), JSON.stringify(order, null, 1));
	return order;
}

export async function getOrder(id: string): Promise<Order | null> {
	if (!isOrderId(id)) return null;
	try {
		return JSON.parse(await readFile(orderFile(id), 'utf8')) as Order;
	} catch {
		return null;
	}
}

// Serialise updates per order so concurrent webhook retries cannot interleave.
const locks = new Map<string, Promise<unknown>>();
export async function updateOrder(id: string, fn: (o: Order) => Order | null): Promise<Order | null> {
	const prev = locks.get(id) ?? Promise.resolve();
	const run = prev.then(async () => {
		const cur = await getOrder(id);
		if (!cur) return null;
		const next = fn(cur);
		if (next && next !== cur) await writeAtomic(orderFile(id), JSON.stringify(next, null, 1));
		return next ?? cur;
	});
	const settled = run.catch(() => {});
	locks.set(id, settled);
	try {
		return await run;
	} finally {
		if (locks.get(id) === settled) locks.delete(id);
	}
}

export async function saveResult(id: string, html: string) {
	await writeAtomic(resultFile(id), html);
}

export async function listOrders(): Promise<Order[]> {
	const files = await readdir(dirs.orders);
	const out: Order[] = [];
	for (const f of files) {
		if (!f.endsWith('.json')) continue;
		const o = await getOrder(f.slice(0, -5));
		if (o) out.push(o);
	}
	return out;
}
