import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { controlDatabaseRoles, firstOpenRdsControlGrantPlan } from "../ops/aws-sandbox/first-open-rds-control-grants.mjs";
import { applyFirstOpenRds0014, planFirstOpenRds0014 } from "../scripts/apply-reviewed-first-open-rds-0014.ts";
import { normalizeMigrationSql } from "../scripts/migration-checksum.mjs";

const now = () => Date.parse("2026-11-26T14:00:00.000Z");
const target = {
  host: "techlong-sandbox-control-pg16.synthetic.ca-central-1.rds.amazonaws.com",
  databaseOid: "16384", migratorRoleOid: "16385", approvedUntil: "2026-11-26T15:00:00.000Z",
};
const env = {
  TECHLONG_FIRST_OPEN_RDS_0014_MIGRATOR_URL:
    `postgresql://${controlDatabaseRoles.migrator}:synthetic-only@${target.host}:5432/techlong_control?sslmode=verify-full`,
  DATABASE_URL: "postgresql://ignored:ignored@neon.invalid/ignored",
};
const unbound = await planFirstOpenRds0014();
const reviewed = await planFirstOpenRds0014(target);
const fixedSql = normalizeMigrationSql(await readFile(
  new URL("../db/postgres-migrations/0014_first_open_web_child_dispatch.sql", import.meta.url), "utf8"));
const columnRows = file => Array.from(file.matchAll(/ADD COLUMN (dispatch_\w+) (text|bigint|integer)/g),
  ([, name, type]) => ({ name, type, optional: true }));
const oldColumns = [
  ...(await Promise.all(unbound.plan.priorLedger.slice(-2).map(async ({ filename }) =>
    columnRows(await readFile(new URL(`../db/postgres-migrations/${filename}`, import.meta.url), "utf8"))))).flat(),
];

function fixture({ initialApplied = false, ledgerDrift, structureDrift, identityDrift, locked, wrongOwner, fail, readbackFail } = {}) {
  let committed = initialApplied;
  const sessions = [];
  const closeCount = () => sessions.filter(session => session.closed).length;
  const connection = async options => {
    const index = sessions.length;
    const session = { trace: [], closed: false };
    sessions.push(session);
    assert.equal(options.host, target.host);
    assert.equal(options.user, controlDatabaseRoles.migrator);
    assert.equal(options.ssl.servername, target.host);
    assert.equal(options.ssl.rejectUnauthorized, true);
    let applied = committed;
    const reader = index === 1;
    return {
      async query(sql, values) {
        session.trace.push(sql);
        if (fail?.(sql)) throw Error("never include secret native error");
        if (sql.startsWith("SELECT current_database()")) {
          return { rows: [{
            database: "techlong_control", databaseOid: target.databaseOid, username: controlDatabaseRoles.migrator,
            login: controlDatabaseRoles.migrator, roleOid: target.migratorRoleOid, canLogin: true, privileged: false,
            engine: 160014, port: 5432, inRecovery: false, tls: true, readOnly: reader ? "on" : "off",
            ...identityDrift,
          }] };
        }
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: !locked }] };
        if (sql.includes("relowner =")) return { rows: [{ owned: !wrongOwner }] };
        if (sql.includes("SELECT filename, checksum")) {
          const rows = [...reviewed.plan.priorLedger, ...applied ? [reviewed.plan.migration] : []];
          if (readbackFail && reader) return { rows: rows.slice(0, -1) };
          return { rows: ledgerDrift ? ledgerDrift(rows) : rows };
        }
        if (sql.includes("FROM pg_catalog.pg_attribute")) {
          const rows = [...oldColumns, ...applied ? columnRows(fixedSql) : []];
          return { rows: structureDrift ? structureDrift(rows) : rows };
        }
        if (sql.includes("FROM pg_catalog.pg_constraint")) {
          const make = (relation, name, type, definition) => ({ relation, name, type, definition, validated: true });
          const execution = "first_open_executions", event = "first_open_execution_events";
          return { rows: [
            make(execution, "first_open_executions_dispatch_check", "c", applied ? "CHECK (dispatch_kind OR web_child)" : "CHECK (legacy)"),
            make(execution, "first_open_executions_dispatch_task_definition_check", "c", "CHECK (dispatch_task_definition_arn)"),
            make(execution, "first_open_executions_dispatch_task_arn_key", "u", "UNIQUE (dispatch_task_arn)"),
            make(event, "first_open_execution_events_error_code_check", "c", applied ? "CHECK (CHILD_PROCESS_CREATION_FAILED)" : "CHECK (AccessDenied)"),
            ...applied ? [make(execution, "first_open_executions_child_dispatch_check", "c", "CHECK (web_child)")] : [],
          ] };
        }
        if (sql.startsWith("INSERT INTO public.schema_migrations")) {
          assert.deepEqual(values, [reviewed.plan.migration.filename, reviewed.plan.migration.checksum]);
          assert.match(sql, /\(extract\(epoch FROM clock_timestamp\(\)\) \* 1000\)::bigint/);
          applied = true;
        }
        if (sql === "COMMIT") committed = applied;
        return { rows: [], command: sql };
      },
      async end() { session.closed = true; },
    };
  };
  return { sessions, closeCount, apply: () => applyFirstOpenRds0014(target, reviewed.planSha256, env, { now, connect: connection }) };
}

