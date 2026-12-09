import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  projectFirstOpenRdsOnlySourceGroup as group,
  projectFirstOpenRdsOnlySourceRules as rules,
  projectFirstOpenRdsOnlySourceIngress as ingress,
  projectFirstOpenRdsOnlySourceEni as eni,
  projectFirstOpenRdsOnlySourceWrite as write,
} from '../ops/aws-sandbox/first-open-rds-only-source.mjs';

const account = '402010193138';
const vpc = 'vpc-011dab69fff93972b';
const subnet = 'subnet-023b1a81311709ed3';
const sourceId = 'sg-11112222333344445';
const targetId = 'sg-11112222333344446';
const defaultId = 'sgr-11112222333344445';
const egressId = 'sgr-11112222333344446';
const ingressId = 'sgr-11112222333344447';
const eniId = 'eni-11112222333344445';
const sourceName = 'techlong-t42-rds-verify';
const exactGroup = { GroupId: sourceId, OwnerId: account, VpcId: vpc, GroupName: sourceName,
  Description: 'T4.2 one-time private RDS verification source', IpPermissions: [] };
const defaultEgress = { GroupId: sourceId, GroupOwnerId: account, SecurityGroupRuleId: defaultId,
  IsEgress: true, IpProtocol: '-1', CidrIpv4: '0.0.0.0/0' };
const egressRow = { GroupId: sourceId, GroupOwnerId: account, SecurityGroupRuleId: egressId,
  IsEgress: true, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
  ReferencedGroupInfo: { GroupId: targetId, UserId: account, VpcId: vpc } };
const ingressRow = { ...egressRow, GroupId: targetId, IsEgress: false, SecurityGroupRuleId: ingressId,
  ReferencedGroupInfo: { GroupId: sourceId, UserId: account, VpcId: vpc } };
const eniRow = { NetworkInterfaceId: eniId, Status: 'in-use', OwnerId: account, VpcId: vpc, SubnetId: subnet,
  RequesterManaged: true, TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }], Groups: [{ GroupId: sourceId, GroupName: sourceName }],
  PrivateIpAddress: '172.31.16.4', PrivateIpAddresses: [{ PrivateIpAddress: '172.31.16.4', Primary: true }] };

function verifyDigest(value) {
  const { readbackSha256, ...evidence } = value;
  assert.match(evidence.providerReadbackSha256, /^[a-f0-9]{64}$/);
  assert.equal(readbackSha256, createHash('sha256').update(JSON.stringify(evidence)).digest('hex'));
  assert(Object.isFrozen(value));
}

test('source group identity is separate from rule proof and there are only phase-specific complete absence paths', () => {
  const observed = group({ result: { SecurityGroups: [exactGroup] }, groupId: sourceId, phase: 'present' });
  assert.equal(observed.groupId, sourceId);
  assert.equal(observed.ingressCount, 0);
  verifyDigest(observed);
  for (const bad of [{ ...exactGroup, OwnerId: '000000000000' }, { ...exactGroup, GroupName: 'other-group' },
    { ...exactGroup, Description: 'other-description' }, { ...exactGroup, VpcId: 'vpc-00000000' },
    { ...exactGroup, IpPermissions: [{ IpProtocol: '-1' }] }]) {
    assert.throws(() => group({ result: { SecurityGroups: [bad] }, groupId: sourceId, phase: 'present' }), /GROUP_IDENTITY/);
  }
  assert.equal(group({ result: { SecurityGroups: [] }, phase: 'name-free' }).absent, true);
  assert.equal(group({ result: { SecurityGroups: [] }, groupId: sourceId, phase: 'absent' }).absent, true);
  assert.throws(() => group({ result: { SecurityGroups: [] }, phase: 'absent' }), /GROUP_PHASE/);
  assert.throws(() => group({ result: { SecurityGroups: [], NextToken: 'pending-page' }, phase: 'name-free' }), /INCOMPLETE_PAGE/);
  assert.throws(() => group({ result: { SecurityGroups: [exactGroup] }, groupId: sourceId, phase: 'absent' }), /GROUP_NOT_ABSENT/);
});

