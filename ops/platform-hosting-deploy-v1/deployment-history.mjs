import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { readPermanentTarget } from './permanent-target.mjs'

const digest = /^[a-f0-9]{64}$/
const schema = 'techlong/platform-deployment-history/v1'
const isMissing = error => { if (error.code === 'ENOENT') return null; throw error }
const must = (condition, code) => { if (!condition) throw Error(code) }
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const same = (a, b) => hash(a ?? null) === hash(b ?? null)
const fileName = /^(?:target|deploy(?:-control|-web)?|web\.plan|web-result|control-readiness|control\.plan|foundation(?:-prepare|-control|-init)?\.plan|foundation-(?:prepare|control|web-release)\.receipt)\.json$/
const privateField = /^(?:password|passwd|secretstring|secretbinary|secretvalue|stripe_?secret_?key|stripe_?webhook_?secret|database_?url|connection_?string|cookie|set-cookie|authorization|jwt|private_?key|access_?key_?id|secret_?access_?key|session_?token|tokenvalue)$/i
const privateValue = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:postgres(?:ql)?|mysql|redis):\/\/[^/\s]+@|\b(?:[rs]k_(?:test|live)|whsec)_[A-Za-z0-9_]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|[?&]X-Amz-(?:Signature|Security-Token|Credential)=|\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b|\b(?:saas_session|Bearer)\s*[= ]\s*[^\s]+)/i

// Evidence is allowlisted by the callers. Reject private values even within
// approved template or result shapes before copying the original bytes.
function checkArchive(value) {
  if (typeof value === 'string') must(!privateValue.test(value), 'DEPLOYMENT_HISTORY_PRIVATE_MATERIAL')
  else if (value && typeof value === 'object') for (const [key, entry] of Object.entries(value)) {
    must(!privateField.test(key), 'DEPLOYMENT_HISTORY_PRIVATE_MATERIAL')
    if (value.Name && privateField.test(value.Name) && key === 'Value') must(false, 'DEPLOYMENT_HISTORY_PRIVATE_MATERIAL')
    checkArchive(entry)
  }
}

async function read(path) {
  const info = await lstat(path).catch(isMissing)
  if (!info) return null
  must(info.isFile() && !info.isSymbolicLink(), 'DEPLOYMENT_HISTORY_FILE_TYPE')
  const bytes = await readFile(path)
  return { bytes, value: JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) }
}

async function directory(path, create = false) {
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  const info = await lstat(path).catch(isMissing)
  if (info) must(info.isDirectory() && !info.isSymbolicLink(), 'DEPLOYMENT_HISTORY_DIRECTORY_TYPE')
  return Boolean(info)
}

async function withStagedFile(path, bytes, publish) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  const handle = await open(tmp, 'wx', 0o600)
  try {
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    await publish(tmp)
  } finally { await unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}

async function immutable(path, bytes) {
  await withStagedFile(path, bytes, async tmp => {
    try { await link(tmp, path) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const prior = await read(path)
      must(prior?.bytes.equals(bytes), 'DEPLOYMENT_HISTORY_OBJECT_CHANGED')
    }
  })
}

const identity = scope => ({ account: scope.account, region: scope.region, environment: scope.environment, stack: scope.stackName })
const stacks = environment => ({ platform: environment?.stackId, cell: environment?.cellStackId })
const ledgerHash = record => record.evidence?.controlLedgerSha256 ?? record.evidence?.stripeBillingSha256 ?? hash(record.migration?.migration ?? null)

