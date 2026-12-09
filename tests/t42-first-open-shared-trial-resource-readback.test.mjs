import assert from 'node:assert/strict';
import test from 'node:test';
import { createFirstOpenSharedTrialResourceReadback, firstOpenSharedTrialResourceSelector } from '../ops/aws-sandbox/first-open-shared-trial-resource-readback.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const vpc = 'vpc-011dab69fff93972b';
const stackId = `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`;
const dbInstanceIdentifier = 'techlong-sandbox-control-pg16';
const dbInstanceArn = `arn:aws:rds:${region}:${account}:db:${dbInstanceIdentifier}`;
const dbiResourceId = `db-${'A'.repeat(24)}`;
const albName = 'techlong-sandbox-shared-v1';
const albSuffix = `app/${albName}/1111111111111111`;
const albArn = `arn:aws:elasticloadbalancing:${region}:${account}:loadbalancer/${albSuffix}`;
const subnetIds = ['subnet-11111111', 'subnet-22222222'];
const eniIds = ['eni-11111111', 'eni-22222222'];
const targetGroupId = 'sg-11111111';
const scope = '1'.repeat(64);
const hash = character => character.repeat(64);
const opening = Date.parse('2026-11-29T16:00:00Z');
const at = minute => new Date(opening + minute * 60_000).toISOString();
const providerError = code => Object.assign(Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode: code });

function stage(name, started, confirmed, bindings = {}) {
  return { state: 'confirmed', stackStatus: 'UPDATE_COMPLETE', stackId, trialScopeSha256: scope,
    startedAt: at(started), observedAt: at(confirmed), readbackSha256: hash(String(confirmed % 10)), templateSha256: hash('d'), bindings,
    changeSetArn: `arn:aws:cloudformation:${region}:${account}:changeSet/t42p-20261129-1100-${name}/00000000-0000-0000-0000-000000000001` };
}

const forwardInput = {
  preflightRdsName: { key: 'rdsName', passed: true, observedAt: at(-5), evidence: { exists: false, providerCode: 'DBInstanceNotFound' } },
  forward: stage('forward', 1, 3, Object.fromEntries([
    ['FirstOpenPostgresDatabase', 'AWS::RDS::DBInstance', dbInstanceIdentifier],
    ['FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup', targetGroupId],
    ['FirstOpenSharedAlb', 'AWS::ElasticLoadBalancingV2::LoadBalancer', albArn],
    ['FirstOpenSharedApplicationSubnetA', 'AWS::EC2::Subnet', subnetIds[0]],
    ['FirstOpenSharedApplicationSubnetB', 'AWS::EC2::Subnet', subnetIds[1]],
  ].map(([name, type, physicalId]) => [name, { type, physicalId }]))),
};

function rds(protection, overrides) {
  return { DBInstances: [{ DBInstanceIdentifier: dbInstanceIdentifier, DBInstanceArn: dbInstanceArn, DbiResourceId: dbiResourceId,
    DBSubnetGroup: { VpcId: vpc }, InstanceCreateTime: at(2).replace('Z', '+00:00'), DBInstanceClass: 'db.t4g.micro',
    Engine: 'postgres', EngineVersion: '16.14', StorageType: 'gp3', AllocatedStorage: 20, StorageEncrypted: true,
    KmsKeyId: `arn:aws:kms:${region}:${account}:key/637acceb-4c09-49d5-ac95-7ff8b22069a9`, MultiAZ: false,
    PubliclyAccessible: false, DeletionProtection: protection, DBInstanceStatus: 'available',
    Endpoint: { Port: 5432, Address: `${dbInstanceIdentifier}.abcd1234.${region}.rds.amazonaws.com` },
    VpcSecurityGroups: [{ VpcSecurityGroupId: targetGroupId, Status: 'active' }], PendingModifiedValues: {},
    RawFixtureOnly: 'mock sensitive body', ...overrides }] };
}

function alb() {
  return { LoadBalancers: [{ LoadBalancerArn: albArn, LoadBalancerName: albName, VpcId: vpc, Type: 'application', Scheme: 'internet-facing',
    IpAddressType: 'ipv4', State: { Code: 'active' },
    AvailabilityZones: subnetIds.map((SubnetId, index) => ({ SubnetId, ZoneName: `${region}${'ab'[index]}` })) }] };
}

function network() {
  return { NetworkInterfaces: eniIds.map((NetworkInterfaceId, index) => ({ NetworkInterfaceId, VpcId: vpc,
    SubnetId: subnetIds[index], Description: `ELB ${albSuffix}`, RequesterManaged: true,
    Status: 'in-use', InterfaceType: 'load_balancer', OwnerId: account,
    ...(index ? { PrivateIpAddresses: [{ Association: { PublicIp: '198.51.100.2' } }] } : { Association: { PublicIp: '198.51.100.1' } }),
  })) };
}

