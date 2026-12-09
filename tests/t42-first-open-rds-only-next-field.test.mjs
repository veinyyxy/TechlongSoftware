import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createFirstOpenRdsOnlyNextDispatcher } from '../ops/aws-sandbox/first-open-rds-only-next-dispatch.mjs';
import { runFirstOpenRdsOnlyNextField } from '../ops/aws-sandbox/first-open-rds-only-next-field.mjs';
import { bindFirstOpenRdsOnlyNextScope } from '../ops/aws-sandbox/first-open-rds-only-next-scope.mjs';
import { assertFirstOpenRdsOnlyFreshPaidForward, bindFirstOpenRdsOnlyFreshScope } from '../ops/aws-sandbox/first-open-rds-only-fresh-scope.mjs';
import { restoreFirstOpenRdsOnlyFreshPreflightCheckpoint } from '../ops/aws-sandbox/first-open-rds-only-fresh-preflight-checkpoint.mjs';
import { restoreFirstOpenRdsOnlyFreshSourceCheckpoint } from '../ops/aws-sandbox/first-open-rds-only-fresh-source-checkpoint.mjs';
import { projectFirstOpenRdsOnlyForwardExecution, rehydrateFirstOpenRdsOnlyForwardInstalled, verifyFirstOpenRdsOnlyForwardTerminal } from '../ops/aws-sandbox/first-open-rds-only-forward-terminal.mjs';
import { refreshFirstOpenRdsOnlyReadiness } from '../ops/aws-sandbox/first-open-rds-only-readiness-refresh.mjs';
import { buildFirstOpenTrialRdsVerificationChangeSetRequests, projectFirstOpenTrialStack } from '../ops/aws-sandbox/first-open-shared-trial-changeset.mjs';

const root = new URL('../', import.meta.url);
const directory = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const read = file => readFileSync(new URL(file, root));
const reviewBytes = read(directory + 'nov30-rds-private-verification-next-source.review.pending.json');
const manifest = JSON.parse(reviewBytes);
const oldReviewBytes = read(manifest.binds.oldReview.file);
const { account, region, principalArn, principalUserId } = manifest.identity;
const { stackId, vpc, subnet, cloudShellName, dbArn, dbName, storageKmsArn } = manifest.resources;
const templates = Object.fromEntries(manifest.stages.map(stage => [stage.phase, read(stage.template.file)]));
const documents = Object.fromEntries(Object.entries(templates).map(([key, bytes]) => [key, JSON.parse(bytes)]));
const minute = 60_000;
const start = Date.parse(manifest.recordedAtLocalPowerShell) + 2 * minute;
const iso = value => new Date(value).toISOString();
const at = minutes => iso(start + minutes * minute);
const localAt = value => iso(value - 5 * 60 * minute).replace('Z', '-05:00');
const provider = awsErrorCode => Object.assign(Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value));
const identity = { Account: account, Arn: principalArn, UserId: principalUserId };
const tags = [{ Key: 'Owner', Value: 'fixture' }];
const stackParameters = [{ ParameterKey: 'ControllerLease', ParameterValue: 'fixture' },
  { ParameterKey: 'HostingExpiresAt', ParameterValue: '2026-12-01T00:00:00Z' }];
const sourceGroupId = 'sg-0123456789abcdef1';
const defaultRuleId = 'sgr-0123456789abcdef1';
const egressRuleId = 'sgr-0123456789abcdef2';
const ingressRuleId = 'sgr-0123456789abcdef3';
const eniId = 'eni-0123456789abcdef1';
const environmentId = 'environment-01234567';
const sessionId = 'session-0123456789';
const privateIpv4 = '172.31.18.15';
const dbiResourceId = 'db-ABCDEFGH1234567890';
const secretArn = 'arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-01234567-1234-0000-1234-0123456789ab-aBcD12';
const versionId = '01234567-1111-2222-3333-444444444444';
const host = dbName + '.abcdef123.ca-central-1.rds.amazonaws.com';
const physical = {
  FirstOpenPostgresDatabase: dbName,
  FirstOpenPostgresSecurityGroup: 'sg-0123456789abcdef2',
  FirstOpenPostgresParameters: 't42-test-parameters',
  FirstOpenPostgresSubnetGroup: 't42-test-subnets',
  FirstOpenSharedRdsRouteTable: 'rtb-0123456789abcdef1',
  FirstOpenSharedRdsSubnetA: 'subnet-0123456789abcdef1',
  FirstOpenSharedRdsSubnetB: 'subnet-0123456789abcdef2',
  FirstOpenSharedRdsSubnetRouteA: 'rtbassoc-0123456789abcdef1',
  FirstOpenSharedRdsSubnetRouteB: 'rtbassoc-0123456789abcdef2',
};
const targetGroupId = physical.FirstOpenPostgresSecurityGroup;
const scope = bindFirstOpenRdsOnlyNextScope({
  reviewBytes, approvalBytes: Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-next-source-field-approval/v1',
    scopeSha256: sha(reviewBytes), confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true,
    observedAtLocal: at(-1) })),
  openedAt: at(0), now: start, readArtifact: read,
  actor: { ...manifest.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
    identityObservedAt: at(-1), consoleObservedAt: at(-1), outerExpiresAt: at(140) },
});
const freshReviewBytes = read(directory + 't42-rds-private-verification-same-name-fresh-readiness.review.pending.json');
const freshReview = JSON.parse(freshReviewBytes);
function freshScope() {
  const started = Date.parse('2026-11-30T23:18:01.001-05:00');
  const consoleObservedAt = localAt(started - minute);
  const scopeSha256 = sha(freshReviewBytes);
  return bindFirstOpenRdsOnlyFreshScope({ reviewBytes: freshReviewBytes, now: started, openedAt: localAt(started), readArtifact: read,
    approvalBytes: json({ schema: 'techlong/t42-rds-only-same-name-fresh-readiness-approval/v1', scopeSha256,
      observedAtLocal: localAt(started - 100_000), confirmedInUserChat: true, attendsUntilIndependentStop: true,
      privatePsqlHandoffByUser: true }),
    consoleReceiptBytes: json({ schema: 'techlong/t42-rds-only-same-name-console-ready/v1', scopeSha256, userConfirmed: true,
      namesakeAbsent: true, networkPreserved: true, account, region, principalArn, cloudShellName, observedAtLocal: consoleObservedAt }),
    actor: { ...manifest.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
      identityObservedAt: localAt(started - 80_000), consoleObservedAt, outerExpiresAt: localAt(started + 140 * minute) },
  });
}
const template = phase => ({ TemplateBody: templates[phase].toString('utf8'), StagesAvailable: ['Original'] });
const bindings = phase => ({ StackResourceSummaries: Object.entries(documents[phase].Resources)
  .map(([LogicalResourceId, resource]) => ({ LogicalResourceId, ResourceType: resource.Type,
    PhysicalResourceId: physical[LogicalResourceId] ?? 'fixture-' + LogicalResourceId, ResourceStatus: 'UPDATE_COMPLETE' })) });
