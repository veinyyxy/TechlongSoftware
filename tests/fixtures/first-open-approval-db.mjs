import assert from 'node:assert/strict';
import { canonicalJson, sha256Hex } from '../../lib/deployments/execution/hash.ts';
import { stableId } from '../../lib/domain/ids.ts';
import { buildFirstOnboardingJob } from '../../lib/deployments/first-onboarding.ts';
import { LIFECYCLE_FIRST_OPEN_VERSION } from '../../lib/deployments/first-open-approval-snapshot.ts';
import { cycleFixture } from '../instance-release-cycle-fixture.ts';

export const PORTABLE_FIXTURE_NOW = process.env.FIRST_OPEN_TEST_CLOCK_MS
  ? Number(process.env.FIRST_OPEN_TEST_CLOCK_MS) : Date.UTC(2026, 7, 9);
assert.ok(Number.isSafeInteger(PORTABLE_FIXTURE_NOW) && PORTABLE_FIXTURE_NOW > 0);
const actorId = 'admin_fixture';

export function createPortableApprovalDatabase(ask) {
  return {
    prepare(sql) {
      return { bind(...args) {
        return { sql, args, first: () => ask('approvalDb', 'first', [{ sql, args }]) };
      } };
    },
    batch(statements) {
      return ask('approvalDb', 'batch', statements.map(({ sql, args }) => ({ sql, args })));
    },
  };
}

async function paidRows(paid, environment, registered) {
  const { instanceId, workspaceId, orderId, configuration, templateVersionId, releaseId, plan, waitedMs = 0 } = paid;
  assert.ok(configuration && templateVersionId && releaseId);
  const subscriptionId = await stableId('sub', orderId);
  assert.equal(instanceId, await stableId('app', orderId));
  assert.equal(plan.region, environment.region);
  assert.equal(plan.cellKey, environment.cellKey);
  const tenantKey = 'pending_' + instanceId;
  const planHash = await sha256Hex(plan);
  const configurationHash = await sha256Hex(configuration);
  const input = { appInstanceId: instanceId, workspaceId, subscriptionId, templateVersionId,
    environmentId: environment.environmentId, planId: paid.planId ?? 'plan_basic', tenantKey, planHash, configurationHash,
    releaseId, artifactRef: environment.tenantImage, accountId: environment.account, environment };
  const held = await buildFirstOnboardingJob(input);
  assert.ok(held);
  let release;
  if (registered) {
    assert.equal(registered.id, releaseId);
    assert.equal(registered.status, 'ecr_verified');
    assert.equal(registered.productId, held.payload.scope.productId);
    assert.equal(`${registered.image.repository}@${registered.image.manifestDigest}`, environment.tenantImage);
    release = structuredClone(registered);
  } else {
    release = structuredClone((await cycleFixture()).planningInput.release);
    release.id = releaseId;
    release.productId = held.payload.scope.productId;
    release.image.repository = environment.tenantRepository;
    release.image.manifestDigest = environment.tenantImage.split('@')[1];
    release.compatibility.databaseProfiles = ['full_password'];
  }
  const subscriptionStart = PORTABLE_FIXTURE_NOW - Math.max(1, waitedMs);
  const subscriptionEnd = subscriptionStart + 30 * 24 * 3_600_000;
  const review = { ...input, slug: 'pending-' + instanceId.replace('_', '-'),
    configuration, desiredPlan: plan, purchaseOrderId: orderId, subscriptionEnd,
    instancePendingFirstOpen: true, subscriptionActiveAndCurrent: subscriptionStart < PORTABLE_FIXTURE_NOW &&
      subscriptionEnd > PORTABLE_FIXTURE_NOW,
    scopeStillEligible: true, noOtherDeploymentOrTenantGeneration: true,
    deployment: { id: held.deploymentId, status: 'planned', planHash, configurationHash, artifactRef: environment.tenantImage },
    job: { id: held.jobId, deploymentId: held.deploymentId, dedupeKey: held.dedupeKey, payload: held.payload, jobType: 'apply',
      status: 'pending', attempts: 0, maxAttempts: 1, availableAt: held.availableAt, leaseOwner: null,
      leaseToken: null, leaseExpiresAt: null, completedAt: null } };
  return { review, release };
}

export async function persistPortablePayment(paid, environment, registered) {
  return paidRows(paid, environment, registered);
}

