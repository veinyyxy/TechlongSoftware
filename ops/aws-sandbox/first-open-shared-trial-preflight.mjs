import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createFirstOpenSharedTrialProfileCli, firstOpenSharedTrialProfile as operator, readFirstOpenSharedTrialProfileSession } from './first-open-shared-trial-profile-cli.mjs';
import { assertFreshFirstOpenSharedTrialPreflightSession, createFirstOpenSharedTrialProfileExecution } from './first-open-shared-trial-profile-execution.mjs';
import { assertFirstOpenSharedTrialCliCoverage, assertFirstOpenSharedTrialCliCoverageArtifact,
  createFirstOpenSharedTrialCliCoverageReview } from './first-open-shared-trial-fresh-cli-coverage.mjs';
import { projectFirstOpenSharedTrialPreflightResult } from './first-open-shared-trial-preflight-results.mjs';
import { firstOpenSharedTrialMaximumMs, firstOpenSharedTrialPhaseWindow } from './first-open-shared-trial-timing.mjs';

const receipts = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/', import.meta.url);
const reviewDir = new URL('platform-only-inline-review/', receipts);
const parentSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const onsiteSha256 = '87671161a7307ccd30c4da02c7048586a32e7b9614ab32e4fe680ef85bd452d0';
const priorReadSha256 = '60c7c19d79a151a4f04e87ab8c1eca392948c04d72e7935e8bcabc250ccd0067';
const reserveSelector = 'AWSServiceRoleForRDS';
const maxPreflightUnits = 26;
const minute = 60_000;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const iso = ms => new Date(ms).toISOString();
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');

function need(condition, reason) {
  if (!condition) throw Error('T42_PREFLIGHT_' + reason);
}

function readPinned(url, digest) {
  const bytes = readFileSync(url);
  need(sha(bytes) === digest, 'BASELINE_DIGEST');
  return bytes;
}

function localOffsetMs(value) {
  const offsetMin = Number(value.slice(-5, -3)) * 60 + Number(value.slice(-2));
  return (value.at(-6) === '-' ? -offsetMin : offsetMin) * minute;
}

function localTime(value) {
  need(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?[+-]\d{2}:\d{2}$/.test(value), 'LOCAL_CLOCK');
  const time = Date.parse(value);
  need(Number.isSafeInteger(time) && iso(time + localOffsetMs(value)).slice(0, 19) === value.slice(0, 19), 'LOCAL_CLOCK');
  return time;
}

function atLocalOffset(time, reference) {
  return iso(time + localOffsetMs(reference)).slice(0, -1) + reference.slice(-6);
}

function loadBaseline() {
  const bytes = readPinned(new URL('execution.review.json', reviewDir), parentSha256);
  const parent = JSON.parse(bytes);
  const onsite = JSON.parse(readPinned(new URL('session-coverage.console-onsite-method.confirmed.json', reviewDir), onsiteSha256));
  const historical = JSON.parse(readPinned(new URL('shared-trial-direct-ecr-preread.result.json', receipts), priorReadSha256));
  const identity = historical.entries.find(row => row.key === 'identity');
  const reused = historical.entries.find(row => row.key === reserveSelector);
  const selector = parent.preflight.find(row => row.key === reserveSelector);
  const rolePath = '/aws-service-role/rds.amazonaws.com/';
  const arn = 'arn:aws:iam::' + operator.accountId + ':role' + rolePath + reserveSelector;
  need(parent.counts.preflightReads === maxPreflightUnits && parent.preflight.length === maxPreflightUnits &&
    new Set(parent.preflight.map(row => row.key)).size === maxPreflightUnits && parent.preflight[0].key === 'identity' &&
    parent.preflight.every(row => row.limit === 1) && onsite.state === 'USER_CONFIRMED_CONSOLE_COVERAGE_METHOD_ONLY', 'BASELINE_SCOPE');
  need(historical.state === 'PREREAD_COMPLETE' && identity?.state === 'OBSERVED' && identity.projection?.match === true &&
    identity.projection.Account === operator.accountId && identity.projection.Arn === operator.principalArn &&
    identity.projection.UserId === operator.principalUserId && reused?.state === 'OBSERVED' &&
    reused.service === selector.service && reused.action === selector.action && isDeepStrictEqual(reused.input, selector.parameters) &&
    reused.projection?.present === true && reused.projection.arn === arn, 'REUSED_FACT_SCOPE');
  return { bytes, parent, onsite, identity, reused, arn, rolePath };
}

