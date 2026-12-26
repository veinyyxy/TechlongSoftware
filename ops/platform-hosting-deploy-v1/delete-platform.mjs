import { hash } from '../temporary-idle/environment-cfn.mjs'
import {
  boundIdentity, errorCode, isEntryPoint, printCli, readAwsIdentity, requireState, runPlatformCli,
} from './permanent-cli.mjs'
import { configuredPlatformDeletion, OWNER_TAG, readPermanentTarget, targetOwnsStack } from './permanent-target.mjs'
import { setTimeout as sleep } from 'node:timers/promises'

const actions = new Set(['delete', 'detach', 'retain', 'history', 'stack-member', 'remove-from-stack'])
const ownership = new Set(['exclusive', 'shared-association', 'provider-history'])
const terminal = new Set(['absent', 'detached'])
const nonWriting = new Set(['retain', 'history', 'stack-member'])
const deletionPolicy = 'delete-all-owned/v1'
const scopedPolicy = 'delete-scoped/v1'

function policyFor(config) {
  const mode = config.deletion?.inventory
  requireState(mode === undefined || mode === 'scoped', 'UNKNOWN_DELETION_INVENTORY_MODE')
  return mode === 'scoped' ? scopedPolicy : deletionPolicy
}

async function createDeletionAdapter({ config, scope, request: cloudRequest, transport, materialJournal }) {
  const { createDeleteInventory } = await import('./platform-delete-inventory.mjs')
  const { createPlatformDeleteResources } = await import('./platform-delete-resources.mjs')
  const { createPlatformDeleteDrain } = await import('./platform-delete-drain.mjs')
  const { createPlatformDeleteAssets, supportsDeleteAsset } = await import('./platform-delete-assets.mjs')
  const { createPreparedFoundationDeletion } = await import('./platform-delete-prepared-foundation.mjs')
  const { inspectPermanentTenantStacks } = await import('./platform-delete-tenant-stacks.mjs')
  const material = config.materials ? await import('./platform-delete-materials.mjs') : null
  const request = materialJournal ? material.journaledDeleteRequest(cloudRequest, materialJournal) : cloudRequest
  if (material) boundIdentity(scope, await readAwsIdentity(request))
  const discover = material && (previous => material.discoverMaterialDeletion(config, request, previous))
  const initial = discover && await discover()
  const runtimeConfig = initial ? { ...config, target: config.materials.target, foundationPreparation: config.materials.preparation,
    deletion: initial.settings } : config
  const options = { config: runtimeConfig, scope, request, readDatabase: transport?.readDatabase, sleep: transport?.sleep, pause: transport?.sleep }
  const resources = createPlatformDeleteResources(options)
  const assets = createPlatformDeleteAssets(options)
  const directKinds = new Set(['stack', 'stack-change', 'rds-instance', 'rds-snapshot', 'rds-automated-backup', 'rds-subnet-group', 'rds-parameter-group'])
  const supportsDirect = item => directKinds.has(item.kind) &&
    item.action === (item.kind === 'stack-change' ? 'remove-from-stack' : 'delete')
  const { inventory } = createDeleteInventory(options)
  const target = initial?.target ?? (config.target && readPermanentTarget(config.target))
  requireState(!runtimeConfig.foundationPreparation || target, 'FOUNDATION_PREPARED_RECEIPT_SCOPE_MISMATCH')
  const prepared = createPreparedFoundationDeletion({ receipt: runtimeConfig.foundationPreparation, target, request,
    creationEvidence: initial ? config.materials.created : undefined })
  const protectedResource = !initial && target ? configuredPlatformDeletion(config.target).isProtected : undefined
  const shared = !initial && target && (await import('./permanent-target-cloud.mjs')).checkSharedDeletionResources
  const inspectTenantStacks = !initial && target?.firstOpen && (() => inspectPermanentTenantStacks(request, target))
  async function checkTargetOwnership() {
    let platformStack
    for (const claim of config.deletion.stacks) {
      const id = claim.stackId
      const result = await request('cloudformation', 'describe-stacks', { StackName: id }, id.split(':')[3]).catch(error => {
        if (error.providerCode === 'ValidationError' && [`Stack with id ${id} does not exist`,
          `Stack with id ${id} does not exist.`].includes(error.providerDetail)) return { Stacks: [] }
        throw error
      })
      const [row, other] = result.Stacks ?? []
      requireState(!other && !result.NextToken && Array.isArray(result.Stacks), 'DELETION_STACK_SCOPE')
      if (!row || row.StackStatus === 'DELETE_COMPLETE') continue
      const side = Object.keys(target.stackIds).find(side => target.stackIds[side] === id)
      requireState(side ? targetOwnsStack(target, side, row, { requireTag: true }) : row.StackId === id &&
        row.Tags?.some(tag => tag.Key === OWNER_TAG && tag.Value === target.owner), 'DELETION_STACK_OWNER_OR_ID')
      if (side === 'platform') {
        platformStack = await resources.stackProof({ kind: 'stack', region: scope.region, physicalId: id })
        requireState(platformStack.state === 'present' && hash(platformStack.info) === hash(row), 'DELETION_STACK_BINDING_CHANGED')
      }
    }
    return shared(request, target, platformStack, prepared?.exclusiveChecks)
  }
  return {
    identity: () => readAwsIdentity(request),
    async inventory(query) {
      const fresh = discover && await discover(query?.previousObjects)
      const ownership = shared ? await checkTargetOwnership() : null
      if (fresh) runtimeConfig.deletion = fresh.settings
      const readInventory = fresh ? createDeleteInventory(options).inventory : inventory
      const result = await readInventory(prepared && query?.previousObjects ?
        { ...query, previousObjects: query.previousObjects.filter(item => !prepared.isPrepared(item)) } : query)
      if (ownership) {
        result.coverage.retainedShared = ownership.retainedShared
        result.blockers.push(...ownership.gatewayBlockers)
      }
      if (inspectTenantStacks) {
        try {
          const tenantStacks = await inspectTenantStacks()
          result.coverage.dynamicTenantStacks = { state: 'checked', stacks: tenantStacks.found }
          result.blockers.push(...tenantStacks.blockers)
        } catch (error) {
          const code = errorCode(error)
          result.coverage.dynamicTenantStacks = { state: 'unconfirmed', code }
          result.blockers.push({ id: 'dynamic-tenant-stacks', code })
        }
        if (result.blockers.some(item => item.blocking !== false)) result.coverage.complete = false
      }
      if (prepared) await prepared.append(result, query?.previousObjects)
      if (fresh) {
        material.materialTenantGuard(result, fresh)
        result.coverage.retainedMaterialReferences = material.materialRetainedReferences(config)
        for (const row of result.objects) {
          if (row.kind === 'listener-rule' && row.action !== 'retain') fresh.settings.freeze.routes.push({ ruleArn: row.physicalId })
          if (row.kind === 'ecs-service' && row.action !== 'retain') fresh.settings.freeze.services.push({ serviceArn: row.physicalId,
            clusterArn: row.data.clusterArn })
        }
      }
      for (const item of result.objects) {
        if (protectedResource?.(item.physicalId) && item.action !== 'retain' && !prepared?.isPrepared(item)) {
          result.blockers.push({ id: item.id, code: 'SHARED_RESOURCE_MUST_BE_RETAINED' })
        }
        if (!nonWriting.has(item.action) && !prepared?.handlesRemoval(item) && !supportsDirect(item) && !supportsDeleteAsset(item.kind, item.action)) {
          result.blockers.push({ id: item.id, code: 'EXACT_RESOURCE_ADAPTER_UNSUPPORTED' })
        }
      }
      return result
    },
    ...(shared && { checkTargetOwnership }),
    ...(material && { materialPreflight: true }),
    ...(material && { async waitRelease(item, state, { waitInterface = false, submitted = false } = {}) {
      const asynchronous = ['stack', 'stack-change', 'rds-instance', 'rds-automated-backup', 'rds-snapshot'].includes(item.kind)
      for (let attempt = 0; attempt < 120 && (asynchronous && (state.state === 'pending' || submitted && state.state === 'present') ||
        waitInterface && item.data?.providerRelease && state.state === 'present'); attempt++) {
        await (transport?.sleep ?? sleep)(5000)
        state = await observeObject(this, item)
      }
      return state
    } }),
    ...(inspectTenantStacks && { inspectTenantStacks }),
    async observe(item) {
      if (prepared?.isPrepared(item)) return prepared.observe(item)
      if (directKinds.has(item.kind)) return resources.observe(item)
      if (supportsDeleteAsset(item.kind)) {
        const direct = await assets.observeAsset(item)
        if (item.kind === 'ecs-cluster' || item.action !== 'stack-member' || direct.state !== 'unknown' ||
          (direct.code && !direct.code.endsWith('_SCOPE') && direct.code !== 'ASSET_PHYSICAL_BINDING_MISMATCH')) return direct
      }
      return resources.observe(item)
    },
    async remove(item, options) {
      if (prepared?.handlesRemoval(item)) return prepared.remove(item, options)
      if (prepared?.isPrepared(item)) await prepared.guardRemove(item)
      if (supportsDirect(item)) return resources.remove(item, options)
      requireState(supportsDeleteAsset(item.kind, item.action), 'EXACT_RESOURCE_ADAPTER_UNSUPPORTED')
      return assets.removeAsset(item, options)
    },
    ...createPlatformDeleteDrain(options),
  }
}

