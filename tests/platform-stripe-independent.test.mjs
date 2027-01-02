import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { platformStripeCheckoutFlag, readPlatformStripe } from '../lib/payments/platform-stripe-config.ts';
import { ingressHandler, ingressPolicy } from '../ops/platform-hosting-v1/ingress.mjs';
import { fixture, plan, partialIndex, settlementDdl } from './fixtures/platform-stripe-database.mjs';
import { resolvePortableWebTaskSecrets } from './fixtures/platform-portable-web-secrets.mjs';
import { PAYMENT_SELECT_SQL, INSTALL_SQL } from '../ops/platform-web-database-role-v1/contract.mjs';
import { applyWebGrants, effectivePrivilege, readWebGuard, webLogin } from './fixtures/control-web-acl.mjs';

const requestScope = new AsyncLocalStorage();
const root = new URL('../', import.meta.url);
globalThis[Symbol.for('techlong.test.platform-stripe')] = requestScope;
const shim = code => `data:text/javascript,${encodeURIComponent('const scope = globalThis[Symbol.for("techlong.test.platform-stripe")];' + code)}`;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: shim('export const env=new Proxy({}, {get:(_, key)=>scope.getStore()?.bindings[key]});'), shortCircuit: true };
  if (specifier === '@neondatabase/serverless' && context.parentURL?.endsWith('/db/postgres-neon.ts')) {
    return { url: shim('export const neon=()=>scope.getStore().neon;'), shortCircuit: true };
  }
  if (specifier === '@/lib/auth/account' && context.parentURL?.endsWith('/app/api/workspaces/%5BworkspaceId%5D/route.ts')) {
    return { url: new URL('lib/auth/account.ts', root).href, shortCircuit: true };
  }
  if (specifier === '@/lib/auth/account' || specifier === './account' && context.parentURL?.endsWith('/lib/auth/admin-api.ts')) {
    return { url: shim(`export const getApiAccount=async()=>scope.getStore().headers ?
      (await import(${JSON.stringify(new URL('lib/auth/account.ts', root).href)})).getApiAccount() : scope.getStore().account;
      export const getDashboardAccount=getApiAccount;`), shortCircuit: true };
  }
  if (specifier === 'next/navigation' && context.parentURL?.startsWith(root.href) && !context.parentURL.includes('/node_modules/')) {
    return { url: shim('export const useRouter=()=>({refresh(){}}); export const notFound=()=>{throw Error("not found");}; export const redirect=()=>{throw Error("redirect");};'), shortCircuit: true };
  }
  if (specifier === 'next/headers') return { url: shim('export const headers=async()=>scope.getStore()?.headers ?? new Headers();'), shortCircuit: true };
  if (specifier === 'next/link') return next(`${specifier}.js`, context);
  if (specifier.startsWith('@/') || (specifier.startsWith('.') && context.parentURL?.startsWith(root.href))) {
    const base = specifier.startsWith('@/') ? new URL(specifier.slice(2), root) : new URL(specifier, context.parentURL);
    if (!/\.[a-z]+$/i.test(base.pathname)) {
      for (const suffix of ['.ts', '.tsx', '/index.ts', '.mjs']) {
        const url = new URL(base.href + suffix);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
}, load(url, context, next) {
  if (!url.startsWith(root.href) || !url.endsWith('.tsx')) return next(url, context);
  const { source } = next(url, { ...context, format: 'module' });
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(String(source), { fileName: fileURLToPath(url),
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
} });
const checkout = await import('../app/api/workspaces/[workspaceId]/checkout/route.ts');
const purchase = await import('../app/api/workspaces/[workspaceId]/purchase-orders/route.ts');
const orderRead = await import('../app/api/workspaces/[workspaceId]/purchase-orders/[orderId]/route.ts');
const webhook = await import('../app/api/stripe/webhook/route.ts');
const { default: billingPage } = await import('../app/dashboard/billing/page.tsx');
const { default: plansPage } = await import('../app/dashboard/plans/page.tsx');
const { default: purchasePage } = await import('../app/dashboard/plans/[planId]/purchase/page.tsx');
const planAdmin = await import('../app/api/admin/plans/[planId]/route.ts');
const planCreate = await import('../app/api/admin/plans/route.ts');
const paymentAdmin = await import('../app/api/admin/payments/route.ts');
const customerAdmin = await import('../app/api/admin/customers/route.ts');
const customerDetail = await import('../app/api/admin/customers/[customerId]/route.ts');
const templateAdmin = await import('../app/api/admin/templates/route.ts');
const templateDetail = await import('../app/api/admin/templates/[templateId]/route.ts');
const templateVersionAdmin = await import('../app/api/admin/templates/[templateId]/versions/route.ts');
const templateVersionDetail = await import('../app/api/admin/templates/[templateId]/versions/[versionId]/route.ts');
const subscriptionAdmin = await import('../app/api/admin/subscriptions/route.ts');
const subscriptionDetail = await import('../app/api/admin/subscriptions/[subscriptionId]/route.ts');
const instanceAdmin = await import('../app/api/admin/instances/route.ts');
const instanceDetail = await import('../app/api/admin/instances/[instanceId]/route.ts');
const { acceptInvitation, createUserInvitation, deleteSession, loginWithPassword, registerAccount } = await import('../lib/auth/credentials.ts');
const { POST: loginHttp } = await import('../app/api/auth/login/route.ts');
const { POST: logoutHttp } = await import('../app/api/auth/logout/route.ts');
const { GET: workspaceHttp } = await import('../app/api/workspaces/[workspaceId]/route.ts');
const { hashPassword } = await import('../lib/auth/security.ts');
const { upsertWorkspaceProductEntitlementStatement } = await import('../lib/entitlements/management.ts');

const sqlMigration = filename => readFileSync(new URL(`../db/postgres-migrations/${filename}`, import.meta.url), 'utf8');
const administrationSql = sqlMigration('0030_platform_web_administration.sql');
const reviewSql = sqlMigration('0031_platform_web_administration_review.sql');
const reviewedGuard = readWebGuard(administrationSql + '\n' + reviewSql);
function adminGrants(upgraded) {
  const acl = [];
  for (const sql of [INSTALL_SQL, sqlMigration('0025_platform_stripe_billing.sql'), settlementDdl, ...(upgraded ? [administrationSql] : [])]) {
    applyWebGrants(acl, sql);
  }
  return acl;
}
const adminRequest = (model, handler, method, path, body, params = {}) => auditRoutes(model).run(() => handler(new Request(model.origin + path, {
  method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin: model.origin },
}), { params: Promise.resolve(params) }));

const loginPassword = 'Synthetic audit credential only';
async function credentialScene(guard, isAdmin = 1, status = 'active', users = []) {
  const email = 'audit-login@example.org';
  const id = 'usr_audit_login';
  const password = await hashPassword(loginPassword);
  const credential = { user_id: id, password_hash: password.hash, password_salt: password.salt,
    password_iterations: password.iterations, password_changed_at: 1, created_at: 1, updated_at: 1, failed_attempts: 0, locked_until: null };
  const model = fixture('ca-central-1', 'auditlogin', 'test', { adminAcl: adminGrants(true), webGuard: guard,
    administration: { users: [{ id, email, name: 'Audit user', is_platform_admin: isAdmin, status }, ...users], user_credentials: [credential],
      workspaces: [{ id: 'wsp_auditlogin', owner_id: id, name: 'Audit workspace', status: 'active' }],
      workspace_members: [{ id: 'member_audit', workspace_id: 'wsp_auditlogin', user_id: id, role: 'owner', joined_at: 1 }] } });
  return { model, credential, id, login: password => adminRequest(model, loginHttp, 'POST', '/api/auth/login', { email, password }),
    current: () => model.snapshot().administration.user_credentials[0] };
}

test('audit baseline: original 0030 rejects both correct and incorrect administrator password operations', async t => {
  const legacy = await credentialScene(readWebGuard(administrationSql));
  for (const password of [loginPassword, 'invalid synthetic password']) {
    const response = await legacy.login(password);
    assert.equal(response.status, 500);
    assert.equal((await response.json()).error.code, 'LOGIN_FAILED');
    assert.deepEqual(legacy.current(), legacy.credential);
  }
  assert.equal(legacy.model.snapshot().administration.auth_sessions.length, 0);
  const withoutGuard = await credentialScene(undefined);
  assert.equal((await withoutGuard.login(loginPassword)).status, 200);
  assert.equal((await withoutGuard.login('invalid synthetic password')).status, 401);
  t.diagnostic('0030: admin login 500/500, counter=0, sessions=0; model without UPDATE guard: 200/401');
});

test('audit baseline: original 0030 allows a pending entitlement to link a different workspace subscription', async t => {
  const { model } = await credentialScene(readWebGuard(administrationSql));
  const subscriptions = model.snapshot().subscriptions;
  const [local, foreign] = subscriptions;
  assert.notEqual(local.workspace_id, foreign.workspace_id);
  await auditRoutes(model).run(() => upsertWorkspaceProductEntitlementStatement({ workspaceId: local.workspace_id,
    productId: local.product_id, currentSubscriptionId: foreign.id, appInstanceId: null, status: 'pending', now: Date.now() }).run());
  assert.equal(model.snapshot().entitlements[0].current_subscription_id, foreign.id);
  t.diagnostic('0030: foreign subscription link writes=1');
});

test('review A17: application and database independently deny administrator invitations', async t => {
  const acl = adminGrants(true);
  const buildUser = (id, admin = 0, status = 'active') => ({ id, email: `${id}@example.org`, name: id, is_platform_admin: admin, status });
  const model = fixture('ca-central-1', 'inviteaudit', 'test', { adminAcl: acl, webGuard: reviewedGuard,
    administration: { users: [buildUser('with_pwd', 1), buildUser('no_pwd', 1), buildUser('ordinary'), buildUser('disabled', 0, 'disabled')],
      user_credentials: [{ user_id: 'with_pwd' }], workspaces: [
        { id: 'wsp_ordinary', owner_id: 'ordinary', name: 'Fixture company', status: 'active' },
      ] } });
  const routes = auditRoutes(model);
  const before = model.snapshot();
  const invite = id => routes.run(() => createUserInvitation(id, 'with_pwd'));
  await assert.rejects(invite('with_pwd'), { code: 'ACCOUNT_ALREADY_ACTIVATED' });
  await assert.rejects(invite('no_pwd'), { code: '42501' });
  await assert.rejects(invite('disabled'), { code: '42501' });
  const web = model.pool(webLogin);
  await assert.rejects(web.query(`INSERT INTO auth_invitations (id,user_id,token_hash,expires_at,accepted_at,created_by_user_id,created_at)
    VALUES ($1,$2,$3,$4,NULL,$5,$6)`, ['inv_admin', 'no_pwd', 'fixture_hash', 5, 'with_pwd', 1]), { code: '42501' });
  await assert.rejects(web.query(`INSERT INTO user_credentials (user_id,password_hash,password_salt,password_iterations,password_changed_at,created_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, ['no_pwd', 'fixture_hash', 'fixture_salt', 1, 1, 1, 1]), { code: '42501' });
  assert.deepEqual(model.snapshot(), before);
  const issued = await invite('ordinary');
  const [row] = model.snapshot().administration.auth_invitations;
  const transfer = 'UPDATE auth_invitations SET user_id = $1 WHERE id = $2';
  await assert.rejects(web.query(transfer, ['no_pwd', row.id]), { code: '42501' });
  acl.push({ table: 'auth_invitations', column: 'user_id', operation: 'UPDATE', grantee: webLogin, grantor: 'techlongadmin' });
  try { await assert.rejects(web.query(transfer, ['no_pwd', row.id]), { code: '42501' }); }
  finally { acl.pop(); }
  const input = { token: issued.token, email: 'ordinary@example.org', name: 'Fixture invitee', password: loginPassword };
  assert.equal((await routes.run(() => acceptInvitation(input))).userId, 'ordinary');
  assert.equal((await adminRequest(model, loginHttp, 'POST', '/api/auth/login', { email: input.email, password: loginPassword })).status, 200);
  await assert.rejects(routes.run(() => acceptInvitation(input)), { code: 'INVITATION_INVALID' });
  const final = model.snapshot().administration;
  assert.deepEqual(final.auth_invitations.map(item => item.user_id), ['ordinary']);
  assert.equal(final.user_credentials.some(item => item.user_id === 'no_pwd'), false);
  assert.equal(final.auth_invitations.filter(item => item.accepted_at != null).length, 1);
  assert.equal(final.user_credentials.filter(item => item.user_id === 'ordinary').length, 1);
  t.diagnostic(JSON.stringify({ table: 'auth_invitations', legalInserts: 1, legalUpdates: 1, rejectedDirectInserts: 1,
    rejectedDirectUpdates: 2, deniedWrites: 0 }));
  t.diagnostic(JSON.stringify({ table: 'user_credentials', legalInserts: 1, rejectedDirectInserts: 1, deniedWrites: 0 }));
  t.diagnostic('Application refused already activated admin, DB refused passwordless admin and disabled user, direct INSERT and UPDATE 42501, ordinary acceptance and login succeeded');
});

test('review A18: a real ordinary session cannot elevate itself, another user or manage a foreign workspace', async t => {
  const normal = await credentialScene(reviewedGuard, 0, 'active', [{ id: 'usr_other', email: 'other@example.org', status: 'active', is_platform_admin: 0 }]);
  const admin = await credentialScene(reviewedGuard);
  const authenticate = async scene => {
    const response = await scene.login(loginPassword);
    assert.equal(response.status, 200);
    return new Headers({ cookie: response.headers.get('set-cookie').split(';')[0], origin: scene.model.origin, 'content-type': 'application/json' });
  };
  const headers = await authenticate(normal);
  const prior = normal.model.snapshot();
  for (const id of [normal.id, 'usr_other']) await assert.rejects(
    normal.model.pool(webLogin).query('UPDATE users SET is_platform_admin = 1 WHERE id = $1', [id]), { code: '42501' });
  const api = (scene, session, forged) => requestScope.run({ ...scene.model, headers: session }, () => planAdmin.PATCH(
    new Request(scene.model.origin + '/api/admin/plans/' + plan.id, { method: 'PATCH', headers: session,
      body: JSON.stringify({ status: 'inactive', ...forged && { is_platform_admin: 1, isPlatformAdmin: true } }) }), { params: Promise.resolve({ planId: plan.id }) }));
  assert.equal((await api(normal, headers, true)).status, 403);
  const forbidden = await requestScope.run({ ...normal.model, headers }, () => workspaceHttp(
    new Request(normal.model.origin + '/api/workspaces/wsp_foreign', { headers }), { params: Promise.resolve({ workspaceId: 'wsp_foreign' }) }));
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json()).error.code, 'WORKSPACE_FORBIDDEN');
  assert.deepEqual(normal.model.snapshot(), prior);
  assert.equal((await api(admin, await authenticate(admin))).status, 200);
  t.diagnostic('Ordinary session 403 for admin and foreign workspace; forged fields ineffective; two shared Web role attempts 42501; writes=0; administrator operation=200');
});

test('A01–A13, A15–A20: correct password, lockout, real session authorization and credential boundaries', async t => {
  const admin = await credentialScene(reviewedGuard);
  const { model } = admin;
  const invoke = (scene, cookie, method = 'PATCH') => {
    const headers = new Headers({ cookie, origin: scene.model.origin, 'content-type': 'application/json' });
    const request = new Request(scene.model.origin + '/api/admin/plans/' + plan.id, {
      method: method === 'PATCH' ? 'PATCH' : 'POST', headers,
      ...(method === 'PATCH' && { body: JSON.stringify({ status: 'active' }) }),
    });
    return requestScope.run({ ...scene.model, headers }, () => method === 'PATCH'
      ? planAdmin.PATCH(request, { params: Promise.resolve({ planId: plan.id }) }) : logoutHttp(request));
  };
  const cookieFrom = response => response.headers.get('set-cookie').split(';')[0];
  const sessions = scene => scene.model.snapshot().administration.auth_sessions.length;
  const currentTime = Date.now();
  let now = currentTime;
  t.mock.method(Date, 'now', () => now);
  const accepted = await admin.login(loginPassword);
  assert.equal(accepted.status, 200, 'A01');
  assert.equal(sessions(admin), 1);
  const initialCookie = cookieFrom(accepted);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const denied = await admin.login('invalid synthetic password');
    assert.equal(denied.status, 401, 'A02');
    assert.equal((await denied.json()).error.code, 'INVALID_CREDENTIALS');
    assert.equal(admin.current().failed_attempts, attempt, 'A03');
    assert.equal(admin.current().locked_until, attempt === 5 ? now + 15 * 60_000 : null, 'A04');
  }
  assert.equal((await admin.login(loginPassword)).status, 429, 'A05');
  assert.equal(sessions(admin), 1);
  now += 15 * 60_000;
  const unlocked = await admin.login(loginPassword);
  assert.equal(unlocked.status, 200, 'A06');
  const cookie = cookieFrom(unlocked);
  assert.deepEqual([admin.current().failed_attempts, admin.current().locked_until], [0, null], 'A07');
  const allowed = await invoke(admin, cookie);
  assert.equal(allowed.status, 200, `A08 ${await allowed.clone().text()}`);
  assert.equal((await invoke(admin, cookie, 'logout')).status, 303, 'A09');
  assert.equal((await invoke(admin, cookie)).status, 401);
  now += 8 * 24 * 60 * 60_000;
  assert.equal((await invoke(admin, initialCookie)).status, 401, 'A10');
  assert.equal((await admin.login(loginPassword)).status, 200);
  assert.equal(sessions(admin), 1);
  const normal = await credentialScene(reviewedGuard, 0);
  const normalLogin = await normal.login(loginPassword);
  assert.equal(normalLogin.status, 200, 'A11');
  for (let attempt = 1; attempt <= 5; attempt++) assert.equal((await normal.login('invalid synthetic password')).status, 401, 'A12');
  assert.equal((await normal.login(loginPassword)).status, 429);
  assert.equal((await invoke(normal, cookieFrom(normalLogin))).status, 403, 'A19');
  const disabled = await credentialScene(reviewedGuard, 1, 'disabled');
  assert.equal((await disabled.login(loginPassword)).status, 403, 'A13');
  assert.equal(sessions(disabled), 0);
  const raw = (sql, ...args) => model.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB.prepare(sql).bind(...args).run();
  await assert.rejects(raw('UPDATE user_credentials SET password_hash = ? WHERE user_id = ?', 'wrong-hash', admin.id), { code: '42501' }, 'A15');
  await assert.rejects(raw('UPDATE user_credentials SET user_id = ? WHERE user_id = ?', 'other-account', admin.id), { code: '42501' }, 'A16');
  await assert.rejects(auditRoutes(model).run(() => createUserInvitation(admin.id, admin.id)), /该账号已设置密码|(?:已|已经)设置|password/i, 'A17');
  await assert.rejects(raw('INSERT INTO user_credentials (user_id, password_hash, password_salt, password_iterations, password_changed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    admin.id, 'wrong-hash', 'wrong-salt', 1, 2, 2, 2), { code: '42501' }, 'A17');
  await assert.rejects(raw('UPDATE users SET is_platform_admin = ? WHERE id = ?', 1, normal.id), { code: '42501' }, 'A18');
  assert.ok(admin.current().updated_at > admin.credential.updated_at);
  assert.deepEqual({ ...admin.current(), updated_at: admin.credential.updated_at }, admin.credential, 'A20');
  t.diagnostic(JSON.stringify({ table: 'user_credentials', failedAttemptUpdates: 5, successfulLoginUpdates: 3,
    restrictedUpdates: 2, deniedWrites: 0 }));
  t.diagnostic('A01–A13, A15–A20: administrator 200/401×5/429/200, management 200, logout/expired 401, disabled/ordinary management 403; protected writes=0');
});

test('B01–B12, B16–B18: entitlement scope through native writes and both upsert phases', async t => {
  const acl = adminGrants(true);
  const model = fixture('ca-central-1', 'entitlements', 'test', { adminAcl: acl, webGuard: reviewedGuard, instances: [
    { id: 'app_scoped', workspace_id: 'wsp_entitlements', product_id: plan.product_id, status: 'active', subscription_id: 'sub_history' },
    { id: 'app_pending', workspace_id: 'wsp_entitlements', product_id: plan.product_id, status: 'pending' },
    { id: 'app_foreign_ws', workspace_id: 'wsp_elsewhere', product_id: plan.product_id, status: 'active' },
    { id: 'app_foreign_product', workspace_id: 'wsp_entitlements', product_id: 'prd_elsewhere', status: 'active' },
  ] });
  const [current, foreign] = model.snapshot().subscriptions;
  model.addSubscription({ ...current, id: 'sub_history', status: 'canceled' });
  model.addSubscription({ ...current, id: 'sub_other_product', product_id: 'prd_elsewhere' });
  const ctx = auditRoutes(model);
  const intended = { workspaceId: current.workspace_id, productId: current.product_id, currentSubscriptionId: current.id,
    appInstanceId: 'app_scoped', status: 'active', now: Date.now() };
  const statement = values => upsertWorkspaceProductEntitlementStatement({ ...intended, ...values });
  const apply = values => ctx.run(() => statement(values).run());
  await apply({ status: 'pending', appInstanceId: null });
  assert.equal(model.snapshot().entitlements[0].status, 'pending', 'B10');
  await apply({});
  const original = model.snapshot().entitlements;
  assert.deepEqual(original.map(row => [row.current_subscription_id, row.status, row.app_instance_id]), [[current.id, 'active', 'app_scoped']], 'B01');
  for (const [id, values] of [
    ['B02', { currentSubscriptionId: foreign.id }],
    ['B03', { currentSubscriptionId: 'sub_other_product' }],
    ['B04', { currentSubscriptionId: 'absent' }],
    ['B05', { appInstanceId: 'app_foreign_ws' }],
    ['B06', { appInstanceId: 'app_foreign_product' }],
    ['B07', { appInstanceId: 'absent' }],
    ['B08', { appInstanceId: null }],
    ['B09', { appInstanceId: 'app_pending' }],
  ]) {
    await assert.rejects(apply(values), { code: '42501' }, id);
    assert.deepEqual(model.snapshot().entitlements, original, id);
    t.diagnostic(`${id}: 42501; committed writes=0`);
  }
  for (const [id, subscription] of [['B16', foreign.id], ['B17', 'sub_other_product']]) {
    const connection = model.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB;
    await assert.rejects(connection.prepare(`INSERT INTO workspace_product_entitlements
      (id, workspace_id, product_id, current_subscription_id, app_instance_id, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (workspace_id, product_id) DO UPDATE SET current_subscription_id = ?`)
      .bind('ent_conflict', current.workspace_id, current.product_id, current.id, 'app_scoped', 'active', 1, 1, subscription).run(),
    { code: '42501' }, id);
    assert.deepEqual(model.snapshot().entitlements, original, id);
    t.diagnostic(`${id}: legal INSERT proposal, conflicting UPDATE rejected; committed writes=0`);
  }
  // The Stripe definer and bootstrapping writer must also hit the table guard.
  for (const role of ['techlong_sandbox_first_purchase_webhook', 'techlong_first_open_writer', 'techlong_schema_owner']) {
    await assert.rejects(model.pool(role).query(`INSERT INTO workspace_product_entitlements
      (id, workspace_id, product_id, current_subscription_id, app_instance_id, status, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, ['ent_wrong', current.workspace_id, current.product_id, foreign.id, null, 'pending', 1, 1]),
    { code: '42501' });
  }
  // The proposed pending row can omit the instance. PostgreSQL checks the final UPDATE as well.
  await assert.rejects(apply({ status: 'ended', currentSubscriptionId: current.id, appInstanceId: null }), { code: '42501' });
  const commits = model.counters.commits, rollbacks = model.counters.rollbacks;
  await assert.rejects(ctx.run(() => model.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB.batch([
    statement({ status: 'suspended' }), statement({ currentSubscriptionId: foreign.id }),
  ])), { code: '42501' });
  assert.deepEqual(model.snapshot().entitlements, original, 'B18');
  assert.equal(model.counters.commits, commits);
  assert.equal(model.counters.rollbacks, rollbacks + 1);
  t.diagnostic('B18: commit=0 rollback=1; existing entitlement unchanged');
  t.diagnostic(JSON.stringify({ table: 'workspace_product_entitlements', retainedRows: original.length,
    transactionCommits: model.counters.commits - commits, rollbacks: model.counters.rollbacks - rollbacks, deniedWrites: 0 }));
  // Current service status may remain active while the subscription is paused or past due.
  model.patchSubscription(current.id, { status: 'paused' });
  await apply({ status: 'suspended' });
  assert.equal(model.snapshot().entitlements[0].status, 'suspended');
  model.patchSubscription(current.id, { status: 'active' });
  await apply({});
  assert.equal(model.snapshot().entitlements[0].status, 'active', 'B12');
  model.patchSubscription(current.id, { status: 'canceled' });
  await apply({ status: 'ended', currentSubscriptionId: null, appInstanceId: null });
  assert.deepEqual(model.snapshot().entitlements.map(row => [row.current_subscription_id, row.status, row.app_instance_id]),
    [[null, 'ended', 'app_scoped']], 'B11');
  t.diagnostic('B01/B10/B11/B12: legal current, pending, cancellation and suspended/resumed associations saved');
});

test('admin API runs with 0029 and 0030 grants: status, create, edit, manual payment and renewal', async t => {
  useStripeDouble(t);
  const acl = adminGrants(false);
  const model = fixture('ca-central-1', 'adminacl', 'test', { productPlan: { ...plan, status: 'inactive' }, adminAcl: acl });
  model.account.user.isPlatformAdmin = true;
  const invoke = (...args) => adminRequest(model, ...args);
  const change = (body, id = plan.id) => invoke(planAdmin.PATCH, 'PATCH', `/api/admin/plans/${id}`, body, { planId: id });
  const failed = await change({ status: 'active' });
  assert.equal(failed.status, 500);
  assert.equal((await failed.json()).error.code, 'DATABASE_PERMISSION_DENIED');
  assert.equal(model.snapshot().adminPlans[0].status, 'inactive');
  applyWebGrants(acl, administrationSql);
  const args = { productId: plan.product_id, templateVersionId: plan.template_version_id, name: 'New plan', description: '',
    priceAmount: 1500, currency: 'CAD', billingInterval: 'month', deploymentProfileKey: 'standard-v1', features: [], limits: {}, templateConfiguration: {} };
  for (const status of ['active', 'inactive', 'active']) {
    const response = await change({ status });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.status, status);
  }
  const created = await invoke(planCreate.POST, 'POST', '/api/admin/plans', args);
  assert.equal(created.status, 201, await created.clone().text());
  const id = (await created.json()).data.id;
  const updated = await change({ ...args, name: 'Renamed plan' }, id);
  assert.equal(updated.status, 200, await updated.clone().text());
  assert.equal((await updated.json()).data.name, 'Renamed plan');
  assert.equal((await change({ status: 'active' }, 'absent')).status, 404);
  assert.equal((await change({ status: 'invalid' })).status, 400);

  const manual = await invoke(paymentAdmin.POST, 'POST', '/api/admin/payments', {
    workspaceId: model.account.workspace.id, amount: 1500, currency: 'CAD', status: 'paid',
    paidAt: Date.now(), paymentMethod: 'Bank', reference: 'synthetic', note: 'manual reconciliation',
  });
  assert.equal(manual.status, 201, await manual.clone().text());
  assert.equal((await manual.json()).data.provider, 'manual');
  model.account.user.isPlatformAdmin = false;
  assert.equal((await change({ status: 'inactive' })).status, 403);
  assert.match(renderToStaticMarkup(await auditRoutes(model).run(plansPage)), /Standard/);
  const overdue = model.snapshot().subscriptions.find(row => row.status === 'past_due');
  const paid = auditRoutes(model, overdue.workspace_id);
  assert.match(renderToStaticMarkup(await paid.run(billingPage)), /续费并恢复/);
  const order = await paid.open(overdue.id);
  const event = paid.event(order);
  assert.equal((await paid.deliver(event)).status, 200);
  assert.equal((await paid.deliver(event)).status, 200);
  assert.equal(model.snapshot().periodWrites.filter(row => row.subscriptionId === overdue.id).length, 1);
  assert.equal(acl.some(row => row.grantee === webLogin && row.column === 'stripe_original_event_sha256'), false);
  t.diagnostic('0029: SQLSTATE 42501; 0030: toggle 3, plan create/edit, manual payment and overdue renewal; duplicate term writes 0');
});

test('customer, template versions and manual subscriptions follow the formal admin API and scoped ACL', async () => {
  const acl = adminGrants(false);
  const model = fixture('ca-central-1', 'admincrud', 'test', { adminAcl: acl });
  model.account.user.isPlatformAdmin = true;
  const send = (route, path, input, params) => adminRequest(model, route, params ? 'PATCH' : 'POST', `/api/admin/${path}`, input, params);
  async function check(response, status) {
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  }
  const customerInput = { name: 'Independent workspace', contactName: 'Fixture customer', contactEmail: 'customer@example.org' };
  const templateInput = { productId: plan.product_id, name: 'Independent template', description: 'Synthetic', status: 'active' };
  assert.equal((await check(await send(customerAdmin.POST, 'customers', customerInput), 500)).error.code, 'DATABASE_PERMISSION_DENIED');
  assert.equal((await check(await send(templateAdmin.POST, 'templates', templateInput), 500)).error.code, 'DATABASE_PERMISSION_DENIED');
  assert.equal(model.snapshot().administration.workspaces.length, 0);
  applyWebGrants(acl, administrationSql);
  const customer = (await check(await send(customerAdmin.POST, 'customers', customerInput), 201)).data;
  assert.equal(customer.memberCount, 1);
  assert.equal(model.snapshot().administration.workspace_members[0].user_id, customer.ownerId);
  const customerRoute = `customers/${customer.id}`;
  assert.equal((await check(await send(customerDetail.PATCH, customerRoute, { status: 'suspended' }, { customerId: customer.id }), 200)).data.status, 'suspended');
  assert.equal((await check(await send(customerDetail.PATCH, customerRoute, { ...customerInput, name: 'Renamed workspace' }, { customerId: customer.id }), 200)).data.name, 'Renamed workspace');

  const template = (await check(await send(templateAdmin.POST, 'templates', templateInput), 201)).data;
  const templateRoute = `templates/${template.id}`;
  assert.equal((await check(await send(templateDetail.PATCH, templateRoute, { ...templateInput, name: 'Renamed template' }, { templateId: template.id }), 200)).data.name, 'Renamed template');
  const versionInput = { version: 1, configurationSchema: { fields: [] }, defaultConfiguration: {}, deploymentDriver: 'manual', deploymentWorkflowVersion: 'v1', status: 'draft' };
  const versionResponse = await adminRequest(model, templateVersionAdmin.POST, 'POST', `/api/admin/${templateRoute}/versions`, versionInput, { templateId: template.id });
  const version = (await check(versionResponse, 201)).data;
  const versionRoute = `${templateRoute}/versions/${version.id}`;
  const versionParams = { templateId: template.id, versionId: version.id };
  const published = await send(templateVersionDetail.PATCH, versionRoute, { ...versionInput, status: 'published' }, versionParams);
  assert.equal((await check(published, 200)).data.status, 'published');
  const archived = await send(templateVersionDetail.PATCH, versionRoute, { status: 'archived' }, versionParams);
  assert.equal((await check(archived, 200)).data.status, 'archived');
  await check(await send(templateVersionDetail.PATCH, versionRoute, { status: 'archived' }, { ...versionParams, templateId: 'other_template' }), 404);

  const now = Date.now();
  const subscriptionInput = { workspaceId: customer.id, productId: plan.product_id, planId: plan.id, status: 'manual_pending',
    currentPeriodStart: now, currentPeriodEnd: now + 30 * 86400_000, cancelAtPeriodEnd: false, instanceConfiguration: {} };
  const insertGrants = acl.filter(row => row.grantee === webLogin && row.table === 'subscriptions' && row.operation === 'INSERT');
  for (const grant of insertGrants) acl.splice(acl.indexOf(grant), 1);
  assert.equal((await check(await send(subscriptionAdmin.POST, 'subscriptions', subscriptionInput), 500)).error.code, 'DATABASE_PERMISSION_DENIED');
  acl.push(...insertGrants);
  const created = (await check(await send(subscriptionAdmin.POST, 'subscriptions', subscriptionInput), 201)).data;
  const subRoute = `subscriptions/${created.id}`, params = { subscriptionId: created.id };
  for (const status of ['paused', 'active']) {
    assert.equal((await check(await send(subscriptionDetail.PATCH, subRoute, { status }, params), 200)).data.status, status);
  }
  const updated = await send(subscriptionDetail.PATCH, subRoute, { ...subscriptionInput, currentPeriodEnd: now + 45 * 86400_000 }, params);
  assert.equal((await check(updated, 200)).data.currentPeriodEnd, now + 45 * 86400_000);
  assert.equal((await check(await send(subscriptionDetail.PATCH, subRoute, { ...subscriptionInput, workspaceId: 'other_workspace' }, params), 400)).error.code, 'WORKSPACE_CHANGE_NOT_ALLOWED');
});

test('0030 Web settlement and activation guards preserve accepted payments and forbid direct authority writes', async t => {
  useStripeDouble(t);
  const acl = adminGrants(true);
  const webGuard = readWebGuard(administrationSql);
  assert.deepEqual([webGuard.trigger, webGuard.invoker, webGuard.publicExecute], [true, true, false]);
  const model = fixture('ca-central-1', 'aclfence', 'test', { adminAcl: acl, webGuard,
    paymentSelect: [...PAYMENT_SELECT_SQL.matchAll(/"([a-z_]+)"/g)].map(match => match[1]).slice(0, -1) });
  const route = auditRoutes(model);
  const existing = model.snapshot().subscriptions.find(row => row.status === 'active');
  const id = await route.open(existing.id);
  const order = model.snapshot().orders.find(row => row.id === id);
  const web = model.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB;
  const raw = (sql, ...values) => web.prepare(sql).bind(...values).run();
  assert.equal(effectivePrivilege(acl, webLogin, 'payment_records', 'UPDATE', 'status'), true);
  await assert.rejects(raw('UPDATE payment_records SET status = ? WHERE id = ?', 'paid', order.payment_record_id), { code: '42501' });
  await assert.rejects(raw('UPDATE users SET is_platform_admin = ? WHERE id = ?', 1, model.account.user.id), { code: '42501' });
  await assert.rejects(raw('SELECT stripe_original_event_sha256 FROM public.payment_records WHERE id = ?', order.payment_record_id), { code: '42501' });
  await assert.rejects(raw('SELECT public.complete_portable_stripe_purchase(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...Array(11).fill(null)), { code: '42501' });
  assert.equal((await route.deliver(route.event(id))).status, 200);
  await assert.rejects(raw('UPDATE payment_records SET reference = ? WHERE id = ?', 'wrong-reference', order.payment_record_id), { code: '42501' });
  assert.equal(model.snapshot().payments.find(row => row.id === order.payment_record_id).status, 'paid');
  assert.equal(model.snapshot().periodWrites.length, 1);
});

test('0030 preserves credential registration and sessions and keeps instance activation behind approval', async () => {
  const acl = adminGrants(true);
  const model = fixture('ca-central-1', 'authadmin', 'test', { adminAcl: acl, webGuard: reviewedGuard });
  model.account.user.isPlatformAdmin = true;
  const route = auditRoutes(model);
  const syntheticPassword = 'long synthetic password';
  const registered = await route.run(() => registerAccount({ email: 'signup@example.org', name: 'Fixture signup',
    workspaceName: 'Signup workspace', password: syntheticPassword }));
  const login = await route.run(() => loginWithPassword('signup@example.org', syntheticPassword));
  assert.equal(login.userId, registered.userId);
  await route.run(() => deleteSession(login.session.token));
  assert.equal(model.snapshot().administration.auth_sessions.length, 1);
  await assert.rejects(route.run(() => loginWithPassword('signup@example.org', 'incorrect synthetic value')), { code: 'INVALID_CREDENTIALS' });

  const customer = await adminRequest(model, customerAdmin.POST, 'POST', '/api/admin/customers', {
    name: 'Invited enterprise', contactName: 'Invited owner', contactEmail: 'invited@example.org',
  });
  assert.equal(customer.status, 201, await customer.clone().text());
  const { ownerId } = (await customer.json()).data;
  const invitation = await route.run(() => createUserInvitation(ownerId, model.account.user.id));
  const invited = await route.run(() => acceptInvitation({ token: invitation.token, email: 'invited@example.org',
    name: 'Confirmed owner', password: syntheticPassword }));
  assert.equal(invited.userId, ownerId);
  assert.ok(model.snapshot().administration.auth_invitations.every(row => row.accepted_at !== null));
  await assert.rejects(route.run(() => acceptInvitation({ token: invitation.token, email: 'invited@example.org',
    name: 'Confirmed owner', password: syntheticPassword })), { code: 'INVITATION_INVALID' });

  const subscription = model.snapshot().subscriptions.find(row => row.status === 'active');
  const input = { subscriptionId: subscription.id, name: 'Pending app', slug: 'pending-app', tenantKey: 'pending_app',
    status: 'pending', domain: 'pending.fixture.invalid', accessUrl: 'https://pending.fixture.invalid', sellerApkUrl: '' };
  const posted = await adminRequest(model, instanceAdmin.POST, 'POST', '/api/admin/instances', input);
  assert.equal(posted.status, 201, await posted.clone().text());
  const { id } = (await posted.json()).data;
  const patch = status => adminRequest(model, instanceDetail.PATCH, 'PATCH', `/api/admin/instances/${id}`, { status }, { instanceId: id });
  assert.equal((await patch('suspended')).status, 200);
  const blocked = await patch('active');
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error.code, 'INSTANCE_ACTIVATION_REQUIRES_APPROVAL');
  assert.equal(model.snapshot().instances[0].status, 'suspended');
  assert.equal((await patch('pending')).status, 200);
  assert.equal(model.snapshot().instances[0].status, 'pending');
});

test('past-due billing distinguishes an inactive plan, inactive product, and disabled Stripe', async () => {
  for (const [label, planFields, stripe, expected] of [
    ['inactiveplan', { status: 'inactive' }, 'true', '当前套餐已停用'],
    ['inactiveproduct', { product_status: 'inactive' }, 'true', '该产品已停用'],
    ['expiredtemplate', { template_version_status: 'archived' }, 'true', '模板版本不可用'],
    ['disabledstripe', {}, 'false', '在线付款当前不可用'],
  ]) {
    const model = fixture('ca-central-1', label, 'test', { productPlan: { ...plan, ...planFields } });
    model.bindings.TECHLONG_PLATFORM_STRIPE_ENABLED = stripe;
    const overdue = model.snapshot().subscriptions.find(row => row.status === 'past_due');
    const html = renderToStaticMarkup(await auditRoutes(model, overdue.workspace_id).run(billingPage));
    assert.ok(html.includes(expected));
    assert.doesNotMatch(html, /当前状态无需发起在线付款|续费并恢复/);
  }
});

function sign(fixture, body, timestamp = Math.floor(Date.now() / 1000)) {
  const hmac = createHmac('sha256', fixture.environment.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${hmac}`;
}

function useStripeDouble(t) {
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (...args) => {
    const context = requestScope.getStore();
    assert.ok(context, 'only requests made within the payment double can use fetch');
    assert.notEqual(context.stripe, nativeFetch);
    return context.stripe(...args);
  });
}

function auditRoutes(model, workspaceId = model.account.workspace.id, userId = model.account.user.id, planId = plan.id) {
  const base = `${model.origin}/api/workspaces/${workspaceId}`;
  const context = { ...model, account: { ...model.account, user: { ...model.account.user, id: userId }, workspace: { id: workspaceId } } };
  const params = { params: Promise.resolve({ workspaceId }) };
  const post = (url, body) => new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: model.origin }, body: JSON.stringify(body),
  });
  return {
    run: fn => requestScope.run(context, fn),
    checkout: subscriptionId => requestScope.run(context, () => checkout.POST(post(base + '/checkout', { subscriptionId }), params)),
    openResponse: renewalSubscriptionId => requestScope.run(context, () => purchase.POST(post(base + '/purchase-orders', {
      planId, renewalSubscriptionId,
    }), params)),
    async open(renewalSubscriptionId) {
      const response = await requestScope.run(context, () => purchase.POST(post(base + '/purchase-orders', {
        planId, renewalSubscriptionId,
      }), params));
      assert.ok(response.ok, await response.clone().text());
      return (await response.json()).data.purchaseOrderId;
    },
    event(orderId) {
      const session = model.session(orderId);
      const hash = createHash('sha256').update(orderId).digest('hex').slice(0, 12);
      return { id: `evt_${hash}`, type: 'checkout.session.completed', livemode: session.livemode, data: {
        object: { ...session, status: 'complete', payment_status: 'paid', payment_intent: `pi_${hash}` },
      } };
    },
    deliver(event, signature, raw = JSON.stringify(event)) {
      return requestScope.run(context, () => webhook.POST(new Request(model.origin + '/api/stripe/webhook', {
        method: 'POST', body: raw, headers: { 'stripe-signature': signature ?? sign(model, raw) },
      })));
    },
  };
}

function settlementFixture(adapter, label) {
  const model = fixture('ca-central-1', label);
  if (adapter === 'Neon') {
    delete model.bindings.TECHLONG_SAAS_CONTROL_DATABASE_MODE;
    delete model.bindings.TECHLONG_PLATFORM_INGRESS;
    delete model.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB;
    model.bindings.DATABASE_URL = `postgresql://fixture:synthetic@mock.neon.tech/${label}?sslmode=require`;
  }
  return model;
}

if (process.env.TEST_STRIPE_STANDALONE_WEB_TASK) test('S13 deployed Stripe task pays and renews with no first-open configuration', async t => {
  useStripeDouble(t);
  const task = JSON.parse(process.env.TEST_STRIPE_STANDALONE_WEB_TASK);
  const runtimeEnvironment = { ...task.variables, ...resolvePortableWebTaskSecrets(task),
    AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE', ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/offline-fixture' };
  assert.equal(runtimeEnvironment.TECHLONG_PLATFORM_STRIPE_ENABLED, 'true');
  assert.equal(runtimeEnvironment.TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON, undefined);
  const history = task.controlHistory;
  const productPlan = history && { ...plan, ...history.plans[0],
    product_id: history.products[0].id, template_version_id: history.app_instance_template_versions[0].id,
    template_id: history.app_instance_templates[0].id, template_version_status: 'published', template_status: 'active' };
  const model = fixture(task.region, 'standalone', task.variables.TECHLONG_PLATFORM_STRIPE_MODE,
    { runtimeEnvironment, ...(history && { controlHistory: history, productPlan }) });
  const start = model.snapshot();
  const existing = start.subscriptions.find(row => row.status === 'active');
  const manual = start.subscriptions.find(row => row.status === 'manual_pending');
  const renewal = auditRoutes(model, existing.workspace_id, history?.workspaces.find(row => row.id === existing.workspace_id)?.owner_id, productPlan?.id);
  const missingFulfillment = await renewal.openResponse();
  assert.equal(missingFulfillment.status, 409);
  assert.equal((await missingFulfillment.json()).error.code, 'PURCHASE_FULFILLMENT_NOT_READY');
  const renewals = task.renewals ?? 1;
  for (let count = 0; count < renewals; count++) {
    const orderId = await renewal.open(existing.id);
    assert.equal((await renewal.deliver(renewal.event(orderId))).status, 200);
  }
  const billing = auditRoutes(model, manual.workspace_id, history?.workspaces.find(row => row.id === manual.workspace_id)?.owner_id);
  const checkout = await billing.checkout(manual.id);
  assert.equal(checkout.status, 200);
  const checkoutId = (await checkout.json()).data.checkoutId;
  const { env: realBindings } = await import('../ops/platform-hosting-v1/bindings.mjs');
  const before = process.env[platformStripeCheckoutFlag];
  try {
    process.env[platformStripeCheckoutFlag] = task.drainCheckoutFlag;
    assert.equal(realBindings[platformStripeCheckoutFlag], 'false');
    model.bindings[platformStripeCheckoutFlag] = realBindings[platformStripeCheckoutFlag];
  } finally {
    if (before === undefined) delete process.env[platformStripeCheckoutFlag];
    else process.env[platformStripeCheckoutFlag] = before;
  }
  const refused = await renewal.openResponse(existing.id);
  assert.equal(refused.status, 503);
  assert.equal((await refused.json()).error.code, 'STRIPE_CHECKOUT_DRAINING');
  const inFlight = billing.event(checkoutId);
  assert.equal((await billing.deliver(inFlight)).status, 200);
  const after = model.snapshot();
  assert.equal((await billing.deliver(inFlight)).status, 200);
  assert.deepEqual(model.snapshot(), after);
  assert.equal(after.subscriptionUpdates, renewals + 1);
  assert.equal(after.subscriptions.length, 3);
  assert.deepEqual(after.payments.slice(0, start.payments.length), start.payments);
  assert.deepEqual(after.payments.slice(start.payments.length).map(payment => payment.status), Array(renewals + 1).fill('paid'));
  assert.deepEqual([after.instances.length, after.jobs.length, model.counters.childDispatchCalls],
    [start.instances.length, start.jobs.length, 0]);
  if (history) assert.ok(after.subscriptions.find(row => row.id === existing.id).current_period_end > existing.current_period_end);
  t.diagnostic(`S13 payment=1, renewal=${renewals}, new subscriptions=0, tenant instances=0, child starts=0`);
});

test('A09 the deployed order endpoint rechecks current drain state with the bound acceptance user', async t => {
  const suffix = 'a'.repeat(24);
  const workspaceId = 'wsp_' + suffix, orderId = 'ord_' + suffix, paymentId = 'pay_' + suffix, userId = 'usr_' + suffix;
  const settings = {
    TECHLONG_PLATFORM_STRIPE_ENABLED: 'true', TECHLONG_PLATFORM_STRIPE_MODE: 'test',
    TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS: 'false', TECHLONG_PLATFORM_STRIPE_DRAIN_FIXTURE: suffix,
    AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE', AWS_REGION: 'ca-central-1',
    ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/offline',
  };
  const saved = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const history = {
    subscriptions: [], deployment_jobs: [], app_instances: [], payment_checkout_sessions: [], payment_webhook_events: [],
    users: [{ id: userId, email: suffix + '@acceptance.invalid', status: 'active', is_platform_admin: 0 }],
    workspaces: [{ id: workspaceId, owner_id: userId }],
    workspace_members: [{ workspace_id: workspaceId, user_id: userId, role: 'owner' }],
    payment_records: [{ id: paymentId, workspace_id: workspaceId, provider: 'manual', status: 'pending', payment_method: 'manual',
      recorded_by_user_id: userId, amount: 100, currency: 'CAD' }],
    subscription_purchase_orders: [{ id: orderId, workspace_id: workspaceId, payment_record_id: paymentId,
      status: 'draft', provider: 'stripe', created_by_user_id: userId, order_type: 'new_subscription', amount: 100, currency: 'CAD' }],
  };
  const base = 'arn:aws:ecs:ca-central-1:111122223333';
  const identity = { taskArn: base + ':task/offline/' + 'b'.repeat(32), taskDefinitionArn: base + ':task-definition/offline:12' };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, settings.ECS_CONTAINER_METADATA_URI_V4 + '/task');
    assert.equal(options.redirect, 'error');
    return Response.json({ TaskARN: identity.taskArn, Cluster: base + ':cluster/offline', Family: 'offline', Revision: '12', LaunchType: 'FARGATE' });
  });
  const read = (rows, actor = userId) => {
    const model = fixture('ca-central-1', 'drain-audit', 'test', { controlHistory: rows });
    const request = new Request(`${model.origin}/api/workspaces/${workspaceId}/purchase-orders/${orderId}`, {
      headers: { 'x-techlong-stripe-drain': 'readback-v1' },
    });
    return auditRoutes(model, workspaceId, actor).run(() => orderRead.GET(request, { params: Promise.resolve({ workspaceId, orderId }) }));
  };
  assert.equal((await read(history, 'another-user')).status, 403);
  assert.deepEqual(await (await read(history)).json(), { ready: true, mode: 'test', ...identity });
  history.payment_webhook_events.push({ provider: 'stripe', processing_status: 'pending' });
  const late = await read(history);
  assert.equal(late.status, 409);
  assert.deepEqual(await late.json(), { ready: false, mode: 'test', ...identity });
  history.payment_webhook_events[0].processing_status = 'processed';
  assert.equal((await read(history)).status, 200);
  history.payment_records[0].reference = 'cs_test_fixture';
  assert.equal((await read(history)).status, 409);
  delete history.payment_records[0].reference;
  history.payment_records[0].amount = 1;
  assert.equal((await read(history)).status, 409);
  history.payment_records[0].amount = 100;
  history.subscription_purchase_orders[0].provider_payment_id = 'pi_linked_fixture';
  assert.equal((await read(history)).status, 409);
});

