import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createFirstOpenSharedTrialPreflightReview, readFirstOpenSharedTrialDeviceClock,
  resolveFirstOpenSharedTrialPreflightCliCoverage, runFirstOpenSharedTrialPreflight } from './first-open-shared-trial-preflight.mjs';
import { bindFirstOpenSharedTrialTiming } from './first-open-shared-trial-timing.mjs';
import { FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256 as platformOnlySha256 } from './first-open-shared-platform-trial-review.mjs';
import { createFirstOpenSharedTrialProfileExecution, firstOpenSharedTrialFreshPreflightHeadroomMs,
  firstOpenSharedTrialNativeRefreshWindowMs } from './first-open-shared-trial-profile-execution.mjs';
import { collectFirstOpenTrialCellReadback } from './first-open-shared-trial-cell-readback.mjs';
import { createFirstOpenSharedTrialResourceReadback } from './first-open-shared-trial-resource-readback.mjs';
import { firstOpenSharedTrialSourceObservationScope, readFirstOpenSharedTrialSourceWithdrawal } from './first-open-shared-trial-source-readback.mjs';
import { createFirstOpenTrialWithdrawalReader } from './first-open-shared-trial-readback-transport.mjs';
import { bindFirstOpenSharedTrialManualRdsSource, projectFirstOpenSharedTrialManualRdsReceipt,
  FIRST_OPEN_SHARED_TRIAL_MANUAL_RDS_SCHEMA, FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL,
  FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL_SHA256 as connectionCountSqlSha256,
  FIRST_OPEN_SHARED_TRIAL_RDS_CA_SHA256 } from './first-open-shared-trial-manual-rds.mjs';
import { createFirstOpenSharedTrialSupplementalReads } from './first-open-shared-trial-supplemental-reads.mjs';
import { createFirstOpenSharedTrialSourceExecution } from './first-open-shared-trial-source-execution.mjs';
import { createFirstOpenSharedTrialNoSourceProof } from './first-open-shared-trial-no-source.mjs';
import { createFirstOpenSharedTrialProfileCli, firstOpenSharedTrialProfile as operator,
  readFirstOpenSharedTrialProfileSession } from './first-open-shared-trial-profile-cli.mjs';
import { renderFirstOpenSharedInstallCandidate, renderFirstOpenSharedTrialRetirement } from './first-open-shared-install-candidate.mjs';
import { renderFirstOpenSharedTrialExpiry } from './first-open-shared-trial-expiry.mjs';
import {
  renderFirstOpenSharedCloudShellCandidate, verifyFirstOpenSharedCloudShellNeverStarted,
  verifyFirstOpenSharedCloudShellPartialWithdrawal, verifyFirstOpenSharedCloudShellWithdrawal,
} from './first-open-shared-cloudshell-candidate.mjs';
import {
  buildFirstOpenTrialChangeSetRequests, confirmFirstOpenTrialChangeSetCreate, projectFirstOpenTrialStack,
  verifyFirstOpenTrialChangeSetAfterExecute, verifyFirstOpenTrialChangeSetBeforeExecute,
} from './first-open-shared-trial-changeset.mjs';

const parentSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const reviewDir = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const sha = value => createHash('sha256').update(value).digest('hex');
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const iso = millis => new Date(millis).toISOString();
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const templateSha = template => sha(JSON.stringify(canonical(template)));
export { FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL };

function need(condition, reason) {
  if (!condition) throw Error('T42_TRIAL_WINDOW_' + reason);
}

function parsed(bytes) {
  need(bytes instanceof Uint8Array, 'MISSING_EVIDENCE');
  return JSON.parse(Buffer.from(bytes));
}

function readParent() {
  const bytes = readFileSync(new URL('execution.review.json', reviewDir));
  need(sha(bytes) === parentSha256, 'PARENT_REVIEW');
  return parsed(bytes);
}

function pinnedTemplate(spec) {
  const bytes = readFileSync(new URL(spec.file, reviewDir));
  need(bytes.length === spec.bytes && sha(bytes) === spec.sha256, 'TEMPLATE_DIGEST');
  return bytes;
}

/** Build the pending mutation scope from the same exact preflight window. This grants no authority. */
export function createFirstOpenSharedTrialWindowReview({ preflightReviewBytes } = {}) {
  const preflight = parsed(preflightReviewBytes);
  need(Buffer.from(preflightReviewBytes).equals(createFirstOpenSharedTrialPreflightReview(preflight)), 'PREFLIGHT_SCOPE');
  const parent = readParent();
  const { opensAtLocal, recordedAtLocal, windowUtc } = preflight;
  const windowKey = opensAtLocal.slice(0, 10).replaceAll('-', '') + '-' + opensAtLocal.slice(11, 16).replace(':', '');
  const stages = parent.stackWrites.map(stage => {
    pinnedTemplate(stage.template);
    if (stage.alternativeTemplate) pinnedTemplate(stage.alternativeTemplate.template);
    const name = `t42p-${windowKey}-${stage.id}`;
    return { id: stage.id, changeSetName: name, clientToken: name + '-create', clientRequestToken: name + '-execute',
      template: stage.template, expectedResourceChanges: stage.expectedResourceChanges,
      ...(stage.alternativeTemplate ? { alternativeTemplate: stage.alternativeTemplate } : {}),
      submitBefore: stage.id === 'forward' ? windowUtc.freezeAt : windowUtc.submitBy };
  });
  return json({ schema: 'techlong/t42-platform-trial-window-review/v1', state: 'PENDING_EXACT_TRIAL_APPROVAL',
    parentReviewSha256: parentSha256, platformOnlyReviewSha256: platformOnlySha256, preflightReviewSha256: sha(preflightReviewBytes),
    recordedAtLocal, opensAtLocal, windowUtc, windowKey, stages, stackBaseline: parent.stackBaseline,
    caps: parent.counts, budgetUsd: parent.limits.budgetUsd, retentionMaxHoursAfterVerifiedExit: parent.limits.maximumTrialRetentionAfterVerifiedExitHours,
    installationAuthorized: false });
}

function checkCliCoverageApproval(preflight, readApproval, trialApproval) {
  if (preflight.cliCoverageReview !== undefined) {
    need(digest(readApproval.cliCoverageApprovalSha256) &&
      readApproval.cliCoverageApprovalSha256 === trialApproval.cliCoverageApprovalSha256, 'PREFLIGHT_CLI_COVERAGE_APPROVAL');
  }
}

function checkPreflight({ trialApproval, trialApprovalSha, preflightReviewBytes, preflightApprovalBytes, consoleEvidenceBytes,
  preflightAttemptBytes, preflightResultBytes, evidenceDirectory, window, reviewedAt, approvedAt }) {
  const proof = parsed(preflightResultBytes);
  const preflight = parsed(preflightReviewBytes);
  const readApproval = parsed(preflightApprovalBytes);
  const console = parsed(consoleEvidenceBytes);
  const attempt = parsed(preflightAttemptBytes);
  const preflightSha = sha(preflightReviewBytes);
  need(readApproval.schema === 'techlong/t42-platform-preflight-approval/v1' &&
    readApproval.state === 'USER_APPROVED_PLATFORM_PREFLIGHT' && readApproval.reviewSha256 === preflightSha &&
    readApproval.installationAuthorized === false && readApproval.parentApprovalSha256 === trialApprovalSha &&
    Date.parse(readApproval.approvedAtLocal) === approvedAt, 'PREFLIGHT_APPROVAL');
  checkCliCoverageApproval(preflight, readApproval, trialApproval);
  need(console.schema === 'techlong/t42-platform-preflight-console/v1' && console.reviewSha256 === preflightSha &&
    console.accountId === operator.accountId && console.region === operator.region && console.iamUser === 'techlong-sandbox-dev' &&
    console.authenticationHost === 'ca-central-1.signin.aws.amazon.com' && console.operatorAvailableThroughCutoff === true &&
    Date.parse(console.loginStartedAtLocal) >= reviewedAt && Date.parse(console.loginStartedAtLocal) <= Date.parse(console.observedAtLocal), 'CONSOLE_EVIDENCE');
  const begins = Date.parse(proof.startedAtUtc);
  const ends = Date.parse(proof.finishedAtUtc);
  need(proof.state === 'PREFLIGHT_PASSED' && proof.stop === null && proof.installationAuthorized === false &&
    proof.scopeSha256 === preflightSha && proof.approvalSha256 === sha(preflightApprovalBytes) &&
    proof.consoleEvidenceSha256 === sha(consoleEvidenceBytes) && isDeepStrictEqual(proof.windowUtc, preflight.windowUtc) &&
    begins >= Math.max(approvedAt, Date.parse(console.observedAtLocal)) && begins <= ends && ends < window.opensAt, 'PREFLIGHT_READBACK');
  need(attempt.state === 'CLAIMED' && attempt.scopeSha256 === preflightSha && attempt.approvalSha256 === proof.approvalSha256 &&
    attempt.consoleEvidenceSha256 === proof.consoleEvidenceSha256 && attempt.startedAtUtc === proof.startedAtUtc &&
    Date.parse(attempt.opensAtUtc) === window.opensAt, 'PREFLIGHT_ATTEMPT');
  const deferred = preflight.cliCoverageReview !== undefined;
  const freshCoverage = deferred
    ? resolveFirstOpenSharedTrialPreflightCliCoverage(preflight, { evidenceDirectory, admittedAt: begins,
      cliCoverageApprovalSha256: readApproval.cliCoverageApprovalSha256 })
    : preflight.cliCoverage;
  need(!deferred || freshCoverage, 'PREFLIGHT_CLI_COVERAGE');
  const fresh = freshCoverage !== undefined;
  const coverageSha256 = deferred ? sha(json(freshCoverage)) : preflight.cliCoverageSha256;
  const usage = proof.usage;
  const covered = proof.cliSessionEvidence;
  const validAccounting = fresh
    ? usage?.providerCalls === 26 && usage.nativeAuthReserved === 0 && usage.nativeRotationObserved === false && usage.reused === 0 &&
      covered?.coverageSha256 === coverageSha256 && covered?.observedCacheGenerationSha256 === freshCoverage.generationSha256
    : usage?.providerCalls === 25 && usage.nativeAuthReserved === 1 && usage.reused === 1;
  need(validAccounting && usage.chargedPreflightUnits === 26 && Array.isArray(proof.rows) && proof.rows.length === 26 && proof.rows.every((row, index) =>
      row.key === preflight.selectors[index].key && row.passed === true && row.reason === null &&
      row.source === (!fresh && row.key === preflight.reusedFact.key ? 'pinned-prior-read' : 'profile')) &&
    proof.rows.find(row => row.key === 'rdsName').evidence?.exists === false &&
    proof.rows.find(row => row.key === 'albName').evidence?.exists === false &&
    ['platformOriginal', 'cellOriginal'].every(key => proof.rows.find(row => row.key === key).evidence?.rawMatch === true) &&
    Date.parse(proof.cliSessionEvidence?.reviewedOuterExpiryUtc) === Date.parse(preflight.cliProviderExpiryUtc) &&
    Date.parse(preflight.cliProviderExpiryUtc) > window.closesAt, 'PREFLIGHT_INCOMPLETE');
  return { proof, freshCoverage };
}