function summary(instanceId, seed, record) {
  if (!seed?.persisted) return null;
  const view = {
    instanceId, workspaceId: seed.persisted.review.workspaceId,
    eligible: (!record || retryable(seed, record)) && seed.persisted.review.subscriptionActiveAndCurrent,
    executionId: record?.id ?? null, approvedAt: record?.approvedAt ?? null,
    dispatchKind: record ? 'web_child' : null, dispatchStartedAt: record?.dispatchStartedAt ?? null,
    bindingVersion: record ? LIFECYCLE_FIRST_OPEN_VERSION : null, status: record?.status ?? 'waiting',
    step: record?.step ?? 'approval', events: record?.events ?? [],
  };
  return { ...view, dispatchToken: record?.startedBy ? record.id : null, dispatchOutcome: record?.launch?.status ?? null,
    dispatchTaskArn: null, dispatchHostTaskArn: record?.host?.taskArn ?? null, dispatchChildPid: record?.launch?.pid ?? null,
    dispatchChildExitAt: record?.exit ? record.approvedAt : null,
    dispatchChildExitCode: record?.exit?.code ?? null, dispatchChildExitSignal: record?.exit?.signal ?? null };
}

function retryable(seed, record) {
  if (record.supersededAt || record.portableReceipt || record.isolationFailure || record.paymentDenial?.runtimeSecretWrites ||
      record.paymentDenial?.stackWrites) return false;
  return !record.startedBy && Boolean(record.approvalExpired) || record.launch?.status === 'failed' ||
    (record.exit?.code > 0 && Boolean(record.leaseExpired) &&
      record.events.at(-1)?.errorCode === 'TENANT_PAYMENT_PREWRITE_REQUIRED' &&
      seed.persisted.review.job.maxAttempts < 20);
}

function read({ sql, args }, { instances, executions, environment, payments, release }) {
  if (sql.includes('opened.approved_scope AS "approvedScope"')) {
    const [executionId, environmentId, environmentJson] = args;
    assert.equal(environmentId, environment.environmentId);
    assert.equal(environmentJson, canonicalJson(environment));
    const record = executions.get(executionId);
    return record && !record.supersededAt ? record.snapshot : null;
  }
  if (sql.includes('FROM public.read_current_tenant_payment_authorization($1, $2,')) {
    const [environmentId, workspaceId, approvedAt] = args;
    return payments?.current(environmentId, workspaceId, approvedAt ?? PORTABLE_FIXTURE_NOW) ?? null;
  }
  if (sql.includes('FROM deployment_release.releases WHERE id = $1')) {
    const [releaseId] = args;
    if (release) return releaseId === release.id ? { document: release } : null;
    const seed = [...instances.values()].find(seed => seed.persisted?.release.id === releaseId &&
      seed.persisted.review.environmentId === environment.environmentId);
    return seed ? { document: seed.persisted.release } : null;
  }
  if (sql.startsWith('SELECT reviewed.*')) {
    const [jobId, instanceId, actor] = args;
    assert.equal(actor, actorId);
    const review = instances.get(instanceId)?.persisted?.review;
    return review?.job.id === jobId && review.environmentId === environment.environmentId &&
      review.subscriptionActiveAndCurrent ? review : null;
  }
  assert.match(sql, /^SELECT [\s\S]*FROM app_instances instance[\s\S]*WHERE instance\.id = \$2/);
  const [actor, instanceId, executionId] = args;
  assert.equal(actor, actorId);
  const seed = instances.get(instanceId);
  if (seed?.persisted?.review.environmentId !== environment.environmentId) return null;
  const record = executionId ? executions.get(executionId) : seed.record;
  if (executionId && record?.instance !== instanceId) return null;
  return summary(instanceId, seed, record);
}

async function dispatchStatement({ sql, args }, { executions, environment, dispatch }) {
  const [executionId] = args;
  const row = executions.get(executionId);
  if (row?.supersededAt || row?.snapshot?.environmentId !== environment.environmentId) return null;
  if (sql.includes('SET dispatch_token = execution.id')) {
    assert.match(sql, /execution\.binding_version = 'lifecycle\/v1'/);
    const [, , jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname, taskArn, taskDefinitionArn, environmentJson] = args;
    const snapshot = row.snapshot;
    assert.deepEqual([jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname],
      [snapshot.jobId, snapshot.instanceId, snapshot.workspaceId, snapshot.releaseId, snapshot.reviewSha256, snapshot.hostname]);
    assert.match(sql.match(/\$11[^\s)]*/)?.[0] ?? '', /^\$11::text$/);
    assert.match(sql, /convert_to\(\$11::text, 'UTF8'\)/);
    if (environmentJson !== canonicalJson(environment) ||
        await sha256Hex(environmentJson) !== snapshot.environmentBindingSha256) return null;
    return await dispatch('begin', executionId, { taskArn, taskDefinitionArn }) ? { execution_id: executionId } : null;
  }
  const [, taskArn, taskDefinitionArn] = args;
  const host = { taskArn, taskDefinitionArn };
  if (sql.includes('SET dispatch_outcome = $4, dispatch_child_pid = $5')) {
    const [, , , status, pid, tokenSha256] = args;
    const result = status === 'acknowledged' ? { status, pid, tokenSha256 } : { status };
    return await dispatch('finish', executionId, host, result) ? { execution_id: executionId } : null;
  }
  assert.match(sql, /SET dispatch_child_exit_at = observed.at/);
  const [, , , pid, tokenSha256, code, signal] = args;
  return await dispatch('recordExit', executionId, host, { pid, tokenSha256, code, signal }) ? { execution_id: executionId } : null;
}

