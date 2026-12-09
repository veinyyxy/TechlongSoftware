import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import {
  renderFirstOpenSharedCloudShellCandidate as render,
  verifyFirstOpenSharedCloudShellNeverStarted,
  verifyFirstOpenSharedCloudShellPartialWithdrawal,
  verifyFirstOpenSharedCloudShellWithdrawal,
} from "../ops/aws-sandbox/first-open-shared-cloudshell-candidate.mjs";
import { firstOpenSharedTrialBootstrap as bootstrap } from "../ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs";
import { FIRST_OPEN_SHARED_DIRECT_ECR_TRIAL_SCOPE_SHA256 as trialScopeSha256 } from "../ops/aws-sandbox/first-open-shared-trial-timing.mjs";

const account = "402010193138";
const region = "ca-central-1";
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const dbArn = `arn:aws:rds:${region}:${account}:db:techlong-sandbox-control-pg16`;
const dbiResourceId = "db-ABCDEFGHIJKLMNOPQRSTUV";
const vpcId = "vpc-011dab69fff93972b";
const subnetId = "subnet-023b1a81311709ed3";
const name = "techlong-t42-rds-verify";
const sourceGroupId = "sg-12345678";
const targetGroupId = "sg-87654321";
const environmentId = "environment-test-0001";
const sessionId = "session-test-000001";
const eniId = "eni-12345678";
const targetIngressRuleId = "sgr-12345678";
const evidence = { observedAt: "2026-11-28T00:10:00Z", readbackSha256: "a".repeat(64) };
const shared = { account, region, vpcId, subnetId };
const targetScope = { dbArn, dbiResourceId };
const tcp = { protocol: "tcp", fromPort: 5432, toPort: 5432 };

function proposed(nextStage = "create-source-group") {
  const target = { ...evidence, ...shared, ...targetScope, status: "available", instanceId: "techlong-sandbox-control-pg16",
    ownerStackId: `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`,
    logicalId: "FirstOpenPostgresDatabase", newForTrial: true, syntheticOnly: true, engine: "postgres", engineVersion: "16.14",
    publiclyAccessible: false, port: 5432, host: "techlong-sandbox-control-pg16.abcd1234.ca-central-1.rds.amazonaws.com",
    securityGroupId: targetGroupId, attachedSecurityGroupIds: [targetGroupId], securityGroupLogicalId: "FirstOpenPostgresSecurityGroup",
    creationSha256: "b".repeat(64) };
  const login = { ...evidence, ...targetScope, ready: true, leastPrivilegeVerified: true, approvedForProbe: true,
    syntheticOnly: true, approvalSha256: "c".repeat(64) };
  return { observedAt: "2026-11-28T00:11:00Z", target,
    operator: { ...evidence, ...shared, arn: operatorArn, userId: "AIDAV3GNMXTZEO7SHLC2X", consoleIdentityVerified: true,
      cloudShellLifecycleAllowed: true, managedEniCleanupAllowed: true, exactSecurityGroupChangesAllowed: true },
    subnet: { ...evidence, ...shared, cidr: "172.31.16.0/20", routeAndAclUnchanged: true, ports5432AndReturnAllowed: true,
      nativeDnsSupportConfirmed: true },
    testLogins: { control: { ...login, database: "techlong_control", role: "techlong_saas_first_open_reader" },
      tenant: { ...login, stableIdentityHash: "d".repeat(64), database: "tenant_dddddddddddddddd_db", role: "tenant_dddddddddddddddd_role" } },
    ledger: { ...evidence, nextStage, nextOutcome: "not-attempted", environmentCreates: 0, sessionsStarted: 0,
      databaseConnections: 0, ambiguities: 0 }, probes: [], groupAvailability: { ...evidence, name, vpcId, absent: true } };
}

function sourceGroup(egress) {
  return { ...evidence, ...shared, id: sourceGroupId, name, newForTrial: true, creationSha256: "e".repeat(64), ingress: [], egress };
}

function active(next = "connect-control") {
  const input = proposed(next);
  Object.assign(input, {
    sourceGroup: sourceGroup([{ id: "sgr-45678901", ...tcp, destinationGroupId: targetGroupId }]),
    targetIngress: { ...evidence, id: targetIngressRuleId, state: "confirmed", targetGroupId, sourceGroupId, ...tcp, trialRuleCount: 1 },
    environment: { ...evidence, ...shared, id: environmentId, name, operatorArn, state: "available", securityGroupIds: [sourceGroupId], eniId },
    eni: { ...evidence, ...shared, id: eniId, environmentId, managedByCloudShell: true, securityGroupIds: [sourceGroupId],
      privateIpv4: "172.31.21.11", publicIpv4: null },
    session: { ...evidence, id: sessionId, environmentId, operatorArn, state: "confirmed-active", resolvedHost: input.target.host,
      nativePrivateDnsVerified: true },
  });
  Object.assign(input.ledger, { environmentCreates: 1, sessionsStarted: 1 });
  return input;
}

