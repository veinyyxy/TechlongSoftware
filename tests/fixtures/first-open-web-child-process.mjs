import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createFirstOpenAdminHandlers } from '../../lib/deployments/first-open-admin-http.ts';
import { launchFirstOpenWebChild } from '../../ops/platform-hosting-v1/first-open-web-child.ts';

const main = fileURLToPath(import.meta.url);
const close = () => { if (process.connected) process.disconnect(); };
const send = message => new Promise((done, failed) => process.send(message, error => error ? failed(error) : done()));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|PATH|TEMP|TMP)$/i.test(key)));

export function rpc() {
  const pending = new Map();
  let next = 0;
  process.on('message', message => {
    if (message.kind !== 'response') return;
    const resolve = pending.get(message.id);
    pending.delete(message.id);
    resolve?.(message.value);
  });
  process.on('disconnect', () => {
    for (const resolve of pending.values()) resolve(undefined);
    pending.clear();
  });
  return (operation, ...args) => {
    const id = ++next;
    return new Promise((resolve, reject) => {
      pending.set(id, resolve);
      void send({ kind: 'rpc', id, operation, args }).catch(error => { pending.delete(id); reject(error); });
    });
  };
}

async function child(executionId, ask) {
  // Reuse the production first-open workflow and its test-only dependency ports.
  // Suppress registration only for the imported fixture's sibling test cases.
  const suite = new URL('../deployment-s3-worker.test.ts', import.meta.url).href;
  const hook = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'node:test' && context.parentURL === suite
      ? { url: 'data:text/javascript,export default function test(){}', shortCircuit: true }
      : next(specifier, context);
  } });
  const { ecsFirstOpenFixture } = await import(suite);
  hook.deregister();
  const { ports, approval, run } = await ecsFirstOpenFixture(executionId);
  const imageChild = '/app/ops/platform-hosting-v1/first-open-child.mjs';
  const bundled = process.platform !== 'win32' && existsSync(imageChild);
  const { runFirstOpenWebChildCommand } = await import(bundled ? imageChild : '../../ops/platform-hosting-v1/first-open-child.ts');
  await runFirstOpenWebChildCommand(process.argv.slice(2), {
    ...(bundled ? {} : { verifyImage: async () => {} }),
    createResources: () => assert.fail('fixture uses synthetic business ports only'),
    async run(id, { signal }, { announceReady, pid, tokenSha256 }) {
      assert.equal(id, executionId);
      await announceReady();
      const identity = { executionId, pid, parentPid: process.ppid, tokenSha256, argv: process.argv.slice(2) };
      let mode;
      for (let attempt = 0; attempt < 250; attempt++) {
        signal.throwIfAborted();
        mode = await ask('loadApproved', identity);
        if (mode) break;
        await delay(10);
      }
      if (!mode) throw Error('safe fixture did not observe a persisted matching acknowledgement');
      const claim = ports.claimApproved;
      ports.claimApproved = async (...args) => await ask('claim', identity) ? claim(...args) : null;
      ports.lifecycle = {
        record: async (_approval, _job, event) => { assert.equal(await ask('event', identity, event), true); },
        complete: async ({ approval: completed, job }) => {
          assert.equal(completed.executionId, executionId);
          assert.equal(job.id, approval.jobId);
          assert.equal(await ask('activate', identity), true);
          assert.deepEqual(await ask('readBack', identity), { executionId, revision: 0 });
          return { outcome: 'activated', revision: 0 };
        },
      };
      if (mode === 'migration-failure' || mode === 'interrupt') {
        ports.management.dependencies.tenantDatabase.migrateTenantDatabase = async () => {
          if (mode === 'interrupt') {
            await ask('atInterruption', identity);
            await delay(60_000, undefined, { signal });
          }
          throw Object.assign(Error('synthetic migration failed'), { code: 'TENANT_MIGRATION_FAILED' });
        };
      }
      return run();
    },
  });
}