function makeReview({ opensAtLocal, recordedAtLocal, cliCoverage, cliCoverageReview, cliProviderExpiryUtc }, baseline) {
  const opensAt = localTime(opensAtLocal);
  const recordedAt = localTime(recordedAtLocal);
  need(recordedAt < opensAt && opensAtLocal.slice(-6) === recordedAtLocal.slice(-6), 'PREPARE_WINDOW');
  need(cliCoverage === undefined || cliCoverageReview === undefined, 'COVERAGE_REVIEW_SCOPE');
  const scopedCoverage = cliCoverageReview ?? cliCoverage;
  const window = firstOpenSharedTrialPhaseWindow(opensAt, scopedCoverage === undefined ? undefined : Date.parse(scopedCoverage?.closesAtUtc));
  need(window && window.closesAt < Date.parse(baseline.parent.evidence.scanEvidenceThroughUtc), 'WINDOW_COVERAGE');
  const { freezeAt, submitBy, closesAt } = window;
  const common = { schema: 'techlong/t42-platform-preflight-review/v1', parentReviewSha256: parentSha256, onsiteMethodSha256: onsiteSha256,
    recordedAtLocal, opensAtLocal, windowUtc: { opensAt: iso(opensAt), freezeAt: iso(freezeAt), submitBy: iso(submitBy), closesAt: iso(closesAt) } };
  const operatorScope = { profile: operator.profile, accountId: operator.accountId, region: operator.region, principalArn: operator.principalArn };
  if (cliCoverageReview !== undefined) {
    need(cliCoverageReview && typeof cliCoverageReview === 'object', 'COVERAGE_REVIEW_SCOPE');
    const pendingBytes = createFirstOpenSharedTrialCliCoverageReview(cliCoverageReview);
    const expiry = Date.parse(cliProviderExpiryUtc);
    need(pendingBytes.equals(encode(cliCoverageReview)) && cliCoverageReview.opensAtLocal === opensAtLocal &&
      localTime(cliCoverageReview.recordedAtLocal) <= recordedAt && Number.isSafeInteger(expiry) &&
      expiry > closesAt && iso(expiry) === cliProviderExpiryUtc, 'COVERAGE_REVIEW_SCOPE');
    return { ...common, cliProviderExpiryUtc, operator: operatorScope, selectors: baseline.parent.preflight,
      cliCoverageReview, cliCoverageReviewSha256: sha(pendingBytes), reusedFact: null, maxPreflightUnits,
      maxProviderAttempts: maxPreflightUnits, nativeAuthReserve: 0, installationAuthorized: false };
  }
  if (cliCoverage !== undefined) {
    const verified = assertFirstOpenSharedTrialCliCoverage(cliCoverage, { opensAt, closesAt, recordedAt });
    return { ...common, cliProviderExpiryUtc: verified.outerExpiryUtc, operator: operatorScope, selectors: baseline.parent.preflight,
      cliCoverage: verified, cliCoverageSha256: sha(encode(verified)), reusedFact: null, maxPreflightUnits,
      maxProviderAttempts: maxPreflightUnits, nativeAuthReserve: 0, installationAuthorized: false };
  }
  need(closesAt < Date.parse(baseline.onsite.clock.currentCliProviderExpiryUtc), 'WINDOW_COVERAGE');
  const sourceTime = Date.parse(baseline.reused.receivedAtUtc);
  const freshThrough = sourceTime + baseline.parent.evidence.maxFactAgeHours * 60 * minute;
  need(Number.isSafeInteger(sourceTime) && sourceTime <= recordedAt && opensAt <= freshThrough, 'REUSED_FACT_EXPIRED');
  return {
    ...common,
    cliProviderExpiryUtc: baseline.onsite.clock.currentCliProviderExpiryUtc,
    operator: operatorScope,
    selectors: baseline.parent.preflight,
    reusedFact: { key: reserveSelector, priorReadSha256, observedAtUtc: baseline.reused.receivedAtUtc, freshThroughUtc: iso(freshThrough) },
    maxPreflightUnits, maxProviderAttempts: 25, nativeAuthReserve: 1, installationAuthorized: false,
  };
}

