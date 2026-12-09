import assert from 'node:assert/strict'
import test from 'node:test'
import { collectResourceInventory } from '../ops/platform-hosting-deploy-v1/resource-inventory-collect.mjs'

const account = '123456789012'
const region = 'eu-north-1'
const principalArn = `arn:aws:iam::${account}:role/TestInventory`
const scope = { account, principalArn, profile: 'inventory-test', regions: [region] }
const now = () => '2026-12-06T12:00:00.000Z'
const error = providerCode => Object.assign(new Error('raw provider detail containing secret'), { providerCode })

function fakeRequest(operations) {
  const calls = []
  const request = async (service, operation, input, endpoint) => {
    assert.match(operation, /^(list|describe|get)-/)
    assert.ok(!['get-parameter', 'get-parameters', 'get-secret-value', 'get-object'].includes(operation))
    const key = service + ':' + operation
    calls.push({ key, input, endpoint })
    if (!Object.hasOwn(operations, key)) throw error('AccessDeniedException')
    return operations[key](input, endpoint)
  }
  return { calls, request }
}

test('collects selected regions and global sources with AWS cursors and stores metadata only', async () => {
  const arn = name => `arn:aws:dynamodb:${region}:${account}:table/${name}`
  const id = '/hostedzone/ZTEST'
  const route = 'api.example.test.'
  const fake = fakeRequest({
    'iam:list-roles': ({ Marker }) => ({
      IsTruncated: !Marker,
      ...(!Marker && { Marker: 'iam-token' }),
      Roles: [{ RoleName: Marker ? 'later' : 'first', RoleId: Marker ? 'role-id-2' : 'role-id-1',
        AssumeRolePolicyDocument: 'private-trust-document' }],
    }),
    'dynamodb:list-tables': ({ ExclusiveStartTableName }) => ({
      TableNames: [ExclusiveStartTableName ? 'second-table' : 'first-table'],
      ...(!ExclusiveStartTableName && { LastEvaluatedTableName: 'first-table' }),
    }),
    'dynamodb:describe-table': ({ TableName }) => ({ Table: { TableId: 'stable-' + TableName, TableArn: arn(TableName) } }),
    's3api:list-buckets': ({ ContinuationToken }) => ({
      Buckets: [{ Name: ContinuationToken ? 'outside-scope' : 'tracked-bucket', BucketRegion: ContinuationToken ? 'ap-south-1' : region }],
      ...(!ContinuationToken && { ContinuationToken: 's3-token' }),
    }),
    's3api:get-bucket-versioning': (input, endpoint) => {
      assert.deepEqual(input, { Bucket: 'tracked-bucket', ExpectedBucketOwner: account })
      assert.equal(endpoint, region)
      return { Status: 'Enabled' }
    },
    'route53:list-hosted-zones': () => ({ HostedZones: [{ Id: id, Name: 'example.test.' }], IsTruncated: false }),
    'route53:list-resource-record-sets': input => ({
      IsTruncated: !input.StartRecordName,
      ...(!input.StartRecordName && { NextRecordName: route, NextRecordType: 'TXT', NextRecordIdentifier: 'second' }),
      ResourceRecordSets: [{ Name: route, Type: 'TXT', SetIdentifier: input.StartRecordIdentifier ?? 'first',
        ResourceRecords: [{ Value: 'private-record-value' }] }],
    }),
    'secretsmanager:list-secrets': () => ({
      SecretList: [{ Name: 'old-secret', VersionIdsToStages: { privateVersion: ['AWSCURRENT'] }, SecretString: 'hidden-secret-value' }],
    }),
  })
  const evidence = await collectResourceInventory({ ...scope, request: fake.request, now })
  assert.equal(evidence.principalArn, principalArn)
  assert.equal(evidence.observedAt, now())
  assert.equal(evidence.awsWrites, 0)
  assert.equal(evidence.requests, fake.calls.length)
  assert.equal(evidence.resources.filter(row => row.kind === 'DNS 记录').length, 2)
  assert.ok(evidence.resources.some(row => row.id === 'later' && row.region === '全局' && row.RoleId === 'role-id-2'))
  assert.ok(evidence.resources.some(row => row.id === 'tracked-bucket' && row.versioning === 'Enabled'))
  assert.ok(evidence.resources.some(row => row.id === 'outside-scope' && row.outsideRegion))
  assert.ok(evidence.resources.some(row => row.id === 'second-table' && row.tableId === 'stable-second-table'))
  assert.deepEqual(fake.calls.filter(call => call.key === 'route53:list-resource-record-sets').at(-1).input, {
    HostedZoneId: 'ZTEST', StartRecordName: route, StartRecordType: 'TXT', StartRecordIdentifier: 'second',
  })
  assert.doesNotMatch(JSON.stringify(evidence), /private-trust-document|private-record-value|hidden-secret-value|raw provider detail/)
  assert.ok(fake.calls.every(({ endpoint }) => endpoint === region || endpoint === 'us-east-1'))
})

