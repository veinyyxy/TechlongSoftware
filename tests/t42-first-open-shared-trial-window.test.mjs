import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256 as platformOnlyReviewSha256 } from '../ops/aws-sandbox/first-open-shared-platform-trial-review.mjs';
import { firstOpenSharedTrialBootstrap as bootstrap } from '../ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs';
import { createFirstOpenSharedTrialPreflightReview } from '../ops/aws-sandbox/first-open-shared-trial-preflight.mjs';
import { firstOpenSharedTrialProfile as profile } from '../ops/aws-sandbox/first-open-shared-trial-profile-cli.mjs';
import { bindFirstOpenSharedTrialTiming, resolveFirstOpenSharedTrialTiming } from '../ops/aws-sandbox/first-open-shared-trial-timing.mjs';
import { createFirstOpenSharedTrialWindowReview, FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL,
  openFirstOpenSharedTrialWindow } from '../ops/aws-sandbox/first-open-shared-trial-window.mjs';
import { hash } from '../ops/temporary-idle/environment-cfn.mjs';
import { inputs as pinnedInputs } from '../outputs/t42-sandbox-release-rehearsal-20261127/verify-shared-trial-field-bindings.mjs';

const parentReviewSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const opensAtLocal = '2026-11-29T11:00:00-05:00';
const recordedAtLocal = '2026-11-29T10:40:00-05:00';
const opensAt = Date.parse(opensAtLocal);
const minute = 60_000;
const at = offset => new Date(opensAt + offset * minute).toISOString();
const windowUtc = { opensAt: at(0), freezeAt: at(20), submitBy: at(50), closesAt: at(120) };
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const historical = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const historicalPreflight = new URL('preflight-20261129T153000000Z.result.json', historical);
const originalExecution = JSON.parse(readFileSync(new URL('execution.review.json', historical)));
const identity = { Account: profile.accountId, Arn: profile.principalArn, UserId: profile.principalUserId };
const dbInstanceIdentifier = 'techlong-sandbox-control-pg16';
const dbInstanceArn = `arn:aws:rds:${profile.region}:${profile.accountId}:db:${dbInstanceIdentifier}`;
const dbiResourceId = `db-${'A'.repeat(24)}`;
const albArn = `arn:aws:elasticloadbalancing:${profile.region}:${profile.accountId}:loadbalancer/app/techlong-sandbox-shared-v1/1111111111111111`;
const databaseIdentity = { dbInstanceIdentifier, dbInstanceArn, dbiResourceId };
const vpcId = 'vpc-011dab69fff93972b';
const subnetIds = ['subnet-11111111', 'subnet-22222222'];
const eniIds = ['eni-11111111', 'eni-22222222'];
const targetGroupId = 'sg-11111111';
const baselineIngressGroups = ['sg-22222222', 'sg-33333333'];
const supplementalSources = Object.freeze({ albEni: sha256('synthetic approved ALB ENI source'),
  cloudShell: sha256('synthetic approved CloudShell source'), rdsConnections: sha256('synthetic approved RDS connection source') });
const shell = Object.freeze({ name: 'techlong-t42-rds-verify', subnetId: 'subnet-023b1a81311709ed3',
  sourceGroupId: 'sg-12345678', targetIngressRuleId: 'sgr-12345678', environmentId: 'environment-test-0001',
  sessionId: 'session-test-000001', eniId: 'eni-12345678' });
const credentialArn = `arn:aws:secretsmanager:${profile.region}:${profile.accountId}:secret:rds!db-fake-0123456789`;

function timingScope(overrides = {}) {
  return {
    schema: 'techlong/t42-platform-trial-window-review/v1', state: 'PENDING_EXACT_TRIAL_APPROVAL', parentReviewSha256,
    platformOnlyReviewSha256, preflightReviewSha256: sha256(createFirstOpenSharedTrialPreflightReview({ opensAtLocal, recordedAtLocal })),
    recordedAtLocal, opensAtLocal, windowUtc, budgetUsd: 5, retentionMaxHoursAfterVerifiedExit: 24,
    installationAuthorized: false, ...overrides,
  };
}

test('binds the reviewed device window and preserved release evidence without granting authority', () => {
  const reviewBytes = json(timingScope());
  const reviewSha256 = sha256(reviewBytes);
  const timing = bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256 });
  assert.equal(resolveFirstOpenSharedTrialTiming(reviewSha256, timing), timing);
  assert.equal(timing.opensAt, at(0));
  assert.equal(timing.exitBy, at(20));
  assert.equal(timing.submitBy, at(50));
  assert.equal(timing.closesAt, at(120));
  assert.equal(timing.latestExpiry, at(120 + 24 * 60));
  assert.equal(timing.platformOnly, true);
  assert.equal(timing.preservedImages.length, 2);
  assert.equal(timing.installationAuthorized, undefined);
  assert.equal(resolveFirstOpenSharedTrialTiming(reviewSha256, structuredClone(timing)), null);
});

test('rejects changed timing bytes, shifted cutoffs, clock offset, and wider fees or retention', () => {
  const untouched = json(timingScope());
  const reviewSha256 = sha256(untouched);
  assert.equal(bindFirstOpenSharedTrialTiming({ reviewBytes: Buffer.concat([untouched, Buffer.from('\n')]), reviewSha256 }), null);
  for (const overrides of [
    { windowUtc: { ...windowUtc, freezeAt: at(21) } },
    { windowUtc: { ...windowUtc, submitBy: at(51) } },
    { windowUtc: { ...windowUtc, closesAt: at(121) } },
    { opensAtLocal: '2026-11-29T16:00:00+00:00' },
    { budgetUsd: 6 },
    { retentionMaxHoursAfterVerifiedExit: 25 },
  ]) {
    const reviewBytes = json(timingScope(overrides));
    assert.equal(bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256: sha256(reviewBytes) }), null);
  }
});

function fixture(t, options = {}) {
  const evidenceDirectory = mkdtempSync(path.join(tmpdir(), 't42-platform-trial-window-'));
  t.after(() => {
    for (const name of readdirSync(evidenceDirectory)) unlinkSync(path.join(evidenceDirectory, name));
    rmdirSync(evidenceDirectory);
  });
  const preflightReviewBytes = createFirstOpenSharedTrialPreflightReview({ opensAtLocal, recordedAtLocal });
  const preflight = JSON.parse(preflightReviewBytes);
  const reviewBytes = createFirstOpenSharedTrialWindowReview({ preflightReviewBytes });
  const supplemental = options.supplemental === undefined ? null : json({
    schema: 'techlong/t42-platform-trial-supplemental-readback-approval/v1', state: 'USER_APPROVED_EXACT_WITHDRAWAL_READBACKS',
    readOnly: true, trialScopeSha256: sha256(reviewBytes), sourceScopeSha256: supplementalSources, ...options.supplemental,
  });
  const approval = { schema: 'techlong/t42-platform-trial-window-approval/v1', state: 'USER_APPROVED_PLATFORM_TRIAL_WINDOW',
    reviewSha256: sha256(reviewBytes), approvedAtLocal: '2026-11-29T10:41:00-05:00', installationAuthorized: true,
    administratorSecretAuthorized: false, cleanupAuthorized: false,
    ...(supplemental ? { supplementalReadbackApprovalSha256: sha256(supplemental) } : {}), ...options.approval };
  const approvalBytes = json(approval);
  const scopeSha256 = sha256(preflightReviewBytes);
  const preflightApprovalBytes = json({ schema: 'techlong/t42-platform-preflight-approval/v1', state: 'USER_APPROVED_PLATFORM_PREFLIGHT',
    reviewSha256: scopeSha256, approvedAtLocal: '2026-11-29T10:41:00-05:00', parentApprovalSha256: sha256(approvalBytes),
    installationAuthorized: false });
  const consoleEvidenceBytes = json({ schema: 'techlong/t42-platform-preflight-console/v1', reviewSha256: scopeSha256,
    accountId: profile.accountId, region: profile.region, iamUser: 'techlong-sandbox-dev',
    authenticationHost: 'ca-central-1.signin.aws.amazon.com', loginStartedAtLocal: '2026-11-29T10:42:00-05:00',
    observedAtLocal: '2026-11-29T10:43:00-05:00', operatorAvailableThroughCutoff: true });
  const bindings = { scopeSha256, approvalSha256: sha256(preflightApprovalBytes), consoleEvidenceSha256: sha256(consoleEvidenceBytes) };
  const preflightAttemptBytes = json({ ...bindings, state: 'CLAIMED', startedAtUtc: at(-16), opensAtUtc: at(0) });
  const existingRows = new Map(JSON.parse(readFileSync(historicalPreflight)).rows.filter(row => row.passed).map(row => [row.key, row]));
  const remainingEvidence = {
    rdsName: { exists: false, providerCode: 'DBInstanceNotFound' },
    albName: { exists: false, providerCode: 'LoadBalancerNotFound' },
    AWSServiceRoleForRDS: { present: true, arn: `arn:aws:iam::${profile.accountId}:role/aws-service-role/rds.amazonaws.com/AWSServiceRoleForRDS` },
  };
  const rows = preflight.selectors.map(({ key }) => {
    const reused = key === preflight.reusedFact.key;
    const historicalEvidence = existingRows.get(key)?.evidence;
    const evidence = ['platformStack', 'cellStack'].includes(key) ? { ...historicalEvidence, tagCount: 0, tagsSha256: sha256('{}') }
      : historicalEvidence ?? remainingEvidence[key] ?? {};
    return { key, passed: true, reason: null, source: reused ? 'pinned-prior-read' : 'profile',
      observedAt: reused ? preflight.reusedFact.observedAtUtc : at(-15), evidence };
  });
  // Synthetic completed preflight support. Actual historical reads stay unchanged on disk.
  const preflightResult = { ...bindings, state: 'PREFLIGHT_PASSED', rows, stop: null, startedAtUtc: at(-16), finishedAtUtc: at(-14),
    windowUtc: preflight.windowUtc, deviceClockLocal: '2026-11-29T10:44:00-05:00',
    cliSessionEvidence: { reviewedOuterExpiryUtc: preflight.cliProviderExpiryUtc, observedShortExpiryUtc: at(4) },
    usage: { providerCalls: 25, nativeAuthReserved: 1, nativeRotationObserved: true, chargedPreflightUnits: 26, reused: 1 },
    installationAuthorized: false };
  let wall = opensAt + minute;
  const calls = [];
  const args = { reviewBytes, approvalBytes, preflightReviewBytes, preflightApprovalBytes, consoleEvidenceBytes, preflightAttemptBytes,
    preflightResultBytes: json(preflightResult), evidenceDirectory, now: () => wall,
    ...(supplemental ? { supplementalReadbackApprovalBytes: supplemental } : {}),
    readSession: () => ({ generation: '1'.repeat(64), expiresAt: wall + 15 * minute, refreshPresent: true }),
    call(request) {
      calls.push(request);
      if (request.service === 'sts' && request.action === 'get-caller-identity') return identity;
      return options.onRequest ? options.onRequest(request) : assert.fail(`Unexpected provider ${request.service}/${request.action}`);
    } };
  return { args, approval, preflightResult, calls, evidenceDirectory, moveTo(offset) { wall = opensAt + offset * minute; },
    open: overrides => openFirstOpenSharedTrialWindow({ ...args, ...overrides }) };
}

