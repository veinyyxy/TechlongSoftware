import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID as dbInstanceIdentifier } from '../lib/deployments/execution/first-open-shared-rds.mjs';
import { renderFirstOpenSharedInstallCandidate, renderFirstOpenSharedTrialRetirement as retire }
  from '../ops/aws-sandbox/first-open-shared-install-candidate.mjs';
import { FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256 as platformOnlyReviewSha256 }
  from '../ops/aws-sandbox/first-open-shared-platform-trial-review.mjs';
import { bindFirstOpenSharedTrialTiming } from '../ops/aws-sandbox/first-open-shared-trial-timing.mjs';
import { WEB_INSTALL_STACKS } from '../ops/aws-sandbox/first-open-web-install-candidate.mjs';
import { hash } from '../ops/temporary-idle/environment-cfn.mjs';
import { inputs as verifiedInputs } from '../outputs/t42-sandbox-release-rehearsal-20261127/verify-shared-trial-field-bindings.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const opensAtLocal = '2026-11-29T11:00:00-05:00';
const at = minute => new Date(Date.parse(opensAtLocal) + minute * 60_000).toISOString();
const proof = label => hash({ fixture: label });
const dbInstanceArn = `arn:aws:rds:ca-central-1:402010193138:db:${dbInstanceIdentifier}`;
const dbiResourceId = `db-${'B'.repeat(24)}`;
const albArn = 'arn:aws:elasticloadbalancing:ca-central-1:402010193138:loadbalancer/app/techlong-sandbox-shared-v1/1111111111111111';

function fixture() {
  const reviewBytes = Buffer.from(JSON.stringify({
    schema: 'techlong/t42-platform-trial-window-review/v1', state: 'PENDING_EXACT_TRIAL_APPROVAL',
    parentReviewSha256: 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5',
    platformOnlyReviewSha256, preflightReviewSha256: proof('preflight'),
    windowUtc: { opensAt: at(0), freezeAt: at(20), submitBy: at(50), closesAt: at(120) },
    opensAtLocal, recordedAtLocal: '2026-11-29T10:40:00-05:00', budgetUsd: 5,
    retentionMaxHoursAfterVerifiedExit: 24, installationAuthorized: false,
  }));
  const trialScopeSha256 = sha(reviewBytes);
  const trialTiming = bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256: trialScopeSha256 });
  const inputs = { ...verifiedInputs, trialScopeSha256, trialTiming, platformOnlyReviewSha256 };
  const [platform] = renderFirstOpenSharedInstallCandidate(inputs).stages;
  const stageReceipt = (stage, label, observedAt) => ({
    state: 'confirmed', stackStatus: 'UPDATE_COMPLETE', stackId: stage.stackId, trialScopeSha256,
    templateSha256: stage.templateSha256, readbackSha256: proof(label), observedAt,
    changeSetArn: `arn:aws:cloudformation:ca-central-1:402010193138:changeSet/test-${label}/11111111-2222-3333-4444-555555555555`,
  });
  const platformApplied = stageReceipt(platform, 'applied', at(12));
  const original = Buffer.from(inputs.basis.cell);
  const cellTemplateSha256 = hash(JSON.parse(original));
  const cell = { state: 'confirmed-original', stackStatus: 'UPDATE_COMPLETE', stackId: WEB_INSTALL_STACKS.cell,
    originalSha256: sha(original), pendingChangeSets: 0, applyOutcome: 'not-attempted', trialScopeSha256,
    applyAttemptReadbackSha256: proof('no-cell-attempt'), readbackSha256: proof('cell'), observedAt: at(23) };
  const identity = { dbInstanceIdentifier, dbInstanceArn, dbiResourceId };
  const rdsOwnership = { ...identity, trialScopeSha256, logicalId: 'FirstOpenPostgresDatabase', ownerStackId: platform.stackId,
    installChangeSetArn: platformApplied.changeSetArn, installReadbackSha256: platformApplied.readbackSha256,
    createdByTrial: true, nameAbsentBeforeTrial: true, observedAt: at(13), readbackSha256: proof('ownership') };
  const resources = { ...identity, trialScopeSha256, rdsOwnership, albArn, observedAt: at(16), readbackSha256: proof('resources') };
  const retainedSource = { trialScopeSha256, dbiResourceId, observedAt: at(18), readbackSha256: proof('retained-source') };
  const drained = { platformTemplateSha256: platform.templateSha256, cellTemplateSha256, newApprovalsBlocked: true,
    temporaryIngressAbsent: false, childrenRemaining: 0, ambiguitiesRemaining: 0, inFlightOperations: 0, activeConsumers: 0,
    openDbConnections: 0, readbackSha256: proof('drained'), exitStartedAt: at(20), observedAt: at(22) };
  const checkedExportNames = Object.keys(platform.differences.outputs)
    .flatMap(name => platform.template.Outputs[name]?.Export?.Name ?? []);
  const exportsUnused = { cellTemplateSha256, cellOriginalReadbackSha256: cell.readbackSha256,
    platformTemplateSha256: platform.templateSha256, activeImports: 0, complete: true, checkedExportNames,
    checkedExports: checkedExportNames.map(exportName => ({ exportName, activeImports: 0, complete: true, readbackSha256: proof(exportName) })),
    readbackSha256: proof('exports'), observedAt: at(26) };
  const available = (previous, deletionProtection, observedAt) => ({
    ...identity, status: 'available', deletionProtection, syntheticOnly: true, activeConsumers: 0, openDbConnections: 0,
    sourceBindingSha256: retainedSource.readbackSha256, ownershipReadbackSha256: rdsOwnership.readbackSha256,
    afterReadbackSha256: previous.readbackSha256, readbackSha256: proof(observedAt), observedAt,
  });
  const attempt = (step, after, observedAt) => ({
    step, outcome: 'not-attempted', afterReadbackSha256: after.readbackSha256, readbackSha256: proof(step), observedAt,
  });
  const rdsAvailable = available(exportsUnused, true, at(27));
  const request = { inputs, trialScopeSha256, trialTiming, actual: { platform: platformApplied, cell, resources },
    manualRdsHandoff: true, retainedSource, drained, exportsUnused, rdsAvailable, observedAt: at(27),
    nextAttempt: attempt('platformDetachDisarm', rdsAvailable, at(27)) };
  const cloudShellWithdrawn = { trialScopeSha256, observedAt: at(36), environmentAbsent: true, eniAbsent: true,
    targetIngressAbsent: true, sourceGroupAbsent: true, dbArn: dbInstanceArn, dbiResourceId,
    withdrawalSha256: proof('withdrawn'), sourceBindingSha256: retainedSource.readbackSha256 };
  return { request, available, attempt, stageReceipt, cloudShellWithdrawn };
}

