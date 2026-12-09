import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isFirstOpenRdsOnlyReadinessRefreshReceipt } from './first-open-rds-only-readiness-refresh.mjs';
import { projectFirstOpenRdsOnlySourceBinding } from './first-open-rds-only-source-binding.mjs';

export const firstOpenRdsOnlyFreshReviewSha256 = 'fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11';

const selectorSha256 = 'b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2';
const previousSha256 = 'dc069ec3ab16912ed64338baefdcc5aa4a262c53a3ed8d57d9412473657e07e4';
const reviewSchema = 'techlong/t42-rds-only-same-name-fresh-readiness-review/v1';
const approvalSchema = 'techlong/t42-rds-only-same-name-fresh-readiness-approval/v1';
const consoleSchema = 'techlong/t42-rds-only-same-name-console-ready/v1';
const minute = 60_000;
const scopes = new WeakSet();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isGroup = value => typeof value === 'string' && /^sg-[0-9a-f]{17}$/.test(value);
const isEni = value => typeof value === 'string' && /^eni-[0-9a-f]{17}$/.test(value);
const instant = value => Number.isSafeInteger(value) ? value :
  typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const localTime = value => typeof value === 'string' && /[+-]\d\d:\d\d$/.test(value) ? instant(value) : NaN;
const iso = value => new Date(value).toISOString();
const sealNames = ['identity', 'pre-start-stack'];

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_FRESH_SCOPE_' + reason);
}

function json(bytes, label) {
  need(bytes instanceof Uint8Array, label);
  try { return JSON.parse(Buffer.from(bytes).toString('utf8')); }
  catch { throw Error('T42_RDS_ONLY_FRESH_SCOPE_' + label); }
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

function closures({ files, earlier, manifest, review, readArtifact }) {
  const latest = json(files.previousWithdrawn, 'LATEST_CLOSURE');
  const latestExpected = review.latestClosedSource;
  need(latest.scopeSha256 === previousSha256 && latest.windowKey === latestExpected.windowKey && latest.charged === false &&
    latest.sourceClosed === true && latest.independentStop === false && latest.actualRequests.uncertainWrite === false &&
    latest.actualRequests.byKey['source-delete'] === 1 && latest.actualRequests.byKey['forward-execute'] === undefined &&
    latestExpected.closed === true && latestExpected.noRdsStarted === true && latestExpected.olderRetiredSourcesRemainExcluded === true,
    'LATEST_CLOSURE');
  let rows;
  try { rows = Buffer.from(files.previousObservations).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)); }
  catch { throw Error('T42_RDS_ONLY_FRESH_SCOPE_PREVIOUS_OBSERVATIONS'); }
  const withdrawals = rows.filter(row => row.state === 'SOURCE_WITHDRAWAL_CONFIRMED');
  const latestEvent = withdrawals[0];
  const { readbackSha256, ...readback } = latestEvent?.readback ?? {};
  need(withdrawals.length === 1 && latestEvent.scopeSha256 === previousSha256 && latestEvent.windowKey === latest.windowKey &&
    readbackSha256 === hash(readback) && readback.scopeSha256 === previousSha256 &&
    readback.state === 'NEXT_SOURCE_WITHDRAWAL_INDEPENDENTLY_CONFIRMED' &&
    readback.closure?.state === 'closed-no-ids' && readback.closure.sourceGroupId === latestExpected.groupId &&
    readback.released?.absent === true && readback.released?.vpcId === review.resources.vpc &&
    readback.released?.subnetId === review.resources.subnet && readback.absent?.absent === true &&
    readback.deleted?.groupId === latestExpected.groupId && readback.absent?.groupId === latestExpected.groupId &&
    readback.absent?.groupName === review.resources.cloudShellName && digest(readback.dependencyReadbackSha256) &&
    instant(readback.observedAt) <= instant(latest.completedAtUtc) &&
    instant(latest.completedAtUtc) < instant(review.timing.priorClosedLatestStartUtc) &&
    instant(review.timing.priorClosedLatestStartUtc) < localTime(review.recordedAtLocalPowerShell), 'LATEST_WITHDRAWAL');
  const middle = json(readBound(earlier.binds.withdrawal, readArtifact), 'MIDDLE_CLOSURE');
  const oldest = json(readBound(manifest.binds.sourceClosed, readArtifact), 'OLDEST_CLOSURE');
  need(middle.scopeSha256 === selectorSha256 && middle.windowKey === earlier.selectorReuse.priorWindowKey &&
    middle.charged === false && middle.sourceClosed === true && middle.actualRequests?.byKey?.['source-delete'] === 1 &&
    middle.actualRequests.byKey['forward-execute'] === undefined && instant(middle.completedAtUtc) < instant(latest.completedAtUtc) &&
    oldest.windowKey === '20261130-1929' && oldest.eniState?.released === true &&
    oldest.independentGroupStatus?.absent === true && oldest.paidWriteAttempted === false &&
    instant(oldest.observedAtUtc) < instant(middle.completedAtUtc) && isEni(oldest.eniState.eniId), 'OLDER_WITHDRAWALS');
  const retiredSources = [
    { groupId: latestExpected.groupId, environmentId: latestExpected.environmentId, windowKey: latest.windowKey },
    { groupId: earlier.selectorReuse.excludePriorGroup, windowKey: middle.windowKey },
    { groupId: oldest.group, eniId: oldest.eniState.eniId, windowKey: oldest.windowKey },
  ];
  need(retiredSources.every(source => isGroup(source.groupId) && /^\d{8}-\d{4}$/.test(source.windowKey)) &&
    new Set(retiredSources.map(source => source.groupId)).size === retiredSources.length, 'CLOSED_IDENTIFIERS');
  return { retiredSources, closedSource: { ...retiredSources[0], readbackSha256, observedAt: readback.observedAt } };
}

