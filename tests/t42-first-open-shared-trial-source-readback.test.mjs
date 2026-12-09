import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256 as platformOnlyReviewSha256 } from '../ops/aws-sandbox/first-open-shared-platform-trial-review.mjs';
import { bindFirstOpenSharedTrialTiming } from '../ops/aws-sandbox/first-open-shared-trial-timing.mjs';
import { firstOpenSharedTrialSourceObservationScope as externalScope,
  readFirstOpenSharedTrialSourceWithdrawal as readWithdrawal } from '../ops/aws-sandbox/first-open-shared-trial-source-readback.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const sourceName = 'techlong-t42-rds-verify';
const targetGroupId = 'sg-11111111';
const sourceGroupId = 'sg-22222222';
const targetIngressRuleId = 'sgr-11111111';
const environmentId = 'environment-test-0001';
const eniId = 'eni-11111111';
const sessionId = 'session-test-000001';
const baselineGroupIds = ['sg-33333333', 'sg-44444444'];
const sha = value => createHash('sha256').update(value).digest('hex');
const json = value => Buffer.from(JSON.stringify(value));
const at = minutes => new Date(Date.parse('2026-11-29T16:00:00Z') + minutes * 60_000).toISOString();
const reviewBytes = json({ schema: 'techlong/t42-platform-trial-window-review/v1', state: 'PENDING_EXACT_TRIAL_APPROVAL',
  parentReviewSha256: 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5', platformOnlyReviewSha256,
  preflightReviewSha256: '9'.repeat(64), recordedAtLocal: '2026-11-29T10:40:00-05:00', opensAtLocal: '2026-11-29T11:00:00-05:00',
  windowUtc: { opensAt: at(0), freezeAt: at(20), submitBy: at(50), closesAt: at(120) },
  budgetUsd: 5, retentionMaxHoursAfterVerifiedExit: 24, installationAuthorized: false });
const trialScopeSha256 = sha(reviewBytes);
const trialTiming = bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256: trialScopeSha256 });
const evidence = { observedAt: at(9), readbackSha256: 'a'.repeat(64) };
const scoped = { account, region, vpcId, subnetId };
const targetEvidence = { ...evidence, ...scoped, dbArn: `arn:aws:rds:${region}:${account}:db:techlong-sandbox-control-pg16`,
  dbiResourceId: 'db-ABCDEFGHIJKLMNOPQRSTUV', status: 'available', instanceId: 'techlong-sandbox-control-pg16',
  ownerStackId: `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`,
  logicalId: 'FirstOpenPostgresDatabase', newForTrial: true, syntheticOnly: true, engine: 'postgres', engineVersion: '16.14',
  publiclyAccessible: false, port: 5432, host: 'techlong-sandbox-control-pg16.abcd1234.ca-central-1.rds.amazonaws.com',
  securityGroupId: targetGroupId, attachedSecurityGroupIds: [targetGroupId], securityGroupLogicalId: 'FirstOpenPostgresSecurityGroup',
  creationSha256: 'b'.repeat(64) };
const tcp = { protocol: 'tcp', fromPort: 5432, toPort: 5432 };
const inbound = (source, ruleId) => ({ GroupId: targetGroupId, GroupOwnerId: account, SecurityGroupRuleId: ruleId,
  IsEgress: false, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, ReferencedGroupInfo: { UserId: account, GroupId: source } });
const rules = () => ({ SecurityGroupRules: [inbound(baselineGroupIds[0], 'sgr-33333333'), inbound(baselineGroupIds[1], 'sgr-44444444'),
  { GroupId: targetGroupId, GroupOwnerId: account, SecurityGroupRuleId: 'sgr-55555555', IsEgress: true, IpProtocol: '-1', CidrIpv4: '0.0.0.0/0' }] });
const targetSelector = ['targetIngress', { Filters: [{ Name: 'group-id', Values: [targetGroupId] }] }];
const eniSelector = ['sourceEni', { NetworkInterfaceIds: [eniId], IncludeManagedResources: true }];
const groupSelector = ['sourceGroup', { GroupIds: [sourceGroupId] }];

function fixture(mode) {
  const created = Number(mode !== 'never-started');
  const active = Number(mode === 'complete');
  const calls = [];
  const responses = { targetIngress: rules, sourceGroup: () => ({ SecurityGroups: [] }), sourceEni: () => ({ NetworkInterfaces: [] }) };
  const input = { mode, trialScopeSha256, trialTiming, nowUtc: at(27), target: targetEvidence,
    expectedTargetIngressSourceGroupIds: baselineGroupIds,
    attemptLedger: { observedAt: at(23), readbackSha256: 'c'.repeat(64), trialScopeSha256, sourceActionsClosed: true,
      ambiguities: 0, sourceGroupCreates: created, targetIngressAuthorizations: active, environmentCreates: active,
      sessionsStarted: active, databaseConnections: 0, adminDatabaseConnections: 0 },
    read(key, params) { calls.push([key, params]); return responses[key](); } };
  if (mode === 'complete') {
    input.binding = { ...scoped, operatorArn, dbArn: targetEvidence.dbArn, dbiResourceId: targetEvidence.dbiResourceId,
      sourceGroupId, targetGroupId, targetIngressRuleId, environmentId, eniId, sessionId, trialScopeSha256 };
  } else if (mode === 'partial') {
    input.sourceGroup = { ...evidence, ...scoped, id: sourceGroupId, name: sourceName, newForTrial: true,
      creationSha256: 'd'.repeat(64), ingress: [], egress: [{ id: 'sgr-22222222', ...tcp, destinationGroupId: targetGroupId }] };
  } else {
    input.sourceGroupNameReadback = { ...evidence, ...scoped, trialScopeSha256, name: sourceName, absent: true };
  }
  return { input, calls, responses };
}

