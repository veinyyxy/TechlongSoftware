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
import { tenantManagementTlsExpiryFixture } from './fixtures/tenant-management-tls-expiry.mjs';

const keys = {
  DATABASE_URL: "database_url", HMAC_SECRET_KEY: "hmac_secret_key", JWT_SECRET_KEY: "jwt_secret_key",
  STRIPE_SECRET_KEY: "stripe_secret_key", STRIPE_WEBHOOK_SECRET: "stripe_webhook_secret",
  TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE: "management_tls_certificate", TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY: "management_tls_private_key",
};
const previousId = "a".repeat(32);
const candidateVersionId = "b".repeat(32);
const activeSource = async () => true;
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

async function setup(environment, scoped = false, expiryFixture = false) {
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
  const shortLived = expiryFixture ? await tenantManagementTlsExpiryFixture(hostname) : undefined;
  const material = { ...(shortLived?.material ?? await tls.generateTenantManagementTls(hostname, { opensslPath: process.env.TEST_OPENSSL_EXECUTABLE })),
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
    DeploymentId: deploymentId, ManagedBy: "techlong-provisioner", EnvironmentKey: environment.environmentKey,
    ProductId: fence.resourceFence.identity.productId, ResourceGeneration: "1", ExternalOperationEpoch: "1",
    ExternalOperationIntent: fence.intent, ExternalOperationMarker: fence.marker, ExternalOperationHash: fence.operationHash };
  const parameters = { AppInstanceId: instanceId, TenantHostname: hostname, FirstOpenExecutionId: executionId,
    TenantRuntimeSecretArn: arn, ImageUri: environment.tenantImage, ClusterName: cluster.split("/").at(-1),
    ...(scoped && { TaskExecutionRoleArn: executionRoleArn }) };
  const state = { template: structuredClone(originalTemplate), currentVersion: previousId, revision: 1, writes: [],
    priorTasks: false, drainingTask: false, lostUpdate: false, deferRevision: false, foreignOperator: false, wrongService: false,
    previousUnhealthy: false, candidateUnhealthy: false, oldTaskState: null, oldDesiredCount: 1, onOverlap: null };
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
      const old = state.currentVersion === previousId && state.oldTaskState;
      return { services: [{ clusterArn: cluster, serviceArn: state.wrongService ? serviceArn + "-other" : serviceArn, status: "ACTIVE",
        serviceName: "tenant-service", taskDefinition: primary.taskDefinition, desiredCount: old ? state.oldDesiredCount : 1,
        runningCount: old ? 0 : state.priorTasks ? 2 : 1,
        pendingCount: old === 'old-crash-loop' ? 1 : 0, deployments: state.priorTasks ? [primary, { status: "ACTIVE" }] : [primary] }] };
    },
    async listTasks({ input }) {
      assert.deepEqual(input, { cluster, serviceName: "tenant-service", desiredStatus: input.desiredStatus, maxResults: 100 });
      const old = state.currentVersion === previousId && state.oldTaskState;
      if (old) return { taskArns: input.desiredStatus === 'RUNNING' ? old === 'old-crash-loop' ? [task('4')] : [] : old === 'old-empty' ? [] : [task('5')] };
      if (input.desiredStatus === "STOPPED") return { taskArns: state.drainingTask ? [task("3")] : [] };
      assert.equal(input.desiredStatus, "RUNNING");
      return { taskArns: state.priorTasks ? [task("1"), task("2")] : [task("2")] };
    },
    async tasks({ input }) {
      const old = state.currentVersion === previousId && state.oldTaskState;
      if (old) return { tasks: input.tasks.map(taskArn => ({ clusterArn: cluster, taskArn, group: 'service:tenant-service',
        lastStatus: taskArn === task('4') ? 'PENDING' : 'STOPPED', desiredStatus: taskArn === task('4') ? 'RUNNING' : 'STOPPED',
        taskDefinitionArn: definition(old === 'foreign-stopped' ? state.revision + 8 : state.revision) })) };
      return { tasks: input.tasks.map(taskArn => ({ clusterArn: cluster, taskArn, group: "service:tenant-service", lastStatus: "RUNNING",
        desiredStatus: taskArn === task("3") ? "STOPPED" : "RUNNING",
        taskDefinitionArn: definition(Math.max(1, state.revision - Number(taskArn !== task("2")))),
        healthStatus: (state.currentVersion === previousId ? state.previousUnhealthy : state.candidateUnhealthy) ? "UNHEALTHY" : "HEALTHY" })) };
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
      if (next === 'overlap') state.onOverlap?.();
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
  return { plan, approvedSha256, state, clients, roleState, previousExpiresAt: shortLived?.expiresAt };
}

