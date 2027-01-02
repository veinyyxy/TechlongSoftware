import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, readAwsIdentity, requireState, runPlatformCli } from './permanent-cli.mjs'
import { readPermanentTarget, targetReleaseInputs } from './permanent-target.mjs'
import { checkFoundationPreparationReceipt } from './foundation-prepare-receipt.mjs'
import { checkManagedControlPreparation, managedAcceptanceToken } from './control-preparation-runtime.mjs'
import { reconcileControlInit } from './prepare-foundation-init.mjs'
import { assertIncrementalTarget, deploymentHistoryStatus, preserveDeployment, recordVerifiedDeployment } from './deployment-history.mjs'
import { dirname } from 'node:path'

async function createDeploymentAdapter({ config, scope, request, transport, historicalAcceptance, approvedDetails }) {
  const { createPermanentCloud } = await import('./permanent-cloud.mjs')
  const {
    bindControlReceipt, requireWebAdminReadiness, validateControlReceiptTarget, verifyControlSecretPins, verifyPlatformWebsite, verifyStripeDrainingPayments,
  } = await import('./permanent-acceptance.mjs')
  const target = config.target && readPermanentTarget(config.target)
  requireState(target || transport, 'LEGACY_PLATFORM_DEPLOYMENT_HISTORICAL_ONLY')
  requireState(transport || target.mode !== 'update' || config.controlPreparation, 'DEPLOYMENT_UPDATE_CONTROL_PREPARATION_REQUIRED')
  const inputs = target ? { network: target.network, databases: target.rds, roles: target.roles,
    ...targetReleaseInputs(config.target, target) } : config.inputs
  if (target) validateControlReceiptTarget(config.controlReceipt, target, inputs.control)
  const requireAdminReadiness = Boolean(target && inputs.release && !historicalAcceptance && (!approvedDetails || approvedDetails.web))
  if (requireAdminReadiness && config.controlReceipt) await requireWebAdminReadiness(config.controlReceipt, target)
  const initialization = config.controlReceipt?.initialization
  requireState(!initialization || initialization.webDeploymentAllowed === true, 'CONTROL_INIT_WEB_DEPLOYMENT_BLOCKED')
  const managed = target && checkManagedControlPreparation(config, target)
  const prepared = config.foundationPreparation && checkFoundationPreparationReceipt(config.foundationPreparation, target)
  const websiteOptions = async nonce => ({
    fetch: transport?.fetch,
    sessionCookie: managed && config.controlReceipt?.acceptanceNonce ? 'saas_session=' + await managedAcceptanceToken(request, target, inputs.control, managed,
      nonce ?? config.controlReceipt.acceptanceNonce) : transport?.sessionCookie,
    configuredOrigin: target && 'https://' + target.edge.domain,
  })
  const cloud = createPermanentCloud({ scope, inputs, target, request, sleep: transport?.sleep, now: transport?.now, foundationPreparation: prepared,
    verifyStripeDrain: async ({ mode, taskArn, taskDefinitionArn }) => verifyStripeDrainingPayments({
      domain: target.edge.domain, record: config.controlReceipt.record, mode, taskArn, taskDefinitionArn,
    }, await websiteOptions()) })
  return {
    ...cloud,
    identity: () => readAwsIdentity(request),
    bindControl: async environment => {
      const args = { receipt: config.controlReceipt, scope, environment, control: inputs.control, target, requireAdminReadiness }
      const binding = await bindControlReceipt(args)
      if (binding) await verifyControlSecretPins({ request, scope, control: args.control, target, enableOpening: Boolean(target?.firstOpen) })
      return binding
    },
    verifyWebsite: async (params, nonce) => verifyPlatformWebsite(params, await websiteOptions(nonce)),
  }
}

function imageDigest(image) {
  return image?.match(/(?:^|@)(sha256:[a-f0-9]{64})$/u)?.[1]
}

function sameRelease(left, right) {
  return Boolean(left && right && left.domain === right.domain &&
    (!left.image || !right.image || left.image === right.image) &&
    imageDigest(left.imageDigest ?? left.image) === imageDigest(right.imageDigest ?? right.image))
}

function sameDatabase(left, right) {
  return Boolean(left?.rds && right?.rds && left.stackId === right.stackId && hash(left.rds) === hash(right.rds))
}

