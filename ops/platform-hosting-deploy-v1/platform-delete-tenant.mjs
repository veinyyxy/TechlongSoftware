import { hash } from '../temporary-idle/environment-cfn.mjs'
import { assertTenantResourceFence, deriveTenantRuntimeSecretName } from '../../lib/deployments/execution/tenant-database.ts'
import { sharedRdsTenantNames } from '../../lib/deployments/execution/first-open-shared-rds.mjs'
import { sharedTenantObjectPrefix } from '../../lib/deployments/execution/first-open-shared-media.mjs'
import { firstOpenTenantStackName } from '../platform-hosting-v1/first-open-environment.ts'
import { firstOpenTenantExecutionStackName, firstOpenTenantMediaStackName, readExactFirstOpenRole, renderFirstOpenTenantExecutionStack,
  verifyFirstOpenTenantExecutionBoundary } from '../platform-hosting-v1/first-open-tenant-media.ts'
import { errorCode, readAwsIdentity, requireState, runPlatformCli } from './permanent-cli.mjs'
import { readS3Pages } from './platform-delete-assets.mjs'
import { readPermanentTarget, targetOwnsStack, targetStackId } from './permanent-target.mjs'
import { nativeTenantRetirementDatabase } from './tenant-retirement-postgres.mjs'

const instancePattern = /^app_[a-f0-9]{24}$/
const digest = /^[a-f0-9]{64}$/
const oid = /^[1-9][0-9]{0,9}$/
const roleId = /^AROA[A-Z0-9]{16,32}$/
const kinds = ['workload', 'execution', 'media']
const stable = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'])
const same = (a, b) => hash(a) === hash(b)
const need = (value, code) => requireState(value, 'TENANT_RETIREMENT_' + code)
const roleReads = { GetTemplateCommand: 'get-template', ListStackResourcesCommand: 'list-stack-resources',
  GetRoleCommand: 'get-role', GetRolePolicyCommand: 'get-role-policy', ListRolePoliciesCommand: 'list-role-policies',
  ListAttachedRolePoliciesCommand: 'list-attached-role-policies' }
const one = (rows, field, code) => {
  need(rows?.length === 1 && rows[0]?.[field], code)
  return rows[0]
}

const tagObject = rows => {
  need(Array.isArray(rows) && new Set(rows.map(row => row.Key)).size === rows.length, 'TAGS')
  return Object.fromEntries(rows.map(({ Key, Value }) => [Key, Value]))
}