function webProof(config, plan, result) {
  if (!config?.target || !plan || !result) return null
  const target = readPermanentTarget(config.target)
  const { environment, web, binding } = plan.details ?? {}
  const { runtime, website } = result
  if (!(plan.schema === 'techlong/platform-operation/v1' && plan.operation === 'deploy' &&
      same(plan.scope, target.scope) && same(config.scope, target.scope) && plan.configSha256 === hash(config) &&
      result.ok === true && ['DEPLOYED','DEPLOYED_CONFIRMED_BY_READBACK','ALREADY_READY','WEB_ACCEPTANCE_RECOVERED'].includes(result.outcome) &&
      environment?.ready && web?.kind === 'web' && web.side === 'platform' && web.name === target.scope.stackName &&
      same(stacks(environment), target.stackIds) && web.target && hash(web.target) === web.targetSha256 &&
      config.target.release?.image === web.image && web.image.endsWith('@' + web.imageDigest) &&
      runtime?.verified === true && runtime.targetHealthy === true && runtime.dnsAliasVerified === true &&
      runtime.stackId === environment.stackId && runtime.rdsResourceId === environment.rds.resourceId &&
      typeof runtime.taskDefinitionArn === 'string' && typeof runtime.serviceArn === 'string' &&
      runtime.imageDigest === web.imageDigest && runtime.domain === web.domain &&
      website?.verified === true && website.controlRecord === true && website.domain === web.domain &&
      config.controlReceipt && binding?.receiptSha256 === hash(config.controlReceipt))) return null
  return { target, environment, web, runtime, approval: hash(plan), recovery: result.outcome === 'WEB_ACCEPTANCE_RECOVERED' }
}

function resultFor(plan, evidence) {
  if (!plan) return null
  const approval = hash(plan)
  if (evidence?.approval !== approval) return null
  if (evidence.operation === 'deploy' && same(evidence.scope, plan.scope)) return evidence.result
  if (evidence.outcome === 'WEB_ACCEPTANCE_RECOVERED' && evidence.webWrites === 0) return evidence
  return null
}

async function saveObject(root, name, item) {
  must(fileName.test(name), 'DEPLOYMENT_HISTORY_FILE_NAME')
  checkArchive(item.value)
  const sha256 = sha(item.bytes)
  const objects = join(root, 'objects')
  await directory(objects, true)
  const folder = join(objects, sha256)
  await directory(folder, true)
  const file = join(folder, name)
  await immutable(file, item.bytes)
  return { file: relative(root, file).replaceAll('\\', '/'), sha256 }
}

const document = value => ({ value, bytes: encode(value) })

async function saveVersion(root, proof, documents, previous, evidenceKind) {
  const { target, environment, web, runtime, approval } = proof
  const record = documents['deploy-web.json'].value.controlReceipt
  const ledger = ledgerHash(record)
  const effective = hash({ scope: identity(target.scope), stacks: target.stackIds, rds: environment.rds.resourceId,
    web: web.targetSha256, image: web.imageDigest, task: runtime.taskDefinitionArn, service: runtime.serviceArn, ledger })
  if (previous?.effective === effective) return previous
  const version = hash([effective, previous?.version ?? null])
  const versions = join(root, 'versions')
  await directory(versions, true)
  const folder = join(versions, version)
  await directory(folder, true)
  const manifestPath = join(folder, 'manifest.json')
  const prior = await read(manifestPath)
  const files = {}
  for (const [name, item] of Object.entries(documents)) files[name] = await saveObject(root, name, item)
  const manifest = { schema, version, effective, scope: identity(target.scope), stackIds: target.stackIds, previousVersion: previous?.version ?? null,
    imageDigest: web.imageDigest, rdsResourceId: environment.rds.resourceId, taskDefinitionArn: runtime.taskDefinitionArn, serviceArn: runtime.serviceArn,
    webTemplateSha256: web.targetSha256, controlLedgerSha256: ledger,
    controlMigration: record.evidence?.controlLedgerVersion ?? record.migration?.migration?.[0], controlReceiptSha256: hash(record), approval,
    acceptedAt: prior?.value.acceptedAt ?? new Date().toISOString(), result: 'VERIFIED', evidenceKind, files }
  if (prior) {
    // If publication already produced a complete manifest, its original proof
    // wins. This also permits resumption with a newly generated no-op receipt.
    await checkedVersion(root, version, target.scope)
    must(prior.value.effective === effective && prior.value.previousVersion === manifest.previousVersion, 'DEPLOYMENT_HISTORY_VERSION_CHANGED')
    return prior.value
  }
  await immutable(manifestPath, encode(manifest))
  return manifest
}

