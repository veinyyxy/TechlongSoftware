import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';

const account = '402010193138';
const region = 'ca-central-1';
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const groupName = 'techlong-t42-rds-verify';
const groupDescription = 'T4.2 one-time private RDS verification source';
const sg = value => typeof value === 'string' && /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const sgr = value => typeof value === 'string' && /^sgr-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const eni = value => typeof value === 'string' && /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const groupArn = id => `arn:aws:ec2:${region}:${account}:security-group/${id}`;
const object = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const emptyOptional = value => value === undefined || (Array.isArray(value) && value.length === 0);

function need(condition, code) {
  if (!condition) throw Error('T42_RDS_ONLY_SOURCE_' + code);
}

function page(result, key) {
  need(object(result) && Array.isArray(result[key]) && result.IsTruncated !== true &&
    [result.NextToken, result.nextToken, result.Marker, result.NextMarker, result.ContinuationToken,
      result.NextContinuationToken].every(value => value == null), 'INCOMPLETE_PAGE');
  return result[key];
}

function receipt(projection, result) {
  const evidence = { ...projection, providerReadbackSha256: hash(result) };
  return Object.freeze({ ...evidence, readbackSha256: hash(evidence) });
}

function noCidr(rule) {
  return rule.CidrIpv4 == null && rule.CidrIpv6 == null && rule.PrefixListId == null;
}

function peerRule(rule, groupId, peerGroupId, isEgress) {
  const peer = rule.ReferencedGroupInfo;
  return rule.GroupId === groupId && rule.IsEgress === isEgress && rule.IpProtocol === 'tcp' &&
    rule.FromPort === 5432 && rule.ToPort === 5432 && noCidr(rule) &&
    peer?.GroupId === peerGroupId && peer.UserId === account && (peer.VpcId == null || peer.VpcId === vpcId) &&
    !peer.VpcPeeringConnectionId;
}

function rulesFor(result, groupId) {
  need(sg(groupId), 'GROUP_ID');
  const rows = page(result, 'SecurityGroupRules');
  need(rows.every(row => row?.GroupId === groupId && row.GroupOwnerId === account &&
    sgr(row.SecurityGroupRuleId) && typeof row.IsEgress === 'boolean') &&
    new Set(rows.map(row => row.SecurityGroupRuleId)).size === rows.length, 'RULES_SCOPE');
  return rows;
}

/** The caller owns the approved VPC/name or exact group-ID read selector. */
export function projectFirstOpenRdsOnlySourceGroup({ result, groupId, phase } = {}) {
  need(phase === 'name-free' ? groupId == null : ['present', 'absent'].includes(phase) && sg(groupId), 'GROUP_PHASE');
  const rows = page(result, 'SecurityGroups');
  if (phase !== 'present') {
    need(rows.length === 0, 'GROUP_NOT_ABSENT');
    return receipt({ phase, vpcId, groupName, ...(groupId && { groupId }), absent: true }, result);
  }
  const [row] = rows;
  need(rows.length === 1 && row?.GroupId === groupId && row.OwnerId === account && row.VpcId === vpcId &&
    row.GroupName === groupName && row.Description === groupDescription &&
    (row.SecurityGroupArn == null || row.SecurityGroupArn === groupArn(groupId)) &&
    Array.isArray(row.IpPermissions) && row.IpPermissions.length === 0, 'GROUP_IDENTITY');
  return receipt({ phase, groupId, groupName, vpcId, account, ingressCount: 0 }, result);
}

