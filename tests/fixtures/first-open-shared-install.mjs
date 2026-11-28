import { readFileSync } from "node:fs";
import { hash } from "../../ops/temporary-idle/environment-cfn.mjs";
import { renderFirstOpenSharedInstallCandidate } from "../../ops/aws-sandbox/first-open-shared-install-candidate.mjs";
import { WEB_INSTALL_STACKS } from "../../ops/aws-sandbox/first-open-web-install-candidate.mjs";
import { sharedRdsTenantNames, FIRST_OPEN_SHARED_RDS_INSTANCE_ID } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { COST_CONTROL_SCOPE_V1 } from "../../lib/deployments/execution/sandbox-cost-controls-v1.ts";
import { awsSandboxTenantStackName } from "../../lib/deployments/cloudformation/tenant-stack.ts";

const original = name => readFileSync(new URL(`../../outputs/t42-i4-network-completion/stacks/${name}-original.template.json`, import.meta.url));
export const fixtureAccount = "402010193138";
export const fixtureRegion = "ca-central-1";
export const fixtureProof = "a".repeat(64);
export const fixtureInstance = "app_sharedfixture";
export const fixtureDeployment = "dep_sharedfixture";
export const fixtureImage = `${fixtureAccount}.dkr.ecr.${fixtureRegion}.amazonaws.com/techlong-sandbox-speedfeast@sha256:${fixtureProof}`;
const secret = name => ({ arn: `arn:aws:secretsmanager:${fixtureRegion}:${fixtureAccount}:secret:techlong/sandbox/fixture/${name}-aBc123`,
  versionId: "3".repeat(32) });
const login = (key, role) => ({ ...secret(key), role, jsonKey: "database_url" });

