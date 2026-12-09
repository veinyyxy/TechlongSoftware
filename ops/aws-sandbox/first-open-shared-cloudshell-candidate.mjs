import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import {
  FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE as controlDatabase,
  FIRST_OPEN_SHARED_RDS_ENGINE_VERSION as engineVersion,
  FIRST_OPEN_SHARED_RDS_INSTANCE_ID as instanceId,
  FIRST_OPEN_SHARED_RDS_REGION as region,
  isFirstOpenSharedRdsEndpoint, sharedRdsTenantNames,
} from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { controlDatabaseRoles } from "./first-open-rds-control-grants.mjs";
import { firstOpenSharedTrialBootstrap as bootstrap } from "./first-open-shared-trial-bootstrap-sql.mjs";
import { resolveFirstOpenSharedTrialTiming } from "./first-open-shared-trial-timing.mjs";

const account = "402010193138";
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const operatorUserId = "AIDAV3GNMXTZEO7SHLC2X";
const dbArn = `arn:aws:rds:${region}:${account}:db:${instanceId}`;
const ownerStackId = `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`;
const vpcId = "vpc-011dab69fff93972b";
const subnetId = "subnet-023b1a81311709ed3";
const sourceName = "techlong-t42-rds-verify";
const maxEvidenceAge = 5 * 60 * 60 * 1000;
const caSha256 = "7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f";
const metadataQuery = "SELECT current_database() AS database_name, current_user AS role_name, ssl AS tls FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()";
const idSuffix = "(?:[a-f0-9]{8}|[a-f0-9]{17})";
const groupId = value => typeof value === "string" && new RegExp(`^sg-${idSuffix}$`).test(value);
const ruleId = value => typeof value === "string" && new RegExp(`^sgr-${idSuffix}$`).test(value);
const eniId = value => typeof value === "string" && new RegExp(`^eni-${idSuffix}$`).test(value);
const resourceId = value => typeof value === "string" && /^db-[A-Z0-9]{16,32}$/.test(value);
const consoleId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const utc = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ? Date.parse(value) : NaN;
const recent = (readback, now, since = now - maxEvidenceAge) => digest(readback?.readbackSha256) &&
  utc(readback?.observedAt) >= since && utc(readback?.observedAt) <= now;
const tcp5432 = rule => rule?.protocol === "tcp" && rule.fromPort === 5432 && rule.toPort === 5432;
const singleGroup = (list, expected) => Array.isArray(list) && list.length === 1 && list[0] === expected;
const plan = (status, fields = {}) => ({ status, installationAuthorized: false, ...fields });
const credentialArn = new RegExp(`^arn:aws:secretsmanager:${region}:${account}:secret:rds!db-[a-zA-Z0-9-]+$`);
const credentialVersion = /^[a-zA-Z0-9-]{32,64}$/;

function trialTiming(trialScopeSha256, reviewedTiming) {
  const timing = resolveFirstOpenSharedTrialTiming(trialScopeSha256, reviewedTiming);
  return timing && { ...timing, opensAt: utc(timing.opensAt), freezeAt: utc(timing.freezeBy), closesAt: utc(timing.closesAt) };
}

function approvedOperator(operator, now) {
  return recent(operator, now) && operator.account === account && operator.region === region &&
    operator.arn === operatorArn && operator.userId === operatorUserId && operator.consoleIdentityVerified === true &&
    operator.cloudShellLifecycleAllowed === true && operator.managedEniCleanupAllowed === true &&
    operator.exactSecurityGroupChangesAllowed === true;
}

function approvedSubnet(subnet, now) {
  return recent(subnet, now) && subnet.account === account && subnet.region === region &&
    subnet.vpcId === vpcId && subnet.subnetId === subnetId && subnet.cidr === "172.31.16.0/20" &&
    subnet.routeAndAclUnchanged === true && subnet.ports5432AndReturnAllowed === true &&
    subnet.nativeDnsSupportConfirmed === true;
}

