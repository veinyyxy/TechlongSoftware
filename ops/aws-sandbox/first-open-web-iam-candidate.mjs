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
import { checkedSharedTenantMediaInputs, sharedTenantMediaTaskPolicy, sharedTenantMediaTaskTrustPolicy,
  SHARED_TENANT_MEDIA_POLICY_NAME } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import {
  FIRST_OPEN_TASK_ACCOUNT as account, FIRST_OPEN_TASK_REGION as region, FIRST_OPEN_WEB_CHILD_ROLE as webRoleArn,
} from "../platform-hosting-v1/first-open-task-identity.ts";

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

function secretReads(pins, prefix, condition = {}) {
  const byArn = new Map();
  for (const pin of pins) {
    assertWebCandidateSecretPin(pin);
    const existing = byArn.get(pin.arn);
    if (existing && (existing.versionId !== pin.versionId || existing.kmsKeyArn !== pin.kmsKeyArn)) {
      throw Error("WEB_INSTALL_SECRET_VERSION_COLLISION");
    }
    byArn.set(pin.arn, pin);
  }
  return [...byArn.values()].flatMap((pin, index) => [
    statement(`${prefix}Secret${index + 1}`, "secretsmanager:GetSecretValue", pin.arn,
      { ...condition, StringEquals: { ...regional, "secretsmanager:VersionId": pin.versionId } }),
    ...(pin.kmsKeyArn ? [statement(`${prefix}Key${index + 1}`, "kms:Decrypt", pin.kmsKeyArn,
      { ...condition, StringEquals: { ...regional, "kms:ViaService": `secretsmanager.${region}.amazonaws.com`,
        "kms:EncryptionContext:SecretARN": pin.arn } })] : []),
  ]);
}

function imagePull(repository, secrets) {
  return document([
    statement("RegionalEcrToken", "ecr:GetAuthorizationToken", "*", { StringEquals: regional }),
    statement("PullFromReviewedRepository", ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"],
      repository, { StringEquals: regional }),
    ...secretReads(secrets, "Load"),
  ]);
}

function approvedScope(pin, window, shared) {
  const { selection, management, inspector, scope } = pin ?? {};
  const target = management?.fence?.resourceFence?.identity;
  const instanceId = selection?.instanceId;
  const tenantStackName = typeof instanceId === "string" && awsSandboxTenantStackName(instanceId);
  const { cellStackId, platformStackId, hostedZoneId, persistence } = inspector?.sampling ?? {};
  const clusterArn = inspector?.ingress?.clusterArn;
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
    if (pin.version !== "techlong/ecs-first-open-resources/v3" || inspector.ingress?.topology !== "shared-public-v1" || clusterName !== "cell-sandbox-1" ||
        db?.dbInstanceIdentifier !== databaseIdentifier || !isFirstOpenSharedRdsEndpoint(db?.host) ||
        inspected.host !== db.host || db.database !== names.database || inspected.database !== db.database ||
        inspector.route53Endpoint !== "https://route53.amazonaws.com") throw Error("WEB_INSTALL_IAM_SHARED_TOPOLOGY");
  } else if (pin.version === "techlong/ecs-first-open-resources/v3" || inspector.ingress?.topology === "shared-public-v1") {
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
    clusterArn, clusterName, hostedZoneId, bucket: persistence.bucket, deploymentId, instanceId, target, databaseIdentifier, media, mediaPolicy };
}

