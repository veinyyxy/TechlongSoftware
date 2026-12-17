import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { CreateStackCommandInput, DescribeStacksCommandOutput, Stack } from "@aws-sdk/client-cloudformation";
import type { SoftwareRelease } from "../../lib/deployments/releases/contract.ts";
import type { AwsSdkDynamoDbEpochAuthorityDependencies } from "../../lib/deployments/execution/aws-sdk-dynamodb-epoch-authority.ts";
import type { DeploymentExecutionContext } from "../../lib/deployments/execution/contracts.ts";
import { FIRST_OPEN_BASELINE_OBJECTS as baselineObjects } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { deriveTenantOwnershipMarker, deriveTenantResourceIdentity } from "../../lib/deployments/execution/tenant-database.ts";
import { firstOpenTenantStackName, type FirstOpenEnvironmentScope } from "../../ops/platform-hosting-v1/first-open-environment.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "../../ops/platform-hosting-v1/first-open-https-scope.ts";
import type { createFirstOpenInspectorSdk } from "../../ops/platform-hosting-v1/first-open-inspector-sdk.ts";
import type { createFirstOpenRdsManagement } from "../../ops/platform-hosting-v1/first-open-rds-management.ts";
import type { createFirstOpenRdsRepository } from "../../ops/platform-hosting-v1/first-open-rds-ownership.ts";
import { firstOpenTenantExecutionStackName, firstOpenTenantMediaStackName } from "../../ops/platform-hosting-v1/first-open-tenant-media.ts";

type ProviderResponse = Omit<DescribeStacksCommandOutput, "$metadata">;
type Cloud = ReturnType<typeof createFirstOpenInspectorSdk>;
type ManagementClients = NonNullable<Parameters<typeof createFirstOpenRdsManagement>[0]["clients"]>;
type RepositorySql = Parameters<typeof createFirstOpenRdsRepository>[0];

export type Section8NativeFoundation = {
  platform: ProviderResponse;
  cell: ProviderResponse;
  cellOriginal: { TemplateBody: object | string };
};

