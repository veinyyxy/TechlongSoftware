import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { restoreFirstOpenRdsOnlyFreshSourceCheckpoint } from './first-open-rds-only-fresh-source-checkpoint.mjs';

const folder = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness.field';
const authority = 'fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11';
const windowKey = '20261201-0422';
const code = 'T42_RDS_ONLY_NEXT_DISPATCH_POLL_INTERVAL';
const hashes = Object.freeze({
  '.source-continuation.attempt.json': '14435a81a154adf157385196abab0ea479a9e17a4c7a84e898724e11518b024d',
  '.source-continuation.events.ndjson': '682ba6010397e134d6bbb461e0ee217b416efaf0939292ed0b85633e01d0ed72',
  '.source-continuation.result.json': '12dbde9ae36ab6e20a12d95d8cecdfe0d9f49947f20168f43a12c5b66179c9c3',
});
const addedKeys = ['source-eni-bound', 'forward-no-other-changes', 'forward-create', 'forward-preview', 'forward-preview',
  'forward-preview-original', 'forward-pre-execute-stack', 'forward-execute', ...Array(6).fill('forward-execute-poll'),
  'stack-failure-diagnostic'];
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => /^[0-9a-f]{64}$/.test(value ?? '');
const iso = millis => new Date(millis).toISOString();
const time = value => Date.parse(value);
const checkpoints = new WeakMap();

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_FRESH_FORWARD_CHECKPOINT_' + reason);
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

function sealed(value) {
  const { readbackSha256, ...facts } = value ?? {};
  return digest(readbackSha256) && readbackSha256 === hash(facts);
}

function one(rows, predicate, reason) {
  const found = rows.filter(predicate);
  need(found.length === 1, reason);
  return found[0];
}

function claimName(key, ordinal, namespace = 'aws') {
  return stem + '.' + namespace + '-' + key.replaceAll(':', '-') + '-' + ordinal + '.attempt.json';
}

