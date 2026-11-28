import { FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE as controlDatabase, FIRST_OPEN_SHARED_RDS_ENGINE_VERSION as engineVersion,
  FIRST_OPEN_SHARED_RDS_INSTANCE_ID as dbInstanceIdentifier, FIRST_OPEN_SHARED_RDS_SERVER_VERSION as serverVersion,
  sharedRdsTenantNames } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { controlDatabaseRoles } from "./first-open-rds-control-grants.mjs";

const quote = name => `"${name}"`;
const literal = value => `'${value.replaceAll("'", "''")}'`;
const rolesSql = roles => roles.map(quote).join(", ");
const controlLoginRoles = Object.freeze(Object.values(controlDatabaseRoles));
const adminRole = "techlongadmin";

function transaction(mode, ...statements) {
  return [mode, "SET LOCAL search_path TO pg_catalog", ...statements, "COMMIT"].join(";\n") + ";\n";
}

function checkedSession(database, role) {
  return `DO $check$
BEGIN
  IF current_database() <> ${literal(database)} OR session_user <> ${literal(role)} OR current_user <> session_user
    OR current_setting('server_version_num')::integer <> ${serverVersion}
    OR pg_catalog.inet_server_port() IS DISTINCT FROM 5432 OR pg_catalog.pg_is_in_recovery()
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid() AND ssl)
  THEN RAISE EXCEPTION 'FIRST_OPEN_SHARED_RDS_SESSION'; END IF;
END; $check$`;
}

function checkedRoles(roles, loginState) {
  const roleNames = roles.map(literal).join(", ");
  return `DO $check$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_roles r WHERE r.rolname IN (${roleNames})
      AND r.rolcanlogin = ${loginState} AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)) <> ${roles.length}
  THEN RAISE EXCEPTION 'FIRST_OPEN_SHARED_RDS_ROLES'; END IF;
END; $check$`;
}

function checkedDatabase(database, owner, ownershipMarker) {
  return `DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname = ${literal(database)}
      AND pg_catalog.pg_get_userbyid(d.datdba) = ${literal(owner)}
      AND (pg_catalog.shobj_description(d.oid, 'pg_database')::jsonb ->> 'ownershipMarker') = ${literal(ownershipMarker)})
  THEN RAISE EXCEPTION 'FIRST_OPEN_SHARED_RDS_OWNERSHIP'; END IF;
END; $check$`;
}

function checkConnections(approved, prohibitedDb, checkOtherBusinesses = false) {
  const named = approved.roles.map(literal).join(", ");
  const foreignBusiness = checkOtherBusinesses
    ? ` OR EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname <> ${literal(approved.database)}
        AND d.datname ~ '^tenant_[0-9a-f]{16}_db$' AND pg_catalog.has_database_privilege(r.oid, d.oid, 'CONNECT'))`
    : "";
  return `DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN (${named})
      AND (NOT pg_catalog.has_database_privilege(r.oid, ${literal(approved.database)}, 'CONNECT')
        OR pg_catalog.has_database_privilege(r.oid, ${literal(prohibitedDb)}, 'CONNECT')${foreignBusiness}))
  THEN RAISE EXCEPTION 'FIRST_OPEN_SHARED_RDS_CROSS_DATABASE_CONNECT'; END IF;
END; $check$`;
}

/** Offline SQL fragments for the reviewed database operator. Each future step
 * needs its named, separately approved connection and independent readback. */
