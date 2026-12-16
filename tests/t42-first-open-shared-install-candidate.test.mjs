import assert from "node:assert/strict";
import test from "node:test";
import { hash } from "../ops/temporary-idle/environment-cfn.mjs";
import { renderFirstOpenSharedInstallCandidate, renderFirstOpenSharedWithdrawal } from "../ops/aws-sandbox/first-open-shared-install-candidate.mjs";
import { FIRST_OPEN_SHARED_CONTROL_PATH_REGEX } from "../lib/deployments/execution/first-open-tenant-network.ts";
import { AwsEcsCellPlanOnlyDriver } from "../lib/deployments/drivers/aws-ecs-cell.ts";
import { firstOnboardingExpressNames } from "../lib/deployments/first-onboarding.ts";
import { renderFirstOnboardingExpectation } from "../lib/deployments/execution/single-tenant-workload-strategy.ts";
import {
  fixtureAccount, fixtureDeployment, fixtureImage, fixtureInstance, fixtureProof, fixtureRegion, sharedInstallFixture,
} from "./fixtures/first-open-shared-install.mjs";

const ref = name => ({ Ref: name });
const get = (name, attr) => ({ "Fn::GetAtt": [name, attr] });
const applicationSubnetNames = ["FirstOpenSharedApplicationSubnetA", "FirstOpenSharedApplicationSubnetB"];
const databaseSubnetNames = ["FirstOpenSharedRdsSubnetA", "FirstOpenSharedRdsSubnetB"];
const applicationRouteTable = "FirstOpenSharedApplicationRouteTable";
const databaseRouteTable = "FirstOpenSharedRdsRouteTable";
const applicationRoutes = ["FirstOpenSharedApplicationSubnetRouteA", "FirstOpenSharedApplicationSubnetRouteB"];
const databaseRoutes = ["FirstOpenSharedRdsSubnetRouteA", "FirstOpenSharedRdsSubnetRouteB"];
const internetRoute = "FirstOpenSharedApplicationInternetRoute";
const gatewayNames = ["FirstOpenSharedS3Gateway", "FirstOpenSharedDynamoDbGateway"];

test("shared environment produces one public ALB and private DB, while Cell only imports reviewed platform outputs", () => {
  const { inputs } = sharedInstallFixture({ native: "none" });
  const candidate = renderFirstOpenSharedInstallCandidate(inputs);
  const [platform, cell] = candidate.stages;
  assert.equal(candidate.installationAuthorized, false);
  assert.deepEqual(candidate.counts, { vpcsInUse: 1, publicAlbs: 1, databaseInstances: 1, logicalDatabases: 2,
    natGateways: 0, dedicatedEips: 0, interfaceEndpoints: 0, internalAlbs: 0, crossVpcPeerings: 0 });
  assert.deepEqual(candidate.gatewayModes, { s3: "add", dynamodb: "add" });
  assert.deepEqual(cell.differences.resources, {});
  assert.deepEqual(cell.differences.parameters, {});
  assert.deepEqual(platform.differences.parameters, {});
  const p = platform.template.Resources;
  assert.equal(p.Service, undefined);
  const created = Object.keys(platform.differences.resources).map(key => p[key]);
  assert.equal(created.filter(item => item.Type === "AWS::ElasticLoadBalancingV2::LoadBalancer").length, 1);
  assert.equal(created.filter(item => item.Type === "AWS::RDS::DBInstance").length, 1);
  assert.ok(!created.some(item => /::(?:NatGateway|EIP|VPCPeeringConnection)$/.test(item.Type)));
  assert.ok(!created.some(item => item.Properties.VpcEndpointType === "Interface"));
  assert.deepEqual(p.FirstOpenSharedAlb.Properties.Subnets, applicationSubnetNames.map(ref));
  assert.equal(p.FirstOpenSharedAlb.Properties.Scheme, "internet-facing");
  const listeners = [p.FirstOpenSharedHttpsListener, p.FirstOpenSharedControlListener].map(row => row.Properties);
  assert.deepEqual(listeners.map(row => [row.Port, row.LoadBalancerArn, row.DefaultActions[0].FixedResponseConfig.StatusCode]),
    [[443, ref("FirstOpenSharedAlb"), "404"], [8443, ref("FirstOpenSharedAlb"), "404"]]);
  assert.deepEqual(listeners[1].MutualAuthentication, { Mode: "verify", TrustStoreArn: inputs.edge.trustStoreArn, IgnoreClientCertificateExpiry: false });
  assert.deepEqual(p.FirstOpenSharedWebListenerRule.Properties.Conditions[0].HostHeaderConfig.Values, ["console.sandbox.techlong.cloud"]);
  assert.deepEqual(p.FirstOpenSharedWebListenerRule.Properties.Actions, [{ Type: "forward", TargetGroupArn: ref("FirstOpenSharedWebTargetGroup") }]);
  for (const name of ["FirstOpenPlatformWebSecurityGroup", "FirstOpenSharedTenantSecurityGroup"]) {
    assert.deepEqual(p[name].Properties.SecurityGroupIngress,
      [{ FromPort: 3000, ToPort: 3000, IpProtocol: "tcp", SourceSecurityGroupId: get("FirstOpenSharedAlbSecurityGroup", "GroupId") }]);
    assert.equal(p[name].Properties.VpcId, inputs.network.vpcId);
  }
  const rds = p.FirstOpenPostgresDatabase;
  assert.equal(rds.Properties.PubliclyAccessible, false);
  assert.equal(rds.Properties.DBName, "techlong_control");
  assert.equal(rds.Properties.EngineVersion, "16.14");
  assert.equal(rds.Properties.DeletionProtection, true);
  assert.equal(rds.DeletionPolicy, "Retain");
  assert.equal(p.FirstOpenPostgresParameters.Properties.Parameters["rds.force_ssl"], "1");
  assert.deepEqual(p.FirstOpenPostgresSubnetGroup.Properties.SubnetIds, databaseSubnetNames.map(ref));
  assert.deepEqual(platform.template.Outputs.FirstOpenTenantPublicSubnetIds.Value, { "Fn::Join": [",", applicationSubnetNames.map(ref)] });
  const aliasPairs = { VpcId: "FirstOpenSharedVpcId", SubnetIds: "FirstOpenTenantPublicSubnetIds",
    TaskSecurityGroupId: "FirstOpenSharedTenantSecurityGroupId", HttpsListenerArn: "FirstOpenSharedHttpsListenerArn",
    ControlListenerArn: "FirstOpenSharedControlListenerArn", FirstOpenPostgresHost: "FirstOpenPostgresHost" };
  for (const [cellOutput, platformOutput] of Object.entries(aliasPairs)) {
    assert.deepEqual(cell.template.Outputs[cellOutput].Value, { "Fn::ImportValue": platform.template.Outputs[platformOutput].Export.Name });
  }
});

