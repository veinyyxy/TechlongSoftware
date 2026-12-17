import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { awsSandboxTenantStackName } from "../../lib/deployments/cloudformation/tenant-stack.ts";
import { SELECT_FIRST_ONBOARDING, isPendingFirstOnboardingAttempt, loadFirstOnboardingReview, type FirstOnboardingReviewRow } from "../../lib/deployments/first-onboarding.ts";
import type { AwsEcsCellDeploymentPlan } from "../../lib/deployments/types.ts";
import type { DeploymentExecutionBinding } from "../../lib/deployments/execution/contracts.ts";
import type { FirstOpenDispatchSelection } from "../../lib/deployments/execution/ecs-first-open-dispatch.ts";
import { readEcsFirstOpenRelease } from "../../lib/deployments/execution/ecs-first-open-runtime.ts";
import { tenantExternalOperationHash } from "../../lib/deployments/execution/external-ownership-coordinator.ts";
import { FIRST_OPEN_BASELINE_OBJECTS } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { bindSharedTenantMediaAccess } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import { sharedTenantObjectPrefix } from "../../lib/deployments/execution/first-open-shared-media.mjs";
import { FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT, FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT,
  FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT, isFirstOpenDirectIngress, isFirstOpenSharedIngress } from "../../lib/deployments/execution/first-open-tenant-network.ts";
import { FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE, isFirstOpenSharedRdsEndpoint,
  sharedRdsTenantNames } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { deriveTenantOwnershipMarker, deriveTenantResourceIdentityFromPlan } from "../../lib/deployments/execution/tenant-database.ts";
import { createFirstOpenInspectorSdk, isFirstOpenRoute53Endpoint } from "./first-open-inspector-sdk.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "./first-open-https-scope.ts";
import { bindFirstOpenRdsCell, directCellOutputParameters, sharedCellOutputParameters } from "./first-open-rds-cell.ts";
import { createFirstOpenPrivateTarget } from "./first-open-private-target.ts";
import { createFirstOpenPrivateSecretReader, createFirstOpenRdsControl, verifyFirstOpenDirectApplicationSecret } from "./first-open-rds-control.ts";
import { createFirstOpenRdsInspector } from "./first-open-rds-inspector.ts";
import { createFirstOpenRdsAdmissionObservation, createFirstOpenRdsManagement } from "./first-open-rds-management.ts";
import { createFirstOpenRdsOwnership, createFirstOpenRdsRepository, FIRST_OPEN_RDS_AUTHORITY_TABLE_ARN } from "./first-open-rds-ownership.ts";
import { FIRST_OPEN_RESOURCE_BINDING_ENV, FIRST_OPEN_RESOURCE_BINDING_SHA_ENV,
  readFirstOpenRdsResourceBinding, type FirstOpenResourceSecretPin, type FirstOpenTenantExecutionReceipt } from "./first-open-resources-binding.ts";
import { FIRST_OPEN_TASK_ACCOUNT, FIRST_OPEN_TASK_REGION, FIRST_OPEN_TASK_ROLE, isFirstOpenRuntimeSession } from "./first-open-task-identity.ts";
import { firstOpenTenantStackName, readFirstOpenEnvironment } from "./first-open-environment.ts";
import type { FirstOpenTaskResourceFactory } from "./first-open-task-runtime.ts";
import { tenantRdsApplicationConfiguration } from "./first-open-tenant-postgres.mjs";
import { readBoundRdsCa } from "./rds-ca.mjs";
import { verifyFirstOpenTenantExecutionRole } from "./first-open-tenant-media.ts";
import { observeFirstOpenCleanupPermissions } from "./first-open-cleanup-permissions.ts";

type FactoryInput = Parameters<FirstOpenTaskResourceFactory>[0];
type Env = Readonly<Record<string, string | undefined>>;

const sha = /^[a-f0-9]{64}$/;
const shape = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const missing = () => Error("ECS_FIRST_OPEN_RESOURCE_BINDING");
const mandatoryCellOutputs = { ClusterName: "ClusterName", HttpsListenerArn: "HttpsListenerArn",
  [FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT]: FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT,
  [FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT]: FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT, SubnetIds: FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT };
