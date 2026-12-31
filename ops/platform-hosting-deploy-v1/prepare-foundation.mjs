import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { createFoundationPrepareCloud } from './foundation-prepare-cloud.mjs'
import { planInitialNetwork } from './foundation-network-plan.mjs'
import { bootstrapDnsZone, bootstrapPrincipal, createBootstrapTarget, hasLegacySharedRole, historicalBootstrapTarget, isProvisionalBootstrap, mergeBootstrapDefaults, needsBootstrapDefaults,
  validateBootstrapInputs } from './foundation-bootstrap-target.mjs'
import { discoverFoundationIdentity } from './foundation-bootstrap-discovery.mjs'
import { createFoundationBase, foundationBaseKeys, foundationWebPolicy } from './foundation-bootstrap-resources.mjs'
import { checkFoundationPreparationReceipt, foundationOwner, foundationPreparationReceipt,
  foundationPreparationSchema } from './foundation-prepare-receipt.mjs'
import { boundIdentity, createAwsRequest, errorCode, guardedAwsRequest, isEntryPoint, readAwsIdentity, rejectedAwsWrite, requireState, writeNew } from './permanent-cli.mjs'
import { platformStripeAccessPins, platformStripeSettings, readPermanentTarget, targetOwnsStack, targetReleaseInputs, targetSecretPin, validateFoundationPrepareTarget, validatePreparedNetwork } from './permanent-target.mjs'
import { applyStripePreparation, compareStripePreparation, prepareStripeWrites, readPlatformStripeRelease, readRunningStripe,
  readStripePreparation, requireStripeTransition, restoreRunningStripePins, verifyRunningStripePin } from './platform-stripe-preparation.mjs'
import { createPrivateControlSecret } from './control-preparation-runtime.mjs'
import { stripeBillingDigest } from './permanent-purchase.mjs'
import { archiveDeploymentMaterial, assertIncrementalTarget, preserveDeployment } from './deployment-history.mjs'

const planSchema = 'techlong/platform-foundation-prepare-plan/v9'
const historicalPlanSchemas = [1, 2, 3, 4, 5, 6, 7, 8].map(version => `techlong/platform-foundation-prepare-plan/v${version}`)
const creationSteps = { vpc: 'vpc-create', internetGateway: 'internet-gateway-create', hostedZone: 'create-hosted-zone',
  certificate: 'request-certificate', rdsCa: 'create-rds-ca-secret' }
const fields = Object.keys(creationSteps)
const planFile = 'foundation-prepare.plan.json'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function json(bytes, field) {
  try {
    return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw Object.assign(Error('FOUNDATION_PREPARE_INVALID_JSON'), { issues: [{ field, reason: 'Expected valid JSON.',
      fix: 'Check commas, quotes and object structure in this materials file.' }] })
  }
}
const readOptional = file => readFile(file).catch(error => {
  if (error.code !== 'ENOENT') throw error
})
const readJson = async file => {
  const bytes = await readOptional(file)
  return bytes && json(bytes, file)
}
const same = (a, b) => a === b || (a !== undefined && b !== undefined && hash(a) === hash(b))
const addressPlan = ({ vpcCidr, zones, publicSubnets, databaseSubnets, reservedCidrs }) =>
  ({ vpcCidr, zones, publicSubnets, databaseSubnets, ...(reservedCidrs !== undefined && { reservedCidrs }) })

export async function replace(file, bytes) {
  const temporary = file + '.' + randomUUID() + '.tmp'
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

export const replaceJson = (file, value) => replace(file, JSON.stringify(value, null, 2) + '\n')

export async function lock(directory) {
  const file = join(directory, 'foundation-prepare.lock')
  const data = { pid: process.pid, token: randomUUID() }
  try {
    await writeNew(file, data)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const prior = await readJson(file)
    requireState(Number.isSafeInteger(prior?.pid) && prior.pid > 0, 'FOUNDATION_PREPARE_LOCK_UNRESOLVED')
    try {
      process.kill(prior.pid, 0)
      throw Error('FOUNDATION_PREPARE_ALREADY_RUNNING')
    } catch (probe) {
      if (probe.code !== 'ESRCH') throw probe
    }
    // Only one process may reclaim the same abandoned lock.
    const claim = file + '.recovery-' + prior.token
    requireState(/^[a-f0-9-]{36}$/.test(prior.token ?? ''), 'FOUNDATION_PREPARE_LOCK_UNRESOLVED')
    await writeNew(claim, data)
    try {
      requireState((await readJson(file))?.token === prior.token, 'FOUNDATION_PREPARE_ALREADY_RUNNING')
      await unlink(file)
      await writeNew(file, data)
    } finally {
      await unlink(claim)
    }
  }
  return async () => {
    if ((await readJson(file))?.token === data.token) await unlink(file)
  }
}

function flags(args) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true,
    options: { apply: { type: 'boolean' }, profile: { type: 'string' }, approve: { type: 'string' },
      region: { type: 'string' }, domain: { type: 'string' }, 'tenant-domain': { type: 'string' },
      'offline-adapter': { type: 'string' }, 'rotate-stripe-api': { type: 'boolean' }, 'rotate-stripe-webhook': { type: 'boolean' },
      'drain-stripe': { type: 'boolean' } } })
  const offline = values['offline-adapter']
  requireState(positionals.length === 1 && tokens.filter(token => token.kind === 'option').length === Object.keys(values).length &&
    Boolean(values.profile) !== Boolean(offline) && (!values.approve || (values.apply && /^[a-f0-9]{64}$/.test(values.approve))),
  'FOUNDATION_PREPARE_ARGUMENTS')
  const bootstrap = { region: values.region, domain: values.domain, tenantDomain: values['tenant-domain'] }
  requireState(!(values['rotate-stripe-api'] && values['rotate-stripe-webhook']), 'STRIPE_ROTATE_ONE_KEY_AT_A_TIME')
  requireState(!values['drain-stripe'] || !values['rotate-stripe-api'] && !values['rotate-stripe-webhook'], 'STRIPE_DRAIN_SEPARATE_PLAN_REQUIRED')
  requireState(Object.values(bootstrap).every(value => value === undefined) || Object.values(bootstrap).every(Boolean), 'FOUNDATION_BOOTSTRAP_ARGUMENTS')
  return { directory: resolve(positionals[0]), profile: values.profile, offline, apply: values.apply, approve: values.approve,
    bootstrap: bootstrap.region ? bootstrap : undefined,
    drainStripe: Boolean(values['drain-stripe']),
    rotate: values['rotate-stripe-api'] ? 'secretKey' : values['rotate-stripe-webhook'] ? 'webhookSecret' : undefined }
}

function verifiedPlan(plan, allowLegacy = false) {
  const { approval, ...body } = plan ?? {}
  requireState((body.schema === planSchema || allowLegacy && historicalPlanSchemas.includes(body.schema)) && approval === hash(body),
    'FOUNDATION_PREPARE_PLAN_REQUIRED')
  return plan
}

