# Razorpay Standard Checkout Integration — RUCHI Foodline

> **TEMPORARY PAYMENT-ROUTING CONFIGURATION (Active Default):**
> Checkout is currently routed through **Shopify-hosted checkout (`cart.checkoutUrl`)** via `SHOPIFY_HOSTED_CHECKOUT=true` (the default when unset) as a temporary production workaround while Shopify Admin DraftOrder/Order API scopes (`read_draft_orders`, `write_draft_orders`, `read_orders`, `write_orders`) and Razorpay merchant website verification are completed.
>
> - **Current flow:** Cart → **Proceed to Checkout** (`redirectToCheckoutAction`) → Shopify-hosted `cart.checkoutUrl` → Existing Razorpay Shopify integration → Shopify order confirmation.
> - **Preserved custom integration:** All custom Razorpay Standard Checkout modules (`/checkout`, `/api/checkout/*`, `/api/webhooks/razorpay`, `src/lib/razorpay/*`, `src/lib/shopify/orders.ts`) remain intact and uncalled during this temporary phase.
> - **To restore custom Razorpay Standard Checkout:**
>   1. Grant `read_draft_orders`, `write_draft_orders`, `read_orders`, and `write_orders` to `SHOPIFY_ADMIN_ACCESS_TOKEN`.
>   2. Verify `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` in Vercel and test in Razorpay Test Mode.
>   3. Set `SHOPIFY_HOSTED_CHECKOUT=false` in Vercel environment variables and redeploy.

## 1. Architecture Overview

RUCHI Foodline uses a headless Shopify storefront hosted on Vercel (`https://www.ruchifoodline.com`).
Previously, clicking **Proceed to Checkout** redirected customers to Shopify's hosted checkout (`kbvhs0-iu.myshopify.com`), where the **Razorpay Shopify Plugin** initiated payments from `kbvhs0-iu.myshopify.com`. Because Razorpay approved the merchant account for `https://www.ruchifoodline.com`, Razorpay's risk engine blocked payments with:

- `BAD_REQUEST_ERROR` / `payment_risk_check_failed` — `Business – Website Mismatch`

This integration moves **Razorpay Standard Checkout** directly onto `https://www.ruchifoodline.com/checkout`, while keeping Shopify (`kbvhs0-iu.myshopify.com`) as the authoritative backend for products, inventory, pricing, draft orders, and paid orders.

```mermaid
flowchart TD
  A["Customer on ruchifoodline.com/cart"] --> B["/checkout (Delivery & Contact Form)"]
  B --> C["POST /api/checkout/create-order"]
  C --> D["Validate Cart & Offers/Shipping in Paise"]
  D --> E["Shopify draftOrderCreate (OPEN)"]
  E --> F["Razorpay POST /v1/orders (receipt=checkoutRef)"]
  F --> G["Open Razorpay Standard Checkout Modal on ruchifoodline.com"]
  G --> H{"Payment Result"}
  H -- "Success Callback" --> I["POST /api/checkout/verify (HMAC-SHA256)"]
  H -- "Browser Closed / Delayed" --> J["POST /api/webhooks/razorpay (Raw Body HMAC)"]
  I --> K["Verify Captured Payment & Amount"]
  J --> K
  K --> L["Idempotent Lock + draftOrderComplete (paymentPending: false)"]
  L --> M["Shopify Paid Order Created + Cart Cleared + Confirmation UI"]
```

---

## 2. Payment Initiation Flow (`POST /api/checkout/create-order`)

1. Customer fills email, delivery address (India shipping zones), and optional billing address / note on `/checkout`.
2. Backend (`src/app/api/checkout/create-order/route.ts`) rate-limits the request and validates all fields using `validateAddress` and `normalizeIndianPhone`.
3. Backend reads the `cartId` httpOnly cookie and fetches live cart lines from the Shopify Storefront API.
4. `calculateAuthoritativePricing` (`src/lib/razorpay/pricing.ts`) validates stock/availability (`getCartIssues`) and computes subtotal, automatic order tier discount (`5%`/`10%`/`15%`/`20%`), and shipping (`₹0` if post-offer total ≥ `₹699`, else `₹45`) in integer paise. Browser-submitted amounts are never trusted.
5. Backend generates a unique `checkoutRef` (`RCH-...`) and creates a **Shopify Draft Order** (`draftOrderCreate`) containing exact variant IDs, quantities, discount, shipping line, addresses, and `expected_amount_paise`.
6. Backend creates a **Razorpay Order** (`POST /v1/orders`) with `payment_capture: 1`, `receipt: checkoutRef`, and `notes: { checkoutRef, shopifyDraftOrderId, cartId }`.
7. Backend updates the Draft Order state to `PAYMENT_PENDING` with `razorpay_order_id` and returns only public checkout fields (`keyId`, `razorpayOrderId`, `amountPaise`, `prefill`) to the browser.

---

## 3. Payment Signature Verification (`POST /api/checkout/verify`)

- **Checkout callback**: Verifies `HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)` using constant-time `timingSafeEqual` (`verifyCheckoutSignature` in `src/lib/razorpay/crypto.ts`).
- **Authoritative check**: Fetches the Razorpay Order and Payment directly from `https://api.razorpay.com/v1/` and confirms:
  - `payment.order_id === razorpayOrderId`
  - `payment.currency === "INR"`
  - `payment.status === "captured"` (if `authorized`, captures it first and re-verifies)
  - `payment.amount === expected_amount_paise`

