import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { collectFirstOpenTrialCellReadback } from '../ops/aws-sandbox/first-open-shared-trial-cell-readback.mjs';
import { canonicalJson } from '../ops/aws-sandbox/scripts/verify-change-set-template.mjs';

const path = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json', import.meta.url);
const parentReviewBytes = existsSync(path) ? readFileSync(path) : null;
const reviewedTest = (name, run) => test(name, { skip: !parentReviewBytes && 'Pinned local T4.2 approval materials are absent' }, run);
const sha = value => createHash('sha256').update(value).digest('hex');
const freezeAt = Date.parse('2026-11-29T17:20:00Z');
const submitBy = Date.parse('2026-11-29T17:50:00Z');
const iso = value => new Date(value).toISOString();
const trialScopeSha256 = sha('synthetic test-only approval identifier');

function fixture({ answer, context } = {}) {
  const review = JSON.parse(parentReviewBytes);
  const stackId = review.stackBaseline.cell;
  const document = JSON.parse(readFileSync(new URL('../ops/deployment-baseline/cell-detach-draft.template.json', import.meta.url)));
  const tags = [{ Key: 'Internal', Value: 'synthetic-tag-value-not-for-receipt' }];
  const lastUpdatedAt = '2026-11-24T17:22:48.984Z';
  const stack = { Stacks: [{ StackId: stackId, StackName: stackId.split('/')[1], StackStatus: 'UPDATE_COMPLETE', LastUpdatedTime: lastUpdatedAt,
    RoleARN: 'arn:aws:iam::402010193138:role/TechlongSandboxFirstAcceptanceCellExecutionRole', Tags: tags,
    Parameters: Object.keys(document.Parameters).map(ParameterKey => ({ ParameterKey, ParameterValue: 'synthetic-private-parameter' })),
    Outputs: Object.keys(document.Outputs).map(OutputKey => ({ OutputKey, OutputValue: 'synthetic-private-output' })),
  }] };
  const responses = { cellStack: stack, cellOriginal: { TemplateBody: canonicalJson(document), StagesAvailable: ['Original'] },
    cellChanges: { Summaries: [] }, exportImports: { Imports: [] } };
  const expected = {
    parentReviewBytes, trialScopeSha256, window: { freezeAt, submitBy },
    forward: { trialScopeSha256, stackId: review.stackBaseline.platform, state: 'confirmed', stackStatus: 'UPDATE_COMPLETE',
      templateSha256: review.stackWrites.find(row => row.id === 'forward').template.sha256,
      readbackSha256: sha('confirmed forward read-back fixture'), observedAt: iso(freezeAt - 1000) },
    cellBaseline: { stackId, tagsSha256: sha(canonicalJson({ Internal: tags[0].Value })), lastUpdatedAt },
    cellAttemptReadback: { trialScopeSha256, createAttempts: 0, executeAttempts: 0, observedAt: iso(freezeAt),
      readbackSha256: sha('durable zero Cell attempts fixture') },
    ...context,
  };
  const calls = [];
  let time = freezeAt;
  function read(key, parameters) {
    calls.push({ key, parameters });
    time += 1000;
    return answer ? answer(key, structuredClone(responses[key]), calls, value => { time = value; }) : structuredClone(responses[key]);
  }
  return { collect: () => collectFirstOpenTrialCellReadback({ read, expected, now: () => time }), calls, expected,
    exports: review.otherWindowReads.find(row => row.action === 'ListImports').scope };
}

test('a substituted parent review is rejected before trying the transport', () => {
  assert.throws(() => collectFirstOpenTrialCellReadback({ expected: { parentReviewBytes: Buffer.from('{}') },
    read: () => assert.fail('unapproved transport request') }), /_PARENT/);
});

reviewedTest('collects the three fixed Cell responses and 17 complete independent export rows', () => {
  const trial = fixture();
  const { cell, exportsUnused } = trial.collect();
  const { stackId } = trial.expected.cellBaseline;
  assert.deepEqual(trial.calls, [
    { key: 'cellStack', parameters: { StackName: stackId } },
    { key: 'cellOriginal', parameters: { StackName: stackId, TemplateStage: 'Original' } },
    { key: 'cellChanges', parameters: { StackName: stackId } },
    ...trial.exports.map(ExportName => ({ key: 'exportImports', parameters: { ExportName } })),
  ]);
  assert.equal(cell.state, 'confirmed-original');
  assert.equal(cell.applyAttemptReadbackSha256, trial.expected.cellAttemptReadback.readbackSha256);
  assert.equal(cell.observedAt, iso(freezeAt + 3000));
  assert.equal(exportsUnused.cellOriginalReadbackSha256, cell.readbackSha256);
  assert.equal(exportsUnused.cellTemplateSha256, cell.originalSha256);
  assert.equal(exportsUnused.activeImports, 0);
  assert.equal(exportsUnused.complete, true);
  assert.equal(exportsUnused.observedAt, iso(freezeAt + 20_000));
  assert.deepEqual(exportsUnused.checkedExports.map(row => row.exportName), trial.exports);
  assert.equal(new Set(exportsUnused.checkedExports.map(row => row.readbackSha256)).size, 17);
  assert.doesNotMatch(JSON.stringify({ cell, exportsUnused }), /synthetic-private|synthetic-tag-value|TemplateBody/);
});