test('A15 overlapping Web revisions confirm a signed renewal exactly once across Webhook keys', async t => {
  useStripeDouble(t);
  const previous = fixture('ca-central-1', 'rollover');
  const subscription = previous.snapshot().subscriptions.find(row => row.status === 'active');
  const original = auditRoutes(previous);
  const order = await original.open(subscription.id);
  const event = original.event(order);
  const nextKey = 'whsec_rotated_webhook_for_offline_overlap';
  const candidate = auditRoutes({ ...previous,
    environment: { ...previous.environment, STRIPE_WEBHOOK_SECRET: nextKey },
    bindings: { ...previous.bindings, STRIPE_WEBHOOK_SECRET: nextKey } });
  const raw = JSON.stringify(event);
  const writesBefore = previous.snapshot().subscriptionUpdates ?? 0;
  assert.equal((await candidate.deliver(event, sign(previous, raw))).status, 400);
  assert.equal(previous.snapshot().subscriptionUpdates ?? 0, writesBefore);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = sign(previous, raw, timestamp) + ',' +
    sign({ environment: { STRIPE_WEBHOOK_SECRET: nextKey } }, raw, timestamp).split(',')[1];
  const replies = await Promise.all([original.deliver(event, signature, raw), candidate.deliver(event, signature, raw)]);
  assert.ok(replies.some(response => response.ok));
  assert.equal((await candidate.deliver(event, signature, raw)).status, 200);
  const reconciled = previous.snapshot();
  assert.equal(reconciled.subscriptionUpdates, writesBefore + 1);
  assert.equal(reconciled.events.filter(row => row.provider_event_id === event.id).length, 1);
  assert.equal(reconciled.orders.find(row => row.id === order).status, 'paid');
  assert.equal(previous.counters.childDispatchCalls, 0);
  assert.equal((await original.deliver(event, signature, raw)).status, 200);
  assert.deepEqual(previous.snapshot(), reconciled);
});