test("dedicated routes and Gateway endpoints attach only to the four new subnets and dedicated application table", () => {
  const { inputs } = sharedInstallFixture({ native: "none" });
  const [platform, cell] = renderFirstOpenSharedInstallCandidate(inputs).stages;
  const resources = platform.template.Resources;
  const { vpcId, internetGatewayId, existingSubnets, mainRouteTableId, publicSubnets, databaseSubnets } = inputs.network;
  for (const [stage, side] of [[platform, "platform"], [cell, "cell"]]) {
    for (const [name, resource] of Object.entries(JSON.parse(inputs.basis[side]).Resources)) {
      assert.deepEqual(stage.template.Resources[name], resource, name);
    }
    assert.ok(Object.values(stage.differences.resources).every(action => action === "Add"));
  }

  const added = Object.keys(platform.differences.resources).map(name => [name, resources[name]]);
  const resourceNames = type => added.filter(([, resource]) => resource.Type === type).map(([name]) => name).sort();
  assert.deepEqual(resourceNames("AWS::EC2::Subnet"), [...applicationSubnetNames, ...databaseSubnetNames].sort());
  assert.deepEqual(resourceNames("AWS::EC2::RouteTable"), [applicationRouteTable, databaseRouteTable].sort());
  assert.deepEqual(resourceNames("AWS::EC2::SubnetRouteTableAssociation"), [...applicationRoutes, ...databaseRoutes].sort());
  assert.deepEqual(resourceNames("AWS::EC2::Route"), [internetRoute]);
  assert.deepEqual(resourceNames("AWS::EC2::VPCEndpoint"), [...gatewayNames].sort());
  assert.deepEqual(resourceNames("AWS::EC2::VPC"), []);
  assert.deepEqual(resourceNames("AWS::EC2::InternetGateway"), []);
  assert.deepEqual(resourceNames("AWS::EC2::VPCGatewayAttachment"), []);
  const addedJson = JSON.stringify(added);
  for (const existingId of [mainRouteTableId, ...existingSubnets.map(subnet => subnet.id)]) {
    assert.ok(!addedJson.includes(existingId), existingId);
  }

  for (const [names, routeNames, specifications, routeTable, isPublic] of [
    [applicationSubnetNames, applicationRoutes, publicSubnets, applicationRouteTable, true],
    [databaseSubnetNames, databaseRoutes, databaseSubnets, databaseRouteTable, false],
  ]) {
    assert.equal(resources[routeTable].Properties.VpcId, vpcId);
    for (const [index, name] of names.entries()) {
      const { availabilityZone, cidrBlock } = specifications[index];
      const properties = resources[name].Properties;
      assert.equal(properties.VpcId, vpcId);
      assert.equal(properties.CidrBlock, cidrBlock);
      assert.equal(properties.AvailabilityZone, availabilityZone);
      assert.equal(properties.MapPublicIpOnLaunch, isPublic);
      assert.deepEqual(resources[routeNames[index]].Properties, { SubnetId: ref(name), RouteTableId: ref(routeTable) });
    }
  }
  assert.deepEqual(resources[internetRoute].Properties, {
    RouteTableId: ref(applicationRouteTable), DestinationCidrBlock: "0.0.0.0/0", GatewayId: internetGatewayId,
  });
  for (const [index, name] of gatewayNames.entries()) {
    const gateway = resources[name].Properties;
    assert.equal(gateway.VpcEndpointType, "Gateway");
    assert.equal(gateway.VpcId, vpcId);
    assert.equal(gateway.ServiceName, `com.amazonaws.${fixtureRegion}.${["s3", "dynamodb"][index]}`);
    assert.deepEqual(gateway.RouteTableIds, [ref(applicationRouteTable)]);
  }
  assert.deepEqual([...resources.FirstOpenSharedAlb.DependsOn].sort(), [...applicationRoutes, internetRoute].sort());
  assert.deepEqual([...resources.FirstOpenPostgresSubnetGroup.DependsOn].sort(), [...databaseRoutes].sort());
  for (const name of [...databaseSubnetNames, databaseRouteTable, ...databaseRoutes]) {
    assert.equal(resources[name].DeletionPolicy, "Retain");
    assert.equal(resources[name].UpdateReplacePolicy, "Retain");
  }
});

