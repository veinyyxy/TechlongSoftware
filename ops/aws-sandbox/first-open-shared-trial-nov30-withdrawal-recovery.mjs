import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createFirstOpenSharedTrialProfileCli, readFirstOpenSharedTrialProfileSession } from './first-open-shared-trial-profile-cli.mjs';
import { readFirstOpenSharedTrialDeviceClock } from './first-open-shared-trial-preflight.mjs';
import { openFirstOpenSharedTrialWindow } from './first-open-shared-trial-window.mjs';

const evidence = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const prefix = 'nov30-on-demand-console-confirmed-field.';
const trial = 'trial-20261130-1153.';
const reviewSha256 = '0ae74af9724966f2e2817e845c7399b8a781decf29943977b51c0a3cf7d16696';
const names = {
  attempt: 'attempt', forward: 'forward.readback', forwardResources: 'forward-physical-resources',
  withdrawalStart: 'withdrawal-start', sourceGroupPrecreate: 'source-group-precreate',
  neverStartedLedger: 'never-started-source-ledger', sourceInventory: 'verified-source-lifecycle',
  cloudShellWithdrawal: 'cloudshell-withdrawal',
};
const effects = Object.freeze({ forward: 0, cell: 0, cloudShell: 0, secret: 0, database: 0, iam: 0, retentionDeletion: 0 });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const read = name => readFileSync(new URL(name, evidence));
const iso = () => new Date().toISOString();
const emit = event => {
  const line = JSON.stringify({ observedAt: iso(), ...event }) + '\n';
  appendFileSync(new URL(prefix + 'withdrawal-recovery.operator.ndjson', evidence), line, { flush: true });
  process.stdout.write(line);
};

function requireProof(condition, reason) {
  if (!condition) throw Error('T42_FIELD_WITHDRAWAL_RECOVERY_' + reason);
}

function checkedEvidence(name, expectedSha) {
  const bytes = read(name);
  requireProof(digest(expectedSha) && sha(bytes) === expectedSha, 'EVIDENCE_DIGEST');
  return bytes;
}

async function readyForCollection(seconds, deadline) {
  const expiry = readFirstOpenSharedTrialProfileSession()?.expiresAt;
  const now = Date.now();
  requireProof(Number.isFinite(expiry) && now + seconds * 1_000 < deadline, 'COLLECTION_CONTEXT');
  if (expiry - now > 360_000 + seconds * 1_000 || expiry - now <= 300_000) return;
  const resumeAt = expiry - 300_000 + 5;
  requireProof(resumeAt + seconds * 1_000 < deadline, 'COLLECTION_RENEWAL_LATE');
  await wait(resumeAt - now);
}

function verifiedInputs(approvalFile) {
  const reviewBytes = checkedEvidence(prefix + 'withdrawal-recovery.pending.json', reviewSha256);
  const review = JSON.parse(reviewBytes);
  const approvalBytes = readFileSync(approvalFile);
  const approval = JSON.parse(approvalBytes);
  const startedAt = readFirstOpenSharedTrialDeviceClock();
  const acceptedAt = Date.parse(approval.approvedAtLocal);
  const submitBy = Date.parse(review.submitBeforeUtc);
  const closesAt = Date.parse(review.closeBeforeUtc);
  requireProof(approval.schema === 'techlong/t42-platform-only-withdrawal-recovery-approval/v1' &&
    approval.state === 'USER_APPROVED_EXACT_WITHDRAWAL_RECOVERY' && approval.reviewSha256 === reviewSha256 &&
    approval.trialScopeSha256 === review.trialScopeSha256 && isDeepStrictEqual(approval.excludedEffects, effects) &&
    approval.approvedAtLocal?.slice(-6) === startedAt.slice(-6) &&
    acceptedAt >= Date.parse(review.recordedAtLocal) && acceptedAt <= Date.parse(startedAt) &&
    Date.parse(startedAt) < submitBy, 'APPROVAL_OR_DEVICE_TIME');
  for (const stage of review.stages) for (const action of ['create', 'execute']) {
    requireProof(!existsSync(new URL(trial + stage.id + '-' + action + '.attempt.json', evidence)), 'PRIOR_STAGE_ATTEMPT');
  }
  const history = Object.fromEntries(Object.entries(names).map(([key, name]) =>
    [key, JSON.parse(checkedEvidence(trial + name + '.json', review.receipts[name]))]));
  const events = read(prefix + 'operator-events.ndjson').toString('utf8').trim().split('\n').map(JSON.parse);
  const prior = events.filter(event => event.id === 'field-usage-after-import-failure' && event.event === 'result');
  requireProof(prior.length === 1 && isDeepStrictEqual(prior[0].result, {
    reads: { preflight: 0, window: 28, ownership: 0, residue: 0, supplemental: 1 },
    checkpoints: { preflight: 0, window: 3 },
    writes: { platformCreate: 1, platformExecute: 1, temporarySecurityGroup: 0 },
    writeUncertain: false,
  }), 'PRIOR_USAGE');
  requireProof(events.some(event => event.id === 'field-cell-imports' && event.event === 'error' &&
    event.code === 'T42_TRIAL_CELL_READBACK_IMPORTS_READ_FAILED'), 'MISSING_ORIGINAL_FAILURE');
  const basis = JSON.parse(checkedEvidence('nov30-0900.render-forward.ndjson',
    JSON.parse(checkedEvidence(prefix + 'combined-scope.pending.json', review.combinedReviewSha256)).pinnedForwardInputSha256));
  return { review, approvalBytes, acceptedAt, startedAt, submitBy, closesAt, history, priorUsage: prior[0].result, trialInputs: basis.input };
}

