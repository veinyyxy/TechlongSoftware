import { emitKeypressEvents } from 'node:readline'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { foundationOwner } from './foundation-prepare-receipt.mjs'
import { isExactStackMissing, requireState } from './permanent-cli.mjs'
import { OWNER_TAG, platformStripeSettings, stripePinKeys, stripeSecretName, targetOwnsStack, targetSecretPin } from './permanent-target.mjs'

export const stripeEvents = ['checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed', 'payment_intent.payment_failed', 'checkout.session.expired']
const fields = Object.keys(stripePinKeys)
const absent = error => {
  if (['ResourceNotFound', 'ResourceNotFoundException'].includes(error.providerCode)) return null
  throw error
}
const approvalTag = 'techlong:foundation-prepare-approval'
const pinOf = ({ arn, versionId, jsonKey, kmsKeyArn }) => ({ arn, versionId, jsonKey, ...(kmsKeyArn && { kmsKeyArn }) })
const description = (target, mode) => ({ webhookUrl: `https://${target.edge.domain}/api/stripe/webhook`,
  dashboardEvents: stripeEvents, stripeApi: 'NOT_TESTED', webhookDelivery: 'NOT_TESTED', ...(mode && { mode }) })

async function discover(request, target, key, mode, pin) {
  const name = stripeSecretName(target, key, mode)
  const meta = await request('secretsmanager', 'describe-secret', { SecretId: pin?.arn ?? name }).catch(absent)
  if (!meta) {
    requireState(!pin, 'STRIPE_SECRET_PIN_NOT_FOUND')
    return { name, jsonKey: stripePinKeys[key], disposition: 'create' }
  }
  const tags = Object.fromEntries((meta.Tags ?? []).map(({ Key, Value }) => [Key, Value]))
  const version = pin?.versionId ?? Object.entries(meta.VersionIdsToStages ?? {}).find(([, stages]) => stages.includes('AWSCURRENT'))?.[0]
  const kmsKeyArn = meta.KmsKeyId && meta.KmsKeyId !== 'alias/aws/secretsmanager' ? meta.KmsKeyId : undefined
  const current = targetSecretPin(target.scope, { arn: meta.ARN, jsonKey: stripePinKeys[key], versionId: version,
    ...(kmsKeyArn && { kmsKeyArn }) })
  requireState(!meta.DeletedDate && !meta.OwningService && !meta.RotationEnabled && !meta.PrimaryRegion &&
    tags['techlong:foundation-owner'] === foundationOwner(target.scope) && tags['techlong:stripe-purpose'] === key &&
    tags['techlong:stripe-mode'] === mode && meta.VersionIdsToStages?.[version]?.length > 0 &&
    (pin ? hash(pinOf(current)) === hash(pinOf(pin)) : meta.Name === name), 'STRIPE_SECRET_BINDING_CHANGED')
  const creationApproval = tags[approvalTag]
  const managed = meta.Name === name && /^[a-f0-9]{64}$/.test(creationApproval ?? '')
  return { name: meta.Name, ...current, disposition: 'reuse', ownership: managed ? 'exclusive' : 'shared',
    ...(managed && { creationApproval }), staged: Object.entries(meta.VersionIdsToStages).filter(([, stages]) => stages.length)
      .map(([versionId]) => versionId).sort() }
}

