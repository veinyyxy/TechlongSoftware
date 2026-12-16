import assert from "node:assert/strict";
import test from "node:test";
import type { TenantExternalOperationFence } from "../lib/deployments/execution/contracts.ts";
import { firstOpenLoopbackControl } from "./fixtures/first-open-loopback-control.ts";

test("the real tenant listener provisions a fresh singleton and reads back only committed state", {
  skip: !process.env.TEST_TENANT_BACKEND_ROOT && "Set TEST_TENANT_BACKEND_ROOT to the local tenant checkout",
}, async () => {
  const instanceId = `app_${"a".repeat(32)}`;
  const deploymentId = `dpl_${"b".repeat(32)}`;
  const executionId = `exec_${"c".repeat(32)}`;
  const stableIdentityHash = "d".repeat(64);
  const operationHash = "e".repeat(64);
  const configurationHash = "f".repeat(64);
  const fence = {
    schemaVersion: 1, intent: "provision", state: "active", epoch: 1, operationHash,
    marker: `tl_epoch_${stableIdentityHash.slice(0, 24)}_g1_e1`, ownerDeploymentId: deploymentId,
    resourceFence: { ownerDeploymentId: deploymentId, generation: 1, identity: { appInstanceId: instanceId, stableIdentityHash } },
  } as TenantExternalOperationFence;
  const hostname = "tenant.sandbox.example.com";
  const imageDigest = `sha256:${"a".repeat(64)}`;
  const tenant = await firstOpenLoopbackControl({ hostname, baseDomain: "sandbox.example.com",
    instanceId, executionId, imageDigest, platformHostname: "console.sandbox.example.com" });
  const request = { appInstanceId: instanceId, hostname, externalFence: fence, signal: AbortSignal.timeout(10_000) };
  try {
    const client = tenant.createClient();
    assert.deepEqual(await client.waitUntilHealthy(request), { ready: true,
      desiredConfigurationHash: null, imageRevision: imageDigest });
    assert.equal((await client.readConfiguration(request)).ready, false);
    const compiledPayload = { instance: { external_instance_id: instanceId, metadata: {
      configuration_hash: configurationHash, external_operation_epoch: fence.epoch,
      external_operation_intent: fence.intent, external_operation_marker: fence.marker, external_operation_hash: operationHash,
    } }, entitlements: {}, default_store: { name: "Formal tenant fixture" },
    first_owner: { username: "owner", password: "synthetic-test-password", display_name: "Owner" } };
    await client.provision({ ...request, compiledPayload, idempotencyKey: `${deploymentId}:${configurationHash}` });
    assert.deepEqual(await tenant.createClient().readConfiguration(request), { ready: true,
      desiredConfigurationHash: configurationHash, imageRevision: imageDigest });
    const wrongFence = { ...fence, operationHash: "9".repeat(64) };
    assert.equal((await client.waitUntilHealthy({ ...request, externalFence: wrongFence })).ready, false);
    assert.equal((await client.readConfiguration({ ...request, externalFence: wrongFence })).ready, false);
  } finally { await tenant.close(); }
  assert.deepEqual(tenant.formalTenantDatabaseProof, { commits: 1, rollbacks: 0, preflightPoolReads: 2,
    provisionedPoolReads: 3, instances: 1, completedOperations: 1, provisioningAuditRows: 1 });
});
