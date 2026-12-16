import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { rootCertificates } from "node:tls";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { awsSandboxTenantStackName } from "../lib/deployments/cloudformation/tenant-stack.ts";
import { FIRST_OPEN_SHARED_CONTROL_PATH_REGEX, FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT } from "../lib/deployments/execution/first-open-tenant-network.ts";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, sharedRdsTenantNamesFromMarker } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { bindFirstOpenRdsCell, directCellOutputParameters, sharedCellOutputParameters } from "../ops/platform-hosting-v1/first-open-rds-cell.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "../ops/platform-hosting-v1/first-open-https-scope.ts";
import { sha256Hex } from "../lib/deployments/execution/hash.ts";
import { FIRST_OPEN_SHARED_TENANT_BUCKET, FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT, FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT,
  sharedTenantObjectPrefix } from "../lib/deployments/execution/first-open-shared-media.mjs";
import { SHARED_TENANT_MEDIA_POLICY_NAME, sharedTenantMediaTaskPolicy, sharedTenantMediaTaskRoleArn, sharedTenantMediaTaskTrustPolicy,
  verifySharedTenantMediaRoleObservation } from "../lib/deployments/execution/first-open-shared-media-access.ts";
import { createFirstOpenInspectorSdk, readFirstOpenPrivateTechnical } from "../ops/platform-hosting-v1/first-open-inspector-sdk.ts";
import { createFirstOpenRdsInspector } from "../ops/platform-hosting-v1/first-open-rds-inspector.ts";
import { createTenantPostgresAdapter } from "../ops/platform-hosting-v1/first-open-tenant-postgres.mjs";
import { FIRST_OPEN_TASK_ACCOUNT as account, FIRST_OPEN_TASK_REGION as region, FIRST_OPEN_TASK_ROLE, FIRST_OPEN_WEB_CHILD_ROLE } from "../ops/platform-hosting-v1/first-open-task-identity.ts";

const now = 1_700_000_000_000;
const baselineDigest = "1a65288b4628018932a8d9af4658db5702b6cf49966a2032bc2d919bc591d70a";
const ownerMarker = "tl_owner_" + "a".repeat(32) + "_g1";
const privateDns = "internal-firstopen-ca1.ca-central-1.elb.amazonaws.com";
const publicDns = "firstopen-public-ca1.ca-central-1.elb.amazonaws.com";
const publicAliasZone = "ZPUBLIC001";
const route53Endpoint = "https://vpce-0123456789abcdeff-abc.route53.us-east-1.vpce.amazonaws.com";
const databaseName = "tenant_fixturedoc_db";
const scope = { productId: "product_fixture", environmentId: "env_fixture" };
const approval = { instanceId: "app_" + "a".repeat(32), workspaceId: "workspace_a", hostname: "fixture.sandbox.techlong.cloud",
  baselineDigest, databaseSchemaVersion: "app-v1", dnsTarget: publicDns, writeBefore: now + 15_000 };
const stackName = awsSandboxTenantStackName(approval.instanceId);
const stack = name => `arn:aws:cloudformation:${region}:${account}:stack/${name}/12345678-1234-1234-1234-123456789abc`;
const stackId = stack(stackName);
const ecs = `arn:aws:ecs:${region}:${account}:`;
const elb = `arn:aws:elasticloadbalancing:${region}:${account}:`;
const serviceArn = ecs + "service/ca-cell/fixture";
const taskDefinitionArn = ecs + "task-definition/fixture:4";
const taskArn = ecs + "task/ca-cell/" + "c".repeat(32);
const albPath = "app/private-fixture/" + "f".repeat(16);
const publicAlbPath = "app/public-fixture/" + "b".repeat(16);
const targetArn = elb + "targetgroup/fixture/" + "d".repeat(16);
const privateTargetArn = elb + "targetgroup/fixture-private/" + "a".repeat(16);
const listener = port => `${elb}listener/${albPath}/${String(port).padStart(16, "0")}`;
const publicListener = `${elb}listener/${publicAlbPath}/1111111111111111`;
const ruleFor = (boundListener, id) => boundListener.replace(":listener/", ":listener-rule/") + "/" + String(id).padStart(16, "0");
const trustStoreArn = elb + "truststore/fixture/" + "e".repeat(16);
const versionId = "e".repeat(64);
const runtimeSecretArn = `arn:aws:secretsmanager:${region}:${account}:secret:tenant/fixture-runtime-aBc123`;
const controlSecretArn = `arn:aws:secretsmanager:${region}:${account}:secret:tenant/fixture-control-aBc123`;
const repository = `${account}.dkr.ecr.${region}.amazonaws.com/techlong-speedfeast-backend`;
const imageArtifact = JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: { digest: "sha256:" + "2".repeat(64) }, layers: [] });
const manifestDigest = "sha256:" + createHash("sha256").update(imageArtifact).digest("hex");
const release = { id: "release_" + "a".repeat(32), productId: scope.productId, component: "tenant_api",
  source: { repository: "techlong/backend" }, status: "ecr_verified",
  image: { repository, manifestDigest, platformDigest: manifestDigest },
  compatibility: { applicationPort: 3000, databaseProfiles: ["full_password"], schemaVersions: ["app-v1"], clientApiVersions: ["v1"] } };
const dbInstanceIdentifier = "techlong-sandbox-tenant-pg16";
const host = dbInstanceIdentifier + ".abcdef123456.ca-central-1.rds.amazonaws.com";
const tenant = { host, dbInstanceIdentifier, dbiResourceId: "db-" + "A".repeat(24), database: databaseName,
  owner: "tenant_owner", username: "tenant_reader", applicationRole: "tenant_app", databaseOid: "16400", ownershipMarker: ownerMarker,
  databaseUrl: `postgresql://tenant_reader:synthetic@${host}/${databaseName}?sslmode=verify-full`, runtimeSecretArn };
const ingress = { albArn: elb + "loadbalancer/" + albPath, dnsName: privateDns, httpsListenerArn: listener(443),
  controlListenerArn: listener(8443), vpcId: "vpc-" + "a".repeat(17), clusterArn: ecs + "cluster/ca-cell",
  public: { albArn: elb + "loadbalancer/" + publicAlbPath, dnsName: publicDns, canonicalHostedZoneId: publicAliasZone, httpsListenerArn: publicListener } };
const cellListenerOutputs = { HttpsListenerArn: publicListener, FirstOpenPrivateHttpsListenerArn: ingress.httpsListenerArn,
  FirstOpenPrivateControlListenerArn: ingress.controlListenerArn };
const privateSubnetIds = ["subnet-1234567890abcdef0", "subnet-89abcdef"];
const approvedSubnets = privateSubnetIds.join(",");
const outsideSubnet = "subnet-87abcdef";
const sampling = { cellStackId: stack("techlong-sandbox-cell-sandbox-1"), platformStackId: stack("techlong-sandbox-platform-hosting-v1"),
  hostedZoneId: "ZFIXTURE001", apiHostname: approval.hostname,
  cellOutputParameters: { HttpsListenerArn: "HttpsListenerArn", FirstOpenPrivateHttpsListenerArn: "FirstOpenPrivateHttpsListenerArn",
    FirstOpenPrivateControlListenerArn: "FirstOpenPrivateControlListenerArn", ClusterName: "ClusterName",
    SubnetIds: FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT },
  database: { kind: "instance", identifier: dbInstanceIdentifier, profile: "full_password", schemaVersion: "app-v1" },
  secrets: [{ arn: runtimeSecretArn, versionId }, { arn: controlSecretArn, versionId }],
  persistence: { bucket: "fixture-firstopen-media", providerVariable: "UPLOAD_PROVIDER", bucketVariable: "UPLOADS_BUCKET", verificationSha256: "c".repeat(64) } };
