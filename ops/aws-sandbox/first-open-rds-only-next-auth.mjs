import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertFirstOpenSharedTrialProfileIdentity, firstOpenSharedTrialProfile } from './first-open-shared-trial-profile-cli.mjs';
import { diagnoseFirstOpenSharedTrialCliSession, projectFirstOpenSharedTrialLoginEvent } from './first-open-shared-trial-fresh-cli-coverage.mjs';
import { firstOpenSharedTrialFreshPreflightHeadroomMs as headroom, firstOpenSharedTrialNativeRefreshWindowMs as refreshWindow } from './first-open-shared-trial-profile-execution.mjs';

export const firstOpenRdsOnlyNextReviewSha256 = 'b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2';
export const firstOpenRdsOnlySameNameReviewSha256 = 'dc069ec3ab16912ed64338baefdcc5aa4a262c53a3ed8d57d9412473657e07e4';
export const firstOpenRdsOnlyFreshReadinessReviewSha256 = 'fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11';
export const firstOpenRdsOnlyFreshLoginBracketSupplementSha256 = 'b09558052f2c1d310ababf4e2808bb5bf80ad87cc44a0028ba95753a012af44f';
const originalReview = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const originalAuth = 'ab726aec1073b5ac564cf10321d16dfe5222544a46ad23fe128f3107c2847f2b';
const nextSourceProof = 'c89d83a43afb44f0d76735b7b9a99fd36bb0909a92b63398efc888c80a88c63f';
const authoritySchemas = new Map([
  [firstOpenRdsOnlyNextReviewSha256, 'techlong/t42-rds-only-next-source-field-approval/v1'],
  [firstOpenRdsOnlySameNameReviewSha256, 'techlong/t42-rds-only-same-name-field-approval/v1'],
  [firstOpenRdsOnlyFreshReadinessReviewSha256, 'techlong/t42-rds-only-same-name-fresh-readiness-approval/v1'],
]);
const proofSchema = 'techlong/t42-rds-only-next-outer-cli-proof/v1';
const minute = 60_000;
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const stamp = value => new Date(value).toISOString();
const instant = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const { accountId: account, region, profile, principalArn, principalUserId } = firstOpenSharedTrialProfile;
const identity = Object.freeze({ account, region, profile, principalArn, principalUserId });

function need(condition, name) {
  if (!condition) throw new Error(`T42_RDS_ONLY_NEXT_AUTH_${name}`);
}

function signedEvidence(receipt) {
  const { readbackSha256, ...evidence } = receipt ?? {};
  need(digest(readbackSha256) && hash(evidence) === readbackSha256, 'EVIDENCE_DIGEST');
  return evidence;
}

function sameIdentity(value) {
  need(Object.entries(identity).every(([key, expected]) => value?.[key] === expected), 'IDENTITY');
}

function localSession(readSession) {
  const session = readSession();
  need(digest(session?.generation) && Number.isSafeInteger(session.expiresAt) && session.refreshPresent === true, 'CACHE');
  return { generation: session.generation, expiresAt: session.expiresAt, refreshPresent: true };
}

function verifyRenewalHistory({ entries, scope, mainScope, proofDigest, seed, opened, through, outerExpiry }) {
  need(Array.isArray(entries) && entries.length <= 12, 'RENEWAL_CHAIN');
  const generations = new Set([seed.generation]);
  let previous = seed;
  for (const [index, { attempt, receipt }] of entries.entries()) {
    const data = signedEvidence(receipt);
    const attempted = instant(attempt?.attemptedAtUtc);
    const observed = instant(data.observedAtUtc);
    need(attempt?.scopeSha256 === scope && (mainScope === undefined || attempt.mainScopeSha256 === mainScope) && attempt.ordinal === index + 1 &&
      attempt.key === `native-cli-renewal:${previous.generation}` && attempt.previousGenerationSha256 === previous.generation &&
      Object.entries(attempt).every(([key, value]) => data[key] === value) && attempted >= Math.max(opened, previous.observed) &&
      attempted >= previous.expiresAt - refreshWindow && observed >= attempted && observed <= through &&
      data.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' && data.outerProofSha256 === proofDigest &&
      digest(data.generation) && !generations.has(data.generation) && Number.isSafeInteger(data.expiresAt) &&
      data.expiresAt > Math.max(previous.expiresAt, observed + headroom) && data.expiresAt <= outerExpiry, 'RENEWAL_CHAIN');
    assertFirstOpenSharedTrialProfileIdentity(data.identity);
    previous = { generation: data.generation, expiresAt: data.expiresAt, observed };
    generations.add(data.generation);
  }
  return { ...previous, generations };
}

