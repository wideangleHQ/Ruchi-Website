"use client";

import React, { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import Script from "next/script";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Lock,
  ShieldCheck,
  ShoppingBag,
  Truck,
} from "lucide-react";
import type { Cart } from "@/lib/shopify/types";
import type { Customer } from "@/lib/shopify/customer-account";
import type {
  AuthoritativeCartPricing,
  CreateCheckoutOrderResponse,
  OrderConfirmationResult,
} from "@/lib/razorpay/types";
import { IN_STATES, normalizeIndianPhone } from "@/utils/customer-profile";
import { inr } from "@/utils/offers";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, handler: (resp: Record<string, unknown>) => void) => void;
    };
  }
}

const RECOVERY_STORAGE_KEY = "ruchi_active_checkout_v1";

interface AddressFormState {
  firstName: string;
  lastName: string;
  phoneNumber: string;
  address1: string;
  address2: string;
  city: string;
  zoneCode: string;
  zip: string;
}

const EMPTY_ADDRESS: AddressFormState = {
  firstName: "",
  lastName: "",
  phoneNumber: "",
  address1: "",
  address2: "",
  city: "",
  zoneCode: "OR",
  zip: "",
};

const inputClass =
  "w-full rounded-[12px] border border-border bg-white px-3.5 py-2.5 text-sm font-medium text-text placeholder:font-medium placeholder:text-muted-text focus:outline-none focus:ring-2 focus:ring-primary-green/40 focus:border-primary-green transition-colors";
const labelClass = "block text-xs font-bold text-text uppercase tracking-wider mb-1.5";

