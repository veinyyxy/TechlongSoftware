import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { assertFirstOpenSharedTrialProfileIdentity } from './first-open-shared-trial-profile-cli.mjs';
import { firstOpenSharedTrialFreshPreflightHeadroomMs as headroom } from './first-open-shared-trial-profile-execution.mjs';
import { isFirstOpenRdsOnlySameNameScope } from './first-open-rds-only-same-name-scope.mjs';
import { isFirstOpenRdsOnlyFreshScope } from './first-open-rds-only-fresh-scope.mjs';
import { firstOpenRdsOnlyResumedPreflight } from './first-open-rds-only-fresh-preflight-checkpoint.mjs';
import { firstOpenRdsOnlyResumedSource } from './first-open-rds-only-fresh-source-checkpoint.mjs';
import { firstOpenRdsOnlyResumedForward } from './first-open-rds-only-fresh-forward-checkpoint.mjs';
import { firstOpenRdsOnlyResumedDrain } from './first-open-rds-only-fresh-drain-checkpoint.mjs';
import { projectFirstOpenRdsOnlySourceIngress } from './first-open-rds-only-source.mjs';
import { isFirstOpenRdsOnlyWithdrawalAuthority } from './first-open-rds-only-withdrawal-authority.mjs';
import { isFirstOpenRdsOnlyWithdrawalStatusContinuation } from './first-open-rds-only-withdrawal-availability-continuation.mjs';

const selectorSha256 = 'b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const placeholders = /@[A-Za-z0-9]+/g;
const terminalFields = ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'];
const complete = value => record(value) && (value.IsTruncated === undefined || value.IsTruncated === false) &&
  terminalFields.every(field => value[field] == null);
const pendingPreview = new Set(['CREATE_PENDING', 'CREATE_IN_PROGRESS']);
const pendingStack = new Set(['UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS']);
const drainWrites = new Set(['disarm-create', 'disarm-execute', 'target-revoke-ingress', 'source-delete', 'retire-create', 'retire-execute']);
const drainReads = new Set(['identity', 'rds-before-disarm', 'rds-after-disarm', 'rds-final', 'target-ingress',
  'source-eni-release', 'source-vpc-group-dependencies', 'source-specific-group']);

function need(condition, reason) {
  if (!condition) throw new Error(`T42_RDS_ONLY_NEXT_DISPATCH_${reason}`);
}

function mapValues(value, handleString) {
  if (typeof value === 'string') return handleString(value);
  if (Array.isArray(value)) return value.map(item => mapValues(item, handleString));
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapValues(item, handleString)]));
  return value;
}

function writeCutoff(key, window) {
  if (key.startsWith('forward-')) return window.paidForwardSubmitBy;
  if (['source-create', 'source-revoke-ipv4-default'].includes(key)) return window.sourceReadyBy;
  if (['source-permit-egress', 'target-permit-ingress'].includes(key)) return window.forwardFreezeBy;
  return window.retirementSubmitBy;
}

function cadence(row) {
  if (Number.isSafeInteger(row.minimumIntervalSeconds)) return row.minimumIntervalSeconds * 1_000;
  if (row.key.endsWith('-preview') || ['rds-forward', 'rds-before-disarm', 'rds-after-disarm'].includes(row.key)) return 30_000;
  if (row.key.endsWith('-execute-poll')) return row.key.startsWith('retire-') ? 120_000 : 60_000;
  return 0;
}

function readState(row, response, bindings, last) {
  if (!complete(response)) return 'UNKNOWN';
  if (row.key.endsWith('-preview')) return pendingPreview.has(response.Status) ? 'PENDING' : 'TERMINAL';
  if (row.key.endsWith('-execute-poll')) {
    const stack = response.Stacks?.length === 1 ? response.Stacks[0] : null;
    if (stack?.StackId !== row.parameters.StackName) return 'UNKNOWN';
    if (pendingStack.has(stack.StackStatus)) return 'PENDING';
    if (stack.StackStatus !== 'UPDATE_COMPLETE') return 'TERMINAL';
    const previousTime = last.get(row.key.replace('-execute-poll', '-pre-execute-stack'))?.lastUpdatedAt;
    const submitted = last.get(row.key.replace('-execute-poll', '-execute'))?.at;
    const updated = Date.parse(stack.LastUpdatedTime);
    if (![previousTime, submitted, updated].every(Number.isFinite) || updated < previousTime) return 'UNKNOWN';
    return updated > previousTime && updated >= Math.floor(submitted / 1000) * 1000 ? 'TERMINAL' : 'PENDING';
  }
  if (row.key === 'source-cloudshell-audit') return Array.isArray(response.Events) ? 'COMPLETE_PAGE' : 'UNKNOWN';
  if (row.key === 'source-eni-bound' || row.key === 'source-eni-release') {
    const items = response.NetworkInterfaces;
    if (!Array.isArray(items)) return 'UNKNOWN';
    if (items.length === 0) return 'EMPTY';
    return row.key === 'source-eni-release' && items.length === 1 && items[0]?.NetworkInterfaceId === bindings.get('sourceManagedEniId') &&
      ['available', 'in-use'].includes(items[0]?.Status) ? 'PRESENT' : 'UNKNOWN';
  }
  return 'READ';
}

