import "server-only";
import {
  captureRazorpayPayment,
  fetchRazorpayOrder,
  fetchRazorpayOrderPayments,
  fetchRazorpayPayment,
  type RazorpayPayment,
} from "./client";
import type { OrderConfirmationResult, PaymentCheckoutState } from "./types";
import {
  completeShopifyDraftOrder,
  getShopifyDraftOrder,
  updateShopifyDraftOrder,
  updateShopifyOrderMetadata,
  type ShopifyDraftOrderRecord,
} from "../shopify/orders";

// In-process mutex keyed by checkoutRef/razorpayOrderId so concurrent browser callback + webhook
// requests in the same serverless instance serialize cleanly instead of racing on draftOrderComplete.
const inFlightLocks = new Map<string, Promise<unknown>>();

async function withCheckoutLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = inFlightLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  inFlightLocks.set(key, previous.then(() => current));

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (inFlightLocks.get(key) === current) {
      inFlightLocks.delete(key);
    }
  }
}

function getAttr(record: ShopifyDraftOrderRecord, key: string): string | null {
  return record.customAttributes.find((a) => a.key === key)?.value ?? null;
}

function mergeTags(existing: string[], state: PaymentCheckoutState, extras: string[] = []): string[] {
  const filtered = existing.filter((t) => !t.startsWith("state:"));
  return Array.from(new Set([...filtered, `state:${state}`, ...extras]));
}

function mergeAttrs(
  existing: Array<{ key: string; value: string | null }>,
  updates: Record<string, string>
): Array<{ key: string; value: string }> {
  const map = new Map<string, string>();
  for (const item of existing) {
    if (item.key && item.value !== null) map.set(item.key, item.value);
  }
  for (const [k, v] of Object.entries(updates)) {
    map.set(k, v);
  }
  return Array.from(map.entries()).map(([key, value]) => ({ key, value }));
}

/**
 * Ensures a Razorpay payment is genuinely captured, verifies amount/currency/order binding,
 * and idempotently completes the corresponding Shopify Draft Order as paid.
 *
 * Safe against:
 * - repeated browser callbacks
 * - simultaneous browser callback + webhook delivery
 * - duplicate webhook deliveries
 * - second captured payment on an already-paid checkout (flags RECONCILIATION_REQUIRED)
 * - transient Shopify API failures (returns ORDER_PROCESSING so customer can recover without paying again)
 */
