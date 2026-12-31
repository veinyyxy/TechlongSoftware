import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { buildPermanentFoundationConfig } from './build-permanent-foundation-config.mjs'
import { createPermanentCloud } from './permanent-cloud.mjs'
import { createFoundationBase, foundationWebPolicy } from './foundation-bootstrap-resources.mjs'
import { checkFoundationPreparationReceipt, foundationOwner } from './foundation-prepare-receipt.mjs'
import { checkTargetWebRole } from './permanent-target-cloud.mjs'
import { bindControlReceipt } from './permanent-acceptance.mjs'
import { platformStripeAccessPins, readPermanentTarget, targetReleaseInputs, targetSecretPin } from './permanent-target.mjs'
import { boundIdentity, createAwsRequest, describePlatformError, guardedAwsRequest, isEntryPoint, readAwsIdentity,
  readPlatformJson, rejectedAwsWrite, requireState } from './permanent-cli.mjs'
import { lock, replaceJson } from './prepare-foundation.mjs'
import { archiveDeploymentMaterial, assertIncrementalTarget, preserveDeployment } from './deployment-history.mjs'
import { readPlatformStripeRelease, readRunningStripe, requireStripeTransition } from './platform-stripe-preparation.mjs'
import { controlLoginRoles, controlPreparationSchema, controlUrl, currentSecretVersion,
  createPrivateControlSecret, readControlCa, readControlLogin, readMasterBinding } from './control-preparation-runtime.mjs'

const schema = 'techlong/platform-foundation-control-plan/v1'
const planFile = 'foundation-control.plan.json'
const receiptFile = 'foundation-control.receipt.json'
const policyName = 'TechlongPlatformFoundation'
const digest = /^[a-f0-9]{64}$/
const archiveName = name => 'foundation-control-original-' + name
const absent = error => ['ResourceNotFoundException', 'ResourceNotFound'].includes(error.providerCode)
const same = (a, b) => hash(a ?? null) === hash(b ?? null)
const issue = (field, code, reason, solution) => ({ field, code, reason, solution })
const failure = (code, field, reason, solution) => Object.assign(Error(code), { issues: [issue(field, code, reason, solution)] })
const optionalJson = async file => {
  try { return await readPlatformJson(file) } catch (error) { if (error.message !== 'INPUT_OR_OUTPUT_PATH_MISSING') throw error }
}

function argumentsFor(args) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true,
    options: { profile: { type: 'string' }, apply: { type: 'boolean' }, approve: { type: 'string' }, 'offline-adapter': { type: 'string' } } })
  requireState(positionals.length === 1 && tokens.filter(t => t.kind === 'option').length === Object.keys(values).length &&
    Boolean(values.profile) !== Boolean(values['offline-adapter']) && (!values.approve || values.apply && digest.test(values.approve)), 'FOUNDATION_CONTROL_ARGUMENTS')
  return { directory: resolve(positionals[0]), profile: values.profile, offline: values['offline-adapter'], apply: values.apply, approve: values.approve }
}

function validatePlan(plan) {
  const { approval, ...body } = plan ?? {}
  requireState(body.schema === schema && digest.test(approval ?? '') && hash(body) === approval, 'FOUNDATION_CONTROL_APPROVED_PLAN_REQUIRED')
  return plan
}

