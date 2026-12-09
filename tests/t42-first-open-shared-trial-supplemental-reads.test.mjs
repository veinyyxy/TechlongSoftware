import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFirstOpenSharedTrialSupplementalReads,
  hashFirstOpenSharedTrialSupplementalEvidence,
} from '../ops/aws-sandbox/first-open-shared-trial-supplemental-reads.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const principalId = 'AIDAV3GNMXTZEO7SHLC2X';
const dbName = 'techlong-sandbox-control-pg16';
const dbArn = `arn:aws:rds:${region}:${account}:db:${dbName}`;
const stackId = `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`;
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const trialScopeSha256 = 'a'.repeat(64);
const sha = letter => letter.repeat(64);
const start = Date.parse('2026-11-29T16:00:00Z');
const at = (minutes, milliseconds = 0) => start + minutes * 60_000 + milliseconds;
const stamp = (minutes, milliseconds) => new Date(at(minutes, milliseconds)).toISOString();
const window = { opensAt: start, freezeAt: at(20), submitBy: at(50), closesAt: at(120) };
const binding = { account, region, operatorArn, vpcId, subnetId, dbArn, trialScopeSha256,
  dbiResourceId: 'db-ABCDEFGHIJKL12345678', sourceGroupId: 'sg-11112222333344445', targetGroupId: 'sg-11112222333344446',
  targetIngressRuleId: 'sgr-11112222333344445', sessionId: 'session-exact-12345', environmentId: 'environment-exact-12345',
  eniId: 'eni-11112222333344445' };
const targetBindings = { FirstOpenPostgresDatabase: { physicalId: dbName },
  FirstOpenPostgresSecurityGroup: { physicalId: binding.targetGroupId } };
const edge = { trialScopeSha256, readbackSha256: sha('b'), observedAt: stamp(10),
  albArn: `arn:aws:elasticloadbalancing:${region}:${account}:loadbalancer/app/techlong-sandbox-shared-v1/1234567890abcdef`,
  interfaces: [{ id: 'eni-00000000000000001' }, { id: 'eni-00000000000000000' }] };
const exitInput = { binding, actionStartedAt: stamp(29, 328), afterCleanupAt: stamp(32) };
const approvedSourceScopeSha256 = sha('c');
const approvalSha256 = sha('d');

function stage(which, startedAt, observedAt, bindings) {
  return { trialScopeSha256, startedAt: stamp(startedAt), observedAt: stamp(observedAt), bindings,
    state: 'confirmed', stackId, stackStatus: 'UPDATE_COMPLETE', templateSha256: sha('e'), readbackSha256: sha('f'),
    changeSetArn: `arn:aws:cloudformation:${region}:${account}:changeSet/t42p-20261129-1100-${which}/1234` };
}

const disarmed = stage('disarm', 24, 26, targetBindings);
const retired = stage('retire', 48, 53, {});
const allowedRule = { GroupId: binding.targetGroupId, GroupOwnerId: account, SecurityGroupRuleId: binding.targetIngressRuleId,
  IsEgress: false, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
  ReferencedGroupInfo: { GroupId: binding.sourceGroupId, UserId: account, VpcId: vpcId } };

function track(which, time, extra = {}) {
  const session = which === 'deleteSession';
  const eventId = session ? 'ac021032-195a-1cfa-35ac-0a222a42e322' : 'ac021032-195a-1cfa-35ac-0a222a42e323';
  const parameters = { environmentId: binding.environmentId, ...(session && { sessionId: binding.sessionId }) };
  const event = { eventID: eventId, eventName: which, eventTime: stamp(time), eventSource: 'cloudshell.amazonaws.com',
    awsRegion: region, recipientAccountId: account, readOnly: false,
    userIdentity: { type: 'IAMUser', accountId: account, principalId, arn: operatorArn }, requestParameters: parameters, ...extra };
  return { EventId: event.eventID, EventName: event.eventName, EventSource: event.eventSource, EventTime: event.eventTime,
    CloudTrailEvent: JSON.stringify(event) };
}

