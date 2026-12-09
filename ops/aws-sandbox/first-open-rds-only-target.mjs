import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE,
  FIRST_OPEN_SHARED_RDS_ENGINE_VERSION,
  isFirstOpenSharedRdsEndpoint,
} from '../../lib/deployments/execution/first-open-shared-rds.mjs';
import { bindFirstOpenRdsOnlyFinalIdentifiers } from './first-open-rds-only-exit.mjs';
import { firstOpenSharedTrialBootstrap } from './first-open-shared-trial-bootstrap-sql.mjs';
import { canonicalJson } from './scripts/verify-change-set-template.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const storageKmsArn = `arn:aws:kms:${region}:${account}:key/637acceb-4c09-49d5-ac95-7ff8b22069a9`;
const pagination = ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'];
const transientStates = new Set(['backing-up', 'configuring-enhanced-monitoring', 'configuring-iam-database-auth',
  'configuring-log-exports', 'creating', 'maintenance', 'modifying', 'rebooting', 'resetting-master-credentials']);
const targetKeys = ['targetRdsGroupId', 'newRdsSubnetA', 'newRdsSubnetB', 'newRdsRouteTable', 'newRdsRouteAssociationA',
  'newRdsRouteAssociationB', 'newRdsParameterGroup', 'newRdsSubnetGroup', 'newDbiResourceId', 'newRdsMasterSecretArn'];
const liveTargetObservations = new WeakSet();
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const iso = value => new Date(value).toISOString();
const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const instant = value => Number.isSafeInteger(value) ? value : typeof value === 'string' ? Date.parse(value) : NaN;

function need(condition, reason) {
  if (!condition) throw Error(`T42_RDS_ONLY_TARGET_${reason}`);
}

function receipt(facts) {
  return Object.freeze({ ...facts, readbackSha256: hash(facts) });
}

function verifiedTarget(target) {
  const { readbackSha256, ...facts } = target ?? {};
  return facts.state === 'RDS_TARGET_CONFIRMED' && readbackSha256 === hash(facts);
}

export function isFirstOpenRdsOnlyLiveTargetObservation(target) {
  return liveTargetObservations.has(target);
}

/** Bind the same independently identified instance at forward, before-disarm and after-disarm. */
export function projectFirstOpenRdsOnlyTarget({ manifest, stackBindings, result, creationStartedAt,
  expectedProtection, previous, observedAt = Date.now() } = {}) {
  const seen = instant(observedAt);
  const started = instant(creationStartedAt);
  need(Number.isSafeInteger(seen) && Number.isSafeInteger(started) && started <= seen &&
    typeof expectedProtection === 'boolean' && (previous !== undefined || expectedProtection) && record(result), 'OBSERVATION');
  const finalIdentifiers = bindFirstOpenRdsOnlyFinalIdentifiers({ manifest, stackBindings, rdsResponse: result, creationStartedAt: started });
  const row = result.DBInstances[0];
  const created = instant(row.InstanceCreateTime);
  need(created <= seen && manifest.resources.storageKmsArn === storageKmsArn &&
    row.Engine === 'postgres' && row.EngineVersion === FIRST_OPEN_SHARED_RDS_ENGINE_VERSION && row.DBInstanceClass === 'db.t4g.micro' &&
    row.StorageEncrypted === true && row.KmsKeyId === storageKmsArn && row.StorageType === 'gp3' && row.AllocatedStorage === 20 &&
    row.PubliclyAccessible === false && row.MultiAZ === false && (row.NetworkType === undefined || row.NetworkType === 'IPV4') &&
    [undefined, false].includes(row.IAMDatabaseAuthenticationEnabled) && row.DBName === FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE,
  'CONFIGURATION');

  if (previous !== undefined) {
    need(verifiedTarget(previous) && previous.trialStartedAt === iso(started) && instant(previous.observedAt) <= seen &&
      (!expectedProtection || previous.deletionProtection === true) &&
      previous.createdAt === iso(created) && previous.dbInstanceArn === row.DBInstanceArn &&
      previous.dbiResourceId === row.DbiResourceId && previous.targetGroupId === finalIdentifiers.targetRdsGroupId &&
      Object.entries(finalIdentifiers).every(([key, value]) => previous.finalIdentifiers[key] === value), 'IDENTITY_DRIFT');
  }
  const pending = row.PendingModifiedValues;
  need(pending === undefined || record(pending), 'INVALID_PENDING_STATE');
  if (transientStates.has(row.DBInstanceStatus) ||
    (row.DBInstanceStatus === 'available' && (Object.keys(pending ?? {}).length ||
      finalIdentifiers.newRdsMasterSecretArn && ['creating', 'rotating'].includes(row.MasterUserSecret?.SecretStatus)))) {
    throw Error('T42_RDS_ONLY_TARGET_NOT_AVAILABLE');
  }
  need(row.DBInstanceStatus === 'available', 'INSTANCE_STATE');
  need(row.DeletionProtection === expectedProtection, 'DELETION_PROTECTION');
  need(targetKeys.every(key => typeof finalIdentifiers[key] === 'string') &&
    row.VpcSecurityGroups[0].Status === 'active' && row.Endpoint?.Port === 5432 && isFirstOpenSharedRdsEndpoint(row.Endpoint.Address),
  'ACTIVE_BINDING');
  const memberSubnets = row.DBSubnetGroup.Subnets;
  const subnetIds = [finalIdentifiers.newRdsSubnetA, finalIdentifiers.newRdsSubnetB].sort();
  need(Array.isArray(memberSubnets) && isDeepStrictEqual(memberSubnets.map(item => item?.SubnetIdentifier).sort(), subnetIds) &&
    Array.isArray(row.DBParameterGroups) && row.DBParameterGroups.length === 1 &&
    row.DBParameterGroups[0]?.DBParameterGroupName === finalIdentifiers.newRdsParameterGroup, 'DATABASE_NETWORK_BINDING');
  need(row.MasterUsername === firstOpenSharedTrialBootstrap.administrator && row.MasterUserSecret?.SecretStatus === 'active' &&
    row.MasterUserSecret.SecretArn === finalIdentifiers.newRdsMasterSecretArn, 'MASTER_SECRET_BINDING');
  if (previous !== undefined) {
    need(previous.endpoint === row.Endpoint.Address && previous.masterUserSecretArn === row.MasterUserSecret.SecretArn &&
      isDeepStrictEqual(previous.finalIdentifiers, finalIdentifiers), 'IDENTITY_DRIFT');
  }

  const observation = receipt({ state: 'RDS_TARGET_CONFIRMED', status: 'available', dbInstanceIdentifier: row.DBInstanceIdentifier,
    dbInstanceArn: row.DBInstanceArn, dbiResourceId: row.DbiResourceId, trialStartedAt: iso(started), createdAt: iso(created), observedAt: iso(seen),
    endpoint: row.Endpoint.Address, port: row.Endpoint.Port, database: row.DBName, vpcId: row.DBSubnetGroup.VpcId,
    targetGroupId: finalIdentifiers.targetRdsGroupId, engineVersion: row.EngineVersion, deletionProtection: row.DeletionProtection,
    masterUsername: row.MasterUsername, masterUserSecretArn: row.MasterUserSecret.SecretArn, masterUserSecretStatus: row.MasterUserSecret.SecretStatus,
    finalIdentifiers });
  liveTargetObservations.add(observation);
  return observation;
}

