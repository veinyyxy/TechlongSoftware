import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { t42PrivateEcrArtifactScope as archive } from '../ops/releases/first-open-ecr-private-artifacts.mjs';
import { t42RawEcrTargets } from '../ops/releases/first-open-ecr-raw-artifacts.mjs';
import { assembleT42HostedConfigConsumerProof } from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-consumer-proof.mjs';

const previousConfigure = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-configure.f4d1a36ec17efde3e6820393877b86434dcdf7b7a25bf7a7d438b8d96fa4db74.actual.json', import.meta.url);
const actualConfigure = { skip: !existsSync(previousConfigure) && 'actual local configure receipt is unavailable' };
const hash = input => createHash('sha256').update(input).digest('hex');
const encode = object => Buffer.from(`${JSON.stringify(object, null, 2)}\n`);
const operator = { principalArn: 'arn:aws:iam::402010193138:user/techlong-sandbox-dev', principalUserId: 'AIDA1234567890123456' };
const base = Date.parse('2026-11-28T02:40:00.000Z');
const when = offset => new Date(base + offset).toISOString();
const t = { stage: when(0), started: when(1), stageLatest: when(120_000), verifiedPut: when(20), finished: when(25), stageClose: when(840_000),
  open: when(3_600_000), sampled: when(3_600_100), attested: when(3_600_200), latest: when(3_720_000), close: when(4_200_000) };

function fixture({ originalWindow = { opensAtUtc: t.open, latestStartAtUtc: t.latest, closesAtUtc: t.close },
  sampled = t.sampled, attested = t.attested } = {}) {
  const configureBytes = readFileSync(previousConfigure), configuredReceiptSha256 = hash(configureBytes);
  const scopeBytes = encode({ executionKind: 'archive-only', priorConfiguredActualSha256: configuredReceiptSha256,
    archive: { bucket: archive.bucket, owner: archive.owner, retireByUtc: originalWindow.closesAtUtc }, awsSource: operator,
    phases: { stage: { opensAtUtc: t.stage, latestStartAtUtc: t.stageLatest, closesAtUtc: t.stageClose, runtimeMs: 720_000 },
      retire: originalWindow } });
  const scopeSha256 = hash(scopeBytes), approvalSha256 = 'a'.repeat(64);
  const versions = t42RawEcrTargets.map(target => ({ key: archive.keys[target.short], versionId: `fixture-version-${target.short}`,
    bytes: target.archiveBytes, sha256: target.archiveSHA, putObservedAtUtc: t.verifiedPut, verification: 'INDEPENDENTLY_CONFIRMED' }));
  const payload = { status: 'ARCHIVES_STAGED', scopeSha256, retireByUtc: originalWindow.closesAtUtc, versions, putAttempts: 2 };
  const receiptSha256 = hash(JSON.stringify(payload));
  const effectiveWindow = { opensAtUtc: t.stage, closesAtUtc: when(720_000) };
  const stage = { phase: 'stage', scopeSha256, approvalSha256, startedAtUtc: t.started, finishedAtUtc: t.finished,
    effectiveWindow, result: { ...payload, receiptSha256 }, attempted: { aws: { 'sts:GetCallerIdentity': 1, 's3:GetBucketPolicy': 1,
      's3:GetBucketVersioning': 1, 's3:ListObjectVersions': 1, 's3:PutObject': 2, 's3:HeadObject': 2 }, github: {} } };
  const rows = [{ phase: 'stage', state: 'ONE_SHOT_CLAIMED', scopeSha256, approvalSha256, startedAtUtc: t.started, effectiveWindow }];
  function timeline(operation, attempt = 1) {
    const request = { phase: 'stage', operation, attempt, observedAtUtc: t.verifiedPut };
    rows.push({ ...request, state: 'REQUEST_STARTED' }, { ...request, state: 'REQUEST_RETURNED', httpStatusCode: 200 });
  }
  const event = (state, operation, item, extra = {}) => ({ phase: 'stage', state, operation, key: item, ...extra });
  for (const operation of ['sts:GetCallerIdentity', 's3:GetBucketPolicy', 's3:GetBucketVersioning']) timeline(operation);
  rows.push(event('REQUEST_STARTED', 'ListObjectVersions', `${archive.prefix}/`));
  timeline('s3:ListObjectVersions');
  rows.push(event('RESPONSE_RECEIVED', 'ListObjectVersions', `${archive.prefix}/`, { httpStatusCode: 200 }));
  for (const [index, version] of versions.entries()) {
    rows.push(event('REQUEST_STARTED', 'PutObject', version.key));
    timeline('s3:PutObject', index + 1);
    rows.push({ phase: 'stage', state: 'PUT_VERSION_UNVERIFIED', ...version, verification: 'ACK_ONLY' },
      event('RESPONSE_RECEIVED', 'PutObject', version.key, { httpStatusCode: 200 }),
      event('REQUEST_STARTED', 'HeadObject', version.key, { VersionId: version.versionId }));
    timeline('s3:HeadObject', index + 1);
    rows.push(event('RESPONSE_RECEIVED', 'HeadObject', version.key, { VersionId: version.versionId, httpStatusCode: 200 }),
      { phase: 'stage', state: 'VERSION_CONFIRMED', ...version });
  }
  const audit = { schema: 'techlong/t42-archive-publication-observation/v1', scopeSha256, configuredReceiptSha256,
    stagedReceiptSha256: receiptSha256, observedThroughUtc: sampled, inventoryComplete: true, publicationApprovals: [],
    grantAttempts: [], dispatchAttempts: [], assumeAttempts: [], unknowns: [] };
  function args(extra = {}) {
    const stageBytes = encode(stage), stageJournalBytes = Buffer.from(`${rows.map(row => JSON.stringify(row)).join('\n')}\n`);
    const publicationAuditBytes = encode(audit);
    return { scopeBytes, scopeSha256, configureBytes, stageBytes, stageJournalBytes, publicationAuditBytes, now: Date.parse(attested),
      attestation: { schema: 'techlong/t42-archive-consumer-operator-attestation/v1', ...operator, observedAtUtc: attested,
        scopeSha256, configuredReceiptSha256, stageActualSha256: hash(stageBytes), stageJournalSha256: hash(stageJournalBytes),
        publicationAuditSha256: hash(publicationAuditBytes), noOutOfBandChanges: true, noOutOfBandUse: true,
        noUnknownActivity: true, archiveWriterClosed: true, ...extra } };
  }
  return { args, stage, rows, audit };
}

