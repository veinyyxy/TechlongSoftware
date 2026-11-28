import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { FIRST_OPEN_BASELINE_BINDING } from "../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { dispatchEcsFirstOpen, isFirstOpenDispatchSelection } from "../lib/deployments/execution/ecs-first-open-dispatch.ts";
import { createFirstOpenChildDispatchStore, createFirstOpenDispatchStore } from "../lib/deployments/execution/ecs-first-open-dispatch-store.ts";
import { createFirstOpenAdminStore } from "../lib/deployments/first-open-admin-store.ts";

const id = "exec_" + "a".repeat(32);
const account = "arn:aws:ecs:ca-central-1:123456789012";
const placement = { clusterArn: account + ":cluster/fixture-first-open", taskDefinitionArn: account + ":task-definition/fixture-first-open:9",
  subnetIds: ["subnet-0123abcd"], securityGroupIds: ["sg-0123abcd"], containerName: "first-open" };
const taskArn = account + ":task/fixture-first-open/" + "b".repeat(32);
const selection = { jobId: "job_" + "c".repeat(24), instanceId: "app_fixture_first_open", workspaceId: "workspace_fixture",
  releaseId: "release_" + "d".repeat(32), reviewSha256: "e".repeat(64), hostname: "first-open.sandbox.techlong.cloud" };
const fields = ["jobId", "instanceId", "workspaceId", "releaseId", "reviewSha256", "hostname"];
const expected = fields.map(key => selection[key]);
const launchResponse = { tasks: [{ taskArn, taskDefinitionArn: placement.taskDefinitionArn, clusterArn: placement.clusterArn }] };
const acknowledged = { status: "acknowledged", taskArn };

function fakeControlDb({ historical = false } = {}) {
  const calls = [];
  let reserved = historical;
  let record = historical ? { ...acknowledged, definition: null } : { status: "waiting", taskArn: null, definition: null };
  const store = createFirstOpenDispatchStore({
    prepare(sql) {
      return { bind(...args) {
        assert.equal(args[0], id);
        return { async first() {
          if (sql.startsWith("WITH eligible")) {
            calls.push("reserve");
            assert.equal(args[1], FIRST_OPEN_BASELINE_BINDING.jobId);
            assert.match(sql, /job\.id = \$3 AND instance\.id = \$4 AND instance\.workspace_id = \$5/);
            assert.match(sql, /execution\.release_id = \$6 AND execution\.review_sha256 = \$7/);
            assert.match(sql, /instance\.slug \|\| '\.sandbox\.techlong\.cloud' = \$8/);
            assert.match(sql, /FOR SHARE OF instance, deployment, job, purchase, payment/);
            assert.match(sql, /UPDATE first_open_executions execution SET dispatch_token = execution\.id, dispatch_started_at = timed\.at[\s\S]*?execution\.job_id = \$3 AND execution\.instance_id = \$4/);
            if (reserved || (args[2] !== null && !expected.every((value, index) => args[index + 2] === value))) return null;
            reserved = true;
            return { execution_id: id };
          }
          if (sql.startsWith("WITH observed")) {
            calls.push("finish");
            assert.match(sql, /dispatch_task_definition_arn = \$4/);
            assert.match(sql, /execution\.dispatch_outcome IS NULL/);
            record = { status: args[1], taskArn: args[2], definition: args[3] };
            return { execution_id: id };
          }
          calls.push("read");
          assert.doesNotMatch(sql, /UPDATE|INSERT|dispatch_task_definition_arn/);
          return { status: record.status, taskArn: record.taskArn };
        } };
      } };
    },
  });
  return { calls, store, record: () => record };
}

