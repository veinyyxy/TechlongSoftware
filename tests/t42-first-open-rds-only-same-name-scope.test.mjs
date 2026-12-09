import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  assertFirstOpenRdsOnlySameNamePaidForward,
  bindFirstOpenRdsOnlySameNameScope,
  firstOpenRdsOnlySameNameReviewSha256,
  verifyFirstOpenRdsOnlySameNameApproval,
} from '../ops/aws-sandbox/first-open-rds-only-same-name-scope.mjs';
import { projectFirstOpenRdsOnlySourceRules } from '../ops/aws-sandbox/first-open-rds-only-source.mjs';

const root = new URL('../', import.meta.url);
const base = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const readArtifact = file => readFileSync(new URL(file, root));
const reviewBytes = readArtifact(base + 'nov30-rds-private-verification-same-name.review.pending.json');
const review = JSON.parse(reviewBytes);
const actionBytes = readArtifact(review.binds.actions.file);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value));
const openedAt = '2026-11-30T16:00:12.000-05:00';
const now = Date.parse(openedAt);
const date = offset => new Date(now + offset * 60_000).toISOString();
const identityObservedAt = '2026-11-30T15:40:36.944-05:00';
const consoleObservedAt = '2026-11-30T15:59:41.211-05:00';

function fixture({ approvalFields, consoleFields, actorFields } = {}) {
  const approvalBytes = encode({
    schema: 'techlong/t42-rds-only-same-name-field-approval/v1', scopeSha256: firstOpenRdsOnlySameNameReviewSha256,
    confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true,
    observedAtLocal: '2026-11-30T15:59:12.000-05:00', ...approvalFields,
  });
  const consoleReceiptBytes = encode({
    schema: 'techlong/t42-rds-only-same-name-console-ready/v1', scopeSha256: firstOpenRdsOnlySameNameReviewSha256,
    userConfirmed: true, namesakeAbsent: true, networkPreserved: true, account: review.identity.account,
    region: review.identity.region, principalArn: review.identity.consolePrincipalArn,
    cloudShellName: review.resources.cloudShellName, observedAtLocal: consoleObservedAt, ...consoleFields,
  });
  const actor = { ...review.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
    identityObservedAt, consoleObservedAt, outerExpiresAt: date(128), ...actorFields };
  return { reviewBytes, approvalBytes, consoleReceiptBytes, openedAt, actor, readArtifact, now };
}

function freshSource(scope, sourceGroupId = 'sg-0123456789abcdef1', expectedEniId = 'eni-0123456789abcdef1') {
  const { resources, identity, handoff } = scope.manifest;
  const environmentId = 'fixture-env-001';
  const sessionId = 'fixture-session-001';
  const privateIpv4 = '172.31.18.15';
  const sourceEvidence = {
    sourceGroupId, expectedEniId, observedAt: date(21),
    consoleEvidence: { userConfirmed: true, state: 'active', account: identity.account,
      region: identity.region, principalArn: identity.principalArn, name: resources.cloudShellName,
      vpcId: resources.vpc, subnetId: resources.subnet, sourceGroupId, environmentId, sessionId, observedAt: date(20) },
    diagnostics: { environmentId, sessionId, privateIpv4, psqlVersion: '16.15',
      caSha256: handoff.ca.sha256, sqlSha256: handoff.sql.sha256, observedAt: date(21) },
    browserEvidence: {
      environment: { operation: 'createEnvironment', environmentId, succeeded: true, observedAt: date(18) },
      session: { operation: 'createSession', requestEnvironmentId: environmentId, sessionId, succeeded: true, observedAt: date(19) },
    },
    eniResult: { NetworkInterfaces: [{ NetworkInterfaceId: expectedEniId, OwnerId: identity.account, VpcId: resources.vpc,
      SubnetId: resources.subnet, Status: 'in-use', PrivateIpAddress: privateIpv4, RequesterManaged: false,
      Operator: { Managed: false }, Groups: [{ GroupId: sourceGroupId }], TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }] }] },
  };
  const isolatedReadback = projectFirstOpenRdsOnlySourceRules({ result: { SecurityGroupRules: [] }, groupId: sourceGroupId, phase: 'isolated' });
  return { sourceEvidence, sourcePreparation: { sourceGroupId, isolatedReadback } };
}

