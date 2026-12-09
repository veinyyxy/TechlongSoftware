import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { deletePlatformMain } from '../ops/platform-hosting-deploy-v1/delete-platform.mjs'
import { indexReviewedResources } from '../ops/platform-hosting-deploy-v1/resource-review-selection.mjs'

const account = '111111111111'
const region = 'ca-central-1'
const principalArn = `arn:aws:iam::${account}:user/Retirer`
const role = `arn:aws:iam::${account}:role/RetiredRole`
const policy = `arn:aws:iam::${account}:policy/RetiredBoundary`
const cluster = `arn:aws:ecs:${region}:${account}:cluster/retired-cell`
const createdAt = '2026-01-01T12:00:00.000Z'
const source = [
  ...Array.from({ length: 8 }, (_, index) => ({ id: '/legacy/test/backend/parameter-' + (index + 1),
    kind: '参数存储', region, Type: 'SecureString', Tier: 'Standard', LastModifiedDate: createdAt })),
  { id: cluster, region, kind: 'ECS 集群', status: 'INACTIVE' },
  { id: 'RetiredRole', Arn: role, region: '全局', kind: 'IAM 角色', CreateDate: createdAt },
  { id: 'RetiredBoundary', Arn: policy, region: '全局', kind: 'IAM 客户托管策略' },
]
const inventory = { account, profile: 'offline-fixture', regions: [region], observedAt: '2026-02-01T12:00:00Z', resources: source }

function missing(code) { return Object.assign(new Error(code), { providerCode: code }) }

async function fixture(t, conditions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'resource-retirement-cli-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const reviewPath = join(root, 'review.md')
  const lines = [`Sandbox 账户 \`${account}\`。`, ...[...indexReviewedResources(inventory)].map(
    ([id, { observed, display }]) => `| ${id} | ${observed.kind} | \`${display}\` | 请审核 |`,
  )]
  await writeFile(reviewPath, lines.join('\n'))
  await writeFile(join(root, 'inventory-evidence.json'), JSON.stringify(inventory))
  await writeFile(join(root, 'resource-retirement.json'), JSON.stringify({ account, principalArn, region,
    parameterGroups: [{ region, prefix: '/legacy/test/', vpcId: 'vpc-0123456789abcdef0', database: 'legacy-test' }],
  }))
  const calls = []
  const params = new Map(source.filter(row => row.Type).map(row => [row.id, {
    Name: row.id, Tier: row.Tier, Type: row.Type, LastModifiedDate: row.LastModifiedDate, Version: 1,
  }]))
  const policies = new Set(['OneInline', 'OtherInline'])
  const versions = new Set(['v1', 'v2'])
  let rolePresent = true
  let policyPresent = true
  const request = async (service, action, input, actualRegion = region) => {
    assert.equal(actualRegion, region)
    calls.push({ service, action, input })
    switch (service + ':' + action) {
      case 'sts:get-caller-identity': return { Account: account, Arn: conditions.wrongCaller ? principalArn + 'Wrong' : principalArn }
      case 'ssm:describe-parameters': return { Parameters: input.ParameterFilters[0].Values.map(name => params.get(name)).filter(Boolean) }
      case 'ssm:delete-parameters':
        if (conditions.partial) {
          params.delete(input.Names[0])
          throw new Error('TEST_RESPONSE_LOST')
        }
        for (const name of input.Names) params.delete(name)
        return { DeletedParameters: input.Names, InvalidParameters: [] }
      case 'ecs:list-clusters': return { clusterArns: conditions.liveCluster ? [cluster] : [] }
      case 'ec2:describe-instances': return { Reservations: [] }
      case 'rds:describe-db-instances': throw missing('DBInstanceNotFound')
      case 'ecs:describe-clusters': return { clusters: [{ clusterArn: cluster, status: 'INACTIVE' }], failures: [] }
      case 'iam:get-role':
        if (!rolePresent) throw missing('NoSuchEntity')
        return { Role: { RoleName: 'RetiredRole', Arn: role, RoleId: 'AROAEXAMPLERETIREDROLE', CreateDate: createdAt,
          AssumeRolePolicyDocument: { Statement: [{ Effect: 'Allow', Principal: { Service: 'cloudformation.amazonaws.com' } }] } } }
      case 'iam:list-role-policies': return { PolicyNames: [...policies] }
      case 'iam:list-attached-role-policies': return { AttachedPolicies: [] }
      case 'iam:list-instance-profiles-for-role': return { InstanceProfiles: [] }
      case 'cloudformation:describe-stacks': return { Stacks: conditions.stackRole ?
        [{ StackStatus: 'UPDATE_COMPLETE', RoleARN: role }] : [] }
      case 'iam:delete-role-policy': policies.delete(input.PolicyName); return {}
      case 'iam:delete-role': assert.equal(policies.size, 0); rolePresent = false; return {}
      case 'iam:get-policy':
        if (!policyPresent) throw missing('NoSuchEntity')
        return { Policy: { Arn: policy, PolicyId: 'ANPAEXAMPLERETIREDPOLICY', CreateDate: createdAt,
          AttachmentCount: 0, PermissionsBoundaryUsageCount: 0, DefaultVersionId: 'v2' } }
      case 'iam:list-policy-versions': return { Versions: [...versions].map(VersionId => ({ VersionId, IsDefaultVersion: VersionId === 'v2' })) }
      case 'iam:delete-policy-version': assert.equal(input.VersionId, 'v1'); versions.delete(input.VersionId); return {}
      case 'iam:delete-policy': assert.deepEqual([...versions], ['v2']); policyPresent = false; return {}
      default: assert.fail('unexpected call ' + service + ':' + action)
    }
  }
  return {
    calls, params, reviewPath,
    run: (ids, apply = false) => deletePlatformMain(['resources', '--review', reviewPath, '--ids', ids, ...(apply ? ['--apply'] : [])],
      { makeRequest: () => request }),
  }
}