function setup(overrides = {}) {
  let moment = 4;
  const calls = [];
  const replies = {
    rdsForward: () => rds(true), rdsBeforeDisarm: () => rds(true), rdsAfterDisarm: () => rds(false),
    albForward: alb, albEniForward: network,
    albFinal: () => { throw providerError('LoadBalancerNotFound'); }, albEniFinal: () => ({ NetworkInterfaces: [] }),
    rdsFinal: () => { throw providerError('DBInstanceNotFoundFault'); }, ...overrides,
  };
  const collector = createFirstOpenSharedTrialResourceReadback({ trialScopeSha256: scope, now: () => Date.parse(at(moment)),
    read(key, parameters) {
      calls.push(key);
      assert.deepEqual(parameters, firstOpenSharedTrialResourceSelector(key, { albArn }).parameters);
      return replies[key]();
    } });
  return { collector, calls, moveTo(value) { moment = value; } };
}

function connectionEvidence(ownership, after, offset, properties = {}) {
  return { trialScopeSha256: scope, dbInstanceArn, dbiResourceId, ownershipReadbackSha256: ownership.readbackSha256,
    afterReadbackSha256: after.readbackSha256, observedAt: at(offset), readbackSha256: hash('e'), syntheticOnly: true,
    activeConsumers: 0, openDbConnections: 0, source: 'verified-network-and-attempt-ledger', neverConnected: true,
    networkReadbackSha256: hash('f'), attemptLedgerSha256: hash('7'), ...properties };
}

function feeInput(ownership, edge, eniReleaseEvidence) {
  return { ownership, edge, retired: stage('retire', 31, 35), eniReleaseEvidence,
    cloudShellWithdrawn: { trialScopeSha256: scope, dbArn: dbInstanceArn, dbiResourceId, withdrawalSha256: hash('a'),
      observedAt: at(22), environmentAbsent: true, eniAbsent: true, targetIngressAbsent: true, sourceGroupAbsent: true } };
}

function released(edge, properties = {}) {
  return { source: 'approved-independent-eni-id-filter', operation: 'DescribeNetworkInterfaces', complete: true, returnedCount: 0,
    filterIds: [...eniIds], trialScopeSha256: scope, approvalSha256: hash('a'), edgeReadbackSha256: edge.readbackSha256,
    readbackSha256: hash('b'), observedAt: at(36), ...properties };
}

test('binds a newly created protected PostgreSQL and initial ALB addresses to independent platform readback', async () => {
  const { collector, calls } = setup();
  const { ownership, edge, resources } = await collector.observeForward(forwardInput);
  assert.deepEqual(calls, ['rdsForward', 'albForward', 'albEniForward']);
  assert.equal(ownership.dbiResourceId, dbiResourceId);
  assert.equal(ownership.ownerStackId, stackId);
  assert.equal(ownership.installReadbackSha256, forwardInput.forward.readbackSha256);
  assert.equal(ownership.nameAbsentBeforeTrial, true);
  assert.equal(ownership.deletionProtection, true);
  assert.equal(ownership.openDbConnections, undefined);
  assert.equal(resources.albArn, albArn);
  assert.deepEqual(edge.interfaces.map(row => row.id), eniIds);
  assert.deepEqual(edge.interfaces.flatMap(row => row.publicIpv4), ['198.51.100.1', '198.51.100.2']);
  assert.ok(!JSON.stringify(resources).includes('sensitive'));
});

test('rejects unproved name vacancy, replaced ownership, and incomplete initial ENI coverage', async () => {
  for (const [overrides, input, error, calls] of [
    [{}, { ...forwardInput, preflightRdsName: undefined }, /PRETRIAL_RDS_NAME/, []],
    [{ rdsForward: () => rds(true, { InstanceCreateTime: at(-60) }) }, forwardInput, /RDS_IDENTITY/, ['rdsForward']],
    [{ albEniForward: () => ({ NetworkInterfaces: network().NetworkInterfaces.slice(0, 1) }) }, forwardInput,
      /ALB_ENI_COVERAGE/, ['rdsForward', 'albForward', 'albEniForward']],
    [{ albEniForward: () => ({ ...network(), NextToken: 'opaque' }) }, forwardInput,
      /ENI_PAGE/, ['rdsForward', 'albForward', 'albEniForward']],
  ]) {
    const fixture = setup(overrides);
    await assert.rejects(fixture.collector.observeForward(input), error);
    assert.deepEqual(fixture.calls, calls);
  }
});