function historicalProof(history, now, review, isSameName) {
  const proof = signedEvidence(history.outerProof);
  const opened = instant(history.openedAt);
  const observed = instant(proof.observedAtUtc);
  const outerExpiry = instant(proof.outerExpiryUtc);
  const expiresAt = instant(proof.observedShortExpiryUtc);
  sameIdentity(proof);
  need(proof.schema === 'techlong/t42-rds-only-cli-outer-proof/v1' && proof.state === 'EXACT_ACTIVE_CLI_SESSION' &&
    proof.scopeSha256 === originalAuth && proof.mainScopeSha256 === originalReview && digest(proof.generationSha256) &&
    digest(proof.sessionArnSha256) && proof.readAttempts === 3 && proof.refreshPresent === true &&
    observed <= opened && opened <= now && expiresAt > observed && expiresAt <= outerExpiry, 'HISTORICAL_PROOF');
  let current = verifyRenewalHistory({ entries: history.renewals, scope: originalAuth, mainScope: originalReview,
    proofDigest: history.outerProof.readbackSha256, seed: { generation: proof.generationSha256, expiresAt, observed },
    opened, through: Math.min(now, opened + 110 * minute - 1), outerExpiry });
  if (isSameName) {
    const { fieldAttempt, renewalAttempt, renewalReceiptBytes } = history.nextSource ?? {};
    const nextOpened = instant(fieldAttempt?.openedAtLocal);
    const nextClosed = instant(fieldAttempt?.dueUtc?.independentStopBy);
    need(history.renewals.length === 4 && review.binds.actions.sha256 === firstOpenRdsOnlyNextReviewSha256 &&
      fieldAttempt?.scopeSha256 === firstOpenRdsOnlyNextReviewSha256 && fieldAttempt.windowKey === review.selectorReuse.priorWindowKey &&
      fieldAttempt.approvalEvidenceSha256 === nextSourceProof && nextOpened >= current.observed && nextClosed === nextOpened + 120 * minute &&
      renewalReceiptBytes instanceof Uint8Array && sha(renewalReceiptBytes) === review.binds.lastNativeRenewal.sha256, 'NEXT_SOURCE_PROOF');
    const receipt = JSON.parse(Buffer.from(renewalReceiptBytes));
    current = verifyRenewalHistory({ entries: [{ attempt: renewalAttempt, receipt }], scope: firstOpenRdsOnlyNextReviewSha256,
      proofDigest: nextSourceProof, seed: current, opened: nextOpened, through: Math.min(now, nextClosed - 1), outerExpiry });
  }
  return { ...current, outerExpiry, sessionArnSha256: proof.sessionArnSha256, historicalProofSha256: history.outerProof.readbackSha256,
    historicalRenewalsObserved: history.renewals.length + Number(isSameName) };
}

function approved(reviewBytes, approvalBytes, now) {
  const scopeSha256 = reviewBytes instanceof Uint8Array ? sha(reviewBytes) : null;
  need(authoritySchemas.has(scopeSha256) && approvalBytes instanceof Uint8Array, 'REVIEW');
  const review = JSON.parse(Buffer.from(reviewBytes));
  const approval = JSON.parse(Buffer.from(approvalBytes));
  sameIdentity(review.identity);
  const isFresh = scopeSha256 === firstOpenRdsOnlyFreshReadinessReviewSha256;
  const latestStart = isFresh ? Infinity : instant(review.timing.observationsLatestStartUtc);
  need(approval?.schema === authoritySchemas.get(scopeSha256) && approval.scopeSha256 === scopeSha256 &&
    approval.confirmedInUserChat === true && approval.attendsUntilIndependentStop === true && approval.privatePsqlHandoffByUser === true &&
    instant(approval.observedAtLocal) >= instant(review.recordedAtLocalPowerShell) && instant(approval.observedAtLocal) <= now &&
    now < latestStart, 'APPROVAL');
  const isSameName = scopeSha256 === firstOpenRdsOnlySameNameReviewSha256;
  const auth = isFresh ? review.authentication : isSameName ? review.requestLimits.auth : review.approval.identityRenewal;
  return { review, auth, isSameName, isFresh, latestStart, scopeSha256, approvalSha256: sha(approvalBytes) };
}

