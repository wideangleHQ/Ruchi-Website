import { NextResponse } from "next/server";
import { updateTag } from "next/cache";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { processVerifiedRazorpayPayment } from "@/lib/razorpay/checkout-service";
import { TAGS } from "@/lib/shopify";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ip = getClientIp(request);
  const rate = checkRateLimit(`checkout-status:${ip}`, 40, 10 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
  }

  const { searchParams } = new URL(request.url);
  const razorpayOrderId = searchParams.get("razorpayOrderId")?.trim() || "";
  const razorpayPaymentId = searchParams.get("paymentId")?.trim() || undefined;
  const checkoutRefHint = searchParams.get("ref")?.trim() || undefined;

  if (!razorpayOrderId) {
    return NextResponse.json({ error: "Missing razorpayOrderId." }, { status: 400 });
  }

  try {
    const result = await processVerifiedRazorpayPayment({
      razorpayOrderId,
      razorpayPaymentId,
      checkoutRefHint,
    });

    const response = NextResponse.json(result, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });

    if (result.status === "ORDER_CREATED") {
      response.cookies.delete("cartId");
      updateTag(TAGS.cart);
    }

    return response;
  } catch (err) {
    console.error("[checkout/status] Error checking status:", err);
    return NextResponse.json(
      {
        status: "ORDER_PROCESSING",
        checkoutRef: checkoutRefHint || razorpayOrderId,
        razorpayOrderId,
        message: "Still confirming order status with Shopify.",
      },
      { status: 202 }
    );
  }
}
