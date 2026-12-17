import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FIRST_OPEN_BASELINE_OBJECTS } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE, sharedRdsTenantNames } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { loadFirstOpenTenantPostgresPrograms } from "../../ops/platform-hosting-v1/first-open-backend.mjs";

const defaultBackendDirectory = fileURLToPath(new URL("../../ops/platform-hosting-v1/first-open-backend", import.meta.url));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const rows = (...data) => ({ rowCount: data.length, rows: data });

export async function prepareSection8NativeBaseline({
  archivePath, manifestPath, pgRestorePath, workspace, catalogPath, backendDirectory = defaultBackendDirectory,
}) {
  const programs = await loadFirstOpenTenantPostgresPrograms(backendDirectory);
  const load = createRequire(join(backendDirectory, "package.json"));
  const { CATALOG_SQL } = load("./services/saas/tenant_baseline_catalog.js");
  const { archive, manifest } = FIRST_OPEN_BASELINE_OBJECTS;
  const [archiveBytes, manifestBytes] = await Promise.all([readFile(archivePath), readFile(manifestPath)]);
  assert.deepEqual([archiveBytes.length, sha256(archiveBytes)], [archive.bytes, archive.sha256]);
  assert.deepEqual([manifestBytes.length, sha256(manifestBytes)], [manifest.bytes, manifest.sha256]);
  const source = {
    archiveBytes, manifestBytes, archiveSha256: archive.sha256, manifestSha256: manifest.sha256, pgRestorePath, backendDirectory,
  };
  const compiled = await programs.compileTenantBaselineProgram({ ...source, workspace });
  let catalogIdentity;
  if (catalogPath) {
    const raw = await readFile(catalogPath);
    assert.ok(raw.length <= 4_000_000, "catalog projection input is bounded");
    catalogIdentity = JSON.parse(raw.toString("utf8"));
    const actual = await programs.baselineCatalogIdentity({
      async query(sql) {
        if (sql === "SET LOCAL search_path = pg_catalog") return rows();
        assert.equal(sql, CATALOG_SQL);
        return rows({ identity: catalogIdentity });
      },
    });
    assert.equal(actual, programs.BASELINE_CATALOG_PINS.catalogSha256, "catalog projection must match the existing production pin");
  }
  return {
    ...source, catalogIdentity, catalogSql: CATALOG_SQL, emptySql: programs.EMPTY_SQL,
    restoreSqlSha256: compiled.restoreSqlSha256, verificationSqlSha256: compiled.verificationSqlSha256,
    tables: compiled.tables, migrations: programs.loadSaasPrograms().map(({ sql }) => sha256(sql)),
  };
}

