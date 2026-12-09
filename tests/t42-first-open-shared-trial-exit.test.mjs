import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  renderFirstOpenSharedInstallCandidate,
  renderFirstOpenSharedTrialExit,
  renderFirstOpenSharedTrialRetirement,
  renderFirstOpenSharedWithdrawal,
} from "../ops/aws-sandbox/first-open-shared-install-candidate.mjs";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { fixtureAccount, fixtureRegion, sharedInstallFixture } from "./fixtures/first-open-shared-install.mjs";

const proof = step => String(step).repeat(64);
const observedAt = "2026-11-28T01:30:00.000Z";
const nextAttempt = (step, digest) => ({ step, outcome: "not-attempted", readbackSha256: proof(digest) });

function observedStage(stage, step) {
  return {
    state: "confirmed", stackStatus: "UPDATE_COMPLETE", stackId: stage.stackId,
    templateSha256: stage.templateSha256, readbackSha256: proof(step),
    changeSetArn: `arn:aws:cloudformation:${fixtureRegion}:${fixtureAccount}:changeSet/fixture-${step}/11111111-2222-3333-4444-555555555555`,
  };
}

function trial() {
  const { inputs, ingress } = sharedInstallFixture({ native: "none" });
  const [platform, cell] = renderFirstOpenSharedInstallCandidate(inputs).stages;
  const actual = {
    platform: observedStage(platform, 1), cell: observedStage(cell, 2),
    resources: { albArn: ingress.albArn, dbiResourceId: `db-${"A".repeat(24)}`, readbackSha256: proof(3) },
  };
  const drained = {
    platformTemplateSha256: platform.templateSha256, cellTemplateSha256: cell.templateSha256,
    newApprovalsBlocked: true, temporaryIngressAbsent: true,
    childrenRemaining: 0, ambiguitiesRemaining: 0, inFlightOperations: 0, activeConsumers: 0,
    openDbConnections: 0, readbackSha256: proof(4), exitStartedAt: observedAt,
  };
  return { platform, cell, request: { inputs, actual, drained, observedAt, nextAttempt: nextAttempt("cellRestore", "a") } };
}

function afterCell(request) {
  const plan = renderFirstOpenSharedTrialExit(request);
  assert.equal(plan.status, "REVIEW_TRIAL_CELL_RESTORE");
  const cellRestored = observedStage(plan.stages[0], 5);
  const exportsUnused = { cellTemplateSha256: cellRestored.templateSha256,
    cellRestoreReadbackSha256: cellRestored.readbackSha256, activeImports: 0, readbackSha256: proof(6) };
  return { ...request, cellRestored, exportsUnused, nextAttempt: nextAttempt("platformDetach", "b") };
}

function afterDetach(request) {
  const plan = renderFirstOpenSharedTrialExit(request);
  assert.equal(plan.status, "REVIEW_TRIAL_PLATFORM_DETACH");
  return { ...request, platformDetached: observedStage(plan.stages[0], 7), nextAttempt: nextAttempt("platformWithdrawal", "c") };
}

function afterPlatform(request) {
  const plan = renderFirstOpenSharedTrialExit(request);
  assert.equal(plan.status, "REVIEW_TRIAL_PLATFORM_WITHDRAWAL");
  const platformWithdrawn = {
    ...observedStage(plan.stages[0], 8), albArn: request.actual.resources.albArn,
    albAbsent: true, remainingPublicIpv4: 0,
  };
  return { ...request, platformWithdrawn, nextAttempt: nextAttempt("rdsStop", "d") };
}

