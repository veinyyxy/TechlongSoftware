import { hash } from '../temporary-idle/environment-cfn.mjs'
import { sha256Hex } from '../../lib/deployments/execution/hash.ts'
import { sharedTenantObjectPrefix } from '../../lib/deployments/execution/first-open-shared-media.mjs'
import { iamPolicyDocument, sharedTenantMediaTaskRoleArn } from '../../lib/deployments/execution/first-open-shared-media-access.ts'
import { assertTenantResourceFence, deriveTenantResourceIdentityFromPlan,
  deriveTenantRuntimeSecretName } from '../../lib/deployments/execution/tenant-database.ts'
import { firstOpenTenantStackName } from '../platform-hosting-v1/first-open-environment.ts'
import { FIRST_OPEN_EXECUTION_MANAGED_BY, FIRST_OPEN_EXECUTION_ROLE_LOGICAL_ID, FIRST_OPEN_MEDIA_MANAGED_BY,
  FIRST_OPEN_MEDIA_ROLE_LOGICAL_ID, firstOpenTenantExecutionRoleName, firstOpenTenantExecutionStackName, firstOpenTenantMediaStackName,
  renderFirstOpenTenantExecutionStack, renderFirstOpenTenantMediaStack } from '../platform-hosting-v1/first-open-tenant-media.ts'
import { errorCode, requireState } from './permanent-cli.mjs'
import { readTenantMedia, readTenantStackExact } from './platform-delete-tenant.mjs'

const digest = /^[a-f0-9]{64}$/
const roleId = /^AROA[A-Z0-9]{16,32}$/
const deletable = new Set(['CREATE_COMPLETE', 'CREATE_FAILED', 'ROLLBACK_COMPLETE', 'ROLLBACK_FAILED',
  'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'])
const unknown = Object.freeze({ state: 'unknown' })
const same = (a, b) => hash(a) === hash(b)
const requireInventory = (condition, code) => requireState(condition, `FAILED_TENANT_${code}`)

function uniqueMap(rows, key, value, code) {
  requireInventory(Array.isArray(rows) && rows.every(row => typeof row?.[key] === 'string' && typeof row?.[value] === 'string') &&
    new Set(rows.map(row => row[key])).size === rows.length, code)
  return Object.fromEntries(rows.map(row => [row[key], row[value]]))
}

async function checkBinding(binding, target) {
  const { exact, environment, fence } = binding
  const { scope, names, firstOpen, stackIds } = target
  const resource = fence?.resourceFence
  assertTenantResourceFence(resource)
  const { identity } = resource
  const { appInstanceId, workspaceId, productId, environmentId, cellKey, databaseName, roleName } = identity
  requireInventory(same(identity, await deriveTenantResourceIdentityFromPlan({ appInstanceId, workspaceId,
    productId, environmentId, cellKey }, { databaseName, roleName }, scope.environment)), 'IDENTITY_DERIVATION')
  requireInventory(/^app_[a-f0-9]{24}$/.test(exact.instanceId) && /^exec_[a-f0-9]{32}$/.test(exact.executionId) &&
    /^wsp_[a-f0-9]{24}$/.test(exact.workspaceId) && /^dep_[a-f0-9]{24}$/.test(exact.deploymentId) &&
    identity.appInstanceId === exact.instanceId && identity.workspaceId === exact.workspaceId &&
    identity.environmentId === exact.environmentId && identity.cellKey === names.cellCluster &&
    environment.environmentId === exact.environmentId && environment.account === scope.account && environment.region === scope.region &&
    environment.environmentKey === scope.environment && environment.cellKey === names.cellCluster &&
    environment.platformStackId === stackIds.platform && environment.cellStackId === stackIds.cell &&
    environment.tenantStackPrefix === firstOpen.tenantStackPrefix && environment.tenantMediaRolePrefix === firstOpen.tenantMediaRolePrefix &&
    environment.mediaBucket === names.mediaBucket && environment.cloudFormationRoleArn === firstOpen.cloudFormationRoleArn &&
    environment.tenantImage === firstOpen.tenantImage && environment.rds.identifier === target.rds.identifier &&
    (!exact.host || environment.rds.host === exact.host) && (!exact.resourceId || environment.rds.resourceId === exact.resourceId) &&
    resource.ownerDeploymentId === exact.deploymentId && fence.ownerDeploymentId === exact.deploymentId &&
    resource.generation === 1 && fence.epoch === 1 && fence.intent === 'provision' && fence.schemaVersion === 1 &&
    fence.state === 'active' && fence.provisionPredecessor === undefined &&
    fence.marker === `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` && digest.test(fence.operationHash), 'INVENTORY_SCOPE')
}

