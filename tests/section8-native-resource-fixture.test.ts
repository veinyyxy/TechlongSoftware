import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CreateStackCommand } from "@aws-sdk/client-cloudformation";
import test from "node:test";
import { AwsSdkDynamoDbEpochAuthority } from "../lib/deployments/execution/aws-sdk-dynamodb-epoch-authority.ts";
import { firstOpenControlAudience } from "../lib/deployments/execution/control-jwt.ts";
import { NeonDeploymentExecutionRepository } from "../lib/deployments/execution/neon-repository.ts";
import { deriveTenantResourceIdentityFromPlan } from "../lib/deployments/execution/tenant-database.ts";
import { firstOpenTenantStackName, readFirstOpenEnvironment } from "../ops/platform-hosting-v1/first-open-environment.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "../ops/platform-hosting-v1/first-open-https-scope.ts";
import { createFirstOpenPrivateTarget } from "../ops/platform-hosting-v1/first-open-private-target.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";
import { createSection8NativeCloud, createSection8NativeDynamo } from "./fixtures/section8-native-resources.ts";
import { cycleFixture } from "./instance-release-cycle-fixture.ts";

const environmentJson = JSON.stringify(firstOpenTestEnvironment("123456789012", "eu-west-1", "native", "example.net"));
const environment = readFirstOpenEnvironment({ TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: environmentJson,
  TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: createHash("sha256").update(environmentJson).digest("hex") });
const signal = AbortSignal.timeout(2000);
const instanceId = "app_" + "c".repeat(24);
const workspaceId = "wsp_" + "9".repeat(24);
const executionId = "exec_" + "a".repeat(32);

