import { hash } from '../temporary-idle/environment-cfn.mjs'

export const foundationPreparationReceipt = 'foundation-prepare.receipt.json'
const historicalSchema = 'techlong/platform-foundation-preparation/v1'
export const foundationPreparationSchema = 'techlong/platform-foundation-preparation/v2'

export function foundationOwner({ account, region, environment, stackName }) {
  return hash([account, region, environment, stackName])
}

export function checkFoundationPreparationReceipt(receipt, target) {
  const { scope, edge, rds, network, roles, names, coordinationTableId, repository } = target
  const pins = { hostedZone: edge.hostedZoneId, certificate: edge.certificateArn, rdsCa: rds.ca.pin.arn }
  const trust = receipt?.resources?.trustStore
  const trustPrefix = `arn:aws:elasticloadbalancing:${scope.region}:${scope.account}:truststore/`
  const validHistoricalTrust = trust === undefined || (typeof trust?.id === 'string' && trust.id.startsWith(trustPrefix) &&
    /^[A-Za-z0-9-]+\/[a-f0-9]{16}$/.test(trust.id.slice(trustPrefix.length)) &&
    (!edge.trustStoreArn || edge.trustStoreArn === trust.id) && ['exclusive', 'shared'].includes(trust.ownership))
  const { vpc, internetGateway } = receipt?.resources ?? {}
  const validNetworkEntry = (entry, id) => entry?.id === id && typeof id === 'string' &&
    ['exclusive', 'shared'].includes(entry.ownership) && ['created', 'reused'].includes(entry.origin) &&
    (entry.creationApproval === undefined || /^[a-f0-9]{64}$/.test(entry.creationApproval)) &&
    (entry.ownership !== 'exclusive' || /^[a-f0-9]{64}$/.test(entry.creationApproval ?? ''))
  const validNetwork = receipt?.schema === historicalSchema ? vpc === undefined && internetGateway === undefined :
    validNetworkEntry(vpc, network.vpcId) && vpc.cidr === network.vpcCidr &&
    validNetworkEntry(internetGateway, network.internetGatewayId) && internetGateway.vpcId === network.vpcId
  const base = receipt?.foundationResources
  const basePins = { coordination: coordinationTableId, repository: `arn:aws:ecr:${scope.region}:${scope.account}:repository/${repository}`,
    kms: rds.kmsKeyArn, ...Object.fromEntries(['platform', 'cell', 'webExecution'].filter(key => roles?.[key]).map(key => [key + 'Role', roles[key]])) }
  const validBase = base === undefined || Object.keys(base).length === Object.keys(basePins).length &&
    Object.entries(basePins).every(([key, id]) => key === 'kms' && base.kms?.id === null ?
      rds.kmsMode === 'aws-managed-default' && base.kms.disposition === 'default' &&
      base.kms.keyManager === 'AWS' && base.kms.ownership === 'shared' && base.kms.origin === 'native-default' : validNetworkEntry(base[key], id)) &&
    (base.kms.keyManager !== 'AWS' || base.kms.ownership === 'shared') &&
    base.coordination.arn === `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${names.coordination}` &&
    Object.keys(basePins).filter(key => key.endsWith('Role')).every(key => typeof base[key]?.roleId === 'string' && base[key].roleId.length > 0 &&
      (base[key].trustSha256 === undefined || base[key].trust && hash(base[key].trust) === base[key].trustSha256))
  if (![historicalSchema, foundationPreparationSchema].includes(receipt?.schema) || receipt.owner !== foundationOwner(scope) ||
      receipt.account !== scope.account || receipt.region !== scope.region ||
      !validHistoricalTrust || !validNetwork || !validBase ||
      !Object.entries(pins).every(([key, id]) => typeof id === 'string' && receipt.resources?.[key]?.id === id &&
        ['exclusive', 'shared'].includes(receipt.resources[key].ownership)) ||
      receipt.resources.rdsCa.versionId !== rds.ca.pin.versionId || receipt.resources.rdsCa.sha256 !== rds.ca.sha256) {
    throw Error('PLATFORM_TARGET_FOUNDATION_RECEIPT_MISMATCH')
  }
  return receipt
}