/** Verify actual new approval and its immutable action sources without claiming a slot. */
export function verifyFirstOpenRdsOnlyFreshApproval({ reviewBytes, approvalBytes, readArtifact, now = Date.now() } = {}) {
  need(reviewBytes instanceof Uint8Array && sha(reviewBytes) === firstOpenRdsOnlyFreshReviewSha256 &&
    typeof readArtifact === 'function' && Number.isSafeInteger(now), 'REVIEW');
  const review = json(reviewBytes, 'REVIEW');
  const approval = json(approvalBytes, 'APPROVAL');
  need(review.schema === reviewSchema && review.state === 'PENDING_EXACT_USER_APPROVAL' &&
    approval?.schema === approvalSchema && approval.scopeSha256 === firstOpenRdsOnlyFreshReviewSha256 &&
    approval.confirmedInUserChat === true && approval.attendsUntilIndependentStop === true && approval.privatePsqlHandoffByUser === true &&
    localTime(review.recordedAtLocalPowerShell) <= localTime(approval.observedAtLocal) && localTime(approval.observedAtLocal) <= now,
    'APPROVAL');
  const files = Object.fromEntries(Object.entries(review.binds).map(([key, reference]) => [key, readBound(reference, readArtifact)]));
  const manifest = json(files.selectors, 'SELECTOR_REVIEW');
  const earlier = json(files.previousScope, 'PREVIOUS_REVIEW');
  need(review.binds.selectors.sha256 === selectorSha256 && review.binds.previousScope.sha256 === previousSha256 &&
    manifest.schema === 'techlong/t42-rds-only-next-source-field-review/v1' && manifest.state === 'NOT_APPROVED' &&
    isDeepStrictEqual(review.identity, manifest.identity) && isDeepStrictEqual(review.resources, manifest.resources) &&
    isDeepStrictEqual(review.budget, manifest.budget) && isDeepStrictEqual(review.exclusions, manifest.exclusions) &&
    isDeepStrictEqual(review.timing.elapsedMinutes, manifest.timing.elapsedMinutes) && review.timing.noExtensionOrReplay === true &&
    review.timing.priorClosedLatestStartUtc === earlier.timing.observationsLatestStartUtc &&
    review.timing.priorClosedLatestStartUtc === manifest.timing.observationsLatestStartUtc, 'INHERITED_SELECTORS');
  const priorReadiness = json(files.previousReadinessSelectors, 'READINESS_SELECTORS');
  const additional = review.directAws.onlyAdd;
  const seen = new Set(sealNames);
  need(review.directAws.inheritedReadMaximum === manifest.directAws.readMaximum && review.directAws.additionalReadMaximum === 11 &&
    review.directAws.readMaximum === manifest.directAws.readMaximum + 11 && review.directAws.readMaximum === 154 &&
    review.directAws.writeMaximum === manifest.directAws.writeMaximum && review.directAws.writeMaximum === 12 &&
    review.directAws.noRetries === true && review.directAws.noImplicitPages === true &&
    review.readiness.actualFreshReadsRequired === true && review.readiness.paidForwardRequiresOriginal117ReadAnd10WriteReserve === true &&
    additional.length === 11, 'READINESS_SCOPE');
  for (const { after, ...request } of additional) {
    const historic = priorReadiness.readinessRequests.find(row => row.key === request.key);
    need(!seen.has(request.key) && isDeepStrictEqual(request, historic) && request.max === 1 && after.includes('identity') &&
      after.every(key => seen.has(key)), 'ADDITIONAL_READ');
    seen.add(request.key);
  }
  need(review.authentication.freshProfileLoginByUser === true && review.authentication.loginBracketMaximumSeconds === 120 &&
    isDeepStrictEqual(review.authentication.proof, manifest.approval.identityRenewal.fallback) &&
    review.authentication.proofMaximum === 3 && review.authentication.refreshWhileActiveMaximum === 12 &&
    review.authentication.pairedStsMaximum === 12 && review.source.oneOriginalName === manifest.resources.cloudShellName &&
    review.source.firstConsoleObservationExtraAwsReadMaximum === 0 && review.source.acceptsSessionCredentials === false &&
    review.source.usesPriorSource === false && isDeepStrictEqual(review.source.consoleActions, manifest.console.actions) &&
    review.handoff.userMaxTls === manifest.handoff.maximumTlsSessionsByUser && review.handoff.userSecretVersionSeparateApproval === true &&
    review.handoff.executingAgentSecretReads === 0 && review.handoff.executingAgentSqlSessions === 0, 'ACTOR_ACTIONS');
  for (const reference of [...Object.values(manifest.binds), manifest.handoff.ca, manifest.handoff.sql, ...manifest.stages.map(stage => stage.template)]) {
    readBound(reference, readArtifact);
  }
  const historical = closures({ files, earlier, manifest, review, readArtifact });
  const fields = freeze({ review, manifest, approval, ...historical });
  return Object.freeze({ ...fields, actionBytes: Buffer.from(files.selectors), selectorSha256,
    scopeSha256: firstOpenRdsOnlyFreshReviewSha256, approvalSha256: sha(approvalBytes) });
}

