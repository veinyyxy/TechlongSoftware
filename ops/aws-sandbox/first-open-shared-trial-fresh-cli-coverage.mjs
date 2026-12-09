import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertFirstOpenSharedTrialProfileIdentity, createFirstOpenSharedTrialProfileCli, firstOpenSharedTrialProfile as operator,
  readFirstOpenSharedTrialProfileSession } from './first-open-shared-trial-profile-cli.mjs';
import { assertFreshFirstOpenSharedTrialPreflightSession, firstOpenSharedTrialFreshPreflightHeadroomMs } from './first-open-shared-trial-profile-execution.mjs';
import { firstOpenSharedTrialPhaseWindow } from './first-open-shared-trial-timing.mjs';

const { accountId, principalArn, principalUserId, region, profile } = operator;
const parentReviewSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const reviewSchema = 'techlong/t42-platform-fresh-cli-coverage-review/v1';
const approvalSchema = 'techlong/t42-platform-fresh-cli-coverage-approval/v1';
const receiptSchema = 'techlong/t42-platform-fresh-cli-coverage/v1';
const sessionArnPattern = new RegExp(`^arn:aws:signin:${region}:${accountId}:session/[A-Za-z0-9._-]{1,150}$`);
const hour = 3_600_000;
const iso = value => new Date(value).toISOString();
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
export const hashFirstOpenTrialCoverage = value => createHash('sha256').update(value).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const recordedOperator = Object.freeze({ accountId, principalArn, principalUserId, region, profile });
const slotPath = (directory, opensAtUtc) => path.join(directory, 'cli-coverage-' + opensAtUtc.replace(/[^\dTZ]/g, ''));

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_CLI_COVERAGE_' + code);
}

function local(value) {
  need(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?[+-]\d{2}:\d{2}$/.test(value), 'CLOCK');
  const time = Date.parse(value);
  const offset = (value.at(-6) === '-' ? -1 : 1) * (Number(value.slice(-5, -3)) * 60 + Number(value.slice(-2)));
  need(Number.isFinite(time) && iso(time + offset * 60_000).slice(0, 19) === value.slice(0, 19), 'CLOCK');
  return time;
}

export function createFirstOpenSharedTrialCliCoverageReview({ opensAtLocal, closesAtUtc, recordedAtLocal, loginStartedAtLocal, loginObservedAtLocal,
  generationSha256 } = {}) {
  const recorded = local(recordedAtLocal);
  const opensAt = local(opensAtLocal);
  const loginStarted = local(loginStartedAtLocal);
  const loginObserved = local(loginObservedAtLocal);
  need(digest(generationSha256) && [recordedAtLocal, loginStartedAtLocal, loginObservedAtLocal].every(value => value.slice(-6) === opensAtLocal.slice(-6)) &&
    loginStarted <= loginObserved && loginObserved <= recorded && recorded < opensAt && opensAt - loginObserved < 5 * hour, 'WINDOW');
  const window = firstOpenSharedTrialPhaseWindow(opensAt, closesAtUtc === undefined ? undefined : Date.parse(closesAtUtc));
  need(window && (closesAtUtc === undefined || iso(window.closesAt) === closesAtUtc), 'WINDOW');
  return encode({ schema: reviewSchema, state: 'EXACT_SCOPE_PENDING_APPROVAL', parentReviewSha256, recordedOperator,
    opensAtLocal, recordedAtLocal, loginStartedAtLocal, loginObservedAtLocal, generationSha256,
    opensAtUtc: iso(opensAt), closesAtUtc: iso(window.closesAt),
    requests: [
      { service: 'sts', action: 'get-caller-identity', parameters: {} },
      { service: 'cloudtrail', action: 'lookup-events', parameters: {
        LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: 'CreateOAuth2Token' }], MaxResults: 50,
        StartTime: iso(Math.floor(loginStarted / 1000) * 1000), EndTime: iso(Math.floor(loginObserved / 1000) * 1000),
      } },
      { service: 'signin', action: 'get-session', parameters: { principalArn, sessionArnFromUniqueMatch: true } },
    ], maxReadAttempts: 3, nativeAuthReserve: 0, installationAuthorized: false });
}

