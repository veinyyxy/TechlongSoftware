import { isIPv4 } from "node:net";
import { checkServerIdentity, type ConnectionOptions } from "node:tls";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { createControlScramVerifierV1 } from "../../lib/deployments/execution/control-credential-material-v1.ts";
import {
  FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE, FIRST_OPEN_SHARED_RDS_SERVER_VERSION,
  isFirstOpenSharedRdsEndpoint, sharedRdsTenantNames,
} from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { deriveTenantResourceIdentityFromPlan, assertTenantResourceFence } from "../../lib/deployments/execution/tenant-database.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import type { FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { openTenantPostgresClient } from "./first-open-tenant-postgres.mjs";

type BootstrapEnvironment = Pick<FirstOpenEnvironmentScope, "region" | "environmentId" | "environmentKey" | "cellKey" | "rds">;
type BootstrapLogin = { host: string; database: string; role: string; password: string; ca: string };
type Passwords = Readonly<{ management: string; application: string; inspector: string }>;
type BootstrapRequest = {
  fence: TenantExternalOperationFence; passwords: Passwords; signal: AbortSignal; expectedDatabaseOid?: string;
};
type PgClientOptions = { host: string; database: string; user: string; password: string; port: number; ssl: ConnectionOptions;
  application_name: string; connectionTimeoutMillis: number; statement_timeout: number; query_timeout: number; lock_timeout: number;
  idle_in_transaction_session_timeout: number };
type PgClient = {
  connect(): Promise<void>;
  query<Row>(sql: string, values?: unknown[]): Promise<{ rows: Row[]; command: string }>;
  end(): Promise<void>;
  on(event: "error", listener: () => void): void;
  removeListener(event: "error", listener: () => void): void;
  connection?: { stream?: { destroy(): void } };
};
type RoleRow = { name: string; oid: string; login: boolean; restricted: boolean; comment: string | null; canAssume: boolean; canInherit: boolean };
type DatabaseRow = { oid: string; ownerOid: string; allowConnections: boolean; publicAccess: boolean; comment: string | null };
type SessionRow = { database: string; role: string; login: string; version: number; port: number; primary: boolean; readOnly: string;
  tls: boolean; address: string; databaseOid: string; owner: string; bootstrap: boolean };

const oid = /^[1-9][0-9]{0,9}$/;
const secretPassword = /^[A-Za-z0-9_-]{43}$/;
const loginName = /^(?!(?:pg_|rds_|tenant_))[a-z][a-z0-9_]{0,62}$/;
const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const privateV4 = (address: string) => {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split(".").map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
};

const sessionSql = `SELECT pg_catalog.current_database() AS database, current_user AS role, session_user AS login,
  pg_catalog.current_setting('server_version_num')::integer AS version, pg_catalog.inet_server_port() AS port,
  NOT pg_catalog.pg_is_in_recovery() AS "primary", pg_catalog.current_setting('transaction_read_only') AS "readOnly",
  COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid()), false) AS tls,
  pg_catalog.host(pg_catalog.inet_server_addr()) AS address, d.oid::text AS "databaseOid",
  pg_catalog.pg_get_userbyid(d.datdba) AS owner,
  (r.rolcanlogin AND r.rolcreatedb AND r.rolcreaterole AND NOT (r.rolsuper OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles t ON t.oid=m.roleid
      WHERE m.member=r.oid
        AND (t.rolname !~ '^tenant_[0-9a-f]{16}_(owner|role|inspect)$'
          OR (t.rolname<>$1 AND (m.set_option OR m.inherit_option))))) AS bootstrap
  FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_database d
  WHERE r.rolname=current_user AND d.datname=pg_catalog.current_database()`;

const rolesSql = `SELECT r.rolname AS name, r.oid::text, r.rolcanlogin AS login,
    NOT (r.rolsuper OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.roleid=r.oid
        AND pg_catalog.pg_get_userbyid(m.member)<>$2) AS restricted,
    pg_catalog.shobj_description(r.oid, 'pg_authid') AS comment,
    pg_catalog.pg_has_role(current_user, r.oid, 'SET') AS "canAssume",
    pg_catalog.pg_has_role(current_user, r.oid, 'USAGE') AS "canInherit"
  FROM pg_catalog.pg_roles r WHERE r.rolname::text=ANY($1::text[])`;

const databaseSql = `SELECT d.oid::text, d.datdba::text AS "ownerOid", d.datallowconn AS "allowConnections",
    EXISTS (SELECT FROM pg_catalog.aclexplode(COALESCE(d.datacl,pg_catalog.acldefault('d',d.datdba))) a
      WHERE a.grantee=0 AND a.privilege_type IN ('CONNECT','TEMPORARY')) AS "publicAccess",
    pg_catalog.shobj_description(d.oid, 'pg_database') AS comment
  FROM pg_catalog.pg_database d WHERE d.datname=$1`;