for (const [account, region, prefix] of [["123456789012", "ca-central-1", "demo"], ["987654321098", "eu-west-1", "second"]]) {
  test("operator TLS rotation stages, rolls and restores exact versions for " + prefix, async () => {
    const { plan, approvedSha256, state, clients } = await setup(firstOpenTestEnvironment(account, region, prefix, "example.test"));
    let receipt;
    const deps = {
      read: async file => JSON.stringify(file === "plan" ? plan : receipt),
      openRotation: opts => openTenantManagementTlsAwsRotation({ ...opts, clients,
        verifyManagement: async () => true,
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
    verifyManagement: async () => true, verifySource: activeSource,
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

function oldRotationScenario(environment, scoped = true, { signal, onManagement } = {}) {
  return setup(environment, scoped, true).then(fixture => {
    const { plan, approvedSha256, state, clients, previousExpiresAt } = fixture;
    let at = previousExpiresAt - 1000;
    let receipt, generated = 0, managementChecks = 0;
    const deps = {
      read: async file => JSON.stringify(file === 'plan' ? plan : receipt),
      openRotation: opts => openTenantManagementTlsAwsRotation({ ...opts, ...(signal && { signal }), clients, now: () => at, verifySource: activeSource,
        async verifyManagement(input) {
          assert.deepEqual(input.plan, plan);
          assert.equal(input.approvedSha256, approvedSha256);
          assert.equal(input.direction, 'activate');
          assert.equal(input.versionId, candidateVersionId);
          assert.equal(input.fingerprint, receipt.rotation.candidate.managementTlsFingerprintSha256);
          assert.equal(input.taskArns.length, 1);
          managementChecks++;
          await onManagement?.();
          return true;
        },
        generate(name, options) {
          generated++;
          return tls.generateTenantManagementTls(name, { ...options, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE });
        } }),
    };
    return { ...fixture, generated: () => generated, managementChecks: () => managementChecks,
      expire(mode) { at = previousExpiresAt + 1000; state.oldTaskState = mode; },
      async prepare() { receipt = await rotateTenantManagementTlsMain(['prepare', 'plan', approvedSha256, 'example'], deps); return receipt; },
      activate() { return rotateTenantManagementTlsMain(['activate', 'plan', approvedSha256, 'example', 'receipt'], deps); } };
  });
}

test('expired old ECS source can recover from zero running, stopped and crash-loop observations', async t => {
  for (const mode of ['old-empty', 'old-stopped', 'old-crash-loop']) await t.test(mode, async sub => {
    const environment = firstOpenTestEnvironment('987654321098', 'eu-west-1', 'old-roster', 'example.test');
    const scenario = await oldRotationScenario(environment);
    const { state, roleState } = scenario;
    state.oldTaskState = mode;
    await assert.rejects(scenario.prepare(), /TENANT_MANAGEMENT_TLS_AWS_NOT_READY/);
    scenario.expire(mode);
    state.oldDesiredCount = 0;
    await assert.rejects(scenario.prepare(), /TENANT_MANAGEMENT_TLS_AWS_NOT_READY/);
    state.oldDesiredCount = 1;
    state.oldTaskState = 'foreign-stopped';
    await assert.rejects(scenario.prepare(), /TENANT_MANAGEMENT_TLS_AWS_NOT_READY/);
    assert.deepEqual(state.writes, []);
    state.oldTaskState = mode;
    let prepared;
    try { prepared = await scenario.prepare(); }
    finally { sub.diagnostic(`mode=${mode} generated=${scenario.generated()} writes=${state.writes.length}`); }
    assert.deepEqual(await scenario.prepare(), prepared);
    assert.equal(scenario.generated(), 1);
    assert.deepEqual(state.writes, ['stage']);
    assert.equal((await scenario.activate()).outcome, 'PENDING');
    assert.equal(scenario.managementChecks(), 0);
    assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId]);
    state.priorTasks = false;
    assert.equal((await scenario.activate()).outcome, 'ALREADY_READY');
    assert.equal(scenario.managementChecks(), 1);
    assert.equal(roleState.plan, 'candidate');
    assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId, 'role:candidate']);
  });
});

async function pagedRotation(t, { sizes = [], mode = "old-empty", signal, onManagement } = {}) {
  const environment = firstOpenTestEnvironment("123456789012", "ca-central-1", "paged-roster", "example.test");
  const scenario = await oldRotationScenario(environment, true, { signal, onManagement });
  const { clients, state, plan } = scenario;
  const cluster = environment.ingress.clusterArn;
  const taskPrefix = plan.serviceArn.replace(":service/", ":task/").replace(/tenant-service$/, "");
  const definition = revision => `arn:aws:ecs:${environment.region}:${environment.account}:task-definition/${firstOpenTenantStackName(environment, plan.instanceId)}:${revision}`;
  const listing = clients.listTasks, describe = clients.tasks;
  let history = [], inventory;
  const reports = [], newTasks = new Map();
  const page = { list: undefined, batch: undefined, running: undefined };
  function setSizes(values) {
    newTasks.clear();
    let id = 16;
    history = values.map(size => Array.from({ length: size }, () => {
      const taskArn = taskPrefix + (id++).toString(16).padStart(32, "0");
      newTasks.set(taskArn, { taskArn, clusterArn: cluster, group: "service:tenant-service",
        taskDefinitionArn: definition(1), desiredStatus: "STOPPED", lastStatus: "STOPPED" });
      return taskArn;
    }));
  }
  setSizes(sizes);
  clients.listTasks = async (command, options) => {
    const { input } = command;
    const { nextToken, ...scope } = input;
    assert.deepEqual(scope, { cluster, serviceName: "tenant-service", desiredStatus: input.desiredStatus, maxResults: 100 });
    if (signal) assert.equal(options.abortSignal, signal);
    if (input.desiredStatus === "RUNNING") {
      return page.running ? page.running(input, options) : listing(command, options);
    }
    assert.equal(input.desiredStatus, "STOPPED");
    if (nextToken === undefined) reports.push(inventory = { pages: [], batches: [] });
    const index = nextToken === undefined ? 0 : Number(nextToken.split("-")[1]);
    assert.ok(Number.isInteger(index) && index < (history.length || 1), "unexpected page token");
    const result = { taskArns: [...(history[index] ?? [])],
      ...(index + 1 < history.length && { nextToken: `page-${index + 1}` }) };
    inventory.pages.push(result.taskArns.length);
    return page.list ? page.list(result, index, options, input) : result;
  };
  clients.tasks = async (command, options) => {
    const { input } = command;
    assert.equal(input.cluster, cluster);
    if (signal) assert.equal(options.abortSignal, signal);
    assert.ok(input.tasks.length > 0 && input.tasks.length <= 100);
    if (!newTasks.has(input.tasks[0])) return describe(command, options);
    const batch = inventory.batches.push(input.tasks.length) - 1;
    const result = { tasks: input.tasks.map(arn => {
      assert.ok(newTasks.has(arn), "unexpected history ARN requested");
      return { ...newTasks.get(arn) };
    }) };
    return page.batch ? page.batch(result, batch, options) : result;
  };
  const report = (phase, result) => t.diagnostic(JSON.stringify({ phase, result, inventories: reports.splice(0),
    generated: scenario.generated(), management: scenario.managementChecks(), writes: [...state.writes],
    stage: state.writes.filter(value => value === "stage").length,
    overlap: state.writes.filter(value => value === "role:overlap").length,
    updates: state.writes.filter(value => value === candidateVersionId).length,
    narrowed: state.writes.filter(value => value === "role:candidate").length }));
  scenario.expire(mode);
  return { ...scenario, taskPrefix, definition, setSizes, page, reports, report };
}

test("expired TLS rotation reads complete STOPPED history at ECS pagination boundaries", async t => {
  for (const size of [0, 1, 99, 100, 101, 199, 200, 201, 301]) await t.test(String(size), async sub => {
    const sizes = Array.from({ length: Math.ceil(size / 100) }, (_, index) => Math.min(size - index * 100, 100));
    const scenario = await pagedRotation(sub, { sizes });
    const { state, roleState, reports, report } = scenario;
    const expected = { pages: size ? sizes : [0], batches: sizes };
    let prepared;
    try { prepared = await scenario.prepare(); }
    catch (error) { report(`prepare-${size}`, error.message); throw error; }
    assert.ok(prepared.rotation);
    assert.deepEqual(reports, [expected, expected]);
    report(`prepare-${size}`, "staged");
    assert.equal((await scenario.activate()).outcome, "PENDING");
    state.priorTasks = false;
    assert.equal((await scenario.activate()).outcome, "ALREADY_READY");
    assert.ok(reports.length >= 4);
    for (const row of reports) assert.deepEqual(row, expected);
    report(`activate-${size}`, "ALREADY_READY");
    assert.equal((await scenario.activate()).outcome, "ALREADY_READY");
    assert.ok(reports.length > 0);
    for (const row of reports) assert.deepEqual(row, expected);
    assert.equal(scenario.generated(), 1);
    assert.equal(scenario.managementChecks(), 2);
    assert.equal(roleState.plan, "candidate");
    assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId, "role:candidate"]);
    report(`repeat-${size}`, "ALREADY_READY");
  });
});

