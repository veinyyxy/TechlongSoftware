import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import {
  buildFirstOpenTrialChangeSetRequests,
  buildFirstOpenTrialRdsVerificationChangeSetRequests,
  buildFirstOpenTrialResidueChangeSetRequests,
  confirmFirstOpenTrialChangeSetCreate,
  projectFirstOpenTrialStack,
  verifyFirstOpenTrialChangeSetAfterExecute,
  verifyFirstOpenTrialChangeSetBeforeExecute,
} from '../ops/aws-sandbox/first-open-shared-trial-changeset.mjs';
import { canonicalJson } from '../ops/aws-sandbox/scripts/verify-change-set-template.mjs';

const reviewRoot = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const file = relative => new URL(relative, reviewRoot);
const reviewFile = file('execution.review.json');
const tested = (name, run) => test(name, { skip: !existsSync(reviewFile) && 'Local pinned parent review absent' }, run);
const residueReviewFile = file('nov30-on-demand-console-confirmed-field.retention-disposition.pending.json');
const testedResidue = (name, run) => test(name, { skip: !existsSync(residueReviewFile) && 'Local pinned residue review absent' }, run);
const rdsReviewFile = file('nov30-rds-private-verification-readiness.pending.json');
const windowKey = '20261129-1050';
const stackName = 'techlong-sandbox-platform-hosting-v1';
const oldTime = '2026-11-29T15:20:00Z';
const executeTime = '2026-11-29T15:50:01.216Z';
const afterTime = '2026-11-29T15:51:00Z';
const tags = [{ Key: 'Owner', Value: 'fixture' }, { Key: 'aws:cloudformation:stack-name', Value: stackName }];
const parameters = [{ ParameterKey: 'ControllerLease', ParameterValue: 'fixture-lease' },
  { ParameterKey: 'HostingExpiresAt', ParameterValue: '2026-11-29T16:00:00.000Z' }];
const original = raw => ({ TemplateBody: raw.toString('utf8'), StagesAvailable: ['Original'] });

function fixtures() {
  const review = JSON.parse(readFileSync(reviewFile));
  const raw = readFileSync(file(review.residue.optional.update.template.file));
  const document = JSON.parse(raw);
  const id = review.stackBaseline.platform;
  const old = stacks(id, document, oldTime);
  const baseline = projectFirstOpenTrialStack({
    describeStacks: old, getTemplate: original(raw), stackId: id,
    expectedTemplateSha256: review.stackBaseline.originalSha256.platform,
    listStackResources: resources(document),
  });
  return { review, raw, document, id, old, baseline };
}

function stacks(id, document, lastUpdatedAt) {
  return { Stacks: [{ StackId: id, StackName: stackName, StackStatus: 'UPDATE_COMPLETE', LastUpdatedTime: lastUpdatedAt,
    Tags: tags, Parameters: parameters, Outputs: Object.entries(document.Outputs ?? {}).map(([OutputKey, row]) => ({
      OutputKey, OutputValue: 'fixture-' + OutputKey,
      ...(row.Export ? { ExportName: typeof row.Export.Name === 'string' ? row.Export.Name : 'fixture-export-' + OutputKey } : {}),
    })),
  }] };
}

function resources(document, bindings = {}) {
  return { StackResourceSummaries: Object.entries(document.Resources).map(([LogicalResourceId, row]) => ({
    LogicalResourceId, ResourceType: row.Type, PhysicalResourceId: bindings[LogicalResourceId]?.physicalId ?? 'physical-' + LogicalResourceId,
    ResourceStatus: 'UPDATE_COMPLETE',
  })) };
}

