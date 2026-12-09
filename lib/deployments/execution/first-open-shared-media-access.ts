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

export function sharedTenantMediaTaskRoleArn(instanceId: string): string {
  sharedTenantObjectPrefix(instanceId);
  return `arn:aws:iam::${account}:role/TechlongSandboxTenantFiles-${instanceId.slice(4)}`;
}

export function sharedTenantMediaTaskPolicy(instanceId: string) {
  return { Version: "2012-10-17", Statement: sharedTenantS3Statements(instanceId) };
}

export const SHARED_TENANT_MEDIA_POLICY_NAME = "TenantFiles";

export function sharedTenantMediaTaskTrustPolicy() {
  return { Version: "2012-10-17", Statement: [{
    Effect: "Allow", Principal: { Service: "ecs-tasks.amazonaws.com" }, Action: "sts:AssumeRole",
    Condition: { StringEquals: { "aws:SourceAccount": account },
      ArnLike: { "aws:SourceArn": `arn:aws:ecs:ca-central-1:${account}:*` } },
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
export async function verifySharedTenantMediaRoleObservation(instanceId: string, observed: ObservedRole):
  Promise<SharedTenantMediaRoleEvidence> {
  if (observed.roleArn !== sharedTenantMediaTaskRoleArn(instanceId) || !roleId.test(observed.roleId) ||
      canonicalJson(observed.trustPolicy) !== canonicalJson(sharedTenantMediaTaskTrustPolicy()) ||
      canonicalJson(observed.inlinePolicyNames) !== canonicalJson([SHARED_TENANT_MEDIA_POLICY_NAME]) ||
      !Array.isArray(observed.attachedPolicyArns) || observed.attachedPolicyArns.length ||
      canonicalJson(observed.inlinePolicy) !== canonicalJson(sharedTenantMediaTaskPolicy(instanceId))) {
    throw Error("FIRST_OPEN_MEDIA_ROLE_READBACK_SCOPE");
  }
  return { roleArn: observed.roleArn, roleId: observed.roleId,
    policyDocumentSha256: await sha256Hex(observed.inlinePolicy), effectiveScopeReadbackSha256: await sha256Hex(observed) };
}

export function checkedSharedTenantMediaInputs(inputs: SharedTenantMediaInputs, instanceId: string) {
  if (inputs.bucket !== FIRST_OPEN_SHARED_TENANT_BUCKET) {
    if (inputs.keyPrefix !== undefined || inputs.mediaAccess !== undefined) throw Error("FIRST_OPEN_MEDIA_BUCKET_SCOPE");
    return undefined;
  }
  const keyPrefix = sharedTenantObjectPrefix(instanceId);
  const access = inputs.mediaAccess;
  if (inputs.keyPrefix !== keyPrefix || !access ||
      access.roleArn !== sharedTenantMediaTaskRoleArn(instanceId) || !roleId.test(access.roleId) ||
      !digest.test(access.policyDocumentSha256) || !digest.test(access.effectiveScopeReadbackSha256)) {
    throw Error("FIRST_OPEN_MEDIA_ROLE_EVIDENCE");
  }
  return { bucket: inputs.bucket, keyPrefix, access };
}

export async function bindSharedTenantMediaAccess(inputs: SharedTenantMediaInputs, instanceId: string) {
  const bound = checkedSharedTenantMediaInputs(inputs, instanceId);
  if (bound && bound.access.policyDocumentSha256 !== await sha256Hex(sharedTenantMediaTaskPolicy(instanceId))) {
    throw Error("FIRST_OPEN_MEDIA_POLICY_SCOPE");
  }
  return bound;
}
