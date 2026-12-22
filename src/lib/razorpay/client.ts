import "server-only";

export class RazorpayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RazorpayConfigError";
  }
}

export class RazorpayApiError extends Error {
  public status: number;
  public code?: string;
  public description?: string;
  constructor(message: string, status: number, code?: string, description?: string) {
    super(message);
    this.name = "RazorpayApiError";
    this.status = status;
    this.code = code;
    this.description = description;
  }
}

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret?: string;
}

function cleanEnv(val?: string): string {
  return (val || "").replace(/^["']|["']$/g, "").trim();
}

export function getRazorpayCredentials(): RazorpayCredentials {
  const keyId = cleanEnv(process.env.RAZORPAY_KEY_ID);
  const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET);
  const webhookSecret = cleanEnv(process.env.RAZORPAY_WEBHOOK_SECRET) || undefined;

  if (!keyId) {
    throw new RazorpayConfigError("Missing required RAZORPAY_KEY_ID environment variable.");
  }
  if (!keySecret) {
    throw new RazorpayConfigError("Missing required RAZORPAY_KEY_SECRET environment variable.");
  }

  return { keyId, keySecret, webhookSecret };
}

export interface RazorpayOrder {
  id: string;
  entity: "order";
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt: string | null;
  status: "created" | "attempted" | "paid";
  attempts: number;
  notes: Record<string, string>;
  created_at: number;
}

export interface RazorpayPayment {
  id: string;
  entity: "payment";
  amount: number;
  currency: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  order_id: string | null;
  method: string;
  captured: boolean;
  email: string;
  contact: string;
  error_code?: string | null;
  error_description?: string | null;
  error_reason?: string | null;
  notes: Record<string, string>;
  created_at: number;
}

async function razorpayRequest<T>(
  path: string,
  options: { method?: "GET" | "POST"; body?: Record<string, unknown> } = {}
): Promise<T> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");

  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method: options.method ?? "GET",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const errObj = (data as { error?: { code?: string; description?: string } })?.error;
    throw new RazorpayApiError(
      errObj?.description || `Razorpay API error (HTTP ${res.status})`,
      res.status,
      errObj?.code,
      errObj?.description
    );
  }

  return data as T;
}

export async function createRazorpayOrder(params: {
  amountPaise: number;
  currency?: "INR";
  receipt: string;
  notes?: Record<string, string>;
}): Promise<RazorpayOrder> {
  return razorpayRequest<RazorpayOrder>("/orders", {
    method: "POST",
    body: {
      amount: params.amountPaise,
      currency: params.currency ?? "INR",
      receipt: params.receipt,
      payment_capture: 1,
      notes: params.notes ?? {},
    },
  });
}

export async function fetchRazorpayOrder(orderId: string): Promise<RazorpayOrder> {
  return razorpayRequest<RazorpayOrder>(`/orders/${encodeURIComponent(orderId)}`);
}

export async function fetchRazorpayOrderPayments(
  orderId: string
): Promise<{ items: RazorpayPayment[] }> {
  return razorpayRequest<{ items: RazorpayPayment[] }>(
    `/orders/${encodeURIComponent(orderId)}/payments`
  );
}

export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPayment> {
  return razorpayRequest<RazorpayPayment>(`/payments/${encodeURIComponent(paymentId)}`);
}

export async function captureRazorpayPayment(
  paymentId: string,
  amountPaise: number,
  currency: "INR" = "INR"
): Promise<RazorpayPayment> {
  return razorpayRequest<RazorpayPayment>(`/payments/${encodeURIComponent(paymentId)}/capture`, {
    method: "POST",
    body: { amount: amountPaise, currency },
  });
}
