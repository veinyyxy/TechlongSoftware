import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { firstOpenInstallBucketTargets } from '../ops/aws-sandbox/first-open-install-bucket-executor.ts';
import {
  renderT42HostedConfigBucketApply, renderT42HostedConfigBucketRollback, runT42HostedConfigBucket, t42HostedConfigBucketScope,
} from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-bucket.mjs';
import { canonical } from '../ops/temporary-idle/environment-cfn.mjs';

const fixtureIntent = JSON.parse(readFileSync(new URL('../.local-secrets/fc41597f-refresh-20261124-opening-v1/host-install-approval.json', import.meta.url)));
const baseline = firstOpenInstallBucketTargets(fixtureIntent.sequence.bucket).protected;
const baselineBody = JSON.stringify(canonical(baseline.template));
const approvalSha256 = '4'.repeat(64);
const scope = t42HostedConfigBucketScope;
const stackName = scope.stackId.split('/')[1];
const changeSetName = `t42-hosted-config-${approvalSha256.slice(0, 32)}-bucket`;
const changeSetId = `arn:aws:cloudformation:${scope.region}:${scope.owner}:changeSet/${changeSetName}/01234567-1234-5678-abcd-000000000001`;
const started = Date.parse('2026-11-27T01:33:00Z');
const marker = 'synthetic-provider-detail-must-stay-out-of-audit';
const tags = [{ Key: 'Purpose', Value: 'offline-evidence-policy' }];
const policyOf = template => template.Resources.EvidencePolicy.Properties.PolicyDocument;
const ok = data => ({ $metadata: { httpStatusCode: 200, attempts: 1 }, ...data });

function fixture({ override, fullBudget = false, onRecord, canSend = () => true } = {}) {
  const calls = [], events = [], waits = [];
  let executed = false, createInput;
  async function send(service, operation, input) {
    calls.push({ service, operation, input });
    const count = calls.filter(call => call.operation === operation && Boolean(call.input.ChangeSetName) === Boolean(input.ChangeSetName)).length;
    const modified = await override?.({ service, operation, input, count, executed });
    if (modified !== undefined) return modified;
    if (service === 's3') {
      assert.equal(operation, 'GetBucketPolicy');
      assert.deepEqual(input, { Bucket: scope.bucket, ExpectedBucketOwner: scope.owner });
      return ok({ Policy: JSON.stringify(policyOf(executed ? JSON.parse(createInput.TemplateBody) : baseline.template)) });
    }
    assert.equal(service, 'cloudformation');
    assert.equal(input.StackName, scope.stackId);
    switch (operation) {
      case 'DescribeStacks': {
        const status = executed && fullBudget && count < 6 ? 'UPDATE_IN_PROGRESS' : 'UPDATE_COMPLETE';
        return ok({ Stacks: [{ StackId: scope.stackId, StackName: stackName, StackStatus: status, Tags: tags,
          EnableTerminationProtection: true, LastUpdatedTime: new Date(started + (executed ? 100_000 : 0)), Outputs: [{ OutputValue: marker }] }] });
      }
      case 'GetTemplate':
        assert.equal(input.TemplateStage, 'Original');
        return ok({ StagesAvailable: ['Original', 'Processed'], TemplateBody: input.ChangeSetName || executed ? createInput.TemplateBody : baselineBody });
      case 'ListChangeSets': return ok({ Summaries: [] });
      case 'CreateChangeSet':
        createInput = input;
        assert.equal(input.ClientToken, `${changeSetName}-create`);
        assert.equal(input.ChangeSetName, changeSetName);
        assert.equal(input.ChangeSetType, 'UPDATE');
        assert.deepEqual(input.Capabilities, ['CAPABILITY_NAMED_IAM']);
        assert.equal(input.IncludeNestedStacks, false);
        assert.equal(input.ImportExistingResources, false);
        assert.deepEqual(input.Tags, tags);
        assert.equal(input.Parameters, undefined);
        assert.equal(input.RoleARN, undefined);
        return ok({ StackId: scope.stackId, Id: changeSetId });
      case 'DescribeChangeSet': {
        assert.equal(input.ChangeSetName, changeSetId);
        const binding = { StackId: scope.stackId, ChangeSetId: changeSetId, ChangeSetName: changeSetName };
        if (!executed && fullBudget && count < 4) return ok({ ...binding, Status: 'CREATE_IN_PROGRESS', ExecutionStatus: 'UNAVAILABLE' });
        return ok({ ...binding, Status: 'CREATE_COMPLETE', ExecutionStatus: executed ? 'EXECUTE_COMPLETE' : 'AVAILABLE',
          Capabilities: ['CAPABILITY_NAMED_IAM'], Tags: tags, Changes: [{ Type: 'Resource', ResourceChange: {
            Action: 'Modify', LogicalResourceId: 'EvidencePolicy', ResourceType: 'AWS::S3::BucketPolicy', PhysicalResourceId: scope.bucket,
            Replacement: 'False', Scope: ['Properties'], Details: [{ Target: { Attribute: 'Properties', Name: 'PolicyDocument', RequiresRecreation: 'Never' } }],
          } }] });
      }
      case 'ExecuteChangeSet':
        assert.deepEqual(input, { StackName: scope.stackId, ChangeSetName: changeSetId, ClientRequestToken: `${changeSetName}-execute`, DisableRollback: false });
        executed = true;
        return ok({});
      default: throw Error('out-of-scope fixture call');
    }
  }
  const result = runT42HostedConfigBucket({ approvalSha256, send, canSend, wait: ms => waits.push(ms), record: event => {
    events.push(event);
    return onRecord?.(event);
  } });
  return { result, calls, events, waits, writes: () => calls.filter(call => ['CreateChangeSet', 'ExecuteChangeSet'].includes(call.operation)),
    createInput: () => createInput };
}

