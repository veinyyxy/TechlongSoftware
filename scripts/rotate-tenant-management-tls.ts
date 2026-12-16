import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { FIRST_OPEN_ENVIRONMENT_ENV, FIRST_OPEN_ENVIRONMENT_SHA_ENV,
  readFirstOpenEnvironment } from "../ops/platform-hosting-v1/first-open-environment.ts";
import { openTenantManagementTlsAwsRotation, type TenantManagementTlsAwsPlan } from "../ops/platform-hosting-v1/tenant-management-tls-aws.ts";
import type { TenantManagementTlsRotation } from "../ops/platform-hosting-v1/tenant-management-tls-rotation.ts";

export async function rotateTenantManagementTlsMain(
  argv: string[],
  { read = (path: string) => readFile(path, "utf8"), openRotation = openTenantManagementTlsAwsRotation } = {},
) {
  const [operation, planFile, approvedSha256, profile, receiptFile, ...extra] = argv;
  if (!["prepare", "activate", "rollback"].includes(operation) || !planFile ||
    !/^[a-f0-9]{64}$/.test(approvedSha256 ?? "") || !/^[A-Za-z0-9_.-]{1,64}$/.test(profile ?? "") ||
    extra.length || (operation === "prepare" ? Boolean(receiptFile) : !receiptFile)) throw Error("TENANT_MANAGEMENT_TLS_AWS_ARGUMENTS");
  const raw = await read(planFile);
  if (Buffer.byteLength(raw) > 65_536) throw Error("TENANT_MANAGEMENT_TLS_AWS_PLAN");
  const plan: TenantManagementTlsAwsPlan = JSON.parse(raw.trimStart());
  const environment = JSON.stringify(plan.environment);
  readFirstOpenEnvironment({
    [FIRST_OPEN_ENVIRONMENT_ENV]: environment,
    [FIRST_OPEN_ENVIRONMENT_SHA_ENV]: createHash("sha256").update(environment).digest("hex"),
  });
  const receiptText = receiptFile ? await read(receiptFile) : null;
  if (receiptText && Buffer.byteLength(receiptText) > 65_536) throw Error("TENANT_MANAGEMENT_TLS_AWS_RECEIPT");
  const receipt = receiptText ? JSON.parse(receiptText.trimStart()) as { planSha256?: string; rotation?: TenantManagementTlsRotation } : null;
  if (receiptFile && (!receipt?.rotation || receipt.planSha256 !== approvedSha256)) throw Error("TENANT_MANAGEMENT_TLS_AWS_RECEIPT");
  const adapter = await openRotation({ plan, approvedSha256, credentials: defaultProvider({ profile }), signal: AbortSignal.timeout(60_000) });
  if (operation === "prepare") return { planSha256: approvedSha256, rotation: await adapter.prepare() };
  const outcome = await adapter.publish(receipt!.rotation!, operation as "activate" | "rollback");
  const executionRole = plan.executionRole && (outcome === "READY" || outcome === "ALREADY_READY")
    ? await adapter.readExecutionRoleReceipt() : undefined;
  return { planSha256: approvedSha256, outcome, ...(executionRole && { executionRole }) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  rotateTenantManagementTlsMain(process.argv.slice(2)).then(result => {
    process.stdout.write(JSON.stringify(result) + "\n");
    if ("outcome" in result && result.outcome === "UNCONFIRMED") process.exitCode = 1;
  }, error => {
    const message = error instanceof Error && /^TENANT_MANAGEMENT_TLS_(?:AWS_|ROTATION_)[A-Z_]+$/.test(error.message)
      ? error.message : "TENANT_MANAGEMENT_TLS_AWS_OPERATION_FAILED";
    process.stderr.write(message + "\n");
    process.exitCode = 1;
  });
}
