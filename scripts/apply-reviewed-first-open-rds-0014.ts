import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readRdsControlDatabaseTarget, rdsControlPoolOptions } from "../db/postgres-rds.ts";
import { checkRdsCaBundle, checkRdsCaBytes } from "../ops/platform-hosting-v1/rds-ca.mjs";
import { migrationChecksum, normalizeMigrationSql } from "./migration-checksum.mjs";
import { isFirstOpenSharedRdsEndpoint } from "../lib/deployments/execution/first-open-shared-rds.mjs";

const region = "ca-central-1";
const database = "techlong_control";
const username = "techlong_saas_control_migrator";
const engine = 160014;
const host = /^techlong-sandbox-control-pg16\.[a-z0-9]{1,63}\.ca-central-1\.rds\.amazonaws\.com$/;
const digest = /^[a-f0-9]{64}$/;
const caPath = new URL("../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt", import.meta.url);
const catalog = [
  ["0001_local_auth.sql", "c9bc42440c3fb8e71fd6ff8a46d82f19766dd3214c365ae26b34ea0bd56c6d1a"],
  ["0002_app_instance_deployment_planning.sql", "f7add4988ce35cb04bf5edc6855e7bf615899e6ddd4ea122a2eed025128d69ad"],
  ["0003_deployment_execution_foundation.sql", "ba1ba68ec2d4a3c85124b1ccdfd3f19188bca84b9f4a9013e70c7727231dd6bd"],
  ["0004_aws_sandbox_worker.sql", "523e35a9b326367747aba794b6acf3f8790108fef32f3b0a41e77503b6eb242d"],
  ["0005_tenant_resource_lifecycle.sql", "bd36678d6e6f0030c0254475b6a21be89a1adebea8883b99f2ce2014e9f60e05"],
  ["0006_deployment_lease_fencing.sql", "b6b48b8d0c298d354909a335cc91205632a6fa28097c0e901e734fb8ebcd0574"],
  ["0007_external_ownership_epoch_cleanup_phases.sql", "402b083c10f2740c6c3ac8089b0b4d0bf47e26acad4ac0cbc70ec86fa11e1540"],
  ["0008_shared_cell_admission_fence.sql", "0b8c161c4ba7e9f9cd9154ba9f008ec534b4b8b97023de9b8f8a63f8d2756c90"],
  ["0009_shared_cell_author_compensation_persistence.sql", "fc17718d26a2bdb1ee10d2ca54ea6e11c2a6f1c64aa39a082bfc6ceb43079394"],
  ["0010_shared_cell_author_compensation_grant_lifecycle.sql", "f5005980f85eda69d92e1774150fcdeafba3411355694aa7714096eb8a5b5c86"],
  ["0011_first_open_execution_approval.sql", "f689290573ae3aecdff5d775c3131062ccb0a8eb200b3b0ca2c4a6a960433198"],
  ["0012_first_open_dispatch.sql", "62798f447a16561d5e979db492f0a4b5e43f471f7b441c0bced74cc335b90f05"],
  ["0013_first_open_dispatch_task_definition.sql", "fcbacf868b60ace6274aac54ca0a4dd54f01eceacfcc50fe62bb191ca99ef963"],
  ["0014_first_open_web_child_dispatch.sql", "058745b05fba75c5a92823a816a71dfc8545d57fb929f10c53cbb4d115dd80dd"],
] as const;
const target = catalog[catalog.length - 1];
const oldDispatchColumns = [
  ["dispatch_started_at", "bigint"], ["dispatch_token", "text"], ["dispatch_outcome", "text"],
  ["dispatch_task_arn", "text"], ["dispatch_task_definition_arn", "text"],
] as const;
const newDispatchColumns = [
  ["dispatch_kind", "text"], ["dispatch_host_task_arn", "text"], ["dispatch_host_task_definition_arn", "text"],
  ["dispatch_child_pid", "integer"], ["dispatch_child_token_sha256", "text"], ["dispatch_child_exit_at", "bigint"],
  ["dispatch_child_exit_code", "integer"], ["dispatch_child_exit_signal", "text"],
] as const;
const dispatchConstraints = [
  ["first_open_executions", "first_open_executions_dispatch_check", "c"],
  ["first_open_executions", "first_open_executions_dispatch_task_definition_check", "c"],
  ["first_open_executions", "first_open_executions_dispatch_task_arn_key", "u"],
  ["first_open_execution_events", "first_open_execution_events_error_code_check", "c"],
  ["first_open_executions", "first_open_executions_child_dispatch_check", "c"],
] as const;

