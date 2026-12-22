import "server-only";
import { shopifyAdminFetch } from "./admin-client";
import type { AuthoritativeCartPricing, CheckoutAddressInput, CheckoutCustomerInput } from "../razorpay/types";

export interface ShopifyDraftOrderRecord {
  id: string;
  name: string;
  status: "OPEN" | "INVOICE_SENT" | "COMPLETED";
  totalPricePaise: number;
  currencyCode: string;
  tags: string[];
  note: string | null;
  customAttributes: Array<{ key: string; value: string | null }>;
  order: {
    id: string;
    name: string;
    displayFinancialStatus: string | null;
    statusPageUrl: string | null;
    totalPricePaise: number;
  } | null;
}

function toShopifyAddress(addr: CheckoutAddressInput) {
  return {
    firstName: addr.firstName,
    lastName: addr.lastName || "",
    address1: addr.address1,
    address2: addr.address2 || "",
    city: addr.city,
    provinceCode: addr.zoneCode,
    countryCode: "IN",
    zip: addr.zip,
    phone: addr.phoneNumber,
  };
}

function parseDraftOrderNode(node: {
  id: string;
  name: string;
  status: "OPEN" | "INVOICE_SENT" | "COMPLETED";
  totalPriceSet?: { shopMoney?: { amount: string; currencyCode: string } };
  tags?: string[];
  note?: string | null;
  customAttributes?: Array<{ key: string; value: string | null }>;
  order?: {
    id: string;
    name: string;
    displayFinancialStatus?: string | null;
    statusPageUrl?: string | null;
    totalPriceSet?: { shopMoney?: { amount: string; currencyCode: string } };
  } | null;
}): ShopifyDraftOrderRecord {
  const amountStr = node.totalPriceSet?.shopMoney?.amount ?? "0";
  const totalPricePaise = Math.round(parseFloat(amountStr) * 100);
  const orderAmountStr = node.order?.totalPriceSet?.shopMoney?.amount ?? amountStr;
  return {
    id: node.id,
    name: node.name,
    status: node.status,
    totalPricePaise,
    currencyCode: node.totalPriceSet?.shopMoney?.currencyCode ?? "INR",
    tags: node.tags ?? [],
    note: node.note ?? null,
    customAttributes: node.customAttributes ?? [],
    order: node.order
      ? {
          id: node.order.id,
          name: node.order.name,
          displayFinancialStatus: node.order.displayFinancialStatus ?? null,
          statusPageUrl: node.order.statusPageUrl ?? null,
          totalPricePaise: Math.round(parseFloat(orderAmountStr) * 100),
        }
      : null,
  };
}

const DRAFT_ORDER_FIELDS = /* GraphQL */ `
  id
  name
  status
  tags
  note
  totalPriceSet {
    shopMoney {
      amount
      currencyCode
    }
  }
  customAttributes {
    key
    value
  }
  order {
    id
    name
    displayFinancialStatus
    statusPageUrl
    totalPriceSet {
      shopMoney {
        amount
        currencyCode
      }
    }
  }
`;

export async function createShopifyDraftOrder(params: {
  checkoutRef: string;
  cartId: string;
  customer: CheckoutCustomerInput;
  pricing: AuthoritativeCartPricing;
}): Promise<ShopifyDraftOrderRecord> {
  const { checkoutRef, cartId, customer, pricing } = params;
  const billing = customer.billingSameAsShipping
    ? customer.shippingAddress
    : customer.billingAddress ?? customer.shippingAddress;

  const input: Record<string, unknown> = {
    email: customer.email,
    phone: customer.shippingAddress.phoneNumber,
    shippingAddress: toShopifyAddress(customer.shippingAddress),
    billingAddress: toShopifyAddress(billing),
    lineItems: pricing.lineItems.map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
    })),
    shippingLine: {
      title: pricing.shippingTitle,
      price: (pricing.shippingPaise / 100).toFixed(2),
    },
    tags: ["razorpay-checkout", `ref:${checkoutRef}`, "state:CHECKOUT_CREATED"],
    note: [
      customer.note ? `Customer note: ${customer.note}` : null,
      `Checkout Ref: ${checkoutRef}`,
      `Payment Gateway: Razorpay`,
    ]
      .filter(Boolean)
      .join("\n"),
    customAttributes: [
      { key: "checkout_ref", value: checkoutRef },
      { key: "payment_state", value: "CHECKOUT_CREATED" },
      { key: "cart_id", value: cartId },
      { key: "expected_amount_paise", value: String(pricing.totalPaise) },
      { key: "payment_gateway", value: "Razorpay" },
    ],
  };

  if (pricing.discountPaise > 0) {
    input.appliedDiscount = {
      title: pricing.offerTitle || "Order Offer",
      description: `Ruchi Foodline ${pricing.offerPercent ?? ""}% offer`,
      value: Number((pricing.discountPaise / 100).toFixed(2)),
      valueType: "FIXED_AMOUNT",
    };
  }

  const data = await shopifyAdminFetch<{
    draftOrderCreate: {
      draftOrder: Parameters<typeof parseDraftOrderNode>[0] | null;
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  }>({
    query: /* GraphQL */ `
      mutation CreateDraftOrder($input: DraftOrderInput!) {
        draftOrderCreate(input: $input) {
          draftOrder {
            ${DRAFT_ORDER_FIELDS}
          }
          userErrors {
            field
            message
          }
        }
      }
    `,
    variables: { input },
  });

  if (data.draftOrderCreate.userErrors?.length) {
    throw new Error(
      `Shopify draftOrderCreate failed: ${data.draftOrderCreate.userErrors.map((e) => e.message).join("; ")}`
    );
  }
  if (!data.draftOrderCreate.draftOrder) {
    throw new Error("Shopify draftOrderCreate returned no draftOrder.");
  }

  return parseDraftOrderNode(data.draftOrderCreate.draftOrder);
}

