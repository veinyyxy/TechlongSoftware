import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { createFoundationPrepareCloud } from './foundation-prepare-cloud.mjs'
import { planInitialNetwork } from './foundation-network-plan.mjs'
import { checkFoundationPreparationReceipt, foundationOwner, foundationPreparationReceipt,
  foundationPreparationSchema } from './foundation-prepare-receipt.mjs'
import { boundIdentity, createAwsRequest, errorCode, isEntryPoint, readAwsIdentity, requireState, writeNew } from './permanent-cli.mjs'
import { readPermanentTarget, targetReleaseInputs, validateFoundationPrepareTarget, validatePreparedNetwork } from './permanent-target.mjs'

const planSchema = 'techlong/platform-foundation-prepare-plan/v4'
const historicalPlanSchemas = [1, 2, 3].map(version => `techlong/platform-foundation-prepare-plan/v${version}`)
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

async function replace(file, bytes) {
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

const replaceJson = (file, value) => replace(file, JSON.stringify(value, null, 2) + '\n')

async function lock(directory) {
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
      'offline-adapter': { type: 'string' } } })
  const offline = values['offline-adapter']
  requireState(positionals.length === 1 && tokens.filter(token => token.kind === 'option').length === Object.keys(values).length &&
    Boolean(values.profile) !== Boolean(offline) && (!values.approve || (values.apply && /^[a-f0-9]{64}$/.test(values.approve))),
  'FOUNDATION_PREPARE_ARGUMENTS')
  return { directory: resolve(positionals[0]), profile: values.profile, offline, apply: values.apply, approve: values.approve }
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
  Object.assign(target.edge, { hostedZoneId: entries.hostedZone.id, certificateArn: entries.certificate.id })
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

function priced(resources) {
  const fixedFee = (name, cost) => ({ create: cost, reuse: 0 })[resources[name]?.disposition] ?? null
  const zone = fixedFee('hostedZone', 0.5), ca = fixedFee('rdsCa', 0.4)
  return { currency: 'USD', estimatedNewMonthlyBase: zone === null || ca === null ? null : Number((zone + ca).toFixed(2)),
    items: [
      { item: 'VPC and Internet Gateway', perMonth: 0, assumption: 'Internet data transfer and any public IPv4 addresses billed separately' },
      { item: 'Route 53 public hosted zone', perMonth: zone, assumption: 'first 25 hosted zones; DNS requests and registration extra' },
      { item: 'ACM public non-exportable certificate for ALB', perMonth: 0 },
      { item: 'RDS CA Secrets Manager secret', perMonth: ca, assumption: 'API requests and applicable KMS charges extra' },
    ] }
}

