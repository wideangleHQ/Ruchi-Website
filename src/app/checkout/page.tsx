import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCartFromCookies } from "@/lib/shopify/cart-actions";
import { CA_COOKIES, getCustomer } from "@/lib/shopify/customer-account";
import { calculateAuthoritativePricing, CheckoutPricingError } from "@/lib/razorpay/pricing";
import {
  isShopifyHostedCheckoutEnabled,
  isValidShopifyCheckoutUrl,
} from "@/lib/razorpay/checkout-config";
import { getCartIssues } from "@/utils/cart-health";
import { CheckoutClient } from "@/components/checkout/checkout-client";

export const metadata: Metadata = {
  title: "Checkout",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ razorpayOrderId?: string; ref?: string }>;
}) {
  const params = await searchParams;
  const [cart, cookieStore] = await Promise.all([getCartFromCookies(), cookies()]);

  // Temporary production mode: route direct /checkout visits to Shopify-hosted checkout
  // unless returning with an existing Razorpay order recovery reference.
  if (isShopifyHostedCheckoutEnabled() && !params.razorpayOrderId) {
    if (cart && getCartIssues(cart).length === 0 && isValidShopifyCheckoutUrl(cart.checkoutUrl)) {
      redirect(cart.checkoutUrl);
    }
    redirect("/cart");
  }

  const accessToken = cookieStore.get(CA_COOKIES.access)?.value;
  const customer = accessToken ? await getCustomer(accessToken) : null;

  let pricing = null;
  if (cart && cart.lines.edges.length > 0) {
    try {
      pricing = calculateAuthoritativePricing(cart);
    } catch (err) {
      if (err instanceof CheckoutPricingError && err.issues.length > 0) {
        redirect("/cart");
      }
    }
  }

  return (
    <div className="bg-white py-8 sm:py-10 min-h-[70vh]">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <CheckoutClient
          cart={cart}
          pricing={pricing}
          customer={customer}
          initialRecoveryOrderId={params.razorpayOrderId}
          initialRecoveryRef={params.ref}
        />
      </div>
    </div>
  );
}