const actions = { noop: 'NO_CHANGE', create: 'CREATE', update: 'UPDATE', Add: 'CREATE', Modify: 'UPDATE', Remove: 'DELETE' }
function previewResources(scope, foundation, web) {
  const entries = [...foundation.stacks, ...(web ? [web] : [])]
  return entries.flatMap(stage => {
    const ids = new Set([...Object.keys(stage.target.Resources), ...Object.keys(stage.changes)])
    return [...ids].sort().map(id => ({ stack: stage.name, stage: stage.kind, resource: id, environment: scope.environment,
      action: stage.kind === 'web' && id === 'Service' && stage.changes[id] === 'Modify' ? 'ROLLING_UPDATE' : actions[stage.changes[id]] ?? 'NO_CHANGE',
      actual: stage.before?.bindings?.[id] ?? null, target: stage.target.Resources[id] ?
        { type: stage.target.Resources[id].Type, sha256: hash(stage.target.Resources[id]) } : null,
      reason: stage.changes[id] ? 'APPROVED_TEMPLATE_COMPARISON' : 'OBSERVED_MATCH',
      replacement: stage.kind === 'web' && id === 'TaskDefinition' && stage.changes[id] === 'Modify' ? 'ECS_REVISION' : null,
      serviceImpact: stage.kind === 'web' && id === 'Service' && stage.changes[id] === 'Modify' ? 'ROLLING' : null,
      cost: !stage.changes[id] ? 'NO_INCREMENT' : stage.kind === 'web' ? 'ROLLING_USAGE_ONLY' : 'CHECK_RESOURCE_PRICING' }))
  })
}

function incrementalBlockers(foundation, web, active) {
  if (!active) return []
  const outside = foundation.stacks.filter(stage => stage.action !== 'noop').flatMap(stage =>
    (Object.keys(stage.changes).length ? Object.keys(stage.changes) : ['stack']).map(id => ({ id: `${stage.name}/${id}`, code: 'INCREMENTAL_INFRASTRUCTURE_CHANGE' })))
  if (web) for (const [id, action] of Object.entries(web.changes)) {
    if (!['Service', 'TaskDefinition'].includes(id) || action !== 'Modify') outside.push({ id, code: 'INCREMENTAL_WEB_RESOURCE_CHANGE' })
  }
  return outside
}

function actualReleaseMatches(history, environment, release) {
  return Boolean(history && release) && history.taskDefinitionArn === release.taskDefinitionArn && history.serviceArn === release.serviceArn &&
    history?.imageDigest === release?.imageDigest && history?.rdsResourceId === environment?.rds?.resourceId
}

async function planDeployment({ adapter, scope, config, followup }) {
  const prerequisites = await adapter.preflight?.()
  if (prerequisites?.blockers.length) return { blocked: true, prerequisites, blockers: prerequisites.blockers }
  const { environment, release } = await adapter.inspect()
  const foundation = await adapter.prepareEnvironment()
  const active = Boolean(release && config.controlPreparation)
  const blockers = incrementalBlockers(foundation, null, active)
  if (active && !followup?.historyVersion) blockers.push({ id: 'history', code: 'DEPLOYMENT_HISTORY_BASELINE_REQUIRED' })
  if (active && followup?.priorWeb && !actualReleaseMatches(followup.priorWeb, environment, release)) {
    blockers.push({ id: 'web', code: 'DEPLOYMENT_HISTORY_LIVE_RELEASE_CHANGED' })
  }
  if (blockers.length) return { blocked: true, prerequisites, blockers, resources: previewResources(scope, foundation, null) }
  const binding = environment?.ready ? await adapter.bindControl(environment) : null
  const web = binding && foundation.action === 'noop'
    ? await adapter.prepareWeb({ environment, receipt: binding })
    : null
  const webBlockers = incrementalBlockers(foundation, web, active)
  const tracked = config.target && { deploymentMode: config.target.mode === 'install' || config.controlPreparation && !active ? 'INSTALL' :
    web?.action === 'noop' && foundation.action === 'noop' ? 'ALREADY_READY' : 'UPDATE', resources: previewResources(scope, foundation, web),
    ...(followup?.historyVersion && { historyVersion: followup.historyVersion }) }
  if (webBlockers.length) return { blocked: true, prerequisites, blockers: webBlockers, ...tracked }
  return {
    environment, previousRelease: release, foundation, binding, web, ...(prerequisites && { prerequisites }),
    ...tracked,
    next: web ? 'VERIFY_OR_PUBLISH_WEB' : 'PREPARE_ENVIRONMENT_AND_CHECK_CONTROL_READINESS',
  }
}

