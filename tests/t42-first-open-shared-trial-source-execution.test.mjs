import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFirstOpenSharedTrialPreflightReview } from '../ops/aws-sandbox/first-open-shared-trial-preflight.mjs';
import { bindFirstOpenSharedTrialTiming } from '../ops/aws-sandbox/first-open-shared-trial-timing.mjs';
import { createFirstOpenSharedTrialSourceExecution } from '../ops/aws-sandbox/first-open-shared-trial-source-execution.mjs';
import { firstOpenSharedTrialBootstrap as bootstrap } from '../ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs';
import { createFirstOpenSharedTrialWindowReview } from '../ops/aws-sandbox/first-open-shared-trial-window.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = mark => mark.repeat(64);
const opens = Date.parse('2026-11-29T16:00:00.000Z');
const minute = 60_000;
const scope = {
  account: '402010193138', region: 'ca-central-1', operatorArn: 'arn:aws:iam::402010193138:user/techlong-sandbox-dev',
  dbArn: 'arn:aws:rds:ca-central-1:402010193138:db:techlong-sandbox-control-pg16', dbiResourceId: 'db-' + 'A'.repeat(24),
  vpcId: 'vpc-011dab69fff93972b', subnetId: 'subnet-023b1a81311709ed3',
};
const name = 'techlong-t42-rds-verify';
const sourceGroupId = 'sg-12345678';
const targetGroupId = 'sg-23456789';
const defaultEgressRuleId = 'sgr-12345678';
const sourceEgressRuleId = 'sgr-23456789';
const targetIngressRuleId = 'sgr-34567890';
const environmentId = 'env-known-once';
const sessionId = 'session-known-once';
const eniId = 'eni-12345678';
const host = 'techlong-sandbox-control-pg16.fixture.ca-central-1.rds.amazonaws.com';
const credentialArn = 'arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-synthetic-one';
const credentialVersionId = 'f'.repeat(32);
const tls = { sslmode: 'verify-full', caSha256: '7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f' };

function fixture(overrides = {}) {
  const preflightReviewBytes = createFirstOpenSharedTrialPreflightReview({ opensAtLocal: '2026-11-29T11:00:00-05:00',
    recordedAtLocal: '2026-11-29T10:40:00-05:00' });
  const reviewBytes = createFirstOpenSharedTrialWindowReview({ preflightReviewBytes });
  const trialScopeSha256 = sha(reviewBytes);
  const trialTiming = bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256: trialScopeSha256 });
  const target = { ...scope, newForTrial: true, syntheticOnly: true, creationSha256: digest('a'), securityGroupId: targetGroupId,
    host, masterUsername: bootstrap.administrator, masterUserSecretStatus: 'active', masterUserSecretArn: credentialArn };
  const binding = { ...scope, trialScopeSha256, sourceGroupId, targetGroupId, targetIngressRuleId, environmentId, sessionId, eniId };
  let time = opens + minute;
  let plan;
  const attempts = [];
  const receipts = [];
  const ec2 = [];
  const console = [];
  const invocations = [];
  const execution = createFirstOpenSharedTrialSourceExecution({ sourceOperationsAuthorized: true, trialScopeSha256, trialTiming,
    now: () => time, target, renderForward: () => plan,
    claimAttempt: value => { attempts.push(value); return true; }, recordResult: value => { receipts.push(value); },
    callEc2: async request => {
      assert.equal(attempts.at(-1).stage, request.stage);
      ec2.push(request);
      switch (request.action) {
        case 'create-security-group': return { GroupId: sourceGroupId };
        case 'authorize-security-group-egress': return { Return: true, SecurityGroupRules: [{ GroupId: sourceGroupId, IsEgress: true,
          SecurityGroupRuleId: sourceEgressRuleId }] };
        case 'authorize-security-group-ingress': return { Return: true, SecurityGroupRules: [{ GroupId: targetGroupId, IsEgress: false,
          SecurityGroupRuleId: targetIngressRuleId }] };
        default: return { Return: true };
      }
    },
    callConsole: async request => {
      console.push(request);
      return { confirmed: true, environmentId, sessionId };
    },
    readSecretMetadata: async request => {
      assert.equal(request.action, 'describe-secret');
      assert.deepEqual(request.parameters, { SecretId: credentialArn });
      return { ARN: credentialArn, VersionIdsToStages: { [credentialVersionId]: ['AWSCURRENT'] }, SecretString: 'fixture-not-a-real-secret' };
    },
    callBootstrap: async request => {
      invocations.push(request);
      return { requestSha256: request.requestSha256, tlsVerified: true, administratorConnectionClosed: true,
        leastPrivilegeVerified: true, outcome: 'confirmed-synthetic-logins', secret: 'fixture-not-a-real-secret' };
    }, ...overrides });
  function forward(stage, next, extra = {}) {
    plan = { status: 'REVIEW_CLOUDSHELL_ACTION', stage, next, ...extra };
    return execution.executeForward({ bootstrapAuthorization: { credentialArn, credentialVersionId, executionApprovalSha256: digest('b') },
      targetIngress: { id: targetIngressRuleId },
      eni: { id: eniId, environmentId }, environment: { eniId } });
  }
  return { execution, forward, move: offset => { time = opens + offset * minute; }, binding, attempts, receipts, ec2, console, invocations };
}