async function insert({ sql, args }, { instances, executions, environment, payments }) {
  assert.match(sql, /INSERT INTO first_open_executions/);
  assert.match(sql, /ON CONFLICT \(instance_id\) WHERE superseded_at IS NULL DO NOTHING/);
  assert.match(sql, /WHERE current_environment\.id = target\."environmentId" AND current_environment\.admission_state = 'open'/);
  const [jobId, instanceId, actor, executionId, reviewSha256, heldJson, releaseJson, scopeJson,
    approvedScopeSha256, environmentBindingSha256, environmentJson, paymentArn, paymentVersionId, mode] = args;
  assert.equal(actor, actorId);
  assert.match(executionId, /^exec_[a-f0-9]{32}$/);
  assert.match(reviewSha256, /^[a-f0-9]{64}$/);
  const seed = instances.get(instanceId);
  const review = seed?.persisted?.review;
  if (!review || review.environmentId !== environment.environmentId || !review.subscriptionActiveAndCurrent) return;
  const { configuration, desiredPlan, deployment, job, purchaseOrderId, workspaceId, slug } = review;
  assert.equal(heldJson, canonicalJson({ configuration, desiredPlan, deployment, job, purchaseOrderId }));
  assert.equal(releaseJson, canonicalJson(seed.persisted.release));
  assert.match(sql.match(/\$11[^\s)]*/)?.[0] ?? '', /^\$11::text$/);
  assert.match(sql, /convert_to\(\$11::text, 'UTF8'\)/);
  if (canonicalJson(JSON.parse(environmentJson)) !== canonicalJson(environment) ||
      environmentBindingSha256 !== await sha256Hex(environmentJson)) return;
  if (mode === 'tenant-authorized') {
    const current = payments?.current(environment.environmentId, workspaceId, PORTABLE_FIXTURE_NOW - 1);
    if (!current || current.arn !== paymentArn || current.versionId !== paymentVersionId) return;
  } else if (mode !== 'test' || paymentArn !== null || paymentVersionId !== null) return;
  const { planHash, configurationHash, artifactRef } = deployment;
  const approvedScope = { jobId, workspaceId, deploymentId: deployment.id, appInstanceId: instanceId,
    environmentId: environment.environmentId, planHash, configurationHash, artifactRef };
  assert.equal(jobId, job.id);
  assert.equal(scopeJson, canonicalJson(approvedScope));
  assert.equal(approvedScopeSha256, await sha256Hex(scopeJson));
  if (seed.record) return;
  const approvedAt = PORTABLE_FIXTURE_NOW - 1;
  const snapshot = { ...approvedScope, executionId, instanceId, releaseId: seed.persisted.release.id, reviewSha256,
    hostname: slug + '.' + environment.tenantDomain, approvedAt, approvedScope, approvedScopeSha256, environmentBindingSha256,
    paymentArn, paymentVersionId };
  const record = { id: executionId, instance: instanceId, approvedAt, approvedBy: actor, status: 'waiting', step: 'approval',
    mode: seed.mode, paid: seed.paid, startedBy: null, spawnCalls: 0, claims: 0, steps: [], environmentId: environment.environmentId,
    snapshot: Object.freeze({ ...snapshot, approvedScope: Object.freeze(approvedScope) }),
    events: [{ step: 'approval', status: 'completed', at: approvedAt, errorCode: null }] };
  seed.record = record;
  executions.set(executionId, record);
}

export async function operatePortableApprovalDatabase(state, method, statements) {
  assert.ok(state.environment);
  if (method === 'first') {
    assert.equal(statements.length, 1);
    if (statements[0].sql.includes('public.reopen_first_open_payment_approval')) {
      const [executionId, instanceId, actor, environmentJson] = statements[0].args;
      assert.equal(actor, actorId);
      const seed = state.instances.get(instanceId);
      const record = seed?.record;
      if (environmentJson !== canonicalJson(state.environment) || record?.id !== executionId ||
        !seed.persisted.review.subscriptionActiveAndCurrent || !retryable(seed, record)) return { reopened: false };
      record.supersededAt = PORTABLE_FIXTURE_NOW;
      if (record.leaseExpired) {
        const job = seed.persisted.review.job;
        job.maxAttempts++;
        Object.assign(job, { status: 'pending', leaseOwner: null, leaseToken: null, leaseExpiresAt: null });
      }
      seed.record = null;
      return { reopened: true };
    }
    if (/SET dispatch_(?:token|outcome|child_exit_at) =/.test(statements[0].sql)) return dispatchStatement(statements[0], state);
    return read(statements[0], state);
  }
  assert.equal(method, 'batch');
  assert.equal(statements.length, 2);
  await insert(statements[0], state);
  const current = read(statements[1], state);
  return [{ results: [] }, { results: current ? [current] : [] }];
}
