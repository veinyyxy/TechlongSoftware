import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { firstOpenRdsOnlyResumedSource, isFirstOpenRdsOnlyFreshSourceCheckpoint,
  restoreFirstOpenRdsOnlyFreshSourceCheckpoint } from '../ops/aws-sandbox/first-open-rds-only-fresh-source-checkpoint.mjs';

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
const ledgers = ['.field.events.ndjson', '.field.continuation.events.ndjson'].flatMap(suffix =>
  readArtifact(directory + stem + suffix).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)));
const listAttemptNames = ledgers.filter(({ state, namespace }) => state === 'REQUEST_CLAIMED' && namespace === 'aws')
  .map(({ key, ordinal }) => stem + '.field.aws-' + key + '-' + ordinal + '.attempt.json');
const now = Date.parse('2026-12-01T04:39:00.000Z');
const args = { scope, readArtifact, listAttemptNames, now };

test('restores exactly the live scope, readiness, isolated group, spent audit and native renewal chain', () => {
  const result = restoreFirstOpenRdsOnlyFreshSourceCheckpoint(args);
  assert.equal(isFirstOpenRdsOnlyFreshSourceCheckpoint(result, scope), true);
  assert.equal(firstOpenRdsOnlyResumedSource(result, scope), result);
  assert.equal(firstOpenRdsOnlyResumedSource(result, { ...scope }), undefined);
  assert.equal(firstOpenRdsOnlyResumedSource({ ...result }, scope), undefined);
  assert.equal(result.attempts.length, 34);
  assert.equal(result.preflight.checksPassed, 13);
  assert.equal(result.readiness.reads, 11);
  assert.equal(result.attempts.at(-1).key, 'source-cloudshell-audit');
  assert.deepEqual(result.attempts.filter(row => row.isWrite).map(row => row.key), ['source-create', 'source-revoke-ipv4-default']);
  assert.equal(result.actualRequests.remainingReads, 122);
  assert.equal(result.actualRequests.remainingWrites, 10);
  assert.equal(result.authRenewals.length, 2);
  assert.equal(result.sourcePreparation.isolatedReadback.ingressCount, 0);
  assert.equal(result.sourcePreparation.isolatedReadback.egressCount, 0);
  assert.equal(result.sourcePreparation.sourceGroupId, 'sg-0e8fe84390fae3288');
  assert.equal(result.browserReport.browser.environmentId, result.browserReport.browser.requestEnvironmentId);
});

test('rejects any new or missing provider attempt, changed readback evidence and a crossed original source cutoff', () => {
  assert.throws(() => restoreFirstOpenRdsOnlyFreshSourceCheckpoint({ ...args,
    listAttemptNames: [...listAttemptNames, stem + '.field.aws-source-eni-bound-1.attempt.json'] }), /ATTEMPT_INVENTORY/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshSourceCheckpoint({ ...args,
    listAttemptNames: listAttemptNames.slice(0, -1) }), /ATTEMPT_INVENTORY/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshSourceCheckpoint({ ...args, readArtifact: path =>
    path.endsWith('.continuation.result.json') ? Buffer.from('{}') : readArtifact(path) }), /ARTIFACT_DIGEST/);
  assert.throws(() => restoreFirstOpenRdsOnlyFreshSourceCheckpoint({ ...args,
    now: scope.window.sourceReadyBy }), /SCOPE_OR_CLOCK/);
});
