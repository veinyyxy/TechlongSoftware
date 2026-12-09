import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { restoreFirstOpenRdsOnlyFreshPreflightCheckpoint } from './first-open-rds-only-fresh-preflight-checkpoint.mjs';

const folder = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness.field';
const authority = 'fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11';
const windowKey = '20261201-0422';
const blockedAt = 'T42_RDS_ONLY_SOURCE_BINDING_TRAIL_ID_CHAIN';
const sourceGroupId = 'sg-0e8fe84390fae3288';
const hashes = Object.freeze({
  '.continuation.attempt.json': '5f5d845145349c5e1aa51ec316f8039020a9901799eaec6763472acd21d4f718',
  '.continuation.events.ndjson': '51a0b6021137505426bd57fd15d02f2fb6bca11d7439fab8a50e1c59b684aa2f',
  '.continuation.result.json': '7093a76fb32d302c12042d938d4f0ee3736e0380fe845c78703d396851b88ef7',
  '.source.browser-ids-observed.json': '605d01c9857736ae9eb98afa42ef03f2f754dbc8be896667434eadf2e2e0d79b',
  '.source.terminal-observed.json': '9ea1e5fc2ca1f7334225da576ee4ac81e498ffca95a807942f71c98e120fcfae',
});
const afterFresh = ['sim-platform-control-and-retirement', 'source-create', 'source-specific-group', 'source-rules',
  'sim-ec2-exact-security-group', 'sim-shell-create', 'sim-shell-eni-create', 'source-revoke-ipv4-default',
  'source-rules', 'source-cloudshell-audit'];
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const iso = instant => new Date(instant).toISOString();
const time = value => Date.parse(value);
const checkpoints = new WeakMap();

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_FRESH_SOURCE_CHECKPOINT_' + reason);
}

