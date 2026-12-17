import { getDatabase } from "@/db";
import { requirePlatformAdminApi } from "@/lib/auth/admin-api";
import { createFirstOpenAdminHandlers } from "@/lib/deployments/first-open-admin-http";
import { createFirstOpenAdminStore } from "@/lib/deployments/first-open-admin-store";
import { env } from "cloudflare:workers";
import { readFirstOpenEnvironment } from "@/ops/platform-hosting-v1/first-open-environment";
import type { FirstOpenPaymentMode } from "@/lib/deployments/first-open-payment-pin";
import type { createTenantPaymentAuthorization } from "@/ops/platform-hosting-v1/tenant-payment-authorization";

export const dynamic = "force-dynamic";

const bindings = env as unknown as {
  TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK?: { (review: unknown): void; tenantPaymentMode?: FirstOpenPaymentMode };
  TECHLONG_TENANT_PAYMENT_AUTHORIZATION?: ReturnType<typeof createTenantPaymentAuthorization>;
};
function paymentEnvironment() {
  const tenantPaymentMode = bindings.TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK?.tenantPaymentMode;
  if (!tenantPaymentMode) return undefined;
  return { tenantPaymentMode, environment: readFirstOpenEnvironment(env as unknown as Record<string, string | undefined>) };
}

const handlers = createFirstOpenAdminHandlers({
  authorize: requirePlatformAdminApi,
  store: () => createFirstOpenAdminStore(getDatabase(), paymentEnvironment()),
  approvalOptions: () => {
    const afterCommit = env.TECHLONG_FIRST_OPEN_WEB_CHILD;
    const reviewCheck = bindings.TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK;
    const installed = paymentEnvironment();
    if (typeof afterCommit !== "function" || typeof reviewCheck !== "function" || !installed) throw Error("FIRST_OPEN_WEB_CHILD_UNAVAILABLE");
    const registrar = installed.tenantPaymentMode === "tenant-authorized" ? bindings.TECHLONG_TENANT_PAYMENT_AUTHORIZATION : undefined;
    if (installed.tenantPaymentMode === "tenant-authorized" && !registrar?.verifyPin) throw Error("FIRST_OPEN_WEB_PAYMENT_BINDING");
    return {
      databaseProfile: "full_password",
      dispatchKind: "web_child",
      lifecycle: true,
      ...installed,
      ...(registrar && { verifyTenantPayment: (workspaceId, pin) => registrar.verifyPin(workspaceId, pin, AbortSignal.timeout(10_000)) }),
      reviewCheck: review => { reviewCheck(review); },
      async afterCommit(executionId) { await afterCommit(executionId, getDatabase()); },
    };
  },
});

export const GET = handlers.GET;
export const POST = handlers.POST;