test("two-hour exit restores only the original Cell outputs before proposing platform withdrawal", () => {
  const { request, cell, platform } = trial();
  const parked = renderFirstOpenSharedWithdrawal({ inputs: request.inputs, actual: request.actual,
    drained: { ...request.drained, fromTemplateSha256: platform.templateSha256 } });
  assert.equal(parked.status, "REVIEW_PARKED_SHARED_ENVIRONMENT");
  assert.deepEqual(parked.stages, []);
  assert.deepEqual(parked.retain, ["shared-alb", "shared-rds-instance", "cell-bindings"]);

  const exit = renderFirstOpenSharedTrialExit(request);
  assert.equal(exit.installationAuthorized, false);
  assert.equal(exit.status, "REVIEW_TRIAL_CELL_RESTORE");
  assert.equal(exit.stages.length, 1);
  const [restore] = exit.stages;
  assert.equal(restore.side, "cell");
  assert.deepEqual(restore.template, JSON.parse(request.inputs.basis.cell));
  assert.deepEqual(restore.template.Resources, cell.template.Resources);
  assert.deepEqual(restore.differences.resources, {});
  assert.deepEqual(restore.differences.parameters, {});

  const exitedCell = afterCell(request);
  const pendingImports = renderFirstOpenSharedTrialExit({ ...exitedCell,
    exportsUnused: { ...exitedCell.exportsUnused, activeImports: 1 } });
  assert.deepEqual(pendingImports.stages, []);
  const staleImports = renderFirstOpenSharedTrialExit({ ...exitedCell,
    exportsUnused: { ...exitedCell.exportsUnused, cellRestoreReadbackSha256: proof(9) } });
  assert.deepEqual(staleImports.stages, []);
  const incompleteCell = renderFirstOpenSharedTrialExit({ ...exitedCell,
    cellRestored: { ...exitedCell.cellRestored, changeSetArn: request.actual.cell.changeSetArn } });
  assert.deepEqual(incompleteCell.stages, []);
});

test("partial trial exit leaves a never-attempted Cell at its verified Original", () => {
  const { request, platform, cell } = trial();
  const [restore] = renderFirstOpenSharedTrialExit(request).stages;
  request.actual.cell = {
    state: "confirmed-original", stackStatus: "UPDATE_COMPLETE", stackId: cell.stackId,
    originalSha256: createHash("sha256").update(request.inputs.basis.cell).digest("hex"),
    pendingChangeSets: 0, applyOutcome: "not-attempted", applyAttemptReadbackSha256: proof("e"),
    readbackSha256: proof("f"), observedAt,
  };
  request.drained.cellTemplateSha256 = restore.templateSha256;
  request.nextAttempt = nextAttempt("platformDetach", "b");
  request.exportsUnused = {
    cellTemplateSha256: restore.templateSha256, cellOriginalReadbackSha256: request.actual.cell.readbackSha256,
    platformTemplateSha256: platform.templateSha256, activeImports: 0, readbackSha256: proof(6),
    complete: true, observedAt,
    checkedExportNames: Object.values(platform.template.Outputs).flatMap(output => output.Export?.Name ?? []),
  };
  assert.equal(request.exportsUnused.checkedExportNames.length, 17);

  const detach = renderFirstOpenSharedTrialExit(request);
  assert.equal(detach.status, "REVIEW_TRIAL_PLATFORM_DETACH");
  assert.equal(detach.installationAuthorized, false);
  assert.deepEqual(detach.stages.map(stage => stage.side), ["platform"]);
  const detached = afterDetach(request);
  assert.deepEqual(renderFirstOpenSharedTrialExit(detached).stages, []);
  Object.assign(detached.platformDetached, {
    startedAt: observedAt, observedAt, exportsUnusedReadbackSha256: request.exportsUnused.readbackSha256,
  });
  const lateDetach = renderFirstOpenSharedTrialExit({ ...detached, observedAt: "2026-11-28T01:31:00.000Z",
    platformDetached: { ...detached.platformDetached, startedAt: "2026-11-28T01:30:00.001Z",
      observedAt: "2026-11-28T01:31:00.000Z" } });
  assert.equal(lateDetach.status, "STOP_TRIAL_PLATFORM_DETACH_UNCONFIRMED");
  assert.deepEqual(lateDetach.stages, []);
  const withdrawal = renderFirstOpenSharedTrialExit(detached);
  assert.equal(withdrawal.status, "REVIEW_TRIAL_PLATFORM_WITHDRAWAL");
  assert.deepEqual(withdrawal.stages.map(stage => stage.side), ["platform"]);
  const { FirstOpenPostgresDatabase } = withdrawal.stages[0].template.Resources;
  assert.deepEqual(FirstOpenPostgresDatabase, platform.template.Resources.FirstOpenPostgresDatabase);
  assert.equal(FirstOpenPostgresDatabase.Properties.DeletionProtection, true);
  assert.ok(withdrawal.providerReview.requireNoReplacements);
  const edgeReleased = afterPlatform(detached);
  assert.equal(renderFirstOpenSharedTrialExit(edgeReleased).status, "WAIT_TRIAL_RDS_READBACK");

  for (const mutate of [
    x => { x.actual.cell.applyOutcome = "unknown"; },
    x => { x.actual.cell.applyAttemptReadbackSha256 = undefined; },
    x => { x.actual.cell.stackStatus = "UPDATE_ROLLBACK_COMPLETE"; },
    x => { x.actual.cell.stackId = platform.stackId; },
    x => { x.actual.cell.originalSha256 = proof(9); },
    x => { x.actual.cell.pendingChangeSets = 1; },
    x => { x.actual.cell.changeSetArn = x.actual.platform.changeSetArn; },
    x => { x.actual.cell.observedAt = "2026-11-28T01:29:59.999Z"; },
    x => { x.cellRestored = observedStage(restore, 5); },
    x => { x.drained.cellTemplateSha256 = cell.templateSha256; },
    x => { x.drained.temporaryIngressAbsent = false; },
    x => { x.drained.activeConsumers = 1; },
    x => { x.observedAt = "2026-11-28T01:30:00.001Z"; },
    x => { x.exportsUnused.cellOriginalReadbackSha256 = proof(9); },
    x => { x.exportsUnused.platformTemplateSha256 = proof(9); },
    x => { x.exportsUnused.activeImports = 1; },
    x => { x.exportsUnused.complete = false; },
    x => { x.exportsUnused.checkedExportNames.pop(); },
    x => { x.nextAttempt.outcome = "unknown"; },
  ]) {
    const changed = structuredClone(request);
    mutate(changed);
    const blocked = renderFirstOpenSharedTrialExit(changed);
    assert.ok(!blocked.status.startsWith("REVIEW_"), blocked.status);
    assert.deepEqual(blocked.stages, []);
  }
});