async function checkedVersion(root, id, scope) {
  must(digest.test(id ?? ''), 'DEPLOYMENT_HISTORY_VERSION')
  await directory(join(root, 'versions'))
  await directory(join(root, 'versions', id))
  const found = await read(join(root, 'versions', id, 'manifest.json'))
  const manifest = found?.value
  must(manifest?.schema === schema && manifest.version === id && manifest.result === 'VERIFIED' &&
    (!scope || same(identity(scope), manifest.scope)) && id === hash([manifest.effective, manifest.previousVersion]), 'DEPLOYMENT_HISTORY_SCOPE')
  const documents = {}
  for (const [name, ref] of Object.entries(manifest.files)) {
    must(fileName.test(name) && digest.test(ref.sha256) && ref.file === `objects/${ref.sha256}/${name}`, 'DEPLOYMENT_HISTORY_FILE_REFERENCE')
    await directory(join(root, 'objects'))
    await directory(join(root, 'objects', ref.sha256))
    const item = await read(join(root, ref.file))
    must(item && sha(item.bytes) === ref.sha256, 'DEPLOYMENT_HISTORY_OBJECT_CHANGED')
    checkArchive(item.value)
    documents[name] = item
  }
  const config = documents['deploy-web.json']?.value
  const plan = documents['web.plan.json']?.value
  const proof = webProof(config, plan, resultFor(plan, documents['web-result.json']?.value))
  must(proof && proof.approval === manifest.approval && same(identity(proof.target.scope), manifest.scope) &&
    same(proof.target.stackIds, manifest.stackIds) &&
    manifest.taskDefinitionArn === proof.runtime.taskDefinitionArn && manifest.serviceArn === proof.runtime.serviceArn &&
    manifest.imageDigest === proof.web.imageDigest && manifest.rdsResourceId === proof.environment.rds.resourceId &&
    manifest.webTemplateSha256 === proof.web.targetSha256 && manifest.controlLedgerSha256 === ledgerHash(config.controlReceipt) &&
    manifest.controlReceiptSha256 === hash(config.controlReceipt) &&
    manifest.effective === hash({ scope: manifest.scope, stacks: proof.target.stackIds, rds: proof.environment.rds.resourceId,
      web: proof.web.targetSha256, image: proof.web.imageDigest, task: proof.runtime.taskDefinitionArn, service: proof.runtime.serviceArn,
      ledger: ledgerHash(config.controlReceipt) }),
  'DEPLOYMENT_HISTORY_EVIDENCE_CHANGED')
  return { manifest, documents, proof }
}

export async function readDeploymentHistory(materials, scope) {
  const root = join(materials, 'history')
  if (!await directory(root)) return null
  const pointer = (await read(join(root, 'current.json')))?.value
  if (!pointer) return null
  const current = await checkedVersion(root, pointer.version, scope)
  must(pointer.manifestSha256 === hash(current.manifest), 'DEPLOYMENT_HISTORY_POINTER_CHANGED')
  return current
}

async function point(root, manifest) {
  const path = join(root, 'current.json')
  await withStagedFile(path, encode({ version: manifest.version, manifestSha256: hash(manifest) }), tmp => rename(tmp, path))
}

