import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { createFoundationPrepareCloud } from './foundation-prepare-cloud.mjs'
import { checkFoundationPreparationReceipt, foundationOwner, foundationPreparationReceipt,
  foundationPreparationSchema } from './foundation-prepare-receipt.mjs'
import { boundIdentity, createAwsRequest, errorCode, isEntryPoint, readAwsIdentity, requireState, writeNew } from './permanent-cli.mjs'
import { readPermanentTarget, targetReleaseInputs, validateFoundationPrepareTarget } from './permanent-target.mjs'

const planSchema = 'techlong/platform-foundation-prepare-plan/v2'
const legacyPlanSchema = 'techlong/platform-foundation-prepare-plan/v1'
const fields = ['hostedZone', 'certificate', 'rdsCa']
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
  requireState((body.schema === planSchema || allowLegacy && body.schema === legacyPlanSchema) && approval === hash(body),
    'FOUNDATION_PREPARE_PLAN_REQUIRED')
  return plan
}

function checkReviews(approved, observed, journal) {
  for (const field of fields) {
    const prior = approved[field], fresh = observed[field]
    requireState(prior && fresh && (fresh.disposition === 'create' || typeof fresh.id === 'string'),
      'FOUNDATION_PREPARE_DISCOVERY_INCOMPLETE')
    if (prior.disposition === 'create') {
      const attempts = { hostedZone: 'create-hosted-zone', certificate: 'request-certificate', rdsCa: 'create-rds-ca-secret' }
      requireState(fresh.disposition === 'create' || (fresh.ownership === 'exclusive' &&
        ['attempted', 'acknowledged'].includes(journal[attempts[field]]?.status)),
        'FOUNDATION_PREPARE_PLAN_CHANGED_' + field)
    } else {
      requireState(prior.id === fresh.id && prior.ownership === fresh.ownership, 'FOUNDATION_PREPARE_PLAN_CHANGED_' + field)
    }
    for (const pin of ['versionId', 'sha256', 'caSha256', ...(fresh.disposition === 'create' ? ['source'] : [])]) {
      requireState(prior[pin] == null || same(prior[pin], fresh[pin]), 'FOUNDATION_PREPARE_PLAN_CHANGED_' + field)
    }
  }
}

function finalPins(raw, entries) {
  const target = structuredClone(raw)
  Object.assign(target.edge, { hostedZoneId: entries.hostedZone.id, certificateArn: entries.certificate.id })
  target.rds.ca.sha256 = entries.rdsCa.sha256
  Object.assign(target.rds.ca.pin, { arn: entries.rdsCa.id, versionId: entries.rdsCa.versionId, jsonKey: entries.rdsCa.jsonKey,
    ...(entries.rdsCa.kmsKeyArn && { kmsKeyArn: entries.rdsCa.kmsKeyArn }) })
  return target
}

function evidence(resources, journal, priorReceipt) {
  return Object.fromEntries(fields.map(field => {
    const { id, ownership, versionId, sha256 } = resources[field]
    const prior = priorReceipt?.resources?.[field]
    const step = { hostedZone: 'create-hosted-zone', certificate: 'request-certificate', rdsCa: 'create-rds-ca-secret' }[field]
    const records = journal['create-acm-validation-records']?.createdValidationRecords ??
      (prior?.id === id ? prior.createdValidationRecords : undefined)
    return [field, { id, ownership, origin: journal[step] || (prior?.id === id && prior.origin === 'created') ? 'created' : 'reused',
      ...(field === 'certificate' && records && { records, createdValidationRecords: records }),
      ...(field === 'rdsCa' && { versionId, sha256 }) }]
  }))
}

