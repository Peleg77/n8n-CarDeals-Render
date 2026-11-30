import path from 'node:path';

const env = process.env;

export type ProviderName = 'mock' | 'lemonsqueezy';

function provider(): ProviderName {
	const p = (env.PAYMENT_PROVIDER ?? 'mock').toLowerCase();
	if (p !== 'mock' && p !== 'lemonsqueezy') throw new Error(`Unknown PAYMENT_PROVIDER "${p}"`);
	return p;
}

const port = Number(env.PORT ?? 3000);

export const config = {
	port,
	publicUrl: (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
	dataDir: path.resolve(env.DATA_DIR ?? 'data'),
	production: env.NODE_ENV === 'production',
	model: env.CLAUDE_MODEL ?? 'claude-opus-5-5',
	priceLabel: env.PRICE_LABEL ?? '29 ₪',
	contactEmail: env.CONTACT_EMAIL ?? '',
	provider: provider(),
	workerConcurrency: Math.max(1, Number(env.WORKER_CONCURRENCY ?? 2)),
	lemonsqueezy: {
		apiKey: env.LEMONSQUEEZY_API_KEY ?? '',
		storeId: env.LEMONSQUEEZY_STORE_ID ?? '',
		variantId: env.LEMONSQUEEZY_VARIANT_ID ?? '',
		webhookSecret: env.LEMONSQUEEZY_WEBHOOK_SECRET ?? '',
	},
};

export function assertConfig() {
	if (config.provider === 'mock' && config.production && env.ALLOW_MOCK_PAYMENTS !== 'true') {
		throw new Error('PAYMENT_PROVIDER=mock lets anyone order for free. Configure a real provider for production.');
	}
	if (config.provider === 'lemonsqueezy') {
		for (const [k, v] of Object.entries(config.lemonsqueezy)) {
			if (!v) throw new Error(`Missing LEMONSQUEEZY_${k.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`);
		}
	}
}