function assertBlocked(request, status) {
  const result = retire(request);
  assert.equal(result.status, status);
  assert.deepEqual(result.stages, []);
}

test('manual disarm requires the exact retained source and is unavailable for legacy trials', () => {
  const { request, cloudShellWithdrawn } = fixture();
  assert.equal(retire(request).status, 'REVIEW_TRIAL_PLATFORM_DETACH_DISARM');
  assertBlocked({ manualRdsHandoff: true }, 'STOP_TRIAL_SCOPE');
  assertBlocked({ ...request, manualRdsHandoff: false }, 'WAIT_HOLD_AND_DRAIN');
  assertBlocked({ ...request, retainedSource: undefined }, 'WAIT_TRIAL_RETAINED_CLOUDSHELL');
  assertBlocked({ ...request, retainedSource: { ...request.retainedSource, trialScopeSha256: proof('other-window') } },
    'WAIT_TRIAL_RETAINED_CLOUDSHELL');
  assertBlocked({ ...request, rdsAvailable: { ...request.rdsAvailable, sourceBindingSha256: proof('wrong-source') } },
    'WAIT_TRIAL_RETAINED_CLOUDSHELL');
  assertBlocked({ ...request, cloudShellWithdrawn: { ...cloudShellWithdrawn, observedAt: at(26) } },
    'WAIT_TRIAL_RETAINED_CLOUDSHELL');
  assertBlocked({ ...request, observedAt: at(50) }, 'STOP_TRIAL_EXIT_RESERVE_EXHAUSTED');
});

test('manual retirement holds for the same second observation and full withdrawal in order', () => {
  const { request, available, attempt, stageReceipt, cloudShellWithdrawn } = fixture();
  const [detach] = retire(request).stages;
  const platformDetached = { ...stageReceipt(detach, 'detach', at(33)), startedAt: at(28),
    afterReadbackSha256: request.rdsAvailable.readbackSha256 };
  const detached = { ...request, platformDetached, observedAt: at(37) };
  assertBlocked(detached, 'WAIT_TRIAL_RDS_DISARM_READBACK');
  const rdsDisarmed = available(platformDetached, false, at(34));
  assertBlocked({ ...detached, rdsDisarmed: { ...rdsDisarmed, sourceBindingSha256: proof('wrong-source') } },
    'WAIT_TRIAL_RDS_DISARM_READBACK');
  assertBlocked({ ...detached, rdsDisarmed }, 'WAIT_TRIAL_CLOUDSHELL_WITHDRAWAL');
  const reviewed = { ...detached, rdsDisarmed, cloudShellWithdrawn,
    drained: { ...request.drained, temporaryIngressAbsent: true, cloudShellWithdrawalSha256: cloudShellWithdrawn.withdrawalSha256 },
    nextAttempt: attempt('platformRetirement', rdsDisarmed, at(37)) };
  assertBlocked({ ...reviewed, cloudShellWithdrawn: { ...cloudShellWithdrawn, observedAt: at(33) } },
    'WAIT_TRIAL_CLOUDSHELL_WITHDRAWAL');
  assertBlocked({ ...reviewed, cloudShellWithdrawn: { ...cloudShellWithdrawn, sourceBindingSha256: proof('wrong-source') } },
    'WAIT_TRIAL_CLOUDSHELL_WITHDRAWAL');
  assertBlocked({ ...reviewed, nextAttempt: attempt('platformRetirement', rdsDisarmed, at(35)) },
    'WAIT_TRIAL_MUTATION_READBACK');
  const plan = retire(reviewed);
  assert.equal(plan.status, 'REVIEW_TRIAL_DIRECT_RETIREMENT');
  assertBlocked({ ...reviewed, platformWithdrawn: { ...stageReceipt(plan.stages[0], 'retire', at(42)),
    afterReadbackSha256: rdsDisarmed.readbackSha256, startedAt: at(35), albArn, albAbsent: true,
    remainingPublicIpv4: 0, cloudShellAbsent: true, cloudShellWithdrawalSha256: cloudShellWithdrawn.withdrawalSha256 },
  observedAt: at(42) }, 'STOP_TRIAL_EDGE_RELEASE_UNCONFIRMED');
});
