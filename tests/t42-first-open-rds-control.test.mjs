import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import { deriveExpressFirstOwnerPassword } from "../lib/deployments/execution/express-first-owner-derive.ts";
import { sha256Hex } from "../lib/deployments/execution/hash.ts";
import { validateConfigurationSchema } from "../lib/templates/validation.ts";
import { createFirstOpenPrivateControlTransport, createFirstOpenPrivateSecretReader, createFirstOpenRdsControl,
  verifyFirstOpenDirectApplicationSecret } from "../ops/platform-hosting-v1/first-open-rds-control.ts";
import { FIRST_OPEN_TASK_ROLE } from "../ops/platform-hosting-v1/first-open-task-identity.ts";
import tenantManagementTls from "../ops/platform-hosting-v1/tenant-management-tls.cjs";

const hostname = "review-tenant.sandbox.techlong.cloud";
const albDnsName = "internal-reviewed-alb.ca-central-1.elb.amazonaws.com";
const signal = () => new AbortController().signal;
const req = { method: "GET", url: `https://${hostname}:8443/api/saas/control`, headers: { host: hostname } };

function transport({ addresses = ["10.31.10.5"], peer = "10.31.10.5", statusCode = 200, failure } = {}) {
  const trace = [];
  const port = createFirstOpenPrivateControlTransport({ hostname, albDnsName,
    clientCertificatePem: "offline-client-certificate", clientPrivateKeyPem: "offline-client-private-key",
    resolve: async name => { trace.push(name); return addresses.map(address => ({ address, family: 4 })); },
    request(options, receive) {
      trace.push(options);
      const client = new EventEmitter();
      client.end = body => {
        trace.push(body);
        queueMicrotask(() => failure ? client.emit("error", failure) : receive(Object.assign(
          Readable.from(['{"sampled":true}']), { statusCode, socket: { remoteAddress: peer, authorized: true } })));
      };
      return client;
    },
  });
  return { port, trace };
}

test("control dials a DNS-checked internal IPv4 address and preserves exact tenant SNI, Host and CA checks", async () => {
  const { port, trace } = transport();
  assert.deepEqual(await port.send(req, { signal: signal() }), { status: 200, body: { sampled: true } });
  const [resolved, options] = trace;
  assert.equal(resolved, albDnsName);
  assert.equal(options.hostname, "10.31.10.5");
  assert.equal(options.servername, hostname);
  assert.equal(options.headers.host, hostname);
  assert.equal(options.port, 8443);
  assert.equal(options.agent, false);
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.checkServerIdentity("irrelevant", { subjectaltname: `DNS:${hostname}` }), undefined);
  assert.equal(options.checkServerIdentity("irrelevant", { subjectaltname: "DNS:other.example" }).code, "ERR_TLS_CERT_ALTNAME_INVALID");
});

test("control rejects other destinations and DNS with any non-private IPv4, and never follows a redirect", async () => {
  const { port, trace } = transport({ addresses: ["10.31.10.5", "192.0.2.42"] });
  await assert.rejects(port.send({ ...req, url: req.url.replace(hostname, "other.sandbox.techlong.cloud") }, { signal: signal() }), /ENDPOINT_SCOPE/);
  await assert.rejects(port.send({ ...req, url: req.url + "?from=public" }, { signal: signal() }), /ENDPOINT_SCOPE/);
  assert.deepEqual(trace, []);
  await assert.rejects(port.send(req, { signal: signal() }), /PRIVATE_DNS_SCOPE/);
  assert.deepEqual(trace, [albDnsName]);
  const foreign = transport({ peer: "10.31.20.5" });
  await assert.rejects(foreign.port.send(req, { signal: signal() }), /TRANSPORT_UNCONFIRMED/);
  const redirect = transport({ statusCode: 302 });
  assert.equal((await redirect.port.send(req, { signal: signal() })).status, 302);
  assert.equal(redirect.trace.length, 3);
});

const appInstanceId = "app_review_tenant";
const workspaceId = "ws_review_workspace";
const productId = "prd_restaurant_order_system";
const templateVersionId = "tplver_" + "d".repeat(32);
const environmentId = "env_aws_sandbox_ca_central_1";
const stableIdentityHash = "e".repeat(64);
const ownerDeploymentId = "dep_review_tenant";
const fence = { schemaVersion: 1, intent: "provision", state: "active", epoch: 1, ownerDeploymentId,
  operationHash: "6".repeat(64), marker: `tl_epoch_${stableIdentityHash.slice(0, 24)}_g1_e1`,
  resourceFence: { schemaVersion: 1, generation: 1, ownerDeploymentId, ownershipMarker: `tl_owner_${stableIdentityHash.slice(0, 32)}_g1`,
    identity: { schemaVersion: 1, appInstanceId, workspaceId, productId, environmentId, cellKey: "cell-sandbox-1",
      databaseName: "tenant_review_db", roleName: "tenant_review_role", secretName: "techlong/sandbox/tenant/review_tenant/runtime", stableIdentityHash } } };
