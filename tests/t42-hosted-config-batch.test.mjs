import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { firstOpenInstallBucketTargets } from '../ops/aws-sandbox/first-open-install-bucket-executor.ts';
import { buildArchiveOnlyT42HostedConfigScope, buildReplacementT42HostedConfigScope, buildT42HostedConfigScope,
  sha256, t42ConfigWindow } from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-scope.mjs';
import { bindT42ConfigApproval, runT42HostedConfigBatch } from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-runner.mjs';
import { renderT42HostedConfigBucketApply } from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-bucket.mjs';

const scope = await buildT42HostedConfigScope();
const scopeSha256 = sha256(`${JSON.stringify(scope, null, 2)}\n`);
const approval = { schema: 'techlong/t42-hosted-config-and-private-archive-approval/v1', decision: 'USER_APPROVED', scopeSha256,
  phases: ['configure', 'stage', 'retire'], approvedAtUtc: '2026-11-28T02:10:00.000Z', budgetUsdTotal: 5, retireByUtc: scope.archive.retireByUtc };
const approvalSha256 = sha256(JSON.stringify(approval));
const at = phase => Date.parse(scope.phases[phase].opensAtUtc) + 1000;
const httpOK = data => ({ $metadata: { httpStatusCode: 200 }, ...data });
const identity = httpOK({ Account: scope.awsSource.accountId, Arn: scope.awsSource.principalArn, UserId: scope.awsSource.principalUserId });

function harness(phase, options = {}) {
  const events = [], requests = [], receipts = [];
  const execute = overrides => runT42HostedConfigBatch({ scope, scopeSha256, approval, approvalSha256, phase,
    now: () => at(phase), claim: async evidence => events.push(evidence), record: async evidence => events.push(evidence),
    persist: async receipt => receipts.push(receipt),
    openPorts: async () => {
      events.push({ state: 'PORTS_OPENED' });
      return {
        aws: async (service, operation, input) => {
          requests.push([service, operation, input]);
          return operation === 'GetCallerIdentity' ? identity : options.aws?.(service, operation, input);
        },
        github: async request => {
          requests.push(['github', request.method, request.path]);
          return options.github?.(request);
        },
      };
    }, ...overrides });
  return { events, requests, receipts, execute };
}

test('scope binds real caller and initial CI, retains original request caps, and retires staged inputs in less than 24 hours', async () => {
  assert.deepEqual(scope.providerMaximum, { aws: 42, github: 8 });
  assert.deepEqual(Object.values(scope.phases).map(phase => phase.maximum), [{ aws: 30, github: 8 }, { aws: 8, github: 0 }, { aws: 4, github: 0 }]);
  assert.equal(scope.source.ci.id, 46093466370);
  assert.equal(scope.source.ci.attempt, 1);
  assert.ok(Object.values(scope.source.workflowSources).every(row => row.callerCommit === scope.source.B && row.reusableCommit === scope.source.A));
  assert.equal(scope.archive.bytes, 378_564_677);
  assert.equal(scope.archive.maxPossibleArchiveLifetimeMs, (23 * 60 + 38) * 60_000);
  assert.equal(scope.timezone, 'America/Winnipeg');
  assert.equal(t42ConfigWindow(scope.phases.configure, at('configure')), 'OPEN');
  assert.equal(t42ConfigWindow(scope.phases.configure, Date.parse(scope.phases.configure.latestStartAtUtc) + 1), 'WINDOW_MISSED');
  await assert.rejects(buildT42HostedConfigScope(async path => path.pathname.endsWith('push.actual.json') ? Buffer.from('{}') : readFile(path)), /BASIS_DIGEST/);
});

test('pending, expired, or already claimed batch does not access provider or credentials', async () => {
  const run = harness('configure');
  await assert.rejects(run.execute({ approval: scope }), /APPROVAL/);
  await assert.rejects(run.execute({ now: () => Date.parse(scope.phases.configure.latestStartAtUtc) + 1 }), /WINDOW/);
  await assert.rejects(run.execute({ assertUnclaimed: async () => { throw Error('already claimed'); } }), /already claimed/);
  assert.deepEqual([run.requests.length, run.receipts.length, run.events.length], [0, 0, 0]);
});

