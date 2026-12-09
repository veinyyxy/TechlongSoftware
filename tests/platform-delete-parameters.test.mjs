import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPlatformDeleteParameters } from '../ops/platform-hosting-deploy-v1/platform-delete-parameters.mjs'

const modified = '2026-06-01T11:12:13.456Z'
const item = (number, region = 'ca-central-1') => ({
  id: `row-${number}`, kind: 'ssm-parameter', region, physicalId: `/example/path/${number}`,
  data: { type: 'SecureString', tier: 'Standard', version: 2, lastModifiedAt: modified },
})
const metadata = item => ({ Name: item.physicalId, Type: 'SecureString', Tier: 'Standard',
  Version: 2, LastModifiedDate: Date.parse(modified) / 1000 })
const scope = { account: '111111111111' }

function stub(items) {
  const parameters = new Map(items.map(row => [row.region + row.physicalId, metadata(row)]))
  const reads = []
  const writes = []
  async function request(service, action, input, region) {
    assert.equal(service, 'ssm')
    if (action === 'describe-parameters') {
      reads.push({ input, region })
      const { Key, Option, Values } = input.ParameterFilters[0]
      assert.deepEqual([Key, Option], ['Name', 'Equals'])
      return { Parameters: Values.map(name => parameters.get(region + name)).filter(Boolean) }
    }
    assert.equal(action, 'delete-parameters')
    writes.push({ input, region })
    for (const name of input.Names) parameters.delete(region + name)
    return { DeletedParameters: input.Names, InvalidParameters: [] }
  }
  return { parameters, reads, writes, request }
}

const writeOnce = async (_id, _input, effect) => effect()

test('batches exact names by region, skips previously absent names, and independently reads back all items', async () => {
  const items = [item(1), item(2), item(3, 'us-east-1')]
  const aws = stub(items.slice(1))
  const adapter = createPlatformDeleteParameters({ scope, request: aws.request })
  const result = await adapter.remove(items, { writeOnce })
  assert.deepEqual(aws.writes, [
    { input: { Names: ['/example/path/2'] }, region: 'ca-central-1' },
    { input: { Names: ['/example/path/3'] }, region: 'us-east-1' },
  ])
  assert.equal(result.before.get('row-1').state, 'absent')
  assert.equal(result.before.get('row-2').metadata.Version, 2)
  assert.ok([...result.after.values()].every(row => row.state === 'absent'))
  assert.equal(aws.reads.length, 4)
  assert.equal((await adapter.remove(items, { writeOnce })).batches.length, 0)
  assert.equal(aws.writes.length, 2)
})

test('a scope error or changed audit snapshot does not send a deletion', async () => {
  const items = [item(1), item(2)]
  const aws = stub(items)
  aws.parameters.get('ca-central-1/example/path/2').Version++
  const adapter = createPlatformDeleteParameters({ scope, request: aws.request })
  const result = await adapter.remove(items, { writeOnce })
  assert.deepEqual(result.after.get('row-2'), { state: 'unknown', code: 'SSM_PARAMETER_BASELINE_CHANGED' })
  assert.deepEqual(aws.writes, [])
  await assert.rejects(adapter.remove([item(1), { ...item(1), id: 'duplicate' }], { writeOnce }), /SSM_DELETE_TARGET_DUPLICATE/)

  const unexpected = createPlatformDeleteParameters({ scope, request: async (_service, action, input) => {
    assert.equal(action, 'describe-parameters')
    if (!input.NextToken) return { Parameters: [metadata(item(1))], NextToken: 'next' }
    return { Parameters: [metadata(item(3))] }
  } })
  const unconfirmed = await unexpected.remove(items, { writeOnce })
  assert.deepEqual(unconfirmed.batches, [])
  assert.ok([...unconfirmed.after.values()].every(row => row.code === 'SSM_PARAMETER_READ_OUTSIDE_SCOPE'))
})

test('a partial transport failure is reconciled per name and does not replay the same batch', async () => {
  const items = [item(1), item(2)]
  const aws = stub(items)
  const adapter = createPlatformDeleteParameters({ scope, request: async (service, action, input, region) => {
    if (action === 'delete-parameters') {
      await aws.request(service, action, { Names: input.Names.slice(0, 1) }, region)
      throw new Error('AWS_REQUEST_UNCONFIRMED')
    }
    return aws.request(service, action, input, region)
  } })
  const attempted = new Set()
  async function once(id, _input, effect) {
    assert.match(id, /^ssm:delete-parameters:/)
    if (attempted.has(id)) throw new Error('WRITE_ALREADY_ATTEMPTED_INSPECT')
    attempted.add(id)
    return effect()
  }
  const failed = await adapter.remove(items, { writeOnce: once })
  assert.equal(failed.batches[0].code, 'AWS_REQUEST_UNCONFIRMED')
  assert.equal(failed.after.get('row-1').state, 'absent')
  assert.equal(failed.after.get('row-2').state, 'present')
  const retried = await adapter.remove(items, { writeOnce: once })
  assert.equal(retried.batches[0].attempted, false)
  assert.equal(retried.batches[0].code, 'WRITE_ALREADY_ATTEMPTED_INSPECT')
  assert.equal(aws.writes.length, 1)
})

test('an AWS DeleteParameters request holds at most ten items', async () => {
  const items = Array.from({ length: 11 }, (_, index) => item(index))
  const aws = stub(items)
  const adapter = createPlatformDeleteParameters({ scope, request: aws.request })
  await adapter.remove(items, { writeOnce })
  assert.deepEqual(aws.writes.map(write => write.input.Names.length), [10, 1])
})
