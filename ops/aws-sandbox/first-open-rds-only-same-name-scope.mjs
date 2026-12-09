import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { firstOpenRdsOnlyNextReviewSha256 } from './first-open-rds-only-next-auth.mjs';
import { projectFirstOpenRdsOnlySourceBinding } from './first-open-rds-only-source-binding.mjs';

export const firstOpenRdsOnlySameNameReviewSha256 = 'dc069ec3ab16912ed64338baefdcc5aa4a262c53a3ed8d57d9412473657e07e4';

const reviewSchema = 'techlong/t42-rds-only-same-name-field-review/v1';
const approvalSchema = 'techlong/t42-rds-only-same-name-field-approval/v1';
const consoleSchema = 'techlong/t42-rds-only-same-name-console-ready/v1';
const elapsedMinutes = { sourceReadyBy: 22, paidForwardSubmitBy: 27, forwardFreezeBy: 49, retirementSubmitBy: 92, independentStopBy: 120 };
const oldestWindowKey = '20261130-1929';
const previousWindowKey = '20261130-2040';
const minute = 60_000;
const scoped = new WeakSet();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const instant = value => Number.isSafeInteger(value) ? value :
  typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const localTime = value => typeof value === 'string' && /[+-]\d\d:\d\d$/.test(value) ? instant(value) : NaN;
const iso = value => new Date(value).toISOString();

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_SAME_NAME_SCOPE_' + reason);
}

function json(bytes, label) {
  need(bytes instanceof Uint8Array, label);
  try { return JSON.parse(Buffer.from(bytes).toString('utf8')); }
  catch { throw Error('T42_RDS_ONLY_SAME_NAME_SCOPE_' + label); }
}

function readBound(reference, readArtifact) {
  const parts = typeof reference?.file === 'string' ? reference.file.split('/') : [];
  need(parts.length > 1 && parts.every(part => /^[\w.-]+$/.test(part) && !['.', '..'].includes(part)) && digest(reference.sha256),
    'REFERENCE');
  const bytes = readArtifact(reference.file);
  need(bytes instanceof Uint8Array && sha(bytes) === reference.sha256, 'ARTIFACT_DIGEST');
  return bytes;
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function verifyPriorField({ review, manifest, files }) {
  const prior = json(files.withdrawal, 'PREVIOUS_WITHDRAWAL');
  const scopeSha256 = review.binds.actions.sha256;
  const observedGroup = review.selectorReuse.excludePriorGroup;
  need(prior.scopeSha256 === scopeSha256 && prior.windowKey === previousWindowKey &&
    prior.code === 'T42_RDS_ONLY_NEXT_FIELD_SOURCE_NOT_READY' && prior.outcome === 'INCOMPLETE' &&
    prior.charged === false && prior.sourceClosed === true && prior.independentStop === false &&
    prior.actualRequests.uncertainWrite === false && prior.actualRequests.reads === 23 && prior.actualRequests.writes === 3 &&
    prior.actualRequests.byKey['source-create'] === 1 && prior.actualRequests.byKey['source-delete'] === 1 &&
    prior.actualRequests.byKey['forward-execute'] === undefined, 'CLOSED_WINDOW');
  let events;
  try { events = Buffer.from(files.observations).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)); }
  catch { throw Error('T42_RDS_ONLY_SAME_NAME_SCOPE_PREVIOUS_OBSERVATIONS'); }
  const closed = events.filter(event => event.state === 'SOURCE_WITHDRAWAL_CONFIRMED');
  const opened = events.filter(event => event.state === 'FIELD_OPENED');
  const { readbackSha256, ...closure } = closed[0]?.readback ?? {};
  need(closed.length === 1 && opened.length === 1 && closed[0].scopeSha256 === scopeSha256 && closed[0].windowKey === previousWindowKey &&
    readbackSha256 === hash(closure) && closure.state === 'NEXT_SOURCE_WITHDRAWAL_INDEPENDENTLY_CONFIRMED' &&
    closure.scopeSha256 === scopeSha256 && closure.closure.state === 'never-started' && closure.closure.sourceGroupId === observedGroup &&
    closure.released?.absent === true && closure.absent?.absent === true && closure.absent.groupId === observedGroup &&
    closure.absent.groupName === manifest.resources.cloudShellName && closure.released.vpcId === manifest.resources.vpc &&
    closure.released.subnetId === manifest.resources.subnet && closure.released.sourceGroupId === observedGroup &&
    closure.deleted?.action === 'delete-security-group' && closure.deleted.groupId === observedGroup &&
    digest(closure.dependencyReadbackSha256) && instant(closure.observedAt) <= instant(prior.completedAtUtc), 'SOURCE_WITHDRAWAL');
  const lastNativeRenewal = json(files.lastNativeRenewal, 'PREVIOUS_RENEWAL');
  const { readbackSha256: renewalHash, ...renewal } = lastNativeRenewal;
  need(renewalHash === hash(renewal) && renewal.scopeSha256 === scopeSha256 &&
    renewal.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' && renewal.ordinal === 1 &&
    instant(opened[0].observedAtUtc) <= instant(renewal.observedAtUtc) && instant(renewal.observedAtUtc) < instant(closure.observedAt) &&
    renewal.expiresAt > instant(renewal.observedAtUtc) &&
    renewal.identity?.Account === manifest.identity.account && renewal.identity?.Arn === manifest.identity.principalArn &&
    renewal.identity?.UserId === manifest.identity.principalUserId, 'PREVIOUS_AUTH_CHAIN');
  return { previousWithdrawal: prior, closedSource: { groupId: observedGroup, eniId: null, windowKey: previousWindowKey,
    observedAt: closure.observedAt, readbackSha256 }, lastNativeRenewal };
}

