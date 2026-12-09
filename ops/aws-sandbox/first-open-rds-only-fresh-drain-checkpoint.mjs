import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonicalJson } from './scripts/verify-change-set-template.mjs';
import { restoreFirstOpenRdsOnlyFreshForwardCheckpoint } from './first-open-rds-only-fresh-forward-checkpoint.mjs';

const folder = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness.field';
const authority = 'fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11';
const windowKey = '20261201-0422';
const code = 'T42_RDS_ONLY_NEXT_FIELD_RDS_CLIENT_COUNT_UNCONFIRMED';
export const firstOpenRdsOnlyFreshDrainSupplementSha256 = 'a400ffb0f9456c9908c3c9c7239e67f3baa99523a387ea83fc9c3d8db83ab27b';
const hashes = Object.freeze({
  '.forward-continuation.attempt.json': 'db4fd4c8064c102aed2e2f37f182b776cccd2224c1f9338af14223b7b068689f',
  '.forward-continuation.events.ndjson': 'a3889598521530074c97c8235af908f9bca1051b01993f4598b2a3a021c282c0',
  '.forward-continuation.result.json': 'a4423a17e2f470f5f0309e0ed5b2c5e26ce429b92052d24f8859b6557952cb50',
  '.input-6.json': '4c8ed2e56d3e93493585a443c222e48cc99e9aae93dc1aee2445528ec1ee7614',
  '.psql-zero-before-original-observation.json': '46d074aaee26e45156bd6056b0c58ee37c14af63832a11ebef2aaf2c11dda658',
  '.drain-classification.supplement.pending.json': firstOpenRdsOnlyFreshDrainSupplementSha256,
  '.drain-classification.supplement.approved.json': 'daa23a831ce7f3ab769e85c8e04817c694b7ccb0bd6ee70ef6aa08e650a5896a',
  '.drain-classification.before.json': '43c169798701c8ca1a6961f17e6e83e1f4ec1cd3ee68650a77ca2f81ca0ac2ab',
  '.drain-cutoff.result.json': '98d5028f400b588ab88c345cc207874edb900963489e7e5eeb01313982a766d1',
});
const addedKeys = ['forward-execute-poll', 'forward-independent-change', 'forward-independent-stack', 'forward-independent-original',
  'forward-independent-bindings', 'rds-forward', 'rds-secret-metadata', 'rds-secret-permission', 'target-ingress',
  'source-permit-egress', 'source-rules', 'target-permit-ingress', 'target-ingress', 'rds-before-disarm'];
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const canonicalHash = value => sha(canonicalJson(value));
const digest = value => /^[0-9a-f]{64}$/.test(value ?? '');
const iso = millis => new Date(millis).toISOString();
const time = value => Date.parse(value);
const checkpoints = new WeakMap();
const archivedHolds = new WeakSet();

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_FRESH_DRAIN_CHECKPOINT_' + reason);
}

