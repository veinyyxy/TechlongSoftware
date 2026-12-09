import { createHash } from 'node:crypto';
import { isFirstOpenRdsOnlyWithdrawalAuthority } from './first-open-rds-only-withdrawal-authority.mjs';

export const firstOpenRdsOnlyProtectedTargetSupplementSha256 = '893c51a9cdf3c5790b1af5975ee2ac2ff1d9a3a1bfe60ca950eddd8fd48a27b4';
const statusSha = '56d2096e5b6e1e38e003ffeaef26b6448a306e0e31d22c6c2b4881386c49aff9';
const claimShas = [
  '3f8113abf24ced9fbe773252505d15ce745357ddf83d1ccd0a6061318c8ba56e',
  '07ac8bad0400dcc6568fd3eedf306bd0e3706f31b1d05cbb61720c65b05f32e3',
];
const branded = new WeakMap();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const parsed = bytes => JSON.parse(Buffer.from(bytes).toString('utf8'));
const pinned = (bytes, target) => bytes instanceof Uint8Array && sha(bytes) === target;
function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_STATUS_CONTINUATION_' + reason);
}

export function verifyFirstOpenRdsOnlyWithdrawalStatusContinuation({ scope, statusResultBytes, attemptBytes,
  supplementReviewBytes, supplementApprovalBytes, now = Date.now() }) {
  need(isFirstOpenRdsOnlyWithdrawalAuthority(scope) && scope.windowKey === '20261201-1339' &&
    Number.isSafeInteger(now) && now < scope.window.beforeProofBy && pinned(statusResultBytes, statusSha) &&
    pinned(supplementReviewBytes, firstOpenRdsOnlyProtectedTargetSupplementSha256) &&
    Array.isArray(attemptBytes) && attemptBytes.length === 2 &&
    attemptBytes.every((value, index) => pinned(value, claimShas[index])) &&
    supplementApprovalBytes instanceof Uint8Array, 'SCOPE');
  const review = parsed(supplementReviewBytes);
  const approval = parsed(supplementApprovalBytes);
  const result = parsed(statusResultBytes);
  const attempts = attemptBytes.map(parsed);
  const { resources } = scope.manifest;
  const approved = Date.parse(approval.observedAtLocal);
  need(review.schema === 'techlong/t42-rds-only-morning-protected-target-supplement/v1' &&
    approval.schema === 'techlong/t42-rds-only-morning-protected-target-supplement-approval/v1' &&
    approval.supplementSha256 === firstOpenRdsOnlyProtectedTargetSupplementSha256 && approval.confirmedInUserChat === true &&
    [approval, review, result].every(value => value.scopeSha256 === scope.scopeSha256 && value.windowKey === scope.windowKey) &&
    Date.parse(review.recordedAtLocalPowerShell) <= approved && approved <= now, 'APPROVAL');
  need(result.outcome === 'RDS_STATUS_READ_ONLY' && result.actualRequests.cumulativeReads === 2 &&
    result.actualRequests.writes === 0 && result.target.identityConfirmed === true &&
    result.target.status === 'available' && result.target.deletionProtection === true &&
    result.target.pendingModificationCount === 0 && result.target.masterSecretStatus === 'active' &&
    result.target.dbiResourceId === resources.dbiResourceId && result.target.dbInstanceIdentifier === resources.dbName &&
    attempts.every((entry, index) => entry.scopeSha256 === scope.scopeSha256 && entry.key === 'rds-before-disarm' &&
      entry.ordinal === index + 2 && entry.isWrite === false) &&
    Date.parse(attempts[0].attemptedAtUtc) >= scope.window.openedAt &&
    Date.parse(attempts[1].attemptedAtUtc) - Date.parse(attempts[0].attemptedAtUtc) >= 30_000 &&
    Date.parse(attempts[1].attemptedAtUtc) <= Date.parse(result.target.observedAtUtc) &&
    Date.parse(result.target.observedAtUtc) < scope.window.beforeProofBy, 'STATUS_READBACK');
  const continuation = Object.freeze({ attempts: Object.freeze(attempts.map(value => Object.freeze(value))),
    status: Object.freeze(result.target), extraReadOrdinal: 4, approvalSha256: sha(supplementApprovalBytes) });
  branded.set(continuation, scope);
  return continuation;
}