const marker = { name: databaseName, roleName: tenant.applicationRole, ownershipMarker: ownerMarker, baselineDigest };
const approvedMaterial = { stackName, sampling, privateSubnetIds, ingress, trustStoreArn, tenant, route53Endpoint };
const serviceNetwork = { assignPublicIp: "DISABLED", subnets: [...privateSubnetIds].reverse() };
const observedService = { serviceArn, clusterArn: ingress.clusterArn, taskDefinition: taskDefinitionArn,
  networkConfiguration: { awsvpcConfiguration: serviceNetwork }, desiredCount: 1, runningCount: 1,
  loadBalancers: [targetArn, privateTargetArn].map(targetGroupArn => ({ targetGroupArn, containerName: "speedfeast-backend", containerPort: 3000 })) };
const targetAddress = "10.1.1.2";
const attachedEni = { type: "ElasticNetworkInterface", status: "ATTACHED", details: [
  { name: "networkInterfaceId", value: "eni-1234567890abcdef0" }, { name: "subnetId", value: privateSubnetIds[0] },
  { name: "privateIPv4Address", value: targetAddress },
] };
const observedTask = { taskArn, clusterArn: ingress.clusterArn, taskDefinitionArn, group: "service:fixture", lastStatus: "RUNNING",
  attachments: [attachedEni], containers: [{ name: "speedfeast-backend", networkInterfaces: [{ privateIpv4Address: targetAddress }] }] };
const publicDenyRule = ruleFor(publicListener, 1), publicForwardRule = ruleFor(publicListener, 2);
const privateHealthRule = ruleFor(ingress.httpsListenerArn, 3), privateControlRule = ruleFor(ingress.controlListenerArn, 4);
const hostCondition = { Field: "host-header", HostHeaderConfig: { Values: [approval.hostname] } };
const pathCondition = (...paths) => ({ Field: "path-pattern", PathPatternConfig: { Values: paths } });
const forward = TargetGroupArn => ({ Type: "forward", TargetGroupArn });
const fixed404 = { Type: "fixed-response", FixedResponseConfig: { StatusCode: "404", ContentType: "application/json",
  MessageBody: '{"success":false,"code":"NOT_FOUND"}' } };
const routes = [
  { RuleArn: publicDenyRule, Priority: "100", IsDefault: false, Conditions: [hostCondition, pathCondition("/api/saas", "/api/saas/*")], Actions: [fixed404] },
  { RuleArn: publicForwardRule, Priority: "101", IsDefault: false, Conditions: [hostCondition], Actions: [forward(targetArn)] },
  { RuleArn: privateHealthRule, Priority: "100", IsDefault: false, Conditions: [hostCondition, pathCondition("/health", "/ready")], Actions: [forward(privateTargetArn)] },
  { RuleArn: privateControlRule, Priority: "100", IsDefault: false, Conditions: [hostCondition, pathCondition("/api/saas", "/api/saas/*")], Actions: [forward(privateTargetArn)] },
];
const listeners = [[publicListener, ingress.public.albArn, 443], [ingress.httpsListenerArn, ingress.albArn, 443],
  [ingress.controlListenerArn, ingress.albArn, 8443]].map(([ListenerArn, LoadBalancerArn, Port]) => ({
    ListenerArn, LoadBalancerArn, Port, Protocol: "HTTPS", DefaultActions: [fixed404],
    MutualAuthentication: Port === 8443 ? { Mode: "verify", TrustStoreArn: trustStoreArn, TrustStoreAssociationStatus: "active" } : { Mode: "off" },
  }));
const loadBalancers = [
  { LoadBalancerArn: ingress.public.albArn, DNSName: publicDns, VpcId: ingress.vpcId, Type: "application", Scheme: "internet-facing",
    CanonicalHostedZoneId: publicAliasZone, State: { Code: "active" } },
  { LoadBalancerArn: ingress.albArn, DNSName: privateDns, VpcId: ingress.vpcId, Type: "application", Scheme: "internal", State: { Code: "active" } },
];
const targetGroups = [[targetArn, ingress.public.albArn], [privateTargetArn, ingress.albArn]].map(([TargetGroupArn, LoadBalancerArn]) => ({
  TargetGroupArn, VpcId: ingress.vpcId, Port: 3000, Protocol: "HTTP", TargetType: "ip", HealthCheckPath: "/ready", LoadBalancerArns: [LoadBalancerArn],
}));
const customerAlias = { Name: approval.hostname + ".", Type: "A", AliasTarget: { DNSName: publicDns + ".", HostedZoneId: publicAliasZone } };

