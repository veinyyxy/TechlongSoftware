import assert from "node:assert/strict";
import type { ReleaseRuntimeFacts } from "../../lib/deployments/releases/inspection.ts";
import { bindSharedTenantMediaAccess } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import { createFirstOpenRdsManagement } from "../../ops/platform-hosting-v1/first-open-rds-management.ts";
import { createFirstOpenPrivateTarget } from "../../ops/platform-hosting-v1/first-open-private-target.ts";
import { createFirstOpenDirectControlTransport } from "../../ops/platform-hosting-v1/first-open-direct-control-transport.ts";
import { assertFirstOpenTenantExecutionReceipt, type FirstOpenRdsResourceBinding } from "../../ops/platform-hosting-v1/first-open-resources-binding.ts";
import type { FirstOpenEnvironmentScope } from "../../ops/platform-hosting-v1/first-open-environment.ts";

type Network = { taskArn: string; eniId: string; address: string };
export type FirstOpenSwapSibling = {
  instanceId: string; tenantStackId: string; tenantDatabase: string; runtimeSecretArn: string; runtimeSecretVersionId: string;
  tenantServiceArn: string; tenantExecutionRoleArn: string; mediaPrefix: string; certificateFingerprintSha256?: string;
  tenantNetwork: Network;
};

export function firstOpenSwapNetwork(environment: FirstOpenEnvironmentScope, identityHash: string): Network {
  const cluster = environment.ingress.clusterArn.split("/").at(-1)!;
  return { taskArn: `arn:aws:ecs:${environment.region}:${environment.account}:task/${cluster}/${identityHash.slice(0, 32)}`,
    eniId: "eni-" + identityHash.slice(0, 17),
    address: `10.91.${parseInt(identityHash.slice(0, 2), 16)}.${parseInt(identityHash.slice(2, 4), 16) % 253 + 1}` };
}