function json(bytes) {
  need(bytes instanceof Uint8Array, 'ARTIFACT');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function checked(suffix, readArtifact) {
  const bytes = readArtifact(folder + stem + suffix);
  need(bytes instanceof Uint8Array && hashes[suffix] === sha(bytes), 'ARTIFACT_DIGEST');
  return bytes;
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function sealed(value, project = canonicalHash) {
  const { readbackSha256, ...facts } = value ?? {};
  return digest(readbackSha256) && readbackSha256 === project(facts);
}

function one(rows, predicate, reason) {
  const found = rows.filter(predicate);
  need(found.length === 1, reason);
  return found[0];
}

function claimName(key, ordinal, namespace = 'aws') {
  return stem + '.' + namespace + '-' + key.replaceAll(':', '-') + '-' + ordinal + '.attempt.json';
}

function verifySupplement({ scope, readArtifact, now, stoppedAt, target, initial }) {
  const review = json(checked('.drain-classification.supplement.pending.json', readArtifact));
  const approval = json(checked('.drain-classification.supplement.approved.json', readArtifact));
  const unfilteredBytes = checked('.psql-zero-before-original-observation.json', readArtifact);
  const unfiltered = json(unfilteredBytes);
  const classificationBefore = json(checked('.drain-classification.before.json', readArtifact));
  const preparedAt = time(review.recordedAtLocalPowerShell);
  const approvedAt = time(approval.observedAtLocal);
  const beforeDisarm = scope.window.retirementSubmitBy - 27 * 60_000;
  const afterDisarm = scope.window.retirementSubmitBy - 24 * 60_000;
  const { manual, limits, instance } = review;
  need(review.schema === 'techlong/t42-rds-only-drain-classification-supplement/v1' &&
    review.state === 'PENDING_EXACT_USER_APPROVAL' && review.linkedScopeSha256 === authority && review.windowKey === windowKey &&
    approval.schema === 'techlong/t42-rds-only-drain-classification-supplement-approval/v1' &&
    approval.scopeSha256 === firstOpenRdsOnlyFreshDrainSupplementSha256 && approval.linkedScopeSha256 === authority &&
    approval.windowKey === windowKey && approval.confirmedInUserChat === true && approval.requestsResume === true &&
    preparedAt <= approvedAt && stoppedAt <= approvedAt && approvedAt <= now && now < beforeDisarm, 'SUPPLEMENT_AUTHORITY');
  need(instance.arn === target.dbInstanceArn && instance.dbiResourceId === target.dbiResourceId &&
    instance.endpoint === target.endpoint && instance.database === target.database && instance.role === target.masterUsername &&
    instance.port === target.port && initial.dbiResourceId === instance.dbiResourceId && initial.endpoint === instance.endpoint &&
    initial.database === instance.database && initial.role === instance.role && initial.port === instance.port &&
    initial.clientCount === review.basis.firstUnfilteredObservation.rawOtherClientSessions &&
    sha(unfilteredBytes) === review.basis.firstUnfilteredObservation.sha256 &&
    unfiltered.scopeSha256 === authority && unfiltered.windowKey === windowKey &&
    unfiltered.dbiResourceId === instance.dbiResourceId && unfiltered.endpoint === instance.endpoint &&
    unfiltered.openAggregateClientSessions === initial.clientCount && unfiltered.qualifiedForOriginalZeroGate === false &&
    time(unfiltered.observedAtLocal) <= preparedAt &&
    initial.clientCount === 2 && review.basis.firstUnfilteredObservation.blocked === true &&
    manual.additionalBeforeDisarmTlsAttemptsMaximum === 1 && manual.originalAfterDisarmTlsAttemptsMaximum === 1 &&
    manual.totalTlsAttemptsRemainWithinOriginal6 === true && manual.makeSqlWrites === false &&
    manual.additionalSecretValueReadsMaximum === 0 && sha(manual.exactSql) === manual.sqlSha256 &&
    limits.additionalAwsControlPlaneReads === 0 && limits.additionalAwsWrites === 0 && limits.budgetUsd === 5 &&
    limits.originalDeadlinesUnchanged === true && time(limits.beforeLocal) === beforeDisarm && time(limits.afterLocal) === afterDisarm &&
    time(limits.retirementSubmitByUtc) === scope.window.retirementSubmitBy &&
    time(limits.independentStopByUtc) === scope.window.independentStopBy, 'SUPPLEMENT_BOUNDS');
  need(classificationBefore.scopeSha256 === authority && classificationBefore.windowKey === windowKey &&
    classificationBefore.classificationScopeSha256 === firstOpenRdsOnlyFreshDrainSupplementSha256 &&
    isDeepStrictEqual(classificationBefore.instance, instance) && classificationBefore.phase === 'before-disarm' &&
    time(classificationBefore.observedAtLocal) >= approvedAt && time(classificationBefore.observedAtLocal) <= now &&
    classificationBefore.totalOtherClientSessions === 2 && classificationBefore.rdsManagedLoopbackClientSessions === 0 &&
    classificationBefore.otherClientSessions === 2 && classificationBefore.withdrawalQualified === false, 'CLASSIFICATION_HOLD');
  return { supplement: review, approval, beforeDisarm, afterDisarm, classificationBefore, usedSupplementBeforeTlsAttempts: 1,
    clientZeroConfirmed: false };
}

function projectHeldDrain({ scope, readArtifact, listAttemptNames, now } = {}) {
  need(scope?.scopeSha256 === authority && scope.windowKey === windowKey && typeof readArtifact === 'function' &&
    Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.retirementSubmitBy &&
    Array.isArray(listAttemptNames), 'SCOPE_OR_CLOCK');
  const claim = json(checked('.forward-continuation.attempt.json', readArtifact));
  const result = json(checked('.forward-continuation.result.json', readArtifact));
  const initialDrain = json(checked('.input-6.json', readArtifact));
  const rows = Buffer.from(checked('.forward-continuation.events.ndjson', readArtifact)).toString('utf8').trim()
    .split(/\r?\n/).map(line => JSON.parse(line));
  const inScope = value => value?.scopeSha256 === authority && value.windowKey === windowKey;
  const due = Object.fromEntries(Object.entries(scope.window).map(([key, value]) => [key, iso(value)]));
  const completed = time(result.completedAtUtc);
  const resumed = time(claim.resumedAtLocal);
  const totals = result.actualRequests;
  need(inScope(claim) && inScope(result) && inScope(initialDrain) && rows.every(inScope) && isDeepStrictEqual(claim.dueUtc, due) &&
    time(claim.openedAtLocal) === scope.window.openedAt && claim.carriedPreflightReads === 13 &&
    claim.carriedSourceWrites === 2 && claim.carriedForwardWrites === 2 && claim.sourceResuming === false &&
    claim.forwardResuming === true && resumed < scope.window.forwardFreezeBy && resumed < completed && completed <= now &&
    result.outcome === 'INCOMPLETE' && result.code === code && result.charged === true && result.sourceClosed === false &&
    result.independentStop === false && result.usedOperator === true &&
    totals.totalReads === 57 && totals.reads === 46 && totals.readinessReads === 11 && totals.writes === 6 &&
    totals.remainingReads === 97 && totals.remainingWrites === 6 && totals.uncertainWrite === false &&
    result.authUsage.fallbackReads === 3 && result.authUsage.nativeRefreshReserveUsed === 4 &&
    result.authUsage.stsReserveUsed === 4, 'CONTINUATION_COUNTS');
  let lastEvent = resumed;
  for (const event of rows) {
    const current = time(event.observedAtUtc);
    need(current >= lastEvent && current <= completed, 'EVENT_CHRONOLOGY');
    lastEvent = current;
  }
  need(rows[0].state === 'FIELD_RESUMED' && isDeepStrictEqual(rows[0].dueUtc, due) &&
    rows[1].state === 'PREFLIGHT_RESTORED' && rows[1].checks === 13 &&
    rows[2].state === 'SOURCE_AND_READINESS_RESTORED' && rows.at(-1).state === 'FIELD_STOPPED', 'CONTINUATION_SEQUENCE');
  const claims = rows.filter(row => row.state === 'REQUEST_CLAIMED' && row.namespace === 'aws');
  need(isDeepStrictEqual(claims.map(row => row.key), addedKeys), 'CLAIM_SEQUENCE');
  const addedFiles = claims.map(({ key, ordinal }) => claimName(key, ordinal));
  const previousFiles = listAttemptNames.filter(name => !addedFiles.includes(name));
  need(listAttemptNames.length === 63 && isDeepStrictEqual([...listAttemptNames].sort(), [...previousFiles, ...addedFiles].sort()), 'ATTEMPT_INVENTORY');
  const forwardCheckpoint = restoreFirstOpenRdsOnlyFreshForwardCheckpoint({ scope, readArtifact, listAttemptNames: previousFiles, now: resumed });
  const counts = new Map(forwardCheckpoint.attempts.map(({ key, ordinal }) => [key, ordinal]));
  const additional = claims.map(({ key, ordinal, isWrite, observedAtUtc }, index) => {
    const request = json(readArtifact(folder + addedFiles[index]));
    const expectedOrdinal = (counts.get(key) ?? 0) + 1;
    counts.set(key, expectedOrdinal);
    const shouldWrite = key === 'source-permit-egress' || key === 'target-permit-ingress';
    need(request.scopeSha256 === authority && request.key === key && request.ordinal === ordinal && ordinal === expectedOrdinal &&
      request.isWrite === isWrite && isWrite === shouldWrite && time(request.attemptedAtUtc) >= resumed &&
      time(request.attemptedAtUtc) <= time(observedAtUtc), 'ATTEMPT_CLAIM');
    return request;
  });
  const attempts = [...forwardCheckpoint.attempts, ...additional];
  need(isDeepStrictEqual(Object.fromEntries(counts), totals.byKey), 'CONSUMED_COUNTS');

  const stage = one(rows, row => row.state === 'STAGE_RECEIPT', 'FORWARD_RECEIPT').receipt;
  const target = one(rows, row => row.state === 'TARGET_CONFIRMED', 'RDS_RECEIPT').readback;
  const { sourceCheckpoint, sourceBinding, sourcePreparation, preflight, readiness } = forwardCheckpoint;
  const { resources, stages, handoff } = scope.manifest;
  const terminal = one(rows, row => row.state === 'FORWARD_RECOVERY_STATUS', 'FORWARD_TERMINAL');
  need(sealed(stage) && stage.state === 'confirmed' && stage.phase === 'forward' && stage.trialScopeSha256 === authority &&
    stage.windowKey === windowKey && stage.stackId === resources.stackId && stage.stackStatus === 'UPDATE_COMPLETE' &&
    stage.changeSetArn === forwardCheckpoint.changeSetArn && stage.templateSha256 === stages[0].template.sha256 &&
    stage.predecessorTemplateSha256 === preflight.snapshot.templateSha256 &&
    terminal.ordinal === 7 && terminal.stackStatus === stage.stackStatus && terminal.lastUpdatedAt === stage.lastUpdatedAt &&
    time(stage.startedAt) === forwardCheckpoint.forwardExecuteSubmittedAt && time(stage.observedAt) < scope.window.forwardFreezeBy &&
    Object.keys(stage.bindings).length === 9 && digest(stage.independentProviderReadbacksSha256), 'INSTALLED_LINEAGE');
  need(sealed(target) && target.state === 'RDS_TARGET_CONFIRMED' && target.status === 'available' &&
    target.dbInstanceIdentifier === resources.dbName && target.dbInstanceArn === resources.dbArn && target.deletionProtection === true &&
    target.targetGroupId === stage.bindings.FirstOpenPostgresSecurityGroup.physicalId &&
    target.targetGroupId === target.finalIdentifiers.targetRdsGroupId && target.dbiResourceId === target.finalIdentifiers.newDbiResourceId &&
    target.port === resources.port && target.database === handoff.roles.controlDatabase && target.masterUsername === handoff.roles.administrator &&
    target.engineVersion === '16.14' && target.vpcId === resources.vpc &&
    target.trialStartedAt === stage.startedAt && time(target.observedAt) >= time(stage.observedAt), 'PROTECTED_TARGET');

  const drain = one(rows, row => row.state === 'OPERATOR_INPUT_NEEDED' && row.kind === 'psql-zero-before' && row.slot === 6, 'DRAIN_REQUEST');
  const stop = rows.at(-1);
  const initial = initialDrain.input;
  need(stop.code === code && stop.phase === 'link' && stop.charged === true && stop.installedConfirmed === true &&
    stop.sourceGroupId === sourceBinding.sourceGroupId && initialDrain.kind === 'psql-zero-before' &&
    drain.facts.dbiResourceId === target.dbiResourceId && drain.facts.endpoint === target.endpoint &&
    initial.userConfirmed === true && initial.exited === true && initial.ssl === true && initial.deletionProtection === true &&
    initial.statsVisible === true && initial.userRequestedHold === true && initial.supplementNotApproved === true &&
    initial.inRecovery === false && initial.serverVersionNum === 160014 &&
    time(claims.at(-1).observedAtUtc) <= time(drain.observedAtUtc) && time(drain.observedAtUtc) < time(stop.observedAtUtc), 'DRAIN_HOLD');
  const authorityProof = verifySupplement({ scope, readArtifact, now, stoppedAt: completed, target, initial });
  need(time(drain.untilUtc) === authorityProof.beforeDisarm, 'DRAIN_ORIGINAL_CUTOFF');

  const authClaim = one(rows, row => row.state === 'REQUEST_CLAIMED' && row.namespace === 'auth', 'AUTH_CLAIM');
  const authAck = one(rows, row => row.state === 'NATIVE_RENEWAL_VERIFIED', 'AUTH_ACK');
  const nextAuth = json(readArtifact(folder + claimName(authClaim.key, authClaim.ordinal, 'auth')));
  const receipt = json(readArtifact(folder + stem + '.native-renewal-4.result.json'));
  const previousAuth = forwardCheckpoint.authRenewals.at(-1).receipt;
  need(authClaim.ordinal === 4 && authAck.ordinal === 4 && nextAuth.scopeSha256 === authority && nextAuth.ordinal === 4 &&
    nextAuth.key === authClaim.key && sealed(receipt, hash) && receipt.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' &&
    Object.entries(nextAuth).every(([key, value]) => receipt[key] === value) &&
    receipt.previousGenerationSha256 === previousAuth.generation && receipt.outerProofSha256 === previousAuth.outerProofSha256 &&
    isDeepStrictEqual(receipt.identity, previousAuth.identity) && time(receipt.observedAtUtc) <= time(authAck.observedAtUtc) &&
    receipt.expiresAt === time(authAck.expiresAtUtc), 'AUTH_RENEWAL');
  const authRenewals = [...forwardCheckpoint.authRenewals, { attempt: nextAuth, receipt }];
  return freeze({ scopeSha256: authority, windowKey, forwardCheckpoint, sourceCheckpoint, sourceBinding, sourcePreparation,
    preflight, readiness, target, installationReceipt: stage, forwardReceipt: stage, attempts, authRenewals, ...authorityProof,
    approvedSupplementSha256: firstOpenRdsOnlyFreshDrainSupplementSha256, actualRequests: totals, hashes,
    forwardChangeSetArn: forwardCheckpoint.forwardChangeSetArn, forwardExecuteSubmittedAt: forwardCheckpoint.forwardExecuteSubmittedAt,
    preExecuteLastUpdatedAt: forwardCheckpoint.preExecuteLastUpdatedAt, lastPoll: forwardCheckpoint.lastPoll,
    lastForwardPoll: { at: time(additional[0].attemptedAtUtc), ordinal: 7, state: 'TERMINAL' },
    bindings: { ...forwardCheckpoint.bindings, ...target.finalIdentifiers },
  });
}

/** Restore the held, protected target while this original window still permits it. */
export function restoreFirstOpenRdsOnlyFreshDrainCheckpoint({ scope, readArtifact, listAttemptNames, now = Date.now() } = {}) {
  const checkpoint = projectHeldDrain({ scope, readArtifact, listAttemptNames, now });
  checkpoints.set(checkpoint, scope);
  return checkpoint;
}

export function isFirstOpenRdsOnlyFreshDrainCheckpoint(checkpoint, scope) {
  return !!scope && checkpoints.get(checkpoint) === scope;
}

export function firstOpenRdsOnlyResumedDrain(checkpoint, scope) {
  return isFirstOpenRdsOnlyFreshDrainCheckpoint(checkpoint, scope) ? checkpoint : undefined;
}

/** Read closed facts as historical evidence for a distinct authority. This never brands an old resume capability. */
export function projectFirstOpenRdsOnlyFreshDrainHistory({ scope, readArtifact, listAttemptNames, now = Date.now() } = {}) {
  need(scope?.scopeSha256 === authority && scope.windowKey === windowKey && typeof readArtifact === 'function' &&
    Number.isSafeInteger(now) && now >= scope.window.openedAt, 'HISTORY_SCOPE_OR_CLOCK');
  const cutoff = json(checked('.drain-cutoff.result.json', readArtifact));
  const workingEvidence = json(checked('.drain-classification.before.json', readArtifact));
  const recordedCutoff = time(cutoff.beforeDisarmCutoffLocal);
  const archivedAt = time(workingEvidence.observedAtLocal);
  const cutoffObservedAt = time(cutoff.observedAtLocalPowerShell);
  need(cutoff.schema === 'techlong/t42-rds-only-drain-classification-blocked/v1' &&
    cutoff.scopeSha256 === authority && cutoff.windowKey === windowKey &&
    cutoff.code === 'PEER_CLASSIFICATION_RESULT_NOT_RECEIVED_AT_ORIGINAL_CUTOFF' &&
    cutoff.secondQueryExecution === 'UNCONFIRMED' && cutoff.peerProofReceived === false &&
    cutoff.currentTurn.awsCalls === 0 && cutoff.currentTurn.awsWrites === 0 && cutoff.currentTurn.secretValueReadsByExecutor === 0 &&
    recordedCutoff === scope.window.retirementSubmitBy - 27 * 60_000 &&
    archivedAt >= scope.window.openedAt && archivedAt < recordedCutoff && recordedCutoff <= cutoffObservedAt && cutoffObservedAt <= now,
    'HISTORY_CUTOFF');
  // Validate the archived evidence at its original observation instant. New execution must prove present facts.
  const hold = projectHeldDrain({ scope, readArtifact, listAttemptNames, now: archivedAt });
  const final = cutoff.finalResourceFactsFromLastObservation;
  need(final.dbiResourceId === hold.target.dbiResourceId && final.deletionProtectionLastObservedEnabled === hold.target.deletionProtection &&
    final.retired === false && final.temporarySourceClosed === false && final.independentStop === false &&
    cutoff.firstRead.totalOtherClientSessions === hold.classificationBefore.totalOtherClientSessions &&
    cutoff.firstRead.recognizedInternalUnderStrictRule === hold.classificationBefore.rdsManagedLoopbackClientSessions &&
    cutoff.firstRead.unclassifiedClientSessions === hold.classificationBefore.otherClientSessions &&
    hold.clientZeroConfirmed === false, 'HISTORY_PROTECTED');
  const sourceCheckpoint = { ...hold.sourceCheckpoint };
  const forwardCheckpoint = { ...hold.forwardCheckpoint, sourceCheckpoint };
  const history = freeze({ ...hold, sourceCheckpoint, forwardCheckpoint, state: 'WITHDRAWAL_HISTORY_ONLY',
    eligibleForExecution: false, expiredWitness: cutoff, archivedAtUtc: iso(archivedAt),
    expiredWitnessSha256: hashes['.drain-cutoff.result.json'] });
  archivedHolds.add(history);
  return history;
}

export function isFirstOpenRdsOnlyFreshDrainHistory(history) {
  return archivedHolds.has(history);
}