const optionalCellOutputs = ["VpcId", "TaskSecurityGroupId"];
const readEnvironmentBinding = `SELECT environment_id AS "environmentId", worker_role_arn AS "workerRoleArn",
  cloudformation_role_arn AS "cloudFormationRoleArn", tenant_stack_parameters::jsonb AS "tenantStackParameters", status
  FROM deployment_environment_bindings WHERE environment_id = $1 AND status = 'active'`;
function validSecret(value: FirstOpenResourceSecretPin, secretPrefix: string) {
  return typeof value?.arn === "string" && value.arn.startsWith(secretPrefix) &&
    /^[A-Za-z0-9/_.+=@-]+-[a-zA-Z0-9]{6}$/.test(value.arn.slice(secretPrefix.length)) && /^[A-Za-z0-9-]{32,64}$/.test(value.versionId);
}
function secretField(raw: string, key: string) {
  try {
    const document: unknown = JSON.parse(raw);
    if (shape(document) && typeof document[key] === "string") return document[key];
  } catch { /* keep secret content out of parse errors */ }
  throw Error("ECS_FIRST_OPEN_PINNED_SECRET_UNVERIFIED");
}

async function readPinnedSecret(pin: FirstOpenResourceSecretPin, identity: FactoryInput["identity"], signal: AbortSignal, shared = false, region = FIRST_OPEN_TASK_REGION) {
  // The caller selects one reviewed resource and exact version.
  try {
    const read = createFirstOpenPrivateSecretReader(identity, shared ? "official" : "private", region);
    const response = await read(new GetSecretValueCommand({ SecretId: pin.arn, VersionId: pin.versionId }), signal);
    signal.throwIfAborted();
    if (response.ARN !== pin.arn || response.VersionId !== pin.versionId || typeof response.SecretString !== "string" ||
      Buffer.byteLength(response.SecretString) > 65_536 || response.SecretBinary !== undefined) throw missing();
    return response.SecretString;
  } catch {
    throw Error("ECS_FIRST_OPEN_PINNED_SECRET_UNVERIFIED");
  }
}

type ResourceAdapters = {
  now?: () => number;
  openInspectorCloud?: typeof createFirstOpenInspectorSdk;
  readSecret?: typeof readPinnedSecret;
  management?: typeof createFirstOpenRdsManagement;
  inspector?: typeof createFirstOpenRdsInspector;
  controlIo?: Parameters<typeof createFirstOpenRdsControl>[1];
  admissionClients?: Parameters<typeof createFirstOpenRdsAdmissionObservation>[0]["clients"];
  dynamo?: Parameters<typeof createFirstOpenRdsOwnership>[0]["dynamo"];
  readExecutionRole?: typeof verifyFirstOpenTenantExecutionRole;
  tenantExecutionRoleBoundaryArn?: string;
};

/** A newly read role must match the immutable receipt, including its physical ID. */
export async function readBoundFirstOpenTenantExecutionRole(receipt: FirstOpenTenantExecutionReceipt,
  input: Omit<Parameters<typeof verifyFirstOpenTenantExecutionRole>[0], "applicationSecret" | "boundaryArn">,
  readExecutionRole = verifyFirstOpenTenantExecutionRole) {
  const observed = await readExecutionRole({ ...input, applicationSecret: receipt.applicationSecret, boundaryArn: receipt.boundaryProof.arn });
  if (!same(observed, receipt)) {
    throw Object.assign(Error("ECS_FIRST_OPEN_INSPECTOR_TENANT_EXECUTION_ROLE_READBACK"), { retryable: false });
  }
  return observed.roleArn;
}

/** Compare the reviewed non-secret document with the approval after the runtime
 * has checked its dispatch ACK against the attested task and revision. */