test("expired TLS rotation follows short and uneven pages for both ECS task selectors", async t => {
  const scenario = await pagedRotation(t, { sizes: [18, 0, 27, 56], mode: "old-crash-loop" });
  const { state, clients, page, reports, report } = scenario;
  const runningPages = [];
  const previousPending = scenario.taskPrefix + "4".repeat(32);
  page.running = input => {
    runningPages.push(input.nextToken ?? "first");
    return input.nextToken
      ? { taskArns: [previousPending] }
      : { taskArns: [], nextToken: "active-page-2" };
  };
  let pendingBatches = 0;
  const read = clients.tasks;
  clients.tasks = async (command, options) => {
    if (command.input.tasks.includes(previousPending)) pendingBatches++;
    return read(command, options);
  };
  await scenario.prepare();
  assert.deepEqual(runningPages, ["first", "active-page-2", "first", "active-page-2"]);
  assert.equal(pendingBatches, 2);
  assert.deepEqual(reports, Array.from({ length: 2 }, () => ({ pages: [18, 0, 27, 56], batches: [100, 1] })));
  report("uneven-stopped-and-paged-running-prepare", "staged");
  page.running = undefined;
  assert.equal((await scenario.activate()).outcome, "PENDING");
  state.priorTasks = false;
  assert.equal((await scenario.activate()).outcome, "ALREADY_READY");
  assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId, "role:candidate"]);
  report("uneven-stopped-and-paged-running-finish", "ALREADY_READY");
});

