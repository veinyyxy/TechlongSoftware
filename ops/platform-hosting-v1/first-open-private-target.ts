import type { Stack, StackResourceSummary } from "@aws-sdk/client-cloudformation";
import type { Service, Task, TaskDefinition } from "@aws-sdk/client-ecs";
import { firstOpenControlAudience } from "../../lib/deployments/execution/control-jwt.ts";
import { readFirstOpenEcsTaskArns } from "./first-open-ecs-task-list.ts";
import { isFirstOpenPrivateV4 } from "./first-open-https-scope.ts";
import type { InspectorRead } from "./first-open-inspector-sdk.ts";

export const FIRST_OPEN_PRIVATE_CONTROL_PORT = 9443;

export interface FirstOpenPrivateTargetBinding {
  account: string;
  region: string;
  vpcId: string;
  clusterArn: string;
  subnetIds: readonly string[];
  securityGroupId: string;
  stackName: string;
  stackId?: string;
  instanceId: string;
  workspaceId: string;
  productId: string;
  cellKey: string;
  ownerDeploymentId: string;
  operationMarker: string;
  operationHash: string;
  executionId: string;
  hostname: string;
  image: string;
  applicationSecret: { arn: string; versionId: string };
  executionRoleArn?: string;
}

type PrivateTargetReadOptions = { read: InspectorRead; assertActive?: (signal: AbortSignal) => Promise<void> };

type NetworkInterfaceObservation = {
  NetworkInterfaceId?: string;
  OwnerId?: string;
  VpcId?: string;
  SubnetId?: string;
  Status?: string;
  PrivateIpAddress?: string;
  Attachment?: { Status?: string };
  Groups?: { GroupId?: string }[];
};
export type FirstOpenPrivateAddress = { address: string; taskArn: string; eniId: string };
type ExpectedAddress = FirstOpenPrivateAddress & { subnet: string };

const completeStack = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"]);
const resourceStatus = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE"]);
const hostPattern = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const namePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/;
const zoneId = /^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const networkId = /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const maxRunning = 16;

function fail(reason: string, retryable = false): never {
  const code = `ECS_FIRST_OPEN_PRIVATE_TARGET_${reason}`;
  throw Object.assign(Error(code), { code, retryable });
}

function assert(value: unknown, reason: string): asserts value {
  if (!value) fail(reason);
}

function sameValues(supplied: readonly unknown[] | undefined, expected: readonly unknown[]) {
  return Array.isArray(supplied) && supplied.length === expected.length && expected.every(item => supplied.includes(item));
}

function scopedArn(value: unknown, prefix: string, suffix: RegExp): value is string {
  return typeof value === "string" && value.startsWith(prefix) && suffix.test(value.slice(prefix.length));
}

/** All identity and network parameters come from the fenced server-side deployment binding. */
export function createFirstOpenPrivateTarget(raw: FirstOpenPrivateTargetBinding, options: PrivateTargetReadOptions) {
  const list = createFirstOpenPrivateTargetList(raw, options);
  let nextReplica = 0;
  return async (signal: AbortSignal): Promise<FirstOpenPrivateAddress> => {
    const targets = await list(signal);
    return targets[nextReplica++ % targets.length];
  };
}