test("shared native Web uses its own service and public IP, maintains Web default command and fixed Stripe and DB secrets", () => {
  const { inputs } = sharedInstallFixture();
  const result = renderFirstOpenSharedInstallCandidate(inputs);
  const { Resources } = result.stages[2].template;
  const task = Resources.TaskDefinition.Properties.ContainerDefinitions[0];
  const names = Object.fromEntries(task.Environment.map(x => [x.Name, x.Value]));
  assert.deepEqual(task.Command, ["node", "ops/platform-hosting-v1/start.mjs"]);
  assert.equal(task.Image, inputs.native.release.image);
  assert.equal(task.LogConfiguration, undefined);
  assert.equal(names.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED, "false");
  assert.equal(names.TECHLONG_SANDBOX_FIRST_PURCHASE, "true");
  assert.equal(names.TECHLONG_SAAS_CONTROL_RDS_HOST, inputs.native.control.host);
  assert.equal(task.Secrets.some(x => x.Name === "DATABASE_URL"), false);
  assert.ok(task.Secrets.some(x => x.Name === "TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB" &&
    x.ValueFrom.endsWith(":" + inputs.native.control.logins.stripe.versionId)));
  assert.deepEqual(Resources.Service.Properties.NetworkConfiguration.AwsvpcConfiguration,
    { AssignPublicIp: "ENABLED", SecurityGroups: [get("FirstOpenPlatformWebSecurityGroup", "GroupId")],
      Subnets: applicationSubnetNames.map(ref) });
  assert.deepEqual(Resources.Service.Properties.LoadBalancers,
    [{ ContainerName: "web", ContainerPort: 3000, TargetGroupArn: ref("FirstOpenSharedWebTargetGroup") }]);
  assert.equal(Resources.Service.Properties.PlatformVersion, "1.4.0");
  assert.deepEqual(Resources.FirstOpenSharedWebDns.Properties.AliasTarget, {
    DNSName: get("FirstOpenSharedAlb", "DNSName"), HostedZoneId: get("FirstOpenSharedAlb", "CanonicalHostedZoneID"), EvaluateTargetHealth: true,
  });
  assert.deepEqual(result.tenantListenerSlots, { 443: [100, 101], 8443: [100] });
});

test("closed opening accepts only Web and Stripe pins and keeps the four-pin template and policy unchanged", () => {
  const { inputs } = sharedInstallFixture();
  const legacy = renderFirstOpenSharedInstallCandidate(inputs);
  const { web, stripe, reader, writer } = inputs.native.control.logins;
  inputs.native.control.logins = { web, stripe };
  inputs.native.evidence.secretBindingsSha256 = hash(inputs.native.control.logins);
  const candidate = renderFirstOpenSharedInstallCandidate(inputs);
  assert.deepEqual(candidate.stages[2].template, legacy.stages[2].template);
  assert.deepEqual(candidate.iam.webExecution, legacy.iam.webExecution);
  const task = candidate.stages[2].template.Resources.TaskDefinition.Properties.ContainerDefinitions[0];
  const secretReads = candidate.iam.webExecution.policyDocument.Statement
    .filter(statement => statement.Action === "secretsmanager:GetSecretValue")
    .map(statement => statement.Resource);
  for (const pin of [web, stripe]) {
    assert.ok(task.Secrets.some(secret => secret.ValueFrom === `${pin.arn}:${pin.jsonKey}::${pin.versionId}`));
    assert.ok(secretReads.includes(pin.arn));
  }
  for (const pin of [reader, writer]) {
    assert.ok(!task.Secrets.some(secret => secret.ValueFrom.startsWith(pin.arn)));
    assert.ok(!secretReads.includes(pin.arn));
  }
});

