import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { buildFirstOpenRdsOnlyExpectedBaseline } from './first-open-rds-only-baseline.mjs';
import { firstOpenRdsOnlyFreshReviewSha256, isFirstOpenRdsOnlyFreshScope } from './first-open-rds-only-fresh-scope.mjs';
import { isFirstOpenRdsOnlyWithdrawalAuthority } from './first-open-rds-only-withdrawal-authority.mjs';
import { buildFirstOpenTrialRdsVerificationChangeSetRequests,
  projectFirstOpenTrialStack } from './first-open-shared-trial-changeset.mjs';
import { canonicalJson } from './scripts/verify-change-set-template.mjs';

const windowKey = '20261201-0422';
const openedAt = Date.parse('2026-12-01T04:22:04.041Z');
const journalPrefixBytes = 10400;
const journalPrefixSha256 = 'd174f1ed4b687639da868aa6cde341d806f22565b0f199c1968e8d545a27007b';
const expectedBaselineSha256 = '4bef8bf003f09e87bb2ac72f071557c7d66781c01ee7fc954e9e8cf749f41e1c';
const archivedInstallationSha256 = '3ad6ec742d676a9b0876ec553659d654ab835c66507e3c5d4105d6d554c490eb';
const createAttemptSha256 = '9cbf487f778dae435b3a4b0459b2ee5e013f65f9ff3821ec6431039883baf31e';
const executeAttemptSha256 = 'b53a5c263be61906235ffaae91b478a931c6d8303e3e60d540a7b4bd38a1143a';
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(canonicalJson(value));
const iso = value => new Date(value).toISOString();
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const whole = value => isRecord(value) && [undefined, false].includes(value.IsTruncated) &&
  ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'].every(key => value[key] == null);

function need(condition, reason) {
  if (!condition) throw Error(`T42_RDS_ONLY_FORWARD_TERMINAL_${reason}`);
}

function lineage({ scope, templateBytes, baseline, execution, observedAt }) {
  need(isFirstOpenRdsOnlyFreshScope(scope) && scope.scopeSha256 === firstOpenRdsOnlyFreshReviewSha256 && scope.windowKey === windowKey &&
    scope.window.openedAt === openedAt && Number.isSafeInteger(observedAt) && observedAt < scope.window.forwardFreezeBy, 'SCOPE');
  const { journalBytes, forwardCreateAttemptBytes, forwardExecuteAttemptBytes } = execution ?? {};
  need([journalBytes, forwardCreateAttemptBytes, forwardExecuteAttemptBytes].every(bytes => bytes instanceof Uint8Array), 'JOURNAL');
  const prefix = Buffer.from(journalBytes.subarray(0, journalPrefixBytes));
  need(sha(prefix) === journalPrefixSha256 && sha(forwardCreateAttemptBytes) === createAttemptSha256 &&
    sha(forwardExecuteAttemptBytes) === executeAttemptSha256, 'JOURNAL_DIGEST');
  need(isRecord(baseline) && hash(baseline) === expectedBaselineSha256, 'BASELINE_DIGEST');

  const plan = buildFirstOpenTrialRdsVerificationChangeSetRequests({ phase: 'forward', windowKey, templateBytes, baseline });
  const rows = prefix.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const details = rows.filter(row => row.state === 'RDS_STAGE').map(row => row.detail);
  const createRequest = details.find(row => row.state === 'STAGE_REQUEST' && row.key === 'forward-create');
  const previewRequest = details.findLast(row => row.state === 'STAGE_REQUEST' && row.key === 'forward-preview');
  const previewOriginal = details.find(row => row.state === 'STAGE_REQUEST' && row.key === 'forward-preview-original');
  const beforeExecute = details.find(row => row.state === 'STAGE_REQUEST' && row.key === 'forward-pre-execute-stack');
  const createAck = details.find(row => row.state === 'STAGE_CREATE_ACKNOWLEDGED');
  const executeRequest = details.find(row => row.state === 'STAGE_REQUEST' && row.key === 'forward-execute');
  const executeAck = details.at(-1);
  const arn = createAck?.changeSetArn;
  const arnPrefix = `arn:aws:cloudformation:${scope.manifest.identity.region}:${scope.manifest.identity.account}:changeSet/${plan.changeSetName}/`;
  need(typeof arn === 'string' && arn.startsWith(arnPrefix) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(arn.slice(arnPrefix.length)) &&
    executeAck?.state === 'STAGE_EXECUTE_ACKNOWLEDGED' && executeAck.changeSetArn === arn, 'ACK');
  const stack = { StackName: plan.stackId };
  const change = { ...stack, ChangeSetName: arn };
  const execute = { ...change, ClientRequestToken: plan.changeSetName + '-execute', DisableRollback: false };
  need(createRequest?.requestSha256 === hash(plan.create) && previewRequest?.requestSha256 === hash({ ...change, IncludePropertyValues: true }) &&
    previewOriginal?.requestSha256 === hash({ ...change, TemplateStage: 'Original' }) && beforeExecute?.requestSha256 === hash(stack) &&
    executeRequest?.requestSha256 === hash(execute), 'REQUESTS');
  const createAt = Date.parse(JSON.parse(Buffer.from(forwardCreateAttemptBytes)).attemptedAtUtc);
  const executeAt = Date.parse(JSON.parse(Buffer.from(forwardExecuteAttemptBytes)).attemptedAtUtc);
  const acknowledgedAt = Date.parse(executeAck.observedAt);
  need(openedAt <= createAt && createAt >= Date.parse(createRequest.observedAt) && createAt <= Date.parse(createAck.observedAt) &&
    Date.parse(createAck.observedAt) <= Date.parse(previewRequest.observedAt) &&
    Date.parse(previewRequest.observedAt) <= Date.parse(previewOriginal.observedAt) &&
    Date.parse(previewOriginal.observedAt) <= Date.parse(beforeExecute.observedAt) &&
    Date.parse(beforeExecute.observedAt) <= Date.parse(executeRequest.observedAt) && Date.parse(executeRequest.observedAt) <= executeAt &&
    executeAt <= acknowledgedAt && acknowledgedAt <= observedAt && executeAt < scope.window.paidForwardSubmitBy, 'CHRONOLOGY');
  return { plan, arn, executeAt, acknowledgedAt, clientRequestToken: execute.ClientRequestToken };
}