test("the launch selection accepts exactly the reviewed held-job scope", () => {
  assert.equal(isFirstOpenDispatchSelection(selection), true);
  for (const value of [null, [], { ...selection, executionId: id }, { ...selection, hostname: "elsewhere.invalid" },
    { ...selection, reviewSha256: "A".repeat(64) }, { ...selection, jobId: id }, Object.create(selection),
    { ...selection, hostname: selection.hostname + "\n" }, { ...selection, workspaceId: " " + selection.workspaceId },
    Object.defineProperty({ ...selection }, "hostname", { enumerable: false })]) {
    assert.equal(isFirstOpenDispatchSelection(value), false);
  }
});

test("mismatched durable approval selection never launches or consumes a matching future reservation", async () => {
  const f = fakeControlDb();
  const ecs = { async runTask() { assert.fail("foreign approval reached ECS"); } };
  const wrong = ["job_" + "9".repeat(24), "app_different", "workspace_different", "release_" + "8".repeat(32),
    "7".repeat(64), "other.sandbox.techlong.cloud"];
  for (const [index, field] of fields.entries()) {
    const result = await dispatchEcsFirstOpen(id, { ...placement, selection: { ...selection, [field]: wrong[index] } }, { store: f.store, ecs });
    assert.deepEqual(result, { executionId: id, status: "waiting", taskArn: null });
  }
  assert.equal(f.calls.filter(call => call === "finish").length, 0);
  let launches = 0;
  const once = { async runTask() { launches++; return launchResponse; } };
  const launch = () => dispatchEcsFirstOpen(id, { ...placement, selection }, { store: f.store, ecs: once });
  await Promise.all([launch(), launch()]);
  assert.equal(launches, 1);
  assert.deepEqual(f.record(), { ...acknowledged, definition: placement.taskDefinitionArn });
  assert.deepEqual(await launch(), { executionId: id, ...acknowledged });
  assert.equal(launches, 1);
});

test("only a provider ACK for the exact task definition records its revision", async () => {
  for (const [status, response] of [
    ["unknown", { tasks: [{ ...launchResponse.tasks[0], taskDefinitionArn: account + ":task-definition/fixture-first-open:8" }] }],
    ["failed", { failures: [{ reason: "MISSING" }] }],
  ]) {
    const f = fakeControlDb();
    assert.deepEqual(await dispatchEcsFirstOpen(id, placement, { store: f.store, ecs: { async runTask() { return response; } } }),
      { executionId: id, status, taskArn: null });
    assert.deepEqual(f.record(), { status, taskArn: null, definition: null });
    assert.equal(await f.store.finish(id, { status, taskArn: null }, placement.taskDefinitionArn), false);
    assert.equal(await f.store.finish(id, acknowledged, placement.taskDefinitionArn.replace("123456789012", "234567890123")), false);
    assert.equal(f.calls.filter(call => call === "finish").length, 1);
  }
  const old = fakeControlDb({ historical: true });
  assert.deepEqual(await dispatchEcsFirstOpen(id, placement, { store: old.store, ecs: { async runTask() { assert.fail("historical ACK replayed"); } } }),
    { executionId: id, ...acknowledged });
  assert.equal(old.record().definition, null);
});

