import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { diagnoseFirstOpenSharedTrialCliSession, projectFirstOpenSharedTrialLoginEvent } from './first-open-shared-trial-fresh-cli-coverage.mjs';
import { assertFirstOpenSharedTrialProfileIdentity, firstOpenSharedTrialProfile } from './first-open-shared-trial-profile-cli.mjs';
import { firstOpenSharedTrialFreshPreflightHeadroomMs as headroom,
  firstOpenSharedTrialNativeRefreshWindowMs as refreshWindow } from './first-open-shared-trial-profile-execution.mjs';
import { isFirstOpenRdsOnlyFreshDrainHistory } from './first-open-rds-only-fresh-drain-checkpoint.mjs';
import { firstOpenRdsOnlyDirectWithdrawalSha256, isFirstOpenRdsOnlyWithdrawalAuthority,
  firstOpenRdsOnlyWithdrawalRestartSha256, isFirstOpenRdsOnlyWithdrawalHistoryReview,
  isFirstOpenRdsOnlyWithdrawalReview, restoreFirstOpenRdsOnlyWithdrawalRestartOpening } from './first-open-rds-only-withdrawal-authority.mjs';

const minute = 60_000;
const duration = 120 * minute;
const limit = 8;
const previouslyVerifiedOuterExpiry = Date.parse('2026-12-01T06:48:52.000Z');
const originalOuterArtifactSha256 = '331fd7880894a3e4d3b2f243e3ba697ca47a1156e4f59ab7d96283f650b8091b';
const originalScopeSha256 = 'fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11';
const lookbackSha256 = '721cba6eafc9780acd966c08043e0d0166c1581ee1bee2303a7b20bc067b5627';
const lookbackArchive = Object.freeze({
  admission: '8451ee42e358acd1f9ff538d72d1d6f334ee81aac915b5a5568cc96050d87b98',
  outcome: 'dc3b4d281bcf8ef88b1045dc9994fbf64fb930e5be990ef3abd3b1b8852b3b16',
  events: '83f34d0d3799d5f635012c48105a466b26c011d66ae767eb7b2628c02996dcfd',
  claims: ['395b3e3734e23c33f27f1cc221dcaa04312ffd246f1997db39e62d7d44d81402',
    'b7fe6e1f937f23881ce18a5f9735d206768b541264cf32edcd47b79fb6ac4b1b',
    '90f25bad2a47d7da62e66554bb25a247027ebc73e26d2cef44ea881315efac89'],
});
const minimumWithdrawal = 45 * minute;
const restartArchive = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.verified-preflight.field';
const targetStatusArchive = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.status-verified.field';
const restartTargetStatusArchive = Object.freeze({
  '.attempt.json': '8930e4148dec291aff8aec2b5069a200989f584753c7b60e05623693ab30e5d9',
  '.result.json': '56d2096e5b6e1e38e003ffeaef26b6448a306e0e31d22c6c2b4881386c49aff9',
  '.events.ndjson': '1d464423e8a92d793a93ea02ce799ef1168f2a14c9d5d0cdb85a12603d77b876',
  '.target-status.json': '587e9c1ec120b2211418d79d1c4b87028ce6ed3edb3350b2c9dce4a439f9db23',
  '.aws-rds-before-disarm-3.attempt.json': '07ac8bad0400dcc6568fd3eedf306bd0e3706f31b1d05cbb61720c65b05f32e3',
});
const restartAuthArchive = Object.freeze({
  '.attempt.json': '7de059ead156b4f71b2ccb3d36611c151e5a2b1bbe8e13b78d1f87f47aa9bfe9',
  '.result.json': 'ede957eaf91779a88408d4e535f78c8bfd380a5d010fed0006820999808ec475',
  '.events.ndjson': 'c0900edbd7fcad4552d674e0fb416d12a9a20d8ecdfaddec87e021e961d83ca2',
  '.auth-result.json': 'd026883353e35bdc104fd67c0a58b29e4aa92f2c004bdec829dcdfeb1008ffcb',
  '.auth-outer-identity-1.attempt.json': '67d526daffd14aeb7bd56d9f2ca35de34211d6668c6bc2359b3e90b2bef20728',
  '.auth-outer-login-event-2.attempt.json': '6418954302a651fa6e5ef72dce6fcbd928642f68549e0e2732e0e248d911627a',
  '.auth-outer-session-3.attempt.json': '12779150ab494e7b8a0bdb597cce924c8eec0e8190786c2ead46623ea3b2a070',
  '.aws-rds-before-disarm-2.attempt.json': '3f8113abf24ced9fbe773252505d15ce745357ddf83d1ccd0a6061318c8ba56e',
});
const cliIdentity = Object.freeze({ account: firstOpenSharedTrialProfile.accountId, region: firstOpenSharedTrialProfile.region,
  profile: firstOpenSharedTrialProfile.profile, principalArn: firstOpenSharedTrialProfile.principalArn,
  principalUserId: firstOpenSharedTrialProfile.principalUserId });