export async function readStripePreparation(request, target, rotate) {
  const stripe = platformStripeSettings(target)
  if (!stripe?.enabled || stripe.legacy) {
    requireState(!rotate, 'STRIPE_ROTATION_REQUIRES_INDEPENDENT_CONFIGURATION')
    return { enabled: Boolean(stripe?.enabled), legacy: Boolean(stripe?.legacy), ...description(target, stripe?.mode), entries: {} }
  }
  requireState(!rotate || stripe[rotate], 'STRIPE_ROTATION_PIN_REQUIRED')
  requireState(!rotate || !stripe.previous?.[rotate], 'STRIPE_ROTATION_PREVIOUS_VERSION_HELD')
  const entries = Object.fromEntries(await Promise.all(fields.map(async key => {
    const entry = await discover(request, target, key, stripe.mode, stripe[key])
    if (key === rotate) {
      requireState(entry.ownership === 'exclusive', 'STRIPE_ROTATION_MANAGED_SECRET_REQUIRED')
      entry.disposition = 'rotate'
    }
    return [key, entry]
  })))
  return { enabled: true, ...description(target, stripe.mode), publishableKey: 'CONFIGURED', entries,
    costs: { newSecrets: Object.values(entries).filter(row => row.disposition === 'create').length,
      reusedSecrets: Object.values(entries).filter(row => row.disposition !== 'create').length,
      newSecretVersions: Number(Boolean(rotate)), ecsServices: 0, loadBalancers: 0, databases: 0,
      billing: 'Secrets Manager standard secret storage and API requests, plus existing customer-managed KMS requests where applicable.',
      stripeFeesIncluded: false } }
}

export const stripeStep = key => 'stripe-secret-' + key
const tokenFor = (approval, key) => hash([approval, stripeStep(key)])
const asFound = (entry, version) => ({ ...pinOf(entry), versionId: version ?? entry.versionId })

export function compareStripePreparation(approved, actual, journal, approval) {
  requireState(approved.enabled === actual.enabled && approved.mode === actual.mode && approved.webhookUrl === actual.webhookUrl,
    'STRIPE_PREPARATION_PLAN_CHANGED')
  for (const key of Object.keys(approved.entries)) {
    const before = approved.entries[key], after = actual.entries[key]
    const attempted = ['attempted', 'acknowledged'].includes(journal[stripeStep(key)]?.status)
    const version = tokenFor(approval, key)
    const created = before.disposition === 'create' && attempted && after?.creationApproval === approval &&
      before.name === after.name && after.versionId === version
    const rotated = before.disposition === 'rotate' && attempted && after?.staged?.includes(version) &&
      hash({ ...after, staged: after.staged.filter(value => value !== version) }) === hash(before)
    requireState(created || rotated || hash(before) === hash(after), 'STRIPE_PREPARATION_PLAN_CHANGED')
  }
}

async function hiddenInput(label) {
  const input = process.stdin
  requireState(input.isTTY && process.stderr.isTTY && typeof input.setRawMode === 'function', 'STRIPE_PRIVATE_TERMINAL_REQUIRED')
  process.stderr.write(label + ': ')
  emitKeypressEvents(input)
  const raw = input.isRaw
  const paused = input.isPaused()
  input.setRawMode(true)
  input.resume()
  let value = ''
  try {
    return await new Promise((resolve, reject) => {
      const finish = (error) => {
        input.removeListener('keypress', onKey)
        input.removeListener('end', onEnd)
        if (error) reject(error)
        else resolve(value)
      }
      const onEnd = () => finish(Error('STRIPE_PRIVATE_INPUT_CANCELLED'))
      function onKey(text, key) {
        if (key?.ctrl && ['c', 'd', 'z'].includes(key.name) || key?.name === 'escape') return onEnd()
        if (key?.name === 'return' || key?.name === 'enter') return finish()
        if (key?.name === 'backspace') value = value.slice(0, -1)
        else if (!key?.ctrl && !key?.meta && typeof text === 'string') value += text
        if (value.length > 300) finish(Error('STRIPE_PRIVATE_INPUT_INVALID'))
      }
      input.on('keypress', onKey)
      input.once('end', onEnd)
    })
  } finally {
    value = ''
    input.setRawMode(Boolean(raw))
    if (paused) input.pause()
    process.stderr.write('\n')
  }
}

