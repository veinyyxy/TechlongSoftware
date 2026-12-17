import { ipv4Range } from '../aws-sandbox/first-open-shared-dedicated-network.mjs'
import { foundationOwner } from './foundation-prepare-receipt.mjs'

const groups = [['publicSubnets', 26], ['databaseSubnets', 27]]
const terminalAssociationStates = new Set(['disassociated', 'failed'])
const terminalPeeringStates = new Set(['deleted', 'rejected', 'failed', 'expired'])
const ownerTag = 'techlong:foundation-owner'
const approvalTag = 'techlong:foundation-prepare-approval'
const overlaps = (a, b) => a.start <= b.end && b.start <= a.end
const inside = (a, b) => a.start >= b.start && a.end <= b.end

function check(valid, field, code, reason, solution, diagnostics) {
  if (!valid) throw Object.assign(Error(code), { issue: { field, code, reason, solution }, ...(diagnostics && { diagnostics }) })
}

function rows(result, key, field) {
  check(Array.isArray(result?.[key]) && !result.NextToken && result[key].every(row => row && typeof row === 'object'),
    field, 'FOUNDATION_NETWORK_INVENTORY', 'The AWS inventory is incomplete.', 'Check the regional EC2 inventory and Profile access.')
  return result[key]
}

function observedRange(cidr, reference) {
  try {
    return { cidr, reference, ...ipv4Range(cidr, 32, 0) }
  } catch {
    check(false, 'network.vpcCidr', 'FOUNDATION_NETWORK_CIDR_INVENTORY',
      `An IPv4 range could not be interpreted for ${reference}.`, 'Check the source network inventory.')
  }
}

function scopedVpcs(vpcs, account) {
  check(vpcs.every(vpc => typeof vpc.VpcId === 'string' && typeof vpc.OwnerId === 'string' && typeof vpc.CidrBlock === 'string'),
    'network.vpcId', 'FOUNDATION_VPC_SCOPE_MISMATCH', 'A VPC has no verified account or primary CIDR.',
    `Check the VPC inventory visible to account ${account}.`)
  return vpcs
}

function regionalRanges(vpcs, peers, tables, selectedVpcId) {
  const regional = vpcs.filter(row => row.VpcId !== selectedVpcId).flatMap(row => [row.CidrBlock, ...(row.CidrBlockAssociationSet ?? [])
    .filter(association => !terminalAssociationStates.has(association.CidrBlockState?.State)).map(association => association.CidrBlock)]
    .map(cidr => observedRange(cidr, row.VpcId)))
  const remote = peers.filter(peer => !terminalPeeringStates.has(peer.Status?.Code)).flatMap(peer =>
    [peer.RequesterVpcInfo, peer.AccepterVpcInfo].filter(vpc => vpc && vpc.VpcId !== selectedVpcId).flatMap(vpc =>
      [vpc.CidrBlock, ...(vpc.CidrBlockSet ?? []).map(block => block.CidrBlock)].filter(cidr => cidr !== undefined)
        .map(cidr => observedRange(cidr, `${peer.VpcPeeringConnectionId}/${vpc.VpcId}`))))
  const routed = tables.flatMap(table => (table.Routes ?? []).filter(route => route.DestinationCidrBlock &&
    route.DestinationCidrBlock !== '0.0.0.0/0' && route.State !== 'blackhole' &&
    (route.TransitGatewayId || route.VpcPeeringConnectionId || route.CoreNetworkArn || /^vgw-/.test(route.GatewayId ?? '') ||
      route.NetworkInterfaceId || route.InstanceId || route.LocalGatewayId))
    .map(route => observedRange(route.DestinationCidrBlock, table.RouteTableId)))
  return [...regional, ...remote, ...routed].sort((a, b) => a.start - b.start || a.end - b.end || a.reference.localeCompare(b.reference))
}

function* privateBlocks() {
  const privateRanges = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].map(cidr => ipv4Range(cidr, 32, 0))
  for (let prefix = 16; prefix <= 24; prefix++) {
    const size = 2 ** (32 - prefix)
    for (const { start, end } of privateRanges) {
      for (let address = start; address + size - 1 <= end; address += size) {
        yield { cidr: renderSubnet(address, prefix), start: address, end: address + size - 1 }
      }
    }
  }
}

function renderSubnet(address, prefix) {
  return [24, 16, 8, 0].map(shift => Math.floor(address / 2 ** shift) % 256).join('.') + '/' + prefix
}