export function sharedInstallFixture({ native = "disabled" } = {}) {
  const vpcId = "vpc-12345678";
  const internetGatewayId = "igw-12345678";
  const mainRouteTableId = "rtb-11111111";
  const existingSubnets = [
    { id: "subnet-11111111", availabilityZone: "ca-central-1a", cidrBlock: "172.31.16.0/20", routeTableId: mainRouteTableId },
    { id: "subnet-22222222", availabilityZone: "ca-central-1b", cidrBlock: "172.31.0.0/20", routeTableId: mainRouteTableId },
    { id: "subnet-33333333", availabilityZone: "ca-central-1d", cidrBlock: "172.31.32.0/20", routeTableId: mainRouteTableId },
  ];
  const publicSubnets = [
    { availabilityZone: "ca-central-1a", cidrBlock: "172.31.48.0/26" },
    { availabilityZone: "ca-central-1b", cidrBlock: "172.31.48.64/26" },
  ];
  const databaseSubnets = [
    { availabilityZone: "ca-central-1a", cidrBlock: "172.31.48.128/27" },
    { availabilityZone: "ca-central-1b", cidrBlock: "172.31.48.160/27" },
  ];
  const gateway = service => ({ mode: "add", vpcId, serviceName: `com.amazonaws.${fixtureRegion}.${service}`,
    readbackSha256: fixtureProof, exactEndpointAbsent: true });
  const network = { vpcId, vpcCidr: "172.31.0.0/16", internetGatewayId, mainRouteTableId, existingSubnets,
    publicSubnets, databaseSubnets, dnsSupport: true, dnsHostnames: true,
    tenantMediaBucket: "fixture-tenant-media-private",
    gatewayEndpoints: { s3: gateway("s3"), dynamodb: gateway("dynamodb") } };
  const elb = `arn:aws:elasticloadbalancing:${fixtureRegion}:${fixtureAccount}:`;
  const edge = { certificateArn: `arn:aws:acm:${fixtureRegion}:${fixtureAccount}:certificate/11111111-2222-3333-4444-555555555555`,
    certificateStatus: "ISSUED", certificateNames: ["*.sandbox.techlong.cloud"], hostedZoneId: "ZFIXTURE001",
    trustStoreArn: elb + "truststore/fixture-shared/aaaaaaaaaaaaaaaa", evidenceSha256: fixtureProof };
  const stableIdentityHash = "e".repeat(64);
  const names = sharedRdsTenantNames(stableIdentityHash);
  const tenantIdentity = { appInstanceId: fixtureInstance, cellKey: "cell-sandbox-1", stableIdentityHash,
    databaseName: names.database, roleName: names.applicationRole };
  const inputs = { basis: { platform: original("platform"), cell: original("cell") }, network, networkEvidenceSha256: hash(network), edge,
    databases: { tenantIdentity, kmsKeyArn: `arn:aws:kms:${fixtureRegion}:${fixtureAccount}:key/11111111-2222-3333-4444-555555555555` },
    handoff: { ownersAndDependentsReviewed: true, evidenceSha256: fixtureProof } };
  const path = "app/techlong-sandbox-shared-v1/1111111111111111";
  const ingress = { topology: "shared-public-v1", albArn: elb + "loadbalancer/" + path,
    dnsName: `techlong-sandbox-shared-v1-1234567890.${fixtureRegion}.elb.amazonaws.com`, canonicalHostedZoneId: "ZFIXTUREALB",
    httpsListenerArn: elb + "listener/" + path + "/2222222222222222", controlListenerArn: elb + "listener/" + path + "/3333333333333333",
    vpcId, clusterArn: `arn:aws:ecs:${fixtureRegion}:${fixtureAccount}:cluster/cell-sandbox-1`,
    albSecurityGroupId: "sg-11111111", tenantSecurityGroupId: "sg-22222222",
    webTargetGroupArn: elb + "targetgroup/fixture-web/4444444444444444" };
  if (native === "none") return { inputs, ingress };
  const [platform, cell] = renderFirstOpenSharedInstallCandidate(inputs).stages;
  const reviewedPublicSubnets = [
    { id: "subnet-44444444", logicalId: "FirstOpenSharedApplicationSubnetA" },
    { id: "subnet-55555555", logicalId: "FirstOpenSharedApplicationSubnetB" },
  ];
  const host = `${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}.abcdef.${fixtureRegion}.rds.amazonaws.com`;
  const dbiResourceId = "db-" + "A".repeat(24);
  const logins = {
    web: login("web-login", "techlong_platform_web_acceptance_v1"),
    writer: login("writer-login", "techlong_saas_first_open_writer"),
    reader: login("reader-login", "techlong_saas_first_open_reader"),
    stripe: login("stripe-login", "techlong_sandbox_first_purchase_webhook"),
  };
  inputs.native = {
    enableOpening: native === "active",
    release: { image: fixtureImage.replace("techlong-sandbox-speedfeast@", "techlong-sandbox-platform-web@"), sourceCommit: "a".repeat(40),
      ecrReadbackSha256: fixtureProof },
    control: { host, database: "techlong_control", logins },
    reviewed: { platformTemplateSha256: platform.runtimeTemplateSha256, cellTemplateSha256: cell.runtimeTemplateSha256,
      readbackSha256: fixtureProof, rdsHost: host, rdsResourceId: dbiResourceId, rdsInstanceIdentifier: FIRST_OPEN_SHARED_RDS_INSTANCE_ID, ingress,
      publicSubnets: reviewedPublicSubnets, tenantListenerSlotsUnoccupiedSha256: fixtureProof },
    evidence: { databaseSwitchSha256: fixtureProof, migration0014ReadbackSha256: fixtureProof,
      webExecutionEffectivePolicySha256: fixtureProof, secretBindingsSha256: hash(logins), deploymentReviewSha256: fixtureProof,
      strippedLegacySourcesSha256: fixtureProof, tenantExecutionEffectivePolicySha256: fixtureProof },
  };
  if (native === "active") {
    const publicSubnetIds = reviewedPublicSubnets.map(subnet => subnet.id);
    const window = { notBefore: 1_800_000_000_000, writeBefore: 1_800_000_300_000 };
    const target = { host, dbInstanceIdentifier: FIRST_OPEN_SHARED_RDS_INSTANCE_ID, database: names.database, dbiResourceId };
    inputs.native.window = window;
    inputs.native.reviewed.tenantAlias = { name: "fixture.sandbox.techlong.cloud.", type: "A", hostedZoneId: edge.hostedZoneId,
      canonicalHostedZoneId: ingress.canonicalHostedZoneId, target: ingress.dnsName, readbackSha256: fixtureProof };
    inputs.native.resourceBinding = {
      version: "techlong/ecs-first-open-resources/v3",
      selection: { instanceId: fixtureInstance, jobId: "job_" + "a".repeat(24), workspaceId: "wsp_fixture",
        releaseId: "release_" + "3".repeat(32), reviewSha256: fixtureProof, hostname: "fixture.sandbox.techlong.cloud" },
      settings: { dnsTarget: ingress.dnsName, writeBefore: window.writeBefore },
      scope: { appInstanceId: fixtureInstance, deploymentId: fixtureDeployment, artifactRef: fixtureImage },
      management: { target, managementSecret: secret("tenant-management"), fence: { resourceFence: { identity: tenantIdentity } },
        baselineVersions: { archive: "archive-v1", manifest: "manifest-v1" } },
      inspector: { stackName: awsSandboxTenantStackName(fixtureInstance), tenant: target, ingress, readSecret: secret("tenant-inspector"),
        route53Endpoint: "https://route53.amazonaws.com", sampling: { platformStackId: WEB_INSTALL_STACKS.platform,
          cellStackId: WEB_INSTALL_STACKS.cell, hostedZoneId: edge.hostedZoneId, persistence: { bucket: network.tenantMediaBucket } } },
      ownershipTableArn: COST_CONTROL_SCOPE_V1.tableArn, cell: { publicSubnetIds, templateSha256: cell.runtimeTemplateSha256, cleanup: {} },
      applicationSecret: secret("tenant-app"), controlPublicKey: secret("control-public"),
      control: { credentials: secret("control-signing") },
    };
  }
  return { inputs, ingress };
}
