import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { checkServerIdentity, rootCertificates, type TLSSocket } from "node:tls";
import { GetSecretValueCommand, SecretsManagerClient, type GetSecretValueCommandOutput } from "@aws-sdk/client-secrets-manager";
import { MtlsSaaSControlClient, type SaaSControlTransport } from "../../lib/deployments/execution/control-client.ts";
import { assertPrivateControlUrl } from "../../lib/deployments/execution/control-https-transport.ts";
import { Rs256SaaSControlTokenProvider } from "../../lib/deployments/execution/control-jwt.ts";
import { ImmutableTemplateSaaSControlPayloadCompiler } from "../../lib/deployments/execution/control-payload.ts";
import { clearFirstOwnerPassword } from "../../lib/deployments/execution/control-secret-redaction.ts";
import type { SaaSControlPayloadCompilerPort, SaaSControlPort, TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { deriveExpressFirstOwnerPassword } from "../../lib/deployments/execution/express-first-owner-derive.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { tenantRuntimeManagementSecretExactJsonKeys, tenantRuntimeSecretExactJsonKeys } from "../../lib/deployments/execution/tenant-aws-one-shot-adapters.ts";
import { deriveTenantRuntimeSecretName } from "../../lib/deployments/execution/tenant-database.ts";
import { validateConfigurationSchema, type TemplateConfiguration } from "../../lib/templates/validation.ts";
import { FIRST_OPEN_TASK_ACCOUNT as legacyAccount, FIRST_OPEN_TASK_REGION as legacyRegion, isFirstOpenRuntimeRole,
  type FirstOpenRuntimeIdentity } from "./first-open-task-identity.ts";
import { createFirstOpenHttpsHandler, isFirstOpenPrivateV4, type FirstOpenAwsRouting } from "./first-open-https-scope.ts";
import { firstOpenSharedAlbDnsName, firstOpenTenantHostname as hostPattern, lookupFirstOpenV4, resolveFirstOpenSharedAlbV4,
  type FirstOpenAddressLookup as Resolve } from "./first-open-shared-alb.ts";
import { createFirstOpenDirectControlTransport } from "./first-open-direct-control-transport.ts";
import { isFirstOpenTenantHostname, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import tenantManagementTls from "./tenant-management-tls.cjs";

type Task = Pick<FirstOpenRuntimeIdentity, "roleArn" | "credentials">;
type SecretPin = { arn: string; versionId: string };
export type FirstOpenApplicationSecretPin = SecretPin & { managementTlsFingerprintSha256?: string };
export type FirstOpenRdsControlCredentialPin = SecretPin & {
  subject: string;
  signingPublicKeySha256: string;
  clientCertificateSha256?: string;
  clientCaSha256?: string;
};
type KeyMaterial = { signingPrivateKeyPem: string; signingPublicKeyPem: string; clientCertificatePem: string; clientPrivateKeyPem: string; clientCaPem: string };
type ReadSecret = (request: GetSecretValueCommand, signal: AbortSignal) => Promise<GetSecretValueCommandOutput>;
type Request = (options: RequestOptions, receive: (response: IncomingMessage) => void) => ClientRequest;
const legacyBaseDomain = "sandbox.techlong.cloud";
const albPattern = /^internal-[a-z0-9-]{2,128}\.ca-central-1\.elb\.amazonaws\.com$/;
const hash = /^[a-f0-9]{64}$/;
const version = /^[A-Za-z0-9-]{32,64}$/;
const keyNames = ["clientCaPem", "clientCertificatePem", "clientPrivateKeyPem", "signingPrivateKeyPem", "signingPublicKeyPem"];
const requestTimeoutMs = 8_000;

function fail(reason: string, retryable = false): never {
  const code = `ECS_FIRST_OPEN_CONTROL_${reason}`;
  throw Object.assign(Error(code), { code, retryable });
}

async function resolvePrivate(hostname: string, resolve: Resolve) {
  const records = await resolve(hostname).catch(() => fail("PRIVATE_DNS_UNAVAILABLE", true));
  if (!records.length || records.some(row => row.family !== 4 || !isFirstOpenPrivateV4(row.address))) fail("PRIVATE_DNS_SCOPE");
  return records;
}

type TransportInput = { hostname: string; albDnsName: string; clientCertificatePem: string; clientPrivateKeyPem: string; resolve?: Resolve; request?: Request };

/** Dial an attested ALB address while retaining the tenant certificate name and Host route. */
function createFirstOpenControlTransport({ hostname, albDnsName, clientCertificatePem, clientPrivateKeyPem,
  resolve = lookupFirstOpenV4, request = httpsRequest,
}: TransportInput, shared: boolean): SaaSControlTransport {
  if (!hostPattern.test(hostname) || !(shared ? firstOpenSharedAlbDnsName : albPattern).test(albDnsName)) fail("ENDPOINT_SCOPE");
  return Object.freeze<SaaSControlTransport>({ async send(input, { signal }) {
    signal.throwIfAborted();
    const url = assertPrivateControlUrl(input.url, legacyBaseDomain);
    const path = input.method === "GET" ? "/api/saas/control" : "/api/saas/provision";
    if ((input.method !== "GET" && input.method !== "POST") || url.hostname !== hostname || url.pathname !== path || url.search ||
      (input.method === "POST") !== (typeof input.body === "string")) fail("ENDPOINT_SCOPE");
    const bodyBytes = input.body === undefined ? 0 : Buffer.byteLength(input.body);
    if (bodyBytes > 262_144) fail("REQUEST_SIZE");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
    const address = shared ? await resolveFirstOpenSharedAlbV4(hostname, albDnsName, resolve) :
      (await resolvePrivate(albDnsName, resolve))[0].address;
    deadline.throwIfAborted();
    return new Promise((resolve, reject) => {
      const rejectTransport = () => {
        try { signal.throwIfAborted(); fail("TRANSPORT_UNCONFIRMED", true); }
        catch (error) { reject(error); }
      };
      try {
        const req = request({ protocol: "https:", hostname: address, port: 8443, family: 4, path, method: input.method,
          servername: hostname, checkServerIdentity: (_host, cert) => checkServerIdentity(hostname, cert),
          cert: clientCertificatePem, key: clientPrivateKeyPem, ca: rootCertificates.join("\n"), minVersion: "TLSv1.2",
          rejectUnauthorized: true, agent: false, signal: deadline,
          headers: { ...input.headers, host: hostname, ...(input.body && { "content-length": String(bodyBytes) }) },
        }, async response => {
          try {
            const socket = response.socket as TLSSocket;
            if (socket.authorized !== true || socket.remoteAddress !== address) fail("PEER_SCOPE");
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of response) {
              deadline.throwIfAborted();
              const bytes = Buffer.from(chunk);
              size += bytes.byteLength;
              if (size > 1_048_576) fail("RESPONSE_SIZE");
              chunks.push(bytes);
            }
            const body = size ? JSON.parse(Buffer.concat(chunks, size).toString("utf8")) as unknown : {};
            resolve({ status: response.statusCode ?? 0, body });
          } catch {
            response.destroy();
            rejectTransport();
          }
        });
        req.once("error", rejectTransport);
        req.end(input.body);
      } catch { rejectTransport(); }
    });
  } });
}

export const createFirstOpenPrivateControlTransport = (input: TransportInput): SaaSControlTransport => createFirstOpenControlTransport(input, false);
export const createFirstOpenSharedControlTransport = (input: TransportInput): SaaSControlTransport => createFirstOpenControlTransport(input, true);

export function createFirstOpenPrivateSecretReader(identity: Task, routing: FirstOpenAwsRouting = "private", region = legacyRegion): ReadSecret {
  const endpoint = `https://secretsmanager.${region}.amazonaws.com`;
  const secrets = new SecretsManagerClient({ region, credentials: identity.credentials, endpoint,
    maxAttempts: 1, requestHandler: createFirstOpenHttpsHandler(endpoint, routing, region) });
  return (command, signal) => secrets.send(command, { abortSignal: signal });
}

function decodeObject(raw: unknown, limit: number, reason: string): Record<string, unknown> {
  if (typeof raw === "string" && Buffer.byteLength(raw) <= limit) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* report only the binding category */ }
  }
  return fail(reason);
}