test("CloudShell source review freezes early and requires the fixed operator, new database and both logins upfront", () => {
  const input = proposed();
  assert.deepEqual(render(input), { status: "REVIEW_CLOUDSHELL_ACTION", installationAuthorized: false,
    stage: "create-source-group", next: { name, vpcId } });
  for (const [key, change, status] of [
    ["operator", { arn: operatorArn + "-other" }, "STOP_CLOUDSHELL_PERMISSION_OR_NETWORK"],
    ["operator", { managedEniCleanupAllowed: false }, "STOP_CLOUDSHELL_PERMISSION_OR_NETWORK"],
    ["subnet", { subnetId: "subnet-00000000000000000" }, "STOP_CLOUDSHELL_PERMISSION_OR_NETWORK"],
    ["target", { dbArn: dbArn + "-old" }, "STOP_CLOUDSHELL_DATABASE_UNCONFIRMED"],
    ["target", { newForTrial: false }, "STOP_CLOUDSHELL_DATABASE_UNCONFIRMED"],
    ["target", { host: "techlong-sandbox-control-pg16.evil.invalid" }, "STOP_CLOUDSHELL_DATABASE_UNCONFIRMED"],
    ["testLogins", { tenant: undefined }, "STOP_CLOUDSHELL_TEST_LOGINS_UNCONFIRMED"],
    ["ledger", { nextOutcome: "unknown" }, "STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED"],
    ["ledger", { environmentCreates: 2 }, "STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED"],
  ]) {
    assert.equal(render({ ...input, [key]: { ...input[key], ...change } }).status, status);
  }
  assert.equal(render({ ...input, observedAt: "2026-11-28T00:20:00Z" }).status, "STOP_CLOUDSHELL_FORWARD_WINDOW");
  assert.equal(render({ ...input, observedAt: "2026-11-27T23:59:59Z" }).status, "STOP_CLOUDSHELL_FORWARD_WINDOW");
});

test("CloudShell environment is projected only after the single source path is independently matched", () => {
  const input = proposed("revoke-default-egress");
  input.sourceGroup = sourceGroup([{ id: "sgr-45678901", protocol: "-1", cidrIpv4: "0.0.0.0/0" }]);
  assert.equal(render(input).stage, "revoke-default-egress");
  input.sourceGroup = { ...sourceGroup([]), defaultEgressAbsent: true };
  input.ledger.nextStage = "allow-rds-egress";
  assert.deepEqual(render(input).next, { sourceGroupId, destinationGroupId: targetGroupId, ...tcp });
  input.sourceGroup = sourceGroup([{ id: "sgr-45678901", ...tcp, destinationGroupId: targetGroupId }]);
  input.targetIngress = { ...evidence, targetGroupId, sourceGroupId, state: "absent" };
  input.ledger.nextStage = "allow-source-ingress";
  assert.deepEqual(render(input).next, { targetGroupId, sourceGroupId, ...tcp });
  input.ledger.nextStage = "create-vpc-environment";
  input.targetIngress = { ...input.targetIngress, id: targetIngressRuleId, state: "confirmed", ...tcp, trialRuleCount: 1 };
  assert.deepEqual(render(input).next, { name, account, region, operatorArn, vpcId, subnetId,
    securityGroupIds: [sourceGroupId], publicIpv4: false });
  input.sourceGroup.egress[0].cidrIpv4 = "0.0.0.0/0";
  assert.equal(render(input).status, "STOP_CLOUDSHELL_GROUP_UNCONFIRMED");
});