/** Prepare the exact read-only scope without touching the native Profile or a one-shot slot. */
export function createFirstOpenSharedTrialPreflightReview(times) {
  return encode(makeReview(times, loadBaseline()));
}

/** A prebound review is usable only after the approved A-group receipt exists. */
export function resolveFirstOpenSharedTrialPreflightCliCoverage(review, { evidenceDirectory, admittedAt, cliCoverageApprovalSha256 } = {}) {
  if (review.cliCoverageReview === undefined) return review.cliCoverage;
  const { opensAt, closesAt } = review.windowUtc;
  need(typeof cliCoverageApprovalSha256 === 'string' && /^[a-f0-9]{64}$/.test(cliCoverageApprovalSha256) &&
    Number.isSafeInteger(admittedAt), 'COVERAGE_APPROVAL_REQUIRED');
  let receipt;
  try {
    const slot = path.join(evidenceDirectory, 'cli-coverage-' + opensAt.replace(/[^\dTZ]/g, ''));
    receipt = JSON.parse(readFileSync(slot + '.result.json'));
  } catch { throw Error('T42_TRIAL_CLI_COVERAGE_ARTIFACT_UNAVAILABLE'); }
  const verified = assertFirstOpenSharedTrialCliCoverage(receipt, { opensAt: Date.parse(opensAt), closesAt: Date.parse(closesAt), recordedAt: admittedAt });
  need(verified.reviewSha256 === review.cliCoverageReviewSha256 && verified.approvalSha256 === cliCoverageApprovalSha256 &&
    verified.generationSha256 === review.cliCoverageReview.generationSha256 && verified.outerExpiryUtc === review.cliProviderExpiryUtc,
  'COVERAGE_REVIEW_SCOPE');
  assertFirstOpenSharedTrialCliCoverageArtifact(verified, evidenceDirectory);
  return verified;
}

/** Choose exact timestamps from readiness and evidence. Approval and live readback remain separate. */
export function createFirstOpenSharedTrialOnDemandCoverageReview({ recordedAtLocal, preparationMs, operatorAvailableThroughLocal,
  cliExpiryUtc, loginStartedAtLocal, loginObservedAtLocal, generationSha256,
  readSession = readFirstOpenSharedTrialProfileSession } = {}) {
  const readyAt = localTime(recordedAtLocal);
  const operatorUntil = localTime(operatorAvailableThroughLocal);
  const cliUntil = Date.parse(cliExpiryUtc);
  need(Number.isSafeInteger(preparationMs) && preparationMs > 0 && Number.isSafeInteger(cliUntil) &&
    iso(cliUntil) === cliExpiryUtc && recordedAtLocal.slice(-6) === operatorAvailableThroughLocal.slice(-6), 'ON_DEMAND_INPUT');
  // Change set identifiers use whole minutes. This opening is derived locally once, then bound by the existing review.
  const opensAt = Math.ceil((readyAt + preparationMs) / minute) * minute;
  const scanUntil = Date.parse(loadBaseline().parent.evidence.scanEvidenceThroughUtc);
  const closesAt = Math.min(opensAt + firstOpenSharedTrialMaximumMs, cliUntil - 1, operatorUntil, scanUntil - 1);
  need(firstOpenSharedTrialPhaseWindow(opensAt, closesAt), 'ON_DEMAND_WITHDRAWAL_COVERAGE');
  assertFreshFirstOpenSharedTrialPreflightSession(readSession(), opensAt, generationSha256);
  return createFirstOpenSharedTrialCliCoverageReview({ opensAtLocal: atLocalOffset(opensAt, recordedAtLocal), closesAtUtc: iso(closesAt),
    recordedAtLocal, loginStartedAtLocal, loginObservedAtLocal, generationSha256 });
}

