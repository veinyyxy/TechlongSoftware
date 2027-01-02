import { platformStripeDrainColumns, platformStripeDrainSql } from '../../lib/payments/platform-stripe-drain.mjs'
import { installLegacyWebOpeningFence, legacyWebOpeningSource, readLegacyWebOpeningFence } from './legacy-web-opening-handoff.mjs'
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { readRdsControlDatabaseTarget, rdsControlPoolOptions } from '../../db/postgres-rds.ts'
import { PAYMENT_SELECT_COLUMNS, PAYMENT_SELECT_SQL, ROLE as WEB_ROLE, STATEMENTS as WEB_ROLE_STATEMENTS } from '../platform-web-database-role-v1/contract.mjs'
import { portableFirstPurchaseInstallStatements, portableFirstPurchaseModeChangeStatements, portableFirstPurchaseUpgradeStatements } from '../platform-web-database-role-v1/sandbox-first-purchase-ddl.ts'
import { firstOpenRdsControlGrantPlan, firstOpenRdsReleaseDirectoryGrants,
  writerLifecycleClaimRead } from '../aws-sandbox/first-open-rds-control-grants.mjs'
import { checkRdsCaBytes } from '../platform-hosting-v1/rds-ca.mjs'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { planFirstOpenRds0014, verifyFirstOpenRds0014Catalog } from '../../scripts/apply-reviewed-first-open-rds-0014.ts'
import { migrationChecksum, normalizeMigrationSql } from '../../scripts/migration-checksum.mjs'
import { CONTROL_RECEIPT_SCHEMA, controlReceiptScope, verifyControlSecretPins } from './permanent-acceptance.mjs'
import { describePlatformError, errorCode, isEntryPoint, printCli, readAwsIdentity, readPlatformJson, requireState, runPlatformCli, writeNew } from './permanent-cli.mjs'
import { createPermanentCloud } from './permanent-cloud.mjs'
import { bindPermanentFirstOpenEnvironment, permanentFirstOpenTenantParameters,
  verifyPermanentFirstOpenInputs } from './permanent-first-open-environment.mjs'
import { platformPurchaseMode, platformStripeSettings, readPermanentTarget, targetReleaseInputs } from './permanent-target.mjs'
import { readRunningStripe, readStripeDrainTask, requireStripeTransition } from './platform-stripe-preparation.mjs'
import { permanentPurchaseDigest, readPermanentPurchaseCatalog, stripeBillingDigest, stripeBillingMigrations } from './permanent-purchase.mjs'
import { adminAclMigrations, verifyWebAdministrationAcl, webAdminReadinessDigest } from './permanent-admin-acl.mjs'
import { installPermanentReleaseDirectory, readPermanentReleaseDirectory, registerPermanentTenantRelease,
  releaseOwnerRole, verifyPermanentTenantRelease } from './permanent-release-catalog.mjs'
import { checkManagedControlPreparation, managedAcceptanceToken, managedAdminUrl, readControlCa, readControlLogin } from './control-preparation-runtime.mjs'
import { replaceJson } from './prepare-foundation.mjs'

const database = 'techlong_control'
const admin = 'techlongadmin'
const migrator = 'techlong_saas_control_migrator'
const historicalEnvironmentId = 'env_aws_sandbox_ca_central_1'
const acceptanceTtlMs = 4 * 60 * 60_000
const renewalAction = 'renew-acceptance-session'
const firstOpenResourceMigrations = ['0015_first_open_resource_bindings.sql', '0016_first_open_write_resource_binding.sql']
const firstOpenLifecycleMigrations = ['0017_first_open_approval_snapshots.sql', '0018_tenant_payment_authorizations.sql',
  '0019_tenant_payment_authorization_registration.sql', '0020_tenant_retirements.sql', '0021_failed_tenant_retirements.sql',
  '0022_first_open_payment_reapproval.sql', '0023_first_open_writer_lifecycle_claim.sql',
  '0024_first_open_tenant_namespace.sql']
const readStripeIndexSql = `SELECT i.indisunique AND i.indisvalid AND i.indisready AND i.indislive
    AND i.indnkeyatts = 1 AND i.indnatts = 1 AND a.attname = 'subscription_id' AS "validKey",
    pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS predicate
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
  WHERE i.indexrelid = pg_catalog.to_regclass('public.subscription_purchase_orders_subscription_unique')
    AND i.indrelid = 'public.subscription_purchase_orders'::regclass`
const controlLockSql = 'SELECT pg_try_advisory_xact_lock(1246841221, 1245955122) AS locked'
const catalogPathSql = 'SET LOCAL search_path = pg_catalog, public'
const identitySql = `SELECT current_database() AS db, session_user AS login, current_user AS role,
  current_setting('server_version_num') AS version, current_setting('transaction_read_only') AS read_only,
  pg_catalog.inet_server_port() AS port, pg_catalog.pg_is_in_recovery() AS recovery,
  (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()) AS tls,
  (SELECT oid::text FROM pg_catalog.pg_database WHERE datname = current_database()) AS db_oid`
const catalogSql = `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS has_ledger,
  (SELECT count(*)::text FROM pg_catalog.pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','pg_toast','information_schema','public')
    AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%') AS schemas,
  ((SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace = 'public'::regnamespace) +
   (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace) +
   (SELECT count(*) FROM pg_catalog.pg_type WHERE typnamespace = 'public'::regnamespace))::text AS public_objects`
const rolesSql = `SELECT rolname AS name, oid::text, rolcanlogin AS login FROM pg_catalog.pg_roles
  WHERE rolname = ANY($1::text[]) AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = pg_roles.oid) ORDER BY rolname`
const readRecordSql = `SELECT o.workspace_id AS "workspaceId", o.id AS "orderId", o.status AS "orderStatus",
  p.id AS "paymentRecordId", p.status AS "paymentStatus", o.amount, o.currency
  FROM public.subscription_purchase_orders o JOIN public.payment_records p ON p.id = o.payment_record_id AND p.workspace_id = o.workspace_id
  WHERE o.workspace_id = $1 AND o.id = $2`
const readEnvironmentSql = `SELECT id, key, kind, expected_account_id AS account, region, cell_key AS "cellKey",
  base_domain AS "tenantDomain", policy::jsonb->>'platformDomain' AS "platformDomain", status, apply_enabled AS "applyEnabled"
  FROM public.deployment_environments WHERE status = 'active' OR id = ANY($1::text[]) ORDER BY id`
const readFirstOpenEnvironmentSql = `SELECT policy::jsonb->'firstOpenEnvironment' AS binding
  FROM public.deployment_environments WHERE id = $1 AND status = 'active'`
const readFirstOpenCellBindingSql = `SELECT worker_role_arn AS "workerRoleArn", cloudformation_role_arn AS "cloudFormationRoleArn",
  tenant_stack_parameters::jsonb AS parameters, status FROM public.deployment_environment_bindings WHERE environment_id = $1`
const readBusinessSchemasSql = `SELECT c.relname AS name, n.nspname AS schema FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND c.relname = ANY($1::text[])
  ORDER BY c.relname, n.nspname`
const readSessionSql = `SELECT s.expires_at::text AS "expiresAt", s.last_seen_at::text AS "issuedAt",
  s.token_hash = $4::text AS "tokenMatches" FROM public.users u
  JOIN public.workspaces w ON w.id = $2 AND w.owner_id = u.id
  JOIN public.workspace_members m ON m.workspace_id = w.id AND m.user_id = u.id AND m.role = 'owner'
  JOIN public.subscription_purchase_orders o ON o.id = $3 AND o.workspace_id = w.id AND o.created_by_user_id = u.id
  LEFT JOIN public.auth_sessions s ON s.id = $5 AND s.user_id = u.id
  WHERE u.id = $1 AND u.email = $6 AND u.status = 'active' AND u.is_platform_admin = 0`
const writeSessionSql = `INSERT INTO public.auth_sessions(id,user_id,token_hash,expires_at,last_seen_at,created_at)
  VALUES($1,$2,$3,$4,$5,$5) ON CONFLICT (id) DO UPDATE
  SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at, last_seen_at = EXCLUDED.last_seen_at
  WHERE auth_sessions.user_id = EXCLUDED.user_id AND auth_sessions.expires_at = $6 AND auth_sessions.token_hash <> EXCLUDED.token_hash
  RETURNING id`
const iso = () => new Date().toISOString()
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const quote = value => `"${value.replaceAll('"', '""')}"`

async function controlResourceMigrations(target) {
  const filenames = [...firstOpenResourceMigrations, ...(target.firstOpen?.enabled === true ? firstOpenLifecycleMigrations : [])]
  return target.firstOpen ? Promise.all(filenames.map(async filename => ({ filename,
    sql: await readFile(new URL(`../../db/postgres-migrations/${filename}`, import.meta.url), 'utf8') }))) : []
}

const controlStripeMigrations = () => Promise.all(stripeBillingMigrations.map(async filename => ({ filename,
  sql: await readFile(new URL(`../../db/postgres-migrations/${filename}`, import.meta.url), 'utf8') })))
const controlAdminMigrations = () => Promise.all(adminAclMigrations.map(async filename => ({ filename,
  sql: await readFile(new URL(`../../db/postgres-migrations/${filename}`, import.meta.url), 'utf8') })))

export async function controlApprovedLedger(target, host) {
  const { plan } = await planFirstOpenRds0014({ host, databaseOid: '1', migratorRoleOid: '1', approvedUntil: '2099-01-01T00:00:00.000Z' },
    { region: target.scope.region, instanceId: target.rds.identifier, caSha256: target.rds.ca.sha256 })
  return [...plan.priorLedger, plan.migration, ...[...await controlResourceMigrations(target), ...await controlStripeMigrations(), ...await controlAdminMigrations()]
    .map(({ filename, sql }) => ({ filename, checksum: migrationChecksum(sql) }))]
}

function one(result, code) {
  requireState(result.rows?.length === 1, code)
  return result.rows[0]
}

async function checkedIdentity(client, role, readOnly, databaseOid) {
  const identity = one(await client.query(identitySql), 'CONTROL_CATALOG_IDENTITY')
  requireState(identity.db === database && identity.login === role && identity.role === role && identity.version === '160014' &&
    identity.port === 5432 && identity.tls === true && identity.recovery === false && identity.read_only === (readOnly ? 'on' : 'off') &&
    /^[1-9][0-9]{0,9}$/.test(identity.db_oid) && (!databaseOid || databaseOid === identity.db_oid), 'CONTROL_CATALOG_IDENTITY')
  return identity
}

