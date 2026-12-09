import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseCloudFormationTemplateDocument } from './scripts/cloudformation-template-document.mjs';
import { assertExactChangeSetTemplate, canonicalJson } from './scripts/verify-change-set-template.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const stackPrefix = 'arn:aws:cloudformation:' + region + ':' + account + ':';
const platformStack = stackPrefix + 'stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7';
const cellStack = stackPrefix + 'stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1';
const cellRole = 'arn:aws:iam::' + account + ':role/TechlongSandboxFirstAcceptanceCellExecutionRole';
const original = {
  platform: 'c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27',
  cell: '42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355',
};
const stageDigests = {
  forward: 'c1edb62d6c7077720eb93d3d5f2e2fc5b10fe77d2c65dc227d6fd9b5e57798f9',
  disarm: '9acb5194b2fc676153c33303d3907500b5f1f4abbc6a104f2045e3f532402cca',
  retire: '6a42fd1dbe4dd4ccbca68b4121e7687d694e991bf6a2d5a6c795972bf4ec334f',
  armedRetirement: 'e531dc2547967b26257ef328cdf6843270bdf8fb3c2bd6b7bb55024c3b5d95d6',
  cleanup: original.platform,
};
const predecessorDigests = {
  forward: original.platform, disarm: stageDigests.forward,
  retire: stageDigests.disarm, cleanup: stageDigests.armedRetirement,
};
const residueReviewSha256 = 'cf268b32244742feeb6d5575b7de081d179e2a683cb0b86b9b62518256b78df0';
const beforePlans = new WeakMap();
const stackSnapshots = new WeakMap();
const residueArmSnapshots = new WeakMap();
const terminalResources = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE']);
const parameters = ['ControllerLease', 'HostingExpiresAt'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const sameKeys = (a, b) => isDeepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort());
const absent = value => value == null || value === '';
const noPaging = value => record(value) && absent(value.NextToken) && absent(value.nextToken);

function requireProof(condition, reason) {
  if (!condition) throw Error('T42_CHANGESET_' + reason);
}

function time(value) {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
  requireProof(Number.isFinite(ms), 'INVALID_PROVIDER_TIME');
  return ms;
}

function exactTemplate(bytes, expectedSha256, size) {
  requireProof((typeof bytes === 'string' || bytes instanceof Uint8Array) && digest(expectedSha256),
    'INLINE_TEMPLATE');
  const raw = Buffer.from(bytes);
  requireProof(raw.length > 0 && raw.length <= 51_200 && (size === undefined || size === raw.length) &&
    sha(raw) === expectedSha256, 'INLINE_TEMPLATE_DIGEST');
  const body = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  requireProof(Buffer.from(body).equals(raw), 'INLINE_TEMPLATE_FIDELITY');
  return { body, document: parseCloudFormationTemplateDocument(body), sha256: expectedSha256 };
}

function indexed(rows, key, check, project) {
  requireProof(Array.isArray(rows) && rows.every(row => record(row) && typeof row[key] === 'string' &&
    row[key].length > 0 && check(row)) && new Set(rows.map(row => row[key])).size === rows.length, 'INVALID_METADATA_ROWS');
  return Object.fromEntries(rows.map(row => [row[key], project(row)]));
}