const scopeAclSql = `SELECT r.rolname AS name, pg_catalog.has_database_privilege(r.oid, d.oid, 'CONNECT') AS "tenantConnect",
  EXISTS (SELECT FROM pg_catalog.pg_database other WHERE other.datname<>$2
    AND (other.datname=$3 OR other.datname ~ '^tenant_[0-9a-f]{16}_db$')
    AND pg_catalog.has_database_privilege(r.oid, other.oid, 'CONNECT')) AS "foreignConnect"
  FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_database d WHERE r.rolname::text=ANY($1::text[]) AND d.datname=$2`;

class BootstrapError extends Error {
  code: string;
  constructor(reason: string) { super(`ECS_FIRST_OPEN_RDS_BOOTSTRAP_${reason}`); this.code = this.message; }
}
function requireProof(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new BootstrapError(reason);
}
function parseComment(value: string | null): unknown {
  try { return typeof value === "string" && value.length <= 8192 ? JSON.parse(value) : null; }
  catch { return null; }
}

/** Same fixed host and CA for the maintenance session and all independent tenant logins. */
export function createFirstOpenRdsBootstrap({ environment: requestedEnvironment, login, verifyLease, openClient = openTenantPostgresClient }: {
  environment: BootstrapEnvironment;
  login: BootstrapLogin;
  verifyLease(fence: TenantExternalOperationFence, signal: AbortSignal): Promise<void>;
  openClient?(options: PgClientOptions): PgClient;
}) {
  const environment = structuredClone(requestedEnvironment);
  const { host, database, role, password, ca } = login;
  requireProof(host === environment.rds.host && isFirstOpenSharedRdsEndpoint(host, environment.rds.identifier, environment.region) &&
    database === FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE && loginName.test(role) && role !== "postgres" &&
    typeof password === "string" && password.length > 0 && password.length <= 1024 && typeof ca === "string" &&
    ca.includes("-----BEGIN CERTIFICATE-----") && typeof verifyLease === "function", "LOGIN_BINDING");

  async function withClient<T>(target: string, username: string, credential: string, signal: AbortSignal, work: (client: PgClient) => Promise<T>) {
    signal.throwIfAborted();
    const client = openClient({
      host, database: target, user: username, password: credential, port: 5432,
      ssl: { ca, rejectUnauthorized: true, servername: host, minVersion: "TLSv1.2", checkServerIdentity: (_, cert) => checkServerIdentity(host, cert) },
      application_name: "techlong-first-open-rds-bootstrap", connectionTimeoutMillis: 5000,
      statement_timeout: 30000, query_timeout: 32000, lock_timeout: 2500, idle_in_transaction_session_timeout: 30000,
    });
    const interrupt = () => client.connection?.stream?.destroy();
    signal.addEventListener("abort", interrupt, { once: true });
    client.on("error", interrupt);
    try {
      await client.connect();
      signal.throwIfAborted();
      return await work(client);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof BootstrapError) throw error;
      throw new BootstrapError("UNCONFIRMED");
    } finally {
      signal.removeEventListener("abort", interrupt);
      try { await client.end(); } catch { interrupt(); }
      client.removeListener("error", interrupt);
    }
  }

  async function session(client: PgClient, target: string, username: string, readOnly: boolean, temporaryRole = "") {
    const { rows: [row] } = await client.query<SessionRow>(sessionSql, [temporaryRole]);
    requireProof(row?.database === target && row.role === username && row.login === username && row.port === 5432 &&
      row.version === FIRST_OPEN_SHARED_RDS_SERVER_VERSION && row.primary && row.tls && privateV4(row.address) &&
      row.readOnly === (readOnly ? "on" : "off") && (target !== database || row.bootstrap === true), "SESSION");
    return row;
  }

  return Object.freeze({
    async prepare({ fence: inputFence, passwords: supplied, signal, expectedDatabaseOid }: BootstrapRequest) {
      const fence = structuredClone(inputFence);
      const { resourceFence } = fence;
      assertTenantResourceFence(resourceFence);
      const { identity, ownershipMarker } = resourceFence;
      const { appInstanceId, workspaceId, productId, environmentId, cellKey } = identity;
      const tenant = sharedRdsTenantNames(identity.stableIdentityHash);
      const derived = await deriveTenantResourceIdentityFromPlan(
        { appInstanceId, workspaceId, productId, environmentId, cellKey }, identity, environment.environmentKey);
      requireProof(fence.schemaVersion === 1 && fence.epoch === 1 && fence.intent === "provision" && fence.state === "active" &&
        fence.provisionPredecessor === undefined && resourceFence.generation === 1 && fence.ownerDeploymentId === resourceFence.ownerDeploymentId &&
        /^[a-f0-9]{64}$/.test(fence.operationHash) && fence.marker === `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` &&
        environmentId === environment.environmentId && cellKey === environment.cellKey && canonicalJson(derived) === canonicalJson(identity) &&
        identity.databaseName === tenant.database && identity.roleName === tenant.applicationRole && ownershipMarker === tenant.ownershipMarker, "FENCE");
      const passwords = [supplied.management, supplied.application, supplied.inspector];
      requireProof(passwords.every(value => typeof value === "string" && secretPassword.test(value)) &&
        new Set(passwords).size === passwords.length, "PASSWORD_POLICY");
      requireProof(expectedDatabaseOid === undefined || (oid.test(expectedDatabaseOid) && Number(expectedDatabaseOid) < 2 ** 32), "DATABASE_OID");
      const names = [tenant.managementRole, tenant.applicationRole, tenant.inspectorRole];
      const { stableIdentityHash } = identity;
      const own = { ownershipMarker, stableIdentityHash, resourceGeneration: 1,
        ownerDeploymentId: fence.ownerDeploymentId, externalOperationHash: fence.operationHash, externalOperationMarker: fence.marker };
      const marker = (kind: string, name: string) => ({ schemaVersion: 1, kind, ownershipMarker,
        marker: { ...own, name, lifecycleState: "reserved" } });
      const expectedDatabase = marker("techlong_tenant_database", tenant.database);
      const expectedRole = (name: string) => marker("techlong_tenant_role", name);
      const sameDatabaseMarker = (value: string | null) => {
        const observed = parseComment(value) as typeof expectedDatabase | null;
        if (observed?.marker?.lifecycleState === "verified") {
          const { baselineDigest, migrationContract, ...bound } = observed.marker as typeof expectedDatabase.marker &
            { baselineDigest?: string; migrationContract?: string };
          return typeof baselineDigest === "string" && /^[a-f0-9]{64}$/.test(baselineDigest) &&
            migrationContract === "speedfeast-saas-control-v1" &&
            canonicalJson({ ...observed, marker: { ...bound, lifecycleState: "reserved" } }) === canonicalJson(expectedDatabase);
        }
        return canonicalJson(observed) === canonicalJson(expectedDatabase);
      };
      const guard = async () => {
        signal.throwIfAborted();
        try { await verifyLease(structuredClone(fence), signal); }
        catch { signal.throwIfAborted(); throw new BootstrapError("LEASE"); }
        signal.throwIfAborted();
      };
      const findDatabase = async (client: PgClient, name: string) => {
        const { rows } = await client.query<DatabaseRow>(databaseSql, [name]);
        requireProof(rows.length <= 1, "DATABASE_CATALOG");
        const row = rows[0];
        requireProof(!row || (oid.test(row.oid) && Number(row.oid) < 2 ** 32), "DATABASE_CATALOG");
        return row;
      };
      const findRoles = async (client: PgClient) => {
        const { rows } = await client.query<RoleRow>(rolesSql, [names, role]);
        requireProof(rows.length === 0 || (rows.length === names.length && names.every(name => rows.some(row =>
          row.name === name && oid.test(row.oid) && row.restricted === true &&
          canonicalJson(parseComment(row.comment)) === canonicalJson(expectedRole(name))))), "ROLE_OWNERSHIP");
        return rows;
      };
      const write = async (client: PgClient, command: string) => {
        await guard();
        return client.query(command);
      };
      const transaction = async (client: PgClient, work: () => Promise<void>) => {
        await client.query("BEGIN");
        try {
          await work();
          requireProof((await write(client, "COMMIT")).command === "COMMIT", "COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        }
      };
      const lockNamespace = async (client: PgClient) => {
        // Lock the physical name, including the hash prefix, across order workers.
        const result = await client.query<{ locked: boolean }>(
          "SELECT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended($1, 0)) AS locked",
          ["techlong-first-open:" + tenant.database]);
        requireProof(result.rows[0]?.locked === true, "NAMESPACE_BUSY");
      };
      const verifyAcl = async (client: PgClient) => {
        const { rows } = await client.query<{ name: string; tenantConnect: boolean; foreignConnect: boolean }>(
          scopeAclSql, [names, tenant.database, database]);
        requireProof(rows.length === names.length && names.every(name => rows.some(row => row.name === name &&
          row.tenantConnect === true && row.foreignConnect === false)), "DATABASE_ISOLATION");
      };
      function verifyReady(row: DatabaseRow | undefined, roles: RoleRow[]) {
        const manager = roles.find(item => item.name === tenant.managementRole);
        requireProof(row?.ownerOid === manager?.oid && row?.allowConnections === true && row.publicAccess === false &&
          sameDatabaseMarker(row.comment) && roles.length === names.length &&
          roles.every(item => item.login === true && item.canAssume === false && item.canInherit === false), "DATABASE_OWNERSHIP");
        return row;
      }

      await guard();
      const writtenOid = await withClient(database, role, password, signal, async client => {
        await session(client, database, role, false, tenant.managementRole);
        await client.query("SET search_path TO pg_catalog");
        await client.query("SET standard_conforming_strings TO on");
        await lockNamespace(client);
        requireProof((await findDatabase(client, database))?.publicAccess === false, "CONTROL_PUBLIC_ACCESS");
        let roles = await findRoles(client);
        let row = await findDatabase(client, tenant.database);
        requireProof(expectedDatabaseOid === undefined || (row?.oid === expectedDatabaseOid && row.allowConnections === true), "DATABASE_OID");
        if (row?.allowConnections) {
          verifyReady(row, roles);
          await verifyAcl(client);
          return row.oid;
        }
        if (!roles.length) {
          requireProof(!row, "DATABASE_OCCUPIED");
          await transaction(client, async () => {
            await client.query("SET LOCAL createrole_self_grant TO ''");
            for (const name of names) {
              await write(client, `CREATE ROLE ${ident(name)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
              await write(client, `COMMENT ON ROLE ${ident(name)} IS ${literal(canonicalJson(expectedRole(name)))}`);
            }
            await write(client, `GRANT ${ident(tenant.managementRole)} TO ${ident(role)} WITH SET TRUE`);
            await write(client, `GRANT ${ident(tenant.managementRole)} TO ${ident(role)} WITH INHERIT TRUE`);
          });
          roles = await findRoles(client);
        }
        const owner = roles.find(item => item.name === tenant.managementRole);
        requireProof(owner?.canAssume && owner.canInherit && roles.every(item => !item.login &&
          (item === owner || (!item.canAssume && !item.canInherit))), "QUARANTINE_OWNER");
        if (!row) {
          await write(client, `CREATE DATABASE ${ident(tenant.database)} OWNER ${ident(tenant.managementRole)} TEMPLATE template0 ALLOW_CONNECTIONS false`);
          row = await findDatabase(client, tenant.database);
        }
        // An interrupted CREATE is recognized only under the exact reserved-role OID with connections disabled.
        requireProof(row?.ownerOid === owner.oid && row.allowConnections === false && row.comment === null, "QUARANTINE_DATABASE");
        const databaseId = row.oid;
        await transaction(client, async () => {
          await write(client, `REVOKE ALL PRIVILEGES ON DATABASE ${ident(tenant.database)} FROM PUBLIC`);
          await write(client, `GRANT CONNECT ON DATABASE ${ident(tenant.database)} TO ${names.map(ident).join(", ")}`);
          await verifyAcl(client);
          await write(client, `COMMENT ON DATABASE ${ident(tenant.database)} IS ${literal(canonicalJson(expectedDatabase))}`);
          await write(client, `ALTER DATABASE ${ident(tenant.database)} ALLOW_CONNECTIONS true`);
          for (const [index, name] of names.entries()) {
            const verifier = createControlScramVerifierV1(passwords[index]);
            await write(client, `ALTER ROLE ${ident(name)} LOGIN PASSWORD ${literal(verifier)}`);
          }
          await write(client, `GRANT ${ident(tenant.managementRole)} TO ${ident(role)} WITH SET FALSE`);
          await write(client, `GRANT ${ident(tenant.managementRole)} TO ${ident(role)} WITH INHERIT FALSE`);
          requireProof(verifyReady(await findDatabase(client, tenant.database), await findRoles(client)).oid === databaseId, "DATABASE_OID");
        });
        return databaseId;
      });

      await guard();
      await withClient(database, role, password, signal, async client => {
        await client.query("BEGIN READ ONLY");
        await session(client, database, role, true);
        requireProof(verifyReady(await findDatabase(client, tenant.database), await findRoles(client)).oid === writtenOid, "DATABASE_OID");
        await verifyAcl(client);
        await client.query("ROLLBACK");
      });
      for (const [index, username] of names.entries()) {
        await withClient(tenant.database, username, passwords[index], signal, async client => {
          await client.query("BEGIN READ ONLY");
          const row = await session(client, tenant.database, username, true);
          requireProof(row.databaseOid === writtenOid && row.owner === tenant.managementRole, "LOGIN_READBACK");
          await client.query("ROLLBACK");
        });
      }
      await guard();
      return Object.freeze({ database: tenant.database, databaseOid: writtenOid, owner: tenant.managementRole,
        applicationRole: tenant.applicationRole, inspectorRole: tenant.inspectorRole, ownershipMarker });
    },
  });
}