/** Project the verified local lineage before making any independently authorized provider read. */
export function projectFirstOpenRdsOnlyForwardExecution(input = {}) {
  const { plan, arn, executeAt, acknowledgedAt, clientRequestToken } = lineage(input);
  return Object.freeze({ stackId: plan.stackId, changeSetArn: arn, clientRequestToken, startedAt: iso(executeAt),
    acknowledgedAt: iso(acknowledgedAt), journalPrefixSha256 });
}

function verifyChangeSet({ plan, arn, baseline, description }) {
  const config = description?.DeploymentConfig;
  need(whole(description) && description.ChangeSetId === arn && description.ChangeSetName === plan.changeSetName &&
    description.StackId === plan.stackId && [undefined, plan.stackId.split('/')[1]].includes(description.StackName) &&
    description.Status === 'CREATE_COMPLETE' && description.ExecutionStatus === 'EXECUTE_COMPLETE' &&
    [description.ParentChangeSetId, description.RootChangeSetId, description.RoleARN, description.DeploymentMode,
      description.OnStackFailure].every(value => value == null) &&
    [description.IncludeNestedStacks, description.ImportExistingResources].every(value => [undefined, false].includes(value)) &&
    (description.Capabilities === undefined || Array.isArray(description.Capabilities) && description.Capabilities.length === 0) &&
    (config === undefined || isRecord(config) && Object.keys(config).every(key => ['Mode', 'DisableRollback'].includes(key)) &&
      [undefined, 'STANDARD'].includes(config.Mode) && [undefined, false].includes(config.DisableRollback)), 'CHANGE_SET');
  const document = JSON.parse(plan.templateBody);
  const ids = Object.keys(plan.expectedResourceChanges);
  const changes = description.Changes;
  need(ids.length === 9 && Array.isArray(changes) && changes.length === ids.length &&
    new Set(changes.map(row => row?.ResourceChange?.LogicalResourceId)).size === ids.length && changes.every(row => {
      const change = row?.ResourceChange;
      const id = change?.LogicalResourceId;
      return row?.Type === 'Resource' && Object.hasOwn(plan.expectedResourceChanges, id) && plan.expectedResourceChanges[id] === 'Add' &&
        change.Action === 'Add' && change.ResourceType === document.Resources[id].Type && change.PhysicalResourceId === undefined &&
        change.ChangeSetId == null && change.ModuleInfo === undefined && change.PolicyAction === undefined &&
        [undefined, 'False'].includes(change.Replacement);
    }), 'RESOURCE_ACTIONS');
  const tags = description.Tags ?? [];
  const parameters = description.Parameters;
  const tagFields = Object.fromEntries(plan.create.Tags.map(({ Key, Value }) => [Key, Value]));
  const parameterKeys = plan.create.Parameters.map(row => row.ParameterKey);
  need(Array.isArray(tags) && tags.length === Object.keys(tagFields).length &&
    new Set(tags.map(tag => tag?.Key)).size === tags.length && tags.every(tag => Object.hasOwn(tagFields, tag.Key) && tag.Value === tagFields[tag.Key]) &&
    Array.isArray(parameters) && parameters.length === parameterKeys.length && new Set(parameters.map(row => row?.ParameterKey)).size === parameters.length &&
    parameters.every(row => parameterKeys.includes(row?.ParameterKey) && row.ResolvedValue === undefined &&
      (row.UsePreviousValue === true || row.UsePreviousValue === undefined && typeof row.ParameterValue === 'string') &&
      (row.ParameterValue === undefined || typeof row.ParameterValue === 'string' && sha(row.ParameterValue) === baseline.parameterHashes[row.ParameterKey])) &&
    isDeepStrictEqual(description.NotificationARNs ?? [], baseline.notificationArns) &&
    (description.RollbackConfiguration === undefined || isRecord(description.RollbackConfiguration) &&
      !description.RollbackConfiguration.MonitoringTimeInMinutes &&
      (description.RollbackConfiguration.RollbackTriggers ?? []).length === 0), 'UNCHANGED_EFFECTS');
  return ids;
}