/** Resume only the already acknowledged forward change set and account for every consumed call. */
export function restoreFirstOpenRdsOnlyFreshForwardCheckpoint({ scope, readArtifact, listAttemptNames, now = Date.now() } = {}) {
  need(scope?.scopeSha256 === authority && scope.windowKey === windowKey && typeof readArtifact === 'function' &&
    Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.forwardFreezeBy &&
    Array.isArray(listAttemptNames), 'SCOPE_OR_CLOCK');
  const claim = json(checked('.source-continuation.attempt.json', readArtifact));
  const result = json(checked('.source-continuation.result.json', readArtifact));
  const rows = Buffer.from(checked('.source-continuation.events.ndjson', readArtifact)).toString('utf8').trim()
    .split(/\r?\n/).map(line => JSON.parse(line));
  const inScope = value => value?.scopeSha256 === authority && value.windowKey === windowKey;
  const due = Object.fromEntries(Object.entries(scope.window).map(([key, value]) => [key, iso(value)]));
  const completed = time(result.completedAtUtc);
  const resumed = time(claim.resumedAtLocal);
  const totals = result.actualRequests;
  need(inScope(claim) && inScope(result) && rows.every(inScope) && isDeepStrictEqual(claim.dueUtc, due) &&
    time(claim.openedAtLocal) === scope.window.openedAt && claim.carriedPreflightReads === 13 &&
    claim.carriedSourceWrites === 2 && claim.sourceResuming === true && resumed < scope.window.sourceReadyBy &&
    resumed < completed && completed <= now && result.outcome === 'INCOMPLETE' && result.code === code &&
    result.checkpoint === 'EXECUTE_CONFIRMED' && result.charged === true && result.sourceClosed === false &&
    result.independentStop === false && result.usedOperator === false &&
    totals.totalReads === 45 && totals.reads === 34 && totals.readinessReads === 11 && totals.writes === 4 &&
    totals.remainingReads === 109 && totals.remainingWrites === 8 && totals.uncertainWrite === false &&
    result.authUsage.fallbackReads === 3 && result.authUsage.nativeRefreshReserveUsed === 3 &&
    result.authUsage.stsReserveUsed === 3, 'CONTINUATION_COUNTS');
  let lastEvent = resumed;
  for (const event of rows) {
    const current = time(event.observedAtUtc);
    need(current >= lastEvent && current <= completed, 'EVENT_CHRONOLOGY');
    lastEvent = current;
  }
  need(rows[0].state === 'FIELD_RESUMED' && isDeepStrictEqual(rows[0].dueUtc, due) &&
    rows[1].state === 'PREFLIGHT_RESTORED' && rows[1].checks === 13 &&
    rows[2].state === 'SOURCE_AND_READINESS_RESTORED' && rows.at(-1).state === 'STACK_FAILURE_DIAGNOSTIC', 'CONTINUATION_SEQUENCE');
  const claims = rows.filter(row => row.state === 'REQUEST_CLAIMED' && row.namespace === 'aws');
  need(isDeepStrictEqual(claims.map(row => row.key), addedKeys), 'CLAIM_SEQUENCE');
  const addedFiles = claims.map(({ key, ordinal }) => claimName(key, ordinal));
  const previousFiles = listAttemptNames.filter(name => !addedFiles.includes(name));
  need(listAttemptNames.length === 49 && isDeepStrictEqual([...listAttemptNames].sort(), [...previousFiles, ...addedFiles].sort()), 'ATTEMPT_INVENTORY');
  const sourceCheckpoint = restoreFirstOpenRdsOnlyFreshSourceCheckpoint({
    scope, readArtifact, listAttemptNames: previousFiles, now: resumed,
  });
  const newCounts = new Map();
  const additional = claims.map(({ key, ordinal, isWrite, observedAtUtc }, index) => {
    const request = json(readArtifact(folder + addedFiles[index]));
    newCounts.set(key, (newCounts.get(key) ?? 0) + 1);
    const shouldWrite = key === 'forward-create' || key === 'forward-execute';
    need(request.scopeSha256 === authority && request.key === key && request.ordinal === ordinal && ordinal === newCounts.get(key) &&
      request.isWrite === isWrite && isWrite === shouldWrite && time(request.attemptedAtUtc) >= resumed &&
      time(request.attemptedAtUtc) <= time(observedAtUtc), 'ATTEMPT_CLAIM');
    return request;
  });
  const attempts = [...sourceCheckpoint.attempts, ...additional];
  need(isDeepStrictEqual(Object.fromEntries(attempts.map(({ key, ordinal }) => [key, ordinal])), totals.byKey), 'CONSUMED_COUNTS');

  const { binding: sourceBinding, readbackSha256: paidHash, ...paid } =
    one(rows, row => row.state === 'SOURCE_AND_RESERVE_CONFIRMED', 'PAID_PROOF').readback;
  const { sourcePreparation, readiness, preflight, sourceGroupId } = sourceCheckpoint;
  need(digest(paidHash) && paidHash === hash(paid) && inScope(paid) && paid.state === 'RDS_ONLY_PAID_FORWARD_READY' &&
    paid.selectorSha256 === scope.selectorSha256 && paid.readinessSha256 === readiness.readbackSha256 &&
    paid.sourceIsolationSha256 === sourcePreparation.isolatedReadback.readbackSha256 && sealed(sourceBinding) &&
    sourceBinding.state === 'EXACT_ACTIVE_CLOUDSHELL_SOURCE' && paid.sourceBindingSha256 === sourceBinding.readbackSha256 &&
    paid.sourceGroupId === sourceGroupId && sourceBinding.sourceGroupId === sourceGroupId &&
    ['environmentId', 'sessionId', 'eniId'].every(key => paid[key] === sourceBinding[key]) &&
    sourceBinding.environmentId === sourceCheckpoint.browserReport.browser.environmentId &&
    sourceBinding.sessionId === sourceCheckpoint.browserReport.browser.sessionId &&
    sourceBinding.privateIpv4 === sourceCheckpoint.terminalReport.terminal.privateIpv4 &&
    time(paid.observedAt) < scope.window.sourceReadyBy && time(paid.paidForwardSubmitBy) === scope.window.paidForwardSubmitBy &&
    time(paid.withdrawalSubmitBy) === scope.window.retirementSubmitBy && time(paid.independentStopBy) === scope.window.independentStopBy,
    'ACTIVE_SOURCE_PAID_GATE');

  const stage = rows.filter(row => row.state === 'RDS_STAGE').map(row => row.detail);
  need(stage.every(row => inScope(row) && row.phase === 'forward') && stage[0].state === 'STAGE_BEGAN', 'STAGE_SEQUENCE');
  const created = one(stage, row => row.state === 'STAGE_CREATE_ACKNOWLEDGED', 'CREATE_ACK');
  const executed = one(stage, row => row.state === 'STAGE_EXECUTE_ACKNOWLEDGED', 'EXECUTE_ACK');
  const stageStop = one(stage, row => row.state === 'STAGE_STOPPED', 'STAGE_STOP');
  const stop = one(rows, row => row.state === 'FIELD_STOPPED', 'FIELD_STOP');
  const { account, region } = scope.manifest.identity;
  const changeSetArn = created.changeSetArn;
  const arnPrefix = 'arn:aws:cloudformation:' + region + ':' + account + ':changeSet/t42p-' + windowKey + '-forward/';
  const polls = additional.filter(row => row.key === 'forward-execute-poll');
  const requested = stage.filter(row => row.state === 'STAGE_REQUEST');
  const executeRequest = one(requested, row => row.key === 'forward-execute', 'EXECUTE_REQUEST');
  const executeClaim = additional.find(row => row.key === 'forward-execute');
  const forwardExecuteSubmittedAt = time(executeClaim.attemptedAtUtc);
  const lastPoll = { at: time(polls.at(-1).attemptedAtUtc), state: 'PENDING', ordinal: polls.length };
  need(typeof changeSetArn === 'string' && changeSetArn.startsWith(arnPrefix) &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(changeSetArn.slice(arnPrefix.length)) &&
    created.key === 'forward-create' && executed.key === 'forward-execute' && executed.changeSetArn === changeSetArn &&
    time(created.observedAt) < forwardExecuteSubmittedAt && time(executeRequest.observedAt) <= forwardExecuteSubmittedAt &&
    forwardExecuteSubmittedAt < time(executed.observedAt) && time(executed.observedAt) < scope.window.paidForwardSubmitBy &&
    stageStop.changeSetArn === changeSetArn && stageStop.code === code && stageStop.checkpoint === 'EXECUTE_CONFIRMED' &&
    stop.code === code && stop.phase === 'forward' && stop.checkpoint === 'EXECUTE_CONFIRMED' &&
    stop.charged === true && stop.installedConfirmed === false && stop.sourceGroupId === sourceGroupId &&
    requested.filter(row => row.key === 'forward-execute-poll').length === 7 && time(requested.at(-1).observedAt) >= lastPoll.at &&
    time(requested.at(-1).observedAt) - lastPoll.at < 60_000 && time(stageStop.observedAt) >= time(requested.at(-1).observedAt),
    'ACKNOWLEDGED_FORWARD_ONLY');
  const diagnostic = rows.at(-1);
  need(diagnostic.eventCount === 100 && diagnostic.nextPage === true && totals.byKey['stack-failure-diagnostic'] === 1 &&
    totals.byKey['forward-independent-change'] === undefined, 'DIAGNOSTIC_CONSUMED');

  const authClaim = one(rows, row => row.state === 'REQUEST_CLAIMED' && row.namespace === 'auth', 'AUTH_CLAIM');
  const authAck = one(rows, row => row.state === 'NATIVE_RENEWAL_VERIFIED', 'AUTH_ACK');
  const nextAuth = json(readArtifact(folder + claimName(authClaim.key, authClaim.ordinal, 'auth')));
  const receipt = json(readArtifact(folder + stem + '.native-renewal-3.result.json'));
  const previousAuth = sourceCheckpoint.authRenewals.at(-1).receipt;
  need(authClaim.ordinal === 3 && authAck.ordinal === 3 && nextAuth.scopeSha256 === authority && nextAuth.ordinal === 3 &&
    nextAuth.key === authClaim.key && sealed(receipt) && receipt.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' &&
    Object.entries(nextAuth).every(([key, value]) => receipt[key] === value) &&
    receipt.previousGenerationSha256 === previousAuth.generation && receipt.outerProofSha256 === previousAuth.outerProofSha256 &&
    isDeepStrictEqual(receipt.identity, previousAuth.identity) && time(receipt.observedAtUtc) <= time(authAck.observedAtUtc) &&
    receipt.expiresAt === time(authAck.expiresAtUtc), 'AUTH_RENEWAL');
  const authRenewals = [...sourceCheckpoint.authRenewals, { attempt: nextAuth, receipt }];
  const checkpoint = freeze({ scopeSha256: authority, windowKey, sourceCheckpoint, preflight, readiness, sourceBinding, sourcePreparation,
    attempts, authRenewals, changeSetArn, forwardChangeSetArn: changeSetArn, forwardExecuteSubmittedAt,
    forwardExecuteAcknowledgedAt: time(executed.observedAt), preExecuteLastUpdatedAt: time(preflight.snapshot.lastUpdatedAt), lastPoll,
    bindings: { sourceGroupId, sourcePrivateIpv4: sourceBinding.privateIpv4, sourceManagedEniId: sourceBinding.eniId, forwardChangeSetArn: changeSetArn },
    actualRequests: totals, hashes,
  });
  checkpoints.set(checkpoint, scope);
  return checkpoint;
}

export function isFirstOpenRdsOnlyFreshForwardCheckpoint(checkpoint, scope) {
  return !!scope && checkpoints.get(checkpoint) === scope;
}

export function firstOpenRdsOnlyResumedForward(checkpoint, scope) {
  return isFirstOpenRdsOnlyFreshForwardCheckpoint(checkpoint, scope) ? checkpoint : undefined;
}
