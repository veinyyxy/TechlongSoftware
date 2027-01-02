import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { PAYMENT_SELECT_SQL, ROLE, STATEMENTS } from '../platform-web-database-role-v1/contract.mjs'
import { migrationChecksum } from '../../scripts/migration-checksum.mjs'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { requireState } from './permanent-cli.mjs'

export const adminAclMigrations = ['0030_platform_web_administration.sql', '0031_platform_web_administration_review.sql']
export const adminGuardTables = ['app_instances', 'auth_invitations', 'payment_checkout_sessions', 'payment_records',
  'subscription_purchase_orders', 'user_credentials', 'workspace_members', 'workspace_product_entitlements']
const tables = ['app_instance_templates', 'app_instance_template_versions', 'app_instances', 'auth_invitations', 'auth_sessions',
  'payment_checkout_sessions', 'payment_records', 'payment_webhook_events', 'plans', 'products', 'subscription_purchase_orders',
  'subscriptions', 'user_credentials', 'users', 'workspace_members', 'workspace_product_entitlements', 'workspaces']

// Limit parsing to the reviewed GRANT statements for the Web login in the
// bootstrap contract and the three SQL migrations that grant these privileges.
export function webGrantEntries(sql) {
  const entries = []
  for (const [, clauses, relations] of sql.matchAll(new RegExp(`GRANT ([\\w(),"\\s]+?) ON (?:TABLE )?([\\w.,"\\s]+?) TO "?${ROLE}"?(?:;|$)`, 'gm'))) {
    for (const table of relations.replaceAll('"', '').split(/,\s*/).map(relation => relation.replace(/^public\./, ''))) {
      for (const [, operation, fields] of clauses.matchAll(/\b(SELECT|INSERT|UPDATE|DELETE)(?:\s*\(([^)]+)\))?/g)) {
        for (const column of fields ? fields.replaceAll('"', '').split(/,\s*/).map(field => field.trim()) : ['']) {
          entries.push({ table, column, operation })
        }
      }
    }
  }
  return entries
}

const normalized = value => value.replaceAll('\r', '')
const digest = value => createHash('sha256').update(normalized(value)).digest('hex')
const migration = name => readFile(new URL(`../../db/postgres-migrations/${name}`, import.meta.url), 'utf8')
const webhookRole = 'techlong_sandbox_first_purchase_webhook'
const policy = Promise.all(['0025_platform_stripe_billing.sql', '0026_stripe_subscription_settlement.sql', ...adminAclMigrations].map(migration))
  .then(([stripe, settlement, administration, review]) => {
    const body = /AS \$web_admin\$([\s\S]+?)\$web_admin\$/u.exec(review)?.[1]
    const admission = /AS \$instance_admission\$([\s\S]+?)\$instance_admission\$/u.exec(administration)?.[1]
    const entitlement = /AS \$entitlement_guard\$([\s\S]+?)\$entitlement_guard\$/u.exec(review)?.[1]
    const scope = /AS \$entitlement_scope\$([\s\S]+?)\$entitlement_scope\$/u.exec(review)?.[1]
    requireState(body && admission && entitlement && scope, 'CONTROL_ADMIN_ACL_DEFINITION')
    const grants = [...new Map(webGrantEntries([...STATEMENTS, PAYMENT_SELECT_SQL, stripe, settlement, administration].join(';\n'))
      .filter(row => tables.includes(row.table)).map(row => [`${row.table}:${row.column}:${row.operation}`, row])).values()]
    const guardSha256 = digest(body), admissionSha256 = digest(admission)
    const entitlementSha256 = digest(entitlement), scopeSha256 = digest(scope)
    const contractSha256 = hash({ roles: [ROLE, webhookRole], tables, grants,
      privileges: 'exact-effective-privileges-owner-grants-no-public/v1',
      functions: { guardSha256, admissionSha256, entitlementSha256, scopeSha256 },
      migrations: [administration, review].map((sql, i) => [adminAclMigrations[i], migrationChecksum(sql)]) })
    return { grants, guardSha256, admissionSha256, entitlementSha256, scopeSha256, contractSha256 }
  })

export function adminAclPolicy() { return policy }

export async function webAdminReadinessDigest(receipt, ledger, verifiedContract) {
  const { contractSha256 } = await policy
  requireState(verifiedContract === undefined || verifiedContract === contractSha256, 'CONTROL_ADMIN_ACL_READBACK')
  const { scope, stackId, instance, database, logins, migrationBinding, evidence } = receipt
  return hash({ contractSha256, scope, stackId, instance, database, logins, ledger,
    databaseOid: migrationBinding.databaseOid, migratorRoleOid: migrationBinding.migratorRoleOid,
    databaseSwitchSha256: evidence.databaseSwitchSha256, migrationReadbackSha256: evidence.migration0014ReadbackSha256 })
}

