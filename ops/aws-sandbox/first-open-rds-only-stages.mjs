import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  buildFirstOpenTrialRdsVerificationChangeSetRequests,
  confirmFirstOpenTrialChangeSetCreate,
  verifyFirstOpenTrialChangeSetAfterExecute,
  verifyFirstOpenTrialChangeSetBeforeExecute,
} from './first-open-shared-trial-changeset.mjs';
import { canonicalJson } from './scripts/verify-change-set-template.mjs';

const exactReviewSha256 = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const iso = value => new Date(value).toISOString();
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const whole = value => record(value) && value.NextToken == null && value.nextToken == null;
const phases = ['forward', 'disarm', 'retire'];

function need(condition, code) {
  if (!condition) throw Error('T42_RDS_ONLY_STAGE_' + code);
}

function resolveParameters(value, bindings) {
  if (Array.isArray(value)) return value.map(item => resolveParameters(item, bindings));
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveParameters(item, bindings)]));
  if (typeof value !== 'string' || !value.includes('@')) return value;
  if (Object.hasOwn(bindings, value)) {
    need(bindings[value] !== undefined, 'MISSING_BINDING');
    return bindings[value];
  }
  if (value.startsWith('t42p-@runUtcMinute-')) return value.replace('@runUtcMinute', bindings['@runUtcMinute']);
  throw Error('T42_RDS_ONLY_STAGE_UNREVIEWED_BINDING');
}

function stackRow(value, stackId) {
  need(whole(value) && Array.isArray(value.Stacks) && value.Stacks.length === 1 && value.Stacks[0]?.StackId === stackId,
    'STACK_RESPONSE');
  return value.Stacks[0];
}

function noConflictingChangeSet(result, plan) {
  need(whole(result) && Array.isArray(result.Summaries) && result.Summaries.every(row =>
    row?.StackId === plan.stackId && row.ChangeSetName !== plan.changeSetName &&
    (['FAILED', 'DELETE_COMPLETE'].includes(row.Status) ||
      (row.Status === 'CREATE_COMPLETE' && ['EXECUTE_COMPLETE', 'OBSOLETE'].includes(row.ExecutionStatus)))), 'ACTIVE_CHANGE_SET');
}

function noDisarmPhysicalAction(phase, response) {
  if (phase === 'disarm') {
    need(Array.isArray(response?.Changes) && response.Changes.every(row => row?.ResourceChange?.PolicyAction === undefined),
      'DISARM_PHYSICAL_ACTION');
  }
  return response;
}

/**
 * Carry out one already authorized RDS-only stack stage through an injected bounded caller.
 * The caller owns the durable attempt, actor, phase, balance and source/withdrawal gates.
 * This module has no live transport or filesystem access.
 */