function observedDatabase(target, now, opensAt) {
  return recent(target, now, opensAt) && target.account === account && target.region === region &&
    target.dbArn === dbArn && resourceId(target.dbiResourceId) && target.instanceId === instanceId &&
    target.ownerStackId === ownerStackId && target.logicalId === "FirstOpenPostgresDatabase" &&
    target.newForTrial === true && target.syntheticOnly === true && target.vpcId === vpcId &&
    target.status === "available" && target.engine === "postgres" && target.engineVersion === engineVersion &&
    target.publiclyAccessible === false && target.port === 5432 && isFirstOpenSharedRdsEndpoint(target.host) &&
    groupId(target.securityGroupId) && singleGroup(target.attachedSecurityGroupIds, target.securityGroupId) &&
    target.securityGroupLogicalId === "FirstOpenPostgresSecurityGroup" && digest(target.creationSha256);
}

function approvedLogins(logins, target, now, opensAt, bootstrapReadback) {
  const { control, tenant } = logins ?? {};
  if (![control, tenant].every(login => recent(login, now, opensAt) && login.dbArn === dbArn &&
    login.dbiResourceId === target.dbiResourceId && login.ready === true && login.leastPrivilegeVerified === true &&
    login.approvedForProbe === true && login.syntheticOnly === true && digest(login.approvalSha256))) return false;
  if (!digest(tenant.stableIdentityHash)) return false;
  const names = sharedRdsTenantNames(tenant.stableIdentityHash);
  return control.database === controlDatabase && control.role === controlDatabaseRoles.reader &&
    tenant.database === names.database && tenant.role === names.applicationRole &&
    (!bootstrapReadback || (tenant.stableIdentityHash === bootstrap.stableIdentityHash &&
      [control, tenant].every(login => login.bootstrapReadbackSha256 === bootstrapReadback.readbackSha256 &&
        utc(login.observedAt) >= utc(bootstrapReadback.observedAt))));
}

function bootstrapAuthorized(authorization, target, now, opensAt, trialScopeSha256) {
  return recent(authorization, now, opensAt) && authorization.trialScopeSha256 === trialScopeSha256 &&
    authorization.dbArn === target.dbArn && authorization.dbiResourceId === target.dbiResourceId &&
    authorization.creationSha256 === target.creationSha256 && authorization.operatorArn === operatorArn &&
    digest(authorization.executionApprovalSha256) && authorization.executionApprovalSha256 !== trialScopeSha256 &&
    authorization.approvedForBootstrap === true && authorization.adminDatabaseConnectionLimit === 1 &&
    authorization.administrator === bootstrap.administrator && authorization.database === bootstrap.controlDatabase &&
    authorization.sqlSha256 === bootstrap.sqlSha256 && authorization.credentialMode === "operator-approved-non-echo" &&
    target.masterUsername === bootstrap.administrator && target.masterUserSecretStatus === "active" &&
    credentialArn.test(authorization.credentialArn ?? "") && authorization.credentialArn === target.masterUserSecretArn &&
    credentialVersion.test(authorization.credentialVersionId ?? "") && Object.keys(authorization).every(key =>
      ["observedAt", "readbackSha256", "trialScopeSha256", "dbArn", "dbiResourceId", "creationSha256", "operatorArn",
        "executionApprovalSha256", "approvedForBootstrap", "adminDatabaseConnectionLimit", "administrator", "database",
        "sqlSha256", "credentialMode", "credentialArn", "credentialVersionId"].includes(key));
}

