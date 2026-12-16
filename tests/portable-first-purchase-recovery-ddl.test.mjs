import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { portableFirstPurchaseCatalog, portableFirstPurchaseInstallStatements, portableFirstPurchaseUpgradeStatements } from
  "../ops/platform-web-database-role-v1/sandbox-first-purchase-ddl.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";

const environments = [
  [firstOpenTestEnvironment("402010193138", "ca-central-1", "checkout-sandbox", "sandbox.example.com"), "test",
    "a8aa3c1438ec5105594b83e6d99f3f5f4d7a86a8877a29bc42268cd9ad368d0e"],
  [firstOpenTestEnvironment("777788889999", "eu-west-1", "checkout-production", "production.example.net"), "live",
    "2f42725c8a158520322421e8071a553d39217116fea2e6d472c8ea24b348530a"],
];

for (const [environment, mode, priorSha256] of environments) {
  test(`retains the exact ${mode} catalog and adds only a scoped checkout reservation routine`, () => {
    const legacy = portableFirstPurchaseCatalog(environment, mode, { legacy: true });
    assert.equal(createHash("sha256").update(JSON.stringify(legacy)).digest("hex"), priorSha256);
    const current = portableFirstPurchaseCatalog(environment, mode);
    assert.equal(current.functions.length, 6);
    assert.deepEqual(current.functions.slice(0, 5), legacy.functions);
    const recovery = current.functions.at(-1);
    assert.equal(recovery.signature, "reserve_checkout(text,text,text,text,text,text,text,int,text)");
    assert.equal(recovery.role, legacy.functions[0].role);
    assert.match(recovery.source, /pg_advisory_xact_lock[\s\S]+\bplatform_first_purchase\.reserve\(/);
    assert.match(recovery.source, /SET checkout_request_sha256=p_request_sha256[\s\S]+AND checkout_request_sha256 IS NULL/);
    assert.match(recovery.source, /SELECT \* INTO r FROM public\.subscription_purchase_orders WHERE [^\n]+ FOR UPDATE/);
    assert.match(recovery.source, /proof\.checkout_request_sha256 IS DISTINCT FROM p_request_sha256/);
    assert.match(recovery.source, /r\.expires_at IS DISTINCT FROM r\.created_at\+600000/);
    assert.match(recovery.source, /r\.provider_session_id IS NOT NULL[\s\S]+payment\.status='pending'/);
    assert.match(recovery.source, /'resume',true,'retryUntil',r\.expires_at/);
    assert.match(recovery.source, /'recoveryRequired',true/);
    assert.doesNotMatch(recovery.source, /INSERT INTO|UPDATE public\./);

    const fresh = portableFirstPurchaseInstallStatements(environment, mode).join("\n");
    const upgrade = portableFirstPurchaseUpgradeStatements(environment, mode).join("\n");
    for (const sql of [fresh, upgrade]) {
      assert.match(sql, /checkout_request_sha256 text CONSTRAINT order_scope_checkout_request_sha256_check CHECK/);
      assert.ok(sql.includes(recovery.source));
      assert.ok(sql.includes(`REVOKE ALL ON FUNCTION ${current.schema}.${recovery.signature} FROM PUBLIC`));
      assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION ${current.schema}.${recovery.signature} TO ${recovery.role}`));
    }
    const oldHelpers = /CREATE(?: OR REPLACE)? FUNCTION platform_first_purchase\.(?:reserve|attach|read_order|webhook_order|complete)\(/;
    assert.doesNotMatch(upgrade, oldHelpers);
    assert.doesNotMatch(upgrade, /(?:CREATE ROLE|UPDATE platform_first_purchase\.order_scope[^\n]*WHERE checkout_request_sha256 IS NULL)/);
  });
}
