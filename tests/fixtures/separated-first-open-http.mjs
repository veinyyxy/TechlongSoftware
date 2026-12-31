import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac } from 'node:crypto';
import { stableId } from '../../lib/domain/ids.ts';
import { SANDBOX_PURCHASE_PRODUCT } from '../../lib/purchases/sandbox-first-purchase-config.ts';
import { getTemplateVersionPreset } from '../../lib/templates/presets.ts';

const planId = 'plan_basic';
const templateId = 'tplver_restaurant_standard_v1';
const historicalFixtureReleaseId = 'release_' + 'a'.repeat(32);

const orderKey = workspaceId => `lifecycle:${workspaceId}`;
const checkoutPath = workspaceId => `/api/workspaces/${workspaceId}/purchase-orders`;

export const independentStripeKeys = region => ({
  STRIPE_PUBLISHABLE_KEY: `pk_test_${region.replaceAll('-', '_')}_synthetic`,
  STRIPE_SECRET_KEY: `rk_test_synthetic_${region.replaceAll('-', '')}first`,
  STRIPE_WEBHOOK_SECRET: `whsec_synthetic_${region.replaceAll('-', '')}first`,
});

export const nativeControlTemplate = (() => {
  const preset = getTemplateVersionPreset('restaurant-order-system');
  assert.ok(preset);
  return preset;
})();

function nativeOrderConfiguration(index) {
  return { defaultStoreName: `Fixture store ${index}`, firstOwnerUsername: `owner.${index}`, firstOwnerDisplayName: `Owner ${index}` };
}

export async function payOverHttp(http, environment, origin, mode, index, waitedMs, nativeControl = false, independent = false) {
  const workspaceId = await stableId('wsp', `${environment.environmentId}:opening:${index}`);
  const fault = independent ? undefined : ['provider-reply', 'attach-before-commit', 'attach-reply'][index - 1];
  const headers = { origin, 'content-type': 'application/json', 'x-fixture-owner': orderKey(workspaceId),
    ...(fault && { 'x-fixture-checkout-fault': fault }) };
  const start = origin => http(checkoutPath(workspaceId), { method: 'POST', headers: { ...headers, origin },
    body: JSON.stringify({ planId, ...(nativeControl && { instanceConfiguration: nativeOrderConfiguration(index) }) }) });
  assert.equal((await start('https://foreign.example.invalid')).status, 403);
  const first = await start(origin);
  const firstStatus = { 'provider-reply': 502, 'attach-before-commit': 503, 'attach-reply': 200 }[fault] ?? 201;
  assert.equal(first.status, firstStatus, await first.clone().text());
  if (firstStatus === 503) assert.equal((await first.json()).error.code, 'CHECKOUT_ATTACHMENT_UNCONFIRMED');
  const checkout = first.ok ? first : await start(origin);
  assert.equal(checkout.status, fault ? 200 : 201, await checkout.clone().text());
  const { data } = await checkout.json();
  const repeated = await start(origin);
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).data.checkoutUrl, data.checkoutUrl);
  const session = /\/c\/pay\/(cs_[A-Za-z0-9_]+)#/.exec(data.checkoutUrl)?.[1];
  assert.ok(session);
  const event = JSON.stringify({ id: `evt_Fixture${index}`, type: 'checkout.session.completed', livemode: mode === 'live',
    data: { object: { id: session, client_reference_id: data.purchaseOrderId, livemode: mode === 'live', mode: 'payment',
      status: 'complete', payment_status: 'paid', metadata: { subscription_purchase_order_id: data.purchaseOrderId },
      payment_intent: `pi_Fixture${index}`, amount_total: 1500, currency: 'cad' } } });
  const stamp = Math.floor(Date.now() / 1000);
  const secret = independent ? independentStripeKeys(environment.region).STRIPE_WEBHOOK_SECRET : 'whsec_synthetic_hosted_fixture';
  const signature = createHmac('sha256', secret).update(`${stamp}.${event}`).digest('hex');
  const deliver = async (signed, expectedStatus) => {
    const response = await http('/api/stripe/webhook', { method: 'POST', body: event, headers: {
      'content-type': 'application/json', 'stripe-signature': `t=${stamp},v1=${signed}`,
      'x-fixture-wait-ms': String(waitedMs),
    } });
    assert.equal(response.status, expectedStatus, await response.clone().text());
    return response.json();
  };
  assert.equal((await deliver('0'.repeat(64), 400)).received, false);
  const accepted = await deliver(signature, 200);
  const duplicate = await deliver(signature, 200);
  if (independent) {
    assert.equal(accepted.handled, true);
    assert.equal(duplicate.duplicate, true);
  } else {
    assert.equal(accepted.outcome, 'accepted');
    assert.equal(duplicate.outcome, 'duplicate');
  }
  const orders = await http(checkoutPath(workspaceId), { method: 'GET', headers });
  assert.equal(orders.status, 200);
  const { data: listed } = await orders.json();
  assert.equal(listed.length, 1);
  assert.equal(independent ? listed[0].id : listed[0].orderId, data.purchaseOrderId);
  assert.equal(listed[0].status, 'paid');
  const { payments, sessions } = await (await http('/api/health')).json();
  return { instanceId: await stableId('app', data.purchaseOrderId), payments, sessions,
    ...(independent && { workspaceId, subscriptionId: listed[0].subscriptionId, event }) };
}