function checkReviews(approved, observed, journal, approval, selected = fields) {
  for (const field of selected) {
    const prior = approved[field], fresh = observed[field]
    requireState(prior && fresh && (fresh.disposition === 'create' || typeof fresh.id === 'string'),
      'FOUNDATION_PREPARE_DISCOVERY_INCOMPLETE')
    const code = 'FOUNDATION_PREPARE_PLAN_CHANGED_' + field
    const network = field === 'vpc' || field === 'internetGateway'
    if (prior.disposition === 'create') {
      requireState(fresh.disposition === 'create' || (fresh.ownership === 'exclusive' &&
        ['attempted', 'acknowledged'].includes(journal[creationSteps[field]]?.status) &&
        (!network || fresh.creationApproval === approval)), code)
    } else {
      requireState(prior.id === fresh.id && prior.ownership === fresh.ownership, code)
    }
    for (const pin of ['versionId', 'sha256', 'caSha256', 'cidr', 'vpcId', 'applicationRouteTableId',
      ...(prior.disposition === 'create' ? [] : ['creationApproval']), ...(fresh.disposition === 'create' ? ['source'] : [])]) {
      requireState(prior[pin] == null || same(prior[pin], fresh[pin]), code)
    }
    if (network) requireState(same(prior.stalePin, fresh.stalePin) &&
      (prior.dnsSupport !== true || fresh.dnsSupport === true) && (prior.dnsHostnames !== true || fresh.dnsHostnames === true) &&
      (prior.attached !== true || fresh.attached === true), code)
  }
}

function finalPins(raw, plannedNetwork, entries) {
  const target = structuredClone(raw)
  target.network = { ...plannedNetwork, vpcId: entries.vpc.id, vpcCidr: entries.vpc.cidr, internetGatewayId: entries.internetGateway.id }
  Object.assign(target.edge, { hostedZoneId: entries.hostedZone.id, zoneName: entries.hostedZone.name, certificateArn: entries.certificate.id })
  target.rds.ca.sha256 = entries.rdsCa.sha256
  Object.assign(target.rds.ca.pin, { arn: entries.rdsCa.id, versionId: entries.rdsCa.versionId, jsonKey: entries.rdsCa.jsonKey,
    ...(entries.rdsCa.kmsKeyArn && { kmsKeyArn: entries.rdsCa.kmsKeyArn }) })
  return target
}

function evidence(resources, journal, priorReceipt) {
  return Object.fromEntries(fields.map(field => {
    const { id, ownership, versionId, sha256, cidr, vpcId, creationApproval } = resources[field]
    const prior = priorReceipt?.resources?.[field]
    const created = ['attempted', 'acknowledged'].includes(journal[creationSteps[field]]?.status) ||
      (prior?.id === id && prior.origin === 'created' && prior.creationApproval === creationApproval)
    const records = journal['create-acm-validation-records']?.createdValidationRecords ??
      (prior?.id === id ? prior.createdValidationRecords : undefined)
    return [field, { id, ownership, origin: created ? 'created' : 'reused',
      ...(field === 'vpc' && { cidr }), ...(field === 'internetGateway' && { vpcId }),
      ...(creationApproval && { creationApproval }),
      ...(field === 'certificate' && records && { records, createdValidationRecords: records }),
      ...(field === 'rdsCa' && { versionId, sha256 }) }]
  }))
}

function priced(resources, base) {
  const fixedFee = (name, cost) => ({ create: cost, reuse: 0 })[resources[name]?.disposition] ?? null
  const zone = fixedFee('hostedZone', 0.5), ca = fixedFee('rdsCa', 0.4)
  const kms = base ? ({ default: 0, reuse: 0 })[base.kms?.disposition] ?? null : 0
  const existingFixedMonthlyBase = (resources.hostedZone?.disposition === 'reuse' ? 0.5 : 0) +
    (resources.rdsCa?.disposition === 'reuse' ? 0.4 : 0) + (base?.kms?.keyManager === 'CUSTOMER' ? 1 : 0)
  return { currency: 'USD', estimatedNewMonthlyBase: zone === null || ca === null || kms === null ? null : Number((zone + ca + kms).toFixed(2)),
    existingFixedMonthlyBase: zone === null || ca === null || kms === null ? null : Number(existingFixedMonthlyBase.toFixed(2)),
    items: [
      { item: 'VPC and Internet Gateway', perMonth: 0, assumption: 'Internet data transfer and any public IPv4 addresses billed separately' },
      { item: 'Route 53 public hosted zone', perMonth: zone, existingPerMonth: zone === null ? null : resources.hostedZone.disposition === 'reuse' ? 0.5 : 0,
        assumption: 'first 25 hosted zones; DNS requests and registration extra' },
      { item: 'ACM public non-exportable certificate for ALB', perMonth: 0 },
      { item: 'RDS CA Secrets Manager secret', perMonth: ca, existingPerMonth: ca === null ? null : resources.rdsCa.disposition === 'reuse' ? 0.4 : 0,
        assumption: 'API requests and applicable KMS charges extra' },
      ...(base ? [{ item: base.kms?.keyManager === 'CUSTOMER' ? 'Explicit existing customer managed RDS key' : 'AWS managed RDS key', perMonth: kms,
        existingPerMonth: base.kms?.keyManager === 'CUSTOMER' ? 1 : 0, assumption: 'KMS API usage extra' },
        { item: 'DynamoDB on-demand and private ECR repository', perMonth: 0, assumption: 'Request, storage and transfer charges apply' }] : []),
    ] }
}

function chineseSummary(result, args) {
  const states = { create: '待创建', reuse: '复用', default: 'RDS 原生默认加密', blocked: '受阻' }
  const all = { ...(result.resources ?? {}), ...(result.baseResources ?? result.foundationResources ?? {}) }
  const resources = Object.entries(all).map(([resource, row]) => ({ 资源: resource,
    状态: states[row.disposition] ?? row.origin ?? '已回读', 引用: row.id ?? row.arn ?? row.name ?? row.alias ?? null,
    ...(row.stalePin && { 失效引用: row.stalePin }), ...(row.ownership && { 归属: row.ownership }) }))
  return { 目标账号: result.account ?? result.identity?.account, 执行身份: result.identity?.principalArn,
    区域: result.region, 平台域名: result.domain, 租户域名后缀: result.tenantDomain,
    网络规划: result.network, 资源: resources, 权限差异: Object.entries(result.baseResources ?? {}).filter(([key]) => key.endsWith('Role'))
      .map(([key, row]) => ({ 角色: key, 状态: states[row.disposition], 信任方式: row.trustMode, 权限边界: row.boundary?.arn,
        运行策略: row.policyTemplate })),
    新增固定月费USD: result.costs?.estimatedNewMonthlyBase, 既有资源固定月费基准USD: result.costs?.existingFixedMonthlyBase,
    ...(result.stripe && { 平台Stripe: result.stripe }),
    人工事项: result.manual ?? [], 阻塞: result.issues ?? [],
    计划摘要: result.approval, ...(result.outcome === 'FOUNDATION_PREPARE_PLAN' && !result.issues?.length && { 执行命令: [
      'npm.cmd', 'run', 'foundation:prepare', '--', args[0], ...(args.includes('--profile') ? ['--profile', args[args.indexOf('--profile') + 1]] : []),
      ...args.filter(value => ['--rotate-stripe-api', '--rotate-stripe-webhook', '--drain-stripe'].includes(value)), '--apply', '--approve', result.approval,
    ].map(value => /\s/.test(value) ? JSON.stringify(value) : value).join(' ') }) }
}

