import { hash } from '../temporary-idle/environment-cfn.mjs'
import { publicHostname, TARGET_SCHEMA, validateFoundationPrepareTarget } from './permanent-target.mjs'
import { requireState } from './permanent-cli.mjs'
import { Resolver } from 'node:dns/promises'

const resolver = new Resolver({ timeout: 2000, tries: 2 })
const dns = value => value?.toLowerCase().replace(/\.$/, '')

export function validateBootstrapInputs({ region, domain, tenantDomain }) {
  requireState(/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region ?? '') && !/^(cn|us-gov|us-iso)/.test(region), 'FOUNDATION_BOOTSTRAP_REGION_REQUIRED')
  requireState(publicHostname.test(domain ?? '') && publicHostname.test(tenantDomain ?? '') && domain !== tenantDomain,
    'FOUNDATION_BOOTSTRAP_DOMAINS_REQUIRED')
  const left = domain.split('.'), right = tenantDomain.split('.')
  const common = []
  while (left.length && right.length && left.at(-1) === right.at(-1)) {
    common.unshift(left.pop()); right.pop()
  }
  requireState(common.length >= 2, 'FOUNDATION_BOOTSTRAP_DNS_COMMON_ZONE_REQUIRED')
  return common.join('.')
}

export async function bootstrapPrincipal(identity, request) {
  const { account, arn, userId } = identity
  requireState(/^\d{12}$/.test(account ?? '') && /^[A-Z0-9]{16,32}(?::.+)?$/.test(userId ?? ''), 'FOUNDATION_BOOTSTRAP_IDENTITY_UNSUPPORTED')
  const user = new RegExp(`^arn:aws:iam::${account}:user/[A-Za-z0-9+=,.@_/-]+$`)
  if (user.test(arn)) return { account, principalArn: arn, principalId: userId }
  const role = new RegExp(`^arn:aws:sts::${account}:assumed-role/([^/]+)/[^/]+$`).exec(arn)
  requireState(role && userId.includes(':'), 'FOUNDATION_BOOTSTRAP_IDENTITY_UNSUPPORTED')
  const { Role } = await request('iam', 'get-role', { RoleName: role[1] })
  requireState(Role?.RoleName === role[1] && Role.RoleId === userId.split(':')[0] &&
    Role.Arn?.startsWith(`arn:aws:iam::${account}:role/`) && Role.Arn.split('/').at(-1) === role[1], 'FOUNDATION_BOOTSTRAP_IDENTITY_MISMATCH')
  return { account, principalArn: Role.Arn, principalId: Role.RoleId }
}

