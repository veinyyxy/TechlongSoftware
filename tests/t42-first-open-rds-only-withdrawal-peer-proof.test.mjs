import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectFirstOpenRdsOnlyFreshDrainHistory } from '../ops/aws-sandbox/first-open-rds-only-fresh-drain-checkpoint.mjs';
import { bindFirstOpenRdsOnlyWithdrawalAuthority, firstOpenRdsOnlyWithdrawalSha256, verifyFirstOpenRdsOnlyWithdrawalReview }
  from '../ops/aws-sandbox/first-open-rds-only-withdrawal-authority.mjs';
import { isFirstOpenRdsOnlyWithdrawalPeerProof, projectFirstOpenRdsOnlyWithdrawalPeerProof }
  from '../ops/aws-sandbox/first-open-rds-only-withdrawal-peer-proof.mjs';
import { projectFirstOpenRdsOnlyTarget } from '../ops/aws-sandbox/first-open-rds-only-target.mjs';
import { canonicalJson } from '../ops/aws-sandbox/scripts/verify-change-set-template.mjs';

const directory = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const stem = 't42-rds-private-verification-same-name-fresh-readiness';
const root = new URL('../', import.meta.url);
const readArtifact = file => readFileSync(new URL(file, root));
const json = suffix => JSON.parse(readArtifact(directory + stem + suffix));
const firstAttempt = json('.field.attempt.json');
const firstReview = json('.review.pending.json');
const manifest = JSON.parse(readArtifact(firstReview.binds.selectors.file));
const originalSelectorManifest = JSON.parse(readArtifact(manifest.binds.oldReview.file));
const originalScope = { ...firstAttempt, manifest, authorityManifest: firstReview,
  window: Object.fromEntries(Object.entries(firstAttempt.dueUtc).map(([key, timestamp]) => [key, Date.parse(timestamp)])) };
const ledgers = ['.field.events.ndjson', '.field.continuation.events.ndjson', '.field.source-continuation.events.ndjson',
  '.field.forward-continuation.events.ndjson'].flatMap(suffix =>
  readArtifact(directory + stem + suffix).toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)));
const listAttemptNames = ledgers.filter(({ state, namespace }) => state === 'REQUEST_CLAIMED' && namespace === 'aws')
  .map(({ key, ordinal }) => stem + '.field.aws-' + key + '-' + ordinal + '.attempt.json');
const reviewBytes = readArtifact(directory + 't42-rds-only-withdrawal-resume-20261201.review.pending.json');
const openedAtLocal = '2026-12-01T00:40:00.000-05:00';
const openedAt = Date.parse(openedAtLocal);
const at = minutes => openedAt + 60_000 * minutes;
const time = minutes => new Date(at(minutes) - 5 * 60 * 60_000).toISOString().replace('Z', '-05:00');
const hash = input => createHash('sha256').update(input).digest('hex');
const history = projectFirstOpenRdsOnlyFreshDrainHistory({ scope: originalScope, readArtifact, listAttemptNames, now: openedAt });
const approvalBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-withdrawal-approval/v1',
  scopeSha256: firstOpenRdsOnlyWithdrawalSha256, observedAtLocal: time(-1), confirmedInUserChat: true }));
const review = verifyFirstOpenRdsOnlyWithdrawalReview({ reviewBytes, approvalBytes, readArtifact, now: openedAt });
const authority = bindFirstOpenRdsOnlyWithdrawalAuthority({ review, history, openedAtLocal, now: openedAt,
  actor: { ...review.manifest.identity, scopeSha256: review.scopeSha256, approvalSha256: review.approvalSha256,
    outerExpiresAt: new Date(at(180)).toISOString() } });

function target(deletionProtection, minute) {
  const old = history.target;
  const ids = old.finalIdentifiers;
  return projectFirstOpenRdsOnlyTarget({ manifest: originalSelectorManifest, stackBindings: history.installationReceipt.bindings,
    creationStartedAt: old.trialStartedAt, previous: old, observedAt: at(minute), expectedProtection: deletionProtection,
    result: { DBInstances: [{ DBInstanceIdentifier: old.dbInstanceIdentifier, DBInstanceArn: old.dbInstanceArn,
      DbiResourceId: old.dbiResourceId, DBName: old.database, InstanceCreateTime: old.createdAt, DBInstanceStatus: 'available',
      DBSubnetGroup: { VpcId: old.vpcId, DBSubnetGroupName: ids.newRdsSubnetGroup,
        Subnets: [ids.newRdsSubnetA, ids.newRdsSubnetB].map(SubnetIdentifier => ({ SubnetIdentifier })) },
      DBParameterGroups: [{ DBParameterGroupName: ids.newRdsParameterGroup, ParameterApplyStatus: 'in-sync' }],
      MasterUsername: old.masterUsername, MasterUserSecret: { SecretArn: old.masterUserSecretArn, SecretStatus: 'active' },
      VpcSecurityGroups: [{ VpcSecurityGroupId: old.targetGroupId, Status: 'active' }],
      Engine: 'postgres', EngineVersion: old.engineVersion, DBInstanceClass: 'db.t4g.micro', StorageEncrypted: true,
      KmsKeyId: originalSelectorManifest.resources.storageKmsArn, StorageType: 'gp3', AllocatedStorage: 20, PubliclyAccessible: false,
      MultiAZ: false, NetworkType: 'IPV4', IAMDatabaseAuthenticationEnabled: false, DeletionProtection: deletionProtection,
      PendingModifiedValues: {}, Endpoint: { Address: old.endpoint, Port: old.port } }] } });
}