function modifiedKeys(before, after) {
  return [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .filter(key => !isDeepStrictEqual(before?.[key], after?.[key]));
}

function makeStage(stage, baseline, prior, opts = {}) {
  const templateBytes = opts.templateBytes ?? readFileSync(file(stage.template.file));
  const target = JSON.parse(templateBytes);
  const plan = opts.reviewBytes
    ? buildFirstOpenTrialResidueChangeSetRequests({ ...opts, phase: stage.id, templateBytes, baseline })
    : opts.rdsVerification
      ? buildFirstOpenTrialRdsVerificationChangeSetRequests({ phase: stage.id, windowKey, templateBytes, baseline })
      : buildFirstOpenTrialChangeSetRequests({ stage, windowKey, templateBytes, baseline, ...opts });
  const arn = confirmFirstOpenTrialChangeSetCreate({
    plan, response: { StackId: plan.stackId,
      Id: 'arn:aws:cloudformation:ca-central-1:402010193138:changeSet/' + plan.changeSetName + '/01234567-89ab-cdef-0123-456789abcdef' },
  });
  const describe = { ChangeSetName: plan.changeSetName, ChangeSetId: arn, StackName: stackName, StackId: plan.stackId,
    Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE', Tags: plan.create.Tags, Parameters: plan.create.Parameters,
    Changes: Object.entries(plan.expectedResourceChanges).map(([LogicalResourceId, Action]) => {
      const before = prior.Resources[LogicalResourceId];
      const after = target.Resources[LogicalResourceId];
      const resource = { Action, LogicalResourceId, ResourceType: (after ?? before).Type };
      if (opts.reviewBytes || opts.rdsVerification) {
        resource.PhysicalResourceId = baseline.bindings[LogicalResourceId]?.physicalId;
        if (Action === 'Remove') resource.PolicyAction = 'Delete';
      }
      if (Action === 'Modify') {
        resource.Replacement = 'False';
        resource.Scope = modifiedKeys(before, after);
        resource.Details = resource.Scope.flatMap(Attribute => Attribute === 'Properties'
          ? modifiedKeys(before.Properties, after.Properties).map(Name => ({ Target: { Attribute, Name, RequiresRecreation: 'Never' } }))
          : [{ Target: { Attribute } }]);
      }
      return { Type: 'Resource', ResourceChange: resource };
    }),
  };
  const pre = { plan, changeSetArn: arn, describeChangeSet: describe, getTemplate: original(templateBytes),
    current: stacks(plan.stackId, prior, baseline.lastUpdatedAt) };
  const expectedSinceUtc = new Date(Math.max(Date.parse(executeTime), Date.parse(baseline.lastUpdatedAt) + 1000)).toISOString();
  const observedUpdatedAt = new Date(Math.max(Date.parse(afterTime), Date.parse(expectedSinceUtc) + 1000)).toISOString();
  const post = { plan, changeSetArn: arn, describeChangeSet: { ...describe, ExecutionStatus: 'EXECUTE_COMPLETE' },
    describeStacks: stacks(plan.stackId, target, observedUpdatedAt), getTemplate: original(templateBytes),
    listStackResources: resources(target, opts.reviewBytes || opts.rdsVerification ? baseline.bindings : undefined), expectedSinceUtc };
  return { plan, arn, describe, pre, post, target };
}

tested('renders and verifies the RDS-only lifecycle with private routes kept until the database is retired', () => {
  assert.ok(existsSync(rdsReviewFile), 'Local sealed RDS candidate required');
  const { candidate } = JSON.parse(readFileSync(rdsReviewFile));
  const { raw, document, baseline } = fixtures();
  const [forward, disarm, retire] = candidate.stages;
  const options = stage => ({ rdsVerification: true, templateBytes: stage.template ? Buffer.from(canonicalJson(stage.template)) : raw });
  const build = (id, stage, predecessor, source) => makeStage({ id }, predecessor, source, options(stage));

  const create = build('forward', forward, baseline, document);
  assert.deepEqual(create.plan.expectedResourceChanges, forward.resourceActions);
  assert.deepEqual(create.target.Parameters, document.Parameters);
  assert.deepEqual(create.target.Outputs, document.Outputs);
  assert.deepEqual(create.target.Resources.FirstOpenPostgresSubnetGroup.DependsOn,
    ['FirstOpenSharedRdsSubnetRouteA', 'FirstOpenSharedRdsSubnetRouteB']);
  for (const [name, resource] of Object.entries(document.Resources)) assert.deepEqual(create.target.Resources[name], resource);
  assert.throws(() => build('retire', retire, baseline, document), /RDS_VERIFICATION_PREDECESSOR/);
  assert.throws(() => buildFirstOpenTrialRdsVerificationChangeSetRequests({
    phase: 'forward', windowKey, baseline, templateBytes: Buffer.concat([options(forward).templateBytes, Buffer.from('\n')]),
  }), /INLINE_TEMPLATE_DIGEST/);
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute(create.post), /RDS_VERIFICATION_PREVIEW_REQUIRED/);
  assert.equal(verifyFirstOpenTrialChangeSetBeforeExecute(create.pre).DisableRollback, false);
  const created = verifyFirstOpenTrialChangeSetAfterExecute(create.post);

  const unprotect = build('disarm', disarm, created, create.target);
  const database = unprotect.target.Resources.FirstOpenPostgresDatabase;
  assert.equal(database.DeletionPolicy, 'Delete');
  assert.equal(database.Properties.DeletionProtection, false);
  assert.equal(database.Properties.DeleteAutomatedBackups, true);
  assert.deepEqual(unprotect.plan.expectedResourceChanges, { FirstOpenPostgresDatabase: 'Modify' });
  const replacement = structuredClone(unprotect.describe);
  replacement.Changes[0].ResourceChange.Replacement = 'Conditional';
  assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute({ ...unprotect.pre, describeChangeSet: replacement }),
    /UNAPPROVED_MODIFY_SCOPE/);
  verifyFirstOpenTrialChangeSetBeforeExecute(unprotect.pre);
  const disarmed = verifyFirstOpenTrialChangeSetAfterExecute(unprotect.post);

  const remove = build('retire', retire, disarmed, unprotect.target);
  const retain = structuredClone(remove.describe);
  retain.Changes[0].ResourceChange.PolicyAction = 'Retain';
  assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute({ ...remove.pre, describeChangeSet: retain }),
    /UNAPPROVED_REMOVE_POLICY/);
  verifyFirstOpenTrialChangeSetBeforeExecute(remove.pre);
  const partial = structuredClone(remove.post.describeStacks);
  partial.Stacks[0].StackStatusReason = 'Resource deletion partially failed';
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute({ ...remove.post, describeStacks: partial }),
    /RDS_VERIFICATION_TERMINAL_FAILURE/);
  assert.deepEqual(verifyFirstOpenTrialChangeSetAfterExecute(remove.post).bindings, baseline.bindings);
});