/** Open this fresh scope only after current login proof and the actual exact console inventory observation. */
export function bindFirstOpenRdsOnlyFreshScope({ reviewBytes, approvalBytes, consoleReceiptBytes, openedAt, actor,
  readArtifact, now = Date.now() } = {}) {
  const { review, manifest, approval, approvalSha256, scopeSha256, retiredSources, closedSource } =
    verifyFirstOpenRdsOnlyFreshApproval({ reviewBytes, approvalBytes, readArtifact, now });
  const consoleReceipt = json(consoleReceiptBytes, 'CONSOLE_RECORD');
  const admitted = localTime(openedAt);
  const approvalAt = localTime(approval.observedAtLocal);
  const consoleAt = localTime(consoleReceipt?.observedAtLocal);
  const { account, region, consolePrincipalArn } = manifest.identity;
  need(Number.isSafeInteger(admitted) && admitted <= now && now - admitted <= 30_000 && approvalAt <= admitted, 'OPEN_CLOCK');
  need(consoleReceipt?.schema === consoleSchema && consoleReceipt.scopeSha256 === scopeSha256 &&
    consoleReceipt.userConfirmed === true && consoleReceipt.namesakeAbsent === true && consoleReceipt.networkPreserved === true &&
    consoleReceipt.account === account && consoleReceipt.region === region && consoleReceipt.principalArn === consolePrincipalArn &&
    consoleReceipt.cloudShellName === manifest.resources.cloudShellName && approvalAt <= consoleAt && consoleAt <= admitted, 'CONSOLE_READY');
  const windowKey = iso(admitted).slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const window = Object.freeze({ openedAt: admitted, ...Object.fromEntries(Object.entries(review.timing.elapsedMinutes)
    .map(([key, value]) => [key, admitted + value * minute])) });
  const identityAt = instant(actor?.identityObservedAt);
  need(retiredSources.every(source => source.windowKey !== windowKey) && actor?.cliIdentityVerified === true &&
    actor.consoleIdentityVerified === true && actor.withdrawalReserved === true &&
    ['account', 'region', 'profile', 'principalArn', 'principalUserId', 'consolePrincipalArn']
      .every(key => actor[key] === manifest.identity[key]) &&
    approvalAt <= identityAt && identityAt <= admitted && admitted - identityAt < review.readiness.maxHistoricalAgeMs &&
    instant(actor.consoleObservedAt) === consoleAt && instant(actor.outerExpiresAt) >= window.independentStopBy, 'ACTOR_OR_RESERVE');
  const [latest, additionalPreviousSource, oldest] = retiredSources;
  const priorSource = Object.freeze({ ...latest, eniId: oldest.eniId });
  const scope = Object.freeze({ manifest, authorityManifest: review, scopeSha256, selectorSha256, approvalSha256,
    consoleReceiptSha256: sha(consoleReceiptBytes), window, windowKey, priorSource, additionalPreviousSource, retiredSources, closedSource });
  scopes.add(scope);
  return scope;
}

