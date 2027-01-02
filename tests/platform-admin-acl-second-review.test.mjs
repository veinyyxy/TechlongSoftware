import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { INSTALL_SQL } from '../ops/platform-web-database-role-v1/contract.mjs';
import { applyWebGrants, effectivePrivilege, readWebGuard, webLogin } from './fixtures/control-web-acl.mjs';
import { fixture, settlementDdl } from './fixtures/platform-stripe-database.mjs';
import { readBackActivatedEntitlement } from './fixtures/first-open-entitlement-readback.mjs';

const migration = name => readFileSync(new URL(`../db/postgres-migrations/${name}`, import.meta.url), 'utf8');
const original = migration('0030_platform_web_administration.sql');
const guard = readWebGuard(original + '\n' + migration('0031_platform_web_administration_review.sql'));

function scene(options = {}) {
  const acl = [];
  for (const sql of [INSTALL_SQL, migration('0025_platform_stripe_billing.sql'), settlementDdl, original]) applyWebGrants(acl, sql);
  const model = fixture('ca-central-1', 'audit', 'test', { adminAcl: acl, webGuard: guard, ...options });
  return { model, acl, web: model.pool(webLogin) };
}

const protectedPayments = [
  ['payment_records', 'payments', 'paid', "INSERT INTO payment_records (id,workspace_id,subscription_id,amount,currency,status,provider) VALUES ($1,$2,NULL,100,'CAD','paid','stripe')"],
  ['payment_checkout_sessions', 'checkouts', 'completed', "INSERT INTO payment_checkout_sessions (id,workspace_id,subscription_id,plan_id,payment_record_id,initiated_by_user_id,expires_at,status) VALUES ($1,$2,'sub_audit_open','plan_fixture','pay_fixture','user_fixture',10,'completed')"],
  ['subscription_purchase_orders', 'orders', 'paid', "INSERT INTO subscription_purchase_orders (id,workspace_id,product_id,status) VALUES ($1,$2,'product_fixture','paid')"],
];

for (const [table, collection, attempted, sql] of protectedPayments) {
  test(`review P1-1 ${table}: direct INSERT of ${attempted} is forbidden`, async t => {
    const { model, web } = scene();
    const before = model.snapshot();
    const result = await web.query(sql, ['fixture_row', 'wsp_audit']).then(reply => ({ rows: reply.rowCount }), error => ({ code: error.code }));
    const after = model.snapshot();
    t.diagnostic(JSON.stringify({ table, attempted, ...result, stored: after[collection][0]?.status ?? null, writes: after[collection].length }));
    assert.deepEqual(result, { code: '42501' });
    assert.deepEqual(after, before);
  });
}

const entitlement = `INSERT INTO workspace_product_entitlements
  (id, workspace_id, product_id, current_subscription_id, app_instance_id, status, created_at, updated_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`;
const conflict = ` ON CONFLICT (workspace_id, product_id) DO UPDATE SET
  current_subscription_id = excluded.current_subscription_id,
  app_instance_id = COALESCE(excluded.app_instance_id, workspace_product_entitlements.app_instance_id),
  status = CASE WHEN excluded.status = 'ended' THEN 'ended' WHEN $9 = 1 AND workspace_product_entitlements.app_instance_id IS NOT NULL
    AND workspace_product_entitlements.status IN ('active', 'suspended') THEN workspace_product_entitlements.status ELSE excluded.status END,
  updated_at = excluded.updated_at`;

