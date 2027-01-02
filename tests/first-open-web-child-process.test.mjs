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
import { deliverIndependentPayment, payOverHttp, purchaseWithoutCatalogRelease, renewOverHttp } from './fixtures/separated-first-open-http.mjs';
import { createSurvivingTenantEndpoints } from './fixtures/first-open-loopback-control.ts';
import { readbackFaults } from './fixtures/first-open-entitlement-readback.mjs';

const fixture = fileURLToPath(new URL('./fixtures/first-open-web-child-process.mjs', import.meta.url));
const defaultWebFixture = new URL('./fixtures/first-open-web-child-default-web.mjs', import.meta.url).href;
const defaultWeb = process.env.FIRST_OPEN_TEST_DEFAULT_START;
const acceptedDeployments = process.env.FIRST_OPEN_TEST_DEPLOYMENTS ? JSON.parse(process.env.FIRST_OPEN_TEST_DEPLOYMENTS) : {};
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|PATH|TEMP|TMP|TEST_OPENSSL_EXECUTABLE|TEST_TENANT_BACKEND_ROOT|FIRST_OPEN_TEST_CLOCK_MS)$/i.test(key)));
const stages = ['claim', 'database_initialization:started', 'database_initialization:completed', 'api_deployment:started',
  'api_deployment:completed', 'self_check:started', 'self_check:completed', 'activate', 'readBack'];
const portableEvents = [...stages.slice(1, 7), 'activation:started', 'activation:commit', 'activation:readback', 'activation:completed'];
const sandboxInstance = `app_${'1'.repeat(24)}`;
const secondInstance = `app_${'2'.repeat(24)}`;
const versionFor = (workspace, label) => createHash('sha256').update(`${label}:${workspace}`).digest('hex');
const isolationResources = ['certificate', 'database', 'network', 'role', 's3', 'secret'];