function externalCoordinationCheck(item, scope) {
  const tableArn = 'arn:aws:dynamodb:' + scope.region + ':' + scope.account + ':table/' + scope.coordinationTable
  const external = [tableArn, scope.coordinationTable]
  return ![item.physicalId, item.data?.tableName, item.data?.tableArn].some(value => external.includes(value)) ||
    item.data?.preparedBase === 'coordination' && item.action === 'retain' && item.physicalId === tableArn
}

function captureObjects(inventory, scope) {
  requireState(Array.isArray(inventory?.objects) && Array.isArray(inventory.blockers) &&
    Array.isArray(inventory.coverage?.regions) && inventory.coverage.regions.includes(scope.region) &&
    Array.isArray(inventory.dataImpact?.databases) && Array.isArray(inventory.dataImpact.backups),
  'DELETION_INVENTORY_INCOMPLETE')
  const objects = new Map()
  for (const item of inventory.objects) {
    requireState(typeof item.id === 'string' && item.id.length > 0 &&
      typeof item.kind === 'string' && /^[a-z0-9-]+$/.test(item.kind) &&
      typeof item.physicalId === 'string' && item.physicalId.length > 0 &&
      typeof item.region === 'string' && actions.has(item.action) && ownership.has(item.ownership) &&
      Array.isArray(item.evidence) && item.evidence.length > 0 && Array.isArray(item.consumers) &&
      Array.isArray(item.after) && new Set(item.after).size === item.after.length && !objects.has(item.id),
    'DELETION_OBJECT_NOT_BOUND')
    requireState(
      (item.action === 'history') === (item.ownership === 'provider-history') &&
      (item.ownership !== 'shared-association' || ['detach', 'retain', 'remove-from-stack'].includes(item.action)) &&
      externalCoordinationCheck(item, scope), 'DELETION_EXTERNAL_RESOURCE_SCOPE')
    objects.set(item.id, item)
  }
  const visiting = new Set()
  const seen = new Set()
  const ordered = []
  function visit(item) {
    if (seen.has(item.id)) return
    requireState(!visiting.has(item.id), 'DELETION_DEPENDENCY_CYCLE')
    visiting.add(item.id)
    for (const id of item.after) {
      const precedent = objects.get(id)
      requireState(precedent, 'DELETION_DEPENDENCY_NOT_IN_SCOPE')
      visit(precedent)
    }
    visiting.delete(item.id)
    seen.add(item.id)
    ordered.push(item)
  }
  for (const id of [...objects.keys()].sort()) visit(objects.get(id))
  return ordered
}

