import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { readRdsControlDatabaseTarget } from '../../db/postgres-rds.ts'
import { checkRdsCaBytes } from '../platform-hosting-v1/rds-ca.mjs'
import { validateControlReceiptTarget } from './permanent-acceptance.mjs'
import { readPermanentTarget } from './permanent-target.mjs'
import { describePlatformError, errorCode, isEntryPoint, readPlatformJson, requireState, writeNew } from './permanent-cli.mjs'
import { annotateDatabaseError, checkImportClientTls, databaseFailure, openImportPgClient } from './control-import-connection.mjs'
import { catalogReuseReason, defaultCatalogReuse, historicalExclusion, importPolicyRevision, isDefaultCatalogId, readImportAcceptance } from './control-import-policy.mjs'

const schema = 'techlong/control-test-data-import/v1'
const digest = /^[a-f0-9]{64}$/
const timestamps = ['created_at','updated_at']
const sourceColumns = (fields, extra = {}) => Object.fromEntries([...fields, ...timestamps].map(name => [name, extra[name] ?? q(name)]))
const q = name => '"' + name + '"'
const table = name => 'public.' + q(name)
const bigintFields = new Set([...timestamps, 'joined_at','current_period_start','current_period_end','paid_at','expires_at','completed_at'])
const project = (name, expression = q(name)) => bigintFields.has(name) ? `${expression}::text AS ${q(name)}` : `${expression} AS ${q(name)}`
const fields = (names, extra) => sourceColumns(names.split(' '), extra)
// The projection follows the reviewed control-data import. It carries business
// relationships but strips credentials, payment integration data and open work.
const projection = {
  users: fields('id email name status is_platform_admin', { is_platform_admin: '0' }),
  products: fields('id name slug description status', { status: "'inactive'" }),
  app_instance_templates: fields('id product_id name description status'),
  app_instance_template_versions: fields('id template_id version configuration_schema default_configuration deployment_driver deployment_workflow_version status', {
    configuration_schema: `'${JSON.stringify({ fields: [] })}'`, default_configuration: "'{}'", deployment_driver: "'manual'", deployment_workflow_version: "'v1'",
  }),
  plans: fields('id product_id template_version_id name description price_amount currency billing_interval status features limits template_configuration deployment_profile_key', {
    status: "'inactive'", features: "'[]'", limits: "'{}'", template_configuration: "'{}'",
  }),
  workspaces: fields('id name owner_id status contact_name contact_email plan_id subscription_status app_instance_status', { app_instance_status: "'not_provisioned'" }),
  workspace_members: Object.fromEntries('id workspace_id user_id role joined_at'.split(' ').map(name => [name, q(name)])),
  subscriptions: fields('id workspace_id product_id plan_id template_version_id instance_configuration status current_period_start current_period_end cancel_at_period_end creation_source created_by_user_id deployment_profile_key', {
    instance_configuration: "'{}'",
  }),
  payment_records: fields('id workspace_id subscription_id amount currency status paid_at payment_method provider provider_payment_id provider_event_id reference note failure_reason recorded_by_user_id', {
    payment_method: "'manual'", provider: "'manual'", provider_payment_id: 'NULL', provider_event_id: 'NULL', reference: 'NULL', note: 'NULL', failure_reason: 'NULL',
  }),
  subscription_purchase_orders: fields('id workspace_id product_id plan_id template_version_id subscription_id renewal_subscription_id payment_record_id order_type configuration_snapshot amount currency billing_interval status provider provider_session_id provider_payment_id checkout_url failure_reason created_by_user_id expires_at completed_at deployment_profile_key', {
    configuration_snapshot: "'{}'", provider: "'manual'", provider_session_id: 'NULL', provider_payment_id: 'NULL', checkout_url: 'NULL', failure_reason: 'NULL',
  }),
}
const tables = Object.entries(projection)
const maxRowsPerTable = 5_000
const batch = 200
const fieldsFor = name => Object.keys(projection[name])
const scopeCheck = 'CONTROL_IMPORT_TARGET_BINDING'

export function sourceConnection(value) {
  try {
    const url = new URL(value)
    const host = url.hostname, port = Number(url.port || 5432)
    const user = decodeURIComponent(url.username), password = decodeURIComponent(url.password)
    const database = decodeURIComponent(url.pathname.slice(1))
    requireState(['postgres:', 'postgresql:'].includes(url.protocol) && /^[a-z0-9.-]+$/.test(host) &&
      Number.isInteger(port) && port > 0 && port <= 65535 && /^[a-zA-Z0-9_.-]+$/.test(database) && user && password && !url.hash,
    'CONTROL_IMPORT_SOURCE_URL')
    requireState([...url.searchParams.keys()].every(key => ['sslmode','channel_binding'].includes(key)) &&
      (!url.searchParams.has('sslmode') || ['require','verify-full'].includes(url.searchParams.get('sslmode'))) &&
      (!url.searchParams.has('channel_binding') || url.searchParams.get('channel_binding') === 'require'), 'CONTROL_IMPORT_SOURCE_URL')
    return { host, port, user, password, database, enableChannelBinding: url.searchParams.has('channel_binding') }
  } catch { throw Error('CONTROL_IMPORT_SOURCE_URL') }
}