test("CloudShell probes accept only the three ordered authenticated outcomes on the bound nonpublic source", () => {
  const input = active();
  for (const [key, change] of [["eni", { publicIpv4: "20.1.2.3" }], ["eni", { privateIpv4: "172.31.48.6" }],
    ["environment", { securityGroupIds: [sourceGroupId, targetGroupId] }]]) {
    assert.equal(render({ ...input, [key]: { ...input[key], ...change } }).status, "STOP_CLOUDSHELL_ENVIRONMENT_UNCONFIRMED");
  }
  assert.equal(render({ ...input, session: { ...input.session, nativePrivateDnsVerified: false } }).status,
    "STOP_CLOUDSHELL_SESSION_UNCONFIRMED");
  for (const step of ["control", "tenant", "cross-denial"]) {
    input.ledger.nextStage = `connect-${step}`;
    const result = render(input);
    assert.equal(result.status, "REVIEW_CLOUDSHELL_ACTION");
    assert.equal(result.next.sslmode, "verify-full");
    const receipt = { ...evidence, ...result.next, bindingSha256: result.bindingSha256, tlsVerified: true, outcome: result.next.expect,
      reportedDatabase: result.next.database, reportedRole: result.next.role };
    if (step === "cross-denial") {
      assert.equal(result.next.metadataQuery, null);
      Object.assign(receipt, { queryExecuted: false, psqlDiagnostic: 'permission denied for database "techlong_control"',
        psqlDetail: "User does not have CONNECT privilege." });
    }
    input.probes.push(receipt);
    input.ledger.databaseConnections++;
  }
  assert.equal(render(input).status, "CLOUDSHELL_PRIVATE_DATABASE_PROOF_REVIEW");
  input.probes[2].sqlState = "28P01";
  assert.equal(render(input).status, "STOP_CLOUDSHELL_DATABASE_PROOF_UNCONFIRMED");
  delete input.probes[2].sqlState;
  input.probes.pop();
  assert.equal(render(input).status, "STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED");
});

test("CloudShell withdrawal requires independent correlated absence and permits positively proven never-started scope", () => {
  const { binding, bindingSha256 } = render(active());
  const observation = { ...evidence, observedAt: "2026-11-28T00:22:00Z", independent: true, bindingSha256,
    session: { id: sessionId, state: "closed" }, environment: { id: environmentId, state: "absent" }, eni: { id: eniId, state: "absent" },
    sourceGroup: { id: sourceGroupId, state: "absent" }, targetIngress: { id: targetIngressRuleId, targetGroupId, state: "absent" } };
  const argumentsOf = { binding, observation, nowUtc: "2026-11-28T00:23:00Z" };
  const result = verifyFirstOpenSharedCloudShellWithdrawal(argumentsOf);
  assert.deepEqual([result.environmentAbsent, result.eniAbsent, result.targetIngressAbsent, result.sourceGroupAbsent], [true, true, true, true]);
  assert.equal(result.dbiResourceId, dbiResourceId);
  assert.match(result.withdrawalSha256, /^[a-f0-9]{64}$/);
  assert.throws(() => verifyFirstOpenSharedCloudShellWithdrawal({ ...argumentsOf,
    observation: { ...observation, eni: { ...observation.eni, state: "detaching" } } }), /WITHDRAWAL_UNCONFIRMED/);
  assert.throws(() => verifyFirstOpenSharedCloudShellWithdrawal({ ...argumentsOf,
    binding: { ...binding, sourceGroupId: targetGroupId } }), /WITHDRAWAL_UNCONFIRMED/);

  const neverStarted = { ...evidence, ...shared, ...targetScope, operatorArn, targetGroupId, sourceName: name,
    observedAt: "2026-11-28T00:22:00Z", independent: true, sourceGroupMatches: 0, environmentMatches: 0,
    managedEniMatches: 0, targetIngressMatches: 0, attemptLedger: { ...evidence, sourceGroupCreates: 0,
      targetIngressAuthorizations: 0, environmentCreates: 0, sessionsStarted: 0, databaseConnections: 0, ambiguities: 0 } };
  const earlier = { target: proposed().target, observation: neverStarted, nowUtc: argumentsOf.nowUtc };
  assert.equal(verifyFirstOpenSharedCloudShellNeverStarted(earlier).sourceGroupAbsent, true);
  assert.throws(() => verifyFirstOpenSharedCloudShellNeverStarted({ ...earlier,
    observation: { ...neverStarted, attemptLedger: { ...neverStarted.attemptLedger, environmentCreates: 1 } } }), /WITHDRAWAL_UNCONFIRMED/);
});

