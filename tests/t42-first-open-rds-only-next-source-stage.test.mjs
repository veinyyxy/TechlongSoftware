import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { collectFirstOpenRdsOnlyNextSourceStage, prepareFirstOpenRdsOnlyNextSourceStage, withdrawFirstOpenRdsOnlyNextSourceStage }
  from '../ops/aws-sandbox/first-open-rds-only-next-source-stage.mjs';
import { projectFirstOpenRdsOnlySourceRules } from '../ops/aws-sandbox/first-open-rds-only-source.mjs';

const manifest = JSON.parse(readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/' +
  'nov30-rds-private-verification-next-source.review.pending.json', import.meta.url), 'utf8'));
const { account, region, consolePrincipalArn: principalArn, principalUserId } = manifest.identity;
const { cloudShellName: name, vpc: vpcId, subnet: subnetId } = manifest.resources;
const sourceGroupId = 'sg-11112222333344445';
const environmentId = 'environment-exact-1234';
const sessionId = 'cloudshell-session-1234';
const eniId = 'eni-11112222333344445';
const privateIpv4 = '172.31.16.123';
const openedAt = Date.parse('2026-11-30T20:00:00.281Z');
const at = minutes => openedAt + minutes * 60_000;
const iso = stamp => new Date(stamp).toISOString();
const scope = { manifest, scopeSha256: 'b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2',
  windowKey: '20261130-2000',
  window: { openedAt, sourceReadyBy: at(22), retirementSubmitBy: at(92), independentStopBy: at(120) },
  priorSource: { groupId: 'sg-00000000', eniId: 'eni-00000000' } };
const sourcePreparation = { sourceGroupId, isolatedReadback: projectFirstOpenRdsOnlySourceRules({
  result: { SecurityGroupRules: [] }, groupId: sourceGroupId, phase: 'isolated' }) };
const consoleEvidence = { userConfirmed: true, state: 'active', account, region, principalArn, name, vpcId, subnetId,
  sourceGroupId, environmentId, sessionId, observedAt: iso(at(3)) };
const diagnostics = { environmentId, sessionId, privateIpv4, psqlVersion: 'psql (PostgreSQL) 16.15',
  caSha256: manifest.handoff.ca.sha256, sqlSha256: manifest.handoff.sql.sha256, observedAt: iso(at(4)) };
const browserEvidence = { environment: { operation: 'createEnvironment', environmentId, succeeded: true, observedAt: iso(at(1)) },
  session: { operation: 'createSession', requestEnvironmentId: environmentId, sessionId, succeeded: true, observedAt: iso(at(2)) } };
const consoleBracket = { startAt: iso(at(0.5)), endAt: iso(at(2.5)) };
const eni = { NetworkInterfaceId: eniId, Status: 'in-use', OwnerId: account, VpcId: vpcId, SubnetId: subnetId,
  PrivateIpAddress: privateIpv4, RequesterManaged: false, Operator: { Managed: false }, Attachment: { Status: 'attached' },
  Groups: [{ GroupId: sourceGroupId }], TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }] };

function trailEvent(operation, overrides = {}) {
  const create = operation === 'createEnvironment';
  const event = { eventSource: 'cloudshell.amazonaws.com', eventName: operation,
    eventID: create ? 'a06204df-1939-4e29-9ed7-843807d46ab0' : 'a06204df-1939-4e29-9ed7-843807d46ab1',
    eventTime: iso(at(create ? 1 : 2)), awsRegion: region, recipientAccountId: account,
    userIdentity: { type: 'IAMUser', arn: principalArn, accountId: account, principalId: principalUserId },
    requestParameters: create ? { name, vpcId, subnetId, securityGroupIds: [sourceGroupId] } : { environmentId },
    responseElements: create ? { environmentId } : { sessionId }, ...overrides };
  return { EventId: event.eventID, EventName: event.eventName, EventSource: event.eventSource, EventTime: event.eventTime,
    CloudTrailEvent: JSON.stringify(event) };
}

function fake(sequence, clock = at(5)) {
  let current = clock;
  const calls = [];
  const binds = new Map();
  const wait = async milliseconds => { assert(milliseconds > 0 && milliseconds <= 60_000); current += milliseconds; };
  const call = async (key, parameters, options) => {
    calls.push({ key, parameters, options, at: current });
    const [expected, response] = sequence.shift() ?? [];
    assert.equal(key, expected);
    if (response instanceof Error) throw response;
    return response;
  };
  return { calls, binds, access: { call, bind: (key, value) => binds.set(key, value), wait, now: () => current } };
}

