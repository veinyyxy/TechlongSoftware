import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planInitialNetwork } from '../ops/platform-hosting-deploy-v1/foundation-network-plan.mjs'
import { foundationOwner } from '../ops/platform-hosting-deploy-v1/foundation-prepare-receipt.mjs'

const region = 'eu-west-1'
const account = '123456789012'
const scope = { account, region, environment: 'synthetic', stackName: 'synthetic-platform' }
const owner = foundationOwner(scope)
const standard = (suffix, changes = {}) => ({ ZoneName: region + suffix, ZoneId: 'euw1-az-' + suffix, RegionName: region,
  State: 'available', ZoneType: 'availability-zone', OptInStatus: 'opt-in-not-required', ...changes })
const defaultZones = [standard('c'), standard('a'), standard('d', { ZoneType: 'local-zone' }), standard('b', { State: 'unavailable' }),
  standard('e', { ZoneType: 'wavelength-zone' }), standard('f', { RegionName: 'us-east-1' }), standard('g', { OptInStatus: 'not-opted-in' })]
const vpc = (id, CidrBlock, changes = {}) => ({ VpcId: id, CidrBlock, OwnerId: account, State: 'available', ...changes })

function fake({ zones = defaultZones, vpcs = [], peers = [], routes = [], subnets = [] } = {}) {
  return async (service, action, input = {}) => {
    assert.equal(service, 'ec2')
    if (action === 'describe-availability-zones') return { AvailabilityZones: zones.filter(zone => !input.ZoneNames || input.ZoneNames.includes(zone.ZoneName)) }
    if (action === 'describe-vpcs') return { Vpcs: vpcs.filter(vpc => !input.VpcIds || input.VpcIds.includes(vpc.VpcId)) }
    if (action === 'describe-vpc-peering-connections') return { VpcPeeringConnections: peers }
    if (action === 'describe-route-tables') return { RouteTables: routes }
    if (action === 'describe-subnets') return { Subnets: subnets.filter(subnet => input.Filters[0].Values.includes(subnet.VpcId)) }
    assert.fail(`Unexpected request ${action}`)
  }
}

const draft = network => ({ scope, mode: 'install', network })

test('a blank target chooses two standard eligible zones and four aligned subnet slots deterministically', async () => {
  const target = draft()
  const result = await planInitialNetwork({ target, request: fake() })
  assert.deepEqual(result.network, { vpcId: null, internetGatewayId: null, vpcCidr: '10.0.0.0/16', zones: ['eu-west-1a', 'eu-west-1c'],
    publicSubnets: [{ availabilityZone: 'eu-west-1a', cidrBlock: '10.0.0.0/26' }, { availabilityZone: 'eu-west-1c', cidrBlock: '10.0.0.64/26' }],
    databaseSubnets: [{ availabilityZone: 'eu-west-1a', cidrBlock: '10.0.0.128/27' }, { availabilityZone: 'eu-west-1c', cidrBlock: '10.0.0.160/27' }] })
  assert.deepEqual((await planInitialNetwork({ target, request: fake({ zones: [...defaultZones].reverse() }) })).network, result.network)
  const partiallyPinned = await planInitialNetwork({ target: draft({ zones: [null, 'eu-west-1a'] }), request: fake() })
  assert.deepEqual(partiallyPinned.network.zones, ['eu-west-1c', 'eu-west-1a'])
  await assert.rejects(planInitialNetwork({ target, request: fake({ zones: [standard('a'), standard('b', { ZoneId: 'euw1-az-a' })] }) }),
    /FOUNDATION_NETWORK_ZONES_INSUFFICIENT/)
})

test('new VPC planning skips regional primary/secondary CIDRs and connected peer or routed CIDRs', async () => {
  const target = draft({})
  const inventory = {
    vpcs: [vpc('vpc-a3a3a3a3', '10.3.0.0/16', { CidrBlockAssociationSet: [
      { CidrBlock: '10.0.0.0/16', CidrBlockState: { State: 'associated' } },
    ] })],
    peers: [{ VpcPeeringConnectionId: 'pcx-01010101', Status: { Code: 'active' },
      AccepterVpcInfo: { VpcId: 'vpc-01010101', CidrBlock: '10.1.0.0/16' } }],
    routes: [{ RouteTableId: 'rtb-02020202', Routes: [
      { State: 'active', DestinationCidrBlock: '0.0.0.0/0', TransitGatewayId: 'tgw-02020202' },
      { State: 'active', DestinationCidrBlock: '10.2.0.0/16', TransitGatewayId: 'tgw-02020202' },
    ] }],
  }
  const planned = await planInitialNetwork({ target, request: fake(inventory) })
  assert.equal(planned.network.vpcCidr, '10.4.0.0/16')
  assert.deepEqual(planned.diagnostics.filter(row => row.code === 'FOUNDATION_VPC_CIDR_SKIPPED').map(row => row.cidr),
    ['10.0.0.0/16', '10.1.0.0/16', '10.2.0.0/16', '10.3.0.0/16'])
  const broad = await planInitialNetwork({ target, request: fake({ routes: [{ RouteTableId: 'rtb-01010101', Routes: [
    { State: 'active', DestinationCidrBlock: '10.0.0.0/8', GatewayId: 'vgw-01010101' },
  ] }] }) })
  assert.equal(broad.network.vpcCidr, '172.16.0.0/16')
})

