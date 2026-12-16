import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { rootCertificates } from "node:tls";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { loadFirstOpenTenantPostgresPrograms } from "../ops/platform-hosting-v1/first-open-backend.mjs";
import {
  createTenantPostgresAdapter,
  tenantRdsApplicationConfiguration,
} from "../ops/platform-hosting-v1/first-open-tenant-postgres.mjs";

const backendDirectory = fileURLToPath(new URL("../ops/platform-hosting-v1/first-open-backend/", import.meta.url));
const existing = {
  kind: "local", host: "localhost", port: 5432, database: "fixture_tenant", username: "fixture_role", owner: "fixture_owner",
};
const ownershipMarker = `tl_owner_${"b".repeat(32)}_g1`;
const metadata = JSON.stringify({ schemaVersion: 1, kind: "techlong_tenant_database", ownershipMarker, marker: { ownershipMarker } });
const occupied = { objects: "2", closed_public_schema: "1" };

function fixture(target, options = {}) {
  const calls = [];
  const configs = [];
  const createClient = config => {
    configs.push(config);
    const client = new EventEmitter();
    let readOnly;
    return Object.assign(client, {
      async connect() { calls.push("connect"); },
      async end() { calls.push("end"); },
      async query(text, values) {
        calls.push(values ? [text, values] : text);
        if (text.startsWith("BEGIN")) readOnly = text === "BEGIN READ ONLY";
        if (text.includes('AS "otherTenantConnect"')) return { rows: options.sharedIsolation ?? [] };
        if (text.includes('AS "applicationRoleVerified"')) return { rows: options.inspectionRows ?? [] };
        if (text.includes("FROM pg_catalog.pg_database")) return { rows: [{
          database: target.database, username: target.username, effectiveUsername: target.username, owner: target.owner,
          serverVersionNum: 150003, serverVersion: "15.3", databaseOid: "16384", databaseComment: metadata,
          serverAddress: "127.0.0.1", port: target.port, tls: Boolean(config.ssl), inRecovery: false, readOnly: readOnly ? "on" : "off",
          ...options.observed,
        }] };
        if (text.includes("AS locked")) return { rows: [{ locked: true }] };
        if (text.includes("closed_public_schema")) return { rows: [options.empty ?? occupied] };
        if (text.includes('FROM "fixture"."orders"')) return { rows: [{ state: "synthetic" }] };
        return { rows: [] };
      },
    });
  };
  return { createClient, calls, configs };
}

test("existing local target validates its actual owner and reads one isolated sample without writing", async () => {
  const { createClient, calls, configs } = fixture(existing);
  const adapter = createTenantPostgresAdapter({ target: existing, localPassword: "fixture", createClient });
  const { identity, sample } = await adapter.readSample({
    schema: "fixture", table: "orders", keyColumn: "id", key: "synthetic-order", columns: ["state"],
  });
  assert.deepEqual(identity, {
    database: existing.database, owner: existing.owner, username: existing.username, databaseOid: "16384",
    serverVersionNum: 150003, serverVersion: "15.3", tls: false,
  });
  assert.deepEqual(sample, { state: "synthetic" });
  assert.equal(configs[0].host, existing.host);
  assert.equal(configs[0].ssl, false);
  assert.equal(calls[1], "BEGIN READ ONLY");
  assert.deepEqual(calls[4][1], ["synthetic-order"]);
  assert.deepEqual(calls.slice(-2), ["ROLLBACK", "end"]);
});

test("wrong tenant ownership is rejected before a sample read", async () => {
  const { createClient, calls } = fixture(existing, { observed: { owner: "other_owner" } });
  const adapter = createTenantPostgresAdapter({ target: existing, localPassword: "fixture", createClient });
  await assert.rejects(adapter.readSample({
    schema: "fixture", table: "orders", keyColumn: "id", key: "synthetic-order", columns: ["state"],
  }), { code: "TENANT_POSTGRES_OWNERSHIP" });
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.slice(-2), ["ROLLBACK", "end"]);
});

