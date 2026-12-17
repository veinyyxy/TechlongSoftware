import type { DeploymentExecutionContext } from "../../lib/deployments/execution/contracts.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { portableTenantListenerPriority } from "../../lib/deployments/execution/first-open-listener-priority.ts";
import { renderFirstOnboardingExpectation, type FirstOpenRdsPersistence } from "../../lib/deployments/execution/single-tenant-workload-strategy.ts";
import { deriveTenantRuntimeSecretName } from "../../lib/deployments/execution/tenant-database.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "./first-open-https-scope.ts";
import { validFirstOpenVersionId } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { firstOpenTenantStackName, matchesFirstOpenEnvironment } from "./first-open-environment.ts";
import { directCellOutputParameters } from "./first-open-rds-cell.ts";
import { assertFirstOpenTenantExecutionReceipt, type FirstOpenRdsResourceBinding, type FirstOpenResourceSecretPin,
  type FirstOpenTenantExecutionReceipt } from "./first-open-resources-binding.ts";
import type { ClaimedFirstOpenMaterializer } from "./first-open-claimed-resources.ts";
import { createFirstOpenInitialCredentials } from "./first-open-initial-credentials.ts";
import { createFirstOpenRdsBootstrap } from "./first-open-rds-bootstrap.ts";
import { createFirstOpenReviewedCredentialSources } from "./first-open-reviewed-credentials.ts";

type Input = Parameters<ClaimedFirstOpenMaterializer>[0];
export type FirstOpenReviewedInputs = {
  context: Pick<DeploymentExecutionContext, "binding" | "environment" | "activeCellCount" | "activeTenantCount" | "deployment" | "appInstance">;
  cell: FirstOpenRdsResourceBinding["cell"];
  control: FirstOpenRdsResourceBinding["control"];
  baselineVersions: FirstOpenRdsResourceBinding["management"]["baselineVersions"];
  persistence: Omit<FirstOpenRdsPersistence, "verificationSha256"> & { verificationSha256?: string };
};

export type FirstOpenInstallationProvisioning = {
  readReviewedInputs(input: Input): Promise<FirstOpenReviewedInputs>;
  prepareMedia?(input: Input, reviewed: FirstOpenReviewedInputs): Promise<FirstOpenRdsPersistence>;
  prepareExecution?(input: Input, applicationSecret: FirstOpenResourceSecretPin): Promise<FirstOpenTenantExecutionReceipt>;
  readCredentialPins(input: Input): Promise<Parameters<typeof createFirstOpenReviewedCredentialSources>[0]["pins"]>;
};

export function firstOpenPaymentAuthorizationGuard(
  readPins: (signal: AbortSignal) => ReturnType<FirstOpenInstallationProvisioning["readCredentialPins"]>,
  pinned: Awaited<ReturnType<FirstOpenInstallationProvisioning["readCredentialPins"]>>,
) {
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const current = await readPins(signal);
    signal.throwIfAborted();
    if (current.sha256 !== pinned.sha256 || current.document !== pinned.document) {
      throw Error("WEB_FIRST_OPEN_TENANT_PAYMENT_AUTHORIZATION_CHANGED");
    }
  };
}

