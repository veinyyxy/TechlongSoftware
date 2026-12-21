import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { newMockState, preparedGatewayId, preparedVpcId, regionalCa, sha256, testInternetGateway,
  testVpc } from './fixtures/platform-foundation-prepare-aws.mjs'
import { readPermanentTarget, validateFoundationPrepareTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { createPreparedFoundationDeletion } from '../ops/platform-hosting-deploy-v1/platform-delete-prepared-foundation.mjs'
import { foundationOwner } from '../ops/platform-hosting-deploy-v1/foundation-prepare-receipt.mjs'
import { ipv4Range } from '../ops/aws-sandbox/first-open-shared-dedicated-network.mjs'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/platform-foundation-prepare-aws.mjs', import.meta.url))
const example = JSON.parse(await readFile(new URL('../ops/platform-hosting-deploy-v1/target.example.json', import.meta.url)))
const ca = await regionalCa('ca-central-1')

function template({ other = false, network = 'existing' } = {}) {
  const target = JSON.parse(JSON.stringify(example).replaceAll('123456789012', other ? '123456789012' : '402010193138')
    .replaceAll('eu-west-1', other ? 'eu-west-1' : 'ca-central-1')
    .replaceAll('example-staging', other ? 'alpine-staging' : 'sandbox-staging')
    .replaceAll('example.net', other ? 'alpine.example.net' : 'sandbox.example.org'))
  for (const key of ['hostedZoneId', 'certificateArn']) target.edge[key] = null
  target.rds.ca.pin.arn = null
  target.rds.ca.pin.versionId = null
  target.rds.ca.sha256 = other ? null : sha256(ca)
  if (network === 'new') Object.assign(target.network, { vpcId: null, internetGatewayId: null })
  if (other) {
    target.network.vpcCidr = '10.73.0.0/16'
    for (const group of ['publicSubnets', 'databaseSubnets']) {
      target.network[group].forEach(subnet => { subnet.cidrBlock = subnet.cidrBlock.replace('10.12.', '10.73.') })
    }
  }
  return target
}

async function scene(t, { target = template(), mock = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'foundation prepare-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const write = (file, value) => writeFile(join(directory, file), JSON.stringify(value))
  const read = async file => JSON.parse(await readFile(join(directory, file), 'utf8'))
  await write('target.json', target)
  await write('provider-state.json', newMockState(mock))
  const npm = process.env.npm_execpath ?? (process.platform === 'win32' ?
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null)
  async function run(script, args, expected) {
    const command = npm ? process.execPath : 'npm'
    try {
      const { stdout } = await exec(command, [...(npm ? [npm] : []), 'run', '--silent', script, '--', ...args],
        { cwd: root, windowsHide: true, maxBuffer: 1024 * 1024 })
      assert.equal(expected ?? 0, 0, stdout)
      return JSON.parse(stdout)
    } catch (error) {
      const result = JSON.parse(error.stderr?.trim() || error.stdout)
      assert.equal(error.code, expected ?? (result.outcome === 'FOUNDATION_PREPARE_BLOCKED' ? 1 : 0), error.stderr || error.stdout || error.message)
      return result
    }
  }
  const prepare = (args = [], expected) => run('foundation:prepare', [directory, '--offline-adapter', adapter, ...args], expected)
  return { directory, write, read, prepare, state: () => read('provider-state.json'), config: expected => run('foundation:config', [directory], expected) }
}

const operations = ['route53:create-hosted-zone', 'route53:change-tags-for-resource', 'acm:request-certificate',
  'route53:change-resource-record-sets', 'secretsmanager:create-secret']

test('npm prepares missing pins and config without a Trust Store or S3 trust materials', async t => {
  const fixture = await scene(t)
  const original = await readFile(join(fixture.directory, 'target.json'))
  const premature = await fixture.config(1)
  assert.equal(premature.issues.filter(row => /hostedZoneId|certificateArn|pin.arn|pin.versionId/.test(row.field)).length, 4)
  const plan = await fixture.prepare()
  assert.equal(plan.outcome, 'FOUNDATION_PREPARE_PLAN')
  assert.deepEqual(Object.keys(plan.resources).sort(), ['certificate', 'hostedZone', 'internetGateway', 'rdsCa', 'vpc'])
  assert.deepEqual(['hostedZone', 'certificate', 'rdsCa'].map(key => plan.resources[key].disposition), ['create', 'create', 'create'])
  assert.equal(plan.resources.vpc.disposition, 'reuse')
  assert.equal(plan.resources.internetGateway.disposition, 'reuse')
  assert.equal(plan.costs.estimatedNewMonthlyBase, 0.9)
  assert.deepEqual((await fixture.state()).writes, [])
  assert.deepEqual(await readFile(join(fixture.directory, 'target.json')), original)
  const denied = await fixture.prepare(['--apply', '--approve', '0'.repeat(64)], 1)
  assert.equal(denied.code, 'FOUNDATION_PREPARE_APPROVAL_MISMATCH')
  assert.deepEqual((await fixture.state()).writes, [])
  const result = await fixture.prepare(['--apply', '--approve', plan.approval])
  assert.equal(result.outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual((await fixture.state()).writes, operations)
  assert.deepEqual(await readFile(result.backup), original)
  const target = await fixture.read('target.json')
  assert.equal(target.edge.hostedZoneId, result.resources.hostedZone.id)
  assert.equal(target.edge.certificateArn, result.resources.certificate.id)
  assert.equal(Object.hasOwn(target.edge, 'trustStoreArn'), false)
  assert.equal(target.rds.ca.pin.arn, result.resources.rdsCa.id)
  assert.equal(target.rds.ca.pin.versionId, result.resources.rdsCa.versionId)
  assert.equal(target.rds.ca.sha256, sha256(ca))
  assert.deepEqual(target.network, template().network)
  assert.equal((await fixture.config()).outcome, 'FOUNDATION_CONFIG_READY')
  assert.deepEqual((await fixture.read('deploy.json')).foundationPreparation.resources, result.resources)
  assert.equal(result.resources.certificate.createdValidationRecords.length, 2)
  const prepared = createPreparedFoundationDeletion({ receipt: (await fixture.read('deploy.json')).foundationPreparation,
    target: readPermanentTarget(target), request: () => assert.fail('constructing a deletion adapter must not access AWS') })
  assert.deepEqual(prepared.exclusiveChecks, ['hostedZone', 'certificate'])
  assert.equal((await fixture.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual((await fixture.state()).writes, operations)
  assert.equal((await readdir(fixture.directory)).filter(file => file.endsWith('.bak')).length, 1)

  const historical = await fixture.read('foundation-prepare.receipt.json')
  historical.resources.trustStore = { id: 'arn:aws:elasticloadbalancing:ca-central-1:402010193138:truststore/history/0123456789abcdef',
    ownership: 'shared' }
  await fixture.write('foundation-prepare.receipt.json', historical)
  const currentPlan = await fixture.prepare()
  assert.equal(currentPlan.resources.trustStore, undefined)
  const repeated = await fixture.prepare(['--apply', '--approve', currentPlan.approval])
  assert.deepEqual(repeated.resources.trustStore, historical.resources.trustStore)
  assert.deepEqual((await fixture.state()).writes, operations)

  const sharedTarget = structuredClone(target)
  const shared = await scene(t, { target: sharedTarget, mock: {
    ...await fixture.state(), writes: [], zoneTags: [], certTags: [],
  } })
  const state = await shared.state()
  state.zone.CallerReference = 'external-owner'
  state.secret.tags = []
  await shared.write('provider-state.json', state)
  const reused = await shared.prepare()
  assert.deepEqual(Object.values(reused.resources).map(row => [row.disposition, row.ownership]), Array(5).fill(['reuse', 'shared']))
  assert.equal(reused.costs.estimatedNewMonthlyBase, 0)
  assert.equal((await shared.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual((await shared.state()).writes, [])
})

test('a lost create response and a definite failed write resume the approved batch without another create', async t => {
  const fixture = await scene(t, { mock: { loseOnce: 'acm:request-certificate', denyOnce: 'secretsmanager:create-secret' } })
  const plan = await fixture.prepare()
  assert.equal((await fixture.prepare(['--apply'], 1)).code, 'AWS_REQUEST_UNCONFIRMED')
  assert.equal((await fixture.prepare()).approval, plan.approval)
  assert.equal((await fixture.prepare(['--apply'], 1)).code, 'AccessDeniedException')
  assert.equal((await fixture.read('target.json')).edge.hostedZoneId, null)
  assert.equal((await fixture.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual((await fixture.state()).writes, [...operations.slice(0, 5), ...operations.slice(4)])
})

test('a second account, region and CIDR resume external DNS on the same plan without recreating network', async t => {
  const target = template({ other: true, network: 'new' })
  target.network = { zones: [target.network.zones[0]] }
  const fixture = await scene(t, { target, mock: { externalDns: true } })
  const plan = await fixture.prepare()
  assert.equal(plan.region, 'eu-west-1')
  assert.equal(plan.account, '123456789012')
  const waited = await fixture.prepare(['--apply'])
  assert.equal(waited.outcome, 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM')
  assert.ok(waited.manual.some(row => row.type === 'NS'))
  assert.ok(waited.manual.some(row => row.type === 'CNAME'))
  assert.equal((await fixture.read('target.json')).edge.certificateArn, null)
  const state = await fixture.state()
  await fixture.write('provider-state.json', { ...state, externalCnameDone: true })
  const awaitingDelegation = await fixture.prepare(['--apply'])
  assert.equal(awaitingDelegation.outcome, 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM')
  assert.equal(awaitingDelegation.resources.certificate.status, 'ISSUED')
  assert.ok(awaitingDelegation.manual.some(row => row.type === 'NS'))
  await fixture.write('provider-state.json', { ...await fixture.state(), externalDns: false })
  const done = await fixture.prepare(['--apply'])
  assert.equal(done.outcome, 'FOUNDATION_PREPARE_READY')
  assert.match(done.resources.certificate.id, /^arn:aws:acm:eu-west-1:123456789012:/)
  assert.equal(done.resources.rdsCa.sha256, sha256(await regionalCa('eu-west-1')))
  assert.deepEqual((await fixture.state()).writes.filter(operation => operation.startsWith('ec2:')), networkOperations)
  assert.deepEqual((await fixture.state()).writes.filter(operation => !operation.startsWith('ec2:')), operations)
  const readback = await fixture.read('target.json')
  assert.equal(readback.network.zones[0], target.network.zones[0])
  assert.ok(readback.network.zones.every(zone => zone.startsWith('eu-west-1')))
  assert.equal(readback.network.vpcCidr, plan.network.vpcCidr)
  assert.equal((await fixture.state()).vpcs.find(vpc => vpc.VpcId === readback.network.vpcId).CidrBlock, plan.network.vpcCidr)
  assert.equal((await fixture.config()).outcome, 'FOUNDATION_CONFIG_READY')
})

test('invalid target bindings, wrong identity and drift produce zero new writes', async t => {
  const bad = template()
  bad.edge.certificateArn = example.edge.certificateArn
  bad.rds.ca.pin.arn = example.rds.ca.pin.arn
  const invalid = await scene(t, { target: bad })
  const diagnostics = await invalid.prepare([], 1)
  assert.deepEqual(diagnostics.issues.map(row => row.field), ['edge.certificateArn', 'rds.ca.pin.arn'])
  assert.deepEqual((await invalid.state()).calls, [])

  const wrong = await scene(t, { mock: { foreignIdentity: true } })
  assert.equal((await wrong.prepare([], 1)).code, 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  assert.deepEqual((await wrong.state()).writes, [])

  const drift = await scene(t)
  await drift.prepare()
  const target = await drift.read('target.json')
  target.edge.domain = 'another.' + target.edge.zoneName
  await drift.write('target.json', target)
  assert.equal((await drift.prepare(['--apply'], 1)).code, 'FOUNDATION_PREPARE_TARGET_CHANGED')
  assert.deepEqual((await drift.state()).writes, [])
})

const networkOperations = ['ec2:create-vpc', 'ec2:modify-vpc-attribute', 'ec2:create-internet-gateway', 'ec2:attach-internet-gateway']
const networkWrites = state => state.writes.filter(operation => operation.startsWith('ec2:'))
const owned = target => [{ Key: 'techlong:foundation-owner', Value: foundationOwner(validateFoundationPrepareTarget(target).scope) }]

test('npm preview and apply an empty network, back up the material and reuse the exact readback', async t => {
  const target = template({ network: 'new' })
  const fixture = await scene(t, { target })
  const original = await readFile(join(fixture.directory, 'target.json'))
  const premature = await fixture.config(1)
  assert.ok(premature.issues.some(row => row.field === 'network.vpcId'))
  assert.ok(premature.issues.some(row => row.field === 'network.internetGatewayId'))
  const plan = await fixture.prepare()
  assert.equal(plan.outcome, 'FOUNDATION_PREPARE_PLAN')
  assert.deepEqual(plan.issues, [])
  assert.deepEqual([plan.resources.vpc.disposition, plan.resources.internetGateway.disposition], ['create', 'create'])
  assert.equal(plan.costs.estimatedNewMonthlyBase, 0.9)
  assert.deepEqual(networkWrites(await fixture.state()), [])
  const ready = await fixture.prepare(['--apply', '--approve', plan.approval])
  assert.equal(ready.outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(await readFile(ready.backup), original)
  assert.deepEqual(await fixture.read('target.json'), {
    ...target, network: { ...target.network, vpcId: preparedVpcId, internetGatewayId: preparedGatewayId },
    edge: { ...target.edge, hostedZoneId: ready.resources.hostedZone.id, certificateArn: ready.resources.certificate.id },
    rds: { ...target.rds, ca: { ...target.rds.ca, sha256: ready.resources.rdsCa.sha256, pin: {
      ...target.rds.ca.pin, arn: ready.resources.rdsCa.id, versionId: ready.resources.rdsCa.versionId,
    } } },
  })
  const cloud = await fixture.state()
  assert.deepEqual(networkWrites(cloud), networkOperations)
  assert.deepEqual(cloud.vpcDns[preparedVpcId], { EnableDnsSupport: true, EnableDnsHostnames: true })
  assert.deepEqual(cloud.internetGateways[0].Attachments, [{ VpcId: preparedVpcId, State: 'available' }])
  assert.ok(cloud.calls.lastIndexOf('ec2:describe-vpc-attribute') > cloud.calls.indexOf('ec2:modify-vpc-attribute'))
  assert.ok(cloud.calls.lastIndexOf('ec2:describe-internet-gateways') > cloud.calls.indexOf('ec2:attach-internet-gateway'))
  assert.deepEqual([ready.resources.vpc.origin, ready.resources.vpc.ownership, ready.resources.vpc.cidr],
    ['created', 'exclusive', target.network.vpcCidr])
  assert.deepEqual([ready.resources.internetGateway.origin, ready.resources.internetGateway.ownership, ready.resources.internetGateway.vpcId],
    ['created', 'exclusive', preparedVpcId])
  assert.equal((await fixture.config()).outcome, 'FOUNDATION_CONFIG_READY')
  const repeated = await fixture.prepare()
  assert.equal(repeated.costs.estimatedNewMonthlyBase, 0)
  assert.deepEqual(Object.values(repeated.resources).map(row => row.disposition), Array(5).fill('reuse'))
  assert.equal((await fixture.prepare(['--apply', '--approve', repeated.approval])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual((await fixture.state()).writes, cloud.writes)
})

test('npm previews both stale pinned IDs and replaces only missing resources', async t => {
  const target = template()
  target.network = { vpcId: target.network.vpcId, internetGatewayId: target.network.internetGatewayId }
  const fixture = await scene(t, { target, mock: { vpcs: [], internetGateways: [] } })
  const plan = await fixture.prepare()
  assert.deepEqual(plan.issues, [])
  assert.equal(plan.resources.vpc.stalePin, target.network.vpcId)
  assert.equal(plan.resources.internetGateway.stalePin, target.network.internetGatewayId)
  assert.deepEqual(networkWrites(await fixture.state()), [])
  assert.equal((await fixture.prepare(['--apply', '--approve', plan.approval])).outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(networkWrites(await fixture.state()), networkOperations)
  const { network } = await fixture.read('target.json')
  assert.deepEqual(network, { ...plan.network, vpcId: preparedVpcId, internetGatewayId: preparedGatewayId })
})

test('npm discovers a uniquely owned VPC or reuses its attached shared gateway and fills only missing pins', async t => {
  const target = template({ network: 'new' })
  const vpc = testVpc(target.account, target.network.vpcCidr, 'vpc-8627a102', { Tags: owned(target) })
  const attached = testInternetGateway(target.account, 'igw-8627a102', vpc.VpcId)
  const shared = await scene(t, { target, mock: { vpcs: [vpc], internetGateways: [attached] } })
  const reuse = await shared.prepare()
  assert.deepEqual(reuse.issues, [])
  assert.equal(reuse.resources.vpc.id, vpc.VpcId)
  assert.equal(reuse.resources.internetGateway.id, attached.InternetGatewayId)
  assert.equal(reuse.resources.internetGateway.ownership, 'shared')
  assert.equal((await shared.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(networkWrites(await shared.state()), [])

  const missing = await scene(t, { target: { ...target, network: { ...target.network, vpcId: vpc.VpcId } },
    mock: { vpcs: [vpc], internetGateways: [] } })
  const add = await missing.prepare()
  assert.deepEqual(add.issues, [])
  assert.equal(add.resources.vpc.disposition, 'reuse')
  assert.equal(add.resources.internetGateway.disposition, 'create')
  assert.equal((await missing.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(networkWrites(await missing.state()), networkOperations.slice(2))
})

test('lost VPC create and a denied attachment resume only incomplete writes in the original approved plan', async t => {
  const target = template()
  target.network = { vpcId: null }
  const fixture = await scene(t, { target,
    mock: { loseOnce: 'ec2:create-vpc', denyOnce: 'ec2:attach-internet-gateway' } })
  const plan = await fixture.prepare()
  assert.equal((await fixture.prepare(['--apply'], 1)).code, 'AWS_REQUEST_UNCONFIRMED')
  assert.equal((await fixture.prepare()).approval, plan.approval)
  assert.equal((await fixture.prepare(['--apply'], 1)).code, 'AccessDeniedException')
  assert.equal((await fixture.read('target.json')).network.vpcId, null)
  const done = await fixture.prepare(['--apply', '--approve', plan.approval])
  assert.equal(done.outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(done.network, { ...plan.network, vpcId: preparedVpcId, internetGatewayId: preparedGatewayId })
  const cloud = await fixture.state()
  assert.deepEqual(networkWrites(cloud), [...networkOperations, 'ec2:attach-internet-gateway'])
  assert.equal(cloud.vpcs.length, 1)
  assert.equal(cloud.internetGateways.length, 1)
  assert.deepEqual((await fixture.read('target.json')).network, { ...plan.network,
    vpcId: preparedVpcId, internetGatewayId: preparedGatewayId })
})

test('ambiguous or incompatible AWS network facts block the approved npm path before the first write', { concurrency: true }, async t => {
  const target = template()
  const blank = template({ network: 'new' })
  const { vpcId, vpcCidr, internetGatewayId } = target.network
  const vpc = testVpc(target.account, vpcCidr, vpcId)
  const blankOwned = { Tags: owned(blank) }
  const cases = [
    ['foreign VPC account', target, { vpcs: [{ ...vpc, OwnerId: '222222222222' }] }, /SCOPE|OWNER/],
    ['foreign AZ region', target, { foreignNetworkRegion: 'ap-south-1' }, /ZONE|REGION/],
    ['foreign VPC owner', target, { vpcs: [{ ...vpc, Tags: [{ Key: 'techlong:foundation-owner', Value: 'f'.repeat(64) }] }] }, /OWNER/],
    ['pinned VPC wrong CIDR', target, { vpcs: [testVpc(target.account, '10.75.0.0/16', vpcId)] }, /CIDR/],
    ['untagged matching VPC', blank, { vpcs: [vpc] }, /UNVERIFIED/],
    ['secondary VPC CIDR overlaps desired CIDR', blank, { vpcs: [
      testVpc(target.account, '10.75.0.0/16', 'vpc-12121212', { CidrBlockAssociationSet: [
        { CidrBlock: '10.12.96.0/20', CidrBlockState: { State: 'associated' } },
      ] }),
    ] }, /CIDR_CONFLICT/],
    ['multiple owned candidates', blank, { vpcs: [{ ...vpc, ...blankOwned },
      testVpc(target.account, vpcCidr, 'vpc-12121212', blankOwned)] }, /AMBIGUOUS/],
    ['existing subnet overlaps planned subnet', target, { subnets: [{ SubnetId: 'subnet-12121212', VpcId: vpcId,
      AvailabilityZone: target.network.zones[0], CidrBlock: target.network.publicSubnets[0].cidrBlock, State: 'available' }] }, /SUBNET/],
    ['pinned gateway on foreign VPC', target, {
      internetGateways: [testInternetGateway(target.account, internetGatewayId, 'vpc-12121212')],
    }, /ATTACHMENT|VPC/],
    ['approved application route uses a different gateway', {
      ...target, network: { ...target.network, applicationRouteTableId: 'rtb-12121212' },
    }, { routeTables: [{ RouteTableId: 'rtb-12121212', VpcId: vpcId, Associations: [],
      Routes: [{ DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-12121212', State: 'active' }] }] }, /ROUTE_GATEWAY_DRIFT/],
  ]
  await Promise.all(cases.map(([label, candidate, mock, error]) => t.test(label, async sub => {
    const fixture = await scene(sub, { target: candidate, mock })
    const plan = await fixture.prepare()
    assert.ok(plan.issues.some(issue => error.test(issue.code)), JSON.stringify(plan.issues))
    const denied = await fixture.prepare(['--apply', '--approve', plan.approval], 1)
    assert.equal(denied.outcome, 'FOUNDATION_PREPARE_BLOCKED')
    assert.deepEqual((await fixture.state()).writes, [])
  })))
})

test('a matching VPC that appeared after preview cannot replace the approved create', async t => {
  const target = template({ network: 'new' })
  const fixture = await scene(t, { target })
  const plan = await fixture.prepare()
  const vpc = testVpc(target.account, target.network.vpcCidr, 'vpc-8627a103',
    { Tags: [...owned(target), { Key: 'techlong:foundation-prepare-approval', Value: 'f'.repeat(64) }] })
  await fixture.write('provider-state.json', { ...await fixture.state(), vpcs: [vpc],
    vpcDns: { [vpc.VpcId]: { EnableDnsSupport: true, EnableDnsHostnames: true } } })
  const result = await fixture.prepare(['--apply', '--approve', plan.approval], 1)
  assert.match(result.code, /PLAN_CHANGED|PLAN_DRIFT/)
  assert.deepEqual((await fixture.state()).writes, [])
})

const rangeOverlaps = (left, right) => left.start <= right.end && right.start <= left.end
const zone = (region, suffix, fields = {}) => ({ ZoneName: region + suffix, ZoneId: `test-az-${suffix}`,
  ZoneType: 'availability-zone', RegionName: region, State: 'available', OptInStatus: 'opt-in-not-required', ...fields })

function assertAutomaticSubnets(network, zones) {
  assert.deepEqual(network.zones, zones)
  const vpc = ipv4Range(network.vpcCidr)
  const subnets = ['publicSubnets', 'databaseSubnets'].flatMap(group => {
    const entries = network[group]
    assert.deepEqual(entries.map(entry => entry.availabilityZone).sort(), zones.slice().sort())
    for (const entry of entries) assert.ok(entry.cidrBlock.endsWith(group === 'publicSubnets' ? '/26' : '/27'))
    return entries.map(entry => ipv4Range(entry.cidrBlock))
  })
  for (const [index, subnet] of subnets.entries()) {
    assert.ok(subnet.start >= vpc.start && subnet.end <= vpc.end)
    assert.ok(subnets.slice(0, index).every(previous => !rangeOverlaps(subnet, previous)))
  }
}

test('npm plans an omitted network using two enabled standard regional zones and reuses the signed allocation', async t => {
  const target = template()
  delete target.network
  const { region } = target
  const a = zone(region, 'a', { State: 'unavailable' })
  const b = zone(region, 'b'), d = zone(region, 'd')
  const unavailableModes = [zone(region, 'c', { OptInStatus: 'not-opted-in' }),
    zone(region, '-local-1a', { ZoneType: 'local-zone' }), zone(region, '-wl1-a', { ZoneType: 'wavelength-zone' }),
    zone('eu-west-1', 'a')]
  const fixture = await scene(t, { target, mock: { availabilityZones: [d, a, ...unavailableModes, b] } })
  const original = await readFile(join(fixture.directory, 'target.json'))
  const plan = await fixture.prepare()
  assert.deepEqual(plan.issues, [])
  assert.equal(plan.account, target.account)
  assert.equal(plan.region, region)
  assert.ok(plan.network.vpcCidr.endsWith('/16'))
  assertAutomaticSubnets(plan.network, [b.ZoneName, d.ZoneName])
  assert.deepEqual([plan.resources.vpc.disposition, plan.resources.internetGateway.disposition], ['create', 'create'])
  assert.deepEqual((await fixture.state()).writes, [])
  await fixture.write('provider-state.json', { ...await fixture.state(), availabilityZones: [b, ...unavailableModes, a, d] })
  const ready = await fixture.prepare(['--apply', '--approve', plan.approval])
  assert.equal(ready.outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(await readFile(ready.backup), original)
  const readback = await fixture.read('target.json')
  assert.deepEqual(readback.network, { ...plan.network, vpcId: preparedVpcId, internetGatewayId: preparedGatewayId })
  assert.deepEqual(networkWrites(await fixture.state()), networkOperations)
  assert.equal((await fixture.prepare(['--apply', '--approve', plan.approval])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual(networkWrites(await fixture.state()), networkOperations)
  assert.equal((await fixture.config()).outcome, 'FOUNDATION_CONFIG_READY')
  const repeated = await fixture.prepare()
  assert.deepEqual(repeated.network, readback.network)
  assert.equal((await fixture.prepare(['--apply', '--approve', repeated.approval])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual(networkWrites(await fixture.state()), networkOperations)
})

test('six explicitly empty fields select a free /16 around active secondary and associated network ranges', async t => {
  const target = template()
  target.network = { vpcId: null, vpcCidr: [], internetGatewayId: [], zones: [], publicSubnets: null, databaseSubnets: [] }
  const fixture = await scene(t, { target })
  const initial = await fixture.prepare()
  assert.deepEqual(initial.issues, [])
  const occupied = initial.network.vpcCidr
  const foreign = testVpc(target.account, '192.168.0.0/24', 'vpc-94949494', { CidrBlockAssociationSet: [
    { CidrBlock: occupied, CidrBlockState: { State: 'associated' } },
  ] })
  await fixture.write('provider-state.json', { ...await fixture.state(), vpcs: [foreign] })
  const next = await fixture.prepare()
  assert.deepEqual(next.issues, [])
  assert.notEqual(next.network.vpcCidr, occupied)
  assert.ok(next.networkDiagnostics.some(detail => JSON.stringify(detail).includes(occupied)))
  const peer = { VpcPeeringConnectionId: 'pcx-12121212', Status: { Code: 'active' },
    RequesterVpcInfo: { VpcId: foreign.VpcId, CidrBlock: foreign.CidrBlock },
    AccepterVpcInfo: { VpcId: 'vpc-12121212', CidrBlock: next.network.vpcCidr } }
  await fixture.write('provider-state.json', { ...await fixture.state(), peerings: [peer] })
  const safe = await fixture.prepare()
  assert.deepEqual(safe.issues, [])
  assert.notEqual(safe.network.vpcCidr, occupied)
  assert.notEqual(safe.network.vpcCidr, next.network.vpcCidr)
  assert.ok(safe.networkDiagnostics.some(detail => JSON.stringify(detail).includes(next.network.vpcCidr)))
  assertAutomaticSubnets(safe.network, safe.network.zones)
  assert.equal((await fixture.prepare(['--apply', '--approve', safe.approval])).outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(networkWrites(await fixture.state()), networkOperations)
})

test('partial network reuses the owned VPC and keeps overrides while avoiding existing subnets and reserved ranges', async t => {
  const target = template()
  const fixedPublic = { availabilityZone: target.region + 'b', cidrBlock: '10.12.8.0/24' }
  target.network = { zones: [fixedPublic.availabilityZone], publicSubnets: [fixedPublic],
    reservedCidrs: ['10.12.0.0/24'] }
  const vpc = testVpc(target.account, '10.12.0.0/16', 'vpc-81818181', { Tags: owned(target) })
  const gateway = testInternetGateway(target.account, 'igw-81818181', vpc.VpcId)
  const occupied = '10.12.1.0/24'
  const fixture = await scene(t, { target, mock: { vpcs: [vpc], internetGateways: [gateway], subnets: [{
    VpcId: vpc.VpcId, SubnetId: 'subnet-81818181', CidrBlock: occupied, AvailabilityZone: target.region + 'a', State: 'available',
  }] } })
  const plan = await fixture.prepare()
  assert.deepEqual(plan.issues, [])
  assert.deepEqual([plan.resources.vpc.id, plan.resources.internetGateway.id], [vpc.VpcId, gateway.InternetGatewayId])
  assert.equal(plan.network.vpcCidr, vpc.CidrBlock)
  assert.deepEqual(plan.network.zones, [fixedPublic.availabilityZone, target.region + 'a'])
  assert.deepEqual(plan.network.publicSubnets.find(row => row.availabilityZone === fixedPublic.availabilityZone), fixedPublic)
  const otherPublic = plan.network.publicSubnets.find(row => row.availabilityZone !== fixedPublic.availabilityZone)
  assert.ok(otherPublic.cidrBlock.endsWith('/26'))
  const exclusion = [occupied, ...target.network.reservedCidrs, fixedPublic.cidrBlock].map(cidr => ipv4Range(cidr))
  for (const planned of [otherPublic, ...plan.network.databaseSubnets]) {
    assert.ok(exclusion.every(range => !rangeOverlaps(range, ipv4Range(planned.cidrBlock))))
  }
  assert.equal((await fixture.prepare(['--apply', '--approve', plan.approval])).outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual(networkWrites(await fixture.state()), [])
})

test('a newly occupied approved automatic CIDR prevents apply from replanning or writing', async t => {
  const target = template()
  delete target.network
  const fixture = await scene(t, { target })
  const plan = await fixture.prepare()
  const vpc = testVpc(target.account, plan.network.vpcCidr, 'vpc-80808080')
  await fixture.write('provider-state.json', { ...await fixture.state(), vpcs: [vpc] })
  const denied = await fixture.prepare(['--apply', '--approve', plan.approval], 1)
  assert.match(JSON.stringify(denied), /CONFLICT|PLAN_CHANGED|PLAN_DRIFT|UNVERIFIED/)
  assert.deepEqual((await fixture.state()).writes, [])
  assert.equal((await fixture.read('target.json')).network, undefined)
  const replacement = await fixture.prepare()
  assert.deepEqual(replacement.issues, [])
  assert.notEqual(replacement.approval, plan.approval)
  assert.notEqual(replacement.network.vpcCidr, plan.network.vpcCidr)
})

test('a same-owner VPC appearing at the write handoff blocks duplicate creation', async t => {
  const target = template()
  delete target.network
  const fixture = await scene(t, { target })
  const plan = await fixture.prepare()
  const vpc = testVpc(target.account, plan.network.vpcCidr, 'vpc-64646464', { Tags: owned(target) })
  await fixture.write('provider-state.json', { ...await fixture.state(), appearVpcOnInventory: { remaining: 4, vpc } })
  const denied = await fixture.prepare(['--apply', '--approve', plan.approval], 1)
  assert.match(JSON.stringify(denied), /PLAN_CHANGED|PLAN_DRIFT/)
  const state = await fixture.state()
  assert.deepEqual(state.vpcs, [vpc])
  assert.deepEqual(state.writes, [])
  assert.equal((await fixture.read('target.json')).network, undefined)
})

test('a newly occupied approved subnet prevents any write to a reused VPC', async t => {
  const target = template()
  const { vpcId, vpcCidr } = target.network
  target.network = { vpcId, vpcCidr }
  const fixture = await scene(t, { target })
  const plan = await fixture.prepare()
  assert.deepEqual(plan.issues, [])
  const planned = plan.network.publicSubnets[0]
  await fixture.write('provider-state.json', { ...await fixture.state(), subnets: [{
    VpcId: vpcId, SubnetId: 'subnet-81818181', CidrBlock: planned.cidrBlock,
    AvailabilityZone: planned.availabilityZone, State: 'available',
  }] })
  const denied = await fixture.prepare(['--apply', '--approve', plan.approval], 1)
  assert.match(JSON.stringify(denied), /SUBNET|PLAN_CHANGED|PLAN_DRIFT/)
  assert.deepEqual((await fixture.state()).writes, [])
  assert.deepEqual((await fixture.read('target.json')).network, target.network)
})

test('an unavailable approved zone cannot be substituted during apply', async t => {
  const target = template()
  delete target.network
  const fixture = await scene(t, { target })
  const plan = await fixture.prepare()
  const lost = plan.network.zones[1]
  const available = ['a', 'b', 'c', 'd'].map(suffix => zone(target.region, suffix))
  available.find(row => row.ZoneName === lost).State = 'unavailable'
  await fixture.write('provider-state.json', { ...await fixture.state(), availabilityZones: available })
  const denied = await fixture.prepare(['--apply', '--approve', plan.approval], 1)
  assert.equal(denied.outcome, 'FOUNDATION_PREPARE_BLOCKED')
  assert.deepEqual(denied.network.zones, plan.network.zones)
  assert.ok(denied.issues.some(issue => issue.field === 'network.zones'))
  assert.deepEqual((await fixture.state()).writes, [])
  const replacement = await fixture.prepare()
  assert.deepEqual(replacement.issues, [])
  assert.ok(!replacement.network.zones.includes(lost))
  assert.notEqual(replacement.approval, plan.approval)
})

test('only one standard available zone blocks automatic networking before writes', async t => {
  const target = template()
  delete target.network
  const fixture = await scene(t, { target, mock: { availabilityZones: [zone(target.region, 'a'),
    zone(target.region, 'b', { ZoneType: 'local-zone' }), zone(target.region, 'c', { State: 'unavailable' })] } })
  const plan = await fixture.prepare()
  assert.ok(plan.issues.some(issue => issue.field === 'network.zones'))
  assert.equal(plan.costs.estimatedNewMonthlyBase, null)
  await fixture.prepare(['--apply', '--approve', plan.approval], 1)
  assert.deepEqual((await fixture.state()).writes, [])
})

test('npm rejects a missing installed network in update mode before contacting AWS', async t => {
  const target = template()
  const { names } = validateFoundationPrepareTarget(target)
  target.mode = 'update'
  target.stackIds = Object.fromEntries(['platform', 'cell'].map(side => [side,
    `arn:aws:cloudformation:${target.region}:${target.account}:stack/${names[side]}/00000000-0000-4000-8000-000000000001`]))
  target.network.zones = []
  target.network.publicSubnets = []
  const fixture = await scene(t, { target })
  const rejected = await fixture.prepare([], 1)
  assert.ok(rejected.issues.some(issue => issue.field === 'network.zones'))
  assert.ok(rejected.issues.some(issue => issue.field === 'network.publicSubnets'))
  assert.deepEqual((await fixture.state()).calls, [])
})
