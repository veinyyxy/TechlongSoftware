import { hash } from '../temporary-idle/environment-cfn.mjs'
import { readRdsControlDatabaseTarget } from '../../db/postgres-rds.ts'
import { checkManagedControlPreparation, managedAdminUrl, readControlCa, readPinnedControlSecret } from './control-preparation-runtime.mjs'
import { readPermanentTarget } from './permanent-target.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'
import { runControlTestDataImport, sourceConnection } from './import-control-test-data.mjs'
import { annotateDatabaseError, databaseFailure, openImportPgClient } from './control-import-connection.mjs'

const location = ({ host, port, database, user }) => ({ host, port, database, user })
export async function runControlInitWorker(work, { request, emit, transport, now = Date.now }) {
  const { config, readiness, environment, master, sourcePin, sourceBinding, addresses, approved, mode, pins, deadline } = work
  const reviewed = readPermanentTarget(config.target)
  const alive = () => requireState(now() < deadline, 'CONTROL_IMPORT_DEADLINE')
  const secret = (service, action, input) => {
    alive()
    requireState(service === 'secretsmanager' && action === 'get-secret-value' &&
      pins.some(pin => pin.arn === input.SecretId && pin.versionId === input.VersionId), 'CONTROL_IMPORT_SECRET_OUT_OF_SCOPE')
    return request(service, action, input)
  }
  const bindingStep = async (side, phase, read) => {
    try { return await read() } catch (error) { throw annotateDatabaseError(error, { side, phase }) }
  }
  let intent = false
  try {
    requireState(['scan','apply','verify'].includes(mode) && (mode === 'scan') === !approved, 'CONTROL_IMPORT_WORK_MODE')
    const source = await bindingStep('Neon','SOURCE_BINDING', async () => sourceConnection(await readPinnedControlSecret(secret, sourcePin)))
    if (hash(location(source)) !== hash(sourceBinding)) throw databaseFailure('CONTROL_IMPORT_SOURCE_CHANGED', { side:'Neon', phase:'SOURCE_BINDING', bindingMatches:false })
    const target = await bindingStep('RDS','TARGET_BINDING', async () => {
      const adminUrl = await managedAdminUrl(secret, reviewed, checkManagedControlPreparation(config, reviewed), environment, master)
      return readRdsControlDatabaseTarget({ AWS_REGION: reviewed.scope.region, TECHLONG_SAAS_CONTROL_RDS_HOST: environment.rds.host,
        TECHLONG_SAAS_CONTROL_RDS_DATABASE: readiness.database, TECHLONG_SAAS_CONTROL_RDS_URL: adminUrl })
    })
    const ca = await bindingStep('RDS','TARGET_CA', () => readControlCa(secret, reviewed, true))
    const connect = async binding => {
      alive()
      if (transport?.connectImport) return transport.connectImport(binding)
      let last
      for (const address of binding === target ? [target.host] : addresses) {
        alive()
        try { return await openImportPgClient(binding, { side:binding === target ? 'RDS' : 'Neon', address, ca }) }
        catch (error) {
          last = error
          if (!['ETIMEDOUT','ECONNREFUSED','ECONNRESET','EHOSTUNREACH','ENETUNREACH'].includes(error.code) &&
              error.message !== 'timeout expired') throw error
        }
      }
      throw last ?? Error('CONTROL_IMPORT_CONNECTION_FAILED')
    }
    if (approved) await emit('sql-plan', approved)
    const result = await runControlTestDataImport({ source, target, readiness, approved, approval: approved && hash(approved), connect,
      inventory: true, verifyOnly: mode === 'verify', beforeWrite: async () => {
        alive()
        requireState(mode === 'apply' && !intent, 'CONTROL_IMPORT_READ_ONLY_TASK')
        await emit('sql-intent', { action: 'import-control-data', planSha256: hash(approved) })
        intent = true
        alive()
      } })
    if (mode === 'scan') await emit('sql-plan', result.plan)
    const { plan: _plan, ...summary } = result
    return { ok: true, ...summary }
  } catch (error) {
    const rollbackConfirmed = error.rollbackConfirmed === true
    return { ok:false, outcome:'CONTROL_IMPORT_WORK_FAILED', code:error.databaseCode ?? (/^[A-Z0-9]{5}$/.test(error.code ?? '') ? error.code : errorCode(error)),
      ...(error.databaseDiagnostic && { database:error.databaseDiagnostic }),
      hold:intent && !rollbackConfirmed, ...(rollbackConfirmed && { rollbackConfirmed }) }
  }
}
