import { createHash } from "node:crypto";
import {
  FIRST_OPEN_BASELINE_BUCKET, FIRST_OPEN_BASELINE_OBJECTS, validFirstOpenVersionId,
} from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { COST_CONTROL_SCOPE_V1 } from "../../lib/deployments/execution/sandbox-cost-controls-v1.ts";
import { awsSandboxTenantStackName } from "../../lib/deployments/cloudformation/tenant-stack.ts";
import {
  FIRST_OPEN_SHARED_RDS_INSTANCE_ID, isFirstOpenSharedRdsEndpoint, sharedRdsTenantNames,
} from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { isFirstOpenDirectIngress } from "../../lib/deployments/execution/first-open-tenant-network.ts";
import { checkedSharedTenantMediaInputs, firstOpenMediaBoundaryPolicy, isFirstOpenMediaBoundaryArn, sharedTenantMediaTaskPolicy, sharedTenantMediaTaskTrustPolicy,
  SHARED_TENANT_MEDIA_POLICY_NAME } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import {
  FIRST_OPEN_TASK_ACCOUNT as account, FIRST_OPEN_TASK_REGION as region, FIRST_OPEN_WEB_CHILD_ROLE as webRoleArn,
} from "../platform-hosting-v1/first-open-task-identity.ts";
import { firstOpenTenantStackName, isFirstOpenTenantHostname } from "../platform-hosting-v1/first-open-environment.ts";
import { firstOpenOrderTagNames } from "../platform-hosting-v1/first-open-order-session.ts";
import { FIRST_OPEN_EXECUTION_MANAGED_BY, FIRST_OPEN_MEDIA_MANAGED_BY, firstOpenTenantExecutionBoundaryPolicy } from "../platform-hosting-v1/first-open-tenant-media.ts";

const arn = service => `arn:aws:${service}:${region}:${account}:`;
const role = name => `arn:aws:iam::${account}:role/${name}`;
const regional = { "aws:RequestedRegion": region };
const cfRole = role("TechlongSandboxCloudFormationExecutionRole");
const webExecutionRole = role("TechlongSandboxPlatformWebExecutionRoleV1");
const tenantExecutionRole = role("TechlongSandboxTaskExecutionRole");
const secretPattern = new RegExp(`^${arn("secretsmanager")}secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$`);
const kmsPattern = new RegExp(`^${arn("kms")}key/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`);
const versionPattern = /^[A-Za-z0-9-]{32,64}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const statement = (Sid, Action, Resource, Condition) => ({
  Sid, Effect: "Allow", Action, Resource, ...(Condition ? { Condition } : {}),
});
const document = Statement => ({ Version: "2012-10-17", Statement });
const sharedTopology = "shared-alb-rds-v1";

export function assertWebCandidateSecretPin(pin) {
  if (typeof pin?.arn !== "string" || !secretPattern.test(pin.arn) ||
      typeof pin?.versionId !== "string" || !versionPattern.test(pin.versionId) ||
      (pin.kmsKeyArn !== undefined && (typeof pin.kmsKeyArn !== "string" || !kmsPattern.test(pin.kmsKeyArn)))) {
    throw Error("WEB_INSTALL_SECRET_VERSION_SCOPE");
  }
}

function secretReads(pins, prefix, context = { account, region, regional, portable: false }) {
  const { account, region, regional, portable } = context;
  const byArn = new Map();
  for (const pin of pins) {
    if (!portable) {
      assertWebCandidateSecretPin(pin);
    } else if (typeof pin?.arn !== "string" ||
      !pin.arn.startsWith(`arn:aws:secretsmanager:${region}:${account}:secret:`) ||
      !/^[A-Za-z0-9/_+=.@!-]+-[A-Za-z0-9]{6}$/.test(pin.arn.split(":").at(-1)) || !versionPattern.test(pin.versionId) ||
      (pin.kmsKeyArn !== undefined && (!pin.kmsKeyArn.startsWith(`arn:aws:kms:${region}:${account}:key/`) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(pin.kmsKeyArn.split("/").at(-1))))) {
      throw Error("WEB_INSTALL_SECRET_VERSION_SCOPE");
    }
    const existing = byArn.get(pin.arn);
    if (existing && (existing.kmsKeyArn !== pin.kmsKeyArn ||
      existing.versionId !== pin.versionId && !context.versionOverlap?.includes(pin.arn))) {
      throw Error("WEB_INSTALL_SECRET_VERSION_COLLISION");
    }
    byArn.set(pin.arn, { ...pin, versions: [...new Set([...(existing?.versions ?? []), pin.versionId])].sort() });
  }
  return [...byArn.values()].flatMap((pin, index) => [
    statement(`${prefix}Secret${index + 1}`, "secretsmanager:GetSecretValue", pin.arn,
      { StringEquals: { ...regional, "secretsmanager:VersionId": pin.versions.length === 1 ? pin.versionId : pin.versions } }),
    ...(pin.kmsKeyArn ? [statement(`${prefix}Key${index + 1}`, "kms:Decrypt", pin.kmsKeyArn,
      { StringEquals: { ...regional, "kms:ViaService": `secretsmanager.${region}.amazonaws.com`,
        "kms:EncryptionContext:SecretARN": pin.arn } })] : []),
  ]);
}

function imagePull(repository, secrets, context = { account, region, regional, portable: false }) {
  return document([
    statement("RegionalEcrToken", "ecr:GetAuthorizationToken", "*", { StringEquals: context.regional }),
    statement("PullFromReviewedRepository", ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"],
      repository, { StringEquals: context.regional }),
    ...secretReads(secrets, "Load", context),
  ]);
}

