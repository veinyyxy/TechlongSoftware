import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { bindControlReceipt } from './permanent-acceptance.mjs'
import { readMasterBinding } from './control-preparation-runtime.mjs'
import { readPermanentTarget, targetImage, targetReleaseInputs } from './permanent-target.mjs'
import { checkTargetPrerequisites } from './permanent-target-cloud.mjs'
import { boundIdentity, createAwsRequest, describePlatformError, errorCode, guardedAwsRequest, isEntryPoint, platformOperationLockKey,
  readAwsIdentity, readPlatformJson, requireState, writeNew } from './permanent-cli.mjs'
import { lock, replaceJson } from './prepare-foundation.mjs'
import { archiveDeploymentMaterial, assertIncrementalTarget, preserveDeployment } from './deployment-history.mjs'
import { readPlatformStripeRelease, readRunningStripe, requireStripeTransition } from './platform-stripe-preparation.mjs'
import { bootstrapSource, controlInitFiles, digestBytes, packControlInit } from './control-init-package.mjs'
import { initAttemptNames, initPolicies, initResources, readControlInitTarget } from './control-init-cloud.mjs'
import { checkFoundationInitPlan as checkPlan, checkWebReleaseReceipt, initializationReadback, initPlanSchema,
  readPlatformWebRelease, webReleaseFile, webReleaseReceipt } from './platform-web-release.mjs'

const planFile = 'foundation-init.plan.json'
const sqlPlanSchema = 'techlong/platform-control-init-sql-plan/v1'
const deletionPending = 'CONTROL_INIT_TASK_DEFINITION_RELEASE_PENDING'
const timeout = 600000
const validFor = 4 * 60 * 60_000
const same = (a, b) => hash(a ?? null) === hash(b ?? null)
const orchestrationSha = async () => hash(await Promise.all(['prepare-foundation-init.mjs', 'control-init-cloud.mjs', 'control-init-package.mjs', 'platform-web-release.mjs'].map(async name =>
  digestBytes(await readFile(new URL('./' + name, import.meta.url))))))
const key = name => ({ operationKey: { S: name } })
const optional = async file => {
  try { return await readPlatformJson(file) } catch (e) { if (e.message !== 'INPUT_OR_OUTPUT_PATH_MISSING') throw e }
}
function argumentsFor(args) {
  const { values, positionals, tokens } = parseArgs({ args, tokens: true, allowPositionals: true,
    options: { profile: { type: 'string' }, apply: { type: 'boolean' }, approve: { type: 'string' }, image: { type: 'string' },
      'offline-adapter': { type: 'string' } } })
  requireState(positionals.length === 1 && tokens.filter(t => t.kind === 'option').length === Object.keys(values).length &&
    Boolean(values.profile) !== Boolean(values['offline-adapter']) && (!values.approve || values.apply && /^[a-f0-9]{64}$/.test(values.approve)) &&
    !(values.apply && values.image), 'CONTROL_INIT_ARGUMENTS')
  return { directory: resolve(positionals[0]), profile: values.profile, apply: values.apply, approve: values.approve,
    image: values.image, offline: values['offline-adapter'] }
}
export const controlTaskCost = region => ({ currency: 'USD', requestedCpu: 0.25, memoryGiB: 0.5, taskMaxMinutes: 10,
  examples: region === 'ca-central-1' ? { successTwoMinutes: 0.00062, failureOneMinute: 0.00031, timeoutTenMinutes: 0.0031,
    twoTenMinuteTasks: 0.0062 } : { taskHoursAtDeadline: 1 / 6 },
  assumptions: 'Fargate Linux/x86 与任务公网 IPv4 的示例费用。DynamoDB、Secret/KMS、镜像传输及服务延迟按实际用量另计。未设账单硬上限。',
  addedFixedMonthlyAfterCleanup: 0 })

function transportRows(plan, attempt, partCount) {
  const { prefix } = initAttemptNames(plan, attempt)
  return { parts: Array.from({ length: partCount }, (_, i) => prefix + 'package-' + i),
    out: Object.fromEntries(['sql-plan', 'sql-intent', 'result'].map(n => [n, prefix + n])) }
}

async function readResultRows(ddb, plan, attempt, out, validate) {
  const captured = {}
  for (const [name, id] of Object.entries(out)) {
    const row = await ddb.get(id)
    if (!row) continue
    const envelope = JSON.parse(row)
    requireState(envelope.approval === plan.approval && envelope.attempt === attempt && envelope.value && typeof envelope.value === 'object',
      'CONTROL_INIT_RESULT_BINDING')
    captured[name] = envelope.value
  }
  return validate(captured, attempt)
}

function validateCaptured(captured, attempt) {
  if (captured['sql-intent']) requireState(captured['sql-plan'] && captured['sql-intent'].planSha256 === hash(captured['sql-plan']) &&
    ['initialize-control', 'install-control-opening'].includes(captured['sql-intent'].action), 'CONTROL_INIT_SQL_INTENT_BINDING')
  if (captured.result) {
    const result = captured.result
    requireState(typeof result.ok === 'boolean' && [0,1].includes(result.writes) &&
      (!result.ok || result.outcome === 'CONTROL_READY_INDEPENDENTLY_VERIFIED' && captured['sql-plan'] && result.controlReceipt) &&
      (!result.writes || captured['sql-intent']), 'CONTROL_INIT_RESULT_BINDING')
    if (attempt === 1) requireState(result.writes === 0 && !captured['sql-intent'], 'CONTROL_INIT_RECOVERY_READ_ONLY')
  }
  return captured
}