function blockersFrom(inventory, policy) {
  const blockers = inventory.blockers.filter(item => item.blocking !== false)
  if (inventory.coverage.complete !== true) blockers.push({ id: 'inventory', code: 'DELETION_COVERAGE_INCOMPLETE' })
  if (policy === scopedPolicy && inventory.coverage.mode !== 'scoped') {
    blockers.push({ id: 'inventory', code: 'SCOPED_DELETION_COVERAGE_REQUIRED' })
  }
  const retainedObjects = inventory.objects.filter(item => item.action === 'retain')
  const retained = new Set(policy === scopedPolicy ? [] : retainedObjects.map(item => item.id))
  const retainedIds = new Set(retainedObjects.map(item => item.id))
  for (const item of inventory.objects) {
    if (!nonWriting.has(item.action) && item.after.some(id => retainedIds.has(id))) {
      blockers.push({ id: item.id, code: 'RETAINED_RESOURCE_IS_DELETE_PREREQUISITE' })
    }
  }
  for (const backup of inventory.dataImpact.backups) {
    if (backup.action === 'retain' || backup.disposition === 'retain') retained.add(backup.id)
  }
  for (const database of inventory.dataImpact.databases) {
    if (database.snapshotDisposition === 'retain' || database.deleteAutomatedBackups === false ||
      database.lastRecoverableCopy?.disposition === 'retain') {
      retained.add(database.dbiResourceId ?? database.name ?? 'database')
    }
  }
  for (const id of retained) blockers.push({ id, code: 'FULL_DELETION_RETENTION_CONFLICT' })
  return blockers
}