export function renderFoundationWebExecutionPolicy({ account, region, repository, secrets = [], versionOverlap }) {
  return imagePull(`arn:aws:ecr:${region}:${account}:repository/${repository}`, secrets,
    { account, region, regional: { 'aws:RequestedRegion': region }, portable: true, versionOverlap });
}

/** Candidate policy for the persistent environment. Per-order resources are
 * resolved by the self-assumed role's session tags after the control-store claim. */
export const PERMANENT_FIRST_OPEN_CFN_POLICY = 'TechlongPermanentTenantRoles';

function permanentWebManagedPolicies(roleArn, account, statements) {
  // IAM caps the combined inline size of a role. Attach narrowly scoped
  // customer-managed documents instead, each within its own size limit.
  const documents = [];
  let entries = [];
  for (const item of statements) {
    if (JSON.stringify(document([...entries, item])).length > 6144 && entries.length) {
      documents.push(document(entries));
      entries = [];
    }
    entries.push(item);
  }
  if (entries.length) documents.push(document(entries));
  if (documents.length > 10 || documents.some(value => JSON.stringify(value).length > 6144)) throw Error('WEB_INSTALL_POLICY_SIZE');
  return documents.map((policyDocument, index) => {
    const name = `${roleArn.split('/').at(-1)}-TenantOpening-${index + 1}`;
    return { arn: `arn:aws:iam::${account}:policy/techlong/tenant-opening/${name}`, policyDocument };
  });
}
export function renderPermanentFirstOpenIamCandidate({ environment, installation, webExecutionSecrets = [], roles } = {}) {
  const { account, region, environmentId, environmentKey, cellKey, mediaBucket, tenantMediaRolePrefix, tenantStackPrefix,
    webRoleArn, cloudFormationRoleArn, cleanupCallerArn, tenantExecutionRoleArn, platformStackId, cellStackId, ownershipTableArn, ingress } = environment;
  const boundaryArn = installation?.mediaRoleBoundaryArn;
  const rolePattern = new RegExp(`^arn:aws:iam::${account}:role/[A-Za-z0-9+=,.@_/-]+$`);
  const cleanupPrincipal = new RegExp(`^arn:aws:iam::${account}:(?:role|user)/[A-Za-z0-9+=,.@_/-]+$`);
  const platformCluster = new RegExp(`^arn:aws:ecs:${region}:${account}:cluster/[A-Za-z0-9_-]{1,255}$`);
  if (!isFirstOpenMediaBoundaryArn(boundaryArn, account) || !rolePattern.test(roles?.webExecution) || !cleanupPrincipal.test(cleanupCallerArn) ||
    roles.webExecution === tenantExecutionRoleArn || roles.webExecution === webRoleArn ||
    (environment.webClusterArn !== undefined && !platformCluster.test(environment.webClusterArn)) ||
    !/^[A-Za-z][A-Za-z0-9-]{0,103}-$/.test(tenantStackPrefix) || !/^[A-Za-z0-9+=,.@_-]{1,31}-$/.test(tenantMediaRolePrefix)) {
    throw Error("WEB_INSTALL_PERMANENT_IAM_SCOPE");
  }
  const arn = service => `arn:aws:${service}:${region}:${account}:`;
  const regional = { "aws:RequestedRegion": region };
  const scoped = (fields = {}, other = {}) => ({ StringEquals: { ...regional, ...fields }, ...other });
  const context = { account, region, regional, portable: true };
  const tag = name => "${aws:PrincipalTag/" + firstOpenOrderTagNames[name] + "}";
  const cfStack = name => arn("cloudformation") + `stack/${name}/*`;
  const iamRole = name => `arn:aws:iam::${account}:role/${name}`;
  const repositoryArn = uri => arn("ecr") + "repository/" + uri.split("/").slice(1).join("/");
  const tenantStack = cfStack(tag("workloadStack"));
  const mediaStack = cfStack(tag("mediaStack"));
  const mediaRole = iamRole(tag("mediaRole"));
  const secret = arn("secretsmanager") + `secret:${tag("secret")}-??????`;
  const payment = arn("secretsmanager") + `secret:techlong/${environmentKey}/tenant-payment/${tag("workspace")}-??????`;
  const paymentOwnership = { "aws:ResourceTag/EnvironmentId": environmentId, "aws:ResourceTag/PaymentMode": "live",
    "aws:ResourceTag/ManagedBy": "techlong-tenant-payment" };
  const instance = tag("instance"), deployment = tag("deployment"), marker = tag("marker");
  const tenantTags = { AppInstanceId: instance, DeploymentId: deployment, CellId: cellKey, ResourceGeneration: "1" };
  const resourceTags = Object.fromEntries(Object.entries(tenantTags).map(([key, value]) => [`aws:ResourceTag/${key}`, value]));
  const requestTags = Object.fromEntries(Object.entries(tenantTags).map(([key, value]) => [`aws:RequestTag/${key}`, value]));
  const runtimeTags = { ManagedBy: "techlong-deployment-worker", ResourceGeneration: "1", OwnershipMarker: marker,
    SecretSchema: "techlong-runtime-management-tls-v1" };
  const secretTagged = prefix => Object.fromEntries(Object.entries(runtimeTags).map(([key, value]) => [`aws:${prefix}/${key}`, value]));
  const orderTags = Object.values(firstOpenOrderTagNames);
  const checkedTags = ["FirstOpenEnvironmentId", "FirstOpenAppInstanceId", "FirstOpenWorkspaceId", "FirstOpenTenantStack", "FirstOpenMediaStack",
    "FirstOpenMediaRole", "FirstOpenInjectionStack", "FirstOpenInjectionRole", "FirstOpenRuntimeSecretName"];
  const exclusion = { Null: { "aws:PrincipalTag/FirstOpenAppInstanceId": "true",
    ...Object.fromEntries(orderTags.filter(key => !checkedTags.includes(key)).map(key => [`aws:RequestTag/${key}`, "false"])) },
    StringEquals: { "aws:RequestTag/FirstOpenEnvironmentId": environmentId },
    StringLike: { "sts:RoleSessionName": "exec_" + "?".repeat(32), "aws:RequestTag/FirstOpenAppInstanceId": "app_" + "?".repeat(24),
      "aws:RequestTag/FirstOpenWorkspaceId": "wsp_" + "?".repeat(24),
      "aws:RequestTag/FirstOpenTenantStack": tenantStackPrefix + "tenant-" + "?".repeat(16),
      "aws:RequestTag/FirstOpenMediaStack": tenantStackPrefix + "media-" + "?".repeat(16),
      "aws:RequestTag/FirstOpenMediaRole": tenantMediaRolePrefix + "?".repeat(24),
      "aws:RequestTag/FirstOpenInjectionStack": tenantStackPrefix + "exec-" + "?".repeat(16),
      "aws:RequestTag/FirstOpenInjectionRole": tenantMediaRolePrefix + "exec-" + "?".repeat(24),
      "aws:RequestTag/FirstOpenRuntimeSecretName": `techlong/${environmentKey}/tenant/${"?".repeat(38)}/runtime/g1` },
    "ForAllValues:StringEquals": { "aws:TagKeys": orderTags } };
  const fixedSecretPins = [environment.controlPublicKey, installation.control?.credentials, installation.bootstrapLogin, installation.bootstrapSeed,
    ...(installation.tenantPayment?.mode === "test" ? [installation.tenantPayment.pin] : [])];
  const baseline = Object.entries(FIRST_OPEN_BASELINE_OBJECTS).map(([kind, item]) => {
    const versionId = installation.baselineVersions?.[kind];
    if (!validFirstOpenVersionId(versionId)) throw Error("WEB_INSTALL_BASELINE_VERSION");
    return statement(kind === "archive" ? "ReadPinnedBaselineArchive" : "ReadPinnedBaselineManifest", "s3:GetObjectVersion",
      `arn:aws:s3:::${environment.baselineBucket}/${item.key}`, scoped({ "s3:VersionId": versionId, "s3:ResourceAccount": account }));
  });
  const web = [
    statement("AssumeOnlyScopedOrderSession", ["sts:AssumeRole", "sts:TagSession"], webRoleArn, exclusion),
    ...(environment.webClusterArn ? [statement("ProtectPlatformWebTasks", ["ecs:GetTaskProtection", "ecs:UpdateTaskProtection"],
      environment.webClusterArn.replace(":cluster/", ":task/") + "/*",
      { StringEquals: regional, ArnEquals: { "ecs:cluster": environment.webClusterArn },
        Null: { "aws:PrincipalTag/FirstOpenAppInstanceId": "true" } })] : []),
    statement("CreateOnlyOrderStackPaths", "cloudformation:CreateStack", [tenantStack, mediaStack],
      scoped({ ...requestTags, "cloudformation:RoleArn": cloudFormationRoleArn })),
    statement("PassExactTenantCloudFormationRole", "iam:PassRole", cloudFormationRoleArn, { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" } }),
    statement("DescribeOrderAndOwnerStacks", "cloudformation:DescribeStacks", [tenantStack, mediaStack, platformStackId, cellStackId], scoped()),
    statement("ReadOrderStackContents", ["cloudformation:GetTemplate", "cloudformation:ListStackResources", "cloudformation:ListChangeSets"],
      [tenantStack, mediaStack], scoped(resourceTags)),
    statement("ReadOrderTlsOperation", "cloudformation:DescribeStackEvents", tenantStack, scoped(resourceTags)),
    statement("ReadCellOriginal", "cloudformation:GetTemplate", cellStackId, scoped()),
    statement("ReadExactOrderMediaRole", ["iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies"], mediaRole),
    statement("VerifyExactMediaBoundary", ["iam:GetPolicy", "iam:GetPolicyVersion"], boundaryArn),
    statement("VerifyExactCleanupPrincipal", "iam:SimulatePrincipalPolicy", cleanupCallerArn,
      { StringEquals: { "aws:PrincipalTag/FirstOpenEnvironmentId": environmentId }, Null: { "aws:PrincipalTag/FirstOpenAppInstanceId": "false" } }),
    statement("ClaimOnlyOrderOwnership", ["dynamodb:GetItem", "dynamodb:PutItem"], ownershipTableArn, scoped({}, {
      "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": [`tenant:${tag("stableHash")}`] }, Null: { "dynamodb:LeadingKeys": "false" },
    })),
    ...baseline, ...secretReads(fixedSecretPins, "ReadEnvironment", context),
    statement("DescribeOnlyOrderRuntimeSecret", "secretsmanager:DescribeSecret", secret, scoped()),
    statement("ReadOnlyOrderRuntimeSecret", "secretsmanager:GetSecretValue", secret, scoped(secretTagged("ResourceTag"))),
    statement("CreateOnlyOrderRuntimeSecret", ["secretsmanager:CreateSecret", "secretsmanager:TagResource"], secret,
      scoped({ ...secretTagged("RequestTag"), "secretsmanager:Name": tag("secret") })),
    statement("DescribePinnedControlPublicKey", "secretsmanager:DescribeSecret", environment.controlPublicKey.arn, scoped()),
    ...(installation.tenantPayment?.mode === "tenant-authorized" ? [
      statement("ReadWorkspacePaymentAuthorizationMetadata", "secretsmanager:DescribeSecret",
        arn("secretsmanager") + `secret:techlong/${environmentKey}/tenant-payment/wsp_${"?".repeat(24)}-??????`, scoped(paymentOwnership)),
      statement("ReadAuthorizedWorkspacePayment", "secretsmanager:GetSecretValue", payment,
        scoped({ ...paymentOwnership, "aws:ResourceTag/WorkspaceId": tag("workspace"),
          "secretsmanager:VersionId": "${aws:ResourceTag/AuthorizedVersionId}", "secretsmanager:VersionStage": "AWSCURRENT" })),
    ] : []),
    statement("ReadTenantImageManifest", "ecr:BatchGetImage", repositoryArn(environment.tenantRepository), scoped()),
    statement("ReadOnlyOrderService", "ecs:DescribeServices", arn("ecs") + `service/${cellKey}/${tag("service")}`,
      scoped({ "aws:ResourceTag/AppInstanceId": instance }, { ArnEquals: { "ecs:cluster": ingress.clusterArn } })),
    statement("ListTasksInCell", "ecs:ListTasks", "*", scoped({}, { ArnEquals: { "ecs:cluster": ingress.clusterArn } })),
    statement("ReadTaggedTasksInCell", "ecs:DescribeTasks", arn("ecs") + `task/${cellKey}/*`,
      scoped({ "aws:ResourceTag/AppInstanceId": instance }, { ArnEquals: { "ecs:cluster": ingress.clusterArn } })),
    statement("RegionalRuntimeMetadata", ["ec2:DescribeNetworkInterfaces", "ec2:DescribeSecurityGroups", "ecs:DescribeTaskDefinition",
      "elasticloadbalancing:DescribeListeners", "elasticloadbalancing:DescribeLoadBalancers", "elasticloadbalancing:DescribeTargetGroups",
      "elasticloadbalancing:DescribeTargetHealth", "elasticloadbalancing:DescribeRules"], "*", scoped()),
    statement("ReadSharedRds", "rds:DescribeDBInstances", arn("rds") + "db:" + environment.rds.identifier, scoped()),
    statement("ReadEnvironmentDns", "route53:ListResourceRecordSets", `arn:aws:route53:::hostedzone/${environment.hostedZoneId}`),
    statement("ListOrderMediaPrefix", "s3:ListBucket", `arn:aws:s3:::${mediaBucket}`,
      scoped({ "s3:ResourceAccount": account, "s3:prefix": `tenants/${instance}/` })),
  ];
  const roleNamespace = iamRole(tenantMediaRolePrefix + "?".repeat(24));
  const tags = { "aws:RequestTag/ManagedBy": FIRST_OPEN_MEDIA_MANAGED_BY, "aws:RequestTag/FirstOpenEnvironmentId": environmentId,
    "aws:RequestTag/EnvironmentKey": environmentKey, "aws:RequestTag/CellId": cellKey };
  const mediaOwnership = { StringEquals: { "aws:ResourceTag/ManagedBy": FIRST_OPEN_MEDIA_MANAGED_BY,
    "aws:ResourceTag/FirstOpenEnvironmentId": environmentId, "aws:ResourceTag/CellId": cellKey } };
  const executionBoundary = installation.tenantExecutionRoleBoundaryArn;
  if (executionBoundary && executionBoundary === boundaryArn) throw Error("WEB_INSTALL_EXECUTION_BOUNDARY_SCOPE");
  const execution = executionBoundary && renderFirstOpenTenantExecutionIamSupplement(environment, executionBoundary);
  const webGrants = [...web, ...(execution?.webTask.policySupplement.Statement ?? [])];
  const trustDocument = document([
    { Sid: "EcsTasks", Effect: "Allow", Principal: { Service: "ecs-tasks.amazonaws.com" }, Action: "sts:AssumeRole",
      Condition: { StringEquals: { "aws:SourceAccount": account }, ArnLike: { "aws:SourceArn": arn("ecs") + "*" } } },
    { Sid: "ScopeClaimedOrder", Effect: "Allow", Principal: { AWS: webRoleArn }, Action: ["sts:AssumeRole", "sts:TagSession"], Condition: exclusion },
  ]);
  if (JSON.stringify(trustDocument).length > 2048) throw Error('WEB_INSTALL_TRUST_POLICY_SIZE');
  return { installationAuthorized: false,
    webExecution: { roleArn: roles.webExecution, policyDocument: imagePull(repositoryArn(environment.platformRepository), webExecutionSecrets, context) },
    sharedWebTask: { roleArn: webRoleArn, policyDocument: document(webGrants), trustDocument,
      managedPolicies: permanentWebManagedPolicies(webRoleArn, account, webGrants) },
    tenantCloudFormation: { roleArn: cloudFormationRoleArn, policyName: PERMANENT_FIRST_OPEN_CFN_POLICY, policySupplement: document([
      statement("CreateBoundMediaRole", "iam:CreateRole", roleNamespace, { StringEquals: { ...tags, "iam:PermissionsBoundary": boundaryArn } }),
      statement("TagOnlyOwnMediaRole", "iam:TagRole", roleNamespace, { StringEquals: tags }),
      statement("ManageOnlyOwnMediaRole", ["iam:PutRolePolicy", "iam:DeleteRolePolicy", "iam:DeleteRole", "iam:GetRole", "iam:GetRolePolicy",
        "iam:ListRolePolicies", "iam:ListAttachedRolePolicies"], roleNamespace, mediaOwnership),
      statement("PassBoundMediaRoleToEcs", "iam:PassRole", roleNamespace,
        { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } }),
      ...(execution?.cloudFormation.policySupplement.Statement ?? []),
    ]) },
    mediaBoundary: { arn: boundaryArn, policyDocument: firstOpenMediaBoundaryPolicy(environment) },
    // Tenant execution needs a separately bound role per tenant to inject the
    // newly generated version. Never allow the shared execution role to read it.
    tenantExecution: { roleArn: tenantExecutionRoleArn,
      policyDocument: imagePull(repositoryArn(environment.tenantRepository), [environment.controlPublicKey], context),
      requiresTenantScopedRuntimeInjection: !execution },
    ...(execution && { tenantExecutionBoundary: execution.boundary }),
  };
}

