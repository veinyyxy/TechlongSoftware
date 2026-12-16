import assert from 'node:assert/strict';
import test from 'node:test';
import { createFirstOpenAdminStore } from '../lib/deployments/first-open-admin-store.ts';
import { readLifecycleFirstOpenApproval } from '../lib/deployments/first-open-approval-snapshot.ts';
import { createFirstOpenChildDispatchStore } from '../lib/deployments/execution/ecs-first-open-dispatch-store.ts';
import { createEcsFirstOpenControlPorts } from '../lib/deployments/execution/ecs-first-open-runtime.ts';
import { buildFirstOnboardingJob, CLAIM_FIRST_ONBOARDING } from '../lib/deployments/first-onboarding.ts';
import { canonicalJson, sha256Hex } from '../lib/deployments/execution/hash.ts';
import { firstOpenTestEnvironment } from './fixtures/first-open-environment.mjs';

const paidAt = Date.parse('2026-12-15T22:00:00-06:00');
const executionId = 'exec_' + 'a'.repeat(32);
const environment = firstOpenTestEnvironment('777788889999', 'eu-west-1', 'lifecycle', 'example.net');
const instanceId = 'app_' + '1'.repeat(24);
const workspaceId = 'wsp_' + '2'.repeat(24);
const releaseId = 'release_' + '3'.repeat(32);
const prepared = (perform, sql, args = []) => ({ bind: (...params) => prepared(perform, sql, params),
  first: () => perform(sql, args), sql, args });

async function fixture(seed) {
  const configuration = { synthetic: true }, desiredPlan = { mode: 'aws_production' };
  const scope = { appInstanceId: instanceId, workspaceId, subscriptionId: 'sub_fixture', environmentId: environment.environmentId,
    planId: 'plan_fixture', templateVersionId: 'tplver_fixture', tenantKey: 'tenant_fixture', planHash: await sha256Hex(desiredPlan),
    configurationHash: await sha256Hex(configuration), releaseId, artifactRef: environment.tenantImage, accountId: environment.account, environment };
  const held = await buildFirstOnboardingJob(scope);
  const deployment = { id: held.deploymentId, status: 'planned', planHash: scope.planHash,
    configurationHash: scope.configurationHash, artifactRef: scope.artifactRef };
  const job = { id: held.jobId, deploymentId: deployment.id, status: 'pending', jobType: 'apply', payload: held.payload,
    dedupeKey: held.dedupeKey, attempts: 0, maxAttempts: 1, availableAt: held.availableAt, leaseOwner: null, leaseToken: null,
    leaseExpiresAt: null, completedAt: null };
  const releases = { document: { id: releaseId, productId: 'prd_restaurant_order_system', component: 'tenant_api', status: 'ecr_verified',
    image: { repository: environment.tenantRepository, manifestDigest: environment.tenantImage.split('@')[1], runtimePlatform: 'linux/amd64',
      platformDigest: 'sha256:' + 'd'.repeat(64), verificationSha256: 'c'.repeat(64) },
    compatibility: { databaseProfiles: ['full_password'], requiresMigration: false, startupWrites: false } } };
  const target = { ...scope, configuration, desiredPlan, slug: 'example-tenant', subscriptionEnd: paidAt + 48 * 3_600_000,
    purchaseOrderId: 'ord_fixture', instancePendingFirstOpen: true, subscriptionActiveAndCurrent: true,
    scopeStillEligible: true, noOtherDeploymentOrTenantGeneration: true, deployment, job };
  const approvedScope = { jobId: job.id, workspaceId, deploymentId: deployment.id, appInstanceId: instanceId, environmentId: environment.environmentId,
    planHash: deployment.planHash, configurationHash: deployment.configurationHash, artifactRef: deployment.artifactRef };
  const clock = { ms: paidAt + seed.waitMs };
  let approval = seed.approval ?? null;
  let writes = 0;
  const summary = () => ({ instanceId, eligible: !approval, executionId: approval?.id ?? null, approvedAt: approval?.approvedAt ?? null,
    dispatchKind: approval ? 'web_child' : null, bindingVersion: approval?.bindingVersion, dispatchStartedAt: null,
    status: 'waiting', step: 'approval' });
  const perform = (sql, args) => {
    if (sql.includes('purchase.id AS "purchaseOrderId"')) {
      assert.equal(args[0], job.id);
      assert.match(sql, /subscriptionActiveAndCurrent/);
      return { ...target, subscriptionActiveAndCurrent: clock.ms < target.subscriptionEnd };
    }
    if (sql.startsWith('SELECT document')) return releases;
    assert.ok(sql.includes('opened.binding_version AS "bindingVersion"'));
    return summary();
  };
  const db = { prepare: sql => prepared(perform, sql), async batch([insert, select]) {
    const { sql, args } = insert;
    assert.match(sql, /FOR SHARE OF j,d,a,s,w,e/);
    assert.match(sql, /clock_timestamp\(\).*AS approved_at/);
    assert.match(sql, /ON CONFLICT \(instance_id\) DO NOTHING/);
    assert.match(sql, /INSERT INTO first_open_execution_events/);
    assert.match(sql, /current_environment.admission_state = 'open'/);
    assert.equal(args[7], canonicalJson(approvedScope));
    assert.equal(args[8], await sha256Hex(approvedScope));
    assert.equal(args[9], await sha256Hex(environment));
    assert.equal(args[10], canonicalJson(environment));
    assert.doesNotMatch(args[7], /password|secret|token/i);
    if (seed.rejectCommit) throw Error('transaction interrupted');
    if (!approval && !seed.changedScope) {
      approval = { id: args[3], approvedAt: clock.ms, bindingVersion: 'lifecycle/v1' };
      writes++;
    }
    const row = await select.first();
    return [{ results: [] }, { results: [row] }];
  } };
  const notices = [];
  const options = { lifecycle: true, dispatchKind: 'web_child', databaseProfile: 'full_password', environment,
    afterCommit: async id => { assert.equal(id, approval.id); notices.push(id); } };
  const approve = () => createFirstOpenAdminStore(db).approve(instanceId, 'admin_fixture', options);
  return { approve, approvedScope, notices, writes: () => writes, clock, deployment };
}