export async function readSource(directory, approved) {
  const evidence = join(directory, 'evidence')
  const required = ['target.json', 'deploy.json', 'foundation.plan.json', 'foundation-prepare.plan.json', 'foundation-prepare.receipt.json']
  const reads = await Promise.allSettled(required.map(name => readPlatformJson(join(directory, name))))
  const issues = reads.flatMap((value, index) => value.status === 'rejected' ? [issue(required[index], value.reason.message,
    '材料缺失或格式错误。', '恢复本次基础设施准备及部署的原始材料。')] : [])
  if (issues.length) throw Object.assign(Error('FOUNDATION_CONTROL_MATERIALS_REQUIRED'), { issues })
  const [raw, currentConfig, currentFoundation, currentPreparePlan, currentPreparation] = reads.map(row => row.value)
  const originalConfig = await optionalJson(join(evidence, archiveName('deploy.json'))) ?? currentConfig
  const preparation = await optionalJson(join(evidence, archiveName('foundation-prepare.receipt.json'))) ?? currentPreparation
  const foundation = await optionalJson(join(evidence, archiveName('foundation.plan.json'))) ?? currentFoundation
  const preparePlan = await optionalJson(join(evidence, archiveName('foundation-prepare.plan.json'))) ?? currentPreparePlan
  const original = originalConfig.target
  const target = readPermanentTarget(original)
  const approval = hash(foundation)
  requireState(original.mode === 'install' && foundation.operation === 'deploy' && foundation.schema === 'techlong/platform-operation/v1' &&
    foundation.configSha256 === hash(originalConfig) && same(foundation.scope, target.scope) && same(originalConfig.scope, target.scope) &&
    originalConfig.coordinationTableId === target.coordinationTableId && !foundation.details?.blocked && foundation.details?.foundation?.action === 'create',
  'CONTROL_FOUNDATION_PLAN_MISMATCH')
  const stripeUpdate = raw.stripe !== undefined
  const retained = ({ mode, stackIds, control, release, ...rest }, actualKey) => {
    if (actualKey && rest.rds?.kmsMode === 'aws-managed-default' &&
      (!rest.rds.kmsKeyArn || rest.rds.kmsKeyArn === actualKey)) rest.rds = { ...rest.rds, kmsKeyArn: actualKey }
    if (!stripeUpdate) return rest
    delete rest.stripe
    if (rest.firstOpen) {
      rest.firstOpen = { ...rest.firstOpen }
      delete rest.firstOpen.stripe
      delete rest.firstOpen.stripeDraining
    }
    return rest
  }
  requireState(['install', 'update'].includes(raw.mode), 'CONTROL_TARGET_SOURCE_MISMATCH')
  targetReleaseInputs(raw, readPermanentTarget(raw))
  const { approval: prepareApproval, ...prepareBody } = preparePlan
  requireState(hash(prepareBody) === prepareApproval && preparation.approval === prepareApproval &&
    same(originalConfig.foundationPreparation, preparation) && preparePlan.owner === foundationOwner(target.scope), 'CONTROL_FOUNDATION_PREPARE_RECEIPT_MISMATCH')
  checkFoundationPreparationReceipt(preparation, target)
  const stages = foundation.details.foundation.stacks
  requireState(stages?.length === 2 && stages.every(stage => stage.action === 'create' && stage.before === null &&
    stage.name === target.names[stage.side] && stage.targetSha256 === hash(stage.target)), 'CONTROL_FOUNDATION_PLAN_MISMATCH')
  const entries = await readdir(evidence, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') throw failure('CONTROL_DEPLOYMENT_RECEIPT_MISSING', 'evidence/', '缺少基础设施部署成功回执。', '先完成原部署计划并保留执行回执。')
    throw error
  })
  const candidates = []
  for (const entry of entries.filter(row => row.isFile() && row.name.startsWith(approval + '-result-') && row.name.endsWith('.json')).sort((a,b) => a.name.localeCompare(b.name))) {
    const value = await readPlatformJson(join(evidence, entry.name))
    const result = value.result
    if (value.operation !== 'deploy' || value.approval !== approval || !same(value.scope, target.scope) ||
        result?.stage !== 'CONTROL_READINESS' || result.outcome !== 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED' || result.hold !== false || !result.environment?.ready) continue
    const environment = result.environment
    if (!stages.every(stage => {
      const proof = result.completedStages?.find(row => row.side === stage.side)
      return proof?.stackId === environment[stage.side === 'platform' ? 'stackId' : 'cellStackId'] && proof.stackStatus === 'CREATE_COMPLETE' &&
        proof.templateSha256 === stage.targetSha256 && proof.resources === Object.keys(stage.target.Resources).length
    })) continue
    candidates.push({ file: entry.name, sha256: hash(value), environment })
  }
  requireState(candidates.length && candidates.every(row => same(row.environment, candidates[0].environment)), 'CONTROL_DEPLOYMENT_RECEIPT_MISSING_OR_CONFLICTING')
  const selected = approved ? candidates.find(row => row.sha256 === approved.source.receiptSha256) : candidates[0]
  requireState(selected, 'CONTROL_DEPLOYMENT_RECEIPT_CHANGED')
  const actualKey = selected.environment.rdsEncryptionKeyArn
  requireState(same(retained(raw, actualKey), retained(original, actualKey)), 'CONTROL_TARGET_SOURCE_MISMATCH')
  const stackIds = { platform: selected.environment.stackId, cell: selected.environment.cellStackId }
  const update = { ...raw, mode: 'update', stackIds }
  readPermanentTarget(update)
  requireState(raw.mode !== 'update' || same(raw.stackIds, stackIds), 'CONTROL_STACK_ID_MISMATCH')
  requireState(!raw.control?.host || raw.control.host === selected.environment.rds.host, 'CONTROL_RDS_BINDING_CHANGED')
  const existingControl = await optionalJson(join(directory, 'deploy-control.json'))
  for (const config of [currentConfig, existingControl].filter(Boolean)) {
    requireState(same(config.scope, target.scope) && config.coordinationTableId === target.coordinationTableId && config.target &&
      same(retained(config.target, actualKey), retained(original, actualKey)) && (config.target.mode === 'install' ||
        config.target.mode === 'update' && same(config.target.stackIds, stackIds)) &&
      (!config.target.control?.host || config.target.control.host === selected.environment.rds.host), 'CONTROL_OUTPUT_CONFIG_SCOPE_MISMATCH')
    targetReleaseInputs(config.target, readPermanentTarget(config.target))
  }
  checkFoundationPreparationReceipt(currentPreparation, readPermanentTarget(raw))
  const source = { approval, configSha256: hash(originalConfig), prepareApproval, preparationSha256: hash(preparation), receipt: selected.file,
    receiptSha256: selected.sha256, stackIds }
  return { raw, currentConfig, currentPreparation, originalConfig, preparation, foundation, target, update, source, environment: selected.environment, evidence }
}

