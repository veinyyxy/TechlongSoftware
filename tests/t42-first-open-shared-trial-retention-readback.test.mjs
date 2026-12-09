import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectFirstOpenSharedTrialRetentionReadback } from '../ops/aws-sandbox/first-open-shared-trial-retention-readback.mjs';
import { canonicalJson } from '../ops/aws-sandbox/scripts/verify-change-set-template.mjs';

const evidence = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const load = name => JSON.parse(readFileSync(new URL(name, evidence), 'utf8'));
const manifest = load('nov30-on-demand-console-confirmed-field.retention-disposition.pending.json');
const retiredTemplate = load('03-platform-direct-retirement.template.json');
const retiredReceipt = load('trial-20261130-1153.retire.readback.json');
const retiredBindings = retiredReceipt.bindings;
const digest = value => createHash('sha256').update(value).digest('hex');
const wanted = type => manifest.facts.retained.filter(row => row.type === type);
const physicalId = logicalId => retiredBindings[logicalId].physicalId;
const stackTags = [{ Key: 'Environment', Value: 'aws-sandbox' }];
const stackParameters = [{ ParameterKey: 'ControllerLease', ParameterValue: 'private-fixture-value' },
  { ParameterKey: 'HostingExpiresAt', ParameterValue: '2030-01-01T00:00:00Z' }];
const fixedSimulation = manifest.requests.preflight.find(row => row.id === 'cleanup-permissions');
const expected = { retiredTemplate, retiredReceipt, retiredBindings,
  stackBaseline: { parametersMatch: true, tagsSha256: digest(canonicalJson({ Environment: 'aws-sandbox' })), tagCount: stackTags.length },
  expectedStackMetadata: { parameterHashes: Object.fromEntries(stackParameters.map(row => [row.ParameterKey, digest(row.ParameterValue)])) } };
const check = (phase, id, response) => projectFirstOpenSharedTrialRetentionReadback({ manifest, phase, id, response, expected });
const absent = (phase, id, code) => projectFirstOpenSharedTrialRetentionReadback({ manifest, phase, id, expected,
  error: Object.assign(new Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode: code }) });

