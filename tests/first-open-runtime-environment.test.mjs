import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { FIRST_OPEN_ENVIRONMENT_ENV, FIRST_OPEN_ENVIRONMENT_SHA_ENV, firstOpenTenantStackName,
  readFirstOpenEnvironment } from "../ops/platform-hosting-v1/first-open-environment.ts";
import { attestFirstOpenWebChildHost, readFirstOpenWebChildBinding } from "../ops/platform-hosting-v1/first-open-task-identity.ts";
import { createFirstOpenRdsResourceFactory } from "../ops/platform-hosting-v1/first-open-rds-resources.ts";
import { assertFirstOpenSharedListenerRoster } from "../lib/deployments/releases/sampling.ts";
import { FIRST_OPEN_SHARED_CONTROL_PATH_REGEX } from "../lib/deployments/execution/first-open-tenant-network.ts";
import { bindSharedTenantMediaAccess, SHARED_TENANT_MEDIA_POLICY_NAME, sharedTenantMediaTaskPolicy, sharedTenantMediaTaskRoleArn,
  sharedTenantMediaTaskTrustPolicy, verifySharedTenantMediaRoleObservation } from "../lib/deployments/execution/first-open-shared-media-access.ts";
import { firstOpenTestEnvironment as target } from "./fixtures/first-open-environment.mjs";
import { sharedTenantObjectPrefix } from "../lib/deployments/execution/first-open-shared-media.mjs";

const digest = "a".repeat(64);
const token = "b".repeat(32);
const now = Date.parse("2030-01-01T00:00:00Z");
const sha = input => createHash("sha256").update(input).digest("hex");