function freshAuthorizationEvent(response, event) {
  // The CloudTrail projector first proves the unique exact CLI event. Require a user login, not a refresh grant.
  return response.Events.some(row => {
    const audit = JSON.parse(row.CloudTrailEvent);
    const actor = audit?.userIdentity;
    const detail = audit?.additionalEventData;
    return audit?.eventSource === 'signin.amazonaws.com' && audit.eventName === 'CreateOAuth2Token' && audit.awsRegion === region &&
      actor?.type === 'IAMUser' && actor.accountId === account && actor.arn === principalArn && actor.principalId === principalUserId &&
      audit.requestParameters?.client_id === 'arn:aws:signin:::devtools/same-device' && !audit.errorCode && !audit.errorMessage &&
      Date.parse(audit.eventTime) === Date.parse(event.eventTimeUtc) && detail?.signInSessionArn === event.sessionArn &&
      detail.grant_type === 'authorization_code' && [true, 'true'].includes(detail.success);
  });
}

/** Validate the sole approved extension to the exact fresh-login event selector. */
export function verifyFirstOpenRdsOnlyFreshLoginBracketSupplement({ reviewBytes, approvalBytes, loginBracket, now = Date.now() } = {}) {
  const scopeSha256 = firstOpenRdsOnlyFreshLoginBracketSupplementSha256;
  const linkedScopeSha256 = firstOpenRdsOnlyFreshReadinessReviewSha256;
  need(reviewBytes instanceof Uint8Array && sha(reviewBytes) === scopeSha256 && approvalBytes instanceof Uint8Array, 'BRACKET_SUPPLEMENT_REVIEW');
  const review = JSON.parse(Buffer.from(reviewBytes));
  const approval = JSON.parse(Buffer.from(approvalBytes));
  const recorded = instant(review.recordedAtLocalPowerShell);
  const approvedAt = instant(approval.observedAtLocal);
  need(review.schema === 'techlong/t42-rds-only-fresh-login-bracket-supplement/v1' && review.linkedScopeSha256 === linkedScopeSha256 &&
    approval.schema === 'techlong/t42-rds-only-fresh-login-bracket-supplement-approval/v1' && approval.scopeSha256 === scopeSha256 &&
    approval.linkedScopeSha256 === linkedScopeSha256 && approval.confirmedInUserChat === true && Number.isSafeInteger(now) &&
    recorded <= approvedAt && approvedAt <= now, 'BRACKET_SUPPLEMENT_APPROVAL');
  const startedAt = instant(loginBracket?.startedAt);
  const finishedAt = instant(loginBracket?.finishedAt);
  need(loginBracket?.startedAt === review.operatorReported.startedAtLocal && loginBracket?.finishedAt === review.operatorReported.finishedAtLocal &&
    startedAt <= finishedAt && finishedAt <= recorded && review.profile === profile && review.region === region &&
    review.read?.service === 'cloudtrail' && review.read.action === 'lookup-events' && review.read.max === 1 &&
    isDeepStrictEqual(review.read.parameters, { LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: 'CreateOAuth2Token' }],
      StartTime: stamp(Math.floor(startedAt / 1000) * 1000), EndTime: stamp(Math.floor(finishedAt / 1000) * 1000), MaxResults: 50 }),
  'BRACKET_SUPPLEMENT_SCOPE');
  return Object.freeze({ scopeSha256, approvalSha256: sha(approvalBytes), parameters: review.read.parameters });
}

