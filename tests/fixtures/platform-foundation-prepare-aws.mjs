import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const fixture = name => readFile(new URL(name, import.meta.url))
export const regionalCa = region => {
  assert.ok(['ca-central-1', 'eu-west-1'].includes(region))
  return region === 'ca-central-1' ? fixture('../../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt') :
    fixture('platform-foundation-eu-west-1-test-ca.crt')
}
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const nameservers = ['ns-100.awsdns-01.com.', 'ns-200.awsdns-02.net.', 'ns-300.awsdns-03.org.', 'ns-400.awsdns-04.co.uk.']
const now = () => Date.parse('2027-01-01')
const arnId = '00000000-0000-4000-8000-000000000011'
const denied = providerCode => Object.assign(Error(providerCode), { providerCode })

export function newMockState(overrides = {}) {
  return { writes: [], calls: [], records: [], ...overrides }
}

export const preparedVpcId = 'vpc-0a000000000000001'
export const preparedGatewayId = 'igw-0a000000000000001'

export function testVpc(owner, cidr, id, fields = {}) {
  return { VpcId: id, OwnerId: owner, CidrBlock: cidr, State: 'available', IsDefault: false,
    CidrBlockAssociationSet: [{ CidrBlock: cidr, CidrBlockState: { State: 'associated' } }],
    Tags: [], ...fields }
}

export function testInternetGateway(owner, id, vpcId, fields = {}) {
  return { InternetGatewayId: id, OwnerId: owner, Tags: [],
    Attachments: vpcId ? [{ VpcId: vpcId, State: 'available' }] : [], ...fields }
}

function selectEc2(rows, input, ids, id, filter) {
  if (input[ids]) {
    const selected = rows.filter(row => input[ids].includes(row[id]))
    if (!selected.length) throw denied(id === 'VpcId' ? 'InvalidVpcID.NotFound' : 'InvalidInternetGatewayID.NotFound')
    return selected
  }
  return rows.filter(row => (input.Filters ?? []).every(({ Name, Values }) => {
    const entries = Name.startsWith('tag:') ? row.Tags?.filter(tag => tag.Key === Name.slice(4)).map(tag => tag.Value) : filter(Name, row)
    return entries?.some(value => Values.includes(value))
  }))
}

