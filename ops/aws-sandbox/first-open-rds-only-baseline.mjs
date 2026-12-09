import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { projectFirstOpenTrialStack } from './first-open-shared-trial-changeset.mjs';
import { canonicalJson } from './scripts/verify-change-set-template.mjs';

const root = new URL('../../', import.meta.url);
const evidence = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const previous = '.local-secrets/d2-6-step4-finish-c96a34b0521ff7b3/independent/';
const purpose = 'nov30-rds-private-verification-';
const expiry = 'nov30-on-demand-console-confirmed-field.retention-disposition.';
const sources = {
  review: [evidence + purpose + 'execution.review.pending.json', '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a'],
  readiness: [evidence + purpose + 'readiness.result.json', '6bbf31159716e569e867ee7bba0c7ad630132ac3a4f46d37031811f68d79f144'],
  preStart: [evidence + purpose + 'execution.pre-start.result.json', '91153cee225bf4da67c7bc21e37dd30410081516d3f16da5faffb9d2f2ad1253'],
  original: [evidence + '04-platform-conditional-residue-cleanup.template.json', 'c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27'],
  metadata: [evidence + expiry + 'preflight.json', 'af5fa94ec1967ef1b6f8375b200f6734d767d2ea4a00cba96178e8ea8af2f1f1'],
  cleanup: [evidence + expiry + 'preflight-final.cleanup.confirmed.json', '0a171a96c06311da3fd065ec91903b081287db8c0b5bd4cef593caebd750653f'],
  retirement: [evidence + 'trial-20261130-1153.retire.readback.json', 'cd1768fea74f7fedf282e37d9b2a8d642b56230d4a7e0c03b9da3675a990379e'],
  historicalRequest: [previous + 'request-010.json', '228d4ec58ef57a3e9698b054dd3e4827cdfe5852af8e4b97276228b3edc82135'],
  historicalResponse: [previous + 'response-010.json', 'a48bc9f466e5e6ad6575a87e664090dd452f5c9cac4703b9051f0fe9fc8a93ee'],
};
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => sha(canonicalJson(value));

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_BASELINE_' + reason);
}

function checked(read, key) {
  const [file, expectedSha256] = sources[key];
  const bytes = read(new URL(file, root));
  need(bytes instanceof Uint8Array && sha(bytes) === expectedSha256, 'EVIDENCE_DIGEST_' + key.toUpperCase());
  return Buffer.from(bytes).toString('utf8');
}

function fact(rows, field, key) {
  const matches = rows.filter(row => row[field] === key);
  need(matches.length === 1 && matches[0].passed === true, 'READBACK_' + key.toUpperCase().replaceAll('-', '_'));
  return matches[0].evidence;
}

