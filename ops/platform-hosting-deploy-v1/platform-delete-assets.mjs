import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'
import { matchesManagedInterfaceIdentity } from './platform-delete-prepared-network.mjs'

const absent = () => ({ state: 'absent' })
const present = (details = {}) => ({ state: 'present', ...details })
const pending = (details = {}) => ({ state: 'pending', ...details })
const badRead = () => ({ state: 'unknown', code: 'ASSET_PHYSICAL_BINDING_MISMATCH' })

function typedAbsent(code, ...accepted) {
  return accepted.includes(code) || accepted.some(value => code === value + 'Exception')
}

function arnPrefix(scope, item, service) {
  return 'arn:' + scope.partition + ':' + service + ':' + item.region + ':' + scope.account + ':'
}

function safeName(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_./=+@,-]{0,254}$/.test(value)
}

async function pages(read, initial, marker) {
  const results = []
  const seen = new Set()
  let input = initial
  for (;;) {
    const response = await read(input)
    results.push(response)
    const next = marker(response)
    if (!next) return results
    const key = hash(next)
    requireState(!seen.has(key) && seen.size < 10000, 'ASSET_PAGINATION_UNCONFIRMED')
    seen.add(key)
    input = { ...initial, ...next }
  }
}

const token = (response, key = 'NextToken') => response[key] ? { [key]: response[key] } : null
const exact = (rows, key, id) => rows?.length === 1 && rows[0]?.[key] === id ? rows[0] : null
const taskIdentity = item => item.data?.clusterArn ?? item.data?.cluster
const repository = item => item.data?.repositoryName ?? item.data?.repository

const s3Listings = {
  'list-multipart-uploads': [['Uploads'], [['KeyMarker', 'NextKeyMarker'], ['UploadIdMarker', 'NextUploadIdMarker']]],
  'list-object-versions': [['Versions', 'DeleteMarkers'], [['KeyMarker', 'NextKeyMarker'], ['VersionIdMarker', 'NextVersionIdMarker']]],
  'list-objects-v2': [['Contents'], [['ContinuationToken', 'NextContinuationToken']]],
}
const s3RowIdentity = { Uploads: ['Key', 'UploadId'], Versions: ['Key', 'VersionId'],
  DeleteMarkers: ['Key', 'VersionId'], Contents: ['Key'] }
const nonemptyString = value => typeof value === 'string' && value.length > 0

async function listIamItems(read, action, input, collection) {
  const batches = await pages(params => read('iam', action, params), input, page => {
    requireState(Array.isArray(page[collection]) && (!page.IsTruncated || nonemptyString(page.Marker)),
      'IAM_DELETE_LIST_UNCONFIRMED')
    return page.IsTruncated ? { Marker: page.Marker } : null
  })
  return batches.flatMap(page => page[collection])
}

function iamPolicyVersions(versions, defaultId) {
  const ids = versions.map(row => row?.VersionId)
  requireState(ids.length >= 1 && ids.length <= 5 && new Set(ids).size === ids.length &&
    versions.every(row => /^v[1-9]\d*$/.test(row?.VersionId ?? '') && typeof row.IsDefaultVersion === 'boolean') &&
    versions.filter(row => row.IsDefaultVersion).length === 1 &&
    versions.find(row => row.IsDefaultVersion).VersionId === defaultId, 'IAM_POLICY_VERSIONS_UNCONFIRMED')
  return ids.filter(id => id !== defaultId).sort()
}

export async function readS3Pages(read, operation, input) {
  const [collections, markers] = s3Listings[operation]
  return pages(params => read('s3api', operation, params), input, page => {
    requireState(typeof page?.IsTruncated === 'boolean' &&
      collections.every(key => page[key] === undefined || Array.isArray(page[key]) &&
        page[key].every(row => s3RowIdentity[key].every(field => nonemptyString(row?.[field])))), 'S3_LISTING_UNCONFIRMED')
    if (!page.IsTruncated) return null
    requireState(markers.every(([, field]) => nonemptyString(page[field])),
      'S3_PAGINATION_UNCONFIRMED')
    return Object.fromEntries(markers.map(([key, field]) => [key, page[field]]))
  })
}

function s3Target(scope, item, kind) {
  const data = item.data ?? {}
  const bucket = data.bucket ?? data.bucketName ?? item.physicalId.replace(/^arn:aws:s3:::/, '')
  const owner = data.bucketOwnerAccount ?? scope.account
  const bucketAsset = kind === 's3-bucket' || kind === 's3-delete-policy-guard'
  requireState(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) &&
    (data.bucketRegion === undefined || /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(data.bucketRegion) &&
      (bucketAsset || data.bucketRegion === item.region)) &&
    (!bucketAsset || [bucket, 'arn:' + scope.partition + ':s3:::' + bucket].includes(item.physicalId)), 'S3_ASSET_SCOPE')
  requireState(/^\d{12}$/.test(owner) && (!bucketAsset || owner === scope.account), 'S3_ASSET_OWNER')
  if (!bucketAsset) {
    requireState(nonemptyString(data.key) && Buffer.byteLength(data.key) <= 1024,
      'S3_OBJECT_KEY_REQUIRED')
    if (kind === 's3-multipart-upload') {
      requireState(nonemptyString(data.uploadId), 'S3_UPLOAD_ID_REQUIRED')
    } else if (kind === 's3-delete-marker' || data.deleteMarker === true || data.versionId !== undefined) {
      requireState(nonemptyString(data.versionId), 'S3_OBJECT_VERSION_REQUIRED')
    }
  }
  return { Bucket: bucket, ExpectedBucketOwner: owner }
}

const s3DeleteActions = new Set(['s3:deleteobject', 's3:deleteobjectversion'])
const isS3DeleteAction = action => typeof action === 'string' && s3DeleteActions.has(action.toLowerCase())

function reduceBucketDeleteGuard(policy, bucketArn) {
  requireState(Array.isArray(policy?.Statement), 'S3_BUCKET_POLICY_INVALID')
  const rows = policy.Statement
  if (!rows.some(row => row?.Effect === 'Deny' && [row.Action].flat().some(isS3DeleteAction))) return null
  requireState(rows.every(row => row?.Effect === 'Deny' && row.NotAction === undefined && row.NotResource === undefined &&
    [row.Action].flat().length > 0 && [row.Action].flat().every(nonemptyString) &&
    [row.Resource].flat().length > 0 && [row.Resource].flat().every(resource =>
      typeof resource === 'string' && (resource === bucketArn || resource.startsWith(bucketArn + '/')))),
  'S3_BUCKET_POLICY_SCOPE_CHANGED')
  const Statement = rows.flatMap(row => {
    const actions = [row.Action].flat()
    const remaining = actions.filter(action => !isS3DeleteAction(action))
    if (remaining.length === actions.length) return [row]
    return remaining.length ? [{ ...row, Action: remaining }] : []
  })
  requireState(Statement.length > 0, 'S3_BUCKET_POLICY_WOULD_BE_EMPTY')
  return { ...policy, Statement }
}

export function planBucketDeleteGuard(policy, bucketArn) {
  const reduced = reduceBucketDeleteGuard(policy, bucketArn)
  return reduced && { policySha256: hash(policy), reducedPolicySha256: hash(reduced) }
}

function parseBucketPolicy(result) {
  requireState(typeof result?.Policy === 'string', 'S3_BUCKET_POLICY_INVALID')
  try { return JSON.parse(result.Policy) }
  catch { throw new Error('S3_BUCKET_POLICY_INVALID') }
}

function secretDeleteDisposition(item) {
  const { forceDeleteWithoutRecovery, recoveryWindowDays } = item.data ?? {}
  if (forceDeleteWithoutRecovery === true || (forceDeleteWithoutRecovery === undefined && recoveryWindowDays === undefined)) {
    requireState(recoveryWindowDays === undefined && item.ownership === 'exclusive', 'SECRET_PURGE_NOT_EXCLUSIVE')
    return { ForceDeleteWithoutRecovery: true }
  }
  requireState((forceDeleteWithoutRecovery === undefined || forceDeleteWithoutRecovery === false) &&
    Number.isInteger(recoveryWindowDays) && recoveryWindowDays >= 7 && recoveryWindowDays <= 30,
  'RECOVERY_WINDOW_NOT_APPROVED')
  return { RecoveryWindowInDays: recoveryWindowDays }
}

function keyDeletionWindow(item) {
  const days = item.data?.recoveryWindowDays ?? 7
  requireState(Number.isInteger(days) && days >= 7 && days <= 30, 'RECOVERY_WINDOW_NOT_APPROVED')
  return days
}