export async function createFoundationPrepareOfflineTransport({ target, directory }) {
  const path = join(directory, 'provider-state.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const { scope, edge } = target
  const network = target.network ?? {}
  state.vpcs ??= network.vpcId ? [testVpc(scope.account, network.vpcCidr, network.vpcId)] : []
  state.internetGateways ??= network.internetGatewayId
    ? [testInternetGateway(scope.account, network.internetGatewayId, network.vpcId)] : []
  state.vpcDns ??= Object.fromEntries(state.vpcs.map(vpc => [vpc.VpcId, { EnableDnsSupport: true, EnableDnsHostnames: true }]))
  state.routeTables ??= network.applicationRouteTableId ? [{ RouteTableId: network.applicationRouteTableId,
    VpcId: network.vpcId, Associations: [{ Main: false }],
    Routes: [{ DestinationCidrBlock: '0.0.0.0/0', GatewayId: network.internetGatewayId, State: 'active' }] }] : []
  const ca = await regionalCa(scope.region)
  const acmArn = `arn:aws:acm:${scope.region}:${scope.account}:certificate/${arnId}`
  const secretArn = name => `arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:${name}-test01`
  const save = () => writeFile(path, JSON.stringify(state))
  let serial = Promise.resolve()

  function makeCertificate(input) {
    const domains = [input.DomainName, ...input.SubjectAlternativeNames]
    return { CertificateArn: acmArn, DomainName: input.DomainName, SubjectAlternativeNames: domains,
      Type: 'AMAZON_ISSUED', Status: 'PENDING_VALIDATION', NotBefore: '2026-01-01', NotAfter: '2028-01-01',
      DomainValidationOptions: domains.map((domain, i) => ({ DomainName: domain, ValidationMethod: 'DNS',
        ResourceRecord: { Name: `_${String(i + 1).repeat(32)}.${domain.replace(/^\*\./, '')}.`,
          Type: 'CNAME', Value: `_${String(i + 3).repeat(32)}.acm-validations.aws.` } })) }
  }

  function model(key, input) {
    switch (key) {
      case 'sts:get-caller-identity': return { Account: state.foreignIdentity ? '222222222222' : scope.account,
        Arn: scope.principalArn, UserId: 'AIDATESTEXAMPLE123456' }
      case 'ec2:describe-availability-zones': {
        const zones = state.availabilityZones ?? ['a', 'b', 'c', 'd'].map((suffix, index) => ({
          ZoneName: scope.region + suffix, ZoneId: `test-az${index + 1}`, ZoneType: 'availability-zone',
          RegionName: state.foreignNetworkRegion ?? scope.region, State: 'available', OptInStatus: 'opt-in-not-required',
        }))
        return { AvailabilityZones: input.ZoneNames ? zones.filter(zone => input.ZoneNames.includes(zone.ZoneName)) : zones }
      }
      case 'ec2:describe-vpcs': return { Vpcs: selectEc2(state.vpcs, input, 'VpcIds', 'VpcId', (name, row) =>
        ({ 'cidr-block': [row.CidrBlock], 'owner-id': [row.OwnerId], state: [row.State] })[name]) }
      case 'ec2:describe-vpc-attribute': {
        const flags = state.vpcDns[input.VpcId]
        if (!flags) throw denied('InvalidVpcID.NotFound')
        const attr = input.Attribute[0].toUpperCase() + input.Attribute.slice(1)
        assert.ok(Object.hasOwn(flags, attr))
        return { VpcId: input.VpcId, [attr]: { Value: flags[attr] } }
      }
      case 'ec2:describe-subnets': return { Subnets: (state.subnets ?? []).filter(row =>
        (input.Filters ?? []).every(({ Name, Values }) => Name === 'vpc-id' && Values.includes(row.VpcId))) }
      case 'ec2:describe-route-tables': {
        const rows = state.routeTables.filter(row => (!input.RouteTableIds || input.RouteTableIds.includes(row.RouteTableId)) &&
          (input.Filters ?? []).every(({ Name, Values }) => Name === 'vpc-id' && Values.includes(row.VpcId)))
        if (input.RouteTableIds && !rows.length) throw denied('InvalidRouteTableID.NotFound')
        return { RouteTables: rows }
      }
      case 'ec2:describe-vpc-peering-connections': return { VpcPeeringConnections: (state.peerings ?? []).filter(row =>
        (input.Filters ?? []).every(({ Name, Values }) => ({ 'status-code': [row.Status?.Code],
          'requester-vpc-info.vpc-id': [row.RequesterVpcInfo?.VpcId], 'accepter-vpc-info.vpc-id': [row.AccepterVpcInfo?.VpcId],
        })[Name]?.some(value => Values.includes(value)))) }
      case 'ec2:describe-internet-gateways': return { InternetGateways: selectEc2(state.internetGateways, input,
        'InternetGatewayIds', 'InternetGatewayId', (name, row) => name === 'attachment.vpc-id'
          ? row.Attachments.map(attachment => attachment.VpcId) : undefined) }
      case 'ec2:create-vpc': {
        assert.ok(!state.vpcs.some(row => row.VpcId === preparedVpcId))
        const vpc = testVpc(scope.account, input.CidrBlock, preparedVpcId,
          { Tags: input.TagSpecifications.find(row => row.ResourceType === 'vpc').Tags })
        state.vpcs.push(vpc)
        state.vpcDns[vpc.VpcId] = { EnableDnsSupport: true, EnableDnsHostnames: false }
        return { Vpc: vpc }
      }
      case 'ec2:modify-vpc-attribute': {
        const attr = ['EnableDnsSupport', 'EnableDnsHostnames'].filter(key => input[key])
        assert.equal(attr.length, 1)
        assert.ok(state.vpcDns[input.VpcId])
        assert.equal(input[attr[0]].Value, true)
        state.vpcDns[input.VpcId][attr[0]] = true
        return {}
      }
      case 'ec2:create-internet-gateway': {
        assert.ok(!state.internetGateways.some(row => row.InternetGatewayId === preparedGatewayId))
        const gateway = testInternetGateway(scope.account, preparedGatewayId, null,
          { Tags: input.TagSpecifications.find(row => row.ResourceType === 'internet-gateway').Tags })
        state.internetGateways.push(gateway)
        return { InternetGateway: gateway }
      }
      case 'ec2:attach-internet-gateway': {
        const gateway = state.internetGateways.find(row => row.InternetGatewayId === input.InternetGatewayId)
        assert.ok(state.vpcs.some(row => row.VpcId === input.VpcId))
        assert.ok(gateway && gateway.Attachments.length === 0)
        assert.ok(!state.internetGateways.some(row => row.Attachments.some(attachment => attachment.VpcId === input.VpcId)))
        gateway.Attachments = [{ VpcId: input.VpcId, State: 'available' }]
        return {}
      }
      case 'route53:list-hosted-zones-by-name': return { HostedZones: state.zone ? state.ambiguousZone ?
        [state.zone, { ...state.zone, Id: '/hostedzone/ZDUPLICATE' }] : [state.zone] : [] }
      case 'route53:get-hosted-zone':
        assert.equal(input.Id, state.zone.Id.replace('/hostedzone/', ''))
        return { HostedZone: state.zone, DelegationSet: { NameServers: nameservers } }
      case 'route53:list-tags-for-resource': return { ResourceTagSet: { Tags: state.zoneTags ?? [] } }
      case 'route53:create-hosted-zone':
        assert.equal(state.zone, undefined)
        state.zone = { Id: '/hostedzone/ZFOUNDATION01', Name: input.Name, CallerReference: input.CallerReference,
          Config: { PrivateZone: false } }
        return { HostedZone: state.zone }
      case 'route53:change-tags-for-resource': state.zoneTags = input.AddTags; return {}
      case 'route53:list-resource-record-sets': return { ResourceRecordSets: state.records }
      case 'route53:change-resource-record-sets':
        for (const { Action, ResourceRecordSet } of input.ChangeBatch.Changes) {
          assert.equal(Action, 'CREATE')
          assert.ok(!state.records.some(record => record.Name === ResourceRecordSet.Name))
          state.records.push(ResourceRecordSet)
        }
        return { ChangeInfo: { Id: '/change/CFOUNDATION' } }
      case 'acm:list-certificates': return { CertificateSummaryList: state.cert ? [state.cert] : [] }
      case 'acm:describe-certificate': {
        if (input.CertificateArn !== state.cert?.CertificateArn) throw denied('ResourceNotFoundException')
        const verified = !state.externalDns && state.cert.DomainValidationOptions.every(({ ResourceRecord }) =>
          state.records.some(row => row.Name === ResourceRecord.Name)) || state.externalCnameDone
        if (verified && !state.wrongCertificate) state.cert.Status = 'ISSUED'
        return { Certificate: state.wrongCertificate ? { ...state.cert, SubjectAlternativeNames: [edge.domain] } : state.cert }
      }
      case 'acm:list-tags-for-certificate': return { Tags: state.certTags ?? [] }
      case 'acm:request-certificate':
        assert.equal(state.cert, undefined)
        assert.equal(input.Options.Export, 'DISABLED')
        state.cert = makeCertificate(input)
        state.certTags = input.Tags
        return { CertificateArn: acmArn }
      case 'secretsmanager:describe-secret':
        if (!state.secret) throw denied('ResourceNotFoundException')
        return { ARN: state.secret.arn, Name: state.secret.name, KmsKeyId: state.secret.kmsKeyId,
          VersionIdsToStages: { [state.secret.version]: ['AWSCURRENT'] }, Tags: state.secret.tags }
      case 'secretsmanager:get-secret-value':
        assert.equal(input.SecretId, state.secret.arn)
        assert.equal(input.VersionId, state.secret.version)
        return { ARN: state.secret.arn, VersionId: state.secret.version, SecretString: state.secret.value }
      case 'secretsmanager:create-secret':
        assert.equal(state.secret, undefined)
        assert.ok(Object.values(JSON.parse(input.SecretString)).includes(ca.toString('utf8')))
        state.secret = { arn: secretArn(input.Name), name: input.Name, version: input.ClientRequestToken,
          tags: input.Tags, value: input.SecretString, kmsKeyId: input.KmsKeyId }
        return { ARN: state.secret.arn, VersionId: state.secret.version }
      default: throw Error('Unexpected offline AWS request: ' + key)
    }
  }

  function request(service, action, input) {
    const run = serial.then(async () => {
      const key = `${service}:${action}`
      state.calls.push(key)
      if (!/^(list|get|describe|head)-/.test(action)) state.writes.push(key)
      try {
        if (key === 'ec2:describe-vpcs' && !input.VpcIds && state.appearVpcOnInventory) {
          if (--state.appearVpcOnInventory.remaining === 0) {
            const { vpc } = state.appearVpcOnInventory
            state.vpcs.push(vpc)
            state.vpcDns[vpc.VpcId] = { EnableDnsSupport: true, EnableDnsHostnames: true }
            delete state.appearVpcOnInventory
          }
        }
        if (state.denyOnce === key) {
          delete state.denyOnce
          throw denied('AccessDeniedException')
        }
        const result = model(key, input)
        if (state.loseOnce === key) {
          delete state.loseOnce
          throw Error('AWS_REQUEST_UNCONFIRMED')
        }
        return structuredClone(result)
      } finally {
        await save()
      }
    })
    serial = run.catch(() => {})
    return run
  }

  return { request, loadRegionalCa: regionalCa, sleep: async () => {}, now,
    resolveNs: async () => state.externalDns ? ['ns.example.net.'] : nameservers }
}