test('requires independently scoped zero-connection evidence for both protection observations', async () => {
  const fixture = setup();
  const { ownership } = await fixture.collector.observeForward(forwardInput);
  const before = { phase: 'before-disarm', ownership, after: { readbackSha256: hash('c'), observedAt: at(26) } };
  fixture.moveTo(28);
  await assert.rejects(fixture.collector.observeRdsAvailability(before), /INDEPENDENT_CONNECTION_PROOF/);
  assert.equal(fixture.calls.at(-1), 'albEniForward');
  const available = await fixture.collector.observeRdsAvailability({ ...before, connectionEvidence: connectionEvidence(ownership, before.after, 27) });
  assert.equal(available.deletionProtection, true);
  assert.equal(available.openDbConnections, 0);
  assert.equal(available.connectionReadbackSha256, hash('e'));
  fixture.moveTo(31);
  const after = { phase: 'after-disarm', ownership, after: stage('disarm', 28, 30) };
  const approved = connectionEvidence(ownership, after.after, 31, { source: 'approved-database-observation' });
  await assert.rejects(fixture.collector.observeRdsAvailability({ ...after, connectionEvidence: approved }), /INDEPENDENT_CONNECTION_PROOF/);
  const disarmed = await fixture.collector.observeRdsAvailability({ ...after, connectionEvidence: { ...approved, approvalSha256: hash('a') } });
  assert.equal(disarmed.deletionProtection, false);
  assert.deepEqual(fixture.calls.slice(-2), ['rdsBeforeDisarm', 'rdsAfterDisarm']);
});

test('scoped empty ALB ENI list needs separate exact ID proof before the typed RDS absence is requested', async () => {
  let attempts = 0;
  const fixture = setup({ albEniFinal: () => ({ NetworkInterfaces: attempts++ === 0 ? network().NetworkInterfaces.slice(0, 1) : [] }) });
  const { ownership, edge } = await fixture.collector.observeForward(forwardInput);
  fixture.moveTo(37);
  const input = feeInput(ownership, edge);
  const remaining = await fixture.collector.observeFeeStop(input);
  assert.equal(remaining.state, 'WAIT_ALB_ENI_ABSENCE');
  assert.deepEqual(remaining.remainingScopedEniIds, [eniIds[0]]);
  const scoped = await fixture.collector.observeFeeStop(input);
  assert.equal(scoped.state, 'WAIT_EXACT_ENI_RELEASE');
  assert.equal(scoped.scopedEdgeReadback.descriptionScopedEnis, 0);
  assert.deepEqual(scoped.expectedEniIds, eniIds);
  for (const proof of [released(edge, { filterIds: [eniIds[0]] }), released(edge, { complete: false }),
    released(edge, { returnedCount: 1 }), released(edge, { observedAt: at(34) }), released(edge, { approvalSha256: scope })]) {
    await assert.rejects(fixture.collector.observeFeeStop({ ...input, eniReleaseEvidence: proof }), /EXACT_ENI_RELEASE_PROOF/);
  }
  assert.ok(!fixture.calls.includes('rdsFinal'));
  const stopped = await fixture.collector.observeFeeStop({ ...input, eniReleaseEvidence: released(edge) });
  assert.equal(stopped.state, 'INDEPENDENT_FEE_STOP_OBSERVED');
  assert.equal(stopped.platformWithdrawn.remainingPublicIpv4, 0);
  assert.equal(stopped.rdsReadback.errorCode, 'DBInstanceNotFoundFault');
  assert.equal(stopped.rdsReadback.ownershipReadbackSha256, ownership.readbackSha256);
  assert.deepEqual(fixture.calls.slice(3), ['albFinal', 'albEniFinal', 'albEniFinal', 'rdsFinal']);
});

test('plain errors, permission failures, and successful empty responses do not certify absence', async () => {
  for (const [key, result] of [
    ['albFinal', () => ({ LoadBalancers: [] })],
    ['albFinal', () => { throw Error('LoadBalancerNotFound'); }],
    ['rdsFinal', () => ({ DBInstances: [] })],
    ['rdsFinal', () => { throw providerError('AccessDenied'); }],
  ]) {
    const fixture = setup({ [key]: result });
    const { ownership, edge } = await fixture.collector.observeForward(forwardInput);
    fixture.moveTo(37);
    await assert.rejects(fixture.collector.observeFeeStop(feeInput(ownership, edge, released(edge))));
    assert.equal(fixture.calls.at(-1), key);
  }
});
