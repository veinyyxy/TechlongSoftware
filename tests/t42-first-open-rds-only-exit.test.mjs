import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  bindFirstOpenRdsOnlyFinalIdentifiers as bind, firstOpenRdsOnlyFinalReadKeys as keys,
  projectFirstOpenRdsOnlyFinalRead as project, projectFirstOpenRdsOnlyStackBindings as stackBindings,
  resolveFirstOpenRdsOnlyFinalRead as resolve,
} from '../ops/aws-sandbox/first-open-rds-only-exit.mjs';

const reviewDir = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const read = filename => JSON.parse(readFileSync(new URL(filename, reviewDir), 'utf-8'));
const manifest = read('nov30-rds-private-verification-execution.review.pending.json');
const original = read('04-platform-conditional-residue-cleanup.template.json');
const forward = read('nov30-rds-private-verification-execution.forward.template.json');
const retired = read('trial-20261130-1153.retire.readback.json');
const currentOriginal = Object.fromEntries(Object.keys(original.Resources).map(name => [name, retired.bindings[name]]));
const { dbName, dbArn, vpc } = manifest.resources;
const dbiResourceId = 'db-ABCDEFGH1234567890';
const secretArn = 'arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-01234567-1234-0000-1234-0123456789ab-z8KP3w';
const syntheticPhysicalIds = {
  FirstOpenPostgresDatabase: dbName,
  FirstOpenPostgresSecurityGroup: 'sg-1234567890abcdef1',
  FirstOpenPostgresParameters: 't42-synthetic-parameter-group',
  FirstOpenPostgresSubnetGroup: 't42-synthetic-db-subnets',
  FirstOpenSharedRdsRouteTable: 'rtb-1234567890abcdef1',
  FirstOpenSharedRdsSubnetA: 'subnet-1234567890abcdef1',
  FirstOpenSharedRdsSubnetB: 'subnet-1234567890abcdef2',
  FirstOpenSharedRdsSubnetRouteA: 'rtbassoc-1234567890abcdef1',
  FirstOpenSharedRdsSubnetRouteB: 'rtbassoc-1234567890abcdef2',
};
const future = { ...currentOriginal, ...Object.fromEntries(Object.entries(syntheticPhysicalIds).map(([name, physicalId]) =>
  [name, { type: forward.Resources[name].Type, physicalId }])) };
const summary = (bindings = future) => ({ StackResourceSummaries: Object.entries(bindings).reverse().map(([LogicalResourceId, row]) => ({
  LogicalResourceId, ResourceType: row.type, PhysicalResourceId: row.physicalId, ResourceStatus: 'CREATE_COMPLETE',
})) });
const database = overrides => ({ DBInstances: [{
  DBInstanceIdentifier: dbName, DBInstanceArn: dbArn, DbiResourceId: dbiResourceId,
  InstanceCreateTime: '2026-11-30T20:01:00.000Z',
  DBSubnetGroup: { VpcId: vpc, DBSubnetGroupName: syntheticPhysicalIds.FirstOpenPostgresSubnetGroup },
  MasterUserSecret: { SecretArn: secretArn },
  VpcSecurityGroups: [{ VpcSecurityGroupId: syntheticPhysicalIds.FirstOpenPostgresSecurityGroup }],
  ...overrides,
}] });
const creationStartedAt = '2026-11-30T20:00:00.000Z';
const owned = bind({ manifest, stackBindings: future, rdsResponse: database(), creationStartedAt });
const provider = awsErrorCode => Object.assign(new Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode });
const proof = (key, input = {}, bindings = owned) => project({ manifest, key, bindings,
  parameters: resolve({ manifest, key, bindings }).parameters, ...input });

test('stack bindings match each expected logical/type/physical tuple regardless of ordering', () => {
  const response = summary();
  response.StackResourceSummaries.push({ LogicalResourceId: 'TaskDefinition', ResourceStatus: 'DELETE_COMPLETE', PhysicalResourceId: 'prior-revision' });
  const expectedResources = forward.Resources;
  const bindings = stackBindings({ response, expectedResources, knownBindings: currentOriginal });
  assert.deepEqual(bindings, future);
  assert.deepEqual(Object.keys(bindings), Object.keys(bindings).sort());
  assert.throws(() => stackBindings({ response: { ...response, NextToken: 'private-cursor' }, expectedResources }), /STACK_PAGE/);
  const liveRow = response.StackResourceSummaries.find(row => row.LogicalResourceId === 'TaskDefinition');
  liveRow.PhysicalResourceId = 'unknown-task-revision';
  assert.throws(() => stackBindings({ response, expectedResources, knownBindings: currentOriginal }), /BINDING_DRIFT/);
  liveRow.ResourceStatus = 'UPDATE_IN_PROGRESS';
  assert.throws(() => stackBindings({ response, expectedResources }), /STACK_BINDING/);
});

