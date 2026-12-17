import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createWebFixture, deployedEnvironment, rpc } from './first-open-web-child-process.mjs';
import { firstOpenTestEnvironment } from './first-open-environment.mjs';
import { canonicalJson } from '../../lib/deployments/execution/hash.ts';
import { createHash } from 'node:crypto';
import { portableWebInjectedSecrets } from './platform-portable-web-secrets.mjs';
import { createPurchaseHttpFixture } from './separated-first-open-http.mjs';
import { createFirstOpenWebReviewBinding } from '../../ops/platform-hosting-v1/first-open-web-child.ts';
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
const webhookUrl = new URL('../../app/api/stripe/webhook/route.ts', import.meta.url).href;
const paymentAuthorizationUrl = new URL('../../app/api/workspaces/[workspaceId]/tenant-payment-authorization/route.ts', import.meta.url).href;
const portableRuntime = new URL('../../lib/purchases/portable-first-purchase-runtime.ts', import.meta.url).href;
const portablePurchase = new URL('../../lib/purchases/portable-first-purchase.ts', import.meta.url).href;
const mocks = Symbol.for('techlong.test.first-open-web-ports');
const deployed = process.env.FIRST_OPEN_TEST_DEPLOYED ? JSON.parse(process.env.FIRST_OPEN_TEST_DEPLOYED) : undefined;
if (deployed) {
  const port = process.env.PORT;
  Object.assign(process.env, deployed.variables, portableWebInjectedSecrets(deployed.variables, deployed.secretNames), { PORT: port });
}
const environment = canonicalJson(firstOpenTestEnvironment('402010193138', 'ca-central-1', 'sandbox-fixture', 'sandbox.example.net'));
const purchase = deployed && createPurchaseHttpFixture({ environment: deployedEnvironment,
  environmentKind: deployed.environmentKind, mode: deployed.variables.TECHLONG_PLATFORM_STRIPE_MODE, ask: requestParent,
  section8: Boolean(deployed.tenantRelease), nativeControl: Boolean(deployed.nativeControl) });
const paymentAuthorization = deployed && readFirstOpenInstallation(deployed.variables, deployedEnvironment).tenantPayment.mode === 'tenant-authorized'
  ? createPaymentAuthorizationWebFixture(deployedEnvironment, requestParent) : undefined;
const webDatabase = purchase?.database('web');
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
const aliases = {
  '@/db': mockSource('export const getDatabase=p.getDatabase;'),
  '@/lib/auth/admin-api': mockSource('export const requirePlatformAdminApi=p.authorize;'),
  '@/lib/deployments/first-open-admin-store': deployed
    ? new URL('../../lib/deployments/first-open-admin-store.ts', import.meta.url).href
    : mockSource('export const createFirstOpenAdminStore=p.adminStore;'),
  '@/lib/deployments/first-open-admin-http': new URL('../../lib/deployments/first-open-admin-http.ts', import.meta.url).href,
  '@/ops/platform-hosting-v1/first-open-environment': new URL('../../ops/platform-hosting-v1/first-open-environment.ts', import.meta.url).href,
  'cloudflare:workers': mockSource('export const env=p.env;'),
};
const paidAliases = {
  '@/lib/auth/account': mockSource('export const getApiAccount=p.getApiAccount;'),
  '@/lib/admin/management': mockSource('export const getPlan=p.getPlan; export class ManagementError extends Error { constructor(code,message,status){ super(message); Object.assign(this,{code,status}); } }'),
  '@/lib/purchases/management': mockSource('export const createCustomerPurchaseCheckout=()=>{throw Error("unexpected ordinary checkout");}; export const listPurchaseOrders=createCustomerPurchaseCheckout;'),
  '@/lib/payments/management': mockSource('export const processStripeWebhookEvent=()=>{throw Error("unexpected ordinary webhook");};'),
  '@/lib/purchases/sandbox-first-purchase-runtime': mockSource('export const sandboxFirstPurchaseSelected=()=>false; export const readSandboxPurchaseOrder=undefined, sandboxFirstPurchaseConfig=undefined, sandboxPurchaseCheckout=undefined, sandboxPurchaseWebhook=undefined;'),
};
const adminHttp = new URL('../../lib/admin/http.ts', import.meta.url).href;
const sourceModule = context => context.parentURL?.startsWith('file:') && context.parentURL.startsWith(new URL('../../', import.meta.url).href);
const adminRoutePath = fileURLToPath(route);
registerHooks({ resolve(specifier, context, next) {
  if (Object.hasOwn(aliases, specifier) && (context.parentURL?.startsWith('file:') && fileURLToPath(context.parentURL) === adminRoutePath ||
    purchase && sourceModule(context))) {
    return { url: aliases[specifier], shortCircuit: true };
  }
  if (purchase && sourceModule(context)) {
    if (Object.hasOwn(paidAliases, specifier)) return { url: paidAliases[specifier], shortCircuit: true };
    if (context.parentURL === adminHttp && specifier === './management') return { url: paidAliases['@/lib/admin/management'], shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    if (context.parentURL === portableRuntime && specifier.startsWith('./')) return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true };
  }
  if (specifier === 'vinext/server/prod-server' && context.parentURL?.endsWith('/ops/platform-hosting-v1/start.mjs')) {
    return { url: 'data:text/javascript,export const startProdServer=globalThis[Symbol.for("techlong.test.first-open-web")]', shortCircuit: true };
  }
  return next(specifier, context);
} });
const handlers = await import(route);
let checkout, webhook, paymentAuthorizationRoute;
if (purchase) {
  const { createPortableApprovalDatabase } = await import('./first-open-approval-db.mjs');
  approvalDatabase = createPortableApprovalDatabase(requestParent, deployedEnvironment);
  purchase.configure(await import(portablePurchase));
  globalThis.fetch = purchase.fetch;
  checkout = await import(checkoutUrl);
  webhook = await import(webhookUrl);
  if (paymentAuthorization) paymentAuthorizationRoute = await import(paymentAuthorizationUrl);
}

globalThis[adapter] = async ({ port, host }) => {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers.host}`);
      if (req.method === 'GET' && url.pathname === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ pid: process.pid, ...purchase?.counters() }));
        return;
      }
      const instanceId = /^\/api\/admin\/instances\/([a-zA-Z0-9_-]+)\/first-open$/.exec(url.pathname)?.[1];
      const workspaceId = /^\/api\/workspaces\/(wsp_[a-f0-9]{24})\/purchase-orders$/.exec(url.pathname)?.[1];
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
      if (purchase && (workspaceId && ['GET', 'POST'].includes(method) || url.pathname === '/api/stripe/webhook' && method === 'POST')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(url, { method, headers: req.headers, ...(method === 'POST' && { body: Buffer.concat(chunks) }) });
        const reply = await purchase.inRequest(request, () => workspaceId
          ? checkout[method](request, { params: Promise.resolve({ workspaceId }) }) : webhook.POST(request));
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
    if (action === 'redeliver') { await redeliver(args[0]); value = true; }
    if (action === 'close') { closeChildren(); value = true; }
    if (process.connected) process.send({ kind: 'commandResult', id, value }, () => {
      if (action === 'close') process.kill(process.pid, 'SIGTERM');
    });
  } catch (error) {
    if (process.connected) process.send({ kind: 'commandResult', id, error: String(error.message) });
  }
});