/** The rotation check uses the same resolver, but requires the entire healthy roster. */
export function createFirstOpenPrivateTargetList(raw: FirstOpenPrivateTargetBinding, {
  read, assertActive = async () => {},
}: PrivateTargetReadOptions, expectedServiceArn?: string): (signal: AbortSignal) => Promise<FirstOpenPrivateAddress[]> {
  const binding = structuredClone(raw);
  const { account, region, vpcId, clusterArn, subnetIds, securityGroupId, stackName, stackId, instanceId,
    workspaceId, productId, cellKey, ownerDeploymentId, operationMarker, operationHash, executionId, hostname, image, applicationSecret,
    executionRoleArn } = binding;
  assert(/^\d{12}$/.test(account) && /^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region) && !/^(cn|us-gov|us-iso)/.test(region) &&
    /^vpc-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(vpcId) && /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(securityGroupId) &&
    Array.isArray(subnetIds) && subnetIds.length >= 2 && subnetIds.length <= 16 && subnetIds.every(id => zoneId.test(id)) &&
    new Set(subnetIds).size === subnetIds.length && [instanceId, workspaceId, productId, cellKey, ownerDeploymentId, stackName].every(value =>
      typeof value === "string" && namePattern.test(value)) && /^exec_[a-f0-9]{32}$/.test(executionId) && hostPattern.test(hostname) &&
    /^tl_epoch_[a-f0-9]{24}_g[1-9]\d*_e[1-9]\d*$/.test(operationMarker) && /^[a-f0-9]{64}$/.test(operationHash), "BINDING");
  const ecs = `arn:aws:ecs:${region}:${account}:`;
  const secretPrefix = `arn:aws:secretsmanager:${region}:${account}:secret:`;
  const imagePrefix = `${account}.dkr.ecr.${region}.amazonaws.com/`;
  const stackPrefix = `arn:aws:cloudformation:${region}:${account}:stack/${stackName}/`;
  const stackTail = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  assert(scopedArn(clusterArn, ecs + "cluster/", /^[A-Za-z0-9_-]{1,128}$/) &&
    (!stackId || scopedArn(stackId, stackPrefix, stackTail)) &&
    (executionRoleArn === undefined || scopedArn(executionRoleArn, `arn:aws:iam::${account}:role/`, /^[A-Za-z0-9_+=,.@-]{1,64}$/)) &&
    scopedArn(applicationSecret?.arn, secretPrefix, /^[A-Za-z0-9_/.=+@!-]+-[A-Za-z0-9]{6}$/) &&
    /^[A-Za-z0-9-]{32,64}$/.test(applicationSecret.versionId) &&
    scopedArn(image, imagePrefix, /^[a-z0-9_./-]+@sha256:[a-f0-9]{64}$/), "BINDING");
  const cluster = clusterArn.split("/").at(-1)!;
  const expectedTags = {
    AppInstanceId: instanceId, WorkspaceId: workspaceId, ProductId: productId, CellId: cellKey,
    DeploymentId: ownerDeploymentId, ManagedBy: "techlong-provisioner", ExternalOperationIntent: "provision",
    ExternalOperationMarker: operationMarker, ExternalOperationHash: operationHash,
  };
  return async signal => {
    signal.throwIfAborted();
    await assertActive(signal);
    const call = (service: string, operation: string, input: Record<string, unknown>) => {
      signal.throwIfAborted();
      return read(service, operation, input, signal);
    };
    const stackInfo = await call("cloudformation", "describe-stacks", { StackName: stackId ?? stackName }) as
      { Stacks?: Stack[]; NextToken?: string };
    const stack = stackInfo.Stacks?.[0];
    assert(stackInfo.Stacks?.length === 1 && !stackInfo.NextToken && stack?.StackName === stackName &&
      scopedArn(stack.StackId, stackPrefix, stackTail) && (!stackId || stack.StackId === stackId) &&
      completeStack.has(stack.StackStatus ?? "") && Object.entries(expectedTags).every(([key, value]) => {
        const tags = stack.Tags?.filter(tag => tag.Key === key);
        return tags?.length === 1 && tags[0].Value === value;
      }), "STACK_IDENTITY");
    const listed = await call("cloudformation", "list-stack-resources", { StackName: stack.StackId }) as
      { StackResourceSummaries?: StackResourceSummary[]; NextToken?: string };
    assert(!listed.NextToken && Array.isArray(listed.StackResourceSummaries) && listed.StackResourceSummaries.length <= 100, "STACK_RESOURCES");
    function resource(logical: string, type: string) {
      const rows = listed.StackResourceSummaries!.filter(row => row.LogicalResourceId === logical && row.ResourceStatus !== "DELETE_COMPLETE");
      assert(rows.length === 1 && rows[0].ResourceType === type && resourceStatus.has(rows[0].ResourceStatus ?? ""), "STACK_RESOURCES");
      return rows[0].PhysicalResourceId;
    }
    const serviceArn = resource("TenantService", "AWS::ECS::Service");
    const definitionArn = resource("TenantTaskDefinition", "AWS::ECS::TaskDefinition");
    assert(scopedArn(serviceArn, `${ecs}service/${cluster}/`, /^[A-Za-z0-9_-]{1,128}$/) &&
      (expectedServiceArn === undefined || serviceArn === expectedServiceArn) &&
      scopedArn(definitionArn, ecs + "task-definition/", /^[A-Za-z0-9_-]{1,128}:[1-9][0-9]*$/), "SERVICE_BINDING");
    const serviceName = serviceArn.split("/").at(-1)!;
    const [observed, definitions] = await Promise.all([
      call("ecs", "describe-services", { cluster: clusterArn, services: [serviceArn] }) as Promise<{ services?: Service[]; failures?: unknown[] }>,
      call("ecs", "describe-task-definition", { taskDefinition: definitionArn }) as Promise<{ taskDefinition?: TaskDefinition }>,
    ]);
    const service = observed.services?.[0], network = service?.networkConfiguration?.awsvpcConfiguration;
    assert(!observed.failures?.length && observed.services?.length === 1 && service?.serviceArn === serviceArn &&
      service.serviceName === serviceName && service.clusterArn === clusterArn && service.taskDefinition === definitionArn &&
      service.status === "ACTIVE" && network && sameValues(network.securityGroups, [securityGroupId]) && sameValues(network.subnets, subnetIds),
    "SERVICE_BINDING");

    const definition = definitions.taskDefinition;
    const containers = definition?.containerDefinitions?.filter(row => row.name === "speedfeast-backend");
    assert(definition?.taskDefinitionArn === definitionArn && definition.networkMode === "awsvpc" && definition.status === "ACTIVE" &&
      (executionRoleArn === undefined || definition.executionRoleArn === executionRoleArn) &&
      containers?.length === 1, "TASK_DEFINITION");
    const container = containers[0];
    const mapping = container.portMappings?.filter(port => port.containerPort === FIRST_OPEN_PRIVATE_CONTROL_PORT);
    const env = (key: string) => container.environment?.filter(variable => variable.name === key).map(variable => variable.value);
    assert(mapping?.length === 1 && mapping[0].protocol === "tcp" &&
      (mapping[0].hostPort === undefined || mapping[0].hostPort === FIRST_OPEN_PRIVATE_CONTROL_PORT) &&
      image === container.image && sameValues(env("SAAS_INSTANCE_ID"), [instanceId]) &&
      sameValues(env("SAAS_JWT_AUDIENCE"), [firstOpenControlAudience(instanceId, executionId)]) &&
      sameValues(env("TECHLONG_SAAS_CONTROL_TLS_NAME"), [hostname]) &&
      sameValues(env("TECHLONG_SAAS_CONTROL_TLS_PORT"), [String(FIRST_OPEN_PRIVATE_CONTROL_PORT)]), "TASK_DEFINITION");
    const values = (key: string) => container.secrets?.filter(secret => secret.name === key).map(secret => secret.valueFrom);
    const pinnedFields = {
      DATABASE_URL: "database_url", HMAC_SECRET_KEY: "hmac_secret_key",
      TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE: "management_tls_certificate",
      TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY: "management_tls_private_key",
    };
    assert(Object.entries(pinnedFields).every(([name, field]) =>
      !env(name)?.length && sameValues(values(name), [`${applicationSecret.arn}:${field}::${applicationSecret.versionId}`])),
    "TASK_SECRET_BINDING");

    const activeScope = { cluster: clusterArn, serviceName, desiredStatus: "RUNNING", maxResults: maxRunning };
    const taskArns = await readFirstOpenEcsTaskArns({
      readPage: nextToken => call("ecs", "list-tasks", { ...activeScope, ...(nextToken !== undefined && { nextToken }) }) as
        Promise<{ taskArns?: string[]; nextToken?: string }>,
      taskArnPrefix: `${ecs}task/${cluster}/`, pageSize: maxRunning, taskLimit: maxRunning, signal,
      invalid: problem => fail("TASK_LIST" + problem),
    });
    if (expectedServiceArn !== undefined) {
      const primary = service.deployments?.[0];
      assert(service.desiredCount === taskArns.length && service.runningCount === service.desiredCount &&
        service.pendingCount === 0 && service.deployments?.length === 1 && primary?.status === "PRIMARY" &&
        primary.rolloutState === "COMPLETED" && primary.taskDefinition === definitionArn, "NOT_READY");
    }
    if (!taskArns.length) fail("NOT_READY", true);
    const taskRead = await call("ecs", "describe-tasks", { cluster: clusterArn, tasks: taskArns }) as
      { tasks?: Task[]; failures?: unknown[] };
    assert(!taskRead.failures?.length && sameValues(taskRead.tasks?.map(task => task.taskArn), taskArns), "TASK_LIST");
    const candidates: ExpectedAddress[] = [];
    for (const task of taskRead.tasks!) {
      assert(task.clusterArn === clusterArn && task.group === `service:${serviceName}`, "TASK_SERVICE");
      if (expectedServiceArn !== undefined) assert(task.taskDefinitionArn === definitionArn &&
        task.lastStatus === "RUNNING" && task.desiredStatus === "RUNNING" && task.healthStatus === "HEALTHY", "NOT_READY");
      // During a rolling update, skip owned tasks from a previous task definition or ones still starting.
      if (task.taskDefinitionArn !== definitionArn || task.lastStatus !== "RUNNING" || task.desiredStatus !== "RUNNING") continue;
      const interfaces = task.attachments?.filter(attachment => attachment.type === "ElasticNetworkInterface");
      const eni = interfaces?.[0];
      const detail = (key: string) => eni?.details?.filter(entry => entry.name === key);
      const subnet = detail("subnetId"), id = detail("networkInterfaceId"), ip = detail("privateIPv4Address");
      assert(interfaces?.length === 1 && eni?.status === "ATTACHED" && subnet?.length === 1 && subnetIds.includes(subnet[0].value ?? "") &&
        id?.length === 1 && networkId.test(id[0].value ?? "") && ip?.length === 1 && isFirstOpenPrivateV4(ip[0].value ?? ""), "TASK_ENI");
      candidates.push({ taskArn: task.taskArn!, eniId: id[0].value!, subnet: subnet[0].value!, address: ip[0].value! });
    }
    if (!candidates.length) fail("NOT_READY", true);
    const eniIds = candidates.map(item => item.eniId);
    assert(new Set(eniIds).size === candidates.length && new Set(candidates.map(item => item.address)).size === candidates.length, "TASK_ENI");
    const eniRead = await call("ec2", "describe-network-interfaces", { NetworkInterfaceIds: eniIds }) as
      { NetworkInterfaces?: NetworkInterfaceObservation[]; NextToken?: string };
    assert(!eniRead.NextToken && sameValues(eniRead.NetworkInterfaces?.map(eni => eni.NetworkInterfaceId), eniIds), "ENI_INVENTORY");
    for (const candidate of candidates) {
      const eni = eniRead.NetworkInterfaces!.find(row => row.NetworkInterfaceId === candidate.eniId);
      assert(eni?.OwnerId === account && eni.VpcId === vpcId && eni.SubnetId === candidate.subnet &&
        eni.PrivateIpAddress === candidate.address && eni.Status === "in-use" && eni.Attachment?.Status === "attached" &&
        sameValues(eni.Groups?.map(group => group.GroupId), [securityGroupId]), "ENI_OWNERSHIP");
    }
    await assertActive(signal);
    signal.throwIfAborted();
    return candidates.sort((a, b) => a.taskArn.localeCompare(b.taskArn)).map(({ address, taskArn, eniId }) => ({ address, taskArn, eniId }));
  };
}
