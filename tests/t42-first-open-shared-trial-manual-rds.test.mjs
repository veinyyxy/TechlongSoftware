import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  bindFirstOpenSharedTrialManualRdsSource, projectFirstOpenSharedTrialManualRdsReceipt,
  FIRST_OPEN_SHARED_TRIAL_MANUAL_RDS_SCHEMA as schema,
  FIRST_OPEN_SHARED_TRIAL_RDS_CA_SHA256 as caSha256,
  FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL_SHA256 as querySha256,
} from '../ops/aws-sandbox/first-open-shared-trial-manual-rds.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const trialScopeSha256 = sha('manual test window');
const approvalSha256 = sha('manual supplemental approval');
const approvedSourceScopeSha256 = sha('manual source scope');
const account = '402010193138';
const region = 'ca-central-1';
const dbInstanceArn = `arn:aws:rds:${region}:${account}:db:techlong-sandbox-control-pg16`;
const dbiResourceId = 'db-ABCDEFGHIJKLMNOPQRSTUV1234';
const endpoint = 'techlong-sandbox-control-pg16.abcdefghij.ca-central-1.rds.amazonaws.com';
const targetGroupId = 'sg-00000000000000001';
const sourceGroupId = 'sg-00000000000000002';
const targetIngressRuleId = 'sgr-00000000000000003';
const eniId = 'eni-00000000000000004';
const sessionId = 'fixture-session-one';
const window = {
  opensAt: Date.parse('2026-11-29T16:00:00Z'), freezeAt: Date.parse('2026-11-29T16:20:00Z'),
  submitBy: Date.parse('2026-11-29T16:50:00Z'), closesAt: Date.parse('2026-11-29T18:00:00Z'),
};
const ownership = { trialScopeSha256, dbInstanceArn, dbiResourceId, readbackSha256: sha('owned physical RDS'),
  observedAt: '2026-11-29T16:10:00.000Z', status: 'available', deletionProtection: true, createdByTrial: true,
  nameAbsentBeforeTrial: true, endpoint, targetGroupId, port: 5432 };
const binding = { account, region, vpcId: 'vpc-011dab69fff93972b', subnetId: 'subnet-023b1a81311709ed3',
  operatorArn: `arn:aws:iam::${account}:user/techlong-sandbox-dev`, dbArn: dbInstanceArn, dbiResourceId, sourceGroupId,
  targetGroupId, targetIngressRuleId, environmentId: 'fixture-environment-one', eniId, sessionId, trialScopeSha256 };
const sourceInputs = { binding, bindingSha256: hash(binding), ownership, trialScopeSha256, window,
  now: Date.parse('2026-11-29T16:19:00.000Z') };

function projectInputs(phase = 'before-disarm') {
  const retainedSource = bindFirstOpenSharedTrialManualRdsSource(sourceInputs);
  let after = { trialScopeSha256, complete: true, activeImports: 0, observedAt: '2026-11-29T16:23:00.000Z',
    readbackSha256: sha('Cell Original and exports') };
  let ingressReadback;
  if (phase === 'after-disarm') {
    after = { trialScopeSha256, state: 'confirmed', stackStatus: 'UPDATE_COMPLETE',
      changeSetArn: `arn:aws:cloudformation:${region}:${account}:changeSet/t42p-20261129-1100-disarm/fixture`,
      observedAt: '2026-11-29T16:30:00.000Z', readbackSha256: sha('confirmed disarm') };
    ingressReadback = { trialScopeSha256, dbiResourceId, targetGroupId, sourceGroupId, targetIngressRuleId, soleIngress: true,
      afterReadbackSha256: after.readbackSha256, observedAt: '2026-11-29T16:32:00.000Z', readbackSha256: sha('bound ingress observation') };
  }
  const receipt = { schema, trialScopeSha256, phase, dbInstanceArn, dbiResourceId, host: endpoint, port: 5432,
    sourceBindingSha256: retainedSource.readbackSha256, sessionId, eniId, targetGroupId, afterReadbackSha256: after.readbackSha256,
    database: 'techlong_control', login: 'techlongadmin', role: 'techlongadmin', serverVersionNum: 160014, sslmode: 'verify-full',
    tlsVerified: true, inRecovery: false, statsVisible: true, readOnly: true, caSha256, querySha256, openClientSessions: 0,
    observedAt: '2026-11-29T11:34:01.1234567-05:00', observerClosed: true, observerClosedAt: '2026-11-29T11:34:02.9876543-05:00',
    ...(ingressReadback && { ingressReadbackSha256: ingressReadback.readbackSha256 }) };
  return { receipt, phase, ownership, retainedSource, after, ingressReadback, trialScopeSha256, approvalSha256,
    approvedSourceScopeSha256, window, now: Date.parse('2026-11-29T16:35:00Z') };
}

test('binds the original CloudShell session, ENI, and exact target to an already observed new RDS', () => {
  const result = bindFirstOpenSharedTrialManualRdsSource(sourceInputs);
  assert.deepEqual(result.binding, binding);
  assert.equal(result.endpoint, endpoint);
  assert.equal(result.ownershipReadbackSha256, ownership.readbackSha256);
  const { readbackSha256, ...proof } = result;
  assert.equal(readbackSha256, hash(proof));
  assert(Object.isFrozen(result.binding));
  assert.throws(() => bindFirstOpenSharedTrialManualRdsSource({ ...sourceInputs, now: window.freezeAt }), /SOURCE_WINDOW/);
  assert.throws(() => bindFirstOpenSharedTrialManualRdsSource({ ...sourceInputs, ownership: { ...ownership, createdByTrial: false } }), /OWNERSHIP/);
  const changed = { ...binding, targetGroupId: 'sg-00000000000000024' };
  assert.throws(() => bindFirstOpenSharedTrialManualRdsSource({ ...sourceInputs, binding: changed, bindingSha256: hash(changed) }), /SOURCE_IDENTITY/);
});