function createdWorkload(environment: FirstOpenEnvironmentScope, input: CreateStackCommandInput, release: SoftwareRelease) {
  assert.ok(input.StackName && input.TemplateBody);
  const { account, region, ingress } = environment;
  const stackId = `arn:aws:cloudformation:${region}:${account}:stack/${input.StackName}/11111111-2222-4333-8444-555555555555`;
  const parameters = Object.fromEntries(input.Parameters!.map(row => [row.ParameterKey, row.ParameterValue]));
  const template = JSON.parse(input.TemplateBody) as {
    Parameters?: Record<string, { Type: string }>;
    Resources: Record<string, { Type: string; Properties: Record<string, unknown> }>;
  };
  const cluster = ingress.clusterArn.split("/").at(-1)!;
  const ecs = `arn:aws:ecs:${region}:${account}:`;
  const serviceName = String(template.Resources.TenantService.Properties.ServiceName);
  const family = String(template.Resources.TenantTaskDefinition.Properties.Family);
  const groupName = String(template.Resources.TenantTargetGroup.Properties.Name);
  const digest = (name: string) => createHash("sha256").update(`${input.StackName}:${name}`).digest("hex");
  const serviceArn = ecs + `service/${cluster}/${serviceName}`;
  const definitionArn = ecs + `task-definition/${family}:1`;
  const taskArn = ecs + `task/${cluster}/${digest("task").slice(0, 32)}`;
  const targetArn = `arn:aws:elasticloadbalancing:${region}:${account}:targetgroup/${groupName}/${digest("target").slice(0, 16)}`;
  const subnet = String(parameters.SubnetIds).split(",")[0];
  const address = `10.71.8.${20 + Number.parseInt(digest("net").slice(0, 2), 16) % 200}`;
  const eniId = `eni-${digest("net").slice(0, 17)}`;
  const prefix = ingress.httpsListenerArn.replace(":listener/", ":listener-rule/") + "/";
  const resourceIds: Record<string, string> = {
    TenantService: serviceArn, TenantTaskDefinition: definitionArn, TenantTargetGroup: targetArn,
  };
  const resources = Object.entries(template.Resources).map(([LogicalResourceId, item]) => ({
    LogicalResourceId, ResourceType: item.Type, ResourceStatus: "CREATE_COMPLETE",
    PhysicalResourceId: resourceIds[LogicalResourceId] ?? (item.Type === "AWS::ElasticLoadBalancingV2::ListenerRule"
      ? prefix + digest(LogicalResourceId).slice(0, 16) : LogicalResourceId + "-" + digest(LogicalResourceId).slice(0, 8)),
  }));
  const ref = (key: string) => {
    const value = parameters[key] ?? resourceIds[key];
    assert.equal(typeof value, "string", `reviewed template parameter ${key}`);
    return value as string;
  };
  const resolve = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(resolve);
    if (!value || typeof value !== "object") return value;
    const object = value as Record<string, unknown>;
    if (typeof object.Ref === "string") {
      const parameterType = template.Parameters?.[object.Ref]?.Type;
      return parameterType === "List<AWS::EC2::Subnet::Id>" ? ref(object.Ref).split(",") : ref(object.Ref);
    }
    if (typeof object["Fn::Sub"] === "string") return object["Fn::Sub"].replace(/\$\{([^}]+)\}/g, (_, key) => ref(key));
    if (Array.isArray(object["Fn::Split"])) {
      const [separator, value] = object["Fn::Split"];
      const source = resolve(value);
      assert.equal(typeof separator, "string");
      assert.equal(typeof source, "string");
      return (source as string).split(separator);
    }
    return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, resolve(item)]));
  };
  type CfnPair = { Name: string; Value: string };
  const td = resolve(template.Resources.TenantTaskDefinition.Properties) as {
    NetworkMode: string; ExecutionRoleArn: string; TaskRoleArn: string;
    ContainerDefinitions: { Name: string; Image: string; Environment: CfnPair[];
      Secrets: { Name: string; ValueFrom: string }[]; PortMappings: { ContainerPort: number; Protocol: string }[] }[];
  };
  const target = resolve(template.Resources.TenantTargetGroup.Properties) as {
    VpcId: string; Port: number; Protocol: string; TargetType: string; HealthCheckPath: string;
  };
  const service = resolve(template.Resources.TenantService.Properties) as {
    DesiredCount: number; PlatformVersion: string;
    NetworkConfiguration: { AwsvpcConfiguration: { Subnets: string[]; SecurityGroups: string[]; AssignPublicIp: string } };
    LoadBalancers: { ContainerName: string; ContainerPort: number; TargetGroupArn: string }[];
  };
  const rules = resources.filter(row => row.ResourceType === "AWS::ElasticLoadBalancingV2::ListenerRule").map(row => {
    const rule = resolve(template.Resources[row.LogicalResourceId].Properties) as
      { Priority: number; Conditions: unknown[]; Actions: unknown[]; ListenerArn: string };
    assert.equal(rule.ListenerArn, ingress.httpsListenerArn);
    return { RuleArn: row.PhysicalResourceId, Priority: String(rule.Priority), IsDefault: false,
      Conditions: rule.Conditions, Actions: rule.Actions };
  });
  const timestamp = new Date("2026-01-01T12:00:00Z");
  const stack: Stack = { StackName: input.StackName, StackId: stackId, StackStatus: "CREATE_COMPLETE", CreationTime: timestamp,
    LastUpdatedTime: timestamp, RoleARN: input.RoleARN, EnableTerminationProtection: input.EnableTerminationProtection,
    Parameters: input.Parameters, Tags: input.Tags };
  const network = service.NetworkConfiguration.AwsvpcConfiguration;
  assert.ok(Array.isArray(network.Subnets));
  assert.ok(network.Subnets.includes(subnet));
  return {
    stack, resources, template, serviceArn, definitionArn, taskArn, targetArn, serviceName, address, eniId, target, rules,
    hostname: ref("TenantHostname"), runtimeSecret: ref("TenantRuntimeSecretArn"),
    service: { serviceArn, serviceName, clusterArn: ingress.clusterArn, taskDefinition: definitionArn, status: "ACTIVE",
      desiredCount: service.DesiredCount, runningCount: service.DesiredCount, pendingCount: 0, platformVersion: service.PlatformVersion,
      deployments: [{ status: "PRIMARY", rolloutState: "COMPLETED", taskDefinition: definitionArn }],
      capacityProviderStrategy: [{ capacityProvider: "FARGATE", base: 1, weight: 1 }],
      loadBalancers: service.LoadBalancers.map(row => ({
        containerName: row.ContainerName, containerPort: row.ContainerPort, targetGroupArn: row.TargetGroupArn,
      })), networkConfiguration: { awsvpcConfiguration: {
        assignPublicIp: network.AssignPublicIp, securityGroups: network.SecurityGroups, subnets: network.Subnets,
      } } },
    definition: { taskDefinitionArn: definitionArn, family, status: "ACTIVE", networkMode: td.NetworkMode,
      executionRoleArn: td.ExecutionRoleArn, taskRoleArn: td.TaskRoleArn, runtimePlatform: { cpuArchitecture: "X86_64", operatingSystemFamily: "LINUX" },
      containerDefinitions: td.ContainerDefinitions.map(container => ({
        name: container.Name, image: container.Image, environment: container.Environment.map(row => ({ name: row.Name, value: row.Value })),
        secrets: container.Secrets.map(row => ({ name: row.Name, valueFrom: row.ValueFrom })),
        portMappings: container.PortMappings.map(row => ({ containerPort: row.ContainerPort, protocol: row.Protocol })),
      })) },
    task: { taskArn, clusterArn: ingress.clusterArn, group: "service:" + serviceName, taskDefinitionArn: definitionArn,
      desiredStatus: "RUNNING", lastStatus: "RUNNING", launchType: "FARGATE", platformFamily: "Linux",
      attachments: [{ type: "ElasticNetworkInterface", status: "ATTACHED", details: [
        { name: "subnetId", value: subnet }, { name: "networkInterfaceId", value: eniId }, { name: "privateIPv4Address", value: address },
      ] }], containers: [{ name: "speedfeast-backend", lastStatus: "RUNNING", image: ref("ImageUri"),
        imageDigest: release.image.platformDigest, networkInterfaces: [{ privateIpv4Address: address }] }] },
    eni: { NetworkInterfaceId: eniId, OwnerId: account, VpcId: ingress.vpcId, SubnetId: subnet, Status: "in-use", PrivateIpAddress: address,
      Attachment: { Status: "attached" }, Groups: network.SecurityGroups.map(GroupId => ({ GroupId })) },
    runtimeVersion: td.ContainerDefinitions[0].Secrets.find(row => row.Name === "DATABASE_URL")?.ValueFrom.split(":").at(-1),
  };
}