function activeBinding(row, target, request) {
  const { environment, binding, workloadId } = row ?? {}
  const { scope, names, firstOpen, stackIds } = target
  need(row?.eligible === true && row.instanceId === request.instanceId && row.environmentId === request.environmentId &&
    row.source === 'payment_success' && (row.status === 'active' && !row.approval || row.status === 'suspended' && digest.test(row.approval)) &&
    binding?.version === 'techlong/ecs-first-open-resources/v3' && binding.databaseCredentialMode === 'process-lease/v1' &&
    digest.test(row.bindingSha256) && hash(binding) === row.bindingSha256 &&
    environment?.version === 'techlong/first-open-environment/v1' && hash(environment) === row.environmentBindingSha256 && environment.account === scope.account &&
    environment.region === scope.region && environment.environmentId === request.environmentId && environment.environmentKey === scope.environment &&
    environment.tenantStackPrefix === firstOpen.tenantStackPrefix && environment.cellKey === names.cellCluster &&
    environment.platformStackId === stackIds.platform && environment.cellStackId === stackIds.cell && environment.mediaBucket === names.mediaBucket &&
    environment.rds?.identifier === target.rds.identifier && environment.rds.host === request.host && environment.rds.resourceId === request.resourceId &&
    environment.tenantImage === row.image && environment.tenantImage === firstOpen.tenantImage &&
    environment.cloudFormationRoleArn === firstOpen.cloudFormationRoleArn &&
    binding.scope?.appInstanceId === row.instanceId && binding.scope.environmentId === row.environmentId &&
    // A v3 claim's workspace comes from its selection and resource fence. Older projections may also carry it here.
    (binding.scope.workspaceId === undefined || binding.scope.workspaceId === row.workspaceId) &&
    binding.scope.deploymentId === row.deploymentId &&
    binding.scope.artifactRef === row.image && binding.selection?.instanceId === row.instanceId &&
    binding.selection.workspaceId === row.workspaceId && typeof row.executionId === 'string' && /^exec_[a-f0-9]{32}$/.test(row.executionId), 'BINDING')

  const fence = binding.management?.fence
  const resource = fence?.resourceFence
  assertTenantResourceFence(resource)
  const { identity, generation, ownershipMarker } = resource
  const dbNames = sharedRdsTenantNames(identity.stableIdentityHash)
  need(fence.intent === 'provision' && fence.state === 'active' && fence.epoch === 1 && generation === 1 &&
    identity.environmentId === row.environmentId && identity.cellKey === names.cellCluster && identity.workspaceId === row.workspaceId &&
    identity.appInstanceId === row.instanceId && resource.ownerDeploymentId === row.deploymentId && fence.ownerDeploymentId === row.deploymentId &&
    fence.marker === `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` && digest.test(fence.operationHash) &&
    ownershipMarker === dbNames.ownershipMarker && identity.databaseName === dbNames.database && identity.roleName === dbNames.applicationRole, 'FENCE')

  const pin = binding.applicationSecret
  const secretName = deriveTenantRuntimeSecretName(resource)
  const arnBase = `arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:${secretName}-`
  const { target: db, stack } = binding.management
  const media = binding.inspector?.sampling?.persistence
  const prefix = sharedTenantObjectPrefix(row.instanceId)
  const workloadName = firstOpenTenantStackName(environment, row.instanceId)
  const executionName = firstOpenTenantExecutionStackName(environment, row.instanceId)
  const execution = binding.tenantExecution
  need(pin?.arn?.startsWith(arnBase) && /^[A-Za-z0-9]{6}$/.test(pin.arn.slice(arnBase.length)) &&
    /^[A-Za-z0-9-]{32,64}$/.test(pin.versionId) && digest.test(pin.managementTlsFingerprintSha256) &&
    db?.kind === 'rds' && db.host === request.host && db.dbInstanceIdentifier === target.rds.identifier && db.database === dbNames.database &&
    db.owner === dbNames.managementRole && oid.test(db.databaseOid) && db.ownershipMarker === ownershipMarker &&
    binding.inspector?.tenant?.username === dbNames.inspectorRole && binding.inspector.tenant.applicationRole === dbNames.applicationRole &&
    media?.bucket === names.mediaBucket && media.keyPrefix === prefix && /^arn:aws:iam::\d{12}:role\//.test(media.mediaAccess?.roleArn) &&
    roleId.test(media.mediaAccess.roleId) && digest.test(media.mediaAccess.policyDocumentSha256) && targetStackId(scope, workloadName, workloadId) &&
    digest.test(stack?.templateSha256) && targetStackId(scope, executionName, execution?.stackId) && roleId.test(execution.roleId) &&
    digest.test(execution.policyDocumentSha256) &&
    execution.applicationSecret?.arn === pin.arn && execution.applicationSecret.versionId === pin.versionId, 'RESOURCES')

  const exact = { ...request, workloadId, executionId: row.executionId, bindingSha256: row.bindingSha256, environmentBindingSha256: row.environmentBindingSha256,
    workspaceId: row.workspaceId, deploymentId: row.deploymentId }
  const namesByKind = { workload: workloadName, execution: executionName,
    media: firstOpenTenantMediaStackName(environment, row.instanceId) }
  const database = { name: dbNames.database, owner: dbNames.managementRole, oid: db.databaseOid,
    roles: [dbNames.applicationRole, dbNames.inspectorRole, dbNames.managementRole].sort(), ownershipMarker,
    stableIdentityHash: identity.stableIdentityHash, deploymentId: row.deploymentId, operationHash: fence.operationHash, marker: fence.marker }
  return { exact, namesByKind, database, execution, environment, fence, secret: { arn: pin.arn, versionId: pin.versionId, name: secretName, ownershipMarker },
    media: { bucket: names.mediaBucket, prefix, roleArn: media.mediaAccess.roleArn, roleId: media.mediaAccess.roleId,
      policyDocumentSha256: media.mediaAccess.policyDocumentSha256 },
    workloadTemplateSha256: stack.templateSha256, status: row.status, retirement: row.approval, completed: row.completed === true }
}

function verifyPgOwner(comment, target, name, kind) {
  let actual
  try { actual = JSON.parse(comment ?? 'null') } catch { throw new Error('TENANT_RETIREMENT_PG_OWNERSHIP') }
  const { lifecycleState, baselineDigest, migrationContract, ...details } = actual?.marker ?? {}
  const expected = { ownershipMarker: target.ownershipMarker, stableIdentityHash: target.stableIdentityHash, resourceGeneration: 1,
    ownerDeploymentId: target.deploymentId, externalOperationHash: target.operationHash, externalOperationMarker: target.marker, name }
  need(actual?.schemaVersion === 1 && actual.ownershipMarker === target.ownershipMarker && actual.kind === kind && same(details, expected) &&
    (lifecycleState === 'reserved' || kind === 'techlong_tenant_database' && lifecycleState === 'verified' && digest.test(baselineDigest) &&
      migrationContract === 'speedfeast-saas-control-v1'), 'PG_OWNERSHIP')
}