function readStackMetadata(describeStacks, stackId, document) {
  requireProof(stackId === platformStack || stackId === cellStack, 'STACK_SCOPE');
  const role = stackId === platformStack ? 'platform' : 'cell';
  requireProof(noPaging(describeStacks) && Array.isArray(describeStacks.Stacks) && describeStacks.Stacks.length === 1, 'STACK_LIST');
  const [row] = describeStacks.Stacks;
  requireProof(row?.StackId === stackId && row.StackName === stackId.split('/')[1] &&
    row.StackStatus === 'UPDATE_COMPLETE' && (row.RoleARN ?? null) === (role === 'cell' ? cellRole : null), 'STACK_STATE');
  requireProof((row.NotificationARNs === undefined || Array.isArray(row.NotificationARNs) &&
    row.NotificationARNs.every(value => typeof value === 'string')) &&
    [undefined, true, false].includes(row.EnableTerminationProtection), 'STACK_METADATA_SHAPE');
  const parameterHashes = indexed(row.Parameters ?? [], 'ParameterKey',
    entry => typeof entry.ParameterValue === 'string' && entry.ResolvedValue === undefined, entry => sha(entry.ParameterValue));
  const tags = indexed(row.Tags ?? [], 'Key', entry => typeof entry.Value === 'string', entry => entry.Value);
  const outputs = indexed(row.Outputs ?? [], 'OutputKey',
    entry => typeof entry.OutputValue === 'string' && (entry.ExportName === undefined || typeof entry.ExportName === 'string'),
    entry => entry.ExportName === undefined ? { value: entry.OutputValue } : { value: entry.OutputValue, export: entry.ExportName });
  requireProof(sameKeys(parameterHashes, document.Parameters ?? {}) && sameKeys(outputs, document.Outputs ?? {}), 'STACK_SCHEMA');
  for (const [key, definition] of Object.entries(document.Outputs ?? {})) {
    const exportName = definition.Export?.Name;
    requireProof(exportName === undefined ? outputs[key].export === undefined :
      typeof exportName === 'string' ? outputs[key].export === exportName :
        typeof outputs[key].export === 'string' && outputs[key].export.length > 0, 'STACK_EXPORT');
  }
  return {
    stackId, role, stackStatus: row.StackStatus, roleArn: row.RoleARN ?? null,
    lastUpdatedAt: new Date(time(row.LastUpdatedTime)).toISOString(),
    tagsSha256: sha(canonicalJson(tags)),
    stackTags: Object.entries(tags).filter(([key]) => !key.toLowerCase().startsWith('aws:'))
      .map(([Key, Value]) => Object.freeze({ Key, Value })),
    parameterHashes, outputs, notificationArns: [...(row.NotificationARNs ?? [])],
    terminationProtection: row.EnableTerminationProtection ?? null,
  };
}

function originalBody(response) {
  requireProof(noPaging(response) && typeof response.TemplateBody === 'string' &&
    (response.StagesAvailable === undefined ||
      (Array.isArray(response.StagesAvailable) && response.StagesAvailable.includes('Original'))), 'ORIGINAL_RESPONSE');
  return response.TemplateBody;
}

function collectBindings(response, document) {
  requireProof(noPaging(response) && Array.isArray(response.StackResourceSummaries), 'RESOURCE_LIST');
  const rows = response.StackResourceSummaries.filter(row => row?.ResourceStatus !== 'DELETE_COMPLETE');
  const bindings = indexed(rows, 'LogicalResourceId', row => terminalResources.has(row.ResourceStatus) &&
    typeof row.PhysicalResourceId === 'string' && row.PhysicalResourceId.length > 0 &&
    document.Resources?.[row.LogicalResourceId]?.Type === row.ResourceType,
  row => Object.freeze({ type: row.ResourceType, physicalId: row.PhysicalResourceId }));
  requireProof(sameKeys(bindings, document.Resources ?? {}), 'PHYSICAL_RESOURCE_SCOPE');
  return Object.freeze(bindings);
}