function location({ host, port, database, user }) { return { host, port, database, user } }

async function withDatabase(connect, binding, { side, phase, readOnly }, run, commit) {
  const diagnostic = { side, phase, clientEncrypted: null, certificateAuthorized: null, serverIdentityVerified: null,
    databaseBackendTlsObserved: null, databaseMatches: null, loginMatches: null, databaseOidMatches: null, readOnlyMatches: null }
  let client, begun = false
  try {
    client = await connect(binding)
    checkImportClientTls(client, binding.host, diagnostic)
    await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
    begun = true
    await client.query("SET LOCAL search_path = pg_catalog, public; SET LOCAL row_security = off; SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s'")
    const result = await run(client, diagnostic)
    if (readOnly) await client.query('ROLLBACK')
    else {
      commit.attempted = true
      await client.query('COMMIT')
      commit.confirmed = true
    }
    return result
  } catch (error) {
    if (begun && !commit?.attempted) {
      try { await client.query('ROLLBACK'); if (!readOnly) error.rollbackConfirmed = true } catch { /* connection loss is not a receipt */ }
    }
    throw annotateDatabaseError(error, diagnostic)
  } finally { if (client) await client.end().catch(() => {}) }
}

async function identity(client, binding, readOnly, diagnostic, expectedOid) {
  const { rows } = await client.query(`SELECT current_database() AS database, current_user AS login,
    (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS oid,
    current_setting('server_version_num')::int AS version, current_setting('transaction_read_only')::boolean AS read_only,
    pg_is_in_recovery() AS in_recovery, EXISTS (SELECT FROM pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl) AS tls`)
  const row = rows[0]
  diagnostic.identityRowsValid = rows.length === 1
  diagnostic.databaseMatches = row?.database === binding.database
  diagnostic.loginMatches = row?.login === binding.user
  diagnostic.databaseOidMatches = /^[1-9]\d*$/.test(row?.oid ?? '') && (expectedOid === undefined || row.oid === expectedOid)
  diagnostic.databaseOidPinned = expectedOid !== undefined
  diagnostic.readOnlyMatches = row?.read_only === readOnly
  diagnostic.databaseBackendTlsObserved = typeof row?.tls === 'boolean' ? row.tls : null
  const failed = [
    ['IDENTITY_ROWS', diagnostic.identityRowsValid], ['DATABASE_NAME', diagnostic.databaseMatches], ['LOGIN', diagnostic.loginMatches],
    ['DATABASE_OID', diagnostic.databaseOidMatches], ['TRANSACTION_READ_ONLY', diagnostic.readOnlyMatches],
    ['BACKEND_TLS', diagnostic.side === 'Neon' ? diagnostic.databaseBackendTlsObserved !== null : diagnostic.databaseBackendTlsObserved === true],
  ].filter(([, valid]) => !valid).map(([name]) => name)
  if (failed.length) throw databaseFailure('CONTROL_IMPORT_' + diagnostic.side.toUpperCase() + '_' + failed[0], { ...diagnostic, failed })
  return row
}

const protectedTables = new Set((`user_credentials auth_sessions auth_invitations schema_migrations payment_webhook_events payment_checkout_sessions
app_instances workspace_product_entitlements app_instance_deployments deployment_jobs deployment_step_runs deployment_environments deployment_environment_bindings
deployment_tenant_resources deployment_tenant_resource_events deployment_cleanup_schedules deployment_environment_capacity_reservations
deployment_tenant_external_operations deployment_tenant_external_operation_events deployment_tenant_cleanup_runs deployment_tenant_cleanup_phases
deployment_tenant_cleanup_events deployment_plan_only_isolations deployment_plan_only_isolation_fences deployment_failed_cell_birth_fences_v1
deployment_failed_tenant_retirements deployment_first_open_resource_bindings deployment_tenant_payment_bindings deployment_tenant_retirements
first_open_executions first_open_execution_events shared_cell_author_compensation_operations shared_cell_author_compensation_events
shared_cell_author_compensation_phase_attempts shared_cell_author_compensation_review_windows shared_cell_author_compensation_lifecycle_actions`).split(/\s+/).map(name => 'public.' + name))
for (const name of ['releases','requests','instance_state']) protectedTables.add('deployment_release.' + name)
const knownTriggers = new Map([
  ['app_instance_template_versions', new Set(['template_versions_published_immutable_update','template_versions_published_immutable_delete'])],
  ['plans', new Set(['plans_relationships_insert','plans_relationships_update'])],
  ['subscriptions', new Set(['subscriptions_relationships_insert','subscriptions_relationships_update'])],
])
const triggerFunctions = { app_instance_template_versions:'enforce_template_version_immutability',
  plans:'enforce_plan_relationships', subscriptions:'enforce_subscription_relationships' }