async function inTransaction(connect, readOnly, work) {
  const client = await connect()
  let commitIssued = false
  try {
    await client.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN')
    await client.query(`${catalogPathSql}; SET LOCAL statement_timeout = '60s'; SET LOCAL lock_timeout = '5s'`)
    const result = await work(client)
    if (readOnly) await client.query('ROLLBACK')
    else {
      commitIssued = true
      requireState((await client.query('COMMIT')).command === 'COMMIT', 'CONTROL_COMMIT_UNCONFIRMED')
    }
    return result
  } catch (error) {
    if (commitIssued) throw Error('CONTROL_COMMIT_UNCONFIRMED')
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    await client.end().catch(() => {})
  }
}

const oidOf = (roles, role, login) => roles.find(row => row.name === role && row.login === login)?.oid

async function readWebPaymentReadAcl(client, role) {
  requireState(role === WEB_ROLE, 'CONTROL_WEB_PAYMENT_ROLE')
  const row = one(await client.query(`SELECT c.oid::text AS "tableOid",
      (c.relowner = actor.oid AND c.relkind = 'r') AS "paymentOwnerMatches",
      NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = web.oid) AS "directRole",
      pg_catalog.has_table_privilege(web.oid, c.oid, 'SELECT') AS "tableSelect",
      EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a
        WHERE a.grantee = web.oid AND a.grantor = actor.oid AND a.privilege_type = 'SELECT' AND NOT a.is_grantable) AS "legacyGrant",
      NOT pg_catalog.has_table_privilege(web.oid, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = 0 OR
          (a.grantee = web.oid AND (a.grantor <> actor.oid OR a.privilege_type <> 'SELECT' OR a.is_grantable))) AS "tableAclExact",
      NOT EXISTS (SELECT FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
        WHERE col.attrelid = c.oid AND col.attnum > 0 AND NOT col.attisdropped AND (a.grantee = 0 OR
          (a.grantee = web.oid AND (a.grantor <> actor.oid OR a.is_grantable OR
            a.privilege_type NOT IN ('SELECT','INSERT','UPDATE') OR
            (a.privilege_type = 'SELECT' AND col.attname::text <> ALL($2::text[])))))) AS "columnAclExact",
      (SELECT count(*) = cardinality($2::text[]) FROM pg_catalog.pg_attribute col
        WHERE col.attrelid = c.oid AND col.attnum > 0 AND NOT col.attisdropped AND col.attname::text = ANY($2::text[])
          AND pg_catalog.has_column_privilege(web.oid, c.oid, col.attnum, 'SELECT')) AS "selectCoverage"
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles actor ON actor.rolname = current_user
    JOIN pg_catalog.pg_roles web ON web.rolname = $1 WHERE c.oid = 'public.payment_records'::regclass`,
  [role, PAYMENT_SELECT_COLUMNS]), 'CONTROL_WEB_PAYMENT_ACL_DRIFT')
  requireState(row.paymentOwnerMatches === true && row.directRole === true && row.tableAclExact === true &&
    row.columnAclExact === true && row.selectCoverage === true && typeof row.tableSelect === 'boolean' &&
    row.tableSelect === row.legacyGrant, 'CONTROL_WEB_PAYMENT_ACL_DRIFT')
  return { tableOid: row.tableOid, mode: row.tableSelect ? 'legacy-table-select' : 'columns' }
}

