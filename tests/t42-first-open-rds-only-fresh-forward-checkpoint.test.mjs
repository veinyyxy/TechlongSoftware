import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { firstOpenRdsOnlyResumedForward, isFirstOpenRdsOnlyFreshForwardCheckpoint,
  restoreFirstOpenRdsOnlyFreshForwardCheckpoint } from '../ops/aws-sandbox/first-open-rds-only-fresh-forward-checkpoint.mjs';

const directory = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness';
const root = new URL('../', import.meta.url);
const readArtifact = file => readFileSync(new URL(file, root));
const json = suffix => JSON.parse(readArtifact(directory + stem + suffix));
const claim = json('.field.attempt.json');
const authorityManifest = json('.review.pending.json');
const manifest = JSON.parse(readArtifact(authorityManifest.binds.selectors.file));
const scope = { ...claim, manifest, authorityManifest,
  window: Object.fromEntries(Object.entries(claim.dueUtc).map(([key, iso]) => [key, Date.parse(iso)])) };
const ledgers = ['.field.events.ndjson', '.field.continuation.events.ndjson', '.field.source-continuation.events.ndjson'].flatMap(suffix =>
  readArtifact(directory + stem + suffix).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)));
const listAttemptNames = ledgers.filter(({ state, namespace }) => state === 'REQUEST_CLAIMED' && namespace === 'aws')
  .map(({ key, ordinal }) => stem + '.field.aws-' + key + '-' + ordinal + '.attempt.json');
const now = Date.parse('2026-12-01T04:49:00.000Z');
const args = { scope, readArtifact, listAttemptNames, now };

test('retains only the live executed change set and salvages the unclaimed seventh bounded poll', () => {
  const result = restoreFirstOpenRdsOnlyFreshForwardCheckpoint(args);
  assert.equal(isFirstOpenRdsOnlyFreshForwardCheckpoint(result, scope), true);
  assert.equal(firstOpenRdsOnlyResumedForward(result, scope), result);
  assert.equal(firstOpenRdsOnlyResumedForward(result, { ...scope }), undefined);
  assert.equal(firstOpenRdsOnlyResumedForward({ ...result }, scope), undefined);
  assert.equal(result.sourceCheckpoint.attempts.length, 34);
  assert.equal(result.attempts.length, 49);
  assert.deepEqual(result.attempts.filter(row => row.isWrite).map(row => row.key),
    ['source-create', 'source-revoke-ipv4-default', 'forward-create', 'forward-execute']);
  assert.equal(result.lastPoll.ordinal, 6);
  assert.equal(result.lastPoll.state, 'PENDING');
  assert.equal(result.authRenewals.length, 3);
  assert.equal(result.actualRequests.remainingReads, 109);
  assert.equal(result.actualRequests.remainingWrites, 8);
  assert.equal(result.bindings.forwardChangeSetArn, result.changeSetArn);
  assert.equal(result.sourceBinding.eniId, result.bindings.sourceManagedEniId);
  assert.equal(result.forwardExecuteAcknowledgedAt, Date.parse('2026-12-01T04:40:03.133Z'));
});

test('rejects any new or missing provider claim, archived proof edits and the original freeze boundary', () => {
  assert.throws(() => restoreFirstOpenRdsOnlyFreshForwardCheckpoint({ ...args,
    listAttemptNames: [...listAttemptNames, stem + '.field.aws-forward-execute-poll-7.attempt.json'] }), /ATTEMPT_INVENTORY/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshForwardCheckpoint({ ...args,
    listAttemptNames: listAttemptNames.slice(0, -1) }), /ATTEMPT_INVENTORY/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshForwardCheckpoint({ ...args, readArtifact: file =>
    file.endsWith('.source-continuation.events.ndjson') ? Buffer.from('{}') : readArtifact(file) }), /ARTIFACT_DIGEST/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshForwardCheckpoint({ ...args,
    now: scope.window.forwardFreezeBy }), /SCOPE_OR_CLOCK/);
});
