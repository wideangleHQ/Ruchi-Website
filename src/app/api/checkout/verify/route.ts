import { NextResponse } from "next/server";
import { updateTag } from "next/cache";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { getRazorpayCredentials } from "@/lib/razorpay/client";
import { verifyCheckoutSignature } from "@/lib/razorpay/crypto";
import { processVerifiedRazorpayPayment } from "@/lib/razorpay/checkout-service";
import { TAGS } from "@/lib/shopify";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rate = checkRateLimit(`checkout-verify:${ip}`, 30, 10 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many verification requests. Please wait a moment." },
      { status: 429 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const razorpayOrderId = typeof body.razorpay_order_id === "string" ? body.razorpay_order_id.trim() : "";
  const razorpayPaymentId = typeof body.razorpay_payment_id === "string" ? body.razorpay_payment_id.trim() : "";
  const razorpaySignature = typeof body.razorpay_signature === "string" ? body.razorpay_signature.trim() : "";
  const checkoutRefHint = typeof body.checkoutRef === "string" ? body.checkoutRef.trim() : undefined;

  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return NextResponse.json(
      { error: "Missing Razorpay payment verification parameters." },
      { status: 400 }
    );
  }

  const { keySecret } = getRazorpayCredentials();
  const validSignature = verifyCheckoutSignature({
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    keySecret,
  });

  if (!validSignature) {
    console.warn(`[checkout/verify] Invalid Razorpay signature for order ${razorpayOrderId}`);
    return NextResponse.json(
      { error: "Payment signature verification failed." },
      { status: 400 }
    );
  }

  try {
    const result = await processVerifiedRazorpayPayment({
      razorpayOrderId,
      razorpayPaymentId,
      checkoutRefHint,
    });

    const status =
      result.status === "ORDER_CREATED"
        ? 200
        : result.status === "ORDER_PROCESSING"
          ? 202
          : result.status === "RECONCILIATION_REQUIRED"
            ? 409
            : 400;

    const response = NextResponse.json(result, {
      status,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });

    if (result.status === "ORDER_CREATED") {
      response.cookies.delete("cartId");
      updateTag(TAGS.cart);
    }

    return response;
  } catch (err) {
    console.error("[checkout/verify] Unexpected error:", err);
    return NextResponse.json(
      {
        status: "ORDER_PROCESSING",
        checkoutRef: checkoutRefHint || razorpayOrderId,
        razorpayOrderId,
        razorpayPaymentId,
        message: "Payment received. Confirming your order — please do not pay again.",
      },
      { status: 202 }
    );
  }
}