test('source group rule phases require lone IPv4 default, zero isolation, then one exact target egress', () => {
  assert.equal(rules({ result: { SecurityGroupRules: [defaultEgress] }, groupId: sourceId, phase: 'created' }).defaultIpv4RuleId, defaultId);
  assert.equal(rules({ result: { SecurityGroupRules: [] }, groupId: sourceId, phase: 'isolated' }).egressCount, 0);
  const bound = rules({ result: { SecurityGroupRules: [egressRow] }, groupId: sourceId,
    phase: 'bound', targetGroupId: targetId, egressRuleId: egressId });
  assert.equal(bound.egressRuleId, egressId);
  verifyDigest(bound);
  assert.throws(() => rules({ result: { SecurityGroupRules: [defaultEgress,
    { ...defaultEgress, SecurityGroupRuleId: egressId, CidrIpv6: '::/0' }] }, groupId: sourceId, phase: 'created' }), /DEFAULT_EGRESS/);
  assert.throws(() => rules({ result: { SecurityGroupRules: [defaultEgress] }, groupId: sourceId, phase: 'isolated' }), /SOURCE_NOT_ISOLATED/);
  for (const bad of [{ ...egressRow, FromPort: 5433 }, { ...egressRow, SecurityGroupRuleId: defaultId },
    { ...egressRow, CidrIpv4: '0.0.0.0/0' }, { ...egressRow, IsEgress: false },
    { ...egressRow, ReferencedGroupInfo: { GroupId: sourceId, UserId: account } }]) {
    assert.throws(() => rules({ result: { SecurityGroupRules: [bad] }, groupId: sourceId, phase: 'bound', targetGroupId: targetId,
      egressRuleId: egressId }), /SCOPED_EGRESS/);
  }
});

test('target read needs exact matched ingress or full no-inbound proof with scope-valid egress rows', () => {
  const ordinaryEgress = { ...defaultEgress, GroupId: targetId };
  assert.equal(ingress({ result: { SecurityGroupRules: [ordinaryEgress] }, targetGroupId: targetId, ruleId: null }).absent, true);
  const bound = ingress({ result: { SecurityGroupRules: [ordinaryEgress, ingressRow] }, targetGroupId: targetId,
    sourceGroupId: sourceId, ruleId: ingressId });
  assert.equal(bound.ruleId, ingressId);
  assert.equal(bound.inboundCount, 1);
  verifyDigest(bound);
  assert.throws(() => ingress({ result: { SecurityGroupRules: [ingressRow] }, targetGroupId: targetId, ruleId: null }), /INGRESS_NOT_EMPTY/);
  assert.throws(() => ingress({ result: { SecurityGroupRules: [] }, targetGroupId: targetId }), /SCOPED_INGRESS/);
  assert.throws(() => ingress({ result: { SecurityGroupRules: [ordinaryEgress, egressRow] }, targetGroupId: targetId, ruleId: null }), /RULES_SCOPE/);
  assert.throws(() => ingress({ result: { SecurityGroupRules: [ingressRow, { ...ingressRow, SecurityGroupRuleId: defaultId }] }, targetGroupId: targetId,
    sourceGroupId: sourceId, ruleId: ingressId }), /SCOPED_INGRESS/);
});

