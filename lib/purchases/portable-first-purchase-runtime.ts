import { env } from "cloudflare:workers";
import { getDatabase } from "@/db";
import { getPlan, ManagementError } from "@/lib/admin/management";
import { resolveTemplateConfiguration } from "@/lib/templates/validation";
import { isRdsControlDatabaseDeployment, readRdsControlDatabaseTarget } from "../../db/postgres-rds-target.ts";
import { FIRST_OPEN_ENVIRONMENT_ENV, FIRST_OPEN_ENVIRONMENT_SHA_ENV, readFirstOpenEnvironment } from "../../ops/platform-hosting-v1/first-open-environment.ts";
import { SANDBOX_PURCHASE_PRODUCT, SANDBOX_PURCHASE_WEB_ROLE, SANDBOX_PURCHASE_WEBHOOK_ROLE,
  SANDBOX_PURCHASE_WEBHOOK_URL, stripeCheckoutSessionIdFromUrl } from "./sandbox-first-purchase-config";
import { portablePurchaseOrderId, PORTABLE_PURCHASE_SQL, PortableCheckoutRecoveryError, receivePortableFirstPurchase,
  startPortableFirstCheckout } from "./portable-first-purchase";
import type { CustomerPurchaseInput } from "./validation";
import { platformStripeConfiguration } from "../payments/stripe";

const bindings = env as unknown as Record<string, unknown>;
export const portableFirstPurchaseSelected = () => {
  const stripe = platformStripeConfiguration();
  return stripe.status === "legacy" ? bindings.TECHLONG_PLATFORM_FIRST_PURCHASE === "enabled-v1" :
    stripe.status === "ready" && stripe.native && Boolean(bindings[FIRST_OPEN_ENVIRONMENT_ENV]);
};
const text = (key: string) => typeof bindings[key] === "string" ? bindings[key] as string : undefined;

export function portableFirstPurchaseConfig() {
  if (!portableFirstPurchaseSelected() || !isRdsControlDatabaseDeployment(bindings) || bindings.DATABASE_URL ||
      bindings.TECHLONG_SANDBOX_FIRST_PURCHASE === "true" || bindings.NODE_USE_ENV_PROXY === "1" ||
      bindings.TECHLONG_SAAS_CONTROL_DATABASE_MODE !== "rds-postgresql" ||
      bindings.TECHLONG_PLATFORM_INGRESS !== "alb-https-v1") return null;
  try {
    const platform = platformStripeConfiguration();
    const mode = platform.status === "ready" ? platform.mode : bindings.TECHLONG_PLATFORM_STRIPE_MODE;
    const stripeKey = platform.status === "ready" ? platform.key : text("TECHLONG_PLATFORM_STRIPE_SECRET_KEY");
    const signingSecret = platform.status === "ready" ? platform.signingSecret : text("TECHLONG_PLATFORM_STRIPE_WEBHOOK_SECRET");
    if ((mode !== "test" && mode !== "live") || !stripeKey || !signingSecret ||
        !new RegExp(`^(?:sk|rk)_${mode}_[A-Za-z0-9_]{8,}$`).test(stripeKey) ||
        !/^whsec_[A-Za-z0-9_]{8,}$/.test(signingSecret)) return null;
    const environment = readFirstOpenEnvironment({
      [FIRST_OPEN_ENVIRONMENT_ENV]: text(FIRST_OPEN_ENVIRONMENT_ENV),
      [FIRST_OPEN_ENVIRONMENT_SHA_ENV]: text(FIRST_OPEN_ENVIRONMENT_SHA_ENV),
    });
    const web = readRdsControlDatabaseTarget(bindings);
    const webhook = readRdsControlDatabaseTarget(bindings, SANDBOX_PURCHASE_WEBHOOK_URL);
    if (environment.region !== bindings.AWS_REGION || bindings.TECHLONG_PLATFORM_PUBLIC_ORIGIN !== `https://${environment.platformHost}` ||
        web.host !== environment.rds.host || web.user !== SANDBOX_PURCHASE_WEB_ROLE ||
        webhook.host !== web.host || webhook.user !== SANDBOX_PURCHASE_WEBHOOK_ROLE || webhook.password === web.password) return null;
    return { environment, mode, stripeKey, signingSecret } as const;
  } catch {
    return null;
  }
}