/** Project metadata for the protected trial's exact Secret. This function never accesses a value. */
export function projectFirstOpenRdsOnlySecretMetadata({ target, result } = {}) {
  need(verifiedTarget(target) && target.deletionProtection === true && target.masterUserSecretStatus === 'active' &&
    record(result) && pagination.every(field => result[field] == null) && [undefined, false].includes(result.IsTruncated) &&
    (result.$metadata === undefined || result.$metadata?.httpStatusCode === 200 && result.$metadata?.attempts === 1) &&
    result.ARN === target.masterUserSecretArn && result.DeletedDate == null &&
    !Object.hasOwn(result, 'SecretString') && !Object.hasOwn(result, 'SecretBinary'), 'SECRET_METADATA');
  need([undefined, null, 'alias/aws/secretsmanager', `arn:aws:kms:${region}:${account}:alias/aws/secretsmanager`].includes(result.KmsKeyId),
    'SECRET_KEY_SCOPE');
  need((result.OwningService === undefined || ['rds', 'rds.amazonaws.com'].includes(result.OwningService)) &&
    (result.PrimaryRegion === undefined || result.PrimaryRegion === region) &&
    (result.ReplicationStatus === undefined || Array.isArray(result.ReplicationStatus) && result.ReplicationStatus.length === 0),
  'SECRET_OWNERSHIP');
  need(record(result.VersionIdsToStages), 'SECRET_VERSION_SHAPE');
  const versions = Object.entries(result.VersionIdsToStages);
  need(versions.every(([version, stages]) => /^[a-zA-Z0-9-]{32,64}$/.test(version) && Array.isArray(stages) &&
    stages.every(stage => typeof stage === 'string' && stage.length > 0) && new Set(stages).size === stages.length), 'SECRET_VERSION_SHAPE');
  const current = versions.filter(([, stages]) => stages.includes('AWSCURRENT'));
  need(current.length === 1, 'SECRET_CURRENT_VERSION');
  return receipt({ state: 'RDS_SECRET_METADATA_CONFIRMED', dbInstanceArn: target.dbInstanceArn, dbiResourceId: target.dbiResourceId,
    targetReadbackSha256: target.readbackSha256, secretArn: target.masterUserSecretArn, versionId: current[0][0],
    versionStage: 'AWSCURRENT', secretsManagerDefaultKey: true });
}