let triggerBodies
function expectedTriggerBodies() {
  triggerBodies ??= readFile(new URL('../../db/postgres-schema.sql',import.meta.url),'utf8').then(sql =>
    Object.fromEntries(Object.values(triggerFunctions).map(name => {
      const body = new RegExp(`CREATE OR REPLACE FUNCTION ${name}\\(\\)\\s+RETURNS trigger\\s+LANGUAGE plpgsql\\s+AS \\$\\$([\\s\\S]+?)\\$\\$;`).exec(sql)?.[1]
      requireState(body,'CONTROL_IMPORT_TRIGGER_BASELINE_MISSING')
      return [name, body.replaceAll('\r\n','\n').trim()]
    })))
  return triggerBodies
}
const importPolicies = {
  credentials: '留在源库：密码、管理员角色、会话和邀请。已导入用户为普通用户。',
  billing: '保留账务和历史状态，清除支付方引用及支付链接；未终结订单转为已取消，产品和套餐停用。',
  workloads: '保留目标原状：租户实例、资源、任务、支付结账或 Webhook 事件、发布、环境和迁移账本。',
  configuration: '模板、订阅及订单的运行配置及部署引用换成空配置或手动部署，避免携带源密钥与外部调用。',
  defaults: '逐项核对初始化产品、模板及已发布版本。完全匹配默认关系时保留 RDS 已有状态、配置和时间戳。',
  history: '仅排除经确认的旧部署控制和 T4.1 隔离演练表，逐表统计行数。',
  unknown: '发现未知业务表、字段、导入表触发器或目标结构差异时暂停整批，须先决定映射。',
}

async function databaseCatalog(client, target = false) {
  const { rows } = await client.query(`SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind, c.relhasrules AS rules, ARRAY(SELECT a.attname::text
    FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND NOT c.relispartition
    AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema' ORDER BY n.nspname,c.relname`)
  const { rows: dependencies } = await client.query(`SELECT sn.nspname AS schema,s.relname AS name,tn.nspname AS ref_schema,t.relname AS ref_name
    FROM pg_constraint f JOIN pg_class s ON s.oid=f.conrelid JOIN pg_class t ON t.oid=f.confrelid
    JOIN pg_namespace sn ON sn.oid=s.relnamespace JOIN pg_namespace tn ON tn.oid=t.relnamespace
    WHERE f.contype='f' AND sn.nspname NOT LIKE 'pg\\_%' ORDER BY sn.nspname,s.relname,tn.nspname,t.relname`)
  const result = {}
  const blockers = []
  for (const { schema: ns, name, columns, kind, rules } of rows) {
    const key = `${ns}.${name}`
    const included = ns === 'public' && Object.hasOwn(projection, name)
    const exclusion = !target && historicalExclusion(ns, name)
    const mode = included ? 'import' : exclusion ? 'excluded' : protectedTables.has(key) ? 'protected' : 'review'
    const qualified = [ns,name].map(value => '"' + value.replaceAll('"','""') + '"').join('.')
    const count = (await client.query(`SELECT count(*)::text AS count FROM ${qualified}`)).rows[0]?.count
    requireState(typeof count === 'string' && /^\d+$/.test(count) && Number.isSafeInteger(Number(count)), 'CONTROL_IMPORT_INVENTORY_COUNT')
    result[key] = { mode, count: Number(count), columns, kind, rules, ...(exclusion && { exclusion }) }
    if (!target && mode === 'review') blockers.push({ table: key, reason: 'UNKNOWN_TABLE' })
    if (included) {
      const needed = fieldsFor(name).filter(column => (target || projection[name][column] === q(column)) && !columns.includes(column))
      const extra = columns.filter(column => !fieldsFor(name).includes(column))
      if (needed.length || extra.length) blockers.push({ table: key, reason: 'COLUMN_MAPPING_REQUIRED', missing: needed, unclassified: extra })
      if (target && (rules || kind !== 'r')) blockers.push({ table:key,reason:'UNREVIEWED_TABLE_WRITE_BEHAVIOR' })
    }
  }
  let triggerSha256
  if (target) {
    const { rows: observed } = await client.query(`SELECT c.relname AS name,t.tgname AS trigger,p.proname AS procedure,
      n.nspname AS proc_schema, t.tgenabled AS enabled,p.prosrc AS body,p.prosecdef AS security_definer,
      p.proconfig AS settings,l.lanname AS language,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t
      JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace ns ON ns.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
      JOIN pg_language l ON l.oid=p.prolang JOIN pg_namespace n ON n.oid=p.pronamespace WHERE NOT t.tgisinternal AND ns.nspname='public'
      AND c.relname=ANY($1::text[]) ORDER BY c.relname,t.tgname`, [tables.map(([name]) => name)])
    const expected = await expectedTriggerBodies()
    for (const row of observed) {
      const proc = triggerFunctions[row.name]
      if (!knownTriggers.get(row.name)?.has(row.trigger) || row.procedure !== proc || row.proc_schema !== 'public' || row.enabled !== 'O' ||
          row.language !== 'plpgsql' || row.security_definer !== false || row.settings !== null ||
          row.body?.replaceAll('\r\n','\n').trim() !== expected[proc])
        blockers.push({ table: 'public.' + row.name, reason: 'UNREVIEWED_TRIGGER', trigger: row.trigger })
    }
    triggerSha256 = hash(observed)
  }
  return { tables: result, dependencies, blockers, triggerSha256 }
}