test("expired TLS rotation rechecks history growth at prepare, permission crossover and task drainage", async t => {
  for (const timing of ["after prepare", "after permissions overlap"]) await t.test(timing, async sub => {
    const scenario = await pagedRotation(sub, { sizes: [1] });
    const { state, roleState, page, reports, report } = scenario;
    const prepared = await scenario.prepare();
    assert.ok(prepared.rotation);
    report("prepare-original-history", "staged");
    if (timing === "after prepare") scenario.setSizes([100, 1]);
    else state.onOverlap = () => scenario.setSizes([100, 1]);
    state.lostUpdate = true;
    assert.equal((await scenario.activate()).outcome, "PENDING");
    assert.ok(reports.some(row => row.pages.length === 2 && row.batches.length === 2));
    assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId]);
    report("history-growth-with-lost-update-reply", "PENDING");
    state.priorTasks = false;
    page.batch = (result, index) => {
      if (index === 1) result.tasks[0].lastStatus = "STOPPING";
      return result;
    };
    assert.equal((await scenario.activate()).outcome, "PENDING");
    assert.equal(roleState.plan, "overlap");
    assert.equal(scenario.managementChecks(), 0);
    assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId]);
    report("last-page-old-task-still-stopping", "PENDING");
    page.batch = undefined;
    assert.equal((await scenario.activate()).outcome, "ALREADY_READY");
    assert.equal((await scenario.activate()).outcome, "ALREADY_READY");
    assert.equal(scenario.generated(), 1);
    assert.equal(scenario.managementChecks(), 2);
    assert.equal(roleState.plan, "candidate");
    assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId, "role:candidate"]);
    report("same-plan-finish-and-repeat", "ALREADY_READY");
  });
});