async function advancePhase(trialWindow, phase, submitBy, closesAt) {
  const create = async () => trialWindow.createPlatformChangeSet({ phase });
  const execute = async () => trialWindow.executePlatformChangeSet({ phase });
  const confirm = async () => trialWindow.confirmPlatformStage({ phase });
  const invoke = async (step, run, deadline) => {
    while (Date.now() < deadline) {
      const result = await run();
      if (result.status !== 'WAIT_PROFILE_RENEWAL') return result;
      const delay = Date.parse(result.retryNotBefore) - Date.now();
      requireProof(delay >= 0 && Date.now() + delay < deadline, 'PROFILE_WAIT');
      await wait(delay + 5);
    }
    throw Error('T42_FIELD_WITHDRAWAL_RECOVERY_' + step + '_CLOSED');
  };

  const created = await invoke('CREATE', create, submitBy);
  requireProof(typeof created.changeSetArn === 'string', 'CREATE_UNCONFIRMED');
  emit({ step: phase + '-create', changeSetArn: created.changeSetArn });

  let execution;
  while (Date.now() < submitBy) {
    execution = await invoke('EXECUTE', execute, submitBy);
    if (execution.status !== 'WAIT_CHANGE_SET') break;
    await wait(30_050);
  }
  requireProof(execution?.status === 'WAIT_INDEPENDENT_STAGE_READBACK', 'EXECUTION_UNCONFIRMED');
  emit({ step: phase + '-execute', status: execution.status });

  const interval = phase === 'disarm' ? 60_050 : 120_050;
  const deadline = phase === 'disarm' ? submitBy : closesAt;
  while (Date.now() + interval < deadline) {
    await wait(interval);
    const status = await invoke('CONFIRM', confirm, deadline);
    if (status.status === 'WAIT_STACK_UPDATE') {
      emit({ step: phase + '-readback', status: status.status });
      continue;
    }
    requireProof(status.state === 'confirmed' && digest(status.readbackSha256), 'STAGE_UNCONFIRMED');
    emit({ step: phase + '-confirmed', readbackSha256: status.readbackSha256 });
    return status;
  }
  throw Error('T42_FIELD_WITHDRAWAL_RECOVERY_STAGE_CONFIRM_CLOSED');
}

