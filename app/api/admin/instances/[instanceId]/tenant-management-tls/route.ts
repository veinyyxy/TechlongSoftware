import { env } from "cloudflare:workers";
import { requirePlatformAdminApi } from "@/lib/auth/admin-api";
import { isFirstOpenAdmin } from "@/lib/deployments/first-open-admin-http";
import { readFirstOpenEnvironment } from "@/ops/platform-hosting-v1/first-open-environment";
import { createTenantTlsProofHandler, type TenantTlsProbe } from "@/ops/platform-hosting-v1/tenant-management-tls-probe-http";

export const dynamic = "force-dynamic";

const bindings = env as unknown as Readonly<Record<string, string | undefined>>;
export const POST = createTenantTlsProofHandler({
  async authorize() {
    const auth = await requirePlatformAdminApi();
    return auth.account !== null && isFirstOpenAdmin(auth.account.user);
  },
  allowedOrigin: () => `https://${readFirstOpenEnvironment(bindings).platformHost}`,
  verify: () => (env as unknown as { TECHLONG_TENANT_TLS_WEB_PROBE?: TenantTlsProbe }).TECHLONG_TENANT_TLS_WEB_PROBE,
});
