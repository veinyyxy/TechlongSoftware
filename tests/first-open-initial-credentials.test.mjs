import assert from "node:assert/strict";
import { delimiter, dirname } from "node:path";
import test from "node:test";
import { createFirstOpenInitialCredentials } from "../ops/platform-hosting-v1/first-open-initial-credentials.ts";
import { sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { deriveTenantResourceIdentityFromPlan, deriveTenantRuntimeSecretName } from "../lib/deployments/execution/tenant-database.ts";
import { sha256Hex } from "../lib/deployments/execution/hash.ts";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";

class Describe { constructor(input) { this.input = input; } }
class GetValue { constructor(input) { this.input = input; } }
class Create { constructor(input) { this.input = input; } }
class GetCaller { constructor(input) { this.input = input; } }
const signal = new AbortController().signal;
const first = firstOpenTestEnvironment("111122223333", "ca-central-1", "one", "data.example");
const second = firstOpenTestEnvironment("777788889999", "eu-west-2", "two", "other.example");

async function fixture(environment, { expired = false, wrongCaller = false } = {}) {
  const ownership = { appInstanceId: "app_fixture", workspaceId: "wsp_fixture", productId: "prd_fixture",
    environmentId: environment.environmentId, cellKey: environment.cellKey };
  const names = sharedRdsTenantNames(await sha256Hex(ownership));
  const identity = await deriveTenantResourceIdentityFromPlan(ownership,
    { databaseName: names.database, roleName: names.applicationRole }, environment.environmentKey);
  const resourceFence = { schemaVersion: 1, identity, generation: 1, ownerDeploymentId: "dep_fixture", ownershipMarker: names.ownershipMarker };
  const fence = { schemaVersion: 1, resourceFence, epoch: 1, intent: "provision", state: "active",
    ownerDeploymentId: resourceFence.ownerDeploymentId, operationHash: "3".repeat(64),
    marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` };
  const secretName = deriveTenantRuntimeSecretName(resourceFence);
  const arn = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${secretName}-ABC123`;
  let current;
  let paymentReads = 0;
  const seedBuffers = [];
  const calls = [];
  const writes = () => calls.filter(name => name === "Create").length;
  const sdk = {
    commands: { describeSecret: Describe, getSecretValue: GetValue, createSecret: Create, getCallerIdentity: GetCaller },
    client: { async send(command) {
      calls.push(command.constructor.name);
      if (command instanceof Describe) {
        assert.equal(command.input.SecretId, secretName);
        if (!current) throw Object.assign(Error("fixture missing"), { name: "ResourceNotFoundException" });
        return { ARN: arn, Name: secretName, Tags: current.Tags, VersionIdsToStages: { [current.ClientRequestToken]: ["AWSCURRENT"] } };
      }
      if (command instanceof Create) {
        assert.equal(command.input.Name, secretName);
        assert.equal(current, undefined);
        current = command.input;
        return { ARN: arn, Name: secretName, VersionId: current.ClientRequestToken };
      }
      assert.ok(command instanceof GetValue);
      assert.deepEqual(command.input, { SecretId: arn, VersionId: current.ClientRequestToken, VersionStage: "AWSCURRENT" });
      return { ARN: arn, Name: secretName, VersionId: current.ClientRequestToken, SecretString: current.SecretString };
    } },
    stsClient: { async send(command) {
      assert.ok(command instanceof GetCaller);
      return { Account: wrongCaller ? "000000000000" : environment.account,
        Arn: `arn:aws:sts::${environment.account}:assumed-role/${environment.webRoleArn.split("/").at(-1)}/test-session` };
    } },
  };
  const prepare = createFirstOpenInitialCredentials({ environment, identity: { roleArn: environment.webRoleArn, async credentials() {} },
    async readBootstrapSeed() {
      const seed = Buffer.alloc(32, 0x45);
      seedBuffers.push(seed);
      return seed;
    },
    paymentCredentials: { async lease() {
      paymentReads++;
      return { read: () => ({ stripeSecretKey: "sk_test_" + "a".repeat(26), stripeWebhookSecret: "whsec_" + "a".repeat(26) }), dispose() {} };
    } },
    async assertClaim() { if (expired) throw Error("BINDING_CLAIM_SCOPE"); },
  }, { sdk });
  const input = { fence, hostname: "store." + environment.tenantDomain, writeBefore: Date.now() + 120_000, signal };
  return { prepare, input, calls, writes, seedBuffers, appMaterial: () => JSON.parse(current.SecretString), paymentReads: () => paymentReads };
}

test("two environments independently recover one tenant runtime secret and derive separate privileged credentials", async t => {
  if (process.env.TEST_OPENSSL_EXECUTABLE) {
    const previous = process.env.PATH;
    process.env.PATH = dirname(process.env.TEST_OPENSSL_EXECUTABLE) + delimiter + previous;
    t.after(() => { process.env.PATH = previous; });
  }
  const results = [];
  for (const environment of [first, second]) {
    const f = await fixture(environment);
    const provisioned = await f.prepare(f.input);
    const replay = await f.prepare({ ...f.input, expectedApplicationSecret: provisioned.applicationSecret });
    assert.deepEqual(provisioned, replay);
    assert.equal(f.writes(), 1);
    assert.equal(f.paymentReads(), 1);
    assert.ok(f.seedBuffers.every(seed => seed.every(byte => byte === 0)));
    assert.equal(new Set(Object.values(provisioned.passwords)).size, 3);
    assert.equal(new URL(f.appMaterial().database_url).password, provisioned.passwords.application);
    for (const role of ["management", "inspector"]) {
      assert.equal(JSON.stringify(f.appMaterial()).includes(provisioned.passwords[role]), false);
    }
    assert.match(provisioned.applicationSecret.managementTlsFingerprintSha256, /^[a-f0-9]{64}$/);
    const missing = await fixture(environment);
    await assert.rejects(missing.prepare({ ...missing.input, expectedApplicationSecret: provisioned.applicationSecret }), /CREDENTIAL_PIN/);
    assert.equal(missing.writes(), 0);
    results.push(provisioned);
  }
  assert.notEqual(results[0].passwords.management, results[1].passwords.management);
  assert.notEqual(results[0].applicationSecret.arn, results[1].applicationSecret.arn);
});

test("an invalid claim or foreign environment stops before credentials or Secrets Manager writes", async () => {
  const expired = await fixture(first, { expired: true });
  await assert.rejects(expired.prepare(expired.input), /CLAIM_SCOPE/);
  assert.deepEqual(expired.calls, []);
  assert.deepEqual(expired.seedBuffers, []);
  const wrong = await fixture(first, { wrongCaller: true });
  await assert.rejects(wrong.prepare(wrong.input), { code: "TENANT_SECRET_CALLER_IDENTITY_MISMATCH" });
  assert.equal(wrong.writes(), 0);
  assert.equal(wrong.paymentReads(), 0);
  const crossed = await fixture(second);
  await assert.rejects(crossed.prepare({ ...crossed.input, fence: wrong.input.fence }), /CREDENTIAL_SCOPE/);
  assert.deepEqual(crossed.calls, []);
});
