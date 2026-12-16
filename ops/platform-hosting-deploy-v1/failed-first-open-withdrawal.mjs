import { hash } from '../temporary-idle/environment-cfn.mjs'
import { sharedRdsTenantNames } from '../../lib/deployments/execution/first-open-shared-rds.mjs'
import { sharedTenantObjectPrefix } from '../../lib/deployments/execution/first-open-shared-media.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'
import { targetStackId } from './permanent-target.mjs'

const digest = /^[a-f0-9]{64}$/
const oid = /^[1-9][0-9]{0,9}$/
const count = n => Number.isSafeInteger(n) && n >= 0
const physicalOid = value => typeof value === 'string' && oid.test(value) && Number(value) < 2 ** 32
const stackKinds = ['workload', 'execution', 'media']
const secretStates = new Set(['present', 'scheduled', 'absent'])
const retained = ['platform', 'cell', 'rds-instance', 'media-bucket']
const same = (left, right) => hash(left) === hash(right)
const need = (value, code) => requireState(value, 'FAILED_FIRST_OPEN_' + code)

function verifyPgMarker(comment, target, name, kind) {
  let actual
  try {
    actual = JSON.parse(comment)
  } catch {
    throw new Error('FAILED_FIRST_OPEN_PG_OWNERSHIP')
  }
  const expected = {
    ownershipMarker: target.ownershipMarker, stableIdentityHash: target.stableIdentityHash, resourceGeneration: 1,
    ownerDeploymentId: target.deploymentId, externalOperationHash: target.operationHash, externalOperationMarker: target.marker,
    name, lifecycleState: 'reserved',
  }
  if (kind === 'techlong_tenant_database' && actual?.marker?.lifecycleState === 'verified') {
    const { baselineDigest, migrationContract } = actual.marker
    need(digest.test(baselineDigest) && migrationContract === 'speedfeast-saas-control-v1', 'PG_OWNERSHIP')
    Object.assign(expected, { baselineDigest, migrationContract, lifecycleState: 'verified' })
  }
  need(same(actual, { schemaVersion: 1, kind, ownershipMarker: target.ownershipMarker, marker: expected }), 'PG_OWNERSHIP')
}

function verifyPgTarget(target) {
  need(target && digest.test(target.stableIdentityHash), 'PG_TARGET')
  const names = sharedRdsTenantNames(target.stableIdentityHash)
  const namedRoles = [names.managementRole, names.applicationRole, names.inspectorRole].sort()
  need(target.name === names.database && target.owner === names.managementRole && Array.isArray(target.roles) &&
    same([...target.roles].sort(), namedRoles) && target.ownershipMarker === names.ownershipMarker &&
    target.marker === `tl_epoch_${target.stableIdentityHash.slice(0, 24)}_g1_e1` &&
    /^dep_[a-f0-9]{24}$/.test(target.deploymentId) && digest.test(target.operationHash) &&
    (target.oid === undefined || physicalOid(target.oid)), 'PG_TARGET')
}

export function projectFailedPg({ database, roles }, target, approved) {
  verifyPgTarget(target)
  need(Array.isArray(roles) && new Set(roles.map(role => role.name)).size === roles.length, 'PG_SCOPE')
  const projected = roles.map(row => {
    const { name, oid: id, comment, clients, manageable, restricted } = row
    need(target.roles.includes(name) && manageable === true && restricted === true && physicalOid(id) && count(clients), 'PG_ROLE')
    verifyPgMarker(comment, target, name, 'techlong_tenant_role')
    if (approved) need(approved.roles.some(role => role.name === name && role.oid === id), 'PG_ROLE_DRIFT')
    return { name, oid: id, clients }
  }).sort((a, b) => a.name.localeCompare(b.name))
  if (!database) return { database: null, roles: projected }

  const { name, oid: id, ownerOid, open, clients, canSetOwner, comment } = database
  need(name === target.name && physicalOid(id) && (!target.oid || id === target.oid) &&
    projected.some(role => role.name === target.owner && role.oid === ownerOid) &&
    typeof open === 'boolean' && count(clients) && canSetOwner === true, 'PG_DATABASE')
  if (approved) need(approved.database?.oid === id && (approved.database.open || !open), 'PG_DATABASE_DRIFT')
  // CREATE DATABASE is outside the role transaction. A lost response can leave
  // only the closed quarantine database, with its exact reserved owner role.
  if (comment === null) {
    need(!target.oid && !open && clients === 0 && roles.length === target.roles.length &&
      roles.every(role => role.login === false && role.clients === 0), 'PG_QUARANTINE_UNCONFIRMED')
  } else {
    verifyPgMarker(comment, target, name, 'techlong_tenant_database')
  }
  return { database: { oid: id, open, clients }, roles: projected }
}

function idShape(stack) {
  const identity = { ...stack }
  delete identity.state
  return identity
}