export function renderFirstOpenSharedDatabasePlan(tenantIdentity) {
  const { database, applicationRole, managementRole, inspectorRole, ownershipMarker } = sharedRdsTenantNames(tenantIdentity?.stableIdentityHash);
  if (tenantIdentity.databaseName !== database || tenantIdentity.roleName !== applicationRole) {
    throw Error("FIRST_OPEN_SHARED_RDS_TENANT_IDENTITY");
  }
  const tenant = Object.freeze({ database, roles: Object.freeze([managementRole, applicationRole, inspectorRole]) });
  const control = Object.freeze({ database: controlDatabase, roles: controlLoginRoles });
  const metadata = kind => literal(JSON.stringify({ schemaVersion: 1, kind, ownershipMarker,
    marker: { ownershipMarker, stableIdentityHash: tenantIdentity.stableIdentityHash, resourceGeneration: 1, lifecycleState: "reserved" } }));
  const adminSession = checkedSession(controlDatabase, adminRole);
  const ownerEvidence = checkedDatabase(database, managementRole, ownershipMarker);
  const verifyTenantConnect = checkConnections(tenant, controlDatabase, true);
  const verifyControlConnect = checkConnections(control, database);
  const access = (local, foreign) => [
    `REVOKE CONNECT, TEMPORARY ON DATABASE ${quote(local.database)} FROM PUBLIC`,
    `REVOKE ALL PRIVILEGES ON DATABASE ${quote(local.database)} FROM ${rolesSql(foreign.roles)}`,
    `GRANT CONNECT ON DATABASE ${quote(local.database)} TO ${rolesSql(local.roles)}`,
  ];
  return Object.freeze({
    installationAuthorized: false, dbInstanceIdentifier, engineVersion, port: 5432, control, tenant,
    managementRole, applicationRole, inspectorRole, ownershipMarker,
    prepareLogins: transaction("BEGIN", adminSession, ...tenant.roles.map(role =>
      `CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`),
    `GRANT ${quote(managementRole)} TO ${quote(adminRole)} WITH SET TRUE`,
    `GRANT ${quote(managementRole)} TO ${quote(adminRole)} WITH INHERIT TRUE`,
    `COMMENT ON ROLE ${quote(applicationRole)} IS ${metadata("techlong_tenant_role")}`),
    createTenantDatabase: Object.freeze({ database: controlDatabase, operator: adminRole, transaction: false,
      preflightSql: transaction("BEGIN READ ONLY", adminSession, checkedRoles(tenant.roles, false),
        `DO $check$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = ${literal(database)})
  THEN RAISE EXCEPTION 'FIRST_OPEN_SHARED_RDS_DATABASE_OCCUPIED'; END IF;
END; $check$`),
      sql: `CREATE DATABASE ${quote(database)} WITH OWNER ${quote(managementRole)} TEMPLATE template0 ALLOW_CONNECTIONS false;` }),
    installDatabaseBoundary: transaction("BEGIN", adminSession, checkedRoles(tenant.roles, false), checkedRoles(control.roles, true),
      `DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname = ${literal(database)}
      AND NOT d.datallowconn AND pg_catalog.pg_get_userbyid(d.datdba) = ${literal(managementRole)}
      AND pg_catalog.shobj_description(d.oid, 'pg_database') IS NULL)
  THEN RAISE EXCEPTION 'FIRST_OPEN_SHARED_RDS_FRESH_DATABASE'; END IF;
END; $check$`,
      ...access(control, tenant), ...access(tenant, control), verifyTenantConnect, verifyControlConnect,
      `COMMENT ON DATABASE ${quote(database)} IS ${metadata("techlong_tenant_database")}`,
      `ALTER DATABASE ${quote(database)} ALLOW_CONNECTIONS true`),
    enablePreparedLogins: Object.freeze({ requiresApprovedFixedSecretVersions: true, database: controlDatabase, operator: adminRole,
      sql: transaction("BEGIN", adminSession, ownerEvidence, checkedRoles(tenant.roles, false), verifyTenantConnect, verifyControlConnect,
        ...tenant.roles.map(role => `ALTER ROLE ${quote(role)} LOGIN`)) }),
    verifyDatabaseBoundary: transaction("BEGIN READ ONLY", adminSession, ownerEvidence, checkedRoles(tenant.roles, true), checkedRoles(control.roles, true),
      verifyTenantConnect, verifyControlConnect),
    withdrawTenant: Object.freeze({ requiresConfirmedTenantDrain: true, database: controlDatabase, operator: adminRole,
      sql: transaction("BEGIN", adminSession, ownerEvidence, verifyTenantConnect,
        `DO $check$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity WHERE datname = ${literal(database)})
  THEN RAISE EXCEPTION 'FIRST_OPEN_SHARED_RDS_TENANT_NOT_DRAINED'; END IF;
END; $check$`,
        ...tenant.roles.map(role => `ALTER ROLE ${quote(role)} NOLOGIN`),
        `REVOKE CONNECT ON DATABASE ${quote(database)} FROM ${rolesSql(tenant.roles)}`,
        `ALTER DATABASE ${quote(database)} ALLOW_CONNECTIONS false`, checkedRoles(tenant.roles, false), verifyControlConnect) }),
  });
}
