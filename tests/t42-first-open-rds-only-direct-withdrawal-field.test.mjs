import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectFirstOpenRdsOnlyFreshDrainHistory } from '../ops/aws-sandbox/first-open-rds-only-fresh-drain-checkpoint.mjs';
import { createFirstOpenRdsOnlyNextDispatcher } from '../ops/aws-sandbox/first-open-rds-only-next-dispatch.mjs';
import { runFirstOpenRdsOnlyNextField } from '../ops/aws-sandbox/first-open-rds-only-next-field.mjs';
import { bindFirstOpenRdsOnlyWithdrawalAuthority, firstOpenRdsOnlyDirectWithdrawalSha256,
  restoreFirstOpenRdsOnlyWithdrawalRestartOpening, verifyFirstOpenRdsOnlyWithdrawalRestartReview,
  verifyFirstOpenRdsOnlyWithdrawalReview, verifyFirstOpenRdsOnlyWithdrawalSourceClosedReview,
} from '../ops/aws-sandbox/first-open-rds-only-withdrawal-authority.mjs';
import { firstOpenRdsOnlyProtectedTargetSupplementSha256, verifyFirstOpenRdsOnlyWithdrawalStatusContinuation,
  verifyFirstOpenRdsOnlyWithdrawalClosedSourceContinuation,
} from '../ops/aws-sandbox/first-open-rds-only-withdrawal-availability-continuation.mjs';

const root = new URL('../', import.meta.url);
const directory = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness';
const readArtifact = file => readFileSync(new URL(file, root));
const json = suffix => JSON.parse(readArtifact(directory + stem + suffix));
const claim = json('.field.attempt.json');
const authorityManifest = json('.review.pending.json');
const reviewBytes = readArtifact(authorityManifest.binds.selectors.file);
const manifest = JSON.parse(reviewBytes);
const oldReviewBytes = readArtifact(manifest.binds.oldReview.file);
const templates = Object.fromEntries(manifest.stages.map(stage => [stage.phase, readArtifact(stage.template.file)]));
const original = { ...claim, manifest, authorityManifest,
  window: Object.fromEntries(Object.entries(claim.dueUtc).map(([key, iso]) => [key, Date.parse(iso)])) };
const ledgers = ['.field.events.ndjson', '.field.continuation.events.ndjson', '.field.source-continuation.events.ndjson',
  '.field.forward-continuation.events.ndjson'].flatMap(suffix =>
  readArtifact(directory + stem + suffix).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)));
const listAttemptNames = ledgers.filter(({ state, namespace }) => state === 'REQUEST_CLAIMED' && namespace === 'aws')
  .map(({ key, ordinal }) => stem + '.field.aws-' + key + '-' + ordinal + '.attempt.json');
const openedAtLocal = '2026-12-01T08:45:00.000-05:00';
const openedAt = Date.parse(openedAtLocal);
const history = projectFirstOpenRdsOnlyFreshDrainHistory({ scope: original, readArtifact, listAttemptNames, now: openedAt });
const directBytes = readArtifact(directory + 't42-rds-only-withdrawal-resume-20261201.direct.review.pending.json');
const approvalBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-withdrawal-approval/v1',
  scopeSha256: firstOpenRdsOnlyDirectWithdrawalSha256, confirmedInUserChat: true, acceptsDisconnectionAndNoSql: true,
  observedAtLocal: '2026-12-01T08:44:00.000-05:00' }));
const review = verifyFirstOpenRdsOnlyWithdrawalReview({ reviewBytes: directBytes, approvalBytes, readArtifact, now: openedAt });
const scope = bindFirstOpenRdsOnlyWithdrawalAuthority({ review, history, openedAtLocal, now: openedAt, actor: {
  ...review.manifest.identity, scopeSha256: review.scopeSha256, approvalSha256: review.approvalSha256,
  outerExpiresAt: '2026-12-01T11:45:00.000-05:00',
} });
const source = history.sourceBinding;
const target = history.target;
const targetGroupId = target.targetGroupId;
const sourceGroupId = source.sourceGroupId;
const ruleId = 'sgr-0123456789abcdef1';

