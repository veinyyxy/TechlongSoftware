import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createFirstOpenReviewedCredentialSources } from "../ops/platform-hosting-v1/first-open-reviewed-credentials.ts";
import { sha256Hex } from "../lib/deployments/execution/hash.ts";
import { sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { deriveTenantResourceIdentityFromPlan } from "../lib/deployments/execution/tenant-database.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";

const first = firstOpenTestEnvironment("111122223333", "ca-central-1", "one", "data.example");
const second = firstOpenTestEnvironment("777788889999", "eu-west-2", "two", "other.example");
const signal = new AbortController().signal;
const seed = Buffer.from("0".repeat(32));
const bundle = input => {
  const document = JSON.stringify(input);
  return { document, sha256: createHash("sha256").update(document).digest("hex") };
};

async function fixture(environment, { expired = false, foreignCaller = false, wrongVersion = false, wrongHost = false, live = false } = {}) {
  const scope = { appInstanceId: "app_fixture", workspaceId: "wsp_" + "a".repeat(24), productId: "prd_fixture",
    environmentId: environment.environmentId, cellKey: environment.cellKey };
  const names = sharedRdsTenantNames(await sha256Hex(scope));
  const identity = await deriveTenantResourceIdentityFromPlan(scope,
    { databaseName: names.database, roleName: names.applicationRole }, environment.environmentKey);
  const resourceFence = { schemaVersion: 1, identity, generation: 1, ownerDeploymentId: "dep_fixture", ownershipMarker: names.ownershipMarker };
  const fence = { schemaVersion: 1, resourceFence, epoch: 1, intent: "provision", state: "active", ownerDeploymentId: "dep_fixture",
    operationHash: "3".repeat(64), marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` };
  const sharedPin = { arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:installed/bootstrap-ABC123`,
    versionId: "2".repeat(32) };
  const paymentName = live ? `techlong/${environment.environmentKey}/tenant-payment/${scope.workspaceId}` : "installed/test-payment";
  const paymentPin = { arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${paymentName}-DEF456`,
    versionId: "3".repeat(32) };
  const pins = { version: "techlong/first-open-credential-pins/v1", environmentId: environment.environmentId,
    rdsHost: environment.rds.host, rdsResourceId: environment.rds.resourceId, callerRoleArn: environment.webRoleArn,
    bootstrapLogin: { ...sharedPin, purpose: "rds-bootstrap-login", databaseRole: "techlong_bootstrap" },
    bootstrapSeed: { ...sharedPin, purpose: "tenant-role-seed" },
    payment: { ...paymentPin, purpose: live ? "tenant-live-payments" : "tenant-test-payments",
      appInstanceId: scope.appInstanceId, workspaceId: scope.workspaceId },
  };
  const paymentRequest = { fence: resourceFence, externalFence: fence, signal };
  const baseCall = { environment, fence, identity: { roleArn: environment.webRoleArn, async credentials() {} },
    async assertClaim() { if (expired) throw Error("CLAIM_SCOPE"); }, async assertPaymentAuthorization() {},
    async readCa() { return "-----BEGIN CERTIFICATE----- fixture"; },
  };
  const calls = [];
  let metadataVersion = paymentPin.versionId;
  const adapters = {
    async readPaymentMetadata(pin) {
      assert.deepEqual(pin, paymentPin);
      calls.push("metadata");
      return { ARN: pin.arn, VersionIdsToStages: { [metadataVersion]: ["AWSCURRENT"] },
        Tags: [{ Key: "AuthorizedVersionId", Value: paymentPin.versionId }] };
    },
    async readCaller() {
      calls.push("caller");
      return { Account: foreignCaller ? "000000000000" : environment.account,
        Arn: `arn:aws:sts::${environment.account}:assumed-role/${environment.webRoleArn.split("/").at(-1)}/test-session` };
    },
    async readSecret(pin) {
      calls.push(pin);
      const isPayment = pin.arn === paymentPin.arn;
      assert.deepEqual(pin, isPayment ? { ...paymentPin, ...(live && { versionStage: "AWSCURRENT" }) } : sharedPin);
      const host = wrongHost ? "foreign.example" : environment.rds.host;
      const material = isPayment ? { stripe_secret_key: `sk_${live ? "live" : "test"}_` + "a".repeat(32), stripe_webhook_secret: "whsec_" + "b".repeat(32) } :
        { database_url: `postgresql://techlong_bootstrap:fixture-password@${host}:5432/techlong_control?sslmode=verify-full`,
          bootstrap_seed: seed.toString("base64url") };
      return { ARN: pin.arn, VersionId: wrongVersion ? "b".repeat(32) : pin.versionId, SecretString: JSON.stringify(material) };
    },
  };
  return { create: (changed = pins) => createFirstOpenReviewedCredentialSources({ ...baseCall, pins: bundle(changed) }, adapters),
    pins, baseCall, adapters, paymentRequest, calls, rotateStage() { metadataVersion = "4".repeat(32); } };
}