function claim(file, payload) {
  try { writeFileSync(file, json(payload), { flag: 'wx', mode: 0o600, flush: true }); }
  catch (error) {
    if (error?.code === 'EEXIST') throw Error('T42_TRIAL_WINDOW_ATTEMPT_USED');
    throw error;
  }
}

function reviewedWindow({ reviewBytes, approvalBytes, preflightReviewBytes }) {
  const review = parsed(reviewBytes);
  const scopeSha256 = sha(reviewBytes);
  need(Buffer.from(reviewBytes).equals(createFirstOpenSharedTrialWindowReview({ preflightReviewBytes })), 'REVIEW_SCOPE');
  const timing = bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256: scopeSha256 });
  need(timing?.trialScopeSha256 === scopeSha256, 'TIMING_SCOPE');
  const window = Object.fromEntries(Object.entries(review.windowUtc).map(([key, value]) => [key, Date.parse(value)]));
  const approval = parsed(approvalBytes);
  const approvedAt = Date.parse(approval.approvedAtLocal);
  const reviewedAt = Date.parse(review.recordedAtLocal);
  need(approval.schema === 'techlong/t42-platform-trial-window-approval/v1' && approval.state === 'USER_APPROVED_PLATFORM_TRIAL_WINDOW' &&
    approval.reviewSha256 === scopeSha256 && approval.installationAuthorized === true && approval.administratorSecretAuthorized === false &&
    approval.cleanupAuthorized === false && typeof approval.approvedAtLocal === 'string' &&
    approval.approvedAtLocal.slice(-6) === review.opensAtLocal.slice(-6) && approvedAt >= reviewedAt && approvedAt < window.opensAt, 'APPROVAL_REQUIRED');
  return { review, scopeSha256, timing, window, approval, approvedAt, reviewedAt };
}

function supplementalReadbackApproval(evidence, approval, scopeSha256) {
  const bytes = evidence.supplementalReadbackApprovalBytes;
  need(bytes instanceof Uint8Array && sha(bytes) === approval.supplementalReadbackApprovalSha256, 'SUPPLEMENTAL_READBACK_APPROVAL_REQUIRED');
  const readbackApproval = parsed(bytes);
  const preparedPath = readbackApproval.executionPath === 'source-and-never-started/v1';
  const keys = ['albEni', 'cloudShell', 'rdsConnections'];
  if (preparedPath) keys.push('neverStartedRetirement', 'sourceExecution');
  need(readbackApproval.schema === 'techlong/t42-platform-trial-supplemental-readback-approval/v1' &&
    readbackApproval.state === 'USER_APPROVED_EXACT_WITHDRAWAL_READBACKS' && readbackApproval.readOnly === true &&
    readbackApproval.trialScopeSha256 === scopeSha256 &&
    isDeepStrictEqual(Object.keys(readbackApproval.sourceScopeSha256 ?? {}).sort(), keys.sort()) &&
    Object.values(readbackApproval.sourceScopeSha256).every(digest) &&
    [undefined, 'manual-rds-handoff'].includes(readbackApproval.verificationMode) &&
    (readbackApproval.executionPath === undefined || (preparedPath && readbackApproval.verificationMode === 'manual-rds-handoff')),
  'SUPPLEMENTAL_READBACK_SCOPE');
  return { scopes: readbackApproval.sourceScopeSha256, manualRdsHandoff: readbackApproval.verificationMode === 'manual-rds-handoff',
    approvalSha256: sha(bytes), preparedPath };
}

function openWindow(options) {
  const checked = reviewedWindow(options);
  const { window, approvedAt, reviewedAt } = checked;
  const { approvalBytes, now } = options;
  const verified = checkPreflight({ ...options, window, reviewedAt, approvedAt, trialApproval: checked.approval,
    trialApprovalSha: sha(approvalBytes) });
  const started = now();
  const recovery = options.recoveryReceipt !== undefined;
  need(Number.isSafeInteger(started) && (recovery
    ? started >= window.freezeAt && started < window.submitBy
    : started >= window.opensAt && started < window.freezeAt), 'OPENING_CLOSED');
  return { ...checked, ...verified, started };
}