export async function prepareFoundationMain(args) {
  if (args.length === 1 && args[0] === '--help') return { usage: [
    'npm.cmd run foundation:prepare -- <materials-directory> --profile <profile> --region <region> --domain <platform-domain> --tenant-domain <tenant-domain>',
    'npm.cmd run foundation:prepare -- <materials-directory> --profile <profile>',
    'npm.cmd run foundation:prepare -- <materials-directory> --profile <profile> --apply [--approve <sha256>]',
    'Add one of --rotate-stripe-api, --rotate-stripe-webhook or --drain-stripe to both preview and apply.',
  ], defaultAction: 'preview', offlineSource: '--offline-adapter <module>' }
  const { directory, profile, offline, apply, approve, bootstrap, rotate, drainStripe } = flags(args)
  await mkdir(directory, { recursive: true })
  const unlock = await lock(directory)
  let phase = '读取目标配置与执行身份', progress = {}
  try {
    const targetPath = join(directory, 'target.json')
    const bytes = await readOptional(targetPath), targetSha256 = bytes ? sha(bytes) : null
    const path = join(directory, planFile)
    const savedPlan = await readJson(path)
    const previous = savedPlan && verifiedPlan(savedPlan, !apply)
    const existing = apply && verifiedPlan(previous)
    const engine = offline ? resolve(offline) : undefined
    const execution = engine ? { adapter: sha(await readFile(engine)) } : { profile }
    const fixture = engine && await import(pathToFileURL(engine).href)
    const factory = fixture && fixture.createFoundationPrepareOfflineTransport
    requireState(!engine || typeof factory === 'function', 'FOUNDATION_PREPARE_OFFLINE_ADAPTER_REQUIRED')
    const originalRaw = bytes && json(bytes, 'target.json')
    const historicalPath = hasLegacySharedRole(originalRaw) ? 'target.json' : !originalRaw?.environment || isProvisionalBootstrap(originalRaw) ?
      'delete/target.json' : null
    const historicalBytes = historicalPath === 'target.json' ? bytes : historicalPath && await readOptional(join(directory, historicalPath))
    const historicalRaw = historicalBytes && json(historicalBytes, historicalPath)
    const historicalBinding = historicalBytes ? { path: historicalPath, sha256: sha(historicalBytes) } : null
    let raw = originalRaw
    let bootstrapTarget
    let runtimeRoleSelection = previous?.schema === planSchema && previous.targetSha256 === targetSha256 ?
      previous.runtimeRoleSelection : undefined
    const bootstrapRequest = async inputs => {
      const rawRequest = engine ? await fixture.createFoundationBootstrapIdentityRequest?.({ directory, inputs }) :
        createAwsRequest({ profile, region: inputs.region })
      requireState(typeof rawRequest === 'function', 'FOUNDATION_BOOTSTRAP_OFFLINE_IDENTITY_REQUIRED')
      requireState(!engine || typeof rawRequest.resolveNs === 'function', 'FOUNDATION_BOOTSTRAP_OFFLINE_DNS_REQUIRED')
      const request = guardedAwsRequest(rawRequest)
      request.resolveNs = rawRequest.resolveNs
      const principal = await bootstrapPrincipal(await readAwsIdentity(request), request)
      return { request, principal }
    }
    if (needsBootstrapDefaults(raw)) {
      if (previous?.schema === planSchema && previous.bootstrapTarget && previous.targetSha256 === targetSha256 && (apply || !bootstrap)) {
        requireState(same(previous.execution, execution), 'FOUNDATION_PREPARE_APPROVAL_MISMATCH')
        requireState(same(previous.historicalBinding ?? null, historicalBinding), 'FOUNDATION_PREPARE_HISTORICAL_BINDING_CHANGED')
        raw = structuredClone(previous.bootstrapTarget)
        if (!originalRaw?.environment || isProvisionalBootstrap(originalRaw) || hasLegacySharedRole(originalRaw)) {
          const inputs = { region: raw.region, domain: raw.edge.domain, tenantDomain: raw.edge.tenantDomain }
          const { request, principal } = await bootstrapRequest(inputs)
          requireState(principal.account === raw.account && principal.principalArn === raw.principalArn &&
            (!raw.principalId || raw.principalId === principal.principalId), 'FOUNDATION_BOOTSTRAP_IDENTITY_MISMATCH')
          const zone = await bootstrapDnsZone(inputs, request, engine ? request.resolveNs : undefined)
          const history = historicalRaw && historicalBootstrapTarget(historicalRaw, inputs, principal)
          const observed = await discoverFoundationIdentity(inputs, principal, zone, request, history, runtimeRoleSelection)
          const initial = createBootstrapTarget(inputs, principal, zone.name)
          const reviewedTableCreation = raw.coordinationTableId === null && previous.baseResources?.coordination?.disposition === 'create' &&
            observed?.names.coordination === (raw.names?.coordination ?? `${raw.prefix}-operations`)
          requireState(observed ? observed.environment === raw.environment && observed.prefix === raw.prefix &&
            observed.names.platform === (raw.names?.platform ?? `${raw.prefix}-platform`) &&
            (!observed.names.cell || observed.names.cell === (raw.names?.cell ?? `${raw.prefix}-cell`)) &&
            (!observed.coordinationTableId || observed.coordinationTableId === raw.coordinationTableId || reviewedTableCreation) &&
            (!observed.repository || observed.repository === raw.repository) &&
            Object.entries(observed.roles ?? {}).every(([key, arn]) => raw.roles[key] === arn ||
              key === 'webExecution' && runtimeRoleSelection?.from === arn && raw.roles[key] === runtimeRoleSelection.to) &&
            (!observed.stackIds || same(observed.stackIds, raw.stackIds)) : raw.environment === initial.environment && raw.mode === 'install',
          'FOUNDATION_BOOTSTRAP_ENVIRONMENT_CHANGED')
        }
      } else {
        const inputTarget = raw ?? historicalRaw
        const inputs = bootstrap ?? (inputTarget && { region: inputTarget.region, domain: inputTarget.edge?.domain, tenantDomain: inputTarget.edge?.tenantDomain })
        requireState(inputs && !apply, 'FOUNDATION_BOOTSTRAP_ARGUMENTS_REQUIRED')
        validateBootstrapInputs(inputs)
        requireState(!raw?.region || raw.region === inputs.region, 'FOUNDATION_BOOTSTRAP_INPUT_CHANGED')
        requireState(!raw?.edge?.domain || raw.edge.domain === inputs.domain, 'FOUNDATION_BOOTSTRAP_INPUT_CHANGED')
        requireState(!raw?.edge?.tenantDomain || raw.edge.tenantDomain === inputs.tenantDomain, 'FOUNDATION_BOOTSTRAP_INPUT_CHANGED')
        const { request: identityRequest, principal } = await bootstrapRequest(inputs)
        requireState((!raw?.account || raw.account === principal.account) && (!raw?.principalArn || raw.principalArn === principal.principalArn) &&
          (!raw?.principalId || raw.principalId === principal.principalId), 'FOUNDATION_BOOTSTRAP_IDENTITY_MISMATCH')
        const provisional = isProvisionalBootstrap(raw)
        const history = historicalRaw && historicalBootstrapTarget(historicalRaw, inputs, principal)
        const zone = raw?.edge?.zoneName && !provisional && !history ? { name: raw.edge.zoneName } : await bootstrapDnsZone(inputs, identityRequest,
          engine ? identityRequest.resolveNs : undefined)
        const discovered = !raw?.environment || provisional || history ? await discoverFoundationIdentity(inputs, principal, zone, identityRequest, history) : null
        const initial = createBootstrapTarget(inputs, principal, zone.name)
        if (zone.id) initial.edge.hostedZoneId = zone.id
        const recovered = discovered && mergeBootstrapDefaults(discovered, initial)
        requireState(!(raw?.mode === 'install' && recovered?.mode === 'update'), 'INSTALL_STACK_NAME_OCCUPIED')
        if (provisional && recovered && recovered.environment !== raw.environment) {
          requireState(raw.account === principal.account && raw.principalArn === principal.principalArn, 'FOUNDATION_BOOTSTRAP_IDENTITY_MISMATCH')
          const derived = validateFoundationPrepareTarget(initial)
          requireState(!raw.names || Object.entries(raw.names).every(([key, value]) => value === derived.names[key]), 'FOUNDATION_BOOTSTRAP_CUSTOM_NAMES_CONFLICT')
          requireState(raw.repository === initial.repository && (!raw.roles?.webExecution || raw.roles.webExecution === initial.roles.webExecution) &&
            (!raw.rds?.identifier || raw.rds.identifier === initial.rds.identifier), 'FOUNDATION_BOOTSTRAP_CUSTOM_NAMES_CONFLICT')
          const { environment, prefix, repository, roles, names, mode, coordinationTableId, network, rds, edge, ...retained } = raw
          const networkOverrides = Object.fromEntries(Object.entries(network ?? {}).filter(([, value]) => value != null && (!Array.isArray(value) || value.length)))
          requireState(Object.entries(networkOverrides).every(([key, value]) => recovered.network?.[key] === undefined ||
            same(value, recovered.network[key])), 'FOUNDATION_BOOTSTRAP_NETWORK_OVERRIDE_CONFLICT')
          const { identifier, kmsMode, kmsKeyArn, ca, ...rdsOverrides } = rds ?? {}
          const caOverrides = Object.fromEntries(Object.entries(ca ?? {}).filter(([key, value]) => key !== 'pin' && value != null))
          const pinOverrides = Object.fromEntries(Object.entries(ca?.pin ?? {}).filter(([, value]) => value != null))
          const { zoneName, hostedZoneId, certificateArn, ...edgeOverrides } = edge ?? {}
          raw = { ...retained, ...(Object.keys(networkOverrides).length && { network: { ...recovered.network, ...networkOverrides } }),
            rds: { ...rdsOverrides, ca: { ...caOverrides, pin: pinOverrides } }, edge: edgeOverrides }
        }
        if (history && historicalPath === 'target.json') {
          raw = Object.fromEntries(['release', 'control', 'deletion', 'publication', 'firstOpen', 'stripe'].filter(key => raw[key] !== undefined).map(key => [key, raw[key]]))
        }
        raw = mergeBootstrapDefaults(raw, recovered ?? initial)
      }
      bootstrapTarget = raw
    }
    if (bootstrap) requireState(raw.region === bootstrap.region && raw.edge.domain === bootstrap.domain && raw.edge.tenantDomain === bootstrap.tenantDomain,
      'FOUNDATION_BOOTSTRAP_INPUT_CHANGED')
    // A new install uses the operator's CloudFormation session. Historical
    // materials are backed up on apply and stack-bound roles remain in update.
    if (raw.mode === 'install') {
      if (runtimeRoleSelection && [runtimeRoleSelection.from, runtimeRoleSelection.to].includes(raw.roles?.webExecution)) {
        raw = { ...raw, roles: { webExecution: runtimeRoleSelection.to } }
      }
      raw = { ...raw, roles: { webExecution: raw.roles?.webExecution } }
      if (bootstrapTarget) bootstrapTarget = raw
    }
    let target = validateFoundationPrepareTarget(raw)
    const deploymentHistory = await preserveDeployment(directory, target)
    assertIncrementalTarget(deploymentHistory, raw)
    const transport = factory ? await factory({ target, directory }) : { request: createAwsRequest({ profile, region: target.scope.region }) }
    requireState(typeof transport.request === 'function' && (!engine || ['loadRegionalCa', 'resolveNs']
      .every(key => typeof transport[key] === 'function')),
      'FOUNDATION_PREPARE_OFFLINE_TRANSPORT_INCOMPLETE')
    transport.request = guardedAwsRequest(transport.request, { identity: target.scope.principalArn, pause: transport.sleep })
    const identity = boundIdentity(target.scope, await readAwsIdentity(transport.request))
    const receiptPath = join(directory, foundationPreparationReceipt)
    const priorReceipt = await readJson(receiptPath)
    requireState(!priorReceipt || priorReceipt.owner === foundationOwner(target.scope) && priorReceipt.account === target.scope.account &&
      priorReceipt.region === target.scope.region, 'FOUNDATION_PREPARE_RECEIPT_SCOPE_CHANGED')
    const journalPath = previous && join(directory, `foundation-prepare.${previous.approval}.journal.json`)
    const journal = (journalPath && await readJson(journalPath)) ?? {}
    progress = journal
    const completed = previous && priorReceipt?.approval === previous.approval && priorReceipt.targetSha256 === targetSha256
    const settledPlan = completed || previous && bytes && priorReceipt?.approval === previous.approval && previous.targetSha256 !== targetSha256
    const inProgress = Object.values(journal).some(step => ['attempted', 'acknowledged'].includes(step.status))
    const resume = !apply && previous?.schema === planSchema && !settledPlan && inProgress
    const reviewed = existing || (resume ? previous : undefined)
    if (reviewed && deploymentHistory) requireState(reviewed.historyVersion === deploymentHistory.manifest.version,
      'DEPLOYMENT_HISTORY_APPROVAL_CHANGED')
    if (reviewed) requireState((reviewed.stripeRotation ?? null) === (rotate ?? null) &&
      Boolean(reviewed.drainStripe) === drainStripe, 'STRIPE_ROTATION_PLAN_REQUIRED')
    let active, wrote = false
    if (reviewed) {
      requireState((!approve || approve === reviewed.approval) && same(reviewed.execution, execution) &&
        same(reviewed.identity, identity) && reviewed.owner === foundationOwner(target.scope),
      'FOUNDATION_PREPARE_APPROVAL_MISMATCH')
      if (reviewed.targetSha256 !== targetSha256) {
        requireState(completed, 'FOUNDATION_PREPARE_TARGET_CHANGED')
        checkFoundationPreparationReceipt(priorReceipt, readPermanentTarget(raw))
      }
    }
    if (reviewed?.bootstrapTarget && !bytes) requireState(same(reviewed.bootstrapTarget, raw), 'FOUNDATION_PREPARE_TARGET_CHANGED')
    if (existing?.issues?.length) return { outcome: 'FOUNDATION_PREPARE_BLOCKED', approval: existing.approval,
      network: existing.network, networkDiagnostics: existing.networkDiagnostics, issues: existing.issues }
    if (reviewed) requireState(reviewed.network, 'FOUNDATION_PREPARE_PLAN_REQUIRED')
    phase = '核对当前 Web 支付配置'
    const drainReceipt = target.stripe?.enabled === false && (await readJson(join(directory, 'control-readiness.json')))?.stripeDrain
    const readStripeGuard = async () => {
      const release = await readPlatformStripeRelease(transport.request, target)
      const prior = await readRunningStripe(transport.request, release, deploymentHistory)
      requireStripeTransition(prior, target, { receipt: drainReceipt, allowGeneratedPins: true, now: transport.now })
      return prior
    }
    const runningStripe = await readStripeGuard()
    if (reviewed) requireState(same(reviewed.runningStripe ?? null, runningStripe), 'STRIPE_RUNNING_APPROVAL_CHANGED')
    target = await restoreRunningStripePins(transport.request, target, runningStripe)
    if (target.stripe?.enabled) raw = { ...raw, stripe: target.stripe }
    const inspectNetwork = async () => {
      const result = await planInitialNetwork({ target, request: transport.request, approvedNetwork: reviewed?.network,
        approval: reviewed?.approval })
      validatePreparedNetwork(result.network, target.scope.region)
      if (reviewed?.network) requireState(same(addressPlan(result.network), addressPlan(reviewed.network)),
        'FOUNDATION_PREPARE_NETWORK_PLAN_CHANGED')
      return result
    }
    const requireWrite = async (step, input) => {
      phase = step
      requireState(existing && !active, 'FOUNDATION_PREPARE_UNAPPROVED_WRITE')
      if (deploymentHistory) requireState(step === 'base-role-policy-webExecutionRole' || step.startsWith('stripe-'),
        'DEPLOYMENT_INCREMENTAL_FOUNDATION_WRITE_BLOCKED')
      requireState(!journal[step] || journal[step].status === 'rejected',
        'FOUNDATION_PREPARE_PRIOR_WRITE_UNCONFIRMED_' + step.replaceAll('-', '_').toUpperCase())
      const inputSha256 = hash(input)
      if (step.startsWith('base-')) requireState(!journal[step] || journal[step].inputSha256 === inputSha256,
        'FOUNDATION_PREPARE_RETRY_INPUT_CHANGED')
      if (step.startsWith('vpc-') || step.startsWith('internet-gateway-')) {
        requireState(!journal[step] || journal[step].inputSha256 === inputSha256, 'FOUNDATION_PREPARE_RETRY_INPUT_CHANGED')
        await inspectNetwork()
        const current = await cloud.discoverNetwork()
        checkReviews(approved, current, journal, existing.approval, ['vpc', 'internetGateway'])
        const { vpc, internetGateway } = current
        const stillNeeded = {
          'vpc-create': vpc.disposition === 'create',
          'vpc-enable-dns-support': vpc.id === input.VpcId && vpc.dnsSupport === false,
          'vpc-enable-dns-hostnames': vpc.id === input.VpcId && vpc.dnsHostnames === false,
          'internet-gateway-create': vpc.id === input.targetVpcId && internetGateway.disposition === 'create',
          'internet-gateway-attach': vpc.id === input.VpcId && internetGateway.id === input.InternetGatewayId &&
            !internetGateway.attached && !internetGateway.attaching,
        }
        requireState(stillNeeded[step], 'FOUNDATION_PREPARE_NETWORK_PLAN_CHANGED')
      }
      if (!wrote || step.startsWith('stripe-') || step === 'base-role-policy-webExecutionRole') {
        requireState(same(await readStripeGuard(), runningStripe), 'STRIPE_RUNNING_APPROVAL_CHANGED')
      }
      active = step
      journal[step] = { status: 'attempted', inputSha256 }
      await replaceJson(journalPath, journal)
    }
    const request = async (service, action, input, region) => {
      if (/^(get|list|describe|head|simulate)-/.test(action)) return transport.request(service, action, input, region)
      requireState(active, 'FOUNDATION_PREPARE_UNAPPROVED_WRITE')
      const step = active
      active = undefined
      wrote = true
      try {
        const response = await transport.request(service, action, input, region)
        journal[step].status = 'acknowledged'
        if (step === 'create-acm-validation-records') {
          journal[step].createdValidationRecords = input.ChangeBatch.Changes.map(({ ResourceRecordSet: rr }) =>
            ({ name: rr.Name, type: rr.Type, value: rr.ResourceRecords[0].Value }))
        }
        await replaceJson(journalPath, journal)
        return response
      } catch (error) {
        if (rejectedAwsWrite(error)) {
          journal[step].status = 'rejected'
          await replaceJson(journalPath, journal)
        }
        throw error
      }
    }
    let planned, cloud, facts, blockedDiagnostics = []
    phase = '资源发现与网络规划'
    try {
      planned = await inspectNetwork()
    } catch (error) {
      blockedDiagnostics = error.diagnostics ?? []
      const issues = error.issues ?? [error.issue ?? { field: 'network', code: errorCode(error),
        reason: 'The requested network could not be verified.', fix: 'Check the reported conflict and preview the target again.' }]
      facts = { resources: { vpc: { disposition: 'blocked', id: null }, internetGateway: { disposition: 'blocked', id: null } },
        issues, manual: [] }
    }
    if (planned) {
      cloud = createFoundationPrepareCloud({ ...transport, request, target: { ...target, network: planned.network }, prefix: raw.prefix,
        beforeWrite: requireWrite, networkApproval: reviewed?.approval, networkJournal: reviewed ? journal : undefined })
      facts = await cloud.discover()
    }
    let stripeFacts
    let stripePlan
    const priorStripeResources = Object.entries(priorReceipt?.resources ?? {}).filter(([key]) => /^stripe(Api|Webhook)(Test|Live)$/.test(key))
    if (target.stripe !== undefined || rotate || drainStripe) {
      try {
        requireState(!drainStripe || platformStripeSettings(target)?.enabled, 'STRIPE_DRAIN_REQUIRES_ENABLED_CONFIGURATION')
        const priorPins = { ...target.stripe }
        if (target.stripe?.enabled) for (const [key, name] of [['secretKey', 'stripeApi'], ['webhookSecret', 'stripeWebhook']]) {
          const prior = priorReceipt?.resources?.[name + (target.stripe.mode === 'test' ? 'Test' : 'Live')]
          if (!priorPins[key] && prior) {
            const { arn, jsonKey, versionId, kmsKeyArn } = prior
            priorPins[key] = { arn, jsonKey, versionId, ...(kmsKeyArn && { kmsKeyArn }) }
          }
        }
        stripeFacts = await readStripePreparation(request, target.stripe?.enabled ? { ...target, stripe: priorPins } : target,
          completed && apply ? undefined : rotate)
        stripePlan = reviewed?.stripe && !completed ? reviewed.stripe : stripeFacts
        if (reviewed && !completed) {
          requireState(reviewed.stripe, 'STRIPE_PREPARATION_PLAN_REQUIRED')
          compareStripePreparation(stripePlan, stripeFacts, journal, reviewed.approval)
        }
      } catch (error) {
        facts.issues.push({ field: 'stripe', code: errorCode(error), reason: '无法核实 Stripe 模式、用途或固定版本。',
          solution: '核对两个独立 Secret 的归属及已审批计划。' })
      }
    }
    const stripeEntries = stripePlan?.entries ?? {}
    const configuredPins = platformStripeAccessPins(target)
    const heldOnDisable = target.stripe?.enabled === false && target.mode === 'update'
      ? (priorReceipt?.stripeExecutionPins ?? Object.values(target.firstOpen?.stripe ?? {})).map(pin => targetSecretPin(target.scope, pin)) : []
    if (target.stripe?.enabled === false) for (const original of Object.values(runningStripe?.pins ?? {})) {
      const pin = await verifyRunningStripePin(transport.request, target.scope, original)
      if (!heldOnDisable.some(previous => same(previous, pin))) heldOnDisable.push(pin)
    }
    const webPins = [...Object.values(raw.control?.logins ?? {}), ...configuredPins,
      ...Object.values(stripeEntries).filter(pin => pin.arn && !configuredPins.some(prior => prior.arn === pin.arn && prior.versionId === pin.versionId))]
    const caPlan = !completed && reviewed?.resources?.rdsCa?.disposition === 'create' ? reviewed.resources.rdsCa : facts.resources.rdsCa
    const createBase = () => createFoundationBase({ target, request, write: async (step, service, action, input) => {
        await requireWrite(step, input)
        return request(service, action, input)
      }, approval: reviewed?.approval, journal, webPolicy: foundationWebPolicy(target, webPins, caPlan, stripeEntries, heldOnDisable),
      requireOwnedWebRole: runtimeRoleSelection?.to === target.roles.webExecution })
    let base = createBase()
    let baseFacts = await base.discover()
    let permissionIssues = await base.permissions(baseFacts.resources, facts.resources.rdsCa)
    // An uninstalled environment can choose a dedicated runtime identity if
    // an existing shared Web execution role cannot read the planned pins.
    // Never grant new data access to all consumers of that shared role.
    if (!apply && !reviewed && !runtimeRoleSelection && target.mode === 'install' && !baseFacts.issues.length &&
        baseFacts.resources.webExecutionRole?.ownership === 'shared' &&
        permissionIssues.some(row => /^WEB_(ECR_TOKEN|ECR_PULL|SECRET_VERSION|KMS)_PERMISSION$/.test(row.code))) {
      const from = target.roles.webExecution
      const stem = `arn:aws:iam::${target.scope.account}:role/${target.prefix}-web-exec`
      const to = stem === from ? stem + '-dedicated' : stem
      runtimeRoleSelection = { from, to, reason: 'SHARED_WEB_EXECUTION_PERMISSION_UNCONFIRMED' }
      raw = { ...raw, roles: { webExecution: to } }
      if (bootstrapTarget) bootstrapTarget = raw
      target = validateFoundationPrepareTarget(raw)
      base = createBase()
      baseFacts = await base.discover()
      permissionIssues = await base.permissions(baseFacts.resources, facts.resources.rdsCa)
    }
    if (baseFacts) facts.issues.push(...baseFacts.issues)
    if (target.mode === 'update') {
      for (const side of ['platform', 'cell']) {
        try {
          const { Stacks } = await request('cloudformation', 'describe-stacks', { StackName: target.stackIds[side] })
          requireState(Stacks?.length === 1 && targetOwnsStack(target, side, Stacks[0]), 'FOUNDATION_STACK_BINDING_CHANGED')
          if (deploymentHistory) requireState(['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'].includes(Stacks[0].StackStatus),
            'DEPLOYMENT_INCREMENTAL_STACK_NOT_SETTLED')
          if (side === 'platform' && raw.control?.logins && target.stripe !== undefined && !deploymentHistory) {
            const { TemplateBody } = await request('cloudformation', 'get-template', { StackName: target.stackIds.platform, TemplateStage: 'Original' })
            const template = typeof TemplateBody === 'string' ? JSON.parse(TemplateBody) : TemplateBody
            requireState(template?.Resources && !template.Resources.TaskDefinition && !template.Resources.Service,
              'DEPLOYMENT_HISTORY_BASELINE_REQUIRED')
          }
        } catch (error) {
          facts.issues.push({ field: `stackIds.${side}`, code: errorCode(error), reason: '已有栈物理身份或服务角色绑定无法核实。',
            solution: '核对目标栈与实际服务角色，保持已绑定身份。', ...(error.awsDiagnostic && { aws: error.awsDiagnostic }) })
        }
      }
    }
    const baseResources = baseFacts?.resources
    if (deploymentHistory) {
      const { vpc, internetGateway, certificate } = facts.resources
      const wouldMutate = Object.entries({ ...facts.resources, ...baseResources })
        .filter(([key, row]) => !['reuse', 'default'].includes(row.disposition) ||
          (key === 'vpc' && (!vpc.dnsSupport || !vpc.dnsHostnames)) ||
          (key === 'internetGateway' && !internetGateway.attached) ||
          (key === 'certificate' && certificate.status !== 'ISSUED'))
      for (const [field] of wouldMutate) facts.issues.push({ field, code: 'DEPLOYMENT_INCREMENTAL_FOUNDATION_CHANGE',
        reason: '已有平台的此项资源需要额外操作才能达到目标。', solution: '保留原资源，另行审查需要的修复。' })
      const approvedPolicy = priorReceipt?.foundationResources?.webExecutionRole?.policySha256
      const liveRole = baseResources?.webExecutionRole
      const policyWrite = journal['base-role-policy-webExecutionRole']
      if (approvedPolicy && liveRole?.policySha256 !== approvedPolicy &&
        !(reviewed && ['attempted','acknowledged'].includes(policyWrite?.status))) facts.issues.push({
        field: 'roles.webExecution', code: 'DEPLOYMENT_INCREMENTAL_WEB_EXECUTION_POLICY_CHANGED',
        reason: '现有执行策略与上次回执不一致。', solution: '核查策略变更来源后重新预览。' })
    }
    for (const [key, prior] of Object.entries(priorReceipt?.foundationResources ?? {})) {
      const current = baseResources?.[key]
      if (current?.disposition === 'reuse' && current.id === prior.id &&
        (prior.roleId && current.roleId !== prior.roleId || prior.createdAt !== undefined && prior.createdAt !== current.createdAt ||
          prior.ownership === 'exclusive' && (current.ownership !== 'exclusive' || current.creationApproval !== prior.creationApproval))) {
        facts.issues.push({ field: key, code: 'FOUNDATION_BASE_PRIOR_IDENTITY_CHANGED', reason: '已记录资源的物理身份或独占归属发生变化。',
          solution: '核对原回执和当前资源，不自动接管替代资源。' })
      }
    }
    facts.issues.push(...permissionIssues)
    if (runtimeRoleSelection) facts.manual.push({ field: 'roles.webExecution', code: runtimeRoleSelection.reason,
      reason: '旧共享 Web 执行角色的固定资源权限未确认，新安装采用单独运行角色；旧角色保留。',
      roles: runtimeRoleSelection, solution: '本批计划创建或复用已证明归属的专用运行角色。' })
    if (baseResources.webExecutionRole?.ownership === 'shared' && facts.resources.rdsCa?.disposition === 'create') facts.manual.push({
      field: 'roles.webExecution', code: 'FOUNDATION_WEB_CA_ACCESS_AFTER_CREATE',
      reason: '共享 Web 角色需在 CA Secret 创建并回读后核对准确版本的有效权限。', solution: '执行时自动回读；权限不足则保留已完成资源并停止。' })
    const unusedRoles = Object.entries((originalRaw ?? historicalRaw)?.roles ?? {}).filter(([key, arn]) =>
      ['platform', 'cell'].includes(key) && !target.roles[key] && typeof arn === 'string')
    if (unusedRoles.length) facts.manual.push({ field: 'roles', code: 'HISTORICAL_STACK_ROLES_RETAINED',
      reason: '未绑定本次新安装的历史服务角色不参与部署。', roles: Object.fromEntries(unusedRoles),
      solution: '保留原角色，后续如需退役通过独立资源盘点和删除预览审核。' })
    if (baseResources?.repository && !baseResources.repository.imageAvailable) facts.manual.push({ field: 'release.image',
      code: 'FOUNDATION_ECR_IMAGE_PUBLICATION_REQUIRED', reason: 'ECR 仓库尚无已发布镜像。', solution: '完成基础准备后另行发布并登记固定镜像摘要。' })
    const network = planned?.network ?? reviewed?.network ?? null
    const networkDiagnostics = planned?.diagnostics ?? blockedDiagnostics
    if (!apply) {
      const controlReadiness = stripeFacts?.enabled && await readJson(join(directory, 'control-readiness.json'))
      const stripeControlState = controlReadiness?.scope?.account === target.scope.account && controlReadiness.scope.region === target.scope.region &&
        controlReadiness.scope.environment === target.scope.environment && controlReadiness.stackId === target.stackIds?.platform &&
        controlReadiness.evidence?.stripeBillingSha256 === await stripeBillingDigest() ? 'RECEIPT_0029_PRESENT' : 'CHECK_WITH_FOUNDATION_INIT'
      if (previous) {
        if (historicalPlanSchemas.includes(previous.schema)) {
          requireState(settledPlan || !inProgress,
            'FOUNDATION_PREPARE_HISTORICAL_WRITE_REVIEW_REQUIRED')
          const archive = join(directory, `foundation-prepare.${previous.approval}.legacy-plan.json`)
          const saved = await readJson(archive)
          if (saved) requireState(same(saved, previous), 'FOUNDATION_PREPARE_HISTORICAL_PLAN_MISMATCH')
          else await writeNew(archive, previous)
        } else if (resume) {
          return { outcome: facts.issues.length ? 'FOUNDATION_PREPARE_BLOCKED' : 'FOUNDATION_PREPARE_RESUME_EXISTING_PLAN', planPath: path, approval: previous.approval,
            network, networkDiagnostics, resources: facts.resources, ...(baseResources && { baseResources }), issues: facts.issues, manual: facts.manual, costs: previous.costs,
            ...(stripeFacts && { stripe: stripeFacts }) }
        } else if (settledPlan && Object.values(previous.stripe?.entries ?? {}).some(row => row.disposition === 'create')) {
          const archive = join(directory, `foundation-prepare.${previous.approval}.completed-plan.json`)
          const saved = await readJson(archive)
          if (saved) requireState(same(saved, previous), 'FOUNDATION_PREPARE_HISTORICAL_PLAN_MISMATCH')
          else await writeNew(archive, previous)
        }
      }
      const body = { schema: planSchema, owner: foundationOwner(target.scope), execution, identity, targetSha256,
        ...(runningStripe && { runningStripe }),
        ...(deploymentHistory && { historyVersion: deploymentHistory.manifest.version }),
        ...(historicalBinding && { historicalBinding }),
        ...(runtimeRoleSelection && { runtimeRoleSelection }),
        account: target.scope.account, region: target.scope.region, domain: target.edge.domain, tenantDomain: target.edge.tenantDomain,
        resourceNames: target.names, network, networkDiagnostics, resources: facts.resources,
        ...(bootstrapTarget && { bootstrapTarget }), ...(baseResources && { baseResources }),
        ...(stripeFacts && { stripe: { ...stripeFacts,
          executionRole: stripeFacts.enabled ? (baseResources?.webExecutionRole?.disposition === 'create' ||
            baseResources?.webExecutionRole?.ownership === 'exclusive' &&
            baseResources.webExecutionRole.policySha256 !== hash(baseResources.webExecutionRole.policyTemplate) ? 'UPDATE_REQUIRED' : 'VERIFY_EXISTING') :
            'NO_STRIPE_PERMISSION_CHANGE',
          controlDatabase: stripeControlState,
          ...(stripeFacts.enabled && priorStripeResources.length &&
            priorStripeResources.every(([key]) => !key.endsWith(stripeFacts.mode === 'test' ? 'Test' : 'Live')) &&
            { modeChange: 'CLOSE_DEPLOYED_MODE_BEFORE_PUBLISHING_NEW_MODE' }) } }),
        ...(rotate && { stripeRotation: rotate }),
        ...(drainStripe && { drainStripe }),
        issues: facts.issues, manual: facts.manual, costs: priced(facts.resources, baseResources) }
      const plan = { ...body, approval: hash(body) }
      if (deploymentHistory && !same(previous, plan)) await archiveDeploymentMaterial(directory, path)
      await replaceJson(path, plan)
      return { outcome: facts.issues.length ? 'FOUNDATION_PREPARE_BLOCKED' : 'FOUNDATION_PREPARE_PLAN', planPath: path, ...plan }
    }
    if (facts.issues.length || existing.issues.length) return { outcome: 'FOUNDATION_PREPARE_BLOCKED',
      approval: existing.approval, network, networkDiagnostics, issues: facts.issues.length ? facts.issues : existing.issues }
    const approved = completed ? { ...priorReceipt.resources,
      vpc: { ...priorReceipt.resources.vpc, dnsSupport: true, dnsHostnames: true },
      internetGateway: { ...priorReceipt.resources.internetGateway, attached: true } } : existing.resources
    checkReviews(approved, facts.resources, journal, existing.approval)
    const approvedBase = completed ? priorReceipt?.foundationResources : existing.baseResources
    if (base) for (const key of foundationBaseKeys(target)) base.reviewed(key, approvedBase?.[key], baseResources[key])
    if (deploymentHistory && !completed) await archiveDeploymentMaterial(directory, receiptPath)

    phase = 'Stripe 私密输入'
    const stripeWork = stripePlan?.enabled && !stripePlan.legacy ? await prepareStripeWrites({ target, approved: stripePlan, observed: stripeFacts,
      approval: existing.approval, input: engine ? (transport.stripeInput ?? (() => { throw Error('OFFLINE_STRIPE_INPUT_REQUIRED') })) : undefined }) : []
    phase = '网络及域名资源准备'
    const vpc = await cloud.ensureVpc(approved.vpc)
    const internetGateway = await cloud.ensureInternetGateway(approved.internetGateway, vpc)
    const hostedZone = await cloud.ensureHostedZone(approved.hostedZone)
    const certificate = await cloud.ensureCertificate(approved.certificate, hostedZone)
    const rdsCa = await cloud.ensureRdsCa(approved.rdsCa)
    const resources = { vpc, internetGateway, hostedZone, certificate, rdsCa }
    phase = 'Stripe 固定版本准备'
    const stripePrepared = stripePlan?.enabled && !stripePlan.legacy ? await applyStripePreparation({ target, approved: stripePlan, work: stripeWork, approval: existing.approval,
      request, write: async (step, input, versionOnly) => {
        const { SecretString, ...reviewedInput } = input
        await requireWrite(step, reviewedInput)
        active = undefined
        try {
          if (engine) {
            requireState(typeof transport.writeStripeSecret === 'function', 'OFFLINE_STRIPE_WRITER_REQUIRED')
            await transport.writeStripeSecret({ ...reviewedInput, SecretString }, versionOnly)
          } else await createPrivateControlSecret({ profile, scope: target.scope, identity, input, versionOnly })
          journal[step].status = 'acknowledged'
          await replaceJson(journalPath, journal)
        } catch (error) {
          if (error.preMutation || rejectedAwsWrite(error)) {
            journal[step].status = 'rejected'
            await replaceJson(journalPath, journal)
          }
          throw Error('STRIPE_SECRET_WRITE_UNCONFIRMED')
        }
      } }) : undefined
    phase = '协调表、ECR、KMS 与 IAM 准备'
    const preparedBase = base && await base.ensure(approvedBase, { ca: rdsCa, stripe: stripePrepared?.entries })
    if (certificate.status !== 'ISSUED' || !hostedZone.delegated) {
      return { outcome: 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM', approval: existing.approval,
        network, networkDiagnostics, resources, ...(preparedBase && { baseResources: preparedBase }), manual: [...facts.manual, ...(hostedZone.manual ?? []), ...(certificate.manual ?? [])] }
    }
    phase = '独立回读及配置回填'
    await inspectNetwork()
    const finalNetwork = await cloud.discoverNetwork()
    requireState(finalNetwork.vpc.id === vpc.id && finalNetwork.vpc.dnsSupport && finalNetwork.vpc.dnsHostnames &&
      finalNetwork.internetGateway.id === internetGateway.id && finalNetwork.internetGateway.vpcId === vpc.id &&
      finalNetwork.internetGateway.attached, 'FOUNDATION_PREPARE_NETWORK_READBACK_CHANGED')
    const updated = finalPins(raw, network, resources)
    if (stripePrepared) updated.stripe = stripePrepared.stripe
    if (drainStripe) {
      if (updated.stripe) updated.stripe.draining = true
      else updated.firstOpen.stripeDraining = true
    }
    if (preparedBase) {
      updated.coordinationTableId = preparedBase.coordination.id
      updated.rds.kmsKeyArn = preparedBase.kms.id
      if (target.rds.kmsKeyArn === null && target.rds.kmsMode !== 'customer-managed') updated.rds.kmsMode = 'aws-managed-default'
      if (bootstrapTarget || raw.names) updated.names = { ...target.names, ...raw.names }
    }
    const completeTarget = readPermanentTarget(updated)
    targetReleaseInputs(updated, completeTarget)
    const unchanged = Boolean(bytes && same(originalRaw, updated))
    const encoded = unchanged ? bytes : Buffer.from(JSON.stringify(updated, null, 2) + '\n')
    const historicalResources = priorReceipt?.resources?.trustStore
      ? { trustStore: priorReceipt.resources.trustStore } : {}
    const stripeResourceKeys = { secretKey: 'stripeApi', webhookSecret: 'stripeWebhook' }
    const historicalStripe = Object.fromEntries(Object.entries(priorReceipt?.resources ?? {}).filter(([key]) =>
      /^stripe(Api|Webhook)(Test|Live)?$/.test(key)))
    const stripeExecutionPins = completeTarget.stripe?.enabled === false ? heldOnDisable : platformStripeAccessPins(completeTarget)
    const stripeResources = Object.fromEntries(Object.entries(stripePrepared?.entries ?? {}).map(([key, row]) => {
      const resource = stripeResourceKeys[key] + (updated.stripe.mode === 'test' ? 'Test' : 'Live')
      const prior = historicalStripe[resource]
      return [resource, { ...row, origin: row.creationApproval === existing.approval ||
        prior?.id === row.id && prior?.origin === 'created' ? 'created' : 'reused' }]
    }))
    const receipt = checkFoundationPreparationReceipt({ schema: foundationPreparationSchema, owner: existing.owner,
      account: target.scope.account, region: target.scope.region, approval: existing.approval, targetSha256: sha(encoded),
      ...(completeTarget.stripe && stripeExecutionPins.length > 0 && { stripeExecutionPins }),
      ...(preparedBase && { foundationResources: Object.fromEntries(foundationBaseKeys(target).map(key => [key, { ...preparedBase[key],
        origin: preparedBase[key].disposition === 'default' ? 'native-default' :
          ['attempted', 'acknowledged'].includes(journal['base-create-' + key]?.status) ||
          priorReceipt?.foundationResources?.[key]?.id === preparedBase[key].id && priorReceipt.foundationResources[key].origin === 'created' ? 'created' : 'reused' }])) }),
      historicalDeploymentRoles: { ...priorReceipt?.historicalDeploymentRoles,
        ...Object.fromEntries(['platformRole', 'cellRole'].filter(key => priorReceipt?.foundationResources?.[key] && !preparedBase[key])
          .map(key => [key, priorReceipt.foundationResources[key]])) },
      resources: { ...evidence(resources, journal, priorReceipt), ...historicalResources, ...historicalStripe, ...stripeResources } }, completeTarget)
    const currentBytes = await readOptional(targetPath)
    requireState((currentBytes ? sha(currentBytes) : null) === targetSha256, 'FOUNDATION_PREPARE_TARGET_CHANGED')
    let backup
    if (bytes && !unchanged) {
      backup = join(directory, `target.before-prepare.${targetSha256}.json.bak`)
      const saved = await readOptional(backup)
      if (saved) requireState(sha(saved) === targetSha256, 'FOUNDATION_PREPARE_BACKUP_MISMATCH')
      else {
        const handle = await open(backup, 'wx', 0o600)
        try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      }
    }
    await replaceJson(receiptPath, receipt)
    if (!unchanged) await replace(targetPath, encoded)
    return { outcome: unchanged && !wrote ? 'FOUNDATION_PREPARE_ALREADY_READY' : 'FOUNDATION_PREPARE_READY',
      approval: existing.approval, network: updated.network, receiptPath, backup, resources: receipt.resources,
      foundationResources: receipt.foundationResources, manual: facts.manual }
  } catch (error) {
    error.prepareStep = phase
    error.prepareProgress = Object.entries(progress).map(([step, receipt]) => ({ step, status: receipt.status }))
    throw error
  } finally {
    await unlock()
  }
}