async function readCatalog(client, readOnly, logins, databaseOid, later = []) {
  const { db_oid: oid } = await checkedIdentity(client, admin, readOnly, databaseOid)
  const catalog = one(await client.query(catalogSql), 'CONTROL_CATALOG_COUNTS')
  const expected = [migrator, ...Object.values(logins).map(pin => pin.role)]
  const { rows: roles } = await client.query(rolesSql, [expected])
  if (!catalog.has_ledger) {
    requireState(catalog.schemas === '0' && catalog.public_objects === '0' && roles.length === 0,
      'CONTROL_EMPTY_CATALOG_REQUIRED')
    return { mode: 'initialize', databaseOid: oid, appliedStripe: 0,
      ...(later.some(row => firstOpenLifecycleMigrations.includes(row.filename)) && { lifecycle: 'pending' }) }
  }
  const { rows } = await client.query('SELECT filename, checksum FROM public.schema_migrations ORDER BY filename')
  const lifecycleMigrations = later.filter(row => !adminAclMigrations.includes(row.filename) && !stripeBillingMigrations.includes(row.filename))
  const stripeMigrations = later.filter(row => stripeBillingMigrations.includes(row.filename))
  const appliedStripe = rows.filter(row => stripeBillingMigrations.includes(row.filename))
  const appliedAdmin = rows.filter(row => adminAclMigrations.includes(row.filename))
  requireState(appliedStripe.every((row, i) => row.filename === stripeMigrations[i]?.filename &&
    row.checksum === stripeMigrations[i]?.checksum), 'CONTROL_STRIPE_LEDGER_PARTIAL')
  const lifecycleExpected = lifecycleMigrations.length > 2
  let lifecycle
  let appliedLifecycle = 0
  if (lifecycleExpected) {
    const applied = rows.filter(row => firstOpenLifecycleMigrations.includes(row.filename))
    appliedLifecycle = applied.length
    requireState(appliedLifecycle !== 1 && applied.every((row, i) => row.filename === firstOpenLifecycleMigrations[i]),
      'CONTROL_FIRST_OPEN_LIFECYCLE_LEDGER_PARTIAL')
    lifecycle = appliedLifecycle === 0 ? 'pending' : appliedLifecycle === firstOpenLifecycleMigrations.length ? 'verified' : 'upgrade'
  }
  requireState(!appliedAdmin.length || appliedStripe.length === stripeBillingMigrations.length &&
    appliedAdmin.every((row, i) => row.filename === adminAclMigrations[i] &&
      row.checksum === later.find(expected => expected.filename === row.filename)?.checksum), 'CONTROL_ADMIN_ACL_LEDGER')
  await verifyFirstOpenRds0014Catalog(client, [...(lifecycleExpected ? lifecycleMigrations.slice(0, 2 + appliedLifecycle) : lifecycleMigrations),
    ...appliedStripe, ...appliedAdmin])
  const index = one(await client.query(readStripeIndexSql), 'CONTROL_STRIPE_ORDER_INDEX')
  const firstPurchasePredicate = index.predicate?.replace(/^\((.*)\)$/, '$1') === "order_type = 'new_subscription'::text"
  requireState(index.validKey === true && (firstPurchasePredicate ||
    (index.predicate === null && appliedStripe.length < 2)), 'CONTROL_STRIPE_ORDER_INDEX')
  if (appliedStripe.length >= 2) {
    const acl = one(await client.query(`SELECT
      pg_catalog.has_column_privilege($1, 'public.payment_records', 'stripe_subscription_snapshot', 'INSERT')
        AND NOT pg_catalog.has_column_privilege($1, 'public.payment_records', 'stripe_period_start', 'UPDATE')
        AND NOT pg_catalog.has_column_privilege($1, 'public.payment_records', 'stripe_period_end', 'UPDATE') AS "stripeWebAcl",
      pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_subscription_snapshot', 'SELECT')
        AND NOT pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_subscription_snapshot', 'UPDATE')
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_period_start', 'SELECT')
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_period_end', 'SELECT')
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_period_start', 'UPDATE')
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_period_end', 'UPDATE')
        AND pg_catalog.has_function_privilege($2, 'public.require_stripe_billing_write(boolean)', 'EXECUTE') AS "stripeWebhookAcl"`,
    [logins.web.role, logins.stripe.role]), 'CONTROL_STRIPE_COLUMN_ACL')
    requireState(acl.stripeWebAcl === true && acl.stripeWebhookAcl === true, 'CONTROL_STRIPE_COLUMN_ACL')
  }
  if (appliedStripe.length >= 3) {
    const { confirmationAcl } = one(await client.query(`SELECT
      pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_settlement_confirmation', 'SELECT')
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_settlement_confirmation', 'UPDATE')
        AND NOT pg_catalog.has_column_privilege($1, 'public.payment_records', 'stripe_settlement_confirmation', 'UPDATE') AS "confirmationAcl"`,
    [logins.web.role, logins.stripe.role]), 'CONTROL_STRIPE_CONFIRMATION_ACL')
    requireState(confirmationAcl === true, 'CONTROL_STRIPE_CONFIRMATION_ACL')
  }
  if (appliedStripe.length >= 4) {
    const { originalEventAcl, reviewAcl } = one(await client.query(`SELECT
      (SELECT pg_catalog.bool_and(pg_catalog.has_column_privilege($2, 'public.payment_webhook_events', name, 'SELECT'))
       FROM pg_catalog.unnest(ARRAY['provider','provider_event_id','event_type','processing_status','payload_hash',
         'purchase_order_id','checkout_session_id']::text[]) AS required(name)) AS "originalEventAcl",
      pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_review_reason', 'SELECT')
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_review_reason', 'UPDATE')
        AND NOT pg_catalog.has_column_privilege($1, 'public.payment_records', 'stripe_review_reason', 'UPDATE,INSERT')
        AND NOT pg_catalog.has_column_privilege($1, 'public.payment_records', 'stripe_settlement_confirmation', 'INSERT') AS "reviewAcl"`,
    [logins.web.role, logins.stripe.role]), 'CONTROL_STRIPE_ORIGINAL_EVENT_REVIEW_ACL')
    requireState(originalEventAcl === true && reviewAcl === true, 'CONTROL_STRIPE_ORIGINAL_EVENT_REVIEW_ACL')
  }
  if (appliedStripe.length === stripeBillingMigrations.length) {
    const { signedEventAcl } = one(await client.query(`SELECT
      NOT p.prosecdef
        AND pg_catalog.has_function_privilege($2, p.oid, 'EXECUTE')
        AND NOT pg_catalog.has_function_privilege($1, p.oid, 'EXECUTE')
        AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(
          COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
          WHERE a.grantee <> p.proowner AND NOT EXISTS (
            SELECT FROM pg_catalog.pg_roles r WHERE r.oid = a.grantee AND r.rolname = $2 AND NOT a.is_grantable))
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_original_event_sha256', 'SELECT')
        AND pg_catalog.has_column_privilege($2, 'public.payment_records', 'stripe_original_event_sha256', 'UPDATE')
        AND NOT pg_catalog.has_column_privilege($1, 'public.payment_records', 'stripe_original_event_sha256', 'SELECT,INSERT,UPDATE')
        AS "signedEventAcl"
      FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(
        'public.complete_portable_stripe_purchase(text,text,text,text,text,int,text,text,text,text,text)')`,
    [logins.web.role, logins.stripe.role]), 'CONTROL_STRIPE_SIGNED_EVENT_ACL')
    requireState(signedEventAcl === true, 'CONTROL_STRIPE_SIGNED_EVENT_ACL')
  }
  const paymentReadAcl = await readWebPaymentReadAcl(client, logins.web.role)
  requireState(appliedStripe.length < stripeBillingMigrations.length || paymentReadAcl.mode === 'columns', 'CONTROL_WEB_PAYMENT_ACL_DRIFT')
  const webAdminAclSha256 = appliedAdmin.length === adminAclMigrations.length ? await verifyWebAdministrationAcl(client, logins.web.role) : null
  if (appliedLifecycle >= 2) {
    const row = one(await client.query(`SELECT
      (SELECT count(*)::int FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.first_open_executions'::regclass
        AND NOT a.attisdropped AND a.attname = ANY($1::text[])
        AND pg_catalog.has_column_privilege($2, a.attrelid, a.attnum, 'SELECT')
        AND pg_catalog.has_column_privilege($2, a.attrelid, a.attnum, 'INSERT')
        AND NOT pg_catalog.has_column_privilege($2, a.attrelid, a.attnum, 'UPDATE')
        AND pg_catalog.has_column_privilege($3, a.attrelid, a.attnum, 'SELECT')) AS snapshots,
      EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.first_open_executions'::regclass
        AND tgname = 'first_open_execution_approval_snapshot_immutable' AND tgenabled IN ('O', 'A')) AS immutable,
      pg_catalog.has_table_privilege($3, pg_catalog.to_regclass('public.deployment_tenant_payment_bindings'), 'SELECT') AS "paymentRead",
      pg_catalog.has_table_privilege($3, pg_catalog.to_regclass('public.deployment_tenant_payment_bindings'),
        'INSERT,UPDATE,DELETE,TRUNCATE') AS "paymentWrite"`,
    [['binding_version', 'environment_id', 'environment_binding_sha256', 'approved_scope', 'approved_scope_sha256'],
      logins.web.role, logins.reader.role]), 'CONTROL_FIRST_OPEN_LIFECYCLE_CATALOG')
    requireState(row.snapshots === 5 && row.immutable === true && row.paymentRead === true && row.paymentWrite === false,
      'CONTROL_FIRST_OPEN_LIFECYCLE_CATALOG')
  }
  if (appliedLifecycle >= 3) {
    const source = await readFile(new URL(`../../db/postgres-migrations/${firstOpenLifecycleMigrations[2]}`, import.meta.url), 'utf8')
    const registerSha256 = migrationChecksum(source.split('$register$')[1])
    const readSha256 = migrationChecksum(source.split('$current$')[1])
    const row = one(await client.query(`WITH routines AS (
      SELECT p.* FROM pg_catalog.pg_proc p WHERE oid IN (
        to_regprocedure('public.register_tenant_payment_authorization(text,text,text,jsonb,text,text,text)'),
        to_regprocedure('public.read_current_tenant_payment_authorization(text,text,bigint)')
      )
    ) SELECT count(*)::int AS routines,
      bool_and(prosecdef AND proconfig = ARRAY['search_path=pg_catalog, pg_temp'] AND NOT EXISTS (
        SELECT FROM aclexplode(COALESCE(proacl, acldefault('f', proowner))) a WHERE a.grantee = 0)) AS secured,
      bool_and(has_function_privilege($1, oid, 'EXECUTE') = ($7::boolean OR proname = 'register_tenant_payment_authorization')
        AND has_function_privilege($2, oid, 'EXECUTE') = (proname = 'read_current_tenant_payment_authorization')
        AND NOT has_function_privilege($3, oid, 'EXECUTE') AND NOT has_function_privilege($4, oid, 'EXECUTE')) AS scoped,
      bool_and(encode(sha256(convert_to(replace(replace(prosrc, chr(13) || chr(10), chr(10)), chr(13), chr(10)), 'UTF8')), 'hex')
        = CASE WHEN proname = 'register_tenant_payment_authorization' THEN $5 ELSE $6 END) AS "exactBodies",
      NOT has_table_privilege($1, to_regclass('public.deployment_tenant_payment_bindings'), 'INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege($1, to_regclass('public.deployment_tenant_payment_bindings'), 'INSERT,UPDATE') AS "webNoDirectWrite"
      FROM routines`, [logins.web.role, logins.reader.role, logins.writer.role, logins.stripe.role, registerSha256, readSha256,
      appliedLifecycle >= 6]),
    'CONTROL_TENANT_PAYMENT_AUTHORIZATION_CATALOG')
    requireState(row.routines === 2 && row.secured === true && row.scoped === true && row.exactBodies === true && row.webNoDirectWrite === true,
      'CONTROL_TENANT_PAYMENT_AUTHORIZATION_CATALOG')
  }
  if (appliedLifecycle >= 4) {
    const row = one(await client.query(`SELECT to_regclass('public.deployment_tenant_retirements') IS NOT NULL AS present,
      (SELECT count(*)::int FROM pg_catalog.pg_trigger WHERE tgenabled IN ('O','A')
        AND tgfoid = to_regprocedure('public.guard_tenant_retirement()') AND (tgname, tgrelid) IN (
          ('app_instance_retirement_fence', 'public.app_instances'::regclass),
          ('instance_release_retirement_fence', 'deployment_release.instance_state'::regclass),
          ('deployment_job_retirement_fence', 'public.deployment_jobs'::regclass))) AS fences,
      NOT has_table_privilege($1, to_regclass('public.deployment_tenant_retirements'), 'INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_table_privilege($2, to_regclass('public.deployment_tenant_retirements'), 'INSERT,UPDATE,DELETE,TRUNCATE') AS "noRuntimeWrite"`,
    [logins.web.role, logins.writer.role]), 'CONTROL_TENANT_RETIREMENT_CATALOG')
    requireState(row.present === true && row.fences === 3 && row.noRuntimeWrite === true, 'CONTROL_TENANT_RETIREMENT_CATALOG')
  }
  if (appliedLifecycle >= 5) {
    const source = await readFile(new URL(`../../db/postgres-migrations/${firstOpenLifecycleMigrations[4]}`, import.meta.url), 'utf8')
    const guardSha256 = migrationChecksum(source.split('$failed_tenant_guard$')[1])
    const row = one(await client.query(`SELECT to_regclass('public.deployment_failed_tenant_retirements') IS NOT NULL AS present,
      (SELECT count(*)::int FROM pg_catalog.pg_trigger WHERE tgenabled IN ('O','A')
        AND tgfoid = to_regprocedure('public.guard_failed_tenant_retirement()') AND (tgname, tgrelid) IN (
          ('failed_tenant_instance_fence', 'public.app_instances'::regclass),
          ('failed_tenant_release_fence', 'deployment_release.instance_state'::regclass),
          ('failed_tenant_deployment_fence', 'public.app_instance_deployments'::regclass),
          ('failed_tenant_job_fence', 'public.deployment_jobs'::regclass),
          ('failed_tenant_resource_fence', 'public.deployment_tenant_resources'::regclass),
          ('failed_tenant_epoch_fence', 'public.deployment_tenant_external_operations'::regclass))) AS fences,
      (SELECT p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'] AND NOT EXISTS (
        SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee=0)
        AND encode(sha256(convert_to(replace(replace(p.prosrc, chr(13) || chr(10), chr(10)), chr(13), chr(10)), 'UTF8')), 'hex')=$3
        FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.guard_failed_tenant_retirement()')) AS "exactGuard",
      NOT has_table_privilege($1, to_regclass('public.deployment_failed_tenant_retirements'), 'INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege($1, to_regclass('public.deployment_failed_tenant_retirements'), 'INSERT,UPDATE')
        AND NOT has_table_privilege($2, to_regclass('public.deployment_failed_tenant_retirements'), 'INSERT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege($2, to_regclass('public.deployment_failed_tenant_retirements'), 'INSERT,UPDATE') AS "noRuntimeWrite"`,
    [logins.web.role, logins.writer.role, guardSha256]), 'CONTROL_FAILED_TENANT_RETIREMENT_CATALOG')
    requireState(row.present === true && row.fences === 6 && row.exactGuard === true && row.noRuntimeWrite === true,
      'CONTROL_FAILED_TENANT_RETIREMENT_CATALOG')
  }
  if (appliedLifecycle >= 6) {
    const row = one(await client.query(`SELECT
      (SELECT count(*)::int FROM pg_catalog.pg_attribute a
        WHERE a.attrelid='public.first_open_executions'::regclass AND NOT a.attisdropped AND a.attname=ANY($1::text[])
        AND has_column_privilege($2,a.attrelid,a.attnum,'SELECT') AND has_column_privilege($3,a.attrelid,a.attnum,'SELECT')
        AND NOT has_column_privilege($2,a.attrelid,a.attnum,'UPDATE')
        AND (a.attname='superseded_at' OR has_column_privilege($2,a.attrelid,a.attnum,'INSERT'))) AS "paymentColumns",
      (SELECT count(*)::int FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
        WHERE i.indrelid='public.first_open_executions'::regclass AND i.indisunique AND i.indisvalid
        AND c.relname IN ('first_open_executions_current_instance','first_open_executions_current_job','first_open_executions_current_deployment')
        AND pg_catalog.pg_get_expr(i.indpred,i.indrelid)='(superseded_at IS NULL)') AS "currentIndexes",
      (SELECT count(*)::int FROM pg_catalog.pg_proc p
        WHERE p.oid IN (to_regprocedure('public.first_open_payment_retryable(text)'),
          to_regprocedure('public.reopen_first_open_payment_approval(text,text,text,text)'))
        AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
        AND has_function_privilege($2,p.oid,'EXECUTE') AND NOT has_function_privilege($3,p.oid,'EXECUTE')
        AND NOT has_function_privilege($4,p.oid,'EXECUTE') AND NOT EXISTS (
          SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0)) AS "retryRoutines"`,
    [['tenant_payment_arn', 'tenant_payment_version_id', 'superseded_at'], logins.web.role, logins.reader.role, logins.writer.role]),
    'CONTROL_FIRST_OPEN_PAYMENT_RECOVERY_CATALOG')
    requireState(row.paymentColumns === 3 && row.currentIndexes === 3 && row.retryRoutines === 2,
      'CONTROL_FIRST_OPEN_PAYMENT_RECOVERY_CATALOG')
  }
  if (appliedLifecycle >= 7) {
    const required = Object.entries(writerLifecycleClaimRead).flatMap(([relation, columns]) => columns.map(column => ({ relation, column })))
    const row = one(await client.query(`SELECT
      (SELECT count(*)::int FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS g(relation text, "column" text)
        JOIN pg_catalog.pg_attribute a ON a.attrelid=pg_catalog.to_regclass(g.relation) AND a.attname=g."column"
        WHERE NOT a.attisdropped AND has_column_privilege($2,a.attrelid,a.attnum,'SELECT')) AS "claimColumns",
      NOT has_table_privilege($2,'public.first_open_executions','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') AS "writerLimited"`,
    [JSON.stringify(required), logins.writer.role]), 'CONTROL_FIRST_OPEN_WRITER_CLAIM_ACL')
    requireState(row.claimColumns === required.length && row.writerLimited === true, 'CONTROL_FIRST_OPEN_WRITER_CLAIM_ACL')
  }
  if (appliedLifecycle >= 8) {
    const migration = await readFile(new URL(`../../db/postgres-migrations/${firstOpenLifecycleMigrations[7]}`, import.meta.url), 'utf8')
    const digest = migrationChecksum(migration.split('$tenant_namespace$')[1])
    const row = one(await client.query(`SELECT EXISTS (
      SELECT FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgrelid='public.deployment_tenant_resources'::regclass AND t.tgname='first_open_tenant_namespace_guard'
        AND t.tgenabled IN ('O','A') AND t.tgtype=23 AND p.oid=to_regprocedure('public.guard_first_open_tenant_namespace()')
        AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND NOT EXISTS (
          SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee=0
        ) AND encode(sha256(convert_to(replace(replace(p.prosrc, chr(13) || chr(10), chr(10)), chr(13), chr(10)), 'UTF8')), 'hex')=$1
    ) AS "tenantNamespaceGuard"`, [digest]), 'CONTROL_FIRST_OPEN_TENANT_NAMESPACE_GUARD')
    requireState(row.tenantNamespaceGuard === true, 'CONTROL_FIRST_OPEN_TENANT_NAMESPACE_GUARD')
  }
  if (lifecycleMigrations.length) {
    const { present, readable, writable, writerCallable, readerCallable, writerDirectWrite } = one(await client.query(`SELECT
      pg_catalog.to_regclass('public.deployment_first_open_resource_bindings') IS NOT NULL AS present,
      pg_catalog.has_table_privilege($1, pg_catalog.to_regclass('public.deployment_first_open_resource_bindings'), 'SELECT') AS readable,
      pg_catalog.has_table_privilege($1, pg_catalog.to_regclass('public.deployment_first_open_resource_bindings'),
        'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') AS writable,
      pg_catalog.has_function_privilege($2,
        pg_catalog.to_regprocedure('public.persist_first_open_resource_binding(jsonb,jsonb,text)'), 'EXECUTE') AS "writerCallable",
      pg_catalog.has_function_privilege($1,
        pg_catalog.to_regprocedure('public.persist_first_open_resource_binding(jsonb,jsonb,text)'), 'EXECUTE') AS "readerCallable",
      (pg_catalog.has_table_privilege($2, pg_catalog.to_regclass('public.deployment_first_open_resource_bindings'),
        'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') OR
        pg_catalog.has_any_column_privilege($2, pg_catalog.to_regclass('public.deployment_first_open_resource_bindings'),
        'INSERT,UPDATE')) AS "writerDirectWrite"`,
    [logins.reader.role, logins.writer.role]), 'CONTROL_FIRST_OPEN_RESOURCE_BINDINGS')
    requireState(present && readable && writable === false && writerCallable === true && readerCallable === false &&
      writerDirectWrite === false, 'CONTROL_FIRST_OPEN_RESOURCE_BINDINGS')
  }
  const migratorRoleOid = oidOf(roles, migrator, false)
  requireState(roles.length === expected.length && migratorRoleOid &&
    Object.values(logins).every(pin => oidOf(roles, pin.role, true)), 'CONTROL_RUNTIME_ROLES_UNCONFIRMED')
  return { mode: 'verify', databaseOid: oid, migratorRoleOid, roleOids: Object.fromEntries(roles.map(role => [role.name, role.oid])),
    appliedStripe: appliedStripe.length, appliedAdmin: appliedAdmin.length, paymentReadAcl, webAdminAclSha256,
    ...(lifecycleExpected && { lifecycle, appliedLifecycle }) }
}