test('replacement windows retain operations and the cleanup cutoff while rejecting the previous approval', async () => {
  const replacement = await buildReplacementT42HostedConfigScope();
  const digest = sha256(`${JSON.stringify(replacement, null, 2)}\n`);
  assert.equal(replacement.replacement.replacesScopeSha256, scopeSha256);
  assert.deepEqual(replacement.providerMaximum, scope.providerMaximum);
  assert.deepEqual(replacement.source, scope.source);
  assert.deepEqual(replacement.phases.retire, scope.phases.retire);
  assert.equal(replacement.archive.retireByUtc, scope.archive.retireByUtc);
  for (const phase of ['configure', 'stage', 'retire']) {
    assert.deepEqual(replacement.phases[phase].aws, scope.phases[phase].aws);
    assert.deepEqual(replacement.phases[phase].github, scope.phases[phase].github);
  }
  assert.ok(Date.parse(replacement.replacement.sourceLoginExpiresAtUtc) > Date.parse(replacement.phases.configure.closesAtUtc));
  const now = Date.parse(replacement.phases.configure.opensAtUtc);
  assert.throws(() => bindT42ConfigApproval({ scope: replacement, scopeSha256: digest, approval, phase: 'configure', now }), /APPROVAL/);
});

async function archiveOnlyInputs() {
  const archiveScope = await buildArchiveOnlyT42HostedConfigScope();
  const scopeSha256 = sha256(`${JSON.stringify(archiveScope, null, 2)}\n`);
  const directory = '../outputs/t42-sandbox-release-rehearsal-20261127/';
  const previous = await readFile(new URL(directory + archiveScope.priorConfiguration.receiptFile, import.meta.url));
  const nextApproval = { ...approval, scopeSha256, phases: ['stage', 'retire'], approvedAtUtc: '2026-11-28T02:49:00.000Z' };
  return { scope: archiveScope, scopeSha256, approval: nextApproval, approvalSha256: sha256(JSON.stringify(nextApproval)),
    prior: JSON.parse(previous), priorSha256: sha256(previous) };
}

test('archive-only scope verifies the immutable live predecessor and preserves targets, caps and cleanup deadline', async () => {
  const inputs = await archiveOnlyInputs();
  const archiveScope = inputs.scope;
  assert.deepEqual(Object.keys(archiveScope.phases), ['stage', 'retire']);
  assert.deepEqual(archiveScope.providerMaximum, { aws: 12, github: 0 });
  assert.equal(inputs.priorSha256, archiveScope.priorConfiguredActualSha256);
  assert.notEqual(inputs.prior.scopeSha256, inputs.scopeSha256);
  assert.equal(archiveScope.archive.retireByUtc, scope.archive.retireByUtc);
  assert.deepEqual(archiveScope.phases.stage.aws, scope.phases.stage.aws);
  assert.deepEqual(archiveScope.phases.retire.aws, scope.phases.retire.aws);
  const now = Date.parse(archiveScope.phases.stage.opensAtUtc);
  assert.throws(() => bindT42ConfigApproval({ ...inputs, phase: 'configure', now }), /PHASE/);
  assert.throws(() => bindT42ConfigApproval({ ...inputs, approval, phase: 'stage', now }), /APPROVAL/);
  await assert.rejects(buildArchiveOnlyT42HostedConfigScope(async path => path.pathname.endsWith('stage-window-missed.json') ? Buffer.from('{}') : readFile(path)), /ARCHIVE_ONLY_BASIS/);
});

