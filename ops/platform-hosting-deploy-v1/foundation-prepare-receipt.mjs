import { hash } from '../temporary-idle/environment-cfn.mjs'

export const foundationPreparationReceipt = 'foundation-prepare.receipt.json'
export const foundationPreparationSchema = 'techlong/platform-foundation-preparation/v1'

export function foundationOwner({ account, region, environment, stackName }) {
  return hash([account, region, environment, stackName])
}

export function checkFoundationPreparationReceipt(receipt, target) {
  const { scope, edge, rds } = target
  const pins = { hostedZone: edge.hostedZoneId, certificate: edge.certificateArn, rdsCa: rds.ca.pin.arn }
  const trust = receipt?.resources?.trustStore
  const trustPrefix = `arn:aws:elasticloadbalancing:${scope.region}:${scope.account}:truststore/`
  const validHistoricalTrust = trust === undefined || (typeof trust?.id === 'string' && trust.id.startsWith(trustPrefix) &&
    /^[A-Za-z0-9-]+\/[a-f0-9]{16}$/.test(trust.id.slice(trustPrefix.length)) &&
    (!edge.trustStoreArn || edge.trustStoreArn === trust.id) && ['exclusive', 'shared'].includes(trust.ownership))
  if (receipt?.schema !== foundationPreparationSchema || receipt.owner !== foundationOwner(scope) ||
      receipt.account !== scope.account || receipt.region !== scope.region ||
      !validHistoricalTrust ||
      !Object.entries(pins).every(([key, id]) => typeof id === 'string' && receipt.resources?.[key]?.id === id &&
        ['exclusive', 'shared'].includes(receipt.resources[key].ownership)) ||
      receipt.resources.rdsCa.versionId !== rds.ca.pin.versionId || receipt.resources.rdsCa.sha256 !== rds.ca.sha256) {
    throw Error('PLATFORM_TARGET_FOUNDATION_RECEIPT_MISMATCH')
  }
  return receipt
}
