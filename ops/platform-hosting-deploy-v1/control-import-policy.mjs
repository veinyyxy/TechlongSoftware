import { hash } from '../temporary-idle/environment-cfn.mjs'
import { requireState } from './permanent-cli.mjs'

export const importPolicyRevision = 2
export const catalogReuseReason = 'RDS_INITIALIZED_DEFAULT_CATALOG'

const legacyControl = new Set(['approvals', 'dispatch_attempts', 'plans'])
const t41Tables = new Set(`app_instance_deployments app_instance_template_versions app_instance_templates app_instances
auth_invitations auth_sessions deployment_cleanup_schedules deployment_environment_bindings deployment_environment_capacity_reservations
deployment_environments deployment_jobs deployment_step_runs deployment_tenant_cleanup_events deployment_tenant_cleanup_phases
deployment_tenant_cleanup_runs deployment_tenant_external_operation_events deployment_tenant_external_operations deployment_tenant_resource_events
deployment_tenant_resources first_open_execution_events first_open_executions fixture_identity payment_checkout_sessions payment_records
payment_webhook_events plans products releases shared_cell_author_compensation_events shared_cell_author_compensation_lifecycle_actions
shared_cell_author_compensation_operations shared_cell_author_compensation_phase_attempts shared_cell_author_compensation_review_windows
subscription_purchase_orders subscriptions user_credentials users workspace_members workspace_product_entitlements workspaces`.split(/\s+/))

export function historicalExclusion(schema, name) {
  if (schema === 'deployment_control_v6' && legacyControl.has(name)) return 'LEGACY_DEPLOYMENT_CONTROL'
  if (schema === 't41_neon_b7400f56b97e406b85f0af60791a09b6' && t41Tables.has(name)) return 'T41_ISOLATED_MIGRATION_FIXTURE'
}

// Identities from the three initial INSERTs in db/postgres-schema.sql. Reuse
// requires the entire catalog chain on both sides and the live target states.
const product = { id:'prd_restaurant_order_system', name:'餐饮订单系统', slug:'restaurant-order-system' }
const template = { id:'tpl_restaurant_standard', product_id:product.id, name:'餐饮订单系统标准模板' }
const version = { id:'tplver_restaurant_standard_v1', template_id:template.id, version:1 }
const defaults = { products:product, app_instance_templates:template, app_instance_template_versions:version }
export const isDefaultCatalogId = (name, id) => defaults[name]?.id === id

function jsonObject(value) {
  try {
    const parsed = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
  } catch { return false }
}

export function defaultCatalogReuse(source, target) {
  const find = rows => Object.fromEntries(Object.entries(defaults).map(([name, keys]) => [name,
    rows[name].find(row => Object.entries(keys).every(([key, value]) => row[key] === value)),
  ]))
  const incoming = find(source)
  const actual = find(target)
  if (Object.values(incoming).some(row => !row) || Object.values(actual).some(row => !row)) return {}
  const installedVersion = actual.app_instance_template_versions
  if (actual.products.status !== 'active' || actual.app_instance_templates.status !== 'active' ||
    installedVersion.status !== 'published' || !['active','inactive'].includes(incoming.app_instance_templates.status) ||
    !['published','archived'].includes(incoming.app_instance_template_versions.status) ||
    !jsonObject(installedVersion.configuration_schema) || !jsonObject(installedVersion.default_configuration) ||
    !installedVersion.deployment_driver || !installedVersion.deployment_workflow_version) return {}
  return actual
}

// Follow the initialization receipt to the exact order, workspace, and payment;
// discover the account, owner membership, and acceptance plan through live FKs.
// Public receipts carry only the hash. Session tokens/hashes are never selected.
export const readImportAcceptanceSql = `SELECT w.owner_id AS user_id, o.plan_id,
  to_jsonb(u)::text AS account_row, to_jsonb(w)::text AS workspace_row,
  to_jsonb(o)::text AS order_row, to_jsonb(p)::text AS payment_row, to_jsonb(pl)::text AS plan_row,
  ARRAY(SELECT m.id FROM public.workspace_members m WHERE m.workspace_id=w.id ORDER BY m.id COLLATE "C") AS member_ids,
  ARRAY(SELECT to_jsonb(m)::text FROM public.workspace_members m WHERE m.workspace_id=w.id ORDER BY m.id COLLATE "C") AS member_rows,
  ARRAY(SELECT s.id FROM public.auth_sessions s WHERE s.user_id=u.id ORDER BY s.id COLLATE "C") AS session_ids
  FROM public.workspaces w
  JOIN public.users u ON u.id=w.owner_id
  JOIN public.subscription_purchase_orders o ON o.workspace_id=w.id AND o.created_by_user_id=u.id
  JOIN public.payment_records p ON p.id=o.payment_record_id AND p.workspace_id=w.id
  JOIN public.plans pl ON pl.id=o.plan_id AND pl.product_id=o.product_id AND pl.template_version_id=o.template_version_id
  WHERE w.id=$1 AND o.id=$2 AND p.id=$3 AND EXISTS (SELECT FROM public.workspace_members m
    WHERE m.workspace_id=w.id AND m.user_id=u.id AND m.role='owner')`

export async function readImportAcceptance(client, record) {
  const { workspaceId, orderId, paymentRecordId } = record ?? {}
  requireState([workspaceId,orderId,paymentRecordId].every(value => typeof value === 'string' && value), 'CONTROL_IMPORT_ACCEPTANCE_RECEIPT')
  const { rows } = await client.query(readImportAcceptanceSql, [workspaceId,orderId,paymentRecordId])
  const row = rows[0]
  requireState(rows.length === 1 && row.user_id && row.plan_id && row.member_ids?.length > 0,
    'CONTROL_IMPORT_ACCEPTANCE_BINDING')
  return { sha256:hash(row), ids:{ users:[row.user_id],plans:[row.plan_id],workspaces:[workspaceId],
    workspace_members:row.member_ids,payment_records:[paymentRecordId],subscription_purchase_orders:[orderId] } }
}
