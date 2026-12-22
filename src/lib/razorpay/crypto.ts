import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Generates a unique, human-readable internal checkout reference.
 * Example: RCH-M4K9X2-A7F3C1B0
 */
export function generateCheckoutRef(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = randomBytes(4).toString("hex").toUpperCase();
  return `RCH-${ts}-${rand}`;
}

function safeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex.trim().toLowerCase(), "utf8");
  const b = Buffer.from(bHex.trim().toLowerCase(), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Verifies Razorpay Standard Checkout callback signature:
 * HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyCheckoutSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  keySecret: string | undefined;
}): boolean {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature, keySecret } = params;
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature || !keySecret) {
    return false;
  }
  const payload = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expected = createHmac("sha256", keySecret).update(payload, "utf8").digest("hex");
  return safeHexEqual(expected, razorpaySignature);
}

/**
 * Verifies Razorpay Webhook signature against the raw HTTP request body:
 * HMAC-SHA256(rawBody, RAZORPAY_WEBHOOK_SECRET)
 */
export function verifyWebhookSignature(params: {
  rawBody: string;
  signature: string | null | undefined;
  webhookSecret: string | undefined;
}): boolean {
  const { rawBody, signature, webhookSecret } = params;
  if (!rawBody || !signature || !webhookSecret) {
    return false;
  }
  const expected = createHmac("sha256", webhookSecret).update(rawBody, "utf8").digest("hex");
  return safeHexEqual(expected, signature);
}
