import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createFirstOpenRdsOnlyNextDispatcher } from '../ops/aws-sandbox/first-open-rds-only-next-dispatch.mjs';
import { createFirstOpenRdsOnlyNextRdsStage } from '../ops/aws-sandbox/first-open-rds-only-next-rds-stage.mjs';
import { bindFirstOpenRdsOnlyNextScope } from '../ops/aws-sandbox/first-open-rds-only-next-scope.mjs';
import { bindFirstOpenRdsOnlySameNameScope } from '../ops/aws-sandbox/first-open-rds-only-same-name-scope.mjs';
import { projectFirstOpenTrialStack } from '../ops/aws-sandbox/first-open-shared-trial-changeset.mjs';
import { canonicalJson } from '../ops/aws-sandbox/scripts/verify-change-set-template.mjs';

const root = new URL('../', import.meta.url);
const directory = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const read = file => readFileSync(new URL(file, root));
const reviewBytes = read(directory + 'nov30-rds-private-verification-next-source.review.pending.json');
const manifest = JSON.parse(reviewBytes);
const oldReviewBytes = read(manifest.binds.oldReview.file);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const start = Date.parse(manifest.recordedAtLocalPowerShell) + 120_000;
const iso = value => new Date(value).toISOString();
const scope = bindFirstOpenRdsOnlyNextScope({
  reviewBytes, approvalBytes: Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-next-source-field-approval/v1',
    scopeSha256: sha(reviewBytes), confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true,
    observedAtLocal: iso(start - 60_000) })),
  openedAt: iso(start), now: start, readArtifact: read,
  actor: { ...manifest.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
    identityObservedAt: iso(start - 5_000), consoleObservedAt: iso(start - 4_000), outerExpiresAt: iso(start + 140 * 60_000) },
});
const templates = Object.fromEntries(manifest.stages.map(stage => [stage.phase, read(stage.template.file)]));
const documents = Object.fromEntries(Object.entries(templates).map(([key, bytes]) => [key, JSON.parse(bytes)]));
const stackId = manifest.resources.stackId;
const stackName = stackId.split('/')[1];
const tags = [{ Key: 'Owner', Value: 'fixture' }];
const parameters = [{ ParameterKey: 'ControllerLease', ParameterValue: 'fixture' },
  { ParameterKey: 'HostingExpiresAt', ParameterValue: '2026-12-01T00:00:00Z' }];
const template = phase => ({ TemplateBody: templates[phase].toString('utf8'), StagesAvailable: ['Original'] });
const resources = phase => ({ StackResourceSummaries: Object.entries(documents[phase].Resources)
  .map(([LogicalResourceId, row]) => ({ LogicalResourceId, PhysicalResourceId: 'physical-' + LogicalResourceId,
    ResourceType: row.Type, ResourceStatus: 'UPDATE_COMPLETE' })) });
const stacks = (phase, lastUpdatedAt) => ({ Stacks: [{ StackId: stackId, StackName: stackName, StackStatus: 'UPDATE_COMPLETE',
  LastUpdatedTime: lastUpdatedAt, Tags: tags, Parameters: parameters,
  Outputs: Object.entries(documents[phase].Outputs).map(([OutputKey]) => ({ OutputKey, OutputValue: 'fixture-' + OutputKey })),
}] });
const original = projectFirstOpenTrialStack({ stackId, expectedTemplateSha256: manifest.stages[2].template.sha256,
  describeStacks: stacks('retire', iso(start - 120_000)), getTemplate: template('retire'), listStackResources: resources('retire') });