test("native Web rejects partial, aliased and unknown login maps and requires four pins when opening is enabled", () => {
  const { inputs } = sharedInstallFixture({ native: "active" });
  const { web, stripe, reader, writer } = inputs.native.control.logins;
  for (const [enableOpening, logins] of [
    [false, { web }],
    [false, { web, stripe, reader }],
    [false, { web, stripe, writer }],
    [false, { web, stripe, reader, unknown: writer }],
    [false, { web, stripe: { ...stripe, role: reader.role } }],
    [false, { web, stripe: { ...stripe, arn: web.arn } }],
    [false, { web, stripe, reader: { ...reader, arn: writer.arn }, writer }],
    [true, { web, stripe }],
  ]) {
    inputs.native.enableOpening = enableOpening;
    inputs.native.control.logins = logins;
    inputs.native.evidence.secretBindingsSha256 = hash(logins);
    assert.throws(() => renderFirstOpenSharedInstallCandidate(inputs), /DISTINCT_DATABASE_ROLES/);
  }
});

test("Web child activation requires exact shared endpoint, selected tenant scope and reserve listener proof", () => {
  const { inputs } = sharedInstallFixture({ native: "active" });
  const rendered = renderFirstOpenSharedInstallCandidate(inputs);
  const task = rendered.stages[2].template.Resources.TaskDefinition.Properties;
  assert.deepEqual(task.TaskRoleArn, get("FirstOpenWebTaskRole", "Arn"));
  assert.ok(task.ContainerDefinitions[0].Environment.some(x => x.Name === "TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED" && x.Value === "true"));
  assert.ok(task.ContainerDefinitions[0].Secrets.some(x => x.Name === "TECHLONG_FIRST_OPEN_CONTROL_READ_RDS_URL"));
  assert.ok(task.ContainerDefinitions[0].Secrets.some(x => x.Name === "TECHLONG_FIRST_OPEN_CONTROL_WRITE_RDS_URL"));
  assert.deepEqual(rendered.tenantDnsHandoff, inputs.native.reviewed.tenantAlias);
  const bad = structuredClone(inputs);
  bad.native.resourceBinding.management.target.database = "techlong_control";
  assert.throws(() => renderFirstOpenSharedInstallCandidate(bad), /ORDER_NETWORK_SCOPE/);
  bad.native.resourceBinding.management.target.database = inputs.native.resourceBinding.management.target.database;
  delete bad.native.reviewed.tenantListenerSlotsUnoccupiedSha256;
  assert.throws(() => renderFirstOpenSharedInstallCandidate(bad), /ORDER_NETWORK_SCOPE/);
  bad.native.reviewed.tenantListenerSlotsUnoccupiedSha256 = fixtureProof;
  bad.native.reviewed.tenantAlias.canonicalHostedZoneId = "ZOTHER";
  assert.throws(() => renderFirstOpenSharedInstallCandidate(bad), /ORDER_NETWORK_SCOPE/);
});

test("invalid dedicated CIDRs, repeated AZs, existing subnet re-use and Gateway route injection refuse rendering", () => {
  for (const change of [
    x => { x.network.vpcId = "unexpected-vpc"; },
    x => { x.network.internetGatewayId = "nat-12345678"; },
    x => { x.network.publicSubnets[0].cidrBlock = "10.0.0.0/26"; },
    x => { x.network.publicSubnets[0].cidrBlock = "172.31.48.0/28"; },
    x => { x.network.publicSubnets[0].cidrBlock = "172.31.48.1/26"; },
    x => { x.network.publicSubnets[0].cidrBlock = "172.31.16.0/26"; },
    x => { x.network.databaseSubnets[0].cidrBlock = "172.31.48.32/27"; },
    x => { x.network.databaseSubnets[1].availabilityZone = x.network.databaseSubnets[0].availabilityZone; },
    x => { x.network.publicSubnets[1].availabilityZone = "ca-central-1d"; },
    x => { x.network.publicSubnets[0].id = x.network.existingSubnets[0].id; },
    x => { x.network.databaseSubnets[0].routeTableId = x.network.mainRouteTableId; },
    x => { x.network.gatewayEndpoints.s3.mode = "reuse"; },
    x => { x.network.gatewayEndpoints.s3.endpointType = "Interface"; },
    x => { x.network.gatewayEndpoints.dynamodb.routeTableIds = [x.network.mainRouteTableId]; },
    x => { x.network.gatewayEndpoints.dynamodb.exactEndpointAbsent = false; },
    x => { x.handoff.ownersAndDependentsReviewed = false; },
  ]) {
    const { inputs } = sharedInstallFixture({ native: "none" });
    change(inputs);
    inputs.networkEvidenceSha256 = hash(inputs.network);
    assert.throws(() => renderFirstOpenSharedInstallCandidate(inputs), /FIRST_OPEN_SHARED_INSTALL_/);
  }
  const { inputs } = sharedInstallFixture({ native: "none" });
  inputs.networkEvidenceSha256 = "0".repeat(64);
  assert.throws(() => renderFirstOpenSharedInstallCandidate(inputs), /NETWORK_BINDING/);
});