async function verifiedReceipt(captured, attempt, plan, config) {
  validateCaptured(captured, attempt)
  const { foundation } = plan.live.handoff
  const sql = captured['sql-plan'], result = captured.result
  const environment = foundation.environment
  requireState(result?.ok && !result.hold && same(sql.ledger, plan.live.ledger) &&
    sql.environment?.stackId === environment.stackId && sql.environment?.cellStackId === environment.cellStackId &&
    same(sql.environment?.rds, environment.rds) &&
    result.controlReceipt.migrationBinding?.databaseOid === sql.catalog?.databaseOid, 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
  requireState(await bindControlReceipt({ receipt: result.controlReceipt, scope: plan.scope, target: readPermanentTarget(config.target),
    environment, control: config.target.control, requireAdminReadiness: plan.live.ledger.at(-1)?.filename.startsWith('0031_') }), 'CONTROL_INIT_READINESS_RECEIPT')
  return result.controlReceipt
}

export function exchanges(request, table) {
  const call = (action, params) => request('dynamodb', action, { TableName: table, ...params })
  const getItem = async name => (await call('get-item', { Key: key(name), ConsistentRead: true })).Item
  const get = async name => {
    const row = await getItem(name)
    requireState(!row || row.operationKey?.S === name && typeof row.payload?.S === 'string', 'CONTROL_INIT_EXCHANGE_BINDING')
    return row?.payload?.S
  }
  return { call, get, getItem, async stage(name, payload) {
    const old = await get(name)
    if (old === undefined) {
      try { await call('put-item', { Item: { ...key(name), payload: { S: payload } }, ConditionExpression: 'attribute_not_exists(operationKey)' }) }
      catch (err) { if (await get(name) !== payload) throw err }
    }
    requireState(await get(name) === payload, 'CONTROL_INIT_PACKAGE_READBACK')
  }, async remove(name, matches) {
    const current = await get(name)
    if (current === undefined) return
    requireState(matches(current), 'CONTROL_INIT_EXCHANGE_BINDING')
    await call('delete-item', { Key: key(name), ConditionExpression: 'payload = :value', ExpressionAttributeValues: { ':value': { S: current } } })
    requireState(await get(name) === undefined, 'CONTROL_INIT_EXCHANGE_RELEASE_PENDING')
  } }
}

export function coordinator(ddb, plan, journal) {
  const name = platformOperationLockKey(plan.scope)
  const values = { ':owner': { S: journal.owner }, ':approval': { S: plan.approval } }
  const condition = '#owner = :owner AND approval = :approval'
  const options = { ExpressionAttributeNames: { '#owner': 'owner' }, ExpressionAttributeValues: values }
  const owns = row => row?.owner?.S === journal.owner && row.approval?.S === plan.approval && row.state?.S === 'ACTIVE'
  return {
    async acquire() {
      try {
        await ddb.call('put-item', { Item: { ...key(name), owner: values[':owner'], approval: values[':approval'], state: { S: 'ACTIVE' } },
          ConditionExpression: 'attribute_not_exists(operationKey) OR (' + condition + ')', ...options })
      } catch (error) {
        if (!owns(await ddb.getItem(name))) {
          if (error.providerCode === 'ConditionalCheckFailedException') throw Error('PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
          throw error
        }
      }
      requireState(owns(await ddb.getItem(name)), 'CONTROL_INIT_COORDINATION_UNCONFIRMED')
    },
    async release() {
      const prior = await ddb.getItem(name)
      if (!prior) return
      requireState(owns(prior), 'CONTROL_INIT_COORDINATION_UNCONFIRMED')
      await ddb.call('delete-item', { Key: key(name), ConditionExpression: condition, ...options })
      requireState(!await ddb.getItem(name), 'CONTROL_INIT_COORDINATION_RELEASE_PENDING')
    },
  }
}

export async function attemptInit({ request, plan, config, state, save, files, bootstrap, now, pause, interrupted, permitted, attempt, recovery,
  recordReadiness, job }) {
  const ddb = exchanges(request, plan.scope.coordinationTable)
  const resources = initResources(request, plan, attempt, state, save, pause)
  let failure, step = 'TASK_READBACK'
  try {
    if (!state.cleanupStarted) {
      if (!state.run) {
        requireState(permitted && !interrupted(), 'CONTROL_INIT_FRESH_PREFLIGHT_REQUIRED')
        state.deadline ??= now() + timeout
        requireState(now() < state.deadline, 'CONTROL_INIT_DEADLINE')
        const work = job ? { ...job.work, pins: plan.live.pins, deadline: state.deadline } :
          { config, handoff: plan.live.handoff, ledger: plan.live.ledger, pins: plan.live.pins,
          recovery, deadline: state.deadline }
        const pkg = packControlInit(files, work)
        const { parts, out } = transportRows(plan, attempt, pkg.parts.length)
        const packageInfo = { sha256: pkg.sha256, parts, out, digests: pkg.parts.map(digestBytes) }
        requireState(!state.package || same(state.package, packageInfo), 'CONTROL_INIT_PACKAGE_CHANGED')
        state.package = packageInfo
        await save()
        step = 'PACKAGE_STAGE'
        for (const [i, id] of parts.entries()) await ddb.stage(id, pkg.parts[i])
        const policy = initPolicies(plan.scope, plan.live, parts, out)
        requireState(JSON.stringify(policy.task).length <= 10240, 'CONTROL_INIT_TASK_POLICY_SIZE')
        if (interrupted()) throw Error('CONTROL_INIT_OPERATOR_INTERRUPTED')
        step = 'IAM_SETUP'
        const execution = await resources.ensureRole(resources.names.executionRole, policy.execution)
        const runtime = await resources.ensureRole(resources.names.taskRole, policy.task)
        step = 'PRIVATE_NETWORK_SETUP'
        const group = await resources.prepareGroup()
        step = 'TASK_DEFINITION'
        const definition = await resources.ensureDefinition({ sha256: pkg.sha256, parts, out, table: plan.scope.coordinationTable,
          region: plan.scope.region, approval: plan.approval, attempt, deadline: state.deadline }, bootstrap, execution, runtime)
        requireState(now() < state.deadline && !interrupted(), 'CONTROL_INIT_DEADLINE')
        step = 'RUN_TASK'
        try { await resources.launch(group, definition) } catch (error) {
          if (state.run?.rejected || !state.run) throw error
          state.run.readbackCode = errorCode(error)
          await save()
        }
      }
      step = 'TASK_READBACK'
      await resources.waitUntil(async () => {
        requireState(now() < state.deadline && !interrupted(), interrupted() ? 'CONTROL_INIT_OPERATOR_INTERRUPTED' : 'CONTROL_INIT_TASK_TIMEOUT')
        const task = await resources.locateTask()
        if (task?.lastStatus === 'STOPPED') {
          state.taskStopped = task.taskArn
          state.exitCode = task.containers?.find(c => c.name === 'control-init')?.exitCode ?? null
          await save()
          return true
        }
        return false
      }, 205, 'CONTROL_INIT_TASK_TIMEOUT')
    }
  } catch (error) {
    failure = { step, ...describePlatformError(error) }
    state.failure = failure
    await save()
  }
  state.cleanupStarted = true
  await save()
  const pending = []
  let definitionDeletion
  const clean = async (step, fn) => {
    try { await fn(); return true } catch (error) {
      pending.push({ step, ...describePlatformError(error) })
      return false
    }
  }
  await clean('RDS_INGRESS', resources.revokeIngress)
  const stopped = await clean('ECS_TASK', resources.stop)
  if (stopped) {
    if (state.package) await clean('RESULT_READBACK', async () => {
      if (!state.captured) {
        state.captured = await readResultRows(ddb, plan, attempt, state.package.out, job?.validate ?? validateCaptured)
        await save()
      }
      if (!job && state.captured.result?.ok) await recordReadiness(await verifiedReceipt(state.captured, attempt, plan, config), false)
    })
    await clean('SECURITY_GROUP_ENI_PUBLIC_IPV4', resources.deleteGroup)
    await clean('TASK_DEFINITION', async () => {
      definitionDeletion = await resources.deleteDefinition()
      if (definitionDeletion) throw Error(deletionPending)
    })
    await clean('IAM_ROLES', resources.deleteRoles)
    if (state.package && state.captured) await clean('TRANSFER_RECORDS', async () => {
      for (const [i, id] of state.package.parts.entries()) await ddb.remove(id, value => digestBytes(value) === state.package.digests[i])
      for (const [name, id] of Object.entries(state.package.out)) {
        await ddb.remove(id, value => {
          const row = JSON.parse(value)
          return row.approval === plan.approval && row.attempt === attempt && same(row.value, state.captured[name])
        })
      }
    })
  }
  state.pending = pending
  state.cleaned = pending.length === 0
  await save()
  return { pending, result: state.captured?.result, sqlPlan: state.captured?.['sql-plan'], definitionDeletion, failure: state.failure ?? failure }
}

const ps = value => "'" + value.replaceAll("'", "''") + "'"
function command(directory, profile, approval) {
  return 'npm.cmd run foundation:init -- ' + ps(directory) + ' --profile ' + (profile ?? '<原Profile>') + ' --apply --approve ' + approval
}

async function storeReceipt(directory, plan, name, value) {
  const evidence = join(directory, 'evidence')
  await mkdir(evidence, { recursive: true })
  const path = join(directory, name)
  const prior = await optional(path)
  if (prior && !same(prior, value)) {
    requireState(['account', 'region', 'environment', 'stackName'].every(key => prior.scope?.[key] === plan.scope[key]), 'CONTROL_INIT_LOCAL_RECEIPT_SCOPE')
    await archiveDeploymentMaterial(directory, path)
    await writeNew(join(evidence, name.replace('.json','') + '-previous-' + hash(prior) + '.json'), prior).catch(e => {
      if (e.code !== 'EEXIST') throw e
    })
  }
  if (!same(prior, value)) await replaceJson(path, value)
  return path
}

const resultPath = (directory, approval, kind = 'result') => join(directory, 'evidence', 'foundation-init-' + approval + '-' + kind + '.json')
const journalPath = (directory, approval) => join(directory, 'foundation-init.' + approval + '.journal.json')

async function localResult(directory, plan, outcome, now) {
  await mkdir(join(directory, 'evidence'), { recursive: true })
  const { approval, scope } = plan
  if (outcome.sqlPlan) await storeReceipt(directory, plan, 'control.plan.json', { schema: sqlPlanSchema, approval, scope, details: outcome.sqlPlan })
  const record = { approval, scope, at: new Date(now()).toISOString(), ...outcome }
  const original = resultPath(directory, approval)
  try { await writeNew(original, record); return original } catch (error) { if (error.code !== 'EEXIST') throw error }
  const current = resultPath(directory, approval, 'current')
  await replaceJson(current, record)
  return current
}

async function checkLegacyReadback(directory, plan, attempt, state) {
  const evidence = await optional(resultPath(directory, plan.approval))
  const sql = await optional(join(directory, 'control.plan.json'))
  requireState(attempt === 0 && evidence?.approval === plan.approval && same(evidence.scope, plan.scope) &&
    evidence.outcome === 'CONTROL_INIT_CLEANUP_PENDING' && evidence.databaseInitialized === true &&
    evidence.temporaryTaskAttempts === 1 && same(evidence.pending, state.pending) &&
    same(evidence.result, state.captured.result) && same(evidence.sqlPlan, state.captured['sql-plan']) &&
    sql?.schema === sqlPlanSchema && sql.approval === plan.approval && same(sql.scope, plan.scope) &&
    same(sql.details, state.captured['sql-plan']), 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
}

function validateJournal(journal, approval) {
  requireState(journal?.approval === approval && /^[a-f0-9-]{36}$/.test(journal.owner) &&
    Array.isArray(journal.attempts) && journal.attempts.length <= 2, 'CONTROL_INIT_JOURNAL_SCOPE')
}

function cleanedControlAclRollback(plan, journal, target) {
  validateJournal(journal, plan.approval)
  const [primary, recovery] = journal.attempts
  const failed = journal.finished
  const environment = plan.live.handoff.foundation.environment
  if (!primary?.captured || !recovery?.captured || !journal.unresolved || !same(plan.scope, target.scope) ||
      environment.stackId !== target.stackIds.platform || environment.cellStackId !== target.stackIds.cell ||
      failed?.approval !== plan.approval || failed.outcome !== 'CONTROL_INIT_DATABASE_RESULT_UNCONFIRMED' ||
      failed.cleanupComplete !== true || failed.databaseReady !== false || failed.webDeploymentAllowed !== false || failed.pending?.length !== 0 ||
      !journal.attempts.every(a => a.cleaned === true && a.run?.id && a.taskStopped === a.run.id && a.pending?.length === 0) ||
      primary.run.id === recovery.run.id) return false
  const first = validateCaptured(primary.captured, 0), second = validateCaptured(recovery.captured, 1)
  const catalog = first['sql-plan']?.catalog
  const failedStripeAcl = first.result?.code === 'CONTROL_STRIPE_SIGNED_EVENT_ACL' &&
    Number.isInteger(catalog?.appliedStripe) && catalog.appliedStripe >= 0 && catalog.appliedStripe < 5
  const failedAdminAcl = ['CONTROL_ADMIN_ACL_READBACK', 'CONTROL_ADMIN_ACL_GUARD', 'PLATFORM_ENTITLEMENT_SCOPE_DRIFT'].includes(first.result?.code) &&
    catalog?.webAdminAclSha256 === null
  return first['sql-intent']?.action === 'install-control-opening' && first.result?.ok === false &&
    first.result.writes === 1 && catalog?.mode === 'verify' && (failedStripeAcl || failedAdminAcl) &&
    same(first['sql-plan'], second['sql-plan']) && second.result?.ok === false &&
    second.result.code === 'CONTROL_INIT_RECOVERY_READ_ONLY' && second.result.writes === 0
}

async function prepareWebRelease({ directory, config, target, plan, journal, readiness, request }) {
  const { scope } = target
  const { approval } = plan
  const finished = journal.finished
  if (!finished || !(finished.webDeploymentAllowed === true ||
      finished.webDeploymentAllowed === undefined && finished.ok === true && finished.cleanupComplete === true)) return null
  const state = journal.attempts.at(-1)
  const original = await verifiedReceipt(state?.captured ?? {}, journal.attempts.length - 1, plan, config)
  const initialized = readiness?.initialization
  requireState(finished.approval === approval && state.run?.id && state.taskStopped === state.run.id && state.exitCode === 0 &&
    readiness && (!initialized || initialized.approval === approval && initialized.webDeploymentAllowed === true) &&
    same(initializationReadback(original), initializationReadback(readiness)) && targetImage(target, plan.live.image) &&
    plan.live.repository === target.repository, 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
  const controlConfig = { target: config.target, scope, coordinationTableId: config.coordinationTableId,
    controlPreparation: config.controlPreparation }
  requireState((journal.controlConfigSha256 ?? plan.configSha256) === hash(controlConfig), 'CONTROL_INIT_SAVED_READBACK_MISMATCH')

  const rawTarget = await optional(join(directory, 'target.json'))
  if (rawTarget) {
    const materialTarget = readPermanentTarget(rawTarget)
    requireState(same(materialTarget.scope, scope) && same(materialTarget.stackIds, target.stackIds) &&
      materialTarget.repository === target.repository && materialTarget.rds.identifier === target.rds.identifier &&
      materialTarget.coordinationTableId === target.coordinationTableId, 'PLATFORM_WEB_RELEASE_IMAGE_SCOPE')
  }
  const requested = targetReleaseInputs({ release: rawTarget?.release ?? config.target.release }, target).release
  const chosenImage = requested?.image ?? plan.live.image
  const path = join(directory, webReleaseFile)
  const saved = await optional(path)
  if (saved?.approval === approval) {
    const release = checkWebReleaseReceipt(saved, plan, target, readiness)
    if (release.image === chosenImage && (!requested || release.sourceCommit === requested.sourceCommit))
      return { release, webReleaseEvidence: path, releaseReadback: false }
  }

  // The completed v1 journal may predate release tags. Confirm the original SQL proof locally
  // before the supplement performs any ECR reads.
  const sql = await optional(join(directory, 'control.plan.json'))
  const evidence = await optional(resultPath(directory, approval))
  const updated = await optional(resultPath(directory, approval, 'current'))
  const matches = record => record?.approval === approval && same(record.scope, scope) && record.databaseInitialized === true &&
    same(record.result, state.captured.result) && same(record.sqlPlan, state.captured['sql-plan'])
  requireState(sql?.schema === sqlPlanSchema && sql.approval === approval && same(sql.scope, scope) &&
    same(sql.details, state.captured['sql-plan']) && (matches(evidence) || matches(updated)), 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
  const approved = plan.live.webRelease
  const reusePlan = approved?.image === chosenImage && (!requested || approved.sourceCommit === requested.sourceCommit)
  const observed = reusePlan ? approved : await readPlatformWebRelease(request, target, { image: chosenImage, sourceCommit: requested?.sourceCommit })
  const receipt = webReleaseReceipt(plan, target, readiness, observed, reusePlan ? 'INITIALIZATION_PLAN' :
    requested ? 'EXPLICIT_RELEASE_READBACK' : 'FIXED_DIGEST_READBACK')
  const release = checkWebReleaseReceipt(receipt, plan, target, readiness)
  await storeReceipt(directory, plan, webReleaseFile, receipt)
  return { release, webReleaseEvidence: path, releaseReadback: !reusePlan }
}

function webHandoff(result, directory, release) {
  if (!release) return result
  const { webImageRequired: _legacy, ...stage } = result
  return { ...stage, ...release, next: 'npm.cmd run foundation:config -- ' + ps(directory) + ' --out ' + ps(join(directory, 'deploy-web.json')) }
}

export async function reconcileControlInit({ directory, receipt, scope, identity, request, currentPlan, directoryLocked = false }) {
  const savedPlan = currentPlan ?? await optional(join(directory, planFile))
  if (savedPlan) {
    checkPlan(savedPlan)
    requireState(same(savedPlan.scope, scope), 'CONTROL_INIT_PLAN_SCOPE_CHANGED')
    const latest = await optional(journalPath(directory, savedPlan.approval))
    if (latest) {
      validateJournal(latest, savedPlan.approval)
      const finish = latest.finished
      requireState(!latest.attempts.length || finish?.webDeploymentAllowed === true ||
        finish?.webDeploymentAllowed === undefined && finish?.ok === true && finish.cleanupComplete === true, 'CONTROL_INIT_WEB_DEPLOYMENT_BLOCKED')
    }
  }
  const approval = receipt?.initialization?.approval
  if (!approval) return null
  requireState(/^[a-f0-9]{64}$/.test(approval), 'CONTROL_INIT_READINESS_RECEIPT')
  const path = journalPath(directory, approval)
  const first = await optional(path)
  if (!first?.deferred) return null
  validateJournal(first, approval)
  if (first.finished?.cleanupComplete === true) return { cleanupComplete: true, pending: [] }
  const unlock = directoryLocked ? null : await lock(directory)
  try {
    const journal = await readPlatformJson(path)
    validateJournal(journal, approval)
    if (journal.finished?.cleanupComplete === true) return { cleanupComplete: true, pending: [] }
    const plan = checkPlan(savedPlan)
    const { attempt, definition } = journal.deferred ?? {}
    const state = journal.attempts[attempt]
    const { initialization, acceptanceNonce: _renewal, ...original } = receipt
    const { acceptanceNonce: _initial, ...captured } = state?.captured?.result?.controlReceipt ?? {}
    requireState(initialization.webDeploymentAllowed === true && plan.approval === approval && same(plan.scope, scope) && same(plan.identity, identity) &&
      journal.finished?.webDeploymentAllowed === true && state?.definition?.id === definition?.arn &&
      definition?.status === 'DELETE_IN_PROGRESS' && state.taskStopped === state.run?.id && state.exitCode === 0 &&
      same(original, captured), 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
    const pending = await initResources(request, plan, attempt, state).readDefinitionDeletion()
    if (pending) return { cleanupComplete: false, pending: journal.finished.pending }
    state.pending = []
    state.cleaned = true
    const refreshed = { ...journal.finished, outcome: 'CONTROL_READY_INDEPENDENTLY_VERIFIED', cleanupComplete: true, pending: [] }
    delete refreshed.cleanupCommand
    const evidence = await localResult(directory, plan, { ...refreshed, result: state.captured.result, sqlPlan: state.captured['sql-plan'] }, Date.now)
    journal.finished = { ...refreshed, evidence }
    await replaceJson(path, journal)
    return { cleanupComplete: true, pending: [], evidence }
  } finally { await unlock?.() }
}

export async function foundationInitMain(args) {
  if (args.length === 1 && args[0] === '--help') return { usage: 'npm.cmd run foundation:init -- <材料目录> --profile <Profile> [--apply [--approve <摘要>]]' }
  const { directory, profile, apply, approve, image, offline } = argumentsFor(args)
  const config = await readPlatformJson(join(directory, 'deploy-control.json'), 'CONTROL_CONFIG_NOT_FOUND')
  const target = readPermanentTarget(config.target), { scope } = target
  requireState(same(scope, config.scope) && config.coordinationTableId === target.coordinationTableId, 'CONTROL_INIT_CONFIG_SCOPE')
  const unlock = await lock(directory)
  let interrupted = false
  const interrupt = () => { interrupted = true }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    const history = await preserveDeployment(directory, target)
    assertIncrementalTarget(history, config.target)
    const engine = offline && resolve(offline)
    const execution = engine ? { adapter: createHash('sha256').update(await readFile(engine)).digest('hex') } : { profile }
    const adapter = engine && await (await import(pathToFileURL(engine).href)).createFoundationInitOfflineTransport?.({ directory, config, scope })
    requireState(!engine || typeof adapter?.request === 'function', 'CONTROL_INIT_OFFLINE_ADAPTER_REQUIRED')
    const pause = adapter?.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    const now = adapter?.now ?? Date.now
    const request = guardedAwsRequest(adapter?.request ?? createAwsRequest({ region: scope.region, profile }), { identity: scope.principalArn, pause })
    const identity = boundIdentity(scope, await readAwsIdentity(request))
    const saved = await optional(join(directory, planFile))
    const previous = saved && checkPlan(saved)
    const journalFile = id => journalPath(directory, id)
    let previousRolledBackApproval
    if (!apply && previous) {
      const unfinished = await optional(journalFile(previous.approval))
      if (unfinished && (!unfinished.finished || unfinished.unresolved || unfinished.finished.cleanupComplete === false)) {
        if (!cleanedControlAclRollback(previous, unfinished, target)) return {
          ...unfinished.finished, ok: false, outcome: 'CONTROL_INIT_RESUME_REQUIRED', approval: previous.approval,
          next: command(directory, profile, previous.approval) }
        previousRolledBackApproval = previous.approval
      }
    }
    const plan = apply && checkPlan(previous)
    requireState(!apply || (!approve || approve === plan.approval) && same(plan.execution, execution) &&
      same(plan.identity, identity) && same(plan.scope, scope) && plan.tableId === target.coordinationTableId, 'CONTROL_INIT_PLAN_SCOPE_CHANGED')
    const priorReadiness = await optional(join(directory, 'control-readiness.json'))
    let journal = apply ? await optional(journalFile(plan.approval)) : null
    if (journal) validateJournal(journal, plan.approval)
    if (journal?.finished) {
      const release = await prepareWebRelease({ directory, config, target, plan, journal, readiness: priorReadiness, request })
      if (!journal.deferred || release?.releaseReadback) return webHandoff(journal.finished, directory, release)
      const cleanup = await reconcileControlInit({ directory, receipt: priorReadiness, scope, identity, request, currentPlan: plan, directoryLocked: true })
      requireState(cleanup, 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
      return webHandoff({ ...(await readPlatformJson(journalFile(plan.approval))).finished, ...cleanup }, directory, release)
    }
    const runningStripe = await readRunningStripe(request, await readPlatformStripeRelease(request, target), history)
    requireStripeTransition(runningStripe, target, { receipt: priorReadiness?.stripeDrain, now })
    const workConfig = { target: config.target, scope, coordinationTableId: config.coordinationTableId,
      controlPreparation: config.controlPreparation, ...(priorReadiness && { controlReceipt: priorReadiness }) }
    if (!apply) {
      const [files, bootstrap, live] = await Promise.all([controlInitFiles(), bootstrapSource(), readControlInitTarget(request, workConfig, target, image, now)])
      if (priorReadiness) await bindControlReceipt({ receipt: priorReadiness, target, scope,
        environment: live.handoff.foundation.environment, control: config.target.control, requirePaymentReadiness: false })
      if (history) requireState(priorReadiness, 'DEPLOYMENT_INCREMENTAL_CONTROL_READY_RECEIPT_REQUIRED')
      const id = randomBytes(12).toString('hex')
      const createdAt = now()
      const body = { schema: initPlanSchema, id, scope, tableId: target.coordinationTableId, identity, execution, configSha256: hash(workConfig),
        packageSha256: hash(files), bootstrapSha256: digestBytes(bootstrap), orchestrationSha256: await orchestrationSha(),
        createdAt, validUntil: createdAt + validFor, live, ...(history && { historyVersion: history.manifest.version }),
        ...(previousRolledBackApproval && { previousRolledBackApproval }),
        ...(runningStripe && { runningStripe }),
        databaseState: 'AWAITING_PRIVATE_READ_ONLY_CATALOG', maximumPrimaryTasks: 1, maximumReadOnlyRecoveryTasks: 1, cost: controlTaskCost(scope.region) }
      const savedPlan = { ...body, approval: hash(body) }
      if (history || previousRolledBackApproval) await archiveDeploymentMaterial(directory, join(directory, planFile))
      await replaceJson(join(directory, planFile), savedPlan)
      const sample = packControlInit(files, { config: workConfig, handoff: live.handoff, ledger: live.ledger, pins: live.pins, deadline: createdAt + timeout })
      const rows = transportRows(savedPlan, 0, sample.parts.length)
      return { ok: true, outcome: 'CONTROL_INIT_PLAN', approval: savedPlan.approval, plan: savedPlan, plannedResources: initAttemptNames(savedPlan, 0),
        iam: initPolicies(scope, live, rows.parts, rows.out),
        networkChange: { rdsPort: 5432, source: '本次专用无入站安全组', outbound: ['TCP 443', '仅目标 RDS 安全组 TCP 5432'], publicIpv4: '临时出站' },
        cleanup: ['Task', 'TaskDefinition', '托管 ENI 和公网 IPv4', '本次 RDS 入站规则及专用安全组', '两个临时 IAM 角色', '本次 DynamoDB 传输项'],
        next: command(directory, profile, savedPlan.approval) }
    }
    requireState(same(plan.runningStripe ?? null, runningStripe), 'STRIPE_RUNNING_APPROVAL_CHANGED')
    if (history) requireState(priorReadiness && plan.historyVersion === history.manifest.version,
      'DEPLOYMENT_HISTORY_APPROVAL_CHANGED')
    const { blockers } = await checkTargetPrerequisites(request, target, undefined, { selected: ['coordination'] })
    requireState(!blockers.length, 'CONTROL_INIT_COORDINATION_UNCONFIRMED')
    let permitted = false, files, bootstrap, preflightError
    // A finished resource cleanup can resume even if the current cloud state
    // or source files have drifted. Only fresh launches depend on new preflight.
    if ((!journal || !journal.attempts?.at(-1)?.cleanupStarted && !journal.attempts?.at(-1)?.run ||
        journal.attempts?.[0]?.cleaned && !journal.attempts?.[1]) && now() < plan.validUntil) {
      try {
        let live
        ;[files, bootstrap, live] = await Promise.all([controlInitFiles(), bootstrapSource(), readControlInitTarget(request, workConfig, target, plan.live.image, now)])
        const withoutTags = ({ webRelease, ...rest }) => ({ ...rest, webRelease: webRelease && { image: webRelease.image, sourceCommit: webRelease.sourceCommit } })
        requireState(same(withoutTags(live), withoutTags(plan.live)) && hash(workConfig) === plan.configSha256 && hash(files) === plan.packageSha256 &&
          digestBytes(bootstrap) === plan.bootstrapSha256 && await orchestrationSha() === plan.orchestrationSha256, 'CONTROL_INIT_APPROVED_TARGET_CHANGED')
        permitted = true
      } catch (error) { preflightError = error }
    }
    if (!journal && !permitted) throw preflightError ?? Error('CONTROL_INIT_PLAN_EXPIRED')
    const { controlReceipt: _prior, ...controlConfig } = workConfig
    const savedAttempt = journal?.attempts.at(-1)
    if (savedAttempt?.captured?.result?.ok) {
      const attempt = journal.attempts.length - 1
      requireState(savedAttempt.cleanupStarted === true && savedAttempt.run?.id && !savedAttempt.run.rejected &&
        savedAttempt.taskStopped === savedAttempt.run.id, 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
      requireState(journal.controlConfigSha256 ? journal.controlConfigSha256 === hash(controlConfig) :
        [hash(workConfig), hash(controlConfig)].includes(plan.configSha256), 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
      await verifiedReceipt(savedAttempt.captured, attempt, plan, config)
      if (!journal.controlConfigSha256) {
        await checkLegacyReadback(directory, plan, attempt, savedAttempt)
        await readMasterBinding(request, target, plan.live.handoff.foundation.environment)
        journal.controlConfigSha256 = hash(controlConfig)
      }
    }
    journal ??= { approval: plan.approval, owner: randomUUID(), attempts: [], controlConfigSha256: hash(controlConfig) }
    const save = () => replaceJson(journalFile(plan.approval), journal)
    const recordReadiness = (receipt, webDeploymentAllowed) => storeReceipt(directory, plan, 'control-readiness.json',
      { ...receipt, initialization: { approval: plan.approval, webDeploymentAllowed } })
    await save()
    const coordination = coordinator(exchanges(request, scope.coordinationTable), plan, journal)
    await coordination.acquire()
    let attempt = journal.attempts.length === 2 ? 1 : 0
    let result
    for (; attempt < 2; attempt++) {
      const state = journal.attempts[attempt] ?? (journal.attempts[attempt] = {})
      await save()
      const recovery = attempt === 1 ? { plan: journal.attempts[0].captured?.['sql-plan'] ?? null } : null
      const a = state.cleaned ? { pending: [], result: state.captured?.result, sqlPlan: state.captured?.['sql-plan'], failure: state.failure } :
        await attemptInit({ request, plan, config: workConfig, state, save, files, bootstrap, now, pause, interrupted: () => interrupted, permitted, attempt, recovery, recordReadiness })
      result = a
      if (a.pending.length || a.result?.ok || attempt === 1 || !state.run || state.run.rejected ||
          !(state.captured?.['sql-intent'] || !a.result && a.sqlPlan || a.result?.hold)) break
      if (!permitted || interrupted || now() >= plan.validUntil) {
        const parked = { ok: false, outcome: 'CONTROL_INIT_READ_ONLY_RECOVERY_REQUIRED', approval: plan.approval,
          databaseInitialized: 'UNCONFIRMED', databaseReady: false, webDeploymentAllowed: false, cleanupComplete: true,
          next: command(directory, profile, plan.approval) }
        await coordination.release()
        await localResult(directory, plan, { ...parked, sqlPlan: a.sqlPlan }, now)
        return parked
      }
    }
    const clean = result.pending.length === 0
    const state = journal.attempts.at(-1)
    const databaseReady = result.result?.ok === true && !result.pending.some(row => row.step === 'RESULT_READBACK')
    const normalExit = Boolean(state.run?.id && state.taskStopped === state.run.id && state.exitCode === 0)
    const deferred = databaseReady && normalExit && result.pending.length === 1 && result.pending[0].step === 'TASK_DEFINITION' &&
      result.pending[0].code === deletionPending && result.definitionDeletion
    const ok = databaseReady && normalExit && (clean || Boolean(deferred))
    const unresolved = !ok && Boolean(result.result?.hold || result.sqlPlan && !result.result || attempt === 1)
    const outcome = { ok, outcome: ok ? (clean ? 'CONTROL_READY_INDEPENDENTLY_VERIFIED' : 'CONTROL_READY_TASK_DEFINITION_DELETE_PENDING') :
      clean ? unresolved ? 'CONTROL_INIT_DATABASE_RESULT_UNCONFIRMED' : 'CONTROL_INIT_FAILED_CLEANED' : 'CONTROL_INIT_CLEANUP_PENDING',
    approval: plan.approval, stageCompleted: ok, deploymentCompleted: false, cleanupComplete: clean, databaseReady, webDeploymentAllowed: ok,
    databaseInitialized: result.result?.ok ? true : unresolved ? 'UNCONFIRMED' : false, temporaryTaskAttempts: journal.attempts.filter(a => a.run && !a.run.rejected).length,
    ...(result.result?.code && { code: result.result.code }), ...(result.failure && { failure: result.failure }),
    pending: result.pending, ...(!clean && { cleanupCommand: command(directory, profile, plan.approval) }),
    ...(ok ? { message: '控制库已就绪，可以继续 Web 发布预览。',
      next: 'npm.cmd run foundation:config -- ' + ps(directory) + ' --out ' + ps(join(directory, 'deploy-web.json')) }
      : !clean && { next: command(directory, profile, plan.approval) }) }
    if (clean || deferred) await coordination.release()
    let readiness
    if (ok) {
      const path = await recordReadiness(await verifiedReceipt(state.captured, journal.attempts.length - 1, plan, config), true)
      readiness = await readPlatformJson(path)
    }
    const evidence = await localResult(directory, plan, { ...outcome, ...result }, now)
    if (clean || deferred) {
      if (deferred) journal.deferred = { attempt: journal.attempts.length - 1, definition: deferred }
      journal.finished = { ...outcome, evidence, ...(ok && { controlReadinessFile: join(directory, 'control-readiness.json') }) }
      journal.unresolved = unresolved
      await save()
      const release = await prepareWebRelease({ directory, config, target, plan, journal, readiness, request })
      return webHandoff(journal.finished, directory, release)
    }
    return { ...outcome, evidence }
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', interrupt)
    await unlock()
  }
}

if (isEntryPoint(import.meta.url)) {
  try {
    const result = await foundationInitMain(process.argv.slice(2))
    console.log(JSON.stringify(result, null, 2))
    if (result.next && !process.argv.includes('--offline-adapter')) {
      if (result.message) console.error(result.message)
      if (result.webImageRequired) console.error(result.webImageRequired)
      console.error(result.next)
    }
    if (result.ok === false) process.exitCode = 2
  } catch (error) {
    console.error(JSON.stringify({ outcome: 'CONTROL_INIT_STOPPED', ...describePlatformError(error) }))
    process.exitCode = 2
  }
}
