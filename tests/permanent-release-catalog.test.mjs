import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { installPermanentReleaseDirectory, readPermanentReleaseDirectory } from '../ops/platform-hosting-deploy-v1/permanent-release-catalog.mjs'
import { pg16ReleaseConstraints } from './fixtures/pg16-release-directory.mjs'

const catalog = [
  ['releases', ['id', 'product_id', 'component', 'version', 'status'].map(name => [name, 'text', true]).concat([['document', 'jsonb', true]])],
  ['instance_state', [['instance_id', 'text', true], ['component', 'text', true, "'tenant_api'::text"], ['binding', 'jsonb', true],
    ['current_release_id', 'text', true], ['revision', 'bigint', true], ['active_request_id', 'text', false], ['last_evidence', 'jsonb', false]]],
  ['requests', [
    ...['id', 'instance_id', 'target_release_id', 'plan_text', 'plan_sha256', 'status'].map(name => [name, 'text', true]),
    ...['reason', 'claim_token', 'run_id'].map(name => [name, 'text', false]), ['run_attempt', 'integer', false],
    ['operations', 'jsonb', true, "'{}'::jsonb"], ['inspection', 'jsonb', false], ['created_at', 'timestamp with time zone', true, 'clock_timestamp()'],
  ]],
]
const columns = catalog.flatMap(([relation, fields]) => fields.map(([name, type, required, initial = null]) => ({
  relation, name, type, owner: 'deployment_release_owner', required, initial, identity: '', generated: '', rls: false,
})))

function readWith(keys) {
  return readPermanentReleaseDirectory({ async query(sql) {
    if (sql.includes('to_regnamespace')) return { rows: [{ present: true, ownerExists: true, owner: 'deployment_release_owner',
      ownerRestricted: true, noPublicSchema: true, noPublicTables: true }] }
    if (sql.includes('pg_get_constraintdef')) return { rows: keys }
    if (sql.includes('pg_catalog.pg_attrdef')) return { rows: columns }
    assert.match(sql, /AS "webLimited"/)
    return { rows: [{ webLimited: true }] }
  } }, undefined, { web: { role: 'fixture_web' } })
}

test('R01 PostgreSQL 16 catalog representation matrix through the production reader', async () => {
  const cases = [
    ['previous fixture', 'explicit', 'source'], ['only automatic names', 'automatic', 'source'],
    ['only PostgreSQL 16 expression', 'explicit', 'pg16'], ['automatic names and PostgreSQL 16 expression', 'automatic', 'pg16'],
  ]
  const results = []
  for (const [variant, names, expression] of cases) {
    try {
      assert.deepEqual(await readWith(pg16ReleaseConstraints({ names, expression })), { schema: 'verified', record: 'absent' })
      results.push({ variant, result: 'PASS' })
    } catch (error) { results.push({ variant, result: error.code ?? error.message }) }
  }
  console.log(JSON.stringify(results))
  assert.deepEqual(results.map(row => row.result), ['PASS', 'PASS', 'PASS', 'PASS'])
})

test('R01 formal directory DDL names both CHECKs without editing the historical schema definition', async () => {
  const original = await readFile(new URL('../ops/releases/schema.draft.sql', import.meta.url), 'utf8')
  const expected = original.slice(original.indexOf('CREATE TABLE deployment_release.releases ('), original.indexOf('-- No runtime catalog'))
  const calls = []
  await installPermanentReleaseDirectory({ async query(sql) { calls.push(sql) } })
  const [schema, tables, revoke] = calls
  assert.match(schema, /CREATE SCHEMA deployment_release AUTHORIZATION deployment_release_owner/)
  assert.match(tables, /document jsonb NOT NULL CONSTRAINT releases_document_check CHECK \(/)
  assert.match(tables, /binding jsonb NOT NULL CONSTRAINT instance_state_binding_check CHECK \(/)
  assert.equal(tables.replace(' CONSTRAINT releases_document_check CHECK', ' CHECK')
    .replace(' CONSTRAINT instance_state_binding_check CHECK', ' CHECK'), expected)
  assert.match(revoke, /REVOKE ALL ON ALL TABLES IN SCHEMA deployment_release FROM PUBLIC/)
  assert.equal(await readFile(new URL('../ops/releases/schema.draft.sql', import.meta.url), 'utf8'), original)
})

test('R01 PostgreSQL 16 catalog rejects missing or altered constraint facts', async t => {
  const cases = [
    ['missing', (keys, check) => keys.splice(keys.indexOf(check), 1)],
    ['wrong field', (_, check) => { check.definition = check.definition.replace("'version'::text) IS DISTINCT FROM version", "'version'::text) IS DISTINCT FROM product_id") }],
    ['lost condition', (_, check) => { check.definition = check.definition.replace(" AND (NOT ((document ->> 'version'::text) IS DISTINCT FROM version))", '') }],
    ['wrong comparison', (_, check) => { check.definition = check.definition.replace(' IS DISTINCT FROM id', ' = id') }],
    ['wrong conjunction grouping', (_, check) => { check.definition = "CHECK ((NOT ((document ->> 'id'::text) IS DISTINCT FROM id AND (NOT ((document ->> 'productId'::text) IS DISTINCT FROM product_id)) AND (NOT ((document ->> 'component'::text) IS DISTINCT FROM component)) AND (NOT ((document ->> 'version'::text) IS DISTINCT FROM version)))))" }],
    ['wrong relation', (_, check) => { check.relation = 'instance_state' }],
    ['wrong type', (_, check) => { check.kind = 'f' }],
    ['unvalidated', (_, check) => { check.valid = false }],
    ['non-inherited check', (_, check) => { check.definition += ' NO INHERIT' }],
    ['incomplete', (_, check) => { delete check.definition }],
    ['wrong catalog fields', (_, check) => { check.columns = ['id', 'product_id', 'component', 'document'] }],
    ['unrecognized name', (_, check) => { check.name = 'releases_check1' }],
    ['both aliases instead of another constraint', (keys, check) => { keys[keys.findIndex(key => key.name === 'releases_status_check')] = { ...check, name: 'releases_check' } }],
  ]
  for (const [name, mutate] of cases) await t.test(name, async () => {
    const keys = pg16ReleaseConstraints()
    const check = keys.find(row => row.name === 'releases_document_check')
    mutate(keys, check)
    await assert.rejects(() => readWith(keys), /CONTROL_RELEASE_CATALOG_CONSTRAINTS/)
  })
})
