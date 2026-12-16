import { env } from "cloudflare:workers";
import { getDatabase } from "@/db";
import { getApiAccount } from "@/lib/auth/account";
import type { createTenantPaymentAuthorization } from "@/ops/platform-hosting-v1/tenant-payment-authorization";

type Registrar = ReturnType<typeof createTenantPaymentAuthorization>;
type Context = { params: Promise<{ workspaceId: string }> };
const binding = env as unknown as { TECHLONG_TENANT_PAYMENT_AUTHORIZATION?: Registrar; TECHLONG_PLATFORM_PUBLIC_ORIGIN?: string };
export const dynamic = "force-dynamic";

function response(outcome: string, status = 200, receipt?: string) {
  return Response.json({ outcome }, { status, headers: { "cache-control": "no-store", ...(receipt && { etag: `"${receipt}"` }) } });
}

async function operate(request: Request, context: Context, action: "status" | "authorize" | "revoke") {
  try {
    const origin = binding.TECHLONG_PLATFORM_PUBLIC_ORIGIN;
    const url = new URL(request.url);
    if (!origin || url.origin !== origin || url.protocol !== "https:" || url.search || request.body ||
        action !== "status" && request.headers.get("origin") !== origin) return response("invalid_request", 400);
    const { workspaceId } = await context.params;
    const account = await getApiAccount();
    if (!account || account.user.isPlatformAdmin || account.workspace.id !== workspaceId ||
        account.workspace.status !== "active" || account.membership.role !== "owner") return response("denied", 403);
    const registrar = binding.TECHLONG_TENANT_PAYMENT_AUTHORIZATION;
    if (!registrar) return response("unavailable", 503);
    const input = { workspace: workspaceId, actor: account.user.id, signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]) };
    let result: string;
    if (action === "revoke") {
      const etag = /^"([a-f0-9]{64})"$/.exec(request.headers.get("if-match") ?? "");
      if (!etag) return response("receipt_required", 428);
      result = await registrar({ ...input, action, receipt: etag[1] }, getDatabase());
    } else {
      result = await registrar({ ...input, action }, getDatabase());
    }
    const [outcome, receipt] = result.split(":");
    return response(outcome, outcome === "denied" ? 403 : outcome === "conflict" ? 409 : 200, receipt);
  } catch (error) {
    if (error instanceof Error && error.message === "TENANT_PAYMENT_AUTHORIZATION_SOURCE") return response("source_unavailable", 409);
    return response("unconfirmed", 503);
  }
}

export const GET = (request: Request, context: Context) => operate(request, context, "status");
export const POST = (request: Request, context: Context) => operate(request, context, "authorize");
export const DELETE = (request: Request, context: Context) => operate(request, context, "revoke");