test("known partial source cleanup recognizes exact IDs without requiring a console session", () => {
  const prior = active();
  const cleanup = { target: prior.target, sourceGroup: prior.sourceGroup, targetIngress: prior.targetIngress,
    nowUtc: "2026-11-28T00:23:00Z", observation: { ...evidence, ...shared, ...targetScope,
      observedAt: "2026-11-28T00:22:00Z", operatorArn, targetGroupId, sourceName: name, independent: true,
      sourceGroupMatches: 0, environmentMatches: 0, managedEniMatches: 0, targetIngressMatches: 0,
      sourceGroup: { id: sourceGroupId, state: "absent", priorReadbackSha256: prior.sourceGroup.readbackSha256 },
      targetIngress: { id: targetIngressRuleId, targetGroupId, state: "absent", priorReadbackSha256: prior.targetIngress.readbackSha256 },
      attemptLedger: { ...evidence, sourceGroupCreates: 1, targetIngressAuthorizations: 1,
        environmentCreates: 0, sessionsStarted: 0, databaseConnections: 0, ambiguities: 0 } } };
  const result = verifyFirstOpenSharedCloudShellPartialWithdrawal(cleanup);
  assert.equal(result.eniAbsent, true);
  assert.equal(result.targetIngressAbsent, true);
  assert.equal(result.observedAt, cleanup.observation.observedAt);
  assert.throws(() => verifyFirstOpenSharedCloudShellPartialWithdrawal({ ...cleanup, observation: { ...cleanup.observation,
    attemptLedger: { ...cleanup.observation.attemptLedger, environmentCreates: 1 } } }), /WITHDRAWAL_UNCONFIRMED/);
  assert.throws(() => verifyFirstOpenSharedCloudShellPartialWithdrawal({ ...cleanup, observation: { ...cleanup.observation,
    targetIngress: { ...cleanup.observation.targetIngress, id: "sgr-55555555" } } }), /WITHDRAWAL_UNCONFIRMED/);

  const withoutSession = { ...cleanup, environment: prior.environment, eni: prior.eni, observation: { ...cleanup.observation,
    environment: { id: environmentId, state: "absent", priorReadbackSha256: prior.environment.readbackSha256 },
    eni: { id: eniId, state: "absent", priorReadbackSha256: prior.eni.readbackSha256 },
    attemptLedger: { ...cleanup.observation.attemptLedger, environmentCreates: 1 } } };
  assert.equal(verifyFirstOpenSharedCloudShellPartialWithdrawal(withoutSession).environmentAbsent, true);
  assert.throws(() => verifyFirstOpenSharedCloudShellPartialWithdrawal({ ...withoutSession,
    observation: { ...withoutSession.observation, eni: { ...withoutSession.observation.eni, state: "detaching" } } }), /WITHDRAWAL_UNCONFIRMED/);
  assert.throws(() => verifyFirstOpenSharedCloudShellPartialWithdrawal({ ...withoutSession, observation: { ...withoutSession.observation,
    attemptLedger: { ...withoutSession.observation.attemptLedger, ambiguities: 1 } } }), /WITHDRAWAL_UNCONFIRMED/);
});

const directEvidence = { ...evidence, observedAt: "2026-11-29T14:09:00Z" };
const directNow = "2026-11-29T14:11:00Z";
const localTrialConfirmation = new URL("../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-local-review.approved.json", import.meta.url);
const directTrialTest = { skip: !existsSync(localTrialConfirmation) && "Local trial confirmation receipt is required" };

function directTrial(input = proposed()) {
  const setup = JSON.parse(JSON.stringify(input).replaceAll(evidence.observedAt, directEvidence.observedAt));
  setup.observedAt = directNow;
  setup.trialScopeSha256 = trialScopeSha256;
  setup.ledger.adminDatabaseConnections = 0;
  delete setup.testLogins;
  const credentialArn = `arn:aws:secretsmanager:${region}:${account}:secret:rds!db-fake-0123456789`;
  Object.assign(setup.target, { masterUsername: bootstrap.administrator, masterUserSecretArn: credentialArn, masterUserSecretStatus: "active" });
  setup.bootstrapAuthorization = { ...directEvidence, ...targetScope, trialScopeSha256, operatorArn,
    creationSha256: setup.target.creationSha256, executionApprovalSha256: "a".repeat(64), approvedForBootstrap: true,
    adminDatabaseConnectionLimit: 1, administrator: bootstrap.administrator, database: bootstrap.controlDatabase,
    sqlSha256: bootstrap.sqlSha256, credentialMode: "operator-approved-non-echo", credentialArn,
    credentialVersionId: "a".repeat(32) };
  return setup;
}

