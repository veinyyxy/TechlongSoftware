import assert from 'node:assert/strict'
import { test } from 'node:test'
import { protectFirstOpenWebTask } from '../ops/platform-hosting-v1/first-open-web-child.ts'
import { deployedStripe, requireStripeTransition } from '../ops/platform-hosting-deploy-v1/platform-stripe-preparation.mjs'
import { installLegacyWebOpeningFence, legacyWebOpeningSource, readLegacyWebOpeningFence, verifyLegacyWebOpeningFence } from '../ops/platform-hosting-deploy-v1/legacy-web-opening-handoff.mjs'
import { observeWebReadiness, readinessEnvironment } from './fixtures/stripe-web-readiness.mjs'
import { applyControlHistorySql, controlHistory } from './fixtures/platform-control-history-sql.mjs'

test('FIX03 historical SQL folds unquoted identifiers and preserves literal case', () => {
  const rows = controlHistory()
  applyControlHistorySql(rows, "UPDATE PuBlIc.Payment_Records SET PrOvIdEr_PaYmEnT_Id = 'pi_MiXeDValue' WHERE ID = 'pay';")
  assert.equal(rows.payment_records.find(row => row.id === 'pay').provider_payment_id, 'pi_MiXeDValue')
  applyControlHistorySql(rows, "DELETE FROM public.payment_records WHERE ID = 'PAY';")
  assert.ok(rows.payment_records.some(row => row.id === 'pay'))
  assert.throws(() => applyControlHistorySql(rows, "DELETE FROM public.payment_records WHERE UNKNOWN_ID = 'pay';"), /CONTROL_HISTORY_SQL_UNKNOWN_COLUMN/)
  assert.throws(() => applyControlHistorySql(rows, `DELETE FROM public."payment_records" WHERE id = 'pay';`), /CONTROL_HISTORY_SQL_UNMODELED/)
  applyControlHistorySql(rows, "DELETE FROM public.payment_records WHERE ID = 'pay';")
  assert.ok(!rows.payment_records.some(row => row.id === 'pay'))
})

test('FIX02 the real Node health route refuses misconfigured Stripe and unavailable control database identities', { timeout: 90_000 }, async t => {
  const valid = readinessEnvironment()
  const disabled = { ...valid, TECHLONG_PLATFORM_STRIPE_ENABLED: 'false' }
  for (const key of ['STRIPE_PUBLISHABLE_KEY','STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB']) delete disabled[key]
  const cases = [
    ['normal', valid, null, 200],
    ['public-key-mode', { ...valid, STRIPE_PUBLISHABLE_KEY: 'pk_live_synthetic_readiness' }, null, 503],
    ['api-key-mode', { ...valid, STRIPE_SECRET_KEY: 'sk_live_synthetic_readiness' }, null, 503],
    ['webhook-missing', { ...valid, STRIPE_WEBHOOK_SECRET: '' }, null, 503],
    ['webhook-format', { ...valid, STRIPE_WEBHOOK_SECRET: 'rk_test_synthetic_readiness' }, null, 503],
    ['webhook-role', { ...valid, TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB: valid.TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB.replace('techlong_sandbox_first_purchase_webhook:', 'wrong_role:') }, null, 503],
    ['runtime-role', valid, 'identity', 503],
    ['database-name', valid, 'database', 503],
    ['database-timeout', valid, 'timeout', 503],
    ['database-query', valid, 'query', 503],
    ['database-permission', valid, 'permissions', 503],
    ['disabled', disabled, null, 200],
    ['draining', { ...valid, TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS: 'false' }, null, 200],
  ]
  for (const [name, env, fault, expected] of cases) {
    const actual = await observeWebReadiness(env, fault)
    assert.equal(actual.status, expected, name)
    assert.equal(actual.readiness, expected === 200 ? 'v1' : null)
    if (expected === 200) assert.deepEqual(actual.queries, name === 'disabled' ? ['control'] : ['billing', 'control'])
    else assert.deepEqual(actual.data, { status: 'unavailable', service: 'saas-platform' })
    t.diagnostic(`FIX02 ${name} HTTP=${actual.status} readiness=${actual.readiness} queries=${actual.queries.join(',')}`)
  }
})