test('new immutable DB and managed Secret are bound only after independent matching creation and topology', () => {
  assert.equal(owned.targetRdsGroupId, syntheticPhysicalIds.FirstOpenPostgresSecurityGroup);
  assert.equal(owned.newDbiResourceId, dbiResourceId);
  assert.equal(owned.newRdsMasterSecretArn, secretArn);
  for (const overrides of [{ InstanceCreateTime: '2026-11-30T19:59:00.000Z' }, { DBInstanceArn: dbArn + '-different' },
    { VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-00000000000000001' }] },
    { DBSubnetGroup: { VpcId: vpc, DBSubnetGroupName: 'different-subnet-group' } }]) {
    assert.throws(() => bind({ manifest, stackBindings: future, rdsResponse: database(overrides), creationStartedAt }), /DATABASE_OWNERSHIP/);
  }
  const onlyAuxiliary = bind({ manifest, stackBindings: future });
  assert.equal(onlyAuxiliary.newDbiResourceId, undefined);
  assert.equal(onlyAuxiliary.newRdsMasterSecretArn, undefined);
  assert.throws(() => resolve({ manifest, key: 'final-rds-secret', bindings: onlyAuxiliary }), /UNBOUND_SELECTOR/);
  assert.equal(proof('final-rds-group', { response: { SecurityGroups: [] } }, onlyAuxiliary).status, 'ABSENT');
});

test('only exact typed responses and complete exact empty sets prove all ten final absences', () => {
  const outcomes = [provider('DBInstanceNotFound'), { SecurityGroups: [] }, { Subnets: [] }, { RouteTables: [] }, { RouteTables: [] },
    provider('DBParameterGroupNotFoundFault'), provider('DBSubnetGroupNotFound'), provider('ResourceNotFoundException'),
    { DBInstanceAutomatedBackups: [] }, { DBSnapshots: [] }];
  assert.ok(keys.every((key, index) => {
    const value = outcomes[index];
    return proof(key, value instanceof Error ? { error: value } : { response: value }).status === 'ABSENT';
  }));
  assert.equal(proof('final-rds-backups', { error: provider('DBInstanceAutomatedBackupNotFoundFault') }).status, 'ABSENT');
  assert.equal(proof('rds-final', { error: provider('AccessDeniedException') }).status, 'UNKNOWN');
  assert.equal(proof('rds-final', { error: provider('DBSubnetGroupNotFound') }).status, 'UNKNOWN');
  assert.equal(proof('rds-final', { response: { DBInstances: [] } }).status, 'UNKNOWN');
  assert.throws(() => proof('final-rds-backups', { parameters: { DbiResourceId: 'other' }, response: { DBInstanceAutomatedBackups: [] } }), /DISPATCH_SCOPE/);
  const scope = resolve({ manifest, key: 'final-rds-snapshots', bindings: owned });
  assert.deepEqual(scope.parameters, { DbiResourceId: dbiResourceId, IncludeShared: false, IncludePublic: false, MaxRecords: 100 });
});

test('remaining or incomplete resources fail terminal absence with no raw metadata', () => {
  assert.equal(proof('final-rds-subnets', { response: { Subnets: [], NextToken: 'private-token' } }).status, 'UNKNOWN');
  assert.equal(proof('final-rds-parameters', { error: new Error('untyped failure') }).status, 'UNKNOWN');
  assert.equal(proof('final-rds-group', { response: { MissingSecurityGroups: [] } }).status, 'UNKNOWN');
  const retainedSecret = proof('final-rds-secret', { response: { ARN: secretArn, DeletedDate: '2026-12-01T20:00:00.000Z', SecretVersionsToStages: { x: ['AWSCURRENT'] } } });
  assert.deepEqual(retainedSecret, { status: 'PRESENT', key: 'final-rds-secret', scheduledDeletion: true });
  assert.equal(proof('final-rds-secret', { response: { ARN: secretArn, SecretString: 'secret-value' } }).status, 'UNKNOWN');
  assert.equal(proof('final-rds-secret', { response: { ARN: secretArn, DeletedDate: 'time-unknown' } }).status, 'UNKNOWN');
  assert.equal(proof('rds-final', { response: database({ DBInstanceStatus: 'deleting' }) }).status, 'PRESENT');
  assert.equal(proof('rds-final', { response: database({ DbiResourceId: 'db-ABCDEFGH1234567891' }) }).status, 'UNKNOWN');
  const snapshot = proof('final-rds-snapshots', { response: { DBSnapshots: [{ DbiResourceId: dbiResourceId, MasterUsername: 'private-user' }] } });
  assert.deepEqual(snapshot, { key: 'final-rds-snapshots', status: 'PRESENT', matchingCount: 1 });
  assert.doesNotMatch(JSON.stringify([retainedSecret, snapshot]), /secret:rds|AWSCURRENT|private-user/);
});
