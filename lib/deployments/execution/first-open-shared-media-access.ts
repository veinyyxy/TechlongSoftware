import {
  FIRST_OPEN_SHARED_TENANT_BUCKET, sharedTenantObjectPrefix, sharedTenantS3Statements,
} from "./first-open-shared-media.mjs";
import { canonicalJson, sha256Hex } from "./hash.ts";

const account = "402010193138";
const digest = /^[a-f0-9]{64}$/;
const roleId = /^AROA[A-Z0-9]{16,32}$/;

export type SharedTenantMediaRoleEvidence = Readonly<{
  roleArn: string;
  roleId: string;
  policyDocumentSha256: string;
  effectiveScopeReadbackSha256: string;
}>;

export type SharedTenantMediaInputs = Readonly<{
  bucket: string;
  keyPrefix?: string;
  mediaAccess?: SharedTenantMediaRoleEvidence;
}>;
export type SharedTenantMediaEnvironment = Readonly<{ account: string; region: string; mediaBucket: string; tenantMediaRolePrefix: string }>;

export function sharedTenantMediaTaskRoleArn(instanceId: string, environment?: SharedTenantMediaEnvironment): string {
  sharedTenantObjectPrefix(instanceId);
  return `arn:aws:iam::${environment?.account ?? account}:role/${environment?.tenantMediaRolePrefix ?? "TechlongSandboxTenantFiles-"}${instanceId.slice(4)}`;
}

export function sharedTenantMediaTaskPolicy(instanceId: string, environment?: SharedTenantMediaEnvironment) {
  return { Version: "2012-10-17", Statement: sharedTenantS3Statements(instanceId, environment) };
}

export function firstOpenMediaBoundaryPolicy({ account, mediaBucket }: SharedTenantMediaEnvironment) {
  const arn = `arn:aws:s3:::${mediaBucket}`;
  const prefix = "tenants/${aws:PrincipalTag/AppInstanceId}/";
  const owner = { "s3:ResourceAccount": account };
  return { Version: "2012-10-17", Statement: [
    { Effect: "Allow", Action: ["s3:ListBucket"], Resource: arn,
      Condition: { StringEquals: owner, StringLike: { "s3:prefix": [prefix + "*"] } } },
    { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource: `${arn}/${prefix}*`,
      Condition: { StringEquals: owner } },
  ] };
}

export function isFirstOpenMediaBoundaryArn(value: unknown, accountId: string): value is string {
  return typeof value === "string" && value.startsWith(`arn:aws:iam::${accountId}:policy/`) &&
    /^[A-Za-z0-9_+=,.@\/-]{1,512}$/.test(value.split(":policy/")[1] ?? "");
}

export function iamPolicyDocument(document: unknown) {
  if (typeof document !== "string") return document;
  try { return JSON.parse(document.trim().startsWith("{") ? document : decodeURIComponent(document)) as unknown; }
  catch { throw Error("FIRST_OPEN_IAM_POLICY_DOCUMENT"); }
}

export const SHARED_TENANT_MEDIA_POLICY_NAME = "TenantFiles";

export function sharedTenantMediaTaskTrustPolicy(environment?: SharedTenantMediaEnvironment) {
  return { Version: "2012-10-17", Statement: [{
    Effect: "Allow", Principal: { Service: "ecs-tasks.amazonaws.com" }, Action: "sts:AssumeRole",
    Condition: { StringEquals: { "aws:SourceAccount": environment?.account ?? account },
      ArnLike: { "aws:SourceArn": `arn:aws:ecs:${environment?.region ?? "ca-central-1"}:${environment?.account ?? account}:*` } },
  }] };
}

type ObservedRole = Readonly<{
  roleArn: string;
  roleId: string;
  trustPolicy: unknown;
  inlinePolicy: unknown;
  inlinePolicyNames: readonly string[];
  attachedPolicyArns: readonly string[];
}>;

/** Build a pin from independently read IAM metadata. This never calls IAM. */
export async function verifySharedTenantMediaRoleObservation(instanceId: string, observed: ObservedRole, environment?: SharedTenantMediaEnvironment):
  Promise<SharedTenantMediaRoleEvidence> {
  if (observed.roleArn !== sharedTenantMediaTaskRoleArn(instanceId, environment) || !roleId.test(observed.roleId) ||
      canonicalJson(observed.trustPolicy) !== canonicalJson(sharedTenantMediaTaskTrustPolicy(environment)) ||
      canonicalJson(observed.inlinePolicyNames) !== canonicalJson([SHARED_TENANT_MEDIA_POLICY_NAME]) ||
      !Array.isArray(observed.attachedPolicyArns) || observed.attachedPolicyArns.length ||
      canonicalJson(observed.inlinePolicy) !== canonicalJson(sharedTenantMediaTaskPolicy(instanceId, environment))) {
    throw Error("FIRST_OPEN_MEDIA_ROLE_READBACK_SCOPE");
  }
  return { roleArn: observed.roleArn, roleId: observed.roleId,
    policyDocumentSha256: await sha256Hex(observed.inlinePolicy), effectiveScopeReadbackSha256: await sha256Hex(observed) };
}

export function checkedSharedTenantMediaInputs(inputs: SharedTenantMediaInputs, instanceId: string, environment?: SharedTenantMediaEnvironment) {
  if (inputs.bucket !== (environment?.mediaBucket ?? FIRST_OPEN_SHARED_TENANT_BUCKET)) {
    if (environment || inputs.keyPrefix !== undefined || inputs.mediaAccess !== undefined) throw Error("FIRST_OPEN_MEDIA_BUCKET_SCOPE");
    return undefined;
  }
  const keyPrefix = sharedTenantObjectPrefix(instanceId);
  const access = inputs.mediaAccess;
  if (inputs.keyPrefix !== keyPrefix || !access ||
      access.roleArn !== sharedTenantMediaTaskRoleArn(instanceId, environment) || !roleId.test(access.roleId) ||
      !digest.test(access.policyDocumentSha256) || !digest.test(access.effectiveScopeReadbackSha256)) {
    throw Error("FIRST_OPEN_MEDIA_ROLE_EVIDENCE");
  }
  return { bucket: inputs.bucket, keyPrefix, access };
}

export async function bindSharedTenantMediaAccess(inputs: SharedTenantMediaInputs, instanceId: string, environment?: SharedTenantMediaEnvironment) {
  const bound = checkedSharedTenantMediaInputs(inputs, instanceId, environment);
  if (bound && bound.access.policyDocumentSha256 !== await sha256Hex(sharedTenantMediaTaskPolicy(instanceId, environment))) {
    throw Error("FIRST_OPEN_MEDIA_POLICY_SCOPE");
  }
  return bound;
}
