import { env } from "cloudflare:workers";
import { stripeCheckoutSessionIdFromUrl } from "../purchases/sandbox-first-purchase-config.ts";
import { platformStripeCheckoutFlag, readPlatformStripe } from "./platform-stripe-config.ts";

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 300;

export class StripeGatewayError extends Error {
  public readonly code: "STRIPE_NOT_CONFIGURED" | "STRIPE_CHECKOUT_FAILED";
  public readonly status: number;

  constructor(
    code: "STRIPE_NOT_CONFIGURED" | "STRIPE_CHECKOUT_FAILED",
    message: string,
    status: number,
  ) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface StripeCheckoutSessionInput {
  checkoutId: string;
  metadataKey?: "payment_checkout_id" | "subscription_purchase_order_id";
  workspaceId?: string;
  subscriptionId?: string | null;
  planName: string;
  planDescription: string;
  amount: number;
  currency: string;
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
}

export interface StripeCheckoutSession {
  id: string;
  url: string;
  expiresAt: number | null;
}

export interface StripeCheckoutSessionStatus {
  id: string;
  paymentStatus: string | null;
  status: string | null;
  paymentIntentId: string | null;
  amountTotal: number | null;
  currency: string | null;
  metadata: Record<string, unknown>;
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

export function stripePaymentSucceeded(event: StripeWebhookEvent) {
  return (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
    event.data.object.payment_status === "paid" && event.data.object.status === "complete";
}

export function matchesStripePayment(event: StripeWebhookEvent, order: {
  id: string; workspaceId: string; subscriptionId: string | null; sessionId: string | null; intentId: string | null;
  amount: number; currency: string; metadataKey: "payment_checkout_id" | "subscription_purchase_order_id";
}) {
  const object = event.data.object;
  const metadata = object.metadata as Record<string, unknown> | undefined;
  if (!order.sessionId || metadata?.[order.metadataKey] !== order.id ||
      (metadata.workspace_id !== undefined && metadata.workspace_id !== order.workspaceId) ||
      (metadata.subscription_id !== undefined && metadata.subscription_id !== order.subscriptionId)) return false;
  if (event.type === "payment_intent.payment_failed") {
    return typeof object.id === "string" && /^pi_[A-Za-z0-9]+$/.test(object.id) &&
      order.intentId === object.id && object.amount === order.amount && object.currency === order.currency.toLowerCase();
  }
  const intent = object.payment_intent;
  return object.id === order.sessionId && object.client_reference_id === order.id && object.mode === "payment" &&
    object.amount_total === order.amount && object.currency === order.currency.toLowerCase() &&
    (!order.intentId || intent === order.intentId || (event.type === "checkout.session.expired" && intent === null)) &&
    (!stripePaymentSucceeded(event) || (typeof intent === "string" && /^pi_[A-Za-z0-9]+$/.test(intent)));
}

function binding(name: string): string | null {
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function getStripeWebhookSecret(): string | null {
  const configured = platformStripeConfiguration();
  return configured.status === "ready" ? configured.signingSecret :
    configured.status === "legacy" ? binding("STRIPE_WEBHOOK_SECRET") : null;
}

export function platformStripeConfiguration() {
  return (env.TECHLONG_PLATFORM_STRIPE_CONFIGURATION as ReturnType<typeof readPlatformStripe> | undefined) ?? readPlatformStripe(env);
}

export function stripePaymentDiagnostic(): string {
  const config = platformStripeConfiguration();
  if ((config.status === "ready" || config.status === "legacy") && binding(platformStripeCheckoutFlag) === "false") return "STRIPE_CHECKOUT_DRAINING";
  return config.status === "invalid" ? config.reason :
    config.status === "disabled" ? "STRIPE_DISABLED" : "STRIPE_NOT_CONFIGURED";
}

function gatewayCredentials() {
  const config = platformStripeConfiguration();
  return config.status === "ready" ? { key: config.key, mode: config.mode } :
    { key: config.status === "legacy" ? binding("STRIPE_SECRET_KEY") : null, mode: undefined };
}

export function hasStripeSecretKey(): boolean {
  return Boolean(gatewayCredentials().key);
}

export function hasStripePaymentConfiguration(): boolean {
  return binding(platformStripeCheckoutFlag) !== "false" &&
    hasStripeSecretKey() && Boolean(getStripeWebhookSecret());
}

export function stripeCheckoutOrigin(request: Request): string | null {
  const { origin, hostname, protocol } = new URL(request.url);
  const config = platformStripeConfiguration();
  if (config.status === "ready" && config.origin &&
      (origin !== config.origin || request.headers.get("origin") !== config.origin)) return null;
  return protocol === "https:" || hostname === "localhost" || hostname === "127.0.0.1" ? origin : null;
}

export function stripeCheckoutRequestBody(input: StripeCheckoutSessionInput, scoped: boolean): string {
  const body = new URLSearchParams();
  body.set("mode", "payment");
  if (scoped) body.set("payment_method_types[0]", "card");
  body.set("success_url", input.successUrl);
  body.set("cancel_url", input.cancelUrl);
  body.set("client_reference_id", input.checkoutId);
  body.set("customer_email", input.customerEmail);
  body.set("line_items[0][price_data][currency]", input.currency.toLowerCase());
  body.set("line_items[0][price_data][unit_amount]", String(input.amount));
  body.set("line_items[0][price_data][product_data][name]", input.planName);
  if (input.planDescription) {
    body.set(
      "line_items[0][price_data][product_data][description]",
      input.planDescription,
    );
  }
  body.set("line_items[0][quantity]", "1");
  const metadataKey = input.metadataKey ?? "payment_checkout_id";
  body.set(`metadata[${metadataKey}]`, input.checkoutId);
  body.set(`payment_intent_data[metadata][${metadataKey}]`, input.checkoutId);
  for (const [key, value] of [["workspace_id", input.workspaceId], ["subscription_id", input.subscriptionId]]) {
    if (value) {
      body.set(`metadata[${key}]`, value);
      body.set(`payment_intent_data[metadata][${key}]`, value);
    }
  }
  return body.toString();
}

export async function createStripeCheckoutSession(
  input: StripeCheckoutSessionInput,
  scope?: { testKey: string } | { key: string; mode: "test" | "live"; verifyOrder?: boolean },
): Promise<StripeCheckoutSession> {
  if (binding(platformStripeCheckoutFlag) === "false") {
    throw new StripeGatewayError("STRIPE_NOT_CONFIGURED", "平台正在停用在线支付，暂时无法创建付款会话。", 503);
  }
  const configured = gatewayCredentials();
  const mode = scope ? ("testKey" in scope ? "test" : scope.mode) : configured.mode;
  const strictOrder = scope ? "verifyOrder" in scope && scope.verifyOrder === true : mode !== undefined;
  const secretKey = scope ? ("testKey" in scope ? scope.testKey : scope.key) : configured.key;
  if (!secretKey || (mode && (!/^(?:sk|rk)_(?:test|live)_[A-Za-z0-9_]{8,}$/.test(secretKey) ||
      secretKey.split("_")[1] !== mode))) {
    throw new StripeGatewayError(
      "STRIPE_NOT_CONFIGURED",
      "在线支付尚未配置，请联系平台管理员。",
      503,
    );
  }

  let response: Response;
  try {
    response = await fetch(`${STRIPE_API_BASE}/checkout/sessions`, {
      method: "POST",
      redirect: "error",
      ...(strictOrder ? { signal: AbortSignal.timeout(15_000) } : {}),
      headers: {
        authorization: `Bearer ${secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": `checkout_${input.checkoutId}`,
      },
      body: stripeCheckoutRequestBody(input, Boolean(scope || mode)),
    });
  } catch {
    throw new StripeGatewayError(
      "STRIPE_CHECKOUT_FAILED",
      "暂时无法连接在线支付服务，请稍后重试。",
      502,
    );
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const id = typeof payload?.id === "string" ? payload.id : "";
  const url = typeof payload?.url === "string" ? payload.url : "";
  const metadata = payload?.metadata as Record<string, unknown> | null | undefined;
  const matchingOrder = payload?.client_reference_id === input.checkoutId &&
    metadata?.[input.metadataKey ?? "payment_checkout_id"] === input.checkoutId &&
    payload.mode === "payment" && payload.status === "open" && payload.payment_status === "unpaid" &&
    payload.amount_total === input.amount && payload.currency === input.currency.toLowerCase();
  if (!response.ok || !id || (strictOrder && !matchingOrder) || (mode
      ? payload?.livemode !== (mode === "live") || stripeCheckoutSessionIdFromUrl(url, mode) !== id
      : !isStripeCheckoutUrl(url))) {
    throw new StripeGatewayError(
      "STRIPE_CHECKOUT_FAILED",
      "无法创建在线支付页面，请稍后重试。",
      502,
    );
  }

  const expiresAt =
    typeof payload?.expires_at === "number" && Number.isSafeInteger(payload.expires_at) && Number.isSafeInteger(payload.expires_at * 1000)
      ? payload.expires_at * 1000
      : null;

  return { id, url, expiresAt };
}

export async function retrieveStripeCheckoutSession(
  sessionId: string,
): Promise<StripeCheckoutSessionStatus> {
  const { key: secretKey, mode } = gatewayCredentials();
  if (!secretKey) {
    throw new StripeGatewayError(
      "STRIPE_NOT_CONFIGURED",
      "在线支付尚未配置，请联系平台管理员。",
      503,
    );
  }
  if (!isStripeCheckoutSessionId(sessionId) || (mode && !sessionId.startsWith(`cs_${mode}_`))) {
    throw new StripeGatewayError(
      "STRIPE_CHECKOUT_FAILED",
      "Stripe 付款会话编号无效。",
      400,
    );
  }

  let response: Response;
  try {
    response = await fetch(
      `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}`,
      { redirect: "error", signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${secretKey}` } },
    );
  } catch {
    throw new StripeGatewayError(
      "STRIPE_CHECKOUT_FAILED",
      "暂时无法连接在线支付服务，请稍后重试。",
      502,
    );
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || payload?.id !== sessionId || (mode && payload.livemode !== (mode === "live"))) {
    throw new StripeGatewayError(
      "STRIPE_CHECKOUT_FAILED",
      "暂时无法核对 Stripe 付款状态，请稍后重试。",
      502,
    );
  }

  return stripeCheckoutSessionStatus(payload, sessionId);
}

export async function expireStripeCheckoutSession(
  sessionId: string,
): Promise<StripeCheckoutSessionStatus> {
  const { key: secretKey, mode } = gatewayCredentials();
  if (!secretKey) {
    throw new StripeGatewayError(
      "STRIPE_NOT_CONFIGURED",
      "在线支付尚未配置，请联系平台管理员。",
      503,
    );
  }
  if (!isStripeCheckoutSessionId(sessionId) || (mode && !sessionId.startsWith(`cs_${mode}_`))) {
    throw new StripeGatewayError(
      "STRIPE_CHECKOUT_FAILED",
      "Stripe 付款会话编号无效。",
      400,
    );
  }

  let response: Response | null = null;
  try {
    response = await fetch(
      `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          authorization: `Bearer ${secretKey}`,
          "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": `expire_${sessionId}`,
        },
      },
    );
  } catch {
    // The request may have reached Stripe even if the response was lost.
    // Retrieve below before deciding whether the local order can be released.
  }

  const payload = response
    ? ((await response.json().catch(() => null)) as Record<string, unknown> | null)
    : null;
  if (response?.ok && payload?.id === sessionId && (!mode || payload.livemode === (mode === "live"))) {
    return stripeCheckoutSessionStatus(payload, sessionId);
  }

  const current = await retrieveStripeCheckoutSession(sessionId);
  if (
    current.status === "expired" ||
    current.status === "complete" ||
    current.paymentStatus === "paid"
  ) {
    return current;
  }
  throw new StripeGatewayError(
    "STRIPE_CHECKOUT_FAILED",
    "暂时无法安全取消 Stripe 付款页面，请稍后重试。",
    502,
  );
}

function stripeCheckoutSessionStatus(
  payload: Record<string, unknown>,
  sessionId: string,
): StripeCheckoutSessionStatus {
  return {
    id: sessionId,
    paymentStatus: typeof payload.payment_status === "string" ? payload.payment_status : null,
    status: typeof payload.status === "string" ? payload.status : null,
    paymentIntentId: typeof payload.payment_intent === "string" ? payload.payment_intent : null,
    amountTotal:
      typeof payload.amount_total === "number" &&
      Number.isSafeInteger(payload.amount_total)
        ? payload.amount_total
        : null,
    currency:
      typeof payload.currency === "string" ? payload.currency : null,
    metadata:
      payload.metadata && typeof payload.metadata === "object" && !Array.isArray(payload.metadata)
        ? (payload.metadata as Record<string, unknown>)
        : {},
  };
}

function isStripeCheckoutSessionId(value: string): boolean {
  return /^cs_(?:test_|live_)?[A-Za-z0-9]+$/.test(value);
}

export async function verifyStripeWebhook(
  payload: string,
  signatureHeader: string | null,
  webhookSecret: string,
  toleranceSeconds = DEFAULT_SIGNATURE_TOLERANCE_SECONDS,
): Promise<StripeWebhookEvent> {
  const parsedSignature = parseSignatureHeader(signatureHeader);
  if (!parsedSignature || !isFreshTimestamp(parsedSignature.timestamp, toleranceSeconds)) {
    throw new Error("Invalid Stripe webhook signature.");
  }

  const signedPayload = `${parsedSignature.timestamp}.${payload}`;
  const expected = await hmacSha256Hex(webhookSecret, signedPayload);
  if (!parsedSignature.signatures.some((signature) => constantTimeEqual(signature, expected))) {
    throw new Error("Invalid Stripe webhook signature.");
  }

  const event = JSON.parse(payload) as unknown;
  if (!isStripeWebhookEvent(event)) {
    throw new Error("Invalid Stripe webhook payload.");
  }
  return event;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest));
}

export async function readStripeWebhookPayload(request: Request): Promise<string> {
  // Reject invalid UTF-8 and retain a BOM, so encoding the string for signature
  // and payload hashing uses the exact request bytes.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await request.arrayBuffer());
}

export function stripeOriginalEventSha256(event: StripeWebhookEvent, payloadHash: string): Promise<string> {
  return sha256Hex(`stripe-original-payment/v1:${event.id}:${event.type}:${payloadHash}`);
}

function isStripeCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "stripe.com" || url.hostname.endsWith(".stripe.com"))
    );
  } catch {
    return false;
  }
}

function parseSignatureHeader(value: string | null): {
  timestamp: number;
  signatures: string[];
} | null {
  if (!value) return null;

  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const item of value.split(",")) {
    const [key, rawValue] = item.split("=", 2);
    if (key === "t" && rawValue && /^\d+$/.test(rawValue)) {
      const parsed = Number(rawValue);
      if (Number.isSafeInteger(parsed)) timestamp = parsed;
    }
    if (key === "v1" && rawValue && /^[0-9a-f]{64}$/i.test(rawValue)) {
      signatures.push(rawValue.toLowerCase());
    }
  }
  return timestamp && signatures.length ? { timestamp, signatures } : null;
}

function isFreshTimestamp(timestamp: number, toleranceSeconds: number): boolean {
  return Math.abs(Math.floor(Date.now() / 1000) - timestamp) <= toleranceSeconds;
}

async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return toHex(new Uint8Array(signature));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

function isStripeWebhookEvent(value: unknown): value is StripeWebhookEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Record<string, unknown>;
  const data = event.data;
  return (
    typeof event.id === "string" &&
    typeof event.type === "string" &&
    Boolean(data) &&
    typeof data === "object" &&
    Boolean((data as Record<string, unknown>).object) &&
    typeof (data as Record<string, unknown>).object === "object"
  );
}