function projectPg(current, target, approved) {
  const { database, roles } = current
  need(Array.isArray(roles) && roles.length <= target.roles.length && new Set(roles.map(role => role.name)).size === roles.length, 'PG_SCOPE')
  const result = { database, roles: roles.map(({ name, oid: id, comment, clients, manageable }) => {
    need(manageable === true, 'DATABASE_ROLE_PERMISSION')
    need(target.roles.includes(name) && oid.test(id) && Number.isSafeInteger(clients) && clients >= 0, 'PG_ROLE')
    verifyPgOwner(comment, target, name, 'techlong_tenant_role')
    if (approved) need(approved.roles.some(role => role.name === name && role.oid === id), 'PG_ROLE_DRIFT')
    return { name, oid: id, clients }
  }) }
  if (database) {
    need(database.canSetOwner === true, 'OWNER_ROLE_PERMISSION')
    need(database.name === target.name && database.oid === target.oid &&
      result.roles.some(role => role.name === target.owner && role.oid === database.ownerOid) &&
      typeof database.open === 'boolean' && Number.isSafeInteger(database.clients) && database.clients >= 0 &&
      (!approved || approved.database?.oid === database.oid), 'PG_DATABASE')
    verifyPgOwner(database.comment, target, target.name, 'techlong_tenant_database')
    result.database = { oid: database.oid, open: database.open, clients: database.clients }
  }
  return result
}

function exactStackAbsence(error, id) {
  return error?.providerCode === 'ValidationError' && [`Stack with id ${id} does not exist`,
    `Stack with id ${id} does not exist.`].includes(error.providerDetail)
}

export async function readTenantStackExact(request, scope, name, id = name) {
  try {
    const response = await request('cloudformation', 'describe-stacks', { StackName: id })
    const row = one(response.Stacks, 'StackId', 'STACK_READBACK')
    need(!response.NextToken && row.StackName === name && targetStackId(scope, name, row.StackId) &&
      (id === name || id === row.StackId), 'STACK_SCOPE')
    return row.StackStatus === 'DELETE_COMPLETE' ? null : row
  } catch (error) {
    if (exactStackAbsence(error, id)) return null
    throw error
  }
}