const proofSchema = 'techlong/t42-rds-only-withdrawal-outer-cli-proof/v1';
const issuedProofs = new WeakSet();
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const iso = value => new Date(value).toISOString();
const asTime = value => typeof value === 'string' && /(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(value) ? Date.parse(value) : NaN;
const local = value => typeof value === 'string' && /[+-][0-9]{2}:[0-9]{2}$/.test(value) ? asTime(value) : NaN;

function need(condition, code) {
  if (!condition) throw Error(`T42_RDS_ONLY_WITHDRAWAL_AUTH_${code}`);
}

function cache(readSession) {
  const { generation, expiresAt, refreshPresent } = readSession() ?? {};
  need(digest(generation) && Number.isSafeInteger(expiresAt) && refreshPresent === true, 'CACHE');
  return { generation, expiresAt, refreshPresent };
}

function facts(receipt) {
  const { readbackSha256, ...body } = receipt ?? {};
  need(digest(readbackSha256) && hash(body) === readbackSha256, 'RECEIPT');
  return body;
}

function freshGrant(response, match) {
  return response.Events.some(row => {
    const event = JSON.parse(row.CloudTrailEvent);
    const actor = event?.userIdentity;
    const details = event?.additionalEventData;
    return event?.eventSource === 'signin.amazonaws.com' && event.eventName === 'CreateOAuth2Token' && event.awsRegion === cliIdentity.region &&
      actor?.type === 'IAMUser' && actor.accountId === cliIdentity.account && actor.arn === cliIdentity.principalArn &&
      actor.principalId === cliIdentity.principalUserId && event.requestParameters?.client_id === 'arn:aws:signin:::devtools/same-device' &&
      !event.errorCode && !event.errorMessage && Date.parse(event.eventTime) === Date.parse(match.eventTimeUtc) &&
      details?.signInSessionArn === match.sessionArn && details.grant_type === 'authorization_code' && [true, 'true'].includes(details.success);
  });
}

function sameIdentity(value) {
  return Object.entries(cliIdentity).every(([key, expected]) => value?.[key] === expected);
}

function issue(evidence) {
  const proof = Object.freeze({ ...evidence, readbackSha256: hash(evidence) });
  issuedProofs.add(proof);
  return proof;
}

function pinned(bytes, expected) {
  return bytes instanceof Uint8Array && sha(bytes) === expected;
}

/** Use only the two separately approved identity metadata requests after the prior STS completed. */
export async function prepareFirstOpenRdsOnlyWithdrawalLookbackAuth({ authority, supplementReviewBytes, supplementApprovalBytes,
  prior, cacheWriteAt, readSession, callTransport, attempt, reservedNativePair, now = Date.now } = {}) {
  need([readSession, callTransport, attempt, now].every(fn => typeof fn === 'function'), 'DEPENDENCIES');
  const began = now();
  const historyOnly = isFirstOpenRdsOnlyWithdrawalHistoryReview(authority);
  need((historyOnly || isFirstOpenRdsOnlyWithdrawalReview(authority)) && authority.scopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 &&
    authority.approvedAt <= began && (historyOnly ? began >= authority.latestStartAt : began < authority.latestStartAt) &&
    pinned(supplementReviewBytes, lookbackSha256) &&
    supplementApprovalBytes instanceof Uint8Array, 'LOOKBACK_AUTHORITY');
  const review = JSON.parse(Buffer.from(supplementReviewBytes));
  const approval = JSON.parse(Buffer.from(supplementApprovalBytes));
  const approved = local(approval.observedAtLocal);
  need(approval.schema === 'techlong/t42-rds-only-direct-withdrawal-session-lookback-approval/v1' && approval.scopeSha256 === lookbackSha256 &&
    approval.priorScopeSha256 === authority.scopeSha256 && approval.confirmedInUserChat === true &&
    local(review.recordedAtLocalPowerShell) <= approved && approved <= began, 'LOOKBACK_APPROVAL');
  const endOfScope = historyOnly ? approved + 5 * minute : authority.latestStartAt;
  need(began < endOfScope, 'LOOKBACK_DEADLINE');
  need(pinned(prior?.admissionBytes, lookbackArchive.admission) && pinned(prior?.outcomeBytes, lookbackArchive.outcome) &&
    pinned(prior?.eventsBytes, lookbackArchive.events) && Array.isArray(prior?.claimBytes) && prior.claimBytes.length === 3 &&
    prior.claimBytes.every((bytes, index) => pinned(bytes, lookbackArchive.claims[index])), 'LOOKBACK_PRIOR');
  const admission = JSON.parse(Buffer.from(prior.admissionBytes));
  const result = JSON.parse(Buffer.from(prior.outcomeBytes));
  need(admission.digest === authority.scopeSha256 && admission.approvalSha256 === authority.approvalSha256 &&
    result.scopeSha256 === authority.scopeSha256 && result.windowKey === null && result.code === 'T42_RDS_ONLY_WITHDRAWAL_AUTH_OUTER_COVERAGE' &&
    local(result.completedAtLocal) <= approved, 'LOOKBACK_PRIOR');

  const initial = cache(readSession);
  const attested = local(review.exactAttestedLocalWrite);
  need(cacheWriteAt === attested && Math.abs(initial.expiresAt - attested - 15 * minute) < 10_000, 'LOOKBACK_CACHE');
  let short = initial;
  let nativeProof;
  if (initial.expiresAt < began + headroom + 20_000) {
    const eligible = initial.expiresAt - refreshWindow + 100;
    need(typeof reservedNativePair?.attempt === 'function' && Number.isSafeInteger(eligible) &&
      Math.max(eligible, began) + 20_000 < endOfScope, 'LOOKBACK_CACHE');
    if (eligible > began) await (reservedNativePair.sleep ?? wait)(eligible - began);
    const nativeAt = now();
    need(nativeAt >= eligible && nativeAt < endOfScope && isDeepStrictEqual(cache(readSession), initial), 'LOOKBACK_CACHE');
    const entry = Object.freeze({ scopeSha256: authority.scopeSha256, key: `native-cli-renewal:${initial.generation}`, ordinal: 1,
      previousGenerationSha256: initial.generation, attemptedAtUtc: iso(nativeAt),
      ...(historyOnly && { lookbackScopeSha256: lookbackSha256 }) });
    need(reservedNativePair.attempt(entry) === true, 'ATTEMPT');
    const nativeCutoff = Math.min(nativeAt + minute, endOfScope);
    const identity = assertFirstOpenSharedTrialProfileIdentity(await callTransport({ service: 'sts', action: 'get-caller-identity',
      parameters: {}, deadlineMs: nativeCutoff }));
    short = cache(readSession);
    const seen = now();
    need(seen >= nativeAt && seen < nativeCutoff && short.generation !== initial.generation &&
      short.expiresAt > Math.max(initial.expiresAt, seen + headroom + 20_000), 'LOOKBACK_RENEWAL');
    const facts = { ...entry, state: 'NATIVE_PROFILE_RENEWAL_OBSERVED_BEFORE_LOOKBACK', observedAtUtc: iso(seen),
      generation: short.generation, expiresAt: short.expiresAt, identity };
    nativeProof = Object.freeze({ ...facts, readbackSha256: hash(facts) });
  }
  const deadlineMs = Math.min(now() + minute, short.expiresAt - headroom - 1, endOfScope);
  const unchanged = () => need(now() < deadlineMs && isDeepStrictEqual(cache(readSession), short), 'LOOKBACK_CACHE');
  async function read(ordinal, key, row, parameters) {
    unchanged();
    need(attempt(Object.freeze({ scopeSha256: lookbackSha256, priorScopeSha256: authority.scopeSha256, key, ordinal,
      phase: 'authentication-lookback', attemptedAtUtc: iso(now()) })) === true, 'ATTEMPT');
    try { return await callTransport({ service: row.service, action: row.action, parameters, deadlineMs }); }
    finally { unchanged(); }
  }
  const [lookup, session] = review.reads;
  const audit = await read(1, 'lookback-login-event', lookup, lookup.parameters);
  const event = projectFirstOpenSharedTrialLoginEvent(audit, lookup.parameters, initial.generation);
  need(freshGrant(audit, event), 'FRESH_LOGIN_EVENT');
  const response = await read(2, 'lookback-session', session, { principalArn: cliIdentity.principalArn, sessionArn: event.sessionArn });
  const observed = now();
  const outer = Number.isSafeInteger(response?.expiresAt) && Number.isSafeInteger(response.expiresAt * 1000) &&
    response.expiresAt > 0 && response.expiresAt * 1000 < 8.64e15 ? response.expiresAt * 1000 : NaN;
  const issues = diagnoseFirstOpenSharedTrialCliSession(response, { ...event, observedAtMs: observed, requiredThroughMs: observed });
  const effectiveStopAt = Number.isFinite(outer) ? Math.min(observed + duration, outer - headroom) : NaN;
  if (Number.isFinite(outer) && short.expiresAt > outer) issues.push({ field: 'expiresAt', reason: 'SHORT_OUTSIDE_OUTER' });
  if (!(effectiveStopAt >= observed + minimumWithdrawal)) issues.push({ field: 'expiresAt', reason: 'WITHDRAWAL_WINDOW_INSUFFICIENT' });
  const diagnostics = Object.freeze({ scopeSha256: lookbackSha256, observedAtUtc: iso(observed),
    outerExpiresAt: Number.isFinite(outer) ? iso(outer) : null,
    effectiveStopAtUtc: !historyOnly && Number.isFinite(effectiveStopAt) ? iso(effectiveStopAt) : null,
    issues: Object.freeze(issues.map(issue => Object.freeze(issue))), lookbackReads: 2, priorFallbackReads: 3,
    nativeRefreshPairsUsed: Number(Boolean(nativeProof)), ...(historyOnly && { actionWindowClosed: true }) });
  if (historyOnly || issues.length !== 0) return Object.freeze({ proof: null, diagnostics, nativeProof });
  const proof = issue({ schema: proofSchema, scopeSha256: authority.scopeSha256, approvalSha256: authority.approvalSha256, ...cliIdentity,
    mode: 'VERIFIED_SESSION_LOOKBACK', preparedAtUtc: iso(observed), identityObservedAt: iso(observed),
    outerExpiresAt: diagnostics.outerExpiresAt, effectiveStopAt, generation: short.generation, expiresAt: short.expiresAt,
    sessionArnSha256: sha(event.sessionArn), freshLoginEventUtc: event.eventTimeUtc, usedFallbackReads: 2, priorFallbackReads: 3,
    lookbackScopeSha256: lookbackSha256, lookbackApprovalSha256: sha(supplementApprovalBytes),
    ...(nativeProof && { initialNativePairSha256: nativeProof.readbackSha256, initialNativePairsUsed: 1 }) });
  return Object.freeze({ proof, diagnostics, nativeProof });
}

/** Prove the new short generation and its enclosing session with exactly three one-shot reads. */
export async function prepareFirstOpenRdsOnlyWithdrawalAuth({ authority, loginBracket, cacheWriteAt, readSession, callTransport, attempt,
  now = Date.now } = {}) {
  need([readSession, callTransport, attempt, now].every(fn => typeof fn === 'function'), 'DEPENDENCIES');
  const began = now();
  const { scopeSha256, approvalSha256, approvedAt, latestStartAt, manifest } = authority ?? {};
  need(isFirstOpenRdsOnlyWithdrawalReview(authority) && digest(scopeSha256) && digest(approvalSha256) && sameIdentity(manifest?.identity) &&
    Number.isSafeInteger(approvedAt) && Number.isSafeInteger(latestStartAt) && approvedAt <= began && began < latestStartAt &&
    previouslyVerifiedOuterExpiry <= began + duration, 'AUTHORITY');
  const start = local(loginBracket?.startedAt);
  const finish = local(loginBracket?.finishedAt);
  const short = cache(readSession);
  const localCacheBoundary = Number.isSafeInteger(cacheWriteAt) && scopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 &&
    start === cacheWriteAt - 30_000 && finish === cacheWriteAt + 2_000 &&
    start >= local(manifest.reviewedAtLocalPowerShell) && Math.abs(short.expiresAt - cacheWriteAt - 15 * minute) < 10_000;
  need((start >= approvedAt || localCacheBoundary) && finish >= start && finish <= began && finish - start <= 300_000 &&
    (localCacheBoundary || began - finish < 5 * minute) && short.expiresAt > began + headroom, 'LOGIN_BRACKET');
  const deadlineMs = Math.min(began + minute, short.expiresAt - headroom - 1, latestStartAt);
  const unchanged = () => need(now() < deadlineMs && isDeepStrictEqual(cache(readSession), short), 'FALLBACK_CACHE');
  async function send(ordinal, key, service, action, parameters) {
    unchanged();
    const request = Object.freeze({ scopeSha256, key, ordinal, phase: 'authentication-fallback', attemptedAtUtc: iso(now()) });
    need(attempt(request) === true, 'ATTEMPT');
    try { return await callTransport({ service, action, parameters, deadlineMs }); }
    finally { unchanged(); }
  }
  assertFirstOpenSharedTrialProfileIdentity(await send(1, 'outer-identity', 'sts', 'get-caller-identity', {}));
  const query = { LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: 'CreateOAuth2Token' }],
    StartTime: iso(Math.floor(start / 1000) * 1000), EndTime: iso(Math.floor(finish / 1000) * 1000), MaxResults: 50 };
  const audit = await send(2, 'outer-login-event', 'cloudtrail', 'lookup-events', query);
  const event = projectFirstOpenSharedTrialLoginEvent(audit, query, short.generation);
  need(freshGrant(audit, event), 'FRESH_LOGIN_EVENT');
  const response = await send(3, 'outer-session', 'signin', 'get-session', { principalArn: cliIdentity.principalArn, sessionArn: event.sessionArn });
  const observed = now();
  need(diagnoseFirstOpenSharedTrialCliSession(response, { ...event, observedAtMs: observed, requiredThroughMs: observed + duration }).length === 0 &&
    short.expiresAt <= response.expiresAt * 1000, 'OUTER_COVERAGE');
  const evidence = { schema: proofSchema, scopeSha256, approvalSha256, ...cliIdentity, preparedAtUtc: iso(observed), identityObservedAt: iso(observed),
    outerExpiresAt: iso(response.expiresAt * 1000), generation: short.generation, expiresAt: short.expiresAt,
    sessionArnSha256: sha(event.sessionArn), freshLoginEventUtc: event.eventTimeUtc, usedFallbackReads: 3,
    bracketSha256: hash({ startedAt: loginBracket.startedAt, finishedAt: loginBracket.finishedAt }),
    ...(localCacheBoundary && { loginBracketBasis: 'PINNED_PROFILE_CACHE_WRITE_OBSERVATION' }) };
  return issue(evidence);
}