/** Read the recorded approval and every exact inherited selector artifact without opening a slot. */
export function verifyFirstOpenRdsOnlySameNameApproval({ reviewBytes, approvalBytes, readArtifact, now = Date.now() } = {}) {
  need(reviewBytes instanceof Uint8Array && sha(reviewBytes) === firstOpenRdsOnlySameNameReviewSha256 &&
    typeof readArtifact === 'function' && Number.isSafeInteger(now), 'REVIEW');
  const review = json(reviewBytes, 'REVIEW');
  const approval = json(approvalBytes, 'APPROVAL');
  need(review.schema === reviewSchema && review.state === 'NOT_APPROVED' && approval?.schema === approvalSchema &&
    approval.scopeSha256 === firstOpenRdsOnlySameNameReviewSha256 && approval.confirmedInUserChat === true &&
    approval.attendsUntilIndependentStop === true && approval.privatePsqlHandoffByUser === true &&
    localTime(review.recordedAtLocalPowerShell) <= localTime(approval.observedAtLocal) &&
    localTime(approval.observedAtLocal) <= now && now < instant(review.timing.observationsLatestStartUtc), 'APPROVAL');

  const files = Object.fromEntries(Object.entries(review.binds).map(([key, reference]) => [key, readBound(reference, readArtifact)]));
  const manifest = json(files.actions, 'SELECTOR_REVIEW');
  const name = review.resources.cloudShellName;
  need(review.binds.actions.sha256 === firstOpenRdsOnlyNextReviewSha256 &&
    manifest.schema === 'techlong/t42-rds-only-next-source-field-review/v1' && manifest.state === 'NOT_APPROVED' &&
    isDeepStrictEqual(review.identity, manifest.identity) && isDeepStrictEqual(review.resources, manifest.resources) &&
    isDeepStrictEqual(review.timing, manifest.timing) && isDeepStrictEqual(review.timing.elapsedMinutes, elapsedMinutes) &&
    isDeepStrictEqual(review.budget, manifest.budget) && isDeepStrictEqual(review.exclusions, manifest.exclusions) &&
    review.requestLimits.directAwsReads === manifest.directAws.readMaximum &&
    review.requestLimits.directAwsWrites === manifest.directAws.writeMaximum &&
    isDeepStrictEqual(review.requestLimits.auth, manifest.approval.identityRenewal) &&
    isDeepStrictEqual(review.requestLimits.consoleActions, manifest.console.actions) &&
    review.requestLimits.consoleObservationsMaximum === manifest.console.independentStatusObservationsMaximum &&
    review.requestLimits.userTlsSessions === manifest.handoff.maximumTlsSessionsByUser &&
    review.requestLimits.executorTlsSessions === 0 && manifest.handoff.agentSessions === 0 &&
    review.requestLimits.executorSecretValueReads === 0 && manifest.handoff.awsSecret.maximumByExecutor === 0 &&
    review.requestLimits.actualUserSecretVersionRequiresSeparateApproval === true, 'INHERITED_SELECTORS');
  need(review.operatorReport.existingNamesakeDeleted === true && review.operatorReport.providerNameAvailabilityConfirmed === false &&
    review.operatorReport.requestedName === name && name === 'techlong-t42-rds-verify' &&
    review.selectorReuse.priorWindowKey === previousWindowKey && review.selectorReuse.sourceGroupAndEniMustBeNew === true &&
    review.selectorReuse.carryOverAttemptsOrQuota === false && review.firstConsoleCheck.beforeAnyNewCloudMutation === true &&
    review.firstConsoleCheck.additionalAwsReads === 0 && review.firstConsoleCheck.observation === manifest.console.observations[0], 'SOURCE_REUSE');

  const inherited = Object.fromEntries(Object.entries(manifest.binds).map(([key, reference]) => [key, readBound(reference, readArtifact)]));
  for (const reference of [manifest.handoff.ca, manifest.handoff.sql, ...manifest.stages.map(stage => stage.template)]) {
    readBound(reference, readArtifact);
  }
  const earliest = json(inherited.sourceClosed, 'FIRST_WITHDRAWAL');
  need(earliest.windowKey === oldestWindowKey && earliest.eniState.released === true && earliest.independentGroupStatus.absent === true &&
    earliest.paidWriteAttempted === false && earliest.group !== review.selectorReuse.excludePriorGroup &&
    /^[a-z]+-[0-9a-f]{17}$/.test(earliest.eniState.eniId), 'FIRST_WITHDRAWAL');
  const prior = verifyPriorField({ review, manifest, files });
  need(instant(prior.previousWithdrawal.completedAtUtc) <= localTime(review.operatorReport.recordedAtLocalPowerShell) &&
    localTime(review.operatorReport.recordedAtLocalPowerShell) <= localTime(review.recordedAtLocalPowerShell), 'RECORD_TIMELINE');
  const values = freeze({ review, manifest, approval, ...prior, priorSource: { groupId: prior.closedSource.groupId, eniId: earliest.eniState.eniId },
    additionalPreviousSource: { groupId: earliest.group, eniId: earliest.eniState.eniId, windowKey: oldestWindowKey } });
  return Object.freeze({ ...values, actionBytes: Buffer.from(files.actions), selectorSha256: review.binds.actions.sha256,
    scopeSha256: firstOpenRdsOnlySameNameReviewSha256, approvalSha256: sha(approvalBytes) });
}

