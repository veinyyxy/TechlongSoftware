import { randomBytes } from "node:crypto";
import { sha256Hex } from "../../lib/deployments/execution/hash.ts";
import type { TenantTlsManagementVerifier } from "./tenant-management-tls-aws.ts";

export const tenantTlsProofDigest = (taskArns: readonly string[]) => sha256Hex([...taskArns].sort());
export type TenantTlsProofRequest = {
  executionId: string;
  approvedSha256: string;
  direction: "activate" | "rollback";
  versionId: string;
  fingerprint: string;
  nonce: string;
  phase?: "source";
};

export const tenantTlsProofPath = (instanceId: string) =>
  `/api/admin/instances/${encodeURIComponent(instanceId)}/tenant-management-tls`;

async function requestTenantTlsProof({ plan, approvedSha256, direction, versionId, fingerprint, taskArns, signal }:
  Parameters<TenantTlsManagementVerifier>[0], phase?: "source") {
  const cookie = process.env.TECHLONG_TENANT_TLS_ADMIN_COOKIE;
  if (!cookie || cookie.length > 8192 || /[^\x20-\x7e]/.test(cookie) || (!phase && taskArns.length === 0) ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || process.env.NODE_USE_ENV_PROXY === "1") return false;
  const origin = `https://${plan.environment.platformHost}`;
  const request: TenantTlsProofRequest = {
    executionId: plan.executionId, approvedSha256, direction, versionId, fingerprint, nonce: randomBytes(16).toString("hex"),
    ...(phase && { phase }),
  };
  const proof = await fetch(origin + tenantTlsProofPath(plan.instanceId), {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
    body: JSON.stringify(request),
    headers: { origin, cookie, "content-type": "application/json", accept: "application/json" },
  });
  if (proof.status !== 200 || !proof.body) return false;
  const reader = proof.body.getReader();
  let count = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (let item = await reader.read(); !item.done; item = await reader.read()) {
      count += item.value.length;
      if (count > 4096) return false;
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  let checked;
  try { checked = JSON.parse(Buffer.concat(chunks, count).toString("utf8")); }
  catch { return false; }
  return checked?.verified === true && checked.instanceId === plan.instanceId &&
    checked.environmentId === plan.environment.environmentId && checked.workspaceId === plan.workspaceId &&
    checked.deploymentId === plan.deploymentId && checked.executionId === request.executionId &&
    checked.approvedSha256 === request.approvedSha256 && checked.direction === request.direction && checked.phase === phase &&
    checked.versionId === request.versionId && checked.fingerprint === request.fingerprint && checked.nonce === request.nonce &&
    checked.stackSha256 === await sha256Hex(plan.stackId) && (phase ?
      checked.taskCount === 0 && checked.taskSha256 === await tenantTlsProofDigest([]) :
      checked.taskCount === taskArns.length && checked.taskSha256 === await tenantTlsProofDigest(taskArns));
}

/** Ask the running platform Web to attest its own private management checks. */
export const requestTenantTlsManagementProof: TenantTlsManagementVerifier = input => requestTenantTlsProof(input);

/** Before writing, check only the current control-database scope and exact tenant stack binding. */
export const requestTenantTlsSourceAdmission: TenantTlsManagementVerifier = input => requestTenantTlsProof(input, "source");
