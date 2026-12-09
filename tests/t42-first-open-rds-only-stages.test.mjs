import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runFirstOpenRdsOnlyStage } from '../ops/aws-sandbox/first-open-rds-only-stages.mjs';
import { projectFirstOpenTrialStack } from '../ops/aws-sandbox/first-open-shared-trial-changeset.mjs';

const checkout = new URL('../', import.meta.url);
const reviewPath = new URL('outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.review.pending.json', checkout);
const tested = (name, run) => test(name, { skip: !existsSync(reviewPath) && 'Local pinned RDS-only review absent' }, run);
const stackName = 'techlong-sandbox-platform-hosting-v1';
const originalTime = '2026-11-30T18:29:09.183Z';
const start = Date.parse('2026-11-30T19:10:05.000Z');
const windowKey = '20261130-1910';
const tags = [{ Key: 'Owner', Value: 'fixture' }, { Key: 'aws:cloudformation:stack-name', Value: stackName }];
const parameters = [{ ParameterKey: 'ControllerLease', ParameterValue: 'fixture-controller-lease' },
  { ParameterKey: 'HostingExpiresAt', ParameterValue: '2026-11-30T20:00:00Z' }];
const template = bytes => ({ TemplateBody: bytes.toString('utf8'), StagesAvailable: ['Original'] });

function stack(stackId, document, updatedAt, status = 'UPDATE_COMPLETE') {
  return { Stacks: [{ StackId: stackId, StackName: stackName, LastUpdatedTime: updatedAt, StackStatus: status,
    Tags: tags, Parameters: parameters,
    Outputs: Object.entries(document.Outputs ?? {}).map(([OutputKey, row]) => ({ OutputKey, OutputValue: 'fixture-' + OutputKey,
      ...(row.Export && { ExportName: row.Export.Name }) })),
  }] };
}

function resources(document) {
  return { StackResourceSummaries: Object.entries(document.Resources).map(([LogicalResourceId, row]) => ({
    LogicalResourceId, ResourceType: row.Type, PhysicalResourceId: 'physical-' + LogicalResourceId, ResourceStatus: 'UPDATE_COMPLETE',
  })) };
}

function fixtures() {
  const reviewBytes = readFileSync(reviewPath);
  const manifest = JSON.parse(reviewBytes);
  const templates = Object.fromEntries(manifest.stages.map(stage => [stage.phase, readFileSync(new URL(stage.template.file, checkout))]));
  const original = JSON.parse(templates.retire);
  const stackId = manifest.resources.stackId;
  const baseline = projectFirstOpenTrialStack({ stackId, describeStacks: stack(stackId, original, originalTime),
    getTemplate: template(templates.retire), listStackResources: resources(original),
    expectedTemplateSha256: manifest.stages[2].template.sha256 });
  return { reviewBytes, manifest, templates, stackId, baseline };
}

