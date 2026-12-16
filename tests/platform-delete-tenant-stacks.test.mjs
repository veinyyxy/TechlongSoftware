import assert from 'node:assert/strict'
import test from 'node:test'
import { inspectPermanentTenantStacks } from '../ops/platform-hosting-deploy-v1/platform-delete-tenant-stacks.mjs'

const target = {
  scope: { account: '111111111111', region: 'ca-central-1', environment: 'portable-cell-a' },
  names: { cellCluster: 'portable-cell-a-cluster' },
  owner: 'a'.repeat(64),
  firstOpen: {
    enabled: false,
    tenantStackPrefix: 'platform-a-',
    cloudFormationRoleArn: 'arn:aws:iam::111111111111:role/portable-cell-a-tenant-deployer',
  },
}

function stack(kind, suffix, extra = {}) {
  const { account, region, environment } = target.scope
  const { segment, managed } = {
    workload: { segment: 'tenant', managed: 'techlong-provisioner' },
    media: { segment: 'media', managed: 'techlong-first-open-media' },
    execution: { segment: 'exec', managed: 'techlong-first-open-injection' },
  }[kind]
  const appInstanceId = `app_${'b'.repeat(8)}${suffix.repeat(16)}`
  const name = extra.name ?? `platform-a-${segment}-${appInstanceId.slice(-16)}`
  const id = `arn:aws:cloudformation:${region}:${account}:stack/${name}/${suffix.repeat(8)}-${suffix.repeat(4)}-${suffix.repeat(4)}-${suffix.repeat(4)}-${suffix.repeat(12)}`
  const fields = {
    Environment: environment,
    EnvironmentKey: environment,
    CellId: target.names.cellCluster,
    ManagedBy: managed,
    AppInstanceId: appInstanceId,
    WorkspaceId: `wsp_${suffix.repeat(24)}`,
    DeploymentId: `dep_${suffix.repeat(24)}`,
    ResourceGeneration: '1',
    ...(kind !== 'workload' && { FirstOpenEnvironmentId: `env_${target.owner.slice(0, 24)}` }),
    ...extra.tags,
  }
  return {
    StackName: name,
    StackId: id,
    StackStatus: extra.status ?? 'CREATE_COMPLETE',
    RoleARN: extra.role ?? target.firstOpen.cloudFormationRoleArn,
    Tags: Object.entries(fields).map(([Key, Value]) => ({ Key, Value })),
  }
}

function simulator(initial = [], secondPage = []) {
  const ownerStacks = [...initial]
  const history = []
  const request = async (service, operation, input, region) => {
    assert.equal(service, 'cloudformation')
    assert.equal(region, target.scope.region)
    history.push({ operation, input })
    if (operation === 'list-stacks') {
      const summary = ({ StackName, StackId, StackStatus }) => ({ StackName, StackId, StackStatus })
      if (input.NextToken === 'next') return { StackSummaries: secondPage.map(summary) }
      assert.deepEqual(input, {})
      return { StackSummaries: ownerStacks.map(summary), ...(secondPage.length > 0 && { NextToken: 'next' }) }
    }
    assert.equal(operation, 'describe-stacks')
    return { Stacks: [...ownerStacks, ...secondPage].filter(row => row.StackId === input.StackName) }
  }
  return { ownerStacks, history, request }
}

test('dormant opening still discovers dynamic tenant stacks with exact bindings through all pages', async () => {
  const workload = stack('workload', 'a')
  const media = stack('media', 'a')
  const execution = stack('execution', 'a')
  const foreign = stack('workload', 'f', { tags: {
    Environment: 'portable-cell-b', EnvironmentKey: 'portable-cell-b', CellId: 'portable-cell-b-cluster',
  } })
  const shared = stack('workload', 'b', { name: 'external-shared-network' })
  const deleted = stack('workload', 'c', { status: 'DELETE_COMPLETE' })
  const local = simulator([workload, shared, foreign, deleted], [media, execution])
  const result = await inspectPermanentTenantStacks(local.request, target)

  assert.deepEqual(result.found.map(({ stackId, kind, generation }) => [stackId, kind, generation]),
    [[execution.StackId, 'execution', 1], [media.StackId, 'media', 1], [workload.StackId, 'workload', 1]])
  assert.deepEqual(result.blockers.map(({ id, code }) => [id, code]),
    [execution, media, workload].map(({ StackId }) => [StackId, 'DYNAMIC_TENANT_RETIREMENT_REQUIRED']))
  assert.deepEqual(local.history.filter(row => row.operation === 'describe-stacks').map(row => row.input.StackName),
    [workload.StackId, foreign.StackId, media.StackId, execution.StackId])
  assert.ok(local.ownerStacks.includes(shared) && local.ownerStacks.includes(foreign))
})

test('wrong role, wrong opening identity and unmatched instance are refused before any deletion', async () => {
  const wrongRole = stack('workload', 'a', { role: 'arn:aws:iam::111111111111:role/PortableCellB' })
  const wrongEnvironment = stack('media', 'b', { tags: { FirstOpenEnvironmentId: 'env_portable_cell_b' } })
  const wrongInstance = stack('workload', 'c', { tags: { AppInstanceId: `app_${'d'.repeat(24)}` } })
  const local = simulator([wrongRole, wrongEnvironment, wrongInstance])
  const result = await inspectPermanentTenantStacks(local.request, target)

  assert.deepEqual(result.found, [])
  assert.deepEqual(result.blockers.map(row => row.id).sort(), [wrongRole.StackId, wrongEnvironment.StackId, wrongInstance.StackId].sort())
  assert.ok(result.blockers.every(row => row.code === 'DYNAMIC_TENANT_STACK_OWNERSHIP_UNCONFIRMED'))
})

test('the same discovery sees a new tenant between preview and preflight', async () => {
  const local = simulator()
  assert.deepEqual(await inspectPermanentTenantStacks(local.request, target), { found: [], blockers: [] })
  local.ownerStacks.push(stack('workload', 'a'))
  assert.equal((await inspectPermanentTenantStacks(local.request, target)).blockers[0].code,
    'DYNAMIC_TENANT_RETIREMENT_REQUIRED')
})

test('foreign regional ARN and repeated page cursor stop discovery', async () => {
  const foreignArn = stack('workload', 'a')
  foreignArn.StackId = foreignArn.StackId.replace('ca-central-1', 'us-west-1')
  await assert.rejects(inspectPermanentTenantStacks(simulator([foreignArn]).request, target), /TENANT_STACK_DISCOVERY_SCOPE/)
  const repeat = async () => ({ StackSummaries: [], NextToken: 'repeat' })
  await assert.rejects(inspectPermanentTenantStacks(repeat, target), /TENANT_STACK_DISCOVERY_PAGE/)
})