function zeroLedger(overrides = {}) {
  return { trialScopeSha256, observedAt: stamp(20), readbackSha256: sha('9'), sourceActionsClosed: true,
    ambiguities: 0, sourceGroupCreates: 0, targetIngressAuthorizations: 0, environmentCreates: 0, sessionsStarted: 0,
    databaseConnections: 0, adminDatabaseConnections: 0, ...overrides };
}

function fixture(overrides = {}) {
  let current = at(27);
  const requests = [];
  const moveTo = minute => { current = at(minute); };
  const defaultResult = {
    postDisarmIngress: { SecurityGroupRules: [allowedRule] },
    cloudShellExit: { Events: [track('deleteSession', 29), track('deleteEnvironment', 31)] },
    albExactEniRelease: { NetworkInterfaces: [] },
    neverStartedEniInventory: { NetworkInterfaces: [] },
  };
  const adapter = createFirstOpenSharedTrialSupplementalReads({ trialScopeSha256, window, now: () => current, read(request) {
    requests.push(request);
    return typeof overrides[request.key] === 'function' ? overrides[request.key](moveTo) : overrides[request.key] ?? defaultResult[request.key];
  } });
  return { ...adapter, requests, moveTo };
}

function checkReceipt(receipt) {
  const { readbackSha256, ...evidence } = receipt;
  assert.equal(readbackSha256, hashFirstOpenSharedTrialSupplementalEvidence(evidence));
  assert.equal(receipt.trialScopeSha256, trialScopeSha256);
  assert(Object.isFrozen(receipt));
}

test('C1, C2 and C3 use the exact three approved reads in one window and return linked receipts', () => {
  const read = fixture();
  const rule = read.readPostDisarmIngress({ disarmed, binding });
  assert.equal(rule.afterReadbackSha256, disarmed.readbackSha256);
  assert.equal(rule.targetIngressRuleId, binding.targetIngressRuleId);
  assert.equal(rule.soleIngress, true);
  read.moveTo(34);
  const exit = read.readCloudShellExit(exitInput);
  assert.equal(exit.bindingSha256, rule.bindingSha256);
  assert.deepEqual(exit.session, { id: binding.sessionId, state: 'closed' });
  assert.deepEqual(exit.environment, { id: binding.environmentId, state: 'absent' });
  assert.deepEqual(exit.events.map(event => event.eventName), ['deleteSession', 'deleteEnvironment']);
  read.moveTo(54);
  const release = read.readAlbRelease({ edge, retired, approvedSourceScopeSha256, approvalSha256 });
  assert.equal(release.edgeReadbackSha256, edge.readbackSha256);
  assert.equal(release.retiredReadbackSha256, retired.readbackSha256);
  assert.equal(release.returnedCount, 0);
  for (const receipt of [rule, exit, release]) checkReceipt(receipt);
  assert.deepEqual(read.requests, [
    { key: 'postDisarmIngress', service: 'ec2', action: 'describe-security-group-rules', deadlineMs: window.submitBy,
      parameters: { Filters: [{ Name: 'group-id', Values: [binding.targetGroupId] }] } },
    { key: 'cloudShellExit', service: 'cloudtrail', action: 'lookup-events', deadlineMs: window.submitBy,
      parameters: { LookupAttributes: [{ AttributeKey: 'EventSource', AttributeValue: 'cloudshell.amazonaws.com' }],
        StartTime: stamp(29), EndTime: stamp(34), MaxResults: 50 } },
    { key: 'albExactEniRelease', service: 'ec2', action: 'describe-network-interfaces', deadlineMs: window.closesAt,
      parameters: { Filters: [{ Name: 'network-interface-id', Values: edge.interfaces.map(row => row.id).sort() }],
        IncludeManagedResources: true, MaxResults: 100 } },
  ]);
  assert.throws(() => read.readAlbRelease({ edge, retired, approvedSourceScopeSha256, approvalSha256 }), /READ_CAP/);
});