async function confirmDeploymentPlan({ adapter, approval, config, followup }, approved) {
  if (!adapter.preflight) return
  const current = await adapter.preflight({ foundation: approved.foundation, token: approval })
  requireState(!current.blockers.length && hash(current.evidence) === hash(approved.prerequisites?.evidence ?? null),
    'APPROVED_PREREQUISITES_CHANGED')
  await adapter.confirmApprovedFoundation(approved.foundation, config.controlPreparation && approved.web)
  if (config.controlPreparation && approved.previousRelease) {
    const observed = await adapter.inspect()
    // Accept the exact approved plan on replay after the live target has
    // already reached and recorded the candidate.
    requireState(followup?.historyVersion === approved.historyVersion ||
      followup?.historyApproval === approval, 'DEPLOYMENT_HISTORY_APPROVAL_CHANGED')
    const candidateAlreadyApplied = sameRelease(observed.release, approved.web) &&
      hash(observed.release?.definition ?? null) === hash(approved.web?.target?.Resources?.TaskDefinition?.Properties ?? null)
    requireState(actualReleaseMatches(followup?.priorWeb, observed.environment, observed.release) ||
      candidateAlreadyApplied, 'DEPLOYMENT_HISTORY_LIVE_RELEASE_CHANGED')
    requireState(!incrementalBlockers(approved.foundation, approved.web, Boolean(observed.release)).length,
      'DEPLOYMENT_INCREMENTAL_SCOPE_CHANGED')
  }
  if (approved.web) {
    const { environment } = await adapter.inspect()
    const binding = await adapter.bindControl(environment)
    requireState(binding && hash(binding) === hash(approved.binding), 'APPROVED_CONTROL_READINESS_CHANGED')
    const currentWeb = await adapter.prepareWeb({ environment, receipt: binding })
    requireState(hash(currentWeb) === hash(approved.web) || (currentWeb.action === 'noop' &&
      currentWeb.targetSha256 === approved.web.targetSha256 && sameRelease(currentWeb, approved.web) &&
      hash(currentWeb.executionRole ?? null) === hash(approved.web.executionRole ?? null) &&
      hash(currentWeb.firstOpenInputs ?? null) === hash(approved.web.firstOpenInputs ?? null) &&
      hash(currentWeb.openingIam ?? null) === hash(approved.web.openingIam ?? null)), 'WEB_PLAN_CHANGED')
  }
}

async function verifyPublished(adapter, observation, stage, binding) {
  const { environment, release } = observation
  requireState(environment?.ready && release && imageDigest(release.imageDigest ?? release.image), 'WEB_RELEASE_NOT_OBSERVED')
  if (stage) {
    requireState(sameRelease(release, stage), 'WEB_RELEASE_BINDING_MISMATCH')
  }
  const runtime = await adapter.verifyWeb({ stage, environment, release })
  requireState(runtime?.verified === true, 'WEB_RUNTIME_NOT_VERIFIED')
  const readiness = release.definition?.ContainerDefinitions?.find(row => row.Name === 'web')?.Environment
    ?.some(row => row.Name === 'TECHLONG_PLATFORM_WEB_READINESS' && row.Value === 'v1')
  const website = await adapter.verifyWebsite({ domain: release.domain, record: binding.record, readiness })
  requireState(website?.verified === true, 'WEB_OR_CONTROL_READBACK_FAILED')
  return { runtime, website }
}