export async function runFirstOpenRdsOnlyStage({ reviewBytes, phase, windowKey, templateBytes, baseline,
  call, now = Date.now, sleep = wait, writeDeadlineMs, deadlineMs } = {}) {
  need(reviewBytes instanceof Uint8Array && sha(reviewBytes) === exactReviewSha256 &&
    phases.includes(phase) && typeof call === 'function' && typeof now === 'function' && typeof sleep === 'function' &&
    Number.isSafeInteger(writeDeadlineMs) && Number.isSafeInteger(deadlineMs) && writeDeadlineMs <= deadlineMs, 'SCOPE');
  const manifest = JSON.parse(Buffer.from(reviewBytes));
  const stage = manifest.stages.find(row => row.phase === phase);
  const plan = buildFirstOpenTrialRdsVerificationChangeSetRequests({ phase, windowKey, templateBytes, baseline });
  need(plan.stackId === manifest.resources.stackId && plan.templateSha256 === stage.template.sha256 &&
    baseline.templateSha256 === stage.predecessorTemplateSha256 && isDeepStrictEqual(plan.expectedResourceChanges, stage.resourceActions),
  'PLAN_BINDING');

  const bindings = { '@runUtcMinute': windowKey, ['@' + phase + 'TemplateBytes']: plan.templateBody,
    '@unchangedCurrentUserTags': baseline.stackTags };
  const rowFor = suffix => {
    const { reads, mutations } = manifest.directAws;
    const matches = [...reads, ...mutations].filter(row => row.key === phase + '-' + suffix);
    need(matches.length === 1 && matches[0].service === 'cloudformation' &&
      Number.isSafeInteger(matches[0].max) && matches[0].max > 0, 'REQUEST_SCOPE');
    return matches[0];
  };
  need(plan.changeSetName === resolveParameters(stage.changeSetName, bindings), 'NAME_BINDING');
  let lastTime = -Infinity;
  let changeSetArn;
  let checkpoint = 'PLAN_VERIFIED';
  const counts = new Map();
  const lastSentAt = new Map();

  function clock(cutoff = deadlineMs) {
    const time = now();
    need(Number.isSafeInteger(time) && time >= lastTime && time < cutoff, 'TIMING');
    lastTime = time;
    return time;
  }

  async function send(suffix, expected, write = false) {
    const row = rowFor(suffix);
    const parameters = resolveParameters(row.parameters, bindings);
    const count = counts.get(suffix) ?? 0;
    need(count < row.max && (expected === undefined || isDeepStrictEqual(parameters, expected)), 'REQUEST_BINDING');
    const cutoff = write ? writeDeadlineMs : deadlineMs;
    lastSentAt.set(suffix, clock(cutoff));
    counts.set(suffix, count + 1);
    if (write) checkpoint = suffix === 'create' ? 'CREATE_SENT' : 'EXECUTE_SENT';
    const result = await call(row.key, parameters, { deadlineMs: cutoff });
    clock();
    return result;
  }

  async function poll(suffix, intervalMs, inspect) {
    const row = rowFor(suffix);
    for (let attempt = 0; attempt < row.max; attempt++) {
      const start = clock();
      const next = (lastSentAt.get(suffix) ?? -Infinity) + intervalMs;
      if (start < next) {
        need(next < deadlineMs, 'POLL_DEADLINE');
        await sleep(next - start);
        need(clock() >= next, 'POLL_INTERVAL');
      }
      const response = await send(suffix);
      if (inspect(response)) return response;
    }
    throw Error('T42_RDS_ONLY_STAGE_POLL_LIMIT');
  }

  try {
    clock(writeDeadlineMs);
    noConflictingChangeSet(await send('no-other-changes'), plan);
    changeSetArn = confirmFirstOpenTrialChangeSetCreate({ plan, response: await send('create', plan.create, true) });
    bindings['@' + phase + 'ChangeSetArn'] = changeSetArn;
    checkpoint = 'CREATE_CONFIRMED';
    const description = await poll('preview', 30_000, result => {
      need(whole(result) && result.ChangeSetId === changeSetArn && result.ChangeSetName === plan.changeSetName &&
        result.StackId === plan.stackId, 'CHANGE_SET_IDENTITY');
      if (result.Status === 'CREATE_COMPLETE') return true;
      need(['CREATE_PENDING', 'CREATE_IN_PROGRESS'].includes(result.Status) && result.ExecutionStatus === 'UNAVAILABLE', 'PREVIEW_STATE');
      return false;
    });
    const inline = await send('preview-original');
    const current = await send('pre-execute-stack');
    const execute = verifyFirstOpenTrialChangeSetBeforeExecute({
      plan, changeSetArn, describeChangeSet: noDisarmPhysicalAction(phase, description), getTemplate: inline, current,
    });
    const startedAt = clock(writeDeadlineMs);
    await send('execute', execute, true);
    checkpoint = 'EXECUTE_CONFIRMED';
    await poll('execute-poll', phase === 'retire' ? 120_000 : 60_000, result => {
      const stack = stackRow(result, plan.stackId);
      if (stack.StackStatus === stage.terminalState) {
        const updatedAt = Date.parse(stack.LastUpdatedTime);
        need(Number.isFinite(updatedAt) && updatedAt >= Date.parse(baseline.lastUpdatedAt), 'STALE_STACK_STATUS');
        return updatedAt >= Math.floor(startedAt / 1000) * 1000 && updatedAt > Date.parse(baseline.lastUpdatedAt);
      }
      need(['UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS'].includes(stack.StackStatus), 'TERMINAL_STACK_FAILURE');
      return false;
    });

    const snapshot = verifyFirstOpenTrialChangeSetAfterExecute({
      plan, changeSetArn, describeChangeSet: noDisarmPhysicalAction(phase, await send('independent-change')),
      describeStacks: await send('independent-stack'),
      getTemplate: await send('independent-original'), listStackResources: await send('independent-bindings'), expectedSinceUtc: iso(startedAt),
    });
    const affectedIds = phase === 'disarm' ? Object.keys(manifest.stages[0].resourceActions) : Object.keys(plan.expectedResourceChanges);
    const targetBindings = Object.freeze(Object.fromEntries(affectedIds.map(id => [id,
      (phase === 'retire' ? baseline : snapshot).bindings[id]])));
    const facts = { state: 'confirmed', phase, trialScopeSha256: exactReviewSha256, windowKey, stackId: snapshot.stackId,
      changeSetArn, stackStatus: snapshot.stackStatus, templateSha256: snapshot.templateSha256,
      predecessorTemplateSha256: baseline.templateSha256, startedAt: iso(startedAt), observedAt: iso(clock()),
      lastUpdatedAt: snapshot.lastUpdatedAt, bindingsSha256: sha(canonicalJson(snapshot.bindings)),
      ...(phase === 'retire' ? { removedBindings: targetBindings } : { bindings: targetBindings }) };
    return Object.freeze({ receipt: Object.freeze({ ...facts, readbackSha256: hash(facts) }), snapshot });
  } catch (error) {
    const code = /^T42_[A-Z0-9_]{1,120}$/.test(error?.message ?? '') ? error.message : 'T42_RDS_ONLY_STAGE_OUTCOME_UNKNOWN';
    throw Object.assign(Error(code), { phase, checkpoint, ...(changeSetArn && { changeSetArn }) });
  }
}
