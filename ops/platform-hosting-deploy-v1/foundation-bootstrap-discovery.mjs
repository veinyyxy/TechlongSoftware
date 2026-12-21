import { hash } from '../temporary-idle/environment-cfn.mjs'
import { foundationOwner } from './foundation-prepare-receipt.mjs'
import { requireState } from './permanent-cli.mjs'

const tag = 'techlong:foundation-owner'
const domainTag = 'techlong:foundation-platform-domain'
const tenantTag = 'techlong:foundation-tenant-domain'
const environmentTag = 'techlong:foundation-environment'
const prefixTag = 'techlong:foundation-prefix'
const platformTag = 'techlong:foundation-platform-stack'
const cellTag = 'techlong:foundation-cell-stack'
const caTag = 'techlong:foundation-ca-sha256'
function metadata(rows = []) {
  requireState(Array.isArray(rows), 'FOUNDATION_BOOTSTRAP_TAGS_INVALID')
  const entries = rows.map(row => [row.Key ?? row.key, row.Value ?? row.value])
  requireState(entries.every(([key, value]) => typeof key === 'string' && typeof value === 'string') &&
    new Set(entries.map(([key]) => key)).size === entries.length, 'FOUNDATION_BOOTSTRAP_TAGS_INVALID')
  return Object.fromEntries(entries)
}
const scopedResource = (scope, service, arn) => arn?.startsWith(`arn:aws:${service}:${scope.region}:${scope.account}:`)
const outputs = row => Object.fromEntries((row.Outputs ?? []).map(item => [item.OutputKey, item.OutputValue]))
const stableStack = row => ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'].includes(row.StackStatus)
const platformOwnerTag = 'TechlongPlatformOwner'

async function activeEnvironment(inputs, scope, request) {
  const listed = await request('cloudformation', 'describe-stacks', {})
  requireState(Array.isArray(listed.Stacks) && !listed.NextToken, 'FOUNDATION_BOOTSTRAP_STACK_INVENTORY')
  const rows = listed.Stacks.filter(row => outputs(row).Url === 'https://' + inputs.domain && outputs(row).TenantDomainSuffix === inputs.tenantDomain)
  const matches = []
  for (const platform of rows) {
    const tags = metadata(platform.Tags), environment = tags.Environment
    const prefix = tags[prefixTag] ?? platform.StackName?.match(/^(.+)-platform(?:-hosting-v1)?$/)?.[1]
    const cells = listed.Stacks.filter(row => row.StackId !== platform.StackId && metadata(row.Tags)[platformOwnerTag] === tags[platformOwnerTag] &&
      metadata(row.Tags).Environment === environment && tags[platformOwnerTag] === hash(['aws', scope.account, scope.region, environment, platform.StackName, row.StackName]))
    if (!prefix || !environment || !tags[platformOwnerTag] || cells.length !== 1 || ![platform, cells[0]].every(row =>
      stableStack(row) && scopedResource(scope, 'cloudformation', row.StackId) && row.StackId.includes(`:stack/${row.StackName}/`) &&
      (!row.RoleARN || row.RoleARN.startsWith(`arn:aws:iam::${scope.account}:role/`)))) {
      conflict('FOUNDATION_BOOTSTRAP_STACK_BINDING_UNCONFIRMED', [{ stack: platform.StackId, cells: cells.map(row => row.StackId) }])
    }
    matches.push({ environment, prefix, platform: platform.StackName, cell: cells[0].StackName,
      owner: foundationOwner({ ...scope, environment, stackName: platform.StackName }), stacks: { platform, cell: cells[0] } })
  }
  if (matches.length > 1) conflict('FOUNDATION_BOOTSTRAP_STACK_AMBIGUOUS', matches.map(row => row.platform))
  return { active: matches[0], stacks: listed.Stacks }
}