function exactStrings(value: Record<string, unknown>, names: readonly string[]) {
  return Object.keys(value).length === names.length && names.every(name =>
    typeof value[name] === "string" && value[name].length > 0 && value[name].length <= 12_288);
}

function verifyDirectApplicationMaterial(value: Record<string, unknown>, pin: FirstOpenApplicationSecretPin,
  hostname: string, { now, through }: { now: number; through: number }) {
  if (!exactStrings(value, tenantRuntimeManagementSecretExactJsonKeys) ||
      !hash.test(pin.managementTlsFingerprintSha256 ?? "")) fail("SECRET_MATERIAL");
  try {
    tenantManagementTls.checkTenantManagementCertificate(value.management_tls_certificate as string, hostname,
      { now, through, fingerprint: pin.managementTlsFingerprintSha256 });
  } catch {
    fail("SECRET_CERTIFICATE");
  }
  return value as Record<(typeof tenantRuntimeManagementSecretExactJsonKeys)[number], string>;
}

export function verifyFirstOpenDirectApplicationSecret(raw: string, pin: FirstOpenApplicationSecretPin,
  hostname: string, window: { now: number; through: number }) {
  return { databaseUrl: verifyDirectApplicationMaterial(decodeObject(raw, 65_536, "SECRET_MATERIAL"), pin, hostname, window).database_url };
}

