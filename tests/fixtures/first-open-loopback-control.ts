import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { createHmac, generateKeyPairSync, randomBytes, randomUUID, verify, X509Certificate } from "node:crypto";
import { createServer, request, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { once } from "node:events";
import { checkServerIdentity } from "node:tls";
import { fileURLToPath } from "node:url";
import { MtlsSaaSControlClient, type SaaSControlTransport } from "../../lib/deployments/execution/control-client.ts";
import { firstOpenControlAudience, Rs256SaaSControlTokenProvider } from "../../lib/deployments/execution/control-jwt.ts";
import { generateTenantManagementTls } from "../../ops/platform-hosting-v1/tenant-management-tls.cjs";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";

type FormalTenantDatabaseProof = {
  commits: number;
  rollbacks: number;
  preflightPoolReads: number;
  provisionedPoolReads: number;
  instances: number;
  completedOperations: number;
  provisioningAuditRows: number;
};

type LoopbackTarget = { hostname: string; baseDomain: string; instanceId: string; executionId: string;
  imageDigest: string; platformHostname: string };
type PublicReadiness = { configurationHash: string; region: string; database: string; username: string };
type EndpointSpec = LoopbackTarget & { certificatePem: string; privateKeyPem: string;
  jwtPrivateKeyPem: string; jwtPublicKeyPem: string; readiness: PublicReadiness };

export type FirstOpenSurvivingTenantFork = {
  start(spec: EndpointSpec): Promise<number>;
  bind(fence: TenantExternalOperationFence): Promise<boolean>;
  inspect(): Promise<FormalTenantDatabaseProof>;
  technical?(path: "/health" | "/ready", signal: AbortSignal): Promise<number>;
};

function awaitTenantMessage<T>(process: ChildProcess, select: (message: unknown) => T | undefined): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => finish(Error("Formal tenant fixture timed out")), 8_000);
    function finish(error?: Error, value?: T) {
      clearTimeout(timeout);
      process.off("message", onMessage).off("error", onError).off("exit", onExit);
      if (error) reject(error);
      else resolve(value as T);
    }
    function onMessage(message: unknown) {
      const value = select(message);
      if (value !== undefined) finish(undefined, value);
    }
    function onError(error: Error) { finish(error); }
    function onExit(code: number | null) { finish(Error(`Formal tenant fixture exited: ${code}`)); }
    process.on("message", onMessage).once("error", onError).once("exit", onExit);
  });
}

function formalServer(input: LoopbackTarget, certificatePem: string, privateKeyPem: string, jwtPublicKeyPem: string,
  buyer?: PublicReadiness & { hmac: string }) {
  const tenantBackendRoot = process.env.TEST_TENANT_BACKEND_ROOT;
  assert.ok(tenantBackendRoot, "local tenant repository is required");
  const entry = fileURLToPath(new URL("./first-open-formal-tenant-server.cjs", import.meta.url));
  return fork(entry, [tenantBackendRoot, ...(buyer ? ["public"] : [])], { execArgv: [], env: {
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    NODE_ENV: "production",
    APP_IMAGE_REVISION: input.imageDigest,
    TECHLONG_SAAS_CONTROL_TLS_PORT: "9443",
    TECHLONG_SAAS_CONTROL_TLS_NAME: input.hostname,
    TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE: certificatePem,
    TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY: privateKeyPem,
    SAAS_INSTANCE_ID: input.instanceId,
    SAAS_CONTROL_PUBLIC_KEY: jwtPublicKeyPem,
    SAAS_JWT_ISSUER: `https://${input.platformHostname}`,
    SAAS_JWT_AUDIENCE: firstOpenControlAudience(input.instanceId, input.executionId),
    ...(buyer && {
      AWS_REGION: buyer.region,
      PGDATABASE: buyer.database,
      PGUSER: buyer.username,
      APP_EXPECTED_CONFIGURATION_HASH: buyer.configurationHash,
      HMAC_SECRET_KEY: buyer.hmac,
    }),
  }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
}

function listenInfo(child: ChildProcess) {
  return awaitTenantMessage(child, value => {
    const message = value as { kind: string; port: number; publicPort?: number; pid: number };
    return message.kind === "listening" ? message : undefined;
  });
}

function databaseProof(child: ChildProcess, command: "proof" | "close") {
  const reply = awaitTenantMessage(child, value => {
    const message = value as { kind: string; proof?: FormalTenantDatabaseProof };
    return message.kind === (command === "close" ? "closed" : "proof") ? message.proof : undefined;
  });
  child.send(command);
  return reply;
}

function httpsLoopback(hostname: string, certificatePem: string, port: number, path: string, method: string,
  headers: Record<string, string>, requestBody: string | undefined, signal: AbortSignal) {
  const leaf = new X509Certificate(certificatePem);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const client = request({ hostname: "127.0.0.1", port, servername: hostname, path, method, headers, minVersion: "TLSv1.3",
      agent: false, signal, ca: certificatePem, rejectUnauthorized: true,
      checkServerIdentity: (_name, peer) => checkServerIdentity(hostname, peer) ??
        (peer.raw.equals(leaf.raw) ? undefined : Error("fixture certificate pin mismatch")),
    }, async res => {
      try {
        const data: Buffer[] = [];
        for await (const chunk of res) data.push(Buffer.from(chunk));
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(data).toString("utf8") });
      } catch (error) { reject(error); }
    });
    client.on("error", reject);
    client.end(requestBody);
  });
}