test('the exact historical preimage yields the four historical, five permanent and seven temporary statements', () => {
  const result = renderT42HostedConfigBucketApply(baselineBody);
  assert.equal(result.templateSha256, '5a1a306c9a7435ab17970fd45fd5f21112b4ecd217873e5185626065822925fb');
  assert.equal(result.policySha256, '0166510421b7a9f8f3aea3edbb6aba34febb71f2a4ba8130bba869c796620e65');
  const target = JSON.parse(result.body);
  assert.equal(policyOf(target).Statement.length, 16);
  assert.deepEqual(policyOf(target).Statement.slice(0, 4), policyOf(baseline.template).Statement);
  target.Resources.EvidencePolicy.Properties.PolicyDocument = policyOf(baseline.template);
  assert.deepEqual(target, baseline.template);
  assert.throws(() => renderT42HostedConfigBucketApply(result.body), /BASELINE_DRIFT/);
  assert.throws(() => renderT42HostedConfigBucketApply({}), /ORIGINAL_BODY/);
});

test('fixed owner stack applies one PolicyDocument, exhausts finite poll budget and independently re-reads S3', async () => {
  const run = fixture({ fullBudget: true });
  const outcome = await run.result;
  assert.equal(outcome.status, 'BUCKET_APPLIED_AND_INDEPENDENTLY_VERIFIED');
  assert.equal(outcome.changeSetId, changeSetId);
  assert.deepEqual(outcome.calls, scope.caps);
  assert.equal(run.calls.length, 19);
  assert.equal(run.calls.filter(call => call.service === 'cloudformation').length, 17);
  assert.deepEqual(run.writes().map(call => call.operation), ['CreateChangeSet', 'ExecuteChangeSet']);
  assert.deepEqual(run.calls.filter(call => call.operation === 'GetTemplate').map(call => call.input.ChangeSetName ?? null), [null, changeSetId, null]);
  assert.deepEqual(run.waits, Array(6).fill(20_000));
  assert.equal(run.events.at(-1).kind, 'bucket-readback-confirmed');
  assert.equal(JSON.stringify(run.events).includes(marker), false);
  assert.equal(JSON.stringify(run.events).includes('TemplateBody'), false);
});

test('baseline drift and an available earlier change set stop before creating anything', async t => {
  await t.test('current bucket policy diverged', async () => {
    const run = fixture({ override: ({ operation }) => operation === 'GetBucketPolicy' ? ok({ Policy: '{}' }) : undefined });
    await assert.rejects(run.result, /LIVE_BUCKET_POLICY_DRIFT/);
    assert.equal(run.writes().length, 0);
  });
  await t.test('owner stack Original is not the reviewed tree', async () => {
    const different = JSON.stringify({ ...baseline.template, Description: 'unreviewed baseline' });
    const run = fixture({ override: ({ operation }) => operation === 'GetTemplate' ? ok({ TemplateBody: different }) : undefined });
    await assert.rejects(run.result, /ORIGINAL_DRIFT/);
    assert.equal(run.writes().length, 0);
  });
  await t.test('an earlier update may still execute', async () => {
    const run = fixture({ override: ({ operation }) => operation === 'ListChangeSets' ? ok({ Summaries: [{
      StackId: scope.stackId, Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE',
    }] }) : undefined });
    await assert.rejects(run.result, /PENDING_OR_UNKNOWN_CHANGE/);
    assert.equal(run.writes().length, 0);
  });
});

test('replacement, extra resource changes and changed preview bytes never reach ExecuteChangeSet', async t => {
  for (const [name, change] of [
    ['replacement', [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'EvidencePolicy',
      ResourceType: 'AWS::S3::BucketPolicy', PhysicalResourceId: scope.bucket, Replacement: 'True', Scope: ['Properties'] } }]],
    ['extra resource', [{ Type: 'Resource', ResourceChange: { LogicalResourceId: 'EvidencePolicy' } }, { Type: 'Resource' }]],
  ]) await t.test(name, async () => {
    const run = fixture({ override: ({ operation }) => operation === 'DescribeChangeSet' ? ok({
      StackId: scope.stackId, ChangeSetId: changeSetId, ChangeSetName: changeSetName, Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE',
      Capabilities: ['CAPABILITY_NAMED_IAM'], Tags: tags, Changes: change,
    }) : undefined });
    await assert.rejects(run.result, /CHANGE_DIFF/);
    assert.deepEqual(run.writes().map(call => call.operation), ['CreateChangeSet']);
  });
  await t.test('provider preview body does not match desired target', async () => {
    const run = fixture({ override: ({ operation, input }) => operation === 'GetTemplate' && input.ChangeSetName ? ok({ TemplateBody: baselineBody }) : undefined });
    await assert.rejects(run.result, /ORIGINAL_DRIFT/);
    assert.deepEqual(run.writes().map(call => call.operation), ['CreateChangeSet']);
  });
});