test("native provider projection resolves the exact task and ENI of a committed tenant", async () => {
  const { planningInput: { release } } = await cycleFixture();
  const image = environment.tenantImage, ownerDeploymentId = "dep_" + "d".repeat(24);
  const productId = release.productId, appSecretName = "runtime-native-secret-ab123c";
  const arn = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${appSecretName}`;
  const versionId = "b".repeat(32), hostname = `first.${environment.tenantDomain}`;
  const applicationSecret = { arn, versionId };
  const operationHash = "d".repeat(64), operationMarker = "tl_epoch_" + "9".repeat(24) + "_g1_e1";
  const publicSubnets = ["subnet-12345678", "subnet-12345679"];
  const tags = { AppInstanceId: instanceId, WorkspaceId: workspaceId, ProductId: productId, CellId: environment.cellKey,
    DeploymentId: ownerDeploymentId, ManagedBy: "techlong-provisioner", ExternalOperationIntent: "provision",
    ExternalOperationMarker: operationMarker, ExternalOperationHash: operationHash };
  const stackName = firstOpenTenantStackName(environment, instanceId);
  let baselineCommitted = false;
  const cloud = createSection8NativeCloud({
    environment, foundation: { cell: {}, platform: {}, cellOriginal: { TemplateBody: {} } },
    publicSubnets, instanceId, executionId, baseline: { versions: { archive: "a", manifest: "b" }, archiveBytes: Buffer.alloc(0),
      manifestBytes: Buffer.alloc(0) }, readSecret: () => assert.fail("network target never reads a Secret value"),
    workloadImage: { release, manifest: "", baselineCommitted: () => baselineCommitted },
  });
  const parameters = { ImageUri: image, SubnetIds: publicSubnets.join(","), TenantHostname: hostname, TenantRuntimeSecretArn: arn,
    TaskExecutionRoleArn: environment.tenantExecutionRoleArn, TaskRoleArn: environment.webRoleArn };
  const create = new CreateStackCommand({
    StackName: stackName, RoleARN: environment.cloudFormationRoleArn, EnableTerminationProtection: false,
    Parameters: Object.entries(parameters).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })),
    Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
    TemplateBody: JSON.stringify({ Resources: {
      TenantTaskDefinition: { Type: "AWS::ECS::TaskDefinition", Properties: { Family: "native-task", NetworkMode: "awsvpc",
        ExecutionRoleArn: { Ref: "TaskExecutionRoleArn" }, TaskRoleArn: { Ref: "TaskRoleArn" }, ContainerDefinitions: [{
          Name: "speedfeast-backend", Image: { Ref: "ImageUri" }, PortMappings: [{ ContainerPort: 9443, Protocol: "tcp" }],
          Environment: [
            { Name: "SAAS_INSTANCE_ID", Value: instanceId }, { Name: "SAAS_JWT_AUDIENCE", Value: firstOpenControlAudience(instanceId, executionId) },
            { Name: "TECHLONG_SAAS_CONTROL_TLS_NAME", Value: { Ref: "TenantHostname" } }, { Name: "TECHLONG_SAAS_CONTROL_TLS_PORT", Value: "9443" },
          ],
          Secrets: Object.entries({ DATABASE_URL: "database_url", HMAC_SECRET_KEY: "hmac_secret_key",
            TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE: "management_tls_certificate", TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY: "management_tls_private_key" })
            .map(([Name, key]) => ({ Name, ValueFrom: { "Fn::Sub": `\${TenantRuntimeSecretArn}:${key}::${versionId}` } })),
        }] } },
      TenantService: { Type: "AWS::ECS::Service", Properties: { ServiceName: "native-service", DesiredCount: 1, PlatformVersion: "1.4.0",
        NetworkConfiguration: { AwsvpcConfiguration: { AssignPublicIp: "ENABLED", Subnets: { "Fn::Split": [",", { Ref: "SubnetIds" }] },
          SecurityGroups: [environment.ingress.tenantSecurityGroupId] } },
        LoadBalancers: [{ ContainerName: "speedfeast-backend", ContainerPort: 3000, TargetGroupArn: { Ref: "TenantTargetGroup" } }] } },
      TenantTargetGroup: { Type: "AWS::ElasticLoadBalancingV2::TargetGroup", Properties: {
        Name: "native-group", VpcId: environment.ingress.vpcId, Port: 3000, Protocol: "HTTP", TargetType: "ip", HealthCheckPath: "/ready",
      } },
    } }),
  });
  await assert.rejects(cloud.clients.create(create, signal), /before verified baseline commit/);
  assert.equal(cloud.getWorkload(), undefined);
  baselineCommitted = true;
  const created = await cloud.clients.create(create, signal);
  const observed = cloud.getWorkload();
  assert.ok(observed);
  const reader = cloud.openInspectorCloud(async () => assert.fail("offline reader"), FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT, "official", environment.region);
  const resolve = createFirstOpenPrivateTarget({ account: environment.account, region: environment.region, vpcId: environment.ingress.vpcId,
    clusterArn: environment.ingress.clusterArn, subnetIds: publicSubnets, securityGroupId: environment.ingress.tenantSecurityGroupId,
    stackName, stackId: created.StackId, instanceId, workspaceId, productId, cellKey: environment.cellKey, ownerDeploymentId,
    operationMarker, operationHash, executionId, hostname, image, applicationSecret, executionRoleArn: environment.tenantExecutionRoleArn,
  }, { read: reader.read });
  assert.deepEqual(await resolve(signal), { taskArn: observed.taskArn, eniId: observed.eniId, address: observed.address });
  await assert.rejects(cloud.clients.create(create, signal));
});

test("native DynamoDB SDK enforces the first epoch CAS and independently reads the exact record", async () => {
  const dynamo = createSection8NativeDynamo(environment.ownershipTableArn);
  const authority = new AwsSdkDynamoDbEpochAuthority({ tableArn: environment.ownershipTableArn, environment }, dynamo.deps);
  const stableIdentityHash = "9".repeat(64), authorityKey = "tenant:" + stableIdentityHash;
  const change = { schemaVersion: 1 as const, stableIdentityHash, generation: 1, epoch: 1, intent: "provision" as const,
    ownerDeploymentId: "dep_" + "d".repeat(24), operationHash: "c".repeat(64), marker: "tl_epoch_" + "9".repeat(24) + "_g1_e1" };
  const expected = await authority.observe({ authorityKey, signal });
  assert.deepEqual(expected, { authorityKey, revision: "rev:0", record: null });
  await authority.compareAndSet({ authorityKey, expected, next: change, signal });
  const readback = await authority.observe({ authorityKey, signal });
  assert.deepEqual(readback, { authorityKey, revision: "rev:1", record: { ...change, predecessor: null } });
  assert.equal(dynamo.counts().writes, 1);
});

test("native PostgreSQL ownership guards the installed Secret namespace before issuing SQL", async () => {
  const basis = { appInstanceId: instanceId, workspaceId, productId: "prod_native", environmentId: environment.environmentId,
    cellKey: environment.cellKey };
  const names = { databaseName: "tenant_native_db", roleName: "tenant_native_role" };
  const exact = await deriveTenantResourceIdentityFromPlan(basis, names, environment.environmentKey);
  const legacy = await deriveTenantResourceIdentityFromPlan(basis, names);
  const other = await deriveTenantResourceIdentityFromPlan({ ...basis, environmentId: "env_foreign" }, names, environment.environmentKey);
  let queries = 0;
  const boundary = Error("exact identity reached the offline SQL boundary");
  const sql = { async query() { queries++; throw boundary; } };
  const scoped = new NeonDeploymentExecutionRepository(sql, undefined, undefined, environment);
  const unscoped = new NeonDeploymentExecutionRepository(sql);
  const lease = { jobId: "job_" + "e".repeat(24), deploymentId: "dep_" + "d".repeat(24), workerId: executionId,
    attempt: 1, leaseToken: "lease_" + "b".repeat(32) };
  const request = { lease, now: Date.now() };
  await assert.rejects(scoped.claimTenantResourceGeneration({ ...request, identity: legacy }), { code: "TENANT_RESOURCE_IDENTITY_MISMATCH" });
  await assert.rejects(scoped.claimTenantResourceGeneration({ ...request, identity: other }), { code: "TENANT_RESOURCE_IDENTITY_MISMATCH" });
  assert.equal(queries, 0);
  await assert.rejects(scoped.claimTenantResourceGeneration({ ...request, identity: exact }), error => error === boundary);
  assert.equal(queries, 1);
  await assert.rejects(unscoped.claimTenantResourceGeneration({ ...request, identity: legacy }), error => error === boundary);
  assert.equal(queries, 2);
});
