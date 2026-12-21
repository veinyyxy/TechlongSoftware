import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'
import { ec2Id } from './permanent-target.mjs'
import { readRdsEncryptionKey } from './rds-encryption-key.mjs'
import { inspectFoundationRoleTrust } from './foundation-iam-trust.mjs'

const filter = (Name, ...Values) => ({ Name, Values })
const regional = ({ region, account }, service, type) => `arn:aws:${service}:${region}:${account}:${type}`
const only = rows => rows?.length === 1 ? rows[0] : undefined
const routeActive = route => route?.State === 'active'
const defaults = table => table?.Routes?.filter(route => route.DestinationCidrBlock === '0.0.0.0/0' ||
  route.DestinationIpv6CidrBlock === '::/0')
const n = value => value?.toLowerCase().replace(/\.$/, '')

export async function describeTargetCoordination(request, scope, tableId) {
  const { Table: table } = await request('dynamodb', 'describe-table', { TableName: scope.coordinationTable })
  requireState(table?.TableArn === regional(scope, 'dynamodb', 'table/' + scope.coordinationTable) &&
    table.TableId === tableId && table.TableStatus === 'ACTIVE' && table.KeySchema?.length === 1 &&
    table.KeySchema[0].AttributeName === 'operationKey' && table.KeySchema[0].KeyType === 'HASH', 'EXTERNAL_COORDINATION_TABLE_MISMATCH')
  return { arn: table.TableArn, id: table.TableId }
}

function gatewayBindings(network, scope, endpoints, applicationRouteTable, stack, blockers) {
  const result = {}
  for (const [service, logicalId] of [['s3', 'FirstOpenSharedS3Gateway'], ['dynamodb', 'FirstOpenSharedDynamoDbGateway']]) {
    const serviceName = `com.amazonaws.${scope.region}.${service}`
    const rows = endpoints.filter(row => row.ServiceName === serviceName)
    const expected = network.gatewayEndpoints?.[service]
    const binding = stack?.bindings[logicalId]
    const declared = stack?.template.Resources[logicalId]
    const managed = binding?.physicalId
    const exact = only(rows.filter(row => row.VpcEndpointId === (expected?.id ?? managed)))
    const routeTables = exact?.RouteTableIds
    let code
    if (expected || binding || declared) {
      const policy = declared?.Properties?.PolicyDocument
      const policySha256 = expected?.policySha256 ?? (policy && hash(policy))
      const actualPolicy = exact?.PolicyDocument
      const actualPolicySha256 = typeof actualPolicy === 'string' ? hash(JSON.parse(actualPolicy)) : actualPolicy && hash(actualPolicy)
      if (!exact || exact.VpcEndpointType !== 'Gateway' || exact.State !== 'available' || exact.VpcId !== network.vpcId ||
          Boolean(binding) !== Boolean(declared) ||
          (binding && (binding.type !== 'AWS::EC2::VPCEndpoint' || !ec2Id('vpce', managed) || expected)) ||
          !Array.isArray(routeTables) || !routeTables.every(id => ec2Id('rtb', id)) ||
          new Set(routeTables).size !== routeTables.length || !policySha256 || actualPolicySha256 !== policySha256) {
        code = 'GATEWAY_ENDPOINT_CONFLICT'
      } else if (managed && routeTables.some(id => id !== applicationRouteTable)) {
        code = 'MANAGED_GATEWAY_SHARED_WITH_OTHER_ROUTES'
      } else if (!routeTables.includes(applicationRouteTable)) {
        code = expected ? 'GATEWAY_ASSOCIATION_REQUIRED' : 'MANAGED_GATEWAY_ASSOCIATION_DRIFT'
      }
    }
    if (!code && rows.some(row => row !== exact && (row.RouteTableIds ?? []).includes(applicationRouteTable))) {
      code = 'GATEWAY_ENDPOINT_CONFLICT'
    }
    if (code) blockers.push({ id: service, code, ...(binding && { endpointId: managed,
      expectedRouteTableId: applicationRouteTable, routeTableIds: Array.isArray(routeTables) ? routeTables.slice().sort() : null }) })
    result[service] = expected ? { mode: 'reuse', id: expected.id } : {
      mode: 'add', exactEndpointAbsent: true, readbackSha256: hash([network.vpcId, serviceName, applicationRouteTable, rows]),
      serviceName, vpcId: network.vpcId,
    }
  }
  return result
}

