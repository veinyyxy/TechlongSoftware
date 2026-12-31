import { hash } from '../temporary-idle/environment-cfn.mjs'
import { portableFirstPurchaseCatalog } from '../platform-web-database-role-v1/sandbox-first-purchase-ddl.ts'
import { platformPurchaseMode } from './permanent-target.mjs'
import { readFile } from 'node:fs/promises'
import { migrationChecksum } from '../../scripts/migration-checksum.mjs'
import { requireState } from './permanent-cli.mjs'

const browser = 'techlong_platform_web_acceptance_v1'
const webhook = 'techlong_sandbox_first_purchase_webhook'
export const stripeBillingMigrations = ['0025_platform_stripe_billing.sql', '0026_stripe_subscription_settlement.sql',
  '0027_stripe_settlement_confirmation.sql', '0028_stripe_original_event_and_review.sql', '0029_stripe_signed_payment_event.sql']
export async function stripeBillingDigest() {
  return hash(await Promise.all(stripeBillingMigrations.map(async filename => ({ filename,
    checksum: migrationChecksum(await readFile(new URL(`../../db/postgres-migrations/${filename}`, import.meta.url), 'utf8')) }))))
}
const absentSql = `SELECT pg_catalog.to_regnamespace($1) IS NOT NULL AS schema_exists,
  EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = $2) AS owner_exists`
const tableSql = `SELECT pg_catalog.pg_get_userbyid(n.nspowner) AS schema_owner,
    pg_catalog.pg_get_userbyid(c.relowner) AS table_owner, c.relkind,
    NOT (r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolinherit OR r.rolreplication OR r.rolbypassrls) AS owner_restricted,
    pg_catalog.has_schema_privilege($3, n.oid, 'USAGE') AND pg_catalog.has_schema_privilege($4, n.oid, 'USAGE') AS runtime_usage,
    pg_catalog.has_schema_privilege($3, n.oid, 'CREATE') OR pg_catalog.has_schema_privilege($4, n.oid, 'CREATE') AS runtime_schema_write,
    EXISTS (SELECT FROM pg_catalog.aclexplode(COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) a
      WHERE a.grantee <> n.nspowner AND (a.privilege_type <> 'USAGE' OR a.is_grantable OR
        NOT EXISTS (SELECT FROM pg_catalog.pg_roles r WHERE r.oid = a.grantee AND r.rolname IN ($3, $4)))) AS schema_acl_drift,
    (EXISTS (SELECT FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a WHERE a.grantee <> c.relowner)
      OR EXISTS (SELECT FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
        WHERE col.attrelid = c.oid AND col.attnum > 0 AND NOT col.attisdropped AND a.grantee <> c.relowner)) AS table_acl_drift,
    pg_catalog.has_table_privilege($3, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER') OR
    pg_catalog.has_table_privilege($4, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER') OR
    pg_catalog.has_any_column_privilege($3, c.oid, 'SELECT, INSERT, UPDATE') OR
    pg_catalog.has_any_column_privilege($4, c.oid, 'SELECT, INSERT, UPDATE') AS runtime_private_access
  FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = 'order_scope'
  JOIN pg_catalog.pg_roles r ON r.rolname = $2 WHERE n.nspname = $1`
const columnSql = `SELECT a.attname AS name, a.atttypid = 'pg_catalog.text'::regtype AND a.atttypmod = -1 AS plain_text,
    a.attnotnull AS required, a.atthasdef AS has_default, a.attidentity AS identity, a.attgenerated AS generated
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = pg_catalog.to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`
const constraintSql = `SELECT c.conname AS name, c.contype AS kind, c.convalidated AS validated, c.connoinherit AS no_inherit,
    pg_catalog.pg_get_constraintdef(c.oid) AS definition, pg_catalog.pg_get_expr(c.conbin, c.conrelid) AS expression
  FROM pg_catalog.pg_constraint c WHERE c.conrelid = pg_catalog.to_regclass($1) ORDER BY c.conname`
const routineNamesSql = `SELECT p.proname AS name FROM pg_catalog.pg_proc p
  WHERE p.pronamespace = pg_catalog.to_regnamespace($1) ORDER BY p.proname`
const routineSql = `SELECT p.prosrc AS source, p.prosecdef AS definer, p.proconfig AS config,
    pg_catalog.pg_get_userbyid(p.proowner) AS owner,
    pg_catalog.has_function_privilege($2, p.oid, 'EXECUTE') AS allowed,
    pg_catalog.has_function_privilege($3, p.oid, 'EXECUTE') AS other_allowed,
    EXISTS (SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      WHERE a.grantee <> p.proowner AND (a.privilege_type <> 'EXECUTE' OR a.is_grantable OR
        NOT EXISTS (SELECT FROM pg_catalog.pg_roles r WHERE r.oid = a.grantee AND r.rolname = $2))) AS routine_acl_drift
  FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure($1)`

