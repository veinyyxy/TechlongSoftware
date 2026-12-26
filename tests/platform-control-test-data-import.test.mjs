import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { CONTROL_RECEIPT_SCHEMA, controlReceiptScope } from '../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs'
import { importControlTestDataMain, runControlTestDataImport } from '../ops/platform-hosting-deploy-v1/import-control-test-data.mjs'
import { readPermanentTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { regionalCa } from './fixtures/platform-foundation-prepare-aws.mjs'
import { createSyntheticMaterials } from './fixtures/platform-delete-materials-source.mjs'
import { importClientStream } from './fixtures/platform-control-import-db.mjs'
import { importPgOptions } from '../ops/platform-hosting-deploy-v1/control-import-connection.mjs'

const source = { host: 'synthetic.neon.tech', port: 5432, database: 'sandbox', user: 'read_only', password: 'fixture-credential' }
const target = { host: 'control.test.ca-central-1.rds.amazonaws.com', port: 5432, database: 'techlong_control', user: 'techlongadmin', password: 'fixture-credential' }
const migration = ['0014_first_open_web_child_dispatch.sql', 'a'.repeat(64)]
const receipt = { instance: { engineVersion: '16.14' }, migrationBinding: { databaseOid: '16414' }, migration: { migration } }
const ts = '9223372036854775806'
const base = { created_at: ts, updated_at: ts }

function simulate(initialTarget = {}, { targetBinding = target, sourceTls = {}, targetTls = {} } = {}) {
  const state = {
    source: {
      users: [{ ...base, id: 'usr_synthetic', name: 'PRIVATE_TEST_NAME', email: 'test@example.invalid', status: 'active', is_platform_admin: 1 }],
      products: [{ ...base, id: 'prd_synthetic', name: 'Sample', slug: 'sample', description: '', status: 'active' }],
      app_instance_templates: [{ ...base, id: 'tpl_synthetic', product_id: 'prd_synthetic', name: 'Sample', description: '', status: 'inactive' }],
      app_instance_template_versions: [{ ...base, id: 'tv_synthetic', template_id: 'tpl_synthetic', version: 1, status: 'archived' }],
      plans: [{ ...base, id: 'pln_synthetic', product_id: 'prd_synthetic', template_version_id: 'tv_synthetic', name: 'Sample', description: '',
        price_amount: 100, currency: 'CAD', billing_interval: 'month', status: 'active', deployment_profile_key: 'standard-v1' }],
    },
    target: structuredClone(initialTarget), calls: [], writes: 0, nextId: 0, oid: receipt.migrationBinding.databaseOid,
  }
  async function connect(binding) {
    const fromSource = binding.host === source.host
    const tls = fromSource ? sourceTls : targetTls
    assert.equal(binding.host, fromSource ? source.host : targetBinding.host)
    let tx, readOnly, locked = false
    const connection = ++state.nextId
    return {
      connection:{ stream:importClientStream(binding.host,tls) },
      async query(sql, params = []) {
        state.calls.push({ connection, fromSource, sql })
        if (sql.startsWith('BEGIN')) {
          readOnly = sql.endsWith('READ ONLY')
          assert.ok(!fromSource || readOnly)
          tx = structuredClone(fromSource ? state.source : state.target)
          return {}
        }
        if (sql.startsWith('SET LOCAL') || sql === 'ROLLBACK') return {}
        if (sql === 'COMMIT') {
          assert.ok(locked && !readOnly && !fromSource)
          if (state.commitMode === 'uncertain') throw Error('synthetic disconnect before commit')
          state.target = tx
          if (state.commitMode === 'lost') throw Error('synthetic disconnect after commit')
          return {}
        }
        if (sql.startsWith('SELECT current_database()')) return { rows: [{ database: tls.database ?? binding.database, login: tls.login ?? binding.user,
          oid: tls.oid ?? (fromSource ? '16385' : state.oid), version: tls.version ?? 160014,
          read_only: tls.readOnly ?? readOnly, in_recovery: false, tls: tls.backend ?? !fromSource }] }
        if (sql.startsWith('SELECT filename')) return { rows: [{ filename: migration[0], checksum: migration[1] }] }
        if (sql.startsWith('LOCK TABLE')) {
          assert.ok(!fromSource && !readOnly)
          locked = true
          return {}
        }
        const name = /(?:FROM|INTO|UPDATE) public\."([a-z_]+)"/.exec(sql)?.[1]
        assert.ok(name, sql)
        const rows = tx[name] ??= []
        if (sql.startsWith('SELECT')) {
          if (fromSource) {
            const select = sql.slice(7,sql.indexOf(' FROM ')).split(', ')
            assert.equal(params[0], 5001)
            return { rows: rows.map(row => Object.fromEntries(select.map(field => {
              const [, expression, column] = /^(.*) AS "([a-z_]+)"$/.exec(field)
              const value = expression.replace(/::text$/, '')
              return [column, value === 'NULL' ? null : value === '0' ? 0 : value.startsWith("'") ? value.slice(1,-1) : row[column]]
            }))) }
          }
          return { rows: rows.filter(row => params[0].includes(row.id)) }
        }
        assert.ok(!fromSource && !readOnly && locked)
        state.writes++
        if (state.failTable === name) throw Error('synthetic insert failure')
        if (sql.startsWith('UPDATE')) {
          let rowCount = 0
          for (const row of rows) if (params[1].includes(row.id) && row.status === params[2]) { row.status = params[0]; rowCount++ }
          return { rowCount }
        }
        const columns = /\(([^)]+)\) VALUES/.exec(sql)[1].split(', ').map(part => part.slice(1,-1))
        let rowCount = 0
        for (let i = 0; i < params.length; i += columns.length) {
          const inserted = Object.fromEntries(columns.map((key,j) => [key, params[i+j]]))
          assert.ok(!rows.find(row => row.id === inserted.id))
          if (name === 'plans') {
            const version = tx.app_instance_template_versions.find(row => row.id === inserted.template_version_id)
            assert.equal(version.status, 'published')
            assert.equal(tx.app_instance_templates.find(row => row.id === version.template_id).status, 'active')
          }
          rows.push(inserted)
          rowCount++
        }
        return { rowCount }
      },
      async end() {},
    }
  }
  return { state, connect, input: { source, target: targetBinding, readiness: receipt, connect } }
}

