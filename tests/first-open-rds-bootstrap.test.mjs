import assert from "node:assert/strict";
import { firstOpenBootstrapSqlDouble } from "./fixtures/first-open-rds-bootstrap-db.mjs";
import { test } from "node:test";
import { createFirstOpenRdsBootstrap } from "../ops/platform-hosting-v1/first-open-rds-bootstrap.ts";
import { deriveTenantResourceIdentityFromPlan, deriveTenantOwnershipMarker } from "../lib/deployments/execution/tenant-database.ts";
import { sha256Hex } from "../lib/deployments/execution/hash.ts";
import { sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";

const passwords = { management: "A".repeat(43), application: "B".repeat(43), inspector: "C".repeat(43) };
const bootstrapRole = "control_tenant_bootstrap";
const controlDatabase = "techlong_control";

async function fixture(region, { occupied = false, loseCreate = false, foreignConnect = false, publicAccess = false } = {}) {
  const ownership = { appInstanceId: "app_bootstrap", workspaceId: "wsp_bootstrap", productId: "prod_bootstrap",
    environmentId: "env_" + region, cellKey: "cell_" + region };
  const tenant = sharedRdsTenantNames(await sha256Hex(ownership));
  const environment = {
    ...ownership, region, environmentKey: region,
    rds: { identifier: "control", host: `control.ab123456.${region}.rds.amazonaws.com`, resourceId: "db-BOOTSTRAP" },
  };
  const identity = await deriveTenantResourceIdentityFromPlan(ownership,
    { databaseName: tenant.database, roleName: tenant.applicationRole }, environment.environmentKey);
  const fence = { schemaVersion: 1, resourceFence: { schemaVersion: 1, identity, generation: 1,
    ownerDeploymentId: "deploy_bootstrap", ownershipMarker: deriveTenantOwnershipMarker(identity, 1) },
  epoch: 1, intent: "provision", ownerDeploymentId: "deploy_bootstrap", operationHash: "a".repeat(64),
  marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1`, state: "active" };
  const { openClient, attempted, connections, reads, state } = firstOpenBootstrapSqlDouble({ environment, tenant,
    bootstrapRole, passwords, occupied, loseCreate, foreignConnect, publicAccess });
  let checks = 0;
  const adapter = createFirstOpenRdsBootstrap({
    environment, login: { host: environment.rds.host, database: controlDatabase, role: bootstrapRole,
      password: "fixture-bootstrap-credential", ca: "-----BEGIN CERTIFICATE-----" },
    async verifyLease(candidate) { checks++; assert.deepEqual(candidate, fence); },
    openClient,
  });
  const prepare = (override = {}) => adapter.prepare({ fence, passwords, signal: new AbortController().signal, ...override });
  return { tenant, fence, attempted, connections, reads, prepare, checks: () => checks, state };
}

test("creates and independently reopens one isolated tenant in each selected RDS environment", async () => {
  const outputs = [];
  for (const region of ["ca-central-1", "us-east-1"]) {
    const sample = await fixture(region);
    const result = await sample.prepare();
    outputs.push(result);
    assert.deepEqual(result, { database: sample.tenant.database, databaseOid: "17123", owner: sample.tenant.managementRole,
      applicationRole: sample.tenant.applicationRole, inspectorRole: sample.tenant.inspectorRole, ownershipMarker: sample.tenant.ownershipMarker });
    assert.equal(sample.connections.length, 5);
    assert.deepEqual(sample.reads.map(([, mode]) => mode), ["off", "on", "on", "on", "on"]);
    assert.ok(sample.checks() > sample.attempted.length);
    const writes = sample.attempted.length;
    assert.deepEqual(await sample.prepare({ expectedDatabaseOid: result.databaseOid }), result);
    await assert.rejects(sample.prepare({ expectedDatabaseOid: "17124" }), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_DATABASE_OID" });
    assert.equal(sample.attempted.length, writes);
    sample.state.roles.get(result.applicationRole).comment = "{}";
    await assert.rejects(sample.prepare(), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_ROLE_OWNERSHIP" });
    assert.equal(sample.attempted.length, writes);
  }
  assert.notEqual(outputs[0].database, outputs[1].database);
});

test("resumes an interrupted CREATE once under the exact quarantined role", async () => {
  const sample = await fixture("ca-central-1", { loseCreate: true });
  await assert.rejects(sample.prepare(), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_UNCONFIRMED" });
  assert.equal(sample.state.databases.get(sample.tenant.database).allowConnections, false);
  assert.equal((await sample.prepare()).databaseOid, "17123");
  assert.equal(sample.attempted.filter(sql => sql.startsWith("CREATE DATABASE")).length, 1);
});

test("rejects occupied database, public control access, cross-tenant access and an unrelated fence", async () => {
  const occupied = await fixture("ca-central-1", { occupied: true });
  await assert.rejects(occupied.prepare(), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_DATABASE_OCCUPIED" });
  assert.equal(occupied.attempted.length, 0);
  const publicDatabase = await fixture("ca-central-1", { publicAccess: true });
  await assert.rejects(publicDatabase.prepare(), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_CONTROL_PUBLIC_ACCESS" });
  assert.equal(publicDatabase.attempted.length, 0);
  const foreign = await fixture("ca-central-1", { foreignConnect: true });
  await assert.rejects(foreign.prepare(), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_DATABASE_ISOLATION" });
  assert.equal(foreign.state.databases.get(foreign.tenant.database).allowConnections, false);
  assert.equal(foreign.attempted.some(sql => sql.startsWith("ALTER ROLE")), false);
  const unrelated = await fixture("us-east-1");
  await assert.rejects(unrelated.prepare({ fence: foreign.fence }), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_FENCE" });
  assert.equal(unrelated.connections.length, 0);
  const missing = await fixture("ca-central-1");
  await assert.rejects(missing.prepare({ expectedDatabaseOid: "17123" }), { code: "ECS_FIRST_OPEN_RDS_BOOTSTRAP_DATABASE_OID" });
  assert.equal(missing.attempted.length, 0);
});