async function readSource(connect, source, inventory, expectedOid) {
  const side = source.host.endsWith('.neon.tech') ? 'Neon' : 'SOURCE'
  return withDatabase(connect, source, { side, phase: 'SOURCE_SNAPSHOT', readOnly: true }, async (client, diagnostic) => {
    const sourceIdentity = await identity(client, source, true, diagnostic, expectedOid)
    const catalog = inventory ? await databaseCatalog(client) : null
    const snapshot = {}
    for (const [name, columns] of tables) {
      if (inventory && (!catalog.tables['public.' + name] || catalog.blockers.some(row => row.table === 'public.' + name))) {
        snapshot[name] = []
        continue
      }
      const fields = Object.entries(columns).map(([key, expression]) => project(key, inventory && name === 'subscription_purchase_orders' && key === 'status' ?
        "CASE WHEN status IN ('paid','failed','canceled','expired') THEN status ELSE 'canceled' END" : expression)).join(', ')
      if (inventory) {
        const all = []
        let after = null
        for (;;) {
          const { rows } = await client.query(`SELECT ${fields} FROM ${table(name)} WHERE ($1::text IS NULL OR id COLLATE "C" > $1::text COLLATE "C") ORDER BY id COLLATE "C" LIMIT $2`, [after, 1000])
          requireState(rows.length <= 1000 && rows.every(row => typeof row.id === 'string' && row.id) && (!rows.length || rows.at(-1).id !== after),
            'CONTROL_IMPORT_SOURCE_ROWS_' + name)
          all.push(...rows)
          if (rows.length < 1000) break
          after = rows.at(-1).id
        }
        requireState(all.length === catalog.tables['public.' + name].count, 'CONTROL_IMPORT_INVENTORY_COUNT')
        snapshot[name] = all
        continue
      }
      const closedOrders = name === 'subscription_purchase_orders' ? ' WHERE status IN (\'paid\', \'failed\', \'canceled\', \'expired\')' : ''
      const { rows } = await client.query(`SELECT ${fields} FROM ${table(name)}${closedOrders} ORDER BY id COLLATE "C" LIMIT $1`, [maxRowsPerTable + 1])
      requireState(rows.length <= maxRowsPerTable && rows.every(row => typeof row.id === 'string' && row.id), 'CONTROL_IMPORT_SOURCE_ROWS_' + name)
      snapshot[name] = rows
    }
    return { snapshot, catalog, connection: diagnostic, binding: { ...location(source), oid: sourceIdentity.oid, version: sourceIdentity.version } }
  })
}

async function readTarget(client, target, readiness, snapshot, readOnly, inventory, diagnostic) {
  const actual = await identity(client, target, readOnly, diagnostic, readiness.migrationBinding.databaseOid)
  const version = readiness.instance.engineVersion.split('.').map(Number)
  diagnostic.writerEndpoint = actual.in_recovery === false
  diagnostic.versionMatches = actual.version === version[0] * 10000 + version[1]
  if (!diagnostic.writerEndpoint || !diagnostic.versionMatches) throw databaseFailure('CONTROL_IMPORT_RDS_INSTANCE_VERSION', diagnostic)
  const { rows: ledger } = await client.query('SELECT filename, checksum FROM public.schema_migrations ORDER BY filename COLLATE "C"')
  diagnostic.migrationMatches = ledger.some(row => hash([row.filename, row.checksum]) === hash(readiness.migration.migration))
  if (!diagnostic.migrationMatches) throw databaseFailure('CONTROL_IMPORT_RDS_MIGRATION_LEDGER', diagnostic)
  const catalog = inventory ? await databaseCatalog(client, true) : null
  const existing = {}
  const missing = {}
  const report = {}
  const acceptance = inventory ? await readImportAcceptance(client, readiness.record) : null
  for (const [name] of tables) {
    const rows = snapshot[name]
    const known = []
    if (!catalog || catalog.tables['public.' + name] && !catalog.blockers.some(row => row.table === 'public.' + name && row.reason === 'COLUMN_MAPPING_REQUIRED')) {
      for (let i = 0; i < rows.length; i += 1000) known.push(...(await client.query(
        `SELECT ${fieldsFor(name).map(key => project(key)).join(', ')} FROM ${table(name)} WHERE id = ANY($1::text[]) ORDER BY id COLLATE "C"`,
        [rows.slice(i,i+1000).map(row => row.id)])).rows)
    }
    existing[name] = known
  }
  const reused = inventory ? defaultCatalogReuse(snapshot, existing) : {}
  for (const [name] of tables) {
    const rows = snapshot[name]
    const known = existing[name]
    const byId = new Map(known.map(row => [row.id, row]))
    const fixtureIds = new Set(acceptance?.ids[name])
    const unrecognized = rows.filter(row => byId.has(row.id) && row.id !== reused[name]?.id && (fixtureIds.has(row.id) ||
      inventory && isDefaultCatalogId(name,row.id) || hash(byId.get(row.id)) !== hash(row)))
    if (!inventory) requireState(!unrecognized.length, 'CONTROL_IMPORT_TARGET_ROW_CONFLICT_' + name)
    missing[name] = rows.filter(row => !byId.has(row.id))
    const naturalKeys = catalog?.tables['public.' + name] && !catalog.blockers.some(row => row.table === 'public.' + name && row.reason === 'COLUMN_MAPPING_REQUIRED') ?
      await naturalKeyConflicts(client, name, missing[name]) : new Set()
    const reusedRows = Number(Boolean(reused[name]))
    report[name] = { importRows: rows.length, existingRows: known.length, insertRows: missing[name].length,
      ...(inventory && { reusedRows, ...(reusedRows && {reuseReason:catalogReuseReason}),
        duplicateRows: known.length - unrecognized.length - reusedRows, conflictRows: unrecognized.length + naturalKeys.size,
        insertRows: missing[name].length - naturalKeys.size }) }
  }
  return { missing, reused, report, catalog, connection: diagnostic,
    ...(inventory && { acceptanceSha256:acceptance.sha256,
      reusedSha256:Object.fromEntries(Object.entries(reused).map(([name,row])=>[name,hash(row)])) }),
    binding: { ...location(target), oid: actual.oid, version: actual.version, ledgerSha256: hash(ledger) }, existingSha256: hash(existing) }
}

