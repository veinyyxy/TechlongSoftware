import { CloudFormationClient, DescribeStacksCommand, GetTemplateCommand, ListStackResourcesCommand,
  UpdateStackCommand, type DescribeStacksCommandOutput, type GetTemplateCommandOutput, type ListStackResourcesCommandOutput,
  type UpdateStackCommandOutput } from "@aws-sdk/client-cloudformation";
import { DescribeServicesCommand, DescribeTaskDefinitionCommand, DescribeTasksCommand, ECSClient, ListTasksCommand, type Task,
  type DescribeServicesCommandOutput, type DescribeTaskDefinitionCommandOutput, type DescribeTasksCommandOutput,
  type ListTasksCommandOutput } from "@aws-sdk/client-ecs";
import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient, type GetSecretValueCommandOutput,
  type PutSecretValueCommandOutput } from "@aws-sdk/client-secrets-manager";
import { GetCallerIdentityCommand, STSClient, type GetCallerIdentityCommandOutput } from "@aws-sdk/client-sts";
import { IAMClient } from "@aws-sdk/client-iam";
import type { AwsCredentialIdentityProvider } from "@smithy/types";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { firstOpenControlAudience } from "../../lib/deployments/execution/control-jwt.ts";
import { tenantRuntimeSecretJsonKeys } from "../../lib/deployments/cloudformation/tenant-stack.ts";
import { ecsServiceTaskPageLimit, ecsServiceTaskPageSize, readFirstOpenEcsTaskArns } from "./first-open-ecs-task-list.ts";
import { firstOpenTenantStackName, isFirstOpenTenantHostname, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { createFirstOpenHttpsHandler } from "./first-open-https-scope.ts";
import tenantManagementTls from "./tenant-management-tls.cjs";
import { prepareTenantManagementTlsRotation, publishTenantManagementTlsRotation,
  type TenantManagementTlsPin, type TenantManagementTlsRotation } from "./tenant-management-tls-rotation.ts";
import { openTenantTlsExecutionRole, type TenantTlsExecutionRole, type TenantTlsRolePorts } from "./tenant-management-tls-execution-role.ts";
import { requestTenantTlsManagementProof, requestTenantTlsSourceAdmission } from "./tenant-management-tls-probe-client.ts";

export type TenantManagementTlsAwsPlan = Readonly<{
  environment: FirstOpenEnvironmentScope;
  operatorArn: string;
  instanceId: string;
  workspaceId: string;
  deploymentId: string;
  executionId: string;
  hostname: string;
  stackId: string;
  serviceArn: string;
  templateSha256: string;
  previous: TenantManagementTlsPin;
  candidateVersionId: string;
  executionRole?: TenantTlsExecutionRole;
}>;

export type TenantTlsManagementVerifier = (input: {
  plan: TenantManagementTlsAwsPlan;
  approvedSha256: string;
  direction: "activate" | "rollback";
  versionId: string;
  fingerprint: string;
  taskArns: string[];
  signal: AbortSignal;
}) => Promise<boolean>;

type Options = { abortSignal: AbortSignal };
type Command<In, Out> = (command: In, options: Options) => Promise<Out>;
type Clients = {
  identity: Command<GetCallerIdentityCommand, GetCallerIdentityCommandOutput>;
  stack: Command<DescribeStacksCommand, DescribeStacksCommandOutput>;
  resources: Command<ListStackResourcesCommand, ListStackResourcesCommandOutput>;
  template: Command<GetTemplateCommand, GetTemplateCommandOutput>;
  update: Command<UpdateStackCommand, UpdateStackCommandOutput>;
  service: Command<DescribeServicesCommand, DescribeServicesCommandOutput>;
  definition: Command<DescribeTaskDefinitionCommand, DescribeTaskDefinitionCommandOutput>;
  listTasks: Command<ListTasksCommand, ListTasksCommandOutput>;
  tasks: Command<DescribeTasksCommand, DescribeTasksCommandOutput>;
  readSecret: Command<GetSecretValueCommand, GetSecretValueCommandOutput>;
  stageSecret: Command<PutSecretValueCommand, PutSecretValueCommandOutput>;
  rolePorts?: TenantTlsRolePorts;
};

const digest = /^[a-f0-9]{64}$/;
const version = /^[A-Za-z0-9-]{32,64}$/;
const stableStack = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"]);
const taskStatuses = new Set(["PROVISIONING", "PENDING", "ACTIVATING", "RUNNING", "DEACTIVATING", "STOPPING", "DEPROVISIONING", "STOPPED", "DELETED"]);
const runtimeKeys = {
  DATABASE_URL: tenantRuntimeSecretJsonKeys.databaseUrl,
  HMAC_SECRET_KEY: tenantRuntimeSecretJsonKeys.hmacSecretKey,
  JWT_SECRET_KEY: tenantRuntimeSecretJsonKeys.jwtSecretKey,
  STRIPE_SECRET_KEY: tenantRuntimeSecretJsonKeys.stripeSecretKey,
  STRIPE_WEBHOOK_SECRET: tenantRuntimeSecretJsonKeys.stripeWebhookSecret,
  TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE: "management_tls_certificate",
  TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY: "management_tls_private_key",
};
export const keyEntries = Object.entries(runtimeKeys);
const resourceId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const safeId = /^[a-zA-Z0-9_-]{1,128}$/;
const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

function requireScope(condition: unknown, code: string): asserts condition {
  if (!condition) throw Error("TENANT_MANAGEMENT_TLS_AWS_" + code);
}

function withPrefix(value: string, prefix: string, suffix: RegExp) {
  return typeof value === "string" && value.startsWith(prefix) && suffix.test(value.slice(prefix.length));
}

function createClients(region: string, credentials: AwsCredentialIdentityProvider): Clients {
  const options = (service: string) => {
    const endpoint = "https://" + service + "." + region + ".amazonaws.com";
    return { credentials, region, endpoint, maxAttempts: 1, requestHandler: createFirstOpenHttpsHandler(endpoint, "official", region) };
  };
  const cfn = new CloudFormationClient(options("cloudformation"));
  const ecs = new ECSClient(options("ecs"));
  const secret = new SecretsManagerClient(options("secretsmanager"));
  const sts = new STSClient(options("sts"));
  const iamEndpoint = "https://iam.amazonaws.com";
  const iam = new IAMClient({ credentials, region: "us-east-1", endpoint: iamEndpoint, maxAttempts: 1,
    requestHandler: createFirstOpenHttpsHandler(iamEndpoint, "official", region) });
  return {
    identity: (command, options) => sts.send(command, options),
    stack: (command, options) => cfn.send(command, options),
    resources: (command, options) => cfn.send(command, options),
    template: (command, options) => cfn.send(command, options),
    update: (command, options) => cfn.send(command, options),
    service: (command, options) => ecs.send(command, options),
    definition: (command, options) => ecs.send(command, options),
    listTasks: (command, options) => ecs.send(command, options),
    tasks: (command, options) => ecs.send(command, options),
    readSecret: (command, options) => secret.send(command, options),
    stageSecret: (command, options) => secret.send(command, options),
    rolePorts: { cfn, iam },
  };
}

type Template = {
  Resources: Record<string, { Type: string; Properties: { ContainerDefinitions: Array<{
    Name: string; Secrets: Array<{ Name: string; ValueFrom: unknown }>;
  }> } }>;
  Transform?: unknown;
};

export function replaceTemplatePin(template: Template, from: string, to: string) {
  const updated = structuredClone(template);
  const task = updated.Resources?.TenantTaskDefinition;
  const service = updated.Resources?.TenantService;
  requireScope(updated.Transform === undefined && task?.Type === "AWS::ECS::TaskDefinition" &&
    service?.Type === "AWS::ECS::Service" && task.Properties?.ContainerDefinitions?.length === 1 &&
    task.Properties.ContainerDefinitions[0].Name === "speedfeast-backend", "TEMPLATE");
  const secrets = task.Properties.ContainerDefinitions[0].Secrets;
  requireScope(Array.isArray(secrets) && secrets.length === keyEntries.length + 1 &&
    secrets.filter(item => item.Name === "SAAS_CONTROL_PUBLIC_KEY").length === 1, "TEMPLATE_SECRET");
  for (const [name, field] of keyEntries) {
    const matched = secrets.filter(item => item.Name === name);
    const valueFrom = "\${TenantRuntimeSecretArn}:" + field + "::";
    requireScope(matched.length === 1 && equal(matched[0].ValueFrom, { "Fn::Sub": valueFrom + from }), "TEMPLATE_SECRET");
    matched[0].ValueFrom = { "Fn::Sub": valueFrom + to };
  }
  return updated;
}

export function readTemplateVersion(template: Template) {
  const entry = template.Resources?.TenantTaskDefinition?.Properties?.ContainerDefinitions?.[0]?.Secrets
    ?.find(item => item.Name === "TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE")?.ValueFrom;
  const sub = entry && typeof entry === "object" && (entry as Record<string, unknown>)["Fn::Sub"];
  const prefix = "\${TenantRuntimeSecretArn}:management_tls_certificate::";
  requireScope(typeof sub === "string" && withPrefix(sub, prefix, version), "TEMPLATE_SECRET");
  return sub.slice(prefix.length);
}

export async function openTenantManagementTlsAwsRotation({ plan: input, approvedSha256, credentials, signal, now = Date.now, clients,
  generate = tenantManagementTls.generateTenantManagementTls, verifyManagement = requestTenantTlsManagementProof,
  verifySource = requestTenantTlsSourceAdmission }: {
  plan: TenantManagementTlsAwsPlan; approvedSha256: string; credentials?: AwsCredentialIdentityProvider;
  signal: AbortSignal; now?: () => number; clients?: Clients; generate?: typeof tenantManagementTls.generateTenantManagementTls;
  verifyManagement?: TenantTlsManagementVerifier;
  verifySource?: TenantTlsManagementVerifier;
}) {
  const plan: TenantManagementTlsAwsPlan = structuredClone(input);
  const { environment, previous, candidateVersionId, stackId, serviceArn, instanceId, workspaceId, deploymentId, executionId, hostname } = plan;
  const { account, region } = environment;
  const cluster = environment.ingress.clusterArn;
  const ecsPrefix = "arn:aws:ecs:" + region + ":" + account + ":";
  const stackName = firstOpenTenantStackName(environment, instanceId);
  const iamPrefix = "arn:aws:iam::" + account + ":";
  const executionAudience = firstOpenControlAudience(instanceId, executionId);
  requireScope(digest.test(approvedSha256) && await sha256Hex(plan) === approvedSha256 &&
    [instanceId, workspaceId, deploymentId].every(id => safeId.test(id)) && isFirstOpenTenantHostname(hostname, environment.tenantDomain) &&
    withPrefix(stackId, "arn:aws:cloudformation:" + region + ":" + account + ":stack/" + stackName + "/", resourceId) &&
    withPrefix(serviceArn, ecsPrefix + "service/" + cluster.split("/").at(-1) + "/", safeId) &&
    withPrefix(previous.arn, "arn:aws:secretsmanager:" + region + ":" + account + ":secret:", /^[A-Za-z0-9/_.+=@-]+-[A-Za-z0-9]{6}$/) &&
    [previous.versionId, candidateVersionId].every(id => version.test(id)) && previous.versionId !== candidateVersionId &&
    [previous.managementTlsFingerprintSha256, plan.templateSha256].every(sha => digest.test(sha)) &&
    withPrefix(plan.operatorArn, iamPrefix, /^(?:user|role)\/[A-Za-z0-9_+=,.@/-]+$/) && plan.operatorArn !== environment.webRoleArn &&
    plan.operatorArn !== environment.tenantExecutionRoleArn && plan.operatorArn !== environment.cloudFormationRoleArn &&
    (credentials || clients), "PLAN");

  const sdk = clients ?? createClients(region, credentials!);
  const options = { abortSignal: signal };
  const candidateStage = "techlong-tls-" + candidateVersionId;
  const rolePlan = plan.executionRole;
  let executionRole: Awaited<ReturnType<typeof openTenantTlsExecutionRole>> | undefined;
  if (rolePlan) {
    const tenant = rolePlan.fence.resourceFence.identity;
    requireScope(sdk.rolePorts && tenant.appInstanceId === instanceId && tenant.workspaceId === workspaceId &&
      rolePlan.fence.ownerDeploymentId === deploymentId && rolePlan.role.roleArn !== plan.operatorArn &&
      rolePlan.role.roleArn !== environment.tenantExecutionRoleArn, "EXECUTION_ROLE_BINDING");
    executionRole = await openTenantTlsExecutionRole({ environment, binding: rolePlan,
      previous: { arn: previous.arn, versionId: previous.versionId }, candidate: { arn: previous.arn, versionId: candidateVersionId },
      approvedSha256, ports: sdk.rolePorts, signal });
  }
  const executionRoleArn = rolePlan?.role.roleArn ?? environment.tenantExecutionRoleArn;
  const checkCaller = async () => {
    signal.throwIfAborted();
    const caller = await sdk.identity(new GetCallerIdentityCommand({}), options);
    const assumed = "arn:aws:sts::" + account + ":assumed-role/" + plan.operatorArn.split("/").at(-1) + "/";
    requireScope(caller.Account === account && typeof caller.Arn === "string" &&
      (caller.Arn === plan.operatorArn || plan.operatorArn.startsWith(iamPrefix + "role/") &&
        withPrefix(caller.Arn, assumed, /^[A-Za-z0-9_+=,.@-]{2,64}$/)), "OPERATOR");
  };
  const store = {
    async read(arn: string, versionId: string, operationSignal: AbortSignal) {
      requireScope(arn === previous.arn && [previous.versionId, candidateVersionId].includes(versionId), "SECRET_SCOPE");
      let result: GetSecretValueCommandOutput;
      try {
        result = await sdk.readSecret(new GetSecretValueCommand({ SecretId: arn, VersionId: versionId }), { abortSignal: operationSignal });
      } catch (error) {
        if (versionId === candidateVersionId && (error as Error)?.name === "ResourceNotFoundException") return null;
        throw error;
      }
      operationSignal.throwIfAborted();
      requireScope(result.ARN === arn && result.VersionId === versionId && typeof result.SecretString === "string" &&
        result.SecretString.length <= 65_536 && (versionId !== candidateVersionId ||
          result.VersionStages?.includes(candidateStage) && !result.VersionStages.includes("AWSCURRENT")), "SECRET_READBACK");
      return { arn, versionId, material: JSON.parse(result.SecretString) as Record<string, string> };
    },
    async stage(value: { arn: string; versionId: string; material: Record<string, string> }, operationSignal: AbortSignal) {
      requireScope(value.arn === previous.arn && value.versionId === candidateVersionId, "SECRET_SCOPE");
      const result = await sdk.stageSecret(new PutSecretValueCommand({ SecretId: value.arn, ClientRequestToken: value.versionId,
        VersionStages: [candidateStage], SecretString: JSON.stringify(value.material) }), { abortSignal: operationSignal });
      requireScope(result.ARN === value.arn && result.VersionId === value.versionId, "SECRET_WRITE_ACK");
    },
  };

  async function readStack() {
    const result = await sdk.stack(new DescribeStacksCommand({ StackName: stackId }), options);
    const stack = result.Stacks?.[0];
    requireScope(!result.NextToken && result.Stacks?.length === 1 && stack?.StackId === stackId &&
      stack.StackName === stackName && stack.RoleARN === environment.cloudFormationRoleArn, "STACK");
    const tags = { AppInstanceId: instanceId, WorkspaceId: workspaceId, CellId: environment.cellKey,
      DeploymentId: deploymentId, ManagedBy: "techlong-provisioner", ...(rolePlan && {
        EnvironmentKey: environment.environmentKey, ProductId: rolePlan.fence.resourceFence.identity.productId,
        ResourceGeneration: String(rolePlan.fence.resourceFence.generation), ExternalOperationEpoch: String(rolePlan.fence.epoch),
        ExternalOperationIntent: rolePlan.fence.intent, ExternalOperationMarker: rolePlan.fence.marker,
        ExternalOperationHash: rolePlan.fence.operationHash,
      }) };
    const parameters = { AppInstanceId: instanceId, TenantHostname: hostname, FirstOpenExecutionId: executionId,
      TenantRuntimeSecretArn: previous.arn, ImageUri: environment.tenantImage, ClusterName: cluster.split("/").at(-1),
      ...(rolePlan && { TaskExecutionRoleArn: executionRoleArn }) };
    requireScope(Object.entries(tags).every(([key, value]) => {
      const matches = stack.Tags?.filter(item => item.Key === key);
      return matches?.length === 1 && matches[0].Value === value;
    }) && Object.entries(parameters).every(([key, value]) => {
      const matches = stack.Parameters?.filter(item => item.ParameterKey === key);
      return matches?.length === 1 && matches[0].ParameterValue === value;
    }), "STACK_OWNERSHIP");
    const resultTemplate = await sdk.template(new GetTemplateCommand({ StackName: stackId, TemplateStage: "Original" }), options);
    requireScope(typeof resultTemplate.TemplateBody === "string" && Buffer.byteLength(resultTemplate.TemplateBody) <= 51_200, "TEMPLATE");
    const template = JSON.parse(resultTemplate.TemplateBody) as Template;
    const currentVersion = readTemplateVersion(template);
    requireScope([previous.versionId, candidateVersionId].includes(currentVersion) &&
      await sha256Hex(replaceTemplatePin(template, currentVersion, previous.versionId)) === plan.templateSha256, "TEMPLATE_SHA");
    const listed = await sdk.resources(new ListStackResourcesCommand({ StackName: stackId }), options);
    const summaries = listed.StackResourceSummaries ?? [];
    const service = summaries.filter(item => item.LogicalResourceId === "TenantService" && item.ResourceType === "AWS::ECS::Service");
    const definition = summaries.filter(item => item.LogicalResourceId === "TenantTaskDefinition" && item.ResourceType === "AWS::ECS::TaskDefinition");
    requireScope(!listed.NextToken && service.length === 1 && service[0].PhysicalResourceId === serviceArn && definition.length === 1 &&
      withPrefix(definition[0].PhysicalResourceId!, ecsPrefix + "task-definition/", /^[A-Za-z0-9_-]+:[1-9][0-9]*$/), "STACK_RESOURCES");
    return { stack, template, currentVersion, definitionArn: definition[0].PhysicalResourceId! };
  }

  async function readWorkload() {
    const current = await readStack();
    const { currentVersion, definitionArn } = current;
    const [readService, readDefinition] = await Promise.all([
      sdk.service(new DescribeServicesCommand({ cluster, services: [serviceArn] }), options),
      sdk.definition(new DescribeTaskDefinitionCommand({ taskDefinition: definitionArn }), options),
    ]);
    const service = readService.services?.[0], definition = readDefinition.taskDefinition;
    const app = definition?.containerDefinitions?.[0];
    const value = (name: string, expected: string) => equal(app?.environment?.filter(item => item.name === name), [{ name, value: expected }]);
    const tlsSecretPrefix = previous.arn + ":management_tls_certificate::";
    const observedBinding = app?.secrets?.find(item => item.name === "TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE")?.valueFrom ?? "";
    const definitionVersion = observedBinding.slice(tlsSecretPrefix.length);
    requireScope(!readService.failures?.length && readService.services?.length === 1 && service?.serviceArn === serviceArn &&
      service.clusterArn === cluster && service.status === "ACTIVE" && service.serviceName === serviceArn.split("/").at(-1) &&
      definition?.taskDefinitionArn === definitionArn && definition.status === "ACTIVE" && definition.networkMode === "awsvpc" &&
      definition.executionRoleArn === executionRoleArn && definition.containerDefinitions?.length === 1 &&
      app?.name === "speedfeast-backend" && app.image === environment.tenantImage &&
      value("SAAS_INSTANCE_ID", instanceId) && value("SAAS_JWT_AUDIENCE", executionAudience) &&
      value("TECHLONG_SAAS_CONTROL_TLS_NAME", hostname) && value("TECHLONG_SAAS_CONTROL_TLS_PORT", "9443") &&
      observedBinding.startsWith(tlsSecretPrefix) && [previous.versionId, candidateVersionId].includes(definitionVersion) &&
      keyEntries.every(([name, field]) => equal(app.secrets?.filter(item => item.name === name),
        [{ name, valueFrom: previous.arn + ":" + field + "::" + definitionVersion }])), "SERVICE_BINDING");
    async function serviceTasks(desiredStatus: "RUNNING" | "STOPPED") {
      const scope = { cluster, serviceName: service!.serviceName, desiredStatus, maxResults: ecsServiceTaskPageSize };
      const ids = await readFirstOpenEcsTaskArns({
        readPage: nextToken => sdk.listTasks(new ListTasksCommand({ ...scope, ...(nextToken !== undefined && { nextToken }) }), options),
        taskArnPrefix: ecsPrefix + "task/" + cluster.split("/").at(-1) + "/",
        pageSize: ecsServiceTaskPageSize, taskLimit: ecsServiceTaskPageLimit * ecsServiceTaskPageSize, signal,
        invalid: problem => { throw Error("TENANT_MANAGEMENT_TLS_AWS_TASKS" + problem); },
      });
      const tasks: Task[] = [];
      for (let offset = 0; offset < ids.length; offset += ecsServiceTaskPageSize) {
        const batch = ids.slice(offset, offset + ecsServiceTaskPageSize);
        const pending = new Set(batch);
        signal.throwIfAborted();
        const observed = await sdk.tasks(new DescribeTasksCommand({ cluster, tasks: batch }), options);
        signal.throwIfAborted();
        requireScope(!observed.failures?.length && Array.isArray(observed.tasks) && observed.tasks.length === batch.length, "TASKS");
        for (const task of observed.tasks) {
          requireScope(pending.delete(task?.taskArn ?? "") && task.clusterArn === cluster && task.group === "service:" + scope.serviceName &&
            task.desiredStatus === desiredStatus && taskStatuses.has(task.lastStatus ?? "") &&
            withPrefix(task.taskDefinitionArn ?? "", ecsPrefix + "task-definition/", /^[A-Za-z0-9_-]+:[1-9][0-9]*$/), "TASKS");
          tasks.push(task);
        }
        requireScope(pending.size === 0, "TASKS");
      }
      return tasks;
    }
    const [running, stopping] = await Promise.all([serviceTasks("RUNNING"), serviceTasks("STOPPED")]);
    const runningArns = new Set(running.map(task => task.taskArn));
    requireScope(stopping.every(task => !runningArns.has(task.taskArn)), "TASKS");
    const previousTasks = running.filter(task => task.taskDefinitionArn !== definitionArn ||
      task.desiredStatus !== "RUNNING" || task.lastStatus !== "RUNNING").length +
      stopping.filter(task => task.lastStatus !== "STOPPED").length;
    const stableDefinition = stableStack.has(current.stack.StackStatus ?? "") && definitionVersion === currentVersion && service.taskDefinition === definitionArn &&
      service.deployments?.length === 1 && service.deployments[0].status === "PRIMARY" &&
      service.deployments[0].taskDefinition === definitionArn && service.deployments[0].rolloutState === "COMPLETED";
    const settled = stableDefinition &&
      service.desiredCount === running.length && service.runningCount === running.length && running.length > 0 && service.pendingCount === 0 &&
      previousTasks === 0;
    const ready = settled && running.every(task => task.healthStatus === "HEALTHY" &&
      (!task.containers || (task.containers.length === 1 &&
        task.containers[0].name === "speedfeast-backend" && task.containers[0].healthStatus === "HEALTHY")));
    // A completed deployment can continue restarting its same pinned task
    // definition. Corroborate the depleted roster before updating the service.
    const live = running.filter(task => task.lastStatus === "RUNNING").length;
    const pending = running.filter(task => task.lastStatus === "PENDING").length;
    const recoverablePrevious = stableDefinition && Number.isSafeInteger(service.desiredCount) && service.desiredCount! > 0 &&
      running.length <= service.desiredCount! && service.runningCount === live && service.pendingCount === pending && live + pending === running.length &&
      running.every(task => task.taskDefinitionArn === definitionArn && task.desiredStatus === "RUNNING") &&
      stopping.every(task => task.taskDefinitionArn === definitionArn && task.lastStatus === "STOPPED");
    const stoppedTasks = stopping.map(task => [task.taskArn!, task.taskDefinitionArn!]).sort((a, b) => a[0].localeCompare(b[0]));
    return { ...current, ready, previousTasks, recoverablePrevious, taskArns: running.map(task => task.taskArn!).sort(), stoppedTasks };
  }

  const previousExpiry = (material: Record<string, string>) =>
    tenantManagementTls.inspectTenantManagementTlsRotationSource(material, hostname,
      { now: now(), fingerprint: previous.managementTlsFingerprintSha256 }).expiresAt;
  function canPublishFrom(current: Awaited<ReturnType<typeof readWorkload>>, previousExpiresAt?: number) {
    if (current.currentVersion === previous.versionId && previousExpiresAt !== undefined && previousExpiresAt <= now()) {
      return Boolean(executionRole && current.recoverablePrevious);
    }
    return current.ready;
  }

  const pinMatches = (a: TenantManagementTlsPin, b: TenantManagementTlsPin) => a?.arn === b.arn && a.versionId === b.versionId &&
    a.managementTlsFingerprintSha256 === b.managementTlsFingerprintSha256;
  const readSourceAdmission = (pin: TenantManagementTlsPin, direction: "activate" | "rollback", taskArns: string[]) =>
    verifySource({ plan, approvedSha256, direction, versionId: pin.versionId,
      fingerprint: pin.managementTlsFingerprintSha256, taskArns, signal });
  return {
    async readExecutionRoleReceipt() { return executionRole?.receipt(); },
    async prepare() {
      await checkCaller();
      const current = await readWorkload();
      requireScope(current.currentVersion === previous.versionId && (current.ready || current.recoverablePrevious), "NOT_READY");
      const initial = await store.read(previous.arn, previous.versionId, signal);
      requireScope(initial && canPublishFrom(current, previousExpiry(initial.material)), "NOT_READY");
      if (executionRole) {
        requireScope(await executionRole.read() === "previous", "EXECUTION_ROLE_NOT_READY");
        requireScope(await readSourceAdmission(previous, "activate", current.taskArns).catch(() => false), "SOURCE_UNCONFIRMED");
        const observed = await readWorkload();
        requireScope(observed.currentVersion === previous.versionId && canPublishFrom(observed, previousExpiry(initial.material)),
          "NOT_READY");
      }
      return prepareTenantManagementTlsRotation({ hostname, previous, candidateVersionId, store, signal }, { now, generate });
    },
    async publish(rotation: TenantManagementTlsRotation, direction: "activate" | "rollback") {
      await checkCaller();
      requireScope((direction === "activate" || direction === "rollback") && rotation.hostname === hostname &&
        pinMatches(rotation.previous, previous) && rotation.candidate?.arn === previous.arn &&
        rotation.candidate.versionId === candidateVersionId && digest.test(rotation.candidate.managementTlsFingerprintSha256), "ROTATION");
      const candidate = await store.read(previous.arn, candidateVersionId, signal);
      requireScope(candidate, "ROTATION");
      const initial = await store.read(previous.arn, previous.versionId, signal);
      requireScope(initial && keyEntries.every(([name, field]) => name.startsWith("TECHLONG_SAAS_CONTROL_TLS_") ||
        typeof initial.material[field] === "string" && initial.material[field] === candidate.material[field]), "ROTATION_BUSINESS_MATERIAL");
      tenantManagementTls.inspectTenantManagementTls(candidate.material, hostname,
        { now: now(), fingerprint: rotation.candidate.managementTlsFingerprintSha256 });
      if (direction === "rollback") tenantManagementTls.inspectTenantManagementTls(initial.material, hostname,
        { now: now(), fingerprint: previous.managementTlsFingerprintSha256 });
      const previousExpiresAt = direction === "activate" ? previousExpiry(initial.material) : undefined;
      const source = direction === "activate" ? "previous" : "candidate";
      const destination = direction === "activate" ? "candidate" : "previous";
      if (executionRole) {
        const current = await readWorkload();
        const permission = await executionRole.read();
        if (permission === "pending") return "PENDING";
        const version = current.currentVersion === previous.versionId ? "previous" : "candidate";
        requireScope(permission === version || permission === "overlap", "EXECUTION_ROLE_VERSION");
        if (version === source) {
          if (!canPublishFrom(current, previousExpiresAt)) return "PENDING";
          if (permission !== "overlap") {
            const admitted = await readSourceAdmission(source === "previous" ? previous : rotation.candidate, direction,
              current.taskArns).catch(() => false);
            if (!admitted) return "UNCONFIRMED";
            const expanded = await executionRole.transition(source, "overlap");
            if (expanded !== "ready") return expanded === "pending" ? "PENDING" : "UNCONFIRMED";
          }
        }
      }
      const outcome = await publishTenantManagementTlsRotation({
        rotation, direction, store, signal,
        workload: {
          async read() {
            const current = await readWorkload();
            return { pin: current.currentVersion === previous.versionId ? previous : rotation.candidate,
              ready: current.ready, previousTasks: current.previousTasks };
          },
          async publish(next) {
            let current = await readWorkload();
            const source = direction === "activate" ? previous : rotation.candidate;
            requireScope(current.currentVersion === source.versionId && canPublishFrom(current, previousExpiresAt), "UPDATE_SOURCE");
            if (executionRole) {
              requireScope(await readSourceAdmission(source, direction, current.taskArns), "SOURCE_UNCONFIRMED");
              requireScope(await executionRole.read() === "overlap", "EXECUTION_ROLE_VERSION");
              const observed = await readWorkload();
              requireScope(observed.currentVersion === current.currentVersion && observed.definitionArn === current.definitionArn &&
                canPublishFrom(observed, previousExpiresAt), "UPDATE_SOURCE");
              current = observed;
            }
            const template = replaceTemplatePin(current.template, source.versionId, next.versionId);
            const templateBody = canonicalJson(template);
            requireScope(Buffer.byteLength(templateBody) <= 51_200, "TEMPLATE_SIZE");
            const parameters = (current.stack.Parameters ?? []).map(row => {
              requireScope(typeof row.ParameterKey === "string", "PARAMETERS");
              return { ParameterKey: row.ParameterKey, UsePreviousValue: true };
            });
            signal.throwIfAborted();
            const response = await sdk.update(new UpdateStackCommand({ StackName: stackId, RoleARN: environment.cloudFormationRoleArn,
              TemplateBody: templateBody, Parameters: parameters, ClientRequestToken: "tls-" + approvedSha256 + "-" + direction,
            }), options);
            requireScope(response.StackId === stackId, "UPDATE_ACK");
          },
        },
      }, now);
      if (outcome === "PENDING" || outcome === "UNCONFIRMED") return outcome;
      const destinationPin = destination === "previous" ? previous : rotation.candidate;
      try {
        const current = await readWorkload();
        if (!current.ready || current.currentVersion !== destinationPin.versionId) return "PENDING";
        const { taskArns } = current;
        // Test the actual management route for all expected tasks before revoking either version.
        if (!await verifyManagement({ plan, approvedSha256, direction, versionId: destinationPin.versionId,
          fingerprint: destinationPin.managementTlsFingerprintSha256, taskArns, signal })) return "PENDING";
        signal.throwIfAborted();
        const observed = await readWorkload();
        if (!observed.ready || observed.currentVersion !== current.currentVersion ||
          observed.definitionArn !== current.definitionArn || !equal(observed.taskArns, taskArns) ||
          !equal(observed.stoppedTasks, current.stoppedTasks)) return "PENDING";
        if (executionRole) {
          const narrowed = await executionRole.transition("overlap", destination);
          if (narrowed !== "ready") return narrowed === "pending" ? "PENDING" : "UNCONFIRMED";
          if (await executionRole.read() !== destination) return "UNCONFIRMED";
        }
        return outcome;
      } catch {
        return "UNCONFIRMED";
      }
    },
  };
}