/** Verify genuine post-execution readbacks for this exact acknowledged operation. No transport or writes. */
export function verifyFirstOpenRdsOnlyForwardTerminal({ describeChangeSet, describeStacks, getTemplate, listStackResources,
  ...input } = {}) {
  const { plan, arn, executeAt } = lineage(input);
  const ids = verifyChangeSet({ plan, arn, baseline: input.baseline, description: describeChangeSet });
  const statusReason = describeStacks?.Stacks?.[0]?.StackStatusReason;
  need(whole(describeStacks) && whole(getTemplate) && whole(listStackResources) &&
    (statusReason === undefined || typeof statusReason === 'string' &&
      !/\b(?:fail\w*|error|rollback|unable|partial|not deleted|could not|skipped)\b/i.test(statusReason)), 'STACK_TERMINAL');
  const snapshot = projectFirstOpenTrialStack({ stackId: plan.stackId, expectedTemplateSha256: plan.templateSha256,
    expectedTemplateBody: plan.templateBody, baseline: input.baseline, expectedSinceUtc: iso(executeAt),
    describeStacks, getTemplate, listStackResources });
  need(snapshot.stackStatus === 'UPDATE_COMPLETE' && Date.parse(snapshot.lastUpdatedAt) <= input.observedAt &&
    ids.every(id => snapshot.bindings[id]?.physicalId), 'STACK_BINDINGS');
  const facts = { state: 'confirmed', phase: 'forward', trialScopeSha256: input.scope.scopeSha256, windowKey,
    stackId: snapshot.stackId, changeSetArn: arn, stackStatus: snapshot.stackStatus, templateSha256: snapshot.templateSha256,
    predecessorTemplateSha256: input.baseline.templateSha256, startedAt: iso(executeAt), observedAt: iso(input.observedAt),
    lastUpdatedAt: snapshot.lastUpdatedAt, bindings: Object.freeze(Object.fromEntries(ids.map(id => [id, snapshot.bindings[id]]))),
    bindingsSha256: hash(snapshot.bindings), journalPrefixSha256,
    independentProviderReadbacksSha256: hash({ describeChangeSet, describeStacks, getTemplate, listStackResources }) };
  return Object.freeze({ receipt: Object.freeze({ ...facts, readbackSha256: hash(facts) }), snapshot });
}

