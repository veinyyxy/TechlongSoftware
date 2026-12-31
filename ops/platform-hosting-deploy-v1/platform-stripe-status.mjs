import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { bindControlReceipt } from './permanent-acceptance.mjs'
import { createPermanentCloud } from './permanent-cloud.mjs'
import { checkFoundationPreparationReceipt, foundationPreparationReceipt } from './foundation-prepare-receipt.mjs'
import { boundIdentity, createAwsRequest, errorCode, guardedAwsRequest, isEntryPoint, readAwsIdentity, requireState } from './permanent-cli.mjs'
import { checkTargetWebRole } from './permanent-target-cloud.mjs'
import { platformStripePins, platformStripeSettings, readPermanentTarget, targetReleaseInputs, validateFoundationPrepareTarget } from './permanent-target.mjs'
import { stripeEvents, verifyStripePins } from './platform-stripe-preparation.mjs'

const material = async path => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))

function verifyTask(task, stripe, inputs, target) {
  const web = task.containerDefinitions?.[0]
  requireState(web?.name === 'web' && task.executionRoleArn === target.roles.webExecution, 'STRIPE_WEB_TASK_ROLE')
  const env = Object.fromEntries(web.environment?.map(row => [row.name, row.value]) ?? [])
  const pins = Object.fromEntries(web.secrets?.map(row => [row.name, row.valueFrom]) ?? [])
  const pinMatches = (name, pin) => pin && pins[name] === `${pin.arn}:${pin.jsonKey}::${pin.versionId}`
  if (!stripe?.enabled) {
    requireState(env.TECHLONG_PLATFORM_STRIPE_ENABLED === (stripe ? 'false' : undefined) &&
      !env.TECHLONG_PLATFORM_FIRST_PURCHASE && !pins.STRIPE_SECRET_KEY && !pins.STRIPE_WEBHOOK_SECRET, 'STRIPE_DISABLE_NOT_DEPLOYED')
    return
  }
  requireState(env.TECHLONG_PLATFORM_PUBLIC_ORIGIN === `https://${target.edge.domain}` &&
    env.TECHLONG_PLATFORM_STRIPE_MODE === stripe.mode &&
    (stripe.legacy ? env.TECHLONG_PLATFORM_FIRST_PURCHASE === 'enabled-v1' :
      env.TECHLONG_PLATFORM_STRIPE_ENABLED === 'true' && env.STRIPE_PUBLISHABLE_KEY === stripe.publishableKey) &&
    (env.TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS === 'false') === Boolean(stripe.draining) &&
    pinMatches('STRIPE_SECRET_KEY', stripe.secretKey) && pinMatches('STRIPE_WEBHOOK_SECRET', stripe.webhookSecret) &&
    pinMatches('TECHLONG_SAAS_CONTROL_RDS_URL', inputs.control?.logins.web) &&
    pinMatches('TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB', inputs.control?.logins.stripe) &&
    pinMatches('TECHLONG_PLATFORM_RDS_CA_PEM', target.rds.ca.pin), 'STRIPE_WEB_TASK_BINDINGS')
}

