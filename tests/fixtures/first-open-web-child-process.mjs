import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { delimiter, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createFirstOpenAdminHandlers } from '../../lib/deployments/first-open-admin-http.ts';
import { launchFirstOpenWebChild } from '../../ops/platform-hosting-v1/first-open-web-child.ts';
import { readFirstOpenEnvironment } from '../../ops/platform-hosting-v1/first-open-environment.ts';
import { readFirstOpenInstallation, readInstalledFirstOpenDispatchSelection } from '../../ops/platform-hosting-v1/first-open-installation.ts';
import { createFirstOpenChildDispatchStore } from '../../lib/deployments/execution/ecs-first-open-dispatch-store.ts';
import { PORTABLE_FIXTURE_NOW, createPortableApprovalDatabase } from './first-open-approval-db.mjs';

const main = fileURLToPath(import.meta.url);
const close = () => { if (process.connected) process.disconnect(); };
const send = message => new Promise((done, failed) => process.send(message, error => error ? failed(error) : done()));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|PATH|TEMP|TMP|TEST_OPENSSL_EXECUTABLE|TEST_TENANT_BACKEND_ROOT|FIRST_OPEN_TEST_DEPLOYED)$/i.test(key)));
const deployed = env.FIRST_OPEN_TEST_DEPLOYED ? JSON.parse(env.FIRST_OPEN_TEST_DEPLOYED) : undefined;
export const deployedEnvironment = deployed && readFirstOpenEnvironment(deployed.variables);
const installed = deployedEnvironment && readFirstOpenInstallation(deployed.variables, deployedEnvironment);
if (deployed) assert.equal(deployed.variables.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED, 'true');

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

async function loadWorkerFixtures() {
  // Reuse the production first-open workflow and its test-only dependency ports.
  // Suppress registration only for the imported fixture's sibling test cases.
  const suite = new URL('../deployment-s3-worker.test.ts', import.meta.url).href;
  const hook = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'node:test' && context.parentURL === suite
      ? { url: 'data:text/javascript,export default function test(){}', shortCircuit: true }
      : next(specifier, context);
  } });
  try { return await import(suite); } finally { hook.deregister(); }
}