/** Provider responses for one order. No authorization or business outcome is selected here. */
export function createSection8NativeCloud({
  environment, foundation, publicSubnets, instanceId, executionId, baseline, readSecret, readTenantStack, workloadImage, onCreate,
}: {
  environment: FirstOpenEnvironmentScope;
  foundation: Section8NativeFoundation;
  publicSubnets: readonly string[];
  instanceId: string;
  executionId: string;
  baseline: { versions: { archive: string; manifest: string }; archiveBytes: Buffer; manifestBytes: Buffer };
  readSecret: (arn: string, versionId: string) => Promise<string> | string;
  readTenantStack?: (name: string) => Stack | undefined;
  workloadImage?: { release: SoftwareRelease; manifest: string; baselineCommitted(): boolean };
  onCreate?: (input: CreateStackCommandInput, stackId: string) => Promise<void> | void;
}) {
  const { account, region, ingress, cellStackId, platformStackId } = environment;
  const workloadName = firstOpenTenantStackName(environment, instanceId);
  const tenantNames = [workloadName, firstOpenTenantExecutionStackName(environment, instanceId),
    firstOpenTenantMediaStackName(environment, instanceId)];
  const arn = `arn:aws:sts::${account}:assumed-role/${environment.webRoleArn.split("/").at(-1)}/${executionId}`;
  const requests: string[] = [];
  let workload: ReturnType<typeof createdWorkload> | undefined;
  const requiredWorkload = () => { assert.ok(workload, "tenant workload read before authorized synthetic provider write"); return workload; };
  const stack = (name: string): ProviderResponse => {
    if (name === cellStackId) return foundation.cell;
    if (name === platformStackId) return foundation.platform;
    if (workload && [workloadName, workload.stack.StackId].includes(name)) return { Stacks: [workload.stack] };
    assert.ok(tenantNames.includes(name), "scope of CloudFormation stack observation");
    const observed = readTenantStack?.(name);
    if (observed) {
      assert.equal(observed.StackName, name);
      return { Stacks: [observed] };
    }
    throw Object.assign(Error(`Stack with id ${name} does not exist`), { name: "ValidationError" });
  };
  const caller = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    return { Account: account, Arn: arn };
  };
  const rule = (GroupId: string, port: number) => ({
    IpProtocol: "tcp", FromPort: port, ToPort: port, UserIdGroupPairs: [{ GroupId, UserId: account }],
  });
  const fixedResponse = { Type: "fixed-response", FixedResponseConfig: { StatusCode: "404" } };
  const listenerRuleRoot = ingress.httpsListenerArn.replace(":listener/", ":listener-rule/") + "/";
  const foundationRules = [
    { RuleArn: listenerRuleRoot + "0".repeat(16), IsDefault: true, Priority: "default", Conditions: [], Actions: [fixedResponse] },
    { RuleArn: listenerRuleRoot + "1".repeat(16), IsDefault: false, Priority: "10",
      Conditions: [{ Field: "host-header", HostHeaderConfig: { Values: [environment.platformHost] } }],
      Actions: [{ Type: "forward", TargetGroupArn: ingress.webTargetGroupArn }] },
  ];
  const read: Cloud["read"] = async (service, operation, query, signal) => {
    signal.throwIfAborted();
    const action = `${service}:${operation}`;
    requests.push(action);
    switch (action) {
      case "cloudformation:describe-stacks":
        assert.equal(typeof query.StackName, "string");
        return stack(String(query.StackName));
      case "cloudformation:get-template":
        if (workload && query.StackName === workload.stack.StackId) {
          assert.equal(query.TemplateStage, "Original");
          return { TemplateBody: workload.template };
        }
        assert.deepEqual(query, { StackName: cellStackId, TemplateStage: "Original" });
        return foundation.cellOriginal;
      case "cloudformation:list-stack-resources":
        assert.deepEqual(query, { StackName: requiredWorkload().stack.StackId });
        return { StackResourceSummaries: requiredWorkload().resources };
      case "cloudformation:list-change-sets":
        assert.deepEqual(query, { StackName: requiredWorkload().stack.StackId });
        return { Summaries: [] };
      case "elbv2:describe-load-balancers":
        assert.deepEqual(query, { LoadBalancerArns: [ingress.albArn] });
        return { LoadBalancers: [{ LoadBalancerArn: ingress.albArn, Scheme: "internet-facing", DNSName: ingress.dnsName,
          VpcId: ingress.vpcId, Type: "application", CanonicalHostedZoneId: ingress.canonicalHostedZoneId, State: { Code: "active" },
          SecurityGroups: [ingress.albSecurityGroupId], AvailabilityZones: publicSubnets.map((SubnetId, i) => ({
            SubnetId, ZoneName: region + (i === 0 ? "a" : "b"),
          })) }] };
      case "elbv2:describe-listeners":
        assert.deepEqual(query, { LoadBalancerArn: ingress.albArn });
        return { Listeners: [{ ListenerArn: ingress.httpsListenerArn, LoadBalancerArn: ingress.albArn, Port: 443,
          Protocol: "HTTPS", DefaultActions: [fixedResponse] }] };
      case "elbv2:describe-rules":
        if (query.RuleArns) {
          const rules = requiredWorkload().rules;
          assert.deepEqual(query, { RuleArns: rules.map(value => value.RuleArn) });
          return { Rules: rules };
        }
        assert.deepEqual(query, { ListenerArn: ingress.httpsListenerArn, PageSize: 100 });
        return { Rules: [...foundationRules, ...(workload?.rules ?? [])] };
      case "elbv2:describe-target-groups":
        assert.deepEqual(query, { TargetGroupArns: [requiredWorkload().targetArn] });
        return { TargetGroups: [{ ...requiredWorkload().target, TargetGroupArn: requiredWorkload().targetArn,
          LoadBalancerArns: [ingress.albArn] }] };
      case "elbv2:describe-target-health":
        assert.deepEqual(query, { TargetGroupArn: requiredWorkload().targetArn });
        return { TargetHealthDescriptions: [{ Target: { Id: requiredWorkload().address, Port: 3000 },
          TargetHealth: { State: "healthy" } }] };
      case "ecs:describe-services":
        assert.deepEqual(query, { cluster: ingress.clusterArn, services: [requiredWorkload().serviceArn] });
        return { services: [requiredWorkload().service] };
      case "ecs:describe-task-definition":
        assert.deepEqual(query, { taskDefinition: requiredWorkload().definitionArn });
        return { taskDefinition: requiredWorkload().definition };
      case "ecs:list-tasks":
        assert.deepEqual(query, { cluster: ingress.clusterArn, serviceName: requiredWorkload().serviceName,
          desiredStatus: "RUNNING", ...(query.maxResults === 16 && { maxResults: 16 }) });
        return { taskArns: [requiredWorkload().taskArn] };
      case "ecs:describe-tasks":
        assert.deepEqual(query, { cluster: ingress.clusterArn, tasks: [requiredWorkload().taskArn] });
        return { tasks: [requiredWorkload().task] };
      case "rds:describe-db-instances":
        assert.deepEqual(query, { DBInstanceIdentifier: environment.rds.identifier });
        return { DBInstances: [{ DBInstanceArn: `arn:aws:rds:${region}:${account}:db:${environment.rds.identifier}`,
          DBInstanceIdentifier: environment.rds.identifier, DbiResourceId: environment.rds.resourceId, Engine: "postgres",
          EngineVersion: "16.14", DBInstanceStatus: "available", PubliclyAccessible: false, StorageEncrypted: true,
          DeletionProtection: true, Endpoint: { Address: environment.rds.host, Port: 5432 }, DBSubnetGroup: { VpcId: ingress.vpcId } }] };
      case "ec2:describe-security-groups":
        assert.deepEqual(query, { GroupIds: [ingress.albSecurityGroupId, ingress.webSecurityGroupId, ingress.tenantSecurityGroupId] });
        return { SecurityGroups: [
          { GroupId: ingress.albSecurityGroupId, IpPermissions: [], IpPermissionsEgress: [] },
          { GroupId: ingress.webSecurityGroupId, IpPermissions: [], IpPermissionsEgress: [rule(ingress.tenantSecurityGroupId, 9443)] },
          { GroupId: ingress.tenantSecurityGroupId, IpPermissions: [rule(ingress.albSecurityGroupId, 3000), rule(ingress.webSecurityGroupId, 9443)],
            IpPermissionsEgress: [] },
        ].map(group => ({ ...group, OwnerId: account, VpcId: ingress.vpcId })) };
      case "ec2:describe-network-interfaces":
        assert.deepEqual(query, { NetworkInterfaceIds: [requiredWorkload().eniId] });
        return { NetworkInterfaces: [requiredWorkload().eni] };
      case "route53:list-resource-record-sets":
        assert.deepEqual(query, { HostedZoneId: environment.hostedZoneId, StartRecordName: requiredWorkload().hostname + ".",
          StartRecordType: "A", MaxItems: "1" });
        return { ResourceRecordSets: [{ Name: requiredWorkload().hostname + ".", Type: "A",
          AliasTarget: { DNSName: `dualstack.${ingress.dnsName}.`, HostedZoneId: ingress.canonicalHostedZoneId } }] };
      case "secretsmanager:describe-secret": {
        const pin = query.SecretId === environment.controlPublicKey.arn ? environment.controlPublicKey :
          { arn: requiredWorkload().runtimeSecret, versionId: requiredWorkload().runtimeVersion };
        assert.ok(pin.versionId);
        assert.deepEqual(query, { SecretId: pin.arn });
        return { ARN: pin.arn, VersionIdsToStages: { [pin.versionId]: ["AWSCURRENT"] } };
      }
      case "s3api:list-objects-v2":
        assert.deepEqual(query, { Bucket: environment.mediaBucket, Prefix: `tenants/${instanceId}/`, MaxKeys: 0, ExpectedBucketOwner: account });
        return { Name: environment.mediaBucket, Prefix: query.Prefix, KeyCount: 0 };
      case "ecr:batch-get-image": {
        assert.ok(workloadImage && workload);
        const { image } = workloadImage.release;
        assert.deepEqual(query, { registryId: account, repositoryName: image.repository.split("amazonaws.com/")[1],
          imageIds: [{ imageDigest: image.manifestDigest }] });
        return { images: [{ imageManifest: workloadImage.manifest, imageId: { imageDigest: image.manifestDigest } }] };
      }
      case "iam:simulate-principal-policy": {
        const resources = query.ResourceArns as string[], actions = query.ActionNames as string[];
        assert.equal(query.PolicySourceArn, environment.cleanupCallerArn);
        assert.equal(resources.length, 1);
        assert.ok(tenantNames.some(name => resources[0].startsWith(`arn:aws:cloudformation:${region}:${account}:stack/${name}/`)));
        assert.deepEqual(actions, ["cloudformation:DescribeStacks", "cloudformation:DeleteStack"]);
        return { EvaluationResults: actions.map(EvalActionName => ({
          EvalActionName, EvalResourceName: resources[0], EvalDecision: "allowed",
        })) };
      }
      default: throw Error(`unmodeled offline provider request ${action}`);
    }
  };
  const openInspectorCloud: typeof createFirstOpenInspectorSdk = (_credentials, route53Endpoint, routing, scopeRegion) => {
    assert.equal(route53Endpoint, FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT);
    assert.equal(routing, "official");
    assert.equal(scopeRegion, region);
    return { read, caller };
  };
  const clients: ManagementClients = {
    async identity(_command, signal) { return { $metadata: {}, ...await caller(signal) }; },
    async describe({ input }, signal) { signal.throwIfAborted(); return { $metadata: {}, ...stack(String(input.StackName)) }; },
    async baseline({ input }, signal) {
      signal.throwIfAborted();
      const kind = input.Key === baselineObjects.archive.key ? "archive" : "manifest";
      assert.equal(input.Bucket, environment.baselineBucket);
      assert.equal(input.Key, baselineObjects[kind].key);
      assert.equal(input.ExpectedBucketOwner, account);
      assert.equal(input.VersionId, baseline.versions[kind]);
      const bytes = kind === "archive" ? baseline.archiveBytes : baseline.manifestBytes;
      return { $metadata: {}, VersionId: baseline.versions[kind], ContentLength: bytes.length,
        Body: Readable.from([bytes]) } as Awaited<ReturnType<ManagementClients["baseline"]>>;
    },
    async secret({ input }, signal) {
      assert.ok(input.SecretId && input.VersionId);
      signal.throwIfAborted();
      return { $metadata: {}, ARN: input.SecretId, VersionId: input.VersionId, SecretString: await readSecret(input.SecretId, input.VersionId) };
    },
    async create({ input }, signal) {
      signal.throwIfAborted();
      assert.ok(workloadImage && workloadImage.baselineCommitted(), "offline workload creation before verified baseline commit");
      assert.equal(workload, undefined);
      assert.deepEqual([input.StackName, input.RoleARN, input.EnableTerminationProtection],
        [workloadName, environment.cloudFormationRoleArn, false]);
      workload = createdWorkload(environment, input, workloadImage.release);
      await onCreate?.(structuredClone(input), workload.stack.StackId!);
      return { $metadata: {}, StackId: workload.stack.StackId };
    },
  };
  return { openInspectorCloud, clients, requests, getWorkload: () => workload };
}