/** Test the exact production guards with another live tenant's observed identifiers. */
export async function runFirstOpenTenantSwapChecks({ sibling, own, facts, binding, environment, stackTags, certificatePem,
  executionId, now, signal }: {
  sibling: FirstOpenSwapSibling; own: FirstOpenSwapSibling; facts: ReleaseRuntimeFacts;
  binding: FirstOpenRdsResourceBinding; environment: FirstOpenEnvironmentScope; stackTags: Record<string, string>;
  certificatePem: string; executionId: string; now: number; signal: AbortSignal;
}) {
  assert.notEqual(sibling.instanceId, own.instanceId);
  for (const name of ["tenantStackId", "tenantServiceArn", "tenantExecutionRoleArn", "tenantDatabase", "runtimeSecretArn",
    "runtimeSecretVersionId", "mediaPrefix", "certificateFingerprintSha256"] as const) {
    assert.ok(sibling[name], "donor has an observed " + name);
    assert.notEqual(sibling[name], own[name], "donor is distinct for " + name);
  }
  assert.notDeepEqual(sibling.tenantNetwork, own.tenantNetwork);
  const checks: Record<string, string> = {};
  let unauthorizedWrites = 0, networkRequests = 0;
  const unexpectedWrite = () => { unauthorizedWrites++; throw Error("Unexpected resource mutation"); };
  const unexpectedRequest = () => { networkRequests++; throw Error("Unexpected network request"); };
  const blocked = async (key: string, code: string, run: () => unknown) => {
    await assert.rejects(async () => run(), { message: code });
    checks[key] = code;
  };

  assert.ok(binding.tenantExecution);
  assertFirstOpenTenantExecutionReceipt(binding.tenantExecution, environment, own.instanceId, binding.applicationSecret);
  await blocked("role", "WEB_FIRST_OPEN_TENANT_EXECUTION_RECEIPT_SCOPE", () =>
    assertFirstOpenTenantExecutionReceipt({ ...binding.tenantExecution!, roleArn: sibling.tenantExecutionRoleArn },
      environment, own.instanceId, binding.applicationSecret));

  const management = { identity: { roleArn: environment.webRoleArn, credentials: async () => assert.fail("No AWS session") },
    scope: { ...binding.management, writeBefore: binding.settings.writeBefore, applicationSecretRef: own.runtimeSecretArn },
    now: () => now, sharedAlb: true, firstOpenExecutionId: executionId,
    environment, assertActive: async () => {}, readDatabaseUrl: async () => assert.fail("No database URL request"),
    clients: { describe: async () => assert.fail("No CloudFormation read"), create: async () => unexpectedWrite(),
      identity: async () => assert.fail("No STS request"), baseline: async () => assert.fail("No S3 read"),
      secret: async () => assert.fail("No Secret read") }, openTarget: unexpectedRequest };
  // Confirm the minted inputs satisfy the constructor before swapping a single coordinate.
  createFirstOpenRdsManagement(management);
  await blocked("secret", "ECS_FIRST_OPEN_MANAGEMENT_SCOPE", () => createFirstOpenRdsManagement({ ...management,
    scope: { ...management.scope, applicationSecretRef: sibling.runtimeSecretArn } }));
  for (const arn of [sibling.runtimeSecretArn, own.runtimeSecretArn]) {
    assert.throws(() => assertFirstOpenTenantExecutionReceipt(binding.tenantExecution!, environment, own.instanceId,
      { arn, versionId: sibling.runtimeSecretVersionId }), { message: "WEB_FIRST_OPEN_TENANT_EXECUTION_RECEIPT_SCOPE" });
  }
  await blocked("database", "ECS_FIRST_OPEN_MANAGEMENT_SCOPE", () => createFirstOpenRdsManagement({ ...management,
    scope: { ...management.scope, target: { ...management.scope.target, database: sibling.tenantDatabase } } }));

  const { ingress } = environment;
  const { stackName } = binding.inspector;
  const definition = facts.taskDefinition.taskDefinitionArn!;
  const ownNetwork = own.tenantNetwork;
  const donorNetwork = sibling.tenantNetwork;
  const serviceName = own.tenantServiceArn.split("/").at(-1)!;
  const subnets = binding.cell.publicSubnetIds!;
  const targetSetup = { account: environment.account, region: environment.region, vpcId: ingress.vpcId,
    clusterArn: ingress.clusterArn, subnetIds: subnets, securityGroupId: ingress.tenantSecurityGroupId, stackName,
    stackId: own.tenantStackId, instanceId: own.instanceId, workspaceId: binding.selection.workspaceId,
    productId: binding.management.fence.resourceFence.identity.productId, cellKey: environment.cellKey,
    ownerDeploymentId: binding.scope.deploymentId, operationMarker: binding.management.fence.marker,
    operationHash: binding.management.fence.operationHash, executionId,
    hostname: binding.selection.hostname, image: environment.tenantImage, applicationSecret: binding.applicationSecret,
    executionRoleArn: own.tenantExecutionRoleArn };
  const resolve = (useDonor: boolean) => createFirstOpenPrivateTarget(targetSetup, {
    async read(service, operation, request) {
      const task = useDonor ? donorNetwork : ownNetwork;
      const logical = (LogicalResourceId: string, PhysicalResourceId: string, ResourceType: string) =>
        ({ LogicalResourceId, PhysicalResourceId, ResourceType, ResourceStatus: "CREATE_COMPLETE" });
      switch (`${service}:${operation}`) {
        case "cloudformation:describe-stacks":
          assert.deepEqual(request, { StackName: own.tenantStackId });
          return { Stacks: [{ StackId: own.tenantStackId, StackName: stackName, StackStatus: "CREATE_COMPLETE",
            Tags: Object.entries(stackTags).map(([Key, Value]) => ({ Key, Value })) }] };
        case "cloudformation:list-stack-resources":
          return { StackResourceSummaries: [logical("TenantService", own.tenantServiceArn, "AWS::ECS::Service"),
            logical("TenantTaskDefinition", definition, "AWS::ECS::TaskDefinition")] };
        case "ecs:describe-services":
          return { services: [{ ...facts.service, serviceName, status: "ACTIVE", taskDefinition: definition,
            networkConfiguration: { awsvpcConfiguration: { securityGroups: [ingress.tenantSecurityGroupId], subnets } } }] };
        case "ecs:describe-task-definition":
          return { taskDefinition: { ...facts.taskDefinition, status: "ACTIVE", networkMode: "awsvpc" } };
        case "ecs:list-tasks":
          assert.deepEqual(request, { cluster: ingress.clusterArn, serviceName, desiredStatus: "RUNNING", maxResults: 16 });
          return { taskArns: [task.taskArn] };
        case "ecs:describe-tasks":
          assert.deepEqual(request, { cluster: ingress.clusterArn, tasks: [task.taskArn] });
          return { tasks: [{ taskArn: task.taskArn, clusterArn: ingress.clusterArn, lastStatus: "RUNNING", desiredStatus: "RUNNING",
            taskDefinitionArn: definition, group: "service:" + (useDonor ? sibling.tenantServiceArn.split("/").at(-1)! : serviceName),
            attachments: [{ type: "ElasticNetworkInterface", status: "ATTACHED",
              details: Object.entries({ networkInterfaceId: task.eniId, subnetId: subnets[0], privateIPv4Address: task.address })
                .map(([name, value]) => ({ name, value })) }] }] };
        case "ec2:describe-network-interfaces":
          assert.equal(useDonor, false, "foreign task must stop before ENI lookup");
          assert.deepEqual(request, { NetworkInterfaceIds: [task.eniId] });
          return { NetworkInterfaces: [{ NetworkInterfaceId: task.eniId, OwnerId: environment.account, VpcId: ingress.vpcId,
            SubnetId: subnets[0], PrivateIpAddress: task.address, Status: "in-use", Attachment: { Status: "attached" },
            Groups: [{ GroupId: ingress.tenantSecurityGroupId }] }] };
        default: return assert.fail("Unexpected scoped read");
      }
    },
  });
  assert.deepEqual(await resolve(false)(signal), ownNetwork);
  const transport = { hostname: binding.selection.hostname, certificatePem, resolve: resolve(false), request: unexpectedRequest };
  assert.ok(own.certificateFingerprintSha256 && sibling.certificateFingerprintSha256);
  const post = { method: "POST" as const, url: `https://${binding.selection.hostname}:9443/api/saas/provision`, headers: {}, body: "{}" };
  await blocked("certificate", "ECS_FIRST_OPEN_DIRECT_CONTROL_CERTIFICATE", () => createFirstOpenDirectControlTransport({
    ...transport, certificateFingerprintSha256: sibling.certificateFingerprintSha256!,
  }).send(post, { signal }));
  await blocked("network", "ECS_FIRST_OPEN_PRIVATE_TARGET_TASK_SERVICE", () => createFirstOpenDirectControlTransport({
    ...transport, certificateFingerprintSha256: own.certificateFingerprintSha256!, resolve: resolve(true),
  }).send(post, { signal }));

  const storage = binding.inspector.sampling.persistence;
  assert.ok(storage);
  assert.ok(await bindSharedTenantMediaAccess(storage, own.instanceId, environment));
  await blocked("s3", "FIRST_OPEN_MEDIA_ROLE_EVIDENCE", () =>
    bindSharedTenantMediaAccess({ ...storage, keyPrefix: sibling.mediaPrefix }, own.instanceId, environment));
  assert.deepEqual({ unauthorizedWrites, networkRequests }, { unauthorizedWrites: 0, networkRequests: 0 });
  return { checks, unauthorizedWrites, networkRequests };
}
