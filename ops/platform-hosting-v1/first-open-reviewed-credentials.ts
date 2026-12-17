import { createHash } from "node:crypto";
import { DescribeSecretCommand, GetSecretValueCommand, SecretsManagerClient, type DescribeSecretCommandOutput } from "@aws-sdk/client-secrets-manager";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { assertTenantResourceFence } from "../../lib/deployments/execution/tenant-database.ts";
import type { TenantPaymentCredentialSource } from "../../lib/deployments/execution/tenant-runtime-material.ts";
import type { FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { createFirstOpenHttpsHandler } from "./first-open-https-scope.ts";
import { createFirstOpenPrivateSecretReader } from "./first-open-rds-control.ts";
import { isFirstOpenRuntimeSession, type FirstOpenRuntimeIdentity } from "./first-open-task-identity.ts";

type Identity = Pick<FirstOpenRuntimeIdentity, "credentials" | "roleArn">;
type FixedPin = { arn: string; versionId: string };
type CredentialPins = {
  version: "techlong/first-open-credential-pins/v1";
  environmentId: string;
  rdsHost: string;
  rdsResourceId: string;
  callerRoleArn: string;
  bootstrapLogin: FixedPin & { purpose: "rds-bootstrap-login"; databaseRole: string };
  bootstrapSeed: FixedPin & { purpose: "tenant-role-seed" };
  payment: FixedPin & { purpose: "tenant-test-payments" | "tenant-live-payments"; appInstanceId: string; workspaceId: string };
};
type Input = {
  environment: FirstOpenEnvironmentScope;
  identity: Identity;
  fence: TenantExternalOperationFence;
  pins: { document: string; sha256: string };
  assertClaim(signal: AbortSignal): Promise<void>;
  assertPaymentAuthorization?(signal: AbortSignal): Promise<void>;
  /** Supply the independently verified CA for the configured RDS region. */
  readCa(signal: AbortSignal): Promise<string>;
};
type ReadSecret = (pin: FixedPin & { versionStage?: "AWSCURRENT" }, signal: AbortSignal) => Promise<{
  ARN?: string; VersionId?: string; SecretString?: string; SecretBinary?: Uint8Array;
}>;
type ReadCaller = (signal: AbortSignal) => Promise<{ Account?: string; Arn?: string }>;
type ReadPaymentMetadata = (pin: FixedPin, signal: AbortSignal) => Promise<DescribeSecretCommandOutput>;
const rolePattern = /^(?!(?:pg_|rds_|tenant_))[a-z][a-z0-9_]{0,62}$/;
const pinTail = /^[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$/;

function fail(reason: string): never {
  throw Error(`FIRST_OPEN_PROVISIONING_CREDENTIAL_${reason}`);
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function shape(value: unknown, fields: readonly string[]): boolean {
  return record(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

function checkedPins({ document, sha256 }: Input["pins"], env: FirstOpenEnvironmentScope, fence: TenantExternalOperationFence): CredentialPins {
  if (typeof document !== "string" || Buffer.byteLength(document) > 8_192 ||
      createHash("sha256").update(document).digest("hex") !== sha256) fail("PINS");
  let candidate: unknown;
  try { candidate = JSON.parse(document); } catch { fail("PINS"); }
  if (!shape(candidate, ["version", "environmentId", "rdsHost", "rdsResourceId", "callerRoleArn", "bootstrapLogin", "bootstrapSeed", "payment"])) fail("PINS");
  const pins = candidate as CredentialPins;
  const { bootstrapLogin, bootstrapSeed, payment } = pins;
  const tenant = fence.resourceFence.identity;
  if (!shape(bootstrapLogin, ["purpose", "arn", "versionId", "databaseRole"]) ||
      !shape(bootstrapSeed, ["purpose", "arn", "versionId"]) ||
      !shape(payment, ["purpose", "arn", "versionId", "appInstanceId", "workspaceId"]) ||
      pins.version !== "techlong/first-open-credential-pins/v1" || pins.environmentId !== env.environmentId ||
      pins.rdsHost !== env.rds.host || pins.rdsResourceId !== env.rds.resourceId || pins.callerRoleArn !== env.webRoleArn ||
      bootstrapLogin.purpose !== "rds-bootstrap-login" || bootstrapSeed.purpose !== "tenant-role-seed" ||
      !["tenant-test-payments", "tenant-live-payments"].includes(payment.purpose) || typeof bootstrapLogin.databaseRole !== "string" ||
      !rolePattern.test(bootstrapLogin.databaseRole) || bootstrapLogin.databaseRole === "postgres" ||
      payment.appInstanceId !== tenant.appInstanceId || payment.workspaceId !== tenant.workspaceId) fail("PINS");
  const secretPrefix = `arn:aws:secretsmanager:${env.region}:${env.account}:secret:`;
  const livePaymentPrefix = `${secretPrefix}techlong/${env.environmentKey}/tenant-payment/${tenant.workspaceId}-`;
  if (payment.purpose === "tenant-live-payments" && (typeof payment.arn !== "string" || !payment.arn.startsWith(livePaymentPrefix) ||
      !/^[A-Za-z0-9]{6}$/.test(payment.arn.slice(livePaymentPrefix.length)))) fail("PINS");
  if (payment.arn === bootstrapLogin.arn || payment.arn === bootstrapSeed.arn) fail("PINS");
  const versions = new Map<string, string>();
  for (const { arn, versionId } of [bootstrapLogin, bootstrapSeed, payment]) {
    if (typeof arn !== "string" || !arn.startsWith(secretPrefix) || !pinTail.test(arn.slice(secretPrefix.length)) ||
        arn === env.controlPublicKey.arn || /^techlong\/[^/]+\/tenant\//.test(arn.slice(secretPrefix.length)) ||
        typeof versionId !== "string" || !/^[A-Za-z0-9-]{32,64}$/.test(versionId) ||
        versions.has(arn) && versions.get(arn) !== versionId) fail("PINS");
    versions.set(arn, versionId);
  }
  return pins;
}

function bootstrapLogin(raw: unknown, env: FirstOpenEnvironmentScope, role: string) {
  try {
    if (typeof raw !== "string" || raw.length > 8_192) throw Error();
    const url = new URL(raw);
    const password = decodeURIComponent(url.password);
    if (url.protocol === "postgresql:" && url.hostname === env.rds.host &&
        (url.port === "5432" || url.port === "") && url.pathname === `/${FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE}` &&
        url.username === role && url.search === "?sslmode=verify-full" && !url.hash &&
        password.length > 0 && password.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(password)) {
      return { host: url.hostname, database: FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE, role, password };
    }
  } catch { /* suppress parser errors that may include credentials */ }
  return fail("LOGIN");
}

/** Read existing, exact Secret versions under one independently checked claim. */
export function createFirstOpenReviewedCredentialSources({ environment, identity, fence: supplied, pins: suppliedPins, assertClaim,
  assertPaymentAuthorization, readCa }: Input,
  { readSecret, readCaller, readPaymentMetadata }: { readSecret?: ReadSecret; readCaller?: ReadCaller;
    readPaymentMetadata?: ReadPaymentMetadata } = {}) {
  const fence = structuredClone(supplied);
  const target = structuredClone(environment);
  assertTenantResourceFence(fence.resourceFence);
  const tenant = fence.resourceFence.identity;
  if (fence.schemaVersion !== 1 || fence.epoch !== 1 || fence.intent !== "provision" || fence.state !== "active" ||
      fence.resourceFence.generation !== 1 || fence.ownerDeploymentId !== fence.resourceFence.ownerDeploymentId ||
      fence.provisionPredecessor !== undefined || !/^[a-f0-9]{64}$/.test(fence.operationHash) ||
      fence.marker !== `tl_epoch_${tenant.stableIdentityHash.slice(0, 24)}_g1_e1` ||
      tenant.environmentId !== target.environmentId || tenant.cellKey !== target.cellKey || identity.roleArn !== target.webRoleArn) {
    fail("SCOPE");
  }
  const pins = checkedPins(suppliedPins, target, fence);
  const paymentMode = pins.payment.purpose === "tenant-live-payments" ? "live" : "test";
  if (paymentMode === "live" && (!assertPaymentAuthorization || readSecret && !readPaymentMetadata)) fail("PAYMENT_AUTHORIZATION");
  const describe: ReadPaymentMetadata = readPaymentMetadata ?? (async (pin, signal) => {
    const endpoint = `https://secretsmanager.${target.region}.amazonaws.com`;
    const client = new SecretsManagerClient({ region: target.region, credentials: identity.credentials, endpoint,
      maxAttempts: 1, requestHandler: createFirstOpenHttpsHandler(endpoint, "official", target.region) });
    try { return await client.send(new DescribeSecretCommand({ SecretId: pin.arn }), { abortSignal: signal }); }
    finally { client.destroy(); }
  });
  async function checkPaymentAuthorization(signal: AbortSignal) {
    if (paymentMode !== "live") return;
    await assertClaim(signal);
    await assertPaymentAuthorization!(signal);
    const { arn, versionId } = pins.payment;
    try {
      const metadata = await describe({ arn, versionId }, signal);
      signal.throwIfAborted();
      const current = Object.entries(metadata.VersionIdsToStages ?? {}).filter(([, stages]) => stages.includes("AWSCURRENT"));
      const versionTags = metadata.Tags?.filter(tag => tag.Key === "AuthorizedVersionId");
      if (metadata.ARN !== arn || metadata.DeletedDate !== undefined || current.length !== 1 || current[0][0] !== versionId ||
        versionTags?.length !== 1 || versionTags[0].Value !== versionId) throw Error();
    } catch {
      signal.throwIfAborted();
      throw Error("WEB_FIRST_OPEN_TENANT_PAYMENT_AUTHORIZATION_REQUIRED");
    }
  }
  const load = readSecret ?? (() => {
    const send = createFirstOpenPrivateSecretReader(identity, "official", target.region);
    return (pin: Parameters<ReadSecret>[0], signal: AbortSignal) => send(new GetSecretValueCommand({ SecretId: pin.arn,
      VersionId: pin.versionId, ...(pin.versionStage && { VersionStage: pin.versionStage }) }), signal);
  })();
  const caller = readCaller ?? (() => {
    const endpoint = `https://sts.${target.region}.amazonaws.com`;
    const sts = new STSClient({ region: target.region, endpoint, credentials: identity.credentials, maxAttempts: 1,
      requestHandler: createFirstOpenHttpsHandler(endpoint, "official", target.region) });
    return (signal: AbortSignal) => sts.send(new GetCallerIdentityCommand({}), { abortSignal: signal });
  })();
  let verifiedCaller = false;
  async function read(pin: FixedPin, signal: AbortSignal, versionStage?: "AWSCURRENT"): Promise<Record<string, unknown>> {
    signal.throwIfAborted();
    await assertClaim(signal);
    signal.throwIfAborted();
    if (!verifiedCaller) {
      try {
        const response = await caller(signal);
        if (response.Account !== target.account ||
            !isFirstOpenRuntimeSession(response.Arn, pins.callerRoleArn, 64, target)) fail("CALLER");
        verifiedCaller = true;
      } catch {
        signal.throwIfAborted();
        fail("CALLER");
      }
      await assertClaim(signal);
    }
    try {
      const response = await load({ arn: pin.arn, versionId: pin.versionId, ...(versionStage && { versionStage }) }, signal);
      signal.throwIfAborted();
      if (response.ARN !== pin.arn || response.VersionId !== pin.versionId || response.SecretBinary !== undefined ||
          typeof response.SecretString !== "string" || Buffer.byteLength(response.SecretString) > 65_536) fail("READ");
      const value: unknown = JSON.parse(response.SecretString);
      if (!record(value)) fail("READ");
      return value;
    } catch {
      signal.throwIfAborted();
      fail("READ");
    }
  }

  const paymentCredentials: TenantPaymentCredentialSource = {
    async lease(input) {
      input.signal.throwIfAborted();
      if (canonicalJson(input.fence) !== canonicalJson(fence.resourceFence) ||
          canonicalJson(input.externalFence) !== canonicalJson(fence)) fail("PAYMENT_SCOPE");
      await checkPaymentAuthorization(input.signal);
      const { stripe_secret_key, stripe_webhook_secret } = await read(pins.payment, input.signal,
        paymentMode === "live" ? "AWSCURRENT" : undefined);
      await checkPaymentAuthorization(input.signal);
      if (typeof stripe_secret_key !== "string" || !new RegExp(`^sk_${paymentMode}_[A-Za-z0-9]{16,256}$`).test(stripe_secret_key) ||
          typeof stripe_webhook_secret !== "string" || !/^whsec_[A-Za-z0-9]{16,256}$/.test(stripe_webhook_secret)) fail("PAYMENT");
      let held: { stripeSecretKey: string; stripeWebhookSecret: string } | undefined = {
        stripeSecretKey: stripe_secret_key, stripeWebhookSecret: stripe_webhook_secret,
      };
      return Object.freeze({
        read() { input.signal.throwIfAborted(); if (!held) fail("PAYMENT_LEASE"); return { ...held }; },
        dispose() { held = undefined; },
      });
    },
  };
  return Object.freeze({
    paymentMode,
    assertPaymentAuthorization: checkPaymentAuthorization,
    async readBootstrapLogin(signal: AbortSignal) {
      const { database_url } = await read(pins.bootstrapLogin, signal);
      const login = bootstrapLogin(database_url, target, pins.bootstrapLogin.databaseRole);
      let ca: string;
      try { ca = await readCa(signal); } catch { signal.throwIfAborted(); fail("CA"); }
      signal.throwIfAborted();
      if (typeof ca !== "string" || !ca.includes("-----BEGIN CERTIFICATE-----")) fail("CA");
      return { ...login, ca };
    },
    async readBootstrapSeed(signal: AbortSignal) {
      const { bootstrap_seed } = await read(pins.bootstrapSeed, signal);
      if (typeof bootstrap_seed !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(bootstrap_seed)) fail("SEED");
      const result = Buffer.from(bootstrap_seed, "base64url");
      if (result.length !== 32 || result.toString("base64url") !== bootstrap_seed) {
        result.fill(0);
        fail("SEED");
      }
      return result;
    },
    paymentCredentials: Object.freeze(paymentCredentials),
  });
}