test('held purchase wait time is separate from the transaction approval time', async t => {
  for (const wait of [3_299_000, 3_300_000, 3_600_000, 39_600_000]) {
    await t.test(`${wait / 1_000} seconds`, async () => {
      const model = await fixture({ waitMs: wait });
      const approved = await model.approve();
      assert.equal(approved.approvedAt, paidAt + wait);
      assert.equal(model.writes(), 1);
      assert.deepEqual(model.notices, [approved.id]);
    });
  }
});

test('approval snapshots remain single and a failed or historic approval cannot dispatch', async () => {
  const model = await fixture({ waitMs: 39_600_000 });
  const [a, b] = await Promise.all([model.approve(), model.approve()]);
  assert.equal(a.id, b.id);
  assert.equal(model.writes(), 1);
  const expired = await fixture({ waitMs: 48 * 3_600_000 });
  assert.equal(await expired.approve(), null);
  assert.equal(expired.writes(), 0);
  const changed = await fixture({ waitMs: 2, changedScope: true });
  assert.equal(await changed.approve(), null);
  assert.equal(changed.writes(), 0);
  const missed = await fixture({ waitMs: 2, rejectCommit: true });
  await assert.rejects(missed.approve(), /transaction interrupted/);
  assert.deepEqual(missed.notices, []);
  const legacy = await fixture({ waitMs: 2, approval: { id: executionId, approvedAt: paidAt, bindingVersion: null } });
  assert.equal((await legacy.approve()).id, executionId);
  assert.deepEqual(legacy.notices, []);
});

test('independent snapshot reads reject environment, digest and order drift', async () => {
  const { approvedScope } = await fixture({ waitMs: 100 });
  const { jobId, deploymentId, environmentId, planHash, configurationHash, artifactRef } = approvedScope;
  const snapshot = { executionId, jobId, workspaceId, instanceId, deploymentId, environmentId, planHash, configurationHash, artifactRef,
    releaseId, reviewSha256: '9'.repeat(64), hostname: 'app.' + environment.tenantDomain, approvedAt: String(paidAt + 100),
    approvedScope, approvedScopeSha256: await sha256Hex(approvedScope), environmentBindingSha256: await sha256Hex(environment) };
  let current = snapshot;
  const db = { prepare: sql => prepared((_, args) => {
    assert.match(sql, /opened.binding_version = 'lifecycle\/v1'/);
    assert.deepEqual(args, [executionId, environmentId, canonicalJson(environment)]);
    return current;
  }, sql) };
  const record = await readLifecycleFirstOpenApproval(db, executionId, environment);
  assert.equal(record.approvedAt, paidAt + 100);
  assert.deepEqual(record.scope, approvedScope);
  for (const patch of [{ approvedScopeSha256: '0'.repeat(64) }, { approvedScope: { ...approvedScope, planHash: '1'.repeat(64) } },
    { workspaceId: 'wsp_other' }, { environmentBindingSha256: '2'.repeat(64) }, { approvedAt: '-1' }]) {
    current = { ...snapshot, ...patch };
    assert.equal(await readLifecycleFirstOpenApproval(db, executionId, environment), null);
  }
});