test('review P1-2: removing only the entitlement conflict UPDATE grant denies the whole UPSERT', async t => {
  const { model, acl, web } = scene();
  const [sub] = model.snapshot().subscriptions;
  const table = 'workspace_product_entitlements';
  const args = ['ent_audit', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
  await web.query(entitlement, args);
  const before = model.snapshot();
  const index = acl.findIndex(row => row.table === table && row.column === 'current_subscription_id' && row.operation === 'UPDATE' && row.grantee === webLogin);
  assert.notEqual(index, -1);
  acl.splice(index, 1);
  assert.equal(effectivePrivilege(acl, webLogin, table, 'INSERT', 'current_subscription_id'), true);
  assert.equal(effectivePrivilege(acl, webLogin, table, 'UPDATE', 'current_subscription_id'), false);
  const result = await web.query(entitlement + ' ON CONFLICT (workspace_id, product_id) DO UPDATE SET current_subscription_id = $9',
    ['ent_proposed', ...args.slice(1), null]).then(reply => ({ rows: reply.rowCount }), error => ({ code: error.code }));
  t.diagnostic(JSON.stringify({ table, ...result, prior: before.entitlements[0].current_subscription_id,
    current: model.snapshot().entitlements[0].current_subscription_id }));
  assert.deepEqual(result, { code: '42501' });
  assert.deepEqual(model.snapshot(), before);
});

for (const [table, collection, invalid, template] of protectedPayments) {
  const statuses = table === 'payment_records' ? ['pending', 'failed', 'canceled'] : table === 'payment_checkout_sessions'
    ? ['creating', 'open', 'failed', 'expired', 'canceled'] : ['draft', 'checkout_pending', 'failed', 'expired', 'canceled'];
  test(`review guard ${table}: permitted transitions, forbidden OLD/NEW, and rollback`, async t => {
    const { model, acl, web } = scene();
    const args = ['fixture_row', 'wsp_audit'];
    const insert = status => template.replace(`'${invalid}'`, `'${status}'`);
    assert.equal((await web.query(insert(statuses[0]), args)).rowCount, 1);
    for (const status of statuses.slice(1)) assert.equal((await web.query(`UPDATE ${table} SET status = $1 WHERE id = $2`, [status, args[0]])).rowCount, 1);
    const before = model.snapshot();
    assert.equal(before[collection][0].status, statuses.at(-1));
    await assert.rejects(web.query(`UPDATE ${table} SET status = $1 WHERE id = $2`, [invalid, args[0]]), { code: '42501' });
    assert.deepEqual(model.snapshot(), before);
    const privateColumn = table === 'payment_records' ? 'paid_at' : table === 'subscription_purchase_orders' ? 'subscription_id' : undefined;
    if (privateColumn) {
      for (const column of table === 'payment_records' ? [privateColumn, 'provider_payment_id', 'provider_event_id'] : [privateColumn]) {
        await t.test(`INSERT explicit ${column}: trigger rejects`, async () => {
          const query = insert(statuses[0]).replace(') VALUES (', `,${column}) VALUES (`).replace(/\)$/, ', $3)');
          await assert.rejects(web.query(query, ['another_row', 'wsp_other', 'synthetic_field']), { code: '42501' });
          assert.deepEqual(model.snapshot(), before);
        });
      }
    }
    if (table === 'payment_records') {
      for (const column of ['provider_payment_id', 'provider_event_id']) {
        await t.test(`UPDATE explicit ${column}: both ACL and isolated trigger reject`, async () => {
          const stmt = `UPDATE ${table} SET ${column} = $1 WHERE id = $2`;
          await assert.rejects(web.query(stmt, ['synthetic_field', args[0]]), { code: '42501' });
          const grant = { table, column, operation: 'UPDATE', grantee: webLogin, grantor: 'techlongadmin' };
          acl.push(grant);
          try { await assert.rejects(web.query(stmt, ['synthetic_field', args[0]]), { code: '42501' }); }
          finally { acl.pop(); }
          assert.deepEqual(model.snapshot(), before);
        });
      }
      assert.equal((await web.query("INSERT INTO payment_records (id,workspace_id,amount,currency,status,paid_at) VALUES ($1,$2,100,'CAD','paid',1)",
        ['manual', 'wsp_audit'])).rowCount, 1);
      assert.equal(model.snapshot().payments.find(row => row.id === 'manual').provider, 'manual');
    }
    const db = model.bindings.TECHLONG_SAAS_CONTROL_NATIVE_DB;
    const checkpoint = model.snapshot();
    await assert.rejects(db.batch([db.prepare(insert(statuses[0]).replace(/\$\d/g, '?')).bind('rollback_row', 'wsp_other'),
      db.prepare(`UPDATE ${table} SET status = ? WHERE id = ?`).bind(invalid, 'rollback_row')]), { code: '42501' });
    assert.deepEqual(model.snapshot(), checkpoint);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 1]);
    if (table === 'payment_records') model.patchPayment(args[0], { status: invalid });
    else if (table === 'payment_checkout_sessions') model.patchCheckout(args[0], { status: invalid });
    else model.patchOrder(args[0], { status: invalid });
    const settled = model.snapshot();
    await assert.rejects(web.query(`UPDATE ${table} SET updated_at = $1 WHERE id = $2`, [99, args[0]]), { code: '42501' });
    assert.deepEqual(model.snapshot(), settled);
    t.diagnostic(JSON.stringify({ table, legalInserts: table === 'payment_records' ? 2 : 1, legalUpdates: statuses.length - 1,
      deniedWrites: 0, transactionCommits: model.counters.commits, rollbacks: model.counters.rollbacks }));
  });
}

const entitlementTable = 'workspace_product_entitlements';
const simpleUpsert = entitlement + ' ON CONFLICT (workspace_id, product_id) DO UPDATE SET updated_at = excluded.updated_at';
const fieldUpsert = entitlement + ' ON CONFLICT (workspace_id, product_id) DO UPDATE SET updated_at = $9';
const fieldUpdate = 'UPDATE workspace_product_entitlements SET updated_at = $1';

for (const [id, label, tail, column, position] of [
  ['audit combined', 'IS NULL and RETURNING', ' WHERE workspace_product_entitlements.sttaus IS NULL RETURNING missing_column', 'sttaus,missing_column', 'DO UPDATE WHERE,RETURNING'],
  ['D02', 'undefined field in IS NULL', ' WHERE workspace_product_entitlements.sttaus IS NULL', 'sttaus', 'DO UPDATE WHERE'],
  ['D10', 'undefined EXCLUDED field after a true OR branch', " WHERE workspace_product_entitlements.current_subscription_id IS NOT NULL OR excluded.sttaus = 'pending'", 'sttaus', 'DO UPDATE WHERE,EXCLUDED'],
  ['D13', 'undefined field in RETURNING', ' RETURNING missing_column', 'missing_column', 'RETURNING'],
]) {
  test(`review fields ${id}: ${label}`, async t => {
    const { model, web, acl } = scene();
    const [sub] = model.snapshot().subscriptions;
    const values = ['ent_existing', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
    await web.query(entitlement, values);
    const before = model.snapshot();
    const connection = await web.connect();
    let actual;
    try {
      await connection.query('BEGIN');
      try {
        const { rowCount, rows } = await connection.query(fieldUpsert + tail, ['ent_proposed', ...values.slice(1), 88]);
        actual = { rowCount, rows };
      } catch (error) { actual = { error: error.code ?? error.message }; }
      await connection.query(actual.error ? 'ROLLBACK' : 'COMMIT');
    } finally { connection.release(); }
    const after = model.snapshot();
    const evidence = { id, table: entitlementTable, column, position, exists: false, role: webLogin,
      tableSelect: effectivePrivilege(acl, webLogin, entitlementTable, 'SELECT'),
      expected: '42703', ...actual, prior: before.entitlements[0].updated_at, after: after.entitlements[0].updated_at,
      changed: JSON.stringify(before) !== JSON.stringify(after), commits: model.counters.commits, rollbacks: model.counters.rollbacks };
    t.diagnostic('FIELD-EXISTENCE ' + JSON.stringify(evidence));
    assert.equal(evidence.tableSelect, true);
    assert.deepEqual(actual, { error: '42703' });
    assert.deepEqual(after, before);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 1]);
  });
}