/** Baseline Originals need the pinned raw bytes. Applied stages permit equivalent provider formatting. */
export function projectFirstOpenTrialStack({
  describeStacks, getTemplate, listStackResources, stackId, expectedTemplateSha256, expectedTemplateBody,
  baseline, expectedSinceUtc,
} = {}) {
  const body = originalBody(getTemplate);
  const observedOriginalRawSha256 = sha(body);
  const side = stackId === platformStack ? 'platform' : 'cell';
  const { document } = expectedTemplateBody === undefined
    ? exactTemplate(body, original[side])
    : exactTemplate(expectedTemplateBody, expectedTemplateSha256);
  requireProof(expectedTemplateBody !== undefined ||
    expectedTemplateSha256 === original[side], 'UNPINNED_BASELINE_ORIGINAL');
  const canonicalTemplateSha256 = assertExactChangeSetTemplate(document, getTemplate);
  const metadata = readStackMetadata(describeStacks, stackId, document);
  if (expectedSinceUtc !== undefined) {
    requireProof(time(metadata.lastUpdatedAt) >= Math.floor(time(expectedSinceUtc) / 1000) * 1000, 'STALE_AFTER_EXECUTE');
  }
  const bindings = listStackResources === undefined ? null : collectBindings(listStackResources, document);
  if (baseline !== undefined) {
    const previous = stackSnapshots.get(baseline);
    requireProof(previous && baseline.stackId === stackId &&
      isDeepStrictEqual(metadata.parameterHashes, baseline.parameterHashes) &&
      metadata.tagsSha256 === baseline.tagsSha256 && isDeepStrictEqual(metadata.notificationArns, baseline.notificationArns) &&
      metadata.terminationProtection === baseline.terminationProtection, 'STACK_METADATA_DRIFT');
    if (expectedSinceUtc !== undefined) {
      requireProof(time(metadata.lastUpdatedAt) > time(baseline.lastUpdatedAt), 'STALE_PREDECESSOR_TIMESTAMP');
    }
    for (const [id, value] of Object.entries(baseline.outputs)) {
      if (document.Outputs?.[id] && isDeepStrictEqual(previous.document.Outputs[id], document.Outputs[id])) {
        requireProof(isDeepStrictEqual(value, metadata.outputs[id]), 'RETAINED_OUTPUT_DRIFT');
      }
    }
    for (const [id, value] of Object.entries(baseline.bindings ?? {})) {
      if (document.Resources?.[id]) requireProof(isDeepStrictEqual(value, bindings?.[id]), 'RETAINED_RESOURCE_REPLACED');
    }
  }
  Object.freeze(metadata.stackTags);
  Object.freeze(metadata.parameterHashes);
  Object.freeze(metadata.notificationArns);
  for (const output of Object.values(metadata.outputs)) Object.freeze(output);
  Object.freeze(metadata.outputs);
  const snapshot = Object.freeze({
    ...metadata, templateSha256: expectedTemplateSha256, observedOriginalRawSha256, canonicalTemplateSha256, bindings,
  });
  stackSnapshots.set(snapshot, { document });
  return snapshot;
}

