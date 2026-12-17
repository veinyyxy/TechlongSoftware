import { tenantExternalOperationHash } from '../../lib/deployments/execution/external-ownership-coordinator.ts'
import { sha256Hex } from '../../lib/deployments/execution/hash.ts'
import { assertTenantResourceFence, deriveTenantResourceIdentityFromPlan } from '../../lib/deployments/execution/tenant-database.ts'
import { requireState } from './permanent-cli.mjs'
import { nativeTenantRetirementDatabase } from './tenant-retirement-postgres.mjs'

const digest = /^[a-f0-9]{64}$/
const executionIdPattern = /^exec_[a-f0-9]{32}$/
const nowMs = 'floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint'
const identityKeys = ['executionId', 'environmentId', 'instanceId', 'deploymentId', 'workspaceId',
  'environmentBindingSha256', 'approvedScopeSha256', 'lineageSha256']

const controlSql = `SELECT x.id AS "executionId", e.id AS "environmentId", a.id AS "instanceId", d.id AS "deploymentId",
  a.workspace_id AS "workspaceId", a.product_id AS "productId", e.cell_key AS "cellKey", x.job_id AS "jobId",
  x.review_sha256 AS "reviewSha256", x.release_id AS "releaseId", x.approved_scope AS "approvedScope",
  x.approved_scope_sha256 AS "approvedScopeSha256", x.environment_binding_sha256 AS "environmentBindingSha256",
  e.policy::jsonb->'firstOpenEnvironment' AS environment, d.artifact_ref AS "artifactRef", d.plan_hash AS "planHash",
  d.configuration_hash AS "configurationHash", d.desired_plan AS "desiredPlan",
  r.resource_binding AS binding, r.resource_binding_sha256 AS "bindingSha256",
  resources.database_name AS "databaseName", resources.role_name AS "roleName", resources.secret_name AS "secretName",
  resources.stable_identity_hash AS "stableIdentityHash", resources.ownership_marker AS "ownershipMarker",
  operation.marker AS "operationMarker", operation.operation_hash AS "operationHash",
  x.dispatch_host_task_arn AS "taskArn", x.dispatch_host_task_definition_arn AS "taskDefinitionArn",
  x.dispatch_child_pid AS "childPid", x.dispatch_child_exit_at::text AS "childExitAt", x.dispatch_child_exit_code AS "childExitCode",
  x.dispatch_child_exit_signal AS "childExitSignal", j.status AS "jobStatus", latest.status AS "lastStepStatus",
  latest.step AS "lastStep", latest.sequence AS "lastSequence",
  ledger.approval_sha256 AS approval, ledger.lineage_sha256 AS "recordedLineageSha256",
  (ledger.completed_at IS NOT NULL) AS completed,
  COALESCE((x.binding_version='lifecycle/v1' AND x.superseded_at IS NULL AND x.dispatch_kind='web_child'
    AND x.dispatch_token=x.id AND x.dispatch_outcome='acknowledged' AND x.dispatch_child_pid>0
    AND x.dispatch_child_token_sha256 ~ '^[a-f0-9]{64}$' AND x.dispatch_host_task_arn IS NOT NULL
    AND x.dispatch_host_task_definition_arn IS NOT NULL AND x.dispatch_child_exit_at>=x.dispatch_started_at
    AND (x.dispatch_child_exit_code>0 OR x.dispatch_child_exit_signal ~ '^SIG[A-Z0-9]{1,20}$')
    AND e.status='active' AND e.apply_enabled=0 AND e.region=e.policy::jsonb#>>'{firstOpenEnvironment,region}'
    AND e.expected_account_id=e.policy::jsonb#>>'{firstOpenEnvironment,account}'
    AND e.id=e.policy::jsonb#>>'{firstOpenEnvironment,environmentId}' AND e.cell_key=d.cell_key
    AND j.job_type='apply' AND j.dedupe_key='first-onboarding:v1:'||a.id AND j.max_attempts BETWEEN 1 AND 20 AND j.attempts=j.max_attempts
    AND ((j.status IN ('dead_letter','canceled') AND j.completed_at IS NOT NULL AND j.lease_owner IS NULL
      AND j.lease_token IS NULL AND j.lease_expires_at IS NULL)
      OR (j.status='running' AND j.lease_owner=x.id AND j.lease_token ~ '^lease_[a-f0-9]{32}$'
        AND j.completed_at IS NULL AND j.lease_expires_at<=${nowMs}))
    AND x.purchase_order_id=d.purchase_order_id AND x.artifact_ref=d.artifact_ref
    AND a.provisioning_source='payment_success' AND a.provisioned_at IS NULL AND a.access_url=''
    AND ((ledger.instance_id IS NULL AND a.status IN ('pending','failed')) OR a.status='suspended')
    AND d.status IN ('planned','database_preparing','migrating','infrastructure_provisioning','waiting_healthy',
      'configuring','verifying','failed','canceled') AND d.ready_at IS NULL
    AND NOT EXISTS (SELECT FROM deployment_release.instance_state s WHERE s.instance_id=a.id)
    AND NOT EXISTS (SELECT FROM public.first_open_execution_events ev WHERE ev.execution_id=x.id AND ev.step='activation')
    AND NOT EXISTS (SELECT FROM public.app_instance_deployments other WHERE other.app_instance_id=a.id AND other.id<>d.id)
    AND NOT EXISTS (SELECT FROM public.deployment_jobs other WHERE other.deployment_id=d.id AND other.id<>j.id)
    AND NOT EXISTS (SELECT FROM public.deployment_tenant_retirements retired WHERE retired.instance_id=a.id)
    AND resources.owner_deployment_id=d.id AND resources.created_by_deployment_id=d.id AND resources.generation=1
    AND resources.environment_id=e.id AND resources.workspace_id=a.workspace_id AND resources.product_id=a.product_id
    AND resources.cell_key=e.cell_key AND resources.external_operation_epoch=1
    AND resources.lifecycle_status NOT IN ('reopening','destroying','destroyed')
    AND operation.owner_deployment_id=d.id AND operation.stable_identity_hash=resources.stable_identity_hash
    AND operation.created_by_job_id=j.id AND operation.created_by_attempt=j.attempts AND operation.state='active'
    AND operation.intent='provision' AND operation.activated_at IS NOT NULL AND operation.completed_at IS NULL
    AND NOT EXISTS (SELECT FROM public.deployment_tenant_external_operations successor WHERE successor.app_instance_id=a.id
      AND (successor.generation<>1 OR successor.epoch<>1))
    AND (r.execution_id IS NULL OR r.environment_id=e.id)
    AND (ledger.instance_id IS NULL OR (ledger.environment_id=e.id AND ledger.execution_id=x.id))), false) AS eligible
  FROM public.first_open_executions x
  JOIN public.app_instances a ON a.id=x.instance_id
  JOIN public.app_instance_deployments d ON d.id=x.deployment_id AND d.app_instance_id=a.id
  JOIN public.deployment_jobs j ON j.id=x.job_id AND j.deployment_id=d.id
  JOIN public.deployment_environments e ON e.id=x.environment_id AND e.id=d.environment_id
  LEFT JOIN public.deployment_tenant_resources resources ON resources.app_instance_id=a.id
  LEFT JOIN public.deployment_tenant_external_operations operation ON operation.app_instance_id=a.id AND operation.generation=1 AND operation.epoch=1
  LEFT JOIN public.deployment_first_open_resource_bindings r ON r.execution_id=x.id
  LEFT JOIN public.deployment_failed_tenant_retirements ledger ON ledger.instance_id=a.id
  LEFT JOIN LATERAL (SELECT ev.status, ev.step, ev.sequence FROM public.first_open_execution_events ev
    WHERE ev.execution_id=x.id ORDER BY ev.sequence DESC LIMIT 1) latest ON true
  WHERE x.id=$1 AND e.id=$2`

