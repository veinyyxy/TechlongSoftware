import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { canonical, hash } from '../ops/temporary-idle/environment-cfn.mjs'
import { OWNER_TAG, readPermanentTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { sharedRdsTenantNames } from '../lib/deployments/execution/first-open-shared-rds.mjs'
import { deriveTenantResourceIdentityFromPlan } from '../lib/deployments/execution/tenant-database.ts'
import { firstOpenTenantExecutionBoundaryPolicy, renderFirstOpenTenantExecutionStack } from '../ops/platform-hosting-v1/first-open-tenant-media.ts'
import { keyEntries, replaceTemplatePin } from '../ops/platform-hosting-v1/tenant-management-tls-aws.ts'
import { sha256Hex } from '../lib/deployments/execution/hash.ts'
import { tenantExternalOperationHash } from '../lib/deployments/execution/external-ownership-coordinator.ts'
import { firstOpenTestEnvironment } from './fixtures/first-open-environment.mjs'

const adapter = fileURLToPath(new URL('./fixtures/tenant-retirement-aws.mjs', import.meta.url))
const cli = fileURLToPath(new URL('../ops/platform-hosting-deploy-v1/delete-platform.mjs', import.meta.url))
const instanceId = 'app_' + 'a'.repeat(24)
const neighborId = 'app_' + 'b'.repeat(24)
const workspaceId = 'wsp_' + 'c'.repeat(24)
const deploymentId = 'dep_' + 'd'.repeat(24)
const executionId = 'exec_' + 'e'.repeat(32)
const uuid = id => '00000000-0000-4000-8000-' + String(id).padStart(12, '0')
const exec = promisify(execFile)

async function scenario(t, region = 'eu-west-1', failed = false) {
  const dir = await mkdtemp(join(tmpdir(), 'tenant-retirement-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const raw = JSON.parse(await readFile(new URL('../ops/platform-hosting-deploy-v1/target.example.json', import.meta.url), 'utf8'))
  const { account, prefix } = raw
  const role = name => `arn:aws:iam::${account}:role/${name}`
  if (region !== raw.region) {
    Object.assign(raw, JSON.parse(JSON.stringify(raw).replaceAll(raw.region, region)))
  }
  const cfn = (name, id) => `arn:aws:cloudformation:${region}:${account}:stack/${name}/${uuid(id)}`
  const image = `${account}.dkr.ecr.${region}.amazonaws.com/staging/tenant@sha256:${'a'.repeat(64)}`
  const pin = (name, id) => ({ arn: `arn:aws:secretsmanager:${region}:${account}:secret:staging/${name}-abc123`, versionId: uuid(id) })
  raw.firstOpen = { enabled: false, webRoleArn: role('ExampleWeb'), provisionerRoleArn: role('ExampleProvisioner'),
    cloudFormationRoleArn: role('ExampleTenantCfn'), tenantExecutionRoleArn: role('ExampleTenantTasks'),
    cleanupCallerArn: role('ExampleCleanup'), tenantImage: image,
    ownershipTableArn: `arn:aws:dynamodb:${region}:${account}:table/example-ownership`, baselineBucket: 'example-baselines',
    controlPublicKey: { ...pin('public-key', 7), jsonKey: 'pem' }, stripePublishableKey: 'pk_test_synthetic' }
  raw.stackIds = { platform: cfn(`${prefix}-platform`, 1), cell: cfn(`${prefix}-cell`, 1) }
  raw.mode = 'update'
  raw.deletion = { principalArn: raw.firstOpen.cleanupCallerArn }
  const target = readPermanentTarget(JSON.parse(JSON.stringify(raw)))
  const environmentId = 'env_' + target.owner.slice(0, 24)
  const cellKey = target.names.cellCluster
  const ownership = { appInstanceId: instanceId, workspaceId, productId: 'approved-product', environmentId, cellKey }
  const dbNames = sharedRdsTenantNames(hash(ownership))
  const identity = await deriveTenantResourceIdentityFromPlan(ownership, { databaseName: dbNames.database, roleName: dbNames.applicationRole }, raw.environment)
  const externalOperationMarker = `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1`
  const externalOperationHash = 'b'.repeat(64)
  const fence = { schemaVersion: 1, epoch: 1, intent: 'provision', state: 'active', ownerDeploymentId: deploymentId,
    operationHash: externalOperationHash, marker: externalOperationMarker, resourceFence: { schemaVersion: 1, generation: 1,
      ownerDeploymentId: deploymentId, ownershipMarker: dbNames.ownershipMarker, identity } }
  const endpoint = `${target.rds.identifier}.abc123.${region}.rds.amazonaws.com`
  const environment = { version: 'techlong/first-open-environment/v1', environmentId, environmentKey: raw.environment,
    account, region, cellKey, platformStackId: raw.stackIds.platform, cellStackId: raw.stackIds.cell,
    mediaBucket: target.names.mediaBucket, tenantStackPrefix: target.firstOpen.tenantStackPrefix,
    tenantMediaRolePrefix: target.firstOpen.tenantMediaRolePrefix, tenantRepository: image.split('@')[0], controlPublicKey: raw.firstOpen.controlPublicKey,
    rds: { identifier: target.rds.identifier, host: endpoint, resourceId: 'db-' + 'R'.repeat(20) },
    cloudFormationRoleArn: raw.firstOpen.cloudFormationRoleArn, tenantImage: image }
  const bucketPrefix = `tenants/${instanceId}/`
  const fingerprint = 'c'.repeat(64)
  const applicationSecret = { arn: `arn:aws:secretsmanager:${region}:${account}:secret:${identity.secretName}/g1-abc123`,
    versionId: uuid(9), managementTlsFingerprintSha256: fingerprint }
  const name = kind => `${target.firstOpen.tenantStackPrefix}${kind}-${instanceId.slice(-16)}`
  const workloadId = cfn(name('tenant'), 2)
  const roleNames = { media: `${prefix}-TenantMedia`, exec: `${target.firstOpen.tenantMediaRolePrefix}exec-${instanceId.slice(4)}` }
  const roleIds = { media: 'AROA' + '1'.repeat(17), exec: 'AROA' + '2'.repeat(17) }
  const rolePolicies = { media: { Statement: [{ Sid: 'ScopedMedia' }] }, exec: { Statement: [{ Sid: 'ScopedSecret' }] } }
  const workloadTemplate = { Resources: { TenantService: { Type: 'AWS::ECS::Service' } } }
  const binding = { version: 'techlong/ecs-first-open-resources/v3', databaseCredentialMode: 'process-lease/v1', applicationSecret,
    selection: { instanceId, workspaceId }, scope: { appInstanceId: instanceId, environmentId, artifactRef: image, deploymentId,
      planHash: '9'.repeat(64), configurationHash: '8'.repeat(64) },
    management: { fence, target: { kind: 'rds', host: endpoint, dbInstanceIdentifier: target.rds.identifier, database: dbNames.database,
      owner: dbNames.managementRole, databaseOid: '76541', ownershipMarker: dbNames.ownershipMarker }, stack: { templateSha256: hash(workloadTemplate) } },
    tenantExecution: { stackId: cfn(name('exec'), 4), roleArn: role(roleNames.exec), roleId: roleIds.exec,
      policyDocumentSha256: hash(rolePolicies.exec),
      applicationSecret: { arn: applicationSecret.arn, versionId: applicationSecret.versionId } },
    inspector: { tenant: { username: dbNames.inspectorRole, applicationRole: dbNames.applicationRole }, sampling: { persistence: {
      bucket: target.names.mediaBucket, keyPrefix: bucketPrefix, mediaAccess: { roleArn: role(roleNames.media), roleId: roleIds.media,
        policyDocumentSha256: hash(rolePolicies.media) },
    } } } }

  const tagRows = tags => Object.entries(tags).map(([Key, Value]) => ({ Key, Value }))
  const stacks = Object.fromEntries(Object.entries(raw.stackIds).map(([side, StackId]) => [StackId, { stack: {
    StackName: target.names[side], StackId, RoleARN: raw.roles[side], StackStatus: 'CREATE_COMPLETE', Tags: tagRows({ [OWNER_TAG]: target.owner }),
    Outputs: [{ OutputKey: 'FirstOpenPostgresResourceId', OutputValue: environment.rds.resourceId }],
  } }]))
  for (const [index, kind] of ['tenant', 'media', 'exec'].entries()) {
    const StackName = name(kind)
    const StackId = cfn(StackName, index + 2)
    const roleName = roleNames[kind]
    const resource = roleName ? { LogicalResourceId: 'TenantRole', ResourceType: 'AWS::IAM::Role', PhysicalResourceId: roleName } :
      { LogicalResourceId: 'TenantService', ResourceType: 'AWS::ECS::Service', PhysicalResourceId: `arn:aws:ecs:${region}:${account}:service/${cellKey}/${name('tenant')}` }
    stacks[StackId] = { tenant: instanceId, roleName, resources: [resource], template: roleName ?
      { Resources: { TenantRole: { Type: 'AWS::IAM::Role', Properties: { Policies: [{ PolicyDocument: rolePolicies[kind] }] } } } } : workloadTemplate,
    stack: { StackName, StackId,
      RoleARN: raw.firstOpen.cloudFormationRoleArn, EnableTerminationProtection: false, StackStatus: 'CREATE_COMPLETE', Tags: tagRows({
        Environment: raw.environment, EnvironmentKey: raw.environment, CellId: cellKey, AppInstanceId: instanceId, WorkspaceId: workspaceId,
        DeploymentId: deploymentId, ResourceGeneration: '1', FirstOpenEnvironmentId: environmentId,
        ExternalOperationMarker: externalOperationMarker, ExternalOperationHash: externalOperationHash,
        ManagedBy: ({ tenant: 'techlong-provisioner', media: 'techlong-first-open-media', exec: 'techlong-first-open-injection' })[kind],
      }), Outputs: roleName ? [{ OutputKey: 'RoleArn', OutputValue: role(roleName) }, { OutputKey: 'RoleId', OutputValue: roleIds[kind] }] : [] } }
  }
  const neighborName = `${target.firstOpen.tenantStackPrefix}tenant-${neighborId.slice(-16)}`
  const neighborStackId = cfn(neighborName, 5)
  stacks[neighborStackId] = { ...structuredClone(stacks[workloadId]), tenant: neighborId }
  Object.assign(stacks[neighborStackId].stack, { StackId: neighborStackId, StackName: neighborName })
  stacks[neighborStackId].stack.Tags.find(tag => tag.Key === 'AppInstanceId').Value = neighborId
  const comment = (name, type) => JSON.stringify({ schemaVersion: 1, kind: `techlong_tenant_${type}`, ownershipMarker: dbNames.ownershipMarker,
    marker: { ownershipMarker: dbNames.ownershipMarker, stableIdentityHash: identity.stableIdentityHash, resourceGeneration: 1,
      ownerDeploymentId: deploymentId, externalOperationHash, externalOperationMarker, name, lifecycleState: 'reserved' } })
  const pg = { database: { name: dbNames.database, oid: '76541', ownerOid: '76542', open: true, clients: 0, canSetOwner: true,
    comment: comment(dbNames.database, 'database') }, roles: [dbNames.managementRole, dbNames.applicationRole, dbNames.inspectorRole]
    .map((name, i) => ({ name, oid: String(76542 + i), clients: 0, manageable: true, comment: comment(name, 'role') })) }
  const state = { stacks, retiringDatabase: dbNames.database, pg, bucket: target.names.mediaBucket, prefix: bucketPrefix,
    rds: { DBInstanceIdentifier: target.rds.identifier, DBInstanceArn: `arn:aws:rds:${region}:${account}:db:${target.rds.identifier}`,
      DbiResourceId: environment.rds.resourceId, DBInstanceStatus: 'available', DBName: 'techlong_control', Engine: 'postgres',
      EngineVersion: '16.14', PubliclyAccessible: false, DBSubnetGroup: { VpcId: raw.network.vpcId }, Endpoint: { Address: endpoint, Port: 5432 } },
    coordinationTableId: raw.coordinationTableId, locks: {}, writes: [],
    objects: [{ Key: bucketPrefix + 'current.png', VersionId: 'offline-version' }, { Key: bucketPrefix + 'upload.png', UploadId: 'offline-upload' },
      { Key: bucketPrefix + 'current.png', VersionId: 'offline-marker', marker: true }, { Key: bucketPrefix + 'current2.png', ETag: '"exact-etag"' },
      { Key: `tenants/${neighborId}/same-bucket.png`, VersionId: 'neighbor-version' }],
    neighbor: { environment: 'neighbor', database: 'neighbor-db', stackId: neighborStackId, retained: true },
    row: { instanceId, status: 'active', source: 'payment_success', environment, environmentId, workspaceId, deploymentId, executionId, workloadId,
      binding, bindingSha256: hash(binding), environmentBindingSha256: hash(environment), eligible: true, image },
    roles: Object.fromEntries(Object.entries(roleNames).map(([key, value]) => [value, { Arn: role(value), RoleId: roleIds[key] }])),
    secrets: { [applicationSecret.arn]: { ARN: applicationSecret.arn, Name: `${identity.secretName}/g1`, Tags: tagRows({
      ManagedBy: 'techlong-deployment-worker', SecretSchema: 'techlong-runtime-management-tls-v1', ResourceGeneration: '1',
      OwnershipMarker: dbNames.ownershipMarker,
    }), VersionIdsToStages: { [applicationSecret.versionId]: ['AWSCURRENT'] } } },
  }
  if (failed) {
    const source = firstOpenTestEnvironment(account, region, prefix, 'example.net')
    const scopedEnvironment = { ...source, ...environment, environmentKey: raw.environment, platformHost: raw.edge.domain,
      tenantDomain: raw.edge.tenantDomain, hostedZoneId: raw.edge.hostedZoneId,
      webRoleArn: raw.firstOpen.webRoleArn, provisionerRoleArn: raw.firstOpen.provisionerRoleArn,
      cleanupCallerArn: raw.firstOpen.cleanupCallerArn, tenantExecutionRoleArn: raw.firstOpen.tenantExecutionRoleArn,
      ownershipTableArn: raw.firstOpen.ownershipTableArn, baselineBucket: raw.firstOpen.baselineBucket,
      ingress: { ...source.ingress, vpcId: raw.network.vpcId, clusterArn: `arn:aws:ecs:${region}:${account}:cluster/${cellKey}` } }
    const approvedScope = { jobId: 'job_' + '7'.repeat(24), deploymentId, appInstanceId: instanceId, workspaceId, environmentId,
      artifactRef: image, planHash: '9'.repeat(64), configurationHash: '8'.repeat(64) }
    fence.operationHash = await tenantExternalOperationHash('provision', fence.resourceFence, { ...approvedScope, id: deploymentId })
    state.failedRow = { executionId, environmentId, instanceId, workspaceId, deploymentId, productId: ownership.productId,
      environment: scopedEnvironment, environmentBindingSha256: hash(scopedEnvironment), approvedScope,
      approvedScopeSha256: hash(approvedScope), lineageSha256: hash({ approvedScope, fence }), tenantFence: fence,
      reviewSha256: '6'.repeat(64), releaseId: 'release_' + '5'.repeat(32), eligible: true, completed: false }
    const coordinate = { schemaVersion: 1, stableIdentityHash: identity.stableIdentityHash, generation: 1, epoch: 1,
      intent: 'provision', ownerDeploymentId: deploymentId, operationHash: fence.operationHash, marker: fence.marker, predecessor: null }
    state.authority = { authority_key: { S: `tenant:${identity.stableIdentityHash}` }, schema_version: { N: '1' },
      revision: { N: '1' }, record_json: { S: JSON.stringify(canonical(coordinate)) } }
    const secret = state.secrets[applicationSecret.arn]
    secret.VersionIdsToStages = { [await sha256Hex(`first-open:${fence.operationHash}:runtime`)]: ['AWSCURRENT'] }
    // The CREATE DATABASE response was lost before the ownership comment was installed.
    state.pg.database = { ...pg.database, open: false, comment: null }
    state.pg.roles = pg.roles.map(row => {
      const tag = JSON.parse(row.comment)
      tag.marker.externalOperationHash = fence.operationHash
      return { ...row, comment: JSON.stringify(tag), restricted: true, login: false }
    })
    for (const [id, row] of Object.entries(stacks)) if (row.tenant === instanceId) delete stacks[id]
    state.roles = {}
    state.objects = state.objects.filter(object => !object.Key.startsWith(state.prefix))
    delete state.row.binding
  }
  const fixture = join(dir, 'provider.json'), config = join(dir, 'deploy.json'), planFile = join(dir, 'plan.json')
  const save = value => writeFile(fixture, JSON.stringify(value))
  await save(state)
  await writeFile(config, JSON.stringify({ target: raw, scope: target.scope, coordinationTableId: target.coordinationTableId }))
  const read = async () => JSON.parse(await readFile(fixture, 'utf8'))
  const run = async (phase, args, code = 0, tenant = failed ? executionId : instanceId) => {
    const options = { env: { ...process.env, TECHLONG_TEST_TENANT_RETIREMENT_STATE: fixture }, windowsHide: true }
    const params = ['--experimental-strip-types', cli, failed ? 'failed-first-open' : 'tenant', tenant,
      phase, '--config', config, '--offline-adapter', adapter, ...args]
    try {
      const result = await exec(process.execPath, params, options)
      assert.equal(code, 0, result.stdout)
      return JSON.parse(result.stdout)
    } catch (error) {
      assert.equal(error.code, code, String(error.stderr || error.stdout || error))
      return JSON.parse(error.stdout || error.stderr)
    }
  }
  return { initial: await read(), save, read, plan: (code = 0) => run('plan', ['--out', planFile], code),
    apply: (plan, code, tenant) => run('apply', ['--plan', planFile, '--approve', plan.sha256], code, tenant) }
}

test('failed first-open CLI discovers an unbound DB and Secret, then resumes the exact approved retirement after lost replies', async t => {
  const io = await scenario(t, 'eu-west-1', true)
  const plan = await io.plan()
  assert.equal(plan.manifest.details.blocked, false)
  assert.equal(plan.manifest.details.exact.executionId, executionId)
  assert.equal(plan.manifest.details.inventory.pg.database.open, false)
  assert.equal(plan.manifest.details.inventory.secretState, 'present')
  assert.deepEqual((await io.read()).writes, [])
  const state = await io.read()
  state.loseResponse = 'secretsmanager:delete-secret'
  await io.save(state)
  const pending = await io.apply(plan, 2)
  assert.equal(pending.code, 'FAILED_FIRST_OPEN_SECRET_RECOVERY_PENDING')
  assert.deepEqual(pending.pending, ['secret'])
  const after = await io.read()
  assert.equal(after.failedRow.approval, plan.sha256)
  assert.equal(after.failedRow.completed, false)
  assert.deepEqual(after.pg, { database: null, roles: [] })
  assert.deepEqual(after.rds, io.initial.rds)
  assert.deepEqual(after.authority, io.initial.authority)
  assert.deepEqual(after.objects, io.initial.objects)
  assert.deepEqual(after.stacks, io.initial.stacks)
  assert.deepEqual(after.neighbor, io.initial.neighbor)
  const destructive = item => !item.action.startsWith('dynamodb:')
  assert.equal(after.writes.filter(row => row.action === 'secretsmanager:delete-secret').length, 1)
  assert.equal((await io.apply(plan, 2)).code, 'FAILED_FIRST_OPEN_SECRET_RECOVERY_PENDING')
  const resumed = await io.read()
  assert.deepEqual(resumed.writes.filter(destructive), after.writes.filter(destructive))
  resumed.secrets = {}
  await io.save(resumed)
  assert.equal((await io.apply(plan)).status, 'FAILED_FIRST_OPEN_RECONCILED')
  assert.equal((await io.apply(plan)).status, 'FAILED_FIRST_OPEN_RECONCILED')
  const done = await io.read()
  assert.equal(done.failedRow.completed, true)
  assert.equal(done.writes.filter(row => row.action === 'control:failed-finish').length, 1)
  assert.equal(done.writes.filter(row => row.action === 'secretsmanager:delete-secret').length, 1)
})

test('failed first-open CLI rejects another execution, a successor epoch and a foreign Secret before writes', async t => {
  const io = await scenario(t, 'ca-central-1', true)
  const plan = await io.plan()
  assert.equal((await io.apply(plan, 2, 'exec_' + 'f'.repeat(32))).code, 'FAILED_FIRST_OPEN_APPROVAL_SCOPE')
  const state = await io.read()
  state.authority.revision.N = '2'
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'FAILED_FIRST_OPEN_EXTERNAL_OWNERSHIP_DRIFT')
  state.authority.revision.N = '1'
  Object.values(state.secrets)[0].Tags.find(tag => tag.Key === 'OwnershipMarker').Value = 'another-tenant'
  await io.save(state)
  assert.match((await io.apply(plan, 2)).code, /SECRET_OWNER/)
  assert.deepEqual((await io.read()).writes, [])
})

test('failed first-open CLI reports unresolved eligibility and never mutates', async t => {
  const io = await scenario(t, 'ca-central-1', true)
  const state = await io.read()
  state.failedRow.eligible = false
  await io.save(state)
  const plan = await io.plan(2)
  assert.equal(plan.manifest.details.blockers[0].code, 'FAILED_FIRST_OPEN_EXECUTION_NOT_ELIGIBLE')
  assert.deepEqual((await io.read()).writes, [])
})

test('failed first-open CLI preserves confirmed inventory while treating an ambiguous logical database as unknown', async t => {
  const io = await scenario(t, 'eu-west-1', true)
  const state = await io.read()
  state.pg.database.ownerOid = '76599'
  await io.save(state)
  const { manifest } = await io.plan(2)
  assert.equal(manifest.details.inventory.pg, null)
  assert.equal(manifest.details.inventory.secretState, 'present')
  assert.deepEqual(manifest.details.blockers, [{ resource: 'database', code: 'FAILED_FIRST_OPEN_PG_DATABASE' }])
  assert.deepEqual((await io.read()).writes, [])
})

test('formal single-tenant CLI keeps another tenant and shared infrastructure through lost response and Secret cooldown', async t => {
  const io = await scenario(t)
  const plan = await io.plan()
  assert.equal(plan.manifest.details.blocked, false)
  assert.equal(plan.manifest.details.exact.instanceId, instanceId)
  assert.equal((await io.read()).writes.length, 0)
  const fault = await io.read()
  fault.loseResponse = 'cloudformation:delete-stack'
  await io.save(fault)
  const pending = await io.apply(plan, 2)
  assert.equal(pending.code, 'TENANT_RETIREMENT_SECRET_RECOVERY_PENDING')
  const after = await io.read()
  assert.deepEqual(after.pg, { database: null, roles: [] })
  assert.equal(after.row.status, 'suspended')
  assert.deepEqual(after.neighbor, io.initial.neighbor)
  assert.deepEqual(after.objects, io.initial.objects.slice(-1))
  assert.deepEqual(after.rds, io.initial.rds)
  assert.equal(Object.keys(after.stacks).length, 3)
  assert.deepEqual(after.stacks[after.neighbor.stackId], io.initial.stacks[after.neighbor.stackId])
  assert.equal(after.writes.filter(row => row.action === 'cloudformation:delete-stack').length, 3)
  const s3 = after.writes.filter(row => row.action === 's3api:delete-object')
  assert.equal(s3.at(-1).input.VersionId, 'offline-marker')
  assert.equal(s3.find(row => row.input.Key.endsWith('/current2.png')).input.IfMatch, '"exact-etag"')
  delete after.secrets[after.row.binding.applicationSecret.arn]
  await io.save(after)
  const finished = await io.apply(plan, 0)
  assert.equal(finished.status, 'TENANT_RETIRED')
  assert.deepEqual(finished.writes, ['finish'])
  const again = await io.apply(plan, 0)
  assert.deepEqual(again.writes, [])
})

test('pending stack deletion is reconciled with readback and cannot be submitted twice', async t => {
  const io = await scenario(t, 'ca-central-1')
  const plan = await io.plan()
  const state = await io.read()
  state.delayStack = true
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_STACK_DELETE_UNCONFIRMED')
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_STACK_DELETE_PENDING')
  const after = await io.read()
  assert.equal(after.writes.filter(row => row.action === 'cloudformation:delete-stack').length, 1)
  assert.equal(after.writes.filter(row => row.action.startsWith('postgres:')).length, 0)
})

test('wrong instance or workspace, newly written media, and a foreign role stop before the first write', async t => {
  const io = await scenario(t)
  const plan = await io.plan()
  assert.equal((await io.apply(plan, 2, neighborId)).code, 'TENANT_RETIREMENT_APPROVAL_SCOPE')
  const state = await io.read()
  state.row.binding.scope.workspaceId = 'wsp_' + 'f'.repeat(24)
  state.row.bindingSha256 = hash(state.row.binding)
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_BINDING')
  assert.deepEqual((await io.read()).writes, [])
  delete state.row.binding.scope.workspaceId
  state.row.bindingSha256 = hash(state.row.binding)
  state.pg.database.canSetOwner = false
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_OWNER_ROLE_PERMISSION')
  state.pg.database.canSetOwner = true
  const newObject = { Key: `${state.prefix}after-preview.png`, VersionId: 'new-object' }
  state.objects.push(newObject)
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_S3_NEW_WRITE')
  state.objects.pop()
  const unversioned = state.objects.find(object => object.ETag)
  unversioned.ETag = '"replaced-by-another-write"'
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_S3_NEW_WRITE')
  unversioned.ETag = '"exact-etag"'
  const workloadTemplate = state.stacks[state.row.workloadId].template
  workloadTemplate.Description = 'TLS was rotated after initial opening'
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_RELEASE_OR_TLS_ROTATION_UNCONFIRMED')
  delete workloadTemplate.Description
  state.roles[Object.keys(state.roles)[0]].RoleId = 'AROA' + 'X'.repeat(17)
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_ROLE_DRIFT')
  assert.deepEqual((await io.read()).writes, [])
})

test('completed TLS rotation retires only the independently observed new pin and same physical execution role', async t => {
  const io = await scenario(t)
  const state = await io.read()
  const { binding, environment } = state.row
  const { arn, versionId } = binding.applicationSecret
  const candidate = uuid(13)
  const workload = state.stacks[state.row.workloadId]
  const control = { Name: 'SAAS_CONTROL_PUBLIC_KEY', ValueFrom: { Ref: 'ControlPublicKeyValueFrom' } }
  workload.template.Resources.TenantTaskDefinition = { Type: 'AWS::ECS::TaskDefinition', Properties: { ContainerDefinitions: [{
    Name: 'speedfeast-backend', Secrets: [...keyEntries.map(([Name, field]) =>
      ({ Name, ValueFrom: { 'Fn::Sub': '${TenantRuntimeSecretArn}:' + field + '::' + versionId } })), control],
  }] } }
  binding.management.stack.templateSha256 = hash(workload.template)
  workload.template = replaceTemplatePin(workload.template, versionId, candidate)
  workload.stack.StackStatus = 'UPDATE_COMPLETE'
  const ecs = `arn:aws:ecs:${environment.region}:${environment.account}:`
  const definition = `${ecs}task-definition/fixture-tenant:2`
  const cluster = `${ecs}cluster/${environment.cellKey}`
  const serviceArn = workload.resources[0].PhysicalResourceId
  const taskArn = `${ecs}task/${environment.cellKey}/${'a'.repeat(32)}`
  workload.resources.push({ LogicalResourceId: 'TenantTaskDefinition', ResourceType: 'AWS::ECS::TaskDefinition', PhysicalResourceId: definition })
  const boundaryArn = `arn:aws:iam::${environment.account}:policy/example-execution-boundary`
  const boundaryDocument = firstOpenTenantExecutionBoundaryPolicy(environment)
  const boundary = { arn: boundaryArn, versionId: 'v2', policyDocumentSha256: hash(boundaryDocument) }
  const oldRole = renderFirstOpenTenantExecutionStack({ environment, fence: binding.management.fence, boundaryArn,
    applicationSecret: { arn, versionId } })
  const active = renderFirstOpenTenantExecutionStack({ environment, fence: binding.management.fence, boundaryArn,
    applicationSecret: { arn, versionId: candidate } })
  binding.tenantExecution.boundaryProof = boundary
  binding.tenantExecution.policyDocumentSha256 = hash(oldRole.policy)
  const roleStack = state.stacks[binding.tenantExecution.stackId]
  const tags = Object.entries(active.tags).map(([Key, Value]) => ({ Key, Value }))
  Object.assign(roleStack, { template: active.template, resources: [{ LogicalResourceId: active.logicalId, PhysicalResourceId: active.roleName,
    ResourceType: 'AWS::IAM::Role', ResourceStatus: 'UPDATE_COMPLETE' }] })
  Object.assign(roleStack.stack, { Tags: tags, StackStatus: 'UPDATE_COMPLETE' })
  Object.assign(state.roles[active.roleName], { RoleName: active.roleName, Tags: tags,
    PermissionsBoundary: { PermissionsBoundaryArn: boundaryArn, PermissionsBoundaryType: 'PermissionsBoundaryPolicy' },
    AssumeRolePolicyDocument: active.template.Resources[active.logicalId].Properties.AssumeRolePolicyDocument })
  const task = { taskDefinitionArn: definition, status: 'ACTIVE', executionRoleArn: active.roleArn, containerDefinitions: [{
    name: 'speedfeast-backend', image: environment.tenantImage, secrets: [...keyEntries.map(([name, field]) =>
      ({ name, valueFrom: `${arn}:${field}::${candidate}` })), { name: control.Name, valueFrom: environment.controlPublicKey.arn }],
  }] }
  state.rotated = { boundary, boundaryDocument, policyName: active.policyName, policy: active.policy, task,
    service: { serviceArn, clusterArn: cluster, status: 'ACTIVE', taskDefinition: definition, desiredCount: 1, runningCount: 1, pendingCount: 0,
      deployments: [{ taskDefinition: definition, status: 'PRIMARY', rolloutState: 'COMPLETED' }] },
    running: { taskArn, taskDefinitionArn: definition, clusterArn: cluster, group: `service:${serviceArn.split('/').at(-1)}`,
      desiredStatus: 'RUNNING', lastStatus: 'RUNNING' } }
  state.secrets[arn].VersionIdsToStages[candidate] = [`techlong-tls-${candidate}`]
  state.row.bindingSha256 = hash(binding)
  await io.save(state)

  const plan = await io.plan()
  assert.equal(plan.manifest.details.stacks.workload.runtimeVersion, candidate)
  assert.equal(plan.manifest.details.stacks.execution.roleId, binding.tenantExecution.roleId)
  state.rotated.policy = oldRole.policy
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_RELEASE_OR_TLS_ROTATION_UNCONFIRMED')
  assert.deepEqual((await io.read()).writes, [])
  state.rotated.policy = active.policy
  await io.save(state)
  assert.equal((await io.apply(plan, 2)).code, 'TENANT_RETIREMENT_SECRET_RECOVERY_PENDING')
})