const secretPrefix = "arn:aws:secretsmanager:ca-central-1:402010193138:secret:";
const applicationSecret = { arn: secretPrefix + "techlong/sandbox/tenant/review_tenant/runtime/g1-abcdef", versionId: "4".repeat(32) };
const credentials = { arn: secretPrefix + "techlong/first-open/control-private-abcdef", versionId: "5".repeat(32), subject: "first-open-reviewed",
  signingPublicKeySha256: "2".repeat(64), clientCertificateSha256: "3".repeat(64), clientCaSha256: "4".repeat(64) };
const artifactRef = "402010193138.dkr.ecr.ca-central-1.amazonaws.com/techlong-sandbox-speedfeast@sha256:" + "7".repeat(64);
const schema = { schemaVersion: 2, contract: "speedfeast-saas-control-v1", fields: [
  { key: "storeName", label: "Store name", type: "text", source: "customer", required: true,
    minLength: 1, maxLength: 120, outputPath: "/default_store/name" },
  { key: "ownerUsername", label: "Owner username", type: "text", source: "customer", required: true,
    minLength: 3, maxLength: 64, format: "merchant_username", outputPath: "/first_owner/username" },
  { key: "ownerDisplayName", label: "Owner display name", type: "text", source: "customer", required: true,
    minLength: 1, maxLength: 80, outputPath: "/first_owner/display_name" },
] };
const configuration = { storeName: "Synth Store", ownerUsername: "owner.one", ownerDisplayName: "Synth Owner" };
const configurationHash = await sha256Hex(configuration);
const configurationSchemaSha256 = await sha256Hex(validateConfigurationSchema(schema).data);
const context = { appInstance: { id: appInstanceId, workspaceId, productId, templateVersionId }, tenantExternalOperation: fence,
  deployment: { id: ownerDeploymentId, appInstanceId, environmentId, artifactRef, configurationHash } };
const target = { hostname, appInstanceId, externalFence: fence, signal: signal() };
const hmac = Buffer.alloc(32, 65);

