import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'
import { parseAwsCliFailure } from '../ops/platform-hosting-deploy-v1/permanent-cli.mjs'
import { controlRecord, domain, image, platformEnvironment, release } from './fixtures/platform-permanent-deploy-fixture.mjs'

const entry = fileURLToPath(new URL('../ops/platform-hosting-deploy-v1/deploy.mjs', import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/platform-permanent-deploy-fixture.mjs', import.meta.url))
const readyReceipt = { rdsResourceId: platformEnvironment.rds.resourceId, receiptId: 'fixture-independent-rds-readiness' }

test('AWS CLI typed errors survive structured output and an exhausted retry suffix', () => {
  const detail = 'Requested resource not found: Table: synthetic-table not found'
  const expected = { providerCode: 'ResourceNotFoundException', providerDetail: detail }
  assert.deepEqual(parseAwsCliFailure(JSON.stringify({ Code: expected.providerCode, Message: detail })), expected)
  assert.deepEqual(parseAwsCliFailure(
    'aws: [ERROR]: An error occurred (ResourceNotFoundException) when calling the DescribeTable operation (reached max retries: 0): ' + detail,
  ), expected)
  assert.deepEqual(parseAwsCliFailure(
    'An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id sample does not exist',
  ), { providerCode: 'ValidationError', providerDetail: 'Stack with id sample does not exist' })
  assert.equal(parseAwsCliFailure('CLI failed before receiving a response').providerCode, undefined)
})

async function scenario(t, state = {}, revision = 'b') {
  const directory = await mkdtemp(join(tmpdir(), 'techlong-permanent-deploy-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const configFile = join(directory, 'config.json')
  const mockState = join(directory, 'cloud.json')
  const evidence = join(directory, 'evidence')
  const save = value => writeFile(mockState, JSON.stringify(value), 'utf8')
  const read = async () => JSON.parse(await readFile(mockState, 'utf8'))
  await save({ writes: [], environment: null, release: null, ...state })
  await writeFile(configFile, JSON.stringify({
    scope: {
      partition: 'aws', account: '111111111111', region: 'ca-central-1', environment: 'platform-sandbox',
      stackName: 'PlatformSandbox', principalArn: 'arn:aws:iam::111111111111:role/PlatformDeployer',
      coordinationTable: 'external-platform-coordination',
    },
    mockState, image: image(revision),
  }), 'utf8')
  const command = (mode, args, expectedStatus) => {
    const child = spawnSync(process.execPath, [entry, ...mode, '--config', configFile, '--offline-adapter', adapter, ...args], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    })
    assert.ifError(child.error)
    assert.equal(child.status, expectedStatus, child.stderr || child.stdout)
    return JSON.parse(child.stdout || child.stderr)
  }
  const plan = async (name = 'plan', explicit = true) => {
    const file = join(directory, name + '.json')
    const result = command(explicit ? ['plan'] : [], ['--out', file], 0)
    const onDisk = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(onDisk, result.manifest)
    assert.equal(hash(onDisk), result.sha256)
    assert.match(onDisk.execution, /^offline:[a-f0-9]{64}$/)
    return { ...result, file }
  }
  const apply = async ({ file, sha256 }, expectedStatus = 0) => {
    const result = command(['apply'], ['--plan', file, '--approve', sha256, '--evidence', evidence], expectedStatus)
    if (result.evidence) {
      const saved = JSON.parse(await readFile(result.evidence, 'utf8'))
      assert.equal(saved.operation, 'deploy')
      assert.equal(saved.approval, sha256)
      assert.equal(saved.result.outcome, result.outcome)
    }
    return result
  }
  const alter = async changes => save({ ...await read(), ...changes })
  const writes = async () => (await read()).writes
  return { plan, apply, read, alter, writes }
}

test('default plan is read-only, initial apply parks the environment, and fresh readiness resumes at Web', async t => {
  const fixture = await scenario(t)
  const first = await fixture.plan('foundation', false)
  assert.equal(first.manifest.details.foundation.action, 'create')
  assert.equal(first.manifest.details.web, null)
  assert.deepEqual(await fixture.writes(), [])
  const parked = await fixture.apply(first, 2)
  assert.equal(parked.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED')
  assert.equal(parked.automaticCleanup, false)
  assert.deepEqual(parked.environment.rds, platformEnvironment.rds)
  assert.deepEqual(await fixture.writes(), [['environment', 'create']])

  await fixture.alter({ controlReceipt: readyReceipt })
  const web = await fixture.plan('web')
  assert.equal(web.manifest.details.foundation.action, 'noop')
  assert.equal(web.manifest.details.web.action, 'create')
  const deployed = await fixture.apply(web)
  assert.equal(deployed.outcome, 'DEPLOYED')
  assert.equal(deployed.url, 'https://' + domain)
  assert.equal(deployed.imageDigest, 'sha256:' + 'b'.repeat(64))
  assert.deepEqual(deployed.controlDatabase, {
    instance: platformEnvironment.rds.resourceId, database: 'techlong_control', receiptSha256: hash(readyReceipt),
  })
  assert.deepEqual(deployed.website.controlRecord, controlRecord)

  const repeat = await fixture.apply(web)
  assert.equal(repeat.outcome, 'ALREADY_READY')
  assert.equal(repeat.writes, 0)
  const noop = await fixture.plan('same-version')
  assert.equal(noop.manifest.details.web.action, 'noop')
  assert.equal((await fixture.apply(noop)).outcome, 'ALREADY_READY')
  assert.deepEqual(await fixture.writes(), [['environment', 'create'], ['web', 'create']])
})

test('Web update independently verifies the new image and preserves physical ALB and RDS', async t => {
  const fixture = await scenario(t, { environment: platformEnvironment, release: release('a'), controlReceipt: readyReceipt })
  const plan = await fixture.plan()
  assert.equal(plan.manifest.details.web.action, 'update')
  assert.equal(plan.manifest.details.previousRelease.image, image('a'))
  const result = await fixture.apply(plan)
  assert.equal(result.runtime.image, image('b'))
  assert.deepEqual(result.environment, platformEnvironment)
  assert.deepEqual(await fixture.writes(), [['web', 'update']])
})

test('a failed update reports rollback only with a verified prior release and control record', async t => {
  const fixture = await scenario(t, {
    environment: platformEnvironment, release: release('a'), controlReceipt: readyReceipt, failure: 'rollback',
  })
  const result = await fixture.apply(await fixture.plan(), 2)
  assert.equal(result.outcome, 'ROLLED_BACK')
  assert.equal(result.automaticCleanup, false)
  assert.equal(result.runtime.image, image('a'))
  assert.deepEqual(result.website.controlRecord, controlRecord)
  assert.deepEqual((await fixture.read()).environment, platformEnvironment)
  assert.deepEqual(await fixture.writes(), [['web', 'update']])
})

test('an ambiguous submission never resubmits, and readback can settle the original approval', async t => {
  const fixture = await scenario(t, {
    environment: platformEnvironment, release: release('a'), controlReceipt: readyReceipt, failure: 'unknown-before-change',
  })
  const plan = await fixture.plan()
  const first = await fixture.apply(plan, 2)
  assert.equal(first.outcome, 'RESULT_UNCONFIRMED')
  assert.equal(first.hold, true)
  assert.equal(first.automaticCleanup, false)
  const repeat = await fixture.apply(plan, 2)
  assert.equal(repeat.code, 'WRITE_ALREADY_ATTEMPTED_INSPECT')
  assert.equal(repeat.writes, 0)
  assert.deepEqual(await fixture.writes(), [['web', 'update']])
  await fixture.alter({ release: release('b') })
  const verified = await fixture.apply(plan)
  assert.equal(verified.outcome, 'ALREADY_READY')
  assert.equal(verified.runtime.image, image('b'))
  assert.deepEqual(await fixture.writes(), [['web', 'update']])
})

test('a lost Web acknowledgement can succeed only after both independent readbacks', async t => {
  const fixture = await scenario(t, {
    environment: platformEnvironment, release: release('a'), controlReceipt: readyReceipt, failure: 'unknown-after-change',
  })
  const result = await fixture.apply(await fixture.plan())
  assert.equal(result.outcome, 'DEPLOYED_CONFIRMED_BY_READBACK')
  assert.equal(result.runtime.image, image('b'))
  assert.deepEqual(result.website.controlRecord, controlRecord)
  assert.equal(result.automaticCleanup, false)
  assert.deepEqual(await fixture.writes(), [['web', 'update']])
})

test('approval, operator identity, and physical RDS drift fail before any Web write', async t => {
  const fixture = await scenario(t, { environment: platformEnvironment, release: release('a'), controlReceipt: readyReceipt })
  const plan = await fixture.plan()
  const tampered = await fixture.apply({ ...plan, sha256: '0'.repeat(64) }, 2)
  assert.equal(tampered.code, 'APPROVED_PLAN_MISMATCH')
  await fixture.alter({ account: '222222222222' })
  assert.equal((await fixture.apply(plan, 2)).code, 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  await fixture.alter({ account: '111111111111', environment: {
    ...platformEnvironment, rds: { ...platformEnvironment.rds, resourceId: 'db-WRONGRESOURCE' },
  } })
  const drift = await fixture.apply(plan, 2)
  assert.equal(drift.code, 'SHARED_DATABASE_BINDING_CHANGED')
  assert.equal(drift.outcome, 'RESULT_UNCONFIRMED')
  assert.deepEqual(await fixture.writes(), [])
})

test('a partial success that cannot read the website and control record stays unresolved', async t => {
  const fixture = await scenario(t, {
    environment: platformEnvironment, release: release('a'), controlReceipt: readyReceipt, invalidWebsite: true,
  })
  const plan = await fixture.plan()
  const result = await fixture.apply(plan, 2)
  assert.equal(result.outcome, 'RESULT_UNCONFIRMED')
  assert.equal(result.code, 'WEB_OR_CONTROL_READBACK_FAILED')
  assert.equal(result.automaticCleanup, false)
  assert.equal(result.hold, true)
  assert.deepEqual(await fixture.writes(), [['web', 'update']])
})
