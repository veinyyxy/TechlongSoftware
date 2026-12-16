import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { stableId } from '../../lib/domain/ids.ts';
import { PORTABLE_PURCHASE_SQL as sql, portablePurchaseOrderId, receivePortableFirstPurchase,
  startPortableFirstCheckout } from '../../lib/purchases/portable-first-purchase.ts';

export function firstOpenPaymentFixture(environment) {
  const scope = { environment, mode: 'test' };
  const orders = new Map();
  const signingSecret = 'whsec_offline_lifecycle_fixture';
  const planId = 'plan_basic';
  const releaseId = 'release_' + 'a'.repeat(32);
  let sessions = 0;
  let payments = 0;
  return { orders, get payments() { return payments; }, get sessions() { return sessions; }, async pay(index, waitedMs = 0) {
    const workspaceId = await stableId('wsp', `${environment.environmentId}:opening:${index}`);
    const actor = await stableId('usr', workspaceId);
    const orderId = await portablePurchaseOrderId(scope, workspaceId);
    const checkout = await startPortableFirstCheckout({ scope, workspaceId, actor, customerEmail: 'synthetic@example.invalid',
      planId, templateId: 'tplver_restaurant_standard_v1', configuration: {}, amount: 1500, currency: 'CAD',
      planName: 'Fixture Standard', planDescription: '', stripeKey: 'sk_test_lifecycle_fixture',
      async web(statement, args) {
        if (statement === sql.reserve) {
          assert.deepEqual(args.slice(0, 3), [actor, workspaceId, planId]);
          assert.match(args[3], /^[a-f0-9]{64}$/);
          assert.equal(args[4], environment.tenantImage);
          if (orders.has(orderId)) return null;
          orders.set(orderId, { workspaceId, amount: args[7], currency: args[8], status: 'draft' });
          return { orderId, created: true, retryUntil: Date.now() + 600_000 };
        }
        assert.equal(statement, sql.attach);
        assert.deepEqual(args.slice(0, 2), [actor, orderId]);
        const row = orders.get(orderId);
        assert.equal(row.status, 'draft');
        row.status = 'checkout_pending';
        [row.sessionId, row.checkoutUrl] = args.slice(2, 4);
        return true;
      },
    }, async input => {
      const id = `cs_test_Fixture${++sessions}`;
      assert.equal(input.checkoutId, orderId);
      assert.equal(new URL(input.successUrl).hostname, environment.platformHost);
      const url = `https://checkout.stripe.com/c/pay/${id}#synthetic`;
      return { id, url, expiresAt: Date.now() + 600_000 };
    });
    assert.equal(checkout.purchaseOrderId, orderId);
    const record = orders.get(orderId);
    const paymentIntent = `pi_Fixture${index}`;
    const event = { id: `evt_Fixture${index}`, type: 'checkout.session.completed', livemode: false, data: { object: {
      id: record.sessionId, client_reference_id: orderId, livemode: false, mode: 'payment', status: 'complete',
      payment_status: 'paid', metadata: { subscription_purchase_order_id: orderId }, payment_intent: paymentIntent,
      amount_total: record.amount, currency: record.currency.toLowerCase(),
    } } };
    const payload = JSON.stringify(event);
    const stamp = Math.floor(Date.now() / 1000);
    const signature = `t=${stamp},v1=${createHmac('sha256', signingSecret).update(`${stamp}.${payload}`).digest('hex')}`;
    const deliver = () => receivePortableFirstPurchase({ scope, payload, signature, signingSecret, async webhook(statement, args) {
      if (statement === sql.webhookOrder) {
        assert.equal(args[0], orderId);
        return { ...record, planId, releaseId, environmentKind: environment.region === 'ca-central-1' ? 'aws_sandbox' : 'aws_production' };
      }
      assert.equal(statement, sql.complete);
      assert.deepEqual(args.slice(2, 7), [orderId, record.sessionId, paymentIntent, record.amount, record.currency.toLowerCase()]);
      assert.deepEqual(args.slice(-2), [releaseId, environment.tenantImage]);
      const plan = JSON.parse(args[8]);
      assert.equal(plan.cellKey, environment.cellKey);
      assert.equal(plan.region, environment.region);
      if (record.status === 'paid') return 'duplicate';
      assert.equal(record.status, 'checkout_pending');
      record.status = 'paid';
      record.plan = plan;
      payments++;
      return 'accepted';
    } });
    assert.equal(await deliver(), 'accepted');
    assert.equal(await deliver(), 'duplicate');
    return { orderId, workspaceId, waitedMs, instanceId: await stableId('app', orderId), plan: record.plan };
  } };
}
