import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256Hex, canonicalJson } from "../lib/deployments/execution/hash.ts";
import { firstOpenControlAudience } from "../lib/deployments/execution/control-jwt.ts";
import { deriveTenantResourceIdentityFromPlan, deriveTenantRuntimeSecretName } from "../lib/deployments/execution/tenant-database.ts";
import { sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { firstOpenTenantExecutionBoundaryPolicy, renderFirstOpenTenantExecutionStack } from "../ops/platform-hosting-v1/first-open-tenant-media.ts";
import { firstOpenTenantStackName } from "../ops/platform-hosting-v1/first-open-environment.ts";
import { openTenantManagementTlsAwsRotation } from "../ops/platform-hosting-v1/tenant-management-tls-aws.ts";
import tls from "../ops/platform-hosting-v1/tenant-management-tls.cjs";
import { rotateTenantManagementTlsMain } from "../scripts/rotate-tenant-management-tls.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";

const keys = {
  DATABASE_URL: "database_url", HMAC_SECRET_KEY: "hmac_secret_key", JWT_SECRET_KEY: "jwt_secret_key",
  STRIPE_SECRET_KEY: "stripe_secret_key", STRIPE_WEBHOOK_SECRET: "stripe_webhook_secret",
  TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE: "management_tls_certificate", TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY: "management_tls_private_key",
};
const previousId = "a".repeat(32);
const candidateVersionId = "b".repeat(32);
const publicPin = { Name: "SAAS_CONTROL_PUBLIC_KEY", ValueFrom: { Ref: "ControlPublicKeyValueFrom" } };
const secretRows = version => Object.entries(keys).map(([Name, field]) => ({
  Name, ValueFrom: { "Fn::Sub": "\${TenantRuntimeSecretArn}:" + field + "::" + version },
}));
const originalTemplate = {
  Resources: {
    TenantTaskDefinition: { Type: "AWS::ECS::TaskDefinition", Properties: {
      ContainerDefinitions: [{ Name: "speedfeast-backend", Secrets: [...secretRows(previousId), publicPin] }],
    } },
    TenantService: { Type: "AWS::ECS::Service", Properties: { TaskDefinition: { Ref: "TenantTaskDefinition" } } },
  },
};

async function setup(environment, scoped = false) {
  const { account, region } = environment;
  const instanceId = "app_" + "1".repeat(24);
  const workspaceId = "wsp_" + "2".repeat(24);
  const deploymentId = "dep_" + "3".repeat(24);
  const executionId = "exec_" + "1".repeat(32);
  const cluster = environment.ingress.clusterArn;
  const hostname = "restaurant." + environment.tenantDomain;
  const stackName = firstOpenTenantStackName(environment, instanceId);
  const stackId = "arn:aws:cloudformation:" + region + ":" + account + ":stack/" + stackName + "/aabbccdd-1234-5678-1234-001122334455";
  const prefix = "arn:aws:ecs:" + region + ":" + account + ":";
  const serviceArn = prefix + "service/" + cluster.split("/").at(-1) + "/tenant-service";
  const definition = revision => prefix + "task-definition/" + stackName + ":" + revision;
  const operatorArn = "arn:aws:iam::" + account + ":role/operator";
  const ownership = { appInstanceId: instanceId, workspaceId, productId: "prd_fixture", environmentId: environment.environmentId,
    cellKey: environment.cellKey };
  const names = sharedRdsTenantNames(await sha256Hex(ownership));
  const identity = await deriveTenantResourceIdentityFromPlan(ownership,
    { databaseName: names.database, roleName: names.applicationRole }, environment.environmentKey);
  const resourceFence = { schemaVersion: 1, identity, generation: 1, ownerDeploymentId: deploymentId, ownershipMarker: names.ownershipMarker };
  const fence = { schemaVersion: 1, resourceFence, epoch: 1, intent: "provision", state: "active", ownerDeploymentId: deploymentId,
    operationHash: "9".repeat(64), marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` };
  const arn = `arn:aws:secretsmanager:${region}:${account}:secret:${deriveTenantRuntimeSecretName(resourceFence)}-Ab12Cd`;
  const material = { ...await tls.generateTenantManagementTls(hostname, { opensslPath: process.env.TEST_OPENSSL_EXECUTABLE }),
    database_url: "postgresql://synthetic:private@example.test/db", hmac_secret_key: "synthetic-hmac", jwt_secret_key: "synthetic-jwt",
    stripe_secret_key: "synthetic-stripe", stripe_webhook_secret: "synthetic-webhook" };
  const previous = { arn, versionId: previousId, managementTlsFingerprintSha256:
    tls.inspectTenantManagementTls(material, hostname).managementTlsFingerprintSha256 };
  const boundaryArn = `arn:aws:iam::${account}:policy/${environment.environmentKey}-inject`;
  const createRolePlan = (versionId, overlap) => renderFirstOpenTenantExecutionStack({ environment, fence, boundaryArn,
    applicationSecret: { arn, versionId } }, overlap && { arn, versionId: overlap });
  const originalRole = createRolePlan(previousId);
  const roleId = "AROA" + "B".repeat(16);
  const roleStack = `arn:aws:cloudformation:${region}:${account}:stack/${originalRole.stackName}/aabbccdd-1234-5678-1234-001122334455`;
  const boundary = firstOpenTenantExecutionBoundaryPolicy(environment);
  const roleProps = role => role.template.Resources.TenantExecutionRole.Properties;
  const role = { roleArn: originalRole.roleArn, roleId, stackId: roleStack, policyDocumentSha256: await sha256Hex(originalRole.policy),
    boundaryProof: { arn: boundaryArn, versionId: "v1", policyDocumentSha256: await sha256Hex(boundary) },
    applicationSecret: { arn, versionId: previousId }, effectiveScopeReadbackSha256: await sha256Hex({ roleArn: originalRole.roleArn, roleId,
      trustPolicy: roleProps(originalRole).AssumeRolePolicyDocument, inlinePolicy: originalRole.policy,
      attachedPolicyArns: [], inlinePolicyNames: [originalRole.policyName] }) };
  const executionRoleArn = scoped ? role.roleArn : environment.tenantExecutionRoleArn;
  const plan = { environment, operatorArn, stackId, serviceArn, instanceId, workspaceId, deploymentId, executionId, hostname,
    templateSha256: await sha256Hex(originalTemplate), previous, candidateVersionId, ...(scoped && { executionRole: { fence, role } }) };
  const approvedSha256 = await sha256Hex(plan);
  const tags = { AppInstanceId: instanceId, WorkspaceId: workspaceId, CellId: environment.cellKey,
    DeploymentId: deploymentId, ManagedBy: "techlong-provisioner" };
  const parameters = { AppInstanceId: instanceId, TenantHostname: hostname, FirstOpenExecutionId: executionId,
    TenantRuntimeSecretArn: arn, ImageUri: environment.tenantImage, ClusterName: cluster.split("/").at(-1),
    ...(scoped && { TaskExecutionRoleArn: executionRoleArn }) };
  const state = { template: structuredClone(originalTemplate), currentVersion: previousId, revision: 1, writes: [],
    priorTasks: false, drainingTask: false, lostUpdate: false, deferRevision: false, foreignOperator: false, wrongService: false };
  const versions = new Map([[previousId, { material, stages: ["AWSCURRENT"] }]]);
  const task = digit => prefix + "task/" + cluster.split("/").at(-1) + "/" + digit.repeat(32);
  const clients = {
    async identity() {
      return { Account: account, Arn: state.foreignOperator ? environment.webRoleArn : operatorArn };
    },
    async stack({ input }) {
      assert.deepEqual(input, { StackName: stackId });
      return { Stacks: [{ StackId: stackId, StackName: stackName, RoleARN: environment.cloudFormationRoleArn,
        StackStatus: "UPDATE_COMPLETE", Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
        Parameters: Object.entries(parameters).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })) }] };
    },
    async template({ input }) {
      assert.deepEqual(input, { StackName: stackId, TemplateStage: "Original" });
      return { TemplateBody: JSON.stringify(state.template) };
    },
    async resources() {
      return { StackResourceSummaries: [
        { LogicalResourceId: "TenantService", ResourceType: "AWS::ECS::Service", PhysicalResourceId: serviceArn },
        { LogicalResourceId: "TenantTaskDefinition", ResourceType: "AWS::ECS::TaskDefinition", PhysicalResourceId: definition(state.revision) },
      ] };
    },
    async definition({ input }) {
      assert.deepEqual(input, { taskDefinition: definition(state.revision) });
      return { taskDefinition: { taskDefinitionArn: input.taskDefinition, networkMode: "awsvpc", status: "ACTIVE",
        executionRoleArn,
        containerDefinitions: [{ name: "speedfeast-backend", image: environment.tenantImage, environment: [
          { name: "SAAS_INSTANCE_ID", value: instanceId },
          { name: "SAAS_JWT_AUDIENCE", value: firstOpenControlAudience(instanceId, executionId) },
          { name: "TECHLONG_SAAS_CONTROL_TLS_NAME", value: hostname },
          { name: "TECHLONG_SAAS_CONTROL_TLS_PORT", value: "9443" },
        ], secrets: Object.entries(keys).map(([name, field]) => ({ name, valueFrom: arn + ":" + field + "::" + state.currentVersion })) }],
      } };
    },
    async service({ input }) {
      assert.deepEqual(input, { cluster, services: [serviceArn] });
      const primary = { status: "PRIMARY", taskDefinition: definition(state.revision), rolloutState: "COMPLETED" };
      return { services: [{ clusterArn: cluster, serviceArn: state.wrongService ? serviceArn + "-other" : serviceArn, status: "ACTIVE",
        serviceName: "tenant-service", taskDefinition: primary.taskDefinition, desiredCount: 1, runningCount: state.priorTasks ? 2 : 1,
        pendingCount: 0, deployments: state.priorTasks ? [primary, { status: "ACTIVE" }] : [primary] }] };
    },
    async listTasks({ input }) {
      assert.deepEqual(input, { cluster, serviceName: "tenant-service", desiredStatus: input.desiredStatus, maxResults: 100 });
      if (input.desiredStatus === "STOPPED") return { taskArns: state.drainingTask ? [task("3")] : [] };
      assert.equal(input.desiredStatus, "RUNNING");
      return { taskArns: state.priorTasks ? [task("1"), task("2")] : [task("2")] };
    },
    async tasks({ input }) {
      return { tasks: input.tasks.map(taskArn => ({ clusterArn: cluster, taskArn, group: "service:tenant-service", lastStatus: "RUNNING",
        desiredStatus: taskArn === task("3") ? "STOPPED" : "RUNNING", taskDefinitionArn: definition(state.revision - Number(taskArn !== task("2"))) })) };
    },
    async readSecret({ input }) {
      assert.equal(input.SecretId, arn);
      const result = versions.get(input.VersionId);
      if (!result) throw Object.assign(Error("version pending"), { name: "ResourceNotFoundException" });
      return { ARN: arn, VersionId: input.VersionId, VersionStages: result.stages, SecretString: JSON.stringify(result.material) };
    },
    async stageSecret({ input }) {
      assert.equal(input.SecretId, arn);
      assert.equal(input.ClientRequestToken, candidateVersionId);
      assert.deepEqual(input.VersionStages, ["techlong-tls-" + candidateVersionId]);
      const material = JSON.parse(input.SecretString);
      for (const key of Object.values(keys).filter(key => !key.startsWith("management_tls_"))) {
        assert.equal(material[key], versions.get(previousId).material[key]);
      }
      versions.set(input.ClientRequestToken, { material, stages: input.VersionStages });
      state.writes.push("stage");
      throw Error("simulated lost staging reply");
    },
    async update({ input }) {
      assert.equal(input.StackName, stackId);
      assert.equal(input.RoleARN, environment.cloudFormationRoleArn);
      const destination = input.ClientRequestToken.endsWith("-rollback") ? previousId : candidateVersionId;
      if (scoped) assert.equal(roleState.plan, "overlap", "the role must independently admit both versions before a rollout");
      assert.deepEqual(input.Parameters, Object.keys(parameters).map(ParameterKey => ({ ParameterKey, UsePreviousValue: true })));
      const expected = structuredClone(originalTemplate);
      expected.Resources.TenantTaskDefinition.Properties.ContainerDefinitions[0].Secrets = [...secretRows(destination), publicPin];
      assert.deepEqual(JSON.parse(input.TemplateBody), expected);
      state.writes.push(destination);
      state.template = expected;
      if (!state.deferRevision) {
        state.currentVersion = destination;
        state.revision++;
      }
      state.priorTasks = true;
      if (state.lostUpdate) throw Error("simulated lost stack update reply");
      return { StackId: stackId };
    },
  };
  const roleState = { plan: "previous", fault: null };
  if (scoped) {
    const plans = { previous: originalRole, candidate: createRolePlan(candidateVersionId), overlap: createRolePlan(previousId, candidateVersionId) };
    clients.rolePorts = { cfn: { async send({ constructor: { name }, input }) {
      assert.equal(input.StackName, roleStack);
      if (name === "DescribeStacksCommand") return { Stacks: [{ StackId: roleStack, StackName: originalRole.stackName,
        RoleARN: environment.cloudFormationRoleArn, StackStatus: "UPDATE_COMPLETE", Tags: roleProps(originalRole).Tags,
        Outputs: [{ OutputKey: "RoleArn", OutputValue: role.roleArn }, { OutputKey: "RoleId", OutputValue: role.roleId }] }] };
      if (name === "GetTemplateCommand") return { TemplateBody: canonicalJson(plans[roleState.plan].template) };
      if (name === "ListStackResourcesCommand") return { StackResourceSummaries: [{ LogicalResourceId: "TenantExecutionRole",
        PhysicalResourceId: originalRole.roleName, ResourceType: "AWS::IAM::Role", ResourceStatus: "UPDATE_COMPLETE" }] };
      assert.equal(name, "UpdateStackCommand");
      const next = Object.keys(plans).find(key => canonicalJson(plans[key].template) === input.TemplateBody);
      assert.ok(next);
      if (next !== "overlap") assert.equal(state.priorTasks || state.drainingTask, false);
      state.writes.push("role:" + next);
      if (roleState.fault === "unconfirmed") throw Error("lost before applying");
      roleState.plan = next;
      throw Error("lost after applying");
    } }, iam: { async send({ constructor: { name }, input }) {
      const current = plans[roleState.plan];
      if (name === "GetPolicyCommand") return { Policy: { Arn: boundaryArn, DefaultVersionId: "v1" } };
      if (name === "GetPolicyVersionCommand") return { PolicyVersion: { VersionId: "v1", IsDefaultVersion: true, Document: boundary } };
      assert.equal(input.RoleName, originalRole.roleName);
      if (name === "GetRoleCommand") return { Role: { RoleId: role.roleId, Arn: role.roleArn, RoleName: input.RoleName,
        Tags: roleProps(current).Tags, AssumeRolePolicyDocument: roleProps(current).AssumeRolePolicyDocument,
        PermissionsBoundary: { PermissionsBoundaryArn: boundaryArn, PermissionsBoundaryType: "PermissionsBoundaryPolicy" } } };
      if (name === "GetRolePolicyCommand") return { ...input, PolicyDocument: roleState.fault === "foreign-policy" ? {} : current.policy };
      if (name === "ListRolePoliciesCommand") return { PolicyNames: [current.policyName] };
      if (name === "ListAttachedRolePoliciesCommand") return { AttachedPolicies: [] };
      assert.fail(name);
    } } };
  }
  return { plan, approvedSha256, state, clients, roleState };
}

for (const [account, region, prefix] of [["123456789012", "ca-central-1", "demo"], ["987654321098", "eu-west-1", "second"]]) {
  test("operator TLS rotation stages, rolls and restores exact versions for " + prefix, async () => {
    const { plan, approvedSha256, state, clients } = await setup(firstOpenTestEnvironment(account, region, prefix, "example.test"));
    let receipt;
    const deps = {
      read: async file => JSON.stringify(file === "plan" ? plan : receipt),
      openRotation: opts => openTenantManagementTlsAwsRotation({ ...opts, clients,
        generate: (name, options) => tls.generateTenantManagementTls(name, { ...options, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE }) }),
    };
    receipt = await rotateTenantManagementTlsMain(["prepare", "plan", approvedSha256, "example"], deps);
    const duplicate = await rotateTenantManagementTlsMain(["prepare", "plan", approvedSha256, "example"], deps);
    assert.deepEqual(duplicate, receipt);
    assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE KEY|synthetic-|postgresql:/);
    assert.deepEqual(state.writes, ["stage"]);
    state.lostUpdate = true;
    state.deferRevision = prefix === "second";
    const set = action => rotateTenantManagementTlsMain([action, "plan", approvedSha256, "example", "receipt"], deps);
    assert.equal((await set("activate")).outcome, "PENDING");
    assert.equal((await set("activate")).outcome, "PENDING");
    assert.deepEqual(state.writes, ["stage", candidateVersionId]);
    if (state.deferRevision) {
      state.currentVersion = candidateVersionId;
      state.revision++;
      state.deferRevision = false;
    }
    state.priorTasks = false;
    state.drainingTask = true;
    assert.equal((await set("activate")).outcome, "PENDING");
    state.drainingTask = false;
    assert.equal((await set("activate")).outcome, "ALREADY_READY");
    assert.equal((await set("rollback")).outcome, "PENDING");
    state.priorTasks = false;
    assert.equal((await set("rollback")).outcome, "ALREADY_READY");
    assert.deepEqual(state.writes, ["stage", candidateVersionId, previousId]);
  });
}

test("rotation refuses foreign identities, workloads and changed non-TLS template before mutations", async () => {
  const { plan, approvedSha256, state, clients } = await setup(firstOpenTestEnvironment("123456789012", "ca-central-1", "demo", "example.test"));
  const signal = new AbortController().signal;
  await assert.rejects(openTenantManagementTlsAwsRotation({ plan, approvedSha256: "0".repeat(64), signal, clients }), /AWS_PLAN/);
  const adapter = await openTenantManagementTlsAwsRotation({ plan, approvedSha256, signal, clients });
  state.foreignOperator = true;
  await assert.rejects(adapter.prepare(), /AWS_OPERATOR/);
  state.foreignOperator = false;
  state.wrongService = true;
  await assert.rejects(adapter.prepare(), /AWS_SERVICE_BINDING/);
  state.wrongService = false;
  state.template.Resources.TenantService.Properties.OtherChange = true;
  await assert.rejects(adapter.prepare(), /AWS_TEMPLATE_SHA/);
  assert.deepEqual(state.writes, []);
});

test("tenant TLS rotation scopes overlap and narrowing to the observed role and waits for task drainage", async () => {
  const environment = firstOpenTestEnvironment("987654321098", "eu-west-1", "isolated", "example.test");
  const { plan, approvedSha256, state, clients, roleState } = await setup(environment, true);
  const signal = new AbortController().signal;
  const adapter = await openTenantManagementTlsAwsRotation({ plan, approvedSha256, signal, clients,
    generate: (name, options) => tls.generateTenantManagementTls(name, { ...options, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE }) });
  roleState.fault = "foreign-policy";
  await assert.rejects(adapter.prepare(), /ROLE_READBACK_SCOPE/);
  assert.deepEqual(state.writes, []);
  roleState.fault = null;
  const rotation = await adapter.prepare();
  roleState.fault = "unconfirmed";
  assert.equal(await adapter.publish(rotation, "activate"), "UNCONFIRMED");
  assert.deepEqual(state.writes, ["stage", "role:overlap"]);
  roleState.fault = null;
  assert.equal(await adapter.publish(rotation, "activate"), "PENDING");
  assert.equal(roleState.plan, "overlap");
  state.priorTasks = false;
  state.drainingTask = true;
  assert.equal(await adapter.publish(rotation, "activate"), "PENDING");
  assert.equal(roleState.plan, "overlap");
  state.drainingTask = false;
  assert.equal(await adapter.publish(rotation, "activate"), "ALREADY_READY");
  const receipt = await adapter.readExecutionRoleReceipt();
  assert.equal(receipt.applicationSecret.versionId, candidateVersionId);
  assert.equal(receipt.roleId, plan.executionRole.role.roleId);
  assert.equal(await adapter.publish(rotation, "rollback"), "PENDING");
  state.priorTasks = false;
  assert.equal(await adapter.publish(rotation, "rollback"), "ALREADY_READY");
  assert.deepEqual(await adapter.readExecutionRoleReceipt(), plan.executionRole.role);
  assert.deepEqual(state.writes, ["stage", "role:overlap", "role:overlap", candidateVersionId, "role:candidate",
    "role:overlap", previousId, "role:previous"]);
});
