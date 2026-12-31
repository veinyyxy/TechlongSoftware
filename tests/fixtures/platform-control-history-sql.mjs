import assert from 'node:assert/strict'
import { hash } from '../../ops/temporary-idle/environment-cfn.mjs'
import { importDatabase } from './platform-control-import-db.mjs'

export function controlHistory() {
  const { source: rows } = importDatabase({ number: 2 })
  rows.user_credentials[0].password_hash = 'synthetic-control-history-hash'
  const [subscription] = rows.subscriptions
  subscription.current_period_start = '1767225600000'
  subscription.current_period_end = '1777593600000'
  rows.subscriptions.push({ ...subscription, id: 'sub-ended', status: 'canceled' },
    { ...subscription, id: 'sub-manual', workspace_id: 'ws-manual', created_by_user_id: 'usr00001', status: 'manual_pending' })
  rows.workspaces.push({ ...rows.workspaces[0], id: 'ws-manual', owner_id: 'usr00001' })
  rows.workspace_members.push({ ...rows.workspace_members[0], id: 'mem-manual', workspace_id: 'ws-manual', user_id: 'usr00001' })
  Object.assign(rows.payment_records[0], { provider: 'stripe', status: 'paid', provider_event_id: 'evt_control_history',
    provider_payment_id: 'pi_control_history', paid_at: '1767225600000' })
  rows.payment_records.push({ ...rows.payment_records[0], id: 'pay-manual', subscription_id: 'sub-manual', workspace_id: 'ws-manual',
    recorded_by_user_id: 'usr00001',
    provider: 'manual', status: 'pending', provider_event_id: null, provider_payment_id: null, paid_at: null })
  Object.assign(rows.subscription_purchase_orders[0], { provider: 'stripe', status: 'paid', subscription_id: subscription.id,
    provider_session_id: 'cs_control_history', provider_payment_id: 'pi_control_history' })
  rows.subscription_purchase_orders.push({ ...rows.subscription_purchase_orders[0], id: 'order-manual', provider: 'manual',
    status: 'draft', subscription_id: null, workspace_id: 'ws-manual', payment_record_id: 'pay-manual',
    created_by_user_id: 'usr00001', provider_session_id: null, provider_payment_id: null })
  rows.payment_checkout_sessions = [{ id: 'co-history', workspace_id: 'ws', subscription_id: 'sub', plan_id: 'plan',
    payment_record_id: 'pay', initiated_by_user_id: 'usr00000', provider: 'stripe', status: 'completed',
    provider_session_id: 'cs_control_history', provider_payment_id: 'pi_control_history' }]
  rows.payment_webhook_events = [{ id: 'wh-history', provider: 'stripe', provider_event_id: 'evt_control_history',
    payload_hash: hash('synthetic-original-event'), processing_status: 'processed',
    checkout_session_id: 'co-history', purchase_order_id: 'order' }]
  rows.app_instances = [{ id: 'app-history', workspace_id: 'ws', product_id: 'prod', subscription_id: 'sub',
    template_version_id: 'tv', tenant_key: 'history-tenant', created_by_user_id: 'usr00000', status: 'active' }]
  rows.deployment_jobs[0] = { id: 'job', status: 'succeeded', app_instance_id: 'app-history' }
  rows.first_open_executions = [{ id: 'open-history', job_id: 'job', instance_id: 'app-history' }]
  rows.deployment_tenant_resources = [{ id: 'resource-history', app_instance_id: 'app-history', workspace_id: 'ws', key: 'history-db' }]
  return rows
}

const foreignKeys = {
  user_credentials: { user_id: 'users' }, workspaces: { owner_id: 'users', plan_id: 'plans' },
  workspace_members: { user_id: 'users', workspace_id: 'workspaces' },
  app_instance_templates: { product_id: 'products' }, app_instance_template_versions: { template_id: 'app_instance_templates' },
  plans: { product_id: 'products', template_version_id: 'app_instance_template_versions' },
  subscriptions: { workspace_id: 'workspaces', product_id: 'products', plan_id: 'plans', created_by_user_id: 'users' },
  subscription_purchase_orders: { subscription_id: 'subscriptions', workspace_id: 'workspaces',
    plan_id: 'plans', payment_record_id: 'payment_records', created_by_user_id: 'users' },
  payment_records: { workspace_id: 'workspaces', subscription_id: 'subscriptions', recorded_by_user_id: 'users' },
  payment_checkout_sessions: { subscription_id: 'subscriptions', payment_record_id: 'payment_records',
    workspace_id: 'workspaces', initiated_by_user_id: 'users' },
  payment_webhook_events: { purchase_order_id: 'subscription_purchase_orders', checkout_session_id: 'payment_checkout_sessions' },
  app_instances: { workspace_id: 'workspaces', subscription_id: 'subscriptions', template_version_id: 'app_instance_template_versions' },
  deployment_jobs: { app_instance_id: 'app_instances' },
  first_open_executions: { job_id: 'deployment_jobs', instance_id: 'app_instances' },
  deployment_tenant_resources: { app_instance_id: 'app_instances', workspace_id: 'workspaces' },
}