function fieldScene() {
  const { model, web, acl } = scene();
  const [sub] = model.snapshot().subscriptions;
  const seed = ['ent_existing', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
  return { model, web, acl, seed, proposed: ['ent_proposed', ...seed.slice(1), 88] };
}

function fieldEvidence(t, model, acl, before, result) {
  const after = model.snapshot();
  const row = state => state.entitlements.find(item => item.id === 'ent_existing');
  t.diagnostic('FIELD-EXISTENCE ' + JSON.stringify({
    role: webLogin, tableSelect: effectivePrivilege(acl, webLogin, result.table, 'SELECT'),
    prior: row(before)?.updated_at ?? null, after: row(after)?.updated_at ?? null,
    changed: JSON.stringify(before) !== JSON.stringify(after), commits: model.counters.commits, rollbacks: model.counters.rollbacks, ...result,
  }));
}

for (const [id, label, sql, column, position] of [
  ['D01', 'misspelling in WHERE comparison', fieldUpdate + " WHERE sttaus = 'pending'", 'sttaus', 'WHERE'],
  ['D03', 'undefined field in IS NOT NULL', fieldUpdate + ' WHERE sttaus IS NOT NULL', 'sttaus', 'WHERE'],
  ['D04', 'undefined ordinary field in OR right branch', fieldUpdate + " WHERE TRUE OR sttaus = 'pending'", 'sttaus', 'WHERE OR'],
  ['D05', 'undefined field after false AND', fieldUpdate + ' WHERE FALSE AND sttaus IS NULL', 'sttaus', 'WHERE AND'],
  ['D06', 'undefined field in nested predicate and IN', fieldUpdate + " WHERE (id IS NULL OR (status IN ('pending', sttaus) AND updated_at = 1))", 'sttaus', 'WHERE IN'],
  ['D07', 'undefined UPDATE target', 'UPDATE workspace_product_entitlements SET sttaus = $1 WHERE FALSE', 'sttaus', 'SET target'],
  ['D08', 'undefined UPDATE source', 'UPDATE workspace_product_entitlements SET updated_at = sttaus WHERE FALSE', 'sttaus', 'SET source'],
  ['D09', 'undefined INSERT target', entitlement.replace(/\bstatus\b/, 'sttaus'), 'sttaus', 'INSERT target'],
  ['D11', 'undefined conflict inference column', fieldUpsert.replace('ON CONFLICT (workspace_id, product_id)', 'ON CONFLICT (workspace_id, sttaus)'), 'sttaus', 'ON CONFLICT'],
  ['D12', 'undefined field in DO UPDATE WHERE', fieldUpsert + ' WHERE current_subscription_id IS DISTINCT FROM missing_id', 'missing_id', 'DO UPDATE WHERE IS DISTINCT FROM'],
  ['D14', 'undefined field in multi-column RETURNING', fieldUpsert + ' RETURNING id, missing_column', 'missing_column', 'RETURNING'],
  ['D15', 'undefined COALESCE fallback', fieldUpdate.replace('$1', 'COALESCE(updated_at, missing_column)') + ' WHERE TRUE', 'missing_column', 'SET COALESCE'],
  ['D16', 'undefined field in unselected CASE branch', fieldUpsert.replace('$9', 'CASE WHEN TRUE THEN $9 ELSE excluded.missing_column END'), 'missing_column', 'SET CASE'],
  ['D17', 'table SELECT does not provide a quoted mixed-case column', fieldUpdate + ' WHERE "Status" IS NULL', 'Status', 'WHERE quoted identifier'],
  ['values', 'undefined nested VALUES expression', entitlement.replace('$8)', 'COALESCE($8, missing_column))'), 'missing_column', 'INSERT VALUES'],
  ['null-safe comparison', 'undefined field in IS NOT DISTINCT FROM', fieldUpdate + ' WHERE sttaus IS NOT DISTINCT FROM NULL', 'sttaus', 'WHERE IS NOT DISTINCT FROM'],
]) {
  test(`review fields ${id}: ${label}`, async t => {
    const { model, web, acl, seed, proposed } = fieldScene();
    await web.query(entitlement, seed);
    const before = model.snapshot();
    const args = sql.startsWith('INSERT') ? proposed.slice(0, sql.includes('$9') ? 9 : 8) : sql.includes('$1') ? [88] : [];
    const actual = await web.query(sql, args).then(({ rowCount, rows }) => ({ rowCount, rows }),
      error => ({ error: error.code ?? error.message, reportedColumn: error.column }));
    fieldEvidence(t, model, acl, before, { id, table: entitlementTable, column, position, exists: false, expected: '42703', ...actual });
    assert.deepEqual(actual, { error: '42703', reportedColumn: column });
    assert.deepEqual(model.snapshot(), before);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 0]);
  });
}

test('review fields D18: empty table, no matching row and no UPSERT conflict still bind columns', async t => {
  const { model, web, acl, seed, proposed } = fieldScene();
  for (const [label, sql, values] of [
    ['empty table', fieldUpdate + ' WHERE sttaus IS NULL', [88]],
    ['unmatched row', fieldUpdate + " WHERE id = 'unmatched' AND sttaus IS NOT NULL", [88]],
    ['no conflict', fieldUpsert + ' WHERE excluded.sttaus IS NULL', [proposed[0], seed[1] + '_other', ...proposed.slice(2)]],
  ]) {
    if (label === 'unmatched row') await web.query(entitlement, seed);
    const before = model.snapshot();
    const actual = await web.query(sql, values).then(({ rowCount }) => ({ rowCount }), error => ({ error: error.code, reportedColumn: error.column }));
    fieldEvidence(t, model, acl, before, { id: 'D18', table: entitlementTable, column: 'sttaus', position: label, exists: false, expected: '42703', ...actual });
    assert.deepEqual(actual, { error: '42703', reportedColumn: 'sttaus' });
    assert.deepEqual(model.snapshot(), before);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 0]);
  }
});