export async function verifyWebAdministrationAcl(client, role) {
  const { grants, guardSha256, admissionSha256, entitlementSha256, scopeSha256, contractSha256 } = await policy
  requireState(role === ROLE, 'CONTROL_ADMIN_ACL_ROLE')
  const { rows } = await client.query(`WITH expected AS (
      SELECT * FROM pg_catalog.jsonb_to_recordset($3::jsonb) AS g(table_name text, column_name text, operation text)
    ), names AS (
      SELECT c.relname::text AS table_name, c.oid, c.relowner, c.relacl
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname::text = ANY($2::text[])
    ), columns AS (
      SELECT n.*, a.attname::text AS column_name, a.attnum, a.attacl
      FROM names n JOIN pg_catalog.pg_attribute a ON a.attrelid = n.oid AND a.attnum > 0 AND NOT a.attisdropped
    ), privileges AS (
      SELECT n.table_name, ''::text AS column_name, p.operation,
        pg_catalog.has_table_privilege($1, n.oid, p.operation) AS allowed
      FROM names n CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(operation)
      UNION ALL
      SELECT c.table_name, c.column_name, p.operation, pg_catalog.has_column_privilege($1, c.oid, c.attnum, p.operation)
      FROM columns c CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(operation)
    ), direct_grants AS (
      SELECT n.table_name, ''::text AS column_name, n.relowner, a.* FROM names n CROSS JOIN LATERAL pg_catalog.aclexplode(n.relacl) a
      UNION ALL
      SELECT c.table_name, c.column_name, c.relowner, a.* FROM columns c CROSS JOIN LATERAL pg_catalog.aclexplode(c.attacl) a
    ), checked_routines AS (
      SELECT p.oid, r.signature FROM pg_catalog.pg_proc p
      JOIN (VALUES ('public.guard_platform_web_business_write()', false, $5::text, 'trigger', 'v', 'plpgsql'),
        ('public.enforce_app_instance_activation_admission()', true, $7::text, 'trigger', 'v', 'plpgsql'),
        ('public.guard_workspace_entitlement_scope()', true, $8::text, 'trigger', 'v', 'plpgsql'),
        ('public.workspace_entitlement_scope_valid(text,text,text,text,text)', false, $9::text, 'boolean', 's', 'sql'))
        r(signature, definer, body_sha256, result_type, volatility, language)
        ON p.oid = pg_catalog.to_regprocedure(r.signature)
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang AND l.lanname = r.language
      WHERE p.prokind = 'f' AND p.prorettype = pg_catalog.to_regtype(r.result_type) AND p.provolatile::text = r.volatility
        AND p.prosecdef = r.definer AND p.proowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
        AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']
        AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.replace(p.prosrc, pg_catalog.chr(13), ''), 'UTF8')), 'hex') = r.body_sha256
        AND NOT pg_catalog.has_function_privilege($1, p.oid, 'EXECUTE')
        AND NOT pg_catalog.has_function_privilege($6, p.oid, 'EXECUTE')
        AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
          WHERE a.grantee <> p.proowner)
    )
    SELECT
      (SELECT count(*) = cardinality($2::text[]) AND bool_and(relowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)) FROM names)
        AND NOT EXISTS (SELECT FROM privileges p WHERE p.allowed IS DISTINCT FROM EXISTS (
          SELECT FROM expected e WHERE e.table_name = p.table_name AND e.operation = p.operation
            AND e.column_name IN ('', p.column_name)))
        AND NOT EXISTS (SELECT FROM expected e WHERE NOT EXISTS (SELECT FROM privileges p
          WHERE p.table_name = e.table_name AND p.column_name = e.column_name AND p.operation = e.operation AND p.allowed))
        AND NOT EXISTS (SELECT FROM direct_grants a WHERE a.grantee = 0 OR
          (a.grantee = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1) AND (a.grantor <> a.relowner OR a.is_grantable))) AS "adminAcl",
      (SELECT count(*) FROM names n JOIN pg_catalog.pg_trigger t ON t.tgrelid = n.oid JOIN checked_routines g ON t.tgfoid = g.oid
        WHERE t.tgname = 'platform_web_business_write_guard' AND t.tgtype = 23 AND t.tgenabled = 'O' AND NOT t.tgisinternal
          AND g.signature = 'public.guard_platform_web_business_write()' AND t.tgqual IS NULL AND t.tgnargs = 0 AND t.tgattr::text = ''
          AND n.table_name = ANY($4::text[])) = cardinality($4::text[])
      AND EXISTS (SELECT FROM pg_catalog.pg_trigger t JOIN checked_routines r ON t.tgfoid = r.oid
        JOIN columns c ON c.oid = t.tgrelid AND c.table_name = 'app_instances' AND c.column_name = 'status'
        WHERE r.signature = 'public.enforce_app_instance_activation_admission()' AND t.tgname = 'app_instances_activation_admission_fence'
          AND t.tgtype = 17 AND t.tgenabled = 'O' AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs = 0
          AND t.tgattr::text = c.attnum::text)
      AND EXISTS (SELECT FROM pg_catalog.pg_trigger t JOIN checked_routines r ON t.tgfoid = r.oid
        JOIN names n ON n.oid = t.tgrelid AND n.table_name = 'workspace_product_entitlements'
        WHERE r.signature = 'public.guard_workspace_entitlement_scope()' AND t.tgname = 'workspace_entitlement_scope_guard'
          AND t.tgtype = 23 AND t.tgenabled = 'O' AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs = 0
          AND t.tgattr::text = '')
      AND (SELECT count(*) FROM checked_routines) = 4 AS "adminGuard"`,
  [role, tables, JSON.stringify(grants.map(({ table, column, operation }) => ({ table_name: table, column_name: column, operation }))),
    adminGuardTables, guardSha256, webhookRole, admissionSha256, entitlementSha256, scopeSha256])
  requireState(rows?.length === 1 && rows[0].adminAcl === true, 'CONTROL_ADMIN_ACL_READBACK')
  requireState(rows[0].adminGuard === true, 'CONTROL_ADMIN_ACL_GUARD')
  const { rows: consistency } = await client.query(`SELECT NOT EXISTS (
      SELECT FROM public.workspace_product_entitlements e
      WHERE public.workspace_entitlement_scope_valid(e.workspace_id, e.product_id, e.current_subscription_id,
        e.app_instance_id, e.status) IS DISTINCT FROM true) AS "entitlementScopeValid"`)
  requireState(consistency?.length === 1 && consistency[0].entitlementScopeValid === true, 'PLATFORM_ENTITLEMENT_SCOPE_DRIFT')
  return contractSha256
}
