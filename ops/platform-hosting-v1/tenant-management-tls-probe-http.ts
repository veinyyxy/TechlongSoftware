import type { TenantTlsProofRequest } from "./tenant-management-tls-probe-client.ts";

const digest = /^[a-f0-9]{64}$/;
const requiredFields = ["executionId", "approvedSha256", "direction", "versionId", "fingerprint", "nonce"] as const;
type Result = {
  instanceId: string; workspaceId: string; deploymentId: string; environmentId: string;
  stackSha256: string; taskCount: number; taskSha256: string;
};

export type TenantTlsProbe = (instanceId: string, request: TenantTlsProofRequest, signal: AbortSignal) => Promise<Result>;

export function createTenantTlsProofHandler({ authorize, allowedOrigin, verify }: {
  authorize: () => Promise<boolean>;
  allowedOrigin: () => string;
  verify: () => TenantTlsProbe | undefined;
}) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  return async (request: Request, { params }: { params: Promise<{ instanceId: string }> }) => {
    try {
      if (!await authorize()) return json({ verified: false }, 403);
      const origin = allowedOrigin();
      if (request.headers.get("origin") !== origin || new URL(request.url).origin !== origin ||
          request.headers.get("content-type") !== "application/json" || !request.body) return json({ verified: false }, 400);
      const { instanceId } = await params;
      if (!/^app_[a-f0-9]{24}$/.test(instanceId)) return json({ verified: false }, 400);
      const decoder = new TextDecoder("utf-8", { fatal: true }), reader = request.body.getReader();
      let raw = "", size = 0;
      try {
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
          size += chunk.value.length;
          if (size > 1024) return json({ verified: false }, 400);
          raw += decoder.decode(chunk.value, { stream: true });
        }
        raw += decoder.decode();
      } finally { await reader.cancel().catch(() => {}); }
      let input: TenantTlsProofRequest | null;
      try { input = JSON.parse(raw); } catch { return json({ verified: false }, 400); }
      if (!input || typeof input !== "object" ||
          Object.keys(input).length !== requiredFields.length + Number(input.phase === "source") ||
          !requiredFields.every(field => Object.hasOwn(input, field) && typeof input[field] === "string") ||
          !/^exec_[a-f0-9]{32}$/.test(input.executionId) || !digest.test(input.approvedSha256) || !digest.test(input.fingerprint) ||
          !["activate", "rollback"].includes(input.direction) || !/^[A-Za-z0-9-]{32,64}$/.test(input.versionId) ||
          !/^[a-f0-9]{32}$/.test(input.nonce)) return json({ verified: false }, 400);
      const probe = verify();
      if (!probe) return json({ verified: false }, 503);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
      const proof = await probe(instanceId, input, signal);
      signal.throwIfAborted();
      return json({ ...input, ...proof, verified: true }, 200);
    } catch {
      return json({ verified: false }, 503);
    }
  };
}