type Row = Record<string, unknown>;
type Client = {
  query(text: string, values?: unknown[]): Promise<{ rows: Row[]; command?: string }>;
  end(): Promise<void>;
};
type Binding = { host: string; databaseOid: string; migratorRoleOid: string; approvedUntil: string };
type Connect = (options: ReturnType<typeof rdsControlPoolOptions>) => Promise<Client>;
type Env = Readonly<Record<string, string | undefined>>;
type PortableTarget = { region: string; instanceId: string; caSha256: string };

function fail(code: string): never {
  throw Error(`FIRST_OPEN_RDS_0014_${code}`);
}

function approvedBinding(input: unknown, portable?: PortableTarget): Binding {
  const value = input as Binding | null;
  const oid = (item: unknown) => typeof item === "string" && /^[1-9][0-9]{0,9}$/.test(item) && Number(item) <= 0xffffffff;
  const utc = value?.approvedUntil;
  if (!value || Object.keys(value).sort().join(",") !== "approvedUntil,databaseOid,host,migratorRoleOid" ||
    typeof value.host !== "string" || !(portable ? isFirstOpenSharedRdsEndpoint(value.host, portable.instanceId, portable.region) : host.test(value.host)) ||
    !oid(value.databaseOid) || !oid(value.migratorRoleOid) ||
    typeof utc !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(utc) ||
    Number.isNaN(Date.parse(utc)) || new Date(utc).toISOString() !== utc) fail("BINDING");
  return { host: value.host, databaseOid: value.databaseOid, migratorRoleOid: value.migratorRoleOid, approvedUntil: utc };
}

async function migrationPlan(binding?: Binding, portable?: PortableTarget) {
  let statement = "";
  for (const [filename, checksum] of catalog) {
    const source = await readFile(new URL(`../db/postgres-migrations/${filename}`, import.meta.url), "utf8");
    if (migrationChecksum(source) !== checksum) fail("LOCAL_CHECKSUM");
    if (filename === target[0]) statement = normalizeMigrationSql(source);
  }
  if (portable && (!binding || !digest.test(portable.caSha256))) fail("PORTABLE_CA_BINDING");
  const ca = portable ? { region: portable.region, sha256: portable.caSha256, rootCount: 3 } : await checkRdsCaBundle(fileURLToPath(caPath));
  const plan = {
    operation: portable ? "techlong/platform-control-rds-0014/v1" : "techlong/sandbox-first-open-rds-0014/v1",
    region: portable?.region ?? region, database, username, engine, ca,
    priorLedger: catalog.slice(0, -1).map(([filename, checksum]) => ({ filename, checksum })),
    migration: { filename: target[0], checksum: target[1] },
    maxConnections: 2,
    ...(binding && { binding }),
  };
  return { statement, plan, planSha256: createHash("sha256").update(JSON.stringify(plan)).digest("hex") };
}

export async function planFirstOpenRds0014(input?: unknown, portable?: PortableTarget) {
  const { plan, planSha256 } = await migrationPlan(input === undefined ? undefined : approvedBinding(input, portable), portable);
  return { plan, planSha256 };
}

export async function verifyFirstOpenRds0014Catalog(client: Client,
  later: readonly { filename: string; checksum: string }[] = []) {
  if (!await checkLedger(client, later)) fail("LEDGER");
  await checkStructure(client, true);
}

const identity = `SELECT current_database() AS database, d.oid::text AS "databaseOid",
  current_user AS username, session_user AS login, a.oid::text AS "roleOid", a.rolcanlogin AS "canLogin",
  a.rolsuper OR a.rolcreatedb OR a.rolcreaterole OR a.rolreplication OR a.rolbypassrls OR EXISTS
    (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = a.oid) AS privileged,
  current_setting('server_version_num')::integer AS engine, current_setting('transaction_read_only') AS "readOnly",
  pg_catalog.pg_is_in_recovery() AS "inRecovery", pg_catalog.inet_server_port() AS port,
  COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()), false) AS tls
FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles a ON a.rolname = current_user
WHERE d.datname = current_database()`;
const ledgerRead = "SELECT filename, checksum FROM public.schema_migrations ORDER BY filename COLLATE \"C\"";
const columnsRead = `SELECT attname AS name, pg_catalog.format_type(atttypid, atttypmod) AS type,
  NOT attnotnull AND NOT atthasdef AS "optional"
FROM pg_catalog.pg_attribute
WHERE attrelid = 'public.first_open_executions'::regclass AND attnum > 0 AND NOT attisdropped AND attname = ANY($1::text[])`;
const constraintsRead = `SELECT t.relname AS relation, c.conname AS name, c.contype AS type, c.convalidated AS validated,
  pg_catalog.pg_get_constraintdef(c.oid) AS definition
FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
WHERE c.conrelid IN ('public.first_open_executions'::regclass, 'public.first_open_execution_events'::regclass)
  AND c.conname = ANY($1::text[])`;
