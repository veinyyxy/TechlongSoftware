import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hash } from "../ops/temporary-idle/environment-cfn.mjs";
import { COST_CONTROL_SCOPE_V1 } from "../lib/deployments/execution/sandbox-cost-controls-v1.ts";
import { awsSandboxTenantStackName } from "../lib/deployments/cloudformation/tenant-stack.ts";
import {
  renderFirstOpenWebAnchorCandidate, renderFirstOpenWebInstallCandidate, renderFirstOpenWebWithdrawal, WEB_INSTALL_STACKS,
} from "../ops/aws-sandbox/first-open-web-install-candidate.mjs";
import { readFirstOpenWebChildBinding } from "../ops/platform-hosting-v1/first-open-task-identity.ts";
import { readFirstOpenWebChildResourceBinding } from "../ops/platform-hosting-v1/first-open-resources-binding.ts";

const sealed = name => readFileSync(new URL(`../outputs/t42-i4-network-completion/stacks/${name}.template.json`, import.meta.url));
const historical = name => readFileSync(new URL(`../ops/deployment-baseline/${name}.template.json`, import.meta.url));
const basis = {
  platform: sealed("platform-original"), cell: sealed("cell-original"),
  platformNetwork: sealed("p2-platform-anchor"), cellNetwork: sealed("c1-cell-path"),
  publicPlatform: historical("platform-idle-convergence"), publicCell: historical("cell-reattach-draft"),
};
const account = "402010193138";
const region = "ca-central-1";
const group = "sg-01000001";
const tenantApiGroup = "sg-0df75af0d0661492a";
const platformVpc = "vpc-011dab69fff93972b";
const cellVpc = "vpc-0136b6ba92a72cbf9";
const proofSha256 = "a".repeat(64);
const gatewayProof = "b".repeat(64);
const controlDatabase = "techlong_control";
const controlHost = `techlong-sandbox-control-pg16.abcdef.${region}.rds.amazonaws.com`;
const tenantHost = `techlong-sandbox-tenant-pg16.abcdef.${region}.rds.amazonaws.com`;
const endpoint = "https://vpce-1234567890abcdef0-aabbccdd.route53.us-east-1.vpce.amazonaws.com";
const arn = service => `arn:aws:${service}:${region}:${account}:`;
const secret = name => ({ arn: arn("secretsmanager") + `secret:techlong/sandbox/fixture/${name}-abc123`,
  versionId: "1234567890".repeat(4) });
const login = (name, role) => ({ ...secret(name), role, jsonKey: "database_url" });
const privateSubnet = (id, vpcId, i) => ({ id, vpcId, availabilityZone: ["ca-central-1a", "ca-central-1b"][i],
  routeTableId: vpcId === platformVpc ? "rtb-11111111" : "rtb-22222222",
  mapPublicIpOnLaunch: false, ipv4DefaultRoutePresent: false, ipv6DefaultRoutePresent: false });
const destination = (groupId, vpcId) => ({ groupId, vpcId, proofSha256, privatePath: true });

