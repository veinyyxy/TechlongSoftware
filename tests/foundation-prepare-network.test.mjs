import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFoundationPrepareNetwork } from '../ops/platform-hosting-deploy-v1/foundation-prepare-network.mjs'
import { foundationOwner } from '../ops/platform-hosting-deploy-v1/foundation-prepare-receipt.mjs'

const scope = { account: '123456789012', region: 'eu-west-1', environment: 'blue', stackName: 'blue-platform' }
const owner = foundationOwner(scope)
const approval = 'a'.repeat(64)
const platformStack = 'arn:aws:cloudformation:eu-west-1:123456789012:stack/blue-platform/00000000-0000-4000-8000-000000000001'
const deployRole = 'arn:aws:iam::123456789012:role/blue-platform-deploy'
const vpcId = 'vpc-00000001'
const gatewayId = 'igw-00000001'
const routeTableId = 'rtb-00000001'
const vpcCidr = '10.10.0.0/16'
const zones = ['eu-west-1a', 'eu-west-1b']
const ownedTags = [{ Key: 'techlong:foundation-owner', Value: owner }]
const provenance = [...ownedTags, { Key: 'techlong:foundation-prepare-approval', Value: approval }]

function fixtures({ update = false, pinned = true, vpcs, dnsHostnames = true, journal = {} } = {}) {
  const network = { vpcId: pinned ? vpcId : null, internetGatewayId: pinned ? gatewayId : null, vpcCidr, zones,
    publicSubnets: zones.map((availabilityZone, index) => ({ availabilityZone, cidrBlock: `10.10.${index}.0/24` })),
    databaseSubnets: zones.map((availabilityZone, index) => ({ availabilityZone, cidrBlock: `10.10.${index + 2}.0/24` })) }
  const target = { scope, network, mode: update ? 'update' : 'install', names: { platform: scope.stackName },
    roles: { platform: deployRole }, ...(update && { stackIds: { platform: platformStack } }) }
  const vpc = { VpcId: vpcId, OwnerId: scope.account, CidrBlock: vpcCidr, State: 'available', Tags: ownedTags }
  const gateway = { InternetGatewayId: gatewayId, OwnerId: scope.account, Attachments: [{ VpcId: vpcId, State: 'available' }] }
  const installedSubnet = { SubnetId: 'subnet-00000001', VpcId: vpcId, State: 'available', AvailabilityZone: zones[0], CidrBlock: '10.10.0.0/24' }
  const route = { DestinationCidrBlock: '0.0.0.0/0', GatewayId: gatewayId, State: 'active' }
  const stack = { StackId: platformStack, StackName: scope.stackName, RoleARN: deployRole,
    Outputs: [{ OutputKey: 'FirstOpenSharedVpcId', OutputValue: vpcId }] }
  const state = { vpcs: vpcs ?? (pinned ? [vpc] : []), gateway, route, stack, writes: [] }
  const ops = {
    'describe-vpcs': ({ VpcIds }) => ({ Vpcs: state.vpcs.filter(row => !VpcIds || VpcIds.includes(row.VpcId)) }),
    'describe-availability-zones': () => ({ AvailabilityZones: zones.map(ZoneName => ({ ZoneName, RegionName: scope.region,
      State: 'available', ZoneType: 'availability-zone' })) }),
    'describe-vpc-attribute': ({ Attribute }) => Attribute === 'enableDnsSupport'
      ? { VpcId: vpcId, EnableDnsSupport: { Value: true } } : { VpcId: vpcId, EnableDnsHostnames: { Value: dnsHostnames } },
    'describe-subnets': () => ({ Subnets: update ? [installedSubnet] : [] }),
    'describe-internet-gateways': ({ Filters }) => ({ InternetGateways: !Filters || Filters.some(filter =>
      filter.Name === 'attachment.vpc-id' && filter.Values.includes(state.gateway.Attachments[0]?.VpcId)) ? [state.gateway] : [] }),
    'describe-stacks': ({ StackName }) => ({ Stacks: StackName === platformStack ? [state.stack] : [] }),
    'list-stack-resources': ({ StackName }) => ({ StackResourceSummaries: StackName === platformStack ? [
      { ResourceType: 'AWS::EC2::Subnet', LogicalResourceId: 'FirstOpenSharedApplicationSubnetA', PhysicalResourceId: installedSubnet.SubnetId },
      { ResourceType: 'AWS::EC2::RouteTable', LogicalResourceId: 'FirstOpenSharedApplicationRouteTable', PhysicalResourceId: routeTableId },
    ] : [] }),
    'describe-route-tables': ({ RouteTableIds }) => ({ RouteTables: RouteTableIds.includes(routeTableId)
      ? [{ RouteTableId: routeTableId, VpcId: vpcId, Routes: [state.route], Associations: [] }] : [] }),
  }
  const adapter = createFoundationPrepareNetwork({ target, prefix: 'blue', owner, approval, journal,
    request: async (_service, action, args) => ops[action](args),
    write: async (step, ...args) => state.writes.push({ step, args }), until: async read => read() })
  return { adapter, state, vpc }
}

test('update verifies the bound subnet and gateway route without writing to a shared network', async () => {
  const { adapter, state } = fixtures({ update: true })
  const vpc = await adapter.discoverVpc()
  assert.equal(vpc.ownership, 'shared')
  assert.equal(vpc.applicationRouteTableId, routeTableId)
  const gateway = await adapter.discoverInternetGateway(vpc)
  assert.equal(gateway.ownership, 'shared')
  state.route.GatewayId = 'igw-00000002'
  await assert.rejects(() => adapter.ensureInternetGateway(gateway, vpc), { message: 'FOUNDATION_APPLICATION_ROUTE_GATEWAY_DRIFT' })
  assert.deepEqual(state.writes, [])
})

test('a same-owner resource that appears after preview needs the original write journal', async () => {
  const { adapter, state, vpc } = fixtures({ pinned: false })
  const plan = await adapter.discoverVpc()
  assert.equal(plan.disposition, 'create')
  state.vpcs.push({ ...vpc, Tags: provenance })
  await assert.rejects(() => adapter.ensureVpc(plan), { message: 'FOUNDATION_NETWORK_PLAN_DRIFT' })
  assert.deepEqual(state.writes, [])
})

test('a shared VPC with disabled DNS requires its owner to enable it before reuse', async () => {
  const { adapter, state } = fixtures({ dnsHostnames: false })
  await assert.rejects(() => adapter.discoverVpc(), { message: 'FOUNDATION_VPC_DNS_DISABLED' })
  assert.deepEqual(state.writes, [])
})

test('discovery rejects an overlapping secondary VPC CIDR before proposing a new VPC', async () => {
  const { adapter, state } = fixtures({ pinned: false, vpcs: [{ VpcId: 'vpc-00000002', OwnerId: scope.account,
    CidrBlock: '10.20.0.0/16', CidrBlockAssociationSet: [{ CidrBlock: vpcCidr, CidrBlockState: { State: 'associated' } }], State: 'available' }] })
  await assert.rejects(() => adapter.discoverVpc(), { message: 'FOUNDATION_VPC_CIDR_CONFLICT' })
  assert.deepEqual(state.writes, [])
})