/** Bind a distinct same-name trial only after the human's first console observation and CLI proof. */
export function bindFirstOpenRdsOnlySameNameScope({ reviewBytes, approvalBytes, consoleReceiptBytes, openedAt, actor,
  readArtifact, now = Date.now() } = {}) {
  const confirmed = verifyFirstOpenRdsOnlySameNameApproval({ reviewBytes, approvalBytes, readArtifact, now });
  const { review, manifest, approval, approvalSha256, scopeSha256, selectorSha256, priorSource, additionalPreviousSource, closedSource } = confirmed;
  const consoleReceipt = json(consoleReceiptBytes, 'CONSOLE_RECORD');
  const admitted = localTime(openedAt);
  const consoleAt = localTime(consoleReceipt?.observedAtLocal);
  const { account, region, consolePrincipalArn } = manifest.identity;
  need(Number.isSafeInteger(admitted) && admitted <= now && now - admitted <= 30_000 &&
    admitted < instant(review.timing.observationsLatestStartUtc), 'OPEN_CLOCK');
  need(consoleReceipt?.schema === consoleSchema && consoleReceipt.scopeSha256 === scopeSha256 &&
    consoleReceipt.userConfirmed === true && consoleReceipt.namesakeAbsent === true && consoleReceipt.networkPreserved === true &&
    consoleReceipt.account === account && consoleReceipt.region === region && consoleReceipt.principalArn === consolePrincipalArn &&
    consoleReceipt.cloudShellName === manifest.resources.cloudShellName &&
    localTime(approval.observedAtLocal) <= consoleAt && consoleAt <= admitted, 'CONSOLE_READY');
  const windowKey = iso(admitted).slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const window = Object.freeze({ openedAt: admitted, ...Object.fromEntries(Object.entries(elapsedMinutes)
    .map(([key, value]) => [key, admitted + value * minute])) });
  need(![oldestWindowKey, previousWindowKey].includes(windowKey) && actor?.cliIdentityVerified === true &&
    actor.consoleIdentityVerified === true && actor.withdrawalReserved === true &&
    ['account', 'region', 'profile', 'principalArn', 'principalUserId', 'consolePrincipalArn']
      .every(key => actor[key] === manifest.identity[key]) &&
    instant(actor.identityObservedAt) <= admitted && instant(actor.identityObservedAt) >= admitted - 5 * 60 * minute &&
    instant(actor.consoleObservedAt) === consoleAt && instant(actor.outerExpiresAt) >= window.independentStopBy, 'ACTOR_OR_RESERVE');
  const scope = Object.freeze({ manifest, authorityManifest: review, scopeSha256, selectorSha256, approvalSha256, consoleReceiptSha256: sha(consoleReceiptBytes),
    window, windowKey, priorSource, additionalPreviousSource, closedSource });
  scoped.add(scope);
  return scope;
}

