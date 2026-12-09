import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  buildFirstOpenTrialResidueChangeSetRequests, confirmFirstOpenTrialChangeSetCreate, projectFirstOpenTrialStack,
  verifyFirstOpenTrialChangeSetAfterExecute, verifyFirstOpenTrialChangeSetBeforeExecute,
} from './first-open-shared-trial-changeset.mjs';
import {
  assertFirstOpenSharedTrialProfileIdentity, createFirstOpenSharedTrialProfileCli, readFirstOpenSharedTrialProfileSession,
} from './first-open-shared-trial-profile-cli.mjs';
import { readFirstOpenSharedTrialDeviceClock } from './first-open-shared-trial-preflight.mjs';
import { projectFirstOpenSharedTrialRetentionReadback } from './first-open-shared-trial-retention-readback.mjs';
import {
  fuseFirstOpenSharedTrialRetentionRecoveryReadback, getFirstOpenSharedTrialRetentionRecoveryContinuation,
} from './first-open-shared-trial-retention-recovery-readback.mjs';

const evidence = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const prefix = 'nov30-on-demand-console-confirmed-field.retention-disposition.';
const recoveryPrefix = prefix + 'preflight-recovery.';
const finalPrefix = prefix + 'preflight-final.';
const trial = 'trial-20261130-1153.';
const reviewSha256 = 'cf268b32244742feeb6d5575b7de081d179e2a683cb0b86b9b62518256b78df0';
const recoverySha256 = '0b890419404c7a41a1d7c706f95701f51c2d3e580bad2df85835dda25ff523ad';
const finalSha256 = '35b452afd5f93455d31d7ed33043c843f67ba3a3de17df4233d38a6f4373aff6';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const shape = value => digest(JSON.stringify(value ?? null));
const read = name => readFileSync(new URL(name, evidence));
const iso = () => new Date().toISOString();
const serviceAction = value => value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase();
const writes = new Set(['CreateChangeSet', 'ExecuteChangeSet']);
const retainBlindBand = { refreshMs: 300_000, headroomMs: 360_000 };

function need(condition, detail) {
  if (!condition) throw Error('T42_RETENTION_DISPOSITION_' + detail);
}

function checked({ file, sha256 }) {
  const bytes = read(file);
  need(digest(bytes) === sha256, 'ARTIFACT_DIGEST');
  return bytes;
}

function receipts(outputPrefix) {
  return {
    record(suffix, value) {
      writeFileSync(new URL(outputPrefix + suffix + '.json', evidence), JSON.stringify(value, null, 2) + '\n', {
        flag: 'wx', mode: 0o600, flush: true,
      });
    },
    journal(event) {
      const line = JSON.stringify({ atUtc: iso(), ...event }) + '\n';
      appendFileSync(new URL(outputPrefix + 'events.ndjson', evidence), line, { mode: 0o600, flush: true });
      if (event.state) process.stdout.write(line);
    },
  };
}

function confirmedPriorRun(review, recovery) {
  const files = new Map(recovery.evidence.map(proof => [proof.file, checked(proof)]));
  const readPrior = suffix => JSON.parse(files.get(prefix + suffix));
  const priorApprovalBytes = files.get(prefix + 'approved.json');
  const priorApproval = readPrior('approved.json');
  const attempt = readPrior('attempt.json');
  const result = readPrior('result.json');
  const preflight = readPrior('preflight.json');
  const storage = readPrior('storageMetadata.json');
  const oldEvents = files.get(prefix + 'events.ndjson').toString('utf8').trim().split('\n').map(JSON.parse);
  const requested = oldEvents.filter(event => event.event === 'request');
  const expected = [...review.requests.identities, ...review.requests.storageMetadata.reads, ...review.requests.preflight];
  const permitted = recovery.reuse.independentPassedPreflightRows;
  const rehydrated = recovery.reuse.rehydratePredecessor;
  const requiredStorage = recovery.reuse.priorStorageAbsenceRows;
  const approvedPriorSha = digest(priorApprovalBytes);
  const matchesResult = entry => entry.reviewSha256 === reviewSha256 &&
    (entry.approvalSha256 === undefined || entry.approvalSha256 === approvedPriorSha);
  need(files.size === 7 && digest(files.get(prefix + 'pending.json')) === reviewSha256 &&
    priorApproval.reviewSha256 === reviewSha256 && matchesResult(attempt) && matchesResult(result) &&
    matchesResult(preflight) && matchesResult(storage) && attempt.state === 'CLAIMED_RETENTION_DISPOSITION' &&
    result.stop === 'T42_RETENTION_DISPOSITION_PREFLIGHT_BLOCKED' && result.state === 'APPROVED_LOCAL_INPUTS' &&
    isDeepStrictEqual(result.usage, { reads: 24, creates: 0, executes: 0, uncertain: false }) &&
    requested.length === 24 && expected.length === 24 && requested.every((event, i) =>
      event.id === expected[i].id && event.action === expected[i].action && event.attempt === 1 &&
      event.requestSha256 === shape(expected[i].input) &&
      oldEvents.filter(other => other.id === event.id && ['response', 'request-error'].includes(other.event)).length === 1) &&
    isDeepStrictEqual(preflight.proofs.filter(fact => fact.accepted).map(fact => fact.id).sort(), [...permitted, ...rehydrated].sort()) &&
    isDeepStrictEqual(preflight.proofs.filter(fact => !fact.accepted), recovery.sourceBlockers) &&
    isDeepStrictEqual(storage.proofs.map(fact => fact.id), requiredStorage) &&
    storage.proofs.every(row => row.accepted && row.fact.status === 'ABSENT') &&
    review.requests.stages.every(stage => [stage.create.id, stage.execute.id].every(id =>
      !existsSync(new URL(prefix + id + '.attempt.json', evidence)))), 'PRIOR_RUN_RECEIPTS');
  need(recovery.trialScopeSha256 === review.trialScopeSha256 && recovery.stackId === review.stackId &&
    recovery.bounds.priorReads === result.usage.reads && recovery.bounds.maxTotalReadsIncludingPrior === review.requests.maxReads &&
    recovery.bounds.maxAdditionalReads === review.requests.maxReads - result.usage.reads &&
    recovery.bounds.stopBeforeUtc === review.time.stopBeforeUtc &&
    isDeepStrictEqual(recovery.inheritedPending.sameTwoStages, review.requests.stages) &&
    isDeepStrictEqual(recovery.inheritedPending.sameTemplatesAndPhysicalIds, review.facts.retained) &&
    isDeepStrictEqual(recovery.inheritedPending.independentPhysicalAbsence, review.requests.physicalAbsence), 'PRIOR_AUTHORITY_BINDING');
  return { priorApprovalBytes, usage: result.usage,
    newPredecessor: recovery.requestAdditions.predecessorReads,
    priorFacts: new Map(preflight.proofs.filter(fact => fact.accepted).map(fact => [fact.id, fact.fact])) };
}