/** Desired permissions, never an attachment or an assertion of effective AWS permissions. */
export function renderFirstOpenWebIamCandidate({ resourceBinding: pin, webExecutionSecrets, window, topology } = {}) {
  if (topology !== undefined && topology !== sharedTopology) throw Error("WEB_INSTALL_IAM_TOPOLOGY");
  const webExecution = { roleArn: webExecutionRole, policyDocument: imagePull(arn("ecr") + "repository/techlong-sandbox-platform-web",
    webExecutionSecrets ?? []) };
  if (!pin && !window) return { installationAuthorized: false, webExecution, sharedWebTask: null, tenantExecution: null };
  const scope = approvedScope(pin, window, topology === sharedTopology);
  const { tenantStack, cellStackId, platformStackId, clusterArn, clusterName, hostedZoneId, bucket, deploymentId, instanceId, target,
    databaseIdentifier, media, mediaPolicy } = scope;
  const fenced = (string = {}, extra = {}) => ({ StringEquals: { ...regional, ...string }, ...extra });
  const resourceTags = { "aws:ResourceTag/AppInstanceId": instanceId, "aws:ResourceTag/DeploymentId": deploymentId,
    "aws:ResourceTag/ResourceGeneration": "1" };
  const enqueueTags = { "aws:RequestTag/AppInstanceId": instanceId, "aws:RequestTag/DeploymentId": deploymentId,
    "aws:RequestTag/CellId": "cell-sandbox-1", "aws:RequestTag/ResourceGeneration": "1" };
  const tenantService = tenantStack.split("/")[1].replace(/^techlong-sandbox-/, "") + "-ecs-service";
  const repository = arn("ecr") + "repository/techlong-sandbox-speedfeast";
  if (typeof pin.scope?.artifactRef !== "string" ||
      !new RegExp(`^${account}\\.dkr\\.ecr\\.${region}\\.amazonaws\\.com/techlong-sandbox-speedfeast@sha256:[a-f0-9]{64}$`).test(pin.scope.artifactRef)) {
    throw Error("WEB_INSTALL_TENANT_IMAGE_SCOPE");
  }
  const tenantSecrets = [pin.applicationSecret, pin.controlPublicKey];
  // Management checks the pinned application URL and derives first-owner
  // material from this exact version. Fargate also retrieves it for the tenant.
  const taskSecrets = [pin.management.managementSecret, pin.inspector.readSecret, pin.control?.credentials,
    pin.controlPublicKey, pin.applicationSecret];
  [...tenantSecrets, ...taskSecrets].forEach(assertWebCandidateSecretPin);
  if (new Set(taskSecrets.map(secret => secret.arn)).size !== taskSecrets.length) throw Error("WEB_INSTALL_SECRET_ROLE_SEPARATION");
  const baseline = Object.entries(FIRST_OPEN_BASELINE_OBJECTS).map(([kind, item]) => {
    const version = pin.management.baselineVersions?.[kind];
    if (!validFirstOpenVersionId(version)) throw Error("WEB_INSTALL_BASELINE_VERSION");
    return statement(kind === "archive" ? "ReadPinnedBaselineArchive" : "ReadPinnedBaselineManifest", "s3:GetObjectVersion",
      `arn:aws:s3:::${FIRST_OPEN_BASELINE_BUCKET}/${item.key}`,
      fenced({ "s3:VersionId": version, "s3:ResourceAccount": account }));
  });
  const outsideWindow = (Sid, operator, time) => ({
    Sid, Effect: "Deny", Action: "*", Resource: "*", Condition: { [operator]: { "aws:CurrentTime": new Date(time).toISOString() } },
  });
  const runtime = [
    outsideWindow("CloseBeforeApprovedWindow", "DateLessThan", window.notBefore),
    outsideWindow("CloseAfterApprovedWindow", "DateGreaterThanEquals", window.writeBefore),
    statement("CreateReviewedTenantStack", "cloudformation:CreateStack", tenantStack,
      fenced({ ...enqueueTags, "cloudformation:RoleArn": cfRole })),
    statement("PassOnlyTenantCloudFormationRole", "iam:PassRole", cfRole,
      { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" } }),
    // DescribeStacks must also work when the exact named stack does not exist yet.
    statement("ReadBeforeTenantCreate", "cloudformation:DescribeStacks", tenantStack, fenced()),
    statement("ReadTaggedTenantEvidence", ["cloudformation:GetTemplate", "cloudformation:ListStackResources", "cloudformation:ListChangeSets"],
      tenantStack, fenced(resourceTags)),
    statement("ReadExactOwnerStacks", "cloudformation:DescribeStacks", [platformStackId, cellStackId], fenced()),
    statement("ReadCellOriginal", "cloudformation:GetTemplate", cellStackId, fenced()),
    statement("ReadOrClaimExactEpoch", ["dynamodb:GetItem", "dynamodb:PutItem"], COST_CONTROL_SCOPE_V1.tableArn,
      fenced({}, { "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": [`tenant:${target.stableIdentityHash}`] },
        Null: { "dynamodb:LeadingKeys": "false" } })),
    ...baseline,
    ...secretReads(taskSecrets, "ReadPinned"),
    statement("DescribeTenantAndPublicKeySecrets", "secretsmanager:DescribeSecret", tenantSecrets.map(x => x.arn), fenced()),
    statement("ReadTenantImageManifest", "ecr:BatchGetImage", repository, fenced()),
    statement("ReadFixedTenantService", "ecs:DescribeServices", arn("ecs") + `service/${clusterName}/${tenantService}`,
      fenced({ "aws:ResourceTag/AppInstanceId": instanceId }, { ArnEquals: { "ecs:cluster": clusterArn } })),
    statement("ListTasksInReviewedCell", "ecs:ListTasks", "*", fenced({}, { ArnEquals: { "ecs:cluster": clusterArn } })),
    statement("ReadTaggedTasksInReviewedCell", "ecs:DescribeTasks", arn("ecs") + `task/${clusterName}/*`,
      fenced({ "aws:ResourceTag/AppInstanceId": instanceId }, { ArnEquals: { "ecs:cluster": clusterArn } })),
    statement("RegionalMetadataWithoutResourceFilter", ["ecs:DescribeTaskDefinition", "elasticloadbalancing:DescribeListeners",
      "elasticloadbalancing:DescribeLoadBalancers", "elasticloadbalancing:DescribeTargetGroups", "elasticloadbalancing:DescribeTargetHealth",
      "elasticloadbalancing:DescribeRules"], "*", fenced()),
    statement("ReadFixedTenantDatabase", "rds:DescribeDBInstances", arn("rds") + "db:" + databaseIdentifier, fenced()),
    statement("ReadFixedDnsZone", "route53:ListResourceRecordSets", `arn:aws:route53:::hostedzone/${hostedZoneId}`),
    media ? statement("ListReviewedMediaPrefix", "s3:ListBucket", `arn:aws:s3:::${bucket}`,
      fenced({ "s3:ResourceAccount": account, "s3:prefix": media.keyPrefix })) :
      statement("HeadFixedMediaBucket", "s3:ListBucket", `arn:aws:s3:::${bucket}`, fenced({ "s3:ResourceAccount": account })),
  ];
  if (JSON.stringify(document(runtime)).length > 10_240) throw Error("WEB_INSTALL_INLINE_POLICY_SIZE");
  return {
    installationAuthorized: false, webExecution,
    ...(media && { tenantApplication: { roleArn: media.access.roleArn, policyName: SHARED_TENANT_MEDIA_POLICY_NAME,
      policyDocument: mediaPolicy, trustDocument: sharedTenantMediaTaskTrustPolicy() },
      tenantCloudFormation: { roleArn: cfRole, policySupplement: document([
        statement("PassOnlyReviewedTenantMediaRole", "iam:PassRole", media.access.roleArn,
          { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } }),
      ]) } }),
    sharedWebTask: {
      roleArn: webRoleArn, policyDocument: document(runtime),
      trustDocument: document([{
        Sid: "EcsTasks", Effect: "Allow", Principal: { Service: "ecs-tasks.amazonaws.com" }, Action: "sts:AssumeRole",
        Condition: { StringEquals: { "aws:SourceAccount": account }, ArnLike: { "aws:SourceArn": arn("ecs") + "*" } },
      }]),
    },
    tenantExecution: { roleArn: tenantExecutionRole, policyDocument: imagePull(repository, tenantSecrets) },
  };
}
