import { config } from '../config.js';
import type { PaymentProvider } from './types.js';

/** Development provider: "checkout" is a local page with a pay button. Refused in production. */
export const mockProvider: PaymentProvider = {
	async createCheckout(order) {
		return `${config.publicUrl}/mock-pay/${order.id}`;
	},
};