function preparedLoginReceipts(input, run) {
  input.bootstrapReadback = { ...directEvidence, ...targetScope, ...run.next, bindingSha256: run.bindingSha256,
    readbackSha256: "f".repeat(64), observedAt: "2026-11-29T14:09:41Z", administratorConnectionClosed: true,
    tlsVerified: true, outcome: "confirmed-synthetic-logins", controlRole: bootstrap.controlRole,
    tenantDatabase: bootstrap.tenantDatabase, tenantRole: bootstrap.tenantRole,
    ownershipMarker: bootstrap.ownershipMarker, leastPrivilegeVerified: true };
  const login = { ...directEvidence, ...targetScope, ready: true, leastPrivilegeVerified: true, approvedForProbe: true,
    syntheticOnly: true, approvalSha256: "c".repeat(64), observedAt: "2026-11-29T14:09:42Z",
    bootstrapReadbackSha256: input.bootstrapReadback.readbackSha256 };
  input.testLogins = { control: { ...login, database: bootstrap.controlDatabase, role: bootstrap.controlRole },
    tenant: { ...login, stableIdentityHash: bootstrap.stableIdentityHash, database: bootstrap.tenantDatabase, role: bootstrap.tenantRole } };
}

test("direct trial can prepare the same private source before probe logins only with separate exact bootstrap authorization", directTrialTest, () => {
  const input = directTrial();
  assert.equal(render(input).stage, "create-source-group");
  assert.equal(render(input).installationAuthorized, false);
  assert.equal(render({ ...input, bootstrapAuthorization: undefined }).status, "STOP_CLOUDSHELL_BOOTSTRAP_AUTHORIZATION_UNCONFIRMED");
  for (const change of [{ executionApprovalSha256: trialScopeSha256 }, { sqlSha256: "d".repeat(64) },
    { dbiResourceId: "db-AAAAAAAAAAAAAAAAAAAA" }, { credentialArn: input.target.masterUserSecretArn + "-other" },
    { credentialVersionId: undefined }, { secretValue: "not-a-real-secret" }, { adminDatabaseConnectionLimit: 2 }]) {
    assert.equal(render({ ...input, bootstrapAuthorization: { ...input.bootstrapAuthorization, ...change } }).status,
      "STOP_CLOUDSHELL_BOOTSTRAP_AUTHORIZATION_UNCONFIRMED");
  }
  assert.equal(render({ ...input, trialScopeSha256: "0".repeat(64) }).status, "STOP_CLOUDSHELL_TRIAL_SCOPE_UNCONFIRMED");
  assert.equal(render({ ...input, observedAt: "2026-11-29T14:20:00Z" }).status, "STOP_CLOUDSHELL_FORWARD_WINDOW");
});

test("one administrator TLS attempt binds exact source, target and SQL before the three probes", directTrialTest, () => {
  const input = directTrial(active("bootstrap-synthetic-logins"));
  const run = render(input);
  assert.equal(run.stage, "bootstrap-synthetic-logins");
  assert.equal(run.binding.trialScopeSha256, trialScopeSha256);
  assert.equal(run.next.sslmode, "verify-full");
  assert.equal(run.next.host, input.target.host);
  assert.equal(run.next.sqlSha256, bootstrap.sqlSha256);
  assert.equal(run.next.adminDatabaseConnectionLimit, 1);
  assert.equal(Object.hasOwn(run.next, "sql"), false);
  assert.equal(Object.hasOwn(run.next, "password"), false);
  assert.equal(render({ ...input, eni: { ...input.eni, publicIpv4: "198.51.100.3" } }).status,
    "STOP_CLOUDSHELL_ENVIRONMENT_UNCONFIRMED");

  input.ledger.adminDatabaseConnections = 1;
  assert.equal(render(input).status, "STOP_CLOUDSHELL_BOOTSTRAP_PROOF_UNCONFIRMED");
  preparedLoginReceipts(input, run);
  for (const change of [{ bindingSha256: "0".repeat(64) }, { outcome: "ambiguous" }, { administratorConnectionClosed: false },
    { tenantRole: bootstrap.tenantRole + "_other" }, { readbackSha256: "not-a-receipt" }]) {
    assert.equal(render({ ...input, bootstrapReadback: { ...input.bootstrapReadback, ...change } }).status,
      "STOP_CLOUDSHELL_BOOTSTRAP_PROOF_UNCONFIRMED");
  }
  assert.equal(render({ ...input, ledger: { ...input.ledger, adminDatabaseConnections: 2 } }).status, "STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED");
  assert.equal(render({ ...input, testLogins: undefined }).status, "STOP_CLOUDSHELL_TEST_LOGINS_UNCONFIRMED");
  assert.equal(render(input).status, "STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED");

  for (const step of ["control", "tenant", "cross-denial"]) {
    input.ledger.nextStage = `connect-${step}`;
    const result = render(input);
    assert.equal(result.stage, input.ledger.nextStage);
    const receipt = { ...directEvidence, ...result.next, observedAt: "2026-11-29T14:10:00Z", bindingSha256: result.bindingSha256,
      tlsVerified: true, outcome: result.next.expect, reportedDatabase: result.next.database, reportedRole: result.next.role };
    if (step === "cross-denial") Object.assign(receipt, { queryExecuted: false, sqlState: "42501" });
    input.probes.push(receipt);
    input.ledger.databaseConnections++;
  }
  assert.equal(render(input).status, "CLOUDSHELL_PRIVATE_DATABASE_PROOF_REVIEW");
  input.probes[0].observedAt = "2026-11-29T14:09:10Z";
  assert.equal(render(input).status, "STOP_CLOUDSHELL_DATABASE_PROOF_UNCONFIRMED");
});