function fixture({ patch = {}, secretVersions = { [versionId]: ["AWSCURRENT"] },
  material = approvedMaterial, tenantSubnetValue = approvedSubnets, cellSubnetValues = [approvedSubnets], privateTargetHealth } = {}) {
  const calls = [], targetHealthCalls = [], physicalResources = [
    ["TenantService", serviceArn, "AWS::ECS::Service"], ["TenantTaskDefinition", taskDefinitionArn, "AWS::ECS::TaskDefinition"],
    ["TenantTargetGroup", targetArn, "AWS::ElasticLoadBalancingV2::TargetGroup"],
    ["TenantPrivateTargetGroup", privateTargetArn, "AWS::ElasticLoadBalancingV2::TargetGroup"],
    ["TenantBusinessControlDenyRule", publicDenyRule, "AWS::ElasticLoadBalancingV2::ListenerRule"],
    ["TenantListenerRule", publicForwardRule, "AWS::ElasticLoadBalancingV2::ListenerRule"],
    ["TenantPrivateHealthListenerRule", privateHealthRule, "AWS::ElasticLoadBalancingV2::ListenerRule"],
    ["TenantControlListenerRule", privateControlRule, "AWS::ElasticLoadBalancingV2::ListenerRule"],
  ].map(([LogicalResourceId, PhysicalResourceId, ResourceType]) => ({ LogicalResourceId, PhysicalResourceId, ResourceType, ResourceStatus: "CREATE_COMPLETE" }));
  const taskDefinition = { taskDefinitionArn, containerDefinitions: [{ name: "speedfeast-backend", image: `${repository}@${manifestDigest}`,
    environment: [{ name: "UPLOAD_PROVIDER", value: "s3" }, { name: "UPLOADS_BUCKET", value: sampling.persistence.bucket }],
    secrets: [{ valueFrom: `${runtimeSecretArn}:database_url::${versionId}` }, { valueFrom: `${controlSecretArn}:key::${versionId}` }] }] };
  const readOnly = { "cloudformation:get-template": { TemplateBody: "{}" },
    "cloudformation:list-stack-resources": { StackResourceSummaries: physicalResources }, "cloudformation:list-change-sets": { Summaries: [] },
    "rds:describe-db-instances": { DBInstances: [{ DBInstanceArn: `arn:aws:rds:${region}:${account}:db:${dbInstanceIdentifier}`,
      DBInstanceIdentifier: dbInstanceIdentifier, DbiResourceId: tenant.dbiResourceId, DBInstanceStatus: "available", Engine: "postgres",
      EngineVersion: "16.14", PubliclyAccessible: false, StorageEncrypted: true, Endpoint: { Address: host, Port: 5432 },
      DBSubnetGroup: { VpcId: ingress.vpcId } }] },
    "ecs:describe-services": { services: [observedService] }, "ecs:describe-task-definition": { taskDefinition },
    "ecs:list-tasks": { taskArns: [taskArn] }, "ecs:describe-tasks": { tasks: [observedTask] },
    "elbv2:describe-listeners": { Listeners: listeners },
    "elbv2:describe-load-balancers": { LoadBalancers: loadBalancers },
    "elbv2:describe-target-groups": { TargetGroups: targetGroups },
    "elbv2:describe-target-health": { TargetHealthDescriptions: [{ Target: { Id: targetAddress, Port: 3000 }, TargetHealth: { State: "healthy" } }] },
    "elbv2:describe-rules": { Rules: routes },
    "route53:list-resource-record-sets": { ResourceRecordSets: [customerAlias] },
    "s3api:head-bucket": {}, "ecr:batch-get-image": { images: [{ imageManifest: imageArtifact, imageId: { imageDigest: manifestDigest } }] },
    ...patch };
  const identity = { roleArn: FIRST_OPEN_TASK_ROLE, credentials: () => assert.fail("synthetic reader used SDK credentials") };
  const reader = createFirstOpenRdsInspector({ approval, scope, release, identity, material: () => material, now: () => now }, {
    openCloud(credentials, endpoint) {
      assert.equal(credentials, identity.credentials);
      assert.equal(endpoint, route53Endpoint);
      return {
        caller: async () => { calls.push("caller"); return { Account: account, Arn: `arn:aws:sts::${account}:assumed-role/TechlongSandboxFirstOpenTaskRole/test` }; },
        async read(service, operation, input) {
          const key = service + ":" + operation;
          calls.push(key);
          if (key === "cloudformation:describe-stacks") {
            const values = { ...cellListenerOutputs, ClusterName: ingress.clusterArn, VpcId: ingress.vpcId };
            return { Stacks: [{ StackId: input.StackName, StackStatus: "CREATE_COMPLETE", CreationTime: new Date(now).toISOString(),
              Parameters: Object.entries({ ...values, SubnetIds: tenantSubnetValue }).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })),
              Outputs: [...Object.entries(values).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
                ...cellSubnetValues.map(OutputValue => ({ OutputKey: FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT, OutputValue }))] }] };
          }
          if (key === "elbv2:describe-load-balancers") assert.deepEqual(input, { LoadBalancerArns: [ingress.public.albArn, ingress.albArn] });
          if (key === "elbv2:describe-listeners") assert.deepEqual(input, { ListenerArns: [publicListener, ingress.httpsListenerArn, ingress.controlListenerArn] });
          if (key === "elbv2:describe-target-groups") assert.deepEqual(input, { TargetGroupArns: [targetArn, privateTargetArn] });
          if (key === "elbv2:describe-rules") assert.deepEqual(input, { RuleArns: [publicDenyRule, publicForwardRule, privateHealthRule, privateControlRule] });
          if (key === "elbv2:describe-target-health") {
            targetHealthCalls.push(input.TargetGroupArn);
            if (input.TargetGroupArn === privateTargetArn && privateTargetHealth) return privateTargetHealth;
          }
          if (key === "secretsmanager:describe-secret") return { ARN: input.SecretId, VersionIdsToStages: secretVersions };
          assert.ok(Object.hasOwn(readOnly, key), key);
          return readOnly[key];
        },
      };
    },
    database: async input => { assert.deepEqual(input.tenant, tenant); calls.push("readOnlySql"); return marker; },
    technical: async input => {
      assert.equal(input.albDnsName, privateDns); assert.equal(input.hostname, approval.hostname); calls.push(input.path);
      return { status: 200, tlsVerified: true, checkedAt: now };
    },
  });
  return { reader, calls, targetHealthCalls, capture: extra => reader.capture({ stackId, hostname: approval.hostname, databaseName,
    signal: new AbortController().signal, ...extra }) };
}

test("T4.2 RDS Inspector verifies both tenant target groups and binds private health separately from the public customer alias", async () => {
  const f = fixture();
  const capture = await f.capture();
  assert.deepEqual(capture.database, marker);
  assert.equal(capture.facts.artifact.manifest, imageArtifact);
  assert.equal(capture.facts.databaseProfile, "full_password");
  assert.deepEqual(capture.facts.service.networkConfiguration.awsvpcConfiguration, serviceNetwork);
  assert.deepEqual(capture.facts.tasks, [observedTask]);
  assert.deepEqual(capture.dns, { hostname: approval.hostname, target: publicDns });
  assert.equal(capture.facts.targets.groupArn, targetArn);
  assert.equal(capture.facts.privateTargets.groupArn, privateTargetArn);
  assert.deepEqual(f.targetHealthCalls, [targetArn, privateTargetArn]);
  assert.deepEqual(f.calls.slice(-3), ["readOnlySql", "/health", "/ready"]);
  await assert.rejects(f.capture(), /ECS_FIRST_OPEN_INSPECTOR_SCOPE/);
});

test("T4.2 RDS Inspector requires the sealed private subnet pair, the exact Cell output and tenant stack parameter", async () => {
  for (const material of [
    { ...approvedMaterial, privateSubnetIds: undefined },
    { ...approvedMaterial, privateSubnetIds: [privateSubnetIds[0], privateSubnetIds[0]] },
    { ...approvedMaterial, privateSubnetIds: [privateSubnetIds[0], "subnet-ABCDEF00"] },
    { ...approvedMaterial, sampling: { ...sampling, cellOutputParameters: { ...sampling.cellOutputParameters, SubnetIds: "SubnetIds" } } },
  ]) {
    const f = fixture({ material });
    await assert.rejects(f.capture(), /ECS_FIRST_OPEN_INSPECTOR_TENANT_NETWORK_SCOPE/);
    assert.deepEqual(f.calls, []);
  }
  for (const cellSubnetValues of [[], [privateSubnetIds[0] + "," + outsideSubnet], [approvedSubnets, approvedSubnets]]) {
    const f = fixture({ cellSubnetValues });
    await assert.rejects(f.capture(), /ECS_FIRST_OPEN_INSPECTOR_TENANT_NETWORK_SCOPE/);
    assert.ok(!f.calls.includes("ecs:describe-services"));
  }
  const f = fixture({ tenantSubnetValue: privateSubnetIds[0] + "," + outsideSubnet });
  await assert.rejects(f.capture(), /RELEASE_CELL_REFERENCE_CHANGED/);
  assert.ok(!f.calls.includes("ecs:describe-services"));
});