export async function prepareStripeWrites({ target, approved, observed, approval, input = hiddenInput }) {
  const work = []
  for (const [key, entry] of Object.entries(approved.entries)) {
    const version = tokenFor(approval, key)
    const actual = observed.entries[key]
    if (entry.disposition === 'reuse' || actual.staged?.includes(version)) continue
    const secret = await input(key === 'secretKey' ? 'Enter Stripe Secret Key' : 'Enter Stripe Webhook Secret', key, approved.mode)
    requireState(typeof secret === 'string' && (key === 'secretKey' ?
      new RegExp(`^(?:sk|rk)_${approved.mode}_[A-Za-z0-9_]{8,256}$`).test(secret) : /^whsec_[A-Za-z0-9_]{8,256}$/.test(secret)),
    'STRIPE_PRIVATE_INPUT_INVALID')
    const payload = { ClientRequestToken: version, SecretString: JSON.stringify({ [entry.jsonKey]: secret }) }
    if (entry.disposition === 'create') Object.assign(payload, { Name: entry.name, Tags: [
      { Key: 'techlong:foundation-owner', Value: foundationOwner(target.scope) }, { Key: approvalTag, Value: approval },
      { Key: 'techlong:stripe-purpose', Value: key }, { Key: 'techlong:stripe-mode', Value: approved.mode },
    ] })
    else Object.assign(payload, { SecretId: entry.arn, VersionStages: [`techlong-stripe-${version.slice(0, 24)}`] })
    work.push({ key, payload, versionOnly: entry.disposition === 'rotate' })
  }
  return work
}

export async function applyStripePreparation({ target, approved, work, approval, request, write }) {
  for (const { key, payload, versionOnly } of work) await write(stripeStep(key), payload, versionOnly)
  const entries = {}
  let stripe = structuredClone(target.stripe)
  for (const [key, row] of Object.entries(approved.entries)) {
    const version = row.disposition === 'reuse' ? row.versionId : tokenFor(approval, key)
    const found = await discover(request, target, key, approved.mode,
      row.arn && asFound(row, version))
    requireState(found.versionId === version && (row.disposition !== 'create' || found.creationApproval === approval),
      'STRIPE_SECRET_READBACK_UNCONFIRMED')
    if (row.disposition === 'rotate') stripe.previous = { ...stripe.previous, [key]: asFound(row) }
    stripe[key] = asFound(found)
    entries[key] = { ...stripe[key], name: found.name, id: found.arn, ownership: found.ownership,
      ...(found.creationApproval && { creationApproval: found.creationApproval }) }
  }
  return { stripe, entries }
}

export async function verifyStripePins(request, target) {
  if (!target.stripe?.enabled) return {}
  const plan = await readStripePreparation(request, target)
  requireState(Object.values(plan.entries).every(row => row.disposition === 'reuse'), 'STRIPE_SECRET_READBACK_UNCONFIRMED')
  return plan.entries
}

export function stripeTaskConfiguration(container, template = false) {
  const pairs = container?.[template ? 'Environment' : 'environment'] ?? []
  const env = Object.fromEntries(pairs.map(row => template ? [row.Name, row.Value] : [row.name, row.value]))
  return {
    enabled: env.TECHLONG_PLATFORM_STRIPE_ENABLED === 'true' ||
      env.TECHLONG_PLATFORM_STRIPE_ENABLED === undefined && env.TECHLONG_PLATFORM_FIRST_PURCHASE === 'enabled-v1',
    mode: env.TECHLONG_PLATFORM_STRIPE_MODE ?? null,
    publishableKey: env.STRIPE_PUBLISHABLE_KEY ?? null,
    draining: env.TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS === 'false',
  }
}

const deployedSecretNames = { secretKey: 'STRIPE_SECRET_KEY', webhookSecret: 'STRIPE_WEBHOOK_SECRET' }

