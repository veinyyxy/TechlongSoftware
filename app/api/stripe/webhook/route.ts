import { env } from "cloudflare:workers";
import { withStripeWebhookDatabase } from "@/db";
import { getStripeWebhookSecret, platformStripeConfiguration, readStripeWebhookPayload, sha256Hex, stripePaymentDiagnostic, stripePaymentSucceeded,
  verifyStripeWebhook, type StripeWebhookEvent } from "@/lib/payments/stripe";
import { processStripeWebhookEvent, StripeFulfillmentUnavailable } from "@/lib/payments/management";
import { readStripeSubscriptionSettlement, signedOriginalStripeEventMatches, stripeOriginalEventBindingMatches } from "@/lib/payments/subscription-settlement";
import { sandboxFirstPurchaseSelected, sandboxPurchaseWebhook } from "@/lib/purchases/sandbox-first-purchase-runtime";
import { portableFirstPurchaseConfig, portableFirstPurchaseSelected, portablePurchaseWebhook } from "@/lib/purchases/portable-first-purchase-runtime";

export const dynamic = "force-dynamic";

type Delivery = { handled: boolean; duplicate: boolean; portable?: boolean; reviewRequired?: boolean };
type NativeWebhook = ApplicationDatabase & {
  verifyDelivery<T>(key: string, apply: (db: ApplicationDatabase) => Promise<T>,
    read: (db: ApplicationDatabase, result?: T) => Promise<T>): Promise<T>;
};

async function verifyNativeDelivery(payload: string, signature: string | null, event: StripeWebhookEvent, payloadHash: string, portableOnly = false) {
  const db = env.TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB as NativeWebhook | undefined;
  if (typeof db?.verifyDelivery !== "function") throw Error("STRIPE_WEBHOOK_DATABASE_UNAVAILABLE");
  const object = event.data.object;
  const metadata = object.metadata as Record<string, unknown> | undefined;
  const purchaseOrder = metadata?.subscription_purchase_order_id;
  const checkout = metadata?.payment_checkout_id;
  const target = purchaseOrder ?? checkout;
  if (typeof target !== "string" || !/^(?:ord|chk)_[a-zA-Z0-9_-]{1,150}$/.test(target) ||
      (purchaseOrder !== undefined && checkout !== undefined)) return { handled: false, duplicate: false };
  return db.verifyDelivery<Delivery>(`platform-stripe:${target}`, async transaction => {
    if (purchaseOrder && portableFirstPurchaseSelected() && stripePaymentSucceeded(event)) {
      const outcome = await portablePurchaseWebhook(payload, signature, transaction);
      if (outcome === "accepted" || outcome === "duplicate") return { handled: outcome === "accepted", duplicate: outcome === "duplicate", portable: true };
    }
    if (portableOnly) return { handled: false, duplicate: false };
    return withStripeWebhookDatabase(transaction, () => processStripeWebhookEvent({ event, payloadHash, billingOnly: true, strict: true }));
  }, async (reader, result) => {
    if (!result) throw Error("STRIPE_DELIVERY_UNCONFIRMED");
    if (!result.handled && !result.duplicate) return result;
    if (result.portable) {
      const row = await reader.prepare(`SELECT 1 AS confirmed FROM public.subscription_purchase_orders o
        JOIN public.payment_records p ON p.id = o.payment_record_id AND p.workspace_id = o.workspace_id
        JOIN public.subscriptions s ON s.id = o.subscription_id AND s.workspace_id = o.workspace_id AND s.product_id = o.product_id
        JOIN public.payment_webhook_events original ON original.provider = 'stripe' AND original.provider_event_id = p.provider_event_id
          AND original.purchase_order_id = o.id AND original.checkout_session_id IS NULL AND original.processing_status = 'processed'
          AND original.event_type IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded')
          AND original.payload_hash ~ '^[0-9a-f]{64}$'
        CROSS JOIN (VALUES (?::text, ?::text, ?::text)) AS delivery(event_id, event_type, payload_hash)
        WHERE o.id = ? AND o.status = 'paid' AND p.status = 'paid' AND p.subscription_id = o.subscription_id
          AND o.provider = 'stripe' AND p.provider = 'stripe' AND p.amount = o.amount AND upper(p.currency) = upper(o.currency)
          AND o.provider_session_id = ? AND o.provider_payment_id = ? AND p.provider_payment_id = o.provider_payment_id
          AND (CASE WHEN p.stripe_original_event_sha256 IS NULL THEN ${signedOriginalStripeEventMatches}
            ELSE ${stripeOriginalEventBindingMatches} END)
          AND NOT EXISTS (SELECT FROM public.payment_webhook_events received
            WHERE received.provider = 'stripe' AND received.provider_event_id = delivery.event_id
              AND (received.purchase_order_id IS DISTINCT FROM o.id OR received.checkout_session_id IS NOT NULL
                OR received.processing_status IS DISTINCT FROM 'processed' OR received.event_type IS DISTINCT FROM delivery.event_type
                OR received.payload_hash IS DISTINCT FROM delivery.payload_hash))`)
        .bind(event.id, event.type, payloadHash, target, String(object.id), String(object.payment_intent)).first<{ confirmed: number }>();
      if (row?.confirmed !== 1) throw Error("STRIPE_DELIVERY_UNCONFIRMED");
    } else {
      const row = await reader.prepare(`SELECT processing_status, checkout_session_id, purchase_order_id
        FROM public.payment_webhook_events WHERE provider = 'stripe' AND provider_event_id = ? AND payload_hash = ? AND event_type = ?`)
        .bind(event.id, payloadHash, event.type).first<{ processing_status: string; checkout_session_id: string | null; purchase_order_id: string | null }>();
      if (!row || !["processed", "ignored"].includes(row.processing_status) ||
          (row.checkout_session_id ?? row.purchase_order_id) !== target) throw Error("STRIPE_DELIVERY_UNCONFIRMED");
      if (row.processing_status === "processed" && stripePaymentSucceeded(event)) {
        return { ...result, ...await readStripeSubscriptionSettlement(reader, purchaseOrder ? "order" : "checkout",
          target, String(object.id), String(object.payment_intent), { ...event, payloadHash }) };
      }
    }
    return result;
  });
}