export function createFirstOpenRdsResourceFactory(env: Env, {
  now = Date.now, openInspectorCloud = createFirstOpenInspectorSdk, readSecret = readPinnedSecret,
  management = createFirstOpenRdsManagement,
  inspector = createFirstOpenRdsInspector, controlIo, admissionClients, dynamo,
  readExecutionRole = verifyFirstOpenTenantExecutionRole, tenantExecutionRoleBoundaryArn,
}: ResourceAdapters = {}, transport?: "web_child"): FirstOpenTaskResourceFactory | undefined {
  const legacyPin = transport === undefined ? readFirstOpenRdsResourceBinding(env) : undefined;
  if (transport === undefined && !legacyPin) return undefined;
  const environment = transport === "web_child" ? readFirstOpenEnvironment(env) : undefined;
  const { account = FIRST_OPEN_TASK_ACCOUNT, region = FIRST_OPEN_TASK_REGION } = environment ?? {};
  const secretPrefix = `arn:aws:secretsmanager:${region}:${account}:secret:`;
  const readCa = environment ? async () => readBoundRdsCa(env, region) : undefined;
  const factory: FirstOpenTaskResourceFactory = async ({
    approval, identity, readDb, repositorySql, maxWriteBefore, signal, claimed, databaseCredentials, provisionPorts, assertClaim,
  }) => {
    signal.throwIfAborted();
    if (identity.roleArn !== (environment?.webRoleArn ?? FIRST_OPEN_TASK_ROLE)) throw missing();
    if (claimed) {
      const { writeBefore, baselineDigest: _baseline, databaseSchemaVersion: _schema, dnsTarget: _dns, ...claimedApproval } = claimed.approval;
      if (!environment || !same(approval, claimedApproval) || claimed.job.id !== approval.jobId ||
        !Number.isSafeInteger(claimed.job.attempt) || claimed.job.attempt < 1 || claimed.job.attempt > 20 ||
        claimed.job.attempt !== claimed.job.maxAttempts || claimed.job.leaseExpiresAt !== writeBefore) throw missing();
    }
    const expectedSelection: FirstOpenDispatchSelection = { jobId: approval.jobId, instanceId: approval.instanceId,
      workspaceId: approval.workspaceId, releaseId: approval.releaseId, reviewSha256: approval.reviewSha256, hostname: approval.hostname };
    let pin = legacyPin;
    if (environment) {
      const stored = await readDb.prepare(`SELECT resource_binding AS "resourceBinding", resource_binding_sha256 AS "resourceBindingSha256"
        FROM public.deployment_first_open_resource_bindings WHERE execution_id = $1 AND environment_id = $2`)
        .bind(approval.executionId, environment.environmentId).first<{ resourceBinding: unknown; resourceBindingSha256: string }>();
      signal.throwIfAborted();
      if (!stored) throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_MISSING");
      if (!shape(stored.resourceBinding) || !sha.test(stored.resourceBindingSha256) ||
        await sha256Hex(stored.resourceBinding) !== stored.resourceBindingSha256) throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_SCOPE");
      pin = readFirstOpenRdsResourceBinding({
        [FIRST_OPEN_RESOURCE_BINDING_ENV]: canonicalJson(stored.resourceBinding),
        [FIRST_OPEN_RESOURCE_BINDING_SHA_ENV]: stored.resourceBindingSha256,
      }, environment);
    }
    if (!pin) throw missing();
    const { selection, settings, scope, inspector: inspected, applicationSecret, controlPublicKey, tenantExecution } = pin;
    const { fence, target, managementSecret } = pin.management;
    const { tenant, sampling, ingress, mediaPublicBaseUrl } = inspected;
    const processCredentials = pin.databaseCredentialMode === "process-lease/v1";
    const secretPins = [applicationSecret, controlPublicKey, pin.control.credentials, ...(processCredentials ? [] :
      [managementSecret!, inspected.readSecret!])];
    if (processCredentials !== Boolean(databaseCredentials) || processCredentials !== Boolean(provisionPorts) ||
      processCredentials && !claimed || Boolean(tenantExecution) !== Boolean(tenantExecutionRoleBoundaryArn) ||
      tenantExecution && (!assertClaim || !environment || tenantExecution.boundaryProof.arn !== tenantExecutionRoleBoundaryArn)) throw missing();
    const { providerVariable, bucketVariable } = sampling.persistence;
    const shared = pin.version === "techlong/ecs-first-open-resources/v3";
    const direct = isFirstOpenDirectIngress(ingress);
    if (environment && (!direct || !same(ingress, environment.ingress) || !same(controlPublicKey, environment.controlPublicKey) ||
      !sha.test(applicationSecret.managementTlsFingerprintSha256 ?? "") || scope.artifactRef !== environment.tenantImage ||
      tenant.dbiResourceId !== environment.rds.resourceId || sampling.cellStackId !== environment.cellStackId ||
      sampling.hostedZoneId !== environment.hostedZoneId)) throw missing();
    const sharedMedia = await bindSharedTenantMediaAccess(sampling.persistence, selection.instanceId, environment);
    if (sharedMedia && !shared) throw missing();
    const expectedOutputs = direct ? directCellOutputParameters : shared ? sharedCellOutputParameters : mandatoryCellOutputs;
    if (shared && (!environment || !isFirstOpenSharedIngress(ingress) || !isFirstOpenSharedRdsEndpoint(target.host, environment.rds.identifier, region) ||
      target.host !== env.TECHLONG_SAAS_CONTROL_RDS_HOST || env.TECHLONG_SAAS_CONTROL_RDS_DATABASE !== FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE ||
      target.host !== environment.rds.host || target.dbInstanceIdentifier !== environment.rds.identifier)) throw missing();
    if (!same(selection, expectedSelection) || scope.appInstanceId !== selection.instanceId ||
      scope.environmentId !== (environment?.environmentId ?? "env_aws_sandbox_ca_central_1") ||
      !Number.isSafeInteger(settings.writeBefore) || settings.writeBefore > maxWriteBefore || settings.writeBefore <= now() ||
      settings.baselineDigest !== FIRST_OPEN_BASELINE_OBJECTS.archive.sha256 || !/^[A-Za-z0-9._-]{1,100}$/.test(settings.databaseSchemaVersion) ||
      (shared ? inspected.route53Endpoint !== FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT : !isFirstOpenRoute53Endpoint(inspected.route53Endpoint)) ||
      inspected.stackName !== (environment ? firstOpenTenantStackName(environment, selection.instanceId) : awsSandboxTenantStackName(selection.instanceId)) ||
      sampling.apiHostname !== selection.hostname ||
      providerVariable !== "IMAGE_STORAGE_PROVIDER" || bucketVariable !== "IMAGE_S3_BUCKET" ||
      !/^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(mediaPublicBaseUrl) ||
      !secretPins.every(secret => validSecret(secret, secretPrefix)) ||
      !environment && !controlPublicKey.arn.startsWith(secretPrefix + "techlong/sandbox/") ||
      (controlPublicKey.jsonKey !== undefined && !/^[A-Za-z0-9_.-]{1,128}$/.test(controlPublicKey.jsonKey)) ||
      new Set(secretPins.map(secret => secret.arn)).size !== secretPins.length ||
      tenant.runtimeSecretArn !== applicationSecret.arn || sampling.database.kind !== "instance" || sampling.database.profile !== "full_password" ||
      sampling.database.identifier !== target.dbInstanceIdentifier || sampling.database.schemaVersion !== settings.databaseSchemaVersion ||
      !(environment ? sampling.platformStackId === environment.platformStackId :
        /^arn:aws:cloudformation:ca-central-1:402010193138:stack\/techlong-sandbox-platform-hosting-v1\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sampling.platformStackId)) ||
      !Object.entries(expectedOutputs).every(([key, value]) => sampling.cellOutputParameters[key] === value) ||
      Object.entries(sampling.cellOutputParameters).some(([key, value]) =>
        !Object.hasOwn(expectedOutputs, key) && (shared || key !== value || !optionalCellOutputs.includes(key))) ||
      sampling.secrets.length !== 2 ||
      ![applicationSecret, controlPublicKey].every(p => sampling.secrets.filter(s => s.arn === p.arn && s.versionId === p.versionId).length === 1) ||
      !["database", "host", "dbInstanceIdentifier", "owner", "databaseOid", "ownershipMarker"].every(key =>
        tenant[key as keyof typeof tenant] === target[key as keyof typeof target]) ||
      new Set([tenant.owner, tenant.username, tenant.applicationRole]).size !== 3 ||
      pin.ownershipTableArn !== (environment?.ownershipTableArn ?? FIRST_OPEN_RDS_AUTHORITY_TABLE_ARN) ||
      !sha.test(pin.control.configurationSchemaSha256)) throw missing();

    const row = claimed?.row ?? await readDb.prepare(SELECT_FIRST_ONBOARDING).bind(selection.jobId).first<FirstOnboardingReviewRow>();
    if (!row || row.job.id !== selection.jobId || !isPendingFirstOnboardingAttempt(row.job, Boolean(claimed)) ||
      claimed && (claimed.job.attempt !== row.job.attempts + 1 || claimed.job.maxAttempts !== row.job.maxAttempts)) {
      throw Error("ECS_FIRST_OPEN_RESOURCE_REVIEW_CHANGED");
    }
    const release = claimed?.release ?? await readEcsFirstOpenRelease(readDb, selection.releaseId);
    const review = claimed?.review ?? (row && release && await loadFirstOnboardingReview(selection.jobId, {
      databaseProfile: "full_password", environment, readOne: async () => row, readRelease: async id => id === release.id ? release : null,
    }));
    if (!row || !release || !review || review.reviewSha256 !== selection.reviewSha256 || row.appInstanceId !== selection.instanceId ||
      row.workspaceId !== selection.workspaceId || row.environmentId !== scope.environmentId || row.accountId !== account ||
      row.deployment.id !== scope.deploymentId || row.deployment.planHash !== scope.planHash ||
      row.deployment.configurationHash !== scope.configurationHash || row.deployment.artifactRef !== scope.artifactRef ||
      `${row.slug}.${environment?.tenantDomain ?? "sandbox.techlong.cloud"}` !== selection.hostname || Number(row.subscriptionEnd) <= settings.writeBefore) {
      throw Error("ECS_FIRST_OPEN_RESOURCE_REVIEW_CHANGED");
    }
    const { productId, environmentId } = review.payload.scope;
    const plan = row.desiredPlan as AwsEcsCellDeploymentPlan;
    const tenantIdentity = await deriveTenantResourceIdentityFromPlan({ appInstanceId: selection.instanceId, workspaceId: selection.workspaceId,
      productId, environmentId, cellKey: plan.cellKey }, plan.resources.tenant.database, environment?.environmentKey);
    if (!same(fence.resourceFence.identity, tenantIdentity) || fence.resourceFence.ownershipMarker !== deriveTenantOwnershipMarker(tenantIdentity, 1) ||
      fence.ownerDeploymentId !== scope.deploymentId || fence.resourceFence.ownerDeploymentId !== scope.deploymentId ||
      fence.operationHash !== await tenantExternalOperationHash("provision", fence.resourceFence, { ...row.deployment, artifactRef: scope.artifactRef }) ||
      tenant.applicationRole !== tenantIdentity.roleName) {
      throw Error("ECS_FIRST_OPEN_RESOURCE_FENCE_CHANGED");
    }
    if (shared) {
      const names = sharedRdsTenantNames(tenantIdentity.stableIdentityHash);
      if (target.database !== names.database || target.owner !== names.managementRole || target.username !== names.managementRole ||
        tenant.username !== names.inspectorRole || tenant.applicationRole !== names.applicationRole || target.ownershipMarker !== names.ownershipMarker) {
        throw Error("ECS_FIRST_OPEN_RESOURCE_FENCE_CHANGED");
      }
    }
    const readTenantExecutionRole = tenantExecution ? (signal: AbortSignal) => readBoundFirstOpenTenantExecutionRole(tenantExecution,
      { environment: environment!, identity, fence, signal, assertClaim: assertClaim!, writeBefore: settings.writeBefore }, readExecutionRole) : undefined;
    const reader = inspector({ approval: { ...approval, ...settings }, scope: { productId, environmentId }, release, identity, now, environment, readCa,
      async material(signal) {
        const tenantExecutionRoleArn = await readTenantExecutionRole?.(signal);
        const databaseUrl = databaseCredentials ? await databaseCredentials.readInspector(signal) :
          secretField(await readSecret(inspected.readSecret!, identity, signal, shared, region), "database_url");
        return { ...inspected, trustStoreArn: pin.cell.trustStoreArn,
          ...(tenantExecutionRoleArn && { tenantExecutionRoleArn }),
          ...(shared ? { publicSubnetIds: pin.cell.publicSubnetIds } : { privateSubnetIds: pin.cell.privateSubnetIds }), tenant: { ...tenant, databaseUrl } };
      },
    });
    const repository = provisionPorts?.dependencies.repository ??
      createFirstOpenRdsRepository(repositorySql, { scope, approval, fence, writeBefore: settings.writeBefore, now, environment });
    const managed = management({ identity, scope: { ...pin.management, writeBefore: settings.writeBefore, applicationSecretRef: applicationSecret.arn },
      assertActive: (f, signal) => epoch.assertActive(f, signal), now, sharedAlb: shared, readCa, environment,
      ...(readTenantExecutionRole && { readExecutionRole: readTenantExecutionRole }),
      ...(databaseCredentials && { readDatabaseUrl: signal => databaseCredentials.readManagement(signal) }),
      ...(shared && { firstOpenExecutionId: approval.executionId }) });
    const epoch = provisionPorts?.ownership ?? createFirstOpenRdsOwnership({ identity, scope, approval, fence, repository, tableArn: pin.ownershipTableArn,
      describeTenantStack: (name, options) => managed.aws.describeTenantStack(name, options), writeBefore: settings.writeBefore, now, environment, dynamo });
    const applicationDatabase = tenantRdsApplicationConfiguration({ target: { ...target, username: tenant.applicationRole }, environment,
      runtimeSecretArn: applicationSecret.arn, versionId: applicationSecret.versionId });
    const cloud = openInspectorCloud(identity.credentials, inspected.route53Endpoint, shared ? "official" : "private", region);
    const privateTarget = direct ? createFirstOpenPrivateTarget({ account, region, vpcId: ingress.vpcId,
      clusterArn: ingress.clusterArn, subnetIds: pin.cell.publicSubnetIds!, securityGroupId: ingress.tenantSecurityGroupId,
      stackName: inspected.stackName, instanceId: selection.instanceId, workspaceId: selection.workspaceId, productId,
      cellKey: tenantIdentity.cellKey, ownerDeploymentId: fence.ownerDeploymentId, operationMarker: fence.marker,
      operationHash: fence.operationHash, executionId: approval.executionId, hostname: selection.hostname,
      image: scope.artifactRef, applicationSecret, ...(tenantExecution && { executionRoleArn: tenantExecution.roleArn }) },
    { read: cloud.read, assertActive: (signal) => epoch.assertActive(fence, signal) }) : undefined;
    const controlPorts = createFirstOpenRdsControl({ identity, fence, hostname: selection.hostname, albDnsName: ingress.dnsName, sharedAlb: shared,
      ...(shared && { firstOpenExecutionId: approval.executionId }), privateTarget,
      templateVersionId: row.templateVersionId, configurationHash: scope.configurationHash, configurationSchemaSha256: pin.control.configurationSchemaSha256,
      artifactRef: scope.artifactRef, writeBefore: settings.writeBefore, readDb, assertActive: epoch.assertActive,
      credentials: pin.control.credentials, applicationSecret, now, environment }, controlIo);

    const cell = await bindFirstOpenRdsCell({ pin: pin.cell, cellStackId: sampling.cellStackId, platformStackId: sampling.platformStackId,
      cellOutputParameters: sampling.cellOutputParameters, ingress, tenant, scope,
      ...(sharedMedia && { media: { bucket: sharedMedia.bucket, publicBaseUrl: mediaPublicBaseUrl } }),
      writeBefore: settings.writeBefore, now, read: cloud.read, environment, tenantHostname: selection.hostname,
      ...(environment && pin.cell.cleanup.mode === "failed-only/v1" && { observeCleanupPermissions: (signal: AbortSignal) =>
        observeFirstOpenCleanupPermissions({ environment, identity, scope, fence, executionId: approval.executionId,
          reviewSha256: approval.reviewSha256, basisSha256: pin.cell.cleanup.permissionsEvidenceSha256,
          writeBefore: settings.writeBefore, now, signal }, cloud.read) }) });
    const binding = await readDb.prepare(readEnvironmentBinding).bind(scope.environmentId).first<DeploymentExecutionBinding>();
    await cell.checkBinding(binding);
    if (binding?.tenantStackParameters.ControlPublicKeyValueFrom !== controlPublicKey.arn ||
      binding.tenantStackParameters.ControlIssuer !== (environment ? `https://${environment.platformHost}` : "https://techlong.cloud")) {
      throw Error("ECS_FIRST_OPEN_RESOURCE_CONTROL_KEY_CHANGED");
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, settings.writeBefore - now()))]);
    const caller = await cloud.caller(bounded);
    if (caller.Account !== account || !isFirstOpenRuntimeSession(caller.Arn, identity.roleArn, 64, environment)) {
      throw Error("ECS_FIRST_OPEN_RESOURCE_ROLE_UNVERIFIED");
    }
    await cell.observeSecurity(binding, bounded);
    const publicMaterial = await readSecret(controlPublicKey, identity, bounded, shared, region);
    const publicKey = controlPublicKey.jsonKey ? secretField(publicMaterial, controlPublicKey.jsonKey) : publicMaterial;
    if (await sha256Hex(publicKey) !== pin.control.credentials.signingPublicKeySha256) {
      throw Error("ECS_FIRST_OPEN_RESOURCE_CONTROL_KEY_CHANGED");
    }
    if (environment) {
      await readCa!();
      const raw = await readSecret(applicationSecret, identity, bounded, shared, region);
      const { databaseUrl } = verifyFirstOpenDirectApplicationSecret(raw, applicationSecret, selection.hostname,
        { now: now(), through: settings.writeBefore });
      applicationDatabase.validateDatabaseUrl(databaseUrl);
    }
    bounded.throwIfAborted();
    const disabled = () => { throw Error("ECS_FIRST_OPEN_OPERATION_DISABLED"); };
    return { settings, reader, management: {
      config: { workerEnabled: false, applyEnabled: false, confirmation: "", environmentKey: environment?.environmentKey ?? "aws-sandbox-ca-central-1",
        expectedAccountId: account, expectedRegion: region, workerRoleArn: identity.roleArn, leaseDurationMs: 60_000, pollIntervalMs: 5_000 },
      databaseProfile: "full_password", rdsApplicationSecret: applicationSecret, rdsControlPublicKey: controlPublicKey,
      ...(shared ? { rdsPublicSubnetIds: pin.cell.publicSubnetIds } : { rdsPrivateSubnetIds: pin.cell.privateSubnetIds }), rdsIngress: ingress,
      rdsPersistence: { ...sampling.persistence, providerVariable, bucketVariable, mediaPublicBaseUrl },
      ...(tenantExecution && { rdsExecutionRoleArn: tenantExecution.roleArn }),
      cleanupReadiness: cell.cleanupReadiness,
      dependencies: { ...controlPorts, repository, now, applyRuntimeReady: false,
        async awsFactory(request) {
          if (request.region !== region || request.workerRoleArn !== identity.roleArn) throw Error("ECS_FIRST_OPEN_RESOURCE_ROLE_UNVERIFIED");
          return managed.aws;
        },
        tenantDatabase: {
          async ensureTenantDatabase(input) {
            await epoch.assertActive(input.externalFence, input.signal);
            const databaseUrl = secretField(await readSecret(applicationSecret, identity, input.signal, shared, region), "database_url");
            applicationDatabase.validateDatabaseUrl(databaseUrl);
            return managed.tenantDatabase.ensureTenantDatabase(input);
          },
          migrateTenantDatabase: input => managed.tenantDatabase.migrateTenantDatabase(input),
        },
        tenantExternalOperationCoordinator: epoch.coordinator,
        sharedCellSecurityPreflight: cell.sharedCellSecurityPreflight, cleanupScheduler: { confirmSchedule: disabled },
      },
    } };
  };
  if (environment) factory.bindAdmission = async ({ environment: expected, identity, readDb, repositorySql,
    signal, maxWriteBefore, approval, order, fence, reviewed }) => {
    const { writeBefore } = order.approval;
    const { scope } = order.review.payload;
    if (!same(expected, environment) || identity.roleArn !== environment.webRoleArn ||
      writeBefore > maxWriteBefore || writeBefore <= now()) throw missing();
    const params = { scope: { deploymentId: scope.deploymentId, appInstanceId: scope.appInstanceId, environmentId: scope.environmentId,
      planHash: scope.planHash, configurationHash: scope.configurationHash, artifactRef: environment.tenantImage },
      approval, fence, writeBefore, now, environment, attempt: order.job.attempt };
    const cloud = openInspectorCloud(identity.credentials, FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT, "official", environment.region);
    const cell = await bindFirstOpenRdsCell({ pin: reviewed.cell, scope: params.scope, cellStackId: environment.cellStackId,
      platformStackId: environment.platformStackId, ingress: environment.ingress,
      tenant: { dbInstanceIdentifier: environment.rds.identifier, dbiResourceId: environment.rds.resourceId,
        host: environment.rds.host, database: fence.resourceFence.identity.databaseName },
      cellOutputParameters: directCellOutputParameters, writeBefore, now, read: cloud.read,
      media: { bucket: reviewed.persistence.bucket, publicBaseUrl: reviewed.persistence.mediaPublicBaseUrl },
      environment, tenantHostname: approval.hostname });
    if (reviewed.persistence.bucket !== environment.mediaBucket ||
      reviewed.persistence.keyPrefix !== sharedTenantObjectPrefix(approval.instanceId) ||
      reviewed.persistence.providerVariable !== "IMAGE_STORAGE_PROVIDER" || reviewed.persistence.bucketVariable !== "IMAGE_S3_BUCKET") throw missing();
    if (reviewed.persistence.mediaAccess) await bindSharedTenantMediaAccess(reviewed.persistence, approval.instanceId, environment);
    const bound = await readDb.prepare(readEnvironmentBinding).bind(environment.environmentId).first<DeploymentExecutionBinding>();
    await cell.checkBinding(bound);
    if (!same(bound, reviewed.context.binding)) throw missing();
    const publicPin = environment.controlPublicKey;
    const raw = await readSecret(publicPin, identity, signal, true, environment.region);
    const publicKey = publicPin.jsonKey ? secretField(raw, publicPin.jsonKey) : raw;
    if (await sha256Hex(publicKey) !== reviewed.control.credentials.signingPublicKeySha256) throw missing();
    signal.throwIfAborted();
    const repository = createFirstOpenRdsRepository(repositorySql, params);
    const aws = createFirstOpenRdsAdmissionObservation({ identity, environment,
      stackName: firstOpenTenantStackName(environment, approval.instanceId), writeBefore, now, clients: admissionClients });
    const ownership = createFirstOpenRdsOwnership({ ...params, identity, repository, tableArn: environment.ownershipTableArn,
      describeTenantStack: aws.describeTenantStack, dynamo });
    return { ownership, dependencies: { repository, aws, now, sharedCellSecurityPreflight: cell.sharedCellSecurityPreflight,
      tenantExternalOperationCoordinator: ownership.coordinator } };
  };
  return factory;
}
