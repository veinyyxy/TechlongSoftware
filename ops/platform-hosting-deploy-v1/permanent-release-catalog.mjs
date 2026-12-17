import { readFile } from 'node:fs/promises'
import { registerVerifiedRelease } from '../../lib/deployments/releases/catalog.ts'
import { assertStoredCandidate } from '../../lib/deployments/releases/promotion.ts'
import { readPublishedRelease } from '../../lib/deployments/releases/production.ts'
import { sha256Hex } from '../../lib/deployments/execution/hash.ts'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { requireState } from './permanent-cli.mjs'

export const releaseOwnerRole = 'deployment_release_owner'
const schema = 'deployment_release'
const product = 'prd_restaurant_order_system'
const catalogMeta = `SELECT
  pg_catalog.to_regnamespace('deployment_release') IS NOT NULL AS present,
  EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1) AS "ownerExists",
  (SELECT pg_catalog.pg_get_userbyid(n.nspowner) FROM pg_catalog.pg_namespace n WHERE n.nspname = 'deployment_release') AS owner,
  EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1 AND NOT
    (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=pg_roles.oid)) AS "ownerRestricted",
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n JOIN LATERAL
    pg_catalog.aclexplode(COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) a ON TRUE
    WHERE n.nspname = 'deployment_release' AND a.grantee = 0) AS "noPublicSchema",
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN LATERAL
    pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a ON TRUE
    WHERE n.nspname='deployment_release' AND c.relkind='r' AND a.grantee=0) AS "noPublicTables"`
const catalogColumns = `SELECT c.relname AS relation, a.attname AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
  pg_catalog.pg_get_userbyid(c.relowner) AS owner, a.attnotnull AS required,
  pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS initial, a.attidentity AS identity, a.attgenerated AS generated,
  c.relrowsecurity OR c.relforcerowsecurity AS rls
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
  WHERE n.nspname='deployment_release' AND c.relkind='r' AND c.relname=ANY($1::text[]) ORDER BY relation,a.attnum`
const catalogConstraints = `SELECT t.relname AS relation, c.conname AS name, c.contype AS kind, c.convalidated AS valid,
  ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a WHERE a.attrelid=t.oid AND a.attnum=ANY(c.conkey) ORDER BY a.attnum) AS columns,
  pg_catalog.pg_get_constraintdef(c.oid) AS definition FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid=c.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
  WHERE n.nspname='deployment_release' AND t.relname=ANY($1::text[]) ORDER BY relation,name`
const releaseRows = `SELECT document || jsonb_build_object('status',status) AS result FROM deployment_release.releases
  WHERE id=$1 OR (product_id=$2 AND component=$3 AND (version=$4 OR
    (status='ecr_verified' AND document#>>'{image,repository}'=$5 AND document#>>'{image,manifestDigest}'=$6)))`

async function releaseTables() {
  const draft = await readFile(new URL('../releases/schema.draft.sql', import.meta.url), 'utf8')
  let sql = draft.slice(draft.indexOf('CREATE TABLE deployment_release.releases ('), draft.indexOf('-- No runtime catalog'))
  requireState(sql.startsWith('CREATE TABLE deployment_release.releases (') &&
    sql.trim().endsWith('REFERENCES deployment_release.requests(id);'), 'CONTROL_RELEASE_CATALOG_SOURCE')
  // Name the two multi-column CHECKs here, keeping the previously installed
  // schema draft and its historical checksum in place.
  for (const [field, name] of [['document', 'releases_document_check'], ['binding', 'instance_state_binding_check']]) {
    const column = `\n  ${field} jsonb NOT NULL`
    const original = `${column} CHECK (`
    requireState(sql.split(original).length === 2, 'CONTROL_RELEASE_CATALOG_SOURCE')
    sql = sql.replace(original, `${column} CONSTRAINT ${name} CHECK (`)
  }
  return sql
}

export async function verifyPermanentTenantRelease(request, firstOpen, now) {
  const stored = firstOpen.tenantReleaseCandidate
  requireState(stored, 'CONTROL_TENANT_RELEASE_EVIDENCE_REQUIRED')
  const [repository, digest] = firstOpen.tenantImage.split('@')
  const validUntil = stored.build?.validUntil
  requireState(Number.isSafeInteger(validUntil), 'CONTROL_TENANT_RELEASE_EVIDENCE_REQUIRED')
  const canRegister = now() < validUntil
  // New inserts always require current source verification. An expired
  // candidate only reconstructs the checksum of an already registered release.
  const build = canRegister ? await assertStoredCandidate(stored, now()) : stored.build
  requireState(canRegister || await sha256Hex(build) === stored.candidateSha256 && build.id === stored.id &&
    build.productId === stored.productId && build.version === stored.version && build.component === stored.component,
  'CONTROL_TENANT_RELEASE_EVIDENCE_REQUIRED')
  requireState(build.productId === product && build.imageRepository === repository &&
    build.compatibility.databaseProfiles.includes('full_password') && build.compatibility.applicationPort === 3000 &&
    build.compatibility.schemaVersions.length === 1 && build.compatibility.clientApiVersions.length === 1 &&
    !build.compatibility.requiresMigration && !build.compatibility.startupWrites,
  'CONTROL_TENANT_RELEASE_TARGET')
  const release = await readPublishedRelease(build, digest, { read: request }, now, canRegister ? undefined : { existingCatalogOnly: true })
  return { release, validUntil }
}

