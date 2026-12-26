import { randomBytes, randomUUID } from 'node:crypto'
import { resolve4 } from 'node:dns/promises'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { BlockList, isIPv4 } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs, parseEnv } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { bindControlReceipt } from './permanent-acceptance.mjs'
import { readPermanentTarget, targetSecretPin } from './permanent-target.mjs'
import { controlPreparationBinding, createPrivateControlSecret } from './control-preparation-runtime.mjs'
import { checkFoundationInitPlan } from './platform-web-release.mjs'
import { boundIdentity, isEntryPoint, platformOperationLockKey, readAwsIdentity, readPlatformJson, requireState, rejectedAwsWrite,
  describePlatformError, writeNew } from './permanent-cli.mjs'
import { lock, replaceJson } from './prepare-foundation.mjs'
import { initResources, readControlInitTarget } from './control-init-cloud.mjs'
import { bootstrapSource, controlInitFiles } from './control-init-package.mjs'
import { attemptInit, controlTaskCost, coordinator, exchanges } from './prepare-foundation-init.mjs'
import { importControlTestDataMain, printControlImport, sourceConnection } from './import-control-test-data.mjs'
import { importCleanupDiagnostic, importCleanupRequests } from './control-import-cleanup.mjs'
import { createControlImportAwsRequest, guardImportAws } from './control-import-aws.mjs'
import { confirmStoppedImportScan, importResultRequests, invalidScanResult, validateSuccessfulImportScan } from './control-import-readback.mjs'
import { importPolicyRevision } from './control-import-policy.mjs'