export function projectFirstOpenSharedTrialLoginEvent(response, { StartTime, EndTime }, generationSha256) {
  need(Array.isArray(response?.Events) && response.Events.length <= 50 && response.NextToken == null, 'EVENT_PAGE');
  const events = [];
  for (const record of response.Events) {
    let event;
    try { event = JSON.parse(record.CloudTrailEvent); } catch { throw Error('T42_TRIAL_CLI_COVERAGE_EVENT_JSON'); }
    const actor = event?.userIdentity;
    const detail = event?.additionalEventData;
    const time = Date.parse(event?.eventTime);
    if (event?.eventSource === 'signin.amazonaws.com' && event.eventName === 'CreateOAuth2Token' && event.awsRegion === region &&
      time >= Date.parse(StartTime) && time <= Date.parse(EndTime) && actor?.type === 'IAMUser' &&
      actor.accountId === accountId && actor.arn === principalArn && actor.principalId === principalUserId &&
      event.requestParameters?.client_id === 'arn:aws:signin:::devtools/same-device' &&
      ['authorization_code', 'refresh_token'].includes(detail?.grant_type) && [true, 'true'].includes(detail?.success) &&
      !event.errorCode && !event.errorMessage && sessionArnPattern.test(detail?.signInSessionArn ?? '')) {
      const loggedKeyId = event.responseElements?.accessToken?.accessKeyId;
      if (loggedKeyId !== undefined) need(typeof loggedKeyId === 'string' &&
        hashFirstOpenTrialCoverage(loggedKeyId) === generationSha256, 'EVENT_GENERATION');
      events.push({ sessionArn: detail.signInSessionArn, eventTimeUtc: iso(time) });
    }
  }
  need(events.length === 1, 'UNIQUE_EVENT');
  return events[0];
}

/** Return field names and fixed reasons only, with no provider values. */
export function diagnoseFirstOpenSharedTrialCliSession(response, { sessionArn, eventTimeUtc, observedAtMs, requiredThroughMs }) {
  const expectedStrings = { sessionArn, principalArn, status: 'ACTIVE', clientType: 'CLI', issuedInRegion: region };
  const issues = [];
  for (const [field, expected] of Object.entries(expectedStrings)) {
    const value = response?.[field];
    if (value == null) issues.push({ field, reason: 'MISSING' });
    else if (typeof value !== 'string') issues.push({ field, reason: 'INVALID_TYPE' });
    else if (value !== expected) issues.push({ field, reason: 'MISMATCH' });
  }

  const issuedAt = response?.issuedAt;
  const timeChecks = {
    issuedAt: value => !(value <= Date.parse(eventTimeUtc) / 1000) ? 'AFTER_LOGIN_EVENT' :
      value * 1000 <= observedAtMs ? null : 'AFTER_OBSERVATION',
    lastUsedAt: value => Number.isSafeInteger(issuedAt) && value < issuedAt ? 'BEFORE_ISSUED_AT' :
      value * 1000 <= observedAtMs ? null : 'AFTER_OBSERVATION',
    expiresAt: value => value * 1000 > requiredThroughMs ? null : 'INSUFFICIENT_COVERAGE',
  };
  for (const [field, check] of Object.entries(timeChecks)) {
    // A newly issued session can omit the optional last refresh time.
    if (field === 'lastUsedAt' && !Object.hasOwn(response ?? {}, field)) continue;
    const value = response?.[field];
    if (value == null) issues.push({ field, reason: 'MISSING' });
    else if (!Number.isSafeInteger(value)) issues.push({ field, reason: 'INVALID_TYPE' });
    else {
      const reason = check(value);
      if (reason) issues.push({ field, reason });
    }
  }
  return issues;
}

