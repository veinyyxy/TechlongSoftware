import { createHash } from 'node:crypto';
import { assertFirstOpenSharedTrialProfileIdentity, firstOpenSharedTrialProfile } from './first-open-shared-trial-profile-cli.mjs';
import { firstOpenSharedTrialFreshPreflightHeadroomMs, firstOpenSharedTrialNativeRefreshWindowMs } from './first-open-shared-trial-profile-execution.mjs';

const reviewSha256 = 'ab726aec1073b5ac564cf10321d16dfe5222544a46ad23fe128f3107c2847f2b';
const mainScopeSha256 = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const maxRenewals = 12;
const minute = 60_000;
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const stamp = value => new Date(value).toISOString();
const instant = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? Date.parse(value) : NaN;

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_RENEWAL_' + reason);
}

function checkProof(outerProof, approvedAt, admitted, hardStop) {
  const { readbackSha256, ...evidence } = outerProof ?? {};
  const { profile, accountId, region, principalArn, principalUserId } = firstOpenSharedTrialProfile;
  const observed = instant(evidence.observedAtUtc);
  const outerExpiry = instant(evidence.outerExpiryUtc);
  const shortExpiry = instant(evidence.observedShortExpiryUtc);
  need(evidence.schema === 'techlong/t42-rds-only-cli-outer-proof/v1' && evidence.state === 'EXACT_ACTIVE_CLI_SESSION' &&
    evidence.scopeSha256 === reviewSha256 && evidence.mainScopeSha256 === mainScopeSha256 &&
    evidence.account === accountId && evidence.region === region && evidence.profile === profile &&
    evidence.principalArn === principalArn && evidence.principalUserId === principalUserId &&
    digest(evidence.sessionArnSha256) && digest(evidence.generationSha256) && evidence.readAttempts === 3 &&
    evidence.refreshPresent === true && observed >= approvedAt && observed <= admitted && outerExpiry > hardStop &&
    shortExpiry > observed && shortExpiry <= outerExpiry && digest(readbackSha256) && sha(JSON.stringify(evidence)) === readbackSha256,
  'EXACT_OUTER_PROOF');
  return { shortExpiry, outerExpiry, generation: evidence.generationSha256, readbackSha256 };
}