test("platform withdrawal preserves the original stack and all retained private RDS dependencies", () => {
  const { request, platform } = trial();
  const exitedCell = afterCell(request);
  const detach = renderFirstOpenSharedTrialExit(exitedCell);
  assert.equal(detach.status, "REVIEW_TRIAL_PLATFORM_DETACH");
  assert.equal(detach.stages.length, 1);
  const [detachedStage] = detach.stages;
  assert.equal(detachedStage.side, "platform");
  assert.deepEqual(detachedStage.template.Resources.FirstOpenSharedAlb, platform.template.Resources.FirstOpenSharedAlb);
  for (const name of ["FirstOpenPlatformWebSecurityGroup", "FirstOpenSharedTenantSecurityGroup"]) {
    assert.deepEqual(detachedStage.template.Resources[name].Properties.SecurityGroupIngress, [], name);
    assert.deepEqual(detachedStage.template.Resources[name].Properties.SecurityGroupEgress,
      [{ FromPort: 1, ToPort: 1, IpProtocol: "tcp", CidrIp: "127.0.0.1/32" }], name);
    assert.ok(!JSON.stringify(detachedStage.template.Resources[name]).includes("FirstOpenSharedAlbSecurityGroup"), name);
    assert.equal(detachedStage.template.Resources[name].DeletionPolicy, "Retain", name);
  }
  const exitedDetach = afterDetach(exitedCell);
  const incompleteDetach = renderFirstOpenSharedTrialExit({ ...exitedDetach,
    platformDetached: { ...exitedDetach.platformDetached, stackStatus: "UPDATE_IN_PROGRESS" } });
  assert.deepEqual(incompleteDetach.stages, []);

  const exit = renderFirstOpenSharedTrialExit(exitedDetach);
  assert.equal(exit.installationAuthorized, false);
  assert.equal(exit.status, "REVIEW_TRIAL_PLATFORM_WITHDRAWAL");
  assert.equal(exit.stages.length, 1);
  assert.equal(exit.providerReview.requiresExactChangeSet, true);
  assert.equal(exit.providerReview.requireNoReplacements, true);
  const [withdrawal] = exit.stages;
  assert.equal(withdrawal.side, "platform");
  const original = JSON.parse(request.inputs.basis.platform);
  const { Resources, Parameters, Outputs } = withdrawal.template;
  assert.deepEqual(Parameters, original.Parameters);
  for (const [name, value] of Object.entries(original.Resources)) assert.deepEqual(Resources[name], value, name);
  for (const [name, value] of Object.entries(original.Outputs)) assert.deepEqual(Outputs[name], value, name);
  for (const name of ["FirstOpenPostgresDatabase", "FirstOpenPostgresSubnetGroup", "FirstOpenPostgresSecurityGroup",
    "FirstOpenPostgresParameters", "FirstOpenSharedRdsSubnetA", "FirstOpenSharedRdsSubnetB", "FirstOpenSharedRdsRouteTable",
    "FirstOpenSharedRdsSubnetRouteA", "FirstOpenSharedRdsSubnetRouteB"]) {
    assert.deepEqual(Resources[name], platform.template.Resources[name], name);
    assert.equal(withdrawal.differences.resources[name], undefined, name);
    assert.ok(exit.providerReview.protectedResources.includes(name), name);
  }
  assert.equal(Resources.FirstOpenPostgresDatabase.Properties.DeletionProtection, true);
  assert.equal(Resources.FirstOpenPostgresDatabase.Properties.KmsKeyId, request.inputs.databases.kmsKeyArn);
  for (const name of ["FirstOpenSharedAlb", "FirstOpenSharedHttpsListener", "FirstOpenSharedControlListener",
    "FirstOpenSharedWebTargetGroup", "FirstOpenSharedWebListenerRule", "FirstOpenSharedApplicationSubnetA",
    "FirstOpenSharedApplicationSubnetB", "FirstOpenSharedApplicationRouteTable", "FirstOpenSharedApplicationInternetRoute",
    "FirstOpenSharedS3Gateway", "FirstOpenSharedDynamoDbGateway"]) {
    assert.equal(withdrawal.differences.resources[name], "Remove", name);
  }
  for (const [name, resource] of Object.entries(Resources)) {
    if (Object.hasOwn(original.Resources, name)) continue;
    assert.ok(!JSON.stringify(resource).includes("FirstOpenSharedAlbSecurityGroup"), name);
    assert.ok(!["AWS::EC2::SecurityGroupEgress", "AWS::EC2::SecurityGroupIngress"].includes(resource.Type), name);
  }
});