for (const adapter of ['RDS', 'Neon']) test(`settlement audit counterexamples through ${adapter}`, async t => {
  useStripeDouble(t);
  const results = [];
  for (const scenario of ['E03', 'E11', 'M02', 'M04']) {
    const model = settlementFixture(adapter, `audit${scenario.toLowerCase()}`);
    const routes = auditRoutes(model);
    const sub = model.snapshot().subscriptions[0];
    const event = routes.event(await routes.open(sub.id));
    if (scenario !== 'E11') model.fault('readback');
    const first = await routes.deliver(event);
    assert.equal(first.status, scenario === 'E11' ? 200 : 500);
    model.fault(undefined);
    const payment = model.snapshot().payments[0];
    assert.equal(payment.status, 'paid');
    assert.equal(Boolean(payment.stripe_settlement_confirmation), scenario === 'E11');
    assert.equal(payment.note, '客户自助购买');
    if (scenario.startsWith('E')) model.patchPayment(payment.id, { provider_event_id: 'evt_unknown' });
    else {
      model.patchSubscription(sub.id, sub);
      model.patchPayment(payment.id, { stripe_period_start: null, stripe_period_end: null, ...(scenario === 'M04' && { note: null }) });
    }
    const response = await routes.deliver(event);
    const outcome = await response.json();
    const after = model.snapshot();
    results.push(response.status);
    assert.equal(after.periodWrites.length, 1);
    t.diagnostic(JSON.stringify({ scenario, adapter, initialHttp: first.status, http: response.status, outcome,
      payment: after.payments[0].status, order: after.orders[0].status, note: after.payments[0].note,
      originalEventState: after.events[0].processing_status,
      initialConfirmation: Boolean(payment.stripe_settlement_confirmation), confirmation: Boolean(after.payments[0].stripe_settlement_confirmation),
      confirmationChanged: payment.stripe_settlement_confirmation !== after.payments[0].stripe_settlement_confirmation,
      extensions: after.periodWrites.length }));
  }
  assert.deepEqual(results, [500, 500, 500, 500]);
});

