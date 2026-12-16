import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { operatePortableApprovalDatabase, persistPortablePayment } from './fixtures/first-open-approval-db.mjs';
import { readFirstOpenEnvironment } from '../ops/platform-hosting-v1/first-open-environment.ts';
import { readFirstOpenInstallation } from '../ops/platform-hosting-v1/first-open-installation.ts';
import { createTenantPaymentAuthorizationStore } from './fixtures/first-open-payment-authorization.mjs';
import { payOverHttp } from './fixtures/separated-first-open-http.mjs';
import { createSurvivingTenantEndpoints } from './fixtures/first-open-loopback-control.ts';

const fixture = fileURLToPath(new URL('./fixtures/first-open-web-child-process.mjs', import.meta.url));
const defaultWebFixture = new URL('./fixtures/first-open-web-child-default-web.mjs', import.meta.url).href;
const defaultWeb = process.env.FIRST_OPEN_TEST_DEFAULT_START;
const acceptedDeployments = process.env.FIRST_OPEN_TEST_DEPLOYMENTS ? JSON.parse(process.env.FIRST_OPEN_TEST_DEPLOYMENTS) : {};
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|PATH|TEMP|TMP|TEST_OPENSSL_EXECUTABLE|TEST_TENANT_BACKEND_ROOT)$/i.test(key)));
const stages = ['claim', 'database_initialization:started', 'database_initialization:completed', 'api_deployment:started',
  'api_deployment:completed', 'self_check:started', 'self_check:completed', 'activate', 'readBack'];
const portableEvents = [...stages.slice(1, 7), 'activation:started', 'activation:commit', 'activation:readback', 'activation:completed'];
const sandboxInstance = `app_${'1'.repeat(24)}`;
const secondInstance = `app_${'2'.repeat(24)}`;
const versionFor = (workspace, label) => createHash('sha256').update(`${label}:${workspace}`).digest('hex');
const isolationResources = ['certificate', 'database', 'network', 'role', 's3', 'secret'];