async function checkCredentials(value: Record<string, unknown>, pin: FirstOpenRdsControlCredentialPin, now: number, through: number, direct: boolean) {
  if (!exactStrings(value, direct ? ["signingPrivateKeyPem", "signingPublicKeyPem"] : keyNames)) fail("CREDENTIAL_MATERIAL");
  const keys = value as KeyMaterial;
  if (await sha256Hex(keys.signingPublicKeyPem) !== pin.signingPublicKeySha256 || (!direct &&
    (await sha256Hex(keys.clientCertificatePem) !== pin.clientCertificateSha256 ||
      await sha256Hex(keys.clientCaPem) !== pin.clientCaSha256))) fail("CREDENTIAL_MATERIAL");
  try {
    const signer = createPrivateKey(keys.signingPrivateKeyPem), publicKey = createPublicKey(keys.signingPublicKeyPem);
    if (signer.asymmetricKeyType !== "rsa" || signer.asymmetricKeyDetails?.modulusLength !== 3072 ||
      !createPublicKey(signer).export({ type: "spki", format: "der" }).equals(publicKey.export({ type: "spki", format: "der" }))) fail("CREDENTIAL_MATERIAL");
    if (direct) return keys;
    const cert = new X509Certificate(keys.clientCertificatePem), ca = new X509Certificate(keys.clientCaPem);
    if (!ca.ca || !ca.checkIssued(ca) || !ca.verify(ca.publicKey) || cert.ca || !cert.checkIssued(ca) || !cert.verify(ca.publicKey) ||
      !cert.checkPrivateKey(createPrivateKey(keys.clientPrivateKeyPem)) || canonicalJson(cert.keyUsage) !== canonicalJson(["1.3.6.1.5.5.7.3.2"]) ||
      [cert, ca].some(item => !(Date.parse(item.validFrom) <= now && Date.parse(item.validTo) > through))) fail("CREDENTIAL_MATERIAL");
  } catch { fail("CREDENTIAL_MATERIAL"); }
  return keys;
}