test("offline plan pins the CA and all prior migration checksums; apply checks scope before opening", async () => {
  assert.equal(unbound.plan.priorLedger.length, 13);
  assert.equal(unbound.plan.priorLedger.at(-2).checksum, "62798f447a16561d5e979db492f0a4b5e43f471f7b441c0bced74cc335b90f05");
  assert.equal(unbound.plan.priorLedger.at(-1).checksum, "fcbacf868b60ace6274aac54ca0a4dd54f01eceacfcc50fe62bb191ca99ef963");
  assert.equal(unbound.plan.migration.checksum, "058745b05fba75c5a92823a816a71dfc8545d57fb929f10c53cbb4d115dd80dd");
  assert.equal(unbound.plan.ca.region, "ca-central-1");
  assert.equal(unbound.plan.ca.rootCount, 3);
  assert.notEqual(unbound.planSha256, reviewed.planSha256);
  assert.doesNotMatch(JSON.stringify(reviewed), /synthetic-only|postgresql:\/\//);
  let connections = 0;
  const connect = async () => { connections++; throw Error("unexpected"); };
  await assert.rejects(planFirstOpenRds0014({ ...target, host: "tenant.neon.tech" }), /_BINDING$/);
  await assert.rejects(applyFirstOpenRds0014(target, unbound.planSha256, env, { now, connect }), /_REVIEW_DIGEST$/);
  await assert.rejects(applyFirstOpenRds0014(target, reviewed.planSha256, env, { now: () => Date.parse(target.approvedUntil), connect }),
    /_APPROVAL_WINDOW$/);
  await assert.rejects(applyFirstOpenRds0014(target, reviewed.planSha256, {
    ...env, TECHLONG_FIRST_OPEN_RDS_0014_MIGRATOR_URL: env.TECHLONG_FIRST_OPEN_RDS_0014_MIGRATOR_URL.replace("verify-full", "require"),
  }, { now, connect }), /_TARGET_INVALID$/);
  await assert.rejects(applyFirstOpenRds0014(target, reviewed.planSha256, {
    ...env, TECHLONG_FIRST_OPEN_RDS_0014_MIGRATOR_URL: env.TECHLONG_FIRST_OPEN_RDS_0014_MIGRATOR_URL.replace(controlDatabaseRoles.migrator, controlDatabaseRoles.web),
  }, { now, connect }), /_LOGIN$/);
  await assert.rejects(applyFirstOpenRds0014(target, reviewed.planSha256, { DATABASE_URL: env.DATABASE_URL }, { now, connect }),
    /_TARGET_INVALID$/);
  assert.equal(connections, 0);
});

test("only unchanged SQL 0014 and its ledger row share the commit; a second native session reads it", async () => {
  const actual = fixture();
  assert.equal((await actual.apply()).outcome, "applied");
  const [write, reader] = actual.sessions.map(session => session.trace);
  assert.equal(actual.closeCount(), 2);
  assert.equal(write[0], "BEGIN");
  assert.equal(write.at(-1), "COMMIT");
  assert.ok(write.findIndex(sql => sql.startsWith("LOCK TABLE")) < write.indexOf(fixedSql));
  assert.equal(write.filter(sql => sql === fixedSql).length, 1);
  assert.equal(write.filter(sql => sql.startsWith("INSERT INTO public.schema_migrations")).length, 1);
  assert.equal(reader[0], "BEGIN READ ONLY");
  assert.equal(reader.at(-1), "ROLLBACK");
  assert.ok(reader.every(sql => !/^ALTER TABLE|^INSERT INTO|^COMMIT/.test(sql)));
});

test("matching prior 0014 is observed without replay; ledger or catalog drift stops before SQL", async () => {
  const applied = fixture({ initialApplied: true });
  assert.equal((await applied.apply()).outcome, "already_applied");
  assert.ok(applied.sessions.every(({ trace }) => trace.every(sql => sql !== fixedSql && !sql.startsWith("INSERT"))));
  for (const [options, reason] of [
    [{ ledgerDrift: rows => rows.map((row, i) => i === 11 ? { ...row, checksum: "changed" } : row) }, /_LEDGER$/],
    [{ ledgerDrift: rows => [...rows, { filename: "0015_extra.sql", checksum: "changed" }] }, /_LEDGER$/],
    [{ structureDrift: rows => rows.slice(1) }, /_COLUMNS$/],
    [{ identityDrift: { roleOid: "16386" } }, /_SESSION$/],
    [{ identityDrift: { tls: false } }, /_SESSION$/],
    [{ locked: true }, /_LOCK$/],
    [{ wrongOwner: true }, /_OWNERSHIP$/],
  ]) {
    const attempt = fixture(options);
    await assert.rejects(attempt.apply(), reason);
    assert.equal(attempt.sessions.length, 1);
    const [{ trace }] = attempt.sessions;
    assert.equal(trace.at(-1), "ROLLBACK");
    assert.ok(!trace.includes(fixedSql));
  }
});

test("write failure rolls back; uncertain commit and failed independent readback never replay", async () => {
  for (const [options, reason, sessions, finalCommand] of [
    [{ fail: sql => sql === fixedSql }, /_WRITE_UNCONFIRMED$/, 1, "ROLLBACK"],
    [{ fail: sql => sql === "COMMIT" }, /_COMMIT_UNCONFIRMED$/, 1, "COMMIT"],
    [{ readbackFail: true }, /_COMMITTED_READBACK_UNCONFIRMED$/, 2, "COMMIT"],
  ]) {
    const attempt = fixture(options);
    await assert.rejects(attempt.apply(), reason);
    assert.equal(attempt.sessions.length, sessions);
    assert.equal(attempt.closeCount(), sessions);
    assert.equal(attempt.sessions[0].trace.at(-1), finalCommand);
    assert.equal(attempt.sessions.flatMap(({ trace }) => trace).filter(sql => sql === fixedSql).length, 1);
  }
});

test("grants preserve approval/dispatch, child claim/activation and independent readback by role", async () => {
  const plan = firstOpenRdsControlGrantPlan();
  assert.equal(plan.sha256, createHash("sha256").update(plan.sql).digest("hex"));
  assert.deepEqual(plan, firstOpenRdsControlGrantPlan());
  assert.ok(plan.sql.startsWith("BEGIN;\n"));
  assert.ok(plan.sql.endsWith("COMMIT;\n"));
  const grants = plan.sql.split("\n").filter(line => line.startsWith("GRANT"));
  const has = (role, verb, table, column) => grants.some(line => {
    const match = /^GRANT (SELECT|INSERT|UPDATE) \(([^)]+)\) ON TABLE ([a-z_.]+) TO "([a-z_0-9]+)";$/.exec(line);
    return match && match[1] === verb && match[3] === table && match[4] === role && match[2].split(", ").includes(column);
  });
  const { web, writer, reader, stripeWebhook, migrator } = controlDatabaseRoles;
  const required = [
    [web, "INSERT", "public.first_open_executions", "dispatch_kind"],
    [web, "UPDATE", "public.first_open_executions", "dispatch_host_task_definition_arn"],
    [web, "UPDATE", "public.first_open_executions", "dispatch_child_token_sha256"],
    [web, "UPDATE", "public.first_open_executions", "dispatch_child_exit_signal"],
    [web, "SELECT", "public.first_open_execution_events", "error_code"],
    [writer, "UPDATE", "public.deployment_jobs", "lease_token"],
    [writer, "INSERT", "public.first_open_execution_events", "status"],
    [writer, "UPDATE", "public.app_instances", "provisioned_at"],
    [writer, "INSERT", "deployment_release.instance_state", "last_evidence"],
    [reader, "SELECT", "public.first_open_executions", "dispatch_child_token_sha256"],
    [reader, "SELECT", "deployment_release.instance_state", "revision"],
  ];
  for (const rule of required) assert.ok(has(...rule), rule.join(" "));
  const forbidden = [
    [web, "UPDATE", "public.deployment_jobs", "lease_token"],
    [web, "UPDATE", "public.first_open_executions", "dispatch_task_arn"],
    [web, "UPDATE", "public.app_instances", "provisioned_at"],
    [writer, "UPDATE", "public.first_open_executions", "dispatch_child_exit_signal"],
    [writer, "UPDATE", "public.first_open_executions", "dispatch_outcome"],
    [writer, "UPDATE", "public.users", "is_platform_admin"],
    [reader, "SELECT", "public.user_credentials", "password_hash"],
  ];
  for (const rule of forbidden) assert.ok(!has(...rule), rule.join(" "));
  assert.ok(grants.every(line => !line.includes(`"${migrator}"`) && !line.includes(`"${stripeWebhook}"`)));
  assert.ok(grants.every(line => !line.endsWith(`TO "${reader}";`) || /^GRANT (SELECT|CONNECT|USAGE)\b/.test(line)));
  assert.ok(grants.every(line => !/\b(ALL PRIVILEGES|DELETE|TRUNCATE|WITH GRANT OPTION|PUBLIC)\b/.test(line)));
  assert.match(plan.sql, /FIRST_OPEN_CONTROL_READER_WRITE_PRIVILEGE/);
  assert.match(plan.sql, /pg_auth_members/);
  assert.deepEqual(plan.stripeRoutineGrants[stripeWebhook].map(routine => routine.split("(")[0]), ["webhook_order", "complete"]);
  assert.deepEqual(plan.stripeRoutineGrants[web].map(routine => routine.split("(")[0]), ["reserve", "attach", "read_order", "read_billing_order"]);
  assert.deepEqual(plan.migratorRequires.tableOwnership, ["public.first_open_executions", "public.first_open_execution_events", "public.schema_migrations"]);
});