function paiseToInr(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: paise % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

export function CheckoutClient({
  cart,
  pricing,
  customer,
  initialRecoveryOrderId,
  initialRecoveryRef,
}: {
  cart: Cart | null;
  pricing: AuthoritativeCartPricing | null;
  customer: Customer | null;
  initialRecoveryOrderId?: string;
  initialRecoveryRef?: string;
}) {
  const router = useRouter();
  const [scriptLoaded, setScriptLoaded] = useState(false);

  const defaultAddr = customer?.defaultAddress;
  const [email, setEmail] = useState(customer?.emailAddress?.emailAddress ?? "");
  const [shipping, setShipping] = useState<AddressFormState>({
    firstName: defaultAddr?.firstName ?? customer?.firstName ?? "",
    lastName: defaultAddr?.lastName ?? customer?.lastName ?? "",
    phoneNumber: defaultAddr?.phoneNumber ?? customer?.phoneNumber?.phoneNumber ?? "",
    address1: defaultAddr?.address1 ?? "",
    address2: defaultAddr?.address2 ?? "",
    city: defaultAddr?.city ?? "",
    zoneCode: defaultAddr?.zoneCode || "OR",
    zip: defaultAddr?.zip ?? "",
  });
  const [billingSameAsShipping, setBillingSameAsShipping] = useState(true);
  const [billing, setBilling] = useState<AddressFormState>(EMPTY_ADDRESS);
  const [note, setNote] = useState("");

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [phase, setPhase] = useState<
    "idle" | "creating" | "paying" | "verifying" | "processing" | "confirmed"
  >("idle");
  const [confirmation, setConfirmation] = useState<OrderConfirmationResult | null>(null);
  const [confirmedSummary, setConfirmedSummary] = useState<AuthoritativeCartPricing | null>(pricing);
  const submittingRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, []);

  // Recover an in-flight checkout if customer refreshed or returned via URL params
  useEffect(() => {
    let orderId = initialRecoveryOrderId;
    let ref = initialRecoveryRef;
    if (!orderId && typeof window !== "undefined") {
      try {
        const saved = sessionStorage.getItem(RECOVERY_STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved) as { razorpayOrderId?: string; checkoutRef?: string };
          if (parsed.razorpayOrderId) {
            orderId = parsed.razorpayOrderId;
            ref = parsed.checkoutRef;
          }
        }
      } catch {
        // ignore storage errors
      }
    }

    if (!orderId) return;

    let cancelled = false;
    const checkStatus = async () => {
      try {
        const qs = new URLSearchParams({ razorpayOrderId: orderId! });
        if (ref) qs.set("ref", ref);
        const res = await fetch(`/api/checkout/status?${qs.toString()}`, { cache: "no-store" });
        const data = (await res.json()) as OrderConfirmationResult;
        if (cancelled) return;

        if (data.status === "ORDER_CREATED") {
          sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
          setConfirmation(data);
          setPhase("confirmed");
          router.refresh();
        } else if (data.status === "ORDER_PROCESSING") {
          setConfirmation(data);
          setPhase("processing");
          pollTimerRef.current = setTimeout(checkStatus, 2500);
        }
      } catch {
        // Ignore silent background recovery errors
      }
    };

    checkStatus();
    return () => {
      cancelled = true;
    };
  }, [initialRecoveryOrderId, initialRecoveryRef, router]);

  const pollUntilConfirmed = (razorpayOrderId: string, razorpayPaymentId: string, checkoutRef: string) => {
    const poll = async () => {
      try {
        const qs = new URLSearchParams({
          razorpayOrderId,
          paymentId: razorpayPaymentId,
          ref: checkoutRef,
        });
        const res = await fetch(`/api/checkout/status?${qs.toString()}`, { cache: "no-store" });
        const data = (await res.json()) as OrderConfirmationResult;
        if (data.status === "ORDER_CREATED") {
          sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
          setConfirmation(data);
          setPhase("confirmed");
          router.refresh();
          return;
        }
        if (data.status === "ORDER_PROCESSING") {
          pollTimerRef.current = setTimeout(poll, 2500);
          return;
        }
        setErrorBanner(data.message || "Could not confirm order status. Please contact support with your payment ID.");
        setPhase("idle");
      } catch {
        pollTimerRef.current = setTimeout(poll, 3000);
      }
    };
    pollTimerRef.current = setTimeout(poll, 2500);
  };

  const validateClient = (): boolean => {
    const errs: Record<string, string> = {};
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      errs.email = "Enter a valid email address.";
    }
    const checkAddr = (addr: AddressFormState, prefix: string) => {
      if (!addr.firstName.trim()) errs[`${prefix}.firstName`] = "First name is required.";
      if (!normalizeIndianPhone(addr.phoneNumber)) {
        errs[`${prefix}.phoneNumber`] = "Enter a valid 10-digit Indian mobile number.";
      }
      if (!addr.address1.trim()) errs[`${prefix}.address1`] = "Street address is required.";
      if (!addr.city.trim()) errs[`${prefix}.city`] = "City is required.";
      if (!addr.zoneCode) errs[`${prefix}.zoneCode`] = "Select a state.";
      if (!/^[1-9]\d{5}$/.test(addr.zip.trim())) {
        errs[`${prefix}.zip`] = "Enter a valid 6-digit PIN code.";
      }
    };
    checkAddr(shipping, "shippingAddress");
    if (!billingSameAsShipping) {
      checkAddr(billing, "billingAddress");
    }
    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handlePayNow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || phase !== "idle") return;
    setErrorBanner(null);

    if (!validateClient()) {
      setErrorBanner("Please review the highlighted delivery details.");
      return;
    }

    if (!window.Razorpay) {
      setErrorBanner(
        "Razorpay Checkout failed to load. Please disable any ad-blocker or refresh the page and try again."
      );
      return;
    }

    submittingRef.current = true;
    setPhase("creating");

    try {
      const res = await fetch("/api/checkout/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          shippingAddress: shipping,
          billingSameAsShipping,
          billingAddress: billingSameAsShipping ? undefined : billing,
          note: note.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.fieldErrors) setFieldErrors(data.fieldErrors);
        setErrorBanner(data.error || "Could not start checkout. Please try again.");
        setPhase("idle");
        submittingRef.current = false;
        return;
      }

      const orderData = data as CreateCheckoutOrderResponse;
      setConfirmedSummary(orderData.summary);
      sessionStorage.setItem(
        RECOVERY_STORAGE_KEY,
        JSON.stringify({
          razorpayOrderId: orderData.razorpayOrderId,
          checkoutRef: orderData.checkoutRef,
        })
      );

      setPhase("paying");

      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amountPaise,
        currency: orderData.currency,
        name: "Ruchi Foodline",
        description: `Order ${orderData.checkoutRef}`,
        order_id: orderData.razorpayOrderId,
        prefill: orderData.prefill,
        notes: {
          checkoutRef: orderData.checkoutRef,
          shopifyDraftOrderId: orderData.shopifyDraftOrderId,
        },
        theme: { color: "#168a4a" },
        modal: {
          ondismiss: () => {
            submittingRef.current = false;
            setPhase("idle");
          },
        },
        handler: async (response: Record<string, unknown>) => {
          setPhase("verifying");
          try {
            const verifyRes = await fetch("/api/checkout/verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
                checkoutRef: orderData.checkoutRef,
              }),
            });

            const verifyData = (await verifyRes.json()) as OrderConfirmationResult;

            if (verifyRes.ok && verifyData.status === "ORDER_CREATED") {
              sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
              setConfirmation(verifyData);
              setPhase("confirmed");
              submittingRef.current = false;
              router.refresh();
              return;
            }

            if (verifyRes.status === 202 || verifyData.status === "ORDER_PROCESSING") {
              setConfirmation(verifyData);
              setPhase("processing");
              submittingRef.current = false;
              pollUntilConfirmed(
                String(response.razorpay_order_id),
                String(response.razorpay_payment_id),
                orderData.checkoutRef
              );
              return;
            }

            setErrorBanner(
              verifyData.message ||
                "Payment verification failed. If an amount was debited, please contact support."
            );
            setPhase("idle");
            submittingRef.current = false;
          } catch {
            setPhase("processing");
            submittingRef.current = false;
            pollUntilConfirmed(
              String(response.razorpay_order_id),
              String(response.razorpay_payment_id),
              orderData.checkoutRef
            );
          }
        },
      });

      rzp.on("payment.failed", (resp: Record<string, unknown>) => {
        const err = (resp.error as { description?: string } | undefined)?.description;
        setErrorBanner(err || "Payment failed. You have not been charged — please try again.");
        setPhase("idle");
        submittingRef.current = false;
      });

      rzp.open();
    } catch {
      setErrorBanner("Network error while connecting to payment gateway. Please try again.");
      setPhase("idle");
      submittingRef.current = false;
    }
  };

  // =========================================================================
  // 1. Confirmed Order Screen
  // =========================================================================
  if (phase === "confirmed" && confirmation) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <div className="rounded-[12px] border border-primary-green/30 bg-[#eef6ec]/60 p-6 sm:p-8 text-center">
          <CheckCircle2 className="w-12 h-12 text-primary-green mx-auto mb-3" />
          <span className="text-xs font-bold uppercase tracking-widest text-primary-green">
            Payment Verified &amp; Order Confirmed
          </span>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-text mt-1">
            Thank you for your order!
          </h1>
          <p className="text-sm font-medium text-muted-text mt-2">
            Your payment has been received and your order has been placed with Ruchi Foodline.
          </p>

          <div className="mt-6 rounded-[12px] bg-white border border-border p-5 text-left space-y-2.5 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-text">Shopify Order Number</span>
              <span className="font-bold text-text">{confirmation.shopifyOrderName || "Confirmed"}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-text">Amount Paid</span>
              <span className="font-bold text-primary-green">{paiseToInr(confirmation.amountPaise)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-text">Payment Status</span>
              <span className="font-bold text-primary-green">Paid</span>
            </div>
            {confirmation.razorpayPaymentId && (
              <div className="flex justify-between gap-4">
                <span className="text-muted-text">Razorpay Payment ID</span>
                <span className="font-mono text-xs font-semibold text-text">
                  {confirmation.razorpayPaymentId}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <span className="text-muted-text">Checkout Reference</span>
              <span className="font-mono text-xs font-semibold text-text">{confirmation.checkoutRef}</span>
            </div>
          </div>

          {confirmedSummary && confirmedSummary.lineItems.length > 0 && (
            <div className="mt-4 rounded-[12px] bg-white border border-border p-5 text-left">
              <h2 className="text-xs font-bold uppercase tracking-wider text-text mb-3">
                Order Summary
              </h2>
              <div className="space-y-2 text-xs">
                {confirmedSummary.lineItems.map((item) => (
                  <div key={item.variantId} className="flex justify-between gap-3">
                    <span className="font-medium text-text">
                      {item.productTitle}
                      {item.variantTitle !== "Default Title" ? ` (${item.variantTitle})` : ""} ×{" "}
                      {item.quantity}
                    </span>
                    <span className="font-semibold text-text">{paiseToInr(item.lineSubtotalPaise)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
            {confirmation.shopifyOrderStatusUrl && (
              <a
                href={confirmation.shopifyOrderStatusUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-[12px] border border-primary-green text-primary-green font-semibold text-xs hover:bg-soft-green transition-colors w-full sm:w-auto"
              >
                <span>View Order Status</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <Link
              href="/products"
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-[12px] bg-primary-green text-white font-semibold text-xs hover:bg-deep-green transition-colors w-full sm:w-auto"
            >
              <span>Continue Shopping</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 2. Payment Captured — Finalizing Shopify Order (Recovery State)
  // =========================================================================
  if (phase === "processing") {
    return (
      <div className="mx-auto max-w-xl py-12">
        <div className="rounded-[12px] border border-border bg-[#f7f6f2] p-8 text-center">
          <Loader2 className="w-10 h-10 text-primary-green animate-spin mx-auto mb-3" />
          <h1 className="font-serif text-2xl font-bold text-text">Confirming Your Order…</h1>
          <p className="text-sm font-medium text-muted-text mt-2 leading-relaxed">
            Your payment has been captured. We are finalizing your order confirmation with our store.
            Please do not pay again or close this tab.
          </p>
          {confirmation?.checkoutRef && (
            <p className="mt-4 text-xs font-mono text-muted-text">
              Reference: {confirmation.checkoutRef}
            </p>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 3. Empty Cart State
  // =========================================================================
  if (!cart || !pricing || pricing.lineItems.length === 0) {
    return (
      <div className="mx-auto max-w-xl py-12 text-center rounded-[12px] border border-border bg-[#f7f6f2] p-8">
        <ShoppingBag className="w-12 h-12 text-primary-green mx-auto mb-3" />
        <h1 className="font-serif text-2xl font-bold text-text">Your cart is empty</h1>
        <p className="text-sm font-medium text-muted-text mt-2 mb-6">
          Add spices, masalas, tea, or pasta to your cart before proceeding to checkout.
        </p>
        <Link
          href="/products"
          className="inline-flex items-center gap-2 px-6 py-3 rounded-[12px] bg-primary-green text-white font-semibold text-xs hover:bg-deep-green transition-colors"
        >
          <span>Explore Products</span>
        </Link>
      </div>
    );
  }

  const lines = cart.lines.edges.map((e) => e.node);

  const renderAddressFields = (
    addr: AddressFormState,
    setAddr: React.Dispatch<React.SetStateAction<AddressFormState>>,
    prefix: string
  ) => {
    const update = (k: keyof AddressFormState) => (
      e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>
    ) => {
      setAddr((prev) => ({ ...prev, [k]: e.target.value }));
      const errKey = `${prefix}.${k}`;
      if (fieldErrors[errKey]) {
        setFieldErrors((prev) => {
          const next = { ...prev };
          delete next[errKey];
          return next;
        });
      }
    };

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={labelClass} htmlFor={`${prefix}-firstName`}>
              First Name *
            </label>
            <input
              id={`${prefix}-firstName`}
              type="text"
              value={addr.firstName}
              onChange={update("firstName")}
              placeholder="e.g. Rajesh"
              className={inputClass}
            />
            {fieldErrors[`${prefix}.firstName`] && (
              <p className="mt-1 text-xs font-medium text-brand-red">
                {fieldErrors[`${prefix}.firstName`]}
              </p>
            )}
          </div>
          <div>
            <label className={labelClass} htmlFor={`${prefix}-lastName`}>
              Last Name
            </label>
            <input
              id={`${prefix}-lastName`}
              type="text"
              value={addr.lastName}
              onChange={update("lastName")}
              placeholder="e.g. Sharma"
              className={inputClass}
            />
          </div>
        </div>

        <div>
          <label className={labelClass} htmlFor={`${prefix}-phoneNumber`}>
            Mobile Number *
          </label>
          <input
            id={`${prefix}-phoneNumber`}
            type="tel"
            value={addr.phoneNumber}
            onChange={update("phoneNumber")}
            placeholder="+91 98765 43210"
            className={inputClass}
          />
          {fieldErrors[`${prefix}.phoneNumber`] && (
            <p className="mt-1 text-xs font-medium text-brand-red">
              {fieldErrors[`${prefix}.phoneNumber`]}
            </p>
          )}
        </div>

        <div>
          <label className={labelClass} htmlFor={`${prefix}-address1`}>
            Address Line 1 *
          </label>
          <input
            id={`${prefix}-address1`}
            type="text"
            value={addr.address1}
            onChange={update("address1")}
            placeholder="House / Flat No., Building, Street"
            className={inputClass}
          />
          {fieldErrors[`${prefix}.address1`] && (
            <p className="mt-1 text-xs font-medium text-brand-red">
              {fieldErrors[`${prefix}.address1`]}
            </p>
          )}
        </div>

        <div>
          <label className={labelClass} htmlFor={`${prefix}-address2`}>
            Apartment, Landmark (Optional)
          </label>
          <input
            id={`${prefix}-address2`}
            type="text"
            value={addr.address2}
            onChange={update("address2")}
            placeholder="Near landmark or locality"
            className={inputClass}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className={labelClass} htmlFor={`${prefix}-city`}>
              City *
            </label>
            <input
              id={`${prefix}-city`}
              type="text"
              value={addr.city}
              onChange={update("city")}
              placeholder="e.g. Cuttack"
              className={inputClass}
            />
            {fieldErrors[`${prefix}.city`] && (
              <p className="mt-1 text-xs font-medium text-brand-red">
                {fieldErrors[`${prefix}.city`]}
              </p>
            )}
          </div>
          <div>
            <label className={labelClass} htmlFor={`${prefix}-zoneCode`}>
              State *
            </label>
            <select
              id={`${prefix}-zoneCode`}
              value={addr.zoneCode}
              onChange={update("zoneCode")}
              className={inputClass}
            >
              {IN_STATES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
            {fieldErrors[`${prefix}.zoneCode`] && (
              <p className="mt-1 text-xs font-medium text-brand-red">
                {fieldErrors[`${prefix}.zoneCode`]}
              </p>
            )}
          </div>
          <div>
            <label className={labelClass} htmlFor={`${prefix}-zip`}>
              PIN Code *
            </label>
            <input
              id={`${prefix}-zip`}
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={addr.zip}
              onChange={update("zip")}
              placeholder="e.g. 753001"
              className={inputClass}
            />
            {fieldErrors[`${prefix}.zip`] && (
              <p className="mt-1 text-xs font-medium text-brand-red">
                {fieldErrors[`${prefix}.zip`]}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
        onReady={() => setScriptLoaded(true)}
      />

      <div className="mb-6 flex items-center justify-between">
        <div>
          <Link
            href="/cart"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-text hover:text-primary-green transition-colors mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Cart</span>
          </Link>
          <h1 className="font-serif text-3xl font-bold text-text tracking-tight">Checkout</h1>
        </div>
        <div className="hidden sm:flex items-center gap-1.5 text-xs font-semibold text-primary-green bg-soft-green px-3 py-1.5 rounded-full">
          <Lock className="w-3.5 h-3.5" />
          <span>256-Bit Encrypted Checkout</span>
        </div>
      </div>

      {errorBanner && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-2.5 rounded-[12px] border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-brand-red"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorBanner}</span>
        </div>
      )}

      <form onSubmit={handlePayNow} noValidate className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left: Customer & Delivery Details */}
        <div className="lg:col-span-7 space-y-6">
          <div className="rounded-[12px] border border-border bg-white p-5 sm:p-6 space-y-4">
            <h2 className="font-serif text-lg font-bold text-text">Contact Information</h2>
            <div>
              <label className={labelClass} htmlFor="checkout-email">
                Email Address *
              </label>
              <input
                id="checkout-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (fieldErrors.email) {
                    setFieldErrors((prev) => {
                      const next = { ...prev };
                      delete next.email;
                      return next;
                    });
                  }
                }}
                placeholder="you@example.com"
                className={inputClass}
              />
              {fieldErrors.email && (
                <p className="mt-1 text-xs font-medium text-brand-red">{fieldErrors.email}</p>
              )}
              <p className="mt-1.5 text-[11px] text-muted-text">
                Order confirmation and tracking updates will be sent to this email.
              </p>
            </div>
          </div>

          <div className="rounded-[12px] border border-border bg-white p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-serif text-lg font-bold text-text">Delivery Address</h2>
              <span className="text-[11px] font-semibold text-muted-text flex items-center gap-1">
                <Truck className="w-3.5 h-3.5 text-primary-green" /> Ships across India
              </span>
            </div>
            {renderAddressFields(shipping, setShipping, "shippingAddress")}
          </div>

          <div className="rounded-[12px] border border-border bg-white p-5 sm:p-6 space-y-4">
            <label className="flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={billingSameAsShipping}
                onChange={(e) => setBillingSameAsShipping(e.target.checked)}
                className="h-4 w-4 accent-[#168a4a] rounded"
              />
              <span className="text-sm font-medium text-text">
                Billing address is the same as delivery address
              </span>
            </label>

            {!billingSameAsShipping && (
              <div className="pt-3 border-t border-border">
                <h3 className="font-serif text-base font-bold text-text mb-3">Billing Address</h3>
                {renderAddressFields(billing, setBilling, "billingAddress")}
              </div>
            )}

            <div className="pt-2">
              <label className={labelClass} htmlFor="checkout-note">
                Order Note (Optional)
              </label>
              <textarea
                id="checkout-note"
                rows={2}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Any delivery instructions..."
                className={`${inputClass} resize-none`}
              />
            </div>
          </div>
        </div>

        {/* Right: Order Summary & Razorpay Pay Button */}
        <div className="lg:col-span-5">
          <div className="sticky top-24 rounded-[12px] border border-border bg-[#f7f6f2] p-5 sm:p-6 space-y-4">
            <h2 className="font-serif text-lg font-bold text-text">Order Summary</h2>

            <div className="divide-y divide-border/70 max-h-[280px] overflow-y-auto pr-1">
              {lines.map((line) => {
                const m = line.merchandise;
                const img = m.product.featuredImage?.url;
                return (
                  <div key={line.id} className="py-2.5 flex items-center gap-3">
                    <div className="relative h-12 w-12 shrink-0 rounded-lg border border-border bg-white overflow-hidden">
                      {img ? (
                        <Image
                          src={img}
                          alt={m.product.title}
                          fill
                          sizes="48px"
                          className="object-contain p-1"
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-text truncate">{m.product.title}</p>
                      <p className="text-[11px] text-muted-text">
                        {m.title !== "Default Title" ? `${m.title} · ` : ""}Qty {line.quantity}
                      </p>
                    </div>
                    <p className="text-xs font-bold text-text shrink-0">
                      {paiseToInr(
                        pricing.lineItems.find((i) => i.variantId === m.id)?.lineSubtotalPaise ?? 0
                      )}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="space-y-2 text-xs text-muted-text border-t border-b border-border py-3.5">
              <div className="flex justify-between">
                <span>Subtotal ({cart.totalQuantity} items)</span>
                <span className="font-bold text-text">{paiseToInr(pricing.subtotalPaise)}</span>
              </div>
              {pricing.discountPaise > 0 && (
                <div className="flex justify-between font-semibold text-primary-green">
                  <span>{pricing.offerTitle || "Offer Discount"}</span>
                  <span>−{paiseToInr(pricing.discountPaise)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>Delivery ({pricing.shippingTitle})</span>
                {pricing.shippingPaise === 0 ? (
                  <span className="font-bold uppercase tracking-wider text-primary-green">Free</span>
                ) : (
                  <span className="font-bold text-text">{paiseToInr(pricing.shippingPaise)}</span>
                )}
              </div>
              <div className="flex justify-between">
                <span>Taxes</span>
                <span>Inclusive of all taxes</span>
              </div>
            </div>

            <div className="flex justify-between items-baseline text-base font-bold text-text">
              <span>Total Payable</span>
              <span className="text-xl text-primary-green">{paiseToInr(pricing.totalPaise)}</span>
            </div>

            <div className="rounded-lg border border-primary-green/25 bg-white p-3 text-xs">
              <div className="flex items-center justify-between font-bold text-text">
                <span>Razorpay Secure Checkout</span>
                <span className="text-[10px] uppercase tracking-wider text-primary-green">
                  UPI · Cards · NetBanking
                </span>
              </div>
              <p className="mt-1 text-[11px] text-muted-text">
                Pay securely via UPI, Credit/Debit Card, NetBanking, or Wallets.
              </p>
            </div>

            <button
              type="submit"
              disabled={phase !== "idle" || !scriptLoaded}
              className="w-full h-12 rounded-xl bg-[#168a4a] hover:bg-[#0e6337] active:scale-[0.99] text-white font-bold text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-md hover:shadow-lg disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {phase === "creating" ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Preparing Checkout…</span>
                </>
              ) : phase === "verifying" ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Verifying Payment…</span>
                </>
              ) : phase === "paying" ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Complete Payment in Razorpay…</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" />
                  <span>Pay {inr(pricing.totalPaise / 100)}</span>
                </>
              )}
            </button>

            <div className="flex items-center justify-center gap-2 text-[11px] text-muted-text pt-1">
              <ShieldCheck className="w-4 h-4 text-primary-green shrink-0" />
              <span>100% Authentic Products · Secure Razorpay Verification</span>
            </div>
          </div>
        </div>
      </form>
    </>
  );
}