function finalReadPlan(review, previous, history, final, authorization) {
  const files = new Map(final.evidence.map(proof => [proof.file, checked(proof)]));
  const fromPrior = suffix => JSON.parse(files.get(recoveryPrefix + suffix));
  const lastReviewBytes = files.get(recoveryPrefix + 'pending.json');
  const lastApprovalBytes = files.get(recoveryPrefix + 'approved.json');
  const lastApprovalSha = digest(lastApprovalBytes);
  const lastApproval = fromPrior('approved.json');
  const attempt = fromPrior('attempt.json');
  const result = fromPrior('result.json');
  const priorSupplement = fromPrior('supplementalPreflight.json');
  const stack = fromPrior('rehydratedPredecessor.json');
  const events = files.get(recoveryPrefix + 'events.ndjson').toString('utf8').trim().split('\n').map(JSON.parse);
  const requests = events.filter(event => event.event === 'request');
  const successful = priorSupplement.facts.filter(row => row.status === 'CONFIRMED').map(row => row.id);
  const blocked = priorSupplement.facts.filter(row => row.status === 'BLOCKED').map(row => row.id);
  const inherited = final.onlyPreviouslyApprovedActions;
  const limits = final.limits;
  const bound = row => row.reviewSha256 === recoverySha256 && (row.approvalSha256 === undefined || row.approvalSha256 === lastApprovalSha);
  need(files.size === 14 && digest(files.get(prefix + 'pending.json')) === reviewSha256 && digest(lastReviewBytes) === recoverySha256 &&
    lastApproval.state === 'USER_APPROVED_EXACT_RETENTION_PREFLIGHT_RECOVERY' && lastApproval.reviewSha256 === recoverySha256 &&
    lastApproval.parentReviewSha256 === reviewSha256 && lastApproval.priorApprovalSha256 === digest(history.priorApprovalBytes) &&
    authorization.priorRecoveryReviewSha256 === recoverySha256 && authorization.priorRecoveryApprovalSha256 === lastApprovalSha &&
    [attempt, result, priorSupplement, stack].every(bound) && attempt.state === 'CLAIMED_RETENTION_PREFLIGHT_RECOVERY' &&
    result.state === 'APPROVED_LOCAL_INPUTS' && result.stop === 'T42_RETENTION_DISPOSITION_RECOVERY_PREFLIGHT_BLOCKED' &&
    isDeepStrictEqual(result.usage, { reads: 38, creates: 0, executes: 0, uncertain: false }) &&
    requests.length === 14 && requests.filter(row => row.action === 'GetCallerIdentity').length === 1 &&
    requests.every(row => !writes.has(row.action)) &&
    isDeepStrictEqual(result.preflightBlocking, blocked) &&
    isDeepStrictEqual(blocked, ['recovery-security-group-vpc-associations', 'recovery-permission-ec2-DeleteSecurityGroup',
      'recovery-permission-ec2-DeleteSubnet']) &&
    isDeepStrictEqual(successful, final.restore.reuseSecondPreflight) && successful.length === 6 &&
    stack.proofs.length === 3 && stack.proofs.every((row, i) => {
      const key = previous.reuse.rehydratePredecessor[i];
      return row.id === 'recovery-' + key && row.accepted === true && isDeepStrictEqual(row.fact, history.priorFacts.get(key));
    }) && [prefix, recoveryPrefix].every(stem => review.requests.stages.every(stage =>
      [stage.create.id, stage.execute.id].every(id => !existsSync(new URL(stem + id + '.attempt.json', evidence))))), 'FINAL_PRIOR_RUN_RECEIPTS');

  const earlierRequest = new Map([
    previous.requestAdditions.identity, ...previous.requestAdditions.predecessorReads,
    ...previous.requestAdditions.blockedReads, ...previous.requestAdditions.permissionReads,
  ].map(row => [row.id, row]));
  need(requests.every(row => {
    const selected = earlierRequest.get(row.id);
    return selected && row.action === selected.action && row.requestSha256 === shape(selected.input) &&
      events.some(event => event.id === row.id && event.attempt === row.attempt && ['response', 'request-error'].includes(event.event));
  }), 'FINAL_PRIOR_REQUESTS');

  const requestCaps = group => group.reduce((sum, row) => sum + row.max + (row.conditionalContinuation?.maximum ?? 0), 0);
  const supplemental = [final.supplemental.association, ...final.supplemental.iam];
  const initialMax = requestCaps([final.restore.identity, ...final.restore.freshPredecessor, ...supplemental]);
  const afterArmMax = requestCaps(inherited.afterArm);
  const total = result.usage.reads + initialMax + afterArmMax + requestCaps(review.requests.physicalAbsence) +
    requestCaps(review.requests.failureDiagnostic) + requestCaps(review.requests.stages.flatMap(stage => stage.read));
  need(final.trialScopeSha256 === review.trialScopeSha256 && final.stackId === review.stackId &&
    final.time.stopBeforeUtc === review.time.stopBeforeUtc &&
    final.time.earliestReusableEvidenceExpiresUtc === previous.reuse.earliestReusedReadExpiresUtc &&
    isDeepStrictEqual(final.restore.reuseInitial, previous.reuse.independentPassedPreflightRows) &&
    isDeepStrictEqual(final.restore.reuseStorage, previous.reuse.priorStorageAbsenceRows) &&
    isDeepStrictEqual(inherited.stages, review.requests.stages) && isDeepStrictEqual(inherited.exactPhysicalIds, review.facts.retained) &&
    isDeepStrictEqual(inherited.independentPhysicalAbsence, review.requests.physicalAbsence) &&
    isDeepStrictEqual(inherited.failureDiagnostic, review.requests.failureDiagnostic) &&
    initialMax === 15 && afterArmMax === 19 && total === 117 && limits.maxTotalReads === total &&
    limits.priorReads === result.usage.reads && limits.maxAdditionalReads === total - limits.priorReads &&
    limits.maxTotalSignedRequests === total + 4 && limits.priorIdentityReads === 2 &&
    limits.maxTotalIdentityCalls === limits.priorIdentityReads + final.restore.identity.max &&
    limits.maxTotalCreates === review.requests.maxCreateChangeSets && limits.maxTotalExecutes === review.requests.maxExecuteChangeSets,
  'FINAL_APPROVAL_BINDING');
  return {
    history: { ...history, usage: result.usage, newPredecessor: final.restore.freshPredecessor },
    readPlan: { ...previous,
      requestAdditions: { identity: final.restore.identity, blockedReads: [final.supplemental.association], permissionReads: final.supplemental.iam,
        localPreflightAdditionalMax: initialMax },
      inheritedPending: { afterArm: inherited.afterArm,
        minimumReadReserve: { beforeArmCreate: inherited.minimumReadsBeforeArmCreate, beforeArmExecute: inherited.minimumReadsBeforeArmExecute } },
    },
  };
}

