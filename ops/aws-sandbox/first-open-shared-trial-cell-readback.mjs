import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { projectFirstOpenTrialStack } from './first-open-shared-trial-changeset.mjs';
import { canonicalJson } from './scripts/verify-change-set-template.mjs';

const parentSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const parentPath = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json', import.meta.url);
const minute = 60_000;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(canonicalJson(value));
const iso = value => new Date(value).toISOString();
const instant = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
  ? Date.parse(value) : NaN;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const noCursor = value => value === null || value === undefined || value === '';

function need(condition, reason) {
  if (!condition) throw Error('T42_TRIAL_CELL_READBACK_' + reason);
}

function scopedParent(supplied) {
  let bytes;
  try { bytes = supplied ?? readFileSync(parentPath); }
  catch { throw Error('T42_TRIAL_CELL_READBACK_PARENT'); }
  need(bytes instanceof Uint8Array && sha(bytes) === parentSha256, 'PARENT');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function complete(value) {
  return record(value) && (value.IsTruncated === undefined || value.IsTruncated === false) &&
    ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'].every(key => noCursor(value[key])) &&
    (value.$metadata === undefined || (value.$metadata?.httpStatusCode === 200 && value.$metadata?.attempts === 1));
}

function pendingChangeSets(response, stackId) {
  need(Array.isArray(response.Summaries) && response.Summaries.every(row => record(row) && row.StackId === stackId &&
    typeof row.Status === 'string' && typeof row.ExecutionStatus === 'string'), 'CHANGE_SET_SCOPE');
  const terminal = row => ['FAILED', 'DELETE_COMPLETE'].includes(row.Status) ||
    (row.Status === 'CREATE_COMPLETE' && ['EXECUTE_COMPLETE', 'OBSOLETE'].includes(row.ExecutionStatus));
  return response.Summaries.filter(row => !terminal(row)).length;
}

/** Collect the existing reviewed post-freeze Cell/consumer reads through a bounded caller transport. */
export function collectFirstOpenTrialCellReadback({ read, expected, now = Date.now } = {}) {
  need(typeof read === 'function' && typeof now === 'function' && record(expected), 'INPUT');
  const { parentReviewBytes, trialScopeSha256, window, forward, cellBaseline, cellAttemptReadback } = expected;
  const parent = scopedParent(parentReviewBytes);
  const stackId = parent.stackBaseline.cell;
  const originalSha256 = parent.stackBaseline.originalSha256.cell;
  const exportScope = parent.otherWindowReads.find(row => row.service === 'cloudformation' && row.action === 'ListImports');
  const exportNames = exportScope.scope;
  const forwardStage = parent.stackWrites.find(row => row.id === 'forward');
  const { freezeAt, submitBy } = window ?? {};
  need(Number.isSafeInteger(freezeAt) && Number.isSafeInteger(submitBy) && submitBy - freezeAt === 30 * minute, 'WINDOW');
  need(digest(trialScopeSha256) && forward?.trialScopeSha256 === trialScopeSha256 &&
    forward.stackId === parent.stackBaseline.platform && forward.state === 'confirmed' && forward.stackStatus === 'UPDATE_COMPLETE' &&
    forward.templateSha256 === forwardStage.template.sha256 && digest(forward.readbackSha256), 'FORWARD');
  need(cellBaseline?.stackId === stackId && digest(cellBaseline.tagsSha256) && Number.isFinite(instant(cellBaseline.lastUpdatedAt)), 'BASELINE');
  need(parent.stackBaseline.cellWritesMaximum === 0 && exportScope.max === 17 && exportNames.length === 17 &&
    new Set(exportNames).size === 17, 'PARENT_SCOPE');

  let latest;
  function checkClock() {
    const time = now();
    need(Number.isSafeInteger(time) && time >= freezeAt && time < submitBy && (latest === undefined || time >= latest), 'WINDOW');
    latest = time;
    return time;
  }
  const startedAt = checkClock();
  need(instant(forward.observedAt) <= startedAt, 'FORWARD_READBACK_TIME');
  const attemptTime = instant(cellAttemptReadback?.observedAt);
  need(cellAttemptReadback?.trialScopeSha256 === trialScopeSha256 && cellAttemptReadback.createAttempts === 0 &&
    cellAttemptReadback.executeAttempts === 0 && digest(cellAttemptReadback.readbackSha256) &&
    attemptTime >= freezeAt && attemptTime <= startedAt, 'CELL_ATTEMPT_READBACK');

  function receive(key, parameters, reason) {
    const requested = checkClock();
    let value;
    try { value = read(key, parameters); }
    catch { throw Error('T42_TRIAL_CELL_READBACK_' + reason + '_READ_FAILED'); }
    const received = checkClock();
    need(complete(value), reason + '_RESPONSE_INCOMPLETE');
    return { value, requestedAt: iso(requested), observedAt: iso(received) };
  }

  const stack = receive('cellStack', { StackName: stackId }, 'STACK');
  const original = receive('cellOriginal', { StackName: stackId, TemplateStage: 'Original' }, 'ORIGINAL');
  let snapshot;
  try {
    snapshot = projectFirstOpenTrialStack({ describeStacks: stack.value, getTemplate: original.value, stackId,
      expectedTemplateSha256: originalSha256 });
  } catch {
    throw Error('T42_TRIAL_CELL_READBACK_ORIGINAL_MISMATCH');
  }
  const tags = Object.fromEntries((stack.value.Stacks[0].Tags ?? []).map(row => [row.Key, row.Value]));
  const orderedTags = Object.fromEntries(Object.keys(tags).sort().map(key => [key, tags[key]]));
  const tagsSha256 = sha(JSON.stringify(orderedTags));
  need(snapshot.observedOriginalRawSha256 === originalSha256 && tagsSha256 === cellBaseline.tagsSha256 &&
    instant(snapshot.lastUpdatedAt) === instant(cellBaseline.lastUpdatedAt) && instant(snapshot.lastUpdatedAt) <= startedAt, 'CELL_DRIFT');
  const changes = receive('cellChanges', { StackName: stackId }, 'CHANGE_SETS');
  const pending = pendingChangeSets(changes.value, stackId);
  need(pending === 0, 'PENDING_CHANGE_SET');

  const cell = {
    state: 'confirmed-original', trialScopeSha256, stackId, stackStatus: snapshot.stackStatus, originalSha256,
    pendingChangeSets: pending, applyOutcome: 'not-attempted', applyAttemptReadbackSha256: cellAttemptReadback.readbackSha256,
    observedAt: changes.observedAt,
  };
  const cellReceipt = Object.freeze({ ...cell, readbackSha256: hash({ ...cell, tagsSha256,
    lastUpdatedAt: snapshot.lastUpdatedAt, cellAttemptObservedAt: cellAttemptReadback.observedAt,
    stackReadAt: stack.observedAt, originalReadAt: original.observedAt, changeSetsReadAt: changes.observedAt,
    observedChangeSets: changes.value.Summaries.length }) });

  const checkedExports = exportNames.map(exportName => {
    const { value, requestedAt, observedAt } = receive('exportImports', { ExportName: exportName }, 'IMPORTS');
    need(Array.isArray(value.Imports) && value.Imports.every(name => typeof name === 'string'), 'IMPORTS_REPLY_UNCONFIRMED');
    need(value.Imports.length === 0, 'ACTIVE_IMPORTS');
    const receipt = { exportName, activeImports: value.Imports.length, complete: true, observedAt };
    return Object.freeze({ ...receipt, readbackSha256: hash({ ...receipt, requestedAt, trialScopeSha256,
      cellOriginalReadbackSha256: cellReceipt.readbackSha256 }) });
  });
  const exportsUnused = {
    trialScopeSha256, cellTemplateSha256: snapshot.canonicalTemplateSha256,
    cellOriginalReadbackSha256: cellReceipt.readbackSha256, platformTemplateSha256: forward.templateSha256,
    activeImports: checkedExports.reduce((total, row) => total + row.activeImports, 0), complete: true,
    checkedExportNames: Object.freeze([...exportNames]), checkedExports: Object.freeze(checkedExports),
    observedAt: checkedExports.at(-1).observedAt,
  };
  return Object.freeze({ cell: cellReceipt, exportsUnused: Object.freeze({ ...exportsUnused,
    readbackSha256: hash({ ...exportsUnused, platformReadbackSha256: forward.readbackSha256 }) }) });
}