export async function POST(request: Request) {
  const config = platformStripeConfiguration();
  const firstPurchase = config.status === "legacy" && sandboxFirstPurchaseSelected();
  const signature = request.headers.get("stripe-signature");
  let payload: string;
  try {
    payload = await readStripeWebhookPayload(request);
  } catch {
    return Response.json({ received: false, error: "Invalid webhook payload." }, { status: 400 });
  }
  if (config.status === "legacy" && portableFirstPurchaseSelected()) {
    const portable = portableFirstPurchaseConfig();
    if (!portable) return Response.json({ received: false }, { status: 503 });
    let event: StripeWebhookEvent;
    try {
      event = await verifyStripeWebhook(payload, signature, portable.signingSecret);
    } catch {
      return Response.json({ received: false, error: "Invalid webhook signature." }, { status: 400 });
    }
    try {
      const result = await verifyNativeDelivery(payload, signature, event, await sha256Hex(payload), true);
      return Response.json({ received: true, outcome: result.handled ? "accepted" : result.duplicate ? "duplicate" : "ignored" });
    } catch {
      return Response.json({ received: false, error: "Webhook processing failed." }, { status: 500 });
    }
  }
  const webhookSecret = getStripeWebhookSecret();
  if (!firstPurchase && !webhookSecret) {
    return Response.json({ received: false, error: stripePaymentDiagnostic() }, { status: 503 });
  }

  let event: StripeWebhookEvent;
  if (firstPurchase) {
    try {
      const delivery = await sandboxPurchaseWebhook(payload, signature, webhookSecret);
      if (delivery === null) return Response.json({ received: false }, { status: 503 });
      if (delivery.kind === "invalid") return Response.json({ received: false, error: "Invalid webhook signature." }, { status: 400 });
      if (delivery.kind === "ignored") return Response.json({ received: true, outcome: "ignored" });
      if (delivery.kind === "first-purchase") return Response.json({ received: true, outcome: delivery.outcome });
      event = delivery.event;
    } catch {
      return Response.json({ received: false, error: "Sandbox webhook not processed." }, { status: 400 });
    }
  } else {
    try {
      event = await verifyStripeWebhook(payload, signature, webhookSecret!);
    } catch {
      return Response.json({ received: false, error: "Invalid webhook signature." }, { status: 400 });
    }
  }

  if (config.status === "ready") {
    if (config.origin && new URL(request.url).origin !== config.origin) return Response.json({ received: false, error: "STRIPE_ORIGIN_MISMATCH" }, { status: 403 });
    const live = config.mode === "live";
    if (event.livemode !== live || event.data.object.livemode !== live ||
        (event.type.startsWith("checkout.session.") && !String(event.data.object.id).startsWith(`cs_${config.mode}_`))) {
      return Response.json({ received: false, error: "STRIPE_MODE_MISMATCH" }, { status: 400 });
    }
  }

  try {
    const payloadHash = await sha256Hex(payload);
    const result = config.status === "ready" && config.native
      ? await verifyNativeDelivery(payload, signature, event, payloadHash)
      : await processStripeWebhookEvent({ event, payloadHash, strict: config.status === "ready", billingOnly: false });
    return Response.json({ received: true, ...result });
  } catch (error) {
    if (error instanceof StripeFulfillmentUnavailable) {
      return Response.json({ received: false, error: "STRIPE_FULFILLMENT_UNAVAILABLE" }, { status: 503 });
    }
    return Response.json({ received: false, error: "Webhook processing failed." }, { status: 500 });
  }
}
