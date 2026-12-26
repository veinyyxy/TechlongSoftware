import { requireState } from './permanent-cli.mjs'
import { hash } from '../temporary-idle/environment-cfn.mjs'

const ownerTag = 'techlong:foundation-owner'
const approvalTag = 'techlong:foundation-prepare-approval'
const byVpc = vpcId => [{ Name: 'vpc-id', Values: [vpcId] }]

const identity = {
  vpc: ['describe-vpcs', 'VpcIds', 'Vpcs', 'VpcId', 'InvalidVpcID.NotFound'],
  internetGateway: ['describe-internet-gateways', 'InternetGatewayIds', 'InternetGateways', 'InternetGatewayId', 'InvalidInternetGatewayID.NotFound'],
}

const childTypes = [
  ['subnet', 'describe-subnets', 'Subnets', 'SubnetId'],
  ['route-table', 'describe-route-tables', 'RouteTables', 'RouteTableId'],
  ['security-group', 'describe-security-groups', 'SecurityGroups', 'GroupId'],
  ['network-acl', 'describe-network-acls', 'NetworkAcls', 'NetworkAclId'],
  ['network-interface', 'describe-network-interfaces', 'NetworkInterfaces', 'NetworkInterfaceId'],
  ['vpc-endpoint', 'describe-vpc-endpoints', 'VpcEndpoints', 'VpcEndpointId'],
]

export function managedInterfaceIdentity(row) {
  return { ownerId: row.OwnerId, vpcId: row.VpcId, subnetId: row.SubnetId,
    groupIds: (row.Groups ?? []).map(group => group.GroupId).sort(), description: row.Description ?? '',
    interfaceType: row.InterfaceType ?? '', requesterManaged: row.RequesterManaged === true, requesterId: row.RequesterId ?? '' }
}

export function matchesManagedInterfaceIdentity(row, expected) {
  const current = managedInterfaceIdentity(row)
  if (hash(current) === hash(expected)) return true
  // A service can detach its ENI before EC2 removes the interface itself.
  // Accept that transition only while no new attachment or group is present.
  return row.Status === 'available' && !row.Attachment && !row.Association &&
    current.ownerId === expected.ownerId && current.vpcId === expected.vpcId && current.subnetId === expected.subnetId &&
    current.interfaceType === expected.interfaceType && current.groupIds.every(id => expected.groupIds.includes(id)) &&
    (!current.description || current.description === expected.description) && (!current.requesterId || current.requesterId === expected.requesterId)
}

function tagged(row, key, value) {
  const tags = row.Tags?.filter(tag => tag.Key === key)
  return tags?.length === 1 && tags[0].Value === value
}

function unmodifiedDefaultGroup(row, account) {
  if (row.GroupName !== 'default' || row.OwnerId !== account || row.IpPermissions?.length !== 1 ||
      row.IpPermissionsEgress?.length !== 1) return false
  const [inbound] = row.IpPermissions
  const [outbound] = row.IpPermissionsEgress
  return [inbound, outbound].every(rule => rule.IpProtocol === '-1' && !rule.Ipv6Ranges?.length && !rule.PrefixListIds?.length) &&
    inbound.UserIdGroupPairs?.length === 1 && inbound.UserIdGroupPairs[0].GroupId === row.GroupId &&
    inbound.UserIdGroupPairs[0].UserId === account && !inbound.IpRanges?.length && !outbound.UserIdGroupPairs?.length &&
    outbound.IpRanges?.length === 1 && outbound.IpRanges[0].CidrIp === '0.0.0.0/0'
}

function unmodifiedDefaultAcl(row, account) {
  return row.IsDefault === true && row.OwnerId === account && row.Entries?.length === 4 &&
    [true, false].every(Egress => [[100, 'allow'], [32767, 'deny']].every(([RuleNumber, RuleAction]) =>
      row.Entries.some(entry => entry.Egress === Egress && entry.RuleNumber === RuleNumber && entry.RuleAction === RuleAction &&
        entry.Protocol === '-1' && entry.CidrBlock === '0.0.0.0/0')))
}