/** Rehydrate historical facts before opening, or perform exactly the approved three fallback reads. */
export async function prepareFirstOpenRdsOnlyNextAuth({ reviewBytes, approvalBytes, history, loginBracket, loginBracketReviewBytes, loginBracketApprovalBytes,
  callTransport, attempt, readSession, now = Date.now } = {}) {
  need(typeof readSession === 'function' && typeof now === 'function', 'DEPENDENCIES');
  const began = now();
  const { review, auth, isSameName, isFresh, latestStart, scopeSha256, approvalSha256 } = approved(reviewBytes, approvalBytes, began);
  const stopDuration = review.timing.elapsedMinutes.independentStopBy * minute;
  need(!isFresh || history === undefined && loginBracket != null, 'FRESH_LOGIN_REQUIRED');
  const hasSupplement = loginBracketReviewBytes !== undefined || loginBracketApprovalBytes !== undefined;
  need(!hasSupplement || isFresh, 'BRACKET_SUPPLEMENT_SCOPE');
  const supplement = hasSupplement ? verifyFirstOpenRdsOnlyFreshLoginBracketSupplement({ reviewBytes: loginBracketReviewBytes,
    approvalBytes: loginBracketApprovalBytes, loginBracket, now: began }) : null;
  const cache = localSession(readSession);
  let value;
  if (history !== undefined && loginBracket === undefined) {
    value = historicalProof(history, began, review, isSameName);
    need(value.generation === cache.generation && value.expiresAt === cache.expiresAt, 'HISTORICAL_GENERATION');
  } else {
    need(typeof callTransport === 'function' && typeof attempt === 'function', 'FALLBACK_DEPENDENCIES');
    const start = instant(loginBracket?.startedAt);
    const end = instant(loginBracket?.finishedAt);
    const initialHeadroom = headroom + (isFresh ? 1 : minute);
    need(start <= end && (supplement || end - start <= 120_000) && end <= began && cache.expiresAt > began + initialHeadroom,
      'LOGIN_BRACKET');
    const deadlineMs = Math.min(began + minute, cache.expiresAt - headroom - 1, latestStart);
    const checkCache = () => need(isDeepStrictEqual(cache, localSession(readSession)) && now() < deadlineMs, 'FALLBACK_CACHE');
    const [sts, lookup, session] = isFresh ? auth.proof : auth.fallback;
    async function send(row, ordinal, parameters = row.parameters) {
      checkCache();
      const item = { scopeSha256, key: ['outer-identity', 'outer-login-event', 'outer-session'][ordinal - 1], ordinal,
        phase: 'authentication-fallback', attemptedAtUtc: stamp(now()) };
      need(attempt(item) === true, 'ATTEMPT_SLOT');
      try { return await callTransport({ service: row.service, action: row.action, parameters, deadlineMs }); }
      finally { checkCache(); }
    }
    assertFirstOpenSharedTrialProfileIdentity(await send(sts, 1));
    const endSecond = isFresh ? Math.floor(end / 1000) : Math.ceil(end / 1000);
    const query = supplement?.parameters ?? { ...lookup.parameters, StartTime: stamp(Math.floor(start / 1000) * 1000), EndTime: stamp(endSecond * 1000) };
    const auditPage = await send(lookup, 2, query);
    const event = projectFirstOpenSharedTrialLoginEvent(auditPage, query, cache.generation);
    need(!isFresh || freshAuthorizationEvent(auditPage, event), 'FRESH_LOGIN_EVENT');
    const response = await send(session, 3, { principalArn, sessionArn: event.sessionArn });
    const observed = now();
    need(diagnoseFirstOpenSharedTrialCliSession(response, { ...event, observedAtMs: observed, requiredThroughMs: observed + stopDuration }).length === 0,
      'OUTER_SESSION');
    value = { ...cache, observed, outerExpiry: response.expiresAt * 1000, sessionArnSha256: sha(event.sessionArn), eventTimeUtc: event.eventTimeUtc };
  }
  const preparedAt = now();
  need(value.observed <= preparedAt && preparedAt - value.observed < 5 * 60 * minute && value.outerExpiry > preparedAt + stopDuration &&
    value.expiresAt <= value.outerExpiry, 'OUTER_COVERAGE');
  const evidence = { schema: proofSchema, scopeSha256, approvalSha256, ...identity, preparedAtUtc: stamp(preparedAt),
    identityObservedAt: stamp(value.observed), outerExpiresAt: stamp(value.outerExpiry), generation: value.generation,
    expiresAt: value.expiresAt, sessionArnSha256: value.sessionArnSha256, usedFallbackReads: value.historicalProofSha256 ? 0 : 3,
    ...(isFresh && { freshLoginEventUtc: value.eventTimeUtc }),
    ...(supplement && { loginBracketSupplementSha256: supplement.scopeSha256, loginBracketSupplementApprovalSha256: supplement.approvalSha256 }),
    ...(value.historicalProofSha256 && { historicalProofSha256: value.historicalProofSha256, historicalRenewalsObserved: value.historicalRenewalsObserved }) };
  return Object.freeze({ ...evidence, readbackSha256: hash(evidence) });
}