export function permanentPurchaseDigest(target, environment, { legacy = false } = {}) {
  const mode = platformPurchaseMode(target)
  return mode ? hash({ ...(target.stripe === undefined && { stripe: target.firstOpen.stripe }),
    mode, catalog: portableFirstPurchaseCatalog(environment, mode, { legacy }) }) : null
}

/** Allow only an empty schema slot, the original v1 catalog or the complete recovery catalog. */
export async function readPermanentPurchaseCatalog(client, target, environment) {
  const mode = platformPurchaseMode(target)
  if (!mode) return null
  const { schema, owner, functions } = portableFirstPurchaseCatalog(environment, mode)
  const { rows: presence } = await client.query(absentSql, [schema, owner])
  requireState(presence.length === 1 && presence[0].schema_exists === presence[0].owner_exists, 'CONTROL_PURCHASE_CATALOG_PARTIAL')
  if (!presence[0].schema_exists) return { state: 'absent' }
  const { rows: tables } = await client.query(tableSql, [schema, owner, browser, webhook])
  const table = tables[0]
  requireState(tables.length === 1 && table.schema_owner === owner && table.table_owner === owner && table.relkind === 'r' &&
    table.owner_restricted === true && table.runtime_usage === true && table.runtime_schema_write === false &&
    table.schema_acl_drift === false && table.table_acl_drift === false && table.runtime_private_access === false,
  'CONTROL_PURCHASE_CATALOG_ACL')
  const tableName = `${schema}.order_scope`
  const { rows: columns } = await client.query(columnSql, [tableName])
  const legacyColumns = ['order_id', 'environment_id', 'release_id']
  const legacy = columns.length === legacyColumns.length
  const expectedColumns = legacy ? legacyColumns : [...legacyColumns, 'checkout_request_sha256']
  requireState(columns.length === expectedColumns.length && columns.every((column, index) =>
    column.name === expectedColumns[index] && column.plain_text === true && column.required === (index < 3) &&
    column.has_default === false && column.identity === '' && column.generated === ''), 'CONTROL_PURCHASE_COLUMN_DRIFT')
  const { rows: constraints } = await client.query(constraintSql, [tableName])
  const primary = constraints.find(row => row.name === 'order_scope_pkey')
  const check = constraints.find(row => row.name === 'order_scope_checkout_request_sha256_check')
  requireState(constraints.length === (legacy ? 1 : 2) && primary?.kind === 'p' && primary.validated === true &&
    primary.definition === 'PRIMARY KEY (order_id)' && (legacy || check?.kind === 'c' && check.validated === true &&
      check.no_inherit === false && typeof check.expression === 'string' &&
      check.expression.replace(/^[\s(]+|[\s)]+$/g, '') === "checkout_request_sha256 ~ '^[a-f0-9]{64}$'::text"),
  'CONTROL_PURCHASE_CONSTRAINT_DRIFT')
  const installedFunctions = legacy ? portableFirstPurchaseCatalog(environment, mode, { legacy: true }).functions : functions
  const alternateMode = mode === 'test' ? 'live' : 'test'
  const alternative = target.stripe?.enabled && !legacy ? portableFirstPurchaseCatalog(environment, alternateMode).functions : null
  let matchesRequested = true, matchesAlternative = Boolean(alternative)
  const { rows: names } = await client.query(routineNamesSql, [schema])
  const expectedNames = installedFunctions.map(row => row.signature.split('(')[0]).sort()
  requireState(names.length === expectedNames.length && names.every((row, index) => row.name === expectedNames[index]),
    'CONTROL_PURCHASE_ROUTINE_SET')
  for (const { signature, role, source } of installedFunctions) {
    const { rows } = await client.query(routineSql, [`${schema}.${signature}`, role, role === browser ? webhook : browser])
    const routine = rows[0]
    requireState(rows.length === 1 && routine.owner === owner && routine.definer === true &&
      routine.config?.length === 1 && routine.config[0] === 'search_path=pg_catalog, public, pg_temp' &&
      routine.allowed === true && routine.other_allowed === false && routine.routine_acl_drift === false, 'CONTROL_PURCHASE_ROUTINE_ACL')
    matchesRequested &&= routine.source === source
    matchesAlternative &&= routine.source === alternative.find(entry => entry.signature === signature)?.source
  }
  requireState(matchesRequested || matchesAlternative, 'CONTROL_PURCHASE_ROUTINE_ACL')
  if (!matchesRequested) return { state: 'mode-change', priorMode: alternateMode }
  if (legacy) return { state: 'upgrade', priorSha256: permanentPurchaseDigest(target, environment, { legacy: true }) }
  return { state: 'verified', sha256: permanentPurchaseDigest(target, environment) }
}