function unconfirmedTargets(items, observations) {
  const blockers = []
  for (const item of items) {
    const { state, code, reason } = observations.get(item.id) ?? {}
    if (state === 'unknown') blockers.push({ id: item.id, code: code ?? reason ?? 'EXACT_TARGET_READ_UNCONFIRMED' })
    else if (item.action === 'retain' && state !== 'present') {
      blockers.push({ id: item.id, code: 'APPROVED_RETENTION_UNCONFIRMED' })
    }
  }
  return blockers
}

function independentOperator({ scope, config }) {
  const { deployPrincipalArn, runtimePrincipalArns = [] } = config.deletion ?? {}
  const rolePrefix = 'arn:' + scope.partition + ':iam::' + scope.account + ':'
  requireState(typeof deployPrincipalArn === 'string' && deployPrincipalArn.startsWith(rolePrefix) &&
    Array.isArray(runtimePrincipalArns) &&
    runtimePrincipalArns.every(arn => typeof arn === 'string' && arn.startsWith(rolePrefix)),
  'DELETION_OPERATOR_CONFIGURATION_REQUIRED')
  return (Boolean(config.target || config.materials) || deployPrincipalArn !== scope.principalArn) && !runtimePrincipalArns.includes(scope.principalArn)
}

async function planDeletion(context) {
  const independent = independentOperator(context)
  const { adapter, scope, config } = context
  const policy = policyFor(config)
  const inventory = await adapter.inventory()
  const objects = captureObjects(inventory, scope)
  const targets = objects.filter(item => item.action !== 'history')
  const observations = await observeItems(adapter, targets)
  const prerequisites = [...blockersFrom(inventory, policy), ...unconfirmedTargets(targets, observations)]
  if (!independent) prerequisites.push({ id: 'identity', code: config.target ? 'DELETION_RUNTIME_IDENTITY_FORBIDDEN' : 'INDEPENDENT_DELETION_IDENTITY_REQUIRED' })
  const drain = !prerequisites.length && objects.some(item => !nonWriting.has(item.action))
    ? await adapter.planDrain(inventory)
    : { required: false, blockers: [] }
  requireState(Array.isArray(drain?.blockers), 'DELETION_DRAIN_PLAN_INCOMPLETE')
  const blockers = [...prerequisites, ...inventory.blockers.filter(item => item.blocking === false), ...drain.blockers]
  return {
    policy, blocked: blockers.some(item => item.blocking !== false), blockers,
    coverage: inventory.coverage, dataImpact: inventory.dataImpact, drain, objects,
    observations: Object.fromEntries(observations),
    projectionSha256: hash(objects.map(projectObject)),
  }
}

function projectObject(item) {
  // These mutable provider observations are captured in the preview and result, but
  // changing them during an approved operation must not change the immutable target.
  const target = { ...item }
  delete target.observation
  delete target.after
  return target
}

async function observeObject(adapter, item) {
  try {
    const result = await adapter.observe(item)
    if (['absent', 'detached', 'pending', 'present', 'unknown'].includes(result?.state)) return result
    return { state: 'unknown', code: 'DELETION_READBACK_NOT_CLASSIFIED' }
  } catch (error) {
    return { state: 'unknown', code: errorCode(error) }
  }
}

async function observeItems(adapter, objects) {
  const readback = new Map()
  for (const item of objects) {
    readback.set(item.id, item.action === 'history' ? { state: 'history' } : await observeObject(adapter, item))
  }
  return readback
}

