import { createHash } from "node:crypto";
import { isPendingFirstOnboardingAttempt, SELECT_FIRST_ONBOARDING, type FirstOnboardingReview, type FirstOnboardingReviewRow } from "../../lib/deployments/first-onboarding.ts";
import { readLifecycleFirstOpenApproval } from "../../lib/deployments/first-open-approval-snapshot.ts";
import { readFirstOpenPaymentPin, type FirstOpenPaymentPin } from "../../lib/deployments/first-open-payment-pin.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { sharedTenantObjectPrefix } from "../../lib/deployments/execution/first-open-shared-media.mjs";
import { validFirstOpenVersionId } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { isFirstOpenPublicSubnetIds } from "../../lib/deployments/execution/first-open-tenant-network.ts";
import { NeonDeploymentExecutionRepository } from "../../lib/deployments/execution/neon-repository.ts";
import { validateConfigurationSchema } from "../../lib/templates/validation.ts";
import { matchesFirstOpenEnvironment, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import type { FirstOpenRdsResourceBinding } from "./first-open-resources-binding.ts";
import type { FirstOpenTaskAdmissionFactory } from "./first-open-task-runtime.ts";
import type { FirstOpenInstallationProvisioning } from "./first-open-tenant-materializer.ts";
import { prepareFirstOpenTenantExecutionRole, prepareFirstOpenTenantMedia, verifyFirstOpenTenantExecutionRole } from "./first-open-tenant-media.ts";
import { observeFirstOpenCleanupPermissions } from "./first-open-cleanup-permissions.ts";

export const FIRST_OPEN_INSTALLATION_ENV = "TECHLONG_FIRST_OPEN_INSTALLATION_JSON";
export const FIRST_OPEN_INSTALLATION_SHA_ENV = "TECHLONG_FIRST_OPEN_INSTALLATION_SHA256";

type Env = Readonly<Record<string, string | undefined>>;
type Input = Parameters<FirstOpenInstallationProvisioning["readReviewedInputs"]>[0];
type AdmissionInput = Parameters<FirstOpenTaskAdmissionFactory>[0];
type Cell = Pick<FirstOpenRdsResourceBinding["cell"], "templateSha256" | "parametersSha256"> & {
  publicSubnetIds: readonly string[];
  mediaPublicBaseUrl: string;
  cleanupPermissionsEvidenceSha256: string;
};
type SecretPin = Readonly<{ arn: string; versionId: string }>;
type Installation = Readonly<{
  version: "techlong/first-open-installation/v2";
  environmentSha256: string;
  cell: Cell;
  baselineVersions: FirstOpenRdsResourceBinding["management"]["baselineVersions"];
  control: FirstOpenRdsResourceBinding["control"];
  bootstrapLogin: SecretPin & { purpose: "rds-bootstrap-login"; databaseRole: string };
  bootstrapSeed: SecretPin & { purpose: "tenant-role-seed" };
  mediaRoleBoundaryArn: string;
  tenantExecutionRoleBoundaryArn: string;
  cleanup: { failedResourceRetentionSeconds: number };
  tenantPayment: { mode: "test"; pin: SecretPin } | { mode: "tenant-authorized" };
}>;

const version = "techlong/first-open-installation/v2";
const sha = /^[a-f0-9]{64}$/;
const versionId = /^[A-Za-z0-9-]{32,64}$/;
const rolePattern = /^(?!(?:pg_|rds_|tenant_))[a-z][a-z0-9_]{0,62}$/;
const writeWindowMs = 3_600_000;
const references = ["baselineVersions", "control", "bootstrapLogin", "bootstrapSeed", "mediaRoleBoundaryArn",
  "tenantExecutionRoleBoundaryArn", "cleanup", "tenantPayment"] as const;
const SHA256 = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = (value: unknown) => SHA256(canonicalJson(value));
const secretPrefix = (environment: FirstOpenEnvironmentScope) =>
  "arn:aws:secretsmanager:" + environment.region + ":" + environment.account + ":secret:";

function fail(): never {
  throw Error("WEB_FIRST_OPEN_INSTALLATION_SCOPE");
}
function exact(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === fields.length &&
    fields.every(key => Object.hasOwn(value as object, key));
}
const matches = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);

