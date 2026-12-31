import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRdsPostgresDatabase, createRdsStripeWebhookDatabase } from '../../db/postgres-rds.ts';
import { firstOpenTestEnvironment } from './first-open-environment.mjs';

const webhookRole = 'techlong_sandbox_first_purchase_webhook';
const webRole = 'techlong_platform_web_acceptance_v1';
const pid = 'prd_restaurant_order_system';
export const plan = { id: 'plan_standard', product_id: pid, product_name: 'Restaurant', product_status: 'active',
  template_version_id: 'template_v1', template_id: 'template', template_name: 'Restaurant', template_status: 'active',
  template_version: 1, template_version_status: 'published', template_configuration_schema: '{"fields":[]}',
  template_default_configuration: '{}', deployment_driver: 'aws-ecs-cell', deployment_workflow_version: 'v1',
  name: 'Standard', description: 'Synthetic', price_amount: 1500, currency: 'CAD', billing_interval: 'month',
  deployment_profile_key: 'standard-v1', status: 'active', features: '[]', limits: '{}', template_configuration: '{}', created_at: 1, updated_at: 1 };
export const settlementDdl = readFileSync(new URL('../../db/postgres-migrations/0026_stripe_subscription_settlement.sql', import.meta.url), 'utf8');
export const partialIndex = /CREATE UNIQUE INDEX subscription_purchase_orders_subscription_unique\s+ON public\.subscription_purchase_orders \(subscription_id\)\s+WHERE order_type = 'new_subscription'\s*;/;
export function fixture(region, label, mode = 'test', options = {}) {
  const { legacyUnique = !partialIndex.test(settlementDdl), deployment } = options;
  const productPlan = options.productPlan ?? plan;
  const pid = productPlan.product_id;
  const runtimeEnvironment = options.runtimeEnvironment;
  const host = deployment?.scope.platformHost ?? (runtimeEnvironment ? new URL(runtimeEnvironment.TECHLONG_PLATFORM_PUBLIC_ORIGIN).hostname : `console.${label}.example.org`);
  const origin = `https://${host}`;
  const dbHost = runtimeEnvironment?.TECHLONG_SAAS_CONTROL_RDS_HOST ?? `${label}-pg.fixture9.${region}.rds.amazonaws.com`;
  const databaseUrl = (role, secret) => `postgresql://${role}:${secret}@${dbHost}/techlong_control?sslmode=verify-full`;
  const scope = deployment?.scope ?? firstOpenTestEnvironment(region === 'ca-central-1' ? '402010193138' : '618079513246', region, label, `${label}.example.org`);
  if (!deployment) {
    scope.platformHost = host;
    scope.rds = { ...scope.rds, host: dbHost, identifier: `${label}-pg` };
  }
  const digest = value => createHash('sha256').update(value).digest('hex');
  const idFor = workspace => `ord_${digest(`ord:platform-first-purchase:v1:${scope.environmentId}:${workspace}`).slice(0, 24)}`;
  const environment = deployment?.environment ?? runtimeEnvironment ?? {
    TECHLONG_PLATFORM_STRIPE_ENABLED: 'true', TECHLONG_PLATFORM_STRIPE_MODE: mode,
    STRIPE_PUBLISHABLE_KEY: `pk_${mode}_fixture_${label}`, STRIPE_SECRET_KEY: `rk_${mode}_fixture_${label}`,
    STRIPE_WEBHOOK_SECRET: `whsec_fixture_${label}_distinct`, AWS_REGION: region,
    AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE', ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/fixture',
    TECHLONG_PLATFORM_INGRESS: 'alb-https-v1', TECHLONG_PLATFORM_PUBLIC_ORIGIN: origin,
    TECHLONG_SAAS_CONTROL_DATABASE_MODE: 'rds-postgresql', TECHLONG_SAAS_CONTROL_RDS_HOST: dbHost,
    TECHLONG_SAAS_CONTROL_RDS_DATABASE: 'techlong_control', TECHLONG_SAAS_CONTROL_RDS_URL: databaseUrl(webRole, 'web-fixture'),
    TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB: databaseUrl(webhookRole, 'webhook-fixture'),
  };
  const account = { workspace: { id: `wsp_${label}` }, user: { id: `usr_${label}`, email: `${label}@example.org` }, membership: { role: 'owner' } };
  const work = account.workspace.id;
  const edge = Date.now() + 10 * 86400_000;
  const overdue = Date.now() - 10 * 86400_000;
  function subscription(suffix, status, end) {
    return { id: `sub_${label}_${suffix}`, workspace_id: work + (suffix === 'open' ? '' : `_${suffix}`), product_id: pid,
      plan_id: productPlan.id, template_version_id: productPlan.template_version_id, deployment_profile_key: 'standard-v1',
      current_period_start: end - 20 * 86400_000, current_period_end: end, status, instance_configuration: '{}',
      cancel_at_period_end: 0, created_at: 1, updated_at: 1 };
  }
  const subscriptions = deployment ? [] : [subscription('open', 'active', edge), subscription('manual', 'manual_pending', overdue), subscription('past', 'past_due', overdue)];
  let state = { subscriptions, orders: [], checkouts: [], payments: [], events: [], jobs: [], instances: [], entitlements: [], workspaceUpdates: 0,
    periodWrites: [], confirmationWrites: [] };
  const sessions = new Map();
  const counters = { commits: 0, rollbacks: 0, readbacks: 0, stripeCreates: 0, childDispatchCalls: 0 };
  let fault;
  function checkOrderSubscription(target, order, id) {
    if (!id || (!legacyUnique && order.order_type !== 'new_subscription')) return;
    if (target.orders.some(row => row.id !== order.id && row.subscription_id === id &&
      (legacyUnique || row.order_type === 'new_subscription'))) {
      throw Object.assign(Error('subscription_purchase_orders_subscription_unique'), { code: '23505' });
    }
  }
  let exclusive = Promise.resolve();
  const paidEventTypes = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];
  const eventProof = (id, type, hash) => digest(`stripe-original-payment/v1:${id}:${type}:${hash}`);
  const verifiesOriginalDelivery = (payment, original, [id, type, hash]) => payment.stripe_original_event_sha256 == null
    ? original.provider_event_id === id && original.event_type === type && original.payload_hash === hash
    : payment.stripe_original_event_sha256 === eventProof(original.provider_event_id, original.event_type, original.payload_hash);
  function recognizedEvent(event, id, row, order) {
    return event.provider === 'stripe' && event.provider_event_id === id &&
      paidEventTypes.includes(event.event_type) && event.processing_status === 'processed' &&
      /^[a-f0-9]{64}$/.test(event.payload_hash) &&
      (order ? event.purchase_order_id === row.id && event.checkout_session_id === null
        : event.checkout_session_id === row.id && event.purchase_order_id === null);
  }
  function proofFor(row, payment, order, original) {
    const fields = ['stripe-settlement/v1', order ? 'order' : 'checkout', row.id, payment.id, row.workspace_id,
      payment.subscription_id, row.plan_id, row.provider_session_id, payment.provider_payment_id, payment.provider_event_id,
      payment.amount, payment.currency, payment.stripe_period_start, payment.stripe_period_end];
    if (original) fields.push('stripe-original/v1', original.event_type, original.payload_hash);
    return digest(`[${fields.map(value => JSON.stringify(value)).join(', ')}]`);
  }
  if (options.controlHistory) {
    const history = structuredClone(options.controlHistory);
    state = { ...state, subscriptions: history.subscriptions.map(row => ({ ...row,
      current_period_start: Number(row.current_period_start), current_period_end: Number(row.current_period_end) })),
      orders: history.subscription_purchase_orders, payments: history.payment_records, checkouts: history.payment_checkout_sessions,
      events: history.payment_webhook_events, jobs: history.deployment_jobs, instances: history.app_instances };
  }
  const actorFor = workspace => options.controlHistory?.workspaces.find(row => row.id === workspace)?.owner_id ??
    (deployment ? `usr_${digest(`usr:${workspace}`).slice(0, 24)}` : account.user.id);
  function execute(target, sql, args = [], releaseId = `release_${'a'.repeat(32)}`) {
    sql = sql.replace(/\s+/g, ' ').trim();
    const result = (rows = [], rowCount = rows.length, command = 'SELECT') => ({ rows, rowCount, command, fields: [] });
    if (sql.startsWith('WITH verified_acceptance AS (')) {
      const [orderId, workspaceId, paymentId, user, email, amount, currency] = args;
      const history = options.controlHistory;
      const order = target.orders.find(row => row.id === orderId && row.workspace_id === workspaceId && row.payment_record_id === paymentId);
      const payment = target.payments.find(row => row.id === paymentId && row.workspace_id === workspaceId);
      const owner = history.users.find(row => row.id === user && row.email === email);
      const verified = owner?.status === 'active' && owner.is_platform_admin === 0 &&
        history.workspaces.some(row => row.id === workspaceId && row.owner_id === user) &&
        history.workspace_members.some(row => row.user_id === user && row.workspace_id === workspaceId && row.role === 'owner') &&
        order?.status === 'draft' && order.created_by_user_id === user && order.order_type === 'new_subscription' &&
        order.amount === amount && order.currency === currency && ['manual','stripe'].includes(order.provider) &&
        !order.provider_session_id && !order.provider_payment_id && !order.subscription_id && !order.renewal_subscription_id &&
        !order.checkout_url && !order.completed_at && payment?.provider === 'manual' && payment.status === 'pending' &&
        payment.payment_method === 'manual' && payment.recorded_by_user_id === user && payment.amount === amount &&
        payment.currency === currency && !payment.provider_payment_id && !payment.provider_event_id &&
        !payment.subscription_id && !payment.paid_at && !payment.reference?.startsWith('cs_') &&
        !target.checkouts.some(row => row.payment_record_id === paymentId) && !target.events.some(row => row.purchase_order_id === orderId);
      return result([{ acceptanceVerified: verified,
        purchaseOrders: target.orders.filter(row => (!verified || row.id !== orderId) && row.provider === 'stripe' &&
          ['draft','checkout_pending'].includes(row.status)).length,
        checkouts: target.checkouts.filter(row => row.provider === 'stripe' && ['creating','open'].includes(row.status)).length,
        webhooks: target.events.filter(row => row.provider === 'stripe' && ['pending','failed'].includes(row.processing_status)).length }]);
    }
    if (sql.startsWith('WITH changed AS (')) {
      const rest = sql.slice('WITH changed AS ('.length);
      const boundary = rest.indexOf(' RETURNING ');
      const update = rest.slice(0, boundary);
      const count = Math.max(...[...update.matchAll(/\$(\d+)/g)].map(match => Number(match[1])));
      const [expectedId, from, until] = args.slice(count);
      const updated = execute(target, update, args.slice(0, count));
      const [row] = updated.rows;
      if (updated.rowCount !== 1 || row?.id !== expectedId || (from !== undefined && (row.status !== 'active' ||
          row.current_period_start !== from || row.current_period_end !== until))) {
        throw Object.assign(Error('STRIPE_BILLING_WRITE_MISMATCH'), { code: '23514' });
      }
      return result([{ require_stripe_billing_write: true }]);
    }
    if (/^SELECT .* FROM plans plan /.test(sql)) return result([productPlan.id, 'active'].includes(args[0]) ? [productPlan] : []);
    if (/^SELECT status FROM workspaces /.test(sql)) return result([{ status: 'active' }]);
    if (sql.startsWith('SELECT name FROM workspaces')) return result([{ name: 'Synthetic workspace' }]);
    if (sql.startsWith('SELECT id, name FROM products')) return result(args[0] === pid ? [{ id: pid, name: productPlan.product_name }] : []);
    if (sql.startsWith('SELECT') && sql.includes('FROM app_instances WHERE workspace_id =')) {
      return result(target.instances.filter(row => row.workspace_id === args[0] && row.product_id === args[1]));
    }
    if (sql.startsWith('SELECT id, key, name, kind, driver, expected_account_id') && sql.includes('FROM deployment_environments')) {
      return result(args[0] === scope.environmentKey ? [{ id: scope.environmentId, key: scope.environmentKey, name: label,
        kind: 'aws_production', driver: 'aws_ecs_cell', expected_account_id: scope.account, region, cell_key: scope.cellKey,
        base_domain: scope.tenantDomain, apply_enabled: 0, status: 'active', policy: JSON.stringify({
          firstOpenEnvironment: scope, budgetLimitCents: 100, ttlSeconds: 7200, maxCells: 1, maxTenants: 3, maxTaskCount: 2,
          allowedProfiles: ['standard-v1'], allowNatGateway: false, allowInterfaceEndpoints: false, logRetentionDays: 1,
          databaseEngine: 'aurora-postgresql-serverless-v2', auroraPostgresMinimumVersion: '16.3', auroraPostgresEngineVersion: '16.14',
          auroraEngineMode: 'provisioned', allowLimitlessDatabase: false, databaseMode: 'tenant_database',
          auroraServerlessMinAcu: 0, auroraServerlessMaxAcu: 1, auroraSecondsUntilAutoPause: 300,
          allowDedicatedDatabase: false, allowMultiAzDatabase: false, allowRdsProxy: false, allowGlobalDatabase: false,
        }) }] : []);
    }
    if (/^SELECT .* FROM subscriptions s /.test(sql)) {
      const rows = target.subscriptions.filter(s => sql.includes('WHERE s.id') ? s.id === args[0] :
        s.workspace_id === args[0] && (!args[1] || args[1] === s.product_id && ['active', 'past_due', 'manual_pending', 'paused'].includes(s.status)));
      if (sql.includes('LIMIT 1')) rows.sort((a, b) => b.created_at - a.created_at).splice(1);
      return result(rows.map(sub => ({ ...productPlan, ...sub, plan_name: productPlan.name, plan_currency: productPlan.currency,
        plan_price_amount: productPlan.price_amount, plan_billing_interval: productPlan.billing_interval })));
    }
    if (sql.startsWith('SELECT product_id FROM subscriptions')) return result([]);
    if (sql.startsWith('SELECT pr.id, pr.workspace_id')) return result(target.payments.filter(p => p.workspace_id === args[0]));
    for (const [table, records, alias] of [['payment_checkout_sessions', target.checkouts, 'cs'], ['subscription_purchase_orders', target.orders, 'purchase']]) {
      if (sql.startsWith('SELECT') && sql.includes(`FROM ${table}`) && !sql.includes('public.')) {
        if (sql.startsWith('SELECT id FROM payment_checkout_sessions')) {
          return result(records.filter(r => r.subscription_id === args[0] && r.workspace_id === args[1] && ['creating', 'open'].includes(r.status)));
        }
        if (sql.includes('WHERE purchase.workspace_id = $1') && sql.includes('ORDER BY purchase.created_at DESC') && args.length === 1) {
          return result(records.filter(row => row.workspace_id === args[0]).map(row => ({ ...productPlan, ...row,
            payment_status: target.payments.find(p => p.id === row.payment_record_id)?.status, created_at: row.created_at ?? 1 })));
        }
        const byId = sql.includes(`${alias}.id = $1`);
        const row = records.find(r => byId ? r.id === args[0] && (!args[1] || r.workspace_id === args[1]) :
          r.workspace_id === args[0] && [r.subscription_id, r.product_id].includes(args[1]) && ['open', 'creating', 'checkout_pending', 'draft'].includes(r.status));
        const payment = target.payments.find(p => p.id === row?.payment_record_id);
        return result(row ? [{ ...productPlan, ...row, payment_status: payment?.status, amount: payment?.amount ?? row.amount,
          currency: payment?.currency ?? row.currency, payment_note: payment?.note, subscription_status: 'active' }] : []);
      }
    }
    if (sql.startsWith('SELECT platform_first_purchase.reserve_checkout')) {
      const [actor, workspace, planId, requestHash, image, templateVersionId, configuration, amount, currency] = args;
      assert.equal(actor, actorFor(workspace));
      assert.deepEqual([planId, image, templateVersionId, amount, currency],
        [productPlan.id, scope.tenantImage, productPlan.template_version_id, productPlan.price_amount, productPlan.currency]);
      const id = idFor(workspace);
      const present = target.orders.find(order => order.id === id);
      if (present) return result([{ value: { orderId: id, created: false, checkoutUrl: present.checkout_url } }]);
      if (!releaseId) return result([{ value: null }]);
      assert.match(requestHash, /^[a-f0-9]{64}$/);
      const paymentId = `pay_${id}`;
      target.orders.push({ id, status: 'draft', order_type: 'new_subscription', product_id: pid,
        workspace_id: workspace, payment_record_id: paymentId, amount, currency, plan_id: planId, template_version_id: templateVersionId,
        created_by_user_id: actor, billing_interval: productPlan.billing_interval, provider: 'stripe', configuration_snapshot: configuration, releaseId });
      target.payments.push({ id: paymentId, status: 'pending', workspace_id: workspace, amount, currency, provider: 'stripe' });
      return result([{ value: { orderId: id, created: true, retryUntil: Date.now() + 600_000 } }]);
    } else if (sql.startsWith('SELECT platform_first_purchase.attach')) {
      const [actor, id, session, url] = args;
      const order = target.orders.find(row => row.id === id && row.status === 'draft');
      assert.ok(order);
      assert.equal(actor, actorFor(order.workspace_id));
      Object.assign(order, { status: 'checkout_pending', provider_session_id: session, checkout_url: url });
      return result([{ value: true }]);
    } else if (sql.startsWith('SELECT platform_first_purchase.webhook_order')) {
      const order = target.orders.find(row => row.id === args[0] && row.id === idFor(row.workspace_id));
      return result([{ value: order ? { workspaceId: order.workspace_id, planId: productPlan.id, status: order.status,
        sessionId: order.provider_session_id, releaseId: order.releaseId, environmentKind: deployment?.kind ?? 'aws_production' } : null }]);
    } else if (sql.startsWith('SELECT platform_first_purchase.read_order')) {
      const row = target.orders.find(order => order.id === args[1]);
      if (row) assert.equal(args[0], actorFor(row.workspace_id));
      return result([{ value: row && { orderId: row.id, status: row.status, checkoutUrl: row.checkout_url,
        amount: row.amount, currency: row.currency } }]);
    } else if (sql.startsWith('SELECT public.complete_portable_stripe_purchase')) {
      const [eventId, eventType, orderId, session, intent, amount, currency, payloadHash, recordedPlan, release, image] = args;
      const order = target.orders.find(row => row.id === orderId && row.provider_session_id === session);
      assert.ok(order);
      assert.deepEqual([amount, currency, release, image], [order.amount, order.currency.toLowerCase(), order.releaseId, scope.tenantImage]);
      const openingPlan = JSON.parse(recordedPlan);
      assert.equal(openingPlan.region, region);
      if (order.status === 'paid') {
        assert.equal(order.provider_payment_id, intent);
        if (order.firstEventId === eventId) assert.equal(order.firstPayloadHash, payloadHash);
        return result([{ value: 'duplicate' }]);
      }
      assert.equal(releaseId, order.releaseId);
      assert.equal(order.status, 'checkout_pending');
      const id = deployment ? `sub_${digest(`sub:${orderId}`).slice(0, 24)}` : `sub_${orderId}`;
      checkOrderSubscription(target, order, id);
      const created = subscription('initial', 'active', edge);
      if (deployment) {
        created.current_period_start = Date.now();
        const deadline = new Date(created.current_period_start);
        deadline.setUTCDate(1);
        deadline.setUTCMonth(deadline.getUTCMonth() + 1);
        const last = new Date(deadline);
        last.setUTCMonth(last.getUTCMonth() + 1, 0);
        deadline.setUTCDate(Math.min(new Date(created.current_period_start).getUTCDate(), last.getUTCDate()));
        created.current_period_end = deadline.getTime();
      }
      target.subscriptions.push({ ...created, id, workspace_id: order.workspace_id, instance_configuration: order.configuration_snapshot });
      Object.assign(order, { status: 'paid', subscription_id: id, provider_payment_id: intent, firstEventId: eventId, firstPayloadHash: payloadHash });
      Object.assign(target.payments.find(row => row.id === order.payment_record_id), {
        status: 'paid', subscription_id: id, provider_payment_id: intent, provider_event_id: eventId,
        stripe_original_event_sha256: eventProof(eventId, eventType, payloadHash),
      });
      target.events.push({ provider: 'stripe', provider_event_id: eventId, event_type: eventType, purchase_order_id: orderId,
        checkout_session_id: null, payload_hash: payloadHash, processing_status: 'processed' });
      target.jobs.push({ orderId, status: 'awaiting_approval', executionId: null, ...(deployment && {
        workspaceId: order.workspace_id, instanceId: `app_${digest(`app:${orderId}`).slice(0, 24)}`, plan: openingPlan,
        configuration: JSON.parse(order.configuration_snapshot), templateVersionId: order.template_version_id, releaseId: release,
      }) });
      return result([{ value: 'accepted' }]);
    } else if (sql.startsWith('SELECT 1 AS confirmed')) {
      if (fault === 'readback') throw Error('synthetic purchase readback loss');
      const [eventId, eventType, hash, id, session, intent] = args;
      return result(target.orders.filter(row => row.id === id && row.status === 'paid' && row.provider_session_id === session &&
        row.provider === 'stripe' && row.provider_payment_id === intent &&
        target.subscriptions.some(s => s.id === row.subscription_id && s.workspace_id === row.workspace_id && s.product_id === row.product_id) &&
        target.payments.some(p => p.id === row.payment_record_id && p.status === 'paid' && p.provider === 'stripe' &&
          p.subscription_id === row.subscription_id && p.workspace_id === row.workspace_id && p.amount === row.amount &&
          p.currency.toUpperCase() === row.currency.toUpperCase() && p.provider_payment_id === intent &&
          target.events.some(event => recognizedEvent(event, p.provider_event_id, row, true) &&
            verifiesOriginalDelivery(p, event, [eventId, eventType, hash]))) &&
        !target.events.some(event => event.provider === 'stripe' && event.provider_event_id === eventId &&
          (!recognizedEvent(event, eventId, row, true) || event.event_type !== eventType || event.payload_hash !== hash)))
        .map(() => ({ confirmed: 1 })));
    } else if (sql.startsWith('INSERT INTO subscriptions')) {
      const [id, workspace, product, planId, templateVersion, config, start, end, profile] = args;
      assert.ok(!target.subscriptions.some(row => row.id === id || row.workspace_id === workspace && row.product_id === product));
      target.subscriptions.push({ ...subscription('initial', 'active', end), id, workspace_id: workspace, product_id: product,
        current_period_start: start, plan_id: planId, template_version_id: templateVersion,
        instance_configuration: config, deployment_profile_key: profile });
    } else if (sql.startsWith('INSERT INTO app_instances')) {
      const [id, workspace, product, subscriptionId, , , , , tenantKey] = args;
      if (!target.subscriptions.some(row => row.id === subscriptionId && row.workspace_id === workspace && row.product_id === product &&
          row.status === 'active') || target.instances.some(row => row.workspace_id === workspace && row.product_id === product)) return result([], 0);
      target.instances.push({ id, workspace_id: workspace, product_id: product, subscription_id: subscriptionId,
        tenant_key: tenantKey, status: 'pending' });
    } else if (sql.startsWith('INSERT INTO workspace_product_entitlements')) {
      const [, workspace, product, subscriptionId, instanceId, status] = args;
      const existing = target.entitlements.find(row => row.workspace_id === workspace && row.product_id === product);
      if (existing) Object.assign(existing, { subscription_id: subscriptionId, app_instance_id: instanceId, status });
      else target.entitlements.push({ workspace_id: workspace, product_id: product, subscription_id: subscriptionId, app_instance_id: instanceId, status });
    } else if (sql.startsWith('INSERT INTO payment_records')) {
      target.payments.push({ id: args[0], workspace_id: args[1], subscription_id: args[2], amount: args[3], currency: args[4], status: 'pending',
        note: /'stripe', NULL, NULL, NULL, ('客户自助购买'|NULL), NULL/.exec(sql)?.[1] === "'客户自助购买'" ? '客户自助购买' : null,
        provider: 'stripe', stripe_subscription_snapshot: sql.includes('stripe_subscription_snapshot') ? args.at(-1) : null });
    } else if (sql.startsWith('SELECT stripe_subscription_snapshot FROM')) {
      return result(target.payments.filter(row => row.id === args[0]));
    } else if (sql.startsWith('INSERT INTO payment_checkout_sessions')) {
      assert.ok(!target.checkouts.some(r => r.subscription_id === args[2] && ['creating', 'open'].includes(r.status)));
      target.checkouts.push({ id: args[0], workspace_id: args[1], subscription_id: args[2], plan_id: args[3], payment_record_id: args[4],
        initiated_by_user_id: args[5], expires_at: args[6], status: 'creating', provider: 'stripe' });
    } else if (sql.startsWith('INSERT INTO subscription_purchase_orders')) {
      assert.ok(!target.orders.some(r => r.workspace_id === args[1] && ['draft', 'checkout_pending'].includes(r.status)));
      target.orders.push({ id: args[0], workspace_id: args[1], product_id: args[2], plan_id: args[3], template_version_id: args[4],
        renewal_subscription_id: args[5], payment_record_id: args[6], order_type: args[7], configuration_snapshot: args[8],
        amount: args[9], currency: args[10], billing_interval: args[11], deployment_profile_key: args[12], status: 'draft',
        expires_at: args[14], provider: 'stripe' });
    } else if (/^UPDATE (payment_checkout_sessions|subscription_purchase_orders) SET provider_session_id = \$1, checkout_url/.test(sql)) {
      const records = sql.includes('payment_checkout_sessions') ? target.checkouts : target.orders;
      Object.assign(records.find(r => r.id === args[4]), { provider_session_id: args[0], checkout_url: args[1], expires_at: args[2],
        status: records === target.checkouts ? 'open' : 'checkout_pending' });
    } else if (sql.startsWith('UPDATE payment_records SET reference')) {
      target.payments.find(r => r.id === args[2]).reference = args[0];
    } else if (sql.startsWith('SELECT id, processing_status')) {
      return result(target.events.filter(r => r.provider === 'stripe' && r.provider_event_id === args[0]));
    } else if (sql.startsWith('INSERT INTO payment_webhook_events')) {
      if (target.events.some(row => row.provider === 'stripe' && row.provider_event_id === args[1])) return result([], 0, 'INSERT');
      target.events.push({ id: args[0], provider: 'stripe', provider_event_id: args[1], event_type: args[2], payload_hash: args[3],
        received_at: args[4], processing_status: 'pending', purchase_order_id: null, checkout_session_id: null });
    } else if (sql.startsWith('UPDATE payment_webhook_events SET event_type')) {
      const row = target.events.find(event => event.id === args[3] && (event.processing_status === 'failed' ||
        event.processing_status === 'pending' && event.received_at <= args[4]));
      if (!row) return result([], 0, 'UPDATE');
      Object.assign(row, { event_type: args[0], payload_hash: args[1], processing_status: 'pending', received_at: args[2] });
    } else if (sql.startsWith('UPDATE payment_webhook_events SET checkout_session_id')) {
      Object.assign(target.events.find(r => r.id === args[4]), { checkout_session_id: args[0], purchase_order_id: args[1], processing_status: args[2] });
    } else if (sql.startsWith('UPDATE payment_webhook_events SET processing_status')) {
      const row = target.events.find(r => r.id === args[1] && r.processing_status === 'pending');
      if (!row) return result([], 0, 'UPDATE');
      row.processing_status = 'failed';
    } else if (sql.startsWith('UPDATE subscriptions SET')) {
      if (fault === 'zero-subscription') return result([], 0, 'UPDATE');
      const manual = sql.startsWith('UPDATE subscriptions SET plan_id');
      const row = target.subscriptions.find(s => s.id === args[4]);
      if (!row || args.length >= 12 && (row.workspace_id !== args[5] || row.product_id !== args[6] || row.plan_id !== args[7] ||
        row.status !== args[8] || row.current_period_start !== args[9] || row.current_period_end !== args[10] ||
        row.cancel_at_period_end !== args[11])) return result([], 0, 'UPDATE');
      const before = [row.current_period_start, row.current_period_end];
      Object.assign(row, { status: 'active',
        current_period_start: args[manual ? 1 : 0], current_period_end: args[manual ? 2 : 1] });
      target.periodWrites.push({ subscriptionId: row.id, before, after: [row.current_period_start, row.current_period_end] });
      target.subscriptionUpdates = (target.subscriptionUpdates ?? 0) + 1;
      if (fault === 'wrong-target') return result([{ ...row, id: 'sub_unrelated' }], 1, 'UPDATE');
      if (fault === 'multiple-targets') return result([row, { ...row, id: 'sub_unrelated' }], 2, 'UPDATE');
      return result([row], 1, 'UPDATE');
    } else if (sql.startsWith('UPDATE workspaces SET')) {
      target.workspaceUpdates++;
    } else if (sql.startsWith("UPDATE payment_records SET status = 'failed', provider_payment_id")) {
      Object.assign(target.payments.find(p => p.id === args.at(-1)), { status: 'failed', provider_payment_id: args[0] });
    } else if (sql.startsWith("UPDATE payment_records SET status = 'canceled', provider_event_id")) {
      target.payments.find(p => p.id === args.at(-1)).status = 'canceled';
    } else if (sql.startsWith("UPDATE subscription_purchase_orders SET status = 'expired'")) {
      target.orders.find(p => p.id === args.at(-1)).status = 'expired';
    } else if (sql.startsWith("UPDATE payment_checkout_sessions SET status = 'expired'")) {
      target.checkouts.find(p => p.id === args.at(-1)).status = 'expired';
    } else if (sql.startsWith("UPDATE payment_records SET status = 'paid', paid_at")) {
      const [now, intent, eventId, reference, note, failure, originalEventSha256, updatedAt, id] = args;
      assert.match(sql, /stripe_review_reason = 'order_ended'/);
      Object.assign(target.payments.find(p => p.id === id), { status: 'paid', paid_at: now, provider_payment_id: intent,
        provider_event_id: eventId, reference, note, failure_reason: failure, updated_at: updatedAt,
        stripe_review_reason: 'order_ended', stripe_original_event_sha256: originalEventSha256 });
    } else if (sql.startsWith('UPDATE subscription_purchase_orders SET provider_session_id') && sql.includes("status IN ('canceled', 'expired')")) {
      const [session, intent, paidAt, failure, updatedAt, id] = args;
      const order = target.orders.find(o => o.id === id && ['canceled', 'expired'].includes(o.status));
      if (!order) return result([], 0, 'UPDATE');
      Object.assign(order, { status: 'paid', provider_session_id: session, provider_payment_id: intent,
        paid_at: paidAt, failure_reason: failure, updated_at: updatedAt });
    } else if (sql.startsWith('UPDATE payment_records SET note = COALESCE')) {
      const row = target.payments.find(p => p.id === args[2] && p.status === 'paid' && p.stripe_review_reason == null);
      if (!row) return result([], 0, 'UPDATE');
      row.note ??= args[0];
      row.stripe_review_reason = 'checkout_subscription_changed';
    } else if (sql.startsWith('UPDATE payment_records SET subscription_id')) {
      if (fault === 'write') throw Error('synthetic SQL fault');
      const guarded = sql.includes('stripe_period_start');
      const manual = sql.includes('note = COALESCE');
      const row = target.payments.find(p => p.id === args.at(guarded ? -2 : -1) &&
        (!guarded || p.workspace_id === args.at(-1)) && p.status !== 'paid');
      if (!row) return result([], 0, 'UPDATE');
      const intent = args[2];
      assert.ok(!target.payments.some(p => p !== row && p.provider_payment_id === intent));
      Object.assign(row, { subscription_id: args[0], provider_payment_id: intent, provider_event_id: args[3], status: 'paid',
        stripe_period_start: guarded ? args.at(manual ? -4 : -5) : null, stripe_period_end: guarded ? args.at(manual ? -3 : -4) : null,
        stripe_original_event_sha256: manual ? args[7] : args.at(-3) });
      if (manual && args[5] != null) row.note = args[5];
      if (manual && sql.includes('stripe_review_reason =')) row.stripe_review_reason = args[6];
      return result([row], 1, 'UPDATE');
    } else if (sql.startsWith('UPDATE subscription_purchase_orders SET subscription_id')) {
      if (fault === 'order-write') throw Error('synthetic order write fault');
      const order = target.orders.find(r => r.id === args[5] && (args.length === 6 || r.status === args[6] &&
        r.workspace_id === args[7] && r.payment_record_id === args[8] && r.provider_session_id === args[9]));
      if (!order) return result([], 0, 'UPDATE');
      checkOrderSubscription(target, order, args[0]);
      Object.assign(order, { subscription_id: args[0], provider_payment_id: args[2], status: 'paid' });
      return result([order], 1, 'UPDATE');
    } else if (sql.startsWith('UPDATE payment_checkout_sessions SET provider_session_id')) {
      const row = target.checkouts.find(r => args.length === 9 ? r.id === args[4] && r.status === args[5] &&
        r.workspace_id === args[6] && r.payment_record_id === args[7] && r.provider_session_id === args[8] : r.id === args.at(-1));
      if (!row) return result([], 0, 'UPDATE');
      Object.assign(row, { provider_payment_id: args[1],
        status: sql.includes("status = 'open'") ? 'open' : 'completed' });
      return result([row], 1, 'UPDATE');
    } else if (sql.startsWith('SELECT processing_status, checkout_session_id')) {
      if (fault === 'readback') throw Error('synthetic readback loss');
      return result(target.events.filter(r => r.provider === 'stripe' && r.provider_event_id === args[0] &&
        r.payload_hash === args[1] && r.event_type === args[2]));
    } else if (sql.startsWith('SELECT processing_status FROM payment_webhook_events')) {
      counters.readbacks++;
      return result(target.events.filter(r => r.id === args[0] && r.provider_event_id === args[1] &&
        r.payload_hash === args[2] && r.event_type === args[3]));
    } else if (/^SELECT (provider_event_id|stripe_review_reason) FROM public\.payment_records WHERE id/.test(sql)) {
      return result(target.payments.filter(p => p.id === args[0]));
    } else if (sql.startsWith('WITH settlement AS MATERIALIZED')) {
      assert.match(sql, /FOR UPDATE OF p FOR SHARE OF o, original/);
      assert.match(sql, /UPDATE public\.payment_records p SET stripe_settlement_confirmation = s\.proof .*p\.stripe_settlement_confirmation IS NULL/);
      const order = sql.includes('FROM public.subscription_purchase_orders o');
      const rows = order ? target.orders : target.checkouts;
      const [eventId, eventType, hash, id, session, intent] = args;
      const row = rows.find(r => r.id === id && r.provider_session_id === session &&
        r.provider_payment_id === intent && r.provider === 'stripe' && r.status === (order ? 'paid' : 'completed'));
      if (!row) return result();
      const payment = target.payments.find(p => p.id === row.payment_record_id && p.status === 'paid' &&
        p.provider === 'stripe' && p.workspace_id === row.workspace_id && p.provider_payment_id === intent &&
        (p.subscription_id ?? null) === (row.subscription_id ?? row.renewal_subscription_id ?? null));
      if (!payment || order && (payment.amount !== row.amount || payment.currency.toUpperCase() !== row.currency.toUpperCase() ||
          row.order_type === 'renewal' && payment.subscription_id !== row.renewal_subscription_id)) return result();
      const sub = target.subscriptions.find(s => s.id === payment.subscription_id && s.workspace_id === row.workspace_id &&
        (!order || s.product_id === row.product_id));
      if (payment.subscription_id != null && !sub) return result();
      const original = target.events.find(event => recognizedEvent(event, payment.provider_event_id, row, order));
      const received = target.events.find(event => recognizedEvent(event, eventId, row, order) &&
        event.event_type === eventType && event.payload_hash === hash);
      if (!original || !received) return result();
      const review = payment.stripe_review_reason ?? null;
      const reviewEligible = order ? review === 'order_ended' : ['checkout_ended', 'checkout_subscription_changed'].includes(review);
      const periodValid = sub && Number.isSafeInteger(payment.stripe_period_start) &&
        payment.stripe_period_start >= 0 && payment.stripe_period_end > payment.stripe_period_start;
      const proof = periodValid ? proofFor(row, payment, order, original) : null;
      const prior = periodValid ? proofFor(row, payment, order) : null;
      const originalVerified = verifiesOriginalDelivery(payment, original, [eventId, eventType, hash]);
      if (!originalVerified && !(payment.stripe_original_event_sha256 == null && proof &&
          payment.stripe_settlement_confirmation === proof)) return result();
      if (fault === 'readback') throw Error('synthetic settlement readback loss');
      if (proof && originalVerified && payment.stripe_settlement_confirmation == null && fault !== 'period-readback' && sub.status === 'active' &&
        sub.plan_id === row.plan_id && payment.stripe_period_start === sub.current_period_start &&
        payment.stripe_period_end === sub.current_period_end && (review === null || reviewEligible)) {
        payment.stripe_settlement_confirmation = proof;
        target.confirmationWrites.push(payment.id);
      }
      return result([{ first_purchase: order && row.order_type === 'new_subscription' && Boolean(sub),
        stripe_period_start: payment.stripe_period_start ?? null, stripe_period_end: payment.stripe_period_end ?? null,
        stripe_settlement_confirmation: payment.stripe_settlement_confirmation ?? null, stripe_review_reason: review,
        review_eligible: reviewEligible, confirmed: Boolean(proof && [proof, prior].includes(payment.stripe_settlement_confirmation)) }]);
    } else {
      throw Error(`Unexpected simulated SQL: ${sql}`);
    }
    return result([], 1, sql.split(' ')[0]);
  }

  async function query(target, sql, args) {
    try {
      if (deployment && /^SELECT (platform_first_purchase\.reserve_checkout|public\.complete_portable_stripe_purchase)\(/.test(sql)) {
        const release = await deployment.readRelease();
        return execute(target, sql, args, release?.id ?? null);
      }
      return execute(target, sql, args);
    } catch (error) {
      if (deployment) console.error('Stripe database test double rejected a query', error);
      throw error;
    }
  }
  const makePool = role => ({ query: (sql, args) => query(state, sql, args), async connect() {
    let transaction, release;
    return { release() { release?.(); }, async query(sql, args) {
      if (sql.includes('current_user AS role')) return { rows: [{ role, database: 'techlong_control' }] };
      if (sql === 'BEGIN') {
        const prior = exclusive;
        exclusive = new Promise(resolve => { release = resolve; });
        await prior;
        transaction = structuredClone(state);
      } else if (sql === 'COMMIT') {
        if (deployment && transaction.jobs.length > state.jobs.length) {
          for (const paid of transaction.jobs.slice(state.jobs.length)) await deployment.recordPayment(paid);
        }
        state = transaction;
        transaction = undefined;
        counters.commits++;
        release();
        if (fault === 'commit-reply' && role === webhookRole) throw Error('synthetic missing COMMIT reply');
      } else if (sql === 'ROLLBACK') {
        counters.rollbacks++;
        transaction = undefined;
        release();
      } else if (!sql.includes('pg_advisory_xact_lock')) {
        if (!transaction && role === webhookRole) counters.readbacks++;
        return query(transaction ?? state, sql, args);
      }
    } };
  } });
  const bindings = { ...environment,
    TECHLONG_FIRST_OPEN_WEB_CHILD: () => { counters.childDispatchCalls++; throw Error('unexpected dispatch from payment'); },
    TECHLONG_SAAS_CONTROL_NATIVE_DB: createRdsPostgresDatabase(makePool(webRole)),
    TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB: createRdsStripeWebhookDatabase(makePool(webhookRole), webhookRole, 'techlong_control'),
  };
  const neonPool = makePool('neon_test');
  const neon = { query: neonPool.query, async transaction(build) {
    const client = await neonPool.connect();
    try {
      await client.query('BEGIN');
      const statements = build({ query: (sql, args) => [sql, args] });
      const rows = [];
      for (const [sql, args] of statements) rows.push(await client.query(sql, args));
      await client.query('COMMIT');
      return rows;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  } };
  function stripe(url, options) {
    assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, `Bearer ${environment.STRIPE_SECRET_KEY}`);
    const input = new URLSearchParams(options.body);
    assert.equal(input.get('line_items[0][price_data][unit_amount]'), String(productPlan.price_amount));
    const order = input.get('client_reference_id');
    if (!sessions.has(order)) {
      const id = `cs_${mode}_${label}${++counters.stripeCreates}`;
      const metadata = Object.fromEntries([...input].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
      sessions.set(order, { id, client_reference_id: order, metadata, url: `https://checkout.stripe.com/c/pay/${id}#fixture`,
        amount_total: productPlan.price_amount, currency: productPlan.currency.toLowerCase(), mode: 'payment', livemode: mode === 'live',
        status: 'open', payment_status: 'unpaid', expires_at: Math.floor(Date.now() / 1000) + 3600 });
    }
    return Response.json(sessions.get(order));
  }
  return { bindings, environment, origin, host, account, stripe, neon, counters, pool: makePool, snapshot: () => structuredClone(state),
    session: order => sessions.get(order), fault: value => { fault = value; },
    patchSubscription(id, update) { Object.assign(state.subscriptions.find(row => row.id === id), update); },
    patchPayment(id, update) { Object.assign(state.payments.find(row => row.id === id), update); },
    patchEvent(id, update) { Object.assign(state.events.find(row => row.provider_event_id === id), update); },
    removeEvent(id) { state.events = state.events.filter(row => row.provider_event_id !== id); },
    patchCheckout(id, update) { Object.assign(state.checkouts.find(row => row.id === id), update); },
    legacyConfirmation(paymentId) {
      const payment = state.payments.find(p => p.id === paymentId);
      const order = state.orders.find(o => o.payment_record_id === paymentId);
      const row = order ?? state.checkouts.find(c => c.payment_record_id === paymentId);
      payment.stripe_settlement_confirmation = proofFor(row, payment, Boolean(order));
    },
    addSubscription(row) { state.subscriptions.push(row); },
    seedHistoricalOrder(row) { state.orders.push(row); },
    setFulfillment() {
      bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON = JSON.stringify(scope);
      bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256 = digest(bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON);
      bindings.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED = 'false';
    } };
}