test("two-hour exit requires confirmed trial scope, drain, physical identities and a live time window", () => {
  for (const change of [
    x => { x.actual.platform.state = "unknown"; },
    x => { x.actual.platform.templateSha256 = proof(9); },
    x => { x.actual.cell.stackStatus = "UPDATE_IN_PROGRESS"; },
    x => { x.actual.resources.albArn = x.actual.resources.albArn.replace("techlong-sandbox-shared-v1", "some-existing-alb"); },
    x => { x.actual.resources.dbiResourceId = "unbound-db"; },
    x => { x.drained.cellTemplateSha256 = proof(9); },
    x => { x.drained.temporaryIngressAbsent = false; },
    x => { x.drained.newApprovalsBlocked = false; },
    x => { x.drained.childrenRemaining = 1; },
    x => { x.drained.ambiguitiesRemaining = 1; },
    x => { x.drained.inFlightOperations = 1; },
    x => { x.drained.activeConsumers = 1; },
    x => { x.drained.openDbConnections = 1; },
    x => { x.drained.exitStartedAt = "2026-11-27T23:59:59.999Z"; },
    x => { x.observedAt = "2026-11-28T01:30:00.001Z"; x.drained.exitStartedAt = x.observedAt; },
  ]) {
    const { request } = trial();
    change(request);
    const blocked = renderFirstOpenSharedTrialExit(request);
    assert.equal(blocked.installationAuthorized, false);
    assert.deepEqual(blocked.stages, []);
    assert.ok(!blocked.status.startsWith("REVIEW_"), blocked.status);
  }
  const { request } = trial();
  for (const outOfWindow of ["2026-11-27T23:59:59.999Z", "2026-11-28T02:00:00.000Z", "2026-11-28T20:30:00.000Z"]) {
    const blocked = renderFirstOpenSharedTrialExit({ ...request, observedAt: outOfWindow,
      drained: { ...request.drained, exitStartedAt: outOfWindow } });
    assert.equal(blocked.status, "STOP_TRIAL_WINDOW_CLOSED", outOfWindow);
    assert.equal(blocked.installationAuthorized, false);
    assert.deepEqual(blocked.stages, []);
  }
  const lateRestore = renderFirstOpenSharedTrialExit({ ...request, observedAt: "2026-11-28T01:30:00.001Z" });
  assert.equal(lateRestore.status, "STOP_TRIAL_EXIT_RESERVE_EXHAUSTED");
  assert.deepEqual(lateRestore.stages, []);
  const native = sharedInstallFixture();
  const webStage = renderFirstOpenSharedInstallCandidate(native.inputs).stages[2];
  const nativeReview = renderFirstOpenSharedTrialExit({ ...request, inputs: native.inputs,
    actual: { ...request.actual, platform: observedStage(webStage, 1) } });
  assert.deepEqual(nativeReview.stages, []);
  assert.ok(!nativeReview.status.startsWith("REVIEW_"), nativeReview.status);
});