test('automatic VPC uses a smaller available private block when no /16 is free', async () => {
  const result = await planInitialNetwork({ target: draft({}), request: fake({ routes: [{ RouteTableId: 'rtb-01010101',
    Routes: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/17'].map(DestinationCidrBlock => ({
      DestinationCidrBlock, State: 'active', GatewayId: 'vgw-01010101',
    })) }] }) })
  assert.equal(result.network.vpcCidr, '192.168.128.0/17')
  assert.ok(result.network.publicSubnets.every(row => row.cidrBlock.endsWith('/26')))
  assert.ok(result.network.databaseSubnets.every(row => row.cidrBlock.endsWith('/27')))
})

test('an exhausted private address inventory reports bounded conflicts without selecting a network', async () => {
  await assert.rejects(planInitialNetwork({ target: draft({}), request: fake({ routes: [{ RouteTableId: 'rtb-01010101',
    Routes: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].map(DestinationCidrBlock => ({
      DestinationCidrBlock, State: 'active', GatewayId: 'vgw-01010101',
    })) }] }) }), error => error.message === 'FOUNDATION_VPC_CIDR_UNAVAILABLE' &&
      error.diagnostics.some(row => row.code === 'FOUNDATION_VPC_CIDR_SKIPPED') &&
      error.diagnostics.some(row => row.code === 'FOUNDATION_VPC_ADDITIONAL_CIDRS_SKIPPED') && error.diagnostics.length <= 514)
})

test('a unique owned VPC supplies the actual CIDR, preserves a partial override and avoids existing and reserved subnets', async () => {
  const existing = vpc('vpc-97979797', '10.97.0.0/16', { Tags: [{ Key: 'techlong:foundation-owner', Value: owner }] })
  const target = draft({ zones: ['eu-west-1c'], publicSubnets: [{ cidrBlock: '10.97.1.0/25' }],
    databaseSubnets: [{ availabilityZone: 'eu-west-1a' }], reservedCidrs: ['10.97.0.64/26'] })
  const request = fake({ vpcs: [existing], subnets: [{ SubnetId: 'subnet-97979797', VpcId: existing.VpcId, CidrBlock: '10.97.0.0/26' }] })
  const result = await planInitialNetwork({ target, request })
  assert.equal(result.network.vpcCidr, existing.CidrBlock)
  assert.deepEqual(result.network.zones, ['eu-west-1c', 'eu-west-1a'])
  assert.deepEqual(result.network.publicSubnets, [{ availabilityZone: 'eu-west-1c', cidrBlock: '10.97.1.0/25' },
    { availabilityZone: 'eu-west-1a', cidrBlock: '10.97.0.128/26' }])
  assert.deepEqual(result.network.databaseSubnets, [{ availabilityZone: 'eu-west-1a', cidrBlock: '10.97.0.192/27' },
    { availabilityZone: 'eu-west-1c', cidrBlock: '10.97.0.224/27' }])
  assert.deepEqual((await planInitialNetwork({ target, request, approvedNetwork: result.network })).network, result.network)
})

test('stale IDs are preserved for review and approved ranges cannot silently move on inventory drift', async () => {
  const target = draft({ vpcId: 'vpc-00000001', internetGatewayId: 'igw-00000001' })
  const observed = await planInitialNetwork({ target, request: fake() })
  assert.equal(observed.network.vpcId, target.network.vpcId)
  assert.equal(observed.network.internetGatewayId, target.network.internetGatewayId)
  assert.ok(observed.diagnostics.some(row => row.code === 'FOUNDATION_VPC_PIN_MISSING'))
  const request = fake({ vpcs: [vpc('vpc-14141414', '10.0.0.0/16')] })
  assert.equal((await planInitialNetwork({ target, request })).network.vpcCidr, '10.1.0.0/16')
  await assert.rejects(planInitialNetwork({ target, request, approvedNetwork: observed.network }), /FOUNDATION_NETWORK_PLAN_DRIFT/)
  await assert.rejects(planInitialNetwork({ target: draft({ vpcCidr: '10.0.0.0/16' }), request }), /FOUNDATION_VPC_UNVERIFIED/)
})

test('an approved usable VPC cannot gain a new subnet covering the fixed layout', async () => {
  const selected = vpc('vpc-44444444', '10.4.0.0/16')
  const target = draft({ vpcId: selected.VpcId })
  const first = await planInitialNetwork({ target, request: fake({ vpcs: [selected] }) })
  const newSubnet = { VpcId: selected.VpcId, SubnetId: 'subnet-14141414', CidrBlock: first.network.publicSubnets[0].cidrBlock }
  await assert.rejects(planInitialNetwork({ target, approvedNetwork: first.network,
    request: fake({ vpcs: [selected], subnets: [newSubnet] }) }), /FOUNDATION_SUBNET_CIDR_OVERLAP/)
})