async function recoverStackBindings(candidate, scope, request, coordination, discovered) {
  const { platform, cell } = candidate.stacks
  requireState(coordination?.TableId, 'FOUNDATION_BOOTSTRAP_STACK_COORDINATION_UNCONFIRMED')
  const [platformOriginal, cellOriginal, resources] = await Promise.all([
    request('cloudformation', 'get-template', { StackName: platform.StackId, TemplateStage: 'Original' }),
    request('cloudformation', 'get-template', { StackName: cell.StackId, TemplateStage: 'Original' }),
    request('cloudformation', 'list-stack-resources', { StackName: platform.StackId }),
  ])
  const parse = value => typeof value === 'string' ? JSON.parse(value) : value
  const template = parse(platformOriginal.TemplateBody), cellTemplate = parse(cellOriginal.TemplateBody)
  requireState(Array.isArray(resources.StackResourceSummaries) && !resources.NextToken, 'FOUNDATION_BOOTSTRAP_STACK_RESOURCES')
  const bindings = Object.fromEntries(resources.StackResourceSummaries.map(row => [row.LogicalResourceId, row.PhysicalResourceId]))
  const props = name => template.Resources?.[name]?.Properties
  const names = { ...discovered.names, cluster: props('Cluster')?.ClusterName,
    cellCluster: cellTemplate.Resources?.CellCluster?.Properties?.ClusterName,
    alb: props('FirstOpenSharedAlb')?.Name, mediaBucket: props('FirstOpenSharedTenantFiles')?.BucketName,
    mediaOrigin: props('FirstOpenSharedTenantMediaOrigin')?.OriginAccessControlConfig?.Name,
    mediaViewer: props('FirstOpenSharedTenantMediaViewer')?.Name,
    exports: template.Outputs?.FirstOpenSharedVpcId?.Export?.Name?.replace(/FirstOpenSharedVpcId$/, '') }
  const web = props('TaskDefinition')
  if (web) {
    names.service = props('Service')?.ServiceName
    names.taskFamily = web.Family
    const image = web.ContainerDefinitions?.find(container => container.Name === 'web')?.Image
    const registry = `${scope.account}.dkr.ecr.${scope.region}.amazonaws.com/`
    requireState(typeof image === 'string' && image.startsWith(registry) && image.includes('@sha256:'), 'FOUNDATION_BOOTSTRAP_STACK_IMAGE_BINDING')
    const repository = image.slice(registry.length).split('@')[0]
    requireState(!discovered.repository || discovered.repository === repository, 'FOUNDATION_BOOTSTRAP_REPOSITORY_CONFLICT')
    discovered.repository = repository
    requireState(typeof web.ExecutionRoleArn === 'string' && web.ExecutionRoleArn.startsWith(`arn:aws:iam::${scope.account}:role/`),
      'FOUNDATION_BOOTSTRAP_WEB_ROLE_BINDING')
    requireState(!discovered.roles.webExecution || discovered.roles.webExecution === web.ExecutionRoleArn, 'FOUNDATION_BOOTSTRAP_WEB_ROLE_CONFLICT')
    discovered.roles.webExecution = web.ExecutionRoleArn
  }
  for (const [kind, stack] of [['platform', platform], ['cell', cell]]) {
    requireState(!discovered.roles[kind] || discovered.roles[kind] === stack.RoleARN, 'FOUNDATION_BOOTSTRAP_STACK_ROLE_CONFLICT')
    if (stack.RoleARN) discovered.roles[kind] = stack.RoleARN
    else delete discovered.roles[kind]
  }
  requireState(Object.values(names).every(value => typeof value === 'string' && value) && discovered.repository && discovered.roles.webExecution,
    'FOUNDATION_BOOTSTRAP_STACK_NAMES_UNCONFIRMED')
  const vpcId = outputs(platform).FirstOpenSharedVpcId
  const subnetIds = ['Application', 'Rds'].flatMap(group => ['A', 'B'].map(letter => bindings[`FirstOpenShared${group}Subnet${letter}`]))
  const identifier = bindings.FirstOpenPostgresDatabase
  requireState(vpcId && (!discovered.network?.vpcId || discovered.network.vpcId === vpcId) && subnetIds.every(Boolean) &&
    new Set(subnetIds).size === 4 && identifier, 'FOUNDATION_BOOTSTRAP_STACK_NETWORK_BINDING')
  const [vpcs, gateways, subnets, dbs] = await Promise.all([
    request('ec2', 'describe-vpcs', { VpcIds: [vpcId] }),
    request('ec2', 'describe-internet-gateways', { Filters: [{ Name: 'attachment.vpc-id', Values: [vpcId] }] }),
    request('ec2', 'describe-subnets', { SubnetIds: subnetIds }),
    request('rds', 'describe-db-instances', { DBInstanceIdentifier: identifier }),
  ])
  const [vpc] = vpcs.Vpcs ?? [], [gateway] = gateways.InternetGateways ?? [], [db] = dbs.DBInstances ?? []
  requireState(vpcs.Vpcs?.length === 1 && vpc.VpcId === vpcId && vpc.OwnerId === scope.account &&
    gateways.InternetGateways?.length === 1 && gateway.OwnerId === scope.account && gateway.Attachments?.some(row => row.VpcId === vpcId && row.State === 'available') &&
    dbs.DBInstances?.length === 1 && db.DBInstanceIdentifier === identifier && db.StorageEncrypted === true &&
    db.DBSubnetGroup?.VpcId === vpcId && scopedResource(scope, 'kms', db.KmsKeyId), 'FOUNDATION_BOOTSTRAP_STACK_PHYSICAL_BINDING')
  const allocation = id => {
    const matches = subnets.Subnets?.filter(row => row.SubnetId === id && row.VpcId === vpcId && row.OwnerId === scope.account)
    requireState(matches?.length === 1, 'FOUNDATION_BOOTSTRAP_STACK_SUBNET_BINDING')
    return { availabilityZone: matches[0].AvailabilityZone, cidrBlock: matches[0].CidrBlock }
  }
  const publicSubnets = subnetIds.slice(0, 2).map(allocation), databaseSubnets = subnetIds.slice(2).map(allocation)
  const explicit = props('FirstOpenPostgresDatabase')?.KmsKeyId
  requireState(explicit === undefined || explicit === db.KmsKeyId, 'FOUNDATION_BOOTSTRAP_STACK_KMS_BINDING')
  requireState(!discovered.rds?.kmsKeyArn || discovered.rds.kmsKeyArn === db.KmsKeyId, 'FOUNDATION_BOOTSTRAP_HISTORICAL_KMS_CONFLICT')
  requireState(!discovered.rds?.identifier || discovered.rds.identifier === identifier, 'FOUNDATION_BOOTSTRAP_HISTORICAL_RDS_CONFLICT')
  const certificateArn = props('FirstOpenSharedHttpsListener')?.Certificates?.[0]?.CertificateArn
  requireState(scopedResource(scope, 'acm', certificateArn), 'FOUNDATION_BOOTSTRAP_STACK_CERTIFICATE_BINDING')
  requireState(!discovered.edge?.certificateArn || discovered.edge.certificateArn === certificateArn, 'FOUNDATION_BOOTSTRAP_HISTORICAL_CERTIFICATE_CONFLICT')
  const hostedZoneId = props('FirstOpenSharedWebDns')?.HostedZoneId
  const zone = hostedZoneId && (await request('route53', 'get-hosted-zone', { Id: hostedZoneId })).HostedZone
  if (hostedZoneId) requireState(zone?.Id?.replace(/^\/hostedzone\//, '') === hostedZoneId && zone.Config?.PrivateZone === false,
    'FOUNDATION_BOOTSTRAP_STACK_DNS_BINDING')
  if (hostedZoneId) requireState(!discovered.edge?.hostedZoneId || discovered.edge.hostedZoneId === hostedZoneId,
    'FOUNDATION_BOOTSTRAP_HISTORICAL_DNS_CONFLICT')
  const rds = { ...discovered.rds, identifier, kmsKeyArn: db.KmsKeyId }
  if (explicit === undefined) rds.kmsMode = 'aws-managed-default'
  return { ...discovered, mode: 'update', names, stackIds: { platform: platform.StackId, cell: cell.StackId },
    edge: { ...discovered.edge, certificateArn, ...(hostedZoneId && { hostedZoneId, zoneName: zone.Name.replace(/\.$/, '') }) },
    network: { vpcId, vpcCidr: vpc.CidrBlock, internetGatewayId: gateway.InternetGatewayId,
      zones: publicSubnets.map(row => row.availabilityZone), publicSubnets, databaseSubnets },
    rds }
}

export function foundationIdentityTags(target) {
  return Object.entries({ [domainTag]: target.edge.domain, [tenantTag]: target.edge.tenantDomain,
    [environmentTag]: target.scope.environment, [prefixTag]: target.prefix,
    [platformTag]: target.names.platform, [cellTag]: target.names.cell }).filter(([, value]) => value)
    .map(([Key, Value]) => ({ Key, Value }))
}

function conflict(code, candidates) {
  throw Object.assign(Error(code), { issue: { field: 'environment', code, reason: '发现可能属于目标域名的多个环境或不完整的资源归属证据。',
    solution: '核对候选的环境标识、原有资源标签及实际绑定，明确选择后重新预览。', candidates } })
}

// Modern CA metadata binds both domains. Older preparations bound their zone
// caller-reference to the account, region, environment and exact platform stack.
// A matching CA owner marker corroborates that binding without reading secrets.
export async function discoverFoundationIdentity(inputs, principal, dnsZone, request, historical, runtimeRoleSelection) {
  const { region, domain, tenantDomain } = inputs
  const scope = { account: principal.account, region }
  const { active, stacks } = await activeEnvironment(inputs, scope, request)
  const listing = await request('secretsmanager', 'list-secrets', { Filters: [{ Key: 'tag-key', Values: [caTag] }] })
  requireState(Array.isArray(listing.SecretList) && !listing.NextToken, 'FOUNDATION_BOOTSTRAP_CA_INVENTORY')
  const candidates = []
  for (const row of listing.SecretList) {
    if (row.DeletedDate) continue
    const tags = metadata(row.Tags)
    const modern = tags[domainTag] === domain && tags[tenantTag] === tenantDomain
    const zone = dnsZone.zone
    const legacyEnvironment = zone?.Config?.Comment?.match(/^Techlong platform foundation ([a-z0-9-]+)$/)?.[1]
    const legacyOwner = zone?.CallerReference?.match(/^techlong-foundation-([a-f0-9]{64})$/)?.[1]
    const oldPrefix = row.Name?.match(/^([a-z0-9-]+)\/foundation\/rds-ca$/)?.[1]
    const legacy = !tags[domainTag] && !tags[tenantTag] && dnsZone.name === tenantDomain && legacyEnvironment && legacyOwner === tags[tag] && oldPrefix
    if (!modern && !legacy) continue
    requireState(scopedResource(scope, 'secretsmanager', row.ARN) && /^[a-f0-9]{64}$/.test(tags[caTag] ?? ''), 'FOUNDATION_BOOTSTRAP_CA_SCOPE')
    const environment = modern ? tags[environmentTag] : legacyEnvironment
    const prefix = modern ? tags[prefixTag] : oldPrefix
    const names = modern ? [tags[platformTag]] : [`${prefix}-platform`, `${prefix}-platform-hosting-v1`]
    const matching = names.filter(stackName => stackName && foundationOwner({ ...scope, environment, stackName }) === tags[tag])
    if (!environment || !prefix || matching.length !== 1) conflict('FOUNDATION_BOOTSTRAP_ENVIRONMENT_CONFLICT', [{ environment, prefix, names }])
    if (legacy && !modern) {
      const certificates = await request('acm', 'list-certificates', { CertificateStatuses: ['ISSUED', 'PENDING_VALIDATION'] })
      requireState(Array.isArray(certificates.CertificateSummaryList) && !certificates.NextToken, 'FOUNDATION_BOOTSTRAP_CERTIFICATE_INVENTORY')
      const matches = []
      for (const summary of certificates.CertificateSummaryList.filter(item => item.DomainName === domain)) {
        requireState(scopedResource(scope, 'acm', summary.CertificateArn), 'FOUNDATION_BOOTSTRAP_CERTIFICATE_SCOPE')
        const { Certificate } = await request('acm', 'describe-certificate', { CertificateArn: summary.CertificateArn })
        const { Tags } = await request('acm', 'list-tags-for-certificate', { CertificateArn: summary.CertificateArn })
        if (Certificate?.CertificateArn === summary.CertificateArn && Certificate.Type === 'AMAZON_ISSUED' &&
          Certificate.SubjectAlternativeNames?.includes('*.' + tenantDomain) && metadata(Tags)[tag] === tags[tag]) matches.push(summary.CertificateArn)
      }
      if (matches.length !== 1) conflict('FOUNDATION_BOOTSTRAP_LEGACY_DOMAIN_UNCONFIRMED', [{ environment, prefix, matches }])
    }
    candidates.push({ environment, prefix, platform: matching[0], cell: tags[cellTag], owner: tags[tag], caArn: row.ARN, legacy: Boolean(legacy && !modern) })
  }
  const owners = [...new Set(candidates.map(row => row.owner))]
  if (owners.length > 1 || candidates.length > 1) conflict('FOUNDATION_BOOTSTRAP_ENVIRONMENT_AMBIGUOUS', candidates)
  if (active && candidates.length && (active.owner !== candidates[0].owner || active.prefix !== candidates[0].prefix)) {
    conflict('FOUNDATION_BOOTSTRAP_STACK_CA_CONFLICT', [active.platform, candidates[0]])
  }
  const history = historical?.target
  const historicalOwner = history && foundationOwner({ ...scope, environment: history.environment, stackName: history.names.platform })
  const cloudCandidate = active ? { ...candidates[0], ...active } : candidates[0]
  if (history && cloudCandidate && (cloudCandidate.owner !== historicalOwner || cloudCandidate.prefix !== history.prefix ||
    cloudCandidate.environment !== history.environment || cloudCandidate.platform !== history.names.platform ||
    cloudCandidate.cell && cloudCandidate.cell !== history.names.cell)) {
    conflict('FOUNDATION_BOOTSTRAP_HISTORICAL_OWNER_CONFLICT', [cloudCandidate.platform, history.names.platform])
  }
  if (!cloudCandidate) {
    if (history) conflict('FOUNDATION_BOOTSTRAP_HISTORICAL_ENVIRONMENT_UNCONFIRMED', [
      { environment: history.environment, platform: history.names.platform, reason: '缺少同域名和账号区域的云端环境归属证据。' },
    ])
    return null
  }
  const candidate = cloudCandidate
  if (!active && stacks.some(row => [candidate.platform, candidate.cell].includes(row.StackName) && row.StackStatus !== 'DELETE_COMPLETE')) {
    conflict('FOUNDATION_BOOTSTRAP_EXISTING_STACK_UNCONFIRMED', stacks.filter(row =>
      [candidate.platform, candidate.cell].includes(row.StackName)).map(row => row.StackId))
  }
  const found = await request('resourcegroupstaggingapi', 'get-resources', { TagFilters: [{ Key: tag, Values: [candidate.owner] }],
    ResourceTypeFilters: ['dynamodb:table', 'ecr:repository', 'ec2:vpc', 'cloudformation:stack'] })
  requireState(Array.isArray(found.ResourceTagMappingList) && !found.PaginationToken, 'FOUNDATION_BOOTSTRAP_ENVIRONMENT_INVENTORY')
  const inventory = found.ResourceTagMappingList
  if (inventory.some(row => metadata(row.Tags)[tag] !== candidate.owner ||
    !row.ResourceARN?.startsWith('arn:aws:') || row.ResourceARN.split(':')[3] !== region || row.ResourceARN.split(':')[4] !== scope.account)) {
    conflict('FOUNDATION_BOOTSTRAP_RESOURCE_SCOPE', inventory.map(row => row.ResourceARN))
  }
  const select = (service, part) => {
    const matching = inventory.filter(row => scopedResource(scope, service, row.ResourceARN) && row.ResourceARN.split(':').at(-1).startsWith(part))
    if (matching.some(row => metadata(row.Tags)[tag] !== candidate.owner) || matching.length > 1) {
      conflict('FOUNDATION_BOOTSTRAP_RESOURCE_AMBIGUOUS', matching.map(row => row.ResourceARN))
    }
    return matching[0]?.ResourceARN.split(':').at(-1).slice(part.length)
  }
  let table = select('dynamodb', 'table/')
  let repository = select('ecr', 'repository/')
  let vpcId = select('ec2', 'vpc/')
  const roles = history ? { webExecution: history.roles.webExecution } : {}
  const cellNames = new Set([candidate.cell, history?.names.cell, ...inventory.map(row => metadata(row.Tags)[cellTag])].filter(Boolean))
  const legacyEnvironment = candidate.environment.replace(new RegExp(`-${region}$`), '')
  const legacyOwnership = rows => {
    const tags = metadata(rows)
    return !tags[tag] && tags.Project === 'Techlong' && [candidate.environment, legacyEnvironment].includes(tags.Environment)
  }
  const historicalOwnershipCompatible = rows => {
    const tags = metadata(rows)
    return (!tags[tag] || tags[tag] === candidate.owner) && (!tags.Project || tags.Project === 'Techlong') &&
      (!tags.Environment || [candidate.environment, legacyEnvironment, 'shared'].includes(tags.Environment))
  }
  let historyCoordination
  if (history) {
    const conflictWithPin = (field, observed, pinned) => {
      if (observed && pinned && observed !== pinned) conflict('FOUNDATION_BOOTSTRAP_HISTORICAL_RESOURCE_CONFLICT', [{ field, observed, pinned }])
    }
    conflictWithPin('coordination', table, history.names.coordination)
    conflictWithPin('repository', repository, history.repository)
    conflictWithPin('vpc', vpcId, history.network?.vpcId)
    if (history.coordinationTableId) {
      const tableName = history.names.coordination
      const response = await request('dynamodb', 'describe-table', { TableName: tableName }).catch(error => {
        if (error.providerCode === 'ResourceNotFoundException' && !active) return null
        throw error
      })
      if (response) {
        historyCoordination = response.Table
        const tableArn = `arn:aws:dynamodb:${region}:${scope.account}:table/${tableName}`
        requireState(historyCoordination?.TableArn === tableArn && historyCoordination.TableId === history.coordinationTableId,
          'FOUNDATION_BOOTSTRAP_HISTORICAL_COORDINATION_ID_CHANGED')
        const tags = await request('dynamodb', 'list-tags-of-resource', { ResourceArn: tableArn })
        requireState(Array.isArray(tags.Tags) && !tags.NextToken, 'FOUNDATION_BOOTSTRAP_COORDINATION_INVENTORY')
        requireState(historicalOwnershipCompatible(tags.Tags), 'FOUNDATION_BOOTSTRAP_HISTORICAL_COORDINATION_OWNER_CONFLICT')
        table = tableName
      } else {
        requireState(!table, 'FOUNDATION_BOOTSTRAP_HISTORICAL_COORDINATION_ID_CHANGED')
        table = tableName
      }
    }
    if (!repository && history.repository) {
      const response = await request('ecr', 'describe-repositories', { registryId: scope.account, repositoryNames: [history.repository] }).catch(error => {
        if (error.providerCode === 'RepositoryNotFoundException' && !active) return null
        throw error
      })
      if (response) {
        const [repo] = response.repositories ?? []
        const repoArn = `arn:aws:ecr:${region}:${scope.account}:repository/${history.repository}`
        requireState(response.repositories?.length === 1 && repo?.repositoryArn === repoArn && repo.registryId === scope.account &&
          repo.repositoryName === history.repository, 'FOUNDATION_BOOTSTRAP_HISTORICAL_REPOSITORY_SCOPE')
        const tags = await request('ecr', 'list-tags-for-resource', { resourceArn: repoArn })
        requireState(Array.isArray(tags.tags) && historicalOwnershipCompatible(tags.tags), 'FOUNDATION_BOOTSTRAP_HISTORICAL_REPOSITORY_OWNER_CONFLICT')
      }
      repository = history.repository
    }
    vpcId ??= history.network?.vpcId
  }
  if (candidate.legacy && (!table || !repository)) {
    const projectPrefix = candidate.prefix.split('-')[0]
    if (!table) {
      const list = await request('dynamodb', 'list-tables', {})
      requireState(Array.isArray(list.TableNames) && !list.LastEvaluatedTableName, 'FOUNDATION_BOOTSTRAP_COORDINATION_INVENTORY')
      const probable = list.TableNames.filter(name => name.startsWith(candidate.prefix + '-') && /(?:coordinat|operation)/.test(name) ||
        name === `${projectPrefix}-platform-operation-coordination`)
      const verified = []
      for (const name of probable) {
        const row = (await request('dynamodb', 'describe-table', { TableName: name })).Table
        const tags = await request('dynamodb', 'list-tags-of-resource', { ResourceArn: row.TableArn })
        if (legacyOwnership(tags.Tags) && row.TableArn === `arn:aws:dynamodb:${region}:${scope.account}:table/${name}` && row.TableId) verified.push(name)
      }
      if (probable.length && (verified.length !== 1 || probable.length !== 1)) conflict('FOUNDATION_BOOTSTRAP_LEGACY_COORDINATION_UNCONFIRMED', probable)
      table = verified[0]
    }
    if (!repository) {
      const list = await request('ecr', 'describe-repositories', { registryId: scope.account })
      requireState(Array.isArray(list.repositories) && !list.nextToken, 'FOUNDATION_BOOTSTRAP_REPOSITORY_INVENTORY')
      const probable = list.repositories.filter(row => row.repositoryName?.startsWith(candidate.prefix) && /platform[-/]web$/.test(row.repositoryName))
      const verified = []
      for (const row of probable) {
        const tags = await request('ecr', 'list-tags-for-resource', { resourceArn: row.repositoryArn })
        if (legacyOwnership(tags.tags) && row.registryId === scope.account && scopedResource(scope, 'ecr', row.repositoryArn)) verified.push(row.repositoryName)
      }
      if (probable.length && (verified.length !== 1 || probable.length !== 1)) conflict('FOUNDATION_BOOTSTRAP_LEGACY_REPOSITORY_UNCONFIRMED', probable.map(row => row.repositoryArn))
      repository = verified[0]
    }
  }
  const listed = await request('iam', 'list-roles', {})
  requireState(Array.isArray(listed.Roles) && !listed.IsTruncated, 'FOUNDATION_BOOTSTRAP_ROLE_INVENTORY')
  for (const role of listed.Roles.filter(row => row.RoleName?.toLowerCase().replaceAll('-', '').includes(candidate.prefix.replaceAll('-', '').toLowerCase()))) {
    if (!/web.*exec/i.test(role.RoleName)) continue
    const { Role } = await request('iam', 'get-role', { RoleName: role.RoleName })
    const roleTags = metadata(Role?.Tags)
    const name = Role?.RoleName?.toLowerCase() ?? ''
    const kind = /web.*exec/.test(name) ? 'webExecution' : /cell.*(?:stack|cfn)/.test(name) ? 'cell' : /platform.*(?:stack|cfn)/.test(name) ? 'platform' : null
    if (kind !== 'webExecution') continue
    const explicit = history && roles[kind] === Role?.Arn
    if (explicit && !historicalOwnershipCompatible(Role.Tags)) conflict('FOUNDATION_BOOTSTRAP_HISTORICAL_ROLE_OWNER_CONFLICT', [Role.Arn])
    const matched = metadata(Role?.Tags)[tag] === candidate.owner || candidate.legacy && legacyOwnership(Role?.Tags) || explicit
    if (!matched) {
      if (candidate.legacy && /platform.*web.*exec/i.test(role.RoleName)) {
        conflict('FOUNDATION_BOOTSTRAP_LEGACY_ROLE_UNCONFIRMED', [role.RoleName])
      }
      continue
    }
    requireState(Role.Arn?.startsWith(`arn:aws:iam::${scope.account}:role/`) && Role.RoleName === role.RoleName, 'FOUNDATION_BOOTSTRAP_ROLE_SCOPE')
    if (!kind) continue // Publisher and tenant-opening roles are outside the three foundation roles.
    if (roles[kind] && roles[kind] !== Role.Arn) {
      const selected = runtimeRoleSelection && [Role.Arn, roles[kind]].every(arn =>
        [runtimeRoleSelection.from, runtimeRoleSelection.to].includes(arn))
      if (!selected) conflict('FOUNDATION_BOOTSTRAP_ROLE_AMBIGUOUS', [Role.Arn, roles[kind]])
      if (Role.Arn === runtimeRoleSelection.to) roles[kind] = Role.Arn
    } else roles[kind] = Role.Arn
    if (metadata(Role.Tags)[cellTag]) cellNames.add(metadata(Role.Tags)[cellTag])
  }
  if (cellNames.size > 1) conflict('FOUNDATION_BOOTSTRAP_CELL_AMBIGUOUS', [...cellNames])
  const coordination = historyCoordination ?? (table && !history?.coordinationTableId && (await request('dynamodb', 'describe-table', { TableName: table })).Table)
  if (table && (!history?.coordinationTableId || coordination)) requireState(coordination?.TableArn === `arn:aws:dynamodb:${region}:${scope.account}:table/${table}` && coordination.TableId,
    'FOUNDATION_BOOTSTRAP_COORDINATION_SCOPE')
  const cell = [...cellNames][0]
  const names = { ...history?.names, platform: candidate.platform, ...(cell && { cell }), ...(table && { coordination: table }) }
  let historicalRds = history?.rds
  if (historicalRds?.kmsKeyArn && !historicalRds.kmsMode && !active) {
    const result = await request('kms', 'describe-key', { KeyId: historicalRds.kmsKeyArn }).catch(error => {
      if (error.providerCode === 'NotFoundException') return null
      throw error
    })
    const key = result?.KeyMetadata
    if (key?.KeyManager === 'AWS') {
      requireState(key.Arn === historicalRds.kmsKeyArn && key.AWSAccountId === scope.account && scopedResource(scope, 'kms', key.Arn),
        'FOUNDATION_BOOTSTRAP_HISTORICAL_KMS_SCOPE')
      const aliases = await request('kms', 'list-aliases', { KeyId: key.KeyId })
      requireState(Array.isArray(aliases.Aliases) && !aliases.Truncated && aliases.Aliases.some(row =>
        row.AliasName === 'alias/aws/rds' && row.TargetKeyId === key.KeyId), 'FOUNDATION_BOOTSTRAP_HISTORICAL_KMS_ALIAS_UNCONFIRMED')
      historicalRds = { ...historicalRds, kmsMode: 'aws-managed-default' }
    }
  }
  const discovered = { environment: candidate.environment, prefix: candidate.prefix, names, roles,
    ...(coordination || history?.coordinationTableId ? { coordinationTableId: coordination?.TableId ?? history.coordinationTableId } : {}),
    ...(repository && { repository }), ...(history && { edge: history.edge, rds: historicalRds }),
    ...(vpcId || history?.network ? { network: { ...history?.network, ...(vpcId && { vpcId }) } } : {}) }
  return active ? recoverStackBindings(active, scope, request, coordination, discovered) : discovered
}