function rolesAndStacks(request, target) {
  const cluster = `arn:aws:ecs:${target.scope.region}:${target.scope.account}:cluster/${target.names.cellCluster}`
  const accountRole = `arn:aws:iam::${target.scope.account}:role/`
  const getCfn = (name, id = name) => readTenantStackExact(request, target.scope, name, id)
  async function getRole(roleArn, expectedId) {
    need(roleArn?.startsWith(accountRole) && /^[A-Za-z0-9_+=,.@-]{1,64}$/.test(roleArn.slice(accountRole.length)), 'ROLE_SCOPE')
    try {
      const { Role } = await request('iam', 'get-role', { RoleName: roleArn.slice(accountRole.length) })
      need(Role?.Arn === roleArn && roleId.test(Role.RoleId) && (!expectedId || Role.RoleId === expectedId), 'ROLE_DRIFT')
      return Role.RoleId
    } catch (error) {
      if (['NoSuchEntity', 'NoSuchEntityException'].includes(error?.providerCode)) return null
      throw error
    }
  }

  async function rotatedVersion(template, binding, members, serviceArn) {
    const { keyEntries, readTemplateVersion, replaceTemplatePin } = await import('../platform-hosting-v1/tenant-management-tls-aws.ts')
    let current
    try {
      current = readTemplateVersion(template)
      need(current !== binding.secret.versionId && hash(replaceTemplatePin(template, current, binding.secret.versionId)) === binding.workloadTemplateSha256,
        'RELEASE_OR_TLS_ROTATION_UNCONFIRMED')
    } catch { throw new Error('TENANT_RETIREMENT_RELEASE_OR_TLS_ROTATION_UNCONFIRMED') }
    const task = one(members.filter(member => member.LogicalResourceId === 'TenantTaskDefinition' && member.ResourceType === 'AWS::ECS::TaskDefinition'),
      'PhysicalResourceId', 'ROTATED_TASK_DEFINITION')
    const taskDefinition = task.PhysicalResourceId
    need(taskDefinition.startsWith(`arn:aws:ecs:${target.scope.region}:${target.scope.account}:task-definition/`) &&
      /^[A-Za-z0-9_-]+:[1-9][0-9]*$/.test(taskDefinition.split('/').at(-1)), 'ROTATED_TASK_DEFINITION')
    const [services, taskResult] = await Promise.all([
      request('ecs', 'describe-services', { cluster, services: [serviceArn] }),
      request('ecs', 'describe-task-definition', { taskDefinition }),
    ])
    const service = one(services.services, 'serviceArn', 'ROTATED_SERVICE')
    const definition = taskResult.taskDefinition
    const container = definition?.containerDefinitions?.[0]
    need(!services.failures?.length && service.serviceArn === serviceArn && service.clusterArn === cluster &&
      service.status === 'ACTIVE' && service.taskDefinition === taskDefinition && service.deployments?.length === 1 &&
      service.deployments[0].status === 'PRIMARY' && service.deployments[0].taskDefinition === taskDefinition &&
      service.deployments[0].rolloutState === 'COMPLETED' && service.runningCount > 0 && service.runningCount === service.desiredCount &&
      service.pendingCount === 0 &&
      definition?.taskDefinitionArn === taskDefinition && definition.status === 'ACTIVE' && definition.executionRoleArn === binding.execution.roleArn &&
      definition.containerDefinitions?.length === 1 && container?.name === 'speedfeast-backend' && container.image === binding.environment.tenantImage &&
      container.secrets?.length === keyEntries.length + 1 && keyEntries.every(([name, field]) =>
        same(container.secrets.filter(item => item.name === name), [{ name, valueFrom: `${binding.secret.arn}:${field}::${current}` }])),
    'RELEASE_OR_TLS_ROTATION_UNCONFIRMED')
    await checkServiceTasks(serviceArn, taskDefinition, service.runningCount)
    return current
  }

  async function checkServiceTasks(serviceArn, taskDefinition, runningCount = 0) {
    const serviceName = serviceArn.split('/').at(-1)
    for (const desiredStatus of ['RUNNING', 'STOPPED']) {
      const { taskArns, nextToken } = await request('ecs', 'list-tasks', { cluster, serviceName, desiredStatus })
      need(Array.isArray(taskArns) && !nextToken && new Set(taskArns).size === taskArns.length &&
        (desiredStatus !== 'RUNNING' || taskArns.length === runningCount), 'ECS_DRAIN')
      if (!taskArns.length) continue
      const prefix = cluster.replace(':cluster/', ':task/') + '/'
      need(taskArns.every(arn => arn.startsWith(prefix) && /^[a-f0-9]{32}$/.test(arn.slice(prefix.length))), 'ECS_DRAIN')
      const { tasks, failures } = await request('ecs', 'describe-tasks', { cluster, tasks: taskArns })
      need(!failures?.length && tasks?.length === taskArns.length && new Set(tasks.map(row => row.taskArn)).size === taskArns.length && tasks.every(row =>
        taskArns.includes(row.taskArn) && row.clusterArn === cluster && row.group === `service:${serviceName}` &&
        row.desiredStatus === desiredStatus && row.lastStatus === desiredStatus &&
        (desiredStatus === 'STOPPED' || row.taskDefinitionArn === taskDefinition)), 'ECS_DRAIN')
    }
  }

  async function readStack(binding, kind, expected, runtimeVersion = binding.secret.versionId) {
    const { exact } = binding
    const name = binding.namesByKind[kind]
    const id = expected?.id ?? ({ workload: exact.workloadId, execution: binding.execution.stackId, media: name })[kind]
    const row = await getCfn(name, id)
    if (!row) {
      if (expected) {
        if (kind === 'workload') {
          const response = await request('ecs', 'describe-services', { cluster, services: [expected.serviceArn] })
          const service = response.services?.[0]
          need(service ? response.services.length === 1 && !response.failures?.length && service.serviceArn === expected.serviceArn &&
            service.clusterArn === cluster && service.status === 'INACTIVE' && service.runningCount === 0 && service.pendingCount === 0 :
            response.services?.length === 0 && response.failures?.length === 1 && response.failures[0].arn === expected.serviceArn &&
            response.failures[0].reason === 'MISSING', 'ECS_DRAIN')
          await checkServiceTasks(expected.serviceArn)
        } else {
          need(!await getRole(expected.roleArn, expected.roleId), 'ROLE_REMAINS')
        }
      }
      return null
    }
    const tags = tagObject(row.Tags)
    need(row.RoleARN === target.firstOpen.cloudFormationRoleArn && !row.RootId && !row.ParentId && row.EnableTerminationProtection === false &&
      tags.Environment === target.scope.environment && tags.EnvironmentKey === target.scope.environment && tags.CellId === target.names.cellCluster &&
      tags.AppInstanceId === exact.instanceId && tags.WorkspaceId === exact.workspaceId && tags.DeploymentId === exact.deploymentId &&
      tags.ResourceGeneration === '1' && tags.ExternalOperationMarker === binding.database.marker &&
      tags.ExternalOperationHash === binding.database.operationHash &&
      tags.ManagedBy === ({ workload: 'techlong-provisioner', execution: 'techlong-first-open-injection', media: 'techlong-first-open-media' })[kind],
    'STACK_OWNER')
    if (expected && row.StackStatus === 'DELETE_IN_PROGRESS') return { ...expected, state: 'pending' }
    need(stable.has(row.StackStatus), 'STACK_STATUS')
    const [templateResult, resources] = await Promise.all([
      request('cloudformation', 'get-template', { StackName: row.StackId, TemplateStage: 'Original' }),
      request('cloudformation', 'list-stack-resources', { StackName: row.StackId }),
    ])
    const template = typeof templateResult.TemplateBody === 'string' ? JSON.parse(templateResult.TemplateBody) : templateResult.TemplateBody
    need(template?.Resources && !resources.NextToken && Array.isArray(resources.StackResourceSummaries), 'STACK_CONTENTS')
    const members = resources.StackResourceSummaries
    const contents = { id: row.StackId, templateSha256: hash(template), tagsSha256: hash(tags) }
    if (kind === 'workload') {
      const service = one(members.filter(member => member.LogicalResourceId === 'TenantService' && member.ResourceType === 'AWS::ECS::Service'),
        'PhysicalResourceId', 'ECS_SCOPE')
      const servicePrefix = cluster.replace(':cluster/', ':service/') + '/'
      need(service.PhysicalResourceId.startsWith(servicePrefix) && /^[A-Za-z0-9_-]{1,255}$/.test(service.PhysicalResourceId.slice(servicePrefix.length)),
        'WORKLOAD_CONTENTS')
      contents.serviceArn = service.PhysicalResourceId
      contents.runtimeVersion = contents.templateSha256 === binding.workloadTemplateSha256 ? binding.secret.versionId :
        await rotatedVersion(template, binding, members, contents.serviceArn)
    } else {
      const outputs = one(row.Outputs?.filter(output => output.OutputKey === 'RoleArn'), 'OutputValue', 'ROLE_OUTPUT')
      const roleArn = outputs.OutputValue
      const roleName = roleArn.split('/').at(-1)
      const expectedRole = kind === 'media' ? binding.media.roleArn : `${accountRole}${target.firstOpen.tenantMediaRolePrefix}exec-${exact.instanceId.slice(4)}`
      const role = one(members, 'PhysicalResourceId', 'ROLE_MEMBER')
      need(Object.keys(template.Resources).length === 1 && template.Resources[role.LogicalResourceId]?.Type === 'AWS::IAM::Role' &&
        role.ResourceType === 'AWS::IAM::Role' && role.PhysicalResourceId === roleName && roleArn === expectedRole &&
        tags.FirstOpenEnvironmentId === exact.environmentId, 'ROLE_MEMBER')
      const proof = kind === 'media' ? binding.media : binding.execution
      need(roleArn === proof.roleArn, 'ROLE_SCOPE')
      const policies = template.Resources[role.LogicalResourceId].Properties?.Policies
      let expectedPolicy = proof.policyDocumentSha256
      if (kind === 'execution' && runtimeVersion !== binding.secret.versionId) {
        const boundaryArn = binding.execution.boundaryProof?.arn
        try {
          const boundary = await verifyFirstOpenTenantExecutionBoundary(request, binding.environment, boundaryArn)
          const rendered = renderFirstOpenTenantExecutionStack({ environment: binding.environment, fence: binding.fence, boundaryArn,
            applicationSecret: { arn: binding.secret.arn, versionId: runtimeVersion } })
          need(same(boundary, binding.execution.boundaryProof) && rendered.roleArn === roleArn && same(template, rendered.template),
            'RELEASE_OR_TLS_ROTATION_UNCONFIRMED')
          const ports = Object.fromEntries(Object.entries({ cfn: 'cloudformation', iam: 'iam' }).map(([port, provider]) => [port, {
            send(command) {
              const action = roleReads[command.constructor.name]
              need(action, 'ROLE_READ_ACTION')
              return request(provider, action, command.input)
            },
          }]))
          const observed = await readExactFirstOpenRole({ environment: binding.environment, observed: row, plan: rendered,
            boundaryArn, ports, abortSignal: AbortSignal.timeout(30_000) })
          need(observed.roleId === proof.roleId && observed.stackId === proof.stackId, 'ROLE_DRIFT')
          expectedPolicy = observed.policyDocumentSha256
        } catch { throw new Error('TENANT_RETIREMENT_RELEASE_OR_TLS_ROTATION_UNCONFIRMED') }
      }
      need(policies?.length === 1 && hash(policies[0].PolicyDocument) === expectedPolicy,
        'RELEASE_OR_TLS_ROTATION_UNCONFIRMED')
      const id = await getRole(roleArn, proof.roleId)
      need(id && row.Outputs.some(output => output.OutputKey === 'RoleId' && output.OutputValue === id), 'ROLE_ID')
      Object.assign(contents, { roleArn, roleId: id })
    }
    need(!expected || same(contents, expected), 'STACK_DRIFT')
    return contents
  }

  return { getCfn, readStack }
}

