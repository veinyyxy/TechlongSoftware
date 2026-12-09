import assert from "node:assert/strict";
import test from "node:test";
import { awsSandboxTenantStackName } from "../lib/deployments/cloudformation/tenant-stack.ts";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { COST_CONTROL_SCOPE_V1 } from "../lib/deployments/execution/sandbox-cost-controls-v1.ts";
import { FIRST_OPEN_SHARED_TENANT_BUCKET, sharedTenantObjectPrefix } from "../lib/deployments/execution/first-open-shared-media.mjs";
import { SHARED_TENANT_MEDIA_POLICY_NAME, sharedTenantMediaTaskPolicy, sharedTenantMediaTaskRoleArn,
  sharedTenantMediaTaskTrustPolicy, verifySharedTenantMediaRoleObservation } from "../lib/deployments/execution/first-open-shared-media-access.ts";
import { firstOpenSharedInstallCost } from "../ops/aws-sandbox/first-open-shared-install-cost.mjs";
import { renderFirstOpenWebIamCandidate } from "../ops/aws-sandbox/first-open-web-iam-candidate.mjs";

const account = "402010193138";
const region = "ca-central-1";
const arn = service => `arn:aws:${service}:${region}:${account}:`;
const instanceId = "app_0011223344556677";
const deploymentId = "dep_5566778899001122";
const stableIdentityHash = "b".repeat(64);
const database = sharedRdsTenantNames(stableIdentityHash).database;
const host = `${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}.fixture123.${region}.rds.amazonaws.com`;
const window = { notBefore: 1_800_000_000_000, writeBefore: 1_800_000_300_000 };
const secret = name => ({ arn: arn("secretsmanager") + `secret:techlong/sandbox/fixture/${name}-fxt123`, versionId: "v".repeat(32) });

function fixture() {
  const db = { host, database, dbInstanceIdentifier: FIRST_OPEN_SHARED_RDS_INSTANCE_ID };
  return {
    topology: "shared-alb-rds-v1", window, webExecutionSecrets: [secret("web")],
    resourceBinding: {
      version: "techlong/ecs-first-open-resources/v3",
      selection: { instanceId }, settings: { writeBefore: window.writeBefore },
      scope: { appInstanceId: instanceId, deploymentId,
        artifactRef: `${account}.dkr.ecr.${region}.amazonaws.com/techlong-sandbox-speedfeast@sha256:${"a".repeat(64)}` },
      ownershipTableArn: COST_CONTROL_SCOPE_V1.tableArn,
      management: { target: { ...db }, fence: { resourceFence: { identity: { appInstanceId: instanceId, cellKey: "cell-sandbox-1", stableIdentityHash } } },
        managementSecret: secret("owner"), baselineVersions: { archive: "approved-archive", manifest: "approved-manifest" } },
      inspector: {
        stackName: awsSandboxTenantStackName(instanceId), route53Endpoint: "https://route53.amazonaws.com", tenant: { ...db },
        ingress: { topology: "shared-public-v1", clusterArn: arn("ecs") + "cluster/cell-sandbox-1" },
        sampling: { cellStackId: arn("cloudformation") + "stack/techlong-sandbox-cell-sandbox-1/11111111-2222-3333-4444-555555555555",
          platformStackId: arn("cloudformation") + "stack/techlong-sandbox-platform-hosting-v1/11111111-2222-3333-4444-666666666666",
          hostedZoneId: "ZFIXTURE", persistence: { bucket: "fixture-media" } },
        readSecret: secret("reader"),
      },
      control: { credentials: secret("control-claims") }, controlPublicKey: secret("control-public"), applicationSecret: secret("tenant-app"),
    },
  };
}

test("shared candidate bounds the Web task to the shared DB identity and the one tenant operation", () => {
  const inputs = fixture();
  const result = renderFirstOpenWebIamCandidate(inputs);
  assert.equal(result.installationAuthorized, false);
  const { Statement: permissions } = result.sharedWebTask.policyDocument;
  const allow = permissions.filter(entry => entry.Effect === "Allow");
  const actions = allow.flatMap(entry => entry.Action);
  const db = allow.find(entry => entry.Action === "rds:DescribeDBInstances");
  assert.equal(db.Resource, arn("rds") + `db:${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}`);
  assert.deepEqual(actions.filter(action => action.startsWith("rds:")), ["rds:DescribeDBInstances"]);
  assert.equal(actions.some(action => /RunTask|lambda:|ChangeResourceRecordSets|logs:|ec2:|DeleteStack|UpdateStack/i.test(action)), false);
  const pass = allow.find(entry => entry.Action === "iam:PassRole");
  assert.equal(pass.Resource, `arn:aws:iam::${account}:role/TechlongSandboxCloudFormationExecutionRole`);
  assert.equal(pass.Condition.StringEquals["iam:PassedToService"], "cloudformation.amazonaws.com");
  const epoch = allow.find(entry => Array.isArray(entry.Action) && entry.Action.includes("dynamodb:PutItem"));
  assert.deepEqual(epoch.Condition["ForAllValues:StringEquals"]["dynamodb:LeadingKeys"], [`tenant:${stableIdentityHash}`]);
  assert.equal(permissions.filter(entry => entry.Effect === "Deny").length, 2);
  assert.deepEqual(result.webExecution.policyDocument.Statement.filter(entry => entry.Action === "secretsmanager:GetSecretValue")
    .map(entry => entry.Resource), [inputs.webExecutionSecrets[0].arn]);
  assert.equal(result.tenantExecution.policyDocument.Statement.some(entry => entry.Resource === inputs.webExecutionSecrets[0].arn), false);
});