/** A time-bound, one-shot proof. The injected transport receives just the three approved read selectors. */
export function runFirstOpenSharedTrialCliCoverage({ reviewBytes, approvalBytes, evidenceDirectory, call, readSession, now = Date.now } = {}) {
  need(reviewBytes instanceof Uint8Array && approvalBytes instanceof Uint8Array && typeof call === 'function' &&
    typeof readSession === 'function' && typeof now === 'function' && typeof evidenceDirectory === 'string' && path.isAbsolute(evidenceDirectory), 'INPUT');
  const review = JSON.parse(Buffer.from(reviewBytes));
  const approval = JSON.parse(Buffer.from(approvalBytes));
  const reviewSha256 = hashFirstOpenTrialCoverage(reviewBytes);
  need(Buffer.from(reviewBytes).equals(createFirstOpenSharedTrialCliCoverageReview(review)) &&
    approval?.schema === approvalSchema && approval.state === 'USER_APPROVED_FRESH_CLI_COVERAGE' &&
    approval.reviewSha256 === reviewSha256 && approval.installationAuthorized === false, 'APPROVAL');
  const approvedAt = local(approval.approvedAtLocal);
  const opensAt = Date.parse(review.opensAtUtc);
  const closesAt = Date.parse(review.closesAtUtc);
  need(approval.approvedAtLocal.slice(-6) === review.opensAtLocal.slice(-6) && approvedAt >= local(review.recordedAtLocal) &&
    Number.isSafeInteger(now()) && approvedAt <= now() && now() < opensAt, 'WINDOW');
  const before = readSession();
  assertFreshFirstOpenSharedTrialPreflightSession(before, opensAt, review.generationSha256);
  const scope = { reviewSha256, approvalSha256: hashFirstOpenTrialCoverage(approvalBytes) };
  const slot = slotPath(evidenceDirectory, review.opensAtUtc);
  try {
    writeFileSync(slot + '.attempt.json', encode({ ...scope, startedAtUtc: iso(now()), state: 'CLAIMED' }), { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error?.code === 'EEXIST') throw Error('T42_TRIAL_CLI_COVERAGE_ATTEMPT_USED');
    throw error;
  }
  let reads = 0;
  function cachedSession() {
    const active = assertFreshFirstOpenSharedTrialPreflightSession(readSession(), opensAt, before.generation);
    need(active.expiresAt === before.expiresAt && now() < opensAt, 'SESSION_CHANGED_OR_LATE');
  }
  function read({ service, action, parameters }) {
    cachedSession();
    need(reads < 3, 'REQUEST_CAP');
    reads++;
    try { return call({ service, action, parameters, deadlineMs: opensAt }); }
    finally { cachedSession(); }
  }
  const [identity, find, metadata] = review.requests;
  assertFirstOpenSharedTrialProfileIdentity(read(identity));
  const event = projectFirstOpenSharedTrialLoginEvent(read(find), find.parameters, before.generation);
  const response = read({ service: metadata.service, action: metadata.action, parameters: { principalArn, sessionArn: event.sessionArn } });
  const issues = diagnoseFirstOpenSharedTrialCliSession(response, { ...event, observedAtMs: now(), requiredThroughMs: closesAt });
  if (issues.length) {
    writeFileSync(slot + '.session-diagnostics.json', encode({ ...scope, state: 'SESSION_METADATA_MISMATCH',
      issues, readAttempts: reads, installationAuthorized: false }), { flag: 'wx', mode: 0o600, flush: true });
    need(false, 'SESSION_EXPIRY');
  }
  const receipt = { schema: receiptSchema, state: 'EXACT_ACTIVE_CLI_SESSION', parentReviewSha256, ...scope, ...recordedOperator,
    opensAtUtc: review.opensAtUtc, closesAtUtc: review.closesAtUtc, observedAtUtc: iso(now()),
    eventTimeUtc: event.eventTimeUtc, outerExpiryUtc: iso(response.expiresAt * 1000),
    sessionArnSha256: hashFirstOpenTrialCoverage(event.sessionArn), generationSha256: before.generation,
    observedShortExpiryUtc: iso(before.expiresAt), readAttempts: reads, nativeRotationObserved: false, installationAuthorized: false };
  writeFileSync(slot + '.result.json', encode(receipt), { flag: 'wx', mode: 0o600, flush: true });
  return receipt;
}

export function runNativeFirstOpenSharedTrialCliCoverage({ configPath, evidenceDirectory, userHome, ...scope } = {}) {
  return runFirstOpenSharedTrialCliCoverage({ ...scope, evidenceDirectory,
    call: createFirstOpenSharedTrialProfileCli({ configPath, requestDirectory: evidenceDirectory, userHome,
      allowFreshSignInCoverage: true, requireFreshBuild: true }),
    readSession: () => readFirstOpenSharedTrialProfileSession({ userHome }),
  });
}

export function assertFirstOpenSharedTrialCliCoverage(receipt, { opensAt, closesAt, recordedAt }) {
  const expected = ['schema', 'state', 'parentReviewSha256', 'reviewSha256', 'approvalSha256', ...Object.keys(recordedOperator),
    'opensAtUtc', 'closesAtUtc', 'observedAtUtc', 'eventTimeUtc', 'outerExpiryUtc', 'sessionArnSha256', 'generationSha256',
    'observedShortExpiryUtc', 'readAttempts', 'nativeRotationObserved', 'installationAuthorized'];
  const canonicalUtc = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && iso(Date.parse(value)) === value;
  const keys = Object.keys(receipt ?? {});
  need(keys.length === expected.length && expected.every(key => Object.hasOwn(receipt, key)) && receipt.schema === receiptSchema &&
    receipt.state === 'EXACT_ACTIVE_CLI_SESSION' && receipt.parentReviewSha256 === parentReviewSha256 &&
    Object.entries(recordedOperator).every(([key, value]) => receipt[key] === value) &&
    [receipt.reviewSha256, receipt.approvalSha256, receipt.sessionArnSha256, receipt.generationSha256].every(digest) &&
    ['observedAtUtc', 'eventTimeUtc', 'outerExpiryUtc', 'observedShortExpiryUtc'].every(key => canonicalUtc(receipt[key])) &&
    receipt.opensAtUtc === iso(opensAt) && receipt.closesAtUtc === iso(closesAt) && Date.parse(receipt.eventTimeUtc) <= Date.parse(receipt.observedAtUtc) &&
    Date.parse(receipt.observedAtUtc) <= recordedAt && opensAt - Date.parse(receipt.eventTimeUtc) < 5 * hour &&
    Date.parse(receipt.outerExpiryUtc) > closesAt && Date.parse(receipt.observedShortExpiryUtc) > opensAt + firstOpenSharedTrialFreshPreflightHeadroomMs &&
    receipt.readAttempts === 3 && receipt.nativeRotationObserved === false && receipt.installationAuthorized === false, 'RECEIPT');
  // Project with a fixed key order so canonical preflight-review bytes don't depend on inbound JSON order.
  return Object.fromEntries(expected.map(key => [key, receipt[key]]));
}

export function assertFirstOpenSharedTrialCliCoverageArtifact(receipt, evidenceDirectory) {
  const slot = slotPath(evidenceDirectory, receipt.opensAtUtc);
  let attempt;
  let result;
  try {
    attempt = JSON.parse(readFileSync(slot + '.attempt.json'));
    result = readFileSync(slot + '.result.json');
  } catch { throw Error('T42_TRIAL_CLI_COVERAGE_ARTIFACT_UNAVAILABLE'); }
  const startedAt = Date.parse(attempt?.startedAtUtc);
  need(attempt?.state === 'CLAIMED' && attempt.reviewSha256 === receipt.reviewSha256 &&
    attempt.approvalSha256 === receipt.approvalSha256 && startedAt >= Date.parse(receipt.eventTimeUtc) &&
    startedAt <= Date.parse(receipt.observedAtUtc) && result.equals(encode(receipt)), 'ARTIFACT_MISMATCH');
}