function scopeIssues(current, original, readback, blockers) {
  const prior = new Map(original.map(item => [item.id, item]))
  const issues = [...blockers]
  for (const item of current) {
    const old = prior.get(item.id)
    if (!old && item.action !== 'history') issues.push({ id: item.id, code: 'RESOURCE_OUTSIDE_APPROVED_DELETION' })
    if (old && hash(projectObject(item)) !== hash(projectObject(old))) {
      issues.push({ id: item.id, code: 'APPROVED_RESOURCE_OR_OWNERSHIP_CHANGED' })
    }
    if (old && item.after.some(id => !old.after.includes(id))) {
      issues.push({ id: item.id, code: 'UNAPPROVED_DEPENDENCY_APPEARED' })
    }
  }
  const visible = new Set(current.map(item => item.id))
  for (const item of original) {
    if (item.action !== 'history' && !visible.has(item.id) && !terminal.has(readback.get(item.id)?.state)) {
      issues.push({ id: item.id, code: 'MISSING_FROM_INVENTORY_WITHOUT_EXACT_ABSENCE' })
    }
  }
  return issues
}

function report(approved, reconciliation, state) {
  const { writes, drain, blockers, readback, attempts, stage, reinspected, retirementChecks, freshDrainOnly } = state
  const resources = approved.objects.map(item => {
    const observation = readback.get(item.id) ?? { state: 'unknown' }
    let status = observation.state
    if (item.action === 'retain') status = status === 'present' ? 'retained' : 'retention_unverified'
    if (item.action === 'detach' && status === 'absent') status = 'detached'
    return { id: item.id, physicalId: item.physicalId, kind: item.kind, region: item.region,
      action: item.action, status, observation, ...(attempts.has(item.id) && { attempt: attempts.get(item.id) }) }
  })
  const retained = resources.filter(item => item.status === 'retained')
  const remaining = resources.filter(item => !terminal.has(item.status) && item.status !== 'history' &&
    (approved.policy !== scopedPolicy || item.status !== 'retained'))
  const ok = reinspected && blockers.length === 0 && remaining.length === 0
  return {
    ok, policy: approved.policy,
    outcome: ok ? 'DELETION_VERIFIED' : 'DELETION_INCOMPLETE',
    hold: ok || freshDrainOnly ? false : writes > 0 || remaining.some(item => item.attempt || item.status === 'pending') || undefined,
    stage, writes, drain, retirementChecks, blockers, resources, remaining, retained,
    independentInventory: reconciliation ?? null,
    possibleResourceCharges: remaining.filter(item => item.status !== 'detached').map(item => item.id),
    possibleRetainedResourceCharges: retained.map(item => item.id),
    billing: 'RESOURCE_STATUS_ONLY_BILLING_DATA_NOT_QUERIED',
  }
}

function validateDeletionPlan(approved, scope, config) {
  const policy = policyFor(config)
  requireState(approved?.policy === policy, policy === scopedPolicy ?
    'FRESH_SCOPED_DELETION_PLAN_REQUIRED' : 'FRESH_FULL_DELETION_PLAN_REQUIRED')
  const approvedInventory = { objects: approved.objects, blockers: approved.blockers, coverage: approved.coverage,
    dataImpact: approved.dataImpact }
  captureObjects(approvedInventory, scope)
  requireState(hash(approved.objects.map(projectObject)) === approved.projectionSha256 &&
    approved.blocked === false && blockersFrom(approvedInventory, policy).length === 0, 'DELETION_PLAN_HAS_BLOCKERS')
}

