import type { SimulatePrincipalPolicyCommandOutput } from "@aws-sdk/client-iam";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { sha256Hex } from "../../lib/deployments/execution/hash.ts";
import type { SingleDeploymentClaimScope } from "../../lib/deployments/execution/single-deployment-scope.ts";
import { assertTenantResourceFence } from "../../lib/deployments/execution/tenant-database.ts";
import { firstOpenTenantStackName, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { createFirstOpenInspectorSdk, type InspectorRead } from "./first-open-inspector-sdk.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "./first-open-https-scope.ts";
import { FIRST_OPEN_EXECUTION_MANAGED_BY, FIRST_OPEN_MEDIA_MANAGED_BY, firstOpenTenantExecutionStackName,
  firstOpenTenantMediaStackName } from "./first-open-tenant-media.ts";
import type { FirstOpenRuntimeIdentity } from "./first-open-task-identity.ts";

type Input = { environment: FirstOpenEnvironmentScope; identity: Pick<FirstOpenRuntimeIdentity, "roleArn" | "credentials">;
  scope: SingleDeploymentClaimScope; fence: TenantExternalOperationFence; executionId: string; reviewSha256: string;
  basisSha256: string; writeBefore: number; now: () => number; signal: AbortSignal };
type Stack = { StackName?: string; StackId?: string; StackStatus?: string; RoleARN?: string; RootId?: string; ParentId?: string;
  EnableTerminationProtection?: boolean; Tags?: { Key?: string; Value?: string }[] };

const prospectiveStackId = "00000000-0000-4000-8000-000000000000";
const physicalId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const actions = ["cloudformation:DescribeStacks", "cloudformation:DeleteStack"];
const fail = () => Error("ECS_FIRST_OPEN_ORDER_CLEANUP_PERMISSIONS_UNVERIFIED");

/** Observe the cleanup principal's IAM decision for this order's three stack paths.
 * An absent stack has a prospective ARN. Subsequent checks use the observed ID.
 */
export async function observeFirstOpenCleanupPermissions(input: Input, read?: InspectorRead) {
  const { environment, identity, scope, fence, executionId, reviewSha256, basisSha256, writeBefore, now, signal } = input;
  const tenant = fence.resourceFence.identity;
  assertTenantResourceFence(fence.resourceFence);
  signal.throwIfAborted();
  const startedAt = now();
  if (identity.roleArn !== environment.webRoleArn || scope.environmentId !== environment.environmentId ||
      scope.appInstanceId !== tenant.appInstanceId || scope.environmentId !== tenant.environmentId || tenant.cellKey !== environment.cellKey ||
      scope.deploymentId !== fence.ownerDeploymentId || scope.deploymentId !== fence.resourceFence.ownerDeploymentId ||
      scope.artifactRef !== environment.tenantImage || fence.state !== "active" || fence.intent !== "provision" || fence.epoch !== 1 ||
      fence.schemaVersion !== 1 || fence.provisionPredecessor !== undefined || fence.resourceFence.generation !== 1 ||
      fence.marker !== `tl_epoch_${tenant.stableIdentityHash.slice(0, 24)}_g1_e1` ||
      !digest.test(fence.operationHash) || !/^exec_[a-f0-9]{32}$/.test(executionId) ||
      ![reviewSha256, basisSha256].every(value => digest.test(value)) ||
      !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(writeBefore) || startedAt >= writeBefore) throw fail();
  const observe = read ?? createFirstOpenInspectorSdk(identity.credentials, FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT, "official", environment.region).read;
  const expected = [
    { name: firstOpenTenantStackName(environment, tenant.appInstanceId), managedBy: "techlong-provisioner" },
    { name: firstOpenTenantMediaStackName(environment, tenant.appInstanceId), managedBy: FIRST_OPEN_MEDIA_MANAGED_BY },
    { name: firstOpenTenantExecutionStackName(environment, tenant.appInstanceId), managedBy: FIRST_OPEN_EXECUTION_MANAGED_BY },
  ];
  const tagContext = (ContextKeyName: string, value: string) => ({ ContextKeyName, ContextKeyType: "string", ContextKeyValues: [value] });
  const observed = await Promise.all(expected.map(async ({ name, managedBy }) => {
    const prefix = `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/${name}/`;
    const tags = { AppInstanceId: tenant.appInstanceId, CellId: environment.cellKey, WorkspaceId: tenant.workspaceId,
      DeploymentId: scope.deploymentId, ResourceGeneration: "1", Environment: environment.environmentKey, EnvironmentKey: environment.environmentKey,
      ManagedBy: managedBy, ExternalOperationEpoch: "1", ExternalOperationIntent: fence.intent,
      ExternalOperationMarker: fence.marker, ExternalOperationHash: fence.operationHash,
      ...(managedBy !== "techlong-provisioner" && { FirstOpenEnvironmentId: environment.environmentId }) };
    let stack: Stack | undefined;
    try {
      const response = await observe("cloudformation", "describe-stacks", { StackName: name }, signal) as { Stacks?: Stack[]; NextToken?: string };
      if (response.NextToken || response.Stacks?.length !== 1) throw fail();
      [stack] = response.Stacks;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error) || error.name !== "ValidationError" ||
          ![`Stack with id ${name} does not exist`, `Stack with id ${name} does not exist.`].includes(error.message)) throw fail();
    }
    if (stack && (stack.StackName !== name || !stack.StackId?.startsWith(prefix) || !physicalId.test(stack.StackId.slice(prefix.length)) ||
        stack.RoleARN !== environment.cloudFormationRoleArn || stack.RootId || stack.ParentId || stack.EnableTerminationProtection !== false ||
        !["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"].includes(stack.StackStatus ?? "") ||
        Object.entries(tags).some(([key, value]) => {
          const matches = stack!.Tags?.filter(tag => tag.Key === key);
          return matches?.length !== 1 || matches[0].Value !== value;
        }))) throw fail();
    signal.throwIfAborted();
    const resourceArn = stack?.StackId ?? prefix + prospectiveStackId;
    const contexts = [tagContext("aws:RequestedRegion", environment.region),
      ...Object.entries(tags).map(([key, value]) => tagContext(`aws:ResourceTag/${key}`, value))];
    let result: SimulatePrincipalPolicyCommandOutput;
    try {
      result = await observe("iam", "simulate-principal-policy", { PolicySourceArn: environment.cleanupCallerArn,
        ResourceArns: [resourceArn], ActionNames: actions, ContextEntries: contexts }, signal) as SimulatePrincipalPolicyCommandOutput;
    } catch {
      signal.throwIfAborted();
      throw fail();
    }
    if (result.IsTruncated || result.Marker || result.EvaluationResults?.length !== actions.length || actions.some(action => {
      const rows = result.EvaluationResults!.filter(row => row.EvalActionName === action && row.EvalResourceName === resourceArn);
      return rows.length !== 1 || rows[0].EvalDecision !== "allowed" || rows[0].MissingContextValues?.length ||
        rows[0].PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary === false ||
        rows[0].OrganizationsDecisionDetail?.AllowedByOrganizations === false;
    })) throw fail();
    return { resourceArn, prospective: !stack, actions, tags };
  }));
  signal.throwIfAborted();
  const observedAt = now();
  if (!Number.isSafeInteger(observedAt) || observedAt < startedAt || observedAt >= writeBefore) throw fail();
  return { observedAt, permissionsEvidenceSha256: await sha256Hex({ environmentId: environment.environmentId, scope,
    executionId, reviewSha256, basisSha256, principalArn: environment.cleanupCallerArn, writeBefore, observedAt, observed }) };
}