export function deployedStripe(container, template = false) {
  const mode = stripeTaskConfiguration(container, template)
  if (!mode.enabled) return mode
  const env = container[template ? 'Environment' : 'environment']
  const independent = env.some(row => row[template ? 'Name' : 'name'] === 'TECHLONG_PLATFORM_STRIPE_ENABLED')
  const secrets = container[template ? 'Secrets' : 'secrets'] ?? []
  const pins = Object.fromEntries(Object.entries(deployedSecretNames).map(([key, name]) => {
    const matches = secrets.filter(row => row[template ? 'Name' : 'name'] === name)
    const value = matches[0]?.[template ? 'ValueFrom' : 'valueFrom']
    const parts = typeof value === 'string' ? value.split(':') : []
    if (!(matches.length === 1 && parts.length === 10 && parts[8] === '' &&
      (independent ? parts[7] === stripePinKeys[key] : /^[A-Za-z0-9_-]{0,64}$/.test(parts[7])) && parts[9])) {
      throw Object.assign(Error('STRIPE_RUNNING_PIN_UNCONFIRMED'), {
        issue: { field: 'stripe.' + key, code: 'STRIPE_RUNNING_PIN_UNCONFIRMED',
          reason: '缺少已固定版本的 ECS Secret 引用。', source: template ? 'stack-template' : 'ecs-task-definition',
          bindings: matches.length },
      })
    }
    return [key, { arn: parts.slice(0, 7).join(':'), jsonKey: parts[7], versionId: parts[9] }]
  }))
  requireState(['test', 'live'].includes(mode.mode), 'STRIPE_RUNNING_MODE_UNCONFIRMED')
  return { ...mode, pins }
}

const samePin = (a, b) => Boolean(a && b && a.arn === b.arn && a.versionId === b.versionId && a.jsonKey === b.jsonKey)

export function requireStripeTransition(prior, target, { receipt, allowGeneratedPins = false, now = Date.now } = {}) {
  if (!prior?.enabled) return
  const next = platformStripeSettings(target)
  requireState(next && !(prior.independent && target.stripe === undefined),
    'STRIPE_ACTIVE_CONFIGURATION_REMOVED')
  if (!next.enabled) {
    requireState(prior.draining && receipt?.taskDefinitionArn === prior.taskDefinitionArn &&
      receipt?.serviceArn === prior.serviceArn && receipt?.mode === prior.mode, 'STRIPE_CLOSE_REQUIRES_DRAIN_EVIDENCE')
    requireState(receipt.purchaseOrders === 0 && receipt.checkouts === 0 && receipt.webhooks === 0,
      'STRIPE_CLOSE_PAYMENTS_OUTSTANDING')
    const age = now() - Date.parse(receipt.observedAt)
    requireState(receipt.taskArn === prior.taskArn && age >= 0 && age <= 15 * 60_000, 'STRIPE_CLOSE_DRAIN_EVIDENCE_STALE')
    return
  }
  requireState(prior.mode === next.mode, 'STRIPE_ACTIVE_MODE_CHANGE_REQUIRES_DRAIN')
  for (const [field, original] of Object.entries(prior.pins)) {
    const candidate = next[field], rollback = next.previous?.[field]
    requireState(!candidate && allowGeneratedPins || samePin(original, candidate) ||
      candidate?.arn === original.arn && samePin(original, rollback), 'STRIPE_ACTIVE_VERSION_REQUIRES_OVERLAP')
  }
}

