import { hash } from '../temporary-idle/environment-cfn.mjs'
import { initAttemptNames } from './control-init-cloud.mjs'
import { importAwsReasons } from './control-import-aws.mjs'
import { requireState } from './permanent-cli.mjs'

const digest = /^[a-f0-9]{64}$/
const outputs = ['sql-plan','sql-intent','result']
const same = (a,b) => hash(a ?? null) === hash(b ?? null)
const location = ({ host, port, database, user }) => ({ host, port, database, user })
export const invalidScanResult = new Set(['CONTROL_IMPORT_RESULT_MISSING','CONTROL_IMPORT_RESULT_TOO_LARGE',
  'CONTROL_IMPORT_RESULT_JSON_INVALID','CONTROL_IMPORT_RESULT_BINDING'])

function readbackError(code, phase, item) {
  return Object.assign(Error(code), { awsDiagnostic: { operation:'dynamodb:get-item', target:{ TableName:phase.scope.coordinationTable,
    batch:phase.id, ...(item && { item }) }, reason:importAwsReasons[code] } })
}

export async function confirmStoppedImportScan(request, phase, journal) {
  const { scope, state } = phase
  const names = initAttemptNames(phase,phase.attempt)
  const prefix = `arn:aws:ecs:${scope.region}:${scope.account}:`
  const cluster = phase.live.cluster.split('/').at(-1)
  const run = state.run
  const pkg = state.package
  requireState(state.cleanupStarted && state.exitCode === 0 && run?.attempted === true && typeof run.id === 'string' &&
    typeof run.definition === 'string' && state.taskStopped === run.id &&
    run.id.startsWith(`${prefix}task/${cluster}/`) && /^[a-f0-9]{32}$/.test(run.id.split('/').at(-1)) &&
    run.definition === state.definition?.id && run.definition.startsWith(`${prefix}task-definition/${names.family}:`) &&
    /^[1-9]\d*$/.test(run.definition.split(':').at(-1)) && digest.test(journal.programSha256) && digest.test(pkg?.sha256 ?? '') &&
    Array.isArray(pkg.parts) && pkg.parts.length > 0 && pkg.parts.length <= 12 &&
    Array.isArray(pkg.digests) && pkg.digests.length === pkg.parts.length &&
    pkg.parts.every((key, i) => key === `${names.prefix}package-${i}` && digest.test(pkg.digests[i])) &&
    same(pkg.out, Object.fromEntries(outputs.map(name => [name, names.prefix+name]))), 'CONTROL_IMPORT_SCAN_TASK_BINDING')
  const { tasks, failures } = await request('ecs','describe-tasks',{ cluster:phase.live.cluster, tasks:[run.id], include:['TAGS'] })
  // ECS eventually drops stopped tasks. The prior runner persisted this positive
  // terminal observation only after checking the same ARN, definition and tags.
  if (tasks?.length === 0 && failures?.length === 1 && failures[0].arn === run.id && failures[0].reason === 'MISSING')
    return 'RECORDED_STOPPED'
  const task = tasks?.[0]
  requireState(tasks?.length === 1 && !failures?.length && task.taskArn === run.id && task.clusterArn === phase.live.cluster &&
    task.taskDefinitionArn === run.definition && task.startedBy === names.family && task.launchType === 'FARGATE' &&
    task.lastStatus === 'STOPPED' && task.containers?.some(row => row.name === 'control-init' && row.exitCode === 0) &&
    task.tags?.some(row => row.key === 'techlong:control-init' && row.value === names.owner) &&
    task.tags.some(row => row.key === 'techlong:control-init-approval' && row.value === phase.approval), 'CONTROL_IMPORT_SCAN_TASK_BINDING')
  return 'ECS_STOPPED'
}

export function validateSuccessfulImportScan(captured, phase, journal, readiness) {
  const plan = captured['sql-plan'], result = captured.result
  if (!plan || !result) throw readbackError('CONTROL_IMPORT_RESULT_MISSING',phase,!plan?'sql-plan':'result')
  const version = readiness.instance.engineVersion.split('.').map(Number)
  const target = { host:journal.live.rds.host, port:journal.live.rds.port, database:readiness.database, user:journal.live.master.role }
  if (captured['sql-intent'] || result.ok !== true || result.outcome !== 'CONTROL_IMPORT_PLAN' || result.hold === true ||
    result.approval !== hash(plan) || plan.schema !== 'techlong/control-test-data-import/v1' ||
    plan.readinessSha256 !== journal.readinessSha256 || !plan.source || !plan.target ||
    !same(location(plan.source),journal.source) || !same(location(plan.target),target) ||
    !/^[1-9]\d*$/.test(plan.source.oid) || !Number.isSafeInteger(plan.source.version) ||
    plan.target.oid !== readiness.migrationBinding.databaseOid || plan.target.version !== version[0]*10000+version[1] ||
    ![plan.sourceSha256,plan.target.ledgerSha256,plan.existingSha256,plan.targetCatalogSha256].every(value=>digest.test(value ?? '')) ||
    !plan.inventory?.tables || !Array.isArray(plan.inventory.blockers) || !Array.isArray(plan.inventory.dependencies) ||
    !plan.tableSha256 || !plan.tables || !same(Object.keys(plan.tableSha256).sort(),Object.keys(plan.tables).sort()) ||
    !Object.values(plan.tableSha256).every(value=>digest.test(value ?? '')))
    throw readbackError('CONTROL_IMPORT_RESULT_BINDING',phase)
  return captured
}

export function importResultRequests(request, phase, isPersisted) {
  return async (service, action, input, region) => {
    const key = input.Key?.operationKey?.S
    const pack = phase.state.package
    const item = Object.entries(pack?.out ?? {}).find(([, value]) => value === key)?.[0]
    const table = service === 'dynamodb' && input.TableName === phase.scope.coordinationTable
    if (table && action === 'delete-item' && key && (item || pack?.parts.includes(key))) {
      requireState(isPersisted(), 'CONTROL_IMPORT_RESULT_NOT_PERSISTED')
    }
    if (!table || action !== 'get-item' || !item) return request(service, action, input, region)
    const response = await request(service,action,{ ...input, ConsistentRead:true },region)
    if (!response.Item) return response
    const payload = response.Item.payload?.S
    if (response.Item.operationKey?.S !== key || typeof payload !== 'string') throw readbackError('CONTROL_IMPORT_RESULT_BINDING',phase,item)
    if (Buffer.byteLength(payload) > 360000) throw readbackError('CONTROL_IMPORT_RESULT_TOO_LARGE',phase,item)
    let envelope
    try { envelope = JSON.parse(payload) } catch { throw readbackError('CONTROL_IMPORT_RESULT_JSON_INVALID',phase,item) }
    if (envelope?.approval !== phase.approval || envelope.attempt !== phase.attempt || !envelope.value || typeof envelope.value !== 'object')
      throw readbackError('CONTROL_IMPORT_RESULT_BINDING',phase,item)
    return response
  }
}