test('real Web fixture hosts launch one fixed child per approved order with persistent simulated state', { timeout: 295_000 }, async t => {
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
  const webDeployments = new WeakMap();
  const webControls = new WeakMap();
  const tenantPayments = new WeakMap();
  const paymentStores = new Map();
  const missingCatalog = new Set();
  const isolationScenarios = new Map();
  const approvalRaces = new Map();
  const endpoints = createSurvivingTenantEndpoints();
  const errors = [];
  t.after(() => { for (const web of webHosts) if (web.exitCode === null && !web.signalCode) web.kill(); });
  t.after(() => endpoints.closeAll());

  async function operate(web, operation, args) {
    const [id, host, result] = args;
    const environment = webEnvironments.get(web);
    const deployed = webDeployments.get(web);
    const payments = tenantPayments.get(web);
    if (operation === 'portableCatalogRelease') {
      assert.ok(deployed?.tenantRelease);
      assert.equal(id, environment.environmentId);
      assert.equal(host, environment.tenantImage);
      return missingCatalog.has(id) ? null : deployed.tenantRelease;
    }
    if (operation === 'paymentAuthorizationDescribe') {
      assert.ok(payments);
      return payments.store.describe(id);
    }
    if (operation === 'paymentAuthorizationRegister') {
      assert.ok(payments);
      return payments.store.register(...args);
    }
    if (operation === 'approvalDb') {
      const race = id === 'batch' && approvalRaces.get(host[0].args[1]);
      if (race) {
        assert.ok(race.expected.has(web.pid));
        race.arrivals.add(web.pid);
        if (race.arrivals.size === race.expected.size) race.release();
        await race.entered;
      }
      const dispatch = (name, ...args) => operate(web, name, args);
      return operatePortableApprovalDatabase({ instances, executions, environment, dispatch, payments: payments?.store,
        tenantPaymentMode: payments ? 'tenant-authorized' : 'test' }, id, host);
    }
    if (operation === 'recordDynamicPayment') {
      const [region, paid] = args;
      assert.match(paid.instanceId, /^app_[a-f0-9]{24}$/);
      assert.equal(instances.has(paid.instanceId), false);
      assert.equal(paid.plan.region, region);
      const persisted = environment && await persistPortablePayment(paid, environment, deployed?.tenantRelease);
      instances.set(paid.instanceId, { mode: `portable:${region}`, paid, persisted, fundingWeb: web });
      return true;
    }
    if (operation === 'portableFixtureReservation') {
      assert.ok(deployed?.section8);
      const row = executions.get(id);
      if (!row || row.snapshot?.environmentId !== environment.environmentId) return null;
      assert.ok(row.paid);
      return { paid: row.paid, snapshot: row.snapshot, isolation: isolationScenarios.get(row.instance) ?? null };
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
    if (operation === 'portableClaimLease') {
      assert.equal(row.launch.status, 'acknowledged');
      const { jobId, environmentId, reviewSha256, environmentBindingSha256 } = row.snapshot;
      assert.deepEqual(host, { jobId, environmentId, reviewSha256, environmentBindingSha256 });
      assert.equal(environment.environmentId, environmentId);
      if (row.claims || row.exit || instances.get(row.instance)?.record?.id !== row.id) return false;
      row.claims++;
      return true;
    }
    if (operation === 'portableIsolationScenario') return isolationScenarios.get(row.instance) ?? null;
    if (operation === 'portableIsolationInterruptible') {
      assert.equal(isolationScenarios.get(row.instance)?.interrupt, true);
      row.interruptible = true;
      return true;
    }
    if (operation === 'portableTenantEndpointStart' || operation === 'portableTenantEndpointBind' ||
        operation === 'portableTenantEndpointInspect' || operation === 'portableTenantEndpointTechnical') {
      assert.equal(isolationScenarios.get(row.instance)?.retainEndpoints, true);
      if (operation === 'portableTenantEndpointStart') {
        assert.equal(host.instanceId, row.instance);
        assert.equal(host.hostname, row.snapshot.hostname);
        return endpoints.start(row.id, host);
      }
      if (operation === 'portableTenantEndpointBind') return endpoints.bind(row.id, host);
      if (operation === 'portableTenantEndpointTechnical') return endpoints.technical(row.id, host);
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
    if (operation === 'portableDescribePaymentSecret') {
      assert.ok(payments);
      const { workspaceId } = row.snapshot;
      const consent = payments.store.registered.find(item => item.workspaceId === workspaceId);
      assert.deepEqual(host, { arn: consent.arn, versionId: consent.versionId });
      const name = host.arn.split(':secret:')[1].slice(0, -7);
      return await payments.store.describe(name) ?? {};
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
    if (operation === 'portableApproval') {
      if (!row.snapshot) return null;
      const fault = payments?.faults.get(row.snapshot.workspaceId);
      if (fault?.kind === 'revoke-after-ack' && !row.paymentRevokedAfterAck) {
        row.paymentRevokedAfterAck = true;
        const revoked = await payments.httpRequest('DELETE', row.snapshot.workspaceId, { etag: fault.etag });
        assert.deepEqual(revoked, { status: 200, outcome: 'revoked', etag: null });
      }
      return { snapshot: row.snapshot, dispatchAck: {
        ...row.host, approvedBy: row.approvedBy, startedAt: row.dispatchStartedAt, ackAt: row.approvedAt,
        outcome: row.launch.status, pid: row.launch.pid, tokenSha256: row.launch.tokenSha256,
      } };
    }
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
      if (deployed?.independentStripe && event.step === 'activation' && event.status === 'completed') {
        assert.equal(await webControls.get(instances.get(row.instance).fundingWeb)('stripe-control-activation-confirm', row.id, event), true);
      }
      return true;
    }
    if (operation === 'portableControlActivationCommit') {
      const seed = instances.get(row.instance);
      const { review } = seed.persisted;
      assert.deepEqual(host, { executionId: row.id, instanceId: row.instance, workspaceId: review.workspaceId, subscriptionId: review.subscriptionId });
      assert.equal(webEnvironments.get(seed.fundingWeb).environmentId, row.snapshot.environmentId);
      return webControls.get(seed.fundingWeb)('stripe-control-activation-commit', host);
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
      execArgv: [deployed?.independentStripe ? '--experimental-transform-types' : '--experimental-strip-types',
        ...(defaultWeb ? ['--import', defaultWebFixture] : [])],
      silent: true, windowsHide: true,
    });
    webHosts.add(host);
    const webScope = deployed && readFirstOpenEnvironment(deployed.variables);
    if (webScope) webEnvironments.set(host, webScope);
    if (deployed) webDeployments.set(host, deployed);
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
    webControls.set(host, control);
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
    const livePaymentMode = webScope && readFirstOpenInstallation(deployed.variables, webScope).tenantPayment.mode === 'tenant-authorized';
    if (livePaymentMode && !paymentStores.has(webScope.environmentId)) paymentStores.set(webScope.environmentId,
      { store: createTenantPaymentAuthorizationStore({ environment: webScope, environmentKind: deployed.environmentKind }), faults: new Map() });
    const payments = livePaymentMode
      ? { ...paymentStores.get(webScope.environmentId),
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
      if (action === 'checkout-missing-release') {
        await ready;
        const id = webScope.environmentId;
        missingCatalog.add(id);
        try { await purchaseWithoutCatalogRelease(http, webScope, externalOrigin, Boolean(deployed.nativeControl)); }
        catch (error) { throw new Error(diagnostic, { cause: error }); }
        finally { missingCatalog.delete(id); }
        return true;
      }
      if (action === 'pay' && deployed) {
        const [region, index, waitedMs] = args;
        const environment = readFirstOpenEnvironment(deployed.variables);
        assert.equal(region, environment.region);
        await ready;
        return payOverHttp(http, environment, externalOrigin, deployed.variables.TECHLONG_PLATFORM_STRIPE_MODE, index, waitedMs,
          Boolean(deployed.nativeControl), deployed.independentStripe);
      }
      if (action === 'renew' && deployed?.independentStripe) {
        await ready;
        return renewOverHttp(http, webScope.region, externalOrigin, ...args);
      }
      if (action === 'pay-historical-subscription' && deployed?.historicalSubscription) {
        await ready;
        const { id: subscriptionId, workspace_id: workspaceId } = deployed.historicalSubscription;
        const headers = { origin: externalOrigin, 'content-type': 'application/json', 'x-fixture-owner': `lifecycle:${workspaceId}` };
        const response = await http(`/api/workspaces/${workspaceId}/checkout`, { method: 'POST', headers, body: JSON.stringify({ subscriptionId }) });
        assert.equal(response.status, 200, await response.clone().text());
        const { data: { checkoutUrl, checkoutId } } = await response.json();
        const session = /\/c\/pay\/(cs_test_[A-Za-z0-9]+)#/.exec(checkoutUrl)?.[1];
        assert.ok(session);
        const event = JSON.stringify({ id: 'evt_HistoricalCanada', type: 'checkout.session.completed', livemode: false,
          data: { object: { id: session, client_reference_id: checkoutId, livemode: false, mode: 'payment',
            status: 'complete', payment_status: 'paid', metadata: { payment_checkout_id: checkoutId, workspace_id: workspaceId,
              subscription_id: subscriptionId }, payment_intent: 'pi_HistoricalCanada', amount_total: 1500, currency: 'cad' } } });
        assert.equal((await deliverIndependentPayment(http, webScope.region, event)).handled, true);
        assert.equal((await deliverIndependentPayment(http, webScope.region, event)).duplicate, true);
        const billing = await http(`/api/workspaces/${workspaceId}/billing`, { method: 'GET', headers });
        assert.equal(billing.status, 200, await billing.clone().text());
        return (await billing.json()).data;
      }
      if (action === 'replay-stripe' && deployed?.independentStripe) {
        await ready;
        return deliverIndependentPayment(http, webScope.region, ...args);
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
  async function waitFor(check, diagnostic = () => '') {
    const deadline = Date.now() + 15_000;
    do {
      if (errors.length) throw errors[0];
      const value = check();
      if (value) return value;
      await delay(20);
    } while (Date.now() < deadline);
    throw Error(`fixture observation timed out: ${check} ${diagnostic()}`);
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

  function verifyPaymentConsumption(row, pinned, testPayments = false) {
    const { paymentProof } = row.portableReceipt;
    assert.equal(paymentProof?.arn, pinned.arn);
    assert.equal(paymentProof?.versionId, pinned.versionId);
    assert.equal(paymentProof?.secretReads, 1);
    assert.equal(paymentProof?.runtimeSecretWrites, 1);
    if (testPayments) assert.equal(row.paymentAuthorizationReads ?? 0, 0);
    else {
      assert.ok(row.paymentAuthorizationReads >= 5);
      assert.equal(row.paymentSecretReads, 1);
    }
    assert.doesNotMatch(JSON.stringify(row.portableReceipt), /sk_(live|test)_|whsec_|SecretString|PRIVATE KEY/);
  }
  async function verifyDynamicIsolation(host, region, completed, deployed) {
    const [retiring, ...survivors] = completed;
    const swapProof = survivors[1].isolationRejections;
    assert.ok(swapProof, 'expected swap evidence from the real opening child of C');
    assert.deepEqual(Object.keys(swapProof.checks).sort(), isolationResources);
    assert.equal(swapProof.unauthorizedWrites, 0);
    assert.equal(swapProof.networkRequests, 0);
    const readSurvivor = async row => {
      const shown = await view(host, row.instance);
      assert.equal(shown.execution.id, row.id);
      assert.equal(shown.execution.status, 'succeeded');
      const { databaseProof, ...observation } = await endpoints.probe(row.id);
      const { commits, rollbacks, instances, completedOperations, provisioningAuditRows } = databaseProof;
      assert.deepEqual({ commits, rollbacks, instances, completedOperations, provisioningAuditRows },
        { commits: 1, rollbacks: 0, instances: 1, completedOperations: 1, provisioningAuditRows: 1 });
      return observation;
    };
    const readSurvivors = () => Promise.all(survivors.map(readSurvivor));
    await endpoints.probe(retiring.id);
    const before = await readSurvivors();
    assert.equal(before.every(row => row.buyerStatus === 200 && typeof row.buyerStoreId === 'string'), true);
    assert.notEqual(before[0].buyerStoreId, before[1].buyerStoreId, 'B and C retain their own stores');
    const failed = await host.request('pay', region, 10, 0);
    if (host.payments) await authorizePayment(host, failed);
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
    if (deployed.nativeBaseline) {
      const { runSection8ExpiredTls } = await import('./fixtures/section8-expired-tls.mjs');
      const [rotating] = survivors;
      const proof = await runSection8ExpiredTls({ environment: readFirstOpenEnvironment(deployed.variables),
        tenant: rotating.portableReceipt, runtimeTls: endpoints.initialManagementTls(rotating.id),
        historicalStopCount: region === 'ca-central-1' ? 101 : 301,
        deployManagementTls: material => endpoints.deployManagementTls(rotating.id, material),
        setManagementReadUnavailable: unavailable => endpoints.setManagementReadUnavailable(rotating.id, unavailable),
        managementVerificationPorts: (privateIp, observeStatus) => endpoints.rotationVerificationPorts(rotating.id, privateIp, observeStatus),
        async readActiveSource(instanceId, signal) {
          signal.throwIfAborted();
          assert.equal(instanceId, rotating.instance);
          return (await view(host, instanceId)).execution;
        },
        async checkUnaffectedDuringOutage() {
          assert.equal(await endpoints.technical(rotating.id, '/ready'), 200);
          assert.deepEqual(await readSurvivor(survivors[1]), before[1], 'C is unchanged during B management outage');
          await endpoints.assertClosed(retiring.id);
        },
      });
      await endpoints.assertStaleManagementPinRejected(rotating.id);
      await endpoints.assertClosed(retiring.id);
      assert.deepEqual(await readSurvivors(), before, 'B and C after the B-only rotation');
      t.diagnostic(`${region} expired-tenant-tls tenant=B expired-ms=1000 source-unhealthy=1 source-zero-running=1 candidate-unknown=pending management-http=${proof.managementStatuses.join(',')} generated=${proof.generated} staged=${proof.staged} published=${proof.published} scoped-role-updates=${proof.scopedRoleUpdates} stale-pin-rejected=1 C-probed-during-outage=1 B/C-probed=2`);
      t.diagnostic(`${region} expired-tenant-tls source-guard-reads=${proof.sourceGuardReads}`);
      t.diagnostic(`${region} expired-tenant-tls stopped=${proof.historicalStopCount} pages-per-scan=${proof.pagesPerScan} batches-per-scan=${proof.batchesPerScan} scans=${proof.historyScans} total-pages=${proof.pagesPerScan * proof.historyScans} total-batches=${proof.batchesPerScan * proof.historyScans} total-stopped-reads=${proof.historicalStopCount * proof.historyScans}`);
    }
    t.diagnostic(`${region} tenant-isolation A-open-failed=1 A-retired=1 B/C-probed-after-failure=2 B/C-probed-after-retirement=2 swaps=6 unauthorized-writes=0`);
    t.diagnostic(`${region} tenant-isolation buyer-store=200 strict-ready=200 private-control=200 public-management=404 original-tenant-processes=2`);
    t.diagnostic(`${region} tenant-isolation A-retirement-writes=${withdrawal.tenantOnlyWrites} other-tenant-writes=0 shared-resource-writes=0`);
    t.diagnostic(`${region} tenant-isolation-checks ${JSON.stringify(swapProof.checks)}`);
  }
  async function verifySection8Failures(host, region) {
    const outcome = async (ordinal, scenario, beforeApprove, waitedMs = 0) => {
      const paid = await host.request('pay', region, ordinal, waitedMs);
      const pin = host.payments ? await authorizePayment(host, paid) : undefined;
      if (scenario) isolationScenarios.set(paid.instanceId, scenario);
      beforeApprove?.(pin);
      return { paid, row: await approve(host, paid.instanceId) };
    };
    const boundary = await outcome(15, null, undefined, 54 * 60_000 + 59_000);
    await waitFor(() => boundary.row.exit);
    assert.equal(boundary.row.exit.code, 0, host.diagnostic());
    assert.equal(boundary.row.claims, 1);
    assert.equal((await view(host, boundary.paid.instanceId)).execution.status, 'succeeded');
    t.diagnostic(`${region} lifecycle-wait 54:59 approved and activated once`);

    if (host.payments) {
      const revoked = await outcome(14, null, pin => host.payments.faults.set(pin.workspaceId,
        { kind: 'revoke-after-ack', etag: pin.etag }));
      await waitFor(() => revoked.row.exit);
      assert.equal(revoked.row.exit.code, 1, host.diagnostic());
      assert.equal(revoked.row.paymentSecretReads ?? 0, 0);
      assert.equal(revoked.row.portableReceipt, undefined);
      assert.equal((await view(host, revoked.paid.instanceId)).execution.status, 'failed');
      assert.ok(revoked.row.events.some(event => event.errorCode === 'TENANT_PAYMENT_PREWRITE_REQUIRED'));
      t.diagnostic(`${region} R08 confirmed post-approval revocation stopped before reading payment value or writing tenant resources`);
    }

    const lost = await outcome(11, { activationFault: 'commit-response' });
    await waitFor(() => lost.row.exit);
    assert.equal(lost.row.exit.code, 0, host.diagnostic());
    assert.equal((await view(host, lost.paid.instanceId)).execution.status, 'succeeded');
    assert.equal(lost.row.portableReceipt.events.filter(event => event === 'activation:commit').length, 1);
    assert.equal(lost.row.portableReceipt.events.filter(event => event === 'activation:readback').length, 1);
    const unconfirmed = await outcome(12, { activationFault: 'readback' });
    await waitFor(() => unconfirmed.row.exit);
    assert.equal(unconfirmed.row.exit.code, 1);
    assert.equal((await view(host, unconfirmed.paid.instanceId)).execution.status, 'unknown');
    assert.equal((await approve(host, unconfirmed.paid.instanceId)).id, unconfirmed.row.id);
    assert.equal(unconfirmed.row.spawnCalls, 1);
    assert.equal(unconfirmed.row.portableReceipt, undefined);
    t.diagnostic(`${region} R13 lost activation reply installs one committed result after fresh read; unconfirmed read stays unknown`);

    const interrupted = await outcome(13, { interrupt: true });
    await waitFor(() => interrupted.row.interruptible);
    assert.equal(await host.request('interrupt', interrupted.row.id), true);
    await waitFor(() => interrupted.row.exit);
    assert.notEqual(interrupted.row.exit.code, 0);
    assert.equal((await approve(host, interrupted.paid.instanceId)).id, interrupted.row.id);
    assert.equal(interrupted.row.spawnCalls, 1);
    assert.equal(interrupted.row.portableReceipt, undefined);
    assert.ok(!interrupted.row.events.some(event => event.step === 'activation'));
    t.diagnostic(`${region} R12 real child interrupted before provisioning, same execution on repeat, no automatic replay`);
  }
  for (const [host, region] of businessHosts) {
    const firstPid = (await host.request('health')).pid;
    const peer = businessHosts.find(([, otherRegion]) => otherRegion !== region)?.[0];
    const completed = [];
    const deployed = acceptedDeployments[region];
    if (deployed?.independentStripe) {
      const initial = await host.request('stripe-state');
      assert.equal(initial.pid, firstPid);
      assert.deepEqual([initial.orders.length, initial.payments.length, initial.subscriptions.length, initial.jobs.length],
        [0, 0, deployed.historicalSubscription ? 1 : 0, 0]);
      assert.equal(await host.request('checkout-missing-release'), true);
    }
    const settledPurchases = [];
    const isolation = deployed?.isolation;
    const testPaymentPin = deployed?.section8 && !host.payments
      ? readFirstOpenInstallation(deployed.variables, readFirstOpenEnvironment(deployed.variables)).tenantPayment.pin : undefined;
    const secondReplica = deployed?.section8 || deployed?.independentStripe ? startWeb({ ...deployed,
      taskArn: deployed.taskArn.replace(/[a-f0-9]{32}$/, 'e'.repeat(32)) }) : null;
    if (secondReplica) {
      assert.notEqual((await secondReplica.request('health')).pid, firstPid);
      if (deployed.section8) {
        assert.equal(await host.request('checkout-missing-release'), true);
        t.diagnostic(`${region} R09 missing-catalog 409 checkout-sessions=0 orders=0`);
      }
    }
    for (const [index, waitedMs] of [0, 11 * 3_600_000, 55 * 60_000].entries()) {
      const priorSpawns = [...executions.values()].reduce((count, row) => count + row.spawnCalls, 0);
      const paid = await host.request('pay', region, index + 1, waitedMs);
      settledPurchases.push(paid);
      assert.equal(paid.payments, index + 1);
      assert.equal(paid.sessions, index + 1);
      assert.equal((await view(host, paid.instanceId)).execution, null);
      assert.equal([...executions.values()].reduce((count, row) => count + row.spawnCalls, 0), priorSpawns);
      if (deployed?.section8 && host.payments && index === 0) {
        const before = executions.size;
        const blocked = await host.request('approve', paid.instanceId);
        assert.equal(blocked.status, 409);
        assert.equal(blocked.body.error.code, 'TENANT_PAYMENT_CONFIGURATION_REQUIRED');
        const pending = await view(host, paid.instanceId);
        assert.equal(pending.waitingForTenantPayment, true);
        assert.equal(pending.execution, null);
        assert.equal(executions.size, before);
        assert.equal((await host.request('health')).payments, index + 1);
        t.diagnostic(`${region} R06 pending-payment-authorization executions=0 launches=0 claims=0 tenant-resource-writes=0`);
      }
      const pinned = host.payments ? await authorizePayment(host, paid) : testPaymentPin;
      if (isolation) isolationScenarios.set(paid.instanceId, {
        retainEndpoints: true, ...(index === 2 && { sibling: completed[1].portableReceipt }),
      });
      if (acceptedDeployments[region]) {
        const countBefore = executions.size;
        assert.equal((await peer.request('view', paid.instanceId)).status, 404);
        assert.equal((await peer.request('approve', paid.instanceId)).status, 409);
        assert.equal(executions.size, countBefore);
      }
      const eligibleHosts = acceptedDeployments[region] && index === 0 ? [host, host] : [host];
      const [row, ...duplicateApprovals] = await Promise.all(eligibleHosts.map(replica => approve(replica, paid.instanceId)));
      assert.ok(duplicateApprovals.every(duplicate => duplicate.id === row.id));
      await waitFor(() => row.exit, () => JSON.stringify({ region, ordinal: index + 1,
        status: row.status, spawnCalls: row.spawnCalls, claims: row.claims, step: row.step, launched: row.launch?.status,
        logs: eligibleHosts.map(replica => replica.diagnostic()) }));
      assert.equal(row.exit.code, 0, host.diagnostic());
      assert.equal(row.startedBy, firstPid);
      assert.equal(row.spawnCalls, 1);
      assert.equal(row.portableReceipt.claims, 1);
      assert.equal(row.portableReceipt.instanceId, paid.instanceId);
      assert.match(row.portableReceipt.certificateFingerprintSha256, /^[a-f0-9]{64}$/);
      assert.equal(row.portableReceipt.loopbackTlsRequests.length, deployed?.nativeBaseline ? 4 : 5);
      if (pinned) verifyPaymentConsumption(row, pinned, Boolean(testPaymentPin));
      if (deployed?.section8 && index === 0) {
        assert.equal((await host.request('health')).payments, 1);
        if (host.payments) t.diagnostic(`${region} R07 same-paid-order payments=1 approvals=1`);
      }
      if (acceptedDeployments[region]) {
        assert.ok(row.snapshot);
        assert.equal(row.portableReceipt.approvedScopeSha256, row.snapshot.approvedScopeSha256);
        if (env.TEST_TENANT_BACKEND_ROOT) {
          assert.equal(row.portableReceipt.formalTenantDatabaseProof?.commits, 1);
          assert.equal(row.portableReceipt.formalTenantDatabaseProof?.provisionedPoolReads, deployed?.nativeBaseline ? 2 : 3);
        }
      }
      const shown = await view(host, paid.instanceId);
      assert.equal(shown.execution.status, 'succeeded');
      if (deployed?.independentStripe) {
        const seed = instances.get(paid.instanceId);
        const { review, release } = seed.persisted;
        assert.deepEqual(row.paid.entitlement, { workspace_id: row.snapshot.workspaceId, product_id: release.productId,
          current_subscription_id: review.subscriptionId, app_instance_id: row.portableReceipt.instanceId, status: 'pending' });
        const readback = { workspace: review.workspaceId, product: release.productId, subscription: review.subscriptionId,
          instance: row.portableReceipt.instanceId, execution: row.id };
        const read = fault => webControls.get(seed.fundingWeb)('stripe-entitlement-readback', readback, fault);
        await read();
        t.diagnostic(`${region} B15 ${paid.instanceId}: independent committed entitlement, subscription, instance and execution verified`);
        if (index === 0) {
          const original = structuredClone(row.paid.entitlement);
          for (const fault of Object.keys(readbackFaults)) {
            await assert.rejects(read(fault), /B15|OFFLINE_ENTITLEMENT_READBACK_CONNECTION/, fault);
            assert.deepEqual(row.paid.entitlement, original);
            t.diagnostic(`${region} B15-FAULT ${fault}: rejected with original payment snapshot unchanged`);
          }
          await read();
        }
      }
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
    if (deployed?.section8) {
      assert.equal(completed.reduce((sum, row) => sum + row.claims, 0), 3);
      t.diagnostic(`${region} lifecycle-orders A/B/C payments=3 approvals=3 child-processes=3 claims=3 activation-commits=3 fresh-readbacks=3 Web-host-pid=${firstPid}`);
      t.diagnostic(`${region} lifecycle-isolation databases=3 services=3 runtime-secrets=3 TLS-identities=3 shared-buckets=1 prefixes=3`);
    }
    if (deployed?.nativeBaseline) {
      for (const { portableReceipt } of completed) assert.deepEqual(
        [portableReceipt.nativeBaselineProof.commits, portableReceipt.nativeBaselineProof.independentMigrationReads,
          portableReceipt.nativeBaselineProof.committedMarker],
        [1, 1, 'verified']);
      t.diagnostic(`${region} native-baseline restores=3 profile-verifications=3 commits=3 independent-readbacks=3`);
    }
    environmentReceipts.push(completed[0].portableReceipt);
    if (acceptedDeployments[region]) {
      const actual = acceptedDeployments[region];
      assert.ok(completed.every(row => row.host.taskDefinitionArn === actual.taskDefinitionArn && row.host.taskArn === actual.taskArn));
      t.diagnostic(`${region} reused formal deployment ${actual.taskDefinitionArn} image ${actual.imageDigest}`);
      t.diagnostic(`${region} purchase-http=3 approval-snapshot=3 cross-environment-write=0 formal-tenant-handler=${env.TEST_TENANT_BACKEND_ROOT ? 3 : 0}`);
    }
    t.diagnostic(`${region} dynamically paid orders=${completed.length}, approved children=${completed.length}, TLS connections exercised for ${completed.length} tenant identities, Web PID=${firstPid}`);
    let renewedSessions = 0;
    if (deployed?.independentStripe) {
      const [first] = settledPurchases;
      async function measure() {
        const state = await host.request('stripe-state');
        const { workspaceId, subscriptionId } = first;
        const scopeId = readFirstOpenEnvironment(deployed.variables).environmentId;
        const active = [...executions.values()].filter(row => row.snapshot?.environmentId === scopeId);
        const bill = state.subscriptions.filter(row => row.workspace_id === workspaceId);
        assert.equal(bill[0].id, subscriptionId);
        const tenant = active.find(row => row.instance === first.instanceId);
        const resources = active.map(row => row.portableReceipt).filter(Boolean);
        const writes = name => resources.reduce((count, receipt) => count + receipt.effects[name], 0);
        const recorded = JSON.parse(await readFile(deployed.providerLedgerPath, 'utf8'));
        const physical = recorded.environments[deployed.foundationStackName];
        assert.ok(physical);
        const webPublishes = recorded.calls.filter(call => call.operation === 'cloudformation:execute-change-set' &&
          physical.changes?.[call.input.ChangeSetName]?.template.Resources.TaskDefinition).length;
        const eventProofs = state.payments.filter(payment => payment.status === 'paid').map(payment => {
          const original = state.events.find(event => event.provider_event_id === payment.provider_event_id);
          const order = state.orders.find(order => order.payment_record_id === payment.id);
          assert.ok(original && order);
          assert.deepEqual([original.provider, original.processing_status, original.purchase_order_id, original.checkout_session_id],
            ['stripe', 'processed', order.id, null]);
          assert.match(original.payload_hash, /^[a-f0-9]{64}$/);
          const signed = createHash('sha256').update(
            `stripe-original-payment/v1:${original.provider_event_id}:${original.event_type}:${original.payload_hash}`).digest('hex');
          assert.equal(payment.stripe_original_event_sha256, signed);
          if (order.order_type === 'renewal') assert.match(payment.stripe_settlement_confirmation, /^[a-f0-9]{64}$/);
          return order.order_type;
        });
        const counts = { pid: state.pid, webPublishes, sessions: state.counters.stripeCreates,
          childPids: active.filter(row => row.exit?.pid).map(row => row.exit.pid), launches: active.reduce((sum, row) => sum + row.spawnCalls, 0),
          claims: resources.reduce((sum, receipt) => sum + receipt.claims, 0), executions: active.length,
          instances: [...instances.values()].filter(seed => seed.persisted?.review.environmentId === scopeId).length,
          subjectInstances: [...instances.values()].filter(seed => seed.paid?.workspaceId === workspaceId).length,
          subscriptions: bill.length, paid: state.payments.filter(row => row.workspace_id === workspaceId && row.status === 'paid').length,
          firstOrders: state.orders.filter(row => row.workspace_id === workspaceId && row.order_type === 'new_subscription').length,
          renewals: state.orders.filter(row => row.workspace_id === workspaceId && row.order_type === 'renewal').length,
          extensions: state.periodWrites.filter(row => row.subscriptionId === subscriptionId).length,
          databases: writes('databases'), secrets: writes('runtimeSecrets'), stacks: writes('tenantWorkloads'),
          services: new Set(resources.map(row => row.tenantServiceArn)).size,
          activations: writes('activations'), activationReadbacks: writes('activationReadbacks'),
          subjectLaunches: tenant.spawnCalls, tenantBindings: resources.map(row => row.retirement.binding),
          tenantStatus: (await view(host, first.instanceId)).execution.status };
        return { counts, state, eventProofs };
      }
      const before = await measure();
      assert.deepEqual([before.counts.webPublishes, before.counts.launches, before.counts.claims, before.counts.subjectLaunches,
        before.counts.subjectInstances, before.counts.subscriptions, before.counts.paid, before.counts.firstOrders,
        before.counts.renewals, before.counts.extensions], [deployed.expectedWebPublications ?? 1, 3, 3, 1, 1, 1, 1, 1, 0, 0]);
      const renewals = [];
      for (let cycle = 1; cycle <= 3; cycle++) renewals.push(await host.request('renew', first, cycle));
      const after = await measure();
      assert.equal(before.state.entitlements.length, 3);
      assert.deepEqual(after.state.entitlements, before.state.entitlements);
      assert.equal(new Set(after.state.entitlements.map(row => JSON.stringify([row.workspace_id, row.product_id]))).size, 3);
      assert.equal(new Set(after.state.entitlements.map(row => row.app_instance_id)).size, 3);
      t.diagnostic(`${region} B15-RENEWAL three entitlements and exact bindings retained through three renewals`);
      assert.deepEqual(before.eventProofs, ['new_subscription', 'new_subscription', 'new_subscription']);
      assert.deepEqual(after.eventProofs.slice(before.eventProofs.length), ['renewal', 'renewal', 'renewal']);
      const deltas = Object.fromEntries(Object.entries(before.counts).filter(([, value]) => typeof value === 'number')
        .map(([key, value]) => [key, after.counts[key] - value]));
      assert.deepEqual(Object.entries(deltas).filter(([, delta]) => delta !== 0), [['sessions', 3], ['paid', 3], ['renewals', 3], ['extensions', 3]]);
      assert.deepEqual(after.counts.childPids, before.counts.childPids);
      assert.deepEqual(after.counts.tenantBindings, before.counts.tenantBindings);
      assert.equal(after.counts.tenantStatus, 'succeeded');
      assert.deepEqual(after.state.periodWrites.filter(row => row.subscriptionId === first.subscriptionId)
        .map(({ before, after }) => ({ before, after })), renewals.map(row => row.period));
      const replays = [];
      for (const status of ['active', 'paused', 'past_due', 'canceled']) {
        if (status !== 'active') assert.equal(await host.request('stripe-subscription-status', first.subscriptionId, status), true);
        const old = await host.request('stripe-state');
        const results = [];
        for (const event of [first.event, ...renewals.map(row => row.event)]) {
          const outcome = await host.request('replay-stripe', event);
          assert.deepEqual([outcome.received, outcome.duplicate], [true, true]);
          results.push(outcome.duplicate);
        }
        const current = await host.request('stripe-state');
        assert.equal(current.subscriptions.find(row => row.id === first.subscriptionId).status, status);
        assert.deepEqual({ ...current, counters: undefined }, { ...old, counters: undefined });
        replays.push({ status, duplicates: results.filter(Boolean).length });
      }
      assert.equal(await host.request('stripe-subscription-status', first.subscriptionId, 'active'), true);
      const replayed = await measure();
      assert.deepEqual(replayed.counts, after.counts);
      const brief = ({ tenantBindings, ...counts }) => ({ ...counts,
        tenantBindingSha256: createHash('sha256').update(JSON.stringify(tenantBindings)).digest('hex') });
      renewedSessions = deltas.sessions;
      t.diagnostic(`INDEPENDENT_STRIPE_CHAIN ${JSON.stringify({ region, before: brief(before.counts), after: brief(after.counts), deltas,
        signedOriginals: { before: before.eventProofs, after: after.eventProofs },
        periods: renewals.map(row => row.period), replays })}`);
      if (deployed.historicalSubscription) {
        const beforePayment = await host.request('stripe-state');
        const beforeLaunches = [...executions.values()].reduce((count, row) => count + row.spawnCalls, 0);
        const billing = await host.request('pay-historical-subscription');
        assert.deepEqual(billing.subscriptions.map(row => [row.id, row.status]), [[deployed.historicalSubscription.id, 'active']]);
        assert.equal(billing.payments.filter(row => row.status === 'paid').length, 1);
        const afterPayment = await host.request('stripe-state');
        assert.deepEqual([afterPayment.pid, afterPayment.subscriptions.length, afterPayment.payments.length - beforePayment.payments.length],
          [firstPid, beforePayment.subscriptions.length, 1]);
        for (const key of ['orders', 'jobs', 'instances']) assert.deepEqual(afterPayment[key], beforePayment[key]);
        assert.equal([...executions.values()].reduce((count, row) => count + row.spawnCalls, 0), beforeLaunches);
        renewedSessions++;
        t.diagnostic(`${region} HISTORICAL_SUBSCRIPTION payment=1 duplicate=1 same-subscription=1 child-starts=0`);
      }
    }
    let competingTenant;
    if (region === 'ca-central-1' || deployed?.section8 || deployed?.independentStripe) {
      const ordinals = region === 'ca-central-1' || deployed?.section8 ? [4, 5, 6, 7, 8, 9] : [20];
      let paid;
      for (const ordinal of ordinals) paid = await host.request('pay', region, ordinal, 60 * 60_000);
      assert.equal(paid.payments, 3 + ordinals.length + renewedSessions);
      assert.equal(paid.sessions, 3 + ordinals.length + renewedSessions);
      const pinned = host.payments ? await authorizePayment(host, paid) : testPaymentPin;
      // Keep A/B/C on the observed Web PID. Race two real replicas for the
      // ninth order separately, on the same deployment and shared state.
      const beforeRace = executions.size;
      const competitors = secondReplica ? [host, secondReplica] : [host];
      const pids = competitors.map(replica => replica.host.pid);
      const bindings = competitors.map(replica => webDeployments.get(replica.host));
      let race;
      if (secondReplica) {
        assert.notEqual(pids[0], pids[1]);
        assert.notEqual(bindings[0].taskArn, bindings[1].taskArn);
        assert.equal(bindings[0].taskDefinitionArn, bindings[1].taskDefinitionArn);
        assert.deepEqual(bindings[0].variables, bindings[1].variables);
        assert.deepEqual(bindings[0].secretBindings, bindings[1].secretBindings);
        if (peer) assert.equal((await peer.request('approve', paid.instanceId)).status, 409);
        const wait = Promise.withResolvers();
        race = { expected: new Set(pids), arrivals: new Set(), entered: wait.promise, release: wait.resolve };
        approvalRaces.set(paid.instanceId, race);
      }
      const [row, ...duplicates] = await Promise.all(competitors.map(replica => approve(replica, paid.instanceId)));
      approvalRaces.delete(paid.instanceId);
      assert.ok(duplicates.every(duplicate => duplicate.id === row.id));
      assert.equal(executions.size, beforeRace + 1);
      await waitFor(() => row.exit);
      assert.equal(row.exit.code, 0, JSON.stringify({ region, exit: row.exit,
        web: competitors.map(replica => replica.diagnostic()), rpcErrors: errors.map(error => error.message) }));
      assert.equal(row.spawnCalls, 1);
      assert.equal(row.portableReceipt.claims, 1);
      if (deployed?.section8) assert.equal(row.claims, 1);
      assert.equal(row.portableReceipt.instanceId, paid.instanceId);
      if (pinned) verifyPaymentConsumption(row, pinned, Boolean(testPaymentPin));
      assert.equal((await host.request('health')).pid, firstPid);
      if (ordinals.includes(9)) t.diagnostic(`${region} ninth distinct paid order activated after 60 minutes, original Web PID ${firstPid} still serving`);
      if (secondReplica) {
        assert.deepEqual([...race.arrivals].sort(), [...pids].sort());
        assert.ok(pids.includes(row.startedBy));
        assert.equal(row.host.taskArn, bindings[pids.indexOf(row.startedBy)].taskArn);
        assert.equal((await secondReplica.request('health')).pid, pids[1]);
        assert.equal((await approve(secondReplica, paid.instanceId)).id, row.id);
        if (deployed.independentStripe) assert.equal((await host.request('replay-stripe', paid.event)).duplicate, true);
        assert.equal(executions.size, beforeRace + 1);
        const receipt = row.portableReceipt;
        const { databases, runtimeSecrets, tenantWorkloads, activations, activationReadbacks } = receipt.effects;
        const intents = row.events.filter(event => event.step === 'task_start' && event.status === 'started').length;
        assert.deepEqual([intents, databases, runtimeSecrets, tenantWorkloads, activations, activationReadbacks], [1, 1, 1, 1, 1, 1]);
        assert.match(receipt.certificateFingerprintSha256, /^[a-f0-9]{64}$/);
        assert.equal((await view(secondReplica, paid.instanceId)).execution.status, 'succeeded');
        competingTenant = receipt;
        t.diagnostic(`${region} R11 two-Web-replicas executions=${executions.size - beforeRace} launches=${row.spawnCalls} claims=${receipt.claims} ` +
          JSON.stringify({ pids, tasks: bindings.map(binding => binding.taskArn), executionId: row.id, intents,
            databases, runtimeSecrets, tenantWorkloads, activations, activationReadbacks }));
      }
    }
    if (host.payments) t.diagnostic(`${region} authorized-tenant-payment=3 exact-version-read=3 runtime-secret-write=3`);
    if (testPaymentPin) t.diagnostic(`${region} sandbox-test-payment=3 exact-version-read=3 runtime-secret-write=3`);
    if (deployed?.wholePlatformRetirement) {
      const { runDynamicTenantRetirement } = await import('./fixtures/dynamic-tenant-retirement.mjs');
      const { target } = JSON.parse(await readFile(deployed.isolation.config, 'utf8'));
      const environment = readFirstOpenEnvironment(deployed.variables);
      const remaining = completed.map(row => row.portableReceipt);
      const retiredStacks = [];
      if (competingTenant) {
        const raceRetirement = await runDynamicTenantRetirement(t, { target, environment, tenant: competingTenant,
          survivors: remaining, wholePlatform: true });
        assert.equal(raceRetirement.outcome, 'TENANT_RETIRED');
        assert.equal(raceRetirement.otherTenantWrites + raceRetirement.sharedResourceWrites, 0);
      }
      while (remaining.length) {
        const tenant = remaining.shift();
        const result = await runDynamicTenantRetirement(t, { target, environment, tenant, survivors: remaining, wholePlatform: true });
        assert.equal(result.outcome, 'TENANT_RETIRED');
        assert.equal(result.otherTenantWrites + result.sharedResourceWrites, 0);
        retiredStacks.push(...result.retiredStacks);
        const execution = completed.find(row => row.instance === tenant.instanceId);
        assert.ok(execution);
        await endpoints.close(execution.id);
        await endpoints.assertClosed(execution.id);
      }
      assert.equal(retiredStacks.length, 9);
      t.diagnostic(`PLATFORM_DELETE_HANDOFF ${JSON.stringify({ region, retiredStacks })}`);
    } else if (isolation) await verifyDynamicIsolation(host, region, completed, acceptedDeployments[region]);
    if (deployed?.section8) await verifySection8Failures(host, region);
    if (secondReplica) {
      await secondReplica.request('close');
      await secondReplica.exited;
    }
  }
  const negative = businessHosts.find(([, region]) => region === 'eu-west-1')?.[0];
  if (negative?.payments && !acceptedDeployments['eu-west-1']?.section8) {
    const failures = [
      ['revoked', 1, 0, 'WEB_FIRST_OPEN_TENANT_PAYMENT_AUTHORIZATION_REQUIRED'],
      ['foreign-workspace', 1, 0, 'WEB_FIRST_OPEN_TENANT_PAYMENT_PREWRITE_REQUIRED'],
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
      if (kind === 'revoked' || kind === 'changed-provider-tag') {
        const executed = executions.size;
        const response = await negative.request('approve', paid.instanceId);
        assert.equal(response.status, 409);
        assert.equal(response.body.error.code, 'TENANT_PAYMENT_CONFIGURATION_REQUIRED');
        assert.equal((await view(negative, paid.instanceId)).execution, null);
        assert.equal(executions.size, executed);
        continue;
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