function harness({ wrongAck = false, executeUnknown = false, delayDisarmPoll = false, activeScope = scope } = {}) {
  let now = activeScope.window.openedAt + 22 * 60_000;
  const calls = [];
  const events = [];
  const bound = new Map();
  const previous = new Map();
  const executedAt = new Map();
  const predecessorPhase = { forward: 'retire', disarm: 'forward', retire: 'disarm' };

  function changeSet(phase, arn, executionStatus) {
    const stage = manifest.stages.find(row => row.phase === phase);
    const changeSetName = 't42p-' + activeScope.windowKey + '-' + phase;
    return { StackId: stackId, StackName: stackName, ChangeSetId: arn, ChangeSetName: changeSetName,
      Status: 'CREATE_COMPLETE', ExecutionStatus: executionStatus, Tags: tags,
      Parameters: parameters.map(({ ParameterKey }) => ({ ParameterKey, UsePreviousValue: true })),
      Changes: Object.entries(stage.resourceActions).map(([LogicalResourceId, Action]) => {
        const document = documents[Action === 'Remove' ? predecessorPhase[phase] : phase];
        const resource = { Action, LogicalResourceId, ResourceType: document.Resources[LogicalResourceId].Type };
        if (Action === 'Remove') resource.PolicyAction = 'Delete';
        if (Action === 'Modify') Object.assign(resource, { Replacement: 'False', Scope: ['Properties'],
          Details: [{ Target: { Attribute: 'Properties', Name: 'DeletionProtection', RequiresRecreation: 'Never' } }],
        });
        return { Type: 'Resource', ResourceChange: resource };
      }),
    };
  }
  const scoped = createFirstOpenRdsOnlyNextRdsStage({
    reviewBytes, oldReviewBytes, scope: activeScope, now: () => now, sleep: async ms => { now += ms; },
    bind: (key, id) => bound.set(key, id), onEvent: event => events.push(event),
    async call(key, parameters, { deadlineMs }) {
      const hyphen = key.indexOf('-');
      const phase = key.slice(0, hyphen);
      const action = key.slice(hyphen + 1);
      const pendingDisarm = delayDisarmPoll && key === 'disarm-execute-poll' && !calls.some(row => row.key === key);
      if (pendingDisarm) now += 70_000;
      calls.push({ key, parameters, deadlineMs, sentAt: now });
      const arn = bound.get(phase + 'ChangeSetArn');
      switch (action) {
        case 'no-other-changes': return { Summaries: [] };
        case 'create': {
          const name = wrongAck ? 'wrong-name' : parameters.ChangeSetName;
          return { StackId: stackId, Id: 'arn:aws:cloudformation:ca-central-1:402010193138:changeSet/' + name +
            '/01234567-89ab-cdef-0123-456789abcdef' };
        }
        case 'preview': return changeSet(phase, arn, 'AVAILABLE');
        case 'preview-original':
        case 'independent-original': return template(phase);
        case 'pre-execute-stack': return stacks(predecessorPhase[phase], previous.get(phase));
        case 'execute':
          if (executeUnknown) throw Error('raw transport error shared only with transport');
          executedAt.set(phase, iso(now));
          return {};
        case 'execute-poll':
          if (pendingDisarm) return { Stacks: [{ ...stacks(phase, executedAt.get(phase)).Stacks[0], StackStatus: 'UPDATE_IN_PROGRESS' }] };
          return stacks(phase, executedAt.get(phase));
        case 'independent-stack': return stacks(phase, executedAt.get(phase));
        case 'independent-change': return changeSet(phase, arn, 'EXECUTE_COMPLETE');
        case 'independent-bindings': return resources(phase);
        default: assert.fail('Unexpected selector ' + key);
      }
    },
  });
  return { scoped, calls, events, bound, runStage(phase, baseline) {
    previous.set(phase, baseline.lastUpdatedAt);
    now = Math.max(now, Date.parse(baseline.lastUpdatedAt) + 1000);
    return scoped.runStage({ phase, baseline, templateBytes: templates[phase] });
  } };
}

test('runs the three inherited exact change sets in the new window with separately bound ACKs and new-scope receipts', async () => {
  const fixture = harness();
  let baseline = original;
  for (const phase of ['forward', 'disarm', 'retire']) {
    const { receipt, snapshot } = await fixture.runStage(phase, baseline);
    assert.equal(receipt.trialScopeSha256, scope.scopeSha256);
    assert.equal(receipt.windowKey, scope.windowKey);
    assert.equal(receipt.changeSetArn, fixture.bound.get(phase + 'ChangeSetArn'));
    assert.equal(receipt.stageVerificationSha256.length, 64);
    baseline = snapshot;
  }
  assert.deepEqual(baseline.bindings, original.bindings);
  assert.equal(fixture.calls.filter(row => row.key.endsWith('-create')).length, 3);
  assert.equal(fixture.calls.filter(row => row.key.endsWith('-execute')).length, 3);
  assert.equal(fixture.events.filter(row => row.state === 'STAGE_CONFIRMED').length, 3);
  assert.equal(fixture.calls.find(row => row.key === 'forward-execute').deadlineMs, scope.window.paidForwardSubmitBy);
  assert.equal(fixture.calls.find(row => row.key === 'retire-execute').deadlineMs, scope.window.retirementSubmitBy);
  assert.equal(fixture.calls.find(row => row.key === 'retire-independent-stack').deadlineMs, scope.window.independentStopBy);
  assert.doesNotMatch(JSON.stringify(fixture.events), /TemplateBody|ParameterValue/);
  await assert.rejects(fixture.runStage('retire', baseline), /STAGE_ATTEMPT/);
});