export function createSection8NativeDynamo(tableArn: string) {
  type Item = NonNullable<PutCommand["input"]["Item"]>;
  let stored: Item | undefined;
  let writes = 0, reads = 0;
  const deps: AwsSdkDynamoDbEpochAuthorityDependencies = {
    client: { async send(command, options) {
      options?.abortSignal?.throwIfAborted();
      if (command instanceof GetCommand) {
        assert.equal(command.input.TableName, tableArn);
        assert.equal(command.input.ConsistentRead, true);
        assert.match(String(command.input.Key?.authority_key), /^tenant:[a-f0-9]{64}$/);
        reads++;
        return stored?.authority_key === command.input.Key?.authority_key ? { Item: structuredClone(stored) } : {};
      }
      assert.ok(command instanceof PutCommand);
      assert.equal(command.input.TableName, tableArn);
      assert.equal(command.input.ConditionExpression, "attribute_not_exists(#authorityKey)");
      assert.equal(stored, undefined);
      const item = command.input.Item;
      assert.ok(item);
      assert.match(String(item.authority_key), /^tenant:[a-f0-9]{64}$/);
      assert.equal(item.schema_version, 1);
      assert.equal(item.revision, 1);
      assert.equal(typeof item.record_json, "string");
      stored = structuredClone(item);
      writes++;
      return {};
    } },
    commands: { get: GetCommand as unknown as AwsSdkDynamoDbEpochAuthorityDependencies["commands"]["get"],
      put: PutCommand as unknown as AwsSdkDynamoDbEpochAuthorityDependencies["commands"]["put"] },
  };
  return { deps, counts: () => ({ reads, writes }) };
}