/** One window, one trial attempt. Provider transport is injected so the same entry runs offline. */
export function openFirstOpenSharedTrialWindow({ evidenceDirectory, call, readSession, now = Date.now, requireCollectedReadbacks = false,
  sourcePorts, recoveryReceipt, ...evidence } = {}) {
  need(typeof evidenceDirectory === 'string' && path.isAbsolute(evidenceDirectory) && typeof call === 'function' &&
    typeof readSession === 'function' && typeof now === 'function', 'ENTRY_CONTEXT');
  const recovery = recoveryReceipt !== undefined;
  const { review, scopeSha256, timing, window, approval, proof, freshCoverage, started } = openWindow({
    ...evidence, evidenceDirectory, now, recoveryReceipt,
  });
  const supplemental = requireCollectedReadbacks ? supplementalReadbackApproval(evidence, approval, scopeSha256) : null;
  const supplementalScopes = supplemental?.scopes;
  const manualRdsHandoff = supplemental?.manualRdsHandoff === true;
  const preparedPath = supplemental?.preparedPath === true;
  if (freshCoverage && !recovery) {
    need(preparedPath && readSession().generation === freshCoverage.generationSha256, 'FRESH_EXECUTION_COVERAGE');
  }
  if (preparedPath) need(approval.sourceExecutionAuthorized === true && approval.neverStartedRetirementAuthorized === true &&
    approval.conditionalRetirementAuthorized !== true && (recovery || (typeof sourcePorts?.callConsole === 'function' &&
    typeof sourcePorts?.callBootstrap === 'function')), 'SOURCE_EXECUTION_TRANSPORT_OR_APPROVAL');
  const parent = readParent();
  const base = path.join(evidenceDirectory, 'trial-' + review.windowKey);
  const fixed = { trialScopeSha256: scopeSha256, trialTiming: timing };
  const originalAttempt = { state: 'CLAIMED', scopeSha256, startedAtUtc: iso(started),
    approvalSha256: sha(evidence.approvalBytes), preflightReadbackSha256: sha(evidence.preflightResultBytes) };
  if (!recovery) claim(base + '.attempt.json', originalAttempt);
  const entries = new Map(parent.stackWrites.map(stage => [stage.id, { stage, status: 'UNPLANNED', checks: 0, polls: 0 }]));
  const note = fields => appendFileSync(base + '.events.ndjson', JSON.stringify({ scopeSha256, atUtc: iso(now()), ...fields }) + '\n', { flush: true });
  let selected;
  let credentialExpiresAt = 0;
  let uncheckedMutation = false;
  let cloudShellWithdrawn;
  let feeStop;
  let trialInputs;
  let exitStartedAt;
  let sourcePlanIssued = false;
  let sourceGroupNameReadback;
  let collectionActive = false;
  let observedResources;
  let observedCell;
  let observedBeforeDisarm;
  let observedAfterDisarm;
  let observedFeeStop;
  let retainedSource;
  let sourceExecution;
  let sourceEniAbsence;
  let neverStartedLedger;
  let neverStartedInventory;
  let feeUsesNeverStarted = false;
  const manualObservations = new Map();
  let recoveryBaselineVerified = false;
  let recoveryReadbacks;
  if (recovery) {
    const { reviewSha256, approvalSha256, approvedAtUtc, historical, priorUsage } = recoveryReceipt;
    const recoveryApprovedAt = Date.parse(approvedAtUtc);
    need(preparedPath && digest(reviewSha256) && digest(approvalSha256) && approvalSha256 !== reviewSha256 &&
      recoveryApprovedAt >= window.freezeAt && recoveryApprovedAt <= started &&
      priorUsage?.writes?.platformCreate === 1 && priorUsage.writes.platformExecute === 1 &&
      priorUsage.writes.temporarySecurityGroup === 0 && priorUsage?.reads?.supplemental === 1 &&
      priorUsage.reads.ownership === 0 && priorUsage.reads.residue === 0 && priorUsage.writeUncertain === false,
    'RECOVERY_AUTHORITY');
    const historyFiles = { attempt: 'attempt', forward: 'forward.readback', forwardResources: 'forward-physical-resources',
      withdrawalStart: 'withdrawal-start', sourceGroupPrecreate: 'source-group-precreate', neverStartedLedger: 'never-started-source-ledger',
      sourceInventory: 'verified-source-lifecycle', cloudShellWithdrawal: 'cloudshell-withdrawal' };
    need(Object.entries(historyFiles).every(([key, name]) =>
      isDeepStrictEqual(historical?.[key], parsed(readFileSync(base + '.' + name + '.json')))), 'RECOVERY_HISTORY');
    need(['disarm', 'retire'].every(phase => ['create.attempt', 'execute.attempt', 'readback'].every(suffix =>
      !existsSync(base + '.' + phase + '-' + suffix + '.json') && !existsSync(base + '.' + phase + '.' + suffix + '.json'))),
    'RECOVERY_LATER_PHASE_ALREADY_ATTEMPTED');
    const { attempt, forward, forwardResources, withdrawalStart, sourceGroupPrecreate, neverStartedLedger: ledger,
      sourceInventory, cloudShellWithdrawal } = historical;
    const { bindings, ...forwardReceipt } = forward;
    const { stackId, stackStatus, templateSha256, changeSetArn: arn } = forward;
    const startedBefore = Date.parse(attempt.startedAtUtc);
    const frozen = Date.parse(withdrawalStart.exitStartedAt);
    const owned = forwardResources.ownership;
    const forwarded = Date.parse(forwardReceipt.observedAt);
    const sourceClosed = Date.parse(cloudShellWithdrawal.observedAt);
    const reviewedForward = review.stages.find(row => row.id === 'forward');
    need(isDeepStrictEqual(attempt, { ...originalAttempt, startedAtUtc: attempt.startedAtUtc }) &&
      startedBefore >= window.opensAt && startedBefore < window.freezeAt && forwarded >= startedBefore && forwarded <= started &&
      forwardReceipt.trialScopeSha256 === scopeSha256 && forwardReceipt.state === 'confirmed' &&
      stackId === parent.stackBaseline.platform && stackStatus === 'UPDATE_COMPLETE' && templateSha256 === reviewedForward.template.sha256 &&
      typeof arn === 'string' && arn.includes('/' + reviewedForward.changeSetName + '/') &&
      forwardReceipt.readbackSha256 === sha(json({ stackId, stackStatus, bindings, templateSha256, arn })) &&
      withdrawalStart.trialScopeSha256 === scopeSha256 && withdrawalStart.sourceActionsClosed === true &&
      frozen >= startedBefore && frozen <= window.freezeAt && sourceClosed >= window.freezeAt && sourceClosed <= started &&
      sourceGroupPrecreate.trialScopeSha256 === scopeSha256 && sourceGroupPrecreate.absent === true &&
      ledger.trialScopeSha256 === scopeSha256 && ledger.sourceActionsClosedAt === withdrawalStart.exitStartedAt &&
      sourceInventory.trialScopeSha256 === scopeSha256 && sourceInventory.afterReadbackSha256 === ledger.readbackSha256 &&
      sourceInventory.managedEni?.matches === 0 && cloudShellWithdrawal.trialScopeSha256 === scopeSha256 &&
      cloudShellWithdrawal.dbiResourceId === owned?.dbiResourceId &&
      ['environmentAbsent', 'eniAbsent', 'targetIngressAbsent', 'sourceGroupAbsent'].every(name => cloudShellWithdrawal[name] === true),
    'RECOVERY_CHAIN');
    const scoped = { ...structuredClone(recoveryReceipt.trialInputs), ...fixed, platformOnlyReviewSha256: platformOnlySha256 };
    const candidate = renderFirstOpenSharedInstallCandidate(scoped);
    const entry = entries.get('forward');
    need(candidate.stages.length === 1, 'RECOVERY_PLATFORM_SCOPE');
    bindStage(entry, candidate.stages[0]);
    need(entry.renderedTemplateSha256 === templateSha256, 'RECOVERY_FORWARD_TEMPLATE');
    entry.status = 'RECOVERY_BASELINE_PENDING';
    entry.receipt = structuredClone(forwardReceipt);
    trialInputs = scoped;
    exitStartedAt = withdrawalStart.exitStartedAt;
    sourceGroupNameReadback = structuredClone(sourceGroupPrecreate);
    neverStartedLedger = structuredClone(ledger);
    neverStartedInventory = structuredClone(sourceInventory);
    cloudShellWithdrawn = structuredClone(cloudShellWithdrawal);
    feeUsesNeverStarted = true;
    recoveryReadbacks = { bindings: structuredClone(bindings), forwardResources: structuredClone(forwardResources) };
    claim(base + '.withdrawal-recovery.attempt.json', { state: 'RECOVERY_CLAIMED', scopeSha256,
      reviewSha256, approvalSha256, approvedAtUtc, startedAtUtc: iso(started), priorUsage });
  }
  const profile = createFirstOpenSharedTrialProfileExecution({
    now, window, readSession, call, approval: { state: 'USER_APPROVED_PROFILE_CONTINUATION', parentReviewSha256: parentSha256, scopeSha256 },
    supplementalReadLimit: manualRdsHandoff ? 3 : 0,
    ...(recovery && { priorUsage: recoveryReceipt.priorUsage }),
    authorize: request => isDeepStrictEqual(request, selected),
    claimAttempt(key) {
      claim(base + '.' + key + '.attempt.json', { scopeSha256, key, atUtc: iso(now()) });
      return true;
    },
  });

  function phaseWindow(entry, mutation = true) {
    const time = now();
    const forward = entry.stage.id === 'forward';
    const deadline = mutation ? forward ? window.freezeAt : window.submitBy : window.closesAt;
    need(time >= (forward || !mutation ? window.opensAt : window.freezeAt) && time < deadline &&
      !(mutation && (collectionActive || (forward && exitStartedAt))), 'PHASE_CLOSED');
    return deadline;
  }

  function ensureWindowCredential(phase, deadlineMs) {
    const time = now();
    if (credentialExpiresAt > time + firstOpenSharedTrialFreshPreflightHeadroomMs) return;
    const expiresAt = readSession()?.expiresAt;
    const retryAt = expiresAt - firstOpenSharedTrialNativeRefreshWindowMs + 1;
    // In the one-minute gap the CLI would reuse a token that cannot pass the request headroom check.
    if (expiresAt <= time + firstOpenSharedTrialFreshPreflightHeadroomMs && retryAt > time) {
      need(retryAt < deadlineMs, 'PROFILE_RENEWAL_AFTER_DEADLINE');
      return { phase, status: 'WAIT_PROFILE_RENEWAL', retryNotBefore: iso(retryAt) };
    }
    const identity = profile.checkpoint({ lane: 'window', deadlineMs });
    credentialExpiresAt = identity.tokenExpiresAt;
    note({ phase: phase === 'forward' ? phase : 'retirement', kind: 'IDENTITY_VERIFIED', renewed: identity.renewed });
  }

  function dispatch({ phase, service, action, parameters, point, attemptKey, deadlineMs, lane = 'window' }) {
    need(!ensureWindowCredential(phase, deadlineMs), 'PROFILE_RENEWAL_WAIT');
    const request = { lane, phase, service, action, parameters, attemptKey, deadlineMs };
    selected = request;
    try {
      note({ phase, service, action, point });
      return profile.dispatch(request);
    }
    finally { selected = undefined; }
  }

  function platform(entry, action, parameters, key, deadlineMs) {
    return dispatch({ phase: entry.stage.id === 'forward' ? 'forward' : 'retirement', service: 'cloudformation', action,
      parameters, point: `${entry.stage.id}-${key}`, attemptKey: `${entry.stage.id}-${key}`, deadlineMs });
  }

  const forwardBindings = () => entries.get('forward').providerReadback?.bindings;
  const readWithdrawal = createFirstOpenTrialWithdrawalReader({ parent, window, now, status: phase => entries.get(phase).status,
    dispatch({ point, attempt, ...request }) {
      try {
        const result = dispatch({ ...request, phase: 'retirement', point, attemptKey: `readback-${point}-${attempt}` });
        note({ point, attempt, kind: 'INDEPENDENT_READBACK', responseSha256: sha(json(result)) });
        return result;
      } catch (error) {
        if (typeof error.awsErrorCode === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(error.awsErrorCode)) {
          note({ point, attempt, kind: 'TYPED_PROVIDER_READ_ERROR', providerCode: error.awsErrorCode });
        }
        throw error;
      }
    },
  });
  const readBound = (key, parameters) => readWithdrawal(key, parameters, { bindings: forwardBindings() });
  const resourceReadbacks = createFirstOpenSharedTrialResourceReadback({ trialScopeSha256: scopeSha256, read: readBound, now });
  const supplementalReads = manualRdsHandoff ? createFirstOpenSharedTrialSupplementalReads({ trialScopeSha256: scopeSha256, window, now,
    read({ key, ...request }) {
      const attemptKey = `supplemental-${key}`;
      claim(base + '.' + attemptKey + '.attempt.json', { scopeSha256, key, atUtc: iso(now()), requestSha256: sha(json(request)) });
      const value = dispatch({ ...request, lane: 'supplemental', phase: 'retirement', point: key, attemptKey });
      note({ kind: 'INDEPENDENT_SUPPLEMENTAL_READBACK', point: key, responseSha256: sha(json(value)) });
      return value;
    },
  }) : null;
  const noSourceProof = preparedPath ? createFirstOpenSharedTrialNoSourceProof({ trialScopeSha256: scopeSha256,
    window, now, approvalSha256: supplemental.approvalSha256, approvedSourceScopeSha256: supplementalScopes.neverStartedRetirement,
    read({ key, ...request }) {
      if (['noSourceBeforeTargetIngress', 'noSourceAfterTargetIngress'].includes(key)) {
        return readBound('targetIngress', request.parameters);
      }
      need(['noSourceBeforeClientsEni', 'noSourceAfterClientsEni'].includes(key), 'NO_SOURCE_SELECTOR');
      const attemptKey = `ownership-${key}`;
      claim(base + '.' + attemptKey + '.attempt.json', { scopeSha256, key, atUtc: iso(now()), requestSha256: sha(json(request)) });
      const value = dispatch({ ...request, lane: 'ownership', phase: 'retirement', point: key, attemptKey });
      note({ kind: 'INDEPENDENT_NO_SOURCE_READBACK', point: key, responseSha256: sha(json(value)) });
      return value;
    },
  }) : null;

  function stageWithBindings(phase) {
    const entry = entries.get(phase);
    need(entry.status === 'CONFIRMED' && entry.providerReadback?.bindings, 'STAGE_READBACK_REQUIRED');
    return { ...entry.receipt, bindings: entry.providerReadback.bindings };
  }

  function remember(name, value) {
    claim(base + '.' + name + '.json', value);
    return structuredClone(value);
  }

  async function collect(action) {
    need(!collectionActive && !uncheckedMutation && now() < window.closesAt, 'READBACK_UNAVAILABLE');
    collectionActive = true;
    try { return await action(); }
    finally { collectionActive = false; }
  }

  function bindStage(entry, rendered) {
    need(entry.status === 'UNPLANNED' || entry.status === 'PLANNED', 'STAGE_ALREADY_ATTEMPTED');
    const candidate = entry.stage;
    const regular = pinnedTemplate(candidate.template);
    const regularMatches = rendered.templateSha256 === templateSha(parsed(regular));
    let selected = candidate;
    if (!regularMatches) {
      const alternative = candidate.id === 'retire' && approval.conditionalRetirementAuthorized === true && candidate.alternativeTemplate;
      need(alternative && rendered.templateSha256 === templateSha(parsed(pinnedTemplate(alternative.template))), 'RENDERED_TEMPLATE_SCOPE');
      const policyOnly = Object.fromEntries(alternative.policyOnlyAdditionalLogicalIds.map(id => [id, 'Modify']));
      selected = { ...candidate, template: alternative.template, expectedResourceChanges: { ...candidate.expectedResourceChanges, ...policyOnly } };
    }
    need(rendered.side === 'platform' && rendered.stackId === parent.stackBaseline.platform &&
      isDeepStrictEqual(rendered.differences.resources, selected.expectedResourceChanges), 'RENDERED_DELTA_SCOPE');
    entry.renderedTemplateSha256 = rendered.templateSha256;
    entry.selectedStage = selected;
    entry.status = 'PLANNED';
  }

  function renderForward(inputs) {
    const entry = entries.get('forward');
    phaseWindow(entry);
    need(!uncheckedMutation && inputs?.handoff === undefined && inputs?.native === undefined, 'PLATFORM_ONLY_SCOPE');
    const scoped = { ...structuredClone(inputs), ...fixed, platformOnlyReviewSha256: platformOnlySha256 };
    const candidate = renderFirstOpenSharedInstallCandidate(scoped);
    need(candidate.stages.length === 1, 'PLATFORM_ONLY_SCOPE');
    bindStage(entry, candidate.stages[0]);
    trialInputs = scoped;
    return candidate;
  }

  function verifyRecoveryBaseline() {
    const entry = entries.get('forward');
    need(recovery && !recoveryBaselineVerified && entry.status === 'RECOVERY_BASELINE_PENDING' && now() < window.submitBy,
      'RECOVERY_BASELINE_PHASE');
    const deadlineMs = window.submitBy;
    const wait = ensureWindowCredential('retirement', deadlineMs);
    if (wait) return wait;
    entry.status = 'RECOVERY_BASELINE_ATTEMPTED';
    const stack = { StackName: parent.stackBaseline.platform };
    const read = (action, parameters, key) => dispatch({ phase: 'retirement', service: 'cloudformation', action,
      parameters, point: 'recovery-baseline-' + key, attemptKey: 'recovery-baseline-' + key, deadlineMs });
    const describeStacks = read('describe-stacks', stack, 'stack');
    const getTemplate = read('get-template', { ...stack, TemplateStage: 'Original' }, 'original');
    const listStackResources = read('list-stack-resources', stack, 'resources');
    const verified = projectFirstOpenTrialStack({ describeStacks, getTemplate, listStackResources, stackId: stack.StackName,
      expectedTemplateSha256: entry.stage.template.sha256, expectedTemplateBody: pinnedTemplate(entry.stage.template),
      expectedSinceUtc: entry.receipt.startedAt });
    const expectedTags = proof.rows.find(row => row.key === 'platformStack').evidence.tagsSha256;
    const originalOutputs = JSON.parse(Buffer.from(trialInputs.basis.platform)).Outputs;
    const actualExports = Object.entries(verified.outputs).flatMap(([key, output]) =>
      !Object.hasOwn(originalOutputs, key) && output.export !== undefined ? [output.export] : []);
    const expectedExports = parent.otherWindowReads.find(row => row.service === 'cloudformation' && row.action === 'ListImports').scope;
    need(verified.roleArn === null && verified.stackStatus === 'UPDATE_COMPLETE' && verified.tagsSha256 === expectedTags &&
      verified.canonicalTemplateSha256 === entry.receipt.templateSha256 &&
      Date.parse(verified.lastUpdatedAt) <= Date.parse(entry.receipt.observedAt) &&
      isDeepStrictEqual(verified.bindings, recoveryReadbacks.bindings) &&
      isDeepStrictEqual(actualExports.sort(), [...expectedExports].sort()), 'RECOVERY_FORWARD_DRIFT');
    entry.providerReadback = verified;
    entry.status = 'CONFIRMED';
    observedResources = resourceReadbacks.restoreForward({ forward: stageWithBindings('forward'), prior: recoveryReadbacks.forwardResources });
    const record = { trialScopeSha256: scopeSha256, forwardReadbackSha256: entry.receipt.readbackSha256,
      platformTemplateSha256: verified.canonicalTemplateSha256, originalRawSha256: verified.observedOriginalRawSha256,
      platformLastUpdatedAt: verified.lastUpdatedAt, bindingsSha256: sha(json(verified.bindings)), observedAt: iso(now()) };
    const saved = remember('withdrawal-recovery-baseline', { ...record, readbackSha256: sha(json(record)) });
    recoveryBaselineVerified = true;
    return saved;
  }

  function createPlatformChangeSet({ phase, baseline }) {
    const entry = entries.get(phase);
    need(!uncheckedMutation && entry?.status === 'PLANNED', 'STAGE_NOT_PLANNED');
    const deadline = phaseWindow(entry);
    let observed = baseline;
    if (phase === 'forward') {
      const start = proof.rows.find(row => row.key === 'platformStack').evidence;
      const original = proof.rows.find(row => row.key === 'platformOriginal').evidence;
      observed = projectFirstOpenTrialStack({ describeStacks: baseline, getTemplate: { TemplateBody: Buffer.from(trialInputs.basis.platform).toString('utf8'),
        StagesAvailable: ['Original'] }, stackId: parent.stackBaseline.platform, expectedTemplateSha256: parent.stackBaseline.originalSha256.platform });
      need(observed?.tagsSha256 === start?.tagsSha256 && Date.parse(observed.lastUpdatedAt) === Date.parse(start.lastUpdatedAt) &&
        observed.observedOriginalRawSha256 === original.rawSha256, 'FORWARD_BASELINE');
    } else {
      observed = entries.get(phase === 'disarm' ? 'forward' : 'disarm').providerReadback;
      need(observed, 'PRIOR_STAGE_READBACK');
    }
    const plan = buildFirstOpenTrialChangeSetRequests({ stage: entry.selectedStage, windowKey: review.windowKey,
      templateBytes: pinnedTemplate(entry.selectedStage.template), baseline: observed,
      allowPolicyArm: entry.selectedStage !== entry.stage && approval.conditionalRetirementAuthorized === true });
    const reviewedStage = review.stages.find(row => row.id === phase);
    need(plan.changeSetName === reviewedStage.changeSetName && plan.create.ClientToken === reviewedStage.clientToken, 'CHANGE_SET_NAME_SCOPE');
    const wait = ensureWindowCredential(phase, deadline);
    if (wait) return wait;
    entry.status = 'CREATE_EVIDENCE_ATTEMPTED';
    const sets = platform(entry, 'list-change-sets', { StackName: plan.stackId }, 'conflicts', deadline);
    need(!sets?.NextToken && Array.isArray(sets?.Summaries) && sets.Summaries.every(row => row.StackId === plan.stackId &&
      (['FAILED', 'DELETE_COMPLETE'].includes(row.Status) || ['EXECUTE_COMPLETE', 'OBSOLETE'].includes(row.ExecutionStatus))), 'CHANGE_SET_CONFLICT');
    entry.plan = plan;
    entry.status = 'CREATE_ATTEMPTED';
    try {
      entry.arn = confirmFirstOpenTrialChangeSetCreate({ plan, response: platform(entry, 'create-change-set', plan.create, 'create', deadline) });
      need(typeof entry.arn === 'string', 'CREATE_UNCONFIRMED');
    } catch (error) {
      uncheckedMutation = true;
      note({ phase, state: 'CREATE_UNCONFIRMED' });
      throw error;
    }
    entry.status = 'CREATED';
    return { phase, changeSetArn: entry.arn };
  }

  function executePlatformChangeSet({ phase }) {
    const entry = entries.get(phase);
    need(!uncheckedMutation && entry?.status === 'CREATED', 'CHANGE_SET_NOT_CONFIRMED');
    const deadline = phaseWindow(entry);
    const time = now();
    need(entry.checks < 6 && (entry.lastCheck === undefined || time - entry.lastCheck >= 30_000), 'CHANGE_SET_POLL_LIMIT');
    const wait = ensureWindowCredential(phase, deadline);
    if (wait) return wait;
    entry.checks++;
    entry.lastCheck = time;
    const { plan, arn } = entry;
    const request = { StackName: plan.stackId, ChangeSetName: arn };
    entry.status = 'CHANGE_SET_READBACK_ATTEMPTED';
    const description = platform(entry, 'describe-change-set', { ...request, IncludePropertyValues: true }, 'before-execute-diff', deadline);
    if (['CREATE_PENDING', 'CREATE_IN_PROGRESS'].includes(description?.Status) && description.ChangeSetId === arn &&
        description.StackId === plan.stackId && description.ChangeSetName === plan.changeSetName && !description.NextToken) {
      entry.status = 'CREATED';
      return { phase, status: 'WAIT_CHANGE_SET' };
    }
    need(description?.Status === 'CREATE_COMPLETE' && !description.NextToken, 'CHANGE_SET_NOT_READY');
    // These exact evidence reads have one slot each, even if the response is inconclusive.
    entry.status = 'EXECUTE_EVIDENCE_ATTEMPTED';
    const inline = platform(entry, 'get-template', { ...request, TemplateStage: 'Original' }, 'before-execute-template', deadline);
    const current = platform(entry, 'describe-stacks', { StackName: plan.stackId }, 'before-execute-stack', deadline);
    const execute = verifyFirstOpenTrialChangeSetBeforeExecute({ plan, changeSetArn: arn, describeChangeSet: description, getTemplate: inline, current });
    need(execute && execute.ChangeSetName === arn && execute.ClientRequestToken === review.stages.find(row => row.id === phase).clientRequestToken,
      'CHANGE_SET_READBACK');
    entry.status = 'EXECUTE_ATTEMPTED';
    entry.executedAt = now();
    try {
      platform(entry, 'execute-change-set', execute, 'execute', deadline);
    } catch (error) {
      uncheckedMutation = true;
      note({ phase, state: 'EXECUTION_UNCONFIRMED' });
      throw error;
    }
    entry.status = 'EXECUTED';
    return { phase, status: 'WAIT_INDEPENDENT_STAGE_READBACK' };
  }

  function confirmPlatformStage({ phase }) {
    const entry = entries.get(phase);
    need(!uncheckedMutation && entry?.status === 'EXECUTED', 'NO_EXECUTION_TO_CONFIRM');
    const deadline = phaseWindow(entry, false);
    const statusScope = entry.stage.readback.find(row => row.action === 'DescribeStacks' && row.minimumIntervalSeconds);
    const time = now();
    need(entry.polls < statusScope.max && time - (entry.lastPoll ?? entry.executedAt) >= statusScope.minimumIntervalSeconds * 1000, 'STACK_POLL_LIMIT');
    const wait = ensureWindowCredential(phase, deadline);
    if (wait) return wait;
    entry.polls++;
    entry.lastPoll = time;
    const { plan, arn } = entry;
    const stack = { StackName: plan.stackId };
    entry.status = 'STATUS_READBACK_ATTEMPTED';
    const readiness = platform(entry, 'describe-stacks', stack, 'after-execute-status', deadline);
    need(!readiness?.NextToken && readiness?.Stacks?.length === 1 && readiness.Stacks[0].StackId === plan.stackId, 'STACK_STATUS_READBACK');
    const state = readiness.Stacks[0].StackStatus;
    if (['UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS'].includes(state)) {
      entry.status = 'EXECUTED';
      return { phase, status: 'WAIT_STACK_UPDATE' };
    }
    entry.status = 'INDEPENDENT_READBACK_ATTEMPTED';
    need(state === 'UPDATE_COMPLETE', 'STACK_UPDATE_UNCONFIRMED');
    const described = platform(entry, 'describe-change-set', { ...stack, ChangeSetName: arn, IncludePropertyValues: true }, 'after-execute-changeset', deadline);
    const describedStack = platform(entry, 'describe-stacks', stack, 'after-execute-stack', deadline);
    const original = platform(entry, 'get-template', { ...stack, TemplateStage: 'Original' }, 'after-execute-original', deadline);
    const resources = platform(entry, 'list-stack-resources', stack, 'after-execute-resources', deadline);
    const verified = verifyFirstOpenTrialChangeSetAfterExecute({ plan, changeSetArn: arn, describeChangeSet: described,
      describeStacks: describedStack, getTemplate: original, listStackResources: resources, expectedSinceUtc: iso(entry.executedAt) });
    need(verified?.stackId === plan.stackId, 'STAGE_UNCONFIRMED');
    entry.providerReadback = verified;
    const { stackId, stackStatus, bindings } = verified;
    entry.receipt = { state: 'confirmed', stackId, stackStatus, changeSetArn: arn, templateSha256: entry.renderedTemplateSha256,
      trialScopeSha256: scopeSha256, startedAt: iso(entry.executedAt), observedAt: iso(now()),
      ...(entry.beforeReadbackSha256 && { afterReadbackSha256: entry.beforeReadbackSha256 }),
      readbackSha256: sha(json({ stackId, stackStatus, bindings, templateSha256: entry.renderedTemplateSha256, arn,
        afterReadbackSha256: entry.beforeReadbackSha256 })) };
    claim(base + '.' + phase + '.readback.json', { ...entry.receipt, bindings });
    entry.status = 'CONFIRMED';
    note({ phase, state: 'CONFIRMED', readbackSha256: entry.receipt.readbackSha256 });
    return { ...entry.receipt, bindings: structuredClone(bindings) };
  }

  function renderCloudShell(request = {}) {
    need(entries.get('forward').status === 'CONFIRMED' && !uncheckedMutation && !exitStartedAt && now() < window.freezeAt, 'CLOUDSHELL_FORWARD_CLOSED');
    const plan = renderFirstOpenSharedCloudShellCandidate({ ...request, ...fixed,
      ...(manualRdsHandoff && { target: trialRdsTarget(), groupAvailability: sourceGroupNameReadback }), observedAt: iso(now()) });
    if (plan.status === 'REVIEW_CLOUDSHELL_ACTION' && !sourcePlanIssued) {
      if (requireCollectedReadbacks) need(sourceGroupNameReadback, 'SOURCE_PRECREATE_READBACK');
      sourcePlanIssued = true;
      note({ kind: 'CLOUDSHELL_PLAN_ISSUED', stage: plan.stage });
    }
    if (manualRdsHandoff && plan.binding && ['REVIEW_CLOUDSHELL_ACTION', 'CLOUDSHELL_PRIVATE_DATABASE_PROOF_REVIEW'].includes(plan.status)) {
      need(sourcePlanIssued, 'SOURCE_START_NOT_REVIEWED');
      if (retainedSource) need(isDeepStrictEqual(retainedSource.binding, plan.binding), 'MANUAL_RDS_SOURCE_CHANGED');
      else retainedSource = remember('retained-cloudshell', bindFirstOpenSharedTrialManualRdsSource({
        binding: plan.binding, bindingSha256: plan.bindingSha256, ownership: observedResources.ownership,
        trialScopeSha256: scopeSha256, window, now: now(),
      }));
    }
    return plan;
  }

  function recordSourceWithdrawal(observed) {
    if (observed && cloudShellWithdrawn) need(isDeepStrictEqual(observed, cloudShellWithdrawn), 'CLOUDSHELL_WITHDRAWAL_ALREADY_RECORDED');
    if (observed && !cloudShellWithdrawn) {
      cloudShellWithdrawn = remember('cloudshell-withdrawal', observed);
    }
    return observed;
  }

  function verifyCloudShellWithdrawal({ mode, ...request } = {}) {
    need(!requireCollectedReadbacks && entries.get('forward').status === 'CONFIRMED' && now() < window.closesAt &&
      !uncheckedMutation, 'CLOUDSHELL_WITHDRAWAL_CLOSED');
    const verify = { 'never-started': verifyFirstOpenSharedCloudShellNeverStarted,
      partial: verifyFirstOpenSharedCloudShellPartialWithdrawal, complete: verifyFirstOpenSharedCloudShellWithdrawal }[mode];
    need(typeof verify === 'function', 'CLOUDSHELL_WITHDRAWAL_MODE');
    return recordSourceWithdrawal(verify({ ...request, ...fixed, nowUtc: iso(now()) }));
  }

  function beginWithdrawal() {
    need(!exitStartedAt && now() >= window.opensAt && now() <= window.freezeAt, 'WITHDRAWAL_START_CUTOFF');
    const record = { trialScopeSha256: scopeSha256, exitStartedAt: iso(now()), sourceActionsClosed: true };
    claim(base + '.withdrawal-start.json', record);
    exitStartedAt = record.exitStartedAt;
    return { ...record };
  }

  function collectForwardResources() {
    return collect(async () => {
      need(!observedResources, 'FORWARD_RESOURCES_ALREADY_OBSERVED');
      const next = await resourceReadbacks.observeForward({ forward: stageWithBindings('forward'),
        preflightRdsName: proof.rows.find(row => row.key === 'rdsName') });
      observedResources = remember('forward-physical-resources', next);
      return next;
    });
  }

  function checkSourceGroupBeforeCreation() {
    need(!sourcePlanIssued && !sourceGroupNameReadback && !exitStartedAt && now() < window.freezeAt, 'SOURCE_PRECREATE_CLOSED');
    return readTrialSourceGroupName();
  }

  function readTrialSourceGroupName() {
    const vpcId = parent.cloudShell.vpc;
    const name = parent.cloudShell.groupName;
    const parameters = { Filters: [{ Name: 'vpc-id', Values: [vpcId] }, { Name: 'group-name', Values: [name] }] };
    const response = readWithdrawal('sourceGroup', parameters, { point: 'before-source-creation' });
    need(response?.NextToken == null && Array.isArray(response?.SecurityGroups) && response.SecurityGroups.length === 0, 'SOURCE_GROUP_ABSENCE');
    sourceGroupNameReadback = remember('source-group-precreate', { trialScopeSha256: scopeSha256, observedAt: iso(now()),
      account: operator.accountId, region: operator.region, vpcId, name, absent: true, readbackSha256: sha(json(response)) });
    return structuredClone(sourceGroupNameReadback);
  }

  function trialRdsTarget() {
    const ownership = observedResources?.ownership;
    if (!ownership) return undefined;
    return { account: operator.accountId, region: operator.region, dbArn: ownership.dbInstanceArn,
      dbiResourceId: ownership.dbiResourceId, instanceId: ownership.dbInstanceIdentifier, ownerStackId: ownership.ownerStackId,
      logicalId: ownership.logicalId, newForTrial: ownership.createdByTrial, syntheticOnly: true, vpcId: parent.cloudShell.vpc,
      status: ownership.status, engine: 'postgres', engineVersion: ownership.engineVersion, publiclyAccessible: false,
      port: ownership.port, host: ownership.endpoint, securityGroupId: ownership.targetGroupId, attachedSecurityGroupIds: [ownership.targetGroupId],
      securityGroupLogicalId: 'FirstOpenPostgresSecurityGroup', creationSha256: ownership.readbackSha256,
      masterUsername: ownership.masterUsername, masterUserSecretArn: ownership.masterUserSecretArn,
      masterUserSecretStatus: ownership.masterUserSecretStatus,
      observedAt: ownership.observedAt, readbackSha256: ownership.readbackSha256 };
  }

  function getSourceExecution() {
    const target = trialRdsTarget();
    need(preparedPath && target && !feeUsesNeverStarted && !cloudShellWithdrawn, 'SOURCE_EXECUTION_PREREQUISITES');
    if (!sourceExecution) sourceExecution = createFirstOpenSharedTrialSourceExecution({ ...fixed, target, now,
      sourceOperationsAuthorized: true, renderForward: renderCloudShell,
      claimAttempt(record) { claim(base + '.source-' + record.stage + '.attempt.json', record); return true; },
      recordResult(record) { claim(base + '.source-' + record.stage + '.result.json', record); },
      callEc2({ stage, ...request }) {
        return dispatch({ ...request, point: stage, attemptKey: 'profile-source-' + stage });
      },
      callConsole: sourcePorts.callConsole, callBootstrap: sourcePorts.callBootstrap,
      readSecretMetadata({ parameters }) {
        return readWithdrawal('managedSecret', parameters, { bindings: forwardBindings(), secretArn: target.masterUserSecretArn });
      },
    });
    return sourceExecution;
  }

  function readBootstrapVersion() {
    return collect(() => getSourceExecution().readBootstrapVersion());
  }

  function executeSourceForward(request) {
    return collect(() => getSourceExecution().executeForward(request));
  }

  function executeSourceCleanup(request) {
    return collect(() => {
      const observationPending = [...manualObservations.values()].some(observation => observation && !observation.accepted);
      need(exitStartedAt && (observedAfterDisarm || request?.abortSource === true && !observationPending),
        'SOURCE_CLEANUP_WITHOUT_CLOSED_OBSERVATION');
      need(request?.readbacks === undefined, 'SOURCE_CLEANUP_PROVIDER_EVIDENCE_ONLY');
      return getSourceExecution().executeCleanup({ ...request, readbacks: { eniAbsent: sourceEniAbsence } });
    });
  }

  function readSourceProviderEvidence({ kind, environmentId, eniId } = {}) {
    return collect(() => {
      const source = getSourceExecution().knownResources();
      const bindings = forwardBindings();
      const group = source.sourceGroupId;
      const targetGroup = bindings.FirstOpenPostgresSecurityGroup.physicalId;
      const groupRules = GroupId => ({ Filters: [{ Name: 'group-id', Values: [GroupId] }] });
      let parameters;
      let key;
      if (kind === 'source-group' && group) [key, parameters] = ['sourceGroup', { GroupIds: [group] }];
      if (kind === 'source-rules' && group && !exitStartedAt) [key, parameters] = ['sourceRules', groupRules(group)];
      if (kind === 'target-rules' && !exitStartedAt) [key, parameters] = ['targetIngress', groupRules(targetGroup)];
      if (kind === 'source-eni' && !exitStartedAt && source.environmentId && environmentId === source.environmentId &&
        (!source.eniId || source.eniId === eniId)) {
        [key, parameters] = ['sourceEniForward', { NetworkInterfaceIds: [eniId], IncludeManagedResources: true }];
      }
      if (kind === 'source-eni-absence' && exitStartedAt && source.environmentDeleted && source.eniId) {
        [key, parameters] = ['sourceEni', { NetworkInterfaceIds: [source.eniId], IncludeManagedResources: true }];
      }
      need(key && parameters, 'SOURCE_PROVIDER_READ_SCOPE');
      let response;
      try {
        response = readWithdrawal(key, parameters, { bindings, sourceGroupId: group, sourceEniId: source.eniId ?? eniId });
      } catch (error) {
        if (key !== 'sourceEni' || error?.message !== 'T42_PROFILE_CLI_PROVIDER_ERROR' || error.awsErrorCode !== 'InvalidNetworkInterfaceID.NotFound') throw error;
        response = { awsErrorCode: error.awsErrorCode };
      }
      const evidence = { observedAt: iso(now()), trialScopeSha256: scopeSha256, kind, parameters, response };
      const record = { ...evidence, readbackSha256: sha(json(evidence)) };
      if (key === 'sourceEni') {
        need(response.awsErrorCode === 'InvalidNetworkInterfaceID.NotFound' ||
          Array.isArray(response.NetworkInterfaces) && response.NetworkInterfaces.length === 0, 'SOURCE_ENI_STILL_PRESENT');
        sourceEniAbsence = remember('source-eni-disconnected', { id: source.eniId, absent: true, independent: true,
          observedAt: record.observedAt, readbackSha256: record.readbackSha256 });
        return structuredClone(sourceEniAbsence);
      }
      return record;
    });
  }

  function sourceReadbackInputs({ mode, attemptLedger, sourceCloseStartedAt, ...request } = {}) {
    const target = trialRdsTarget();
    need(!collectionActive && !uncheckedMutation && !cloudShellWithdrawn && target && exitStartedAt &&
      Date.parse(exitStartedAt) <= now() && now() < window.submitBy, 'SOURCE_WITHDRAWAL_PREREQUISITES');
    if (mode === 'never-started') {
      need(sourceGroupNameReadback && attemptLedger === undefined && (preparedPath ? neverStartedLedger : !sourcePlanIssued), 'SOURCE_NEVER_STARTED_LEDGER');
      if (preparedPath) attemptLedger = neverStartedLedger;
      else {
        const zero = { observedAt: exitStartedAt, trialScopeSha256: scopeSha256, sourceActionsClosed: true, ambiguities: 0,
          sourceGroupCreates: 0, targetIngressAuthorizations: 0, environmentCreates: 0, sessionsStarted: 0, databaseConnections: 0, adminDatabaseConnections: 0 };
        attemptLedger = { ...zero, readbackSha256: sha(json({ ...zero, sourceGroupNameReadback })) };
      }
    } else {
      need(sourcePlanIssued && Date.parse(attemptLedger?.observedAt) >= Date.parse(exitStartedAt), 'SOURCE_ATTEMPT_EVIDENCE');
    }
    const bindings = forwardBindings();
    const sourceGroupId = mode === 'complete' ? request.binding?.sourceGroupId : request.sourceGroup?.id;
    const sourceEniId = mode === 'complete' ? request.binding?.eniId : request.eni?.id;
    if (manualRdsHandoff && (retainedSource || mode === 'complete')) {
      need(mode === 'complete' && retainedSource && isDeepStrictEqual(retainedSource.binding, request.binding), 'MANUAL_RDS_SOURCE_CHANGED');
    }
    const afterDisarm = manualRdsHandoff && entries.get('disarm').status === 'CONFIRMED';
    if (manualRdsHandoff && (request.binding?.environmentId || request.environment?.id)) {
      const firstAction = Date.parse(sourceCloseStartedAt);
      need(firstAction >= Date.parse(observedAfterDisarm?.observedAt ?? exitStartedAt) &&
        firstAction <= Date.parse(attemptLedger.observedAt), 'SOURCE_CLEANUP_ORDER');
    }
    return { ...request, ...fixed, mode, attemptLedger, target, sourceGroupNameReadback,
      nowUtc: () => iso(now()), expectedTargetIngressSourceGroupIds: afterDisarm ? [] : [bindings.FirstOpenPlatformWebSecurityGroup?.physicalId,
        bindings.FirstOpenSharedTenantSecurityGroup?.physicalId],
      readIndependentSource: manualRdsHandoff ? ({ scope, afterCleanupAt }) => {
        const receipt = scope.environmentId === null
          ? supplementalReads.readNeverStartedInventory({ after: { ...attemptLedger, observedAt: afterCleanupAt } })
          : supplementalReads.readCloudShellExit({ binding: retainedSource?.binding ?? {
            ...scope, sourceGroupId, targetIngressRuleId: request.targetIngress?.id, eniId: sourceEniId,
          }, actionStartedAt: sourceCloseStartedAt, afterCleanupAt });
        const stored = remember('verified-source-lifecycle', receipt);
        if (preparedPath && mode === 'never-started') neverStartedInventory = stored;
        return stored;
      } : undefined,
      read: (key, parameters) => readWithdrawal(key, parameters, { bindings, sourceGroupId, sourceEniId }) };
  }

  function describeSourceWithdrawalEvidence(request) {
    const input = sourceReadbackInputs(request);
    return { scope: firstOpenSharedTrialSourceObservationScope(input), attemptLedger: structuredClone(input.attemptLedger) };
  }

  function collectSourceWithdrawal(request = {}) {
    if (supplementalScopes && !manualRdsHandoff) need(parsed(request.consoleAttestationApproval).approvedSourceScopeSha256 === supplementalScopes.cloudShell, 'SOURCE_OBSERVATION_AUTHORITY');
    if (preparedPath && request.mode !== 'never-started') {
      const known = sourceExecution?.knownResources();
      const usage = sourceExecution?.usage();
      need(known?.sourceGroupDeleted && !usage.active && !usage.uncertain &&
        (!known.sessionId || known.sessionClosed) && (!known.environmentId || known.environmentDeleted) &&
        (!known.targetIngressRuleId || known.targetIngressRevoked), 'SOURCE_EXECUTION_CLEANUP_UNCONFIRMED');
      const provided = request.attemptLedger;
      need(provided?.sourceGroupCreates === 1 && provided.targetIngressAuthorizations === Number(Boolean(known.targetIngressRuleId)) &&
        provided.environmentCreates === Number(Boolean(known.environmentId)) && provided.sessionsStarted === Number(Boolean(known.sessionId)) &&
        provided.adminDatabaseConnections === Number(usage.acknowledged.includes('bootstrap-synthetic-logins')) &&
        (request.binding?.sourceGroupId ?? request.sourceGroup?.id) === known.sourceGroupId &&
        (request.binding?.environmentId ?? request.environment?.id) === known.environmentId &&
        (request.binding?.eniId ?? request.eni?.id) === known.eniId &&
        (request.binding?.targetIngressRuleId ?? request.targetIngress?.id) === known.targetIngressRuleId &&
        request.binding?.sessionId === known.sessionId, 'SOURCE_EXECUTION_LEDGER_BINDING');
      request = { ...request, sourceCloseStartedAt: known.sourceCloseStartedAt };
    }
    const result = readFirstOpenSharedTrialSourceWithdrawal(sourceReadbackInputs(request));
    return recordSourceWithdrawal(result && manualRdsHandoff && retainedSource
      ? { ...result, sourceBindingSha256: retainedSource.readbackSha256 } : result);
  }

  function collectNeverStartedWithdrawal() {
    const sourceUsage = sourceExecution?.usage();
    need(preparedPath && exitStartedAt && !neverStartedLedger && !retainedSource && !sourceUsage?.active && !sourceUsage?.uncertainMutation &&
      (sourceUsage?.mutationAttempts ?? 0) === 0 && now() >= window.freezeAt && now() < window.submitBy && trialRdsTarget(),
    'NO_SOURCE_WITHDRAWAL_PREREQUISITES');
    if (!sourceGroupNameReadback) readTrialSourceGroupName();
    const zero = { observedAt: iso(now()), sourceActionsClosedAt: exitStartedAt, trialScopeSha256: scopeSha256, sourceActionsClosed: true, ambiguities: 0,
      sourceGroupCreates: 0, targetIngressAuthorizations: 0, environmentCreates: 0, sessionsStarted: 0,
      databaseConnections: 0, adminDatabaseConnections: 0, workloadStarts: 0 };
    neverStartedLedger = remember('never-started-source-ledger', { ...zero, readbackSha256: sha(json({ ...zero, sourceGroupNameReadback })) });
    const withdrawal = collectSourceWithdrawal({ mode: 'never-started' });
    need(withdrawal && neverStartedInventory, 'NO_SOURCE_WITHDRAWAL_UNCONFIRMED');
    feeUsesNeverStarted = true;
    return withdrawal;
  }

  function collectNoSourceRdsAvailability({ phase } = {}) {
    return collect(async () => {
      need(feeUsesNeverStarted && noSourceProof && observedResources && observedCell && cloudShellWithdrawn &&
        !retainedSource && now() >= window.freezeAt && now() < window.submitBy, 'NO_SOURCE_RDS_PREREQUISITES');
      const before = phase === 'before-disarm';
      need(before ? !observedBeforeDisarm : phase === 'after-disarm' && observedBeforeDisarm && !observedAfterDisarm,
        'NO_SOURCE_RDS_PHASE');
      const ownership = observedResources.ownership;
      const after = before ? observedCell.exportsUnused : stageWithBindings('disarm');
      const proof = noSourceProof.prove({ phase, ownership, forward: stageWithBindings('forward'), after,
        attemptLedger: neverStartedLedger, cloudShellWithdrawn, sourceInventory: neverStartedInventory,
        beforeAvailability: observedBeforeDisarm });
      const connectionEvidence = remember('no-source-rds-' + phase, proof);
      const value = await resourceReadbacks.observeRdsAvailability({ phase, ownership, after, connectionEvidence });
      if (before) observedBeforeDisarm = remember('rds-before-disarm', value);
      else observedAfterDisarm = remember('rds-after-disarm', value);
      return value;
    });
  }

  function collectCellAndImports() {
    need(exitStartedAt && !observedCell && !collectionActive && !uncheckedMutation, 'CELL_READBACK_PREREQUISITES');
    const local = { trialScopeSha256: scopeSha256, observedAt: iso(now()), createAttempts: 0, executeAttempts: 0,
      exitStartedAt, scope: 'native-coordinator-only-platform' };
    const value = collectFirstOpenTrialCellReadback({ read: readBound, now, expected: { trialScopeSha256: scopeSha256,
      window, forward: stageWithBindings('forward'), cellBaseline: proof.rows.find(row => row.key === 'cellStack').evidence,
      cellAttemptReadback: { ...local, readbackSha256: sha(json(local)) } } });
    observedCell = remember('cell-and-exports', value);
    return value;
  }

  function manualObservationContext(phase) {
    // Forward probe outcomes are independent of the evidence needed to retire this trial safely.
    need(manualRdsHandoff && retainedSource && observedResources && observedCell &&
      !cloudShellWithdrawn && exitStartedAt && now() >= window.freezeAt && now() < window.submitBy, 'MANUAL_RDS_PREREQUISITES');
    const before = phase === 'before-disarm';
    const disarmStatus = entries.get('disarm').status;
    need(before ? !observedBeforeDisarm && ['UNPLANNED', 'PLANNED'].includes(disarmStatus) :
      phase === 'after-disarm' && observedBeforeDisarm && !observedAfterDisarm && disarmStatus === 'CONFIRMED', 'MANUAL_RDS_PHASE');
    return { before, ownership: observedResources.ownership, after: before ? observedCell.exportsUnused : stageWithBindings('disarm') };
  }

  function prepareManualRdsObservation({ phase } = {}) {
    return collect(async () => {
      const { before, ownership, after } = manualObservationContext(phase);
      need(!manualObservations.has(phase), 'MANUAL_RDS_OBSERVATION_ALREADY_REQUESTED');
      manualObservations.set(phase, null);
      const availability = await resourceReadbacks.prepareRdsObservation({ phase, ownership, after });
      const ingressReadback = before ? undefined : supplementalReads.readPostDisarmIngress({ disarmed: after, binding: retainedSource.binding });
      const receiptTarget = { schema: FIRST_OPEN_SHARED_TRIAL_MANUAL_RDS_SCHEMA, phase, trialScopeSha256: scopeSha256,
        dbInstanceArn: ownership.dbInstanceArn, dbiResourceId: ownership.dbiResourceId, host: ownership.endpoint, port: 5432,
        sourceBindingSha256: retainedSource.readbackSha256, sessionId: retainedSource.binding.sessionId, eniId: retainedSource.binding.eniId,
        targetGroupId: retainedSource.binding.targetGroupId, afterReadbackSha256: after.readbackSha256,
        ...(ingressReadback && { ingressReadbackSha256: ingressReadback.readbackSha256 }),
        caSha256: FIRST_OPEN_SHARED_TRIAL_RDS_CA_SHA256, querySha256: connectionCountSqlSha256,
        database: 'techlong_control', login: 'techlongadmin', role: 'techlongadmin', serverVersionNum: 160014, sslmode: 'verify-full' };
      const observation = { receiptTarget,
        availableReadbackSha256: availability.readbackSha256, observedDeletionProtection: availability.deletionProtection,
        readyAt: iso(now()), submitBefore: iso(window.submitBy) };
      const saved = remember('manual-rds-' + phase + '-request', { observation, availability, ingressReadback });
      manualObservations.set(phase, saved);
      return observation;
    });
  }

  function collectRdsAvailability({ phase, connectionEvidence, manualReceipt } = {}) {
    return collect(async () => {
      need(observedResources && observedCell && (manualRdsHandoff || cloudShellWithdrawn) && exitStartedAt, 'RDS_READBACK_PREREQUISITES');
      const before = phase === 'before-disarm';
      need(before ? !observedBeforeDisarm : phase === 'after-disarm' && observedBeforeDisarm && !observedAfterDisarm, 'RDS_READBACK_PHASE');
      if (manualRdsHandoff) {
        const { ownership, after } = manualObservationContext(phase);
        const prepared = manualObservations.get(phase);
        need(connectionEvidence === undefined && prepared && !prepared.accepted &&
          Date.parse(manualReceipt?.observedAt) >= Date.parse(prepared.observation.readyAt),
          'MANUAL_RDS_RECEIPT_OR_ORDER');
        connectionEvidence = projectFirstOpenSharedTrialManualRdsReceipt({ receipt: manualReceipt, phase, ownership, after, retainedSource,
          ingressReadback: prepared.ingressReadback, trialScopeSha256: scopeSha256, approvalSha256: supplemental.approvalSha256,
          approvedSourceScopeSha256: supplementalScopes.rdsConnections, window, now: now() });
        remember('manual-rds-' + phase + '-receipt', connectionEvidence);
        prepared.accepted = true;
      } else if (supplementalScopes) {
        const closedAt = Date.parse(connectionEvidence?.observerClosedAt);
        need(connectionEvidence?.approvedSourceScopeSha256 === supplementalScopes.rdsConnections &&
          connectionEvidence.source === 'approved-database-observation' && connectionEvidence.querySha256 === connectionCountSqlSha256 &&
          connectionEvidence.statsVisibility === 'all-client-sessions' &&
          digest(connectionEvidence.observerCloseReadbackSha256) && closedAt >= Date.parse(connectionEvidence.observedAt) && closedAt <= now(),
        'RDS_OBSERVATION_AUTHORITY');
      }
      const value = await resourceReadbacks.observeRdsAvailability({ phase, ownership: observedResources.ownership,
        after: before ? observedCell.exportsUnused : stageWithBindings('disarm'), connectionEvidence });
      if (before) observedBeforeDisarm = remember('rds-before-disarm', value);
      else observedAfterDisarm = remember('rds-after-disarm', value);
      return value;
    });
  }

  function collectFeeStop({ eniReleaseEvidence } = {}) {
    return collect(async () => {
      need(observedResources && observedAfterDisarm && cloudShellWithdrawn && !observedFeeStop, 'FEE_STOP_READBACK_PREREQUISITES');
      if (manualRdsHandoff) need(eniReleaseEvidence === undefined, 'ALB_PROVIDER_EVIDENCE_ONLY');
      if (supplementalScopes && eniReleaseEvidence !== undefined) {
        need(eniReleaseEvidence.approvedSourceScopeSha256 === supplementalScopes.albEni &&
          eniReleaseEvidence.source === 'approved-independent-eni-id-filter' && eniReleaseEvidence.includeManagedResources === true,
        'ALB_ENI_OBSERVATION_AUTHORITY');
      }
      const retired = stageWithBindings('retire');
      const request = { retired, ownership: observedResources.ownership, edge: observedResources.edge, cloudShellWithdrawn, eniReleaseEvidence };
      let value = await resourceReadbacks.observeFeeStop(request);
      if (manualRdsHandoff && value.state === 'WAIT_EXACT_ENI_RELEASE') {
        const proof = supplementalReads.readAlbRelease({ edge: observedResources.edge, retired,
          approvedSourceScopeSha256: supplementalScopes.albEni, approvalSha256: supplemental.approvalSha256 });
        const release = remember('verified-alb-original-eni-release', proof);
        value = await resourceReadbacks.observeFeeStop({ ...request, eniReleaseEvidence: release });
      }
      if (value.state === 'INDEPENDENT_FEE_STOP_OBSERVED') observedFeeStop = remember('fee-stop-independent-readbacks', value);
      return value;
    });
  }

  function compareStage(supplied, stored, reason) {
    if (!stored) { need(supplied === undefined, reason); return; }
    need(supplied && Object.entries(stored).every(([key, value]) => supplied[key] === value), reason);
  }

  function renderRetirement(request = {}) {
    const useManual = manualRdsHandoff && !feeUsesNeverStarted;
    if (feeUsesNeverStarted) need(request.residualOwnership === undefined, 'NO_SOURCE_SCOPE_DIRECT_ONLY');
    need(!uncheckedMutation && entries.get('forward').status === 'CONFIRMED' && (useManual ? retainedSource : cloudShellWithdrawn) &&
      now() < window.closesAt, 'RETIREMENT_EVIDENCE');
    if (requireCollectedReadbacks) {
      need(observedResources && observedCell && observedBeforeDisarm && exitStartedAt &&
        request.drained?.exitStartedAt === exitStartedAt, 'COLLECTED_RETIREMENT_EVIDENCE');
      const disarm = entries.get('disarm').receipt;
      const retire = entries.get('retire').receipt;
      const after = !disarm ? observedBeforeDisarm : request.residualOwnership ?? observedAfterDisarm;
      const step = !disarm ? 'platformDetachDisarm' : 'platformRetirement';
      const attempt = after && { step, outcome: 'not-attempted', afterReadbackSha256: after.readbackSha256, observedAt: iso(now()) };
      const drainTime = Date.parse(request.drained.observedAt);
      if (manualRdsHandoff) need(drainTime >= Date.parse(exitStartedAt) && drainTime <= now() && digest(request.drained.readbackSha256), 'MANUAL_DRAIN_EVIDENCE');
      const drained = { ...request.drained, activeConsumers: observedBeforeDisarm.activeConsumers, openDbConnections: observedBeforeDisarm.openDbConnections,
        temporaryIngressAbsent: cloudShellWithdrawn?.targetIngressAbsent === true };
      if (cloudShellWithdrawn) {
        drained.cloudShellWithdrawalSha256 = cloudShellWithdrawn.withdrawalSha256;
        if (manualRdsHandoff) {
          const afterDrain = { ...drained, observedAt: iso(Math.max(drainTime, Date.parse(cloudShellWithdrawn.observedAt))) };
          Object.assign(drained, afterDrain, { readbackSha256: sha(json(afterDrain)) });
        }
      }
      request = { ...request, actual: { platform: entries.get('forward').receipt, cell: observedCell.cell, resources: observedResources.resources },
        drained,
        exportsUnused: observedCell.exportsUnused, rdsAvailable: observedBeforeDisarm, rdsDisarmed: observedAfterDisarm,
        platformDetached: disarm, platformWithdrawn: observedFeeStop?.platformWithdrawn ?? retire,
        rdsReadback: observedFeeStop?.rdsReadback,
        nextAttempt: attempt && { ...attempt, readbackSha256: sha(json(attempt)) } };
    }
    compareStage(request.actual?.platform, entries.get('forward').receipt, 'FORWARD_READBACK_BINDING');
    const disarm = entries.get('disarm');
    const retire = entries.get('retire');
    const bindings = entries.get('forward').providerReadback.bindings;
    need(request.actual?.resources?.albArn === bindings?.FirstOpenSharedAlb?.physicalId &&
      request.actual?.resources?.dbInstanceIdentifier === bindings?.FirstOpenPostgresDatabase?.physicalId, 'CREATED_PHYSICAL_IDS');
    compareStage(request.platformDetached, disarm.receipt, 'DISARM_READBACK_BINDING');
    compareStage(request.platformWithdrawn, retire.receipt, 'RETIREMENT_READBACK_BINDING');
    const stageProof = (provided, entry) => provided && { ...provided, startedAt: entry.receipt.startedAt };
    const response = renderFirstOpenSharedTrialRetirement({ ...request, ...fixed, inputs: trialInputs,
      platformDetached: stageProof(request.platformDetached, disarm), platformWithdrawn: stageProof(request.platformWithdrawn, retire),
      cloudShellWithdrawn, manualRdsHandoff: useManual, retainedSource, observedAt: iso(now()) });
    if (response.status === 'REVIEW_TRIAL_PLATFORM_DETACH_DISARM') {
      bindStage(disarm, response.stages[0]);
      if (requireCollectedReadbacks) disarm.beforeReadbackSha256 = observedBeforeDisarm.readbackSha256;
    }
    if (response.status === 'REVIEW_TRIAL_DIRECT_RETIREMENT') {
      bindStage(retire, response.stages[0]);
      if (requireCollectedReadbacks) retire.beforeReadbackSha256 = (request.residualOwnership ?? observedAfterDisarm).readbackSha256;
    }
    if (response.status === 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE') {
      need(!feeStop, 'FEE_STOP_ALREADY_RECORDED');
      claim(base + '.fee-stop.json', { scopeSha256, feeStop: response });
      feeStop = structuredClone(response);
    }
    return response;
  }

  function renderExpiry(request = {}) {
    need(feeStop, 'FEE_STOP_READBACK_REQUIRED');
    return renderFirstOpenSharedTrialExpiry({ ...request, ...fixed, retirement: feeStop, observedAt: iso(now()) });
  }

  if (recovery) {
    const afterVerified = action => input => {
      need(recoveryBaselineVerified, 'RECOVERY_BASELINE_REQUIRED');
      return action(input);
    };
    const reviewedStageOnly = action => afterVerified(({ phase } = {}) => {
      need(['disarm', 'retire'].includes(phase), 'RECOVERY_STAGE_SCOPE');
      return action({ phase });
    });
    return Object.freeze({ timing, scopeSha256, verifyRecoveryBaseline,
      collectCellAndImports: afterVerified(collectCellAndImports),
      collectNoSourceRdsAvailability: afterVerified(collectNoSourceRdsAvailability),
      renderRetirement: afterVerified(renderRetirement),
      createPlatformChangeSet: reviewedStageOnly(createPlatformChangeSet),
      executePlatformChangeSet: reviewedStageOnly(executePlatformChangeSet),
      confirmPlatformStage: reviewedStageOnly(confirmPlatformStage),
      collectFeeStop: afterVerified(collectFeeStop), usage: profile.usage });
  }

  return Object.freeze({ timing, scopeSha256, renderForward, createPlatformChangeSet, executePlatformChangeSet, confirmPlatformStage,
    renderCloudShell, verifyCloudShellWithdrawal, beginWithdrawal, collectForwardResources, checkSourceGroupBeforeCreation,
    describeSourceWithdrawalEvidence, collectSourceWithdrawal, collectNeverStartedWithdrawal, collectCellAndImports,
    prepareManualRdsObservation, collectRdsAvailability, collectNoSourceRdsAvailability, collectFeeStop,
    readBootstrapVersion, executeSourceForward, executeSourceCleanup, readSourceProviderEvidence, sourceUsage: () => sourceExecution?.usage(),
    renderRetirement, renderExpiry, usage: profile.usage });
}

