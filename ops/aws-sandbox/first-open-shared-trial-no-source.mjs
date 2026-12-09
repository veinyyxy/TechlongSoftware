import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID as dbName, isFirstOpenSharedRdsEndpoint } from '../../lib/deployments/execution/first-open-shared-rds.mjs';
import { hashFirstOpenSharedTrialSupplementalEvidence as hash } from './first-open-shared-trial-supplemental-reads.mjs';
import { matchesFirstOpenSharedTrialPhaseWindow } from './first-open-shared-trial-timing.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const vpc = 'vpc-011dab69fff93972b';
const stack = `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`;
const dbArn = `arn:aws:rds:${region}:${account}:db:${dbName}`;
// Both byte-pinned templates exclude ECS services and other trial workload starts.
const zeroWorkloadTemplates = Object.freeze({
  forward: 'c1edb62d6c7077720eb93d3d5f2e2fc5b10fe77d2c65dc227d6fd9b5e57798f9',
  disarm: '9acb5194b2fc676153c33303d3907500b5f1f4abbc6a104f2045e3f532402cca',
});
const group = /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const ruleId = /^sgr-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ? Date.parse(value) : NaN;
const iso = value => new Date(value).toISOString();
const between = (value, earliest, latest) => Number.isFinite(value) && value >= earliest && value <= latest;
const attemptCounts = ['sourceGroupCreates', 'targetIngressAuthorizations', 'environmentCreates', 'sessionsStarted',
  'databaseConnections', 'adminDatabaseConnections', 'workloadStarts', 'ambiguities'];

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_NO_SOURCE_' + code);
}

function completePage(response, key) {
  need(response && Array.isArray(response[key]) && response.IsTruncated !== true &&
    ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'].every(token => response[token] == null),
  'INCOMPLETE_PAGE');
  return response[key];
}

function checkedIngress(rows, targetGroup, sourceGroups) {
  need(rows.every(row => row?.GroupId === targetGroup && row.GroupOwnerId === account &&
    ruleId.test(row.SecurityGroupRuleId ?? '') && typeof row.IsEgress === 'boolean') &&
    new Set(rows.map(row => row.SecurityGroupRuleId)).size === rows.length, 'RULE_BINDING');
  const inbound = rows.filter(row => !row.IsEgress);
  need(inbound.length === sourceGroups.length && sourceGroups.every(source => inbound.some(row =>
    row.ReferencedGroupInfo?.GroupId === source && row.ReferencedGroupInfo.UserId === account &&
    (row.ReferencedGroupInfo.VpcId === undefined || row.ReferencedGroupInfo.VpcId === vpc) &&
    !row.ReferencedGroupInfo.VpcPeeringConnectionId && row.IpProtocol === 'tcp' && row.FromPort === 5432 && row.ToPort === 5432 &&
    !row.CidrIpv4 && !row.CidrIpv6 && !row.PrefixListId)), 'UNEXPECTED_INGRESS');
}

function boundStage(stage, tag, trialScopeSha256, start, now) {
  const stageStart = utc(stage?.startedAt);
  const observed = utc(stage?.observedAt);
  need(stage?.state === 'confirmed' && stage.trialScopeSha256 === trialScopeSha256 && stage.stackId === stack &&
    stage.stackStatus === 'UPDATE_COMPLETE' && isDigest(stage.readbackSha256) && stage.templateSha256 === zeroWorkloadTemplates[tag] &&
    new RegExp(`^arn:aws:cloudformation:${region}:${account}:changeSet/t42p-\\d{8}-\\d{4}-${tag}/[a-f0-9-]{36}$`).test(stage.changeSetArn ?? '') &&
    between(stageStart, start, now) && between(observed, stageStart, now), 'STAGE_BINDING');
  return { stageStart, observed };
}

function physical(stage, logicalId, type) {
  const binding = stage.bindings?.[logicalId];
  return binding?.type === type ? binding.physicalId : undefined;
}