function priced(resources) {
  const create = name => resources[name]?.disposition === 'create'
  return { currency: 'USD', estimatedNewMonthlyBase: Number(((create('hostedZone') ? 0.5 : 0) + (create('rdsCa') ? 0.4 : 0)).toFixed(2)),
    items: [
      { item: 'Route 53 public hosted zone', perMonth: create('hostedZone') ? 0.5 : 0, assumption: 'first 25 hosted zones; DNS requests and registration extra' },
      { item: 'ACM public non-exportable certificate for ALB', perMonth: 0 },
      { item: 'RDS CA Secrets Manager secret', perMonth: create('rdsCa') ? 0.4 : 0, assumption: 'API requests and applicable KMS charges extra' },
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
    const existing = apply && verifiedPlan(await readJson(path))
    const identity = boundIdentity(target.scope, await readAwsIdentity(transport.request))
    const receiptPath = join(directory, foundationPreparationReceipt)
    const priorReceipt = await readJson(receiptPath)
    let journalPath, journal = {}, active
    if (existing) {
      requireState((!approve || approve === existing.approval) && same(existing.execution, execution) &&
        same(existing.identity, identity) && existing.owner === foundationOwner(target.scope),
      'FOUNDATION_PREPARE_APPROVAL_MISMATCH')
      if (existing.targetSha256 !== targetSha256) {
        requireState(priorReceipt?.approval === existing.approval && priorReceipt.targetSha256 === targetSha256,
          'FOUNDATION_PREPARE_TARGET_CHANGED')
        checkFoundationPreparationReceipt(priorReceipt, readPermanentTarget(raw))
      }
      journalPath = join(directory, `foundation-prepare.${existing.approval}.journal.json`)
      journal = await readJson(journalPath) ?? {}
    }
    const requireWrite = async (step, input) => {
      requireState(existing && !active, 'FOUNDATION_PREPARE_UNAPPROVED_WRITE')
      requireState(!journal[step] || journal[step].status === 'rejected',
        'FOUNDATION_PREPARE_PRIOR_WRITE_UNCONFIRMED_' + step.replaceAll('-', '_').toUpperCase())
      active = step
      journal[step] = { status: 'attempted', inputSha256: hash(input) }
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
    const cloud = createFoundationPrepareCloud({ ...transport, request, target, prefix: raw.prefix, beforeWrite: requireWrite })
    const facts = await cloud.discover()
    if (!apply) {
      const previous = await readJson(path)
      if (previous) {
        verifiedPlan(previous, true)
        const pending = await readJson(join(directory, `foundation-prepare.${previous.approval}.journal.json`))
        const completed = priorReceipt?.approval === previous.approval && priorReceipt.targetSha256 === targetSha256
        if (previous.schema === legacyPlanSchema) {
          requireState(completed || !Object.values(pending ?? {}).some(step => step.status === 'attempted'),
            'FOUNDATION_PREPARE_HISTORICAL_WRITE_REVIEW_REQUIRED')
          const archive = join(directory, `foundation-prepare.${previous.approval}.legacy-plan.json`)
          const saved = await readJson(archive)
          if (saved) requireState(same(saved, previous), 'FOUNDATION_PREPARE_HISTORICAL_PLAN_MISMATCH')
          else await writeNew(archive, previous)
        } else if (!completed && Object.values(pending ?? {}).some(step => ['attempted', 'acknowledged'].includes(step.status))) {
          return { outcome: 'FOUNDATION_PREPARE_RESUME_EXISTING_PLAN', planPath: path, approval: previous.approval,
            resources: facts.resources, issues: facts.issues, manual: facts.manual }
        }
      }
      const body = { schema: planSchema, owner: foundationOwner(target.scope), execution, identity, targetSha256,
        account: target.scope.account, region: target.scope.region, resources: facts.resources,
        issues: facts.issues, manual: facts.manual, costs: priced(facts.resources) }
      const plan = { ...body, approval: hash(body) }
      await replaceJson(path, plan)
      return { outcome: 'FOUNDATION_PREPARE_PLAN', planPath: path, ...plan }
    }
    if (facts.issues.length || existing.issues.length) return { outcome: 'FOUNDATION_PREPARE_BLOCKED',
      approval: existing.approval, issues: facts.issues.length ? facts.issues : existing.issues }
    const approved = existing.targetSha256 === targetSha256 ? existing.resources : priorReceipt.resources
    checkReviews(approved, facts.resources, journal)

    const hostedZone = await cloud.ensureHostedZone(approved.hostedZone)
    const certificate = await cloud.ensureCertificate(approved.certificate, hostedZone)
    const rdsCa = await cloud.ensureRdsCa(approved.rdsCa)
    const resources = { hostedZone, certificate, rdsCa }
    if (certificate.status !== 'ISSUED' || !hostedZone.delegated) {
      return { outcome: 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM', approval: existing.approval,
        resources, manual: [...(hostedZone.manual ?? []), ...(certificate.manual ?? [])] }
    }
    const updated = finalPins(raw, resources)
    const completeTarget = readPermanentTarget(updated)
    targetReleaseInputs(updated, completeTarget)
    const unchanged = same(raw, updated)
    const encoded = unchanged ? bytes : Buffer.from(JSON.stringify(updated, null, 2) + '\n')
    const historicalResources = priorReceipt?.resources?.trustStore
      ? { trustStore: checkFoundationPreparationReceipt(priorReceipt, completeTarget).resources.trustStore } : {}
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
      approval: existing.approval, receiptPath, backup, resources: receipt.resources }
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