async function reachEnvironment(f) {
  await f.execution.readBootstrapVersion();
  await f.forward('create-source-group', { name, vpcId: scope.vpcId });
  await f.forward('revoke-default-egress', { sourceGroupId, ruleId: defaultEgressRuleId });
  await f.forward('allow-rds-egress', { sourceGroupId, destinationGroupId: targetGroupId, protocol: 'tcp', fromPort: 5432, toPort: 5432 });
  await f.forward('allow-source-ingress', { sourceGroupId, targetGroupId, protocol: 'tcp', fromPort: 5432, toPort: 5432 });
  await f.forward('create-vpc-environment', { name, account: scope.account, region: scope.region, operatorArn: scope.operatorArn,
    vpcId: scope.vpcId, subnetId: scope.subnetId, securityGroupIds: [sourceGroupId], publicIpv4: false });
  await f.forward('start-console-session', { environmentId, operatorArn: scope.operatorArn });
}

function bootstrapPlan(f, overrides = {}) {
  return f.forward('bootstrap-synthetic-logins', { host, port: 5432, ...tls, dbArn: scope.dbArn, dbiResourceId: scope.dbiResourceId,
    database: bootstrap.controlDatabase, administrator: bootstrap.administrator, sqlSha256: bootstrap.sqlSha256,
    adminDatabaseConnectionLimit: 1, credentialInput: 'operator-approved-non-echo', credentialArn, credentialVersionId,
    executionApprovalSha256: digest('b'), ...overrides }, { binding: f.binding, bindingSha256: sha(JSON.stringify(f.binding)) });
}

test('one source transaction projects exact EC2, Console and sealed bootstrap results and leaves all RDS probes manual', async () => {
  const f = fixture();
  await reachEnvironment(f);
  await assert.rejects(bootstrapPlan(f, { credentialVersionId: 'a'.repeat(32) }), /BOOTSTRAP_SCOPE/);
  assert.equal(f.invocations.length, 0);
  const result = await bootstrapPlan(f);
  assert.equal(result.bootstrapReadback.sqlSha256, bootstrap.sqlSha256);
  assert.equal(result.bootstrapReadback.administratorConnectionClosed, true);
  assert.equal(f.invocations.length, 1);
  assert.deepEqual(f.invocations[0].credentialRequest.parameters, { SecretId: credentialArn, VersionId: credentialVersionId, VersionStage: 'AWSCURRENT' });
  assert.equal(f.invocations[0].sql, bootstrap.sql);
  assert.equal(f.invocations[0].connection.sessionId, sessionId);
  assert.equal(f.ec2.length, 4);
  assert.equal(f.console.length, 2);
  assert.deepEqual(f.ec2[3].parameters, { GroupId: targetGroupId,
    IpPermissions: [{ IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [{ GroupId: sourceGroupId }] }] });
  for (const stage of ['connect-control', 'connect-tenant', 'connect-cross-denial']) {
    const pending = await f.forward(stage);
    assert.equal(pending.state, 'manual-verification-required');
  }
  await assert.rejects(bootstrapPlan(f), /ATTEMPT/);
  assert.ok(!JSON.stringify([f.attempts, f.receipts, result]).includes('fixture-not-a-real-secret'));
  f.move(19);
  const cleanup = (stage, extra = {}) => f.execution.executeCleanup({ stage, binding: f.binding, ...extra });
  assert.throws(() => cleanup('close-console-session'), /WINDOW/);
  f.move(21);
  assert.throws(() => cleanup('revoke-target-ingress'), /CLEANUP_ORDER/);
  await cleanup('close-console-session');
  await cleanup('revoke-target-ingress');
  await cleanup('delete-vpc-environment');
  assert.throws(() => cleanup('delete-source-group'), /CLEANUP_ORDER/);
  await cleanup('delete-source-group', { readbacks: { eniAbsent: { id: eniId, absent: true, independent: true,
    observedAt: new Date(opens + 21 * minute).toISOString(), readbackSha256: digest('c') } } });
  assert.equal(f.ec2.length, 6);
  assert.equal(f.console.length, 4);
  assert.equal(f.execution.knownResources().sourceGroupDeleted, true);
  assert.equal(f.execution.usage().mutationAttempts, 11);
});

test('an unknown provider outcome consumes the durable attempt and stops all following mutations without leaking diagnostics', async () => {
  let dispatches = 0;
  const f = fixture({ callEc2: async () => { dispatches++; throw Error('fixture-not-a-real-secret'); } });
  await f.execution.readBootstrapVersion();
  await assert.rejects(f.forward('create-source-group', { name, vpcId: scope.vpcId }), /OUTCOME_UNKNOWN/);
  await assert.rejects(f.forward('create-source-group', { name, vpcId: scope.vpcId }), /ATTEMPT/);
  assert.equal(dispatches, 1);
  assert.equal(f.execution.usage().mutationAttempts, 1);
  assert.equal(f.execution.usage().uncertain, true);
  assert.equal(f.execution.usage().uncertainMutation, true);
  assert.equal(f.execution.knownResources().sourceGroupId, undefined);
  assert.ok(!JSON.stringify(f.receipts).includes('fixture-not-a-real-secret'));
});

test('an ambiguous credential version leaves zero mutation attempts and operator authorization is required', async () => {
  assert.throws(() => fixture({ sourceOperationsAuthorized: false }), /ENTRY/);
  const f = fixture({ readSecretMetadata: async () => ({ ARN: credentialArn,
    VersionIdsToStages: { [credentialVersionId]: ['AWSCURRENT'], ['b'.repeat(32)]: ['AWSCURRENT'] } }) });
  await assert.rejects(f.execution.readBootstrapVersion(), /OUTCOME_UNKNOWN/);
  await assert.rejects(f.forward('create-source-group', { name, vpcId: scope.vpcId }), /ATTEMPT/);
  assert.equal(f.execution.usage().mutationAttempts, 0);
  assert.equal(f.execution.usage().uncertainMutation, false);
  assert.equal(f.ec2.length, 0);
  assert.equal(f.console.length, 0);
});