function observedBootstrap(readback, authorization, target, binding, now) {
  return recent(readback, now, utc(authorization.observedAt)) && readback.bindingSha256 === hash(binding) &&
    readback.executionApprovalSha256 === authorization.executionApprovalSha256 && readback.sqlSha256 === bootstrap.sqlSha256 &&
    readback.host === target.host && readback.port === target.port && readback.dbArn === target.dbArn &&
    readback.dbiResourceId === target.dbiResourceId && readback.database === bootstrap.controlDatabase &&
    readback.administrator === bootstrap.administrator && readback.sslmode === "verify-full" &&
    readback.caSha256 === caSha256 && readback.tlsVerified === true && readback.administratorConnectionClosed === true &&
    readback.outcome === "confirmed-synthetic-logins" && readback.controlRole === bootstrap.controlRole &&
    readback.tenantDatabase === bootstrap.tenantDatabase && readback.tenantRole === bootstrap.tenantRole &&
    readback.ownershipMarker === bootstrap.ownershipMarker && readback.leastPrivilegeVerified === true;
}

function existingSourceGroup(group, target, now, opensAt) {
  return recent(group, now, opensAt) && group.account === account && group.region === region &&
    group.vpcId === vpcId && group.name === sourceName && groupId(group.id) &&
    group.id !== target.securityGroupId && group.newForTrial === true && digest(group.creationSha256) &&
    Array.isArray(group.ingress) && group.ingress.length === 0 && Array.isArray(group.egress);
}

function sourceInSubnet(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b, c, d] = ip.split(".").map(Number);
  return a === 172 && b === 31 && c >= 16 && c <= 31 && (c !== 16 || d >= 4) && (c !== 31 || d < 255);
}

function confirmedCloudShell(environment, eni, source, now, opensAt) {
  return recent(environment, now, opensAt) && environment.account === account && environment.region === region &&
    environment.name === sourceName && environment.operatorArn === operatorArn && environment.vpcId === vpcId &&
    environment.subnetId === subnetId && consoleId(environment.id) && environment.state === "available" &&
    singleGroup(environment.securityGroupIds, source.id) && eniId(environment.eniId) &&
    recent(eni, now, opensAt) && eni.account === account && eni.region === region && eni.id === environment.eniId &&
    eni.vpcId === vpcId && eni.subnetId === subnetId && eni.managedByCloudShell === true &&
    eni.environmentId === environment.id && singleGroup(eni.securityGroupIds, source.id) &&
    sourceInSubnet(eni.privateIpv4) && eni.publicIpv4 === null;
}

function boundIdentity(target, source, ingress, environment, eni, session, trialScopeSha256) {
  return {
    account, region, vpcId, subnetId, operatorArn, dbArn, dbiResourceId: target.dbiResourceId,
    sourceGroupId: source.id, targetGroupId: target.securityGroupId, targetIngressRuleId: ingress.id,
    environmentId: environment.id, eniId: eni.id, sessionId: session.id,
    ...(trialScopeSha256 ? { trialScopeSha256 } : {}),
  };
}

function connectionSteps(target, logins) {
  const connection = { host: target.host, port: 5432, dbArn, dbiResourceId: target.dbiResourceId,
    sslmode: "verify-full", caSha256, credentialInput: "operator-approved-non-echo" };
  return [
    { ...connection, step: "control", database: controlDatabase, role: logins.control.role,
      metadataQuery, expect: "verified-private-tls-session" },
    { ...connection, step: "tenant", database: logins.tenant.database, role: logins.tenant.role,
      metadataQuery, expect: "verified-private-tls-session" },
    { ...connection, step: "cross-denial", database: controlDatabase, role: logins.tenant.role,
      metadataQuery: null, expect: "database-connect-privilege-denial", expectedSqlState: "42501",
      expectedPsqlConnectDenial: `permission denied for database "${controlDatabase}"` },
  ];
}

function observedConnection(readback, expected, binding, now, opensAt) {
  return recent(readback, now, opensAt) && readback.bindingSha256 === hash(binding) &&
    readback.step === expected.step && readback.database === expected.database && readback.role === expected.role &&
    readback.host === expected.host && readback.port === 5432 && readback.dbiResourceId === binding.dbiResourceId &&
    readback.sslmode === "verify-full" && readback.caSha256 === caSha256 && readback.tlsVerified === true &&
    readback.outcome === expected.expect && (expected.expectedSqlState === undefined
      ? readback.reportedDatabase === expected.database && readback.reportedRole === expected.role
      : readback.queryExecuted === false && (readback.sqlState === expected.expectedSqlState ||
        (readback.sqlState === undefined && readback.psqlDiagnostic === expected.expectedPsqlConnectDenial &&
          readback.psqlDetail === "User does not have CONNECT privilege.")));
}