export async function bootstrapDnsZone(inputs, request, resolveNs = hostname => resolver.resolveNs(hostname)) {
  const common = validateBootstrapInputs(inputs)
  const labels = common.split('.')
  let undelegated
  const observedNames = async name => resolveNs(name).catch(error => {
    if (['ENODATA', 'ENOTFOUND'].includes(error.code)) return []
    throw error
  })
  const canonical = names => [...new Set(names.map(dns))].sort().join(',')
  for (let index = 0; index < labels.length - 1; index++) {
    const name = labels.slice(index).join('.')
    const result = await request('route53', 'list-hosted-zones-by-name', { DNSName: name + '.', MaxItems: '100' })
    requireState(Array.isArray(result.HostedZones) && (!result.IsTruncated || result.NextDNSName !== name + '.'), 'FOUNDATION_BOOTSTRAP_DNS_INVENTORY')
    const zones = result.HostedZones.filter(zone => dns(zone.Name) === name && zone.Config?.PrivateZone === false)
    if (!zones.length) continue
    const actual = canonical(await observedNames(name))
    const details = await Promise.all(zones.map(zone => request('route53', 'get-hosted-zone', { Id: zone.Id.replace(/^\/hostedzone\//, '') })))
    requireState(details.every((row, i) => row.HostedZone?.Id === zones[i].Id && dns(row.HostedZone.Name) === name &&
      row.HostedZone.Config?.PrivateZone === false), 'FOUNDATION_BOOTSTRAP_DNS_BINDING')
    const delegated = details.filter(row => Array.isArray(row.DelegationSet?.NameServers) && row.DelegationSet.NameServers.length === 4 &&
      [...new Set(row.DelegationSet.NameServers.map(dns))].sort().join(',') === actual)
    requireState(delegated.length <= 1, 'FOUNDATION_BOOTSTRAP_DNS_AMBIGUOUS')
    if (delegated.length) {
      const descendants = new Set()
      for (const hostname of [inputs.domain, inputs.tenantDomain]) {
        const parts = hostname.split('.')
        while (parts.join('.') !== name) { descendants.add(parts.join('.')); parts.shift() }
      }
      const conflicting = (await Promise.all([...descendants].map(observedNames)))
        .some(names => names.length && canonical(names) !== actual)
      if (!conflicting) return { name, id: delegated[0].HostedZone.Id.replace(/^\/hostedzone\//, ''), zone: delegated[0].HostedZone }
    }
    if (!undelegated && name === common && zones.length === 1) undelegated = { name, zone: details[0].HostedZone }
    else if (zones.length > 1) throw Error('FOUNDATION_BOOTSTRAP_DNS_AMBIGUOUS')
  }
  return undelegated ?? { name: common }
}

export function createBootstrapTarget(inputs, principal, zoneName) {
  const { region, domain, tenantDomain } = inputs
  validateBootstrapInputs(inputs)
  const prefix = 'tl-' + hash([principal.account, region, domain, tenantDomain]).slice(0, 17)
  const role = suffix => `arn:aws:iam::${principal.account}:role/${prefix}-${suffix}`
  return {
    schema: TARGET_SCHEMA, mode: 'install', ...principal, region, environment: prefix, prefix,
    coordinationTableId: null, repository: `${prefix}/platform-web`,
    roles: { webExecution: role('web-exec') },
    edge: { domain, tenantDomain, zoneName, hostedZoneId: null, certificateArn: null },
    rds: { identifier: `${prefix}-control-pg16`, kmsMode: 'aws-managed-default', kmsKeyArn: null, ca: { sha256: null, pin: { arn: null, versionId: null, jsonKey: 'pem' } } },
  }
}

export function isProvisionalBootstrap(raw) {
  if (!raw || raw.mode !== 'install' || raw.stackIds || raw.coordinationTableId || raw.network?.vpcId ||
    raw.edge?.hostedZoneId || raw.edge?.certificateArn || raw.rds?.ca?.pin?.arn || raw.rds?.kmsKeyArn) return false
  const prefix = 'tl-' + hash([raw.account, raw.region, raw.edge?.domain, raw.edge?.tenantDomain]).slice(0, 17)
  return raw.prefix === prefix && raw.environment === prefix
}

export function hasLegacySharedRole(raw) {
  return raw?.mode === 'install' && !raw.stackIds && typeof raw.roles?.platform === 'string' && raw.roles.platform === raw.roles.cell
}

// A target under the current materials directory may be the only surviving
// physical binding for legacy, untagged resources. Use it as a scoped hint;
// provider discovery still checks the identities and current ownership.
export function historicalBootstrapTarget(raw, inputs, principal) {
  requireState(raw?.schema === TARGET_SCHEMA && ['install', 'update'].includes(raw.mode) && raw.account === principal.account &&
    raw.region === inputs.region && raw.edge?.domain === inputs.domain && raw.edge?.tenantDomain === inputs.tenantDomain &&
    raw.principalArn === principal.principalArn && (!raw.principalId || raw.principalId === principal.principalId),
  'FOUNDATION_BOOTSTRAP_HISTORICAL_SCOPE_MISMATCH')
  const roles = { webExecution: raw.roles?.webExecution }
  const projected = { schema: TARGET_SCHEMA, mode: 'install', ...principal, region: raw.region, environment: raw.environment,
    prefix: raw.prefix, names: raw.names, repository: raw.repository, coordinationTableId: raw.coordinationTableId,
    roles, network: raw.network, edge: raw.edge, rds: raw.rds }
  const target = mergeBootstrapDefaults(projected, createBootstrapTarget(inputs, principal, raw.edge.zoneName))
  const validated = validateFoundationPrepareTarget(target)
  target.names = validated.names
  return { target }
}

export function needsBootstrapDefaults(raw) {
  if (!raw || raw.mode === 'update') return !raw
  return isProvisionalBootstrap(raw) || hasLegacySharedRole(raw) || ['schema', 'mode', 'account', 'region', 'principalArn', 'environment', 'prefix', 'repository', 'coordinationTableId']
    .some(key => raw[key] === undefined) || raw.roles?.webExecution == null ||
    ['domain', 'tenantDomain', 'zoneName', 'hostedZoneId', 'certificateArn'].some(key => raw.edge?.[key] === undefined) ||
    raw.rds?.kmsKeyArn === undefined || raw.rds?.ca?.sha256 === undefined ||
    ['arn', 'versionId', 'jsonKey'].some(key => raw.rds?.ca?.pin?.[key] === undefined)
}

export function mergeBootstrapDefaults(raw, defaults) {
  if (!raw) return defaults
  const merged = { ...defaults, ...raw }
  const prefix = merged.prefix
  const role = suffix => `arn:aws:iam::${merged.account}:role/${prefix}-${suffix}`
  const samePrefix = defaults.prefix === prefix
  if (raw.repository === undefined) merged.repository = samePrefix ? defaults.repository : `${prefix}/platform-web`
  if (raw.environment === undefined) merged.environment = samePrefix ? defaults.environment : prefix
  merged.roles = { webExecution: raw.roles?.webExecution ?? (samePrefix ? defaults.roles.webExecution : role('web-exec')),
    ...Object.fromEntries(Object.entries(raw.roles ?? {}).filter(([, value]) => value != null)) }
  if (merged.mode === 'install') {
    delete merged.roles.platform
    delete merged.roles.cell
  }
  if (samePrefix && defaults.names) merged.names = { ...defaults.names, ...raw.names }
  merged.edge = { ...defaults.edge, ...raw.edge }
  merged.rds = { ...defaults.rds, identifier: samePrefix ? defaults.rds.identifier : `${prefix}-control-pg16`, ...raw.rds,
    ca: { ...defaults.rds.ca, ...raw.rds?.ca, pin: { ...defaults.rds.ca.pin, ...raw.rds?.ca?.pin } } }
  if (raw.rds?.kmsKeyArn && !raw.rds.kmsMode) delete merged.rds.kmsMode
  return merged
}
