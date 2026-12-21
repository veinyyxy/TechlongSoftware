import { assertTenantResourceFence, deriveTenantResourceIdentityFromPlan } from '../../lib/deployments/execution/tenant-database.ts'
import { sharedRdsTenantNames } from '../../lib/deployments/execution/first-open-shared-rds.mjs'
import { tenantExternalOperationHash } from '../../lib/deployments/execution/external-ownership-coordinator.ts'
import { FIRST_OPEN_ENVIRONMENT_ENV, FIRST_OPEN_ENVIRONMENT_SHA_ENV, readFirstOpenEnvironment } from '../platform-hosting-v1/first-open-environment.ts'
import { canonical, hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, readAwsIdentity, requireState, runPlatformCli } from './permanent-cli.mjs'
import { readPermanentTarget } from './permanent-target.mjs'
import { tenantRetirementEnvironmentId, verifyTenantRetirementParents } from './platform-delete-tenant.mjs'
import { createFailedTenantInventory } from './platform-failed-tenant-inventory.mjs'
import { projectFailedPg, withdrawFailedFirstOpen } from './failed-first-open-withdrawal.mjs'
import { nativeFailedTenantRetirementDatabase } from './failed-tenant-retirement-postgres.mjs'

const policy = 'retire-failed-first-open/v1'
const executionPattern = /^exec_[a-f0-9]{32}$/
const digest = /^[a-f0-9]{64}$/
const need = (condition, code) => requireState(condition, `FAILED_FIRST_OPEN_${code}`)
const same = (a, b) => a !== undefined && b !== undefined && hash(a) === hash(b)

function requireOperator(target, scope) {
  const firstOpen = target.firstOpen
  need(firstOpen && target.stackIds && firstOpen.cleanupCallerArn === scope.principalArn &&
    target.scope.principalArn !== scope.principalArn && !Object.values(target.roles).includes(scope.principalArn) &&
    ![firstOpen.webRoleArn, firstOpen.cloudFormationRoleArn, firstOpen.tenantExecutionRoleArn,
      firstOpen.provisionerRoleArn].includes(scope.principalArn), 'OPERATOR')
}