async function adopt(materials, target, evidenceDirectory) {
  const names = await readdir(materials)
  const configs = names.filter(name => /^deploy-web(?:[.-][a-z0-9_-]+)?\.json$/i.test(name))
  const plans = names.filter(name => /^(?:web(?:[.-][a-z0-9_-]+)*\.plan|web\.plan\.[a-f0-9]+)\.json$/i.test(name))
  if (!configs.length || !plans.length) return null
  const candidates = new Map()
  for (const planName of plans) {
    const plan = await read(join(materials, planName))
    if (!plan?.value.details?.web || !same(plan.value.scope, target.scope)) continue
    const approval = hash(plan.value)
    for (const directory of new Set([join(materials, 'evidence'), evidenceDirectory].filter(Boolean))) {
      if (!await lstat(directory).catch(isMissing)) continue
      for (const name of (await readdir(directory)).filter(name => name.startsWith(approval) &&
        /(?:-result-[a-f0-9-]+|-web-acceptance-recovered)\.json$/.test(name))) {
        const evidence = await read(join(directory, name))
        const result = resultFor(plan.value, evidence?.value)
        if (!result?.ok) continue
        for (const configName of configs) {
          const config = await read(join(materials, configName))
          if (hash(config?.value ?? null) !== plan.value.configSha256) continue
          const proof = webProof(config.value, plan.value, result)
          if (!proof || !same(proof.target.stackIds, target.stackIds)) continue
          candidates.set(hash([proof.web.targetSha256, proof.runtime.taskDefinitionArn, proof.web.imageDigest]),
            { proof, config, plan, evidence, evidenceKind: proof.recovery ? 'legacy-recovered-web' : 'legacy-web-apply' })
        }
      }
    }
  }
  must(candidates.size <= 1, 'DEPLOYMENT_HISTORY_LEGACY_AMBIGUOUS')
  return [...candidates.values()][0] ?? null
}

async function versionDocuments(materials, { config, plan, evidence }) {
  const documents = { 'target.json': document(config.value.target), 'deploy-web.json': config,
    'web.plan.json': plan, 'web-result.json': evidence, 'control-readiness.json': document(config.value.controlReceipt) }
  // Separately produced files are preserved by their own gates. Only record
  // them with a successful version when they bind that same configuration.
  for (const name of ['deploy.json','deploy-control.json']) {
    const item = await read(join(materials, name))
    if (!item || !same(item.value.controlPreparation, config.value.controlPreparation)) continue
    const approved = { ...config.value.target }, other = { ...item.value.target }
    delete approved.release
    delete other.release
    if (same(other, approved)) documents[name] = item
  }
  const release = await read(join(materials, 'foundation-web-release.receipt.json'))
  if (release?.value.image === config.value.target.release.image &&
    release?.value.readinessSha256 === hash(Object.fromEntries(Object.entries(config.value.controlReceipt)
      .filter(([key]) => !['initialization','acceptanceNonce'].includes(key))))) documents['foundation-web-release.receipt.json'] = release
  const readiness = config.value.controlReceipt
  const preparation = config.value.controlPreparation
  const boundPlans = {
    'foundation.plan.json': row => preparation?.source?.approval === hash(row),
    'foundation-prepare.plan.json': row => config.value.foundationPreparation?.approval === row.approval,
    'foundation-control.plan.json': row => preparation?.approval === row.approval && same(row.scope, config.value.scope),
    'foundation-init.plan.json': row => readiness.initialization?.approval === row.approval && same(row.scope, config.value.scope),
  }
  for (const [name, matches] of Object.entries(boundPlans)) {
    const item = await read(join(materials, name))
    if (!item || !matches(item.value)) continue
    if (name !== 'foundation.plan.json') {
      const { approval, ...body } = item.value
      if (!digest.test(approval ?? '') || hash(body) !== approval) continue
    }
    documents[name] = item
  }
  const baseReceipt = await read(join(materials, 'foundation-prepare.receipt.json'))
  if (baseReceipt && same(baseReceipt.value, config.value.foundationPreparation)) documents['foundation-prepare.receipt.json'] = baseReceipt
  const controlReceipt = await read(join(materials, 'foundation-control.receipt.json'))
  if (controlReceipt && preparation && Object.entries(preparation).every(([key, value]) => same(value, controlReceipt.value[key]))) {
    documents['foundation-control.receipt.json'] = controlReceipt
  }
  const sqlPlan = await read(join(materials, 'control.plan.json'))
  if (sqlPlan && readiness.initialization && sqlPlan.value.approval === readiness.initialization.approval &&
    same(sqlPlan.value.scope, config.value.scope)) documents['control.plan.json'] = sqlPlan
  return documents
}