test('archive-only stage reserves exactly 12 minutes within its launch interval after loading a covered window', async () => {
  const inputs = await archiveOnlyInputs();
  const latestStart = Date.parse(inputs.scope.phases.stage.latestStartAtUtc);
  const now = latestStart - 6 * 60_000;
  const run = harness('stage');
  const windowSeen = [];
  const call = (overrides = {}) => run.execute({ ...inputs, now: () => now, openPorts: async ({ closes }) => {
    windowSeen.push(closes);
    return { aws: async () => httpOK({ Account: 'other' }) };
  }, ...overrides });
  await assert.rejects(call({ priorSha256: '0'.repeat(64) }), /CARRIED_CONFIGURATION/);
  await assert.rejects(call({ now: () => latestStart + 1 }), /WINDOW/);
  assert.deepEqual(windowSeen, []);
  assert.equal(run.events.length, 0);
  await assert.rejects(call({ openPorts: async () => { throw Error('no covered Source'); } }), /no covered Source/);
  assert.equal(run.events.length, 0);
  const receipt = await call();
  assert.deepEqual(windowSeen, [now + 720_000]);
  assert.deepEqual(receipt.effectiveWindow, { opensAtUtc: new Date(now).toISOString(), closesAtUtc: new Date(now + 720_000).toISOString() });
  assert.deepEqual(run.events[0].effectiveWindow, receipt.effectiveWindow);
  assert.equal(receipt.result.stopCode, 'T42_HOSTED_CONFIG_AWS_ACTOR');
});

test('morning cleanup uses the existing claim namespace and exact versions with an eight-minute deadline', async () => {
  const inputs = await archiveOnlyInputs();
  const base = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/', import.meta.url);
  const [stageFile, approvedFile] = await Promise.all([
    readFile(new URL(`hosted-config-stage.${inputs.scopeSha256}.actual.json`, base)),
    readFile(new URL('hosted-configuration-handoff-archive-only.approved.json', base)),
  ]);
  const prior = JSON.parse(stageFile), oldApproval = JSON.parse(approvedFile);
  const retirementWindow = { opensAtUtc: '2026-11-28T14:00:00.000Z', latestStartAtUtc: '2026-11-28T14:52:00.000Z',
    closesAtUtc: '2026-11-28T15:00:00.000Z' };
  const now = Date.parse('2026-11-28T14:20:00.000Z');
  const consumers = { scopeSha256: inputs.scopeSha256, stagedReceiptSha256: prior.result.receiptSha256,
    observedAtUtc: '2026-11-28T14:19:59.000Z', noActiveConsumers: true, noUnknownConsumers: true, noWritesInFlight: true,
    readbackSha256: 'e'.repeat(64) };
  const transferred = { ...inputs, prior, approval: oldApproval, approvalSha256: sha256(approvedFile), consumers,
    retirementWindow, retirementApprovalSha256: 'f'.repeat(64), now: () => now };
  const run = harness('retire', { aws: (_service, op, input) => op === 'DeleteObject'
    ? { $metadata: { httpStatusCode: 204 }, VersionId: input.VersionId }
    : httpOK({ Name: input.Bucket, Prefix: input.Prefix, MaxKeys: 1, IsTruncated: false }) });

  await assert.rejects(run.execute({ ...transferred, retirementWindow: undefined }), /RETIREMENT_RESCHEDULE/);
  await assert.rejects(run.execute({ ...transferred, retirementApprovalSha256: sha256(approvedFile) }), /RETIREMENT_APPROVAL_DIGEST/);
  await assert.rejects(run.execute({ ...transferred, now: () => Date.parse(inputs.scope.phases.retire.opensAtUtc) }), /WINDOW/);
  await assert.rejects(run.execute({ ...transferred, now: () => Date.parse(retirementWindow.latestStartAtUtc) + 1 }), /WINDOW/);
  await assert.rejects(run.execute({ ...transferred, consumers: { ...consumers, observedAtUtc: '2026-11-28T13:59:59.999Z' } }), /RETIRE_CLOSURE_PROOF/);
  assert.equal(run.requests.length, 0);
  const result = await run.execute(transferred);
  assert.equal(result.result.status, 'ARCHIVES_RETIRED_INDEPENDENTLY_CONFIRMED');
  assert.deepEqual(result.effectiveWindow, { opensAtUtc: new Date(now).toISOString(), closesAtUtc: new Date(now + 480_000).toISOString() });
  assert.equal(result.retirementApprovalSha256, transferred.retirementApprovalSha256);
  assert.deepEqual(run.requests.map(request => request[1]), ['GetCallerIdentity', 'DeleteObject', 'DeleteObject', 'ListObjectVersions']);
  assert.deepEqual(run.requests.slice(1, 3).map(([, , input]) => [input.Key, input.VersionId]), prior.result.versions.map(v => [v.key, v.versionId]));
  assert.equal(run.events[2].scopeSha256, inputs.scopeSha256);
});

