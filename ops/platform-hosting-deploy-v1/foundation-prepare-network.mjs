import { ipv4Range } from '../aws-sandbox/first-open-shared-dedicated-network.mjs'
import { ec2Id, targetOwnsStack } from './permanent-target.mjs'

const ownerTag = 'techlong:foundation-owner'
const approvalTag = 'techlong:foundation-prepare-approval'
const approvalDigest = /^[a-f0-9]{64}$/
const vpcField = 'network.vpcId'
const gatewayField = 'network.internetGatewayId'
const filter = (Name, ...Values) => ({ Name, Values })
const overlaps = (a, b) => a.start <= b.end && b.start <= a.end
const check = (valid, field, code, reason, solution) => {
  if (!valid) throw Object.assign(Error(code), { issue: { field, code, reason, solution } })
}

const inventory = (data, key, field) => {
  check(Array.isArray(data?.[key]) && !data.NextToken && data[key].every(row => row && typeof row === 'object'), field,
    'FOUNDATION_NETWORK_INVENTORY', 'The AWS inventory was incomplete or invalid.',
    'Confirm that reads returned all resources in the target region.')
  return data[key]
}

function range(cidr, field) {
  try {
    return ipv4Range(cidr)
  } catch {
    check(false, field, 'FOUNDATION_NETWORK_CIDR_INVALID', 'The IPv4 CIDR is missing or unsupported.',
      'Check the exact AWS resource CIDR and the planned subnet ranges.')
  }
}

function metadata(row, owner, field) {
  const tags = row.Tags ?? []
  check(Array.isArray(tags) && tags.every(tag => typeof tag?.Key === 'string' && typeof tag.Value === 'string') &&
    new Set(tags.map(tag => tag.Key)).size === tags.length, field, 'FOUNDATION_NETWORK_TAGS_INVALID',
  'The AWS resource tags are ambiguous.', 'Confirm the target ownership tags and run preview again.')
  const actualOwner = tags.find(tag => tag.Key === ownerTag)?.Value
  check(actualOwner === undefined || actualOwner === owner, field,
    field === vpcField ? 'FOUNDATION_VPC_OWNER_CONFLICT' : 'FOUNDATION_IGW_OWNER_CONFLICT',
    'The resource is tagged for another environment.', 'Select a network resource approved for this environment.')
  const creationApproval = tags.find(tag => tag.Key === approvalTag)?.Value
  check(creationApproval === undefined || (actualOwner === owner && approvalDigest.test(creationApproval)), field,
    'FOUNDATION_NETWORK_PROVENANCE_INVALID', 'The resource creation marker has no matching owner or valid approval digest.',
    'Review the resource and its original preparation receipt.')
  return { ownership: creationApproval ? 'exclusive' : 'shared', ...(creationApproval && { creationApproval }) }
}

function checkApproved(prior, observed, field, approval, journalEntry) {
  const resumed = prior.disposition === 'create' && (!observed.id || (observed.creationApproval === approval &&
    ['attempted', 'acknowledged'].includes(journalEntry?.status)))
  const kept = prior.id && observed.id === prior.id && observed.ownership === prior.ownership &&
    (!prior.creationApproval || prior.creationApproval === observed.creationApproval)
  check((resumed || kept) && prior.stalePin === observed.stalePin, field, 'FOUNDATION_NETWORK_PLAN_DRIFT',
    'The current network resource differs from the preview.', 'Generate a new preview or verify the original create result before resuming.')
}

