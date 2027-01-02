import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { createWebFixture, deployedEnvironment, rpc } from './first-open-web-child-process.mjs';
import { firstOpenTestEnvironment } from './first-open-environment.mjs';
import { canonicalJson } from '../../lib/deployments/execution/hash.ts';
import { createHash } from 'node:crypto';
import { portableWebInjectedSecrets, resolvePortableWebTaskSecrets } from './platform-portable-web-secrets.mjs';
import { createPurchaseHttpFixture } from './separated-first-open-http.mjs';
import { fixture as stripeDatabaseFixture, plan as stripePlan } from './platform-stripe-database.mjs';
import { readBackActivatedEntitlement } from './first-open-entitlement-readback.mjs';
import { createFirstOpenWebReviewBinding, firstOpenChildProcessEnvironment } from '../../ops/platform-hosting-v1/first-open-web-child.ts';
import { readFirstOpenInstallation } from '../../ops/platform-hosting-v1/first-open-installation.ts';
import { createPaymentAuthorizationWebFixture } from './first-open-payment-authorization.mjs';

// Mounted by the offline image test only. Keep the real default start.mjs,
// ingress, sockets and child supervisor. Supply the synthetic app adapter at
// the same bootstrap interface as the image's compiled application.
const requestParent = rpc();
const { authorize, adminStore, afterCommit, interrupt, closeChildren, redeliver, pay } = createWebFixture(requestParent);
const adapter = Symbol.for('techlong.test.first-open-web');
const route = new URL('../../app/api/admin/instances/[instanceId]/first-open/route.ts', import.meta.url).href;
const checkoutUrl = new URL('../../app/api/workspaces/[workspaceId]/purchase-orders/route.ts', import.meta.url).href;
const subscriptionCheckoutUrl = new URL('../../app/api/workspaces/[workspaceId]/checkout/route.ts', import.meta.url).href;
const billingUrl = new URL('../../app/api/workspaces/[workspaceId]/billing/route.ts', import.meta.url).href;
const webhookUrl = new URL('../../app/api/stripe/webhook/route.ts', import.meta.url).href;
const healthUrl = new URL('../../app/api/health/route.ts', import.meta.url).href;
const paymentAuthorizationUrl = new URL('../../app/api/workspaces/[workspaceId]/tenant-payment-authorization/route.ts', import.meta.url).href;
const portableRuntime = new URL('../../lib/purchases/portable-first-purchase-runtime.ts', import.meta.url).href;
const portablePurchase = new URL('../../lib/purchases/portable-first-purchase.ts', import.meta.url).href;
const mocks = Symbol.for('techlong.test.first-open-web-ports');
const deployed = process.env.FIRST_OPEN_TEST_DEPLOYED ? JSON.parse(process.env.FIRST_OPEN_TEST_DEPLOYED) : undefined;
const independent = deployed?.independentStripe === true;
if (deployed) {
  const port = process.env.PORT;
  Object.assign(process.env, deployed.variables, portableWebInjectedSecrets(deployed.variables, deployed.secretNames), { PORT: port });
  process.env.TECHLONG_PLATFORM_RDS_CA_PEM = readFileSync(new URL(deployedEnvironment.region === 'ca-central-1'
    ? '../../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt' : './platform-foundation-eu-west-1-test-ca.crt', import.meta.url), 'utf8');
  if (independent) {
    assert.equal(deployed.variables.TECHLONG_PLATFORM_STRIPE_ENABLED, 'true');
    assert.equal(deployed.variables.TECHLONG_PLATFORM_FIRST_PURCHASE, undefined);
    Object.assign(process.env, resolvePortableWebTaskSecrets(deployed), {
      AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE', ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/offline-fixture',
      AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/credentials/offline-fixture',
    });
    const child = firstOpenChildProcessEnvironment(process.env, process.env.TECHLONG_FIRST_OPEN_CONTROL_WRITE_RDS_URL);
    for (const key of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PUBLISHABLE_KEY', 'TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB']) {
      assert.ok(process.env[key]);
      assert.equal(child[key], undefined);
    }
  }
}
const environment = canonicalJson(firstOpenTestEnvironment('402010193138', 'ca-central-1', 'sandbox-fixture', 'sandbox.example.net'));
const purchase = deployed && createPurchaseHttpFixture({ environment: deployedEnvironment,
  environmentKind: deployed.environmentKind, mode: deployed.variables.TECHLONG_PLATFORM_STRIPE_MODE, ask: requestParent,
  section8: Boolean(deployed.tenantRelease), nativeControl: Boolean(deployed.nativeControl) });
