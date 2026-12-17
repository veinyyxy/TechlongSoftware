import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createFirstOpenAdminStore } from '../lib/deployments/first-open-admin-store.ts';
import { createFirstOpenAdminHandlers } from '../lib/deployments/first-open-admin-http.ts';
import { readLifecycleFirstOpenApproval } from '../lib/deployments/first-open-approval-snapshot.ts';
import { createFirstOpenChildDispatchStore } from '../lib/deployments/execution/ecs-first-open-dispatch-store.ts';
import { createEcsFirstOpenControlPorts } from '../lib/deployments/execution/ecs-first-open-runtime.ts';
import { assertEcsFirstOpenRdsContext, createWebChildFirstOpenRdsAuthority } from '../lib/deployments/execution/gates.ts';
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
  let payment = null;
  const history = [];
  let recover;
  let writes = 0;
  const summary = () => ({ instanceId, workspaceId, eligible: !approval || Boolean(recover?.eligible), executionId: approval?.id ?? null, approvedAt: approval?.approvedAt ?? null,
    dispatchKind: approval ? 'web_child' : null, bindingVersion: approval?.bindingVersion, dispatchStartedAt: null,
    status: recover?.eligible || recover ? 'failed' : 'waiting', step: 'approval', events: [] });
  const perform = (sql, args) => {
    if (sql.includes('purchase.id AS "purchaseOrderId"')) {
      assert.equal(args[0], job.id);
      assert.match(sql, /subscriptionActiveAndCurrent/);
      return { ...target, subscriptionActiveAndCurrent: clock.ms < target.subscriptionEnd };
    }
    if (sql.startsWith('SELECT document')) return releases;
    if (sql.includes('FROM public.read_current_tenant_payment_authorization')) {
      assert.deepEqual(args, [environment.environmentId, workspaceId, null]);
      return payment;
    }
    if (sql.includes('public.reopen_first_open_payment_approval')) {
      assert.deepEqual(args, [approval.id, instanceId, 'admin_fixture', canonicalJson(environment)]);
      if (!recover?.eligible || !payment || clock.ms >= target.subscriptionEnd) return { reopened: false };
      history.push(approval);
      job.maxAttempts++;
      job.status = 'pending';
      approval = null;
      recover = null;
      return { reopened: true };
    }
    assert.ok(sql.includes('LEFT JOIN first_open_executions opened'));
    return summary();
  };
  const db = { prepare: sql => prepared(perform, sql), async batch([insert, select]) {
    const { sql, args } = insert;
    assert.match(sql, /FOR SHARE OF j,d,a,s,w,e/);
    assert.match(sql, /clock_timestamp\(\).*AS approved_at/);
    assert.match(sql, /ON CONFLICT \(instance_id\) WHERE superseded_at IS NULL DO NOTHING/);
    assert.match(sql, /INSERT INTO first_open_execution_events/);
    assert.match(sql, /current_environment.admission_state = 'open'/);
    assert.equal(args[7], canonicalJson(approvedScope));
    assert.equal(args[8], await sha256Hex(approvedScope));
    assert.equal(args[9], await sha256Hex(environment));
    assert.equal(args[10], canonicalJson(environment));
    assert.deepEqual(args.slice(11), [payment?.arn ?? null, payment?.versionId ?? null, seed.mode ?? 'test']);
    if (seed.mode === 'tenant-authorized' && !payment) return [{ results: [] }, { results: [summary()] }];
    assert.doesNotMatch(args[7], /password|secret|token/i);
    if (seed.rejectCommit) throw Error('transaction interrupted');
    if (!approval && !seed.changedScope) {
      approval = { id: args[3], approvedAt: clock.ms, bindingVersion: 'lifecycle/v1', payment };
      writes++;
    }
    const row = await select.first();
    return [{ results: [] }, { results: [row] }];
  } };
  const notices = [];
  const options = { lifecycle: true, dispatchKind: 'web_child', databaseProfile: 'full_password', environment, tenantPaymentMode: seed.mode ?? 'test',
    afterCommit: async id => { assert.equal(id, approval.id); notices.push(id); } };
  const store = createFirstOpenAdminStore(db, options);
  const approve = () => store.approve(instanceId, 'admin_fixture', options);
  const { GET, POST } = createFirstOpenAdminHandlers({ store: () => store, approvalOptions: () => options,
    authorize: async () => ({ account: { user: { id: 'admin_fixture', status: 'active', isPlatformAdmin: true } }, response: null }) });
  const call = (method, handler) => handler(new Request('https://console.example.net/api/first-open',
    { method, headers: { origin: 'https://console.example.net' } }), { params: Promise.resolve({ instanceId }) });
  return { approve, approvedScope, notices, writes: () => writes, clock, deployment, job, history,
    view: () => call('GET', GET), post: () => call('POST', POST),
    authorize(pin) { payment = pin; },
    finish({ exited, leaseExpired, resources }) {
      job.attempts++;
      job.status = 'running';
      recover = { eligible: exited && leaseExpired && !resources };
    },
  };
}