// The transport is scoped to the configured region and its identity was bound by prepare-foundation.
export function createFoundationPrepareNetwork({ target, prefix, owner, approval, journal, request, write, until }) {
  const { network, scope } = target
  const expectedRange = range(network.vpcCidr, 'network.vpcCidr')
  const read = (operation, input) => request('ec2', operation, input)
  const tags = name => {
    check(approvalDigest.test(approval ?? ''), 'network', 'FOUNDATION_NETWORK_APPROVAL_REQUIRED',
      'A network creation request is missing its reviewed plan digest.', 'Run preview and apply the exact reviewed plan.')
    return [{ Key: ownerTag, Value: owner }, { Key: approvalTag, Value: approval }, { Key: 'Name', Value: prefix + name }]
  }

  async function exact(operation, key, field, id, idField, selector, notFound) {
    const result = await read(operation, { [selector]: [id] }).catch(error => {
      if (error.providerCode === notFound) return null
      throw error
    })
    if (result === null) return null
    const rows = inventory(result, key, field)
    check(rows.length <= 1 && (!rows.length || rows[0][idField] === id), field, 'FOUNDATION_NETWORK_EXACT_READBACK',
      'The exact describe request returned a different or ambiguous resource.', 'Check the requested ID in the target region.')
    return rows[0] ?? null
  }

  const exactVpc = id => exact('describe-vpcs', 'Vpcs', vpcField, id, 'VpcId', 'VpcIds', 'InvalidVpcID.NotFound')
  const exactGateway = id => exact('describe-internet-gateways', 'InternetGateways', gatewayField, id,
    'InternetGatewayId', 'InternetGatewayIds', 'InvalidInternetGatewayID.NotFound')

  async function checkZones() {
    const result = await read('describe-availability-zones', { ZoneNames: network.zones })
    const zones = inventory(result, 'AvailabilityZones', 'network.zones')
    check(zones.length === network.zones.length && network.zones.every(name => zones.some(zone => zone.ZoneName === name &&
      zone.RegionName === scope.region && zone.State === 'available' && zone.ZoneType === 'availability-zone')),
    'network.zones', 'FOUNDATION_NETWORK_ZONE_MISMATCH', 'The selected availability zones are unavailable in the target region.',
    'Choose the two available regional availability zones for the target subnets.')
  }

  async function updateBindings(vpcId) {
    if (target.mode !== 'update') return {}
    const stackId = target.stackIds.platform
    const description = await request('cloudformation', 'describe-stacks', { StackName: stackId })
    const [stack] = inventory(description, 'Stacks', vpcField)
    check(description.Stacks.length === 1 && stack?.StackId === stackId && targetOwnsStack(target, 'platform', stack) &&
      stack.Outputs?.some(output => output.OutputKey === 'FirstOpenSharedVpcId' && output.OutputValue === vpcId),
    vpcField, 'FOUNDATION_VPC_DEPLOYED_BINDING', 'The VPC does not match the existing platform stack.',
    'Retain the bound network or use a separately reviewed network migration.')
    const found = await request('cloudformation', 'list-stack-resources', { StackName: stackId })
    const rows = inventory(found, 'StackResourceSummaries', 'network.publicSubnets')
    const subnetBindings = Object.fromEntries(rows.filter(row => row.ResourceType === 'AWS::EC2::Subnet' &&
      /^FirstOpenShared(?:Application|Rds)Subnet[AB]$/.test(row.LogicalResourceId) &&
      ec2Id('subnet', row.PhysicalResourceId)).map(row => [row.LogicalResourceId, row.PhysicalResourceId]))
    const tables = rows.filter(row => row.LogicalResourceId === 'FirstOpenSharedApplicationRouteTable' &&
      row.ResourceType === 'AWS::EC2::RouteTable' && ec2Id('rtb', row.PhysicalResourceId))
    check(tables.length <= 1 && Boolean(tables.length) !== Boolean(network.applicationRouteTableId),
      'network.applicationRouteTableId', 'FOUNDATION_APPLICATION_ROUTE_TABLE_BINDING',
      'The existing stack does not identify a single application route table matching the target material.',
      'Review the current platform stack binding and its application route table.')
    return { ...subnetBindings, applicationRouteTableId: tables[0]?.PhysicalResourceId ?? network.applicationRouteTableId }
  }

  async function checkSubnets(vpcId) {
    const [result, bound] = await Promise.all([
      read('describe-subnets', { Filters: [filter('vpc-id', vpcId)] }), updateBindings(vpcId),
    ])
    const subnets = inventory(result, 'Subnets', vpcField)
    check(subnets.every(row => row.VpcId === vpcId && ec2Id('subnet', row.SubnetId)), vpcField, 'FOUNDATION_VPC_SUBNET_INVENTORY',
      'One or more existing subnets cannot be bound to this VPC.', 'Check the existing subnet inventory.')
    const occupied = subnets.map(row => ({ row, range: range(row.CidrBlock, vpcField) }))
    for (const [group, key] of [['Application', 'publicSubnets'], ['Rds', 'databaseSubnets']]) {
      for (const [index, wanted] of network[key].entries()) {
        const slot = network.zones.indexOf(wanted.availabilityZone) === 0 ? 'A' : 'B'
        const binding = bound[`FirstOpenShared${group}Subnet${slot}`]
        const field = `network.${key}.${index}.cidrBlock`
        const planned = range(wanted.cidrBlock, field)
        check(!binding || subnets.some(row => row.SubnetId === binding && row.AvailabilityZone === wanted.availabilityZone &&
          row.CidrBlock === wanted.cidrBlock && row.State === 'available'), field, 'FOUNDATION_SUBNET_BINDING_DRIFT',
        `The planned subnet does not match the current stack subnet ${binding}.`, 'Retain the bound subnet CIDR and zone or review a network migration.')
        const conflict = occupied.find(({ row, range: used }) => row.SubnetId !== binding && overlaps(planned, used))
        check(!conflict, field, 'FOUNDATION_SUBNET_CIDR_OVERLAP',
          `The planned subnet overlaps existing subnet ${conflict?.row.SubnetId}.`, 'Choose a free subnet CIDR in the target VPC.')
      }
    }
    return bound.applicationRouteTableId ?? network.applicationRouteTableId
  }

  async function vpcDetails(vpc, stalePin) {
    const id = vpc.VpcId
    check(ec2Id('vpc', id) && vpc.OwnerId === scope.account, vpcField, 'FOUNDATION_VPC_SCOPE_MISMATCH',
      'The VPC does not belong to the target AWS account.', 'Choose an owned VPC visible in the target region and Profile.')
    const provenance = metadata(vpc, owner, vpcField)
    check(vpc.CidrBlock === network.vpcCidr, 'network.vpcCidr', 'FOUNDATION_VPC_CIDR_CONFLICT',
      `VPC ${id} has a different primary IPv4 CIDR.`, 'Use its reviewed primary CIDR and subnet plan, or select the intended VPC.')
    const details = { disposition: 'reuse', id, cidr: vpc.CidrBlock, ...provenance, ...(stalePin && { stalePin }) }
    if (vpc.State === 'pending' && approval && provenance.creationApproval === approval) {
      return { ...details, dnsSupport: null, dnsHostnames: null, enableDnsSupport: true, enableDnsHostnames: true }
    }
    check(vpc.State === 'available', vpcField, 'FOUNDATION_VPC_UNAVAILABLE',
      `VPC ${id} is not available.`, 'Wait for the VPC state to become available and run the same command.')
    const [support, hostnames, applicationRouteTableId] = await Promise.all([
      read('describe-vpc-attribute', { VpcId: id, Attribute: 'enableDnsSupport' }),
      read('describe-vpc-attribute', { VpcId: id, Attribute: 'enableDnsHostnames' }),
      checkSubnets(id),
    ])
    const dnsSupport = support.EnableDnsSupport?.Value
    const dnsHostnames = hostnames.EnableDnsHostnames?.Value
    check(support.VpcId === id && hostnames.VpcId === id && typeof dnsSupport === 'boolean' && typeof dnsHostnames === 'boolean',
      vpcField, 'FOUNDATION_VPC_DNS_READBACK', 'The VPC DNS attributes could not be verified.', 'Check the exact VPC DNS read permissions.')
    check((dnsSupport && dnsHostnames) || provenance.creationApproval, vpcField, 'FOUNDATION_VPC_DNS_DISABLED',
      'The existing VPC lacks DNS support or DNS hostnames and has no managed creation evidence.',
      'Have the VPC owner enable both DNS attributes before reuse.')
    return { ...details, dnsSupport, dnsHostnames, enableDnsSupport: !dnsSupport, enableDnsHostnames: !dnsHostnames,
      ...(applicationRouteTableId && { applicationRouteTableId }) }
  }

  async function discoverVpc() {
    await checkZones()
    if (network.vpcId) {
      const pinned = await exactVpc(network.vpcId)
      if (pinned) return vpcDetails(pinned)
      check(target.mode !== 'update', vpcField, 'FOUNDATION_VPC_DEPLOYED_BINDING', 'The VPC pin is no longer present in the target region.',
        'Review recovery of the existing platform stack rather than replacing its VPC binding.')
    }
    const stalePin = network.vpcId ?? undefined
    const result = await read('describe-vpcs', {})
    const rows = inventory(result, 'Vpcs', vpcField)
    const exactCidr = rows.filter(row => row.CidrBlock === network.vpcCidr)
    check(exactCidr.length <= 1, vpcField, 'FOUNDATION_VPC_AMBIGUOUS',
      'Multiple VPCs have the requested primary CIDR.', 'Pin the single reviewed VPC or choose a non-overlapping CIDR.')
    const [candidate] = exactCidr
    const conflict = rows.find(row => row !== candidate && [row.CidrBlock, ...(row.CidrBlockAssociationSet ?? [])
      .filter(cidr => !['disassociated', 'failed'].includes(cidr.CidrBlockState?.State)).map(cidr => cidr.CidrBlock)]
      .some(cidr => overlaps(range(cidr, 'network.vpcCidr'), expectedRange)))
    check(!conflict, 'network.vpcCidr', 'FOUNDATION_VPC_CIDR_CONFLICT',
      `The requested CIDR overlaps existing VPC ${conflict?.VpcId}.`, 'Choose a non-overlapping VPC CIDR or pin the reviewed existing VPC.')
    if (candidate) {
      const resource = await vpcDetails(candidate, stalePin)
      check(candidate.Tags?.some(tag => tag.Key === ownerTag && tag.Value === owner), vpcField, 'FOUNDATION_VPC_UNVERIFIED',
        'The matching VPC is missing the expected environment tag.', 'Pin the exact approved VPC to use it as a shared network.')
      return resource
    }
    check(target.mode !== 'update' && !network.applicationRouteTableId && !Object.keys(network.gatewayEndpoints ?? {}).length,
      vpcField, 'FOUNDATION_VPC_DEPENDENT_BINDINGS', 'The target references network resources that cannot belong to a new VPC.',
      'Select the VPC that owns those bindings or remove the stale externally managed route/endpoint pins after review.')
    return { disposition: 'create', ownership: 'exclusive', id: null, cidr: network.vpcCidr, dnsSupport: null,
      dnsHostnames: null, enableDnsSupport: true, enableDnsHostnames: true, ...(stalePin && { stalePin }) }
  }

  async function ensureVpc(approved) {
    let state = await discoverVpc()
    checkApproved(approved, state, vpcField, approval, journal?.['vpc-create'])
    check(state.cidr === approved.cidr, 'network.vpcCidr', 'FOUNDATION_NETWORK_PLAN_DRIFT',
      'The VPC CIDR differs from the approved CIDR.', 'Preview the intended network before applying.')
    if (!state.id) {
      const response = await write('vpc-create', 'ec2', 'create-vpc', { CidrBlock: state.cidr,
        TagSpecifications: [{ ResourceType: 'vpc', Tags: tags('-vpc') }] })
      const id = response.Vpc?.VpcId
      check(ec2Id('vpc', id), vpcField, 'FOUNDATION_VPC_CREATE_UNCONFIRMED',
        'EC2 did not return the created VPC ID.', 'Run the same plan again to discover the original tagged VPC.')
      const readback = await until(() => exactVpc(id), row => row?.State === 'available')
      check(readback && readback.State === 'available', vpcField, 'FOUNDATION_VPC_CREATE_UNCONFIRMED',
        'The exact new VPC is not available on independent readback.', 'Wait for the exact VPC and resume the same plan.')
      state = await vpcDetails(readback, state.stalePin)
      check(state.creationApproval === approval, vpcField, 'FOUNDATION_VPC_CREATE_UNCONFIRMED',
        'The returned VPC lacks the original creation approval tag.', 'Verify the original write before continuing.')
    }
    const readState = async () => {
      const current = await exactVpc(state.id)
      check(current, vpcField, 'FOUNDATION_VPC_READBACK_MISSING', 'The exact approved VPC is absent.', 'Verify the approved VPC before resuming.')
      const observed = await vpcDetails(current, state.stalePin)
      check(observed.ownership === state.ownership && observed.creationApproval === state.creationApproval,
        vpcField, 'FOUNDATION_NETWORK_PLAN_DRIFT', 'The VPC ownership or creation evidence changed.', 'Verify the current VPC and preview again.')
      return observed
    }
    state = await until(readState, current => current.dnsSupport !== null)
    check(state.dnsSupport !== null, vpcField, 'FOUNDATION_VPC_UNAVAILABLE', 'The VPC is still provisioning.', 'Resume the same operation when it becomes available.')
    for (const [property, key, step] of [['dnsSupport', 'EnableDnsSupport', 'vpc-enable-dns-support'],
      ['dnsHostnames', 'EnableDnsHostnames', 'vpc-enable-dns-hostnames']]) {
      if (state[property]) continue
      check(state.creationApproval && (approved[property] === false || approved.disposition === 'create'),
        vpcField, 'FOUNDATION_NETWORK_PLAN_DRIFT', 'A VPC DNS setting became disabled after the preview.', 'Preview the DNS changes before applying.')
      await write(step, 'ec2', 'modify-vpc-attribute', { VpcId: state.id, [key]: { Value: true } })
      state = await until(readState, current => current[property] === true)
      check(state[property], vpcField, 'FOUNDATION_VPC_DNS_READBACK',
        `The exact VPC did not report ${key} enabled after the write.`, 'Check the DNS readback before retrying.')
    }
    check(state.dnsSupport && state.dnsHostnames, vpcField, 'FOUNDATION_VPC_DNS_DISABLED',
      'Both DNS attributes must be enabled before using the VPC.', 'Check the DNS attributes on the exact VPC.')
    return state
  }

  function gatewayDetails(gateway, vpcId, stalePin) {
    const id = gateway.InternetGatewayId
    check(ec2Id('igw', id) && gateway.OwnerId === scope.account, gatewayField, 'FOUNDATION_IGW_SCOPE_MISMATCH',
      'The gateway does not belong to the target AWS account.', 'Use the correct regional gateway and Profile.')
    const provenance = metadata(gateway, owner, gatewayField)
    const attachments = gateway.Attachments
    check(Array.isArray(attachments) && attachments.length <= 1 && (!attachments.length || (vpcId &&
      attachments[0].VpcId === vpcId && ['available', 'attaching'].includes(attachments[0].State))),
    gatewayField, 'FOUNDATION_IGW_ATTACHMENT_CONFLICT', 'The gateway is attached to a different VPC or its attachment is not usable.',
    'Wait for a reviewed attachment or select the intended VPC and gateway. The tool will not detach it.')
    const attached = attachments[0]?.State === 'available'
    check(attached || provenance.ownership === 'exclusive', gatewayField, 'FOUNDATION_IGW_UNVERIFIED',
      'An unowned gateway cannot be attached by the tool.', 'Use the VPC’s already attached gateway or a gateway tagged for the target environment.')
    return { disposition: 'reuse', id, ...provenance, vpcId, attached, attaching: attachments[0]?.State === 'attaching', attachToVpc: !attached,
      ...(stalePin && { stalePin }) }
  }

  async function discoverInternetGateway(vpc) {
    const vpcId = vpc.id
    const [pinned, associated] = await Promise.all([
      network.internetGatewayId && exactGateway(network.internetGatewayId),
      vpcId ? read('describe-internet-gateways', { Filters: [filter('attachment.vpc-id', vpcId)] }) : { InternetGateways: [] },
    ])
    const rows = inventory(associated, 'InternetGateways', gatewayField)
    check(rows.length <= 1, gatewayField, 'FOUNDATION_IGW_AMBIGUOUS', 'Multiple gateways were returned for this VPC.',
      'Verify the existing VPC internet gateway attachment.')
    const [attached] = rows
    const stalePin = network.internetGatewayId && !pinned ? network.internetGatewayId : undefined
    if (pinned) {
      check(!attached || pinned.InternetGatewayId === attached.InternetGatewayId, gatewayField, 'FOUNDATION_IGW_ATTACHMENT_CONFLICT',
        'The pinned gateway differs from the one attached to the target VPC.', 'Use the exact attached gateway or review the pinned binding.')
      return gatewayDetails(pinned, vpcId)
    }
    if (attached) return gatewayDetails(attached, vpcId, stalePin)
    const owned = await read('describe-internet-gateways', { Filters: [filter('tag:' + ownerTag, owner)] })
    const candidates = inventory(owned, 'InternetGateways', gatewayField)
    check(candidates.length <= 1, gatewayField, 'FOUNDATION_IGW_AMBIGUOUS', 'Multiple gateways are tagged for this environment.',
      'Pin the exact target gateway without detaching anything from another VPC.')
    if (candidates.length) {
      const resource = gatewayDetails(candidates[0], vpcId, stalePin)
      check(resource.ownership === 'exclusive', gatewayField, 'FOUNDATION_IGW_UNVERIFIED',
        'The discovered gateway is missing the expected environment tag.', 'Verify the gateway tags before resuming.')
      return resource
    }
    return { disposition: 'create', ownership: 'exclusive', id: null, vpcId, attached: false, attaching: false, attachToVpc: true,
      ...(stalePin && { stalePin }) }
  }

  async function checkApplicationRoute(vpc, gateway) {
    const id = vpc.applicationRouteTableId
    if (!id) return gateway
    const response = await read('describe-route-tables', { RouteTableIds: [id] })
    const rows = inventory(response, 'RouteTables', 'network.applicationRouteTableId')
    const [table] = rows
    const defaults = table?.Routes?.filter(route => route.DestinationCidrBlock === '0.0.0.0/0' ||
      route.DestinationIpv6CidrBlock === '::/0')
    check(gateway.attached && rows.length === 1 && table.RouteTableId === id && table.VpcId === vpc.id &&
      !table.Associations?.some(row => row.Main) && defaults?.length === 1 && defaults[0].State === 'active' &&
      defaults[0].DestinationCidrBlock === '0.0.0.0/0' && defaults[0].GatewayId === gateway.id,
    'network.applicationRouteTableId', 'FOUNDATION_APPLICATION_ROUTE_GATEWAY_DRIFT',
    'The bound application route is not active through the exact attached gateway.',
    'Restore the reviewed route and gateway binding before prepare. This tool leaves existing route tables unchanged.')
    return gateway
  }

  const reviewedInternetGateway = async vpc => checkApplicationRoute(vpc, await discoverInternetGateway(vpc))

  async function ensureInternetGateway(approved, vpc) {
    let state = await reviewedInternetGateway(vpc)
    checkApproved(approved, state, gatewayField, approval, journal?.['internet-gateway-create'])
    check((!approved.vpcId || approved.vpcId === vpc.id) &&
      ((approved.disposition && !approved.attached) || state.attached), gatewayField,
      'FOUNDATION_NETWORK_PLAN_DRIFT', 'The planned VPC or prior gateway attachment changed.', 'Verify the network and run a fresh preview.')
    if (!state.id) {
      const input = { TagSpecifications: [{ ResourceType: 'internet-gateway', Tags: tags('-igw') }] }
      const response = await write('internet-gateway-create', 'ec2', 'create-internet-gateway', input, { ...input, targetVpcId: vpc.id })
      const id = response.InternetGateway?.InternetGatewayId
      check(ec2Id('igw', id), gatewayField, 'FOUNDATION_IGW_CREATE_UNCONFIRMED', 'EC2 did not return the created gateway ID.',
        'Run the same plan again to discover the original tagged gateway.')
      const readback = await until(() => exactGateway(id), Boolean)
      check(readback, gatewayField, 'FOUNDATION_IGW_CREATE_UNCONFIRMED', 'The exact created gateway is not visible.',
        'Wait for the exact gateway and resume the same plan.')
      state = gatewayDetails(readback, vpc.id, state.stalePin)
      check(state.creationApproval === approval, gatewayField, 'FOUNDATION_IGW_CREATE_UNCONFIRMED',
        'The returned gateway lacks the original creation approval tag.', 'Verify the original write before continuing.')
    }
    const readBack = async () => {
      const observed = await reviewedInternetGateway(vpc)
      check(observed.id === state.id && observed.ownership === state.ownership && observed.creationApproval === state.creationApproval,
        gatewayField, 'FOUNDATION_NETWORK_PLAN_DRIFT', 'The exact gateway or its ownership changed.', 'Check the reviewed gateway and target VPC.')
      const row = await exactGateway(state.id)
      check(row, gatewayField, 'FOUNDATION_IGW_READBACK_MISSING', 'The approved gateway is absent on exact readback.',
        'Verify the original gateway and its attachment before continuing.')
      const exact = gatewayDetails(row, vpc.id, state.stalePin)
      check(exact.ownership === state.ownership && exact.creationApproval === state.creationApproval, gatewayField,
        'FOUNDATION_NETWORK_PLAN_DRIFT', 'The exact gateway ownership changed.', 'Verify the network and preview again.')
      return exact
    }
    state = await readBack()
    if (!state.attached && !state.attaching) {
      const candidate = await exactVpc(vpc.id)
      check(candidate?.OwnerId === scope.account && candidate.State === 'available' && candidate.CidrBlock === vpc.cidr &&
        metadata(candidate, owner, vpcField).creationApproval === vpc.creationApproval,
      vpcField, 'FOUNDATION_NETWORK_PLAN_DRIFT', 'The destination VPC no longer matches the reviewed VPC.',
      'Check the exact VPC before attaching a gateway.')
      await write('internet-gateway-attach', 'ec2', 'attach-internet-gateway', { InternetGatewayId: state.id, VpcId: vpc.id })
    }
    state = await until(readBack, current => current.attached)
    check(state.attached, gatewayField, 'FOUNDATION_IGW_ATTACHMENT_UNCONFIRMED',
      'The exact gateway attachment was not available on readback.', 'Verify the attachment before retrying the original plan.')
    return state
  }

  return { discoverVpc, discoverInternetGateway: reviewedInternetGateway, ensureVpc, ensureInternetGateway }
}