function admit(reviewBytes, approvalBytes, consoleEvidenceBytes, baseline, now) {
  need([reviewBytes, approvalBytes, consoleEvidenceBytes].every(bytes => bytes instanceof Uint8Array), 'INPUT_BYTES');
  const [review, approval, console] = [reviewBytes, approvalBytes, consoleEvidenceBytes].map(bytes => JSON.parse(Buffer.from(bytes)));
  const scopeSha256 = sha(reviewBytes);
  need(Buffer.from(reviewBytes).equals(encode(makeReview(review, baseline))), 'REVIEW_SCOPE');
  const window = Object.fromEntries(Object.entries(review.windowUtc).map(([key, date]) => [key, Date.parse(date)]));
  const admittedAt = now();
  const recordedAt = localTime(review.recordedAtLocal);
  need(approval?.schema === 'techlong/t42-platform-preflight-approval/v1' && approval.state === 'USER_APPROVED_PLATFORM_PREFLIGHT' &&
    approval.reviewSha256 === scopeSha256 && approval.installationAuthorized === false, 'APPROVAL_REQUIRED');
  const approvedAt = localTime(approval.approvedAtLocal);
  need(Number.isSafeInteger(admittedAt) && recordedAt <= approvedAt && approvedAt <= admittedAt && admittedAt < window.opensAt, 'WINDOW_CLOSED');
  need(console?.schema === 'techlong/t42-platform-preflight-console/v1' && console.reviewSha256 === scopeSha256 &&
    console.accountId === operator.accountId && console.region === operator.region && console.iamUser === 'techlong-sandbox-dev' &&
    console.authenticationHost === 'ca-central-1.signin.aws.amazon.com' && console.operatorAvailableThroughCutoff === true, 'CONSOLE_EVIDENCE');
  const loginStarted = localTime(console.loginStartedAtLocal);
  const observedAt = localTime(console.observedAtLocal);
  need(recordedAt <= loginStarted && loginStarted <= observedAt && observedAt <= admittedAt &&
    [approval.approvedAtLocal, console.loginStartedAtLocal, console.observedAtLocal].every(value => value.slice(-6) === review.opensAtLocal.slice(-6)), 'CONSOLE_CLOCK');
  return { review, approval, scopeSha256, window, admittedAt, approvedAt };
}

function safeFailure(error) {
  return typeof error?.message === 'string' && /^T42_(?:PROFILE_CLI|TRIAL_PROFILE|TRIAL_CLI_COVERAGE|PREFLIGHT)_[A-Z_]+$/.test(error.message)
    ? error.message : 'T42_PREFLIGHT_REQUEST_OUTCOME_UNKNOWN';
}

