import type { SubscriptionView } from "@/lib/billing/management";

export function stripeSubscriptionSnapshot(subscription: SubscriptionView): string {
  const { id, workspaceId, productId, planId, status, currentPeriodStart, currentPeriodEnd, cancelAtPeriodEnd } = subscription;
  return JSON.stringify({ id, workspaceId, productId, planId, status, currentPeriodStart, currentPeriodEnd, cancelAtPeriodEnd });
}

export async function verifyStripeSubscriptionSnapshot(database: ApplicationDatabase, paymentId: string, subscription: SubscriptionView) {
  const row = await database.prepare("SELECT stripe_subscription_snapshot FROM public.payment_records WHERE id = ?")
    .bind(paymentId).first<{ stripe_subscription_snapshot: string | null }>();
  if (!row || (row.stripe_subscription_snapshot !== null && row.stripe_subscription_snapshot !== stripeSubscriptionSnapshot(subscription))) {
    throw Error("STRIPE_SUBSCRIPTION_CHANGED");
  }
}

/** The check executes inside the database batch on both Neon HTTP and RDS. */
export function checkedStripeWrite(database: ApplicationDatabase, sql: string, values: DatabaseValue[], expectedId: string, period?: {
  start: number; end: number;
}) {
  const returning = period ? "id, status, current_period_start, current_period_end" : "id";
  const expected = period ? "id = ? AND status = 'active' AND current_period_start = ? AND current_period_end = ?" : "id = ?";
  return database.prepare(`WITH changed AS (${sql} RETURNING ${returning})
    SELECT public.require_stripe_billing_write(count(*) = 1 AND count(*) FILTER (WHERE ${expected}) = 1)
    FROM changed`).bind(...values, expectedId, ...(period ? [period.start, period.end] : []));
}

export const stripeOriginalEventBindingMatches = `p.stripe_original_event_sha256 = pg_catalog.encode(
  pg_catalog.sha256(pg_catalog.convert_to('stripe-original-payment/v1:' || original.provider_event_id || ':' ||
    original.event_type || ':' || original.payload_hash, 'UTF8')), 'hex')`;

export const signedOriginalStripeEventMatches = `original.provider_event_id = delivery.event_id
  AND original.event_type = delivery.event_type AND original.payload_hash = delivery.payload_hash`;