function approvedContext(approvalPath) {
  const reviewBytes = checked({ file: prefix + 'pending.json', sha256: reviewSha256 });
  const review = JSON.parse(reviewBytes);
  const suppliedApprovalBytes = readFileSync(approvalPath);
  const supplied = JSON.parse(suppliedApprovalBytes);
  const final = supplied.schema === 'techlong/t42-platform-only-retention-preflight-final-approval/v1'
    ? JSON.parse(checked({ file: finalPrefix + 'pending.json', sha256: finalSha256 })) : undefined;
  const priorRecovery = (final || supplied.schema === 'techlong/t42-platform-only-retention-preflight-recovery-approval/v1')
    ? JSON.parse(checked({ file: recoveryPrefix + 'pending.json', sha256: recoverySha256 })) : undefined;
  const priorHistory = priorRecovery && confirmedPriorRun(review, priorRecovery);
  const finalExecution = final && finalReadPlan(review, priorRecovery, priorHistory, final, supplied);
  const recovery = finalExecution?.readPlan ?? priorRecovery;
  const history = finalExecution?.history ?? priorHistory;
  const activeReviewSha256 = final ? finalSha256 : recovery ? recoverySha256 : reviewSha256;
  const maxReads = final?.limits.maxTotalReads ?? review.requests.maxReads;
  const approvalBytes = history?.priorApprovalBytes ?? suppliedApprovalBytes;
  const approval = JSON.parse(approvalBytes);
  const deviceTime = readFirstOpenSharedTrialDeviceClock();
  const retentionDeadline = Date.parse(review.time.stopBeforeUtc);
  const deadline = recovery ? Math.min(retentionDeadline, Date.parse(recovery.reuse.earliestReusedReadExpiresUtc)) : retentionDeadline;
  const approvedAt = Date.parse(approval.recordedAtLocal);
  need(approval.schema === 'techlong/t42-platform-only-retention-disposition-approval/v1' &&
    approval.state === 'USER_APPROVED_EXACT_RETENTION_DISPOSITION' && approval.reviewSha256 === reviewSha256 &&
    approval.trialScopeSha256 === review.trialScopeSha256 && approval.stopBeforeUtc === review.time.stopBeforeUtc &&
    isDeepStrictEqual(approval.conditionalChangeSets, ['arm', 'cleanup']) && isDeepStrictEqual(approval.excluded, review.excluded) &&
    deviceTime.slice(-6) === review.time.stopBeforeDeviceLocal.slice(-6) &&
    approvedAt >= Date.parse(review.recordedAtLocal) && approvedAt <= Date.parse(deviceTime) &&
    Date.parse(deviceTime) < deadline && Date.parse(review.time.stopBeforeDeviceLocal) === retentionDeadline, 'APPROVAL_OR_CLOCK');
  if (recovery) {
    const recoveryApprovalTime = Date.parse(supplied.recordedAtLocal);
    need(supplied.state === (final ? 'USER_APPROVED_EXACT_RETENTION_FINAL_PREFLIGHT' : 'USER_APPROVED_EXACT_RETENTION_PREFLIGHT_RECOVERY') &&
      supplied.reviewSha256 === activeReviewSha256 && supplied.parentReviewSha256 === reviewSha256 &&
      (final || supplied.priorApprovalSha256 === digest(approvalBytes)) &&
      supplied.trialScopeSha256 === review.trialScopeSha256 && supplied.stopBeforeUtc === review.time.stopBeforeUtc &&
      supplied.maxTotalReads === maxReads && isDeepStrictEqual(supplied.conditionalChangeSets, ['arm', 'cleanup']) &&
      isDeepStrictEqual(supplied.excluded, review.excluded) && isDeepStrictEqual(final?.exclusions ?? recovery.excludes, review.excluded) &&
      recoveryApprovalTime >= Date.parse(final?.recordedAtLocal ?? recovery.recordedAtLocal) && recoveryApprovalTime <= Date.parse(deviceTime) &&
      supplied.recordedAtLocal.slice(-6) === deviceTime.slice(-6), 'RECOVERY_APPROVAL');
  }

  const evidenceByName = new Map(review.facts.priorEvidence.map(proof => [proof.file, checked(proof)]));
  const stored = name => JSON.parse(evidenceByName.get(name));
  const retire = stored(trial + 'retire.readback.json');
  const prior = stored(trial + 'fee-stop.json');
  const attempt = JSON.parse(read(trial + 'attempt.json'));
  const preflight = JSON.parse(checked({ file: 'preflight-20261130T165300000Z.result.json', sha256: attempt.preflightReadbackSha256 }));
  const stackBaseline = preflight.rows.find(row => row.key === 'platformStack' && row.passed === true)?.evidence;
  need(prior.feeStop?.status === 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE' &&
    prior.feeStop.durableRetentionDeadline === review.time.stopBeforeUtc &&
    prior.feeStop.trialScopeSha256 === retire.trialScopeSha256 && retire.trialScopeSha256 === review.trialScopeSha256 &&
    retire.stackId === review.stackId && retire.stackStatus === 'UPDATE_COMPLETE' && stackBaseline?.stackId === review.stackId &&
    review.facts.retained.length === 10 && review.facts.retained.every(row =>
      isDeepStrictEqual(retire.bindings[row.logicalId], { type: row.type, physicalId: row.physicalId })), 'RETIRED_BINDING');
  const stages = review.requests.stages;
  const templates = new Map(stages.map(stage => [stage.id, checked(stage.template)]));
  const retiredTemplateBytes = checked(stages[0].predecessor);
  need(stages[0].predecessor.sha256 === retire.templateSha256 &&
    stages[1].predecessor.sha256 === stages[0].template.sha256, 'TEMPLATE_CHAIN');
  return { review, reviewBytes, recovery, final, recoveryManifest: final ?? recovery, history,
    approvalSha256: digest(suppliedApprovalBytes), deviceTime, deadline, retire, activeReviewSha256, maxReads,
    ...receipts(final ? finalPrefix : recovery ? recoveryPrefix : prefix),
    retiredTemplateBytes, templates, stackBaseline };
}