test('binds actual locked configure IDs and both confirmed versions into CLI-matching witness bytes', actualConfigure, () => {
  const input = fixture().args();
  const result = assembleT42HostedConfigConsumerProof(input);
  assert.deepEqual(JSON.parse(result.observationsBytes), result.observations);
  assert.deepEqual(JSON.parse(result.verifiedBytes), result.verified);
  assert.equal(result.verified.readbackSha256, hash(result.observationsBytes));
  assert.equal(result.verified.noActiveConsumers, true);
  assert.equal(result.verified.noWritesInFlight, true);
  assert.equal(result.observations.custodyRoleId, 'AROAV3GNMXTZGI4K2ZJQN');
  assert.equal(result.observations.qualification, 'known-local-control-audit-and-trusted-operator-attestation');
});

test('scope drift, configure byte changes and snapshots outside the approved start gate refuse evidence', actualConfigure, () => {
  const input = fixture().args();
  assert.throws(() => assembleT42HostedConfigConsumerProof({ ...input, scopeSha256: '9'.repeat(64) }), /_SCOPE/);
  assert.throws(() => assembleT42HostedConfigConsumerProof({ ...input, now: Date.parse(t.latest) + 1 }), /RETIRE_WINDOW/);
  assert.throws(() => assembleT42HostedConfigConsumerProof({ ...input, configureBytes: Buffer.concat([input.configureBytes, Buffer.from(' ')]) }), /CONFIGURED_RECEIPT/);
});

test('missing, unconfirmed, or wrong-version stage journal cannot be replaced by a claimed closure', actualConfigure, () => {
  const state = fixture();
  const confirmed = state.rows.find(row => row.state === 'VERSION_CONFIRMED');
  confirmed.versionId = 'substituted-version';
  assert.throws(() => assembleT42HostedConfigConsumerProof(state.args()), /VERSION_JOURNAL/);
  const missing = fixture();
  missing.rows.pop();
  assert.throws(() => assembleT42HostedConfigConsumerProof(missing.args()), /STAGE_SEQUENCE/);
  const unknown = fixture();
  unknown.rows.push({ phase: 'stage', state: 'REQUEST_ERROR' });
  assert.throws(() => assembleT42HostedConfigConsumerProof(unknown.args()), /JOURNAL_STATES/);
});