function observation(deletionProtection, minute, overrides = {}) {
  const { endpoint, dbiResourceId, database, masterUsername } = history.target;
  const { environmentId, sessionId, privateIpv4 } = history.sourceBinding;
  return { userConfirmed: true, observedAtLocal: time(minute), endpoint, dbiResourceId, database, login: masterUsername,
    role: masterUsername, environmentId, sessionId, sourcePrivateIpv4: privateIpv4, port: 5432, serverVersionNum: 160014, ssl: true,
    sslMode: 'verify-full', caSha256: manifest.handoff.ca.sha256, inRecovery: false, statsVisible: true, rollback: true, exitCode: 0,
    deletionProtection, peerRows: [{ login: 'rdsadmin', database: 'rdsadmin', source: 'local_socket', sessions: 2 }], ...overrides };
}

const before = overrides => projectFirstOpenRdsOnlyWithdrawalPeerProof({ authority, history, phase: 'before', now: at(4),
  targetObservation: target(true, 1), observation: observation(true, 3), ...overrides });
const after = (beforeProof, overrides) => projectFirstOpenRdsOnlyWithdrawalPeerProof({ authority, history, phase: 'after',
  now: at(26), targetObservation: target(false, 23), observation: observation(false, 25), beforeProof, ...overrides });

test('protected and unprotected receipts retain same-target and same-source proof with zero other clients', () => {
  const first = before();
  assert.equal(first.clientCount, 0);
  assert.equal(first.managedLocalClientSessions, 2);
  assert.equal(first.sourceBindingSha256, history.sourceBinding.readbackSha256);
  assert.equal(first.targetReadbackSha256, target(true, 1).readbackSha256);
  assert.equal(isFirstOpenRdsOnlyWithdrawalPeerProof(first, authority, 'before', at(7.999)), true);
  assert.equal(isFirstOpenRdsOnlyWithdrawalPeerProof(first, authority, 'before', at(8)), false);
  assert.equal(isFirstOpenRdsOnlyWithdrawalPeerProof({ ...first }, authority, 'before', at(7)), false);
  assert.equal(isFirstOpenRdsOnlyWithdrawalPeerProof(first, { ...authority }, 'before', at(7)), false);
  const second = after(first);
  assert.equal(second.deletionProtection, false);
  assert.equal(second.beforeProofSha256, first.readbackSha256);
  assert.equal(isFirstOpenRdsOnlyWithdrawalPeerProof(second, authority, 'after', at(37)), true);
  assert.equal(isFirstOpenRdsOnlyWithdrawalPeerProof(second, authority, 'after', at(38)), false);
  assert(!Object.hasOwn(second, 'peerRows'));
});

test('rejects stale or wrong RDS, wrong CloudShell, non-verify-full TLS and an incomplete psql exit', () => {
  const forged = { ...target(true, 1), dbiResourceId: 'db-different' };
  delete forged.readbackSha256;
  forged.readbackSha256 = hash(canonicalJson(forged));
  for (const options of [
    { targetObservation: history.target }, { targetObservation: target(true, 4) },
    { targetObservation: target(false, 1) }, { targetObservation: forged }, { targetObservation: { ...target(true, 1) } },
    { observation: observation(true, 3, { endpoint: 'other-target-name' }) },
    { observation: observation(true, 3, { sessionId: 'different-session' }) },
    { observation: observation(true, 3, { sourcePrivateIpv4: '172.31.17.1' }) },
    { observation: observation(true, 3, { sslMode: 'require' }) },
    { observation: observation(true, 3, { exitCode: 1 }) },
    { now: at(10), observation: observation(true, 9), targetObservation: target(true, 8) },
  ]) assert.throws(() => before(options), /OBSERVATION_TIME|TARGET|CONNECTION/);
});

test('unclassified clients and copied or stale phase evidence do not unlock withdrawal', () => {
  const group = { login: 'rdsadmin', database: 'rdsadmin', source: 'approved_cloudshell', sessions: 1 };
  assert.throws(() => before({ observation: observation(true, 3, { peerRows: [group] }) }), /NON_INTERNAL_CLIENTS/);
  assert.throws(() => before({ observation: observation(true, 3, { peerRows: [group, { ...group }] }) }), /ROWS/);
  const first = before();
  assert.throws(() => after({ ...first }), /PREVIOUS_DRAIN/);
  assert.throws(() => after(first, { targetObservation: target(false, 2), observation: observation(false, 3), now: at(4) }), /PREVIOUS_DRAIN/);
  assert.throws(() => after(first, { targetObservation: target(true, 23) }), /TARGET/);
});