export function bindFirstOpenInstallationProvisioning(installation: FirstOpenInstallationProvisioning,
  readCa: (environment: Input["environment"]) => string,
  { credentials = createFirstOpenInitialCredentials, postgres = createFirstOpenRdsBootstrap,
    credentialSources = createFirstOpenReviewedCredentialSources, now = Date.now } = {}) {
  const forOrder = new WeakMap<Input, ReturnType<typeof credentialSources>>();
  async function getSources(input: Input) {
    const existing = forOrder.get(input);
    if (existing) return existing;
    const { environment, identity, fence, assertClaim, signal } = input;
    await assertClaim(signal);
    const pins = await installation.readCredentialPins(input);
    const sources = credentialSources({ environment, identity, fence, pins, assertClaim,
      assertPaymentAuthorization: firstOpenPaymentAuthorizationGuard(
        scopeSignal => installation.readCredentialPins({ ...input, signal: scopeSignal }), pins),
      async readCa(scopeSignal) { scopeSignal.throwIfAborted(); return readCa(environment); } });
    forOrder.set(input, sources);
    return sources;
  }
  return createFirstOpenTenantMaterializer({
    readReviewedInputs: input => installation.readReviewedInputs(input),
    prepareMedia: installation.prepareMedia,
    prepareExecution: installation.prepareExecution,
    async prepareCredentials(input) {
      const { environment, identity, assertClaim, order, fence, signal } = input;
      const { readBootstrapSeed, paymentCredentials, paymentMode, assertPaymentAuthorization } = await getSources(input);
      const prepare = credentials({ environment, identity, assertClaim, paymentCredentials, paymentMode, readBootstrapSeed,
        assertPaymentAuthorization });
      return prepare({ fence, hostname: order.approval.hostname, writeBefore: order.approval.writeBefore,
        expectedApplicationSecret: input.existingBinding?.applicationSecret, signal });
    },
    async prepareDatabase(input, passwords) {
      await input.assertClaim(input.signal);
      const login = await (await getSources(input)).readBootstrapLogin(input.signal);
      return postgres({ environment: input.environment, login,
        verifyLease: async (_fence, scopeSignal) => input.assertClaim(scopeSignal) }).prepare({ fence: input.fence, passwords,
        expectedDatabaseOid: input.existingBinding?.management.target.databaseOid, signal: input.signal });
    },
  }, now);
}

/** Bind the installed environment's reviewed input, credential and database
 * providers to one claimed order. Private database logins stay in the child. */