/** Verify the exact new cache observation under its distinct restart approval. */
export async function prepareFirstOpenRdsOnlyWithdrawalRestartAuth({ authority, cacheWriteAt, readSession, callTransport, attempt,
  now = Date.now } = {}) {
  need([readSession, callTransport, attempt, now].every(fn => typeof fn === 'function'), 'DEPENDENCIES');
  const began = now();
  const { scopeSha256, approvalSha256, approvedAt, latestStartAt, restart, reusedWithdrawalScopeSha256 } = authority ?? {};
  need(isFirstOpenRdsOnlyWithdrawalReview(authority) && scopeSha256 === firstOpenRdsOnlyWithdrawalRestartSha256 &&
    reusedWithdrawalScopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 && sameIdentity(restart.identity) &&
    approvedAt <= began && began < latestStartAt, 'RESTART_AUTHORITY');
  const { actualCacheWriteLocal, shortExpiresAtUtc, only } = restart.authentication;
  const stamped = local(actualCacheWriteLocal);
  const short = cache(readSession);
  need(cacheWriteAt === stamped && stamped >= approvedAt - 5 * minute && stamped <= began &&
    short.expiresAt === asTime(shortExpiresAtUtc) && short.expiresAt > began + headroom + 20_000 &&
    only.region === cliIdentity.region && only.eventName === 'CreateOAuth2Token' && only.maxResults === 50 &&
    only.startUtc === iso(Math.floor((stamped - 30_000) / 1000) * 1000) &&
    only.endUtc === iso(Math.floor((stamped + 2_000) / 1000) * 1000), 'RESTART_CACHE');
  const deadlineMs = Math.min(began + minute, short.expiresAt - headroom - 1, latestStartAt);
  const unchanged = () => need(now() < deadlineMs && isDeepStrictEqual(cache(readSession), short), 'RESTART_CACHE');
  async function read(ordinal, key, service, action, parameters) {
    unchanged();
    need(attempt(Object.freeze({ scopeSha256, key, ordinal, phase: 'authentication-fallback', attemptedAtUtc: iso(now()) })) === true, 'ATTEMPT');
    try { return await callTransport({ service, action, parameters, deadlineMs }); }
    finally { unchanged(); }
  }
  assertFirstOpenSharedTrialProfileIdentity(await read(1, 'outer-identity', 'sts', 'get-caller-identity', {}));
  const query = { LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: only.eventName }],
    StartTime: only.startUtc, EndTime: only.endUtc, MaxResults: only.maxResults };
  const audit = await read(2, 'outer-login-event', 'cloudtrail', 'lookup-events', query);
  const event = projectFirstOpenSharedTrialLoginEvent(audit, query, short.generation);
  need(freshGrant(audit, event), 'FRESH_LOGIN_EVENT');
  const result = await read(3, 'outer-session', 'signin', 'get-session', { principalArn: cliIdentity.principalArn, sessionArn: event.sessionArn });
  const observed = now();
  const issues = diagnoseFirstOpenSharedTrialCliSession(result, { ...event, observedAtMs: observed, requiredThroughMs: observed });
  const expiry = Number.isSafeInteger(result?.expiresAt) && Number.isSafeInteger(result.expiresAt * 1000) &&
    result.expiresAt > 0 && result.expiresAt * 1000 < 8.64e15 ? result.expiresAt * 1000 : NaN;
  const effectiveStopAt = Math.min(observed + duration, expiry - headroom);
  if (!(effectiveStopAt >= observed + minimumWithdrawal) || short.expiresAt > expiry || issues.length !== 0) {
    throw Object.assign(Error('T42_RDS_ONLY_WITHDRAWAL_AUTH_RESTART_OUTER_COVERAGE'), {
      diagnostics: Object.freeze({ outerExpiresAt: Number.isFinite(expiry) ? iso(expiry) : null,
        effectiveStopAtUtc: Number.isFinite(effectiveStopAt) ? iso(effectiveStopAt) : null, issues, attemptedReads: 3 }),
    });
  }
  return issue({ schema: proofSchema, scopeSha256, approvalSha256, ...cliIdentity, mode: 'FRESH_RESTART_SESSION',
    preparedAtUtc: iso(observed), identityObservedAt: iso(observed), outerExpiresAt: iso(expiry), effectiveStopAt,
    generation: short.generation, expiresAt: short.expiresAt, sessionArnSha256: sha(event.sessionArn), freshLoginEventUtc: event.eventTimeUtc,
    usedFallbackReads: 3, bracketSha256: hash(query), cacheObservedAtUtc: iso(stamped), reusedWithdrawalScopeSha256 });
}

