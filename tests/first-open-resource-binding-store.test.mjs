import assert from "node:assert/strict";
import test from "node:test";
import { createFirstOpenResourceBindingStore } from "../ops/platform-hosting-v1/first-open-resource-binding-store.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "../ops/platform-hosting-v1/first-open-https-scope.ts";
import { sha256Hex } from "../lib/deployments/execution/hash.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";
import { firstOpenTenantExecutionRoleName, firstOpenTenantExecutionStackName } from "../ops/platform-hosting-v1/first-open-tenant-media.ts";

const signal = new AbortController().signal;
const digest = "a".repeat(64);

function fixture(environment = firstOpenTestEnvironment("111122223333", "ca-central-1", "one", "data.example")) {
  const selection = { jobId: "job_" + "1".repeat(24), instanceId: "app_tenant", workspaceId: "wsp_tenant",
    releaseId: "release_" + "2".repeat(32), reviewSha256: digest, hostname: "tenant." + environment.tenantDomain };
  const approval = { ...selection, executionId: "exec_" + "3".repeat(32), writeBefore: 3_000_000_000_000 };
  const job = { id: selection.jobId, deploymentId: "dep_tenant", jobType: "apply", payload: {}, attempt: 1, maxAttempts: 1,
    leaseExpiresAt: approval.writeBefore, leaseToken: "lease_" + "6".repeat(32) };
  const binding = { version: "techlong/ecs-first-open-resources/v3", databaseCredentialMode: "process-lease/v1", selection,
    settings: { writeBefore: approval.writeBefore, dnsTarget: environment.ingress.dnsName },
    scope: { environmentId: environment.environmentId, deploymentId: job.deploymentId, artifactRef: environment.tenantImage },
    management: { fence: {}, target: {} }, inspector: { tenant: {}, sampling: {}, ingress: environment.ingress,
      route53Endpoint: FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT },
    ownershipTableArn: environment.ownershipTableArn, cell: { publicSubnetIds: ["subnet-12345678", "subnet-87654321"], cleanup: {} },
    applicationSecret: {}, controlPublicKey: {}, control: { credentials: {} },
  };
  const child = { taskArn: "test-task", taskDefinitionArn: "test-revision", tokenSha256: digest, pid: 80 };
  return { environment, approval, job, binding, child, signal };
}

