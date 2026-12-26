import { hash } from '../temporary-idle/environment-cfn.mjs'
import { readPermanentTarget } from './permanent-target.mjs'
import { createControlAdapter } from './prepare-platform-control.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'

// The database adapter can use only the versions in the verified handoff.
export async function runControlInitWorker({ config, handoff, ledger, pins, recovery, deadline, webAcceptance }, { request, emit, transport, now = Date.now }) {
  const target = readPermanentTarget(config.target)
  const alive = () => requireState(now() < deadline, 'CONTROL_INIT_DEADLINE')
  const secret = (service, action, input) => {
    alive()
    requireState(service === 'secretsmanager' && action === 'get-secret-value' &&
      pins.some(pin => pin.arn === input.SecretId && pin.versionId === input.VersionId), 'CONTROL_INIT_SECRET_OUT_OF_SCOPE')
    return request(service, action, input)
  }
  let writeIntent = false
  try {
    alive()
    const adapter = await createControlAdapter({ config, scope: target.scope, request: secret, transport, privateHandoff: handoff })
    if (webAcceptance) {
      const { nonce, record, databaseOid, prior } = webAcceptance
      const approved = prior ?? await adapter.planRenewal(nonce)
      requireState(approved.action === 'renew-acceptance-session' && approved.acceptanceNonce === nonce &&
        hash(approved.record) === hash(record) && approved.databaseOid === databaseOid, 'WEB_ACCEPTANCE_RECOVERY_SQL_SCOPE')
      await emit('sql-plan', approved)
      const result = await adapter.renew(approved, async (action, details, effect) => {
        alive()
        requireState(!prior && !writeIntent && action === 'renew-acceptance-session' && hash(details) === hash(approved),
          'WEB_ACCEPTANCE_RECOVERY_READ_ONLY')
        await emit('sql-intent', { action, planSha256: hash(details) })
        writeIntent = true
        alive()
        return effect()
      })
      const { acceptanceNonce: _nonce, ...receipt } = result
      return receipt
    }
    const observed = await adapter.inspect()
    requireState(hash(observed.ledger) === hash(ledger) && ['initialize', 'verify'].includes(observed.catalog.mode), 'CONTROL_INIT_CATALOG_OUT_OF_SCOPE')
    const approved = recovery?.plan ?? observed
    if (recovery) requireState(observed.catalog.mode === 'verify' && (!recovery.plan || hash(observed.environment) === hash(recovery.plan.environment)),
      'CONTROL_INIT_RECOVERY_STATE_UNCONFIRMED')
    await emit('sql-plan', approved)
    const result = await adapter.finish(approved, async (action, details, effect) => {
      alive()
      requireState(!recovery && !writeIntent && ['initialize-control', 'install-control-opening'].includes(action) &&
        hash(details) === hash(approved), 'CONTROL_INIT_RECOVERY_READ_ONLY')
      await emit('sql-intent', { action, planSha256: hash(details) })
      writeIntent = true
      alive()
      return effect()
    })
    return { ok: result.ok, outcome: result.outcome, writes: result.writes, hold: result.hold,
      ...(result.ok ? { controlReceipt: result.controlReceipt } : { code: result.code }) }
  } catch (error) {
    return { ok: false, outcome: 'CONTROL_SETUP_INCOMPLETE', writes: 0, hold: writeIntent || Boolean(recovery), code: errorCode(error) }
  }
}
