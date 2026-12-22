import type { Cart } from "../shopify/types.ts";
import { evaluateOffers, FREE_DELIVERY_THRESHOLD, cartValuesPaise } from "../../utils/offers.ts";
import { getCartIssues } from "../../utils/cart-health.ts";
import { paiseFromAmount } from "../../utils/money.ts";
import type { AuthoritativeCartPricing } from "./types.ts";

/**
 * Standard shipping charge in paise when post-offer total is below FREE_DELIVERY_THRESHOLD (₹699).
 * Matches Shopify's "Expected Delivery" shipping zone rate (₹45).
 */
export const STANDARD_SHIPPING_PAISE = 4500;

export class CheckoutPricingError extends Error {
  public issues: ReturnType<typeof getCartIssues>;
  constructor(message: string, issues: ReturnType<typeof getCartIssues> = []) {
    super(message);
    this.name = "CheckoutPricingError";
    this.issues = issues;
  }
}

/**
 * Computes authoritative checkout totals directly from Shopify's live Cart response.
 * Browser-submitted prices, discounts, or totals are never accepted.
 */
export function calculateAuthoritativePricing(cart: Cart | null): AuthoritativeCartPricing {
  if (!cart || !cart.lines.edges.length) {
    throw new CheckoutPricingError("Your cart is empty.");
  }

  const issues = getCartIssues(cart);
  if (issues.length > 0) {
    throw new CheckoutPricingError(issues[0].message, issues);
  }

  const offer = evaluateOffers(cart);
  const { subtotal: subtotalPaise } = cartValuesPaise(cart);
  if (subtotalPaise <= 0) {
    throw new CheckoutPricingError("Cart subtotal must be greater than zero.");
  }

  const discountPaise = Math.min(subtotalPaise, Math.max(0, offer.savingPaise));
  const afterDiscountPaise = Math.max(0, subtotalPaise - discountPaise);
  const freeShippingThresholdPaise = FREE_DELIVERY_THRESHOLD * 100;
  const freeShipping = afterDiscountPaise >= freeShippingThresholdPaise;
  const shippingPaise = freeShipping ? 0 : STANDARD_SHIPPING_PAISE;
  const totalPaise = afterDiscountPaise + shippingPaise;

  const lineItems = cart.lines.edges.map(({ node: line }) => {
    const lineSubtotalPaise =
      paiseFromAmount(line.cost.subtotalAmount?.amount ?? line.cost.totalAmount?.amount) ?? 0;
    const unitPricePaise =
      line.quantity > 0 ? Math.round(lineSubtotalPaise / line.quantity) : 0;

    return {
      variantId: line.merchandise.id,
      productTitle: line.merchandise.product.title,
      variantTitle: line.merchandise.title,
      quantity: line.quantity,
      unitPricePaise,
      lineSubtotalPaise,
    };
  });

  return {
    subtotalPaise,
    discountPaise,
    offerPercent: offer.active?.percent ?? null,
    offerTitle: offer.active ? `${offer.active.percent}% Order Offer` : null,
    afterDiscountPaise,
    shippingPaise,
    shippingTitle: freeShipping ? "Free Delivery" : "Expected Delivery",
    totalPaise,
    currency: "INR",
    lineItems,
  };
}
