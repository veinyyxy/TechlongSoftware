import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createFirstOpenSharedTrialNoSourceProof } from '../ops/aws-sandbox/first-open-shared-trial-no-source.mjs';
import { hashFirstOpenSharedTrialSupplementalEvidence as hash } from '../ops/aws-sandbox/first-open-shared-trial-supplemental-reads.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const vpc = 'vpc-011dab69fff93972b';
const stackId = `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`;
const dbName = 'techlong-sandbox-control-pg16';
const dbArn = `arn:aws:rds:${region}:${account}:db:${dbName}`;
const dbiResourceId = `db-${'A'.repeat(24)}`;
const trialScopeSha256 = hash('same trial');
const approvalSha256 = hash('approval payload');
const approvedSourceScopeSha256 = hash('approve two exact inventory reads');
const opensAt = Date.parse('2026-11-30T14:00:00.000Z');
const time = minute => opensAt + minute * 60_000;
const at = minute => new Date(time(minute)).toISOString();
const window = { opensAt, freezeAt: time(20), submitBy: time(50), closesAt: time(120) };
const targetGroup = 'sg-12345678901234567';
const webGroup = 'sg-22345678901234567';
const tenantGroup = 'sg-32345678901234567';
const bindings = {
  FirstOpenPostgresDatabase: { type: 'AWS::RDS::DBInstance', physicalId: dbName },
  FirstOpenPostgresSecurityGroup: { type: 'AWS::EC2::SecurityGroup', physicalId: targetGroup },
  FirstOpenPlatformWebSecurityGroup: { type: 'AWS::EC2::SecurityGroup', physicalId: webGroup },
  FirstOpenSharedTenantSecurityGroup: { type: 'AWS::EC2::SecurityGroup', physicalId: tenantGroup },
};
const reviewDir = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const template = name => JSON.parse(readFileSync(new URL(name, reviewDir), 'utf8'));
const pinnedForward = template('01-platform-forward.template.json');
const pinnedDisarm = template('02-platform-detach-disarm.template.json');

function stage(name, slug, started, seen, prior) {
  return { state: 'confirmed', stackStatus: 'UPDATE_COMPLETE', trialScopeSha256, stackId, bindings,
    templateSha256: hash(name === 'forward' ? pinnedForward : pinnedDisarm),
    changeSetArn: `arn:aws:cloudformation:${region}:${account}:changeSet/t42p-20261130-0900-${name}/00000000-0000-0000-0000-${slug}`,
    observedAt: at(seen), startedAt: at(started), readbackSha256: hash(name),
    ...(prior && { afterReadbackSha256: prior }) };
}

function rules(sources = [webGroup, tenantGroup]) {
  return { SecurityGroupRules: sources.map((source, index) => ({ GroupId: targetGroup, GroupOwnerId: account,
    SecurityGroupRuleId: `sgr-1234567${index}`, IsEgress: false, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
    ReferencedGroupInfo: { GroupId: source, UserId: account, VpcId: vpc } })) };
}

