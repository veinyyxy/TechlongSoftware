import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { tenantExternalOperationHash } from "../../lib/deployments/execution/external-ownership-coordinator.ts";
import { FIRST_OPEN_BASELINE_OBJECTS } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { deriveTenantOwnershipMarker, deriveTenantResourceIdentityFromPlan } from "../../lib/deployments/execution/tenant-database.ts";
import type { AwsEcsCellDeploymentPlan } from "../../lib/deployments/types.ts";
import { readEcsFirstOpenRelease } from "../../lib/deployments/execution/ecs-first-open-runtime.ts";
import type { FirstOpenClaimedOrder } from "../../lib/deployments/execution/ecs-first-open.ts";
import { createFirstOpenResourceBindingStore } from "./first-open-resource-binding-store.ts";
import type { FirstOpenRdsResourceBinding } from "./first-open-resources-binding.ts";
import type { FirstOpenTaskAdmissionFactory, FirstOpenTaskResourceFactory } from "./first-open-task-runtime.ts";
import type { FirstOpenProvisionPorts } from "./first-open-task-runtime.ts";
import type { FirstOpenReviewedInputs } from "./first-open-tenant-materializer.ts";
import type { FirstOnboardingResourceAdmission } from "../../lib/deployments/execution/worker.ts";
import type { assumeFirstOpenOrderSession } from "./first-open-order-session.ts";

type AdmissionInput = Parameters<FirstOpenTaskAdmissionFactory>[0];

/** Providers must bind their exact destination before any operation. The guard
 * independently checks the current claim before each protected write. */
export type ClaimedFirstOpenMaterializer = (input: AdmissionInput & {
  order: FirstOpenClaimedOrder;
  fence: TenantExternalOperationFence;
  existingBinding: FirstOpenRdsResourceBinding | null;
  assertClaim(signal: AbortSignal): Promise<void>;
  admitProvisioning(reviewed: FirstOpenReviewedInputs): Promise<void>;
}) => Promise<{
  binding: FirstOpenRdsResourceBinding;
  databaseCredentials?: Parameters<FirstOpenTaskResourceFactory>[0]["databaseCredentials"];
}>;

