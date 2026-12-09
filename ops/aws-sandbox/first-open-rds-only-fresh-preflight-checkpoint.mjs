import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { buildFirstOpenRdsOnlyExpectedBaseline } from './first-open-rds-only-baseline.mjs';
import { firstOpenRdsOnlyFreshReviewSha256 as scopeSha256 } from './first-open-rds-only-fresh-scope.mjs';

const folder = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness.field';
const closedAt = 'T42_RDS_ONLY_READINESS_REFRESH_PROVIDER_READ_FAILED';
const originalWindow = '20261201-0422';
const evidenceHashes = Object.freeze({
  '.attempt.json': 'd68815d54c82b166a7beab63ce08cfa61b55cb43831175f0ee945d1d38573857',
  '.events.ndjson': '1faae6be069093a662a4bea203620a86080cef2ac804c76c2180000b9d7ebe45',
  '.result.json': '4062cbc79883e1c013a1464b41522cc18bc3ea0fc4602af9a995c21283ec3630',
});
const expectedKeys = Object.freeze([
  'identity', 'pre-start-stack', 'pre-start-original', 'pre-start-bindings', 'pre-start-policy', 'pre-start-rds-name',
  'source-name-before-create', 'source-eni-inventory', 'sim-ec2-source-create-and-cleanup', 'sim-shell-lifecycle',
  'sim-shell-forwarded-ec2-read', 'sim-shell-eni-tag', 'sim-shell-eni-permission-and-delete',
]);
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const iso = value => new Date(value).toISOString();
const checkpoints = new WeakMap();

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_FRESH_PREFLIGHT_CHECKPOINT_' + reason);
}

