import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { hashOpaqueToken } from "../lib/auth/security.ts";
import { canonicalJson, sha256Hex } from "../lib/deployments/execution/hash.ts";
import { createTenantTlsProofHandler } from "../ops/platform-hosting-v1/tenant-management-tls-probe-http.ts";
import { confirmTenantTlsOperation } from "../ops/platform-hosting-v1/tenant-management-tls-probe-web.ts";
import { tenantTlsProofDigest } from "../ops/platform-hosting-v1/tenant-management-tls-probe-client.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";

const platform = "https://platform.example.test";
const instanceId = "app_" + "a".repeat(24);
const input = { executionId: "exec_" + "1".repeat(32), approvedSha256: "2".repeat(64), direction: "activate",
  versionId: "3".repeat(32), fingerprint: "4".repeat(64), nonce: "5".repeat(32) };
const context = { params: Promise.resolve({ instanceId }) };
const request = (body = input, origin = platform) => new Request(`${platform}/api/admin/instances/${instanceId}/tenant-management-tls`,
  { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });

test("the platform TLS proof handler authorizes the admin and rejects client-supplied destinations", async () => {
  let authorized = false;
  let calls = 0;
  const handler = createTenantTlsProofHandler({
    authorize: async () => authorized,
    allowedOrigin: () => platform,
    verify: () => async (received, operation, signal) => {
      calls++;
      assert.equal(received, instanceId);
      assert.deepEqual(operation, input);
      assert.equal(signal.aborted, false);
      return { instanceId, workspaceId: "wsp", deploymentId: "dep", environmentId: "env",
        stackSha256: "7".repeat(64),
        taskCount: 2, taskSha256: await tenantTlsProofDigest(["task-b", "task-a"]) };
    },
  });
  assert.equal((await handler(request(), context)).status, 403);
  authorized = true;
  assert.equal((await handler(request(input, "https://other.example.test"), context)).status, 400);
  for (const field of ["address", "port", "roleArn", "stackId", "taskArns", "secretArn"]) {
    assert.equal((await handler(request({ ...input, [field]: "untrusted" }), context)).status, 400);
  }
  assert.equal((await handler(request({ ...input, nonce: "0".repeat(2048) }), context)).status, 400);
  assert.equal(calls, 0);
  const response = await handler(request(), context);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ...input, verified: true, instanceId, workspaceId: "wsp", deploymentId: "dep", environmentId: "env",
    stackSha256: "7".repeat(64),
    taskCount: 2, taskSha256: await tenantTlsProofDigest(["task-a", "task-b"]),
  });
  assert.equal(calls, 1);
});

test("the platform TLS proof handler never confirms a failed readback", async () => {
  const handler = createTenantTlsProofHandler({ authorize: async () => true, allowedOrigin: () => platform,
    verify: () => async () => { throw Error("adapter detail"); } });
  const response = await handler(request(), context);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { verified: false });
});