// Model the PostgreSQL wire boundary only. The production adapter owns all
// validation, phase selection, commits and independent connection decisions.
export function createSection8BaselineSql({ target, baseline, stableIdentityHash, catalogOwnerDrift = "" }) {
  const roles = sharedRdsTenantNames(stableIdentityHash);
  assert.equal(target.ownershipMarker, roles.ownershipMarker);
  assert.equal(target.database, roles.database);
  assert.equal(target.owner, roles.managementRole);
  const marker = {
    ownershipMarker: target.ownershipMarker, stableIdentityHash, resourceGeneration: 1, lifecycleState: "reserved",
  };
  const metadata = { schemaVersion: 1, kind: "techlong_tenant_database", ownershipMarker: target.ownershipMarker, marker };
  let committed = { restoreApplied: false, verified: false, migrations: 0, grants: 0, comment: JSON.stringify(metadata) };
  let writeOpen = false;
  const evidence = {
    connections: 0, readOnlyTransactions: 0, writeTransactions: 0, restoreStatements: 0, verificationStatements: 0,
    catalogQueries: 0, catalogRows: 0, commits: 0, writeRollbacks: 0, independentMigrationReads: 0,
  };
  const grantedRoles = [roles.managementRole, roles.applicationRole, roles.inspectorRole];
  const databaseChecks = [
    "REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC",
    `GRANT USAGE ON SCHEMA public TO "${roles.applicationRole}", "${roles.inspectorRole}"`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${baseline.tables.map(name => `public."${name}"`).join(", ")} TO "${roles.applicationRole}"`,
    `GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO "${roles.applicationRole}"`,
    `GRANT SELECT (singleton_key) ON TABLE public.saas_instances TO "${roles.inspectorRole}"`,
  ];
  function observedCatalog() {
    const catalog = structuredClone(baseline.catalogIdentity);
    for (const key of ["schemas", "relations", "functions", "extensions", "types", "eventTriggers"]) {
      for (const object of catalog[key]) {
        if (object.owner === "cell_admin") object.owner = target.owner;
        if (!Array.isArray(object.acl)) continue;
        for (const acl of object.acl) {
          if (acl.grantee === "cell_admin") acl.grantee = target.owner;
          if (acl.grantor === "cell_admin") acl.grantor = target.owner;
        }
      }
    }
    if (catalogOwnerDrift) {
      const relation = catalog.relations.find(entry => entry.schema === "public" && entry.name === "saas_instances");
      assert.equal(relation.owner, target.owner);
      relation.owner = catalogOwnerDrift;
    }
    return catalog;
  }

  function createClient(config) {
    const { database, host, port, user, ssl } = config;
    assert.deepEqual([database, host, port, ssl?.servername, ssl?.rejectUnauthorized],
      [target.database, target.host, target.port, target.host, true], "exact target and TLS settings");
    assert.ok(grantedRoles.includes(user), "only a bound role can access the test SQL boundary");
    const client = new EventEmitter();
    let connected = false;
    let tx;
    return Object.assign(client, {
      async connect() {
        assert.equal(connected, false);
        connected = true;
        evidence.connections++;
      },
      async end() {
        assert.equal(connected, true);
        assert.equal(tx, undefined, "the adapter must finish its transaction before disconnecting");
        connected = false;
      },
      async query(sql, values) {
        assert.equal(connected, true);
        if (sql === "BEGIN" || sql === "BEGIN READ ONLY") {
          assert.equal(tx, undefined);
          const readOnly = sql === "BEGIN READ ONLY";
          if (readOnly) evidence.readOnlyTransactions++;
          else {
            assert.equal(user, roles.managementRole);
            assert.equal(writeOpen, false);
            writeOpen = true;
            evidence.writeTransactions++;
          }
          tx = { ...committed, readOnly };
          return rows();
        }
        assert.ok(tx, "tenant SQL must run in a transaction");
        if (sql === "ROLLBACK") {
          if (!tx.readOnly) {
            assert.ok(writeOpen);
            writeOpen = false;
            evidence.writeRollbacks++;
          }
          tx = undefined;
          return rows();
        }
        if (sql === "COMMIT") {
          assert.ok(writeOpen && !tx.readOnly && tx.restoreApplied && tx.verified);
          assert.equal(tx.migrations, baseline.migrations.length);
          assert.equal(tx.grants, databaseChecks.length);
          assert.equal(JSON.parse(tx.comment).marker.lifecycleState, "verified");
          committed = {
            restoreApplied: tx.restoreApplied, verified: tx.verified, migrations: tx.migrations, grants: tx.grants, comment: tx.comment,
          };
          tx = undefined;
          writeOpen = false;
          evidence.commits++;
          return rows();
        }
        if (sql === "SET LOCAL search_path = pg_catalog" || sql === "SET LOCAL search_path = pg_catalog, public") return rows();
        if (sql.includes('AS "effectiveUsername"') && sql.includes('AS "databaseComment"')) {
          return rows({
            database, username: user, effectiveUsername: user, owner: target.owner, port, databaseOid: target.databaseOid,
            databaseComment: tx.comment, serverVersionNum: 160014, serverVersion: "16.14", tls: true, inRecovery: false,
            readOnly: tx.readOnly ? "on" : "off", serverAddress: "10.8.1.44",
          });
        }
        if (sql.includes('AS "otherTenantConnect"')) {
          assert.deepEqual(values, [grantedRoles, FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE]);
          return rows(...grantedRoles.map(username => ({
            username, isolatedLogin: true, tenantConnect: true, controlConnect: false, otherTenantConnect: false,
          })));
        }
        if (sql === baseline.emptySql) return rows({ objects: tx.restoreApplied ? "73" : "0", closed_public_schema: "1" });
        if (sql.includes("pg_try_advisory_xact_lock")) {
          assert.equal(tx.readOnly, false);
          assert.deepEqual(values, [`${target.ownershipMarker}:${target.databaseOid}`]);
          return rows({ locked: true });
        }
        if (sql === baseline.catalogSql) {
          assert.ok(!tx.readOnly && tx.verified && tx.migrations === 0);
          evidence.catalogQueries++;
          if (!baseline.catalogIdentity) return rows();
          evidence.catalogRows++;
          return rows({ identity: observedCatalog() });
        }
        if (sql.includes(' AS "initialInstances"')) {
          assert.equal(tx.migrations, baseline.migrations.length);
          if (tx.readOnly) {
            assert.equal(evidence.commits, 1);
            evidence.independentMigrationReads++;
          }
          return rows({ initialInstances: "1", instances: "1", entitlements: "8" });
        }
        if (sql.includes('AS "applicationRoleVerified"')) {
          assert.deepEqual(values, [roles.applicationRole]);
          assert.ok(tx.readOnly && tx.restoreApplied && tx.verified && tx.grants === databaseChecks.length);
          const roleComment = JSON.stringify({ ...metadata, kind: "techlong_tenant_role" });
          return rows({ applicationRoleVerified: true, saasMigrated: true, address: "10.8.1.44", databaseComment: tx.comment, roleComment });
        }
        assert.equal(tx.readOnly, false);
        const digest = sha256(sql);
        if (digest === baseline.restoreSqlSha256) {
          assert.equal(tx.restoreApplied, false);
          tx.restoreApplied = true;
          evidence.restoreStatements++;
        } else if (digest === baseline.verificationSqlSha256) {
          assert.ok(tx.restoreApplied && !tx.verified);
          tx.verified = true;
          evidence.verificationStatements++;
        } else if (digest === baseline.migrations[tx.migrations]) {
          assert.ok(tx.verified && evidence.catalogRows === 1);
          tx.migrations++;
        } else if (sql === databaseChecks[tx.grants]) {
          assert.equal(tx.migrations, baseline.migrations.length);
          tx.grants++;
        } else if (sql.includes("pg_catalog.format('COMMENT ON DATABASE %I IS %L'")) {
          assert.equal(tx.grants, databaseChecks.length);
          assert.equal(values[0], target.database);
          const next = JSON.parse(values[1]);
          assert.deepEqual(next, { ...metadata, marker: {
            ...marker, lifecycleState: "verified", baselineDigest: baseline.archiveSha256, migrationContract: "speedfeast-saas-control-v1",
          } });
          tx.pendingComment = values[1];
          return rows({ statement: `COMMENT ON DATABASE "${target.database}" IS '${values[1]}'` });
        } else if (tx.pendingComment && sql === `COMMENT ON DATABASE "${target.database}" IS '${tx.pendingComment}'`) {
          tx.comment = tx.pendingComment;
          delete tx.pendingComment;
        } else {
          assert.fail(`unexpected baseline SQL statement digest ${digest}`);
        }
        return rows();
      },
    });
  }
  return {
    createClient,
    receipt: () => ({
      ...evidence, committedRestore: committed.restoreApplied, committedMigrations: committed.migrations,
      committedMarker: JSON.parse(committed.comment).marker.lifecycleState,
    }),
  };
}
