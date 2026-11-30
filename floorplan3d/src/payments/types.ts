import type { Order } from '../orders.js';

export interface PaidEvent {
	orderId: string;
	paymentRef: string;
}

export interface PaymentProvider {
	/** Returns the URL to send the customer to. */
	createCheckout(order: Order): Promise<string>;
	/**
	 * Verifies and parses a webhook delivery. Returns the paid order, null for events
	 * that need no action, and throws when the signature is invalid.
	 */
	parseWebhook?(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): PaidEvent | null;
}

export class InvalidSignatureError extends Error {}