async function applyDeletion(context, approved, effects) {
  requireState(independentOperator(context), 'INDEPENDENT_DELETION_IDENTITY_REQUIRED')
  const { adapter, scope } = context
  const state = {
    writes: 0, drain: null, blockers: [], readback: new Map(),
    attempts: new Map(), stage: 'CHECK_APPROVED_SCOPE', reinspected: false, retirementChecks: [],
  }
  const write = (id, input, effect) => effects.writeOnce(id, input, () => {
    state.writes++
    return effect()
  })
  const recheck = async () => {
    state.readback = await observeItems(adapter, approved.objects)
    const inventory = await adapter.inventory({ previousObjects: approved.objects })
    const current = captureObjects(inventory, scope)
    const issues = scopeIssues(current, approved.objects, state.readback,
      [...blockersFrom(inventory, approved.policy), ...unconfirmedTargets(approved.objects, state.readback)])
    if (hash(inventory.coverage.regions ?? null) !== hash(approved.coverage.regions ?? null)) {
      issues.push({ id: 'regions', code: 'APPROVED_INVENTORY_REGIONS_CHANGED' })
    }
    if (hash(inventory.coverage.retainedShared ?? null) !== hash(approved.coverage.retainedShared ?? null)) {
      issues.push({ id: 'external-resources', code: 'SHARED_RESOURCE_BINDING_CHANGED' })
    }
    return { inventory, current, issues }
  }
  let start
  try {
    start = await recheck()
    state.blockers.push(...start.issues)
  } catch (error) {
    state.blockers.push({ id: 'inventory', code: errorCode(error) })
  }
  if (state.blockers.length) return report(approved, null, state)

  const requiresDeletion = approved.objects.some(item => !nonWriting.has(item.action) &&
    state.readback.get(item.id).state === 'present')
  if (requiresDeletion) {
    state.stage = 'FREEZE_AND_DRAIN'
    try {
      state.drain = await adapter.freezeAndDrain(approved.drain, {
        writeOnce: write, approval: effects.approval, inventory: start.inventory,
      })
      requireState(state.drain?.verified === true, 'DELETION_DRAIN_NOT_VERIFIED')
    } catch (error) {
      state.blockers.push({ id: 'drain', code: errorCode(error) })
      return report(approved, null, state)
    }

    state.stage = 'CHECK_DRAINED_SCOPE'
    try {
      // A worker already in flight can create resources between the first inventory and the fence.
      const drained = await recheck()
      state.blockers.push(...drained.issues)
      start = drained
    } catch (error) {
      state.blockers.push({ id: 'inventory', code: errorCode(error) })
    }
    if (state.blockers.length) {
      // A fresh run has only made verified fence changes, so a new exact plan can take the lock.
      state.freshDrainOnly = !effects.resuming
      return report(approved, null, state)
    }
  }

  state.stage = 'REMOVE_APPROVED_RESOURCES'
  for (const item of approved.objects) {
    if (nonWriting.has(item.action)) continue
    let actual = await observeObject(adapter, item)
    if (adapter.waitRelease) actual = await adapter.waitRelease(item, actual)
    state.readback.set(item.id, actual)
    if (actual.state !== 'present') continue
    if (adapter.waitRelease) {
      for (const id of item.after) {
        const dependency = approved.objects.find(row => row.id === id)
        if (dependency?.data?.providerRelease && !terminal.has(state.readback.get(id)?.state)) {
          const observed = await observeObject(adapter, dependency)
          state.readback.set(id, await adapter.waitRelease(dependency, observed, { waitInterface: true }))
        }
      }
    }
    if (!requiresDeletion || !item.after.every(id => terminal.has(state.readback.get(id)?.state))) {
      state.attempts.set(item.id, { status: 'PREREQUISITE_NOT_CLEARED' })
      continue
    }
    try {
      await adapter.remove(item, {
        approval: effects.approval, writeOnce: write, inventory: start.inventory, approvedInventory: approved,
        verifyRetirementDatabase: !context.config.materials && adapter.verifyRetirementDatabase ? (async target => {
          const proof = await adapter.verifyRetirementDatabase(approved.drain, target)
          requireState(proof?.verified === true, 'RDS_FINAL_DRAIN_NOT_VERIFIED')
          state.retirementChecks.push({ id: target.id, ...proof })
        }) : undefined,
      })
      state.attempts.set(item.id, { status: 'SUBMITTED_OR_ALREADY_RECONCILED' })
    } catch (error) {
      state.attempts.set(item.id, { status: 'CHECK_BEFORE_RETRY', code: errorCode(error), ...(error.awsDiagnostic && { aws: error.awsDiagnostic }) })
    }
    const result = await observeObject(adapter, item)
    const submitted = state.attempts.get(item.id)?.status === 'SUBMITTED_OR_ALREADY_RECONCILED' ||
      state.attempts.get(item.id)?.code === 'AWS_REQUEST_UNCONFIRMED'
    state.readback.set(item.id, adapter.waitRelease ? await adapter.waitRelease(item, result, { submitted }) : result)
    // CloudFormation may delete the precise stack members preceding a later dependency.
    for (const member of approved.objects) {
      if (member.after.includes(item.id) && member.action === 'stack-member') {
        state.readback.set(member.id, await observeObject(adapter, member))
      }
    }
  }

  state.stage = 'INDEPENDENT_RECONCILIATION'
  try {
    const final = await recheck()
    state.reinspected = true
    state.blockers.push(...final.issues)
    return report(approved, {
      coverage: final.inventory.coverage, objects: final.current.map(item => item.id),
    }, state)
  } catch (error) {
    state.blockers.push({ id: 'inventory', code: errorCode(error) })
    return report(approved, null, state)
  }
}