function subnetSlots(network, zones) {
  return Object.fromEntries(groups.map(([key, prefix]) => {
    const given = (network[key] ?? []).map(entry => ({ ...entry }))
    const claimed = new Set(given.map(entry => entry.availabilityZone).filter(Boolean))
    check(claimed.size === given.filter(entry => entry.availabilityZone).length && [...claimed].every(zone => zones.includes(zone)),
      `network.${key}`, 'FOUNDATION_SUBNET_ZONE_MISMATCH', 'Each subnet must use a different selected zone.',
      'Align the subnet zones with the target network zones.')
    const free = zones.filter(zone => !claimed.has(zone))
    for (const entry of given) if (!entry.availabilityZone) entry.availabilityZone = free.shift()
    given.push(...free.map(availabilityZone => ({ availabilityZone })))
    return [key, given.map(entry => ({ entry, prefix, field: `network.${key}` }))]
  }))
}

function placeSubnets(slots, cidr, occupied, diagnostics) {
  const vpc = ipv4Range(cidr)
  const assigned = [...occupied]
  const entries = Object.values(slots).flat()
  for (const { entry, field } of entries.filter(({ entry }) => entry.cidrBlock)) {
    const range = ipv4Range(entry.cidrBlock)
    const conflict = assigned.find(row => overlaps(range, row))
    check(inside(range, vpc), field, 'FOUNDATION_SUBNET_OUTSIDE_VPC', `${entry.cidrBlock} is outside ${cidr}.`,
      'Keep all four deployment subnets inside the primary VPC CIDR.')
    check(!conflict, field, 'FOUNDATION_SUBNET_CIDR_OVERLAP', `${entry.cidrBlock} overlaps ${conflict?.reference} ${conflict?.cidr}.`,
      'Retain the reviewed plan only if the planned subnet is free. Otherwise generate a new preview.')
    assigned.push({ ...range, reference: field, cidr: entry.cidrBlock })
  }
  for (const { entry, prefix, field } of entries.filter(({ entry }) => !entry.cidrBlock)) {
    const size = 2 ** (32 - prefix)
    let start = Math.ceil(vpc.start / size) * size
    for (; start + size - 1 <= vpc.end; start += size) {
      const end = start + size - 1
      if (assigned.some(other => overlaps({ start, end }, other))) continue
      entry.cidrBlock = renderSubnet(start, prefix)
      assigned.push({ start, end, cidr: entry.cidrBlock, reference: field })
      diagnostics.push({ field, code: 'FOUNDATION_SUBNET_PLANNED', cidr: entry.cidrBlock, availabilityZone: entry.availabilityZone })
      break
    }
    check(entry.cidrBlock, field, 'FOUNDATION_SUBNET_CAPACITY', `${cidr} has no free /${prefix} in the reviewed plan.`,
      'Use a larger primary VPC CIDR or provide available subnet CIDRs.')
  }
  return Object.fromEntries(Object.entries(slots).map(([key, entries]) => [key, entries.map(({ entry }) => entry)]))
}

function chooseZones(zoneRows, network, region) {
  const selected = requestedZones(network)
  const available = zoneRows.filter(zone => zone.RegionName === region && zone.State === 'available' &&
    zone.ZoneType === 'availability-zone' && zone.OptInStatus !== 'not-opted-in' &&
    typeof zone.ZoneName === 'string' && zone.ZoneName.startsWith(region) && /^[a-z]$/.test(zone.ZoneName.slice(region.length)))
    .sort((a, b) => a.ZoneName.localeCompare(b.ZoneName))
  const names = new Map(available.map(zone => [zone.ZoneName, zone.ZoneId ?? zone.ZoneName]))
  check(selected.length <= 2 && selected.every(zone => names.has(zone)) && new Set(selected.map(zone => names.get(zone))).size === selected.length,
    'network.zones', 'FOUNDATION_NETWORK_ZONE_MISMATCH', 'The requested zones are not two compatible standard availability zones.',
    'Review the requested zones and target region.')
  for (const [name, physical] of names) {
    if (selected.length === 2) break
    if (!selected.some(zone => names.get(zone) === physical)) selected.push(name)
  }
  check(selected.length === 2, 'network.zones', 'FOUNDATION_NETWORK_ZONES_INSUFFICIENT',
    'The region did not return two different available standard zones.', 'Choose a region with two eligible standard zones.')
  const configured = network.zones ?? []
  const free = selected.filter(zone => !configured.includes(zone))
  return [configured[0] || free.shift(), configured[1] || free.shift()]
}

