import { config } from '../config.js';
import { lemonSqueezyProvider } from './lemonsqueezy.js';
import { mockProvider } from './mock.js';
import type { PaymentProvider } from './types.js';

export function getProvider(): PaymentProvider {
	return config.provider === 'lemonsqueezy' ? lemonSqueezyProvider : mockProvider;
}

export * from './types.js';
