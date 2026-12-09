import { hash } from '../temporary-idle/environment-cfn.mjs'
import { isFirstOpenSharedRdsEndpoint } from '../../lib/deployments/execution/first-open-shared-rds.mjs'
import { branchEcrTarget } from '../releases/branch-ecr-target.mjs'

export const TARGET_SCHEMA = 'techlong/platform-deployment-target/v1'
export const OWNER_TAG = 'TechlongPlatformOwner'
export const sides = ['platform', 'cell']
export const digest = /^[a-f0-9]{64}$/
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const regionName = /^[a-z]{2}(?:-[a-z]+)+-\d+$/
const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
export const publicHostname = new RegExp(`^(?=.{1,253}$)(?:${label}\\.)+[a-z]{2,63}$`)
const stackName = /^[A-Za-z][A-Za-z0-9-]{1,127}$/
const ecrName = /^(?=.{2,256}$)[a-z0-9]+(?:[._/-][a-z0-9]+)*$/
const resourceName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const fields = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => allowed.includes(key))
const within = (host, zone) => host === zone || host.endsWith('.' + zone)
export const ec2Id = (prefix, value) => new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`).test(value ?? '')

function check(ok, field) {
  if (!ok) throw Error('PLATFORM_TARGET_' + field)
}

export function targetSecretPin(scope, pin, extra = []) {
  const { account, region } = scope
  const secretResource = typeof pin?.arn === 'string' ? pin.arn.split(':') : []
  check(fields(pin, ['arn', 'jsonKey', 'versionId', 'kmsKeyArn', ...extra]) && secretResource?.length === 7 &&
    secretResource.slice(0, 6).join(':') === `arn:aws:secretsmanager:${region}:${account}:secret` &&
    /^[A-Za-z0-9/_+=.@!-]+-[A-Za-z0-9]{6}$/.test(secretResource[6]) &&
    typeof pin.jsonKey === 'string' && /^[A-Za-z0-9_-]{0,64}$/.test(pin.jsonKey) &&
    /^[A-Za-z0-9-]{32,64}$/.test(pin.versionId ?? '') &&
    (pin.kmsKeyArn === undefined || scopedArn(scope, 'kms', pin.kmsKeyArn, `key/${uuid}`)), 'SECRET_PIN')
  return pin
}

function scopedArn({ account, region }, service, arn, pattern) {
  const prefix = `arn:aws:${service}:${region}:${account}:`
  return typeof arn === 'string' && arn.startsWith(prefix) && new RegExp(`^(?:${pattern})$`).test(arn.slice(prefix.length))
}

export function targetStackId(scope, name, id) {
  return scopedArn(scope, 'cloudformation', id, `stack/${name}/${uuid}`)
}

export function targetOwnsStack(target, side, stack, { requireTag = false } = {}) {
  const pinnedId = target.stackIds?.[side]
  return stack?.StackName === target.names[side] && targetStackId(target.scope, target.names[side], stack.StackId) &&
    stack.RoleARN === target.roles[side] && (!pinnedId || pinnedId === stack.StackId) &&
    ((!requireTag && pinnedId === stack.StackId) || stack.Tags?.some(tag => tag.Key === OWNER_TAG && tag.Value === target.owner))
}

export function targetImage(target, image) {
  const prefix = `${target.scope.account}.dkr.ecr.${target.scope.region}.amazonaws.com/${target.repository}@sha256:`
  return typeof image === 'string' && image.startsWith(prefix) && digest.test(image.slice(prefix.length))
}

export function readPermanentTarget(raw) {
  check(fields(raw, ['schema', 'mode', 'account', 'region', 'environment', 'principalArn', 'principalId', 'prefix', 'repository',
    'network', 'edge', 'rds', 'roles', 'names', 'coordinationTableId', 'stackIds', 'release', 'control', 'deletion', 'publication']) &&
    raw.schema === TARGET_SCHEMA && ['install', 'update'].includes(raw.mode), 'SCHEMA_OR_MODE')
  const { account, region, environment, principalArn, principalId, prefix, repository, network, edge, rds, roles } = raw
  const iam = (arn, roleOnly = false) => new RegExp(`^arn:aws:iam::${account}:${roleOnly ? 'role' : '(?:user|role)'}/[A-Za-z0-9+=,.@_/-]+$`).test(arn ?? '')
  check(/^\d{12}$/.test(account ?? '') && regionName.test(region ?? '') && !/^(cn|us-gov|us-iso)/.test(region) &&
    resourceName.test(environment ?? '') && environment.length <= 63 &&
    resourceName.test(prefix ?? '') && prefix.length <= 25 && iam(principalArn), 'ACCOUNT_REGION_OR_IDENTITY')
  check(fields(raw.names ?? {}, ['platform', 'cell', 'cluster', 'cellCluster', 'service', 'taskFamily', 'alb', 'mediaBucket',
    'mediaViewer', 'mediaOrigin', 'exports', 'coordination']), 'RESOURCE_NAMES')
  const names = { platform: `${prefix}-platform`, cell: `${prefix}-cell`, cluster: `${prefix}-web`, cellCluster: `${prefix}-cell`,
    service: `${prefix}-web`, taskFamily: `${prefix}-web`, alb: `${prefix}-alb`, mediaBucket: `${prefix}-files-${account}-${region}`,
    mediaViewer: `${prefix}-tenant-products`, mediaOrigin: `${prefix}-tenant-media`, exports: `${prefix}-shared-v1-`,
    coordination: `${prefix}-operations`, ...raw.names }
  check(Object.values(names).every(value => /^[A-Za-z0-9][A-Za-z0-9_-]{1,62}$/.test(value ?? '')) &&
    stackName.test(names.platform) && stackName.test(names.cell) && names.platform !== names.cell && names.cluster !== names.cellCluster &&
    names.alb.length <= 32 && resourceName.test(names.alb) && !names.alb.startsWith('internal-') &&
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(names.mediaBucket) && ecrName.test(repository ?? ''), 'RESOURCE_NAMES')
  const scope = { partition: 'aws', account, region, environment, stackName: names.platform, principalArn,
    ...(principalId !== undefined && { principalId }), coordinationTable: names.coordination }
  check(fields(roles, ['platform', 'cell', 'webExecution']) && ['platform', 'cell', 'webExecution'].every(side => iam(roles[side], true)), 'ROLE_ARNS')
  check(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(raw.coordinationTableId ?? ''), 'COORDINATION_TABLE_ID')
  const stackIds = raw.stackIds
  check(raw.mode === 'install' ? stackIds === undefined : fields(stackIds, sides) &&
    sides.every(side => targetStackId(scope, names[side], stackIds[side])), 'STACK_IDS')
  check(fields(edge, ['domain', 'tenantDomain', 'hostedZoneId', 'zoneName', 'certificateArn', 'trustStoreArn']) &&
    [edge.domain, edge.tenantDomain, edge.zoneName].every(value => publicHostname.test(value ?? '')) &&
    edge.domain !== edge.tenantDomain && within(edge.domain, edge.zoneName) && within(edge.tenantDomain, edge.zoneName) &&
    /^[A-Z0-9]{4,32}$/.test(edge.hostedZoneId ?? '') && scopedArn(scope, 'acm', edge.certificateArn, `certificate/${uuid}`) &&
    scopedArn(scope, 'elasticloadbalancing', edge.trustStoreArn, 'truststore/[A-Za-z0-9-]+/[a-f0-9]{16}'), 'DOMAIN_OR_EDGE')
  check(fields(network, ['vpcId', 'internetGatewayId', 'vpcCidr', 'zones', 'publicSubnets', 'databaseSubnets', 'gatewayEndpoints', 'applicationRouteTableId']) &&
    ec2Id('vpc', network.vpcId) && ec2Id('igw', network.internetGatewayId) && Array.isArray(network.zones) &&
    network.zones.length === 2 && network.zones[0] !== network.zones[1] && network.zones.every(zone =>
      typeof zone === 'string' && zone.startsWith(region) && /^[a-z]$/.test(zone.slice(region.length))) &&
    (!network.applicationRouteTableId || ec2Id('rtb', network.applicationRouteTableId)) &&
    fields(network.gatewayEndpoints ?? {}, ['s3', 'dynamodb']) && Object.values(network.gatewayEndpoints ?? {}).every(item =>
      fields(item, ['id', 'policySha256']) && ec2Id('vpce', item.id) && digest.test(item.policySha256 ?? '') &&
      network.applicationRouteTableId), 'NETWORK_SCOPE')
  const instanceId = rds?.identifier ?? `${prefix}-control-pg16`
  check(fields(rds, ['identifier', 'kmsKeyArn', 'ca']) && resourceName.test(instanceId) && instanceId.length <= 63 &&
    scopedArn(scope, 'kms', rds.kmsKeyArn, `key/${uuid}`) && fields(rds.ca, ['sha256', 'pin']) && digest.test(rds.ca.sha256 ?? ''), 'RDS_SCOPE')
  targetSecretPin(scope, rds.ca.pin)
  const deletion = raw.deletion
  if (deletion) {
    check(iam(deletion.principalArn) && deletion.principalArn !== principalArn &&
      (!deletion.platformStackId || deletion.platformStackId === stackIds?.platform) && stackIds, 'DELETION_SCOPE')
  }
  const owner = hash([scope.partition, account, region, environment, names.platform, names.cell])
  const publication = raw.publication === undefined ? undefined : branchEcrTarget({ account, region, repository, publication: raw.publication })
  return { scope, names, repository, network, edge, roles, stackIds, owner, mode: raw.mode,
    rds: { ...rds, identifier: instanceId }, coordinationTableId: raw.coordinationTableId, deletion, publication }
}

export function targetReleaseInputs(raw, target = readPermanentTarget(raw)) {
  const { release, control } = raw
  if (release) check(fields(release, ['image', 'sourceCommit']) && targetImage(target, release.image) &&
    /^[a-f0-9]{40}$/.test(release.sourceCommit ?? ''), 'ECR_IMAGE')
  if (control) {
    check(fields(control, ['host', 'database', 'logins']) && control.database === 'techlong_control' &&
      isFirstOpenSharedRdsEndpoint(control.host, target.rds.identifier, target.scope.region) &&
      fields(control.logins, ['web', 'stripe']) && control.logins.web?.role === 'techlong_platform_web_acceptance_v1' &&
      control.logins.stripe?.role === 'techlong_sandbox_first_purchase_webhook', 'CONTROL_DATABASE')
    for (const login of Object.values(control.logins)) targetSecretPin(target.scope, login, ['role'])
    check(new Set([target.rds.ca.pin.arn, control.logins.web.arn, control.logins.stripe.arn]).size === 3, 'SECRET_ROLE_COLLISION')
  }
  return { release, control }
}

export function configuredPlatformScope(config, operation) {
  if (config.target === undefined) return config.scope
  const target = readPermanentTarget(config.target)
  check(hash(config.scope) === hash(target.scope) && config.coordinationTableId === target.coordinationTableId, 'CONFIG_SCOPE')
  targetReleaseInputs(config.target, target)
  if (operation !== 'delete') return target.scope
  check(target.deletion, 'DELETION_REQUIRED')
  const { principalId: unused, ...scope } = target.scope
  const { principalArn, principalId } = target.deletion
  return { ...scope, principalArn, ...(principalId !== undefined && { principalId }) }
}

export function configuredPlatformDeletion(raw) {
  const target = readPermanentTarget(raw)
  const { deletion, scope, stackIds, roles, network, edge, rds, repository } = target
  check(deletion && stackIds && (!deletion.inventory || deletion.inventory === 'scoped'), 'DELETION_SCOPE')
  const principals = [scope.principalArn, ...Object.values(roles)]
  const protectedIds = [scope.coordinationTable, network.vpcId, network.internetGatewayId, network.applicationRouteTableId,
    ...Object.values(network.gatewayEndpoints ?? {}).map(endpoint => endpoint.id), edge.hostedZoneId, '/hostedzone/' + edge.hostedZoneId,
    edge.certificateArn, edge.trustStoreArn, rds.kmsKeyArn, repository, ...principals,
    `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${scope.coordinationTable}`,
    `arn:aws:ecr:${scope.region}:${scope.account}:repository/${repository}`,
    ...principals.map(arn => arn.split('/').at(-1)), rds.ca.pin.arn]
  const isProtected = value => value && protectedIds.includes(value)
  const assets = [...(deletion.assets ?? [])]
  // Login pins are provided out of stack. List their disposition explicitly even
  // when the operator did not claim exclusive ownership for permanent removal.
  for (const pin of Object.values(raw.control?.logins ?? {})) {
    const claim = assets.find(item => item.kind === 'secret' && item.physicalId === pin.arn)
    if (!claim) assets.push({ kind: 'secret', region: scope.region, physicalId: pin.arn, ownership: 'shared-association',
      action: 'retain', consumers: [], evidenceSha256: hash(pin), identitySha256: hash({ kind: 'secret', physicalId: pin.arn, data: { arn: pin.arn } }) })
  }
  for (const asset of assets) {
    check(asset.action === 'retain' || !isProtected(asset.physicalId), 'SHARED_DELETION_RESOURCE')
  }
  check(deletion.freeze?.skipDatabaseDrain !== true && (!deletion.freeze?.controlDatabase ||
    deletion.freeze.controlDatabase.identifier === rds.identifier && isFirstOpenSharedRdsEndpoint(deletion.freeze.controlDatabase.host,
      rds.identifier, scope.region)), 'DELETION_DATABASE_SCOPE')
  check((deletion.databases ?? []).every(db => db.instanceIdentifier === rds.identifier), 'DELETION_DATABASE_SCOPE')
  const stacks = [...(deletion.stacks ?? [])]
  for (const id of Object.values(stackIds)) {
    const claim = stacks.find(row => row.stackId === id)
    if (claim) check(claim.mode === 'exclusive', 'DELETION_STACK_SCOPE')
    else stacks.push({ stackId: id, mode: 'exclusive', evidenceSha256: hash([target.owner, id]) })
  }
  return { settings: { ...deletion, assets, inventory: 'scoped', platformStackId: stackIds.platform, stacks,
    deployPrincipalArn: scope.principalArn, runtimePrincipalArns: [...new Set([...principals, ...(deletion.runtimePrincipalArns ?? [])])] },
  isProtected }
}