test('real Web fixture hosts launch one fixed child per approved order with persistent simulated state', { timeout: 190_000 }, async t => {
  let cursor = 0;
  let nextPort = 33000 + process.pid % 1000;
  const instances = new Map([
    ['app_no_approval', { mode: 'unapproved' }], ['app_concurrent', { mode: 'success' }], ['app_same_host', { mode: 'success' }],
    ['app_migration_failed', { mode: 'migration-failure' }], ['app_spawn_failed', { mode: 'create-failure' }],
    ['app_interrupt', { mode: 'interrupt' }], ['app_restart', { mode: 'interrupt' }],
    [sandboxInstance, { mode: 'portable:ca-central-1' }], [secondInstance, { mode: 'portable:eu-west-1' }],
  ]);
  const executions = new Map();
  const webHosts = new Set();
  const webEnvironments = new WeakMap();
  const tenantPayments = new WeakMap();
  const isolationScenarios = new Map();
  const endpoints = createSurvivingTenantEndpoints();
  const errors = [];
  t.after(() => { for (const web of webHosts) if (web.exitCode === null && !web.signalCode) web.kill(); });
  t.after(() => endpoints.closeAll());

  async function operate(web, operation, args) {
    const [id, host, result] = args;
    const environment = webEnvironments.get(web);
    const payments = tenantPayments.get(web);
    if (operation === 'paymentAuthorizationDescribe') {
      assert.ok(payments);
      return payments.store.describe(id);
    }
    if (operation === 'paymentAuthorizationRegister') {
      assert.ok(payments);
      return payments.store.register(...args);
    }
    if (operation === 'approvalDb') {
      const dispatch = (name, ...args) => operate(web, name, args);
      return operatePortableApprovalDatabase({ instances, executions, environment, dispatch }, id, host);
    }
    if (operation === 'recordDynamicPayment') {
      const [region, paid] = args;
      assert.match(paid.instanceId, /^app_[a-f0-9]{24}$/);
      assert.equal(instances.has(paid.instanceId), false);
      assert.equal(paid.plan.region, region);
      const persisted = environment && await persistPortablePayment(paid, environment);
      instances.set(paid.instanceId, { mode: `portable:${region}`, paid, persisted });
      return true;
    }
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
          mode: seed.mode, paid: seed.paid, startedBy: null, spawnCalls: 0, claims: 0, steps: [], events: [] };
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
        if (row.snapshot) assert.equal(row.snapshot.environmentId, environment?.environmentId);
        row.startedBy = web.pid;
        row.host = host;
        row.dispatchStartedAt = row.approvedAt;
        if (row.snapshot) row.events.push({ step: 'task_start', status: 'started', at: row.approvedAt, errorCode: null });
        return true;
      }
      assert.equal(row.startedBy, web.pid);
      if (operation === 'spawn') { row.spawnCalls++; return true; }
      assert.deepEqual(host, row.host);
      if (operation === 'finish') {
        assert.equal(row.launch, undefined);
        row.launch = result;
        if (row.snapshot) row.events.push({ step: 'task_start', status: result.status === 'acknowledged' ? 'completed' : result.status,
          at: row.approvedAt, errorCode: result.status === 'failed' ? 'CHILD_PROCESS_CREATION_FAILED' : null });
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
    if (operation === 'portablePaid') return row.paid ?? null;
    if (operation === 'portableIsolationScenario') return isolationScenarios.get(row.instance) ?? null;
    if (operation === 'portableTenantEndpointStart' || operation === 'portableTenantEndpointBind' ||
        operation === 'portableTenantEndpointInspect') {
      assert.equal(isolationScenarios.get(row.instance)?.retainEndpoints, true);
      if (operation === 'portableTenantEndpointStart') {
        assert.equal(host.instanceId, row.instance);
        assert.equal(host.hostname, row.snapshot.hostname);
        return endpoints.start(row.id, host);
      }
      if (operation === 'portableTenantEndpointBind') return endpoints.bind(row.id, host);
      return endpoints.inspect(row.id);
    }
    if (operation === 'portableIsolationRejected' || operation === 'portableIsolationFailed') {
      const scenario = isolationScenarios.get(row.instance);
      assert.ok(scenario);
      const rejected = operation === 'portableIsolationRejected';
      assert.ok(rejected ? scenario.sibling : scenario.failInspection);
      const field = rejected ? 'isolationRejections' : 'isolationFailure';
      assert.equal(row[field], undefined);
      row[field] = host;
      return true;
    }
    if (operation === 'portableReadPaymentAuthorization') {
      const request = host;
      assert.ok(payments);
      assert.deepEqual(request, { environmentId: row.snapshot.environmentId, workspaceId: row.snapshot.workspaceId,
        approvedAt: row.snapshot.approvedAt });
      row.paymentAuthorizationReads = (row.paymentAuthorizationReads ?? 0) + 1;
      const fault = payments.faults.get(request.workspaceId);
      if (fault?.kind === 'revoke-before-write' && row.paymentAuthorizationReads === 5) {
        const revoked = await payments.httpRequest('DELETE', request.workspaceId, { etag: fault.etag });
        assert.deepEqual(revoked, { status: 200, outcome: 'revoked', etag: null });
      }
      const pinned = payments.store.current(request.environmentId, request.workspaceId, request.approvedAt);
      if (fault?.kind === 'foreign-workspace') {
        return { ...pinned, arn: pinned.arn.replace(request.workspaceId, 'wsp_' + 'f'.repeat(24)) };
      }
      return pinned;
    }
    if (operation === 'portableGetPaymentSecret') {
      const request = host;
      assert.ok(payments);
      const { workspaceId } = row.snapshot;
      const consent = payments.store.registered.find(item => item.workspaceId === workspaceId);
      assert.deepEqual(request, { arn: consent.arn, versionId: consent.versionId });
      row.paymentSecretReads = (row.paymentSecretReads ?? 0) + 1;
      if (!payments.store.allowsVersion(workspaceId, request.arn, request.versionId)) return null;
      const fault = payments.faults.get(workspaceId);
      if (fault?.kind === 'revoke-after-get') {
        const revoked = await payments.httpRequest('DELETE', workspaceId, { etag: fault.etag });
        assert.deepEqual(revoked, { status: 200, outcome: 'revoked', etag: null });
      }
      // Generate synthetic values only across the private SDK port, never in a test receipt.
      const token = versionFor(request.versionId, request.arn);
      return { ARN: request.arn, VersionId: fault?.kind === 'wrong-returned-version' ? versionFor(workspaceId, 'wrong-version') : request.versionId,
        SecretString: JSON.stringify({ stripe_secret_key: `sk_live_${token}`, stripe_webhook_secret: `whsec_${token}` }) };
    }
    if (operation === 'portablePaymentDenied') {
      assert.ok(payments);
      assert.equal(row.paymentDenial, undefined);
      row.paymentDenial = host;
      return true;
    }
    if (operation === 'portableApproval') return row.snapshot ? { snapshot: row.snapshot, dispatchAck: {
      ...row.host, approvedBy: row.approvedBy, startedAt: row.dispatchStartedAt, ackAt: row.approvedAt,
      outcome: row.launch.status, pid: row.launch.pid, tokenSha256: row.launch.tokenSha256,
    } } : null;
    if (operation === 'portableExecutionEvent') {
      assert.ok(row.snapshot);
      const [, event] = args;
      assert.ok(Number.isSafeInteger(event.at) && event.at >= row.approvedAt);
      const previous = row.events.at(-1);
      const allowed = event.status === 'started' && previous.status === 'completed' ||
        event.step === previous.step && previous.status === 'started' && ['completed', 'failed', 'unknown'].includes(event.status);
      assert.ok(allowed, `unexpected lifecycle update ${event.step}:${event.status} after ${previous.step}:${previous.status}`);
      row.events.push(event);
      row.step = event.step;
      row.status = event.status === 'failed' || event.status === 'unknown' ? event.status : 'running';
      return true;
    }
    if (operation === 'portableActivated') {
      const [, receipt] = args;
      assert.match(row.mode, /^portable:/);
      assert.equal(row.portableReceipt, undefined);
      assert.equal(receipt.executionId, row.id);
      assert.equal(receipt.instanceId, row.instance);
      assert.equal(receipt.region, row.mode.slice('portable:'.length));
      assert.match(row.host.taskArn, new RegExp(`^arn:aws:ecs:${receipt.region}:`));
      assert.equal(receipt.revision, 0);
      assert.deepEqual(receipt.events, portableEvents);
      if (row.snapshot) {
        assert.equal(receipt.approvedScopeSha256, row.snapshot.approvedScopeSha256);
        assert.equal(receipt.reviewSha256, row.snapshot.reviewSha256);
        assert.equal(row.events.at(-1).step, 'activation');
        assert.equal(row.events.at(-1).status, 'completed');
      }
      row.portableReceipt = receipt;
      row.status = 'succeeded';
      row.step = 'activation';
      return true;
    }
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

  function startWeb(deployed) {
    const port = nextPort++;
    const origin = `http://127.0.0.1:${port}`;
    const host = fork(defaultWeb || fixture, defaultWeb ? [] : ['web'], {
      env: { ...env, ...(defaultWeb ? { PORT: String(port) } : {}),
        ...(deployed && { FIRST_OPEN_TEST_DEPLOYED: JSON.stringify({ ...deployed, isolation: Boolean(deployed.isolation) }) }) },
      execArgv: ['--experimental-strip-types', ...(defaultWeb ? ['--import', defaultWebFixture] : [])],
      silent: true, windowsHide: true,
    });
    webHosts.add(host);
    const webScope = deployed && readFirstOpenEnvironment(deployed.variables);
    if (webScope) webEnvironments.set(host, webScope);
    let diagnostic = '';
    for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1200); });
    const exited = once(host, 'exit');
    const externalOrigin = deployed?.variables.TECHLONG_PLATFORM_PUBLIC_ORIGIN;
    const forwarded = externalOrigin ? { host: new URL(externalOrigin).host, 'x-forwarded-proto': 'https', 'x-forwarded-port': '443' } : {};
    const http = (path, { body, headers, ...options } = {}) => new Promise((resolve, reject) => {
      const request = httpRequest(origin + path, { ...options, timeout: 25_000, headers: { ...forwarded, ...headers,
        ...(body && { 'content-length': Buffer.byteLength(body) }) } }, response => {
        const body = [];
        response.on('data', chunk => body.push(chunk));
        response.once('aborted', () => reject(Error('local Web response aborted')));
        response.once('end', () => resolve(new Response(Buffer.concat(body), { status: response.statusCode, headers: response.headers })));
      });
      request.once('timeout', () => request.destroy(Error(`local Web request timed out (${path}): ${diagnostic}`)));
      request.once('error', reject);
      request.end(body);
    });
    let messageId = 0;
    const requests = new Map();
    const send = message => { if (host.connected) host.send(message, error => { if (error && host.connected) errors.push(error); }); };
    host.on('message', async message => {
      if (message.kind === 'commandResult') {
        const handler = requests.get(message.id);
        requests.delete(message.id);
        if (message.error) handler?.reject(Error(message.error));
        else handler?.resolve(message.value);
      } else if (message.kind === 'rpc') {
        try { send({ kind: 'response', id: message.id, value: await operate(host, message.operation, message.args) }); }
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
          const response = await http('/api/health', { headers: forwarded, signal: AbortSignal.timeout(200) });
          if (response.ok && (await response.json()).pid === host.pid) return;
          last = `HTTP ${response.status}`;
        } catch (error) { last = error.cause?.code ?? error.message; }
        await delay(30);
      }
      throw Error(`default Web ready check timed out (${last}): ${diagnostic}`);
    })() : undefined;
    void ready?.catch(() => {});
    const payments = webScope && readFirstOpenInstallation(deployed.variables, webScope).tenantPayment.mode === 'tenant-authorized'
      ? { store: createTenantPaymentAuthorizationStore({ environment: webScope, environmentKind: deployed.environmentKind }), faults: new Map(),
        async httpRequest(method, workspaceId, { as = workspaceId, etag, origin = externalOrigin } = {}) {
          await ready;
          const response = await http(`/api/workspaces/${workspaceId}/tenant-payment-authorization`, {
            method, headers: { origin, 'x-fixture-owner': `lifecycle:${as}`, ...(etag && { 'if-match': etag }) },
          });
          const { outcome, ...extra } = await response.json();
          assert.deepEqual(extra, {});
          return { status: response.status, outcome, etag: response.headers.get('etag') };
        },
      } : null;
    if (payments) tenantPayments.set(host, payments);
    const request = async (action, ...args) => {
      if (action === 'pay' && deployed) {
        const [region, index, waitedMs] = args;
        const environment = readFirstOpenEnvironment(deployed.variables);
        assert.equal(region, environment.region);
        await ready;
        return payOverHttp(http, environment, externalOrigin, deployed.variables.TECHLONG_PLATFORM_STRIPE_MODE, index, waitedMs);
      }
      if (!defaultWeb || !['health', 'view', 'approve'].includes(action)) return control(action, ...args);
      await ready;
      const path = action === 'health' ? '/api/health' : `/api/admin/instances/${args[0]}/first-open`;
      const method = action === 'approve' ? 'POST' : 'GET';
      const response = await http(path, { method, headers: { ...forwarded, ...(method === 'POST' && { origin: externalOrigin ?? origin }) } });
      const body = await response.json();
      return action === 'health' ? body : { status: response.status, body };
    };
    return { host, exited, request, payments, diagnostic: () => diagnostic };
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

  const sandboxRun = await approve(A, sandboxInstance);
  const secondRun = await approve(B, secondInstance);
  for (const [host, row] of [[A, sandboxRun], [B, secondRun]]) {
    await waitFor(() => row.exit);
    assert.equal(row.exit.code, 0, host.diagnostic());
    assert.equal(row.identities.size, 1);
    assert.ok(row.portableReceipt);
    await host.request('redeliver', row.id);
    assert.equal(row.spawnCalls, 1);
    const shown = await view(host, row.instance);
    assert.equal(shown.execution.id, row.id);
    assert.equal(shown.execution.status, 'succeeded');
    assert.equal((await host.request('health')).pid, host.host.pid);
    t.diagnostic(`${row.portableReceipt.region}: Web pid=${host.host.pid}, child pid=${row.exit.pid}, spawns=${row.spawnCalls}, independent activation readback verified`);
  }
  assert.notEqual(sandboxRun.portableReceipt.environmentId, secondRun.portableReceipt.environmentId);
  assert.match(sandboxRun.portableReceipt.imageDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(sandboxRun.portableReceipt.imageDigest, secondRun.portableReceipt.imageDigest);

  assert.equal([...instances.values()].filter(instance => instance.paid).length, 0);
  const businessHosts = ['ca-central-1', 'eu-west-1'].map(region => [startWeb(acceptedDeployments[region]), region]);
  const environmentReceipts = [];
  async function authorizePayment(host, paid) {
    const workspaceId = instances.get(paid.instanceId).paid.workspaceId;
    const { store, httpRequest } = host.payments;
    const pinned = await store.issue(workspaceId, versionFor(workspaceId, 'consented'), { previousVersionId: versionFor(workspaceId, 'previous') });
    assert.deepEqual(await httpRequest('GET', workspaceId), { status: 200, outcome: 'absent', etag: null });
    const descriptions = store.describes.length;
    assert.deepEqual(await httpRequest('POST', workspaceId, { as: 'wsp_' + 'f'.repeat(24) }),
      { status: 403, outcome: 'denied', etag: null });
    assert.equal(store.describes.length, descriptions);
    const consent = await httpRequest('POST', workspaceId);
    assert.equal(consent.status, 200);
    assert.equal(consent.outcome, 'authorized');
    assert.match(consent.etag, /^"[a-f0-9]{64}"$/);
    assert.deepEqual(await httpRequest('GET', workspaceId), consent);
    return { ...pinned, etag: consent.etag, workspaceId };
  }

  function verifyPaymentConsumption(row, pinned) {
    const { paymentProof } = row.portableReceipt;
    assert.equal(paymentProof?.arn, pinned.arn);
    assert.equal(paymentProof?.versionId, pinned.versionId);
    assert.equal(paymentProof?.secretReads, 1);
    assert.equal(paymentProof?.runtimeSecretWrites, 1);
    assert.equal(row.paymentAuthorizationReads, 5);
    assert.equal(row.paymentSecretReads, 1);
    assert.doesNotMatch(JSON.stringify(row.portableReceipt), /sk_live_|whsec_|SecretString|PRIVATE KEY/);
  }
  async function verifyDynamicIsolation(host, region, completed, deployed) {
    const [retiring, ...survivors] = completed;
    const swapProof = survivors[1].isolationRejections;
    assert.ok(swapProof, 'expected swap evidence from the real opening child of C');
    assert.deepEqual(Object.keys(swapProof.checks).sort(), isolationResources);
    assert.equal(swapProof.unauthorizedWrites, 0);
    assert.equal(swapProof.networkRequests, 0);
    const readSurvivors = () => Promise.all(survivors.map(async row => {
      const shown = await view(host, row.instance);
      assert.equal(shown.execution.id, row.id);
      assert.equal(shown.execution.status, 'succeeded');
      const { databaseProof, ...observation } = await endpoints.probe(row.id);
      const { commits, rollbacks, instances, completedOperations, provisioningAuditRows } = databaseProof;
      assert.deepEqual({ commits, rollbacks, instances, completedOperations, provisioningAuditRows },
        { commits: 1, rollbacks: 0, instances: 1, completedOperations: 1, provisioningAuditRows: 1 });
      return observation;
    }));
    await endpoints.probe(retiring.id);
    const before = await readSurvivors();
    assert.equal(before.every(row => row.buyerStatus === 200 && typeof row.buyerStoreId === 'string'), true);
    assert.notEqual(before[0].buyerStoreId, before[1].buyerStoreId, 'B and C retain their own stores');
    const failed = await host.request('pay', region, 10, 0);
    await authorizePayment(host, failed);
    isolationScenarios.set(failed.instanceId, { failInspection: true });
    const failedRow = await approve(host, failed.instanceId);
    await waitFor(() => failedRow.exit);
    assert.equal(failedRow.exit.code, 1, host.diagnostic());
    assert.equal(failedRow.spawnCalls, 1);
    assert.ok(failedRow.isolationFailure, 'expected physical evidence from the failed child of A');
    assert.equal(failedRow.isolationFailure.claims, 1);
    assert.equal(failedRow.isolationFailure.activations, 0);
    assert.ok(failedRow.isolationFailure.writes.includes('material:readback'));
    assert.equal(failedRow.portableReceipt, undefined);
    const failure = await view(host, failed.instanceId);
    assert.equal(failure.execution.status, 'failed');
    assert.equal(failure.execution.step, 'self_check');
    assert.deepEqual(failure.events.slice(-3).map(event => `${event.step}:${event.status}`),
      ['api_deployment:completed', 'self_check:started', 'self_check:failed']);
    assert.deepEqual(await readSurvivors(), before, 'B and C after A opening failed');

    const { runDynamicTenantRetirement } = await import('./fixtures/dynamic-tenant-retirement.mjs');
    const { target } = JSON.parse(await readFile(deployed.isolation.config, 'utf8'));
    const withdrawal = await runDynamicTenantRetirement(t, { target, environment: readFirstOpenEnvironment(deployed.variables),
      tenant: retiring.portableReceipt,
      survivors: survivors.map(row => row.portableReceipt) });
    assert.equal(withdrawal.outcome, 'TENANT_RETIRED');
    assert.ok(withdrawal.tenantOnlyWrites > 0);
    assert.equal(withdrawal.otherTenantWrites, 0);
    assert.equal(withdrawal.sharedResourceWrites, 0);
    await endpoints.close(retiring.id);
    await endpoints.assertClosed(retiring.id);
    assert.deepEqual(await readSurvivors(), before, 'B and C after A retirement');
    t.diagnostic(`${region} tenant-isolation A-open-failed=1 A-retired=1 B/C-probed-after-failure=2 B/C-probed-after-retirement=2 swaps=6 unauthorized-writes=0`);
    t.diagnostic(`${region} tenant-isolation buyer-store=200 strict-ready=200 private-control=200 public-management=404 original-tenant-processes=2`);
    t.diagnostic(`${region} tenant-isolation A-retirement-writes=${withdrawal.tenantOnlyWrites} other-tenant-writes=0 shared-resource-writes=0`);
    t.diagnostic(`${region} tenant-isolation-checks ${JSON.stringify(swapProof.checks)}`);
  }
  for (const [host, region] of businessHosts) {
    const firstPid = (await host.request('health')).pid;
    const peer = businessHosts.find(([, otherRegion]) => otherRegion !== region)?.[0];
    const completed = [];
    const isolation = acceptedDeployments[region]?.isolation;
    for (const [index, waitedMs] of [0, 11 * 3_600_000, 55 * 60_000].entries()) {
      const paid = await host.request('pay', region, index + 1, waitedMs);
      assert.equal(paid.payments, index + 1);
      assert.equal(paid.sessions, index + 1);
      assert.equal((await view(host, paid.instanceId)).execution, null);
      const pinned = host.payments && await authorizePayment(host, paid);
      if (isolation) isolationScenarios.set(paid.instanceId, {
        retainEndpoints: true, ...(index === 2 && { sibling: completed[1].portableReceipt }),
      });
      if (acceptedDeployments[region]) {
        const countBefore = executions.size;
        assert.equal((await peer.request('view', paid.instanceId)).status, 404);
        assert.equal((await peer.request('approve', paid.instanceId)).status, 409);
        assert.equal(executions.size, countBefore);
      }
      const [row, ...duplicateApprovals] = await Promise.all(Array.from({ length: acceptedDeployments[region] && index === 0 ? 3 : 1 },
        () => approve(host, paid.instanceId)));
      assert.ok(duplicateApprovals.every(duplicate => duplicate.id === row.id));
      await waitFor(() => row.exit);
      assert.equal(row.exit.code, 0, host.diagnostic());
      assert.equal(row.spawnCalls, 1);
      assert.equal(row.portableReceipt.claims, 1);
      assert.equal(row.portableReceipt.instanceId, paid.instanceId);
      assert.match(row.portableReceipt.certificateFingerprintSha256, /^[a-f0-9]{64}$/);
      assert.equal(row.portableReceipt.loopbackTlsRequests.length, 5);
      if (pinned) verifyPaymentConsumption(row, pinned);
      if (acceptedDeployments[region]) {
        assert.ok(row.snapshot);
        assert.equal(row.portableReceipt.approvedScopeSha256, row.snapshot.approvedScopeSha256);
        if (env.TEST_TENANT_BACKEND_ROOT) {
          assert.equal(row.portableReceipt.formalTenantDatabaseProof?.commits, 1);
          assert.equal(row.portableReceipt.formalTenantDatabaseProof?.provisionedPoolReads, 3);
        }
      }
      const shown = await view(host, paid.instanceId);
      assert.equal(shown.execution.status, 'succeeded');
      if (acceptedDeployments[region]) {
        assert.equal(shown.execution.id, row.id);
        assert.deepEqual(shown.events.map(({ step, status }) => `${step}:${status}`),
          ['approval:completed', 'task_start:started', 'task_start:completed', ...portableEvents.filter(event =>
            event.endsWith(':started') || event.endsWith(':completed'))]);
      }
      assert.equal((await host.request('health')).pid, firstPid);
      completed.push(row);
    }
    assert.equal(new Set(completed.map(row => row.exit.pid)).size, 3);
    assert.equal(new Set(completed.map(row => row.portableReceipt.imageDigest)).size, 1);
    for (const field of ['tenantStackId', 'tenantServiceArn', 'tenantDatabase', 'runtimeSecretArn', 'mediaPrefix',
      'certificateFingerprintSha256', 'tenantExecutionRoleArn']) {
      const observed = completed.map(row => row.portableReceipt[field]);
      assert.ok(observed.every(value => typeof value === 'string' && value.length));
      assert.equal(new Set(observed).size, 3);
    }
    const mediaBuckets = completed.map(row => row.portableReceipt.mediaBucket);
    assert.ok(mediaBuckets.every(value => typeof value === 'string' && value.length));
    assert.equal(new Set(mediaBuckets).size, 1);
    assert.equal(new Set(completed.map(row => row.portableReceipt.environmentId)).size, 1);
    environmentReceipts.push(completed[0].portableReceipt);
    if (acceptedDeployments[region]) {
      const actual = acceptedDeployments[region];
      assert.ok(completed.every(row => row.host.taskDefinitionArn === actual.taskDefinitionArn && row.host.taskArn === actual.taskArn));
      t.diagnostic(`${region} reused formal deployment ${actual.taskDefinitionArn} image ${actual.imageDigest}`);
      t.diagnostic(`${region} purchase-http=3 approval-snapshot=3 cross-environment-write=0 formal-tenant-handler=${env.TEST_TENANT_BACKEND_ROOT ? 3 : 0}`);
    }
    t.diagnostic(`${region} dynamically paid orders=${completed.length}, approved children=${completed.length}, TLS connections exercised for ${completed.length} tenant identities, Web PID=${firstPid}`);
    if (region === 'ca-central-1') {
      let ninth;
      for (let ordinal = 4; ordinal <= 9; ordinal++) ninth = await host.request('pay', region, ordinal, 60 * 60_000);
      assert.equal(ninth.payments, 9);
      assert.equal(ninth.sessions, 9);
      const pinned = host.payments && await authorizePayment(host, ninth);
      const row = await approve(host, ninth.instanceId);
      await waitFor(() => row.exit);
      assert.equal(row.exit.code, 0);
      assert.equal(row.spawnCalls, 1);
      assert.equal(row.portableReceipt.instanceId, ninth.instanceId);
      if (pinned) verifyPaymentConsumption(row, pinned);
      assert.equal((await host.request('health')).pid, firstPid);
      t.diagnostic(`${region} ninth distinct paid order activated, same Web PID ${firstPid}`);
    }
    if (host.payments) t.diagnostic(`${region} authorized-tenant-payment=3 exact-version-read=3 runtime-secret-write=3`);
    if (isolation) await verifyDynamicIsolation(host, region, completed, acceptedDeployments[region]);
  }
  const negative = businessHosts.find(([, region]) => region === 'eu-west-1')?.[0];
  if (negative?.payments) {
    const failures = [
      ['revoked', 1, 0, 'WEB_FIRST_OPEN_TENANT_PAYMENT_AUTHORIZATION_REQUIRED'],
      ['foreign-workspace', 1, 0, 'WEB_FIRST_OPEN_TENANT_PAYMENT_AUTHORIZATION_REQUIRED'],
      ['changed-provider-tag', 3, 1, 'TENANT_PAYMENT_SOURCE_FAILED'],
      ['wrong-returned-version', 3, 1, 'TENANT_PAYMENT_SOURCE_FAILED'],
      ['revoke-after-get', 4, 1, 'TENANT_PAYMENT_SOURCE_FAILED'],
      ['revoke-before-write', 5, 1, 'TENANT_PAYMENT_AUTHORIZATION_UNCONFIRMED'],
    ];
    for (const [index, [kind, authorizationReads, secretReads, denial]] of failures.entries()) {
      const paid = await negative.request('pay', 'eu-west-1', index + 4, 0);
      const pinned = await authorizePayment(negative, paid);
      const { store, faults, httpRequest } = negative.payments;
      faults.set(pinned.workspaceId, { kind, etag: pinned.etag });
      if (kind === 'revoked') {
        assert.deepEqual(await httpRequest('DELETE', pinned.workspaceId, { etag: pinned.etag }),
          { status: 200, outcome: 'revoked', etag: null });
      } else if (kind === 'changed-provider-tag') {
        await store.issue(pinned.workspaceId, versionFor(pinned.workspaceId, 'rotated'), { previousVersionId: pinned.versionId });
      }
      const row = await approve(negative, paid.instanceId);
      await waitFor(() => row.exit);
      assert.equal(row.exit.code, 1, negative.diagnostic());
      assert.ok(row.paymentDenial, `${kind}: missing rejection proof`);
      const { reason, ...actual } = row.paymentDenial;
      assert.equal(reason, denial);
      assert.deepEqual(actual, { authorizationReads, secretReads, runtimeSecretWrites: 0, stackWrites: 0 });
      assert.equal(row.portableReceipt, undefined);
      assert.equal((await view(negative, paid.instanceId)).execution.status, 'failed');
    }
    t.diagnostic(`eu-west-1 tenant-payment-denied=${failures.length} runtime-secret-write=0 workload-stack-write=0 activation=0`);
  }
  await Promise.all(businessHosts.map(async ([host]) => {
    await host.request('close');
    await host.exited;
  }));
  assert.equal(environmentReceipts[0].imageDigest, environmentReceipts[1].imageDigest);
  assert.notEqual(environmentReceipts[0].environmentId, environmentReceipts[1].environmentId);
  assert.notEqual(environmentReceipts[0].mediaBucket, environmentReceipts[1].mediaBucket);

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