async function startSettlement(adapter, scenario, options = {}) {
  const model = settlementFixture(adapter, `review${scenario.toLowerCase()}`);
  const sub = model.snapshot().subscriptions[options.checkout ? 1 : 0];
  const routes = auditRoutes(model, sub.workspace_id);
  let id;
  if (options.checkout) {
    const response = await routes.checkout(sub.id);
    assert.equal(response.status, 200);
    id = (await response.json()).data.checkoutId;
  } else {
    id = await routes.open(sub.id);
  }
  const event = routes.event(id);
  return { model, sub, routes, id, event, state: () => model.snapshot() };
}

async function lostSettlement(context) {
  context.model.fault('readback');
  assert.equal((await context.routes.deliver(context.event)).status, 500);
  context.model.fault(undefined);
  const [payment] = context.state().payments;
  assert.equal(payment.status, 'paid');
  assert.equal(payment.stripe_settlement_confirmation, undefined);
  return payment;
}

function checkSettlement(t, adapter, scenario, context, { http, confirmations = 0, extensions = 0, review = false }) {
  const { model, routes, sub, state } = context;
  const before = state();
  const counters = { ...model.counters };
  return async (events = [context.event]) => {
    const replies = await Promise.all(events.map(event => routes.deliver(event)));
    const bodies = await Promise.all(replies.map(response => response.json()));
    const after = state();
    assert.deepEqual(replies.map(response => response.status), events.map(() => http), JSON.stringify(bodies));
    for (const body of bodies) assert.equal(Boolean(body.reviewRequired), review);
    assert.equal(after.confirmationWrites.length - before.confirmationWrites.length, confirmations);
    assert.equal(after.periodWrites.length - before.periodWrites.length, extensions);
    assert.equal(after.orders.length, before.orders.length);
    assert.equal(after.payments.length, before.payments.length);
    assert.equal(after.jobs.length, before.jobs.length);
    assert.equal(after.subscriptions.length, before.subscriptions.length);
    assert.equal(model.counters.childDispatchCalls, counters.childDispatchCalls);
    if (http !== 200) {
      assert.deepEqual(after.payments, before.payments);
      assert.deepEqual(after.orders, before.orders);
      assert.deepEqual(after.checkouts, before.checkouts);
    }
    const payment = after.payments[0];
    const subscription = after.subscriptions.find(row => row.id === sub.id);
    t.diagnostic(JSON.stringify({ suite: 'settlement-review', scenario, adapter, http: replies.map(response => response.status),
      outcomes: bodies, events: after.events.map(event => [event.event_type, event.processing_status]),
      target: (after.orders[0] ?? after.checkouts[0]).status, payment: payment.status,
      review: payment.stripe_review_reason ?? null, notePresent: Boolean(payment.note),
      subscription: subscription.status, period: [subscription.current_period_start, subscription.current_period_end],
      confirmationChanged: before.payments[0].stripe_settlement_confirmation !== payment.stripe_settlement_confirmation,
      confirmationWrites: after.confirmationWrites.length - before.confirmationWrites.length,
      periodWrites: after.periodWrites.length - before.periodWrites.length,
      addedEvents: after.events.length - before.events.length,
      commits: model.counters.commits - counters.commits, rollbacks: model.counters.rollbacks - counters.rollbacks,
      addedOrders: after.orders.length - before.orders.length, addedPayments: after.payments.length - before.payments.length,
      addedJobs: after.jobs.length - before.jobs.length, childStarts: model.counters.childDispatchCalls - counters.childDispatchCalls }));
    return { after, bodies };
  };
}

for (const adapter of ['RDS', 'Neon']) test(`E09 and E12 audit reproductions before the first confirmation through ${adapter}`, async t => {
  useStripeDouble(t);
  const actual = [];
  for (const scenario of ['E09', 'E12']) {
    const context = await startSettlement(adapter, `auditv2${scenario}`);
    await lostSettlement(context);
    const original = context.state().events[0];
    const alternate = { ...context.event, id: context.event.id + '_second', type: 'checkout.session.async_payment_succeeded' };
    const changed = scenario === 'E09' ? { event_type: alternate.type } : { payload_hash: 'b'.repeat(64) };
    context.model.patchEvent(context.event.id, changed);
    const before = context.state();
    const request = scenario === 'E09' ? context.event : alternate;
    const responses = [await context.routes.deliver(request)];
    const after = context.state();
    if (scenario === 'E12') responses.push(await context.routes.deliver(context.event));
    context.model.patchEvent(context.event.id, original);
    responses.push(await context.routes.deliver(context.event), await context.routes.deliver(alternate));
    const restored = context.state();
    const bodies = await Promise.all(responses.map(response => response.json()));
    const row = { scenario, adapter, http: responses.map(response => response.status),
      wrongProofWrites: after.confirmationWrites.length - before.confirmationWrites.length,
      correctProofWrites: restored.confirmationWrites.length - after.confirmationWrites.length,
      extraExtensions: restored.periodWrites.length - before.periodWrites.length,
      extraOrders: restored.orders.length - before.orders.length, extraPayments: restored.payments.length - before.payments.length,
      extraJobs: restored.jobs.length - before.jobs.length, review: bodies.some(body => body.reviewRequired),
      originalUnchangedOnFailure: Object.entries(changed).every(([key, value]) =>
        after.events.find(event => event.provider_event_id === original.provider_event_id)[key] === value) };
    t.diagnostic(JSON.stringify(row));
    actual.push(row);
  }
  for (const row of actual) {
    assert.deepEqual(row.http, row.scenario === 'E09' ? [500, 200, 200] : [500, 500, 200, 200]);
    assert.deepEqual([row.wrongProofWrites, row.correctProofWrites, row.extraExtensions,
      row.extraOrders, row.extraPayments, row.extraJobs, row.review, row.originalUnchangedOnFailure], [0, 1, 0, 0, 0, 0, false, true]);
  }
});

