import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { projectFirstOpenTrialStack } from './first-open-shared-trial-changeset.mjs';

const keys = [
  'identity', 'pre-start-stack', 'pre-start-original', 'pre-start-bindings', 'pre-start-policy',
  'pre-start-rds-name', 'source-name-before-create', 'source-eni-inventory',
  'sim-ec2-source-create-and-cleanup', 'sim-shell-lifecycle', 'sim-shell-forwarded-ec2-read',
  'sim-shell-eni-tag', 'sim-shell-eni-permission-and-delete',
];
const sha = value => createHash('sha256').update(value).digest('hex');
const rdsAbsent = new Set(['DBInstanceNotFound', 'DBInstanceNotFoundFault']);
const complete = response => response && typeof response === 'object' && response.IsTruncated !== true &&
  ['NextToken', 'nextToken', 'Marker', 'NextMarker'].every(key => response[key] == null);

function stop(code) {
  throw Error('T42_RDS_ONLY_NEXT_PREFLIGHT_' + code);
}

function checkedSimulation(parameters, result) {
  const decisions = result.EvaluationResults;
  if (!Array.isArray(decisions) || decisions.length !== parameters.ActionNames.length ||
      !parameters.ActionNames.every(action => decisions.filter(row =>
        row.EvalActionName?.toLowerCase() === action.toLowerCase()).length === 1) ||
      !decisions.every(row => row.EvalDecision === 'allowed' && !row.MissingContextValues?.length &&
        row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false &&
        row.OrganizationsDecisionDetail?.AllowedByOrganizations !== false)) stop('SIMULATION_UNCONFIRMED');
  return { simulationOnly: true, allowedActions: parameters.ActionNames.length };
}

export async function preflightFirstOpenRdsOnlyNext({ scope, expected, callRow, onResult = () => {} } = {}) {
  const deadlineMs = scope?.window.sourceReadyBy;
  const manifest = scope?.manifest;
  const baseline = expected?.snapshot;
  if (!manifest || !baseline || typeof callRow !== 'function' || !Number.isSafeInteger(deadlineMs) ||
      baseline.stackId !== manifest.resources.stackId ||
      baseline.templateSha256 !== manifest.stages[0].predecessorTemplateSha256) stop('CONTEXT');
  const rows = new Map(manifest.directAws.reads.map(row => [row.key, row]));
  let describeStacks;
  let getTemplate;
  let snapshot;
  for (const key of keys) {
    const row = rows.get(key);
    if (!row || JSON.stringify(row.parameters).includes('@')) stop('SELECTOR');
    let result;
    try {
      result = await callRow(key, { deadlineMs });
    } catch (error) {
      if (key === 'pre-start-rds-name' && rdsAbsent.has(error.awsErrorCode)) {
        onResult({ key, passed: true, providerCode: error.awsErrorCode });
        continue;
      }
      onResult({ key, passed: false, code: error.awsErrorCode ?? error.message });
      throw error;
    }
    try {
      if (!complete(result)) stop('INCOMPLETE');
      let evidence = {};
      if (key === 'identity') {
        const { account, principalArn, principalUserId } = manifest.identity;
        if (result.Account !== account || result.Arn !== principalArn || result.UserId !== principalUserId) stop('IDENTITY');
      } else if (key === 'pre-start-stack') {
        describeStacks = result;
      } else if (key === 'pre-start-original') {
        if (typeof result.TemplateBody !== 'string' || sha(result.TemplateBody) !== baseline.templateSha256 ||
            !result.StagesAvailable?.includes('Original')) stop('ORIGINAL_BYTES');
        getTemplate = result;
        evidence = { originalSha256: baseline.templateSha256 };
      } else if (key === 'pre-start-bindings') {
        snapshot = projectFirstOpenTrialStack({ stackId: baseline.stackId, expectedTemplateSha256: baseline.templateSha256,
          describeStacks, getTemplate, listStackResources: result, baseline });
        if (!isDeepStrictEqual(snapshot.bindings, baseline.bindings) ||
            Date.parse(snapshot.lastUpdatedAt) < Date.parse(baseline.lastUpdatedAt)) stop('BINDINGS');
        evidence = { originalResources: Object.keys(snapshot.bindings).length, originalLastUpdate: snapshot.lastUpdatedAt };
      } else if (key === 'pre-start-policy') {
        if (result.StackPolicyBody !== undefined) stop('STACK_POLICY');
      } else if (key === 'pre-start-rds-name') {
        stop('RDS_NAME_UNCONFIRMED');
      } else if (key === 'source-name-before-create' || key === 'source-eni-inventory') {
        const found = key === 'source-name-before-create' ? result.SecurityGroups : result.NetworkInterfaces;
        if (!Array.isArray(found) || found.length !== 0) stop('SOURCE_NAME_OR_INTERFACE');
        evidence = { count: 0 };
      } else {
        evidence = checkedSimulation(row.parameters, result);
      }
      onResult({ key, passed: true, ...evidence });
    } catch (error) {
      onResult({ key, passed: false, code: error.message });
      throw error;
    }
  }
  return Object.freeze({ snapshot, checksPassed: keys.length });
}
