import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { readRdsControlDatabaseTarget, rdsControlPoolOptions } from '../../db/postgres-rds.ts'
import { INSTALL_SQL } from '../platform-web-database-role-v1/contract.mjs'
import { checkRdsCaBytes } from '../platform-hosting-v1/rds-ca.mjs'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { planFirstOpenRds0014, verifyFirstOpenRds0014Catalog } from '../../scripts/apply-reviewed-first-open-rds-0014.ts'
import { normalizeMigrationSql } from '../../scripts/migration-checksum.mjs'
import { CONTROL_RECEIPT_SCHEMA, controlReceiptScope, verifyControlSecretPins } from './permanent-acceptance.mjs'
import { errorCode, isEntryPoint, printCli, readAwsIdentity, requireState, runPlatformCli } from './permanent-cli.mjs'
import { createPermanentCloud } from './permanent-cloud.mjs'
import { readPermanentTarget, targetReleaseInputs } from './permanent-target.mjs'

const database = 'techlong_control'
const admin = 'techlongadmin'
const migrator = 'techlong_saas_control_migrator'
const historicalEnvironmentId = 'env_aws_sandbox_ca_central_1'
const acceptanceTtlMs = 4 * 60 * 60_000
const renewalAction = 'renew-acceptance-session'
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

async function readCatalog(client, readOnly, logins, databaseOid) {
  const { db_oid: oid } = await checkedIdentity(client, admin, readOnly, databaseOid)
  const catalog = one(await client.query(catalogSql), 'CONTROL_CATALOG_COUNTS')
  const expected = [migrator, logins.web.role, logins.stripe.role]
  const { rows: roles } = await client.query(rolesSql, [expected])
  if (!catalog.has_ledger) {
    requireState(catalog.schemas === '0' && catalog.public_objects === '0' && roles.length === 0,
      'CONTROL_EMPTY_CATALOG_REQUIRED')
    return { mode: 'initialize', databaseOid: oid }
  }
  await verifyFirstOpenRds0014Catalog(client)
  const migratorRoleOid = oidOf(roles, migrator, false)
  requireState(roles.length === expected.length && migratorRoleOid && oidOf(roles, logins.web.role, true) &&
    oidOf(roles, logins.stripe.role, true), 'CONTROL_RUNTIME_ROLES_UNCONFIRMED')
  return { mode: 'verify', databaseOid: oid, migratorRoleOid, roleOids: Object.fromEntries(roles.map(role => [role.name, role.oid])) }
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
    return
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
}

