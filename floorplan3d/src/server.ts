import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';

import { assertConfig, config } from './config.js';
import { createOrder, getOrder, initStore, isOrderId, resultFile } from './orders.js';
import { InvalidSignatureError, getProvider } from './payments/index.js';
import { AnalysisSchema } from './pipeline/analyze.js';
import { assertImage } from './pipeline/image.js';
import { processPlan } from './pipeline/index.js';
import { markPaid, resumePending } from './worker.js';

assertConfig();
await initStore();

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const provider = getProvider();
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((_req, res, next) => {
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Referrer-Policy', 'same-origin');
	next();
});

// ---------- webhooks (raw body, before any JSON parsing) ----------
app.post('/api/webhooks/payment', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
	if (!provider.parseWebhook) {
		res.status(404).end();
		return;
	}
	try {
		const ev = provider.parseWebhook(req.body as Buffer, req.headers);
		if (ev && isOrderId(ev.orderId)) await markPaid(ev.orderId, ev.paymentRef);
		res.json({ ok: true });
	} catch (err) {
		if (err instanceof InvalidSignatureError) {
			res.status(401).json({ error: 'bad signature' });
			return;
		}
		console.error('webhook error', err);
		res.status(500).json({ error: 'webhook failed' });
	}
});

app.use(express.static(root('public'), { extensions: ['html'], maxAge: '1h' }));

// ---------- simple per-IP rate limit for uploads ----------
const hits = new Map<string, number[]>();
function rateLimit(req: Request, res: Response, next: NextFunction) {
	const now = Date.now();
	const key = req.ip ?? 'unknown';
	const recent = (hits.get(key) ?? []).filter((t) => now - t < 60 * 60 * 1000);
	if (recent.length >= 20) {
		res.status(429).json({ error: 'יותר מדי ניסיונות. נסו שוב בעוד שעה.' });
		return;
	}
	recent.push(now);
	hits.set(key, recent);
	next();
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

app.post('/api/orders', rateLimit, (req, res) => {
	upload.single('plan')(req, res, async (err: unknown) => {
		try {
			if (err) {
				const tooBig = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE';
				res.status(400).json({ error: tooBig ? 'הקובץ גדול מ-15MB.' : 'ההעלאה נכשלה. נסו שוב.' });
				return;
			}
			if (!req.file) {
				res.status(400).json({ error: 'בחרו תמונה של השרטוט.' });
				return;
			}
			const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
			if (email && !EMAIL_RE.test(email)) {
				res.status(400).json({ error: 'כתובת המייל לא תקינה.' });
				return;
			}
			try {
				await assertImage(req.file.buffer);
			} catch {
				res.status(400).json({ error: 'זה לא נראה כמו קובץ תמונה (JPG, PNG או WEBP) בגודל סביר.' });
				return;
			}
			const order = await createOrder(req.file.buffer, email || undefined);
			const checkoutUrl = await provider.createCheckout(order);
			res.json({ orderId: order.id, checkoutUrl });
		} catch (e) {
			console.error('create order failed', e);
			res.status(500).json({ error: 'משהו השתבש אצלנו. נסו שוב בעוד רגע.' });
		}
	});
});

app.get('/api/orders/:id', async (req, res) => {
	const order = await getOrder(req.params.id);
	if (!order) {
		res.status(404).json({ error: 'not found' });
		return;
	}
	res.setHeader('Cache-Control', 'no-store');
	res.json({
		status: order.status,
		error: order.error ?? null,
		basic: order.basic ?? false,
		viewUrl: order.status === 'done' ? `/view/${order.id}` : null,
		downloadUrl: order.status === 'done' ? `/download/${order.id}` : null,
		contactEmail: config.contactEmail || null,
	});
});

app.get('/order/:id', (_req, res) => res.sendFile(root('public/order.html')));

async function sendResult(req: Request, res: Response, download: boolean) {
	const id = String(req.params.id);
	const order = await getOrder(id);
	if (!order || order.status !== 'done') {
		res.status(404).send('Not found');
		return;
	}
	res.setHeader('Content-Type', 'text/html; charset=utf-8');
	res.setHeader('X-Robots-Tag', 'noindex');
	res.setHeader('Cache-Control', 'private, max-age=300');
	if (download) res.setHeader('Content-Disposition', 'attachment; filename="home-3d.html"');
	res.send(await readFile(resultFile(id), 'utf8'));
}
app.get('/view/:id', (req, res) => sendResult(req, res, false));
app.get('/download/:id', (req, res) => sendResult(req, res, true));

// ---------- example model, built once from the bundled sample ----------
let example: Promise<string> | undefined;
app.get('/example', async (_req, res) => {
	example ??= (async () => {
		const analysis = AnalysisSchema.parse(JSON.parse(await readFile(root('examples/sample-analysis.json'), 'utf8')));
		const image = await readFile(root('examples/sample-plan.jpg'));
		return (await processPlan(image, { model: config.model, analysis })).html;
	})();
	try {
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		res.send(await example);
	} catch (e) {
		example = undefined;
		console.error('example failed', e);
		res.status(500).send('Example unavailable');
	}
});

// ---------- development-only payment page ----------
if (config.provider === 'mock') {
	app.get('/mock-pay/:id', async (req, res) => {
		const order = await getOrder(req.params.id);
		if (!order) {
			res.status(404).send('Not found');
			return;
		}
		res.send(`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>תשלום לדוגמה</title><body style="font:16px system-ui;max-width:420px;margin:15vh auto;padding:0 16px">
<h1>תשלום לדוגמה</h1><p>זה מסך בדיקה. בסביבת ייצור הלקוח יגיע כאן לדף התשלום של ספק הסליקה.</p>
<form method="post"><button style="font:inherit;padding:12px 20px;background:#ffe600;border:1px solid #151514;border-radius:8px;cursor:pointer">שלם ${config.priceLabel} (בדיקה)</button></form></body></html>`);
	});
	app.post('/mock-pay/:id', async (req, res) => {
		const id = req.params.id;
		if (!(await getOrder(id))) {
			res.status(404).send('Not found');
			return;
		}
		await markPaid(id, 'mock');
		res.redirect(303, `/order/${id}`);
	});
}

app.get('/api/config', (_req, res) => res.json({ price: config.priceLabel, contactEmail: config.contactEmail || null }));

app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.listen(config.port, () => {
	console.log(`floorplan3d listening on ${config.publicUrl} (payments: ${config.provider}, model: ${config.model})`);
	resumePending().catch((e) => console.error('resume failed', e));
});