/** Reconstitute expected planning data, never a new DescribeStacks/ListStackResources observation. */
export function buildFirstOpenRdsOnlyExpectedBaseline({ read = readFileSync } = {}) {
  const readJson = key => JSON.parse(checked(read, key));
  const review = readJson('review');
  const readiness = readJson('readiness');
  const preStart = readJson('preStart');
  const latest = fact(readiness.rows, 'key', 'platformStack');
  const latestOriginal = fact(readiness.rows, 'key', 'platformOriginal');
  const latestBindings = fact(readiness.rows, 'key', 'platformBindings');
  const preStartStack = fact(preStart.checks, 'key', 'pre-start-stack');
  const preStartOriginal = fact(preStart.checks, 'key', 'pre-start-original');
  const preStartBindings = fact(preStart.checks, 'key', 'pre-start-bindings');
  const cleanup = readJson('cleanup');
  const retirement = readJson('retirement');
  const originalText = checked(read, 'original');
  const original = JSON.parse(originalText);
  const originalDigest = sources.original[1];
  const stackId = review.resources.stackId;
  const priorRow = readJson('metadata').proofs.find(row => row.id === 'platform-stack');

  need(review.evidence.receipt.sha256 === sources.readiness[1] && review.stages[0].predecessorTemplateSha256 === originalDigest &&
    readiness.result === 'READINESS_READBACK_PASSED' && readiness.passed === 20 && readiness.cloudWrites === 0 &&
    preStart.approvedScopeSha256 === sources.review[1] && preStart.numberOfMetadataRequests === 13 &&
    preStart.checksPassed === 13 && preStart.executionOpened === false && preStart.cloudWrites === 0, 'SCOPE');
  need(latest.stackId === stackId && latest.terminalMatches && latest.roleMatches && latest.roleArn === null &&
    latest.parametersMatch && latest.tagsMatch && latest.outputsMatch && preStartStack.stackStatus === 'UPDATE_COMPLETE' &&
    preStartStack.exactMetadata && priorRow?.accepted === true && priorRow.fact.stackId === stackId &&
    Date.parse(latest.lastUpdatedAt) <= Date.parse(cleanup.observedAt) &&
    Date.parse(cleanup.observedAt) <= Date.parse(readiness.finishedAtUtc) &&
    Date.parse(readiness.finishedAtUtc) <= Date.parse(preStart.completedAtUtc), 'METADATA_REFERENCE');
  need(latestOriginal.stage === 'Original' && latestOriginal.rawMatch && latestOriginal.canonicalMatch &&
    latestOriginal.rawSha256 === originalDigest && latestOriginal.canonicalSha256 === originalDigest &&
    preStartOriginal.exactOriginal && preStartOriginal.bytes === Buffer.byteLength(originalText) &&
    cleanup.stackId === stackId && cleanup.stackStatus === 'UPDATE_COMPLETE' && cleanup.templateSha256 === originalDigest &&
    retirement.stackId === stackId && retirement.stackStatus === 'UPDATE_COMPLETE', 'ORIGINAL_REFERENCE');

  const request = readJson('historicalRequest');
  const history = readJson('historicalResponse');
  const old = history.result?.Stacks?.[0];
  need(request.StackName === stackId && history.service === 'cloudformation' && history.operation === 'describe-stacks' &&
    history.result?.Stacks?.length === 1 && old.StackId === stackId && old.RoleARN == null &&
    old.StackStatus === 'UPDATE_COMPLETE' && Date.parse(old.LastUpdatedTime) < Date.parse(latest.lastUpdatedAt) &&
    Array.isArray(old.Tags) && Array.isArray(old.Parameters) && Array.isArray(old.Outputs) &&
    Array.isArray(old.NotificationARNs) && old.NotificationARNs.every(value => typeof value === 'string') &&
    typeof old.EnableTerminationProtection === 'boolean', 'HISTORICAL_METADATA');
  const tags = Object.fromEntries(old.Tags.map(({ Key, Value }) => [Key, Value]));
  const parameters = Object.fromEntries(old.Parameters.map(({ ParameterKey, ParameterValue }) => [ParameterKey, sha(ParameterValue)]));
  const outputs = old.Outputs.map(({ OutputKey, OutputValue, ExportName }) => [OutputKey, OutputValue, ExportName ?? null]).sort();
  need(Object.keys(tags).length === latest.tagCount && digest(tags) === latest.tagsSha256 &&
    latest.tagsSha256 === priorRow.fact.tagsSha256 && isDeepStrictEqual(parameters, priorRow.fact.parameterHashes) &&
    digest(outputs) === priorRow.fact.outputsSha256, 'HISTORICAL_METADATA_DRIFT');

  const logicalIds = Object.keys(original.Resources).sort();
  const bindings = Object.fromEntries(logicalIds.map(id => [id, retirement.bindings[id]]));
  const bindingsSha256 = sha(JSON.stringify(bindings));
  need(logicalIds.length === 7 && latestOriginal.logicalResourceCount === 7 &&
    logicalIds.every(id => bindings[id]?.type === original.Resources[id].Type &&
      typeof bindings[id].physicalId === 'string' && bindings[id].physicalId.length > 0) &&
    latestBindings.exactBindings && latestBindings.count === 7 && preStartBindings.count === 7 &&
    isDeepStrictEqual([...latestBindings.logicalIds].sort(), [...logicalIds].sort()) &&
    [review.evidence.originalBindingsSha256, latestBindings.bindingsSha256, preStartBindings.bindingsSha256,
      cleanup.unchangedBindingsSha256].every(expected => expected === bindingsSha256), 'PHYSICAL_BINDINGS');

  // This shape is internal to the planner. The actual post-Create DescribeStacks must match it.
  const snapshot = projectFirstOpenTrialStack({
    stackId, expectedTemplateSha256: originalDigest,
    describeStacks: { Stacks: [{ StackId: old.StackId, StackName: old.StackName, StackStatus: preStartStack.stackStatus,
      LastUpdatedTime: latest.lastUpdatedAt, Tags: old.Tags, Parameters: old.Parameters, Outputs: old.Outputs,
      NotificationARNs: old.NotificationARNs, EnableTerminationProtection: old.EnableTerminationProtection }] },
    getTemplate: { TemplateBody: originalText, StagesAvailable: ['Original'] },
    listStackResources: { StackResourceSummaries: logicalIds.map(id => ({
      LogicalResourceId: id, ResourceType: bindings[id].type, PhysicalResourceId: bindings[id].physicalId,
      ResourceStatus: 'UPDATE_COMPLETE',
    })) },
  });
  const facts = { state: 'EXPECTED_BASELINE_FROM_PINNED_EVIDENCE', freshProviderObservation: false,
    requiresIndependentForwardPreExecuteStack: true, stackId, logicalResources: logicalIds.length,
    lastUpdatedAt: snapshot.lastUpdatedAt, templateSha256: originalDigest, bindingsSha256, tagsSha256: snapshot.tagsSha256,
    historicalOptionalMetadata: true,
    evidenceSha256: Object.freeze(Object.fromEntries(Object.entries(sources).map(([key, [, sha256]]) => [key, sha256]))) };
  return Object.freeze({ snapshot, receipt: Object.freeze({ ...facts, readbackSha256: digest(facts) }) });
}