// Use a SCRAM verifier so ALTER ROLE never sends plaintext passwords as SQL text.
function scram(password) {
  requireState(/^[A-Za-z0-9_-]{24,128}$/.test(password), 'CONTROL_FIRST_LOGIN_PASSWORD_FORMAT')
  const salt = randomBytes(16)
  const salted = pbkdf2Sync(password, salt, 4096, 32, 'sha256')
  const key = name => createHmac('sha256', salted).update(name).digest()
  return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${createHash('sha256').update(key('Client Key')).digest('base64')}:${key('Server Key').toString('base64')}`
}

function fixture(owner) {
  const suffix = owner.slice(0, 24)
  return { workspaceId: 'wsp_' + suffix, orderId: 'ord_' + suffix, orderStatus: 'draft', paymentRecordId: 'pay_' + suffix,
    paymentStatus: 'pending', amount: 100, currency: 'CAD' }
}

function acceptanceIdentity(owner) {
  const suffix = owner.slice(0, 24)
  return { user: 'usr_' + suffix, id: 'ses_' + suffix, email: `${suffix}@acceptance.invalid` }
}

function targetEnvironment(target) {
  return { id: 'env_' + target.owner.slice(0, 24), key: target.scope.environment, account: target.scope.account,
    region: target.scope.region, cellKey: target.names.cellCluster, tenantDomain: target.edge.tenantDomain,
    platformDomain: target.edge.domain }
}

async function registerTargetEnvironment(client, expected, stamp) {
  const { id, key, account, region, cellKey, tenantDomain, platformDomain } = expected
  const seeded = one(await client.query(readEnvironmentSql, [[historicalEnvironmentId]]), 'CONTROL_BASELINE_ENVIRONMENT_REQUIRED')
  requireState(seeded.id === historicalEnvironmentId && seeded.status === 'active' && seeded.applyEnabled === 0,
    'CONTROL_BASELINE_ENVIRONMENT_REQUIRED')
  // The archived Sandbox record still identifies its original environment. Keep the exact legacy lane when requested.
  if (seeded.key === key) {
    requireState(seeded.account === account && seeded.region === region && seeded.cellKey === cellKey && seeded.tenantDomain === tenantDomain,
      'CONTROL_LEGACY_ENVIRONMENT_KEY_RESERVED')
    requireState((await client.query(`UPDATE public.deployment_environments
      SET policy = jsonb_set(policy::jsonb, '{platformDomain}', to_jsonb($2::text))::text, updated_at = $3 WHERE id = $1`,
    [historicalEnvironmentId, platformDomain, stamp])).rowCount === 1, 'CONTROL_TARGET_ENVIRONMENT_WRITE')
    return historicalEnvironmentId
  }
  requireState((await client.query(`UPDATE public.deployment_environments SET status = 'inactive', updated_at = $2 WHERE id = $1`,
    [historicalEnvironmentId, stamp])).rowCount === 1, 'CONTROL_BASELINE_ENVIRONMENT_WRITE')
  requireState((await client.query(`INSERT INTO public.deployment_environments
    (id,key,name,kind,driver,expected_account_id,region,cell_key,base_domain,apply_enabled,policy,status,admission_changed_at,created_at,updated_at)
    SELECT $1,$2,$2,'aws_production',driver,$3,$4,$5,$6,0,
      jsonb_set(policy::jsonb, '{platformDomain}', to_jsonb($7::text))::text,'active',$8,$8,$8
    FROM public.deployment_environments WHERE id = $9`,
  [id, key, account, region, cellKey, tenantDomain, platformDomain, stamp, historicalEnvironmentId])).rowCount === 1,
  'CONTROL_TARGET_ENVIRONMENT_WRITE')
  return id
}

async function verifyTargetEnvironment(client, expected, target, foundation) {
  const { rows } = await client.query(readEnvironmentSql, [[historicalEnvironmentId, expected.id]])
  const legacy = rows.find(row => row.id === historicalEnvironmentId)
  const active = one({ rows: rows.filter(row => row.status === 'active') }, 'CONTROL_TARGET_ENVIRONMENT_COUNT')
  const inLegacyLane = active.id === historicalEnvironmentId
  const { applyEnabled, kind, status, ...actual } = active
  requireState(applyEnabled === 0 && hash(actual) === hash({ ...expected, ...(inLegacyLane && { id: historicalEnvironmentId }) }) &&
    (inLegacyLane ? kind === 'aws_sandbox' : kind === 'aws_production' && legacy?.status === 'inactive' && legacy.applyEnabled === 0),
  'CONTROL_TARGET_ENVIRONMENT_READBACK')
  let firstOpenEnvironment
  if (target?.firstOpen) {
    firstOpenEnvironment = bindPermanentFirstOpenEnvironment(target, foundation, active.id)
    const actual = one(await client.query(readFirstOpenEnvironmentSql, [active.id]), 'CONTROL_FIRST_OPEN_READBACK')
    requireState(hash(actual.binding) === hash(firstOpenEnvironment), 'CONTROL_FIRST_OPEN_READBACK')
    const cell = one(await client.query(readFirstOpenCellBindingSql, [active.id]), 'CONTROL_FIRST_OPEN_CELL_READBACK')
    requireState(hash(cell) === hash({ workerRoleArn: firstOpenEnvironment.provisionerRoleArn,
      cloudFormationRoleArn: firstOpenEnvironment.cloudFormationRoleArn, status: 'active',
      parameters: permanentFirstOpenTenantParameters(target, foundation, firstOpenEnvironment) }), 'CONTROL_FIRST_OPEN_CELL_READBACK')
  }
  return { ...active, historicalSandboxStatus: legacy.status, ...(firstOpenEnvironment && { firstOpenEnvironment }) }
}

async function verifyBusinessSchemas(client, tables) {
  const { rows } = await client.query(readBusinessSchemasSql, [tables])
  requireState(rows.length === tables.length && rows.every(row => row.schema === 'public') &&
    hash(rows.map(row => row.name).sort()) === hash(tables), 'CONTROL_BASELINE_SCHEMA_READBACK')
  return { schema: 'public', tableCount: rows.length }
}

async function seedAcceptance(client, target, record, sessionToken, stamp) {
  requireState(/^[a-f0-9]{64}$/.test(sessionToken ?? ''), 'CONTROL_ACCEPTANCE_TOKEN_REQUIRED')
  const { workspaceId, orderId, paymentRecordId, amount, currency } = record
  const { user, id, email } = acceptanceIdentity(target.owner)
  const suffix = target.owner.slice(0, 24), plan = 'plan_' + suffix
  const product = 'prd_restaurant_order_system', version = 'tplver_restaurant_standard_v1'
  await client.query("INSERT INTO public.users(id,email,name,created_at,updated_at) VALUES($1,$2,'Deployment acceptance',$3,$3)",
    [user, email, stamp])
  await client.query(`INSERT INTO public.plans(id,product_id,template_version_id,name,price_amount,currency,billing_interval,created_at,updated_at)
    VALUES($1,$2,$3,'Deployment acceptance',$4,$5,'monthly',$6,$6)`, [plan, product, version, amount, currency, stamp])
  await client.query("INSERT INTO public.workspaces(id,name,owner_id,created_at,updated_at) VALUES($1,'Deployment acceptance',$2,$3,$3)",
    [workspaceId, user, stamp])
  await client.query("INSERT INTO public.workspace_members(id,workspace_id,user_id,role,joined_at) VALUES($1,$2,$3,'owner',$4)",
    ['mem_' + suffix, workspaceId, user, stamp])
  await client.query(`INSERT INTO public.payment_records(id,workspace_id,amount,currency,payment_method,recorded_by_user_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'manual',$5,$6,$6)`, [paymentRecordId, workspaceId, amount, currency, user, stamp])
  await client.query(`INSERT INTO public.subscription_purchase_orders
    (id,workspace_id,product_id,plan_id,template_version_id,payment_record_id,amount,currency,billing_interval,created_by_user_id,created_at,updated_at,provider,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'monthly',$9,$10,$10,'manual','draft')`, [orderId, workspaceId, product, plan, version, paymentRecordId, amount, currency, user, stamp])
  await client.query(`INSERT INTO public.auth_sessions(id,user_id,token_hash,expires_at,last_seen_at,created_at) VALUES($1,$2,$3,$4,$5,$5)`,
    [id, user, sha256(sessionToken), stamp + acceptanceTtlMs, stamp])
}

function timestamp(value) {
  const time = Number(value)
  requireState(typeof value === 'string' && /^[0-9]+$/.test(value) && Number.isSafeInteger(time), 'CONTROL_ACCEPTANCE_SESSION_TIMES')
  return time
}

async function readAcceptanceSession(client, target, record, tokenHash) {
  const { user, id, email } = acceptanceIdentity(target.owner)
  const storedOrder = one(await client.query(readRecordSql, [record.workspaceId, record.orderId]), 'CONTROL_ACCEPTANCE_RECORD')
  requireState(hash(storedOrder) === hash(record), 'CONTROL_ACCEPTANCE_RECORD')
  const row = one(await client.query(readSessionSql, [user, record.workspaceId, record.orderId, tokenHash, id, email]),
    'CONTROL_ACCEPTANCE_ACCOUNT_UNCONFIRMED')
  const session = row.expiresAt === null ? null : { expiresAt: timestamp(row.expiresAt), issuedAt: timestamp(row.issuedAt) }
  requireState(!session || session.expiresAt - session.issuedAt === acceptanceTtlMs, 'CONTROL_ACCEPTANCE_SESSION_TIMES')
  return { session, tokenMatches: row.tokenMatches === true }
}

export async function inspectControlFoundation({ config, target, request, now }) {
  const { scope } = target
  const { control } = targetReleaseInputs(config.target, target)
  const cloud = createPermanentCloud({ scope, target, inputs: { network: target.network, databases: target.rds, roles: target.roles }, request })
  const { environment, release } = await cloud.inspect()
  requireState(control && environment?.ready && (!control.host || environment.rds.host === control.host), 'CONTROL_FOUNDATION_REQUIRED')
  await verifyControlSecretPins({ request, scope, control, target, enableOpening: Boolean(target.firstOpen) })
  const firstOpenInputs = await verifyPermanentFirstOpenInputs(request, target)
  const stripeDeployment = await readRunningStripe(request, release)
  requireStripeTransition(stripeDeployment, target, { receipt: config.controlReceipt?.stripeDrain, now })
  const stripeDrainTask = platformStripeSettings(target)?.draining && stripeDeployment?.draining
    ? await readStripeDrainTask(request, release) : null
  const legacyOpeningSource = legacyWebOpeningSource(release)
  return { environment, release: Boolean(release), firstOpenInputs: firstOpenInputs ?? null,
    ...(stripeDeployment && { stripeDeployment }), ...(stripeDrainTask && { stripeDrainTask }),
    ...(legacyOpeningSource && { legacyOpeningSource }) }
}

export async function createControlAdapter({ config, scope, request, transport, privateHandoff }) {
  const target = readPermanentTarget(config.target)
  const { control: controlInput } = targetReleaseInputs(config.target, target)
  requireState(controlInput && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'PLATFORM_CONTROL_TARGET_REQUIRED')
  const control = { ...controlInput }
  const managed = checkManagedControlPreparation(config, target)
  requireState(!privateHandoff || managed, 'CONTROL_PREPARATION_RECEIPT_MISMATCH')
  const base = normalizeMigrationSql(await readFile(new URL('../../db/postgres-schema.sql', import.meta.url), 'utf8')).trim()
  requireState(base.startsWith('BEGIN;') && base.endsWith('COMMIT;'), 'CONTROL_BASELINE_TRANSACTION')
  const baseline = base.slice('BEGIN;'.length, -'COMMIT;'.length)
  const tables = [...baseline.matchAll(/^CREATE TABLE ([a-z][a-z0-9_]*)\s*\(/gm)].map(match => match[1]).sort()
  requireState(tables.length > 0 && new Set(tables).size === tables.length, 'CONTROL_BASELINE_TABLES')
  const record = fixture(target.owner)
  const registration = targetEnvironment(target)
  const purchaseMode = platformPurchaseMode(target)
  const needsTenantRelease = Boolean(purchaseMode || target.firstOpen?.enabled)
  const now = transport?.now ?? Date.now
  const portable = { region: scope.region, instanceId: target.rds.identifier, caSha256: target.rds.ca.sha256 }
  let ca, adminUrl, actualEnvironment
  async function connect(url, login) {
    if (transport && !managed) return transport.connectControl({ role: login, host: control.host, database })
    ca ??= managed ? await readControlCa(request, target, Boolean(privateHandoff)) : await readFile(process.env.TECHLONG_PLATFORM_RDS_CA_FILE, 'utf8')
    checkRdsCaBytes(ca, { region: scope.region, expectedSha256: target.rds.ca.sha256 })
    const connection = readRdsControlDatabaseTarget({ AWS_REGION: scope.region, TECHLONG_SAAS_CONTROL_RDS_HOST: control.host,
      TECHLONG_SAAS_CONTROL_RDS_DATABASE: database, TECHLONG_SAAS_CONTROL_RDS_URL: url })
    requireState(connection.user === login, 'CONTROL_CONNECTION_ROLE')
    if (transport) return transport.connectControl({ role: login, host: control.host, database, managed: true })
    const { Client } = createRequire(import.meta.url)('pg')
    const client = new Client({ ...rdsControlPoolOptions(connection, ca), application_name: 'techlong-platform-control-setup', query_timeout: 75_000 })
    await client.connect()
    return client
  }
  const connectAdmin = async () => {
    if (managed) adminUrl ??= await managedAdminUrl(request, target, managed, actualEnvironment, privateHandoff?.master)
    return connect(managed ? adminUrl : process.env.TECHLONG_PLATFORM_CONTROL_ADMIN_RDS_URL, admin)
  }
  const acceptanceToken = nonce => managed ? managedAcceptanceToken(request, target, control, managed, nonce) :
    transport?.acceptanceToken ?? process.env.TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN
  const acceptanceNonce = config.controlReceipt?.acceptanceNonce ?? managed?.acceptanceNonce
  const resourceMigrations = await controlResourceMigrations(target)
  const stripeMigrations = await controlStripeMigrations()
  const adminMigrations = await controlAdminMigrations()
  const later = [...resourceMigrations, ...stripeMigrations, ...adminMigrations].map(({ filename, sql }) => ({ filename, checksum: migrationChecksum(sql) }))
  let migrationPlan
  async function assertNoUnresolvedLegacyExecution(client) {
    const row = one(await client.query(`SELECT NOT EXISTS (
      SELECT 1 FROM public.first_open_executions e JOIN public.deployment_jobs j ON j.id = e.job_id
      WHERE j.status IN ('pending', 'running') OR e.dispatch_outcome = 'unknown'
    ) AS ready`), 'CONTROL_FIRST_OPEN_LEGACY_EXECUTIONS')
    requireState(row.ready === true, 'CONTROL_FIRST_OPEN_UNRESOLVED_LEGACY_EXECUTION')
  }
  async function inspectCatalog(client, readOnly, environment, databaseOid, tenantRelease) {
    const catalog = await readCatalog(client, readOnly, control.logins, databaseOid, later)
    if (catalog.mode === 'verify' && catalog.lifecycle === 'pending') await assertNoUnresolvedLegacyExecution(client)
    if (target.firstOpen) {
      catalog.releaseDirectory = await readPermanentReleaseDirectory(client, tenantRelease, control.logins)
      requireState(catalog.releaseDirectory.schema === 'verified' || (catalog.appliedLifecycle ?? 0) < 4,
        'CONTROL_RELEASE_CATALOG_REQUIRED')
    }
    if (!purchaseMode) return catalog
    const binding = catalog.mode === 'verify' ? (await verifyTargetEnvironment(client, registration, target, environment)).firstOpenEnvironment :
      bindPermanentFirstOpenEnvironment(target, environment, scope.environment === 'aws-sandbox-ca-central-1' ? historicalEnvironmentId : registration.id)
    const purchase = await readPermanentPurchaseCatalog(client, target, binding)
    requireState(catalog.mode !== 'initialize' || purchase.state === 'absent', 'CONTROL_PURCHASE_UNEXPECTED_ON_EMPTY')
    return { ...catalog, purchase: { ...purchase, sha256: permanentPurchaseDigest(target, binding) } }
  }
  async function inspectFoundation() {
    const { environment, release, firstOpenInputs, stripeDeployment, stripeDrainTask, legacyOpeningSource } = privateHandoff?.foundation ??
      await inspectControlFoundation({ config, target, request, now })
    requireState(environment?.ready && (control.host === undefined || environment.rds.host === control.host), 'CONTROL_FOUNDATION_REQUIRED')
    control.host = environment.rds.host
    actualEnvironment = environment
    const projection = { stackId: environment.stackId, cellStackId: environment.cellStackId, rds: environment.rds }
    if (firstOpenInputs) Object.assign(projection, { ready: environment.ready, ingress: environment.ingress, media: environment.media,
      bindings: { Cluster: environment.bindings.Cluster }, publicSubnets: environment.publicSubnets, firstOpenInputs })
    return { environment: projection, release, stripeDeployment, stripeDrainTask, legacyOpeningSource }
  }

  async function readStripeDrain(client, task) {
    if (!task) return null
    const { user, email } = acceptanceIdentity(target.owner)
    const counts = one(await client.query(platformStripeDrainSql,
    [record.orderId, record.workspaceId, record.paymentRecordId, user, email, record.amount, record.currency]),
    'STRIPE_DRAIN_CONTROL_READBACK')
    requireState(counts.acceptanceVerified === true, 'STRIPE_DRAIN_ACCEPTANCE_BINDING')
    requireState(['purchaseOrders', 'checkouts', 'webhooks'].every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0),
      'STRIPE_DRAIN_CONTROL_READBACK')
    return { ...task, purchaseOrders: counts.purchaseOrders, checkouts: counts.checkouts, webhooks: counts.webhooks }
  }

  async function readStripeDrainAcl(client) {
    const columns = Object.entries(platformStripeDrainColumns).flatMap(([table, names]) =>
      names.map(name => `('${table}', '${name}')`)).join(', ')
    return one(await client.query(`SELECT bool_and(pg_catalog.has_column_privilege($1, 'public.' || t.relation, t.column_name, 'SELECT'))
      AS "stripeDrainAcl" FROM (VALUES ${columns}) AS t(relation, column_name)`, [control.logins.stripe.role]),
    'STRIPE_DRAIN_ACL_READBACK').stripeDrainAcl === true
  }

  async function inspect() {
    const { environment, release, stripeDeployment, stripeDrainTask, legacyOpeningSource } = await inspectFoundation()
    const bindings = { host: environment.rds.host, databaseOid: '1', migratorRoleOid: '1', approvedUntil: '2099-01-01T00:00:00.000Z' }
    migrationPlan ??= (await planFirstOpenRds0014(bindings, portable)).plan
    const ledger = [...migrationPlan.priorLedger, migrationPlan.migration, ...later]
    const verified = needsTenantRelease ? (privateHandoff ? privateHandoff.tenantRelease : await verifyPermanentTenantRelease(request, target.firstOpen, now)) : null
    requireState(!needsTenantRelease || verified, 'CONTROL_TENANT_RELEASE_REVIEW_REQUIRED')
    const tenantRelease = verified?.release ?? null
    const { catalog, stripeDrain, stripeDrainAcl, legacyOpeningFence } = await inTransaction(connectAdmin, true, async client => ({
      catalog: await inspectCatalog(client, true, environment, undefined, tenantRelease), stripeDrain: await readStripeDrain(client, stripeDrainTask),
      stripeDrainAcl: stripeDrainTask && await readStripeDrainAcl(client),
      legacyOpeningFence: legacyOpeningSource && await readLegacyWebOpeningFence(client, legacyOpeningSource),
    }))
    requireState(!verified || now() < verified.validUntil || catalog.releaseDirectory?.record === 'verified',
      'CONTROL_TENANT_RELEASE_REVIEW_EXPIRED')
    requireState(catalog.mode !== 'initialize' || !release && !config.controlReceipt, 'CONTROL_INITIALIZATION_WITH_LIVE_WEB')
    if (config.controlReceipt?.migrationBinding?.databaseOid) requireState(
      String(catalog.databaseOid) === String(config.controlReceipt.migrationBinding.databaseOid), 'CONTROL_EXISTING_DATABASE_OID_CHANGED')
    requireState(catalog.purchase?.state !== 'mode-change' || !release || stripeDeployment?.enabled === false,
      'STRIPE_ACTIVE_MODE_CHANGE_REQUIRES_DRAIN')
    return { environment, catalog, record, registration, tenantRelease, ...(stripeDrain && { stripeDrain, stripeDrainAcl }),
      ...(legacyOpeningSource && { legacyOpeningSource, legacyOpeningFence }),
      baselineSha256: sha256(baseline), ledger, pinsSha256: hash(control.logins) }
  }

  async function registerRelease(client, release) {
    if (release) {
      requireState(now() < target.firstOpen.tenantReleaseCandidate.build.validUntil, 'CONTROL_TENANT_RELEASE_REVIEW_EXPIRED')
      await registerPermanentTenantRelease(client, release)
    }
  }

  async function inspectRenewal(tokenHash = null) {
    const { environment } = await inspectFoundation()
    const { catalog, session, tokenMatches } = await inTransaction(connectAdmin, true, async client => ({
      catalog: await readCatalog(client, true, control.logins, undefined, later), ...await readAcceptanceSession(client, target, record, tokenHash),
    }))
    requireState(catalog.mode === 'verify', 'CONTROL_ACCEPTANCE_DATABASE_NOT_READY')
    return { binding: { action: renewalAction, environment, registration, databaseOid: catalog.databaseOid, record }, session, tokenMatches }
  }

  async function planRenewal(nonce) {
    const { binding, session } = await inspectRenewal()
    requireState(!session || session.expiresAt <= now(), 'CONTROL_ACCEPTANCE_SESSION_STILL_ACTIVE')
    requireState(nonce === undefined || managed && /^[a-f0-9]{64}$/.test(nonce) && nonce !== acceptanceNonce,
      'CONTROL_ACCEPTANCE_NONCE_INVALID')
    return { ...binding, previous: session, lifetimeSeconds: acceptanceTtlMs / 1000,
      ...(managed && { acceptanceNonce: nonce ?? randomBytes(32).toString('hex') }) }
  }

  async function renewalTokenHash(nonce) {
    const token = await acceptanceToken(nonce)
    requireState(/^[a-f0-9]{64}$/.test(token ?? ''), 'CONTROL_ACCEPTANCE_TOKEN_REQUIRED')
    return sha256(token)
  }

  async function confirmRenewal(approved) {
    const tokenHash = await renewalTokenHash(approved.acceptanceNonce)
    const { previous, lifetimeSeconds, acceptanceNonce, ...binding } = approved
    const actual = await inspectRenewal(tokenHash)
    requireState(hash(actual.binding) === hash(binding) && lifetimeSeconds === acceptanceTtlMs / 1000,
      'APPROVED_CONTROL_TARGET_CHANGED')
    if (hash(actual.session) === hash(previous)) {
      requireState(!actual.tokenMatches, 'CONTROL_ACCEPTANCE_REUSE_TOKEN')
      requireState(!previous || previous.expiresAt <= now(), 'CONTROL_ACCEPTANCE_SESSION_STILL_ACTIVE')
      return { tokenHash, renewed: null }
    }
    requireState(actual.tokenMatches && actual.session && actual.session.expiresAt > now() &&
      (!previous || actual.session.issuedAt >= previous.expiresAt), 'APPROVED_CONTROL_SESSION_CHANGED')
    return { tokenHash, renewed: actual.session }
  }

  async function renew(approved, writeOnce) {
    const { tokenHash, renewed } = await confirmRenewal(approved)
    const result = (session, writes) => ({ ok: true, outcome: writes ? 'CONTROL_ACCEPTANCE_SESSION_RENEWED' : 'CONTROL_ACCEPTANCE_SESSION_ALREADY_RENEWED',
      writes, workspaceId: record.workspaceId, orderId: record.orderId, expiresAt: new Date(session.expiresAt).toISOString(),
      ...(managed && { acceptanceNonce: approved.acceptanceNonce }) })
    if (renewed) return result(renewed, 0)
    const { id, user } = acceptanceIdentity(target.owner)
    const expected = await writeOnce(renewalAction, approved, () => inTransaction(connectAdmin, false, async client => {
      await checkedIdentity(client, admin, false, approved.databaseOid)
      requireState(one(await client.query(controlLockSql), 'CONTROL_SETUP_LOCK').locked, 'CONTROL_SETUP_LOCK')
      const before = await readAcceptanceSession(client, target, record, tokenHash)
      const issuedAt = now()
      requireState(hash(before.session) === hash(approved.previous) && !before.tokenMatches &&
        (!before.session || before.session.expiresAt <= issuedAt), 'APPROVED_CONTROL_SESSION_CHANGED')
      const expiresAt = issuedAt + acceptanceTtlMs
      const row = one(await client.query(writeSessionSql, [id, user, tokenHash, expiresAt, issuedAt, approved.previous?.expiresAt ?? null]),
        'CONTROL_ACCEPTANCE_SESSION_WRITE')
      requireState(row.id === id, 'CONTROL_ACCEPTANCE_SESSION_WRITE')
      return { issuedAt, expiresAt }
    }))
    const independent = await inTransaction(connectAdmin, true, async client => {
      await checkedIdentity(client, admin, true, approved.databaseOid)
      return readAcceptanceSession(client, target, record, tokenHash)
    })
    requireState(independent.tokenMatches && hash(independent.session) === hash(expected), 'CONTROL_ACCEPTANCE_SESSION_READBACK')
    return result(independent.session, 1)
  }
  async function urls() {
    return Object.fromEntries(await Promise.all(Object.entries(control.logins).map(async ([name, pin]) =>
      [name, await readControlLogin(request, scope, control, pin)])))
  }
  return { identity: () => readAwsIdentity(request), inspect, planRenewal, confirmRenewal, renew, async finish(approved, writeOnce) {
    const { databaseOid } = approved.catalog
    let initiated = false
    let initializes = false
    const result = (ok, code, proof) => ({ ok, outcome: code, writes: initiated ? 1 : 0, hold: !ok && initiated, ...proof })
    try {
      const actual = await inspect()
      requireState(hash(actual.environment) === hash(approved.environment) && actual.catalog.databaseOid === databaseOid &&
        actual.baselineSha256 === approved.baselineSha256 && actual.pinsSha256 === approved.pinsSha256 &&
        hash(actual.ledger) === hash(approved.ledger) && hash(actual.tenantRelease) === hash(approved.tenantRelease),
      'APPROVED_CONTROL_TARGET_CHANGED')
      requireState(hash(actual.stripeDrain ?? null) === hash(approved.stripeDrain ?? null), 'STRIPE_DRAIN_READBACK_CHANGED')
      requireState(hash(actual.legacyOpeningSource ?? null) === hash(approved.legacyOpeningSource ?? null),
        'LEGACY_OPENING_FENCE_SCOPE_CHANGED')
      if (actual.legacyOpeningSource) requireState(actual.legacyOpeningFence.idle, 'WEB_OPENING_IN_PROGRESS')
      const credentials = await urls()
      requireState(new Set(Object.values(credentials).map(({ login }) => login.password)).size === Object.keys(credentials).length,
        'CONTROL_LOGIN_PASSWORD_COLLISION')
      if (actual.catalog.mode === 'initialize') {
        requireState(approved.catalog.mode === 'initialize', 'APPROVED_CONTROL_CATALOG_CHANGED')
        const token = await acceptanceToken(acceptanceNonce)
        requireState(/^[a-f0-9]{64}$/.test(token ?? ''), 'CONTROL_ACCEPTANCE_TOKEN_REQUIRED')
        const roleBindings = Object.values(control.logins)
        const roleSql = Object.keys(credentials).map(name => {
          const { login } = credentials[name]
          return `ALTER ROLE ${quote(login.user)} LOGIN PASSWORD '${scram(login.password)}'`
        })
        await writeOnce('initialize-control', approved, async () => {
          initiated = true
          await inTransaction(connectAdmin, false, async client => {
            requireState(one(await client.query(controlLockSql), 'CONTROL_SETUP_LOCK').locked, 'CONTROL_SETUP_LOCK')
            requireState((await readCatalog(client, false, control.logins, databaseOid, later)).mode === 'initialize', 'CONTROL_EMPTY_CATALOG_REQUIRED')
            // An implicit pg_catalog remains first for lookup while unqualified CREATE uses public.
            await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC')
            await client.query('SET LOCAL search_path = public, pg_temp')
            const path = one(await client.query('SELECT pg_catalog.current_schema() AS schema, (pg_catalog.current_schemas(true))[1] AS first'),
              'CONTROL_BASELINE_SEARCH_PATH')
            requireState(path.schema === 'public' && path.first === 'pg_catalog', 'CONTROL_BASELINE_SEARCH_PATH')
            await client.query(baseline)
            await client.query(catalogPathSql)
            await verifyBusinessSchemas(client, tables)
            const stamp = now()
            const environmentId = await registerTargetEnvironment(client, registration, stamp)
            let binding
            if (target.firstOpen) {
              binding = bindPermanentFirstOpenEnvironment(target, approved.environment, environmentId)
              requireState((await client.query(`UPDATE public.deployment_environments
                SET policy = jsonb_set(policy::jsonb, '{firstOpenEnvironment}', $2::jsonb)::text
                WHERE id = $1 AND status = 'active'`, [environmentId, JSON.stringify(binding)])).rowCount === 1,
              'CONTROL_FIRST_OPEN_REGISTRATION')
              requireState((await client.query(`INSERT INTO public.deployment_environment_bindings
                (environment_id,worker_role_arn,cloudformation_role_arn,tenant_stack_parameters,status,created_at,updated_at)
                VALUES ($1,$2,$3,$4,'active',$5,$5)`, [environmentId, binding.provisionerRoleArn, binding.cloudFormationRoleArn,
                JSON.stringify(permanentFirstOpenTenantParameters(target, approved.environment, binding)), stamp])).rowCount === 1,
              'CONTROL_FIRST_OPEN_CELL_REGISTRATION')
            }
            await verifyTargetEnvironment(client, registration, target, approved.environment)
            await client.query('CREATE TABLE public.schema_migrations(filename text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL)')
            await client.query('INSERT INTO public.schema_migrations SELECT * FROM unnest($1::text[], $2::text[], $3::bigint[])',
              [actual.ledger.map(row => row.filename), actual.ledger.map(row => row.checksum), actual.ledger.map(() => stamp)])
            const [createWebRole, ...webGrants] = WEB_ROLE_STATEMENTS
            await client.query(createWebRole)
            for (const role of [migrator, ...roleBindings.filter(pin => pin.role !== control.logins.web.role).map(pin => pin.role)]) {
              await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT`)
            }
            if (target.firstOpen) {
              await client.query(`CREATE ROLE ${releaseOwnerRole} NOLOGIN NOINHERIT`)
              await installPermanentReleaseDirectory(client)
            }
            for (const sql of webGrants) await client.query(sql)
            await client.query(`REVOKE CONNECT ON DATABASE techlong_control FROM PUBLIC;
              GRANT CONNECT ON DATABASE techlong_control TO ${roleBindings.map(pin => quote(pin.role)).join(', ')};
              GRANT SELECT ON public.subscription_purchase_orders TO ${quote(control.logins.web.role)}`)
            for (const sql of roleSql) await client.query(sql)
            if (resourceMigrations.length) {
              for (const { sql } of resourceMigrations.slice(0, 2)) await client.query(sql)
              await client.query(firstOpenRdsControlGrantPlan({ portable: true }).sql
                .replace(/^BEGIN;\nSET LOCAL search_path = pg_catalog;\n/, '').replace(/COMMIT;\n$/, ''))
              for (const { sql } of resourceMigrations.slice(2)) await client.query(sql)
            }
            if (purchaseMode) {
              requireState(permanentPurchaseDigest(target, binding) === approved.catalog.purchase?.sha256, 'CONTROL_PURCHASE_APPROVAL_CHANGED')
              for (const sql of portableFirstPurchaseInstallStatements(binding, purchaseMode)) await client.query(sql)
            }
            for (const { sql } of stripeMigrations) await client.query(sql)
            for (const { sql } of adminMigrations) await client.query(sql)
            await seedAcceptance(client, target, record, token, stamp)
            await registerRelease(client, actual.tenantRelease)
            const installed = await inspectCatalog(client, false, approved.environment, databaseOid, actual.tenantRelease)
            requireState(!purchaseMode || installed.purchase?.state === 'verified', 'CONTROL_PURCHASE_CATALOG_READBACK')
          })
        })
        initializes = true
      } else if (approved.catalog.mode === 'verify') {
        requireState(controlCatalogMatches(approved.catalog, actual.catalog), 'APPROVED_CONTROL_CATALOG_CHANGED')
        const needsFence = actual.legacyOpeningSource && !actual.legacyOpeningFence.installed
        const needsDrainAcl = actual.stripeDrain && !actual.stripeDrainAcl
        if (needsFence || needsDrainAcl || actual.catalog.appliedStripe !== stripeMigrations.length || !actual.catalog.webAdminAclSha256 ||
          ['absent', 'upgrade', 'mode-change'].includes(actual.catalog.purchase?.state) || ['pending', 'upgrade'].includes(actual.catalog.lifecycle) ||
          actual.catalog.releaseDirectory?.schema === 'absent' || actual.tenantRelease && actual.catalog.releaseDirectory?.record === 'absent') {
          await writeOnce('install-control-opening', approved, async () => {
            initiated = true
            await inTransaction(connectAdmin, false, async client => {
              requireState(one(await client.query(controlLockSql), 'CONTROL_SETUP_LOCK').locked, 'CONTROL_SETUP_LOCK')
              const catalog = await inspectCatalog(client, false, approved.environment, databaseOid, actual.tenantRelease)
              requireState(hash(catalog) === hash(actual.catalog), 'APPROVED_CONTROL_CATALOG_CHANGED')
              const { firstOpenEnvironment } = await verifyTargetEnvironment(client, registration, target, approved.environment)
              if (needsFence) await installLegacyWebOpeningFence(client, actual.legacyOpeningSource)
              if (needsDrainAcl) for (const [table, columns] of Object.entries(platformStripeDrainColumns)) {
                await client.query(`GRANT SELECT (${columns.join(', ')}) ON public.${table} TO ${quote(control.logins.stripe.role)}`)
              }
              if (catalog.releaseDirectory?.schema === 'absent') {
                await client.query(`CREATE ROLE ${releaseOwnerRole} NOLOGIN NOINHERIT`)
                await installPermanentReleaseDirectory(client)
                for (const sql of firstOpenRdsReleaseDirectoryGrants()) await client.query(sql)
              }
              if (catalog.purchase?.state === 'absent') {
                for (const sql of portableFirstPurchaseInstallStatements(firstOpenEnvironment, purchaseMode)) await client.query(sql)
              } else if (catalog.purchase?.state === 'upgrade') {
                for (const sql of portableFirstPurchaseUpgradeStatements(firstOpenEnvironment, purchaseMode)) await client.query(sql)
              } else if (catalog.purchase?.state === 'mode-change') {
                for (const sql of portableFirstPurchaseModeChangeStatements(firstOpenEnvironment, purchaseMode)) await client.query(sql)
              }
              if (['pending', 'upgrade'].includes(catalog.lifecycle)) {
                if (catalog.lifecycle === 'pending') await assertNoUnresolvedLegacyExecution(client)
                for (const { filename, sql } of resourceMigrations.slice(2 + catalog.appliedLifecycle)) {
                  await client.query(sql)
                  await client.query('INSERT INTO public.schema_migrations(filename, checksum, applied_at) VALUES ($1,$2,$3)',
                    [filename, migrationChecksum(sql), now()])
                }
              }
              if (catalog.paymentReadAcl.mode === 'legacy-table-select') {
                await client.query('LOCK TABLE public.payment_records IN ACCESS EXCLUSIVE MODE')
                requireState(hash(await readWebPaymentReadAcl(client, control.logins.web.role)) === hash(catalog.paymentReadAcl),
                  'CONTROL_WEB_PAYMENT_ACL_DRIFT')
                await client.query(`REVOKE SELECT ON TABLE public.payment_records FROM ${quote(WEB_ROLE)} RESTRICT`)
                await client.query(PAYMENT_SELECT_SQL)
              }
              for (const { filename, sql } of stripeMigrations.slice(catalog.appliedStripe)) {
                await client.query(sql)
                await client.query('INSERT INTO public.schema_migrations(filename, checksum, applied_at) VALUES ($1,$2,$3)',
                  [filename, migrationChecksum(sql), now()])
              }
              for (const { filename, sql } of adminMigrations.slice(catalog.appliedAdmin)) {
                await client.query(sql)
                await client.query('INSERT INTO public.schema_migrations(filename, checksum, applied_at) VALUES ($1,$2,$3)',
                  [filename, migrationChecksum(sql), now()])
              }
              if (catalog.releaseDirectory?.record === 'absent') await registerRelease(client, actual.tenantRelease)
              const installed = await inspectCatalog(client, false, approved.environment, databaseOid, actual.tenantRelease)
              requireState(!purchaseMode || installed.purchase?.state === 'verified', 'CONTROL_PURCHASE_CATALOG_READBACK')
            })
          })
        }
      }
      const { independent, deploymentEnvironment, businessTables, stripeDrain } = await inTransaction(connectAdmin, true, async client => {
        if (actual.stripeDrain) requireState(await readStripeDrainAcl(client), 'STRIPE_DRAIN_ACL_READBACK')
        return { independent: await inspectCatalog(client, true, approved.environment, databaseOid, actual.tenantRelease),
          deploymentEnvironment: await verifyTargetEnvironment(client, registration, target, approved.environment),
          businessTables: await verifyBusinessSchemas(client, tables), stripeDrain: await readStripeDrain(client, actual.stripeDrain) }
      })
      let legacyOpeningFence
      if (actual.legacyOpeningSource) {
        const { body: fenceBody, ...identity } = actual.legacyOpeningSource
        const installed = await inTransaction(connectAdmin, true, client => readLegacyWebOpeningFence(client, { ...identity, body: fenceBody }))
        requireState(installed.idle && installed.installed, 'LEGACY_OPENING_FENCE_READBACK')
        legacyOpeningFence = { ...identity, ...installed }
      }
      requireState(hash(stripeDrain) === hash(actual.stripeDrain ?? null), 'STRIPE_DRAIN_READBACK_CHANGED')
      requireState(independent.mode === 'verify', 'CONTROL_LEDGER_READBACK')
      requireState(independent.appliedStripe === stripeMigrations.length, 'CONTROL_STRIPE_LEDGER_READBACK')
      requireState(independent.webAdminAclSha256, 'CONTROL_ADMIN_ACL_READBACK')
      requireState(target.firstOpen?.enabled !== true || independent.lifecycle === 'verified', 'CONTROL_FIRST_OPEN_LIFECYCLE_READBACK')
      requireState(!target.firstOpen || independent.releaseDirectory?.schema === 'verified' &&
        (!actual.tenantRelease || independent.releaseDirectory.record === 'verified'), 'CONTROL_RELEASE_CATALOG_READBACK')
      requireState(!purchaseMode || independent.purchase?.state === 'verified' &&
        independent.purchase.sha256 === approved.catalog.purchase?.sha256, 'CONTROL_PURCHASE_CATALOG_READBACK')
      let managedSession
      if (managed) {
        const tokenHash = sha256(await acceptanceToken(acceptanceNonce))
        const { tokenMatches, session } = await inTransaction(connectAdmin, true, async client => {
          await checkedIdentity(client, admin, true, databaseOid)
          return readAcceptanceSession(client, target, record, tokenHash)
        })
        managedSession = tokenMatches && session && session.expiresAt - session.issuedAt === acceptanceTtlMs
        requireState(approved.catalog.mode !== 'initialize' || managedSession, 'CONTROL_ACCEPTANCE_SESSION_READBACK')
      }
      const connections = await Promise.all(Object.entries(credentials).map(([name, { url, login }]) =>
        inTransaction(() => connect(url, login.user), true, async client => {
          const identity = await checkedIdentity(client, login.user, true, databaseOid)
          if (name === 'web') {
            const actual = one(await client.query(readRecordSql, [record.workspaceId, record.orderId]), 'CONTROL_ACCEPTANCE_RECORD')
            requireState(hash(actual) === hash(record), 'CONTROL_ACCEPTANCE_RECORD')
          }
          return identity
        })))
      const migrationBinding = { host: control.host, databaseOid, migratorRoleOid: independent.migratorRoleOid, approvedUntil: iso() }
      const { planSha256 } = await planFirstOpenRds0014(migrationBinding, portable)
      const { publiclyAccessible: omitted, ...instance } = approved.environment.rds
      const tenantRelease = actual.tenantRelease && { id: actual.tenantRelease.id, sha256: hash(actual.tenantRelease) }
      const controlReceipt = { schema: CONTROL_RECEIPT_SCHEMA, scope: controlReceiptScope(scope), stackId: approved.environment.stackId,
        instance, database, logins: control.logins, record, migrationBinding, deploymentEnvironment, businessTables,
        ...(managedSession && { acceptanceNonce }),
        ...(tenantRelease && { tenantRelease }),
        ...(stripeDrain && { stripeDrain: { ...stripeDrain, observedAt: new Date(now()).toISOString() } }),
        ...(legacyOpeningFence && { legacyOpeningFence }),
        migration: { outcome: initializes ? 'applied' : 'already_applied', planSha256,
          migration: [migrationPlan.migration.filename, migrationPlan.migration.checksum] },
        evidence: { databaseSwitchSha256: hash({ physical: approved.environment, connections, deploymentEnvironment, businessTables }),
          controlLedgerSha256: hash(actual.ledger), controlLedgerVersion: actual.ledger.at(-1).filename,
          ...(deploymentEnvironment.firstOpenEnvironment && { firstOpenEnvironmentSha256: hash(deploymentEnvironment.firstOpenEnvironment) }),
          ...(independent.purchase && { portablePurchaseSha256: independent.purchase.sha256 }),
          ...(target.stripe !== undefined && { stripeBillingSha256: await stripeBillingDigest() }),
          ...(independent.lifecycle === 'verified' && { firstOpenLifecycleSha256:
            hash({ version: 'lifecycle/v4', environment: deploymentEnvironment.firstOpenEnvironment, tenantRelease }) }),
          migration0014ReadbackSha256: hash({ ...independent, ledger: actual.ledger }), secretBindingsSha256: hash(control.logins) } }
      controlReceipt.evidence.webAdminAclSha256 = await webAdminReadinessDigest(controlReceipt, actual.ledger, independent.webAdminAclSha256)
      return result(true, 'CONTROL_READY_INDEPENDENTLY_VERIFIED', { controlReceipt })
    } catch (error) {
      return result(false, 'CONTROL_SETUP_INCOMPLETE', describePlatformError(error))
    }
  } }
}