/** Reuse the opened application's pinned issuer and audience for a read-only management check. */
export async function readFirstOpenDirectControlTokenProvider({ identity, environment, pin, executionId, signal, now = Date.now,
  readSecret = createFirstOpenPrivateSecretReader(identity, "official", environment.region) }: {
  identity: Task; environment: FirstOpenEnvironmentScope; pin: FirstOpenRdsControlCredentialPin;
  executionId: string; signal: AbortSignal; now?: () => number; readSecret?: ReadSecret;
}) {
  signal.throwIfAborted();
  const reply = await readSecret(new GetSecretValueCommand({ SecretId: pin.arn, VersionId: pin.versionId }), signal);
  signal.throwIfAborted();
  if (identity.roleArn !== environment.webRoleArn || reply.ARN !== pin.arn || reply.VersionId !== pin.versionId ||
      reply.SecretBinary !== undefined) fail("SECRET_BINDING");
  const keys = await checkCredentials(decodeObject(reply.SecretString, 65_536, "SECRET_MATERIAL"), pin, now(), now() + 60_000, true);
  return new Rs256SaaSControlTokenProvider({ issuer: `https://${environment.platformHost}`, subject: pin.subject,
    keyId: `first-open-${pin.signingPublicKeySha256.slice(0, 24)}`, lifetimeSeconds: 60,
    privateKeyPem: keys.signingPrivateKeyPem, now, firstOpenExecutionId: executionId });
}