function scope(input) {
  requireState(executionIdPattern.test(input?.executionId) && typeof input.environmentId === 'string' &&
    /^[A-Za-z0-9_-]{3,128}$/.test(input.environmentId), 'FAILED_TENANT_RETIREMENT_SCOPE')
  return [input.executionId, input.environmentId]
}

function matches(record, input) {
  return record.eligible === true && identityKeys.every(key => typeof input[key] === 'string' && input[key] === record[key])
}

export async function projectFailedTenantRetirementControl(row) {
  if (row.eligible !== true) return row
  const approved = { jobId: row.jobId, workspaceId: row.workspaceId, deploymentId: row.deploymentId,
    appInstanceId: row.instanceId, environmentId: row.environmentId, planHash: row.planHash,
    configurationHash: row.configurationHash, artifactRef: row.artifactRef }
  requireState([row.environmentBindingSha256, row.approvedScopeSha256, row.reviewSha256].every(sha => digest.test(sha)) &&
    row.environment?.environmentId === row.environmentId && row.environment.cellKey === row.cellKey &&
    row.environment.tenantImage === row.artifactRef && await sha256Hex(row.environment) === row.environmentBindingSha256 &&
    await sha256Hex(approved) === row.approvedScopeSha256 && await sha256Hex(row.approvedScope) === row.approvedScopeSha256,
  'FAILED_TENANT_RETIREMENT_APPROVAL_SCOPE')
  requireState((row.binding == null && row.bindingSha256 == null) || (row.binding?.version === 'techlong/ecs-first-open-resources/v3' &&
    digest.test(row.bindingSha256) && await sha256Hex(row.binding) === row.bindingSha256 &&
    row.binding.selection?.jobId === row.jobId && row.binding.selection?.instanceId === row.instanceId &&
    row.binding.selection?.workspaceId === row.workspaceId && row.binding.scope?.deploymentId === row.deploymentId &&
    row.binding.scope?.environmentId === row.environmentId), 'FAILED_TENANT_RETIREMENT_RESOURCE_BINDING')
  requireState(typeof row.desiredPlan === 'string' && Buffer.byteLength(row.desiredPlan) <= 32768 &&
    await sha256Hex(row.desiredPlan) === approved.planHash, 'FAILED_TENANT_RETIREMENT_PLAN_SCOPE')
  const planned = JSON.parse(row.desiredPlan).resources?.tenant?.database
  requireState(planned?.isolation === 'tenant_database' && planned.databaseName === row.databaseName &&
    planned.roleName === row.roleName, 'FAILED_TENANT_RETIREMENT_PLAN_SCOPE')
  const identity = await deriveTenantResourceIdentityFromPlan({ appInstanceId: row.instanceId, workspaceId: row.workspaceId,
    productId: row.productId, environmentId: row.environmentId, cellKey: row.cellKey }, planned, row.environment.environmentKey)
  requireState(identity.stableIdentityHash === row.stableIdentityHash && identity.secretName === row.secretName,
    'FAILED_TENANT_RETIREMENT_TENANT_SCOPE')
  const resourceFence = { schemaVersion: 1, identity, ownerDeploymentId: row.deploymentId, generation: 1,
    ownershipMarker: row.ownershipMarker }
  assertTenantResourceFence(resourceFence)
  const tenantFence = { schemaVersion: 1, resourceFence, ownerDeploymentId: row.deploymentId, epoch: 1, intent: 'provision',
    state: 'active', marker: row.operationMarker, operationHash: row.operationHash }
  requireState(tenantFence.marker === `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` &&
    await tenantExternalOperationHash('provision', resourceFence, { ...approved, id: row.deploymentId }) === tenantFence.operationHash,
  'FAILED_TENANT_RETIREMENT_OPERATION_FENCE')
  const lineageSha256 = await sha256Hex({ executionId: row.executionId, approvedScopeSha256: row.approvedScopeSha256,
    environmentBindingSha256: row.environmentBindingSha256, reviewSha256: row.reviewSha256, releaseId: row.releaseId, tenantFence,
    bindingSha256: row.bindingSha256, child: { taskArn: row.taskArn, taskDefinitionArn: row.taskDefinitionArn, pid: row.childPid,
      exitAt: row.childExitAt, exitCode: row.childExitCode, exitSignal: row.childExitSignal },
    lastEvent: { step: row.lastStep, status: row.lastStepStatus, sequence: row.lastSequence } })
  requireState(row.recordedLineageSha256 == null || row.recordedLineageSha256 === lineageSha256,
    'FAILED_TENANT_RETIREMENT_LINEAGE_CHANGED')
  return { ...row, tenantFence, lineageSha256 }
}

