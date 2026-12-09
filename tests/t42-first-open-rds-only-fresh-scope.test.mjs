import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  assertFirstOpenRdsOnlyFreshPaidForward,
  bindFirstOpenRdsOnlyFreshScope,
  firstOpenRdsOnlyFreshReviewSha256,
  isFirstOpenRdsOnlyFreshScope,
  verifyFirstOpenRdsOnlyFreshApproval,
} from '../ops/aws-sandbox/first-open-rds-only-fresh-scope.mjs';

const root = new URL('../', import.meta.url);
const dir = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const file = dir + 't42-rds-private-verification-same-name-fresh-readiness.review.pending.json';
const readArtifact = path => readFileSync(new URL(path, root));
const reviewBytes = readArtifact(file);
const review = JSON.parse(reviewBytes);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value));
const approvalAt = '2026-11-30T23:16:17.202-05:00';
const observedAt = '2026-11-30T23:17:05.456-05:00';
const openedAt = '2026-11-30T23:18:01.001-05:00';
const now = Date.parse(openedAt);
const scopeSha256 = firstOpenRdsOnlyFreshReviewSha256;
const { account, region, consolePrincipalArn } = review.identity;

function fixture({ approvalFields, consoleFields, actorFields } = {}) {
  const approvalBytes = encode({ schema: 'techlong/t42-rds-only-same-name-fresh-readiness-approval/v1', scopeSha256,
    observedAtLocal: approvalAt, confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true,
    ...approvalFields });
  const consoleReceiptBytes = encode({ schema: 'techlong/t42-rds-only-same-name-console-ready/v1', scopeSha256,
    userConfirmed: true, namesakeAbsent: true, networkPreserved: true, account, region, principalArn: consolePrincipalArn,
    observedAtLocal: observedAt, cloudShellName: review.resources.cloudShellName, ...consoleFields });
  const actor = { ...review.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
    identityObservedAt: '2026-11-30T23:16:44.000-05:00', consoleObservedAt: observedAt, outerExpiresAt: '2026-12-01T02:18:01.001-05:00',
    ...actorFields };
  return { reviewBytes, approvalBytes, consoleReceiptBytes, actor, openedAt, readArtifact, now };
}

test('binds the actual fresh review after the old cutoff and preserves exact selectors and closed source exclusions', () => {
  const args = fixture();
  const proof = verifyFirstOpenRdsOnlyFreshApproval(args);
  const scope = bindFirstOpenRdsOnlyFreshScope(args);
  assert.equal(isFirstOpenRdsOnlyFreshScope(scope), true);
  assert.equal(isFirstOpenRdsOnlyFreshScope({ ...scope }), false);
  assert.equal(scope.approvalSha256, sha(args.approvalBytes));
  assert.equal(scope.scopeSha256, scopeSha256);
  assert.equal(scope.selectorSha256, sha(proof.actionBytes));
  assert.equal(scope.consoleReceiptSha256, sha(args.consoleReceiptBytes));
  assert.equal(scope.manifest.resources.cloudShellName, 'techlong-t42-rds-verify');
  assert.equal(scope.manifest.directAws.readMaximum, 143);
  assert.equal(scope.authorityManifest.directAws.readMaximum, 154);
  assert.equal(scope.authorityManifest.directAws.writeMaximum, 12);
  assert.equal(scope.windowKey, '20261201-0418');
  assert.equal(scope.window.independentStopBy - now, 120 * 60_000);
  assert.equal(Object.isFrozen(scope.retiredSources), true);
  assert.deepEqual(scope.retiredSources.map(({ groupId, windowKey }) => [groupId, windowKey]), [
    ['sg-018b1585ae5f43343', '20261130-2058'], ['sg-0a2fffd6904dcb07b', '20261130-2040'], ['sg-0ead40babcf6ea54b', '20261130-1929'],
  ]);
  assert.equal(scope.retiredSources[0].environmentId, '44b743b7-4e67-414a-846b-daa3b87009aa');
  assert.equal(scope.retiredSources[2].eniId, 'eni-02f8a6467254a9379');
});

test('old approvals, altered artifacts and retroactive or stale launch clocks are refused', () => {
  const args = fixture();
  assert.throws(() => verifyFirstOpenRdsOnlyFreshApproval(fixture({ approvalFields: { scopeSha256: review.binds.previousScope.sha256 } })), /APPROVAL/);
  assert.throws(() => verifyFirstOpenRdsOnlyFreshApproval({ ...args, readArtifact: path =>
    path === review.binds.previousObservations.file ? encode({ closed: true }) : readArtifact(path) }), /ARTIFACT_DIGEST/);
  assert.throws(() => verifyFirstOpenRdsOnlyFreshApproval({ ...args, reviewBytes: readArtifact(review.binds.previousScope.file) }), /REVIEW/);
  assert.throws(() => bindFirstOpenRdsOnlyFreshScope({ ...args, openedAt: '2026-11-30T15:58:01.001-05:00' }), /OPEN_CLOCK/);
  assert.throws(() => bindFirstOpenRdsOnlyFreshScope({ ...args, now: now + 30_001 }), /OPEN_CLOCK/);
});

test('new actual CLI observations, one same-name console and full withdrawal coverage are mandatory', () => {
  for (const consoleFields of [
    { namesakeAbsent: false }, { networkPreserved: false }, { cloudShellName: 'another-name' },
    { principalArn: 'arn:aws:iam::402010193138:user/different' }, { observedAtLocal: '2026-11-30T16:45:02.721-05:00' },
  ]) assert.throws(() => bindFirstOpenRdsOnlyFreshScope(fixture({ consoleFields })), /CONSOLE_READY/);
  for (const actorFields of [
    { identityObservedAt: '2026-11-30T16:44:55.649-05:00' }, { outerExpiresAt: '2026-12-01T00:00:00.000-05:00' },
    { consoleObservedAt: '2026-11-30T23:16:19.000-05:00' }, { withdrawalReserved: false },
  ]) assert.throws(() => bindFirstOpenRdsOnlyFreshScope(fixture({ actorFields })), /ACTOR_OR_RESERVE/);
});

test('runtime cannot pay without the actual same-scope readiness receipt and the untouched reserve', () => {
  const scope = bindFirstOpenRdsOnlyFreshScope(fixture());
  const checkedAt = new Date(now + 3 * 60_000).toISOString();
  const invented = { state: 'RDS_ONLY_FRESH_READINESS_CONFIRMED', scopeSha256, windowKey: scope.windowKey,
    reads: 11, maximum: 11, startedAtUtc: checkedAt, observedAtUtc: checkedAt,
    rows: review.directAws.onlyAdd.map(({ key }) => ({ key, passed: true, observedAt: checkedAt })) };
  const args = { scope, remainingReads: 117, remainingWrites: 10, now: now + 12 * 60_000 };
  assert.throws(() => assertFirstOpenRdsOnlyFreshPaidForward(args), /FRESH_READINESS/);
  assert.throws(() => assertFirstOpenRdsOnlyFreshPaidForward({ ...args,
    readiness: { ...invented, readbackSha256: sha(JSON.stringify(invented)) } }), /FRESH_READINESS/);
  assert.throws(() => assertFirstOpenRdsOnlyFreshPaidForward({ ...args, remainingReads: 116 }), /PAID_RESERVE/);
  assert.throws(() => assertFirstOpenRdsOnlyFreshPaidForward({ ...args, remainingReads: 144 }), /PAID_RESERVE/);
  assert.throws(() => assertFirstOpenRdsOnlyFreshPaidForward({ ...args, now: scope.window.paidForwardSubmitBy }), /PAID_WINDOW/);
});
