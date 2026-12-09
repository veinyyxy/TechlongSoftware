import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hash } from '../ops/temporary-idle/environment-cfn.mjs';
import { planFirstOpenRds0014 } from '../scripts/apply-reviewed-first-open-rds-0014.ts';
import {
  bindControlReceipt, CONTROL_RECEIPT_SCHEMA, verifyControlSecretPins, verifyPlatformWebsite,
} from '../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs';

const scope = { account: '402010193138', region: 'ca-central-1', environment: 'sandbox',
  stackName: 'techlong-sandbox-platform-hosting-v1' };
const instance = { identifier: 'techlong-sandbox-control-pg16', resourceId: `db-${'A'.repeat(24)}`,
  host: 'techlong-sandbox-control-pg16.abcdef.ca-central-1.rds.amazonaws.com', port: 5432, engineVersion: '16.14' };
const environment = { stackId: `arn:aws:cloudformation:${scope.region}:${scope.account}:stack/${scope.stackName}/abc123`,
  rds: { ...instance, publiclyAccessible: false } };
const secret = `arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:`;
const control = { host: instance.host, database: 'techlong_control', logins: {
  web: { role: 'techlong_platform_web_acceptance_v1', arn: secret + 'test-web-abcdef', jsonKey: 'url', versionId: 'a'.repeat(32) },
  stripe: { role: 'techlong_sandbox_first_purchase_webhook', arn: secret + 'test-stripe-abcdef', jsonKey: 'url', versionId: 'b'.repeat(32) },
} };
const record = { workspaceId: 'wsp_fixture', orderId: 'ord_fixture', orderStatus: 'paid', paymentRecordId: 'pay_fixture',
  paymentStatus: 'paid', amount: 1000, currency: 'CAD' };
const migrationBinding = { host: instance.host, databaseOid: '43210', migratorRoleOid: '12345', approvedUntil: '2026-12-01T20:00:00.000Z' };

test('binds a separate 0014 readback and rejects a changed physical instance or migration plan', async () => {
  const { plan, planSha256 } = await planFirstOpenRds0014(migrationBinding);
  const receipt = { schema: CONTROL_RECEIPT_SCHEMA, scope, stackId: environment.stackId, instance, database: control.database,
    logins: control.logins, migrationBinding, migration: { outcome: 'already_applied', planSha256,
      migration: [plan.migration.filename, plan.migration.checksum] }, evidence: {
      databaseSwitchSha256: '1'.repeat(64), migration0014ReadbackSha256: '2'.repeat(64), secretBindingsSha256: hash(control.logins),
    }, record };
  const input = { receipt, scope, environment, control };
  assert.deepEqual(await bindControlReceipt(input), { receiptSha256: hash(receipt), record, evidence: receipt.evidence });
  assert.equal(await bindControlReceipt({ ...input, receipt: null }), null);
  await assert.rejects(bindControlReceipt({ ...input, environment: { ...environment,
    rds: { ...environment.rds, resourceId: `db-${'B'.repeat(24)}` } } }), /CONTROL_INSTANCE_BINDING/);
  await assert.rejects(bindControlReceipt({ ...input, receipt: { ...receipt, migrationBinding: {
    ...migrationBinding, databaseOid: '9876',
  } } }), /CONTROL_MIGRATION_BINDING/);
  await assert.rejects(bindControlReceipt({ ...input, control: { ...control, logins: { ...control.logins,
    stripe: { ...control.logins.stripe, versionId: 'c'.repeat(32) },
  } } }), /CONTROL_DATABASE_BINDING/);
});

test('reads version metadata only and rejects a missing approved version', async () => {
  const calls = [];
  const request = async (service, action, { SecretId }) => {
    calls.push([service, action, SecretId]);
    const pin = Object.values(control.logins).find(login => login.arn === SecretId);
    return { ARN: SecretId, VersionIdsToStages: { [pin.versionId]: ['AWSPREVIOUS'] } };
  };
  assert.equal((await verifyControlSecretPins({ request, scope, control })).verified, 2);
  assert.deepEqual(calls, Object.values(control.logins).map(({ arn }) => ['secretsmanager', 'describe-secret', arn]));
  await assert.rejects(verifyControlSecretPins({ request: async (_, __, { SecretId }) => ({ ARN: SecretId, VersionIdsToStages: {} }),
    scope, control }), /CONTROL_SECRET_READBACK/);
});

