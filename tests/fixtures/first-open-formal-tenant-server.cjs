/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test entry stubs the sibling backend's require cache. */
const assert = require('node:assert/strict');
const { createServer } = require('node:https');
const { createRequire } = require('node:module');
const { Socket } = require('node:net');
const path = require('node:path');
const tenantPostgresDouble = require('./first-open-tenant-postgres-double.cjs');

// Spawned by the platform fixture once per simulated tenant. Resolve the
// sibling checkout as the deployed package would. Install the SQL boundary
// before loading any tenant services so a real Pool is never constructed.
assert.ok(process.send && process.argv[2], 'local tenant fixture requires an IPC parent and repository path');
const requireTenant = createRequire(path.join(path.resolve(process.argv[2]), 'package.json'));
const database = tenantPostgresDouble();
const pgsqlFile = requireTenant.resolve('./db/pgsql.js');
assert.equal(require.cache[pgsqlFile], undefined);
let managementReadUnavailable = false;
const pool = { ...database.pool, async query(statement, values) {
  if (managementReadUnavailable && typeof statement === 'string' && statement.includes('LEFT JOIN public.saas_licenses')) {
    throw Object.assign(Error('Section 8 simulated management database read unavailable'), { statusCode: 503 });
  }
  return database.pool.query(statement, values);
} };
require.cache[pgsqlFile] = {
  id: pgsqlFile, filename: pgsqlFile, loaded: true,
  exports: { pool, query: pool.query },
};

function buyerApp() {
  // Keep the tenant's actual public app and handlers. Block .env lookups so
  // only the synthetic configuration passed through this fixture is used.
  const dotenvFile = requireTenant.resolve('dotenv');
  require.cache[dotenvFile] = { id: dotenvFile, filename: dotenvFile, loaded: true, exports: { config() {} } };
  Socket.prototype.connect = function rejectOutbound() { throw Error('tenant fixture disallows outbound connections'); };
  Object.assign(process.env, {
    PG_DATABASE_PROFILE: 'full_password',
    APP_READINESS_MODE: 'tenant-v1',
    CORS_ALLOWED_ORIGINS: `https://${process.env.TECHLONG_SAAS_CONTROL_TLS_NAME}`,
    JWT_SECRET_KEY: 'offline-tenant-buyer-fixture-jwt',
    JWT_EXPIRES_IN: '1h',
    MERCHANT_JWT_EXPIRES_IN: '1h',
    IMAGE_STORAGE_PROVIDER: 's3',
    IMAGE_STORAGE_MODE: 'shared-tenant-prefix-v1',
    IMAGE_PUBLIC_BASE_URL: 'https://offline-fixture.example.invalid',
    IMAGE_S3_BUCKET: 'offline-fixture',
    IMAGE_S3_KEY_PREFIX: `tenants/${process.env.SAAS_INSTANCE_ID}/`,
    PAYMENT_PROVIDER: 'stripe',
    STRIPE_SECRET_KEY: 'sk_test_offline_tenant_buyer_fixture',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_offline_tenant_buyer_fixture',
    STRIPE_WEBHOOK_SECRET: 'whsec_offline_tenant_buyer_fixture',
    STRIPE_SUCCESS_URL: 'https://offline-fixture.example.invalid/success',
    STRIPE_CANCEL_URL: 'https://offline-fixture.example.invalid/cancel',
    SMS_PROVIDER: 'demo',
    PGSSLMODE: 'verify-full',
    PGSSL_REJECT_UNAUTHORIZED: 'true',
    PGSSLROOTCERT: '/usr/local/share/ca-certificates/aws-rds-global-bundle.pem',
    PGHOST: 'offline-fixture.example.invalid',
    PGPASSWORD: 'offline-credentials-only',
    PG_EXPECTED_DATABASE_OID: '17000',
    PG_EXPECTED_ROLE_OID: '17001',
    SAAS_LICENSE_AUDIENCE: `speedfeast-instance:${process.env.SAAS_INSTANCE_ID}`,
    SAAS_REQUIRE_INSTANCE_CLAIM: 'true',
  });
  return requireTenant('./app.js');
}

const { createPrivateControlServer } = requireTenant('./services/saas/private-control-server.cjs');
const server = createPrivateControlServer({
  env: process.env, readiness: undefined,
  loadRouter: () => requireTenant('./routes/saas_control.js'),
});
assert.ok(server);
const publicServer = process.argv[3] === 'public' ? createServer({
  key: process.env.TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY,
  cert: process.env.TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE,
  minVersion: 'TLSv1.3',
}, buyerApp()) : undefined;
const listeners = [server, ...(publicServer ? [publicServer] : [])];
Promise.all(listeners.map(listener => new Promise((resolve, reject) => {
  listener.once('error', reject);
  listener.listen(0, '127.0.0.1', resolve);
}))).then(() => process.send({ kind: 'listening', pid: process.pid, port: server.address().port,
  publicPort: publicServer?.address().port })).catch(error => { throw error; });
process.on('message', command => {
  if (command === 'proof') {
    process.send({ kind: 'proof', proof: database.proof() });
    return;
  }
  if (command?.kind === 'rotate-management-tls') {
    server.setSecureContext({ key: command.privateKeyPem, cert: command.certificatePem, minVersion: 'TLSv1.3' });
    process.send({ kind: 'management-tls-rotated' });
    return;
  }
  if (command?.kind === 'set-management-read-unavailable') {
    assert.equal(typeof command.unavailable, 'boolean');
    managementReadUnavailable = command.unavailable;
    process.send({ kind: 'management-read-availability-set' });
    return;
  }
  assert.equal(command, 'close');
  Promise.all(listeners.map(listener => new Promise((resolve, reject) => {
    listener.close(error => error ? reject(error) : resolve());
  }))).then(() => {
    process.send({ kind: 'closed', proof: database.proof() });
  }).catch(error => { throw error; });
});
process.once('disconnect', () => { for (const listener of listeners) if (listener.listening) listener.close(); });