test("expired TLS rotation fails closed on invalid pages and task batches before any write", async t => {
  const taskError = /TENANT_MANAGEMENT_TLS_AWS_TASKS$/;
  const tokenError = /TENANT_MANAGEMENT_TLS_AWS_TASKS_PAGE_TOKEN$/;
  const scenarios = [
    ["another tenant on page two", [100, 100, 1], ({ page }) => {
      page.batch = (result, index) => {
        if (index === 1) result.tasks[3].group = "service:other-tenant";
        return result;
      };
    }, taskError],
    ["other environment ARN on the last page", [100, 100, 1], ({ page }) => {
      page.list = (result, index) => {
        if (index === 2) result.taskArns[0] = result.taskArns[0].replace(":ca-central-1:123456789012:", ":eu-west-1:987654321098:");
        return result;
      };
    }, taskError],
    ["wrong definition on the last page", [100, 100, 1], ({ page, definition }) => {
      page.batch = (result, index) => {
        if (index === 2) result.tasks[0].taskDefinitionArn = definition(8);
        return result;
      };
    }, /TENANT_MANAGEMENT_TLS_AWS_NOT_READY$/],
    ["ARN repeated across pages", [100, 1], ({ page }) => {
      let first;
      page.list = (result, index) => {
        if (index === 0) first = result.taskArns[0];
        else result.taskArns[0] = first;
        return result;
      };
    }, taskError],
    ["same ARN in RUNNING and STOPPED", [100, 2], ({ page, taskPrefix, definition, plan, clients }) => {
      const shared = taskPrefix + "10".padStart(32, "0");
      page.running = () => ({ taskArns: [shared] });
      const read = clients.tasks;
      clients.tasks = async (command, options) => command.input.tasks.length === 1
        ? { tasks: [{ taskArn: shared, clusterArn: plan.environment.ingress.clusterArn, group: "service:tenant-service",
          taskDefinitionArn: definition(1), desiredStatus: "RUNNING", lastStatus: "RUNNING" }] }
        : read(command, options);
    }, taskError],
    ["next token repeats the current token", [100, 100, 1], ({ page }) => {
      page.list = (result, index, _options, input) => index === 1 ? { ...result, nextToken: input.nextToken } : result;
    }, tokenError],
    ["next token cycles back to an earlier page", [100, 100, 1], ({ page }) => {
      page.list = (result, index) => index === 2 ? { ...result, nextToken: "page-1" } : result;
    }, tokenError],
    ["page limit reached", Array(21).fill(1), () => {}, /TENANT_MANAGEMENT_TLS_AWS_TASKS_PAGE_LIMIT$/],
    ["page exceeds 100 entries", [101], () => {}, taskError],
    ["second page query failed", [100, 100, 1], ({ page }) => {
      page.list = (result, index) => { if (index === 1) throw Error("second page failed"); return result; };
    }, /second page failed/],
    ["last page reply lost", [100, 100, 1], ({ page }) => {
      page.list = (result, index) => { if (index === 2) throw Error("last page reply lost"); return result; };
    }, /last page reply lost/],
    ["last batch omitted a requested task", [100, 2], ({ page }) => {
      page.batch = (result, index) => { if (index === 1) result.tasks.pop(); return result; };
    }, taskError],
    ["last batch included an extra task", [100, 2], ({ page, taskPrefix }) => {
      page.batch = (result, index) => {
        if (index === 1) result.tasks.push({ ...result.tasks[0], taskArn: taskPrefix + "f".repeat(32) });
        return result;
      };
    }, taskError],
    ["last batch substituted a duplicate task", [100, 2], ({ page }) => {
      page.batch = (result, index) => {
        if (index === 1) result.tasks[1] = { ...result.tasks[0] };
        return result;
      };
    }, taskError],
    ["last batch returned failures", [100, 1], ({ page }) => {
      page.batch = (result, index) => index === 1 ? { ...result, failures: [{ reason: "MISSING" }] } : result;
    }, taskError],
    ["foreign cluster in the last batch", [100, 1], ({ page }) => {
      page.batch = (result, index) => {
        if (index === 1) result.tasks[0].clusterArn += "-foreign";
        return result;
      };
    }, taskError],
    ["task status changed between list and details", [100, 1], ({ page }) => {
      page.batch = (result, index) => {
        if (index === 1) result.tasks[0].desiredStatus = "RUNNING";
        return result;
      };
    }, taskError],
  ];
  for (const [label, sizes, fault, expected] of scenarios) await t.test(label, async sub => {
    const scenario = await pagedRotation(sub, { sizes });
    fault(scenario);
    await assert.rejects(scenario.prepare(), expected);
    assert.equal(scenario.generated(), 0);
    assert.equal(scenario.managementChecks(), 0);
    assert.deepEqual(scenario.state.writes, []);
    sub.diagnostic("successful recovery receipts=0");
    scenario.report(label, expected.source);
  });
});

test("expired TLS rotation honors the shared signal during a paged read or a late batch", async t => {
  for (const phase of ["timeout during list", "abort during describe"]) await t.test(phase, async sub => {
    const controller = new AbortController();
    const scenario = await pagedRotation(sub, { sizes: [100, 1], signal: controller.signal });
    if (phase === "timeout during list") {
      scenario.page.list = async (result, index) => {
        if (index === 1) {
          const timeout = AbortSignal.timeout(5);
          await new Promise(resolve => setTimeout(resolve, 15));
          controller.abort(timeout.reason);
        }
        return result;
      };
    } else {
      scenario.page.batch = (result, index) => {
        if (index === 1) controller.abort(Error("cancel during ECS details"));
        return result;
      };
    }
    await assert.rejects(scenario.prepare(), error => error === controller.signal.reason);
    assert.equal(scenario.generated(), 0);
    assert.equal(scenario.managementChecks(), 0);
    assert.deepEqual(scenario.state.writes, []);
    scenario.report(phase, controller.signal.reason.name);
  });
});

test("expired TLS rotation preserves overlap on incomplete or changing history after writes", async t => {
  let scenario, historyChanged = false;
  scenario = await pagedRotation(t, { sizes: [100, 1], onManagement() {
    if (!historyChanged) {
      scenario.setSizes([100, 2]);
      historyChanged = true;
    }
  } });
  const { state, roleState, page, report } = scenario;
  await scenario.prepare();
  state.onOverlap = () => {
    page.list = (row, index) => { if (index === 1) throw Error("lost after overlap"); return row; };
  };
  await assert.rejects(scenario.activate(), /TENANT_MANAGEMENT_TLS_ROTATION_WORKLOAD_READ$/);
  assert.equal(roleState.plan, "overlap");
  assert.deepEqual(state.writes, ["stage", "role:overlap"]);
  report("second page failed after overlap", "stopped");
  page.list = (row, index) => {
    if (index === 1 && state.currentVersion === candidateVersionId) throw Error("lost after workload update");
    return row;
  };
  state.lostUpdate = true;
  assert.equal((await scenario.activate()).outcome, "UNCONFIRMED");
  assert.equal(roleState.plan, "overlap");
  assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId]);
  report("second page failed after update", "UNCONFIRMED");
  page.list = undefined;
  state.priorTasks = false;
  assert.equal((await scenario.activate()).outcome, "PENDING");
  assert.equal(scenario.managementChecks(), 1);
  assert.equal(roleState.plan, "overlap");
  assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId]);
  report("history changed during management verification", "PENDING");
  assert.equal((await scenario.activate()).outcome, "ALREADY_READY");
  assert.equal(roleState.plan, "candidate");
  assert.equal(scenario.generated(), 1);
  assert.equal(scenario.managementChecks(), 2);
  assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId, "role:candidate"]);
  report("same plan after independent read", "ALREADY_READY");
});