function requestFor(row, bindings = {}) {
  const parameters = structuredClone(row.input);
  if (bindings.continuation) {
    const { parameter, value } = bindings.continuation;
    need(row.conditionalContinuation?.parameter === parameter && typeof value === 'string' && value.length > 0 &&
      !Object.hasOwn(parameters, parameter), 'CURSOR_SCOPE');
    parameters[parameter] = value;
  }
  if (typeof parameters.ChangeSetName === 'string' && parameters.ChangeSetName.startsWith('exact-arn-acknowledged-for-')) {
    const name = parameters.ChangeSetName.slice('exact-arn-acknowledged-for-'.length);
    need(typeof bindings.arn === 'string' &&
      new RegExp('^arn:aws:cloudformation:ca-central-1:402010193138:changeSet/' + name + '/[0-9a-f-]{36}$').test(bindings.arn),
    'CHANGE_SET_ACK');
    parameters.ChangeSetName = bindings.arn;
  }
  if (row.action === 'CreateChangeSet') {
    need(typeof bindings.template === 'string' && Array.isArray(bindings.tags), 'MISSING_CREATE_BINDINGS');
    parameters.TemplateBody = bindings.template;
    parameters.Tags = bindings.tags;
  }
  return parameters;
}

function completeStack(response, stackId) {
  need(response?.NextToken == null && response?.Stacks?.length === 1 && response.Stacks[0].StackId === stackId, 'STACK_RESPONSE');
  return response.Stacks[0];
}

function terminalStack(stack) {
  need(stack.StackStatus === 'UPDATE_COMPLETE' &&
    !/fail|unable|could not|not delete|skipp/i.test(stack.StackStatusReason ?? ''), 'STACK_TERMINAL_STATE');
}

const isSafeCode = value => typeof value === 'string' && /^[A-Za-z0-9_]{1,160}$/.test(value);
const errorCode = error => isSafeCode(error?.message) ? error.message : 'T42_RETENTION_DISPOSITION_UNEXPECTED';