export function isFirstOpenRdsOnlyFreshScope(scope) {
  return scopes.has(scope);
}

/** Admit paid work only with all fresh targeted checks, new isolated source, and exit reserve. */
export function assertFirstOpenRdsOnlyFreshPaidForward({ scope, readiness, sourceEvidence, sourcePreparation,
  remainingReads, remainingWrites, now = Date.now() } = {}) {
  need(scopes.has(scope) && Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.paidForwardSubmitBy, 'PAID_WINDOW');
  need(Number.isSafeInteger(remainingReads) && remainingReads >= 117 && remainingReads <= scope.manifest.directAws.readMaximum &&
    remainingWrites === 10, 'PAID_RESERVE');
  const { readbackSha256: readinessHash, ...ready } = readiness ?? {};
  const began = instant(ready.startedAtUtc);
  const observed = instant(ready.observedAtUtc);
  const rows = scope.authorityManifest.directAws.onlyAdd;
  need(isFirstOpenRdsOnlyReadinessRefreshReceipt(readiness, scope) && digest(readinessHash) && readinessHash === hash(ready) &&
    ready.state === 'RDS_ONLY_FRESH_READINESS_CONFIRMED' && ready.scopeSha256 === scope.scopeSha256 && ready.windowKey === scope.windowKey &&
    began >= scope.window.openedAt && began <= observed && observed < scope.window.sourceReadyBy && observed <= now &&
    ready.reads === rows.length && ready.maximum === rows.length && Array.isArray(ready.rows) && ready.rows.length === rows.length &&
    rows.every((row, index) => {
      const result = ready.rows[index];
      const when = instant(result?.observedAt);
      return result?.key === row.key && result.passed === true && when >= began && when <= observed;
    }), 'FRESH_READINESS');
  const { readbackSha256, ...isolated } = sourcePreparation?.isolatedReadback ?? {};
  need(digest(readbackSha256) && hash(isolated) === readbackSha256 && digest(isolated.providerReadbackSha256) &&
    isolated.phase === 'isolated' && isolated.groupId === sourcePreparation.sourceGroupId &&
    isolated.ingressCount === 0 && isolated.egressCount === 0 && sourceEvidence?.sourceGroupId === isolated.groupId &&
    instant(sourceEvidence.observedAt) <= now, 'SOURCE_ISOLATION');
  const binding = projectFirstOpenRdsOnlySourceBinding({ ...sourceEvidence, openedAt: scope.window.openedAt,
    sourceReadyBy: scope.window.sourceReadyBy });
  need(instant(binding.idProof.createdAt) >= observed, 'SOURCE_BEFORE_FRESH_READINESS');
  need(scope.retiredSources.every(source => binding.sourceGroupId !== source.groupId && binding.eniId !== source.eniId &&
    binding.environmentId !== source.environmentId), 'SOURCE_ALREADY_RETIRED');
  const facts = { state: 'RDS_ONLY_PAID_FORWARD_READY', scopeSha256: scope.scopeSha256, selectorSha256,
    windowKey: scope.windowKey, readinessSha256: readinessHash, sourceBindingSha256: binding.readbackSha256,
    sourceIsolationSha256: readbackSha256, sourceGroupId: binding.sourceGroupId, environmentId: binding.environmentId,
    sessionId: binding.sessionId, eniId: binding.eniId, observedAt: iso(now), paidForwardSubmitBy: iso(scope.window.paidForwardSubmitBy),
    withdrawalSubmitBy: iso(scope.window.retirementSubmitBy), independentStopBy: iso(scope.window.independentStopBy) };
  return Object.freeze({ ...facts, readbackSha256: hash(facts), binding });
}