function fixture() {
  const network = {
    web: { vpcId: platformVpc, securityGroupId: group, securityGroupOwner: WEB_INSTALL_STACKS.platform,
      securityGroupLogicalId: "FirstOpenPlatformWebSecurityGroup", assignPublicIp: false, ipv4DefaultRoutePresent: false,
      ipv6DefaultRoutePresent: false, otherTransitRoutePresent: false, routeTableId: "rtb-11111111", proofSha256,
      subnets: ["subnet-11111111", "subnet-22222222"].map((id, i) =>
        ({ ...privateSubnet(id, platformVpc, i), cidr: ["172.31.48.0/27", "172.31.48.32/27"][i] })) },
    tenantApiGroupId: tenantApiGroup,
    tenantSubnets: ["subnet-33333333", "subnet-44444444"],
    peeringConnectionId: "pcx-01234567",
    interfaceEndpoints: ["ecr.api", "ecr.dkr", "secretsmanager", "ecs", "sts", "cloudformation", "elasticloadbalancing", "rds"]
      .map((service, i) => ({ service, endpointId: "vpce-1111111" + i, groupId: "sg-44444444", vpcId: platformVpc,
        privateDns: true, proofSha256 })),
    gatewayEndpoints: ["s3", "dynamodb"].map((service, i) => ({ service, endpointId: "vpce-2222222" + i,
      prefixListId: "pl-3333333" + i, routeTableId: "rtb-11111111", proofSha256: gatewayProof })),
    route53: { ...destination("sg-01000002", platformVpc), endpoint },
    rds: { control: { ...destination("sg-01000003", platformVpc), host: controlHost },
      tenant: { ...destination("sg-01000004", cellVpc), host: tenantHost } },
    cellLoadBalancer: destination("sg-01000005", cellVpc),
    stripe: { ...destination("sg-01000006", platformVpc), host: "api.stripe.com", port: 443, endpointId: "vpce-55555555",
      privateDns: true, tlsPassthrough: true, genericProxy: false, exclusiveStripe: true },
    githubDenyProofSha256: proofSha256,
  };
  const resource = {
    instanceClass: "db.t4g.micro", storageGiB: 20, backupRetentionDays: 1, multiAz: false,
    kmsKeyArn: arn("kms") + "key/11111111-2222-3333-4444-555555555555",
  };
  const databases = { reviewSha256: proofSha256, tenantApiGroupId: tenantApiGroup,
    control: { ...resource, databaseName: controlDatabase, subnets: network.web.subnets },
    tenant: { ...resource, databaseName: "tenant_fixture_db", subnets: network.tenantSubnets.map((id, i) => privateSubnet(id, cellVpc, i)) } };
  const window = { notBefore: 1_800_000_000_000, writeBefore: 1_800_000_300_000 };
  const instanceId = "app_fixture";
  const selection = { instanceId, hostname: "fixture.sandbox.techlong.cloud", workspaceId: "wsp_fixture",
    jobId: "job_" + "1".repeat(24), releaseId: "release_" + "2".repeat(32), reviewSha256: proofSha256 };
  const elb = arn("elasticloadbalancing");
  const alb = (name, id) => ({
    albArn: `${elb}loadbalancer/app/${name}/${id}`,
    dnsName: `${name}.${region}.elb.amazonaws.com`,
    httpsListenerArn: `${elb}listener/app/${name}/${id}/1111111111111111`,
  });
  const publicAlb = alb("public-fixture", "aaaaaaaaaaaaaaaa");
  const internalAlb = alb("internal-fixture", "bbbbbbbbbbbbbbbb");
  Object.assign(network.cellLoadBalancer, { albArn: internalAlb.albArn, dnsName: internalAlb.dnsName });
  const artifactRef = `${account}.dkr.ecr.${region}.amazonaws.com/techlong-sandbox-speedfeast@sha256:${proofSha256}`;
  const pin = { version: "techlong/ecs-first-open-resources/v2", selection,
    settings: { dnsTarget: publicAlb.dnsName, writeBefore: window.writeBefore },
    scope: { appInstanceId: instanceId, deploymentId: "dep_fixture", artifactRef },
    management: { target: { host: tenantHost }, managementSecret: secret("tenant-management"),
      baselineVersions: { archive: "archive-v1", manifest: "manifest-v1" },
      fence: { resourceFence: { identity: { appInstanceId: instanceId, cellKey: "cell-sandbox-1", stableIdentityHash: proofSha256 } } } },
    inspector: {
      stackName: awsSandboxTenantStackName(instanceId), route53Endpoint: endpoint, readSecret: secret("tenant-inspector"),
      tenant: { dbInstanceIdentifier: "techlong-sandbox-tenant-pg16", host: tenantHost },
      ingress: { ...internalAlb, controlListenerArn: `${elb}listener/app/internal-fixture/bbbbbbbbbbbbbbbb/2222222222222222`,
        vpcId: cellVpc, clusterArn: arn("ecs") + "cluster/techlong-sandbox-cell", public: { ...publicAlb, canonicalHostedZoneId: "ZFIXTURE" } },
      sampling: { platformStackId: WEB_INSTALL_STACKS.platform, cellStackId: WEB_INSTALL_STACKS.cell,
        hostedZoneId: "ZFIXTURE", persistence: { bucket: "fixture-private-media" } },
    },
    cell: { privateSubnetIds: network.tenantSubnets, cleanup: {} },
    ownershipTableArn: COST_CONTROL_SCOPE_V1.tableArn,
    applicationSecret: secret("tenant-app"), controlPublicKey: secret("control-public-key"),
    control: { credentials: secret("control-signing") },
  };
  const logins = {
    web: login("web-db", "techlong_platform_web_acceptance_v1"),
    worker: login("worker-db", "techlong_saas_first_open_writer"),
    inspector: login("inspector-db", "techlong_saas_first_open_reader"),
    stripeWebhook: login("webhook-db", "techlong_sandbox_first_purchase_webhook"),
  };
  const native = {
    enableOpening: true, resourceBinding: pin, window,
    release: { sourceCommit: "c".repeat(40), image: `${account}.dkr.ecr.${region}.amazonaws.com/techlong-sandbox-platform-web@sha256:${proofSha256}`,
      ecrReadbackSha256: proofSha256 },
    control: { host: controlHost, database: controlDatabase, logins },
    evidence: { migration0014ReadbackSha256: proofSha256, databaseSwitchSha256: proofSha256,
      strippedLegacySourcesSha256: proofSha256, deploymentReviewSha256: proofSha256, secretBindingsSha256: hash(logins),
      webExecutionEffectivePolicySha256: proofSha256, tenantExecutionEffectivePolicySha256: proofSha256 },
  };
  const trial = { privateCellIngress: true, privateCellIngressReviewSha256: proofSha256, restorePlatformWeb: true,
    webDesiredCount: 1, webEdgeReviewSha256: proofSha256, restorePublicCell: true, cellEdgeReviewSha256: proofSha256 };
  const networkEvidenceSha256 = hash(network);
  const stagedCell = renderFirstOpenWebInstallCandidate({
    basis, network, networkEvidenceSha256, databases, trial: { ...trial, restorePlatformWeb: false },
  }).stages.at(-1);
  pin.cell.templateSha256 = stagedCell.templateSha256;
  return { basis, network, networkEvidenceSha256, databases, native, trial };
}

