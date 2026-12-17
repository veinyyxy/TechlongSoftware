import { createHash } from "node:crypto";
import { DescribeSecretCommand, SecretsManagerClient, type DescribeSecretCommandOutput } from "@aws-sdk/client-secrets-manager";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { createFirstOpenHttpsHandler } from "./first-open-https-scope.ts";
import { readFirstOpenEnvironment, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { readFirstOpenInstallation } from "./first-open-installation.ts";
import { attestFirstOpenWebChildHost, readFirstOpenWebChildBinding } from "./first-open-task-identity.ts";

const authorizationSql = `SELECT public.register_tenant_payment_authorization(?, ?, ?, ?::jsonb, ?, ?, ?) AS result`;
const identifier = /^[a-f0-9]{24}$/;
const receiptPattern = /^[a-f0-9]{64}$/;
const versionPattern = /^[A-Za-z0-9-]{32,64}$/;
type Env = Readonly<Record<string, string | undefined>>;
type Pin = { arn: string; version: string; receipt: string };
type Describe = (name: string, signal: AbortSignal) => Promise<DescribeSecretCommandOutput>;
type Request = { action: "status" | "authorize"; workspace: string; actor: string; signal: AbortSignal } |
  { action: "revoke"; workspace: string; actor: string; receipt: string; signal: AbortSignal };

function readPin(environment: FirstOpenEnvironmentScope, name: string, input: Request, observed: DescribeSecretCommandOutput): Pin {
  const prefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${name}-`;
  const current = Object.entries(observed.VersionIdsToStages ?? {}).filter(([, stages]) => Array.isArray(stages) && stages.includes("AWSCURRENT"));
  const version = current[0]?.[0] ?? "";
  const expected = { ManagedBy: "techlong-tenant-payment", EnvironmentId: environment.environmentId, WorkspaceId: input.workspace,
    AuthorizedOwnerId: input.actor, PaymentMode: "live", AuthorizedVersionId: version };
  const tags = observed.Tags ?? [];
  const arn = observed.ARN;
  if (observed.Name !== name || typeof arn !== "string" || !arn.startsWith(prefix) || !/^[A-Za-z0-9]{6}$/.test(arn.slice(prefix.length)) ||
      observed.DeletedDate !== undefined || (observed.KmsKeyId !== undefined && observed.KmsKeyId !== "alias/aws/secretsmanager") ||
      (observed.PrimaryRegion !== undefined && observed.PrimaryRegion !== environment.region) || observed.ReplicationStatus?.length ||
      current.length !== 1 || !versionPattern.test(version) || new Set(tags.map(tag => tag.Key)).size !== tags.length ||
      Object.entries(expected).some(([key, value]) => !tags.some(tag => tag.Key === key && tag.Value === value))) {
    throw Error("TENANT_PAYMENT_AUTHORIZATION_SOURCE");
  }
  const receipt = createHash("sha256").update(canonicalJson({
    scope: "techlong/tenant-payment-authorization/v1", target: environment, secret: arn, tags: expected,
  })).digest("hex");
  return { arn, version, receipt };
}

export function createTenantPaymentAuthorization(environment: FirstOpenEnvironmentScope, describe: Describe) {
  const register = async (input: Request, db: ApplicationDatabase): Promise<string> => {
    input.signal.throwIfAborted();
    if (!input.workspace.startsWith("wsp_") || !identifier.test(input.workspace.slice(4)) ||
        !input.actor.startsWith("usr_") || !identifier.test(input.actor.slice(4)) ||
        input.action === "revoke" && !receiptPattern.test(input.receipt)) return "denied";
    let pin: Pin | undefined;
    if (input.action === "authorize") {
      const name = `techlong/${environment.environmentKey}/tenant-payment/${input.workspace}`;
      pin = readPin(environment, name, input, await describe(name, input.signal));
    }
    input.signal.throwIfAborted();
    const row = await db.prepare(authorizationSql).bind(input.action, input.workspace, input.actor, canonicalJson(environment),
      pin?.arn ?? null, pin?.version ?? null, input.action === "revoke" ? input.receipt : pin?.receipt ?? null).first<{ result?: string }>();
    if (typeof row?.result !== "string" || !/^(?:denied|absent|conflict|revoked|(?:authorized|stale):[a-f0-9]{64})$/.test(row.result) ||
        pin && row.result.startsWith("authorized:") && row.result !== `authorized:${pin.receipt}`) {
      throw Error("TENANT_PAYMENT_AUTHORIZATION_READBACK");
    }
    return row.result;
  };
  return Object.assign(register, {
    async verifyPin(workspace: string, expected: { arn: string; versionId: string }, signal: AbortSignal) {
      if (!workspace.startsWith("wsp_") || !identifier.test(workspace.slice(4))) return false;
      const name = `techlong/${environment.environmentKey}/tenant-payment/${workspace}`;
      try {
        const metadata = await describe(name, signal);
        const actor = metadata.Tags?.find(tag => tag.Key === "AuthorizedOwnerId")?.Value;
        if (!actor?.startsWith("usr_") || !identifier.test(actor.slice(4))) return false;
        const pin = readPin(environment, name, { action: "authorize", workspace, actor, signal }, metadata);
        return pin.arn === expected.arn && pin.version === expected.versionId;
      } catch (error) {
        if (error instanceof Error && error.message === "TENANT_PAYMENT_AUTHORIZATION_SOURCE") return false;
        throw error;
      }
    },
  });
}

export function createTenantPaymentAuthorizationBinding(env: Env) {
  return () => {
    if (env.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED !== "true") return undefined;
    const environment = readFirstOpenEnvironment(env);
    const installation = readFirstOpenInstallation(env, environment);
    if (installation.tenantPayment.mode !== "tenant-authorized") return undefined;
    return createTenantPaymentAuthorization(environment, async (name, signal) => {
      const binding = readFirstOpenWebChildBinding(env);
      const identity = await attestFirstOpenWebChildHost({ env, binding, signal });
      const endpoint = `https://secretsmanager.${environment.region}.amazonaws.com`;
      const client = new SecretsManagerClient({ region: environment.region, credentials: identity.credentials, endpoint,
        maxAttempts: 1, requestHandler: createFirstOpenHttpsHandler(endpoint, "official", environment.region) });
      try {
        return await client.send(new DescribeSecretCommand({ SecretId: name }), { abortSignal: signal });
      } catch (error) {
        if (error instanceof Error && error.name === "ResourceNotFoundException") throw Error("TENANT_PAYMENT_AUTHORIZATION_SOURCE");
        throw error;
      } finally { client.destroy(); }
    });
  };
}
