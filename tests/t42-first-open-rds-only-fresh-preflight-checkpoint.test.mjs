import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  firstOpenRdsOnlyResumedPreflight,
  isFirstOpenRdsOnlyFreshPreflightCheckpoint,
  restoreFirstOpenRdsOnlyFreshPreflightCheckpoint,
} from '../ops/aws-sandbox/first-open-rds-only-fresh-preflight-checkpoint.mjs';

const root = new URL('../', import.meta.url);
const folder = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness';
const readArtifact = file => readFileSync(new URL(file, root));
const claimPath = folder + stem + '.field.attempt.json';
const journalPath = folder + stem + '.field.events.ndjson';
const resultPath = folder + stem + '.field.result.json';
const claim = JSON.parse(readArtifact(claimPath));
const authorityManifest = JSON.parse(readArtifact(folder + stem + '.review.pending.json'));
const manifest = JSON.parse(readArtifact(authorityManifest.binds.selectors.file));
const scope = { ...claim, authorityManifest, manifest,
  window: Object.fromEntries(Object.entries(claim.dueUtc).map(([key, instant]) => [key, Date.parse(instant)])) };
const events = readArtifact(journalPath).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
const listAttemptNames = events.filter(event => event.state === 'REQUEST_CLAIMED')
  .map(event => stem + '.field.aws-' + event.key + '-' + event.ordinal + '.attempt.json');
const now = Date.parse('2026-12-01T04:24:00.000Z');
const args = { scope, readArtifact, listAttemptNames, now };

test('restores only the original confirmed 13 attempts before the first unclaimed scoped request', () => {
  const checkpoint = restoreFirstOpenRdsOnlyFreshPreflightCheckpoint(args);
  assert.equal(checkpoint.preflight.checksPassed, 13);
  assert.equal(checkpoint.preflight.snapshot.lastUpdatedAt, '2026-11-30T18:29:09.183Z');
  assert.equal(checkpoint.firstUnclaimedRead, 'vpcPrimaryCidr');
  assert.equal(checkpoint.windowKey, claim.windowKey);
  assert.equal(checkpoint.originalSourceReadyBy, scope.window.sourceReadyBy);
  assert.equal(checkpoint.attempts[0].key, 'identity');
  assert.equal(checkpoint.attempts.length, listAttemptNames.length);
  assert.ok(checkpoint.attempts.every(attempt => !attempt.isWrite));
  assert.equal(isFirstOpenRdsOnlyFreshPreflightCheckpoint(checkpoint, scope), true);
  assert.equal(firstOpenRdsOnlyResumedPreflight(checkpoint, scope), checkpoint);
  assert.equal(firstOpenRdsOnlyResumedPreflight(checkpoint, { ...scope }), undefined);
  assert.equal(firstOpenRdsOnlyResumedPreflight({ ...checkpoint }, scope), undefined);
});

test('additional claims, omissions, a different approval and original cutoff crossing all prevent restoration', () => {
  assert.throws(() => restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ ...args,
    listAttemptNames: [...listAttemptNames, stem + '.field.aws-vpcPrimaryCidr-1.attempt.json'] }), /ATTEMPT_FILE_INVENTORY/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ ...args,
    listAttemptNames: listAttemptNames.slice(1) }), /ATTEMPT_FILE_INVENTORY/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ ...args,
    scope: { ...scope, approvalSha256: 'b'.repeat(64) } }), /ORIGINAL_SLOT/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ ...args,
    now: scope.window.sourceReadyBy }), /SCOPE_OR_CLOCK/);
});

test('changing immutable checkpoint evidence or a per-request claim invalidates restoration', () => {
  for (const path of [claimPath, journalPath, resultPath]) {
    assert.throws(() => restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ ...args,
      readArtifact: file => file === path ? Buffer.from('changed\n') : readArtifact(file) }), /ARTIFACT_DIGEST/);
  }
  const first = folder + listAttemptNames[0];
  assert.throws(() => restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ ...args, readArtifact: file => file === first
    ? Buffer.from(JSON.stringify({ ...JSON.parse(readArtifact(file)), attemptedAtUtc: '2026-12-01T04:21:00.000Z' }))
    : readArtifact(file) }), /ATTEMPT_OR_OBSERVATION/);
});