/** All source rules must be visible, owned and identical to the current authorized phase. */
export function projectFirstOpenRdsOnlySourceRules({ result, groupId, phase, targetGroupId, egressRuleId } = {}) {
  need(['created', 'isolated', 'bound'].includes(phase), 'RULES_PHASE');
  const rows = rulesFor(result, groupId);
  const [rule] = rows;
  const base = { phase, groupId, ingressCount: 0, egressCount: rows.length };
  if (phase === 'isolated') {
    need(rows.length === 0, 'SOURCE_NOT_ISOLATED');
    return receipt(base, result);
  }
  if (phase === 'created') {
    need(rows.length === 1 && rule.IsEgress && rule.IpProtocol === '-1' && rule.CidrIpv4 === '0.0.0.0/0' &&
      rule.CidrIpv6 == null && rule.PrefixListId == null && rule.ReferencedGroupInfo == null &&
      ((rule.FromPort == null && rule.ToPort == null) || (rule.FromPort === -1 && rule.ToPort === -1)), 'DEFAULT_EGRESS');
    return receipt({ ...base, defaultIpv4RuleId: rule.SecurityGroupRuleId }, result);
  }
  need(sg(targetGroupId) && targetGroupId !== groupId && sgr(egressRuleId) && rows.length === 1 &&
    rule.SecurityGroupRuleId === egressRuleId && peerRule(rule, groupId, targetGroupId, true), 'SCOPED_EGRESS');
  return receipt({ ...base, targetGroupId, egressRuleId }, result);
}

export function projectFirstOpenRdsOnlySourceIngress({ result, targetGroupId, sourceGroupId, ruleId } = {}) {
  const inbound = rulesFor(result, targetGroupId).filter(rule => !rule.IsEgress);
  const projection = { targetGroupId, inboundCount: inbound.length, ...(sourceGroupId && { sourceGroupId }) };
  need(sourceGroupId == null || (sg(sourceGroupId) && sourceGroupId !== targetGroupId), 'INGRESS_GROUP');
  if (ruleId === null) {
    need(inbound.length === 0, 'INGRESS_NOT_EMPTY');
    return receipt({ ...projection, absent: true }, result);
  }
  need(sg(sourceGroupId) && sgr(ruleId) && inbound.length === 1 && inbound[0].SecurityGroupRuleId === ruleId &&
    peerRule(inbound[0], targetGroupId, sourceGroupId, false), 'SCOPED_INGRESS');
  return receipt({ ...projection, ruleId, absent: false }, result);
}

function sourceIpv4(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b, c, d] = ip.split('.').map(Number);
  return a === 172 && b === 31 && c >= 16 && c <= 31 && (c !== 16 || d >= 4) && (c !== 31 || d < 255);
}

/** Positive observation before paid RDS or while proving zero access. Terminal reads must be fully empty. */
export function projectFirstOpenRdsOnlySourceEni({ result, sourceGroupId, eniId, phase } = {}) {
  need(['present', 'absent', 'inventory-empty'].includes(phase), 'ENI_PHASE');
  need(sourceGroupId == null || sg(sourceGroupId), 'ENI_SELECTOR');
  const rows = page(result, 'NetworkInterfaces');
  const projection = { phase, vpcId, subnetId, ...(sourceGroupId && { sourceGroupId }) };
  if (phase !== 'present') {
    need(phase === 'absent' ? eni(eniId) : eniId == null, 'ENI_SELECTOR');
    need(rows.length === 0, 'ENI_NOT_ABSENT');
    return receipt({ ...projection, ...(eniId && { eniId }), absent: true }, result);
  }
  const [row] = rows;
  need(sg(sourceGroupId) && (eniId == null || eni(eniId)) && rows.length === 1 && eni(row?.NetworkInterfaceId) &&
    (eniId == null || row.NetworkInterfaceId === eniId) && row.OwnerId === account && row.VpcId === vpcId &&
    row.SubnetId === subnetId && ['available', 'in-use'].includes(row.Status) &&
    (row.RequesterManaged === true || row.Operator?.Managed === true) &&
    Array.isArray(row.TagSet) && row.TagSet.filter(tag => tag?.Key === 'ManagedByCloudShell').length === 1 &&
    Array.isArray(row.Groups) && row.Groups.length === 1 && row.Groups[0]?.GroupId === sourceGroupId &&
    (row.Groups[0].GroupName == null || row.Groups[0].GroupName === groupName), 'ENI_BINDING');
  need(sourceIpv4(row.PrivateIpAddress) && row.Association == null && !row.PublicDnsName && !row.Ipv6Address &&
    emptyOptional(row.Ipv6Addresses) && emptyOptional(row.Ipv6Prefixes) && emptyOptional(row.Ipv4Prefixes) &&
    (row.PrivateIpAddresses === undefined || (Array.isArray(row.PrivateIpAddresses) &&
      row.PrivateIpAddresses.every(address => sourceIpv4(address?.PrivateIpAddress) && address.Association == null))), 'ENI_PRIVATE_ADDRESS');
  return receipt({ ...projection, eniId: row.NetworkInterfaceId, status: row.Status, privateIpv4: row.PrivateIpAddress,
    publicIpv4: null, managedByCloudShell: true, absent: false }, result);
}