async function requireNoPlatformWeb(request, { scope, names, mode }) {
  const ecs = `arn:${scope.partition}:ecs:${scope.region}:${scope.account}:`
  const cluster = ecs + 'cluster/' + names.cluster
  const serviceArn = ecs + `service/${names.cluster}/${names.service}`
  const definition = ecs + 'task-definition/' + names.taskFamily + ':'
  const matchesBinding = (value, prefix, suffix) => typeof value === 'string' && value.startsWith(prefix) && suffix.test(value.slice(prefix.length))
  const occupied = mode === 'install' ? 'INSTALL_WEB_SERVICE_OCCUPIED' : 'UPDATE_WEB_SERVICE_OCCUPIED'
  const serviceUnconfirmed = 'STRIPE_RUNNING_SERVICE_UNCONFIRMED'
  const checkService = async () => {
    let result
    try {
      result = await request('ecs', 'describe-services', { cluster, services: [serviceArn] })
    } catch (error) {
      if ((error.providerCode ?? error.code) === 'ClusterNotFoundException') return false
      throw error
    }
    const { services, failures, nextToken } = result ?? {}
    requireState(Array.isArray(services) && services.length <= 1 && nextToken === undefined, serviceUnconfirmed)
    if (services.length) {
      const [service] = services
      requireState((failures === undefined || Array.isArray(failures) && failures.length === 0) &&
        service?.serviceArn === serviceArn && service.serviceName === names.service && service.clusterArn === cluster &&
        ['ACTIVE', 'DRAINING', 'INACTIVE'].includes(service.status) && matchesBinding(service.taskDefinition, definition, /^[1-9]\d*$/),
      serviceUnconfirmed)
      throw Error(occupied)
    }
    requireState(Array.isArray(failures) && failures.length === 1 && failures[0]?.reason === 'MISSING' &&
      [serviceArn, names.service].includes(failures[0].arn), serviceUnconfirmed)
    return true
  }
  if (!await checkService()) return

  // Desired STOPPED includes tasks that have not finished shutting down. Check
  // the service and the exact Web family, which also covers detached Web tasks.
  const taskPrefix = ecs + 'task/' + names.cluster + '/'
  const taskUnconfirmed = 'STRIPE_RUNNING_TASK_UNCONFIRMED'
  for (const selector of [{ serviceName: names.service }, { family: names.taskFamily }]) {
    for (const desiredStatus of ['RUNNING', 'STOPPED']) {
      const page = await request('ecs', 'list-tasks', { cluster, ...selector, desiredStatus, maxResults: 100 })
      const { taskArns } = page
      requireState(page.nextToken === undefined, 'STRIPE_RUNNING_TASK_INVENTORY_INCOMPLETE')
      requireState((page.failures === undefined || Array.isArray(page.failures) && page.failures.length === 0) &&
        Array.isArray(taskArns) && taskArns.length <= 100 && new Set(taskArns).size === taskArns.length &&
        taskArns.every(arn => matchesBinding(arn, taskPrefix, /^[a-f0-9]{32}$/)), taskUnconfirmed)
      if (!taskArns.length) continue
      const { tasks, failures: missing } = await request('ecs', 'describe-tasks', { cluster, tasks: taskArns })
      requireState((missing === undefined || Array.isArray(missing) && missing.length === 0) &&
        Array.isArray(tasks) && tasks.length === taskArns.length && new Set(tasks.map(task => task?.taskArn)).size === taskArns.length &&
        tasks.every(task => taskArns.includes(task?.taskArn) && task.clusterArn === cluster && task.desiredStatus === desiredStatus &&
          matchesBinding(task.taskDefinitionArn, definition, /^[1-9]\d*$/) && typeof task.group === 'string' && task.group.length > 0 &&
          (!selector.serviceName || task.group === 'service:' + names.service)), taskUnconfirmed)
      requireState(desiredStatus === 'STOPPED' && tasks.every(task => task.lastStatus === 'STOPPED'), occupied)
    }
  }
  requireState(await checkService(), serviceUnconfirmed)
}