/** Review one next action or probe from reported evidence. This module has no AWS or database client. */
export function renderFirstOpenSharedCloudShellCandidate({ observedAt, operator, subnet, target, testLogins,
  ledger, groupAvailability, sourceGroup, targetIngress, environment, eni, session, probes, trialScopeSha256,
  trialTiming: reviewedTiming, bootstrapAuthorization, bootstrapReadback } = {}) {
  const time = trialTiming(trialScopeSha256, reviewedTiming);
  if (!time) return plan("STOP_CLOUDSHELL_TRIAL_SCOPE_UNCONFIRMED");
  const { opensAt, freezeAt, directEcr } = time;
  const now = utc(observedAt);
  if (!(now >= opensAt && now < freezeAt)) return plan("STOP_CLOUDSHELL_FORWARD_WINDOW");
  if (!approvedOperator(operator, now) || !approvedSubnet(subnet, now)) return plan("STOP_CLOUDSHELL_PERMISSION_OR_NETWORK");
  if (!observedDatabase(target, now, opensAt)) return plan("STOP_CLOUDSHELL_DATABASE_UNCONFIRMED");
  if (directEcr && !bootstrapAuthorized(bootstrapAuthorization, target, now, opensAt, trialScopeSha256)) {
    return plan("STOP_CLOUDSHELL_BOOTSTRAP_AUTHORIZATION_UNCONFIRMED");
  }
  if (!directEcr && !approvedLogins(testLogins, target, now, opensAt)) return plan("STOP_CLOUDSHELL_TEST_LOGINS_UNCONFIRMED");
  if (!recent(ledger, now, opensAt) || ledger.ambiguities !== 0 ||
    ![ledger.environmentCreates, ledger.sessionsStarted].every(count => count === 0 || count === 1) ||
    !Number.isInteger(ledger.databaseConnections) || ledger.databaseConnections < 0 || ledger.databaseConnections > 3 ||
    !Array.isArray(probes) || probes.length !== ledger.databaseConnections ||
    (directEcr && (![0, 1].includes(ledger.adminDatabaseConnections) ||
      (ledger.adminDatabaseConnections === 1 && !session) ||
      (ledger.adminDatabaseConnections === 0 && (bootstrapReadback || probes.length > 0))))) {
    return plan("STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED");
  }
  if ((environment ? ledger.environmentCreates !== 1 : ledger.environmentCreates !== 0) ||
    (session ? ledger.sessionsStarted !== 1 : ledger.sessionsStarted !== 0) ||
    (session && !environment) || (eni && !environment) || (targetIngress && !sourceGroup) ||
    (environment && !targetIngress) || (probes.length > 0 && !session)) return plan("STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED");
  const review = (stage, next) => ledger.nextStage === stage && ledger.nextOutcome === "not-attempted"
    ? plan("REVIEW_CLOUDSHELL_ACTION", { stage, next }) : plan("STOP_CLOUDSHELL_ATTEMPT_UNCONFIRMED");

  if (!sourceGroup) {
    if (!recent(groupAvailability, now, opensAt) || groupAvailability.name !== sourceName ||
      groupAvailability.vpcId !== vpcId || groupAvailability.absent !== true) return plan("STOP_CLOUDSHELL_GROUP_UNCONFIRMED");
    return review("create-source-group", { name: sourceName, vpcId });
  }
  if (!existingSourceGroup(sourceGroup, target, now, opensAt)) return plan("STOP_CLOUDSHELL_GROUP_UNCONFIRMED");
  const [egress] = sourceGroup.egress;
  const exactEgress = sourceGroup.egress.length === 1 && tcp5432(egress) && ruleId(egress.id) &&
    egress.destinationGroupId === target.securityGroupId && Object.keys(egress).every(key =>
      ["id", "protocol", "fromPort", "toPort", "destinationGroupId"].includes(key));
  if (!exactEgress) {
    if (targetIngress || environment) return plan("STOP_CLOUDSHELL_GROUP_UNCONFIRMED");
    if (sourceGroup.egress.length === 1 && egress?.protocol === "-1" && egress.cidrIpv4 === "0.0.0.0/0" &&
      ruleId(egress.id) && Object.keys(egress).every(key => ["id", "protocol", "cidrIpv4"].includes(key))) {
      return review("revoke-default-egress", { sourceGroupId: sourceGroup.id, ruleId: egress.id });
    }
    if (sourceGroup.egress.length === 0 && sourceGroup.defaultEgressAbsent === true) {
      return review("allow-rds-egress", { sourceGroupId: sourceGroup.id, destinationGroupId: target.securityGroupId,
        protocol: "tcp", fromPort: 5432, toPort: 5432 });
    }
    return plan("STOP_CLOUDSHELL_GROUP_UNCONFIRMED");
  }

  if (!recent(targetIngress, now, opensAt) || targetIngress.targetGroupId !== target.securityGroupId ||
    targetIngress.sourceGroupId !== sourceGroup.id) return plan("STOP_CLOUDSHELL_INGRESS_UNCONFIRMED");
  if (targetIngress.state === "absent" && !environment && targetIngress.id === undefined) {
    return review("allow-source-ingress", { targetGroupId: target.securityGroupId, sourceGroupId: sourceGroup.id,
      protocol: "tcp", fromPort: 5432, toPort: 5432 });
  }
  if (targetIngress.state !== "confirmed" || !ruleId(targetIngress.id) || !tcp5432(targetIngress) ||
    targetIngress.trialRuleCount !== 1) return plan("STOP_CLOUDSHELL_INGRESS_UNCONFIRMED");
  if (!environment) return review("create-vpc-environment", { name: sourceName, account, region, operatorArn,
    vpcId, subnetId, securityGroupIds: [sourceGroup.id], publicIpv4: false });
  if (!confirmedCloudShell(environment, eni, sourceGroup, now, opensAt)) return plan("STOP_CLOUDSHELL_ENVIRONMENT_UNCONFIRMED");
  if (!session) return review("start-console-session", { environmentId: environment.id, operatorArn });
  if (!recent(session, now, opensAt) || !consoleId(session.id) || session.environmentId !== environment.id ||
    session.operatorArn !== operatorArn || session.state !== "confirmed-active" || session.resolvedHost !== target.host ||
    session.nativePrivateDnsVerified !== true) return plan("STOP_CLOUDSHELL_SESSION_UNCONFIRMED");

  const binding = boundIdentity(target, sourceGroup, targetIngress, environment, eni, session, trialScopeSha256);
  const source = { binding, bindingSha256: hash(binding) };
  if (directEcr && ledger.adminDatabaseConnections === 0) {
    const next = review("bootstrap-synthetic-logins", { host: target.host, port: target.port, dbArn, dbiResourceId: target.dbiResourceId,
      database: bootstrap.controlDatabase, administrator: bootstrap.administrator, sslmode: "verify-full", caSha256,
      credentialInput: bootstrapAuthorization.credentialMode, credentialArn: bootstrapAuthorization.credentialArn,
      credentialVersionId: bootstrapAuthorization.credentialVersionId, executionApprovalSha256: bootstrapAuthorization.executionApprovalSha256,
      adminDatabaseConnectionLimit: 1, sqlSha256: bootstrap.sqlSha256, expect: "confirmed-synthetic-logins" });
    return { ...next, ...source };
  }
  if (directEcr && !observedBootstrap(bootstrapReadback, bootstrapAuthorization, target, binding, now)) {
    return plan("STOP_CLOUDSHELL_BOOTSTRAP_PROOF_UNCONFIRMED");
  }
  if (directEcr && !approvedLogins(testLogins, target, now, opensAt, bootstrapReadback)) {
    return plan("STOP_CLOUDSHELL_TEST_LOGINS_UNCONFIRMED");
  }
  const steps = connectionSteps(target, testLogins);
  const probeStart = directEcr ? utc(bootstrapReadback.observedAt) : opensAt;
  if (probes.some((receipt, index) => !observedConnection(receipt, steps[index], binding, now, probeStart))) {
    return plan("STOP_CLOUDSHELL_DATABASE_PROOF_UNCONFIRMED");
  }
  if (probes.length === steps.length) return plan("CLOUDSHELL_PRIVATE_DATABASE_PROOF_REVIEW", source);
  const nextProbe = steps[probes.length];
  const result = review(`connect-${nextProbe.step}`, nextProbe);
  return { ...result, ...source };
}