test("T4.2 RDS Inspector rejects service network drift before any task, SQL or health read", async () => {
  for (const awsvpcConfiguration of [
    { ...serviceNetwork, assignPublicIp: "ENABLED" }, { ...serviceNetwork, assignPublicIp: undefined },
    { ...serviceNetwork, subnets: [privateSubnetIds[0], outsideSubnet] },
    { ...serviceNetwork, subnets: [privateSubnetIds[0], privateSubnetIds[0]] },
  ]) {
    const f = fixture({ patch: { "ecs:describe-services": { services: [{ ...observedService, networkConfiguration: { awsvpcConfiguration } }] } } });
    await assert.rejects(f.capture(), /ECS_FIRST_OPEN_INSPECTOR_TENANT_NETWORK_SCOPE/);
    assert.equal(f.calls.at(-1), "ecs:describe-services");
  }
});

test("T4.2 RDS Inspector rejects missing, misbound and unexpected ECS task ENIs before SQL or health", async () => {
  const outsideEni = { ...attachedEni, details: [attachedEni.details[0], { name: "subnetId", value: outsideSubnet }] };
  for (const patch of [
    { "ecs:list-tasks": { taskArns: [] } },
    { "ecs:list-tasks": { taskArns: [taskArn], nextToken: "unobserved-page" } },
    ...[[], [{ ...observedTask, taskArn: ecs + "task/ca-cell/" + "a".repeat(32) }],
      [{ ...observedTask, taskDefinitionArn: taskDefinitionArn.replace(":4", ":5") }],
      [{ ...observedTask, group: "service:other" }], [{ ...observedTask, lastStatus: "STOPPED" }],
      ...[[], [outsideEni], [attachedEni, attachedEni], [{ ...attachedEni, status: "DETACHING" }],
        [{ ...attachedEni, details: [attachedEni.details[1]] }],
        [{ ...attachedEni, details: [...attachedEni.details, attachedEni.details[1]] }],
      ].map(attachments => [{ ...observedTask, attachments }]),
    ].map(tasks => ({ "ecs:describe-tasks": { tasks } })),
  ]) {
    const f = fixture({ patch });
    await assert.rejects(f.capture(), /ECS_FIRST_OPEN_INSPECTOR_TENANT_NETWORK_SCOPE/);
    assert.ok(["ecs:list-tasks", "ecs:describe-tasks"].includes(f.calls.at(-1)));
  }
});

test("T4.2 RDS Inspector proves the selected task Secret version independently of AWSCURRENT", async () => {
  const current = "f".repeat(64);
  const retained = fixture({ secretVersions: { [versionId]: ["AWSPREVIOUS"], [current]: ["AWSCURRENT"] } });
  const capture = await retained.capture();
  assert.equal(capture.facts.relatedBindings[runtimeSecretArn], versionId);
  const changed = fixture({ secretVersions: { [current]: ["AWSCURRENT"] } });
  await assert.rejects(changed.capture(), /RELEASE_FIXED_SECRET_VERSION_CHANGED/);
  assert.ok(!changed.calls.includes("readOnlySql"));
});

test("T4.2 RDS Inspector refuses wrong tenant, public listener and wrong database metadata before health or SQL", async () => {
  const unbound = fixture();
  await assert.rejects(unbound.capture({ stackId: stack("another-stack") }), /ECS_FIRST_OPEN_INSPECTOR_SCOPE/);
  assert.deepEqual(unbound.calls, []);
  const openAlb = fixture({ patch: { "elbv2:describe-load-balancers": { LoadBalancers: [loadBalancers[0],
    { ...loadBalancers[1], Scheme: "internet-facing" }] } } });
  await assert.rejects(openAlb.capture(), /ECS_FIRST_OPEN_INSPECTOR_ALB_SCOPE/);
  const openRds = fixture({ patch: { "rds:describe-db-instances": { DBInstances: [{ DBInstanceIdentifier: dbInstanceIdentifier, PubliclyAccessible: true }] } } });
  await assert.rejects(openRds.capture(), /ECS_FIRST_OPEN_INSPECTOR_RDS_SCOPE/);
  assert.ok([...openAlb.calls, ...openRds.calls].every(action => !["readOnlySql", "/health", "/ready"].includes(action)));
});

test("T4.2 RDS Inspector rejects duplicated and swapped ingress before provider reads", async () => {
  for (const changed of [
    { ...ingress, public: undefined },
    { ...ingress, public: { ...ingress.public, albArn: ingress.albArn } },
    { ...ingress, public: { ...ingress.public, httpsListenerArn: ingress.httpsListenerArn } },
    { ...ingress, public: { ...ingress.public, dnsName: privateDns } },
  ]) {
    const f = fixture({ material: { ...approvedMaterial, ingress: changed } });
    await assert.rejects(f.capture(), /ECS_FIRST_OPEN_INSPECTOR_SCOPE/);
    assert.deepEqual(f.calls, []);
  }
});

test("T4.2 RDS Inspector rejects foreign customer Alias DNS, zone, routing policy or duplicate records", async () => {
  for (const changed of [
    { ...customerAlias, AliasTarget: { ...customerAlias.AliasTarget, DNSName: privateDns + "." } },
    { ...customerAlias, AliasTarget: { ...customerAlias.AliasTarget, HostedZoneId: sampling.hostedZoneId } },
    { ...customerAlias, SetIdentifier: "unreviewed" },
  ]) {
    const f = fixture({ patch: { "route53:list-resource-record-sets": { ResourceRecordSets: [changed] } } });
    await assert.rejects(f.capture(), /ECS_FIRST_OPEN_INSPECTOR_DNS_SCOPE/);
    assert.ok(!f.calls.includes("readOnlySql") && !f.calls.includes("/health"));
  }
  const duplicate = fixture({ patch: { "route53:list-resource-record-sets": { ResourceRecordSets: [customerAlias],
    IsTruncated: true, NextRecordName: customerAlias.Name, NextRecordType: "A", NextRecordIdentifier: "other" } } });
  await assert.rejects(duplicate.capture(), /ECS_FIRST_OPEN_INSPECTOR_DNS_SCOPE/);
  assert.ok(!duplicate.calls.includes("readOnlySql") && !duplicate.calls.includes("/health"));
});

test("T4.2 RDS Inspector rejects changed listener controls, route or target linkage before SQL or health", async () => {
  const [deny, business, health, control] = routes;
  const [public443, private443, private8443] = listeners;
  const mutations = [
    { "elbv2:describe-listeners": { Listeners: [public443, private443, { ...private8443,
      MutualAuthentication: { ...private8443.MutualAuthentication, TrustStoreArn: elb + "truststore/other/" + "d".repeat(16) } }] } },
    { "elbv2:describe-listeners": { Listeners: [public443, private443, { ...private8443, LoadBalancerArn: ingress.public.albArn }] } },
    { "elbv2:describe-listeners": { Listeners: [public443, { ...private443, DefaultActions: [forward(privateTargetArn)] }, private8443] } },
    { "elbv2:describe-rules": { Rules: [{ ...deny, Actions: [forward(privateTargetArn)] }, business, health, control] } },
    { "elbv2:describe-rules": { Rules: [{ ...deny, Priority: "102" }, business, health, control] } },
    { "elbv2:describe-rules": { Rules: [deny, business,
      { ...health, Conditions: [hostCondition, pathCondition("/health", "/ready", "/api/saas/*")] }, control] } },
    { "elbv2:describe-rules": { Rules: [deny, business, health, { ...control, Actions: [forward(targetArn)] }] } },
    { "elbv2:describe-target-groups": { TargetGroups: [targetGroups[0], { ...targetGroups[1], LoadBalancerArns: [ingress.public.albArn] }] } },
    { "ecs:describe-services": { services: [{ ...observedService, loadBalancers: [observedService.loadBalancers[0]] }] } },
  ];
  for (const patch of mutations) {
    const f = fixture({ patch });
    await assert.rejects(f.capture(), /RELEASE_FIRST_OPEN_RDS_INGRESS_CHANGED/);
    assert.ok(!f.calls.includes("readOnlySql") && !f.calls.includes("/health"));
  }
  const missingPrivateHealth = fixture({ privateTargetHealth: { TargetHealthDescriptions: [] } });
  await assert.rejects(missingPrivateHealth.capture(), /RELEASE_FIRST_OPEN_RDS_INGRESS_CHANGED/);
  assert.deepEqual(missingPrivateHealth.targetHealthCalls, [targetArn, privateTargetArn]);
  assert.ok(!missingPrivateHealth.calls.includes("readOnlySql") && !missingPrivateHealth.calls.includes("/health"));
});