function collect(access, inputs = {}) {
  return collectFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation, consoleEvidence, diagnostics, browserEvidence,
    consoleBracket, ...access, ...inputs });
}

const typedNotFound = code => Object.assign(Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode: code });

test('browser source independently binds only the witnessed private IPv4 and may reread one complete empty inventory', async () => {
  const f = fake([['source-eni-bound', { NetworkInterfaces: [] }], ['source-eni-bound', { NetworkInterfaces: [eni] }]]);
  const { binding } = await collect(f.access);
  assert.equal(binding.eniId, eniId);
  assert.equal(binding.idProof.kind, 'user-observed-cloudshell-requests');
  assert.equal(f.binds.get('sourceManagedEniId'), eniId);
  assert.equal(f.binds.get('sourcePrivateIpv4'), privateIpv4);
  assert.equal(f.calls[1].at - f.calls[0].at, 30_000);
  assert.equal(f.calls[0].parameters.IncludeManagedResources, true);
  assert.deepEqual(f.calls[0].parameters.Filters, [{ Name: 'vpc-id', Values: [vpcId] }, { Name: 'subnet-id', Values: [subnetId] },
    { Name: 'group-id', Values: [sourceGroupId] }, { Name: 'tag-key', Values: ['ManagedByCloudShell'] },
    { Name: 'private-ip-address', Values: [privateIpv4] }]);
});

test('malformed browser evidence, incomplete or mismatching ENI rows do not obtain another read', async () => {
  const malformed = fake([]);
  await assert.rejects(collect(malformed.access, { browserEvidence: { ...browserEvidence,
    session: { ...browserEvidence.session, requestEnvironmentId: 'another-env' } } }), /BROWSER_CHAIN/);
  assert.equal(malformed.calls.length, 0);
  for (const result of [{ NetworkInterfaces: [], NextContinuationToken: 'more' },
    { NetworkInterfaces: [{ ...eni, PrivateIpAddress: '172.31.16.124' }] }, typedNotFound('AccessDenied')]) {
    const f = fake([['source-eni-bound', result]]);
    await assert.rejects(collect(f.access));
    assert.equal(f.calls.length, 1);
    assert.equal(f.binds.has('sourceManagedEniId'), false);
  }
});

test('only the missing browser chain uses a complete original CloudTrail bracket and bounded later ingestion check', async () => {
  const create = trailEvent('createEnvironment');
  const session = trailEvent('createSession');
  const f = fake([['source-cloudshell-audit', { Events: [create] }], ['source-cloudshell-audit', { Events: [create, session] }],
    ['source-eni-bound', { NetworkInterfaces: [eni] }]]);
  const { binding } = await collect(f.access, { browserEvidence: undefined,
    consoleEvidence: { ...consoleEvidence, environmentId: undefined, sessionId: undefined } });
  assert.equal(binding.environmentId, environmentId);
  assert.equal(binding.sessionId, sessionId);
  assert.equal(binding.idProof.kind, 'cloudtrail-explicit-cloudshell-ids');
  const [first, second] = f.calls;
  assert.equal(second.at - first.at, 300_000);
  assert.deepEqual(first.parameters, { StartTime: consoleBracket.startAt, EndTime: consoleBracket.endAt, MaxResults: 50,
    LookupAttributes: [{ AttributeKey: 'EventSource', AttributeValue: 'cloudshell.amazonaws.com' }] });
  assert.deepEqual(first.parameters, second.parameters);
  assert.deepEqual(first.options.observation, { browserFieldsMissing: true });
  assert.deepEqual(second.options.observation, { browserFieldsMissing: true, ingestionDelayPlausible: true });
  for (const bad of [{ Events: [], NextToken: 'more' }, { Events: [trailEvent('createEnvironment', {
    requestParameters: { name: 'different', vpcId, subnetId, securityGroupIds: [sourceGroupId] } })] },
    { Events: [trailEvent('createSession', { responseElements: { sessionId: 'wrong-session' } })] }]) {
    const rejected = fake([['source-cloudshell-audit', bad]]);
    await assert.rejects(collect(rejected.access, { browserEvidence: undefined }), /TRAIL/);
    assert.equal(rejected.calls.length, 1);
  }
});