function residueFixture() {
  const reviewBytes = readFileSync(residueReviewFile);
  const review = JSON.parse(reviewBytes);
  const [arm, cleanup] = review.requests.stages;
  const bindings = Object.fromEntries(review.facts.retained.map(({ logicalId, ...binding }) => [logicalId, binding]));
  const approvalSha256 = '1'.repeat(64);
  const raw = readFileSync(file(arm.predecessor.file));
  const document = JSON.parse(raw);
  const project = (templateBytes, templateSha256, physicalBindings, lastUpdatedAt = oldTime) => {
    const body = JSON.parse(templateBytes);
    return projectFirstOpenTrialStack({
      describeStacks: stacks(review.stackId, body, lastUpdatedAt), getTemplate: original(templateBytes),
      listStackResources: resources(body, physicalBindings), stackId: review.stackId, expectedTemplateSha256: templateSha256,
      expectedTemplateBody: templateBytes.toString('utf8'),
    });
  };
  return { review, arm, cleanup, bindings, approvalSha256, reviewBytes, raw, document, project,
    baseline: project(raw, arm.predecessor.sha256, bindings) };
}

tested('builds and independently verifies the fixed forward, disarm and direct retirement stages', () => {
  const { review, document, baseline } = fixtures();
  let previous = baseline;
  let before = document;
  for (const stage of review.stackWrites) {
    const { plan, arn, pre, post, target } = makeStage(stage, previous, before);
    assert.equal(plan.create.ChangeSetName, 't42p-' + windowKey + '-' + stage.id);
    assert.equal(plan.create.ClientToken, plan.changeSetName + '-create');
    assert.deepEqual(plan.create.Tags, tags.slice(0, 1));
    assert.equal(plan.create.RoleARN, undefined);
    assert.equal(plan.create.Capabilities, undefined);
    assert.deepEqual(verifyFirstOpenTrialChangeSetBeforeExecute(pre), {
      StackName: plan.stackId, ChangeSetName: arn, ClientRequestToken: plan.changeSetName + '-execute', DisableRollback: false,
    });
    previous = verifyFirstOpenTrialChangeSetAfterExecute(post);
    assert.equal(previous.templateSha256, stage.template.sha256);
    assert.equal(Object.keys(previous.bindings).length, Object.keys(target.Resources).length);
    assert.equal(previous.tagsSha256, baseline.tagsSha256);
    assert.doesNotMatch(JSON.stringify(previous), /fixture-lease/);
    before = target;
  }
});