for (const adapter of ['RDS', 'Neon']) test(`E01–E15 original Stripe event integrity through ${adapter}`, async t => {
  useStripeDouble(t);
  const first = await startSettlement(adapter, 'e01');
  const paid = await checkSettlement(t, adapter, 'E01', first, { http: 200, confirmations: 1, extensions: 1 })();
  assert.equal(paid.after.payments[0].provider_event_id, first.event.id);
  assert.equal(paid.after.events[0].purchase_order_id, first.id);
  assert.equal(paid.after.events[0].payload_hash, createHash('sha256').update(JSON.stringify(first.event)).digest('hex'));
  const retry = await startSettlement(adapter, 'e02');
  await lostSettlement(retry);
  await checkSettlement(t, adapter, 'E02', retry, { http: 200, confirmations: 1 })();

  // E03 and E11 also run in the exact pre-fix reproduction above.
  for (const [variant, corrupt] of [
    ['E04', ({ model, event }) => model.removeEvent(event.id)],
    ['E05', ({ model, event }) => model.patchEvent(event.id, { purchase_order_id: 'other_order' })],
    ['E06', ({ model, event }) => model.patchEvent(event.id, { checkout_session_id: 'other_checkout' })],
    ['E07', ({ model, event }) => model.patchEvent(event.id, { provider: 'other' })],
    ...['pending', 'failed', 'ignored'].map(status => [`E08 ${status}`, ({ model, event }) => model.patchEvent(event.id, { processing_status: status })]),
    ...['checkout.session.async_payment_failed', 'checkout.session.expired'].map(type =>
      [`E09 ${type}`, ({ model, event }) => model.patchEvent(event.id, { event_type: type })]),
    ['E10 workspace', ({ model }, p) => model.patchPayment(p.id, { workspace_id: 'other_workspace' })],
    ['E10 subscription', ({ model }, p) => model.patchPayment(p.id, { subscription_id: 'other_subscription' })],
  ]) {
    const context = await startSettlement(adapter, variant.replace(/[^a-z0-9]/gi, ''), { checkout: variant === 'E06' });
    const payment = await lostSettlement(context);
    corrupt(context, payment);
    const { after } = await checkSettlement(t, adapter, variant, context, { http: 500 })();
    assert.equal(after.payments[0].stripe_settlement_confirmation, undefined);
    if (variant === 'E04') assert.equal(after.events.length, 0);
  }

  const another = context => ({ ...context.event, id: context.event.id + '_async', type: 'checkout.session.async_payment_succeeded' });
  const original = paid.after.payments[0];
  const distinct = await checkSettlement(t, adapter, 'E12', first, { http: 200 })([another(first)]);
  assert.deepEqual(distinct.after.payments[0], original);
  assert.equal(distinct.after.events[1].provider_event_id, another(first).id);
  assert.notEqual(distinct.after.events[1].payload_hash, distinct.after.events[0].payload_hash);
  first.model.patchEvent(first.event.id, { event_type: another(first).type });
  await checkSettlement(t, adapter, 'E09 completed changed after confirmation', first, { http: 500 })([first.event, another(first)]);
  first.model.patchEvent(first.event.id, { event_type: first.event.type });
  first.model.patchEvent(first.event.id, { payload_hash: 'b'.repeat(64) });
  await checkSettlement(t, adapter, 'E12 altered original hash', first, { http: 500 })([another(first)]);
  first.model.patchEvent(first.event.id, { payload_hash: paid.after.events[0].payload_hash });
  first.model.patchPayment(original.id, { stripe_settlement_confirmation: 'f'.repeat(64) });
  await checkSettlement(t, adapter, 'E13', first, { http: 500 })();
  first.model.legacyConfirmation(original.id);
  first.model.patchSubscription(first.sub.id, { status: 'paused' });
  await checkSettlement(t, adapter, 'E13 compatible prior digest', first, { http: 200 })();
  first.model.patchEvent(first.event.id, { purchase_order_id: 'other_order' });
  await checkSettlement(t, adapter, 'E13 prior digest with wrong origin', first, { http: 500 })();

  const corrected = await startSettlement(adapter, 'e14');
  const payment = await lostSettlement(corrected);
  corrected.model.patchPayment(payment.id, { provider_event_id: 'evt_unknown' });
  await checkSettlement(t, adapter, 'E14 before correction', corrected, { http: 500 })();
  corrected.model.patchPayment(payment.id, { provider_event_id: corrected.event.id });
  await checkSettlement(t, adapter, 'E14 corrected', corrected, { http: 200, confirmations: 1 })();
  await checkSettlement(t, adapter, 'E14 replay', corrected, { http: 200 })();

  const race = await startSettlement(adapter, 'e15');
  await lostSettlement(race);
  const simultaneous = await checkSettlement(t, adapter, 'E15', race, { http: 200, confirmations: 1 })([race.event, another(race)]);
  assert.equal(simultaneous.after.payments[0].provider_event_id, race.event.id);
  assert.equal(simultaneous.after.periodWrites.length, 1);
});

for (const adapter of ['RDS', 'Neon']) test(`E09 and E12 signed payment binding survives replay and tampering through ${adapter}`, async t => {
  useStripeDouble(t);
  const asynchronous = await startSettlement(adapter, 'asyncidentity', { checkout: true });
  asynchronous.event.type = 'checkout.session.async_payment_succeeded';
  const storedPayment = await lostSettlement(asynchronous);
  const firstLedger = asynchronous.state().events[0];
  const alternate = { ...asynchronous.event, id: asynchronous.event.id + 'Completed', type: 'checkout.session.completed' };
  const expected = createHash('sha256').update(`stripe-original-payment/v1:${asynchronous.event.id}:${asynchronous.event.type}:${firstLedger.payload_hash}`).digest('hex');
  assert.equal(storedPayment.stripe_original_event_sha256, expected);
  asynchronous.model.patchEvent(asynchronous.event.id, { event_type: alternate.type });
  await checkSettlement(t, adapter, 'E09 async changed before confirmation', asynchronous, { http: 500 })();
  asynchronous.model.patchEvent(asynchronous.event.id, { event_type: firstLedger.event_type });
  await checkSettlement(t, adapter, 'E09 exact async restored', asynchronous, { http: 200, confirmations: 1 })();
  asynchronous.model.patchEvent(asynchronous.event.id, { event_type: alternate.type });
  await checkSettlement(t, adapter, 'E09 async changed after confirmation', asynchronous, { http: 500 })([asynchronous.event, alternate]);
  asynchronous.model.patchEvent(asynchronous.event.id, { event_type: firstLedger.event_type });
  const replay = await checkSettlement(t, adapter, 'E09 distinct successful types', asynchronous, { http: 200 })([alternate]);
  assert.equal(replay.after.payments[0].stripe_original_event_sha256, expected);

  const missing = await startSettlement(adapter, 'missinghash');
  const payment = await lostSettlement(missing);
  const original = missing.state().events[0];
  const second = { ...missing.event, id: missing.event.id + 'Async', type: 'checkout.session.async_payment_succeeded' };
  for (const [caseName, mutation] of [
    ['missing original hash', { payload_hash: null }],
    ['simultaneously changed original type and hash', { event_type: second.type, payload_hash: 'a'.repeat(64) }],
  ]) {
    missing.model.patchEvent(missing.event.id, mutation);
    await checkSettlement(t, adapter, `E12 ${caseName}`, missing, { http: 500 })([missing.event, second]);
    assert.equal(missing.state().payments[0].stripe_original_event_sha256, payment.stripe_original_event_sha256);
  }
  missing.model.patchEvent(missing.event.id, original);
  const repaired = await checkSettlement(t, adapter, 'E12 concurrent recovery', missing, { http: 200, confirmations: 1 })([missing.event, second]);
  assert.equal(repaired.after.payments[0].stripe_original_event_sha256, payment.stripe_original_event_sha256);
  missing.model.patchPayment(payment.id, { stripe_original_event_sha256: null });
  await checkSettlement(t, adapter, 'E12 existing evidence-bound confirmation', missing, { http: 200 })([second]);
  missing.model.legacyConfirmation(payment.id);
  await checkSettlement(t, adapter, 'E12 legacy confirmation without independent original', missing, { http: 500 })([second]);
  await checkSettlement(t, adapter, 'E12 legacy confirmation with signed original', missing, { http: 200 })();
  missing.model.patchPayment(payment.id, { stripe_settlement_confirmation: null });
  await checkSettlement(t, adapter, 'E12 unconfirmed legacy with only alternate', missing, { http: 500 })([second]);
  await checkSettlement(t, adapter, 'E12 unconfirmed legacy with signed original', missing, { http: 200, confirmations: 1 })();
  assert.equal(missing.state().payments[0].stripe_original_event_sha256, null);
});

for (const legacy of [false, true]) test(`native first-purchase verifies the signed original event in ${legacy ? 'legacy' : 'independent'} mode`, async t => {
  useStripeDouble(t);
  const model = fixture('ca-central-1', legacy ? 'originallegacy' : 'originalnative');
  model.setFulfillment();
  if (legacy) {
    delete model.bindings.TECHLONG_PLATFORM_STRIPE_ENABLED;
    model.bindings.TECHLONG_PLATFORM_FIRST_PURCHASE = 'enabled-v1';
    model.bindings.TECHLONG_PLATFORM_STRIPE_SECRET_KEY = model.environment.STRIPE_SECRET_KEY;
    model.bindings.TECHLONG_PLATFORM_STRIPE_WEBHOOK_SECRET = model.environment.STRIPE_WEBHOOK_SECRET;
  }
  const routes = auditRoutes(model, `wsp_${'d'.repeat(24)}`);
  const id = await routes.open();
  const source = routes.event(id);
  const payload = ` \r\n${JSON.stringify({ ...source, note: '付款 🧾' }, null, 2)}\r\n`;
  const originalHash = createHash('sha256').update(payload).digest('hex');
  const signedProof = createHash('sha256').update(`stripe-original-payment/v1:${source.id}:${source.type}:${originalHash}`).digest('hex');
  model.fault('readback');
  assert.equal((await routes.deliver(source, undefined, payload)).status, 500);
  model.fault(undefined);
  const committed = model.snapshot();
  assert.equal(committed.events[0].payload_hash, originalHash);
  assert.equal(committed.payments[0].stripe_original_event_sha256, signedProof);
  const alternate = { ...source, id: source.id + 'Alternate', type: 'checkout.session.async_payment_succeeded' };
  for (const mutation of [{ event_type: alternate.type }, { payload_hash: 'a'.repeat(64) }]) {
    model.patchEvent(source.id, mutation);
    assert.deepEqual([(await routes.deliver(source, undefined, payload)).status, (await routes.deliver(alternate)).status], [500, 500]);
    assert.deepEqual(model.snapshot().payments, committed.payments);
    model.patchEvent(source.id, committed.events[0]);
  }
  for (const response of [await routes.deliver(source, undefined, payload), await routes.deliver(alternate)]) {
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.duplicate || body.outcome === 'duplicate');
  }
  assert.deepEqual(model.snapshot(), committed);
  assert.equal(committed.jobs.length, 1);
  assert.equal(model.counters.childDispatchCalls, 0);
  t.diagnostic(JSON.stringify({ scenario: 'native first purchase replay', adapter: legacy ? 'legacy RDS' : 'RDS', rawBytesVerified: true,
    paid: committed.payments.length, jobs: committed.jobs.length, validReplays: 2, rejectedReplays: 4, childStarts: model.counters.childDispatchCalls }));
});

test('ordinary Neon first purchase seals the verified event without reapplying entitlements on replay', async t => {
  useStripeDouble(t);
  const model = settlementFixture('Neon', 'ordinaryoriginal');
  model.setFulfillment();
  const routes = auditRoutes(model, 'wsp_ordinary_first_purchase');
  const id = await routes.open();
  const original = routes.event(id);
  const alternate = { ...original, id: original.id + 'Async', type: 'checkout.session.async_payment_succeeded' };
  model.fault('readback');
  assert.equal((await routes.deliver(original)).status, 500);
  model.fault(undefined);
  const committed = model.snapshot();
  assert.equal(committed.payments[0].status, 'paid');
  assert.equal(committed.instances.length, 1);
  assert.equal(committed.entitlements.length, 1);
  assert.equal(committed.payments[0].stripe_original_event_sha256, createHash('sha256').update(
    `stripe-original-payment/v1:${original.id}:${original.type}:${committed.events[0].payload_hash}`).digest('hex'));
  model.patchEvent(original.id, { event_type: alternate.type, payload_hash: 'a'.repeat(64) });
  assert.deepEqual([(await routes.deliver(original)).status, (await routes.deliver(alternate)).status], [500, 500]);
  model.patchEvent(original.id, committed.events[0]);
  for (const event of [original, alternate]) assert.equal((await routes.deliver(event)).status, 200);
  assert.deepEqual({ ...model.snapshot(), events: [] }, { ...committed, events: [] });
  assert.equal(model.counters.childDispatchCalls, 0);
  t.diagnostic(JSON.stringify({ scenario: 'ordinary first purchase replay', adapter: 'Neon',
    paid: committed.payments.length, instances: committed.instances.length, entitlements: committed.entitlements.length,
    validReplays: 2, rejectedReplays: 2, childStarts: model.counters.childDispatchCalls }));
});

for (const adapter of ['RDS', 'Neon']) test(`M01–M12 explicit Stripe review through ${adapter}`, async t => {
  useStripeDouble(t);
  const normal = await startSettlement(adapter, 'm01');
  const { after: settled } = await checkSettlement(t, adapter, 'M01', normal, { http: 200, confirmations: 1, extensions: 1 })();
  const confirmed = settled.payments[0];
  assert.equal(confirmed.note, '客户自助购买');
  assert.equal(confirmed.stripe_review_reason ?? null, null);
  normal.model.patchPayment(confirmed.id, { stripe_settlement_confirmation: 'f'.repeat(64) });
  await checkSettlement(t, adapter, 'M05', normal, { http: 500 })();
  normal.model.patchPayment(confirmed.id, { stripe_settlement_confirmation: confirmed.stripe_settlement_confirmation, note: '更正展示内容' });
  await checkSettlement(t, adapter, 'M11', normal, { http: 200 })();

  // M02 and M04 also run in the exact pre-fix reproduction above.
  for (const [scenario, note] of [['M03', '普通账单备注'], ['M06', 'Stripe 在付款会话取消或过期后确认收款；系统未自动激活订阅，请管理员核对退款或人工处理。']]) {
    const context = await startSettlement(adapter, scenario);
    const payment = await lostSettlement(context);
    context.model.patchSubscription(context.sub.id, context.sub);
    context.model.patchPayment(payment.id, { note, stripe_period_start: null, stripe_period_end: null });
    await checkSettlement(t, adapter, scenario, context, { http: 500 })();
  }

  const canceled = await startSettlement(adapter, 'm07', { checkout: true });
  canceled.model.patchCheckout(canceled.id, { status: 'canceled' });
  const canceledResult = await checkSettlement(t, adapter, 'M07', canceled, { http: 200, review: true })();
  assert.equal(canceledResult.after.payments[0].stripe_review_reason, 'checkout_ended');
  assert.equal(canceledResult.after.subscriptions[1].status, 'manual_pending');
  await checkSettlement(t, adapter, 'M09', canceled, { http: 200, review: true })();
  canceled.model.patchEvent(canceled.event.id, { checkout_session_id: 'other_checkout' });
  await checkSettlement(t, adapter, 'M10', canceled, { http: 500 })();

  const expired = await startSettlement(adapter, 'm08');
  const expiration = { ...expired.event, id: expired.event.id + '_expired', type: 'checkout.session.expired', data: {
    object: { ...expired.event.data.object, status: 'expired', payment_status: 'unpaid', payment_intent: null },
  } };
  assert.equal((await expired.routes.deliver(expiration)).status, 200);
  assert.equal(expired.state().orders[0].status, 'expired');
  const late = await checkSettlement(t, adapter, 'M08', expired, { http: 200, review: true })();
  assert.equal(late.after.payments[0].stripe_review_reason, 'order_ended');
  assert.deepEqual(late.after.subscriptions[0], expired.sub);
  await checkSettlement(t, adapter, 'M09 expired order', expired, { http: 200, review: true })();

  const changed = await startSettlement(adapter, 'm07changed', { checkout: true });
  changed.model.patchSubscription(changed.sub.id, { status: 'paused' });
  const changedResult = await checkSettlement(t, adapter, 'M07 subscription changed', changed, { http: 200, review: true })();
  assert.equal(changedResult.after.payments[0].stripe_review_reason, 'checkout_subscription_changed');
  assert.equal(changedResult.after.subscriptions[1].status, 'paused');

  const restored = await startSettlement(adapter, 'm12');
  await lostSettlement(restored);
  const updated = restored.state().subscriptions[0];
  restored.model.patchSubscription(restored.sub.id, restored.sub);
  await checkSettlement(t, adapter, 'M12 cycle unverified', restored, { http: 500 })();
  restored.model.patchSubscription(restored.sub.id, updated);
  await checkSettlement(t, adapter, 'M12 restored', restored, { http: 200, confirmations: 1 })();
  await checkSettlement(t, adapter, 'M12 replay', restored, { http: 200 })();
});

