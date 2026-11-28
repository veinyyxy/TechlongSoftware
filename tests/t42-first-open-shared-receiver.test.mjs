import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { MtlsSaaSControlClient } from "../lib/deployments/execution/control-client.ts";
import { firstOpenControlAudience, Rs256SaaSControlTokenProvider } from "../lib/deployments/execution/control-jwt.ts";

const instanceId = "app_0011223344556677";
const executionId = `exec_${"1".repeat(32)}`;
const wrongExecutionId = `exec_${"2".repeat(32)}`;
const issuer = "https://techlong.cloud";
const subject = "techlong-first-open-fixture";
const host = "test.sandbox.techlong.cloud";
const stableIdentityHash = "a".repeat(64);
const operationHash = "b".repeat(64);
const marker = `tl_epoch_${stableIdentityHash.slice(0, 24)}_g1_e1`;
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = keys.privateKey.export({ type: "pkcs8", format: "pem" });
const publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" });
const signal = new AbortController().signal;
const tokenProvider = (id) => new Rs256SaaSControlTokenProvider({ issuer, subject, privateKeyPem, firstOpenExecutionId: id });

function token(id, instance = instanceId) {
  return tokenProvider(id).issue({ instanceId: instance, audience: firstOpenControlAudience(instance, id), scope: "speedfeast:control", signal });
}

test("shared Management signs the exact execution audience and retains the original tenant and epoch assertions", async () => {
  const calls = [];
  const client = new MtlsSaaSControlClient({ async send(request) {
    calls.push(request);
    return { status: 200, body: { success: true, control: { control_api_version: "1.2", instance: { external_instance_id: instanceId },
      external_operation_epoch: 1, external_operation_intent: "provision", external_operation_marker: marker,
      external_operation_hash: operationHash, image_revision: `sha256:${"c".repeat(64)}` } } };
  } }, tokenProvider(executionId), { baseDomain: "sandbox.techlong.cloud", firstOpenExecutionId: executionId });
  const fence = { schemaVersion: 1, state: "active", intent: "provision", epoch: 1, ownerDeploymentId: "dep_fixture", marker, operationHash,
    resourceFence: { ownerDeploymentId: "dep_fixture", generation: 1, identity: { appInstanceId: instanceId, stableIdentityHash } } };
  const observation = await client.waitUntilHealthy({ appInstanceId: instanceId, hostname: host, externalFence: fence, signal });
  assert.equal(observation.ready, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://${host}:8443/api/saas/control`);
  assert.equal(calls[0].headers["x-techlong-external-operation-hash"], operationHash);
  const payload = JSON.parse(Buffer.from(calls[0].headers.authorization.split(".")[1], "base64url"));
  assert.equal(payload.instance_id, instanceId);
  assert.equal(payload.aud, firstOpenControlAudience(instanceId, executionId));
  assert.equal(firstOpenControlAudience(instanceId), `speedfeast-instance:${instanceId}`);
  await assert.rejects(tokenProvider(executionId).issue({ instanceId,
    audience: firstOpenControlAudience(instanceId, wrongExecutionId), scope: "speedfeast:control", signal }), /audience/);
  assert.throws(() => firstOpenControlAudience(instanceId, "arbitrary"), /SAAS_CONTROL_FIRST_OPEN_AUDIENCE_SCOPE/);
});

const receiverRoot = process.env.FIRST_OPEN_PINNED_RECEIVER_ROOT;
test("pinned SpeedFeast receiver checks execution and tenant with its existing mTLS-aware middleware", { skip: !receiverRoot }, async () => {
  const authPath = resolve(receiverRoot, "services/saas/saas_auth.js");
  const source = readFileSync(authPath, "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(source).digest("hex"), "bbfd3c88e1ea8cbe4eda34449a1dc50da99ba83288d433ecb84e54ba0fbb4fbc");
  const { createSaasAuthMiddleware, verifyLicenseToken } = createRequire(import.meta.url)(authPath);
  const env = { SAAS_CONTROL_PUBLIC_KEY: publicKeyPem, SAAS_JWT_ISSUER: issuer, SAAS_JWT_AUDIENCE: firstOpenControlAudience(instanceId, executionId),
    SAAS_LICENSE_AUDIENCE: firstOpenControlAudience(instanceId), SAAS_INSTANCE_ID: instanceId, SAAS_REQUIRE_INSTANCE_CLAIM: "true",
    SAAS_REQUIRE_MTLS: "true", SAAS_TRUST_PROXY_MTLS_HEADER: "true", SAAS_MTLS_PROXY_MODE: "aws_alb_verify" };
  const accept = createSaasAuthMiddleware({ env });
  const mtlsHeaders = Object.fromEntries(["serial-number", "issuer", "subject", "validity"].map(name => [`x-amzn-mtls-clientcert-${name}`, "fixture"]));
  const incoming = (jwt, trustedHeaders = mtlsHeaders) => {
    const request = { headers: { ...trustedHeaders, authorization: `Bearer ${jwt}` }, socket: { authorized: false } };
    let status, result;
    accept(request, { status(code) { status = code; return this; }, json(body) { result = body; } }, () => { status = 200; });
    return { status, code: result?.code, actor: request.saasActor };
  };
  const correct = await token(executionId);
  assert.equal(incoming(correct).actor.claims.aud, env.SAAS_JWT_AUDIENCE);
  assert.equal(incoming(await token(wrongExecutionId)).status, 401);
  assert.equal(incoming(await token(executionId, "app_other_tenant")).status, 401);
  const [header, validPayload] = correct.split(".");
  const claims = JSON.parse(Buffer.from(validPayload, "base64url"));
  const otherTenant = `${header}.${Buffer.from(JSON.stringify({ ...claims, instance_id: "app_other_tenant" })).toString("base64url")}`;
  const signedOtherTenant = `${otherTenant}.${sign("RSA-SHA256", Buffer.from(otherTenant), keys.privateKey).toString("base64url")}`;
  assert.equal(incoming(signedOtherTenant).code, "SAAS_INSTANCE_CLAIM_MISMATCH");
  assert.equal(incoming(correct, {}).code, "SAAS_MTLS_REQUIRED");
  assert.equal(verifyLicenseToken(await token(undefined), env).aud, env.SAAS_LICENSE_AUDIENCE);
});