export async function purchaseWithoutCatalogRelease(http, environment, origin, nativeControl = false) {
  const workspaceId = await stableId('wsp', `${environment.environmentId}:no-release`);
  const before = await (await http('/api/health')).json();
  const result = await http(checkoutPath(workspaceId), { method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-fixture-owner': orderKey(workspaceId) },
    body: JSON.stringify({ planId, ...(nativeControl && { instanceConfiguration: nativeOrderConfiguration(0) }) }) });
  assert.equal(result.status, 409, await result.clone().text());
  assert.equal((await result.json()).error.code, 'FIRST_PURCHASE_UNAVAILABLE');
  assert.deepEqual(await (await http('/api/health')).json(), before);
}

export async function deliverIndependentPayment(http, region, event) {
  const timestamp = Math.floor(Date.now() / 1_000);
  const signature = createHmac('sha256', independentStripeKeys(region).STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${event}`).digest('hex');
  const response = await http('/api/stripe/webhook', { method: 'POST', body: event, headers: {
    'content-type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${signature}`,
  } });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

export async function renewOverHttp(http, region, origin, { workspaceId, subscriptionId }, ordinal) {
  const headers = { origin, 'content-type': 'application/json', 'x-fixture-owner': orderKey(workspaceId) };
  const readBilling = async () => {
    const response = await http(`/api/workspaces/${workspaceId}/billing`, { method: 'GET', headers });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).data;
  };
  const before = await readBilling();
  assert.equal(before.subscriptions.length, 1);
  assert.equal(before.subscriptions[0].id, subscriptionId);
  const response = await http(checkoutPath(workspaceId), { method: 'POST', headers,
    body: JSON.stringify({ planId, renewalSubscriptionId: subscriptionId }) });
  assert.equal(response.status, 201, await response.clone().text());
  const { data } = await response.json();
  const session = /\/c\/pay\/(cs_test_[A-Za-z0-9]+)#/.exec(data.checkoutUrl)?.[1];
  assert.ok(session);
  const event = JSON.stringify({ id: `evt_Renewal${ordinal}`, type: 'checkout.session.completed', livemode: false,
    data: { object: { id: session, client_reference_id: data.purchaseOrderId, livemode: false, mode: 'payment',
      status: 'complete', payment_status: 'paid', metadata: { subscription_purchase_order_id: data.purchaseOrderId,
        workspace_id: workspaceId, subscription_id: subscriptionId },
      payment_intent: `pi_Renewal${ordinal}`, amount_total: 1500, currency: 'cad' } } });
  const settled = await deliverIndependentPayment(http, region, event);
  assert.equal(settled.handled, true);
  const after = await readBilling();
  const [prior] = before.subscriptions;
  const [current] = after.subscriptions;
  assert.equal(after.subscriptions.length, 1);
  assert.equal(current.id, subscriptionId);
  assert.equal(current.planBillingInterval, 'month');
  const expected = new Date(prior.currentPeriodEnd);
  expected.setUTCMonth(expected.getUTCMonth() + 1);
  assert.deepEqual([current.currentPeriodStart, current.currentPeriodEnd], [prior.currentPeriodStart, expected.getTime()]);
  assert.equal(after.payments.length, before.payments.length + 1);
  assert.equal(after.payments.filter(payment => payment.status === 'paid').length,
    before.payments.filter(payment => payment.status === 'paid').length + 1);
  return { event, period: { before: [prior.currentPeriodStart, prior.currentPeriodEnd], after: [current.currentPeriodStart, current.currentPeriodEnd] } };
}