test('historical four-pin readiness reads only Web and Stripe metadata until opening is enabled', async () => {
  const { web, stripe } = control.logins;
  const reader = { ...web, role: 'techlong_saas_first_open_reader', arn: secret + 'test-reader-abcdef' };
  const writer = { ...web, role: 'techlong_saas_first_open_writer', arn: secret + 'test-writer-abcdef' };
  const logins = { web, stripe, reader, writer };
  const calls = [];
  const request = async (service, action, { SecretId }) => {
    calls.push([service, action, SecretId]);
    const pin = Object.values(logins).find(login => login.arn === SecretId);
    return { ARN: SecretId, VersionIdsToStages: { [pin.versionId]: ['AWSCURRENT'] } };
  };
  const args = { request, scope, control: { ...control, logins } };
  assert.equal((await verifyControlSecretPins(args)).verified, 2);
  assert.deepEqual(calls.splice(0), [web, stripe].map(pin => ['secretsmanager', 'describe-secret', pin.arn]));
  assert.equal((await verifyControlSecretPins({ ...args, enableOpening: true })).verified, 4);
  assert.deepEqual(calls, Object.values(logins).map(pin => ['secretsmanager', 'describe-secret', pin.arn]));
});

test('readiness rejects malformed login maps and refuses active opening with two pins before reading any Secret', async () => {
  const { web, stripe } = control.logins;
  const reader = { ...web, role: 'techlong_saas_first_open_reader', arn: secret + 'test-reader-abcdef' };
  const request = async () => assert.fail('Secret metadata must not be read');
  for (const [enableOpening, logins] of [
    [false, { web, stripe, reader }],
    [false, { web, stripe: { ...stripe, role: reader.role } }],
    [false, { web, stripe: { ...stripe, arn: web.arn } }],
    [false, { web, unknown: stripe }],
    [true, { web, stripe }],
  ]) {
    await assert.rejects(verifyControlSecretPins({
      request, scope, control: { ...control, logins }, enableOpening,
    }), /CONTROL_LOGIN_SCOPE/);
  }
});

test('reuses authenticated order and payment readback without sending credentials to other paths or hosts', async () => {
  const cookie = `saas_session=${'c'.repeat(64)}`;
  const domain = 'console.sandbox.techlong.cloud';
  const order = { id: record.orderId, workspaceId: record.workspaceId, status: record.orderStatus,
    paymentRecordId: record.paymentRecordId, paymentStatus: record.paymentStatus, amount: record.amount, currency: record.currency };
  const calls = [];
  function responses(data, orderStatus = 200) {
    return async (url, options) => {
      calls.push(url.pathname);
      assert.equal(url.protocol, 'https:');
      assert.equal(url.hostname, domain);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers.cookie, url.pathname.startsWith('/api/workspaces/') ? cookie : undefined);
      if (url.pathname === '/api/health') return Response.json({ data: { status: 'ok', service: 'saas-platform' } },
        { headers: { 'cache-control': 'no-store' } });
      if (url.pathname === '/login') return new Response('登录');
      return Response.json({ success: true, data, error: null }, { status: orderStatus, headers: { 'cache-control': 'no-store' } });
    };
  }
  const verified = await verifyPlatformWebsite({ domain, record }, { sessionCookie: cookie, fetch: responses(order) });
  assert.deepEqual(verified, { verified: true, domain, health: true, login: true, controlRecord: true, recordSha256: hash(record) });
  assert.deepEqual(calls, ['/api/health', '/login', '/api/workspaces/wsp_fixture/purchase-orders/ord_fixture']);
  await assert.rejects(verifyPlatformWebsite({ domain, record }, { sessionCookie: cookie,
    fetch: responses({ ...order, paymentRecordId: 'pay_wrong' }) }), /CONTROL_RECORD_READBACK/);
  await assert.rejects(verifyPlatformWebsite({ domain, record }, { sessionCookie: cookie,
    fetch: responses(order, 302) }), /CONTROL_RECORD_READBACK/);
  await assert.rejects(verifyPlatformWebsite({ domain: 'unapproved.test', record }, { sessionCookie: cookie,
    fetch: () => assert.fail('must refuse the host before any HTTP request') }), /WEBSITE_ORIGIN/);
});
