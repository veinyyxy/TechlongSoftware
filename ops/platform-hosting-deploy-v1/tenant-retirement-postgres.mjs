import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { readRdsControlDatabaseTarget, rdsControlPoolOptions } from '../../db/postgres-rds.ts'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { checkRdsCaBytes } from '../platform-hosting-v1/rds-ca.mjs'
import { requireState } from './permanent-cli.mjs'

const database = 'techlong_control'
const admin = 'techlongadmin'
const ident = name => `"${name.replaceAll('"', '""')}"`
const nowMs = '(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint'

const controlSql = `SELECT a.id AS "instanceId", a.status, a.workspace_id AS "workspaceId", a.provisioning_source AS "source",
  d.id AS "deploymentId", d.outputs::jsonb->>'stackId' AS "workloadId", d.artifact_ref AS image,
  e.id AS "environmentId", e.policy::jsonb->'firstOpenEnvironment' AS environment,
  x.id AS "executionId", x.environment_binding_sha256 AS "environmentBindingSha256", r.resource_binding AS binding,
  r.resource_binding_sha256 AS "bindingSha256",
  ri.approval_sha256 AS approval, (ri.completed_at IS NOT NULL) AS completed,
  (r.environment_id=e.id AND x.environment_id=e.id AND x.environment_binding_sha256 IS NOT NULL AND
    j.status='succeeded' AND j.attempts=j.max_attempts AND j.max_attempts BETWEEN 1 AND 20
    AND x.dispatch_kind='web_child' AND x.dispatch_outcome='acknowledged' AND
    x.dispatch_child_exit_at IS NOT NULL AND i.component='tenant_api' AND i.active_request_id IS NULL AND i.revision=0 AND
    i.binding->>'stackId'=d.outputs::jsonb->>'stackId' AND i.current_release_id=x.release_id AND
    NOT EXISTS (SELECT FROM public.deployment_jobs q JOIN public.app_instance_deployments other ON other.id=q.deployment_id
      WHERE other.app_instance_id=a.id AND q.status IN ('pending','running','retry_wait'))) AS eligible
  FROM public.app_instances a
  JOIN public.app_instance_deployments d ON d.app_instance_id=a.id AND d.status='ready'
  JOIN public.deployment_environments e ON e.id=d.environment_id AND e.status='active'
  JOIN public.deployment_jobs j ON j.deployment_id=d.id
  JOIN public.first_open_executions x ON x.job_id=j.id AND x.binding_version='lifecycle/v1' AND x.superseded_at IS NULL
  JOIN public.deployment_first_open_resource_bindings r ON r.execution_id=x.id
  JOIN deployment_release.instance_state i ON i.instance_id=a.id
  LEFT JOIN public.deployment_tenant_retirements ri ON ri.instance_id=a.id
  WHERE a.id=$1 AND e.id=$2`