async function readTenantSecret(request, pin, activeVersion = pin.versionId) {
  try {
    const secret = await request('secretsmanager', 'describe-secret', { SecretId: pin.arn })
    const tags = tagObject(secret.Tags)
    need(secret.ARN === pin.arn && secret.Name === pin.name && tags.OwnershipMarker === pin.ownershipMarker &&
      tags.ManagedBy === 'techlong-deployment-worker' && tags.SecretSchema === 'techlong-runtime-management-tls-v1' &&
      tags.ResourceGeneration === '1' && secret.VersionIdsToStages?.[pin.versionId]?.includes('AWSCURRENT') &&
      (activeVersion === pin.versionId || secret.VersionIdsToStages?.[activeVersion]?.includes(`techlong-tls-${activeVersion}`)), 'SECRET_OWNER')
    return secret.DeletedDate ? 'scheduled' : 'present'
  } catch (error) {
    if (['ResourceNotFoundException', 'ResourceNotFound'].includes(error?.providerCode)) return 'absent'
    throw error
  }
}

export async function readTenantMedia(request, { bucket, prefix }, account) {
  const base = { Bucket: bucket, ExpectedBucketOwner: account }
  await request('s3api', 'head-bucket', base)
  const [uploads, versions, current] = await Promise.all(['list-multipart-uploads', 'list-object-versions', 'list-objects-v2']
    .map(action => readS3Pages(request, action, { ...base, Prefix: prefix })))
  const objects = [...uploads.flatMap(row => (row.Uploads ?? []).map(({ Key, UploadId }) => ({ Key, UploadId }))),
    ...versions.flatMap(row => (row.Versions ?? []).map(({ Key, VersionId, ETag }) =>
      ({ Key, VersionId, ...(VersionId === 'null' && { IfMatch: ETag }) }))),
    ...versions.flatMap(row => (row.DeleteMarkers ?? []).map(({ Key, VersionId }) => ({ Key, VersionId, marker: true }))) ]
  for (const { Key, ETag } of current.flatMap(row => row.Contents ?? [])) {
    if (!objects.some(object => object.Key === Key && object.VersionId)) objects.push({ Key, IfMatch: ETag })
  }
  need(objects.every(item => item.Key.startsWith(prefix) && Buffer.byteLength(item.Key) <= 1024 &&
    (item.UploadId || item.VersionId && item.VersionId !== 'null' || /^"[\x21\x23-\x7e]{1,128}"$/.test(item.IfMatch ?? ''))) &&
    new Set(objects.map(hash)).size === objects.length, 'S3_PREFIX')
  return objects.sort((a, b) => Number(Boolean(a.marker)) - Number(Boolean(b.marker)) || hash(a).localeCompare(hash(b)))
}

