import assert from "node:assert/strict";
import test from "node:test";
import { firstOpenTestEnvironment } from "./fixtures/first-open-environment.mjs";
import { sha256Hex } from "../lib/deployments/execution/hash.ts";
import { deriveTenantResourceIdentityFromPlan, deriveTenantRuntimeSecretName } from "../lib/deployments/execution/tenant-database.ts";
import { sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { firstOpenTenantExecutionBoundaryPolicy, prepareFirstOpenTenantExecutionRole,
  prepareFirstOpenTenantMedia, renderFirstOpenTenantExecutionOverlap, renderFirstOpenTenantExecutionRole,
  verifyFirstOpenTenantExecutionRole } from "../ops/platform-hosting-v1/first-open-tenant-media.ts";
import { firstOpenRolePorts } from "./fixtures/first-open-role-ports.mjs";
import { assumeFirstOpenOrderSession, firstOpenOrderTagNames } from "../ops/platform-hosting-v1/first-open-order-session.ts";
import { renderFirstOpenTenantExecutionIamSupplement, renderPermanentFirstOpenIamCandidate } from "../ops/aws-sandbox/first-open-web-iam-candidate.mjs";

const environments = [firstOpenTestEnvironment("111122223333", "ca-central-1", "first", "one.example.net"),
  firstOpenTestEnvironment("444455556666", "eu-west-1", "second", "two.example.net")];
const time = 1_800_000_000_000;

async function fixture(environment, index = 1, fault, injection = false) {
  const ownership = { appInstanceId: `app_${String(index).repeat(24)}`, workspaceId: `wsp_${String(index).repeat(24)}`,
    productId: "prd_fixture", environmentId: environment.environmentId, cellKey: environment.cellKey };
  const names = sharedRdsTenantNames(await sha256Hex(ownership));
  const identity = await deriveTenantResourceIdentityFromPlan(ownership,
    { databaseName: names.database, roleName: names.applicationRole }, environment.environmentKey);
  const resourceFence = { schemaVersion: 1, identity, generation: 1, ownerDeploymentId: `dep_${String(index).repeat(24)}`,
    ownershipMarker: names.ownershipMarker };
  const fence = { schemaVersion: 1, resourceFence, epoch: 1, intent: "provision", state: "active",
    ownerDeploymentId: resourceFence.ownerDeploymentId, operationHash: String(index).repeat(64),
    marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1` };
  const boundaryArn = `arn:aws:iam::${environment.account}:policy/${environment.environmentKey}-boundary`;
  const applicationSecret = { arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${deriveTenantRuntimeSecretName(resourceFence)}-ABCDEF`,
    versionId: "a".repeat(32) };
  let claimed = true;
  const input = { environment, fence, identity: { roleArn: environment.webRoleArn }, boundaryArn, applicationSecret, writeBefore: time + 3_600_000,
    signal: new AbortController().signal, assertClaim: async () => { if (!claimed) throw Error("expired claim"); } };
  return { input, ...firstOpenRolePorts(input, { injection, fault, now: () => time }), revoke: () => { claimed = false; } };
}

test("fresh orders create role-only scoped stacks and independently read actual role evidence in two regions", async () => {
  for (const environment of environments) {
    const work = await Promise.all([1, 2, 3].map(index => fixture(environment, index)));
    const output = await Promise.all(work.map(async f => prepareFirstOpenTenantMedia(f.input, f.deps)));
    assert.equal(new Set(output.map(value => value.stackId)).size, 3);
    assert.equal(new Set(output.map(value => value.roleArn)).size, 3);
    for (const f of work) {
      const recovered = await prepareFirstOpenTenantMedia(f.input, f.deps);
      assert.equal(recovered.roleId, f.roleId);
      assert.equal(f.writes(), 1);
      assert.deepEqual(Object.keys(f.plan.template.Resources), ["TenantMediaRole"]);
      assert.equal(f.plan.template.Resources.TenantMediaRole.Properties.PermissionsBoundary, f.input.boundaryArn);
    }
  }
});

test("mismatched live media is rejected, expired claims stop, and unknown create replies never retry writes", async () => {
  const environment = environments[0];
  const mismatch = await fixture(environment, 1, "foreign-policy");
  await assert.rejects(prepareFirstOpenTenantMedia(mismatch.input, mismatch.deps), /ROLE_READBACK_SCOPE/);
  assert.equal(mismatch.writes(), 1); // One create, and no use of the wrong role.
  const boundary = await fixture(environment, 2, "boundary");
  await assert.rejects(prepareFirstOpenTenantMedia(boundary.input, boundary.deps), /BOUNDARY_SCOPE/);
  assert.equal(boundary.writes(), 0);
  const expired = await fixture(environment, 3);
  expired.revoke();
  await assert.rejects(prepareFirstOpenTenantMedia(expired.input, expired.deps), /expired claim/);
  assert.equal(expired.writes(), 0);
  const lost = await fixture(environment, 4, "lost");
  await assert.rejects(prepareFirstOpenTenantMedia(lost.input, lost.deps), /CREATE_UNCONFIRMED/);
  assert.equal(lost.writes(), 1);
  await prepareFirstOpenTenantMedia(lost.input, lost.deps);
  assert.equal(lost.writes(), 1); // Explicit verification attempt reads the existing stack.
});

test("order sessions and generated IAM scope tenant resources without granting Web IAM mutation", async () => {
  const f = await fixture(environments[0]);
  const { environment, identity, fence, boundaryArn, signal, writeBefore } = f.input;
  const executionId = `exec_${"A".toLowerCase().repeat(32)}`;
  const scoped = await assumeFirstOpenOrderSession({ environment, identity, fence, signal, writeBefore, executionId }, { now: () => time,
    client: { async send({ input }) {
      assert.equal(input.RoleArn, environment.webRoleArn);
      assert.equal(input.RoleSessionName, executionId);
      const tags = Object.fromEntries(input.Tags.map(({ Key, Value }) => [Key, Value]));
      assert.equal(tags[firstOpenOrderTagNames.instance], fence.resourceFence.identity.appInstanceId);
      assert.equal(tags[firstOpenOrderTagNames.mediaRole], f.plan.roleName);
      assert.equal(tags[firstOpenOrderTagNames.environment], environment.environmentId);
      return { AssumedRoleUser: { Arn: `arn:aws:sts::${environment.account}:assumed-role/${environment.webRoleArn.split("/").at(-1)}/${executionId}` },
        Credentials: { AccessKeyId: "ASIA" + "F".repeat(16), SecretAccessKey: "X".repeat(40), SessionToken: "Y".repeat(24), Expiration: new Date(writeBefore) } };
    } } });
  assert.equal(scoped.roleArn, identity.roleArn);
  assert.equal((await scoped.credentials()).expiration.getTime(), writeBefore);
  const pin = name => ({ arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${name}-ABCDEF`,
    versionId: "f".repeat(32) });
  const candidate = renderPermanentFirstOpenIamCandidate({ environment, roles: { webExecution: `arn:aws:iam::${environment.account}:role/WebExecution` },
    installation: { mediaRoleBoundaryArn: boundaryArn, baselineVersions: { archive: "v1", manifest: "v2" }, control: { credentials: pin("signer") },
      bootstrapLogin: pin("bootstrap"), bootstrapSeed: pin("seed"), tenantPayment: { mode: "tenant-authorized" } } });
  assert.equal(candidate.installationAuthorized, false);
  const statements = candidate.sharedWebTask.policyDocument.Statement;
  assert.ok(statements.every(({ Action }) => ![Action].flat().some(action => /iam:(?:Create|Delete|Tag|Put|Attach)/.test(action))));
  const [cleanupSimulation, ...additionalSimulations] = statements.filter(row => [row.Action].flat().includes("iam:SimulatePrincipalPolicy"));
  assert.equal(additionalSimulations.length, 0);
  assert.equal(cleanupSimulation.Resource, environment.cleanupCallerArn);
  assert.deepEqual(cleanupSimulation.Condition, { StringEquals: { "aws:PrincipalTag/FirstOpenEnvironmentId": environment.environmentId },
    Null: { "aws:PrincipalTag/FirstOpenAppInstanceId": "false" } });
  assert.match(statements.find(row => row.Sid === "ReadOnlyOrderRuntimeSecret").Resource, /\$\{aws:PrincipalTag\/FirstOpenRuntimeSecretName\}/);
  assert.match(statements.find(row => row.Sid === "ReadAuthorizedWorkspacePayment").Resource, /\$\{aws:PrincipalTag\/FirstOpenWorkspaceId\}/);
  assert.equal(statements.find(row => row.Sid === "ReadAuthorizedWorkspacePayment").Condition.StringEquals["secretsmanager:VersionStage"], "AWSCURRENT");
  assert.equal(candidate.tenantCloudFormation.policySupplement.Statement[0].Condition.StringEquals["iam:PermissionsBoundary"], boundaryArn);
  assert.equal(candidate.tenantExecution.requiresTenantScopedRuntimeInjection, true);
  assert.equal(candidate.tenantExecution.policyDocument.Statement.filter(row => row.Action === "secretsmanager:GetSecretValue").length, 1);
});

test("tenant execution candidate reads only the verified runtime Secret version and rejects another tenant's pin", async () => {
  for (const environment of environments) {
    const [first, second] = await Promise.all([fixture(environment, 1), fixture(environment, 2)]);
    const boundaryArn = `arn:aws:iam::${environment.account}:policy/tenant-execution-boundary`;
    const pinFor = f => ({ arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${deriveTenantRuntimeSecretName(f.input.fence.resourceFence)}-ABCDEF`,
      versionId: "a".repeat(32) });
    const pin = pinFor(first);
    const role = renderFirstOpenTenantExecutionRole(environment, first.input.fence, boundaryArn, pin);
    const read = role.resource.Properties.Policies[0].PolicyDocument.Statement.find(row => row.Resource === pin.arn);
    assert.deepEqual(read.Condition.StringEquals, { "aws:RequestedRegion": environment.region, "secretsmanager:VersionId": pin.versionId });
    assert.equal(role.resource.Properties.PermissionsBoundary, boundaryArn);
    assert.notEqual(role.roleArn, environment.tenantExecutionRoleArn);
    assert.throws(() => renderFirstOpenTenantExecutionRole(environment, first.input.fence, boundaryArn, pinFor(second)), /EXECUTION_SECRET_SCOPE/);
    assert.throws(() => renderFirstOpenTenantExecutionRole(environment, first.input.fence, boundaryArn, { ...pin, versionId: "AWSCURRENT" }), /EXECUTION_SECRET_SCOPE/);
    assert.match(firstOpenTenantExecutionBoundaryPolicy(environment).Statement.at(-1).Resource,
      /\$\{aws:PrincipalTag\/FirstOpenRuntimeSecretName\}-\?{6}$/);
  }
});