function taskInfo(step) {
  const task = step.template.Resources.TaskDefinition.Properties;
  const container = task.ContainerDefinitions[0];
  return { task, container, env: Object.fromEntries(container.Environment.map(({ Name, Value }) => [Name, Value])) };
}

test("only sealed originals and previously reviewed subnet/peering pieces enter the stopped platform anchor", () => {
  const step = renderFirstOpenWebAnchorCandidate({ basis });
  const { Resources, Outputs } = step.template;
  assert.deepEqual(Resources.TaskDefinition, JSON.parse(basis.platform).Resources.TaskDefinition);
  assert.deepEqual(Resources.TaskSecurityGroup, JSON.parse(basis.platform).Resources.TaskSecurityGroup);
  assert.equal(Resources.FirstOpenPlatformWebSecurityGroup.Properties.VpcId, platformVpc);
  assert.equal(Outputs.FirstOpenPlatformWebSecurityGroupId.Value.Ref, "FirstOpenPlatformWebSecurityGroup");
  assert.equal(Resources.FirstOpenPrivatePeerRoute.Properties.DestinationCidrBlock, "10.88.2.0/26");
  assert.equal(Resources.Service, undefined);
  assert.equal(Resources.FirstOpenPlatformTaskSecurityGroup, undefined);
  assert.throws(() => renderFirstOpenWebAnchorCandidate({ basis: { ...basis, platform: Buffer.concat([basis.platform, Buffer.from(" ")]) } }),
    /WEB_INSTALL_SEALED_TEMPLATE_platform/);
});

