import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

const fixture = fileURLToPath(new URL('./fixtures/first-open-web-child-process.mjs', import.meta.url));
const defaultWebFixture = new URL('./fixtures/first-open-web-child-default-web.mjs', import.meta.url).href;
const defaultWeb = process.env.FIRST_OPEN_TEST_DEFAULT_START;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|PATH|TEMP|TMP)$/i.test(key)));
const stages = ['claim', 'database_initialization:started', 'database_initialization:completed', 'api_deployment:started',
  'api_deployment:completed', 'self_check:started', 'self_check:completed', 'activate', 'readBack'];

test('real Web fixture hosts launch one fixed child per approved order with persistent simulated state', { timeout: 70_000 }, async t => {
  let cursor = 0;
  let nextPort = 33000 + process.pid % 1000;
  const instances = new Map([
    ['app_no_approval', { mode: 'unapproved' }], ['app_concurrent', { mode: 'success' }], ['app_same_host', { mode: 'success' }],
    ['app_migration_failed', { mode: 'migration-failure' }], ['app_spawn_failed', { mode: 'create-failure' }],
    ['app_interrupt', { mode: 'interrupt' }], ['app_restart', { mode: 'interrupt' }],
  ]);
  const executions = new Map();
  const webHosts = new Set();
  const errors = [];
  t.after(() => { for (const web of webHosts) if (web.exitCode === null && !web.signalCode) web.kill(); });

  function operate(web, operation, args) {
    const [id, host, result] = args;
    if (operation === 'approve' || operation === 'view') {
      const seed = instances.get(id);
      if (operation === 'view') {
        const record = seed?.record;
        return { instanceId: id, eligible: Boolean(seed && seed.mode !== 'unapproved' && !record),
          execution: record ? { id: record.id, approvedAt: record.approvedAt, status: record.status, step: record.step } : null,
          events: record?.events ?? [] };
      }
      if (!seed || seed.mode === 'unapproved') return null;
      if (!seed.record) {
        const executionId = `exec_${(++cursor).toString(16).padStart(32, '0')}`;
        const record = { id: executionId, instance: id, approvedAt: Date.now(), status: 'waiting', step: 'approval',
          mode: seed.mode, startedBy: null, spawnCalls: 0, claims: 0, steps: [], events: [] };
        seed.record = record;
        executions.set(executionId, record);
      }
      return { ...seed.record, dispatch: true };
    }
    if (['mode', 'begin', 'spawn', 'finish', 'recordExit'].includes(operation)) {
      const row = executions.get(id);
      if (operation === 'mode') return row?.mode;
      if (operation === 'begin') {
        if (!row || row.startedBy) return false;
        row.startedBy = web.pid;
        row.host = host;
        return true;
      }
      assert.equal(row.startedBy, web.pid);
      if (operation === 'spawn') { row.spawnCalls++; return true; }
      assert.deepEqual(host, row.host);
      if (operation === 'finish') {
        assert.equal(row.launch, undefined);
        row.launch = result;
        if (result.status === 'failed') {
          row.status = 'failed'; row.step = 'task_start';
        }
        return true;
      }
      assert.equal(row.launch.pid, result.pid);
      assert.equal(row.launch.tokenSha256, result.tokenSha256);
      row.exit = result;
      return true;
    }
    const identity = id, row = executions.get(identity.executionId);
    if (operation === 'loadApproved' && !row?.launch) return null;
    assert.ok(row);
    assert.equal(identity.parentPid, web.pid);
    assert.equal(row.startedBy, web.pid);
    assert.notEqual(identity.pid, identity.parentPid);
    assert.deepEqual(identity.argv, [row.id]);
    assert.equal(row.launch?.pid, identity.pid);
    assert.equal(row.launch?.tokenSha256, identity.tokenSha256);
    row.identities ??= new Set();
    row.identities.add(identity.pid);
    if (operation === 'loadApproved') return row.mode;
    if (operation === 'claim') {
      if (row.claims) return false;
      row.claims++;
      row.steps.push('claim');
      return true;
    }
    assert.equal(row.claims, 1);
    if (operation === 'event') {
      const [event] = args.slice(1);
      row.events.push(event);
      row.steps.push(`${event.step}:${event.status}`);
      row.step = event.step;
      row.status = event.status === 'failed' ? 'failed' : 'running';
      return true;
    }
    if (operation === 'atInterruption') { row.interruptible = true; return true; }
    if (operation === 'activate') {
      assert.equal(row.steps.at(-1), 'self_check:completed');
      assert.equal(row.committed, undefined);
      row.committed = true;
      row.steps.push('activate');
      return true;
    }
    if (operation === 'readBack') {
      assert.equal(row.committed, true);
      row.steps.push('readBack');
      row.status = 'succeeded';
      row.step = 'activation';
      return { executionId: row.id, revision: 0 };
    }
    throw Error(`Unknown fixture operation ${operation}`);
  }

  function startWeb() {
    const port = nextPort++;
    const origin = `http://127.0.0.1:${port}`;
    const host = fork(defaultWeb || fixture, defaultWeb ? [] : ['web'], {
      env: { ...env, ...(defaultWeb ? { PORT: String(port) } : {}) },
      execArgv: ['--experimental-strip-types', ...(defaultWeb ? ['--import', defaultWebFixture] : [])],
      silent: true, windowsHide: true,
    });
    webHosts.add(host);
    let diagnostic = '';
    for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1200); });
    const exited = once(host, 'exit');
    let messageId = 0;
    const requests = new Map();
    const send = message => { if (host.connected) host.send(message, error => { if (error && host.connected) errors.push(error); }); };
    host.on('message', message => {
      if (message.kind === 'commandResult') {
        const handler = requests.get(message.id);
        requests.delete(message.id);
        if (message.error) handler?.reject(Error(message.error));
        else handler?.resolve(message.value);
      } else if (message.kind === 'rpc') {
        try { send({ kind: 'response', id: message.id, value: operate(host, message.operation, message.args) }); }
        catch (error) { errors.push(error); send({ kind: 'response', id: message.id, value: null }); }
      }
    });
    const control = (action, ...args) => new Promise((resolve, reject) => {
      const id = ++messageId;
      requests.set(id, { resolve, reject });
      send({ kind: 'command', id, action, args });
    });
    const ready = defaultWeb ? (async () => {
      let last = '';
      for (let attempt = 0; attempt < 100; attempt++) {
        if (host.exitCode !== null || host.signalCode) throw Error(`default Web exited during startup: ${diagnostic}`);
        try {
          const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(200) });
          if (response.ok && (await response.json()).pid === host.pid) return;
          last = `HTTP ${response.status}`;
        } catch (error) { last = error.cause?.code ?? error.message; }
        await delay(30);
      }
      throw Error(`default Web ready check timed out (${last}): ${diagnostic}`);
    })() : undefined;
    void ready?.catch(() => {});
    const request = async (action, ...args) => {
      if (!defaultWeb || !['health', 'view', 'approve'].includes(action)) return control(action, ...args);
      await ready;
      const path = action === 'health' ? '/api/health' : `/api/admin/instances/${args[0]}/first-open`;
      const method = action === 'approve' ? 'POST' : 'GET';
      const response = await fetch(origin + path, { method, headers: method === 'POST' ? { origin } : undefined });
      const body = await response.json();
      return action === 'health' ? body : { status: response.status, body };
    };
    return { host, exited, request };
  }
  async function waitFor(check) {
    const deadline = Date.now() + 10_000;
    do {
      if (errors.length) throw errors[0];
      const value = check();
      if (value) return value;
      await delay(20);
    } while (Date.now() < deadline);
    throw Error(`fixture observation timed out: ${check}`);
  }
  const A = startWeb(), B = startWeb();
  const view = async (host, id) => (await host.request('view', id)).body.data;
  const approve = async (host, id) => {
    const response = await host.request('approve', id);
    assert.equal(response.status, 200);
    return executions.get(response.body.data.id);
  };

  assert.equal((await view(A, 'app_no_approval')).execution, null);
  assert.equal((await A.request('approve', 'app_no_approval')).status, 409);
  assert.equal(executions.size, 0);
  const concurrent = await Promise.all([approve(A, 'app_concurrent'), approve(A, 'app_concurrent'), approve(B, 'app_concurrent')]);
  assert.equal(new Set(concurrent.map(row => row.id)).size, 1);
  const [first] = concurrent;
  await waitFor(() => first.exit);
  const winningHost = first.startedBy === A.host.pid ? A : B;
  const other = await approve(winningHost, 'app_same_host');
  await waitFor(() => other.exit);
  assert.equal(first.startedBy, other.startedBy);
  assert.deepEqual(first.host, other.host);
  assert.notEqual(first.id, other.id);
  for (const row of [first, other]) {
    assert.equal(row.status, 'succeeded');
    assert.equal(row.spawnCalls, 1); assert.equal(row.claims, 1);
    assert.equal(row.identities.size, 1); assert.equal(row.exit.code, 0);
    assert.deepEqual(row.steps, stages);
    assert.equal((await view(winningHost, row.instance)).execution.id, row.id);
  }
  assert.equal((await winningHost.request('health')).pid, winningHost.host.pid);

  const failure = await approve(A, 'app_migration_failed');
  await waitFor(() => failure.exit);
  assert.equal(failure.exit.code, 1);
  assert.deepEqual(failure.steps, ['claim', 'database_initialization:started', 'database_initialization:failed']);
  assert.equal(failure.events.at(-1).errorCode, 'DATABASE_INITIALIZATION_FAILED');
  assert.equal((await view(A, failure.instance)).execution.status, 'failed');

  const failedCreate = await approve(A, 'app_spawn_failed');
  assert.equal(failedCreate.launch.status, 'failed');
  assert.equal(failedCreate.claims, 0);
  await B.request('redeliver', failedCreate.id);
  assert.equal(failedCreate.spawnCalls, 1);

  const interrupted = await approve(A, 'app_interrupt');
  await waitFor(() => interrupted.interruptible);
  assert.equal(await A.request('interrupt', interrupted.id), true);
  await waitFor(() => interrupted.exit);
  assert.deepEqual(interrupted.steps, ['claim', 'database_initialization:started']);
  assert.equal(interrupted.committed, undefined);
  await B.request('redeliver', interrupted.id);
  assert.equal(interrupted.spawnCalls, 1);

  const restarted = await approve(B, 'app_restart');
  await waitFor(() => restarted.interruptible);
  B.host.kill();
  await B.exited;
  const replacement = startWeb();
  assert.notEqual(replacement.host.pid, B.host.pid);
  assert.equal((await view(replacement, restarted.instance)).execution.id, restarted.id);
  await replacement.request('redeliver', restarted.id);
  assert.equal(restarted.spawnCalls, 1); assert.equal(restarted.claims, 1);
  assert.deepEqual(restarted.steps, ['claim', 'database_initialization:started']);
  assert.equal(restarted.committed, undefined);
  assert.equal(restarted.exit, undefined);
  assert.equal((await replacement.request('health')).pid, replacement.host.pid);
  for (const web of [A, replacement]) { await web.request('close'); await web.exited; }
  assert.deepEqual(errors, []);
});