test('projects the new exact authority and the inherited selectors without reusing old approval or attempts', () => {
  const args = fixture();
  const proof = verifyFirstOpenRdsOnlySameNameApproval(args);
  const scope = bindFirstOpenRdsOnlySameNameScope(args);
  assert.equal(proof.approvalSha256, sha(args.approvalBytes));
  assert.deepEqual(proof.actionBytes, actionBytes);
  assert.equal(scope.scopeSha256, firstOpenRdsOnlySameNameReviewSha256);
  assert.equal(scope.selectorSha256, sha(actionBytes));
  assert.equal(scope.consoleReceiptSha256, sha(args.consoleReceiptBytes));
  assert.equal(scope.manifest.resources.cloudShellName, 'techlong-t42-rds-verify');
  assert.equal(scope.manifest.directAws.readMaximum, 143);
  assert.equal(scope.authorityManifest.requestLimits.directAwsWrites, 12);
  assert.equal(scope.closedSource.windowKey, '20261130-2040');
  assert.equal(scope.additionalPreviousSource.windowKey, '20261130-1929');
  assert.equal(scope.priorSource.groupId, 'sg-0a2fffd6904dcb07b');
  assert.equal(scope.windowKey, '20261130-2100');
  assert.equal(scope.window.independentStopBy, Date.parse(date(120)));
  assert.equal(proof.lastNativeRenewal.ordinal, 1);
  assert.equal(Object.isFrozen(scope.manifest.directAws.reads), true);
});

test('rejects a consumed authority, old artifacts changed in place, and late or stale launch clock', () => {
  const args = fixture();
  assert.throws(() => verifyFirstOpenRdsOnlySameNameApproval(fixture({ approvalFields: { scopeSha256: sha(actionBytes) } })), /APPROVAL/);
  assert.throws(() => verifyFirstOpenRdsOnlySameNameApproval({ ...args, reviewBytes: actionBytes }), /REVIEW/);
  assert.throws(() => verifyFirstOpenRdsOnlySameNameApproval({ ...args,
    readArtifact: file => file === review.binds.withdrawal.file ? encode({ sourceClosed: true }) : readArtifact(file) }), /ARTIFACT_DIGEST/);
  assert.throws(() => verifyFirstOpenRdsOnlySameNameApproval({ ...args,
    now: Date.parse(review.timing.observationsLatestStartUtc) }), /APPROVAL/);
  assert.throws(() => bindFirstOpenRdsOnlySameNameScope({ ...args, openedAt: '2026-11-30T15:40:34.490-05:00' }), /OPEN_CLOCK/);
  assert.throws(() => bindFirstOpenRdsOnlySameNameScope({ ...args, now: now + 30_001 }), /OPEN_CLOCK/);
});

test('rejects absence inference, wrong identity or name, unrecorded network and uncovered withdrawal window', () => {
  for (const consoleFields of [
    { namesakeAbsent: false }, { networkPreserved: false }, { cloudShellName: 'techlong-t42-rds-verify-other' },
    { principalArn: 'arn:aws:iam::402010193138:user/someone' }, { region: 'us-east-1' },
    { observedAtLocal: review.operatorReport.recordedAtLocalPowerShell },
  ]) {
    assert.throws(() => bindFirstOpenRdsOnlySameNameScope(fixture({ consoleFields })), /CONSOLE_READY/);
  }
  assert.throws(() => bindFirstOpenRdsOnlySameNameScope(fixture({ actorFields: { consoleObservedAt: date(-5) } })), /ACTOR_OR_RESERVE/);
  assert.throws(() => bindFirstOpenRdsOnlySameNameScope(fixture({ actorFields: { outerExpiresAt: date(119) } })), /ACTOR_OR_RESERVE/);
});

test('freshly bound source earns a same-name paid receipt only while preserving exit capacity', () => {
  const scope = bindFirstOpenRdsOnlySameNameScope(fixture());
  const args = { scope, ...freshSource(scope), remainingReads: 117, remainingWrites: 10, now: Date.parse(date(23)) };
  const receipt = assertFirstOpenRdsOnlySameNamePaidForward(args);
  assert.equal(receipt.scopeSha256, firstOpenRdsOnlySameNameReviewSha256);
  assert.equal(receipt.binding.name, 'techlong-t42-rds-verify');
  assert.throws(() => assertFirstOpenRdsOnlySameNamePaidForward({ ...args, scope: { ...scope } }), /PAID_WINDOW/);
  assert.throws(() => assertFirstOpenRdsOnlySameNamePaidForward({ ...args, now: scope.window.paidForwardSubmitBy }), /PAID_WINDOW/);
  assert.throws(() => assertFirstOpenRdsOnlySameNamePaidForward({ ...args, remainingReads: 116 }), /PAID_RESERVE/);
  for (const evidence of [
    freshSource(scope, scope.priorSource.groupId),
    freshSource(scope, scope.additionalPreviousSource.groupId),
    freshSource(scope, undefined, scope.additionalPreviousSource.eniId),
  ]) assert.throws(() => assertFirstOpenRdsOnlySameNamePaidForward({ ...args, ...evidence }), /SOURCE_ALREADY_RETIRED/);
});
