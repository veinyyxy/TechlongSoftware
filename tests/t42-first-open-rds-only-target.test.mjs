import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectFirstOpenRdsOnlySecretMetadata, projectFirstOpenRdsOnlyTarget } from '../ops/aws-sandbox/first-open-rds-only-target.mjs';

const reviewDir = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const read = filename => JSON.parse(readFileSync(new URL(filename, reviewDir), 'utf-8'));
const manifest = read('nov30-rds-private-verification-execution.review.pending.json');
const forward = read('nov30-rds-private-verification-execution.forward.template.json');
const { dbName, dbArn, vpc, storageKmsArn } = manifest.resources;
const dbiResourceId = 'db-ABCDEFGH1234567890';
const secretArn = 'arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-01234567-1234-0000-1234-0123456789ab-z8KP3w';
const version = '00000000-1111-2222-3333-444444444444';
const oldVersion = '00000000-1111-2222-3333-444444444445';
const creationStartedAt = '2026-11-30T20:00:00Z';
const observedAt = '2026-11-30T20:04:00Z';
const syntheticIds = {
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
const stackBindings = Object.fromEntries(Object.entries(syntheticIds).map(([name, physicalId]) =>
  [name, { type: forward.Resources[name].Type, physicalId }]));

function database(overrides = {}) {
  return { DBInstances: [{
    DBInstanceIdentifier: dbName, DBInstanceArn: dbArn, DbiResourceId: dbiResourceId, DBName: 'techlong_control',
    InstanceCreateTime: '2026-11-30T20:01:00.000Z', DBInstanceStatus: 'available',
    DBSubnetGroup: { VpcId: vpc, DBSubnetGroupName: syntheticIds.FirstOpenPostgresSubnetGroup,
      Subnets: [syntheticIds.FirstOpenSharedRdsSubnetB, syntheticIds.FirstOpenSharedRdsSubnetA]
        .map(SubnetIdentifier => ({ SubnetIdentifier })) },
    DBParameterGroups: [{ DBParameterGroupName: syntheticIds.FirstOpenPostgresParameters, ParameterApplyStatus: 'in-sync' }],
    MasterUsername: 'techlongadmin', MasterUserSecret: { SecretArn: secretArn, SecretStatus: 'active' },
    VpcSecurityGroups: [{ VpcSecurityGroupId: syntheticIds.FirstOpenPostgresSecurityGroup, Status: 'active' }],
    Engine: 'postgres', EngineVersion: '16.14', DBInstanceClass: 'db.t4g.micro', StorageEncrypted: true, KmsKeyId: storageKmsArn,
    StorageType: 'gp3', AllocatedStorage: 20, PubliclyAccessible: false, MultiAZ: false, NetworkType: 'IPV4',
    IAMDatabaseAuthenticationEnabled: false, DeletionProtection: true, PendingModifiedValues: {},
    Endpoint: { Address: dbName + '.abcdef123.ca-central-1.rds.amazonaws.com', Port: 5432 },
    ...overrides,
  }] };
}

const project = options => projectFirstOpenRdsOnlyTarget({
  manifest, stackBindings, creationStartedAt, observedAt, expectedProtection: true, result: database(), ...options,
});

test('binds the exact protected target and its immutable identity across the two deletion-protection observations', () => {
  const forwardTarget = project();
  assert.equal(forwardTarget.dbiResourceId, dbiResourceId);
  assert.equal(forwardTarget.masterUserSecretArn, secretArn);
  assert.equal(forwardTarget.deletionProtection, true);
  assert.equal(forwardTarget.finalIdentifiers.newRdsParameterGroup, syntheticIds.FirstOpenPostgresParameters);
  assert.equal(forwardTarget.database, 'techlong_control');
  assert.equal(forwardTarget.readbackSha256.length, 64);
  assert.doesNotMatch(JSON.stringify(forwardTarget), /PendingModifiedValues|MasterUserSecret[":]|Endpoint[":]/);

  const before = project({ previous: forwardTarget, observedAt: '2026-11-30T20:23:00Z' });
  const after = project({ previous: before, expectedProtection: false, observedAt: '2026-11-30T20:27:00Z',
    result: database({ DeletionProtection: false }) });
  assert.equal(after.dbiResourceId, before.dbiResourceId);
  assert.equal(after.deletionProtection, false);
  assert.deepEqual(after.finalIdentifiers, before.finalIdentifiers);
  assert.throws(() => project({ previous: after }), /IDENTITY_DRIFT/);
});

test('rejects replacement, unknown state, stale binding, topology drift and unready target observations', () => {
  const previous = project();
  for (const overrides of [
    { EngineVersion: '16.15' }, { DBInstanceClass: 'db.t4g.small' }, { PubliclyAccessible: true }, { StorageEncrypted: false },
    { KmsKeyId: storageKmsArn + '-other' }, { DBName: 'wrong' }, { DbiResourceId: 'db-ABCDEFGH1234567891' },
    { InstanceCreateTime: '2026-11-30T19:59:00Z' }, { InstanceCreateTime: '2026-11-30T20:05:00Z' },
    { Endpoint: { Address: dbName + '.other123.ca-central-1.rds.amazonaws.com', Port: 5432 } },
    { Endpoint: { Address: previous.endpoint, Port: 5433 } },
    { MasterUserSecret: { SecretArn: secretArn.replace('z8KP3w', 'AAAA11'), SecretStatus: 'active' } },
    { MasterUserSecret: { SecretArn: secretArn, SecretStatus: 'impaired' } },
    { DBInstanceStatus: 'failed' }, { DBParameterGroups: [{ DBParameterGroupName: 'other' }] },
  ]) {
    assert.throws(() => project({ previous, result: database(overrides) }), /T42_RDS_ONLY_(?:EXIT|TARGET)_/);
  }
  assert.throws(() => project({ previous, expectedProtection: false }), /DELETION_PROTECTION/);
  assert.throws(() => project({ previous: { ...previous, endpoint: 'forged' } }), /IDENTITY_DRIFT/);
  assert.throws(() => project({ result: database({ DBInstanceStatus: 'creating' }) }), /NOT_AVAILABLE/);
  assert.throws(() => project({ result: database({ PendingModifiedValues: { Port: 1234 } }) }), /NOT_AVAILABLE/);
});

test('projects only the unique unmanaged-key AWSCURRENT metadata for the exact protected RDS Secret', () => {
  const target = project();
  const metadata = { ARN: secretArn, OwningService: 'rds', VersionIdsToStages: { [version]: ['AWSCURRENT'], [oldVersion]: ['AWSPREVIOUS'] } };
  const secret = projectFirstOpenRdsOnlySecretMetadata({ target, result: metadata });
  assert.equal(secret.secretArn, secretArn);
  assert.equal(secret.versionId, version);
  assert.equal(secret.versionStage, 'AWSCURRENT');
  assert.equal(secret.dbiResourceId, dbiResourceId);
  assert.equal(secret.targetReadbackSha256, target.readbackSha256);
  assert.doesNotMatch(JSON.stringify(secret), /AWSPREVIOUS|SecretString|SecretBinary|VersionIdsToStages/);
  for (const changes of [
    { ARN: secretArn + '-other' }, { DeletedDate: observedAt }, { SecretString: 'never copied' },
    { KmsKeyId: storageKmsArn }, { NextToken: 'hidden' }, { OwningService: 'other' },
    { VersionIdsToStages: { [version]: ['AWSCURRENT'], [oldVersion]: ['AWSCURRENT'] } },
    { VersionIdsToStages: { [version]: ['AWSCURRENT', 'AWSCURRENT'] } },
    { VersionIdsToStages: { [oldVersion]: ['AWSPREVIOUS'] } },
  ]) {
    assert.throws(() => projectFirstOpenRdsOnlySecretMetadata({ target, result: { ...metadata, ...changes } }), /T42_RDS_ONLY_TARGET_SECRET_/);
  }
});