export function tenantRetirementEnvironmentId(target) {
  return target.scope.environment === 'aws-sandbox-ca-central-1' ? 'env_aws_sandbox_ca_central_1' : `env_${target.owner.slice(0, 24)}`
}

export async function verifyTenantRetirementParents(request, target, { instanceId, environmentId }) {
  const { scope } = target
  const [platform, cell, instances] = await Promise.all([
    readTenantStackExact(request, scope, target.names.platform, target.stackIds.platform),
    readTenantStackExact(request, scope, target.names.cell, target.stackIds.cell),
    request('rds', 'describe-db-instances', { DBInstanceIdentifier: target.rds.identifier }),
  ])
  const rds = one(instances.DBInstances, 'DbiResourceId', 'RDS')
  const databasePin = stack => stack?.Outputs?.filter(({ OutputKey }) => OutputKey === 'FirstOpenPostgresResourceId')
  const platformDatabase = databasePin(platform)
  const cellDatabase = databasePin(cell)
  need(targetOwnsStack(target, 'platform', platform, { requireTag: true }) && stable.has(platform.StackStatus) &&
    targetOwnsStack(target, 'cell', cell, { requireTag: true }) && stable.has(cell.StackStatus) && !instances.Marker &&
    rds.DBInstanceArn === `arn:aws:rds:${scope.region}:${scope.account}:db:${target.rds.identifier}` &&
    rds.DBInstanceIdentifier === target.rds.identifier && rds.DBInstanceStatus === 'available' && rds.DBName === 'techlong_control' &&
    rds.Engine === 'postgres' && rds.EngineVersion === '16.14' && rds.PubliclyAccessible === false &&
    rds.DBSubnetGroup?.VpcId === target.network.vpcId && rds.Endpoint?.Port === 5432 &&
    platformDatabase?.length === 1 && platformDatabase[0].OutputValue === rds.DbiResourceId &&
    cellDatabase?.length === 1 && cellDatabase[0].OutputValue === rds.DbiResourceId, 'RDS')
  return { instanceId, environmentId, host: rds.Endpoint.Address, resourceId: rds.DbiResourceId }
}