function checkSourceAbsent(attemptLedger, cloudShellWithdrawn, sourceInventory, trialScopeSha256, ownership, window, now) {
  const ledgerAt = utc(attemptLedger?.observedAt);
  const closedAt = utc(attemptLedger?.sourceActionsClosedAt);
  need(attemptLedger?.trialScopeSha256 === trialScopeSha256 && isDigest(attemptLedger.readbackSha256) &&
    attemptLedger.sourceActionsClosed === true && between(closedAt, window.opensAt, window.freezeAt) &&
    between(ledgerAt, Math.max(closedAt, window.freezeAt), now) &&
    attemptCounts.every(key => attemptLedger[key] === 0), 'NONZERO_OR_UNKNOWN_SOURCE_ATTEMPT');
  const inventoryAt = utc(sourceInventory?.observedAt);
  const { readbackSha256: inventoryHash, ...inventoryEvidence } = sourceInventory ?? {};
  need(sourceInventory?.trialScopeSha256 === trialScopeSha256 && sourceInventory.afterReadbackSha256 === attemptLedger.readbackSha256 &&
    isDigest(inventoryHash) && inventoryHash === hash(inventoryEvidence) && isDigest(sourceInventory.providerReadbackSha256) &&
    sourceInventory.independent === true && sourceInventory.complete === true && sourceInventory.managedEni?.matches === 0 &&
    between(inventoryAt, Math.max(ledgerAt, utc(ownership.observedAt)), now), 'SOURCE_INVENTORY_UNCONFIRMED');
  const absenceAt = utc(cloudShellWithdrawn?.observedAt);
  need(cloudShellWithdrawn?.trialScopeSha256 === trialScopeSha256 && cloudShellWithdrawn.dbArn === dbArn &&
    cloudShellWithdrawn.dbiResourceId === ownership.dbiResourceId && isDigest(cloudShellWithdrawn.withdrawalSha256) &&
    [cloudShellWithdrawn.environmentAbsent, cloudShellWithdrawn.eniAbsent, cloudShellWithdrawn.sourceGroupAbsent,
      cloudShellWithdrawn.targetIngressAbsent].every(value => value === true) &&
    between(absenceAt, inventoryAt, now), 'SOURCE_WITHDRAWAL_UNCONFIRMED');
  return absenceAt;
}