async function bindFailedExecution(row, parents, target, executionId) {
  need(row?.eligible === true && row.executionId === executionId, 'EXECUTION_NOT_ELIGIBLE')
  const { approvedScope, tenantFence: fence, binding } = row
  const exact = { executionId, environmentId: row.environmentId, instanceId: row.instanceId,
    deploymentId: row.deploymentId, workspaceId: row.workspaceId, environmentBindingSha256: row.environmentBindingSha256,
    approvedScopeSha256: row.approvedScopeSha256, lineageSha256: row.lineageSha256,
    host: parents.host, resourceId: parents.resourceId }
  const environment = readFirstOpenEnvironment({
    [FIRST_OPEN_ENVIRONMENT_ENV]: JSON.stringify(canonical(row.environment)),
    [FIRST_OPEN_ENVIRONMENT_SHA_ENV]: exact.environmentBindingSha256,
  })
  const { scope, names, stackIds, firstOpen } = target
  need(digest.test(exact.lineageSha256) && approvedScope && same(approvedScope, {
    jobId: approvedScope.jobId, workspaceId: exact.workspaceId, deploymentId: exact.deploymentId,
    appInstanceId: exact.instanceId, environmentId: exact.environmentId, planHash: approvedScope.planHash,
    configurationHash: approvedScope.configurationHash, artifactRef: firstOpen.tenantImage,
  }) && digest.test(approvedScope.planHash) && digest.test(approvedScope.configurationHash) &&
    hash(approvedScope) === exact.approvedScopeSha256 &&
    environment.environmentId === parents.environmentId && exact.environmentId === parents.environmentId &&
    environment.account === scope.account && environment.region === scope.region && environment.environmentKey === scope.environment &&
    environment.cellKey === names.cellCluster && environment.platformStackId === stackIds.platform && environment.cellStackId === stackIds.cell &&
    environment.mediaBucket === names.mediaBucket && environment.tenantStackPrefix === firstOpen.tenantStackPrefix &&
    environment.tenantMediaRolePrefix === firstOpen.tenantMediaRolePrefix && environment.tenantImage === firstOpen.tenantImage &&
    environment.hostedZoneId === target.edge.hostedZoneId && environment.ingress.vpcId === target.network.vpcId &&
    environment.ownershipTableArn === firstOpen.ownershipTableArn && environment.cleanupCallerArn === firstOpen.cleanupCallerArn &&
    environment.cloudFormationRoleArn === firstOpen.cloudFormationRoleArn && environment.rds.identifier === target.rds.identifier &&
    environment.rds.host === parents.host && environment.rds.resourceId === parents.resourceId, 'CONTROL_BINDING')

  const resource = fence?.resourceFence
  need(resource?.identity, 'OWNERSHIP_NOT_CONFIRMED')
  assertTenantResourceFence(resource)
  const { identity, generation, ownershipMarker } = resource
  const namesForTenant = sharedRdsTenantNames(identity.stableIdentityHash)
  const expectedIdentity = await deriveTenantResourceIdentityFromPlan({
    appInstanceId: exact.instanceId, workspaceId: exact.workspaceId, productId: row.productId,
    environmentId: exact.environmentId, cellKey: environment.cellKey,
  }, { databaseName: namesForTenant.database, roleName: namesForTenant.applicationRole }, scope.environment)
  need(fence.schemaVersion === 1 && fence.intent === 'provision' && fence.state === 'active' && fence.epoch === 1 && generation === 1 &&
    fence.ownerDeploymentId === exact.deploymentId && resource.ownerDeploymentId === exact.deploymentId &&
    same(identity, expectedIdentity) && ownershipMarker === namesForTenant.ownershipMarker &&
    fence.marker === `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` &&
    fence.operationHash === await tenantExternalOperationHash('provision', resource, { ...approvedScope, id: exact.deploymentId }), 'OWNERSHIP_NOT_CONFIRMED')
  const pin = binding?.applicationSecret
  const trustedDb = binding?.management?.target
  const { jobId, workspaceId, ...resourceScope } = approvedScope
  need(!binding || binding.version === 'techlong/ecs-first-open-resources/v3' && binding.databaseCredentialMode === 'process-lease/v1' &&
    hash(binding) === row.bindingSha256 && same(binding.scope, resourceScope) && same(binding.management?.fence, fence) &&
    binding.selection?.instanceId === exact.instanceId && binding.selection.jobId === jobId && binding.selection.workspaceId === workspaceId &&
    trustedDb?.database === namesForTenant.database && trustedDb.owner === namesForTenant.managementRole &&
    trustedDb.host === parents.host && trustedDb.dbInstanceIdentifier === environment.rds.identifier &&
    /^[1-9][0-9]{0,9}$/.test(trustedDb.databaseOid), 'COMMITTED_RESOURCE_BINDING_CHANGED')
  const database = { name: namesForTenant.database, owner: namesForTenant.managementRole,
    roles: [namesForTenant.managementRole, namesForTenant.applicationRole, namesForTenant.inspectorRole].sort(),
    ownershipMarker, stableIdentityHash: identity.stableIdentityHash, deploymentId: exact.deploymentId,
    operationHash: fence.operationHash, marker: fence.marker, ...(trustedDb && { oid: trustedDb.databaseOid }) }
  return { exact, database, environment, fence, pin, committedBinding: binding,
    workloadTemplateSha256: binding?.management?.stack?.templateSha256 }
}

async function verifyAuthority(request, binding) {
  const { environment, fence, database } = binding
  const key = 'tenant:' + database.stableIdentityHash
  const { Item: item } = await request('dynamodb', 'get-item', { TableName: environment.ownershipTableArn,
    Key: { authority_key: { S: key } }, ConsistentRead: true,
    ProjectionExpression: 'authority_key, schema_version, #revision, record_json',
    ExpressionAttributeNames: { '#revision': 'revision' } })
  const coordinate = { schemaVersion: 1, generation: fence.resourceFence.generation, stableIdentityHash: database.stableIdentityHash,
    epoch: fence.epoch, ownerDeploymentId: fence.ownerDeploymentId, intent: fence.intent, operationHash: fence.operationHash,
    marker: fence.marker, predecessor: null }
  need(item?.authority_key?.S === key && item.schema_version?.N === '1' && item.revision?.N === '1' &&
    item.record_json?.S === JSON.stringify(canonical(coordinate)), 'EXTERNAL_OWNERSHIP_DRIFT')
}