async function liveFoundation(request, materials, transport, history) {
  const { foundation, source, environment } = materials
  const target = history ? readPermanentTarget(materials.update) : materials.target
  const cloud = createPermanentCloud({ scope: target.scope, target, inputs: { network: target.network, databases: target.rds, roles: target.roles },
    request, sleep: transport?.sleep })
  const readback = await cloud.preflight(history ? {} : { foundation: foundation.details.foundation, token: source.approval })
  if (readback.blockers.length) throw Object.assign(Error('CONTROL_FOUNDATION_PRECHECK_BLOCKED'), { issues: readback.blockers.map(row =>
    issue(row.id, row.code, '已部署资源的实际前置状态无法确认。', '核对本次基础设施回执和实际资源。')) })
  const observed = await cloud.inspect()
  const runningStripe = await readRunningStripe(request, observed.release, history)
  requireStripeTransition(runningStripe, target, { receipt: materials.stripeDrain, now: transport?.now })
  if (history) {
    const current = observed.environment
    const prior = history.manifest
    const planned = await cloud.prepareEnvironment()
    requireState(current?.ready && current.stackId === prior.stackIds.platform && current.cellStackId === prior.stackIds.cell &&
      current.rds.resourceId === prior.rdsResourceId && same(current.rds, environment.rds) &&
      current.rdsEncryptionKeyArn === environment.rdsEncryptionKeyArn &&
      observed.release?.taskDefinitionArn === prior.taskDefinitionArn && observed.release?.serviceArn === prior.serviceArn &&
      observed.release?.imageDigest === prior.imageDigest && planned.stacks.every(stage => stage.action === 'noop') &&
      Object.entries(environment.bindings).every(([key, resource]) => same(current.bindings[key], resource)),
    'CONTROL_FOUNDATION_READBACK_CHANGED')
  } else requireState(!observed.release && same(observed.environment, environment) && cloud.completedStages().length === 2,
    'CONTROL_FOUNDATION_READBACK_CHANGED')
  const master = await readMasterBinding(request, target, observed.environment)
  return { environment: observed.environment, master, runningStripe }
}

function secretTags(target, resourceId, key, approval) {
  return { 'techlong:foundation-owner': foundationOwner(target.scope), 'techlong:control-purpose': key,
    'techlong:control-db-resource': resourceId, 'techlong:foundation-control-approval': approval }
}
const tagMap = rows => Object.fromEntries((rows ?? []).map(row => [row.Key, row.Value]))