function phaseName(windowKey, stage) {
  const matched = /^(?:t42p-)?(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(windowKey);
  requireProof(matched, 'WINDOW_KEY');
  const [, year, month, day, hour, minute] = matched;
  const ym = year + '-' + month + '-' + day + 'T' + hour + ':' + minute;
  const clock = Date.parse(ym + ':00Z');
  requireProof(Number.isFinite(clock) && new Date(clock).toISOString().slice(0, 16) === ym, 'WINDOW_KEY');
  return 't42p-' + year + month + day + '-' + hour + minute + '-' + stage;
}

function changedKeys(before, after) {
  return [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .filter(key => !isDeepStrictEqual(before?.[key], after?.[key]));
}

function createPlan({ id, name, selected, baseline, expectedResourceChanges, residueApprovalSha256, rdsVerification = false }) {
  const { document: from } = stackSnapshots.get(baseline);
  const to = selected.document;
  requireProof(isDeepStrictEqual(from.Parameters, to.Parameters) &&
    isDeepStrictEqual(Object.keys(to.Parameters ?? {}).sort(), parameters), 'PARAMETER_SCOPE');
  const changes = Object.fromEntries(changedKeys(from.Resources, to.Resources).map(key =>
    [key, !Object.hasOwn(from.Resources, key) ? 'Add' : !Object.hasOwn(to.Resources, key) ? 'Remove' : 'Modify']));
  requireProof(Object.keys(changes).length > 0 && isDeepStrictEqual(changes, expectedResourceChanges), 'REVIEWED_RESOURCE_SCOPE');
  const create = Object.freeze({
    StackName: platformStack, ChangeSetName: name, ClientToken: name + '-create', ChangeSetType: 'UPDATE',
    IncludeNestedStacks: false, ImportExistingResources: false,
    Parameters: Object.freeze(parameters.map(ParameterKey => Object.freeze({ ParameterKey, UsePreviousValue: true }))),
    Tags: baseline.stackTags, TemplateBody: selected.body,
  });
  const plan = Object.freeze({
    stage: id, stackId: platformStack, changeSetName: name, create,
    templateBody: selected.body, templateSha256: selected.sha256, expectedResourceChanges: Object.freeze(changes),
  });
  beforePlans.set(plan, { baseline, from, to, residueApprovalSha256, rdsVerification });
  return plan;
}

export function buildFirstOpenTrialChangeSetRequests({
  stage, windowKey, templateBytes, baseline, allowPolicyArm = false, separateCleanupApproval = false,
} = {}) {
  const previous = stackSnapshots.get(baseline);
  const id = stage?.id;
  requireProof(previous && baseline.stackId === platformStack && Object.hasOwn(predecessorDigests, id) &&
    baseline.templateSha256 === predecessorDigests[id] && stage.create?.request?.StackName === platformStack &&
    stage.execute?.request?.StackName === platformStack, 'PREDECESSOR_SCOPE');
  requireProof(id !== 'cleanup' || separateCleanupApproval === true, 'CLEANUP_REQUIRES_SEPARATE_APPROVAL');
  const armed = id === 'retire' && stage.template.sha256 === stageDigests.armedRetirement;
  requireProof(armed ? allowPolicyArm === true : stage.template.sha256 === stageDigests[id], 'UNAPPROVED_STAGE_DIGEST');
  const selected = exactTemplate(templateBytes, stage.template.sha256, stage.template.bytes);
  return createPlan({ id, name: phaseName(windowKey, id), selected, baseline, expectedResourceChanges: stage.expectedResourceChanges });
}

const rdsVerificationTemplates = {
  forward: 'ffea610db8bee4ee1b13ea8b013bdd5c3aaff40f5199578c480fe998dad06093',
  disarm: '01d5e1ce1c04f2c3dac44fb312a7cd402706d82c7593423ff314607cd1e299a6',
  retire: original.platform,
};
const rdsVerificationPredecessors = {
  forward: original.platform, disarm: rdsVerificationTemplates.forward, retire: rdsVerificationTemplates.disarm,
};
const rdsVerificationResources = [
  'FirstOpenPostgresDatabase', 'FirstOpenPostgresParameters', 'FirstOpenPostgresSecurityGroup',
  'FirstOpenPostgresSubnetGroup', 'FirstOpenSharedRdsRouteTable', 'FirstOpenSharedRdsSubnetA',
  'FirstOpenSharedRdsSubnetB', 'FirstOpenSharedRdsSubnetRouteA', 'FirstOpenSharedRdsSubnetRouteB',
];

/** Render one sealed RDS-only stage. The caller must check the approved run and withdrawal gates. */
export function buildFirstOpenTrialRdsVerificationChangeSetRequests({ phase, windowKey, templateBytes, baseline } = {}) {
  const previous = stackSnapshots.get(baseline);
  requireProof(Object.hasOwn(rdsVerificationPredecessors, phase) && previous && baseline.stackId === platformStack &&
    baseline.bindings !== null && baseline.stackStatus === 'UPDATE_COMPLETE' &&
    baseline.templateSha256 === rdsVerificationPredecessors[phase] &&
    baseline.canonicalTemplateSha256 === rdsVerificationPredecessors[phase], 'RDS_VERIFICATION_PREDECESSOR');
  const selected = exactTemplate(templateBytes, rdsVerificationTemplates[phase]);
  requireProof(isDeepStrictEqual(changedKeys(previous.document, selected.document), ['Resources']), 'RDS_VERIFICATION_TEMPLATE_FIELDS');
  const planned = phase === 'disarm' ? { FirstOpenPostgresDatabase: 'Modify' } :
    Object.fromEntries(rdsVerificationResources.map(id => [id, phase === 'forward' ? 'Add' : 'Remove']));
  return createPlan({
    id: phase, name: phaseName(windowKey, phase), selected, baseline, expectedResourceChanges: planned, rdsVerification: true,
  });
}

/** Build only the separately approved two-stage disposal of the ten existing Nov 30 resources. */
export function buildFirstOpenTrialResidueChangeSetRequests({ reviewBytes, phase, templateBytes, baseline, approvalSha256 } = {}) {
  requireProof(reviewBytes instanceof Uint8Array && sha(reviewBytes) === residueReviewSha256 && digest(approvalSha256) &&
    approvalSha256 !== residueReviewSha256 && ['arm', 'cleanup'].includes(phase), 'RESIDUE_REVIEW_SCOPE');
  const review = JSON.parse(Buffer.from(reviewBytes));
  const stage = review.requests.stages.find(row => row.id === phase);
  const previous = stackSnapshots.get(baseline);
  const arm = phase === 'arm';
  requireProof(previous && baseline.stackId === platformStack && baseline.templateSha256 === stage.predecessor.sha256 &&
    baseline.canonicalTemplateSha256 === stage.predecessor.sha256 && stage.create.input.StackName === platformStack &&
    stage.execute.input.StackName === platformStack, 'RESIDUE_PREDECESSOR_SCOPE');
  if (!arm) {
    requireProof(residueArmSnapshots.get(baseline) === approvalSha256, 'RESIDUE_ARM_READBACK_REQUIRED');
  }
  const selected = exactTemplate(templateBytes, stage.template.sha256);
  const from = previous.document;
  const to = selected.document;
  requireProof(isDeepStrictEqual(changedKeys(from, to), ['Resources']), 'RESIDUE_TEMPLATE_FIELDS');
  requireProof(review.facts.retained.length === 10 && isDeepStrictEqual(stage.expected.logicalIds,
    review.facts.retained.map(row => row.logicalId)) && review.facts.retained.every(({ logicalId, type, physicalId }) =>
    isDeepStrictEqual(baseline.bindings?.[logicalId], { type, physicalId }) && from.Resources[logicalId]?.Type === type &&
    from.Resources[logicalId]?.UpdateReplacePolicy === 'Retain' &&
    (arm ? from.Resources[logicalId].DeletionPolicy === 'Retain' && to.Resources[logicalId]?.DeletionPolicy === 'Delete' &&
      isDeepStrictEqual(changedKeys(from.Resources[logicalId], to.Resources[logicalId]), ['DeletionPolicy']) :
      from.Resources[logicalId].DeletionPolicy === 'Delete' && !Object.hasOwn(to.Resources, logicalId))), 'RESIDUE_PHYSICAL_BINDING');
  const name = stage.create.input.ChangeSetName;
  requireProof(name === 't42p-20261130-1153-residue-' + phase && stage.create.input.ClientToken === name + '-create' &&
    stage.execute.input.ClientRequestToken === name + '-execute', 'RESIDUE_CHANGE_SET_NAME');
  return createPlan({ id: phase, name, selected, baseline, residueApprovalSha256: approvalSha256,
    expectedResourceChanges: Object.fromEntries(stage.expected.logicalIds.map(id => [id, arm ? 'Modify' : 'Remove'])) });
}

function exactArn(plan, arn) {
  const prefix = stackPrefix + 'changeSet/' + plan.changeSetName + '/';
  return typeof arn === 'string' && arn.startsWith(prefix) &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(arn.slice(prefix.length));
}

function residuePolicyTarget(target) {
  const value = (reported, expected) => reported === undefined || reported === expected || reported === JSON.stringify(expected);
  return target.Attribute === 'DeletionPolicy' && (target.Path === undefined || target.Path === '/DeletionPolicy') &&
    (target.AttributeChangeType === undefined || target.AttributeChangeType === 'Modify') &&
    value(target.BeforeValue, 'Retain') && value(target.AfterValue, 'Delete');
}

export function confirmFirstOpenTrialChangeSetCreate({ plan, response } = {}) {
  const previous = beforePlans.get(plan);
  requireProof(previous && response?.StackId === plan.stackId && exactArn(plan, response.Id) &&
    (previous.changeSetArn === undefined || previous.changeSetArn === response.Id), 'CREATE_ACK_SCOPE');
  previous.changeSetArn = response.Id;
  return response.Id;
}

function changeSetState(plan, arn, response, executionStatus) {
  const configuration = response?.DeploymentConfig;
  const standard = configuration === undefined || (record(configuration) &&
    Object.keys(configuration).every(key => key === 'Mode' || key === 'DisableRollback') &&
    [undefined, 'STANDARD'].includes(configuration.Mode) && [undefined, false].includes(configuration.DisableRollback));
  requireProof(exactArn(plan, arn) && noPaging(response) && response.ChangeSetId === arn &&
    response.ChangeSetName === plan.changeSetName && response.StackId === plan.stackId &&
    (response.StackName === undefined || response.StackName === plan.stackId.split('/')[1]) &&
    response.Status === 'CREATE_COMPLETE' && response.ExecutionStatus === executionStatus &&
    standard && response.DeploymentMode === undefined && response.OnStackFailure === undefined &&
    absent(response.ParentChangeSetId) && absent(response.RootChangeSetId) &&
    [false, undefined].includes(response.IncludeNestedStacks) && [false, undefined].includes(response.ImportExistingResources) &&
    (response.Capabilities === undefined || (Array.isArray(response.Capabilities) && response.Capabilities.length === 0)) &&
    response.RoleARN == null, 'CHANGE_SET_STATE');
}

function verifyProviderChanges(plan, previous, response) {
  const expected = plan.expectedResourceChanges;
  const rows = response.Changes;
  requireProof(Array.isArray(rows) && rows.length === Object.keys(expected).length &&
    new Set(rows.map(row => row?.ResourceChange?.LogicalResourceId)).size === rows.length, 'PROVIDER_CHANGE_LIST');
  for (const row of rows) {
    const resource = row?.ResourceChange;
    const id = resource?.LogicalResourceId;
    const from = previous.from.Resources[id];
    const to = previous.to.Resources[id];
    const action = expected[id];
    requireProof(row?.Type === 'Resource' && Object.hasOwn(expected, id) && resource.Action === action &&
      resource.ResourceType === (to ?? from).Type && absent(resource.ChangeSetId) && resource.ModuleInfo === undefined &&
      !(typeof resource.PolicyAction === 'string' && resource.PolicyAction.startsWith('Replace')) &&
      (resource.PhysicalResourceId === undefined ||
        (from && (!previous.baseline.bindings?.[id] || previous.baseline.bindings[id].physicalId === resource.PhysicalResourceId))),
    'PROVIDER_RESOURCE_SCOPE');
    if (action === 'Remove') {
      requireProof([undefined, 'False'].includes(resource.Replacement) &&
        [undefined, 'Delete'].includes(resource.PolicyAction) && [undefined, 'Delete'].includes(from.DeletionPolicy) &&
        (previous.residueApprovalSha256 === undefined && !previous.rdsVerification || resource.PolicyAction === 'Delete'),
      'UNAPPROVED_REMOVE_POLICY');
    } else if (action === 'Add') {
      requireProof([undefined, 'False'].includes(resource.Replacement) && resource.PolicyAction === undefined, 'UNAPPROVED_ADD_POLICY');
    } else {
      const attributes = changedKeys(from, to);
      const properties = changedKeys(from.Properties, to.Properties);
      const residueArm = previous.residueApprovalSha256 !== undefined;
      // PolicyAction describes a physical effect. The exact arm step only changes a template declaration.
      const policyAction = residueArm ? resource.PolicyAction === undefined : [undefined, 'Delete'].includes(resource.PolicyAction);
      requireProof(resource.Replacement === 'False' && policyAction &&
        Array.isArray(resource.Scope) && resource.Scope.length > 0 &&
        resource.Scope.every(attribute => attributes.includes(attribute)) &&
        (!residueArm || isDeepStrictEqual(resource.Scope, ['DeletionPolicy'])) &&
        Array.isArray(resource.Details) && resource.Details.length > 0 && resource.Details.every(detail => {
          const target = detail?.Target;
          if (!target || !attributes.includes(target.Attribute) ||
            ![undefined, 'Never'].includes(target.RequiresRecreation)) return false;
          if (residueArm && !residuePolicyTarget(target)) return false;
          if (target.Attribute !== 'Properties') return target.Name === undefined || target.Name === null;
          const propertyFromPath = typeof target.Path === 'string' ? /^\/Properties\/([^/]+)/.exec(target.Path)?.[1] : undefined;
          return properties.includes(target.Name ?? propertyFromPath) &&
            (propertyFromPath === undefined || properties.includes(propertyFromPath));
        }), 'UNAPPROVED_MODIFY_SCOPE');
    }
  }
}

export function verifyFirstOpenTrialChangeSetBeforeExecute({
  plan, changeSetArn, describeChangeSet, getTemplate, current,
} = {}) {
  const previous = beforePlans.get(plan);
  requireProof(previous && previous.changeSetArn === changeSetArn, 'MISSING_CREATE_ACK');
  changeSetState(plan, changeSetArn, describeChangeSet, 'AVAILABLE');
  verifyProviderChanges(plan, previous, describeChangeSet);
  const describedTags = indexed(describeChangeSet.Tags ?? [], 'Key', row => typeof row.Value === 'string', row => row.Value);
  requireProof(isDeepStrictEqual(describedTags, Object.fromEntries(plan.create.Tags.map(({ Key, Value }) => [Key, Value]))),
    'CHANGE_SET_TAG_DRIFT');
  const describedParameters = indexed(describeChangeSet.Parameters, 'ParameterKey',
    row => row.ResolvedValue === undefined &&
      (row.UsePreviousValue === true || (row.UsePreviousValue === undefined && typeof row.ParameterValue === 'string')) &&
      (row.ParameterValue === undefined || typeof row.ParameterValue === 'string' &&
        sha(row.ParameterValue) === previous.baseline.parameterHashes[row.ParameterKey]), () => true);
  requireProof(isDeepStrictEqual(Object.keys(describedParameters).sort(), parameters), 'CHANGE_SET_PARAMETER_DRIFT');
  requireProof(isDeepStrictEqual(describeChangeSet.NotificationARNs ?? [], previous.baseline.notificationArns) &&
    (describeChangeSet.RollbackConfiguration === undefined ||
      (record(describeChangeSet.RollbackConfiguration) && !describeChangeSet.RollbackConfiguration.MonitoringTimeInMinutes &&
        (describeChangeSet.RollbackConfiguration.RollbackTriggers ?? []).length === 0)), 'CHANGE_SET_FURTHER_EFFECTS');
  originalBody(getTemplate);
  assertExactChangeSetTemplate(plan.templateBody, getTemplate);
  const metadata = stackSnapshots.has(current) ? current : readStackMetadata(current, plan.stackId, previous.from);
  const stable = ['stackId', 'roleArn', 'stackStatus', 'lastUpdatedAt', 'tagsSha256', 'parameterHashes',
    'notificationArns', 'terminationProtection', 'outputs'];
  requireProof(stable.every(key => isDeepStrictEqual(metadata[key], previous.baseline[key])), 'STACK_CHANGED_BEFORE_EXECUTE');
  if (previous.residueApprovalSha256 !== undefined || previous.rdsVerification) previous.previewVerified = true;
  return Object.freeze({
    StackName: plan.stackId, ChangeSetName: changeSetArn,
    ClientRequestToken: plan.changeSetName + '-execute', DisableRollback: false,
  });
}

export function verifyFirstOpenTrialChangeSetAfterExecute({
  plan, changeSetArn, describeChangeSet, describeStacks, getTemplate, listStackResources, expectedSinceUtc,
} = {}) {
  const previous = beforePlans.get(plan);
  requireProof(previous && previous.changeSetArn === changeSetArn &&
    listStackResources !== undefined && expectedSinceUtc !== undefined, 'POST_EXECUTE_EVIDENCE_REQUIRED');
  changeSetState(plan, changeSetArn, describeChangeSet, 'EXECUTE_COMPLETE');
  if (previous.residueApprovalSha256 !== undefined || previous.rdsVerification) {
    requireProof(previous.previewVerified === true, previous.rdsVerification ? 'RDS_VERIFICATION_PREVIEW_REQUIRED' : 'RESIDUE_PREVIEW_REQUIRED');
    const statusReason = describeStacks?.Stacks?.[0]?.StackStatusReason;
    requireProof(statusReason === undefined || typeof statusReason === 'string' &&
      !/\b(?:fail\w*|error|rollback|unable|partial|not deleted|could not|skipped)\b/i.test(statusReason),
    previous.rdsVerification ? 'RDS_VERIFICATION_TERMINAL_FAILURE' : 'RESIDUE_TERMINAL_FAILURE');
    verifyProviderChanges(plan, previous, describeChangeSet);
  }
  const snapshot = projectFirstOpenTrialStack({
    describeStacks, getTemplate, listStackResources, stackId: plan.stackId,
    expectedTemplateSha256: plan.templateSha256, expectedTemplateBody: plan.templateBody,
    baseline: previous.baseline, expectedSinceUtc,
  });
  if (previous.residueApprovalSha256 !== undefined && plan.stage === 'arm') {
    residueArmSnapshots.set(snapshot, previous.residueApprovalSha256);
  }
  return snapshot;
}