export async function installPermanentReleaseDirectory(client) {
  await client.query(`GRANT ${releaseOwnerRole} TO SESSION_USER WITH INHERIT TRUE, SET TRUE;
    CREATE SCHEMA ${schema} AUTHORIZATION ${releaseOwnerRole}; SET LOCAL ROLE ${releaseOwnerRole};
    REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC`)
  await client.query(await releaseTables())
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM PUBLIC; RESET ROLE`)
}

const definitions = {
  releases: { id: 'text!', product_id: 'text!', component: 'text!', version: 'text!', status: 'text!', document: 'jsonb!' },
  instance_state: { instance_id: 'text!', component: "text!|'tenant_api'::text", binding: 'jsonb!', current_release_id: 'text!',
    revision: 'bigint!', active_request_id: 'text', last_evidence: 'jsonb' },
  requests: { id: 'text!', instance_id: 'text!', target_release_id: 'text!', plan_text: 'text!', plan_sha256: 'text!', status: 'text!',
    reason: 'text', claim_token: 'text', run_id: 'text', run_attempt: 'integer', operations: "jsonb!|'{}'::jsonb", inspection: 'jsonb',
    created_at: 'timestamp with time zone!|clock_timestamp()' },
}
const statusCheck = (...states) => `status IN (${states.map(state => "'" + state + "'").join(',')})`
// Compare complete identity CHECKs as token streams so formatting changes are
// allowed while parentheses, negation scope, operators and literals stay exact.
const checkTokens = value => value.match(/'(?:''|[^'])*'|[a-z_][a-z_0-9]*|->>|::|\S/gi)?.join(' ')
function identityCheck(document, fields) {
  const source = fields.map(([key, column]) => `${document}->>'${key}' IS NOT DISTINCT FROM ${column}`).join(' AND ')
  const terms = fields.map(([key, column]) => `(NOT ((${document} ->> '${key}'::text) IS DISTINCT FROM ${column}))`)
  const deparsed = terms.length === 1 ? terms[0] : `(${terms.join(' AND ')})`
  return [`(${source})`, `CHECK (${source})`, `CHECK (${deparsed})`].map(checkTokens)
}
const constraints = {
  releases_pkey: ['releases', 'p', ['id'], 'PRIMARY KEY (id)'],
  releases_product_id_component_version_key: ['releases', 'u', ['product_id', 'component', 'version'], 'UNIQUE (product_id, component, version)'],
  releases_component_check: ['releases', 'c', ['component'], "component = 'tenant_api'"],
  releases_status_check: ['releases', 'c', ['status'], statusCheck('candidate', 'ecr_verified', 'revoked')],
  releases_document_check: ['releases', 'c', ['id', 'product_id', 'component', 'version', 'document'],
    identityCheck('document', [['id', 'id'], ['productId', 'product_id'], ['component', 'component'], ['version', 'version']])],
  instance_state_pkey: ['instance_state', 'p', ['instance_id'], 'PRIMARY KEY (instance_id)'],
  instance_state_component_check: ['instance_state', 'c', ['component'], "component = 'tenant_api'"],
  instance_state_binding_check: ['instance_state', 'c', ['instance_id', 'binding'], identityCheck('binding', [['instanceId', 'instance_id']])],
  instance_state_revision_check: ['instance_state', 'c', ['revision'], 'revision >= 0'],
  instance_state_current_release_id_fkey: ['instance_state', 'f', ['current_release_id'], 'FOREIGN KEY (current_release_id) REFERENCES deployment_release.releases(id)'],
  active_request_fk: ['instance_state', 'f', ['active_request_id'], 'FOREIGN KEY (active_request_id) REFERENCES deployment_release.requests(id)'],
  requests_pkey: ['requests', 'p', ['id'], 'PRIMARY KEY (id)'],
  requests_instance_id_fkey: ['requests', 'f', ['instance_id'], 'FOREIGN KEY (instance_id) REFERENCES deployment_release.instance_state(instance_id)'],
  requests_target_release_id_fkey: ['requests', 'f', ['target_release_id'], 'FOREIGN KEY (target_release_id) REFERENCES deployment_release.releases(id)'],
  requests_plan_sha256_check: ['requests', 'c', ['plan_sha256'], "plan_sha256 ~ '^[a-f0-9]{64}$'"],
  requests_status_check: ['requests', 'c', ['status'], statusCheck('AWAITING_APPROVAL', 'CLAIMED', 'CHANGE_SET_CREATED', 'EXECUTING', 'VERIFYING',
    'SUCCEEDED', 'RECONCILIATION_REQUIRED', 'NO_CHANGE', 'BLOCKED', 'BLOCKED_RESTORE_REQUIRED', 'EXPIRED',
    'REJECTED_CHANGE_SET', 'FAILED_ROLLED_BACK_VERIFIED', 'FAILED_NEEDS_INSPECTION')],
}
const automaticConstraintNames = { releases_check: 'releases_document_check', instance_state_check: 'instance_state_binding_check' }
const constraintSql = value => value.replace(/^CHECK\b\s*/i, '').split(/('(?:''|[^'])*')/).map((token, index) =>
  index % 2 ? token : token.replace(/::text(?:\[\])?/g, '').replace(/[\s()[\]]/g, '').toUpperCase().replace('=ANYARRAY', 'IN')).join('')
function matchesConstraints(keys) {
  if (keys.length !== Object.keys(constraints).length) return false
  const seen = new Set()
  return keys.every(key => {
    const name = Object.hasOwn(automaticConstraintNames, key.name) ? automaticConstraintNames[key.name] : key.name
    if (!Object.hasOwn(constraints, name) || seen.has(name) || key.valid !== true || typeof key.definition !== 'string') return false
    seen.add(name)
    const [relation, kind, columns, sql] = constraints[name]
    return key.relation === relation && key.kind === kind && Array.isArray(key.columns) &&
      key.columns.length === columns.length && columns.every(column => key.columns.includes(column)) &&
      (Array.isArray(sql) ? sql.includes(checkTokens(key.definition)) : constraintSql(key.definition) === constraintSql(sql))
  })
}

export async function readPermanentReleaseDirectory(client, release, logins) {
  const { rows: [meta] } = await client.query(catalogMeta, [releaseOwnerRole])
  if (!meta?.present) {
    requireState(meta?.ownerExists === false, 'CONTROL_RELEASE_OWNER_CONFLICT')
    return { schema: 'absent', record: 'absent' }
  }
  requireState(meta.owner === releaseOwnerRole && meta.ownerRestricted === true && meta.noPublicSchema === true && meta.noPublicTables === true,
    'CONTROL_RELEASE_OWNER_CONFLICT')
  const tableNames = Object.keys(definitions)
  const { rows } = await client.query(catalogColumns, [tableNames])
  const observed = Object.fromEntries(tableNames.map(name => [name, {}]))
  requireState(rows.length === Object.values(definitions).reduce((count, fields) => count + Object.keys(fields).length, 0) &&
    rows.every(row => Object.hasOwn(observed, row.relation) && row.owner === releaseOwnerRole && !row.rls &&
      row.identity === '' && row.generated === ''), 'CONTROL_RELEASE_CATALOG_COLUMNS')
  for (const row of rows) observed[row.relation][row.name] = row.type + (row.required ? '!' : '') + (row.initial ? '|' + row.initial : '')
  requireState(hash(observed) === hash(definitions), 'CONTROL_RELEASE_CATALOG_COLUMNS')
  const { rows: keys } = await client.query(catalogConstraints, [tableNames])
  requireState(matchesConstraints(keys), 'CONTROL_RELEASE_CATALOG_CONSTRAINTS')
  const { rows: [acl] } = await client.query(`SELECT
    NOT has_schema_privilege($1,'deployment_release','CREATE') AND
    NOT has_table_privilege($1,'deployment_release.releases','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') AND
    NOT has_any_column_privilege($1,'deployment_release.releases','INSERT') AND
    NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid='deployment_release.releases'::regclass
      AND a.attnum>0 AND NOT a.attisdropped AND a.attname<>'id' AND has_column_privilege($1,a.attrelid,a.attnum,'UPDATE')) AS "webLimited"`, [logins.web.role])
  requireState(acl?.webLimited === true, 'CONTROL_RELEASE_CATALOG_WEB_ACL')
  if (!release) return { schema: 'verified', record: 'absent' }
  const { rows: matching } = await client.query(releaseRows, [release.id, release.productId, release.component, release.version,
    release.image.repository, release.image.manifestDigest])
  if (!matching.length) return { schema: 'verified', record: 'absent' }
  requireState(matching.length === 1 && hash(matching[0].result) === hash(release), 'CONTROL_RELEASE_CATALOG_CONFLICT')
  return { schema: 'verified', record: 'verified' }
}

export async function registerPermanentTenantRelease(client, release) {
  if (release) await registerVerifiedRelease(client, release)
}