export async function targetNetwork(request, target, stack, { verifyOwnedNetwork = true } = {}) {
  const { network, scope } = target
  const { vpcId, internetGatewayId, zones, vpcCidr } = network
  const vpcFilter = [filter('vpc-id', vpcId)]
  const binding = id => stack?.bindings[id]?.physicalId
  const read = (action, input) => request('ec2', action, input)
  const results = await Promise.all([
    read('describe-vpcs', { VpcIds: [vpcId] }), read('describe-vpc-attribute', { VpcId: vpcId, Attribute: 'enableDnsSupport' }),
    read('describe-vpc-attribute', { VpcId: vpcId, Attribute: 'enableDnsHostnames' }),
    read('describe-internet-gateways', { InternetGatewayIds: [internetGatewayId] }),
    read('describe-availability-zones', { ZoneNames: zones }), read('describe-subnets', { Filters: vpcFilter }),
    read('describe-route-tables', { Filters: vpcFilter }), read('describe-vpc-endpoints', { Filters: vpcFilter }),
  ])
  requireState(results.every(result => !result.NextToken), 'NETWORK_READ_PAGINATION')
  const [vpcs, support, hostnames, gateways, availability, subnets, routeTables, endpoints] = results
  const vpc = only(vpcs.Vpcs)
  const igw = only(gateways.InternetGateways)
  requireState(vpc?.VpcId === vpcId && vpc.State === 'available' && vpc.CidrBlock === vpcCidr &&
    support.VpcId === vpcId && support.EnableDnsSupport?.Value === true &&
    hostnames.VpcId === vpcId && hostnames.EnableDnsHostnames?.Value === true &&
    igw?.InternetGatewayId === internetGatewayId && igw.Attachments?.some(a => a.VpcId === vpcId && a.State === 'available'), 'VPC_OR_INTERNET_GATEWAY')
  requireState(availability.AvailabilityZones?.length === zones.length && zones.every(zone => availability.AvailabilityZones.some(row =>
    row.ZoneName === zone && row.RegionName === scope.region && row.State === 'available' && row.ZoneType === 'availability-zone')),
  'AVAILABILITY_ZONES_UNAVAILABLE')
  const tables = routeTables.RouteTables
  requireState([tables, subnets.Subnets, endpoints.VpcEndpoints].every(Array.isArray) &&
    subnets.Subnets.every(row => row.VpcId === vpcId && ec2Id('subnet', row.SubnetId)), 'VPC_RESOURCE_INVENTORY')
  const associatedVpcCidrs = (vpc.CidrBlockAssociationSet ?? []).filter(row => row.CidrBlockState?.State === 'associated' &&
    row.CidrBlock !== vpcCidr).map(row => row.CidrBlock).sort()
  const appTableId = network.applicationRouteTableId ?? binding('FirstOpenSharedApplicationRouteTable')
  const checkedAppTableId = verifyOwnedNetwork ? appTableId : network.applicationRouteTableId
  const dbTableId = verifyOwnedNetwork ? binding('FirstOpenSharedRdsRouteTable') : undefined
  if (checkedAppTableId) {
    const table = only(tables.filter(row => row.RouteTableId === checkedAppTableId && row.VpcId === vpcId))
    const route = only(defaults(table))
    requireState(table && !table.Associations?.some(a => a.Main) && route?.GatewayId === internetGatewayId &&
      route.DestinationCidrBlock === '0.0.0.0/0' && routeActive(route), 'APPLICATION_ROUTE_TABLE_NOT_PUBLIC')
  }
  if (dbTableId) {
    const table = only(tables.filter(row => row.RouteTableId === dbTableId && row.VpcId === vpcId))
    requireState(table && !table.Associations?.some(a => a.Main) && Array.isArray(table.Routes) &&
      table.Routes.every(route => route.GatewayId === 'local'), 'DATABASE_ROUTE_TABLE_NOT_PRIVATE')
  }
  const ownedSubnets = new Set()
  for (const [group, wanted, tableId, isPublic] of [['Application', network.publicSubnets, appTableId, true],
    ['Rds', network.databaseSubnets, dbTableId, false]]) {
    for (const [index, zone] of zones.entries()) {
      const id = verifyOwnedNetwork && binding(`FirstOpenShared${group}Subnet${index === 0 ? 'A' : 'B'}`)
      if (!id) continue
      const subnet = only(subnets.Subnets.filter(row => row.SubnetId === id))
      requireState(subnet?.VpcId === vpcId && subnet.AvailabilityZone === zone &&
        subnet.CidrBlock === wanted?.find(row => row.availabilityZone === zone)?.cidrBlock && subnet.MapPublicIpOnLaunch === isPublic &&
        tables.some(row => row.RouteTableId === tableId && row.Associations?.some(a => a.SubnetId === id &&
          a.AssociationState?.State === 'associated')), 'OWNED_SUBNET_OR_ASSOCIATION_DRIFT')
      ownedSubnets.add(id)
    }
  }
  const blockers = []
  const gatewayEndpoints = gatewayBindings(network, scope, endpoints.VpcEndpoints, appTableId, stack, blockers)
  return { network: { ...network, dnsSupport: true, dnsHostnames: true, gatewayEndpoints,
    ...(associatedVpcCidrs.length > 0 && { associatedVpcCidrs }),
    existingSubnets: subnets.Subnets.filter(row => !ownedSubnets.has(row.SubnetId)).map(row =>
      ({ id: row.SubnetId, availabilityZone: row.AvailabilityZone, cidrBlock: row.CidrBlock })).sort((a, b) => a.id.localeCompare(b.id)) },
  blockers, ownership: { vpcId, internetGatewayId, externalApplicationRouteTable: network.applicationRouteTableId ?? null,
    reusedGatewayEndpoints: Object.fromEntries(Object.entries(gatewayEndpoints).filter(([, row]) => row.mode === 'reuse')
      .map(([service, row]) => [service, row.id])) } }
}

