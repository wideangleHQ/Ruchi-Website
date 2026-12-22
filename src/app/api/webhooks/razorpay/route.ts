import { NextResponse } from "next/server";
import { verifyWebhookSignature } from "@/lib/razorpay/crypto";
import { processVerifiedRazorpayPayment } from "@/lib/razorpay/checkout-service";
import { getShopifyDraftOrder, updateShopifyDraftOrder, updateShopifyOrderMetadata } from "@/lib/shopify/orders";

export const dynamic = "force-dynamic";

interface RazorpayWebhookPayload {
  event: string;
  payload?: {
    payment?: {
      entity?: {
        id: string;
        order_id?: string | null;
        amount?: number;
        status?: string;
        notes?: Record<string, string>;
      };
    };
    order?: {
      entity?: {
        id: string;
        receipt?: string | null;
        notes?: Record<string, string>;
      };
    };
    refund?: {
      entity?: {
        id: string;
        payment_id: string;
        amount: number;
        status: string;
        notes?: Record<string, string>;
      };
    };
  };
}

const SUPPORTED_PAYMENT_EVENTS = new Set([
  "order.paid",
  "payment.authorized",
  "payment.captured",
  "payment.failed",
]);

/**
 * Razorpay → Backend Webhook Handler.
 * Verifies x-razorpay-signature against the raw request body using RAZORPAY_WEBHOOK_SECRET.
 * Completes Shopify orders independently of the customer's browser and handles duplicate deliveries idempotently.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature");

  if (
    !verifyWebhookSignature({
      rawBody,
      signature,
      webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
    })
  ) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  let eventData: RazorpayWebhookPayload;
  try {
    eventData = JSON.parse(rawBody) as RazorpayWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const eventName = eventData.event;
  const paymentEntity = eventData.payload?.payment?.entity;
  const orderEntity = eventData.payload?.order?.entity;

  if (SUPPORTED_PAYMENT_EVENTS.has(eventName)) {
    const razorpayOrderId = orderEntity?.id || paymentEntity?.order_id || "";
    const razorpayPaymentId = paymentEntity?.id;
    const checkoutRefHint =
      orderEntity?.notes?.checkoutRef ||
      paymentEntity?.notes?.checkoutRef ||
      orderEntity?.receipt ||
      undefined;

    if (!razorpayOrderId) {
      return NextResponse.json({ ok: true, ignored: "no_order_id" });
    }

    try {
      const result = await processVerifiedRazorpayPayment({
        razorpayOrderId,
        razorpayPaymentId,
        checkoutRefHint,
      });

      // If Shopify is temporarily unavailable on a captured payment, return 500 so Razorpay retries the webhook.
      if (result.status === "ORDER_PROCESSING") {
        return NextResponse.json(
          { ok: false, status: result.status, retry: true },
          { status: 500 }
        );
      }

      return NextResponse.json({
        ok: true,
        event: eventName,
        status: result.status,
        shopifyOrderName: result.shopifyOrderName,
        duplicate: result.duplicate ?? false,
      });
    } catch (err) {
      console.error(`[webhook/razorpay] Error handling ${eventName}:`, err);
      return NextResponse.json({ ok: false, error: "Processing failed" }, { status: 500 });
    }
  }

  if (eventName === "refund.processed") {
    const refundEntity = eventData.payload?.refund?.entity;
    const shopifyDraftOrderId =
      refundEntity?.notes?.shopifyDraftOrderId || orderEntity?.notes?.shopifyDraftOrderId;

    if (shopifyDraftOrderId && refundEntity) {
      const draft = await getShopifyDraftOrder(shopifyDraftOrderId).catch(() => null);
      if (draft?.order) {
        await updateShopifyOrderMetadata(draft.order.id, {
          tags: ["razorpay-checkout", "refunded"],
          note: [draft.note, `Razorpay Refund Processed: ${refundEntity.id}`]
            .filter(Boolean)
            .join("\n"),
        }).catch(() => undefined);
      } else if (draft) {
        await updateShopifyDraftOrder(shopifyDraftOrderId, {
          tags: ["razorpay-checkout", "state:REFUNDED"],
        }).catch(() => undefined);
      }
    }

    return NextResponse.json({ ok: true, event: eventName, status: "REFUNDED" });
  }

  return NextResponse.json({ ok: true, ignored: eventName });
}