const uniqueKeys = { users: ['email'], products: ['slug'], app_instance_templates: ['product_id','name'],
  app_instance_template_versions: ['template_id','version'], plans: ['product_id','name'], workspace_members: ['workspace_id','user_id'],
  subscriptions: ['workspace_id','product_id'], subscription_purchase_orders: ['subscription_id'] }
async function naturalKeyConflicts(client, name, incoming) {
  const conflicts = new Set()
  const keys = uniqueKeys[name]
  if (!keys || !incoming.length) return conflicts
  const conditions = keys.map(key => `t.${q(key)}::text = (i.payload->>'${key}')`).join(' AND ')
  const active = name === 'subscriptions' ? ` AND t.status IN ('manual_pending','active','past_due','paused') AND (i.payload->>'status') IN ('manual_pending','active','past_due','paused')` : ''
  for (let i = 0; i < incoming.length; i += batch) {
    const values = incoming.slice(i,i+batch).map(row => Object.fromEntries(['id','status',...keys].map(key => [key,row[key]])))
    const { rows } = await client.query(`SELECT DISTINCT i.payload->>'id' AS id FROM jsonb_array_elements($1::jsonb) i(payload)
      JOIN ${table(name)} t ON ${conditions}${active} WHERE t.id <> (i.payload->>'id')`, [JSON.stringify(values)])
    for (const { id } of rows) conflicts.add(id)
  }
  return conflicts
}

function inventoryReport(source, target, report) {
  const keys = [...new Set([...Object.keys(source.tables), ...Object.keys(target.tables)])].sort()
  const blockers = [...source.blockers,...target.blockers]
  const detailed = {}
  const excludedTables = []
  const totals = { sourceRows:0, insertRows:0, reusedRows:0, duplicateRows:0, conflictRows:0 }
  for (const key of keys) {
    const s = source.tables[key], t = target.tables[key]
    const stats = key.startsWith('public.') ? report[key.slice('public.'.length)] : undefined
    if (s?.mode === 'excluded') excludedTables.push({ table:key, sourceRows:s.count, reason:s.exclusion })
    let reason = !s ? 'TARGET_ONLY_RETAINED' : s.mode === 'protected' ? 'PROTECTED_OPERATIONAL_DATA' :
      s.mode === 'review' ? 'UNKNOWN_TABLE' : s.exclusion ?? (!t ? 'TARGET_TABLE_MISSING' : undefined)
    if (reason === 'TARGET_TABLE_MISSING') blockers.push({ table: key, reason })
    if (!reason && stats.conflictRows) blockers.push({ table: key, reason: 'TARGET_ROWS_CONFLICT', rows: stats.conflictRows })
    reason ??= blockers.find(row => row.table === key && row.reason !== 'TARGET_ROWS_CONFLICT')?.reason
    detailed[key] = { sourceRows: s?.count ?? 0, targetRows: t?.count ?? 0, insertRows: reason ? 0 : stats.insertRows,
      reusedRows:stats?.reusedRows ?? 0, duplicateRows: stats?.duplicateRows ?? 0, conflictRows: stats?.conflictRows ?? 0,
      ...(stats?.reuseReason && {reuseReason:stats.reuseReason}), ...(reason && { reason }) }
    if (s?.mode === 'import') for (const metric of Object.keys(totals)) totals[metric] += detailed[key][metric]
  }
  return { ...totals, excludedTables, excludedTableCount:excludedTables.length,
    tables: detailed, dependencies: source.dependencies, blockers, specialData: importPolicies }
}