async function discoverLogin(request, target, raw, resourceId, key, role, prior) {
  const name = `${target.prefix}/platform-web/rds-control-${key === 'stripe' ? 'stripe-webhook' : key}-v1-${resourceId.toLowerCase()}`
  const explicit = raw.control?.logins?.[key]
  const exact = await request('secretsmanager', 'describe-secret', { SecretId: explicit?.arn ?? name }).catch(error => {
    if (absent(error)) return null
    throw error
  })
  const owned = []
  let token
  const seen = new Set()
  do {
    const result = await request('secretsmanager', 'list-secrets', { Filters: [{ Key: 'tag-value', Values: [foundationOwner(target.scope)] }],
      ...(token && { NextToken: token }) })
    requireState(Array.isArray(result.SecretList) && !seen.has(result.NextToken), 'CONTROL_SECRET_INVENTORY_INCOMPLETE')
    for (const row of result.SecretList) {
      const tags = tagMap(row.Tags)
      if (tags['techlong:foundation-owner'] === foundationOwner(target.scope) && tags['techlong:control-purpose'] === key &&
          tags['techlong:control-db-resource'] === resourceId) owned.push(row.ARN)
    }
    token = result.NextToken
    if (token) seen.add(token)
    requireState(seen.size <= 100, 'CONTROL_SECRET_INVENTORY_INCOMPLETE')
  } while (token)
  const ids = [...new Set([...owned, ...(exact ? [exact.ARN] : [])])]
  requireState(ids.length <= 1 && (!explicit || exact && exact.ARN === explicit.arn), 'CONTROL_SECRET_OWNER_OR_PIN_CONFLICT')
  if (!ids.length) {
    requireState(!explicit, 'CONTROL_SECRET_VERSION_MISMATCH')
    return { disposition: 'create', name, role, jsonKey: 'database_url', versionId: prior?.versionId ?? randomUUID() }
  }
  const found = exact ?? await request('secretsmanager', 'describe-secret', { SecretId: ids[0] })
  const tags = tagMap(found.Tags)
  const expected = secretTags(target, resourceId, key, tags['techlong:foundation-control-approval'])
  const tagged = Object.entries(expected).slice(0, 3).every(([k, v]) => tags[k] === v)
  requireState(found.ARN === ids[0] && !found.DeletedDate && (tagged || explicit && explicit.arn === found.ARN &&
    !tags['techlong:foundation-owner']) && (!tags['techlong:foundation-owner'] || tags['techlong:foundation-owner'] === foundationOwner(target.scope)),
  'CONTROL_SECRET_OWNER_OR_PIN_CONFLICT')
  const versionId = currentSecretVersion(found)
  requireState(!explicit || explicit.versionId === versionId && explicit.role === role, 'CONTROL_SECRET_VERSION_MISMATCH')
  const kmsKeyArn = found.KmsKeyId && found.KmsKeyId !== 'alias/aws/secretsmanager' ? found.KmsKeyId : undefined
  const pin = { arn: found.ARN, versionId, role, jsonKey: explicit?.jsonKey ?? 'database_url', ...(kmsKeyArn && { kmsKeyArn }) }
  targetSecretPin(target.scope, pin, ['role'])
  requireState(!explicit || same(pin, explicit), 'CONTROL_SECRET_VERSION_MISMATCH')
  return { disposition: 'reuse', name: found.Name, ...pin, ownership: tagged ? 'exclusive' : 'explicit', creationApproval: tags['techlong:foundation-control-approval'] ?? null }
}

const pinOf = ({ arn, role, jsonKey, versionId, kmsKeyArn }) => ({ arn, role, jsonKey, versionId, ...(kmsKeyArn && { kmsKeyArn }) })

function webPolicy(target, entries, heldStripePins) {
  const { account, region } = target.scope
  const prospective = Object.values(entries).map(row => pinOf({ ...row,
    arn: row.arn ?? `arn:aws:secretsmanager:${region}:${account}:secret:${row.name}-000000` }))
  const existing = [...prospective, ...platformStripeAccessPins(target)]
  return foundationWebPolicy(target, existing, { id: target.rds.ca.pin.arn, versionId: target.rds.ca.pin.versionId,
    kmsKeyArn: target.rds.ca.pin.kmsKeyArn }, {}, heldStripePins)
}

function roleFacts(role) {
  const { policyTemplate, currentPolicy, policySha256, ...identity } = role
  return { identity, policySha256, currentPolicy }
}

async function roleRead(request, target, entries, heldStripePins) {
  const policy = webPolicy(target, entries, heldStripePins)
  const role = await createFoundationBase({ target, request, webPolicy: policy }).inspectWebExecutionRole()
  requireState(role.disposition === 'reuse', 'CONTROL_WEB_ROLE_REQUIRED')
  return { ...roleFacts(role), desired: policy.template, pins: policy.pins, observed: role }
}

async function backup(directory, evidence, name) {
  const file = join(directory, name)
  const bytes = await readFile(file).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!bytes) return
  const path = join(evidence, archiveName(name))
  const prior = await readFile(path).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!prior) {
    const handle = await open(path, 'wx', 0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
  }
}