function createDispatch(context, call) {
  const { review, recovery, deadline, history, record, journal, maxReads } = context;
  const rows = review.requests;
  const identity = recovery?.requestAdditions.identity ?? rows.identities[0];
  const initialReads = recovery
    ? [identity, ...history.newPredecessor, ...recovery.requestAdditions.blockedReads, ...recovery.requestAdditions.permissionReads]
    : [identity, ...rows.preflight, ...rows.storageMetadata.reads];
  const initialSet = new Set(initialReads);
  const registered = new Set([...initialReads, ...(recovery?.inheritedPending.afterArm ?? rows.afterArmDependencyRecheck),
    ...rows.physicalAbsence, ...rows.failureDiagnostic, ...rows.stages.flatMap(stage => [stage.create, stage.execute, ...stage.read])]);
  const counts = new Map();
  const recent = new Map();
  const usage = history ? { ...history.usage } : { reads: 0, creates: 0, executes: 0, uncertain: false };
  let supplementalInitialReads = 0;
  let initialOpen = true;
  let generation;
  let identityRejected = false;
  let lastTime = Date.parse(context.deviceTime);

  function onTime() {
    const time = Date.now();
    need(time >= lastTime && time < deadline, 'DEADLINE_OR_CLOCK_REGRESSION');
    lastTime = time;
    return time;
  }

  function snapshot() {
    const session = readFirstOpenSharedTrialProfileSession();
    need(session.refreshPresent && typeof session.generation === 'string' && Number.isFinite(session.expiresAt), 'PROFILE_SESSION');
    return session;
  }

  function dispatch(row, parameters, continuation) {
    const time = onTime();
    const used = counts.get(row.id) ?? 0;
    const extra = row.conditionalContinuation?.maximum ?? 0;
    need(registered.has(row) &&
      (continuation ? used >= row.max && used < row.max + extra : used < row.max), 'REQUEST_LIMIT');
    need(!row.minimumIntervalSeconds || !used || time - recent.get(row.id) >= row.minimumIntervalSeconds * 1_000, 'POLL_INTERVAL');
    const key = row.action === 'CreateChangeSet' ? 'creates' : row.action === 'ExecuteChangeSet' ? 'executes' : 'reads';
    need(usage[key] < (key === 'reads' ? maxReads : key === 'creates' ? rows.maxCreateChangeSets : rows.maxExecuteChangeSets), 'AGGREGATE_LIMIT');
    if (recovery && initialOpen && initialSet.has(row)) {
      need(supplementalInitialReads < recovery.requestAdditions.localPreflightAdditionalMax, 'RECOVERY_PREFLIGHT_LIMIT');
      supplementalInitialReads++;
    }
    if (writes.has(row.action)) record(row.id + '.attempt', {
      reviewSha256: context.activeReviewSha256, approvalSha256: context.approvalSha256, action: row.action,
      phase: row.id, atUtc: iso(), requestSha256: shape(parameters),
    });
    counts.set(row.id, used + 1);
    recent.set(row.id, time);
    usage[key]++;
    journal({ event: 'request', id: row.id, action: row.action, attempt: used + 1,
      requestSha256: shape(continuation ? row.input : parameters), ...(continuation && { providerContinuation: true }) });
    try {
      const result = call({ service: row.service, action: serviceAction(row.action), parameters, deadlineMs: deadline });
      onTime();
      if (row.service !== 'sts') need(snapshot().generation === generation, 'IDENTITY_CHANGED_DURING_REQUEST');
      journal({ event: 'response', id: row.id, attempt: used + 1,
        ...(row.conditionalContinuation ? { cursorPresent: Boolean(result?.[row.conditionalContinuation.parameter]),
          ...(row.action === 'DescribeSecurityGroupVpcAssociations' && Array.isArray(result.SecurityGroupVpcAssociations) &&
            { reportedAssociations: result.SecurityGroupVpcAssociations.length }) } :
          { responseSha256: shape(result) }) });
      return result;
    } catch (error) {
      if (writes.has(row.action)) usage.uncertain = true;
      journal({ event: 'request-error', id: row.id, attempt: used + 1, code: errorCode(error),
        ...(isSafeCode(error?.awsErrorCode) && { providerCode: error.awsErrorCode }) });
      throw error;
    }
  }

  async function ensureSession() {
    need(!identityRejected, 'PROFILE_IDENTITY_REJECTED');
    const time = onTime();
    let status = snapshot();
    if (generation === status.generation && status.expiresAt > time + retainBlindBand.headroomMs) return;
    if (status.expiresAt > time + retainBlindBand.refreshMs && status.expiresAt <= time + retainBlindBand.headroomMs) {
      const resumeAt = status.expiresAt - retainBlindBand.refreshMs + 5;
      need(resumeAt < deadline, 'RENEWAL_PAST_DEADLINE');
      await wait(Math.max(0, resumeAt - Date.now()));
      status = snapshot();
    }
    const previous = generation;
    try {
      assertFirstOpenSharedTrialProfileIdentity(dispatch(identity, requestFor(identity)));
      const renewed = snapshot();
      need(renewed.expiresAt > onTime() + retainBlindBand.headroomMs &&
        (previous === undefined || previous !== renewed.generation), 'PROFILE_RENEWAL_UNCONFIRMED');
      generation = renewed.generation;
      journal({ event: 'identity-bound', state: 'IDENTITY_CONFIRMED', renewed: renewed.generation !== status.generation });
    } catch (error) {
      identityRejected = true;
      throw error;
    }
  }

  async function send(row, bindings) {
    await ensureSession();
    need(!usage.uncertain || row === rows.failureDiagnostic[0], 'WRITE_OUTCOME_UNKNOWN');
    return dispatch(row, requestFor(row, bindings), bindings?.continuation);
  }

  return { send, usage, ensureSession, closeInitialReads: () => { initialOpen = false; },
    remainingReads: () => maxReads - usage.reads, remainingIdentity: () => identity.max - (counts.get(identity.id) ?? 0) };
}

