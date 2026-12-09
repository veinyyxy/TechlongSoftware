import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { projectFirstOpenRdsOnlyCloudTrailSourceIds, projectFirstOpenRdsOnlySourceBinding,
  projectFirstOpenRdsOnlySourceClosure } from '../ops/aws-sandbox/first-open-rds-only-source-binding.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const principalArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const principalUserId = 'AIDAV3GNMXTZEO7SHLC2X';
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const name = 'techlong-t42-rds-verify';
const sourceGroupId = 'sg-11112222333344445';
const environmentId = 'environment-exact-1234';
const sessionId = 'cloudshell-session-1234';
const eniId = 'eni-11112222333344445';
const privateIpv4 = '172.31.16.123';
const openedAt = Date.parse('2026-11-30T20:00:00.281Z');
const at = minutes => openedAt + minutes * 60_000;
const iso = stamp => new Date(stamp).toISOString();
const consoleEvidence = { userConfirmed: true, state: 'active', account, region, principalArn, name, vpcId, subnetId,
  sourceGroupId, environmentId, sessionId, observedAt: iso(at(3)) };
const diagnostics = { environmentId, sessionId, privateIpv4, psqlVersion: 'psql (PostgreSQL) 16.15',
  caSha256: '7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f',
  sqlSha256: '13c02a485b1503fc3f99db9a34aa631dcc13b21c89b7e87bdbdcdccdd2fd2398', observedAt: iso(at(4)) };
const browserEvidence = { environment: { operation: 'createEnvironment', environmentId, succeeded: true, observedAt: iso(at(1)) },
  session: { operation: 'createSession', requestEnvironmentId: environmentId, sessionId, succeeded: true, observedAt: iso(at(2)) } };
const eniRow = { NetworkInterfaceId: eniId, Status: 'in-use', OwnerId: account, VpcId: vpcId, SubnetId: subnetId,
  PrivateIpAddress: privateIpv4, RequesterManaged: false, Operator: { Managed: false },
  Groups: [{ GroupId: sourceGroupId }], TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }] };
const inputs = { sourceGroupId, expectedEniId: eniId, eniResult: { NetworkInterfaces: [eniRow] }, consoleEvidence, diagnostics,
  browserEvidence, openedAt, sourceReadyBy: at(12), observedAt: at(5) };

function signedCloudTrail(operation, overrides = {}) {
  const create = operation === 'createEnvironment';
  const event = { eventSource: 'cloudshell.amazonaws.com', eventName: operation,
    eventID: create ? 'a06204df-1939-4e29-9ed7-843807d46ab0' : 'a06204df-1939-4e29-9ed7-843807d46ab1',
    eventTime: iso(at(create ? 1 : 2)), awsRegion: region, recipientAccountId: account,
    userIdentity: { type: 'IAMUser', arn: principalArn, accountId: account, principalId: principalUserId },
    ...(create ? { resources: [{ ARN: `arn:aws:cloudshell:${region}:${account}:environment/${environmentId}` }] }
      : { requestParameters: { environmentId }, responseElements: { sessionId, sampleUnrelatedField: 'not-projected' } }),
    ...overrides };
  return { EventId: event.eventID, EventName: event.eventName, EventSource: event.eventSource, EventTime: event.eventTime,
    CloudTrailEvent: JSON.stringify(event) };
}

test('explicit browser ID chain matches the independently observed private CloudShell ENI with both managed flags false', () => {
  const bound = projectFirstOpenRdsOnlySourceBinding(inputs);
  assert.equal(bound.environmentId, environmentId);
  assert.equal(bound.sessionId, sessionId);
  assert.equal(bound.eniId, eniId);
  assert.equal(bound.privateIpv4, privateIpv4);
  assert.equal(bound.requesterManaged, false);
  assert.equal(bound.operatorManaged, false);
  assert.equal(bound.managedByCloudShellTag, true);
  assert.equal(bound.psqlVersion, '16.15');
  assert.equal(bound.idProof.kind, 'user-observed-cloudshell-requests');
  const { readbackSha256, ...fields } = bound;
  assert.equal(readbackSha256, createHash('sha256').update(JSON.stringify(fields)).digest('hex'));
});

test('does not accept browser name-only, SSM ID-only, failed/mismatched responses, or out-of-window proof', () => {
  for (const bad of [{ ...browserEvidence, environment: { ...browserEvidence.environment, succeeded: false } },
    { ...browserEvidence, session: { ...browserEvidence.session, requestEnvironmentId: 'another-environment' } },
    { ...browserEvidence, session: { operation: 'createSession', requestEnvironmentId: environmentId,
      ssmSessionId: sessionId, succeeded: true, observedAt: iso(at(2)) } },
    { ...browserEvidence, rawRequest: 'unexpected-raw-input' }]) {
    assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs, browserEvidence: bad }), /BROWSER_ID_CHAIN/);
  }
  assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs, browserEvidence: undefined }), /CHOOSE_ONE_ID_PROOF/);
  assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs, observedAt: at(12) }), /CONTEXT/);
  assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs, diagnostics: { ...diagnostics, sqlSha256: '0'.repeat(64) } }), /TOOLCHAIN/);
});