function phaseHarness(fixture, phase, baseline, options = {}) {
  const { reviewBytes, manifest, templates, stackId } = fixture;
  const stage = manifest.stages.find(row => row.phase === phase);
  const target = JSON.parse(templates[phase]);
  const predecessorPhase = ({ forward: 'retire', disarm: 'forward', retire: 'disarm' })[phase];
  const predecessor = JSON.parse(templates[predecessorPhase]);
  const name = 't42p-' + windowKey + '-' + phase;
  const arn = 'arn:aws:cloudformation:ca-central-1:402010193138:changeSet/' + name + '/01234567-89ab-cdef-0123-456789abcdef';
  const preview = { StackId: stackId, StackName: stackName, ChangeSetId: arn, ChangeSetName: name,
    Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE', Tags: tags.slice(0, 1),
    Parameters: parameters.map(({ ParameterKey }) => ({ ParameterKey, UsePreviousValue: true })),
    Changes: Object.entries(stage.resourceActions).map(([LogicalResourceId, Action]) => {
      const resource = (Action === 'Remove' ? predecessor : target).Resources[LogicalResourceId];
      const change = { LogicalResourceId, ResourceType: resource.Type, Action };
      if (Action !== 'Add') change.PhysicalResourceId = baseline.bindings[LogicalResourceId].physicalId;
      if (Action === 'Remove') change.PolicyAction = 'Delete';
      if (Action === 'Modify') {
        change.Scope = ['Properties', 'DeletionPolicy'];
        change.Replacement = 'False';
        change.Details = [
          { Target: { Attribute: 'DeletionPolicy' } },
          { Target: { Attribute: 'Properties', Name: 'DeletionProtection', RequiresRecreation: 'Never' } },
          { Target: { Attribute: 'Properties', Name: 'DeleteAutomatedBackups', RequiresRecreation: 'Never' } },
        ];
      }
      return { Type: 'Resource', ResourceChange: change };
    }),
  };
  const calls = [];
  let time = Math.max(start, Date.parse(baseline.lastUpdatedAt) + 1000);
  let executedAt;
  let previews = 0;
  let updates = 0;
  const writeDeadlineMs = time + (options.writeWindow ?? 180_000);
  const deadlineMs = time + (options.readWindow ?? 300_000);
  const now = () => time;
  const sleep = async ms => { time += ms; };

  async function call(key, input, gate) {
    const action = key.slice(phase.length + 1);
    calls.push({ action, input, at: now(), ...gate });
    if (options.overrides && Object.hasOwn(options.overrides, action)) return options.overrides[action]({ preview, arn, stackId, target });
    switch (action) {
      case 'no-other-changes': return { Summaries: [] };
      case 'create': return { StackId: stackId, Id: arn };
      case 'preview': {
        if (previews++ < (options.previewsPending ?? 0)) return { ...preview, Status: 'CREATE_IN_PROGRESS', ExecutionStatus: 'UNAVAILABLE' };
        return preview;
      }
      case 'preview-original':
      case 'independent-original': return template(templates[phase]);
      case 'pre-execute-stack': return stack(stackId, predecessor, baseline.lastUpdatedAt);
      case 'execute':
        executedAt = new Date(now()).toISOString();
        return {};
      case 'execute-poll':
        if (updates++ < (options.updatesPending ?? 0)) return stack(stackId, predecessor, baseline.lastUpdatedAt);
        return stack(stackId, target, executedAt);
      case 'independent-change': return { ...preview, ExecutionStatus: 'EXECUTE_COMPLETE' };
      case 'independent-stack': return stack(stackId, target, executedAt);
      case 'independent-bindings': return resources(target);
      default: throw Error('Unexpected stage request');
    }
  }
  const args = { reviewBytes, phase, windowKey, templateBytes: templates[phase], baseline,
    call, now, sleep, writeDeadlineMs, deadlineMs };
  return { run: override => runFirstOpenRdsOnlyStage({ ...args, ...override }), calls, arn, stage, writeDeadlineMs, deadlineMs };
}

tested('reviews and confirms all three frozen stage requests with exact ARNs and independent stack evidence', async () => {
  const fixture = fixtures();
  let baseline = fixture.baseline;
  let added;
  for (const phase of ['forward', 'disarm', 'retire']) {
    const harness = phaseHarness(fixture, phase, baseline, { previewsPending: 1, updatesPending: 1 });
    const { receipt, snapshot } = await harness.run();
    assert.equal(receipt.changeSetArn, harness.arn);
    assert.equal(receipt.phase, phase);
    assert.equal(receipt.templateSha256, harness.stage.template.sha256);
    assert.equal(receipt.readbackSha256.length, 64);
    assert.doesNotMatch(JSON.stringify(receipt), /fixture-controller-lease/);
    const at = action => harness.calls.filter(row => row.action === action);
    assert.deepEqual(at('create')[0].input.Tags, tags.slice(0, 1));
    assert.equal(at('create')[0].input.RoleARN, undefined);
    assert.equal(at('create')[0].input.TemplateBody, fixture.templates[phase].toString('utf8'));
    assert.equal(at('execute')[0].input.ChangeSetName, harness.arn);
    assert.equal(at('execute')[0].input.DisableRollback, false);
    assert.equal(at('execute')[0].deadlineMs, harness.writeDeadlineMs);
    assert.equal(at('independent-change')[0].deadlineMs, harness.deadlineMs);
    assert.equal(at('preview')[1].at - at('preview')[0].at, 30_000);
    assert.equal(at('execute-poll')[1].at - at('execute-poll')[0].at, phase === 'retire' ? 120_000 : 60_000);
    if (phase === 'forward') {
      added = receipt.bindings;
      assert.equal(Object.keys(added).length, 9);
    } else if (phase === 'disarm') {
      assert.deepEqual(receipt.bindings, added);
    } else {
      assert.deepEqual(receipt.removedBindings, added);
      assert.deepEqual(snapshot.bindings, fixture.baseline.bindings);
    }
    baseline = snapshot;
  }
});

