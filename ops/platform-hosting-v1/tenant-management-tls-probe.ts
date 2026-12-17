import { MtlsSaaSControlClient, type SaaSControlTokenProvider } from "../../lib/deployments/execution/control-client.ts";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { createFirstOpenDirectControlTransport } from "./first-open-direct-control-transport.ts";
import { createFirstOpenPrivateTargetList, type FirstOpenPrivateTargetBinding } from "./first-open-private-target.ts";
import type { InspectorRead } from "./first-open-inspector-sdk.ts";

export async function verifyTenantManagementEndpoint({
  target, tenantDomain, serviceArn, fence, certificatePem, certificateFingerprintSha256,
  expectedConfigurationHash, tokenProvider, signal,
}: {
  target: FirstOpenPrivateTargetBinding; tenantDomain: string; serviceArn: string;
  fence: TenantExternalOperationFence; certificatePem: string; certificateFingerprintSha256: string;
  expectedConfigurationHash: string; tokenProvider: SaaSControlTokenProvider; signal: AbortSignal;
}, { read, request, now = Date.now }: {
  read: InspectorRead; request?: Parameters<typeof createFirstOpenDirectControlTransport>[0]["request"]; now?: () => number;
}) {
  const fail = () => { throw Error("TENANT_MANAGEMENT_TLS_AWS_MANAGEMENT_UNCONFIRMED"); };
  const identity = fence.resourceFence.identity;
  if (target.instanceId !== identity.appInstanceId || target.workspaceId !== identity.workspaceId ||
      target.productId !== identity.productId || target.cellKey !== identity.cellKey ||
      target.ownerDeploymentId !== fence.ownerDeploymentId || target.ownerDeploymentId !== fence.resourceFence.ownerDeploymentId ||
      target.operationMarker !== fence.marker || target.operationHash !== fence.operationHash ||
      !/^[a-f0-9]{64}$/.test(expectedConfigurationHash)) fail();
  const list = createFirstOpenPrivateTargetList(target, { read }, serviceArn);
  const targets = await list(signal);
  const imageRevision = target.image.split("@")[1];
  await Promise.all(targets.map(async endpoint => {
    const transport = createFirstOpenDirectControlTransport({
      hostname: target.hostname, certificatePem, certificateFingerprintSha256,
      resolve: async () => endpoint, request, now,
    });
    const client = new MtlsSaaSControlClient(transport, tokenProvider, { baseDomain: tenantDomain,
      firstOpenExecutionId: target.executionId, privateControlPort: 9443, privateFirstOpenImageDigest: imageRevision });
    const observation = await client.readConfiguration({ appInstanceId: target.instanceId, hostname: target.hostname,
      externalFence: fence, signal });
    if (!observation.ready || observation.desiredConfigurationHash !== expectedConfigurationHash ||
        observation.imageRevision !== imageRevision) fail();
  }));
  if (canonicalJson(await list(signal)) !== canonicalJson(targets)) fail();
  return targets.map(endpoint => endpoint.taskArn);
}
