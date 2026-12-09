import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { deletionPreviewRequest } from '../ops/platform-hosting-deploy-v1/permanent-cli.mjs'
import { objects, nativeDeletionSettings } from './fixtures/platform-permanent-delete-fixture.mjs'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'

const entry = fileURLToPath(new URL('../ops/platform-hosting-deploy-v1/delete-platform.mjs', import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/platform-permanent-delete-fixture.mjs', import.meta.url))

test('a bounded AWS deletion preview only dispatches approved reads and counts failed requests', async () => {
  const counts = {}
  const calls = []
  const request = deletionPreviewRequest(async (service, action) => {
    calls.push(`${service}:${action}`)
    throw Error('provider refused')
  }, counts, { max: 1, operations: ['ecs:describe-clusters'] })
  await assert.rejects(request('iam', 'get-role'), /DELETION_PREVIEW_ACTION_OUT_OF_SCOPE/)
  await assert.rejects(request('s3api', 'get-object'), /DELETION_PREVIEW_READ_ONLY/)
  await assert.rejects(request('ecs', 'describe-clusters'), /provider refused/)
  await assert.rejects(request('ecs', 'describe-clusters'), /DELETION_PREVIEW_REQUEST_CEILING/)
  assert.deepEqual(calls, ['ecs:describe-clusters'])
  assert.deepEqual(counts, { 'ecs:describe-clusters': 1 })
})

async function scenario(t, given = {}) {
  const root = await mkdtemp(join(tmpdir(), 'techlong-delete-cli-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configFile = join(root, 'config.json')
  const fixture = join(root, 'synthetic-resources.json')
  const evidence = join(root, given.defaultEvidence ? 'delete-evidence' : 'external-evidence')
  const deployPrincipalArn = 'arn:aws:iam::111111111111:role/PlatformPublisher'
  const config = {
    scope: {
      partition: 'aws', account: '111111111111', region: 'ca-central-1', environment: 'fixture-platform',
      stackName: 'PlatformOriginal', principalArn: given.sameOperator ? deployPrincipalArn :
        'arn:aws:iam::111111111111:role/IndependentPlatformRetirer',
      coordinationTable: 'external-operations-receipts',
    },
    deletion: { deployPrincipalArn, runtimePrincipalArns: ['arn:aws:iam::111111111111:role/PlatformWeb'],
      ...(given.scoped && { inventory: 'scoped' }) },
    fixture,
  }
  if (given.nativeFixture) {
    config.nativeFixture = true
    Object.assign(config.deletion, nativeDeletionSettings(config.scope))
  }
  const save = state => writeFile(fixture, JSON.stringify(state), 'utf8')
  const read = async () => JSON.parse(await readFile(fixture, 'utf8'))
  const command = (args, code) => {
    const child = spawnSync(process.execPath, [entry, ...args, '--config', configFile, '--offline-adapter', adapter], {
      encoding: 'utf8', windowsHide: true, timeout: 15000,
    })
    assert.ifError(child.error)
    assert.equal(child.status, code, child.stderr || child.stdout)
    return JSON.parse(child.stdout || child.stderr)
  }
  await writeFile(configFile, JSON.stringify(config), 'utf8')
  await save({ objects, states: {}, calls: [], ...given })
  let planNumber = 0
  const plan = (code = 0) => {
    const file = join(root, 'plan-' + (++planNumber) + '.json')
    return { ...command(['--out', file], code), file }
  }
  const apply = (approved, code = 0) => command(
    ['apply', '--plan', approved.file, '--approve', approved.sha256,
      ...(given.defaultEvidence ? [] : ['--evidence', evidence])], code,
  )
  const applyManifest = async manifest => {
    const file = join(root, 'alternate-approved-plan.json')
    await writeFile(file, JSON.stringify(manifest), 'utf8')
    return apply({ file, sha256: hash(manifest) }, 2)
  }
  return { plan, apply, applyManifest, read, save, scope: config.scope, evidence }
}

test('default preview is read only and binds multiple tenants, shared objects and a cross-region last copy', async t => {
  const io = await scenario(t)
  const approved = io.plan()
  assert.deepEqual((await io.read()).calls, [])
  const { details } = approved.manifest
  assert.equal(details.policy, 'delete-all-owned/v1')
  assert.equal(details.objects.find(item => item.id === 'public-dns').action, 'detach')
  assert.equal(details.objects.find(item => item.id === 'uploads').action, 'detach')
  assert.equal(details.objects.find(item => item.id === 'old-snapshot').region, 'us-east-1')
  assert.equal(details.dataImpact.backups[0].lastCopy, true)
  assert.deepEqual(details.dataImpact.databases, ['techlong_control', 'tenant_alpha_db', 'tenant_beta_db'])
})

test('the deployment operator can preview real scope but receives a blocked, non-executable plan', async t => {
  const io = await scenario(t, { sameOperator: true })
  const approved = io.plan(2)
  assert.equal(approved.manifest.details.objects.length, objects.length)
  assert.ok(approved.manifest.details.blockers.some(item => item.code === 'INDEPENDENT_DELETION_IDENTITY_REQUIRED'))
  assert.equal(io.apply(approved, 2).code, 'DELETION_PLAN_HAS_BLOCKERS')
  assert.deepEqual((await io.read()).calls, [])
})

test('apply freezes first, respects dependencies, keeps shared parents, verifies exact IDs, and repeats without writes', async t => {
  const io = await scenario(t)
  const approved = io.plan()
  const result = io.apply(approved)
  const state = await io.read()
  assert.equal(result.outcome, 'DELETION_VERIFIED')
  assert.equal(state.calls[0], 'freeze-platform')
  assert.ok(state.calls.indexOf('remove:beta-service') < state.calls.indexOf('remove:public-dns'))
  assert.ok(state.calls.indexOf('remove:shared-platform-rds') < state.calls.indexOf('remove:old-snapshot'))
  assert.ok(state.calls.indexOf('remove:old-snapshot') < state.calls.indexOf('remove:kms'))
  assert.equal(result.resources.find(item => item.id === 'aws-managed-key').status, 'history')
  assert.equal(result.resources.find(item => item.id === 'public-dns').status, 'detached')
  assert.deepEqual(result.independentInventory.objects, ['aws-managed-key'])
  assert.equal(JSON.parse(await readFile(result.evidence, 'utf8')).approval, approved.sha256)
  assert.equal(io.apply(approved).writes, 0)
  assert.deepEqual((await io.read()).calls, state.calls)
})

test('an in-flight payment or first-open blocks every destructive action and allows exact approval to resume', async t => {
  const io = await scenario(t, { active: true })
  const approved = io.plan()
  const refused = io.apply(approved, 2)
  assert.equal(refused.blockers[0].code, 'APPROVAL_OR_PAYMENT_IN_FLIGHT')
  const state = await io.read()
  assert.deepEqual(state.calls, ['freeze-platform'])
  await io.save({ ...state, active: false })
  assert.equal(io.apply(approved).ok, true)
  assert.equal((await io.read()).calls.filter(id => id === 'freeze-platform').length, 1)
})

test('lost delete response holds dependents, continues independent objects, and never repeats an unknown mutation', async t => {
  const io = await scenario(t, { failure: { id: 'shared-platform-rds', effect: 'pending' } })
  const approved = io.plan()
  const incomplete = io.apply(approved, 2)
  assert.equal(incomplete.outcome, 'DELETION_INCOMPLETE')
  assert.equal(incomplete.remaining.find(item => item.id === 'shared-platform-rds').status, 'pending')
  assert.equal(incomplete.remaining.find(item => item.id === 'old-snapshot').attempt.status, 'PREREQUISITE_NOT_CLEARED')
  const state = await io.read()
  assert.ok(state.calls.includes('remove:uploads'))
  assert.ok(!state.calls.includes('remove:kms'))
  assert.equal(io.apply(approved, 2).outcome, 'DELETION_INCOMPLETE')
  assert.equal((await io.read()).calls.filter(id => id === 'remove:shared-platform-rds').length, 1)
  const after = await io.read()
  await io.save({ ...after, states: { ...after.states, 'shared-platform-rds': 'absent' } })
  assert.equal(io.apply(approved).outcome, 'DELETION_VERIFIED')
  assert.equal((await io.read()).calls.filter(id => id === 'remove:shared-platform-rds').length, 1)
})

test('approval mismatch, transitive new resource, and incomplete enumeration block before freeze', async t => {
  const io = await scenario(t)
  const approved = io.plan()
  assert.equal(io.apply({ ...approved, sha256: '0'.repeat(64) }, 2).code, 'APPROVED_PLAN_MISMATCH')
  const state = await io.read()
  const next = { ...state, objects: [...state.objects, { ...objects[5], id: 'new-cross-region-backup' }] }
  await io.save(next)
  assert.equal(io.apply(approved, 2).blockers[0].code, 'RESOURCE_OUTSIDE_APPROVED_DELETION')
  await io.save({ ...state, incompleteScan: true })
  const blocked = io.plan(2)
  assert.equal(blocked.manifest.details.blocked, true)
  assert.equal(io.apply(blocked, 2).code, 'DELETION_PLAN_HAS_BLOCKERS')
  await io.save({ ...state, states: { uploads: 'unknown' } })
  assert.ok(io.plan(2).manifest.details.blockers.some(item => item.id === 'uploads' && item.code === 'EXACT_TARGET_READ_UNCONFIRMED'))
  assert.deepEqual((await io.read()).calls, [])
})

test('full deletion rejects a retained last copy or platform asset before any writes', async t => {
  const io = await scenario(t, { retain: true, objects: objects.map(item => item.id === 'old-snapshot'
    ? { ...item, action: 'retain' } : item.id === 'kms' ? { ...item, action: 'retain' } : item) })
  const preview = io.plan(2)
  assert.deepEqual(preview.manifest.details.blockers.filter(item => item.code === 'FULL_DELETION_RETENTION_CONFLICT')
    .map(item => item.id).sort(), ['kms', 'old-snapshot'])
  assert.equal(io.apply(preview, 2).code, 'DELETION_PLAN_HAS_BLOCKERS')
  assert.deepEqual((await io.read()).calls, [])
})

test('scoped apply explicitly retains the ECR, uses the default evidence directory and can be repeated', async t => {
  const repo = { ...objects.at(-1), id: 'retained-repository', kind: 'ecr-repository',
    physicalId: 'fixture:retained-repository', action: 'retain', ownership: 'exclusive' }
  const io = await scenario(t, { scoped: true, defaultEvidence: true, objects: [...objects, repo] })
  const approved = io.plan()
  assert.equal(approved.manifest.details.policy, 'delete-scoped/v1')
  const result = io.apply(approved)
  assert.equal(result.outcome, 'DELETION_VERIFIED')
  assert.deepEqual(result.remaining, [])
  assert.deepEqual(result.retained.map(item => item.id), [repo.id])
  assert.deepEqual(result.possibleRetainedResourceCharges, [repo.id])
  assert.equal((await io.read()).calls.includes('remove:' + repo.id), false)
  assert.equal(JSON.parse(await readFile(result.evidence, 'utf8')).approval, approved.sha256)
  assert.equal(io.apply(approved).writes, 0)
})

test('scoped apply stops when the retained repository cannot be confirmed after plan', async t => {
  const repo = { ...objects.at(-1), id: 'retained-repository', kind: 'ecr-repository',
    physicalId: 'fixture:retained-repository', action: 'retain', ownership: 'exclusive' }
  const io = await scenario(t, { scoped: true, objects: [...objects, repo] })
  const approved = io.plan()
  await io.save({ ...await io.read(), states: { [repo.id]: 'absent' } })
  const result = io.apply(approved, 2)
  assert.ok(result.blockers.some(item => item.id === repo.id && item.code === 'APPROVED_RETENTION_UNCONFIRMED'))
  assert.equal(result.writes, 0)
})

test('scoped CLI calls the real native inventory and deletion adapters through a simulated AWS transport', async t => {
  const io = await scenario(t, { nativeFixture: true, defaultEvidence: true })
  const approved = io.plan()
  assert.equal(approved.manifest.details.policy, 'delete-scoped/v1')
  const before = await io.read()
  assert.ok(before.requests.every(request => /^(describe|get|list)-/.test(request.action)))
  const applied = io.apply(approved)
  assert.equal(applied.outcome, 'DELETION_VERIFIED')
  assert.equal(applied.resources.find(item => item.kind === 'log-group').status, 'absent')
  assert.deepEqual(applied.retained.map(item => item.physicalId), ['retained-repository'])
  assert.equal(io.apply(approved).writes, 0)
  const { requests } = await io.read()
  assert.ok(requests.every(request => !['describe-regions', 'list-stacks', 'list-repositories'].includes(request.action)))
  assert.deepEqual(requests.filter(request => !/^(describe|get|list)-/.test(request.action)).map(request => request.action),
    ['delete-stack'])
  assert.ok(requests.every(request => request.action !== 'describe-repositories' ||
    JSON.stringify(request.input.repositoryNames) === '["retained-repository"]'))
})

test('an RDS retention flag blocks even when no backup has been created or found yet', async t => {
  const io = await scenario(t, { databases: [{ dbiResourceId: 'db-TEST', deleteAutomatedBackups: false }] })
  assert.ok(io.plan(2).manifest.details.blockers.some(item =>
    item.id === 'db-TEST' && item.code === 'FULL_DELETION_RETENTION_CONFLICT'))
  assert.deepEqual((await io.read()).calls, [])
})

test('historical plans lack the full-deletion policy and cannot acquire the operation lock', async t => {
  const io = await scenario(t)
  const { manifest } = io.plan()
  delete manifest.details.policy
  assert.equal((await io.applyManifest(manifest)).code, 'FRESH_FULL_DELETION_PLAN_REQUIRED')
  await mkdir(io.evidence)
  assert.deepEqual((await io.read()).calls, [])
})

test('loss of exact readback between preview and apply blocks before freezing or deleting', async t => {
  const io = await scenario(t)
  const approved = io.plan()
  const state = await io.read()
  await io.save({ ...state, states: { 'shared-platform-rds': 'unknown' } })
  const result = io.apply(approved, 2)
  assert.equal(result.stage, 'CHECK_APPROVED_SCOPE')
  assert.ok(result.blockers.some(item => item.id === 'shared-platform-rds' && item.code === 'EXACT_TARGET_READ_UNCONFIRMED'))
  assert.deepEqual((await io.read()).calls, [])
})

test('a resource created by in-flight work blocks deletion after drain and can be included in a new exact plan', async t => {
  const lateResource = { ...objects[5], id: 'last-in-flight-backup', physicalId: 'fixture:last-in-flight-backup' }
  const io = await scenario(t, { lateResource })
  const stale = io.plan()
  const refused = io.apply(stale, 2)
  assert.equal(refused.stage, 'CHECK_DRAINED_SCOPE')
  assert.ok(refused.blockers.some(item => item.id === lateResource.id && item.code === 'RESOURCE_OUTSIDE_APPROVED_DELETION'))
  assert.deepEqual((await io.read()).calls, ['freeze-platform'])
  assert.equal(io.apply(io.plan()).outcome, 'DELETION_VERIFIED')
  assert.equal((await io.read()).calls.filter(id => id === 'freeze-platform').length, 1)
})

test('an operation already holding the platform stack lock blocks deletion without writes', async t => {
  const io = await scenario(t)
  const approved = io.plan()
  const { scope, evidence } = io
  await mkdir(evidence)
  const exactKey = hash([scope.account, scope.region, scope.stackName])
  await writeFile(join(evidence, 'offline-lock-' + exactKey + '.json'), JSON.stringify({ approval: 'another-operation' }))
  assert.equal(io.apply(approved, 2).code, 'PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
  assert.deepEqual((await io.read()).calls, [])
})