test('readonly preview, atomic import, separate readback and identical replay', async () => {
  const original = { id: 'existing', email: 'untouched@example.invalid' }
  const { state, input } = simulate({ users: [original] })
  const { plan, approval } = await runControlTestDataImport(input)
  assert.equal(state.writes, 0)
  assert.equal(plan.tables.users.insertRows, 1)
  assert.ok(!/PRIVATE_TEST_NAME|fixture-credential|test@example/.test(JSON.stringify(plan)))
  const result = await runControlTestDataImport({ ...input, approved: plan, approval })
  assert.equal(result.outcome, 'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED')
  assert.equal(result.commitAcknowledged, true)
  assert.deepEqual(state.target.users[0], original)
  assert.equal(state.target.users[1].is_platform_admin, 0)
  assert.equal(state.target.users[1].created_at, ts)
  assert.equal(state.target.plans[0].status, 'inactive')
  assert.equal(state.target.app_instance_templates[0].status, 'inactive')
  assert.equal(state.target.app_instance_template_versions[0].status, 'archived')
  const commit = state.calls.findIndex(call => call.sql === 'COMMIT')
  assert.notEqual(state.calls[commit].connection, state.calls[commit+1].connection)
  assert.match(state.calls[commit+1].sql, /READ ONLY/)
  assert.ok(state.calls.some(call => call.fromSource && call.sql.includes("status IN ('paid', 'failed', 'canceled', 'expired')")))
  assert.ok(!state.calls.some(call => /public\."(?:auth_sessions|user_credentials|deployment_jobs|first_open_executions)"/.test(call.sql)))
  const writes = state.writes
  assert.equal((await runControlTestDataImport({ ...input, approved: plan, approval })).outcome, 'CONTROL_IMPORT_ALREADY_PRESENT')
  assert.equal(state.writes, writes)
})