const inventorySummary = ({ sourceRows,insertRows,reusedRows,duplicateRows,conflictRows,excludedTables,excludedTableCount,blockers }) =>
  ({ sourceRows,insertRows,reusedRows,duplicateRows,conflictRows,excludedTables,excludedTableCount,blockers })

function catalogShape(catalog) {
  return { tables: Object.fromEntries(Object.entries(catalog.tables).map(([key,{mode,columns,kind,rules}]) => [key,{mode,columns,kind,rules}])),
    dependencies: catalog.dependencies, triggerSha256: catalog.triggerSha256 }
}

// Retain the former import's catalog compatibility inside the same transaction.
// Only rows inserted by this transaction may temporarily change state.
async function insertRows(client, snapshot, missing, reused) {
  const newTemplates = new Set(missing.app_instance_templates.map(row => row.id))
  const newVersions = new Set(missing.app_instance_template_versions.map(row => row.id))
  const templates = new Map(snapshot.app_instance_templates.map(row => [row.id, row]))
  const versions = new Map(snapshot.app_instance_template_versions.map(row => [row.id, row]))
  if (reused.app_instance_templates) templates.set(reused.app_instance_templates.id,reused.app_instance_templates)
  if (reused.app_instance_template_versions) versions.set(reused.app_instance_template_versions.id,reused.app_instance_template_versions)
  const inactive = new Set(), archived = new Set()
  for (const plan of missing.plans) {
    const version = versions.get(plan.template_version_id)
    const template = templates.get(version?.template_id)
    requireState(template?.product_id === plan.product_id && ['published','archived'].includes(version?.status) &&
      ['active','inactive'].includes(template?.status), 'CONTROL_IMPORT_CATALOG_RELATIONSHIP')
    if (template.status === 'inactive') {
      requireState(newTemplates.has(template.id), 'CONTROL_IMPORT_EXISTING_TEMPLATE_INACTIVE')
      inactive.add(template.id)
    }
    if (version.status === 'archived') {
      requireState(newVersions.has(version.id), 'CONTROL_IMPORT_EXISTING_VERSION_ARCHIVED')
      archived.add(version.id)
    }
  }
  const staged = { app_instance_templates: [inactive,'active','inactive'], app_instance_template_versions: [archived,'published','archived'] }
  for (const [name] of tables) {
    const columns = fieldsFor(name)
    const rows = missing[name]
    for (let i = 0; i < rows.length; i += batch) {
      const values = []
      const tuples = rows.slice(i, i + batch).map(row => '(' + columns.map(col => {
        const state = staged[name]
        values.push(col === 'status' && state?.[0].has(row.id) ? state[1] : row[col])
        return '$' + values.length
      }).join(', ') + ')')
      const result = await client.query(`INSERT INTO ${table(name)} (${columns.map(q).join(', ')}) VALUES ${tuples.join(', ')}`, values)
      requireState(result.rowCount === tuples.length, 'CONTROL_IMPORT_INSERT_COUNT_' + name)
    }
  }
  for (const [name, [ids, temporary, original]] of Object.entries(staged)) {
    if (!ids.size) continue
    const result = await client.query(`UPDATE ${table(name)} SET status = $1 WHERE id = ANY($2::text[]) AND status = $3`, [original,[...ids],temporary])
    requireState(result.rowCount === ids.size, 'CONTROL_IMPORT_CATALOG_RESTORE')
  }
}