/** Restore only the exact morning proof and its already-open window without repeating the three authentication reads. */
export function restoreFirstOpenRdsOnlyWithdrawalRestartAuth({ authority, history, readArtifact, readSession, afterTargetStatus = false,
  now = Date.now } = {}) {
  need([readArtifact, readSession, now].every(fn => typeof fn === 'function') &&
    isFirstOpenRdsOnlyWithdrawalReview(authority) && authority.scopeSha256 === firstOpenRdsOnlyWithdrawalRestartSha256, 'RESTART_RECOVERY');
  const observed = now();
  const open = suffix => {
    const bytes = readArtifact(restartArchive + suffix);
    need(pinned(bytes, restartAuthArchive[suffix]), 'RESTART_RECOVERY_ARTIFACT');
    return Buffer.from(bytes);
  };
  const admission = JSON.parse(open('.attempt.json'));
  const result = JSON.parse(open('.result.json'));
  const events = open('.events.ndjson').toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const proof = Object.freeze(JSON.parse(open('.auth-result.json')));
  const evidence = facts(proof);
  const before = JSON.parse(open('.aws-rds-before-disarm-2.attempt.json'));
  const windowKey = '20261201-1339';
  need(admission.digest === authority.scopeSha256 && admission.approvalSha256 === authority.approvalSha256 &&
    events.length === 7 && events.every(row => row.scopeSha256 === authority.scopeSha256) &&
    evidence.scopeSha256 === authority.scopeSha256 && evidence.approvalSha256 === authority.approvalSha256 &&
    evidence.mode === 'FRESH_RESTART_SESSION' && evidence.usedFallbackReads === 3 &&
    result.scopeSha256 === authority.scopeSha256 && result.windowKey === windowKey && result.sourceClosed === false &&
    result.code === 'T42_RDS_ONLY_NEXT_FIELD_RDS_AVAILABILITY' && result.actualRequests.reads === 1 && result.actualRequests.writes === 0 &&
    result.actualRequests.uncertainWrite === false && result.actualRequests.byKey['rds-before-disarm'] === 2 &&
    result.authUsage.fallbackReads === 3 && result.authUsage.nativeRefreshReserveUsed === 0 && result.authUsage.stsReserveUsed === 0,
  'RESTART_RECOVERY_STATE');
  let at = local(admission.admittedAtLocal);
  for (const [index, key] of ['outer-identity', 'outer-login-event', 'outer-session'].entries()) {
    const ordinal = index + 1;
    const attempt = JSON.parse(open(`.auth-${key}-${ordinal}.attempt.json`));
    const event = events[index];
    const sent = asTime(attempt.attemptedAtUtc);
    const noted = asTime(event.observedAtUtc);
    need(attempt.scopeSha256 === authority.scopeSha256 && attempt.key === key && attempt.ordinal === ordinal &&
      event.namespace === 'auth' && event.key === key && event.ordinal === ordinal && event.isWrite === false &&
      at <= sent && sent <= noted && noted <= asTime(evidence.preparedAtUtc), 'RESTART_RECOVERY_CLAIM');
    at = noted;
  }
  const openingBytes = readArtifact(restartArchive + '.operator-cutoff.json');
  let continuation;
  let targetStatus;
  let latest = before;
  if (afterTargetStatus) {
    const artifacts = Object.fromEntries(Object.entries(restartTargetStatusArchive).map(([suffix, digest]) => {
      const bytes = readArtifact(targetStatusArchive + suffix);
      need(pinned(bytes, digest), 'RESTART_STATUS_ARTIFACT');
      return [suffix, Buffer.from(bytes)];
    }));
    const admitted = JSON.parse(artifacts['.attempt.json']);
    const outcome = JSON.parse(artifacts['.result.json']);
    const readEvents = artifacts['.events.ndjson'].toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    latest = JSON.parse(artifacts['.aws-rds-before-disarm-3.attempt.json']);
    targetStatus = JSON.parse(artifacts['.target-status.json']);
    need(readEvents.length === 2 && readEvents.every(row => row.scopeSha256 === authority.scopeSha256 && row.windowKey === windowKey) &&
      admitted.digest === authority.scopeSha256 && admitted.approvalSha256 === authority.approvalSha256 &&
      outcome.scopeSha256 === authority.scopeSha256 && outcome.windowKey === windowKey && outcome.outcome === 'RDS_STATUS_READ_ONLY' &&
      outcome.sourceClosed === false && outcome.actualRequests.reads === 1 && outcome.actualRequests.writes === 0 &&
      outcome.actualRequests.cumulativeReads === 2 && outcome.authUsage.fallbackReads === 3 && outcome.authUsage.nativeRefreshReserveUsed === 0 &&
      latest.scopeSha256 === authority.scopeSha256 && latest.windowKey === windowKey && latest.key === before.key && latest.ordinal === 3 &&
      latest.isWrite === false && readEvents[0].state === 'REQUEST_CLAIMED' && readEvents[0].namespace === 'aws' &&
      readEvents[0].key === latest.key && readEvents[0].ordinal === latest.ordinal && readEvents[0].isWrite === false &&
      readEvents[1].state === 'WITHDRAWAL_TARGET_STATUS_DIAGNOSTIC' && isDeepStrictEqual(outcome.target, targetStatus) &&
      isDeepStrictEqual(readEvents[1].target, targetStatus) && targetStatus.identityConfirmed === true &&
      targetStatus.dbInstanceIdentifier === authority.manifest.resources.dbName && targetStatus.dbiResourceId === authority.manifest.resources.dbiResourceId &&
      targetStatus.status === 'available' && targetStatus.deletionProtection === true && targetStatus.pendingModificationCount === 0 &&
      targetStatus.masterSecretStatus === 'active' && local(result.completedAtLocal) <= local(admitted.admittedAtLocal) &&
      local(admitted.admittedAtLocal) <= asTime(latest.attemptedAtUtc) && asTime(latest.attemptedAtUtc) <= asTime(readEvents[0].observedAtUtc) &&
      asTime(readEvents[0].observedAtUtc) <= asTime(targetStatus.observedAtUtc) && asTime(targetStatus.observedAtUtc) <= asTime(readEvents[1].observedAtUtc) &&
      asTime(readEvents[1].observedAtUtc) <= local(outcome.completedAtLocal) && local(outcome.completedAtLocal) <= observed,
    'RESTART_STATUS_STATE');
    continuation = { statusAdmissionBytes: artifacts['.attempt.json'], targetStatusBytes: artifacts['.target-status.json'] };
  }
  const scope = restoreFirstOpenRdsOnlyWithdrawalRestartOpening({ review: authority, history, actor: proof, openingBytes, now: observed, ...continuation });
  if (targetStatus) need(asTime(targetStatus.observedAtUtc) < scope.window.beforeProofBy, 'RESTART_STATUS_TIME');
  const opening = events[3];
  const claim = events[5];
  const stopped = events[6];
  const claimedAt = asTime(before.attemptedAtUtc);
  const dueUtc = Object.fromEntries(Object.entries(scope.window).map(([key, value]) => [key, iso(value)]));
  need(scope.windowKey === windowKey && opening.state === 'WITHDRAWAL_WINDOW_OPENED' && opening.openedAtLocal === scope.openedAtLocal &&
    isDeepStrictEqual(opening.dueUtc, dueUtc) && asTime(evidence.preparedAtUtc) <= scope.window.openedAt &&
    before.scopeSha256 === authority.scopeSha256 && before.key === 'rds-before-disarm' && before.ordinal === 2 && before.isWrite === false &&
    claim.key === before.key && claim.ordinal === before.ordinal && claim.isWrite === false && claim.namespace === 'aws' &&
    scope.window.openedAt <= claimedAt && claimedAt <= asTime(claim.observedAtUtc) && stopped.state === 'FIELD_STOPPED' &&
    stopped.phase === 'drain-readback' && stopped.code === result.code && asTime(claim.observedAtUtc) <= asTime(stopped.observedAtUtc) &&
    asTime(stopped.observedAtUtc) <= local(result.completedAtLocal) && local(result.completedAtLocal) <= observed, 'RESTART_RECOVERY_CHRONOLOGY');
  const current = cache(readSession);
  need(current.generation === proof.generation && current.expiresAt === proof.expiresAt &&
    (afterTargetStatus ? asTime(proof.outerExpiresAt) > observed : current.expiresAt > observed), 'RESTART_RECOVERY_CACHE');
  issuedProofs.add(proof);
  return Object.freeze({ proof, scope, openedAtLocal: scope.openedAtLocal, windowKey, dueUtc: Object.freeze(dueUtc), targetReadClaim: Object.freeze(latest),
    ...(targetStatus && { targetStatus: Object.freeze(targetStatus), requiresNativeRenewal: current.expiresAt <= observed + headroom + 20_000 }) });
}