function validateInventory(inventory, exact, scope) {
  need(inventory && Array.isArray(inventory.blocked) && inventory.blocked.length === 0, 'INVENTORY_UNRESOLVED')
  const { stacks, media, objects, secret, secretState, database, pg } = inventory
  need(stacks && stackKinds.every(kind => {
    const stack = stacks[kind]
    if (stack === null) return true
    return stack && [undefined, 'present', 'pending'].includes(stack.state) &&
      /^[A-Za-z][A-Za-z0-9-]{1,127}$/.test(stack.name) && targetStackId(scope, stack.name, stack.id) && stack.id !== scope.platformStackId &&
      stack.id !== scope.cellStackId
  }) && new Set(Object.values(stacks).filter(Boolean).map(stack => stack.id)).size === Object.values(stacks).filter(Boolean).length,
  'STACK_SCOPE')
  const prefix = sharedTenantObjectPrefix(exact.instanceId)
  need(media?.prefix === prefix && /^(?=.{3,63}$)[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(media.bucket) &&
    Array.isArray(objects) && new Set(objects.map(hash)).size === objects.length && objects.every(item =>
      typeof item.Key === 'string' && item.Key.startsWith(prefix) && Buffer.byteLength(item.Key) <= 1024 &&
      (typeof item.UploadId === 'string' && item.UploadId.length > 0 && !item.VersionId && !item.IfMatch ||
        !item.UploadId && (typeof item.VersionId === 'string' && item.VersionId && item.VersionId !== 'null' ||
          /^"[^"\r\n]{1,128}"$/.test(item.IfMatch ?? '')))), 'S3_SCOPE')
  verifyPgTarget(database)
  need(pg && Array.isArray(pg.roles) && pg.roles.every(row => database.roles.includes(row.name) && physicalOid(row.oid) &&
    count(row.clients)) && new Set(pg.roles.map(row => row.name)).size === pg.roles.length &&
    (pg.database === null || (pg.database && physicalOid(pg.database.oid) && typeof pg.database.open === 'boolean' && count(pg.database.clients))), 'PG_SCOPE')
  const arn = `arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:`
  const runtimeSecretName = `techlong/${scope.environment}/tenant/${exact.instanceId.replace('_', '')}_${database.stableIdentityHash.slice(0, 10)}/runtime/g1`
  need(secretStates.has(secretState) && (secretState === 'absent' ||
    (secret?.name === runtimeSecretName &&
      secret.arn?.startsWith(arn + runtimeSecretName + '-') && /^[A-Za-z0-9]{6}$/.test(secret.arn.slice((arn + runtimeSecretName + '-').length)) &&
      /^[A-Za-z0-9-]{32,64}$/.test(secret.versionId))), 'SECRET_SCOPE')
}

function assertWithinApproval(current, original, exact, scope) {
  validateInventory(current, exact, scope)
  need(same(current.database, original.database) && same(current.media, original.media), 'APPROVAL_RESOURCE_DRIFT')
  for (const kind of stackKinds) {
    const before = original.stacks[kind]
    const latest = current.stacks[kind]
    if (latest) need(before && same(idShape(latest), idShape(before)), 'STACK_DRIFT')
  }
  if (current.secretState !== 'absent') need(original.secretState !== 'absent' && same(original.secret, current.secret) &&
    (original.secretState !== 'scheduled' || current.secretState === 'scheduled'), 'SECRET_DRIFT')
  if (current.pg.database) need(original.pg.database?.oid === current.pg.database.oid &&
    (original.pg.database.open || !current.pg.database.open), 'PG_DATABASE_DRIFT')
  need(current.pg.roles.every(role => original.pg.roles.some(item => item.name === role.name && item.oid === role.oid)), 'PG_ROLE_DRIFT')
  const authorized = new Set(original.objects.map(hash))
  need(current.objects.every(item => authorized.has(hash(item))), 'S3_NEW_WRITE')
}

/** Consume only the fenced manifest scope. Each attempted write gets an independent readback. */
export async function withdrawFailedFirstOpen({ approved, approval, scope, read, request, db, writeOnce, ensureFence }) {
  const { inventory: original, exact } = structuredClone(approved)
  const writes = []
  let phase = 'PRECHECK'
  const report = (code, pending) => ({
    ok: false, status: 'INCOMPLETE', phase, code: code.startsWith('FAILED_FIRST_OPEN_') ? code : 'FAILED_FIRST_OPEN_' + code,
    writes, retained, ...(pending && { pending }),
  })
  async function current() {
    const observed = await read(approved)
    assertWithinApproval(observed, original, exact, scope)
    return observed
  }

  async function attempt(id, input, validate, effect, confirm, unconfirmed) {
    let submitted = false
    try {
      await writeOnce(`failed-first-open/${exact.executionId}/${id}`, input, async () => {
        if (!validate(await current())) return
        await ensureFence()
        submitted = true
        writes.push(id)
        return effect()
      })
    } catch (error) {
      // The provider may have accepted a request before its response was lost.
      if (!submitted && errorCode(error) !== 'WRITE_ALREADY_ATTEMPTED_INSPECT') throw error
    }
    const observed = await current()
    need(confirm(observed), unconfirmed)
    return observed
  }

  async function removeStack(kind) {
    phase = kind.toUpperCase() + '_STACK'
    const observed = (await current()).stacks[kind]
    if (!observed) return null
    if (observed.state === 'pending') return `${kind}-stack`
    const input = { StackName: observed.id, ClientRequestToken: `failed-first-open-${approval.slice(0, 40)}-${kind}` }
    const result = await attempt(kind, input, row => {
      const stack = row.stacks[kind]
      return Boolean(stack && stack.state !== 'pending')
    }, () => request('cloudformation', 'delete-stack', input), row => !row.stacks[kind] || row.stacks[kind].state === 'pending',
    'STACK_RESULT_UNCONFIRMED')
    return result.stacks[kind] ? `${kind}-stack` : null
  }

  async function removePg(action, validate, confirm) {
    return attempt(`pg-${action}`, { database: original.database, action }, row => validate(row.pg), () =>
      db.removeDatabase(original.database, original.pg, (catalog, snapshot) => {
        need(validate(projectFailedPg(catalog, original.database, snapshot)), 'PG_RESOURCE_CHANGED')
      }, action), row => confirm(row.pg), 'PG_RESULT_UNCONFIRMED')
  }

  try {
    need(digest.test(approval) && /^exec_[a-f0-9]{32}$/.test(exact?.executionId) &&
      /^app_[a-f0-9]{24}$/.test(exact?.instanceId) && /^\d{12}$/.test(scope?.account) &&
      typeof ensureFence === 'function', 'APPROVAL_SCOPE')
    validateInventory(original, exact, scope)
    await current()

    const workload = await removeStack('workload')
    if (workload) return report('STACK_DELETE_PENDING', [workload])

    phase = 'LOGICAL_DATABASE'
    const idle = pg => (pg.database?.clients ?? 0) === 0 && pg.roles.every(role => role.clients === 0)
    let pg = (await current()).pg
    need(idle(pg), 'PG_IN_USE')
    if (pg.database?.open) {
      await removePg('close', state => {
        need(idle(state), 'PG_IN_USE')
        return state.database?.open === true
      }, state => !state.database?.open)
    }
    pg = (await current()).pg
    if (pg.database) {
      await removePg('drop', state => {
        need(idle(state) && !state.database?.open, 'PG_IN_USE')
        return Boolean(state.database)
      }, state => !state.database)
    }
    for (const { name } of (await current()).pg.roles) {
      await removePg(name, state => {
        need(idle(state) && !state.database, 'PG_IN_USE')
        return state.roles.some(row => row.name === name)
      }, state => !state.roles.some(row => row.name === name))
    }

    phase = 'SECRET_RECOVERY_WINDOW'
    if ((await current()).secretState === 'present') {
      const input = { SecretId: original.secret.arn, RecoveryWindowInDays: 7 }
      await attempt('secret', input, row => row.secretState === 'present',
        () => request('secretsmanager', 'delete-secret', input), row => row.secretState !== 'present', 'SECRET_RESULT_UNCONFIRMED')
    }

    phase = 'S3_PREFIX'
    for (const item of (await current()).objects) {
      const input = {
        Bucket: original.media.bucket, Key: item.Key, ExpectedBucketOwner: scope.account,
        ...(item.VersionId && { VersionId: item.VersionId }), ...(item.UploadId && { UploadId: item.UploadId }),
        ...(item.IfMatch && { IfMatch: item.IfMatch }),
      }
      const present = row => row.objects.some(object => same(item, object))
      await attempt(`s3-${hash(item)}`, input, present, () =>
        request('s3api', item.UploadId ? 'abort-multipart-upload' : 'delete-object', input),
      row => !present(row), 'S3_RESULT_UNCONFIRMED')
    }

    for (const kind of ['execution', 'media']) {
      const pending = await removeStack(kind)
      if (pending) return report('STACK_DELETE_PENDING', [pending])
    }

    phase = 'INDEPENDENT_RECONCILIATION'
    const final = await current()
    need(stackKinds.every(kind => final.stacks[kind] === null) && final.pg.database === null && final.pg.roles.length === 0 &&
      final.objects.length === 0, 'RESOURCES_REMAIN')
    if (final.secretState !== 'absent') return { ...report('SECRET_RECOVERY_PENDING', ['secret']), hold: false }
    return { ok: true, status: 'FAILED_FIRST_OPEN_RESOURCES_ABSENT', writes, retained }
  } catch (error) {
    return report(errorCode(error))
  }
}