async function web<T>(sql: string, args: (string | number)[]) {
  const row = await getDatabase().prepare(sql).bind(...args).first<{ value: T | null }>();
  return row?.value ?? null;
}

export async function portablePurchaseCheckout(input: {
  workspaceId: string; actor: string; customerEmail: string; purchase: CustomerPurchaseInput;
}) {
  const config = portableFirstPurchaseConfig();
  if (!config) throw new ManagementError("PURCHASE_FULFILLMENT_NOT_READY", "该套餐尚缺少经核验的履约配置，暂不能收款。", 409);
  if (input.purchase.renewalSubscriptionId) return null; // Renewals use the existing subscription order entry.
  const plan = await getPlan(input.purchase.planId);
  if (!plan || plan.productId !== SANDBOX_PURCHASE_PRODUCT || plan.deploymentProfileKey !== "standard-v1" ||
      plan.status !== "active" || plan.productStatus !== "active" ||
      plan.templateStatus !== "active" || plan.templateVersionStatus !== "published" ||
      !Number.isSafeInteger(plan.priceAmount) || plan.priceAmount <= 0) return null;
  const resolved = resolveTemplateConfiguration({
    schema: plan.templateConfigurationSchema,
    defaults: { ...plan.templateDefaultConfiguration, ...plan.templateConfiguration },
    planLimits: plan.limits, requested: input.purchase.instanceConfiguration,
  });
  if (!resolved.data) throw new ManagementError("INSTANCE_CONFIGURATION_INVALID",
    Object.values(resolved.errors)[0]?.[0] ?? "实例配置不符合套餐要求。", 400);
  try {
    return await startPortableFirstCheckout({
      scope: config, workspaceId: input.workspaceId, actor: input.actor, customerEmail: input.customerEmail,
      planId: plan.id, templateId: plan.templateVersionId, configuration: resolved.data, amount: plan.priceAmount,
      currency: plan.currency, planName: `${plan.productName} · ${plan.name}`, planDescription: plan.description,
      stripeKey: config.stripeKey, web,
    });
  } catch (error) {
    if (!(error instanceof PortableCheckoutRecoveryError)) throw error;
    if (error.reason === "review_required") {
      throw new ManagementError("CHECKOUT_RECOVERY_REQUIRED", "需要核对原付款草稿，请联系平台管理员。", 409);
    }
    throw new ManagementError("CHECKOUT_ATTACHMENT_UNCONFIRMED", "付款会话尚未确认，请稍后重试同一笔购买。", 503);
  }
}

export async function readPortablePurchaseOrder(workspaceId: string, actor: string, requestedOrder?: string) {
  const config = portableFirstPurchaseConfig();
  if (!config) return null;
  const orderId = await portablePurchaseOrderId(config, workspaceId);
  if (requestedOrder !== undefined && requestedOrder !== orderId) return null;
  const order = await web<{ orderId: string; status: string; amount: number; currency: string; checkoutUrl?: string }>(
    PORTABLE_PURCHASE_SQL.read, [actor, orderId],
  );
  if (order?.orderId !== orderId) return null;
  return { ...order, checkoutUrl: order.status === "checkout_pending" && stripeCheckoutSessionIdFromUrl(order.checkoutUrl, config.mode)
    ? order.checkoutUrl : null };
}

export async function portablePurchaseWebhook(payload: string, signature: string | null, transaction?: ApplicationDatabase) {
  const config = portableFirstPurchaseConfig();
  if (!config) return null;
  const db = transaction ?? bindings.TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB as Partial<ApplicationDatabase> | undefined;
  if (typeof db?.prepare !== "function") throw Error("SAAS_CONTROL_RDS_WEBHOOK_BINDING_UNAVAILABLE");
  return receivePortableFirstPurchase({
    scope: config, payload, signature, signingSecret: config.signingSecret,
    webhook: async <T,>(sql: string, args: (string | number)[]) => {
      const row = await db.prepare!(sql).bind(...args).first<{ value: T | null }>();
      return row?.value ?? null;
    },
  });
}