async function collect(context, send, phase, rows, expected) {
  const { record, journal } = context;
  const proofs = [];
  const responses = new Map();
  const rehydrating = phase === 'rehydratedPredecessor';
  for (const row of rows) {
    let response;
    let error;
    try { response = await send(row); }
    catch (failure) { error = failure; }
    try {
      const id = rehydrating ? row.id.replace(/^(?:recovery|last)-/, '') : row.id;
      const fact = projectFirstOpenSharedTrialRetentionReadback({ manifest: context.review,
        phase: rehydrating ? 'preflight' : phase, id, response, error, expected });
      need(fact && typeof fact === 'object', 'MISSING_PROJECTION');
      if (rehydrating) need(isDeepStrictEqual(fact, context.history.priorFacts.get(id)), 'REHYDRATED_PREDECESSOR_DRIFT');
      proofs.push({ id: row.id, accepted: true, fact });
      responses.set(id, response);
    } catch (failure) {
      proofs.push({ id: row.id, accepted: false, code: errorCode(failure),
        ...(isSafeCode(error?.awsErrorCode) && { providerCode: error.awsErrorCode }) });
    }
  }
  const blocking = proofs.filter(fact => !fact.accepted).map(fact => fact.id);
  record(phase, { reviewSha256: context.activeReviewSha256, observedAt: iso(), proofs, blocking });
  journal({ step: phase, state: blocking.length ? 'READBACK_INCOMPLETE' : 'READBACK_VERIFIED', rows: proofs.length, blocking });
  return { blocking, responses };
}

async function collectRecovery(context, send, phase, rows) {
  const { recoveryManifest: manifest, record, journal, activeReviewSha256 } = context;
  const reads = {};
  for (const row of rows) {
    const pages = [];
    let error;
    try {
      let continuation;
      do {
        const bindings = { continuation };
        pages.push({ input: requestFor(row, bindings), response: await send(row, bindings) });
        continuation = row.conditionalContinuation
          ? getFirstOpenSharedTrialRetentionRecoveryContinuation({ manifest, phase, id: row.id, pages }) : null;
      } while (continuation);
    } catch (failure) { error = failure; }
    reads[row.id] = { pages, ...(error && { error }) };
  }
  const projections = fuseFirstOpenSharedTrialRetentionRecoveryReadback({ manifest, phase, reads });
  const facts = rows.map(row => projections[row.id]);
  need(facts.every(fact => fact?.status === 'CONFIRMED' || fact?.status === 'BLOCKED'), 'RECOVERY_PROJECTION');
  const blocking = facts.filter(fact => fact.status === 'BLOCKED').map(fact => fact.id);
  const label = phase === 'preflight' ? 'supplementalPreflight' : 'afterArmPagedDependencies';
  record(label, { reviewSha256: activeReviewSha256, observedAt: iso(), facts, blocking });
  journal({ step: label, state: blocking.length ? 'READBACK_INCOMPLETE' : 'READBACK_VERIFIED', rows: facts.length, blocking });
  return blocking;
}

function requireReadReserve(dispatch, count) {
  need(dispatch.remainingReads() >= count, 'INDEPENDENT_VERIFICATION_RESERVE');
}

function requireWriteReserve(context, dispatch, reads, stages) {
  requireReadReserve(dispatch, reads);
  const requiredDuration = (reads + 2 * stages) * 20_000 + stages * 60_000;
  need(Date.now() + requiredDuration < context.deadline, 'INDEPENDENT_VERIFICATION_TIME');
}