test('expired old ECS source can recover after prepare or after role overlap without repeating a lost update', async t => {
  for (const timing of ['after-prepare', 'after-overlap']) await t.test(timing, async sub => {
    const environment = firstOpenTestEnvironment('123456789012', 'ca-central-1', 'old-overlap', 'example.test');
    const scenario = await oldRotationScenario(environment);
    const { state, roleState } = scenario;
    await scenario.prepare();
    if (timing === 'after-prepare') scenario.expire('old-stopped');
    else state.onOverlap = () => scenario.expire('old-stopped');
    state.lostUpdate = true;
    const result = await scenario.activate();
    sub.diagnostic(`timing=${timing} disposition=${result.outcome} writes=${state.writes.length}`);
    assert.equal(result.outcome, 'PENDING');
    assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId]);
    assert.equal((await scenario.activate()).outcome, 'PENDING');
    assert.equal(scenario.managementChecks(), 0);
    state.priorTasks = false;
    assert.equal((await scenario.activate()).outcome, 'ALREADY_READY');
    assert.equal(scenario.managementChecks(), 1);
    assert.equal(roleState.plan, 'candidate');
    assert.equal(scenario.generated(), 1);
    assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId, 'role:candidate']);
  });
});

test('expired old ECS source with a healthy roster still needs its approved scoped execution role', async () => {
  const environment = firstOpenTestEnvironment('123456789012', 'ca-central-1', 'old-role', 'example.test');
  const unscoped = await oldRotationScenario(environment, false);
  unscoped.expire(null);
  await assert.rejects(unscoped.prepare(), /TENANT_MANAGEMENT_TLS_AWS_NOT_READY/);
  assert.equal(unscoped.generated(), 0);
  assert.deepEqual(unscoped.state.writes, []);

  const scoped = await oldRotationScenario(environment);
  scoped.expire(null);
  await scoped.prepare();
  assert.equal(scoped.generated(), 1);
  assert.deepEqual(scoped.state.writes, ['stage']);
  assert.equal((await scoped.activate()).outcome, 'PENDING');
  scoped.state.priorTasks = false;
  assert.equal((await scoped.activate()).outcome, 'ALREADY_READY');
  assert.deepEqual(scoped.state.writes, ['stage', 'role:overlap', candidateVersionId, 'role:candidate']);
});

test('expired old ECS source with role overlap cannot prepare a duplicate candidate', async () => {
  const environment = firstOpenTestEnvironment('123456789012', 'ca-central-1', 'old-overlap-retry', 'example.test');
  const scenario = await oldRotationScenario(environment);
  const { state, roleState } = scenario;
  await scenario.prepare();
  scenario.expire('old-stopped');
  // Advance the role independently, then expose a conflicting old roster at the stack write gate.
  state.onOverlap = () => { state.oldTaskState = 'foreign-stopped'; };
  assert.equal((await scenario.activate()).outcome, 'UNCONFIRMED');
  assert.equal(roleState.plan, 'overlap');
  state.oldTaskState = 'old-stopped';
  await assert.rejects(scenario.prepare(), /TENANT_MANAGEMENT_TLS_AWS_EXECUTION_ROLE_NOT_READY/);
  assert.equal(scenario.generated(), 1);
  assert.deepEqual(state.writes, ['stage', 'role:overlap']);
  assert.equal((await scenario.activate()).outcome, 'PENDING');
  assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId]);
});