export async function stripeStatusMain(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { profile: { type: 'string' }, 'offline-adapter': { type: 'string' }, json: { type: 'boolean' } } })
  requireState(positionals.length === 1 && Boolean(values.profile) !== Boolean(values['offline-adapter']), 'STRIPE_STATUS_ARGUMENTS')
  const directory = resolve(positionals[0])
  const raw = JSON.parse((await readFile(join(directory, 'target.json'), 'utf8')).replace(/^\uFEFF/, ''))
  const preview = validateFoundationPrepareTarget(raw)
  const stripe = platformStripeSettings(preview)
  const status = { environment: preview.scope.environment, account: preview.scope.account, region: preview.scope.region,
    enabled: Boolean(stripe?.enabled), mode: stripe?.mode ?? null, target: stripe?.enabled ? 'CONFIGURED' : 'DISABLED',
    webhookUrl: `https://${preview.edge.domain}/api/stripe/webhook`, events: stripeEvents,
    stripeApi: 'NOT_TESTED', webhookDelivery: 'NOT_TESTED', liveControlDatabase: 'NOT_TESTED',
    web: 'NOT_TESTED', controlReceipt: 'NOT_TESTED', opening: preview.firstOpen?.enabled ? 'CONFIGURED' : 'DISABLED',
    payments: stripe?.enabled ? 'BLOCKED' : 'DISABLED', renewals: stripe?.enabled ? 'BLOCKED' : 'DISABLED',
    firstPurchase: stripe?.enabled ? 'BLOCKED' : 'DISABLED', issues: [] }
  let step = 'target'
  try {
    const target = readPermanentTarget(raw)
    const { scope } = target
    const inputs = { network: target.network, databases: target.rds, roles: target.roles, ...targetReleaseInputs(raw, target) }
    const factory = values['offline-adapter'] && (await import(pathToFileURL(resolve(values['offline-adapter'])).href)).createOfflineTransport
    requireState(!values['offline-adapter'] || typeof factory === 'function', 'STRIPE_STATUS_OFFLINE_ADAPTER')
    const transport = factory && await factory({ config: { target: raw }, scope, operation: 'stripe-status' })
    const read = guardedAwsRequest(transport?.request ?? createAwsRequest({ profile: values.profile, region: scope.region }),
      { identity: scope.principalArn, pause: transport?.sleep })
    const request = (service, operation, input, region) => {
      requireState(/^(get|list|describe|head|simulate)-/.test(operation), 'STRIPE_STATUS_READ_ONLY')
      return read(service, operation, input, region)
    }
    step = 'identity'
    boundIdentity(scope, await readAwsIdentity(request))
    if (stripe?.enabled) {
      step = 'secrets'
      if (stripe.legacy) for (const pin of platformStripePins(target)) {
        const metadata = await request('secretsmanager', 'describe-secret', { SecretId: pin.arn })
        requireState(metadata.ARN === pin.arn && !metadata.DeletedDate && metadata.VersionIdsToStages?.[pin.versionId]?.length &&
          (pin.kmsKeyArn ? metadata.KmsKeyId === pin.kmsKeyArn :
            !metadata.KmsKeyId || metadata.KmsKeyId === 'alias/aws/secretsmanager'), 'STRIPE_SECRET_BINDING_CHANGED')
      }
      else await verifyStripePins(request, target)
      status.apiSecret = status.webhookSecret = 'VERIFIED'
      step = 'executionRole'
      await checkTargetWebRole(request, target, platformStripePins(target), inputs.release?.image)
      status.executionRole = 'VERIFIED'
    }
    step = 'web'
    const prepared = await material(join(directory, foundationPreparationReceipt)).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    const cloud = createPermanentCloud({ scope, inputs, target, request, sleep: transport?.sleep,
      foundationPreparation: prepared && checkFoundationPreparationReceipt(prepared, target) })
    const { environment, release } = await cloud.inspect()
    requireState(release, 'STRIPE_WEB_NOT_DEPLOYED')
    const { services, failures } = await request('ecs', 'describe-services', { cluster: release.cluster, services: [release.serviceArn] })
    const service = services?.[0]
    requireState(services?.length === 1 && !failures?.length && service.serviceArn === release.serviceArn &&
      service.status === 'ACTIVE' && service.taskDefinition === release.taskDefinitionArn && service.desiredCount > 0 &&
      service.runningCount === service.desiredCount && service.pendingCount === 0 && service.deployments?.length === 1 &&
      service.deployments[0].rolloutState === 'COMPLETED', 'STRIPE_WEB_NOT_STEADY')
    const { taskDefinition } = await request('ecs', 'describe-task-definition', { taskDefinition: release.taskDefinitionArn })
    requireState(taskDefinition?.taskDefinitionArn === release.taskDefinitionArn && taskDefinition.status === 'ACTIVE', 'STRIPE_WEB_TASK_BINDING')
    verifyTask(taskDefinition, stripe, inputs, target)
    status.web = 'VERIFIED'
    if (stripe?.enabled) {
      step = 'controlReceipt'
      const receipt = await material(join(directory, 'control-readiness.json'))
      const binding = await bindControlReceipt({ receipt, scope, environment, target, control: inputs.control })
      requireState(binding, 'STRIPE_CONTROL_RECEIPT_REQUIRED')
      status.controlReceipt = 'VERIFIED'
      status.webhookDatabaseRole = 'VERIFIED_IN_RECEIPT'
      if (binding.stripeReady) status.paymentMigration = '0029'
      status.payments = status.renewals = stripe.draining ? 'DRAINING' : 'READY'
      status.firstPurchase = binding.purchaseReady ? status.payments : 'BLOCKED'
      if (!binding.purchaseReady) status.issues.push({ field: 'firstPurchase', code: 'STRIPE_FULFILLMENT_NOT_CONFIGURED',
        action: 'Provide reviewed tenant fulfillment materials before offering first purchase.' })
      if (binding.lifecycleReady && target.firstOpen?.enabled) status.opening = 'READY'
    }
  } catch (error) {
    const code = error.code === 'ENOENT' ? 'STRIPE_EVIDENCE_FILE_MISSING' : errorCode(error)
    status.issues.push({ field: step, code, action: 'Check target bindings, permissions and the last foundation:init or Web publication receipt.' })
    status[step] = 'BLOCKED'
  }
  return status
}

if (isEntryPoint(import.meta.url)) {
  try {
    const status = await stripeStatusMain(process.argv.slice(2))
    if (process.argv.includes('--json')) console.log(JSON.stringify(status, null, 2))
    else console.log(['SaaS Platform Stripe Status', `Environment  ${status.environment}`,
      `Mode  ${status.mode?.toUpperCase() ?? 'OFF'}`, `Target  ${status.target}`, `API Secret  ${status.apiSecret ?? 'NOT_TESTED'}`,
      `Webhook Secret  ${status.webhookSecret ?? 'NOT_TESTED'}`, `Execution role  ${status.executionRole ?? 'NOT_TESTED'}`,
      `Web task  ${status.web}`, `Control receipt  ${status.controlReceipt}`,
      `Payment migration  ${status.paymentMigration ?? 'NOT_TESTED'}`, `Existing payment  ${status.payments}`,
      `Renewal  ${status.renewals}`, `First purchase  ${status.firstPurchase}`, `Automatic opening  ${status.opening}`,
      `Stripe API  ${status.stripeApi}`, `Webhook delivery  ${status.webhookDelivery}`, `Live database  ${status.liveControlDatabase}`,
      status.webhookUrl, ...status.issues.map(({ field, code, action }) => `${field}  ${code}  ${action}`)].join('\n'))
  } catch (error) {
    console.error(JSON.stringify({ outcome: 'STRIPE_STATUS_BLOCKED', code: errorCode(error) }))
    process.exitCode = 1
  }
}