const requestedZones = network => [...new Set([...(network.zones ?? []), ...groups.flatMap(([key]) => (network[key] ?? [])
  .map(entry => entry?.availabilityZone))].filter(Boolean))]

function findCandidate(network, occupied, reservations, slotsFor, diagnostics) {
  const specified = Object.values(slotsFor()).flat().filter(({ entry }) => entry.cidrBlock)
    .map(({ entry }) => ipv4Range(entry.cidrBlock))
  let additionalSkips = 0
  const skipped = (cidr, conflict) => {
    if (diagnostics.length < 512) diagnostics.push({ field: 'network.vpcCidr', code: 'FOUNDATION_VPC_CIDR_SKIPPED', cidr, conflict })
    else additionalSkips++
  }
  for (const range of privateBlocks()) {
    const candidate = range.cidr
    if (!specified.every(subnet => inside(subnet, range))) continue
    const conflict = occupied.find(other => overlaps(range, other))
    if (conflict) {
      skipped(candidate, { cidr: conflict.cidr, reference: conflict.reference })
      continue
    }
    const decisions = []
    try {
      const subnets = placeSubnets(slotsFor(), candidate, reservations, decisions)
      if (additionalSkips) diagnostics.push({ field: 'network.vpcCidr', code: 'FOUNDATION_VPC_ADDITIONAL_CIDRS_SKIPPED', count: additionalSkips })
      diagnostics.push({ field: 'network.vpcCidr', code: 'FOUNDATION_VPC_CIDR_PLANNED', cidr: candidate }, ...decisions)
      return { ...network, vpcCidr: candidate, ...subnets }
    } catch (error) {
      if (error.message !== 'FOUNDATION_SUBNET_CAPACITY') throw error
      skipped(candidate, { reason: 'SUBNET_CAPACITY' })
    }
  }
  if (additionalSkips) diagnostics.push({ field: 'network.vpcCidr', code: 'FOUNDATION_VPC_ADDITIONAL_CIDRS_SKIPPED', count: additionalSkips })
  check(false, 'network.vpcCidr', 'FOUNDATION_VPC_CIDR_UNAVAILABLE',
    'No free private IPv4 block from /16 to /24 can contain the requested subnet plan.', 'Review overlapping regional networks or explicit subnet ranges.',
    diagnostics)
}