async function advance(context, dispatch, stage, baseline) {
  const { send, usage } = dispatch;
  const { recovery, record, journal } = context;
  const arm = stage.id === 'arm';
  const reserve = recovery?.inheritedPending.minimumReadReserve;
  const templateBytes = context.templates.get(stage.id);
  const plan = buildFirstOpenTrialResidueChangeSetRequests({
    reviewBytes: context.reviewBytes, phase: stage.id, templateBytes, baseline, approvalSha256: context.approvalSha256,
  });
  const bindings = { template: templateBytes.toString('utf8'), tags: baseline.stackTags };
  need(isDeepStrictEqual(plan.create, requestFor(stage.create, bindings)), 'CREATE_REQUEST_DRIFT');
  const [conflicts, preview, beforeTemplate, beforeStack, status, afterChangeSet, afterStack, afterTemplate, afterBindings] = stage.read;
  const sets = await send(conflicts);
  need(sets?.NextToken == null && Array.isArray(sets?.Summaries) && sets.Summaries.every(row => row.StackId === context.review.stackId &&
    (['FAILED', 'DELETE_COMPLETE'].includes(row.Status) || ['EXECUTE_COMPLETE', 'OBSOLETE'].includes(row.ExecutionStatus))), 'ACTIVE_CHANGE_SET');
  if (reserve) {
    await dispatch.ensureSession();
    requireWriteReserve(context, dispatch, arm ? reserve.beforeArmCreate : 15 + dispatch.remainingIdentity(), arm ? 2 : 1);
  }
  const createReply = await send(stage.create, bindings);
  let arn;
  try { arn = confirmFirstOpenTrialChangeSetCreate({ plan, response: createReply }); }
  catch (error) { usage.uncertain = true; throw error; }
  journal({ step: stage.id, state: 'CHANGE_SET_CREATED', arn });

  let description;
  for (let poll = 0; poll < preview.max; poll++) {
    if (poll) await wait(preview.minimumIntervalSeconds * 1_000 + 50);
    if (reserve) {
      await dispatch.ensureSession();
      requireReadReserve(dispatch, arm ? reserve.beforeArmExecute + 3 : 15 + dispatch.remainingIdentity());
    }
    description = await send(preview, { arn });
    need(description?.NextToken == null && description.ChangeSetId === arn && description.StackId === context.review.stackId &&
      description.ChangeSetName === plan.changeSetName, 'CHANGE_SET_IDENTITY');
    if (!['CREATE_PENDING', 'CREATE_IN_PROGRESS'].includes(description.Status)) break;
  }
  need(description.Status === 'CREATE_COMPLETE', 'CHANGE_SET_NOT_READY');
  const inline = await send(beforeTemplate, { arn });
  const current = await send(beforeStack);
  const execute = verifyFirstOpenTrialChangeSetBeforeExecute({ plan, changeSetArn: arn, describeChangeSet: description, getTemplate: inline, current });
  need(isDeepStrictEqual(execute, requestFor(stage.execute, { arn })), 'EXECUTE_REQUEST_DRIFT');
  if (reserve) {
    await dispatch.ensureSession();
    requireWriteReserve(context, dispatch, arm ? reserve.beforeArmExecute : 12 + dispatch.remainingIdentity(), arm ? 2 : 1);
  }
  const attemptedAt = iso();
  await send(stage.execute, { arn });
  journal({ step: stage.id, state: 'EXECUTE_ACKNOWLEDGED', arn });

  let observed;
  for (let poll = 0; poll < status.max; poll++) {
    await wait(status.minimumIntervalSeconds * 1_000 + 50);
    if (reserve) {
      await dispatch.ensureSession();
      requireReadReserve(dispatch, 6 + dispatch.remainingIdentity());
    }
    observed = completeStack(await send(status), context.review.stackId);
    if (!['UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS'].includes(observed.StackStatus)) break;
    journal({ step: stage.id, state: 'WAIT_STACK_UPDATE', stackStatus: observed.StackStatus });
  }
  terminalStack(observed);
  const verifiedChangeSet = await send(afterChangeSet, { arn });
  const verifiedStack = await send(afterStack);
  terminalStack(completeStack(verifiedStack, context.review.stackId));
  const confirmed = verifyFirstOpenTrialChangeSetAfterExecute({ plan, changeSetArn: arn, describeChangeSet: verifiedChangeSet,
    describeStacks: verifiedStack, getTemplate: await send(afterTemplate), listStackResources: await send(afterBindings), expectedSinceUtc: attemptedAt });
  record(stage.id + '.confirmed', { reviewSha256: context.activeReviewSha256, approvalSha256: context.approvalSha256,
    arn, stackId: confirmed.stackId,
    stackStatus: confirmed.stackStatus, templateSha256: confirmed.templateSha256, unchangedBindingsSha256: shape(confirmed.bindings),
    relatedTrialBindings: context.review.facts.retained.map(row => ({ logicalId: row.logicalId, binding: confirmed.bindings[row.logicalId] ?? null })),
    observedAt: iso() });
  journal({ step: stage.id, state: 'STACK_STAGE_CONFIRMED', arn, templateSha256: confirmed.templateSha256 });
  return confirmed;
}

function nativeCall(recovery, final) {
  return createFirstOpenSharedTrialProfileCli({
    configPath: fileURLToPath(new URL('profile-continuation.aws-config', evidence)),
    requestDirectory: fileURLToPath(evidence), preserveOriginalTemplate: true, requireFreshBuild: true,
    allowRetentionDispositionReads: true,
    allowRetentionRecoveryContinuation: Boolean(recovery),
    allowFinalRetentionAssociationPages: Boolean(final),
  });
}

