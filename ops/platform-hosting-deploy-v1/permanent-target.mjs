import { hash } from '../temporary-idle/environment-cfn.mjs'
import { isFirstOpenSharedRdsEndpoint } from '../../lib/deployments/execution/first-open-shared-rds.mjs'
import { branchEcrTarget } from '../releases/branch-ecr-target.mjs'
import { ipv4Range } from '../aws-sandbox/first-open-shared-dedicated-network.mjs'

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
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const fields = (value, allowed) => isRecord(value) && Object.keys(value).every(key => allowed.includes(key))
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value)
const within = (host, zone) => host === zone || host.endsWith('.' + zone)
export const ec2Id = (prefix, value) => new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`).test(value ?? '')

function check(ok, field) {
  if (!ok) throw Error('PLATFORM_TARGET_' + field)
}

const secretPinFields = ['arn', 'jsonKey', 'versionId', 'kmsKeyArn']
const secretVersionId = value => matches(/^[A-Za-z0-9-]{32,64}$/, value)
const secretJsonKey = value => matches(/^[A-Za-z0-9_-]{0,64}$/, value)

function secretArn(scope, arn) {
  const { account, region } = scope
  const secretResource = typeof arn === 'string' ? arn.split(':') : []
  return secretResource.length === 7 &&
    secretResource.slice(0, 6).join(':') === `arn:aws:secretsmanager:${region}:${account}:secret` &&
    /^[A-Za-z0-9/_+=.@!-]+-[A-Za-z0-9]{6}$/.test(secretResource[6])
}

export function targetSecretPin(scope, pin, extra = []) {
  check(fields(pin, [...secretPinFields, ...extra]) && secretArn(scope, pin.arn) &&
    secretJsonKey(pin.jsonKey) && secretVersionId(pin.versionId) &&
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
    (stack.RoleARN ?? null) === (target.roles[side] ?? null) && (!pinnedId || pinnedId === stack.StackId) &&
    ((!requireTag && pinnedId === stack.StackId) || stack.Tags?.some(tag => tag.Key === OWNER_TAG && tag.Value === target.owner))
}

export function targetImage(target, image) {
  const prefix = `${target.scope.account}.dkr.ecr.${target.scope.region}.amazonaws.com/${target.repository}@sha256:`
  return typeof image === 'string' && image.startsWith(prefix) && digest.test(image.slice(prefix.length))
}

const targetKeys = ['schema', 'mode', 'account', 'region', 'environment', 'principalArn', 'principalId', 'prefix', 'repository',
  'network', 'edge', 'rds', 'roles', 'names', 'coordinationTableId', 'stackIds', 'release', 'control', 'deletion', 'publication', 'firstOpen', 'stripe']
const nameKeys = ['platform', 'cell', 'cluster', 'cellCluster', 'service', 'taskFamily', 'alb', 'mediaBucket',
  'mediaViewer', 'mediaOrigin', 'exports', 'coordination']
const iamPrincipal = /^arn:aws:iam::(\d{12}):(user|role)\/[A-Za-z0-9+=,.@_/-]+$/
const iamInAccount = (account, arn, roleOnly = false) => {
  const parts = typeof arn === 'string' && iamPrincipal.exec(arn)
  return parts && parts[1] === account && (!roleOnly || parts[2] === 'role')
}

function validateFirstOpen(diagnostics, scope, firstOpen, prefix, independentStripe) {
  if (firstOpen === undefined) return undefined
  const { add, shape } = diagnostics
  const code = 'PLATFORM_TARGET_FIRST_OPEN'
  const roles = ['webRoleArn', 'provisionerRoleArn', 'cloudFormationRoleArn', 'tenantExecutionRoleArn']
  shape(firstOpen, [...roles, 'cleanupCallerArn', 'tenantImage', 'tenantStackPrefix', 'tenantMediaRolePrefix',
    'ownershipTableArn', 'baselineBucket', 'controlPublicKey', 'stripePublishableKey', 'stripe', 'stripeDraining', 'installation', 'enabled', 'tenantReleaseCandidate'], 'firstOpen', code)
  add(firstOpen?.enabled === undefined || typeof firstOpen.enabled === 'boolean', 'firstOpen.enabled',
    'The opening switch must be a boolean.', 'Set true after supplying the approved environment bindings.', code)
  if (firstOpen?.enabled === true) {
    add(Boolean(firstOpen.installation), 'firstOpen.installation', 'Opening requires environment installation references.',
      'Supply the environment baseline, credential references, media boundary and cleanup policy.', code)
  }
  for (const name of roles) {
    add(iamInAccount(scope.account, firstOpen?.[name], true), `firstOpen.${name}`,
      'Role is missing or belongs to a different AWS account.', 'Supply the exact approved IAM role ARN.', code)
  }
  add(new Set(roles.map(name => firstOpen?.[name])).size === roles.length, 'firstOpen',
    'Opening roles must have distinct identities.', 'Use separated roles for the Web task, provisioner, task execution and CloudFormation.', code)
  add(iamInAccount(scope.account, firstOpen?.cleanupCallerArn), 'firstOpen.cleanupCallerArn',
    'Cleanup identity is missing or belongs to a different AWS account.', 'Supply the exact approved cleanup identity.', code)
  const registry = `${scope.account}.dkr.ecr.${scope.region}.amazonaws.com/`
  const [repository, imageDigest] = (typeof firstOpen?.tenantImage === 'string' && firstOpen.tenantImage.startsWith(registry)
    ? firstOpen.tenantImage.slice(registry.length) : '').split('@sha256:')
  add(matches(ecrName, repository) && matches(digest, imageDigest) &&
    firstOpen.tenantImage === `${registry}${repository}@sha256:${imageDigest}`, 'firstOpen.tenantImage',
  'The tenant image has no pinned digest in the target registry.', 'Supply the immutable ECR image URI for this account and region.', code)
  if (firstOpen?.tenantReleaseCandidate !== undefined) {
    const candidate = firstOpen.tenantReleaseCandidate
    add(isRecord(candidate) && candidate.schema === 'techlong/stored-release-candidate/v1' &&
      matches(digest, candidate.candidateSha256) && candidate.policy?.imageRepository === registry + repository &&
      candidate.build?.imageRepository === registry + repository,
    'firstOpen.tenantReleaseCandidate', 'Release candidate does not match the target tenant image repository.',
    'Supply the reviewed tenant build evidence for this environment.', code)
  }
  add(firstOpen?.tenantStackPrefix === undefined || matches(/^[A-Za-z][A-Za-z0-9-]{0,103}-$/, firstOpen.tenantStackPrefix),
    'firstOpen.tenantStackPrefix', 'Tenant stack prefix cannot form safe stack names.', 'Use a stack name prefix ending in a hyphen.', code)
  add(firstOpen?.tenantMediaRolePrefix === undefined || matches(/^[A-Za-z][A-Za-z0-9-]{0,30}-$/, firstOpen.tenantMediaRolePrefix),
    'firstOpen.tenantMediaRolePrefix', 'Tenant media role prefix is invalid.', 'Use an IAM role name prefix ending in a hyphen.', code)
  add(scopedArn(scope, 'dynamodb', firstOpen?.ownershipTableArn, 'table/[A-Za-z0-9_.-]{3,255}'), 'firstOpen.ownershipTableArn',
    'Ownership table is missing or outside the target account and region.', 'Use the exact ARN of the approved tenant ownership table.', code)
  add(matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, firstOpen?.baselineBucket), 'firstOpen.baselineBucket',
    'Baseline bucket name is invalid.', 'Supply the approved tenant baseline S3 bucket name.', code)
  try {
    targetSecretPin(scope, firstOpen?.controlPublicKey)
  } catch {
    add(false, 'firstOpen.controlPublicKey', 'The public-key Secret ARN or fixed version is invalid.',
      'Supply arn, jsonKey and versionId in the target account and region.', code)
  }
  add(matches(/^pk_(test|live)_[A-Za-z0-9]{16,}$/, firstOpen?.stripePublishableKey), 'firstOpen.stripePublishableKey',
    'The tenant workload requires its own valid public Stripe integration key.', 'Use the reviewed tenant public key.', code)
  if (firstOpen?.stripe !== undefined) {
    const stripe = firstOpen.stripe
    shape(stripe, ['secretKey', 'webhookSecret'], 'firstOpen.stripe', code)
    for (const name of ['secretKey', 'webhookSecret']) {
      try {
        const pin = targetSecretPin(scope, stripe?.[name])
        if (pin.arn === firstOpen.controlPublicKey?.arn) throw Error('STRIPE_PIN_PURPOSE')
      } catch {
        add(false, `firstOpen.stripe.${name}`, 'The Stripe Secret pin is invalid, outside the environment, or used for the control key.',
          'Supply an approved ARN, JSON key and exact version for this Stripe purpose.', code)
      }
    }
    if (stripe?.secretKey?.arn && stripe.secretKey.arn === stripe.webhookSecret?.arn) {
      add(stripe.secretKey.versionId === stripe.webhookSecret.versionId && stripe.secretKey.kmsKeyArn === stripe.webhookSecret.kmsKeyArn &&
        stripe.secretKey.jsonKey && stripe.webhookSecret.jsonKey && stripe.secretKey.jsonKey !== stripe.webhookSecret.jsonKey,
      'firstOpen.stripe', 'Both Stripe pins reference the same Secret without distinct keys in the same version.',
      'Select distinct JSON keys at one version, or use separate Secrets.', code)
    }
  }
  add(firstOpen?.stripeDraining === undefined || firstOpen.stripeDraining === true && Boolean(firstOpen.stripe),
    'firstOpen.stripeDraining', 'Drain requires the existing legacy Stripe binding.',
    'Use foundation:prepare --drain-stripe with the current Stripe pins.', code)
  if (firstOpen?.installation !== undefined) {
    const item = firstOpen.installation
    shape(item, ['baselineVersions', 'control', 'bootstrapLogin', 'bootstrapSeed', 'tenantPayment', 'mediaRoleBoundaryArn',
      'tenantExecutionRoleBoundaryArn', 'cleanup'],
      'firstOpen.installation', code)
    shape(item?.cleanup, ['failedResourceRetentionSeconds'], 'firstOpen.installation.cleanup', code)
    const retention = item?.cleanup?.failedResourceRetentionSeconds
    add(Number.isSafeInteger(retention) && retention >= 600 && retention <= 604_800, 'firstOpen.installation.cleanup.failedResourceRetentionSeconds',
      'Failed-resource retention must be between 600 and 604800 seconds.', 'Set the approved retention applied after the execution window.', code)
    add(typeof item?.mediaRoleBoundaryArn === 'string' && item.mediaRoleBoundaryArn.startsWith(`arn:aws:iam::${scope.account}:policy/`) &&
      /^[A-Za-z0-9+=,.@_/-]+$/.test(item.mediaRoleBoundaryArn.split(':policy/')[1]), 'firstOpen.installation.mediaRoleBoundaryArn',
    'The tenant media permission boundary is outside the target account or missing.', 'Supply the exact reviewed managed policy ARN.', code)
    const executionBoundary = item?.tenantExecutionRoleBoundaryArn
    add((firstOpen.enabled !== true && executionBoundary === undefined) ||
      (typeof executionBoundary === 'string' && executionBoundary.startsWith(`arn:aws:iam::${scope.account}:policy/`) &&
      /^[A-Za-z0-9+=,.@_/-]+$/.test(executionBoundary.split(':policy/')[1]) && executionBoundary !== item.mediaRoleBoundaryArn),
    'firstOpen.installation.tenantExecutionRoleBoundaryArn', 'The tenant execution boundary must be separate and in the target account.',
    'Supply the exact tenant runtime Secret injection permission boundary ARN.', code)
    const payment = item?.tenantPayment
    shape(payment, payment?.mode === 'test' ? ['mode', 'pin'] : ['mode'], 'firstOpen.installation.tenantPayment', code)
    add(payment?.mode === 'tenant-authorized' || payment?.mode === 'test' &&
      (independentStripe !== undefined || firstOpen.stripePublishableKey?.startsWith('pk_test_')),
      'firstOpen.installation.tenantPayment.mode', 'Specify authorized tenant payments or a test tenant payment pin.',
      'Use tenant-authorized for independently authorized tenant payments.', code)
  }
  return { tenantStackPrefix: `${prefix}-`, tenantMediaRolePrefix: `${prefix}-media-`, ...firstOpen }
}

export function platformStripePins(target) {
  const config = platformStripeSettings(target)
  return config?.enabled ? [config.secretKey, config.webhookSecret].filter(Boolean) : []
}
export const platformStripeAccessPins = target => [...platformStripePins(target), ...Object.values(target.stripe?.previous ?? {})]

export function platformStripeSettings(target) {
  if (target.stripe !== undefined) return target.stripe
  if (!target.firstOpen?.stripe) return null
  const publishableKey = target.firstOpen.stripePublishableKey
  return { enabled: true, legacy: true, mode: publishableKey.split('_')[1], publishableKey,
    draining: target.firstOpen.stripeDraining === true, ...target.firstOpen.stripe }
}

export function platformStripeMode(target) {
  const stripe = platformStripeSettings(target)
  return stripe?.enabled ? stripe.mode : null
}

export const platformPurchaseMode = target => target.firstOpen ? platformStripeMode(target) : null
export const stripePinKeys = Object.freeze({ secretKey: 'secret_key', webhookSecret: 'webhook_secret' })
export const stripeSecretName = (target, key, mode = platformStripeMode(target)) =>
  `${target.prefix}/platform-web/stripe-${key === 'secretKey' ? 'api' : 'webhook'}-${mode}`

function validateStripe(diagnostics, scope, raw, firstOpen, prepare) {
  if (raw.stripe === undefined) return undefined
  const { add, shape } = diagnostics
  const stripe = raw.stripe
  const code = 'PLATFORM_TARGET_STRIPE'
  if (!shape(stripe, stripe?.enabled === false ? ['enabled'] :
    ['enabled', 'mode', 'publishableKey', ...Object.keys(stripePinKeys), 'previous', 'draining'], 'stripe', code)) return undefined
  add(typeof stripe.enabled === 'boolean', 'stripe.enabled', 'Set Stripe enabled to true or false.', 'Use a boolean value.', code)
  if (!stripe.enabled) return stripe
  add(stripe.draining === undefined || stripe.draining === true, 'stripe.draining', 'Invalid Stripe drain state.',
    'Use foundation:prepare --drain-stripe to stop new checkouts and retain the webhook.', code)
  add(['test', 'live'].includes(stripe.mode), 'stripe.mode', 'Stripe mode must be test or live.', 'Use the matching Stripe Dashboard mode.', code)
  add(matches(/^pk_(test|live)_[A-Za-z0-9_]{8,256}$/, stripe.publishableKey) && stripe.publishableKey.split('_')[1] === stripe.mode,
    'stripe.publishableKey', 'Publishable key does not match the selected mode.', 'Copy the publishable key of the selected mode.', code)
  const otherArns = [raw.rds?.ca?.pin?.arn, ...Object.values(raw.control?.logins ?? {}).map(pin => pin?.arn),
    firstOpen?.controlPublicKey?.arn, firstOpen?.installation?.tenantPayment?.pin?.arn,
    firstOpen?.installation?.bootstrapLogin?.arn, firstOpen?.installation?.bootstrapSeed?.arn, firstOpen?.installation?.control?.credentials?.arn]
  for (const [key, jsonKey] of Object.entries(stripePinKeys)) {
    const checkPin = (pin, field) => {
      let valid = false
      try { valid = targetSecretPin(scope, pin).jsonKey === jsonKey && !otherArns.includes(pin.arn) } catch { /* report field */ }
      add(valid, field, 'Stripe requires a scoped, fixed, purpose-specific Secret.', 'Use the reference generated by foundation:prepare.', code)
    }
    if (stripe[key] !== undefined || !prepare) checkPin(stripe[key], `stripe.${key}`)
    if (stripe.previous?.[key]) {
      const pin = stripe.previous[key]
      checkPin(pin, `stripe.previous.${key}`)
      add(pin.arn === stripe[key]?.arn && pin.kmsKeyArn === stripe[key]?.kmsKeyArn && pin.versionId !== stripe[key]?.versionId,
        `stripe.previous.${key}`, 'Rollback pin must use a different version of the same Secret.', 'Use the pin retained by the approved rotation.', code)
    }
    if (firstOpen?.stripe?.[key]) add(stripe[key] && hash(firstOpen.stripe[key]) === hash(stripe[key]), `stripe.${key}`,
      'Top-level and legacy Stripe references conflict.', 'Retain the old materials as history and remove legacy platform Stripe configuration before conversion.', code)
  }
  if (stripe.previous !== undefined) shape(stripe.previous, Object.keys(stripePinKeys), 'stripe.previous', code)
  add(!firstOpen?.stripePublishableKey || firstOpen.stripePublishableKey === stripe.publishableKey || !firstOpen.stripe,
    'stripe.publishableKey', 'Top-level and legacy Stripe keys conflict.', 'Use one platform Stripe configuration.', code)
  add(Boolean(firstOpen?.stripe) || firstOpen?.stripePublishableKey !== stripe.publishableKey,
    'stripe.publishableKey', 'The platform payment configuration reuses the tenant public key.', 'Use the platform account public key.', code)
  add(!stripe.secretKey || !stripe.webhookSecret || stripe.secretKey.arn !== stripe.webhookSecret.arn,
    'stripe', 'API and webhook secrets must be separate resources.', 'Prepare the two independent Stripe Secrets.', code)
  return stripe
}

function targetDiagnostics() {
  const issues = []
  let firstCode
  const add = (valid, field, reason, fix, code) => {
    if (!valid) {
      firstCode ??= code
      issues.push({ field, reason, fix })
    }
    return valid
  }
  const shape = (value, keys, field, code) => add(fields(value, keys), field, 'Expected an object with only supported fields.',
    `Use the documented object fields (${keys.join(', ')}).`, code)
  const finish = prepare => {
    if (issues.length) throw Object.assign(Error(prepare ? 'PLATFORM_TARGET_VALIDATION' : firstCode), { issues })
  }
  return { add, shape, finish }
}

function validateEdge(diagnostics, scope, edge, prepare) {
  const { add, shape } = diagnostics
  const code = 'PLATFORM_TARGET_DOMAIN_OR_EDGE'
  shape(edge, ['domain', 'tenantDomain', 'hostedZoneId', 'zoneName', 'certificateArn', 'trustStoreArn'], 'edge', code)
  const validZone = add(matches(publicHostname, edge?.zoneName), 'edge.zoneName', 'A valid public DNS zone name is required.',
    'Use a lowercase zone such as example.net, without a trailing dot.', code)
  for (const key of ['domain', 'tenantDomain']) {
    const label = key === 'domain' ? 'platform hostname' : 'tenant wildcard base hostname'
    add(matches(publicHostname, edge?.[key]) && (!validZone || within(edge[key], edge.zoneName)), `edge.${key}`,
      `The ${label} must be a DNS hostname inside edge.zoneName.`, 'Use a lowercase hostname without a protocol, path or wildcard.', code)
  }
  add(edge?.domain === undefined || edge.domain !== edge.tenantDomain, 'edge.tenantDomain', 'Platform and tenant hostnames must differ.',
    'Choose a separate wildcard base hostname for tenants.', code)
  const relatedFields = [
    ['hostedZoneId', matches(/^[A-Z0-9]{4,32}$/, edge?.hostedZoneId), 'Set a Route 53 hosted zone ID without a /hostedzone/ prefix.'],
    ['certificateArn', scopedArn(scope, 'acm', edge?.certificateArn, `certificate/${uuid}`), 'Set an ACM certificate ARN in account and region.'],
  ]
  for (const [key, valid, fix] of relatedFields) {
    add(valid || (prepare && edge?.[key] === null), `edge.${key}`, 'The foundation resource reference is missing or invalid.',
      prepare ? `${fix} Use null to let foundation:prepare find it.` : `${fix} Run foundation:prepare if the field is null.`, code)
  }
  add(edge?.trustStoreArn == null || scopedArn(scope, 'elasticloadbalancing', edge.trustStoreArn,
    'truststore/[A-Za-z0-9-]+/[a-f0-9]{16}'), 'edge.trustStoreArn',
  'The optional historical ALB Trust Store ARN is outside the target account or region.',
  'Omit the field for a fresh environment or retain the exact historical ARN for retirement.', code)
}

function validateNetwork(diagnostics, network, region, automatic, allowUnresolvedIds = automatic) {
  const { add, shape } = diagnostics
  const code = 'PLATFORM_TARGET_NETWORK_SCOPE'
  shape(network, ['vpcId', 'internetGatewayId', 'vpcCidr', 'zones', 'publicSubnets', 'databaseSubnets', 'gatewayEndpoints',
    'applicationRouteTableId', 'reservedCidrs'], 'network', code)
  const unspecified = value => automatic && value == null
  add((allowUnresolvedIds && network?.vpcId == null) || ec2Id('vpc', network?.vpcId), 'network.vpcId', 'The VPC ID is missing or invalid.',
    'Use the prepared VPC ID, or let foundation:prepare select it for a new environment.', code)
  add((allowUnresolvedIds && network?.internetGatewayId == null) || ec2Id('igw', network?.internetGatewayId), 'network.internetGatewayId',
    'The Internet Gateway ID is missing or invalid.', 'Use the prepared gateway ID, or let foundation:prepare select it for a new environment.', code)
  const zoneName = zone => typeof zone === 'string' && typeof region === 'string' && zone.startsWith(region) &&
    /^[a-z]$/.test(zone.slice(region.length))
  const namedZones = Array.isArray(network?.zones) ? network.zones.filter(zone => zone != null) : []
  const completeZones = add(unspecified(network?.zones) || (Array.isArray(network?.zones) &&
    (automatic ? network.zones.length <= 2 : network.zones.length === 2) &&
    network.zones.every(zone => unspecified(zone) || zoneName(zone)) && new Set(namedZones).size === namedZones.length),
  'network.zones', 'The availability zones must be distinct standard zones in the target region.',
  'Supply the reviewed zones, or let foundation:prepare fill missing zones for a new environment.', code) && namedZones.length === 2
  const parsedRange = (value, maximumPrefix, field, minimumPrefix = 16) => {
    try {
      return ipv4Range(value, maximumPrefix, minimumPrefix)
    } catch {
      add(false, field, `The IPv4 CIDR must be aligned and have a prefix between ${minimumPrefix} and ${maximumPrefix}.`,
        'Supply a valid IPv4 CIDR with all host bits zero.', code)
    }
  }
  const vpcRange = unspecified(network?.vpcCidr) ? undefined : parsedRange(network?.vpcCidr, 28, 'network.vpcCidr')
  const reserves = network?.reservedCidrs ?? []
  const reserved = add(Array.isArray(reserves), 'network.reservedCidrs', 'Reserved ranges must be an array of IPv4 CIDRs.',
    'List the ranges that deployment subnets must avoid, or omit the field.', code)
    ? reserves.map((cidr, i) => parsedRange(cidr, 32, `network.reservedCidrs.${i}`, 0)).filter(Boolean) : []
  const checkedSubnets = []
  for (const [group, maximumPrefix] of [['publicSubnets', 27], ['databaseSubnets', 28]]) {
    const key = `network.${group}`
    const subnets = network?.[group]
    if (unspecified(subnets)) continue
    if (!add(Array.isArray(subnets) && (automatic ? subnets.length <= 2 : subnets.length === 2), key,
      'Each subnet group uses two definitions when fully prepared.', 'Supply the reviewed subnets or use foundation:prepare for a new environment.', code)) continue
    for (const [position, subnet] of subnets.entries()) {
      if (unspecified(subnet)) continue
      const item = `${key}.${position}`
      shape(subnet, ['availabilityZone', 'cidrBlock'], item, code)
      add(unspecified(subnet?.availabilityZone) || (zoneName(subnet?.availabilityZone) &&
        (!completeZones || namedZones.includes(subnet.availabilityZone)) &&
        !subnets.slice(0, position).some(other => other?.availabilityZone === subnet.availabilityZone)), `${item}.availabilityZone`,
      'Each subnet pair must use each configured availability zone once.', 'Set a distinct availability zone from network.zones.', code)
      const cidr = unspecified(subnet?.cidrBlock) ? undefined : parsedRange(subnet?.cidrBlock, maximumPrefix, `${item}.cidrBlock`)
      if (cidr) {
        add(!vpcRange || (cidr.start >= vpcRange.start && cidr.end <= vpcRange.end), `${item}.cidrBlock`, 'The subnet lies outside the VPC CIDR.',
          'Use a subnet CIDR located inside network.vpcCidr.', code)
        add(reserved.every(range => cidr.start > range.end || cidr.end < range.start), `${item}.cidrBlock`,
          'The subnet overlaps a reserved CIDR.', 'Use a subnet outside network.reservedCidrs.', code)
        for (const previous of checkedSubnets) {
          add(cidr.start > previous.range.end || cidr.end < previous.range.start, `${item}.cidrBlock`,
            `The subnet overlaps ${previous.field}.`, 'Use a CIDR that does not overlap another subnet.', code)
        }
        checkedSubnets.push({ field: `${item}.cidrBlock`, range: cidr })
      }
    }
  }
  add(!network?.applicationRouteTableId || ec2Id('rtb', network.applicationRouteTableId), 'network.applicationRouteTableId',
    'The application route table ID is invalid.', 'Use the ID of the application route table, or omit it for a new table.', code)
  const endpoints = network?.gatewayEndpoints ?? {}
  if (shape(endpoints, ['s3', 'dynamodb'], 'network.gatewayEndpoints', code)) {
    for (const [service, pin] of Object.entries(endpoints)) {
      const path = `network.gatewayEndpoints.${service}`
      shape(pin, ['id', 'policySha256'], path, code)
      add(ec2Id('vpce', pin?.id), `${path}.id`, 'The Gateway endpoint ID is missing or invalid.', 'Use the existing endpoint ID in the target VPC.', code)
      add(matches(digest, pin?.policySha256), `${path}.policySha256`, 'The gateway policy SHA-256 is missing or invalid.',
        'Supply the reviewed endpoint policy SHA-256 as 64 lowercase hex characters.', code)
      add(Boolean(network.applicationRouteTableId), 'network.applicationRouteTableId', 'Existing Gateway endpoints require a route table pin.',
        'Set the reviewed dedicated application route table ID.', code)
    }
  }
}

export function validatePreparedNetwork(network, region) {
  const diagnostics = targetDiagnostics()
  // Resource discovery can still be pending while the address plan is complete.
  validateNetwork(diagnostics, network, region, false, true)
  diagnostics.finish(true)
}

function validateRds(diagnostics, scope, rds, instanceId, prepare) {
  const { add, shape } = diagnostics
  const code = 'PLATFORM_TARGET_RDS_SCOPE'
  const secretCode = 'PLATFORM_TARGET_SECRET_PIN'
  shape(rds, ['identifier', 'kmsKeyArn', 'kmsMode', 'ca'], 'rds', code)
  add(matches(resourceName, instanceId) && instanceId.length <= 63, 'rds.identifier', 'The RDS identifier is invalid.',
    'Use a lowercase identifier up to 63 characters, or omit it to derive the name from prefix.', code)
  add(rds?.kmsMode === undefined || ['aws-managed-default', 'customer-managed'].includes(rds.kmsMode), 'rds.kmsMode',
    'Unknown encryption mode.', 'Select aws-managed-default or an explicitly approved customer-managed key.', code)
  add((rds?.kmsKeyArn === null && (rds.kmsMode === 'aws-managed-default' || prepare && rds.kmsMode === undefined)) ||
    scopedArn(scope, 'kms', rds?.kmsKeyArn, `key/${uuid}`), 'rds.kmsKeyArn', 'An explicit key must be in the target account and region.',
    'Use aws-managed-default with null for native RDS encryption, or specify the approved existing key ARN.', code)
  const ca = rds?.ca
  shape(ca, ['sha256', 'pin'], 'rds.ca', code)
  add(matches(digest, ca?.sha256) || (prepare && ca?.sha256 === null), 'rds.ca.sha256', 'The CA SHA-256 is missing or invalid.',
    prepare ? 'Use null to pin the official regional CA digest, or supply its exact lowercase SHA-256.' :
      'Run foundation:prepare to pin the official regional CA, or supply its exact lowercase SHA-256.', code)
  const pin = ca?.pin
  shape(pin, secretPinFields, 'rds.ca.pin', secretCode)
  add(secretArn(scope, pin?.arn) || (prepare && pin?.arn === null), 'rds.ca.pin.arn', 'The CA Secret ARN is missing, invalid, or outside the target account and region.',
    prepare ? 'Use null for automatic lookup, or set an exact regional Secrets Manager ARN.' :
      'Run foundation:prepare or set an exact regional Secrets Manager ARN.', secretCode)
  add(secretVersionId(pin?.versionId) || (prepare && pin?.versionId === null), 'rds.ca.pin.versionId', 'The CA Secret version is missing or invalid.',
    prepare ? 'Use null for automatic version pinning, or set the exact Secret version ID.' :
      'Run foundation:prepare or set the exact Secret version ID.', secretCode)
  add(secretJsonKey(pin?.jsonKey), 'rds.ca.pin.jsonKey', 'The CA bundle format is missing or invalid.',
    'Set the Secret JSON key (for example pem), or an empty string for a raw PEM Secret.', secretCode)
  add(pin?.kmsKeyArn === undefined || scopedArn(scope, 'kms', pin?.kmsKeyArn, `key/${uuid}`), 'rds.ca.pin.kmsKeyArn',
    'The CA Secret KMS key ARN must reference the target account and region.', 'Set the exact regional KMS key ARN, or omit this field.', secretCode)
}

function normalizePermanentTarget(value, prepare) {
  const diagnostics = targetDiagnostics()
  const { add, shape, finish } = diagnostics
  const raw = isRecord(value) ? value : {}
  const schemaCode = 'PLATFORM_TARGET_SCHEMA_OR_MODE'
  const identityCode = 'PLATFORM_TARGET_ACCOUNT_REGION_OR_IDENTITY'
  const nameCode = 'PLATFORM_TARGET_RESOURCE_NAMES'
  shape(value, targetKeys, 'target.json', schemaCode)
  add(raw.schema === TARGET_SCHEMA, 'schema', 'The target schema is missing or unsupported.', `Set schema to ${TARGET_SCHEMA}.`, schemaCode)
  add(['install', 'update'].includes(raw.mode), 'mode', 'Choose the deployment mode.', 'Use install for new stacks and update for existing stacks.', schemaCode)
  const { account, region, environment, principalArn, principalId, prefix, repository, edge, rds, roles, stackIds, deletion } = raw
  const automaticNetwork = prepare && raw.mode === 'install'
  let network = automaticNetwork ? raw.network ?? {} : raw.network
  if (automaticNetwork && isRecord(network)) {
    network = { ...network }
    for (const field of ['vpcId', 'internetGatewayId', 'vpcCidr']) {
      if (Array.isArray(network[field]) && network[field].length === 0) network[field] = null
    }
  }
  add(matches(/^\d{12}$/, account), 'account', 'A 12-digit AWS account ID is required.', 'Set the expected account ID as a string.', identityCode)
  add(matches(regionName, region) && !/^(cn|us-gov|us-iso)/.test(region), 'region', 'A commercial AWS region is required.',
    'Set the region where ACM, ELB, and RDS will operate.', identityCode)
  add(matches(resourceName, environment) && environment.length <= 63, 'environment', 'An environment name up to 63 characters is required.',
    'Use lowercase letters, digits, and single hyphens.', identityCode)
  add(matches(resourceName, prefix) && prefix.length <= 25, 'prefix', 'A resource prefix up to 25 characters is required.',
    'Use lowercase letters, digits, and single hyphens.', identityCode)
  add(iamInAccount(account, principalArn), 'principalArn', 'The deployment identity must be an IAM user or role in account.',
    'Set the expected IAM ARN for the AWS Profile.', identityCode)
  add(principalId === undefined || matches(/^[A-Z0-9]{16,32}$/, principalId), 'principalId', 'The optional IAM identity ID is invalid.',
    'Use the fixed IAM user or role ID without a session suffix, or omit it.', identityCode)
  shape(raw.names ?? {}, nameKeys, 'names', nameCode)
  const names = { platform: `${prefix}-platform`, cell: `${prefix}-cell`, cluster: `${prefix}-web`, cellCluster: `${prefix}-cell`,
    service: `${prefix}-web`, taskFamily: `${prefix}-web`, alb: `${prefix}-alb`, mediaBucket: `${prefix}-files-${account}-${region}`,
    mediaViewer: `${prefix}-tenant-products`, mediaOrigin: `${prefix}-tenant-media`, exports: `${prefix}-shared-v1-`,
    coordination: `${prefix}-operations`, ...raw.names }
  for (const name of nameKeys) {
    const pattern = sides.includes(name) ? stackName : name === 'mediaBucket' ? /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/ :
      /^[A-Za-z0-9][A-Za-z0-9_-]{1,62}$/
    add(matches(pattern, names[name]), `names.${name}`, 'The derived or supplied resource name is invalid.',
      'Set a name that satisfies the documented resource naming rules.', nameCode)
  }
  add(names.platform !== names.cell, 'names.cell', 'Platform and Cell stack names must differ.', 'Choose a distinct Cell stack name.', nameCode)
  add(names.cluster !== names.cellCluster, 'names.cellCluster', 'Platform and Cell clusters must be distinct.', 'Choose a distinct Cell cluster name.', nameCode)
  add(matches(resourceName, names.alb) && names.alb.length <= 32 && !names.alb.startsWith('internal-'), 'names.alb',
    'The ALB name must be lowercase, at most 32 characters, and cannot start with internal-.', 'Use a valid ALB name.', nameCode)
  add(matches(ecrName, repository), 'repository', 'The ECR repository name is missing or invalid.', 'Use the repository name without a registry URL.', nameCode)
  const scope = { partition: 'aws', account, region, environment, stackName: names.platform, principalArn,
    ...(principalId !== undefined && { principalId }), coordinationTable: names.coordination }
  const roleKeys = ['platform', 'cell', 'webExecution']
  shape(roles, roleKeys, 'roles', 'PLATFORM_TARGET_ROLE_ARNS')
  for (const role of roleKeys) {
    add(role !== 'webExecution' && roles?.[role] == null || iamInAccount(account, roles?.[role], true), `roles.${role}`, 'An IAM role ARN must belong to the target account.',
      'Omit unused stack service roles; retain the actual bound legacy role. The Web execution role is required.', 'PLATFORM_TARGET_ROLE_ARNS')
  }
  add(!roles?.webExecution || roles.webExecution !== principalArn && ![roles?.platform, roles?.cell].includes(roles.webExecution),
    'roles.webExecution', 'The task execution role must be isolated from administration and stack service roles.',
    'Use a dedicated ECS execution role.', 'PLATFORM_TARGET_ROLE_ARNS')
  add((prepare && raw.mode === 'install' && raw.coordinationTableId === null) || matches(new RegExp(`^${uuid}$`), raw.coordinationTableId), 'coordinationTableId', 'The DynamoDB table ID is missing or invalid.',
    'Supply the immutable TableId of the target coordination table.', 'PLATFORM_TARGET_COORDINATION_TABLE_ID')
  if (raw.mode === 'install') {
    add(stackIds === undefined, 'stackIds', 'New installation cannot supply existing stack IDs.', 'Omit stackIds or use update for existing stacks.', 'PLATFORM_TARGET_STACK_IDS')
  } else if (raw.mode === 'update') {
    shape(stackIds, sides, 'stackIds', 'PLATFORM_TARGET_STACK_IDS')
    for (const side of sides) {
      add(typeof names[side] === 'string' && stackName.test(names[side]) && targetStackId(scope, names[side], stackIds?.[side]),
        `stackIds.${side}`, 'The stack ARN must match the target account, region, and name.', 'Use the exact current CloudFormation StackId.', 'PLATFORM_TARGET_STACK_IDS')
    }
  }
  validateEdge(diagnostics, scope, edge, prepare)
  validateNetwork(diagnostics, network, region, automaticNetwork)
  const instanceId = rds?.identifier ?? `${prefix}-control-pg16`
  validateRds(diagnostics, scope, rds, instanceId, prepare)
  const firstOpen = validateFirstOpen(diagnostics, scope, raw.firstOpen, prefix, raw.stripe)
  const stripe = validateStripe(diagnostics, scope, raw, firstOpen, prepare)
  if (firstOpen) add(!['webRoleArn', 'provisionerRoleArn', 'cloudFormationRoleArn', 'tenantExecutionRoleArn'].some(key =>
    firstOpen[key] === principalArn || firstOpen[key] === roles?.webExecution), 'firstOpen',
  'Application and tenant runtime identities must be isolated from the administrator and Web execution role.',
  'Keep distinct least-privilege runtime roles.', 'PLATFORM_TARGET_ROLE_ARNS')
  if (deletion) {
    add(deletion.principalArn === undefined || iamInAccount(account, deletion.principalArn), 'deletion.principalArn',
      'The optional legacy deletion identity must be in the target account.', 'Omit to use the deployment administrator.', 'PLATFORM_TARGET_DELETION_SCOPE')
    add(stackIds && (!deletion.platformStackId || deletion.platformStackId === stackIds.platform), 'deletion.platformStackId',
      'Deletion requires the current platform stack binding.', 'Use update mode with both current stack IDs.', 'PLATFORM_TARGET_DELETION_SCOPE')
  }
  let publication
  if (raw.publication !== undefined) {
    try {
      publication = branchEcrTarget({ account, region, repository, publication: raw.publication })
    } catch (error) {
      const field = { ECR_RELEASE_ENVIRONMENT: 'publication.environment', ECR_RELEASE_ROLE_ARN: 'publication.roleArn',
        ECR_RELEASE_ACCOUNT: 'account', ECR_RELEASE_REGION: 'region', ECR_RELEASE_ECR_REPOSITORY: 'repository' }[error.message] ?? 'publication'
      add(false, field, 'The ECR publication binding is invalid.', 'Set the approved GitHub environment and a publisher role in account.', error.message)
    }
  }
  const owner = hash([scope.partition, account, region, environment, names.platform, names.cell])
  const target = { scope, prefix, names, repository, network, edge, roles: Object.fromEntries(Object.entries(roles ?? {}).filter(([, value]) => value != null)), stackIds, owner, mode: raw.mode, firstOpen,
    rds: { ...rds, identifier: instanceId }, coordinationTableId: raw.coordinationTableId, deletion, publication,
    ...(stripe !== undefined && { stripe }) }
  if (prepare) validateReleaseInputs(diagnostics, raw, target)
  finish(prepare)
  return target
}

export function readPermanentTarget(raw) {
  return normalizePermanentTarget(raw, false)
}

export function validateFoundationPrepareTarget(raw) {
  return normalizePermanentTarget(raw, true)
}

function validateReleaseInputs(diagnostics, raw, target) {
  const { add, shape } = diagnostics
  const { release, control } = raw
  if (release) {
    const code = 'PLATFORM_TARGET_ECR_IMAGE'
    shape(release, ['image', 'sourceCommit'], 'release', code)
    add(targetImage(target, release.image), 'release.image', 'The image must use a digest in the target ECR repository.',
      'Set the complete ECR image reference with its verified SHA-256 digest.', code)
    add(matches(/^[a-f0-9]{40}$/, release.sourceCommit), 'release.sourceCommit', 'The image source commit is missing or invalid.',
      'Set the full Git commit SHA verified for the release.', code)
  }
  if (control) {
    const code = 'PLATFORM_TARGET_CONTROL_DATABASE'
    shape(control, ['host', 'database', 'logins'], 'control', code)
    add(control.database === 'techlong_control', 'control.database', 'The control database name must be techlong_control.',
      'Bind the initialized control database.', code)
    add(control.host === undefined || isFirstOpenSharedRdsEndpoint(control.host, target.rds.identifier, target.scope.region), 'control.host',
      'The endpoint belongs to a different instance or region.', 'Omit to use the verified endpoint, or set the exact private RDS endpoint.', code)
    const logins = [['web', 'techlong_platform_web_acceptance_v1'], ['stripe', 'techlong_sandbox_first_purchase_webhook']]
    if (target.firstOpen) logins.push(['writer', 'techlong_saas_first_open_writer'], ['reader', 'techlong_saas_first_open_reader'])
    shape(control.logins, logins.map(([key]) => key), 'control.logins', code)
    for (const [key, role] of logins) {
      add(control.logins?.[key]?.role === role, `control.logins.${key}.role`, 'The control login role is missing or incorrect.',
        `Use the required database role ${role}.`, code)
    }
    const arns = [target.rds.ca?.pin?.arn, target.firstOpen?.controlPublicKey?.arn]
    for (const [key] of logins) {
      const login = control.logins?.[key]
      if (!login) continue
      try {
        targetSecretPin(target.scope, login, ['role'])
        arns.push(login.arn)
      } catch (error) {
        add(false, `control.logins.${key}`, 'The login Secret pin is invalid or outside the target account and region.',
          'Set the exact Secret ARN, JSON key, and version for this role.', error.message)
      }
    }
    const configuredArns = arns.filter(Boolean)
    add(new Set(configuredArns).size === configuredArns.length, 'control.logins', 'The CA, public-key and database login Secrets must be distinct.',
      'Use a separate, fixed Secret for each purpose.', 'PLATFORM_TARGET_SECRET_ROLE_COLLISION')
    add(platformStripePins(target).every(pin => pin?.arn && !configuredArns.includes(pin.arn)), 'firstOpen.stripe',
      'Stripe credential Secrets must be distinct from database, CA and control-key Secrets.',
      'Use separate fixed Secrets for Stripe and database credentials.', 'PLATFORM_TARGET_SECRET_ROLE_COLLISION')
  }
  return { release, control }
}

export function targetReleaseInputs(raw, target = readPermanentTarget(raw)) {
  const diagnostics = targetDiagnostics()
  const inputs = validateReleaseInputs(diagnostics, raw, target)
  diagnostics.finish(false)
  return inputs
}

export function configuredPlatformScope(config, operation, { tenantCleanup = false } = {}) {
  if (config.target === undefined) return config.scope
  const target = readPermanentTarget(config.target)
  check(hash(config.scope) === hash(target.scope) && config.coordinationTableId === target.coordinationTableId, 'CONFIG_SCOPE')
  targetReleaseInputs(config.target, target)
  if (operation !== 'delete' || !tenantCleanup) return target.scope
  // Tenant-specific cleanup keeps the existing, separately bound runtime
  // cleanup identity. It is not the whole-platform administrator operation.
  const principalArn = target.firstOpen?.cleanupCallerArn
  check(principalArn && (!target.deletion?.principalArn || target.deletion.principalArn === principalArn), 'TENANT_CLEANUP_IDENTITY')
  const { principalId: unused, ...scope } = target.scope
  const principalId = target.deletion?.principalId
  return { ...scope, principalArn, ...(principalId !== undefined && { principalId }) }
}

export function configuredPlatformDeletion(raw) {
  const target = readPermanentTarget(raw)
  const { deletion = {}, scope, stackIds, roles, network, edge, rds, repository, firstOpen } = target
  check(stackIds && (!deletion.inventory || deletion.inventory === 'scoped'), 'DELETION_SCOPE')
  const runtime = [...Object.values(roles).filter(arn => arn !== scope.principalArn),
    ...['webRoleArn', 'provisionerRoleArn', 'cloudFormationRoleArn', 'tenantExecutionRoleArn'].map(key => firstOpen?.[key]).filter(Boolean)]
  const principals = [scope.principalArn, deletion.principalArn, ...runtime].filter(Boolean)
  const protectedIds = [scope.coordinationTable, network.vpcId, network.internetGatewayId, network.applicationRouteTableId,
    ...Object.values(network.gatewayEndpoints ?? {}).map(endpoint => endpoint.id), edge.hostedZoneId, '/hostedzone/' + edge.hostedZoneId,
    edge.certificateArn, edge.trustStoreArn, rds.kmsKeyArn, repository, ...principals,
    `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${scope.coordinationTable}`,
    `arn:aws:ecr:${scope.region}:${scope.account}:repository/${repository}`,
    ...principals.map(arn => arn.split('/').at(-1)), rds.ca.pin.arn, ...platformStripePins(target).map(pin => pin.arn)]
  const isProtected = value => value && protectedIds.includes(value)
  const assets = [...(deletion.assets ?? [])]
  // Login pins are provided out of stack. List their disposition explicitly even
  // when the operator did not claim exclusive ownership for permanent removal.
  for (const pin of [...Object.values(raw.control?.logins ?? {}), ...platformStripePins(target)]) {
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
    deployPrincipalArn: scope.principalArn, runtimePrincipalArns: [...new Set([...runtime, ...(deletion.runtimePrincipalArns ?? []).filter(arn => arn !== scope.principalArn)])] },
  isProtected }
}
