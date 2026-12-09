import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { firstOpenRdsOnlyReadinessRefreshKeys, isFirstOpenRdsOnlyReadinessRefreshReceipt, loadFirstOpenRdsOnlyReadinessRefreshSelectors,
  refreshFirstOpenRdsOnlyReadiness, restoreFirstOpenRdsOnlyReadinessRefreshReceipt }
  from '../ops/aws-sandbox/first-open-rds-only-readiness-refresh.mjs';
import { assertFirstOpenRdsOnlyFreshPaidForward, bindFirstOpenRdsOnlyFreshScope }
  from '../ops/aws-sandbox/first-open-rds-only-fresh-scope.mjs';
import { projectFirstOpenRdsOnlySourceRules } from '../ops/aws-sandbox/first-open-rds-only-source.mjs';

const directory = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const load = file => readFileSync(new URL(file, directory));
const readinessBytes = load('nov30-rds-private-verification-readiness.pending.json');
const preflightReviewBytes = load('execution.review.json');
const authorityBytes = load('t42-rds-private-verification-same-name-fresh-readiness.review.pending.json');
const authorityManifest = JSON.parse(authorityBytes);
const manifest = JSON.parse(load('nov30-rds-private-verification-next-source.review.pending.json'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const openedAt = Date.parse('2026-12-01T15:00:00Z');
const sourceReadyBy = openedAt + 22 * 60_000;
const scope = { scopeSha256: hash(authorityBytes), manifest, authorityManifest, windowKey: '20261201-1500', window: { openedAt, sourceReadyBy } };
const { account, region } = manifest.identity;
const { vpc, subnet, stackId, storageKmsArn } = manifest.resources;
const currentPlatformStack = { stackId, role: 'platform', roleArn: null, stackStatus: 'UPDATE_COMPLETE',
  templateSha256: manifest.stages[0].predecessorTemplateSha256, lastUpdatedAt: '2026-11-30T17:00:00.000Z',
  bindings: Object.fromEntries(Array.from({ length: 7 }, (_, i) => ['resource' + i, 'synthetic' + i])) };
const zoneA = region + 'a';
const zoneB = region + 'b';
const serviceRole = 'AWSServiceRoleForRDS';
const serviceRolePath = '/aws-service-role/rds.amazonaws.com/';
const primaryCidr = '172.31.0.0/16';

function providers() {
  const policy = { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { AWS: '*' }, Resource: '*',
    Action: ['kms:CreateGrant', 'kms:DescribeKey'], Condition: { StringEquals: { 'kms:ViaService': `rds.${region}.amazonaws.com`,
      'kms:CallerAccount': account } }, Sid: 'body-to-discard' }] };
  return {
    vpcPrimaryCidr: { Vpcs: [{ VpcId: vpc, OwnerId: account, CidrBlock: primaryCidr, State: 'available',
      CidrBlockAssociationSet: [{ CidrBlock: primaryCidr, CidrBlockState: { State: 'associated' } }] }] },
    subnets: { Subnets: [{ SubnetId: subnet, VpcId: vpc, OwnerId: account, State: 'available', AvailabilityZone: zoneA,
      CidrBlock: '172.31.16.0/20', AvailableIpAddressCount: 500 }, { SubnetId: 'subnet-aaaaaaaaaaaaaaaaa', VpcId: vpc, OwnerId: account,
      State: 'available', AvailabilityZone: zoneB, CidrBlock: '172.31.32.0/20' }] },
    routeTables: { RouteTables: [{ RouteTableId: 'rtb-006fb14f444eec219', VpcId: vpc, OwnerId: account,
      Associations: [{ Main: true, AssociationState: { State: 'associated' } }], Routes: [
        { DestinationCidrBlock: primaryCidr, GatewayId: 'local', State: 'active' },
        { DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-0bd95cc8d2c24d5d5', State: 'active' },
      ] }] },
    enableDnsSupport: { VpcId: vpc, EnableDnsSupport: { Value: true } },
    enableDnsHostnames: { VpcId: vpc, EnableDnsHostnames: { Value: true } },
    sourceNacl: { NetworkAcls: [{ NetworkAclId: 'acl-0242cbc5a6e71b9b0', VpcId: vpc, OwnerId: account, IsDefault: true,
      Associations: [{ SubnetId: subnet }], Entries: [false, true].map(Egress =>
        ({ Egress, RuleNumber: 100, Protocol: '-1', CidrBlock: '0.0.0.0/0', RuleAction: 'allow' })) }] },
    rdsStorageKey: { KeyMetadata: { Arn: storageKmsArn, KeyId: storageKmsArn.split('/')[1], AWSAccountId: account, KeyManager: 'AWS',
      KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', Enabled: true, KeyState: 'Enabled' } },
    rdsStorageKeyPolicy: { PolicyName: 'default', Policy: JSON.stringify(policy) },
    rdsStorageKeySimulation: { EvaluationResults: ['kms:DescribeKey', 'kms:CreateGrant'].map(EvalActionName =>
      ({ EvalActionName, EvalResourceName: storageKmsArn, EvalDecision: 'allowed', MissingContextValues: [] })) },
    orderable: { OrderableDBInstanceOptions: [{ Engine: 'postgres', EngineVersion: '16.14', DBInstanceClass: 'db.t4g.micro',
      Vpc: true, StorageType: 'gp3', SupportsStorageEncryption: true, MinStorageSize: 20, MaxStorageSize: 200,
      AvailabilityZones: [{ Name: zoneA }, { Name: zoneB }] }] },
    AWSServiceRoleForRDS: { Role: { RoleName: serviceRole, Path: serviceRolePath,
      Arn: `arn:aws:iam::${account}:role${serviceRolePath}${serviceRole}`, AssumeRolePolicyDocument: 'body-to-discard' } },
  };
}

function fake({ responses = providers(), initial = openedAt + 187_000, crossDeadlineKey } = {}) {
  let clock = initial;
  const calls = [];
  const observed = [];
  return { calls, observed, args: { scope, readinessBytes, preflightReviewBytes, currentPlatformStack, now: () => clock,
    onResult: row => observed.push(row), async call(key, parameters, options) {
      calls.push({ key, parameters, options });
      clock = key === crossDeadlineKey ? sourceReadyBy : clock + 1_000;
      const response = responses[key];
      if (response instanceof Error) throw response;
      return response;
    } } };
}

test('fresh verified scope executes exactly eleven pinned reads and exposes only safe hashed projections', async () => {
  const f = fake();
  const receipt = await refreshFirstOpenRdsOnlyReadiness(f.args);
  const rows = loadFirstOpenRdsOnlyReadinessRefreshSelectors({ readinessBytes });
  assert.deepEqual(f.calls.map(row => row.key), firstOpenRdsOnlyReadinessRefreshKeys);
  assert.deepEqual(f.calls, rows.map(({ key, parameters }) => ({ key, parameters, options: { deadlineMs: sourceReadyBy } })));
  assert.deepEqual(receipt.rows, f.observed);
  assert.equal(receipt.reads, 11);
  assert.equal(receipt.maximum, 11);
  assert.equal(receipt.windowKey, scope.windowKey);
  assert.equal(receipt.state, 'RDS_ONLY_FRESH_READINESS_CONFIRMED');
  assert.equal(isFirstOpenRdsOnlyReadinessRefreshReceipt(receipt, scope), true);
  assert.equal(isFirstOpenRdsOnlyReadinessRefreshReceipt(JSON.parse(JSON.stringify(receipt)), scope), false);
  assert.equal(isFirstOpenRdsOnlyReadinessRefreshReceipt(receipt, { ...scope }), false);
  const { readbackSha256, ...fields } = receipt;
  assert.equal(readbackSha256, hash(JSON.stringify(fields)));
  assert(receipt.rows.every(row => row.passed && /^[a-f0-9]{64}$/.test(row.providerReadbackSha256)));
  assert(!JSON.stringify(receipt).includes('body-to-discard'));
});

test('roles, mutated selectors and historical approval cannot pass before requesting provider data', async () => {
  const f = fake();
  await assert.rejects(refreshFirstOpenRdsOnlyReadiness({ ...f.args, currentPlatformStack: { ...currentPlatformStack,
    roleArn: `arn:aws:iam::${account}:role/UnexpectedExecutionRole` } }), /FRESH_CALLER_OWNED_PLATFORM/);
  const changed = structuredClone(scope);
  changed.authorityManifest.directAws.onlyAdd[8].parameters.ResourceArns[0] += '-different';
  await assert.rejects(refreshFirstOpenRdsOnlyReadiness({ ...f.args, scope: changed }), /CURRENT_SELECTORS/);
  const reordered = structuredClone(scope);
  reordered.authorityManifest.directAws.onlyAdd[8].after.pop();
  await assert.rejects(refreshFirstOpenRdsOnlyReadiness({ ...f.args, scope: reordered }), /CURRENT_SELECTORS/);
  await assert.rejects(refreshFirstOpenRdsOnlyReadiness({ ...f.args, scope: { ...scope, scopeSha256: hash(readinessBytes) } }), /CONTEXT/);
  assert.equal(f.calls.length, 0);
});

test('incomplete pages, available-IP exhaustion and conflict with either private /27 stop dependent reads', async () => {
  for (const update of [value => { value.NextToken = 'unread-page'; }, value => { value.Subnets[0].AvailableIpAddressCount = 0; },
    value => { value.Subnets[1].CidrBlock = '172.31.64.128/26'; }]) {
    const responses = providers();
    update(responses.subnets);
    const f = fake({ responses });
    await assert.rejects(refreshFirstOpenRdsOnlyReadiness(f.args), /FIRST_PAGE_INCOMPLETE|SOURCE_OR_PRIVATE_CIDR_UNCONFIRMED/);
    assert.deepEqual(f.calls.map(call => call.key), ['vpcPrimaryCidr', 'subnets']);
    assert.equal(f.observed.at(-1).passed, false);
  }
});

test('KMS failures stop policy or simulate dependencies and do not replay an operation', async () => {
  for (const [key, response, reason] of [
    ['rdsStorageKey', new Error('raw-token-must-not-appear'), 'PROVIDER_READ_FAILED'],
    ['rdsStorageKey', { KeyMetadata: { ...providers().rdsStorageKey.KeyMetadata, KeyManager: 'CUSTOMER' } }, 'PRECONDITION_NOT_MET'],
    ['rdsStorageKeyPolicy', { PolicyName: 'default', Policy: { Statement: [
      ...JSON.parse(providers().rdsStorageKeyPolicy.Policy).Statement, { Effect: 'Deny' },
    ] } }, 'KMS_POLICY_DENY_UNCONFIRMED'],
    ['rdsStorageKeySimulation', { EvaluationResults: providers().rdsStorageKeySimulation.EvaluationResults.map(row => ({ ...row,
      ResourceSpecificResults: [{ EvalResourceName: storageKmsArn, EvalResourceDecision: 'explicitDeny' }] })) },
    'KMS_SIMULATION_RESOURCE_UNCONFIRMED'],
  ]) {
    const f = fake({ responses: { ...providers(), [key]: response } });
    await assert.rejects(refreshFirstOpenRdsOnlyReadiness(f.args), new RegExp(reason));
    assert.equal(f.calls.at(-1).key, key);
    assert.equal(f.observed.at(-1).passed, false);
    assert(!JSON.stringify(f.observed).includes('raw-token-must-not-appear'));
    assert.equal(new Set(f.calls.map(call => call.key)).size, f.calls.length);
  }
});

test('wrong orderability, service role or deadline crossing stops without a success receipt', async () => {
  const responses = providers();
  responses.orderable.OrderableDBInstanceOptions[0].AvailabilityZones.pop();
  const wrongZone = fake({ responses });
  await assert.rejects(refreshFirstOpenRdsOnlyReadiness(wrongZone.args), /PRECONDITION_NOT_MET/);
  assert.equal(wrongZone.calls.at(-1).key, 'orderable');
  const wrongRole = providers();
  wrongRole.AWSServiceRoleForRDS.Role.Path = '/';
  const wrongRoleMock = fake({ responses: wrongRole });
  await assert.rejects(refreshFirstOpenRdsOnlyReadiness(wrongRoleMock.args), /PRECONDITION_NOT_MET/);
  assert.equal(wrongRoleMock.calls.at(-1).key, 'AWSServiceRoleForRDS');
  const late = fake({ crossDeadlineKey: 'rdsStorageKey' });
  await assert.rejects(refreshFirstOpenRdsOnlyReadiness(late.args), /DEADLINE/);
  assert.equal(late.calls.at(-1).key, 'rdsStorageKey');
  assert.equal(late.observed.at(-1).reason, 'DEADLINE');
});

test('a freshly bound field and all eleven actual projections from this scope can unlock the simulated paid gate', async () => {
  const bytes = value => Buffer.from(JSON.stringify(value));
  const approvalBytes = bytes({ schema: 'techlong/t42-rds-only-same-name-fresh-readiness-approval/v1', scopeSha256: scope.scopeSha256,
    observedAtLocal: '2026-12-01T09:57:00-05:00', confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true });
  const consoleAt = '2026-12-01T09:59:00-05:00';
  const consoleReceiptBytes = bytes({ schema: 'techlong/t42-rds-only-same-name-console-ready/v1', scopeSha256: scope.scopeSha256,
    observedAtLocal: consoleAt, userConfirmed: true, namesakeAbsent: true, networkPreserved: true, account, region,
    principalArn: manifest.identity.consolePrincipalArn, cloudShellName: manifest.resources.cloudShellName });
  const localRoot = new URL('../', import.meta.url);
  const boundScope = bindFirstOpenRdsOnlyFreshScope({ reviewBytes: authorityBytes, approvalBytes, consoleReceiptBytes,
    openedAt: '2026-12-01T10:00:00-05:00', now: openedAt,
    actor: { ...manifest.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
      identityObservedAt: '2026-12-01T09:58:00-05:00', consoleObservedAt: consoleAt, outerExpiresAt: '2026-12-01T13:00:00-05:00' },
    readArtifact: file => readFileSync(new URL(file, localRoot)) });
  const f = fake();
  const readiness = await refreshFirstOpenRdsOnlyReadiness({ ...f.args, scope: boundScope });
  const sourceGroupId = 'sg-11112222333344445';
  const environmentId = 'synthetic-cloudshell-environment';
  const sessionId = 'synthetic-cloudshell-session';
  const privateIpv4 = '172.31.17.103';
  const eniId = 'eni-11112222333344445';
  const stamp = minutes => new Date(openedAt + minutes * 60_000).toISOString();
  const sourcePreparation = { sourceGroupId, isolatedReadback: projectFirstOpenRdsOnlySourceRules({ result: { SecurityGroupRules: [] },
    groupId: sourceGroupId, phase: 'isolated' }) };
  const sourceEvidence = { sourceGroupId, observedAt: stamp(8), eniResult: { NetworkInterfaces: [{ NetworkInterfaceId: eniId, Status: 'in-use',
    OwnerId: account, VpcId: vpc, SubnetId: subnet, PrivateIpAddress: privateIpv4, RequesterManaged: false,
    Groups: [{ GroupId: sourceGroupId }], TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }] }] },
  consoleEvidence: { userConfirmed: true, state: 'active', account, region, principalArn: manifest.identity.consolePrincipalArn,
    name: manifest.resources.cloudShellName, vpcId: vpc, subnetId: subnet, sourceGroupId, environmentId, sessionId, observedAt: stamp(6) },
  diagnostics: { environmentId, sessionId, privateIpv4, psqlVersion: '16.15', caSha256: manifest.handoff.ca.sha256,
    sqlSha256: manifest.handoff.sql.sha256, observedAt: stamp(7) },
  browserEvidence: { environment: { operation: 'createEnvironment', environmentId, succeeded: true, observedAt: stamp(4) },
    session: { operation: 'createSession', requestEnvironmentId: environmentId, sessionId, succeeded: true, observedAt: stamp(5) } } };
  const inputs = { scope: boundScope, readiness, sourcePreparation, sourceEvidence, remainingReads: 117, remainingWrites: 10,
    now: Date.parse(stamp(9)) };
  assert.equal(assertFirstOpenRdsOnlyFreshPaidForward(inputs).state, 'RDS_ONLY_PAID_FORWARD_READY');
  assert.throws(() => assertFirstOpenRdsOnlyFreshPaidForward({ ...inputs, readiness: { ...readiness } }), /FRESH_READINESS/);
  assert.throws(() => restoreFirstOpenRdsOnlyReadinessRefreshReceipt({ readiness }, boundScope), /CHECKPOINT_CONTEXT/);
});
