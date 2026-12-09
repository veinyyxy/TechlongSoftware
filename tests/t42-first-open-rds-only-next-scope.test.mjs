import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  assertFirstOpenRdsOnlyNextPaidForward,
  bindFirstOpenRdsOnlyNextScope,
} from '../ops/aws-sandbox/first-open-rds-only-next-scope.mjs';
import { projectFirstOpenRdsOnlySourceRules } from '../ops/aws-sandbox/first-open-rds-only-source.mjs';

const repo = new URL('../', import.meta.url);
const base = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const readArtifact = file => readFileSync(new URL(file, repo));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ref = file => ({ file, sha256: sha(readArtifact(file)) });
const encode = value => Buffer.from(JSON.stringify(value));
const minute = 60_000;
const opened = '2026-11-30T16:00:12.000-05:00';
const start = Date.parse(opened);
const date = offset => new Date(start + offset * minute).toISOString();
const groupId = 'sg-0123456789abcdef1';
const eniId = 'eni-0123456789abcdef1';
const privateIpv4 = '172.31.18.15';

function fixture() {
  const file = base + 'nov30-rds-private-verification-execution.review.pending.json';
  const old = JSON.parse(readArtifact(file));
  const manifest = { ...old, schema: 'techlong/t42-rds-only-next-source-field-review/v1',
    recordedAtLocalPowerShell: '2026-11-30T15:24:00.000-05:00',
    binds: {
      oldReview: ref(file),
      sourceClosed: ref(base + 'nov30-rds-private-verification-execution.field.service-release.result.json'),
      sourceBindingModule: ref('ops/aws-sandbox/first-open-rds-only-source-binding.mjs'),
      manualRunbook: ref('docs/saas-first-open-rds-verification-runbook.md'),
      publicSourceInput: ref('ops/platform-hosting-v1/amazon-rds-ca-central-1.crt'),
      tests: ref('tests/t42-first-open-rds-only-stages.test.mjs'),
    },
  };
  const directAws = structuredClone(old.directAws);
  manifest.directAws = directAws;
  directAws.readMaximum = 143;
  const binding = directAws.reads.find(row => row.key === 'source-eni-bound');
  binding.max = 4;
  binding.parameters.Filters.push({ Name: 'private-ip-address', Values: ['@sourcePrivateIpv4'] });
  Object.assign(directAws.reads.find(row => row.key === 'source-eni-release'), {
    max: 5, minimumIntervalSeconds: 420,
    parameters: { NetworkInterfaceIds: ['@sourceManagedEniId'], IncludeManagedResources: true },
  });
  directAws.reads.push({
    key: 'source-vpc-group-dependencies', service: 'ec2', action: 'describe-network-interfaces', max: 1,
    parameters: { Filters: [{ Name: 'vpc-id', Values: [old.resources.vpc] }, { Name: 'group-id', Values: ['@sourceGroupId'] }],
      IncludeManagedResources: true, MaxResults: 100 },
  }, {
    key: 'source-cloudshell-audit', service: 'cloudtrail', action: 'lookup-events', max: 2, minimumIntervalSeconds: 300,
    parameters: { LookupAttributes: [{ AttributeKey: 'EventSource', AttributeValue: 'cloudshell.amazonaws.com' }],
      StartTime: '@sourceConsoleStartUtc', EndTime: '@sourceConsoleEndUtc', MaxResults: 50 },
  });
  manifest.timing = { ...old.timing, elapsedMinutes: {
    sourceReadyBy: 22, paidForwardSubmitBy: 27, forwardFreezeBy: 49, retirementSubmitBy: 92, independentStopBy: 120,
  } };

  function bind(override = {}) {
    const reviewBytes = encode(manifest);
    const approvalBytes = encode({ schema: 'techlong/t42-rds-only-next-source-field-approval/v1', scopeSha256: sha(reviewBytes),
      confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true, observedAtLocal: date(-20) });
    const actor = { ...old.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
      identityObservedAt: date(-2), consoleObservedAt: date(-1), outerExpiresAt: date(145) };
    return bindFirstOpenRdsOnlyNextScope({ reviewBytes, approvalBytes, openedAt: opened, actor, readArtifact, now: start, ...override });
  }
  return { manifest, bind };
}