export function controlHistoryReadback(rows, original = rows) {
  return Object.fromEntries(Object.entries(original).map(([table, prior]) => {
    const key = table === 'user_credentials' ? 'user_id' : 'id'
    const data = rows[table]
    assert.ok(Array.isArray(data), 'CONTROL_HISTORY_RELATION_MISSING: ' + table)
    const ids = data.map(row => row[key]).sort()
    assert.equal(new Set(ids).size, ids.length, 'CONTROL_HISTORY_DUPLICATE_KEY: ' + table)
    for (const row of data) for (const [column, reference] of Object.entries(foreignKeys[table] ?? {})) {
      assert.ok(row[column] == null || rows[reference]?.some(parent => parent.id === row[column]),
        'CONTROL_HISTORY_FOREIGN_KEY: ' + table + '.' + column)
    }
    const columns = Object.keys(prior[0] ?? {}).sort()
    const values = data.slice().sort((a, b) => a[key].localeCompare(b[key]))
      .map(row => Object.fromEntries(columns.map(column => [column, row[column] ?? null])))
    return [table, { count: data.length, ids, sha256: hash(values) }]
  }))
}

function statements(sql) {
  const parts = []
  let start = 0
  for (const token of sql.matchAll(/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|(?<tag>\$[a-z_0-9]*\$)[\s\S]*?\k<tag>|;/gi)) {
    if (token[0] !== ';') continue
    parts.push(sql.slice(start, token.index))
    start = token.index + 1
  }
  return [...parts, sql.slice(start)].map(part => part.replace(/^(?:\s+|--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)+/, '').trim()).filter(Boolean)
}

function sqlValue(value) {
  if (/^NULL$/i.test(value)) return null
  if (/^-?\d+$/.test(value)) return Number(value)
  if (/^'(?:''|[^'])*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'")
  throw Error('CONTROL_HISTORY_SQL_VALUE_UNMODELED')
}