test("native opening requires the ordered new application subnet readback and rejects prior physical subnet ids", () => {
  for (const change of [
    x => { delete x.native.reviewed.publicSubnets; },
    x => { x.native.reviewed.publicSubnets.reverse(); },
    x => { x.native.reviewed.publicSubnets[0].logicalId = databaseSubnetNames[0]; },
    x => { x.native.reviewed.publicSubnets[1].id = x.native.reviewed.publicSubnets[0].id; },
    x => {
      const oldId = x.network.existingSubnets[0].id;
      x.native.reviewed.publicSubnets[0].id = oldId;
      x.native.resourceBinding.cell.publicSubnetIds[0] = oldId;
    },
    x => { x.native.resourceBinding.cell.publicSubnetIds.reverse(); },
  ]) {
    const { inputs } = sharedInstallFixture({ native: "active" });
    change(inputs);
    assert.throws(() => renderFirstOpenSharedInstallCandidate(inputs), /FIRST_OPEN_SHARED_INSTALL_/);
  }
});

const stageReadback = stage => ({ state: "confirmed", stackStatus: "UPDATE_COMPLETE", stackId: stage.stackId,
  templateSha256: stage.templateSha256, readbackSha256: fixtureProof,
  changeSetArn: `arn:aws:cloudformation:${fixtureRegion}:${fixtureAccount}:changeSet/fixture/11111111-2222-3333-4444-555555555555` });

test("withdrawal refuses unknown ACK and unresolved operations and never drops the shared ALB or RDS to stop a tenant or Web", () => {
  const { inputs } = sharedInstallFixture();
  const candidate = renderFirstOpenSharedInstallCandidate(inputs);
  const [, cell, web] = candidate.stages;
  const actual = { platform: stageReadback(web), cell: stageReadback(cell) };
  assert.equal(renderFirstOpenSharedWithdrawal({ inputs, actual: { ...actual, platform: { ...actual.platform, state: "unknown" } } }).status,
    "STOP_UNCONFIRMED_STACK");
  assert.equal(renderFirstOpenSharedWithdrawal({ inputs, actual }).status, "WAIT_HOLD_AND_DRAIN");
  const drained = { fromTemplateSha256: web.templateSha256, newApprovalsBlocked: true, childrenRemaining: 0, ambiguitiesRemaining: 0,
    readbackSha256: fixtureProof };
  const shutdown = renderFirstOpenSharedWithdrawal({ inputs, actual, drained });
  assert.equal(shutdown.status, "REVIEW_WEB_ONLY_WITHDRAWAL");
  assert.deepEqual(shutdown.stages[0].differences.resources, { FirstOpenSharedWebDns: "Remove", FirstOpenSharedWebListenerRule: "Remove", Service: "Remove" });
  for (const name of ["FirstOpenSharedAlb", "FirstOpenSharedHttpsListener", "FirstOpenSharedControlListener", "FirstOpenPostgresDatabase",
    ...applicationSubnetNames, ...databaseSubnetNames, applicationRouteTable, databaseRouteTable, internetRoute,
    ...applicationRoutes, ...databaseRoutes, ...gatewayNames]) {
    assert.deepEqual(shutdown.stages[0].template.Resources[name], web.template.Resources[name]);
  }
  const stackName = "techlong-sandbox-tenant-appsharedfixture";
  const tenant = { state: "confirmed", stackStatus: "CREATE_COMPLETE", stackName,
    stackId: `arn:aws:cloudformation:${fixtureRegion}:${fixtureAccount}:stack/${stackName}/11111111-2222-3333-4444-555555555555`,
    templateSha256: fixtureProof, reviewedTemplateSha256: fixtureProof, readbackSha256: fixtureProof,
    logicalResources: ["TenantBusinessControlDenyRule", "TenantControlListenerRule", "TenantListenerRule",
      "TenantService", "TenantTargetGroup", "TenantTaskDefinition"],
    database: candidate.databasePlan.tenant.database, role: candidate.databasePlan.applicationRole };
  const withdrawal = renderFirstOpenSharedWithdrawal({ inputs, actual, drained, tenant });
  assert.equal(withdrawal.status, "REVIEW_TENANT_ONLY_WITHDRAWAL");
  assert.deepEqual(withdrawal.stages, []);
  assert.ok(withdrawal.retain.includes("shared-rds-instance") && withdrawal.retain.includes("shared-alb"));
  tenant.database = "techlong_control";
  assert.equal(renderFirstOpenSharedWithdrawal({ inputs, actual, drained, tenant }).status, "STOP_UNCONFIRMED_TENANT");
});