export async function getShopifyDraftOrder(
  draftOrderId: string
): Promise<ShopifyDraftOrderRecord | null> {
  const data = await shopifyAdminFetch<{
    draftOrder: Parameters<typeof parseDraftOrderNode>[0] | null;
  }>({
    query: /* GraphQL */ `
      query GetDraftOrder($id: ID!) {
        draftOrder(id: $id) {
          ${DRAFT_ORDER_FIELDS}
        }
      }
    `,
    variables: { id: draftOrderId },
  });

  return data.draftOrder ? parseDraftOrderNode(data.draftOrder) : null;
}

export async function updateShopifyDraftOrder(
  draftOrderId: string,
  patch: {
    tags?: string[];
    customAttributes?: Array<{ key: string; value: string }>;
    note?: string;
  }
): Promise<ShopifyDraftOrderRecord> {
  const data = await shopifyAdminFetch<{
    draftOrderUpdate: {
      draftOrder: Parameters<typeof parseDraftOrderNode>[0] | null;
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  }>({
    query: /* GraphQL */ `
      mutation UpdateDraftOrder($id: ID!, $input: DraftOrderInput!) {
        draftOrderUpdate(id: $id, input: $input) {
          draftOrder {
            ${DRAFT_ORDER_FIELDS}
          }
          userErrors {
            field
            message
          }
        }
      }
    `,
    variables: { id: draftOrderId, input: patch },
  });

  if (data.draftOrderUpdate.userErrors?.length) {
    throw new Error(
      `Shopify draftOrderUpdate failed: ${data.draftOrderUpdate.userErrors.map((e) => e.message).join("; ")}`
    );
  }
  if (!data.draftOrderUpdate.draftOrder) {
    throw new Error("Shopify draftOrderUpdate returned no draftOrder.");
  }

  return parseDraftOrderNode(data.draftOrderUpdate.draftOrder);
}

export async function completeShopifyDraftOrder(
  draftOrderId: string
): Promise<ShopifyDraftOrderRecord> {
  const data = await shopifyAdminFetch<{
    draftOrderComplete: {
      draftOrder: Parameters<typeof parseDraftOrderNode>[0] | null;
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  }>({
    query: /* GraphQL */ `
      mutation CompleteDraftOrder($id: ID!) {
        draftOrderComplete(id: $id, paymentPending: false) {
          draftOrder {
            ${DRAFT_ORDER_FIELDS}
          }
          userErrors {
            field
            message
          }
        }
      }
    `,
    variables: { id: draftOrderId },
  });

  if (data.draftOrderComplete.userErrors?.length) {
    throw new Error(
      `Shopify draftOrderComplete failed: ${data.draftOrderComplete.userErrors.map((e) => e.message).join("; ")}`
    );
  }
  if (!data.draftOrderComplete.draftOrder) {
    throw new Error("Shopify draftOrderComplete returned no draftOrder.");
  }

  return parseDraftOrderNode(data.draftOrderComplete.draftOrder);
}

export async function updateShopifyOrderMetadata(
  orderId: string,
  patch: {
    tags?: string[];
    customAttributes?: Array<{ key: string; value: string }>;
    note?: string;
  }
): Promise<void> {
  const data = await shopifyAdminFetch<{
    orderUpdate: {
      order: { id: string } | null;
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  }>({
    query: /* GraphQL */ `
      mutation UpdateOrderMetadata($input: OrderInput!) {
        orderUpdate(input: $input) {
          order {
            id
          }
          userErrors {
            field
            message
          }
        }
      }
    `,
    variables: {
      input: {
        id: orderId,
        ...patch,
      },
    },
  });

  if (data.orderUpdate.userErrors?.length) {
    console.warn(
      "[shopify/orders] orderUpdate userErrors:",
      data.orderUpdate.userErrors.map((e) => e.message).join("; ")
    );
  }
}