test("pinned emptiness check observes existing objects read-only and refuses initialization of an occupied target", async () => {
  const local = { ...existing, owner: existing.username, databaseOid: "16384", ownershipMarker, isolatedEmpty: true };
  const { createClient, calls } = fixture(local, { observed: { serverVersionNum: 160014, serverVersion: "16.14" } });
  const adapter = createTenantPostgresAdapter({ target: local, localPassword: "fixture", createClient });
  const inspected = await adapter.inspectEmpty({ backendDirectory });
  assert.equal(inspected.eligibleEmpty, false);
  assert.equal(calls[1], "BEGIN READ ONLY");
  const programs = await loadFirstOpenTenantPostgresPrograms(backendDirectory);
  const pins = programs.BASELINE_CATALOG_PINS;
  assert.deepEqual(programs.loadSaasPrograms().map(({ name }) => name), ["saas_control.sql", "theme_config.sql"]);
  await assert.rejects(adapter.initialize({ backendDirectory, archiveSha256: pins.archiveSha256, manifestSha256: pins.manifestSha256 }),
    { code: "TENANT_POSTGRES_NOT_EMPTY" });
  assert.equal(calls.filter(call => call === "ROLLBACK").length, 2);
  assert.ok(!calls.includes("COMMIT"));
  assert.ok(calls.every(call => typeof call !== "string" || !/^CREATE|^DROP|^ALTER/.test(call)));
});

test("standard RDS branch pins the instance, hostname, role, database, CA, marker and PG16.14", async () => {
  const rds = {
    ...existing, kind: "rds", engine: "postgres", host: "tenant-fixture.abcdef.ca-central-1.rds.amazonaws.com",
    dbInstanceIdentifier: "tenant-fixture", databaseOid: "16384", ownershipMarker,
  };
  const url = `postgresql://${rds.username}:fixture@${rds.host}:5432/${rds.database}?sslmode=verify-full`;
  const configuration = tenantRdsApplicationConfiguration({ target: rds,
    runtimeSecretArn: "arn:aws:secretsmanager:ca-central-1:123456789012:secret:fixture-ab1234",
    versionId: "a".repeat(36) });
  configuration.validateDatabaseUrl(url);
  assert.equal(configuration.environment.PG_DATABASE_PROFILE, "full_password");
  assert.equal(configuration.environment.PGSSLMODE, "verify-full");
  assert.match(configuration.secret.valueFrom, /database_url::a{36}$/);
  const { createClient, configs } = fixture(rds, { observed: { serverVersionNum: 160014, serverVersion: "16.14" } });
  const ca = rootCertificates[0];
  const adapter = createTenantPostgresAdapter({ target: rds, databaseUrl: url, ca, createClient });
  assert.equal((await adapter.inspect()).tls, true);
  assert.equal(configs[0].host, rds.host);
  assert.equal(configs[0].ssl.ca, ca);
  assert.equal(configs[0].ssl.rejectUnauthorized, true);
  assert.equal(configs[0].ssl.servername, rds.host);
  assert.throws(() => configuration.validateDatabaseUrl(url.replace(rds.database, "foreign_db")), { code: "TENANT_POSTGRES_CREDENTIAL_TARGET" });
  assert.throws(() => createTenantPostgresAdapter({ target: { ...rds, engine: "aurora-postgresql" }, databaseUrl: url, ca, createClient }),
    { code: "TENANT_POSTGRES_TARGET" });
  assert.throws(() => createTenantPostgresAdapter({ target: rds, databaseUrl: url + "&host=other", ca, createClient }),
    { code: "TENANT_POSTGRES_CREDENTIAL_TARGET" });
  const wrongVersion = fixture(rds, { observed: { serverVersionNum: 170009 } });
  await assert.rejects(createTenantPostgresAdapter({ target: rds, databaseUrl: url, ca, createClient: wrongVersion.createClient }).inspect(),
    { code: "TENANT_POSTGRES_RDS_SESSION" });
});