export async function readPlatformStripeRelease(request, target) {
  const readStack = async side => {
    const name = target.names[side]
    const response = await request('cloudformation', 'describe-stacks', { StackName: name }).catch(error => {
      if (isExactStackMissing(error, name)) return null
      throw error
    })
    if (!response) return null
    const [stack] = response.Stacks ?? []
    requireState(!response.NextToken && response.Stacks?.length === 1 && stack.StackName === name,
      'STRIPE_RUNNING_STACK_UNCONFIRMED')
    return stack
  }
  const sides = ['platform', 'cell']
  const stacks = await Promise.all(sides.map(readStack))
  if (target.mode === 'install') {
    requireState(stacks.every(stack => stack === null), 'INSTALL_STACK_NAME_OCCUPIED')
    await requireNoPlatformWeb(request, target)
    return null
  }
  requireState(stacks.every((stack, i) => stack?.StackId === target.stackIds[sides[i]] &&
    targetOwnsStack(target, sides[i], stack) && !stack.Tags?.some(tag => tag.Key === OWNER_TAG && tag.Value !== target.owner) &&
    ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'].includes(stack.StackStatus)),
  'STRIPE_RUNNING_STACK_UNCONFIRMED')
  const { StackId: stackId } = stacks[0]
  const { TemplateBody } = await request('cloudformation', 'get-template', { StackName: stackId, TemplateStage: 'Original' })
  const template = typeof TemplateBody === 'string' ? JSON.parse(TemplateBody) : TemplateBody
  requireState(template?.Resources, 'STRIPE_RUNNING_STACK_UNCONFIRMED')
  const { Cluster, TaskDefinition, Service } = template.Resources
  if (!TaskDefinition && !Service) {
    requireState(!Cluster || Cluster.Type === 'AWS::ECS::Cluster' && Cluster.Properties?.ClusterName === target.names.cluster,
      'STRIPE_RUNNING_STACK_UNCONFIRMED')
    await requireNoPlatformWeb(request, target)
    return null
  }
  requireState(TaskDefinition?.Type === 'AWS::ECS::TaskDefinition' && Service?.Type === 'AWS::ECS::Service' &&
    Service.Properties.ServiceName === target.names.service, 'STRIPE_RUNNING_STACK_UNCONFIRMED')
  const physical = async id => {
    const { StackResourceDetail } = await request('cloudformation', 'describe-stack-resource', { StackName: stackId, LogicalResourceId: id })
    requireState(StackResourceDetail?.StackId === stackId && StackResourceDetail.LogicalResourceId === id &&
      StackResourceDetail.PhysicalResourceId, 'STRIPE_RUNNING_STACK_UNCONFIRMED')
    return StackResourceDetail.PhysicalResourceId
  }
  const [cluster, serviceArn, taskDefinitionArn] = await Promise.all(['Cluster', 'Service', 'TaskDefinition'].map(physical))
  return { cluster, serviceArn, taskDefinitionArn, definition: TaskDefinition.Properties }
}

export async function readRunningStripe(request, release, history) {
  if (!release) {
    requireState(!history, 'STRIPE_RUNNING_HISTORY_CONFLICT')
    return null
  }
  const expectedContainer = release.definition?.ContainerDefinitions?.find(row => row.Name === 'web')
  requireState(expectedContainer, 'STRIPE_RUNNING_TASK_UNCONFIRMED')
  const serviceScope = /^(arn:aws:ecs:[a-z0-9-]+:[0-9]{12}):service\/([A-Za-z0-9_-]{1,255})\/([A-Za-z0-9_-]{1,255})$/.exec(release.serviceArn)
  requireState(serviceScope, 'STRIPE_RUNNING_SERVICE_UNCONFIRMED')
  const [,, clusterName, serviceName] = serviceScope
  const cluster = serviceScope[1] + ':cluster/' + clusterName
  requireState([cluster, clusterName].includes(release.cluster), 'STRIPE_RUNNING_SERVICE_UNCONFIRMED')
  const expected = deployedStripe(expectedContainer, true)
  if (history) {
    const prior = history.proof.web.target.Resources.TaskDefinition.Properties.ContainerDefinitions.find(row => row.Name === 'web')
    requireState(history.manifest.taskDefinitionArn === release.taskDefinitionArn && history.manifest.serviceArn === release.serviceArn &&
      hash(deployedStripe(prior, true)) === hash(expected), 'STRIPE_RUNNING_HISTORY_CONFLICT')
  }
  const [{ services, failures }, { taskDefinition }] = await Promise.all([
    request('ecs', 'describe-services', { cluster, services: [release.serviceArn] }),
    request('ecs', 'describe-task-definition', { taskDefinition: release.taskDefinitionArn }),
  ])
  const [service] = services ?? []
  requireState(services?.length === 1 && !failures?.length && service.serviceArn === release.serviceArn &&
    service.serviceName === serviceName && service.status === 'ACTIVE' &&
    service.taskDefinition === release.taskDefinitionArn && service.desiredCount === 1 &&
    service.runningCount === 1 && service.pendingCount === 0 && service.deployments?.length === 1 &&
    service.deployments[0].rolloutState === 'COMPLETED', 'STRIPE_RUNNING_SERVICE_UNCONFIRMED')
  const actual = taskDefinition?.containerDefinitions?.find(row => row.name === 'web')
  requireState(taskDefinition?.taskDefinitionArn === release.taskDefinitionArn && taskDefinition.status === 'ACTIVE' &&
    taskDefinition.executionRoleArn === release.definition.ExecutionRoleArn && actual?.image === expectedContainer.Image &&
    hash(deployedStripe(actual)) === hash(expected), 'STRIPE_RUNNING_TASK_UNCONFIRMED')
  const state = { ...expected, independent: expectedContainer.Environment?.some(row => row.Name === 'TECHLONG_PLATFORM_STRIPE_ENABLED') === true,
    taskDefinitionArn: release.taskDefinitionArn, serviceArn: release.serviceArn }
  const active = await request('ecs', 'list-tasks', { cluster, serviceName, desiredStatus: 'RUNNING' })
  requireState(!active.nextToken && active.taskArns?.length === 1, 'STRIPE_RUNNING_SERVICE_UNCONFIRMED')
  const { tasks, failures: missing } = await request('ecs', 'describe-tasks', { cluster, tasks: active.taskArns })
  const [task] = tasks ?? []
  const taskPrefix = serviceScope[1] + ':task/' + clusterName + '/'
  requireState(tasks?.length === 1 && !missing?.length && task.taskArn === active.taskArns[0] && task.lastStatus === 'RUNNING' &&
    task.taskArn.startsWith(taskPrefix) && /^[a-f0-9]{32}$/.test(task.taskArn.slice(taskPrefix.length)) &&
    task.taskDefinitionArn === release.taskDefinitionArn && task.clusterArn === cluster && task.group === 'service:' + serviceName &&
    task.containers?.length === 1 && task.containers[0].lastStatus === 'RUNNING' &&
    task.containers[0].imageDigest === expectedContainer.Image.split('@')[1], 'STRIPE_RUNNING_TASK_BINDING')
  return { ...state, taskArn: task.taskArn }
}

export async function restoreRunningStripePins(request, target, prior) {
  if (!target.stripe?.enabled || !prior?.enabled) return target
  const stripe = { ...target.stripe }
  for (const [field, pin] of Object.entries(prior.pins)) if (stripe[field] === undefined) {
    stripe[field] = await verifyRunningStripePin(request, target.scope, pin)
  }
  return { ...target, stripe }
}

export async function verifyRunningStripePin(request, scope, pin) {
  const scoped = targetSecretPin(scope, pin)
  const meta = await request('secretsmanager', 'describe-secret', { SecretId: scoped.arn })
  const stages = meta.VersionIdsToStages?.[scoped.versionId]
  requireState(meta.ARN === scoped.arn && !meta.DeletedDate && Array.isArray(stages) && stages.length > 0,
    'STRIPE_RUNNING_PIN_UNCONFIRMED')
  return targetSecretPin(scope, { ...scoped,
    ...(meta.KmsKeyId && meta.KmsKeyId !== 'alias/aws/secretsmanager' && { kmsKeyArn: meta.KmsKeyId }) })
}

export async function readStripeDrainTask(request, release) {
  const stripe = await readRunningStripe(request, release)
  requireState(stripe?.enabled && stripe.draining && stripe.taskArn, 'STRIPE_DRAIN_WEB_NOT_PUBLISHED')
  const { taskDefinitionArn, serviceArn, mode, taskArn } = stripe
  return { taskDefinitionArn, serviceArn, mode, taskArn }
}