function stackTags(binding, managed) {
  const { environment, exact, fence } = binding
  return { ManagedBy: managed, Environment: environment.environmentKey, EnvironmentKey: environment.environmentKey,
    CellId: environment.cellKey, AppInstanceId: exact.instanceId, WorkspaceId: exact.workspaceId, DeploymentId: exact.deploymentId,
    ResourceGeneration: '1', ExternalOperationEpoch: '1', ExternalOperationIntent: 'provision',
    ExternalOperationMarker: fence.marker, ExternalOperationHash: fence.operationHash,
    ...(managed !== 'techlong-provisioner' && { FirstOpenEnvironmentId: environment.environmentId }) }
}

async function observeRuntimeSecret(request, binding, approved) {
  const { fence, environment } = binding
  const name = deriveTenantRuntimeSecretName(fence.resourceFence)
  // CreateSecret uses this exact idempotency token for the initial version.
  const versionId = await sha256Hex(`first-open:${fence.operationHash}:runtime`)
  const prefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${name}-`
  const pin = binding.pin
  requireInventory(!pin || typeof pin.arn === 'string' && pin.arn.startsWith(prefix) &&
    /^[A-Za-z0-9]{6}$/.test(pin.arn.slice(prefix.length)) && pin.versionId === versionId, 'SECRET_BINDING')
  let observed
  try {
    observed = await request('secretsmanager', 'describe-secret', { SecretId: name })
  } catch (error) {
    if (error.providerCode === 'ResourceNotFoundException') return { secret: null, secretState: 'absent' }
    throw error
  }
  const { ARN: arn, VersionIdsToStages: versions, DeletedDate } = observed
  const expected = { ManagedBy: 'techlong-deployment-worker', SecretSchema: 'techlong-runtime-management-tls-v1',
    ResourceGeneration: '1', OwnershipMarker: fence.resourceFence.ownershipMarker }
  requireInventory(typeof arn === 'string' && arn.startsWith(prefix) && /^[A-Za-z0-9]{6}$/.test(arn.slice(prefix.length)) &&
    observed.Name === name && (!pin || pin.arn === arn) && !observed.PrimaryRegion && !observed.ReplicationStatus?.length &&
    same(uniqueMap(observed.Tags, 'Key', 'Value', 'SECRET_TAGS'), expected) &&
    versions && Object.keys(versions).length === 1 && same(versions[versionId], ['AWSCURRENT']), 'SECRET_OWNER')
  const secret = { arn, name, versionId, ownershipMarker: expected.OwnershipMarker }
  requireInventory(!approved || approved.secret && same(approved.secret, secret), 'SECRET_DRIFT')
  return { secret, secretState: DeletedDate ? 'scheduled' : 'present' }
}

async function assignedRole(request, roleArn) {
  const RoleName = roleArn.split('/').at(-1)
  try {
    const { Role } = await request('iam', 'get-role', { RoleName })
    requireInventory(Role?.Arn === roleArn && Role.RoleName === RoleName && roleId.test(Role.RoleId), 'ROLE_OWNER')
    return Role
  } catch (error) {
    if (error.providerCode === 'NoSuchEntity' || error.providerCode === 'NoSuchEntityException') return null
    throw error
  }
}

async function confirmRole(request, role, plan) {
  const { Properties: expected } = Object.values(plan.template.Resources)[0]
  const actualTags = role.Tags?.filter(tag => !tag.Key?.startsWith('aws:'))
  requireInventory(role.PermissionsBoundary?.PermissionsBoundaryArn === expected.PermissionsBoundary &&
    role.PermissionsBoundary.PermissionsBoundaryType === 'PermissionsBoundaryPolicy' &&
    same(uniqueMap(actualTags, 'Key', 'Value', 'ROLE_TAGS'), plan.tags) &&
    same(iamPolicyDocument(role.AssumeRolePolicyDocument), expected.AssumeRolePolicyDocument), 'ROLE_OWNER')
  const { PolicyName, PolicyDocument } = expected.Policies[0]
  const { RoleName } = role
  const [inline, list, attachments] = await Promise.all([
    request('iam', 'get-role-policy', { RoleName, PolicyName }),
    request('iam', 'list-role-policies', { RoleName }),
    request('iam', 'list-attached-role-policies', { RoleName }),
  ])
  requireInventory(inline.RoleName === RoleName && inline.PolicyName === PolicyName &&
    same(iamPolicyDocument(inline.PolicyDocument), PolicyDocument) && same(list.PolicyNames, [PolicyName]) &&
    !list.IsTruncated && !list.Marker && !attachments.IsTruncated && !attachments.Marker &&
    Array.isArray(attachments.AttachedPolicies) && attachments.AttachedPolicies.length === 0, 'ROLE_POLICY')
}

async function observeService(request, cluster, serviceArn) {
  const response = await request('ecs', 'describe-services', { cluster, services: [serviceArn] })
  const service = response.services?.[0]
  if (!service) {
    requireInventory(response.services?.length === 0 && response.failures?.length === 1 &&
      response.failures[0].arn === serviceArn && response.failures[0].reason === 'MISSING', 'ECS_READBACK')
    return null
  }
  requireInventory(response.services?.length === 1 && !response.failures?.length && service.serviceArn === serviceArn &&
    service.clusterArn === cluster && ['ACTIVE', 'DRAINING', 'INACTIVE'].includes(service.status), 'ECS_OWNER')
  return service
}

async function verifyNoLiveTasks(request, cluster, serviceArn, service) {
  requireInventory(!service || service.status === 'INACTIVE' && service.runningCount === 0 &&
    service.pendingCount === 0 && service.desiredCount === 0, 'ECS_REMAINS')
  const serviceName = serviceArn.split('/').at(-1)
  const [running, stopping] = await Promise.all(['RUNNING', 'STOPPED'].map(desiredStatus =>
    request('ecs', 'list-tasks', { cluster, serviceName, desiredStatus })))
  const prefix = cluster.replace(':cluster/', ':task/') + '/'
  const taskArns = stopping.taskArns
  requireInventory(Array.isArray(running.taskArns) && !running.taskArns.length && !running.nextToken &&
    Array.isArray(taskArns) && !stopping.nextToken && new Set(taskArns).size === taskArns.length &&
    taskArns.every(arn => typeof arn === 'string' && arn.startsWith(prefix) && /^[a-f0-9]{32}$/.test(arn.slice(prefix.length))),
  'ECS_REMAINS')
  if (taskArns.length) {
    const { tasks, failures } = await request('ecs', 'describe-tasks', { cluster, tasks: taskArns })
    requireInventory(!failures?.length && tasks?.length === taskArns.length &&
      new Set(tasks.map(task => task.taskArn)).size === taskArns.length &&
      tasks.every(task => taskArns.includes(task.taskArn) && task.clusterArn === cluster &&
        task.group === `service:${serviceName}` && task.desiredStatus === 'STOPPED' && task.lastStatus === 'STOPPED'), 'ECS_REMAINS')
  }
}

async function observeStack(request, target, binding, definition, approved, applicationSecret) {
  const { kind, name, managed, roleArn, serviceArn, cluster } = definition
  const expected = approved?.stacks[kind]
  // Always check the deterministic name for replacement before consulting the
  // pinned physical ID. An old deleted ID alone cannot rule out a new stack.
  let row = await readTenantStackExact(request, target.scope, name)
  if (!row && expected) row = await readTenantStackExact(request, target.scope, name, expected.id)
  if (!row) {
    if (kind === 'workload') await verifyNoLiveTasks(request, cluster, serviceArn, await observeService(request, cluster, serviceArn))
    else requireInventory(!await assignedRole(request, roleArn), 'ROLE_REMAINS')
    return null
  }
  const tags = uniqueMap(row.Tags, 'Key', 'Value', 'STACK_TAGS')
  requireInventory(row.RoleARN === binding.environment.cloudFormationRoleArn && !row.ParentId && !row.RootId &&
    row.EnableTerminationProtection === false &&
    Object.entries(stackTags(binding, managed)).every(([key, value]) => tags[key] === value), 'STACK_OWNER')
  requireInventory(!approved || expected?.id === row.StackId, 'STACK_DRIFT')
  // Re-read the exact ID before deriving any approved delete target.
  const qualified = await readTenantStackExact(request, target.scope, name, row.StackId)
  requireInventory(qualified && qualified.StackStatus === row.StackStatus && qualified.RoleARN === row.RoleARN &&
    qualified.EnableTerminationProtection === row.EnableTerminationProtection && !qualified.ParentId && !qualified.RootId &&
    same(uniqueMap(qualified.Tags, 'Key', 'Value', 'STACK_TAGS'), tags), 'STACK_READBACK')
  if (expected && row.StackStatus === 'DELETE_IN_PROGRESS') return { ...expected, state: 'pending' }
  requireInventory(deletable.has(row.StackStatus), 'STACK_STATUS')
  const [original, children] = await Promise.all([
    request('cloudformation', 'get-template', { StackName: row.StackId, TemplateStage: 'Original' }),
    request('cloudformation', 'list-stack-resources', { StackName: row.StackId }),
  ])
  let template
  try { template = typeof original.TemplateBody === 'string' ? JSON.parse(original.TemplateBody) : original.TemplateBody }
  catch { throw Error('FAILED_TENANT_STACK_TEMPLATE') }
  const members = children.StackResourceSummaries
  requireInventory(template?.Resources && !children.NextToken && Array.isArray(members) &&
    new Set(members.map(item => item.LogicalResourceId)).size === members.length &&
    members.every(item => template.Resources[item.LogicalResourceId]?.Type === item.ResourceType), 'STACK_CONTENTS')
  const contents = { id: row.StackId, name, templateSha256: await sha256Hex(template), tagsSha256: hash(tags) }
  if (kind === 'workload') {
    requireInventory(contents.templateSha256 === binding.workloadTemplateSha256 &&
      (!binding.workloadId || binding.workloadId === row.StackId), 'WORKLOAD_BINDING')
    const child = members.find(member => member.LogicalResourceId === 'TenantService')
    const task = members.find(member => member.LogicalResourceId === 'TenantTaskDefinition')
    requireInventory(!child?.PhysicalResourceId || child.PhysicalResourceId === serviceArn, 'ECS_SCOPE')
    const service = await observeService(request, cluster, serviceArn)
    if (service && service.status !== 'INACTIVE') {
      const prefix = `arn:aws:ecs:${target.scope.region}:${target.scope.account}:task-definition/`
      requireInventory(child?.PhysicalResourceId === serviceArn && task?.PhysicalResourceId?.startsWith(prefix) &&
        /^[A-Za-z0-9_-]+:[1-9][0-9]*$/.test(task.PhysicalResourceId.slice(prefix.length)) &&
        service.taskDefinition === task.PhysicalResourceId, 'ECS_BINDING')
    } else await verifyNoLiveTasks(request, cluster, serviceArn, service)
    if (child?.PhysicalResourceId) contents.serviceArn = serviceArn
  } else {
    const { environment, fence } = binding
    const { mediaRoleBoundaryArn, tenantExecutionRoleBoundaryArn } = target.firstOpen.installation
    requireInventory(kind !== 'execution' || applicationSecret, 'EXECUTION_SECRET_BINDING')
    const plan = kind === 'media' ? renderFirstOpenTenantMediaStack(environment, fence, mediaRoleBoundaryArn) :
      renderFirstOpenTenantExecutionStack({ environment, fence, boundaryArn: tenantExecutionRoleBoundaryArn, applicationSecret })
    const logicalId = kind === 'media' ? FIRST_OPEN_MEDIA_ROLE_LOGICAL_ID : FIRST_OPEN_EXECUTION_ROLE_LOGICAL_ID
    requireInventory(plan.roleArn === roleArn && same(template, plan.template) && same(tags, plan.tags) &&
      members.every(member => member.LogicalResourceId === logicalId && (!member.PhysicalResourceId || member.PhysicalResourceId === plan.roleName)),
    'ROLE_TEMPLATE')
    const role = await assignedRole(request, roleArn)
    if (role) {
      requireInventory(members[0]?.PhysicalResourceId === plan.roleName && (!expected?.roleId || expected.roleId === role.RoleId),
        'ROLE_BINDING')
      await confirmRole(request, role, plan)
      const outputs = uniqueMap(row.Outputs ?? [], 'OutputKey', 'OutputValue', 'ROLE_OUTPUTS')
      requireInventory(!Object.keys(outputs).length || same(outputs, { RoleArn: roleArn, RoleId: role.RoleId }), 'ROLE_OUTPUTS')
      contents.roleArn = roleArn
      contents.roleId = role.RoleId
    } else if (expected?.roleId) {
      // The same stack may have lost its already approved role during rollback.
      contents.roleArn = expected.roleArn
      contents.roleId = expected.roleId
    }
  }
  requireInventory(!expected || same(expected, contents), 'STACK_DRIFT')
  return contents
}

/** Metadata only. A missing or unusable observation is never eligible to write. */
export function createFailedTenantInventory(request, target) {
  return {
    async read(binding, approved) {
      await checkBinding(binding, target)
      const { exact, environment } = binding
      const { instanceId } = exact
      const { region, account } = target.scope
      const cluster = `arn:aws:ecs:${region}:${account}:cluster/${environment.cellKey}`
      const rolePrefix = `arn:aws:iam::${account}:role/`
      const workload = { kind: 'workload', name: firstOpenTenantStackName(environment, instanceId), managed: 'techlong-provisioner',
        cluster, serviceArn: `arn:aws:ecs:${region}:${account}:service/${environment.cellKey}/tenant-${instanceId.slice(-16)}-ecs-service` }
      const execution = { kind: 'execution', name: firstOpenTenantExecutionStackName(environment, instanceId),
        managed: FIRST_OPEN_EXECUTION_MANAGED_BY, roleArn: rolePrefix + firstOpenTenantExecutionRoleName(environment, instanceId) }
      const mediaStack = { kind: 'media', name: firstOpenTenantMediaStackName(environment, instanceId),
        managed: FIRST_OPEN_MEDIA_MANAGED_BY, roleArn: sharedTenantMediaTaskRoleArn(instanceId, environment) }
      const media = { bucket: environment.mediaBucket, prefix: sharedTenantObjectPrefix(instanceId) }
      const blocked = []
      const capture = async (resource, operation, fallback) => {
        try { return await operation() }
        catch (error) {
          blocked.push({ resource, code: errorCode(error) })
          return fallback
        }
      }
      const runtime = await capture('secret', () => observeRuntimeSecret(request, binding, approved),
        { secret: null, secretState: 'unknown' })
      const executionPin = runtime.secret ?? (runtime.secretState === 'absent' ? approved?.secret : null)
      const [stacks, objects] = await Promise.all([
        Promise.all([workload, execution, mediaStack].map(async row => [
          row.kind, await capture(row.kind, () => observeStack(request, target, binding, row, approved, executionPin), unknown),
        ])).then(Object.fromEntries),
        capture('objects', async () => {
          requireInventory(!approved || same(approved.media, media), 'S3_SCOPE')
          const entries = await readTenantMedia(request, media, account)
          requireInventory(!approved || entries.every(item => approved.objects.some(previous => same(previous, item))), 'S3_DRIFT')
          return entries
        }, []),
      ])
      return { stacks, ...runtime, media, objects, blocked: blocked.sort((a, b) => a.resource.localeCompare(b.resource)) }
    },
  }
}