test("each candidate column exists in the fixed SQL source catalog", async () => {
  const sources = [
    ["public", "../db/postgres-schema.sql"], ["deployment_release", "../ops/releases/schema.draft.sql"],
  ];
  const known = new Map();
  for (const [schema, file] of sources) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    for (const [, relation, body] of source.matchAll(/CREATE TABLE ([a-z_.]+) \(([\s\S]+?)\n\);/g)) {
      const table = relation.includes(".") ? relation : `${schema}.${relation}`;
      const fields = Array.from(body.matchAll(/^  ([a-z_][a-z_0-9]*) (?:text|integer|bigint|jsonb|smallint|boolean|uuid|timestamptz|oid)\b/gm), match => match[1]);
      known.set(table, new Set(fields));
    }
    for (const [, relation, body] of source.matchAll(/ALTER TABLE ([a-z_.]+)([\s\S]+?);/g)) {
      const table = relation.includes(".") ? relation : `${schema}.${relation}`;
      for (const [, column] of body.matchAll(/ADD COLUMN ([a-z_][a-z_0-9]*)\b/g)) known.get(table)?.add(column);
    }
  }
  for (const [, fields, table] of firstOpenRdsControlGrantPlan().sql.matchAll(/^GRANT (?:SELECT|INSERT|UPDATE) \(([^)]+)\) ON TABLE ([a-z_.]+) TO/gm)) {
    for (const field of fields.split(", ")) assert.ok(known.get(table)?.has(field), `${table}.${field}`);
  }
});
