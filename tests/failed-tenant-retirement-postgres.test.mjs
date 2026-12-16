import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createFailedTenantRetirementDatabase, projectFailedTenantRetirementControl } from '../ops/platform-hosting-deploy-v1/failed-tenant-retirement-postgres.mjs'
import { tenantExternalOperationHash } from '../lib/deployments/execution/external-ownership-coordinator.ts'
import { sha256Hex } from '../lib/deployments/execution/hash.ts'
import { deriveTenantOwnershipMarker, deriveTenantResourceIdentityFromPlan } from '../lib/deployments/execution/tenant-database.ts'

const executionId = 'exec_' + 'f'.repeat(32)
const environmentId = 'env_offline_failure'
const approval = 'd'.repeat(64)

async function fixture() {
  const cellKey = 'cell-offline-1'
  const instanceId = 'app_' + 'b'.repeat(24)
  const workspaceId = 'wsp_' + 'e'.repeat(24)
  const deploymentId = 'dep_' + 'a'.repeat(24)
  const jobId = 'job_' + '9'.repeat(24)
  const productId = 'product_stub'
  const databaseName = 'tenant_0123456789abcdef_db'
  const roleName = 'tenant_0123456789abcdef_role'
  const environmentKey = 'offline'
  const artifactRef = `123456789012.dkr.ecr.us-east-1.amazonaws.com/tenant@sha256:${'6'.repeat(64)}`
  const desiredPlan = JSON.stringify({ resources: { tenant: { database: { databaseName, roleName, isolation: 'tenant_database' } } } })
  const row = { executionId, environmentId, instanceId, workspaceId, deploymentId, productId, cellKey, jobId, artifactRef,
    desiredPlan, planHash: await sha256Hex(desiredPlan), configurationHash: '4'.repeat(64), reviewSha256: '5'.repeat(64), releaseId: 'release_' + '6'.repeat(32),
    databaseName, roleName, taskArn: 'offline-task', taskDefinitionArn: 'offline-task-definition', childPid: 123,
    childExitAt: '20', childExitCode: 1, childExitSignal: null, lastStep: 'database_initialization', lastStepStatus: 'failed', lastSequence: 5,
    jobStatus: 'running', eligible: true, binding: null, bindingSha256: null, approval: null, completed: false,
    recordedLineageSha256: null }
  row.environment = { environmentId, cellKey, tenantImage: artifactRef, environmentKey }
  row.environmentBindingSha256 = await sha256Hex(row.environment)
  row.approvedScope = { jobId, workspaceId, deploymentId, appInstanceId: instanceId, environmentId,
    planHash: row.planHash, configurationHash: row.configurationHash, artifactRef }
  row.approvedScopeSha256 = await sha256Hex(row.approvedScope)
  const identity = await deriveTenantResourceIdentityFromPlan({ appInstanceId: instanceId, workspaceId, productId, environmentId, cellKey },
    { databaseName, roleName }, environmentKey)
  row.ownershipMarker = deriveTenantOwnershipMarker(identity, 1)
  row.stableIdentityHash = identity.stableIdentityHash
  row.secretName = identity.secretName
  row.operationMarker = `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1`
  row.operationHash = await tenantExternalOperationHash('provision', { identity, ownershipMarker: row.ownershipMarker, generation: 1 },
    { ...row, id: deploymentId })
  return row
}

test('the failed control projection binds a partial order to the same approval and real provision epoch', async () => {
  const row = await fixture()
  const observed = await projectFailedTenantRetirementControl(row)
  assert.equal(observed.tenantFence.resourceFence.identity.secretName, row.secretName)
  assert.equal(observed.tenantFence.operationHash, row.operationHash)
  assert.match(observed.lineageSha256, /^[a-f0-9]{64}$/)
  assert.equal(observed.binding, null)
  await assert.rejects(projectFailedTenantRetirementControl({ ...row, operationHash: '8'.repeat(64) }), /OPERATION_FENCE/)
  await assert.rejects(projectFailedTenantRetirementControl({ ...row, secretName: row.secretName + 'foreign' }), /TENANT_SCOPE/)
  await assert.rejects(projectFailedTenantRetirementControl({ ...row, workspaceId: 'wsp_foreign' }), /APPROVAL_SCOPE/)
  await assert.rejects(projectFailedTenantRetirementControl({ ...row, databaseName: 'tenant_9999999999999999_db' }), /PLAN_SCOPE/)
  await assert.rejects(projectFailedTenantRetirementControl({ ...row, binding: {}, bindingSha256: '0'.repeat(64) }), /RESOURCE_BINDING/)
})