reviewedTest('requires same-window zero local Cell mutation attempts before any reads', () => {
  const base = fixture().expected.cellAttemptReadback;
  for (const invalid of [undefined, { ...base, createAttempts: 1 }, { ...base, executeAttempts: 1 },
    { ...base, observedAt: iso(freezeAt - 1) }, { ...base, trialScopeSha256: sha('other scope') }]) {
    const trial = fixture({ context: { cellAttemptReadback: invalid } });
    assert.throws(trial.collect, /_CELL_ATTEMPT_READBACK/);
    assert.equal(trial.calls.length, 0);
  }
});

reviewedTest('rejects Cell drift in template representation, role, tags or last update', () => {
  const original = fixture({ answer(key, response) {
    return key === 'cellOriginal' ? { ...response, TemplateBody: JSON.parse(response.TemplateBody) } : response;
  } });
  assert.throws(original.collect, /_ORIGINAL_MISMATCH/);
  assert.equal(original.calls.length, 2);
  for (const changed of [{ RoleARN: 'foreign role' }, { LastUpdatedTime: '2026-11-25T19:00:00Z' },
    { Tags: [{ Key: 'Internal', Value: 'new' }] }]) {
    const trial = fixture({ answer(key, response) {
      if (key === 'cellStack') Object.assign(response.Stacks[0], changed);
      return response;
    } });
    assert.throws(trial.collect, /_ORIGINAL_MISMATCH|_CELL_DRIFT/);
    assert.equal(trial.calls.length, 2);
  }
});

reviewedTest('matches the preflight tag digest even for numeric tag keys', () => {
  const tags = [{ Key: '10', Value: 'ten' }, { Key: '2', Value: 'two' }];
  const cellBaseline = { ...fixture().expected.cellBaseline, tagsSha256: sha(JSON.stringify({ 2: 'two', 10: 'ten' })) };
  const trial = fixture({ context: { cellBaseline }, answer(key, response) {
    if (key === 'cellStack') response.Stacks[0].Tags = tags;
    return response;
  } });
  assert.equal(trial.collect().cell.state, 'confirmed-original');
});

reviewedTest('never scans exports with a pending Cell change set or an incomplete Cell page', () => {
  const stackId = fixture().expected.cellBaseline.stackId;
  for (const changed of [{ Summaries: [{ StackId: stackId, Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE' }] },
    { Summaries: [], NextToken: 'outstanding' }]) {
    const trial = fixture({ answer: (key, response) => key === 'cellChanges' ? changed : response });
    assert.throws(trial.collect, /_PENDING_CHANGE_SET|_CHANGE_SETS_RESPONSE_INCOMPLETE/);
    assert.equal(trial.calls.length, 3);
  }
});

reviewedTest('an importer, malformed success or next page blocks retirement without retry', () => {
  for (const invalid of [{ Imports: ['private consumer'] }, {}, { Imports: [], NextToken: 'more' }, { Imports: [], IsTruncated: true }]) {
    const trial = fixture({ answer: (key, response, calls) => key === 'exportImports' && calls.length === 5 ? invalid : response });
    assert.throws(trial.collect, /_ACTIVE_IMPORTS|_IMPORTS_REPLY_UNCONFIRMED|_IMPORTS_RESPONSE_INCOMPLETE/);
    assert.equal(trial.calls.length, 5);
  }
});

reviewedTest('fails closed on a provider error or a result at the submission cutoff', () => {
  const error = fixture({ answer(key, response) {
    if (key === 'exportImports') throw Error('synthetic provider content must never appear in the receipt');
    return response;
  } });
  assert.throws(error.collect, { message: 'T42_TRIAL_CELL_READBACK_IMPORTS_READ_FAILED' });
  assert.equal(error.calls.length, 4);
  const expired = fixture({ answer(key, response, calls, setTime) {
    if (key === 'exportImports') setTime(submitBy);
    return response;
  } });
  assert.throws(expired.collect, /_WINDOW/);
  assert.equal(expired.calls.length, 4);
});