function morningContinuation() {
  const base = directory + 't42-rds-only-withdrawal-resume-20261201.direct';
  const read = suffix => readArtifact(base + '.morning-restart.' + suffix);
  const now = Date.parse('2026-12-01T08:46:00.000-05:00');
  const review = verifyFirstOpenRdsOnlyWithdrawalRestartReview({ reviewBytes: directBytes,
    priorApprovalBytes: readArtifact(base + '.review.approved.json'),
    restartReviewBytes: read('review.pending.json'), restartApprovalBytes: read('review.approved.json'), readArtifact, now });
  const openingBytes = read('verified-preflight.field.operator-cutoff.json');
  const opening = JSON.parse(openingBytes);
  const scope = restoreFirstOpenRdsOnlyWithdrawalRestartOpening({ review, history, openingBytes, now,
    actor: { ...review.manifest.identity, scopeSha256: review.scopeSha256, approvalSha256: review.approvalSha256,
      outerExpiresAt: '2026-12-01T12:00:00.000-05:00', effectiveStopAt: Date.parse(opening.dueUtc.independentStopBy) } });
  const continuation = verifyFirstOpenRdsOnlyWithdrawalStatusContinuation({ scope, now,
    statusResultBytes: read('status-verified.field.result.json'), attemptBytes: [
      read('verified-preflight.field.aws-rds-before-disarm-2.attempt.json'),
      read('status-verified.field.aws-rds-before-disarm-3.attempt.json'),
    ],
    supplementReviewBytes: read('protected-target.review.pending.json'),
    supplementApprovalBytes: Buffer.from(JSON.stringify({
      schema: 'techlong/t42-rds-only-morning-protected-target-supplement-approval/v1',
      supplementSha256: firstOpenRdsOnlyProtectedTargetSupplementSha256, confirmedInUserChat: true,
      scopeSha256: scope.scopeSha256, windowKey: scope.windowKey, observedAtLocal: '2026-12-01T08:45:40.000-05:00',
    })),
  });
  return { scope, continuation, now };
}

function sourceClosedContinuation() {
  const base = directory + 't42-rds-only-withdrawal-resume-20261201.direct';
  const read = suffix => readArtifact(base + suffix);
  const sourceClosedApprovalBytes = read('.morning-restart.source-closed.review.approved.json');
  const now = Date.parse(JSON.parse(sourceClosedApprovalBytes).observedAtLocal) + 120_000;
  const review = verifyFirstOpenRdsOnlyWithdrawalSourceClosedReview({ now, readArtifact,
    reviewBytes: directBytes, priorApprovalBytes: read('.review.approved.json'),
    restartReviewBytes: read('.morning-restart.review.pending.json'),
    restartApprovalBytes: read('.morning-restart.review.approved.json'),
    sourceClosedReviewBytes: read('.morning-restart.source-closed.review.pending.json'), sourceClosedApprovalBytes,
  });
  const openedAtLocal = new Date(now - 5 * 60 * 60_000).toISOString().replace('Z', '-05:00');
  const scope = bindFirstOpenRdsOnlyWithdrawalAuthority({ review, history, openedAtLocal, now,
    actor: { ...review.manifest.identity, scopeSha256: review.scopeSha256, approvalSha256: review.approvalSha256,
      outerExpiresAt: new Date(now + 3 * 60 * 60_000).toISOString() } });
  const continuation = verifyFirstOpenRdsOnlyWithdrawalClosedSourceContinuation({ scope, readArtifact, now });
  return { scope, continuation, now };
}

function protectedRds() {
  const bindings = target.finalIdentifiers;
  return { DBInstances: [{
    DBInstanceIdentifier: target.dbInstanceIdentifier, DBInstanceArn: target.dbInstanceArn, DbiResourceId: target.dbiResourceId,
    InstanceCreateTime: target.createdAt, DBInstanceStatus: 'available', DBName: target.database, Engine: 'postgres',
    EngineVersion: target.engineVersion, DBInstanceClass: 'db.t4g.micro', StorageEncrypted: true,
    KmsKeyId: manifest.resources.storageKmsArn, StorageType: 'gp3', AllocatedStorage: 20, PubliclyAccessible: false,
    MultiAZ: false, DeletionProtection: true, PendingModifiedValues: {}, Endpoint: { Port: target.port, Address: target.endpoint },
    DBSubnetGroup: { VpcId: target.vpcId, DBSubnetGroupName: bindings.newRdsSubnetGroup,
      Subnets: [bindings.newRdsSubnetA, bindings.newRdsSubnetB].map(SubnetIdentifier => ({ SubnetIdentifier })) },
    DBParameterGroups: [{ DBParameterGroupName: bindings.newRdsParameterGroup }],
    VpcSecurityGroups: [{ VpcSecurityGroupId: targetGroupId, Status: 'active' }], MasterUsername: target.masterUsername,
    MasterUserSecret: { SecretArn: target.masterUserSecretArn, SecretStatus: 'active' },
  }] };
}