test('review fields D19: quoted identifiers, valid EXCLUDED and sparse nullable RETURNING', async t => {
  const { model, web, acl, seed, proposed } = fieldScene();
  const sql = 'INSERT INTO "public"."workspace_product_entitlements" ("id", WORKSPACE_ID, product_id, status, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)';
  assert.equal((await web.query(sql, [...seed.slice(0, 3), ...seed.slice(5)])).rowCount, 1);
  const before = model.snapshot();
  assert.equal(Object.hasOwn(before.entitlements[0], 'app_instance_id'), false);
  assert.equal(Object.hasOwn(before.entitlements[0], 'current_subscription_id'), false);
  const { rows, rowCount } = await web.query(sql +
    ' ON CONFLICT ("workspace_id", PRODUCT_ID) DO UPDATE SET "updated_at" = EXCLUDED."updated_at"' +
    ' WHERE "workspace_product_entitlements"."app_instance_id" IS NULL AND excluded.current_subscription_id IS NULL' +
    ' RETURNING "app_instance_id", CURRENT_SUBSCRIPTION_ID', [...proposed.slice(0, 3), ...proposed.slice(5, 7), 88]);
  assert.equal(rowCount, 1);
  assert.deepEqual(rows, [{ app_instance_id: null, current_subscription_id: null }]);
  assert.equal(model.snapshot().entitlements[0].updated_at, 88);
  fieldEvidence(t, model, acl, before, { id: 'D19', table: entitlementTable, column: 'app_instance_id,current_subscription_id',
    position: 'WHERE,EXCLUDED,RETURNING', exists: true, canSelect: true, expected: 'NULL', rowCount, rows, undefinedFieldsBefore: true });
});

test('review fields D20: later undefined column rolls back a valid earlier update', async t => {
  const { model, web, acl, seed, proposed } = fieldScene();
  await web.query(entitlement, seed);
  const before = model.snapshot();
  const connection = await web.connect();
  let earlier, actual;
  try {
    await connection.query('BEGIN');
    earlier = await connection.query(fieldUpdate + " WHERE id = 'ent_existing' RETURNING updated_at", [88]);
    actual = await connection.query(fieldUpsert + ' WHERE sttaus IS NULL', proposed)
      .then(({ rowCount }) => ({ rowCount }), error => ({ error: error.code, reportedColumn: error.column }));
    await connection.query('ROLLBACK');
  } finally { connection.release(); }
  assert.deepEqual(earlier.rows, [{ updated_at: 88 }]);
  assert.deepEqual(actual, { error: '42703', reportedColumn: 'sttaus' });
  assert.deepEqual(model.snapshot(), before);
  assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 1]);
  fieldEvidence(t, model, acl, before, { id: 'D20', table: entitlementTable, column: 'sttaus', position: 'DO UPDATE WHERE',
    exists: false, expected: '42703', earlierRows: earlier.rowCount, ...actual });
});

test('review fields: wrong qualifiers and unsupported SQL cannot be treated as NULL', async t => {
  const { model, web, acl, seed } = fieldScene();
  await web.query(entitlement, seed);
  const before = model.snapshot();
  for (const [column, reason] of [['other_table.status', 'UNBOUND_QUALIFIER'], ['excluded.status', 'UNBOUND_QUALIFIER'], ["upper('pending')", undefined]]) {
    const actual = await web.query(fieldUpdate + ` WHERE ${column} IS NULL`, [88])
      .then(({ rowCount }) => ({ rowCount }), error => ({ error: error.message, reason: error.reason }));
    assert.deepEqual(actual, { error: 'OFFLINE_PROTECTED_WRITE_UNMODELED', reason });
    assert.deepEqual(model.snapshot(), before);
    fieldEvidence(t, model, acl, before, { id: 'scope and syntax', table: entitlementTable, column, position: 'WHERE',
      expected: 'OFFLINE_PROTECTED_WRITE_UNMODELED', ...actual });
  }
});

for (const [table, source, key, insert, setColumn, setValue, nullable] of [
  ['payment_records', 'payments', 'id', "INSERT INTO payment_records (id,workspace_id,subscription_id,amount,currency,status,provider) VALUES ('scope','wsp_audit',NULL,100,'CAD','pending','stripe')", 'status', 'pending', 'paid_at'],
  ['payment_checkout_sessions', 'checkouts', 'id', "INSERT INTO payment_checkout_sessions (id,workspace_id,subscription_id,plan_id,payment_record_id,initiated_by_user_id,expires_at,status) VALUES ('scope','wsp_audit','sub_audit_open','plan_fixture','pay_fixture','usr_scope',10,'creating')", 'status', 'open', 'provider_session_id'],
  ['subscription_purchase_orders', 'orders', 'id', "INSERT INTO subscription_purchase_orders (id,workspace_id,product_id,renewal_subscription_id,status) VALUES ('scope','wsp_audit','prd_scope',NULL,'draft')", 'status', 'checkout_pending', 'renewal_subscription_id'],
  ['user_credentials', 'user_credentials', 'user_id', "INSERT INTO user_credentials (user_id,password_hash,password_salt,password_iterations,password_changed_at,created_at,updated_at) VALUES ('scope','synthetic','synthetic',1,1,1,1)", 'failed_attempts', 1, 'locked_until'],
  ['auth_invitations', 'auth_invitations', 'id', "INSERT INTO auth_invitations (id,user_id,token_hash,expires_at,accepted_at,created_by_user_id,created_at) VALUES ('scope','scope','synthetic',10,NULL,'scope',1)", 'accepted_at', null, 'accepted_at'],
  ['workspace_members', 'workspace_members', 'id', "INSERT INTO workspace_members (id,workspace_id,user_id,role,joined_at) VALUES ('scope','wsp_audit','scope','owner',1)", 'joined_at', 1, null],
  ['app_instances', 'instances', 'id', "INSERT INTO app_instances (id,workspace_id,product_id,status) VALUES ('scope','wsp_audit','prd_scope','pending')", 'status', 'suspended', 'subscription_id'],
  ['workspace_product_entitlements', 'entitlements', 'id', "INSERT INTO workspace_product_entitlements (id,workspace_id,product_id,current_subscription_id,app_instance_id,status,created_at,updated_at) VALUES ('scope','wsp_audit','prd_scope',NULL,NULL,'pending',1,1)", 'updated_at', 2, 'current_subscription_id'],
]) {
  test(`review fields coverage ${table}: existing column, missing column and permission are distinct`, async t => {
    const { model, web, acl } = scene({ administration: { users: [{ id: 'scope', is_platform_admin: 0, status: 'active' }],
      workspaces: [{ id: 'wsp_audit', owner_id: 'scope' }] } });
    const selectRows = state => state[source] ?? state.administration[source];
    const projection = nullable ? `${key}, ${nullable}` : key;
    assert.equal(effectivePrivilege(acl, webLogin, table, 'SELECT', key), true);
    const good = await web.query(`${insert} RETURNING ${projection}`);
    const expected = { [key]: 'scope', ...(nullable && { [nullable]: null }) };
    assert.deepEqual(good.rows, [expected]);
    assert.equal(good.rowCount, 1);
    const before = model.snapshot();
    const nonexistent = await web.query(`${insert} RETURNING missing_column`)
      .then(({ rowCount }) => ({ rowCount }), error => ({ error: error.code, reportedColumn: error.column }));
    assert.deepEqual(nonexistent, { error: '42703', reportedColumn: 'missing_column' });
    assert.deepEqual(model.snapshot(), before);
    const update = `UPDATE ${table} SET ${setColumn} = $1 WHERE ${key} = 'scope'`;
    const canUpdate = effectivePrivilege(acl, webLogin, table, 'UPDATE', setColumn);
    // Some tables have INSERT/SELECT only. Where UPDATE is granted, remove
    // just that actual grant and run the same SQL through the real ACL check.
    if (canUpdate) {
      for (let index = acl.length - 1; index >= 0; index--) {
        const grant = acl[index];
        if (grant.grantee === webLogin && grant.table === table && grant.operation === 'UPDATE' && (!grant.column || grant.column === setColumn)) {
          acl.splice(index, 1);
        }
      }
    }
    assert.equal(effectivePrivilege(acl, webLogin, table, 'UPDATE', setColumn), false);
    const forbidden = await web.query(update, [setValue]).then(({ rowCount }) => ({ rowCount }), error => ({ error: error.code }));
    assert.deepEqual(forbidden, { error: '42501' });
    const after = model.snapshot();
    assert.deepEqual(after, before);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 0]);
    t.diagnostic('FIELD-EXISTENCE ' + JSON.stringify({ id: 'protected table', table, role: webLogin,
      positive: { column: projection, position: 'INSERT RETURNING', exists: true, canSelect: true, rows: good.rows, writes: good.rowCount },
      missing: { column: 'missing_column', position: 'RETURNING', exists: false, expected: '42703', ...nonexistent },
      denied: { column: setColumn, position: 'UPDATE SET', exists: true, canUpdate: false, previouslyGranted: canUpdate, expected: '42501', ...forbidden },
      prior: selectRows(before).length, after: selectRows(after).length, changed: false, commits: model.counters.commits, rollbacks: model.counters.rollbacks }));
  });
}