function substitute(input, { rejectClaim = false, loseCommit = false, corruptReadback = false } = {}) {
  let stored = null;
  const calls = [];
  const repositorySql = { async query(sql, [requestText, document, sha]) {
    calls.push("write");
    assert.match(sql, /SELECT public\.persist_first_open_resource_binding/);
    const request = JSON.parse(requestText);
    assert.deepEqual(request, { environment: input.environment, child: input.child,
      executionId: input.approval.executionId, jobId: input.job.id, leaseToken: input.job.leaseToken });
    assert.equal(await sha256Hex(document), sha);
    if (rejectClaim || stored && stored.resourceBindingSha256 !== sha) return { rows: [{ persisted: false }] };
    stored ??= { resourceBinding: JSON.parse(document), resourceBindingSha256: sha };
    if (loseCommit) throw Error("ECS_FIRST_OPEN_CONTROL_SQL_COMMIT_UNCONFIRMED");
    return { rows: [{ persisted: true }] };
  } };
  const readDb = { prepare(sql) {
    if (sql.includes("AS claimed")) {
      assert.match(sql, /job\.lease_expires_at > floor\(extract\(epoch FROM clock_timestamp\(\)\)/);
      assert.match(sql, /job\.payload::jsonb#>'\{scope,environment\}' = request->'environment'/);
      return { bind(requestText) { return { async first() {
        calls.push("claim");
        const request = JSON.parse(requestText);
        assert.equal(request.approval.executionId, input.approval.executionId);
        assert.equal(request.leaseToken, input.job.leaseToken);
        assert.deepEqual(request.child, input.child);
        return { claimed: !rejectClaim };
      } }; } };
    }
    assert.match(sql, /WHERE execution_id = \$1 AND environment_id = \$2/);
    return { bind(executionId, environmentId) { return { async first() {
      calls.push("read");
      assert.equal(executionId, input.approval.executionId);
      assert.equal(environmentId, input.environment.environmentId);
      return corruptReadback ? null : structuredClone(stored);
    } }; } };
  } };
  return { ...createFirstOpenResourceBindingStore({ repositorySql, readDb }), calls };
}

test("both environments write the canonical immutable binding and verify it through the reader", async () => {
  for (const scope of [fixture().environment, firstOpenTestEnvironment("777788889999", "eu-west-2", "two", "other.example")]) {
    const input = fixture(scope);
    const store = substitute(input);
    assert.deepEqual(await store.persist(input), input.binding);
    assert.deepEqual(await store.persist(input), input.binding);
    const drift = { ...structuredClone({ ...input, signal: undefined }), signal };
    drift.binding.settings.baselineDigest = digest;
    await assert.rejects(store.persist(drift), /BINDING_WRITE_SCOPE/);
    assert.deepEqual(store.calls, ["write", "read", "write", "read", "write"]);
  }
});

test("a durable execution-role receipt binds one exact tenant, Secret version and physical IAM identity", async () => {
  const input = fixture();
  const { account, region } = input.environment;
  const instance = "app_" + "a".repeat(24);
  input.binding.selection.instanceId = input.approval.instanceId = instance;
  const applicationSecret = { arn: `arn:aws:secretsmanager:${region}:${account}:secret:tenant-fixture-abcdef`, versionId: "1".repeat(32) };
  input.binding.applicationSecret = applicationSecret;
  input.binding.tenantExecution = {
    applicationSecret, roleArn: `arn:aws:iam::${account}:role/${firstOpenTenantExecutionRoleName(input.environment, instance)}`,
    roleId: "AROA" + "Z".repeat(18), policyDocumentSha256: digest, effectiveScopeReadbackSha256: digest,
    stackId: `arn:aws:cloudformation:${region}:${account}:stack/${firstOpenTenantExecutionStackName(input.environment, instance)}/00000000-0000-4000-8000-000000000003`,
    boundaryProof: { arn: `arn:aws:iam::${account}:policy/tenant-execution`, versionId: "v1", policyDocumentSha256: digest },
  };
  const stored = substitute(input);
  assert.deepEqual(await stored.persist(input), input.binding);
  for (const receipt of [
    { roleArn: input.environment.tenantExecutionRoleArn },
    { roleArn: `arn:aws:iam::${account}:role/${firstOpenTenantExecutionRoleName(input.environment, "app_" + "b".repeat(24))}` },
    { roleId: "wrong" }, { stackId: input.environment.cellStackId },
    { applicationSecret: { ...applicationSecret, versionId: "2".repeat(32) } },
    { boundaryProof: { ...input.binding.tenantExecution.boundaryProof, arn: "arn:aws:iam::777788889999:policy/foreign" } },
  ]) {
    const candidate = { ...structuredClone({ ...input, signal: undefined }), signal };
    Object.assign(candidate.binding.tenantExecution, receipt);
    const rejected = substitute(candidate);
    await assert.rejects(rejected.persist(candidate), /RESOURCE_BINDING/);
    assert.deepEqual(rejected.calls, []);
  }
});

test("a foreign scope, missing claim, wrong receipt, or credential material cannot be written", async () => {
  const input = fixture();
  for (const change of [
    candidate => candidate.binding.scope.environmentId = "env_other",
    candidate => candidate.job.leaseToken = "expired",
    candidate => candidate.approval.reviewSha256 = "4".repeat(64),
    candidate => candidate.binding.management.extra = { database_url: "postgresql://example.invalid" },
    candidate => candidate.binding.management.extra = "-----BEGIN PRIVATE KEY-----",
  ]) {
    const candidate = { ...structuredClone({ ...input, signal: undefined }), signal };
    change(candidate);
    const store = substitute(input);
    await assert.rejects(store.persist(candidate), /RESOURCE_BINDING_SCOPE/);
    assert.deepEqual(store.calls, []);
  }
  const refused = substitute(input, { rejectClaim: true });
  await assert.rejects(refused.persist(input), /BINDING_WRITE_SCOPE/);
  assert.deepEqual(refused.calls, ["write"]);
});

test("a lost commit acknowledgement reads the exact binding without dispatching a second write", async () => {
  const input = fixture();
  const committed = substitute(input, { loseCommit: true });
  assert.deepEqual(await committed.persist(input), input.binding);
  assert.deepEqual(committed.calls, ["write", "read"]);
  const unknown = substitute(input, { loseCommit: true, corruptReadback: true });
  await assert.rejects(unknown.persist(input), /BINDING_WRITE_UNCONFIRMED/);
  assert.deepEqual(unknown.calls, ["write", "read"]);
});

test("an independent reader must observe the claimed job before resource preparation", async () => {
  const input = fixture();
  const current = substitute(input);
  await current.assertClaim(input);
  assert.deepEqual(current.calls, ["claim"]);
  const expired = substitute(input, { rejectClaim: true });
  await assert.rejects(expired.assertClaim(input), /BINDING_CLAIM_SCOPE/);
  assert.deepEqual(expired.calls, ["claim"]);
});