/** One new-window dispatcher. Auth reserves, actual attempt claims and phase evidence have separate owners. */
export function createFirstOpenRdsOnlyNextDispatcher({ scope, callTransport, guard, attempt,
  gateWrite, gateRead = () => true, restorePreflight, restoreSource, restoreForward, restoreDrain, continuation, now = Date.now } = {}) {
  const withdrawal = isFirstOpenRdsOnlyWithdrawalAuthority(scope);
  const directDisposal = withdrawal && scope.manifest.disposalMode === 'SOURCE_FIRST_NO_SQL';
  const afterStatus = continuation !== undefined;
  need(!afterStatus || directDisposal && isFirstOpenRdsOnlyWithdrawalStatusContinuation(continuation, scope), 'WITHDRAWAL_CONTINUATION');
  const protectedReadOrdinal = afterStatus ? 4 : 3;
  const withdrawalReadMaximum = afterStatus ? 82 : 81;
  const selector = withdrawal ? scope.selectorManifest : scope?.manifest;
  const fresh = isFirstOpenRdsOnlyFreshScope(scope);
  const sameName = fresh || isFirstOpenRdsOnlySameNameScope(scope);
  need((sameName || withdrawal ? scope.selectorSha256 === selectorSha256 : scope?.scopeSha256 === selectorSha256 && scope.selectorSha256 === undefined) &&
    selector?.schema === 'techlong/t42-rds-only-next-source-field-review/v1' &&
    selector.directAws.readMaximum === 143 && selector.directAws.writeMaximum === 12 &&
    [callTransport, attempt, gateRead, gateWrite, now, guard?.assertCurrent].every(value => typeof value === 'function'), 'SCOPE');
  const serialized = JSON.stringify(selector, null, 2) + '\n';
  need(createHash('sha256').update(serialized).digest('hex') === selectorSha256, 'REVIEW_BYTES');
  const due = scope.window;
  need(Number.isSafeInteger(due?.openedAt) && (withdrawal || Object.entries(selector.timing.elapsedMinutes)
    .every(([key, minutes]) => due[key] === due.openedAt + minutes * 60_000)) &&
    scope.windowKey === new Date(due.openedAt).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-') &&
    now() >= due.openedAt && now() < due.independentStopBy, 'WINDOW');
  const reads = new Map(selector.directAws.reads.map(row => [row.key, row]));
  const writes = new Map(selector.directAws.mutations.map(row => [row.key, row]));
  const withdrawalReadRows = new Map(withdrawal ? scope.manifest.aws.reads.map(row => [row.key, row]) : []);
  const withdrawalWriteRows = new Map(withdrawal ? scope.manifest.aws.writes.map(row => [row.key, row]) : []);
  const readiness = new Map(fresh ? scope.authorityManifest.directAws.onlyAdd.map(row => [row.key, row]) : []);
  need(!fresh || readiness.size === 11 && [...readiness.keys()].every(key => !reads.has(key) && !writes.has(key)), 'READINESS_SCOPE');
  const rows = [...reads.values(), ...writes.values()];
  const allowedBindings = new Set();
  for (const row of rows) mapValues(row.parameters, value => {
    for (const token of value.matchAll(placeholders)) allowedBindings.add(token[0].slice(1));
    return value;
  });
  const bindings = new Map([['runUtcMinute', scope.windowKey]]);
  const previousSources = fresh ? scope.retiredSources : sameName ? [scope.priorSource, scope.additionalPreviousSource] : [];
  const counts = new Map();
  const last = new Map();
  const verified = new Set();
  const sourceReads = new Map();
  let readAttempts = 0;
  let readinessAttempts = 0;
  let writeAttempts = 0;
  let hasIdentity = false;
  let busy = false;
  let uncertainWrite = false;
  let drainIngressRule;
  let drainIngressPreviouslyAbsent = false;
  let drainIngressCleared = false;
  let drainSourceEniAbsent = false;
  let drainSourceDependenciesAbsent = false;
  let drainSourceGroupAbsent = false;
  const restoredKeys = new Set();
  const restoringDrain = restoreDrain !== undefined;
  const restoringForward = restoreForward !== undefined || restoringDrain;
  const restoringSource = restoreSource !== undefined || restoringForward;
  const drainMode = restoringDrain || withdrawal;
  if (withdrawal) {
    need(restorePreflight === undefined && !restoringSource && scope.history?.attempts.length === 63 &&
      scope.history.actualRequests.writes === 6 && scope.history.actualRequests.totalReads === 57 &&
      scope.manifest.aws.directReadMaximum === 81 && scope.manifest.aws.directWriteMaximum === 6 &&
      scope.manifest.aws.noRetries === true && scope.manifest.aws.noImplicitPages === true, 'WITHDRAWAL_CHECKPOINT');
    for (const { key, ordinal, attemptedAtUtc } of scope.history.attempts) {
      counts.set(key, ordinal);
      last.set(key, { at: Date.parse(attemptedAtUtc), state: 'READ', number: ordinal });
    }
    const check = (permissionRows, selectorRows) => [...permissionRows.values()].every(permission => {
      const row = selectorRows.get(permission.key);
      return row?.service === permission.service && row.action === permission.action &&
        permission.firstOrdinal === (counts.get(permission.key) ?? 0) + 1 &&
        permission.maximum > 0 && permission.firstOrdinal + permission.maximum - 1 <= row.max;
    });
    need(check(withdrawalReadRows, reads) && check(withdrawalWriteRows, writes) &&
      [...withdrawalReadRows.values()].reduce((sum, row) => sum + row.maximum, 0) === 81 &&
      [...withdrawalWriteRows.values()].reduce((sum, row) => sum + row.maximum, 0) === 6, 'WITHDRAWAL_LIMITS');
    bind(scope.history.bindings);
    hasIdentity = true;
    if (afterStatus) {
      const slot = withdrawalReadRows.get('rds-before-disarm');
      const priorEpoch = continuation.priorScopeSha256 !== undefined || continuation.priorWindowKey !== undefined;
      const claimScopeSha256 = priorEpoch ? continuation.priorScopeSha256 : scope.scopeSha256;
      const claimWindowKey = priorEpoch ? continuation.priorWindowKey : scope.windowKey;
      need(continuation.extraReadOrdinal === protectedReadOrdinal && continuation.attempts.length === 2 && slot?.firstOrdinal === 2 &&
        slot.maximum === 2 && continuation.status.identityConfirmed === true && continuation.status.status === 'available' &&
        continuation.status.deletionProtection === true && (!priorEpoch || claimScopeSha256 !== scope.scopeSha256 &&
          /^[0-9a-f]{64}$/.test(claimScopeSha256) && /^\d{8}-\d{4}$/.test(claimWindowKey) && claimWindowKey < scope.windowKey),
      'WITHDRAWAL_CONTINUATION');
      for (const row of continuation.attempts) {
        const at = Date.parse(row.attemptedAtUtc);
        need(row.scopeSha256 === claimScopeSha256 && (row.windowKey === undefined || row.windowKey === claimWindowKey) &&
          row.key === slot.key && row.ordinal === (counts.get(row.key) ?? 0) + 1 && row.isWrite === false &&
          at <= now() && (priorEpoch ? at < due.openedAt : at >= due.openedAt), 'WITHDRAWAL_CONTINUATION');
        counts.set(row.key, row.ordinal);
        last.set(row.key, { at, state: 'READ', number: row.ordinal });
        readAttempts++;
      }
      const statusObservedAt = Date.parse(continuation.status.observedAtUtc);
      need(last.get(slot.key).number === 3 && statusObservedAt >= last.get(slot.key).at && statusObservedAt <= now() &&
        (!priorEpoch || statusObservedAt < due.openedAt), 'WITHDRAWAL_CONTINUATION');
      withdrawalReadRows.set(slot.key, { ...slot, maximum: slot.maximum + 1 });
      verified.add(slot.key);
    }
  }
  if (restorePreflight !== undefined || restoringSource) {
    need([restorePreflight, restoreSource, restoreForward, restoreDrain].filter(value => value !== undefined).length === 1, 'CHECKPOINT_EXCLUSIVE');
    const restored = restoringDrain ? firstOpenRdsOnlyResumedDrain(restoreDrain, scope)
      : restoringForward ? firstOpenRdsOnlyResumedForward(restoreForward, scope)
      : restoringSource ? firstOpenRdsOnlyResumedSource(restoreSource, scope) : firstOpenRdsOnlyResumedPreflight(restorePreflight, scope);
    const restoredAt = now();
    const errorCode = restoringDrain ? 'DRAIN_CHECKPOINT' : restoringForward ? 'FORWARD_CHECKPOINT' : restoringSource ? 'SOURCE_CHECKPOINT' : 'PREFLIGHT_CHECKPOINT';
    const expectedClaims = restoringDrain ? 63 : restoringForward ? 49 : restoringSource ? 34 : 13;
    need(fresh && restored?.preflight?.checksPassed === 13 && restored.attempts?.length === expectedClaims &&
      restoredAt < (restoringDrain ? due.retirementSubmitBy : restoringForward ? due.forwardFreezeBy : due.sourceReadyBy), errorCode);
    for (const [index, { key, ordinal, isWrite, attemptedAtUtc }] of restored.attempts.entries()) {
      const at = Date.parse(attemptedAtUtc);
      const row = reads.get(key) ?? readiness.get(key) ?? (restoringSource && writes.get(key));
      need(row && isWrite === writes.has(key) && ordinal === (counts.get(key) ?? 0) + 1 && ordinal <= row.max &&
        at >= due.openedAt && at <= restoredAt && (index >= 13 || reads.has(key) && ordinal === 1), errorCode);
      if (index < 13) restoredKeys.add(key);
      counts.set(key, ordinal);
      last.set(key, { at, state: 'READ', number: ordinal });
      verified.add(key);
      if (isWrite) writeAttempts++;
      else if (readiness.has(key)) readinessAttempts++;
      else readAttempts++;
    }
    need(verified.has('identity') && verified.has('pre-start-stack') && restoredKeys.size === 13, errorCode);
    if (restoringSource) {
      const sourceGroupId = restoringForward ? restored.bindings?.sourceGroupId : restored.sourceGroupId;
      need(readAttempts === (restoringDrain ? 46 : restoringForward ? 34 : 21) && readinessAttempts === 11 &&
        writeAttempts === (restoringDrain ? 6 : restoringForward ? 4 : 2) &&
        counts.get('source-create') === 1 && counts.get('source-revoke-ipv4-default') === 1 && counts.get('source-cloudshell-audit') === 1 &&
        /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(sourceGroupId ?? ''), errorCode);
      bind({ sourceGroupId });
    }
    if (restoringForward) {
      const preview = last.get('forward-preview');
      const preExecute = last.get('forward-pre-execute-stack');
      const execute = last.get('forward-execute');
      const poll = last.get('forward-execute-poll');
      const { sourcePrivateIpv4, sourceManagedEniId, forwardChangeSetArn } = restored.bindings;
      const forward = restoringDrain ? restored.forwardCheckpoint : restored;
      need(counts.get('forward-create') === 1 && counts.get('forward-execute') === 1 && counts.get('source-eni-bound') === 1 &&
        !!preview && !!preExecute && !!execute && !!poll && forward.lastPoll?.state === 'PENDING' &&
        (restoringDrain ? forward.lastPoll.ordinal + 1 === counts.get('forward-execute-poll') && forward.lastPoll.at < poll.at &&
          restored.lastForwardPoll?.state === 'TERMINAL' && restored.lastForwardPoll.ordinal === counts.get('forward-execute-poll') &&
          restored.lastForwardPoll.at === poll.at
          : forward.lastPoll.ordinal === counts.get('forward-execute-poll') && forward.lastPoll.at === poll.at) &&
        Number.isSafeInteger(forward.preExecuteLastUpdatedAt) && forward.preExecuteLastUpdatedAt <= preExecute.at &&
        Number.isSafeInteger(forward.forwardExecuteSubmittedAt) && forward.forwardExecuteSubmittedAt <= poll.at &&
        forward.forwardExecuteSubmittedAt >= preExecute.at && execute.at < due.paidForwardSubmitBy &&
        restored.sourceBinding?.eniId === sourceManagedEniId && restored.sourceBinding?.privateIpv4 === sourcePrivateIpv4 &&
        forward.forwardChangeSetArn === forwardChangeSetArn, errorCode);
      preview.state = 'TERMINAL';
      preExecute.lastUpdatedAt = forward.preExecuteLastUpdatedAt;
      execute.at = forward.forwardExecuteSubmittedAt;
      poll.state = restoringDrain ? 'TERMINAL' : 'PENDING';
      bind({ sourcePrivateIpv4, sourceManagedEniId, forwardChangeSetArn });
    }
    if (restoringDrain) {
      need(counts.get('source-permit-egress') === 1 && counts.get('target-permit-ingress') === 1 && counts.get('target-ingress') === 2 &&
        counts.get('rds-before-disarm') === 1 && counts.get('disarm-create') === undefined && counts.get('retire-create') === undefined &&
        restored.bindings.targetRdsGroupId === restored.target?.targetGroupId &&
        restored.bindings.exactTemporaryRdsIngressRuleId === undefined, errorCode);
      bind(restored.bindings);
    }
    hasIdentity = true;
  }

  function bind(values) {
    need(!busy && record(values), 'BINDINGS');
    for (const [key, value] of Object.entries(values)) {
      need(allowedBindings.has(key) && value != null && value !== '' &&
        (!bindings.has(key) || isDeepStrictEqual(value, bindings.get(key))), 'BINDING_SCOPE');
      if (key === 'sourceGroupId') need(previousSources.every(previous => value !== previous.groupId), 'PRIOR_SOURCE');
      if (key === 'sourceManagedEniId') need(previousSources.every(previous => value !== previous.eniId), 'PRIOR_SOURCE');
      if (drainMode && key === 'exactTemporaryRdsIngressRuleId') need(value === drainIngressRule, 'DRAIN_INGRESS_BINDING');
    }
    for (const [key, value] of Object.entries(values)) if (!bindings.has(key)) bindings.set(key, structuredClone(value));
  }

  function materialize(key) {
    const row = reads.get(key) ?? writes.get(key) ?? readiness.get(key);
    need(row, 'SELECTOR');
    if (withdrawal) need(withdrawalReadRows.has(key) || withdrawalWriteRows.has(key), 'WITHDRAWAL_SELECTOR');
    return mapValues(row.parameters, value => {
      if (!value.includes('@')) return value;
      if (/^@[A-Za-z0-9]+$/.test(value)) {
        const token = value.slice(1);
        need(bindings.has(token), 'UNBOUND_SELECTOR');
        return structuredClone(bindings.get(token));
      }
      return value.replace(placeholders, placeholder => {
        const binding = bindings.get(placeholder.slice(1));
        need(typeof binding === 'string' && binding.length > 0 && !binding.includes('@'), 'UNBOUND_SELECTOR');
        return binding;
      });
    });
  }

  function readCondition(row, exact, observation, started) {
    if (restoredKeys.has(row.key)) {
      const independentExit = row.key === 'identity' && verified.has('retire-independent-bindings');
      const unboundSourceClosure = row.key === 'source-eni-inventory' && verified.has('source-create') &&
        bindings.has('sourceGroupId') && !bindings.has('sourceManagedEniId');
      need(independentExit || unboundSourceClosure, 'PREFLIGHT_NO_REPLAY');
    }
    if (restoringSource) {
      need(row.key !== 'source-cloudshell-audit' && (row.key !== 'source-specific-group' || verified.has('source-delete')) &&
        (row.key !== 'source-rules' || verified.has('source-permit-egress')), 'SOURCE_NO_REPLAY');
    }
    if (restoringForward && row.key.startsWith('forward-')) {
      need(row.key === 'forward-execute-poll' || row.key.startsWith('forward-independent-'), 'FORWARD_NO_REPLAY');
      if (row.key.startsWith('forward-independent-')) need(last.get('forward-execute-poll')?.state === 'TERMINAL', 'FORWARD_STILL_PENDING');
    }
    const previous = last.get(row.key);
    if (previous) need(started >= previous.at + cadence(row), 'POLL_INTERVAL');
    if (row.key.endsWith('-preview') || row.key.endsWith('-execute-poll')) {
      if (previous) need(previous.state === 'PENDING', 'POLL_TERMINAL');
      if (row.key.endsWith('-execute-poll')) need(verified.has(row.key.replace('-execute-poll', '-execute')), 'EXECUTE_NOT_ACKNOWLEDGED');
    }
    if (row.key === 'source-eni-release' && previous) need(previous.state === 'PRESENT', 'ENI_TERMINAL');
    if (row.key === 'source-cloudshell-audit') {
      const lower = Date.parse(exact.StartTime);
      const upper = Date.parse(exact.EndTime);
      need(observation?.browserFieldsMissing === true && lower >= due.openedAt && upper >= lower && upper <= started &&
        upper - lower <= 600_000 && started < due.sourceReadyBy, 'CLOUDSHELL_AUDIT_SCOPE');
      if (previous) need(previous.state === 'COMPLETE_PAGE' && observation?.ingestionDelayPlausible === true, 'CLOUDSHELL_AUDIT_TERMINAL');
    }
    if (row.key === 'source-eni-bound') {
      const phase = !counts.has('forward-execute') ? 'positive' : !counts.has('disarm-execute') ? 'before-disarm' : 'after-disarm';
      const earlier = sourceReads.get(phase);
      if (phase === 'positive') {
        need(started < due.sourceReadyBy && (!earlier || earlier.number === 1 && earlier.state === 'EMPTY' && started >= earlier.at + 30_000),
          'ENI_POSITIVE_POLL');
      } else need(!earlier && observation?.zeroAccess === true, 'ENI_ZERO_ACCESS_SCOPE');
      return phase;
    }
    return null;
  }

  function requireDrainPhase(key) {
    if (!drainMode) return;
    const count = counts.get('target-ingress');
    if (key === 'target-ingress') need((count === 2 && (!directDisposal || verified.has('rds-before-disarm'))) ||
      (count === 3 && (verified.has('target-revoke-ingress') || directDisposal && drainIngressPreviouslyAbsent)), 'DRAIN_INGRESS_READ_LIMIT');
    if (key === 'disarm-create') {
      need(directDisposal ? drainIngressCleared && drainSourceGroupAbsent && counts.get('rds-before-disarm') === protectedReadOrdinal &&
        verified.has('rds-before-disarm') :
        drainIngressRule !== undefined && bindings.get('exactTemporaryRdsIngressRuleId') === drainIngressRule &&
        (!withdrawal || verified.has('rds-before-disarm')), 'DRAIN_DISARM_UNCONFIRMED');
    }
    if (key === 'rds-after-disarm' || key === 'target-revoke-ingress' && !directDisposal) {
      need(verified.has('disarm-independent-bindings'), 'DRAIN_DISARM_UNCONFIRMED');
    }
    if (key === 'target-revoke-ingress') need((directDisposal ? verified.has('rds-before-disarm') : verified.has('rds-after-disarm')) &&
      drainIngressRule !== undefined && bindings.get('exactTemporaryRdsIngressRuleId') === drainIngressRule, 'DRAIN_INGRESS_UNCONFIRMED');
    if (directDisposal && key === 'rds-before-disarm' && counts.get(key) === protectedReadOrdinal - 1) {
      need(drainSourceGroupAbsent, 'DRAIN_SOURCE_NOT_WITHDRAWN');
    }
    if (key === 'source-eni-release') need(drainIngressCleared, 'DRAIN_INGRESS_NOT_CLEARED');
    if (key === 'source-vpc-group-dependencies') need(drainSourceEniAbsent, 'DRAIN_ENI_NOT_RELEASED');
    if (key === 'source-delete') need(drainSourceDependenciesAbsent, 'DRAIN_SOURCE_DEPENDENCIES_PRESENT');
    if (key === 'retire-create') need(drainSourceGroupAbsent && (!directDisposal || verified.has('rds-after-disarm')), 'DRAIN_SOURCE_NOT_WITHDRAWN');
    if (withdrawal && key === 'source-specific-group') need(verified.has('source-delete'), 'DRAIN_SOURCE_NOT_WITHDRAWN');
    if (withdrawal && key === 'identity') need(verified.has('retire-independent-bindings'), 'DRAIN_RETIRE_UNCONFIRMED');
    if (key === 'rds-final' || key.startsWith('final-rds-')) need(verified.has('retire-independent-bindings'), 'DRAIN_RETIRE_UNCONFIRMED');
  }

  function observeDrain(key, ordinal, response) {
    if (!drainMode) return;
    if (key === 'target-ingress') {
      const targetGroupId = bindings.get('targetRdsGroupId');
      if (ordinal === 3) {
        const groupRules = response?.SecurityGroupRules;
        need(complete(response) && Array.isArray(groupRules), 'DRAIN_INGRESS_UNKNOWN');
        const inbound = groupRules.filter(rule => rule?.IsEgress === false);
        if (directDisposal && inbound.length === 0) {
          projectFirstOpenRdsOnlySourceIngress({ result: response, targetGroupId, ruleId: null });
          drainIngressPreviouslyAbsent = true;
          return;
        }
        need(inbound.length === 1, 'DRAIN_INGRESS_UNKNOWN');
        const sourceGroupId = bindings.get('sourceGroupId');
        const ruleId = inbound[0].SecurityGroupRuleId;
        projectFirstOpenRdsOnlySourceIngress({ result: response, targetGroupId, sourceGroupId, ruleId });
        drainIngressRule = ruleId;
      } else {
        projectFirstOpenRdsOnlySourceIngress({ result: response, targetGroupId, ruleId: null });
        drainIngressCleared = true;
      }
    }
    if (key === 'source-eni-release' && complete(response) && Array.isArray(response.NetworkInterfaces) && response.NetworkInterfaces.length === 0) {
      drainSourceEniAbsent = true;
    }
    if (key === 'source-vpc-group-dependencies') {
      need(complete(response) && Array.isArray(response.NetworkInterfaces) && response.NetworkInterfaces.length === 0, 'DRAIN_SOURCE_DEPENDENCIES_PRESENT');
      drainSourceDependenciesAbsent = true;
    }
    if (key === 'source-specific-group' && complete(response) && Array.isArray(response.SecurityGroups) && response.SecurityGroups.length === 0) {
      drainSourceGroupAbsent = true;
    }
  }

  const usage = () => Object.freeze({ reads: readAttempts, writes: writeAttempts,
    ...(fresh && { readinessReads: readinessAttempts, totalReads: readAttempts + readinessAttempts }),
    ...(withdrawal && { carriedReads: 57, carriedWrites: 6, totalReads: 57 + readAttempts, totalWrites: 6 + writeAttempts }),
    remainingReads: (withdrawal ? withdrawalReadMaximum : 143) - readAttempts, remainingWrites: (withdrawal ? 6 : 12) - writeAttempts, uncertainWrite,
    byKey: Object.freeze(Object.fromEntries(counts)) });

  async function call(key, parameters, { deadlineMs = Infinity, observation } = {}) {
    need(!busy && (deadlineMs === Infinity || Number.isSafeInteger(deadlineMs)), 'CONCURRENT_OR_CUTOFF');
    const row = reads.get(key) ?? writes.get(key) ?? readiness.get(key);
    need(row, 'SELECTOR');
    const isWrite = writes.has(key);
    const isReadiness = readiness.has(key);
    if (drainMode) {
      const canRead = drainReads.has(key) || /^(?:disarm-|retire-|final-rds-)/.test(key);
      need(isWrite ? drainWrites.has(key) : canRead, 'DRAIN_SELECTOR');
      requireDrainPhase(key);
    }
    const started = now();
    need(started >= due.openedAt && (hasIdentity || key === 'identity'), 'IDENTITY_OR_WINDOW');
    const exact = materialize(key);
    need(isDeepStrictEqual(parameters, exact), 'REQUEST_PARAMETERS');
    const ordinal = (counts.get(key) ?? 0) + 1;
    const maximum = afterStatus && key === 'rds-before-disarm' ? protectedReadOrdinal : row.max;
    need(ordinal <= maximum && (isWrite ? writeAttempts < 12 : isReadiness ? readinessAttempts < 11 : readAttempts < 143), 'ATTEMPT_LIMIT');
    if (withdrawal) {
      const slot = (isWrite ? withdrawalWriteRows : withdrawalReadRows).get(key);
      need(slot && ordinal >= slot.firstOrdinal && ordinal < slot.firstOrdinal + slot.maximum &&
        (isWrite ? writeAttempts < 6 : readAttempts < withdrawalReadMaximum), 'WITHDRAWAL_ATTEMPT_LIMIT');
    }
    const session = guard.assertCurrent();
    const forwardRead = restoringForward && (key.startsWith('forward-') || key === 'rds-forward');
    const ceiling = withdrawal
      ? withdrawalCutoff(key, ordinal, isWrite)
      : isWrite ? writeCutoff(key, due) : isReadiness ? due.sourceReadyBy : forwardRead ? due.forwardFreezeBy : due.independentStopBy;
    const cutoff = Math.min(deadlineMs, ceiling, session.expiresAt - headroom - 1);
    need(cutoff > started + 20_000, 'SESSION_OR_PHASE_CUTOFF');
    const gates = { key, parameters: exact, observation, usage: usage(), ceiling, previouslyChecked: new Set(verified) };
    if (isWrite) {
      need(!uncertainWrite, 'PREVIOUS_WRITE_UNCONFIRMED');
      need([...readiness.keys()].every(required => verified.has(required)), 'READINESS_REQUIRED');
      need(gateWrite(gates) === true, 'WRITE_GATE');
    } else {
      if (isReadiness) need(writeAttempts === 0 && row.after.every(key => verified.has(key)), 'READINESS_DEPENDENCY');
      need(gateRead(gates) === true, 'READ_GATE');
    }
    const sourcePhase = isWrite ? null : readCondition(row, exact, observation, started);

    busy = true;
    try {
      need(attempt({ scopeSha256: scope.scopeSha256, key, ordinal, isWrite, attemptedAtUtc: new Date(started).toISOString() }) === true, 'ATTEMPT_SLOT');
      counts.set(key, ordinal);
      if (isWrite) writeAttempts++;
      else if (isReadiness) readinessAttempts++;
      else readAttempts++;
      const pending = { at: started, state: 'UNKNOWN', number: (sourceReads.get(sourcePhase)?.number ?? 0) + 1 };
      last.set(key, pending);
      if (sourcePhase) sourceReads.set(sourcePhase, pending);
      try {
        const current = guard.assertCurrent({ deadlineMs: cutoff });
        need(current.generation === session.generation && current.expiresAt === session.expiresAt, 'SESSION_CHANGED');
        let response;
        try {
          response = await callTransport({ service: row.service, action: row.action, parameters: exact, deadlineMs: cutoff });
        } finally {
          const after = guard.assertCurrent();
          need(after.generation === session.generation && after.expiresAt === session.expiresAt && now() < cutoff, 'SESSION_CHANGED_OR_LATE');
        }
        if (key === 'identity') {
          assertFirstOpenSharedTrialProfileIdentity(response);
          hasIdentity = true;
        }
        observeDrain(key, ordinal, response);
        pending.state = readState(row, response, bindings, last);
        if (key.endsWith('-pre-execute-stack') && complete(response) && response.Stacks?.length === 1 &&
            response.Stacks[0]?.StackId === exact.StackName && response.Stacks[0].StackStatus === 'UPDATE_COMPLETE') {
          pending.lastUpdatedAt = Date.parse(response.Stacks[0].LastUpdatedTime);
        }
        verified.add(key);
        return response;
      } catch (error) {
        if (isWrite) uncertainWrite = true;
        if (key === 'identity') hasIdentity = false;
        if (drainMode && error?.message === 'T42_PROFILE_CLI_PROVIDER_ERROR') {
          if (key === 'source-eni-release' && error.awsErrorCode === 'InvalidNetworkInterfaceID.NotFound') drainSourceEniAbsent = true;
          if (key === 'source-specific-group' && error.awsErrorCode === 'InvalidGroup.NotFound') drainSourceGroupAbsent = true;
        }
        throw error;
      }
    } finally { busy = false; }
  }

  function withdrawalCutoff(key, ordinal, isWrite) {
    if (key === 'rds-before-disarm') return directDisposal && ordinal === protectedReadOrdinal ? due.disarmBy : due.beforeProofBy;
    if (key === 'target-ingress' && ordinal === 3) return due.beforeProofBy;
    if (key.startsWith('disarm-')) return due.disarmBy;
    if (key === 'rds-after-disarm') return due.afterProofBy;
    if (key === 'target-revoke-ingress' || key === 'target-ingress') return due.sourceCloseBy;
    if (isWrite || key.startsWith('source-')) return due.retirementSubmitBy;
    return due.independentStopBy;
  }

  return Object.freeze({ call, callRow: (key, options) => call(key, materialize(key), options), bind, usage, due, parametersFor: materialize });
}