test('live ref drift stops before a role, environment or bucket write', async () => {
  const run = harness('configure', { github: ({ path }) => ({ status: 200, body: path === '/user' ?
    scope.source.actor : { ref: scope.source.ref, object: { type: 'commit', sha: '0'.repeat(40) } } }) });
  const receipt = await run.execute();
  assert.equal(receipt.result.stopCode, 'T42_HOSTED_CONFIG_MAIN_DRIFT');
  assert.deepEqual(run.requests.map(request => request.slice(0, 2)), [['sts', 'GetCallerIdentity'], ['github', 'GET'], ['github', 'GET']]);
  assert.equal(run.events[0].state, 'PORTS_OPENED');
  assert.equal(run.events[2].state, 'ONE_SHOT_CLAIMED');
});

function configured() {
  const digest = scope.configuration.bucket.candidateBucketPolicyCanonicalSha256;
  return { phase: 'configure', scopeSha256, approvalSha256, finishedAtUtc: scope.phases.configure.closesAtUtc,
    result: { status: 'CONFIGURATION_INDEPENDENTLY_VERIFIED', sourceSha: scope.source.B, authority: { phase: 'VERIFIED' }, bucket: { policySha256: digest } } };
}

test('handoff requires a verified configuration and current bucket versioning before archive access', async () => {
  const run = harness('stage', { aws: () => httpOK({ Policy: JSON.stringify({ Statement: [] }) }) });
  const incomplete = configured();
  incomplete.result.bucket = { policySha256: '0'.repeat(64) };
  await assert.rejects(run.execute({ prior: incomplete }), /STAGE_CONFIG_PROOF/);
  assert.equal(run.requests.length, 0);
  const receipt = await run.execute({ prior: configured() });
  assert.equal(receipt.result.stopCode, 'T42_HOSTED_CONFIG_POLICY_DRIFT');
  assert.deepEqual(run.requests.map(request => request[1]), ['GetCallerIdentity', 'GetBucketPolicy']);

  const file = new URL('../.local-secrets/fc41597f-refresh-20261124-opening-v1/host-install-approval.json', import.meta.url);
  const fixture = JSON.parse(await readFile(file));
  const baseline = firstOpenInstallBucketTargets(fixture.sequence.bucket).protected;
  const candidate = renderT42HostedConfigBucketApply(JSON.stringify(baseline.template));
  const Policy = JSON.stringify(JSON.parse(candidate.body).Resources.EvidencePolicy.Properties.PolicyDocument);
  const suspended = harness('stage', { aws: (_service, operation) => httpOK(operation === 'GetBucketPolicy' ? { Policy } : { Status: 'Suspended' }) });
  const result = await suspended.execute({ prior: configured() });
  assert.equal(result.result.stopCode, 'T42_HOSTED_CONFIG_VERSIONING_DRIFT');
  assert.deepEqual(suspended.requests.map(request => request[1]), ['GetCallerIdentity', 'GetBucketPolicy', 'GetBucketVersioning']);
});

test('missing consumer closure or mismatched staging proof blocks cleanup before opening a provider connection', async () => {
  const run = harness('retire');
  const prior = { phase: 'stage', scopeSha256, approvalSha256, result: { status: 'ARCHIVES_STAGED', receiptSha256: 'a'.repeat(64) } };
  const consumers = { scopeSha256, stagedReceiptSha256: 'b'.repeat(64), noActiveConsumers: true, noUnknownConsumers: true, noWritesInFlight: true };
  await assert.rejects(run.execute({ prior, consumers }), /RETIRE_CLOSURE_PROOF/);
  await assert.rejects(run.execute({ prior, consumers: { ...consumers, stagedReceiptSha256: 'a'.repeat(64), noActiveConsumers: false } }), /RETIRE_CLOSURE_PROOF/);
  assert.equal(run.events.length, 0);
});