export function createFailedTenantRetirementDatabase(connect) {
  async function control(client, input) {
    const { rows } = await client.query(controlSql, scope(input))
    requireState(rows.length === 1, 'FAILED_TENANT_RETIREMENT_CONTROL_BINDING')
    return projectFailedTenantRetirementControl(rows[0])
  }

  async function fenced(client, input, approval) {
    const row = await control(client, input)
    requireState(digest.test(approval) && matches(row, input) && row.approval === approval, 'FAILED_TENANT_RETIREMENT_FENCE')
    return row
  }

  return {
    failedControl: input => connect(client => control(client, input), 'read'),
    assertFailedFence: (input, approval) => connect(client => fenced(client, input, approval), 'read'),
    serializeFailed(input, work) {
      const [, environmentId] = scope(input)
      requireState(/^[A-Za-z0-9_-]{3,128}$/.test(input.instanceId), 'FAILED_TENANT_RETIREMENT_SCOPE')
      return connect(async client => {
        const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
          [`techlong:failed-tenant-retirement:${environmentId}:${input.instanceId}`])
        requireState(lock?.locked === true, 'FAILED_TENANT_RETIREMENT_BUSY')
        return work()
      })
    },
    fenceFailed(input, approval) {
      return connect(async client => {
        requireState(digest.test(approval), 'FAILED_TENANT_RETIREMENT_APPROVAL')
        await client.query('BEGIN')
        const locked = await client.query(`SELECT a.id FROM public.app_instances a JOIN public.first_open_executions x ON x.instance_id=a.id
          JOIN public.app_instance_deployments d ON d.id=x.deployment_id
          JOIN public.deployment_jobs j ON j.id=x.job_id WHERE x.id=$1 AND x.environment_id=$2 FOR UPDATE OF a,x,d,j`, scope(input))
        requireState(locked.rows.length === 1, 'FAILED_TENANT_RETIREMENT_FENCE')
        const row = await control(client, input)
        requireState(matches(row, input) && (row.approval == null || row.approval === approval), 'FAILED_TENANT_RETIREMENT_FENCE')
        if (!row.approval) {
          if (row.jobStatus === 'running') {
            const changed = await client.query(`UPDATE public.deployment_jobs SET status='dead_letter', lease_owner=NULL,
              lease_token=NULL, lease_expires_at=NULL, completed_at=${nowMs}, updated_at=${nowMs}
              WHERE id=$1 AND status='running' AND lease_owner=$2 AND lease_expires_at<=${nowMs}
                AND attempts=max_attempts AND max_attempts BETWEEN 1 AND 20`,
            [row.jobId, input.executionId])
            requireState(changed.rowCount === 1, 'FAILED_TENANT_RETIREMENT_LEASE_CHANGED')
          }
          const suspended = await client.query(`UPDATE public.app_instances SET status='suspended', suspended_at=${nowMs}, updated_at=${nowMs}
            WHERE id=$1 AND provisioned_at IS NULL AND access_url='' AND status IN ('pending','failed','suspended')`, [input.instanceId])
          requireState(suspended.rowCount === 1, 'FAILED_TENANT_RETIREMENT_INSTANCE_CHANGED')
          const written = await client.query(`INSERT INTO public.deployment_failed_tenant_retirements
            (instance_id,environment_id,execution_id,lineage_sha256,approval_sha256,fenced_at) VALUES ($1,$2,$3,$4,$5,${nowMs})`,
          [input.instanceId, input.environmentId, input.executionId, input.lineageSha256, approval])
          requireState(written.rowCount === 1, 'FAILED_TENANT_RETIREMENT_FENCE_WRITE')
        }
        await client.query('COMMIT')
      })
    },
    finishFailed(input, approval) {
      return connect(async client => {
        const row = await fenced(client, input, approval)
        if (row.completed) return
        const result = await client.query(`UPDATE public.deployment_failed_tenant_retirements SET completed_at=${nowMs}
          WHERE instance_id=$1 AND environment_id=$2 AND execution_id=$3 AND lineage_sha256=$4
            AND approval_sha256=$5 AND completed_at IS NULL`,
        [input.instanceId, input.environmentId, input.executionId, input.lineageSha256, approval])
        requireState(result.rowCount === 1, 'FAILED_TENANT_RETIREMENT_FINAL_WRITE')
      })
    },
  }
}

export function nativeFailedTenantRetirementDatabase(target, host) {
  const { connect, catalog, removeDatabase } = nativeTenantRetirementDatabase(target, host, { partial: true })
  return { catalog, removeDatabase, ...createFailedTenantRetirementDatabase(connect) }
}