function absenceProof(dbiResourceId, observation, trialScopeSha256) {
  return { environmentAbsent: true, eniAbsent: true, targetIngressAbsent: true, sourceGroupAbsent: true,
    dbArn, dbiResourceId, observedAt: observation.observedAt, withdrawalSha256: hash(observation),
    ...(trialScopeSha256 ? { trialScopeSha256 } : {}) };
}

/** Check exact independent absence before allowing a separate retirement review. */
export function verifyFirstOpenSharedCloudShellWithdrawal({ binding, observation, nowUtc, trialScopeSha256,
  trialTiming: reviewedTiming } = {}) {
  const time = trialTiming(trialScopeSha256, reviewedTiming);
  const { opensAt, closesAt } = time ?? {};
  const now = utc(nowUtc);
  if (!(now >= opensAt && now < closesAt) || !binding || binding.account !== account || binding.region !== region ||
    binding.trialScopeSha256 !== trialScopeSha256 ||
    binding.vpcId !== vpcId || binding.subnetId !== subnetId || binding.operatorArn !== operatorArn ||
    binding.dbArn !== dbArn || !resourceId(binding.dbiResourceId) || !groupId(binding.sourceGroupId) ||
    !groupId(binding.targetGroupId) || binding.sourceGroupId === binding.targetGroupId || !ruleId(binding.targetIngressRuleId) ||
    !consoleId(binding.environmentId) || !consoleId(binding.sessionId) || !eniId(binding.eniId) ||
    !recent(observation, now, opensAt) || observation.independent !== true || observation.bindingSha256 !== hash(binding) ||
    observation.session?.id !== binding.sessionId || observation.session?.state !== "closed" ||
    observation.environment?.id !== binding.environmentId || observation.environment?.state !== "absent" ||
    observation.eni?.id !== binding.eniId || observation.eni?.state !== "absent" ||
    observation.sourceGroup?.id !== binding.sourceGroupId || observation.sourceGroup?.state !== "absent" ||
    observation.targetIngress?.id !== binding.targetIngressRuleId ||
    observation.targetIngress?.targetGroupId !== binding.targetGroupId || observation.targetIngress?.state !== "absent") {
    throw Error("T42_CLOUDSHELL_WITHDRAWAL_UNCONFIRMED");
  }
  return absenceProof(binding.dbiResourceId, observation, trialScopeSha256);
}

