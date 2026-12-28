import { AwsEcsCellPlanOnlyDriver } from "../deployments/drivers/aws-ecs-cell.ts";
import { firstOnboardingExpressNames } from "../deployments/first-onboarding.ts";
import { canonicalJson } from "../deployments/execution/hash.ts";
import { stableId } from "../domain/ids.ts";
import { createStripeCheckoutSession, sha256Hex, stripeCheckoutRequestBody, verifyStripeWebhook,
  type StripeCheckoutSessionInput } from "../payments/stripe.ts";
import type { FirstOpenEnvironmentScope } from "../../ops/platform-hosting-v1/first-open-environment.ts";
import { SANDBOX_PURCHASE_PRODUCT, stripeCheckoutSessionIdFromUrl } from "./sandbox-first-purchase-config.ts";

export const PORTABLE_PURCHASE_SQL = {
  reserve: "SELECT platform_first_purchase.reserve_checkout(?, ?, ?, ?, ?, ?, ?, ?, ?) AS value",
  attach: "SELECT platform_first_purchase.attach(?, ?, ?, ?, ?) AS value",
  read: "SELECT platform_first_purchase.read_order(?, ?) AS value",
  webhookOrder: "SELECT platform_first_purchase.webhook_order(?) AS value",
  complete: "SELECT public.complete_portable_stripe_purchase(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) AS value",
} as const;

type Database = <T>(statement: string, args: (string | number)[]) => Promise<T | null>;
export type PortablePurchaseScope = {
  environment: FirstOpenEnvironmentScope;
  mode: "test" | "live";
};
export const portablePurchaseOrderId = (scope: PortablePurchaseScope, workspaceId: string) =>
  stableId("ord", `platform-first-purchase:v1:${scope.environment.environmentId}:${workspaceId}`);

export class PortableCheckoutRecoveryError extends Error {
  readonly reason: "review_required" | "attachment_unconfirmed";