async function fixture({ active = true, wrongVersion = false, changedSchema = false, direct, uncertain = false, readControl } = {}) {
  const trace = [];
  const signing = direct && generateKeyPairSync("rsa", { modulusLength: 3072,
    privateKeyEncoding: { format: "pem", type: "pkcs8" }, publicKeyEncoding: { format: "pem", type: "spki" } });
  const tls = direct && await tenantManagementTls.generateTenantManagementTls(hostname, { opensslPath: process.env.TEST_OPENSSL_EXECUTABLE });
  const fingerprint = tls && tenantManagementTls.inspectTenantManagementTls(tls, hostname).managementTlsFingerprintSha256;
  const now = Date.now();
  const readDb = { prepare(sql) { return { bind(...values) { return { async all() {
    trace.push(values);
    if (sql.includes("public.app_instances")) return { results: [{ id: appInstanceId, template_version_id: templateVersionId,
      configuration_snapshot: JSON.stringify(configuration) }] };
    assert.match(sql, /public\.app_instance_template_versions/);
    return { results: [{ id: templateVersionId, status: "published",
      configuration_schema: JSON.stringify(changedSchema ? { ...schema, fields: schema.fields.slice(0, 2) } : schema) }] };
  } }; } }; } };
  async function ports() { return createFirstOpenRdsControl({ identity: { roleArn: FIRST_OPEN_TASK_ROLE, credentials() { assert.fail("offline credentials"); } },
    fence, hostname, albDnsName: direct ? "reviewed.ca-central-1.elb.amazonaws.com" : albDnsName,
    templateVersionId, configurationHash, configurationSchemaSha256, artifactRef,
    writeBefore: now + 10_000, readDb, credentials: signing ? { arn: credentials.arn, versionId: credentials.versionId,
      subject: credentials.subject, signingPublicKeySha256: await sha256Hex(signing.publicKey) } : credentials,
    applicationSecret: { ...applicationSecret, ...(tls && { managementTlsFingerprintSha256: fingerprint }) }, now: () => now,
    ...(direct && { sharedAlb: true, firstOpenExecutionId: "exec_" + "b".repeat(32),
      privateTarget: async () => ({ address: "10.31.10.25", taskArn: "synthetic-task", eniId: "eni-01234567" }) }),
    async assertActive(requestFence) { trace.push("active"); assert.deepEqual(requestFence, fence); if (!active) throw Error("fixture lease not active"); },
  }, { async readSecret(command) {
    trace.push(command.input);
    return { ARN: command.input.SecretId, VersionId: wrongVersion ? "f".repeat(32) : command.input.VersionId,
      SecretString: command.input.SecretId === applicationSecret.arn ? JSON.stringify({ database_url: "offline", hmac_secret_key: hmac.toString("base64url"),
        jwt_secret_key: "offline", stripe_secret_key: "offline", stripe_webhook_secret: "offline", ...tls }) : signing ?
        JSON.stringify({ signingPrivateKeyPem: signing.privateKey, signingPublicKeyPem: signing.publicKey }) : "{}" };
  }, transport() { assert.fail("offline control connection must not be attempted"); },
  directTransport(options) {
    assert.equal(new X509Certificate(options.certificatePem).checkHost(hostname), hostname);
    assert.equal(options.certificateFingerprintSha256, fingerprint);
    const scoped = { external_operation_epoch: fence.epoch, external_operation_intent: fence.intent,
      external_operation_marker: fence.marker, external_operation_hash: fence.operationHash };
    return { async send(request, { signal }) {
      const peer = await options.resolve(signal);
      const claims = JSON.parse(Buffer.from(request.headers.authorization.split(".")[1], "base64url"));
      assert.equal(claims.aud, `speedfeast-instance:${appInstanceId}:execution:exec_${"b".repeat(32)}`);
      assert.equal(peer.address, "10.31.10.25");
      trace.push({ method: request.method, url: request.url });
      if (request.method === "POST") {
        if (uncertain) throw Error("TRANSPORT_UNCONFIRMED");
        return { status: 201, body: { success: true, replayed: false, ...scoped } };
      }
      if (readControl) return { status: 200, body: { success: true, control: readControl() } };
      return { status: 200, body: { success: true, control: { control_api_version: "1.0", ...scoped,
        instance: { external_instance_id: appInstanceId, status: "active" }, desired_configuration_hash: configurationHash,
        image_revision: artifactRef.split("@")[1] } } };
    } };
  } }); }
  return ports().then(ports => ({ ...ports, trace,
    compile: () => ports.controlPayloadCompiler.compile({ context, configurationHash, externalFence: fence, signal: signal() }) }));
}

test("owner payload uses readonly exact template and app Secret version only after the active fence", async () => {
  const { controlClient, compile, trace } = await fixture();
  assert.deepEqual(trace, []);
  const { compiledPayload } = await compile();
  assert.deepEqual(trace.slice(0, 4), ["active", [appInstanceId, workspaceId, productId, templateVersionId], [templateVersionId], "active"]);
  assert.deepEqual(trace[4], { SecretId: applicationSecret.arn, VersionId: applicationSecret.versionId });
  const expected = deriveExpressFirstOwnerPassword(hmac, { stableIdentity: stableIdentityHash, appInstanceId, templateVersionId,
    generation: 1, versionId: applicationSecret.versionId }).toString("base64url");
  assert.equal(compiledPayload.first_owner.password, expected);
  const post = { ...target, compiledPayload, idempotencyKey: `${ownerDeploymentId}:${configurationHash}` };
  await assert.rejects(controlClient.provision(post), /CREDENTIAL_MATERIAL/);
  assert.equal("password" in compiledPayload.first_owner, false);
  await assert.rejects(controlClient.provision(post), /PROVISION_SCOPE/);
  assert.equal(trace.filter(event => event?.SecretId === credentials.arn).length, 1);
  assert.deepEqual(trace.at(-1), { SecretId: credentials.arn, VersionId: credentials.versionId });
});

test("control rejects a missing active lease, mismatched immutable config and a different provider Secret version", async () => {
  const inactive = await fixture({ active: false });
  await assert.rejects(inactive.controlClient.waitUntilHealthy(target), /lease not active/);
  await assert.rejects(inactive.compile(), /lease not active/);
  assert.deepEqual(inactive.trace, ["active", "active"]);
  const wrongSchema = await fixture({ changedSchema: true });
  await assert.rejects(wrongSchema.compile(), /TEMPLATE_BINDING/);
  assert.equal(wrongSchema.trace.some(event => event?.SecretId), false);
  const wrongSecret = await fixture({ wrongVersion: true });
  await assert.rejects(wrongSecret.compile(), /SECRET_BINDING/);
  const wrongTarget = await fixture();
  await assert.rejects(wrongTarget.controlClient.waitUntilHealthy({ ...target, appInstanceId: "app_other" }), /ENDPOINT_SCOPE/);
  assert.deepEqual(wrongTarget.trace, []);
});