for (const region of ['ca-central-1', 'eu-west-1']) test(`history replay after subscription status changes in ${region}`, async t => {
  useStripeDouble(t);
  const model = fixture(region, 'history');
  const routes = auditRoutes(model);
  const subscription = model.snapshot().subscriptions[0];
  const id = await routes.open(subscription.id);
  const event = routes.event(id);
  assert.equal((await routes.deliver(event)).status, 200);
  const rows = [];
  for (const [number, status] of ['active', 'paused', 'past_due', 'canceled'].entries()) {
    model.patchSubscription(subscription.id, { status });
    const before = model.snapshot();
    const response = await routes.deliver(event);
    const after = model.snapshot();
    const result = await response.json();
    const current = after.subscriptions.find(row => row.id === subscription.id);
    rows.push(response.status);
    t.diagnostic(JSON.stringify({ case: `H0${number + 1}`, region, status: current.status, http: response.status, result,
      eventStatus: after.events[0].processing_status, payment: after.payments[0].status,
      period: [current.current_period_start, current.current_period_end], extensions: after.subscriptionUpdates,
      addedOrders: after.orders.length - before.orders.length, addedPayments: after.payments.length - before.payments.length,
      addedJobs: after.jobs.length - before.jobs.length }));
    assert.deepEqual(after, before);
    if (response.ok) assert.equal(result.duplicate, true);
  }
  assert.deepEqual(rows, [200, 200, 200, 200]);
});

test('unconditional historical index reproduces conflicts for first purchase and repeat renewal', async t => {
  useStripeDouble(t);
  for (const startWithPurchase of [true, false]) {
    const model = fixture('ca-central-1', startWithPurchase ? 'oldfirst' : 'oldrepeat', 'test', { legacyUnique: true });
    const orders = auditRoutes(model, startWithPurchase ? `wsp_${'b'.repeat(24)}` : undefined);
    if (startWithPurchase) model.setFulfillment();
    const initialSub = model.snapshot().subscriptions[0];
    const first = await orders.open(startWithPurchase ? undefined : initialSub.id);
    assert.equal((await orders.deliver(orders.event(first))).status, 200);
    const existing = model.snapshot().orders.find(row => row.id === first).subscription_id;
    const id = await orders.open(existing);
    const before = model.snapshot();
    const rollbacks = model.counters.rollbacks;
    const outcome = await orders.deliver(orders.event(id));
    assert.equal(outcome.status, 500);
    assert.deepEqual(model.snapshot(), before);
    assert.equal(model.counters.rollbacks, rollbacks + 1);
    assert.equal(before.orders.find(row => row.id === id).status, 'checkout_pending');
    t.diagnostic(`${startWithPurchase ? 'first purchase then renewal' : 'existing second renewal'} HTTP=${outcome.status}, order=checkout_pending payment=pending extensions=0 rollbacks=1`);
  }
});

test('audit delivery fails and rolls back when a required subscription update has no matching row', async t => {
  useStripeDouble(t);
  const model = fixture('ca-central-1', 'zerosub');
  const routes = auditRoutes(model);
  const id = await routes.open(model.snapshot().subscriptions[0].id);
  const before = model.snapshot();
  model.fault('zero-subscription');
  const response = await routes.deliver(routes.event(id));
  t.diagnostic(JSON.stringify({ http: response.status, ...await response.clone().json(),
    order: model.snapshot().orders[0].status, payment: model.snapshot().payments[0].status, rollbacks: model.counters.rollbacks }));
  assert.equal(response.status, 500);
  assert.deepEqual(model.snapshot(), before);
  assert.equal(model.counters.rollbacks, 1);
});

test('audit signed native first purchase retries if fulfillment becomes unavailable', async t => {
  useStripeDouble(t);
  const model = fixture('eu-west-1', 'missing');
  const routes = auditRoutes(model, `wsp_${'b'.repeat(24)}`);
  model.setFulfillment();
  const id = await routes.open();
  const pending = model.snapshot();
  const event = routes.event(id);
  const foreign = fixture('ca-central-1', 'foreign');
  foreign.setFulfillment();
  for (const [name, patch] of [
    ['missing environment', { TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: undefined }],
    ['missing digest', { TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: undefined }],
    ['wrong digest', { TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: '0'.repeat(64) }],
    ['other environment', { TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: foreign.bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON,
      TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: foreign.bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256 }],
  ]) {
    model.setFulfillment();
    Object.assign(model.bindings, patch);
    const response = await routes.deliver(event);
    t.diagnostic(JSON.stringify({ name, http: response.status, ...await response.clone().json(), order: model.snapshot().orders[0].status }));
    assert.equal(response.status, 503);
    assert.deepEqual(model.snapshot(), pending);
  }
  assert.equal((await routes.deliver(event, 't=0,v1=0')).status, 400);
  const unknown = structuredClone(event);
  unknown.data.object.metadata.subscription_purchase_order_id = 'ord_unknown';
  assert.equal((await (await routes.deliver(unknown)).json()).handled, false);
  assert.deepEqual(model.snapshot(), pending);
  model.setFulfillment();
  assert.equal((await (await routes.deliver(event)).json()).handled, true);
  assert.equal((await (await routes.deliver(event)).json()).duplicate, true);
  assert.equal(model.snapshot().jobs.length, 1);
  assert.equal(model.snapshot().payments.length, 1);
  assert.equal(model.snapshot().subscriptions.length - pending.subscriptions.length, 1);
  assert.equal(model.snapshot().jobs[0].executionId, null);
});

test('partial index keeps the first purchase unique and admits three renewals without reopening', async t => {
  useStripeDouble(t);
  assert.match(settlementDdl, partialIndex);
  const scenarios = [['ca-central-1', 'newcan', 'new'], ['eu-west-1', 'newire', 'new'],
    ['ca-central-1', 'existing', 'open'], ['eu-west-1', 'overdue', 'past']];
  for (const [region, label, kind] of scenarios) {
    const model = fixture(region, label, 'test', { webGuard: reviewedGuard });
    const workspace = kind === 'new' ? `wsp_${'a'.repeat(24)}` : kind === 'past' ? `${model.account.workspace.id}_past` : undefined;
    const routes = auditRoutes(model, workspace);
    const start = model.snapshot();
    let subscription = start.subscriptions.find(row => row.id === `sub_${label}_${kind}`);
    if (kind === 'new') {
      model.setFulfillment();
      const order = await routes.open();
      assert.equal((await routes.deliver(routes.event(order))).status, 200);
      subscription = model.snapshot().subscriptions.find(row => row.id === model.snapshot().orders[0].subscription_id);
      const firstPurchase = model.snapshot();
      assert.deepEqual(firstPurchase.entitlements.map(row => [row.current_subscription_id, row.app_instance_id, row.status]),
        [[subscription.id, firstPurchase.instances[0].id, 'pending']], 'B13');
    }
    delete model.bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON;
    const initialPeriod = subscription.current_period_end;
    const childDispatchBefore = model.counters.childDispatchCalls;
    const renewalEvents = [];
    for (let cycle = 0; cycle < 3; cycle++) {
      const id = await routes.open(subscription.id);
      const event = routes.event(id);
      renewalEvents.push(event);
      const lower = Date.now();
      const response = await routes.deliver(event);
      assert.equal(response.status, 200, await response.clone().text());
      const upper = Date.now();
      const updated = model.snapshot().subscriptions.find(row => row.id === subscription.id);
      const calendarEnd = anchor => {
        const date = new Date(anchor);
        date.setUTCMonth(date.getUTCMonth() + 1);
        return date.getTime();
      };
      assert.equal(updated.status, 'active');
      assert.ok(updated.current_period_end >= calendarEnd(Math.max(lower, subscription.current_period_end)) &&
        updated.current_period_end <= calendarEnd(Math.max(upper, subscription.current_period_end)));
      subscription = updated;
    }
    const paid = model.snapshot();
    for (const event of renewalEvents) {
      const repeated = await routes.deliver(event);
      assert.equal(repeated.status, 200, await repeated.clone().text());
      const alternate = await routes.deliver({ ...event, id: event.id + '_alternate' });
      assert.equal(alternate.status, 200, await alternate.clone().text());
    }
    const result = model.snapshot();
    const first = kind === 'new' ? 1 : 0;
    assert.deepEqual(result.entitlements, paid.entitlements, 'B14');
    assert.equal(result.orders.length, first + 3);
    assert.equal(result.payments.length, first + 3);
    assert.equal(result.subscriptions.length, start.subscriptions.length + first);
    assert.equal(result.subscriptionUpdates, 3);
    assert.deepEqual(result.subscriptions, paid.subscriptions);
    assert.ok(result.orders.every(order => order.subscription_id === subscription.id && order.status === 'paid'));
    assert.ok(result.payments.every(payment => payment.subscription_id === subscription.id && payment.status === 'paid'));
    assert.equal(result.jobs.length, first);
    assert.ok(result.jobs.every(job => job.executionId === null));
    assert.equal(model.counters.stripeCreates, first + 3);
    const childDispatchCalls = model.counters.childDispatchCalls - childDispatchBefore;
    assert.equal(childDispatchCalls, 0);
    t.diagnostic(JSON.stringify({ region, kind, orders: result.orders.length, payments: result.payments.length,
      subscriptionsForWorkspace: result.subscriptions.filter(row => row.workspace_id === subscription.workspace_id).length,
      extensions: result.subscriptionUpdates, initialPeriod, end: subscription.current_period_end,
      jobs: result.jobs.length, childDispatchCalls, stripeSessions: model.counters.stripeCreates }));
  }
  const unique = fixture('eu-west-1', 'duplicatefirst');
  unique.setFulfillment();
  const routes = auditRoutes(unique, `wsp_${'a'.repeat(24)}`);
  const id = await routes.open();
  unique.seedHistoricalOrder({ id: 'ord_other_new', status: 'paid', order_type: 'new_subscription', subscription_id: `sub_${id}` });
  const pending = unique.snapshot();
  const response = await routes.deliver(routes.event(id));
  assert.equal(response.status, 500);
  assert.equal(unique.counters.rollbacks, 1);
  assert.deepEqual(unique.snapshot(), pending);
  t.diagnostic('a second new_subscription with the same subscription ID is still rejected and rolled back');
});

test('signed renewal holds for changed subscriptions, rolls back bad writes and recovers the same event', async t => {
  useStripeDouble(t);
  for (const reason of ['wrong-target', 'multiple-targets', 'write', 'order-write', 'canceled', 'paused', 'cycle', 'replacement']) {
    const model = fixture('ca-central-1', reason.replaceAll('-', ''));
    const routes = auditRoutes(model);
    const subscription = model.snapshot().subscriptions[0];
    const id = await routes.open(subscription.id);
    const event = routes.event(id);
    if (reason === 'canceled' || reason === 'paused') model.patchSubscription(subscription.id, { status: reason });
    else if (reason === 'cycle') model.patchSubscription(subscription.id, { current_period_end: subscription.current_period_end + 1000 });
    else if (reason === 'replacement') model.addSubscription({ ...subscription, id: 'sub_replacement', created_at: 2 });
    else model.fault(reason);
    const pending = model.snapshot();
    const before = { ...model.counters };
    const stopped = await routes.deliver(event);
    assert.equal(stopped.status, 500);
    assert.deepEqual(model.snapshot(), pending);
    assert.equal(model.counters.commits, before.commits);
    assert.equal(model.counters.rollbacks, before.rollbacks + 1);
    model.fault(undefined);
    model.patchSubscription(subscription.id, subscription);
    if (reason === 'replacement') model.patchSubscription('sub_replacement', { status: 'canceled' });
    const retried = await routes.deliver(event);
    assert.equal(retried.status, 200, await retried.clone().text());
    assert.equal(model.snapshot().subscriptionUpdates, 1);
    assert.equal(model.snapshot().orders[0].status, 'paid');
    assert.equal(model.snapshot().payments[0].status, 'paid');
    assert.equal(model.counters.commits, before.commits + 1);
    t.diagnostic(`${reason} first HTTP=500 order=checkout_pending payment=pending extensions=0 commits=0 rollbacks=1, retry HTTP=200 extensions=1 commits=1`);
  }
});

test('subscription period readback is mandatory and replay never extends a committed renewal twice', async t => {
  useStripeDouble(t);
  const model = fixture('eu-west-1', 'periodreadback');
  const routes = auditRoutes(model);
  const id = await routes.open(model.snapshot().subscriptions[0].id);
  const event = routes.event(id);
  const before = { ...model.counters };
  model.fault('period-readback');
  assert.equal((await routes.deliver(event)).status, 500);
  const state = model.snapshot();
  assert.equal(state.subscriptionUpdates, 1);
  assert.equal(state.orders[0].status, 'paid');
  assert.equal(state.payments[0].status, 'paid');
  assert.equal(model.counters.commits, before.commits + 1);
  assert.equal(model.counters.rollbacks, before.rollbacks);
  model.fault(undefined);
  assert.equal((await (await routes.deliver(event)).json()).duplicate, true);
  const confirmed = model.snapshot();
  assert.match(confirmed.payments[0].stripe_settlement_confirmation, /^[a-f0-9]{64}$/);
  assert.equal(state.payments[0].stripe_settlement_confirmation, undefined);
  delete confirmed.payments[0].stripe_settlement_confirmation;
  assert.deepEqual(confirmed.confirmationWrites, [state.payments[0].id]);
  confirmed.confirmationWrites = [];
  assert.deepEqual(confirmed, state);
  t.diagnostic('mismatched period HTTP=500 first; one committed extension, zero rollbacks; matching replay confirmed with no extra writes');
});