test("live version stage is checked before reading and again before runtime Secret writes", async () => {
  const rejected = await fixture(second, { live: true });
  assert.throws(() => createFirstOpenReviewedCredentialSources({ ...rejected.baseCall, pins: bundle(rejected.pins) },
    { ...rejected.adapters, readPaymentMetadata: undefined }), /CREDENTIAL_PAYMENT_AUTHORIZATION/);
  rejected.rotateStage();
  await assert.rejects(rejected.create().paymentCredentials.lease(rejected.paymentRequest), /TENANT_PAYMENT_AUTHORIZATION_REQUIRED/);
  assert.deepEqual(rejected.calls, ["metadata"]);
  const approved = await fixture(second, { live: true });
  const sources = approved.create();
  const lease = await sources.paymentCredentials.lease(approved.paymentRequest);
  lease.dispose();
  approved.rotateStage();
  await assert.rejects(sources.assertPaymentAuthorization(signal), /TENANT_PAYMENT_AUTHORIZATION_REQUIRED/);
  const { arn, versionId } = approved.pins.payment;
  assert.deepEqual(approved.calls, ["metadata", "caller", { arn, versionId, versionStage: "AWSCURRENT" }, "metadata", "metadata"]);
});

test("both environments read existing fixed credentials for the exact claimed job and purpose", async () => {
  for (const environment of [first, second]) {
    const f = await fixture(environment);
    const sources = f.create();
    const login = await sources.readBootstrapLogin(signal);
    assert.equal(login.host, environment.rds.host);
    assert.equal(login.role, f.pins.bootstrapLogin.databaseRole);
    assert.equal(login.database, "techlong_control");
    const localSeed = await sources.readBootstrapSeed(signal);
    assert.deepEqual(localSeed, seed);
    localSeed.fill(0);
    assert.deepEqual(await sources.readBootstrapSeed(signal), seed);
    const lease = await sources.paymentCredentials.lease(f.paymentRequest);
    assert.deepEqual(Object.keys(lease.read()).sort(), ["stripeSecretKey", "stripeWebhookSecret"]);
    lease.dispose();
    assert.throws(() => lease.read(), /PAYMENT_LEASE/);
    assert.deepEqual(f.calls, ["caller", ...Array.from({ length: 3 }, () => ({
      arn: f.pins.bootstrapLogin.arn, versionId: f.pins.bootstrapLogin.versionId,
    })), { arn: f.pins.payment.arn, versionId: f.pins.payment.versionId }]);
  }
});

test("invalid deployment or tenant pin stops before identity lookup or secret access", async () => {
  const f = await fixture(first);
  const crossed = await fixture(second);
  assert.throws(() => f.create(crossed.pins), /CREDENTIAL_PINS/);
  assert.throws(() => createFirstOpenReviewedCredentialSources({ ...f.baseCall,
    pins: { ...bundle(f.pins), sha256: "0".repeat(64) } }, f.adapters), /CREDENTIAL_PINS/);
  for (const change of [
    candidate => candidate.bootstrapSeed.versionId = "9".repeat(32),
    candidate => candidate.rdsHost = crossed.pins.rdsHost,
    candidate => candidate.bootstrapLogin.databaseRole = "postgres",
    candidate => candidate.payment.workspaceId = "wsp_foreign",
    candidate => candidate.payment.arn = `arn:aws:secretsmanager:${first.region}:${first.account}:secret:techlong/one/tenant/app/runtime/g1-ABC123`,
  ]) {
    const candidate = structuredClone(f.pins);
    change(candidate);
    assert.throws(() => f.create(candidate), /CREDENTIAL_PINS/);
  }
  assert.deepEqual(f.calls, []);
  const sources = f.create();
  const forbidden = { ...f.paymentRequest, fence: structuredClone(f.paymentRequest.fence) };
  forbidden.fence.identity.workspaceId = "wsp_foreign";
  await assert.rejects(sources.paymentCredentials.lease(forbidden), /PAYMENT_SCOPE/);
  assert.deepEqual(f.calls, []);
});

test("lease, caller identity, fixed-version reply and RDS login host drift fail closed", async () => {
  for (const [options, expected, count] of [
    [{ expired: true }, /CLAIM_SCOPE/, 0],
    [{ foreignCaller: true }, /CREDENTIAL_CALLER/, 1],
    [{ wrongVersion: true }, /CREDENTIAL_READ/, 2],
    [{ wrongHost: true }, /CREDENTIAL_LOGIN/, 2],
  ]) {
    const f = await fixture(second, options);
    await assert.rejects(f.create().readBootstrapLogin(signal), error => expected.test(error.message) && !error.message.includes("fixture-password"));
    assert.equal(f.calls.length, count);
  }
});