tested('requires byte-faithful baseline originals and accepts canonical provider formatting for reviewed stages', () => {
  const { review, raw, old, id, document, baseline } = fixtures();
  assert.throws(() => projectFirstOpenTrialStack({
    describeStacks: old, getTemplate: original(Buffer.concat([raw, Buffer.from('\n')])), stackId: id,
    expectedTemplateSha256: review.stackBaseline.originalSha256.platform,
  }), /INLINE_TEMPLATE_DIGEST/);
  const { pre, post, target } = makeStage(review.stackWrites[0], baseline, document);
  const reformatted = { TemplateBody: JSON.stringify(target, null, 2), StagesAvailable: ['Original'] };
  assert.ok(verifyFirstOpenTrialChangeSetBeforeExecute({ ...pre, getTemplate: reformatted }));
  const applied = verifyFirstOpenTrialChangeSetAfterExecute({ ...post, getTemplate: reformatted });
  assert.notEqual(applied.observedOriginalRawSha256, applied.templateSha256);
  assert.equal(applied.canonicalTemplateSha256, applied.templateSha256);
});

tested('rejects unreviewed provider changes, roles, replacement, staleness and incomplete resources', () => {
  const { review, document, baseline } = fixtures();
  const { pre, post, plan, target } = makeStage(review.stackWrites[0], baseline, document);
  for (const change of [{ NextToken: 'more' }, { RoleARN: 'unexpected-role' }, { ImportExistingResources: true },
    { Parameters: [{ ParameterKey: 'ControllerLease', ParameterValue: 'unexpected' }, plan.create.Parameters[1]] }]) {
    assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute({ ...pre, describeChangeSet: { ...pre.describeChangeSet, ...change } }));
  }
  const changed = structuredClone(pre);
  changed.plan = plan;
  changed.describeChangeSet.Changes[0].ResourceChange.Replacement = 'Conditional';
  assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute(changed), /UNAPPROVED_ADD_POLICY/);
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute({ ...post, listStackResources: { ...post.listStackResources, NextToken: 'more' } }), /RESOURCE_LIST/);
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute({ ...post, describeStacks: stacks(plan.stackId, target, oldTime) }), /STALE_AFTER_EXECUTE/);
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute({ ...post, listStackResources: {
    StackResourceSummaries: post.listStackResources.StackResourceSummaries.map(row => baseline.bindings[row.LogicalResourceId]
      ? { ...row, PhysicalResourceId: 'different-id' } : row),
  } }), /RETAINED_RESOURCE_REPLACED/);
});

tested('binds disarm to forward, conditional retirement to ownership approval and cleanup to separate approval', () => {
  const { review, document, baseline } = fixtures();
  const [forward, disarm, retire] = review.stackWrites;
  const installed = makeStage(forward, baseline, document);
  const installedProof = verifyFirstOpenTrialChangeSetAfterExecute(installed.post);
  assert.throws(() => makeStage(retire, installedProof, installed.target), /PREDECESSOR_SCOPE/);
  const detached = makeStage(disarm, installedProof, installed.target);
  const detachedProof = verifyFirstOpenTrialChangeSetAfterExecute(detached.post);
  const armed = { ...retire, template: retire.alternativeTemplate.template, expectedResourceChanges: {
    ...retire.expectedResourceChanges,
    ...Object.fromEntries(retire.alternativeTemplate.policyOnlyAdditionalLogicalIds.map(id => [id, 'Modify'])),
  } };
  assert.throws(() => makeStage(armed, detachedProof, detached.target), /UNAPPROVED_STAGE_DIGEST/);
  const retirement = makeStage(armed, detachedProof, detached.target, { allowPolicyArm: true });
  assert.ok(verifyFirstOpenTrialChangeSetBeforeExecute(retirement.pre));
  const retired = verifyFirstOpenTrialChangeSetAfterExecute(retirement.post);
  const cleanup = review.residue.optional.update;
  assert.throws(() => makeStage(cleanup, retired, retirement.target), /CLEANUP_REQUIRES_SEPARATE_APPROVAL/);
  assert.ok(verifyFirstOpenTrialChangeSetBeforeExecute(makeStage(cleanup, retired, retirement.target,
    { separateCleanupApproval: true }).pre));
});