export async function readStripeSubscriptionSettlement(database: ApplicationDatabase, kind: "order" | "checkout", target: string,
  session: string, intent: string, delivery: { id: string; type: string; payloadHash: string }) {
  // Called after commit through the webhook readback connection or a new Neon HTTP query.
  // Confirm once against the live subscription. Replays check the same durable payment facts.
  const order = kind === "order";
  const table = order ? "subscription_purchase_orders" : "payment_checkout_sessions";
  const paid = order ? "paid" : "completed";
  const subscription = order ? "COALESCE(o.subscription_id, o.renewal_subscription_id)" : "o.subscription_id";
  const eventTarget = order ? "original.purchase_order_id = o.id AND original.checkout_session_id IS NULL"
    : "original.checkout_session_id = o.id AND original.purchase_order_id IS NULL";
  const deliveryTarget = order ? "received.purchase_order_id = o.id AND received.checkout_session_id IS NULL"
    : "received.checkout_session_id = o.id AND received.purchase_order_id IS NULL";
  const reviewEligible = order ? "p.stripe_review_reason = 'order_ended'"
    : "p.stripe_review_reason IN ('checkout_ended', 'checkout_subscription_changed')";
  const proofFields = `pg_catalog.jsonb_build_array(
    'stripe-settlement/v1', '${kind}', o.id, p.id, o.workspace_id, p.subscription_id, o.plan_id,
    o.provider_session_id, p.provider_payment_id, p.provider_event_id, p.amount, p.currency,
    p.stripe_period_start, p.stripe_period_end)`;
  const proofDigest = (fields: string) =>
    `pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((${fields})::text, 'UTF8')), 'hex')`;
  const row = await database.prepare(`WITH settlement AS MATERIALIZED (
    SELECT p.id AS payment_id, ${order ? "o.order_type = 'new_subscription' AND s.id IS NOT NULL" : "false"} AS first_purchase,
    p.stripe_period_start, p.stripe_period_end, p.stripe_settlement_confirmation, p.stripe_review_reason,
    p.stripe_original_event_sha256 IS NULL AS legacy_unbound,
    (CASE WHEN p.stripe_original_event_sha256 IS NULL THEN ${signedOriginalStripeEventMatches}
      ELSE ${stripeOriginalEventBindingMatches} END) AS original_verified,
    (${reviewEligible}) AS review_eligible,
    CASE WHEN s.id IS NOT NULL AND p.stripe_period_start >= 0 AND p.stripe_period_end > p.stripe_period_start THEN
      ${proofDigest(`${proofFields} || pg_catalog.jsonb_build_array('stripe-original/v1', original.event_type, original.payload_hash)`)}
    END AS proof,
    CASE WHEN s.id IS NOT NULL AND p.stripe_period_start >= 0 AND p.stripe_period_end > p.stripe_period_start THEN
      ${proofDigest(proofFields)} END AS prior_proof,
    (s.status = 'active' AND s.plan_id = o.plan_id
      AND s.current_period_start = p.stripe_period_start AND s.current_period_end = p.stripe_period_end) AS period_verified
    FROM public.${table} o
    JOIN public.payment_records p ON p.id = o.payment_record_id AND p.workspace_id = o.workspace_id
    JOIN public.payment_webhook_events original
      ON original.provider = 'stripe' AND original.provider_event_id = p.provider_event_id
      AND original.event_type IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded')
      AND original.processing_status = 'processed' AND original.payload_hash ~ '^[0-9a-f]{64}$' AND ${eventTarget}
    LEFT JOIN public.subscriptions s ON s.id = p.subscription_id AND s.workspace_id = o.workspace_id
      ${order ? "AND s.product_id = o.product_id" : ""}
    CROSS JOIN (VALUES (?::text, ?::text, ?::text)) AS delivery(event_id, event_type, payload_hash)
    WHERE o.id = ? AND o.status = '${paid}' AND o.provider = 'stripe' AND o.provider_session_id = ?
      AND o.provider_payment_id = ? AND p.provider = 'stripe' AND p.status = 'paid'
      AND p.provider_payment_id = o.provider_payment_id AND p.subscription_id IS NOT DISTINCT FROM ${subscription}
      AND (p.subscription_id IS NULL OR s.id IS NOT NULL)
      AND EXISTS (SELECT FROM public.payment_webhook_events received
        WHERE received.provider = 'stripe' AND received.provider_event_id = delivery.event_id
          AND received.payload_hash = delivery.payload_hash AND received.event_type = delivery.event_type
          AND received.processing_status = 'processed' AND ${deliveryTarget})
      ${order ? "AND p.amount = o.amount AND upper(p.currency) = upper(o.currency) AND (o.order_type <> 'renewal' OR p.subscription_id = o.renewal_subscription_id)" : ""}
    FOR UPDATE OF p FOR SHARE OF o, original
    ), confirmed AS (
      UPDATE public.payment_records p SET stripe_settlement_confirmation = s.proof
      FROM settlement s WHERE p.id = s.payment_id AND p.stripe_settlement_confirmation IS NULL
        AND s.original_verified AND s.period_verified AND s.proof IS NOT NULL AND (s.stripe_review_reason IS NULL OR s.review_eligible)
      RETURNING p.id
    ) SELECT s.first_purchase, s.stripe_period_start, s.stripe_period_end, s.stripe_settlement_confirmation,
      s.stripe_review_reason, s.review_eligible,
      (s.stripe_settlement_confirmation IN (s.proof, s.prior_proof) OR EXISTS (SELECT FROM confirmed)) AS confirmed
    FROM settlement s
    WHERE s.original_verified OR (s.legacy_unbound AND s.stripe_settlement_confirmation = s.proof)`)
    .bind(delivery.id, delivery.type, delivery.payloadHash, target, session, intent)
    .first<{ first_purchase: boolean; stripe_period_start: number | null; stripe_period_end: number | null;
      stripe_settlement_confirmation: string | null; stripe_review_reason: string | null; review_eligible: boolean | null;
      confirmed: boolean | null }>();
  if (!row) throw Error("STRIPE_DELIVERY_UNCONFIRMED");
  const manualReview = row.stripe_review_reason !== null;
  if (manualReview && !row.review_eligible) throw Error("STRIPE_REVIEW_SCOPE_UNCONFIRMED");
  if (row.stripe_period_start === null && row.stripe_period_end === null && row.stripe_settlement_confirmation === null) {
    if (manualReview) return { reviewRequired: true };
    if (row.first_purchase) return {};
  }
  if (!row.confirmed) throw Error("STRIPE_SUBSCRIPTION_PERIOD_UNCONFIRMED");
  return manualReview ? { reviewRequired: true } : {};
}