/** Additive candidate for an exact post-Secret execution role. The Web task
 * grants remain tied to the order-session tags. No IAM administration is
 * transferred to the Web task or the shared pull role. */
export function renderFirstOpenTenantExecutionIamSupplement(environment, boundaryArn) {
  const { account, region, environmentId, environmentKey, cellKey, tenantMediaRolePrefix, tenantStackPrefix,
    webRoleArn, cloudFormationRoleArn } = environment;
  if (!isFirstOpenMediaBoundaryArn(boundaryArn, account) || !/^[A-Za-z][A-Za-z0-9-]{0,103}-$/.test(tenantStackPrefix) ||
      !/^[A-Za-z0-9+=,.@_-]{1,31}-$/.test(tenantMediaRolePrefix)) throw Error("WEB_INSTALL_EXECUTION_BOUNDARY_SCOPE");
  const tag = field => "${aws:PrincipalTag/" + firstOpenOrderTagNames[field] + "}";
  const stack = `arn:aws:cloudformation:${region}:${account}:stack/${tag("injectionStack")}/*`;
  const roleArn = `arn:aws:iam::${account}:role/${tag("injectionRole")}`;
  const roleNamespace = `arn:aws:iam::${account}:role/${tenantMediaRolePrefix}exec-${"?".repeat(24)}`;
  const tagged = { ManagedBy: FIRST_OPEN_EXECUTION_MANAGED_BY, FirstOpenEnvironmentId: environmentId, EnvironmentKey: environmentKey,
    CellId: cellKey };
  const convert = (tags, kind) => Object.fromEntries(Object.entries(tags).map(([key, value]) => [`aws:${kind}Tag/${key}`, value]));
  const regional = { "aws:RequestedRegion": region };
  const own = { ...tagged, AppInstanceId: tag("instance"), DeploymentId: tag("deployment"), ResourceGeneration: "1" };
  return { installationAuthorized: false,
    webTask: { roleArn: webRoleArn, policySupplement: document([
      statement("CreateOnlyOrderInjectionStack", "cloudformation:CreateStack", stack,
        { StringEquals: { ...regional, ...convert(own, "Request"), "cloudformation:RoleArn": cloudFormationRoleArn } }),
      statement("DescribeOrderInjectionStack", "cloudformation:DescribeStacks", stack, { StringEquals: regional }),
      statement("ReadOrderInjectionStackContents", ["cloudformation:GetTemplate", "cloudformation:ListStackResources"], stack,
        { StringEquals: { ...regional, ...convert(own, "Resource") } }),
      statement("ReadExactOrderInjectionRole", ["iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies"], roleArn),
      statement("VerifyExactInjectionBoundary", ["iam:GetPolicy", "iam:GetPolicyVersion"], boundaryArn),
    ]) },
    cloudFormation: { roleArn: cloudFormationRoleArn, policySupplement: document([
      statement("CreateBoundInjectionRole", "iam:CreateRole", roleNamespace,
        { StringEquals: { ...convert(tagged, "Request"), "iam:PermissionsBoundary": boundaryArn } }),
      statement("TagOnlyOwnInjectionRole", "iam:TagRole", roleNamespace, { StringEquals: convert(tagged, "Request") }),
      statement("ManageOnlyOwnInjectionRole", ["iam:PutRolePolicy", "iam:DeleteRolePolicy", "iam:DeleteRole", "iam:GetRole", "iam:GetRolePolicy",
        "iam:ListRolePolicies", "iam:ListAttachedRolePolicies"], roleNamespace, { StringEquals: convert(tagged, "Resource") }),
      statement("PassBoundInjectionRoleToEcs", "iam:PassRole", roleNamespace,
        { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } }),
    ]) },
    boundary: { arn: boundaryArn, policyDocument: firstOpenTenantExecutionBoundaryPolicy(environment) },
  };
}