function controlCatalogMatches(expected, actual) {
  const { purchase: expectedPurchase, lifecycle: expectedLifecycle, appliedLifecycle: expectedCount, appliedStripe: expectedStripe,
    releaseDirectory: expectedDirectory, paymentReadAcl: expectedAcl, webAdminAclSha256: expectedAdminAcl, appliedAdmin: expectedAdmin, ...expectedCatalog } = expected
  const { purchase: actualPurchase, lifecycle: actualLifecycle, appliedLifecycle: actualCount, appliedStripe: actualStripe,
    releaseDirectory: actualDirectory, paymentReadAcl: actualAcl, webAdminAclSha256: actualAdminAcl, appliedAdmin: actualAdmin, ...actualCatalog } = actual
  const samePurchase = hash(expectedPurchase ?? null) === hash(actualPurchase ?? null) ||
    ['absent', 'upgrade', 'mode-change'].includes(expectedPurchase?.state) && actualPurchase?.state === 'verified' && expectedPurchase.sha256 === actualPurchase.sha256
  const sameDirectory = hash(expectedDirectory ?? null) === hash(actualDirectory ?? null) ||
    expectedDirectory?.record === 'absent' && actualDirectory?.schema === 'verified' &&
      (expectedDirectory.schema === 'absent' || actualDirectory.record === 'verified')
  return samePurchase && sameDirectory && (expectedStripe === actualStripe || actualStripe === stripeBillingMigrations.length) &&
    (expectedAdmin === actualAdmin || actualAdmin === adminAclMigrations.length) && (!expectedAdminAcl || expectedAdminAcl === actualAdminAcl) &&
    (expectedLifecycle === actualLifecycle && expectedCount === actualCount ||
    ['pending', 'upgrade'].includes(expectedLifecycle) && actualLifecycle === 'verified') &&
    (expected.mode === 'initialize' || hash(expectedCatalog) === hash(actualCatalog) && (
      hash(expectedAcl ?? null) === hash(actualAcl ?? null) || expectedAcl?.mode === 'legacy-table-select' &&
      actualAcl?.mode === 'columns' && expectedAcl.tableOid === actualAcl.tableOid && actualStripe === stripeBillingMigrations.length))
}