/** Authoritative read adapter for the expressly approved never-started path. It performs no SQL. */
export function createFirstOpenSharedTrialNoSourceProof({ trialScopeSha256, window, approvalSha256, approvedSourceScopeSha256,
  now, read } = {}) {
  need(isDigest(trialScopeSha256) && isDigest(approvalSha256) && approvalSha256 !== trialScopeSha256 &&
    isDigest(approvedSourceScopeSha256) && approvedSourceScopeSha256 !== trialScopeSha256 && typeof now === 'function' &&
    typeof read === 'function' && matchesFirstOpenSharedTrialPhaseWindow(window), 'CONTEXT');
  window = Object.freeze({ ...window });
  const attempted = new Set();
  let beforeProof;

  function prove({ phase, ownership, forward, after, attemptLedger, cloudShellWithdrawn, sourceInventory, beforeAvailability } = {}) {
    const before = phase === 'before-disarm';
    const started = now();
    need(before || phase === 'after-disarm', 'PHASE');
    need(Number.isSafeInteger(started) && started >= window.freezeAt && started < window.submitBy, 'WINDOW');
    need(!attempted.has(phase), 'ATTEMPT_USED');
    const { stageStart: forwardStarted, observed: forwardAt } = boundStage(forward, 'forward', trialScopeSha256, window.opensAt, started);
    const targetGroup = physical(forward, 'FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup');
    const webGroup = physical(forward, 'FirstOpenPlatformWebSecurityGroup', 'AWS::EC2::SecurityGroup');
    const tenantGroup = physical(forward, 'FirstOpenSharedTenantSecurityGroup', 'AWS::EC2::SecurityGroup');
    const sourceGroups = [webGroup, tenantGroup].sort();
    const ownedAt = utc(ownership?.observedAt);
    need(forwardStarted < window.freezeAt && physical(forward, 'FirstOpenPostgresDatabase', 'AWS::RDS::DBInstance') === dbName &&
      [targetGroup, ...sourceGroups].every(value => group.test(value ?? '')) && new Set([targetGroup, ...sourceGroups]).size === 3 &&
      ownership?.trialScopeSha256 === trialScopeSha256 && ownership.dbInstanceArn === dbArn && ownership.dbInstanceIdentifier === dbName &&
      /^db-[A-Z0-9]{16,32}$/.test(ownership.dbiResourceId ?? '') && ownership.logicalId === 'FirstOpenPostgresDatabase' &&
      ownership.ownerStackId === stack && ownership.installChangeSetArn === forward.changeSetArn &&
      ownership.installReadbackSha256 === forward.readbackSha256 && ownership.nameAbsentBeforeTrial === true &&
      ownership.createdByTrial === true && ownership.targetGroupId === targetGroup && ownership.status === 'available' &&
      ownership.deletionProtection === true && ownership.port === 5432 && isFirstOpenSharedRdsEndpoint(ownership.endpoint) &&
      isDigest(ownership.readbackSha256) && between(ownedAt, forwardAt, started), 'EXCLUSIVE_RDS_BINDING');
    const absentAt = checkSourceAbsent(attemptLedger, cloudShellWithdrawn, sourceInventory, trialScopeSha256, ownership, window, started);

    if (before) {
      need(beforeAvailability === undefined && after?.trialScopeSha256 === trialScopeSha256 && after.complete === true &&
        after.activeImports === 0 && Array.isArray(after.checkedExportNames) && new Set(after.checkedExportNames).size === 17 &&
        after.checkedExportNames.length === 17 && isDigest(after.readbackSha256) &&
        between(utc(after.observedAt), Math.max(window.freezeAt, ownedAt), started), 'EXPORT_READBACK');
    } else {
      const { stageStart: disarmStarted } = boundStage(after, 'disarm', trialScopeSha256, window.freezeAt, started);
      need(beforeProof && beforeProof.ownershipReadbackSha256 === ownership.readbackSha256 &&
        beforeProof.attemptLedgerSha256 === attemptLedger.readbackSha256 &&
        beforeProof.cloudShellWithdrawalSha256 === cloudShellWithdrawn.withdrawalSha256 &&
        beforeProof.sourceInventoryReadbackSha256 === sourceInventory.readbackSha256 &&
        beforeAvailability?.connectionReadbackSha256 === beforeProof.readbackSha256 &&
        beforeAvailability.ownershipReadbackSha256 === ownership.readbackSha256 &&
        beforeAvailability.dbiResourceId === ownership.dbiResourceId && beforeAvailability.deletionProtection === true &&
        isDigest(beforeAvailability.readbackSha256) && after.afterReadbackSha256 === beforeAvailability.readbackSha256 &&
        after.changeSetArn !== forward.changeSetArn && between(utc(beforeAvailability.observedAt), utc(beforeProof.observedAt), disarmStarted) &&
        physical(after, 'FirstOpenPostgresDatabase', 'AWS::RDS::DBInstance') === dbName &&
        physical(after, 'FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup') === targetGroup &&
        physical(after, 'FirstOpenPlatformWebSecurityGroup', 'AWS::EC2::SecurityGroup') === webGroup &&
        physical(after, 'FirstOpenSharedTenantSecurityGroup', 'AWS::EC2::SecurityGroup') === tenantGroup &&
        absentAt <= disarmStarted, 'DISARM_RECEIPT_CHAIN');
    }

    // Every attempted phase spends its read allowance, even when transport or validation fails.
    attempted.add(phase);
    const point = before ? 'noSourceBefore' : 'noSourceAfter';
    const ingress = read({ key: point + 'TargetIngress', service: 'ec2', action: 'describe-security-group-rules',
      parameters: { Filters: [{ Name: 'group-id', Values: [targetGroup] }] }, deadlineMs: window.submitBy });
    const ingressAt = now();
    need(between(ingressAt, started, window.submitBy - 1), 'WINDOW');
    checkedIngress(completePage(ingress, 'SecurityGroupRules'), targetGroup, before ? sourceGroups : []);
    const enis = read({ key: point + 'ClientsEni', service: 'ec2', action: 'describe-network-interfaces', parameters: {
      Filters: [{ Name: 'vpc-id', Values: [vpc] }, { Name: 'group-id', Values: sourceGroups }],
      IncludeManagedResources: true, MaxResults: 100,
    }, deadlineMs: window.submitBy });
    const observed = now();
    need(between(observed, ingressAt, window.submitBy - 1), 'WINDOW');
    need(completePage(enis, 'NetworkInterfaces').length === 0, 'CLIENT_ENI_PRESENT');
    const result = { source: 'verified-network-and-attempt-ledger', phase, trialScopeSha256, approvalSha256, approvedSourceScopeSha256,
      dbInstanceArn: dbArn, dbiResourceId: ownership.dbiResourceId, ownershipReadbackSha256: ownership.readbackSha256,
      afterReadbackSha256: after.readbackSha256, neverConnected: true, syntheticOnly: true, activeConsumers: 0, openDbConnections: 0,
      attemptLedgerSha256: attemptLedger.readbackSha256, cloudShellWithdrawalSha256: cloudShellWithdrawn.withdrawalSha256,
      sourceInventoryReadbackSha256: sourceInventory.readbackSha256,
      networkReadbackSha256: hash({ ingressReadbackSha256: hash(ingress), clientEniReadbackSha256: hash(enis),
        targetGroup, sourceGroups, ingressAt, observed }), observedAt: iso(observed) };
    const proof = Object.freeze({ ...result, readbackSha256: hash(result) });
    if (before) beforeProof = proof;
    return proof;
  }

  return Object.freeze({ prove });
}