function omitEntitlementSelect(acl, column) {
  const columns = ['id', 'workspace_id', 'product_id', 'current_subscription_id', 'app_instance_id', 'status', 'created_at', 'updated_at'];
  const grants = acl.flatMap(grant => {
    if (grant.grantee !== webLogin || grant.table !== entitlementTable || grant.operation !== 'SELECT') return [grant];
    if (grant.column) return grant.column === column ? [] : [grant];
    return columns.filter(name => name !== column).map(name => ({ ...grant, column: name }));
  });
  acl.splice(0, acl.length, ...grants);
  assert.equal(effectivePrivilege(acl, webLogin, entitlementTable, 'SELECT', column), false);
}

const statusPending = "workspace_product_entitlements.status = 'pending'";
const hasSubscription = 'workspace_product_entitlements.current_subscription_id IS NOT NULL';
const noSubscription = 'workspace_product_entitlements.current_subscription_id IS NULL';
for (const [label, condition, missing = 'status', existing = true] of [
  ['single status', ' WHERE ' + statusPending],
  ['IS NOT NULL OR status', ` WHERE ${hasSubscription} OR ${statusPending}`],
  ['IS NULL OR status', ` WHERE ${noSubscription} OR ${statusPending}`],
  ['IS NOT NULL AND status', ` WHERE ${hasSubscription} AND ${statusPending}`],
  ['IS NULL AND status', ` WHERE ${noSubscription} AND ${statusPending}`],
  ['nested terms and precedence', ` WHERE (${hasSubscription} OR (${noSubscription} AND ${statusPending})) AND updated_at = $8`],
  ['another field after OR', ` WHERE ${hasSubscription} OR app_instance_id IS NULL`, 'app_instance_id'],
  ['no conflict', ` WHERE ${hasSubscription} OR ${statusPending}`, 'status', false],
  ['RETURNING', ' RETURNING status'],
  ['inference workspace column', '', 'workspace_id'],
  ['inference product column', '', 'product_id'],
]) {
  test(`review condition ACL: ${label}`, async t => {
    const { model, acl, web } = scene();
    const [sub] = model.snapshot().subscriptions;
    const args = ['ent_condition', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
    if (existing) await web.query(entitlement, args);
    const original = [...acl];
    const before = model.snapshot();
    omitEntitlementSelect(acl, missing);
    const attempt = [...args];
    attempt[0] = 'ent_proposal';
    attempt[7] = 3;
    const result = await web.query(simpleUpsert + condition, attempt)
      .then(reply => ({ rows: reply.rowCount }), error => ({ code: error.code }));
    t.diagnostic('PREDICATE ' + JSON.stringify({ label, missing, existing, ...result, deniedWrites: Number(JSON.stringify(model.snapshot()) !== JSON.stringify(before)),
      commits: model.counters.commits, rollbacks: model.counters.rollbacks }));
    assert.deepEqual(result, { code: '42501' });
    assert.deepEqual(model.snapshot(), before);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 0]);
    acl.splice(0, acl.length, ...original);
    attempt[7] = 1;
    assert.equal((await web.query(simpleUpsert + condition, attempt)).rowCount, label === 'IS NULL AND status' ? 0 : 1);
  });
}