// Only managed material directories participate. A recognized old successful
// run is adopted using the approved Web config, never the working target file.
export async function preserveDeployment(materials, target, evidenceDirectory) {
  if (target?.mode !== 'update' || !await lstat(join(materials, 'foundation-control.receipt.json')).catch(isMissing)) return null
  const current = await readDeploymentHistory(materials, target.scope)
  if (current) {
    must(same(target.stackIds, current.manifest.stackIds), 'DEPLOYMENT_HISTORY_STACK_IDS_CHANGED')
    return current
  }
  const prior = await adopt(materials, target, evidenceDirectory)
  if (!prior) return null
  const root = join(materials, 'history')
  await directory(root, true)
  const manifest = await saveVersion(root, prior.proof, await versionDocuments(materials, prior), null, prior.evidenceKind)
  await point(root, manifest)
  return readDeploymentHistory(materials, target.scope)
}

export async function archiveDeploymentMaterial(materials, path) {
  const name = basename(path)
  if (!fileName.test(name)) return
  const item = await read(path)
  if (!item) return
  const root = join(materials, 'history')
  await directory(root, true)
  await saveObject(root, name, item)
}

export async function recordVerifiedDeployment(materials, configPath, planPath, resultPath) {
  const [config, plan, evidence] = await Promise.all([configPath, planPath, resultPath].map(read))
  if (!config?.value.controlPreparation) return null
  const result = resultFor(plan.value, evidence.value)
  const proof = webProof(config.value, plan.value, result)
  must(proof, 'DEPLOYMENT_HISTORY_ACCEPTANCE_REQUIRED')
  const previous = await readDeploymentHistory(materials, proof.target.scope)
  must(!previous || same(previous.manifest.stackIds, proof.target.stackIds), 'DEPLOYMENT_HISTORY_STACK_IDS_CHANGED')
  const root = join(materials, 'history')
  await directory(root, true)
  const manifest = await saveVersion(root, proof, await versionDocuments(materials, { config, plan, evidence }), previous?.manifest,
    proof.recovery ? 'recovered-web-acceptance' : 'web-apply')
  if (manifest !== previous?.manifest) await point(root, manifest)
  return { version: manifest.version, created: manifest.version !== previous?.manifest.version }
}

export function assertIncrementalTarget(baseline, target) {
  if (!baseline) return
  const protectedFields = raw => {
    const value = { ...raw }
    delete value.release
    delete value.stripe
    const actualKey = baseline.proof.environment.rdsEncryptionKeyArn
    if (actualKey && value.rds?.kmsMode === 'aws-managed-default' &&
      (!value.rds.kmsKeyArn || value.rds.kmsKeyArn === actualKey)) value.rds = { ...value.rds, kmsKeyArn: actualKey }
    if (value.firstOpen) {
      value.firstOpen = { ...value.firstOpen }
      delete value.firstOpen.stripe
      delete value.firstOpen.stripeDraining
    }
    return value
  }
  const before = baseline.documents['target.json'].value
  const left = protectedFields(before), right = protectedFields(target)
  const differences = [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(key => !same(left[key], right[key]))
  if (differences.length) throw Object.assign(Error('DEPLOYMENT_INCREMENTAL_SCOPE_CHANGED'), {
    issues: differences.map(field => ({ field, reason: '当前变更超出已验收平台的增量范围。' })),
  })
}

export async function deploymentHistoryStatus(materials) {
  const current = await readDeploymentHistory(resolve(materials))
  if (!current) return { status: 'UNVERIFIED', reason: 'NO_ACCEPTED_VERSION_RECORDED' }
  const root = join(resolve(materials), 'history')
  const accepted = []
  let version = current.manifest.version
  while (version) {
    must(!accepted.some(row => row.version === version) && accepted.length < 1000, 'DEPLOYMENT_HISTORY_CHAIN')
    const { manifest } = await checkedVersion(root, version, current.proof.target.scope)
    accepted.push(manifest)
    version = manifest.previousVersion
  }
  return { status: 'VERIFIED_HISTORY', liveStatus: 'UNVERIFIED', current: current.manifest.version, accepted }
}