async function executeRetention(approvalPath) {
  const context = approvedContext(approvalPath);
  const { review, recovery, final, history, retire, retiredTemplateBytes, templates, stackBaseline, record, journal } = context;
  const call = nativeCall(recovery, final);
  const dispatch = createDispatch(context, call);
  const rows = review.requests;
  const expected = { retiredTemplate: JSON.parse(retiredTemplateBytes), retiredBindings: retire.bindings, stackBaseline, retiredReceipt: retire };
  let checkpoint = 'APPROVED_LOCAL_INPUTS';
  let confirmedStages = 0;
  const result = { reviewSha256: context.activeReviewSha256, approvalSha256: context.approvalSha256, deadline: review.time.stopBeforeUtc,
    ...(recovery && { parentReviewSha256: reviewSha256, priorReads: history.usage.reads, maxReads: context.maxReads,
      evidenceUseBeforeUtc: new Date(context.deadline).toISOString() }) };
  const attemptState = final ? 'CLAIMED_RETENTION_PREFLIGHT_FINAL'
    : recovery ? 'CLAIMED_RETENTION_PREFLIGHT_RECOVERY' : 'CLAIMED_RETENTION_DISPOSITION';
  record('attempt', { ...result, state: attemptState,
    deviceTime: context.deviceTime });
  journal({ ...result, step: 'entry', state: checkpoint });
  try {
    await dispatch.ensureSession();
    let preflight;
    if (recovery) {
      result.reusedStorageAbsence = recovery.reuse.priorStorageAbsenceRows.length;
      result.reusedPreflight = recovery.reuse.independentPassedPreflightRows.length;
      if (final) result.reusedSecondPreflight = final.restore.reuseSecondPreflight.length;
      preflight = await collect(context, dispatch.send, 'rehydratedPredecessor', history.newPredecessor, expected);
      const supplementalRows = [
        ...recovery.requestAdditions.blockedReads, ...recovery.requestAdditions.permissionReads,
      ];
      const outstanding = await collectRecovery(context, dispatch.send, 'preflight', supplementalRows);
      result.preflightBlocking = [...preflight.blocking, ...outstanding];
      need(!outstanding.length, 'RECOVERY_PREFLIGHT_BLOCKED');
    } else {
      const storage = await collect(context, dispatch.send, 'storageMetadata', rows.storageMetadata.reads, expected);
      result.storageMetadataIncomplete = storage.blocking;
      preflight = await collect(context, dispatch.send, 'preflight', rows.preflight, expected);
    }
    need(!preflight.blocking.length, 'PREFLIGHT_BLOCKED');
    dispatch.closeInitialReads();
    const baseline = projectFirstOpenTrialStack({ stackId: review.stackId, expectedTemplateSha256: retire.templateSha256,
      expectedTemplateBody: retiredTemplateBytes, describeStacks: preflight.responses.get('platform-stack'),
      getTemplate: preflight.responses.get('platform-original'), listStackResources: preflight.responses.get('platform-bindings') });
    need(isDeepStrictEqual(baseline.bindings, retire.bindings) && baseline.tagsSha256 === stackBaseline.tagsSha256 &&
      Date.parse(baseline.lastUpdatedAt) >= Math.floor(Date.parse(retire.startedAt) / 1_000) * 1_000 &&
      Date.parse(baseline.lastUpdatedAt) <= Date.parse(retire.observedAt), 'PREDECESSOR_DRIFT');
    checkpoint = 'PREFLIGHT_VERIFIED';
    const armed = await advance(context, dispatch, rows.stages[0], baseline);
    confirmedStages++;
    checkpoint = 'DELETE_POLICY_VERIFIED';
    need(armed.templateSha256 === digest(templates.get('arm')), 'ARM_RECEIPT_BINDING');
    if (recovery) {
      const afterArmReads = final?.limits.additionalReadBreakdown.afterArmDependencies ?? 13;
      requireReadReserve(dispatch, afterArmReads + 16 + dispatch.remainingIdentity());
      const recheck = recovery.inheritedPending.afterArm;
      const fixed = await collect(context, dispatch.send, 'afterArmDependencyRecheck', recheck.filter(row => !row.conditionalContinuation), expected);
      const paged = await collectRecovery(context, dispatch.send, 'afterArm', recheck.filter(row => row.conditionalContinuation));
      result.afterArmBlocking = [...fixed.blocking, ...paged];
      need(!result.afterArmBlocking.length, 'DEPENDENCIES_CHANGED_AFTER_ARM');
      requireReadReserve(dispatch, 16 + dispatch.remainingIdentity());
    } else {
      const recheck = await collect(context, dispatch.send, 'afterArmDependencyRecheck', rows.afterArmDependencyRecheck, expected);
      need(!recheck.blocking.length, 'DEPENDENCIES_CHANGED_AFTER_ARM');
    }
    await advance(context, dispatch, rows.stages[1], armed);
    confirmedStages++;
    checkpoint = 'STACK_CLEANUP_VERIFIED';
    if (recovery) requireReadReserve(dispatch, 6 + dispatch.remainingIdentity());
    const absence = await collect(context, dispatch.send, 'physicalAbsence', rows.physicalAbsence, expected);
    result.physicalAbsenceIncomplete = absence.blocking;
    need(!absence.blocking.length, 'PHYSICAL_ABSENCE_UNCONFIRMED');
    checkpoint = 'TEN_PHYSICAL_RESOURCES_ABSENT';
  } catch (error) {
    result.stop = errorCode(error);
    if (dispatch.usage.executes > confirmedStages) {
      try {
        const response = await dispatch.send(rows.failureDiagnostic[0]);
        const statuses = (response?.StackEvents ?? []).filter(event =>
          review.facts.retained.some(row => row.logicalId === event.LogicalResourceId) &&
          Date.parse(event.Timestamp) >= Date.parse(context.deviceTime)).map(event =>
          ({ logicalId: event.LogicalResourceId, status: event.ResourceStatus, time: event.Timestamp }));
        record('diagnostic', { readbackSha256: shape(response), hasMore: Boolean(response?.NextToken), statuses });
      } catch (diagnosticError) { result.diagnosticStop = errorCode(diagnosticError); }
    }
  }
  record('result', { ...result, state: checkpoint, observedAt: iso(), usage: dispatch.usage });
  journal({ ...result, step: 'result', state: checkpoint, usage: dispatch.usage });
  return checkpoint === 'TEN_PHYSICAL_RESOURCES_ABSENT';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , approvalPath, mode] = process.argv;
    need(typeof approvalPath === 'string' && process.argv.length <= 4 && (mode === undefined || mode === '--check-local'), 'ENTRY_ARGUMENTS');
    if (mode === '--check-local') {
      const context = approvedContext(approvalPath);
      nativeCall(context.recovery, context.final);
      process.stdout.write(JSON.stringify({ state: 'LOCAL_INPUTS_VERIFIED', reviewSha256: context.activeReviewSha256,
        approvalSha256: context.approvalSha256, deviceTime: context.deviceTime, stopBeforeUtc: context.review.time.stopBeforeUtc,
        ...(context.history && { priorReads: context.history.usage.reads, maxReads: context.maxReads,
          evidenceUseBeforeUtc: new Date(context.deadline).toISOString() }),
        templates: context.templates.size }) + '\n');
    } else if (!await executeRetention(approvalPath)) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(errorCode(error) + '\n');
    process.exitCode = 1;
  }
}