function observedBeforeSession(target, observation, now, time) {
  const { opensAt, closesAt, trialScopeSha256, directEcr } = time ?? {};
  return now >= opensAt && now < closesAt && observedDatabase(target, now, opensAt) && recent(observation, now, opensAt) &&
    observation.trialScopeSha256 === trialScopeSha256 &&
    observation.independent === true && observation.account === account && observation.region === region &&
    observation.vpcId === vpcId && observation.subnetId === subnetId && observation.operatorArn === operatorArn &&
    observation.dbArn === dbArn && observation.dbiResourceId === target.dbiResourceId &&
    observation.targetGroupId === target.securityGroupId && observation.sourceName === sourceName &&
    recent(observation.attemptLedger, utc(observation.observedAt), opensAt) &&
    [observation.attemptLedger.sessionsStarted, observation.attemptLedger.databaseConnections,
      observation.attemptLedger.ambiguities].every(count => count === 0) &&
    (!directEcr || observation.attemptLedger.adminDatabaseConnections === 0);
}

/** The early-failure lane needs positive no-attempt and exact absence evidence as well. */
export function verifyFirstOpenSharedCloudShellNeverStarted({ target, observation, nowUtc, trialScopeSha256,
  trialTiming: reviewedTiming } = {}) {
  if (!observedBeforeSession(target, observation, utc(nowUtc), trialTiming(trialScopeSha256, reviewedTiming)) ||
    [observation.attemptLedger.sourceGroupCreates, observation.attemptLedger.targetIngressAuthorizations,
      observation.attemptLedger.environmentCreates].some(count => count !== 0) ||
    [observation.sourceGroupMatches, observation.environmentMatches, observation.managedEniMatches,
      observation.targetIngressMatches].some(count => count !== 0)) throw Error("T42_CLOUDSHELL_WITHDRAWAL_UNCONFIRMED");
  return absenceProof(target.dbiResourceId, observation, trialScopeSha256);
}