test("direct Management POST and independent configuration readback use TLS 9443 and the execution audience", async () => {
  const { controlClient, compile, trace } = await fixture({ direct: true });
  assert.equal((await controlClient.waitUntilHealthy(target)).ready, true);
  const { compiledPayload } = await compile();
  assert.deepEqual(await controlClient.provision({ ...target, compiledPayload,
    idempotencyKey: `${ownerDeploymentId}:${configurationHash}` }), { accepted: true });
  assert.equal((await controlClient.readConfiguration(target)).desiredConfigurationHash, configurationHash);
  assert.deepEqual(trace.filter(step => step?.method), [
    { method: "GET", url: `https://${hostname}:9443/api/saas/control` },
    { method: "POST", url: `https://${hostname}:9443/api/saas/provision` },
    { method: "GET", url: `https://${hostname}:9443/api/saas/control` },
  ]);
});

test("direct preflight accepts a fresh singleton only from the approved image, without accepting it as provisioned", async () => {
  const fresh = { control_api_version: "1.2", image_revision: artifactRef.split("@")[1],
    desired_configuration_hash: null, external_operation_epoch: null, external_operation_intent: null,
    external_operation_marker: null, external_operation_hash: null,
    instance: { external_instance_id: null, status: "active", provisioned_at: null } };
  let current = fresh;
  const { controlClient } = await fixture({ direct: true, readControl: () => current });
  assert.equal((await controlClient.waitUntilHealthy(target)).ready, true);
  assert.equal((await controlClient.readConfiguration(target)).ready, false);
  for (current of [{ ...fresh, image_revision: "sha256:" + "8".repeat(64) },
    { ...fresh, instance: { ...fresh.instance, external_instance_id: "app_other" } },
    { ...fresh, external_operation_epoch: 1 }]) {
    assert.equal((await controlClient.waitUntilHealthy(target)).ready, false);
  }
});

test("direct Management never resends a provision after an ambiguous transport result", async () => {
  const { controlClient, compile, trace } = await fixture({ direct: true, uncertain: true });
  const { compiledPayload } = await compile();
  const input = { ...target, compiledPayload, idempotencyKey: `${ownerDeploymentId}:${configurationHash}` };
  await assert.rejects(controlClient.provision(input), /TRANSPORT_UNCONFIRMED/);
  await assert.rejects(controlClient.provision(input), /PROVISION_SCOPE/);
  assert.equal(trace.filter(step => step?.method === "POST").length, 1);
});

test("direct preflight requires a complete fixed-version binding before tenant writes", async () => {
  const tls = await tenantManagementTls.generateTenantManagementTls(hostname, { opensslPath: process.env.TEST_OPENSSL_EXECUTABLE });
  const fingerprint = tenantManagementTls.inspectTenantManagementTls(tls, hostname).managementTlsFingerprintSha256;
  const pin = { ...applicationSecret, managementTlsFingerprintSha256: fingerprint };
  const business = { database_url: "synthetic-database", hmac_secret_key: "synthetic-hmac", jwt_secret_key: "synthetic-jwt",
    stripe_secret_key: "synthetic-payment", stripe_webhook_secret: "synthetic-hook" };
  const now = Date.now();
  const window = { now, through: now + 10_000 };
  assert.deepEqual(verifyFirstOpenDirectApplicationSecret(JSON.stringify({ ...business, ...tls }), pin, hostname, window),
    { databaseUrl: business.database_url });
  assert.throws(() => verifyFirstOpenDirectApplicationSecret(JSON.stringify({ ...business, ...tls }),
    { ...pin, managementTlsFingerprintSha256: "0".repeat(64) }, hostname, window), /SECRET_CERTIFICATE/);
  assert.throws(() => verifyFirstOpenDirectApplicationSecret(JSON.stringify(business), pin, hostname, window), /SECRET_MATERIAL/);
});

test("fixed-version Secret transport accepts the deployed region without resolving credentials", () => {
  const identity = { roleArn: "arn:aws:iam::123456789012:role/portable-web",
    credentials() { assert.fail("constructing the transport must not resolve credentials"); } };
  assert.equal(typeof createFirstOpenPrivateSecretReader(identity, "official", "eu-west-1"), "function");
});
