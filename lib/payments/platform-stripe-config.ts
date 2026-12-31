import { isRdsControlDatabaseDeployment, readRdsControlDatabaseTarget } from "../../db/postgres-rds-target.ts";
import { SANDBOX_PURCHASE_WEBHOOK_ROLE, SANDBOX_PURCHASE_WEBHOOK_URL, SANDBOX_PURCHASE_WEB_ROLE } from "../purchases/sandbox-first-purchase-config.ts";

export const platformStripeFlag = "TECHLONG_PLATFORM_STRIPE_ENABLED";
export const platformStripeMode = "TECHLONG_PLATFORM_STRIPE_MODE";
export const platformStripeCheckoutFlag = "TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS";
export const stripeCredentialNames = ["STRIPE_PUBLISHABLE_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] as const;

type Bindings = Readonly<Record<string, unknown>>;
type Mode = "test" | "live";
const value = (env: Bindings, key: string) => typeof env[key] === "string" ? env[key] as string : "";
const invalid = (reason: string) => ({ status: "invalid", reason } as const);

export function trustedStripeOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !/^https:\/\/[a-z0-9.-]+$/.test(value)) return null;
  const host = value.slice(8);
  const labels = host.split(".");
  return host.length <= 253 && labels.length >= 2 && /^[a-z]{2,63}$/.test(labels.at(-1) ?? "") &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? value : null;
}

export function readPlatformStripe(env: Bindings) {
  const flag = env[platformStripeFlag];
  if (flag === undefined) return { status: "legacy" } as const;
  if (flag === "false") return { status: "disabled" } as const;
  if (flag !== "true") return invalid("STRIPE_ENABLED_INVALID");
  const mode = env[platformStripeMode];
  if (mode !== "test" && mode !== "live") return invalid("STRIPE_MODE_INVALID");
  const [publishableKey, key, signingSecret] = stripeCredentialNames.map(name => value(env, name));
  if (!new RegExp(`^pk_${mode}_[A-Za-z0-9_]{8,256}$`).test(publishableKey)) return invalid("STRIPE_PUBLISHABLE_KEY_INVALID");
  if (!new RegExp(`^(?:sk|rk)_${mode}_[A-Za-z0-9_]{8,256}$`).test(key)) return invalid("STRIPE_API_KEY_INVALID");
  if (!/^whsec_[A-Za-z0-9_]{8,256}$/.test(signingSecret)) return invalid("STRIPE_WEBHOOK_SECRET_INVALID");
  if (env.TECHLONG_SANDBOX_FIRST_PURCHASE === "true" ||
      (env.TECHLONG_PLATFORM_STRIPE_SECRET_KEY !== undefined && env.TECHLONG_PLATFORM_STRIPE_SECRET_KEY !== key) ||
      (env.TECHLONG_PLATFORM_STRIPE_WEBHOOK_SECRET !== undefined && env.TECHLONG_PLATFORM_STRIPE_WEBHOOK_SECRET !== signingSecret)) {
    return invalid("STRIPE_LEGACY_CONFIGURATION_CONFLICT");
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || env.NODE_USE_ENV_PROXY === "1") return invalid("STRIPE_TRANSPORT_INVALID");

  const origin = trustedStripeOrigin(env.TECHLONG_PLATFORM_PUBLIC_ORIGIN);
  const native = env.TECHLONG_SAAS_CONTROL_DATABASE_MODE === "rds-postgresql" || env.TECHLONG_PLATFORM_INGRESS === "alb-https-v1";
  if (native) {
    if (!origin || env.TECHLONG_PLATFORM_INGRESS !== "alb-https-v1") return invalid("STRIPE_PUBLIC_ORIGIN_INVALID");
    if (env.TECHLONG_SAAS_CONTROL_DATABASE_MODE !== "rds-postgresql" || !isRdsControlDatabaseDeployment(env) || env.DATABASE_URL) {
      return invalid("STRIPE_CONTROL_DATABASE_INVALID");
    }
    try {
      const web = readRdsControlDatabaseTarget(env);
      const webhook = readRdsControlDatabaseTarget(env, SANDBOX_PURCHASE_WEBHOOK_URL);
      if (web.database !== "techlong_control" || web.user !== SANDBOX_PURCHASE_WEB_ROLE ||
          webhook.user !== SANDBOX_PURCHASE_WEBHOOK_ROLE || webhook.password === web.password) throw new Error();
    } catch {
      return invalid("STRIPE_WEBHOOK_DATABASE_INVALID");
    }
  } else {
    if (env.TECHLONG_PLATFORM_PUBLIC_ORIGIN !== undefined && !origin || (mode === "live" && !origin)) {
      return invalid("STRIPE_PUBLIC_ORIGIN_INVALID");
    }
    if (!value(env, "DATABASE_URL")) return invalid("STRIPE_CONTROL_DATABASE_INVALID");
  }
  return { status: "ready", mode: mode as Mode, key, signingSecret, publishableKey, origin, native } as const;
}