test("without paid-restore choices the Cell candidate leaves both ALBs, public alias and Web gainful stage absent", () => {
  const { basis, network, networkEvidenceSha256 } = fixture();
  const plan = renderFirstOpenWebInstallCandidate({ basis, network, networkEvidenceSha256 });
  assert.equal(plan.installationAuthorized, false);
  assert.equal(plan.stages.some(step => step.template.Resources.Service), false);
  const cell = plan.stages.find(step => step.side === "cell");
  assert.equal(cell.template.Resources.FirstOpenPrivatePeerRoute.Properties.DestinationCidrBlock, "172.31.48.0/26");
  assert.equal(cell.template.Resources.CellLoadBalancer, undefined);
  assert.equal(cell.template.Resources.FirstOpenPrivateAlb, undefined);
  assert.deepEqual(cell.template.Resources.PublicDefaultRoute, JSON.parse(basis.cell).Resources.PublicDefaultRoute);
});

test("the conditional native Web task uses reviewed private placement, pinned bindings and distinct fixed credentials", () => {
  const input = fixture();
  const plan = renderFirstOpenWebInstallCandidate(input);
  const final = plan.stages.at(-1);
  const { task, container, env } = taskInfo(final);
  const platform = final.template.Resources;
  const cell = plan.stages.filter(step => step.side === "cell").at(-1).template.Resources;
  const sources = resources => Object.values(resources).filter(row => row.Type === "AWS::EC2::SecurityGroupIngress" &&
    row.Properties.FromPort === 5432).map(row => row.Properties.SourceSecurityGroupId);
  assert.deepEqual(sources(platform), [group]);
  assert.deepEqual(sources(cell), [tenantApiGroup, group]);
  assert.deepEqual(platform.Service.Properties.NetworkConfiguration.AwsvpcConfiguration,
    { AssignPublicIp: "DISABLED", SecurityGroups: [{ Ref: "FirstOpenPlatformWebSecurityGroup" }],
      Subnets: [{ Ref: "FirstOpenPrivateSubnetA" }, { Ref: "FirstOpenPrivateSubnetB" }] });
  assert.deepEqual(container.Command, ["node", "ops/platform-hosting-v1/start.mjs"]);
  assert.equal(container.LogConfiguration, undefined);
  assert.equal(platform.LogGroup.Type, "AWS::Logs::LogGroup");
  assert.deepEqual(task.TaskRoleArn, { "Fn::GetAtt": ["FirstOpenWebTaskRole", "Arn"] });
  assert.equal(env.TECHLONG_SANDBOX_FIRST_PURCHASE, "true");
  assert.equal(env.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED, "true");
  assert.equal(readFirstOpenWebChildBinding(env).writeDbRole, "techlong_saas_first_open_writer");
  assert.deepEqual(readFirstOpenWebChildResourceBinding(env, input.native.resourceBinding.selection), input.native.resourceBinding);
  assert.equal(container.Secrets.some(({ Name }) => Name === "DATABASE_URL" || Name.includes("MIGRATOR")), false);
  assert.equal(container.Secrets.filter(({ Name }) => Name.endsWith("_RDS_URL") || Name.endsWith("_WEBHOOK_DB")).length, 4);
  assert.ok(container.Secrets.every(({ ValueFrom }) => /::[A-Za-z0-9-]{32,64}$/.test(ValueFrom)));
  assert.equal(Object.values(platform).filter(r => r.Type === "AWS::ECS::TaskDefinition").length, 1);
  assert.equal(Object.values(platform).some(r => r.Type.startsWith("AWS::Lambda::")), false);
  for (const rule of platform.FirstOpenPlatformWebSecurityGroup.Properties.SecurityGroupEgress) {
    assert.ok(rule.DestinationSecurityGroupId || rule.DestinationPrefixListId);
    assert.ok([443, 8443, 5432].includes(rule.FromPort));
  }
  assert.equal(cell.ControlMtlsListener, undefined);
  assert.equal(cell.BusinessHttpsListener.Type, "AWS::ElasticLoadBalancingV2::Listener");
});