const stableIdentityHash = "55".repeat(32);
const sharedNames = sharedRdsTenantNames(stableIdentityHash);
const sharedTarget = {
  kind: "rds", engine: "postgres", host: `${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}.abcdef.ca-central-1.rds.amazonaws.com`,
  dbInstanceIdentifier: FIRST_OPEN_SHARED_RDS_INSTANCE_ID, port: 5432, database: sharedNames.database,
  username: sharedNames.managementRole, owner: sharedNames.managementRole, databaseOid: "16384",
  ownershipMarker: sharedNames.ownershipMarker, isolatedEmpty: true,
};
const sharedUrl = target => `postgresql://${target.username}:fixture@${target.host}:5432/${target.database}?sslmode=verify-full`;
const sharedDatabaseComment = (kind = "techlong_tenant_database", lifecycleState = "reserved", baselineDigest) => JSON.stringify({
  schemaVersion: 1, kind, ownershipMarker: sharedNames.ownershipMarker, marker: { resourceGeneration: 1, stableIdentityHash,
    ownershipMarker: sharedNames.ownershipMarker, lifecycleState, baselineDigest, migrationContract: "speedfeast-saas-control-v1" },
});
function sharedFixture(target = sharedTarget, updated = {}) {
  const { observed, ...extra } = updated;
  const connectedRoles = [sharedNames.managementRole, sharedNames.applicationRole, sharedNames.inspectorRole];
  return fixture(target, { sharedIsolation: connectedRoles.map(username => ({ username, isolatedLogin: true,
    tenantConnect: true, controlConnect: false, otherTenantConnect: false })), ...extra,
  observed: { serverVersionNum: 160014, serverVersion: "16.14", databaseComment: sharedDatabaseComment(),
    serverAddress: "10.8.1.44", ...observed } });
}
const createSharedAdapter = (target, result, databaseUrl = sharedUrl(target)) => createTenantPostgresAdapter({
  target, databaseUrl, ca: rootCertificates[0], createClient: result.createClient,
});

test("same shared hostname cannot bind the control database, another tenant, or another login", () => {
  const result = sharedFixture();
  for (const candidate of [{ ...sharedTarget, database: "techlong_control" },
    { ...sharedTarget, database: "tenant_deadbeefcafebabe_db" }, { ...sharedTarget, username: "techlongadmin" },
    { ...sharedTarget, owner: "tenant_deadbeefcafebabe_owner" }]) {
    assert.throws(() => createSharedAdapter(candidate, result), { code: "TENANT_POSTGRES_SHARED_TARGET" });
  }
  for (const url of [sharedUrl(sharedTarget).replace(sharedTarget.database, "techlong_control"),
    sharedUrl(sharedTarget).replace(sharedTarget.username, "techlong_saas_first_open_writer"),
    sharedUrl(sharedTarget).replace("?sslmode=verify-full", "")]) {
    assert.throws(() => createSharedAdapter(sharedTarget, result, url), { code: "TENANT_POSTGRES_CREDENTIAL_TARGET" });
  }
  assert.equal(result.calls.length, 0);
  assert.equal(result.configs.length, 0);
});

test("shared role catalog requires connection to the exact tenant and denies the control and other tenant databases", async () => {
  const target = { ...sharedTarget, username: sharedNames.applicationRole };
  const valid = sharedFixture(target);
  assert.equal((await createSharedAdapter(target, valid).inspect()).username, sharedNames.applicationRole);
  assert.equal(valid.configs.length, 1);
  assert.equal(valid.configs[0].database, sharedNames.database);
  assert.equal(valid.configs[0].ssl.servername, sharedTarget.host);
  const isolation = valid.calls.find(call => Array.isArray(call) && call[0].includes('AS "otherTenantConnect"'));
  assert.deepEqual(isolation[1], [[sharedNames.managementRole, sharedNames.applicationRole, sharedNames.inspectorRole], "techlong_control"]);
  assert.match(isolation[0], /has_database_privilege\(r\.oid, c\.oid, 'CONNECT'\)/);
  for (const drift of [{ controlConnect: true }, { otherTenantConnect: true }, { isolatedLogin: false }, { tenantConnect: false }]) {
    const sharedIsolation = isolation[1][0].map(username => ({ username, isolatedLogin: true, tenantConnect: true,
      controlConnect: false, otherTenantConnect: false, ...(username === sharedNames.applicationRole ? drift : {}) }));
    const rejected = sharedFixture(target, { sharedIsolation });
    await assert.rejects(createSharedAdapter(target, rejected).inspect(), { code: "TENANT_POSTGRES_SHARED_ISOLATION" });
    assert.deepEqual(rejected.calls.slice(-2), ["ROLLBACK", "end"]);
  }
});