async function createAdapter({ config, scope, request, transport }, executionId) {
  const target = readPermanentTarget(config.target)
  requireOperator(target, scope)
  const cloudInventory = createFailedTenantInventory(request, target)
  const offlineDb = transport?.failedTenantRetirementDatabase
  need(!transport || ['failedControl', 'catalog', 'fenceFailed', 'assertFailedFence', 'serializeFailed', 'finishFailed', 'removeDatabase']
    .every(method => typeof offlineDb?.[method] === 'function'), 'OFFLINE_DB_ADAPTER')
  async function read(approved, approval) {
    const parents = await verifyTenantRetirementParents(request, target, { environmentId: tenantRetirementEnvironmentId(target) })
    const db = offlineDb ?? nativeFailedTenantRetirementDatabase(target, parents.host)
    const lookup = { executionId, environmentId: parents.environmentId }
    const row = await db.failedControl(lookup)
    const binding = await bindFailedExecution(row, parents, target, executionId)
    need(!row.approval || approval === row.approval, 'DIFFERENT_APPROVAL')
    if (approved) need(same(approved.exact, binding.exact), 'APPROVED_EXECUTION_DRIFT')
    await verifyAuthority(request, binding)
    const [cloud, pg] = await Promise.all([cloudInventory.read(binding, approved?.inventory),
      db.catalog(binding.database).then(view => ({ observation: projectFailedPg(view, binding.database, approved?.inventory.pg) }))
        .catch(error => ({ blocker: { resource: 'database', code: errorCode(error) }, observation: null }))])
    const inventory = { ...cloud, database: binding.database, pg: pg.observation,
      blocked: pg.blocker ? [...cloud.blocked, pg.blocker] : cloud.blocked }
    if (approved && !row.approval && inventory.blocked.length === 0) need(same(inventory, approved.inventory), 'APPROVED_INVENTORY_DRIFT')
    return { db, row, inventory, exact: binding.exact }
  }

  async function plan() {
    try {
      const { exact, inventory } = await read()
      return { policy, executionId, exact, inventory, blockers: inventory.blocked,
        blocked: inventory.blocked.length > 0 }
    } catch (error) {
      return { policy, executionId, blocked: true, blockers: [{ resource: 'execution', code: errorCode(error) }] }
    }
  }

  async function preflight(approved, approval) {
    const current = await read(approved, approval)
    requireState(current.inventory.blocked.length === 0, current.inventory.blocked[0]?.code ?? 'FAILED_FIRST_OPEN_INVENTORY_UNCONFIRMED')
    return current
  }

  async function apply(approved, { approval, writeOnce }) {
    const { db, exact } = await preflight(approved, approval)
    return db.serializeFailed(exact, async () => {
      const fresh = await preflight(approved, approval)
      async function confirmControl(action, effect, confirmed) {
        let submitted = false
        try {
          await writeOnce(`${policy}/${executionId}/${action}`, { exact, approval }, async () => {
            submitted = true
            await effect()
          })
        } catch (error) {
          if (!submitted && errorCode(error) !== 'WRITE_ALREADY_ATTEMPTED_INSPECT') throw error
        }
        need(confirmed(await db.failedControl(exact)), action === 'fence' ? 'FENCE_UNCONFIRMED' : 'FINAL_READBACK_UNCONFIRMED')
      }
      if (!fresh.row.approval) await confirmControl('fence', () => db.fenceFailed(exact, approval),
        row => row?.approval === approval && row.lineageSha256 === exact.lineageSha256)
      const ensureFence = async () => {
        await db.assertFailedFence(exact, approval)
        const current = await preflight(approved, approval)
        need(current.row.approval === approval, 'FENCE_UNCONFIRMED')
        return current.inventory
      }
      const result = await withdrawFailedFirstOpen({ approved, approval, read: ensureFence, request, db, scope, writeOnce,
        ensureFence: () => db.assertFailedFence(exact, approval) })
      if (result.ok !== true) return { executionId, ...result }
      const independent = await ensureFence()
      need(Object.values(independent.stacks).every(row => row === null) && independent.secretState === 'absent' &&
        independent.pg.database === null && independent.pg.roles.length === 0 && independent.objects.length === 0, 'RESOURCES_REMAIN')
      if (!(await db.failedControl(exact))?.completed) await confirmControl('finish', () => db.finishFailed(exact, approval),
        row => row?.completed === true && row.approval === approval && row.lineageSha256 === exact.lineageSha256)
      return { ...result, ok: true, status: 'FAILED_FIRST_OPEN_RECONCILED', executionId }
    })
  }

  return { identity: () => readAwsIdentity(request), plan, preflight, apply }
}

export function failedFirstOpenRetirementMain([executionId, ...argv]) {
  need(executionPattern.test(executionId ?? ''), 'EXECUTION_ID_REQUIRED')
  return runPlatformCli({ operation: 'delete', argv, tenantCleanup: true,
    createAdapter: options => createAdapter(options, executionId),
    plan: ({ adapter }) => adapter.plan(), apply: ({ adapter }, approved, effects) => adapter.apply(approved, effects),
    validateApproved(approved) {
      need(approved.policy === policy && approved.executionId === executionId && approved.exact?.executionId === executionId &&
        approved.inventory && Array.isArray(approved.blockers) && !approved.blockers.length, 'APPROVAL_SCOPE')
    },
    preflightApproved: ({ adapter, approval }, approved) => adapter.preflight(approved, approval),
  })
}