const paymentAuthorization = deployed && readFirstOpenInstallation(deployed.variables, deployedEnvironment).tenantPayment.mode === 'tenant-authorized'
  ? createPaymentAuthorizationWebFixture(deployedEnvironment, requestParent) : undefined;
const webDatabase = purchase?.database('web');
const requests = new AsyncLocalStorage();
const stripe = independent && stripeDatabaseFixture(deployedEnvironment.region, deployedEnvironment.region.replaceAll('-', ''), deployed.variables.TECHLONG_PLATFORM_STRIPE_MODE, {
  productPlan: { ...stripePlan, id: 'plan_basic', template_version_id: 'tplver_restaurant_standard_v1' },
  deployment: {
    scope: deployedEnvironment, kind: deployed.environmentKind, environment: process.env,
    async readRelease() {
      const release = await requestParent('portableCatalogRelease', deployedEnvironment.environmentId, deployedEnvironment.tenantImage);
      if (!release) return null;
      assert.equal(release.status, 'ecr_verified');
      assert.equal(release.image.repository + '@' + release.image.manifestDigest, deployedEnvironment.tenantImage);
      return release;
    },
    async recordPayment(paid) {
      const waitedMs = Number(requests.getStore().headers.get('x-fixture-wait-ms'));
      assert.equal(await requestParent('recordDynamicPayment', deployedEnvironment.region, { ...paid, waitedMs }), true);
    },
  },
});
if (deployed?.historicalSubscription) {
  const row = deployed.historicalSubscription;
  stripe.addSubscription({ ...row, current_period_start: Number(row.current_period_start),
    current_period_end: Number(row.current_period_end), created_at: Number(row.created_at), updated_at: Number(row.updated_at) });
}
let approvalDatabase;
globalThis[mocks] = {
  authorize,
  getApiAccount: purchase?.getApiAccount,
  getPlan: purchase?.getPlan,
  getDatabase: () => purchase ? {
    prepare: statement => {
      if (paymentAuthorization?.isStatement(statement)) return paymentAuthorization.database.prepare(statement);
      return (purchase.isWebStatement(statement) ? webDatabase : approvalDatabase).prepare(statement);
    },
    batch: statements => approvalDatabase.batch(statements),
  } : {},
  adminStore: () => {
    const store = adminStore();
    return { ...store, approve(instance, actor, options) {
      if (options?.dispatchKind !== 'web_child' || typeof options.reviewCheck !== 'function') throw Error('default Web missed child approval mode');
      return store.approve(instance, actor, options);
    } };
  },
  env: { TECHLONG_FIRST_OPEN_WEB_CHILD: afterCommit,
    TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK: deployed ? createFirstOpenWebReviewBinding(process.env)() :
      Object.assign(() => {}, { tenantPaymentMode: 'test' }),
    TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: environment,
    TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: createHash('sha256').update(environment).digest('hex'),
    ...deployed?.variables, ...(purchase && {
      TECHLONG_PLATFORM_STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
      TECHLONG_PLATFORM_STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
      TECHLONG_SAAS_CONTROL_RDS_URL: process.env.TECHLONG_SAAS_CONTROL_RDS_URL,
      TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB: process.env.TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB,
      TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB: purchase.database('stripe'),
      AWS_EXECUTION_ENV: process.env.AWS_EXECUTION_ENV,
      ECS_CONTAINER_METADATA_URI_V4: process.env.ECS_CONTAINER_METADATA_URI_V4,
    }), ...(paymentAuthorization && { TECHLONG_TENANT_PAYMENT_AUTHORIZATION: paymentAuthorization.authorize }) },
};
const mockSource = name => `data:text/javascript,${encodeURIComponent(`const p=globalThis[Symbol.for("techlong.test.first-open-web-ports")];${name}`)}`;
if (deployed) globalThis[mocks].openPool = options => {
  assert.equal(options.host, deployedEnvironment.rds.host);
  assert.equal(options.database, 'techlong_control');
  assert.ok(['techlong_platform_web_acceptance_v1', 'techlong_sandbox_first_purchase_webhook'].includes(options.user));
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.ssl.servername, deployedEnvironment.rds.host);
  const pool = stripe ? stripe.pool(options.user) : undefined;
  return { ...pool, on() {}, query(statement, parameters) {
    if (typeof statement === 'string') {
      assert.ok(pool, 'unexpected native operation in the legacy Web fixture');
      return pool.query(statement, parameters);
    }
    assert.equal(statement.query_timeout, 2000);
    assert.match(statement.text, options.user === 'techlong_sandbox_first_purchase_webhook' ?
      /FROM public\.payment_webhook_events WHERE FALSE/ : /FROM public\.subscriptions WHERE FALSE/);
    return { rows: [{ role: options.user, database: options.database, permitted: false }] };
  } };
};
const aliases = {
  '@/db': independent ? new URL('../../db/index.ts', import.meta.url).href :
    mockSource('export const getDatabase=p.getDatabase; export const withStripeWebhookDatabase=()=>{throw Error("unexpected native billing transaction");};'),
  '@/lib/auth/admin-api': mockSource('export const requirePlatformAdminApi=p.authorize;'),
  '@/lib/deployments/first-open-admin-store': deployed
    ? new URL('../../lib/deployments/first-open-admin-store.ts', import.meta.url).href
    : mockSource('export const createFirstOpenAdminStore=p.adminStore;'),
  '@/lib/deployments/first-open-admin-http': new URL('../../lib/deployments/first-open-admin-http.ts', import.meta.url).href,
  '@/ops/platform-hosting-v1/first-open-environment': new URL('../../ops/platform-hosting-v1/first-open-environment.ts', import.meta.url).href,
  'cloudflare:workers': mockSource(independent
    ? 'export const env=new Proxy({}, {get:(_, key)=>p.env[key]});'
    : 'export const env=p.env;'),
};
const paidAliases = {
  '@/lib/auth/account': mockSource('export const getApiAccount=p.getApiAccount; export const assertWorkspaceAccess=(account, id)=>account.workspace.id===id;'),
  '@/lib/admin/management': mockSource('export const getPlan=p.getPlan; export class ManagementError extends Error { constructor(code,message,status){ super(message); Object.assign(this,{code,status}); } }'),
  '@/lib/purchases/management': mockSource('export const createCustomerPurchaseCheckout=()=>{throw Error("unexpected ordinary checkout");}; export const listPurchaseOrders=createCustomerPurchaseCheckout;'),
  '@/lib/payments/management': mockSource('export class StripeFulfillmentUnavailable extends Error {} export const processStripeWebhookEvent=()=>{throw Error("unexpected ordinary webhook");};'),
  '@/lib/purchases/sandbox-first-purchase-runtime': mockSource('export const sandboxFirstPurchaseSelected=()=>false; export const readSandboxPurchaseOrder=undefined, sandboxFirstPurchaseConfig=undefined, sandboxPurchaseCheckout=undefined, sandboxPurchaseWebhook=undefined;'),
};
const adminHttp = new URL('../../lib/admin/http.ts', import.meta.url).href;
const independentOnly = new Set(['@/lib/admin/management', '@/lib/purchases/management', '@/lib/payments/management', '@/lib/purchases/sandbox-first-purchase-runtime']);
const sourceModule = context => context.parentURL?.startsWith('file:') && context.parentURL.startsWith(new URL('../../', import.meta.url).href);
const adminRoutePath = fileURLToPath(route);
registerHooks({ resolve(specifier, context, next) {
  if (deployed && specifier === 'pg' && context.parentURL?.endsWith('/ops/platform-hosting-v1/control-database.mjs')) {
    return { url: mockSource('export default {Pool: class {constructor(options){return p.openPool(options);}}};'), shortCircuit: true };
  }
  if (Object.hasOwn(aliases, specifier) && (context.parentURL?.startsWith('file:') && fileURLToPath(context.parentURL) === adminRoutePath ||
    purchase && sourceModule(context))) {
    return { url: aliases[specifier], shortCircuit: true };
  }
  if (purchase && sourceModule(context)) {
    if (Object.hasOwn(paidAliases, specifier) && !(independent && independentOnly.has(specifier))) return { url: paidAliases[specifier], shortCircuit: true };
    if (!independent && context.parentURL === adminHttp && specifier === './management') return { url: paidAliases['@/lib/admin/management'], shortCircuit: true };
    if (specifier.startsWith('@/') || independent && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/.test(specifier)) {
      const base = specifier.startsWith('@/') ? new URL(`../../${specifier.slice(2)}`, import.meta.url) : new URL(specifier, context.parentURL);
      for (const suffix of ['.ts', '/index.ts', '.mjs']) {
        const candidate = new URL(base.href + suffix);
        if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
      }
    }
    if (context.parentURL === portableRuntime && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/.test(specifier)) return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
  }
  if (specifier === 'vinext/server/prod-server' && context.parentURL?.endsWith('/ops/platform-hosting-v1/start.mjs')) {
    return { url: 'data:text/javascript,export const startProdServer=globalThis[Symbol.for("techlong.test.first-open-web")]', shortCircuit: true };
  }
  return next(specifier, context);
} });
const handlers = await import(route);
let checkout, subscriptionCheckout, webhook, billing, paymentAuthorizationRoute, health;
if (purchase) {
  const { env: nodeBindings } = await import('../../ops/platform-hosting-v1/bindings.mjs');
  globalThis[mocks].env.TECHLONG_PLATFORM_WEB_READY = nodeBindings.TECHLONG_PLATFORM_WEB_READY;
  health = await import(healthUrl);
  const { createPortableApprovalDatabase } = await import('./first-open-approval-db.mjs');
  approvalDatabase = createPortableApprovalDatabase(requestParent, deployedEnvironment);
  purchase.configure(await import(portablePurchase));
  if (independent) {
    const db = nodeBindings.TECHLONG_SAAS_CONTROL_NATIVE_DB;
    const scopedWebDb = {
      prepare(sql) {
        if (paymentAuthorization?.isStatement(sql)) return paymentAuthorization.database.prepare(sql);
        return /first_open_execution|FROM app_instances|read_current_tenant_payment_authorization|SELECT reviewed\.\*|FROM deployment_release\.releases/.test(sql)
          ? approvalDatabase.prepare(sql) : db.prepare(sql);
      },
      batch(statements) { return (Object.hasOwn(statements[0] ?? {}, 'sql') ? approvalDatabase : db).batch(statements); },
    };
    const testPorts = Object.fromEntries(Object.entries(globalThis[mocks].env).filter(([key]) =>
      ['TECHLONG_FIRST_OPEN_WEB_CHILD', 'TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK', 'TECHLONG_TENANT_PAYMENT_AUTHORIZATION'].includes(key)));
    globalThis[mocks].env = new Proxy(testPorts, { get(target, key) {
      if (key === 'TECHLONG_SAAS_CONTROL_NATIVE_DB') return scopedWebDb;
      return Object.hasOwn(target, key) ? target[key] : nodeBindings[key];
    } });
    assert.equal(nodeBindings.TECHLONG_PLATFORM_STRIPE_CONFIGURATION.status, 'ready');
    assert.equal(nodeBindings.TECHLONG_PLATFORM_FIRST_PURCHASE, undefined);
    billing = await import(billingUrl);
    subscriptionCheckout = await import(subscriptionCheckoutUrl);
  }
  globalThis.fetch = independent ? stripe.stripe : purchase.fetch;
  checkout = await import(checkoutUrl);
  webhook = await import(webhookUrl);
  if (paymentAuthorization) paymentAuthorizationRoute = await import(paymentAuthorizationUrl);
}