testedResidue('confirms exact policy-only changes before permitting physical removal of the ten approved resources', () => {
  const { review, arm, cleanup, bindings, approvalSha256, reviewBytes, baseline, document, project } = residueFixture();
  const opts = { reviewBytes, approvalSha256 };
  const armed = makeStage(arm, baseline, document, opts);
  const sealedCreate = (stage, predecessor) => ({ ...stage.create.input, Tags: predecessor.stackTags,
    TemplateBody: readFileSync(file(stage.template.file), 'utf8') });
  const sealedExecute = (stage, arn) => ({ ...stage.execute.input, ChangeSetName: arn });
  assert.deepEqual(armed.plan.create, sealedCreate(arm, baseline));
  assert.deepEqual(Object.keys(armed.plan.expectedResourceChanges), review.facts.retained.map(({ logicalId }) => logicalId));
  assert.deepEqual(armed.describe.Changes.map(({ ResourceChange }) => [ResourceChange.Action, ResourceChange.Scope, ResourceChange.Replacement]),
    Array.from({ length: 10 }, () => ['Modify', ['DeletionPolicy'], 'False']));
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute(armed.post), /RESIDUE_PREVIEW_REQUIRED/);
  const armedWithoutReceipt = project(readFileSync(file(arm.template.file)), arm.template.sha256, bindings, afterTime);
  assert.throws(() => makeStage(cleanup, armedWithoutReceipt, armed.target, opts), /RESIDUE_ARM_READBACK_REQUIRED/);

  const armExecute = verifyFirstOpenTrialChangeSetBeforeExecute(armed.pre);
  assert.deepEqual(armExecute, sealedExecute(arm, armed.arn));
  const armProof = verifyFirstOpenTrialChangeSetAfterExecute(armed.post);
  assert.deepEqual(armProof.bindings, baseline.bindings);
  assert.throws(() => makeStage(cleanup, armProof, armed.target, { ...opts, approvalSha256: '2'.repeat(64) }),
    /RESIDUE_ARM_READBACK_REQUIRED/);

  const removed = makeStage(cleanup, armProof, armed.target, opts);
  assert.deepEqual(removed.plan.create, sealedCreate(cleanup, armProof));
  assert.deepEqual(removed.describe.Changes.map(({ ResourceChange }) => [ResourceChange.Action, ResourceChange.PolicyAction]),
    Array.from({ length: 10 }, () => ['Remove', 'Delete']));
  const cleanupExecute = verifyFirstOpenTrialChangeSetBeforeExecute(removed.pre);
  assert.deepEqual(cleanupExecute, sealedExecute(cleanup, removed.arn));
  const cleanupProof = verifyFirstOpenTrialChangeSetAfterExecute(removed.post);
  assert.deepEqual(cleanupProof.bindings, Object.fromEntries(Object.entries(baseline.bindings)
    .filter(([logicalId]) => !Object.hasOwn(bindings, logicalId))));
});