function fixture(onRead) {
  let minute = 24;
  const calls = [];
  const forward = stage('forward', '000000000001', 1, 21);
  const ownership = { trialScopeSha256, dbInstanceArn: dbArn, dbInstanceIdentifier: dbName, dbiResourceId, createdByTrial: true,
    nameAbsentBeforeTrial: true, logicalId: 'FirstOpenPostgresDatabase', ownerStackId: stackId, status: 'available',
    targetGroupId: targetGroup, deletionProtection: true, port: 5432, endpoint: `${dbName}.a1b2c3.${region}.rds.amazonaws.com`,
    observedAt: at(21), readbackSha256: hash('owned'), installChangeSetArn: forward.changeSetArn, installReadbackSha256: forward.readbackSha256 };
  const exportsUnused = { trialScopeSha256, complete: true, activeImports: 0, observedAt: at(23),
    checkedExportNames: Array.from({ length: 17 }, (_, i) => `Export-${i}`), readbackSha256: hash('exports unused') };
  const attemptLedger = { trialScopeSha256, sourceActionsClosed: true, sourceActionsClosedAt: at(20), observedAt: at(21), readbackSha256: hash('zero attempts'),
    sourceGroupCreates: 0, targetIngressAuthorizations: 0, environmentCreates: 0, sessionsStarted: 0,
    databaseConnections: 0, adminDatabaseConnections: 0, workloadStarts: 0, ambiguities: 0 };
  const sourceInventory = { trialScopeSha256, afterReadbackSha256: attemptLedger.readbackSha256, independent: true, complete: true,
    managedEni: { matches: 0 }, observedAt: at(22), providerReadbackSha256: hash({ NetworkInterfaces: [] }) };
  sourceInventory.readbackSha256 = hash(sourceInventory);
  const cloudShellWithdrawn = { trialScopeSha256, dbArn, dbiResourceId, environmentAbsent: true, eniAbsent: true,
    sourceGroupAbsent: true, targetIngressAbsent: true, observedAt: at(22), withdrawalSha256: hash('CloudShell absent') };
  const source = { ownership, forward, attemptLedger, sourceInventory, cloudShellWithdrawn };
  const collector = createFirstOpenSharedTrialNoSourceProof({ trialScopeSha256, approvalSha256, approvedSourceScopeSha256, window,
    now: () => time(minute), read(request) {
      calls.push(request);
      if (onRead) return onRead(request, () => rules());
      if (request.key === 'noSourceBeforeTargetIngress') return rules();
      if (request.key === 'noSourceAfterTargetIngress') return rules([]);
      return { NetworkInterfaces: [] };
    } });
  return { calls, source, collector, exportsUnused, moveTo: value => { minute = value; }, before(overrides) {
    return collector.prove({ phase: 'before-disarm', after: exportsUnused, ...source, ...overrides });
  }, after(beforeProof, overrides) {
    minute = 33;
    const beforeAvailability = { connectionReadbackSha256: beforeProof.readbackSha256, readbackSha256: hash('confirmed protected'),
      ownershipReadbackSha256: ownership.readbackSha256, dbiResourceId, deletionProtection: true, observedAt: at(25) };
    const after = stage('disarm', '000000000002', 30, 32, beforeAvailability.readbackSha256);
    return collector.prove({ phase: 'after-disarm', ...source, after, beforeAvailability, ...overrides });
  } };
}

test('never started proves both exact no-client inventories across protected-to-disarmed ownership', () => {
  for (const candidate of [pinnedForward, pinnedDisarm]) {
    assert.equal(Object.values(candidate.Resources).some(resource => resource.Type === 'AWS::ECS::Service'), false);
  }
  const trial = fixture();
  const before = trial.before();
  const after = trial.after(before);
  for (const [value, phase] of [[before, 'before-disarm'], [after, 'after-disarm']]) {
    assert.equal(value.source, 'verified-network-and-attempt-ledger');
    assert.equal(value.phase, phase);
    assert.equal(value.openDbConnections, 0);
    assert.equal(value.activeConsumers, 0);
    assert.equal(value.neverConnected, true);
    assert.equal(value.approvalSha256, approvalSha256);
    assert.equal(value.approvedSourceScopeSha256, approvedSourceScopeSha256);
    assert.equal(value.trialScopeSha256, trialScopeSha256);
    assert.equal(value.ownershipReadbackSha256, trial.source.ownership.readbackSha256);
    assert.equal(value.attemptLedgerSha256, trial.source.attemptLedger.readbackSha256);
    assert.equal(value.cloudShellWithdrawalSha256, trial.source.cloudShellWithdrawn.withdrawalSha256);
    assert.equal(value.sourceInventoryReadbackSha256, trial.source.sourceInventory.readbackSha256);
  }
  assert.equal(before.afterReadbackSha256, trial.exportsUnused.readbackSha256);
  assert.equal(after.afterReadbackSha256, hash('disarm'));
  const expectedEni = { Filters: [{ Name: 'vpc-id', Values: [vpc] }, { Name: 'group-id', Values: [webGroup, tenantGroup] }],
    IncludeManagedResources: true, MaxResults: 100 };
  assert.deepEqual(trial.calls, ['noSourceBefore', 'noSourceAfter'].flatMap(prefix => [
    { key: prefix + 'TargetIngress', service: 'ec2', action: 'describe-security-group-rules',
      parameters: { Filters: [{ Name: 'group-id', Values: [targetGroup] }] }, deadlineMs: window.submitBy },
    { key: prefix + 'ClientsEni', service: 'ec2', action: 'describe-network-interfaces', parameters: expectedEni, deadlineMs: window.submitBy },
  ]));
});

