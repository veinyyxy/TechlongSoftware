import assert from 'node:assert/strict'
import test from 'node:test'
import { sharedRdsTenantNames } from '../lib/deployments/execution/first-open-shared-rds.mjs'
import { projectFailedPg, withdrawFailedFirstOpen } from '../ops/platform-hosting-deploy-v1/failed-first-open-withdrawal.mjs'

const account = '123456789012'
const region = 'ca-central-1'
const environment = 'sandbox-example'
const instanceId = 'app_' + 'a'.repeat(24)
const executionId = 'exec_' + 'b'.repeat(32)
const deploymentId = 'dep_' + 'c'.repeat(24)
const approval = 'd'.repeat(64)
const stableIdentityHash = 'e'.repeat(64)
const operationHash = 'f'.repeat(64)
const marker = 'tl_epoch_' + stableIdentityHash.slice(0, 24) + '_g1_e1'
const scope = { account, region, environment }
const names = sharedRdsTenantNames(stableIdentityHash)
const database = { name: names.database, owner: names.managementRole,
  roles: [names.managementRole, names.applicationRole, names.inspectorRole].sort(),
  ownershipMarker: names.ownershipMarker, stableIdentityHash, deploymentId, operationHash, marker }
const logicalStackNames = ['workload', 'execution', 'media']
const stacks = Object.fromEntries(logicalStackNames.map(kind => {
  const name = 'sandbox-example-' + kind
  return [kind, { name, id: `arn:aws:cloudformation:${region}:${account}:stack/${name}/00000000-0000-4000-8000-000000000000` }]
}))
const secretName = `techlong/${environment}/tenant/${instanceId.replace('_', '')}_${stableIdentityHash.slice(0, 10)}/runtime/g1`
const secret = { name: secretName, arn: `arn:aws:secretsmanager:${region}:${account}:secret:${secretName}-abcdef`, versionId: '1'.repeat(32) }
const media = { bucket: 'example-tenants', prefix: `tenants/${instanceId}/` }

function pgComment(kind, name) {
  return JSON.stringify({
    schemaVersion: 1, kind, ownershipMarker: names.ownershipMarker,
    marker: { ownershipMarker: names.ownershipMarker, stableIdentityHash, resourceGeneration: 1,
      ownerDeploymentId: deploymentId, externalOperationHash: operationHash, externalOperationMarker: marker,
      name, lifecycleState: 'reserved' },
  })
}

function catalog() {
  const roles = database.roles.map((name, i) => ({
    name, oid: String(1000 + i), comment: pgComment('techlong_tenant_role', name), clients: 0,
    manageable: true, restricted: true, login: false,
  }))
  return { roles, database: { name: names.database, oid: '2001', ownerOid: roles.find(row => row.name === names.managementRole).oid,
    open: false, clients: 0, canSetOwner: true, comment: null } }
}

function scenario() {
  const state = { blocked: [], secretState: 'present', secret, media, stacks: structuredClone(stacks),
    objects: [{ Key: media.prefix + 'one', VersionId: 'v1' }, { Key: media.prefix + 'upload', UploadId: 'upload1' }], database }
  const pg = catalog()
  pg.database.open = true
  pg.database.comment = pgComment('techlong_tenant_database', names.database)
  pg.roles.forEach(role => { role.login = true })
  const intents = new Set()
  const effects = []
  const failures = new Map()
  let fenced = true
  const read = async () => ({ ...structuredClone(state), pg: projectFailedPg(pg, database) })
  const manifest = { policy: 'retire-failed-first-open/v1', exact: { executionId, instanceId }, inventory: { ...structuredClone(state), pg: projectFailedPg(pg, database) } }
  const opts = { approved: manifest, approval, scope, read,
    async writeOnce(id, _input, effect) {
      if (intents.has(id)) throw Error('WRITE_ALREADY_ATTEMPTED_INSPECT')
      intents.add(id)
      return effect()
    },
    async ensureFence() {
      if (!fenced) throw Error('TEST_FENCE_LOST')
    },
    async request(service, operation, input) {
      effects.push({ service, operation, input })
      const stage = service === 'cloudformation' ? Object.keys(stacks).find(kind => stacks[kind].id === input.StackName) : operation
      const mode = failures.get(stage)
      if (mode === 'no-ack') throw Error('TEST_RESPONSE_LOST')
      if (service === 'cloudformation') state.stacks[stage] = mode === 'pending' ? { ...stacks[stage], state: 'pending' } : null
      if (service === 'secretsmanager') state.secretState = 'scheduled'
      if (service === 's3api') state.objects = state.objects.filter(row => row.Key !== input.Key)
      if (mode === 'after-write') throw Error('TEST_RESPONSE_LOST')
    },
    db: { async removeDatabase(target, approvedPg, check, action) {
      check(structuredClone(pg), approvedPg)
      effects.push({ service: 'postgres', operation: action, input: target })
      if (action === 'close') pg.database.open = false
      else if (action === 'drop') pg.database = null
      else pg.roles = pg.roles.filter(role => role.name !== action)
    } },
  }
  return { state, pg, effects, failures, intents, opts, clearFence() { fenced = false } }
}