for (const adapter of ['RDS', 'Neon']) test(`H05–H15 settlement integrity and replay through ${adapter}`, async t => {
  useStripeDouble(t);
  const configure = model => {
    if (adapter === 'Neon') {
      delete model.bindings.TECHLONG_SAAS_CONTROL_DATABASE_MODE;
      delete model.bindings.TECHLONG_PLATFORM_INGRESS;
      delete model.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB;
      model.bindings.DATABASE_URL = `postgresql://fixture:synthetic@mock.neon.tech/${model.account.workspace.id}?sslmode=require`;
    }
    return model;
  };
  const model = configure(fixture('ca-central-1', 'settlement'));
  const sub = model.snapshot().subscriptions[0];
  const routes = auditRoutes(model);
  const orders = [];
  for (let index = 0; index < 3; index++) {
    const event = routes.event(await routes.open(sub.id));
    assert.equal((await routes.deliver(event)).status, 200);
    orders.push(event);
  }
  const report = async (name, target, action, expected, subscriptionId = sub.id) => {
    const before = target.snapshot();
    const starts = target.counters.childDispatchCalls;
    const response = await action();
    const outcome = await response.json();
    const snap = target.snapshot();
    const row = snap.subscriptions.find(item => item.id === subscriptionId);
    assert.equal(response.status, expected, JSON.stringify(outcome));
    t.diagnostic(JSON.stringify({ case: name, adapter, http: response.status, outcome, eventStates: snap.events.map(event => event.processing_status),
      subscription: row?.status, period: row && [row.current_period_start, row.current_period_end], payments: snap.payments.map(payment => payment.status),
      confirmations: snap.payments.filter(payment => payment.stripe_settlement_confirmation != null).length,
      extensions: snap.periodWrites.length - before.periodWrites.length, orders: snap.orders.length - before.orders.length,
      jobs: snap.jobs.length - before.jobs.length, childDispatchCalls: target.counters.childDispatchCalls - starts }));
    return { outcome, before, snap };
  };
  const first = orders[0];
  const replay = await report('H05', model, () => routes.deliver(first), 200);
  assert.equal(replay.outcome.duplicate, true);
  assert.deepEqual(replay.snap, replay.before);
  for (const [index, status] of ['active', 'paused', 'past_due', 'canceled'].entries()) {
    model.patchSubscription(sub.id, { status });
    const result = await report(`H0${index + 1}`, model, () => routes.deliver(first), 200);
    assert.equal(result.outcome.duplicate, true);
    assert.deepEqual(result.snap, result.before);
  }
  model.patchSubscription(sub.id, { status: 'active' });
  const payloadConflict = await report('H06', model, () => routes.deliver({ ...first, api_version: 'fixture-different' }), 500);
  assert.deepEqual(payloadConflict.snap, payloadConflict.before);
  const originalPayment = model.snapshot().payments[0];
  for (const [name, delta] of [['H07', { workspace_id: 'wsp_unrelated' }], ['H08', { subscription_id: 'sub_unrelated' }],
    ['H12 corrupted', { stripe_settlement_confirmation: '0'.repeat(64) }], ['H12 altered period', { stripe_period_start: originalPayment.stripe_period_start + 1 }]]) {
    model.patchPayment(originalPayment.id, delta);
    const result = await report(name, model, () => routes.deliver(first), 500);
    assert.deepEqual(result.snap, result.before);
    model.patchPayment(originalPayment.id, originalPayment);
  }
  model.patchPayment(originalPayment.id, { stripe_settlement_confirmation: null });
  model.patchSubscription(sub.id, { status: 'paused' });
  const missing = await report('H12 missing and changed status', model, () => routes.deliver(first), 500);
  assert.deepEqual(missing.snap, missing.before);
  model.patchPayment(originalPayment.id, originalPayment);
  model.patchSubscription(sub.id, { status: 'active' });
  const otherEvent = await report('H09', model, () => routes.deliver({ ...first, id: first.id + '_another' }), 200);
  assert.deepEqual(otherEvent.snap.subscriptions, otherEvent.before.subscriptions);
  assert.deepEqual(otherEvent.snap.payments, otherEvent.before.payments);
  assert.equal(otherEvent.snap.events.length - otherEvent.before.events.length, 1);
  const fourth = routes.event(await routes.open(sub.id));
  const beforeRace = model.snapshot();
  const race = await Promise.all([routes.deliver(first), routes.deliver(fourth)]);
  const raceReplies = await Promise.all(race.map(response => response.json()));
  assert.deepEqual(race.map(response => response.status), [200, 200]);
  assert.equal(raceReplies[0].duplicate, true);
  assert.equal(model.snapshot().periodWrites.length - beforeRace.periodWrites.length, 1);
  t.diagnostic(JSON.stringify({ case: 'H15', adapter, http: race.map(response => response.status), outcomes: raceReplies,
    subscription: model.snapshot().subscriptions[0].status, period: model.snapshot().periodWrites.at(-1),
    extensions: model.snapshot().periodWrites.length - beforeRace.periodWrites.length,
    addedOrders: model.snapshot().orders.length - beforeRace.orders.length, addedJobs: model.snapshot().jobs.length - beforeRace.jobs.length }));

  const uncertain = configure(fixture('eu-west-1', 'uncertain'));
  const original = uncertain.snapshot().subscriptions[0];
  const uncertainRoutes = auditRoutes(uncertain);
  const event = uncertainRoutes.event(await uncertainRoutes.open(original.id));
  uncertain.fault('readback');
  const lost = await report('H10', uncertain, () => uncertainRoutes.deliver(event), 500, original.id);
  assert.equal(lost.snap.payments[0].status, 'paid');
  assert.equal(lost.snap.payments[0].stripe_settlement_confirmation, undefined);
  const applied = lost.snap.subscriptions[0];
  uncertain.fault(undefined);
  uncertain.patchSubscription(original.id, original);
  const notExtended = await report('H11', uncertain, () => uncertainRoutes.deliver(event), 500, original.id);
  assert.deepEqual(notExtended.snap, notExtended.before);
  uncertain.patchSubscription(original.id, applied);
  const recovered = await report('H10 recovered', uncertain, () => uncertainRoutes.deliver(event), 200, original.id);
  assert.equal(recovered.outcome.duplicate, true);
  assert.equal(recovered.snap.periodWrites.length, lost.snap.periodWrites.length);
  assert.match(recovered.snap.payments[0].stripe_settlement_confirmation, /^[0-9a-f]{64}$/);

  const existing = configure(fixture('ca-central-1', 'previous'));
  const manual = existing.snapshot().subscriptions[1];
  const manualRoutes = auditRoutes(existing, manual.workspace_id);
  const started = await manualRoutes.checkout(manual.id);
  assert.equal(started.status, 200);
  const manualEvent = manualRoutes.event((await started.json()).data.checkoutId);
  assert.equal((await manualRoutes.deliver(manualEvent)).status, 200);
  existing.patchSubscription(manual.id, { status: 'canceled' });
  const canceled = await report('H13', existing, () => manualRoutes.deliver(manualEvent), 200, manual.id);
  assert.equal(canceled.outcome.duplicate, true);
  assert.deepEqual(canceled.snap, canceled.before);
});

test('existing subscription payment cannot settle a zero-row activation', async t => {
  useStripeDouble(t);
  const model = fixture('eu-west-1', 'manualzero');
  const subscription = model.snapshot().subscriptions[1];
  const routes = auditRoutes(model, subscription.workspace_id);
  const checkout = await routes.checkout(subscription.id);
  assert.equal(checkout.status, 200, await checkout.clone().text());
  const id = (await checkout.json()).data.checkoutId;
  const event = routes.event(id);
  const pending = model.snapshot();
  const before = { ...model.counters };
  model.fault('zero-subscription');
  assert.equal((await routes.deliver(event)).status, 500);
  assert.deepEqual(model.snapshot(), pending);
  assert.equal(model.counters.rollbacks, before.rollbacks + 1);
  assert.equal(model.counters.commits, before.commits);
  model.fault(undefined);
  assert.equal((await routes.deliver(event)).status, 200);
  const activated = model.snapshot();
  assert.equal(activated.subscriptions[1].status, 'active');
  assert.equal(activated.payments[0].status, 'paid');
  assert.equal(activated.subscriptionUpdates, 1);
  assert.equal(activated.jobs.length, 0);
});

test('H14 a signed first-purchase replay leaves the suspended subscription and existing pending tenant untouched', async t => {
  useStripeDouble(t);
  const model = fixture('eu-west-1', 'historyfirst');
  const routes = auditRoutes(model, `wsp_${'e'.repeat(24)}`);
  model.setFulfillment();
  const id = await routes.open();
  const event = routes.event(id);
  assert.equal((await routes.deliver(event)).status, 200);
  const settled = model.snapshot();
  const sub = settled.subscriptions.find(row => row.id === settled.orders[0].subscription_id);
  model.patchSubscription(sub.id, { status: 'canceled' });
  const before = model.snapshot();
  const response = await routes.deliver(event);
  const outcome = await response.json();
  assert.deepEqual([response.status, outcome.received, outcome.duplicate], [200, true, true]);
  const after = model.snapshot();
  assert.deepEqual(after, before);
  const changed = await routes.deliver({ ...event, api_version: 'changed' });
  assert.equal(changed.status, 500);
  assert.deepEqual(model.snapshot(), after);
  t.diagnostic(JSON.stringify({ case: 'H14', http: response.status, outcome, changedPayloadHttp: changed.status,
    eventState: after.events[0].processing_status, payment: after.payments[0].status,
    subscription: after.subscriptions.find(row => row.id === sub.id).status,
    period: [sub.current_period_start, sub.current_period_end], newJobs: after.jobs.length - before.jobs.length,
    extensions: after.periodWrites.length - before.periodWrites.length }));
});

test('audit legacy Node bindings render authorized first purchase', async t => {
  useStripeDouble(t);
  const fields = PAYMENT_SELECT_SQL.match(/^GRANT SELECT \(([^)]+)\) ON TABLE public\.payment_records /)[1];
  const paymentSelect = fields.split(', ').map(name => JSON.parse(name));
  const model = fixture('ca-central-1', 'legacy', 'test', { paymentSelect });
  model.setFulfillment();
  const bindings = model.bindings;
  const source = { ...model.environment,
    TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON,
    TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: bindings.TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256,
    TECHLONG_PLATFORM_FIRST_PURCHASE: 'enabled-v1' };
  const saved = new Map([...Object.keys(source), 'DATABASE_URL'].map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  Object.assign(process.env, source);
  delete process.env.DATABASE_URL;
  delete process.env.TECHLONG_PLATFORM_STRIPE_ENABLED;
  const { env: real } = await import('../ops/platform-hosting-v1/bindings.mjs');
  model.bindings = new Proxy({}, { get: (_, key) => key === 'TECHLONG_SAAS_CONTROL_NATIVE_DB' ||
    key === 'TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB' ? bindings[key] : real[key] });
  const scopedWorkspace = `wsp_${'b'.repeat(24)}`;
  const scoped = auditRoutes(model, scopedWorkspace);
  const normal = auditRoutes(model);
  const render = (routes, page) => routes.run(async () => renderToStaticMarkup(await page()));
  const html = await render(scoped, plansPage);
  t.diagnostic(`legacy hasPurchaseButton=${html.includes('选择并配置')}, unavailable=${html.includes('在线付款当前不可用')}`);
  assert.match(html, /选择并配置/);
  assert.doesNotMatch(html, /在线付款当前不可用/);
  const purchaseDetails = () => purchasePage({ params: Promise.resolve({ planId: plan.id }), searchParams: Promise.resolve({}) });
  assert.match(await render(scoped, purchaseDetails), /Stripe/);
  const first = await scoped.open();
  assert.match(await render(scoped, billingPage), /继续 Stripe 付款/);
  assert.equal((await normal.openResponse('sub_legacy_open')).status, 503);
  const settled = await scoped.deliver(scoped.event(first));
  assert.equal(settled.status, 200, await settled.clone().text());
  assert.equal((await settled.json()).outcome, 'accepted');
  assert.equal(model.snapshot().jobs.length, 1);
  const read = () => orderRead.GET(new Request(`${model.origin}/api/workspaces/${scopedWorkspace}/purchase-orders/${first}`),
    { params: Promise.resolve({ workspaceId: scopedWorkspace, orderId: first }) });
  assert.equal((await (await scoped.run(read)).json()).data.status, 'paid');
  assert.match(await render(scoped, billingPage), /付款记录/);
  assert.ok(model.counters.webPaymentReads >= 2);
  const web = model.pool('techlong_platform_web_acceptance_v1');
  for (const columns of ['*', 'stripe_original_event_sha256']) {
    await assert.rejects(web.query(`SELECT ${columns} FROM public.payment_records WHERE id = $1`, ['pay_fixture']), { code: '42501' });
  }
  assert.match(model.snapshot().payments.find(row => row.stripe_original_event_sha256).stripe_original_event_sha256, /^[0-9a-f]{64}$/);

  for (const [name, independent, legacy, secret, allowed, renewal] of [
    ['new', 'true', undefined, source.STRIPE_SECRET_KEY, true, true],
    ['new plus legacy', 'true', 'enabled-v1', source.STRIPE_SECRET_KEY, true, true],
    ['explicitly disabled', 'false', 'enabled-v1', source.STRIPE_SECRET_KEY, false, false],
    ['invalid new', 'true', 'enabled-v1', 'sk_live_wrong_fixture', false, false],
    ['invalid legacy', undefined, 'enabled-v1', 'invalid', false, false],
    ['unconfigured', undefined, undefined, undefined, false, false],
  ]) {
    for (const [name, value] of Object.entries({ TECHLONG_PLATFORM_STRIPE_ENABLED: independent,
      TECHLONG_PLATFORM_FIRST_PURCHASE: legacy, STRIPE_SECRET_KEY: secret })) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    if (name === 'unconfigured') {
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.TECHLONG_PLATFORM_STRIPE_MODE;
      delete process.env.STRIPE_PUBLISHABLE_KEY;
    }
    const planHtml = await render(auditRoutes(model, `wsp_${'c'.repeat(24)}`), plansPage);
    const billingHtml = await render(normal, billingPage);
    assert.equal(/选择并配置/.test(planHtml), allowed, name);
    assert.match(billingHtml, /订阅与账单/);
    assert.ok([planHtml, billingHtml].every(page => !page.includes(source.STRIPE_SECRET_KEY) &&
      !page.includes(source.STRIPE_WEBHOOK_SECRET)), name);
    const response = await normal.openResponse('sub_legacy_open');
    assert.equal(response.ok, renewal, `${name}: HTTP ${response.status}`);
    if (name === 'invalid new') assert.match(await response.text(), /STRIPE_API_KEY_INVALID/);
    t.diagnostic(`${name} firstPurchaseButton=${allowed} billingPage=true renewalHTTP=${response.status}`);
  }
});

