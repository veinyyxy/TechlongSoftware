import { readFileSync } from "node:fs";
import type { Service, Task as EcsTask, TaskDefinition } from "@aws-sdk/client-ecs";
import { awsSandboxTenantStackName } from "../../lib/deployments/cloudformation/tenant-stack.ts";
import type { EcsFirstOpenApproval } from "../../lib/deployments/execution/ecs-first-open.ts";
import { firstOpenControlAudience } from "../../lib/deployments/execution/control-jwt.ts";
import { FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT, FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT,
  FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT, isFirstOpenPublicSubnetIds, isFirstOpenRdsIngress, isFirstOpenRdsPrivateSubnetIds,
  isFirstOpenDirectIngress, isFirstOpenSharedIngress, type FirstOpenRdsIngress, type FirstOpenSharedIngress } from "../../lib/deployments/execution/first-open-tenant-network.ts";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, isFirstOpenSharedRdsEndpoint, sharedRdsTenantNamesFromMarker } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import type { FirstOnboardingRuntimeReader } from "../../lib/deployments/execution/first-onboarding-inspection.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { bindSharedTenantMediaAccess } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import { assertFirstOpenRdsTaskDefinition } from "../../lib/deployments/execution/single-tenant-workload-strategy.ts";
import type { InstanceBinding, SoftwareRelease } from "../../lib/deployments/releases/contract.ts";
import { FIRST_OPEN_DIRECT_INGRESS_RULES, FIRST_OPEN_RDS_INGRESS_RULES, FIRST_OPEN_RDS_TARGET_GROUPS, FIRST_OPEN_SHARED_INGRESS_RULES, sampleInstanceRelease,
  type ReleaseMetadataApi, type ReleaseSamplingBinding } from "../../lib/deployments/releases/sampling.ts";
import { FIRST_OPEN_TASK_ACCOUNT, FIRST_OPEN_TASK_REGION, isFirstOpenRuntimeRole,
  isFirstOpenRuntimeSession, type FirstOpenRuntimeIdentity } from "./first-open-task-identity.ts";