test('same-name authority uses only inherited selector bytes and a distinct stage and dispatcher ledger', async () => {
  const sameNameReview = read(directory + 'nov30-rds-private-verification-same-name.review.pending.json');
  const sameNameDigest = sha(sameNameReview);
  const openedAt = '2026-11-30T15:56:00-05:00';
  const consoleObservedAt = '2026-11-30T15:55:00-05:00';
  const { account, region, consolePrincipalArn, principalArn, principalUserId } = manifest.identity;
  const { cloudShellName } = manifest.resources;
  const same = bindFirstOpenRdsOnlySameNameScope({ reviewBytes: sameNameReview, openedAt, now: Date.parse(openedAt), readArtifact: read,
    approvalBytes: Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-same-name-field-approval/v1',
      scopeSha256: sameNameDigest, confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true,
      observedAtLocal: '2026-11-30T15:54:00-05:00' })),
    consoleReceiptBytes: Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-same-name-console-ready/v1',
      scopeSha256: sameNameDigest, observedAtLocal: consoleObservedAt, userConfirmed: true, namesakeAbsent: true,
      networkPreserved: true, account, region, principalArn: consolePrincipalArn, cloudShellName })),
    actor: { ...manifest.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
      identityObservedAt: consoleObservedAt, consoleObservedAt, outerExpiresAt: '2026-11-30T19:00:00-05:00' },
  });
  assert.equal(same.selectorSha256, sha(reviewBytes));
  assert.notEqual(same.scopeSha256, scope.scopeSha256);
  assert.notEqual(same.windowKey, scope.windowKey);
  const fixture = harness({ activeScope: same });
  let baseline = original;
  for (const phase of ['forward', 'disarm', 'retire']) {
    const { receipt, snapshot } = await fixture.runStage(phase, baseline);
    assert.equal(receipt.trialScopeSha256, sameNameDigest);
    assert.equal(receipt.windowKey, same.windowKey);
    assert.match(receipt.changeSetArn, new RegExp(`changeSet/t42p-${same.windowKey}-${phase}/`));
    baseline = snapshot;
  }
  assert.deepEqual(baseline.bindings, original.bindings);
  assert.ok(fixture.events.every(row => row.scopeSha256 === sameNameDigest));

  const claims = [];
  const options = { now: () => same.window.openedAt, attempt: row => { claims.push(row); return true; },
    gateWrite: () => false, guard: { assertCurrent: () => ({ generation: 'offline-same-name', expiresAt: same.window.independentStopBy }) },
    callTransport: () => ({ Account: account, Arn: principalArn, UserId: principalUserId }),
  };
  const dispatch = createFirstOpenRdsOnlyNextDispatcher({ ...options, scope: same });
  assert.throws(() => createFirstOpenRdsOnlyNextDispatcher({ ...options, scope: { ...same } }), /DISPATCH_SCOPE/);
  assert.throws(() => harness({ activeScope: { ...same } }), /REVIEW_SCOPE/);
  assert.throws(() => createFirstOpenRdsOnlyNextRdsStage({ reviewBytes: sameNameReview, oldReviewBytes, scope: same }), /REVIEW_BYTES/);
  await dispatch.callRow('identity');
  assert.equal(claims[0].scopeSha256, sameNameDigest);
  await assert.rejects(dispatch.call('pre-start-original', { ...dispatch.parametersFor('pre-start-original'), TemplateStage: 'Processed' }),
    /REQUEST_PARAMETERS/);
  for (const old of [same.priorSource, same.additionalPreviousSource]) {
    assert.throws(() => dispatch.bind({ sourceGroupId: old.groupId }), /PRIOR_SOURCE/);
    assert.throws(() => dispatch.bind({ sourceManagedEniId: old.eniId }), /PRIOR_SOURCE/);
  }
  assert.equal(claims.length, 1);
});

test('preserves the exact last checkpoint and never binds a wrong ACK or repeats an unknown execute', async () => {
  const bad = harness({ wrongAck: true });
  await assert.rejects(bad.runStage('forward', original), error => error.checkpoint === 'CREATE_SENT');
  assert.equal(bad.bound.size, 0);
  assert.deepEqual(bad.calls.map(row => row.key), ['forward-no-other-changes', 'forward-create']);
  const unknown = harness({ executeUnknown: true });
  await assert.rejects(unknown.runStage('forward', original), error => error.checkpoint === 'EXECUTE_SENT' &&
    error.changeSetArn === unknown.bound.get('forwardChangeSetArn'));
  assert.equal(unknown.events.at(-1).state, 'STAGE_STOPPED');
  assert.equal(unknown.calls.filter(row => row.key === 'forward-execute').length, 1);
  assert.equal(unknown.calls.some(row => row.key === 'forward-independent-stack'), false);
});