test("direct withdrawal is scoped and a never-started report cannot omit the administrator count", directTrialTest, () => {
  const input = directTrial(active("bootstrap-synthetic-logins"));
  const { binding, bindingSha256 } = render(input);
  const observation = { ...directEvidence, observedAt: "2026-11-29T14:22:00Z", independent: true, bindingSha256,
    session: { id: sessionId, state: "closed" }, environment: { id: environmentId, state: "absent" }, eni: { id: eniId, state: "absent" },
    sourceGroup: { id: sourceGroupId, state: "absent" }, targetIngress: { id: targetIngressRuleId, targetGroupId, state: "absent" } };
  const withdrawal = { binding, observation, nowUtc: "2026-11-29T14:23:00Z", trialScopeSha256 };
  assert.equal(verifyFirstOpenSharedCloudShellWithdrawal(withdrawal).trialScopeSha256, trialScopeSha256);
  assert.throws(() => verifyFirstOpenSharedCloudShellWithdrawal({ ...withdrawal, trialScopeSha256: undefined }), /WITHDRAWAL_UNCONFIRMED/);

  const absent = { target: input.target, nowUtc: withdrawal.nowUtc, trialScopeSha256, observation: {
    ...directEvidence, ...shared, ...targetScope, trialScopeSha256, operatorArn, targetGroupId, sourceName: name,
    observedAt: observation.observedAt, independent: true, sourceGroupMatches: 0, environmentMatches: 0, managedEniMatches: 0,
    targetIngressMatches: 0, attemptLedger: { ...directEvidence, sourceGroupCreates: 0, targetIngressAuthorizations: 0,
      environmentCreates: 0, sessionsStarted: 0, databaseConnections: 0, ambiguities: 0 },
  } };
  assert.throws(() => verifyFirstOpenSharedCloudShellNeverStarted(absent), /WITHDRAWAL_UNCONFIRMED/);
  absent.observation.attemptLedger.adminDatabaseConnections = 0;
  assert.equal(verifyFirstOpenSharedCloudShellNeverStarted(absent).trialScopeSha256, trialScopeSha256);
});

test("bootstrap SQL has only the two synthetic roles and keeps them NOLOGIN until restricted ACLs and non-echo prompts", () => {
  const { sql, controlRole, tenantRole, tenantDatabase, sqlSha256 } = bootstrap;
  assert.deepEqual([...sql.matchAll(/^CREATE ROLE "([^"]+)" NOLOGIN/gm)].map(match => match[1]), [controlRole, tenantRole]);
  assert.deepEqual([...sql.matchAll(/^CREATE DATABASE "([^"]+)"/gm)].map(match => match[1]), [tenantDatabase]);
  assert.deepEqual([...sql.matchAll(/^\\password (\S+)$/gm)].map(match => match[1]), [controlRole, tenantRole]);
  assert(sql.indexOf("REVOKE ALL PRIVILEGES") < sql.indexOf("\\password"));
  assert(sql.indexOf(`\\password ${tenantRole}`) < sql.indexOf(`ALTER ROLE "${controlRole}" LOGIN`));
  assert.match(sql, /pg_stat_ssl.*AND ssl/);
  assert.match(sql, /\\set ON_ERROR_STOP on/);
  assert.doesNotMatch(sql, /PASSWORD\s+['"]|\bDROP\b|\bINSERT\b|\bCOPY\b|\\connect\b/);
  assert.match(sqlSha256, /^[a-f0-9]{64}$/);
});