// Model data-changing statements against the same transactional rows later read
// back by the test. Treat unknown writes to those relations as test failures.
export function applyControlHistorySql(rows, sql) {
  for (const statement of statements(sql)) {
    const pattern = /^(?:(?<delete>DELETE\s+FROM)|(?<truncate>TRUNCATE(?: TABLE)?)|(?<drop>DROP TABLE(?: IF EXISTS)?)|(?<update>UPDATE)|(?<create>CREATE TABLE))\s+(?:public\.)?(?<table>[a-z_][a-z0-9_]*)\b(?<tail>[\s\S]*)$/i
    const operation = pattern.exec(statement)?.groups
    const table = operation?.table.toLowerCase()
    if (table && Object.hasOwn(rows, table)) {
      const { tail } = operation
      const column = name => {
        const key = name.toLowerCase()
        assert.ok(rows[table].length > 0 && rows[table].every(row => Object.hasOwn(row, key)),
          'CONTROL_HISTORY_SQL_UNKNOWN_COLUMN: ' + table + '.' + key)
        return key
      }
      if (operation.drop || operation.truncate) {
        assert.match(tail, /^\s*(?:CASCADE|RESTRICT)?\s*$/i)
        rows[table] = []
        continue
      }
      if (operation.delete || operation.update) {
        const where = /\s+WHERE\s+([a-z_][a-z0-9_]*)\s*=\s*(.+)$/i.exec(tail)
        const command = where ? tail.slice(0, where.index) : tail
        const field = where && column(where[1])
        const value = where && sqlValue(where[2])
        const selected = row => !where || value !== null && row[field] === value
        if (operation.delete && !command.trim()) {
          rows[table] = rows[table].filter(row => !selected(row))
          continue
        }
        const setter = /^\s+SET\s+([a-z_][a-z0-9_]*)\s*=\s*(.+)$/is.exec(command)
        if (operation.update && setter) {
          const field = column(setter[1])
          const value = sqlValue(setter[2])
          for (const row of rows[table].filter(selected)) row[field] = value
          continue
        }
      }
      throw Error('CONTROL_HISTORY_SQL_UNMODELED: ' + table)
    }
    const alter = /^ALTER TABLE\s+public\.([a-z_]+)\s+([\s\S]+)$/i.exec(statement)
    const alteredTable = alter?.[1].toLowerCase()
    if (alteredTable && Object.hasOwn(rows, alteredTable)) {
      const match = /^(?:ADD COLUMN IF NOT EXISTS stripe_[a-z_0-9]+ (?:text|bigint)(?:\s+CHECK [\s\S]+)?)(?:,\s*ADD COLUMN IF NOT EXISTS stripe_[a-z_0-9]+ (?:text|bigint))*$/i.exec(alter[2])
      if (!match) throw Error('CONTROL_HISTORY_SQL_UNMODELED: ' + alter[1])
      for (const [, name] of alter[2].matchAll(/ADD COLUMN IF NOT EXISTS (stripe_[a-z_0-9]+)/gi)) {
        const column = name.toLowerCase()
        for (const row of rows[alteredTable]) if (!Object.hasOwn(row, column)) row[column] = null
      }
    } else if (/^DO\s+\$/i.test(statement)) {
      // These billing blocks only grant permissions. Remove whole GRANT
      // statements before inspecting the body for executable data writes.
      const body = statement.replace(/\bGRANT\b[^;]+;/gi, '').replace(/'(?:''|[^'])*'|--[^\r\n]*|\/\*[\s\S]*?\*\//g, '')
      if (/\b(?:TRUNCATE|INSERT|UPDATE|DELETE|EXECUTE|DROP|ALTER|CREATE)\b/i.test(body)) {
        throw Error('CONTROL_HISTORY_SQL_UNMODELED: anonymous block')
      }
    } else if (/^(?:INSERT|MERGE|COPY|WITH|ALTER\s+TABLE|DROP\s+(?:SCHEMA|TABLE)|TRUNCATE|DELETE|UPDATE|CREATE\s+TABLE|CALL)\b/i.test(statement)) {
      throw Error('CONTROL_HISTORY_SQL_UNMODELED')
    }
  }
}

export const controlHistoryFaults = [
  "TRUNCATE public.users CASCADE",
  "DELETE FROM public.subscription_purchase_orders WHERE id = 'order'",
  "DELETE FROM public.payment_records WHERE id = 'pay'",
  "UPDATE public.subscriptions SET status = 'canceled' WHERE id = 'sub'",
  "UPDATE public.subscriptions SET current_period_end = '1767225600000' WHERE id = 'sub'",
  "UPDATE public.payment_records SET amount = 1 WHERE id = 'pay'",
  "UPDATE public.workspaces SET owner_id = 'usr00001' WHERE id = 'ws'",
  "UPDATE public.app_instances SET workspace_id = 'ws-manual' WHERE id = 'app-history'",
  "UPDATE public.payment_webhook_events SET payload_hash = 'overwritten' WHERE id = 'wh-history'",
  "DROP TABLE public.payment_records; CREATE TABLE public.payment_records (id text PRIMARY KEY)",
  'TRUNCATE TABLE "public"."users" CASCADE',
  "DELETE FROM PUBLIC.SUBSCRIPTION_PURCHASE_ORDERS WHERE id = 'order'",
  "UPDATE ONLY public.subscriptions SET status = 'canceled' WHERE id = 'sub'",
  'DROP SCHEMA public CASCADE',
  "REPLAY",
  `DELETE FROM public."payment_records" WHERE id = 'pay';`,
  "UPDATE PUBLIC.SUBSCRIPTIONS SET status = 'canceled' WHERE id = 'sub';",
  "DELETE FROM ONLY public.payment_records WHERE id = 'pay';",
  "DELETE FROM public.payment_records WHERE ID = 'pay';",
  "UPDATE PuBlIc.Payment_Records SET PrOvIdEr_PaYmEnT_Id = 'pi_MiXeDValue' WHERE ID = 'pay';",
  "DELETE FROM public.payment_records WHERE UNKNOWN_ID = 'pay';",
]
