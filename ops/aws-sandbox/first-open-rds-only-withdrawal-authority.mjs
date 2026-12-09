import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isFirstOpenRdsOnlyFreshDrainHistory } from './first-open-rds-only-fresh-drain-checkpoint.mjs';

export const firstOpenRdsOnlyWithdrawalSha256 = '34b331522a2d6932d2d785d627bd1223d7e5eab3f1359e36eee4701653dd25e0';
export const firstOpenRdsOnlyDirectWithdrawalSha256 = '0b03a6d8bbb0a746768fb9a8eef71c97a903b06bd466e1316ff595a233824aae';
export const firstOpenRdsOnlyWithdrawalRestartSha256 = 'b3bfe3cb7f6c33aff3d0533e884b0dbc24712e77b231c1e2df46bd3be7da1e4d';
export const firstOpenRdsOnlyWithdrawalSourceClosedSha256 = 'bef262a7ccb00080cfbd84933a3deabfe05dd7f8d585d6335b84f5486f331979';
const schema = 'techlong/t42-rds-only-withdrawal-authority/v1';
const approvalSchema = 'techlong/t42-rds-only-withdrawal-approval/v1';
const restartApprovalSchema = 'techlong/t42-rds-only-withdrawal-restart-approval/v1';
const uninterruptedOpeningSha256 = 'a372575f7259f68ac833f60e1efe41cd53df52c94af78302c69057a571af5314';
const statusContinuationAdmissionSha256 = '8930e4148dec291aff8aec2b5069a200989f584753c7b60e05623693ab30e5d9';
const statusContinuationReadbackSha256 = '587e9c1ec120b2211418d79d1c4b87028ce6ed3edb3350b2c9dce4a439f9db23';
const minute = 60_000;
const reviews = new WeakSet();
const historyReviews = new WeakSet();
const authorities = new WeakSet();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = bytes => JSON.parse(Buffer.from(bytes).toString('utf8'));
const instant = value => typeof value === 'string' && /[+-]\d\d:\d\d$/.test(value) ? Date.parse(value) : NaN;