async function applyDeployment({ adapter }, approved, effects) {
  let stage = 'ENVIRONMENT'
  let writes = 0
  let observed
  let binding
  const applyStage = target => adapter.applyStage(target, {
    token: effects.approval,
    resuming: effects.resuming,
    writeOnce: (id, input, effect) => effects.writeOnce(id, input, () => {
      writes++
      return effect()
    }),
  })
  const result = (ok, outcome, fields = {}) => ({
    ok, outcome, stage, writes, automaticCleanup: false,
    ...(approved.deploymentMode && { deploymentMode: effects.resuming ? 'RESUME' : approved.deploymentMode }),
    ...(adapter.completedStages && { completedStages: adapter.completedStages() }), ...fields,
    ...(adapter.rolloutReadback && { rolloutReadback: adapter.rolloutReadback() }),
  })
  try {
    if (approved.foundation.action === 'noop' && approved.web && adapter.confirmApprovedFoundation) {
      await adapter.confirmApprovedFoundation(approved.foundation, approved.historyVersion && approved.web)
    } else await applyStage(approved.foundation)
    const environmentReadback = await adapter.inspect()
    requireState(environmentReadback.environment?.ready, 'ENVIRONMENT_NOT_VERIFIED')
    if (approved.environment?.ready) {
      requireState(sameDatabase(environmentReadback.environment, approved.environment), 'SHARED_DATABASE_BINDING_CHANGED')
    }
    stage = 'CONTROL_READINESS'
    binding = await adapter.bindControl(environmentReadback.environment)
    if (!approved.web) {
      return result(false, binding ? 'ENVIRONMENT_READY_NEW_WEB_PLAN_REQUIRED' : 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED', {
        environment: environmentReadback.environment, hold: false, stageCompleted: true, deploymentCompleted: false,
        message: binding ? '平台基础设施及控制库就绪，等待 Web 发布计划。' : '平台基础设施部署成功，等待控制数据库初始化。',
        nextStep: binding ? 'deploy.mjs plan' : 'foundation:control',
      })
    }
    requireState(binding && hash(binding) === hash(approved.binding), 'APPROVED_CONTROL_READINESS_CHANGED')
    stage = 'WEB_PUBLISH'
    const current = await adapter.prepareWeb({ environment: environmentReadback.environment, receipt: binding })
    if (hash(current) === hash(approved.web)) {
      if (approved.web.action !== 'noop') await applyStage(approved.web)
    } else {
      // Prior apply might have reached the exact intended state without returning an acknowledgement.
      requireState(approved.web.action !== 'noop' && current.action === 'noop' &&
        current.domain === approved.web.domain && current.image === approved.web.image &&
        current.targetSha256 && current.targetSha256 === approved.web.targetSha256, 'WEB_PLAN_CHANGED')
    }
    stage = 'ACCEPTANCE'
    observed = await adapter.inspect()
    requireState(sameDatabase(observed.environment, environmentReadback.environment), 'SHARED_DATABASE_BINDING_CHANGED')
    const proof = await verifyPublished(adapter, observed, approved.web, binding)
    return result(true, writes ? 'DEPLOYED' : 'ALREADY_READY', {
      url: 'https://' + observed.release.domain, imageDigest: imageDigest(observed.release.imageDigest ?? observed.release.image),
      controlDatabase: { instance: observed.environment.rds.resourceId, database: 'techlong_control', receiptSha256: binding.receiptSha256 },
      environment: observed.environment, ...proof,
    })
  } catch (error) {
    try {
      observed = await adapter.inspect()
      const overlapUnconfirmed = /^PLATFORM_PERMANENT_WEB_ROLLOUT_/.test(errorCode(error))
      if (stage === 'WEB_PUBLISH' && !overlapUnconfirmed && binding && sameDatabase(observed.environment, approved.environment) &&
        sameRelease(observed.release, approved.web)) {
        const actual = await adapter.prepareWeb({ environment: observed.environment, receipt: binding })
        if (actual.action === 'noop' && actual.targetSha256 && actual.targetSha256 === approved.web.targetSha256) {
          const proof = await verifyPublished(adapter, observed, approved.web, binding)
          return result(true, 'DEPLOYED_CONFIRMED_BY_READBACK', {
            url: 'https://' + observed.release.domain, imageDigest: imageDigest(observed.release.imageDigest ?? observed.release.image),
            controlDatabase: { instance: observed.environment.rds.resourceId, database: 'techlong_control', receiptSha256: binding.receiptSha256 },
            environment: observed.environment, ...proof,
          })
        }
      }
      if (binding && (stage === 'WEB_PUBLISH' || stage === 'ACCEPTANCE') && approved.previousRelease &&
        observed.release?.stackStatus === 'UPDATE_ROLLBACK_COMPLETE' && sameRelease(observed.release, approved.previousRelease) &&
        observed.release.taskDefinitionArn === approved.previousRelease.taskDefinitionArn &&
        observed.release.serviceArn === approved.previousRelease.serviceArn &&
        hash(observed.release.definition ?? null) === hash(approved.previousRelease.definition ?? null) &&
        sameDatabase(observed.environment, approved.environment)) {
        const proof = await verifyPublished(adapter, observed, null, binding)
        return result(false, 'ROLLED_BACK', { code: errorCode(error), release: observed.release, hold: false, ...proof })
      }
    } catch (readbackError) {
      return result(false, 'RESULT_UNCONFIRMED', { code: errorCode(error), ...(error.awsDiagnostic && { aws: error.awsDiagnostic }),
        ...(error.stackDiagnostic && { stack: error.stackDiagnostic }),
        readbackCode: errorCode(readbackError),
        ...(readbackError.stackDiagnostic && { readbackStack: readbackError.stackDiagnostic }),
        hold: writes > 0 || errorCode(error) === 'WRITE_ALREADY_ATTEMPTED_INSPECT' || undefined })
    }
    return result(false, 'RESULT_UNCONFIRMED', { code: errorCode(error), ...(error.awsDiagnostic && { aws: error.awsDiagnostic }),
      ...(error.stackDiagnostic && { stack: error.stackDiagnostic }), observed,
      hold: writes > 0 || errorCode(error) === 'WRITE_ALREADY_ATTEMPTED_INSPECT' || observed?.unsettled === true || undefined })
  }
}