import { firstOpenTenantStackName, isFirstOpenTenantHostname, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { createTenantPostgresAdapter } from "./first-open-tenant-postgres.mjs";
import { createFirstOpenInspectorSdk, isFirstOpenRoute53Endpoint, readFirstOpenBuyerTechnical, readFirstOpenPrivateTechnical } from "./first-open-inspector-sdk.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "./first-open-https-scope.ts";
import { assertFirstOpenSharedStackOutputs, directCellOutputParameters, sharedCellOutputParameters } from "./first-open-rds-cell.ts";
import { firstOpenTenantExecutionRoleName } from "./first-open-tenant-media.ts";

type Approval = Pick<EcsFirstOpenApproval, "instanceId" | "workspaceId" | "hostname" | "baselineDigest" | "databaseSchemaVersion" | "dnsTarget" | "writeBefore"> &
  Partial<Pick<EcsFirstOpenApproval, "executionId">>;
type Task = Pick<FirstOpenRuntimeIdentity, "roleArn" | "credentials">;
type Database = NonNullable<Parameters<FirstOnboardingRuntimeReader["capture"]>[0]["databaseName"]>;
type DatabaseObservation = Awaited<ReturnType<FirstOnboardingRuntimeReader["capture"]>>["database"];
export interface FirstOpenRdsInspectorMaterial {
  stackName: string;
  sampling: ReleaseSamplingBinding;
  mediaPublicBaseUrl?: string;
  privateSubnetIds?: readonly string[];
  publicSubnetIds?: readonly string[];
  route53Endpoint: string;
  ingress: FirstOpenRdsIngress | FirstOpenSharedIngress;
  trustStoreArn?: string;
  tenantExecutionRoleArn?: string;
  tenant: {
    host: string;
    dbInstanceIdentifier: string;
    dbiResourceId: string;
    database: string;
    owner: string;
    username: string;
    applicationRole: string;
    databaseOid: string;
    ownershipMarker: string;
    databaseUrl: string;
    runtimeSecretArn: string;
  };
}

type Scope = { productId: string; environmentId: string };
type InspectorOptions = {
  approval: Approval; scope: Scope; release: SoftwareRelease; identity: Task;
  material(signal: AbortSignal): FirstOpenRdsInspectorMaterial | Promise<FirstOpenRdsInspectorMaterial>;
  now?: () => number; environment?: FirstOpenEnvironmentScope; readCa?: () => Promise<string>;
};

const sha = /^[a-f0-9]{64}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const name = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const tenantNetworkScope = "ECS_FIRST_OPEN_INSPECTOR_TENANT_NETWORK_SCOPE";

function requireScope(assertion: unknown, code = "ECS_FIRST_OPEN_INSPECTOR_SCOPE"): asserts assertion {
  if (!assertion) throw Error(code);
}

function same(input: unknown, expected: unknown) {
  return canonicalJson(input) === canonicalJson(expected);
}

function scopedStack(stackId: string, name: string, environment?: FirstOpenEnvironmentScope) {
  const { account = FIRST_OPEN_TASK_ACCOUNT, region = FIRST_OPEN_TASK_REGION } = environment ?? {};
  const prefix = `arn:aws:cloudformation:${region}:${account}:stack/${name}/`;
  return stackId.startsWith(prefix) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(stackId.slice(prefix.length));
}

async function bindMaterial(material: FirstOpenRdsInspectorMaterial, approval: Approval, stackId: string, databaseName: Database, environment?: FirstOpenEnvironmentScope) {
  const { stackName, sampling, mediaPublicBaseUrl, privateSubnetIds, publicSubnetIds, route53Endpoint, ingress, trustStoreArn, tenant,
    tenantExecutionRoleArn } = structuredClone(material);
  const { account = FIRST_OPEN_TASK_ACCOUNT, region = FIRST_OPEN_TASK_REGION } = environment ?? {};
  const secretArn = `arn:aws:secretsmanager:${region}:${account}:secret:`;
  const expectedName = environment ? firstOpenTenantStackName(environment, approval.instanceId) : awsSandboxTenantStackName(approval.instanceId);
  requireScope(stackName === expectedName && scopedStack(stackId, stackName, environment));
  const shared = isFirstOpenSharedIngress(ingress) ? ingress : undefined;
  const direct = isFirstOpenDirectIngress(ingress);
  const legacy = isFirstOpenRdsIngress(ingress) ? ingress : undefined;
  requireScope(environment ? direct && same(ingress, environment.ingress) : shared || legacy);
  if (tenantExecutionRoleArn !== undefined) {
    requireScope(environment && direct && tenantExecutionRoleArn !== environment.tenantExecutionRoleArn &&
      tenantExecutionRoleArn === `arn:aws:iam::${account}:role/${firstOpenTenantExecutionRoleName(environment, approval.instanceId)}`,
    "ECS_FIRST_OPEN_INSPECTOR_TASK_SECRET_BINDING");
  }
  const sharedMedia = await bindSharedTenantMediaAccess(sampling.persistence, approval.instanceId, environment);
  requireScope(!sharedMedia || shared, "FIRST_OPEN_MEDIA_SHARED_INGRESS_REQUIRED");
  requireScope(!sharedMedia || typeof mediaPublicBaseUrl === "string" && /^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(mediaPublicBaseUrl),
    "FIRST_OPEN_MEDIA_PUBLIC_URL_SCOPE");
  const media = sharedMedia && { ...sharedMedia, publicBaseUrl: mediaPublicBaseUrl! };
  const publicIngress = shared ?? legacy!.public;
  requireScope(shared ? isFirstOpenPublicSubnetIds(publicSubnetIds) && privateSubnetIds === undefined :
    publicSubnetIds === undefined && isFirstOpenRdsPrivateSubnetIds(privateSubnetIds) &&
    sampling.cellOutputParameters?.SubnetIds === FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT, tenantNetworkScope);
  requireScope(shared ? same(sampling.cellOutputParameters, direct ? directCellOutputParameters : sharedCellOutputParameters) :
    sampling.cellOutputParameters.HttpsListenerArn === "HttpsListenerArn" &&
    sampling.cellOutputParameters[FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT] === FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT &&
    sampling.cellOutputParameters[FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT] === FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT &&
    sampling.cellOutputParameters.ClusterName === "ClusterName" && !Object.hasOwn(sampling.cellOutputParameters, "ControlListenerArn"));
  requireScope((environment ? sampling.cellStackId === environment.cellStackId && sampling.platformStackId === environment.platformStackId &&
    sampling.hostedZoneId === environment.hostedZoneId : scopedStack(sampling.cellStackId, "techlong-sandbox-cell-sandbox-1") &&
    scopedStack(sampling.platformStackId, "techlong-sandbox-platform-hosting-v1")) &&
    sampling.apiHostname === approval.hostname && /^[A-Z0-9]{4,32}$/.test(sampling.hostedZoneId) &&
    sampling.database.kind === "instance" && sampling.database.profile === "full_password" &&
    sampling.database.schemaVersion === approval.databaseSchemaVersion && sampling.database.identifier === tenant.dbInstanceIdentifier &&
    /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(sampling.persistence.bucket) &&
    /^[A-Z_][A-Z0-9_]{1,63}$/.test(sampling.persistence.providerVariable) &&
    /^[A-Z_][A-Z0-9_]{1,63}$/.test(sampling.persistence.bucketVariable) &&
    sha.test(sampling.persistence.verificationSha256) &&
    (shared ? route53Endpoint === FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT : isFirstOpenRoute53Endpoint(route53Endpoint)));
  requireScope(sampling.secrets.length > 0 && sampling.secrets.length <= 8 &&
    new Set(sampling.secrets.map(secret => secret.arn)).size === sampling.secrets.length &&
    sampling.secrets.every(secret => secret.arn.startsWith(secretArn) &&
      /^[A-Za-z0-9/_+=.@-]{1,512}$/.test(secret.arn.slice(secretArn.length)) && /^[A-Za-z0-9-]{32,64}$/.test(secret.versionId)) &&
    sampling.secrets.some(secret => secret.arn === tenant.runtimeSecretArn));
  const trustStorePrefix = `arn:aws:elasticloadbalancing:${region}:${account}:truststore/`;
  requireScope([publicIngress.dnsName, "dualstack." + publicIngress.dnsName].includes(approval.dnsTarget) &&
    (direct ? trustStoreArn === undefined : typeof trustStoreArn === "string" && trustStoreArn.startsWith(trustStorePrefix) &&
      /^[A-Za-z0-9-]{1,32}\/[a-f0-9]{16}$/.test(trustStoreArn.slice(trustStorePrefix.length))));
  requireScope(tenant.database === databaseName && /^tenant_[a-z0-9]{1,16}_db$/.test(tenant.database) &&
    /^[a-z][a-z0-9-]{0,62}$/.test(tenant.dbInstanceIdentifier) &&
    (environment ? tenant.host === environment.rds.host && tenant.dbInstanceIdentifier === environment.rds.identifier &&
      tenant.dbiResourceId === environment.rds.resourceId :
      tenant.host.startsWith(tenant.dbInstanceIdentifier + ".") && /^[a-z0-9.-]+\.ca-central-1\.rds\.amazonaws\.com$/.test(tenant.host)) &&
    /^db-[A-Z0-9]{10,64}$/.test(tenant.dbiResourceId) && /^[1-9][0-9]{0,9}$/.test(tenant.databaseOid) &&
    [tenant.owner, tenant.username, tenant.applicationRole].every(role => name.test(role)) &&
    new Set([tenant.owner, tenant.username, tenant.applicationRole]).size === 3 &&
    /^tl_owner_[a-f0-9]{32}_g1$/.test(tenant.ownershipMarker));
  if (shared) {
    const names = sharedRdsTenantNamesFromMarker(tenant.ownershipMarker);
    requireScope((environment || isFirstOpenSharedRdsEndpoint(tenant.host) && tenant.dbInstanceIdentifier === FIRST_OPEN_SHARED_RDS_INSTANCE_ID) &&
      tenant.database === names.database && tenant.owner === names.managementRole && tenant.username === names.inspectorRole &&
      tenant.applicationRole === names.applicationRole, "ECS_FIRST_OPEN_INSPECTOR_RDS_SCOPE");
    requireScope(/^exec_[a-f0-9]{32}$/.test(approval.executionId ?? ""));
  }
  return { sampling, media, subnets: (shared ? publicSubnetIds : privateSubnetIds)!, shared, publicIngress, ingress,
    trustStoreArn, tenant, route53Endpoint, tenantExecutionRoleArn };
}

type BoundMaterial = Awaited<ReturnType<typeof bindMaterial>>;
type Cloud = ReturnType<typeof createFirstOpenInspectorSdk>;
type Technical = typeof readFirstOpenPrivateTechnical;
type DatabaseReader = (input: { tenant: BoundMaterial["tenant"]; baselineDigest: string; signal: AbortSignal;
  readCa?: () => Promise<string>; environment?: FirstOpenEnvironmentScope }) => Promise<DatabaseObservation>;
type ResourceRow = { LogicalResourceId?: string; PhysicalResourceId?: string; ResourceType?: string; ResourceStatus?: string };

async function readTenantDatabase({ tenant, baselineDigest, signal, readCa, environment }: Parameters<DatabaseReader>[0]) {
  const { databaseUrl, applicationRole, ...approved } = tenant;
  return createTenantPostgresAdapter({ target: { ...approved, kind: "rds", engine: "postgres", port: 5432 },
    localPassword: undefined, localSsl: undefined, databaseUrl, environment, ca: readCa ? await readCa() : readFileSync("/app/certs/amazon-rds.pem", "utf8") })
    .inspectFirstOpen({ applicationRole, baselineDigest, signal });
}

function makeReadBoundary(input: {
  bound: BoundMaterial; approval: Approval; stackId: string; release: SoftwareRelease; cloud: Cloud;
  technical: Technical; signal: AbortSignal; now: () => number; environment?: FirstOpenEnvironmentScope;
}) {
  const { bound: { sampling, media, subnets, shared, publicIngress, ingress, tenant, tenantExecutionRoleArn },
    approval, stackId, release, cloud, technical, signal, now, environment } = input;
  const { account = FIRST_OPEN_TASK_ACCOUNT, region = FIRST_OPEN_TASK_REGION } = environment ?? {};
  const ecsArn = `arn:aws:ecs:${region}:${account}:`;
  const elbArn = `arn:aws:elasticloadbalancing:${region}:${account}:`;
  const ecrRepositoryPrefix = `${account}.dkr.ecr.${region}.amazonaws.com/`;
  const cluster = ingress.clusterArn.slice((ecsArn + "cluster/").length);
  let resources: ResourceRow[] = [], taskArns: string[] = [], observedDns: string | undefined, reads = 0;
  let targetHealthReads = 0;
  const lbArns = shared ? [shared.albArn] : [publicIngress.albArn, ingress.albArn];
  const direct = isFirstOpenDirectIngress(ingress);
  const listenerArns = direct ? [ingress.httpsListenerArn] : shared ? [shared.httpsListenerArn, shared.controlListenerArn!] :
    [publicIngress.httpsListenerArn, ingress.httpsListenerArn, ingress.controlListenerArn];
  const ruleListeners = direct ? [ingress.httpsListenerArn, ingress.httpsListenerArn] :
    shared ? [shared.httpsListenerArn, shared.httpsListenerArn, shared.controlListenerArn!] :
    [publicIngress.httpsListenerArn, publicIngress.httpsListenerArn, ingress.httpsListenerArn, ingress.controlListenerArn];
  const ruleLogicalIds = direct ? FIRST_OPEN_DIRECT_INGRESS_RULES : shared ? FIRST_OPEN_SHARED_INGRESS_RULES : FIRST_OPEN_RDS_INGRESS_RULES;
  const targetLogicalIds = shared ? ["TenantTargetGroup"] : FIRST_OPEN_RDS_TARGET_GROUPS;
  const checkWindow = () => {
    signal.throwIfAborted();
    requireScope(now() < approval.writeBefore, "FIRST_ONBOARDING_WINDOW_CLOSED");
  };
  const resource = (id: string) => resources.find(row => row.LogicalResourceId === id)?.PhysicalResourceId;
  const ruleArns = () => ruleLogicalIds.map(resource);
  const targetGroupArns = () => targetLogicalIds.map(resource);
  const exact = (value: unknown, expected: unknown) => {
    requireScope(same(value, expected), "ECS_FIRST_OPEN_INSPECTOR_READ_SCOPE");
  };
  const api = {
    async read<T>(service: string, operation: string, args: Record<string, unknown>): Promise<T> {
      checkWindow();
      requireScope(++reads <= 28, "ECS_FIRST_OPEN_INSPECTOR_READ_BUDGET");
      const action = service + ":" + operation;
      switch (action) {
        case "cloudformation:describe-stacks":
          requireScope([stackId, sampling.cellStackId, sampling.platformStackId].some(expected => same(args, { StackName: expected })));
          break;
        case "cloudformation:get-template": exact(args, { StackName: stackId, TemplateStage: "Original" }); break;
        case "cloudformation:list-stack-resources":
        case "cloudformation:list-change-sets": exact(args, { StackName: stackId }); break;
        case "rds:describe-db-instances": exact(args, { DBInstanceIdentifier: tenant.dbInstanceIdentifier }); break;
        case "ecs:describe-services":
          requireScope(resource("TenantService"));
          exact(args, { cluster: ingress.clusterArn, services: [resource("TenantService")] }); break;
        case "ecs:describe-task-definition":
          requireScope(resource("TenantTaskDefinition"));
          exact(args, { taskDefinition: resource("TenantTaskDefinition") }); break;
        case "ecs:list-tasks":
          requireScope(resource("TenantService"));
          exact(args, { cluster: ingress.clusterArn, serviceName: resource("TenantService")?.split("/").at(-1), desiredStatus: "RUNNING" }); break;
        case "ecs:describe-tasks":
          requireScope(taskArns.length > 0);
          exact(args, { cluster: ingress.clusterArn, tasks: taskArns }); break;
        case "elbv2:describe-listeners": exact(args, direct ? { LoadBalancerArn: ingress.albArn } : { ListenerArns: listenerArns }); break;
        case "elbv2:describe-load-balancers": exact(args, { LoadBalancerArns: lbArns }); break;
        case "elbv2:describe-target-groups":
          requireScope(targetGroupArns().every(Boolean));
          exact(args, { TargetGroupArns: targetGroupArns() }); break;
        case "elbv2:describe-target-health": {
          const targetGroupArn = targetGroupArns()[targetHealthReads];
          requireScope(targetGroupArn);
          exact(args, { TargetGroupArn: targetGroupArn });
          targetHealthReads++;
          break;
        }
        case "elbv2:describe-rules":
          requireScope(ruleArns().every(Boolean));
          requireScope(same(args, { RuleArns: ruleArns() }) || Boolean(shared && listenerArns.some(arn =>
            same(args, { ListenerArn: arn, PageSize: 100 }))), "ECS_FIRST_OPEN_INSPECTOR_READ_SCOPE"); break;
        case "route53:list-resource-record-sets":
          exact(args, { HostedZoneId: sampling.hostedZoneId, StartRecordName: approval.hostname + ".", StartRecordType: "A", MaxItems: "1" }); break;
        case "secretsmanager:describe-secret":
          requireScope(sampling.secrets.some(secret => same(args, { SecretId: secret.arn }))); break;
        case "s3api:head-bucket":
          requireScope(!media);
          exact(args, { Bucket: sampling.persistence.bucket, ExpectedBucketOwner: account }); break;
        case "s3api:list-objects-v2":
          requireScope(media);
          exact(args, { Bucket: media.bucket, Prefix: media.keyPrefix, MaxKeys: 0, ExpectedBucketOwner: account }); break;
        case "ecr:batch-get-image":
          exact(args, { registryId: account, repositoryName: release.image.repository.slice(ecrRepositoryPrefix.length),
            imageIds: [{ imageDigest: release.image.manifestDigest }] }); break;
        default: throw Error("ECS_FIRST_OPEN_INSPECTOR_OPERATION");
      }
      const result = await cloud.read(service, operation, args, signal);
      checkWindow();
      if (shared && action === "cloudformation:describe-stacks" && (args.StackName === sampling.cellStackId || args.StackName === sampling.platformStackId)) {
        assertFirstOpenSharedStackOutputs(result as Parameters<typeof assertFirstOpenSharedStackOutputs>[0], args.StackName,
          args.StackName === sampling.cellStackId ? "cell" : "platform", shared, subnets, tenant, media, environment);
      }
      if (shared && action === "cloudformation:describe-stacks" && args.StackName === stackId) {
        const { Stacks, NextToken } = result as { Stacks?: { RoleARN?: string; Tags?: { Key?: string; Value?: string }[];
          Parameters?: { ParameterKey?: string; ParameterValue?: string }[] }[]; NextToken?: string };
        const executionPin = Stacks?.[0]?.Parameters?.filter(parameter => parameter.ParameterKey === "FirstOpenExecutionId");
        requireScope(!NextToken && executionPin?.length === 1 && executionPin[0].ParameterValue === approval.executionId &&
          (!environment || Stacks?.[0]?.RoleARN === environment.cloudFormationRoleArn &&
            Object.entries({ Environment: environment.environmentKey, AppInstanceId: approval.instanceId, WorkspaceId: approval.workspaceId,
              ProductId: release.productId, CellId: environment.cellKey }).every(([key, value]) =>
              same(Stacks?.[0]?.Tags?.filter(tag => tag.Key === key).map(tag => tag.Value), [value]))),
          "ECS_FIRST_OPEN_INSPECTOR_EXECUTION_SCOPE");
      }
      if (!shared && action === "cloudformation:describe-stacks" && args.StackName === sampling.cellStackId) {
        const { Stacks = [], NextToken } = result as { Stacks?: { StackId?: string; Outputs?: { OutputKey?: string; OutputValue?: string }[] }[]; NextToken?: string };
        const outputs = Stacks[0]?.Outputs ?? [];
        const hasOutput = (key: string, value: string) => {
          const matched = outputs.filter(output => output.OutputKey === key);
          return matched.length === 1 && matched[0].OutputValue === value;
        };
        requireScope(Stacks.length === 1 && Stacks[0].StackId === sampling.cellStackId && !NextToken &&
          hasOutput(FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT, subnets.join(",")), tenantNetworkScope);
        requireScope(hasOutput("HttpsListenerArn", publicIngress.httpsListenerArn) &&
          hasOutput(FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT, ingress.httpsListenerArn) &&
          hasOutput(FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT, ingress.controlListenerArn!), "ECS_FIRST_OPEN_INSPECTOR_LISTENER_SCOPE");
      }
      if (action === "cloudformation:list-stack-resources") {
        const page = result as { StackResourceSummaries?: ResourceRow[]; NextToken?: string };
        requireScope(Array.isArray(page.StackResourceSummaries) && !page.NextToken && page.StackResourceSummaries.length <= 60);
        resources = page.StackResourceSummaries.filter(row => row.ResourceStatus !== "DELETE_COMPLETE");
        const scopedResource = (id: string, prefix: string, end: RegExp) => {
          const arn = resource(id);
          return typeof arn === "string" && arn.startsWith(prefix) && end.test(arn.slice(prefix.length));
        };
        const listedRules = resources.filter(row => row.ResourceType === "AWS::ElasticLoadBalancingV2::ListenerRule");
        const listedGroups = resources.filter(row => row.ResourceType === "AWS::ElasticLoadBalancingV2::TargetGroup");
        const groups = targetGroupArns(), rules = ruleArns();
        requireScope(new Set(resources.map(row => row.LogicalResourceId)).size === resources.length &&
          scopedResource("TenantService", `${ecsArn}service/${cluster}/`, /^[A-Za-z0-9_-]{1,128}$/) &&
          scopedResource("TenantTaskDefinition", ecsArn + "task-definition/", /^[A-Za-z0-9_-]{1,128}:[1-9][0-9]*$/) &&
          listedGroups.length === groups.length && new Set(groups).size === groups.length &&
          targetLogicalIds.every(id => listedGroups.some(row => row.LogicalResourceId === id) &&
            scopedResource(id, elbArn + "targetgroup/", /^[A-Za-z0-9-]{1,32}\/[a-f0-9]{16}$/)) &&
          (!shared || !groups.includes(shared.webTargetGroupArn)) &&
          listedRules.length === rules.length && new Set(rules).size === rules.length &&
          ruleLogicalIds.every((id, index) => listedRules.some(row => row.LogicalResourceId === id) &&
            scopedResource(id, ruleListeners[index].replace(":listener/", ":listener-rule/") + "/", /^[a-f0-9]{16}$/)));
      }
      if (action === "ecs:list-tasks") {
        const page = result as { taskArns?: string[]; nextToken?: string };
        const prefix = `${ecsArn}task/${cluster}/`;
        requireScope(Array.isArray(page.taskArns) && !page.nextToken && page.taskArns.length > 0 && page.taskArns.length <= 2 &&
          new Set(page.taskArns).size === page.taskArns.length &&
          page.taskArns.every(arn => typeof arn === "string" && arn.startsWith(prefix) && /^[a-f0-9]{32}$/.test(arn.slice(prefix.length))), tenantNetworkScope);
        taskArns = [...page.taskArns];
      }
      if (action === "ecs:describe-services") {
        const { services = [], failures } = result as { services?: Service[]; failures?: unknown[] };
        const observed = services[0];
        const network = observed?.networkConfiguration?.awsvpcConfiguration;
        requireScope(!failures?.length && services.length === 1 && observed.serviceArn === resource("TenantService") &&
          observed.clusterArn === ingress.clusterArn && observed.taskDefinition === resource("TenantTaskDefinition") &&
          network?.assignPublicIp === (shared ? "ENABLED" : "DISABLED") && isFirstOpenRdsPrivateSubnetIds(network.subnets) &&
          network.subnets.every(subnet => subnets.includes(subnet)) &&
          (!shared || same(network.securityGroups, [shared.tenantSecurityGroupId])), tenantNetworkScope);
      }
      if (shared && action === "ecs:describe-task-definition") {
        const { taskDefinition } = result as { taskDefinition?: TaskDefinition };
        const container = taskDefinition?.containerDefinitions?.filter(row => row.name === "speedfeast-backend");
        const entries = container?.[0]?.environment ?? [];
        const exactControl = { SAAS_JWT_AUDIENCE: firstOpenControlAudience(approval.instanceId, approval.executionId),
          SAAS_LICENSE_AUDIENCE: firstOpenControlAudience(approval.instanceId),
          SAAS_INSTANCE_ID: approval.instanceId, SAAS_REQUIRE_INSTANCE_CLAIM: "true",
          ...(environment && { SAAS_JWT_ISSUER: `https://${environment.platformHost}` }),
          ...(direct ? { TECHLONG_SAAS_CONTROL_TLS_NAME: approval.hostname, TECHLONG_SAAS_CONTROL_TLS_PORT: "9443" } :
            { SAAS_REQUIRE_MTLS: "true", SAAS_TRUST_PROXY_MTLS_HEADER: "true", SAAS_MTLS_PROXY_MODE: "aws_alb_verify" }),
          ...(media ? { IMAGE_STORAGE_PROVIDER: "s3", IMAGE_S3_BUCKET: media.bucket, IMAGE_S3_KEY_PREFIX: media.keyPrefix,
            IMAGE_PUBLIC_BASE_URL: media.publicBaseUrl, ...(environment && { IMAGE_STORAGE_MODE: "shared-tenant-prefix-v1" }) } : {}) };
        if (environment) {
          const runtime = sampling.secrets.find(secret => secret.arn === tenant.runtimeSecretArn)!;
          requireScope(taskDefinition?.executionRoleArn === (tenantExecutionRoleArn ?? environment.tenantExecutionRoleArn) && media,
            "ECS_FIRST_OPEN_INSPECTOR_TASK_SECRET_BINDING");
          assertFirstOpenRdsTaskDefinition({ application: runtime, control: environment.controlPublicKey,
            publicSubnetIds: subnets, ingress: shared, persistence: { ...sampling.persistence, providerVariable: "IMAGE_STORAGE_PROVIDER",
              bucketVariable: "IMAGE_S3_BUCKET", mediaPublicBaseUrl: media.publicBaseUrl } }, taskDefinition);
        }
        requireScope(taskDefinition?.taskDefinitionArn === resource("TenantTaskDefinition") && container?.length === 1 &&
          !container[0].logConfiguration && (!media || taskDefinition?.taskRoleArn === media.access.roleArn) &&
          (!direct || (container[0].portMappings?.some(port => port.containerPort === 9443 && (port.protocol ?? "tcp") === "tcp") &&
            !entries.some(row => ["SAAS_REQUIRE_MTLS", "SAAS_TRUST_PROXY_MTLS_HEADER", "SAAS_MTLS_PROXY_MODE"].includes(row.name ?? "")))) &&
          Object.entries(exactControl).every(([key, value]) =>
          same(entries.filter(row => row.name === key).map(row => row.value), [value])), "ECS_FIRST_OPEN_INSPECTOR_EXECUTION_SCOPE");
      }
      if (action === "ecs:describe-tasks") {
        const { tasks = [], failures } = result as { tasks?: EcsTask[]; failures?: unknown[] };
        const serviceName = resource("TenantService")?.split("/").at(-1);
        requireScope(!failures?.length && same(tasks.map(task => task.taskArn).sort(), [...taskArns].sort()), tenantNetworkScope);
        const observedEnis = new Set<string>();
        for (const task of tasks) {
          const enis = task.attachments?.filter(attachment => attachment.type === "ElasticNetworkInterface");
          const eni = enis?.[0];
          requireScope(task.clusterArn === ingress.clusterArn && task.taskDefinitionArn === resource("TenantTaskDefinition") &&
            task.group === `service:${serviceName}` && task.lastStatus === "RUNNING" && enis?.length === 1 && eni?.status === "ATTACHED", tenantNetworkScope);
          const subnetDetails = eni.details?.filter(detail => detail.name === "subnetId");
          const interfaces = eni.details?.filter(detail => detail.name === "networkInterfaceId");
          const subnet = subnetDetails?.[0]?.value, interfaceId = interfaces?.[0]?.value;
          requireScope(subnetDetails?.length === 1 && typeof subnet === "string" && subnets.includes(subnet) &&
            interfaces?.length === 1 && typeof interfaceId === "string" && /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(interfaceId) &&
            !observedEnis.has(interfaceId), tenantNetworkScope);
          observedEnis.add(interfaceId);
        }
      }
      if (action === "rds:describe-db-instances") {
        const { DBInstances = [], Marker } = result as { DBInstances?: {
          DBInstanceArn?: string; DBInstanceIdentifier?: string; DBInstanceStatus?: string; DbiResourceId?: string;
          Engine?: string; EngineVersion?: string; PubliclyAccessible?: boolean; StorageEncrypted?: boolean;
          Endpoint?: { Address?: string; Port?: number }; DBSubnetGroup?: { VpcId?: string };
        }[]; Marker?: string };
        const db = DBInstances[0];
        requireScope(DBInstances.length === 1 && !Marker && db.DBInstanceArn === `arn:aws:rds:${region}:${account}:db:${tenant.dbInstanceIdentifier}` &&
          db.DBInstanceIdentifier === tenant.dbInstanceIdentifier && db.DbiResourceId === tenant.dbiResourceId && db.DBInstanceStatus === "available" &&
          db.Engine === "postgres" && db.EngineVersion === "16.14" && db.PubliclyAccessible === false && db.StorageEncrypted === true &&
          db.Endpoint?.Address === tenant.host && db.Endpoint.Port === 5432 && db.DBSubnetGroup?.VpcId === ingress.vpcId,
        "ECS_FIRST_OPEN_INSPECTOR_RDS_SCOPE");
      }
      if (action === "elbv2:describe-load-balancers") {
        const { LoadBalancers = [], NextMarker } = result as { LoadBalancers?: { LoadBalancerArn?: string; DNSName?: string;
          CanonicalHostedZoneId?: string; VpcId?: string; Scheme?: string }[]; NextMarker?: string };
        const publicAlb = LoadBalancers.find(alb => alb.LoadBalancerArn === publicIngress.albArn);
        const privateAlb = shared ? undefined : LoadBalancers.find(alb => alb.LoadBalancerArn === ingress.albArn);
        requireScope(LoadBalancers.length === lbArns.length && !NextMarker &&
          publicAlb?.DNSName === publicIngress.dnsName && publicAlb.CanonicalHostedZoneId === publicIngress.canonicalHostedZoneId &&
          publicAlb.VpcId === ingress.vpcId && publicAlb.Scheme === "internet-facing" &&
          (shared || privateAlb?.DNSName === ingress.dnsName && privateAlb.VpcId === ingress.vpcId && privateAlb.Scheme === "internal"),
        "ECS_FIRST_OPEN_INSPECTOR_ALB_SCOPE");
      }
      if (action === "route53:list-resource-record-sets") {
        const { ResourceRecordSets = [], NextRecordName, NextRecordType } = result as {
          ResourceRecordSets?: { Name?: string; Type?: string; SetIdentifier?: string;
            AliasTarget?: { DNSName?: string; HostedZoneId?: string } }[]; NextRecordName?: string; NextRecordType?: string };
        const publicName = approval.hostname + ".";
        const record = ResourceRecordSets[0];
        const target = record?.AliasTarget?.DNSName?.replace(/\.$/, "");
        requireScope(ResourceRecordSets.length === 1 && record.Name === publicName && record.Type === "A" &&
          record.SetIdentifier === undefined && !(NextRecordName === publicName && NextRecordType === "A") &&
          record.AliasTarget?.HostedZoneId === publicIngress.canonicalHostedZoneId && target === approval.dnsTarget,
        "ECS_FIRST_OPEN_INSPECTOR_DNS_SCOPE");
        observedDns = target;
      }
      return result as T;
    },
    async getTechnical(path: "/health" | "/ready", origin: string) {
      checkWindow();
      requireScope(origin === "https://" + approval.hostname && (path === "/health" || path === "/ready"));
      const result = await technical({ path, hostname: approval.hostname, albDnsName: ingress.dnsName, signal, now });
      checkWindow();
      requireScope(result.status === 200 && result.tlsVerified === true, "ECS_FIRST_OPEN_INSPECTOR_HTTP_UNVERIFIED");
      return result;
    },
  };
  return { api: api satisfies ReleaseMetadataApi, checkWindow, dnsTarget: () => observedDns };
}

/** Production-shaped read-only adapter. No stack mutation, role assumption,
 * Secret value retrieval, database writes or public health fallback are exposed. */
export function createFirstOpenRdsInspector({ approval: raw, scope: rawScope, release: rawRelease, identity, material, environment, readCa,
  now = Date.now }: InspectorOptions, {
  openCloud = createFirstOpenInspectorSdk, technical, database = readTenantDatabase,
}: { openCloud?: typeof createFirstOpenInspectorSdk; technical?: Technical; database?: DatabaseReader } = {}): FirstOnboardingRuntimeReader {
  const approval = structuredClone(raw), scope = structuredClone(rawScope), release = structuredClone(rawRelease);
  const { account = FIRST_OPEN_TASK_ACCOUNT, region = FIRST_OPEN_TASK_REGION } = environment ?? {};
  const ecrRepositoryPrefix = `${account}.dkr.ecr.${region}.amazonaws.com/`;
  requireScope(isFirstOpenRuntimeRole(identity.roleArn, environment) && typeof identity.credentials === "function" &&
    typeof material === "function" && Number.isSafeInteger(approval.writeBefore) && approval.writeBefore > now() &&
    (environment ? scope.environmentId === environment.environmentId && approval.hostname !== environment.platformHost &&
      isFirstOpenTenantHostname(approval.hostname, environment.tenantDomain) &&
      `${release.image.repository}@${release.image.manifestDigest}` === environment.tenantImage :
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sandbox\.techlong\.cloud$/.test(approval.hostname)) && sha.test(approval.baselineDigest) &&
    release.status === "ecr_verified" && release.component === "tenant_api" && release.productId === scope.productId &&
    release.compatibility.applicationPort === 3000 && release.compatibility.databaseProfiles.includes("full_password") &&
    release.compatibility.schemaVersions.includes(approval.databaseSchemaVersion) && release.compatibility.clientApiVersions.length > 0 &&
    release.image.repository.startsWith(ecrRepositoryPrefix) && /^[a-z0-9/_-]{1,255}$/.test(release.image.repository.slice(ecrRepositoryPrefix.length)) &&
    digest.test(release.image.manifestDigest) && digest.test(release.image.platformDigest));
  let captured = false;
  return Object.freeze({ async capture({ stackId, hostname, databaseName, signal }: Parameters<FirstOnboardingRuntimeReader["capture"]>[0]) {
    signal.throwIfAborted();
    requireScope(!captured && hostname === approval.hostname && now() < approval.writeBefore);
    captured = true;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(approval.writeBefore - now())]);
    const bound = await bindMaterial(await material(bounded), approval, stackId, databaseName, environment);
    const cloud = openCloud(identity.credentials, bound.route53Endpoint, bound.shared ? "official" : "private", region);
    const caller = await cloud.caller(bounded);
    requireScope(caller.Account === account && isFirstOpenRuntimeSession(caller.Arn, identity.roleArn, 128, environment), "ECS_FIRST_OPEN_INSPECTOR_ROLE_SCOPE");
    const reader = makeReadBoundary({ bound, approval, stackId, release, cloud,
      technical: technical ?? (bound.shared ? input => readFirstOpenBuyerTechnical(input, { environment }) : readFirstOpenPrivateTechnical),
      signal: bounded, now, environment });
    const binding: InstanceBinding & { sampling: ReleaseSamplingBinding } = {
      instanceId: approval.instanceId, workspaceId: approval.workspaceId, productId: scope.productId, environmentId: scope.environmentId,
      accountId: account, region, stackId, initialized: false, status: "pending", sourceRepository: release.source.repository,
      imageRepository: release.image.repository, runtimePlatform: "linux/amd64", applicationPort: 3000, clientApiVersion: release.compatibility.clientApiVersions[0],
      desiredCount: 1, templateSha256: "", configurationSha256: "", stateRevision: 0, currentRelease: null, sampling: bound.sampling,
    };
    const facts = await sampleInstanceRelease(binding, release, reader.api, now, undefined,
      { ingress: bound.ingress, trustStoreArn: bound.trustStoreArn, publicDnsTarget: approval.dnsTarget, environment });
    reader.checkWindow();
    requireScope(facts.databaseAvailable && facts.albPresent && facts.persistentUploadsReady && reader.dnsTarget() === approval.dnsTarget,
      "ECS_FIRST_OPEN_INSPECTOR_PROVIDER_UNVERIFIED");
    const observation = await database({ tenant: bound.tenant, baselineDigest: approval.baselineDigest, signal: bounded,
      ...(readCa && { readCa }), ...(environment && { environment }) });
    reader.checkWindow();
    requireScope(same(observation, { name: bound.tenant.database, roleName: bound.tenant.applicationRole,
      ownershipMarker: bound.tenant.ownershipMarker, baselineDigest: approval.baselineDigest }), "ECS_FIRST_OPEN_INSPECTOR_DATABASE_UNVERIFIED");
    for (const path of ["/health", "/ready"] as const) facts.checks.push({ path, ...await reader.api.getTechnical(path, "https://" + hostname) });
    facts.observedAt = now();
    return { facts, dns: { hostname, target: approval.dnsTarget }, database: observation };
  } });
}