test('Neon proxy and RDS verify frontend and backend TLS independently', async t => {
  for (const backend of [false, true]) await t.test(`Neon pg_stat_ssl=${backend} with an authenticated TLS socket`, async () => {
    const fixture = simulate({}, { sourceTls:{ backend } })
    const preview = await runControlTestDataImport({ source, target, readiness:receipt, connect:fixture.connect })
    assert.equal(preview.connections.source.databaseBackendTlsObserved,backend)
    assert.equal(preview.connections.source.serverIdentityVerified,true)
    assert.equal(preview.connections.target.databaseBackendTlsObserved,true)
  })
  const cases = [
    ['unencrypted Neon', { sourceTls:{ encrypted:false } }, 'CONTROL_IMPORT_TLS_UNENCRYPTED', 'Neon', 'clientEncrypted'],
    ['untrusted Neon certificate', { sourceTls:{ authorized:false } }, 'CONTROL_IMPORT_TLS_CERTIFICATE', 'Neon', 'certificateAuthorized'],
    ['wrong Neon hostname', { sourceTls:{ hostname:'different.neon.tech' } }, 'CONTROL_IMPORT_TLS_HOSTNAME', 'Neon', 'serverIdentityVerified'],
    ['wrong Neon database', { sourceTls:{ database:'other' } }, 'CONTROL_IMPORT_NEON_DATABASE_NAME', 'Neon', 'databaseMatches'],
    ['wrong Neon role', { sourceTls:{ login:'other' } }, 'CONTROL_IMPORT_NEON_LOGIN', 'Neon', 'loginMatches'],
    ['Neon writable transaction', { sourceTls:{ readOnly:false } }, 'CONTROL_IMPORT_NEON_TRANSACTION_READ_ONLY', 'Neon', 'readOnlyMatches'],
    ['RDS without backend TLS', { targetTls:{ backend:false } }, 'CONTROL_IMPORT_RDS_BACKEND_TLS', 'RDS', 'databaseBackendTlsObserved'],
    ['untrusted RDS certificate', { targetTls:{ authorized:false } }, 'CONTROL_IMPORT_TLS_CERTIFICATE', 'RDS', 'certificateAuthorized'],
    ['wrong RDS hostname', { targetTls:{ hostname:'different.rds.amazonaws.com' } }, 'CONTROL_IMPORT_TLS_HOSTNAME', 'RDS', 'serverIdentityVerified'],
    ['wrong RDS OID', { targetTls:{ oid:'99' } }, 'CONTROL_IMPORT_RDS_DATABASE_OID', 'RDS', 'databaseOidMatches'],
    ['wrong RDS version', { targetTls:{ version:170000 } }, 'CONTROL_IMPORT_RDS_INSTANCE_VERSION', 'RDS', 'versionMatches'],
  ]
  for (const [label, options, code, side, field] of cases) await t.test(label, async () => {
    const fixture = simulate({},options)
    await assert.rejects(runControlTestDataImport({ source,target,readiness:receipt,connect:fixture.connect }), error =>
      error.message === code && error.databaseDiagnostic.side === side && error.databaseDiagnostic[field] === false)
    assert.equal(fixture.state.writes,0)
  })
  await t.test('pinned IP keeps the Neon DNS name in SNI and certificate validation', () => {
    const options = importPgOptions(source,{ side:'Neon', address:'8.8.4.4' })
    assert.equal(options.host,'8.8.4.4')
    assert.equal(options.ssl.servername,source.host)
    assert.equal(options.ssl.rejectUnauthorized,true)
    assert.equal(options.ssl.checkServerIdentity(options.host,{ subjectaltname:'DNS:' + source.host }),undefined)
    assert.equal(options.ssl.checkServerIdentity(options.host,{ subjectaltname:'DNS:other.neon.tech' }).code,'ERR_TLS_CERT_ALTNAME_INVALID')
  })
})