const api = { arn: 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:stripe-api-example', jsonKey: 'secret_key', versionId: 'a'.repeat(32) }
const hook = { arn: 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:stripe-hook-example', jsonKey: 'webhook_secret', versionId: 'b'.repeat(32) }
const live = { independent: true, enabled: true, mode: 'live', pins: { secretKey: api, webhookSecret: hook } }

test('A03 A04 an active live task cannot switch to test or fall back to legacy Stripe', () => {
  const legacy = { stripePublishableKey: 'pk_live_synthetic_value', stripe: { secretKey: api, webhookSecret: hook } }
  assert.throws(() => requireStripeTransition(live, { stripe: { enabled: true, mode: 'test' } }), /STRIPE_ACTIVE_MODE_CHANGE_REQUIRES_DRAIN/)
  assert.throws(() => requireStripeTransition(live, { firstOpen: legacy }), /STRIPE_ACTIVE_CONFIGURATION_REMOVED/)
  assert.doesNotThrow(() => requireStripeTransition({ ...live, independent: false }, { firstOpen: legacy }))
  const observedLegacy = deployedStripe({
    environment: [{ name: 'TECHLONG_PLATFORM_FIRST_PURCHASE', value: 'enabled-v1' },
      { name: 'TECHLONG_PLATFORM_STRIPE_MODE', value: 'live' },
      { name: 'TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS', value: 'false' }],
    secrets: [{ name: 'STRIPE_SECRET_KEY', valueFrom: api.arn + ':::' + api.versionId },
      { name: 'STRIPE_WEBHOOK_SECRET', valueFrom: hook.arn + ':legacy_signature::' + hook.versionId }],
  })
  assert.equal(observedLegacy.pins.secretKey.jsonKey, '')
  assert.equal(observedLegacy.pins.webhookSecret.jsonKey, 'legacy_signature')
  assert.equal(observedLegacy.draining, true)
})

test('A04 fixed versions require exact rollback permissions, and closed modes can change', () => {
  const next = { enabled: true, mode: 'live', secretKey: { ...api, versionId: 'c'.repeat(32) }, webhookSecret: hook }
  assert.throws(() => requireStripeTransition(live, { stripe: next }), /STRIPE_ACTIVE_VERSION_REQUIRES_OVERLAP/)
  assert.doesNotThrow(() => requireStripeTransition(live, { stripe: { ...next, previous: { secretKey: api } } }))
  assert.throws(() => requireStripeTransition(live, { stripe: { ...next, previous: { secretKey: hook } } }), /STRIPE_ACTIVE_VERSION_REQUIRES_OVERLAP/)
  assert.throws(() => requireStripeTransition(live, { stripe: { ...next, secretKey: api, webhookSecret: undefined } }), /STRIPE_ACTIVE_VERSION_REQUIRES_OVERLAP/)
  assert.doesNotThrow(() => requireStripeTransition({ enabled: false }, { stripe: { enabled: true, mode: 'test' } }))
})

test('A05 drain evidence expires and is bound to the actual task, service and revision', () => {
  const now = () => Date.parse('2026-12-29T18:00:00Z')
  const task = { ...live, draining: true, taskArn: 'task-a', serviceArn: 'service-a', taskDefinitionArn: 'revision-a' }
  const receipt = { taskArn: task.taskArn, taskDefinitionArn: task.taskDefinitionArn, serviceArn: task.serviceArn,
    mode: task.mode, purchaseOrders: 0, checkouts: 0, webhooks: 0, observedAt: new Date(now()).toISOString() }
  const disabled = { stripe: { enabled: false } }
  assert.doesNotThrow(() => requireStripeTransition(task, disabled, { receipt, now }))
  for (const changes of [{ taskArn: 'task-b' }, { observedAt: new Date(now() - 900_001).toISOString() }]) {
    assert.throws(() => requireStripeTransition(task, disabled, { receipt: { ...receipt, ...changes }, now }), /STRIPE_CLOSE_DRAIN_EVIDENCE_STALE/)
  }
  assert.throws(() => requireStripeTransition(task, disabled, { receipt: { ...receipt, webhooks: 1 }, now }), /STRIPE_CLOSE_PAYMENTS_OUTSTANDING/)
})

test('A13 runtime protects concurrent openings on the same ECS task until the last release', async () => {
  const env = { ECS_AGENT_URI: 'http://169.254.170.2', TECHLONG_FIRST_OPEN_ECS_TASK_PROTECTION: 'required-v1' }
  const requests = [], taskArn = 'synthetic-protected-platform-task'
  const agent = async (url, init) => {
    assert.equal(url, env.ECS_AGENT_URI + '/task-protection/v1/state')
    assert.equal(init.redirect, 'error')
    const body = JSON.parse(init.body)
    requests.push(body)
    return Response.json({ protection: { TaskArn: taskArn, ProtectionEnabled: body.ProtectionEnabled,
      ExpirationDate: new Date(Date.now() + 4_500_000).toISOString() } })
  }
  const [a, b] = await Promise.all([protectFirstOpenWebTask(env, taskArn, agent), protectFirstOpenWebTask(env, taskArn, agent)])
  await a()
  assert.deepEqual(requests.map(row => row.ProtectionEnabled), [true, true])
  await b()
  assert.deepEqual(requests.map(row => row.ProtectionEnabled), [true, true, false])
  await assert.rejects(protectFirstOpenWebTask({ ...env, ECS_AGENT_URI: 'https://wrong.invalid' }, taskArn, agent), /PROTECTION_ENDPOINT/)
  await assert.rejects(protectFirstOpenWebTask(env, taskArn, async () => Response.json({ protection: {
    TaskArn: 'another-task', ProtectionEnabled: true, ExpirationDate: new Date(Date.now() + 4_500_000).toISOString(),
  } })), /PROTECTION_UNCONFIRMED/)
})

test('A20 legacy Web handoff locks the launch update, refuses a racing child and binds the receipt to one revision', async () => {
  const release = {
    taskDefinitionArn: 'arn:aws:ecs:ca-central-1:123456789012:task-definition/platform-web:7',
    serviceArn: 'arn:aws:ecs:ca-central-1:123456789012:service/platform/web',
    definition: { ContainerDefinitions: [{ Name: 'web', Environment: [{ Name: 'TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED', Value: 'true' }] }] },
  }
  const source = legacyWebOpeningSource(release)
  let idle = false, locked = false, trigger = false, triggerValid = true, ddl = 0
  const client = { async query(sql, args) {
    if (sql.startsWith('LOCK TABLE')) { locked = true; return { rows: [] } }
    if (sql.includes('pg_catalog.pg_trigger')) return { rows: trigger ? [{ valid: triggerValid, body: source.body }] : [] }
    if (sql.includes('legacyOpeningIdle')) {
      assert.deepEqual(args, [release.taskDefinitionArn])
      return { rows: [{ legacyOpeningIdle: idle }] }
    }
    assert.ok(locked)
    if (sql.startsWith('CREATE FUNCTION')) assert.ok(sql.includes(source.body))
    if (sql.startsWith('ALTER TABLE')) trigger = true
    ddl++
    return { rows: [] }
  } }
  assert.throws(() => verifyLegacyWebOpeningFence(release, null), /WEB_OPENING_TASK_PROTECTION_REQUIRED/)
  await assert.rejects(installLegacyWebOpeningFence(client, source), /WEB_OPENING_IN_PROGRESS/)
  assert.equal(ddl, 0)
  idle = true
  await installLegacyWebOpeningFence(client, source)
  await installLegacyWebOpeningFence(client, source)
  assert.equal(ddl, 3)
  const proof = { ...source, ...await readLegacyWebOpeningFence(client, source) }
  assert.doesNotThrow(() => verifyLegacyWebOpeningFence(release, proof))
  assert.throws(() => verifyLegacyWebOpeningFence({ ...release, taskDefinitionArn: release.taskDefinitionArn.replace(':7', ':8') }, proof),
    /WEB_OPENING_TASK_PROTECTION_REQUIRED/)
  triggerValid = false
  await assert.rejects(readLegacyWebOpeningFence(client, source), /LEGACY_OPENING_FENCE_CATALOG_CHANGED/)
})
