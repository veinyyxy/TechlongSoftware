import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inventoryResourcesMain } from '../ops/platform-hosting-deploy-v1/inventory-resources.mjs'
import { indexReviewedResources, selectReviewedResources } from '../ops/platform-hosting-deploy-v1/resource-review-selection.mjs'

const account = '111111111111'
const profile = 'offline-fixture'
const principalArn = 'arn:aws:iam::' + account + ':user/InventoryReader'
const legacyRegion = 'ca-central-1'
const extraRegion = 'eu-west-1'
const credentials = { Account: account, Arn: principalArn, UserId: 'AIDAEXAMPLEINVENTORY' }
const observedAt = '2026-12-03T15:00:00Z'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'resource-inventory-cli-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

const scanArgs = (target, regions = extraRegion) => ['scan', '--account', account, '--profile', profile,
  '--principal', principalArn, '--regions', regions, '--out', target]

test('render works offline and produces IDs usable by the deletion selector in legacy and new regions', async t => {
  const root = await workspace(t)
  const input = join(root, 'historical.json')
  const notesPath = join(root, 'notes.json')
  const evidence = {
    account, profile, observedAt, startedAt: observedAt, phase: 'reconciled', regions: [legacyRegion, extraRegion],
    checks: [{ region: extraRegion, service: 'ecs', api: 'list-clusters', state: 'ok', count: 0 }],
    resources: [
      { region: legacyRegion, kind: '安全组', id: 'sg-0123456789abcdef0', GroupName: 'demo', VpcId: 'vpc-0123456789abcdef0' },
      { region: extraRegion, kind: 'CloudFormation 栈', id: 'example-stack', StackStatus: 'CREATE_COMPLETE' },
      { region: extraRegion, kind: 'Secret', id: 'settings/`example`&a|b', ARN: 'sanitized' },
    ],
  }
  await writeFile(input, JSON.stringify(evidence))
  await writeFile(notesPath, JSON.stringify([
    { region: extraRegion, kind: 'CloudFormation 栈', physicalId: 'example-stack', purpose: '只用于离线夹具' },
  ]))
  const result = await inventoryResourcesMain(['render', '--inventory', input, '--out', join(root, 'copy'), '--notes', notesPath],
    { makeRequest: () => assert.fail('render must never use AWS') })
  assert.equal(result.outcome, 'INVENTORY_REVIEW_READY')
  assert.deepEqual(JSON.parse(await readFile(result.evidence, 'utf8')), evidence)
  const review = await readFile(result.review, 'utf8')
  assert.match(review, /只用于离线夹具/)
  assert.equal(result.reviewItems, 3)
  assert.deepEqual(selectReviewedResources({
    review, inventory: evidence, ids: 'CA-01,EU-WEST-1-01..EU-WEST-1-02',
  }).selected.map(row => row.physicalId), evidence.resources.map(row => row.id))
})

test('scan binds scope, fetches all pages read-only, projects metadata and reports partial coverage', async t => {
  const root = await workspace(t)
  const calls = []
  const result = await inventoryResourcesMain(scanArgs(join(root, 'run')), { makeRequest: scope => {
    assert.deepEqual(scope, { profile, region: extraRegion })
    return async (service, operation, input = {}, region = extraRegion) => {
      calls.push({ service, operation, input, region })
      if (service === 'sts') return credentials
      if (service === 'ec2' && operation === 'describe-vpcs') {
        assert.equal(region, extraRegion)
        const Vpcs = [{ VpcId: input.NextToken ? 'vpc-00000000000000002' : 'vpc-00000000000000001', IsDefault: false }]
        return { Vpcs, ...(!input.NextToken && { NextToken: 'page-two' }) }
      }
      if (service === 'secretsmanager' && operation === 'list-secrets') {
        return { SecretList: [{ Name: 'sample', ARN: `arn:aws:secretsmanager:${region}:${account}:secret:sample-abcdef`,
          SecretString: 'must-not-be-persisted' }] }
      }
      throw Object.assign(new Error('fixture'), { providerCode: 'AccessDeniedException' })
    }
  } })
  assert.equal(result.outcome, 'INVENTORY_REVIEW_PARTIAL')
  assert.ok(result.unconfirmedChecks > 0)
  const saved = await readFile(result.evidence, 'utf8')
  assert.doesNotMatch(saved, /must-not-be-persisted/)
  const evidence = JSON.parse(saved)
  assert.equal(evidence.account, account)
  assert.equal(evidence.principalArn, principalArn)
  assert.ok(calls.some(call => call.input.NextToken === 'page-two'))
  assert.deepEqual(evidence.resources.filter(row => row.kind === 'VPC').map(row => row.id).sort(),
    ['vpc-00000000000000001', 'vpc-00000000000000002'])
  assert.ok(calls.every(call => /^(describe|get|list|head)-/.test(call.operation) &&
    !['get-secret-value', 'get-object', 'get-parameter', 'get-parameters', 'get-parameters-by-path'].includes(call.operation)))
  const review = await readFile(result.review, 'utf8')
  const ids = [...indexReviewedResources(evidence).keys()]
  assert.equal(selectReviewedResources({ review, inventory: evidence, ids }).selected.length, ids.length)
})

test('existing outputs and wrong AWS identity stop before scanning', async t => {
  const root = await workspace(t)
  const destination = join(root, 'inventory-evidence.json')
  await writeFile(destination, 'existing evidence')
  await assert.rejects(inventoryResourcesMain(scanArgs(root), {
    makeRequest: () => assert.fail('an existing output must stop before any AWS request'),
  }), /INVENTORY_OUTPUT_ALREADY_EXISTS/)
  assert.equal(await readFile(destination, 'utf8'), 'existing evidence')
  const calls = []
  await assert.rejects(inventoryResourcesMain(scanArgs(join(root, 'new')), { makeRequest: () => async (service, operation) => {
    calls.push(service + ':' + operation)
    return { ...credentials, Account: '222222222222' }
  } }), /PLATFORM_EXECUTION_IDENTITY_MISMATCH/)
  assert.deepEqual(calls, ['sts:get-caller-identity'])
})