async function withdraw(approvalFile) {
  const { review, approvalBytes, acceptedAt, startedAt, submitBy, closesAt, history, priorUsage, trialInputs } = verifiedInputs(approvalFile);
  emit({ step: 'approved-entry', reviewSha256, startedAt });
  const nativeCall = createFirstOpenSharedTrialProfileCli({
    configPath: fileURLToPath(new URL('profile-continuation.aws-config', evidence)),
    requestDirectory: fileURLToPath(evidence),
    requireFreshBuild: true,
    preserveOriginalTemplate: true,
    normalizeKnownExportZeroImports: true,
    authorizedImportedExports: review.reconstruction.listImports.exactExportNames,
  });
  const call = request => {
    try {
      const response = nativeCall(request);
      if (response?.listImportsProviderEvidence) {
        emit({ step: 'exact-export-provider-evidence', exportName: request.parameters.ExportName,
          provider: response.listImportsProviderEvidence });
      }
      return response;
    } catch (error) {
      if (error?.awsListImportsEvidence) {
        emit({ step: 'exact-export-provider-error', exportName: request.parameters.ExportName,
          provider: error.awsListImportsEvidence });
      }
      throw error;
    }
  };
  const noSource = () => { throw Error('T42_FIELD_WITHDRAWAL_RECOVERY_SOURCE_CLOSED'); };
  const trialWindow = openFirstOpenSharedTrialWindow({
    evidenceDirectory: fileURLToPath(evidence), call, readSession: readFirstOpenSharedTrialProfileSession, requireCollectedReadbacks: true,
    reviewBytes: checkedEvidence(prefix + 'trial.review.json', review.trialScopeSha256),
    approvalBytes: checkedEvidence(prefix + 'trial.approved.json', review.originalTrialApprovalSha256),
    preflightReviewBytes: read(prefix + 'preflight.review.json'), preflightApprovalBytes: read(prefix + 'preflight.approved.json'),
    consoleEvidenceBytes: read(prefix + 'preflight.console.json'), supplementalReadbackApprovalBytes: read(prefix + 'withdrawal.approved.json'),
    preflightAttemptBytes: read('preflight-20261130T165300000Z.attempt.json'), preflightResultBytes: read('preflight-20261130T165300000Z.result.json'),
    sourcePorts: { callConsole: noSource, callBootstrap: noSource },
    recoveryReceipt: { reviewSha256, approvalSha256: sha(approvalBytes), approvedAtUtc: new Date(acceptedAt).toISOString(),
      trialInputs, historical: history, priorUsage },
  });
  try {
    await readyForCollection(70, submitBy);
    const baseline = await trialWindow.verifyRecoveryBaseline();
    requireProof(digest(baseline.readbackSha256), 'FORWARD_BASELINE_UNCONFIRMED');
    emit({ step: 'forward-baseline-matched' });
    const cell = await trialWindow.collectCellAndImports();
    requireProof(cell.cell.state === 'confirmed-original' && cell.exportsUnused.activeImports === 0 &&
      cell.exportsUnused.checkedExports.length === 17, 'IMPORTS_UNCONFIRMED');
    emit({ step: 'cell-and-exports', checked: 17, active: 0, readbackSha256: cell.exportsUnused.readbackSha256 });
    await readyForCollection(15, submitBy);
    const before = await trialWindow.collectNoSourceRdsAvailability({ phase: 'before-disarm' });
    const drained = {
      exitStartedAt: history.withdrawalStart.exitStartedAt,
      observedAt: iso(),
      platformTemplateSha256: history.forward.templateSha256,
      cellTemplateSha256: cell.exportsUnused.cellTemplateSha256,
      newApprovalsBlocked: true, childrenRemaining: 0, ambiguitiesRemaining: 0, inFlightOperations: 0,
    };
    drained.readbackSha256 = sha(JSON.stringify({
      ...drained, forwardReadbackSha256: history.forward.readbackSha256, rdsReadbackSha256: before.readbackSha256,
      sourceWithdrawalSha256: history.cloudShellWithdrawal.withdrawalSha256, exportsReadbackSha256: cell.exportsUnused.readbackSha256,
    }));
    const disarm = trialWindow.renderRetirement({ drained });
    requireProof(disarm.status === 'REVIEW_TRIAL_PLATFORM_DETACH_DISARM' && disarm.stages[0]?.templateSha256 === review.stages[0].template.sha256,
      'DISARM_NOT_READY');
    await advancePhase(trialWindow, 'disarm', submitBy, closesAt);
    await readyForCollection(15, submitBy);
    const after = await trialWindow.collectNoSourceRdsAvailability({ phase: 'after-disarm' });
    emit({ step: 'rds-after-disarm', readbackSha256: after.readbackSha256, deletionProtection: after.deletionProtection });
    const retire = trialWindow.renderRetirement({ drained });
    requireProof(retire.status === 'REVIEW_TRIAL_DIRECT_RETIREMENT' && retire.stages[0]?.templateSha256 === review.stages[1].template.sha256,
      'RETIREMENT_NOT_READY');
    await advancePhase(trialWindow, 'retire', submitBy, closesAt);
    let fee;
    while (Date.now() < closesAt) {
      await readyForCollection(15, closesAt);
      fee = await trialWindow.collectFeeStop();
      if (fee.state !== 'WAIT_ALB_ENI_ABSENCE') break;
      emit({ step: 'fee-stop', status: fee.state });
      await wait(120_050);
    }
    requireProof(fee?.state === 'INDEPENDENT_FEE_STOP_OBSERVED', 'FEE_STOP_UNCONFIRMED');
    const outcome = trialWindow.renderRetirement({ drained });
    requireProof(outcome.status === 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE', 'FEE_STOP_RENDER');
    emit({ step: 'fee-stop-confirmed', outcome });
  } finally {
    emit({ step: 'usage', usage: trialWindow.usage() });
  }
}

if (process.argv.length === 3) {
  try { await withdraw(process.argv[2]); }
  catch (error) {
    const detail = typeof error?.message === 'string' && /^T42_[A-Z0-9_]+$/.test(error.message) ? error.message : 'T42_FIELD_WITHDRAWAL_RECOVERY_UNEXPECTED_ERROR';
    emit({ step: 'stopped', detail });
    process.exitCode = 1;
  }
}