testedResidue('stops on a changed digest, physical binding, template, policy preview or independent removal result', () => {
  const { review, arm, cleanup, bindings, approvalSha256, reviewBytes, raw, baseline, document, project } = residueFixture();
  const opts = { reviewBytes, approvalSha256 };
  const { logicalId, physicalId } = review.facts.retained[0];
  const wrongBindings = project(raw, arm.predecessor.sha256,
    { ...bindings, [logicalId]: { ...bindings[logicalId], physicalId: physicalId + '-different' } });
  assert.throws(() => makeStage(arm, wrongBindings, document, opts), /RESIDUE_PHYSICAL_BINDING/);
  assert.throws(() => makeStage(arm, baseline, document, { ...opts, reviewBytes: Buffer.concat([reviewBytes, Buffer.from('\n')]) }),
    /RESIDUE_REVIEW_SCOPE/);
  const altered = Buffer.concat([readFileSync(file(arm.template.file)), Buffer.from('\n')]);
  assert.throws(() => buildFirstOpenTrialResidueChangeSetRequests({ ...opts, phase: arm.id, templateBytes: altered, baseline }),
    /INLINE_TEMPLATE_DIGEST/);

  const armed = makeStage(arm, baseline, document, opts);
  const mutatedPreview = (stage, change) => {
    const describeChangeSet = structuredClone(stage.describe);
    change(describeChangeSet.Changes[0].ResourceChange);
    return { ...stage.pre, describeChangeSet };
  };
  for (const change of [
    resource => { resource.PolicyAction = 'Delete'; },
    resource => { resource.PolicyAction = 'Retain'; },
    resource => { resource.PolicyAction = 'Snapshot'; },
    resource => { resource.Replacement = 'Conditional'; },
    resource => { resource.Replacement = 'True'; },
    resource => { resource.Scope.push('Properties'); },
    resource => { resource.Scope.push('Metadata'); },
    resource => { resource.Details[0].Target.AfterValue = 'Retain'; },
    resource => { resource.Details[0].Target.Path = '/Properties/GroupDescription'; },
    resource => { resource.Details[0].Target.AttributeChangeType = 'Remove'; },
    resource => { resource.Details[0].Target.RequiresRecreation = 'Always'; },
  ]) {
    assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute(mutatedPreview(armed, change)), /UNAPPROVED_MODIFY_SCOPE/);
  }
  assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute(mutatedPreview(armed,
    resource => { resource.PolicyAction = 'ReplaceAndDelete'; })), /PROVIDER_RESOURCE_SCOPE/);
  assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute(mutatedPreview(armed,
    resource => { resource.PhysicalResourceId = 'wrong-id'; })), /PROVIDER_RESOURCE_SCOPE/);
  assert.ok(verifyFirstOpenTrialChangeSetBeforeExecute(mutatedPreview(armed, resource => {
    resource.Details[0].Target.BeforeValue = '"Retain"';
    resource.Details[0].Target.AfterValue = '"Delete"';
    resource.Details[0].Target.Path = '/DeletionPolicy';
    resource.Details[0].Target.AttributeChangeType = 'Modify';
  })));
  const armWithPhysicalDelete = structuredClone(armed.post.describeChangeSet);
  armWithPhysicalDelete.Changes[0].ResourceChange.PolicyAction = 'Delete';
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute({ ...armed.post, describeChangeSet: armWithPhysicalDelete }),
    /UNAPPROVED_MODIFY_SCOPE/);
  const armProof = verifyFirstOpenTrialChangeSetAfterExecute(armed.post);

  const removed = makeStage(cleanup, armProof, armed.target, opts);
  for (const policy of [undefined, 'Retain']) {
    assert.throws(() => verifyFirstOpenTrialChangeSetBeforeExecute(mutatedPreview(removed,
      resource => { resource.PolicyAction = policy; })), /UNAPPROVED_REMOVE_POLICY/);
  }
  assert.ok(verifyFirstOpenTrialChangeSetBeforeExecute(removed.pre));
  const stackWithCleanupError = structuredClone(removed.post.describeStacks);
  stackWithCleanupError.Stacks[0].StackStatusReason = 'Resource deletion partially failed';
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute({ ...removed.post, describeStacks: stackWithCleanupError }),
    /RESIDUE_TERMINAL_FAILURE/);
  const resourcesWithSkippedRemoval = structuredClone(removed.post.listStackResources);
  resourcesWithSkippedRemoval.StackResourceSummaries.push({
    LogicalResourceId: logicalId, ResourceType: bindings[logicalId].type,
    PhysicalResourceId: physicalId, ResourceStatus: 'DELETE_SKIPPED',
  });
  assert.throws(() => verifyFirstOpenTrialChangeSetAfterExecute({ ...removed.post, listStackResources: resourcesWithSkippedRemoval }));
});