export function nativeTenantRetirementDatabase(target, host, { partial = false } = {}) {
  const { region } = target.scope
  const connection = readRdsControlDatabaseTarget({ AWS_REGION: region, TECHLONG_SAAS_CONTROL_RDS_HOST: host,
    TECHLONG_SAAS_CONTROL_RDS_DATABASE: database, TECHLONG_SAAS_CONTROL_RDS_URL: process.env.TECHLONG_PLATFORM_CONTROL_ADMIN_RDS_URL })
  requireState(connection.user === admin && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TENANT_RETIREMENT_DATABASE_LOGIN')

  async function connect(work, access = 'write') {
    const ca = await readFile(process.env.TECHLONG_PLATFORM_RDS_CA_FILE, 'utf8')
    checkRdsCaBytes(ca, { region, expectedSha256: target.rds.ca.sha256 })
    const { Client } = createRequire(import.meta.url)('pg')
    const client = new Client({ ...rdsControlPoolOptions(connection, ca), application_name: 'techlong-tenant-retirement',
      query_timeout: 16000, statement_timeout: 15000, lock_timeout: 2500, idle_in_transaction_session_timeout: 15000,
      options: '-c search_path=pg_catalog,public' })
    try {
      await client.connect()
      if (access === 'read') await client.query('BEGIN READ ONLY')
      const { rows: [session] } = await client.query(`SELECT current_database() AS database, session_user AS login,
        current_user AS role, current_setting('server_version_num') AS version, current_setting('transaction_read_only') AS readonly,
        pg_is_in_recovery() AS recovery, inet_server_port() AS port,
        (inet_server_addr() <<= '10.0.0.0/8'::cidr OR inet_server_addr() <<= '172.16.0.0/12'::cidr OR
          inet_server_addr() <<= '192.168.0.0/16'::cidr) AS private,
        (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,
        pg_has_role(current_user,'pg_read_all_stats','USAGE') AS sessions_visible`)
      requireState(session?.database === database && session.login === admin && session.role === admin && session.version === '160014' &&
        session.port === 5432 && session.recovery === false && session.tls === true && session.private === true && session.sessions_visible === true &&
        session.readonly === (access === 'read' ? 'on' : 'off'), 'TENANT_RETIREMENT_DATABASE_IDENTITY')
      return await work(client)
    } finally {
      await client.end().catch(() => {})
    }
  }

  async function control(client, { instanceId, environmentId }) {
    const { rows } = await client.query(controlSql, [instanceId, environmentId])
    requireState(rows.length === 1, 'TENANT_RETIREMENT_CONTROL_BINDING')
    return rows[0]
  }

  async function catalog(client, identity) {
    const { rows: db } = await client.query(`SELECT d.datname AS name, d.oid::text, d.datdba::text AS "ownerOid", d.datallowconn AS open,
      shobj_description(d.oid,'pg_database') AS comment,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datid=d.oid) AS clients,
      pg_has_role(current_user,d.datdba,'SET') AS "canSetOwner"
      FROM pg_database d WHERE d.datname=$1`, [identity.name])
    const { rows: roles } = await client.query(`SELECT r.rolname AS name, r.oid::text, shobj_description(r.oid,'pg_authid') AS comment,
      (SELECT count(*)::int FROM pg_stat_activity WHERE usename=r.rolname) AS clients,
      (actor.rolsuper OR (actor.rolcreaterole AND EXISTS (SELECT FROM pg_auth_members m
        WHERE m.roleid=r.oid AND m.member=actor.oid AND m.admin_option))) AS manageable${partial ? `,
      r.rolcanlogin AS login, NOT (r.rolsuper OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member=r.oid) AS restricted` : ''}
      FROM pg_roles r CROSS JOIN pg_roles actor WHERE actor.rolname=current_user AND r.rolname::text=ANY($1::text[]) ORDER BY r.rolname`, [identity.roles])
    return { database: db[0] ?? null, roles }
  }

  return {
    ...(partial && { connect }),
    control: input => connect(client => control(client, input), 'read'),
    catalog: input => connect(client => catalog(client, input), 'read'),
    fence(input, approval) {
      return connect(async client => {
        await client.query('BEGIN')
        const { rows } = await client.query(`SELECT a.id FROM public.app_instances a
          JOIN deployment_release.instance_state i ON i.instance_id=a.id WHERE a.id=$1 FOR UPDATE OF a,i`, [input.instanceId])
        requireState(rows.length === 1, 'TENANT_RETIREMENT_CONTROL_FENCE')
        const row = await control(client, input)
        requireState(row.eligible && row.status === 'active' && !row.approval && row.executionId === input.executionId &&
          row.environmentBindingSha256 === input.environmentBindingSha256 && hash(row.environment) === input.environmentBindingSha256 &&
          row.bindingSha256 === input.bindingSha256 && hash(row.binding) === input.bindingSha256 && row.workloadId === input.workloadId,
        'TENANT_RETIREMENT_CONTROL_FENCE')
        await client.query(`UPDATE public.app_instances SET status='suspended', suspended_at=${nowMs}, updated_at=${nowMs} WHERE id=$1`, [input.instanceId])
        await client.query(`INSERT INTO public.deployment_tenant_retirements
          (instance_id,environment_id,execution_id,binding_sha256,approval_sha256,fenced_at) VALUES ($1,$2,$3,$4,$5,${nowMs})`,
        [input.instanceId, input.environmentId, input.executionId, input.bindingSha256, approval])
        await client.query('COMMIT')
      })
    },
    async removeDatabase(identity, approved, check, action) {
      return connect(async client => {
        if (partial) {
          requireState(/^tenant_[a-f0-9]{16}_db$/.test(identity.name) && identity.owner === identity.name.slice(0, -2) + 'owner',
            'FAILED_TENANT_RETIREMENT_DATABASE_SCOPE')
          const { rows: [held] } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
            ['techlong-first-open:' + identity.name])
          requireState(held?.locked === true, 'FAILED_TENANT_RETIREMENT_DATABASE_NAMESPACE_BUSY')
        }
        const before = await catalog(client, identity)
        check(before, approved)
        const { database: observed, roles } = before
        if (action === 'close' || action === 'drop') {
          requireState(observed?.canSetOwner === true, 'TENANT_RETIREMENT_OWNER_ROLE_PERMISSION')
          await client.query(`SET ROLE ${ident(identity.owner)}`)
          await client.query(action === 'close' ? `ALTER DATABASE ${ident(identity.name)} ALLOW_CONNECTIONS false` :
            `DROP DATABASE ${ident(identity.name)}`)
        } else {
          requireState(roles.some(row => row.name === action) && identity.roles.includes(action) && !observed,
            'TENANT_RETIREMENT_DATABASE_ROLE_SCOPE')
          await client.query(`DROP ROLE ${ident(action)}`)
        }
      })
    },
    finish(input, approval) {
      return connect(async client => {
        const result = await client.query(`UPDATE public.deployment_tenant_retirements SET completed_at=${nowMs}
          WHERE instance_id=$1 AND execution_id=$2 AND binding_sha256=$3 AND approval_sha256=$4 AND completed_at IS NULL`,
        [input.instanceId, input.executionId, input.bindingSha256, approval])
        requireState(result.rowCount === 1, 'TENANT_RETIREMENT_FINAL_WRITE')
      })
    },
  }
}