test("a later receipt without its prerequisite never re-proposes an earlier change", () => {
  const { request } = trial();
  for (const nextAttempt of [undefined, { ...request.nextAttempt, outcome: "unknown" }]) {
    const blocked = renderFirstOpenSharedTrialExit({ ...request, nextAttempt });
    assert.equal(blocked.status, "WAIT_TRIAL_MUTATION_READBACK");
    assert.deepEqual(blocked.stages, []);
  }
  const exited = afterPlatform(afterDetach(afterCell(request)));
  for (const missing of ["cellRestored", "exportsUnused", "platformDetached"]) {
    const blocked = renderFirstOpenSharedTrialExit({ ...exited, [missing]: undefined });
    assert.equal(blocked.status, "STOP_TRIAL_RECEIPT_CHAIN", missing);
    assert.deepEqual(blocked.stages, [], missing);
  }
});

test("only the actual stopped trial RDS completes exit after confirmed ALB and IPv4 release", () => {
  const { request } = trial();
  const edgeReleased = { ...afterPlatform(afterDetach(afterCell(request))), observedAt: "2026-11-28T01:49:00.000Z" };
  const readback = { dbInstanceIdentifier: FIRST_OPEN_SHARED_RDS_INSTANCE_ID,
    dbiResourceId: request.actual.resources.dbiResourceId, status: "available",
    platformWithdrawalReadbackSha256: edgeReleased.platformWithdrawn.readbackSha256, readbackSha256: proof(9),
    observedAt: "2026-11-28T01:41:00.000Z" };
  for (const change of [
    x => { x.platformWithdrawn.changeSetArn = request.actual.platform.changeSetArn; },
    x => { x.platformWithdrawn.templateSha256 = proof(9); },
    x => { x.platformWithdrawn.albArn = x.platformWithdrawn.albArn.replace("1111111111111111", "2222222222222222"); },
    x => { x.platformWithdrawn.albAbsent = false; },
    x => { x.platformWithdrawn.remainingPublicIpv4 = 1; },
  ]) {
    const changed = structuredClone(edgeReleased);
    change(changed);
    const blocked = renderFirstOpenSharedTrialExit({ ...changed, rdsReadback: readback });
    assert.deepEqual(blocked.stages, []);
    assert.notEqual(blocked.status, "REVIEW_TRIAL_RDS_STOP");
  }

  const awaitingReadback = renderFirstOpenSharedTrialExit(edgeReleased);
  assert.equal(awaitingReadback.status, "WAIT_TRIAL_RDS_READBACK");
  assert.deepEqual(awaitingReadback.stages, []);
  const stop = renderFirstOpenSharedTrialExit({ ...edgeReleased, rdsReadback: readback });
  assert.equal(stop.status, "REVIEW_TRIAL_RDS_STOP");
  assert.equal(stop.installationAuthorized, false);
  assert.deepEqual(stop.stages, []);
  assert.equal(stop.rds.action, "rds:StopDBInstance");
  assert.equal(stop.rds.dbInstanceArn, `arn:aws:rds:${fixtureRegion}:${fixtureAccount}:db:${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}`);
  const uncertainStop = { ...edgeReleased, nextAttempt: { ...edgeReleased.nextAttempt, outcome: "unknown" } };
  const noRetry = renderFirstOpenSharedTrialExit({ ...uncertainStop, rdsReadback: readback });
  assert.equal(noRetry.status, "WAIT_TRIAL_MUTATION_READBACK");
  assert.deepEqual(noRetry.stages, []);
  assert.equal(noRetry.rds?.action, undefined);
  for (const partial of [
    { status: "stopping" },
    { status: "stopped", dbInstanceIdentifier: "some-existing-db" },
    { status: "stopped", dbiResourceId: `db-${"B".repeat(24)}` },
    { status: "stopped", platformWithdrawalReadbackSha256: proof(1) },
    { status: "stopped", observedAt: "2026-11-28T01:29:59.999Z" },
    { status: "stopped", observedAt: "2026-11-28T01:49:00.001Z" },
  ]) {
    const blocked = renderFirstOpenSharedTrialExit({ ...edgeReleased, rdsReadback: { ...readback, ...partial } });
    assert.deepEqual(blocked.stages, []);
    assert.notEqual(blocked.status, "TRIAL_STOP_READBACK_COMPLETE");
    assert.notEqual(blocked.status, "REVIEW_TRIAL_RDS_STOP");
  }
  const complete = renderFirstOpenSharedTrialExit({ ...uncertainStop, rdsReadback: { ...readback, status: "stopped",
    observedAt: "2026-11-28T01:47:00.000Z", automaticRestartTime: "2026-12-05T01:59:00.000Z" } });
  assert.equal(complete.status, "TRIAL_STOP_READBACK_COMPLETE");
  assert.equal(complete.installationAuthorized, false);
  assert.deepEqual(complete.stages, []);
  assert.equal(complete.durableRetentionDeadline, "2026-11-29T01:47:00.000Z");
});

