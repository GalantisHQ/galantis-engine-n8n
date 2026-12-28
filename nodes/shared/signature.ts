import { createHmac, timingSafeEqual } from 'crypto';

/** How many seconds may lie between the signature and now. */
const TOLERANCE = 300;

/**
 * Whether the call comes from Galantis Engine: `Galantis-Signature` holds `t=<seconds>,v1=<hex>`,
 * the HMAC-SHA256 of `<t>.<delivery id>.<raw body>` with the secret of the endpoint. A second `v1`
 * stands there while a new secret takes the place of an old one, and one that fits is enough.
 */
export function isSigned(
	rawBody: Buffer | string,
	signature: string | undefined,
	deliveryId: string | undefined,
	secret: string,
	now = Date.now(),
): boolean {
	if (!signature || !deliveryId || !secret) return false;
	const parts = signature.split(',').map((part) => part.trim());
	const times = parts.filter((part) => /^t=\d{1,12}$/.test(part)).map((part) => part.slice(2));
	const signatures = parts
		.filter((part) => /^v1=[0-9a-f]{64}$/.test(part))
		.map((part) => part.slice(3));
	const [time] = times;
	if (time === undefined || times.length !== 1) return false;
	if (Math.abs(Math.floor(now / 1000) - Number(time)) > TOLERANCE) return false;

	const expected = createHmac('sha256', secret)
		.update(`${time}.${deliveryId}.`)
		.update(rawBody)
		.digest();
	// Each in constant time, and all of them: how long it takes says nothing about what would fit.
	return signatures.filter((one) => timingSafeEqual(Buffer.from(one, 'hex'), expected)).length > 0;
}