export async function deletePlatformMain(argv = process.argv.slice(2), resourceOptions) {
  if (argv[0] === 'tenant') {
    const { tenantRetirementMain } = await import('./platform-delete-tenant.mjs')
    return tenantRetirementMain(argv.slice(1))
  }
  if (argv[0] === 'failed-first-open') {
    const { failedFirstOpenRetirementMain } = await import('./platform-delete-failed-first-open.mjs')
    return failedFirstOpenRetirementMain(argv.slice(1))
  }
  if (argv[0] === 'resources') {
    const { resourceRetirementMain } = await import('./resource-retirement.mjs')
    return resourceRetirementMain(argv.slice(1), resourceOptions)
  }
  const run = (args, options = {}) => runPlatformCli({
    operation: 'delete', argv: args, createAdapter: context => createDeletionAdapter({ ...context, materialJournal: options.journalPath }),
    plan: planDeletion, apply: applyDeletion,
    validateApproved: validateDeletionPlan,
    async preflightApproved({ adapter, scope }, approved) {
      if (adapter.materialPreflight) {
        // A resumed operation may find a service-side asynchronous delete still running.
        for (const item of approved.objects) {
          if (['stack', 'stack-change', 'rds-instance'].includes(item.kind)) {
            const observed = await observeObject(adapter, item)
            if (observed.state === 'pending') await adapter.waitRelease(item, observed)
          }
        }
        const inventory = await adapter.inventory({ previousObjects: approved.objects })
        const observations = await observeItems(adapter, approved.objects)
        const issues = scopeIssues(captureObjects(inventory, scope), approved.objects, observations,
          [...blockersFrom(inventory, approved.policy), ...unconfirmedTargets(approved.objects, observations)])
        requireState(!issues.length, issues[0]?.code)
      }
      if (adapter.inspectTenantStacks) {
        const { blockers } = await adapter.inspectTenantStacks()
        requireState(!blockers.length, blockers[0]?.code)
      }
      if (adapter.checkTargetOwnership) {
        const { retainedShared, gatewayBlockers } = await adapter.checkTargetOwnership()
        requireState(!gatewayBlockers.length, gatewayBlockers[0]?.code)
        requireState(hash(retainedShared) === hash(approved.coverage.retainedShared ?? null),
          'SHARED_RESOURCE_BINDING_CHANGED')
      }
    },
  })
  if (argv.length === 1 && argv[0] === '--help') {
    const legacy = await run(argv)
    return { ...legacy, usage: [
      'npm.cmd run foundation:delete -- <materials-directory> --profile <profile>',
      'npm.cmd run foundation:delete -- <materials-directory> --profile <profile> --apply [--approve <sha256>]',
      ...legacy.usage,
    ] }
  }
  const first = ['plan', 'apply'].includes(argv[0]) ? argv[1] : argv[0]
  if (first && !first.startsWith('--')) {
    const { materialDeleteMain } = await import('./platform-delete-materials.mjs')
    return materialDeleteMain(argv, run)
  }
  const configIndex = argv.indexOf('--config')
  if (configIndex >= 0 && argv[configIndex + 1]) {
    const { readFile } = await import('node:fs/promises')
    const { basename, dirname, resolve } = await import('node:path')
    const file = resolve(argv[configIndex + 1])
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (basename(file) === 'deploy.json' && raw.target && (raw.target.mode === 'install' || !argv.includes('--offline-adapter'))) {
      const { materialDeleteMain } = await import('./platform-delete-materials.mjs')
      const rest = argv.filter((value, index) => index !== configIndex && index !== configIndex + 1)
      const mode = ['plan', 'apply'].includes(rest[0]) ? rest.shift() : 'plan'
      return materialDeleteMain([mode, dirname(file), ...rest], run)
    }
    // Old hand-authored whole-platform scopes may include SaaS tenant assets.
    // Keep their offline regression entry, but require material ownership
    // discovery for real whole-platform retirement.
    requireState(argv.includes('--offline-adapter'), 'DELETE_MATERIALS_DIRECTORY_REQUIRED')
  }
  return run(argv)
}

if (isEntryPoint(import.meta.url)) await printCli(() => deletePlatformMain())