function directRetirement() {
  const { request, platform, cell } = trial();
  const at = minute => `2026-11-28T00:${minute}:00.000Z`;
  const identity = { dbInstanceIdentifier: FIRST_OPEN_SHARED_RDS_INSTANCE_ID, dbiResourceId: request.actual.resources.dbiResourceId,
    dbInstanceArn: `arn:aws:rds:${fixtureRegion}:${fixtureAccount}:db:${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}` };
  request.actual.resources.rdsOwnership = { ...identity, logicalId: "FirstOpenPostgresDatabase", ownerStackId: platform.stackId,
    installChangeSetArn: request.actual.platform.changeSetArn, installReadbackSha256: request.actual.platform.readbackSha256,
    createdByTrial: true, nameAbsentBeforeTrial: true, readbackSha256: proof("a") };
  request.cloudShellWithdrawn = { environmentAbsent: true, eniAbsent: true, targetIngressAbsent: true, sourceGroupAbsent: true,
    dbArn: identity.dbInstanceArn, dbiResourceId: identity.dbiResourceId, withdrawalSha256: proof("b"), observedAt: at(21) };
  Object.assign(request.drained, { exitStartedAt: at(20), observedAt: at(22), cloudShellWithdrawalSha256: proof("b") });
  const attempt = (step, after, minute) => ({ ...nextAttempt(step, "c"), afterReadbackSha256: after.readbackSha256,
    observedAt: at(minute) });
  const mutation = (item, step, after, start, end) => ({ ...observedStage(item, step), afterReadbackSha256: after.readbackSha256,
    startedAt: at(start), observedAt: at(end) });
  const availability = (after, protection, mark, minute) => ({ ...identity, status: "available", syntheticOnly: true,
    activeConsumers: 0, openDbConnections: 0, deletionProtection: protection, ownershipReadbackSha256: proof("a"),
    afterReadbackSha256: after.readbackSha256, readbackSha256: proof(mark), observedAt: at(minute) });
  const zeroImports = (receipt, restoredHash, link) => ({ cellTemplateSha256: restoredHash, [link]: receipt.readbackSha256,
    platformTemplateSha256: platform.templateSha256, activeImports: 0, readbackSha256: proof(6), complete: true, observedAt: at(26),
    checkedExportNames: Object.values(platform.template.Outputs).flatMap(output => output.Export?.Name ?? []) });
  request.observedAt = at(22);
  request.nextAttempt = attempt("cellRestore", request.drained, 22);
  return { request, platform, cell, at, identity, attempt, mutation, availability, zeroImports };
}