test('closed bound source waits 420 seconds between matching attached ENI and typed absence, then independently verifies group', async () => {
  const opening = fake([['source-eni-bound', { NetworkInterfaces: [eni] }]]);
  const { binding } = await collect(opening.access);
  const closed = { ...consoleEvidence, state: 'closed', sessionClosed: true, environmentAbsent: true, observedAt: iso(at(30)) };
  const f = fake([['source-eni-release', { NetworkInterfaces: [eni] }],
    ['source-eni-release', typedNotFound('InvalidNetworkInterfaceID.NotFound')],
    ['source-vpc-group-dependencies', { NetworkInterfaces: [] }], ['source-delete', {}],
    ['source-specific-group', typedNotFound('InvalidGroup.NotFound')]], at(31));
  const verified = await withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation, binding, consoleEvidence: closed, ...f.access });
  assert.equal(verified.state, 'NEXT_SOURCE_WITHDRAWAL_INDEPENDENTLY_CONFIRMED');
  assert.equal(verified.released.eniId, eniId);
  assert.equal(verified.absent.providerCode, 'InvalidGroup.NotFound');
  assert.equal(f.calls[1].at - f.calls[0].at, 420_000);
  assert.deepEqual(f.calls[0].parameters, { NetworkInterfaceIds: [eniId], IncludeManagedResources: true });
  assert.deepEqual(f.calls[2].parameters.Filters, [{ Name: 'vpc-id', Values: [vpcId] }, { Name: 'group-id', Values: [sourceGroupId] }]);
  assert.deepEqual(f.calls[3].parameters, { GroupId: sourceGroupId });

  const late = fake([['source-eni-release', { NetworkInterfaces: [eni] }]], at(86));
  await assert.rejects(withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation, binding, consoleEvidence: closed, ...late.access }),
    /ENI_RELEASE_PENDING/);
  assert.equal(late.calls.length, 1);
});

test('named closure without IDs requires both independent empty inventories and does not retarget a remaining ENI', async () => {
  const confirmedNamedClosure = { ...consoleEvidence, environmentId: undefined, sessionId: undefined, state: 'closed-no-ids',
    sessionClosed: true, environmentAbsent: true, observedAt: iso(at(29)) };
  const f = fake([['source-eni-inventory', { NetworkInterfaces: [] }], ['source-vpc-group-dependencies', { NetworkInterfaces: [eni] }]], at(30));
  await assert.rejects(withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation, confirmedNamedClosure, ...f.access }),
    /GROUP_DEPENDENCIES_REMAIN/);
  assert.equal(f.calls.length, 2);
  const denied = fake([], at(30));
  await assert.rejects(withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation,
    confirmedNamedClosure: { ...confirmedNamedClosure, sessionClosed: false }, ...denied.access }), /NAMED_CLOSURE/);
  assert.equal(denied.calls.length, 0);
});

test('an independently owned partial group can be withdrawn only when the exact source never started', async () => {
  const group = { GroupId: sourceGroupId, OwnerId: account, VpcId: vpcId, GroupName: name,
    Description: 'T4.2 one-time private RDS verification source', IpPermissions: [] };
  const sim = manifest.directAws.reads.find(row => row.key === 'sim-platform-control-and-retirement');
  const allowed = { EvaluationResults: sim.parameters.ActionNames.map(EvalActionName => ({ EvalActionName, EvalDecision: 'allowed' })) };
  const f = fake([['sim-platform-control-and-retirement', allowed], ['source-create', { GroupId: sourceGroupId }],
    ['source-specific-group', { SecurityGroups: [group] }], ['source-rules', Error('deny-scoped-rule-read')]]);
  let partial;
  await assert.rejects(prepareFirstOpenRdsOnlyNextSourceStage({ scope, ...f.access, onPartial: facts => { partial = facts; } }),
    /deny-scoped-rule-read/);
  assert.equal(partial.state, 'NEXT_SOURCE_GROUP_CREATED_AND_OWNED');
  assert.equal(partial.created.groupId, sourceGroupId);
  const confirmedNamedClosure = { ...consoleEvidence, environmentId: undefined, sessionId: undefined, state: 'never-started',
    environmentAbsent: true, observedAt: iso(at(10)) };
  const closing = fake([['source-eni-inventory', { NetworkInterfaces: [] }], ['source-vpc-group-dependencies', { NetworkInterfaces: [] }],
    ['source-delete', {}], ['source-specific-group', { SecurityGroups: [] }]], at(11));
  const receipt = await withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation: partial, confirmedNamedClosure, ...closing.access });
  assert.equal(receipt.absent.absent, true);
  const reject = fake([], at(11));
  await assert.rejects(withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation: partial,
    confirmedNamedClosure: { ...confirmedNamedClosure, state: 'closed-no-ids', sessionClosed: true }, ...reject.access }), /SOURCE_ISOLATION/);
  await assert.rejects(withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation: { ...partial, windowKey: '20261130-1930' },
    confirmedNamedClosure, ...reject.access }), /PARTIAL_SOURCE_OWNERSHIP/);
  assert.equal(reject.calls.length, 0);
});
