import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { firstOpenRdsOnlyResumedDrain, isFirstOpenRdsOnlyFreshDrainCheckpoint,
  isFirstOpenRdsOnlyFreshDrainHistory, projectFirstOpenRdsOnlyFreshDrainHistory,
  restoreFirstOpenRdsOnlyFreshDrainCheckpoint } from '../ops/aws-sandbox/first-open-rds-only-fresh-drain-checkpoint.mjs';
import { isFirstOpenRdsOnlyFreshForwardCheckpoint } from '../ops/aws-sandbox/first-open-rds-only-fresh-forward-checkpoint.mjs';
import { isFirstOpenRdsOnlyFreshSourceCheckpoint } from '../ops/aws-sandbox/first-open-rds-only-fresh-source-checkpoint.mjs';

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
const ledgers = ['.field.events.ndjson', '.field.continuation.events.ndjson', '.field.source-continuation.events.ndjson',
  '.field.forward-continuation.events.ndjson'].flatMap(suffix =>
  readArtifact(directory + stem + suffix).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)));
const listAttemptNames = ledgers.filter(({ state, namespace }) => state === 'REQUEST_CLAIMED' && namespace === 'aws')
  .map(({ key, ordinal }) => stem + '.field.aws-' + key + '-' + ordinal + '.attempt.json');
const now = Date.parse('2026-12-01T05:12:00.000Z');
const args = { scope, readArtifact, listAttemptNames, now };

test('restores the protected target, exact installed proof and original budgets while remaining held', () => {
  const result = restoreFirstOpenRdsOnlyFreshDrainCheckpoint(args);
  assert.equal(isFirstOpenRdsOnlyFreshDrainCheckpoint(result, scope), true);
  assert.equal(firstOpenRdsOnlyResumedDrain(result, scope), result);
  assert.equal(firstOpenRdsOnlyResumedDrain(result, { ...scope }), undefined);
  assert.equal(firstOpenRdsOnlyResumedDrain({ ...result }, scope), undefined);
  assert.equal(result.attempts.length, 63);
  assert.equal(result.authRenewals.length, 4);
  assert.equal(result.actualRequests.remainingReads, 97);
  assert.equal(result.actualRequests.remainingWrites, 6);
  assert.equal(result.actualRequests.byKey['target-ingress'], 2);
  assert.equal(result.target.targetGroupId, result.bindings.targetRdsGroupId);
  assert.equal(result.target.deletionProtection, true);
  assert.equal(result.installationReceipt.stackStatus, 'UPDATE_COMPLETE');
  assert.equal(result.bindings.exactTemporaryRdsIngressRuleId, undefined);
  assert.equal(result.classificationBefore.otherClientSessions, 2);
  assert.equal(result.usedSupplementBeforeTlsAttempts, 1);
  assert.equal(result.clientZeroConfirmed, false);
});

test('rejects additional operations, changed supplement authority and the original before-drain cutoff', () => {
  assert.throws(() => restoreFirstOpenRdsOnlyFreshDrainCheckpoint({ ...args,
    listAttemptNames: [...listAttemptNames, stem + '.field.aws-target-ingress-3.attempt.json'] }), /ATTEMPT_INVENTORY/);
  for (const suffix of ['.drain-classification.supplement.approved.json', '.drain-classification.before.json', '.forward-continuation.events.ndjson']) {
    assert.throws(() => restoreFirstOpenRdsOnlyFreshDrainCheckpoint({ ...args,
      readArtifact: file => file.endsWith(suffix) ? Buffer.from('{}') : readArtifact(file) }), /ARTIFACT_DIGEST/);
  }
  assert.throws(() => restoreFirstOpenRdsOnlyFreshDrainCheckpoint({ ...args,
    now: scope.window.retirementSubmitBy - 27 * 60_000 }), /SUPPLEMENT_AUTHORITY/);
});

test('after the original cutoff, archived facts can be read without recovering any old execution authority', () => {
  const now = Date.parse('2026-12-01T05:30:00.000Z');
  const history = projectFirstOpenRdsOnlyFreshDrainHistory({ ...args, now });
  assert.equal(isFirstOpenRdsOnlyFreshDrainHistory(history), true);
  assert.equal(isFirstOpenRdsOnlyFreshDrainHistory({ ...history }), false);
  assert.equal(isFirstOpenRdsOnlyFreshDrainCheckpoint(history, scope), false);
  assert.equal(isFirstOpenRdsOnlyFreshForwardCheckpoint(history.forwardCheckpoint, scope), false);
  assert.equal(isFirstOpenRdsOnlyFreshSourceCheckpoint(history.sourceCheckpoint, scope), false);
  assert.equal(history.eligibleForExecution, false);
  assert.equal(history.expiredWitness.peerProofReceived, false);
  assert.equal(history.attempts.length, 63);
  assert.equal(history.target.deletionProtection, true);
  assert.equal(history.clientZeroConfirmed, false);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshDrainCheckpoint({ ...args, now }), /SUPPLEMENT_AUTHORITY/);
  assert.throws(() => projectFirstOpenRdsOnlyFreshDrainHistory(args), /HISTORY_CUTOFF/);
  assert.throws(() => projectFirstOpenRdsOnlyFreshDrainHistory({ ...args, now,
    readArtifact: file => file.endsWith('.drain-cutoff.result.json') ? Buffer.from('{}') : readArtifact(file) }), /ARTIFACT_DIGEST/);
});