function approvedScope(pin, window, shared) {
  const { selection, management, inspector, scope } = pin ?? {};
  const target = management?.fence?.resourceFence?.identity;
  const instanceId = selection?.instanceId;
  const tenantStackName = typeof instanceId === "string" && awsSandboxTenantStackName(instanceId);
  const { cellStackId, platformStackId, hostedZoneId, persistence } = inspector?.sampling ?? {};
  const clusterArn = inspector?.ingress?.clusterArn;
  const direct = isFirstOpenDirectIngress(inspector?.ingress);
  const deploymentId = scope?.deploymentId;
  const clusterPrefix = arn("ecs") + "cluster/";
  const clusterName = typeof clusterArn === "string" && clusterArn.startsWith(clusterPrefix) && clusterArn.slice(clusterPrefix.length);
  const databaseIdentifier = shared ? FIRST_OPEN_SHARED_RDS_INSTANCE_ID : "techlong-sandbox-tenant-pg16";
  if (!/^app_[a-z0-9]{1,64}$/.test(instanceId) || !/^dep_[a-z0-9]{1,64}$/.test(deploymentId) ||
      scope.appInstanceId !== instanceId || target?.appInstanceId !== instanceId || target.cellKey !== "cell-sandbox-1" ||
      !hashPattern.test(target.stableIdentityHash) || !/^[A-Za-z0-9_-]{1,128}$/.test(clusterName || "") ||
      inspector.stackName !== tenantStackName || pin.ownershipTableArn !== COST_CONTROL_SCOPE_V1.tableArn ||
      !/^[A-Z0-9]{4,32}$/.test(hostedZoneId) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(persistence?.bucket) ||
      inspector?.tenant?.dbInstanceIdentifier !== databaseIdentifier ||
      ![window?.notBefore, window?.writeBefore].every(Number.isSafeInteger) ||
      window.notBefore >= window.writeBefore || window.writeBefore - window.notBefore > 3_600_000 ||
      pin.settings?.writeBefore !== window.writeBefore) throw Error("WEB_INSTALL_IAM_SCOPE");
  if (shared) {
    const names = sharedRdsTenantNames(target.stableIdentityHash);
    const db = management.target;
    const inspected = inspector.tenant;
    if (pin.version !== "techlong/ecs-first-open-resources/v3" || (!direct && inspector.ingress?.topology !== "shared-public-v1") || clusterName !== "cell-sandbox-1" ||
        db?.dbInstanceIdentifier !== databaseIdentifier || !isFirstOpenSharedRdsEndpoint(db?.host) ||
        inspected.host !== db.host || db.database !== names.database || inspected.database !== db.database ||
        inspector.route53Endpoint !== "https://route53.amazonaws.com") throw Error("WEB_INSTALL_IAM_SHARED_TOPOLOGY");
  } else if (pin.version === "techlong/ecs-first-open-resources/v3" || direct || inspector.ingress?.topology === "shared-public-v1") {
    throw Error("WEB_INSTALL_IAM_SHARED_TOPOLOGY");
  }
  const checkedStack = (side, id) => typeof id === "string" && id.startsWith(arn("cloudformation") + "stack/techlong-sandbox-" + side + "/") &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id.split("/").at(-1));
  if (!checkedStack("cell-sandbox-1", cellStackId) || !checkedStack("platform-hosting-v1", platformStackId)) {
    throw Error("WEB_INSTALL_IAM_STACK_SCOPE");
  }
  const media = checkedSharedTenantMediaInputs(persistence, instanceId);
  const mediaPolicy = media ? sharedTenantMediaTaskPolicy(instanceId) : undefined;
  if (media && (!shared || createHash("sha256").update(canonicalJson(mediaPolicy)).digest("hex") !== media.access.policyDocumentSha256)) {
    throw Error("FIRST_OPEN_MEDIA_POLICY_SCOPE");
  }
  return { tenantStack: arn("cloudformation") + `stack/${tenantStackName}/*`, cellStackId, platformStackId,
    clusterArn, clusterName, hostedZoneId, bucket: persistence.bucket, deploymentId, instanceId, target, databaseIdentifier, media, mediaPolicy, direct };
}