test('requires exact installation approval and completed same-window preflight before any provider call', t => {
  const trial = fixture(t);
  for (const changed of [
    { approvalBytes: undefined },
    { approvalBytes: json({ ...trial.approval, installationAuthorized: false }) },
    { approvalBytes: json({ ...trial.approval, administratorSecretAuthorized: true }) },
    { approvalBytes: json({ ...trial.approval, cleanupAuthorized: true }) },
    { reviewBytes: Buffer.concat([trial.args.reviewBytes, Buffer.from('\n')]) },
    { preflightApprovalBytes: undefined },
    { preflightAttemptBytes: undefined },
    { preflightResultBytes: undefined },
    { preflightResultBytes: readFileSync(historicalPreflight) },
    { preflightResultBytes: json({ ...trial.preflightResult, state: 'PREFLIGHT_STOPPED' }) },
    { preflightResultBytes: json({ ...trial.preflightResult, rows: trial.preflightResult.rows.slice(0, 25) }) },
    { preflightResultBytes: json({ ...trial.preflightResult, finishedAtUtc: at(0) }) },
    { preflightResultBytes: json({ ...trial.preflightResult, scopeSha256: '0'.repeat(64) }) },
  ]) {
    assert.throws(() => trial.open(changed));
    assert.deepEqual(trial.calls, []);
    assert.deepEqual(readdirSync(trial.evidenceDirectory), []);
  }
});

test('opening is exclusive by exact clock and expires at the forward freeze', t => {
  const trial = fixture(t);
  trial.moveTo(-1);
  assert.throws(() => trial.open());
  trial.moveTo(20);
  assert.throws(() => trial.open());
  assert.deepEqual(trial.calls, []);
  assert.deepEqual(readdirSync(trial.evidenceDirectory), []);
  trial.moveTo(0);
  assert.ok(trial.open());
  const before = trial.calls.length;
  assert.throws(() => trial.open());
  assert.equal(trial.calls.length, before);
  assert.ok(trial.calls.every(call => call.service === 'sts' && call.action === 'get-caller-identity'));
});

test('strict admission refuses missing or changed supplemental approval before a slot or call', t => {
  const trial = fixture(t, { supplemental: {} });
  const bytes = trial.args.supplementalReadbackApprovalBytes;
  for (const changed of [undefined, Buffer.concat([bytes, Buffer.from('\n')])]) {
    assert.throws(() => trial.open({ requireCollectedReadbacks: true, supplementalReadbackApprovalBytes: changed }),
      /SUPPLEMENTAL_READBACK_APPROVAL_REQUIRED/);
    assert.deepEqual(trial.calls, []);
    assert.deepEqual(readdirSync(trial.evidenceDirectory), []);
  }
  const incomplete = fixture(t, { supplemental: {
    sourceScopeSha256: { albEni: supplementalSources.albEni, cloudShell: supplementalSources.cloudShell },
  } });
  assert.throws(() => incomplete.open({ requireCollectedReadbacks: true }), /SUPPLEMENTAL_READBACK_SCOPE/);
  assert.deepEqual(incomplete.calls, []);
  assert.deepEqual(readdirSync(incomplete.evidenceDirectory), []);
});

function platformFixture({ forwardUnknown = false, replacement = false,
  stageUpdates = { forward: 2, disarm: 29, retire: 34 } } = {}) {
  const StackId = originalExecution.stackWrites[0].create.request.StackName;
  const StackName = StackId.split('/')[1];
  const original = pinnedInputs.basis.platform.toString('utf8');
  const stages = new Map();
  let current = original;
  let lastUpdated = '2026-11-24T17:19:01.907Z';
  const physicalIds = { FirstOpenPostgresDatabase: dbInstanceIdentifier, FirstOpenSharedAlb: albArn,
    FirstOpenPostgresSecurityGroup: targetGroupId, FirstOpenPlatformWebSecurityGroup: baselineIngressGroups[0],
    FirstOpenSharedTenantSecurityGroup: baselineIngressGroups[1], FirstOpenSharedApplicationSubnetA: subnetIds[0],
    FirstOpenSharedApplicationSubnetB: subnetIds[1] };
  const stack = () => ({ Stacks: [{ StackId, StackName, StackStatus: 'UPDATE_COMPLETE',
    CreationTime: '2026-11-24T17:10:01.907Z', LastUpdatedTime: lastUpdated,
    Parameters: [{ ParameterKey: 'ControllerLease', ParameterValue: 'fixture-controller-lease' },
      { ParameterKey: 'HostingExpiresAt', ParameterValue: '2026-10-23T20:58:42.592Z' }],
    Tags: [], Outputs: Object.entries(JSON.parse(current).Outputs).map(([OutputKey, output]) => ({ OutputKey, OutputValue: 'fixture-value',
      ...(output.Export ? { ExportName: typeof output.Export.Name === 'string' ? output.Export.Name : `fixture-${OutputKey}` } : {}),
    })),
  }] });
  const template = body => ({ TemplateBody: body, StagesAvailable: ['Original'] });
  function request({ service, action, parameters }) {
    assert.equal(service, 'cloudformation');
    if (action === 'list-change-sets') return { Summaries: [] };
    if (action === 'describe-stacks') return stack();
    if (action === 'list-stack-resources') {
      return { StackResourceSummaries: Object.entries(JSON.parse(current).Resources).map(([LogicalResourceId, item]) => ({
        LogicalResourceId, PhysicalResourceId: physicalIds[LogicalResourceId] ?? `fixture-${LogicalResourceId}`, ResourceType: item.Type,
        ResourceStatus: 'CREATE_COMPLETE', LastUpdatedTimestamp: lastUpdated,
      })) };
    }
    if (action === 'create-change-set') {
      assert.equal(parameters.StackName, StackId);
      const definition = originalExecution.stackWrites.find(row => parameters.ChangeSetName.endsWith(`-${row.id}`));
      assert.ok(definition);
      const Id = `arn:aws:cloudformation:${profile.region}:${profile.accountId}:changeSet/${parameters.ChangeSetName}/00000000-0000-0000-0000-000000000001`;
      stages.set(Id, { parameters, definition, prior: current, executed: false });
      return { Id, StackId };
    }
    if (action === 'get-template' && !parameters.ChangeSetName) return template(current);
    const stage = stages.get(parameters.ChangeSetName);
    assert.ok(stage, parameters.ChangeSetName);
    if (action === 'get-template') return template(stage.parameters.TemplateBody);
    if (action === 'describe-change-set') {
      const target = JSON.parse(stage.parameters.TemplateBody).Resources;
      const prior = JSON.parse(stage.prior).Resources;
      const Changes = Object.entries(stage.definition.expectedResourceChanges).map(([LogicalResourceId, Action], index) => ({
        Type: 'Resource', ResourceChange: { Action, LogicalResourceId, ResourceType: (target[LogicalResourceId] ?? prior[LogicalResourceId]).Type,
          ...(Action === 'Modify' ? modification(prior[LogicalResourceId], target[LogicalResourceId]) : {}),
          ...(replacement && index === 0 ? { Replacement: 'True' } : {}),
        },
      }));
      return { ChangeSetId: parameters.ChangeSetName, ChangeSetName: stage.parameters.ChangeSetName, StackId, StackName,
        Status: 'CREATE_COMPLETE', ExecutionStatus: stage.executed ? 'EXECUTE_COMPLETE' : 'AVAILABLE',
        Parameters: stage.parameters.Parameters, Tags: stage.parameters.Tags, Changes };
    }
    if (action === 'execute-change-set') {
      if (forwardUnknown) throw Error('T42_PROFILE_CLI_PROCESS_UNKNOWN');
      stage.executed = true;
      current = stage.parameters.TemplateBody;
      lastUpdated = at(stageUpdates[stage.definition.id]);
      return {};
    }
    assert.fail(`Unexpected CloudFormation ${action}`);
  }
  return { request, originalStack: stack(), StackId, currentTemplate: () => JSON.parse(current) };
}