test('review entitlement unique: distinct IDs cannot share a workspace and product', async t => {
  const { model, web } = scene();
  const [sub] = model.snapshot().subscriptions;
  const args = ['ent_unique', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
  await web.query(entitlement, args);
  const before = model.snapshot();
  const result = await web.query(entitlement, ['ent_duplicate', ...args.slice(1)])
    .then(reply => ({ rows: reply.rowCount }), error => ({ code: error.code, constraint: error.constraint }));
  t.diagnostic('ENTITLEMENT-UNIQUE ' + JSON.stringify({ ...result, scopeRows: model.snapshot().entitlements.length }));
  assert.deepEqual(result, { code: '23505', constraint: 'workspace_product_entitlements_workspace_product_unique' });
  assert.deepEqual(model.snapshot(), before);
});

test('review B15: duplicate committed-scope rows cannot hide behind a correct payment snapshot', async t => {
  const instance = 'app_b15';
  const model = fixture('ca-central-1', 'b15', 'test', { instances: [
    { id: instance, workspace_id: 'wsp_b15', product_id: 'prd_restaurant_order_system', subscription_id: 'sub_b15_open', status: 'pending' },
  ] });
  const expected = { workspace: 'wsp_b15', product: 'prd_restaurant_order_system', subscription: 'sub_b15_open', instance, execution: 'exe_b15' };
  const values = ['ent_b15', expected.workspace, expected.product, expected.subscription, instance, 'pending', 1, 1];
  await model.pool(webLogin).query(entitlement, values);
  model.commitActivation({ executionId: expected.execution, instanceId: instance, workspaceId: expected.workspace, subscriptionId: expected.subscription });
  model.confirmActivation(expected.execution, { step: 'activation', status: 'completed' });
  const read = fault => readBackActivatedEntitlement(() => model.connectEntitlementReadback(fault), expected);
  await read();
  const before = model.snapshot();
  // Before the fixture models the index, the old write path can reproduce
  // the corrupt state directly. The read-only fault covers it after the fix.
  const inserted = await model.pool(webLogin).query(entitlement, ['ent_b15_duplicate', ...values.slice(1)])
    .then(reply => reply.rowCount === 1, error => { assert.equal(error.code, '23505'); return false; });
  const result = await read(inserted ? undefined : 'same scope and instance duplicate')
    .then(() => 'accepted', error => error.message);
  t.diagnostic('B15-DUPLICATE ' + JSON.stringify({ result, storedRows: model.snapshot().entitlements.length, duplicateWrite: inserted }));
  assert.match(result, /B15/);
  assert.deepEqual(model.snapshot(), before);
});

test('review condition ACL: UPDATE checks compound reads before matching rows and rolls back earlier writes', async t => {
  const { model, acl, web } = scene();
  const [sub] = model.snapshot().subscriptions;
  const args = ['ent_condition', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
  await web.query(entitlement, args);
  const before = model.snapshot();
  const connection = await web.connect();
  try {
    await connection.query('BEGIN');
    assert.equal((await connection.query(simpleUpsert, ['ent_prior', ...args.slice(1, 7), 2])).rowCount, 1);
    omitEntitlementSelect(acl, 'status');
    await assert.rejects(connection.query(`UPDATE workspace_product_entitlements SET updated_at = $1
      WHERE id = 'no matching id' AND (${hasSubscription} OR ${statusPending})`, [3]), { code: '42501' });
    await connection.query('ROLLBACK');
  } finally { connection.release(); }
  assert.deepEqual(model.snapshot(), before);
  assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 1]);
  t.diagnostic('PREDICATE ' + JSON.stringify({ label: 'UPDATE rollback', missing: 'status', code: '42501', deniedWrites: 0, commits: 0, rollbacks: 1 }));
});

for (const [name, clause, missing] of [
  ['COALESCE', " ON CONFLICT (workspace_id, product_id) DO UPDATE SET updated_at = COALESCE(excluded.updated_at, workspace_product_entitlements.created_at)", 'created_at'],
  ['CASE', conflict, 'status'],
  ['EXCLUDED in condition', " WHERE excluded.status = 'pending'", 'status'],
]) {
  test(`review condition ACL: ${name} reads require SELECT`, async t => {
    const { model, acl, web } = scene();
    const [sub] = model.snapshot().subscriptions;
    const args = ['ent_condition', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
    await web.query(entitlement, args);
    const before = model.snapshot();
    omitEntitlementSelect(acl, missing);
    const sql = clause.startsWith(' WHERE ') ? simpleUpsert + clause : entitlement + clause;
    await assert.rejects(web.query(sql, ['ent_conflict', ...args.slice(1), 1]), { code: '42501' });
    assert.deepEqual(model.snapshot(), before);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 0]);
    t.diagnostic('PREDICATE ' + JSON.stringify({ label: name, missing, code: '42501', deniedWrites: 0, commits: 0, rollbacks: 0 }));
  });
}