// Authority and physical resource selection are rechecked by foundation-prepare-network before writes.
export async function planInitialNetwork({ target, request, approvedNetwork, approval }) {
  const { scope } = target
  const rawNetwork = target.network ?? {}
  const network = { ...(approvedNetwork ?? rawNetwork), vpcId: rawNetwork.vpcId ?? null,
    internetGatewayId: rawNetwork.internetGatewayId ?? null }
  const diagnostics = []
  const read = (action, input = {}) => request('ec2', action, input)
  const declaredZones = requestedZones(network)
  const zoneRows = rows(await read('describe-availability-zones', declaredZones.length === 2 ? { ZoneNames: declaredZones } : {}),
    'AvailabilityZones', 'network.zones')
  const zones = chooseZones(zoneRows, network, scope.region)
  if ((network.zones ?? []).filter(Boolean).length < 2) diagnostics.push({ field: 'network.zones', code: 'FOUNDATION_ZONES_PLANNED', zones })
  network.zones = zones
  const reservations = (network.reservedCidrs ?? []).map(cidr => observedRange(cidr, 'network.reservedCidrs'))
  const slotsFor = () => subnetSlots(network, zones)

  // With all installed bindings supplied, the scoped adapter compares both stack and subnet resources.
  if (target.mode === 'update') {
    const validated = placeSubnets(slotsFor(), network.vpcCidr, reservations, diagnostics)
    return { network: { ...network, ...validated }, diagnostics }
  }

  let selected
  let regional
  if (network.vpcId) {
    const result = await read('describe-vpcs', { VpcIds: [network.vpcId] }).catch(error => {
      if (error.providerCode === 'InvalidVpcID.NotFound') return { Vpcs: [] }
      throw error
    })
    const exact = scopedVpcs(rows(result, 'Vpcs', 'network.vpcId'), scope.account)
    check(exact.length <= 1 && (!exact.length || exact[0].VpcId === network.vpcId), 'network.vpcId', 'FOUNDATION_NETWORK_EXACT_READBACK',
      'The pinned VPC read returned a different physical ID.', 'Check the VPC identity and target region.')
    selected = exact[0]
    if (!selected) diagnostics.push({ field: 'network.vpcId', code: 'FOUNDATION_VPC_PIN_MISSING', id: network.vpcId })
  }

  const owner = foundationOwner(scope)
  if (!selected) {
    regional = scopedVpcs(rows(await read('describe-vpcs'), 'Vpcs', 'network.vpcId'), scope.account)
    const owned = regional.filter(vpc => vpc.Tags?.some(tag => tag.Key === ownerTag && tag.Value === owner))
    check(owned.length <= 1, 'network.vpcId', 'FOUNDATION_VPC_AMBIGUOUS', 'More than one VPC is tagged for this environment.',
      'Pin the exact VPC ID in the target materials.')
    selected = owned[0]
  }

  if (selected) {
    check(selected.OwnerId === scope.account, 'network.vpcId', 'FOUNDATION_VPC_SCOPE_MISMATCH',
      'The selected VPC belongs to a different AWS account.', 'Check the target account and VPC binding.')
    check(!selected.Tags?.some(tag => tag.Key === ownerTag && tag.Value !== owner), 'network.vpcId', 'FOUNDATION_VPC_OWNER_CONFLICT',
      'The selected VPC is tagged for another environment.', 'Pin a VPC approved for this environment.')
    check(!network.vpcCidr || network.vpcCidr === selected.CidrBlock, 'network.vpcCidr', 'FOUNDATION_VPC_CIDR_CONFLICT',
      `The selected VPC has primary CIDR ${selected.CidrBlock}.`, 'Use its reviewed CIDR or verify the intended VPC.')
    if (!network.vpcCidr) diagnostics.push({ field: 'network.vpcCidr', code: 'FOUNDATION_VPC_CIDR_REUSED', cidr: selected.CidrBlock,
      id: selected.VpcId })
    network.vpcCidr = selected.CidrBlock
  }

  const newVpcInFlight = Boolean(approval && selected?.Tags?.some(tag => tag.Key === approvalTag && tag.Value === approval))
  if (!selected || newVpcInFlight) {
    regional ??= scopedVpcs(rows(await read('describe-vpcs'), 'Vpcs', 'network.vpcId'), scope.account)
    const [peerResponse, routeResponse] = await Promise.all([read('describe-vpc-peering-connections'), read('describe-route-tables')])
    const occupied = regionalRanges(regional, rows(peerResponse, 'VpcPeeringConnections', 'network.vpcCidr'),
      rows(routeResponse, 'RouteTables', 'network.vpcCidr'), selected?.VpcId)
    if (!network.vpcCidr) return { network: findCandidate(network, occupied, reservations, slotsFor, diagnostics), diagnostics }
    const wanted = ipv4Range(network.vpcCidr)
    const exact = regional.filter(vpc => vpc.VpcId !== selected?.VpcId && vpc.CidrBlock === network.vpcCidr)
    check(exact.length <= 1, 'network.vpcId', 'FOUNDATION_VPC_AMBIGUOUS', 'Several VPCs have the requested primary CIDR.',
      'Pin the exact approved VPC ID or review the overlapping networks.')
    check(!exact.length, 'network.vpcId', approvedNetwork ? 'FOUNDATION_NETWORK_PLAN_DRIFT' : 'FOUNDATION_VPC_UNVERIFIED',
      `The VPC with CIDR ${network.vpcCidr} does not carry this environment’s binding.`, 'Pin the intended VPC or review a fresh plan.')
    const conflict = occupied.find(other => overlaps(wanted, other))
    check(!conflict, 'network.vpcCidr', approvedNetwork ? 'FOUNDATION_NETWORK_PLAN_DRIFT' : 'FOUNDATION_VPC_CIDR_CONFLICT',
      `The planned CIDR ${network.vpcCidr} overlaps ${conflict?.reference} ${conflict?.cidr}.`, 'Review a new plan before creating or changing the network.')
  }

  const existingSubnets = selected?.State === 'available' ? rows(await read('describe-subnets', {
    Filters: [{ Name: 'vpc-id', Values: [selected.VpcId] }],
  }), 'Subnets', 'network.publicSubnets') : []
  check(existingSubnets.every(subnet => subnet.VpcId === selected.VpcId && typeof subnet.SubnetId === 'string'),
    'network.publicSubnets', 'FOUNDATION_SUBNET_INVENTORY_SCOPE', 'The inventory contains a subnet outside the selected VPC.',
    'Check the selected VPC and its complete subnet inventory.')
  const occupied = [...reservations, ...existingSubnets.map(subnet => observedRange(subnet.CidrBlock, subnet.SubnetId))]
  return { network: { ...network, ...placeSubnets(slotsFor(), network.vpcCidr, occupied, diagnostics) }, diagnostics }
}