export function createFirstOpenRdsControl(input: {
  identity: Task;
  environment?: FirstOpenEnvironmentScope;
  fence: TenantExternalOperationFence;
  hostname: string;
  albDnsName: string;
  sharedAlb?: boolean;
  privateTarget?: Parameters<typeof createFirstOpenDirectControlTransport>[0]["resolve"];
  firstOpenExecutionId?: string;
  templateVersionId: string;
  configurationHash: string;
  configurationSchemaSha256: string;
  artifactRef: string;
  writeBefore: number;
  readDb: ApplicationDatabase;
  assertActive(fence: TenantExternalOperationFence, signal: AbortSignal): Promise<void>;
  credentials: FirstOpenRdsControlCredentialPin;
  applicationSecret: FirstOpenApplicationSecretPin;
  now?: () => number;
}, { readSecret: readSecretOverride, transport: transportOverride, directTransport = createFirstOpenDirectControlTransport }:
  { readSecret?: ReadSecret; transport?: typeof createFirstOpenPrivateControlTransport;
    directTransport?: typeof createFirstOpenDirectControlTransport } = {}): {
  controlClient: SaaSControlPort;
  controlPayloadCompiler: SaaSControlPayloadCompilerPort;
} {
  const fence = structuredClone(input.fence), pin = { ...input.credentials }, appSecret = { ...input.applicationSecret };
  const { identity, hostname, albDnsName, sharedAlb, privateTarget, firstOpenExecutionId, templateVersionId, configurationHash, artifactRef,
    configurationSchemaSha256, readDb, writeBefore, assertActive, environment, now = Date.now } = input;
  const { resourceFence, ownerDeploymentId } = fence;
  const { appInstanceId, workspaceId, productId, environmentId, stableIdentityHash, cellKey } = resourceFence.identity;
  const account = environment?.account ?? legacyAccount;
  const region = environment?.region ?? legacyRegion;
  const baseDomain = environment?.tenantDomain ?? legacyBaseDomain;
  const issuer = environment ? `https://${environment.platformHost}` : "https://techlong.cloud";
  const secretPrefix = `arn:aws:secretsmanager:${region}:${account}:secret:`;
  const tenantRepository = environment?.tenantRepository ?? "402010193138.dkr.ecr.ca-central-1.amazonaws.com/techlong-sandbox-speedfeast";
  const artifactPrefix = tenantRepository + "@sha256:";
  const approvedEnvironment = environment ? privateTarget && identity.roleArn === environment.webRoleArn &&
    isFirstOpenTenantHostname(hostname, baseDomain) && albDnsName === environment.ingress.dnsName &&
    environmentId === environment.environmentId && cellKey === environment.cellKey :
    isFirstOpenRuntimeRole(identity.roleArn) && hostPattern.test(hostname) &&
    (sharedAlb ? firstOpenSharedAlbDnsName : albPattern).test(albDnsName) &&
    environmentId === "env_aws_sandbox_ca_central_1" && cellKey === "cell-sandbox-1";
  const appArnPrefix = secretPrefix + deriveTenantRuntimeSecretName(resourceFence) + "-";
  if (!approvedEnvironment || typeof identity.credentials !== "function" ||
    (sharedAlb ? !/^exec_[a-f0-9]{32}$/.test(firstOpenExecutionId ?? "") : firstOpenExecutionId !== undefined) ||
    !/^tplver_(?:restaurant_standard_v1|[a-f0-9]{32})$/.test(templateVersionId) || !hash.test(configurationHash) || !hash.test(configurationSchemaSha256) ||
    !artifactRef.startsWith(artifactPrefix) || !hash.test(artifactRef.slice(artifactPrefix.length)) ||
    (environment && artifactRef !== environment.tenantImage) ||
    !Number.isSafeInteger(writeBefore) || writeBefore <= now() || writeBefore > now() + 3_600_000 ||
    fence.schemaVersion !== 1 || fence.state !== "active" || fence.intent !== "provision" || fence.epoch !== 1 ||
    resourceFence.generation !== 1 || fence.ownerDeploymentId !== resourceFence.ownerDeploymentId ||
    fence.provisionPredecessor !== undefined ||
    !hash.test(fence.operationHash) ||
    fence.marker !== `tl_epoch_${stableIdentityHash.slice(0, 24)}_g1_e1` ||
    !appSecret.arn.startsWith(appArnPrefix) || !/^[A-Za-z0-9]{6}$/.test(appSecret.arn.slice(appArnPrefix.length)) ||
    !pin.arn.startsWith(secretPrefix) || !/^[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$/.test(pin.arn.slice(secretPrefix.length)) ||
    pin.arn === appSecret.arn || !version.test(pin.versionId) || !version.test(appSecret.versionId) ||
    !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{2,255}$/.test(pin.subject) ||
    !hash.test(pin.signingPublicKeySha256) || (privateTarget ? !sharedAlb || !hash.test(appSecret.managementTlsFingerprintSha256 ?? "") ||
      pin.clientCertificateSha256 !== undefined || pin.clientCaSha256 !== undefined :
      ![pin.clientCertificateSha256, pin.clientCaSha256].every(value => hash.test(value ?? "")))) fail("SCOPE");

  const readSecret = readSecretOverride ?? createFirstOpenPrivateSecretReader(identity, sharedAlb ? "official" : "private", region);
  const transport = transportOverride ?? (sharedAlb ? createFirstOpenSharedControlTransport : createFirstOpenPrivateControlTransport);
  const checkWindow = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (now() >= writeBefore) fail("WINDOW");
  };
  const boundedSignal = (signal: AbortSignal) => {
    checkWindow(signal);
    return AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, writeBefore - now()))]);
  };
  const checkFence = async (candidate: TenantExternalOperationFence, signal: AbortSignal) => {
    checkWindow(signal);
    if (canonicalJson(candidate) !== canonicalJson(fence)) fail("FENCE");
    await assertActive(fence, signal);
    checkWindow(signal);
  };
  const loadSecret = async (secret: SecretPin, signal: AbortSignal) => {
    checkWindow(signal);
    let reply: GetSecretValueCommandOutput;
    try {
      reply = await readSecret(new GetSecretValueCommand({ SecretId: secret.arn, VersionId: secret.versionId }), signal);
    } catch {
      signal.throwIfAborted();
      return fail("SECRET_READ");
    }
    checkWindow(signal);
    if (reply.ARN !== secret.arn || reply.VersionId !== secret.versionId || reply.SecretBinary !== undefined) fail("SECRET_BINDING");
    return decodeObject(reply.SecretString, 65_536, "SECRET_MATERIAL");
  };

  const compiler = new ImmutableTemplateSaaSControlPayloadCompiler({
    bindings: { async loadForAppInstance(request) {
      if (request.appInstanceId !== appInstanceId) fail("TEMPLATE_SCOPE");
      const rows = await readDb.prepare(`SELECT id, template_version_id, configuration_snapshot FROM public.app_instances
        WHERE id = $1 AND workspace_id = $2 AND product_id = $3 AND template_version_id = $4`)
        .bind(appInstanceId, workspaceId, productId, templateVersionId).all<{ id: string; template_version_id: string; configuration_snapshot: string }>();
      checkWindow(request.signal);
      const row = rows.results[0];
      if (rows.results.length !== 1 || row.id !== appInstanceId || row.template_version_id !== templateVersionId) fail("TEMPLATE_SCOPE");
      const resolved = decodeObject(row.configuration_snapshot, 65_536, "TEMPLATE_BINDING");
      if (Object.values(resolved).some(value => value !== null && !["string", "number", "boolean"].includes(typeof value)) ||
        await sha256Hex(resolved) !== configurationHash) fail("TEMPLATE_BINDING");
      return { appInstanceId, templateVersionId, resolvedConfiguration: resolved as TemplateConfiguration };
    } },
    templateVersions: { async loadById(request) {
      if (request.templateVersionId !== templateVersionId) fail("TEMPLATE_SCOPE");
      const rows = await readDb.prepare(`SELECT id, status, configuration_schema FROM public.app_instance_template_versions WHERE id = $1`)
        .bind(templateVersionId).all<{ id: string; status: "published" | "archived"; configuration_schema: string }>();
      checkWindow(request.signal);
      const row = rows.results[0];
      if (rows.results.length !== 1 || row.id !== templateVersionId || !["published", "archived"].includes(row.status)) fail("TEMPLATE_BINDING");
      const schema = validateConfigurationSchema(decodeObject(row.configuration_schema, 65_536, "TEMPLATE_BINDING")).data;
      if (!schema || await sha256Hex(schema) !== configurationSchemaSha256) fail("TEMPLATE_BINDING");
      return { id: row.id, status: row.status, configurationSchema: schema };
    } },
    firstOwnerPasswords: { async lease(request) {
      if (request.appInstanceId !== appInstanceId || request.templateVersionId !== templateVersionId) fail("OWNER_SCOPE");
      await checkFence(fence, request.signal);
      const material = await loadSecret(appSecret, request.signal);
      if (!exactStrings(material, privateTarget ? tenantRuntimeManagementSecretExactJsonKeys : tenantRuntimeSecretExactJsonKeys) ||
        !/^[A-Za-z0-9_-]{43}$/.test(material.hmac_secret_key as string)) fail("OWNER_MATERIAL");
      const key = Buffer.from(material.hmac_secret_key as string, "base64url");
      let password: Buffer | undefined;
      try {
        if (key.length !== 32 || key.toString("base64url") !== material.hmac_secret_key) fail("OWNER_MATERIAL");
        await checkFence(fence, request.signal);
        password = deriveExpressFirstOwnerPassword(key, { stableIdentity: stableIdentityHash, appInstanceId,
          templateVersionId, generation: resourceFence.generation, versionId: appSecret.versionId });
      } finally { key.fill(0); }
      return { read() {
        checkWindow(request.signal);
        if (!password) return fail("OWNER_LEASE");
        return password.toString("base64url");
      }, dispose() { password?.fill(0); password = undefined; } };
    } },
  });

  let opened: Promise<MtlsSaaSControlClient> | undefined;
  async function access(request: { appInstanceId: string; hostname: string; externalFence: TenantExternalOperationFence; signal: AbortSignal }) {
    if (request.appInstanceId !== appInstanceId || request.hostname !== hostname) fail("ENDPOINT_SCOPE");
    await checkFence(request.externalFence, request.signal);
    opened ??= (async () => {
      const keys = await checkCredentials(await loadSecret(pin, request.signal), pin, now(), writeBefore, Boolean(privateTarget));
      checkWindow(request.signal);
      let controlTransport: SaaSControlTransport;
      if (privateTarget) {
        const runtime = await loadSecret(appSecret, request.signal);
        const material = verifyDirectApplicationMaterial(runtime, appSecret, hostname, { now: now(), through: writeBefore });
        controlTransport = directTransport({ hostname, certificatePem: material.management_tls_certificate,
          certificateFingerprintSha256: appSecret.managementTlsFingerprintSha256!, resolve: privateTarget, now });
      } else {
        controlTransport = transport({ hostname, albDnsName, clientCertificatePem: keys.clientCertificatePem, clientPrivateKeyPem: keys.clientPrivateKeyPem });
      }
      return new MtlsSaaSControlClient(controlTransport, new Rs256SaaSControlTokenProvider({ issuer,
        subject: pin.subject, keyId: `first-open-${pin.signingPublicKeySha256.slice(0, 24)}`, lifetimeSeconds: 60,
        privateKeyPem: keys.signingPrivateKeyPem, now, firstOpenExecutionId }), { baseDomain, firstOpenExecutionId,
        ...(privateTarget && { privateControlPort: 9443, privateFirstOpenImageDigest: artifactRef.split("@")[1] }) });
    })();
    const client = await opened;
    checkWindow(request.signal);
    return client;
  }

  let compiledOnce = false, posted = false;
  const expectedPayloads = new WeakSet<Record<string, unknown>>();
  const controlClient = Object.freeze<SaaSControlPort>({
    async waitUntilHealthy(request) {
      const bounded = { ...request, signal: boundedSignal(request.signal) };
      return (await access(bounded)).waitUntilHealthy(bounded);
    },
    async readConfiguration(request) {
      const bounded = { ...request, signal: boundedSignal(request.signal) };
      return (await access(bounded)).readConfiguration(bounded);
    },
    async provision(request) {
      try {
        if (posted || !expectedPayloads.delete(request.compiledPayload) ||
          request.idempotencyKey !== `${ownerDeploymentId}:${configurationHash}`) fail("PROVISION_SCOPE");
        posted = true;
        const bounded = { ...request, signal: boundedSignal(request.signal) };
        return await (await access(bounded)).provision(bounded);
      } finally { clearFirstOwnerPassword(request.compiledPayload); }
    },
  });
  const controlPayloadCompiler = Object.freeze<SaaSControlPayloadCompilerPort>({ async compile(request) {
    const { appInstance, deployment } = request.context;
    if (compiledOnce || appInstance.id !== appInstanceId || appInstance.workspaceId !== workspaceId || appInstance.productId !== productId ||
      appInstance.templateVersionId !== templateVersionId || deployment.id !== ownerDeploymentId || deployment.environmentId !== environmentId ||
      deployment.appInstanceId !== appInstanceId || deployment.artifactRef !== artifactRef ||
      deployment.configurationHash !== configurationHash || request.configurationHash !== configurationHash) fail("TEMPLATE_SCOPE");
    const bounded = { ...request, signal: boundedSignal(request.signal) };
    await checkFence(bounded.externalFence, bounded.signal);
    if (compiledOnce) fail("TEMPLATE_SCOPE");
    compiledOnce = true;
    const result = await compiler.compile(bounded);
    expectedPayloads.add(result.compiledPayload);
    return result;
  } });
  return { controlClient, controlPayloadCompiler };
}
