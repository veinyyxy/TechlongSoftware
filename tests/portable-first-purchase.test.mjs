import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import * as rds from "../db/postgres-rds-target.ts";
import * as postgresError from "../db/postgres-error.ts";
import * as environmentBinding from "../ops/platform-hosting-v1/first-open-environment.ts";
import { portableFirstPurchaseCatalog, portableFirstPurchaseInstallStatements } from "../ops/platform-web-database-role-v1/sandbox-first-purchase-ddl.ts";
import * as checkoutConfig from "../lib/purchases/sandbox-first-purchase-config.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";

const stripeModuleUrl = new URL("../lib/payments/stripe.ts", import.meta.url).href;
const edgeRuntime = registerHooks({ resolve(specifier, context, next) {
  if (specifier === "cloudflare:workers" && context.parentURL === stripeModuleUrl) {
    return { url: "data:text/javascript,export const env=Object.freeze({});", shortCircuit: true };
  }
  return next(specifier, context);
} });
const [purchase, stripe] = await Promise.all([
  import("../lib/purchases/portable-first-purchase.ts"), import(stripeModuleUrl),
]).finally(() => edgeRuntime.deregister());

const load = async (path, imports) => {
  const file = new URL(path, import.meta.url);
  const code = ts.transpileModule(await readFile(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)(name => imports[name] ?? assert.fail(`Unexpected import ${name}`), exports);
  return exports;
};
const workspaceId = "wsp_" + "a".repeat(24);
const customerId = "usr_" + "b".repeat(24);
const releaseId = "release_" + "c".repeat(32);
const planId = "plan_standard";
const templateId = "tplver_standard_v1";
const signingSecret = "whsec_synthetic_for_test_only";
class ManagementError extends Error {
  constructor(code, message, status) {
    super(message);
    Object.assign(this, { code, status });
  }
}
const environments = [
  firstOpenTestEnvironment("402010193138", "ca-central-1", "first-host", "example.com"),
  firstOpenTestEnvironment("777788889999", "eu-west-1", "second-host", "example.net"),
];

const scenarios = ["normal", "create-rejected", "create-reply-lost", "concurrent-replay", "attach-before-commit", "attach-reply-lost", "attach-and-readback-lost",
  "expired-draft", "expired-database-proof", "legacy-draft", "changed-checkout", "changed-key", "mismatched-provider-metadata", "attachment-drift"];

test("published first-purchase HTTP routes recover the same checkout in both environments", async t => {
  const { PORTABLE_PURCHASE_SQL: sql } = purchase;
  const scopes = environments.map((environment, index) => ({ environment, mode: index ? "live" : "test" }));
  const orderIds = await Promise.all(scopes.map(scope => purchase.portablePurchaseOrderId(scope, workspaceId)));
  assert.notEqual(orderIds[0], orderIds[1]);
  const cases = scopes.flatMap((scope, index) => scenarios.map(scenario => ({ ...scope, index, scenario })));
  for (const { environment, mode, index, scenario } of cases) await t.test(`${environment.region} ${scenario}`, { timeout: 4000 }, async t => {
    const orderId = orderIds[index];
    const session = `cs_${mode}_StubOnly`;
    const checkoutUrl = `https://checkout.stripe.com/c/pay/${session}#fixture`;
    const conflictingUrl = `https://checkout.stripe.com/c/pay/cs_${mode}_Conflicting#fixture`;
    const trace = [];
    let reserved = 0;
    let attached = false;
    let paid = false;
    let attachAttempts = 0;
    let completed = 0;
    let original;
    let requestSha256;
    let expiresAt;
    let now = Date.now();
    let planName = "Standard";
    const losesCreateReply = ["create-reply-lost", "concurrent-replay", "expired-draft", "legacy-draft", "changed-checkout", "changed-key"].includes(scenario);
    const bindDb = role => ({
      async verifyDelivery(key, apply, read) {
        assert.equal(role, "stripe");
        assert.ok(orderIds.some(id => key === `platform-stripe:${id}`));
        return read(bindDb("stripe-read"), await apply(bindDb("stripe")));
      },
      prepare(statement) {
        return { bind(...args) { return { async first() {
          trace.push([role, statement]);
          if (role === "stripe-read") {
            assert.match(statement, /^SELECT 1 AS confirmed/);
            assert.match(statement, /original\.event_type/);
            assert.match(statement, /p\.stripe_original_event_sha256/);
            assert.deepEqual(args, [...original, orderId, session, "pi_StubOnly"]);
            assert.equal(paid, true);
            return { confirmed: 1 };
          }
          switch (statement) {
            case sql.reserve:
              assert.equal(role, "web");
              assert.deepEqual(args.slice(0, 3), [customerId, workspaceId, planId]);
              assert.match(args[3], /^[a-f0-9]{64}$/);
              assert.deepEqual(args.slice(4), [environment.tenantImage, templateId, "{}", 1800, "CAD"]);
              if (paid) return { value: null };
              if (attached) return { value: { orderId, created: false, checkoutUrl: scenario === "attachment-drift" ? conflictingUrl : checkoutUrl } };
              if (reserved) return { value: { orderId, created: false,
                ...(expiresAt > now && requestSha256 === args[3] ? { resume: true, retryUntil: expiresAt } : { recoveryRequired: true }) } };
              reserved++;
              requestSha256 = args[3];
              expiresAt = now + 600_000;
              return { value: { orderId, created: true, retryUntil: scenario === "expired-database-proof" ? now : expiresAt } };
            case sql.attach:
              assert.equal(role, "web");
              assert.deepEqual(args.slice(0, 4), [customerId, orderId, session, checkoutUrl]);
              attachAttempts++;
              if (scenario === "attach-before-commit" && attachAttempts === 1) throw new Error("fixture: attachment not committed");
              if (attached) {
                assert.equal(scenario, "concurrent-replay");
                return { value: false };
              }
              attached = true;
              if (["attach-reply-lost", "attach-and-readback-lost", "attachment-drift"].includes(scenario)) {
                throw new Error("fixture: attachment response lost after commit");
              }
              return { value: true };
            case sql.read:
              assert.equal(role, "web");
              assert.deepEqual(args, [customerId, orderId]);
              if (scenario === "attach-and-readback-lost" && attached && trace.filter(([, query]) => query === sql.read).length === 1) {
                throw new Error("fixture: attachment readback unavailable");
              }
              return { value: { orderId, status: paid ? "paid" : attached ? "checkout_pending" : "draft", amount: 1800, currency: "CAD",
                ...(attached && !paid && { checkoutUrl: scenario === "attachment-drift" ? conflictingUrl : checkoutUrl }) } };
            case sql.webhookOrder:
              assert.equal(role, "stripe");
              return { value: args[0] === orderId ? { workspaceId, planId, releaseId, sessionId: attached ? session : null,
                status: paid ? "paid" : attached ? "checkout_pending" : "draft", environmentKind: index ? "aws_production" : "aws_sandbox" } : null };
            case sql.complete: {
              assert.equal(role, "stripe");
              assert.deepEqual(args.slice(2, 7), [orderId, session, "pi_StubOnly", 1800, "cad"]);
              assert.deepEqual(args.slice(-2), [releaseId, environment.tenantImage]);
              const plan = JSON.parse(args[8]);
              assert.equal(plan.region, environment.region);
              assert.equal(plan.cellKey, environment.cellKey);
              assert.equal(plan.safety.applyEnabled, false);
              if (paid) return { value: "duplicate" };
              assert.equal(attached, true);
              original = [args[0], args[1], args[7]];
              paid = true;
              completed++;
              return { value: "accepted" };
            }
            default: return assert.fail(`Unexpected ${statement}`);
          }
        } }; } };
      },
    });
    const json = JSON.stringify(environment);
    const env = {
      TECHLONG_PLATFORM_FIRST_PURCHASE: "enabled-v1", TECHLONG_PLATFORM_STRIPE_MODE: mode,
      TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: json, TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: createHash("sha256").update(json).digest("hex"),
      TECHLONG_PLATFORM_INGRESS: "alb-https-v1", TECHLONG_PLATFORM_PUBLIC_ORIGIN: `https://${environment.platformHost}`,
      TECHLONG_SAAS_CONTROL_DATABASE_MODE: "rds-postgresql", TECHLONG_SAAS_CONTROL_RDS_HOST: environment.rds.host,
      TECHLONG_SAAS_CONTROL_RDS_DATABASE: "techlong_control", AWS_REGION: environment.region,
      AWS_EXECUTION_ENV: "AWS_ECS_FARGATE", ECS_CONTAINER_METADATA_URI_V4: "http://169.254.170.2/v4/stub",
      TECHLONG_SAAS_CONTROL_RDS_URL: `postgres://techlong_platform_web_acceptance_v1:web-fixture@${environment.rds.host}/techlong_control?sslmode=verify-full`,
      TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB: `postgres://techlong_sandbox_first_purchase_webhook:stripe-fixture@${environment.rds.host}/techlong_control?sslmode=verify-full`,
      TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB: bindDb("stripe"),
      TECHLONG_PLATFORM_STRIPE_SECRET_KEY: `sk_${mode}_synthetic_for_test_only`, TECHLONG_PLATFORM_STRIPE_WEBHOOK_SECRET: signingSecret,
    };
    const app = await load("../lib/purchases/portable-first-purchase-runtime.ts", {
      "cloudflare:workers": { env }, "@/db": { getDatabase: () => bindDb("web") },
      "@/lib/admin/management": { ManagementError, async getPlan() { return { id: planId, productId: checkoutConfig.SANDBOX_PURCHASE_PRODUCT,
        deploymentProfileKey: "standard-v1", status: "active", productStatus: "active", templateStatus: "active",
        templateVersionStatus: "published", priceAmount: 1800, currency: "CAD", templateVersionId: templateId,
        productName: "Fixture", name: planName }; } },
      "@/lib/templates/validation": { resolveTemplateConfiguration: () => ({ data: {} }) },
      "../../db/postgres-rds-target.ts": rds, "../../ops/platform-hosting-v1/first-open-environment.ts": environmentBinding,
      "./sandbox-first-purchase-config": checkoutConfig, "./portable-first-purchase": purchase,
      "../payments/stripe": stripe,
    });
    const sandbox = { sandboxFirstPurchaseSelected: () => false };
    const apiResponse = await load("../lib/api/response.ts", {});
    const http = await load("../lib/admin/http.ts", { "@/lib/api/response": apiResponse, "./management": { ManagementError },
      "@/db/postgres-error": postgresError });
    const checkout = await load("../app/api/workspaces/[workspaceId]/purchase-orders/route.ts", {
      "@/lib/api/response": apiResponse,
      "@/lib/admin/http": http,
      "@/lib/admin/management": { ManagementError },
      "@/lib/auth/account": { getApiAccount: async () => ({ workspace: { id: workspaceId }, user: { id: customerId }, membership: { role: "owner" } }) },
      "@/lib/purchases/management": { createCustomerPurchaseCheckout: () => assert.fail("ordinary write path selected") },
      "@/lib/purchases/validation": { validateCustomerPurchaseInput: data => ({ data }) },
      "@/lib/purchases/sandbox-first-purchase-runtime": sandbox, "@/lib/purchases/sandbox-first-purchase-config": checkoutConfig,
      "@/lib/purchases/portable-first-purchase-runtime": app, "@/lib/purchases/portable-first-purchase": purchase, "@/lib/payments/stripe": stripe,
    });
    const settlement = await load("../lib/payments/subscription-settlement.ts", {});
    const webhook = await load("../app/api/stripe/webhook/route.ts", {
      "cloudflare:workers": { env }, "@/db": { withStripeWebhookDatabase: () => assert.fail("unexpected native billing transaction") },
      "@/lib/payments/stripe": stripe, "@/lib/payments/management": { StripeFulfillmentUnavailable: Error, processStripeWebhookEvent: () => assert.fail("ordinary webhook selected") },
      "@/lib/payments/subscription-settlement": { ...settlement, readStripeSubscriptionSettlement: () => assert.fail("ordinary webhook selected") },
      "@/lib/purchases/sandbox-first-purchase-runtime": sandbox, "@/lib/purchases/portable-first-purchase-runtime": app,
    });
    const stripeSessions = new Map();
    let stripeReplays = 0;
    let rejectedCreate = false;
    let releaseBothReplays;
    const bothReplays = new Promise(done => { releaseBothReplays = done; });
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, "https://api.stripe.com/v1/checkout/sessions");
      assert.equal(options.method, "POST");
      const args = new URLSearchParams(options.body);
      assert.equal(args.get("success_url"), `https://${environment.platformHost}/dashboard/billing/payment-result?order_id=${orderId}&session_id={CHECKOUT_SESSION_ID}`);
      const key = options.headers["idempotency-key"];
      assert.equal(key, `checkout_${orderId}`);
      assert.equal(args.get("metadata[subscription_purchase_order_id]"), orderId);
      if (scenario === "create-rejected" && !rejectedCreate) {
        rejectedCreate = true;
        return Response.json({ error: { code: "fixture_not_executed" } }, { status: 409 });
      }
      const previous = stripeSessions.get(key);
      if (previous) {
        assert.equal(options.body, previous.body);
        assert.equal(options.headers.authorization, previous.authorization);
        if (scenario === "concurrent-replay") {
          if (++stripeReplays === 2) releaseBothReplays();
          await bothReplays;
        }
        return Response.json(previous.result);
      }
      const result = { id: session, url: checkoutUrl, expires_at: Math.floor(Date.now() / 1000) + 600,
        livemode: mode === "live", client_reference_id: orderId, mode: "payment", status: "open", payment_status: "unpaid",
        amount_total: 1800, currency: "cad", metadata: { subscription_purchase_order_id: scenario === "mismatched-provider-metadata" ? orderIds[1 - index] : orderId } };
      stripeSessions.set(key, { result, body: options.body, authorization: options.headers.authorization });
      if (losesCreateReply) throw new Error("fixture: Stripe created the session but the reply was lost");
      return Response.json(result);
    });
    const ctx = { params: Promise.resolve({ workspaceId }) };
    const routeUrl = `https://${environment.platformHost}/api/workspaces/${workspaceId}/purchase-orders`;
    const start = origin => checkout.POST(new Request(routeUrl, {
      method: "POST", headers: { origin }, body: JSON.stringify({ planId }),
    }), ctx);
    const callback = ({ id = orderId, bad = false, sessionId = session, metadataId = id } = {}) => {
      const payload = JSON.stringify({ id: "evt_StubOnly", type: "checkout.session.completed", livemode: mode === "live",
        data: { object: { id: sessionId, livemode: mode === "live", mode: "payment", status: "complete", payment_status: "paid",
          client_reference_id: id, metadata: { subscription_purchase_order_id: metadataId }, payment_intent: "pi_StubOnly", currency: "cad", amount_total: 1800 } } });
      const now = Math.floor(Date.now() / 1000);
      const v1 = bad ? "0".repeat(64) : createHmac("sha256", signingSecret).update(`${now}.${payload}`).digest("hex");
      return webhook.POST(new Request(new URL("/api/stripe/webhook", routeUrl), { method: "POST", body: payload, headers: { "stripe-signature": `t=${now},v1=${v1}` } }));
    };
    assert.equal((await start("https://wrong.example")).status, 403);
    const origin = env.TECHLONG_PLATFORM_PUBLIC_ORIGIN;
    const first = await start(origin);
    const held = ["expired-draft", "legacy-draft", "changed-checkout", "changed-key"].includes(scenario);
    if (scenario === "expired-database-proof") {
      assert.equal(first.status, 409);
      assert.equal((await first.json()).error.code, "CHECKOUT_RECOVERY_REQUIRED");
      assert.equal(fetch.mock.callCount(), 0);
      assert.equal(attachAttempts, 0);
      return;
    }
    if (scenario === "create-rejected") {
      assert.equal(first.status, 502);
      assert.equal(stripeSessions.size, 0);
      assert.equal(attachAttempts, 0);
    } else if (losesCreateReply || scenario === "mismatched-provider-metadata") assert.equal(first.status, 502);
    else if (scenario === "normal") assert.equal(first.status, 201);
    else if (scenario === "attach-reply-lost") assert.equal(first.status, 200);
    else {
      assert.equal(first.status, 503);
      assert.equal((await first.json()).error.code, "CHECKOUT_ATTACHMENT_UNCONFIRMED");
    }
    if (scenario === "expired-draft") now = expiresAt;
    if (scenario === "legacy-draft") requestSha256 = null;
    if (scenario === "changed-checkout") planName = "Renamed checkout";
    if (scenario === "changed-key") env.TECHLONG_PLATFORM_STRIPE_SECRET_KEY = `sk_${mode}_rotated_fixture_only`;
    if (held || ["mismatched-provider-metadata", "attachment-drift"].includes(scenario)) {
      assert.equal(reserved, 1);
      assert.equal(completed, 0);
      assert.equal(first.ok, false);
      if (held) {
        const suspended = await start(origin);
        assert.equal(suspended.status, 409);
        const { error, data } = await suspended.json();
        assert.equal(error.code, "CHECKOUT_RECOVERY_REQUIRED");
        assert.equal(data, null);
        assert.equal(fetch.mock.callCount(), 1);
        assert.equal(attached, false);
      } else if (scenario === "mismatched-provider-metadata") {
        assert.equal(attachAttempts, 0);
      }
      return;
    }
    const recovered = await Promise.all(scenario === "concurrent-replay" ? [start(origin), start(origin)] : [start(origin)]);
    for (const response of recovered) {
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).data, { purchaseOrderId: orderId, checkoutUrl, reused: true });
    }
    assert.equal((await start(env.TECHLONG_PLATFORM_PUBLIC_ORIGIN)).status, 200);
    assert.equal(fetch.mock.callCount(), { "create-rejected": 2, "create-reply-lost": 2,
      "attach-before-commit": 2, "concurrent-replay": 3 }[scenario] ?? 1);
    assert.equal(stripeSessions.size, 1);
    assert.equal(reserved, 1);
    assert.equal(attachAttempts, ["attach-before-commit", "concurrent-replay"].includes(scenario) ? 2 : 1);
    assert.equal((await callback({ bad: true })).status, 400);
    assert.equal((await (await callback({ id: orderIds[1 - index] })).json()).outcome, "ignored");
    assert.equal((await (await callback({ metadataId: orderIds[1 - index] })).json()).outcome, "ignored");
    assert.equal((await (await callback({ sessionId: `cs_${mode}_WrongSession` })).json()).outcome, "ignored");
    assert.equal((await (await callback()).json()).outcome, "accepted");
    assert.equal((await (await callback()).json()).outcome, "duplicate");
    assert.equal(completed, 1);
    const state = await checkout.GET(new Request(routeUrl), ctx);
    assert.equal((await state.json()).data[0].status, "paid");
    delete env.TECHLONG_PLATFORM_STRIPE_SECRET_KEY;
    assert.equal((await start(env.TECHLONG_PLATFORM_PUBLIC_ORIGIN)).status, 503);
    assert.equal((await callback()).status, 503);
    assert.ok(trace.filter(([role]) => role === "web").every(([, query]) => [sql.reserve, sql.attach, sql.read].includes(query)));
    assert.ok(trace.filter(([role]) => role === "stripe").every(([, query]) => [sql.webhookOrder, sql.complete].includes(query)));
    assert.equal(trace.filter(([role]) => role === "stripe-read").length, trace.filter(([, query]) => query === sql.complete).length);
  });
});

