import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTenantPaymentAuthorization } from '../ops/platform-hosting-v1/tenant-payment-authorization.ts';
import { firstOpenTestEnvironment } from './fixtures/first-open-environment.mjs';

const environment = firstOpenTestEnvironment('777788889999', 'eu-west-1', 'payment-env', 'example.net');
const actor = 'usr_' + 'a'.repeat(24);
const workspace = 'wsp_' + 'b'.repeat(24);
const name = `techlong/${environment.environmentKey}/tenant-payment/${workspace}`;
const arn = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${name}-abc123`;
const version = 'c'.repeat(40);
const receiptPattern = /^[a-f0-9]{64}$/;
const signal = new AbortController().signal;

function metadata() {
  return { Name: name, ARN: arn, VersionIdsToStages: { [version]: ['AWSCURRENT'] }, Tags: Object.entries({
    ManagedBy: 'techlong-tenant-payment', EnvironmentId: environment.environmentId, WorkspaceId: workspace,
    AuthorizedOwnerId: actor, PaymentMode: 'live', AuthorizedVersionId: version,
  }).map(([Key, Value]) => ({ Key, Value })) };
}

test('tenant authorization uses one issuer-approved version and records only the scoped evidence', async () => {
  let observed = metadata();
  let reads = 0;
  const seen = [];
  const authorize = createTenantPaymentAuthorization(environment, async secretName => {
    assert.equal(secretName, name);
    reads++;
    return observed;
  });
  const db = { prepare(sql) {
    assert.match(sql, /^SELECT public\.register_tenant_payment_authorization\(/);
    return { bind(...args) {
      const [action, tenant, user, scope, secret, fixedVersion, receipt] = args;
      assert.equal(tenant, workspace);
      assert.equal(user, actor);
      assert.deepEqual(JSON.parse(scope), environment);
      seen.push(args);
      if (action === 'authorize') {
        assert.equal(secret, arn);
        assert.equal(fixedVersion, version);
        assert.match(receipt, receiptPattern);
      } else assert.equal(secret ?? fixedVersion, null);
      return { first: async () => ({ result: action === 'authorize' ? 'authorized:' + receipt : action === 'revoke' ? 'revoked' : 'absent' }) };
    } };
  } };

  const input = { action: 'authorize', workspace, actor, signal };
  const registered = await authorize(input, db);
  assert.equal(registered, await authorize(input, db));
  assert.deepEqual(seen[0], seen[1]);
  assert.equal(await authorize({ ...input, action: 'status' }, db), 'absent');
  assert.equal(await authorize({ ...input, action: 'revoke', receipt: registered.slice('authorized:'.length) }, db), 'revoked');
  assert.equal(reads, 2);
  assert.equal(seen.length, 4);

  for (const reject of [
    value => { value.ARN = value.ARN.replace(environment.account, '000011112222'); },
    value => { value.ARN = value.ARN.replace(environment.region, 'ca-central-1'); },
    value => { value.Name += '-foreign'; },
    value => { value.DeletedDate = new Date(); },
    value => { value.VersionIdsToStages['d'.repeat(40)] = ['AWSCURRENT']; },
    value => { value.VersionIdsToStages[version] = ['AWSPREVIOUS']; },
    value => { value.Tags.push(value.Tags[0]); },
    value => { value.KmsKeyId = 'alias/unknown-payment-key'; },
    ...['ManagedBy', 'EnvironmentId', 'WorkspaceId', 'AuthorizedOwnerId', 'PaymentMode', 'AuthorizedVersionId'].map(key =>
      value => { value.Tags.find(tag => tag.Key === key).Value = 'foreign'; }),
  ]) {
    observed = metadata();
    reject(observed);
    await assert.rejects(authorize(input, db), /TENANT_PAYMENT_AUTHORIZATION_SOURCE/);
  }
  assert.equal(seen.length, 4);
});

test('native HTTP authorization requires protected same-origin owner consent and version-bound revocation', async () => {
  const routeUrl = new URL('../app/api/workspaces/[workspaceId]/tenant-payment-authorization/route.ts', import.meta.url).href;
  const origin = `https://${environment.platformHost}`;
  const receipt = 'e'.repeat(64);
  const scope = Symbol.for('techlong.test.payment.authorization');
  const selected = { workspace: { id: workspace, status: 'active' }, user: { id: actor, isPlatformAdmin: false }, membership: { role: 'owner' } };
  const calls = [];
  let account = selected;
  globalThis[scope] = {
    bindings: { TECHLONG_PLATFORM_PUBLIC_ORIGIN: origin, async TECHLONG_TENANT_PAYMENT_AUTHORIZATION(input) {
      assert.equal(input.workspace, workspace);
      assert.equal(input.actor, actor);
      calls.push(input);
      return input.action === 'revoke' ? (input.receipt === receipt ? 'revoked' : 'conflict') : `authorized:${receipt}`;
    } }, account: () => account,
  };
  const source = value => 'data:text/javascript,' + encodeURIComponent(`const mock=globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(scope))})]; ${value}`);
  const imports = {
    'cloudflare:workers': source('export const env=mock.bindings;'),
    '@/db': source('export const getDatabase=()=>({});'),
    '@/lib/auth/account': source('export const getApiAccount=mock.account;'),
  };
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL?.startsWith('file:') && fileURLToPath(context.parentURL) === fileURLToPath(routeUrl) && Object.hasOwn(imports, specifier)) {
      return { url: imports[specifier], shortCircuit: true };
    }
    return next(specifier, context);
  } });
  try {
    const routes = await import(routeUrl);
    const context = { params: Promise.resolve({ workspaceId: workspace }) };
    const invoke = (method, options = {}, target = origin) => routes[method](new Request(`${target}/api/workspaces/${workspace}/tenant-payment-authorization`, {
      method, ...options, headers: { origin, ...options.headers },
    }), context);
    assert.equal((await invoke('POST', {}, 'https://other.example')).status, 400);
    assert.equal((await invoke('POST', { headers: { origin: 'https://other.example' } })).status, 400);
    assert.equal((await invoke('POST', { body: JSON.stringify({ arn }) })).status, 400);
    account = { ...selected, membership: { role: 'member' } };
    assert.equal((await invoke('POST')).status, 403);
    account = { ...selected, workspace: { ...selected.workspace, id: 'wsp_' + 'c'.repeat(24) } };
    assert.equal((await invoke('POST')).status, 403);
    assert.equal(calls.length, 0);
    account = selected;
    const registered = await invoke('POST');
    assert.deepEqual(await registered.json(), { outcome: 'authorized' });
    assert.equal(registered.headers.get('etag'), `"${receipt}"`);
    assert.equal(registered.headers.get('cache-control'), 'no-store');
    assert.equal((await invoke('GET')).headers.get('etag'), `"${receipt}"`);
    assert.equal((await invoke('DELETE')).status, 428);
    assert.equal((await invoke('DELETE', { headers: { 'if-match': `"${'f'.repeat(64)}"` } })).status, 409);
    assert.deepEqual(await (await invoke('DELETE', { headers: { 'if-match': `"${receipt}"` } })).json(), { outcome: 'revoked' });
    assert.deepEqual(calls.map(call => call.action), ['authorize', 'status', 'revoke', 'revoke']);
  } finally {
    hook.deregister();
    delete globalThis[scope];
  }
});