const stacks = (phase, lastUpdatedAt) => ({ Stacks: [{ StackId: stackId, StackName: stackId.split('/')[1],
  StackStatus: 'UPDATE_COMPLETE', LastUpdatedTime: lastUpdatedAt, Tags: tags, Parameters: stackParameters,
  Outputs: Object.keys(documents[phase].Outputs).map(OutputKey => ({ OutputKey, OutputValue: 'fixture-' + OutputKey })),
}] });
const expected = { snapshot: projectFirstOpenTrialStack({ stackId, expectedTemplateSha256: manifest.stages[0].predecessorTemplateSha256,
  describeStacks: stacks('retire', at(-3)), getTemplate: template('retire'), listStackResources: bindings('retire') }) };
const groupRow = { GroupId: sourceGroupId, OwnerId: account, VpcId: vpc, GroupName: cloudShellName,
  Description: 'T4.2 one-time private RDS verification source', IpPermissions: [] };
const eniRow = { NetworkInterfaceId: eniId, OwnerId: account, VpcId: vpc, SubnetId: subnet, Status: 'in-use', PrivateIpAddress: privateIpv4,
  RequesterManaged: false, Operator: { Managed: false }, Groups: [{ GroupId: sourceGroupId }],
  TagSet: [{ Key: 'ManagedByCloudShell', Value: '' }] };
const defaultRule = { GroupId: sourceGroupId, GroupOwnerId: account, SecurityGroupRuleId: defaultRuleId,
  IsEgress: true, IpProtocol: '-1', CidrIpv4: '0.0.0.0/0' };
const peerRule = (GroupId, peer, SecurityGroupRuleId, IsEgress) => ({ GroupId, GroupOwnerId: account,
  SecurityGroupRuleId, IsEgress, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
  ReferencedGroupInfo: { GroupId: peer, UserId: account, VpcId: vpc } });
const egressRule = peerRule(sourceGroupId, targetGroupId, egressRuleId, true);
const ingressRule = peerRule(targetGroupId, sourceGroupId, ingressRuleId, false);

function projectedInstance(createdAt, protection) {
  return { DBInstances: [{
    DBInstanceIdentifier: dbName, DBInstanceArn: dbArn, DbiResourceId: dbiResourceId, InstanceCreateTime: createdAt,
    DBInstanceStatus: 'available', DBName: 'techlong_control', Engine: 'postgres', EngineVersion: '16.14', DBInstanceClass: 'db.t4g.micro',
    StorageEncrypted: true, KmsKeyId: storageKmsArn, StorageType: 'gp3', AllocatedStorage: 20, PubliclyAccessible: false,
    MultiAZ: false, DeletionProtection: protection, PendingModifiedValues: {}, Endpoint: { Port: 5432, Address: host },
    DBSubnetGroup: { VpcId: vpc, DBSubnetGroupName: physical.FirstOpenPostgresSubnetGroup,
      Subnets: [physical.FirstOpenSharedRdsSubnetA, physical.FirstOpenSharedRdsSubnetB].map(SubnetIdentifier => ({ SubnetIdentifier })) },
    DBParameterGroups: [{ DBParameterGroupName: physical.FirstOpenPostgresParameters }],
    VpcSecurityGroups: [{ VpcSecurityGroupId: targetGroupId, Status: 'active' }], MasterUsername: 'techlongadmin',
    MasterUserSecret: { SecretArn: secretArn, SecretStatus: 'active' },
  }] };
}