---

## 4. Webhook Configuration (`POST /api/webhooks/razorpay`)

Configure in **Razorpay Dashboard → Account & Settings → Webhooks**:

- **Webhook URL**: `https://www.ruchifoodline.com/api/webhooks/razorpay`
- **Secret**: Value matching `RAZORPAY_WEBHOOK_SECRET`
- **Active Events**:
  - `order.paid`
  - `payment.authorized`
  - `payment.captured`
  - `payment.failed`
  - `refund.processed`

The handler reads the raw body via `request.text()`, verifies `x-razorpay-signature` with `RAZORPAY_WEBHOOK_SECRET` (returning `401` if invalid/missing), and delegates to the same idempotent `processVerifiedRazorpayPayment` service as the browser callback.

---

## 5. Shopify Order Creation & Required Permissions

Implemented in `src/lib/shopify/orders.ts`:
- `draftOrderCreate`: Creates Draft Order with validated variants, discount, shipping, and addresses.
- `draftOrderComplete(id, paymentPending: false)`: Marks the resulting Shopify Order as **PAID**.
- `orderUpdate`: Attaches `checkout_ref`, `razorpay_order_id`, `razorpay_payment_id`, `payment_gateway: "Razorpay"`, and `paid` tag to the final Order.

### Required Shopify Admin API Scopes
Ensure the custom app behind `SHOPIFY_ADMIN_ACCESS_TOKEN` has:
- `read_draft_orders`
- `write_draft_orders`
- `read_orders`
- `write_orders`
- `read_metaobjects`, `write_metaobjects` (already enabled for forms/CMS)

> **Audit Note (verified 2026-12-22):** The current `SHOPIFY_ADMIN_ACCESS_TOKEN` in `.env.local` returned `ACCESS_DENIED` for `draftOrders` and `orders`. Those 4 scopes must be enabled in Shopify Admin → Apps and sales channels → Develop apps before live/test orders can be created in Shopify.

---

## 6. Environment Variables

Configure in Vercel (Production & Preview) and `.env.local` (server-side only):

```env
SHOPIFY_STORE_DOMAIN=kbvhs0-iu.myshopify.com
SHOPIFY_STOREFRONT_ACCESS_TOKEN=...
SHOPIFY_ADMIN_ACCESS_TOKEN=...
SHOPIFY_API_VERSION=2025-01

RAZORPAY_KEY_ID=rzp_live_... # or rzp_test_... for Test Mode
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
```

Never prefix any secret with `NEXT_PUBLIC_`. Only `RAZORPAY_KEY_ID` is returned dynamically by `/api/checkout/create-order` when starting a checkout.

---

## 7. Idempotency, Failure Recovery & Duplicate Payments

State machine (`PaymentCheckoutState` in `src/lib/razorpay/types.ts`):
`CHECKOUT_CREATED` → `PAYMENT_PENDING` → `PAYMENT_AUTHORIZED` → `PAYMENT_CAPTURED` → `ORDER_PROCESSING` → `ORDER_CREATED` (or `PAYMENT_FAILED`, `REFUND_PENDING`, `REFUNDED`, `RECONCILIATION_REQUIRED`).

- **Duplicate callbacks/webhooks**: Serialized via `withCheckoutLock` and checked against `draftOrder.status === "COMPLETED"`. Repeated deliveries for the same `razorpay_payment_id` return `ORDER_CREATED` (`duplicate: true`) without creating a second order.
- **Second payment on an already-paid checkout**: Detected by comparing `razorpay_payment_id` against the recorded payment ID; flagged with `RECONCILIATION_REQUIRED` and tagged `reconciliation-required` on the Shopify Order for refund handling.
- **Shopify API failure after payment capture**: Returns `202 ORDER_PROCESSING`. The `/checkout` UI polls `GET /api/checkout/status` every 2.5s and Razorpay webhook retries (`500` response) complete the order automatically without re-charging the customer.
- **Browser closed after payment**: Webhook (`order.paid` / `payment.captured`) completes the Shopify order independently. Returning to `/checkout` recovers the order confirmation via `sessionStorage` + `/api/checkout/status`.
- **Failed/cancelled payment**: Cart remains intact; customer can safely retry payment.

---

## 8. Migration & Rollback Procedure

1. Keep the existing **Razorpay Shopify Plugin** installed while testing `/checkout` in **Razorpay Test Mode** (`rzp_test_*`).
2. Verify all Test Mode scenarios (UPI/Card success, failure, signature tampering, webhook delivery, Shopify Draft Order → Paid Order).
3. Switch Vercel env vars to **Razorpay Live Mode** (`rzp_live_*`) and configure the live webhook URL `https://www.ruchifoodline.com/api/webhooks/razorpay`.
4. **Rollback**: To revert immediately to Shopify hosted checkout without redeploying backend changes, update `src/components/cart/checkout-button.tsx` to submit `redirectToCheckoutAction` (preserved in `src/lib/shopify/cart-actions.ts`).
