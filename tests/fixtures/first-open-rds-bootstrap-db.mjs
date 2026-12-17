import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

export function firstOpenBootstrapSqlDouble({ environment, tenant, bootstrapRole, passwords, databaseOid = "17123",
  occupied = false, loseCreate = false, foreignConnect = false, publicAccess = false }) {
  const controlDatabase = "techlong_control";
  const attempted = [], connections = [], reads = [], faults = [];
  const localPasswords = [passwords.management, passwords.application, passwords.inspector];
  const state = { databases: new Map(), roles: new Map() };
  state.databases.set(controlDatabase, { oid: "10000", ownerOid: "10", allowConnections: true, publicAccess, comment: null });
  if (occupied) state.databases.set(tenant.database, { oid: "17000", ownerOid: "10", allowConnections: false, publicAccess: true, comment: null });
  let ownConnection = false;
  const openClient = options => {
    connections.push(options);
    const client = new EventEmitter();
    let snapshot, readOnly = "off";
    const isBootstrap = options.user === bootstrapRole;
    return Object.assign(client, {
      async connect() {
        assert.equal(options.host, environment.rds.host);
        assert.equal(options.ssl.servername, environment.rds.host);
        assert.equal(options.ssl.rejectUnauthorized, true);
        if (!isBootstrap) {
          const index = [tenant.managementRole, tenant.applicationRole, tenant.inspectorRole].indexOf(options.user);
          assert.equal(options.database, tenant.database);
          assert.ok(options.password === localPasswords[index], "bootstrap SQL double received the wrong role-bound password");
          assert.equal(state.roles.get(options.user)?.login, true);
        }
      },
      async query(sql, args) {
        if (sql.startsWith("BEGIN")) {
          snapshot = structuredClone(state);
          readOnly = sql === "BEGIN READ ONLY" ? "on" : "off";
        }
        if (sql === "ROLLBACK" && snapshot) Object.assign(state, snapshot);
        if (sql === "COMMIT") snapshot = undefined;
        if (sql.includes('current_database() AS database')) {
          reads.push([options.user, readOnly]);
          return { rows: [{ database: options.database, role: options.user, login: options.user, readOnly,
            version: 160014, port: 5432, primary: true, tls: true, address: "10.0.0.1",
            databaseOid: state.databases.get(options.database)?.oid, owner: tenant.managementRole, bootstrap: isBootstrap }] };
        }
        if (sql.includes("pg_try_advisory_lock")) {
          assert.equal(isBootstrap, true);
          assert.equal(ownConnection, false);
          ownConnection = true;
          return { rows: [{ locked: true }] };
        }
        if (sql.includes('AS "foreignConnect"')) {
          return { rows: args[0].map(name => ({ name, foreignConnect, tenantConnect: true })) };
        }
        if (sql.includes('AS "ownerOid"')) return { rows: state.databases.has(args[0]) ? [structuredClone(state.databases.get(args[0]))] : [] };
        if (sql.includes('AS "canAssume"')) return { rows: args[0].flatMap(name =>
          state.roles.has(name) ? [structuredClone(state.roles.get(name))] : []) };
        if (/^(?:CREATE|ALTER|COMMENT|GRANT|REVOKE)/.test(sql)) {
          assert.equal(isBootstrap, true);
          assert.equal(readOnly, "off");
          assert.equal(localPasswords.some(password => sql.includes(password)), false);
          attempted.push(sql);
        }
        const createdRole = /^CREATE ROLE "([^"]+)"/.exec(sql)?.[1];
        if (createdRole) {
          assert.equal(state.roles.has(createdRole), false);
          state.roles.set(createdRole, { name: createdRole, oid: String(15000 + state.roles.size),
            login: false, restricted: true, comment: null, canAssume: false, canInherit: false });
        }
        const roleComment = /^COMMENT ON ROLE "([^"]+)" IS '(.+)'$/.exec(sql);
        if (roleComment) state.roles.get(roleComment[1]).comment = roleComment[2];
        const membership = /^GRANT "([^"]+)" TO "[^"]+" WITH (SET|INHERIT) (TRUE|FALSE)$/.exec(sql);
        if (membership) state.roles.get(membership[1])[membership[2] === "SET" ? "canAssume" : "canInherit"] = membership[3] === "TRUE";
        if (sql.startsWith("CREATE DATABASE")) {
          assert.equal(snapshot, undefined);
          assert.equal(state.databases.has(tenant.database), false);
          assert.match(sql, /^CREATE DATABASE "tenant_[a-f0-9]{16}_db" OWNER "tenant_[a-f0-9]{16}_owner" TEMPLATE template0 ALLOW_CONNECTIONS false$/);
          state.databases.set(tenant.database, { oid: databaseOid, ownerOid: state.roles.get(tenant.managementRole).oid,
            allowConnections: false, publicAccess: true, comment: null });
          if (loseCreate) { loseCreate = false; throw Error("could expose password if uncaught"); }
        }
        if (sql.startsWith("REVOKE ALL PRIVILEGES ON DATABASE")) state.databases.get(tenant.database).publicAccess = false;
        const comment = /^COMMENT ON DATABASE "([^"]+)" IS '(.+)'$/.exec(sql);
        if (comment) state.databases.get(comment[1]).comment = comment[2];
        if (sql.startsWith("ALTER DATABASE")) state.databases.get(tenant.database).allowConnections = true;
        const finalRole = /^ALTER ROLE "([^"]+)" LOGIN PASSWORD 'SCRAM-SHA-256\$/.exec(sql);
        if (finalRole) state.roles.get(finalRole[1]).login = true;
        return { rows: [], command: sql };
      },
      async end() { if (snapshot) Object.assign(state, snapshot); ownConnection = false; },
    });
  };
  return { openClient(options) {
    const client = openClient(options);
    for (const method of ["connect", "query"]) {
      const run = client[method];
      client[method] = async (...args) => {
        try { return await run.apply(client, args); }
        catch (error) {
          faults.push(...String(error.stack).split("\n").filter(frame => /^\s*at .*first-open-rds-bootstrap-db\.mjs:/.test(frame)));
          throw error;
        }
      };
    }
    return client;
  }, attempted, connections, reads, state, faults };
}
