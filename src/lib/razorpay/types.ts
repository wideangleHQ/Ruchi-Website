export type PaymentCheckoutState =
  | "CHECKOUT_CREATED"
  | "PAYMENT_PENDING"
  | "PAYMENT_AUTHORIZED"
  | "PAYMENT_CAPTURED"
  | "ORDER_PROCESSING"
  | "ORDER_CREATED"
  | "PAYMENT_FAILED"
  | "REFUND_PENDING"
  | "REFUNDED"
  | "RECONCILIATION_REQUIRED";

export interface CheckoutAddressInput {
  firstName: string;
  lastName?: string;
  address1: string;
  address2?: string;
  city: string;
  zoneCode: string;
  zip: string;
  phoneNumber: string;
}

export interface CheckoutCustomerInput {
  email: string;
  shippingAddress: CheckoutAddressInput;
  billingSameAsShipping: boolean;
  billingAddress?: CheckoutAddressInput;
  note?: string;
}

export interface AuthoritativeCartPricing {
  subtotalPaise: number;
  discountPaise: number;
  offerPercent: number | null;
  offerTitle: string | null;
  afterDiscountPaise: number;
  shippingPaise: number;
  shippingTitle: string;
  totalPaise: number;
  currency: "INR";
  lineItems: Array<{
    variantId: string;
    productTitle: string;
    variantTitle: string;
    quantity: number;
    unitPricePaise: number;
    lineSubtotalPaise: number;
  }>;
}

export interface CreateCheckoutOrderResponse {
  checkoutRef: string;
  razorpayOrderId: string;
  shopifyDraftOrderId: string;
  amountPaise: number;
  currency: "INR";
  keyId: string;
  prefill: {
    name: string;
    email: string;
    contact: string;
  };
  summary: AuthoritativeCartPricing;
}

export interface OrderConfirmationResult {
  status: PaymentCheckoutState;
  checkoutRef: string;
  shopifyOrderId?: string;
  shopifyOrderName?: string;
  shopifyOrderStatusUrl?: string | null;
  razorpayOrderId: string;
  razorpayPaymentId?: string;
  amountPaise: number;
  currency: "INR";
  duplicate?: boolean;
  message?: string;
}