async function resumeAcceptance(context) {
  const { adapter, expected } = context
  const { recoverWebAcceptance } = await import('./web-acceptance-recovery.mjs')
  const approved = expected.details
  return recoverWebAcceptance({ ...context, directoryLocked: Boolean(context.config.controlPreparation) }, {
    observe: async () => {
      const prerequisites = await adapter.preflight()
      requireState(!prerequisites.blockers.length && hash(prerequisites.evidence) === hash(approved.prerequisites?.evidence),
        'APPROVED_PREREQUISITES_CHANGED')
      const foundation = await adapter.prepareEnvironment()
      const cell = foundation.stacks.find(stage => stage.side === 'cell')
      const plannedCell = approved.foundation.stacks.find(stage => stage.side === 'cell')
      requireState(foundation.action === 'noop' && cell && plannedCell && hash(cell) === hash(plannedCell),
        'WEB_ACCEPTANCE_RECOVERY_FOUNDATION_CHANGED')
      const observed = await adapter.inspect()
      requireState(observed.environment?.ready && sameDatabase(observed.environment, approved.environment) &&
        sameRelease(observed.release, approved.web), 'WEB_ACCEPTANCE_RECOVERY_RELEASE_CHANGED')
      const binding = await adapter.bindControl(observed.environment)
      requireState(binding && hash(binding) === hash(approved.binding), 'APPROVED_CONTROL_READINESS_CHANGED')
      const current = await adapter.prepareWeb({ environment: observed.environment, receipt: binding })
      requireState(current.action === 'noop' && current.targetSha256 && current.targetSha256 === approved.web.targetSha256 &&
        sameRelease(current, approved.web), 'WEB_ACCEPTANCE_RECOVERY_RELEASE_CHANGED')
      const runtime = await adapter.verifyWeb({ stage: approved.web, ...observed })
      requireState(runtime?.verified === true, 'WEB_RUNTIME_NOT_VERIFIED')
      return { observed, binding, runtime }
    },
    verify: async ({ observed, binding, runtime }, nonce) => {
      const website = await adapter.verifyWebsite({ domain: observed.release.domain, record: binding.record }, nonce)
      requireState(website?.verified === true, 'WEB_OR_CONTROL_READBACK_FAILED')
      return { runtime, website }
    },
  })
}

export function permanentDeployMain(argv = process.argv.slice(2)) {
  if (argv[0] === 'history') {
    requireState(argv.length === 2, 'DEPLOYMENT_HISTORY_DIRECTORY_REQUIRED')
    return deploymentHistoryStatus(argv[1])
  }
  const recovery = argv[0] === 'recover-acceptance'
  return runPlatformCli({
    operation: 'deploy', argv: recovery ? ['apply', ...argv.slice(1)] : argv,
    createAdapter: args => createDeploymentAdapter({ ...args, historicalAcceptance: recovery }), plan: planDeployment, apply: applyDeployment,
    ...(recovery && { recoverAcceptance: resumeAcceptance }),
    lockMaterials: async (config, directory) => {
      if (!config.controlPreparation) return
      const { lock } = await import('./prepare-foundation.mjs')
      return lock(directory)
    },
    preflightApproved: confirmDeploymentPlan,
    afterIdentity: async ({ config, ...context }) => {
      let history
      if (config.controlPreparation) {
        history = await preserveDeployment(context.directory, readPermanentTarget(config.target), context.evidence)
        assertIncrementalTarget(history, config.target)
      }
      const controlInitCleanup = await reconcileControlInit({ ...context, receipt: config.controlReceipt, directoryLocked: Boolean(config.controlPreparation) })
      return { ...(controlInitCleanup && { controlInitCleanup }), ...(history && {
        historyVersion: history.manifest.version, historyApproval: history.manifest.approval,
        priorWeb: { taskDefinitionArn: history.manifest.taskDefinitionArn, serviceArn: history.manifest.serviceArn,
          imageDigest: history.manifest.imageDigest, rdsResourceId: history.manifest.rdsResourceId },
      }) }
    },
    afterResult: ({ configPath, planPath, resultPath }) => recordVerifiedDeployment(dirname(configPath), configPath, planPath, resultPath),
  })
}
