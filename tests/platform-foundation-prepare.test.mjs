import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { newMockState, regionalCa, sha256 } from './fixtures/platform-foundation-prepare-aws.mjs'
import { readPermanentTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { createPreparedFoundationDeletion } from '../ops/platform-hosting-deploy-v1/platform-delete-prepared-foundation.mjs'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/platform-foundation-prepare-aws.mjs', import.meta.url))
const example = JSON.parse(await readFile(new URL('../ops/platform-hosting-deploy-v1/target.example.json', import.meta.url)))
const ca = await regionalCa('ca-central-1')

function template({ other = false } = {}) {
  const target = JSON.parse(JSON.stringify(example).replaceAll('123456789012', other ? '123456789012' : '402010193138')
    .replaceAll('eu-west-1', other ? 'eu-west-1' : 'ca-central-1')
    .replaceAll('example-staging', other ? 'alpine-staging' : 'sandbox-staging')
    .replaceAll('example.net', other ? 'alpine.example.net' : 'sandbox.example.org'))
  for (const key of ['hostedZoneId', 'certificateArn']) target.edge[key] = null
  target.rds.ca.pin.arn = null
  target.rds.ca.pin.versionId = null
  target.rds.ca.sha256 = other ? null : sha256(ca)
  return target
}

async function scene(t, { target = template(), mock = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'foundation prepare-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const write = (file, value) => writeFile(join(directory, file), JSON.stringify(value))
  const read = async file => JSON.parse(await readFile(join(directory, file), 'utf8'))
  await write('target.json', target)
  await write('provider-state.json', newMockState(mock))
  const npm = process.env.npm_execpath ?? (process.platform === 'win32' ?
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null)
  async function run(script, args, expected = 0) {
    const command = npm ? process.execPath : 'npm'
    try {
      const { stdout } = await exec(command, [...(npm ? [npm] : []), 'run', '--silent', script, '--', ...args],
        { cwd: root, windowsHide: true, maxBuffer: 1024 * 1024 })
      assert.equal(expected, 0, stdout)
      return JSON.parse(stdout)
    } catch (error) {
      assert.equal(error.code, expected, error.stderr || error.stdout || error.message)
      return JSON.parse(error.stderr?.trim() || error.stdout)
    }
  }
  const prepare = (args = [], expected) => run('foundation:prepare', [directory, '--offline-adapter', adapter, ...args], expected)
  return { directory, write, read, prepare, state: () => read('provider-state.json'), config: expected => run('foundation:config', [directory], expected) }
}

const operations = ['route53:create-hosted-zone', 'route53:change-tags-for-resource', 'acm:request-certificate',
  'route53:change-resource-record-sets', 'secretsmanager:create-secret']

test('npm prepares missing pins and config without a Trust Store or S3 trust materials', async t => {
  const fixture = await scene(t)
  const original = await readFile(join(fixture.directory, 'target.json'))
  const premature = await fixture.config(1)
  assert.equal(premature.issues.filter(row => /hostedZoneId|certificateArn|pin.arn|pin.versionId/.test(row.field)).length, 4)
  const plan = await fixture.prepare()
  assert.equal(plan.outcome, 'FOUNDATION_PREPARE_PLAN')
  assert.deepEqual(Object.keys(plan.resources), ['hostedZone', 'certificate', 'rdsCa'])
  assert.deepEqual(Object.values(plan.resources).map(row => row.disposition), ['create', 'create', 'create'])
  assert.equal(plan.costs.estimatedNewMonthlyBase, 0.9)
  assert.deepEqual((await fixture.state()).writes, [])
  assert.deepEqual(await readFile(join(fixture.directory, 'target.json')), original)
  const denied = await fixture.prepare(['--apply', '--approve', '0'.repeat(64)], 1)
  assert.equal(denied.code, 'FOUNDATION_PREPARE_APPROVAL_MISMATCH')
  assert.deepEqual((await fixture.state()).writes, [])
  const result = await fixture.prepare(['--apply', '--approve', plan.approval])
  assert.equal(result.outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual((await fixture.state()).writes, operations)
  assert.deepEqual(await readFile(result.backup), original)
  const target = await fixture.read('target.json')
  assert.equal(target.edge.hostedZoneId, result.resources.hostedZone.id)
  assert.equal(target.edge.certificateArn, result.resources.certificate.id)
  assert.equal(Object.hasOwn(target.edge, 'trustStoreArn'), false)
  assert.equal(target.rds.ca.pin.arn, result.resources.rdsCa.id)
  assert.equal(target.rds.ca.pin.versionId, result.resources.rdsCa.versionId)
  assert.equal(target.rds.ca.sha256, sha256(ca))
  assert.deepEqual(target.network, template().network)
  assert.equal((await fixture.config()).outcome, 'FOUNDATION_CONFIG_READY')
  assert.deepEqual((await fixture.read('deploy.json')).foundationPreparation.resources, result.resources)
  assert.equal(result.resources.certificate.createdValidationRecords.length, 2)
  const prepared = createPreparedFoundationDeletion({ receipt: (await fixture.read('deploy.json')).foundationPreparation,
    target: readPermanentTarget(target), request: () => assert.fail('constructing a deletion adapter must not access AWS') })
  assert.deepEqual(prepared.exclusiveChecks, ['hostedZone', 'certificate'])
  assert.equal((await fixture.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual((await fixture.state()).writes, operations)
  assert.equal((await readdir(fixture.directory)).filter(file => file.endsWith('.bak')).length, 1)

  const historical = await fixture.read('foundation-prepare.receipt.json')
  historical.resources.trustStore = { id: 'arn:aws:elasticloadbalancing:ca-central-1:402010193138:truststore/history/0123456789abcdef',
    ownership: 'shared' }
  await fixture.write('foundation-prepare.receipt.json', historical)
  const currentPlan = await fixture.prepare()
  assert.equal(currentPlan.resources.trustStore, undefined)
  const repeated = await fixture.prepare(['--apply', '--approve', currentPlan.approval])
  assert.deepEqual(repeated.resources.trustStore, historical.resources.trustStore)
  assert.deepEqual((await fixture.state()).writes, operations)

  const sharedTarget = structuredClone(target)
  const shared = await scene(t, { target: sharedTarget, mock: {
    ...await fixture.state(), writes: [], zoneTags: [], certTags: [],
  } })
  const state = await shared.state()
  state.zone.CallerReference = 'external-owner'
  state.secret.tags = []
  await shared.write('provider-state.json', state)
  const reused = await shared.prepare()
  assert.deepEqual(Object.values(reused.resources).map(row => [row.disposition, row.ownership]), Array(3).fill(['reuse', 'shared']))
  assert.equal(reused.costs.estimatedNewMonthlyBase, 0)
  assert.equal((await shared.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual((await shared.state()).writes, [])
})

test('a lost create response and a definite failed write resume the approved batch without another create', async t => {
  const fixture = await scene(t, { mock: { loseOnce: 'acm:request-certificate', denyOnce: 'secretsmanager:create-secret' } })
  const plan = await fixture.prepare()
  assert.equal((await fixture.prepare(['--apply'], 1)).code, 'AWS_REQUEST_UNCONFIRMED')
  assert.equal((await fixture.prepare()).approval, plan.approval)
  assert.equal((await fixture.prepare(['--apply'], 1)).code, 'AccessDeniedException')
  assert.equal((await fixture.read('target.json')).edge.hostedZoneId, null)
  assert.equal((await fixture.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_READY')
  assert.deepEqual((await fixture.state()).writes, [...operations.slice(0, 5), ...operations.slice(4)])
})

test('a second account and region wait for external DNS and resumes same plan to issue and pin the regional CA', async t => {
  const fixture = await scene(t, { target: template({ other: true }), mock: { externalDns: true } })
  assert.equal((await fixture.prepare()).region, 'eu-west-1')
  const waited = await fixture.prepare(['--apply'])
  assert.equal(waited.outcome, 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM')
  assert.ok(waited.manual.some(row => row.type === 'NS'))
  assert.ok(waited.manual.some(row => row.type === 'CNAME'))
  assert.equal((await fixture.read('target.json')).edge.certificateArn, null)
  const state = await fixture.state()
  await fixture.write('provider-state.json', { ...state, externalCnameDone: true })
  const awaitingDelegation = await fixture.prepare(['--apply'])
  assert.equal(awaitingDelegation.outcome, 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM')
  assert.equal(awaitingDelegation.resources.certificate.status, 'ISSUED')
  assert.ok(awaitingDelegation.manual.some(row => row.type === 'NS'))
  await fixture.write('provider-state.json', { ...await fixture.state(), externalDns: false })
  const done = await fixture.prepare(['--apply'])
  assert.equal(done.outcome, 'FOUNDATION_PREPARE_READY')
  assert.match(done.resources.certificate.id, /^arn:aws:acm:eu-west-1:123456789012:/)
  assert.equal(done.resources.rdsCa.sha256, sha256(await regionalCa('eu-west-1')))
  assert.deepEqual((await fixture.state()).writes, operations)
  assert.equal((await fixture.config()).outcome, 'FOUNDATION_CONFIG_READY')
})

test('invalid target bindings, wrong identity and drift produce zero new writes', async t => {
  const bad = template()
  bad.edge.certificateArn = example.edge.certificateArn
  bad.rds.ca.pin.arn = example.rds.ca.pin.arn
  const invalid = await scene(t, { target: bad })
  const diagnostics = await invalid.prepare([], 1)
  assert.deepEqual(diagnostics.issues.map(row => row.field), ['edge.certificateArn', 'rds.ca.pin.arn'])
  assert.deepEqual((await invalid.state()).calls, [])

  const wrong = await scene(t, { mock: { foreignIdentity: true } })
  assert.equal((await wrong.prepare([], 1)).code, 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  assert.deepEqual((await wrong.state()).writes, [])

  const drift = await scene(t)
  await drift.prepare()
  const target = await drift.read('target.json')
  target.edge.domain = 'another.' + target.edge.zoneName
  await drift.write('target.json', target)
  assert.equal((await drift.prepare(['--apply'], 1)).code, 'FOUNDATION_PREPARE_TARGET_CHANGED')
  assert.deepEqual((await drift.state()).writes, [])
})