/** Permit DNS/network resource calls only under a current generation of this one proved outer session. */
export function createFirstOpenRdsOnlyNextAuth({ scope, proof, callTransport, attempt, readSession, previousRenewals = [], now = Date.now } = {}) {
  const scopeSha256 = scope?.scopeSha256;
  need([callTransport, attempt, readSession, now].every(fn => typeof fn === 'function') && authoritySchemas.has(scopeSha256), 'DEPENDENCIES');
  const evidence = signedEvidence(proof);
  sameIdentity(evidence);
  const opened = scope.window.openedAt;
  const stop = scope.window.independentStopBy;
  const outerExpiry = instant(evidence.outerExpiresAt);
  const proofAt = instant(evidence.preparedAtUtc);
  const freshAuthority = scopeSha256 === firstOpenRdsOnlyFreshReadinessReviewSha256;
  need(evidence.schema === proofSchema && evidence.scopeSha256 === scopeSha256 && evidence.approvalSha256 === scope.approvalSha256 &&
    digest(evidence.generation) && digest(evidence.sessionArnSha256) && [0, 3].includes(evidence.usedFallbackReads) &&
    (!freshAuthority || evidence.usedFallbackReads === 3 && evidence.historicalProofSha256 === undefined &&
      evidence.historicalRenewalsObserved === undefined && instant(evidence.freshLoginEventUtc) <= instant(evidence.identityObservedAt)) &&
    Number.isSafeInteger(evidence.expiresAt) && evidence.expiresAt <= outerExpiry && outerExpiry > stop &&
    stop === opened + 120 * minute && proofAt <= opened && instant(evidence.identityObservedAt) <= proofAt &&
    instant(evidence.identityObservedAt) >= opened - 5 * 60 * minute, 'AUTH_BINDING');
  let trusted = verifyRenewalHistory({ entries: previousRenewals, scope: scopeSha256, proofDigest: proof.readbackSha256,
    seed: { generation: evidence.generation, expiresAt: evidence.expiresAt, observed: proofAt }, opened,
    through: Math.min(now(), stop - 1), outerExpiry });
  let consumed = previousRenewals.length;
  let busy = false;
  let stopped = false;

  function currentGeneration() {
    const actual = localSession(readSession);
    if (actual.generation !== trusted.generation || actual.expiresAt !== trusted.expiresAt) {
      stopped = true;
      need(false, 'SESSION_GENERATION');
    }
    return actual;
  }

  function active(time) {
    need(!busy && !stopped, 'CLOSED_OR_IN_PROGRESS');
    need(Number.isSafeInteger(time) && time >= opened && time < stop && time < outerExpiry, 'WINDOW');
  }

  function assertCurrent({ deadlineMs } = {}) {
    const time = now();
    active(time);
    const through = deadlineMs ?? time;
    need(Number.isSafeInteger(through) && through >= time && through <= stop, 'CUTOFF');
    const value = currentGeneration();
    need(value.expiresAt > through + headroom, 'HEADROOM');
    return Object.freeze(value);
  }

  async function renew({ deadlineMs = stop } = {}) {
    const started = now();
    active(started);
    const finish = Math.min(deadlineMs, stop);
    need(Number.isSafeInteger(finish) && finish > started, 'CUTOFF');
    const before = currentGeneration();
    need(before.expiresAt <= started + refreshWindow, 'NATIVE_WINDOW');
    if (consumed >= 12) { stopped = true; need(false, 'RESERVE'); }
    const item = Object.freeze({ scopeSha256, key: `native-cli-renewal:${before.generation}`, ordinal: consumed + 1,
      previousGenerationSha256: before.generation, attemptedAtUtc: stamp(started) });
    busy = true;
    try {
      need(attempt(item) === true, 'ATTEMPT_SLOT');
      consumed++;
      currentGeneration();
      need(now() < finish, 'CUTOFF');
      const same = assertFirstOpenSharedTrialProfileIdentity(await callTransport({ service: 'sts', action: 'get-caller-identity',
        parameters: {}, deadlineMs: finish }));
      const after = localSession(readSession);
      const observed = now();
      need(!stopped && observed >= started && observed < finish && !trusted.generations.has(after.generation) &&
        after.expiresAt > Math.max(before.expiresAt, observed + headroom) && after.expiresAt <= outerExpiry, 'RENEWAL_UNCONFIRMED');
      const row = { ...item, state: 'NATIVE_PROFILE_RENEWAL_OBSERVED', observedAtUtc: stamp(observed), outerProofSha256: proof.readbackSha256,
        generation: after.generation, expiresAt: after.expiresAt, identity: same };
      trusted.generations.add(after.generation);
      trusted = { ...after, observed, generations: trusted.generations };
      return Object.freeze({ ...row, readbackSha256: hash(row) });
    } catch (error) {
      stopped = true;
      throw error;
    } finally { busy = false; }
  }
  const usage = () => ({ fallbackReads: evidence.usedFallbackReads, nativeRefreshReserveUsed: consumed, stsReserveUsed: consumed, stopped });
  const close = () => { stopped = true; };
  return Object.freeze({ assertCurrent, renew, usage, close });
}