test("the forward task definition migration and baseline preserve historical null revisions", async () => {
  const [migration, baseline, schema] = await Promise.all([
    "../db/postgres-migrations/0013_first_open_dispatch_task_definition.sql", "../db/postgres-schema.sql", "../db/postgres-schema.ts",
  ].map(path => readFile(new URL(path, import.meta.url), "utf8")));
  const normalize = text => text.replaceAll("\r\n", "\n").trim();
  assert.ok(normalize(baseline).includes(normalize(migration)));
  assert.match(migration, /ADD COLUMN dispatch_task_definition_arn text,/);
  assert.match(migration, /dispatch_task_definition_arn IS NULL\s+OR \(dispatch_outcome = 'acknowledged' AND dispatch_task_arn IS NOT NULL/);
  assert.match(migration, /split_part\(dispatch_task_definition_arn, ':', 4\) = split_part\(dispatch_task_arn, ':', 4\)/);
  assert.doesNotMatch(migration, /\bUPDATE\b|\bDELETE\b/);
  assert.match(schema, /dispatchTaskDefinitionArn: text\("dispatch_task_definition_arn"\)/);
});

test("the forward child migration preserves legacy ARN uniqueness and supports separate records on one Web host", async () => {
  const [migration, baseline, schema] = await Promise.all([
    "../db/postgres-migrations/0014_first_open_web_child_dispatch.sql", "../db/postgres-schema.sql", "../db/postgres-schema.ts",
  ].map(path => readFile(new URL(path, import.meta.url), "utf8")));
  const normalize = text => text.replaceAll("\r\n", "\n").trim();
  assert.ok(normalize(baseline).includes(normalize(migration)));
  assert.match(baseline, /ADD COLUMN dispatch_task_arn text UNIQUE/);
  assert.match(migration, /ADD COLUMN dispatch_host_task_arn text,/);
  assert.match(migration, /dispatch_kind = 'web_child' AND dispatch_task_arn IS NULL AND dispatch_task_definition_arn IS NULL/);
  assert.match(migration, /dispatch_child_token_sha256 ~ '\^\[a-f0-9\]\{64\}\$'/);
  assert.doesNotMatch(migration, /\bUPDATE\b|\bDELETE\b/);
  assert.match(schema, /dispatchHostTaskArn: text\("dispatch_host_task_arn"\),/);
});

test("the Web child store consumes one reservation per execution and binds all receipts to the exact process proof", async () => {
  const anotherId = "exec_" + "7".repeat(32);
  const host = { taskArn: account + ":task/web/" + "8".repeat(32), taskDefinitionArn: account + ":task-definition/web:10" };
  const anotherHost = { ...host, taskArn: account + ":task/web/" + "6".repeat(32) };
  const proof = { pid: 42, tokenSha256: "a".repeat(64) };
  const rows = new Map([[id, { owner: null }], [anotherId, { owner: null }]]);
  const db = { prepare(sql) { return { bind(executionId, ...args) { return { async first() {
    const row = rows.get(executionId);
    if (sql.startsWith("WITH eligible")) {
      assert.match(sql, /dispatch_kind = 'web_child'/);
      assert.match(sql, /dispatch_started_at IS NULL[\s\S]+UPDATE[\s\S]+dispatch_started_at IS NULL/);
      assert.match(sql, /dispatch_host_task_arn = \$9, dispatch_host_task_definition_arn = \$10/);
      assert.match(sql, /SELECT id, 2, 'task_start', 'started'/);
      if (!row || row.owner) return null;
      row.owner = args.slice(-2);
    } else if (sql.includes("SET dispatch_outcome")) {
      assert.match(sql, /dispatch_outcome IS NULL/);
      assert.match(sql, /dispatch_host_task_arn = \$2[\s\S]+dispatch_host_task_definition_arn = \$3/);
      assert.match(sql, /SELECT id, 3, 'task_start'/);
      if (!row?.owner || row.outcome || row.owner.some((field, index) => field !== args[index])) return null;
      row.outcome = args.slice(2);
    } else {
      assert.match(sql, /dispatch_child_exit_at IS NULL/);
      assert.match(sql, /dispatch_child_pid = \$4 AND execution\.dispatch_child_token_sha256 = \$5/);
      if (!row || row.exit || row.outcome?.[0] !== "acknowledged" || row.owner.some((field, index) => field !== args[index]) ||
        row.outcome[1] !== args[2] || row.outcome[2] !== args[3]) return null;
      row.exit = args.slice(4);
    }
    return { execution_id: executionId };
  } }; } }; } };
  const a = createFirstOpenChildDispatchStore(db), b = createFirstOpenChildDispatchStore(db);
  assert.equal(await a.begin("not-approved", host), false);
  assert.deepEqual(await Promise.all([a.begin(id, host, selection), b.begin(id, anotherHost, selection)]), [true, false]);
  assert.equal(await b.begin(anotherId, host), true);
  assert.equal(await b.finish(id, anotherHost, { status: "acknowledged", ...proof }), false);
  assert.equal(await a.finish(id, host, { status: "acknowledged", ...proof }), true);
  assert.equal(await a.finish(id, host, { status: "unknown" }), false);
  assert.equal(await b.finish(anotherId, host, { status: "failed" }), true);
  assert.equal(await a.recordExit(id, host, { ...proof, tokenSha256: "b".repeat(64), code: 0, signal: null }), false);
  assert.equal(await a.recordExit(id, host, { ...proof, code: null, signal: "SIGTERM" }), true);
  assert.equal(await a.recordExit(id, host, { ...proof, code: 0, signal: null }), false);
  assert.equal(await b.begin(id, host), false);
  assert.equal(await b.begin(anotherId, host), false);
  assert.deepEqual(rows.get(id), { owner: [host.taskArn, host.taskDefinitionArn], outcome: ["acknowledged", proof.pid, proof.tokenSha256], exit: [null, "SIGTERM"] });
  assert.deepEqual(rows.get(anotherId), { owner: [host.taskArn, host.taskDefinitionArn], outcome: ["failed", null, null] });
});

test("the original admin API reads old and child observations and only an explicit POST can revisit an unreserved Web child", async () => {
  const approvedAt = 100;
  const base = { instanceId: selection.instanceId, executionId: id, eligible: false, approvedAt, status: "waiting",
    step: "approval", events: [], dispatchToken: null, dispatchStartedAt: null, dispatchOutcome: null, dispatchTaskArn: null };
  let row = { ...base, dispatchKind: null };
  const store = createFirstOpenAdminStore({ prepare(sql) { return { bind(actorId, instanceId) { return { async first() {
    assert.match(sql, /^SELECT instance.id/);
    assert.match(sql, /JOIN users actor ON actor.id = \$1/);
    assert.doesNotMatch(sql, /\bUPDATE\b|\bINSERT\b/);
    return actorId === "admin_fixture" && row.instanceId === instanceId ? row : null;
  } }; } }; } });
  const notified = [];
  const options = { dispatchKind: "web_child", databaseProfile: "full_password", async afterCommit(value) { notified.push(value); } };
  const read = () => store.read(selection.instanceId, "admin_fixture", id);
  const approve = () => store.approve(selection.instanceId, "admin_fixture", options);
  assert.deepEqual((await read()).dispatch, { state: "reservation_not_observed", reservedAt: null, taskArn: null });
  assert.equal((await approve()).id, id);
  row = { ...base, dispatchToken: id, dispatchStartedAt: 101, dispatchOutcome: "acknowledged", dispatchTaskArn: taskArn };
  assert.deepEqual((await read()).dispatch, { state: "acknowledged", reservedAt: 101, taskArn });
  row = { ...base, dispatchKind: "web_child", dispatchHostTaskArn: null, dispatchChildPid: null,
    dispatchChildExitAt: null, dispatchChildExitCode: null, dispatchChildExitSignal: null };
  assert.equal((await read()).dispatch.mode, "web_child");
  assert.deepEqual(notified, []);
  assert.equal((await approve()).id, id);
  row = { ...row, dispatchToken: id, dispatchStartedAt: 103, dispatchOutcome: "acknowledged", dispatchHostTaskArn: taskArn,
    dispatchChildPid: 42, dispatchChildExitAt: 112, dispatchChildExitSignal: "SIGTERM", status: "unknown", step: "self_check" };
  assert.deepEqual((await read()).dispatch, { state: "acknowledged", mode: "web_child", reservedAt: 103, taskArn: null,
    hostTaskArn: taskArn, childPid: 42, childExit: { at: 112, code: null, signal: "SIGTERM" } });
  assert.equal((await approve()).status, "unknown");
  assert.deepEqual(notified, [id]);
});