function modification(prior, target) {
  const changedKeys = (first, last) => [...new Set([...Object.keys(first), ...Object.keys(last)])]
    .filter(key => !isDeepStrictEqual(first[key], last[key]));
  const Scope = changedKeys(prior, target);
  const Details = Scope.flatMap(Attribute => Attribute === 'Properties'
    ? changedKeys(prior.Properties, target.Properties).map(Name => ({ Target: { Attribute, Name, RequiresRecreation: 'Never' } }))
    : [{ Target: { Attribute, RequiresRecreation: 'Never' } }]);
  return { Replacement: 'False', Scope, Details };
}

test('launch waits for the native credential refresh boundary without claiming a platform attempt', t => {
  const provider = platformFixture({ stageUpdates: { forward: 5.5 } });
  const trial = fixture(t, { onRequest: provider.request });
  let session = { generation: '1'.repeat(64), expiresAt: Date.parse(at(6.75)), refreshPresent: true };
  let renewals = 0;
  const window = trial.open({ readSession: () => session, call(request) {
    if (request.service === 'sts') {
      const now = trial.args.now();
      assert.ok(session.expiresAt < now + 5 * minute, 'waits until the native client can refresh');
      renewals++;
      session = { ...session, generation: String(renewals + 1).repeat(64), expiresAt: now + 6.5 * minute };
    }
    return trial.args.call(request);
  } });
  const forward = { phase: 'forward' };
  const create = () => window.createPlatformChangeSet({ ...forward, baseline: provider.originalStack });
  const execute = () => window.executePlatformChangeSet(forward);
  const confirm = () => window.confirmPlatformStage(forward);
  function expectWait(action, refreshBoundary) {
    const calls = trial.calls.length;
    const usage = window.usage();
    const attempts = readdirSync(trial.evidenceDirectory).filter(name => name.endsWith('.attempt.json'));
    const retryNotBefore = new Date(Date.parse(at(refreshBoundary)) + 1).toISOString();
    assert.deepEqual(action(), { ...forward, status: 'WAIT_PROFILE_RENEWAL', retryNotBefore });
    assert.equal(trial.calls.length, calls);
    assert.deepEqual(window.usage(), usage);
    assert.deepEqual(readdirSync(trial.evidenceDirectory).filter(name => name.endsWith('.attempt.json')), attempts);
  }

  window.renderForward(pinnedInputs);
  expectWait(create, 1.75);
  trial.moveTo(1.75);
  expectWait(create, 1.75);
  assert.deepEqual(trial.calls, []);
  trial.moveTo(2);
  assert.match(create().changeSetArn, /t42p-20261129-1100-forward/);
  assert.deepEqual(trial.calls.map(call => call.action), ['get-caller-identity', 'list-change-sets', 'create-change-set']);
  assert.throws(create, /STAGE_NOT_PLANNED/);

  trial.moveTo(2.75);
  expectWait(execute, 3.5);
  trial.moveTo(2.8);
  expectWait(execute, 3.5);
  trial.moveTo(3.75);
  assert.equal(execute().status, 'WAIT_INDEPENDENT_STAGE_READBACK');
  assert.throws(execute, /CHANGE_SET_NOT_CONFIRMED/);

  trial.moveTo(4.75);
  expectWait(confirm, 5.25);
  trial.moveTo(4.8);
  expectWait(confirm, 5.25);
  trial.moveTo(5.5);
  assert.equal(confirm().state, 'confirmed');
  assert.equal(window.usage().checkpoints.window, 3);
  assert.deepEqual(window.usage().writes, { platformCreate: 1, platformExecute: 1, temporarySecurityGroup: 0 });
});

test('unexpected replacement prevents execution of an acknowledged forward change set', t => {
  const provider = platformFixture({ replacement: true });
  const trial = fixture(t, { onRequest: provider.request });
  const window = trial.open();
  assert.throws(() => window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack }));
  assert.deepEqual(trial.calls, []);
  window.renderForward(pinnedInputs);
  const created = window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  assert.match(created.changeSetArn, /t42p-20261129-1100-forward/);
  assert.throws(() => window.executePlatformChangeSet({ phase: 'forward' }), /UNAPPROVED_ADD_POLICY/);
  assert.equal(trial.calls.filter(call => call.action === 'execute-change-set').length, 0);
  assert.throws(() => window.renderRetirement());
});

test('an unknown forward response fences retry, unproven withdrawal, and retirement', t => {
  const provider = platformFixture({ forwardUnknown: true });
  const trial = fixture(t, { onRequest: provider.request });
  const window = trial.open();
  window.renderForward(pinnedInputs);
  window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  assert.throws(() => window.executePlatformChangeSet({ phase: 'forward' }), /T42_PROFILE_CLI_PROCESS_UNKNOWN/);
  trial.moveTo(22);
  assert.throws(() => window.executePlatformChangeSet({ phase: 'forward' }));
  assert.throws(() => window.confirmPlatformStage({ phase: 'forward' }));
  assert.throws(() => window.verifyCloudShellWithdrawal({ mode: 'complete' }));
  assert.throws(() => window.renderRetirement());
  assert.throws(() => window.renderExpiry());
  assert.deepEqual(trial.calls.filter(call => /^(create|execute)-change-set$/.test(call.action)).map(call => call.action),
    ['create-change-set', 'execute-change-set']);
  assert.ok(readdirSync(trial.evidenceDirectory).some(file => file.endsWith('.forward-execute.attempt.json')));
  assert.ok(!readdirSync(trial.evidenceDirectory).some(file => file.endsWith('.fee-stop.json')));
});

const receipt = (label, offset) => ({ readbackSha256: sha256(`synthetic-readback-${label}`), observedAt: at(offset) });
const noAttempt = (step, predecessor, offset) => ({ ...receipt(step, offset), step, outcome: 'not-attempted',
  afterReadbackSha256: predecessor.readbackSha256 });

function cloudShellWithdrawal(scopeSha256) {
  const binding = { trialScopeSha256: scopeSha256, account: profile.accountId, region: profile.region,
    vpcId: 'vpc-011dab69fff93972b', subnetId: 'subnet-023b1a81311709ed3', operatorArn: profile.principalArn,
    dbArn: dbInstanceArn, dbiResourceId, sourceGroupId: 'sg-12345678', targetGroupId: 'sg-87654321',
    targetIngressRuleId: 'sgr-12345678', environmentId: 'environment-test-0001', sessionId: 'session-test-000001', eniId: 'eni-12345678' };
  const observation = { ...receipt('CloudShell absence', 21), independent: true, bindingSha256: sha256(JSON.stringify(binding)),
    session: { id: binding.sessionId, state: 'closed' }, environment: { id: binding.environmentId, state: 'absent' },
    eni: { id: binding.eniId, state: 'absent' }, sourceGroup: { id: binding.sourceGroupId, state: 'absent' },
    targetIngress: { id: binding.targetIngressRuleId, targetGroupId: binding.targetGroupId, state: 'absent' } };
  return { mode: 'complete', binding, observation };
}