test("portable first-purchase DDL pins both environments and restricts transaction functions", () => {
  for (const [index, environment] of environments.entries()) {
    const mode = index ? "live" : "test";
    const catalog = portableFirstPurchaseCatalog(environment, mode);
    const statements = portableFirstPurchaseInstallStatements(environment, mode).join("\n");
    const legacy = portableFirstPurchaseCatalog(environment, mode, { legacy: true });
    assert.equal(catalog.functions.length, 6);
    assert.deepEqual(catalog.functions.slice(0, 5), legacy.functions);
    for (const [index, fn] of catalog.functions.entries()) {
      assert.equal(fn.role, index < 3 || index === 5 ? checkoutConfig.SANDBOX_PURCHASE_WEB_ROLE : checkoutConfig.SANDBOX_PURCHASE_WEBHOOK_ROLE);
      assert.ok(statements.includes(fn.source));
      assert.ok(statements.includes(`REVOKE ALL ON FUNCTION ${catalog.schema}.${fn.signature} FROM PUBLIC`));
    }
    assert.ok(statements.includes(environment.tenantImage));
    assert.ok(statements.includes(environment.environmentId));
    assert.ok(statements.includes(`cs_${mode}_`));
    assert.match(statements, /e\.admission_state='open'/);
    assert.match(statements, /'cloudExecutionAuthorized',false/);
    assert.doesNotMatch(statements, /(?:GRANT .* ON (?:public\.|TABLE public\.).* TO techlong_platform_web_acceptance_v1)/);
  }
});