export function isFirstOpenRdsOnlyWithdrawalStatusContinuation(continuation, scope) {
  return branded.get(continuation) === scope && isFirstOpenRdsOnlyWithdrawalAuthority(scope);
}

export function verifyFirstOpenRdsOnlyWithdrawalClosedSourceContinuation({ scope, readArtifact, now = Date.now() }) {
  need(isFirstOpenRdsOnlyWithdrawalAuthority(scope) && typeof readArtifact === 'function' &&
    Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.beforeProofBy, 'CLOSED_SOURCE_SCOPE');
  const review = scope.sourceClosed;
  need(review?.schema === 'techlong/t42-rds-only-withdrawal-source-closed-restart/v1' &&
    review.priorWindowKey === '20261201-1339' && review.priorScopeSha256 !== scope.scopeSha256 &&
    review.additionalRead?.key === 'rds-before-disarm' && review.additionalRead.ordinal === 4 &&
    review.allowed.priorResourceReads === 2 && review.source.operatorConfirmedAbsent === true, 'CLOSED_SOURCE_REVIEW');
  function read(name) {
    const reference = review.binds[name];
    const payload = readArtifact(reference.file);
    need(pinned(payload, reference.sha256), 'CLOSED_SOURCE_ATTACHMENT');
    return parsed(payload);
  }
  const cutoff = read('cutoff');
  const observed = read('closure');
  const result = read('status');
  const attempts = [read('initialRead'), read('statusRead')];
  const evidence = observed.evidence;
  const resource = scope.manifest.resources;
  need(cutoff.scopeSha256 === review.priorScopeSha256 && cutoff.windowKey === review.priorWindowKey &&
    cutoff.sourceNetworkStarted === false && cutoff.resourceReads === 2 && cutoff.writes === 0 &&
    result.scopeSha256 === review.priorScopeSha256 && result.windowKey === review.priorWindowKey &&
    result.outcome === 'RDS_STATUS_READ_ONLY' && result.actualRequests.cumulativeReads === 2 && result.actualRequests.writes === 0 &&
    result.target.identityConfirmed === true && result.target.status === 'available' && result.target.deletionProtection === true &&
    result.target.dbiResourceId === resource.dbiResourceId && result.target.dbInstanceIdentifier === resource.dbName &&
    attempts.every((entry, index) => entry.scopeSha256 === review.priorScopeSha256 && entry.key === 'rds-before-disarm' &&
      entry.ordinal === index + 2 && entry.isWrite === false), 'CLOSED_SOURCE_HISTORY');
  need(observed.schema === 'techlong/t42-rds-only-source-closure-observation/v1' && observed.userInstruction === '已删除' &&
    evidence.observedAt === observed.observedAtLocal && Date.parse(evidence.observedAt) === scope.approvedAt &&
    Date.parse(evidence.observedAt) <= scope.window.openedAt &&
    evidence.userConfirmed === true && evidence.state === 'closed' && evidence.sessionClosed === true && evidence.environmentAbsent === true &&
    evidence.environmentId === resource.environmentId && evidence.sessionId === resource.sessionId &&
    evidence.sourceGroupId === resource.sourceGroupId && evidence.name === resource.cloudShellName &&
    evidence.vpcId === resource.vpcId && evidence.subnetId === resource.sourceSubnetId &&
    evidence.account === scope.manifest.identity.account && evidence.region === scope.manifest.identity.region &&
    evidence.principalArn === scope.selectorManifest.identity.consolePrincipalArn, 'CLOSED_SOURCE_OBSERVATION');
  const consoleClosure = Object.freeze({ userConfirmed: true, sessionId: evidence.sessionId, environmentAbsent: true,
    consoleEvidence: Object.freeze(evidence) });
  const continuation = Object.freeze({ attempts: Object.freeze(attempts.map(entry => Object.freeze(entry))),
    status: Object.freeze(result.target), extraReadOrdinal: 4, approvalSha256: scope.approvalSha256, consoleClosure,
    priorScopeSha256: review.priorScopeSha256, priorWindowKey: review.priorWindowKey });
  branded.set(continuation, scope);
  return continuation;
}