export function createWebFixture(ask) {
  const children = new Map();
  const host = { taskArn: `arn:aws:ecs:ca-central-1:402010193138:task/techlong-sandbox-platform/${'a'.repeat(32)}`,
    taskDefinitionArn: 'arn:aws:ecs:ca-central-1:402010193138:task-definition/techlong-sandbox-platform-web-v1:42' };
  const store = Object.fromEntries(['begin', 'finish', 'recordExit'].map(name => [name, (...args) => ask(name, ...args)]));
  const start = async (id, mode) => launchFirstOpenWebChild(id, host, store, executionId => {
    void ask('spawn', id);
    if (mode === 'create-failure') {
      return spawn(`${process.execPath}-missing`, [main, executionId], { env, shell: false, windowsHide: true, stdio: 'ignore' });
    }
    const childProcess = fork(main, [executionId], { env, execArgv: ['--experimental-strip-types'], silent: true, windowsHide: true });
    children.set(executionId, childProcess);
    childProcess.stderr.resume();
    childProcess.stdout.resume();
    childProcess.once('exit', () => children.delete(executionId));
    childProcess.on('message', async message => {
      if (message.kind !== 'rpc') return;
      const value = await ask(message.operation, ...message.args);
      if (childProcess.connected) childProcess.send({ kind: 'response', id: message.id, value }, () => {});
    });
    return childProcess;
  });
  const actor = { id: 'admin_fixture', isPlatformAdmin: true, status: 'active' };
  const authorize = async () => ({ account: { user: actor }, response: null });
  const adminStore = () => ({
      read: (instance, _actor, execution) => ask('view', instance, execution),
      async approve(instance, _actor, options) {
        const record = await ask('approve', instance);
        if (record?.dispatch) await options?.afterCommit(record.id);
        return record && { id: record.id, status: record.status, step: record.step, approvedAt: record.approvedAt };
      },
  });
  const afterCommit = async id => start(id, await ask('mode', id));
  const handlers = createFirstOpenAdminHandlers({ authorize, store: adminStore,
    approvalOptions: () => ({ databaseProfile: 'full_password', afterCommit }),
  });
  const interrupt = id => children.get(id)?.kill('SIGKILL') ?? false;
  const closeChildren = () => { for (const childProcess of children.values()) childProcess.kill(); };
  const redeliver = async id => start(id, await ask('mode', id));
  return { handlers, authorize, adminStore, afterCommit, interrupt, closeChildren, redeliver };
}

function web(ask) {
  let serial = 0;
  const { handlers, interrupt, closeChildren, redeliver } = createWebFixture(ask);
  process.on('message', async command => {
    if (command.kind !== 'command') return;
    const { id, action, args } = command;
    try {
      let value;
      if (action === 'interrupt') {
        value = interrupt(args[0]);
      } else if (action === 'health') {
        value = { pid: process.pid, handledRequests: ++serial };
      } else if (action === 'close') {
        closeChildren();
        await send({ kind: 'commandResult', id, value: true });
        close();
        return;
      } else if (action === 'redeliver') {
        await redeliver(args[0]);
        value = true;
      } else {
        const [instance] = args;
        const method = action === 'approve' ? 'POST' : 'GET';
        const response = await handlers[method](new Request(`http://fixture.invalid/api/admin/instances/${instance}/first-open`, {
          method, headers: { origin: 'http://fixture.invalid' },
        }), { params: Promise.resolve({ instanceId: instance }) });
        value = { status: response.status, body: await response.json() };
      }
      await send({ kind: 'commandResult', id, value });
    } catch (error) {
      if (process.connected) await send({ kind: 'commandResult', id, error: String(error.message) });
    }
  });
}

if (process.argv[1] === main) {
  const ask = rpc();
  if (process.argv[2] === 'web') {
    web(ask);
  } else {
    try { await child(process.argv[2], ask); }
    catch { process.exitCode = 1; }
    finally {
      process.removeAllListeners('disconnect');
      close();
    }
  }
}