test('one synthetic window carries independently confirmed forward, CloudShell withdrawal, retirement and fee-stop', t => {
  const provider = platformFixture();
  const trial = fixture(t, { onRequest: provider.request });
  const window = trial.open();
  const { scopeSha256: trialScopeSha256 } = window;
  const candidate = window.renderForward(pinnedInputs);
  assert.deepEqual(candidate.stages.map(stage => stage.side), ['platform']);
  window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  assert.equal(window.executePlatformChangeSet({ phase: 'forward' }).status, 'WAIT_INDEPENDENT_STAGE_READBACK');
  assert.throws(() => window.confirmPlatformStage({ phase: 'forward' }), /STACK_POLL_LIMIT/);
  trial.moveTo(2);
  const forward = window.confirmPlatformStage({ phase: 'forward' });
  assert.equal(forward.trialScopeSha256, trialScopeSha256);
  assert.equal(forward.bindings.FirstOpenPostgresDatabase.physicalId, dbInstanceIdentifier);
  assert.equal(forward.bindings.FirstOpenSharedAlb.physicalId, albArn);

  trial.moveTo(22);
  assert.throws(() => window.renderCloudShell(), /CLOUDSHELL_FORWARD_CLOSED/);
  assert.throws(() => window.renderRetirement(), /RETIREMENT_EVIDENCE/);
  const withdrawal = cloudShellWithdrawal(trialScopeSha256);
  assert.throws(() => window.verifyCloudShellWithdrawal({ ...withdrawal,
    observation: { ...withdrawal.observation, eni: { ...withdrawal.observation.eni, state: 'available' } },
  }), /CLOUDSHELL_WITHDRAWAL_UNCONFIRMED/);
  const withdrawn = window.verifyCloudShellWithdrawal(withdrawal);
  assert.equal(withdrawn.trialScopeSha256, trialScopeSha256);
  assert.equal(withdrawn.eniAbsent, true);

  const { cell: cellId, originalSha256 } = originalExecution.stackBaseline;
  const cell = { ...receipt('Cell Original', 23), trialScopeSha256, stackId: cellId, state: 'confirmed-original', stackStatus: 'UPDATE_COMPLETE',
    originalSha256: originalSha256.cell, pendingChangeSets: 0, applyOutcome: 'not-attempted',
    applyAttemptReadbackSha256: sha256('synthetic Cell not attempted') };
  const ownership = { ...databaseIdentity, ...receipt('new RDS ownership', 3), trialScopeSha256, logicalId: 'FirstOpenPostgresDatabase',
    ownerStackId: forward.stackId, installChangeSetArn: forward.changeSetArn, installReadbackSha256: forward.readbackSha256,
    createdByTrial: true, nameAbsentBeforeTrial: true };
  const resources = { ...databaseIdentity, ...receipt('forward resources', 4), trialScopeSha256, rdsOwnership: ownership, albArn };
  const cellTemplateSha256 = hash(JSON.parse(pinnedInputs.basis.cell.toString('utf8')));
  const drained = { ...receipt('drained', 22), platformTemplateSha256: forward.templateSha256, cellTemplateSha256,
    exitStartedAt: at(20), cloudShellWithdrawalSha256: withdrawn.withdrawalSha256, newApprovalsBlocked: true, temporaryIngressAbsent: true,
    childrenRemaining: 0, ambiguitiesRemaining: 0, inFlightOperations: 0, activeConsumers: 0, openDbConnections: 0 };
  const checkedExportNames = originalExecution.otherWindowReads.find(read => read.action === 'ListImports').scope;
  const exportsUnused = { ...receipt('17 independent imports', 26), cellTemplateSha256, cellOriginalReadbackSha256: cell.readbackSha256,
    platformTemplateSha256: forward.templateSha256, activeImports: 0, complete: true, checkedExportNames,
    checkedExports: checkedExportNames.map(exportName => ({ exportName, activeImports: 0, complete: true,
      readbackSha256: receipt(exportName, 26).readbackSha256 })) };
  const available = (after, deletionProtection, offset) => ({ ...databaseIdentity, ...receipt(`RDS protection ${deletionProtection}`, offset),
    status: 'available', deletionProtection, syntheticOnly: true, activeConsumers: 0, openDbConnections: 0,
    afterReadbackSha256: after.readbackSha256, ownershipReadbackSha256: ownership.readbackSha256 });
  const rdsAvailable = available(exportsUnused, true, 27);
  const exit = { actual: { platform: forward, cell, resources }, drained, exportsUnused, rdsAvailable,
    nextAttempt: noAttempt('platformDetachDisarm', rdsAvailable, 27) };
  trial.moveTo(27);
  assert.equal(window.renderRetirement(exit).status, 'REVIEW_TRIAL_PLATFORM_DETACH_DISARM');
  trial.moveTo(28);
  window.createPlatformChangeSet({ phase: 'disarm' });
  window.executePlatformChangeSet({ phase: 'disarm' });
  trial.moveTo(30);
  const detached = window.confirmPlatformStage({ phase: 'disarm' });
  const platformDetached = { ...detached, afterReadbackSha256: rdsAvailable.readbackSha256 };
  const rdsDisarmed = available(platformDetached, false, 31);
  Object.assign(exit, { platformDetached, rdsDisarmed, nextAttempt: noAttempt('platformRetirement', rdsDisarmed, 31) });
  trial.moveTo(32);
  assert.equal(window.renderRetirement(exit).status, 'REVIEW_TRIAL_DIRECT_RETIREMENT');
  trial.moveTo(33);
  window.createPlatformChangeSet({ phase: 'retire' });
  window.executePlatformChangeSet({ phase: 'retire' });
  trial.moveTo(35);
  const retired = window.confirmPlatformStage({ phase: 'retire' });
  assert.equal(retired.bindings.FirstOpenPostgresDatabase, undefined);
  assert.equal(retired.bindings.FirstOpenSharedAlb, undefined);

  const platformWithdrawn = { ...retired, afterReadbackSha256: rdsDisarmed.readbackSha256, albArn, albAbsent: true,
    remainingPublicIpv4: 0, cloudShellAbsent: true, cloudShellWithdrawalSha256: withdrawn.withdrawalSha256 };
  const rdsReadback = { ...databaseIdentity, ...receipt('independent typed RDS absence', 36), status: 'absent', operation: 'DescribeDBInstances',
    errorCode: 'DBInstanceNotFound', ownershipReadbackSha256: ownership.readbackSha256, platformWithdrawalReadbackSha256: retired.readbackSha256 };
  Object.assign(exit, { platformWithdrawn, rdsReadback });
  trial.moveTo(36);
  for (const blocked of [
    { ...exit, platformWithdrawn: { ...platformWithdrawn, albAbsent: false } },
    { ...exit, platformWithdrawn: { ...platformWithdrawn, remainingPublicIpv4: 1 } },
    { ...exit, platformWithdrawn: { ...platformWithdrawn, cloudShellAbsent: false } },
    { ...exit, rdsReadback: { ...rdsReadback, status: 'deleting' } },
    { ...exit, rdsReadback: { ...rdsReadback, errorCode: 'AccessDenied' } },
  ]) {
    assert.notEqual(window.renderRetirement(blocked).status, 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE');
    assert.throws(() => window.renderExpiry(), /FEE_STOP_READBACK_REQUIRED/);
  }
  assert.ok(!readdirSync(trial.evidenceDirectory).some(file => file.endsWith('.fee-stop.json')));
  const complete = window.renderRetirement(exit);
  assert.equal(complete.status, 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE');
  assert.equal(complete.trialScopeSha256, trialScopeSha256);
  assert.equal(complete.durableRetentionDeadline, at(36 + 24 * 60));
  const feeStop = readdirSync(trial.evidenceDirectory).find(file => file.endsWith('.fee-stop.json'));
  assert.deepEqual(JSON.parse(readFileSync(path.join(trial.evidenceDirectory, feeStop))).feeStop, complete);
  const files = readdirSync(trial.evidenceDirectory);
  assert.equal(files.filter(file => /\.(?:forward|disarm|retire)\.readback\.json$/.test(file)).length, 3);
  assert.equal(files.filter(file => file.endsWith('.cloudshell-withdrawal.json')).length, 1);
  assert.deepEqual(window.usage().writes, { platformCreate: 3, platformExecute: 3, temporarySecurityGroup: 0 });
  const writes = trial.calls.filter(call => /^(create|execute)-change-set$/.test(call.action));
  assert.equal(writes.length, 6);
  assert.ok(writes.every(call => call.parameters.StackName === provider.StackId));
});

function collectorProvider({ manual = false, neverStarted = false, secretMetadataFailed = false } = {}) {
  const platform = platformFixture(manual || neverStarted ? { stageUpdates: { forward: 2, disarm: 30, retire: 40 } } : undefined);
  let targetRuleReads = 0;
  const cellId = originalExecution.stackBaseline.cell;
  const originalCell = pinnedInputs.basis.cell.toString('utf8');
  const cellTemplate = JSON.parse(originalCell);
  const albName = 'techlong-sandbox-shared-v1';
  const albDescription = 'ELB app/' + albName + '/1111111111111111';
  const missing = code => { throw Object.assign(Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode: code }); };
  return { originalStack: platform.originalStack, request({ service, action, parameters, ...rest }) {
    const active = platform.currentTemplate().Resources;
    if (service === 'cloudformation' && action === 'list-imports') return { Imports: [] };
    if (service === 'cloudformation' && parameters.StackName === cellId) {
      if (action === 'list-change-sets') return { Summaries: [] };
      if (action === 'get-template') return { TemplateBody: originalCell, StagesAvailable: ['Original'] };
      assert.equal(action, 'describe-stacks');
      return { Stacks: [{ StackId: cellId, StackName: cellId.split('/')[1], StackStatus: 'UPDATE_COMPLETE',
        RoleARN: 'arn:aws:iam::402010193138:role/TechlongSandboxFirstAcceptanceCellExecutionRole', LastUpdatedTime: '2026-11-24T17:22:48.984Z',
        Tags: [], Parameters: Object.keys(cellTemplate.Parameters).map(ParameterKey => ({ ParameterKey, ParameterValue: 'fixture-parameter' })),
        Outputs: Object.keys(cellTemplate.Outputs).map(OutputKey => ({ OutputKey, OutputValue: 'fixture-output' })) }] };
    }
    if (service === 'cloudformation') return platform.request({ service, action, parameters, ...rest });
    if (service === 'rds' && action === 'describe-db-instances') {
      assert.deepEqual(parameters, { DBInstanceIdentifier: dbInstanceIdentifier });
      if (!active.FirstOpenPostgresDatabase) return missing('DBInstanceNotFound');
      return { DBInstances: [{ DBInstanceIdentifier: dbInstanceIdentifier, DBInstanceArn: dbInstanceArn, DbiResourceId: dbiResourceId,
        DBSubnetGroup: { VpcId: vpcId }, InstanceCreateTime: at(1), DBInstanceClass: 'db.t4g.micro',
        Engine: 'postgres', EngineVersion: '16.14', StorageType: 'gp3', AllocatedStorage: 20, StorageEncrypted: true,
        KmsKeyId: `arn:aws:kms:${profile.region}:${profile.accountId}:key/637acceb-4c09-49d5-ac95-7ff8b22069a9`,
        MultiAZ: false, PubliclyAccessible: false, DeletionProtection: active.FirstOpenPostgresDatabase.Properties.DeletionProtection,
        DBInstanceStatus: 'available', Endpoint: { Port: 5432, Address: `${dbInstanceIdentifier}.abcd1234.${profile.region}.rds.amazonaws.com` },
        VpcSecurityGroups: [{ VpcSecurityGroupId: targetGroupId, Status: 'active' }], PendingModifiedValues: {},
        ...(manual || neverStarted ? { MasterUsername: bootstrap.administrator, MasterUserSecret: { SecretArn: credentialArn, SecretStatus: 'active' } } : {}) }] };
    }
    if (service === 'elbv2' && action === 'describe-load-balancers') {
      assert.deepEqual(parameters, active.FirstOpenSharedAlb ? { Names: [albName] } : { LoadBalancerArns: [albArn] });
      if (!active.FirstOpenSharedAlb) return missing('LoadBalancerNotFound');
      return { LoadBalancers: [{ LoadBalancerArn: albArn, LoadBalancerName: albName, VpcId: vpcId, Type: 'application',
        Scheme: 'internet-facing', IpAddressType: 'ipv4', State: { Code: 'active' },
        AvailabilityZones: subnetIds.map((SubnetId, index) => ({ SubnetId, ZoneName: `${profile.region}${'ab'[index]}` })) }] };
    }
    if (service === 'ec2' && action === 'describe-network-interfaces') {
      if (manual && parameters.NetworkInterfaceIds) {
        assert.deepEqual(parameters, { NetworkInterfaceIds: [shell.eniId], IncludeManagedResources: true });
        return { NetworkInterfaces: [] };
      }
      if ((manual || neverStarted) && parameters.Filters?.[0]?.Name === 'network-interface-id') {
        assert.deepEqual(parameters, { Filters: [{ Name: 'network-interface-id', Values: eniIds }], IncludeManagedResources: true, MaxResults: 100 });
        assert.equal(active.FirstOpenSharedAlb, undefined);
        return { NetworkInterfaces: [] };
      }
      if (neverStarted && parameters.Filters?.at(-1)?.Name === 'tag-key') {
        assert.deepEqual(parameters, { Filters: [{ Name: 'vpc-id', Values: [vpcId] }, { Name: 'subnet-id', Values: [shell.subnetId] },
          { Name: 'tag-key', Values: ['ManagedByCloudShell'] }], IncludeManagedResources: true, MaxResults: 100 });
        return { NetworkInterfaces: [] };
      }
      if (neverStarted && parameters.Filters?.at(-1)?.Name === 'group-id') {
        assert.deepEqual(parameters, { Filters: [{ Name: 'vpc-id', Values: [vpcId] }, { Name: 'group-id', Values: baselineIngressGroups }],
          IncludeManagedResources: true, MaxResults: 100 });
        return { NetworkInterfaces: [] };
      }
      assert.deepEqual(parameters, { Filters: [{ Name: 'vpc-id', Values: [vpcId] }, { Name: 'description', Values: [albDescription] }], MaxResults: 100 });
      return { NetworkInterfaces: active.FirstOpenSharedAlb ? eniIds.map((NetworkInterfaceId, index) => ({ NetworkInterfaceId,
        VpcId: vpcId, SubnetId: subnetIds[index], Description: albDescription, RequesterManaged: true, Status: 'in-use',
        InterfaceType: 'load_balancer', OwnerId: profile.accountId, Association: { PublicIp: `198.51.100.${index + 1}` } })) : [] };
    }
    if (service === 'ec2' && action === 'describe-security-groups') return { SecurityGroups: [] };
    if (neverStarted && service === 'secretsmanager' && action === 'describe-secret') {
      assert.deepEqual(parameters, { SecretId: credentialArn });
      if (secretMetadataFailed) throw Error('Synthetic metadata read timeout');
      return { ARN: credentialArn, VersionIdsToStages: { ['a'.repeat(32)]: ['AWSCURRENT'] } };
    }
    if (neverStarted && service === 'ec2' && action === 'create-security-group') {
      assert.equal(parameters.GroupName, shell.name);
      assert.equal(parameters.VpcId, vpcId);
      return { GroupId: shell.sourceGroupId };
    }
    if (service === 'ec2' && action === 'describe-security-group-rules') {
      assert.deepEqual(parameters, { Filters: [{ Name: 'group-id', Values: [targetGroupId] }] });
      if (manual && targetRuleReads++ === 0) {
        assert.equal(active.FirstOpenPostgresDatabase.Properties.DeletionProtection, false);
        return { SecurityGroupRules: [{ GroupId: targetGroupId, GroupOwnerId: profile.accountId,
          SecurityGroupRuleId: shell.targetIngressRuleId, IsEgress: false, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
          ReferencedGroupInfo: { GroupId: shell.sourceGroupId, UserId: profile.accountId } }] };
      }
      if (manual || (neverStarted && !active.FirstOpenPostgresDatabase.Properties.DeletionProtection)) return { SecurityGroupRules: [] };
      return { SecurityGroupRules: baselineIngressGroups.map((GroupId, index) => ({ GroupId: targetGroupId,
        GroupOwnerId: profile.accountId, SecurityGroupRuleId: `sgr-${String(index + 1).repeat(8)}`, IsEgress: false,
        IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, ReferencedGroupInfo: { GroupId, UserId: profile.accountId } })) };
    }
    if (manual && service === 'cloudtrail' && action === 'lookup-events') {
      assert.deepEqual(parameters, { LookupAttributes: [{ AttributeKey: 'EventSource', AttributeValue: 'cloudshell.amazonaws.com' }],
        StartTime: at(35), EndTime: at(38), MaxResults: 50 });
      return { Events: ['deleteSession', 'deleteEnvironment'].map((eventName, index) => ({ CloudTrailEvent: JSON.stringify({
        eventName, eventSource: 'cloudshell.amazonaws.com', eventID: `11111111-2222-3333-4444-55555555555${index}`,
        eventTime: at(35 + index), awsRegion: profile.region, recipientAccountId: profile.accountId,
        userIdentity: { type: 'IAMUser', accountId: profile.accountId, arn: profile.principalArn, principalId: profile.principalUserId },
        requestParameters: index ? { environmentId: shell.environmentId } : { sessionId: shell.sessionId },
      }) })) };
    }
    return assert.fail(`Unexpected collector request ${service}/${action}`);
  } };
}

function approvedSourceAbsence(window) {
  const { scope, attemptLedger } = window.describeSourceWithdrawalEvidence({ mode: 'never-started' });
  const consoleAttestationApproval = json({ schema: 'techlong/t42-trial-cloudshell-independent-observation-approval/v1',
    state: 'USER_APPROVED_SOURCE_OBSERVATION', scope, approvedAt: at(21), expiresAt: at(49),
    approvedSourceScopeSha256: supplementalSources.cloudShell });
  const consoleAttestationApprovalSha256 = sha256(consoleAttestationApproval);
  return { mode: 'never-started', consoleAttestationApproval, consoleAttestationApprovalSha256,
    consoleAttestation: { schema: 'techlong/t42-trial-cloudshell-independent-observation/v1', approvalSha256: consoleAttestationApprovalSha256,
      scopeSha256: sha256(JSON.stringify(scope)), attemptLedgerSha256: attemptLedger.readbackSha256,
      observedAt: at(22), evidenceSha256: sha256('synthetic external console and inventory observation'),
      independent: true, complete: true, environment: { id: null, state: 'absent' }, managedEni: { matches: 0 } } };
}

function approvedZeroConnections(ownership, after, offset) {
  return { ...databaseIdentity, ...receipt('external RDS connection proof', offset), trialScopeSha256: ownership.trialScopeSha256,
    source: 'approved-database-observation', activeConsumers: 0, openDbConnections: 0, syntheticOnly: true,
    approvedSourceScopeSha256: supplementalSources.rdsConnections, approvalSha256: sha256('synthetic separate observer approval'),
    ownershipReadbackSha256: ownership.readbackSha256, afterReadbackSha256: after.readbackSha256,
    querySha256: sha256(FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL), statsVisibility: 'all-client-sessions', observerClosedAt: at(offset),
    observerCloseReadbackSha256: sha256('synthetic observer close proof') };
}

test('strict same-window collectors verify a never-started source, zero imports, RDS disarm and independent fee-stop', async t => {
  const provider = collectorProvider();
  const trial = fixture(t, { supplemental: {}, onRequest: provider.request });
  const window = trial.open({ requireCollectedReadbacks: true });
  window.renderForward(pinnedInputs);
  window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  window.executePlatformChangeSet({ phase: 'forward' });
  trial.moveTo(2);
  const forward = window.confirmPlatformStage({ phase: 'forward' });
  trial.moveTo(4);
  const { ownership, edge } = await window.collectForwardResources();
  assert.equal(ownership.installReadbackSha256, forward.readbackSha256);
  assert.deepEqual(edge.interfaces.map(row => row.id), eniIds);
  assert.equal(window.checkSourceGroupBeforeCreation().absent, true);
  trial.moveTo(20);
  const withdrawalStart = window.beginWithdrawal();
  trial.moveTo(22);
  assert.throws(() => window.verifyCloudShellWithdrawal(cloudShellWithdrawal(window.scopeSha256)), /CLOUDSHELL_WITHDRAWAL_CLOSED/);
  const withdrawn = window.collectSourceWithdrawal(approvedSourceAbsence(window));
  assert.equal(withdrawn.eniAbsent, true);
  trial.moveTo(26);
  const { cell, exportsUnused } = window.collectCellAndImports();
  assert.equal(cell.applyOutcome, 'not-attempted');
  assert.equal(exportsUnused.checkedExports.length, 17);
  assert.equal(exportsUnused.activeImports, 0);
  assert.equal(exportsUnused.cellOriginalReadbackSha256, cell.readbackSha256);
  trial.moveTo(27);
  const connectionEvidence = approvedZeroConnections(ownership, exportsUnused, 27);
  const priorReadCount = trial.calls.length;
  await assert.rejects(window.collectRdsAvailability({ phase: 'before-disarm',
    connectionEvidence: { ...connectionEvidence, observerClosedAt: at(28) } }), /RDS_OBSERVATION_AUTHORITY/);
  await assert.rejects(window.collectRdsAvailability({ phase: 'before-disarm',
    connectionEvidence: { ...connectionEvidence, statsVisibility: 'own-sessions' } }), /RDS_OBSERVATION_AUTHORITY/);
  assert.equal(trial.calls.length, priorReadCount);
  const rdsAvailable = await window.collectRdsAvailability({ phase: 'before-disarm',
    connectionEvidence });
  assert.equal(rdsAvailable.deletionProtection, true);
  const drained = { ...receipt('held local trial process drain', 27), ...withdrawalStart, platformTemplateSha256: forward.templateSha256,
    cellTemplateSha256: exportsUnused.cellTemplateSha256, newApprovalsBlocked: true,
    childrenRemaining: 0, ambiguitiesRemaining: 0, inFlightOperations: 0 };
  assert.equal(window.renderRetirement({ drained }).status, 'REVIEW_TRIAL_PLATFORM_DETACH_DISARM');
  trial.moveTo(28);
  window.createPlatformChangeSet({ phase: 'disarm' });
  window.executePlatformChangeSet({ phase: 'disarm' });
  trial.moveTo(30);
  const detached = window.confirmPlatformStage({ phase: 'disarm' });
  trial.moveTo(31);
  const rdsDisarmed = await window.collectRdsAvailability({ phase: 'after-disarm',
    connectionEvidence: approvedZeroConnections(ownership, detached, 31) });
  assert.equal(rdsDisarmed.deletionProtection, false);
  trial.moveTo(32);
  assert.equal(window.renderRetirement({ drained }).status, 'REVIEW_TRIAL_DIRECT_RETIREMENT');
  trial.moveTo(33);
  window.createPlatformChangeSet({ phase: 'retire' });
  window.executePlatformChangeSet({ phase: 'retire' });
  trial.moveTo(35);
  window.confirmPlatformStage({ phase: 'retire' });
  trial.moveTo(36);
  const beforeFinal = trial.calls.filter(call => call.service === 'rds').length;
  assert.equal((await window.collectFeeStop()).state, 'WAIT_EXACT_ENI_RELEASE');
  assert.equal(trial.calls.filter(call => call.service === 'rds').length, beforeFinal);
  const eniReleaseEvidence = { ...receipt('external ENI exact ID absence', 36), trialScopeSha256: window.scopeSha256,
    approvedSourceScopeSha256: supplementalSources.albEni, approvalSha256: sha256('approved synthetic ENI observation'),
    edgeReadbackSha256: edge.readbackSha256, source: 'approved-independent-eni-id-filter', operation: 'DescribeNetworkInterfaces',
    complete: true, returnedCount: 0, filterIds: eniIds, includeManagedResources: true };
  const fee = await window.collectFeeStop({ eniReleaseEvidence });
  assert.equal(fee.state, 'INDEPENDENT_FEE_STOP_OBSERVED');
  assert.equal(fee.platformWithdrawn.remainingPublicIpv4, 0);
  assert.equal(fee.rdsReadback.errorCode, 'DBInstanceNotFound');
  const complete = window.renderRetirement({ drained });
  assert.equal(complete.status, 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE');
  assert.equal(complete.durableRetentionDeadline, at(36 + 24 * 60));
  const files = readdirSync(trial.evidenceDirectory);
  for (const suffix of ['.cloudshell-withdrawal.json', '.cell-and-exports.json', '.rds-before-disarm.json', '.rds-after-disarm.json',
    '.fee-stop-independent-readbacks.json', '.fee-stop.json']) assert.ok(files.some(file => file.endsWith(suffix)), suffix);
  assert.deepEqual(trial.calls.filter(call => call.action === 'list-imports').map(call => call.parameters.ExportName),
    originalExecution.otherWindowReads.find(read => read.action === 'ListImports').scope);
  assert.deepEqual(trial.calls.filter(call => call.parameters.StackName === originalExecution.stackBaseline.cell).map(call => call.action),
    ['describe-stacks', 'get-template', 'list-change-sets']);
  assert.deepEqual(trial.calls.filter(call => ['rds', 'elbv2', 'ec2'].includes(call.service)).map(call => call.action), [
    'describe-db-instances', 'describe-load-balancers', 'describe-network-interfaces', 'describe-security-groups',
    'describe-security-group-rules', 'describe-db-instances', 'describe-db-instances', 'describe-load-balancers',
    'describe-network-interfaces', 'describe-db-instances',
  ]);
  assert.deepEqual(window.usage().writes, { platformCreate: 3, platformExecute: 3, temporarySecurityGroup: 0 });
  assert.ok(window.usage().reads.window <= originalExecution.counts.standardWindowCliReads);
});

function manualCloudShellRequest(window, ownership) {
  const common = { account: profile.accountId, region: profile.region, vpcId, subnetId: shell.subnetId };
  const instance = { dbArn: dbInstanceArn, dbiResourceId };
  const operatorArn = profile.principalArn;
  const tcp = { protocol: 'tcp', fromPort: 5432, toPort: 5432 };
  const ledger = { ...receipt('no source attempts yet', 5), nextStage: 'create-source-group', nextOutcome: 'not-attempted',
    environmentCreates: 0, sessionsStarted: 0, databaseConnections: 0, adminDatabaseConnections: 0, ambiguities: 0 };
  const request = {
    operator: { ...receipt('onsite operator', 5), ...common, arn: operatorArn, userId: profile.principalUserId, consoleIdentityVerified: true,
      cloudShellLifecycleAllowed: true, managedEniCleanupAllowed: true, exactSecurityGroupChangesAllowed: true },
    subnet: { ...receipt('onsite subnet readback', 5), ...common, cidr: '172.31.16.0/20', routeAndAclUnchanged: true,
      ports5432AndReturnAllowed: true, nativeDnsSupportConfirmed: true },
    bootstrapAuthorization: { ...receipt('separate exact credential approval', 5), ...instance, trialScopeSha256: window.scopeSha256,
      operatorArn, creationSha256: ownership.readbackSha256, executionApprovalSha256: sha256('synthetic authorization'),
      approvedForBootstrap: true, adminDatabaseConnectionLimit: 1, administrator: bootstrap.administrator, database: bootstrap.controlDatabase,
      sqlSha256: bootstrap.sqlSha256, credentialMode: 'operator-approved-non-echo', credentialArn, credentialVersionId: 'a'.repeat(32) },
    ledger, probes: [],
  };
  return { request, start() {
    Object.assign(request, {
      sourceGroup: { ...receipt('CloudShell source group', 7), ...common, id: shell.sourceGroupId, name: shell.name, newForTrial: true,
        creationSha256: sha256('new source group'), ingress: [], egress: [{ id: 'sgr-45678901', ...tcp, destinationGroupId: targetGroupId }] },
      targetIngress: { ...receipt('CloudShell scoped ingress', 7), id: shell.targetIngressRuleId, state: 'confirmed', targetGroupId,
        sourceGroupId: shell.sourceGroupId, ...tcp, trialRuleCount: 1 },
      environment: { ...receipt('known CloudShell environment', 7), ...common, id: shell.environmentId, name: shell.name,
        operatorArn, state: 'available', securityGroupIds: [shell.sourceGroupId], eniId: shell.eniId },
      eni: { ...receipt('CloudShell managed ENI', 7), ...common, id: shell.eniId, environmentId: shell.environmentId,
        managedByCloudShell: true, securityGroupIds: [shell.sourceGroupId], privateIpv4: '172.31.21.11', publicIpv4: null },
      session: { ...receipt('bound CloudShell session', 7), id: shell.sessionId, environmentId: shell.environmentId,
        operatorArn, state: 'confirmed-active', resolvedHost: ownership.endpoint, nativePrivateDnsVerified: true },
    });
    Object.assign(ledger, { nextStage: 'bootstrap-synthetic-logins', environmentCreates: 1, sessionsStarted: 1 });
  }, afterBootstrap(bootstrapPlan) {
    ledger.adminDatabaseConnections = 1;
    request.bootstrapReadback = { ...bootstrapPlan.next, ...receipt('one bootstrap connection closed', 8),
      bindingSha256: bootstrapPlan.bindingSha256, administratorConnectionClosed: true, tlsVerified: true,
      outcome: 'confirmed-synthetic-logins', controlRole: bootstrap.controlRole, tenantDatabase: bootstrap.tenantDatabase,
      tenantRole: bootstrap.tenantRole, ownershipMarker: bootstrap.ownershipMarker, leastPrivilegeVerified: true };
    const login = { ...receipt('approved synthetic login', 8), ...instance, ready: true, leastPrivilegeVerified: true,
      approvedForProbe: true, syntheticOnly: true, approvalSha256: sha256('both probe roles only'),
      bootstrapReadbackSha256: request.bootstrapReadback.readbackSha256 };
    request.testLogins = { control: { ...login, database: bootstrap.controlDatabase, role: bootstrap.controlRole },
      tenant: { ...login, stableIdentityHash: bootstrap.stableIdentityHash, database: bootstrap.tenantDatabase, role: bootstrap.tenantRole } };
  } };
}

function manualZero(observation, seen, closed) {
  return { ...observation.receiptTarget, tlsVerified: true, inRecovery: false, statsVisible: true, readOnly: true, openClientSessions: 0,
    observedAt: at(seen), observerClosed: true, observerClosedAt: at(closed) };
}

async function exerciseManualRdsExit(t, { forwardProbeFailed = false } = {}) {
  const provider = collectorProvider({ manual: true });
  const trial = fixture(t, { supplemental: { verificationMode: 'manual-rds-handoff' }, onRequest: provider.request });
  const window = trial.open({ requireCollectedReadbacks: true });
  window.renderForward(pinnedInputs);
  window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  window.executePlatformChangeSet({ phase: 'forward' });
  trial.moveTo(2);
  const forward = window.confirmPlatformStage({ phase: 'forward' });
  trial.moveTo(4);
  const { ownership } = await window.collectForwardResources();
  window.checkSourceGroupBeforeCreation();
  trial.moveTo(5);
  const source = manualCloudShellRequest(window, ownership);
  assert.equal(window.renderCloudShell(source.request).stage, 'create-source-group');
  trial.moveTo(7);
  source.start();
  const bootstrapPlan = window.renderCloudShell(source.request);
  assert.equal(bootstrapPlan.stage, 'bootstrap-synthetic-logins');
  trial.moveTo(8);
  source.afterBootstrap(bootstrapPlan);
  for (const [index, step] of ['control', 'tenant', 'cross-denial'].entries()) {
    trial.moveTo(9 + index);
    source.request.ledger.nextStage = `connect-${step}`;
    const probe = window.renderCloudShell(source.request);
    assert.equal(probe.stage, `connect-${step}`);
    const failed = forwardProbeFailed && step === 'control';
    source.request.probes.push({ ...probe.next, ...receipt(`manual ${step} probe`, 9 + index), bindingSha256: probe.bindingSha256,
      tlsVerified: !failed, outcome: failed ? 'connection-refused' : probe.next.expect,
      ...(!failed && { reportedDatabase: probe.next.database, reportedRole: probe.next.role }),
      ...(step === 'cross-denial' && { queryExecuted: false, sqlState: '42501' }) });
    source.request.ledger.databaseConnections++;
    if (failed) break;
  }
  const forwardReadback = window.renderCloudShell(source.request);
  if (forwardProbeFailed) {
    assert.equal(forwardReadback.status, 'STOP_CLOUDSHELL_DATABASE_PROOF_UNCONFIRMED');
    assert.equal(source.request.ledger.databaseConnections, 1);
  } else {
    assert.equal(forwardReadback.status, 'CLOUDSHELL_PRIVATE_DATABASE_PROOF_REVIEW');
    assert.deepEqual(forwardReadback.binding, bootstrapPlan.binding);
  }

  trial.moveTo(20);
  const withdrawalStart = window.beginWithdrawal();
  trial.moveTo(26);
  const { exportsUnused } = window.collectCellAndImports();
  assert.equal(exportsUnused.checkedExports.length, 17);
  trial.moveTo(27);
  const drained = { ...receipt('held trial drain', 27), ...withdrawalStart, platformTemplateSha256: forward.templateSha256,
    cellTemplateSha256: exportsUnused.cellTemplateSha256, newApprovalsBlocked: true,
    childrenRemaining: 0, ambiguitiesRemaining: 0, inFlightOperations: 0 };
  assert.throws(() => window.renderRetirement({ drained }), /COLLECTED_RETIREMENT_EVIDENCE/);
  const first = await window.prepareManualRdsObservation({ phase: 'before-disarm' });
  assert.equal(first.observedDeletionProtection, true);
  assert.equal(first.receiptTarget.sessionId, shell.sessionId);
  trial.moveTo(28);
  const firstReceipt = manualZero(first, 27, 28);
  await assert.rejects(window.collectRdsAvailability({ phase: 'before-disarm', manualReceipt: { ...firstReceipt, openClientSessions: 1 } }),
    /ZERO_CLIENT_SESSIONS/);
  await assert.rejects(window.collectRdsAvailability({ phase: 'before-disarm', manualReceipt: { ...firstReceipt, dbiResourceId: `db-${'B'.repeat(24)}` } }),
    /RECEIPT_BINDING/);
  assert.equal((await window.collectRdsAvailability({ phase: 'before-disarm', manualReceipt: firstReceipt })).deletionProtection, true);
  assert.equal(window.renderRetirement({ drained }).status, 'REVIEW_TRIAL_PLATFORM_DETACH_DISARM');
  trial.moveTo(29);
  window.createPlatformChangeSet({ phase: 'disarm' });
  window.executePlatformChangeSet({ phase: 'disarm' });
  trial.moveTo(31);
  window.confirmPlatformStage({ phase: 'disarm' });
  assert.equal(window.renderRetirement({ drained }).status, 'WAIT_TRIAL_RDS_DISARM_READBACK');
  trial.moveTo(32);
  const second = await window.prepareManualRdsObservation({ phase: 'after-disarm' });
  assert.equal(second.observedDeletionProtection, false);
  assert.equal(second.receiptTarget.sessionId, first.receiptTarget.sessionId);
  assert.equal(second.receiptTarget.sourceBindingSha256, first.receiptTarget.sourceBindingSha256);
  assert.match(second.receiptTarget.ingressReadbackSha256, /^[a-f0-9]{64}$/);
  trial.moveTo(33);
  const secondReceipt = manualZero(second, 32, 33);
  await assert.rejects(window.collectRdsAvailability({ phase: 'after-disarm', manualReceipt: { ...secondReceipt, observerClosed: false } }),
    /OBSERVER_CLOSURE/);
  assert.equal((await window.collectRdsAvailability({ phase: 'after-disarm', manualReceipt: secondReceipt })).deletionProtection, false);
  assert.equal(window.renderRetirement({ drained }).status, 'WAIT_TRIAL_CLOUDSHELL_WITHDRAWAL');
  trial.moveTo(38);
  const exitLedger = { ...receipt('exact source cleanup attempts', 37), trialScopeSha256: window.scopeSha256, sourceActionsClosed: true,
    ambiguities: 0, sourceGroupCreates: 1, targetIngressAuthorizations: 1, environmentCreates: 1, sessionsStarted: 1,
    databaseConnections: source.request.ledger.databaseConnections, adminDatabaseConnections: 1 };
  const withdrawal = { mode: 'complete', binding: bootstrapPlan.binding, attemptLedger: exitLedger, sourceCloseStartedAt: at(35) };
  assert.throws(() => window.collectSourceWithdrawal({ ...withdrawal, sourceCloseStartedAt: at(32) }), /SOURCE_CLEANUP_ORDER/);
  const withdrawn = window.collectSourceWithdrawal(withdrawal);
  assert.equal(withdrawn.sourceBindingSha256, first.receiptTarget.sourceBindingSha256);
  assert.equal(window.renderRetirement({ drained }).status, 'REVIEW_TRIAL_DIRECT_RETIREMENT');
  trial.moveTo(39);
  window.createPlatformChangeSet({ phase: 'retire' });
  window.executePlatformChangeSet({ phase: 'retire' });
  trial.moveTo(41);
  window.confirmPlatformStage({ phase: 'retire' });
  trial.moveTo(42);
  const feeStop = await window.collectFeeStop();
  assert.equal(feeStop.state, 'INDEPENDENT_FEE_STOP_OBSERVED');
  assert.equal(feeStop.rdsReadback.errorCode, 'DBInstanceNotFound');
  assert.equal(feeStop.platformWithdrawn.remainingPublicIpv4, 0);
  const completed = window.renderRetirement({ drained });
  assert.equal(completed.status, 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE');
  assert.equal(completed.durableRetentionDeadline, at(42 + 24 * 60));
  assert.equal(window.usage().reads.supplemental, 3);
  assert.equal(trial.calls.filter(call => call.action === 'lookup-events').length, 1);
  assert.equal(trial.calls.filter(call => call.parameters?.Filters?.[0]?.Name === 'network-interface-id').length, 1);
  assert.deepEqual(window.usage().writes, { platformCreate: 3, platformExecute: 3, temporarySecurityGroup: 0 });
  const files = readdirSync(trial.evidenceDirectory);
  for (const suffix of ['.manual-rds-before-disarm-receipt.json', '.manual-rds-after-disarm-receipt.json',
    '.supplemental-postDisarmIngress.attempt.json', '.supplemental-cloudShellExit.attempt.json', '.supplemental-albExactEniRelease.attempt.json',
    '.verified-source-lifecycle.json', '.verified-alb-original-eni-release.json', '.fee-stop.json']) {
    assert.ok(files.some(file => file.endsWith(suffix)), suffix);
  }
}

test('manual receipt workflow uses one CloudShell across disarm and exactly three supplemental reads before declaring fee stop',
  async t => exerciseManualRdsExit(t));

test('a failed forward probe leaves the known source available only for verified cleanup and retirement',
  async t => exerciseManualRdsExit(t, { forwardProbeFailed: true }));

function neverStartedWindowFixture(t, approval = {}, providerOptions = {}) {
  const provider = collectorProvider({ neverStarted: true, ...providerOptions });
  const trial = fixture(t, { supplemental: {
    verificationMode: 'manual-rds-handoff', executionPath: 'source-and-never-started/v1',
    sourceScopeSha256: { ...supplementalSources, sourceExecution: sha256('source execution operations'),
      neverStartedRetirement: sha256('neither source nor clients on early failure') },
  }, approval: { sourceExecutionAuthorized: true, neverStartedRetirementAuthorized: true, ...approval }, onRequest: provider.request });
  const sourcePorts = {
    callConsole: () => assert.fail('Unexpected CloudShell call'),
    callBootstrap: () => assert.fail('Unexpected bootstrap or credential value call'),
  };
  return { trial, start: () => trial.open({ requireCollectedReadbacks: true, sourcePorts }), provider };
}

test('a separately approved never-started path disarms and confirms fee stop with no Console or database session', async t => {
  const { trial, start, provider } = neverStartedWindowFixture(t);
  const window = start();
  window.renderForward(pinnedInputs);
  window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  window.executePlatformChangeSet({ phase: 'forward' });
  trial.moveTo(20);
  const withdrawalStart = window.beginWithdrawal();
  trial.moveTo(21);
  const forward = window.confirmPlatformStage({ phase: 'forward' });
  await window.collectForwardResources();
  trial.moveTo(22);
  const source = window.collectNeverStartedWithdrawal();
  assert.equal(source.environmentAbsent, true);
  const { exportsUnused } = window.collectCellAndImports();
  assert.equal(exportsUnused.checkedExports.length, 17);
  const drained = { ...receipt('never-started local drain', 22), ...withdrawalStart, platformTemplateSha256: forward.templateSha256,
    cellTemplateSha256: exportsUnused.cellTemplateSha256, newApprovalsBlocked: true,
    childrenRemaining: 0, ambiguitiesRemaining: 0, inFlightOperations: 0 };
  assert.throws(() => window.renderRetirement({ drained }), /COLLECTED_RETIREMENT_EVIDENCE/);
  await assert.rejects(window.prepareManualRdsObservation({ phase: 'before-disarm' }), /MANUAL_RDS_PREREQUISITES/);
  const before = await window.collectNoSourceRdsAvailability({ phase: 'before-disarm' });
  assert.equal(before.openDbConnections, 0);
  assert.equal(before.deletionProtection, true);
  assert.equal(window.renderRetirement({ drained }).status, 'REVIEW_TRIAL_PLATFORM_DETACH_DISARM');
  trial.moveTo(29);
  window.createPlatformChangeSet({ phase: 'disarm' });
  window.executePlatformChangeSet({ phase: 'disarm' });
  trial.moveTo(31);
  window.confirmPlatformStage({ phase: 'disarm' });
  assert.equal(window.renderRetirement({ drained }).status, 'WAIT_TRIAL_RDS_DISARM_READBACK');
  const after = await window.collectNoSourceRdsAvailability({ phase: 'after-disarm' });
  assert.equal(after.deletionProtection, false);
  assert.equal(after.openDbConnections, 0);
  assert.equal(window.renderRetirement({ drained }).status, 'REVIEW_TRIAL_DIRECT_RETIREMENT');
  trial.moveTo(39);
  window.createPlatformChangeSet({ phase: 'retire' });
  window.executePlatformChangeSet({ phase: 'retire' });
  trial.moveTo(41);
  window.confirmPlatformStage({ phase: 'retire' });
  const feeStop = await window.collectFeeStop();
  assert.equal(feeStop.state, 'INDEPENDENT_FEE_STOP_OBSERVED');
  assert.equal(feeStop.rdsReadback.errorCode, 'DBInstanceNotFound');
  assert.equal(feeStop.platformWithdrawn.remainingPublicIpv4, 0);
  assert.equal(window.renderRetirement({ drained }).status, 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE');
  const ledger = JSON.parse(readFileSync(path.join(trial.evidenceDirectory, 'trial-20261129-1100.never-started-source-ledger.json')));
  assert.equal(ledger.sourceActionsClosedAt, at(20));
  assert.equal(ledger.observedAt, at(22));
  for (const key of ['sourceGroupCreates', 'targetIngressAuthorizations', 'environmentCreates', 'sessionsStarted', 'databaseConnections',
    'adminDatabaseConnections', 'workloadStarts', 'ambiguities']) assert.equal(ledger[key], 0);
  assert.equal(window.usage().reads.ownership, 2);
  assert.equal(window.usage().reads.supplemental, 2);
  assert.deepEqual(window.usage().writes, { platformCreate: 3, platformExecute: 3, temporarySecurityGroup: 0 });
  assert.equal(trial.calls.filter(call => call.parameters.Filters?.some(filter => filter.Name === 'group-id' &&
    isDeepStrictEqual(filter.Values, baselineIngressGroups))).length, 2);
  assert.equal(trial.calls.some(call => ['cloudtrail', 'secretsmanager'].includes(call.service)), false);
});

test('a prepared trial requires separate no-source authority before a slot or provider call', t => {
  const { trial, start } = neverStartedWindowFixture(t, { neverStartedRetirementAuthorized: false });
  assert.throws(start, /SOURCE_EXECUTION_TRANSPORT_OR_APPROVAL/);
  assert.deepEqual(trial.calls, []);
  assert.deepEqual(readdirSync(trial.evidenceDirectory), []);
});

test('a recorded source creation excludes the never-started retirement branch', async t => {
  const { trial, start, provider } = neverStartedWindowFixture(t);
  const window = start();
  window.renderForward(pinnedInputs);
  window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  window.executePlatformChangeSet({ phase: 'forward' });
  trial.moveTo(2);
  window.confirmPlatformStage({ phase: 'forward' });
  trial.moveTo(4);
  const { ownership } = await window.collectForwardResources();
  window.checkSourceGroupBeforeCreation();
  trial.moveTo(5);
  const version = await window.readBootstrapVersion();
  assert.equal(version.credentialVersionId, 'a'.repeat(32));
  const source = manualCloudShellRequest(window, ownership);
  assert.equal((await window.executeSourceForward(source.request)).sourceGroupId, shell.sourceGroupId);
  assert.equal(window.sourceUsage().mutationAttempts, 1);
  trial.moveTo(20);
  window.beginWithdrawal();
  trial.moveTo(21);
  const beforeCalls = trial.calls.length;
  assert.throws(() => window.collectNeverStartedWithdrawal(), /NO_SOURCE_WITHDRAWAL_PREREQUISITES/);
  assert.equal(trial.calls.length, beforeCalls);
  await assert.rejects(window.collectNoSourceRdsAvailability({ phase: 'before-disarm' }), /NO_SOURCE_RDS_PREREQUISITES/);
});

test('a failed Secret metadata read does not establish or obscure a source write', async t => {
  const { trial, start, provider } = neverStartedWindowFixture(t, {}, { secretMetadataFailed: true });
  const window = start();
  window.renderForward(pinnedInputs);
  window.createPlatformChangeSet({ phase: 'forward', baseline: provider.originalStack });
  window.executePlatformChangeSet({ phase: 'forward' });
  trial.moveTo(2);
  window.confirmPlatformStage({ phase: 'forward' });
  trial.moveTo(5);
  await window.collectForwardResources();
  await assert.rejects(window.readBootstrapVersion(), /T42_TRIAL_SOURCE_EXECUTION_OUTCOME_UNKNOWN/);
  assert.equal(window.sourceUsage().mutationAttempts, 0);
  assert.equal(window.sourceUsage().uncertainMutation, false);
  trial.moveTo(20);
  window.beginWithdrawal();
  trial.moveTo(21);
  assert.equal(window.collectNeverStartedWithdrawal().environmentAbsent, true);
  window.collectCellAndImports();
  assert.equal((await window.collectNoSourceRdsAvailability({ phase: 'before-disarm' })).openDbConnections, 0);
});