export function createFirstOpenTenantMaterializer(deps: {
  readReviewedInputs(input: Input): Promise<FirstOpenReviewedInputs>;
  prepareMedia?(input: Input, reviewed: FirstOpenReviewedInputs): Promise<FirstOpenRdsPersistence>;
  prepareExecution?: FirstOpenInstallationProvisioning["prepareExecution"];
  prepareCredentials(input: Input): ReturnType<ReturnType<typeof createFirstOpenInitialCredentials>>;
  prepareDatabase(input: Input, passwords: Parameters<ReturnType<typeof createFirstOpenRdsBootstrap>["prepare"]>[0]["passwords"]):
    ReturnType<ReturnType<typeof createFirstOpenRdsBootstrap>["prepare"]>;
}, now = Date.now): ClaimedFirstOpenMaterializer {
  return async input => {
    const { environment, order, fence, existingBinding, signal, assertClaim } = input;
    const { approval, row } = order;
    const reviewed = await deps.readReviewedInputs(input);
    const { context, cell } = reviewed;
    const scope = { deploymentId: order.job.deploymentId, appInstanceId: approval.instanceId, environmentId: environment.environmentId,
      planHash: row.deployment.planHash, configurationHash: row.deployment.configurationHash, artifactRef: environment.tenantImage };
    const observedAt = now();
    const cleanup = cell.cleanup;
    if (!context.binding || !matchesFirstOpenEnvironment(context.environment, environment) ||
      context.appInstance.id !== approval.instanceId || context.appInstance.workspaceId !== approval.workspaceId ||
      context.deployment.id !== order.job.deploymentId || context.deployment.appInstanceId !== approval.instanceId ||
      context.deployment.artifactRef !== environment.tenantImage ||
      context.deployment.planHash !== row.deployment.planHash || context.deployment.configurationHash !== row.deployment.configurationHash ||
      !cell.publicSubnetIds || cell.privateSubnetIds !== undefined || cell.trustStoreArn !== undefined ||
      context.binding.workerRoleArn !== environment.provisionerRoleArn || context.binding.cloudFormationRoleArn !== environment.cloudFormationRoleArn ||
      !validFirstOpenVersionId(reviewed.baselineVersions.archive) || !validFirstOpenVersionId(reviewed.baselineVersions.manifest) ||
      ![cell.templateSha256, cleanup.reviewSha256, cleanup.permissionsEvidenceSha256].every(digest => /^[a-f0-9]{64}$/.test(digest)) ||
      ![cleanup.observedAt, cleanup.validUntil, cleanup.expiresAt].every(Number.isSafeInteger) ||
      cleanup.observedAt > observedAt || cleanup.validUntil <= observedAt || cleanup.validUntil < approval.writeBefore ||
      cleanup.validUntil > cleanup.observedAt + 5 * 60 * 60_000 || cleanup.expiresAt <= approval.writeBefore + 5 * 60_000 ||
      cleanup.responsibleCallerArn !== environment.cleanupCallerArn || cleanup.scopeSha256 !== await sha256Hex(scope) ||
      await sha256Hex(context.binding.tenantStackParameters) !== cell.parametersSha256) throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");

    const pinnedMedia = reviewed.persistence.verificationSha256 ? reviewed.persistence as FirstOpenRdsPersistence : undefined;
    if (!pinnedMedia && !deps.prepareMedia) throw Error("WEB_FIRST_OPEN_MEDIA_PROOF_REQUIRED");
    if (existingBinding && Boolean(existingBinding.tenantExecution) !== Boolean(deps.prepareExecution)) {
      throw Error("WEB_FIRST_OPEN_TENANT_EXECUTION_RECEIPT_SCOPE");
    }
    const runtimeSecretName = deriveTenantRuntimeSecretName(fence.resourceFence);
    const arnPrefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${runtimeSecretName}-`;
    const render = ({ arn, versionId }: FirstOpenResourceSecretPin, persistence: FirstOpenRdsPersistence, executionRoleArn?: string) => renderFirstOnboardingExpectation({
      deploymentId: context.deployment.id, resourceGeneration: fence.resourceFence.generation,
      externalOperation: { epoch: fence.epoch, intent: "provision", ownerDeploymentId: fence.ownerDeploymentId,
        operationHash: fence.operationHash, marker: fence.marker, state: "active" },
      runtimeSecretRef: arn, runtimeSecretName, plan: context.deployment.desiredPlan,
      environment: context.environment, imageUri: environment.tenantImage, tenantHostname: approval.hostname,
      listenerPriority: portableTenantListenerPriority(approval.instanceId), activeCellCount: context.activeCellCount,
      activeTenantCount: context.activeTenantCount, requestedAt: context.deployment.createdAt,
    }, context, environment.tenantImage, undefined, undefined, { application: { arn, versionId },
      control: environment.controlPublicKey, publicSubnetIds: cell.publicSubnetIds!, ingress: environment.ingress, persistence,
      ...(executionRoleArn && { executionRoleArn }),
      ...(cell.cleanup.mode === "failed-only/v1" && { permanent: true }) },
    approval.executionId);
    const placeholder = existingBinding?.applicationSecret ?? { arn: arnPrefix + "000000", versionId: "0".repeat(32) };
    if (pinnedMedia) await render(placeholder, pinnedMedia);
    await input.admitProvisioning(reviewed);
    await assertClaim(signal);
    const persistence = pinnedMedia ?? await deps.prepareMedia!(input, reviewed);
    if (!pinnedMedia) {
      await render(placeholder, persistence);
      await assertClaim(signal);
    }
    const { applicationSecret, passwords } = await deps.prepareCredentials(input);
    if (!applicationSecret.arn.startsWith(arnPrefix) || !/^[A-Za-z0-9]{6}$/.test(applicationSecret.arn.slice(arnPrefix.length)) ||
      !/^[A-Za-z0-9-]{32,64}$/.test(applicationSecret.versionId) ||
      !/^[a-f0-9]{64}$/.test(applicationSecret.managementTlsFingerprintSha256) ||
      existingBinding && (existingBinding.applicationSecret.arn !== applicationSecret.arn ||
        existingBinding.applicationSecret.versionId !== applicationSecret.versionId ||
        existingBinding.applicationSecret.managementTlsFingerprintSha256 !== applicationSecret.managementTlsFingerprintSha256)) {
      throw Error("WEB_FIRST_OPEN_PROVISIONING_SECRET");
    }
    const tenantExecution = await deps.prepareExecution?.(input, { arn: applicationSecret.arn, versionId: applicationSecret.versionId });
    if (deps.prepareExecution) {
      if (!tenantExecution) throw Error("WEB_FIRST_OPEN_TENANT_EXECUTION_RECEIPT_SCOPE");
      assertFirstOpenTenantExecutionReceipt(tenantExecution, environment, approval.instanceId, applicationSecret);
      if (existingBinding && canonicalJson(tenantExecution) !== canonicalJson(existingBinding.tenantExecution)) {
        throw Error("WEB_FIRST_OPEN_TENANT_EXECUTION_RECEIPT_SCOPE");
      }
    }
    const rendered = await render(applicationSecret, persistence, tenantExecution?.roleArn);
    const { FirstOpenExecutionId, ...parameters } = rendered.parameters as Record<string, string>;
    if (FirstOpenExecutionId !== approval.executionId) throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
    const stack = { templateSha256: rendered.templateSha256, parametersSha256: await sha256Hex(parameters) };
    if (existingBinding && (existingBinding.management.stack.templateSha256 !== stack.templateSha256 ||
      existingBinding.management.stack.parametersSha256 !== stack.parametersSha256)) throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
    await assertClaim(signal);
    const observed = await deps.prepareDatabase(input, passwords);
    const { database, databaseOid, owner, applicationRole, inspectorRole, ownershipMarker } = observed;
    if (database !== fence.resourceFence.identity.databaseName || ownershipMarker !== fence.resourceFence.ownershipMarker ||
      applicationRole !== fence.resourceFence.identity.roleName || new Set([owner, applicationRole, inspectorRole]).size !== 3) {
      throw Error("WEB_FIRST_OPEN_PROVISIONING_DATABASE");
    }
    const db = { host: environment.rds.host, dbInstanceIdentifier: environment.rds.identifier, database, databaseOid, owner, ownershipMarker };
    const version = "techlong/ecs-first-open-resources/v3";
    const selection = { jobId: approval.jobId, instanceId: approval.instanceId, workspaceId: approval.workspaceId, releaseId: approval.releaseId,
      reviewSha256: approval.reviewSha256, hostname: approval.hostname };
    const { writeBefore, baselineDigest, databaseSchemaVersion, dnsTarget } = approval;
    const binding: FirstOpenRdsResourceBinding = {
      version, selection, scope, settings: { writeBefore, baselineDigest, databaseSchemaVersion, dnsTarget },
      management: { fence, target: { ...db, kind: "rds", engine: "postgres", port: 5432, username: owner, isolatedEmpty: true },
        stack, baselineVersions: reviewed.baselineVersions },
      inspector: {
        stackName: firstOpenTenantStackName(environment, approval.instanceId), ingress: environment.ingress,
        route53Endpoint: FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT, mediaPublicBaseUrl: persistence.mediaPublicBaseUrl,
        tenant: { ...db, username: inspectorRole, applicationRole, dbiResourceId: environment.rds.resourceId,
          runtimeSecretArn: applicationSecret.arn },
        sampling: { cellStackId: environment.cellStackId, platformStackId: environment.platformStackId,
          apiHostname: approval.hostname, hostedZoneId: environment.hostedZoneId, cellOutputParameters: directCellOutputParameters,
          database: { kind: "instance", profile: "full_password", identifier: environment.rds.identifier, schemaVersion: databaseSchemaVersion },
          secrets: [applicationSecret, environment.controlPublicKey].map(({ arn, versionId }) => ({ arn, versionId })), persistence },
      },
      cell, control: reviewed.control, controlPublicKey: environment.controlPublicKey, applicationSecret,
      ownershipTableArn: environment.ownershipTableArn, databaseCredentialMode: "process-lease/v1",
      ...(tenantExecution && { tenantExecution }),
    };
    const passwordUrl = (role: string, password: string) => {
      const url = new URL(`postgresql://${db.host}:5432/${db.database}`);
      url.username = role;
      url.password = password;
      url.searchParams.set("sslmode", "verify-full");
      return url.href;
    };
    return {
      binding, databaseCredentials: {
        async readManagement(readSignal) { await assertClaim(readSignal); return passwordUrl(owner, passwords.management); },
        async readInspector(readSignal) { await assertClaim(readSignal); return passwordUrl(inspectorRole, passwords.inspector); },
      },
    };
  };
}