tested('stops on manifest drift, conflict or preview timing without submitting an execute', async () => {
  const fixture = fixtures();
  const tampered = phaseHarness(fixture, 'forward', fixture.baseline);
  await assert.rejects(tampered.run({ reviewBytes: Buffer.concat([fixture.reviewBytes, Buffer.from('\n')]) }), /STAGE_SCOPE/);
  assert.equal(tampered.calls.length, 0);
  const conflicting = phaseHarness(fixture, 'forward', fixture.baseline, { overrides: {
    'no-other-changes': ({ stackId }) => ({ Summaries: [{ StackId: stackId, Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE' }] }),
  } });
  await assert.rejects(conflicting.run(), /ACTIVE_CHANGE_SET/);
  assert.deepEqual(conflicting.calls.map(row => row.action), ['no-other-changes']);

  const pending = phaseHarness(fixture, 'forward', fixture.baseline, { previewsPending: 1, readWindow: 25_000, writeWindow: 20_000 });
  await assert.rejects(pending.run(), error => /POLL_DEADLINE/.test(error.message) && error.checkpoint === 'CREATE_CONFIRMED');
  assert.deepEqual(pending.calls.map(row => row.action), ['no-other-changes', 'create', 'preview']);
});

tested('blocks physical action on disarm and rejects unconfirmed resources after an acknowledged execute', async () => {
  const fixture = fixtures();
  const { snapshot: installed } = await phaseHarness(fixture, 'forward', fixture.baseline).run();
  const disarm = phaseHarness(fixture, 'disarm', installed, { overrides: {
    preview: ({ preview }) => {
      preview.Changes[0].ResourceChange.PolicyAction = 'Delete';
      return preview;
    },
  } });
  await assert.rejects(disarm.run(), /DISARM_PHYSICAL_ACTION/);
  assert.equal(disarm.calls.some(row => row.action === 'execute'), false);

  const { snapshot: disarmed } = await phaseHarness(fixture, 'disarm', installed).run();
  const uncertainRemoval = phaseHarness(fixture, 'retire', disarmed, { overrides: {
    'independent-bindings': ({ target }) => {
      const list = resources(target);
      const binding = disarmed.bindings.FirstOpenPostgresDatabase;
      list.StackResourceSummaries.push({ LogicalResourceId: 'FirstOpenPostgresDatabase',
        ResourceType: binding.type, PhysicalResourceId: binding.physicalId, ResourceStatus: 'DELETE_SKIPPED' });
      return list;
    },
  } });
  await assert.rejects(uncertainRemoval.run(), error => /INVALID_METADATA_ROWS/.test(error.message) && error.checkpoint === 'EXECUTE_CONFIRMED');
  assert.equal(uncertainRemoval.calls.filter(row => row.action === 'execute').length, 1);
});

tested('reports an ambiguous execute attempt without retrying or returning a stage receipt', async () => {
  const fixture = fixtures();
  const harness = phaseHarness(fixture, 'forward', fixture.baseline, { overrides: {
    execute: () => { throw Error('raw provider output must not be retained'); },
  } });
  await assert.rejects(harness.run(), error => error.message === 'T42_RDS_ONLY_STAGE_OUTCOME_UNKNOWN' &&
    error.checkpoint === 'EXECUTE_SENT' && error.changeSetArn === harness.arn);
  assert.equal(harness.calls.filter(row => row.action === 'execute').length, 1);
  assert.equal(harness.calls.some(row => row.action === 'independent-change'), false);
});