test("a second RDS environment enforces the same cross-database isolation before restore", async () => {
  const target = { ...sharedTarget, host: "stage-control.hash22.eu-west-1.rds.amazonaws.com",
    dbInstanceIdentifier: "stage-control", dbiResourceId: "db-STAGECONTROL74" };
  const environment = { account: "112233445566", region: "eu-west-1",
    rds: { identifier: target.dbInstanceIdentifier, host: target.host, resourceId: target.dbiResourceId } };
  const sharedIsolation = [sharedNames.managementRole, sharedNames.applicationRole, sharedNames.inspectorRole].map(username =>
    ({ username, isolatedLogin: true, tenantConnect: true, controlConnect: username === sharedNames.applicationRole, otherTenantConnect: false }));
  const result = sharedFixture(target, { sharedIsolation });
  const adapter = createTenantPostgresAdapter({ target, environment, databaseUrl: sharedUrl(target),
    ca: rootCertificates[0], createClient: result.createClient });
  await assert.rejects(adapter.inspect(), { code: "TENANT_POSTGRES_SHARED_ISOLATION" });
  assert.deepEqual(result.calls.slice(-2), ["ROLLBACK", "end"]);
  for (const bad of [{ ...target, database: "techlong_control" }, { ...target, dbiResourceId: "db-FOREIGN6789" }]) {
    assert.throws(() => createTenantPostgresAdapter({ target: bad, environment, databaseUrl: sharedUrl(bad),
      ca: rootCertificates[0], createClient: result.createClient }), { code: "TENANT_POSTGRES_SHARED_TARGET" });
  }
  const arn = "arn:aws:secretsmanager:eu-west-1:112233445566:secret:techlong/stage/tenant/demo/runtime/g1-abcdef";
  assert.throws(() => tenantRdsApplicationConfiguration({ target, environment,
    runtimeSecretArn: arn.replace(environment.account, "998877665544"), versionId: "a".repeat(32) }),
  { code: "TENANT_POSTGRES_APPLICATION_BINDING" });
  assert.equal(result.configs.length, 1);
});

test("shared first-open rejects occupied, wrong owner, public RDS, or mismatched marker before any restore", async () => {
  const { BASELINE_CATALOG_PINS: pins } = await loadFirstOpenTenantPostgresPrograms(backendDirectory);
  for (const [observed, code] of [[{}, "TENANT_POSTGRES_NOT_EMPTY"],
    [{ owner: sharedNames.applicationRole }, "TENANT_POSTGRES_OWNERSHIP"],
    [{ serverAddress: "198.51.100.1" }, "TENANT_POSTGRES_SHARED_OWNERSHIP"],
    [{ databaseComment: sharedDatabaseComment().replace(stableIdentityHash, "99".repeat(32)) }, "TENANT_POSTGRES_SHARED_OWNERSHIP"],
    [{ databaseComment: sharedDatabaseComment("techlong_tenant_database", "verified") }, "TENANT_POSTGRES_INITIALIZATION_SCOPE"]]) {
    const result = sharedFixture(sharedTarget, { observed });
    await assert.rejects(createSharedAdapter(sharedTarget, result).initialize({ backendDirectory,
      archiveSha256: pins.archiveSha256, manifestSha256: pins.manifestSha256 }), { code });
    assert.ok(result.calls.every(call => typeof call !== "string" || !/^CREATE|^DROP|^ALTER|^GRANT/.test(call)));
    assert.deepEqual(result.calls.slice(-2), ["ROLLBACK", "end"]);
  }
});

test("shared Inspector can observe the exact independently named application login with a narrow read-only query", async () => {
  const { BASELINE_CATALOG_PINS: pins } = await loadFirstOpenTenantPostgresPrograms(backendDirectory);
  const target = { ...sharedTarget, username: sharedNames.inspectorRole };
  const verifiedDatabase = sharedDatabaseComment("techlong_tenant_database", "verified", pins.archiveSha256);
  const valid = sharedFixture(target, { observed: { databaseComment: verifiedDatabase }, inspectionRows: [{
    databaseComment: verifiedDatabase, roleComment: sharedDatabaseComment("techlong_tenant_role"),
    address: "10.8.1.44", applicationRoleVerified: true, saasMigrated: true,
  }] });
  const inspect = { applicationRole: sharedNames.applicationRole, baselineDigest: pins.archiveSha256, backendDirectory };
  assert.deepEqual(await createSharedAdapter(target, valid).inspectFirstOpen(inspect), {
    name: sharedNames.database, roleName: sharedNames.applicationRole, ownershipMarker: sharedNames.ownershipMarker,
    baselineDigest: pins.archiveSha256,
  });
  assert.equal(valid.calls[1], "BEGIN READ ONLY");
  await assert.rejects(createSharedAdapter(target, valid).inspectFirstOpen({ ...inspect, applicationRole: "other_role" }),
    { code: "TENANT_POSTGRES_INSPECTION_SCOPE" });
  assert.equal(valid.configs.length, 1);
});
