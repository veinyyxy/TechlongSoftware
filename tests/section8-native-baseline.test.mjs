import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { rootCertificates } from "node:tls";
import { sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { createTenantPostgresAdapter } from "../ops/platform-hosting-v1/first-open-tenant-postgres.mjs";
import { createSection8BaselineSql, prepareSection8NativeBaseline } from "./fixtures/section8-native-baseline.mjs";

const archivePath = process.env.TEST_SECTION8_BASELINE_ARCHIVE;
const manifestPath = process.env.TEST_SECTION8_BASELINE_MANIFEST;
const pgRestorePath = process.env.TEST_SECTION8_PG_RESTORE;
const catalogPath = process.env.TEST_SECTION8_BASELINE_CATALOG;
const inputs = [archivePath, manifestPath, pgRestorePath];

test("fixed tenant baseline compiles and enters the production SQL transaction", { skip: !inputs.some(Boolean) }, async t => {
  assert.ok(inputs.every(Boolean), "provide the complete local archive, manifest and pg_restore input");
  const tempDirectory = await realpath(tmpdir());
  const parent = await mkdtemp(join(tempDirectory, "section8-native-baseline-"));
  assert.equal(dirname(parent), tempDirectory);
  t.after(() => rm(parent, { recursive: true, force: true }));
  const baseline = await prepareSection8NativeBaseline({
    archivePath, manifestPath, pgRestorePath, catalogPath, workspace: join(parent, "compile"),
  });
  assert.equal(baseline.tables.length, 73);
  assert.equal(baseline.restoreSqlSha256, "db6508986edd25344fcd8fc5763ccc33e2eea01b4659fb4771660f998640bbda");
  assert.equal(baseline.verificationSqlSha256, "c676d7d47fe45f50c6c1ccecb0eefdae4b3eb9397ffdf62d8ef89b7a55043303");
  const stableIdentityHash = "1".repeat(64);
  const { database, managementRole, inspectorRole, applicationRole, ownershipMarker } = sharedRdsTenantNames(stableIdentityHash);
  const rds = { identifier: "fixture-control", host: "fixture-control.hash22.ca-central-1.rds.amazonaws.com", resourceId: "db-FIXTURECONTROL" };
  const environment = { account: "111111111111", region: "ca-central-1", rds };
  const target = {
    kind: "rds", engine: "postgres", host: rds.host, dbInstanceIdentifier: rds.identifier, dbiResourceId: rds.resourceId, port: 5432,
    database, username: managementRole, owner: managementRole, databaseOid: "16384", ownershipMarker, isolatedEmpty: true,
  };
  const sql = createSection8BaselineSql({ target, baseline, stableIdentityHash });
  const makeAdapter = (username, createClient = sql.createClient) => createTenantPostgresAdapter({
    target: { ...target, username }, environment, ca: rootCertificates[0], createClient,
    databaseUrl: `postgresql://${username}:synthetic-only@${target.host}:${target.port}/${database}?sslmode=verify-full`,
  });
  const adapter = makeAdapter(managementRole);
  const initialization = { ...baseline, workspace: join(parent, "restore") };
  const before = await adapter.inspectEmpty(initialization);
  assert.equal(before.eligibleEmpty, true);

  if (!baseline.catalogIdentity) {
    await assert.rejects(adapter.initialize(initialization), { code: "TENANT_BASELINE_CATALOG_INVALID" });
    assert.deepEqual(sql.receipt(), {
      connections: 2, readOnlyTransactions: 1, writeTransactions: 1, restoreStatements: 1, verificationStatements: 1,
      catalogQueries: 1, catalogRows: 0, commits: 0, writeRollbacks: 1, independentMigrationReads: 0,
      committedRestore: false, committedMigrations: 0, committedMarker: "reserved",
    });
    t.diagnostic("Production restore and verification SQL reached the transaction double. The uncaptured catalog response stopped it and rolled it back.");
    return;
  }

  const initialized = await adapter.initialize(initialization);
  assert.equal(initialized.archiveSha256, baseline.archiveSha256);
  const inspected = await makeAdapter(inspectorRole).inspectFirstOpen({
    applicationRole, baselineDigest: baseline.archiveSha256, backendDirectory: baseline.backendDirectory,
  });
  assert.deepEqual(inspected, { name: database, roleName: applicationRole, ownershipMarker, baselineDigest: baseline.archiveSha256 });
  assert.deepEqual(sql.receipt(), {
    connections: 4, readOnlyTransactions: 3, writeTransactions: 1, restoreStatements: 1, verificationStatements: 1,
    catalogQueries: 1, catalogRows: 1, commits: 1, writeRollbacks: 0, independentMigrationReads: 1,
    committedRestore: true, committedMigrations: 2, committedMarker: "verified",
  });
  t.diagnostic(JSON.stringify(sql.receipt()));
  t.diagnostic("The SQL double replayed authenticated historical facts under the verified tenant owner. The adapter committed once and read the same marker on a fresh connection.");

  for (const [name, owner] of [["historical alias", "cell_admin"], ["another tenant", "tenant_abcdef1234567890_owner"]]) {
    const rejected = createSection8BaselineSql({ target, baseline, stableIdentityHash, catalogOwnerDrift: owner });
    const changedOwner = makeAdapter(managementRole, rejected.createClient);
    await assert.rejects(changedOwner.initialize({ ...initialization, workspace: join(parent, `drift-${owner}`) }),
      { code: "TENANT_POSTGRES_BASELINE_CATALOG" }, `reject catalog drift from ${name}`);
    assert.deepEqual(rejected.receipt(), {
      connections: 1, readOnlyTransactions: 0, writeTransactions: 1, restoreStatements: 1, verificationStatements: 1,
      catalogQueries: 1, catalogRows: 1, commits: 0, writeRollbacks: 1, independentMigrationReads: 0,
      committedRestore: false, committedMigrations: 0, committedMarker: "reserved",
    });
    t.diagnostic(`Rejected catalog owner drift from ${name} and rolled back without a commit.`);
  }
});