test('C1 needs a confirmed disarm and exactly the sole original ingress, and consumes unknown outcomes', () => {
  const read = fixture({ postDisarmIngress: () => { throw Error('provider response lost'); } });
  assert.throws(() => read.readPostDisarmIngress({ disarmed: { ...disarmed, state: 'pending' }, binding }), /STACK_STAGE/);
  assert.throws(() => read.readPostDisarmIngress({ disarmed, binding: { ...binding, targetGroupId: 'sg-11112222333344444' } }), /DISARM_TARGET_BINDING/);
  assert.equal(read.requests.length, 0);
  assert.throws(() => read.readPostDisarmIngress({ disarmed, binding }), /provider response lost/);
  assert.throws(() => read.readPostDisarmIngress({ disarmed, binding }), /READ_CAP/);
  for (const rules of [[], [{ ...allowedRule, FromPort: 5433 }], [{ ...allowedRule, ReferencedGroupInfo: { GroupId: binding.targetGroupId, UserId: account } }],
    [allowedRule, { ...allowedRule, SecurityGroupRuleId: 'sgr-11112222333344446' }]]) {
    const other = fixture({ postDisarmIngress: { SecurityGroupRules: rules } });
    assert.throws(() => other.readPostDisarmIngress({ disarmed, binding }), /SOLE_INGRESS/);
    assert.equal(other.requests.length, 1);
  }
});

test('C2 rejects missing IDs, failed or duplicate exit events, timestamp or actor drift and incomplete pages', () => {
  const session = track('deleteSession', 29);
  const environment = track('deleteEnvironment', 31);
  for (const [response, expected] of [
    [{ Events: [session] }, /TRAIL_EXIT_EVENT_REQUIRED/],
    [{ Events: [session, track('deleteEnvironment', 31, { requestParameters: {} })] }, /TRAIL_EXIT_EVENT_REQUIRED/],
    [{ Events: [session, track('deleteEnvironment', 31, { errorCode: 'AccessDenied' })] }, /TRAIL_EXIT_EVENT_BINDING/],
    [{ Events: [session, track('deleteEnvironment', 31, { userIdentity: { type: 'IAMUser', arn: operatorArn, accountId: account, principalId: 'wrong-id' } })] }, /TRAIL_EXIT_EVENT_BINDING/],
    [{ Events: [session, track('deleteEnvironment', 33)] }, /TRAIL_EXIT_EVENT_BINDING/],
    [{ Events: [session, track('deleteEnvironment', 28)] }, /TRAIL_EXIT_EVENT_BINDING/],
    [{ Events: [track('deleteSession', 31), track('deleteEnvironment', 30)] }, /TRAIL_EXIT_ORDER/],
    [{ Events: [session, environment, { ...environment }] }, /TRAIL_DUPLICATE_EVENT/],
    [{ Events: [session, environment], NextToken: 'another-page' }, /INCOMPLETE_PAGE/],
  ]) {
    const read = fixture({ cloudShellExit: response });
    read.moveTo(34);
    assert.throws(() => read.readCloudShellExit(exitInput), expected);
    assert.throws(() => read.readCloudShellExit(exitInput), /READ_CAP/);
    assert.equal(read.requests.length, 1);
  }
});

test('C2 handles known partial cleanup without claiming a session and rejects a substituted binding', () => {
  const partial = fixture({ cloudShellExit: { Events: [track('deleteEnvironment', 31)] } });
  partial.moveTo(34);
  const result = partial.readCloudShellExit({ ...exitInput, binding: { ...binding, sessionId: null } });
  assert.equal(result.session, undefined);
  assert.deepEqual(result.events.map(event => event.eventName), ['deleteEnvironment']);
  checkReceipt(result);
  const read = fixture();
  read.readPostDisarmIngress({ disarmed, binding });
  read.moveTo(34);
  assert.throws(() => read.readCloudShellExit({ ...exitInput, binding: { ...binding, sessionId: 'session-substituted' } }), /SOURCE_REPLACED/);
  assert.equal(read.requests.length, 1);
});