test("production tenant workload renderer pins public ALB rules, exact group, fixed Secret and dynamic one-order audience", async () => {
  const { inputs, ingress } = sharedInstallFixture({ native: "active" });
  const envId = "env_aws_sandbox_ca_central_1", cellKey = "cell-sandbox-1";
  const environment = { id: envId, key: "aws-sandbox-ca-central-1", name: "fixture", kind: "aws_sandbox", driver: "aws_ecs_cell",
    expectedAccountId: fixtureAccount, region: fixtureRegion, cellKey, baseDomain: "sandbox.techlong.cloud", status: "active",
    applyEnabled: false, policy: { budgetLimitCents: 5000, ttlSeconds: 7200, maxCells: 1, maxTenants: 1, maxTaskCount: 1,
      allowedProfiles: ["standard-v1"], allowNatGateway: false, allowInterfaceEndpoints: false, databaseEngine: "aurora-postgresql-serverless-v2",
      auroraPostgresMinimumVersion: "16.3", auroraPostgresEngineVersion: "16.14", auroraEngineMode: "provisioned", allowLimitlessDatabase: false,
      databaseMode: "tenant_database", auroraServerlessMinAcu: 0, auroraServerlessMaxAcu: 1, auroraSecondsUntilAutoPause: 300,
      allowDedicatedDatabase: false, allowMultiAzDatabase: false, allowRdsProxy: false, allowGlobalDatabase: false, logRetentionDays: 1 } };
  const seed = { appInstanceId: fixtureInstance, workspaceId: "wsp_fixture", productId: "prd_fixture", planId: "plan_fixture",
    deploymentProfileKey: "standard-v1", tenantKey: "pending_fixture", region: fixtureRegion, cellKey };
  const plan = new AwsEcsCellPlanOnlyDriver({ mode: "aws_sandbox", region: fixtureRegion, cellKey }).buildPlan(seed);
  Object.assign(plan.resources.tenant.database, await firstOnboardingExpressNames({ ...seed, environmentId: envId }));
  const resource = inputs.native.resourceBinding, publicSubnetIds = resource.cell.publicSubnetIds;
  const runtimeSecretName = "techlong/sandbox/tenant/shared-fixture/runtime/g1";
  const application = { ...resource.applicationSecret, arn: `arn:aws:secretsmanager:${fixtureRegion}:${fixtureAccount}:secret:${runtimeSecretName}-aBc123` };
  const control = resource.controlPublicKey;
  const tenantStackParameters = { ClusterName: cellKey, VpcId: ingress.vpcId, SubnetIds: publicSubnetIds.join(","),
    TaskSecurityGroupId: ingress.tenantSecurityGroupId, HttpsListenerArn: ingress.httpsListenerArn, ControlListenerArn: ingress.controlListenerArn,
    TaskExecutionRoleArn: `arn:aws:iam::${fixtureAccount}:role/TechlongSandboxTaskExecutionRole`,
    TaskRoleArn: `arn:aws:iam::${fixtureAccount}:role/TechlongSandboxTaskRole`, ControlPublicKeyValueFrom: control.arn,
    ControlIssuer: "https://techlong.cloud", CorsAllowedOrigins: "https://fixture.sandbox.techlong.cloud",
    StripePublishableKey: "pk_test_" + "x".repeat(20), StripeSuccessUrl: "https://fixture.sandbox.techlong.cloud/payment-success",
    StripeCancelUrl: "https://fixture.sandbox.techlong.cloud/payment-cancel" };
  const context = { environment, binding: { status: "active", environmentId: envId, tenantStackParameters,
    workerRoleArn: `arn:aws:iam::${fixtureAccount}:role/TechlongSandboxProvisionerRole`,
    cloudFormationRoleArn: `arn:aws:iam::${fixtureAccount}:role/TechlongSandboxCloudFormationExecutionRole` },
    appInstance: { id: fixtureInstance }, deployment: { id: fixtureDeployment, artifactRef: fixtureImage } };
  const stackInput = { deploymentId: fixtureDeployment, resourceGeneration: 1,
    externalOperation: { epoch: 1, intent: "provision", ownerDeploymentId: fixtureDeployment, operationHash: fixtureProof, marker: "tl_epoch_" + "a".repeat(24) + "_g1_e1",
      state: "active" }, plan, environment, tenantHostname: resource.selection.hostname, imageUri: fixtureImage, listenerPriority: 100,
    activeCellCount: 1, activeTenantCount: 0, requestedAt: 1_800_000_000_000, runtimeSecretRef: application.arn, runtimeSecretName };
  const pins = { application, control, persistence: { bucket: inputs.network.tenantMediaBucket, providerVariable: "IMAGE_STORAGE_PROVIDER",
    bucketVariable: "IMAGE_S3_BUCKET", verificationSha256: fixtureProof, mediaPublicBaseUrl: "https://fixture.cloudfront.net" },
    ingress, publicSubnetIds };
  const execution = "exec_" + "1".repeat(32);
  const propose = id => renderFirstOnboardingExpectation(stackInput, context, fixtureImage, undefined, undefined, pins, id);
  const a = await propose(execution), b = await propose("exec_" + "2".repeat(32));
  assert.equal(a.templateSha256, b.templateSha256);
  assert.equal(a.parameters.FirstOpenExecutionId, execution);
  assert.notEqual(a.parameters.FirstOpenExecutionId, b.parameters.FirstOpenExecutionId);
  assert.deepEqual(a.template.Parameters.FirstOpenExecutionId, { Type: "String", AllowedPattern: "^exec_[a-f0-9]{32}$" });
  const r = a.template.Resources, container = r.TenantTaskDefinition.Properties.ContainerDefinitions[0];
  assert.equal(r.TenantLogGroup, undefined);
  assert.equal(r.TenantPrivateTargetGroup, undefined);
  assert.equal(container.LogConfiguration, undefined);
  assert.deepEqual(container.Environment.find(x => x.Name === "SAAS_JWT_AUDIENCE").Value,
    { "Fn::Sub": "speedfeast-instance:${AppInstanceId}:execution:${FirstOpenExecutionId}" });
  assert.equal(container.Environment.find(x => x.Name === "SAAS_LICENSE_AUDIENCE").Value, "speedfeast-instance:" + fixtureInstance);
  assert.deepEqual(container.Secrets.find(x => x.Name === "DATABASE_URL").ValueFrom,
    { "Fn::Sub": "${TenantRuntimeSecretArn}:database_url::" + application.versionId });
  assert.equal(r.TenantService.Properties.NetworkConfiguration.AwsvpcConfiguration.AssignPublicIp, "ENABLED");
  assert.deepEqual(r.TenantService.Properties.LoadBalancers,
    [{ ContainerName: "speedfeast-backend", ContainerPort: 3000, TargetGroupArn: ref("TenantTargetGroup") }]);
  const deny = r.TenantBusinessControlDenyRule.Properties, business = r.TenantListenerRule.Properties, controlRule = r.TenantControlListenerRule.Properties;
  assert.equal(deny.Actions[0].FixedResponseConfig.StatusCode, "404");
  assert.deepEqual(deny.Conditions[1].PathPatternConfig.RegexValues, [FIRST_OPEN_SHARED_CONTROL_PATH_REGEX]);
  assert.equal(new RegExp(FIRST_OPEN_SHARED_CONTROL_PATH_REGEX).test("/API/Saas/control"), true);
  assert.equal(new RegExp(FIRST_OPEN_SHARED_CONTROL_PATH_REGEX).test("/api/saas-not-a-control-path"), false);
  assert.equal(deny.Priority < business.Priority, true);
  assert.deepEqual(business.Actions, controlRule.Actions);
  assert.deepEqual(controlRule.Conditions[1].PathPatternConfig.Values, ["/api/saas", "/api/saas/*"]);
  const { controlListenerArn: historicalListener, ...commonIngress } = ingress;
  const directIngress = { ...commonIngress, topology: "shared-private-management-v1", controlPort: 9443,
    webSecurityGroupId: "sg-abc12345" };
  assert.equal(historicalListener, tenantStackParameters.ControlListenerArn);
  const directParameters = { ...tenantStackParameters };
  delete directParameters.ControlListenerArn;
  const direct = await renderFirstOnboardingExpectation(stackInput,
    { ...context, binding: { ...context.binding, tenantStackParameters: directParameters } }, fixtureImage,
    undefined, undefined, { ...pins, ingress: directIngress }, execution);
  assert.equal(direct.template.Resources.TenantControlListenerRule, undefined);
  assert.equal(direct.template.Parameters.ControlListenerArn, undefined);
  assert.equal(direct.template.Rules?.DistinctBusinessAndControlListeners, undefined);
  const directContainer = direct.template.Resources.TenantTaskDefinition.Properties.ContainerDefinitions[0];
  assert.deepEqual(directContainer.PortMappings.map(item => item.ContainerPort), [3000, 9443]);
  assert.deepEqual(directContainer.Environment.filter(item => item.Name.startsWith("TECHLONG_SAAS_CONTROL_TLS_")), [
    { Name: "TECHLONG_SAAS_CONTROL_TLS_PORT", Value: "9443" }, { Name: "TECHLONG_SAAS_CONTROL_TLS_NAME", Value: ref("TenantHostname") },
  ]);
  assert.equal(directContainer.Environment.some(item => item.Name.includes("MTLS")), false);
  assert.deepEqual(directContainer.Secrets.find(item => item.Name === "HMAC_SECRET_KEY").ValueFrom,
    { "Fn::Sub": "${TenantRuntimeSecretArn}:hmac_secret_key::" + application.versionId });
  assert.deepEqual(directContainer.Secrets.filter(item => item.Name.startsWith("TECHLONG_SAAS_CONTROL_TLS_")), [
    { Name: "TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE", ValueFrom: { "Fn::Sub": "${TenantRuntimeSecretArn}:management_tls_certificate::" + application.versionId } },
    { Name: "TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY", ValueFrom: { "Fn::Sub": "${TenantRuntimeSecretArn}:management_tls_private_key::" + application.versionId } },
  ]);
  assert.deepEqual(direct.template.Resources.TenantBusinessControlDenyRule, r.TenantBusinessControlDenyRule);
  const { FIRST_OPEN_SHARED_TENANT_BUCKET, sharedTenantObjectPrefix } = await import("../lib/deployments/execution/first-open-shared-media.mjs");
  const { SHARED_TENANT_MEDIA_POLICY_NAME, sharedTenantMediaTaskPolicy, sharedTenantMediaTaskRoleArn, sharedTenantMediaTaskTrustPolicy,
    verifySharedTenantMediaRoleObservation } = await import("../lib/deployments/execution/first-open-shared-media-access.ts");
  const appInstanceId = "app_" + "b".repeat(32);
  const scopedSeed = { ...seed, appInstanceId };
  const scopedPlan = new AwsEcsCellPlanOnlyDriver({ mode: "aws_sandbox", region: fixtureRegion, cellKey }).buildPlan(scopedSeed);
  Object.assign(scopedPlan.resources.tenant.database, await firstOnboardingExpressNames({ ...scopedSeed, environmentId: envId }));
  const roleArn = sharedTenantMediaTaskRoleArn(appInstanceId), keyPrefix = sharedTenantObjectPrefix(appInstanceId);
  const observed = { roleArn, roleId: "AROA" + "B".repeat(17), trustPolicy: sharedTenantMediaTaskTrustPolicy(),
    inlinePolicy: sharedTenantMediaTaskPolicy(appInstanceId), inlinePolicyNames: [SHARED_TENANT_MEDIA_POLICY_NAME], attachedPolicyArns: [] };
  const mediaAccess = await verifySharedTenantMediaRoleObservation(appInstanceId, observed);
  const scopedPersistence = { ...pins.persistence, bucket: FIRST_OPEN_SHARED_TENANT_BUCKET, keyPrefix, mediaAccess };
  const renderScoped = persistence => renderFirstOnboardingExpectation({ ...stackInput, plan: scopedPlan },
    { ...context, appInstance: { id: appInstanceId } }, fixtureImage, undefined, undefined, { ...pins, persistence }, execution);
  const scoped = await renderScoped(scopedPersistence);
  assert.equal(scoped.parameters.TaskRoleArn, roleArn);
  assert.deepEqual(scoped.template.Parameters.TaskRoleArn.AllowedValues, [roleArn]);
  assert.equal(scoped.template.Resources.TenantTaskDefinition.Properties.ContainerDefinitions[0].Environment
    .find(row => row.Name === "IMAGE_S3_KEY_PREFIX").Value, keyPrefix);
  await assert.rejects(() => renderScoped({ ...scopedPersistence, mediaAccess: undefined }), /FIRST_OPEN_MEDIA_ROLE_EVIDENCE/);
  await assert.rejects(() => renderScoped({ ...scopedPersistence, mediaAccess: { ...mediaAccess, policyDocumentSha256: "0".repeat(64) } }),
    /FIRST_OPEN_MEDIA_POLICY_SCOPE/);
  await assert.rejects(() => verifySharedTenantMediaRoleObservation(appInstanceId, { ...observed,
    attachedPolicyArns: ["arn:aws:iam::aws:policy/AmazonS3FullAccess"] }), /FIRST_OPEN_MEDIA_ROLE_READBACK_SCOPE/);
  await assert.rejects(() => propose(undefined), /ECS_FIRST_OPEN_SHARED_CONTROL_AUDIENCE/);
  context.binding.tenantStackParameters.TaskSecurityGroupId = ingress.albSecurityGroupId;
  await assert.rejects(() => propose(execution), /ECS_FIRST_OPEN_SHARED_STACK_BINDING/);
});