test('approved fence exhausts only the exact exited lease, retains lineage and permits same-approval resume', async () => {
  const row = await fixture()
  const writes = []
  const requestCounts = { transactions: 0 }
  let lockAvailable = true
  const db = createFailedTenantRetirementDatabase(work => work({ async query(sql, args) {
    if (sql === 'BEGIN') { requestCounts.transactions++; return {} }
    if (sql === 'COMMIT') return {}
    if (sql.startsWith('SELECT pg_try_advisory_lock')) return { rows: [{ locked: lockAvailable }] }
    if (sql.includes('FOR UPDATE OF a,x,d,j')) return { rows: [{ id: row.instanceId }] }
    if (sql.includes('AS "recordedLineageSha256"')) {
      assert.match(sql, /dispatch_child_exit_at>=x.dispatch_started_at/)
      assert.match(sql, /lease_expires_at<=floor\(extract\(epoch FROM clock_timestamp\(\)\)/)
      assert.match(sql, /NOT EXISTS \(SELECT FROM public.first_open_execution_events ev WHERE ev.execution_id=x.id AND ev.step='activation'\)/)
      assert.match(sql, /NOT EXISTS \(SELECT FROM public.app_instance_deployments other/)
      assert.match(sql, /NOT EXISTS \(SELECT FROM public.deployment_tenant_external_operations successor/)
      assert.deepEqual(args, [executionId, environmentId])
      return { rows: [{ ...row }] }
    }
    if (sql.startsWith('UPDATE public.deployment_jobs')) {
      assert.deepEqual(args, [row.jobId, executionId])
      assert.match(sql, /lease_owner=\$2 AND lease_expires_at<=/)
      writes.push('exhaust-own-expired-lease')
      row.jobStatus = 'dead_letter'
    } else if (sql.startsWith('UPDATE public.app_instances')) {
      assert.deepEqual(args, [row.instanceId])
      assert.match(sql, /provisioned_at IS NULL/)
      writes.push('suspend-pending-instance')
    } else if (sql.startsWith('INSERT INTO public.deployment_failed_tenant_retirements')) {
      writes.push('freeze-scope')
      row.recordedLineageSha256 = args[3]
      row.approval = args[4]
    } else if (sql.startsWith('UPDATE public.deployment_failed_tenant_retirements')) {
      writes.push('complete')
      row.completed = true
    } else {
      assert.fail(`unexpected statement ${sql}`)
    }
    return { rowCount: 1 }
  } }))
  const identity = await db.failedControl({ executionId, environmentId })
  await assert.rejects(db.fenceFailed({ ...identity, lineageSha256: '7'.repeat(64) }, approval), /FENCE/)
  row.eligible = false
  await assert.rejects(db.fenceFailed(identity, approval), /FENCE/)
  assert.deepEqual(writes, [])
  row.eligible = true
  await db.serializeFailed(identity, () => db.fenceFailed(identity, approval))
  assert.equal((await db.assertFailedFence(identity, approval)).recordedLineageSha256, identity.lineageSha256)
  await db.fenceFailed(identity, approval)
  await assert.rejects(db.fenceFailed(identity, 'c'.repeat(64)), /FENCE/)
  lockAvailable = false
  await assert.rejects(db.serializeFailed(identity, () => assert.fail('lock loser entered work')), /BUSY/)
  await db.finishFailed(identity, approval)
  await db.finishFailed(identity, approval)
  assert.deepEqual(writes, ['exhaust-own-expired-lease', 'suspend-pending-instance', 'freeze-scope', 'complete'])
  assert.equal(requestCounts.transactions, 5)
})

test('additive SQL guards successor work and keeps the approval table private without requiring a completed resource binding', async () => {
  const ddl = await readFile(new URL('../db/postgres-migrations/0021_failed_tenant_retirements.sql', import.meta.url), 'utf8')
  assert.match(ddl, /execution_id text NOT NULL UNIQUE REFERENCES public.first_open_executions\(id\)/)
  assert.doesNotMatch(ddl, /REFERENCES public.deployment_first_open_resource_bindings/)
  assert.match(ddl, /REVOKE ALL ON TABLE public.deployment_failed_tenant_retirements FROM PUBLIC/)
  assert.match(ddl, /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/)
  assert.match(ddl, /FOR SHARE/)
  assert.equal([...ddl.matchAll(/^CREATE TRIGGER failed_tenant_/gm)].length, 6)
})
