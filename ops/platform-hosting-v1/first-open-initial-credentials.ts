import { createHmac } from "node:crypto";
import { CreateSecretCommand, DescribeSecretCommand, GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { AwsSdkTenantRuntimeSecretProvider, type AwsSdkTenantRuntimeSecretDependencies } from "../../lib/deployments/execution/aws-sdk-tenant-secret-provider.ts";
import { ExactTenantRuntimeSecretAdapter } from "../../lib/deployments/execution/tenant-aws-one-shot-adapters.ts";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { sharedRdsTenantNames } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { assertTenantResourceFence, deriveTenantRuntimeSecretName, TenantDatabaseLifecycleError } from "../../lib/deployments/execution/tenant-database.ts";
import { NodeTenantRuntimeSecretMaterialGenerator, type TenantPaymentCredentialSource } from "../../lib/deployments/execution/tenant-runtime-material.ts";
import { isFirstOpenTenantHostname, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { createFirstOpenHttpsHandler } from "./first-open-https-scope.ts";
import { verifyFirstOpenDirectApplicationSecret } from "./first-open-rds-control.ts";
import type { FirstOpenRuntimeIdentity } from "./first-open-task-identity.ts";

type Identity = Pick<FirstOpenRuntimeIdentity, "credentials" | "roleArn">;
type Sdk = Omit<AwsSdkTenantRuntimeSecretDependencies, "materialGenerator">;
type Input = {
  environment: FirstOpenEnvironmentScope;
  identity: Identity;
  paymentCredentials: TenantPaymentCredentialSource;
  paymentMode?: "test" | "live";
  /** Transfer a fresh buffer from the independently pinned, tenant-inaccessible seed. */
  readBootstrapSeed(signal: AbortSignal): Promise<Buffer>;
  assertClaim(signal: AbortSignal): Promise<void>;
  assertPaymentAuthorization?(signal: AbortSignal): Promise<void>;
};

function sdkClients(environment: FirstOpenEnvironmentScope, identity: Identity): Sdk {
  const { region } = environment;
  const endpoint = (service: string) => {
    const url = `https://${service}.${region}.amazonaws.com`;
    return { region, credentials: identity.credentials, endpoint: url, maxAttempts: 1,
      requestHandler: createFirstOpenHttpsHandler(url, "official", region) };
  };
  return {
    client: new SecretsManagerClient(endpoint("secretsmanager")),
    stsClient: new STSClient(endpoint("sts")),
    commands: {
      describeSecret: DescribeSecretCommand, getSecretValue: GetSecretValueCommand,
      createSecret: CreateSecretCommand, getCallerIdentity: GetCallerIdentityCommand,
    },
  } as unknown as Sdk;
}

function checkApplicationUrl(value: string, environment: FirstOpenEnvironmentScope,
  names: ReturnType<typeof sharedRdsTenantNames>) {
  try {
    const url = new URL(value);
    if (url.protocol === "postgresql:" && url.hostname === environment.rds.host && url.port === "5432" &&
      url.username === names.applicationRole && url.pathname === `/${names.database}` &&
      url.search === "?sslmode=verify-full" && url.hash === "" && /^[A-Za-z0-9_-]{43}$/.test(url.password)) return url.password;
  } catch { /* callers only receive the credential scope category */ }
  throw Error("FIRST_OPEN_INITIAL_APPLICATION_CREDENTIAL_SCOPE");
}

/** Keep privileged role passwords in the process. The tenant Secret remains application-only. */
export function createFirstOpenInitialCredentials({ environment, identity, paymentCredentials, paymentMode, readBootstrapSeed, assertClaim,
  assertPaymentAuthorization }: Input,
  { sdk = sdkClients(environment, identity), now = Date.now }: { sdk?: Sdk; now?: () => number } = {}) {
  if (identity.roleArn !== environment.webRoleArn && identity.roleArn !== environment.provisionerRoleArn) {
    throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_ROLE");
  }
  if (paymentMode === "live" && !assertPaymentAuthorization) throw Error("FIRST_OPEN_INITIAL_PAYMENT_AUTHORIZATION");

  async function checkClaim(signal: AbortSignal) {
    signal.throwIfAborted();
    await assertClaim(signal);
    signal.throwIfAborted();
  }

  return async function prepare({ fence, hostname, writeBefore, signal, expectedApplicationSecret }:
    { fence: TenantExternalOperationFence; hostname: string; writeBefore: number; signal: AbortSignal;
      expectedApplicationSecret?: { arn: string; versionId: string; managementTlsFingerprintSha256?: string } }) {
    const resource = fence.resourceFence;
    signal.throwIfAborted();
    assertTenantResourceFence(resource);
    const tenant = resource.identity;
    const names = sharedRdsTenantNames(tenant.stableIdentityHash);
    if (fence.schemaVersion !== 1 || fence.intent !== "provision" || fence.state !== "active" || fence.epoch !== 1 || resource.generation !== 1 ||
        fence.ownerDeploymentId !== resource.ownerDeploymentId || fence.provisionPredecessor !== undefined ||
        !/^[a-f0-9]{64}$/.test(fence.operationHash) || fence.marker !== `tl_epoch_${tenant.stableIdentityHash.slice(0, 24)}_g1_e1` ||
        !tenant.secretName.startsWith(`techlong/${environment.environmentKey}/tenant/`) ||
        tenant.environmentId !== environment.environmentId || tenant.cellKey !== environment.cellKey ||
        tenant.databaseName !== names.database || tenant.roleName !== names.applicationRole || resource.ownershipMarker !== names.ownershipMarker ||
        !isFirstOpenTenantHostname(hostname, environment.tenantDomain) || hostname === environment.platformHost ||
        !Number.isSafeInteger(writeBefore) || writeBefore <= now()) {
      throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_SCOPE");
    }
    const expectedPrefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${deriveTenantRuntimeSecretName(resource)}-`;
    if (expectedApplicationSecret && (!expectedApplicationSecret.arn.startsWith(expectedPrefix) ||
        !/^[A-Za-z0-9]{6}$/.test(expectedApplicationSecret.arn.slice(expectedPrefix.length)) ||
        !/^[A-Za-z0-9-]{32,64}$/.test(expectedApplicationSecret.versionId) ||
        !/^[a-f0-9]{64}$/.test(expectedApplicationSecret.managementTlsFingerprintSha256 ?? ""))) {
      throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_PIN");
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, Math.min(writeBefore - now(), 3_600_000)))]);
    await checkClaim(bounded);
    let seed: Buffer;
    try {
      seed = await readBootstrapSeed(bounded);
    } catch {
      bounded.throwIfAborted();
      throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_SEED");
    }
    if (!Buffer.isBuffer(seed) || seed.length !== 32) {
      if (Buffer.isBuffer(seed)) seed.fill(0);
      throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_SEED");
    }
    let privileged: { management: string; inspector: string };
    try {
      bounded.throwIfAborted();
      const scope = { version: "techlong/first-open-database-password/v1", account: environment.account,
        region: environment.region, environmentId: environment.environmentId, rds: environment.rds.resourceId,
        identity: tenant.stableIdentityHash, marker: names.ownershipMarker };
      const derive = (role: string) => createHmac("sha256", seed).update(canonicalJson({ ...scope, role })).digest("base64url");
      privileged = { management: derive(names.managementRole), inspector: derive(names.inspectorRole) };
    } finally {
      seed.fill(0);
    }

    const generator = new NodeTenantRuntimeSecretMaterialGenerator({ databaseEndpoint: environment.rds.host,
      databasePort: 5432, expectedRegion: environment.region, paymentMode, managementHostname: async () => hostname }, paymentCredentials);
    const provider = new AwsSdkTenantRuntimeSecretProvider({ expectedAccountId: environment.account,
      expectedRegion: environment.region, expectedWorkerRoleArn: identity.roleArn, expectedEnvironmentKey: environment.environmentKey }, {
      ...sdk, materialGenerator: generator, client: {
        async send(command, options) {
          await checkClaim(bounded);
          if (paymentMode === "live" && command instanceof sdk.commands.createSecret) {
            try {
              await assertPaymentAuthorization!(bounded);
            } catch {
              bounded.throwIfAborted();
              throw new TenantDatabaseLifecycleError("TENANT_PAYMENT_AUTHORIZATION_UNCONFIRMED",
                "Tenant payment authorization could not be verified before writing the runtime Secret.", false);
            }
          }
          return sdk.client.send(command, options);
        },
      },
    });
    const secrets = generator.bindSecretStore(new ExactTenantRuntimeSecretAdapter({ provider,
      expectedAccountId: environment.account, expectedRegion: environment.region, managementTls: true }));
    let applicationSecret;
    if (expectedApplicationSecret) {
      const stored = await secrets.inspectRuntimeSecret({ fence: resource, externalFence: fence, signal: bounded });
      if (stored.state !== "present" || stored.secretRef !== expectedApplicationSecret.arn ||
          stored.versionRef !== expectedApplicationSecret.versionId) throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_PIN");
      applicationSecret = { arn: expectedApplicationSecret.arn, versionId: expectedApplicationSecret.versionId,
        managementTlsFingerprintSha256: expectedApplicationSecret.managementTlsFingerprintSha256! };
    } else {
      const receipt = await secrets.ensureRuntimeSecret({ fence: resource, externalFence: fence,
        idempotencyKey: `first-open:${fence.operationHash}:runtime`, signal: bounded });
      const fingerprint = receipt.managementTlsFingerprintSha256;
      if (!receipt.versionRef || !fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint)) {
        throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_PIN");
      }
      applicationSecret = { arn: receipt.secretRef, versionId: receipt.versionRef, managementTlsFingerprintSha256: fingerprint };
    }
    await checkClaim(bounded);
    let raw;
    try {
      raw = await sdk.client.send(new sdk.commands.getSecretValue({
        SecretId: applicationSecret.arn, VersionId: applicationSecret.versionId, VersionStage: "AWSCURRENT",
      }), { abortSignal: bounded });
    } catch {
      bounded.throwIfAborted();
      throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_READBACK");
    }
    bounded.throwIfAborted();
    if (raw.ARN !== applicationSecret.arn || raw.VersionId !== applicationSecret.versionId ||
        raw.SecretBinary !== undefined || typeof raw.SecretString !== "string") throw Error("FIRST_OPEN_INITIAL_CREDENTIAL_PIN");
    const { databaseUrl } = verifyFirstOpenDirectApplicationSecret(raw.SecretString, applicationSecret, hostname,
      { now: now(), through: writeBefore });
    return { applicationSecret, passwords: { ...privileged, application: checkApplicationUrl(databaseUrl, environment, names) } };
  };
}