test('source ENI needs exact owner/VPC/subnet/sole group with CloudShell service management and only private addresses', () => {
  const observed = eni({ result: { NetworkInterfaces: [eniRow] }, sourceGroupId: sourceId, phase: 'present' });
  assert.equal(observed.eniId, eniId);
  assert.equal(observed.privateIpv4, '172.31.16.4');
  assert.equal(observed.publicIpv4, null);
  verifyDigest(observed);
  for (const bad of [{ ...eniRow, OwnerId: '000000000000' }, { ...eniRow, SubnetId: 'subnet-00000000' },
    { ...eniRow, Groups: [...eniRow.Groups, { GroupId: targetId }] }, { ...eniRow, TagSet: [] },
    { ...eniRow, RequesterManaged: false }]) {
    assert.throws(() => eni({ result: { NetworkInterfaces: [bad] }, sourceGroupId: sourceId, phase: 'present' }), /ENI_BINDING/);
  }
  for (const bad of [{ ...eniRow, PrivateIpAddress: '172.31.32.4' }, { ...eniRow, Association: { PublicIp: '203.0.113.2' } },
    { ...eniRow, PrivateIpAddresses: [{ PrivateIpAddress: '172.31.16.4', Association: { PublicIp: '203.0.113.2' } }] },
    { ...eniRow, Ipv6Addresses: [{ Ipv6Address: '2001:db8::2' }] }]) {
    assert.throws(() => eni({ result: { NetworkInterfaces: [bad] }, sourceGroupId: sourceId, phase: 'present' }), /ENI_PRIVATE_ADDRESS/);
  }
  assert.throws(() => eni({ result: { NetworkInterfaces: [eniRow] }, sourceGroupId: sourceId, eniId: 'eni-00000000', phase: 'present' }), /ENI_BINDING/);
});

test('managed ENI terminal and inventory evidence each require a complete empty scoped read', () => {
  const result = { NetworkInterfaces: [] };
  assert.equal(eni({ result, phase: 'inventory-empty' }).absent, true);
  assert.equal(eni({ result, eniId, sourceGroupId: sourceId, phase: 'absent' }).eniId, eniId);
  assert.throws(() => eni({ result, sourceGroupId: sourceId, phase: 'absent' }), /ENI_SELECTOR/);
  assert.throws(() => eni({ result: { ...result, IsTruncated: true }, eniId, phase: 'absent' }), /INCOMPLETE_PAGE/);
  assert.throws(() => eni({ result: { NetworkInterfaces: [eniRow] }, eniId, phase: 'absent' }), /ENI_NOT_ABSENT/);
});

test('source write acknowledgements only bind exact returned IDs and cannot stand in for an observation', () => {
  const created = write({ action: 'create-security-group', result: { GroupId: sourceId } });
  assert.equal(created.groupId, sourceId);
  assert.equal(created.state, 'acknowledged');
  assert.equal(created.absent, undefined);
  assert.equal(write({ action: 'delete-security-group', groupId: sourceId, result: {} }).state, 'acknowledged');
  const egressAck = { action: 'authorize-security-group-egress', groupId: sourceId, sourceGroupId: sourceId, targetGroupId: targetId };
  assert.equal(write({ ...egressAck, result: { Return: true, SecurityGroupRules: [egressRow] } }).ruleId, egressId);
  assert.throws(() => write({ ...egressAck, result: { Return: true, SecurityGroupRules: [ingressRow] } }), /AUTHORIZE_ACK/);
  assert.throws(() => write({ ...egressAck, result: { Return: true, SecurityGroupRules: [{ ...egressRow,
    ReferencedGroupInfo: { GroupId: sourceId } }] } }), /AUTHORIZE_ACK/);
  const revoke = { action: 'revoke-security-group-ingress', groupId: targetId, ruleId: ingressId };
  assert.equal(write({ ...revoke, result: { Return: true, RevokedSecurityGroupRules: [ingressRow] } }).ruleId, ingressId);
  assert.throws(() => write({ ...revoke, result: { Return: true, UnknownIpPermissions: [{ IpProtocol: 'tcp' }] } }), /REVOKE_ACK/);
  assert.throws(() => write({ ...revoke, result: { Return: true, RevokedSecurityGroupRules: [egressRow] } }), /REVOKE_ACK/);
  assert.throws(() => write({ action: 'delete-security-group', groupId: sourceId,
    result: { Return: true, GroupId: targetId } }), /GROUP_DELETE_ACK/);
});