test('nonzero, ambiguous or missing attempt counters fail with no provider read', () => {
  for (const field of ['sourceGroupCreates', 'targetIngressAuthorizations', 'environmentCreates', 'sessionsStarted',
    'databaseConnections', 'adminDatabaseConnections', 'workloadStarts', 'ambiguities']) {
    const trial = fixture();
    for (const value of [1, undefined]) {
      assert.throws(() => trial.before({ attemptLedger: { ...trial.source.attemptLedger, [field]: value } }), /NONZERO_OR_UNKNOWN_SOURCE_ATTEMPT/);
    }
    assert.equal(trial.calls.length, 0);
  }
});

test('wrong owner, and a forward template incompatible with zero workloads stop before any reads', () => {
  const trial = fixture();
  assert.throws(() => trial.before({ ownership: { ...trial.source.ownership, targetGroupId: webGroup } }), /EXCLUSIVE_RDS_BINDING/);
  assert.throws(() => trial.before({ forward: { ...trial.source.forward, templateSha256: hash('another template') } }), /STAGE_BINDING/);
  assert.throws(() => trial.before({ after: { ...trial.exportsUnused, activeImports: 1 } }), /EXPORT_READBACK/);
  assert.equal(trial.calls.length, 0);
});

test('absent source and managed ENI inventory must belong to this exact attempts ledger and database', () => {
  const trial = fixture();
  assert.throws(() => trial.before({ sourceInventory: { ...trial.source.sourceInventory, afterReadbackSha256: hash('old ledger') } }),
    /SOURCE_INVENTORY_UNCONFIRMED/);
  assert.throws(() => trial.before({ cloudShellWithdrawn: { ...trial.source.cloudShellWithdrawn, dbiResourceId: `db-${'B'.repeat(24)}` } }),
    /SOURCE_WITHDRAWAL_UNCONFIRMED/);
  assert.equal(trial.calls.length, 0);
});

test('foreign ingress and duplicate or incomplete rule results cannot admit an inventory read', () => {
  const wrong = rules([webGroup, webGroup]);
  for (const [raw, expected] of [
    [{ ...rules(), NextToken: 'page-2' }, /INCOMPLETE_PAGE/], [wrong, /UNEXPECTED_INGRESS/],
    [rules(['sg-42345678901234567', webGroup]), /UNEXPECTED_INGRESS/],
  ]) {
    const trial = fixture(() => raw);
    assert.throws(() => trial.before(), expected);
    assert.throws(() => trial.before(), /ATTEMPT_USED/);
    assert.equal(trial.calls.length, 1);
  }
});

test('present source ENI, pagination or transport failure are terminal for the phase', () => {
  for (const [value, expected] of [
    [{ NetworkInterfaces: [{ NetworkInterfaceId: 'eni-12345678' }] }, /CLIENT_ENI_PRESENT/],
    [{ NetworkInterfaces: [], NextToken: 'page-2' }, /INCOMPLETE_PAGE/], [new Error('Read timeout'), /Read timeout/],
  ]) {
    const trial = fixture((request, normalRules) => {
      if (request.key.endsWith('TargetIngress')) return normalRules();
      if (value instanceof Error) throw value;
      return value;
    });
    assert.throws(() => trial.before(), expected);
    assert.throws(() => trial.before(), /ATTEMPT_USED/);
    assert.equal(trial.calls.length, 2);
  }
});

test('after-disarm rejects unrelated stages and new inbound rules', () => {
  const trial = fixture(() => rules());
  // Supply the expected empty before inventory while keeping the old ingress after disarm.
  const replay = fixture((request, normalRules) => request.key.endsWith('ClientsEni') ? { NetworkInterfaces: [] } : normalRules());
  assert.throws(() => trial.after({ readbackSha256: hash('arbitrary') }), /DISARM_RECEIPT_CHAIN/);
  assert.equal(trial.calls.length, 0);
  const before = replay.before();
  assert.throws(() => replay.after(before, { after: stage('disarm', '000000000002', 30, 32, hash('wrong predecessor')) }), /DISARM_RECEIPT_CHAIN/);
  assert.throws(() => replay.after(before), /UNEXPECTED_INGRESS/);
  assert.equal(replay.calls.length, 3);
});

test('the freeze and submit boundaries prevent too-early or late reads', () => {
  const trial = fixture();
  for (const minute of [19, 50]) {
    trial.moveTo(minute);
    assert.throws(() => trial.before(), /WINDOW/);
  }
  assert.equal(trial.calls.length, 0);
});