test('R06–R07 paid order waits for consent and the same job is then approved without another payment', async () => {
  const model = await fixture({ waitMs: 100, mode: 'tenant-authorized' });
  const before = await model.view();
  assert.equal((await before.json()).data.waitingForTenantPayment, true);
  const rejected = await model.post();
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).error.code, 'TENANT_PAYMENT_CONFIGURATION_REQUIRED');
  assert.deepEqual([model.writes(), model.notices.length, model.job.attempts], [0, 0, 0]);
  model.authorize({ arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:techlong/${environment.environmentKey}/tenant-payment/${workspaceId}-abc123`,
    versionId: 'a'.repeat(32) });
  const configured = await model.view();
  assert.equal((await configured.json()).data.eligible, true);
  assert.equal((await model.post()).status, 200);
  assert.deepEqual([model.writes(), model.notices.length, model.job.attempts], [1, 1, 0]);
});

test('R08 only a confirmed resource-free terminal execution can be reapproved with the original payment and monotonic attempts', async t => {
  const arn = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:techlong/${environment.environmentKey}/tenant-payment/${workspaceId}-abc123`;
  for (const [label, terminal] of [
    ['expired and no resources', { exited: true, leaseExpired: true, resources: false }],
    ['unknown exit', { exited: false, leaseExpired: true, resources: false }],
    ['active lease', { exited: true, leaseExpired: false, resources: false }],
    ['partial resources', { exited: true, leaseExpired: true, resources: true }],
    ['expired subscription', { exited: true, leaseExpired: true, resources: false, subscriptionExpired: true }],
  ]) await t.test(label, async () => {
    const model = await fixture({ waitMs: 100, mode: 'tenant-authorized' });
    const first = { arn, versionId: 'a'.repeat(32) };
    model.authorize(first);
    const original = await model.approve();
    model.finish(terminal);
    model.clock.ms += (terminal.subscriptionExpired ? 49 : 1) * 3_600_000;
    model.authorize({ arn, versionId: 'b'.repeat(32) });
    const current = await model.approve();
    if (label === 'expired and no resources') {
      assert.notEqual(current.id, original.id);
      assert.deepEqual(model.history.map(x => ({ id: x.id, approvedAt: x.approvedAt, payment: x.payment })),
        [{ id: original.id, approvedAt: original.approvedAt, payment: first }]);
      assert.deepEqual([model.writes(), model.notices.length, model.job.attempts, model.job.maxAttempts], [2, 2, 1, 2]);
    } else {
      assert.equal(current.id, original.id);
      assert.deepEqual([model.writes(), model.notices.length, model.history.length, model.job.attempts, model.job.maxAttempts], [1, 1, 0, 1, 1]);
    }
  });
});