test("the actual platform TLS route rejects invalid and expired admin sessions before probing", async t => {
  const environment = firstOpenTestEnvironment("123456789012", "ca-central-1", "admin-proof", "example.test");
  const settings = canonicalJson(environment);
  const origin = `https://${environment.platformHost}`;
  const token = "a".repeat(64);
  const tokenHash = await hashOpaqueToken(token);
  const principal = { id: "user_offline", email: "admin@example.test", name: "Offline Admin", status: "active", is_platform_admin: 1 };
  let cookie, expiresAt = Date.now() - 60_000, sessionQueries = 0, proofCalls = 0;
  const key = "techlong.test.tls-proof-auth";
  const bridge = `globalThis[Symbol.for(${JSON.stringify(key)})]`;
  globalThis[Symbol.for(key)] = {
    headers: () => new Headers(cookie ? { cookie } : {}),
    env: { TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: settings, TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: await sha256Hex(settings),
      TECHLONG_TENANT_TLS_WEB_PROBE: async () => {
        proofCalls++;
        return { instanceId, workspaceId: "wsp_offline", deploymentId: "dep_offline", environmentId: environment.environmentId,
          stackSha256: "7".repeat(64), taskCount: 1, taskSha256: await tenantTlsProofDigest(["task-offline"]) };
      } },
    database: { prepare: sql => ({ bind: (...args) => ({ async first() {
      if (sql.includes("FROM auth_sessions")) {
        assert.match(sql, /session\.token_hash = \? AND session\.expires_at > \?/);
        sessionQueries++;
        assert.ok(Number.isSafeInteger(args[1]));
        return args[0] === tokenHash && expiresAt > args[1] ? principal : null;
      }
      assert.deepEqual(args, [principal.id]);
      if (sql.includes("FROM users")) return principal;
      assert.match(sql, /FROM workspace_members/);
      return { workspace_id: "wsp_offline", workspace_name: "Offline", workspace_status: "active",
        membership_id: "membership_offline", joined_at: 1, role: "owner" };
    } }) }) },
  };
  t.after(() => { delete globalThis[Symbol.for(key)]; });
  const modules = {
    "cloudflare:workers": `export const env=${bridge}.env;`,
    "@/db": `export const getDatabase=()=>${bridge}.database;`,
    "next/headers": `export const headers=()=>${bridge}.headers();`,
    "next/navigation": "export const redirect=()=>{throw Error('unexpected auth redirect')};",
  };
  const authDir = new URL("../lib/auth/", import.meta.url).href;
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (Object.hasOwn(modules, specifier)) return { url: "data:text/javascript," + encodeURIComponent(modules[specifier]), shortCircuit: true };
    if (specifier.startsWith("@/")) return next(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (context.parentURL?.startsWith(authDir) && /^\.\/[a-z-]+$/.test(specifier)) {
      return next(new URL(`${specifier}.ts`, context.parentURL).href, context);
    }
    return next(specifier, context);
  } });
  let POST;
  try { ({ POST } = await import("../app/api/admin/instances/[instanceId]/tenant-management-tls/route.ts")); }
  finally { hook.deregister(); }
  const invoke = () => POST(new Request(`${origin}/api/admin/instances/${instanceId}/tenant-management-tls`, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(input),
  }), context);
  cookie = "saas_session=not-an-opaque-token";
  assert.equal((await invoke()).status, 403);
  assert.equal(sessionQueries, 0);
  cookie = "saas_session=" + token;
  assert.equal((await invoke()).status, 403);
  assert.equal(sessionQueries, 1);
  assert.equal(proofCalls, 0);
  expiresAt = Date.now() + 60_000;
  assert.equal((await invoke()).status, 200);
  assert.equal(sessionQueries, 2);
  assert.equal(proofCalls, 1);
});

test("only the most recent completed operation on the bound CFN root can authorize the probe", () => {
  const stackId = "arn:aws:cloudformation:ca-central-1:123456789012:stack/tenant-a/id";
  const stackName = "tenant-a";
  const event = { StackId: stackId, PhysicalResourceId: stackId, LogicalResourceId: stackName,
    ResourceType: "AWS::CloudFormation::Stack", ResourceStatus: "UPDATE_COMPLETE", EventId: "event-1",
    ClientRequestToken: "tls-" + input.approvedSha256 + "-activate" };
  const verify = events => confirmTenantTlsOperation(events, stackId, stackName, input.approvedSha256, input.direction);
  assert.equal(verify([{ ResourceType: "AWS::ECS::Service" }, event]), "event-1");
  for (const current of [
    { ...event, ResourceStatus: "UPDATE_IN_PROGRESS" },
    { ...event, ResourceStatus: "UPDATE_ROLLBACK_COMPLETE" },
    { ...event, ClientRequestToken: "tls-" + "6".repeat(64) + "-activate" },
    { ...event, ClientRequestToken: "tls-" + input.approvedSha256 + "-rollback" },
  ]) assert.throws(() => verify([current, event]), /MANAGEMENT_UNCONFIRMED$/);
  assert.throws(() => verify([{ ...event, PhysicalResourceId: stackId + "-foreign" }]), /MANAGEMENT_UNCONFIRMED$/);
});