const elb = {
  'load-balancer': ['load-balancers', 'LoadBalancerArns', 'LoadBalancers', 'LoadBalancerArn', 'LoadBalancerNotFound'],
  listener: ['listeners', 'ListenerArns', 'Listeners', 'ListenerArn', 'ListenerNotFound'],
  'listener-rule': ['rules', 'RuleArns', 'Rules', 'RuleArn', 'RuleNotFound'],
  'target-group': ['target-groups', 'TargetGroupArns', 'TargetGroups', 'TargetGroupArn', 'TargetGroupNotFound'],
  'trust-store': ['trust-stores', 'TrustStoreArns', 'TrustStores', 'TrustStoreArn', 'TrustStoreNotFound'],
}
const gatewayV2 = {
  'apigatewayv2-api': ['api', 'ApiId'],
  'apigatewayv2-vpc-link': ['vpc-link', 'VpcLinkId'],
  'apigatewayv2-domain': ['domain-name', 'DomainName'],
}
const simple = {
  'security-group': ['ec2', 'describe-security-groups', 'GroupIds', 'SecurityGroups', 'GroupId', 'InvalidGroup.NotFound', 'delete-security-group', 'GroupId'],
  subnet: ['ec2', 'describe-subnets', 'SubnetIds', 'Subnets', 'SubnetId', 'InvalidSubnetID.NotFound', 'delete-subnet', 'SubnetId'],
  'route-table': ['ec2', 'describe-route-tables', 'RouteTableIds', 'RouteTables', 'RouteTableId', 'InvalidRouteTableID.NotFound', 'delete-route-table', 'RouteTableId'],
  vpc: ['ec2', 'describe-vpcs', 'VpcIds', 'Vpcs', 'VpcId', 'InvalidVpcID.NotFound', 'delete-vpc', 'VpcId'],
  'internet-gateway': ['ec2', 'describe-internet-gateways', 'InternetGatewayIds', 'InternetGateways', 'InternetGatewayId', 'InvalidInternetGatewayID.NotFound', 'delete-internet-gateway', 'InternetGatewayId'],
  'nat-gateway': ['ec2', 'describe-nat-gateways', 'NatGatewayIds', 'NatGateways', 'NatGatewayId', 'NatGatewayNotFound', 'delete-nat-gateway', 'NatGatewayId'],
  'vpc-endpoint': ['ec2', 'describe-vpc-endpoints', 'VpcEndpointIds', 'VpcEndpoints', 'VpcEndpointId', 'InvalidVpcEndpointId.NotFound', 'delete-vpc-endpoints', 'VpcEndpointIds'],
  'vpc-peering': ['ec2', 'describe-vpc-peering-connections', 'VpcPeeringConnectionIds', 'VpcPeeringConnections', 'VpcPeeringConnectionId', 'InvalidVpcPeeringConnectionID.NotFound', 'delete-vpc-peering-connection', 'VpcPeeringConnectionId'],
  'elastic-ip': ['ec2', 'describe-addresses', 'AllocationIds', 'Addresses', 'AllocationId', 'InvalidAllocationID.NotFound', 'release-address', 'AllocationId'],
  'network-acl': ['ec2', 'describe-network-acls', 'NetworkAclIds', 'NetworkAcls', 'NetworkAclId', 'InvalidNetworkAclID.NotFound', 'delete-network-acl', 'NetworkAclId'],
  'network-interface': ['ec2', 'describe-network-interfaces', 'NetworkInterfaceIds', 'NetworkInterfaces', 'NetworkInterfaceId', 'InvalidNetworkInterfaceID.NotFound', 'delete-network-interface', 'NetworkInterfaceId'],
  'ec2-key-pair': ['ec2', 'describe-key-pairs', 'KeyPairIds', 'KeyPairs', 'KeyPairId', 'InvalidKeyPair.NotFound', 'delete-key-pair', 'KeyPairId'],
}
const aliases = {
  'route53-record': 'dns-record', 'route53-zone': 'dns-zone', 'hosted-zone': 'dns-zone',
  'secretsmanager-secret': 'secret', 'ec2-security-group': 'security-group', 'ecs-task-def': 'ecs-task-definition',
  'elbv2-load-balancer': 'load-balancer', 'alb': 'load-balancer', 'eip': 'elastic-ip', 'ddb-backup': 'dynamodb-backup',
  bucket: 's3-bucket', 'bucket-object': 's3-object-version', 'bucket-upload': 's3-multipart-upload',
  distribution: 'cloudfront-distribution', certificate: 'acm-certificate',
  'event-source-mapping': 'lambda-event-source-mapping', 'ddb-table': 'dynamodb-table', 'log-group': 'logs-group',
  'ddb-record': 'dynamodb-record',
  'route-association': 'route-table-association', 'security-group-ingress': 'security-group-rule', 'security-group-egress': 'security-group-rule',
}
const implemented = new Set([
  ...Object.keys(elb), ...Object.keys(simple), ...Object.keys(gatewayV2), 'ecs-service', 'ecs-task-definition', 'ecs-cluster', 'ecs-task',
  'secret', 'kms-key', 'ecr-image', 'ecr-repository', 's3-object-version', 's3-delete-marker', 's3-multipart-upload',
  's3-bucket', 's3-delete-policy-guard', 'dns-record', 'dns-zone', 'registered-domain', 'iam-role', 'iam-role-policy', 'iam-managed-role-policy',
  'iam-policy', 'acm-certificate', 'logs-group', 'dynamodb-table', 'dynamodb-backup', 'lambda-function',
  'lambda-event-source-mapping', 'event-rule', 'event-target', 'rds-subnet-group', 'rds-parameter-group',
  'backup-recovery-point', 'backup-vault', 'security-group-rule', 'route-table-association', 'cloudfront-distribution', 'route',
  'origin-access-control', 'cloudfront-function',
  'oidc-provider', 'schedule', 'scheduler-group', 'dynamodb-record', 'aws-budget',
])

const associations = new Set([
  'dns-record', 's3-object-version', 's3-delete-marker', 's3-multipart-upload', 'ecr-image',
  'iam-role-policy', 'iam-managed-role-policy', 'event-target',
  'security-group-rule', 'route-table-association', 'route', 'dynamodb-record',
])

export function supportsDeleteAsset(kind, action) {
  const type = aliases[kind] ?? kind
  return implemented.has(type) && (action === undefined || action === 'delete' || action === 'detach' && associations.has(type))
}