export async function processVerifiedRazorpayPayment(params: {
  razorpayOrderId: string;
  razorpayPaymentId?: string;
  checkoutRefHint?: string;
}): Promise<OrderConfirmationResult> {
  const { razorpayOrderId, razorpayPaymentId, checkoutRefHint } = params;
  const lockKey = checkoutRefHint || razorpayOrderId;

  return withCheckoutLock(lockKey, async () => {
    // 1. Fetch authoritative Razorpay Order
    const rzpOrder = await fetchRazorpayOrder(razorpayOrderId);
    const checkoutRef = rzpOrder.notes?.checkoutRef || rzpOrder.receipt || checkoutRefHint || razorpayOrderId;
    const shopifyDraftOrderId = rzpOrder.notes?.shopifyDraftOrderId;

    if (!shopifyDraftOrderId) {
      return {
        status: "RECONCILIATION_REQUIRED",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId,
        amountPaise: rzpOrder.amount,
        currency: "INR",
        message: "Missing Shopify Draft Order linkage on Razorpay order.",
      };
    }

    // 2. Resolve authoritative Razorpay Payment
    let payment: RazorpayPayment | undefined;
    if (razorpayPaymentId) {
      payment = await fetchRazorpayPayment(razorpayPaymentId);
    } else {
      const paymentsResp = await fetchRazorpayOrderPayments(razorpayOrderId);
      payment =
        paymentsResp.items.find((p) => p.status === "captured") ??
        paymentsResp.items.find((p) => p.status === "authorized") ??
        paymentsResp.items[0];
    }

    if (!payment) {
      return {
        status: "PAYMENT_PENDING",
        checkoutRef,
        razorpayOrderId,
        amountPaise: rzpOrder.amount,
        currency: "INR",
        message: "No payment recorded for this order yet.",
      };
    }

    // 3. Verify payment belongs to this Razorpay Order and currency is INR
    if (payment.order_id !== razorpayOrderId || payment.currency !== "INR") {
      return {
        status: "RECONCILIATION_REQUIRED",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: payment.amount,
        currency: "INR",
        message: "Payment order ID or currency mismatch.",
      };
    }

    // 4. Handle failed payment
    if (payment.status === "failed") {
      const draft = await getShopifyDraftOrder(shopifyDraftOrderId).catch(() => null);
      if (draft && draft.status === "OPEN") {
        await updateShopifyDraftOrder(shopifyDraftOrderId, {
          tags: mergeTags(draft.tags, "PAYMENT_FAILED"),
          customAttributes: mergeAttrs(draft.customAttributes, {
            payment_state: "PAYMENT_FAILED",
            last_failed_payment_id: payment.id,
          }),
        }).catch(() => undefined);
      }
      return {
        status: "PAYMENT_FAILED",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: rzpOrder.amount,
        currency: "INR",
        message: payment.error_description || "Payment failed.",
      };
    }

    // 5. Handle authorized-but-not-captured payment: capture and re-verify
    if (payment.status === "authorized") {
      payment = await captureRazorpayPayment(payment.id, rzpOrder.amount, "INR");
    }

    if (payment.status === "refunded") {
      return {
        status: "REFUNDED",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: payment.amount,
        currency: "INR",
        message: "This payment has been refunded.",
      };
    }

    if (payment.status !== "captured" || !payment.captured) {
      return {
        status: "PAYMENT_PENDING",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: rzpOrder.amount,
        currency: "INR",
        message: `Payment status is ${payment.status}.`,
      };
    }

    // 6. Load Shopify Draft Order & verify expected amount
    const draft = await getShopifyDraftOrder(shopifyDraftOrderId);
    if (!draft) {
      return {
        status: "RECONCILIATION_REQUIRED",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: payment.amount,
        currency: "INR",
        message: "Shopify Draft Order not found.",
      };
    }

    const expectedPaiseAttr = getAttr(draft, "expected_amount_paise");
    const expectedPaise = expectedPaiseAttr ? Number(expectedPaiseAttr) : draft.totalPricePaise;

    if (payment.amount !== expectedPaise || rzpOrder.amount !== expectedPaise) {
      await updateShopifyDraftOrder(shopifyDraftOrderId, {
        tags: mergeTags(draft.tags, "RECONCILIATION_REQUIRED", ["reconciliation-required"]),
        customAttributes: mergeAttrs(draft.customAttributes, {
          payment_state: "RECONCILIATION_REQUIRED",
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: payment.id,
          amount_mismatch_paise: String(payment.amount),
        }),
      }).catch(() => undefined);

      return {
        status: "RECONCILIATION_REQUIRED",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: payment.amount,
        currency: "INR",
        message: "Captured amount does not match expected order total.",
      };
    }

    // 7. Idempotency check: has this Draft Order already been completed into a Shopify Order?
    if (draft.status === "COMPLETED" && draft.order) {
      const recordedPaymentId = getAttr(draft, "razorpay_payment_id");
      if (!recordedPaymentId || recordedPaymentId === payment.id) {
        return {
          status: "ORDER_CREATED",
          checkoutRef,
          shopifyOrderId: draft.order.id,
          shopifyOrderName: draft.order.name,
          shopifyOrderStatusUrl: draft.order.statusPageUrl,
          razorpayOrderId,
          razorpayPaymentId: payment.id,
          amountPaise: payment.amount,
          currency: "INR",
          duplicate: true,
        };
      }

      // Second distinct captured payment for an already-paid checkout!
      console.error(
        `[razorpay/reconciliation] Duplicate captured payment ${payment.id} on already-paid checkout ${checkoutRef} (existing: ${recordedPaymentId})`
      );
      await updateShopifyOrderMetadata(draft.order.id, {
        tags: ["razorpay-checkout", "reconciliation-required", `ref:${checkoutRef}`],
        note: [
          draft.note,
          `ALERT: Duplicate Razorpay payment ${payment.id} detected for already-paid order (original: ${recordedPaymentId}). Refund/reconciliation required.`,
        ]
          .filter(Boolean)
          .join("\n"),
      }).catch(() => undefined);

      return {
        status: "RECONCILIATION_REQUIRED",
        checkoutRef,
        shopifyOrderId: draft.order.id,
        shopifyOrderName: draft.order.name,
        shopifyOrderStatusUrl: draft.order.statusPageUrl,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: payment.amount,
        currency: "INR",
        message:
          "A second payment was captured for an already-confirmed order and has been flagged for refund reconciliation.",
      };
    }

    // 8. Record verified payment on Draft Order and complete it as PAID
    try {
      await updateShopifyDraftOrder(shopifyDraftOrderId, {
        tags: mergeTags(draft.tags, "ORDER_PROCESSING", [`rzp:${payment.id}`]),
        customAttributes: mergeAttrs(draft.customAttributes, {
          payment_state: "ORDER_PROCESSING",
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: payment.id,
          payment_method: payment.method || "razorpay",
        }),
      });

      const completed = await completeShopifyDraftOrder(shopifyDraftOrderId);
      if (!completed.order) {
        return {
          status: "ORDER_PROCESSING",
          checkoutRef,
          razorpayOrderId,
          razorpayPaymentId: payment.id,
          amountPaise: payment.amount,
          currency: "INR",
          message: "Payment captured; finalizing your Shopify order.",
        };
      }

      // 9. Persist Razorpay metadata onto the final Shopify Order
      await updateShopifyOrderMetadata(completed.order.id, {
        tags: ["razorpay-checkout", `ref:${checkoutRef}`, "paid"],
        customAttributes: [
          { key: "checkout_ref", value: checkoutRef },
          { key: "payment_gateway", value: "Razorpay" },
          { key: "razorpay_order_id", value: razorpayOrderId },
          { key: "razorpay_payment_id", value: payment.id },
          { key: "payment_method", value: payment.method || "razorpay" },
        ],
        note: [
          draft.note,
          `Razorpay Order ID: ${razorpayOrderId}`,
          `Razorpay Payment ID: ${payment.id}`,
          `Payment Method: ${payment.method || "razorpay"}`,
        ]
          .filter(Boolean)
          .join("\n"),
      }).catch((err) => {
        console.warn("[razorpay] Failed to attach metadata to completed Shopify order:", err);
      });

      return {
        status: "ORDER_CREATED",
        checkoutRef,
        shopifyOrderId: completed.order.id,
        shopifyOrderName: completed.order.name,
        shopifyOrderStatusUrl: completed.order.statusPageUrl,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: payment.amount,
        currency: "INR",
      };
    } catch (err) {
      // Shopify API temporarily unavailable after payment was captured:
      // return ORDER_PROCESSING so frontend & webhook can safely retry without re-charging customer.
      console.error("[razorpay] Shopify order completion failed after capture:", err);
      return {
        status: "ORDER_PROCESSING",
        checkoutRef,
        razorpayOrderId,
        razorpayPaymentId: payment.id,
        amountPaise: payment.amount,
        currency: "INR",
        message: "Payment captured. Confirming your order with our store — please wait.",
      };
    }
  });
}