function need(condition, code) {
  if (!condition) throw Error('T42_RDS_ONLY_WITHDRAWAL_AUTHORITY_' + code);
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function checkedWithdrawalReview({ reviewBytes, approvalBytes, readArtifact, now = Date.now() }, historyOnly) {
  need(reviewBytes instanceof Uint8Array && typeof readArtifact === 'function' && Number.isSafeInteger(now), 'REVIEW');
  const scopeSha256 = sha(reviewBytes);
  const direct = scopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256;
  need(direct || !historyOnly && scopeSha256 === firstOpenRdsOnlyWithdrawalSha256, 'REVIEW_DIGEST');
  const manifest = json(reviewBytes);
  const approval = json(approvalBytes);
  const approvedAt = instant(approval.observedAtLocal);
  const latestStartAt = approvedAt + manifest.timing.approvalValidToStartMinutes * minute;
  need(manifest.schema === schema && manifest.state === 'PENDING_USER_APPROVAL' && approval.schema === approvalSchema &&
    approval.scopeSha256 === scopeSha256 && approval.confirmedInUserChat === true &&
    (!direct || approval.acceptsDisconnectionAndNoSql === true && manifest.disposalMode === 'SOURCE_FIRST_NO_SQL') &&
    instant(manifest.reviewedAtLocalPowerShell) <= approvedAt && approvedAt <= now &&
    (historyOnly ? now >= latestStartAt : now < latestStartAt), 'APPROVAL');
  const attachments = Object.fromEntries(Object.entries(manifest.binds).map(([name, reference]) => {
    const bytes = readArtifact(reference.file);
    need(bytes instanceof Uint8Array && sha(bytes) === reference.sha256, 'ATTACHMENT');
    return [name, bytes];
  }));
  const review = freeze({ manifest, approvedAt, latestStartAt, scopeSha256,
    approvalSha256: sha(approvalBytes), selectorSha256: manifest.binds.originalSelectors.sha256,
    selectorManifest: json(attachments.originalSelectors) });
  return review;
}

export function verifyFirstOpenRdsOnlyWithdrawalReview(input) {
  const review = checkedWithdrawalReview(input, false);
  reviews.add(review);
  return review;
}

/** Preserve only the exact expired direct review as history for separately approved authentication reads. */
export function verifyFirstOpenRdsOnlyWithdrawalHistoryReview(input) {
  const review = checkedWithdrawalReview(input, true);
  historyReviews.add(review);
  return review;
}

export function isFirstOpenRdsOnlyWithdrawalHistoryReview(review) {
  return historyReviews.has(review);
}

export function isFirstOpenRdsOnlyWithdrawalReview(review) {
  return reviews.has(review);
}

function checkedWithdrawalRestartReview({ reviewBytes, priorApprovalBytes, restartReviewBytes, restartApprovalBytes,
  readArtifact, now = Date.now() } = {}, historyOnly = false) {
  const prior = checkedWithdrawalReview({ reviewBytes, approvalBytes: priorApprovalBytes, readArtifact, now }, true);
  need(restartReviewBytes instanceof Uint8Array && sha(restartReviewBytes) === firstOpenRdsOnlyWithdrawalRestartSha256 &&
    restartApprovalBytes instanceof Uint8Array, 'RESTART_REVIEW');
  const restart = json(restartReviewBytes);
  const approval = json(restartApprovalBytes);
  const approvedAt = instant(approval.observedAtLocal);
  const latestStartAt = approvedAt + restart.timing.latestAdmissionMinutesAfterApproval * minute;
  const scopeSha256 = firstOpenRdsOnlyWithdrawalRestartSha256;
  need(approval.schema === restartApprovalSchema && approval.scopeSha256 === scopeSha256 &&
    approval.exactResourceScopeSha256 === prior.scopeSha256 && approval.confirmedInUserChat === true &&
    approvedAt >= instant(restart.recordedAtLocalPowerShell) && approvedAt >= prior.latestStartAt && approvedAt <= now &&
    (historyOnly || now < latestStartAt),
  'RESTART_APPROVAL');
  need(restart.state === 'SAME_EXACT_SCOPE_RESTART' && restart.exactResourceScopeSha256 === prior.scopeSha256 &&
    restart.binds.original.sha256 === prior.scopeSha256 && restart.binds.originalApproval.sha256 === prior.approvalSha256 &&
    isDeepStrictEqual(restart.identity, prior.manifest.identity) && prior.manifest.disposalMode === 'SOURCE_FIRST_NO_SQL' &&
    restart.allowed.directReads === prior.manifest.aws.directReadMaximum && restart.allowed.directWrites === prior.manifest.aws.directWriteMaximum,
  'RESTART_SCOPE');
  const archivedStopBytes = readArtifact(restart.binds.oldStop.file);
  need(archivedStopBytes instanceof Uint8Array && sha(archivedStopBytes) === restart.binds.oldStop.sha256, 'RESTART_HISTORY');
  const archivedStop = json(archivedStopBytes);
  need(archivedStop.outcome === 'SESSION_LOOKBACK_READ_ONLY' && archivedStop.actionWindowClosed === true &&
    archivedStop.scopeSha256 === prior.scopeSha256 && archivedStop.actualRequests === null && archivedStop.windowKey === null &&
    instant(archivedStop.completedAtLocal) <= approvedAt, 'RESTART_HISTORY');
  return freeze({ ...prior, restart, approvedAt, latestStartAt, scopeSha256, approvalSha256: sha(restartApprovalBytes),
    reusedWithdrawalScopeSha256: prior.scopeSha256, priorApprovalSha256: prior.approvalSha256 });
}

/** A new approval creates a distinct action epoch using the immutable approved direct selectors. */
export function verifyFirstOpenRdsOnlyWithdrawalRestartReview(input) {
  const review = checkedWithdrawalRestartReview(input);
  reviews.add(review);
  return review;
}

/** Bind the new authorization while retaining only history from the earlier morning window. */
export function verifyFirstOpenRdsOnlyWithdrawalSourceClosedReview({ sourceClosedReviewBytes, sourceClosedApprovalBytes,
  now = Date.now(), ...input } = {}) {
  const morning = checkedWithdrawalRestartReview({ ...input, now }, true);
  const scopeSha256 = firstOpenRdsOnlyWithdrawalSourceClosedSha256;
  need(sourceClosedReviewBytes instanceof Uint8Array && sha(sourceClosedReviewBytes) === scopeSha256 &&
    sourceClosedApprovalBytes instanceof Uint8Array, 'SOURCE_CLOSED_REVIEW');
  const sourceClosed = json(sourceClosedReviewBytes);
  const approval = json(sourceClosedApprovalBytes);
  const approvedAt = instant(approval.observedAtLocal);
  const latestStartAt = approvedAt + sourceClosed.timing.latestAdmissionMinutesAfterApproval * minute;
  need(sourceClosed.schema === 'techlong/t42-rds-only-withdrawal-source-closed-restart/v1' && sourceClosed.state === 'SAME_SCOPE_SOURCE_CLOSED_RESTART' &&
    approval.schema === 'techlong/t42-rds-only-withdrawal-source-closed-restart-approval/v1' && approval.scopeSha256 === scopeSha256 &&
    approval.exactResourceScopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 && approval.confirmedInUserChat === true &&
    approval.sourceClosureUserConfirmed === '已删除' && approvedAt === instant(sourceClosed.recordedAtLocalPowerShell) &&
    approvedAt <= now && now < latestStartAt, 'SOURCE_CLOSED_APPROVAL');
  const artifacts = Object.fromEntries(Object.entries(sourceClosed.binds).map(([key, ref]) => {
    const bytes = input.readArtifact(ref.file);
    need(bytes instanceof Uint8Array && sha(bytes) === ref.sha256, 'SOURCE_CLOSED_ARTIFACT');
    return [key, json(bytes)];
  }));
  const { resources, aws } = morning.manifest;
  const cached = artifacts.auth;
  const cutoff = artifacts.cutoff;
  const status = artifacts.status;
  const closure = artifacts.closure;
  const observed = closure.evidence;
  const windowKey = sourceClosed.priorWindowKey;
  need(sourceClosed.priorScopeSha256 === morning.scopeSha256 && sourceClosed.exactResourceScopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 &&
    sourceClosed.binds.original.sha256 === morning.reusedWithdrawalScopeSha256 && sourceClosed.binds.originalApproval.sha256 === morning.priorApprovalSha256 &&
    sourceClosed.binds.earlier.sha256 === morning.scopeSha256 && sourceClosed.binds.earlierApproval.sha256 === morning.approvalSha256 &&
    cached.scopeSha256 === morning.scopeSha256 && cached.approvalSha256 === morning.approvalSha256 && cached.usedFallbackReads === 3 &&
    isDeepStrictEqual(sourceClosed.identity, morning.manifest.identity) && cutoff.scopeSha256 === morning.scopeSha256 &&
    cutoff.windowKey === windowKey && cutoff.sourceNetworkStarted === false && cutoff.operatorClosureReceived === false &&
    cutoff.writes === 0 && cutoff.resourceReads === 2 && instant(cutoff.observedAtLocal) <= approvedAt &&
    status.outcome === 'RDS_STATUS_READ_ONLY' && status.scopeSha256 === morning.scopeSha256 && status.windowKey === windowKey &&
    status.actualRequests.cumulativeReads === 2 && status.actualRequests.writes === 0 && isDeepStrictEqual(status.target, cutoff.lastRdsObserved),
  'SOURCE_CLOSED_HISTORY');
  need(closure.schema === 'techlong/t42-rds-only-source-closure-observation/v1' && closure.userInstruction === approval.sourceClosureUserConfirmed &&
    instant(closure.observedAtLocal) === approvedAt && instant(observed.observedAt) === approvedAt &&
    observed.userConfirmed === true && observed.state === 'closed' && observed.sessionClosed === true && observed.environmentAbsent === true &&
    observed.account === sourceClosed.identity.account && observed.region === sourceClosed.identity.region && observed.principalArn === sourceClosed.identity.principalArn &&
    observed.name === resources.cloudShellName && observed.vpcId === resources.vpcId && observed.subnetId === resources.sourceSubnetId &&
    observed.sourceGroupId === resources.sourceGroupId && observed.environmentId === resources.environmentId && observed.sessionId === resources.sessionId &&
    sourceClosed.source.operatorConfirmedAbsent === true && sourceClosed.source.environmentId === resources.environmentId &&
    sourceClosed.source.sessionId === resources.sessionId && sourceClosed.source.eniId === resources.sourceEniId && sourceClosed.source.groupId === resources.sourceGroupId,
  'SOURCE_CLOSED_OPERATOR');
  need(sourceClosed.target.dbName === resources.dbName && sourceClosed.target.dbiResourceId === resources.dbiResourceId &&
    sourceClosed.target.stackId === resources.stackId && sourceClosed.allowed.authProofReads === 0 && sourceClosed.allowed.priorResourceReads === 2 &&
    sourceClosed.allowed.cumulativeResourceReads === aws.directReadMaximum + 1 && sourceClosed.allowed.resourceWrites === aws.directWriteMaximum &&
    sourceClosed.additionalRead.ordinal === 4 && sourceClosed.additionalRead.maximum === 1 &&
    [artifacts.initialRead, artifacts.statusRead].every((slot, index) => slot.scopeSha256 === morning.scopeSha256 &&
      slot.key === sourceClosed.additionalRead.key && slot.ordinal === index + 2 && slot.isWrite === false), 'SOURCE_CLOSED_SCOPE');
  const review = freeze({ ...morning, sourceClosed, sourceClosure: closure, sourceClosedClaims: [artifacts.initialRead, artifacts.statusRead],
    approvedAt, latestStartAt, scopeSha256, approvalSha256: sha(sourceClosedApprovalBytes),
    reusedMorningScopeSha256: morning.scopeSha256, morningApprovalSha256: morning.approvalSha256 });
  reviews.add(review);
  return review;
}

function bindWithdrawalAuthority({ review, history, openedAtLocal, actor, now = Date.now() }, knownOpening, statusAdmission) {
  need(reviews.has(review) && isFirstOpenRdsOnlyFreshDrainHistory(history), 'HISTORY');
  const openedAt = instant(openedAtLocal);
  const { manifest } = review;
  const limits = manifest.timing.elapsedMinutes;
  const by = name => openedAt + limits[name] * minute;
  const outerExpiresAt = Date.parse(actor?.outerExpiresAt);
  const carried = actor?.effectiveStopAt !== undefined;
  need(!carried || manifest.disposalMode === 'SOURCE_FIRST_NO_SQL' &&
    Number.isSafeInteger(actor.effectiveStopAt) && actor.effectiveStopAt >= openedAt + 45 * minute &&
    actor.effectiveStopAt < outerExpiresAt, 'CARRIED_LIMIT');
  const independentStopBy = Math.min(by('independentStop'), actor?.effectiveStopAt ?? Infinity);
  const retirementSubmitBy = Math.min(by('retireSubmit'), independentStopBy - 20 * minute);
  const window = freeze({ openedAt, beforeProofBy: by('beforeProof'),
    disarmBy: Math.min(by('disarm'), retirementSubmitBy - 5 * minute),
    afterProofBy: Math.min(by('afterProof'), retirementSubmitBy - 4 * minute),
    sourceCloseBy: by('sourceClose'), retirementSubmitBy, independentStopBy });
  const alreadyAdmitted = statusAdmission && instant(statusAdmission.admittedAtLocal);
  need(review.approvedAt <= openedAt && openedAt < review.latestStartAt && openedAt <= now &&
    (statusAdmission ? openedAt <= alreadyAdmitted && alreadyAdmitted < window.beforeProofBy &&
      alreadyAdmitted <= now && now < window.independentStopBy : knownOpening ? now < window.beforeProofBy : now - openedAt <= 30_000), 'OPEN_CLOCK');
  const windowKey = new Date(openedAt).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  need(windowKey !== manifest.history.closedWindowKey && windowKey !== review.sourceClosed?.priorWindowKey, 'OPEN_CLOCK');
  if (knownOpening) {
    const dueUtc = Object.fromEntries(Object.entries(window).map(([key, value]) => [key, new Date(value).toISOString()]));
    need(review.scopeSha256 === firstOpenRdsOnlyWithdrawalRestartSha256 && knownOpening.digest === review.scopeSha256 &&
      knownOpening.windowKey === windowKey && isDeepStrictEqual(knownOpening.dueUtc, dueUtc), 'RECOVERY_OPENING');
    if (statusAdmission) need(statusAdmission.digest === review.scopeSha256 && statusAdmission.approvalSha256 === review.approvalSha256,
      'RECOVERY_STATUS_ADMISSION');
  }
  need(actor?.scopeSha256 === review.scopeSha256 && actor.approvalSha256 === review.approvalSha256 &&
    ['account', 'region', 'profile', 'principalArn', 'principalUserId'].every(key => actor[key] === manifest.identity[key]) &&
    Number.isSafeInteger(outerExpiresAt) && outerExpiresAt >= window.independentStopBy, 'ACTOR');
  need(history.target?.dbiResourceId === manifest.resources.dbiResourceId && history.target?.endpoint === manifest.resources.endpoint &&
    history.sourceBinding?.environmentId === manifest.resources.environmentId && history.sourceBinding?.sessionId === manifest.resources.sessionId &&
    history.attempts?.length === manifest.history.directReads + manifest.history.directWrites && history.clientZeroConfirmed === false,
    'RESOURCE_BINDINGS');
  const authority = Object.freeze({ ...review, history, window, windowKey, openedAtLocal });
  authorities.add(authority);
  return authority;
}

export function bindFirstOpenRdsOnlyWithdrawalAuthority(input) {
  return bindWithdrawalAuthority(input);
}

/** Reconstitute the one observed opening without representing the current time as an opening. */
export function restoreFirstOpenRdsOnlyWithdrawalRestartOpening({ review, history, actor, openingBytes, statusAdmissionBytes,
  targetStatusBytes, now = Date.now() } = {}) {
  need(openingBytes instanceof Uint8Array && sha(openingBytes) === uninterruptedOpeningSha256, 'RECOVERY_OPENING');
  const opening = json(openingBytes);
  let statusAdmission;
  if (statusAdmissionBytes !== undefined || targetStatusBytes !== undefined) {
    need(statusAdmissionBytes instanceof Uint8Array && sha(statusAdmissionBytes) === statusContinuationAdmissionSha256 &&
      targetStatusBytes instanceof Uint8Array && sha(targetStatusBytes) === statusContinuationReadbackSha256, 'RECOVERY_STATUS_ADMISSION');
    statusAdmission = json(statusAdmissionBytes);
  }
  return bindWithdrawalAuthority({ review, history, openedAtLocal: opening.openedAtLocal, actor, now }, opening, statusAdmission);
}

export function isFirstOpenRdsOnlyWithdrawalAuthority(authority) {
  return authorities.has(authority);
}