const ownershipRead = `SELECT count(*)::integer = 3 AS owned
FROM pg_catalog.pg_class
WHERE oid IN ('public.schema_migrations'::regclass, 'public.first_open_executions'::regclass,
  'public.first_open_execution_events'::regclass)
  AND relkind = 'r' AND relowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)`;

async function checkIdentity(client: Client, binding: Binding, readOnly: boolean) {
  const { rows } = await client.query(identity);
  const row = rows[0];
  if (rows.length !== 1 || row.database !== database || row.databaseOid !== binding.databaseOid || row.username !== username ||
    row.login !== username || row.roleOid !== binding.migratorRoleOid || row.canLogin !== true || row.privileged !== false ||
    row.engine !== engine || row.port !== 5432 || row.inRecovery !== false || row.tls !== true ||
    row.readOnly !== (readOnly ? "on" : "off")) fail("SESSION");
}

async function checkLedger(client: Client, later: readonly { filename: string; checksum: string }[] = []) {
  const { rows } = await client.query(ledgerRead);
  const expected = [...catalog, ...later.map(row => [row.filename, row.checksum])];
  const counts = later.length ? [expected.length] : [catalog.length - 1, catalog.length];
  if (!counts.includes(rows.length) ||
    rows.some((row, index) => row.filename !== expected[index][0] || row.checksum !== expected[index][1])) fail("LEDGER");
  return rows.length === expected.length;
}

async function checkStructure(client: Client, upgraded: boolean) {
  const { rows: columns } = await client.query(columnsRead, [[...oldDispatchColumns, ...newDispatchColumns].map(([name]) => name)]);
  const expectedColumns = upgraded ? [...oldDispatchColumns, ...newDispatchColumns] : oldDispatchColumns;
  if (columns.length !== expectedColumns.length || expectedColumns.some(([name, type]) =>
    !columns.some(row => row.name === name && row.type === type && row.optional === true))) fail("COLUMNS");
  const { rows: constraints } = await client.query(constraintsRead, [dispatchConstraints.map(([, name]) => name)]);
  const expectedConstraints = upgraded ? dispatchConstraints : dispatchConstraints.slice(0, -1);
  if (constraints.length !== expectedConstraints.length || expectedConstraints.some(([relation, name, type]) =>
    !constraints.some(row => row.relation === relation && row.name === name && row.type === type && row.validated === true &&
      typeof row.definition === "string" && (
        type === "u" ? row.definition === "UNIQUE (dispatch_task_arn)" :
        name.endsWith("_error_code_check") ? row.definition.includes("CHILD_PROCESS_CREATION_FAILED") === upgraded :
        name.endsWith("_task_definition_check") ? row.definition.includes("dispatch_task_definition_arn") :
        row.definition.includes("web_child") === upgraded
      )))) fail("CONSTRAINTS");
}

async function nativeConnect(options: ReturnType<typeof rdsControlPoolOptions>): Promise<Client> {
  const { Client } = createRequire(import.meta.url)("pg") as {
    Client: new (config: Record<string, unknown>) => Client & { connect(): Promise<void> };
  };
  const client = new Client({ ...options, application_name: "techlong-first-open-rds-0014",
    statement_timeout: 15_000, query_timeout: 17_000, lock_timeout: 3_000, idle_in_transaction_session_timeout: 15_000,
    options: "-c search_path=pg_catalog,public" });
  try { await client.connect(); }
  catch { await client.end().catch(() => {}); fail("CONNECTION"); }
  return client;
}

