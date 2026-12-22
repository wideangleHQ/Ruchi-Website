import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  generateCheckoutRef,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from "./crypto.ts";
import {
  calculateAuthoritativePricing,
  CheckoutPricingError,
  STANDARD_SHIPPING_PAISE,
} from "./pricing.ts";
import {
  isShopifyHostedCheckoutEnabled,
  isValidShopifyCheckoutUrl,
} from "./checkout-config.ts";
import type { Cart } from "../shopify/types.ts";

function makeCart(amountRupees: number, opts?: { available?: boolean; qty?: number; stock?: number }): Cart {
  const qty = opts?.qty ?? 1;
  const available = opts?.available ?? true;
  const stock = opts?.stock ?? 10;
  return {
    id: "gid://shopify/Cart/test-cart",
    checkoutUrl: "https://kbvhs0-iu.myshopify.com/checkouts/test",
    totalQuantity: qty,
    cost: {
      subtotalAmount: { amount: amountRupees.toFixed(2), currencyCode: "INR" },
      totalAmount: { amount: amountRupees.toFixed(2), currencyCode: "INR" },
      totalTaxAmount: null,
    },
    lines: {
      edges: [
        {
          node: {
            id: "gid://shopify/CartLine/1",
            quantity: qty,
            cost: {
              subtotalAmount: { amount: amountRupees.toFixed(2), currencyCode: "INR" },
              totalAmount: { amount: amountRupees.toFixed(2), currencyCode: "INR" },
            },
            merchandise: {
              id: "gid://shopify/ProductVariant/12345",
              title: "250 g",
              availableForSale: available,
              currentlyNotInStock: !available,
              quantityAvailable: stock,
              selectedOptions: [{ name: "Pack Size", value: "250 g" }],
              product: {
                id: "gid://shopify/Product/1",
                handle: "ruchi-turmeric-powder",
                title: "RUCHI Turmeric Powder",
                productType: "Basic Spices",
                featuredImage: null,
              },
            },
          },
        },
      ],
    },
  };
}

test("generateCheckoutRef produces unique RCH-prefixed references", () => {
  const a = generateCheckoutRef();
  const b = generateCheckoutRef();
  assert.match(a, /^RCH-[A-Z0-9]+-[A-F0-9]{8}$/);
  assert.notEqual(a, b);
});

test("verifyCheckoutSignature validates authentic HMAC-SHA256 and rejects tampering", () => {
  const secret = "rzp_test_secret_123";
  const orderId = "order_ABC123";
  const paymentId = "pay_XYZ789";
  const validSig = createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  assert.equal(
    verifyCheckoutSignature({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: validSig,
      keySecret: secret,
    }),
    true
  );

  // Tampered order ID
  assert.equal(
    verifyCheckoutSignature({
      razorpayOrderId: "order_TAMPERED",
      razorpayPaymentId: paymentId,
      razorpaySignature: validSig,
      keySecret: secret,
    }),
    false
  );

  // Tampered payment ID
  assert.equal(
    verifyCheckoutSignature({
      razorpayOrderId: orderId,
      razorpayPaymentId: "pay_TAMPERED",
      razorpaySignature: validSig,
      keySecret: secret,
    }),
    false
  );

  // Missing secret
  assert.equal(
    verifyCheckoutSignature({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: validSig,
      keySecret: undefined,
    }),
    false
  );
});

test("verifyWebhookSignature validates raw body and fails closed on invalid/missing secret", () => {
  const secret = "whsec_test_987";
  const rawBody = JSON.stringify({ event: "order.paid", payload: { order: { entity: { id: "order_1" } } } });
  const sig = createHmac("sha256", secret).update(rawBody).digest("hex");

  assert.equal(verifyWebhookSignature({ rawBody, signature: sig, webhookSecret: secret }), true);
  // Altered whitespace invalidates signature
  assert.equal(
    verifyWebhookSignature({ rawBody: rawBody + " ", signature: sig, webhookSecret: secret }),
    false
  );
  // Missing webhook secret fails closed
  assert.equal(verifyWebhookSignature({ rawBody, signature: sig, webhookSecret: undefined }), false);
});

test("calculateAuthoritativePricing rejects empty or unhealthy carts", () => {
  assert.throws(() => calculateAuthoritativePricing(null), CheckoutPricingError);
  assert.throws(
    () => calculateAuthoritativePricing(makeCart(500, { available: false })),
    CheckoutPricingError
  );
  assert.throws(
    () => calculateAuthoritativePricing(makeCart(500, { qty: 5, stock: 2 })),
    CheckoutPricingError
  );
});

test("calculateAuthoritativePricing computes offers and shipping accurately in paise", () => {
  // ₹799 -> 15% off = ₹119.85 saving -> ₹679.15 post-offer (< ₹699) -> ₹45 shipping
  const p799 = calculateAuthoritativePricing(makeCart(799));
  assert.equal(p799.subtotalPaise, 79900);
  assert.equal(p799.offerPercent, 15);
  assert.equal(p799.discountPaise, 11985);
  assert.equal(p799.afterDiscountPaise, 67915);
  assert.equal(p799.shippingPaise, STANDARD_SHIPPING_PAISE);
  assert.equal(p799.totalPaise, 67915 + 4500);

  // ₹1000 -> 20% off = ₹200 saving -> ₹800 post-offer (>= ₹699) -> Free Delivery (₹0)
  const p1000 = calculateAuthoritativePricing(makeCart(1000));
  assert.equal(p1000.subtotalPaise, 100000);
  assert.equal(p1000.offerPercent, 20);
  assert.equal(p1000.discountPaise, 20000);
  assert.equal(p1000.afterDiscountPaise, 80000);
  assert.equal(p1000.shippingPaise, 0);
  assert.equal(p1000.totalPaise, 80000);
});

test("isShopifyHostedCheckoutEnabled defaults to true and disables only on 'false'", () => {
  const prev = process.env.SHOPIFY_HOSTED_CHECKOUT;
  try {
    delete process.env.SHOPIFY_HOSTED_CHECKOUT;
    assert.equal(isShopifyHostedCheckoutEnabled(), true);

    process.env.SHOPIFY_HOSTED_CHECKOUT = "true";
    assert.equal(isShopifyHostedCheckoutEnabled(), true);

    process.env.SHOPIFY_HOSTED_CHECKOUT = "false";
    assert.equal(isShopifyHostedCheckoutEnabled(), false);

    process.env.SHOPIFY_HOSTED_CHECKOUT = "FALSE";
    assert.equal(isShopifyHostedCheckoutEnabled(), false);
  } finally {
    if (prev === undefined) delete process.env.SHOPIFY_HOSTED_CHECKOUT;
    else process.env.SHOPIFY_HOSTED_CHECKOUT = prev;
  }
});

test("isValidShopifyCheckoutUrl accepts https URLs and rejects missing/invalid URLs", () => {
  assert.equal(
    isValidShopifyCheckoutUrl("https://kbvhs0-iu.myshopify.com/checkouts/cn/abc123"),
    true
  );
  assert.equal(isValidShopifyCheckoutUrl(undefined), false);
  assert.equal(isValidShopifyCheckoutUrl(""), false);
  assert.equal(isValidShopifyCheckoutUrl("http://insecure.example.com"), false);
  assert.equal(isValidShopifyCheckoutUrl("not-a-url"), false);
});