export async function prepareFoundationMain(args) {
  if (args.length === 1 && args[0] === '--help') return { usage: [
    'npm.cmd run foundation:prepare -- <materials-directory> --profile <profile>',
    'npm.cmd run foundation:prepare -- <materials-directory> --profile <profile> --apply [--approve <sha256>]',
  ], defaultAction: 'preview', offlineSource: '--offline-adapter <module>' }
  const { directory, profile, offline, apply, approve } = flags(args)
  const unlock = await lock(directory)
  try {
    const targetPath = join(directory, 'target.json')
    const bytes = await readFile(targetPath), targetSha256 = sha(bytes), raw = json(bytes, 'target.json')
    const target = validateFoundationPrepareTarget(raw)
    const engine = offline ? resolve(offline) : undefined
    const execution = engine ? { adapter: sha(await readFile(engine)) } : { profile }
    const factory = engine && (await import(pathToFileURL(engine).href)).createFoundationPrepareOfflineTransport
    requireState(!engine || typeof factory === 'function', 'FOUNDATION_PREPARE_OFFLINE_ADAPTER_REQUIRED')
    const transport = factory ? await factory({ target, directory }) : { request: createAwsRequest({ profile, region: target.scope.region }) }
    requireState(typeof transport.request === 'function' && (!engine || ['loadRegionalCa', 'resolveNs']
      .every(key => typeof transport[key] === 'function')),
      'FOUNDATION_PREPARE_OFFLINE_TRANSPORT_INCOMPLETE')
    const path = join(directory, planFile)
    const savedPlan = await readJson(path)
    const previous = savedPlan && verifiedPlan(savedPlan, !apply)
    const existing = apply && verifiedPlan(previous)
    const identity = boundIdentity(target.scope, await readAwsIdentity(transport.request))
    const receiptPath = join(directory, foundationPreparationReceipt)
    const priorReceipt = await readJson(receiptPath)
    const journalPath = previous && join(directory, `foundation-prepare.${previous.approval}.journal.json`)
    const journal = (journalPath && await readJson(journalPath)) ?? {}
    const completed = previous && priorReceipt?.approval === previous.approval && priorReceipt.targetSha256 === targetSha256
    const inProgress = Object.values(journal).some(step => ['attempted', 'acknowledged'].includes(step.status))
    const resume = !apply && previous?.schema === planSchema && !completed && inProgress
    const reviewed = existing || (resume ? previous : undefined)
    let active
    if (reviewed) {
      requireState((!approve || approve === reviewed.approval) && same(reviewed.execution, execution) &&
        same(reviewed.identity, identity) && reviewed.owner === foundationOwner(target.scope),
      'FOUNDATION_PREPARE_APPROVAL_MISMATCH')
      if (reviewed.targetSha256 !== targetSha256) {
        requireState(completed, 'FOUNDATION_PREPARE_TARGET_CHANGED')
        checkFoundationPreparationReceipt(priorReceipt, readPermanentTarget(raw))
      }
    }
    if (existing?.issues?.length) return { outcome: 'FOUNDATION_PREPARE_BLOCKED', approval: existing.approval,
      network: existing.network, networkDiagnostics: existing.networkDiagnostics, issues: existing.issues }
    if (reviewed) requireState(reviewed.network, 'FOUNDATION_PREPARE_PLAN_REQUIRED')
    const inspectNetwork = async () => {
      const result = await planInitialNetwork({ target, request: transport.request, approvedNetwork: reviewed?.network,
        approval: reviewed?.approval })
      validatePreparedNetwork(result.network, target.scope.region)
      if (reviewed?.network) requireState(same(addressPlan(result.network), addressPlan(reviewed.network)),
        'FOUNDATION_PREPARE_NETWORK_PLAN_CHANGED')
      return result
    }
    const requireWrite = async (step, input) => {
      requireState(existing && !active, 'FOUNDATION_PREPARE_UNAPPROVED_WRITE')
      requireState(!journal[step] || journal[step].status === 'rejected',
        'FOUNDATION_PREPARE_PRIOR_WRITE_UNCONFIRMED_' + step.replaceAll('-', '_').toUpperCase())
      const inputSha256 = hash(input)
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
      active = step
      journal[step] = { status: 'attempted', inputSha256 }
      await replaceJson(journalPath, journal)
    }
    const request = async (service, action, input, region) => {
      if (/^(get|list|describe|head)-/.test(action)) return transport.request(service, action, input, region)
      requireState(active, 'FOUNDATION_PREPARE_UNAPPROVED_WRITE')
      const step = active
      active = undefined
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
        if (/^(AccessDenied|AccessDeniedException|UnauthorizedOperation|ValidationError|ValidationException)$/.test(error.providerCode ?? '')) {
          journal[step].status = 'rejected'
          await replaceJson(journalPath, journal)
        }
        throw error
      }
    }
    let planned, cloud, facts, blockedDiagnostics = []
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
    const network = planned?.network ?? reviewed?.network ?? null
    const networkDiagnostics = planned?.diagnostics ?? blockedDiagnostics
    if (!apply) {
      if (previous) {
        if (historicalPlanSchemas.includes(previous.schema)) {
          requireState(completed || !inProgress,
            'FOUNDATION_PREPARE_HISTORICAL_WRITE_REVIEW_REQUIRED')
          const archive = join(directory, `foundation-prepare.${previous.approval}.legacy-plan.json`)
          const saved = await readJson(archive)
          if (saved) requireState(same(saved, previous), 'FOUNDATION_PREPARE_HISTORICAL_PLAN_MISMATCH')
          else await writeNew(archive, previous)
        } else if (resume) {
          return { outcome: 'FOUNDATION_PREPARE_RESUME_EXISTING_PLAN', planPath: path, approval: previous.approval,
            network, networkDiagnostics, resources: facts.resources, issues: facts.issues, manual: facts.manual, costs: previous.costs }
        }
      }
      const body = { schema: planSchema, owner: foundationOwner(target.scope), execution, identity, targetSha256,
        account: target.scope.account, region: target.scope.region, network, networkDiagnostics, resources: facts.resources,
        issues: facts.issues, manual: facts.manual, costs: priced(facts.resources) }
      const plan = { ...body, approval: hash(body) }
      await replaceJson(path, plan)
      return { outcome: 'FOUNDATION_PREPARE_PLAN', planPath: path, ...plan }
    }
    if (facts.issues.length || existing.issues.length) return { outcome: 'FOUNDATION_PREPARE_BLOCKED',
      approval: existing.approval, network, networkDiagnostics, issues: facts.issues.length ? facts.issues : existing.issues }
    const approved = completed ? { ...priorReceipt.resources,
      vpc: { ...priorReceipt.resources.vpc, dnsSupport: true, dnsHostnames: true },
      internetGateway: { ...priorReceipt.resources.internetGateway, attached: true } } : existing.resources
    checkReviews(approved, facts.resources, journal, existing.approval)

    const vpc = await cloud.ensureVpc(approved.vpc)
    const internetGateway = await cloud.ensureInternetGateway(approved.internetGateway, vpc)
    const hostedZone = await cloud.ensureHostedZone(approved.hostedZone)
    const certificate = await cloud.ensureCertificate(approved.certificate, hostedZone)
    const rdsCa = await cloud.ensureRdsCa(approved.rdsCa)
    const resources = { vpc, internetGateway, hostedZone, certificate, rdsCa }
    if (certificate.status !== 'ISSUED' || !hostedZone.delegated) {
      return { outcome: 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM', approval: existing.approval,
        network, networkDiagnostics, resources, manual: [...(hostedZone.manual ?? []), ...(certificate.manual ?? [])] }
    }
    await inspectNetwork()
    const finalNetwork = await cloud.discoverNetwork()
    requireState(finalNetwork.vpc.id === vpc.id && finalNetwork.vpc.dnsSupport && finalNetwork.vpc.dnsHostnames &&
      finalNetwork.internetGateway.id === internetGateway.id && finalNetwork.internetGateway.vpcId === vpc.id &&
      finalNetwork.internetGateway.attached, 'FOUNDATION_PREPARE_NETWORK_READBACK_CHANGED')
    const updated = finalPins(raw, network, resources)
    const completeTarget = readPermanentTarget(updated)
    targetReleaseInputs(updated, completeTarget)
    const unchanged = same(raw, updated)
    const encoded = unchanged ? bytes : Buffer.from(JSON.stringify(updated, null, 2) + '\n')
    const historicalResources = priorReceipt?.resources?.trustStore
      ? { trustStore: priorReceipt.resources.trustStore } : {}
    const receipt = checkFoundationPreparationReceipt({ schema: foundationPreparationSchema, owner: existing.owner,
      account: target.scope.account, region: target.scope.region, approval: existing.approval, targetSha256: sha(encoded),
      resources: { ...evidence(resources, journal, priorReceipt), ...historicalResources } }, completeTarget)
    requireState(sha(await readFile(targetPath)) === targetSha256, 'FOUNDATION_PREPARE_TARGET_CHANGED')
    let backup
    if (!unchanged) {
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
    return { outcome: unchanged ? 'FOUNDATION_PREPARE_ALREADY_READY' : 'FOUNDATION_PREPARE_READY',
      approval: existing.approval, network: updated.network, receiptPath, backup, resources: receipt.resources }
  } finally {
    await unlock()
  }
}

if (isEntryPoint(import.meta.url)) {
  try {
    const result = await prepareFoundationMain(process.argv.slice(2))
    console.log(JSON.stringify(result, null, 2))
    if (result.outcome === 'FOUNDATION_PREPARE_BLOCKED') process.exitCode = 1
  } catch (error) {
    const issues = error.issues ?? (error.issue ? [error.issue] : undefined)
    console.error(JSON.stringify({ outcome: 'FOUNDATION_PREPARE_STOPPED', code: errorCode(error), ...(issues && { issues }) }))
    process.exitCode = 1
  }
}
