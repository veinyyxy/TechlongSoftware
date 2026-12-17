import { hash } from '../temporary-idle/environment-cfn.mjs'

export const foundationPreparationReceipt = 'foundation-prepare.receipt.json'
const historicalSchema = 'techlong/platform-foundation-preparation/v1'
export const foundationPreparationSchema = 'techlong/platform-foundation-preparation/v2'

export function foundationOwner({ account, region, environment, stackName }) {
  return hash([account, region, environment, stackName])
}

export function checkFoundationPreparationReceipt(receipt, target) {
  const { scope, edge, rds, network } = target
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
  if (![historicalSchema, foundationPreparationSchema].includes(receipt?.schema) || receipt.owner !== foundationOwner(scope) ||
      receipt.account !== scope.account || receipt.region !== scope.region ||
      !validHistoricalTrust || !validNetwork ||
      !Object.entries(pins).every(([key, id]) => typeof id === 'string' && receipt.resources?.[key]?.id === id &&
        ['exclusive', 'shared'].includes(receipt.resources[key].ownership)) ||
      receipt.resources.rdsCa.versionId !== rds.ca.pin.versionId || receipt.resources.rdsCa.sha256 !== rds.ca.sha256) {
    throw Error('PLATFORM_TARGET_FOUNDATION_RECEIPT_MISMATCH')
  }
  return receipt
}
