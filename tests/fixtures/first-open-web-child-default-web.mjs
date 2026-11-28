import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createWebFixture, rpc } from './first-open-web-child-process.mjs';

// Mounted by the offline image test only. Keep the real default start.mjs,
// ingress, sockets and child supervisor. Supply the synthetic app adapter at
// the same bootstrap interface as the image's compiled application.
const { authorize, adminStore, afterCommit, interrupt, closeChildren, redeliver } = createWebFixture(rpc());
const adapter = Symbol.for('techlong.test.first-open-web');
const route = new URL('../../app/api/admin/instances/[instanceId]/first-open/route.ts', import.meta.url).href;
const mocks = Symbol.for('techlong.test.first-open-web-ports');
globalThis[mocks] = {
  authorize,
  adminStore: () => {
    const store = adminStore();
    return { ...store, approve(instance, actor, options) {
      if (options?.dispatchKind !== 'web_child') throw Error('default Web missed child approval mode');
      return store.approve(instance, actor, options);
    } };
  },
  env: { TECHLONG_FIRST_OPEN_WEB_CHILD: afterCommit },
};
const mockSource = name => `data:text/javascript,${encodeURIComponent(`const p=globalThis[Symbol.for("techlong.test.first-open-web-ports")];${name}`)}`;
const aliases = {
  '@/db': mockSource('export const getDatabase=()=>({});'),
  '@/lib/auth/admin-api': mockSource('export const requirePlatformAdminApi=p.authorize;'),
  '@/lib/deployments/first-open-admin-store': mockSource('export const createFirstOpenAdminStore=p.adminStore;'),
  '@/lib/deployments/first-open-admin-http': new URL('../../lib/deployments/first-open-admin-http.ts', import.meta.url).href,
  'cloudflare:workers': mockSource('export const env=p.env;'),
};
registerHooks({ resolve(specifier, context, next) {
  if (Object.hasOwn(aliases, specifier) && context.parentURL?.startsWith('file:') && fileURLToPath(context.parentURL) === fileURLToPath(route)) {
    return { url: aliases[specifier], shortCircuit: true };
  }
  if (specifier === 'vinext/server/prod-server' && context.parentURL?.endsWith('/ops/platform-hosting-v1/start.mjs')) {
    return { url: 'data:text/javascript,export const startProdServer=globalThis[Symbol.for("techlong.test.first-open-web")]', shortCircuit: true };
  }
  return next(specifier, context);
} });
const handlers = await import(route);

globalThis[adapter] = async ({ port, host }) => {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET' && url.pathname === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ pid: process.pid }));
        return;
      }
      const instanceId = /^\/api\/admin\/instances\/([a-zA-Z0-9_-]+)\/first-open$/.exec(url.pathname)?.[1];
      const method = req.method;
      if (!instanceId || !['GET', 'POST'].includes(method)) {
        res.writeHead(404).end();
        return;
      }
      const request = new Request(url, { method, headers: req.headers });
      const reply = await handlers[method](request, { params: Promise.resolve({ instanceId }) });
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      res.end(await reply.text());
    } catch {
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
    if (action === 'redeliver') { await redeliver(args[0]); value = true; }
    if (action === 'close') { closeChildren(); value = true; }
    if (process.connected) process.send({ kind: 'commandResult', id, value }, () => {
      if (action === 'close') process.kill(process.pid, 'SIGTERM');
    });
  } catch (error) {
    if (process.connected) process.send({ kind: 'commandResult', id, error: String(error.message) });
  }
});
