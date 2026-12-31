import { randomBytes, randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { initResources, readControlInitTarget } from './control-init-cloud.mjs'
import { bootstrapSource, controlInitFiles } from './control-init-package.mjs'
import { describePlatformError, platformOperationLockKey, readPlatformJson, requireState, writeNew } from './permanent-cli.mjs'
import { readPermanentTarget, targetSecretPin } from './permanent-target.mjs'
import { lock, replaceJson } from './prepare-foundation.mjs'
import { attemptInit, exchanges } from './prepare-foundation-init.mjs'

const same = (a, b) => hash(a ?? null) === hash(b ?? null)
const sessionAction = 'renew-acceptance-session'
const asyncDefinition = row => row.step === 'TASK_DEFINITION' && row.code === 'CONTROL_INIT_TASK_DEFINITION_RELEASE_PENDING'
const optional = file => readPlatformJson(file).catch(error => {
  if (error.message !== 'INPUT_OR_OUTPUT_PATH_MISSING') throw error
})

async function priorFailure(directory, expected, approval, pinned) {
  const filename = new RegExp(`^${approval}-result-[a-f0-9-]{36}\\.json$`)
  for (const name of (await readdir(directory)).sort()) {
    if (!filename.test(name)) continue
    const receipt = await readPlatformJson(join(directory, name))
    const result = receipt.result
    if (receipt.operation === 'deploy' && receipt.approval === approval && same(receipt.scope, expected.scope) &&
        result?.ok === false && result.outcome === 'RESULT_UNCONFIRMED' && result.stage === 'ACCEPTANCE' &&
        result.code === 'PLATFORM_PERMANENT_CONTROL_RECORD_READBACK' && result.hold === true &&
        (!pinned || hash(receipt) === pinned)) return hash(receipt)
  }
  throw Error('WEB_ACCEPTANCE_RECOVERY_ORIGINAL_RECEIPT_REQUIRED')
}

async function recoveryLock(request, scope, config, approval, owner) {
  const { Table } = await request('dynamodb', 'describe-table', { TableName: scope.coordinationTable })
  requireState(Table?.TableArn === `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${scope.coordinationTable}` &&
    Table.TableId === config.coordinationTableId && Table.TableStatus === 'ACTIVE' &&
    same(Table.KeySchema, [{ AttributeName: 'operationKey', KeyType: 'HASH' }]), 'EXTERNAL_COORDINATION_TABLE_MISMATCH')
  const ddb = exchanges(request, scope.coordinationTable)
  const name = platformOperationLockKey(scope)
  const Key = { operationKey: { S: name } }
  const read = () => ddb.getItem(name)
  const attributes = { '#owner': 'owner', '#state': 'state' }
  const values = { ':owner': { S: owner }, ':active': { S: 'ACTIVE' }, ':approval': { S: approval } }
  const own = row => row?.state?.S === 'ACTIVE' && row.approval?.S === approval && row.owner?.S === owner
  const condition = '#owner = :owner AND #state = :active AND approval = :approval'
  const owned = { Key, ConditionExpression: condition, ExpressionAttributeNames: attributes }
  return {
    read,
    async acquire() {
      const prior = await read()
      if (own(prior)) return
      requireState(prior?.state?.S === 'PENDING' && prior.approval?.S === approval && prior.owner?.S,
        'WEB_ACCEPTANCE_RECOVERY_ORIGINAL_LOCK_REQUIRED')
      try {
        await ddb.call('put-item', {
          Item: { ...Key, owner: values[':owner'], state: values[':active'], approval: values[':approval'] },
          ConditionExpression: '#state = :pending AND approval = :approval AND #owner = :previous',
          ExpressionAttributeNames: attributes,
          ExpressionAttributeValues: { ':pending': { S: 'PENDING' }, ':approval': values[':approval'], ':previous': prior.owner },
        })
      } catch (error) { if (!own(await read())) throw error }
      requireState(own(await read()), 'WEB_ACCEPTANCE_RECOVERY_LOCK_UNCONFIRMED')
    },
    async hold() {
      await ddb.call('update-item', { ...owned, UpdateExpression: 'SET #state = :pending',
        ExpressionAttributeValues: { ...values, ':pending': { S: 'PENDING' } } })
      const row = await read()
      requireState(row?.state?.S === 'PENDING' && row.approval?.S === approval && row.owner?.S === owner,
        'WEB_ACCEPTANCE_RECOVERY_LOCK_UNCONFIRMED')
    },
    async release() {
      try { await ddb.call('delete-item', { ...owned, ExpressionAttributeValues: values }) }
      catch (error) { if (await read()) throw error }
      requireState(!await read(), 'WEB_ACCEPTANCE_RECOVERY_LOCK_RELEASE_PENDING')
    },
  }
}

function validateCapture(captured, work) {
  const sql = captured['sql-plan'], intent = captured['sql-intent'], result = captured.result
  requireState((!sql || sql.action === sessionAction && sql.acceptanceNonce === work.nonce &&
    sql.databaseOid === work.databaseOid && same(sql.record, work.record) && (!work.prior || same(sql, work.prior))) &&
    (!intent || !work.prior && sql && intent.action === sessionAction && intent.planSha256 === hash(sql)),
  'WEB_ACCEPTANCE_RECOVERY_SQL_SCOPE')
  if (result?.ok) requireState(sql && result.workspaceId === work.record.workspaceId && result.orderId === work.record.orderId &&
    Number.isFinite(Date.parse(result.expiresAt)) &&
    (result.outcome === 'CONTROL_ACCEPTANCE_SESSION_RENEWED' && result.writes === 1 && intent ||
     result.outcome === 'CONTROL_ACCEPTANCE_SESSION_ALREADY_RENEWED' && result.writes === 0 && work.prior),
  'WEB_ACCEPTANCE_RECOVERY_SQL_READBACK')
  return captured
}

export async function recoverWebAcceptance(context, { observe, verify }) {
  const { directory, evidence, approval, expected, identity, config, request, scope, transport } = context
  const target = readPermanentTarget(config.target)
  const approved = expected.details
  const receipt = config.controlReceipt
  requireState(approved.foundation?.action === 'noop' && approved.binding?.record && /^[a-f0-9]{64}$/.test(receipt?.acceptanceNonce ?? '') &&
    /^\d+$/.test(receipt.migrationBinding?.databaseOid ?? ''), 'WEB_ACCEPTANCE_RECOVERY_APPROVED_WEB_REQUIRED')
  const file = join(directory, `web-acceptance.${approval}.journal.json`)
  const proofFile = join(evidence, `${approval}-web-acceptance-recovered.json`)
  const unlock = context.directoryLocked ? null : await lock(directory)
  const now = transport?.now ?? Date.now
  const pause = transport?.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  let interrupted = false
  const interrupt = () => { interrupted = true }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    let journal = await optional(file)
    const failure = await priorFailure(evidence, expected, approval, journal?.binding?.failure)
    const binding = { approval, identity, scope, failure, configSha256: expected.configSha256 }
    if (!journal) {
      await observe(context)
      journal = { binding, id: randomBytes(12).toString('hex'), owner: randomUUID(), nonce: randomBytes(32).toString('hex'), attempts: [] }
      await writeNew(file, journal)
    }
    requireState(same(journal.binding, binding) && /^[a-f0-9]{24}$/.test(journal.id) && /^[a-f0-9-]{36}$/.test(journal.owner) &&
      /^[a-f0-9]{64}$/.test(journal.nonce) && journal.nonce !== receipt.acceptanceNonce && Array.isArray(journal.attempts) && journal.attempts.length <= 2,
    'WEB_ACCEPTANCE_RECOVERY_JOURNAL_SCOPE')
    const save = () => replaceJson(file, journal)
    const coordination = await recoveryLock(request, scope, config, approval, journal.owner)
    const taskPending = () => journal.attempts.flatMap(({ state }) => state.pending ?? [])
    const success = () => ({ ...journal.verified, pending: taskPending(), cleanupComplete: taskPending().length === 0,
      evidence: proofFile, lockReleased: true, nextStep: 'foundation:import-data' })

    // The receipt is persisted before releasing the lock, including when the
    // delete response is lost. A later run never reopens an already settled lock.
    if (journal.verified) {
      requireState(same(await readPlatformJson(proofFile), journal.verified), 'WEB_ACCEPTANCE_RECOVERY_PROOF_CHANGED')
      if (!journal.released) {
        if (await coordination.read()) { await coordination.acquire(); await coordination.release() }
        journal.released = true
        await save()
      }
      for (const [index, phase] of journal.attempts.entries()) {
        if (!phase.state.pending?.some(asyncDefinition)) continue
        const resources = initResources(request, phase.plan, index, phase.state, save, pause)
        if (!await resources.readDefinitionDeletion()) phase.state.pending = phase.state.pending.filter(row => !asyncDefinition(row))
      }
      await save()
      return success()
    }

    await coordination.acquire()
    let verified = false
    try {
      async function run(index, prior) {
        let phase = journal.attempts[index]
        if (phase?.complete) return phase.state.captured?.result
        let files, bootstrap
        if (!phase?.state.run && !phase?.state.cleanupStarted) {
          await observe(context)
          const live = await readControlInitTarget(request, config, target, approved.web.image, now, { existingImageOnly: true })
          const { handoff } = live
          const { arn, versionId, kmsKeyId } = handoff.master
          const master = targetSecretPin(scope, { arn, versionId, jsonKey: '',
            ...(kmsKeyId && kmsKeyId !== 'alias/aws/secretsmanager' && { kmsKeyArn: kmsKeyId }) })
          const plan = { approval, id: journal.id, scope, live: { ...live, pins: [master, target.rds.ca.pin, config.target.control.logins.web] } }
          if (!phase) {
            phase = { plan, state: {} }
            journal.attempts[index] = phase
            await save()
          }
          requireState(same(plan, phase.plan), 'WEB_ACCEPTANCE_RECOVERY_TARGET_CHANGED')
          ;[files, bootstrap] = await Promise.all([controlInitFiles(), bootstrapSource()])
        }
        const work = { nonce: journal.nonce, record: approved.binding.record, databaseOid: receipt.migrationBinding.databaseOid, prior }
        const result = await attemptInit({ request, plan: phase.plan, state: phase.state, save, files, bootstrap, now, pause,
          interrupted: () => interrupted, permitted: Boolean(files), attempt: index,
          job: { work: { config, handoff: phase.plan.live.handoff, webAcceptance: work },
            validate: captured => validateCapture(captured, work) } })
        phase.complete = result.pending.every(asyncDefinition)
        await save()
        return result.result
      }
      let session = await run(0)
      const primary = journal.attempts[0]
      if (primary.complete && !session?.ok && primary.state.captured?.['sql-intent']) {
        session = await run(1, primary.state.captured['sql-plan'])
      }
      const pending = taskPending()
      const status = { approval, stage: 'ACCEPTANCE', webWrites: 0, pending, lockReleased: false }
      if (!session?.ok || !pending.every(asyncDefinition)) return { ok: false,
        outcome: 'WEB_ACCEPTANCE_RECOVERY_INCOMPLETE', ...status,
        code: session?.code ?? journal.attempts.at(-1)?.state.failure?.code ?? 'WEB_ACCEPTANCE_RECOVERY_SQL_UNCONFIRMED' }
      requireState(Date.parse(session.expiresAt) > now() && !interrupted, 'WEB_ACCEPTANCE_RECOVERY_SESSION_UNAVAILABLE')
      const proof = await verify(await observe(context), journal.nonce)
      const result = { ok: true, outcome: 'WEB_ACCEPTANCE_RECOVERED', approval, stage: 'ACCEPTANCE', webWrites: 0,
        session: { workspaceId: session.workspaceId, orderId: session.orderId, expiresAt: session.expiresAt }, ...proof }
      await writeNew(proofFile, result).catch(async error => {
        if (error.code !== 'EEXIST' || !same(await readPlatformJson(proofFile), result)) throw error
      })
      journal.verified = result
      await save()
      verified = true
      await coordination.release()
      journal.released = true
      await save()
      return success()
    } catch (error) {
      return { ok: false, outcome: 'WEB_ACCEPTANCE_RECOVERY_INCOMPLETE', stage: 'ACCEPTANCE', webWrites: 0,
        approval, ...describePlatformError(error), pending: taskPending(), lockReleased: verified ? null : false }
    } finally {
      if (!verified) await coordination.hold()
    }
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', interrupt)
    await unlock?.()
  }
}