export async function preparePlatformControlMain(argv = process.argv.slice(2)) {
  const renewal = argv[0] === 'renew-session'
  const result = renewal ? await runPlatformCli({ operation: 'control', argv: argv.slice(1), createAdapter: createControlAdapter,
    plan: ({ adapter }) => adapter.planRenewal(),
    validateApproved: approved => requireState(approved?.action === renewalAction, 'APPROVED_CONTROL_ACTION_CHANGED'),
    preflightApproved: ({ adapter }, approved) => adapter.confirmRenewal(approved),
    apply: ({ adapter }, approved, effects) => adapter.renew(approved, effects.writeOnce) }) :
  await runPlatformCli({ operation: 'control', argv, createAdapter: createControlAdapter,
    plan: ({ adapter }) => adapter.inspect(),
    validateApproved: approved => requireState(approved?.action === undefined, 'APPROVED_CONTROL_ACTION_CHANGED'),
    async preflightApproved({ adapter }, approved) {
      const actual = await adapter.inspect()
      const { catalog: expected, ...planned } = approved
      const { catalog, ...facts } = actual
      requireState(hash(facts) === hash(planned) && catalog.databaseOid === expected.databaseOid &&
        controlCatalogMatches(expected, catalog), 'APPROVED_CONTROL_TARGET_CHANGED')
    },
    apply: ({ adapter }, details, effects) => adapter.finish(details, effects.writeOnce) })
  if (result.ok !== true || !argv.includes('--config')) return result
  const configFile = resolve(argv[argv.indexOf('--config') + 1])
  const config = await readPlatformJson(configFile)
  if (!config.controlPreparation) return result
  const path = join(dirname(configFile), 'control-readiness.json')
  const prior = await readPlatformJson(path).catch(error => { if (error.message !== 'INPUT_OR_OUTPUT_PATH_MISSING') throw error })
  if (prior) requireState(prior.schema === CONTROL_RECEIPT_SCHEMA && hash(prior.scope) === hash(controlReceiptScope(config.scope)) &&
    hash(prior.logins) === hash(config.target.control.logins), 'CONTROL_READINESS_RECEIPT_CHANGED')
  const receipt = renewal ? prior && { ...prior, acceptanceNonce: result.acceptanceNonce } :
    { ...result.controlReceipt, ...(prior?.acceptanceNonce && { acceptanceNonce: prior.acceptanceNonce }) }
  requireState(receipt, 'CONTROL_READINESS_RECEIPT_REQUIRED')
  if (prior && hash(prior) !== hash(receipt)) {
    const backup = join(dirname(configFile), 'evidence', `control-readiness-previous-${hash(prior)}.json`)
    await writeNew(backup, prior).catch(error => { if (error.code !== 'EEXIST') throw error })
  }
  await replaceJson(path, receipt)
  return { ...result, ...(!renewal && { controlReceipt: receipt }), controlReadinessFile: path }
}

if (isEntryPoint(import.meta.url)) await printCli(() => preparePlatformControlMain())