async function child(executionId, ask) {
  const { ecsFirstOpenFixture, runPortableFirstOpenFixture } = await loadWorkerFixtures();
  const imageChild = '/app/ops/platform-hosting-v1/first-open-child.mjs';
  const bundled = process.platform !== 'win32' && existsSync(imageChild);
  const { runFirstOpenWebChildCommand } = await import(bundled ? imageChild : '../../ops/platform-hosting-v1/first-open-child.ts');
  const portableRegion = process.env.FIRST_OPEN_TEST_PORTABLE_REGION;
  if (portableRegion) {
    assert.ok(['ca-central-1', 'eu-west-1'].includes(portableRegion));
    const authorizedPayment = installed?.tenantPayment.mode === 'tenant-authorized';
    if (authorizedPayment && env.TEST_OPENSSL_EXECUTABLE) {
      process.env.PATH = dirname(env.TEST_OPENSSL_EXECUTABLE) + delimiter + (process.env.PATH ?? '');
    }
    await runFirstOpenWebChildCommand(process.argv.slice(2), {
      ...(bundled ? {} : { verifyImage: async () => {} }),
      createResources: () => assert.fail('portable fixture provides scoped AWS and database replacements'),
      async run(id, { signal }, { announceReady, pid, tokenSha256 }) {
        assert.equal(id, executionId);
        const identity = { executionId, pid, parentPid: process.ppid, tokenSha256, argv: process.argv.slice(2) };
        await announceReady();
        for (let attempt = 0; attempt < 250; attempt++) {
          signal.throwIfAborted();
          if (await ask('loadApproved', identity) === `portable:${portableRegion}`) break;
          if (attempt === 249) throw Error('portable fixture did not observe the matching launch acknowledgement');
          await delay(10, undefined, { signal });
        }
        const paidOrder = await ask('portablePaid', identity);
        const persisted = deployed ? await ask('portableApproval', identity) : null;
        if (deployed) assert.ok(persisted, 'deployed child reads immutable Web approval');
        const isolation = deployed?.isolation && await ask('portableIsolationScenario', identity);
        return runPortableFirstOpenFixture({ region: portableRegion, executionId, signal, ...(paidOrder && { paidOrder }),
          ...(persisted && { approvalSnapshot: persisted.snapshot, dispatchAck: persisted.dispatchAck,
            async onExecutionEvent(event) { assert.equal(await ask('portableExecutionEvent', identity, event), true); } }),
          ...(deployed && { environment: deployedEnvironment, platformDigest: deployed.imageDigest,
            publicSubnets: installed.cell.publicSubnetIds, mediaRoleBoundaryArn: installed.mediaRoleBoundaryArn,
            tenantExecutionRoleBoundaryArn: installed.tenantExecutionRoleBoundaryArn,
            taskArn: deployed.taskArn, taskDefinitionArn: deployed.taskDefinitionArn }),
          ...(authorizedPayment && { payment: {
            readAuthorization: scope => ask('portableReadPaymentAuthorization', identity, scope),
            readSecret: pin => ask('portableGetPaymentSecret', identity, pin),
            async onDenied(proof) { assert.equal(await ask('portablePaymentDenied', identity, proof), true); },
          } }),
          ...(isolation?.retainEndpoints && { surviving: {
            start: spec => ask('portableTenantEndpointStart', identity, spec),
            bind: fence => ask('portableTenantEndpointBind', identity, fence),
            inspect: () => ask('portableTenantEndpointInspect', identity),
          } }),
          ...(isolation?.sibling && { isolation: { sibling: isolation.sibling,
            async onRejected(proof) { assert.equal(await ask('portableIsolationRejected', identity, proof), true); },
          } }),
          ...(isolation?.failInspection && { failedAfterAdmission: 'inspect',
            async onIsolationFailure(proof) { assert.equal(await ask('portableIsolationFailed', identity, proof), true); },
          }),
          child: { pid, tokenSha256, async announceReady() {} }, async onActivation(receipt) {
          assert.equal(await ask('portableActivated', identity, receipt), true);
        } });
      },
    });
    return;
  }
  const { ports, approval, run } = await ecsFirstOpenFixture(executionId);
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
  let paymentFixture;
  let paymentEnvironment;
  const pay = async (region, index, waitedMs) => {
    if (!paymentFixture) {
      const stripe = new URL('../../lib/payments/stripe.ts', import.meta.url).href;
      const hook = registerHooks({ resolve(specifier, context, next) {
        if (specifier === 'cloudflare:workers' && context.parentURL === stripe) {
          return { url: 'data:text/javascript,export const env=Object.freeze({});', shortCircuit: true };
        }
        return next(specifier, context);
      } });
      let firstOpenPaymentFixture;
      try { ({ firstOpenPaymentFixture } = await import('./separated-first-open-payment.mjs')); }
      finally { hook.deregister(); }
      const { portableFixtureEnvironment } = await loadWorkerFixtures();
      paymentEnvironment = deployedEnvironment ?? await portableFixtureEnvironment(region);
      paymentFixture = firstOpenPaymentFixture(paymentEnvironment);
      assert.equal(paymentFixture.orders.size, 0);
    }
    assert.equal(region, paymentEnvironment.region);
    const paid = await paymentFixture.pay(index, waitedMs);
    assert.equal(await ask('recordDynamicPayment', region, paid), true);
    return { ...paid, payments: paymentFixture.payments, sessions: paymentFixture.sessions };
  };
  const host = { taskArn: `arn:aws:ecs:ca-central-1:402010193138:task/techlong-sandbox-platform/${'a'.repeat(32)}`,
    taskDefinitionArn: 'arn:aws:ecs:ca-central-1:402010193138:task-definition/techlong-sandbox-platform-web-v1:42' };
  const store = Object.fromEntries(['begin', 'finish', 'recordExit'].map(name => [name, (...args) => ask(name, ...args)]));
  const approvalDb = deployed && createPortableApprovalDatabase(ask);
  const deployedDispatch = deployed && createFirstOpenChildDispatchStore(approvalDb, deployedEnvironment, { lifecycle: true });
  const start = async (id, mode) => {
    const region = mode?.startsWith('portable:') ? mode.slice('portable:'.length) : undefined;
    const portableLabel = region === 'eu-west-1' ? 'other-fixture' : 'sandbox-fixture';
    const taskPrefix = region === 'eu-west-1' ? 'arn:aws:ecs:eu-west-1:777788889999' : 'arn:aws:ecs:ca-central-1:402010193138';
    const dispatchHost = deployed ? { taskArn: deployed.taskArn, taskDefinitionArn: deployed.taskDefinitionArn } : region ? { taskArn: `${taskPrefix}:task/${portableLabel}-web/${'a'.repeat(32)}`,
      taskDefinitionArn: `${taskPrefix}:task-definition/${portableLabel}-platform-web:1` } : host;
    let launchStore = store;
    if (deployedDispatch) {
      const selection = await readInstalledFirstOpenDispatchSelection(installed, deployedEnvironment, id, approvalDb, PORTABLE_FIXTURE_NOW);
      if (!selection) return;
      launchStore = { ...deployedDispatch, begin: (executionId, currentHost) => deployedDispatch.begin(executionId, currentHost, selection) };
    }
    return launchFirstOpenWebChild(id, dispatchHost, launchStore, executionId => {
      void ask('spawn', id);
      if (mode === 'create-failure') {
        return spawn(`${process.execPath}-missing`, [main, executionId], { env, shell: false, windowsHide: true, stdio: 'ignore' });
      }
      const childProcess = fork(main, [executionId], {
        env: region ? { ...env, FIRST_OPEN_TEST_PORTABLE_REGION: region } : env,
        execArgv: ['--experimental-strip-types'], silent: true, windowsHide: true,
      });
      children.set(executionId, childProcess);
      childProcess.stderr.on('data', data => { if (deployed) process.stderr.write(data); });
      childProcess.stdout.resume();
      childProcess.once('exit', () => children.delete(executionId));
      childProcess.on('message', async message => {
        if (message.kind !== 'rpc') return;
        const value = await ask(message.operation, ...message.args);
        if (childProcess.connected) childProcess.send({ kind: 'response', id: message.id, value }, () => {});
      });
      return childProcess;
    });
  };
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
  return { handlers, authorize, adminStore, afterCommit, interrupt, closeChildren, redeliver, pay };
}

function web(ask) {
  let serial = 0;
  const { handlers, interrupt, closeChildren, redeliver, pay } = createWebFixture(ask);
  process.on('message', async command => {
    if (command.kind !== 'command') return;
    const { id, action, args } = command;
    try {
      let value;
      if (action === 'interrupt') {
        value = interrupt(args[0]);
      } else if (action === 'pay') {
        value = await pay(...args);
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
    catch (error) {
      if (deployed) console.error(error.message);
      process.exitCode = 1;
    }
    finally {
      process.removeAllListeners('disconnect');
      close();
    }
  }
}