function sharedFixture(mutate = () => {}) {
  const shared = { topology: "shared-public-v1", ...ingress.public, vpcId: ingress.vpcId, clusterArn: ingress.clusterArn,
    controlListenerArn: publicListener.replace(/1{16}$/, "2".repeat(16)), albSecurityGroupId: "sg-00000001", tenantSecurityGroupId: "sg-00000002",
    webTargetGroupArn: elb + "targetgroup/web/1234567890abcdef" };
  const names = sharedRdsTenantNamesFromMarker(ownerMarker);
  const sharedHost = `${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}.abcdef123456.ca-central-1.rds.amazonaws.com`;
  const sharedTenant = { ...tenant, host: sharedHost, database: names.database, owner: names.managementRole,
    username: names.inspectorRole, applicationRole: names.applicationRole, dbInstanceIdentifier: FIRST_OPEN_SHARED_RDS_INSTANCE_ID,
    databaseUrl: `postgresql://${names.inspectorRole}:synthetic@${sharedHost}/${names.database}?sslmode=verify-full` };
  const controlRule = ruleFor(shared.controlListenerArn, 3);
  const cellValues = { HttpsListenerArn: shared.httpsListenerArn, ControlListenerArn: shared.controlListenerArn,
    VpcId: shared.vpcId, TaskSecurityGroupId: shared.tenantSecurityGroupId, ClusterName: shared.clusterArn, SubnetIds: approvedSubnets };
  const binding = { status: "active", environmentId: scope.environmentId,
    workerRoleArn: `arn:aws:iam::${account}:role/TechlongSandboxProvisionerRole`,
    cloudFormationRoleArn: `arn:aws:iam::${account}:role/TechlongSandboxCloudFormationExecutionRole`, tenantStackParameters: cellValues };
  const sharedApproval = { ...approval, executionId: "exec_" + "1".repeat(32) };
  const tenantParameters = { ...cellValues, FirstOpenExecutionId: sharedApproval.executionId };
  const commonOutputs = { FirstOpenSharedAlbArn: shared.albArn, FirstOpenSharedAlbDnsName: shared.dnsName,
    FirstOpenSharedAlbCanonicalHostedZoneId: shared.canonicalHostedZoneId, FirstOpenSharedAlbSecurityGroupId: shared.albSecurityGroupId,
    FirstOpenSharedHttpsListenerArn: shared.httpsListenerArn, FirstOpenSharedControlListenerArn: shared.controlListenerArn,
    FirstOpenTenantPublicSubnetIds: approvedSubnets };
  const cellOutputs = { ...commonOutputs, ...cellValues };
  const platformOutputs = { ...commonOutputs, FirstOpenSharedVpcId: shared.vpcId, FirstOpenSharedTenantSecurityGroupId: shared.tenantSecurityGroupId,
    FirstOpenSharedWebTargetGroupArn: shared.webTargetGroupArn, FirstOpenPostgresInstanceIdentifier: sharedTenant.dbInstanceIdentifier,
    FirstOpenPostgresHost: sharedHost, FirstOpenPostgresResourceId: sharedTenant.dbiResourceId, FirstOpenPostgresPort: "5432",
    FirstOpenPostgresControlDatabase: "techlong_control", FirstOpenPostgresTenantDatabase: sharedTenant.database };
  const material = { stackName, sampling: { ...sampling, persistence: { ...sampling.persistence }, cellOutputParameters: sharedCellOutputParameters,
    database: { ...sampling.database, identifier: sharedTenant.dbInstanceIdentifier } }, publicSubnetIds: [...privateSubnetIds],
    ingress: shared, trustStoreArn, tenant: sharedTenant, route53Endpoint: FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT };
  const physicalResources = [
    ["TenantService", serviceArn, "AWS::ECS::Service"], ["TenantTaskDefinition", taskDefinitionArn, "AWS::ECS::TaskDefinition"],
    ["TenantTargetGroup", targetArn, "AWS::ElasticLoadBalancingV2::TargetGroup"],
    ["TenantBusinessControlDenyRule", publicDenyRule, "AWS::ElasticLoadBalancingV2::ListenerRule"],
    ["TenantListenerRule", publicForwardRule, "AWS::ElasticLoadBalancingV2::ListenerRule"],
    ["TenantControlListenerRule", controlRule, "AWS::ElasticLoadBalancingV2::ListenerRule"],
  ].map(([LogicalResourceId, PhysicalResourceId, ResourceType]) => ({ LogicalResourceId, PhysicalResourceId, ResourceType, ResourceStatus: "CREATE_COMPLETE" }));
  const readOnly = structuredClone({
    "cloudformation:get-template": { TemplateBody: "{}" }, "cloudformation:list-stack-resources": { StackResourceSummaries: physicalResources },
    "cloudformation:list-change-sets": { Summaries: [] }, "ecs:describe-services": { services: [{ ...observedService,
      loadBalancers: [observedService.loadBalancers[0]], networkConfiguration: { awsvpcConfiguration: { assignPublicIp: "ENABLED",
        subnets: [...privateSubnetIds], securityGroups: [shared.tenantSecurityGroupId] } } }] },
    "ecs:describe-task-definition": { taskDefinition: { taskDefinitionArn, containerDefinitions: [{ name: "speedfeast-backend",
      image: `${repository}@${manifestDigest}`, environment: Object.entries({ UPLOAD_PROVIDER: "s3", UPLOADS_BUCKET: sampling.persistence.bucket,
        SAAS_JWT_AUDIENCE: `speedfeast-instance:${sharedApproval.instanceId}:execution:${sharedApproval.executionId}`,
        SAAS_LICENSE_AUDIENCE: `speedfeast-instance:${sharedApproval.instanceId}`,
        SAAS_INSTANCE_ID: sharedApproval.instanceId, SAAS_REQUIRE_INSTANCE_CLAIM: "true", SAAS_REQUIRE_MTLS: "true",
        SAAS_TRUST_PROXY_MTLS_HEADER: "true", SAAS_MTLS_PROXY_MODE: "aws_alb_verify" }).map(([name, value]) => ({ name, value })),
      secrets: [{ valueFrom: `${runtimeSecretArn}:database_url::${versionId}` }, { valueFrom: `${controlSecretArn}:key::${versionId}` }] }] } },
    "ecs:list-tasks": { taskArns: [taskArn] }, "ecs:describe-tasks": { tasks: [observedTask] },
    "elbv2:describe-listeners": { Listeners: [listeners[0], { ...listeners[2], ListenerArn: shared.controlListenerArn, LoadBalancerArn: shared.albArn }] },
    "elbv2:describe-load-balancers": { LoadBalancers: [{ ...loadBalancers[0], SecurityGroups: [shared.albSecurityGroupId],
      AvailabilityZones: [{ ZoneName: "ca-central-1a", SubnetId: privateSubnetIds[0] }, { ZoneName: "ca-central-1b", SubnetId: privateSubnetIds[1] }] }] },
    "elbv2:describe-target-groups": { TargetGroups: [targetGroups[0]] }, "elbv2:describe-target-health": {
      TargetHealthDescriptions: [{ Target: { Id: targetAddress, Port: 3000 }, TargetHealth: { State: "healthy" } }] },
    "elbv2:describe-rules": { Rules: [{ ...routes[0], Conditions: [hostCondition, { Field: "path-pattern",
      PathPatternConfig: { RegexValues: [FIRST_OPEN_SHARED_CONTROL_PATH_REGEX] } }] }, routes[1],
      { ...routes[3], RuleArn: controlRule, Actions: [forward(targetArn)] }] },
    "rds:describe-db-instances": { DBInstances: [{ DBInstanceArn: `arn:aws:rds:${region}:${account}:db:${sharedTenant.dbInstanceIdentifier}`,
      DBInstanceIdentifier: sharedTenant.dbInstanceIdentifier, DbiResourceId: sharedTenant.dbiResourceId, DBInstanceStatus: "available", Engine: "postgres",
      EngineVersion: "16.14", PubliclyAccessible: false, StorageEncrypted: true, DeletionProtection: true, Endpoint: { Address: sharedHost, Port: 5432 },
      DBSubnetGroup: { VpcId: shared.vpcId } }] },
    "route53:list-resource-record-sets": { ResourceRecordSets: [customerAlias] }, "s3api:head-bucket": {},
    "ecr:batch-get-image": { images: [{ imageManifest: imageArtifact, imageId: { imageDigest: manifestDigest } }] },
  });
  const calls = [];
  const listenerReads = [];
  const occupied = [];
  let installed = true;
  const mediaRequests = [];
  mutate({ readOnly, cellOutputs, platformOutputs, material, shared, tenantParameters, occupied, binding });
  const cloudRead = async (service, operation, input) => {
    const key = service + ":" + operation;
    calls.push(key);
    if (key === "elbv2:describe-listeners") listenerReads.push(input);
    if (key === "cloudformation:describe-stacks") return { Stacks: [{ StackId: input.StackName, StackStatus: "CREATE_COMPLETE",
      CreationTime: new Date(now).toISOString(), Parameters: Object.entries(tenantParameters).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })),
      Outputs: Object.entries(input.StackName === sampling.platformStackId ? platformOutputs : cellOutputs)
        .map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })) }] };
    if (key === "elbv2:describe-rules" && input.ListenerArn) {
      const listenerArn = input.ListenerArn;
      const isBusiness = listenerArn === shared.httpsListenerArn;
      const report = [{ RuleArn: ruleFor(listenerArn, 999), IsDefault: true, Priority: "default", Actions: [fixed404] }];
      if (isBusiness) report.push({ RuleArn: ruleFor(listenerArn, 10), Priority: "10",
        Conditions: [{ Field: "host-header", HostHeaderConfig: { Values: ["console.sandbox.techlong.cloud"] } }],
        Actions: [forward(shared.webTargetGroupArn)] });
      if (installed) report.push(...readOnly[key].Rules.filter(rule => rule.RuleArn.startsWith(listenerArn.replace(":listener/", ":listener-rule/") + "/")));
      report.push(...occupied.map(Priority => ({ Priority, RuleArn: ruleFor(listenerArn, 777), Conditions: [{ Field: "path-pattern", Values: ["/*"] }],
        Actions: [forward(shared.webTargetGroupArn)] })));
      return { Rules: report };
    }
    if (key === "secretsmanager:describe-secret") return { ARN: input.SecretId, VersionIdsToStages: { [versionId]: ["AWSCURRENT"] } };
    if (key === "s3api:list-objects-v2") mediaRequests.push(input);
    assert(Object.hasOwn(readOnly, key), key);
    return readOnly[key];
  };
  const identity = { roleArn: FIRST_OPEN_WEB_CHILD_ROLE, credentials: () => assert.fail("real credentials attempted") };
  const reader = createFirstOpenRdsInspector({ approval: sharedApproval, scope, release, material: () => material, now: () => now, identity }, {
    openCloud(_credentials, endpoint, routing) {
      assert.equal(endpoint, FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT);
      assert.equal(routing, "official");
      return { caller: async () => ({ Account: account, Arn: `arn:aws:sts::${account}:assumed-role/TechlongSandboxPlatformWebFirstOpenRole/test` }), read: cloudRead };
    },
    technical: async input => {
      calls.push(input.path);
      assert.equal(input.hostname, approval.hostname);
      assert.equal(input.albDnsName, publicDns);
      return { status: 200, tlsVerified: true, checkedAt: now };
    },
    database: async ({ tenant: readTarget }) => {
      calls.push("readOnlySql");
      assert.deepEqual(readTarget, sharedTenant);
      return { name: sharedTenant.database, roleName: sharedTenant.applicationRole, ownershipMarker: ownerMarker, baselineDigest };
    },
  });
  return { calls, listenerReads, mediaRequests, capture: () => reader.capture({ stackId, hostname: approval.hostname, databaseName: names.database, signal: new AbortController().signal }),
    async preflight() {
      installed = false;
      const pin = { templateSha256: await sha256Hex({}), parametersSha256: await sha256Hex(binding.tenantStackParameters),
        publicSubnetIds: material.publicSubnetIds, trustStoreArn: material.trustStoreArn, cleanup: { scopeSha256: await sha256Hex(scope), reviewSha256: "a".repeat(64),
          permissionsEvidenceSha256: "b".repeat(64), observedAt: now - 1000, validUntil: now + 60_000, expiresAt: now + 720_000,
          responsibleCallerArn: `arn:aws:iam::${account}:user/techlong-sandbox-dev` } };
      const preflight = await bindFirstOpenRdsCell({ pin, scope, cellStackId: sampling.cellStackId, platformStackId: sampling.platformStackId,
        cellOutputParameters: material.sampling.cellOutputParameters, ingress: shared, tenant: sharedTenant, writeBefore: approval.writeBefore,
        now: () => now, read: cloudRead });
      await preflight.checkBinding(binding);
      return preflight.observeSecurity(binding, new AbortController().signal);
    } };
}