export async function prepareFoundationControlMain(args) {
  const { directory, profile, offline, apply, approve } = argumentsFor(args)
  // Report all simultaneous material omissions before acquiring the local lock.
  await readSource(directory)
  const unlock = await lock(directory)
  let phase = '核对基础设施与部署回执'
  let journal = {}
  try {
    const saved = await optionalJson(join(directory, planFile))
    const previous = saved && validatePlan(saved)
    const existing = apply && validatePlan(previous)
    if (existing) requireState(!approve || approve === existing.approval, 'FOUNDATION_CONTROL_APPROVAL_MISMATCH')
    const materials = await readSource(directory, existing)
    const previousReadiness = await optionalJson(join(directory, 'control-readiness.json'))
    materials.stripeDrain = previousReadiness?.stripeDrain
    const { target, update, source, evidence, preparation } = materials
    const normalized = readPermanentTarget(update)
    const history = await preserveDeployment(directory, normalized)
    assertIncrementalTarget(history, update)
    const heldStripePins = normalized.stripe?.enabled === false
      ? (materials.currentPreparation.stripeExecutionPins ?? Object.values(normalized.firstOpen?.stripe ?? {}))
        .map(pin => targetSecretPin(normalized.scope, pin)) : []
    const engine = offline && resolve(offline)
    const adapterSha256 = engine && createHash('sha256').update(await readFile(engine)).digest('hex')
    const execution = engine ? { offline: adapterSha256 } : { profile }
    requireState(materials.foundation.execution === (engine ? 'offline:' + adapterSha256 : 'aws'), 'CONTROL_FOUNDATION_EXECUTION_SOURCE_MISMATCH')
    const fixture = engine && await import(pathToFileURL(engine).href)
    const transport = fixture && await fixture.createFoundationControlOfflineTransport?.({ directory, config: materials.originalConfig, scope: target.scope })
    requireState(!engine || typeof transport?.request === 'function', 'FOUNDATION_CONTROL_OFFLINE_ADAPTER_REQUIRED')
    const cli = !transport && createAwsRequest({ region: target.scope.region, profile })
    const safeRequest = transport?.request ?? ((service, operation, input, region) => service === 'secretsmanager' && operation === 'create-secret' ?
      createPrivateControlSecret({ profile, scope: target.scope, identity: materials.foundation.identity, input }) : cli(service, operation, input, region))
    const request = guardedAwsRequest(safeRequest, { identity: target.scope.principalArn, pause: transport?.sleep })
    const identity = boundIdentity(target.scope, await readAwsIdentity(request))
    requireState(same(identity, materials.foundation.identity), 'CONTROL_FOUNDATION_EXECUTION_IDENTITY_MISMATCH')
    if (existing) requireState(same(existing.execution, execution) && same(existing.source, source) && same(existing.identity, identity), 'FOUNDATION_CONTROL_PLAN_CHANGED')
    const priorReceipt = await optionalJson(join(directory, receiptFile))
    if (existing && history) requireState(existing.historyVersion === history.manifest.version, 'DEPLOYMENT_HISTORY_APPROVAL_CHANGED')
    if (priorReceipt) requireState(priorReceipt.schema === controlPreparationSchema && same(priorReceipt.scope, target.scope) &&
      same(priorReceipt.stackIds, source.stackIds) && priorReceipt.source?.approval === source.approval &&
      priorReceipt.rds?.resourceId === materials.environment.rds.resourceId && digest.test(priorReceipt.acceptanceNonce) &&
      materials.raw.control && priorReceipt.loginsSha256 === hash(materials.raw.control.logins), 'CONTROL_PREPARATION_RECEIPT_MISMATCH')
    const journalPath = existing && join(directory, `foundation-control.${existing.approval}.journal.json`)
    if (existing) journal = await optionalJson(journalPath) ?? {}
    if (!apply && previous && priorReceipt?.approval !== previous.approval) {
      const pending = await optionalJson(join(directory, `foundation-control.${previous.approval}.journal.json`))
      if (pending && Object.keys(pending).length) return { outcome: 'FOUNDATION_CONTROL_RESUME_REQUIRED', approval: previous.approval, plan: previous, progress: pending,
        next: command(directory, profile, true) }
    }
    const live = await liveFoundation(request, materials, transport, history)
    const databaseInitialized = Boolean(previousReadiness && await bindControlReceipt({ receipt: previousReadiness, scope: target.scope,
      environment: live.environment, control: materials.raw.control, target: normalized, requirePaymentReadiness: false }))
    const databaseStatus = { databaseConnectivity: 'NOT_CHECKED', databaseInitialized,
      databaseInitializationStatus: databaseInitialized ? 'PREVIOUS_RECEIPT_VERIFIED' : 'PENDING' }
    const roles = { ...controlLoginRoles, ...(target.firstOpen && { reader: 'techlong_saas_first_open_reader', writer: 'techlong_saas_first_open_writer' }) }
    phase = '发现控制库运行身份、Secret 和 Web 执行权限'
    const reads = await Promise.allSettled(Object.entries(roles).map(async ([key, role]) => [key,
      await discoverLogin(request, normalized, materials.raw, live.environment.rds.resourceId, key, role, existing?.resources[key])]))
    const issues = reads.flatMap((row, index) => row.status === 'rejected' ? [{ field: `control.logins.${Object.keys(roles)[index]}`, ...describePlatformError(row.reason) }] : [])
    const resources = Object.fromEntries(reads.filter(row => row.status === 'fulfilled').map(row => row.value))
    const inspected = !issues.length && await roleRead(request, normalized, resources, heldStripePins)
    if (issues.length) throw Object.assign(Error('FOUNDATION_CONTROL_DISCOVERY_BLOCKED'), { issues })
    if (history || previousReadiness) requireState(Object.values(resources).every(row => row.disposition === 'reuse'),
      'DEPLOYMENT_INCREMENTAL_CONTROL_REQUIRES_EXISTING_LOGINS')
    const originalRole = preparation.foundationResources?.webExecutionRole
    requireState(originalRole?.roleId === inspected.identity.roleId && originalRole.id === inspected.identity.id &&
      originalRole.trustSha256 === inspected.identity.trustSha256 && (!originalRole.boundary ||
        originalRole.boundary.id === inspected.identity.boundary?.id && same(originalRole.boundary.document, inspected.identity.boundary.document)), 'CONTROL_WEB_ROLE_BINDING_CHANGED')
    const exclusive = inspected.identity.ownership === 'exclusive' && originalRole.ownership === 'exclusive' &&
      inspected.identity.creationApproval === originalRole.creationApproval
    if (exclusive && !existing) requireState(inspected.policySha256 === materials.currentPreparation.foundationResources?.webExecutionRole?.policySha256,
      'CONTROL_WEB_ROLE_POLICY_CHANGED')
    const requiresPolicy = !same(inspected.currentPolicy, inspected.desired)
    if (!exclusive) {
      requireState(Object.values(resources).every(row => row.disposition === 'reuse'), 'CONTROL_SHARED_WEB_ROLE_NEW_SECRET_PERMISSION_REQUIRED')
      await checkTargetWebRole(request, normalized, inspected.pins, null)
    }
    if (!apply) {
      const body = { schema, source, identity, execution, scope: target.scope, ...(history && { historyVersion: history.manifest.version }),
        ...(live.runningStripe && { runningStripe: live.runningStripe }),
        rds: { ...live.environment.rds, database: 'techlong_control',
        kmsKeyArn: live.environment.rdsEncryptionKeyArn }, master: live.master, resources, role: { identity: inspected.identity, policySha256: inspected.policySha256,
        action: exclusive && requiresPolicy ? 'update' : 'reuse', candidate: inspected.desired },
        acceptanceNonce: priorReceipt?.acceptanceNonce ?? randomBytes(32).toString('hex'),
        estimatedNewMonthlyBase: Number((Object.values(resources).filter(row => row.disposition === 'create').length * 0.4).toFixed(2)) }
      const plan = { ...body, approval: hash(body) }
      if (history && !same(previous, plan)) await archiveDeploymentMaterial(directory, join(directory, planFile))
      await replaceJson(join(directory, planFile), plan)
      return { outcome: 'FOUNDATION_CONTROL_PLAN', ...plan, ...databaseStatus,
        message: '基础设施已独立回读。新增 Secret 按 USD 0.40/月计，API 请求另计。', next: command(directory, profile, true) }
    }
    requireState(same(existing.rds, { ...live.environment.rds, database: 'techlong_control', kmsKeyArn: live.environment.rdsEncryptionKeyArn }) &&
      same(existing.master, live.master) && same(existing.role.identity, inspected.identity) &&
      same(existing.runningStripe ?? null, live.runningStripe), 'FOUNDATION_CONTROL_PLAN_CHANGED')
    const approvedEntries = existing.resources
    requireState(same(Object.keys(approvedEntries).sort(), Object.keys(resources).sort()) &&
      same(existing.role.candidate, webPolicy(normalized, approvedEntries, heldStripePins).template), 'FOUNDATION_CONTROL_PLAN_CHANGED')
    for (const [key, row] of Object.entries(resources)) {
      const planned = approvedEntries[key]
      requireState(planned.role === row.role && planned.jsonKey === row.jsonKey && planned.versionId === row.versionId &&
        (planned.disposition === 'reuse' ? same(planned, row) : row.disposition === 'create' && planned.name === row.name ||
          row.disposition === 'reuse' && row.name === planned.name && row.creationApproval === existing.approval && Boolean(journal[key])), 'CONTROL_SECRET_PLAN_CHANGED')
    }
    const currentExpected = webPolicy(normalized, resources, heldStripePins).template
    requireState(inspected.policySha256 === existing.role.policySha256 || Boolean(journal.webRole) && same(inspected.currentPolicy, currentExpected), 'CONTROL_WEB_ROLE_POLICY_CHANGED')
    // Validate the exact fixed CA before any approved mutation.
    await readControlCa(request, normalized)
    for (const row of Object.values(resources)) if (row.disposition === 'reuse') {
      await readControlLogin(request, target.scope, { host: live.environment.rds.host, database: 'techlong_control' }, pinOf(row))
    }
    phase = '准备并独立回读数据库运行身份 Secret'
    await mkdir(evidence, { recursive: true })
    for (const name of ['target.json', 'deploy.json', 'deploy-control.json', 'foundation-prepare.receipt.json', 'foundation.plan.json', 'foundation-prepare.plan.json'])
      await backup(directory, evidence, name)
    const save = async (key, value) => { journal[key] = value; await replaceJson(journalPath, journal) }
    const recheckIdentity = async () => {
      requireState(same(identity, boundIdentity(target.scope, await readAwsIdentity(request))), 'CONTROL_FOUNDATION_EXECUTION_IDENTITY_MISMATCH')
      const prior = await readRunningStripe(request, await readPlatformStripeRelease(request, normalized), history)
      requireState(same(live.runningStripe, prior), 'STRIPE_RUNNING_APPROVAL_CHANGED')
      requireStripeTransition(prior, normalized, { receipt: materials.stripeDrain, now: transport?.now })
    }
    let created = 0
    const logins = {}
    for (const [key, planned] of Object.entries(approvedEntries)) {
      let row = resources[key]
      if (row.disposition === 'create') {
        requireState(!journal[key] || journal[key].status === 'rejected', 'CONTROL_SECRET_CREATE_UNCONFIRMED')
        await recheckIdentity()
        await save(key, { status: 'attempted', name: planned.name, versionId: planned.versionId })
        created++
        const password = randomBytes(36).toString('base64url')
        try {
          await request('secretsmanager', 'create-secret', { Name: planned.name, ClientRequestToken: planned.versionId,
            Description: `Techlong control database ${key} for ${live.environment.rds.resourceId}`,
            SecretString: JSON.stringify({ database_url: controlUrl(live.environment.rds.host, planned.role, password) }),
            Tags: Object.entries(secretTags(target, live.environment.rds.resourceId, key, existing.approval)).map(([Key, Value]) => ({ Key, Value })) })
        } catch (error) {
          if (error.preMutation || rejectedAwsWrite(error) || ['ExpiredToken', 'ExpiredTokenException', 'InvalidClientTokenId', 'AWS_LOGIN_REQUIRED'].includes(error.providerCode)) {
            await save(key, { ...journal[key], status: 'rejected' })
            throw error
          }
        }
        row = await discoverLogin(request, normalized, materials.raw, live.environment.rds.resourceId, key, planned.role, planned)
        requireState(row.disposition === 'reuse' && row.creationApproval === existing.approval && row.versionId === planned.versionId && row.name === planned.name,
          'CONTROL_SECRET_CREATE_UNCONFIRMED')
      }
      logins[key] = pinOf(row)
      await readControlLogin(request, target.scope, { host: live.environment.rds.host, database: 'techlong_control' }, logins[key])
      if (planned.disposition === 'create') await save(key, { status: 'verified', arn: row.arn, versionId: row.versionId })
    }
    phase = '补齐并验证 Web 执行角色的固定版本权限'
    const pins = Object.fromEntries(Object.entries(logins).map(([k, v]) => [k, { ...v, disposition: 'reuse' }]))
    const policy = webPolicy(normalized, pins, heldStripePins)
    let role = await roleRead(request, normalized, pins, heldStripePins)
    requireState(same(role.identity, existing.role.identity) && (role.policySha256 === existing.role.policySha256 ||
      journal.webRole && same(role.currentPolicy, policy.template)), 'CONTROL_WEB_ROLE_POLICY_CHANGED')
    let policyWrites = 0
    if (exclusive && !same(role.currentPolicy, policy.template)) {
      requireState(existing.role.action === 'update' && (!journal.webRole || journal.webRole.status === 'rejected'), 'CONTROL_WEB_POLICY_WRITE_UNCONFIRMED')
      requireState(JSON.stringify(policy.template).length <= 10240, 'CONTROL_WEB_POLICY_SIZE')
      await recheckIdentity()
      await save('webRole', { status: 'attempted', policySha256: hash(policy.template) })
      policyWrites++
      try { await request('iam', 'put-role-policy', { RoleName: role.identity.name, PolicyName: policyName, PolicyDocument: JSON.stringify(policy.template) }) }
      catch (error) { if (rejectedAwsWrite(error)) { await save('webRole', { ...journal.webRole, status: 'rejected' }); throw error } }
      role = await roleRead(request, normalized, pins, heldStripePins)
      requireState(same(role.identity, existing.role.identity) && same(role.currentPolicy, policy.template), 'CONTROL_WEB_POLICY_WRITE_UNCONFIRMED')
    }
    await checkTargetWebRole(request, normalized, policy.pins, null)
    if (journal.webRole) await save('webRole', { status: 'verified', policySha256: hash(policy.template) })
    phase = '原子回填目标与控制库部署配置'
    const updated = { ...update, control: { host: live.environment.rds.host, database: 'techlong_control', logins } }
    const readyTarget = readPermanentTarget(updated)
    targetReleaseInputs(updated, readyTarget)
    const updatedPreparation = structuredClone(materials.currentPreparation)
    updatedPreparation.targetSha256 = createHash('sha256').update(JSON.stringify(updated, null, 2) + '\n').digest('hex')
    if (exclusive) updatedPreparation.foundationResources.webExecutionRole = { ...originalRole, ...role.observed, origin: originalRole.origin }
    const binding = { schema: controlPreparationSchema, scope: target.scope, approval: existing.approval, source, stackIds: source.stackIds,
      rds: existing.rds, master: live.master, loginsSha256: hash(logins), acceptanceNonce: existing.acceptanceNonce }
    const config = { ...buildPermanentFoundationConfig({ target: updated, foundationPreparation: updatedPreparation }), controlPreparation: binding }
    const receipt = { ...binding, logins, role: { arn: role.identity.id, roleId: role.identity.roleId, boundaryArn: role.identity.boundary?.arn,
      policySha256: role.policySha256 }, configSha256: hash(config), targetSha256: hash(updated), ...databaseStatus }
    const expectedConfig = await optionalJson(join(directory, 'deploy-control.json'))
    const originalControl = await optionalJson(join(evidence, archiveName('deploy-control.json')))
    requireState(!expectedConfig || same(expectedConfig, originalControl) || same(expectedConfig, config) ||
      priorReceipt?.configSha256 === hash(expectedConfig), 'CONTROL_OUTPUT_CONFIG_CHANGED')
    const generated = { 'target.json': updated, 'deploy.json': config, 'deploy-control.json': config, 'foundation-prepare.receipt.json': updatedPreparation }
    generated[receiptFile] = receipt
    const localWrites = []
    for (const [name, next] of Object.entries(generated)) {
      const before = await optionalJson(join(directory, name))
      const old = await optionalJson(join(evidence, archiveName(name)))
      requireState(!before || same(before, old) || same(before, next) || (name === 'target.json' && (priorReceipt?.targetSha256 === hash(before) || same(before, materials.raw))) ||
        (['deploy.json','deploy-control.json'].includes(name) && priorReceipt?.configSha256 === hash(before)) ||
        (name === 'deploy.json' && same(before, materials.currentConfig)) ||
        (name === 'foundation-prepare.receipt.json' && same(before, materials.currentPreparation)) ||
        (name === receiptFile && same(before, priorReceipt)), 'CONTROL_LOCAL_MATERIAL_CHANGED')
      if (!same(before, next)) localWrites.push([name, next])
    }
    for (const [name, next] of localWrites) {
      if (history) await archiveDeploymentMaterial(directory, join(directory, name))
      await replaceJson(join(directory, name), next)
    }
    return { ok: true, outcome: created || policyWrites ? 'FOUNDATION_CONTROL_READY' : 'FOUNDATION_CONTROL_ALREADY_READY', approval: existing.approval,
      stageCompleted: true, deploymentCompleted: false, awsConfigurationReady: true, ...databaseStatus,
      createdSecrets: created, policyWrites, estimatedNewMonthlyBase: Number((created * 0.4).toFixed(2)), receipt: join(directory, receiptFile),
      config: join(directory, 'deploy-control.json'), next: controlCommand(directory, profile), message: '控制面配置已就绪。下一步从已有 VPC 私网来源预览并初始化控制库。' }
  } catch (error) { error.phase = phase; error.progress = journal; throw error }
  finally { await unlock() }
}

const command = (directory, profile, apply = false) => `npm.cmd run foundation:control -- "${directory}" --profile ${profile ?? '<原Profile>'}${apply ? ' --apply' : ''}`
const controlCommand = (directory, profile) => `node --experimental-strip-types .\\ops\\platform-hosting-deploy-v1\\prepare-platform-control.mjs plan --config "${join(directory, 'deploy-control.json')}" --profile ${profile ?? '<原Profile>'} --out "${join(directory, 'control.plan.json')}"`

if (isEntryPoint(import.meta.url)) {
  try { console.log(JSON.stringify(await prepareFoundationControlMain(process.argv.slice(2)), null, 2)) }
  catch (error) {
    console.error(JSON.stringify({ outcome: 'FOUNDATION_CONTROL_STOPPED', ...describePlatformError(error), step: error.phase,
      completedOperations: error.progress, databaseInitialized: false }, null, 2))
    process.exitCode = 2
  }
}