test('requires one exact CloudShell-tagged private ENI and matching source IP rather than tag-only', () => {
  for (const bad of [{ ...eniRow, OwnerId: '000000000000' }, { ...eniRow, TagSet: [] }, { ...eniRow, Status: 'available' },
    { ...eniRow, SubnetId: 'subnet-00000000' }, { ...eniRow, Groups: [...eniRow.Groups, { GroupId: 'sg-00000000' }] }]) {
    assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs, eniResult: { NetworkInterfaces: [bad] } }), /ENI_IDENTITY/);
  }
  for (const bad of [{ ...eniRow, PrivateIpAddress: '172.31.16.124' }, { ...eniRow, Association: { PublicIp: '203.0.113.1' } },
    { ...eniRow, PrivateIpAddresses: [{ PrivateIpAddress: privateIpv4, Association: { PublicIp: '203.0.113.1' } }] }]) {
    assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs, eniResult: { NetworkInterfaces: [bad] } }), /ENI_ADDRESS/);
  }
  assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs,
    eniResult: { NetworkInterfaces: [eniRow], NextToken: 'page' } }), /ENI_INVENTORY/);
});

test('accepts CloudTrail fallback only for two explicit unique identities under the same actor', () => {
  const create = signedCloudTrail('createEnvironment');
  const connect = signedCloudTrail('createSession');
  const usingTrail = Events => projectFirstOpenRdsOnlySourceBinding({ ...inputs, browserEvidence: undefined, cloudTrailResult: { Events } });
  const bound = usingTrail([connect, create]);
  assert.equal(bound.idProof.kind, 'cloudtrail-explicit-cloudshell-ids');
  assert.equal(bound.idProof.creationEventId, create.EventId);
  assert(!JSON.stringify(bound).includes('not-projected'));
  for (const fail of [[create], [create, signedCloudTrail('createSession', { responseElements: null })],
    [create, signedCloudTrail('createSession', { requestParameters: { environmentId: 'another-env' } })],
    [create, signedCloudTrail('createSession', { errorCode: 'AccessDenied' })],
    [create, signedCloudTrail('createSession', { userIdentity: { type: 'IAMUser', arn: principalArn, accountId: account, principalId: 'another' } })],
    [create, connect, signedCloudTrail('createSession', { eventID: 'a06204df-1939-4e29-9ed7-843807d46ab2' })]]) {
    assert.throws(() => usingTrail(fail), /TRAIL_ID_CHAIN/);
  }
  assert.throws(() => projectFirstOpenRdsOnlySourceBinding({ ...inputs, browserEvidence: undefined,
    cloudTrailResult: { Events: [create, connect], NextToken: 'page' } }), /TRAIL_PAGE/);
});

test('fallback can derive missing IDs only with a known browser environment or complete signed creation scope', () => {
  const create = signedCloudTrail('createEnvironment');
  const connect = signedCloudTrail('createSession');
  const fallback = { sourceGroupId, openedAt, sourceReadyBy: at(12), observedAt: at(5), result: { Events: [create, connect] } };
  assert.throws(() => projectFirstOpenRdsOnlyCloudTrailSourceIds(fallback), /TRAIL_ID_CHAIN/);
  const anchored = projectFirstOpenRdsOnlyCloudTrailSourceIds({ ...fallback, knownEnvironmentId: environmentId });
  assert.equal(anchored.environmentId, environmentId);
  assert.equal(anchored.sessionId, sessionId);
  assert.throws(() => projectFirstOpenRdsOnlyCloudTrailSourceIds({ ...fallback, knownEnvironmentId: 'another-env' }), /TRAIL_ID_CHAIN/);
  const required = { name, vpcId, subnetId, securityGroupIds: [sourceGroupId] };
  const signedScope = requestParameters => ({ Events: [signedCloudTrail('createEnvironment', { requestParameters }), connect] });
  const independentlyDerived = projectFirstOpenRdsOnlyCloudTrailSourceIds({ ...fallback, result: signedScope(required) });
  assert.equal(independentlyDerived.environmentId, environmentId);
  assert.equal(independentlyDerived.sessionId, sessionId);
  for (const bad of [{ ...required, name: 'other-source' }, { ...required, vpcId: 'vpc-00000000' },
    { ...required, subnetId: 'subnet-00000000' }, { ...required, securityGroupIds: [sourceGroupId, 'sg-00000000'] },
    { ...required, securityGroupIds: sourceGroupId }, { ...required, environmentId: 'another-env' }]) {
    assert.throws(() => projectFirstOpenRdsOnlyCloudTrailSourceIds({ ...fallback, result: signedScope(bad) }), /TRAIL_ID_CHAIN/);
  }
  assert.throws(() => projectFirstOpenRdsOnlyCloudTrailSourceIds({ ...fallback, knownEnvironmentId: environmentId,
    result: signedScope({ vpcId: 'vpc-00000000' }) }), /TRAIL_ID_CHAIN/);
});

test('console closure requires the same binding and still calls for independent network release', () => {
  const binding = projectFirstOpenRdsOnlySourceBinding(inputs);
  const closed = { ...consoleEvidence, state: 'closed', sessionClosed: true, environmentAbsent: true, observedAt: iso(at(8)) };
  const withdraw = { binding, consoleEvidence: closed, deadline: at(15), observedAt: at(9) };
  const receipt = projectFirstOpenRdsOnlySourceClosure(withdraw);
  assert.equal(receipt.sessionId, binding.sessionId);
  assert.equal(receipt.eniId, eniId);
  assert.equal(receipt.sourceBindingSha256, binding.readbackSha256);
  assert(receipt.providerNetworkReleaseRequired);
  assert.throws(() => projectFirstOpenRdsOnlySourceClosure({ ...withdraw, binding: { ...binding, sourceGroupId: 'sg-00000000' } }), /CLOSURE_CONTEXT/);
  assert.throws(() => projectFirstOpenRdsOnlySourceClosure({ ...withdraw, consoleEvidence: { ...closed, environmentAbsent: false } }), /CLOSURE_IDS/);
  assert.throws(() => projectFirstOpenRdsOnlySourceClosure({ ...withdraw, consoleEvidence: { ...closed, sessionId: 'another-session' } }), /CLOSURE_IDS/);
});