/** The caller supplies the already approved, pinned native profile transport and durable attempt claim. */
export function createFirstOpenRdsOnlyRenewal({ reviewBytes, approval, outerProof, openedAt,
  previousRenewals = [], claimAttempt, send, readSession, now = Date.now } = {}) {
  need(reviewBytes instanceof Uint8Array && sha(reviewBytes) === reviewSha256, 'REVIEW');
  const review = JSON.parse(Buffer.from(reviewBytes).toString('utf8'));
  need([claimAttempt, send, readSession, now].every(fn => typeof fn === 'function'), 'DEPENDENCIES');
  const approvedAt = instant(approval?.observedAtLocal);
  const admitted = instant(openedAt);
  const current = now();
  need(approval?.schema === 'techlong/t42-rds-only-cli-continuity-approval/v1' && approval.scopeSha256 === reviewSha256 &&
    approval.confirmedInUserChat === true && approvedAt >= instant(review.recordedAtLocalPowerShell), 'APPROVAL');
  const hardStop = admitted + review.limits.offsetFromActualStartMinutes.independentStopBy * minute;
  need(Number.isSafeInteger(current) && admitted >= approvedAt && admitted <= current && current < hardStop &&
    admitted < instant(review.limits.absoluteStartLatestUtc), 'ADMISSION');
  const proof = checkProof(outerProof, approvedAt, admitted, hardStop);
  let trusted = { generation: proof.generation, expiresAt: proof.shortExpiry };
  let consumed = 0;
  let running = false;
  let stopped = false;
  const generations = new Set([proof.generation]);
  need(Array.isArray(previousRenewals) && previousRenewals.length <= maxRenewals, 'PRIOR_RENEWALS');
  let previousObserved = admitted;
  for (const { attempt, receipt } of previousRenewals) {
    const { readbackSha256, ...evidence } = receipt ?? {};
    const attemptedAt = instant(attempt?.attemptedAtUtc);
    const observedAt = instant(evidence.observedAtUtc);
    need(attempt?.scopeSha256 === reviewSha256 && attempt.mainScopeSha256 === mainScopeSha256 &&
      attempt.key === 'native-cli-renewal:' + trusted.generation && attempt.ordinal === consumed + 1 &&
      attempt.previousGenerationSha256 === trusted.generation && attemptedAt >= previousObserved &&
      Object.entries(attempt).every(([key, value]) => evidence[key] === value) &&
      evidence.state === 'NATIVE_PROFILE_RENEWAL_OBSERVED' && evidence.outerProofSha256 === proof.readbackSha256 &&
      observedAt >= attemptedAt && observedAt <= current && observedAt < hardStop &&
      digest(evidence.generation) && !generations.has(evidence.generation) && Number.isSafeInteger(evidence.expiresAt) &&
      evidence.expiresAt > trusted.expiresAt && evidence.expiresAt > observedAt + firstOpenSharedTrialFreshPreflightHeadroomMs &&
      digest(readbackSha256) && sha(JSON.stringify(evidence)) === readbackSha256, 'PRIOR_RENEWAL_BINDING');
    assertFirstOpenSharedTrialProfileIdentity(evidence.identity);
    trusted = { generation: evidence.generation, expiresAt: evidence.expiresAt };
    generations.add(evidence.generation);
    previousObserved = observedAt;
    consumed++;
  }

  function snapshot() {
    const value = readSession();
    need(digest(value?.generation) && Number.isSafeInteger(value.expiresAt) && value.refreshPresent === true, 'SESSION_METADATA');
    return { generation: value.generation, expiresAt: value.expiresAt, refreshPresent: true };
  }

  function assertSameGeneration(value) {
    if (value.generation !== trusted.generation || value.expiresAt !== trusted.expiresAt) {
      stopped = true;
      need(false, 'SESSION_GENERATION');
    }
  }

  function active(time) {
    need(!running && !stopped, 'CLOSED_OR_IN_PROGRESS');
    need(Number.isSafeInteger(time) && time >= admitted && time < hardStop && time < proof.outerExpiry, 'CLOSED');
  }

  function assertCurrent({ deadlineMs } = {}) {
    const time = now();
    active(time);
    const through = deadlineMs ?? time;
    need(Number.isSafeInteger(through) && through >= time && through <= hardStop, 'CUTOFF');
    const observed = snapshot();
    assertSameGeneration(observed);
    need(observed.expiresAt > through + firstOpenSharedTrialFreshPreflightHeadroomMs, 'HEADROOM');
    return Object.freeze(observed);
  }

  async function renew({ deadlineMs = hardStop } = {}) {
    const started = now();
    active(started);
    need(Number.isSafeInteger(deadlineMs) && deadlineMs > started, 'CUTOFF');
    const finish = Math.min(deadlineMs, hardStop);
    const before = snapshot();
    assertSameGeneration(before);
    need(before.expiresAt <= started + firstOpenSharedTrialNativeRefreshWindowMs, 'NOT_IN_NATIVE_REFRESH_WINDOW');
    if (consumed >= maxRenewals) {
      stopped = true;
      need(false, 'RESERVE');
    }
    const attempt = Object.freeze({ scopeSha256: reviewSha256, mainScopeSha256, key: `native-cli-renewal:${before.generation}`,
      ordinal: consumed + 1, previousGenerationSha256: before.generation, attemptedAtUtc: stamp(started) });
    running = true;
    try {
      need(claimAttempt(attempt) === true, 'ATTEMPT_ALREADY_CLAIMED');
      consumed++;
      assertSameGeneration(snapshot());
      need(now() >= started && now() < finish, 'CUTOFF');
      const identity = assertFirstOpenSharedTrialProfileIdentity(await send({ service: 'sts', action: 'get-caller-identity',
        parameters: {}, deadlineMs: finish }));
      const after = snapshot();
      const observed = now();
      need(!stopped && Number.isSafeInteger(observed) && observed >= started && observed < finish, 'CUTOFF');
      need(!generations.has(after.generation) && after.expiresAt > before.expiresAt &&
        after.expiresAt > observed + firstOpenSharedTrialFreshPreflightHeadroomMs, 'RENEWAL_UNCONFIRMED');
      const result = { ...attempt, state: 'NATIVE_PROFILE_RENEWAL_OBSERVED', observedAtUtc: stamp(observed),
        outerProofSha256: proof.readbackSha256, generation: after.generation, expiresAt: after.expiresAt,
        identity: Object.freeze(identity) };
      generations.add(after.generation);
      trusted = { generation: after.generation, expiresAt: after.expiresAt };
      return Object.freeze({ ...result, readbackSha256: sha(JSON.stringify(result)) });
    } catch (error) {
      stopped = true;
      throw error;
    } finally {
      running = false;
    }
  }

  const usage = () => ({ attempts: consumed, nativeRefreshReserveUsed: consumed, stsReserveUsed: consumed, stopped });
  const close = () => { stopped = true; };
  return Object.freeze({ assertCurrent, renew, usage, close });
}