test('approval, source changes, wrong database and conflicting target rows stop before writes', async () => {
  const { state, input } = simulate()
  const { plan, approval } = await runControlTestDataImport(input)
  await assert.rejects(runControlTestDataImport({ ...input, approved: plan, approval: 'f'.repeat(64) }), /CONTROL_IMPORT_APPROVAL_MISMATCH/)
  state.source.users[0].name = 'changed'
  await assert.rejects(runControlTestDataImport({ ...input, approved: plan, approval }), /CONTROL_IMPORT_SOURCE_CHANGED/)
  state.source.users[0].name = 'PRIVATE_TEST_NAME'
  state.oid = '20000'
  await assert.rejects(runControlTestDataImport({ ...input, approved: plan, approval }), /CONTROL_IMPORT_RDS_DATABASE_OID/)
  state.oid = receipt.migrationBinding.databaseOid
  state.target.users = [{ id: 'usr_synthetic', email: 'other@example.invalid' }]
  await assert.rejects(runControlTestDataImport({ ...input, approved: plan, approval }), /CONTROL_IMPORT_TARGET_ROW_CONFLICT_users/)
  assert.equal(state.writes, 0)
})

test('mid-transaction error rolls back and ambiguous commit performs only independent readback', async () => {
  const { state, input } = simulate()
  const { plan, approval } = await runControlTestDataImport(input)
  const apply = () => runControlTestDataImport({ ...input, approved: plan, approval })
  state.failTable = 'plans'
  await assert.rejects(apply(), /synthetic insert failure/)
  assert.deepEqual(state.target, {})
  assert.ok(!state.calls.some(call => call.sql === 'COMMIT'))
  delete state.failTable
  state.commitMode = 'uncertain'
  await assert.rejects(apply(), /CONTROL_IMPORT_COMMIT_UNCONFIRMED/)
  assert.deepEqual(state.target, {})
  assert.equal(state.calls.filter(call => call.sql === 'COMMIT').length, 1)
  state.commitMode = 'lost'
  assert.equal((await apply()).commitAcknowledged, false)
  assert.equal(state.target.users.length, 1)
  assert.equal(state.calls.filter(call => call.sql === 'COMMIT').length, 2)
})

test('formal command accepts generated target materials and an approved plan with an offline database substitute', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(),'control-data-import-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await createSyntheticMaterials(directory)
  const targetPath = join(directory,'target.json')
  const raw = JSON.parse(await readFile(targetPath,'utf8'))
  const normalized = readPermanentTarget(raw)
  const stackId = name => `arn:aws:cloudformation:${raw.region}:${raw.account}:stack/${name}/00000000-0000-4000-8000-000000000099`
  raw.mode = 'update'
  raw.stackIds = { platform: stackId(normalized.names.platform), cell: stackId(normalized.names.cell) }
  const host = `${raw.rds.identifier}.abcdef.${raw.region}.rds.amazonaws.com`
  raw.control = { host, database: 'techlong_control', logins: {} }
  await writeFile(targetPath, JSON.stringify(raw))
  await writeFile(join(directory,'control-readiness.json'), JSON.stringify({ ...receipt, schema: CONTROL_RECEIPT_SCHEMA, database: raw.control.database,
    scope: controlReceiptScope(normalized.scope), stackId: raw.stackIds.platform, instance: { ...receipt.instance, port: 5432,
      identifier: raw.rds.identifier, host, resourceId: 'db-SYNTHETIC0000000000' }, logins: raw.control.logins }))
  const ca = join(directory,'ca.pem')
  await writeFile(ca, await regionalCa(raw.region))
  const env = { TECHLONG_PLATFORM_RDS_CA_FILE: ca, TECHLONG_CONTROL_IMPORT_SOURCE_URL:
    `postgres://read_only:fixture-credential@${source.host}/sandbox?sslmode=require`,
  TECHLONG_CONTROL_IMPORT_TARGET_URL: `postgres://techlongadmin:fixture-credential@${host}/techlong_control?sslmode=verify-full` }
  const { connect } = simulate({}, { targetBinding: { ...target, host } })
  const out = join(directory,'import.plan.json')
  const plan = await importControlTestDataMain(['plan','--materials',directory,'--out',out],env,{ connect })
  assert.equal(plan.outcome, 'CONTROL_IMPORT_PLAN')
  assert.equal((await importControlTestDataMain(['apply','--materials',directory,'--plan',out,'--approve',plan.approval],env,{ connect })).outcome,
    'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED')
  const result = await promisify(execFile)(process.execPath, ['--experimental-strip-types',
    fileURLToPath(new URL('../ops/platform-hosting-deploy-v1/import-control-test-data.mjs', import.meta.url)), '--help'])
  assert.match(result.stdout, /foundation:import-data/)
})