test('standalone Stripe test/live configuration rejects mixed credentials and invalid trust without first-open inputs', () => {
  const { environment: env } = fixture('ca-central-1', 'canada');
  assert.equal(readPlatformStripe(env).status, 'ready');
  assert.equal(readPlatformStripe(fixture('eu-west-1', 'ireland', 'live').environment).status, 'ready');
  for (const [field, value, reason] of [
    ['STRIPE_SECRET_KEY', undefined, 'STRIPE_API_KEY_INVALID'], ['STRIPE_SECRET_KEY', 'sk_live_fixtureWrong', 'STRIPE_API_KEY_INVALID'],
    ['STRIPE_PUBLISHABLE_KEY', 'pk__invalid', 'STRIPE_PUBLISHABLE_KEY_INVALID'], ['STRIPE_WEBHOOK_SECRET', undefined, 'STRIPE_WEBHOOK_SECRET_INVALID'],
    ['TECHLONG_PLATFORM_PUBLIC_ORIGIN', 'http://invalid.example.org', 'STRIPE_PUBLIC_ORIGIN_INVALID'],
    ['TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB', env.TECHLONG_SAAS_CONTROL_RDS_URL, 'STRIPE_WEBHOOK_DATABASE_INVALID'],
    ['TECHLONG_PLATFORM_STRIPE_SECRET_KEY', 'rk_test_other_account', 'STRIPE_LEGACY_CONFIGURATION_CONFLICT'],
  ]) assert.deepEqual(readPlatformStripe({ ...env, [field]: value }), { status: 'invalid', reason });
  for (const enabled of ['true', 'false']) {
    assert.equal(readPlatformStripe({ ...env, TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED: enabled }).status, 'ready');
    assert.equal(readPlatformStripe({ ...env, TECHLONG_PLATFORM_STRIPE_ENABLED: 'false', TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED: enabled }).status, 'disabled');
  }
});

test('formal HTTP checkout and signed billing webhook in two environments, including commit uncertainty', async t => {
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const context = requestScope.getStore();
    return context ? context.stripe(...args) : nativeFetch(...args);
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const environments = [fixture('ca-central-1', 'canada'), fixture('eu-west-1', 'ireland')];
  const servers = await Promise.all(environments.map(async model => {
    const server = createServer(ingressHandler(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const url = new URL(req.url, model.origin);
      const request = new Request(url, { method: req.method, headers: req.headers, ...(req.method !== 'GET' && { body: Buffer.concat(chunks) }) });
      const workspaceId = url.pathname.split('/')[3];
      const account = { ...model.account, workspace: { id: req.headers['x-fixture-workspace'] ?? model.account.workspace.id } };
      try {
        const reply = await requestScope.run({ ...model, account }, async () => {
          if (url.pathname === '/dashboard/billing' || url.pathname === '/dashboard/plans') {
            const page = url.pathname.endsWith('/billing') ? billingPage : plansPage;
            return new Response(renderToStaticMarkup(await page()), { headers: { 'content-type': 'text/html' } });
          }
          if (url.pathname === '/api/stripe/webhook') return webhook.POST(request);
          const route = url.pathname.endsWith('/checkout') ? checkout : purchase;
          return route[req.method](request, { params: Promise.resolve({ workspaceId }) });
        });
        res.writeHead(reply.status, { 'content-type': reply.headers.get('content-type') ?? 'application/json' });
        res.end(await reply.text());
      } catch (error) {
        res.writeHead(500); res.end(String(error));
      }
    }, ingressPolicy(model.environment, { host: '0.0.0.0' })));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    return (path, payload, headers = {}, method = 'POST') => new Promise((resolve, reject) => {
      const outgoing = httpRequest({ hostname: '127.0.0.1', port: server.address().port, path, method,
        headers: { host: model.host, 'x-forwarded-proto': 'https', 'x-forwarded-port': '443',
          'content-type': 'application/json', ...headers } }, async incoming => {
        const body = [];
        for await (const chunk of incoming) body.push(chunk);
        resolve(new Response(Buffer.concat(body), { status: incoming.statusCode }));
      });
      outgoing.on('error', reject);
      outgoing.end(method === 'GET' ? undefined : payload);
    });
  }));

  for (const [i, model] of environments.entries()) {
    const send = servers[i];
    for (const [suffix, scenario] of [['open', 'active renewal'], ['manual', 'existing checkout'], ['past', 'past-due renewal']]) {
      const before = model.snapshot();
      const subscription = before.subscriptions.find(s => s.id.endsWith(`_${suffix}`));
      const manual = suffix === 'manual';
      const rid = subscription.workspace_id;
      const path = `/api/workspaces/${rid}/${manual ? 'checkout' : 'purchase-orders'}`;
      const body = JSON.stringify(manual ? { subscriptionId: subscription.id, amount: 1 } :
        { planId: plan.id, renewalSubscriptionId: subscription.id, amount: 1 });
      const options = { origin: model.origin, 'x-fixture-workspace': rid };
      assert.equal((await send(path, body, { ...options, origin: environments[1 - i].origin })).status, 403);
      const attempts = await Promise.all([send(path, body, options), send(path, body, options)]);
      const start = attempts.find(r => r.ok);
      assert.ok(start);
      assert.ok(attempts.every(r => r.ok || r.status === 409));
      assert.ok(start.ok, await start.clone().text());
      const created = (await start.json()).data;
      const orderId = manual ? created.checkoutId : created.purchaseOrderId;
      const repeat = await send(path, body, options);
      assert.equal((await repeat.json()).data.reused, true);
      const event = { id: `evt_${model.host.split('.')[1]}_${suffix}`, type: 'checkout.session.completed', livemode: false,
        data: { object: { ...model.session(orderId), status: 'complete', payment_status: 'paid', payment_intent: `pi_${i}${suffix}` } } };
      const deliver = async (message = event, signing = model, stamp) => {
        const raw = JSON.stringify(message);
        return send('/api/stripe/webhook', raw, { 'stripe-signature': sign(signing, raw, stamp) });
      };
      assert.equal((await deliver(event, environments[1 - i])).status, 400);
      assert.equal((await deliver(event, model, Math.floor(Date.now() / 1000) - 301)).status, 400);
      assert.equal((await deliver({ ...event, livemode: true })).status, 400);
      for (const override of [{ amount_total: 100 }, { currency: 'usd' }, { client_reference_id: 'ord_wrong' },
        { metadata: { ...event.data.object.metadata, workspace_id: 'wsp_wrong' } },
        { metadata: { ...event.data.object.metadata, subscription_id: 'sub_wrong' } }, { id: 'cs_test_wrong' }]) {
        assert.equal((await (await deliver({ ...event, data: { object: { ...event.data.object, ...override } } })).json()).handled, false);
      }
      const count = model.snapshot().subscriptionUpdates ?? 0;
      const unpaid = await deliver({ ...event, id: `${event.id}_unpaid`, data: { object: { ...event.data.object, payment_status: 'unpaid' } } });
      assert.equal((await unpaid.json()).handled, false);
      if (manual) {
        const failed = await deliver({ ...event, id: `${event.id}_failed`, type: 'checkout.session.async_payment_failed',
          data: { object: { ...event.data.object, payment_status: 'unpaid' } } });
        assert.equal((await failed.json()).handled, true);
      }
      model.fault('write');
      assert.equal((await deliver()).status, 500);
      assert.equal(model.snapshot().payments.find(p => p.workspace_id === rid).status, manual ? 'failed' : 'pending');
      assert.equal(model.snapshot().subscriptionUpdates ?? 0, count);
      model.fault(manual ? 'readback' : 'commit-reply');
      const paid = await deliver();
      assert.equal(paid.status, manual ? 500 : 200, await paid.clone().text());
      model.fault(undefined);
      assert.equal((await (await deliver()).json()).duplicate, true);
      const repeatDifferent = await deliver({ ...event, id: `${event.id}_async`, type: 'checkout.session.async_payment_succeeded' });
      assert.equal(repeatDifferent.status, 200);
      const late = await deliver({ ...event, id: `${event.id}_expired`, type: 'checkout.session.expired', data: {
        object: { ...event.data.object, status: 'expired' },
      } });
      assert.equal(late.status, 200);
      const state = model.snapshot();
      const extended = state.subscriptions.find(s => s.id === subscription.id);
      assert.equal(state.subscriptionUpdates, count + 1, scenario);
      assert.equal(state.subscriptions.length, 3);
      assert.equal(extended.status, 'active');
      assert.ok(extended.current_period_end > Math.max(subscription.current_period_end, Date.now()));
      const expected = new Date(suffix === 'open' ? subscription.current_period_end : extended.current_period_start);
      expected.setUTCMonth(expected.getUTCMonth() + 1);
      assert.equal(extended.current_period_end, expected.getTime());
      if (suffix === 'open') assert.equal(extended.current_period_start, subscription.current_period_start);
      assert.equal(state.payments.find(p => p.workspace_id === rid).status, 'paid');
    }
    assert.equal(model.counters.stripeCreates, 3);
    assert.ok(model.counters.readbacks >= 9);
    const unavailable = await send(`/api/workspaces/${model.account.workspace.id}/purchase-orders`, JSON.stringify({ planId: plan.id }), { origin: model.origin });
    assert.equal((await unavailable.json()).error.code, 'PURCHASE_FULFILLMENT_NOT_READY');
    assert.equal(model.counters.stripeCreates, 3);
    model.setFulfillment();
    const brandNew = `wsp_${'b'.repeat(24)}`;
    const purchasePath = `/api/workspaces/${brandNew}/purchase-orders`;
    const orderRequest = JSON.stringify({ planId: plan.id });
    const buyerHeaders = { origin: model.origin, 'x-fixture-workspace': brandNew };
    const opened = await send(purchasePath, orderRequest, buyerHeaders);
    assert.equal(opened.status, 201, await opened.clone().text());
    const { purchaseOrderId } = (await opened.json()).data;
    assert.equal((await (await send(purchasePath, orderRequest, buyerHeaders)).json()).data.reused, true);
    const first = JSON.stringify({ id: `evt_first_${i}`, type: 'checkout.session.completed', livemode: false, data: {
      object: { ...model.session(purchaseOrderId), status: 'complete', payment_status: 'paid', payment_intent: `pi_first${i}` },
    } });
    const signature = { 'stripe-signature': sign(model, first) };
    assert.equal((await (await send('/api/stripe/webhook', first, signature)).json()).handled, true);
    assert.equal((await (await send('/api/stripe/webhook', first, signature)).json()).duplicate, true);
    const other = environments[1 - i];
    const otherBefore = other.snapshot();
    const crossAccount = await servers[1 - i]('/api/stripe/webhook', first, { 'stripe-signature': sign(other, first) });
    assert.equal((await crossAccount.json()).handled, false);
    assert.deepEqual(other.snapshot(), otherBefore);
    const paidList = await send(purchasePath, undefined, buyerHeaders, 'GET');
    assert.equal((await paidList.json()).data[0].status, 'paid');
    const billing = await send('/dashboard/billing', undefined, buyerHeaders, 'GET');
    assert.equal(billing.status, 200, await billing.clone().text());
    const html = await billing.text();
    assert.match(html, /历史订阅/);
    assert.match(html, /付款记录/);
    assert.doesNotMatch(html, /Stripe 在线付款正在配置中/);
    const plans = await send('/dashboard/plans', undefined, buyerHeaders, 'GET');
    assert.equal(plans.status, 200, await plans.clone().text());
    assert.match(await plans.text(), /选择套餐/);
    assert.deepEqual(model.snapshot().jobs, [{ orderId: purchaseOrderId, status: 'awaiting_approval', executionId: null }]);
    assert.equal(model.snapshot().subscriptions.length, 4);
    const renewal = model.snapshot().subscriptions.find(row => row.id.endsWith('_open'));
    const expiresResponse = await send(`/api/workspaces/${renewal.workspace_id}/purchase-orders`, JSON.stringify({
      planId: plan.id, renewalSubscriptionId: renewal.id,
    }), { origin: model.origin });
    assert.equal(expiresResponse.status, 201, await expiresResponse.clone().text());
    const expiredId = (await expiresResponse.json()).data.purchaseOrderId;
    const expired = JSON.stringify({ id: `evt_expired${i}`, type: 'checkout.session.expired', livemode: false, data: {
      object: { ...model.session(expiredId), status: 'expired', payment_intent: null },
    } });
    assert.equal((await (await send('/api/stripe/webhook', expired, { 'stripe-signature': sign(model, expired) })).json()).handled, true);
    const expiredState = model.snapshot();
    const expiredOrder = expiredState.orders.find(row => row.id === expiredId);
    assert.equal(expiredOrder.status, 'expired');
    assert.equal(expiredState.payments.find(row => row.id === expiredOrder.payment_record_id).status, 'canceled');
    assert.equal(expiredState.subscriptions.find(row => row.id === renewal.id).current_period_end, renewal.current_period_end);
    t.diagnostic(`${model.environment.AWS_REGION} stripe-sessions=${model.counters.stripeCreates} subscription-writes=${model.snapshot().subscriptionUpdates} independent-queries=${model.counters.readbacks} rollbacks=${model.counters.rollbacks}`);
  }

  const local = fixture('ca-central-1', 'neon', 'live');
  delete local.bindings.TECHLONG_SAAS_CONTROL_DATABASE_MODE;
  delete local.bindings.TECHLONG_PLATFORM_INGRESS;
  delete local.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB;
  local.bindings.DATABASE_URL = 'postgresql://fixture:synthetic@mock.neon.tech/fixture?sslmode=require';
  await requestScope.run(local, async () => {
    const workspaceId = local.account.workspace.id;
    const input = new Request(`${local.origin}/api/workspaces/${workspaceId}/purchase-orders`, { method: 'POST',
      headers: { 'content-type': 'application/json', origin: local.origin },
      body: JSON.stringify({ planId: plan.id, renewalSubscriptionId: 'sub_neon_open' }) });
    const opened = await purchase.POST(input, { params: Promise.resolve({ workspaceId }) });
    assert.equal(opened.status, 201, await opened.clone().text());
    const orderId = (await opened.json()).data.purchaseOrderId;
    const raw = JSON.stringify({ id: 'evt_neonLive', type: 'checkout.session.completed', livemode: true, data: {
      object: { ...local.session(orderId), status: 'complete', payment_status: 'paid', payment_intent: 'pi_neonLive' },
    } });
    const callback = () => new Request(`${local.origin}/api/stripe/webhook`, { method: 'POST', body: raw,
      headers: { 'stripe-signature': sign(local, raw) } });
    local.fault('zero-subscription');
    const pending = local.snapshot();
    assert.equal((await webhook.POST(callback())).status, 500);
    assert.deepEqual(local.snapshot().orders, pending.orders);
    assert.deepEqual(local.snapshot().payments, pending.payments);
    assert.deepEqual(local.snapshot().subscriptions, pending.subscriptions);
    assert.equal(local.counters.rollbacks, 1);
    local.fault(undefined);
    assert.equal((await (await webhook.POST(callback())).json()).handled, true);
    assert.equal((await (await webhook.POST(callback())).json()).duplicate, true);
    assert.equal(local.snapshot().subscriptionUpdates, 1);
    assert.equal(local.counters.readbacks, 1);
    t.diagnostic('Neon HTTP with synthetic live credentials: zero-row rollback=1, retry renewal=1 event-readback=1 duplicate-writes=0');
    delete local.bindings.TECHLONG_PLATFORM_STRIPE_ENABLED;
    assert.match(renderToStaticMarkup(await plansPage()), /当前套餐|选择并配置|管理当前订阅/);
    assert.match(renderToStaticMarkup(await billingPage()), /续费/);
    assert.equal((await auditRoutes(local).openResponse('sub_neon_open')).status, 201);
  });
});
