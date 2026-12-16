import { firstOpenTenantStackName } from '../platform-hosting-v1/first-open-environment.ts'
import { FIRST_OPEN_EXECUTION_MANAGED_BY, FIRST_OPEN_MEDIA_MANAGED_BY, firstOpenTenantExecutionStackName,
  firstOpenTenantMediaStackName } from '../platform-hosting-v1/first-open-tenant-media.ts'
import { requireState } from './permanent-cli.mjs'

const tenantStacks = [
  { segment: 'tenant', kind: 'workload', managed: 'techlong-provisioner', stackName: firstOpenTenantStackName },
  { segment: 'media', kind: 'media', managed: FIRST_OPEN_MEDIA_MANAGED_BY, stackName: firstOpenTenantMediaStackName },
  { segment: 'exec', kind: 'execution', managed: FIRST_OPEN_EXECUTION_MANAGED_BY, stackName: firstOpenTenantExecutionStackName },
]
const instanceId = /^app_[a-f0-9]{24}$/
const workspaceId = /^wsp_[a-f0-9]{24}$/
const deploymentId = /^dep_[a-f0-9]{24}$/
const stackUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function readTags(tags) {
  if (!Array.isArray(tags) || tags.some(row => typeof row?.Key !== 'string' || typeof row.Value !== 'string') ||
    new Set(tags.map(row => row.Key)).size !== tags.length) return null
  return Object.fromEntries(tags.map(({ Key, Value }) => [Key, Value]))
}

/** Discover candidate stacks even when the opening switch is closed. A name is
 * sufficient to require inspection but insufficient to claim or retire assets. */
export async function inspectPermanentTenantStacks(request, target) {
  const opening = target.firstOpen
  if (!opening) return { found: [], blockers: [] }
  const { account, region, environment } = target.scope
  const environmentId = environment === 'aws-sandbox-ca-central-1' ? 'env_aws_sandbox_ca_central_1' : `env_${target.owner.slice(0, 24)}`
  const prefix = `arn:aws:cloudformation:${region}:${account}:stack/`
  const names = { tenantStackPrefix: opening.tenantStackPrefix }
  const checks = tenantStacks.map(binding => ({ ...binding, namePrefix: `${opening.tenantStackPrefix}${binding.segment}-` }))
  const blockers = []
  const found = []
  const tokens = new Set()
  const ids = new Set()
  let nextToken
  do {
    const page = await request('cloudformation', 'list-stacks', nextToken ? { NextToken: nextToken } : {}, region)
    requireState(Array.isArray(page?.StackSummaries), 'TENANT_STACK_DISCOVERY_PAGE')
    for (const row of page.StackSummaries) {
      requireState(typeof row?.StackName === 'string' && typeof row.StackStatus === 'string', 'TENANT_STACK_DISCOVERY_PAGE')
      const match = checks.find(({ namePrefix }) => row.StackName.startsWith(namePrefix) &&
        /^[a-f0-9]{16}$/.test(row.StackName.slice(namePrefix.length)))
      if (!match || row.StackStatus === 'DELETE_COMPLETE') continue
      const qualifiedPrefix = `${prefix}${row.StackName}/`
      requireState(typeof row.StackId === 'string' && row.StackId.startsWith(qualifiedPrefix) &&
        stackUuid.test(row.StackId.slice(qualifiedPrefix.length)) && !ids.has(row.StackId),
      'TENANT_STACK_DISCOVERY_SCOPE')
      ids.add(row.StackId)
      const result = await request('cloudformation', 'describe-stacks', { StackName: row.StackId }, region)
      const stack = result.Stacks?.[0]
      requireState(!result.NextToken && result.Stacks?.length === 1 && stack?.StackId === row.StackId &&
        stack.StackName === row.StackName && typeof stack.StackStatus === 'string', 'TENANT_STACK_DISCOVERY_READBACK')
      if (stack.StackStatus === 'DELETE_COMPLETE') continue
      const { kind, managed, stackName } = match
      const tags = readTags(stack.Tags)
      if (tags?.EnvironmentKey && tags.EnvironmentKey === tags.Environment && tags.EnvironmentKey !== environment &&
          tags.CellId && tags.CellId !== target.names.cellCluster) continue
      const own = tags && tags.Environment === environment && tags.EnvironmentKey === environment && tags.CellId === target.names.cellCluster &&
        tags.ManagedBy === managed && instanceId.test(tags.AppInstanceId) && workspaceId.test(tags.WorkspaceId) &&
        deploymentId.test(tags.DeploymentId) && /^[1-9][0-9]{0,8}$/.test(tags.ResourceGeneration) &&
        ((kind === 'workload' && tags.FirstOpenEnvironmentId === undefined) || tags.FirstOpenEnvironmentId === environmentId) &&
        stack.RoleARN === opening.cloudFormationRoleArn && !stack.ParentId && !stack.RootId &&
        stackName(names, tags.AppInstanceId) === row.StackName
      if (!own) {
        blockers.push({ id: row.StackId, code: 'DYNAMIC_TENANT_STACK_OWNERSHIP_UNCONFIRMED' })
        continue
      }
      found.push({ stackId: row.StackId, kind, appInstanceId: tags.AppInstanceId,
        deploymentId: tags.DeploymentId, generation: Number(tags.ResourceGeneration), status: stack.StackStatus })
      blockers.push({ id: row.StackId, code: 'DYNAMIC_TENANT_RETIREMENT_REQUIRED' })
    }
    nextToken = page.NextToken
    if (nextToken !== undefined) {
      requireState(typeof nextToken === 'string' && nextToken.length > 0 && tokens.size < 500 && !tokens.has(nextToken), 'TENANT_STACK_DISCOVERY_PAGE')
      tokens.add(nextToken)
    }
  } while (nextToken)
  return { found: found.sort((a, b) => a.stackId.localeCompare(b.stackId)), blockers: blockers.sort((a, b) => a.id.localeCompare(b.id)) }
}