test('reports incomplete or cyclic pagination without publishing partially read resources', async () => {
  const fake = fakeRequest({
    'ec2:describe-vpcs': ({ NextToken }) => {
      if (NextToken) throw error('ThrottlingException')
      return { Vpcs: [{ VpcId: 'vpc-preview-only' }], NextToken: 'more-vpcs' }
    },
    'iam:list-policies': () => ({ Policies: [{ PolicyName: 'no-partial-policy' }], IsTruncated: true, Marker: 'repeat' }),
  })
  const evidence = await collectResourceInventory({ ...scope, request: fake.request, now })
  assert.ok(!evidence.resources.some(row => ['vpc-preview-only', 'no-partial-policy'].includes(row.id)))
  assert.deepEqual(evidence.checks.find(row => row.api === 'describe-vpcs'), {
    region, service: 'ec2', api: 'describe-vpcs', scope: '', state: 'unconfirmed', code: 'ThrottlingException', requests: 2,
  })
  assert.equal(evidence.checks.find(row => row.api === 'list-policies').code, 'REPEATED_INVENTORY_CURSOR')
})

test('reconciles stale index candidates by their physical account and region, including inactive ECS', async () => {
  const cluster = `arn:aws:ecs:${region}:${account}:cluster/legacy`
  const allocation = `arn:aws:ec2:${region}:${account}:elastic-ip/eipalloc-old`
  const foreign = `arn:aws:ec2:${region}:999999999999:elastic-ip/eipalloc-foreign`
  const hidden = `arn:aws:payments::${account}:payment-instrument/hidden`
  const fake = fakeRequest({
    'resourcegroupstaggingapi:get-resources': () => ({ ResourceTagMappingList: [cluster, hidden].map(ResourceARN => ({ ResourceARN })) }),
    'resource-explorer-2:get-index': () => ({ Arn: 'index-1', State: 'ACTIVE' }),
    'resource-explorer-2:get-default-view': () => ({ ViewArn: 'view-1' }),
    'resource-explorer-2:list-resources': () => ({
      Resources: [allocation, foreign, hidden].map(Arn => ({ Arn, ResourceType: 'ec2:elastic-ip' })),
    }),
    'ec2:describe-addresses': input => {
      if (!input.AllocationIds) return { Addresses: [] }
      assert.deepEqual(input, { AllocationIds: ['eipalloc-old'] })
      throw error('InvalidAllocationID.NotFound')
    },
    'ecs:list-clusters': () => ({ clusterArns: [] }),
    'ecs:describe-clusters': () => ({ clusters: [{ clusterArn: cluster, status: 'INACTIVE', runningTasksCount: 0 }], failures: [] }),
  })
  const evidence = await collectResourceInventory({ ...scope, request: fake.request, now })
  assert.ok(evidence.resources.some(row => row.kind === 'ECS 集群' && row.id === cluster && row.status === 'INACTIVE'))
  assert.ok(!evidence.resources.some(row => row.id === hidden))
  assert.ok(!evidence.resources.some(row => row.kind === '弹性 IP'))
  assert.equal(evidence.checks.find(row => row.scope === 'eipalloc-old').state, 'absent')
})