test('the additive reapproval gate locks old history and updates allowed attempts without resetting used attempts', async () => {
  const sql = await readFile(new URL('../db/postgres-migrations/0022_first_open_payment_reapproval.sql', import.meta.url), 'utf8');
  assert.match(sql, /BEFORE UPDATE OF tenant_payment_arn, tenant_payment_version_id, superseded_at/);
  assert.match(sql, /current_instance ON public\.first_open_executions \(instance_id\) WHERE superseded_at IS NULL/);
  assert.match(sql, /j\.lease_expires_at <= floor\(extract\(epoch FROM statement_timestamp\(\)\)/);
  assert.match(sql, /dispatch_child_exit_at IS NOT NULL AND x\.dispatch_child_exit_code > 0/);
  assert.match(sql, /sequence = 5\s+AND ev\.step = 'database_initialization' AND ev\.status = 'failed' AND ev\.error_code = 'TENANT_PAYMENT_PREWRITE_REQUIRED'/);
  assert.match(sql, /NOT EXISTS \(SELECT FROM public\.deployment_tenant_external_operations o/);
  assert.match(sql, /FOR UPDATE OF x,a,j FOR SHARE OF d,p,paid,e,actor,w,s,r/);
  assert.match(sql, /x\.environment_binding_sha256 = encode\(sha256\(convert_to\(p_environment, 'UTF8'\)/);
  assert.match(sql, /s\.current_period_end > floor\(extract\(epoch FROM statement_timestamp\(\)\)/);
  assert.match(sql, /r\.status = 'ecr_verified'/);
  assert.match(sql, /SET status = 'pending', max_attempts = max_attempts \+ 1,/);
  assert.doesNotMatch(sql, /SET[\s\S]{0,80}(?:^|[\s,])attempts\s*=\s*0\b/);
  assert.doesNotMatch(sql, /DELETE FROM public\.first_open_execution(?:s|_events)/);
});

test('claimed successors retain the modern RDS authority only for their exact cumulative lease', async () => {
  const { job } = await fixture({ waitMs: 100 });
  const approved = { executionId, jobId: job.id, instanceId, workspaceId, writeBefore: paidAt + 3_600_000,
    taskArn: environment.webClusterArn.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32),
    taskDefinitionArn: `arn:aws:ecs:${environment.region}:${environment.account}:task-definition/${environment.webTaskFamily}:4`,
    roleArn: environment.webRoleArn };
  const binding = { environmentId: environment.environmentId, status: 'active', workerRoleArn: environment.provisionerRoleArn,
    cloudFormationRoleArn: environment.cloudFormationRoleArn };
  const context = { environment: { id: environment.environmentId, key: environment.environmentKey, expectedAccountId: environment.account,
    region: environment.region, cellKey: environment.cellKey, baseDomain: environment.tenantDomain, status: 'active', applyEnabled: false,
    policy: { firstOpenEnvironment: environment } }, binding,
    job: { id: job.id, jobType: 'apply', attempt: 2, maxAttempts: 2, leaseToken: 'synthetic-lease',
      deploymentId: job.deploymentId, leaseExpiresAt: approved.writeBefore },
    deployment: { id: job.deploymentId, environmentId: environment.environmentId, appInstanceId: instanceId },
    appInstance: { id: instanceId, workspaceId }, workspace: { id: workspaceId } };
  const authority = createWebChildFirstOpenRdsAuthority(approved, environment, true);
  assert.equal(assertEcsFirstOpenRdsContext(authority, context), binding);
  for (const badJob of [{ attempt: 1 }, { maxAttempts: 3 }, { attempt: 21, maxAttempts: 21 }, { leaseExpiresAt: approved.writeBefore + 1 }]) {
    assert.throws(() => assertEcsFirstOpenRdsContext(authority, { ...context, job: { ...context.job, ...badJob } }), /CONTEXT_SCOPE/);
  }
  assert.throws(() => assertEcsFirstOpenRdsContext(createWebChildFirstOpenRdsAuthority(approved, environment), context), /CONTEXT_SCOPE/);
});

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