  constructor(reason: PortableCheckoutRecoveryError["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

export async function startPortableFirstCheckout(input: {
  scope: PortablePurchaseScope; workspaceId: string; actor: string; customerEmail: string;
  planId: string; templateId: string; configuration: unknown; amount: number; currency: string;
  planName: string; planDescription: string; stripeKey: string; web: Database;
}, createCheckout = createStripeCheckoutSession) {
  const { scope, workspaceId, actor } = input;
  const orderId = await portablePurchaseOrderId(scope, workspaceId);
  const resultUrl = `https://${scope.environment.platformHost}/dashboard/billing/payment-result?order_id=${orderId}`;
  const checkout: StripeCheckoutSessionInput = {
    checkoutId: orderId, metadataKey: "subscription_purchase_order_id",
    planName: input.planName, planDescription: input.planDescription, amount: input.amount,
    currency: input.currency, customerEmail: input.customerEmail,
    successUrl: resultUrl + "&session_id={CHECKOUT_SESSION_ID}", cancelUrl: resultUrl + "&status=cancelled",
  };
  const requestSha256 = await sha256Hex(canonicalJson({
    contract: "portable-checkout-request/v1", environmentId: scope.environment.environmentId, mode: scope.mode,
    keySha256: await sha256Hex(input.stripeKey), body: stripeCheckoutRequestBody(checkout, true),
  }));
  const order = await input.web<{ orderId: string; created: boolean; resume?: boolean; retryUntil?: number;
    recoveryRequired?: boolean; checkoutUrl?: string }>(PORTABLE_PURCHASE_SQL.reserve,
    [actor, workspaceId, input.planId, requestSha256, scope.environment.tenantImage, input.templateId,
      canonicalJson(input.configuration), input.amount, input.currency]);
  if (order?.orderId !== orderId) return null;
  if (order.recoveryRequired) throw new PortableCheckoutRecoveryError("review_required");
  if (!order.created && !order.resume) {
    return order.checkoutUrl && stripeCheckoutSessionIdFromUrl(order.checkoutUrl, scope.mode)
      ? { purchaseOrderId: orderId, checkoutUrl: order.checkoutUrl, reused: true } : null;
  }
  if (typeof order.retryUntil !== "number" || !Number.isSafeInteger(order.retryUntil) || order.retryUntil <= Date.now()) {
    throw new PortableCheckoutRecoveryError("review_required");
  }

  const session = await createCheckout(checkout, { key: input.stripeKey, mode: scope.mode, verifyOrder: true });
  if (session.expiresAt === null || session.expiresAt <= Date.now() || stripeCheckoutSessionIdFromUrl(session.url, scope.mode) !== session.id) {
    throw new PortableCheckoutRecoveryError("attachment_unconfirmed");
  }
  let attached = false;
  try {
    attached = await input.web<boolean>(PORTABLE_PURCHASE_SQL.attach, [actor, orderId, session.id, session.url, session.expiresAt]) === true;
  } catch {
    // An attachment may have committed even when the response was lost.
  }
  if (attached) return { purchaseOrderId: orderId, checkoutUrl: session.url, reused: !order.created };

  const observed = await input.web<{ orderId: string; status: string; checkoutUrl?: string }>(PORTABLE_PURCHASE_SQL.read,
    [actor, orderId]).catch(() => null);
  if (observed?.orderId === orderId && observed.status === "checkout_pending" && observed.checkoutUrl === session.url) {
    return { purchaseOrderId: orderId, checkoutUrl: session.url, reused: true };
  }
  throw new PortableCheckoutRecoveryError("attachment_unconfirmed");
}

export async function receivePortableFirstPurchase(input: {
  scope: PortablePurchaseScope; payload: string; signature: string | null; signingSecret: string; webhook: Database;
}) {
  const { scope, payload, signature, signingSecret } = input;
  const event = await verifyStripeWebhook(payload, signature, signingSecret).catch(() => null);
  if (!event) return "invalid";
  const live = scope.mode === "live";
  if (event.livemode !== live || !["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) return "ignored";
  const checkout = event.data.object;
  const metadata = checkout.metadata as Record<string, unknown> | null | undefined;
  const { id: sessionId, payment_intent: intent, currency, amount_total: amount, client_reference_id: orderId } = checkout;
  if (checkout.livemode !== live || checkout.mode !== "payment" || checkout.payment_status !== "paid" || checkout.status !== "complete" ||
      typeof orderId !== "string" || !/^ord_[a-f0-9]{24}$/.test(orderId) || metadata?.subscription_purchase_order_id !== orderId ||
      metadata.subscription_id !== undefined ||
      typeof sessionId !== "string" || !new RegExp(`^cs_${scope.mode}_[A-Za-z0-9]{1,200}$`).test(sessionId) ||
      typeof intent !== "string" || !/^pi_[A-Za-z0-9]{1,200}$/.test(intent) ||
      typeof currency !== "string" || !/^[a-z]{3}$/.test(currency) ||
      typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647) return "ignored";

  const order = await input.webhook<{ workspaceId: string; planId: string; sessionId: string | null;
    status: string; releaseId: string; environmentKind: "aws_sandbox" | "aws_production" | null }>(PORTABLE_PURCHASE_SQL.webhookOrder, [orderId]);
  if (!order || (order.sessionId && order.sessionId !== sessionId) ||
      (metadata.workspace_id !== undefined && metadata.workspace_id !== order.workspaceId) ||
      orderId !== await portablePurchaseOrderId(scope, order.workspaceId)) return "ignored";
  if (!order.sessionId || !["checkout_pending", "paid"].includes(order.status) ||
      !/^release_[a-f0-9]{32}$/.test(order.releaseId) ||
      (order.environmentKind !== "aws_sandbox" && order.environmentKind !== "aws_production" && order.status !== "paid")) {
    throw Error("Platform first-purchase material not ready");
  }
  const { environmentId, cellKey, region, tenantImage } = scope.environment;
  const [appInstanceId, subscriptionId] = await Promise.all([stableId("app", orderId), stableId("sub", orderId)]);
  const identity = { appInstanceId, workspaceId: order.workspaceId, productId: SANDBOX_PURCHASE_PRODUCT, environmentId, cellKey };
  const plan = new AwsEcsCellPlanOnlyDriver({ mode: order.environmentKind ?? "aws_production", region, cellKey }).buildPlan({
    ...identity, planId: order.planId, subscriptionId, tenantKey: "pending_" + appInstanceId, deploymentProfileKey: "standard-v1",
  });
  const { databaseName, roleName } = await firstOnboardingExpressNames(identity);
  Object.assign(plan.resources.tenant.database, { databaseName, roleName });
  const result = await input.webhook<string>(PORTABLE_PURCHASE_SQL.complete,
    [event.id, event.type, orderId, sessionId, intent, amount, currency, await sha256Hex(payload), canonicalJson(plan), order.releaseId, tenantImage]);
  if (result !== "accepted" && result !== "duplicate" && result !== "ignored") throw Error("Platform first-purchase completion not proved");
  return result;
}