test("shared Inspector verifies exact platform and Cell outputs, one target group and buyer-facing health", async () => {
  const f = sharedFixture();
  const result = await f.capture();
  assert.equal(result.facts.albPresent, true);
  assert.equal(result.facts.targets.groupArn, targetArn);
  assert.equal(result.facts.privateTargets, undefined);
  assert.deepEqual(f.calls.slice(-3), ["readOnlySql", "/health", "/ready"]);
  assert.equal(f.calls.filter(value => value === "elbv2:describe-target-health").length, 1);
});

function directFixture(mutate = () => {}) {
  return sharedFixture(state => {
    const { shared, readOnly, material, tenantParameters, cellOutputs, platformOutputs, binding } = state;
    const webSecurityGroupId = "sg-00000003";
    for (const outputs of [cellOutputs, platformOutputs]) {
      delete outputs.FirstOpenSharedControlListenerArn;
      outputs.FirstOpenSharedControlPort = "9443";
      outputs.FirstOpenPlatformWebSecurityGroupId = webSecurityGroupId;
    }
    delete cellOutputs.ControlListenerArn;
    cellOutputs.ControlPort = "9443";
    cellOutputs.PlatformWebSecurityGroupId = webSecurityGroupId;
    delete shared.controlListenerArn;
    delete tenantParameters.ControlListenerArn;
    delete binding.tenantStackParameters.ControlListenerArn;
    delete material.trustStoreArn;
    Object.assign(shared, { topology: "shared-private-management-v1", controlPort: 9443, webSecurityGroupId });
    material.sampling.cellOutputParameters = directCellOutputParameters;
    const resources = readOnly["cloudformation:list-stack-resources"].StackResourceSummaries;
    readOnly["cloudformation:list-stack-resources"].StackResourceSummaries = resources.filter(row => row.LogicalResourceId !== "TenantControlListenerRule");
    readOnly["elbv2:describe-listeners"].Listeners.pop();
    readOnly["elbv2:describe-rules"].Rules.pop();
    const container = readOnly["ecs:describe-task-definition"].taskDefinition.containerDefinitions[0];
    container.portMappings = [{ containerPort: 3000, protocol: "tcp" }, { containerPort: 9443, protocol: "tcp" }];
    container.environment = container.environment.filter(row => !["SAAS_REQUIRE_MTLS", "SAAS_TRUST_PROXY_MTLS_HEADER", "SAAS_MTLS_PROXY_MODE"].includes(row.name));
    container.environment.push({ name: "TECHLONG_SAAS_CONTROL_TLS_NAME", value: approval.hostname },
      { name: "TECHLONG_SAAS_CONTROL_TLS_PORT", value: "9443" });
    const permits = (GroupId, port) => ({ FromPort: port, ToPort: port, IpProtocol: "tcp", UserIdGroupPairs: [{ GroupId }] });
    readOnly["ec2:describe-security-groups"] = { SecurityGroups: [
      { GroupId: shared.albSecurityGroupId, IpPermissions: [] },
      { GroupId: webSecurityGroupId, IpPermissionsEgress: [permits(shared.tenantSecurityGroupId, 9443)] },
      { GroupId: shared.tenantSecurityGroupId, IpPermissions: [permits(shared.albSecurityGroupId, 3000), permits(webSecurityGroupId, 9443)] },
    ].map(row => ({ ...row, OwnerId: account, VpcId: shared.vpcId })) };
    mutate(state);
  });
}