function consistentResponses() {
  const subgroup = physicalId('FirstOpenPostgresSubnetGroup');
  const paramgroup = physicalId('FirstOpenPostgresParameters');
  return {
    'platform-stack': { Stacks: [{ StackId: manifest.stackId, StackName: manifest.stackId.split('/')[1],
      StackStatus: 'UPDATE_COMPLETE', LastUpdatedTime: '2026-11-30T17:36:34.000Z', Parameters: stackParameters, Tags: stackTags,
      Outputs: Object.entries(retiredTemplate.Outputs ?? {}).map(([OutputKey, output]) => ({ OutputKey, OutputValue: 'value',
        ...(output.Export === undefined ? {} : { ExportName: output.Export.Name }) })) }] },
    'platform-original': { TemplateBody: JSON.stringify(retiredTemplate), StagesAvailable: ['Original'] },
    'platform-bindings': { StackResourceSummaries: Object.entries(retiredBindings).map(([LogicalResourceId, row]) => ({
      LogicalResourceId, PhysicalResourceId: row.physicalId, ResourceType: row.type, ResourceStatus: 'UPDATE_COMPLETE' })) },
    'platform-change-sets': { Summaries: [{ StackId: manifest.stackId, Status: 'CREATE_COMPLETE', ExecutionStatus: 'EXECUTE_COMPLETE' }] },
    'platform-stack-policy': {},
    'security-groups-present': { SecurityGroups: wanted('AWS::EC2::SecurityGroup').map(({ physicalId, logicalId }) => ({
      GroupId: physicalId, OwnerId: manifest.account, VpcId: manifest.vpc, Description: retiredTemplate.Resources[logicalId].Properties.GroupDescription,
      IpPermissions: [], IpPermissionsEgress: [{ IpProtocol: 'tcp', FromPort: 1, ToPort: 1, IpRanges: [{ CidrIp: '127.0.0.1/32' }] }] })) },
    'subnets-present': { Subnets: wanted('AWS::EC2::Subnet').map(({ physicalId, logicalId }) => ({
      SubnetId: physicalId, OwnerId: manifest.account, VpcId: manifest.vpc, State: 'available', MapPublicIpOnLaunch: false, DefaultForAz: false,
      CidrBlock: retiredTemplate.Resources[logicalId].Properties.CidrBlock, AvailabilityZone: retiredTemplate.Resources[logicalId].Properties.AvailabilityZone })) },
    'parameter-group-present': { DBParameterGroups: [{ DBParameterGroupName: paramgroup, DBParameterGroupFamily: 'postgres16' }] },
    'subnet-group-present': { DBSubnetGroups: [{ DBSubnetGroupName: subgroup, SubnetGroupStatus: 'Complete', VpcId: manifest.vpc,
      Subnets: wanted('AWS::EC2::Subnet').map(row => ({ SubnetIdentifier: row.physicalId })) }] },
    'security-group-ingress-references': { SecurityGroups: [] },
    'security-group-egress-references': { SecurityGroups: [] },
    'security-group-vpc-associations': { SecurityGroupVpcAssociations: [] },
    'security-group-remote-references': { SecurityGroupReferenceSet: [] },
    'eni-by-security-group': { NetworkInterfaces: [] },
    'eni-by-subnet': { NetworkInterfaces: [] },
    'route-table-and-two-associations': { RouteTables: [{ RouteTableId: physicalId('FirstOpenSharedRdsRouteTable'),
      OwnerId: manifest.account, VpcId: manifest.vpc, PropagatingVgws: [], Routes: [{ GatewayId: 'local', State: 'active', DestinationCidrBlock: '172.31.0.0/16' }],
      Associations: ['A', 'B'].map(side => ({ Main: false, SubnetId: physicalId('FirstOpenSharedRdsSubnet' + side),
        RouteTableAssociationId: physicalId('FirstOpenSharedRdsSubnetRoute' + side), AssociationState: { State: 'associated' } })) }] },
    'vpc-endpoint-references': { VpcEndpoints: [{ VpcEndpointId: 'unrelated-hidden-endpoint', VpcId: manifest.vpc,
      VpcEndpointType: 'Gateway', RouteTableIds: ['not-target'] }] },
    'rds-instance-group-consumers': { DBInstances: [{ DBInstanceIdentifier: 'private-fixture-instance',
      DBParameterGroups: [{ DBParameterGroupName: 'unrelated-parameters' }], VpcSecurityGroups: [{ VpcSecurityGroupId: 'unrelated-sg' }],
      DBSubnetGroup: { DBSubnetGroupName: 'unrelated-subnets' } }] },
    'rds-cluster-subnet-group-consumers': { DBClusters: [{ DBClusterIdentifier: 'private-fixture-cluster',
      DBSubnetGroup: 'unrelated-subnets', VpcSecurityGroups: [] }] },
    'cleanup-permissions': { EvaluationResults: Object.entries(fixedSimulation.exactRequiredDecisions).flatMap(([EvalActionName, resources]) =>
      resources.map(EvalResourceName => ({ EvalActionName, EvalResourceName, EvalDecision: 'allowed', MissingContextValues: [] }))) },
  };
}

test('all 20 preflight probes and ten rechecks return only scoped projections', () => {
  const responses = consistentResponses();
  const evidence = manifest.requests.preflight.map(({ id }) => check('preflight', id, responses[id]));
  const recheck = manifest.requests.afterArmDependencyRecheck.map(({ id }) => check('afterArmDependencyRecheck', id, responses[id.slice(10)]));
  assert.equal(evidence.length, 20);
  assert.equal(recheck.length, 10);
  assert.ok([...evidence, ...recheck].every(row => row.status === 'CONFIRMED'));
  assert.doesNotMatch(JSON.stringify([...evidence, ...recheck]), /private-fixture|unrelated-hidden/);
});