/** Bind only the existing exact outer session, without contacting AWS or reusing an earlier action slot. */
export function prepareFirstOpenRdsOnlyWithdrawalCarriedAuth({ authority, history, priorOuterProofBytes, readSession,
  now = Date.now } = {}) {
  need(typeof readSession === 'function' && typeof now === 'function', 'DEPENDENCIES');
  const prepared = now();
  need(isFirstOpenRdsOnlyWithdrawalReview(authority) && authority.scopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 &&
    isFirstOpenRdsOnlyFreshDrainHistory(history) && history.scopeSha256 === originalScopeSha256 && history.authRenewals.length === 4 &&
    authority.approvedAt <= prepared && prepared < authority.latestStartAt, 'CARRIED_AUTHORITY');
  need(priorOuterProofBytes instanceof Uint8Array && sha(priorOuterProofBytes) === originalOuterArtifactSha256, 'CARRIED_PROOF');
  const archived = JSON.parse(Buffer.from(priorOuterProofBytes));
  const outer = facts(archived);
  const expiry = asTime(outer.outerExpiresAt);
  need(outer.schema === 'techlong/t42-rds-only-next-outer-cli-proof/v1' && sameIdentity(outer) && outer.scopeSha256 === originalScopeSha256 &&
    outer.usedFallbackReads === 3 && expiry === previouslyVerifiedOuterExpiry && [outer.generation, outer.sessionArnSha256].every(digest),
  'CARRIED_PROOF');
  const { generation, expiresAt } = outer;
  let latest = { generation, expiresAt, observedAt: asTime(outer.preparedAtUtc) };
  for (const [index, { attempt, receipt }] of history.authRenewals.entries()) {
    const received = facts(receipt);
    const sent = asTime(attempt.attemptedAtUtc);
    const seen = asTime(received.observedAtUtc);
    need(attempt.scopeSha256 === originalScopeSha256 && attempt.ordinal === index + 1 &&
      attempt.key === `native-cli-renewal:${latest.generation}` && attempt.previousGenerationSha256 === latest.generation &&
      Object.entries(attempt).every(([key, value]) => received[key] === value) &&
      received.outerProofSha256 === archived.readbackSha256 && received.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' &&
      sent >= Math.max(latest.observedAt, latest.expiresAt - refreshWindow) && sent <= seen && seen <= prepared &&
      digest(received.generation) && received.generation !== latest.generation &&
      Number.isSafeInteger(received.expiresAt) && received.expiresAt > latest.expiresAt && received.expiresAt <= expiry, 'CARRIED_CHAIN');
    assertFirstOpenSharedTrialProfileIdentity(received.identity);
    latest = { generation: received.generation, expiresAt: received.expiresAt, observedAt: seen };
  }
  const current = cache(readSession);
  need(current.generation === latest.generation && current.expiresAt === latest.expiresAt &&
    current.expiresAt <= prepared + refreshWindow, 'CARRIED_CACHE');
  const effectiveStopAt = expiry - headroom;
  need(prepared + headroom < effectiveStopAt && effectiveStopAt < prepared + duration, 'CARRIED_WINDOW');
  return issue({ schema: proofSchema, scopeSha256: authority.scopeSha256, approvalSha256: authority.approvalSha256, ...cliIdentity,
    mode: 'ARCHIVED_OUTER_CONTINUITY', preparedAtUtc: iso(prepared), identityObservedAt: iso(latest.observedAt),
    outerExpiresAt: outer.outerExpiresAt, effectiveStopAt, generation: latest.generation, expiresAt: latest.expiresAt,
    sessionArnSha256: outer.sessionArnSha256, usedFallbackReads: 0, priorOuterProofSha256: archived.readbackSha256,
    priorRenewalsVerified: 4 });
}