async function deriveProvisionFence(input: AdmissionInput, order: FirstOpenClaimedOrder): Promise<TenantExternalOperationFence> {
  const { scope } = order.review.payload;
  const plan = order.row.desiredPlan as AwsEcsCellDeploymentPlan;
  if (scope.environmentId !== input.environment.environmentId || scope.accountId !== input.environment.account ||
    scope.artifactRef !== input.environment.tenantImage || plan.cellKey !== input.environment.cellKey ||
    plan.resources.tenant.database.isolation !== "tenant_database") {
    throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
  }
  const identity = await deriveTenantResourceIdentityFromPlan({
    appInstanceId: scope.appInstanceId, workspaceId: scope.workspaceId, productId: scope.productId,
    environmentId: scope.environmentId, cellKey: plan.cellKey,
  }, plan.resources.tenant.database, input.environment.environmentKey);
  const resourceFence = { schemaVersion: 1 as const, identity, generation: 1,
    ownerDeploymentId: scope.deploymentId, ownershipMarker: deriveTenantOwnershipMarker(identity, 1) };
  return { schemaVersion: 1, resourceFence, ownerDeploymentId: scope.deploymentId, intent: "provision", state: "active", epoch: 1,
    marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1`,
    operationHash: await tenantExternalOperationHash("provision", resourceFence, { ...order.row.deployment, artifactRef: scope.artifactRef }) };
}

/** Assemble the resource ports only from a durable readback, even when the
 * current child created the resources. */
export function createFirstOpenClaimedResourceAdmission({ materialize, bindResources, scopeOrderIdentity }: {
  materialize: ClaimedFirstOpenMaterializer;
  bindResources: FirstOpenTaskResourceFactory;
  scopeOrderIdentity?: typeof assumeFirstOpenOrderSession;
}): FirstOpenTaskAdmissionFactory {
  return async input => {
    const { approval, child, environment, maxWriteBefore, readDb, repositorySql, signal } = input;
    const release = await readEcsFirstOpenRelease(readDb, approval.releaseId);
    const versions = release?.compatibility.schemaVersions;
    if (!release || release.status !== "ecr_verified" || release.component !== "tenant_api" ||
      `${release.image.repository}@${release.image.manifestDigest}` !== environment.tenantImage ||
      versions?.length !== 1 || !/^[A-Za-z0-9._-]{1,100}$/.test(versions[0])) {
      throw Error("WEB_FIRST_OPEN_PROVISIONING_RELEASE");
    }
    const settings = Object.freeze({ writeBefore: maxWriteBefore, baselineDigest: FIRST_OPEN_BASELINE_OBJECTS.archive.sha256,
      databaseSchemaVersion: versions[0], dnsTarget: `dualstack.${environment.ingress.dnsName}` });
    const store = createFirstOpenResourceBindingStore({ repositorySql, readDb });
    signal.throwIfAborted();
    return {
      settings,
      async prepareClaimed(order, bounded, admit) {
        if (canonicalJson(order.approval) !== canonicalJson({ ...approval, ...settings }) ||
          canonicalJson(order.release) !== canonicalJson(release)) throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
        const fence = await deriveProvisionFence(input, order);
        const claim = { environment, approval: order.approval, job: order.job, child };
        const verifyClaim = (scopeSignal: AbortSignal) => store.assertClaim({ ...claim, signal: scopeSignal });
        let provisionPorts: FirstOpenProvisionPorts | undefined;
        let admitted: FirstOnboardingResourceAdmission | undefined;
        const assertClaim = async (scopeSignal: AbortSignal) => {
          if (!admitted || !provisionPorts) throw Error("FIRST_ONBOARDING_ADMISSION_REQUIRED");
          await verifyClaim(scopeSignal);
          await admitted.assertCurrent(scopeSignal);
          await provisionPorts.ownership.assertActive(fence, scopeSignal);
        };
        await verifyClaim(bounded);
        const workingInput = scopeOrderIdentity ? { ...input, identity: await scopeOrderIdentity({ environment,
          identity: input.identity, fence, executionId: approval.executionId, writeBefore: settings.writeBefore, signal: bounded }) } : input;
        if (scopeOrderIdentity) await verifyClaim(bounded);
        const existingBinding = await store.read(approval.executionId, environment, bounded);
        if (existingBinding && (existingBinding.databaseCredentialMode !== "process-lease/v1" ||
          canonicalJson(existingBinding.management.fence) !== canonicalJson(fence) ||
          canonicalJson(existingBinding.settings) !== canonicalJson(settings))) throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
        const { binding, databaseCredentials } = await materialize({
          ...workingInput, order, fence, existingBinding, assertClaim, signal: bounded,
          async admitProvisioning(reviewed) {
            if (!bindResources.bindAdmission || provisionPorts) throw Error("FIRST_ONBOARDING_ADMISSION_REQUIRED");
            await verifyClaim(bounded);
            provisionPorts = await bindResources.bindAdmission({ ...workingInput, signal: bounded, order, fence, reviewed });
            admitted = await admit(provisionPorts.dependencies);
            await assertClaim(bounded);
          },
        });
        await assertClaim(bounded);
        if (canonicalJson(binding.management.fence) !== canonicalJson(fence) || canonicalJson(binding.settings) !== canonicalJson(settings) ||
          !databaseCredentials || binding.databaseCredentialMode !== "process-lease/v1" ||
          existingBinding && canonicalJson(binding) !== canonicalJson(existingBinding)) throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
        if (!existingBinding) await store.persist({ ...claim, binding, signal: bounded });
        await assertClaim(bounded);
        return bindResources({ ...workingInput, claimed: order, databaseCredentials, provisionPorts, assertClaim, signal: bounded });
      },
    };
  };
}