test('two bound Web callers reserve the same exact snapshot once', async () => {
  const { approvedScope } = await fixture({ waitMs: 39_600_000 });
  const host = { taskArn: environment.webClusterArn.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32),
    taskDefinitionArn: `arn:aws:ecs:${environment.region}:${environment.account}:task-definition/${environment.webTaskFamily}:3` };
  const selection = { jobId: approvedScope.jobId, instanceId, workspaceId, releaseId, reviewSha256: 'a'.repeat(64),
    hostname: 'app.' + environment.tenantDomain };
  let reservations = 0;
  const db = { prepare: sql => prepared((_, args) => {
    assert.match(sql, /execution.binding_version = 'lifecycle\/v1'/);
    assert.match(sql, /execution.approved_scope = jsonb_build_object/);
    assert.match(sql, /subscription.status = 'active'/);
    assert.match(sql, /execution.dispatch_started_at IS NULL/);
    assert.deepEqual(args.slice(2), [...Object.values(selection), host.taskArn, host.taskDefinitionArn, canonicalJson(environment)]);
    if (reservations) return null;
    reservations++;
    return { execution_id: executionId };
  }, sql) };
  const web = () => createFirstOpenChildDispatchStore(db, environment, { lifecycle: true });
  assert.equal(await web().begin(executionId, host), false);
  assert.deepEqual(await Promise.all([web().begin(executionId, host, selection), web().begin(executionId, host, selection)]), [true, false]);
  assert.equal(reservations, 1);
});

test('lifecycle claim locks the exact approval and paid record in the claim transaction', async () => {
  const { approvedScope } = await fixture({ waitMs: 39_600_000 });
  const taskArn = environment.webClusterArn.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32);
  const taskDefinitionArn = `arn:aws:ecs:${environment.region}:${environment.account}:task-definition/${environment.webTaskFamily}:3`;
  const leaseToken = 'synthetic-jwt-free-lease';
  const approvedAt = paidAt + 39_600_000;
  const writeBefore = approvedAt + 3_600_000;
  const approval = { executionId, approvedBy: 'admin_fixture', approvedAt, releaseId, reviewSha256: 'a'.repeat(64) };
  const bindings = [approvedScope.jobId, executionId, leaseToken, writeBefore, approvedScope.deploymentId, '{}', '{}', '{}', '{}',
    instanceId, workspaceId, 'sub_fixture', 'tenant_fixture', environment.environmentId, environment.account, 'plan_fixture', 'tplver_fixture', 'app'];
  const environmentHash = await sha256Hex(environment);
  const db = { prepare: sql => prepared((_, args) => {
    assert.match(sql, /opened.binding_version = 'lifecycle\/v1'/);
    assert.match(sql, /opened.environment_binding_sha256 = \$27/);
    assert.match(sql, /opened.approved_scope = jsonb_build_object/);
    assert.match(sql, /FOR SHARE OF opened, actor, ordered, purchase, payment/);
    assert.match(sql, /payment.provider_payment_id = purchase.provider_payment_id/);
    assert.match(sql, /e.admission_state = 'open' AND EXISTS \(SELECT 1 FROM approval\)/);
    assert.equal(args[26], environmentHash);
    return { jobId: approvedScope.jobId };
  }, sql) };
  const ports = createEcsFirstOpenControlPorts({ db, readDb: { ...db }, taskArn, taskDefinitionArn, writeBefore,
    baselineDigest: 'c'.repeat(64), databaseSchemaVersion: 'test', dnsTarget: 'test.elb.amazonaws.com',
    webChild: { pid: 10, tokenSha256: 'd'.repeat(64) }, approvalLifecycle: true, environment });
  assert.deepEqual(await ports.claimApproved(approval, CLAIM_FIRST_ONBOARDING, bindings), { jobId: approvedScope.jobId, executionId });
});
