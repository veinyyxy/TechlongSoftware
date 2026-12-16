import assert from 'node:assert/strict'
import test from 'node:test'
import { sha256Hex } from '../lib/deployments/execution/hash.ts'
import { deriveTenantOwnershipMarker, deriveTenantResourceIdentityFromPlan,
  deriveTenantRuntimeSecretName } from '../lib/deployments/execution/tenant-database.ts'
import { renderFirstOpenTenantExecutionStack, renderFirstOpenTenantMediaStack } from '../ops/platform-hosting-v1/first-open-tenant-media.ts'
import { firstOpenTenantStackName } from '../ops/platform-hosting-v1/first-open-environment.ts'
import { createFailedTenantInventory } from '../ops/platform-hosting-deploy-v1/platform-failed-tenant-inventory.mjs'
import { firstOpenTestEnvironment } from './fixtures/first-open-environment.mjs'

const providerError = (providerCode, providerDetail) => Object.assign(
  new Error('OFFLINE_PROVIDER_REJECTED'), { providerCode, providerDetail })
const tags = attributes => Object.entries(attributes).map(([Key, Value]) => ({ Key, Value }))

async function fixture() {
  const environment = firstOpenTestEnvironment('402010193138', 'ca-central-1', 'failed-run', 'example.test')
  const { account, region, cellKey, environmentKey, environmentId } = environment
  const instanceId = 'app_' + 'a'.repeat(24)
  const exact = { instanceId, workspaceId: 'wsp_' + 'b'.repeat(24), deploymentId: 'dep_' + 'c'.repeat(24),
    executionId: 'exec_' + 'd'.repeat(32), environmentId, host: environment.rds.host, resourceId: environment.rds.resourceId }
  const identity = await deriveTenantResourceIdentityFromPlan({ appInstanceId: instanceId, workspaceId: exact.workspaceId,
    productId: 'prod_restaurant_ordering_system', environmentId, cellKey }, { databaseName: 'tenant_main', roleName: 'tenant_login' }, environmentKey)
  const fence = { schemaVersion: 1, intent: 'provision', state: 'active', epoch: 1, operationHash: 'f'.repeat(64), ownerDeploymentId: exact.deploymentId,
    marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1`, resourceFence: { schemaVersion: 1, identity,
      generation: 1, ownerDeploymentId: exact.deploymentId, ownershipMarker: deriveTenantOwnershipMarker(identity, 1) } }
  const mediaRoleBoundaryArn = `arn:aws:iam::${account}:policy/OwnMediaBoundary`
  const tenantExecutionRoleBoundaryArn = `arn:aws:iam::${account}:policy/OwnExecutionBoundary`
  const target = { scope: { account, region, environment: environmentKey }, names: { cellCluster: cellKey, mediaBucket: environment.mediaBucket },
    stackIds: { platform: environment.platformStackId, cell: environment.cellStackId }, rds: { identifier: environment.rds.identifier },
    firstOpen: { tenantStackPrefix: environment.tenantStackPrefix, tenantMediaRolePrefix: environment.tenantMediaRolePrefix,
      cloudFormationRoleArn: environment.cloudFormationRoleArn, tenantImage: environment.tenantImage,
      installation: { mediaRoleBoundaryArn, tenantExecutionRoleBoundaryArn } } }
  const binding = { exact, environment, fence }
  const name = deriveTenantRuntimeSecretName(fence.resourceFence)
  const versionId = await sha256Hex(`first-open:${fence.operationHash}:runtime`)
  const pin = { arn: `arn:aws:secretsmanager:${region}:${account}:secret:${name}-Abc123`, versionId }
  const secret = { ARN: pin.arn, Name: name, VersionIdsToStages: { [versionId]: ['AWSCURRENT'] },
    Tags: tags({ OwnershipMarker: fence.resourceFence.ownershipMarker, ManagedBy: 'techlong-deployment-worker',
      ResourceGeneration: '1', SecretSchema: 'techlong-runtime-management-tls-v1' }) }
  const plans = {
    media: renderFirstOpenTenantMediaStack(environment, fence, mediaRoleBoundaryArn),
    execution: renderFirstOpenTenantExecutionStack({ environment, fence, boundaryArn: tenantExecutionRoleBoundaryArn, applicationSecret: pin }),
  }
  const resources = new Map()
  const calls = []
  const state = { secret, service: null, stopping: [], objects: [], errors: new Map() }
  function addRole(kind, { noRole = false, noStack = false, status = 'CREATE_COMPLETE' } = {}) {
    const plan = plans[kind]
    const [logicalId, { Properties }] = Object.entries(plan.template.Resources)[0]
    const { Policies: [policy] } = Properties
    const role = { RoleName: plan.roleName, Arn: plan.roleArn, RoleId: 'AROA'+(kind === 'media' ? 'M' : 'E').repeat(16),
      AssumeRolePolicyDocument: Properties.AssumeRolePolicyDocument, Tags: tags(plan.tags),
      PermissionsBoundary: { PermissionsBoundaryType: 'PermissionsBoundaryPolicy', PermissionsBoundaryArn: Properties.PermissionsBoundary } }
    const stack = { StackName: plan.stackName, StackId: `arn:aws:cloudformation:${region}:${account}:stack/${plan.stackName}/12345678-2345-3456-4567-567890abcdef`,
      RoleARN: environment.cloudFormationRoleArn, Tags: tags(plan.tags), StackStatus: status, EnableTerminationProtection: false,
      Outputs: noRole ? [] : [{ OutputKey: 'RoleArn', OutputValue: role.Arn }, { OutputKey: 'RoleId', OutputValue: role.RoleId }] }
    const item = { template: plan.template, members: noRole ? [] : [{ LogicalResourceId: logicalId, ResourceType: 'AWS::IAM::Role',
      PhysicalResourceId: role.RoleName }], stack: noStack ? null : stack, role: noRole ? null : role, policy }
    resources.set(kind, item)
    return item
  }
  async function addWorkload() {
    const name = firstOpenTenantStackName(environment, instanceId)
    const serviceArn = `arn:aws:ecs:${region}:${account}:service/${cellKey}/tenant-${instanceId.slice(-16)}-ecs-service`
    const task = `arn:aws:ecs:${region}:${account}:task-definition/tenant-test:1`
    const template = { Resources: { TenantService: { Type: 'AWS::ECS::Service' }, TenantTaskDefinition: { Type: 'AWS::ECS::TaskDefinition' } } }
    const stack = { StackName: name, StackId: `arn:aws:cloudformation:${region}:${account}:stack/${name}/12345678-2345-3456-4567-567890abcdef`,
      RoleARN: environment.cloudFormationRoleArn, Tags: tags({ ManagedBy: 'techlong-provisioner', Environment: environmentKey,
        EnvironmentKey: environmentKey, CellId: cellKey, AppInstanceId: instanceId, WorkspaceId: exact.workspaceId,
        DeploymentId: exact.deploymentId, ResourceGeneration: '1', ExternalOperationEpoch: '1', ExternalOperationIntent: 'provision',
        ExternalOperationMarker: fence.marker, ExternalOperationHash: fence.operationHash }),
      StackStatus: 'CREATE_FAILED', EnableTerminationProtection: false }
    resources.set('workload', { stack, template, members: [
      { LogicalResourceId: 'TenantService', ResourceType: 'AWS::ECS::Service', PhysicalResourceId: serviceArn },
      { LogicalResourceId: 'TenantTaskDefinition', ResourceType: 'AWS::ECS::TaskDefinition', PhysicalResourceId: task },
    ] })
    state.service = { serviceArn, clusterArn: environment.ingress.clusterArn, status: 'ACTIVE', taskDefinition: task }
    binding.workloadTemplateSha256 = await sha256Hex(template)
    return stack
  }
  const request = async (service, action, input) => {
    calls.push(`${service}:${action}`)
    if (state.errors.has(action)) throw state.errors.get(action)
    const stack = [...resources.values()].find(item => item.stack &&
      [item.stack.StackId, item.stack.StackName].includes(input.StackName))
    const role = [...resources.values()].find(item => item.role?.RoleName && item.role.RoleName === input.RoleName)
    switch (`${service}:${action}`) {
      case 'cloudformation:describe-stacks':
        if (!stack) throw providerError('ValidationError', `Stack with id ${input.StackName} does not exist`)
        return { Stacks: [stack.stack] }
      case 'cloudformation:get-template': return { TemplateBody: JSON.stringify(stack.template) }
      case 'cloudformation:list-stack-resources': return { StackResourceSummaries: stack.members }
      case 'iam:get-role':
        if (!role) throw providerError('NoSuchEntity')
        return { Role: role.role }
      case 'iam:get-role-policy': return { ...role.policy, RoleName: role.role.RoleName }
      case 'iam:list-role-policies': return { PolicyNames: [role.policy.PolicyName] }
      case 'iam:list-attached-role-policies': return { AttachedPolicies: [] }
      case 'secretsmanager:describe-secret':
        assert.equal(input.SecretId, name)
        if (!state.secret) throw providerError('ResourceNotFoundException')
        return state.secret
      case 'ecs:describe-services':
        return state.service ? { services: [state.service] } : { services: [], failures: [{ arn: input.services[0], reason: 'MISSING' }] }
      case 'ecs:list-tasks': return { taskArns: input.desiredStatus === 'STOPPED' ? state.stopping.map(task => task.taskArn) : [] }
      case 'ecs:describe-tasks': return { tasks: state.stopping }
      case 's3api:head-bucket': assert.equal(input.ExpectedBucketOwner, account); return {}
      case 's3api:list-multipart-uploads':
      case 's3api:list-object-versions': return { IsTruncated: false }
      case 's3api:list-objects-v2': return { IsTruncated: false, Contents: state.objects }
      default: throw Error('UNEXPECTED_NETWORK_ACTION')
    }
  }
  return { binding, target, request, ...createFailedTenantInventory(request, target), calls, state, addRole, addWorkload, pin }
}

test('discovers partial resources whose successful CloudFormation or Secret response was lost', async () => {
  const f = await fixture()
  const media = f.addRole('media')
  const current = await f.read(f.binding)
  assert.deepEqual(current.blocked, [])
  assert.equal(current.stacks.workload, null)
  assert.equal(current.stacks.execution, null)
  assert.equal(current.stacks.media.id, media.stack.StackId)
  assert.equal(current.stacks.media.roleId, media.role.RoleId)
  assert.equal(current.secretState, 'present')
  assert.equal(current.secret.arn, f.pin.arn)
  assert.equal(current.secret.versionId, f.pin.versionId)
  assert.ok(f.calls.every(call => /:(describe|get|list|head)-/.test(call) && call !== 'secretsmanager:get-secret-value'))
})

test('accepts an exact rolled-back role stack even if no IAM role was created', async () => {
  const f = await fixture()
  const media = f.addRole('media', { noRole: true, status: 'ROLLBACK_COMPLETE' })
  const current = await f.read(f.binding)
  assert.deepEqual(current.blocked, [])
  assert.equal(current.stacks.media.id, media.stack.StackId)
  assert.equal(current.stacks.media.roleId, undefined)
})

test('blocks same-name foreign targets and physical replacement after an approved plan', async () => {
  const f = await fixture()
  const media = f.addRole('media')
  const approved = await f.read(f.binding)
  media.stack.StackId = media.stack.StackId.replace('/12345678-', '/87654321-')
  assert.deepEqual((await f.read(f.binding, approved)).blocked, [{ resource: 'media', code: 'FAILED_TENANT_STACK_DRIFT' }])
  media.stack.Tags = media.stack.Tags.map(tag => tag.Key === 'WorkspaceId' ? { ...tag, Value: 'wsp_' + 'e'.repeat(24) } : tag)
  const current = await f.read(f.binding)
  assert.deepEqual(current.stacks.media, { state: 'unknown' })
  assert.deepEqual(current.blocked, [{ resource: 'media', code: 'FAILED_TENANT_STACK_OWNER' }])
})

test('role or running process behind a deleted stack keeps the scope unconfirmed', async () => {
  const f = await fixture()
  f.addRole('media', { noStack: true })
  const { exact, environment } = f.binding
  f.state.stopping = [{ taskArn: environment.ingress.clusterArn.replace(':cluster/', ':task/') + '/' + '9'.repeat(32),
    clusterArn: environment.ingress.clusterArn, group: `service:tenant-${exact.instanceId.slice(-16)}-ecs-service`,
    desiredStatus: 'STOPPED', lastStatus: 'DEACTIVATING' }]
  assert.deepEqual((await f.read(f.binding)).blocked, [
    { resource: 'media', code: 'FAILED_TENANT_ROLE_REMAINS' }, { resource: 'workload', code: 'FAILED_TENANT_ECS_REMAINS' },
  ])
})

test('a partial workload requires the persisted Original and exact physical ECS service binding', async () => {
  const f = await fixture()
  const workload = await f.addWorkload()
  const approved = await f.read(f.binding)
  assert.deepEqual(approved.blocked, [])
  assert.equal(approved.stacks.workload.id, workload.StackId)
  assert.equal(approved.stacks.workload.serviceArn, f.state.service.serviceArn)
  f.state.service.taskDefinition = f.state.service.taskDefinition.replace(':1', ':2')
  assert.deepEqual((await f.read(f.binding, approved)).blocked, [{ resource: 'workload', code: 'FAILED_TENANT_ECS_BINDING' }])
  delete f.binding.workloadTemplateSha256
  assert.deepEqual((await f.read(f.binding)).blocked, [{ resource: 'workload', code: 'FAILED_TENANT_WORKLOAD_BINDING' }])
})

test('keeps the approved role scoped when the approved Secret has already disappeared', async () => {
  const f = await fixture()
  const execution = f.addRole('execution')
  const approved = await f.read(f.binding)
  assert.deepEqual(approved.blocked, [])
  f.state.secret = null
  const current = await f.read(f.binding, approved)
  assert.deepEqual(current.blocked, [])
  assert.equal(current.secretState, 'absent')
  assert.equal(current.stacks.execution.id, execution.stack.StackId)
  execution.stack.StackStatus = 'DELETE_IN_PROGRESS'
  assert.deepEqual((await f.read(f.binding, approved)).stacks.execution, { ...approved.stacks.execution, state: 'pending' })
})

test('distinguishes denied read, unexpected Secret versions and foreign S3 prefixes from absence', async () => {
  const f = await fixture()
  f.state.secret.VersionIdsToStages['e'.repeat(64)] = ['AWSPREVIOUS']
  f.state.objects = [{ Key: 'tenants/app_other/foreign', ETag: '"etag"' }]
  f.state.errors.set('describe-stacks', providerError('AccessDenied'))
  const current = await f.read(f.binding)
  assert.deepEqual(current.blocked, [
    { resource: 'execution', code: 'AccessDenied' }, { resource: 'media', code: 'AccessDenied' },
    { resource: 'objects', code: 'TENANT_RETIREMENT_S3_PREFIX' }, { resource: 'secret', code: 'FAILED_TENANT_SECRET_OWNER' },
    { resource: 'workload', code: 'AccessDenied' },
  ])
  assert.equal(current.secretState, 'unknown')
  assert.deepEqual(current.stacks.workload, { state: 'unknown' })
})

test('environment drift stops before any request', async () => {
  const f = await fixture()
  f.binding.environment.tenantImage = 'foreign'
  await assert.rejects(f.read(f.binding), /FAILED_TENANT_INVENTORY_SCOPE/)
  assert.equal(f.calls.length, 0)
})