function source(scope, sourceGroupId = groupId, expectedEniId = eniId) {
  const environmentId = 'fixture-env-001';
  const sessionId = 'fixture-session-001';
  const { resources, identity } = scope.manifest;
  const { account, region, principalArn } = identity;
  const toolchain = { caSha256: scope.manifest.handoff.ca.sha256, sqlSha256: scope.manifest.handoff.sql.sha256 };
  const sourceEvidence = {
    sourceGroupId, expectedEniId, observedAt: date(21),
    consoleEvidence: { userConfirmed: true, state: 'active', account, region, principalArn,
      name: resources.cloudShellName, vpcId: resources.vpc, subnetId: resources.subnet, sourceGroupId,
      environmentId, sessionId, observedAt: date(20) },
    diagnostics: { environmentId, sessionId, privateIpv4, psqlVersion: '16.15', ...toolchain, observedAt: date(21) },
    browserEvidence: {
      environment: { operation: 'createEnvironment', environmentId, succeeded: true, observedAt: date(18) },
      session: { operation: 'createSession', requestEnvironmentId: environmentId, sessionId, succeeded: true, observedAt: date(19) },
    },
    eniResult: { NetworkInterfaces: [{ NetworkInterfaceId: expectedEniId, OwnerId: account, VpcId: resources.vpc, SubnetId: resources.subnet,
      Status: 'in-use', PrivateIpAddress: privateIpv4, RequesterManaged: false, Operator: { Managed: false },
      Groups: [{ GroupId: sourceGroupId }], TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }] }] },
  };
  const isolatedReadback = projectFirstOpenRdsOnlySourceRules({ result: { SecurityGroupRules: [] }, groupId: sourceGroupId, phase: 'isolated' });
  return { sourceEvidence, sourcePreparation: { sourceGroupId, isolatedReadback } };
}

test('binds only the new approved unique window and exact inherited selector mutations', () => {
  const { bind, manifest } = fixture();
  const scope = bind();
  assert.equal(scope.windowKey, '20261130-2100');
  assert.equal(scope.window.sourceReadyBy - start, 22 * minute);
  assert.equal(scope.window.paidForwardSubmitBy - start, 27 * minute);
  assert.equal(scope.window.independentStopBy - start, 120 * minute);
  assert.equal(scope.manifest.directAws.readMaximum, 143);
  assert.equal(scope.manifest.directAws.writeMaximum, 12);
  assert.throws(() => bind({ approvalBytes: encode({ scopeSha256: '1'.repeat(64) }) }), /APPROVAL/);
  assert.throws(() => bind({ actor: { ...manifest.identity, outerExpiresAt: date(121) } }), /ACTOR_OR_RESERVE/);
  const audit = manifest.directAws.reads.find(row => row.key === 'source-cloudshell-audit');
  audit.minimumIntervalSeconds = 270;
  assert.throws(() => bind(), /SOURCE_TRAIL_SCOPE/);
  audit.minimumIntervalSeconds = 300;
  const target = manifest.directAws.reads.find(row => row.key === 'rds-forward');
  target.parameters.DBInstanceIdentifier = 'different-instance';
  assert.throws(() => bind(), /INHERITED_READ_SCOPE/);
});

test('requires freshly bound source proof, exact isolation and full paid and withdrawal allowance', () => {
  const scope = fixture().bind();
  const args = { scope, ...source(scope), remainingReads: 117, remainingWrites: 10, now: Date.parse(date(23)) };
  const result = assertFirstOpenRdsOnlyNextPaidForward(args);
  assert.equal(result.state, 'RDS_ONLY_PAID_FORWARD_READY');
  assert.equal(result.sourceGroupId, groupId);
  assert.equal(result.binding.eniId, eniId);
  assert.equal(result.binding.requesterManaged, false);
  assert.equal(result.sourceBindingSha256, result.binding.readbackSha256);
  assert.throws(() => assertFirstOpenRdsOnlyNextPaidForward({ ...args, remainingReads: 116 }), /PAID_RESERVE/);
  assert.throws(() => assertFirstOpenRdsOnlyNextPaidForward({ ...args, remainingWrites: 11 }), /PAID_RESERVE/);
  assert.throws(() => assertFirstOpenRdsOnlyNextPaidForward({ ...args, remainingWrites: 9 }), /PAID_RESERVE/);
  assert.throws(() => assertFirstOpenRdsOnlyNextPaidForward({ ...args, now: Date.parse(date(27)) }), /PAID_WINDOW/);
  assert.throws(() => assertFirstOpenRdsOnlyNextPaidForward({ ...args, sourcePreparation: {} }), /SOURCE_ISOLATION/);
  assert.throws(() => assertFirstOpenRdsOnlyNextPaidForward({ ...args,
    ...source(scope, scope.priorSource.groupId, scope.priorSource.eniId) }), /SOURCE_ALREADY_RETIRED/);
});