test('additive SQL freezes authorizations, serializes owner consent and denies stale revocation', async () => {
  const sql = await readFile(new URL('../db/postgres-migrations/0019_tenant_payment_authorization_registration.sql', import.meta.url), 'utf8');
  assert.match(sql, /WHERE e\.status = 'active' AND e\.kind = 'aws_production'/);
  assert.match(sql, /e\.policy::jsonb->'firstOpenEnvironment' = p_environment/);
  assert.match(sql, /w\.owner_id = p_actor[\s\S]+m\.role = 'owner'/);
  assert.match(sql, /FOR NO KEY UPDATE OF w FOR SHARE OF e,b,u,m/);
  assert.match(sql, /existing\.authorization_evidence_sha256 IS DISTINCT FROM p_evidence THEN RETURN 'conflict'/);
  assert.match(sql, /b\.authorized_at <= p_approved_at[\s\S]+b\.revoked_at IS NULL AND b\.authorization_evidence_sha256 IS NOT NULL/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.register_tenant_payment_authorization\([^\n]+FROM PUBLIC/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.register_tenant_payment_authorization\([^\n]+\s+TO techlong_platform_web_acceptance_v1/);
  assert.doesNotMatch(sql, /GRANT (?:INSERT|UPDATE|DELETE|ALL) /);
});
