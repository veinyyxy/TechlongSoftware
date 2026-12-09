import { createHash } from "node:crypto";
import {
  FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE as controlDatabase,
  FIRST_OPEN_SHARED_RDS_SERVER_VERSION as serverVersion,
  sharedRdsTenantNames,
} from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { controlDatabaseRoles } from "./first-open-rds-control-grants.mjs";

const stableIdentityHash = "b723fed4866e0602638a228f5542bee9294b0568db410cd5c5c09a2202726d2a";
const { database: tenantDatabase, applicationRole: tenantRole, ownershipMarker } = sharedRdsTenantNames(stableIdentityHash);
const controlRole = controlDatabaseRoles.reader;
const administrator = "techlongadmin";
const ownershipComment = JSON.stringify({ schemaVersion: 1, kind: "techlong_t42_synthetic_trial_database", ownershipMarker, stableIdentityHash });

// psql prompts for probe passwords with echo disabled. No credential string is a renderer input.
const sql = String.raw`\set ON_ERROR_STOP on
\set ECHO none
\set HISTFILE /dev/null
SET search_path TO pg_catalog;
BEGIN;
DO $check$
BEGIN
  IF current_database() <> '${controlDatabase}' OR session_user <> '${administrator}' OR current_user <> session_user
    OR current_setting('server_version_num')::integer <> ${serverVersion}
    OR inet_server_port() IS DISTINCT FROM 5432 OR pg_is_in_recovery()
    OR NOT EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl)
    OR NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${controlDatabase}' AND pg_get_userbyid(datdba) = session_user)
    OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public')
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema', 'public'))
    OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('${controlRole}', '${tenantRole}'))
    OR EXISTS (SELECT 1 FROM pg_database WHERE datname = '${tenantDatabase}')
  THEN RAISE EXCEPTION 'T42_SHARED_TRIAL_BOOTSTRAP_TARGET'; END IF;
END; $check$;
CREATE ROLE "${controlRole}" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE "${tenantRole}" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
COMMIT;
CREATE DATABASE "${tenantDatabase}" WITH OWNER "${administrator}" TEMPLATE template0 ALLOW_CONNECTIONS false;
BEGIN;
REVOKE ALL PRIVILEGES ON DATABASE "${controlDatabase}", "${tenantDatabase}" FROM PUBLIC;
GRANT CONNECT ON DATABASE "${controlDatabase}" TO "${controlRole}";
GRANT CONNECT ON DATABASE "${tenantDatabase}" TO "${tenantRole}";
COMMENT ON DATABASE "${tenantDatabase}" IS '${ownershipComment}';
DO $check$
BEGIN
  IF NOT has_database_privilege('${controlRole}', '${controlDatabase}', 'CONNECT')
    OR NOT has_database_privilege('${tenantRole}', '${tenantDatabase}', 'CONNECT')
    OR has_database_privilege('${tenantRole}', '${controlDatabase}', 'CONNECT')
    OR has_database_privilege('${controlRole}', '${tenantDatabase}', 'CONNECT')
    OR EXISTS (SELECT 1 FROM pg_database d, LATERAL aclexplode(d.datacl) acl
      WHERE d.datname IN ('${controlDatabase}', '${tenantDatabase}') AND acl.grantee = 0)
    OR (SELECT count(*) FROM pg_roles r WHERE r.rolname IN ('${controlRole}', '${tenantRole}')
      AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)) <> 2
  THEN RAISE EXCEPTION 'T42_SHARED_TRIAL_BOOTSTRAP_ROLE_BOUNDARY'; END IF;
END; $check$;
SET LOCAL password_encryption = 'scram-sha-256';
\password ${controlRole}
\password ${tenantRole}
ALTER ROLE "${controlRole}" LOGIN;
ALTER ROLE "${tenantRole}" LOGIN;
ALTER DATABASE "${tenantDatabase}" ALLOW_CONNECTIONS true;
COMMIT;
`;

export const firstOpenSharedTrialBootstrap = Object.freeze({
  administrator, controlDatabase, controlRole, tenantDatabase, tenantRole, stableIdentityHash, ownershipMarker,
  sql, sqlSha256: createHash("sha256").update(sql).digest("hex"),
});
