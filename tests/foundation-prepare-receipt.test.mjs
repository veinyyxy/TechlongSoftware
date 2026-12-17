import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { checkFoundationPreparationReceipt, foundationOwner, foundationPreparationSchema } from
  '../ops/platform-hosting-deploy-v1/foundation-prepare-receipt.mjs'
import { readPermanentTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'

const target = readPermanentTarget(JSON.parse(await readFile(
  new URL('../ops/platform-hosting-deploy-v1/target.example.json', import.meta.url), 'utf8')))
const { scope, network, edge, rds } = target
const creationApproval = 'a'.repeat(64)
const historical = {
  schema: 'techlong/platform-foundation-preparation/v1', owner: foundationOwner(scope),
  account: scope.account, region: scope.region,
  resources: {
    hostedZone: { id: edge.hostedZoneId, ownership: 'shared' },
    certificate: { id: edge.certificateArn, ownership: 'shared' },
    rdsCa: { id: rds.ca.pin.arn, ownership: 'shared', versionId: rds.ca.pin.versionId, sha256: rds.ca.sha256 },
  },
}
const receipt = {
  ...historical, schema: foundationPreparationSchema,
  resources: {
    ...historical.resources,
    vpc: { id: network.vpcId, cidr: network.vpcCidr, origin: 'created', ownership: 'exclusive', creationApproval },
    internetGateway: { id: network.internetGatewayId, vpcId: network.vpcId, origin: 'reused', ownership: 'shared' },
  },
}

test('historical receipts remain valid without granting prepared-network ownership', () => {
  assert.equal(checkFoundationPreparationReceipt(historical, target), historical)
  assert.throws(() => checkFoundationPreparationReceipt({ ...receipt, schema: historical.schema }, target), /FOUNDATION_RECEIPT_MISMATCH/)
})

test('prepared receipts bind the VPC CIDR and both physical IDs and require exclusive creation evidence', () => {
  assert.equal(checkFoundationPreparationReceipt(receipt, target), receipt)
  const mismatches = [
    { ...receipt.resources, vpc: { ...receipt.resources.vpc, id: 'vpc-99999999' } },
    { ...receipt.resources, vpc: { ...receipt.resources.vpc, cidr: '10.90.0.0/16' } },
    { ...receipt.resources, internetGateway: { ...receipt.resources.internetGateway, id: 'igw-99999999' } },
    { ...receipt.resources, internetGateway: { ...receipt.resources.internetGateway, vpcId: 'vpc-99999999' } },
    { ...receipt.resources, vpc: { ...receipt.resources.vpc, creationApproval: undefined } },
  ]
  for (const resources of mismatches) {
    assert.throws(() => checkFoundationPreparationReceipt({ ...receipt, resources }, target), /FOUNDATION_RECEIPT_MISMATCH/)
  }
})
