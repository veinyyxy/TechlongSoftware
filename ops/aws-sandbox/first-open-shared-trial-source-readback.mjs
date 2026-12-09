import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  verifyFirstOpenSharedCloudShellNeverStarted, verifyFirstOpenSharedCloudShellPartialWithdrawal,
  verifyFirstOpenSharedCloudShellWithdrawal,
} from './first-open-shared-cloudshell-candidate.mjs';
import { resolveFirstOpenSharedTrialTiming } from './first-open-shared-trial-timing.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const dbArn = `arn:aws:rds:${region}:${account}:db:techlong-sandbox-control-pg16`;
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const sourceName = 'techlong-t42-rds-verify';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ? Date.parse(value) : NaN;
const ec2Id = (value, prefix) => typeof value === 'string' && new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`).test(value);
const consoleId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(value);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value));

export const firstOpenSharedTrialSourceReadbackSelectors = Object.freeze({
  sourceGroup: Object.freeze({ service: 'ec2', action: 'describe-security-groups' }),
  targetIngress: Object.freeze({ service: 'ec2', action: 'describe-security-group-rules' }),
  sourceEni: Object.freeze({ service: 'ec2', action: 'describe-network-interfaces' }),
});

function need(condition, reason, selectors) {
  if (!condition) {
    const error = Error(`T42_TRIAL_SOURCE_READBACK_${reason}`);
    if (selectors) error.missingSelectors = selectors;
    throw error;
  }
}

function sourceResources({ mode, binding, target, sourceGroup, targetIngress, environment, eni, trialScopeSha256 }) {
  need(digest(trialScopeSha256) && ['complete', 'partial', 'never-started'].includes(mode) &&
    target?.dbArn === dbArn && /^db-[A-Z0-9]{16,32}$/.test(target.dbiResourceId) && ec2Id(target.securityGroupId, 'sg'), 'TARGET_BINDING');
  const targetGroupId = target.securityGroupId;
  const ids = mode === 'complete' ? {
    sourceGroupId: binding?.sourceGroupId, ruleId: binding?.targetIngressRuleId,
    environmentId: binding?.environmentId, eniId: binding?.eniId, sessionId: binding?.sessionId,
  } : {
    sourceGroupId: sourceGroup?.id ?? null, ruleId: targetIngress?.id ?? null,
    environmentId: environment?.id ?? null, eniId: eni?.id ?? null, sessionId: null,
  };
  const { sourceGroupId, ruleId, environmentId, eniId, sessionId } = ids;
  need((sourceGroupId === null || (ec2Id(sourceGroupId, 'sg') && sourceGroupId !== targetGroupId)) &&
    (ruleId === null || (sourceGroupId && ec2Id(ruleId, 'sgr'))) &&
    (environmentId === null ? eniId === null : (ruleId && consoleId(environmentId) && ec2Id(eniId, 'eni'))) &&
    (mode === 'complete' ? consoleId(sessionId) && Boolean(environmentId) :
      mode === 'partial' ? Boolean(sourceGroupId) : sourceGroupId === null), 'RESOURCE_BINDING');
  if (mode === 'complete') {
    need(binding.account === account && binding.region === region && binding.operatorArn === operatorArn &&
      binding.vpcId === vpcId && binding.subnetId === subnetId && binding.trialScopeSha256 === trialScopeSha256 &&
      binding.dbArn === dbArn && binding.dbiResourceId === target.dbiResourceId && binding.targetGroupId === targetGroupId, 'LIVE_BINDING');
  }
  return { ...ids, targetGroupId };
}

/** The parent review has no independent CloudShell read, nor an ENI selector when no ENI was identified. */
export function firstOpenSharedTrialSourceObservationScope(input = {}) {
  const { environmentId, eniId, sessionId } = sourceResources(input);
  const selectors = [environmentId === null ? 'named-environment-inventory' : 'exact-environment-id'];
  if (sessionId !== null) selectors.push('exact-session-id');
  if (eniId === null) selectors.push('named-source-managed-eni-inventory');
  return { trialScopeSha256: input.trialScopeSha256, account, region, operatorArn, vpcId, subnetId, sourceName,
    dbArn, dbiResourceId: input.target.dbiResourceId, targetGroupId: input.target.securityGroupId,
    environmentId, sessionId, selectors, maximumObservations: 1, readOnly: true };
}

function verifyExternalRead({ scope, attemptLedger, consoleAttestation, consoleAttestationApproval,
  consoleAttestationApprovalSha256, endedAt, now, closesAt }) {
  const bytes = consoleAttestationApproval;
  let approval;
  if (bytes instanceof Uint8Array && digest(consoleAttestationApprovalSha256) && sha(bytes) === consoleAttestationApprovalSha256) {
    try { approval = JSON.parse(Buffer.from(bytes)); } catch { /* Unknown approval stays ineligible. */ }
  }
  const approvedAt = utc(approval?.approvedAt);
  const expiresAt = utc(approval?.expiresAt);
  need(approval?.schema === 'techlong/t42-trial-cloudshell-independent-observation-approval/v1' &&
    approval.state === 'USER_APPROVED_SOURCE_OBSERVATION' && isDeepStrictEqual(approval.scope, scope) &&
    approvedAt <= now && now < expiresAt && expiresAt <= closesAt, 'EXTERNAL_APPROVAL_REQUIRED', scope.selectors);
  const attestedAt = utc(consoleAttestation?.observedAt);
  const { environmentId, sessionId, selectors } = scope;
  need(consoleAttestation?.schema === 'techlong/t42-trial-cloudshell-independent-observation/v1' &&
    consoleAttestation.approvalSha256 === consoleAttestationApprovalSha256 &&
    consoleAttestation.attemptLedgerSha256 === attemptLedger.readbackSha256 &&
    consoleAttestation.scopeSha256 === hash(scope) && digest(consoleAttestation.evidenceSha256) &&
    consoleAttestation.independent === true && consoleAttestation.complete === true &&
    attestedAt >= Math.max(endedAt, approvedAt) && attestedAt <= now &&
    isDeepStrictEqual(consoleAttestation.environment, { id: environmentId, state: 'absent' }) &&
    (sessionId === null ? consoleAttestation.session === undefined :
      isDeepStrictEqual(consoleAttestation.session, { id: sessionId, state: 'closed' })) &&
    (selectors.includes('named-source-managed-eni-inventory') ?
      isDeepStrictEqual(consoleAttestation.managedEni, { matches: 0 }) : consoleAttestation.managedEni === undefined),
  'EXTERNAL_OBSERVATION_UNCONFIRMED', selectors);
}

function collection(response, field) {
  need(response && response.NextToken == null && Array.isArray(response[field]), 'INCOMPLETE_PROVIDER_RESPONSE');
  return response[field];
}

function readAbsent(read, key, parameters, field, absentCode, matchesScope) {
  let response;
  try { response = read(key, parameters); }
  catch (error) {
    if (error?.awsErrorCode === absentCode) return hash({ awsErrorCode: absentCode });
    throw error;
  }
  const rows = collection(response, field);
  need(rows.every(matchesScope), 'PROVIDER_RESOURCE_BINDING');
  need(rows.length === 0, 'RESOURCE_STILL_PRESENT');
  return hash(response);
}

/** Project independent bounded readback into the existing CloudShell withdrawal gate. */
export function readFirstOpenSharedTrialSourceWithdrawal(input = {}) {
  const { mode, read, target, binding, sourceGroup, targetIngress, environment, eni, sourceGroupNameReadback,
    expectedTargetIngressSourceGroupIds, attemptLedger, consoleAttestation, consoleAttestationApproval,
    consoleAttestationApprovalSha256, trialScopeSha256, trialTiming, nowUtc, readIndependentSource } = input;
  const manual = typeof readIndependentSource === 'function';
  const time = resolveFirstOpenSharedTrialTiming(trialScopeSha256, trialTiming);
  const readNow = typeof nowUtc === 'function' ? nowUtc : () => nowUtc;
  const opensAt = utc(time?.opensAt);
  const closesAt = utc(time?.closesAt);
  const now = utc(readNow());
  need(time?.platformOnly === true && now >= opensAt && now < closesAt && typeof read === 'function', 'WINDOW');
  const { sourceGroupId, ruleId, environmentId, eniId, sessionId, targetGroupId } = sourceResources(input);
  const endedAt = utc(attemptLedger?.observedAt);
  const expectedInboundCount = manual && expectedTargetIngressSourceGroupIds?.length === 0 ? 0 : 2;
  need(digest(attemptLedger?.readbackSha256) && attemptLedger.trialScopeSha256 === trialScopeSha256 &&
    attemptLedger.sourceActionsClosed === true && endedAt >= opensAt && endedAt <= now && attemptLedger.ambiguities === 0 &&
    attemptLedger.sourceGroupCreates === Number(sourceGroupId !== null) &&
    attemptLedger.targetIngressAuthorizations === Number(ruleId !== null) &&
    attemptLedger.environmentCreates === Number(environmentId !== null) &&
    attemptLedger.sessionsStarted === Number(sessionId !== null) &&
    [0, 1, 2, 3].includes(attemptLedger.databaseConnections) && [0, 1].includes(attemptLedger.adminDatabaseConnections) &&
    (sessionId !== null || (attemptLedger.databaseConnections === 0 && attemptLedger.adminDatabaseConnections === 0)), 'ATTEMPT_LEDGER');
  need(Array.isArray(expectedTargetIngressSourceGroupIds) && expectedTargetIngressSourceGroupIds.length === expectedInboundCount &&
    new Set(expectedTargetIngressSourceGroupIds).size === expectedInboundCount && expectedTargetIngressSourceGroupIds.every(id =>
      ec2Id(id, 'sg') && id !== targetGroupId && id !== sourceGroupId), 'TARGET_INGRESS_BASELINE');
  if (sourceGroupId === null) {
    const readAt = utc(sourceGroupNameReadback?.observedAt);
    need(readAt >= opensAt && readAt <= (manual && mode === 'never-started' ? now : endedAt) && digest(sourceGroupNameReadback.readbackSha256) &&
      sourceGroupNameReadback.trialScopeSha256 === trialScopeSha256 && sourceGroupNameReadback.account === account &&
      sourceGroupNameReadback.region === region && sourceGroupNameReadback.vpcId === vpcId &&
      sourceGroupNameReadback.name === sourceName && sourceGroupNameReadback.absent === true,
    'SOURCE_NAME_PRECREATE_EVIDENCE_REQUIRED', ['same-window-precreate-source-name-and-vpc']);
  }
  const scope = firstOpenSharedTrialSourceObservationScope(input);
  if (manual) need(consoleAttestation === undefined && consoleAttestationApproval === undefined &&
    consoleAttestationApprovalSha256 === undefined, 'MANUAL_PROVIDER_EVIDENCE_ONLY');
  else verifyExternalRead({ scope, attemptLedger, consoleAttestation,
    consoleAttestationApproval, consoleAttestationApprovalSha256, endedAt, now, closesAt });

  const eniReadbackSha256 = eniId === null ? null : readAbsent(read, 'sourceEni',
    { NetworkInterfaceIds: [eniId], IncludeManagedResources: true }, 'NetworkInterfaces', 'InvalidNetworkInterfaceID.NotFound',
    row => row?.NetworkInterfaceId === eniId && row.VpcId === vpcId && row.SubnetId === subnetId);
  const sourceGroupReadbackSha256 = sourceGroupId === null ? sourceGroupNameReadback.readbackSha256 : readAbsent(read, 'sourceGroup',
    { GroupIds: [sourceGroupId] }, 'SecurityGroups', 'InvalidGroup.NotFound',
    row => row?.GroupId === sourceGroupId && row.OwnerId === account && row.GroupName === sourceName && row.VpcId === vpcId);
  const response = read('targetIngress', { Filters: [{ Name: 'group-id', Values: [targetGroupId] }] });
  const rules = collection(response, 'SecurityGroupRules');
  need(rules.every(rule => rule?.GroupId === targetGroupId && rule.GroupOwnerId === account &&
    ec2Id(rule.SecurityGroupRuleId, 'sgr') && rule.SecurityGroupRuleId !== ruleId && typeof rule.IsEgress === 'boolean') &&
    new Set(rules.map(rule => rule.SecurityGroupRuleId)).size === rules.length, 'TARGET_RULE_BINDING');
  const inbound = rules.filter(rule => !rule.IsEgress);
  need(inbound.length === expectedInboundCount && expectedTargetIngressSourceGroupIds.every(id => inbound.some(rule =>
    rule.ReferencedGroupInfo?.GroupId === id && rule.ReferencedGroupInfo.UserId === account &&
    (rule.ReferencedGroupInfo.VpcId === undefined || rule.ReferencedGroupInfo.VpcId === vpcId) &&
    !rule.ReferencedGroupInfo.VpcPeeringConnectionId && rule.IpProtocol === 'tcp' &&
    rule.FromPort === 5432 && rule.ToPort === 5432 && !rule.CidrIpv4 && !rule.CidrIpv6 && !rule.PrefixListId)), 'TARGET_INGRESS_NOT_RESTORED');

  const independent = manual ? readIndependentSource({ scope, endedAt: attemptLedger.observedAt, afterCleanupAt: readNow() }) : consoleAttestation;
  const independentSha256 = manual ? independent?.readbackSha256 : independent.evidenceSha256;
  const observedAt = readNow();
  need(utc(observedAt) >= now && utc(observedAt) < closesAt, 'WINDOW');
  if (manual) {
    need(independent?.trialScopeSha256 === trialScopeSha256 && independent.independent === true && independent.complete === true &&
      digest(independentSha256) && utc(independent.observedAt) >= endedAt && utc(independent.observedAt) <= utc(observedAt) &&
      (environmentId === null ? isDeepStrictEqual(independent.managedEni, { matches: 0 }) :
        isDeepStrictEqual(independent.environment, { id: environmentId, state: 'absent' })) &&
      (sessionId === null ? independent.session === undefined : isDeepStrictEqual(independent.session, { id: sessionId, state: 'closed' })),
    'INDEPENDENT_PROVIDER_EVIDENCE_UNCONFIRMED');
  }
  const evidence = { consoleAttestationSha256: hash(independent), eniReadbackSha256: eniReadbackSha256 ?? independentSha256, sourceGroupReadbackSha256,
    targetIngressReadbackSha256: hash(response) };
  const absent = (id, prior) => ({ id, state: 'absent', ...(prior && { priorReadbackSha256: prior.readbackSha256 }) });
  const observation = { observedAt, independent: true, ...evidence };
  if (mode === 'complete') {
    Object.assign(observation, { bindingSha256: hash(binding), session: independent.session,
      environment: absent(environmentId), eni: absent(eniId), sourceGroup: absent(sourceGroupId),
      targetIngress: { ...absent(ruleId), targetGroupId } });
  } else {
    Object.assign(observation, { trialScopeSha256, account, region, operatorArn, vpcId, subnetId, sourceName, dbArn,
      dbiResourceId: target.dbiResourceId, targetGroupId, attemptLedger,
      sourceGroupMatches: 0, environmentMatches: 0, managedEniMatches: 0, targetIngressMatches: 0,
      ...(sourceGroup && { sourceGroup: absent(sourceGroupId, sourceGroup) }),
      ...(targetIngress && { targetIngress: { ...absent(ruleId, targetIngress), targetGroupId } }),
      ...(environment && { environment: absent(environmentId, environment), eni: absent(eniId, eni) }) });
  }
  observation.readbackSha256 = hash(observation);
  const verify = { complete: verifyFirstOpenSharedCloudShellWithdrawal, partial: verifyFirstOpenSharedCloudShellPartialWithdrawal,
    'never-started': verifyFirstOpenSharedCloudShellNeverStarted }[mode];
  return verify({ ...input, observation, nowUtc: observedAt });
}