/** Desired permissions, never an attachment or an assertion of effective AWS permissions. */
function portableApprovedScope(environment, pin, window) {
  const { selection, scope, management, inspector } = pin ?? {};
  const { account, region, ingress, cellKey, hostedZoneId, platformStackId, cellStackId, rds } = environment;
  const instanceId = selection?.instanceId;
  const deploymentId = scope?.deploymentId;
  const target = management?.fence?.resourceFence?.identity;
  const database = management?.target;
  if (pin?.version !== "techlong/ecs-first-open-resources/v3" || !window ||
    !Number.isSafeInteger(window.notBefore) || !Number.isSafeInteger(window.writeBefore) || window.notBefore >= window.writeBefore ||
    pin.settings?.writeBefore !== window.writeBefore || pin.ownershipTableArn !== environment.ownershipTableArn ||
    !/^app_[a-f0-9]{24}$/.test(instanceId) || !/^[A-Za-z0-9_-]{3,128}$/.test(deploymentId) ||
    scope.appInstanceId !== instanceId || scope.environmentId !== environment.environmentId || scope.artifactRef !== environment.tenantImage ||
    !isFirstOpenTenantHostname(selection.hostname, environment.tenantDomain) ||
    canonicalJson(ingress) !== canonicalJson(inspector?.ingress) || !isFirstOpenDirectIngress(ingress) ||
    inspector.sampling?.cellStackId !== cellStackId || inspector.sampling?.platformStackId !== platformStackId ||
    inspector.sampling?.hostedZoneId !== hostedZoneId || inspector.sampling?.persistence?.bucket !== environment.mediaBucket ||
    database?.host !== rds.host || database.dbInstanceIdentifier !== rds.identifier || !hashPattern.test(target?.stableIdentityHash) ||
    target.appInstanceId !== instanceId || target.workspaceId !== selection.workspaceId || target.environmentId !== environment.environmentId ||
    target.cellKey !== cellKey || management.fence.resourceFence.generation !== 1 ||
    database.database !== sharedRdsTenantNames(target.stableIdentityHash).database || database.database !== target.databaseName ||
    target.roleName !== sharedRdsTenantNames(target.stableIdentityHash).applicationRole ||
    database.username !== sharedRdsTenantNames(target.stableIdentityHash).managementRole || database.owner !== database.username ||
    pin?.controlPublicKey?.arn !== environment.controlPublicKey.arn || pin?.controlPublicKey?.versionId !== environment.controlPublicKey.versionId ||
    !pin.applicationSecret?.arn?.startsWith(`arn:aws:secretsmanager:${region}:${account}:secret:techlong/${environment.environmentKey}/tenant/`)) {
    throw Error("WEB_INSTALL_IAM_PORTABLE_SCOPE");
  }
  const owner = { appInstanceId: instanceId, workspaceId: selection.workspaceId, productId: target.productId,
    environmentId: environment.environmentId, cellKey };
  const expectedHash = createHash("sha256").update(canonicalJson(owner)).digest("hex");
  const token = `${instanceId.replaceAll("_", "")}_${expectedHash.slice(0, 10)}`;
  const secretPrefix = `arn:aws:secretsmanager:${region}:${account}:secret:techlong/${environment.environmentKey}/tenant/${token}/runtime/g1-`;
  if (target.stableIdentityHash !== expectedHash || !pin.applicationSecret.arn.startsWith(secretPrefix) ||
    !/^[A-Za-z0-9]{6}$/.test(pin.applicationSecret.arn.slice(secretPrefix.length))) throw Error("WEB_INSTALL_IAM_TENANT_SECRET_SCOPE");
  const media = checkedSharedTenantMediaInputs(inspector.sampling.persistence, instanceId, environment);
  const mediaPolicy = sharedTenantMediaTaskPolicy(instanceId, environment);
  if (!media || createHash("sha256").update(canonicalJson(mediaPolicy)).digest("hex") !== media.access.policyDocumentSha256) {
    throw Error("FIRST_OPEN_MEDIA_POLICY_SCOPE");
  }
  const stackName = firstOpenTenantStackName(environment, instanceId);
  const tenantStack = `arn:aws:cloudformation:${region}:${account}:stack/${stackName}/*`;
  return { tenantStack, cellStackId, platformStackId, clusterArn: ingress.clusterArn, clusterName: cellKey, hostedZoneId,
    bucket: media.bucket, deploymentId, instanceId, target, databaseIdentifier: rds.identifier, media, mediaPolicy, direct: true };
}

