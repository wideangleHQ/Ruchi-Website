/**
 * Temporary checkout routing configuration.
 *
 * Defaults to `true` (Shopify-hosted checkout via `cart.checkoutUrl`) as a temporary
 * production workaround while Shopify Admin DraftOrder/Order scopes and Razorpay
 * merchant website checks are completed.
 *
 * Set `SHOPIFY_HOSTED_CHECKOUT=false` in environment variables to restore the
 * custom Razorpay Standard Checkout flow on `/checkout`.
 */
export function isShopifyHostedCheckoutEnabled(): boolean {
  const raw = (process.env.SHOPIFY_HOSTED_CHECKOUT ?? "true").trim().toLowerCase();
  return raw !== "false";
}

export function isValidShopifyCheckoutUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}