export function isFirstOpenRdsOnlySameNameScope(scope) {
  return scoped.has(scope);
}

/** Require fresh active source and retirement capacity before issuing the first paid operation. */
export function assertFirstOpenRdsOnlySameNamePaidForward({ scope, sourceEvidence, sourcePreparation, remainingReads, remainingWrites,
  now = Date.now() } = {}) {
  need(scoped.has(scope) && Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.paidForwardSubmitBy,
    'PAID_WINDOW');
  need(Number.isSafeInteger(remainingReads) && remainingReads >= 117 && remainingReads <= scope.manifest.directAws.readMaximum &&
    remainingWrites === 10, 'PAID_RESERVE');
  const { readbackSha256, ...isolated } = sourcePreparation?.isolatedReadback ?? {};
  need(digest(readbackSha256) && hash(isolated) === readbackSha256 && digest(isolated.providerReadbackSha256) &&
    isolated.phase === 'isolated' && isolated.groupId === sourcePreparation.sourceGroupId &&
    isolated.ingressCount === 0 && isolated.egressCount === 0 && sourceEvidence?.sourceGroupId === isolated.groupId &&
    instant(sourceEvidence.observedAt) <= now, 'SOURCE_ISOLATION');
  const binding = projectFirstOpenRdsOnlySourceBinding({ ...sourceEvidence, openedAt: scope.window.openedAt,
    sourceReadyBy: scope.window.sourceReadyBy });
  need([scope.priorSource, scope.additionalPreviousSource].every(previous =>
    binding.sourceGroupId !== previous.groupId && binding.eniId !== previous.eniId), 'SOURCE_ALREADY_RETIRED');
  const facts = { state: 'RDS_ONLY_PAID_FORWARD_READY', scopeSha256: scope.scopeSha256, selectorSha256: scope.selectorSha256,
    windowKey: scope.windowKey, sourceBindingSha256: binding.readbackSha256, sourceIsolationSha256: readbackSha256,
    sourceGroupId: binding.sourceGroupId, environmentId: binding.environmentId, sessionId: binding.sessionId, eniId: binding.eniId,
    observedAt: iso(now), paidForwardSubmitBy: iso(scope.window.paidForwardSubmitBy), withdrawalSubmitBy: iso(scope.window.retirementSubmitBy),
    independentStopBy: iso(scope.window.independentStopBy) };
  return Object.freeze({ ...facts, readbackSha256: hash(facts), binding });
}