test('formal AWS rotation recovers an exact unhealthy previous workload with a verified expired certificate', async t => {
  const environment = firstOpenTestEnvironment('987654321098', 'eu-west-1', 'expired', 'example.test');
  const { plan, approvedSha256, state, clients, roleState, previousExpiresAt } = await setup(environment, true, true);
  let at = previousExpiresAt - 1000;
  let receipt, generated = 0;
  const deps = {
    read: async file => JSON.stringify(file === 'plan' ? plan : receipt),
    openRotation: opts => openTenantManagementTlsAwsRotation({ ...opts, clients, now: () => at, verifySource: activeSource,
      verifyManagement: async () => true,
      generate(name, options) {
        generated++;
        return tls.generateTenantManagementTls(name, { ...options, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE });
      } }),
  };
  const prepare = () => rotateTenantManagementTlsMain(['prepare', 'plan', approvedSha256, 'example'], deps);
  const set = action => rotateTenantManagementTlsMain([action, 'plan', approvedSha256, 'example', 'receipt'], deps);
  state.previousUnhealthy = true;
  await assert.rejects(prepare(), /TENANT_MANAGEMENT_TLS_AWS_NOT_READY/);
  at = previousExpiresAt + 1000;
  state.priorTasks = true;
  await assert.rejects(prepare(), /TENANT_MANAGEMENT_TLS_AWS_NOT_READY/);
  state.priorTasks = false;
  assert.deepEqual(state.writes, []);
  try { receipt = await prepare(); }
  finally { t.diagnostic(`expired source unhealthy generated=${generated} writes=${state.writes.length}`); }
  assert.deepEqual(await prepare(), receipt);
  assert.equal(generated, 1);
  assert.deepEqual(state.writes, ['stage']);
  assert.equal((await set('activate')).outcome, 'PENDING');
  assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId]);
  assert.equal((await set('activate')).outcome, 'PENDING');
  state.priorTasks = false;
  state.candidateUnhealthy = true;
  assert.equal((await set('activate')).outcome, 'PENDING');
  assert.equal(roleState.plan, 'overlap');
  state.candidateUnhealthy = false;
  assert.equal((await set('activate')).outcome, 'ALREADY_READY');
  assert.equal(roleState.plan, 'candidate');
  assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId, 'role:candidate']);
  await assert.rejects(set('rollback'), /TENANT_MANAGEMENT_TLS_CERTIFICATE/);
  assert.deepEqual(state.writes, ['stage', 'role:overlap', candidateVersionId, 'role:candidate']);
});

test("formal activation never narrows permissions before explicit ECS health and private management proof", async t => {
  for (const scenario of ["UNKNOWN", "missing", "management unavailable"]) {
    await t.test(scenario, async () => {
      const environment = firstOpenTestEnvironment("987654321098", "eu-west-1", "readiness", "example.test");
      const { plan, approvedSha256, state, clients, roleState } = await setup(environment, true);
      const describeTasks = clients.tasks;
      clients.tasks = async command => {
        const result = await describeTasks(command);
        if (state.currentVersion === candidateVersionId) for (const task of result.tasks) {
          if (scenario === "UNKNOWN") task.healthStatus = "UNKNOWN";
          if (scenario === "missing") delete task.healthStatus;
        }
        return result;
      };
      let receipt, probes = 0;
      const deps = {
        read: async file => JSON.stringify(file === "plan" ? plan : receipt),
        openRotation: options => openTenantManagementTlsAwsRotation({ ...options, clients, verifySource: activeSource,
          verifyManagement: async () => { probes++; return false; },
          generate: (name, existing) => tls.generateTenantManagementTls(name,
            { ...existing, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE }) }),
      };
      receipt = await rotateTenantManagementTlsMain(["prepare", "plan", approvedSha256, "example"], deps);
      const activate = () => rotateTenantManagementTlsMain(["activate", "plan", approvedSha256, "example", "receipt"], deps);
      assert.equal((await activate()).outcome, "PENDING");
      state.priorTasks = false;
      const result = await activate();
      t.diagnostic(JSON.stringify({ scenario, outcome: result.outcome, probes, writes: state.writes }));
      assert.equal(result.outcome, "PENDING");
      assert.equal(result.executionRole, undefined);
      assert.equal(roleState.plan, "overlap");
      assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId]);
      assert.equal(probes, scenario === "management unavailable" ? 1 : 0);
    });
  }
});