for (const condition of ['active', 'ingress absent', 'environment absent', 'wrong absent environment', 'verified status continuation',
  'source confirmed closed before distinct withdrawal epoch']) {
  const initiallyAbsent = condition === 'ingress absent';
  const previouslyClosed = condition === 'source confirmed closed before distinct withdrawal epoch';
  const afterStatus = condition === 'verified status continuation' || previouslyClosed;
  const environmentAbsent = condition === 'environment absent' || condition === 'wrong absent environment' || afterStatus;
  test('direct withdrawal proves source absence and then rechecks protection (' + condition + ')',
    async () => {
      const scenario = previouslyClosed ? sourceClosedContinuation() : afterStatus ? morningContinuation() : { scope, now: openedAt };
      const { continuation } = scenario;
      let { now } = scenario;
      let currentClaim;
      let ingressRemoved = initiallyAbsent;
      const attempts = [];
      const operator = [];
      const journal = [];
      const result = await runFirstOpenRdsOnlyNextField({ scope: scenario.scope, continuation, reviewBytes, oldReviewBytes, templates, now: () => now,
        sleep: async delay => { now += delay; },
        journal: event => journal.push(event), createDispatcher(gateWrite) {
          const guard = { assertCurrent: () => ({ generation: 'simulated', expiresAt: now + 60 * 60_000 }) };
          const dispatcher = createFirstOpenRdsOnlyNextDispatcher({ scope: scenario.scope, continuation, gateWrite, guard, now: () => now,
            attempt(item) {
              attempts.push(item);
              currentClaim = item;
              return true;
            },
            async callTransport({ parameters }) {
              switch (currentClaim.key) {
                case 'rds-before-disarm': return protectedRds();
                case 'target-ingress': return { SecurityGroupRules: ingressRemoved ? [] : [{
                  GroupId: targetGroupId, GroupOwnerId: source.account, SecurityGroupRuleId: ruleId,
                  IsEgress: false, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
                  ReferencedGroupInfo: { GroupId: sourceGroupId, UserId: source.account, VpcId: source.vpcId },
                }] };
                case 'target-revoke-ingress':
                  assert.deepEqual(parameters.SecurityGroupRuleIds, [ruleId]);
                  ingressRemoved = true;
                  return { Return: true };
                case 'source-eni-release':
                case 'source-vpc-group-dependencies': return { NetworkInterfaces: [] };
                case 'source-delete':
                  assert.equal(parameters.GroupId, sourceGroupId);
                  return {};
                case 'source-specific-group': return { SecurityGroups: [] };
                case 'disarm-no-other-changes': throw Error('T42_TEST_STOP_AFTER_PROTECTED_RECHECK');
                default: assert.fail('Unexpected AWS selector ' + currentClaim.key);
              }
            },
          });
          if (afterStatus) {
            assert.equal(dispatcher.usage().reads, 2);
            assert.equal(dispatcher.usage().remainingReads, 80);
            assert.equal(dispatcher.usage().byKey['rds-before-disarm'], 3);
          }
          return dispatcher;
        },
        async demand(kind, _deadline, facts) {
          operator.push(kind);
          const consoleEvidence = {
            userConfirmed: true, account: source.account, region: source.region, principalArn: source.principalArn, name: source.name,
            vpcId: source.vpcId, subnetId: source.subnetId, sourceGroupId, state: 'closed',
            environmentId: condition === 'wrong absent environment' ? 'environment-not-authorized' : source.environmentId,
            sessionId: source.sessionId, environmentAbsent: true, sessionClosed: true, observedAt: new Date(now).toISOString(),
          };
          assert.equal(facts.reopenAllowed, false);
          if (kind === 'source-session-close') {
            assert.equal(facts.acceptsAlreadyClosed, true);
            return { userConfirmed: true, sessionId: source.sessionId, ...(environmentAbsent && { environmentAbsent, consoleEvidence }) };
          }
          assert.equal(kind, 'source-close');
          assert.equal(facts.acceptsAlreadyAbsent, true);
          return { userConfirmed: true, environmentAbsent: true, consoleEvidence };
        },
      });
      if (condition === 'wrong absent environment') {
        assert.equal(result.code, 'T42_RDS_ONLY_SOURCE_BINDING_CLOSURE_IDS');
        assert.deepEqual(operator, ['source-session-close']);
        assert.deepEqual(attempts.map(({ key }) => key), ['rds-before-disarm', 'target-ingress']);
        return;
      }
      assert.equal(result.code, 'T42_TEST_STOP_AFTER_PROTECTED_RECHECK');
      assert.deepEqual(operator, previouslyClosed ? [] : environmentAbsent ? ['source-session-close'] : ['source-session-close', 'source-close']);
      if (previouslyClosed) {
        assert.ok(attempts.every(({ scopeSha256, attemptedAtUtc }) => scopeSha256 === scenario.scope.scopeSha256 &&
          Date.parse(attemptedAtUtc) >= scenario.scope.window.openedAt));
        const closure = journal.find(({ state }) => state === 'SOURCE_OPERATOR_CLOSURE_RESTORED');
        assert.equal(closure.observedAt, continuation.consoleClosure.consoleEvidence.observedAt);
        assert.ok(Date.parse(closure.observedAt) < scenario.scope.window.openedAt);
      }
      assert.deepEqual(attempts.map(({ key, ordinal }) => [key, ordinal]), [
        ...(afterStatus ? [] : [['rds-before-disarm', 2]]), ['target-ingress', 3],
        ...(initiallyAbsent ? [] : [['target-revoke-ingress', 1]]),
        ['target-ingress', 4], ['source-eni-release', 1], ['source-vpc-group-dependencies', 1], ['source-delete', 1],
        ['source-specific-group', 2], ['rds-before-disarm', afterStatus ? 4 : 3], ['disarm-no-other-changes', 1],
      ]);
      assert.equal(result.sourceClosed, true);
    });
}