globalThis[adapter] = async ({ port, host }) => {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers.host}`);
      if (req.method === 'GET' && url.pathname === '/api/health') {
        const readiness = health && await health.GET();
        res.writeHead(readiness?.status ?? 200, { ...readiness && Object.fromEntries(readiness.headers), 'content-type': 'application/json' });
        const purchaseCounts = independent ? stripe.snapshot() : null;
        res.end(JSON.stringify({ pid: process.pid, ...(purchaseCounts ? { sessions: stripe.counters.stripeCreates,
          orders: purchaseCounts.orders.length, payments: purchaseCounts.payments.filter(payment => payment.status === 'paid').length } : purchase?.counters()) }));
        return;
      }
      const instanceId = /^\/api\/admin\/instances\/([a-zA-Z0-9_-]+)\/first-open$/.exec(url.pathname)?.[1];
      const workspaceId = /^\/api\/workspaces\/(wsp_[a-f0-9]{24})\/purchase-orders$/.exec(url.pathname)?.[1];
      const billingWorkspace = /^\/api\/workspaces\/(wsp_[a-f0-9]{24})\/billing$/.exec(url.pathname)?.[1];
      const checkoutWorkspace = /^\/api\/workspaces\/(wsp_[a-f0-9]{24})\/checkout$/.exec(url.pathname)?.[1];
      const authorizationWorkspace = /^\/api\/workspaces\/(wsp_[a-f0-9]{24})\/tenant-payment-authorization$/.exec(url.pathname)?.[1];
      const method = req.method;
      if (paymentAuthorizationRoute && authorizationWorkspace && ['GET', 'POST', 'DELETE'].includes(method)) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(url, { method, headers: req.headers, ...(chunks.length && { body: Buffer.concat(chunks) }) });
        const reply = await purchase.inRequest(request, () => paymentAuthorizationRoute[method](request, {
          params: Promise.resolve({ workspaceId: authorizationWorkspace }),
        }));
        res.writeHead(reply.status, Object.fromEntries(reply.headers));
        res.end(await reply.text());
        return;
      }
      if (purchase && (workspaceId && ['GET', 'POST'].includes(method) || url.pathname === '/api/stripe/webhook' && method === 'POST' ||
          billing && billingWorkspace && method === 'GET' || subscriptionCheckout && checkoutWorkspace && method === 'POST')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(url, { method, headers: req.headers, ...(method === 'POST' && { body: Buffer.concat(chunks) }) });
        const reply = await requests.run(request, () => purchase.inRequest(request, () => workspaceId
          ? checkout[method](request, { params: Promise.resolve({ workspaceId }) }) : billingWorkspace
            ? billing.GET(request, { params: Promise.resolve({ workspaceId: billingWorkspace }) }) : checkoutWorkspace
              ? subscriptionCheckout.POST(request, { params: Promise.resolve({ workspaceId: checkoutWorkspace }) }) : webhook.POST(request)));
        res.writeHead(reply.status, Object.fromEntries(reply.headers));
        res.end(await reply.text());
        return;
      }
      if (!instanceId || !['GET', 'POST'].includes(method)) {
        res.writeHead(404).end();
        return;
      }
      const request = new Request(url, { method, headers: req.headers });
      const reply = await handlers[method](request, { params: Promise.resolve({ instanceId }) });
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      res.end(await reply.text());
    } catch (error) {
      if (deployed) console.error('Offline route failed', error);
      res.writeHead(500).end();
    }
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, host, done);
  });
  return { server };
};

process.on('message', async ({ kind, id, action, args }) => {
  if (kind !== 'command') return;
  try {
    let value;
    if (action === 'interrupt') value = interrupt(args[0]);
    if (action === 'pay') value = await pay(...args);
    if (action === 'stripe-state' && independent) value = { ...stripe.snapshot(), counters: { ...stripe.counters }, pid: process.pid };
    if (action === 'stripe-control-activation-commit' && independent) value = stripe.commitActivation(args[0]);
    if (action === 'stripe-control-activation-confirm' && independent) value = stripe.confirmActivation(...args);
    if (action === 'stripe-entitlement-readback' && independent) value = await readBackActivatedEntitlement(
      () => stripe.connectEntitlementReadback(args[1]), args[0]);
    if (action === 'stripe-subscription-status' && independent) {
      assert.ok(['active', 'paused', 'past_due', 'canceled'].includes(args[1]));
      stripe.patchSubscription(args[0], { status: args[1] });
      value = true;
    }
    if (action === 'redeliver') { await redeliver(args[0]); value = true; }
    if (action === 'close') { closeChildren(); value = true; }
    if (process.connected) process.send({ kind: 'commandResult', id, value }, () => {
      if (action === 'close') process.kill(process.pid, 'SIGTERM');
    });
  } catch (error) {
    if (process.connected) process.send({ kind: 'commandResult', id, error: String(error.message) });
  }
});