/** Consume a newly approved read-only batch. Injecting the transport permits a completely offline run. */
export function runFirstOpenSharedTrialPreflight({
  reviewBytes, approvalBytes, consoleEvidenceBytes, evidenceDirectory, deviceClockLocal, now = Date.now, call,
  readSession = readFirstOpenSharedTrialProfileSession,
  captureApprovedPlatformBaseline,
}) {
  need(path.isAbsolute(evidenceDirectory) && typeof call === 'function', 'ENTRY_CONTEXT');
  const baseline = loadBaseline();
  const { review, approval, scopeSha256, window, admittedAt, approvedAt } = admit(reviewBytes, approvalBytes, consoleEvidenceBytes, baseline, now);
  if (deviceClockLocal !== undefined) {
    const observedClock = localTime(deviceClockLocal);
    need(deviceClockLocal.slice(-6) === review.opensAtLocal.slice(-6) && observedClock <= admittedAt &&
      observedClock < window.opensAt, 'LOCAL_CLOCK_OFFSET');
  }
  const coverage = resolveFirstOpenSharedTrialPreflightCliCoverage(review, { evidenceDirectory, admittedAt,
    cliCoverageApprovalSha256: approval.cliCoverageApprovalSha256 });
  if (coverage) {
    if (review.cliCoverageReview === undefined) assertFirstOpenSharedTrialCliCoverageArtifact(coverage, evidenceDirectory);
    const snapshot = assertFreshFirstOpenSharedTrialPreflightSession(readSession(), window.opensAt, coverage.generationSha256);
    need(iso(snapshot.expiresAt) === coverage.observedShortExpiryUtc, 'COVERAGE_CREDENTIAL_CHANGED');
  }
  const slot = path.join(evidenceDirectory, 'preflight-' + iso(window.opensAt).replace(/[^\dTZ]/g, ''));
  const journal = slot + '.events.ndjson';
  const receiptPath = slot + '.result.json';
  const scope = { scopeSha256, approvalSha256: sha(approvalBytes), consoleEvidenceSha256: sha(consoleEvidenceBytes) };
  // Claim by opening time, so a changed review digest cannot replay the same window.
  try {
    writeFileSync(slot + '.attempt.json', encode({ ...scope, state: 'CLAIMED', startedAtUtc: iso(admittedAt), opensAtUtc: iso(window.opensAt) }),
      { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error?.code === 'EEXIST') throw Error('T42_PREFLIGHT_ATTEMPT_USED');
    throw error;
  }
  writeFileSync(journal, '', { flag: 'wx', mode: 0o600 });
  const log = value => appendFileSync(journal, JSON.stringify(value) + '\n', { flush: true });
  const deadlineMs = window.opensAt;
  let selected;
  let providerCalls = 0;
  let nativeRotationObserved = null;
  let observedShortExpiryUtc = null;
  let platformBaseline;
  const execution = createFirstOpenSharedTrialProfileExecution({
    window, now, readSession, approval: { state: 'USER_APPROVED_PROFILE_CONTINUATION', parentReviewSha256: parentSha256, scopeSha256 },
    freshPreflightGenerationSha256: coverage?.generationSha256,
    authorize: request => request.lane === 'preflight' && request.service === selected?.service && request.action === selected.action &&
      request.attemptKey === selected.key && request.deadlineMs === deadlineMs && isDeepStrictEqual(request.parameters, selected.parameters),
    claimAttempt: () => false,
    call: request => {
      need(providerCalls < review.maxProviderAttempts && now() < deadlineMs, 'REQUEST_CAP_OR_DEADLINE');
      log({ key: selected.key, state: 'ATTEMPTED', atUtc: iso(now()) });
      providerCalls++;
      return call(request);
    },
  });
  const prior = Object.create(null);
  const rows = [];
  const project = (request, result, observedAt = now(), dependencies = prior, notBefore = approvedAt) =>
    projectFirstOpenSharedTrialPreflightResult({ request, result, prior: dependencies, expected: {
      reviewBytes: baseline.bytes, requireRawOriginal: true, originalSha256: baseline.parent.stackBaseline.originalSha256,
      observedAt, ...(notBefore === null ? {} : { notBefore }), closesAt: window.closesAt,
    } });
  let stop = null;
  for (const request of review.selectors) {
    selected = request;
    const source = !coverage && request.key === reserveSelector ? 'pinned-prior-read' : 'profile';
    let checked;
    try {
      need(now() < deadlineMs, 'WINDOW_CLOSED');
      if (request.key === 'identity') {
        const checkpoint = execution.checkpoint({ lane: 'preflight', deadlineMs });
        nativeRotationObserved = checkpoint.renewed;
        observedShortExpiryUtc = iso(checkpoint.tokenExpiresAt);
        checked = project(request, checkpoint.identity);
      } else if (source === 'pinned-prior-read') {
        const previousIdentity = project(review.selectors[0], baseline.identity.projection,
          Date.parse(baseline.identity.receivedAtUtc), {}, null);
        const historicAt = Date.parse(baseline.reused.receivedAtUtc);
        need(prior.identity?.passed && now() <= Date.parse(review.reusedFact.freshThroughUtc), 'REUSED_FACT_EXPIRED');
        checked = project(request, { Role: { RoleName: reserveSelector, Arn: baseline.arn, Path: baseline.rolePath } },
          historicAt, { identity: previousIdentity }, null);
      } else {
        let raw;
        try {
          raw = execution.dispatch({ ...request, lane: 'preflight', phase: 'preflight', attemptKey: request.key, deadlineMs });
        } catch (error) {
          if (error?.message !== 'T42_PROFILE_CLI_PROVIDER_ERROR') throw error;
          raw = { awsErrorCode: error.awsErrorCode };
        }
        checked = project(request, raw);
        if (request.key === 'platformStack' && checked.passed && typeof captureApprovedPlatformBaseline === 'function') platformBaseline = raw;
      }
      need(now() < deadlineMs, 'WINDOW_CLOSED');
    } catch (error) {
      checked = { passed: false, reason: safeFailure(error), evidence: {} };
    }
    const row = { ...checked, key: request.key, source };
    log(row);
    prior[request.key] = row;
    rows.push(row);
    if (!row.passed) {
      stop = { key: row.key, reason: row.reason };
      break;
    }
  }
  if (!stop && now() >= deadlineMs) stop = { key: null, reason: 'T42_PREFLIGHT_WINDOW_CLOSED' };
  const passed = !stop && rows.length === maxPreflightUnits;
  const result = { ...scope, state: passed ? 'PREFLIGHT_PASSED' : 'PREFLIGHT_STOPPED', rows, stop,
    startedAtUtc: iso(admittedAt), finishedAtUtc: iso(now()), windowUtc: review.windowUtc,
    ...(deviceClockLocal === undefined ? {} : { deviceClockLocal }),
    cliSessionEvidence: { reviewedOuterExpiryUtc: review.cliProviderExpiryUtc, observedShortExpiryUtc,
      ...(coverage && { coverageSha256: sha(encode(coverage)),
        observedCacheGenerationSha256: observedShortExpiryUtc === null ? null : coverage.generationSha256 }) },
    usage: { providerCalls, nativeAuthReserved: review.nativeAuthReserve ? execution.usage().checkpoints.preflight : 0, nativeRotationObserved,
      chargedPreflightUnits: execution.usage().reads.preflight, reused: rows.filter(row => row.source === 'pinned-prior-read' && row.passed).length },
    installationAuthorized: false };
  writeFileSync(receiptPath, encode(result), { flag: 'wx', mode: 0o600, flush: true });
  if (passed && platformBaseline) captureApprovedPlatformBaseline(platformBaseline);
  return result;
}

export function readFirstOpenSharedTrialDeviceClock() {
  const powershell = path.join(process.env.SystemRoot ?? '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-Command', 'Get-Date -Format o'],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  need(result.status === 0, 'LOCAL_CLOCK');
  return result.stdout.trim();
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    if (mode === '--prepare-on-demand-coverage' && args.length === 1) {
      const ready = JSON.parse(readFileSync(args[0]));
      process.stdout.write(createFirstOpenSharedTrialOnDemandCoverageReview({ ...ready, recordedAtLocal: readFirstOpenSharedTrialDeviceClock() }));
    } else if (mode === '--prepare-awaiting-coverage' && args.length === 2) {
      const cliCoverageReview = JSON.parse(readFileSync(args[0]));
      process.stdout.write(createFirstOpenSharedTrialPreflightReview({ opensAtLocal: cliCoverageReview.opensAtLocal,
        cliCoverageReview, cliProviderExpiryUtc: args[1], recordedAtLocal: readFirstOpenSharedTrialDeviceClock() }));
    } else if (mode === '--prepare-from-coverage' && args.length === 1) {
      const cliCoverage = JSON.parse(readFileSync(args[0]));
      const recordedAtLocal = readFirstOpenSharedTrialDeviceClock();
      const opensAt = Date.parse(cliCoverage?.opensAtUtc);
      need(Number.isSafeInteger(opensAt), 'PREPARE_WINDOW');
      process.stdout.write(createFirstOpenSharedTrialPreflightReview({ opensAtLocal: atLocalOffset(opensAt, recordedAtLocal), cliCoverage, recordedAtLocal }));
    } else if (mode === '--prepare' && [1, 2].includes(args.length)) {
      const [opensAtLocal, coverageFile] = args;
      const cliCoverage = coverageFile === undefined ? undefined : JSON.parse(readFileSync(coverageFile));
      process.stdout.write(createFirstOpenSharedTrialPreflightReview({ opensAtLocal, cliCoverage, recordedAtLocal: readFirstOpenSharedTrialDeviceClock() }));
    } else {
      need(mode === '--execute' && args.length === 3, 'USAGE');
      const [reviewBytes, approvalBytes, consoleEvidenceBytes] = args.map(file => readFileSync(file));
      const deviceClockLocal = readFirstOpenSharedTrialDeviceClock();
      const evidenceDirectory = fileURLToPath(reviewDir);
      const review = JSON.parse(reviewBytes);
      const call = createFirstOpenSharedTrialProfileCli({ configPath: fileURLToPath(new URL('profile-continuation.aws-config', reviewDir)),
        requestDirectory: evidenceDirectory, preserveOriginalTemplate: true,
        requireFreshBuild: review.cliCoverage !== undefined || review.cliCoverageReview !== undefined });
      const receipt = runFirstOpenSharedTrialPreflight({ reviewBytes, approvalBytes, consoleEvidenceBytes, evidenceDirectory, deviceClockLocal, call });
      process.stdout.write(encode(receipt));
      if (receipt.state !== 'PREFLIGHT_PASSED') process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(safeFailure(error) + '\n');
    process.exitCode = 1;
  }
}