async function createTenantRetirementAdapter({ config, scope, request, transport }, instanceId) {
  const target = readPermanentTarget(config.target)
  need(!transport || ['control', 'catalog', 'fence', 'removeDatabase', 'finish']
    .every(method => typeof transport.tenantRetirementDatabase?.[method] === 'function'), 'OFFLINE_DB_ADAPTER')
  need(target.firstOpen && target.stackIds && target.scope.principalArn !== scope.principalArn &&
    target.firstOpen.cleanupCallerArn === scope.principalArn && !Object.values(target.roles).includes(scope.principalArn) &&
    ![target.firstOpen.cloudFormationRoleArn, target.firstOpen.webRoleArn, target.firstOpen.tenantExecutionRoleArn,
      target.firstOpen.provisionerRoleArn].includes(scope.principalArn), 'OPERATOR')
  const stacks = rolesAndStacks(request, target)
  const environmentId = tenantRetirementEnvironmentId(target)

  async function read(approved) {
    const identity = await verifyTenantRetirementParents(request, target, { instanceId, environmentId })
    const db = transport?.tenantRetirementDatabase ?? nativeTenantRetirementDatabase(target, identity.host)
    const binding = activeBinding(await db.control(identity), target, identity)
    need(!approved || same(binding.exact, approved.exact) && same(binding.database, approved.database) &&
      same(binding.secret, approved.secret) && same(binding.media, approved.media), 'APPROVAL_SCOPE')
    const workload = await stacks.readStack(binding, 'workload', approved?.stacks.workload)
    const runtimeVersion = workload?.runtimeVersion ?? approved?.stacks.workload.runtimeVersion ?? binding.secret.versionId
    const resources = { workload, ...Object.fromEntries(await Promise.all(kinds.slice(1).map(async kind =>
      [kind, await stacks.readStack(binding, kind, approved?.stacks[kind], runtimeVersion)]))) }
    const [secret, catalog, media] = await Promise.all([readTenantSecret(request, binding.secret, runtimeVersion), db.catalog(binding.database),
      readTenantMedia(request, binding.media, scope.account)])
    const pg = projectPg(catalog, binding.database, approved?.pg)
    if (approved) need(media.every(item => approved.objects.some(entry => same(entry, item))), 'S3_NEW_WRITE')
    return { binding, db, resources, secret, pg, media }
  }

  return {
    identity: () => readAwsIdentity(request),
    async plan() {
      const { binding, resources, secret, pg, media } = await read()
      const blocked = binding.status !== 'active' || Object.values(resources).some(row => !row) || secret !== 'present' ||
        !pg.database?.open || pg.roles.length !== binding.database.roles.length || pg.roles.some(role => !oid.test(role.oid))
      const { exact, database, secret: pin, media: area } = binding
      return { blocked, policy: 'retire-one-tenant/v1', exact, database, secret: pin, media: area,
        stacks: resources, pg, objects: media, secretRecoveryWindowDays: 7 }
    },
    preflight: read,
    async apply(approved, { approval, writeOnce, resuming }) {
      const writes = []
      let phase = 'CONTROL_FENCE'
      const stop = (code, hold) => ({ ok: false, status: 'INCOMPLETE', phase, code, writes, ...(hold !== undefined && { hold }) })
      const attempt = async (id, input, effect, confirm, code) => {
        let submitted = false
        try {
          await writeOnce(`tenant/${instanceId}/${id}`, input, async () => {
            submitted = true
            writes.push(id)
            return effect()
          })
        } catch (error) {
          if (!submitted && errorCode(error) !== 'WRITE_ALREADY_ATTEMPTED_INSPECT') throw error
        }
        need(await confirm(), code)
      }

      const exact = approved.exact
      let last
      try {
        last = await read(approved)
        const { db, binding } = last
        need(!binding.retirement || binding.retirement === approval, 'ALREADY_APPROVED')
        if (!binding.retirement) {
          need(!resuming, 'FENCE_RESULT_UNCONFIRMED')
          await attempt('fence', exact, () => db.fence(exact, approval), async () => {
            const row = await db.control(exact)
            return row.status === 'suspended' && row.approval === approval && row.bindingSha256 === exact.bindingSha256
          }, 'FENCE_RESULT_UNCONFIRMED')
        }
        for (const kind of kinds) {
          phase = `${kind.toUpperCase()}_DELETE`
          const expected = approved.stacks[kind]
          const observed = await stacks.readStack(binding, kind, expected, approved.stacks.workload.runtimeVersion)
          if (!observed) continue
          if (observed.state === 'pending') return stop('TENANT_RETIREMENT_STACK_DELETE_PENDING')
          const input = { StackName: expected.id, ClientRequestToken: `tenant-retire-${approval.slice(0, 40)}-${kind}` }
          await attempt(kind, input, () => request('cloudformation', 'delete-stack', input), async () =>
            !await stacks.readStack(binding, kind, expected, approved.stacks.workload.runtimeVersion), 'STACK_DELETE_UNCONFIRMED')
        }

        phase = 'LOGICAL_DATABASE'
        const currentPg = async () => projectPg(await db.catalog(approved.database), approved.database, approved.pg)
        const removeDb = async (action, confirm) => attempt(`pg-${action}`, { database: approved.database, action }, () =>
          db.removeDatabase(approved.database, approved.pg, (view, snapshot) => {
            const durable = projectPg(view, approved.database, snapshot)
            if (action === 'drop') need(durable.database && !durable.database.open && durable.database.clients === 0 &&
              durable.roles.every(role => role.clients === 0), 'PG_IN_USE')
            if (approved.database.roles.includes(action)) need(!durable.database && durable.roles.some(role => role.name === action && role.clients === 0), 'PG_IN_USE')
          }, action), confirm, 'PG_RESULT_UNCONFIRMED')
        if ((await currentPg()).database?.open) await removeDb('close', async () => (await currentPg()).database?.open === false)
        const drained = await currentPg()
        need((drained.database?.clients ?? 0) === 0 && drained.roles.every(role => role.clients === 0), 'PG_IN_USE')
        if (drained.database) await removeDb('drop', async () => !(await currentPg()).database)
        for (const { name } of drained.roles) {
          if ((await currentPg()).roles.some(role => role.name === name)) {
            await removeDb(name, async () => !(await currentPg()).roles.some(role => role.name === name))
          }
        }

        phase = 'S3_PREFIX'
        const readObjects = () => readTenantMedia(request, approved.media, scope.account)
        for (const item of await readObjects()) {
          need(approved.objects.some(row => same(row, item)), 'S3_NEW_WRITE')
          const input = { Key: item.Key, Bucket: approved.media.bucket, ExpectedBucketOwner: scope.account,
            ...(item.VersionId && { VersionId: item.VersionId }), ...(item.UploadId && { UploadId: item.UploadId }),
            ...(item.IfMatch && { IfMatch: item.IfMatch }) }
          await attempt(`s3-${hash(item)}`, input, () => request('s3api', item.UploadId ? 'abort-multipart-upload' : 'delete-object', input),
            async () => !(await readObjects()).some(row => same(row, item)), 'S3_RESULT_UNCONFIRMED')
        }

        phase = 'SECRET_RECOVERY_WINDOW'
        const readSecret = () => readTenantSecret(request, approved.secret, approved.stacks.workload.runtimeVersion)
        if (await readSecret() === 'present') {
          const input = { SecretId: approved.secret.arn, RecoveryWindowInDays: approved.secretRecoveryWindowDays }
          await attempt('secret', input, () => request('secretsmanager', 'delete-secret', input), async () =>
            (await readSecret()) !== 'present', 'SECRET_RESULT_UNCONFIRMED')
        }
        if (await readSecret() !== 'absent') return stop('TENANT_RETIREMENT_SECRET_RECOVERY_PENDING', false)

        phase = 'INDEPENDENT_RECONCILIATION'
        last = await read(approved)
        need(last.binding.retirement === approval && kinds.every(kind => !last.resources[kind]) && last.secret === 'absent' &&
          !last.pg.database && last.pg.roles.length === 0 && last.media.length === 0, 'RESOURCES_REMAIN')
        if (!last.binding.completed) await attempt('finish', exact, () => db.finish(exact, approval), async () => {
          const row = await db.control(exact)
          return row.completed === true && row.approval === approval && row.bindingSha256 === exact.bindingSha256
        }, 'FINAL_RESULT_UNCONFIRMED')
        return { ok: true, status: 'TENANT_RETIRED', instanceId, writes, retained: ['platform', 'cell', 'rds-instance', 'media-bucket'] }
      } catch (error) {
        return stop(errorCode(error))
      }
    },
  }
}

export function tenantRetirementMain([instanceId, ...argv]) {
  requireState(instancePattern.test(instanceId ?? ''), 'TENANT_RETIREMENT_INSTANCE_REQUIRED')
  return runPlatformCli({
    tenantCleanup: true,
    operation: 'delete', argv, createAdapter: options => createTenantRetirementAdapter(options, instanceId),
    plan: ({ adapter }) => adapter.plan(), apply: ({ adapter }, approved, effects) => adapter.apply(approved, effects),
    validateApproved(approved) {
      need(approved.policy === 'retire-one-tenant/v1' && approved.exact?.instanceId === instanceId && approved.secretRecoveryWindowDays === 7,
        'APPROVAL_SCOPE')
    },
    async preflightApproved({ adapter, approval }, approved) {
      const current = await adapter.preflight(approved)
      need(!current.binding.retirement ? kinds.every(kind => current.resources[kind]?.id === approved.stacks[kind]?.id) &&
        current.secret === 'present' && current.pg.database?.open && current.pg.roles.length === approved.pg.roles.length :
        current.binding.retirement === approval, 'APPROVAL_RESOURCE_DRIFT')
    },
  })
}