const schema = 'techlong/platform-control-import/v1'
const journalName = 'control-data-import.run.json'
const planName = 'control-data-import.plan.json'
const definitionPending = 'CONTROL_INIT_TASK_DEFINITION_RELEASE_PENDING'
const same = (a,b) => hash(a ?? null) === hash(b ?? null)
const optional = async file => { try { return await readPlatformJson(file) } catch (e) { if (e.message !== 'INPUT_OR_OUTPUT_PATH_MISSING') throw e } }
const stages = ['scan','apply','verify']
const location = ({ host, port, database, user }) => ({ host, port, database, user })
const isAsyncDefinition = pending => pending.step === 'TASK_DEFINITION' && pending.code === definitionPending
const psLiteral = value => "'" + value.replaceAll("'", "''") + "'"
const databaseFailure = phase => {
  const result = phase?.state.captured?.result
  if (result?.ok !== false) return undefined
  const { code, database } = result
  const reasons = {
    CONTROL_IMPORT_CONNECTION_IDENTITY:'旧执行器只记录了通用连接身份错误。',
    CONTROL_IMPORT_TLS_UNENCRYPTED:'客户端连接未建立加密。',
    CONTROL_IMPORT_TLS_CERTIFICATE:'客户端未验证通过服务端证书链。',
    CONTROL_IMPORT_TLS_HOSTNAME:'服务端证书未覆盖批准的数据库域名。',
    CONTROL_IMPORT_RDS_BACKEND_TLS:'RDS 的 PostgreSQL 后端未确认 TLS。',
    CONTROL_IMPORT_COMMIT_UNCONFIRMED:'独立回读未确认原事务结果。',
  }
  const reason = reasons[code] ?? (database?.phase === 'TARGET_CA' ? 'RDS 区域 CA 的固定版本、摘要或证书校验失败。' :
    database?.failed?.length ? '数据库连接身份或事务状态与预期不符，具体字段见 failed。' : undefined)
  return { code, ...database, ...(reason && {reason}) }
}
const badAddress = new BlockList()
for (const [address, length] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],
  ['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) badAddress.addSubnet(address,length,'ipv4')

async function neonInput(env) {
  const value = env.TECHLONG_CONTROL_IMPORT_SOURCE_URL || (await readFile(new URL('../../.env.local', import.meta.url),'utf8')
    .then(text => parseEnv(text).DATABASE_URL, error => { if (error.code !== 'ENOENT') throw error }))
  requireState(value, 'CONTROL_IMPORT_NEON_CONFIGURATION_REQUIRED')
  const parsed = sourceConnection(value)
  requireState(/^(?:[a-z0-9-]+\.)+neon\.tech$/.test(parsed.host) && parsed.port === 5432, 'CONTROL_IMPORT_NEON_TEST_SOURCE_REQUIRED')
  return { value, source: location(parsed) }
}

export async function readControlImportMaterials(directory) {
  const [raw, config, readiness, preparation, init] = await Promise.all(['target.json','deploy-control.json','control-readiness.json',
    'foundation-control.receipt.json','foundation-init.plan.json'].map(name => readPlatformJson(join(directory,name))))
  const target = readPermanentTarget(raw), configured = readPermanentTarget(config.target)
  const { scope } = target
  checkFoundationInitPlan(init)
  const approval = init.approval
  const journal = await readPlatformJson(join(directory,`foundation-init.${approval}.journal.json`))
  const prior = journal.attempts?.at(-1)?.captured?.result?.controlReceipt
  const plain = ({ acceptanceNonce: _a, initialization: _i, ...body } = {}) => body
  requireState(target.mode === 'update' && [configured.scope, config.scope, init.scope].every(value => same(value,scope)) &&
    [configured.stackIds,init.live?.handoff?.foundation?.environment && { platform:init.live.handoff.foundation.environment.stackId,
      cell:init.live.handoff.foundation.environment.cellStackId }].every(value => same(value,target.stackIds)) &&
    configured.repository === target.repository && configured.coordinationTableId === target.coordinationTableId &&
    same(configured.network,target.network) && same(configured.rds,target.rds) && same(config.target.control,raw.control) &&
    same(config.controlPreparation,controlPreparationBinding(preparation)) && journal.approval === approval &&
    journal.finished?.webDeploymentAllowed === true && prior && same(plain(prior),plain(readiness)) &&
    readiness.initialization?.approval === approval && readiness.initialization.webDeploymentAllowed === true,
  'CONTROL_IMPORT_FOUNDATION_BINDING')
  return { target, config, readiness, scope, image: init.live.image, initApproval: approval }
}

const liveBinding = live => ({ image: live.image, cluster: live.cluster, rdsGroup: live.rdsGroup, vpc: live.vpc, subnets: live.subnets,
  tableArn: live.tableArn, master: live.handoff.master, rds: live.handoff.foundation.environment.rds,
  rdsEncryptionKeyArn: live.handoff.foundation.environment.rdsEncryptionKeyArn })

async function sourceSecret({ request, createSecret, scope, phase, state, save, value, cleanup, pause }) {
  if (cleanup && (!state.secret || state.secret.cleaned)) return
  const Name = 'techlong-control-import-' + phase.id + '-' + phase.attempt
  const VersionId = phase.approval
  const Tags = [{ Key:'techlong:control-import', Value:phase.id },{ Key:'techlong:control-import-phase', Value:VersionId }]
  const read = async () => {
    try {
      const result = await request('secretsmanager','describe-secret',{ SecretId:Name })
      requireState(result.Name === Name && result.ARN?.startsWith(`arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:${Name}-`) &&
        (!state.secret?.arn || state.secret.arn === result.ARN) && Tags.every(tag => result.Tags?.some(row => row.Key === tag.Key && row.Value === tag.Value)) &&
        (result.DeletedDate || same(Object.keys(result.VersionIdsToStages ?? {}),[VersionId])), 'CONTROL_IMPORT_TEMP_SECRET_BINDING')
      return result
    } catch (error) { if (error.providerCode !== 'ResourceNotFoundException') throw error }
  }
  let actual = await read()
  if (cleanup) {
    if (actual && !actual.DeletedDate) {
      state.secret.deleteRequested = true
      await save()
      await request('secretsmanager','delete-secret',{ SecretId:actual.ARN, ForceDeleteWithoutRecovery:true })
      actual = await read()
    }
    for (let i=0; actual?.DeletedDate && i<4; i++) {
      await pause(1000)
      actual = await read()
    }
    if (!actual && (state.secret.arn || state.secret.deleteRequested || state.secret.rejected)) {
      state.secret.cleaned = true
      await save()
      return
    }
    requireState(!actual && state.secret.cleaned, 'CONTROL_IMPORT_TEMP_SECRET_RELEASE_PENDING')
    return
  }
  if (!actual) {
    requireState(!state.secret, 'CONTROL_IMPORT_TEMP_SECRET_CREATE_UNCONFIRMED')
    state.secret = { attempted:true }
    await save()
    let failure
    try { await createSecret({ Name, ClientRequestToken:VersionId, Tags, SecretString:JSON.stringify({ database_url:value }) }) }
    catch (error) {
      if (rejectedAwsWrite(error) || error.preMutation) { state.secret.rejected = true; await save() }
      if (state.secret.rejected) throw error
      failure = error
    }
    actual = await read()
    for (let i=0; !actual && i<4; i++) {
      await pause(1000)
      actual = await read()
    }
    if (!actual && failure) throw failure
  }
  requireState(state.secret && actual && !actual.DeletedDate, 'CONTROL_IMPORT_TEMP_SECRET_CREATE_UNCONFIRMED')
  state.secret.arn = actual.ARN
  await save()
  return { arn:actual.ARN, versionId:VersionId, jsonKey:'database_url' }
}

function validateCapture(captured, mode, approved) {
  const sql = captured['sql-plan'], intent = captured['sql-intent'], result = captured.result
  requireState(!intent || mode === 'apply' && sql && intent.action === 'import-control-data' && intent.planSha256 === hash(sql),
    'CONTROL_IMPORT_RESULT_BINDING')
  if (mode !== 'scan' && sql) requireState(same(sql,approved), 'CONTROL_IMPORT_RESULT_BINDING')
  if (result?.ok) requireState(sql && result.approval === hash(sql) && (mode === 'scan' ? result.outcome === 'CONTROL_IMPORT_PLAN' :
    ['CONTROL_IMPORT_INDEPENDENTLY_VERIFIED','CONTROL_IMPORT_ALREADY_PRESENT'].includes(result.outcome) && same(result.tableSha256,sql.tableSha256)),
  'CONTROL_IMPORT_RESULT_BINDING')
  return captured
}

export async function foundationImportMain(args, env = process.env) {
  if (args.length === 1 && args[0] === '--help') return { usage:[
    'npm.cmd run foundation:import-data -- <材料目录> --profile <Profile>',
    'npm.cmd run foundation:import-data -- <材料目录> --profile <Profile> --apply',
  ], source:'TECHLONG_CONTROL_IMPORT_SOURCE_URL 或仓库 .env.local 的 Neon 测试 DATABASE_URL' }
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals:true, tokens:true,
    options:{ profile:{type:'string'}, apply:{type:'boolean'}, approve:{type:'string'}, 'offline-adapter':{type:'string'} } })
  requireState(positionals.length === 1 && tokens.filter(t=>t.kind === 'option').length === Object.keys(values).length &&
    Boolean(values.profile) !== Boolean(values['offline-adapter']) && (!values.approve || values.apply), 'CONTROL_IMPORT_ARGUMENTS')
  const directory = resolve(positionals[0]), file = join(directory,journalName)
  const evidenceDirectory = join(directory,'evidence')
  const command = apply => `npm.cmd run foundation:import-data -- ${psLiteral(directory)}` +
    (values.profile ? ` --profile ${psLiteral(values.profile)}` : ` --offline-adapter ${psLiteral(resolve(values['offline-adapter']))}`) +
    (apply ? ' --apply' + (values.approve ? ` --approve ${psLiteral(values.approve)}` : '') : '')
  let approved
  const { scope, target, config, readiness, image, initApproval } = await readControlImportMaterials(directory)
  const unlock = await lock(directory)
  let interrupted = false
  const interrupt = () => { interrupted = true }
  process.on('SIGINT',interrupt)
  process.on('SIGTERM',interrupt)
  try {
    const engine = values['offline-adapter'] && resolve(values['offline-adapter'])
    const execution = engine ? { adapter:hash(await readFile(engine,'utf8')) } : { profile:values.profile }
    const adapter = engine && await (await import(pathToFileURL(engine).href)).createFoundationImportOfflineTransport?.({ config,scope })
    requireState(!engine || adapter?.request && adapter?.resolve4 && adapter?.createImportSecret, 'CONTROL_IMPORT_OFFLINE_ADAPTER_REQUIRED')
    const pause = adapter?.sleep ?? (ms=>new Promise(resolve=>setTimeout(resolve,ms)))
    const now = adapter?.now ?? Date.now
    const rawRequest = adapter && !adapter.runCli ? adapter.request : createControlImportAwsRequest({ region:scope.region,
      profile:values.profile ?? 'offline-import',run:adapter?.runCli })
    const request = guardImportAws(rawRequest, {identity:scope.principalArn,pause})
    const identity = boundIdentity(scope, await readAwsIdentity(request))
    const createSecret = adapter?.createImportSecret ?? (input => createPrivateControlSecret({profile:values.profile,scope,identity,input}))
    let journal = await optional(file)
    const scannedPlan = journal?.phases?.scan?.state.captured?.['sql-plan']
    const currentPolicy = scannedPlan?.policyRevision === importPolicyRevision
    const resumableScan = !values.apply && journal?.phases?.scan && !journal.previewApproval && !journal.phases.scan.finished &&
      (journal.phases.scan.state.run || journal.phases.scan.state.cleanupStarted)
    const unpublishedScan = currentPolicy && !values.apply && !journal?.previewApproval && journal?.phases?.scan?.finished &&
      journal.phases.scan.state.exitCode === 0 && journal.phases.scan.state.captured?.result?.ok === true
    const savedScan = currentPolicy && !values.apply && journal?.previewApproval && journal.phases.scan?.finished && !journal.phases.apply &&
      !journal.phases.verify && journal.phases.scan.state.captured?.result?.ok === true &&
      journal.phases.scan.state.captured['sql-plan']?.inventory?.blockers?.length === 0
    let inputError
    const input = await neonInput(env).catch(error => {
      if (!resumableScan && (!journal || error.message !== 'CONTROL_IMPORT_NEON_CONFIGURATION_REQUIRED')) throw error
      inputError = error
    })
    if (journal) requireState(journal.schema === schema && same(journal.scope,scope) && same(journal.identity,identity) &&
      same(journal.execution,execution) && journal.initApproval === initApproval && journal.readinessSha256 === hash(readiness) &&
      (!input || same(journal.source,input.source)), 'CONTROL_IMPORT_PLAN_SCOPE_CHANGED')
    const save = () => replaceJson(file,journal)
    let recoveredBatch

    async function archiveJournal() {
      const bytes = await readFile(file)
      requireState(/^[a-f0-9]{24}$/.test(journal.id), 'CONTROL_IMPORT_JOURNAL_BINDING')
      const path = join(evidenceDirectory,`control-data-import-${journal.id}-${hash(bytes.toString('utf8'))}-journal.json`)
      await mkdir(evidenceDirectory,{recursive:true})
      await writeFile(path, bytes, { flag:'wx', mode:0o600 }).catch(async error => {
        if (error.code !== 'EEXIST' || !bytes.equals(await readFile(path))) throw error
      })
      return path
    }

    async function inventoryCloud() {
      const approvedConfig = config.target.release?.image === image ? config : { ...config,target:{...config.target,release:undefined} }
      const live = await readControlInitTarget(request,approvedConfig,target,image,now,{ existingImageOnly:true })
      requireState(await bindControlReceipt({ receipt:readiness,scope,target,control:config.target.control,
        environment:live.handoff.foundation.environment }), 'CONTROL_IMPORT_FOUNDATION_BINDING')
      return live
    }
    async function reapDefinition(phase) {
      if (!phase?.finished || !phase.pending?.some(isAsyncDefinition)) return
      try {
        const resources = initResources(request, phase, phase.attempt, phase.state, save, pause)
        if (!await resources.readDefinitionDeletion()) {
          phase.pending = phase.pending.filter(row=>!isAsyncDefinition(row))
          await save()
        }
      } catch (error) {
        phase.definitionReadback = describePlatformError(error)
        await save()
      }
    }
    if (journal) for (const phase of [...Object.values(journal.phases), ...(journal.deferredDefinitions ?? [])]) await reapDefinition(phase)
    async function readApprovedPreview() {
      requireState(journal?.previewApproval && journal.phases.scan.finished, 'CONTROL_IMPORT_PREVIEW_REQUIRED')
      const { approval, manifest } = await readPlatformJson(join(directory,planName))
      requireState(approval === journal.previewApproval && hash(manifest) === approval && manifest.batch === journal.id &&
        manifest.schema === schema && same(manifest.scope,scope) && same(manifest.identity,identity) &&
        manifest.foundationSha256 === hash(journal.live) && manifest.programSha256 === journal.programSha256 &&
        manifest.applyProgramSha256 === journal.applyProgramSha256 &&
        manifest.initApproval === initApproval && same(manifest.database, journal.phases.scan.state.captured['sql-plan']) &&
        (!values.approve || values.approve === approval), 'CONTROL_IMPORT_APPROVAL_MISMATCH')
      requireState(!manifest.database.inventory.blockers.length,'CONTROL_IMPORT_PREVIEW_BLOCKED')
      requireState(manifest.database.policyRevision === importPolicyRevision,'CONTROL_IMPORT_PREVIEW_POLICY_CHANGED')
      return manifest.database
    }
    if (values.apply) {
      approved = await readApprovedPreview()
    } else if (!unpublishedScan && !savedScan && (journal?.previewApproval || journal?.phases.scan?.finished)) {
      const open = Object.values(journal.phases).some(phase=>!phase.finished || phase.pending.some(row=>!isAsyncDefinition(row)))
      if (journal.uncertain || open) {
        if (journal.phases.apply || journal.phases.verify) approved = await readApprovedPreview()
        throw Error('CONTROL_IMPORT_PREVIOUS_BATCH_PENDING')
      }
      await archiveJournal()
      await startBatch()
    }

    async function startBatch() {
      if (!input && inputError) throw inputError
      requireState(input && !interrupted,'CONTROL_IMPORT_NEON_CONFIGURATION_REQUIRED')
      const deferredDefinitions = [...Object.values(journal?.phases ?? {}), ...(journal?.deferredDefinitions ?? [])]
        .filter(phase=>phase.finished && phase.pending.some(isAsyncDefinition))
      const addresses = [...new Set(await (adapter?.resolve4 ?? resolve4)(input.source.host))].sort()
      requireState(addresses.length > 0 && addresses.length <= 16 && addresses.every(ip => isIPv4(ip) && !badAddress.check(ip,'ipv4')),
        'CONTROL_IMPORT_NEON_PUBLIC_DNS_REQUIRED')
      const live = await inventoryCloud()
      const id = randomBytes(12).toString('hex')
      const [files, bootstrap] = await Promise.all([controlInitFiles({importData:true}),bootstrapSource()])
      journal = { schema,id,scope,identity,execution,initApproval,readinessSha256:hash(readiness),source:input.source,addresses,
        live:liveBinding(live),programSha256:hash([files,bootstrap]),phases:{}, deferredDefinitions }
      await save()
    }
    if (!journal) await startBatch()

    async function runPhase(mode) {
      const attempt = stages.indexOf(mode)
      let phase = journal.phases[mode]
      if (phase) requireState(phase.id === journal.id && /^[a-f0-9]{24}$/.test(phase.id) && phase.attempt === attempt &&
        same(phase.scope,scope) && /^[a-f0-9-]{36}$/.test(phase.owner) &&
        phase.approval === hash([journal.id,mode,mode === 'scan' ? null : journal.previewApproval]) &&
        phase.live.vpc === journal.live.vpc && phase.live.rdsGroup === journal.live.rdsGroup &&
        phase.live.cluster === journal.live.cluster && phase.live.vpc === target.network.vpcId &&
        (!phase.state.taskStopped || phase.state.taskStopped === phase.state.run?.id), 'CONTROL_IMPORT_JOURNAL_BINDING')
      if (phase?.finished) return phase
      const running = phase?.state.run || phase?.state.cleanupStarted
      let live, files, bootstrap
      if (!running) {
        requireState(input && !interrupted,'CONTROL_IMPORT_NEON_CONFIGURATION_REQUIRED')
        ;[live,files,bootstrap] = await Promise.all([inventoryCloud(),controlInitFiles({importData:true}),bootstrapSource()])
        requireState(same(liveBinding(live),journal.live),'CONTROL_IMPORT_APPROVED_TARGET_CHANGED')
        const programSha256 = hash([files,bootstrap])
        if (programSha256 !== (mode === 'scan' ? journal.programSha256 : journal.applyProgramSha256 ?? journal.programSha256)) {
          // A lock conflict may leave a local scan record before any task or
          // write intent exists. No approved preview is replaced in this case.
          requireState(mode === 'scan' && !journal.previewApproval && !journal.uncertain &&
            Object.entries(journal.phases).every(([name, p]) => name === 'scan' && !p.finished && !p.failure &&
              !p.pending.length && !Object.keys(p.state).length), 'CONTROL_IMPORT_APPROVED_TARGET_CHANGED')
          journal.programSha256 = programSha256
          await save()
        }
      }
      if (!phase) {
        const master = live.handoff.master
        const kmsKeyArn = master.kmsKeyId === 'alias/aws/secretsmanager' ? undefined : master.kmsKeyId
        targetSecretPin(scope,{ arn:master.arn,versionId:master.versionId,jsonKey:'', ...(kmsKeyArn && { kmsKeyArn }) })
        phase = { id:journal.id,attempt,scope,approval:hash([journal.id,mode,journal.previewApproval ?? null]),owner:randomUUID(),state:{},
          live:{ cluster:live.cluster,rdsGroup:live.rdsGroup,vpc:live.vpc,subnets:live.subnets,image:live.image,repository:live.repository,
            tableArn:live.tableArn,neonIpv4:journal.addresses.map(ip=>ip+'/32'),pins:[{ ...master,...(kmsKeyArn && { kmsKeyArn }) },target.rds.ca.pin] },pending:[] }
        journal.phases[mode] = phase
        await save()
      }
      const ddb = exchanges(request,scope.coordinationTable)
      if (mode === 'scan' && resumableScan && phase.state.exitCode === 0 && !phase.state.captured) {
        const lock = await ddb.getItem(platformOperationLockKey(scope))
        requireState(lock?.approval?.S === phase.approval && lock.owner?.S === phase.owner && lock.state?.S === 'ACTIVE',
          'CONTROL_IMPORT_SCAN_LOCK_BINDING')
        phase.taskIdentityEvidence = await confirmStoppedImportScan(request,phase,journal)
        await save()
      }
      const coordination = coordinator(ddb,phase,phase)
      await coordination.acquire()
      const secretOptions = {request,createSecret,scope,phase,state:phase.state,save,value:input?.value,pause}
      let failure, result
      if (!running) {
        try {
          const pinned = await sourceSecret(secretOptions)
          phase.live.pins = [...phase.live.pins.slice(0,2),pinned]
          await save()
        } catch (error) { failure = describePlatformError(error) }
      }
      if (!failure) {
        const validate = captured => {
          if (mode === 'scan' && phase.state.exitCode === 0) validateSuccessfulImportScan(captured,phase,journal,readiness)
          return validateCapture(captured,mode,approved)
        }
        if (phase.state.captured) validate(phase.state.captured)
        let persisted = phase.state.captured
        const savePhase = async () => { await save(); persisted = phase.state.captured }
        const cleanup = importCleanupRequests(importResultRequests(request,phase,()=>Boolean(persisted)),phase,pause)
        result = await attemptInit({request:cleanup.request,plan:phase,state:phase.state,save:savePhase,files,bootstrap,now,pause,interrupted:()=>interrupted,
          permitted:Boolean(files),attempt,job:{ work:{ operation:'control-import', mode, config, readiness, environment:{
            rds:journal.live.rds, rdsEncryptionKeyArn:journal.live.rdsEncryptionKeyArn }, master:phase.live.pins[0],
          sourcePin:phase.live.pins.at(-1),sourceBinding:journal.source,addresses:journal.addresses,approved },
          validate } })
        if (cleanup.absenceVerified) result.pending = result.pending.filter(row=>row.step !== 'SECURITY_GROUP_ENI_PUBLIC_IPV4' ||
          row.code !== 'CONTROL_INIT_CREATE_RESULT_UNCONFIRMED')
        phase.state.pending = result.pending
        phase.state.cleaned = !result.pending.length
      }
      phase.pending = result?.pending ?? []
      phase.failure = result?.failure ?? failure ?? phase.failure
      if (!phase.state.run || phase.state.taskStopped || phase.state.run.rejected) {
        try { await sourceSecret({ ...secretOptions,cleanup:true }) }
        catch (error) { phase.pending.push({step:'NEON_SECRET',...describePlatformError(error)}) }
      }
      if (phase.pending.every(isAsyncDefinition)) {
        await coordination.release()
        phase.finished = true
      }
      await save()
      return phase
    }

    const writePlan = async phase => {
      validateSuccessfulImportScan(phase.state.captured,phase,journal,readiness)
      if (recoveredBatch?.reusedScanResult || unpublishedScan) {
        const currentProgram = hash(await Promise.all([controlInitFiles({importData:true}),bootstrapSource()]))
        if (currentProgram !== journal.programSha256) journal.applyProgramSha256 = currentProgram
      }
      const database = phase.state.captured['sql-plan']
      requireState(database.policyRevision === importPolicyRevision,'CONTROL_IMPORT_PREVIEW_POLICY_CHANGED')
      const manifest = { schema,batch:journal.id,scope,identity,source:journal.source,image,addresses:journal.addresses,database,
        initApproval,foundationSha256:hash(journal.live),programSha256:journal.programSha256,
        ...(journal.applyProgramSha256 && {applyProgramSha256:journal.applyProgramSha256}),
        estimate:{ ...controlTaskCost(scope.region), expectedTasks:2, maximumTasksWithReadback:3 } }
      const approval = hash(manifest)
      if (savedScan) requireState(approval === journal.previewApproval, 'CONTROL_IMPORT_APPROVAL_MISMATCH')
      await mkdir(join(directory,'evidence'),{recursive:true})
      await writeNew(join(directory,'evidence',`control-data-import-${approval}-plan.json`),{approval,manifest})
        .catch(error=>{if(error.code !== 'EEXIST') throw error})
      await replaceJson(join(directory,planName),{approval,manifest})
      journal.previewApproval = approval
      await save()
      return { approval, planFile:join(directory,planName), source:database.source,
        target:{ ...database.target, account:scope.account, region:scope.region, instance:journal.live.rds.identifier },
        image, ...database.inventory, reusedSha256:database.reusedSha256, acceptanceSha256:database.acceptanceSha256, estimate:manifest.estimate }
    }
    if (resumableScan) {
      const previous = journal.phases.scan
      recoveredBatch = { batch:journal.id, originalJournal:await archiveJournal(), databaseFailure:databaseFailure(previous),
        originalCleanup:previous.pending.map(row=>importCleanupDiagnostic(row,previous)), newTasksDuringCleanup:0 }
    }
    let phase = await runPhase(values.apply ? 'apply' : 'scan')
    if (recoveredBatch) {
      recoveredBatch.lockReleased = Boolean(phase.finished)
      recoveredBatch.reusedScanResult = Boolean(phase.finished && phase.state.captured?.result?.ok)
      if (phase.taskIdentityEvidence) recoveredBatch.taskIdentityEvidence = phase.taskIdentityEvidence
      if (phase.finished && !recoveredBatch.reusedScanResult) {
        recoveredBatch.cleanupJournal = await archiveJournal()
        await startBatch()
        phase = await runPhase('scan')
      }
    }
    let result = phase.state.captured?.result
    if (values.apply && phase.finished && (!result || result.hold === true) && phase.state.captured?.['sql-intent']) {
      journal.uncertain = true
      await save()
      phase = await runPhase('verify')
      result = phase.state.captured?.result
    }
    const databaseVerified = Boolean(values.apply && result?.ok)
    if (databaseVerified) journal.uncertain = false
    const cleanupRows = (p, mode) => (p?.pending ?? []).map(row=>({mode,...importCleanupDiagnostic(row,p)}))
    const pending = [...stages.flatMap(mode => cleanupRows(journal.phases[mode],mode)),
      ...(journal.deferredDefinitions ?? []).flatMap(p=>cleanupRows(p,'prior-batch'))]
    const clean = !pending.length
    const blockingCleanup = pending.some(row=>!isAsyncDefinition(row))
    const scanReadback = !values.apply && phase.state.exitCode === 0 && pending.find(row=>row.mode === 'scan' && row.step === 'RESULT_READBACK')
    const commitUnconfirmed = Boolean(journal.uncertain || values.apply && journal.phases.apply.state.captured?.['sql-intent'] &&
      (!result || result.hold))
    const previewStatus = values.apply ? 'SUCCESS' : result?.ok ?
      (!phase.finished ? 'PENDING' : phase.state.captured['sql-plan'].inventory.blockers.length ? 'BLOCKED' : 'SUCCESS') :
      result || phase.finished ? 'FAILED' : 'PENDING'
    const base = { batch:journal.id, databaseVerified, previewStatus, importStatus:!values.apply ? 'NOT_STARTED' : databaseVerified ? 'VERIFIED' :
      commitUnconfirmed ? 'COMMIT_UNCONFIRMED' : result || phase.finished ? 'FAILED' : 'PENDING',
      cleanupStatus:clean ? 'COMPLETE' : blockingCleanup ? 'PENDING' : 'TASK_DEFINITION_ASYNC', cleanupComplete:clean,
      canRepreview:!blockingCleanup && !commitUnconfirmed && Boolean(phase.finished), pending,
      tasks:Object.values(journal.phases).filter(p=>p.state.run && !p.state.run.rejected).length,
      next:command(values.apply || previewStatus === 'SUCCESS'),
      ...(scanReadback && { resultRecoveryStatus:invalidScanResult.has(scanReadback.code) ? 'UNUSABLE' : 'RETRY_READBACK',
        rescanRequired:invalidScanResult.has(scanReadback.code) }),
      ...(result?.connections && {connections:result.connections}), ...(recoveredBatch && {recoveredBatch}) }
    let output
    if (!values.apply && phase.finished && result?.ok) {
      const preview = await writePlan(phase)
      output = { ok:!preview.blockers.length,outcome:preview.blockers.length ? 'CONTROL_IMPORT_PREVIEW_BLOCKED' : 'CONTROL_IMPORT_PLAN',...base,...preview }
    } else {
      output = { ok:databaseVerified && pending.every(isAsyncDefinition), outcome:databaseVerified ? result.outcome :
        journal.uncertain ? 'CONTROL_IMPORT_COMMIT_UNCONFIRMED' : phase.finished ? 'CONTROL_IMPORT_STOPPED' : 'CONTROL_IMPORT_CLEANUP_PENDING',
      ...base, ...(result?.code && {code:result.code}),
      ...(phase.failure && {failure:importCleanupDiagnostic(phase.failure,phase)}),
      ...(databaseFailure(journal.phases.apply ?? phase) && {databaseFailure:databaseFailure(journal.phases.apply ?? phase)}),
      ...(phase === journal.phases.verify && databaseFailure(phase) && {readbackFailure:databaseFailure(phase)}),
      ...(result?.rollbackConfirmed && {rollbackConfirmed:true}),
      ...(databaseVerified && { tables:result.tables, tableSha256:result.tableSha256, readback:result.readback,
        sourceRows:result.sourceRows,insertRows:result.insertRows,reusedRows:result.reusedRows,duplicateRows:result.duplicateRows,
        conflictRows:result.conflictRows,excludedTables:result.excludedTables,excludedTableCount:result.excludedTableCount,blockers:result.blockers }) }
      await save()
    }
    await mkdir(evidenceDirectory,{recursive:true})
    const evidence = join(evidenceDirectory,`control-data-import-${journal.id}-${hash(output)}-result.json`)
    await writeNew(evidence,output).catch(error=>{if(error.code !== 'EEXIST') throw error})
    return { ...output,evidence }
  } catch (error) {
    error.importNext = command(Boolean(approved))
    throw error
  } finally {
    process.removeListener('SIGINT',interrupt)
    process.removeListener('SIGTERM',interrupt)
    await unlock()
  }
}

if (isEntryPoint(import.meta.url)) {
  const args = process.argv.slice(2)
  await printControlImport(()=>['plan','apply','--local-help'].includes(args[0]) ?
    importControlTestDataMain(args[0] === '--local-help' ? ['--help'] : args) : foundationImportMain(args))
}