test("a tampered egress source, generic Stripe relay, changed endpoint, shared DB role or unapproved restore cannot render", () => {
  for (const [modify, failure] of [
    [x => { x.network.web.securityGroupId = tenantApiGroup; }, /WEB_HOST_LOCATION/],
    [x => { x.network.web.ipv4DefaultRoutePresent = true; }, /WEB_HOST_LOCATION/],
    [x => { x.network.stripe.exclusiveStripe = false; }, /STRIPE_AND_PRIVATE_PATH/],
    [x => { x.network.route53.endpoint = "https://github.com"; }, /STRIPE_AND_PRIVATE_PATH/],
    [x => { x.native.resourceBinding.cell.templateSha256 = "0".repeat(64); }, /ORDER_NETWORK_SCOPE/],
    [x => { x.native.resourceBinding.management.target.password = "fixture"; }, /UNEXPECTED_LITERAL_CREDENTIAL/],
    [x => { x.native.control.logins.web.role = x.native.control.logins.worker.role; }, /NATIVE_DATABASE_ROLES/],
    [x => { delete x.trial.webEdgeReviewSha256; }, /WEB_EDGE_REVIEW/],
    [x => { x.native.evidence.migration0014ReadbackSha256 = "unknown"; }, /NATIVE_CUTOVER_EVIDENCE/],
  ]) {
    const input = fixture();
    modify(input);
    input.networkEvidenceSha256 = hash(input.network);
    input.native.evidence.secretBindingsSha256 = hash(input.native.control.logins);
    assert.throws(() => renderFirstOpenWebInstallCandidate(input), failure);
  }
});

test("shared Web runtime policy scopes writes, separates execution retrieval and records read-only IAM exceptions", () => {
  const input = fixture();
  const { iam } = renderFirstOpenWebInstallCandidate(input);
  const runtimePolicy = iam.sharedWebTask.policyDocument.Statement;
  const find = sid => runtimePolicy.find(x => x.Sid === sid);
  assert.equal(find("CreateReviewedTenantStack").Resource, arn("cloudformation") + "stack/techlong-sandbox-tenant-appfixture/*");
  assert.equal(find("PassOnlyTenantCloudFormationRole").Condition.StringEquals["iam:PassedToService"], "cloudformation.amazonaws.com");
  assert.deepEqual(find("ReadOrClaimExactEpoch").Condition["ForAllValues:StringEquals"]["dynamodb:LeadingKeys"], ["tenant:" + proofSha256]);
  assert.ok(runtimePolicy.filter(x => x.Action === "s3:GetObjectVersion").every(x => x.Condition.StringEquals["s3:VersionId"]));
  assert.deepEqual(runtimePolicy.filter(x => x.Resource === "*" && x.Effect === "Allow").map(x => x.Sid),
    ["ListTasksInReviewedCell", "RegionalMetadataWithoutResourceFilter"]);
  assert.deepEqual(runtimePolicy.filter(x => x.Effect === "Deny").map(x => x.Sid), ["CloseBeforeApprovedWindow", "CloseAfterApprovedWindow"]);
  assert.equal(runtimePolicy.some(x => JSON.stringify(x.Action).match(/RunTask|lambda:|UpdateStack|DeleteStack|sts:AssumeRole|ecr:GetAuthorizationToken/)), false);
  const webRetrieval = iam.webExecution.policyDocument.Statement;
  const tenantRetrieval = iam.tenantExecution.policyDocument.Statement;
  assert.ok(webRetrieval.some(x => x.Resource === input.native.control.logins.stripeWebhook.arn));
  assert.ok(tenantRetrieval.some(x => x.Resource === input.native.resourceBinding.applicationSecret.arn));
  assert.ok(runtimePolicy.some(x => x.Action === "secretsmanager:GetSecretValue" &&
    x.Resource === input.native.resourceBinding.applicationSecret.arn &&
    x.Condition.StringEquals["secretsmanager:VersionId"] === input.native.resourceBinding.applicationSecret.versionId));
  assert.equal(runtimePolicy.some(x => x.Resource === input.native.control.logins.web.arn), false);
  assert.equal(tenantRetrieval.some(x => x.Resource === input.native.resourceBinding.management.managementSecret.arn), false);
  assert.ok(JSON.stringify(iam.sharedWebTask.policyDocument).length <= 10_240);
});