/** Carry the proved morning outer identity into the separately approved source-closed epoch. */
export function prepareFirstOpenRdsOnlyWithdrawalSourceClosedAuth({ authority, readArtifact, readSession, now = Date.now } = {}) {
  need([readArtifact, readSession, now].every(fn => typeof fn === 'function'), 'DEPENDENCIES');
  const observed = now();
  need(isFirstOpenRdsOnlyWithdrawalReview(authority) && authority.sourceClosed &&
    authority.reusedMorningScopeSha256 === firstOpenRdsOnlyWithdrawalRestartSha256 &&
    authority.reusedWithdrawalScopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 &&
    authority.approvedAt <= observed && observed < authority.latestStartAt, 'SOURCE_CLOSED_AUTHORITY');
  const archivedBytes = readArtifact(restartArchive + '.auth-result.json');
  need(pinned(archivedBytes, restartAuthArchive['.auth-result.json']), 'SOURCE_CLOSED_PROOF');
  const prior = JSON.parse(Buffer.from(archivedBytes));
  const archived = facts(prior);
  const outer = asTime(archived.outerExpiresAt);
  need(archived.schema === proofSchema && archived.mode === 'FRESH_RESTART_SESSION' &&
    archived.scopeSha256 === authority.reusedMorningScopeSha256 && archived.approvalSha256 === authority.morningApprovalSha256 &&
    archived.usedFallbackReads === 3 && sameIdentity(archived) && [archived.generation, archived.sessionArnSha256].every(digest) &&
    asTime(archived.identityObservedAt) <= authority.approvedAt && outer > observed, 'SOURCE_CLOSED_PROOF');
  const short = cache(readSession);
  need(short.generation === archived.generation && short.expiresAt === archived.expiresAt &&
    short.expiresAt <= observed + refreshWindow, 'SOURCE_CLOSED_CACHE');
  const effectiveStopAt = Math.min(observed + duration, outer - headroom);
  need(effectiveStopAt >= observed + minimumWithdrawal, 'SOURCE_CLOSED_COVERAGE');
  return issue({ schema: proofSchema, scopeSha256: authority.scopeSha256, approvalSha256: authority.approvalSha256, ...cliIdentity,
    mode: 'ARCHIVED_MORNING_OUTER_CONTINUITY', preparedAtUtc: iso(observed), identityObservedAt: archived.identityObservedAt,
    outerExpiresAt: archived.outerExpiresAt, effectiveStopAt, generation: short.generation, expiresAt: short.expiresAt,
    sessionArnSha256: archived.sessionArnSha256, usedFallbackReads: 0, archivedFallbackReads: 3, archivedOuterProofSha256: prior.readbackSha256,
    reusedMorningScopeSha256: authority.reusedMorningScopeSha256 });
}