/** Acknowledgements bind identifiers only. The caller must still make the approved independent read. */
export function projectFirstOpenRdsOnlySourceWrite({ action, result, groupId, sourceGroupId, targetGroupId, ruleId } = {}) {
  need(object(result), 'WRITE_ACK');
  const ack = fields => receipt({ action, state: 'acknowledged', ...fields }, result);
  if (action === 'create-security-group') {
    need(sg(result.GroupId) && (groupId == null || result.GroupId === groupId) &&
      (result.SecurityGroupArn == null || result.SecurityGroupArn === groupArn(result.GroupId)), 'GROUP_CREATE_ACK');
    return ack({ groupId: result.GroupId });
  }
  need(sg(groupId), 'GROUP_ID');
  if (action === 'delete-security-group') {
    need((result.Return === true && (result.GroupId == null || result.GroupId === groupId)) || Object.keys(result).length === 0, 'GROUP_DELETE_ACK');
    return ack({ groupId });
  }
  if (action === 'revoke-security-group-egress' || action === 'revoke-security-group-ingress') {
    const revoked = result.RevokedSecurityGroupRules;
    const egress = action === 'revoke-security-group-egress';
    need(sgr(ruleId) && result.Return === true && emptyOptional(result.UnknownIpPermissions) &&
      (emptyOptional(revoked) || (Array.isArray(revoked) && revoked.length === 1 && revoked[0]?.SecurityGroupRuleId === ruleId &&
        (revoked[0].GroupId == null || revoked[0].GroupId === groupId) &&
        (revoked[0].IsEgress == null || revoked[0].IsEgress === egress))), 'REVOKE_ACK');
    return ack({ groupId, ruleId });
  }
  need(action === 'authorize-security-group-egress' || action === 'authorize-security-group-ingress', 'WRITE_ACTION');
  const egress = action === 'authorize-security-group-egress';
  const peerGroupId = egress ? targetGroupId : sourceGroupId;
  const rules = result.SecurityGroupRules;
  const rule = Array.isArray(rules) && rules.length === 1 ? rules[0] : undefined;
  need(sg(sourceGroupId) && sg(targetGroupId) && sourceGroupId !== targetGroupId &&
    groupId === (egress ? sourceGroupId : targetGroupId) && result.Return === true && sgr(rule?.SecurityGroupRuleId) &&
    rule.GroupId === groupId && rule.IsEgress === egress && (rule.GroupOwnerId == null || rule.GroupOwnerId === account) &&
    (rule.IpProtocol == null || rule.IpProtocol === 'tcp') && (rule.FromPort == null || rule.FromPort === 5432) &&
    (rule.ToPort == null || rule.ToPort === 5432) && noCidr(rule) &&
    (rule.ReferencedGroupInfo == null || (rule.ReferencedGroupInfo.GroupId === peerGroupId &&
      (rule.ReferencedGroupInfo.UserId == null || rule.ReferencedGroupInfo.UserId === account) &&
      (rule.ReferencedGroupInfo.VpcId == null || rule.ReferencedGroupInfo.VpcId === vpcId) && !rule.ReferencedGroupInfo.VpcPeeringConnectionId)), 'AUTHORIZE_ACK');
  return ack({ groupId, ruleId: rule.SecurityGroupRuleId });
}