export async function checkTargetPrerequisites(request, target, stack, { selected, verifyOwnedNetwork } = {}) {
  const { scope, roles, edge, rds, repository } = target
  const checks = {
    coordination: () => describeTargetCoordination(request, scope, target.coordinationTableId),
    network: () => targetNetwork(request, target, stack, { verifyOwnedNetwork }),
    certificate: async () => {
      const { Certificate: cert } = await request('acm', 'describe-certificate', { CertificateArn: edge.certificateArn })
      const names = [cert?.DomainName, ...(cert?.SubjectAlternativeNames ?? [])].map(n)
      requireState(cert?.CertificateArn === edge.certificateArn && cert.Status === 'ISSUED' && Date.parse(cert.NotAfter) > Date.now() &&
        names.some(name => name === edge.domain || name === '*.' + edge.domain.split('.').slice(1).join('.')) &&
        names.includes('*.' + edge.tenantDomain), 'CERTIFICATE_DOMAIN_COVERAGE')
      return cert.CertificateArn
    },
    hostedZone: async () => {
      const { HostedZone: zone } = await request('route53', 'get-hosted-zone', { Id: edge.hostedZoneId })
      requireState(zone?.Id?.replace(/^\/hostedzone\//, '') === edge.hostedZoneId && n(zone.Name) === edge.zoneName &&
        zone.Config?.PrivateZone === false, 'HOSTED_ZONE_MISMATCH')
      return { id: edge.hostedZoneId, name: edge.zoneName }
    },
    kms: async () => {
      const key = await readRdsEncryptionKey(request, scope, rds, { allowAbsent: !stack?.bindings.FirstOpenPostgresDatabase })
      // The AWS-managed alias may first bind a physical key during the
      // approved RDS create. Its binding is independently checked above.
      return rds.kmsMode === 'aws-managed-default' && !rds.kmsKeyArn ?
        'alias/aws/rds (native default)' : key?.Arn ?? 'alias/aws/rds (native default on first creation)'
    },
    repository: async () => {
      const arn = regional(scope, 'ecr', 'repository/' + repository)
      const { repositories } = await request('ecr', 'describe-repositories', { registryId: scope.account, repositoryNames: [repository] })
      const repo = only(repositories)
      requireState(repo?.registryId === scope.account && repo.repositoryName === repository && repo.repositoryArn === arn, 'ECR_REPOSITORY_MISMATCH')
      return arn
    },
    databaseIdentifier: async () => {
      const { DBInstances } = await request('rds', 'describe-db-instances', { DBInstanceIdentifier: rds.identifier }).catch(error => {
        if (['DBInstanceNotFound', 'DBInstanceNotFoundFault'].includes(error.providerCode)) return { DBInstances: [] }
        throw error
      })
      requireState(Array.isArray(DBInstances) && DBInstances.length <= 1 && (DBInstances.length === 0 ||
        (stack?.bindings.FirstOpenPostgresDatabase?.physicalId === rds.identifier && DBInstances[0].DBInstanceIdentifier === rds.identifier)),
      'RDS_IDENTIFIER_ALREADY_IN_USE')
      if (DBInstances.length) {
        requireState(DBInstances[0].StorageEncrypted === true && Boolean(DBInstances[0].KmsKeyId), 'RDS_STORAGE_ENCRYPTION_MISMATCH')
        await readRdsEncryptionKey(request, scope, rds, { actualArn: DBInstances[0].KmsKeyId })
      }
      return rds.identifier
    },
    dnsRecord: async () => {
      const response = await request('route53', 'list-resource-record-sets', { HostedZoneId: edge.hostedZoneId,
        StartRecordName: edge.domain + '.', MaxItems: '100' })
      const exact = response.ResourceRecordSets?.filter(row => n(row.Name) === edge.domain && ['A', 'CNAME'].includes(row.Type))
      requireState(exact && (!response.IsTruncated || n(response.NextRecordName) !== edge.domain) &&
        (stack?.bindings.FirstOpenSharedWebDns ? exact.length === 1 && exact[0].Type === 'A' && !exact[0].SetIdentifier &&
          n(exact[0].AliasTarget?.DNSName) === n(stack.outputs.FirstOpenSharedAlbDnsName) &&
          exact[0].AliasTarget?.HostedZoneId === stack.outputs.FirstOpenSharedAlbCanonicalHostedZoneId : exact.length === 0),
      'WEB_DNS_OWNERSHIP')
      return edge.domain
    },
    engine: async () => {
      const { DBEngineVersions } = await request('rds', 'describe-db-engine-versions', { Engine: 'postgres', EngineVersion: '16.14' })
      const engine = only(DBEngineVersions)
      requireState(engine?.Engine === 'postgres' && engine.EngineVersion === '16.14' && engine.Status === 'available', 'POSTGRES_16_14_UNAVAILABLE')
      return engine.EngineVersion
    },
    ...Object.fromEntries(Object.entries(roles).map(([id, arn]) => [id + 'Role', async () => {
      const { Role: role } = await request('iam', 'get-role', { RoleName: arn.split('/').at(-1) })
      requireState(role?.Arn === arn && role.RoleId, 'EXECUTION_ROLE_SCOPE_MISMATCH')
      const trust = role.AssumeRolePolicyDocument === undefined ? null : inspectFoundationRoleTrust(role.AssumeRolePolicyDocument, target, id)
      requireState(!trust || trust.compatible, 'EXECUTION_ROLE_TRUST_MISMATCH')
      return { arn, id: role.RoleId, ...(trust && { trustSha256: trust.sha256 }) }
    }])),
  }
  const names = selected ?? Object.keys(checks)
  const results = await Promise.allSettled(names.map(id => checks[id]()))
  const verified = {}
  const blockers = []
  names.forEach((id, index) => {
    const result = results[index]
    if (result.status === 'fulfilled') verified[id] = result.value
    else blockers.push({ id, code: errorCode(result.reason), ...(result.reason.awsDiagnostic && { aws: result.reason.awsDiagnostic }) })
  })
  blockers.push(...(verified.network?.blockers ?? []))
  return { verified, blockers }
}

export async function checkSharedDeletionResources(request, target, platformStack, preparedExclusive = []) {
  const { vpcId, internetGatewayId, applicationRouteTableId, gatewayEndpoints } = target.network
  const preparedNetwork = preparedExclusive.includes('vpc') && preparedExclusive.includes('internetGateway') &&
    !applicationRouteTableId && Object.keys(gatewayEndpoints ?? {}).length === 0
  const selected = ['coordination', 'network', 'certificate', 'hostedZone', 'kms', 'repository',
    ...Object.keys(target.roles).map(key => key + 'Role')].filter(key => !preparedExclusive.includes(key) &&
      (key !== 'network' || platformStack || !preparedNetwork))
  const { verified, blockers } = await checkTargetPrerequisites(request, target, platformStack, { selected, verifyOwnedNetwork: false })
  const gatewayBlockers = verified.network?.blockers ?? []
  const otherBlocker = blockers.find(blocker => !gatewayBlockers.includes(blocker))
  requireState(!otherBlocker, 'SHARED_RESOURCES_READBACK_UNCONFIRMED_' + (otherBlocker?.code ?? 'UNKNOWN'))
  const legacyTrust = target.edge.trustStoreArn && !preparedExclusive.includes('trustStore')
    ? { historicalTrustStore: { arn: target.edge.trustStoreArn, disposition: 'RETAIN_UNLESS_EXCLUSIVE_RECEIPT_PROVEN' } } : {}
  const { network, ...retained } = verified
  // Exact prepared-network ownership and deletion are verified separately. Its IDs need not survive stack deletion.
  const networkOwnership = preparedNetwork ? { preparedExclusive: { vpcId, internetGatewayId } } : network.ownership
  return { retainedShared: { ...retained, network: networkOwnership, ...legacyTrust }, gatewayBlockers }
}

export async function checkTargetWebRole(request, target, pins, image) {
  const { scope } = target
  const { region } = scope
  const entry = (ContextKeyName, value) => ({ ContextKeyName, ContextKeyValues: [value], ContextKeyType: 'string' })
  const regionContext = entry('aws:RequestedRegion', region)
  const simulate = async (ResourceArns, ActionNames, contexts, code) => {
    const { EvaluationResults, IsTruncated } = await request('iam', 'simulate-principal-policy', {
      PolicySourceArn: target.roles.webExecution, ResourceArns, ActionNames, ContextEntries: [regionContext, ...contexts],
    })
    requireState(!IsTruncated && EvaluationResults?.length === ActionNames.length && ActionNames.every(action =>
      EvaluationResults.some(row => row.EvalActionName === action && row.EvalResourceName === ResourceArns[0] &&
        row.EvalDecision === 'allowed' && !row.MissingContextValues?.length &&
        row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false &&
        row.OrganizationsDecisionDetail?.AllowedByOrganizations !== false)), code)
  }
  await Promise.all([
    simulate(['*'], ['ecr:GetAuthorizationToken'], [], 'WEB_ECR_TOKEN_PERMISSION'),
    simulate([regional(scope, 'ecr', 'repository/' + target.repository)],
      ['ecr:BatchCheckLayerAvailability', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchGetImage'], [], 'WEB_ECR_PULL_PERMISSION'),
    ...pins.flatMap(pin => [
      simulate([pin.arn], ['secretsmanager:GetSecretValue'], [entry('secretsmanager:VersionId', pin.versionId)], 'WEB_SECRET_VERSION_PERMISSION'),
      ...(pin.kmsKeyArn ? [simulate([pin.kmsKeyArn], ['kms:Decrypt'], [entry('kms:ViaService', `secretsmanager.${region}.amazonaws.com`),
        entry('kms:EncryptionContext:SecretARN', pin.arn)], 'WEB_KMS_PERMISSION')] : []),
    ]),
  ])
  return { roleArn: target.roles.webExecution, sha256: hash({ pins, image }) }
}

export async function checkLegacyStackPassRole(request, target, roleArns) {
  const principal = target.roles.platform
  if (!principal) return
  for (const arn of roleArns) {
    const { EvaluationResults, IsTruncated } = await request('iam', 'simulate-principal-policy', {
      PolicySourceArn: principal, ResourceArns: [arn], ActionNames: ['iam:PassRole'],
      ContextEntries: [{ ContextKeyName: 'iam:PassedToService', ContextKeyValues: ['ecs-tasks.amazonaws.com'], ContextKeyType: 'string' }],
    })
    const row = EvaluationResults?.[0]
    requireState(!IsTruncated && EvaluationResults?.length === 1 && row.EvalActionName === 'iam:PassRole' &&
      row.EvalResourceName === arn && row.EvalDecision === 'allowed' && !row.MissingContextValues?.length &&
      row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false &&
      row.OrganizationsDecisionDetail?.AllowedByOrganizations !== false, 'LEGACY_STACK_WEB_PASS_ROLE')
  }
}