/** Store per-order SQL effects from the real native repository, including the
 * lease, generation and distinct pending/active external-operation rows. */
export function createSection8NativeRepositorySql({
  context, environment, executionId, jobId, now, writeBefore, base,
}: {
  context: DeploymentExecutionContext; environment: FirstOpenEnvironmentScope; executionId: string; jobId: string;
  now: () => number; writeBefore: number; base: RepositorySql;
}) {
  const { deployment, appInstance, workspace } = context;
  const owner = deployment.id;
  const steps = new Map<string, { id: string; status: string; output: unknown }>();
  let leaseToken: string | undefined, capacityLimit: number | undefined;
  let resource: Record<string, unknown> | undefined, external: Record<string, unknown> | undefined;
  const effects = { reservations: 0, resourceGenerations: 0, pendingEpochs: 0, activeEpochs: 0, lifecycle: [] as string[] };
  const lease = (dep: unknown, job: unknown, worker: unknown, token: unknown, attempt: unknown) => {
    assert.deepEqual([dep, job, worker, attempt], [owner, jobId, executionId, 1]);
    assert.equal(typeof token, "string");
    assert.match(String(token), /^lease_[a-f0-9]{32}$/);
    leaseToken ??= String(token);
    assert.equal(token, leaseToken);
    assert.ok(now() < writeBefore);
  };
  const rows = (row?: Record<string, unknown>) => ({ rows: row ? [row] : [] });
  const observedTime = (timestamp: unknown) => {
    assert.ok(typeof timestamp === "number" && Number.isSafeInteger(timestamp) &&
      timestamp >= writeBefore - 3_600_000 && timestamp <= now() && timestamp < writeBefore);
  };
  const verifyResource = (instance: unknown, generation: unknown, marker: unknown, hash: unknown) => {
    assert.ok(resource);
    assert.deepEqual([instance, generation, marker, hash],
      [appInstance.id, 1, resource.tenant_resource_ownership_marker, resource.tenant_resource_stable_identity_hash]);
  };
  const sql: RepositorySql = { async query(statement, args) {
    if (statement.startsWith("SELECT d.id,")) {
      const observed = await base.query(statement, args);
      assert.equal(observed.rows?.length, 1);
      const operation = external?.external_state === "active"
        ? Object.fromEntries(Object.entries(external).map(([key, val]) => [`tenant_${key}`, val])) : {};
      return rows({ ...observed.rows![0], ...resource, ...operation, deployment_status: deployment.status });
    }
    if (statement.includes("INSERT INTO deployment_environment_capacity_reservations")) {
      const [dep, env, maxTenants, job, worker, token, attempt, binding] = args;
      lease(dep, job, worker, token, attempt);
      assert.equal(env, environment.environmentId);
      assert.equal(binding, canonicalJson(environment));
      assert.ok(typeof maxTenants === "number" && maxTenants > context.activeTenantCount);
      if (capacityLimit === undefined) effects.reservations++;
      capacityLimit ??= maxTenants;
      assert.equal(maxTenants, capacityLimit);
      return rows({ deployment_id: owner });
    }
    if (statement.includes("INSERT INTO deployment_tenant_resources")) {
      const [dep, job, worker, timestamp, instance, env, wsp, product, cell, db, role, secret, hash, token, attempt] = args;
      lease(dep, job, worker, token, attempt);
      observedTime(timestamp);
      assert.ok(capacityLimit);
      const identity = await deriveTenantResourceIdentity(context);
      assert.deepEqual([instance, env, wsp, product, cell, db, role, secret, hash],
        [identity.appInstanceId, identity.environmentId, identity.workspaceId, identity.productId, identity.cellKey,
          identity.databaseName, identity.roleName, identity.secretName, identity.stableIdentityHash]);
      const existing = Boolean(resource);
      if (!resource) {
        effects.resourceGenerations++;
        resource = { tenant_resource_app_instance_id: appInstance.id, tenant_resource_workspace_id: workspace.id,
          tenant_resource_product_id: appInstance.productId, tenant_resource_environment_id: environment.environmentId,
          tenant_resource_cell_key: environment.cellKey, tenant_resource_database_name: db, tenant_resource_role_name: role,
          tenant_resource_secret_name: secret, tenant_resource_stable_identity_hash: hash, tenant_resource_generation: 1,
          tenant_resource_ownership_marker: deriveTenantOwnershipMarker(identity, 1),
          tenant_resource_created_by_deployment_id: owner, tenant_resource_owner_deployment_id: owner,
          tenant_resource_lifecycle_status: "planned", tenant_resource_created_at: timestamp, tenant_resource_updated_at: timestamp,
          tenant_resource_destroyed_at: null, tenant_resource_evidence: {} };
      }
      return rows({ ...resource, claim_outcome: existing ? "reused" : "created", previous_owner_deployment_id: null });
    }
    if (statement.includes("INSERT INTO deployment_tenant_external_operations (")) {
      const [dep, job, worker, instance, generation, marker, hash, intent, operationHash, token, attempt] = args;
      lease(dep, job, worker, token, attempt);
      verifyResource(instance, generation, marker, hash);
      assert.equal(external, undefined);
      assert.equal(intent, "provision");
      assert.match(String(operationHash), /^[a-f0-9]{64}$/);
      external = { external_epoch: 1, external_intent: intent, external_owner_deployment_id: owner,
        external_operation_hash: operationHash, external_marker: `tl_epoch_${String(hash).slice(0, 24)}_g1_e1`,
        external_state: "pending_external", external_evidence_hash: null, external_evidence: {} };
      effects.pendingEpochs++;
      return rows({ ...external, lease_owned: true, claim_outcome: "created" });
    }
    if (statement.includes("SET state = 'active', evidence_hash")) {
      const [dep, job, worker, instance, generation, marker, hash, epoch, intent, operationHash, operationMarker, proofHash, token, attempt, proof] = args;
      lease(dep, job, worker, token, attempt);
      verifyResource(instance, generation, marker, hash);
      assert.equal(external?.external_state, "pending_external");
      assert.deepEqual([epoch, intent, operationHash, operationMarker],
        [1, "provision", external!.external_operation_hash, external!.external_marker]);
      assert.equal(await sha256Hex(JSON.parse(String(proof))), proofHash);
      external = { ...external, external_state: "active", external_evidence_hash: proofHash, external_evidence: proof };
      effects.activeEpochs++;
      return rows({ ...external, pointer_written: true });
    }
    if (statement.includes("SELECT operation.epoch")) {
      const [job, instance, dep, generation, marker, hash, epoch, intent, operationHash, operationMarker, worker, token, attempt] = args;
      lease(dep, job, worker, token, attempt);
      verifyResource(instance, generation, marker, hash);
      assert.equal(external?.external_state, "active");
      assert.deepEqual([epoch, intent, operationHash, operationMarker],
        [1, "provision", external!.external_operation_hash, external!.external_marker]);
      return rows({ epoch });
    }
    if (statement.includes("UPDATE app_instance_deployments AS deployment")) {
      const [to, , , timestamp, dep, from, job, worker, token, attempt] = args;
      lease(dep, job, worker, token, attempt);
      observedTime(timestamp);
      assert.ok(Array.isArray(from) && from.includes(deployment.status));
      deployment.status = to as typeof deployment.status;
      return rows({ id: owner });
    }
    if (statement.includes("INSERT INTO deployment_step_runs (")) {
      const [job, dep, worker, attempt, id, , hash, token] = args;
      lease(dep, job, worker, token, attempt);
      assert.equal(typeof id, "string");
      assert.match(String(hash), /^[a-f0-9]{64}$/);
      const current = steps.get(id as string) ?? { id: id as string, status: "running", output: {} };
      steps.set(id as string, current);
      return rows(current);
    }
    if (statement.includes("UPDATE deployment_step_runs AS step")) {
      const [job, dep, worker, token, attempt, status, output, , , id] = args;
      lease(dep, job, worker, token, attempt);
      const current = steps.get(String(id));
      assert.equal(current?.status, "running");
      steps.set(String(id), { id: String(id), status: String(status), output });
      return rows({ id });
    }
    if (statement.includes("UPDATE deployment_jobs AS job") && statement.includes("SET lease_expires_at = CASE")) {
      const [, job, dep, worker, token, attempt, notAfter, exact] = args;
      lease(dep, job, worker, token, attempt);
      assert.deepEqual([notAfter, exact], [writeBefore, true]);
      return rows({ id: jobId });
    }
    if (statement.includes("EXISTS (SELECT 1 FROM updated) AS persisted")) {
      const [dep, job, worker, timestamp, instance, generation, marker, env, wsp, product, cell, database, role, secret, hash,
        runtimeSecret, status, baselineDigest, migrationContract, evidenceHash, evidence, error, ,
        token, attempt, epoch, operationHash, operationMarker] = args;
      lease(dep, job, worker, token, attempt);
      verifyResource(instance, generation, marker, hash);
      assert.deepEqual([env, wsp, product, cell, database, role, secret],
        [environment.environmentId, workspace.id, appInstance.productId, environment.cellKey, resource!.tenant_resource_database_name,
          resource!.tenant_resource_role_name, resource!.tenant_resource_secret_name]);
      const expectedSecret = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${secret}/g${generation}-`;
      assert.ok(typeof runtimeSecret === "string" && runtimeSecret.startsWith(expectedSecret));
      assert.match(runtimeSecret.slice(expectedSecret.length), /^[A-Za-z0-9]{6}$/);
      assert.equal(external?.external_state, "active");
      assert.deepEqual([epoch, operationHash, operationMarker], [1, external!.external_operation_hash, external!.external_marker]);
      assert.match(String(evidenceHash), /^[a-f0-9]{64}$/);
      assert.deepEqual(JSON.parse(String(evidence)), {
        databaseName: database, roleName: role, ownershipMarker: marker, resourceGeneration: generation,
        resourceOwnerDeploymentId: dep, externalEpoch: epoch, externalMarker: operationMarker, externalOperationHash: operationHash,
        lifecycleState: status === "database_empty" ? "empty" : status, baselineDigest, migrationContract,
      });
      effects.lifecycle.push(String(status));
      Object.assign(resource!, { tenant_resource_runtime_secret_ref: runtimeSecret, tenant_resource_lifecycle_status: status,
        tenant_resource_baseline_digest: baselineDigest, tenant_resource_migration_contract: migrationContract,
        tenant_resource_evidence_hash: evidenceHash, tenant_resource_evidence: evidence, tenant_resource_last_error: error,
        tenant_resource_updated_at: timestamp });
      return rows({ lease_owned: true, persisted: true });
    }
    return base.query(statement, args);
  } };
  return { sql, effects };
}