function verifyInstallation(value: unknown, environment: FirstOpenEnvironmentScope): Installation {
  if (!exact(value, [...references, "version", "environmentSha256", "cell"]) || value.version !== version ||
      value.environmentSha256 !== digest(environment)) fail();
  const installation = value as Installation;
  const { baselineVersions, control, cell, bootstrapLogin, bootstrapSeed, tenantPayment, mediaRoleBoundaryArn, tenantExecutionRoleBoundaryArn, cleanup } = installation;
  const expectedBoundary = "arn:aws:iam::" + environment.account + ":policy/";
  const validBoundary = (arn: unknown) => typeof arn === "string" && arn.startsWith(expectedBoundary) &&
    matches(arn.slice(expectedBoundary.length), /^[A-Za-z0-9/_+=.@-]{1,255}$/);
  if (!exact(cell, ["templateSha256", "parametersSha256", "publicSubnetIds", "mediaPublicBaseUrl", "cleanupPermissionsEvidenceSha256"]) ||
      !matches(cell.templateSha256, sha) || !matches(cell.parametersSha256, sha) ||
      !matches(cell.cleanupPermissionsEvidenceSha256, sha) || !isFirstOpenPublicSubnetIds(cell.publicSubnetIds) ||
      !matches(cell.mediaPublicBaseUrl, /^https:\/\/[a-z0-9]+\.cloudfront\.net$/) ||
      !exact(baselineVersions, ["archive", "manifest"]) || !validFirstOpenVersionId(baselineVersions.archive) ||
      !validFirstOpenVersionId(baselineVersions.manifest) || !exact(control, ["credentials", "configurationSchemaSha256"]) ||
      !matches(control.configurationSchemaSha256, sha) || !exact(control.credentials, ["arn", "versionId", "signingPublicKeySha256", "subject"]) ||
      !matches(control.credentials.signingPublicKeySha256, sha) || !matches(control.credentials.subject, /^[A-Za-z0-9][A-Za-z0-9._:@/-]{2,255}$/) ||
      !exact(bootstrapLogin, ["arn", "versionId", "purpose", "databaseRole"]) || !exact(bootstrapSeed, ["arn", "versionId", "purpose"]) ||
      bootstrapLogin.purpose !== "rds-bootstrap-login" || bootstrapSeed.purpose !== "tenant-role-seed" ||
      !matches(bootstrapLogin.databaseRole, rolePattern) || bootstrapLogin.databaseRole === "postgres" ||
      !validBoundary(mediaRoleBoundaryArn) || !validBoundary(tenantExecutionRoleBoundaryArn) || tenantExecutionRoleBoundaryArn === mediaRoleBoundaryArn ||
      !exact(cleanup, ["failedResourceRetentionSeconds"]) || !Number.isSafeInteger(cleanup.failedResourceRetentionSeconds) ||
      cleanup.failedResourceRetentionSeconds < 600 || cleanup.failedResourceRetentionSeconds > 604800) fail();
  const prefix = secretPrefix(environment);
  const checkPin = (pin: SecretPin) => {
    if (typeof pin.arn !== "string" || !pin.arn.startsWith(prefix) || pin.arn === environment.controlPublicKey.arn ||
        !/^[A-Za-z0-9/_+=.@-]{1,504}-[A-Za-z0-9]{6}$/.test(pin.arn.slice(prefix.length)) ||
        /^techlong\/[^/]+\/tenant(?:-payment)?\//.test(pin.arn.slice(prefix.length)) || !matches(pin.versionId, versionId)) fail();
  };
  checkPin(control.credentials);
  checkPin(bootstrapLogin);
  checkPin(bootstrapSeed);
  if (control.credentials.arn === bootstrapLogin.arn || control.credentials.arn === bootstrapSeed.arn ||
      bootstrapLogin.arn === bootstrapSeed.arn && bootstrapLogin.versionId !== bootstrapSeed.versionId) fail();
  if (tenantPayment?.mode === "test") {
    if (!exact(tenantPayment, ["mode", "pin"]) || !exact(tenantPayment.pin, ["arn", "versionId"])) fail();
    checkPin(tenantPayment.pin);
    if ([control.credentials.arn, bootstrapLogin.arn, bootstrapSeed.arn].includes(tenantPayment.pin.arn)) fail();
  } else if (tenantPayment?.mode !== "tenant-authorized" || !exact(tenantPayment, ["mode"])) fail();
  return installation;
}

export function firstOpenInstallationVariables(raw: unknown, environment: FirstOpenEnvironmentScope, cell: Cell) {
  try {
    if (!exact(raw, references)) fail();
    const text = canonicalJson(verifyInstallation({ ...raw, version, environmentSha256: digest(environment), cell }, environment));
    if (Buffer.byteLength(text) > 8_192) fail();
    return { [FIRST_OPEN_INSTALLATION_ENV]: text, [FIRST_OPEN_INSTALLATION_SHA_ENV]: SHA256(text) };
  } catch { return fail(); }
}

export function readFirstOpenInstallation(env: Env, environment: FirstOpenEnvironmentScope) {
  try {
    const text = env[FIRST_OPEN_INSTALLATION_ENV];
    if (!text || Buffer.byteLength(text) > 8_192 || SHA256(text) !== env[FIRST_OPEN_INSTALLATION_SHA_ENV]) fail();
    const parsed = JSON.parse(text) as unknown;
    if (canonicalJson(parsed) !== text) fail();
    return verifyInstallation(parsed, environment);
  } catch { return fail(); }
}

export function assertInstalledFirstOpenReview(installation: Installation, environment: FirstOpenEnvironmentScope,
  review: FirstOnboardingReview, now: number) {
  const { scope } = review.payload;
  if (!Number.isSafeInteger(now) || now <= 0 || installation.environmentSha256 !== digest(environment) ||
      scope.environmentId !== environment.environmentId || scope.accountId !== environment.account ||
      scope.artifactRef !== environment.tenantImage) fail();
}

export async function readInstalledFirstOpenDispatchSelection(installation: Installation, environment: FirstOpenEnvironmentScope,
  executionId: string, db: AdmissionInput["readDb"], now: number) {
  if (!Number.isSafeInteger(now) || installation.environmentSha256 !== digest(environment)) fail();
  const approval = await readLifecycleFirstOpenApproval(db, executionId, environment);
  if (!approval || approval.approvedAt > now || approval.approvedAt + writeWindowMs <= now) return null;
  const { jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname } = approval;
  return { jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname };
}

type ApprovalSnapshot = NonNullable<Awaited<ReturnType<typeof readLifecycleFirstOpenApproval>>>;

async function verifiedApproval(installation: Installation, input: AdmissionInput, now: number): Promise<ApprovalSnapshot> {
  const { approval, environment, identity, signal, maxWriteBefore, readDb } = input;
  signal.throwIfAborted();
  if (installation.environmentSha256 !== digest(environment) || identity.roleArn !== environment.webRoleArn ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(maxWriteBefore) || now >= maxWriteBefore) fail();
  const snapshot = await readLifecycleFirstOpenApproval(readDb, approval.executionId, environment);
  signal.throwIfAborted();
  if (!snapshot || snapshot.approvedAt > now || snapshot.approvedAt + writeWindowMs !== maxWriteBefore ||
      snapshot.approvedAt !== approval.approvedAt || snapshot.jobId !== approval.jobId || snapshot.instanceId !== approval.instanceId ||
      snapshot.workspaceId !== approval.workspaceId || snapshot.releaseId !== approval.releaseId ||
      snapshot.reviewSha256 !== approval.reviewSha256 || snapshot.hostname !== approval.hostname) fail();
  return snapshot;
}

export async function assertInstalledFirstOpenApproval(installation: Installation, input: AdmissionInput, now: number) {
  const { scope } = await verifiedApproval(installation, input, now);
  const row = await input.readDb.prepare(SELECT_FIRST_ONBOARDING).bind(input.approval.jobId).first<FirstOnboardingReviewRow>();
  input.signal.throwIfAborted();
  const releaseId = (row?.job.payload as { scope?: { releaseId?: unknown } } | null)?.scope?.releaseId;
  if (!row || row.job.id !== scope.jobId || !isPendingFirstOnboardingAttempt(row.job, true) ||
      row.deployment.id !== scope.deploymentId || row.deployment.planHash !== scope.planHash ||
      row.deployment.configurationHash !== scope.configurationHash || row.deployment.artifactRef !== scope.artifactRef ||
      row.environmentId !== scope.environmentId || row.accountId !== input.environment.account || row.appInstanceId !== scope.appInstanceId ||
      row.workspaceId !== scope.workspaceId || releaseId !== input.approval.releaseId ||
      canonicalJson(row.environment ?? null) !== canonicalJson(input.environment) ||
      row.subscriptionActiveAndCurrent !== true || `${row.slug}.${input.environment.tenantDomain}` !== input.approval.hostname) fail();
}

async function paymentPin(installation: Installation, input: Input, approvedPin: FirstOpenPaymentPin | undefined, prewrite = false) {
  const { environment, approval, readDb, signal } = input;
  const { instanceId: appInstanceId, workspaceId, approvedAt } = approval;
  if (installation.tenantPayment.mode === "test") return {
    ...installation.tenantPayment.pin, purpose: "tenant-test-payments", appInstanceId, workspaceId,
  };
  const pin = await readFirstOpenPaymentPin(readDb, environment, workspaceId, approvedAt);
  signal.throwIfAborted();
  if (!pin || !approvedPin || pin.arn !== approvedPin.arn || pin.versionId !== approvedPin.versionId) {
    throw Error(prewrite ? "WEB_FIRST_OPEN_TENANT_PAYMENT_PREWRITE_REQUIRED" : "WEB_FIRST_OPEN_TENANT_PAYMENT_AUTHORIZATION_REQUIRED");
  }
  return { ...pin, purpose: "tenant-live-payments", appInstanceId, workspaceId };
}

export function createInstalledFirstOpenProvisioning(installation: Installation, now = Date.now,
  media = prepareFirstOpenTenantMedia, execution = { prepare: prepareFirstOpenTenantExecutionRole, verify: verifyFirstOpenTenantExecutionRole },
  observeCleanupPermissions = observeFirstOpenCleanupPermissions): FirstOpenInstallationProvisioning {
  const boundaryArn = installation.tenantExecutionRoleBoundaryArn;
  return {
    async prepareExecution(input: Input, applicationSecret: SecretPin) {
      const { environment, identity, fence, assertClaim, signal, existingBinding } = input;
      const observe = existingBinding ? execution.verify : execution.prepare;
      return observe({ environment, identity, fence, assertClaim, signal, boundaryArn, applicationSecret,
        writeBefore: input.order.approval.writeBefore });
    },
    async readReviewedInputs(input) {
      const snapshot = await verifiedApproval(installation, input, now());
      const { scope } = snapshot;
      const reviewed = input.order.review.payload.scope;
      if (scope.deploymentId !== reviewed.deploymentId || scope.appInstanceId !== reviewed.appInstanceId ||
          scope.workspaceId !== reviewed.workspaceId || scope.environmentId !== reviewed.environmentId ||
          scope.planHash !== reviewed.planHash || scope.configurationHash !== reviewed.configurationHash ||
          scope.artifactRef !== reviewed.artifactRef || scope.artifactRef !== input.environment.tenantImage ||
          input.order.approval.writeBefore !== input.maxWriteBefore) fail();
      const context = await new NeonDeploymentExecutionRepository(input.repositorySql, undefined, undefined, input.environment)
        .loadContext(input.order.job);
      input.signal.throwIfAborted();
      const { binding, environment, deployment, subscription, workspace, appInstance, tenantResources, tenantExternalOperation } = context;
      const { templateSha256, parametersSha256, publicSubnetIds, mediaPublicBaseUrl, cleanupPermissionsEvidenceSha256 } = installation.cell;
      const { jobId: _, workspaceId, ...boundScope } = scope;
      const cleanupScope = { ...boundScope, artifactRef: input.environment.tenantImage };
      if (!matchesFirstOpenEnvironment(environment, input.environment) || binding?.status !== "active" ||
          binding.environmentId !== scope.environmentId || binding.workerRoleArn !== input.environment.provisionerRoleArn ||
          binding.cloudFormationRoleArn !== input.environment.cloudFormationRoleArn || digest(binding.tenantStackParameters) !== parametersSha256 ||
          deployment.status !== "planned" || deployment.id !== scope.deploymentId || deployment.planHash !== scope.planHash ||
          deployment.configurationHash !== scope.configurationHash || deployment.artifactRef !== scope.artifactRef ||
          appInstance.id !== scope.appInstanceId || appInstance.workspaceId !== workspaceId || workspace.id !== workspaceId ||
          appInstance.status !== "pending" || workspace.status !== "active" || subscription?.status !== "active" ||
          (!input.existingBinding && (tenantResources || tenantExternalOperation))) fail();
      await paymentPin(installation, input, snapshot.payment, true);
      const template = await input.readDb.prepare(`SELECT id, status, configuration_schema FROM public.app_instance_template_versions WHERE id = $1`)
        .bind(appInstance.templateVersionId).first<{ id: string; status: string; configuration_schema: unknown }>();
      input.signal.throwIfAborted();
      if (!template || template.id !== appInstance.templateVersionId || !["published", "archived"].includes(template.status)) fail();
      let schema: unknown;
      try {
        schema = typeof template.configuration_schema === "string" && Buffer.byteLength(template.configuration_schema) <= 65_536
          ? JSON.parse(template.configuration_schema) : template.configuration_schema;
      } catch { return fail(); }
      const checked = validateConfigurationSchema(schema).data;
      if (!checked || digest(checked) !== installation.control.configurationSchemaSha256) fail();
      const evidence = await observeCleanupPermissions({ environment: input.environment, identity: input.identity,
        scope: cleanupScope, fence: input.fence, executionId: input.approval.executionId, reviewSha256: input.approval.reviewSha256,
        basisSha256: cleanupPermissionsEvidenceSha256, writeBefore: input.maxWriteBefore, now, signal: input.signal });
      const cleanup = input.existingBinding?.cell.cleanup ?? {
        mode: "failed-only/v1" as const,
        scopeSha256: digest(cleanupScope), reviewSha256: input.approval.reviewSha256,
        ...evidence, validUntil: input.maxWriteBefore,
        expiresAt: input.maxWriteBefore + installation.cleanup.failedResourceRetentionSeconds * 1_000,
        responsibleCallerArn: input.environment.cleanupCallerArn,
      };
      return {
        context, cell: { templateSha256, parametersSha256, publicSubnetIds, cleanup },
        control: installation.control, baselineVersions: installation.baselineVersions,
        persistence: { bucket: input.environment.mediaBucket, keyPrefix: sharedTenantObjectPrefix(appInstance.id),
          mediaPublicBaseUrl, providerVariable: "IMAGE_STORAGE_PROVIDER", bucketVariable: "IMAGE_S3_BUCKET" },
      };
    },
    async prepareMedia(input, reviewed) {
      const { environment, identity, fence, assertClaim, signal } = input;
      const { roleArn, roleId, policyDocumentSha256, effectiveScopeReadbackSha256 } = await media({
        environment, identity, fence, assertClaim, signal, boundaryArn: installation.mediaRoleBoundaryArn,
        writeBefore: input.order.approval.writeBefore,
      });
      return { ...reviewed.persistence, mediaAccess: { roleArn, roleId, policyDocumentSha256, effectiveScopeReadbackSha256 },
        verificationSha256: effectiveScopeReadbackSha256 };
    },
    async readCredentialPins(input) {
      const snapshot = await verifiedApproval(installation, input, now());
      const payment = await paymentPin(installation, input, snapshot.payment);
      const { environment } = input;
      const document = canonicalJson({ version: "techlong/first-open-credential-pins/v1", environmentId: environment.environmentId,
        rdsHost: environment.rds.host, rdsResourceId: environment.rds.resourceId, callerRoleArn: environment.webRoleArn,
        bootstrapLogin: installation.bootstrapLogin, bootstrapSeed: installation.bootstrapSeed, payment });
      return { document, sha256: SHA256(document) };
    },
  };
}
