import { setTimeout as delay } from "node:timers/promises";
import { CloudFormationClient, CreateStackCommand, DescribeStacksCommand, GetTemplateCommand, ListStackResourcesCommand } from "@aws-sdk/client-cloudformation";
import type { Stack } from "@aws-sdk/client-cloudformation";
import { IAMClient, GetPolicyCommand, GetPolicyVersionCommand, GetRoleCommand, GetRolePolicyCommand,
  ListRolePoliciesCommand, ListAttachedRolePoliciesCommand } from "@aws-sdk/client-iam";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { DescribeSecretCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { assertTenantResourceFence, deriveTenantRuntimeSecretName } from "../../lib/deployments/execution/tenant-database.ts";
import { firstOpenMediaBoundaryPolicy, iamPolicyDocument, isFirstOpenMediaBoundaryArn, SHARED_TENANT_MEDIA_POLICY_NAME,
  sharedTenantMediaTaskPolicy, sharedTenantMediaTaskRoleArn, sharedTenantMediaTaskTrustPolicy,
  type SharedTenantMediaEnvironment } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import type { FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { createFirstOpenHttpsHandler } from "./first-open-https-scope.ts";
import { isFirstOpenRuntimeSession, type FirstOpenRuntimeIdentity } from "./first-open-task-identity.ts";

export const FIRST_OPEN_MEDIA_MANAGED_BY = "techlong-first-open-media";
export const FIRST_OPEN_MEDIA_ROLE_LOGICAL_ID = "TenantMediaRole";
export const FIRST_OPEN_EXECUTION_MANAGED_BY = "techlong-first-open-injection";
export const FIRST_OPEN_EXECUTION_ROLE_LOGICAL_ID = "TenantExecutionRole";
const executionPolicyName = "TenantPinnedImageAndSecrets";
type Identity = Pick<FirstOpenRuntimeIdentity, "roleArn" | "credentials">;
type PolicyRequest = {
  (service: "iam", action: "get-policy", input: { PolicyArn: string }): Promise<{ Policy?: { Arn?: string; DefaultVersionId?: string } }>;
  (service: "iam", action: "get-policy-version", input: { PolicyArn: string; VersionId: string }):
    Promise<{ PolicyVersion?: { Document?: unknown; VersionId?: string; IsDefaultVersion?: boolean } }>;
};
type Input = { environment: FirstOpenEnvironmentScope; identity: Identity; fence: TenantExternalOperationFence;
  assertClaim(signal: AbortSignal): Promise<void>; boundaryArn: string; writeBefore: number; signal: AbortSignal };
const roleOutput = (logicalId: string, attribute: string) => ({ Value: { "Fn::GetAtt": [logicalId, attribute] } });

function roleStackName(environment: FirstOpenEnvironmentScope, instanceId: string, prefix: "media" | "exec") {
  if (!/^app_[a-f0-9]{24}$/.test(instanceId)) throw Error("FIRST_OPEN_MEDIA_STACK_SCOPE");
  const name = `${environment.tenantStackPrefix}${prefix}-${instanceId.slice(-16)}`;
  if (!/^[A-Za-z][A-Za-z0-9-]{0,127}$/.test(name)) throw Error("FIRST_OPEN_MEDIA_STACK_SCOPE");
  return name;
}

export const firstOpenTenantMediaStackName = (environment: FirstOpenEnvironmentScope, instanceId: string) => roleStackName(environment, instanceId, "media");
export const firstOpenTenantExecutionStackName = (environment: FirstOpenEnvironmentScope, instanceId: string) => roleStackName(environment, instanceId, "exec");
export function firstOpenTenantExecutionRoleName(environment: FirstOpenEnvironmentScope, instanceId: string) {
  const roleName = `${environment.tenantMediaRolePrefix}exec-${instanceId.slice(4)}`;
  if (!/^app_[a-f0-9]{24}$/.test(instanceId) || !/^[A-Za-z0-9_+=,.@-]{1,64}$/.test(roleName)) throw Error("FIRST_OPEN_TENANT_EXECUTION_ROLE_SCOPE");
  return roleName;
}

export async function verifyFirstOpenMediaBoundary(request: PolicyRequest, environment: SharedTenantMediaEnvironment, boundaryArn: string) {
  return verifyBoundary(request, environment.account, boundaryArn, firstOpenMediaBoundaryPolicy(environment));
}

export async function verifyFirstOpenTenantExecutionBoundary(request: PolicyRequest, environment: FirstOpenEnvironmentScope, boundaryArn: string) {
  return verifyBoundary(request, environment.account, boundaryArn, firstOpenTenantExecutionBoundaryPolicy(environment));
}

async function verifyBoundary(request: PolicyRequest, account: string, boundaryArn: string, expectedPolicy: unknown) {
  if (!isFirstOpenMediaBoundaryArn(boundaryArn, account)) throw Error("FIRST_OPEN_MEDIA_BOUNDARY_SCOPE");
  const { Policy } = await request("iam", "get-policy", { PolicyArn: boundaryArn });
  const versionId = Policy?.DefaultVersionId;
  if (Policy?.Arn !== boundaryArn || !versionId || !/^v[1-9][0-9]{0,8}$/.test(versionId)) {
    throw Error("FIRST_OPEN_MEDIA_BOUNDARY_SCOPE");
  }
  const { PolicyVersion } = await request("iam", "get-policy-version", { PolicyArn: boundaryArn, VersionId: versionId });
  const policy = iamPolicyDocument(PolicyVersion?.Document);
  if (PolicyVersion?.VersionId !== versionId || PolicyVersion.IsDefaultVersion !== true ||
      canonicalJson(policy) !== canonicalJson(expectedPolicy)) throw Error("FIRST_OPEN_MEDIA_BOUNDARY_SCOPE");
  return { arn: boundaryArn, versionId, policyDocumentSha256: await sha256Hex(policy) };
}

export function renderFirstOpenTenantMediaStack(environment: FirstOpenEnvironmentScope, fence: TenantExternalOperationFence, boundaryArn: string) {
  const { resourceFence } = fence;
  assertTenantResourceFence(resourceFence);
  const tenant = resourceFence.identity;
  if (tenant.environmentId !== environment.environmentId || tenant.cellKey !== environment.cellKey ||
      resourceFence.ownerDeploymentId !== fence.ownerDeploymentId || resourceFence.generation !== 1 || fence.epoch !== 1 ||
      fence.intent !== "provision" || fence.state !== "active" || fence.provisionPredecessor !== undefined ||
      !/^[a-f0-9]{64}$/.test(fence.operationHash) || fence.marker !== `tl_epoch_${tenant.stableIdentityHash.slice(0, 24)}_g1_e1` ||
      !isFirstOpenMediaBoundaryArn(boundaryArn, environment.account)) throw Error("FIRST_OPEN_MEDIA_STACK_SCOPE");
  const stackName = firstOpenTenantMediaStackName(environment, tenant.appInstanceId);
  const roleArn = sharedTenantMediaTaskRoleArn(tenant.appInstanceId, environment);
  const roleName = roleArn.split("/").at(-1)!;
  const tags = {
    ManagedBy: FIRST_OPEN_MEDIA_MANAGED_BY, Environment: environment.environmentKey, EnvironmentKey: environment.environmentKey,
    FirstOpenEnvironmentId: environment.environmentId, CellId: environment.cellKey, AppInstanceId: tenant.appInstanceId,
    WorkspaceId: tenant.workspaceId, DeploymentId: fence.ownerDeploymentId, ResourceGeneration: "1",
    ExternalOperationEpoch: "1", ExternalOperationIntent: "provision", ExternalOperationMarker: fence.marker,
    ExternalOperationHash: fence.operationHash,
  };
  const template = { AWSTemplateFormatVersion: "2010-09-09", Resources: {
    [FIRST_OPEN_MEDIA_ROLE_LOGICAL_ID]: { Type: "AWS::IAM::Role", Properties: {
      RoleName: roleName, PermissionsBoundary: boundaryArn, AssumeRolePolicyDocument: sharedTenantMediaTaskTrustPolicy(environment),
      Policies: [{ PolicyName: SHARED_TENANT_MEDIA_POLICY_NAME, PolicyDocument: sharedTenantMediaTaskPolicy(tenant.appInstanceId, environment) }],
      Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
    } },
  }, Outputs: { RoleArn: roleOutput(FIRST_OPEN_MEDIA_ROLE_LOGICAL_ID, "Arn"), RoleId: roleOutput(FIRST_OPEN_MEDIA_ROLE_LOGICAL_ID, "RoleId") } };
  return { stackName, roleName, roleArn, tags, template };
}

function tenantExecutionPermissions(environment: FirstOpenEnvironmentScope) {
  const { region, account, controlPublicKey } = environment;
  const repository = environment.tenantRepository.split("/").slice(1).join("/");
  const regional = { "aws:RequestedRegion": region };
  return [
    { Effect: "Allow", Action: "ecr:GetAuthorizationToken", Resource: "*", Condition: { StringEquals: regional } },
    { Effect: "Allow", Action: ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"],
      Resource: `arn:aws:ecr:${region}:${account}:repository/${repository}`, Condition: { StringEquals: regional } },
    tenantRuntimeSecretRead(environment, controlPublicKey),
  ];
}

function tenantRuntimeSecretRead(environment: FirstOpenEnvironmentScope, { arn, versionId }: { arn: string; versionId?: string | readonly string[] }) {
  return { Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: arn,
    Condition: { StringEquals: { "aws:RequestedRegion": environment.region, ...(versionId && { "secretsmanager:VersionId": versionId }) } } };
}

export function firstOpenTenantExecutionBoundaryPolicy(environment: FirstOpenEnvironmentScope) {
  return { Version: "2012-10-17", Statement: [...tenantExecutionPermissions(environment), tenantRuntimeSecretRead(environment, {
    arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:\${aws:PrincipalTag/FirstOpenRuntimeSecretName}-??????`,
  })] };
}

/** Exact ECS injection policy candidate. The role is deployable only after the
 * actual Secret ARN and version have been independently confirmed. */
type RuntimePin = { arn: string; versionId: string };

function executionRoleFor(environment: FirstOpenEnvironmentScope, fence: TenantExternalOperationFence, boundaryArn: string,
  applicationSecret: RuntimePin, candidate?: RuntimePin) {
  const { tags } = renderFirstOpenTenantMediaStack(environment, fence, boundaryArn);
  const resource = fence.resourceFence;
  const runtimeName = deriveTenantRuntimeSecretName(resource);
  const secretPrefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${runtimeName}-`;
  if (!applicationSecret.arn.startsWith(secretPrefix) || !/^[A-Za-z0-9]{6}$/.test(applicationSecret.arn.slice(secretPrefix.length)) ||
      !/^[A-Za-z0-9-]{32,64}$/.test(applicationSecret.versionId) || applicationSecret.arn === environment.controlPublicKey.arn) {
    throw Error("FIRST_OPEN_TENANT_EXECUTION_SECRET_SCOPE");
  }
  if (candidate && (candidate.arn !== applicationSecret.arn || candidate.versionId === applicationSecret.versionId ||
      !/^[A-Za-z0-9-]{32,64}$/.test(candidate.versionId))) throw Error("FIRST_OPEN_TENANT_EXECUTION_SECRET_SCOPE");
  const roleName = firstOpenTenantExecutionRoleName(environment, resource.identity.appInstanceId);
  const ownership = { ...tags, ManagedBy: FIRST_OPEN_EXECUTION_MANAGED_BY, FirstOpenRuntimeSecretName: runtimeName };
  const policy = { Version: "2012-10-17", Statement: [...tenantExecutionPermissions(environment), tenantRuntimeSecretRead(environment, {
    arn: applicationSecret.arn, versionId: candidate ? [applicationSecret.versionId, candidate.versionId].sort() : applicationSecret.versionId,
  })] };
  const resourceDefinition = { Type: "AWS::IAM::Role", Properties: {
    RoleName: roleName, PermissionsBoundary: boundaryArn, AssumeRolePolicyDocument: sharedTenantMediaTaskTrustPolicy(environment),
    Policies: [{ PolicyName: executionPolicyName, PolicyDocument: policy }],
    Tags: Object.entries(ownership).map(([Key, Value]) => ({ Key, Value })),
  } };
  return { roleArn: `arn:aws:iam::${environment.account}:role/${roleName}`, roleName, resource: resourceDefinition, tags: ownership, policy };
}

export function renderFirstOpenTenantExecutionRole(environment: FirstOpenEnvironmentScope, fence: TenantExternalOperationFence,
  boundaryArn: string, applicationSecret: RuntimePin) {
  return executionRoleFor(environment, fence, boundaryArn, applicationSecret);
}

/** After the candidate version is verified, rollout may admit exactly the old
 * and new version of the same Secret. Steady state and rollback use the single
 * version renderer after independently observing that the other tasks drained. */
export function renderFirstOpenTenantExecutionOverlap(environment: FirstOpenEnvironmentScope, fence: TenantExternalOperationFence,
  boundaryArn: string, current: RuntimePin, candidate: RuntimePin) {
  return executionRoleFor(environment, fence, boundaryArn, current, candidate);
}

function clients(identity: Identity, region: string) {
  const options = (endpoint: string, clientRegion = region) => ({ endpoint, region: clientRegion,
    credentials: identity.credentials, maxAttempts: 1, requestHandler: createFirstOpenHttpsHandler(endpoint, "official", region) });
  const cfn = new CloudFormationClient(options(`https://cloudformation.${region}.amazonaws.com`));
  const sts = new STSClient(options(`https://sts.${region}.amazonaws.com`));
  const iam = new IAMClient(options("https://iam.amazonaws.com", "us-east-1"));
  const secrets = new SecretsManagerClient(options(`https://secretsmanager.${region}.amazonaws.com`));
  return { cfn, sts, iam, secrets };
}

type Ports = { cfn: Pick<CloudFormationClient, "send">; sts: Pick<STSClient, "send">; iam: Pick<IAMClient, "send">;
  secrets?: Pick<SecretsManagerClient, "send"> };
type Dependencies = { ports?: Ports; now?: () => number; pause?: typeof delay };
type RolePlan = { stackName: string; roleArn: string; roleName: string; logicalId: string; tags: Record<string, string>;
  template: unknown; policyName: string; policy: unknown; boundary: unknown; kind: "media" | "injection"; runtimePin?: RuntimePin };
const stackIdTail = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right);
function projectedTags(tags: { Key?: string; Value?: string }[] | undefined) {
  if (!tags) return null;
  const visible = tags.filter(({ Key }) => !Key?.startsWith("aws:"));
  return new Set(visible.map(tag => tag.Key)).size === visible.length ?
    Object.fromEntries(visible.map(({ Key, Value }) => [Key, Value])) : null;
}

export function prepareFirstOpenTenantMedia(input: Input, dependencies?: Dependencies) {
  const { environment, fence, boundaryArn } = input;
  return prepareFirstOpenRole(input, { ...renderFirstOpenTenantMediaStack(environment, fence, boundaryArn),
    logicalId: FIRST_OPEN_MEDIA_ROLE_LOGICAL_ID, policyName: SHARED_TENANT_MEDIA_POLICY_NAME, kind: "media",
    policy: sharedTenantMediaTaskPolicy(fence.resourceFence.identity.appInstanceId, environment),
    boundary: firstOpenMediaBoundaryPolicy(environment) }, dependencies);
}

export function renderFirstOpenTenantExecutionStack(input: Pick<Input, "environment" | "fence" | "boundaryArn"> &
  { applicationSecret: RuntimePin }, candidate?: RuntimePin): RolePlan {
  const { environment, fence, boundaryArn, applicationSecret } = input;
  const plan = executionRoleFor(environment, fence, boundaryArn, applicationSecret, candidate);
  const logicalId = FIRST_OPEN_EXECUTION_ROLE_LOGICAL_ID;
  const template = { AWSTemplateFormatVersion: "2010-09-09", Resources: { [logicalId]: plan.resource },
    Outputs: { RoleArn: roleOutput(logicalId, "Arn"), RoleId: roleOutput(logicalId, "RoleId") } };
  return { ...plan, template, logicalId, policyName: executionPolicyName, kind: "injection",
    stackName: firstOpenTenantExecutionStackName(environment, fence.resourceFence.identity.appInstanceId),
    boundary: firstOpenTenantExecutionBoundaryPolicy(environment), runtimePin: applicationSecret };
}

export async function prepareFirstOpenTenantExecutionRole(input: Input & { applicationSecret: RuntimePin }, dependencies?: Dependencies) {
  const receipt = await prepareFirstOpenRole(input, renderFirstOpenTenantExecutionStack(input), dependencies);
  return { ...receipt, applicationSecret: { ...input.applicationSecret } };
}

export async function verifyFirstOpenTenantExecutionRole(input: Input & { applicationSecret: RuntimePin }, dependencies?: Dependencies) {
  const receipt = await prepareFirstOpenRole(input, renderFirstOpenTenantExecutionStack(input), dependencies, false);
  return { ...receipt, applicationSecret: { ...input.applicationSecret } };
}

async function prepareFirstOpenRole(input: Input, plan: RolePlan,
  { ports = clients(input.identity, input.environment.region), now = Date.now, pause = delay }: Dependencies = {}, createMissing = true) {
  const { environment, identity, fence, assertClaim, writeBefore, boundaryArn } = input;
  if (identity.roleArn !== environment.webRoleArn || !Number.isSafeInteger(writeBefore) || writeBefore <= now()) {
    throw Error("FIRST_OPEN_MEDIA_SCOPE");
  }
  const { stackName, tags, template, kind, runtimePin } = plan;
  const prefix = `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/${stackName}/`;
  const checkId = (value: unknown): value is string => typeof value === "string" && value.startsWith(prefix) && stackIdTail.test(value.slice(prefix.length));
  const abortSignal = AbortSignal.any([input.signal, AbortSignal.timeout(Math.min(writeBefore - now(), 3_600_000))]);
  const guard = async () => {
    abortSignal.throwIfAborted();
    if (writeBefore <= now()) throw Error("FIRST_OPEN_MEDIA_DEADLINE");
    await assertClaim(abortSignal);
  };
  await guard();
  const caller = await ports.sts.send(new GetCallerIdentityCommand({}), { abortSignal });
  if (caller.Account !== environment.account || !isFirstOpenRuntimeSession(caller.Arn, identity.roleArn, 64, environment)) {
    throw Error("FIRST_OPEN_MEDIA_CALLER");
  }
  const readBoundary: PolicyRequest = (async (_service: "iam", action: "get-policy" | "get-policy-version",
    params: { PolicyArn: string; VersionId?: string }) => {
    if (action === "get-policy") return ports.iam.send(new GetPolicyCommand(params), { abortSignal });
    if (!params.VersionId) throw Error("FIRST_OPEN_MEDIA_BOUNDARY_SCOPE");
    return ports.iam.send(new GetPolicyVersionCommand({ ...params, VersionId: params.VersionId }), { abortSignal });
  }) as PolicyRequest;
  const boundaryProof = await verifyBoundary(readBoundary, environment.account, boundaryArn, plan.boundary);
  if (runtimePin) {
    await guard();
    const metadata = await ports.secrets?.send(new DescribeSecretCommand({ SecretId: runtimePin.arn }), { abortSignal });
    if (metadata?.ARN !== runtimePin.arn || metadata.DeletedDate || (metadata.KmsKeyId && metadata.KmsKeyId !== "alias/aws/secretsmanager") ||
        !metadata.VersionIdsToStages?.[runtimePin.versionId]?.includes("AWSCURRENT")) throw Error("FIRST_OPEN_TENANT_EXECUTION_SECRET_READBACK");
  }
  const describe = async (StackName: string, allowMissing: boolean): Promise<Stack | undefined> => {
    await guard();
    try {
      const { Stacks } = await ports.cfn.send(new DescribeStacksCommand({ StackName }), { abortSignal });
      const stack = Stacks?.[0];
      if (Stacks?.length !== 1 || !stack || !checkId(stack.StackId) || stack.StackName !== stackName ||
          (StackName !== stackName && stack.StackId !== StackName) || stack.RoleARN !== environment.cloudFormationRoleArn ||
          !same(projectedTags(stack.Tags), tags)) throw Error("FIRST_OPEN_MEDIA_STACK_SCOPE");
      return stack;
    } catch (error) {
      if (allowMissing && error instanceof Error && error.name === "ValidationError" && error.message === `Stack with id ${stackName} does not exist`) return;
      throw error;
    }
  };
  const before = await describe(stackName, true);
  let stackId = before?.StackId;
  if (!before) {
    if (!createMissing) throw Error("FIRST_OPEN_TENANT_EXECUTION_ROLE_NOT_FOUND");
    await guard();
    try {
      ({ StackId: stackId } = await ports.cfn.send(new CreateStackCommand({ StackName: stackName,
        RoleARN: environment.cloudFormationRoleArn, Capabilities: ["CAPABILITY_NAMED_IAM"],
        TemplateBody: canonicalJson(template), Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
        ClientRequestToken: `techlong-${kind}-${fence.operationHash}`,
      }), { abortSignal }));
    } catch { throw Error("FIRST_OPEN_MEDIA_CREATE_UNCONFIRMED"); }
  }
  if (!checkId(stackId)) throw Error("FIRST_OPEN_MEDIA_CREATE_UNCONFIRMED");
  let observed: Stack | undefined;
  for (let attempt = 0; attempt < 40; attempt++) {
    observed = await describe(stackId, false);
    if (observed?.StackStatus === "CREATE_COMPLETE") break;
    if (observed?.StackStatus !== "CREATE_IN_PROGRESS") throw Error("FIRST_OPEN_MEDIA_STACK_NOT_READY");
    await pause(1_500, undefined, { signal: abortSignal });
  }
  if (observed?.StackStatus !== "CREATE_COMPLETE") throw Error("FIRST_OPEN_MEDIA_STACK_NOT_READY");
  await guard();
  const receipt = await readExactFirstOpenRole({ environment, observed, plan, boundaryArn, ports, abortSignal });
  await guard();
  return { ...receipt, boundaryProof };
}

export async function readExactFirstOpenRole({ environment, observed, plan, boundaryArn, ports, abortSignal }: {
  environment: FirstOpenEnvironmentScope; observed: Stack; plan: RolePlan; boundaryArn: string;
  ports: Pick<Ports, "cfn" | "iam">; abortSignal: AbortSignal;
}) {
  const stackId = observed.StackId!;
  const { roleName, roleArn, tags, template, logicalId, policyName } = plan;
  const [{ TemplateBody }, { StackResourceSummaries, NextToken }] = await Promise.all([
    ports.cfn.send(new GetTemplateCommand({ StackName: stackId, TemplateStage: "Original" }), { abortSignal }),
    ports.cfn.send(new ListStackResourcesCommand({ StackName: stackId }), { abortSignal }),
  ]);
  const child = StackResourceSummaries?.[0];
  let original: unknown;
  try { original = JSON.parse(TemplateBody ?? ""); } catch { throw Error("FIRST_OPEN_MEDIA_STACK_READBACK"); }
  if (!same(original, template) || NextToken || StackResourceSummaries?.length !== 1 ||
      child?.LogicalResourceId !== logicalId || child?.PhysicalResourceId !== roleName ||
      child?.ResourceType !== "AWS::IAM::Role" || !["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(child.ResourceStatus ?? "")) {
    throw Error("FIRST_OPEN_MEDIA_STACK_READBACK");
  }
  abortSignal.throwIfAborted();
  const [{ Role }, policy, policies, attached] = await Promise.all([
    ports.iam.send(new GetRoleCommand({ RoleName: roleName }), { abortSignal }),
    ports.iam.send(new GetRolePolicyCommand({ RoleName: roleName, PolicyName: policyName }), { abortSignal }),
    ports.iam.send(new ListRolePoliciesCommand({ RoleName: roleName }), { abortSignal }),
    ports.iam.send(new ListAttachedRolePoliciesCommand({ RoleName: roleName }), { abortSignal }),
  ]);
  const outputs = Object.fromEntries((observed.Outputs ?? []).map(row => [row.OutputKey, row.OutputValue]));
  if (observed.Outputs?.length !== 2 || !same(outputs, { RoleArn: roleArn, RoleId: Role?.RoleId }) ||
      Role?.RoleName !== roleName || Role?.Arn !== roleArn || !/^AROA[A-Z0-9]{16,32}$/.test(Role.RoleId ?? "") ||
      Role.PermissionsBoundary?.PermissionsBoundaryArn !== boundaryArn ||
      Role.PermissionsBoundary.PermissionsBoundaryType !== "PermissionsBoundaryPolicy" || !same(projectedTags(Role.Tags), tags) ||
      policy.RoleName !== roleName || policy.PolicyName !== policyName || policies.IsTruncated || attached.IsTruncated ||
      !Array.isArray(policies.PolicyNames) || !Array.isArray(attached.AttachedPolicies)) throw Error("FIRST_OPEN_MEDIA_ROLE_SCOPE");
  const observation = { roleArn, roleId: Role.RoleId!, trustPolicy: iamPolicyDocument(Role.AssumeRolePolicyDocument),
    inlinePolicy: iamPolicyDocument(policy.PolicyDocument), attachedPolicyArns: attached.AttachedPolicies.map(row => row.PolicyArn ?? ""),
    inlinePolicyNames: policies.PolicyNames,
  };
  if (!same(observation.trustPolicy, sharedTenantMediaTaskTrustPolicy(environment)) || !same(observation.inlinePolicy, plan.policy) ||
      !same(observation.inlinePolicyNames, [policyName]) || observation.attachedPolicyArns.length) throw Error("FIRST_OPEN_MEDIA_ROLE_READBACK_SCOPE");
  const effectiveScopeReadbackSha256 = await sha256Hex(observation);
  return { roleArn, roleId: observation.roleId, policyDocumentSha256: await sha256Hex(observation.inlinePolicy),
    effectiveScopeReadbackSha256, stackId };
}
