import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { awsSandboxTenantStackName } from "../lib/deployments/cloudformation/tenant-stack.ts";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { COST_CONTROL_SCOPE_V1 } from "../lib/deployments/execution/sandbox-cost-controls-v1.ts";
import { canonicalJson } from "../lib/deployments/execution/hash.ts";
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

test("direct tenant management adds only the scoped ENI read and no trust store or client certificate permission", () => {
  const input = fixture();
  const ingress = input.resourceBinding.inspector.ingress;
  const elb = arn("elasticloadbalancing");
  Object.assign(ingress, { topology: "shared-private-management-v1", controlPort: 9443,
    albArn: `${elb}loadbalancer/app/fixture/0000000000000001`, dnsName: `fixture-10.${region}.elb.amazonaws.com`,
    canonicalHostedZoneId: "ZFIXTURE", httpsListenerArn: `${elb}listener/app/fixture/0000000000000001/0000000000000002`,
    webTargetGroupArn: `${elb}targetgroup/web/0000000000000003`, vpcId: "vpc-abc12345",
    webSecurityGroupId: "sg-abc12345", albSecurityGroupId: "sg-abc12346", tenantSecurityGroupId: "sg-abc12347" });
  const { Statement } = renderFirstOpenWebIamCandidate(input).sharedWebTask.policyDocument;
  const permitted = Statement.filter(row => row.Effect === "Allow");
  const ec2 = permitted.filter(row => JSON.stringify(row.Action).includes("ec2:"));
  assert.deepEqual(ec2, [{ Sid: "ReadRegionalTenantNetwork", Effect: "Allow", Action: ["ec2:DescribeNetworkInterfaces", "ec2:DescribeSecurityGroups"],
    Resource: "*", Condition: { StringEquals: { "aws:RequestedRegion": region } } }]);
  assert.equal(permitted.some(row => /TrustStore|ImportCertificate|acm-pca/.test(JSON.stringify(row.Action))), false);
  ingress.webSecurityGroupId = ingress.tenantSecurityGroupId;
  assert.throws(() => renderFirstOpenWebIamCandidate(input), /WEB_INSTALL_IAM_SHARED_TOPOLOGY/);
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

test("private management removes the Trust Store charge from the 730-hour basis", () => {
  const result = firstOpenSharedInstallCost();
  const history = firstOpenSharedInstallCost({ historicalPublicManagement: true });
  assert.equal(result.monthlyHours, 730);
  assert.equal(result.services, 2);
  assert.deepEqual(result.publicIps, { alb: 2, tasks: 2 });
  assert.equal(result.totalAverageAlbLcu, 1);
  assert.equal(result.monthlySubtotal.toFixed(2), "94.80");
  assert.equal(result.monthly.trustStoreAssociation, 0);
  assert.equal(history.monthlySubtotal.toFixed(2), "98.82");
  assert.equal((history.monthlySubtotal - result.monthlySubtotal).toFixed(3), "4.015");
  assert.equal(result.twoHourAllRunningExample.sharedEdgeAndTasks.toFixed(5), "0.21568");
  assert.equal(result.monthly.natEipInterfaceEndpointInternalAlb, 0);
  assert(result.separateCharges.includes("Stripe"));
});

test("portable IAM candidate authorizes only the current account, region, repository and selected tenant prefix", async () => {
  const account = "109876543210", region = "eu-west-1", environmentId = "env_demo", cellKey = "other-cell";
  const instanceId = "app_" + "b".repeat(24), workspaceId = "wsp_fixture", productId = "prod_fixture";
  const arn = (service, resource) => `arn:aws:${service}:${region}:${account}:${resource}`;
  const role = name => `arn:aws:iam::${account}:role/${name}`;
  const secret = name => ({ arn: arn("secretsmanager", `secret:techlong/demo/${name}-abc123`), versionId: "v".repeat(32) });
  const rds = { identifier: "other-postgres", host: `other-postgres.abcdef.${region}.rds.amazonaws.com` };
  const alb = "loadbalancer/app/other/0000000000000001";
  const ingress = { topology: "shared-private-management-v1", controlPort: 9443, albArn: arn("elasticloadbalancing", alb),
    clusterArn: arn("ecs", `cluster/${cellKey}`), dnsName: `other-10.${region}.elb.amazonaws.com`,
    canonicalHostedZoneId: "ZOTHER", httpsListenerArn: arn("elasticloadbalancing", "listener/app/other/0000000000000001/0000000000000002"),
    webTargetGroupArn: arn("elasticloadbalancing", "targetgroup/web/0000000000000003"), vpcId: "vpc-abcd1234",
    webSecurityGroupId: "sg-abcd1234", albSecurityGroupId: "sg-abcd1235", tenantSecurityGroupId: "sg-abcd1236" };
  const registry = `${account}.dkr.ecr.${region}.amazonaws.com`;
  const environment = {
    account, region, environmentId, cellKey, ingress, rds, environmentKey: "demo", tenantDomain: "tenants.example.net",
    hostedZoneId: "ZOTHER", tenantStackPrefix: "other-", tenantMediaRolePrefix: "other-media-", mediaBucket: "other-media-bucket",
    platformStackId: arn("cloudformation", "stack/other-platform/11111111-2222-3333-4444-555555555555"),
    cellStackId: arn("cloudformation", "stack/other-cell/11111111-2222-3333-4444-666666666666"),
    tenantRepository: registry + "/other/tenant", tenantImage: registry + "/other/tenant@sha256:" + "a".repeat(64),
    platformRepository: registry + "/other/web", cloudFormationRoleArn: role("Other-Cfn"), webRoleArn: role("Other-Web"),
    tenantExecutionRoleArn: role("Other-TenantPull"), ownershipTableArn: arn("dynamodb", "table/tenant-authority"),
    baselineBucket: "other-baseline", controlPublicKey: secret("public-key"),
  };
  const owner = { appInstanceId: instanceId, workspaceId, productId, environmentId, cellKey };
  const stableIdentityHash = createHash("sha256").update(canonicalJson(owner)).digest("hex");
  const names = sharedRdsTenantNames(stableIdentityHash);
  const roleArn = sharedTenantMediaTaskRoleArn(instanceId, environment);
  const keyPrefix = sharedTenantObjectPrefix(instanceId);
  const mediaAccess = await verifySharedTenantMediaRoleObservation(instanceId, {
    roleArn, roleId: "AROA" + "B".repeat(17), inlinePolicy: sharedTenantMediaTaskPolicy(instanceId, environment),
    trustPolicy: sharedTenantMediaTaskTrustPolicy(environment), inlinePolicyNames: [SHARED_TENANT_MEDIA_POLICY_NAME], attachedPolicyArns: [],
  }, environment);
  const resourceBinding = {
    version: "techlong/ecs-first-open-resources/v3", settings: { writeBefore: window.writeBefore },
    selection: { instanceId, workspaceId, hostname: "one.tenants.example.net" },
    scope: { environmentId, appInstanceId: instanceId, deploymentId, artifactRef: environment.tenantImage },
    ownershipTableArn: environment.ownershipTableArn, controlPublicKey: environment.controlPublicKey,
    applicationSecret: secret(`tenant/${instanceId.replace("_", "")}_${stableIdentityHash.slice(0, 10)}/runtime/g1`),
    control: { credentials: secret("control") },
    management: {
      fence: { resourceFence: { generation: 1, identity: { ...owner, stableIdentityHash, databaseName: names.database,
        roleName: names.applicationRole } } },
      target: { host: rds.host, dbInstanceIdentifier: rds.identifier, database: names.database, username: names.managementRole, owner: names.managementRole },
      managementSecret: secret("db-owner"), baselineVersions: { archive: "approved-archive", manifest: "approved-manifest" },
    },
    inspector: { ingress, readSecret: secret("db-reader"), sampling: { cellStackId: environment.cellStackId,
      platformStackId: environment.platformStackId, hostedZoneId: environment.hostedZoneId,
      persistence: { bucket: environment.mediaBucket, keyPrefix, mediaAccess } } },
  };
  const inputs = { window, environment, resourceBinding, roles: { webExecution: role("Other-WebPull"), tenantExecution: environment.tenantExecutionRoleArn } };
  const candidate = renderFirstOpenWebIamCandidate(inputs);
  assert.equal(candidate.sharedWebTask.roleArn, environment.webRoleArn);
  assert.ok(candidate.tenantExecution.policyDocument.Statement.some(item => item.Resource === arn("ecr", "repository/other/tenant")));
  assert.ok(candidate.sharedWebTask.policyDocument.Statement.some(item => item.Resource === environment.ownershipTableArn));
  assert.ok(!JSON.stringify(candidate).includes("402010193138"));
  const processLease = structuredClone(resourceBinding);
  processLease.databaseCredentialMode = "process-lease/v1";
  assert.throws(() => renderFirstOpenWebIamCandidate({ ...inputs, resourceBinding: processLease }), /WEB_INSTALL_PROCESS_LEASE_SCOPE/);
  delete processLease.management.managementSecret;
  delete processLease.inspector.readSecret;
  const processPolicy = renderFirstOpenWebIamCandidate({ ...inputs, resourceBinding: processLease });
  assert.ok(!JSON.stringify(processPolicy).includes("db-owner"));
  assert.ok(!JSON.stringify(processPolicy).includes("db-reader"));
  assert.ok(processPolicy.sharedWebTask.policyDocument.Statement.some(item => item.Resource === resourceBinding.applicationSecret.arn));
  resourceBinding.applicationSecret = secret("tenant/another-tenant/runtime/g1");
  assert.throws(() => renderFirstOpenWebIamCandidate(inputs), /WEB_INSTALL_IAM_TENANT_SECRET_SCOPE/);
});