export function createPreparedNetworkDeletion({ resources, target, owner, request, pages }) {
  const { vpc, internetGateway: gateway } = resources
  if (!vpc || !gateway) return null
  const { scope, network } = target
  const vpcId = vpc.id
  const gatewayId = gateway.id
  const eligible = ['vpc', 'internetGateway'].filter(key => resources[key].ownership === 'exclusive' &&
    /^[a-f0-9]{64}$/.test(resources[key].creationApproval ?? ''))

  async function probe(key) {
    const [action, input, field, idKey, missing] = identity[key]
    const { id, creationApproval } = resources[key]
    const response = await request('ec2', action, { [input]: [id] }, scope.region).catch(error => {
      if (error.providerCode === missing) return { [field]: [] }
      throw error
    })
    const rows = response[field]
    requireState(!response.NextToken && Array.isArray(rows) && rows.length <= 1, 'FOUNDATION_PREPARED_NETWORK_READ_UNCONFIRMED')
    if (!rows.length) return { state: 'absent' }
    const [row] = rows
    requireState(row[idKey] === id && row.OwnerId === scope.account &&
      (!eligible.includes(key) || tagged(row, ownerTag, owner) && tagged(row, approvalTag, creationApproval)),
    'FOUNDATION_PREPARED_NETWORK_OWNERSHIP_CHANGED')
    if (key === 'vpc') {
      requireState(row.State === 'available' && row.CidrBlock === vpc.cidr &&
        (!eligible.includes(key) || row.IsDefault === false), 'FOUNDATION_PREPARED_VPC_IDENTITY_CHANGED')
      return { state: 'present' }
    }
    requireState(Array.isArray(row.Attachments) && row.Attachments.length <= 1 &&
      row.Attachments.every(attachment => attachment.VpcId === vpcId && attachment.State === 'available'),
    'FOUNDATION_PREPARED_GATEWAY_ATTACHMENT_CHANGED')
    return { state: 'present', attached: row.Attachments.length === 1 }
  }

  async function subnetConsumers(ids) {
    const subnetArns = new Map(ids.slice().sort().map(id => [`arn:aws:ec2:${scope.region}:${scope.account}:subnet/${id}`, id]))
    const groups = await pages('rds', 'describe-db-subnet-groups', {}, 'DBSubnetGroups',
      response => response.Marker ? { Marker: response.Marker } : null)
    const shares = ids.length ? await pages('ram', 'list-resources', { resourceOwner: 'SELF', resourceArns: [...subnetArns.keys()] }, 'resources',
      response => response.nextToken ? { nextToken: response.nextToken } : null) : []
    requireState(groups.every(row => typeof row.VpcId === 'string' && typeof row.DBSubnetGroupName === 'string') &&
      shares.every(row => subnetArns.has(row.arn) && typeof row.resourceShareArn === 'string' && typeof row.status === 'string'),
    'FOUNDATION_PREPARED_NETWORK_CONSUMERS_UNCONFIRMED')
    return [
      ...groups.filter(row => row.VpcId === vpcId).map(row => {
        requireState(Array.isArray(row.Subnets) && row.Subnets.every(subnet => typeof subnet.SubnetIdentifier === 'string'),
          'FOUNDATION_PREPARED_NETWORK_CONSUMERS_UNCONFIRMED')
        return { kind: 'rds-subnet-group', physicalId: row.DBSubnetGroupName,
          subnetIds: row.Subnets.map(subnet => subnet.SubnetIdentifier) }
      }),
      ...shares.filter(row => !['DISASSOCIATED', 'FAILED'].includes(row.status)).map(row => ({ kind: 'ram-subnet-share',
        physicalId: row.resourceShareArn, subnetIds: [subnetArns.get(row.arn)] })),
    ]
  }

  async function dependencies() {
    const list = (action, input, field) => pages('ec2', action, input, field,
      response => response.NextToken ? { NextToken: response.NextToken } : null)
    const Filters = byVpc(vpcId)
    function refs(rows, kind, idKey) {
      requireState(rows.every(row => typeof row[idKey] === 'string'), 'FOUNDATION_PREPARED_NETWORK_CONSUMERS_UNCONFIRMED')
      return rows.map(row => ({ kind, physicalId: row[idKey] }))
    }
    const direct = childTypes.map(async ([kind, action, field, idKey]) => {
      const rows = await list(action, { Filters }, field)
      requireState(rows.every(row => row.VpcId === vpcId), 'FOUNDATION_PREPARED_NETWORK_CONSUMERS_UNCONFIRMED')
      const users = rows.filter(row => {
        if (['route-table', 'security-group', 'network-acl'].includes(kind) && row.Tags?.length) return true
        if (kind === 'route-table') return !(row.Associations?.length === 1 && row.Associations[0].Main === true &&
          !row.Associations[0].SubnetId && !row.Associations[0].GatewayId && row.OwnerId === scope.account &&
          row.Routes?.length === 1 && row.Routes[0].GatewayId === 'local' && row.Routes[0].DestinationCidrBlock === vpc.cidr &&
          !row.PropagatingVgws?.length)
        if (kind === 'security-group') return !unmodifiedDefaultGroup(row, scope.account)
        if (kind === 'network-acl') return !unmodifiedDefaultAcl(row, scope.account)
        if (kind === 'vpc-endpoint') return row.State !== 'deleted'
        return true
      })
      return kind === 'network-interface' ? users.map(row => ({ ...refs([row], kind, idKey)[0],
        subnetIds: [row.SubnetId], groupIds: (row.Groups ?? []).map(group => group.GroupId) })) : refs(users, kind, idKey)
    })
    const attached = async (kind, action, field, idKey, ignore) => {
      const rows = await list(action, { Filters: [{ Name: 'attachment.vpc-id', Values: [vpcId] }] }, field)
      requireState(rows.every(row => row.Attachments?.some(attachment => attachment.VpcId === vpcId)),
        'FOUNDATION_PREPARED_NETWORK_CONSUMERS_UNCONFIRMED')
      return refs(rows.filter(row => row[idKey] !== ignore), kind, idKey)
    }
    const peering = async side => {
      const rows = await list('describe-vpc-peering-connections', { Filters: [{ Name: `${side}-vpc-info.vpc-id`, Values: [vpcId] }] }, 'VpcPeeringConnections')
      return refs(rows.filter(row => !['deleted', 'rejected', 'expired', 'failed'].includes(row.Status?.Code)),
        'vpc-peering', 'VpcPeeringConnectionId')
    }
    const foreignTypes = [
      attached('internet-gateway', 'describe-internet-gateways', 'InternetGateways', 'InternetGatewayId', gatewayId),
      attached('vpn-gateway', 'describe-vpn-gateways', 'VpnGateways', 'VpnGatewayId'),
      list('describe-egress-only-internet-gateways', {}, 'EgressOnlyInternetGateways').then(rows =>
        refs(rows.filter(row => row.Attachments?.some(attachment => attachment.VpcId === vpcId)),
          'egress-only-internet-gateway', 'EgressOnlyInternetGatewayId')),
      list('describe-nat-gateways', { Filter: Filters }, 'NatGateways').then(rows =>
        refs(rows.filter(row => row.State !== 'deleted'), 'nat-gateway', 'NatGatewayId')),
      list('describe-transit-gateway-vpc-attachments', { Filters }, 'TransitGatewayVpcAttachments').then(rows =>
        refs(rows.filter(row => !['deleted', 'rejected', 'failed'].includes(row.State)),
          'transit-gateway-vpc-attachment', 'TransitGatewayAttachmentId')),
      pages('route53', 'list-hosted-zones-by-vpc', { VPCId: vpcId, VPCRegion: scope.region }, 'HostedZoneSummaries',
        response => response.NextToken ? { NextToken: response.NextToken } : null).then(rows =>
        refs(rows, 'private-hosted-zone', 'HostedZoneId')),
      peering('requester'), peering('accepter'),
    ]
    return (await Promise.all([...direct, ...foreignTypes])).flat()
  }

  async function guardRemove(key) {
    requireState(eligible.length === 2 && !network.applicationRouteTableId &&
      !Object.keys(network.gatewayEndpoints ?? {}).length, 'FOUNDATION_PREPARED_NETWORK_NOT_EXCLUSIVE')
    const [actualVpc, actualGateway] = await Promise.all([probe('vpc'), probe('internetGateway')])
    const dependents = actualVpc.state === 'present' ? await Promise.all([dependencies(), subnetConsumers([])]) : null
    requireState(dependents?.every(rows => rows.length === 0),
      'FOUNDATION_PREPARED_NETWORK_STILL_IN_USE')
    if (key === 'vpc') requireState(actualGateway.state === 'absent', 'FOUNDATION_PREPARED_GATEWAY_STILL_EXISTS')
    else requireState(actualGateway.state === 'present' && actualGateway.attached === (key === 'gatewayAttachment'),
      'FOUNDATION_PREPARED_GATEWAY_ATTACHMENT_CHANGED')
  }

  async function remove(item, { writeOnce }) {
    const key = item.data.preparedFoundation
    await guardRemove(key)
    const [action, input] = key === 'gatewayAttachment'
      ? ['detach-internet-gateway', { InternetGatewayId: gatewayId, VpcId: vpcId }]
      : key === 'internetGateway' ? ['delete-internet-gateway', { InternetGatewayId: gatewayId }]
        : ['delete-vpc', { VpcId: vpcId }]
    return writeOnce(item.id, input, () => request('ec2', action, input, scope.region))
  }

  return { probe, dependencies, subnetConsumers, eligible, remove }
}