/** Rebuild the expected disarm predecessor solely from this field's archived verified forward receipt. */
export function rehydrateFirstOpenRdsOnlyForwardInstalled({ scope, templateBytes, baseline, receipt, read = readFileSync } = {}) {
  const withdrawal = isFirstOpenRdsOnlyWithdrawalAuthority(scope);
  need((withdrawal ? scope.history.scopeSha256 === firstOpenRdsOnlyFreshReviewSha256 && scope.history.windowKey === windowKey &&
    scope.history.preflight.snapshot === baseline && scope.history.installationReceipt === receipt :
    isFirstOpenRdsOnlyFreshScope(scope) && scope.scopeSha256 === firstOpenRdsOnlyFreshReviewSha256 && scope.windowKey === windowKey &&
    scope.window.openedAt === openedAt) && typeof read === 'function' && isRecord(baseline) && hash(baseline) === expectedBaselineSha256,
    'ARCHIVED_SCOPE');
  const { readbackSha256, ...archived } = receipt ?? {};
  need(readbackSha256 === archivedInstallationSha256 && hash(archived) === archivedInstallationSha256 &&
    archived.state === 'confirmed' && archived.phase === 'forward' && archived.trialScopeSha256 === firstOpenRdsOnlyFreshReviewSha256 &&
    archived.windowKey === windowKey && archived.stackStatus === 'UPDATE_COMPLETE' &&
    archived.predecessorTemplateSha256 === baseline.templateSha256 && archived.journalPrefixSha256 === journalPrefixSha256,
    'ARCHIVED_RECEIPT');
  const plan = buildFirstOpenTrialRdsVerificationChangeSetRequests({ phase: 'forward', windowKey, templateBytes, baseline });
  need(plan.stackId === archived.stackId && plan.templateSha256 === archived.templateSha256, 'ARCHIVED_TEMPLATE');
  const document = JSON.parse(plan.templateBody);
  const newIds = Object.keys(plan.expectedResourceChanges);
  const bindings = { ...baseline.bindings, ...archived.bindings };
  need(newIds.length === 9 && Object.keys(baseline.bindings).length === 7 && Object.keys(bindings).length === 16 &&
    Object.keys(archived.bindings).length === newIds.length && newIds.every(id => !Object.hasOwn(baseline.bindings, id) &&
      archived.bindings[id]?.type === document.Resources[id].Type && archived.bindings[id].physicalId) &&
    new Set(Object.values(bindings).map(row => row.physicalId)).size === Object.keys(bindings).length &&
    hash(bindings) === archived.bindingsSha256, 'ARCHIVED_BINDINGS');

  let historical;
  const expected = buildFirstOpenRdsOnlyExpectedBaseline({ read(url) {
    const bytes = read(url);
    if (url.pathname.endsWith('/d2-6-step4-finish-c96a34b0521ff7b3/independent/response-010.json')) {
      [historical] = JSON.parse(bytes).result.Stacks;
    }
    return bytes;
  } });
  need(isRecord(historical) && hash(expected.snapshot) === expectedBaselineSha256, 'ARCHIVED_METADATA');

  // These are local expected planner inputs derived from the archived confirmation.
  // Neither their serializer nor the equivalent approved template is another provider observation.
  const snapshot = projectFirstOpenTrialStack({ stackId: plan.stackId, expectedTemplateSha256: plan.templateSha256,
    expectedTemplateBody: plan.templateBody, baseline, expectedSinceUtc: archived.startedAt,
    describeStacks: { Stacks: [{ StackId: archived.stackId, StackName: historical.StackName, StackStatus: archived.stackStatus,
      LastUpdatedTime: archived.lastUpdatedAt, Tags: historical.Tags, Parameters: historical.Parameters, Outputs: historical.Outputs,
      NotificationARNs: historical.NotificationARNs, EnableTerminationProtection: historical.EnableTerminationProtection }] },
    getTemplate: { TemplateBody: plan.templateBody },
    listStackResources: { StackResourceSummaries: Object.entries(bindings).map(([LogicalResourceId, row]) => ({
      LogicalResourceId, ResourceType: row.type, PhysicalResourceId: row.physicalId,
      ResourceStatus: Object.hasOwn(archived.bindings, LogicalResourceId) ? 'CREATE_COMPLETE' : 'UPDATE_COMPLETE',
    })) },
  });
  const planningEvidence = Object.freeze({ state: 'EXPECTED_DISARM_PREDECESSOR_FROM_ARCHIVED_FORWARD_CONFIRMATION',
    providerObservation: false, originalRawBytesRecovered: false, requiresCurrentDisarmPreExecuteStack: true,
    archivedForwardReceiptSha256: readbackSha256, archivedProviderReadbacksSha256: archived.independentProviderReadbacksSha256,
    bindingsSha256: archived.bindingsSha256, templateSha256: archived.templateSha256 });
  const sealedReceipt = Object.freeze({ ...archived, readbackSha256,
    bindings: Object.freeze(Object.fromEntries(newIds.map(id => [id, snapshot.bindings[id]]))) });
  return Object.freeze({ snapshot, receipt: sealedReceipt, planningEvidence });
}