test("shared IAM refuses the old instance, wrong database or a second endpoint before emitting permissions", () => {
  for (const change of [
    pin => { pin.inspector.tenant.dbInstanceIdentifier = "techlong-sandbox-tenant-pg16"; },
    pin => { pin.management.target.database = "techlong_control"; pin.inspector.tenant.database = "techlong_control"; },
    pin => { pin.inspector.tenant.host = host.replace("fixture123", "other123"); },
    pin => { pin.inspector.route53Endpoint = "https://api.github.com"; },
    pin => { pin.inspector.ingress.clusterArn = arn("ecs") + "cluster/not-the-cell"; },
    pin => { pin.version = "techlong/ecs-first-open-resources/v2"; },
  ]) {
    const input = fixture();
    change(input.resourceBinding);
    assert.throws(() => renderFirstOpenWebIamCandidate(input), /WEB_INSTALL_IAM_(?:SCOPE|SHARED_TOPOLOGY)/);
  }
  const oldCall = fixture();
  delete oldCall.topology;
  assert.throws(() => renderFirstOpenWebIamCandidate(oldCall), /WEB_INSTALL_IAM_SCOPE/);
});

test("new shared bucket models only one tenant role, a prefix list for Inspector and exact CloudFormation PassRole", async () => {
  const input = fixture();
  const pin = input.resourceBinding;
  const id = "app_" + "b".repeat(32);
  pin.selection.instanceId = pin.scope.appInstanceId = pin.management.fence.resourceFence.identity.appInstanceId = id;
  pin.inspector.stackName = awsSandboxTenantStackName(id);
  const roleArn = sharedTenantMediaTaskRoleArn(id), keyPrefix = sharedTenantObjectPrefix(id);
  const inlinePolicy = sharedTenantMediaTaskPolicy(id), trustPolicy = sharedTenantMediaTaskTrustPolicy();
  const mediaAccess = await verifySharedTenantMediaRoleObservation(id, { roleArn, roleId: "AROA" + "B".repeat(17), inlinePolicy,
    trustPolicy, inlinePolicyNames: [SHARED_TENANT_MEDIA_POLICY_NAME], attachedPolicyArns: [] });
  pin.inspector.sampling.persistence = { bucket: FIRST_OPEN_SHARED_TENANT_BUCKET, keyPrefix, mediaAccess };
  const candidate = renderFirstOpenWebIamCandidate(input);
  assert.equal(candidate.installationAuthorized, false);
  assert.deepEqual(candidate.tenantApplication, { roleArn, policyName: SHARED_TENANT_MEDIA_POLICY_NAME,
    policyDocument: inlinePolicy, trustDocument: trustPolicy });
  const storage = candidate.sharedWebTask.policyDocument.Statement.filter(entry => entry.Resource === `arn:aws:s3:::${FIRST_OPEN_SHARED_TENANT_BUCKET}`);
  assert.equal(storage.length, 1);
  assert.equal(storage[0].Action, "s3:ListBucket");
  assert.equal(storage[0].Condition.StringEquals["s3:prefix"], keyPrefix);
  assert.deepEqual(candidate.tenantCloudFormation.policySupplement.Statement, [{ Sid: "PassOnlyReviewedTenantMediaRole", Effect: "Allow",
    Action: "iam:PassRole", Resource: roleArn, Condition: { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } } }]);
  pin.inspector.sampling.persistence.mediaAccess.policyDocumentSha256 = "0".repeat(64);
  assert.throws(() => renderFirstOpenWebIamCandidate(input), /FIRST_OPEN_MEDIA_POLICY_SCOPE/);
});

test("one platform and one standard tenant use the accepted 98.82 USD monthly basis", () => {
  const result = firstOpenSharedInstallCost();
  assert.equal(result.monthlyHours, 730);
  assert.equal(result.services, 2);
  assert.deepEqual(result.publicIps, { alb: 2, tasks: 2 });
  assert.equal(result.totalAverageAlbLcu, 1);
  assert.equal(result.monthlySubtotal.toFixed(2), "98.82");
  assert.equal(result.twoHourAllRunningExample.sharedEdgeAndTasks.toFixed(5), "0.22668");
  assert.equal(result.monthly.natEipInterfaceEndpointInternalAlb, 0);
  assert(result.separateCharges.includes("Stripe"));
});