export function createPurchaseHttpFixture({ environment, environmentKind = environment.region === 'ca-central-1' ? 'aws_sandbox' : 'aws_production',
  mode, ask, section8 = false, nativeControl = false }) {
  assert.ok(['aws_sandbox', 'aws_production'].includes(environmentKind));
  const requests = new AsyncLocalStorage();
  const orders = new Map();
  const sessions = new Map();
  let sql;
  let createOrderId;
  const actorFor = workspace => stableId('usr', workspace);
  const scope = { environment, mode };
  async function currentRelease() {
    if (!section8) return historicalFixtureReleaseId;
    const release = await ask('portableCatalogRelease', environment.environmentId, environment.tenantImage);
    if (!release) return null;
    assert.equal(release.status, 'ecr_verified');
    assert.equal(release.component, 'tenant_api');
    assert.equal(release.productId, SANDBOX_PURCHASE_PRODUCT);
    assert.equal(release.image.repository + '@' + release.image.manifestDigest, environment.tenantImage);
    return release.id;
  }

  async function query(role, statement, args) {
    const [first, second] = args;
    if (role === 'web') {
      if (statement === sql.reserve) {
        const id = await createOrderId(scope, second);
        assert.deepEqual(args.slice(0, 3), [await actorFor(second), second, planId]);
        assert.match(args[3], /^[a-f0-9]{64}$/);
        assert.deepEqual(args.slice(4, 6), [environment.tenantImage, templateId]);
        const record = orders.get(id);
        const releaseId = await currentRelease();
        if (record) {
          if (record.status === 'checkout_pending') return { orderId: id, created: false, checkoutUrl: record.checkoutUrl };
          assert.equal(record.status, 'draft');
          assert.equal(record.requestSha256, args[3]);
          if (record.releaseId !== releaseId) return { orderId: id, created: false, recoveryRequired: true };
          return { orderId: id, created: false, resume: true, retryUntil: record.retryUntil };
        }
        if (!releaseId) return null;
        const retryUntil = Date.now() + 600_000;
        orders.set(id, { workspaceId: second, templateVersionId: args[5], configuration: JSON.parse(args[6]), releaseId,
          amount: args[7], currency: args[8], status: 'draft', requestSha256: args[3], retryUntil });
        return { orderId: id, created: true, retryUntil };
      }
      const record = orders.get(second);
      assert.ok(record);
      assert.equal(first, await actorFor(record.workspaceId));
      if (statement === sql.read) return { orderId: second, status: record.status, amount: record.amount, currency: record.currency,
        ...(record.status === 'checkout_pending' && { checkoutUrl: record.checkoutUrl }) };
      assert.equal(statement, sql.attach);
      assert.equal(record.status, 'draft');
      const fault = requests.getStore()?.headers.get('x-fixture-checkout-fault');
      if (!record.attachAttempted && fault === 'attach-before-commit') {
        record.attachAttempted = true;
        throw new Error('fixture: checkout attachment failed before commit');
      }
      [record.sessionId, record.checkoutUrl] = args.slice(2, 4);
      record.status = 'checkout_pending';
      if (fault === 'attach-reply') throw new Error('fixture: checkout attached but reply lost');
      return true;
    }
    if (statement === sql.webhookOrder) {
      const record = orders.get(first);
      return record && { ...record, planId, environmentKind };
    }
    assert.equal(statement, sql.complete);
    const [eventId, eventType, orderId, sessionId, intent, amount, currency, hash] = args;
    const record = orders.get(orderId);
    assert.ok(record);
    assert.deepEqual([sessionId, amount, currency], [record.sessionId, record.amount, record.currency.toLowerCase()]);
    assert.deepEqual(args.slice(-2), [record.releaseId, environment.tenantImage]);
    const plan = JSON.parse(args[8]);
    assert.equal(plan.region, environment.region);
    assert.equal(plan.cellKey, environment.cellKey);
    if (record.status === 'paid') return 'duplicate';
    assert.equal(record.status, 'checkout_pending');
    assert.equal(record.releaseId, await currentRelease());
    assert.equal(await ask('recordDynamicPayment', environment.region, {
      orderId, workspaceId: record.workspaceId, instanceId: await stableId('app', orderId),
      waitedMs: Number(requests.getStore().headers.get('x-fixture-wait-ms')), plan,
      configuration: record.configuration, templateVersionId: record.templateVersionId, releaseId: record.releaseId,
    }), true);
    record.status = 'paid';
    record.original = { eventId, eventType, hash, intent,
      proof: createHash('sha256').update(`stripe-original-payment/v1:${eventId}:${eventType}:${hash}`).digest('hex') };
    return 'accepted';
  }

  const database = role => ({
    async verifyDelivery(key, apply, read) {
      assert.equal(role, 'stripe');
      assert.match(key, /^platform-stripe:ord_[a-f0-9]{24}$/);
      return read(database('stripe-read'), await apply(database('stripe')));
    },
    prepare(statement) {
      return { bind: (...args) => ({ first: async () => {
        if (role !== 'stripe-read') return { value: await query(role, statement, args) };
        assert.match(statement, /^SELECT 1 AS confirmed/);
        assert.match(statement, /p\.stripe_original_event_sha256/);
        const [eventId, eventType, hash, orderId, session, intent] = args;
        const record = orders.get(orderId);
        if (record?.status !== 'paid' || record.sessionId !== session || record.original.intent !== intent) return null;
        const proof = createHash('sha256').update(`stripe-original-payment/v1:${eventId}:${eventType}:${hash}`).digest('hex');
        return record.original.proof === proof ? { confirmed: 1 } : null;
      } }) };
    },
  });
  return {
    configure(purchase) { ({ PORTABLE_PURCHASE_SQL: sql, portablePurchaseOrderId: createOrderId } = purchase); },
    isWebStatement(statement) { return [sql.reserve, sql.attach, sql.read].includes(statement); },
    database,
    inRequest: (request, operation) => requests.run(request, operation),
    async getApiAccount() {
      const request = requests.getStore();
      const workspaceId = /^lifecycle:(wsp_[a-f0-9]{24})$/.exec(request?.headers.get('x-fixture-owner') ?? '')?.[1];
      return workspaceId ? { workspace: { id: workspaceId, status: 'active' },
        user: { id: await actorFor(workspaceId), email: 'owner@example.invalid', isPlatformAdmin: false },
        membership: { role: 'owner' } } : null;
    },
    getPlan(id) {
      if (id !== planId) return null;
      return { id, productId: SANDBOX_PURCHASE_PRODUCT, productName: 'Fixture', name: 'Standard', description: '',
        deploymentProfileKey: 'standard-v1', status: 'active', productStatus: 'active', templateStatus: 'active',
        templateVersionStatus: 'published', priceAmount: 1500, currency: 'CAD', templateVersionId: templateId,
        ...(nativeControl ? {
          templateConfigurationSchema: nativeControlTemplate.configurationSchema,
          templateDefaultConfiguration: nativeControlTemplate.defaultConfiguration,
          limits: { ...nativeControlTemplate.defaultConfiguration, buyerAccountsMax: 100, storesMax: 1, merchantActiveUsersMax: 3 },
        } : { templateConfigurationSchema: { fields: [] }, limits: {} }) };
    },
    async fetch(url, options) {
      assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
      assert.equal(options.method, 'POST');
      const fields = new URLSearchParams(options.body);
      const orderId = fields.get('client_reference_id');
      assert.equal(options.headers['idempotency-key'], `checkout_${orderId}`);
      assert.equal(new URL(fields.get('success_url')).hostname, environment.platformHost);
      assert.ok(orders.has(orderId));
      const previous = sessions.get(orderId);
      if (previous) {
        assert.equal(options.body, previous.body);
        assert.equal(options.headers.authorization, previous.authorization);
        return Response.json(previous.payload);
      }
      const id = `cs_${mode}_Fixture${sessions.size + 1}`;
      const payload = { id, url: `https://checkout.stripe.com/c/pay/${id}#synthetic`,
        expires_at: Math.floor(Date.now() / 1000) + 600, livemode: mode === 'live',
        mode: 'payment', status: 'open', payment_status: 'unpaid', client_reference_id: orderId,
        amount_total: orders.get(orderId).amount, currency: orders.get(orderId).currency.toLowerCase(),
        metadata: { subscription_purchase_order_id: orderId } };
      sessions.set(orderId, { payload, body: options.body, authorization: options.headers.authorization });
      if (requests.getStore()?.headers.get('x-fixture-checkout-fault') === 'provider-reply') {
        throw new Error('fixture: Stripe checkout created but reply lost');
      }
      return Response.json(payload);
    },
    counters: () => ({ sessions: sessions.size, orders: orders.size, payments: [...orders.values()].filter(row => row.status === 'paid').length }),
  };
}