function ack(stage) {
  return { state: "confirmed", stackStatus: "UPDATE_COMPLETE", stage: stage.name, stackId: stage.stackId,
    templateSha256: stage.templateSha256, bindingsSha256: stage.bindingsSha256, readbackSha256: proofSha256,
    changeSetArn: arn("cloudformation") + "changeSet/fixture/11111111-2222-3333-4444-555555555555" };
}

test("withdrawal stops on unknown ACK and requires admission hold, drain and readback before removing dependencies", () => {
  const inputs = fixture();
  const plan = renderFirstOpenWebInstallCandidate(inputs);
  const platform = plan.stages.at(-1);
  const cell = plan.stages.filter(step => step.side === "cell").at(-1);
  const actual = { platform: ack(platform), cell: ack(cell) };
  assert.equal(renderFirstOpenWebWithdrawal({ inputs, actual: { ...actual, cell: { state: "unknown" } } }).status, "STOP_UNCONFIRMED_STACK");
  assert.equal(renderFirstOpenWebWithdrawal({ inputs, actual }).status, "WAIT_HOLD_AND_DRAIN");
  const drained = { fromTemplateSha256: platform.templateSha256, newApprovalsBlocked: true, childrenRemaining: 0,
    ambiguitiesRemaining: 0, readbackSha256: proofSha256 };
  const pending = renderFirstOpenWebWithdrawal({ inputs, actual, drained });
  assert.equal(pending.status, "WAIT_EDGE_DEPENDENCY_READBACK");
  assert.equal(taskInfo(pending.stages[0]).env.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED, "false");
  assert.ok(pending.stages.at(-1).template.Resources.FirstOpenWebTaskRole);
  const exit = renderFirstOpenWebWithdrawal({ inputs, actual, drained, detach: { fromTemplateSha256: pending.stages.at(-1).templateSha256,
    webTasksRemaining: 0, cellListenerDependents: 0, readbackSha256: proofSha256 } });
  assert.equal(exit.status, "REVIEW_WITHDRAWAL_DIFF");
  assert.deepEqual(exit.stages.map(x => x.name), ["withdraw-disable-new-launch", "withdraw-stop-web-edge",
    "withdraw-owned-cell-edge", "withdraw-final-web-relock"]);
  for (const step of exit.stages) {
    const resources = step.template.Resources;
    for (const id of ["FirstOpenPostgresDatabase", "FirstOpenPostgresSubnetGroup", "FirstOpenPostgresSecurityGroup", "FirstOpenPostgresParameters"]) {
      assert.equal(resources[id].DeletionPolicy, "Retain");
    }
    assert.ok(resources.FirstOpenPrivatePeerRoute);
  }
  const closed = exit.stages.at(-1);
  assert.equal(closed.template.Resources.Service, undefined);
  assert.equal(closed.template.Resources.FirstOpenWebTaskRole, undefined);
  assert.ok(taskInfo(closed).container.Secrets.some(x => x.Name === "TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB"));
  assert.equal(taskInfo(closed).container.Secrets.some(x => x.Name === "DATABASE_URL"), false);
  assert.equal(exit.stages[2].template.Resources.FirstOpenPrivateAlb, undefined);
  assert.equal(exit.stages[2].template.Resources.CellLoadBalancer, undefined);
});
