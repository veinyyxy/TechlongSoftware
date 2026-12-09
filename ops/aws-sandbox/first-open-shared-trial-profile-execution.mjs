import { createHash } from 'node:crypto';
import {
  assertFirstOpenSharedTrialProfileIdentity,
  createFirstOpenSharedTrialProfileCli,
  readFirstOpenSharedTrialProfileSession,
} from './first-open-shared-trial-profile-cli.mjs';
import { matchesFirstOpenSharedTrialPhaseWindow } from './first-open-shared-trial-timing.mjs';

const approvedParent = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const minuteMs = 60_000;
export const firstOpenSharedTrialFreshPreflightHeadroomMs = 6 * minuteMs;
export const firstOpenSharedTrialNativeRefreshWindowMs = 5 * minuteMs;
const safeCredentialLifetime = firstOpenSharedTrialFreshPreflightHeadroomMs;
const readCaps = Object.freeze({ preflight: 26, window: 129, ownership: 7, residue: 3 });
const checkpointCaps = Object.freeze({ preflight: 1, window: 16 });
const writes = new Set([
  'cloudformation:create-change-set', 'cloudformation:execute-change-set',
  'ec2:create-security-group', 'ec2:revoke-security-group-egress',
  'ec2:authorize-security-group-egress', 'ec2:authorize-security-group-ingress',
  'ec2:revoke-security-group-ingress', 'ec2:delete-security-group',
]);

function need(condition, key) {
  if (!condition) throw Error('T42_TRIAL_PROFILE_' + key);
}

/** The pinned LoginCredentialFetcher reuses its cache above five minutes. Keep an extra minute through cutoff. */
export function assertFreshFirstOpenSharedTrialPreflightSession(status, deadlineMs, generation) {
  need(Number.isSafeInteger(deadlineMs) && digest(generation) && status?.generation === generation &&
    status.refreshPresent === true && Number.isSafeInteger(status.expiresAt) &&
    status.expiresAt > deadlineMs + firstOpenSharedTrialFreshPreflightHeadroomMs, 'FRESH_PREFLIGHT_SESSION_REQUIRED');
  return status;
}