function json(bytes) {
  need(bytes instanceof Uint8Array, 'ARTIFACT');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function checked(suffix, readArtifact) {
  const bytes = readArtifact(folder + stem + suffix);
  need(bytes instanceof Uint8Array && hashes[suffix] === sha(bytes), 'ARTIFACT_DIGEST');
  return bytes;
}

function sealed(value) {
  const { readbackSha256, ...facts } = value ?? {};
  return digest(readbackSha256) && readbackSha256 === hash(facts);
}

function one(events, predicate, name) {
  const found = events.filter(predicate);
  need(found.length === 1, name);
  return found[0];
}

function attemptName(key, ordinal, namespace = 'aws') {
  return stem + '.' + namespace + '-' + key.replaceAll(':', '-') + '-' + ordinal + '.attempt.json';
}

/** Recover this exact stopped process without resetting its identity, clocks, budgets or consumed operations. */
export function restoreFirstOpenRdsOnlyFreshSourceCheckpoint({ scope, readArtifact, listAttemptNames, now = Date.now() } = {}) {
  need(scope?.scopeSha256 === authority && scope.windowKey === windowKey && typeof readArtifact === 'function' &&
    Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.sourceReadyBy &&
    Array.isArray(listAttemptNames), 'SCOPE_OR_CLOCK');
  const attempt = json(checked('.continuation.attempt.json', readArtifact));
  const result = json(checked('.continuation.result.json', readArtifact));
  const browserReport = json(checked('.source.browser-ids-observed.json', readArtifact));
  const terminalReport = json(checked('.source.terminal-observed.json', readArtifact));
  const events = Buffer.from(checked('.continuation.events.ndjson', readArtifact)).toString('utf8').trim()
    .split(/\r?\n/).map(line => JSON.parse(line));
  const inScope = value => value?.scopeSha256 === authority && value.windowKey === windowKey;
  const due = Object.fromEntries(Object.entries(scope.window).map(([key, value]) => [key, iso(value)]));
  const completed = time(result.completedAtUtc);
  const resumed = time(attempt.resumedAtLocal);
  const totals = result.actualRequests;
  need(inScope(attempt) && inScope(result) && inScope(browserReport) && inScope(terminalReport) && events.every(inScope) &&
    isDeepStrictEqual(attempt.dueUtc, due) && time(attempt.openedAtLocal) === scope.window.openedAt &&
    resumed >= scope.window.openedAt && resumed < completed && completed <= now &&
    attempt.carriedPreflightReads === 13 && attempt.wroteBeforeResume === false && result.outcome === 'INCOMPLETE' &&
    result.code === blockedAt && result.charged === false && result.sourceClosed === false && result.independentStop === false &&
    totals.reads === 21 && totals.readinessReads === 11 && totals.totalReads === 32 && totals.writes === 2 &&
    totals.remainingReads === 122 && totals.remainingWrites === 10 && totals.uncertainWrite === false &&
    result.authUsage.fallbackReads === 3 && result.authUsage.nativeRefreshReserveUsed === 2 &&
    result.authUsage.stsReserveUsed === 2, 'CONTINUATION_COUNTS');
  let lastEvent = resumed;
  for (const event of events) {
    const actual = time(event.observedAtUtc);
    need(actual >= lastEvent && actual <= completed, 'EVENT_CHRONOLOGY');
    lastEvent = actual;
  }
  need(events[0].state === 'FIELD_RESUMED' && isDeepStrictEqual(events[0].dueUtc, due) &&
    events[1].state === 'PREFLIGHT_RESTORED' && events.at(-1).state === 'SOURCE_WITHDRAWAL_UNCONFIRMED', 'CONTINUATION_SEQUENCE');
  const stop = one(events, event => event.state === 'FIELD_STOPPED', 'STOP_EVENT');
  need(stop.code === blockedAt && stop.phase === 'source' && stop.charged === false && stop.installedConfirmed === false &&
    stop.sourceGroupId === sourceGroupId, 'STOP_EVENT');

  const extraRows = scope.authorityManifest.directAws.onlyAdd;
  const orderedKeys = [...extraRows.map(row => row.key), ...afterFresh];
  const claims = events.filter(event => event.state === 'REQUEST_CLAIMED' && event.namespace === 'aws');
  need(isDeepStrictEqual(claims.map(event => event.key), orderedKeys), 'CLAIM_SEQUENCE');
  const extraFiles = claims.map(({ key, ordinal }) => attemptName(key, ordinal));
  const initialFiles = listAttemptNames.filter(name => !extraFiles.includes(name));
  need(listAttemptNames.length === 34 && isDeepStrictEqual([...listAttemptNames].sort(), [...initialFiles, ...extraFiles].sort()), 'ATTEMPT_INVENTORY');
  const original = restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ scope, readArtifact, listAttemptNames: initialFiles, now });
  const additionalCounts = new Map();
  const added = claims.map(({ key, ordinal, isWrite, observedAtUtc }, index) => {
    const next = json(readArtifact(folder + extraFiles[index]));
    additionalCounts.set(key, (additionalCounts.get(key) ?? 0) + 1);
    const expectedWrite = key === 'source-create' || key === 'source-revoke-ipv4-default';
    need(next.scopeSha256 === authority && next.key === key && next.ordinal === ordinal && ordinal === additionalCounts.get(key) &&
      next.isWrite === isWrite && isWrite === expectedWrite && time(next.attemptedAtUtc) >= resumed &&
      time(next.attemptedAtUtc) <= time(observedAtUtc), 'ATTEMPT_CLAIM');
    return next;
  });
  const attempts = [...original.attempts, ...added];
  const observedCounts = Object.fromEntries(attempts.map(({ key, ordinal }) => [key, ordinal]));
  need(isDeepStrictEqual(observedCounts, totals.byKey) && time(claims.at(-1).observedAtUtc) <= time(stop.observedAtUtc), 'CONSUMED_COUNTS');

  const readyEvent = one(events, event => event.state === 'READINESS_REFRESH_PASSED', 'READINESS_SEAL');
  const readiness = readyEvent.readback;
  const refreshed = events.filter(event => event.state === 'READINESS_REFRESH');
  need(sealed(readiness) && inScope(readiness) && readiness.state === 'RDS_ONLY_FRESH_READINESS_CONFIRMED' &&
    readiness.reads === 11 && readiness.maximum === 11 && readiness.rows.length === extraRows.length && refreshed.length === extraRows.length &&
    readiness.rows.every((row, index) => row.key === extraRows[index].key && row.passed === true && row.reason === null &&
      sealed(row) && digest(row.providerReadbackSha256) && row.requestSha256 === hash(extraRows[index].parameters) &&
      isDeepStrictEqual(row, refreshed[index].row) && time(claims[index].observedAtUtc) <= time(row.observedAt)) &&
    time(readiness.observedAtUtc) <= time(readyEvent.observedAtUtc) && time(readyEvent.observedAtUtc) <= time(claims[11].observedAtUtc),
    'READINESS_CONFIRMATION');

  const bound = one(events, event => event.state === 'SOURCE_GROUP_INDEPENDENTLY_BOUND', 'SOURCE_GROUP').readback;
  const isolatedEvent = one(events, event => event.state === 'SOURCE_ISOLATED', 'SOURCE_ISOLATION');
  const isolatedReadback = isolatedEvent.readback;
  const { resources, identity } = scope.manifest;
  need(sealed(bound) && sealed(bound.created) && sealed(bound.groupReadback) && inScope(bound) &&
    bound.state === 'NEXT_SOURCE_GROUP_CREATED_AND_OWNED' && bound.sourceGroupId === sourceGroupId &&
    bound.created.groupId === sourceGroupId && bound.groupReadback.groupId === sourceGroupId &&
    bound.groupReadback.ingressCount === 0 && bound.groupReadback.account === identity.account &&
    bound.groupReadback.groupName === resources.cloudShellName && bound.groupReadback.vpcId === resources.vpc &&
    isolatedEvent.group === sourceGroupId && sealed(isolatedReadback) && isolatedReadback.groupId === sourceGroupId &&
    isolatedReadback.phase === 'isolated' && isolatedReadback.ingressCount === 0 && isolatedReadback.egressCount === 0,
    'SOURCE_INDEPENDENTLY_ISOLATED');
  const handoff = one(events, event => event.state === 'OPERATOR_INPUT_NEEDED' && event.kind === 'cloudshell' && event.slot === 1, 'SOURCE_HANDOFF');
  const submitted = json(readArtifact(folder + stem + '.input-1.json'));
  const closure = json(readArtifact(folder + stem + '.input-2.json'));
  const originalReport = JSON.parse(submitted.input.report);
  const consoleBracket = { startTime: iso(time(originalReport.createStartedAtLocal)), endTime: iso(time(originalReport.connectFinishedAtLocal)) };
  const { browser } = browserReport;
  need(inScope(submitted) && inScope(closure) && submitted.kind === 'cloudshell' && closure.kind === 'source-close' &&
    closure.input.userConfirmed === false && closure.input.environmentAbsent === false &&
    closure.input.localReason === 'BROWSER_IDS_RECEIVED_WHILE_SOURCE_REMAINS_ACTIVE' &&
    handoff.facts.sourceGroupId === sourceGroupId && terminalReport.sourceHandoffObservedAtUtc === handoff.observedAtUtc &&
    browserReport.sourceGroupId === sourceGroupId && terminalReport.sourceGroupId === sourceGroupId &&
    browser.environmentId === browser.requestEnvironmentId && typeof browser.sessionId === 'string' &&
    typeof browser.environmentId === 'string' && time(browserReport.observedAtLocal) >= time(terminalReport.terminal.toolsAtLocal) &&
    time(consoleBracket.startTime) >= time(isolatedEvent.observedAtUtc) && time(consoleBracket.endTime) >= time(consoleBracket.startTime) &&
    Object.entries(terminalReport.terminal).every(([key, value]) => originalReport[key] === value), 'SOURCE_REPORTS');
  const authClaims = events.filter(event => event.state === 'REQUEST_CLAIMED' && event.namespace === 'auth');
  need(authClaims.length === 2, 'AUTH_COUNT');
  const authRenewals = authClaims.map(({ key, ordinal }, index) => {
    const attempt = json(readArtifact(folder + attemptName(key, ordinal, 'auth')));
    const receipt = json(readArtifact(folder + stem + '.native-renewal-' + ordinal + '.result.json'));
    const seen = one(events, event => event.state === 'NATIVE_RENEWAL_VERIFIED' && event.ordinal === ordinal, 'AUTH_CONFIRMATION');
    need(ordinal === index + 1 && attempt.ordinal === ordinal && attempt.key === key && attempt.scopeSha256 === authority && sealed(receipt) &&
      Object.entries(attempt).every(([key, value]) => receipt[key] === value) && receipt.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' &&
      receipt.identity.Account === identity.account && receipt.identity.Arn === identity.principalArn &&
      receipt.identity.UserId === identity.principalUserId && receipt.expiresAt === time(seen.expiresAtUtc) &&
      time(receipt.observedAtUtc) <= time(seen.observedAtUtc), 'AUTH_CONFIRMATION');
    return { attempt, receipt };
  });
  const checkpoint = freeze({ scopeSha256: authority, windowKey, preflight: original.preflight, attempts, readiness, sourceGroupId,
    sourcePreparation: { sourceGroupId, isolatedReadback }, consoleBracket, browserReport, terminalReport, authRenewals,
    actualRequests: totals, cutoff: scope.window.sourceReadyBy, hashes });
  checkpoints.set(checkpoint, scope);
  return checkpoint;
}

export function isFirstOpenRdsOnlyFreshSourceCheckpoint(checkpoint, scope) {
  return !!scope && checkpoints.get(checkpoint) === scope;
}

export function firstOpenRdsOnlyResumedSource(checkpoint, scope) {
  return isFirstOpenRdsOnlyFreshSourceCheckpoint(checkpoint, scope) ? checkpoint : undefined;
}