test('C4 is mutually exclusive with the started branch and requires zero environment and session attempts', () => {
  const read = fixture();
  assert.throws(() => read.readNeverStartedInventory({ after: zeroLedger({ environmentCreates: 1 }) }), /ZERO_ATTEMPT_LEDGER/);
  assert.throws(() => read.readNeverStartedInventory({ after: zeroLedger({ ambiguities: 1 }) }), /ZERO_ATTEMPT_LEDGER/);
  assert.throws(() => read.readNeverStartedInventory({ after: zeroLedger({ targetIngressAuthorizations: 1 }) }), /ZERO_ATTEMPT_LEDGER/);
  assert.equal(read.requests.length, 0);
  const after = zeroLedger({ sourceGroupCreates: 1, targetIngressAuthorizations: 1 });
  const inventory = read.readNeverStartedInventory({ after });
  assert.equal(inventory.afterReadbackSha256, after.readbackSha256);
  assert.deepEqual(inventory.managedEni, { matches: 0 });
  checkReceipt(inventory);
  assert.throws(() => read.readPostDisarmIngress({ disarmed, binding }), /SOURCE_BRANCH/);
  read.moveTo(34);
  assert.throws(() => read.readCloudShellExit(exitInput), /SOURCE_BRANCH/);
  assert.deepEqual(read.requests, [{ key: 'neverStartedEniInventory', service: 'ec2', action: 'describe-network-interfaces',
    deadlineMs: window.submitBy, parameters: { Filters: [{ Name: 'vpc-id', Values: [vpcId] },
      { Name: 'subnet-id', Values: [subnetId] }, { Name: 'tag-key', Values: ['ManagedByCloudShell'] }],
    IncludeManagedResources: true, MaxResults: 100 } }]);
  const notEmpty = fixture({ neverStartedEniInventory: { NetworkInterfaces: [{ NetworkInterfaceId: binding.eniId }] } });
  assert.throws(() => notEmpty.readNeverStartedInventory({ after }), /SOURCE_ENI_STILL_PRESENT/);
});

test('C3 requires a complete empty exact ENI result after retirement and loses the slot on uncertainty', () => {
  const read = fixture({ albExactEniRelease: { NetworkInterfaces: [{ NetworkInterfaceId: edge.interfaces[0].id }] } });
  read.moveTo(54);
  assert.throws(() => read.readAlbRelease({ edge, retired: { ...retired, bindings: { FirstOpenSharedAlb: {} } }, approvedSourceScopeSha256, approvalSha256 }), /ALB_BINDING/);
  assert.throws(() => read.readAlbRelease({ edge: { ...edge, interfaces: [edge.interfaces[0], edge.interfaces[0]] }, retired, approvedSourceScopeSha256, approvalSha256 }), /ALB_ENI_IDS/);
  assert.equal(read.requests.length, 0);
  assert.throws(() => read.readAlbRelease({ edge, retired, approvedSourceScopeSha256, approvalSha256 }), /ALB_ENI_STILL_PRESENT/);
  assert.throws(() => read.readAlbRelease({ edge, retired, approvedSourceScopeSha256, approvalSha256 }), /READ_CAP/);
});

test('source evidence at or beyond retirement submission and ALB evidence at hard close are rejected', () => {
  const read = fixture({ postDisarmIngress(moveTo) { moveTo(50); return { SecurityGroupRules: [allowedRule] }; } });
  assert.throws(() => read.readPostDisarmIngress({ disarmed, binding }), /WINDOW/);
  assert.throws(() => read.readCloudShellExit(exitInput), /WINDOW/);
  assert.equal(read.requests.length, 1);
  read.moveTo(120);
  assert.throws(() => read.readAlbRelease({ edge, retired, approvedSourceScopeSha256, approvalSha256 }), /WINDOW/);
  assert.equal(read.requests.length, 1);
});