test("direct Inspector observes only the buyer listener and reads both buyer health paths, while Cell reads the private ACL", async () => {
  const inspector = directFixture();
  const result = await inspector.capture();
  assert.equal(result.facts.targets.groupArn, targetArn);
  assert.deepEqual(inspector.listenerReads, [{ LoadBalancerArn: ingress.public.albArn }]);
  assert.deepEqual(inspector.calls.slice(-3), ["readOnlySql", "/health", "/ready"]);
  const cell = directFixture();
  assert.match(await cell.preflight(), /^[a-f0-9]{64}$/);
  assert.ok(cell.calls.includes("ec2:describe-security-groups"));
});

test("direct Inspector refuses an extra ALB listener before the database and buyer checks", async () => {
  const inspector = directFixture(({ readOnly }) => readOnly["elbv2:describe-listeners"].Listeners.push(listeners[2]));
  await assert.rejects(inspector.capture(), /RELEASE_FIRST_OPEN_RDS_INGRESS_CHANGED/);
  assert.ok(!inspector.calls.some(call => ["readOnlySql", "/health", "/ready"].includes(call)));
});

test("shared-bucket Inspector pins the task role and tenant prefix and requests no object keys", async () => {
  const instance = approval.instanceId;
  const prefix = sharedTenantObjectPrefix(instance);
  const roleArn = sharedTenantMediaTaskRoleArn(instance);
  const policy = sharedTenantMediaTaskPolicy(instance);
  const proof = await verifySharedTenantMediaRoleObservation(instance, {
    roleArn, roleId: "AROA" + "A".repeat(17), trustPolicy: sharedTenantMediaTaskTrustPolicy(),
    inlinePolicy: policy, inlinePolicyNames: [SHARED_TENANT_MEDIA_POLICY_NAME], attachedPolicyArns: [],
  });
  const publicBaseUrl = "https://tenantmedia.cloudfront.net";
  const configure = edit => sharedFixture(({ material, platformOutputs, readOnly }) => {
    Object.assign(material.sampling.persistence, { bucket: FIRST_OPEN_SHARED_TENANT_BUCKET,
      providerVariable: "IMAGE_STORAGE_PROVIDER", bucketVariable: "IMAGE_S3_BUCKET",
      keyPrefix: prefix, mediaAccess: proof });
    material.mediaPublicBaseUrl = publicBaseUrl;
    platformOutputs[FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT] = FIRST_OPEN_SHARED_TENANT_BUCKET;
    platformOutputs[FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT] = publicBaseUrl;
    const task = readOnly["ecs:describe-task-definition"].taskDefinition;
    task.taskRoleArn = roleArn;
    task.containerDefinitions[0].environment.push(
      { name: "IMAGE_STORAGE_PROVIDER", value: "s3" },
      { name: "IMAGE_S3_BUCKET", value: FIRST_OPEN_SHARED_TENANT_BUCKET },
      { name: "IMAGE_S3_KEY_PREFIX", value: prefix },
      { name: "IMAGE_PUBLIC_BASE_URL", value: publicBaseUrl },
    );
    readOnly["s3api:list-objects-v2"] = { Name: FIRST_OPEN_SHARED_TENANT_BUCKET, Prefix: prefix, KeyCount: 0 };
    edit?.(task, material.sampling.persistence, platformOutputs);
  });
  const correct = configure();
  const result = await correct.capture();
  assert.equal(result.facts.persistentUploadsReady, true);
  assert.equal(correct.calls.includes("s3api:head-bucket"), false);
  assert.deepEqual(correct.mediaRequests, [{ Bucket: FIRST_OPEN_SHARED_TENANT_BUCKET, Prefix: prefix, MaxKeys: 0, ExpectedBucketOwner: account }]);
  const differentRole = configure(task => { task.taskRoleArn = sharedTenantMediaTaskRoleArn("app_" + "b".repeat(32)); });
  await assert.rejects(() => differentRole.capture(), /ECS_FIRST_OPEN_INSPECTOR_EXECUTION_SCOPE/);
  assert.deepEqual(differentRole.mediaRequests, []);
  const differentPrefix = configure((_task, persisted) => { persisted.keyPrefix = sharedTenantObjectPrefix("app_" + "b".repeat(32)); });
  await assert.rejects(() => differentPrefix.capture(), /FIRST_OPEN_MEDIA_ROLE_EVIDENCE/);
  assert.deepEqual(differentPrefix.calls, []);
  const differentDistribution = configure((_task, _persisted, outputs) => { outputs[FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT] = "https://other.cloudfront.net"; });
  await assert.rejects(() => differentDistribution.capture(), /ECS_FIRST_OPEN_SHARED_STACK_OUTPUT_UNVERIFIED/);
  assert.deepEqual(differentDistribution.mediaRequests, []);
});