/** Authentication wraps the existing reviewed request, readback and one-shot gates. */
export function createFirstOpenSharedTrialProfileExecution({
  call, readSession = readFirstOpenSharedTrialProfileSession, now = Date.now, window, approval, authorize, claimAttempt,
  supplementalReadLimit = 0, freshPreflightGenerationSha256, priorUsage,
} = {}) {
  const phaseWindow = Object.freeze({ ...window });
  need(matchesFirstOpenSharedTrialPhaseWindow(phaseWindow), 'WINDOW_SCOPE');
  const { opensAt, freezeAt, submitBy, closesAt } = phaseWindow;
  need(typeof call === 'function' && typeof readSession === 'function' && typeof now === 'function' &&
    typeof authorize === 'function' && typeof claimAttempt === 'function' && [0, 3].includes(supplementalReadLimit) &&
    (freshPreflightGenerationSha256 === undefined || digest(freshPreflightGenerationSha256)), 'ENTRY_SCOPE');

  const reviewedApproval = Object.freeze({ ...approval });
  const limits = supplementalReadLimit ? { ...readCaps, supplemental: supplementalReadLimit } : readCaps;
  const seed = (prior, caps) => Object.fromEntries(Object.entries(caps).map(([key, cap]) => {
    const value = prior === undefined ? 0 : prior?.[key];
    need(Number.isSafeInteger(value) && value >= 0 && value <= cap, 'PRIOR_USAGE');
    return [key, value];
  }));
  need(priorUsage === undefined || priorUsage?.writeUncertain === false, 'PRIOR_USAGE');
  const charged = seed(priorUsage?.reads, limits);
  const checkpoints = seed(priorUsage?.checkpoints, checkpointCaps);
  const writeCounts = seed(priorUsage?.writes, { platformCreate: 3, platformExecute: 3, temporarySecurityGroup: 6 });
  const attemptedActions = new Set();
  let verifiedGeneration;
  let identityRejected = false;
  let writeUncertain = false;

  function admission(lane, deadlineMs) {
    const time = now();
    need(reviewedApproval.state === 'USER_APPROVED_PROFILE_CONTINUATION' &&
      reviewedApproval.parentReviewSha256 === approvedParent && digest(reviewedApproval.scopeSha256), 'APPROVAL_REQUIRED');
    need(Object.hasOwn(limits, lane) && Number.isSafeInteger(time) && Number.isSafeInteger(deadlineMs) &&
      time < deadlineMs && deadlineMs <= (lane === 'preflight' ? opensAt : closesAt) &&
      (lane === 'preflight' ? time < opensAt : time >= opensAt), 'PHASE_CLOSED');
    return time;
  }

  function snapshot() {
    const status = readSession();
    need(digest(status?.generation) && Number.isSafeInteger(status.expiresAt) && status.refreshPresent === true,
      'SESSION_METADATA');
    return status;
  }

  function charge(lane, units) {
    need(charged[lane] + units <= limits[lane], 'READ_LIMIT');
    charged[lane] += units;
  }

  function checkpoint({ lane = 'preflight', deadlineMs = lane === 'preflight' ? opensAt : closesAt } = {}) {
    admission(lane, deadlineMs);
    need(!identityRejected && Object.hasOwn(checkpointCaps, lane) &&
      checkpoints[lane] < checkpointCaps[lane], 'IDENTITY_CHECK_LIMIT');
    const before = snapshot();
    const fresh = lane === 'preflight' && freshPreflightGenerationSha256 !== undefined;
    if (fresh) assertFreshFirstOpenSharedTrialPreflightSession(before, opensAt, freshPreflightGenerationSha256);
    charge(lane, fresh ? 1 : 2);
    checkpoints[lane]++;
    verifiedGeneration = undefined;
    let identity;
    try {
      identity = assertFirstOpenSharedTrialProfileIdentity(call({
        service: 'sts', action: 'get-caller-identity', parameters: {}, deadlineMs,
      }));
    } catch (error) {
      identityRejected = true;
      throw error;
    }
    const after = snapshot();
    admission(lane, deadlineMs);
    if (fresh) {
      need(after.generation === before.generation && after.expiresAt === before.expiresAt, 'GENERATION_CHANGED_DURING_REQUEST');
      assertFreshFirstOpenSharedTrialPreflightSession(after, opensAt, freshPreflightGenerationSha256);
    }
    need(after.expiresAt > now() + safeCredentialLifetime, 'FRESH_CREDENTIAL_REQUIRED');
    verifiedGeneration = after.generation;
    return { identity, renewed: after.generation !== before.generation, tokenExpiresAt: after.expiresAt };
  }

  function dispatch({ lane, phase, service, action, parameters, attemptKey, deadlineMs } = {}) {
    const time = admission(lane, deadlineMs);
    const operation = service + ':' + action;
    const write = writes.has(operation);
    const request = { lane, phase, service, action, parameters, attemptKey, deadlineMs };
    need(service !== 'sts' && service !== 'signin' && !identityRejected && authorize(request) === true, 'REQUEST_SCOPE');
    if (write) {
      need(lane === 'window' && !writeUncertain && typeof attemptKey === 'string' && attemptKey.length > 0 &&
        !attemptedActions.has(attemptKey), 'WRITE_ATTEMPT');
      need(phase === 'forward' || phase === 'retirement', 'WRITE_PHASE');
      const cutoff = phase === 'forward' ? freezeAt : submitBy;
      need((phase === 'forward' || time >= freezeAt) && deadlineMs <= cutoff, 'WRITE_PHASE');
    }
    const before = snapshot();
    if (lane === 'preflight' && freshPreflightGenerationSha256 !== undefined) {
      assertFreshFirstOpenSharedTrialPreflightSession(before, opensAt, freshPreflightGenerationSha256);
    }
    need(before.generation === verifiedGeneration && before.expiresAt > time + safeCredentialLifetime, 'IDENTITY_CHECK_REQUIRED');
    need(authorize(request) === true, 'REQUEST_SCOPE');
    admission(lane, deadlineMs);
    if (write) {
      const count = service === 'ec2' ? 'temporarySecurityGroup' : action === 'create-change-set' ? 'platformCreate' : 'platformExecute';
      const max = service === 'ec2' ? 6 : 3;
      need(writeCounts[count] < max, 'WRITE_LIMIT');
      need(claimAttempt(attemptKey) === true, 'WRITE_ATTEMPT');
      attemptedActions.add(attemptKey);
      writeCounts[count]++;
    } else {
      charge(lane, 1);
    }

    try {
      try {
        return call({ service, action, parameters, deadlineMs });
      } finally {
        const after = snapshot();
        need(after.generation === before.generation && after.expiresAt === before.expiresAt, 'GENERATION_CHANGED_DURING_REQUEST');
        if (lane === 'preflight' && freshPreflightGenerationSha256 !== undefined) {
          assertFreshFirstOpenSharedTrialPreflightSession(after, opensAt, freshPreflightGenerationSha256);
        }
        admission(lane, deadlineMs);
      }
    } catch (error) {
      if (write) writeUncertain = true;
      throw error;
    }
  }

  return Object.freeze({
    checkpoint, dispatch,
    usage: () => ({ reads: { ...charged }, checkpoints: { ...checkpoints }, writes: { ...writeCounts }, writeUncertain }),
  });
}

/** Native entry. No provider invocation is made until an approved checkpoint or reviewed request. */
export function openFirstOpenSharedTrialProfileExecution({ configPath, requestDirectory, userHome, reviewBytes, ...scope } = {}) {
  const { approval, claimAttempt, now = Date.now, window } = scope;
  need(reviewBytes instanceof Uint8Array &&
    createHash('sha256').update(reviewBytes).digest('hex') === approval?.scopeSha256 &&
    approval.state === 'USER_APPROVED_PROFILE_CONTINUATION' && approval.parentReviewSha256 === approvedParent, 'APPROVAL_REQUIRED');
  const reviewed = JSON.parse(Buffer.from(reviewBytes).toString('utf8'));
  need(reviewed.schema === 'techlong/t42-native-profile-continuation-review/v1' &&
    reviewed.parentReviewSha256 === approvedParent &&
    ['opensAt', 'freezeAt', 'submitBy', 'closesAt'].every(key =>
      Number.isSafeInteger(window?.[key]) && window[key] === Date.parse(reviewed.windowUtc?.[key])) &&
    now() < window.opensAt, 'LIVE_REVIEW_SCOPE');
  const entry = createFirstOpenSharedTrialProfileExecution({
    ...scope,
    call: createFirstOpenSharedTrialProfileCli({ configPath, requestDirectory, userHome, now: scope.now }),
    readSession: () => readFirstOpenSharedTrialProfileSession({ userHome }),
  });
  need(claimAttempt('profile-window:' + approval.scopeSha256) === true, 'WINDOW_ATTEMPT');
  return entry;
}