function readinessResponses() {
  const cidr = '172.31.0.0/16';
  const azs = [region + 'a', region + 'b'];
  const roleName = 'AWSServiceRoleForRDS';
  const rolePath = '/aws-service-role/rds.amazonaws.com/';
  const kmsActions = ['kms:DescribeKey', 'kms:CreateGrant'];
  const statement = { Effect: 'Allow', Principal: { AWS: '*' }, Resource: '*', Action: kmsActions,
    Condition: { StringEquals: { 'kms:ViaService': `rds.${region}.amazonaws.com`, 'kms:CallerAccount': account } } };
  return {
    vpcPrimaryCidr: { Vpcs: [{ VpcId: vpc, OwnerId: account, CidrBlock: cidr, State: 'available',
      CidrBlockAssociationSet: [{ CidrBlock: cidr, CidrBlockState: { State: 'associated' } }] }] },
    subnets: { Subnets: [{ SubnetId: subnet, VpcId: vpc, OwnerId: account, State: 'available', AvailabilityZone: azs[0],
      CidrBlock: '172.31.16.0/20', AvailableIpAddressCount: 500 }, { SubnetId: 'subnet-aaaaaaaaaaaaaaaaa', VpcId: vpc,
      OwnerId: account, State: 'available', AvailabilityZone: azs[1], CidrBlock: '172.31.32.0/20' }] },
    routeTables: { RouteTables: [{ RouteTableId: 'rtb-006fb14f444eec219', VpcId: vpc, OwnerId: account,
      Associations: [{ Main: true, AssociationState: { State: 'associated' } }], Routes: [
        { DestinationCidrBlock: cidr, GatewayId: 'local', State: 'active' },
        { DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-0bd95cc8d2c24d5d5', State: 'active' },
      ] }] },
    enableDnsSupport: { VpcId: vpc, EnableDnsSupport: { Value: true } },
    enableDnsHostnames: { VpcId: vpc, EnableDnsHostnames: { Value: true } },
    sourceNacl: { NetworkAcls: [{ NetworkAclId: 'acl-0242cbc5a6e71b9b0', VpcId: vpc, OwnerId: account, IsDefault: true,
      Associations: [{ SubnetId: subnet }], Entries: [false, true].map(Egress =>
        ({ Egress, RuleNumber: 100, Protocol: '-1', CidrBlock: '0.0.0.0/0', RuleAction: 'allow' })) }] },
    rdsStorageKey: { KeyMetadata: { Arn: storageKmsArn, KeyId: storageKmsArn.split('/')[1], AWSAccountId: account, KeyManager: 'AWS',
      KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', Enabled: true, KeyState: 'Enabled' } },
    rdsStorageKeyPolicy: { PolicyName: 'default', Policy: JSON.stringify({ Version: '2012-10-17', Statement: [statement] }) },
    rdsStorageKeySimulation: { EvaluationResults: kmsActions.map(EvalActionName =>
      ({ EvalActionName, EvalResourceName: storageKmsArn, EvalDecision: 'allowed', MissingContextValues: [] })) },
    orderable: { OrderableDBInstanceOptions: [{ Engine: 'postgres', EngineVersion: '16.14', DBInstanceClass: 'db.t4g.micro',
      Vpc: true, StorageType: 'gp3', SupportsStorageEncryption: true, MinStorageSize: 20, MaxStorageSize: 200,
      AvailabilityZones: azs.map(Name => ({ Name })) }] },
    AWSServiceRoleForRDS: { Role: { RoleName: roleName, Path: rolePath, Arn: `arn:aws:iam::${account}:role${rolePath}${roleName}` } },
  };
}

function harness({ actorMismatch = false, startSource = true, approveSecret = false, activeScope = scope,
  staleReadiness = false, badProvider = false, rawSource = false, restorePreflight, resumeAt } = {}) {
  const opened = activeScope.window.openedAt;
  const activeAt = minutes => iso(opened + minutes * minute);
  const fresh = activeScope !== scope;
  const readyResponses = fresh ? readinessResponses() : {};
  if (badProvider) readyResponses.enableDnsHostnames.EnableDnsHostnames.Value = false;
  let now = resumeAt ?? opened;
  let activeKey;
  let current = 'retire';
  let changedAt = at(-3);
  let createdAt;
  let defaultRevoked = false;
  let egressAllowed = false;
  let ingressAllowed = false;
  let groupDeleted = false;
  const attempts = [];
  const transportedActions = [];
  const notes = [];
  const asks = [];
  let dispatch;
  const previous = { forward: 'retire', disarm: 'forward', retire: 'disarm' };

  function changeSet(phase, arn, executionStatus) {
    const stage = manifest.stages.find(row => row.phase === phase);
    return { ChangeSetId: arn, ChangeSetName: 't42p-' + activeScope.windowKey + '-' + phase,
      StackId: stackId, StackName: stackId.split('/')[1], Status: 'CREATE_COMPLETE', ExecutionStatus: executionStatus, Tags: tags,
      Parameters: stackParameters.map(({ ParameterKey }) => ({ ParameterKey, UsePreviousValue: true })),
      Changes: Object.entries(stage.resourceActions).map(([LogicalResourceId, Action]) => {
        const doc = documents[Action === 'Remove' ? previous[phase] : phase];
        const change = { Action, LogicalResourceId, ResourceType: doc.Resources[LogicalResourceId].Type };
        if (Action === 'Remove') change.PolicyAction = 'Delete';
        if (Action === 'Modify') Object.assign(change, { Replacement: 'False', Scope: ['Properties'],
          Details: [{ Target: { Attribute: 'Properties', Name: 'DeletionProtection', RequiresRecreation: 'Never' } }],
        });
        return { Type: 'Resource', ResourceChange: change };
      }),
    };
  }

  async function callTransport({ service, action, parameters }) {
    transportedActions.push(`${service}:${action}`);
    if (Object.hasOwn(readyResponses, activeKey)) return readyResponses[activeKey];
    if (activeKey.startsWith('sim-')) return { EvaluationResults: parameters.ActionNames.map(EvalActionName =>
      ({ EvalActionName, EvalDecision: 'allowed', EvalResourceName: '*' })) };
    switch (activeKey) {
      case 'identity': return actorMismatch ? { ...identity, Account: '111111111111' } : identity;
      case 'pre-start-stack': return stacks('retire', at(-3));
      case 'pre-start-original': return template('retire');
      case 'pre-start-bindings': return bindings('retire');
      case 'pre-start-policy': return {};
      case 'pre-start-rds-name':
      case 'rds-final': throw provider('DBInstanceNotFound');
      case 'source-name-before-create': return { SecurityGroups: [] };
      case 'source-eni-inventory':
      case 'source-vpc-group-dependencies':
      case 'source-eni-release': return { NetworkInterfaces: [] };
      case 'source-eni-bound': return { NetworkInterfaces: [eniRow] };
      case 'source-specific-group': return { SecurityGroups: groupDeleted ? [] : [groupRow] };
      case 'source-create': return { GroupId: sourceGroupId };
      case 'source-rules': return { SecurityGroupRules: egressAllowed ? [egressRule] : defaultRevoked ? [] : [defaultRule] };
      case 'source-revoke-ipv4-default': defaultRevoked = true; return { Return: true };
      case 'source-permit-egress': egressAllowed = true; return { Return: true, SecurityGroupRules: [egressRule] };
      case 'source-delete': groupDeleted = true; return {};
      case 'rds-forward':
      case 'rds-before-disarm': return projectedInstance(createdAt, true);
      case 'rds-after-disarm': return projectedInstance(createdAt, false);
      case 'rds-secret-metadata': return { ARN: secretArn, OwningService: 'rds', VersionIdsToStages: { [versionId]: ['AWSCURRENT'] } };
      case 'rds-secret-permission': return { EvaluationResults: [{ EvalActionName: 'secretsmanager:GetSecretValue', EvalDecision: 'allowed',
        EvalResourceName: 'arn:${Partition}:secretsmanager:${Region}:${Account}:secret:${SecretId}',
        ResourceSpecificResults: [{ EvalResourceName: secretArn, EvalResourceDecision: 'allowed' }] }] };
      case 'target-ingress': return { SecurityGroupRules: ingressAllowed ? [ingressRule] : [] };
      case 'target-permit-ingress':
        assert.equal(egressAllowed, true);
        ingressAllowed = true;
        return { Return: true, SecurityGroupRules: [ingressRule] };
      case 'target-revoke-ingress':
        assert.equal(ingressAllowed, true);
        assert.deepEqual(parameters.SecurityGroupRuleIds, [ingressRuleId]);
        ingressAllowed = false;
        return { Return: true };
      case 'final-rds-group': return { SecurityGroups: [] };
      case 'final-rds-subnets': return { Subnets: [] };
      case 'final-rds-route':
      case 'final-rds-route-associations': return { RouteTables: [] };
      case 'final-rds-parameters': throw provider('DBParameterGroupNotFound');
      case 'final-rds-subnet-group': throw provider('DBSubnetGroupNotFoundFault');
      case 'final-rds-secret': throw provider('ResourceNotFoundException');
      case 'final-rds-backups': return { DBInstanceAutomatedBackups: [] };
      case 'final-rds-snapshots': return { DBSnapshots: [] };
      default: {
        const divider = activeKey.indexOf('-');
        const phase = activeKey.slice(0, divider);
        const action = activeKey.slice(divider + 1);
        switch (action) {
          case 'no-other-changes': return { Summaries: [] };
          case 'create': return { StackId: stackId, Id: 'arn:aws:cloudformation:ca-central-1:402010193138:changeSet/' +
            parameters.ChangeSetName + '/01234567-89ab-cdef-0123-456789abcdef' };
          case 'preview': return changeSet(phase, parameters.ChangeSetName, 'AVAILABLE');
          case 'preview-original':
          case 'independent-original': return template(phase);
          case 'pre-execute-stack': return stacks(current, changedAt);
          case 'execute':
            now += 1000;
            current = phase;
            changedAt = iso(now);
            if (phase === 'forward') createdAt = changedAt;
            return {};
          case 'execute-poll':
          case 'independent-stack': return stacks(current, changedAt);
          case 'independent-change': return changeSet(phase, parameters.ChangeSetName, 'EXECUTE_COMPLETE');
          case 'independent-bindings': return bindings(phase);
          default: assert.fail('Unexpected fake provider selector ' + activeKey);
        }
      }
    }
  }

  const consoleContext = { userConfirmed: true, account, region, principalArn, name: cloudShellName, vpcId: vpc, subnetId: subnet, sourceGroupId };
  async function demand(kind) {
    asks.push(kind);
    if (kind === 'cloudshell') {
      if (!startSource || rawSource) return { started: false };
      now = opened + 18 * minute;
      if (fresh) return { report: JSON.stringify({ environmentId, requestEnvironmentId: environmentId, sessionId,
        createdAtLocal: localAt(opened + 16 * minute), connectedAtLocal: localAt(opened + 17 * minute), toolsAtLocal: localAt(now),
        privateIpv4, psqlVersion: '16.15', caSha256: manifest.handoff.ca.sha256, sqlSha256: manifest.handoff.sql.sha256 }) };
      return { started: true, consoleEvidence: { ...consoleContext, state: 'active', environmentId, sessionId, observedAt: activeAt(17) },
        diagnostics: { environmentId, sessionId, privateIpv4, psqlVersion: '16.15',
          caSha256: manifest.handoff.ca.sha256, sqlSha256: manifest.handoff.sql.sha256, observedAt: activeAt(18) },
        browserEvidence: { environment: { operation: 'createEnvironment', environmentId, succeeded: true, observedAt: activeAt(16) },
          session: { operation: 'createSession', requestEnvironmentId: environmentId, sessionId, succeeded: true, observedAt: activeAt(17) } },
      };
    }
    if (kind === 'secret-version-approval') return { userApproved: approveSecret, secretArn, versionId,
      versionStage: 'AWSCURRENT', dbiResourceId };
    if (kind === 'user-private-credential-ready') return { confirmed: true, dbiResourceId };
    if (kind === 'psql-bootstrap') {
      assert.equal(ingressAllowed, true);
      return { userConfirmed: true, dbiResourceId, committed: true, exited: true };
    }
    if (kind === 'psql-probes') return { userConfirmed: true, dbiResourceId, controlTls: true,
      tenantTls: true, tenantOwnerMatches: true, crossDatabaseSqlstate: '42501' };
    if (kind === 'psql-zero-before' || kind === 'psql-zero-after') {
      assert.equal(current, kind === 'psql-zero-before' ? 'forward' : 'disarm');
      assert.equal(ingressAllowed, true);
      return { userConfirmed: true, dbiResourceId, endpoint: host, port: 5432, database: 'techlong_control',
        role: 'techlongadmin', serverVersionNum: 160014, ssl: true, inRecovery: false, statsVisible: true, clientCount: 0,
        exited: true, deletionProtection: kind === 'psql-zero-before' };
    }
    if (kind === 'source-session-close') return { userConfirmed: true, sessionId, sessionClosed: true };
    if (kind === 'source-close') {
      if (!startSource || rawSource) return { ...consoleContext, state: 'never-started', environmentAbsent: true, observedAt: iso(now) };
      return { userConfirmed: true, environmentAbsent: true, consoleEvidence: { ...consoleContext, state: 'closed', environmentId, sessionId,
        sessionClosed: true, environmentAbsent: true, observedAt: iso(now) } };
    }
    assert.fail('Unexpected fake operator request ' + kind);
  }
  const run = () => runFirstOpenRdsOnlyNextField({ scope: activeScope, reviewBytes, oldReviewBytes, expected, templates, restorePreflight,
    createDispatcher(gateWrite) {
      dispatch = createFirstOpenRdsOnlyNextDispatcher({ scope: activeScope, callTransport, gateWrite, now: () => now, restorePreflight,
        guard: { assertCurrent: () => ({ generation: 'fixture-generation', expiresAt: opened + 180 * minute }) },
        attempt: row => { activeKey = row.key; attempts.push(row); return true; },
      });
      return dispatch;
    },
    verifyPaid: fresh ? assertFirstOpenRdsOnlyFreshPaidForward : undefined,
    async refreshReadiness(args) {
      const receipt = await refreshFirstOpenRdsOnlyReadiness({ ...args, scope: activeScope, now: () => now,
        readinessBytes: read(freshReview.binds.previousReadinessSelectors.file), preflightReviewBytes: read(directory + 'execution.review.json') });
      return staleReadiness ? structuredClone(receipt) : receipt;
    },
    journal: entry => notes.push(entry), demand, now: () => now, sleep: async ms => { now += ms; },
  });
  return { run, attempts, transportedActions, notes, asks, usage: () => dispatch.usage() };
}

test('new field rejects a wrong initial Sandbox identity before any source write or Console request', async () => {
  const fixture = harness({ actorMismatch: true });
  const result = await fixture.run();
  assert.equal(result.charged, false);
  assert.deepEqual(fixture.attempts.map(row => row.key), ['identity']);
  assert.deepEqual(fixture.asks, []);
});

test('failed source readiness withdraws its sole named group without a paid or database operation', async () => {
  const fixture = harness({ startSource: false });
  const result = await fixture.run();
  assert.equal(result.charged, false);
  assert.equal(result.sourceClosed, true, JSON.stringify(fixture.notes.at(-1)));
  assert.deepEqual(fixture.asks, ['cloudshell', 'source-close']);
  assert.deepEqual(fixture.attempts.filter(row => row.isWrite).map(row => row.key),
    ['source-create', 'source-revoke-ipv4-default', 'source-delete']);
});

test('calls the real new dispatcher and RDS stages with mocks, declines Secret and proves complete same-run teardown', async () => {
  const fixture = harness();
  const result = await fixture.run();
  assert.equal(result.outcome, 'SECRET_NOT_APPROVED', JSON.stringify(fixture.notes.at(-1)));
  assert.equal(result.independentStop, true);
  assert.equal(result.sourceClosed, true);
  assert.ok(fixture.asks.includes('secret-version-approval'));
  assert.ok(fixture.notes.some(note => note.state === 'INDEPENDENT_STOP_CONFIRMED'));
  assert.ok(fixture.attempts.findIndex(row => row.key === 'forward-execute') > fixture.attempts.findIndex(row => row.key === 'source-eni-bound'));
  assert.equal(fixture.attempts.some(row => row.key === 'target-permit-ingress'), false);
  assert.equal(fixture.attempts.filter(row => row.key === 'retire-execute').length, 1);
});

test('coordinates approved operator bootstrap and probes, two zero-client checks and exact same-run stop', async () => {
  const fixture = harness({ approveSecret: true });
  const result = await fixture.run();
  assert.deepEqual(result, { outcome: 'USER_PROBES_PASSED', charged: true, sourceClosed: true,
    independentStop: true, usedOperator: true }, JSON.stringify(fixture.notes.at(-1)));
  assert.deepEqual(fixture.asks, ['cloudshell', 'secret-version-approval', 'user-private-credential-ready', 'psql-bootstrap',
    'psql-probes', 'psql-zero-before', 'psql-zero-after', 'source-session-close', 'source-close']);
  assert.deepEqual(fixture.attempts.filter(row => row.isWrite).map(row => row.key), ['source-create', 'source-revoke-ipv4-default',
    'forward-create', 'forward-execute', 'source-permit-egress', 'target-permit-ingress', 'disarm-create', 'disarm-execute',
    'target-revoke-ingress', 'source-delete', 'retire-create', 'retire-execute']);
  assert.ok(fixture.attempts.length - 12 <= manifest.directAws.readMaximum);
  assert.equal(fixture.transportedActions.some(action => action === 'secretsmanager:get-secret-value'), false);
});

test('current fresh field separates eleven readiness reads and uses the manual report before forwarding', async () => {
  const activeScope = freshScope();
  const fixture = harness({ activeScope });
  const result = await fixture.run();
  assert.equal(result.outcome, 'SECRET_NOT_APPROVED', JSON.stringify(fixture.notes.at(-1)));
  assert.equal(result.independentStop, true);
  const keys = freshReview.directAws.onlyAdd.map(row => row.key);
  const firstWrite = fixture.attempts.findIndex(row => row.isWrite);
  assert.deepEqual(fixture.attempts.slice(0, firstWrite).map(row => row.key).filter(key => keys.includes(key)), keys);
  assert.equal(fixture.attempts[firstWrite].key, 'source-create');
  assert.equal(fixture.attempts.every(row => row.scopeSha256 === activeScope.scopeSha256), true);
  const usage = fixture.usage();
  assert.equal(usage.readinessReads, 11);
  assert.equal(usage.totalReads, usage.reads + 11);
  assert.equal(usage.remainingReads, 143 - usage.reads);
  assert.ok(fixture.notes.some(note => note.state === 'SOURCE_AND_RESERVE_CONFIRMED' && note.readback.scopeSha256 === activeScope.scopeSha256));
  assert.ok(fixture.notes.filter(note => note.state === 'RDS_STAGE').every(note => note.detail.scopeSha256 === activeScope.scopeSha256));
});

test('an old-shaped or copied readiness receipt cannot authorize a source write even after all eleven calls', async () => {
  const fixture = harness({ activeScope: freshScope(), staleReadiness: true });
  const result = await fixture.run();
  assert.equal(result.code, 'T42_RDS_ONLY_NEXT_FIELD_FRESH_READINESS_MISSING');
  assert.equal(result.charged, false);
  assert.equal(fixture.usage().readinessReads, 11);
  assert.equal(fixture.usage().writes, 0);
  assert.deepEqual(fixture.asks, []);
});

test('a failed readiness validation never reaches any mutation and cannot count toward the inherited budget', async () => {
  const fixture = harness({ activeScope: freshScope(), badProvider: true });
  const result = await fixture.run();
  assert.equal(result.charged, false);
  assert.equal(fixture.usage().readinessReads, 5);
  assert.equal(fixture.usage().reads, 13);
  assert.equal(fixture.usage().writes, 0);
  assert.deepEqual(fixture.asks, []);
});

test('fresh field only accepts the scoped source report and retires the temporary group without RDS if it is absent', async () => {
  const fixture = harness({ activeScope: freshScope(), rawSource: true });
  const result = await fixture.run();
  assert.equal(result.code, 'T42_RDS_ONLY_NEXT_FIELD_FRESH_CONSOLE_REPORT_REQUIRED');
  assert.equal(result.charged, false);
  assert.equal(result.sourceClosed, true);
  assert.deepEqual(fixture.asks, ['cloudshell', 'source-close']);
  assert.deepEqual(fixture.attempts.filter(row => row.isWrite).map(row => row.key),
    ['source-create', 'source-revoke-ipv4-default', 'source-delete']);
});

test('fresh dispatcher refuses writes after ten accepted readiness responses and rejects old authority shape', async () => {
  const activeScope = freshScope();
  const sent = [];
  const options = { scope: activeScope, now: () => activeScope.window.openedAt, gateWrite: () => true, attempt: item => {
    sent.push(item); return true;
  }, guard: { assertCurrent: () => ({ generation: 'offline-fixture', expiresAt: activeScope.window.independentStopBy }) },
    callTransport: ({ service }) => service === 'sts' ? identity : {},
  };
  assert.throws(() => createFirstOpenRdsOnlyNextDispatcher({ ...options, scope: { ...activeScope } }), /DISPATCH_SCOPE/);
  const old = createFirstOpenRdsOnlyNextDispatcher({ ...options, scope, now: () => scope.window.openedAt });
  assert.throws(() => old.callRow('vpcPrimaryCidr'), /DISPATCH_SELECTOR/);
  const dispatch = createFirstOpenRdsOnlyNextDispatcher(options);
  await assert.rejects(dispatch.callRow('source-create'), /IDENTITY_OR_WINDOW/);
  await dispatch.callRow('identity');
  await assert.rejects(dispatch.callRow('source-create'), /READINESS_REQUIRED/);
  await assert.rejects(dispatch.callRow('routeTables'), /READINESS_DEPENDENCY/);
  await dispatch.callRow('pre-start-stack');
  for (const { key } of freshReview.directAws.onlyAdd.slice(0, 10)) await dispatch.callRow(key);
  assert.equal(dispatch.usage().readinessReads, 10);
  assert.equal(dispatch.usage().reads, 2);
  await assert.rejects(dispatch.callRow('source-create'), /READINESS_REQUIRED/);
  await assert.rejects(dispatch.callRow('vpcPrimaryCidr'), /ATTEMPT_LIMIT/);
  assert.equal(sent.some(row => row.isWrite), false);
});

function realInterruptedField() {
  const stem = 't42-rds-private-verification-same-name-fresh-readiness';
  const load = suffix => read(directory + stem + suffix);
  const openedAt = JSON.parse(load('.field.attempt.json')).openedAtLocal;
  const proof = JSON.parse(load('.auth-proof.result.json'));
  const consoleReceiptBytes = load('.console-ready.json');
  const result = JSON.parse(load('.field.result.json'));
  const now = Date.parse(result.completedAtUtc) + 60_000;
  const activeScope = bindFirstOpenRdsOnlyFreshScope({ reviewBytes: freshReviewBytes, openedAt, now: Date.parse(openedAt), readArtifact: read,
    approvalBytes: load('.review.approved.json'), consoleReceiptBytes,
    actor: { ...manifest.identity, cliIdentityVerified: true, consoleIdentityVerified: true, withdrawalReserved: true,
      identityObservedAt: proof.identityObservedAt, consoleObservedAt: JSON.parse(consoleReceiptBytes).observedAtLocal,
      outerExpiresAt: proof.outerExpiresAt },
  });
  const checkpoint = restoreFirstOpenRdsOnlyFreshPreflightCheckpoint({ scope: activeScope, readArtifact: read, now,
    listAttemptNames: Object.keys(result.actualRequests.byKey).map(key => stem + '.field.aws-' + key + '-1.attempt.json'),
  });
  return { activeScope, checkpoint, now, result };
}

test('the exact interrupted field restores thirteen spent reads and sends the first unused readiness request', async () => {
  const { activeScope, checkpoint, now, result } = realInterruptedField();
  const claims = [];
  const calls = [];
  const options = { scope: activeScope, restorePreflight: checkpoint, now: () => now,
    gateWrite: () => true, attempt: item => { claims.push(item); return true; },
    guard: { assertCurrent: () => ({ generation: 'fixture', expiresAt: activeScope.window.independentStopBy }) },
    callTransport: request => { calls.push(request); return readinessResponses().vpcPrimaryCidr; },
  };
  const dispatch = createFirstOpenRdsOnlyNextDispatcher(options);
  assert.deepEqual(dispatch.usage(), result.actualRequests);
  assert.throws(() => createFirstOpenRdsOnlyNextDispatcher({ ...options, restorePreflight: { ...checkpoint } }), /PREFLIGHT_CHECKPOINT/);
  assert.throws(() => createFirstOpenRdsOnlyNextDispatcher({ ...options, scope: freshScope() }), /PREFLIGHT_CHECKPOINT/);
  for (const key of ['identity', 'source-eni-inventory']) await assert.rejects(dispatch.callRow(key), /PREFLIGHT_NO_REPLAY/);
  await assert.rejects(dispatch.callRow('pre-start-original'), /ATTEMPT_LIMIT/);
  await assert.rejects(dispatch.callRow('source-create'), /READINESS_REQUIRED/);
  assert.equal(calls.length + claims.length, 0);
  await dispatch.callRow('vpcPrimaryCidr');
  assert.deepEqual(claims.map(row => [row.key, row.ordinal]), [['vpcPrimaryCidr', 1]]);
  assert.equal(calls.length, 1);
  assert.equal(dispatch.usage().readinessReads, 1);
  assert.equal(dispatch.usage().reads, 13);
});

test('restored field enters the unused readiness block and allows the later named-source withdrawal read', async () => {
  const { activeScope, checkpoint, now } = realInterruptedField();
  const fixture = harness({ activeScope, restorePreflight: checkpoint, resumeAt: now, rawSource: true });
  const result = await fixture.run();
  assert.equal(result.charged, false);
  assert.equal(result.sourceClosed, true, JSON.stringify(fixture.notes.at(-1)));
  assert.deepEqual(fixture.attempts.slice(0, 11).map(row => row.key), freshReview.directAws.onlyAdd.map(row => row.key));
  assert.equal(fixture.attempts.some(row => row.key === 'identity' || row.key === 'pre-start-original'), false);
  assert.deepEqual(fixture.attempts.filter(row => row.key === 'source-eni-inventory').map(row => row.ordinal), [2]);
  assert.equal(fixture.notes[0].state, 'PREFLIGHT_RESTORED');
});

test('source checkpoint preserves spent readiness, original audit and source-write slots before independent ENI proof', async () => {
  const { activeScope } = realInterruptedField();
  const stem = 't42-rds-private-verification-same-name-fresh-readiness';
  const result = JSON.parse(read(directory + stem + '.field.continuation.result.json'));
  const now = Date.parse(result.completedAtUtc) + 30_000;
  const listAttemptNames = Object.entries(result.actualRequests.byKey).flatMap(([key, assigned]) =>
    Array.from({ length: assigned }, (_, i) => stem + '.field.aws-' + key + '-' + (i + 1) + '.attempt.json'));
  const checkpoint = restoreFirstOpenRdsOnlyFreshSourceCheckpoint({ scope: activeScope, readArtifact: read, now, listAttemptNames });
  const next = [];
  const options = { scope: activeScope, restoreSource: checkpoint, now: () => now, gateWrite: () => true,
    guard: { assertCurrent: () => ({ generation: 'fixture', expiresAt: activeScope.window.independentStopBy }) },
    attempt: request => { next.push(request.key); return true; }, callTransport: () => ({ NetworkInterfaces: [eniRow] }),
  };
  const dispatch = createFirstOpenRdsOnlyNextDispatcher(options);
  assert.deepEqual(dispatch.usage(), result.actualRequests);
  assert.throws(() => createFirstOpenRdsOnlyNextDispatcher({ ...options, restoreSource: { ...checkpoint } }), /SOURCE_CHECKPOINT/);
  assert.throws(() => dispatch.bind({ sourceGroupId }), /BINDING_SCOPE/);
  await assert.rejects(dispatch.callRow('source-create'), /ATTEMPT_LIMIT/);
  await assert.rejects(dispatch.callRow('vpcPrimaryCidr'), /ATTEMPT_LIMIT/);
  await assert.rejects(dispatch.callRow('source-rules'), /SOURCE_NO_REPLAY/);
  dispatch.bind({ sourceConsoleStartUtc: iso(now - 4 * minute), sourceConsoleEndUtc: iso(now - 3 * minute), sourcePrivateIpv4: privateIpv4 });
  await assert.rejects(dispatch.callRow('source-cloudshell-audit', { observation: { browserFieldsMissing: true, ingestionDelayPlausible: true } }),
    /SOURCE_NO_REPLAY/);
  assert.deepEqual(next, []);
  await dispatch.callRow('source-eni-bound');
  assert.deepEqual(next, ['source-eni-bound']);
  assert.equal(dispatch.usage().reads, 22);
  assert.equal(dispatch.usage().writes, 2);
});

test('exact forward ACK lineage accepts terminal independent evidence and refuses drift or pending responses', () => {
  const { activeScope, checkpoint } = realInterruptedField();
  const baseline = checkpoint.preflight.snapshot;
  const stem = directory + 't42-rds-private-verification-same-name-fresh-readiness.field';
  const execution = { journalBytes: read(stem + '.source-continuation.events.ndjson'),
    forwardCreateAttemptBytes: read(stem + '.aws-forward-create-1.attempt.json'),
    forwardExecuteAttemptBytes: read(stem + '.aws-forward-execute-1.attempt.json') };
  const proof = { scope: activeScope, templateBytes: templates.forward, baseline, execution, observedAt: Date.parse('2026-12-01T04:55:00Z') };
  const ack = projectFirstOpenRdsOnlyForwardExecution(proof);
  const document = documents.forward;
  const additions = Object.entries(document.Resources).filter(([id]) => !Object.hasOwn(baseline.bindings, id));
  const described = { ChangeSetId: ack.changeSetArn, StackId: stackId, ChangeSetName: 't42p-20261201-0422-forward',
    ExecutionStatus: 'EXECUTE_COMPLETE', Status: 'CREATE_COMPLETE', Tags: baseline.stackTags,
    Parameters: Object.keys(baseline.parameterHashes).map(ParameterKey => ({ ParameterKey, UsePreviousValue: true })),
    Changes: additions.map(([LogicalResourceId, resource]) => ({ Type: 'Resource', ResourceChange: { Action: 'Add', LogicalResourceId,
      ResourceType: resource.Type } })),
  };
  const history = JSON.parse(read('.local-secrets/d2-6-step4-finish-c96a34b0521ff7b3/independent/response-010.json'));
  const observed = { ...history.result.Stacks[0], LastUpdatedTime: '2026-12-01T04:40:01.000Z' };
  const readbacks = { describeChangeSet: described, describeStacks: { Stacks: [observed] }, getTemplate: template('forward'),
    listStackResources: { StackResourceSummaries: Object.entries(document.Resources).map(([LogicalResourceId, resource]) => ({
      LogicalResourceId, ResourceType: resource.Type, PhysicalResourceId: baseline.bindings[LogicalResourceId]?.physicalId ?? physical[LogicalResourceId],
      ResourceStatus: 'UPDATE_COMPLETE',
    })) } };
  const { snapshot, receipt } = verifyFirstOpenRdsOnlyForwardTerminal({ ...proof, ...readbacks });
  assert.equal(snapshot.stackStatus, 'UPDATE_COMPLETE');
  assert.equal(receipt.startedAt, ack.startedAt);
  assert.equal(receipt.trialScopeSha256, activeScope.scopeSha256);
  assert.equal(Object.keys(receipt.bindings).length, 9);
  assert.throws(() => verifyFirstOpenRdsOnlyForwardTerminal({ ...proof, ...readbacks,
    describeChangeSet: { ...described, ExecutionStatus: 'EXECUTE_IN_PROGRESS' } }), /CHANGE_SET/);
  const invalid = structuredClone(described);
  invalid.Changes[0].ResourceChange.Replacement = 'True';
  assert.throws(() => verifyFirstOpenRdsOnlyForwardTerminal({ ...proof, ...readbacks, describeChangeSet: invalid }), /RESOURCE_ACTIONS/);
  assert.throws(() => verifyFirstOpenRdsOnlyForwardTerminal({ ...proof, ...readbacks,
    describeStacks: { Stacks: [{ ...observed, LastUpdatedTime: baseline.lastUpdatedAt }] } }), /STALE_AFTER_EXECUTE/);
  assert.throws(() => projectFirstOpenRdsOnlyForwardExecution({ ...proof,
    execution: { ...execution, forwardExecuteAttemptBytes: Buffer.from('{}') } }), /JOURNAL_DIGEST/);
});

test('confirmed archived forward bindings reconstruct the exact disarm predecessor without a fresh provider observation', () => {
  const { activeScope, checkpoint } = realInterruptedField();
  const stem = directory + 't42-rds-private-verification-same-name-fresh-readiness.field.forward-continuation.events.ndjson';
  const events = read(stem).toString('utf8').trim().split('\n').map(line => JSON.parse(line));
  const receipt = events.find(row => row.state === 'STAGE_RECEIPT').receipt;
  const input = { scope: activeScope, templateBytes: templates.forward, baseline: checkpoint.preflight.snapshot, receipt };
  const installed = rehydrateFirstOpenRdsOnlyForwardInstalled(input);
  assert.equal(installed.planningEvidence.providerObservation, false);
  assert.equal(installed.planningEvidence.originalRawBytesRecovered, false);
  assert.equal(installed.planningEvidence.requiresCurrentDisarmPreExecuteStack, true);
  assert.equal(Object.keys(installed.snapshot.bindings).length, 16);
  assert.equal(installed.snapshot.lastUpdatedAt, receipt.lastUpdatedAt);
  assert.deepEqual(buildFirstOpenTrialRdsVerificationChangeSetRequests({ phase: 'disarm', windowKey: activeScope.windowKey,
    templateBytes: templates.disarm, baseline: installed.snapshot }).expectedResourceChanges, { FirstOpenPostgresDatabase: 'Modify' });
  const altered = structuredClone(receipt);
  altered.bindings.FirstOpenPostgresDatabase.physicalId += '-other';
  assert.throws(() => rehydrateFirstOpenRdsOnlyForwardInstalled({ ...input, receipt: altered }), /ARCHIVED_RECEIPT/);
});