test("direct retirement only disarms and deletes the proven disposable RDS and requires its independent typed absence", () => {
  const { request, platform, at, identity, attempt, mutation, availability, zeroImports } = directRetirement();
  const review = renderFirstOpenSharedTrialRetirement;
  const cell = review(request);
  assert.equal(cell.status, "REVIEW_TRIAL_CELL_RESTORE");
  assert.equal(cell.stages[0].side, "cell");
  request.cellRestored = mutation(cell.stages[0], 5, request.drained, 23, 25);
  request.exportsUnused = zeroImports(request.cellRestored, cell.stages[0].templateSha256, "cellRestoreReadbackSha256");
  request.rdsAvailable = availability(request.exportsUnused, true, "d", 27);
  request.nextAttempt = attempt("platformDetachDisarm", request.rdsAvailable, 27);
  request.observedAt = at(27);

  for (const change of [
    x => { x.drained.exitStartedAt = at(21); },
    x => { x.cloudShellWithdrawn.eniAbsent = false; },
    x => { x.cloudShellWithdrawn.sourceGroupAbsent = false; },
    x => { x.rdsAvailable.status = "stopped"; },
    x => { x.rdsAvailable.syntheticOnly = false; },
    x => { x.rdsAvailable.openDbConnections = 1; },
    x => { x.rdsAvailable.dbiResourceId = `db-${"B".repeat(24)}`; },
    x => { x.actual.resources.rdsOwnership.nameAbsentBeforeTrial = false; },
    x => { x.actual.resources.rdsOwnership.installChangeSetArn = x.actual.cell.changeSetArn; },
    x => { x.cellRestored.afterReadbackSha256 = proof("f"); },
    x => { x.exportsUnused.checkedExportNames.pop(); },
    x => { x.nextAttempt.outcome = "unknown"; },
    x => { x.nextAttempt.afterReadbackSha256 = proof("f"); },
  ]) {
    const blocked = structuredClone(request);
    change(blocked);
    assert.deepEqual(review(blocked).stages, []);
  }

  const detach = review(request);
  assert.equal(detach.status, "REVIEW_TRIAL_PLATFORM_DETACH_DISARM");
  assert.equal(detach.installationAuthorized, false);
  assert.equal(detach.providerReview.requireNoReplacements, true);
  const preparedResource = detach.stages[0].template.Resources.FirstOpenPostgresDatabase;
  const before = platform.template.Resources.FirstOpenPostgresDatabase;
  assert.deepEqual(preparedResource, { ...before, DeletionPolicy: "Delete",
    Properties: { ...before.Properties, DeletionProtection: false, DeleteAutomatedBackups: true } });
  assert.equal(preparedResource.UpdateReplacePolicy, "Retain");
  request.platformDetached = mutation(detach.stages[0], 7, request.rdsAvailable, 28, 33);
  request.observedAt = at(33);
  assert.equal(review(request).status, "WAIT_TRIAL_RDS_DISARM_READBACK");
  request.rdsDisarmed = availability(request.platformDetached, false, "e", 34);
  request.nextAttempt = attempt("platformRetirement", request.rdsDisarmed, 34);
  request.observedAt = at(34);
  const deletion = review(request);
  assert.equal(deletion.status, "REVIEW_TRIAL_DIRECT_RETIREMENT");
  const template = deletion.stages[0].template;
  assert.equal(Object.hasOwn(template.Resources, "FirstOpenPostgresDatabase"), false);
  assert.equal(Object.hasOwn(template.Resources, "FirstOpenSharedAlb"), false);
  assert.deepEqual(template.Outputs, JSON.parse(request.inputs.basis.platform).Outputs);
  for (const name of deletion.providerReview.protectedResources) assert.deepEqual(template.Resources[name], platform.template.Resources[name]);
  assert.equal(review({ ...request, observedAt: "2026-11-28T00:50:00.001Z" }).status, "STOP_TRIAL_EXIT_RESERVE_EXHAUSTED");

  const privateTemplate = Object.keys(template.Resources).filter(name => name.startsWith("FirstOpen"));
  assert.equal(privateTemplate.length, 10);
  const prefix = { "AWS::EC2::SecurityGroup": "sg", "AWS::EC2::Subnet": "subnet", "AWS::EC2::RouteTable": "rtb",
    "AWS::EC2::SubnetRouteTableAssociation": "rtbassoc" };
  const residualOwnership = { ...identity, stackId: platform.stackId, platformTemplateSha256: request.platformDetached.templateSha256,
    installChangeSetArn: request.actual.platform.changeSetArn, installReadbackSha256: request.actual.platform.readbackSha256,
    afterReadbackSha256: request.rdsDisarmed.readbackSha256, readbackSha256: proof("9"), observedAt: at(35),
    rows: privateTemplate.map((logicalId, index) => {
      const { Type: type } = template.Resources[logicalId];
      return { logicalId, type, physicalId: prefix[type] ? `${prefix[type]}-${String(index).padStart(8, "0")}` : `trialGroup${index}`,
        ownerStackId: platform.stackId, createdByTrial: true, otherConsumers: 0 };
    }) };
  const armedRequest = { ...request, residualOwnership, nextAttempt: attempt("platformRetirement", residualOwnership, 35), observedAt: at(35) };
  const armed = review(armedRequest);
  assert.equal(armed.status, "REVIEW_TRIAL_DIRECT_RETIREMENT");
  assert.deepEqual(armed.providerReview.permittedDeletionPolicyUpdates, privateTemplate);
  for (const name of privateTemplate) assert.deepEqual(armed.stages[0].template.Resources[name], { ...template.Resources[name], DeletionPolicy: "Delete" });
  for (const change of [
    x => { x.residualOwnership.rows[0].createdByTrial = false; },
    x => { x.residualOwnership.rows[0].physicalId = "wrong-identity"; },
    x => { x.residualOwnership.rows[0].otherConsumers = 1; },
    x => { x.residualOwnership.installChangeSetArn = x.platformDetached.changeSetArn; },
    x => { x.residualOwnership.dbiResourceId = `db-${"B".repeat(24)}`; },
    x => { x.residualOwnership.rows[0].logicalId = "EcsCluster"; },
  ]) {
    const blocked = structuredClone(armedRequest);
    change(blocked);
    assert.equal(review(blocked).status, "STOP_TRIAL_PRIVATE_OWNERSHIP_UNCONFIRMED");
  }

  request.platformWithdrawn = { ...mutation(deletion.stages[0], 8, request.rdsDisarmed, 50, 54),
    albArn: request.actual.resources.albArn, albAbsent: true, remainingPublicIpv4: 0, cloudShellAbsent: true,
    cloudShellWithdrawalSha256: request.cloudShellWithdrawn.withdrawalSha256 };
  request.observedAt = at(54);
  assert.equal(review(request).status, "WAIT_TRIAL_RDS_ABSENCE_READBACK");
  request.rdsReadback = { ...identity, status: "absent", operation: "DescribeDBInstances", errorCode: "DBInstanceNotFound",
    platformWithdrawalReadbackSha256: request.platformWithdrawn.readbackSha256, ownershipReadbackSha256: proof("a"),
    readbackSha256: proof("f"), observedAt: at(55) };
  request.observedAt = at(55);
  const result = review(request);
  assert.equal(result.status, "TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE");
  assert.equal(result.installationAuthorized, false);
  assert.deepEqual(result.rds, { ...identity, status: "absent", readbackSha256: proof("f"), ownershipReadbackSha256: proof("a") });
  assert.equal(result.durableRetentionDeadline, "2026-11-29T00:55:00.000Z");
  for (const change of [
    x => { x.platformWithdrawn.startedAt = "2026-11-28T00:50:00.001Z"; },
    x => { x.platformWithdrawn.albAbsent = false; },
    x => { x.platformWithdrawn.remainingPublicIpv4 = 1; },
    x => { x.platformWithdrawn.cloudShellAbsent = false; },
    x => { x.rdsReadback.status = "stopped"; },
    x => { x.rdsReadback.status = "deleting"; },
    x => { x.rdsReadback.errorCode = "AccessDenied"; },
    x => { x.rdsReadback.observedAt = at(53); },
    x => { x.observedAt = "2026-11-28T02:00:00.000Z"; },
  ]) {
    const blocked = structuredClone(request);
    change(blocked);
    assert.notEqual(review(blocked).status, result.status);
  }
});