function loopbackClient(input: LoopbackTarget, transport: SaaSControlTransport, tokenProvider: Rs256SaaSControlTokenProvider) {
  return new MtlsSaaSControlClient(transport, tokenProvider, { baseDomain: input.baseDomain, firstOpenExecutionId: input.executionId,
    privateControlPort: 9443, privateFirstOpenImageDigest: input.imageDigest });
}

function loopbackToken(input: LoopbackTarget, privateKeyPem: string) {
  return new Rs256SaaSControlTokenProvider({ issuer: `https://${input.platformHostname}`, subject: "loopback-control",
    privateKeyPem, firstOpenExecutionId: input.executionId });
}

export async function firstOpenLoopbackControl(input: LoopbackTarget & {
  runtimeTls?: { management_tls_certificate: string; management_tls_private_key: string };
  surviving?: FirstOpenSurvivingTenantFork;
  readiness?: PublicReadiness;
  signingKeys?: { signingPublicKeyPem: string; signingPrivateKeyPem: string };
}): Promise<{
  createClient(): MtlsSaaSControlClient;
  transport: SaaSControlTransport;
  technical(path: "/health" | "/ready", signal: AbortSignal): Promise<number>;
  certificateFingerprintSha256: string;
  formalTenantDatabaseProof?: FormalTenantDatabaseProof;
  requests: string[];
  close(): Promise<void>;
}> {
  const certificate = input.runtimeTls ?? await generateTenantManagementTls(input.hostname, { opensslPath: process.env.TEST_OPENSSL_EXECUTABLE });
  const { management_tls_certificate: certificatePem, management_tls_private_key: privateKeyPem } = certificate;
  const leaf = new X509Certificate(certificatePem);
  const { signingPrivateKeyPem: jwtPrivateKeyPem, signingPublicKeyPem: jwtPublicKeyPem } = input.signingKeys ?? (() => {
    const jwt = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return {
      signingPrivateKeyPem: jwt.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      signingPublicKeyPem: jwt.publicKey.export({ format: "pem", type: "spki" }).toString(),
    };
  })();
  const issuer = `https://${input.platformHostname}`;
  const tokenProvider = loopbackToken(input, jwtPrivateKeyPem);
  const requests: string[] = [];
  const tenantBackendRoot = process.env.TEST_TENANT_BACKEND_ROOT;
  let formalTenant: ChildProcess | undefined;
  let formalPublicPort: number | undefined;
  let formalTenantDatabaseProof: FormalTenantDatabaseProof | undefined;
  let configurationHash: string | null = null;
  let idempotencyKey: string | undefined;
  let endpoint: Promise<number> | undefined;
  const server = createServer({ key: privateKeyPem, cert: certificatePem, minVersion: "TLSv1.3" }, async (req, res) => {
    res.setHeader("content-type", "application/json");
    try {
      const [encodedHeader, payload, signature] = (req.headers.authorization ?? "").slice("Bearer ".length).split(".");
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      assert.equal(req.headers.host, input.hostname);
      assert.equal(claims.iss, issuer);
      assert.equal(claims.aud, firstOpenControlAudience(input.instanceId, input.executionId));
      assert.equal(claims.instance_id, input.instanceId);
      assert.equal(claims.scope, "speedfeast:control");
      assert.ok(claims.exp > Math.floor(Date.now() / 1000));
      assert.ok(verify("RSA-SHA256", Buffer.from(`${encodedHeader}.${payload}`), jwtPublicKeyPem, Buffer.from(signature, "base64url")));
      const fence = { external_operation_epoch: Number(req.headers["x-techlong-external-operation-epoch"]),
        external_operation_intent: req.headers["x-techlong-external-operation-intent"],
        external_operation_marker: req.headers["x-techlong-external-operation-marker"],
        external_operation_hash: req.headers["x-techlong-external-operation-hash"] };
      if (req.method === "POST" && req.url === "/api/saas/provision") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        assert.equal(body.instance.external_instance_id, input.instanceId);
        for (const [name, value] of Object.entries(fence)) assert.equal(body.instance.metadata[name], value);
        const key = req.headers["idempotency-key"];
        assert.equal(typeof key, "string");
        assert.ok(!idempotencyKey || idempotencyKey === key);
        const replayed = !!idempotencyKey;
        idempotencyKey = String(key);
        assert.match(body.instance.metadata.configuration_hash, /^[a-f0-9]{64}$/);
        configurationHash = body.instance.metadata.configuration_hash;
        res.end(JSON.stringify({ success: true, replayed, ...fence }));
      } else {
        assert.equal(req.method, "GET");
        assert.equal(req.url, "/api/saas/control");
        res.end(JSON.stringify({ success: true, control: { control_api_version: "1.0", ...fence,
          image_revision: input.imageDigest, desired_configuration_hash: configurationHash,
          instance: { external_instance_id: input.instanceId, status: configurationHash ? "active" : "pending" } } }));
      }
    } catch {
      res.statusCode = 403;
      res.end(JSON.stringify({ error: "fixture control rejected" }));
    }
  });
  async function openListener() {
    if (input.surviving) {
      const { hostname, baseDomain, instanceId, executionId, imageDigest, platformHostname, readiness } = input;
      assert.ok(readiness && /^[a-f0-9]{64}$/.test(readiness.configurationHash));
      return input.surviving.start({ hostname, baseDomain, instanceId, executionId, imageDigest, platformHostname, readiness,
        certificatePem, privateKeyPem, jwtPublicKeyPem, jwtPrivateKeyPem });
    }
    if (tenantBackendRoot) {
      formalTenant = formalServer(input, certificatePem, privateKeyPem, jwtPublicKeyPem,
        input.readiness && { ...input.readiness, hmac: randomBytes(32).toString("hex") });
      try {
        const listening = await listenInfo(formalTenant);
        formalPublicPort = listening.publicPort;
        return listening.port;
      } catch (error) {
        formalTenant.kill();
        throw error;
      }
    }
    // The platform-only test suites do not install the tenant repository.
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return address.port;
  }
  const transport: SaaSControlTransport = { async send(outbound, { signal }) {
    const url = new URL(outbound.url);
    assert.equal(url.host, `${input.hostname}:9443`);
    endpoint ??= openListener();
    const port = await endpoint;
    const result = await httpsLoopback(input.hostname, certificatePem, port, url.pathname,
      outbound.method, outbound.headers, outbound.body, signal);
    requests.push(`${outbound.method} ${url.pathname}`);
    return { status: result.status, body: JSON.parse(result.body) };
  } };
  const createClient = () => loopbackClient(input, transport, tokenProvider);
  return { createClient, transport, certificateFingerprintSha256: leaf.fingerprint256.replaceAll(":", "").toLowerCase(), requests,
    async technical(path, signal) {
      if (input.surviving?.technical) return input.surviving.technical(path, signal);
      assert.ok(formalPublicPort);
      return (await httpsLoopback(input.hostname, certificatePem, formalPublicPort, path, "GET", { host: input.hostname }, undefined, signal)).status;
    },
    get formalTenantDatabaseProof() { return formalTenantDatabaseProof; },
    async close() {
      if (endpoint && input.surviving) formalTenantDatabaseProof = await input.surviving.inspect();
      if (formalTenant) {
        if (!formalTenant.connected) return;
        try {
          formalTenantDatabaseProof = await databaseProof(formalTenant, "close");
        } finally {
          if (formalTenant.connected) formalTenant.disconnect();
        }
      }
      if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } };
}