export async function runControlTestDataImport({ source, target, readiness, approved, approval, connect, inventory = false,
  verifyOnly = false, beforeWrite = async () => {} }) {
  requireState(source.host !== target.host || source.database !== target.database || source.port !== target.port, 'CONTROL_IMPORT_SOURCE_EQUALS_TARGET')
  if (approved) requireState(approved.schema === schema && hash(approved) === approval &&
    [source, target].every((binding, i) => Object.entries(location(binding)).every(([key, value]) =>
      approved[i ? 'target' : 'source']?.[key] === value)) && approved.readinessSha256 === hash(readiness), 'CONTROL_IMPORT_APPROVAL_MISMATCH')
  if (inventory && approved) requireState(approved.policyRevision === importPolicyRevision, 'CONTROL_IMPORT_PREVIEW_POLICY_CHANGED')
  const sourceRead = await readSource(connect, source, inventory, approved?.source.oid)
  const { snapshot } = sourceRead
  const inspect = phase => withDatabase(connect, target, { side: 'RDS', phase, readOnly: true },
    (client, diagnostic) => readTarget(client, target, readiness, snapshot, true, inventory, diagnostic))
  const connections = observation => ({ source: sourceRead.connection, target: observation.connection })
  const sourceSha256 = hash(inventory ? { snapshot, catalog: catalogShape(sourceRead.catalog) } : snapshot)
  if (!approved) {
    const observed = await inspect('TARGET_PREVIEW')
    const plan = { schema, source: sourceRead.binding, target: observed.binding, readinessSha256: hash(readiness),
      sourceSha256, existingSha256: observed.existingSha256, tables: observed.report,
      ...(inventory && { policyRevision:importPolicyRevision, reusedSha256:observed.reusedSha256, acceptanceSha256:observed.acceptanceSha256,
        inventory: inventoryReport(sourceRead.catalog, observed.catalog, observed.report), targetCatalogSha256: hash(catalogShape(observed.catalog)),
        tableSha256: Object.fromEntries(Object.entries(snapshot).map(([name,rows]) => [name,hash(rows)])) }) }
    return { outcome: 'CONTROL_IMPORT_PLAN', approval: hash(plan), plan, connections: connections(observed) }
  }
  if (sourceSha256 !== approved.sourceSha256 || hash(sourceRead.binding) !== hash(approved.source))
    throw databaseFailure('CONTROL_IMPORT_SOURCE_CHANGED', sourceRead.connection)
  const compareTarget = observed => {
    if (hash(observed.binding) !== hash(approved.target)) throw databaseFailure('CONTROL_IMPORT_TARGET_CHANGED', observed.connection)
    if (inventory) requireState(hash(catalogShape(observed.catalog)) === approved.targetCatalogSha256 &&
      !inventoryReport(sourceRead.catalog, observed.catalog, observed.report).blockers.length && !approved.inventory?.blockers.length,
    'CONTROL_IMPORT_TARGET_REVIEW_REQUIRED')
    if (inventory) {
      requireState(hash(observed.reusedSha256) === hash(approved.reusedSha256), 'CONTROL_IMPORT_REUSED_CATALOG_CHANGED')
      requireState(observed.acceptanceSha256 === approved.acceptanceSha256, 'CONTROL_IMPORT_ACCEPTANCE_CHANGED')
    }
  }
  const before = await inspect(verifyOnly ? 'INDEPENDENT_READBACK' : 'TARGET_PREFLIGHT')
  compareTarget(before)
  const complete = observed => Object.values(observed.report).every(item => !item.insertRows && !item.conflictRows)
  const reportEvidence = (observed, verified) => inventory ? { tableSha256:approved.tableSha256,
    ...inventorySummary(inventoryReport(sourceRead.catalog, observed.catalog, observed.report)),
    readback:{ reusedSha256:verified.reusedSha256, acceptanceSha256:verified.acceptanceSha256 } } : {}
  if (complete(before)) return { outcome: verifyOnly ? 'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED' : 'CONTROL_IMPORT_ALREADY_PRESENT',
    approval, tables: before.report, connections: connections(before), ...reportEvidence(before,before) }
  if (verifyOnly) throw databaseFailure('CONTROL_IMPORT_COMMIT_UNCONFIRMED', before.connection)
  requireState(before.existingSha256 === approved.existingSha256 && hash(before.report) === hash(approved.tables), 'CONTROL_IMPORT_TARGET_CHANGED')
  await beforeWrite()
  const commit = { attempted: false, confirmed: false }
  try {
    await withDatabase(connect, target, { side:'RDS', phase:'TARGET_WRITE', readOnly:false }, async (client, diagnostic) => {
      await client.query('LOCK TABLE public.schema_migrations IN SHARE MODE')
      await client.query(`LOCK TABLE ${tables.map(([name]) => table(name)).join(', ')} IN SHARE ROW EXCLUSIVE MODE`)
      const locked = await readTarget(client, target, readiness, snapshot, false, inventory, diagnostic)
      compareTarget(locked)
      requireState(locked.existingSha256 === approved.existingSha256 && hash(locked.report) === hash(approved.tables), 'CONTROL_IMPORT_TARGET_CHANGED')
      await insertRows(client, snapshot, locked.missing, locked.reused)
      const observed = await readTarget(client, target, readiness, snapshot, false, inventory, diagnostic)
      compareTarget(observed)
      requireState(complete(observed), 'CONTROL_IMPORT_WRITE_READBACK_FAILED')
    }, commit)
  } catch (error) { if (!commit.attempted) throw error }
  try {
    const verified = await inspect('INDEPENDENT_READBACK')
    compareTarget(verified)
    requireState(complete(verified), 'CONTROL_IMPORT_COMMIT_UNCONFIRMED')
    return { outcome: 'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED', approval, commitAcknowledged: commit.confirmed, tables: before.report,
      connections: connections(verified), ...reportEvidence(before,verified) }
  } catch (error) { throw databaseFailure('CONTROL_IMPORT_COMMIT_UNCONFIRMED', {
    ...(error.databaseDiagnostic ?? { side:'RDS', phase:'INDEPENDENT_READBACK' }), readbackCode: error.databaseCode ?? errorCode(error),
  }) }
}