test('paces the disarm poll from the actual request when authentication renewal delayed the first dispatch', async () => {
  const fixture = harness({ delayDisarmPoll: true });
  const { snapshot } = await fixture.runStage('forward', original);
  const disarmed = await fixture.runStage('disarm', snapshot);
  const polls = fixture.calls.filter(row => row.key === 'disarm-execute-poll');
  assert.equal(polls.length, 2);
  assert.equal(polls[1].sentAt - polls[0].sentAt, 60_000);
  assert.equal(disarmed.receipt.phase, 'disarm');
});

test('adapts only unchanged target and terminal read selectors with exact dynamic arguments', () => {
  const { scoped } = harness();
  assert.deepEqual(scoped.resolveTargetRead({ key: 'rds-before-disarm' }).parameters,
    { DBInstanceIdentifier: manifest.resources.dbName });
  assert.throws(() => scoped.resolveTargetRead({ key: 'source-cloudshell-audit' }), /TARGET_SELECTOR/);
  assert.throws(() => scoped.resolveTargetRead({ key: 'rds-secret-metadata',
    bindings: { newRdsMasterSecretArn: 'secret:other' } }), /TARGET_SECRET_SELECTOR/);
  const bindings = { newRdsRouteTable: 'rtb-0123456789abcdef0' };
  const scopeRead = scoped.resolveFinalRead({ key: 'final-rds-route', bindings });
  assert.equal(scoped.projectFinalRead({ key: 'final-rds-route', bindings, parameters: scopeRead.parameters,
    response: { RouteTables: [] } }).status, 'ABSENT');
  assert.throws(() => scoped.projectFinalRead({ key: 'final-rds-route', bindings, parameters: {},
    response: { RouteTables: [] } }), /FINAL_PARAMETERS/);
});

test('binds zero-access observations to the same private ENI and preserves failed-ingress fencing', () => {
  const { scoped } = harness();
  const { account, region } = manifest.identity;
  const groupId = 'sg-0123456789abcdef1';
  const targetGroupId = 'sg-0123456789abcdef2';
  const eniId = 'eni-0123456789abcdef1';
  const source = { state: 'EXACT_ACTIVE_CLOUDSHELL_SOURCE', account, region, vpcId: manifest.resources.vpc,
    subnetId: manifest.resources.subnet, observedAt: iso(start + 20 * 60_000), privateIpv4: '172.31.18.15',
    eniId, sourceGroupId: groupId };
  const rds = { state: 'RDS_TARGET_CONFIRMED', dbInstanceArn: manifest.resources.dbArn, dbiResourceId: 'db-ABCDEFGH1234567890',
    trialStartedAt: iso(start + 21 * 60_000), observedAt: iso(start + 22 * 60_000), deletionProtection: true, targetGroupId };
  const args = {
    phase: 'before-disarm', sourceBinding: { ...source, readbackSha256: sha(JSON.stringify(source)) },
    target: { ...rds, readbackSha256: sha(canonicalJson(rds)) }, targetIngressResult: { SecurityGroupRules: [] },
    ledger: { targetIngressAttempts: 0, databaseConnectionAttempts: 0, ambiguities: 0 },
    eniResult: { NetworkInterfaces: [{ NetworkInterfaceId: eniId, OwnerId: account, VpcId: source.vpcId, SubnetId: source.subnetId,
      Status: 'in-use', PrivateIpAddress: source.privateIpv4, Groups: [{ GroupId: groupId }],
      TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }] }] },
  };
  const proof = scoped.projectNoAccess(args);
  assert.equal(proof.state, 'NO_DATABASE_ACCESS_PROVED');
  assert.equal(proof.trialScopeSha256, scope.scopeSha256);
  assert.throws(() => scoped.projectNoAccess({ ...args, ledger: { ...args.ledger, targetIngressAttempts: 1 } }), /NO_ACCESS_LEDGER/);
  assert.throws(() => scoped.projectNoAccess({ ...args, phase: 'after-disarm' }), /NO_ACCESS_SCOPE/);
  assert.throws(() => scoped.projectNoAccess({ ...args, eniResult: { NetworkInterfaces: [] } }), /NO_ACCESS_ENI/);
  const publicEni = structuredClone(args.eniResult);
  publicEni.NetworkInterfaces[0].Association = { PublicIp: '203.0.113.1' };
  assert.throws(() => scoped.projectNoAccess({ ...args, eniResult: publicEni }), /NO_ACCESS_ENI/);
});