function parse(bytes) {
  need(bytes instanceof Uint8Array, 'ARTIFACT');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function knownEvidence(suffix, readArtifact) {
  const bytes = readArtifact(folder + stem + suffix);
  need(bytes instanceof Uint8Array && sha(bytes) === evidenceHashes[suffix], 'ARTIFACT_DIGEST');
  return bytes;
}

function sameWindow(event, scope) {
  return event?.scopeSha256 === scope.scopeSha256 && event.windowKey === scope.windowKey;
}

function checkPreflightRow(row, key, manifest, snapshot) {
  need(row?.key === key && row.passed === true, 'FAILED_PREFLIGHT');
  if (key === 'pre-start-original') need(row.originalSha256 === snapshot.templateSha256, 'STACK_ORIGINAL');
  if (key === 'pre-start-bindings') {
    need(row.originalResources === Object.keys(snapshot.bindings).length && row.originalLastUpdate === snapshot.lastUpdatedAt, 'STACK_BINDINGS');
  }
  if (key === 'pre-start-rds-name') need(row.providerCode === 'DBInstanceNotFound', 'RDS_NOT_ABSENT');
  if (key === 'source-name-before-create' || key === 'source-eni-inventory') need(row.count === 0, 'SOURCE_NOT_EMPTY');
  if (key.startsWith('sim-')) {
    const read = manifest.directAws.reads.find(item => item.key === key);
    need(read?.service === 'iam' && read.action === 'simulate-principal-policy' && read.max === 1 &&
      row.simulationOnly === true && row.allowedActions === read.parameters.ActionNames.length, 'SIMULATION_UNCONFIRMED');
  }
}

/** Restore the 13 already-claimed reads from this field's unchanged no-writes checkpoint. */
export function restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ scope, readArtifact, listAttemptNames, now = Date.now() } = {}) {
  need(scope?.scopeSha256 === scopeSha256 && scope.windowKey === originalWindow && typeof readArtifact === 'function' &&
    Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.sourceReadyBy &&
    Array.isArray(listAttemptNames), 'SCOPE_OR_CLOCK');
  const claim = parse(knownEvidence('.attempt.json', readArtifact));
  const result = parse(knownEvidence('.result.json', readArtifact));
  const events = Buffer.from(knownEvidence('.events.ndjson', readArtifact)).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
  const due = Object.fromEntries(Object.entries(scope.window).map(([key, value]) => [key, iso(value)]));
  const counted = Object.fromEntries(expectedKeys.map(key => [key, 1]));
  const totals = result.actualRequests;
  need(sameWindow(claim, scope) && claim.approvalSha256 === scope.approvalSha256 && claim.selectorSha256 === scope.selectorSha256 &&
    claim.consoleReceiptSha256 === scope.consoleReceiptSha256 && Date.parse(claim.openedAtLocal) === scope.window.openedAt &&
    claim.openedAtLocal === claim.powerShellObservedAtLocal && isDeepStrictEqual(claim.dueUtc, due) &&
    claim.readLimit === scope.authorityManifest.directAws.readMaximum && claim.writeLimit === scope.authorityManifest.directAws.writeMaximum &&
    claim.inheritedReadLimit === scope.manifest.directAws.readMaximum && claim.freshReadinessReadLimit === 11 &&
    claim.budgetUsd === 5 && scope.authorityManifest.budget.maximumIncremental === 5, 'ORIGINAL_SLOT');
  const completed = Date.parse(result.completedAtUtc);
  need(sameWindow(result, scope) && result.outcome === 'INCOMPLETE' && result.code === closedAt &&
    result.charged === false && result.sourceClosed === false && result.independentStop === false && result.usedOperator === false &&
    totals.reads === 13 && totals.totalReads === 13 && totals.readinessReads === 0 && totals.writes === 0 &&
    totals.uncertainWrite === false && totals.remainingReads === 130 && totals.remainingWrites === 12 &&
    isDeepStrictEqual(totals.byKey, counted) && result.authUsage.fallbackReads === 3 && result.authUsage.nativeRefreshReserveUsed === 0 &&
    completed <= now, 'NO_PROVIDER_READINESS_OR_WRITES');
  need(events.length === 30 && events.every(event => sameWindow(event, scope)), 'EVENT_SEQUENCE');
  const [opened, ...body] = events;
  need(opened.state === 'FIELD_OPENED' && opened.openedAtLocal === claim.openedAtLocal && isDeepStrictEqual(opened.dueUtc, due) &&
    Date.parse(opened.observedAtUtc) >= scope.window.openedAt, 'OPENED_EVENT');
  const expectedFiles = expectedKeys.map(key => stem + '.aws-' + key + '-1.attempt.json');
  need(listAttemptNames.length === expectedFiles.length &&
    isDeepStrictEqual([...listAttemptNames].sort(), [...expectedFiles].sort()), 'ATTEMPT_FILE_INVENTORY');
  const { snapshot } = buildFirstOpenRdsOnlyExpectedBaseline();
  need(snapshot.stackId === scope.manifest.resources.stackId && snapshot.templateSha256 === scope.manifest.stages[0].predecessorTemplateSha256 &&
    Object.keys(snapshot.bindings).length === 7, 'EXPECTED_SNAPSHOT');
  let previousAt = Date.parse(opened.observedAtUtc);
  const attempts = expectedKeys.map((key, index) => {
    const attempt = parse(readArtifact(folder + expectedFiles[index]));
    const [sent, seen] = body.slice(index * 2, index * 2 + 2);
    const attemptAt = Date.parse(attempt.attemptedAtUtc);
    const sentAt = Date.parse(sent.observedAtUtc);
    const seenAt = Date.parse(seen.observedAtUtc);
    const request = scope.manifest.directAws.reads.find(row => row.key === key);
    need(request && !JSON.stringify(request.parameters).includes('@') && attempt.scopeSha256 === scopeSha256 &&
      attempt.key === key && attempt.ordinal === 1 && attempt.isWrite === false && sent.state === 'REQUEST_CLAIMED' &&
      sent.namespace === 'aws' && sent.key === key && sent.ordinal === 1 && sent.isWrite === false && seen.state === 'PREFLIGHT' &&
      attemptAt >= previousAt && attemptAt <= sentAt && sentAt <= seenAt && seenAt <= completed, 'ATTEMPT_OR_OBSERVATION');
    checkPreflightRow(seen.row, key, scope.manifest, snapshot);
    previousAt = seenAt;
    return Object.freeze({ ...attempt });
  });
  const [preflight, blocked, stopped] = body.slice(2 * expectedKeys.length);
  const [firstFresh] = scope.authorityManifest.directAws.onlyAdd;
  const { readbackSha256, ...blockedRead } = blocked.row ?? {};
  need(preflight.state === 'PREFLIGHT_PASSED' && preflight.checks === 13 && blocked.state === 'READINESS_REFRESH' &&
    firstFresh.key === 'vpcPrimaryCidr' && blockedRead.key === firstFresh.key && blockedRead.passed === false &&
    blockedRead.reason === 'PROVIDER_READ_FAILED' && blockedRead.providerReadbackSha256 === undefined &&
    !Object.keys(blockedRead.evidence).length && readbackSha256 === hash(blockedRead) &&
    blockedRead.requestSha256 === hash(firstFresh.parameters) && blockedRead.observedAt === blocked.observedAtUtc &&
    stopped.state === 'FIELD_STOPPED' && stopped.code === closedAt && stopped.phase === 'preflight' &&
    stopped.charged === false && stopped.installedConfirmed === false && stopped.sourceGroupId === null &&
    previousAt <= Date.parse(preflight.observedAtUtc) && Date.parse(preflight.observedAtUtc) <= Date.parse(blocked.observedAtUtc) &&
    Date.parse(blocked.observedAtUtc) <= Date.parse(stopped.observedAtUtc) && Date.parse(stopped.observedAtUtc) <= completed,
    'PRECLAIM_READINESS_FAILURE');
  const record = Object.freeze({ preflight: Object.freeze({ snapshot, checksPassed: expectedKeys.length }),
    attempts: Object.freeze(attempts), windowKey: scope.windowKey, scopeSha256, evidenceHashes,
    firstUnclaimedRead: firstFresh.key, originalSourceReadyBy: scope.window.sourceReadyBy, restoredAtUtc: iso(now) });
  checkpoints.set(record, scope);
  return record;
}

export function isFirstOpenRdsOnlyFreshPreflightCheckpoint(checkpoint, scope) {
  return !!scope && checkpoints.get(checkpoint) === scope;
}

export function firstOpenRdsOnlyResumedPreflight(checkpoint, scope) {
  return isFirstOpenRdsOnlyFreshPreflightCheckpoint(checkpoint, scope) ? checkpoint : undefined;
}