test('review condition ACL: precedence, NULL, quoted delimiters and unsupported suffixes', async t => {
  const { model, web } = scene();
  const [sub] = model.snapshot().subscriptions;
  const args = ['ent_condition', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
  await web.query(entitlement, args);
  for (const [where, count] of [
    [`${hasSubscription} OR ${noSubscription} AND status = 'ended'`, 1],
    [`(${hasSubscription} OR ${noSubscription}) AND status = 'ended'`, 0],
    ["app_instance_id = NULL OR status = 'ended'", 0],
    ["app_instance_id = NULL OR status = 'pending'", 1],
    ["app_instance_id IS NOT DISTINCT FROM NULL AND current_subscription_id IS DISTINCT FROM NULL", 1],
    ["status IN ('x AND y, OR z''s', NULL) OR status = 'pending'", 1],
    ["status IN ('x AND y, OR z''s', NULL) AND status = 'pending'", 0],
    ["status = 'AND OR , WHERE RETURNING' OR status = 'pending'", 1],
  ]) {
    const result = await web.query(simpleUpsert + ' WHERE ' + where + ' RETURNING id', args);
    assert.equal(result.rowCount, count, where);
    assert.deepEqual(result.rows, count ? [{ id: args[0] }] : []);
  }
  const before = model.snapshot();
  for (const bad of [
    `${hasSubscription} unrecognized`, `${hasSubscription} OR unsupported(status)`,
    `${hasSubscription} OR`, `${hasSubscription} WHERE status = 'pending'`,
  ]) await assert.rejects(web.query(simpleUpsert + ' WHERE ' + bad, args), /OFFLINE_PROTECTED_WRITE_UNMODELED/);
  assert.deepEqual(model.snapshot(), before);
  t.diagnostic('PREDICATE ' + JSON.stringify({ valid: 8, unmodeled: 4, deniedWrites: 0 }));
});

const scopeIndex = 'workspace_product_entitlements_workspace_product_unique';
const instanceIndex = 'workspace_product_entitlements_app_instance_unique';
const primaryIndex = 'workspace_product_entitlements_pkey';

test('review entitlement unique: physical indexes cover primary key, workspace/product, and non-null instance', async t => {
  const ddl = readFileSync(new URL('../db/postgres-schema.sql', import.meta.url), 'utf8');
  assert.match(ddl, /CREATE TABLE workspace_product_entitlements\s*\(\s*id text PRIMARY KEY/);
  assert.match(ddl, new RegExp(`CREATE UNIQUE INDEX ${scopeIndex}\\s+ON workspace_product_entitlements \\(workspace_id, product_id\\);`));
  assert.match(ddl, new RegExp(`CREATE UNIQUE INDEX ${instanceIndex}\\s+ON workspace_product_entitlements \\(app_instance_id\\);`));
  const model = fixture('ca-central-1', 'unique', 'test');
  const db = model.pool(webLogin);
  const row = (id, workspace, product, instance) => [id, workspace, product, null, instance, 'pending', 1, 1];
  const insert = (...parts) => db.query(entitlement, row(...parts));
  await insert('e1', 'wsp_1', 'prd_1', 'app_1');
  await insert('e2', 'wsp_2', 'prd_1', 'app_2');
  await insert('e3', 'wsp_1', 'prd_2', null);
  await insert('e4', 'wsp_2', 'prd_2', null);
  const before = model.snapshot();
  const rejected = [
    ['duplicate id', primaryIndex, () => insert('e1', 'wsp_3', 'prd_3', null)],
    ['same scope different instance', scopeIndex, () => insert('e5', 'wsp_1', 'prd_1', 'app_5')],
    ['same instance different scope', instanceIndex, () => insert('e5', 'wsp_3', 'prd_1', 'app_1')],
    ['UPDATE introduces duplicate scope', scopeIndex, () => db.query("UPDATE workspace_product_entitlements SET workspace_id = 'wsp_1' WHERE id = 'e2'")],
    ['UPDATE introduces duplicate instance', instanceIndex, () => db.query("UPDATE workspace_product_entitlements SET app_instance_id = 'app_1' WHERE id = 'e2'")],
    ['multi-row UPDATE conflicts within statement', instanceIndex, () => db.query("UPDATE workspace_product_entitlements SET app_instance_id = 'app_new' WHERE app_instance_id IS NULL")],
    ['UPSERT conflict update introduces duplicate instance', instanceIndex, () => db.query(entitlement +
      ' ON CONFLICT (workspace_id, product_id) DO UPDATE SET app_instance_id = excluded.app_instance_id', row('e5', 'wsp_1', 'prd_1', 'app_2'))],
    ['UPSERT no scope conflict cannot bypass the instance index', instanceIndex, () => db.query(simpleUpsert, row('e5', 'wsp_3', 'prd_1', 'app_2'))],
  ];
  for (const [label, constraint, run] of rejected) {
    await assert.rejects(run(), { code: '23505', constraint }, label);
    assert.deepEqual(model.snapshot(), before, label);
    t.diagnostic('ENTITLEMENT-UNIQUE ' + JSON.stringify({ label, code: '23505', constraint, deniedWrites: 0 }));
  }
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    assert.equal((await tx.query(entitlement, row('e5', 'wsp_3', 'prd_3', 'app_5'))).rowCount, 1);
    await assert.rejects(tx.query(entitlement, row('e6', 'wsp_4', 'prd_3', 'app_5')), { code: '23505', constraint: instanceIndex });
    await tx.query('ROLLBACK');
  } finally { tx.release(); }
  assert.deepEqual(model.snapshot(), before);
  assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 1]);
  const legal = await db.query(simpleUpsert + ' RETURNING id', [...row('e5', 'wsp_1', 'prd_1', 'app_1').slice(0, -1), 2]);
  assert.deepEqual(legal.rows, [{ id: 'e1' }]);
  assert.deepEqual(model.snapshot().entitlements.map(entry => [entry.id, entry.app_instance_id, entry.updated_at]),
    [['e1', 'app_1', 2], ['e2', 'app_2', 1], ['e3', null, 1], ['e4', null, 1]]);
  t.diagnostic('ENTITLEMENT-UNIQUE ' + JSON.stringify({ validRows: 4, nullInstances: 2, legalUpserts: legal.rowCount,
    failedTransactionConstraint: instanceIndex, deniedWrites: 0, commits: 0, rollbacks: 1 }));
});
for (const [op, columns] of [['INSERT', ['id']], ['UPDATE', ['current_subscription_id', 'app_instance_id', 'status', 'updated_at']],
  ['SELECT', ['app_instance_id', 'status']]]) for (const column of columns) for (const existing of [false, true]) {
  test(`review UPSERT: missing ${op} ${column} with ${existing ? 'a conflict' : 'no conflict'}`, async t => {
    const { model, acl, web } = scene();
    const [sub] = model.snapshot().subscriptions;
    const args = ['first_ent', sub.workspace_id, sub.product_id, sub.id, null, 'pending', 1, 1];
    if (existing) await web.query(entitlement, args);
    const before = model.snapshot();
    const grants = [...acl];
    for (let i = acl.length - 1; i >= 0; i--) {
      const grant = acl[i];
      if (grant.table !== entitlementTable || grant.grantee !== webLogin || grant.operation !== op) continue;
      if (grant.column === column) acl.splice(i, 1);
      else if (op === 'SELECT' && grant.column === '') acl.splice(i, 1, ...Object.keys({ id: 1, workspace_id: 1, product_id: 1,
        current_subscription_id: 1, app_instance_id: 1, status: 1, created_at: 1, updated_at: 1 })
        .filter(name => name !== column).map(name => ({ ...grant, column: name })));
    }
    assert.equal(effectivePrivilege(acl, webLogin, entitlementTable, op, column), false);
    const statement = entitlement + conflict;
    await assert.rejects(web.query(statement, ['ent_candidate', ...args.slice(1), 1]), { code: '42501' });
    assert.deepEqual(model.snapshot(), before);
    assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 0]);
    acl.splice(0, acl.length, ...grants);
    assert.equal((await web.query(statement, ['ent_candidate', ...args.slice(1), 1])).rowCount, 1);
    t.diagnostic(JSON.stringify({ missing: `${op} ${column}`, existing, sqlState: '42501', deniedWrites: 0, restoredWrites: 1, commits: 0, rollbacks: 0 }));
  });
}

