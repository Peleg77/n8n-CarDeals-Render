import { createHmac, timingSafeEqual } from 'node:crypto';

import { config } from '../config.js';
import { InvalidSignatureError, type PaymentProvider } from './types.js';

const API = 'https://api.lemonsqueezy.com/v1';

/**
 * Lemon Squeezy acts as merchant of record (handles VAT and card processing),
 * which lets an Israeli seller take international card payments without Stripe.
 */
export const lemonSqueezyProvider: PaymentProvider = {
	async createCheckout(order) {
		const ls = config.lemonsqueezy;
		const res = await fetch(`${API}/checkouts`, {
			method: 'POST',
			headers: {
				Accept: 'application/vnd.api+json',
				'Content-Type': 'application/vnd.api+json',
				Authorization: `Bearer ${ls.apiKey}`,
			},
			body: JSON.stringify({
				data: {
					type: 'checkouts',
					attributes: {
						checkout_data: { ...(order.email ? { email: order.email } : {}), custom: { order_id: order.id } },
						product_options: { redirect_url: `${config.publicUrl}/order/${order.id}` },
					},
					relationships: {
						store: { data: { type: 'stores', id: ls.storeId } },
						variant: { data: { type: 'variants', id: ls.variantId } },
					},
				},
			}),
		});
		if (!res.ok) throw new Error(`Lemon Squeezy checkout failed: ${res.status} ${await res.text()}`);
		const json = (await res.json()) as { data?: { attributes?: { url?: string } } };
		const url = json.data?.attributes?.url;
		if (!url) throw new Error('Lemon Squeezy returned no checkout URL');
		return url;
	},

	parseWebhook(rawBody, headers) {
		const sig = headers['x-signature'];
		const given = Buffer.from(typeof sig === 'string' ? sig : '', 'hex');
		const expected = createHmac('sha256', config.lemonsqueezy.webhookSecret).update(rawBody).digest();
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new InvalidSignatureError();

		const body = JSON.parse(rawBody.toString('utf8')) as {
			meta?: { event_name?: string; custom_data?: { order_id?: string } };
			data?: { id?: string; attributes?: { status?: string } };
		};
		if (body.meta?.event_name !== 'order_created') return null;
		if (body.data?.attributes?.status !== 'paid') return null;
		const orderId = body.meta.custom_data?.order_id;
		if (!orderId) return null;
		return { orderId, paymentRef: `ls:${body.data.id ?? ''}` };
	},
};