async function verifyTargetEnvironment(client, expected) {
  const { rows } = await client.query(readEnvironmentSql, [[historicalEnvironmentId, expected.id]])
  const legacy = rows.find(row => row.id === historicalEnvironmentId)
  const active = one({ rows: rows.filter(row => row.status === 'active') }, 'CONTROL_TARGET_ENVIRONMENT_COUNT')
  const inLegacyLane = active.id === historicalEnvironmentId
  const { applyEnabled, kind, status, ...actual } = active
  requireState(applyEnabled === 0 && hash(actual) === hash({ ...expected, ...(inLegacyLane && { id: historicalEnvironmentId }) }) &&
    (inLegacyLane ? kind === 'aws_sandbox' : kind === 'aws_production' && legacy?.status === 'inactive' && legacy.applyEnabled === 0),
  'CONTROL_TARGET_ENVIRONMENT_READBACK')
  return { ...active, historicalSandboxStatus: legacy.status }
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
    (id,workspace_id,product_id,plan_id,template_version_id,payment_record_id,amount,currency,billing_interval,created_by_user_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'monthly',$9,$10,$10)`, [orderId, workspaceId, product, plan, version, paymentRecordId, amount, currency, user, stamp])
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

async function createControlAdapter({ config, scope, request, transport }) {
  const target = readPermanentTarget(config.target)
  const { control } = targetReleaseInputs(config.target, target)
  requireState(control && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'PLATFORM_CONTROL_TARGET_REQUIRED')
  const cloud = createPermanentCloud({ scope, target, inputs: { network: target.network, databases: target.rds, roles: target.roles }, request })
  const base = normalizeMigrationSql(await readFile(new URL('../../db/postgres-schema.sql', import.meta.url), 'utf8')).trim()
  requireState(base.startsWith('BEGIN;') && base.endsWith('COMMIT;'), 'CONTROL_BASELINE_TRANSACTION')
  const baseline = base.slice('BEGIN;'.length, -'COMMIT;'.length)
  const tables = [...baseline.matchAll(/^CREATE TABLE ([a-z][a-z0-9_]*)\s*\(/gm)].map(match => match[1]).sort()
  requireState(tables.length > 0 && new Set(tables).size === tables.length, 'CONTROL_BASELINE_TABLES')
  const record = fixture(target.owner)
  const registration = targetEnvironment(target)
  const now = transport?.now ?? Date.now
  const portable = { region: scope.region, instanceId: target.rds.identifier, caSha256: target.rds.ca.sha256 }
  let ca
  async function connect(url, login) {
    if (transport) return transport.connectControl({ role: login, host: control.host, database })
    ca ??= await readFile(process.env.TECHLONG_PLATFORM_RDS_CA_FILE, 'utf8')
    checkRdsCaBytes(ca, { region: scope.region, expectedSha256: target.rds.ca.sha256 })
    const connection = readRdsControlDatabaseTarget({ AWS_REGION: scope.region, TECHLONG_SAAS_CONTROL_RDS_HOST: control.host,
      TECHLONG_SAAS_CONTROL_RDS_DATABASE: database, TECHLONG_SAAS_CONTROL_RDS_URL: url })
    requireState(connection.user === login, 'CONTROL_CONNECTION_ROLE')
    const { Client } = createRequire(import.meta.url)('pg')
    const client = new Client({ ...rdsControlPoolOptions(connection, ca), application_name: 'techlong-platform-control-setup', query_timeout: 75_000 })
    await client.connect()
    return client
  }
  const connectAdmin = () => connect(process.env.TECHLONG_PLATFORM_CONTROL_ADMIN_RDS_URL, admin)
  const bindings = { host: control.host, databaseOid: '1', migratorRoleOid: '1', approvedUntil: '2099-01-01T00:00:00.000Z' }
  const { plan: catalog } = await planFirstOpenRds0014(bindings, portable)
  const ledger = [...catalog.priorLedger, catalog.migration]
  async function inspectFoundation() {
    const { environment, release } = await cloud.inspect()
    requireState(environment?.ready && environment.rds.host === control.host, 'CONTROL_FOUNDATION_REQUIRED')
    await verifyControlSecretPins({ request, scope, control, target })
    return { environment: { stackId: environment.stackId, cellStackId: environment.cellStackId, rds: environment.rds }, release }
  }

  async function inspect() {
    const { environment, release } = await inspectFoundation()
    const catalog = await inTransaction(connectAdmin, true, client => readCatalog(client, true, control.logins))
    requireState(catalog.mode !== 'initialize' || !release, 'CONTROL_INITIALIZATION_WITH_LIVE_WEB')
    return { environment, catalog, record, registration,
      baselineSha256: sha256(baseline), ledger, pinsSha256: hash(control.logins) }
  }

  async function inspectRenewal(tokenHash = null) {
    const { environment } = await inspectFoundation()
    const { catalog, session, tokenMatches } = await inTransaction(connectAdmin, true, async client => ({
      catalog: await readCatalog(client, true, control.logins), ...await readAcceptanceSession(client, target, record, tokenHash),
    }))
    requireState(catalog.mode === 'verify', 'CONTROL_ACCEPTANCE_DATABASE_NOT_READY')
    return { binding: { action: renewalAction, environment, registration, databaseOid: catalog.databaseOid, record }, session, tokenMatches }
  }

  async function planRenewal() {
    const { binding, session } = await inspectRenewal()
    requireState(!session || session.expiresAt <= now(), 'CONTROL_ACCEPTANCE_SESSION_STILL_ACTIVE')
    return { ...binding, previous: session, lifetimeSeconds: acceptanceTtlMs / 1000 }
  }

  function renewalTokenHash() {
    const token = transport?.acceptanceToken ?? process.env.TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN
    requireState(/^[a-f0-9]{64}$/.test(token ?? ''), 'CONTROL_ACCEPTANCE_TOKEN_REQUIRED')
    return sha256(token)
  }

  async function confirmRenewal(approved) {
    const tokenHash = renewalTokenHash()
    const { previous, lifetimeSeconds, ...binding } = approved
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
      writes, workspaceId: record.workspaceId, orderId: record.orderId, expiresAt: new Date(session.expiresAt).toISOString() })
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
    return Object.fromEntries(await Promise.all(Object.entries(control.logins).map(async ([name, pin]) => {
      const secret = await request('secretsmanager', 'get-secret-value', { SecretId: pin.arn, VersionId: pin.versionId })
      requireState(secret.ARN === pin.arn && secret.VersionId === pin.versionId && typeof secret.SecretString === 'string', 'CONTROL_SECRET_VALUE_BINDING')
      let value
      try { value = pin.jsonKey ? JSON.parse(secret.SecretString)[pin.jsonKey] : secret.SecretString } catch { throw Error('CONTROL_SECRET_PAYLOAD') }
      const login = readRdsControlDatabaseTarget({ AWS_REGION: scope.region, TECHLONG_SAAS_CONTROL_RDS_HOST: control.host,
        TECHLONG_SAAS_CONTROL_RDS_DATABASE: database, TECHLONG_SAAS_CONTROL_RDS_URL: value })
      requireState(login.user === pin.role, 'CONTROL_CONNECTION_ROLE')
      return [name, { url: value, login }]
    })))
  }
  return { identity: () => readAwsIdentity(request), inspect, planRenewal, confirmRenewal, renew, async finish(approved, writeOnce) {
    const credentials = await urls()
    requireState(credentials.web.login.password !== credentials.stripe.login.password, 'CONTROL_LOGIN_PASSWORD_COLLISION')
    const { databaseOid } = approved.catalog
    let initiated = false
    let initializes = false
    const result = (ok, code, proof) => ({ ok, outcome: code, writes: initiated ? 1 : 0, hold: !ok && initiated, ...proof })
    try {
      const actual = await inspect()
      requireState(hash(actual.environment) === hash(approved.environment) && actual.catalog.databaseOid === databaseOid &&
        actual.baselineSha256 === approved.baselineSha256 && actual.pinsSha256 === approved.pinsSha256 && hash(actual.ledger) === hash(approved.ledger),
      'APPROVED_CONTROL_TARGET_CHANGED')
      if (actual.catalog.mode === 'initialize') {
        requireState(approved.catalog.mode === 'initialize', 'APPROVED_CONTROL_CATALOG_CHANGED')
        const token = transport?.acceptanceToken ?? process.env.TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN
        requireState(/^[a-f0-9]{64}$/.test(token ?? ''), 'CONTROL_ACCEPTANCE_TOKEN_REQUIRED')
        const roleBindings = [control.logins.web, control.logins.stripe]
        const roleSql = ['web', 'stripe'].map(name => {
          const { login } = credentials[name]
          return `ALTER ROLE ${quote(login.user)} LOGIN PASSWORD '${scram(login.password)}'`
        })
        await writeOnce('initialize-control', approved, async () => {
          initiated = true
          await inTransaction(connectAdmin, false, async client => {
            requireState(one(await client.query(controlLockSql), 'CONTROL_SETUP_LOCK').locked, 'CONTROL_SETUP_LOCK')
            requireState((await readCatalog(client, false, control.logins, databaseOid)).mode === 'initialize', 'CONTROL_EMPTY_CATALOG_REQUIRED')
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
            await registerTargetEnvironment(client, registration, stamp)
            await verifyTargetEnvironment(client, registration)
            await client.query('CREATE TABLE public.schema_migrations(filename text PRIMARY KEY, checksum text NOT NULL, applied_at bigint NOT NULL)')
            await client.query('INSERT INTO public.schema_migrations SELECT * FROM unnest($1::text[], $2::text[], $3::bigint[])',
              [ledger.map(row => row.filename), ledger.map(row => row.checksum), ledger.map(() => stamp)])
            await client.query(INSTALL_SQL)
            await client.query(`CREATE ROLE ${quote(migrator)} NOLOGIN NOINHERIT; CREATE ROLE ${quote(control.logins.stripe.role)} NOLOGIN NOINHERIT;
              REVOKE CONNECT ON DATABASE techlong_control FROM PUBLIC;
              GRANT CONNECT ON DATABASE techlong_control TO ${roleBindings.map(pin => quote(pin.role)).join(', ')};
              GRANT SELECT ON public.subscription_purchase_orders TO ${quote(control.logins.web.role)}`)
            for (const sql of roleSql) await client.query(sql)
            await seedAcceptance(client, target, record, token, stamp)
            await verifyFirstOpenRds0014Catalog(client)
          })
        })
        initializes = true
      } else if (approved.catalog.mode === 'verify') {
        requireState(hash(actual.catalog) === hash(approved.catalog), 'APPROVED_CONTROL_CATALOG_CHANGED')
      }
      const { independent, deploymentEnvironment, businessTables } = await inTransaction(connectAdmin, true, async client => ({
        independent: await readCatalog(client, true, control.logins, databaseOid),
        deploymentEnvironment: await verifyTargetEnvironment(client, registration), businessTables: await verifyBusinessSchemas(client, tables),
      }))
      requireState(independent.mode === 'verify', 'CONTROL_LEDGER_READBACK')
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
      const controlReceipt = { schema: CONTROL_RECEIPT_SCHEMA, scope: controlReceiptScope(scope), stackId: approved.environment.stackId,
        instance, database, logins: control.logins, record, migrationBinding, deploymentEnvironment, businessTables,
        migration: { outcome: initializes ? 'applied' : 'already_applied', planSha256, migration: [catalog.migration.filename, catalog.migration.checksum] },
        evidence: { databaseSwitchSha256: hash({ physical: approved.environment, connections, deploymentEnvironment, businessTables }),
          migration0014ReadbackSha256: hash({ ...independent, ledger }), secretBindingsSha256: hash(control.logins) } }
      return result(true, 'CONTROL_READY_INDEPENDENTLY_VERIFIED', { controlReceipt })
    } catch (error) {
      return result(false, 'CONTROL_SETUP_INCOMPLETE', { code: errorCode(error) })
    }
  } }
}

export function preparePlatformControlMain(argv = process.argv.slice(2)) {
  if (argv[0] === 'renew-session') return runPlatformCli({ operation: 'control', argv: argv.slice(1), createAdapter: createControlAdapter,
    plan: ({ adapter }) => adapter.planRenewal(),
    validateApproved: approved => requireState(approved?.action === renewalAction, 'APPROVED_CONTROL_ACTION_CHANGED'),
    preflightApproved: ({ adapter }, approved) => adapter.confirmRenewal(approved),
    apply: ({ adapter }, approved, effects) => adapter.renew(approved, effects.writeOnce) })
  return runPlatformCli({ operation: 'control', argv, createAdapter: createControlAdapter,
    plan: ({ adapter }) => adapter.inspect(),
    validateApproved: approved => requireState(approved?.action === undefined, 'APPROVED_CONTROL_ACTION_CHANGED'),
    async preflightApproved({ adapter }, approved) {
      const actual = await adapter.inspect()
      const { catalog: expected, ...planned } = approved
      const { catalog, ...facts } = actual
      requireState(hash(facts) === hash(planned) && catalog.databaseOid === expected.databaseOid &&
        (expected.mode === 'initialize' || hash(expected) === hash(catalog)), 'APPROVED_CONTROL_TARGET_CHANGED')
    },
    apply: ({ adapter }, details, effects) => adapter.finish(details, effects.writeOnce) })
}

if (isEntryPoint(import.meta.url)) await printCli(() => preparePlatformControlMain())