if (isEntryPoint(import.meta.url)) {
  try {
    const result = await prepareFoundationMain(process.argv.slice(2))
    console.log(JSON.stringify({ ...result, 摘要: chineseSummary(result, process.argv.slice(2)) }, null, 2))
    if (result.outcome === 'FOUNDATION_PREPARE_BLOCKED') process.exitCode = 1
  } catch (error) {
    const code = errorCode(error)
    const issues = error.issues ?? (error.issue ? [error.issue] : [{ field: error.prepareStep ?? '命令行／材料目录', code,
      reason: `步骤未通过（${code}）。`, solution: code.includes('UNCONFIRMED') ? '保留原计划及 journal，重新执行原 --apply 以回读。' :
        '核对该步骤对应的资源、权限或材料；如已开始写入，继续用原计划，未开始则重新预览。' }])
    console.error(JSON.stringify({ outcome: 'FOUNDATION_PREPARE_STOPPED', code, step: error.prepareStep ?? '命令行／材料目录',
      issues, ...(error.awsDiagnostic && { aws: error.awsDiagnostic }),
      completedOperations: error.prepareProgress ?? [],
      ...(error.prepareProgress?.length && { costNote: '已成功或结果不明的资源可能继续计费，请按原计划回读；没有自动删除。' }),
      ...(process.argv.includes('--apply') && error.prepareProgress?.length ?
        { resume: 'npm.cmd run foundation:prepare -- <材料目录> --profile <原Profile> --apply' } :
        { next: 'npm.cmd run foundation:prepare -- <材料目录> --profile <原Profile>' }) }))
    process.exitCode = 1
  }
}