test('same entry previews and applies an eight-item range, a role, a policy and an already retired cluster', async t => {
  const io = await fixture(t)
  const ids = 'CA-01..CA-09,GL-01,GL-02'
  const preview = await io.run(ids)
  assert.equal(preview.ok, true)
  assert.equal(preview.resources.length, 11)
  assert.equal(preview.resources.at(8).status, 'absent')
  assert.ok(io.calls.every(call => /^(get|list|describe)-/.test(call.action)))
  const applied = await io.run(ids, true)
  assert.equal(applied.ok, true)
  assert.ok(applied.resources.every(row => row.status === 'absent'))
  const writes = io.calls.filter(call => call.action.startsWith('delete-'))
  assert.deepEqual(writes.map(call => call.action),
    ['delete-role-policy', 'delete-role-policy', 'delete-role', 'delete-policy-version', 'delete-policy', 'delete-parameters'])
  assert.deepEqual(writes[5].input.Names, source.slice(0, 8).map(row => row.id))
  const evidence = JSON.parse(await readFile(applied.evidence, 'utf8'))
  assert.equal(evidence.attempts.length, 6)
  assert.deepEqual(evidence.parameterBatches[0].ack.invalid, [])
  assert.equal((await io.run(ids, true)).attempts.length, 0)
  assert.equal(io.calls.filter(call => call.action.startsWith('delete-')).length, 6)
  assert.ok(io.calls.every(call => !['get-parameter', 'get-parameters', 'get-secret-value'].includes(call.action)))
})

test('foreign caller, modified SSM metadata, live stack references and live compute block without writes', async t => {
  const wrong = await fixture(t, { wrongCaller: true })
  await assert.rejects(wrong.run('CA-01', true), /IDENTITY_MISMATCH/)
  assert.deepEqual(wrong.calls.map(call => call.action), ['get-caller-identity'])
  const modified = await fixture(t, { stackRole: true, liveCluster: true })
  const changed = modified.params.get(source[0].id)
  changed.LastModifiedDate = '2026-02-02T12:00:00Z'
  const result = await modified.run('CA-01,GL-01', true)
  assert.deepEqual(result.resources.map(row => row.code), ['SSM_PARAMETER_BASELINE_CHANGED', 'IAM_ROLE_STILL_BOUND_TO_STACK'])
  assert.equal((await modified.run('CA-02', true)).resources[0].code, 'PARAMETER_RUNTIME_REQUIRES_REVIEW')
  assert.ok(modified.calls.every(call => !call.action.startsWith('delete-')))
})

test('lost batch acknowledgement reconciles the absent item and never replays the unchanged selection', async t => {
  const io = await fixture(t, { partial: true })
  const first = await io.run('CA-01..CA-02', true)
  assert.equal(first.ok, false)
  assert.deepEqual(first.resources.map(row => row.status), ['absent', 'blocked'])
  assert.equal(first.resources[1].code, 'TEST_RESPONSE_LOST')
  const second = await io.run('CA-02,CA-01', true)
  assert.equal(second.resources[0].code, 'PRIOR_REQUEST_REQUIRES_READBACK')
  assert.equal(second.resources[1].status, 'absent')
  const subset = await io.run('CA-02', true)
  assert.equal(subset.resources[0].code, 'PRIOR_REQUEST_REQUIRES_READBACK')
  assert.equal(io.calls.filter(call => call.action === 'delete-parameters').length, 1)
})