/** Native refresh stays in the current approved withdrawal epoch and uses one paired STS per generation. */
export function createFirstOpenRdsOnlyWithdrawalAuth({ scope, proof, readSession, callTransport, attempt, previousRenewals = [],
  now = Date.now } = {}) {
  need([readSession, callTransport, attempt, now].every(fn => typeof fn === 'function') && Array.isArray(previousRenewals) &&
    previousRenewals.length <= limit, 'DEPENDENCIES');
  need(issuedProofs.has(proof), 'LOCAL_PROOF');
  const evidence = facts(proof);
  const { scopeSha256, approvalSha256, window } = scope ?? {};
  const opened = window?.openedAt;
  const stop = window?.independentStopBy;
  const observedAt = asTime(evidence.identityObservedAt);
  const preparedAt = asTime(evidence.preparedAtUtc);
  const outer = asTime(evidence.outerExpiresAt);
  const carried = evidence.mode === 'ARCHIVED_OUTER_CONTINUITY';
  const lookback = evidence.mode === 'VERIFIED_SESSION_LOOKBACK';
  const restart = evidence.mode === 'FRESH_RESTART_SESSION';
  const sourceClosed = evidence.mode === 'ARCHIVED_MORNING_OUTER_CONTINUITY';
  const initialNative = lookback && evidence.initialNativePairsUsed === 1 ? 1 : 0;
  need(isFirstOpenRdsOnlyWithdrawalAuthority(scope) && digest(scopeSha256) && digest(approvalSha256) && evidence.schema === proofSchema && evidence.scopeSha256 === scopeSha256 &&
    evidence.approvalSha256 === approvalSha256 && sameIdentity(evidence) && [evidence.generation, evidence.sessionArnSha256].every(digest) &&
    Number.isSafeInteger(opened) && observedAt <= preparedAt && preparedAt <= opened && opened - preparedAt < 5 * minute &&
    opened < stop && outer > stop && Number.isSafeInteger(evidence.expiresAt) && evidence.expiresAt <= outer &&
    (sourceClosed ? scope.sourceClosed && evidence.reusedMorningScopeSha256 === scope.reusedMorningScopeSha256 &&
      scope.reusedMorningScopeSha256 === firstOpenRdsOnlyWithdrawalRestartSha256 && evidence.usedFallbackReads === 0 &&
      evidence.archivedFallbackReads === 3 && digest(evidence.archivedOuterProofSha256) && stop === evidence.effectiveStopAt && stop <= opened + duration :
      restart ? scopeSha256 === firstOpenRdsOnlyWithdrawalRestartSha256 && evidence.usedFallbackReads === 3 &&
      evidence.reusedWithdrawalScopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 && digest(evidence.bracketSha256) &&
      stop === evidence.effectiveStopAt && stop <= opened + duration && asTime(evidence.freshLoginEventUtc) <= observedAt &&
      asTime(evidence.cacheObservedAtUtc) === local(scope.restart.authentication.actualCacheWriteLocal) :
      lookback ? scopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 && evidence.usedFallbackReads === 2 &&
      evidence.priorFallbackReads === 3 && evidence.lookbackScopeSha256 === lookbackSha256 && digest(evidence.lookbackApprovalSha256) &&
      stop === evidence.effectiveStopAt && stop <= opened + duration && asTime(evidence.freshLoginEventUtc) <= observedAt &&
      (initialNative ? digest(evidence.initialNativePairSha256) : evidence.initialNativePairsUsed === undefined) :
      carried ? scopeSha256 === firstOpenRdsOnlyDirectWithdrawalSha256 && evidence.usedFallbackReads === 0 &&
      evidence.priorRenewalsVerified === 4 && digest(evidence.priorOuterProofSha256) && stop === evidence.effectiveStopAt && stop < opened + duration :
      evidence.usedFallbackReads === 3 && digest(evidence.bracketSha256) && stop === opened + duration && observedAt === preparedAt &&
      asTime(evidence.freshLoginEventUtc) <= observedAt && evidence.expiresAt > observedAt + headroom),
  'PROOF_BINDING');
  const generations = new Set([evidence.generation]);
  let trusted = { generation: evidence.generation, expiresAt: evidence.expiresAt, observedAt };
  let used = initialNative;
  let claimed = initialNative + previousRenewals.length;
  need(claimed <= limit, 'RESERVE');
  let busy = false;
  let stopped = false;

  function accept({ entry, receipt }) {
    const sent = asTime(entry?.attemptedAtUtc);
    const seen = asTime(receipt?.observedAtUtc);
    need(entry?.scopeSha256 === scopeSha256 && entry.ordinal === used + 1 && entry.previousGenerationSha256 === trusted.generation &&
      entry.key === `native-cli-renewal:${trusted.generation}` && Object.entries(entry).every(([key, value]) => receipt[key] === value) &&
      sent >= Math.max(opened, trusted.observedAt, trusted.expiresAt - refreshWindow) && seen >= sent && seen < stop && seen <= now() &&
      receipt.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' && receipt.outerProofSha256 === proof.readbackSha256 && digest(receipt.generation) &&
      !generations.has(receipt.generation) && Number.isSafeInteger(receipt.expiresAt) &&
      receipt.expiresAt > Math.max(trusted.expiresAt, seen + headroom) && receipt.expiresAt <= outer, 'RENEWAL_CHAIN');
    assertFirstOpenSharedTrialProfileIdentity(receipt.identity);
    generations.add(receipt.generation);
    trusted = { generation: receipt.generation, expiresAt: receipt.expiresAt, observedAt: seen };
    used++;
  }
  for (const { attempt: entry, receipt } of previousRenewals) accept({ entry, receipt: facts(receipt) });

  function active(time) {
    need(!busy && !stopped && time >= opened && time < stop, 'WINDOW');
  }
  function session() {
    const current = cache(readSession);
    if (trusted.generation !== current.generation || trusted.expiresAt !== current.expiresAt) {
      stopped = true;
      need(false, 'SESSION_GENERATION');
    }
    return current;
  }
  function assertCurrent({ deadlineMs } = {}) {
    const time = now();
    active(time);
    need(!(carried || sourceClosed) || used > 0, 'FIRST_NATIVE_PAIR_REQUIRED');
    const through = deadlineMs ?? time;
    const current = session();
    need(Number.isSafeInteger(through) && through >= time && through <= stop && current.expiresAt > through + headroom, 'HEADROOM');
    return Object.freeze(current);
  }
  async function renew({ deadlineMs = stop } = {}) {
    const started = now();
    active(started);
    const finish = Math.min(deadlineMs, stop);
    const before = session();
    need(Number.isSafeInteger(finish) && finish > started && before.expiresAt <= started + refreshWindow, 'NATIVE_WINDOW');
    if (claimed >= limit) { stopped = true; need(false, 'RESERVE'); }
    const entry = Object.freeze({ scopeSha256, key: `native-cli-renewal:${before.generation}`, ordinal: used + 1,
      previousGenerationSha256: before.generation, attemptedAtUtc: iso(started) });
    busy = true;
    try {
      need(attempt(entry) === true, 'ATTEMPT');
      claimed++;
      session();
      need(!stopped && now() < finish, 'CUTOFF');
      const identity = assertFirstOpenSharedTrialProfileIdentity(await callTransport({ service: 'sts', action: 'get-caller-identity',
        parameters: {}, deadlineMs: finish }));
      const next = cache(readSession);
      const seen = now();
      need(!stopped && seen < finish, 'CUTOFF');
      const receipt = { ...entry, state: 'NATIVE_PROFILE_RENEWAL_OBSERVED', observedAtUtc: iso(seen), outerProofSha256: proof.readbackSha256,
        generation: next.generation, expiresAt: next.expiresAt, identity };
      accept({ entry, receipt });
      return Object.freeze({ ...receipt, readbackSha256: hash(receipt) });
    } catch (error) {
      stopped = true;
      throw error;
    } finally { busy = false; }
  }
  const usage = () => ({ fallbackReads: evidence.usedFallbackReads, nativeRefreshReserveUsed: claimed, stsReserveUsed: claimed, stopped });
  return Object.freeze({ assertCurrent, renew, usage, close: () => { stopped = true; } });
}