test("execution roles use an independently observed Secret version and an exact execution-role stack", async () => {
  for (const environment of environments) {
    const f = await fixture(environment, 1, undefined, true);
    await assert.rejects(verifyFirstOpenTenantExecutionRole(f.input, f.deps), /EXECUTION_ROLE_NOT_FOUND/);
    assert.equal(f.writes(), 0);
    const result = await prepareFirstOpenTenantExecutionRole(f.input, f.deps);
    assert.equal(result.roleArn, f.plan.roleArn);
    assert.equal(result.roleId, f.roleId);
    assert.equal(result.boundaryProof.arn, f.input.boundaryArn);
    assert.match(result.stackId, /\/[^/]*exec-[a-f0-9]{16}\//);
    assert.deepEqual(await verifyFirstOpenTenantExecutionRole(f.input, f.deps), result);
    assert.equal(f.writes(), 1);
    const stale = await fixture(environment, 2, "version", true);
    await assert.rejects(prepareFirstOpenTenantExecutionRole(stale.input, stale.deps), /EXECUTION_SECRET_READBACK/);
    assert.equal(stale.writes(), 0);
  }
});

test("execution rotation overlap and its IAM supplement use the two exact versions, role and stack namespace", async () => {
  const { input } = await fixture(environments[0], 1, undefined, true);
  const { environment, fence, applicationSecret, boundaryArn } = input;
  const candidate = { ...applicationSecret, versionId: "b".repeat(32) };
  const overlap = renderFirstOpenTenantExecutionOverlap(environment, fence, boundaryArn, applicationSecret, candidate);
  assert.deepEqual(overlap.policy.Statement.at(-1).Condition.StringEquals["secretsmanager:VersionId"],
    [applicationSecret.versionId, candidate.versionId]);
  assert.equal(overlap.policy.Statement.at(-1).Resource, applicationSecret.arn);
  assert.throws(() => renderFirstOpenTenantExecutionOverlap(environment, fence, boundaryArn, applicationSecret,
    { ...candidate, arn: candidate.arn.replace(/ABCDEF$/, "UVWXYZ") }), /EXECUTION_SECRET_SCOPE/);
  assert.equal(renderFirstOpenTenantExecutionRole(environment, fence, boundaryArn, applicationSecret).policy.Statement.at(-1)
    .Condition.StringEquals["secretsmanager:VersionId"], applicationSecret.versionId);
  const candidateIam = renderFirstOpenTenantExecutionIamSupplement(environment, boundaryArn);
  assert.equal(candidateIam.installationAuthorized, false);
  assert.match(candidateIam.webTask.policySupplement.Statement[0].Resource, /aws:PrincipalTag\/FirstOpenInjectionStack/);
  assert.equal(candidateIam.cloudFormation.policySupplement.Statement[0].Condition.StringEquals["iam:PermissionsBoundary"], boundaryArn);
  assert.equal(candidateIam.webTask.policySupplement.Statement.some(row => row.Action === "iam:CreateRole"), false);
});