function pins(environment, overrides = {}) {
  const envJson = JSON.stringify(environment);
  const host = JSON.stringify({
    version: "techlong/web-child-host/v1", clusterArn: environment.webClusterArn, family: environment.webTaskFamily, containerName: "web",
    taskRoleArn: environment.webRoleArn, image: environment.platformRepository + "@sha256:" + digest,
    controlHost: environment.rds.host, controlDatabase: "techlong_control", writeDbRole: "web_writer", readDbRole: "web_reader",
    ...overrides,
  });
  return { [FIRST_OPEN_ENVIRONMENT_ENV]: envJson, [FIRST_OPEN_ENVIRONMENT_SHA_ENV]: sha(envJson),
    TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_JSON: host, TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_SHA256: sha(host),
    AWS_REGION: environment.region, AWS_DEFAULT_REGION: environment.region, AWS_EXECUTION_ENV: "AWS_ECS_FARGATE",
    ECS_CONTAINER_METADATA_URI_V4: "http://169.254.170.2/v4/web-host", AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/web-role" };
}

const first = target("111122223333", "ca-central-1", "test-one", "data.example");
const second = target("777788889999", "eu-west-2", "test-two", "other.example");

test("both targets attest the Fargate host role, repository, digest, region and task independently", async () => {
  for (const scope of [first, second]) {
    const env = pins(scope);
    assert.deepEqual(readFirstOpenEnvironment(env), scope);
    const binding = readFirstOpenWebChildBinding(env);
    const taskArn = `arn:aws:ecs:${scope.region}:${scope.account}:task/${scope.webClusterArn.split("/")[1]}/${token}`;
    const reads = [];
    const identity = await attestFirstOpenWebChildHost({ env, binding, signal: new AbortController().signal, now: () => now,
      async readLocal(url) {
        reads.push(url.toString());
        if (url.pathname.endsWith("/task")) return { Cluster: scope.webClusterArn, Family: scope.webTaskFamily, LaunchType: "FARGATE",
          TaskARN: taskArn, Revision: "4", Containers: [{ Name: "web", Image: binding.image, ImageID: "sha256:" + digest }] };
        return { RoleArn: scope.webRoleArn, AccessKeyId: "ASIA" + "X".repeat(16), SecretAccessKey: "x".repeat(40),
          Token: "x".repeat(24), Expiration: new Date(now + 240_000).toISOString() };
      } });
    assert.equal(identity.taskArn, taskArn);
    assert.equal(identity.taskDefinitionArn, `arn:aws:ecs:${scope.region}:${scope.account}:task-definition/${scope.webTaskFamily}:4`);
    assert.equal(identity.roleArn, scope.webRoleArn);
    assert.equal(reads.length, 2);
    assert.match(firstOpenTenantStackName(scope, "app_" + token), new RegExp("^" + scope.tenantStackPrefix));
  }
});

test("cross-environment host pins, resource pins and RDS routes are rejected", async () => {
  for (const replacement of [
    { clusterArn: first.webClusterArn }, { taskRoleArn: first.webRoleArn }, { controlHost: first.rds.host },
    { image: first.platformRepository + "@sha256:" + digest },
  ]) assert.throws(() => readFirstOpenWebChildBinding(pins(second, replacement)), /TASK_BINDING/);
  for (const replacement of [
    { ingress: first.ingress }, { ownershipTableArn: first.ownershipTableArn }, { controlPublicKey: first.controlPublicKey },
    { rds: first.rds }, { tenantImage: first.tenantImage },
  ]) assert.throws(() => readFirstOpenEnvironment(pins({ ...second, ...replacement })), /ENVIRONMENT_BINDING/);
  const env = pins(second);
  const binding = readFirstOpenWebChildBinding(env);
  let localReads = 0;
  await assert.rejects(attestFirstOpenWebChildHost({ env: { ...env, AWS_REGION: first.region }, binding, signal: new AbortController().signal,
    async readLocal() { localReads++; } }), /TASK_IDENTITY_ENV/);
  assert.equal(localReads, 0);
});

test("the production resource factory reads only the approved execution's scoped durable pin and stops before provider access", async () => {
  const executionId = "exec_" + token;
  for (const [stored, error] of [[null, /RESOURCE_BINDING_MISSING/],
    [{ resourceBinding: { environment: first.environmentId }, resourceBindingSha256: digest }, /RESOURCE_BINDING_SCOPE/]]) {
    let providerCalls = 0;
    const fail = () => { providerCalls++; throw Error("UNEXPECTED_PROVIDER_ACCESS"); };
    const factory = createFirstOpenRdsResourceFactory(pins(second), { now: () => now, readSecret: fail, openInspectorCloud: fail,
      inspector: fail, management: fail }, "web_child");
    const reads = [];
    await assert.rejects(factory({ approval: { executionId }, identity: { roleArn: second.webRoleArn },
      signal: new AbortController().signal, maxWriteBefore: now + 100_000,
      readDb: { prepare(sql) {
        assert.match(sql, /FROM public\.deployment_first_open_resource_bindings WHERE execution_id = \$1 AND environment_id = \$2/);
        return { bind(...params) {
          reads.push(params);
          return { async first() { return stored; } };
        } };
      } } }), error);
    assert.deepEqual(reads, [[executionId, second.environmentId]]);
    assert.equal(providerCalls, 0);
  }
});

test("the shared listener permits an existing tenant's exact 404 and business rule pair without allowing cross-domain hosts", () => {
  const { ingress } = second;
  const listenerArn = ingress.httpsListenerArn;
  const ruleBase = listenerArn.replace(":listener/", ":listener-rule/") + "/";
  const defaultAction = { Type: "fixed-response", FixedResponseConfig: { StatusCode: "404" } };
  const rule = (priority, host, action, conditions = []) => ({ RuleArn: ruleBase + String(priority).padStart(16, "0"),
    Priority: String(priority), Conditions: [{ Field: "host-header", Values: [host] }, ...conditions], Actions: [action] });
  const forwarded = ingress.webTargetGroupArn.replace("targetgroup/web/", "targetgroup/old-tenant/");
  const host = "existing." + second.tenantDomain;
  const Rules = [
    { IsDefault: true, RuleArn: ruleBase + "f".repeat(16), Priority: "default", Conditions: [], Actions: [defaultAction] },
    rule(10, second.platformHost, { Type: "forward", TargetGroupArn: ingress.webTargetGroupArn }),
    rule(210, host, defaultAction, [{ Field: "path-pattern", RegexValues: [FIRST_OPEN_SHARED_CONTROL_PATH_REGEX] }]),
    rule(211, host, { Type: "forward", TargetGroupArn: forwarded }),
  ];
  assert.doesNotThrow(() => assertFirstOpenSharedListenerRoster({ Rules }, ingress, listenerArn, [], second, "new." + second.tenantDomain));
  assert.throws(() => assertFirstOpenSharedListenerRoster({ Rules }, ingress, listenerArn, [], second, host), /ROSTER_UNVERIFIED/);
  const wrong = [...Rules.slice(0, 3), rule(211, "existing." + first.tenantDomain, { Type: "forward", TargetGroupArn: forwarded })];
  assert.throws(() => assertFirstOpenSharedListenerRoster({ Rules: wrong }, ingress, listenerArn, [], second), /ROSTER_UNVERIFIED/);
});

test("the generated instance ID uses only its own environment's shared bucket prefix and media role", async () => {
  const instanceId = "app_" + "b".repeat(24);
  const roleArn = sharedTenantMediaTaskRoleArn(instanceId, second);
  const role = await verifySharedTenantMediaRoleObservation(instanceId, {
    roleArn, roleId: "AROA" + "A".repeat(17), attachedPolicyArns: [],
    trustPolicy: sharedTenantMediaTaskTrustPolicy(second), inlinePolicyNames: [SHARED_TENANT_MEDIA_POLICY_NAME],
    inlinePolicy: sharedTenantMediaTaskPolicy(instanceId, second),
  }, second);
  const keyPrefix = sharedTenantObjectPrefix(instanceId);
  const inputs = { bucket: second.mediaBucket, keyPrefix, mediaAccess: role };
  assert.deepEqual(await bindSharedTenantMediaAccess(inputs, instanceId, second), { bucket: second.mediaBucket, keyPrefix, access: role });
  await assert.rejects(bindSharedTenantMediaAccess(inputs, instanceId, first), /MEDIA_BUCKET_SCOPE/);
  await assert.rejects(bindSharedTenantMediaAccess(inputs, "app_" + "a".repeat(24), second), /MEDIA_ROLE_EVIDENCE/);
  const [bucketPermission, objectPermission] = sharedTenantMediaTaskPolicy(instanceId, second).Statement;
  assert.equal(bucketPermission.Resource, "arn:aws:s3:::" + second.mediaBucket);
  assert.equal(objectPermission.Resource, `arn:aws:s3:::${second.mediaBucket}/${keyPrefix}*`);
});