test('projects a zero-client-session receipt into the resource readback contract and retains measured closure', () => {
  const input = projectInputs();
  const result = projectFirstOpenSharedTrialManualRdsReceipt(input);
  assert.equal(result.source, 'approved-database-observation');
  assert.equal(result.approvedSourceScopeSha256, approvedSourceScopeSha256);
  assert.equal(result.approvalSha256, approvalSha256);
  assert.equal(result.statsVisibility, 'all-client-sessions');
  assert.equal(result.openDbConnections, 0);
  assert.equal(result.activeConsumers, 0);
  assert.equal(result.sourceBindingSha256, input.retainedSource.readbackSha256);
  assert.equal(result.afterReadbackSha256, input.after.readbackSha256);
  assert.equal(result.observedAt, '2026-11-29T16:34:01.123Z');
  assert.equal(result.observerClosedAt, '2026-11-29T16:34:02.987Z');
  assert.match(result.observerCloseReadbackSha256, /^[a-f0-9]{64}$/);
  assert.equal(querySha256, '76dbcc6da900fd9b4dcad70ea1a53eabc9fadaa606ae1b71ec56544c543ae83f');
  assert.equal('binding' in result, false);
});

test('rejects nonzero count, wrong PostgreSQL identity, unreadable stats or unconfirmed TLS', () => {
  const input = projectInputs();
  for (const wrong of [
    { openClientSessions: 1 }, { login: 'postgres' }, { role: 'postgres' }, { database: 'postgres' },
    { serverVersionNum: 160015 }, { sslmode: 'require' }, { tlsVerified: false }, { inRecovery: true },
    { statsVisible: false }, { readOnly: false }, { caSha256: sha('other CA') }, { querySha256: sha('different query') },
  ]) {
    assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, receipt: { ...input.receipt, ...wrong } }), /ZERO_CLIENT_SESSIONS/);
  }
});

test('rejects another execution, predecessor, endpoint, or any credential-bearing input', () => {
  const input = projectInputs();
  for (const wrong of [
    { dbiResourceId: 'db-ABCDEFGHIJKLMNOPQRSTUV1235' }, { host: 'techlong-sandbox-control-pg16.abcdefghik.ca-central-1.rds.amazonaws.com' },
    { sessionId: 'fixture-session-two' }, { eniId: 'eni-00000000000000005' }, { targetGroupId: sourceGroupId },
    { sourceBindingSha256: sha('wrong source digest') }, { trialScopeSha256: sha('wrong window') },
    { phase: 'after-disarm' }, { afterReadbackSha256: sha('wrong predecessor') }, { password: 'fixture-not-authorized' },
  ]) {
    assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, receipt: { ...input.receipt, ...wrong } }), /RECEIPT_BINDING/);
  }
  assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, retainedSource: { ...input.retainedSource,
    endpoint: 'wrong-source' } }), /RETAINED_SOURCE/);
});

test('requires a real closed observation inside the window and after the predecessor', () => {
  const input = projectInputs();
  for (const wrong of [
    { observedAt: '2026-11-29T16:22:59Z' }, { observerClosed: false }, { observerClosedAt: '2026-11-29T16:36:00Z' },
    { observerClosedAt: '2026-11-29T16:33:00Z' }, { observedAt: '2026-11-31T16:34:00Z' },
  ]) {
    assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, receipt: { ...input.receipt, ...wrong } }), /OBSERVER_CLOSURE/);
  }
  assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, now: window.submitBy }), /OBSERVATION_WINDOW/);
  assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, after: { ...input.after, activeImports: 1 } }), /PREDECESSOR/);
  assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, approvalSha256: trialScopeSha256 }), /APPROVAL/);
});

test('requires the disarm confirmation and exactly bound independent ingress evidence before second count', () => {
  const input = projectInputs('after-disarm');
  const result = projectFirstOpenSharedTrialManualRdsReceipt(input);
  assert.equal(result.afterReadbackSha256, input.after.readbackSha256);
  assert.equal(result.ingressReadbackSha256, input.ingressReadback.readbackSha256);
  assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, ingressReadback: undefined }), /INGRESS_READBACK/);
  assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, after: { ...input.after, state: 'acknowledged' } }), /PREDECESSOR/);
  for (const wrong of [
    { sourceGroupId: targetGroupId }, { soleIngress: false }, { afterReadbackSha256: sha('other stage') },
    { observedAt: '2026-11-29T16:29:00Z' }, { observedAt: '2026-11-29T16:34:02Z' },
  ]) {
    assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, ingressReadback: { ...input.ingressReadback, ...wrong } }), /INGRESS_READBACK/);
  }
  assert.throws(() => projectFirstOpenSharedTrialManualRdsReceipt({ ...input, receipt: { ...input.receipt,
    ingressReadbackSha256: sha('other rule digest') } }), /RECEIPT_BINDING/);
});
