import assert from "node:assert/strict";
import { test } from "node:test";
import tls from "../ops/platform-hosting-v1/tenant-management-tls.cjs";
import { prepareTenantManagementTlsRotation, publishTenantManagementTlsRotation } from "../ops/platform-hosting-v1/tenant-management-tls-rotation.ts";

const hostname = "restaurant.sandbox.example.net";
const arn = "arn:aws:secretsmanager:ca-central-1:123456789012:secret:techlong/demo/tenant/restaurant/runtime/g1-f1f1f1";
const signal = new AbortController().signal;
const issue = name => tls.generateTenantManagementTls(name, { opensslPath: process.env.TEST_OPENSSL_EXECUTABLE });
const business = Object.freeze({
  database_url: "postgresql://tenant:synthetic@example.net:5432/db?sslmode=verify-full",
  hmac_secret_key: "synthetic-hmac",
  jwt_secret_key: "synthetic-jwt",
  stripe_secret_key: "synthetic-stripe",
  stripe_webhook_secret: "synthetic-webhook",
});

test("independent TLS keys survive business key rotation and cannot be shared between tenants", async () => {
  const [first, other] = await Promise.all([issue(hostname), issue("another.sandbox.example.net")]);
  const inspected = tls.inspectTenantManagementTls(first, hostname);
  assert.notEqual(inspected.managementTlsFingerprintSha256,
    tls.inspectTenantManagementTls(other, "another.sandbox.example.net").managementTlsFingerprintSha256);
  assert.notEqual(first.management_tls_private_key, other.management_tls_private_key);
  assert.deepEqual(tls.inspectTenantManagementTls({ ...first, ...business, hmac_secret_key: "rotated" }, hostname), inspected);
  assert.throws(() => tls.inspectTenantManagementTls({
    ...first, management_tls_private_key: other.management_tls_private_key,
  }, hostname), /TLS_PRIVATE_KEY/);
});

test("long tenant hostnames verify against their exact DNS SAN", async () => {
  const name = `pending-app-${"a".repeat(24)}.tenants.alpine.sandbox.techlong.cloud`;
  assert.ok(name.length > 64);
  const material = await issue(name);
  assert.match(tls.inspectTenantManagementTls(material, name).managementTlsFingerprintSha256, /^[a-f0-9]{64}$/);
  assert.throws(() => tls.inspectTenantManagementTls(material, name.replace("alpine", "neighbor")), /TLS_CERTIFICATE/);
});

test("rotation retains business secrets, checks lost replies, and restores the exact previous binding", async () => {
  const versionId = "a".repeat(32);
  const candidateVersionId = "b".repeat(32);
  const material = { ...business, ...await issue(hostname) };
  const { managementTlsFingerprintSha256 } = tls.inspectTenantManagementTls(material, hostname);
  const previous = { arn, versionId, managementTlsFingerprintSha256 };
  const versions = new Map([[versionId, { arn, versionId, material }]]);
  let generated = 0;
  let staged = 0;
  const store = {
    async read(secret, token) {
      assert.equal(secret, arn);
      return versions.get(token) ?? null;
    },
    async stage(next) {
      staged += 1;
      versions.set(next.versionId, next);
      throw Error("write reply lost");
    },
  };
  const target = { hostname, previous, candidateVersionId, store, signal };
  const generate = async name => {
    generated += 1;
    return issue(name);
  };
  const rotation = await prepareTenantManagementTlsRotation(target, { generate });
  assert.deepEqual(await prepareTenantManagementTlsRotation(target, { generate }), rotation);
  assert.deepEqual([generated, staged], [1, 1]);
  const candidate = versions.get(candidateVersionId).material;
  for (const [name, value] of Object.entries(business)) assert.equal(candidate[name], value);
  assert.notEqual(candidate.management_tls_private_key, material.management_tls_private_key);
  assert.doesNotMatch(JSON.stringify(rotation), /BEGIN PRIVATE KEY|synthetic-|postgresql:/);

  let active = { pin: previous, ready: true, previousTasks: 0 };
  let writes = 0;
  let lost = true;
  const workload = {
    async read() { return active; },
    async publish(pin) {
      writes += 1;
      const restoring = pin.versionId === previous.versionId;
      if (!lost) active = { pin, ready: restoring, previousTasks: restoring ? 0 : 1 };
      throw Error("publish reply lost");
    },
  };
  const input = { rotation, store, workload, signal, direction: "activate" };
  assert.equal(await publishTenantManagementTlsRotation(input), "UNCONFIRMED");
  assert.equal(writes, 1);
  lost = false;
  assert.equal(await publishTenantManagementTlsRotation(input), "PENDING");
  assert.equal(await publishTenantManagementTlsRotation(input), "PENDING");
  assert.equal(writes, 2);
  active = { pin: rotation.candidate, ready: true, previousTasks: 0 };
  assert.equal(await publishTenantManagementTlsRotation(input), "ALREADY_READY");
  assert.equal(await publishTenantManagementTlsRotation({ ...input, direction: "rollback" }), "READY");
  assert.deepEqual(active.pin, previous);
  assert.equal(writes, 3);
  assert.equal(versions.size, 2);
});