export function createPlatformDeleteAssets({ scope, request }) {
  const call = (item, service, operation, input) => {
    const itemRegion = service === 'budgets' ? 'us-east-1' : item.region === 'global' ? scope.region : item.region
    const bucketRegion = service === 's3api' ? item.data?.bucketRegion : undefined
    return request(service, operation, input, bucketRegion ?? itemRegion)
  }
  const domains = (operation, input) => request('route53domains', operation, input, 'us-east-1')
  const nextDomainPage = result => {
    requireState(result.NextPageMarker === undefined || nonemptyString(result.NextPageMarker), 'DOMAIN_PAGINATION_UNCONFIRMED')
    return result.NextPageMarker ? { Marker: result.NextPageMarker } : null
  }

  async function readIamRetirement(item, observedAt) {
    const { kind, physicalId: arn, data = {} } = item
    const isRole = kind === 'iam-role'
    const kindPrefix = 'arn:' + scope.partition + ':iam::' + scope.account + ':' + (isRole ? 'role/' : 'policy/')
    requireState((isRole || kind === 'iam-policy') && arn.startsWith(kindPrefix) &&
      safeName(arn.slice(kindPrefix.length)) && !arn.startsWith(kindPrefix + 'aws-service-role/'), 'IAM_DELETE_SCOPE')
    const read = (service, action, input) => call(item, service, action, input)
    const input = isRole ? { RoleName: arn.split('/').at(-1) } : { PolicyArn: arn }
    requireState(!isRole || (data.roleName === undefined || data.roleName === input.RoleName) &&
      (data.roleArn === undefined || data.roleArn === arn), 'IAM_DELETE_SCOPE')
    let row
    try {
      const response = await read('iam', isRole ? 'get-role' : 'get-policy', input)
      row = isRole ? response.Role : response.Policy
    } catch (error) {
      if (typedAbsent(error.providerCode, 'NoSuchEntity')) return { item, observation: absent() }
      throw error
    }
    const idKey = isRole ? 'roleId' : 'policyId'
    const immutableId = isRole ? row?.RoleId : row?.PolicyId
    const createdAt = Date.parse(row?.CreateDate)
    const snapshotTime = Date.parse(observedAt)
    requireState(row?.Arn === arn && nonemptyString(immutableId) &&
      (data[idKey] || data.createdAt || Number.isFinite(snapshotTime)) &&
      (data[idKey] === undefined || data[idKey] === immutableId) &&
      (data.createdAt === undefined || Date.parse(data.createdAt) === createdAt) &&
      (!Number.isFinite(snapshotTime) || Number.isFinite(createdAt) && createdAt <= snapshotTime), 'IAM_DELETE_IDENTITY_CHANGED')

    let observation
    let children
    let signature
    if (isRole) {
      const trust = row.AssumeRolePolicyDocument
      const statements = [trust?.Statement].flat()
      requireState(row.RoleName === input.RoleName && statements.every(statement => statement?.Effect), 'IAM_ROLE_TRUST_UNCONFIRMED')
      const principals = statements.filter(statement => statement.Effect === 'Allow').map(statement => statement.Principal)
      const servicePrincipals = [...new Set(principals.flatMap(principal => [principal?.Service].flat().filter(nonemptyString)))].sort()
      const [names, managed, profiles] = await Promise.all([
        listIamItems(read, 'list-role-policies', input, 'PolicyNames'),
        listIamItems(read, 'list-attached-role-policies', input, 'AttachedPolicies'),
        listIamItems(read, 'list-instance-profiles-for-role', input, 'InstanceProfiles'),
      ])
      requireState(names.every(name => typeof name === 'string' && /^[a-zA-Z0-9+=,.@_-]{1,128}$/.test(name)) &&
        new Set(names).size === names.length, 'IAM_ROLE_INLINE_POLICIES_UNCONFIRMED')
      requireState(managed.length === 0 && profiles.length === 0, 'IAM_ROLE_HAS_EXTERNAL_ASSOCIATIONS')
      children = [...names].sort()
      const lastUsedAt = row.RoleLastUsed?.LastUsedDate ?? null
      const boundary = row.PermissionsBoundary?.PermissionsBoundaryArn ?? null
      signature = hash({ trust, lastUsedAt, boundary })
      observation = present({ inlinePolicies: children, lastUsedAt, servicePrincipals, boundary,
        hasOtherPrincipals: principals.some(principal => !principal || typeof principal !== 'object' ||
          Object.keys(principal).some(key => key !== 'Service') || ![principal.Service].flat().every(nonemptyString)) })
    } else {
      requireState(row.AttachmentCount === 0 && row.PermissionsBoundaryUsageCount === 0, 'IAM_POLICY_STILL_REFERENCED')
      children = iamPolicyVersions(await listIamItems(read, 'list-policy-versions', input, 'Versions'), row.DefaultVersionId)
      signature = hash({ defaultVersion: row.DefaultVersionId })
      observation = present({ attachments: 0, boundaryUses: 0, nonDefaultVersions: children, defaultVersion: row.DefaultVersionId })
    }
    if (data.iamRetirement !== undefined) {
      requireState(data.iamRetirement?.signature === signature && Array.isArray(data.iamRetirement.children) &&
        children.every(child => data.iamRetirement.children.includes(child)), 'IAM_DELETE_CHILDREN_OR_IDENTITY_CHANGED')
    }
    return { observation, item: { ...item, data: { ...data, [idKey]: immutableId,
      ...(Number.isFinite(createdAt) && { createdAt: row.CreateDate }), iamRetirement: { children, signature } } } }
  }

  async function prepareIamAsset(item, { observedAt } = {}) {
    try { return await readIamRetirement(item, observedAt) }
    catch (error) { return { item, observation: { state: 'unknown', code: errorCode(error) } } }
  }

  async function readGatewayV2(item, kind, read) {
    const [operation, key] = gatewayV2[kind]
    const id = item.physicalId
    const data = item.data ?? {}
    const domain = key === 'DomainName'
    const labels = id.replace(/^\*\./, '').split('.')
    const domainPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
    requireState(domain ? id.length <= 253 && labels.length > 1 && labels.every(label => domainPattern.test(label)) :
      /^[a-z0-9]{5,32}$/.test(id), 'APIGATEWAY_V2_SCOPE')
    const input = { [key]: id }
    let row
    try { row = await read('apigatewayv2', 'get-' + operation, input) }
    catch (error) {
      if (typedAbsent(error.providerCode, 'NotFound')) return absent()
      throw error
    }
    if (row?.[key] !== id || data.name !== undefined && row.Name !== data.name || data.createdAt !== undefined &&
      Date.parse(row.CreatedDate) !== Date.parse(data.createdAt)) return badRead()

    if (kind === 'apigatewayv2-api') {
      return ['HTTP', 'WEBSOCKET'].includes(row.ProtocolType) && (data.protocol === undefined || row.ProtocolType === data.protocol)
        ? present({ protocol: row.ProtocolType }) : badRead()
    }
    if (kind === 'apigatewayv2-vpc-link') {
      const matches = (expected, actual) => expected === undefined || Array.isArray(expected) && Array.isArray(actual) &&
        hash([...actual].sort()) === hash([...expected].sort())
      if (!matches(data.securityGroupIds, row.SecurityGroupIds) || !matches(data.subnetIds, row.SubnetIds)) return badRead()
      if (['DELETING', 'PENDING'].includes(row.VpcLinkStatus)) return pending({ lifecycle: row.VpcLinkStatus })
      return ['AVAILABLE', 'INACTIVE', 'FAILED'].includes(row.VpcLinkStatus) ? present({ lifecycle: row.VpcLinkStatus }) : badRead()
    }

    const config = row.DomainNameConfigurations?.length === 1 ? row.DomainNameConfigurations[0] : null
    if (!config || (!data.regionalDomainName && !data.certificateArn) ||
      (data.regionalDomainName && config.ApiGatewayDomainName !== data.regionalDomainName) ||
      (data.certificateArn && config.CertificateArn !== data.certificateArn)) return badRead()
    if (config.DomainNameStatus === 'UPDATING') return pending({ lifecycle: config.DomainNameStatus })
    requireState(row.RoutingMode === undefined || row.RoutingMode === 'API_MAPPING_ONLY', 'APIGATEWAY_DOMAIN_ROUTING_RULES_UNREVIEWED')
    const mappingPages = await pages(params => read('apigatewayv2', 'get-api-mappings', params), input, page => token(page))
    requireState(mappingPages.every(page => Array.isArray(page.Items)), 'APIGATEWAY_DOMAIN_MAPPINGS_UNCONFIRMED')
    let basePathPages = []
    try { basePathPages = await pages(params => read('apigateway', 'get-base-path-mappings', params), input,
      page => page.position ? { position: page.position } : null) }
    catch (error) {
      if (!typedAbsent(error.providerCode, 'NotFound')) throw error
    }
    requireState(basePathPages.every(page => Array.isArray(page.items)), 'APIGATEWAY_DOMAIN_MAPPINGS_UNCONFIRMED')
    const mappings = mappingPages.flatMap(page => page.Items).length + basePathPages.flatMap(page => page.items).length
    return present({ mappings, lifecycle: config.DomainNameStatus })
  }

  async function readAsset(item) {
    const kind = aliases[item.kind] ?? item.kind
    const id = item.physicalId
    const data = item.data ?? {}
    const read = (service, operation, input) => call(item, service, operation, input)
    if (Object.hasOwn(gatewayV2, kind)) return readGatewayV2(item, kind, read)
    if (['iam-role', 'iam-policy'].includes(kind) && data.iamRetirement !== undefined) {
      return (await readIamRetirement(item)).observation
    }
    if (Object.hasOwn(elb, kind)) {
      const [operation, inputKey, outputKey, identityKey, noSuch] = elb[kind]
      requireState(id.startsWith(arnPrefix(scope, item, 'elasticloadbalancing')), 'ELB_ARN_SCOPE')
      try {
        return exact((await read('elbv2', 'describe-' + operation, { [inputKey]: [id] }))[outputKey], identityKey, id) ? present() : badRead()
      } catch (error) {
        if (typedAbsent(error.providerCode, noSuch)) return absent()
        throw error
      }
    }
    if (Object.hasOwn(simple, kind)) {
      const [service, describe, inputKey, outputKey, identityKey, noSuch] = simple[kind]
      requireState(/^[a-z-]+-[a-f0-9]{8,24}$/.test(id), 'EC2_ID_SCOPE')
      const keyPair = kind === 'ec2-key-pair'
      requireState(!keyPair || /^key-[a-f0-9]{8,24}$/.test(id), 'EC2_KEY_PAIR_ID_SCOPE')
      try {
        const response = await read(service, describe, { [inputKey]: [id], ...(keyPair && { IncludePublicKey: false }) })
        const rows = response[outputKey]
        if (keyPair && Array.isArray(rows) && !rows.length && !response.NextToken) return absent()
        const row = exact(rows, identityKey, id)
        if (!row || (row.OwnerId && row.OwnerId !== scope.account) ||
          (keyPair && data.keyName !== undefined && row.KeyName !== data.keyName) ||
          (data.vpcId && (row.VpcId ?? row.Attachments?.[0]?.VpcId) !== data.vpcId)) return badRead()
        if (kind === 'network-interface' && data.providerRelease &&
          !matchesManagedInterfaceIdentity(row, data.providerRelease.identity)) return badRead()
        if (['deleted', 'rejected', 'expired'].includes(row.State?.Code ?? row.State)) return absent()
        if (['deleting'].includes(row.State?.Code ?? row.State)) return pending()
        return present({ associated: Boolean(row.AssociationId || row.Attachment || row.Attachments?.length),
          providerManaged: row.RequesterManaged === true })
      } catch (error) {
        if (typedAbsent(error.providerCode, noSuch) || keyPair && typedAbsent(error.providerCode, 'InvalidKeyPairID.NotFound')) return absent()
        throw error
      }
    }
    if (kind.startsWith('ecs-')) {
      const scopedId = kind === 'ecs-cluster' && !id.startsWith('arn:') ? data.clusterArn : id
      requireState(scopedId?.startsWith(arnPrefix(scope, item, 'ecs')) &&
        (kind !== 'ecs-cluster' || scopedId === id || scopedId.endsWith('/' + id)), 'ECS_ARN_SCOPE')
      const cluster = taskIdentity(item)
      if (['ecs-task', 'ecs-service'].includes(kind)) requireState(cluster?.startsWith(arnPrefix(scope, item, 'ecs') + 'cluster/'), 'ECS_CLUSTER_SCOPE')
      if (kind === 'ecs-service') {
        const result = await read('ecs', 'describe-services', { cluster, services: [id] })
        const row = exact(result.services, 'serviceArn', id)
        if (!row) {
          return !result.services?.length && result.failures?.length === 1 &&
            result.failures[0].arn === id && result.failures[0].reason === 'MISSING' ? absent() : badRead()
        }
        if (row.clusterArn !== cluster) return badRead()
        if (row.status === 'INACTIVE') return absent()
        if (row.status === 'DRAINING') return pending()
        return present({ desired: row.desiredCount, running: row.runningCount, pending: row.pendingCount })
      }
      if (kind === 'ecs-task') {
        const result = await read('ecs', 'describe-tasks', { cluster, tasks: [id] })
        const row = exact(result.tasks, 'taskArn', id)
        if (!row) return !result.tasks?.length && result.failures?.length === 1 &&
          result.failures[0].arn === id && result.failures[0].reason === 'MISSING' ? absent() : badRead()
        if (row.clusterArn !== cluster) return badRead()
        return row.lastStatus === 'STOPPED' ? absent() : row.desiredStatus === 'STOPPED' ? pending() : present()
      }
      if (kind === 'ecs-cluster') {
        const result = await read('ecs', 'describe-clusters', { clusters: [scopedId] })
        const row = exact(result.clusters, 'clusterArn', scopedId)
        if (!row) return !result.clusters?.length && result.failures?.length === 1 &&
          result.failures[0].arn === scopedId && result.failures[0].reason === 'MISSING' ? absent() : badRead()
        if (result.failures?.length) return badRead()
        if (row.status === 'INACTIVE') return absent()
        return present({ status: row.status, running: row.runningTasksCount, pending: row.pendingTasksCount,
          services: row.activeServicesCount, registered: row.registeredContainerInstancesCount })
      }
      if (kind === 'ecs-task-definition') {
        try {
          const result = await read('ecs', 'describe-task-definition', { taskDefinition: id })
          const row = result.taskDefinition
          if (row?.taskDefinitionArn !== id) return badRead()
          return row.status === 'DELETE_IN_PROGRESS' ? pending() : present({ lifecycle: row.status })
        } catch (error) {
          if (typedAbsent(error.providerCode, 'ResourceNotFound') ||
            (error.providerCode === 'ClientException' && error.providerDetail === 'Unable to describe task definition.')) {
            // ECS uses the same text for unusable identities. Confirm absence across
            // all lifecycle statuses by enumerating the exact family.
            const family = id.split('/').at(-1).split(':')[0]
            for (const status of ['ACTIVE', 'INACTIVE', 'DELETE_IN_PROGRESS']) {
              const sets = await pages(input => read('ecs', 'list-task-definitions', input),
                { familyPrefix: family, status }, response => token(response, 'nextToken'))
              if (sets.some(set => set.taskDefinitionArns?.includes(id))) return badRead()
            }
            return absent()
          }
          throw error
        }
      }
    }
    if (kind === 'secret' || kind === 'kms-key') {
      const kms = kind === 'kms-key'
      requireState(id.startsWith(arnPrefix(scope, item, kms ? 'kms' : 'secretsmanager') + (kms ? 'key/' : 'secret:')), 'KEY_OR_SECRET_ARN_SCOPE')
      try {
        if (kms) {
          const { KeyMetadata: row } = await read('kms', 'describe-key', { KeyId: id })
          if (row?.Arn !== id || row.KeyManager !== 'CUSTOMER') return badRead()
          if (['PendingDeletion', 'PendingReplicaDeletion'].includes(row.KeyState)) {
            return pending({ reconcileAfter: row.DeletionDate ?? null, lifecycle: row.KeyState })
          }
          return present({ lifecycle: row.KeyState,
            ...(item.action === 'delete' && { pendingWindowInDays: keyDeletionWindow(item) }) })
        }
        const row = await read('secretsmanager', 'describe-secret', { SecretId: id })
        if (row.ARN !== id) return badRead()
        if (row.DeletedDate) return pending({ reconcileAfter: row.DeletedDate })
        if (item.action === 'delete') {
          requireState(!row.OwningService, 'SERVICE_MANAGED_SECRET_REQUIRES_OWNER_RETIREMENT')
          requireState((!row.PrimaryRegion || row.PrimaryRegion === item.region) && !row.ReplicationStatus?.length,
            'SECRET_REPLICATION_REQUIRES_RETIREMENT')
          return present({ deletion: secretDeleteDisposition(item) })
        }
        return present()
      } catch (error) {
        if (typedAbsent(error.providerCode, kms ? 'NotFound' : 'ResourceNotFound')) return absent()
        throw error
      }
    }
    if (kind === 'ecr-image' || kind === 'ecr-repository') {
      const name = repository(item) ?? id.split('repository/').at(-1)
      const repoArn = arnPrefix(scope, item, 'ecr') + 'repository/' + name
      const repoMatches = id === repoArn || (id === name && data.repositoryArn === repoArn)
      requireState(safeName(name) && (kind === 'ecr-repository' ? repoMatches : /^sha256:[a-f0-9]{64}$/.test(data.imageDigest ?? id)), 'ECR_ASSET_SCOPE')
      try {
        const repo = await read('ecr', 'describe-repositories', { registryId: scope.account, repositoryNames: [name] })
        const repositoryRow = exact(repo.repositories, 'repositoryArn', repoArn)
        if (!repositoryRow || (data.createdAt && Date.parse(repositoryRow.createdAt) !== Date.parse(data.createdAt))) return badRead()
        if (kind === 'ecr-image') {
          const digest = data.imageDigest ?? id
          const result = await read('ecr', 'describe-images', { registryId: scope.account, repositoryName: name, imageIds: [{ imageDigest: digest }] })
          const found = exact(result.imageDetails, 'imageDigest', digest)
          return found?.registryId === scope.account && found.repositoryName === name ? present() : badRead()
        }
        const images = await read('ecr', 'list-images', { registryId: scope.account, repositoryName: name, maxResults: 1 })
        return present({ empty: !images.imageIds?.length && !images.nextToken })
      } catch (error) {
        if (typedAbsent(error.providerCode, 'RepositoryNotFound', 'ImageNotFound')) return absent()
        throw error
      }
    }
    if (kind === 's3-delete-policy-guard') {
      requireState(item.ownership === 'exclusive' && item.action === 'delete', 'S3_BUCKET_POLICY_REQUIRES_EXCLUSIVE_OWNERSHIP')
      const bound = s3Target(scope, item, kind)
      requireState(/^[a-f0-9]{64}$/.test(data.policySha256) && /^[a-f0-9]{64}$/.test(data.reducedPolicySha256) &&
        data.policySha256 !== data.reducedPolicySha256, 'S3_BUCKET_POLICY_DIGEST_REQUIRED')
      try {
        const policy = parseBucketPolicy(await read('s3api', 'get-bucket-policy', bound))
        const digest = hash(policy)
        if (digest === data.reducedPolicySha256) return absent()
        requireState(digest === data.policySha256, 'S3_BUCKET_POLICY_SCOPE_CHANGED')
        const reducedPolicy = reduceBucketDeleteGuard(policy, 'arn:' + scope.partition + ':s3:::' + bound.Bucket)
        requireState(reducedPolicy && hash(reducedPolicy) === data.reducedPolicySha256, 'S3_BUCKET_POLICY_SCOPE_CHANGED')
        return present({ reducedPolicy })
      } catch (error) {
        if (typedAbsent(error.providerCode, 'NoSuchBucket')) return absent()
        throw error
      }
    }
    if (kind === 's3-bucket' || kind.startsWith('s3-')) {
      const bound = s3Target(scope, item, kind)
      const input = { ...bound, ...(kind !== 's3-bucket' && { Prefix: data.key }) }
      try {
        if (kind === 's3-multipart-upload' || kind === 's3-bucket') {
          const sets = await readS3Pages(read, 'list-multipart-uploads', input)
          const uploads = sets.flatMap(page => page.Uploads ?? [])
          if (kind === 's3-multipart-upload') {
            const matches = uploads.filter(row => row.Key === data.key && row.UploadId === data.uploadId)
            if (!matches.length) return absent()
            return matches.length === 1 && (!data.initiated || data.initiated === matches[0].Initiated) ? present() : badRead()
          }
          if (uploads.length) return present({ empty: false })
        }
        if (kind === 's3-bucket') {
          const versions = await readS3Pages(read, 'list-object-versions', input)
          if (versions.some(page => page.Versions?.length || page.DeleteMarkers?.length)) return present({ empty: false })
          const current = await readS3Pages(read, 'list-objects-v2', input)
          return present({ empty: !current.some(page => page.Contents?.length) })
        }
        const isMarker = kind === 's3-delete-marker' || data.deleteMarker === true
        const nullVersion = data.versionId === undefined || data.versionId === 'null'
        const versioning = nullVersion ? await read('s3api', 'get-bucket-versioning', bound) : null
        requireState(!nullVersion || [undefined, 'Enabled', 'Suspended'].includes(versioning.Status), 'S3_VERSIONING_UNCONFIRMED')
        const unversioned = nullVersion && versioning.Status === undefined
        requireState((unversioned || data.versionId !== undefined) && !(isMarker && unversioned), 'S3_OBJECT_VERSIONING_CHANGED')
        let matches
        if (unversioned) {
          const listings = await readS3Pages(read, 'list-objects-v2', input)
          matches = listings.flatMap(page => page.Contents ?? []).filter(row => row.Key === data.key)
        } else {
          const listings = await readS3Pages(read, 'list-object-versions', input)
          matches = listings.flatMap(page => page[isMarker ? 'DeleteMarkers' : 'Versions'] ?? [])
            .filter(row => row.Key === data.key && row.VersionId === data.versionId)
        }
        if (!matches.length) return absent()
        if (isMarker && data.versionId === 'null' && item.ownership !== 'exclusive') {
          return { state: 'unknown', code: 'SHARED_S3_NULL_DELETE_MARKER_UNPINNABLE' }
        }
        return matches.length === 1 && (!data.etag || data.etag === matches[0].ETag) &&
          (data.size === undefined || data.size === matches[0].Size) &&
          (!data.lastModified || data.lastModified === matches[0].LastModified) ? present({ unversioned }) : badRead()
      } catch (error) {
        if (typedAbsent(error.providerCode, 'NoSuchBucket')) return absent()
        throw error
      }
    }
    if (kind === 'dns-record' || kind === 'dns-zone') {
      const HostedZoneId = data.hostedZoneId ?? data.zoneId ?? id.replace(/^\/hostedzone\//, '')
      requireState(/^Z[A-Z0-9]{5,}$/.test(HostedZoneId), 'DNS_ZONE_SCOPE')
      try {
        const zone = await read('route53', 'get-hosted-zone', { Id: HostedZoneId })
        if (zone.HostedZone?.Id !== '/hostedzone/' + HostedZoneId ||
          (data.zoneName && zone.HostedZone.Name !== data.zoneName)) return badRead()
        const records = (await pages(input => read('route53', 'list-resource-record-sets', input),
          { HostedZoneId }, page => {
            if (!page.IsTruncated) return null
            requireState(page.NextRecordName && page.NextRecordType, 'DNS_RECORD_PAGE_UNCONFIRMED')
            return { StartRecordName: page.NextRecordName, StartRecordType: page.NextRecordType,
              ...(page.NextRecordIdentifier && { StartRecordIdentifier: page.NextRecordIdentifier }) }
          })).flatMap(page => page.ResourceRecordSets ?? [])
        if (kind === 'dns-zone') return present({ empty: records.every(record => record.Name === zone.HostedZone.Name && ['SOA', 'NS'].includes(record.Type)) })
        const expected = data.resourceRecordSet ?? data.record ?? data.recordSet
        requireState(expected?.Name && expected?.Type, 'DNS_RECORD_SCOPE')
        const rows = records.filter(record => record.Name === expected.Name && record.Type === expected.Type &&
          record.SetIdentifier === expected.SetIdentifier)
        if (!rows.length) return { state: 'detached' }
        return rows.length === 1 && hash(rows[0]) === hash(expected) ? present() : badRead()
      } catch (error) {
        if (typedAbsent(error.providerCode, 'NoSuchHostedZone')) return absent()
        throw error
      }
    }
    return readAdditional(item, kind, read)
  }

  async function readAdditional(item, kind, read) {
    const id = item.physicalId
    const d = item.data ?? {}
    try {
      if (kind === 'registered-domain') {
        const DomainName = d.domainName ?? id
        requireState(nonemptyString(DomainName), 'DOMAIN_REGISTRATION_SCOPE')
        const labels = DomainName.split('.')
        requireState(id === DomainName && DomainName.length <= 253 && labels.length > 1 &&
          labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
          (nonemptyString(d.registryDomainId) || Number.isFinite(Date.parse(d.createdAt))), 'DOMAIN_REGISTRATION_SCOPE')
        const listings = await pages(input => domains('list-domains', input), {
          FilterConditions: [{ Name: 'DomainName', Operator: 'BEGINS_WITH', Values: [DomainName] }],
        }, nextDomainPage)
        requireState(listings.every(page => Array.isArray(page.Domains) && page.Domains.every(row => nonemptyString(row?.DomainName))),
          'DOMAIN_REGISTRATION_LIST_UNCONFIRMED')
        const matches = listings.flatMap(page => page.Domains).filter(row => row.DomainName === DomainName)
        if (!matches.length) return absent()
        const result = await domains('get-domain-detail', { DomainName })
        if (matches.length !== 1 || result.DomainName !== DomainName || typeof result.AutoRenew !== 'boolean' ||
          (d.registryDomainId && result.RegistryDomainId !== d.registryDomainId) ||
          (d.createdAt && Date.parse(result.CreationDate) !== Date.parse(d.createdAt))) return badRead()
        const active = ['SUBMITTED', 'IN_PROGRESS']
        const operations = await pages(input => domains('list-operations', input), { Status: active, Type: ['DELETE_DOMAIN'] }, nextDomainPage)
        requireState(operations.every(page => Array.isArray(page.Operations) &&
          page.Operations.every(row => nonemptyString(row?.DomainName) && nonemptyString(row?.OperationId) &&
            row.Type === 'DELETE_DOMAIN' && active.includes(row.Status))), 'DOMAIN_OPERATIONS_UNCONFIRMED')
        const pendingDeletes = operations.flatMap(page => page.Operations)
          .filter(row => row.DomainName === DomainName)
        if (pendingDeletes.length === 1) return pending({ operationId: pendingDeletes[0].OperationId })
        return pendingDeletes.length ? badRead() : present({ autoRenew: result.AutoRenew, expiresAt: result.ExpirationDate ?? null })
      }
      if (kind === 'iam-role' || kind === 'iam-role-policy' || kind === 'iam-managed-role-policy') {
        const RoleName = d.roleName ?? id.split('/').at(-1)
        const roleArn = d.roleArn ?? id
        requireState(safeName(RoleName) && roleArn.startsWith('arn:aws:iam::' + scope.account + ':role/') && d.roleId, 'IAM_ROLE_SCOPE')
        const { Role } = await read('iam', 'get-role', { RoleName })
        if (Role?.Arn !== roleArn || Role.RoleId !== d.roleId) return badRead()
        if (kind === 'iam-role') return present()
        if (kind === 'iam-role-policy') {
          const policy = await read('iam', 'get-role-policy', { RoleName, PolicyName: d.policyName })
          return policy.PolicyName === d.policyName && policy.RoleName === RoleName &&
            (!d.policySha256 || hash(policy.PolicyDocument) === d.policySha256) ? present() : badRead()
        }
        const listed = await pages(params => read('iam', 'list-attached-role-policies', params), { RoleName },
          response => response.IsTruncated ? { Marker: response.Marker } : null)
        return listed.some(result => result.AttachedPolicies?.some(policy => policy.PolicyArn === d.policyArn))
          ? present() : { state: 'detached' }
      }
      if (kind === 'iam-policy') {
        requireState(id.startsWith('arn:aws:iam::' + scope.account + ':policy/') && d.policyId, 'IAM_POLICY_SCOPE')
        const { Policy } = await read('iam', 'get-policy', { PolicyArn: id })
        return Policy?.Arn === id && Policy.PolicyId === d.policyId ? present({ attachments: Policy.AttachmentCount }) : badRead()
      }
      if (kind === 'aws-budget') {
        requireState(item.region === 'global' && /^[^:\x00-\x1f\x7f]{1,100}$/.test(id) &&
          typeof d.budgetType === 'string' && typeof d.timeUnit === 'string' &&
          /^\d+(\.\d+)?$/.test(d.amount ?? '') && /^[A-Z]{3}$/.test(d.currency ?? ''), 'AWS_BUDGET_SCOPE')
        const { Budget } = await read('budgets', 'describe-budget', { AccountId: scope.account, BudgetName: id })
        return Budget?.BudgetName === id && Budget.BudgetType === d.budgetType && Budget.TimeUnit === d.timeUnit &&
          Budget.BudgetLimit?.Amount === d.amount && Budget.BudgetLimit?.Unit === d.currency ? present() : badRead()
      }
      if (kind === 'acm-certificate') {
        requireState(id.startsWith(arnPrefix(scope, item, 'acm') + 'certificate/'), 'ACM_ARN_SCOPE')
        const { Certificate } = await read('acm', 'describe-certificate', { CertificateArn: id })
        return Certificate?.CertificateArn === id ? present({ references: Certificate.InUseBy ?? [] }) : badRead()
      }
      if (kind === 'logs-group') {
        const name = d.logGroupName ?? id
        const sets = await pages(input => read('logs', 'describe-log-groups', input), { logGroupNamePrefix: name }, p => token(p, 'nextToken'))
        const rows = sets.flatMap(p => p.logGroups ?? []).filter(row => row.logGroupName === name)
        if (!rows.length) return absent()
        return rows.length === 1 && (!d.creationTime || rows[0].creationTime === d.creationTime) &&
          (id === name || [rows[0].arn, rows[0].logGroupArn].includes(id)) ? present() : badRead()
      }
      if (kind === 'dynamodb-table') {
        const TableName = d.tableName ?? id.split('/').at(-1)
        const { Table } = await read('dynamodb', 'describe-table', { TableName })
        if (Table?.TableArn !== (d.tableArn ?? id) || !d.tableId || Table.TableId !== d.tableId) return badRead()
        return Table.TableStatus === 'DELETING' ? pending() : present({ protections: Table.DeletionProtectionEnabled === true })
      }
      if (kind === 'dynamodb-record') {
        const { tableName, tableArn, tableId, key, ownerAttribute, ownerValue } = d
        const fields = Object.entries(key ?? {})
        const name = /^[A-Za-z0-9_.-]{1,255}$/
        requireState(/^[A-Za-z0-9_.-]{3,255}$/.test(tableName ?? '') && tableName !== scope.coordinationTable &&
          tableArn === arnPrefix(scope, item, 'dynamodb') + 'table/' + tableName && typeof tableId === 'string' &&
          typeof ownerAttribute === 'string' && name.test(ownerAttribute) && typeof ownerValue === 'string' && ownerValue.length > 0 &&
          fields.length >= 1 && fields.length <= 2 && fields.every(([field, value]) => name.test(field) &&
            Object.keys(value).length === 1 && typeof value.S === 'string' && value.S.length > 0),
        'DYNAMODB_RECORD_SCOPE')
        const { Table } = await read('dynamodb', 'describe-table', { TableName: tableName })
        if (Table?.TableArn !== tableArn || Table.TableId !== tableId ||
          hash(Table.KeySchema?.map(field => field.AttributeName).sort() ?? null) !== hash(fields.map(([field]) => field).sort())) return badRead()
        const result = await read('dynamodb', 'get-item', { TableName: tableName, Key: key, ConsistentRead: true,
          ProjectionExpression: '#ownership', ExpressionAttributeNames: { '#ownership': ownerAttribute } })
        if (!result.Item) return { state: 'detached' }
        return result.Item[ownerAttribute]?.S === ownerValue ? present() : badRead()
      }
      if (kind === 'dynamodb-backup') {
        requireState(id.startsWith(arnPrefix(scope, item, 'dynamodb') + 'table/') && id.includes('/backup/'), 'DYNAMODB_BACKUP_SCOPE')
        const { BackupDescription: row } = await read('dynamodb', 'describe-backup', { BackupArn: id })
        if (row?.BackupDetails?.BackupArn !== id || (d.tableId && row.SourceTableDetails?.TableId !== d.tableId) ||
          (d.tableArn && row.SourceTableDetails?.TableArn !== d.tableArn)) return badRead()
        return row.BackupDetails.BackupStatus === 'DELETED' ? absent() : present()
      }
      if (kind === 'lambda-function') {
        const arn = d.functionArn ?? id
        requireState(arn.startsWith(arnPrefix(scope, item, 'lambda') + 'function:') &&
          (arn === id || arn.endsWith(':' + id)), 'LAMBDA_ARN_SCOPE')
        const row = await read('lambda', 'get-function-configuration', { FunctionName: arn })
        return row.FunctionArn === arn && (!d.revisionId || row.RevisionId === d.revisionId) &&
          (!d.lastModifiedAt || Date.parse(row.LastModified) === Date.parse(d.lastModifiedAt)) ? present() : badRead()
      }
      if (kind === 'lambda-event-source-mapping') {
        const row = await read('lambda', 'get-event-source-mapping', { UUID: id })
        if (row.UUID !== id || row.FunctionArn !== d.functionArn || row.EventSourceArn !== d.eventSourceArn) return badRead()
        return row.State === 'Deleting' ? pending() : present()
      }
      if (kind === 'event-rule' || kind === 'event-target') {
        const { name, eventBusName, ruleArn } = d
        const params = { Name: name, ...(eventBusName && { EventBusName: eventBusName }) }
        const row = await read('events', 'describe-rule', params)
        if (row.Arn !== (ruleArn ?? id)) return badRead()
        const sets = await pages(input => read('events', 'list-targets-by-rule', input),
          { Rule: name, ...(eventBusName && { EventBusName: eventBusName }) }, p => token(p))
        const targets = sets.flatMap(p => p.Targets ?? [])
        if (kind === 'event-rule') return present({ targets: targets.length, disabled: row.State === 'DISABLED' })
        const matches = targets.filter(target => target.Id === d.targetId)
        if (!matches.length) return { state: 'detached' }
        return matches.length === 1 && matches[0].Arn === d.targetArn ? present() : badRead()
      }
      if (kind === 'rds-subnet-group' || kind === 'rds-parameter-group') {
        const isSubnet = kind === 'rds-subnet-group'
        const name = d.name ?? id.split(':').at(-1)
        requireState(name && id.startsWith(arnPrefix(scope, item, 'rds')), 'RDS_GROUP_SCOPE')
        const result = await read('rds', isSubnet ? 'describe-db-subnet-groups' : 'describe-db-parameter-groups',
          isSubnet ? { DBSubnetGroupName: name } : { DBParameterGroupName: name })
        const group = isSubnet ? exact(result.DBSubnetGroups, 'DBSubnetGroupArn', id) : exact(result.DBParameterGroups, 'DBParameterGroupArn', id)
        return group && !result.Marker ? present() : badRead()
      }
      if (kind === 'backup-recovery-point') {
        const vaultArn = arnPrefix(scope, item, 'backup') + 'backup-vault:' + d.backupVaultName
        requireState(safeName(d.backupVaultName) && id === d.recoveryPointArn && typeof d.resourceArn === 'string', 'RECOVERY_POINT_SCOPE')
        const result = await read('backup', 'describe-recovery-point', { BackupVaultName: d.backupVaultName, RecoveryPointArn: id })
        if (result.RecoveryPointArn !== id || result.ResourceArn !== d.resourceArn || result.BackupVaultArn !== vaultArn ||
          result.BackupVaultName !== d.backupVaultName) return badRead()
        return result.Status === 'DELETING' ? pending() : present({ lifecycle: result.Status })
      }
      if (kind === 'backup-vault') {
        const BackupVaultName = d.backupVaultName ?? id.split(':').at(-1)
        requireState(safeName(BackupVaultName) && id === arnPrefix(scope, item, 'backup') + 'backup-vault:' + BackupVaultName, 'BACKUP_VAULT_SCOPE')
        const row = await read('backup', 'describe-backup-vault', { BackupVaultName })
        if (row.BackupVaultArn !== id || !Number.isInteger(row.NumberOfRecoveryPoints)) return badRead()
        return present({ locked: row.Locked === true, points: row.NumberOfRecoveryPoints })
      }
      if (kind === 'schedule' || kind === 'scheduler-group') {
        const isSchedule = kind === 'schedule'
        const partial = arnPrefix(scope, item, 'scheduler') + (isSchedule ? 'schedule/' : 'schedule-group/')
        const Name = d.name ?? id.split('/').at(-1)
        const GroupName = d.groupName ?? id.split('/').at(-2)
        requireState(safeName(Name) && (isSchedule ? safeName(GroupName) && id === partial + GroupName + '/' + Name
          : Name !== 'default' && id === partial + Name), 'SCHEDULER_RESOURCE_SCOPE')
        const row = await read('scheduler', isSchedule ? 'get-schedule' : 'get-schedule-group', { Name, ...(isSchedule && { GroupName }) })
        if (row.Arn !== id) return badRead()
        if (isSchedule) return present({ enabled: row.State !== 'DISABLED' })
        if (row.State === 'DELETING') return pending()
        const children = await read('scheduler', 'list-schedules', { GroupName: Name, MaxResults: 1 })
        return present({ empty: !children.Schedules?.length && !children.NextToken })
      }
      if (kind === 'cloudfront-distribution') {
        const Id = d.distributionId ?? id
        const arn = 'arn:' + scope.partition + ':cloudfront::' + scope.account + ':distribution/' + Id
        const configPinned = /^[a-f0-9]{64}$/.test(d.configSha256 ?? '')
        requireState(/^[A-Z0-9]{6,32}$/.test(Id) && (id === Id || id === arn) &&
          (d.distributionArn === undefined || d.distributionArn === arn) &&
          (item.action === 'stack-member' || configPinned), 'CLOUDFRONT_DISTRIBUTION_SCOPE')
        const result = await read('cloudfront', 'get-distribution', { Id })
        const { Distribution: distribution, ETag } = result
        const configuration = distribution?.DistributionConfig
        if (distribution?.Id !== Id || distribution.ARN !== arn || !configuration || !ETag ||
          (configPinned && hash(configuration) !== d.configSha256 &&
            hash({ ...configuration, Enabled: true }) !== d.configSha256)) return badRead()
        if (distribution.Status !== 'Deployed') return pending({ lifecycle: distribution.Status })
        return present({ enabled: configuration.Enabled })
      }
      if (kind === 'origin-access-control') {
        requireState(/^[A-Z0-9]{6,32}$/.test(id), 'CLOUDFRONT_ORIGIN_ACCESS_CONTROL_SCOPE')
        const { OriginAccessControl: origin, ETag } = await read('cloudfront', 'get-origin-access-control', { Id: id })
        return origin?.Id === id && typeof ETag === 'string' && ETag.length > 0 &&
          (!d.name || origin.OriginAccessControlConfig?.Name === d.name) ? present({ etag: ETag }) : badRead()
      }
      if (kind === 'cloudfront-function') {
        const name = id.split('/').at(-1)
        const arn = 'arn:' + scope.partition + ':cloudfront::' + scope.account + ':function/' + name
        requireState((id === name || id === arn) && /^[A-Za-z0-9_-]{1,64}$/.test(name) && (!d.functionArn || d.functionArn === arn) &&
          (item.action !== 'delete' || Number.isFinite(Date.parse(d.createdTime))), 'CLOUDFRONT_FUNCTION_SCOPE')
        const { FunctionSummary: current, ETag } = await read('cloudfront', 'describe-function', { Name: name, Stage: 'DEVELOPMENT' })
        const metadata = current?.FunctionMetadata
        return current?.Name === name && metadata?.FunctionARN === arn && typeof ETag === 'string' && ETag.length > 0 &&
          (!d.createdTime || metadata.CreatedTime === d.createdTime) ? present({ etag: ETag }) : badRead()
      }
      if (kind === 'security-group-rule') {
        const isEgress = d.isEgress ?? d.egress
        requireState(typeof isEgress === 'boolean', 'SECURITY_GROUP_RULE_DIRECTION_UNCONFIRMED')
        const result = await read('ec2', 'describe-security-group-rules', { SecurityGroupRuleIds: [id] })
        const rule = exact(result.SecurityGroupRules, 'SecurityGroupRuleId', id)
        return rule?.GroupId === d.groupId && rule.IsEgress === isEgress ? present() : badRead()
      }
      if (kind === 'route-table-association') {
        const response = await read('ec2', 'describe-route-tables', { RouteTableIds: [d.routeTableId] })
        const parent = exact(response.RouteTables, 'RouteTableId', d.routeTableId)
        if (!parent) return badRead()
        const rule = parent.Associations?.find(value => value.RouteTableAssociationId === id)
        if (!rule) return { state: 'detached' }
        return rule.SubnetId === d.subnetId && rule.Main === false ? present() : badRead()
      }
      if (kind === 'route') {
        const { routeTableId, destination, targetSha256 } = d
        const destinationFields = ['DestinationCidrBlock', 'DestinationIpv6CidrBlock', 'DestinationPrefixListId']
        const pairs = Object.entries(destination ?? {})
        requireState(/^rtb-[a-f0-9]+$/.test(routeTableId ?? '') && pairs.length === 1 &&
          destinationFields.includes(pairs[0][0]) && typeof pairs[0][1] === 'string' &&
          /^[a-f0-9]{64}$/.test(targetSha256 ?? ''), 'ROUTE_SCOPE')
        const response = await read('ec2', 'describe-route-tables', { RouteTableIds: [routeTableId] })
        const table = exact(response.RouteTables, 'RouteTableId', routeTableId)
        if (!table || (d.vpcId && table.VpcId !== d.vpcId)) return badRead()
        const [field, value] = pairs[0]
        const matches = (table.Routes ?? []).filter(route => route[field] === value)
        if (!matches.length) return { state: 'detached' }
        return matches.length === 1 && matches[0].GatewayId !== 'local' &&
          hash(Object.fromEntries(Object.entries(matches[0]).filter(([key]) => key !== 'State'))) === targetSha256
          ? present() : badRead()
      }
      if (kind === 'oidc-provider') {
        requireState(id.startsWith('arn:aws:iam::' + scope.account + ':oidc-provider/') &&
          typeof d.url === 'string' && id.endsWith('/' + d.url) && /^[a-f0-9]{64}$/.test(d.clientListSha256 ?? ''), 'OIDC_PROVIDER_SCOPE')
        const result = await read('iam', 'get-open-id-connect-provider', { OpenIDConnectProviderArn: id })
        return result.Url === d.url && hash([...(result.ClientIDList ?? [])].sort()) === d.clientListSha256 ? present() : badRead()
      }
    } catch (error) {
      const missing = {
        'iam-role': 'NoSuchEntity', 'iam-role-policy': 'NoSuchEntity', 'iam-managed-role-policy': 'NoSuchEntity', 'iam-policy': 'NoSuchEntity',
        'aws-budget': 'NotFound',
        'acm-certificate': 'ResourceNotFound', 'dynamodb-table': 'ResourceNotFound', 'dynamodb-record': 'ResourceNotFound',
        'dynamodb-backup': 'BackupNotFound',
        'lambda-function': 'ResourceNotFound', 'lambda-event-source-mapping': 'ResourceNotFound', 'event-rule': 'ResourceNotFound',
        'event-target': 'ResourceNotFound', 'rds-subnet-group': 'DBSubnetGroupNotFoundFault', 'rds-parameter-group': 'DBParameterGroupNotFound',
        'backup-recovery-point': 'ResourceNotFound', 'security-group-rule': 'InvalidSecurityGroupRuleId.NotFound',
        'backup-vault': 'ResourceNotFound', schedule: 'ResourceNotFound', 'scheduler-group': 'ResourceNotFound',
        'route-table-association': 'InvalidRouteTableID.NotFound',
        'cloudfront-distribution': 'NoSuchDistribution', 'origin-access-control': 'NoSuchOriginAccessControl',
        'cloudfront-function': 'NoSuchFunctionExists',
        route: 'InvalidRouteTableID.NotFound', 'oidc-provider': 'NoSuchEntity',
      }[kind]
      if (missing && typedAbsent(error.providerCode, missing)) return absent()
      throw error
    }
    return { state: 'unknown', code: 'NATIVE_ASSET_READ_UNSUPPORTED' }
  }

  async function observeAsset(item) {
    try {
      const state = await readAsset(item)
      return item.kind === 's3-delete-policy-guard' && state.state === 'present' ? present() : state
    }
    catch (error) { return { state: 'unknown', code: errorCode(error) } }
  }

  async function removeAsset(item, { writeOnce }) {
    requireState(item.action && supportsDeleteAsset(item.kind, item.action) &&
      (item.ownership === 'exclusive' || item.ownership === 'shared-association' && item.action === 'detach'),
    'ASSET_OPERATION_OUTSIDE_OWNERSHIP')
    const kind = aliases[item.kind] ?? item.kind
    const id = item.physicalId
    const d = item.data ?? {}
    if (kind === 's3-delete-policy-guard') {
      const bound = s3Target(scope, item, kind)
      const [block, ownership] = await Promise.all([
        call(item, 's3api', 'get-public-access-block', bound),
        call(item, 's3api', 'get-bucket-ownership-controls', bound),
      ])
      const access = block?.PublicAccessBlockConfiguration
      const rules = ownership?.OwnershipControls?.Rules
      requireState(['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets']
        .every(key => access?.[key] === true) && rules?.length === 1 && rules[0]?.ObjectOwnership === 'BucketOwnerEnforced',
      'S3_BUCKET_POLICY_REQUIRES_PRIVATE_OWNED_BUCKET')
    }
    const state = await readAsset(item)
    requireState(state.state === 'present', 'EXACT_ASSET_NOT_READY_TO_REMOVE')
    const write = (service, operation, input, detail) => writeOnce('asset:' + hash([item.id, id, service, operation,
      ...(detail === undefined ? [] : [detail])]), input,
      () => call(item, service, operation, input))
    if (Object.hasOwn(elb, kind)) {
      const [, , , identityKey] = elb[kind]
      return write('elbv2', 'delete-' + (kind === 'listener-rule' ? 'rule' : kind), { [identityKey]: id })
    }
    if (Object.hasOwn(gatewayV2, kind)) {
      const [operation, key] = gatewayV2[kind]
      if (key === 'DomainName') requireState(state.mappings === 0 && state.lifecycle === 'AVAILABLE',
        'APIGATEWAY_DOMAIN_STILL_REFERENCED_OR_NOT_READY')
      return write('apigatewayv2', 'delete-' + operation, { [key]: id })
    }
    if (Object.hasOwn(simple, kind)) {
      const [service, , , , , , operation, param] = simple[kind]
      if (kind === 'elastic-ip' || kind === 'internet-gateway') requireState(!state.associated, 'ASSET_STILL_ASSOCIATED')
      if (kind === 'network-interface') requireState(!state.associated && !state.providerManaged, 'ENI_REQUIRES_SERVICE_SIDE_RELEASE')
      return write(service, operation, { [param]: param.endsWith('Ids') ? [id] : id })
    }
    if (kind === 'ecs-service') {
      requireState(state.desired === 0 && state.running === 0 && state.pending === 0, 'ECS_SERVICE_NOT_DRAINED')
      return write('ecs', 'delete-service', { cluster: taskIdentity(item), service: id, force: false })
    }
    if (kind === 'ecs-task') throw new Error('ECS_TASK_DID_NOT_DRAIN')
    if (kind === 'ecs-cluster') {
      requireState(isEmptyEcsCluster(state), 'ECS_CLUSTER_NOT_DRAINED')
      return write('ecs', 'delete-cluster', { cluster: d.clusterArn ?? id })
    }
    if (kind === 'ecs-task-definition') {
      if (state.lifecycle === 'ACTIVE') {
        await write('ecs', 'deregister-task-definition', { taskDefinition: id })
        const followup = await readAsset(item)
        requireState(followup.state === 'present' && followup.lifecycle === 'INACTIVE', 'TASK_DEFINITION_DEREGISTRATION_UNKNOWN')
      } else requireState(state.lifecycle === 'INACTIVE', 'TASK_DEFINITION_STATE_NOT_SUPPORTED')
      return write('ecs', 'delete-task-definitions', { taskDefinitions: [id] })
    }
    if (kind === 'secret') return write('secretsmanager', 'delete-secret', { SecretId: id, ...state.deletion })
    if (kind === 'kms-key') {
      return write('kms', 'schedule-key-deletion', { KeyId: id, PendingWindowInDays: keyDeletionWindow(item) })
    }
    if (kind === 'ecr-repository' || kind === 'ecr-image') {
      const repositoryName = repository(item) ?? id.split('repository/').at(-1)
      if (kind === 'ecr-repository') {
        requireState(state.empty, 'ECR_REPOSITORY_STILL_HAS_IMAGES')
        return write('ecr', 'delete-repository', { registryId: scope.account, repositoryName, force: false })
      }
      await write('ecr', 'batch-delete-image', { registryId: scope.account, repositoryName,
        imageIds: [{ imageDigest: d.imageDigest ?? id }] })
      return
    }
    if (kind === 's3-delete-policy-guard') {
      return write('s3api', 'put-bucket-policy', { ...s3Target(scope, item, kind), Policy: JSON.stringify(state.reducedPolicy) })
    }
    if (kind === 's3-bucket' || kind.startsWith('s3-')) {
      const bound = s3Target(scope, item, kind)
      if (kind === 's3-bucket') {
        requireState(state.empty, 'S3_BUCKET_NOT_EMPTY')
        return write('s3api', 'delete-bucket', bound)
      }
      if (kind === 's3-multipart-upload') {
        return write('s3api', 'abort-multipart-upload', { ...bound, Key: d.key, UploadId: d.uploadId })
      }
      const isMarker = kind === 's3-delete-marker' || d.deleteMarker === true
      const conditional = !isMarker && (state.unversioned || d.versionId === 'null')
      requireState(!conditional || (typeof d.etag === 'string' && d.etag.length > 0 && d.etag !== '*'), 'S3_OBJECT_ETAG_REQUIRED')
      return write('s3api', 'delete-object', { ...bound, Key: d.key, ...(!state.unversioned && { VersionId: d.versionId }),
        ...(conditional && { IfMatch: d.etag }) })
    }
    if (kind === 'dns-record' || kind === 'dns-zone') {
      const HostedZoneId = d.hostedZoneId ?? d.zoneId ?? id.replace(/^\/hostedzone\//, '')
      if (kind === 'dns-zone') {
        requireState(state.empty, 'DNS_ZONE_STILL_HAS_EXTERNAL_RECORDS')
        return write('route53', 'delete-hosted-zone', { Id: HostedZoneId })
      }
      return write('route53', 'change-resource-record-sets', { HostedZoneId, ChangeBatch: { Changes: [
        { Action: 'DELETE', ResourceRecordSet: d.resourceRecordSet ?? d.record ?? d.recordSet },
      ] } })
    }
    if (kind === 'registered-domain') {
      const input = { DomainName: d.domainName ?? id }
      return writeOnce('asset:' + hash([item.id, id, 'delete-domain']), input, () => domains('delete-domain', input))
    }
    if (kind === 'iam-role' || kind === 'iam-role-policy' || kind === 'iam-managed-role-policy') {
      const RoleName = d.roleName ?? id.split('/').at(-1)
      if (kind === 'iam-role') {
        for (const PolicyName of state.inlinePolicies ?? []) {
          await write('iam', 'delete-role-policy', { RoleName, PolicyName }, PolicyName)
        }
        return write('iam', 'delete-role', { RoleName })
      }
      if (kind === 'iam-role-policy') return write('iam', 'delete-role-policy', { RoleName, PolicyName: d.policyName })
      return write('iam', 'detach-role-policy', { RoleName, PolicyArn: d.policyArn })
    }
    if (kind === 'iam-policy') {
      requireState(state.attachments === 0, 'IAM_POLICY_STILL_ATTACHED')
      for (const VersionId of state.nonDefaultVersions ?? []) {
        await write('iam', 'delete-policy-version', { PolicyArn: id, VersionId }, VersionId)
      }
      return write('iam', 'delete-policy', { PolicyArn: id })
    }
    if (kind === 'acm-certificate') {
      requireState(state.references.length === 0, 'CERTIFICATE_STILL_REFERENCED')
      return write('acm', 'delete-certificate', { CertificateArn: id })
    }
    if (kind === 'logs-group') return write('logs', 'delete-log-group', { logGroupName: d.logGroupName ?? id })
    if (kind === 'dynamodb-table') {
      requireState(!state.protections, 'DYNAMODB_DELETE_PROTECTED')
      return write('dynamodb', 'delete-table', { TableName: d.tableName ?? id.split('/').at(-1) })
    }
    if (kind === 'dynamodb-backup') return write('dynamodb', 'delete-backup', { BackupArn: id })
    if (kind === 'dynamodb-record') return write('dynamodb', 'delete-item', {
      TableName: d.tableName, Key: d.key, ConditionExpression: '#ownership = :approved_owner',
      ExpressionAttributeNames: { '#ownership': d.ownerAttribute }, ExpressionAttributeValues: { ':approved_owner': { S: d.ownerValue } },
    })
    if (kind === 'lambda-function') return write('lambda', 'delete-function', { FunctionName: d.functionArn ?? id })
    if (kind === 'lambda-event-source-mapping') return write('lambda', 'delete-event-source-mapping', { UUID: id })
    if (kind === 'event-rule') {
      requireState(state.disabled && state.targets === 0, 'EVENT_RULE_NOT_DRAINED')
      return write('events', 'delete-rule', { Name: d.name, ...(d.eventBusName && { EventBusName: d.eventBusName }) })
    }
    if (kind === 'event-target') return write('events', 'remove-targets', {
      Rule: d.name, Ids: [d.targetId], ...(d.eventBusName && { EventBusName: d.eventBusName }),
    })
    if (kind === 'rds-subnet-group') return write('rds', 'delete-db-subnet-group', { DBSubnetGroupName: d.name ?? id.split(':').at(-1) })
    if (kind === 'rds-parameter-group') return write('rds', 'delete-db-parameter-group', { DBParameterGroupName: d.name ?? id.split(':').at(-1) })
    if (kind === 'backup-recovery-point') {
      requireState(state.lifecycle !== 'EXPIRED', 'BACKUP_RECOVERY_POINT_REQUIRES_INSPECTION')
      return write('backup', 'delete-recovery-point', { BackupVaultName: d.backupVaultName, RecoveryPointArn: id })
    }
    if (kind === 'backup-vault') {
      requireState(!state.locked && state.points === 0, 'BACKUP_VAULT_HAS_RETAINED_OR_LOCKED_DATA')
      return write('backup', 'delete-backup-vault', { BackupVaultName: d.backupVaultName ?? id.split(':').at(-1) })
    }
    if (kind === 'schedule' || kind === 'scheduler-group') {
      const Name = d.name ?? id.split('/').at(-1)
      if (kind === 'schedule') {
        requireState(state.enabled === false, 'SCHEDULE_NOT_FROZEN')
        return write('scheduler', 'delete-schedule', { Name, GroupName: d.groupName ?? id.split('/').at(-2) })
      }
      requireState(state.empty, 'SCHEDULER_GROUP_NOT_EMPTY')
      return write('scheduler', 'delete-schedule-group', { Name })
    }
    if (kind === 'cloudfront-distribution') {
      const Id = d.distributionId ?? id
      const { DistributionConfig, ETag } = await call(item, 'cloudfront', 'get-distribution-config', { Id })
      requireState(ETag && DistributionConfig?.Enabled === state.enabled &&
        (hash(DistributionConfig) === d.configSha256 || hash({ ...DistributionConfig, Enabled: true }) === d.configSha256),
      'CLOUDFRONT_CONFIGURATION_DRIFT')
      if (state.enabled) {
        await write('cloudfront', 'update-distribution', { Id, IfMatch: ETag, DistributionConfig: { ...DistributionConfig, Enabled: false } })
        return
      }
      return write('cloudfront', 'delete-distribution', { Id, IfMatch: ETag })
    }
    if (kind === 'origin-access-control') return write('cloudfront', 'delete-origin-access-control', { Id: id, IfMatch: state.etag })
    if (kind === 'cloudfront-function') return write('cloudfront', 'delete-function', { Name: id.split('/').at(-1), IfMatch: state.etag })
    if (kind === 'security-group-rule') {
      return write('ec2', 'revoke-security-group-' + ((d.isEgress ?? d.egress) ? 'egress' : 'ingress'),
        { GroupId: d.groupId, SecurityGroupRuleIds: [id] })
    }
    if (kind === 'route-table-association') return write('ec2', 'disassociate-route-table', { AssociationId: id })
    if (kind === 'route') return write('ec2', 'delete-route', { RouteTableId: d.routeTableId, ...d.destination })
    if (kind === 'aws-budget') return write('budgets', 'delete-budget', { AccountId: scope.account, BudgetName: id })
    if (kind === 'oidc-provider') return write('iam', 'delete-open-id-connect-provider', { OpenIDConnectProviderArn: id })
    throw new Error('NATIVE_ASSET_REMOVE_UNSUPPORTED')
  }

  return { observeAsset, prepareIamAsset, removeAsset }
}

export function isEmptyEcsCluster(cluster) {
  return cluster.state === 'present' && cluster.status === 'ACTIVE' && cluster.running === 0 &&
    cluster.pending === 0 && cluster.services === 0 && cluster.registered === 0
}
