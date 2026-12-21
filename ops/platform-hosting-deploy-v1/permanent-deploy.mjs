import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, readAwsIdentity, requireState, runPlatformCli } from './permanent-cli.mjs'
import { readPermanentTarget, targetReleaseInputs } from './permanent-target.mjs'
import { checkFoundationPreparationReceipt } from './foundation-prepare-receipt.mjs'

async function createDeploymentAdapter({ config, scope, request, transport }) {
  const { createPermanentCloud } = await import('./permanent-cloud.mjs')
  const {
    bindControlReceipt, validateControlReceiptTarget, verifyControlSecretPins, verifyPlatformWebsite,
  } = await import('./permanent-acceptance.mjs')
  const target = config.target && readPermanentTarget(config.target)
  requireState(target || transport, 'LEGACY_PLATFORM_DEPLOYMENT_HISTORICAL_ONLY')
  const inputs = target ? { network: target.network, databases: target.rds, roles: target.roles,
    ...targetReleaseInputs(config.target, target) } : config.inputs
  if (target) validateControlReceiptTarget(config.controlReceipt, target, inputs.control)
  const prepared = config.foundationPreparation && checkFoundationPreparationReceipt(config.foundationPreparation, target)
  const cloud = createPermanentCloud({ scope, inputs, target, request, sleep: transport?.sleep, foundationPreparation: prepared })
  return {
    ...cloud,
    identity: () => readAwsIdentity(request),
    bindControl: async environment => {
      const args = { receipt: config.controlReceipt, scope, environment, control: inputs.control, target }
      const binding = await bindControlReceipt(args)
      if (binding) await verifyControlSecretPins({ request, scope, control: args.control, target, enableOpening: Boolean(target?.firstOpen) })
      return binding
    },
    verifyWebsite: params => verifyPlatformWebsite(params, { fetch: transport?.fetch, sessionCookie: transport?.sessionCookie,
      configuredOrigin: target && 'https://' + target.edge.domain }),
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

async function planDeployment({ adapter }) {
  const prerequisites = await adapter.preflight?.()
  if (prerequisites?.blockers.length) return { blocked: true, prerequisites, blockers: prerequisites.blockers }
  const { environment, release } = await adapter.inspect()
  const foundation = await adapter.prepareEnvironment()
  const binding = environment?.ready ? await adapter.bindControl(environment) : null
  const web = binding && foundation.action === 'noop'
    ? await adapter.prepareWeb({ environment, receipt: binding })
    : null
  return {
    environment, previousRelease: release, foundation, binding, web, ...(prerequisites && { prerequisites }),
    next: web ? 'VERIFY_OR_PUBLISH_WEB' : 'PREPARE_ENVIRONMENT_AND_CHECK_CONTROL_READINESS',
  }
}

async function confirmDeploymentPlan({ adapter, approval }, approved) {
  if (!adapter.preflight) return
  const current = await adapter.preflight({ foundation: approved.foundation, token: approval })
  requireState(!current.blockers.length && hash(current.evidence) === hash(approved.prerequisites?.evidence ?? null),
    'APPROVED_PREREQUISITES_CHANGED')
  await adapter.confirmApprovedFoundation(approved.foundation)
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
  const website = await adapter.verifyWebsite({ domain: release.domain, record: binding.record })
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
    writeOnce: (id, input, effect) => effects.writeOnce(id, input, () => {
      writes++
      return effect()
    }),
  })
  const result = (ok, outcome, fields = {}) => ({
    ok, outcome, stage, writes, automaticCleanup: false, ...fields,
  })
  try {
    await applyStage(approved.foundation)
    const environmentReadback = await adapter.inspect()
    requireState(environmentReadback.environment?.ready, 'ENVIRONMENT_NOT_VERIFIED')
    if (approved.environment?.ready) {
      requireState(sameDatabase(environmentReadback.environment, approved.environment), 'SHARED_DATABASE_BINDING_CHANGED')
    }
    stage = 'CONTROL_READINESS'
    binding = await adapter.bindControl(environmentReadback.environment)
    if (!approved.web) {
      return result(false, binding ? 'ENVIRONMENT_READY_NEW_WEB_PLAN_REQUIRED' : 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED', {
        environment: environmentReadback.environment, hold: false,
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
      if (stage === 'WEB_PUBLISH' && binding && sameDatabase(observed.environment, approved.environment) &&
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
        sameDatabase(observed.environment, approved.environment)) {
        const proof = await verifyPublished(adapter, observed, null, binding)
        return result(false, 'ROLLED_BACK', { code: errorCode(error), release: observed.release, hold: false, ...proof })
      }
    } catch (readbackError) {
      return result(false, 'RESULT_UNCONFIRMED', { code: errorCode(error), ...(error.awsDiagnostic && { aws: error.awsDiagnostic }),
        readbackCode: errorCode(readbackError),
        hold: writes > 0 || errorCode(error) === 'WRITE_ALREADY_ATTEMPTED_INSPECT' || undefined })
    }
    return result(false, 'RESULT_UNCONFIRMED', { code: errorCode(error), ...(error.awsDiagnostic && { aws: error.awsDiagnostic }), observed,
      hold: writes > 0 || errorCode(error) === 'WRITE_ALREADY_ATTEMPTED_INSPECT' || observed?.unsettled === true || undefined })
  }
}

export function permanentDeployMain(argv = process.argv.slice(2)) {
  return runPlatformCli({
    operation: 'deploy', argv, createAdapter: createDeploymentAdapter, plan: planDeployment, apply: applyDeployment,
    preflightApproved: confirmDeploymentPlan,
  })
}