test("direct retirement skips a proven never-attempted Cell and binds all exact exports before any disarm", () => {
  const { request, cell, at, attempt, zeroImports, availability } = directRetirement();
  const restore = renderFirstOpenSharedTrialRetirement(request).stages[0];
  request.actual.cell = {
    state: "confirmed-original", stackStatus: "UPDATE_COMPLETE", stackId: cell.stackId,
    originalSha256: createHash("sha256").update(request.inputs.basis.cell).digest("hex"),
    pendingChangeSets: 0, applyOutcome: "not-attempted", applyAttemptReadbackSha256: proof(2), readbackSha256: proof(5), observedAt: at(23),
  };
  request.drained.cellTemplateSha256 = restore.templateSha256;
  request.exportsUnused = zeroImports(request.actual.cell, restore.templateSha256, "cellOriginalReadbackSha256");
  request.rdsAvailable = availability(request.exportsUnused, true, "d", 27);
  request.nextAttempt = attempt("platformDetachDisarm", request.rdsAvailable, 27);
  request.observedAt = at(27);
  const plan = renderFirstOpenSharedTrialRetirement(request);
  assert.equal(plan.status, "REVIEW_TRIAL_PLATFORM_DETACH_DISARM");
  assert.deepEqual(plan.stages.map(item => item.side), ["platform"]);
  assert.deepEqual(renderFirstOpenSharedTrialRetirement({ ...request, actual: { ...request.actual,
    cell: { ...request.actual.cell, applyOutcome: "unknown" } } }).stages, []);
});
