import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { assertTenantResourceFence, deriveTenantRuntimeSecretName } from "../../lib/deployments/execution/tenant-database.ts";
import { sharedTenantMediaTaskRoleArn } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import { firstOpenTenantStackName, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { firstOpenTenantExecutionRoleName, firstOpenTenantExecutionStackName, firstOpenTenantMediaStackName } from "./first-open-tenant-media.ts";
import { createFirstOpenHttpsHandler } from "./first-open-https-scope.ts";
import { isFirstOpenRuntimeSession, type FirstOpenRuntimeIdentity } from "./first-open-task-identity.ts";

export const firstOpenOrderTagNames = {
  environment: "FirstOpenEnvironmentId", instance: "FirstOpenAppInstanceId", workspace: "FirstOpenWorkspaceId",
  deployment: "FirstOpenDeploymentId", workloadStack: "FirstOpenTenantStack", mediaStack: "FirstOpenMediaStack",
  mediaRole: "FirstOpenMediaRole", secret: "FirstOpenRuntimeSecretName", service: "FirstOpenServiceName",
  injectionStack: "FirstOpenInjectionStack", injectionRole: "FirstOpenInjectionRole",
  stableHash: "FirstOpenStableHash", marker: "FirstOpenOwnershipMarker",
} as const;

export type FirstOpenOrderSessionInput = { environment: FirstOpenEnvironmentScope; identity: FirstOpenRuntimeIdentity;
  fence: TenantExternalOperationFence; executionId: string; writeBefore: number; signal: AbortSignal };

function scopedTags(environment: FirstOpenEnvironmentScope, fence: TenantExternalOperationFence) {
  const resource = fence.resourceFence;
  assertTenantResourceFence(resource);
  const tenant = resource.identity;
  if (tenant.environmentId !== environment.environmentId || tenant.cellKey !== environment.cellKey ||
      !/^app_[a-f0-9]{24}$/.test(tenant.appInstanceId) || !/^wsp_[a-f0-9]{24}$/.test(tenant.workspaceId) ||
      resource.generation !== 1 || fence.epoch !== 1 || fence.intent !== "provision" || fence.state !== "active" ||
      resource.ownerDeploymentId !== fence.ownerDeploymentId || fence.provisionPredecessor !== undefined) {
    throw Error("FIRST_OPEN_ORDER_SESSION_SCOPE");
  }
  const name = firstOpenTenantStackName(environment, tenant.appInstanceId);
  const values: Record<keyof typeof firstOpenOrderTagNames, string> = {
    environment: environment.environmentId, instance: tenant.appInstanceId, workspace: tenant.workspaceId,
    deployment: resource.ownerDeploymentId, workloadStack: name, mediaStack: firstOpenTenantMediaStackName(environment, tenant.appInstanceId),
    mediaRole: sharedTenantMediaTaskRoleArn(tenant.appInstanceId, environment).split("/").at(-1)!,
    injectionStack: firstOpenTenantExecutionStackName(environment, tenant.appInstanceId),
    injectionRole: firstOpenTenantExecutionRoleName(environment, tenant.appInstanceId),
    secret: deriveTenantRuntimeSecretName(resource), service: name.slice(environment.tenantStackPrefix.length) + "-ecs-service",
    stableHash: tenant.stableIdentityHash, marker: resource.ownershipMarker,
  };
  return Object.entries(firstOpenOrderTagNames).map(([key, Key]) => ({ Key, Value: values[key as keyof typeof values] }));
}

/** The same task role is restricted to one admitted namespace on its scoped session. */
export async function assumeFirstOpenOrderSession(input: FirstOpenOrderSessionInput,
  { now = Date.now, client, policy }: { now?: () => number; client?: Pick<STSClient, "send">; policy?: string } = {}): Promise<FirstOpenRuntimeIdentity> {
  const { environment, executionId, fence, identity, signal, writeBefore } = input;
  signal.throwIfAborted();
  const duration = Math.min(3_600, Math.floor((writeBefore - now()) / 1000));
  if (identity.roleArn !== environment.webRoleArn || !/^exec_[a-f0-9]{32}$/.test(executionId) ||
      !Number.isSafeInteger(writeBefore) || duration < 900) throw Error("FIRST_OPEN_ORDER_SESSION_SCOPE");
  const endpoint = `https://sts.${environment.region}.amazonaws.com`;
  const sts = client ?? new STSClient({ region: environment.region, endpoint, credentials: identity.credentials,
    requestHandler: createFirstOpenHttpsHandler(endpoint, "official", environment.region), maxAttempts: 1 });
  const tags = scopedTags(environment, fence);
  const result = await sts.send(new AssumeRoleCommand({ RoleArn: identity.roleArn, RoleSessionName: executionId,
    DurationSeconds: duration, Tags: tags, ...(policy === undefined ? {} : { Policy: policy }) }), { abortSignal: signal });
  signal.throwIfAborted();
  const sessionArn = result.AssumedRoleUser?.Arn;
  const { AccessKeyId, SecretAccessKey, SessionToken, Expiration } = result.Credentials ?? {};
  if (!isFirstOpenRuntimeSession(sessionArn, identity.roleArn, 64, environment) || !sessionArn?.endsWith(`/${executionId}`) ||
      !AccessKeyId || !/^ASIA[A-Z0-9]{16}$/.test(AccessKeyId) || !SecretAccessKey ||
      !/^[a-zA-Z0-9/+=]{40}$/.test(SecretAccessKey) || !SessionToken || !/^[\x21-\x7e]{16,16384}$/.test(SessionToken) ||
      !Expiration || !Number.isFinite(Expiration.getTime()) || Expiration.getTime() <= now() + 5_000 ||
      Expiration.getTime() > writeBefore + 5_000) throw Error("FIRST_OPEN_ORDER_SESSION_UNCONFIRMED");
  return { ...identity, credentials: async () => {
    signal.throwIfAborted();
    if (now() + 5_000 >= Math.min(writeBefore, Expiration.getTime())) throw Error("FIRST_OPEN_ORDER_SESSION_EXPIRED");
    return { accessKeyId: AccessKeyId, secretAccessKey: SecretAccessKey, sessionToken: SessionToken, expiration: Expiration };
  } };
}