export async function importControlTestDataMain(argv, env = process.env, dependencies = {}) {
  if (argv.length === 1 && argv[0] === '--help') return { usage: [
    'npm.cmd run foundation:import-data -- plan --materials <目录> --out <计划.json>',
    'npm.cmd run foundation:import-data -- apply --materials <目录> --plan <计划.json> --approve <摘要>',
  ], environment: ['TECHLONG_CONTROL_IMPORT_SOURCE_URL', 'TECHLONG_CONTROL_IMPORT_TARGET_URL', 'TECHLONG_PLATFORM_RDS_CA_FILE'] }
  const [mode, ...args] = argv
  const { values, tokens } = parseArgs({ args, tokens: true, options: Object.fromEntries(['materials','out','plan','approve'].map(key => [key,{ type: 'string' }])) })
  requireState(tokens.length === Object.keys(values).length && values.materials && (mode === 'plan' && values.out && !values.plan && !values.approve ||
    mode === 'apply' && values.plan && !values.out && digest.test(values.approve ?? '')), 'CONTROL_IMPORT_ARGUMENTS')
  requireState(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'CONTROL_IMPORT_TLS_REQUIRED')
  const directory = resolve(values.materials)
  const [raw, readiness] = await Promise.all(['target.json','control-readiness.json'].map(file => readPlatformJson(resolve(directory, file))))
  const reviewed = readPermanentTarget(raw)
  validateControlReceiptTarget(readiness, reviewed, raw.control)
  requireState(readiness.database === 'techlong_control' && (!readiness.initialization || readiness.initialization.webDeploymentAllowed === true) &&
    /^\d+$/.test(readiness.migrationBinding?.databaseOid ?? '') && /^db-[A-Z0-9]{16,32}$/.test(readiness.instance?.resourceId ?? '') &&
    /^\d+\.\d+$/.test(readiness.instance?.engineVersion ?? '') && Array.isArray(readiness.migration?.migration), scopeCheck)
  const approved = values.plan && await readPlatformJson(values.plan)
  const source = sourceConnection(env.TECHLONG_CONTROL_IMPORT_SOURCE_URL)
  const target = readRdsControlDatabaseTarget({ AWS_REGION: reviewed.scope.region, TECHLONG_SAAS_CONTROL_RDS_HOST: readiness.instance.host,
    TECHLONG_SAAS_CONTROL_RDS_DATABASE: readiness.database, TECHLONG_SAAS_CONTROL_RDS_URL: env.TECHLONG_CONTROL_IMPORT_TARGET_URL })
  const ca = await readFile(env.TECHLONG_PLATFORM_RDS_CA_FILE ?? '', 'utf8')
  checkRdsCaBytes(ca, { region: reviewed.scope.region, expectedSha256: reviewed.rds.ca.sha256 })
  const connect = dependencies.connect ?? (binding => openImportPgClient(binding, { side: binding === target ? 'RDS' : 'SOURCE', ca }))
  const result = await runControlTestDataImport({ source, target, readiness, approved, approval: values.approve, connect })
  if (result.plan) await writeNew(resolve(values.out), result.plan)
  const { plan: _plan, ...summary } = result
  return { ...summary, ...(result.plan && { tables: result.plan.tables, planFile: resolve(values.out) }) }
}

export async function printControlImport(run) {
  try {
    const result = await run()
    console.log(JSON.stringify(result, null, 2))
    if (result.ok === false) process.exitCode = 2
  }
  catch (error) {
    // Driver errors may contain business values or connection credentials.
    const details = describePlatformError(error)
    const code = error.databaseCode ?? (details.code === 'OPERATION_FAILED' ? 'CONTROL_IMPORT_FAILED' : details.code)
    const message = {
      CONTROL_IMPORT_NEON_CONFIGURATION_REQUIRED: '设置 TECHLONG_CONTROL_IMPORT_SOURCE_URL，或在项目 .env.local 配置 Neon 测试库 DATABASE_URL。',
      CONTROL_IMPORT_NEON_TEST_SOURCE_REQUIRED: '请提供 Neon 测试库的 *.neon.tech:5432 PostgreSQL 连接。',
      CONTROL_IMPORT_PREVIEW_REQUIRED: '先运行同目录的只读导入预览。',
      CONTROL_IMPORT_PREVIEW_BLOCKED: '预览中有待判定映射或数据冲突。处理所列全部问题后重新预览。',
      CONTROL_IMPORT_FOUNDATION_BINDING: '检查当前目标、控制库就绪回执、控制面准备回执和已完成初始化记录。',
    }[code]
    console.error(JSON.stringify({ ...details, outcome: 'CONTROL_IMPORT_STOPPED', code, ...((message ?? details.aws?.reason) && { message:message ?? details.aws.reason }),
      ...(error.databaseDiagnostic && { database: error.databaseDiagnostic }), ...(error.importNext && { next: error.importNext }) }))
    process.exitCode = 2
  }
}

if (isEntryPoint(import.meta.url)) await printControlImport(()=>importControlTestDataMain(process.argv.slice(2)))