/** Known source setup can be retired even when no console session was sent. */
export function verifyFirstOpenSharedCloudShellPartialWithdrawal({ target, sourceGroup, targetIngress,
  environment, eni, observation, nowUtc, trialScopeSha256, trialTiming: reviewedTiming } = {}) {
  const time = trialTiming(trialScopeSha256, reviewedTiming);
  const { opensAt } = time ?? {};
  const observed = utc(observation?.observedAt);
  if (!observedBeforeSession(target, observation, utc(nowUtc), time) || !existingSourceGroup(sourceGroup, target, observed, opensAt) ||
    observation.attemptLedger.sourceGroupCreates !== 1 ||
    observation.sourceGroup?.id !== sourceGroup.id || observation.sourceGroup?.state !== "absent" ||
    observation.sourceGroup.priorReadbackSha256 !== sourceGroup.readbackSha256 || observation.sourceGroupMatches !== 0 ||
    observation.targetIngressMatches !== 0 || observation.environmentMatches !== 0 || observation.managedEniMatches !== 0 ||
    observation.attemptLedger.targetIngressAuthorizations !== Number(Boolean(targetIngress)) ||
    observation.attemptLedger.environmentCreates !== Number(Boolean(environment)) || Boolean(environment) !== Boolean(eni)) {
    throw Error("T42_CLOUDSHELL_WITHDRAWAL_UNCONFIRMED");
  }
  if (targetIngress && (!recent(targetIngress, observed, opensAt) || targetIngress.state !== "confirmed" ||
    !ruleId(targetIngress.id) || !tcp5432(targetIngress) || targetIngress.trialRuleCount !== 1 ||
    targetIngress.sourceGroupId !== sourceGroup.id || targetIngress.targetGroupId !== target.securityGroupId ||
    observation.targetIngress?.id !== targetIngress.id || observation.targetIngress?.targetGroupId !== target.securityGroupId ||
    observation.targetIngress?.state !== "absent" || observation.targetIngress.priorReadbackSha256 !== targetIngress.readbackSha256)) {
    throw Error("T42_CLOUDSHELL_WITHDRAWAL_UNCONFIRMED");
  }
  if (environment && (!targetIngress || !confirmedCloudShell(environment, eni, sourceGroup, observed, opensAt) ||
    observation.environment?.id !== environment.id || observation.environment?.state !== "absent" ||
    observation.environment.priorReadbackSha256 !== environment.readbackSha256 ||
    observation.eni?.id !== eni.id || observation.eni?.state !== "absent" || observation.eni.priorReadbackSha256 !== eni.readbackSha256)) {
    throw Error("T42_CLOUDSHELL_WITHDRAWAL_UNCONFIRMED");
  }
  return absenceProof(target.dbiResourceId, observation, trialScopeSha256);
}