test('any approval, grant, dispatch, assumption, or unknown activity blocks this never-used path', actualConfigure, () => {
  for (const key of ['publicationApprovals', 'grantAttempts', 'dispatchAttempts', 'assumeAttempts', 'unknowns']) {
    const state = fixture();
    state.audit[key].push('possible-activity');
    assert.throws(() => assembleT42HostedConfigConsumerProof(state.args()), /PUBLICATION_ACTIVITY/);
  }
});

test('trusted current operator confirmation must match all file digests and explicitly close every external path', actualConfigure, () => {
  for (const bad of [{ noOutOfBandChanges: false }, { noOutOfBandUse: false }, { noUnknownActivity: false }, { archiveWriterClosed: false },
    { principalUserId: 'AIDA1234567890123457' }, { observedAtUtc: t.finished }, { stageJournalSha256: '9'.repeat(64) },
    { publicationAuditSha256: '9'.repeat(64) }]) {
    assert.throws(() => assembleT42HostedConfigConsumerProof(fixture().args(bad)), /OPERATOR_ATTESTATION/);
  }
});

const morning = { opensAtUtc: '2026-11-28T14:00:00.000Z', latestStartAtUtc: '2026-11-28T14:52:00.000Z', closesAtUtc: '2026-11-28T15:00:00.000Z' };
const evening = { opensAtUtc: '2026-11-29T01:57:00.000Z', latestStartAtUtc: '2026-11-29T02:03:00.000Z', closesAtUtc: '2026-11-29T02:10:00.000Z' };
const morningFixture = () => fixture({ originalWindow: evening, sampled: '2026-11-28T14:01:00.000Z', attested: '2026-11-28T14:02:00.000Z' });

test('the explicitly advanced start window preserves original scope and staged receipt hashes', actualConfigure, () => {
  const state = morningFixture();
  const input = state.args();
  assert.throws(() => assembleT42HostedConfigConsumerProof(input), /RETIRE_WINDOW/);
  const result = assembleT42HostedConfigConsumerProof({ ...input, retirementWindow: morning });
  assert.deepEqual(result.observations.retirementWindow, morning);
  assert.equal(result.verified.scopeSha256, input.scopeSha256);
  assert.equal(result.verified.stagedReceiptSha256, state.stage.result.receiptSha256);
  assert.equal(result.verified.readbackSha256, hash(result.observationsBytes));
  assert.equal(state.stage.result.retireByUtc, evening.closesAtUtc);
  assert.throws(() => assembleT42HostedConfigConsumerProof({ ...input, retirementWindow: morning, now: Date.parse(morning.latestStartAtUtc) + 1 }), /RETIRE_WINDOW/);
});

test('a later closure, early evidence, before-stage launch, or rewritten staging deadline cannot use the override', actualConfigure, () => {
  const state = morningFixture();
  const input = state.args();
  for (const retirementWindow of [null, { ...morning, closesAtUtc: evening.closesAtUtc }, { ...morning, unrelated: true }]) {
    assert.throws(() => assembleT42HostedConfigConsumerProof({ ...input, retirementWindow }), /RETIRE_OVERRIDE/);
  }
  const beforeStage = { opensAtUtc: '2026-11-28T02:35:00.000Z', latestStartAtUtc: '2026-11-28T02:38:00.000Z', closesAtUtc: '2026-11-28T02:46:00.000Z' };
  assert.throws(() => assembleT42HostedConfigConsumerProof({ ...input, retirementWindow: beforeStage,
    now: Date.parse(beforeStage.latestStartAtUtc) }), /RETIRE_OVERRIDE_BEFORE_STAGE/);
  state.audit.observedThroughUtc = '2026-11-28T13:59:59.000Z';
  assert.throws(() => assembleT42HostedConfigConsumerProof({ ...state.args(), retirementWindow: morning }), /PUBLICATION_ACTIVITY/);
  const rewritten = morningFixture();
  rewritten.stage.result.retireByUtc = morning.closesAtUtc;
  assert.throws(() => assembleT42HostedConfigConsumerProof({ ...rewritten.args(), retirementWindow: morning }), /STAGE_RECEIPT/);
});
