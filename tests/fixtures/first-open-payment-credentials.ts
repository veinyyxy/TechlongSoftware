import assert from "node:assert/strict";
import type { AwsSdkTenantRuntimeSecretDependencies } from "../../lib/deployments/execution/aws-sdk-tenant-secret-provider.ts";
import type { FirstOpenEnvironmentScope } from "../../ops/platform-hosting-v1/first-open-environment.ts";

export type PaymentPin = { arn: string; versionId: string };
export type PaymentValue = { ARN?: string; VersionId?: string; SecretString?: string };
export type PaymentMetadata = { ARN?: string; Tags?: { Key: string; Value: string }[]; VersionIdsToStages?: Record<string, string[]> };
type TenantTls = { management_tls_certificate: string; management_tls_private_key: string };

class Command { input: Record<string, unknown>; constructor(input: Record<string, unknown>) { this.input = input; } }
class ReadRuntimeMetadata extends Command {}
class ReadRuntimeValue extends Command {}
class WriteRuntime extends Command {}
class GetCallerIdentity { constructor(input: Record<string, unknown>) { assert.deepEqual(input, {}); } }

/** Store runtime material only in the same child and forward only payment request coordinates. */
export function firstOpenPaymentCredentialsFixture(input: { environment: FirstOpenEnvironmentScope;
  bootstrap: PaymentPin; runtimeArn: string; readPayment(pin: PaymentPin): Promise<PaymentValue>;
  readPaymentMetadata(pin: PaymentPin): Promise<PaymentMetadata>;
  paymentMode: "test" | "live";
  bootstrapSeed?: PaymentPin; bootstrapRole?: string;
  onTls(pair: TenantTls): Promise<void> }) {
  const { environment, bootstrap, runtimeArn } = input;
  const runtimeName = runtimeArn.split(":secret:")[1].slice(0, -7);
  let runtime: { versionId: string; tags: unknown; value: string } | undefined;
  let runtimeWriteCount = 0;
  let paymentReadCount = 0;
  let paymentPin: PaymentPin | undefined;
  let receivedPayment: Record<string, unknown> | undefined;
  const readCaller = async () => ({ Account: environment.account,
    Arn: `arn:aws:sts::${environment.account}:assumed-role/${environment.webRoleArn.split("/").at(-1)}/fixture-payment` });
  const sdk: Omit<AwsSdkTenantRuntimeSecretDependencies, "materialGenerator"> = {
    commands: { describeSecret: ReadRuntimeMetadata, getSecretValue: ReadRuntimeValue, createSecret: WriteRuntime, getCallerIdentity: GetCallerIdentity },
    stsClient: { async send(command) { assert.ok(command instanceof GetCallerIdentity); return readCaller(); } },
    client: { async send(command) {
      if (command instanceof ReadRuntimeMetadata) {
        assert.equal(command.input.SecretId, runtimeName);
        if (!runtime) throw Object.assign(Error("fixture runtime secret absent"), { name: "ResourceNotFoundException" });
        return { ARN: runtimeArn, Name: runtimeName, Tags: runtime.tags, VersionIdsToStages: { [runtime.versionId]: ["AWSCURRENT"] } };
      }
      if (command instanceof WriteRuntime) {
        runtimeWriteCount++;
        assert.equal(command.input.Name, runtimeName);
        assert.ok(!runtime && receivedPayment && paymentPin && paymentReadCount === 1);
        assert.ok(typeof command.input.SecretString === "string" && typeof command.input.ClientRequestToken === "string");
        const { stripe_secret_key, stripe_webhook_secret, management_tls_certificate, management_tls_private_key } = JSON.parse(command.input.SecretString);
        assert.ok(stripe_secret_key === receivedPayment.stripe_secret_key && stripe_webhook_secret === receivedPayment.stripe_webhook_secret,
          "runtime material consumes the authorized value");
        receivedPayment = undefined;
        await input.onTls({ management_tls_certificate, management_tls_private_key });
        runtime = { versionId: command.input.ClientRequestToken, tags: command.input.Tags, value: command.input.SecretString };
        return { ARN: runtimeArn, Name: runtimeName, VersionId: runtime.versionId };
      }
      assert.ok(command instanceof ReadRuntimeValue && runtime);
      assert.deepEqual(command.input, { SecretId: runtimeArn, VersionId: runtime.versionId, VersionStage: "AWSCURRENT" });
      return { ARN: runtimeArn, Name: runtimeName, VersionId: runtime.versionId, SecretString: runtime.value };
    } },
  };
  return {
    sdk, readCaller,
    async readPaymentMetadata(pin: PaymentPin) {
      return { $metadata: {}, ...await input.readPaymentMetadata(pin) };
    },
    runtimeValue(pin: PaymentPin) {
      assert.deepEqual(pin, { arn: runtimeArn, versionId: runtime?.versionId });
      assert.ok(runtime);
      return runtime.value;
    },
    async readSecret({ arn, versionId, versionStage }: PaymentPin & { versionStage?: "AWSCURRENT" }) {
      const pin = { arn, versionId };
      if (pin.arn === bootstrap.arn || pin.arn === input.bootstrapSeed?.arn) {
        assert.equal(versionStage, undefined);
        assert.equal(pin.versionId, pin.arn === bootstrap.arn ? bootstrap.versionId : input.bootstrapSeed?.versionId);
        return { ARN: pin.arn, VersionId: pin.versionId, SecretString: JSON.stringify({
          database_url: `postgresql://${input.bootstrapRole ?? "first_open_bootstrap"}:fixture-bootstrap@${environment.rds.host}:5432/techlong_control?sslmode=verify-full`,
          bootstrap_seed: Buffer.alloc(32, 0x45).toString("base64url"),
        }) };
      }
      assert.equal(versionStage, input.paymentMode === "live" ? "AWSCURRENT" : undefined);
      paymentReadCount++;
      const value = await input.readPayment(pin);
      if (value?.ARN === pin.arn && value.VersionId === pin.versionId && typeof value.SecretString === "string") {
        paymentPin = { ...pin };
        receivedPayment = JSON.parse(value.SecretString);
      }
      return value;
    },
    counts: () => ({ secretReads: paymentReadCount, runtimeSecretWrites: runtimeWriteCount }),
    proof() { return paymentPin && { ...paymentPin, ...this.counts() }; },
  };
}
