import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { getCart } from "@/lib/shopify";
import {
  calculateAuthoritativePricing,
  CheckoutPricingError,
} from "@/lib/razorpay/pricing";
import { generateCheckoutRef } from "@/lib/razorpay/crypto";
import {
  createRazorpayOrder,
  getRazorpayCredentials,
  RazorpayApiError,
  RazorpayConfigError,
} from "@/lib/razorpay/client";
import {
  createShopifyDraftOrder,
  updateShopifyDraftOrder,
} from "@/lib/shopify/orders";
import { normalizeIndianPhone, validateAddress } from "@/utils/customer-profile";
import type { CheckoutAddressInput, CheckoutCustomerInput } from "@/lib/razorpay/types";

export const dynamic = "force-dynamic";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanString(v: unknown, max: number): string {
  return typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";
}

function validateCheckoutAddress(
  raw: Record<string, unknown> | undefined,
  prefix: string
): { ok: true; data: CheckoutAddressInput } | { ok: false; errors: Record<string, string> } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: { [`${prefix}.address1`]: "Address details are required." } };
  }

  const res = validateAddress(raw);
  const errors: Record<string, string> = {};
  if (!res.ok) {
    for (const [k, msg] of Object.entries(res.errors)) {
      if (msg) errors[`${prefix}.${k}`] = msg;
    }
  }

  const phone = normalizeIndianPhone(raw.phoneNumber);
  if (!phone) {
    errors[`${prefix}.phoneNumber`] = "Enter a valid 10-digit Indian mobile number.";
  }

  if (Object.keys(errors).length > 0 || !res.ok || !phone) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      firstName: res.data.firstName,
      lastName: res.data.lastName,
      address1: res.data.address1,
      address2: res.data.address2,
      city: res.data.city,
      zoneCode: res.data.zoneCode,
      zip: res.data.zip,
      phoneNumber: phone,
    },
  };
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rate = checkRateLimit(`checkout-create:${ip}`, 20, 10 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many checkout attempts. Please wait a moment and try again." },
      { status: 429 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  // Validate customer & addresses
  const email = cleanString(body.email, 150).toLowerCase();
  const fieldErrors: Record<string, string> = {};
  if (!email || !EMAIL_REGEX.test(email)) {
    fieldErrors.email = "Enter a valid email address.";
  }

  const shippingRes = validateCheckoutAddress(
    body.shippingAddress as Record<string, unknown> | undefined,
    "shippingAddress"
  );
  if (!shippingRes.ok) {
    Object.assign(fieldErrors, shippingRes.errors);
  }

  const billingSameAsShipping = body.billingSameAsShipping !== false;
  let billingAddress: CheckoutAddressInput | undefined;
  if (!billingSameAsShipping) {
    const billingRes = validateCheckoutAddress(
      body.billingAddress as Record<string, unknown> | undefined,
      "billingAddress"
    );
    if (!billingRes.ok) {
      Object.assign(fieldErrors, billingRes.errors);
    } else {
      billingAddress = billingRes.data;
    }
  }

  if (Object.keys(fieldErrors).length > 0 || !shippingRes.ok) {
    return NextResponse.json(
      { error: "Please check the highlighted delivery details.", fieldErrors },
      { status: 400 }
    );
  }

  const customer: CheckoutCustomerInput = {
    email,
    shippingAddress: shippingRes.data,
    billingSameAsShipping,
    billingAddress,
    note: cleanString(body.note, 500) || undefined,
  };

  // Load authoritative Shopify cart
  const cookieStore = await cookies();
  const cartId = cookieStore.get("cartId")?.value;
  if (!cartId) {
    return NextResponse.json(
      { error: "Your cart is empty. Please add items before checking out." },
      { status: 400 }
    );
  }

  const cart = await getCart(cartId);
  let pricing;
  try {
    pricing = calculateAuthoritativePricing(cart);
  } catch (err) {
    if (err instanceof CheckoutPricingError) {
      return NextResponse.json(
        { error: err.message, issues: err.issues },
        { status: 409 }
      );
    }
    throw err;
  }

  try {
    const { keyId } = getRazorpayCredentials();
    const checkoutRef = generateCheckoutRef();

    // 1. Create Shopify Draft Order with authoritative line items, discount, shipping & address
    const draftOrder = await createShopifyDraftOrder({
      checkoutRef,
      cartId,
      customer,
      pricing,
    });

    // 2. Create Razorpay Order bound to checkoutRef and shopifyDraftOrderId
    const razorpayOrder = await createRazorpayOrder({
      amountPaise: pricing.totalPaise,
      currency: "INR",
      receipt: checkoutRef,
      notes: {
        checkoutRef,
        shopifyDraftOrderId: draftOrder.id,
        cartId,
        origin: "https://www.ruchifoodline.com",
      },
    });

    // 3. Link Razorpay Order ID on Shopify Draft Order
    await updateShopifyDraftOrder(draftOrder.id, {
      tags: ["razorpay-checkout", `ref:${checkoutRef}`, "state:PAYMENT_PENDING"],
      customAttributes: [
        { key: "checkout_ref", value: checkoutRef },
        { key: "payment_state", value: "PAYMENT_PENDING" },
        { key: "cart_id", value: cartId },
        { key: "expected_amount_paise", value: String(pricing.totalPaise) },
        { key: "razorpay_order_id", value: razorpayOrder.id },
        { key: "payment_gateway", value: "Razorpay" },
      ],
    });

    const fullName = [customer.shippingAddress.firstName, customer.shippingAddress.lastName]
      .filter(Boolean)
      .join(" ");

    return NextResponse.json({
      checkoutRef,
      razorpayOrderId: razorpayOrder.id,
      shopifyDraftOrderId: draftOrder.id,
      amountPaise: pricing.totalPaise,
      currency: "INR",
      keyId,
      prefill: {
        name: fullName,
        email: customer.email,
        contact: customer.shippingAddress.phoneNumber,
      },
      summary: pricing,
    });
  } catch (err) {
    console.error("[checkout/create-order] Failed:", err);
    if (err instanceof RazorpayConfigError) {
      return NextResponse.json(
        { error: "Online payment is currently unavailable. Please try again later." },
        { status: 503 }
      );
    }
    if (err instanceof RazorpayApiError) {
      return NextResponse.json(
        { error: err.description || "Could not initiate payment with Razorpay." },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not initiate checkout." },
      { status: 500 }
    );
  }
}