test('unknown writes never retry or run further, and unconfirmed readback cannot permit handoff', async t => {
  for (const operation of ['CreateChangeSet', 'ExecuteChangeSet']) await t.test(operation, async () => {
    const run = fixture({ override: ({ operation: actual }) => {
      if (actual === operation) throw Error(marker);
      return undefined;
    } });
    await assert.rejects(run.result, /(?:CREATE|EXECUTE)_UNCONFIRMED_NO_RETRY/);
    assert.equal(run.calls.filter(call => call.operation === operation).length, 1);
    assert.equal(run.calls.at(-1).operation, operation);
    assert.equal(run.events.at(-1).kind, 'request-unconfirmed');
    assert.equal(JSON.stringify(run.events).includes(marker), false);
  });
  await t.test('S3 readback remained at the historical policy after execute', async () => {
    const run = fixture({ override: ({ operation, executed }) => operation === 'GetBucketPolicy' && executed
      ? ok({ Policy: JSON.stringify(policyOf(baseline.template)) }) : undefined });
    await assert.rejects(run.result, /LIVE_BUCKET_POLICY_DRIFT/);
    assert.deepEqual(run.writes().map(call => call.operation), ['CreateChangeSet', 'ExecuteChangeSet']);
    assert.equal(run.events.some(event => event.kind === 'bucket-readback-confirmed'), false);
  });
});

test('the hard window is checked again after journaling Create intent', async () => {
  let active = true;
  const run = fixture({ canSend: () => active, onRecord: event => {
    if (event.kind === 'request-attempt' && event.key === 'createChangeSet') active = false;
  } });
  await assert.rejects(run.result, /WINDOW/);
  assert.equal(run.writes().length, 0);
  await assert.rejects(runT42HostedConfigBucket({ approvalSha256: scope.planSha256, send: () => assert.fail(),
    canSend: () => true, record: () => assert.fail() }), /EXACT_EXECUTION_APPROVAL_OR_PORT/);
});

test('rollback is review-only and retains all five audit guards after an attempted or unknown claim', async () => {
  const run = fixture();
  const applied = await run.result;
  const liveTemplateBody = run.createInput().TemplateBody;
  const inventory = prefix => ({ prefix, empty: true, readbackSha256: 'b'.repeat(64) });
  const proof = { changeSetId: applied.changeSetId, archive: inventory(scope.archivePrefix),
    ledger: inventory(scope.ledgerPrefix), claimState: 'never-attempted', writersAndConsumersClosed: true };
  const restore = renderT42HostedConfigBucketRollback({ applied, liveTemplateBody, proof });
  assert.equal(restore.status, 'REVIEW_ONLY_APPROVAL_REQUIRED');
  assert.equal(restore.preservePermanentLedgerGuards, false);
  assert.equal(restore.templateSha256, baseline.canonicalSha256);
  assert.deepEqual(JSON.parse(restore.body), baseline.template);
  for (const claimState of ['attempted', 'unknown']) {
    const retain = renderT42HostedConfigBucketRollback({ applied, liveTemplateBody, proof: { ...proof, claimState, ledger: null } });
    assert.equal(retain.status, 'REVIEW_ONLY_APPROVAL_REQUIRED');
    assert.equal(retain.preservePermanentLedgerGuards, true);
    assert.equal(retain.templateSha256, '19cd8a8af476546c1dd4270dff6bf55bbbd38f42a23f4b5613f53532eefd6840');
    assert.equal(policyOf(JSON.parse(retain.body)).Statement.length, 9);
  }
  assert.throws(() => renderT42HostedConfigBucketRollback({ applied, liveTemplateBody, proof: { ...proof, ledger: null } }), /ROLLBACK_LEDGER/);
  assert.throws(() => renderT42HostedConfigBucketRollback({ applied, liveTemplateBody, proof: { ...proof, archive: null } }), /ROLLBACK_ARCHIVE/);
  assert.throws(() => renderT42HostedConfigBucketRollback({ applied, liveTemplateBody, proof: { ...proof, writersAndConsumersClosed: false } }), /ROLLBACK_ARCHIVE/);
  assert.throws(() => renderT42HostedConfigBucketRollback({ applied, liveTemplateBody: baselineBody, proof }), /ROLLBACK_BASELINE_DRIFT/);
});