test("formal repeat activation revalidates the approved management target and rejects incomplete new task rosters", async t => {
  const environment = firstOpenTestEnvironment("987654321098", "eu-west-1", "readiness", "example.test");
  const { plan, approvedSha256, state, clients, roleState } = await setup(environment, true);
  const originalService = clients.service, originalTasks = clients.tasks, originalDefinition = clients.definition;
  let receipt, scenario, probeResult = true, probes = 0;
  clients.service = async command => {
    const result = await originalService(command);
    if (state.currentVersion === candidateVersionId) {
      const service = result.services[0];
      if (scenario === "zero") service.runningCount = 0;
      if (scenario === "short") service.desiredCount = 2;
      if (scenario === "deploying") service.deployments[0].rolloutState = "IN_PROGRESS";
    }
    return result;
  };
  clients.tasks = async command => {
    const result = await originalTasks(command);
    if (scenario === "conflicting-health" && state.currentVersion === candidateVersionId) {
      for (const task of result.tasks) task.containers = [{ name: "speedfeast-backend", healthStatus: "UNHEALTHY" }];
    }
    return result;
  };
  clients.definition = async command => {
    const result = await originalDefinition(command);
    if (scenario === "wrong-version" && state.currentVersion === candidateVersionId) {
      result.taskDefinition.containerDefinitions[0].secrets[0].valueFrom += "invalid";
    }
    return result;
  };
  const deps = { read: async file => JSON.stringify(file === "plan" ? plan : receipt),
    openRotation: options => openTenantManagementTlsAwsRotation({ ...options, clients, verifySource: activeSource,
      verifyManagement: async input => {
        probes++;
        assert.deepEqual(input.plan, plan);
        assert.equal(input.approvedSha256, approvedSha256);
        assert.equal(input.direction, "activate");
        assert.equal(input.versionId, candidateVersionId);
        assert.equal(input.fingerprint, receipt.rotation.candidate.managementTlsFingerprintSha256);
        assert.equal(input.taskArns.length, 1);
        if (probeResult === "lost") throw Error("simulated response loss");
        return probeResult;
      },
      generate: (hostname, existing) => tls.generateTenantManagementTls(hostname,
        { ...existing, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE }) }) };
  receipt = await rotateTenantManagementTlsMain(["prepare", "plan", approvedSha256, "example"], deps);
  const activate = () => rotateTenantManagementTlsMain(["activate", "plan", approvedSha256, "example", "receipt"], deps);
  assert.equal((await activate()).outcome, "PENDING");
  state.priorTasks = false;
  for (scenario of ["zero", "short", "deploying", "conflicting-health"]) {
    assert.equal((await activate()).outcome, "PENDING", scenario);
  }
  scenario = "wrong-version";
  await assert.rejects(activate(), /AWS_SERVICE_BINDING/);
  assert.equal(probes, 0);
  scenario = undefined;
  probeResult = "lost";
  assert.equal((await activate()).outcome, "UNCONFIRMED");
  assert.equal(roleState.plan, "overlap");
  assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId]);
  probeResult = true;
  const ready = await activate();
  assert.equal(ready.outcome, "ALREADY_READY");
  assert.equal(ready.executionRole.applicationSecret.versionId, candidateVersionId);
  assert.equal(roleState.plan, "candidate");
  probeResult = false;
  const recheck = await activate();
  assert.equal(recheck.outcome, "PENDING");
  assert.equal(recheck.executionRole, undefined);
  assert.equal(probes, 3);
  assert.deepEqual(state.writes, ["stage", "role:overlap", candidateVersionId, "role:candidate"]);
  t.diagnostic(JSON.stringify({ probes, writes: state.writes, outcomes: ["UNCONFIRMED", ready.outcome, recheck.outcome] }));
});

test("formal expired recovery stops before a write if the source is no longer admitted", async t => {
  const environment = firstOpenTestEnvironment("987654321098", "eu-west-1", "admission", "example.test");
  const { plan, approvedSha256, state, clients, roleState, previousExpiresAt } = await setup(environment, true, true);
  let receipt, generated = 0, active = false, retireAfterOverlap = false, proofs = 0;
  const deps = {
    read: async file => JSON.stringify(file === "plan" ? plan : receipt),
    openRotation: options => openTenantManagementTlsAwsRotation({ ...options, clients, now: () => previousExpiresAt + 1000,
      verifySource: async ({ plan: verified, approvedSha256: approved, direction, versionId, fingerprint }) => {
        assert.deepEqual(verified, plan);
        assert.equal(approved, approvedSha256);
        assert.equal(direction, "activate");
        assert.equal(versionId, previousId);
        assert.equal(fingerprint, plan.previous.managementTlsFingerprintSha256);
        return active && !(retireAfterOverlap && roleState.plan === "overlap");
      },
      verifyManagement: async () => { proofs++; return true; },
      generate: (hostname, existing) => {
        generated++;
        return tls.generateTenantManagementTls(hostname, { ...existing, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE });
      } }),
  };
  const prepare = () => rotateTenantManagementTlsMain(["prepare", "plan", approvedSha256, "example"], deps);
  const activate = () => rotateTenantManagementTlsMain(["activate", "plan", approvedSha256, "example", "receipt"], deps);
  await assert.rejects(prepare(), /AWS_SOURCE_UNCONFIRMED/);
  assert.deepEqual(state.writes, []);
  active = true;
  receipt = await prepare();
  active = false;
  assert.equal((await activate()).outcome, "UNCONFIRMED");
  assert.deepEqual(state.writes, ["stage"]);
  active = true;
  retireAfterOverlap = true;
  assert.equal((await activate()).outcome, "UNCONFIRMED");
  assert.equal(roleState.plan, "overlap");
  assert.deepEqual(state.writes, ["stage", "role:overlap"]);
  assert.equal((await activate()).outcome, "UNCONFIRMED");
  assert.equal(generated, 1);
  assert.equal(proofs, 0);
  assert.deepEqual(state.writes, ["stage", "role:overlap"]);
  t.diagnostic(JSON.stringify({ generated, successfulProofs: proofs, writes: state.writes }));
});