test('invalid pagination, missing collections, dependencies, drift and missing decisions stop', () => {
  const responses = consistentResponses();
  assert.throws(() => check('preflight', 'eni-by-subnet', {}), /MISSING_COLLECTION/);
  assert.throws(() => check('preflight', 'eni-by-subnet', { NetworkInterfaces: [], NextToken: 'continuation' }), /INCOMPLETE/);
  assert.throws(() => check('afterArmDependencyRecheck', 'after-arm-eni-by-subnet', { NetworkInterfaces: [{}] }), /DEPENDENCY_PRESENT/);
  const target = physicalId('FirstOpenPostgresSubnetGroup');
  assert.throws(() => check('preflight', 'rds-instance-group-consumers', {
    DBInstances: [{ DBSubnetGroup: { DBSubnetGroupName: target }, DBParameterGroups: [], VpcSecurityGroups: [] }],
  }), /DEPENDENCY_PRESENT/);
  assert.throws(() => check('preflight', 'vpc-endpoint-references', {
    VpcEndpoints: [{ VpcEndpointId: 'name', VpcId: manifest.vpc, VpcEndpointType: 'Interface' }],
  }), /MISSING_COLLECTION/);
  responses['platform-stack'].Stacks[0].RoleARN = 'some-other-role';
  assert.throws(() => check('preflight', 'platform-stack', responses['platform-stack']), /STACK_DRIFT/);
  const permit = { Effect: 'Allow', Principal: '*', Action: 'Update:*', Resource: '*' };
  assert.equal(check('preflight', 'platform-stack-policy', { StackPolicyBody: JSON.stringify({ Statement: [permit] }) }).policy,
    'permits-exact-updates');
  const block = { ...permit, Effect: 'Deny', Action: 'Update:Delete', Resource: 'LogicalResourceId/FirstOpenPostgresParameters' };
  assert.throws(() => check('preflight', 'platform-stack-policy', { StackPolicyBody: JSON.stringify({ Statement: [permit, block] }) }), /STACK_POLICY/);
  responses['cleanup-permissions'].EvaluationResults[0].MissingContextValues = ['aws:Missing'];
  assert.throws(() => check('preflight', 'cleanup-permissions', responses['cleanup-permissions']), /INSUFFICIENT_PERMISSION/);
});

test('physical absence requires complete filters or exact action-specific typed not found', () => {
  for (const [id, list] of [['security-groups-absent', 'SecurityGroups'], ['subnets-absent', 'Subnets'],
    ['route-table-absent', 'RouteTables'], ['route-associations-absent', 'RouteTables']]) {
    assert.equal(check('physicalAbsence', id, { [list]: [] }).status, 'ABSENT');
    assert.throws(() => check('physicalAbsence', id, { [list]: [{}] }), /DEPENDENCY_PRESENT/);
  }
  assert.equal(absent('physicalAbsence', 'parameter-group-absent', 'DBParameterGroupNotFound').status, 'ABSENT');
  assert.equal(absent('physicalAbsence', 'subnet-group-absent', 'DBSubnetGroupNotFoundFault').status, 'ABSENT');
  assert.throws(() => absent('physicalAbsence', 'subnet-group-absent', 'DBParameterGroupNotFound'), /PROVIDER_ERROR/);
  assert.throws(() => check('physicalAbsence', 'subnet-group-absent', { DBSubnetGroups: [] }), /EXPECTED_TYPED_ABSENCE/);
});

test('separate RDS storage metadata only retains exact ARN and allocated storage', () => {
  const [secret, backup, snapshot] = manifest.requests.storageMetadata.reads;
  const result = check('storageMetadata', secret.id, { ARN: secret.input.SecretId, SecretName: 'metadata-not-retained',
    VersionIdsToStages: { 'private-fixture-version': ['AWSCURRENT'] } });
  assert.deepEqual(result, { id: secret.id, status: 'PRESENT', secretArn: secret.input.SecretId, scheduledDeletion: false });
  assert.throws(() => check('storageMetadata', secret.id, { ARN: secret.input.SecretId, SecretString: 'forbidden-value' }), /SECRET_SCOPE/);
  assert.equal(absent('storageMetadata', secret.id, 'ResourceNotFoundException').status, 'ABSENT');
  assert.equal(absent('storageMetadata', backup.id, 'DBInstanceAutomatedBackupNotFound').status, 'ABSENT');
  assert.throws(() => check('storageMetadata', backup.id, { DBInstanceAutomatedBackups: [{ DbiResourceId: 'different-id',
    DBInstanceAutomatedBackupsArn: 'backup', AllocatedStorage: 10 }] }), /STORAGE_SCOPE/);
  const items = [{ DbiResourceId: snapshot.input.DbiResourceId, DBSnapshotArn: 'snapshot', AllocatedStorage: 20, KmsKeyId: 'not-retained' }];
  assert.deepEqual(check('storageMetadata', snapshot.id, { DBSnapshots: items }).items, [{ arn: 'snapshot', allocatedStorageGiB: 20 }]);
});