test('review UPSERT: guard proposal before a legal conflict result and roll back later privilege denial', async () => {
  const { model, acl, web } = scene();
  const [local, foreign] = model.snapshot().subscriptions;
  const args = ['ent_first', local.workspace_id, local.product_id, local.id, null, 'pending', 1, 1];
  await web.query(entitlement, args);
  const before = model.snapshot();
  const override = ' ON CONFLICT (workspace_id, product_id) DO UPDATE SET current_subscription_id = $9 WHERE workspace_product_entitlements.status = \'pending\' RETURNING id';
  await assert.rejects(web.query(entitlement + override, ['wrong_proposal', ...args.slice(1, 3), foreign.id, ...args.slice(4), local.id]), { code: '42501' });
  await assert.rejects(web.query(entitlement + override, ['wrong_update', ...args.slice(1), foreign.id]), { code: '42501' });
  const allowed = await web.query(entitlement + override, ['same_scope', ...args.slice(1), local.id]);
  assert.deepEqual(allowed.rows, [{ id: 'ent_first' }]);
  acl.splice(acl.findIndex(row => row.table === entitlementTable && row.grantee === webLogin && row.operation === 'UPDATE' && row.column === 'current_subscription_id'), 1);
  const tx = await web.connect();
  try {
    await tx.query('BEGIN');
    assert.equal((await tx.query("UPDATE workspace_product_entitlements SET status = 'suspended' WHERE id = $1", ['ent_first'])).rowCount, 1);
    await assert.rejects(tx.query(entitlement + override, ['transaction_upsert', ...args.slice(1), local.id]), { code: '42501' });
    await tx.query('ROLLBACK');
  } finally { tx.release(); }
  assert.deepEqual(model.snapshot(), before);
  assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 1]);
});

test('review guards: workspace member and instance binding on INSERT and UPDATE', async t => {
  const { model, web, acl } = scene({ administration: { workspaces: [{ id: 'wsp_audit', owner_id: 'usr_owner' }] } });
  const member = 'INSERT INTO workspace_members (id,workspace_id,user_id,role,joined_at) VALUES ($1,$2,$3,$4,$5)';
  assert.equal((await web.query(member, ['member_valid', 'wsp_audit', 'usr_owner', 'owner', 1])).rowCount, 1);
  await assert.rejects(web.query(member, ['member_invalid', 'wsp_audit', 'usr_other', 'owner', 1]), { code: '42501' });
  const membership = "UPDATE workspace_members SET user_id = 'usr_other' WHERE id = $1";
  await assert.rejects(web.query(membership, ['member_valid']), { code: '42501' });
  acl.push({ table: 'workspace_members', column: 'user_id', operation: 'UPDATE', grantee: webLogin, grantor: 'techlongadmin' });
  try { await assert.rejects(web.query(membership, ['member_valid']), { code: '42501' }); }
  finally { acl.pop(); }
  assert.equal(model.snapshot().administration.workspace_members[0].user_id, 'usr_owner');
  const instance = 'INSERT INTO app_instances (id,workspace_id,product_id,status) VALUES ($1,$2,$3,$4)';
  assert.equal((await web.query(instance, ['app_valid', 'wsp_audit', 'prd_fixture', 'pending'])).rowCount, 1);
  await assert.rejects(web.query(instance, ['app_invalid', 'wsp_audit', 'prd_fixture', 'active']), { code: '42501' });
  assert.equal((await web.query("UPDATE app_instances SET status = 'suspended' WHERE id = $1", ['app_valid'])).rowCount, 1);
  await assert.rejects(web.query("UPDATE app_instances SET status = 'active' WHERE id = $1", ['app_valid']), { code: '42501' });
  assert.deepEqual(model.snapshot().instances.map(row => [row.id, row.status]), [['app_valid', 'suspended']]);
  assert.deepEqual([model.counters.commits, model.counters.rollbacks], [0, 0]);
  t.diagnostic('Members INSERT=1 UPDATE=0, instances INSERT=1 UPDATE=1; unauthorized writes=0; explicit transactions=0');
  for (const [table, inserts, updates, rejected] of [['workspace_members', 1, 0, 3], ['app_instances', 1, 1, 2]]) {
    t.diagnostic(JSON.stringify({ table, legalInserts: inserts, legalUpdates: updates, rejected, deniedWrites: 0,
      transactionCommits: model.counters.commits, rollbacks: model.counters.rollbacks }));
  }
});

test('review protected SQL: unsupported expressions fail before mutating rows', async () => {
  const { model, web } = scene();
  const before = model.snapshot();
  await assert.rejects(web.query("INSERT INTO payment_records (id,status) VALUES ($1,upper('paid'))", ['not_inserted']), /OFFLINE_PROTECTED_WRITE_UNMODELED/);
  await assert.rejects(web.query("UPDATE payment_records SET status = upper('paid') WHERE id = $1", ['absent']), /OFFLINE_PROTECTED_WRITE_UNMODELED/);
  assert.deepEqual(model.snapshot(), before);
  const literal = "literal  with a comma, and a quote's";
  assert.equal((await web.query("INSERT INTO payment_records (id,workspace_id,status,note) VALUES ($1,$2,'pending','literal  with a comma, and a quote''s')",
    ['literal_row', 'wsp_audit'])).rowCount, 1);
  assert.equal(model.snapshot().payments[0].note, literal);
});