test("shared Inspector rejects public-route, target-group, same-instance wrong database and wrong stack output before SQL or buyer read", async () => {
  for (const mutate of [
    ({ readOnly, shared }) => { readOnly["elbv2:describe-rules"].Rules[2].Actions = [forward(shared.webTargetGroupArn)]; },
    ({ readOnly }) => { readOnly["elbv2:describe-rules"].Rules[0].Conditions[1] = pathCondition("/api/saas", "/api/saas/*"); },
    ({ readOnly }) => { readOnly["elbv2:describe-rules"].Rules[1].Transforms = [{ Type: "url-rewrite" }]; },
    ({ readOnly, shared }) => { readOnly["cloudformation:list-stack-resources"].StackResourceSummaries[2].PhysicalResourceId = shared.webTargetGroupArn; },
    ({ readOnly }) => { readOnly["elbv2:describe-listeners"].Listeners[1].MutualAuthentication.Mode = "off"; },
    ({ readOnly }) => { readOnly["ecs:describe-services"].services[0].networkConfiguration.awsvpcConfiguration.assignPublicIp = "DISABLED"; },
    ({ platformOutputs }) => { platformOutputs.FirstOpenPostgresTenantDatabase = "techlong_control"; },
    ({ cellOutputs }) => { delete cellOutputs.FirstOpenSharedControlListenerArn; },
    ({ tenantParameters }) => { tenantParameters.FirstOpenExecutionId = "exec_" + "2".repeat(32); },
    ({ readOnly }) => { readOnly["ecs:describe-task-definition"].taskDefinition.containerDefinitions[0].environment
      .find(item => item.name === "SAAS_JWT_AUDIENCE").value = "speedfeast-instance:another"; },
    ({ material }) => { material.tenant.database = "techlong_control"; },
    ({ occupied }) => { occupied.push("9"); },
  ]) {
    const f = sharedFixture(mutate);
    await assert.rejects(f.capture(), /ECS_FIRST_OPEN|RELEASE_FIRST_OPEN_RDS_INGRESS_CHANGED/);
    assert.ok(!f.calls.some(call => ["readOnlySql", "/health", "/ready"].includes(call)));
  }
});

test("shared Management preflight reads both stack owners and rejects a listener priority occupied by an earlier service", async () => {
  const f = sharedFixture();
  assert.match(await f.preflight(), /^[a-f0-9]{64}$/);
  assert.equal(f.calls.filter(value => value === "cloudformation:describe-stacks").length, 2);
  assert.equal(f.calls.filter(value => value === "elbv2:describe-rules").length, 2);
  const conflict = sharedFixture(({ occupied }) => occupied.push("100"));
  await assert.rejects(conflict.preflight(), /ECS_FIRST_OPEN_SHARED_LISTENER_ROSTER_UNVERIFIED/);
  const shadowing = sharedFixture(({ occupied }) => occupied.push("9"));
  await assert.rejects(shadowing.preflight(), /ECS_FIRST_OPEN_SHARED_LISTENER_ROSTER_UNVERIFIED/);
});

test("T4.2 Inspector SDK rejects non-private Route 53 endpoints and mutation commands before dispatch", async () => {
  const credentials = () => assert.fail("forbidden SDK path called credentials");
  assert.throws(() => createFirstOpenInspectorSdk(credentials, "https://route53.amazonaws.com"), /ECS_FIRST_OPEN_INSPECTOR_SCOPE/);
  const sdk = createFirstOpenInspectorSdk(credentials, route53Endpoint);
  await assert.rejects(sdk.read("secretsmanager", "get-secret-value", {}, new AbortController().signal), /ECS_FIRST_OPEN_INSPECTOR_OPERATION/);
  assert.throws(() => readFirstOpenPrivateTechnical({ path: "/ready", hostname: approval.hostname, albDnsName: "public.example.net",
    signal: new AbortController().signal, now: () => now }), /ECS_FIRST_OPEN_INSPECTOR_HTTP_SCOPE/);
});

test("T4.2 tenant Inspector SQL uses a fresh read-only connection and observes database terminal and app role ownership independently", async () => {
  const logs = [];
  const metadata = (kind, values = {}) => JSON.stringify({ schemaVersion: 1, kind, ownershipMarker: ownerMarker,
    marker: { resourceGeneration: 1, ownershipMarker: ownerMarker, ...values } });
  const databaseComment = metadata("techlong_tenant_database", {
    lifecycleState: "verified", baselineDigest, migrationContract: "speedfeast-saas-control-v1",
  });
  const roleComment = metadata("techlong_tenant_role");
  const identity = { database: databaseName, username: tenant.username, effectiveUsername: tenant.username,
    owner: tenant.owner, databaseOid: tenant.databaseOid, databaseComment, serverVersionNum: 160014, serverAddress: "10.1.2.3",
    port: 5432, inRecovery: false, readOnly: "on", tls: true };
  const make = role => createTenantPostgresAdapter({ target: { ...tenant, kind: "rds", engine: "postgres", port: 5432 },
    databaseUrl: tenant.databaseUrl, ca: rootCertificates[0], createClient(options) {
      assert.equal(options.ssl.rejectUnauthorized, true);
      assert.equal(options.ssl.servername, tenant.host);
      const client = new EventEmitter();
      client.connect = async () => { logs.push("connect"); };
      client.end = async () => { logs.push("end"); };
      client.query = async (sql, values) => {
        if (sql.startsWith("SELECT current_database")) return { rows: [identity] };
        if (sql.startsWith("SELECT pg_catalog.shobj_description")) {
          logs.push("sample");
          assert.deepEqual(values, [tenant.applicationRole]);
          return { rows: [{ databaseComment, roleComment: role, address: "10.1.2.3", applicationRoleVerified: true, saasMigrated: true }] };
        }
        logs.push(sql);
        return { rows: [] };
      };
      return client;
    } });
  const options = { applicationRole: tenant.applicationRole, baselineDigest, signal: new AbortController().signal,
    backendDirectory: fileURLToPath(new URL("../ops/platform-hosting-v1/first-open-backend", import.meta.url)) };
  assert.deepEqual(await make(roleComment).inspectFirstOpen(options), marker);
  assert.deepEqual(logs, ["connect", "BEGIN READ ONLY", "SET LOCAL search_path = pg_catalog", "sample", "ROLLBACK", "end"]);
  await assert.rejects(make(roleComment).inspectFirstOpen({ ...options, baselineDigest: "1".repeat(64) }), /TENANT_POSTGRES_BASELINE_UNAPPROVED/);
  await assert.rejects(make(metadata("techlong_tenant_role", { resourceGeneration: 2 })).inspectFirstOpen(options),
    /TENANT_POSTGRES_INSPECTION_UNVERIFIED/);
});