test('recognizes an interrupted exact quarantine and rejects ambiguous PostgreSQL ownership', () => {
  const raw = catalog()
  const snapshot = projectFailedPg(raw, database)
  assert.equal(snapshot.database.open, false)
  const foreignOwner = structuredClone(raw)
  foreignOwner.database.ownerOid = '2000'
  assert.throws(() => projectFailedPg(foreignOwner, database), /PG_DATABASE/)
  const accessible = structuredClone(raw)
  accessible.roles[0].login = true
  assert.throws(() => projectFailedPg(accessible, database), /PG_QUARANTINE_UNCONFIRMED/)
  const overwritten = structuredClone(raw)
  overwritten.roles[0].comment = overwritten.roles[0].comment.replace(operationHash, approval)
  assert.throws(() => projectFailedPg(overwritten, database, snapshot), /PG_OWNERSHIP/)
  const replacement = structuredClone(raw)
  replacement.database.oid = '3012'
  assert.throws(() => projectFailedPg(replacement, database, snapshot), /PG_DATABASE_DRIFT/)
})

test('reconciles a lost deletion response, resumes pending stack and secret state, and never repeats writes', async () => {
  const scene = scenario()
  scene.failures.set('workload', 'pending')
  let result = await withdrawFailedFirstOpen(scene.opts)
  assert.deepEqual(result.writes, ['workload'])
  assert.deepEqual(result.pending, ['workload-stack'])
  result = await withdrawFailedFirstOpen(scene.opts)
  assert.deepEqual(result.writes, [])
  assert.equal(scene.effects.length, 1)
  scene.state.stacks.workload = null
  scene.failures.set('execution', 'after-write')
  result = await withdrawFailedFirstOpen(scene.opts)
  assert.deepEqual(result.pending, ['secret'])
  assert.equal(result.ok, false)
  assert.equal(result.hold, false)
  const secretCount = scene.effects.filter(row => row.service === 'secretsmanager').length
  assert.equal(secretCount, 1)
  assert.equal(scene.effects.find(row => row.service === 'secretsmanager').input.RecoveryWindowInDays, 7)
  assert.equal(scene.effects[1].operation, 'close')
  assert.equal(scene.effects[2].operation, 'drop')
  assert.deepEqual(scene.effects.filter(row => row.service === 's3api').map(({ input }) => input.ExpectedBucketOwner), [account, account])
  assert.equal(scene.effects.filter(row => row.input.StackName === stacks.execution.id).length, 1)
  scene.state.secretState = 'absent'
  result = await withdrawFailedFirstOpen(scene.opts)
  assert.deepEqual(result, { ok: true, status: 'FAILED_FIRST_OPEN_RESOURCES_ABSENT', writes: [],
    retained: ['platform', 'cell', 'rds-instance', 'media-bucket'] })
})

test('an unconfirmed request never replays its write slot', async () => {
  const scene = scenario()
  scene.failures.set('workload', 'no-ack')
  const failed = await withdrawFailedFirstOpen(scene.opts)
  assert.equal(failed.code, 'FAILED_FIRST_OPEN_STACK_RESULT_UNCONFIRMED')
  assert.equal(scene.effects.length, 1)
  scene.failures.clear()
  const repeated = await withdrawFailedFirstOpen(scene.opts)
  assert.equal(repeated.code, failed.code)
  assert.deepEqual(repeated.writes, [])
  assert.equal(scene.effects.length, 1)
})

test('rejects blockers, other tenant media, stack reincarnation, and a lost approval fence before deletion', async t => {
  const cases = {
    unknown: scene => scene.state.blocked.push({ resource: 'execution', code: 'OWNERSHIP_UNCONFIRMED' }),
    'foreign prefix': scene => { scene.state.objects[0].Key = 'tenants/app_' + '9'.repeat(24) + '/one' },
    'different physical stack': scene => { scene.state.stacks.workload.id = stacks.workload.id.replace(/000000000000$/, '111111111111') },
    'different Secret version': scene => { scene.state.secret = { ...secret, versionId: '2'.repeat(32) } },
    'lost fence': scene => scene.clearFence(),
  }
  for (const [name, mutate] of Object.entries(cases)) await t.test(name, async () => {
    const scene = scenario()
    mutate(scene)
    const rejected = await withdrawFailedFirstOpen(scene.opts)
    assert.equal(rejected.ok, false)
    assert.deepEqual(rejected.writes, [])
    assert.deepEqual(scene.effects, [])
  })
})