/** Keep the original tenant process and the committed SQL double under the local test parent. */
export function createSurvivingTenantEndpoints() {
  type Endpoint = { spec: EndpointSpec; child: ChildProcess; port: number; publicPort: number;
    fence?: TenantExternalOperationFence; closed: boolean; buyerHmac: string; privateCertificatePem: string };
  const tenants = new Map<string, Endpoint>();
  function get(executionId: string) {
    const tenant = tenants.get(executionId);
    assert.ok(tenant, "tenant endpoint was not opened");
    return tenant;
  }
  function send(tenant: Endpoint, port: number, path: string, signal: AbortSignal, method = "GET",
    headers: Record<string, string> = { host: tenant.spec.hostname }, body?: string) {
    const certificatePem = port === tenant.port ? tenant.privateCertificatePem : tenant.spec.certificatePem;
    return httpsLoopback(tenant.spec.hostname, certificatePem, port, path, method, headers, body, signal);
  }
  async function close(executionId: string) {
    const tenant = get(executionId);
    if (tenant.closed) return;
    try {
      await databaseProof(tenant.child, "close");
      tenant.closed = true;
    } finally {
      if (tenant.child.connected) tenant.child.disconnect();
    }
  }
  return {
    async start(executionId: string, spec: EndpointSpec) {
      assert.equal(spec.executionId, executionId);
      assert.equal(tenants.has(executionId), false);
      const buyerHmac = randomBytes(32).toString("hex");
      const child = formalServer(spec, spec.certificatePem, spec.privateKeyPem, spec.jwtPublicKeyPem, { ...spec.readiness, hmac: buyerHmac });
      try {
        const { port, publicPort, pid } = await listenInfo(child);
        assert.ok(publicPort && publicPort !== port);
        assert.equal(pid, child.pid);
        tenants.set(executionId, { spec, child, port, publicPort, closed: false, buyerHmac, privateCertificatePem: spec.certificatePem });
        return port;
      } catch (error) {
        child.kill();
        throw error;
      }
    },
    async bind(executionId: string, fence: TenantExternalOperationFence) {
      const tenant = get(executionId);
      assert.equal(tenant.fence, undefined);
      assert.equal(fence.resourceFence.identity.appInstanceId, tenant.spec.instanceId);
      assert.equal(fence.state, "active");
      tenant.fence = structuredClone(fence);
      return true;
    },
    inspect(executionId: string) { return databaseProof(get(executionId).child, "proof"); },
    async technical(executionId: string, path: "/health" | "/ready") {
      const tenant = get(executionId);
      assert.ok(path === "/health" || path === "/ready");
      return (await send(tenant, tenant.publicPort, path, AbortSignal.timeout(8_000))).status;
    },
    certificate(executionId: string) { return get(executionId).spec.certificatePem; },
    initialManagementTls(executionId: string) {
      const { spec: { certificatePem, privateKeyPem } } = get(executionId);
      return { management_tls_certificate: certificatePem, management_tls_private_key: privateKeyPem };
    },
    async deployManagementTls(executionId: string, material: { management_tls_certificate: string; management_tls_private_key: string }) {
      const tenant = get(executionId);
      assert.ok(!tenant.closed);
      const { management_tls_certificate: certificatePem, management_tls_private_key: privateKeyPem } = material;
      const reply = awaitTenantMessage(tenant.child, value =>
        (value as { kind: string }).kind === 'management-tls-rotated' ? true : undefined);
      tenant.child.send({ kind: 'rotate-management-tls', certificatePem, privateKeyPem });
      assert.equal(await reply, true);
      tenant.privateCertificatePem = certificatePem;
    },
    async setManagementReadUnavailable(executionId: string, unavailable: boolean) {
      const tenant = get(executionId);
      assert.ok(!tenant.closed);
      const reply = awaitTenantMessage(tenant.child, value =>
        (value as { kind: string }).kind === "management-read-availability-set" ? true : undefined);
      tenant.child.send({ kind: "set-management-read-unavailable", unavailable });
      assert.equal(await reply, true);
    },
    rotationVerificationPorts(executionId: string, privateIp: string, observeStatus: (status: number) => void) {
      const tenant = get(executionId);
      assert.ok(!tenant.closed);
      const { spec, port } = tenant;
      return {
        tokenProvider: loopbackToken(spec, spec.jwtPrivateKeyPem),
        configurationHash: spec.readiness.configurationHash,
        request(options: RequestOptions, receive: (response: IncomingMessage) => void) {
          assert.equal(options.hostname, privateIp);
          assert.equal(options.servername, spec.hostname);
          assert.equal(options.port, 9443);
          assert.equal(options.rejectUnauthorized, true);
          assert.equal(options.method, "GET");
          assert.equal(options.path, "/api/saas/control");
          return request({ ...options, hostname: "127.0.0.1", port }, response => {
            assert.equal(response.socket.remoteAddress, "127.0.0.1");
            // Model only the VPC address at the local network boundary.
            Object.defineProperty(response.socket, "remoteAddress", { value: privateIp });
            observeStatus(response.statusCode ?? 0);
            receive(response);
          });
        },
      };
    },
    async assertStaleManagementPinRejected(executionId: string) {
      const { spec, port } = get(executionId);
      await assert.rejects(httpsLoopback(spec.hostname, spec.certificatePem, port, '/api/saas/control', 'GET',
        { host: spec.hostname }, undefined, AbortSignal.timeout(8_000)), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    },
    async probe(executionId: string) {
      const tenant = get(executionId);
      const { spec, fence, child, port, publicPort } = tenant;
      assert.ok(fence && !tenant.closed);
      const signal = AbortSignal.timeout(8_000);
      const before = await databaseProof(child, "proof");
      const health = await send(tenant, publicPort, "/health", signal);
      const ready = await send(tenant, publicPort, "/ready", signal);
      const clientId = "offline-buyer";
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = randomUUID();
      const signature = createHmac("sha256", tenant.buyerHmac).update(`${clientId}-${timestamp}-${nonce}-`).digest("base64");
      const business = await send(tenant, publicPort, "/api/stores/bootstrap", signal, "GET", {
        host: spec.hostname, "x-client-id": clientId, "x-timestamp": timestamp, "x-nonce": nonce, "x-signature": signature,
      });
      const managementRoot = await send(tenant, publicPort, "/api/saas", signal);
      const managementPath = await send(tenant, publicPort, "/api/saas/control", signal);
      assert.equal(health.status, 200);
      assert.equal(ready.status, 200);
      assert.equal(business.status, 200);
      assert.deepEqual(JSON.parse(health.body), { status: "ok" });
      assert.deepEqual(JSON.parse(ready.body), { status: "ready" });
      assert.equal(managementRoot.status, 404);
      assert.equal(managementPath.status, 404);
      const store = JSON.parse(business.body);
      assert.equal(store.success, true);
      assert.equal(store.stores.length, 1);
      assert.equal(store.selected_store_id, store.default_store_id);
      assert.equal(store.default_store_id, store.stores[0].store_id);
      assert.match(store.default_store_id, /^[a-f0-9-]{36}$/);
      const client = loopbackClient(spec, { async send(outbound, { signal: scopeSignal }) {
        const url = new URL(outbound.url);
        assert.equal(url.host, `${spec.hostname}:9443`);
        const res = await send(tenant, port, url.pathname, scopeSignal, outbound.method, outbound.headers, outbound.body);
        return { status: res.status, body: JSON.parse(res.body) };
      } }, loopbackToken(spec, spec.jwtPrivateKeyPem));
      const management = await client.readConfiguration({ appInstanceId: spec.instanceId, hostname: spec.hostname,
        externalFence: fence, signal });
      assert.deepEqual(management, { ready: true, desiredConfigurationHash: spec.readiness.configurationHash, imageRevision: spec.imageDigest });
      const proof = await databaseProof(child, "proof");
      assert.equal(proof.commits, 1);
      assert.equal(proof.instances, 1);
      assert.ok(proof.provisionedPoolReads > before.provisionedPoolReads);
      assert.deepEqual(proof, { ...before, provisionedPoolReads: proof.provisionedPoolReads });
      return { pid: child.pid, publicHealth: health.status, publicReady: ready.status, privateReady: management.ready,
        publicManagementStatuses: [managementRoot.status, managementPath.status], configurationHash: spec.readiness.configurationHash,
        buyerStatus: business.status, buyerStoreId: store.default_store_id as string, databaseProof: proof };
    },
    close,
    async assertClosed(executionId: string) {
      const tenant = get(executionId);
      assert.equal(tenant.closed, true);
      const signal = AbortSignal.timeout(4_000);
      await assert.rejects(send(tenant, tenant.publicPort, "/health", signal), { code: "ECONNREFUSED" });
      await assert.rejects(send(tenant, tenant.port, "/api/saas/control", signal), { code: "ECONNREFUSED" });
    },
    async closeAll() { await Promise.all([...tenants.keys()].map(close)); },
  };
}