function nativeTrialTransport({ requireFreshBuild = false } = {}) {
  const evidenceDirectory = fileURLToPath(reviewDir);
  const configPath = fileURLToPath(new URL('profile-continuation.aws-config', reviewDir));
  const call = createFirstOpenSharedTrialProfileCli({ configPath, requestDirectory: evidenceDirectory, preserveOriginalTemplate: true, requireFreshBuild });
  return { evidenceDirectory, now: Date.now, call, readSession: readFirstOpenSharedTrialProfileSession };
}

/** Start the exact native preflight and keep unchanged Platform tags in-process for the opening. */
export function prepareNativeFirstOpenSharedTrialWindow({ reviewBytes, approvalBytes, preflightReviewBytes,
  preflightApprovalBytes, consoleEvidenceBytes, supplementalReadbackApprovalBytes, sourcePorts } = {}) {
  const inputs = { reviewBytes, approvalBytes, preflightReviewBytes, preflightApprovalBytes, consoleEvidenceBytes, supplementalReadbackApprovalBytes, sourcePorts };
  const { review, approvedAt, window, approval, scopeSha256 } = reviewedWindow(inputs);
  const readApproval = parsed(preflightApprovalBytes);
  need(readApproval.parentApprovalSha256 === sha(approvalBytes) && Date.parse(readApproval.approvedAtLocal) === approvedAt,
    'PREFLIGHT_APPROVAL');
  const preflightReview = parsed(preflightReviewBytes);
  checkCliCoverageApproval(preflightReview, readApproval, approval);
  const fresh = preflightReview.cliCoverage !== undefined || preflightReview.cliCoverageReview !== undefined;
  if (fresh) {
    const supplemental = supplementalReadbackApproval(inputs, approval, scopeSha256);
    need(supplemental.preparedPath && approval.sourceExecutionAuthorized === true && approval.neverStartedRetirementAuthorized === true &&
      approval.conditionalRetirementAuthorized !== true && typeof sourcePorts?.callConsole === 'function' &&
      typeof sourcePorts?.callBootstrap === 'function', 'SOURCE_EXECUTION_TRANSPORT_OR_APPROVAL');
  }
  const native = nativeTrialTransport({ requireFreshBuild: fresh });
  let platformBaseline;
  const preflight = runFirstOpenSharedTrialPreflight({ ...native, reviewBytes: preflightReviewBytes,
    approvalBytes: preflightApprovalBytes, consoleEvidenceBytes, deviceClockLocal: readFirstOpenSharedTrialDeviceClock(),
    captureApprovedPlatformBaseline: value => { platformBaseline = value; } });

  function open() {
    need(platformBaseline && preflight.state === 'PREFLIGHT_PASSED', 'PREFLIGHT_READBACK');
    const clock = readFirstOpenSharedTrialDeviceClock();
    need(clock.slice(-6) === review.opensAtLocal.slice(-6) && Date.parse(clock) >= window.opensAt && Date.parse(clock) < window.freezeAt,
      'NATIVE_DEVICE_CLOCK');
    const preflightSlot = 'preflight-' + iso(window.opensAt).replace(/[^\dTZ]/g, '');
    const trial = openFirstOpenSharedTrialWindow({ ...inputs, ...native, requireCollectedReadbacks: true,
      preflightAttemptBytes: readFileSync(new URL(preflightSlot + '.attempt.json', reviewDir)),
      preflightResultBytes: readFileSync(new URL(preflightSlot + '.result.json', reviewDir)) });
    return Object.freeze({ ...trial, createPlatformChangeSet: ({ phase }) => trial.createPlatformChangeSet({ phase, baseline: platformBaseline }) });
  }

  return Object.freeze({ preflight, open });
}