function attachApprovedExternalObservation(input) {
  const scope = externalScope(input);
  input.consoleAttestationApproval = json({ schema: 'techlong/t42-trial-cloudshell-independent-observation-approval/v1',
    state: 'USER_APPROVED_SOURCE_OBSERVATION', scope, approvedAt: at(24), expiresAt: at(99) });
  input.consoleAttestationApprovalSha256 = sha(input.consoleAttestationApproval);
  input.consoleAttestation = { schema: 'techlong/t42-trial-cloudshell-independent-observation/v1',
    approvalSha256: input.consoleAttestationApprovalSha256, scopeSha256: sha(json(scope)),
    attemptLedgerSha256: input.attemptLedger.readbackSha256, observedAt: at(25), evidenceSha256: 'e'.repeat(64),
    independent: true, complete: true, environment: { id: scope.environmentId, state: 'absent' },
    ...(scope.sessionId ? { session: { id: scope.sessionId, state: 'closed' } } : { managedEni: { matches: 0 } }) };
}

test('with no known IDs the original scope cannot yield a zero-inventory CloudShell result', () => {
  const { input, calls } = fixture('never-started');
  assert.ok(trialTiming);
  assert.throws(() => readWithdrawal(input), error => {
    assert.match(error.message, /EXTERNAL_APPROVAL_REQUIRED/);
    assert.deepEqual(error.missingSelectors, ['named-environment-inventory', 'named-source-managed-eni-inventory']);
    return true;
  });
  attachApprovedExternalObservation(input);
  delete input.consoleAttestation.managedEni;
  assert.throws(() => readWithdrawal(input), /EXTERNAL_OBSERVATION_UNCONFIRMED/);
  assert.deepEqual(calls, []);
});

test('never-started uses a durable no-attempt ledger, prior in-window name read, and exact legacy target ingress', () => {
  const { input, calls } = fixture('never-started');
  attachApprovedExternalObservation(input);
  const proof = readWithdrawal(input);
  assert.equal(proof.eniAbsent, true);
  assert.equal(proof.trialScopeSha256, trialScopeSha256);
  assert.deepEqual(calls, [targetSelector]);
  delete input.sourceGroupNameReadback;
  assert.throws(() => readWithdrawal(input), /SOURCE_NAME_PRECREATE_EVIDENCE_REQUIRED/);
  input.attemptLedger.ambiguities = 1;
  assert.throws(() => readWithdrawal(input), /ATTEMPT_LEDGER/);
  assert.deepEqual(calls, [targetSelector]);
});

test('complete withdrawal reads only the exact managed ENI and temporary group plus the exact RDS group', () => {
  const { input, calls, responses } = fixture('complete');
  attachApprovedExternalObservation(input);
  responses.sourceEni = () => { throw Object.assign(Error('typed provider response'), { awsErrorCode: 'InvalidNetworkInterfaceID.NotFound' }); };
  responses.sourceGroup = () => { throw Object.assign(Error('typed provider response'), { awsErrorCode: 'InvalidGroup.NotFound' }); };
  const proof = readWithdrawal(input);
  assert.equal(proof.targetIngressAbsent, true);
  assert.deepEqual(calls, [eniSelector, groupSelector, targetSelector]);
  responses.sourceEni = () => ({ NetworkInterfaces: [{ NetworkInterfaceId: eniId, VpcId: vpcId, SubnetId: 'subnet-00000000000000000' }] });
  assert.throws(() => readWithdrawal(input), /PROVIDER_RESOURCE_BINDING/);
  responses.sourceEni = () => { throw Object.assign(Error('no authorization'), { awsErrorCode: 'UnauthorizedOperation' }); };
  assert.throws(() => readWithdrawal(input), /no authorization/);
});

test('partial removal rejects unfinished pagination and any additional or modified ingress', () => {
  const { input, calls, responses } = fixture('partial');
  attachApprovedExternalObservation(input);
  assert.equal(readWithdrawal(input).sourceGroupAbsent, true);
  assert.deepEqual(calls, [groupSelector, targetSelector]);
  responses.targetIngress = () => ({ ...rules(), NextToken: 'another-page' });
  assert.throws(() => readWithdrawal(input), /INCOMPLETE_PROVIDER_RESPONSE/);
  responses.targetIngress = () => ({ SecurityGroupRules: [...rules().SecurityGroupRules, inbound(sourceGroupId, targetIngressRuleId)] });
  assert.throws(() => readWithdrawal(input), /TARGET_INGRESS_NOT_RESTORED/);
  responses.targetIngress = () => { const response = rules(); response.SecurityGroupRules[0].FromPort = 443; return response; };
  assert.throws(() => readWithdrawal(input), /TARGET_INGRESS_NOT_RESTORED/);
});

test('an otherwise valid external receipt cannot cross release ledger, approved scope, or window', () => {
  const { input, calls } = fixture('complete');
  attachApprovedExternalObservation(input);
  input.consoleAttestation.attemptLedgerSha256 = '1'.repeat(64);
  assert.throws(() => readWithdrawal(input), /EXTERNAL_OBSERVATION_UNCONFIRMED/);
  attachApprovedExternalObservation(input);
  input.binding.sessionId = 'session-other-00001';
  assert.throws(() => readWithdrawal(input), /EXTERNAL_APPROVAL_REQUIRED/);
  attachApprovedExternalObservation(input);
  input.nowUtc = at(120);
  assert.throws(() => readWithdrawal(input), /WINDOW/);
  assert.deepEqual(calls, []);
});