export function renderFirstOpenWebIamCandidate({ resourceBinding: pin, webExecutionSecrets, window, topology,
  environment, roles } = {}) {
  if (topology !== undefined && topology !== sharedTopology) throw Error("WEB_INSTALL_IAM_TOPOLOGY");
  const actionAccount = environment?.account ?? account, actionRegion = environment?.region ?? region;
  const arn = service => `arn:aws:${service}:${actionRegion}:${actionAccount}:`;
  const repositoryArn = uri => arn("ecr") + "repository/" + uri.split("/").slice(1).join("/");
  const regional = { "aws:RequestedRegion": actionRegion };
  const secretContext = { account: actionAccount, region: actionRegion, regional, portable: Boolean(environment) };
  const rolePattern = new RegExp(`^arn:aws:iam::${actionAccount}:role/[A-Za-z0-9+=,.@_/-]+$`);
  if (environment && (!rolePattern.test(roles?.webExecution) || roles?.tenantExecution !== environment.tenantExecutionRoleArn ||
    roles.webExecution === roles.tenantExecution || roles.webExecution === environment.webRoleArn ||
    roles.tenantExecution === environment.cloudFormationRoleArn)) throw Error("WEB_INSTALL_IAM_EXECUTION_ROLES");
  const webExecution = { roleArn: environment ? roles.webExecution : webExecutionRole,
    policyDocument: imagePull(environment ? repositoryArn(environment.platformRepository) : arn("ecr") + "repository/techlong-sandbox-platform-web",
      webExecutionSecrets ?? [], secretContext) };
  if (!pin && !window) return { installationAuthorized: false, webExecution, sharedWebTask: null, tenantExecution: null };
  const scope = environment ? portableApprovedScope(environment, pin, window) : approvedScope(pin, window, topology === sharedTopology);
  const { tenantStack, cellStackId, platformStackId, clusterArn, clusterName, hostedZoneId, bucket, deploymentId, instanceId, target,
    databaseIdentifier, media, mediaPolicy, direct } = scope;
  const fenced = (string = {}, extra = {}) => ({ StringEquals: { ...regional, ...string }, ...extra });
  const resourceTags = { "aws:ResourceTag/AppInstanceId": instanceId, "aws:ResourceTag/DeploymentId": deploymentId,
    "aws:ResourceTag/ResourceGeneration": "1" };
  const enqueueTags = { "aws:RequestTag/AppInstanceId": instanceId, "aws:RequestTag/DeploymentId": deploymentId,
    "aws:RequestTag/CellId": environment?.cellKey ?? "cell-sandbox-1", "aws:RequestTag/ResourceGeneration": "1" };
  const tenantService = tenantStack.split("/")[1].slice((environment?.tenantStackPrefix ?? "techlong-sandbox-").length) + "-ecs-service";
  const repository = environment ? repositoryArn(environment.tenantRepository) : arn("ecr") + "repository/techlong-sandbox-speedfeast";
  const cloudFormationRole = environment?.cloudFormationRoleArn ?? cfRole;
  if (typeof pin.scope?.artifactRef !== "string" ||
      (environment ? pin.scope.artifactRef !== environment.tenantImage :
        !new RegExp(`^${account}\\.dkr\\.ecr\\.${region}\\.amazonaws\\.com/techlong-sandbox-speedfeast@sha256:[a-f0-9]{64}$`).test(pin.scope.artifactRef))) {
    throw Error("WEB_INSTALL_TENANT_IMAGE_SCOPE");
  }
  const tenantSecrets = [pin.applicationSecret, pin.controlPublicKey];
  // Management checks the pinned application URL and derives first-owner
  // material from this exact version. Fargate also retrieves it for the tenant.
  const processCredentials = pin.databaseCredentialMode === "process-lease/v1";
  if (processCredentials && (!environment || pin.management.managementSecret !== undefined || pin.inspector.readSecret !== undefined)) {
    throw Error("WEB_INSTALL_PROCESS_LEASE_SCOPE");
  }
  const taskSecrets = [
    ...(processCredentials ? [] : [pin.management.managementSecret, pin.inspector.readSecret]),
    pin.control?.credentials, pin.controlPublicKey, pin.applicationSecret,
  ];
  if (new Set(taskSecrets.map(secret => secret.arn)).size !== taskSecrets.length) throw Error("WEB_INSTALL_SECRET_ROLE_SEPARATION");
  const baseline = Object.entries(FIRST_OPEN_BASELINE_OBJECTS).map(([kind, item]) => {
    const version = pin.management.baselineVersions?.[kind];
    if (!validFirstOpenVersionId(version)) throw Error("WEB_INSTALL_BASELINE_VERSION");
    return statement(kind === "archive" ? "ReadPinnedBaselineArchive" : "ReadPinnedBaselineManifest", "s3:GetObjectVersion",
      `arn:aws:s3:::${environment?.baselineBucket ?? FIRST_OPEN_BASELINE_BUCKET}/${item.key}`,
      fenced({ "s3:VersionId": version, "s3:ResourceAccount": actionAccount }));
  });
  const outsideWindow = (Sid, operator, time) => ({
    Sid, Effect: "Deny", Action: "*", Resource: "*", Condition: { [operator]: { "aws:CurrentTime": new Date(time).toISOString() } },
  });
  const runtime = [
    outsideWindow("CloseBeforeApprovedWindow", "DateLessThan", window.notBefore),
    outsideWindow("CloseAfterApprovedWindow", "DateGreaterThanEquals", window.writeBefore),
    statement("CreateReviewedTenantStack", "cloudformation:CreateStack", tenantStack,
      fenced({ ...enqueueTags, "cloudformation:RoleArn": cloudFormationRole })),
    statement("PassOnlyTenantCloudFormationRole", "iam:PassRole", cloudFormationRole,
      { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" } }),
    // DescribeStacks must also work when the exact named stack does not exist yet.
    statement("ReadBeforeTenantCreate", "cloudformation:DescribeStacks", tenantStack, fenced()),
    statement("ReadTaggedTenantEvidence", ["cloudformation:GetTemplate", "cloudformation:ListStackResources", "cloudformation:ListChangeSets"],
      tenantStack, fenced(resourceTags)),
    statement("ReadExactOwnerStacks", "cloudformation:DescribeStacks", [platformStackId, cellStackId], fenced()),
    statement("ReadCellOriginal", "cloudformation:GetTemplate", cellStackId, fenced()),
    statement("ReadOrClaimExactEpoch", ["dynamodb:GetItem", "dynamodb:PutItem"], environment?.ownershipTableArn ?? COST_CONTROL_SCOPE_V1.tableArn,
      fenced({}, { "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": [`tenant:${target.stableIdentityHash}`] },
        Null: { "dynamodb:LeadingKeys": "false" } })),
    ...baseline,
    ...secretReads(taskSecrets, "ReadPinned", secretContext),
    statement("DescribeTenantAndPublicKeySecrets", "secretsmanager:DescribeSecret", tenantSecrets.map(x => x.arn), fenced()),
    statement("ReadTenantImageManifest", "ecr:BatchGetImage", repository, fenced()),
    statement("ReadFixedTenantService", "ecs:DescribeServices", arn("ecs") + `service/${clusterName}/${tenantService}`,
      fenced({ "aws:ResourceTag/AppInstanceId": instanceId }, { ArnEquals: { "ecs:cluster": clusterArn } })),
    statement("ListTasksInReviewedCell", "ecs:ListTasks", "*", fenced({}, { ArnEquals: { "ecs:cluster": clusterArn } })),
    statement("ReadTaggedTasksInReviewedCell", "ecs:DescribeTasks", arn("ecs") + `task/${clusterName}/*`,
      fenced({ "aws:ResourceTag/AppInstanceId": instanceId }, { ArnEquals: { "ecs:cluster": clusterArn } })),
    ...(direct ? [statement("ReadRegionalTenantNetwork", ["ec2:DescribeNetworkInterfaces", "ec2:DescribeSecurityGroups"], "*", fenced())] : []),
    statement("RegionalMetadataWithoutResourceFilter", ["ecs:DescribeTaskDefinition", "elasticloadbalancing:DescribeListeners",
      "elasticloadbalancing:DescribeLoadBalancers", "elasticloadbalancing:DescribeTargetGroups", "elasticloadbalancing:DescribeTargetHealth",
      "elasticloadbalancing:DescribeRules"], "*", fenced()),
    statement("ReadFixedTenantDatabase", "rds:DescribeDBInstances", arn("rds") + "db:" + databaseIdentifier, fenced()),
    statement("ReadFixedDnsZone", "route53:ListResourceRecordSets", `arn:aws:route53:::hostedzone/${hostedZoneId}`),
    media ? statement("ListReviewedMediaPrefix", "s3:ListBucket", `arn:aws:s3:::${bucket}`,
      fenced({ "s3:ResourceAccount": actionAccount, "s3:prefix": media.keyPrefix })) :
      statement("HeadFixedMediaBucket", "s3:ListBucket", `arn:aws:s3:::${bucket}`, fenced({ "s3:ResourceAccount": actionAccount })),
  ];
  if (JSON.stringify(document(runtime)).length > 10_240) throw Error("WEB_INSTALL_INLINE_POLICY_SIZE");
  return {
    installationAuthorized: false, webExecution,
    ...(media && { tenantApplication: { roleArn: media.access.roleArn, policyName: SHARED_TENANT_MEDIA_POLICY_NAME,
      policyDocument: mediaPolicy, trustDocument: sharedTenantMediaTaskTrustPolicy(environment) },
      tenantCloudFormation: { roleArn: cloudFormationRole, policySupplement: document([
        statement("PassOnlyReviewedTenantMediaRole", "iam:PassRole", media.access.roleArn,
          { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } }),
      ]) } }),
    sharedWebTask: {
      roleArn: environment?.webRoleArn ?? webRoleArn, policyDocument: document(runtime),
      trustDocument: document([{
        Sid: "EcsTasks", Effect: "Allow", Principal: { Service: "ecs-tasks.amazonaws.com" }, Action: "sts:AssumeRole",
        Condition: { StringEquals: { "aws:SourceAccount": actionAccount }, ArnLike: { "aws:SourceArn": arn("ecs") + "*" } },
      }]),
    },
    tenantExecution: { roleArn: environment ? roles.tenantExecution : tenantExecutionRole,
      policyDocument: imagePull(repository, tenantSecrets, secretContext) },
  };
}
