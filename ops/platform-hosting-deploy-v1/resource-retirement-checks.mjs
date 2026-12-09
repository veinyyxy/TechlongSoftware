import { requireState } from './permanent-cli.mjs'

async function list(request, region, service, operation, input, field, marker = 'NextToken') {
  const items = []
  const seen = new Set()
  let cursor
  do {
    const page = await request(service, operation, { ...input, ...(cursor && { [marker]: cursor }) }, region)
    requireState(Array.isArray(page[field]), 'RESOURCE_DEPENDENCY_READ_UNCONFIRMED')
    items.push(...page[field])
    cursor = page[marker]
    requireState(!cursor || typeof cursor === 'string' && seen.size < 100 && !seen.has(cursor),
      'RESOURCE_DEPENDENCY_PAGINATION_UNCONFIRMED')
    if (cursor) seen.add(cursor)
  } while (cursor)
  return items
}

async function readOrAbsent(read, codes) {
  try { return await read() }
  catch (error) {
    if (codes.includes(error.providerCode)) return []
    throw error
  }
}

export function createRetirementChecks({ request, scope, observedAt, regions, settings }) {
  const readList = (region, service, api, input, field, marker) => list(request, region, service, api, input, field, marker)
  const lookups = new Map()
  const sharedRead = (key, read) => {
    if (!lookups.has(key)) lookups.set(key, read())
    return lookups.get(key)
  }
  const stacks = () => sharedRead('stacks', async () => (await Promise.all(regions.map(region =>
    readList(region, 'cloudformation', 'describe-stacks', {}, 'Stacks')))).flat()
    .filter(row => row.StackStatus !== 'DELETE_COMPLETE'))
  const clusters = region => sharedRead('ecs:' + region,
    () => readList(region, 'ecs', 'list-clusters', {}, 'clusterArns', 'nextToken'))
  const functions = region => sharedRead('lambda:' + region,
    () => readList(region, 'lambda', 'list-functions', {}, 'Functions', 'NextMarker'))

  async function checkAsset(item, observation, observed) {
    if (observation.state !== 'present') return
    const { kind, physicalId, region } = item
    if (kind === 'iam-role') {
      requireState(physicalId !== scope.principalArn, 'CANNOT_REMOVE_CURRENT_OPERATOR')
      requireState(!observation.lastUsedAt || Date.parse(observation.lastUsedAt) <= Date.parse(observedAt),
        'IAM_ROLE_USED_AFTER_INVENTORY')
      const services = observation.servicePrincipals ?? []
      if (services.includes('cloudformation.amazonaws.com')) {
        requireState(!(await stacks()).some(stack => stack.RoleARN === physicalId), 'IAM_ROLE_STILL_BOUND_TO_STACK')
      }
      if (services.includes('ecs-tasks.amazonaws.com')) {
        const current = await Promise.all(regions.map(clusters))
        requireState(!current.flat().length, 'IAM_ROLE_ECS_CONSUMERS_REQUIRE_REVIEW')
      }
      if (services.includes('lambda.amazonaws.com')) {
        const current = await Promise.all(regions.map(functions))
        requireState(!current.flat().some(func => func.Role === physicalId), 'IAM_ROLE_STILL_BOUND_TO_LAMBDA')
      }
    }
    if (kind === 'ecs-cluster' && observed.status === 'INACTIVE') {
      throw new Error('REVIEWED_INACTIVE_CLUSTER_IS_ACTIVE_AGAIN')
    }
    if (kind === 'acm-certificate') {
      requireState(observation.references?.length === 0, 'CERTIFICATE_STILL_IN_USE')
    }
    if (kind === 'network-interface') {
      requireState(!observation.providerManaged && !observation.associated, 'ENI_REQUIRES_SERVICE_SIDE_RELEASE')
    }
    if (kind === 'security-group') {
      const interfaces = await readList(region, 'ec2', 'describe-network-interfaces',
        { Filters: [{ Name: 'group-id', Values: [physicalId] }] }, 'NetworkInterfaces')
      requireState(!interfaces.length, 'SECURITY_GROUP_STILL_IN_USE')
    }
    if (kind === 'apigatewayv2-domain') requireState(observation.mappings === 0, 'API_DOMAIN_STILL_HAS_MAPPINGS')
    if (kind === 'apigatewayv2-vpc-link') {
      const apis = await readList(region, 'apigatewayv2', 'get-apis', {}, 'Items')
      for (const api of apis) {
        requireState(/^[a-z0-9]{5,32}$/.test(api.ApiId ?? ''), 'API_LINK_CONSUMER_READ_UNCONFIRMED')
        const integrations = await readList(region, 'apigatewayv2', 'get-integrations', { ApiId: api.ApiId }, 'Items')
        requireState(!integrations.some(integration => integration.ConnectionId === physicalId), 'API_LINK_STILL_REFERENCED')
      }
    }
    if (kind === 'ec2-key-pair') {
      const users = await readList(region, 'ec2', 'describe-instances',
        { Filters: [{ Name: 'key-name', Values: [item.data.keyName] },
          { Name: 'instance-state-name', Values: ['pending', 'running', 'stopping', 'stopped'] }] }, 'Reservations')
      requireState(!users.length, 'EC2_KEY_PAIR_STILL_REFERENCED')
    }
  }

  function parameterGroup(item) {
    const groups = (settings.parameterGroups ?? []).filter(group => group.region === item.region &&
      typeof group.prefix === 'string' && /^\/[\w.-]+\/[\w.-]+\/$/.test(group.prefix) && item.physicalId.startsWith(group.prefix))
    requireState(groups.length === 1, 'PARAMETER_CONSUMER_SCOPE_REQUIRED')
    return groups[0]
  }

  async function checkParameters(items) {
    const groups = new Set(items.map(parameterGroup))
    for (const group of groups) {
      const { region, vpcId, database, api } = group
      const cloudMap = new RegExp('^arn:aws:servicediscovery:' + region + ':' + scope.account + ':service/(srv-[a-z0-9]+)$')
        .exec(api?.cloudMapArn ?? '')
      requireState(/^vpc-[a-f0-9]{8,24}$/.test(vpcId ?? '') && /^[a-zA-Z][a-zA-Z0-9-]{1,62}$/.test(database ?? '') &&
        (!api || cloudMap && [api.id, api.vpcLink].every(value => /^[a-z0-9]{4,20}$/.test(value ?? ''))),
      'INVALID_PARAMETER_CONSUMER_SCOPE')
      const [availableClusters, ec2, db, integrations] = await Promise.all([
        clusters(region),
        readList(region, 'ec2', 'describe-instances', { Filters: [
          { Name: 'vpc-id', Values: [vpcId] }, { Name: 'instance-state-name', Values: ['running', 'pending'] },
        ] }, 'Reservations'),
        readOrAbsent(() => readList(region, 'rds', 'describe-db-instances', { DBInstanceIdentifier: database },
          'DBInstances', 'Marker'), ['DBInstanceNotFound', 'DBInstanceNotFoundFault']),
        api && readOrAbsent(() => readList(region, 'apigatewayv2', 'get-integrations', { ApiId: api.id }, 'Items'),
          ['NotFoundException']),
      ])
      requireState(availableClusters.length === 0 && ec2.length === 0 && db.length === 0,
        'PARAMETER_RUNTIME_REQUIRES_REVIEW')
      if (integrations?.length) {
        requireState(integrations.every(row => row.IntegrationType === 'HTTP_PROXY' && row.ConnectionType === 'VPC_LINK' &&
          row.ConnectionId === api.vpcLink && row.IntegrationUri === api.cloudMapArn), 'PARAMETER_API_TARGET_CHANGED')
        const instances = await readOrAbsent(() => readList(region, 'servicediscovery', 'list-instances',
          { ServiceId: cloudMap[1] }, 'Instances'), ['ServiceNotFound', 'ServiceNotFoundException'])
        requireState(!instances.length, 'PARAMETER_API_BACKEND_REQUIRES_REVIEW')
      }
    }
  }
  return { checkAsset, checkParameters }
}