export async function applyFirstOpenRds0014(input: unknown, approvedSha256: string, env: Env,
  { connect = nativeConnect, now = Date.now, portable }: { connect?: Connect; now?: () => number;
    portable?: PortableTarget & { caFile: string } } = {}) {
  const binding = approvedBinding(input, portable);
  const { statement, planSha256 } = await migrationPlan(binding, portable);
  if (!digest.test(approvedSha256) || approvedSha256 !== planSha256) fail("REVIEW_DIGEST");
  const assertBeforeDeadline = () => {
    const remaining = Date.parse(binding.approvedUntil) - now();
    if (!Number.isFinite(remaining) || remaining <= 0 || remaining > 2 * 60 * 60_000) fail("APPROVAL_WINDOW");
  };
  assertBeforeDeadline();
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") fail("TLS");
  const connection = readRdsControlDatabaseTarget({
    AWS_REGION: portable?.region ?? region, TECHLONG_SAAS_CONTROL_RDS_HOST: binding.host, TECHLONG_SAAS_CONTROL_RDS_DATABASE: database,
    TECHLONG_SAAS_CONTROL_RDS_URL: env.TECHLONG_FIRST_OPEN_RDS_0014_MIGRATOR_URL,
  });
  if (connection.user !== username) fail("LOGIN");
  const ca = await readFile(portable?.caFile ?? caPath, "utf8");
  if (portable) checkRdsCaBytes(ca, { region: portable.region, expectedSha256: portable.caSha256 });
  const options = rdsControlPoolOptions(connection, ca);
  let write: Client | undefined;
  let state: "pending" | "transaction" | "commit-issued" | "committed" = "pending";
  let alreadyApplied = false;
  try {
    assertBeforeDeadline();
    write = await connect(options);
    assertBeforeDeadline();
    await write.query("BEGIN");
    state = "transaction";
    await write.query("SET LOCAL search_path = pg_catalog, public");
    await checkIdentity(write, binding, false);
    const { rows } = await write.query("SELECT pg_catalog.pg_try_advisory_xact_lock(1246841221, 1245955122) AS acquired");
    if (rows.length !== 1 || rows[0].acquired !== true) fail("LOCK");
    const { rows: ownership } = await write.query(ownershipRead);
    if (ownership.length !== 1 || ownership[0].owned !== true) fail("OWNERSHIP");
    // The decisive work starts with locks on all three relations. Those locks
    // also serialize ledger readback with the two altered tables.
    await write.query("LOCK TABLE public.schema_migrations, public.first_open_executions, public.first_open_execution_events IN ACCESS EXCLUSIVE MODE");
    alreadyApplied = await checkLedger(write);
    await checkStructure(write, alreadyApplied);
    if (!alreadyApplied) {
      assertBeforeDeadline();
      await write.query(statement);
      await write.query(`INSERT INTO public.schema_migrations (filename, checksum, applied_at)
        VALUES ($1, $2, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)`, [...target]);
      if (!await checkLedger(write)) fail("LEDGER");
      await checkStructure(write, true);
    }
    assertBeforeDeadline();
    state = "commit-issued";
    const result = await write.query("COMMIT");
    if (result.command !== "COMMIT") fail("COMMIT_UNCONFIRMED");
    state = "committed";
  } catch (error) {
    if (state === "commit-issued") fail("COMMIT_UNCONFIRMED");
    if (state === "transaction") await write?.query("ROLLBACK").catch(() => {});
    if (error instanceof Error && /^FIRST_OPEN_RDS_0014_[A-Z_]+$/.test(error.message)) throw error;
    fail("WRITE_UNCONFIRMED");
  } finally {
    await write?.end().catch(() => {});
  }

  let reader: Client | undefined;
  try {
    assertBeforeDeadline();
    reader = await connect(options);
    assertBeforeDeadline();
    await reader.query("BEGIN READ ONLY");
    await reader.query("SET LOCAL search_path = pg_catalog, public");
    await checkIdentity(reader, binding, true);
    if (!await checkLedger(reader)) fail("LEDGER");
    await checkStructure(reader, true);
    await reader.query("ROLLBACK");
    return { outcome: alreadyApplied ? "already_applied" : "applied", planSha256, migration: catalog[catalog.length - 1] };
  } catch {
    fail("COMMITTED_READBACK_UNCONFIRMED");
  } finally {
    await reader?.end().catch(() => {});
  }
}

async function main() {
  const args = process.argv.slice(2);
  const targetIndex = args.indexOf("--target");
  const path = targetIndex < 0 ? undefined : args.splice(targetIndex, 2)[1];
  if (targetIndex >= 0 && !path) fail("ARGUMENTS");
  const [mode = "--plan", file, sha256, ...extra] = args;
  if (extra.length || (mode !== "--plan" && mode !== "--apply") || (mode === "--apply" ? !file || !sha256 : !!sha256)) fail("ARGUMENTS");
  const binding: unknown = file ? JSON.parse(await readFile(file, "utf8")) : undefined;
  let portable: (PortableTarget & { caFile: string }) | undefined;
  if (path) {
    const { readPermanentTarget } = await import("../ops/platform-hosting-deploy-v1/permanent-target.mjs");
    const { scope, rds } = readPermanentTarget(JSON.parse(await readFile(path, "utf8")));
    const caFile = process.env.TECHLONG_PLATFORM_RDS_CA_FILE;
    if (mode === "--apply" && !caFile) fail("PORTABLE_CA_FILE");
    portable = { region: scope.region, instanceId: rds.identifier, caSha256: rds.ca.sha256, caFile: caFile ?? "" };
  }
  const result = mode === "--apply"
    ? await applyFirstOpenRds0014(binding, sha256, process.env, { portable })
    : await planFirstOpenRds0014(binding, portable);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    const message = error instanceof Error && /^(FIRST_OPEN_RDS_0014_[A-Z_0-9]+|SAAS_CONTROL_RDS_[A-Z_]+)$/.test(error.message)
      ? error.message : "FIRST_OPEN_RDS_0014_LOCAL_INPUT";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
