import { isDeepStrictEqual } from 'node:util';

const reviewSchema = 'techlong/t42-rds-only-runtime-review/v1';
const providerError = 'T42_PROFILE_CLI_PROVIDER_ERROR';
const completeStates = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE']);
const paginationFields = ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const records = value => Array.isArray(value) && value.every(record);
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 && !value.includes('\0');

const boundResource = {
  targetRdsGroupId: ['FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup', /^sg-(?:[0-9a-f]{8}|[0-9a-f]{17})$/],
  newRdsSubnetA: ['FirstOpenSharedRdsSubnetA', 'AWS::EC2::Subnet', /^subnet-(?:[0-9a-f]{8}|[0-9a-f]{17})$/],
  newRdsSubnetB: ['FirstOpenSharedRdsSubnetB', 'AWS::EC2::Subnet', /^subnet-(?:[0-9a-f]{8}|[0-9a-f]{17})$/],
  newRdsRouteTable: ['FirstOpenSharedRdsRouteTable', 'AWS::EC2::RouteTable', /^rtb-(?:[0-9a-f]{8}|[0-9a-f]{17})$/],
  newRdsRouteAssociationA: ['FirstOpenSharedRdsSubnetRouteA', 'AWS::EC2::SubnetRouteTableAssociation', /^rtbassoc-(?:[0-9a-f]{8}|[0-9a-f]{17})$/],
  newRdsRouteAssociationB: ['FirstOpenSharedRdsSubnetRouteB', 'AWS::EC2::SubnetRouteTableAssociation', /^rtbassoc-(?:[0-9a-f]{8}|[0-9a-f]{17})$/],
  newRdsParameterGroup: ['FirstOpenPostgresParameters', 'AWS::RDS::DBParameterGroup', /^[a-z][a-z0-9-]{0,254}$/],
  newRdsSubnetGroup: ['FirstOpenPostgresSubnetGroup', 'AWS::RDS::DBSubnetGroup', /^[a-z][a-z0-9-]{0,254}$/],
};

const selectors = {
  'rds-final': ['rds', 'describe-db-instances', 'DBInstances', ['DBInstanceNotFound', 'DBInstanceNotFoundFault']],
  'final-rds-group': ['ec2', 'describe-security-groups', 'SecurityGroups'],
  'final-rds-subnets': ['ec2', 'describe-subnets', 'Subnets'],
  'final-rds-route': ['ec2', 'describe-route-tables', 'RouteTables'],
  'final-rds-route-associations': ['ec2', 'describe-route-tables', 'RouteTables'],
  'final-rds-parameters': ['rds', 'describe-db-parameter-groups', 'DBParameterGroups', ['DBParameterGroupNotFound', 'DBParameterGroupNotFoundFault']],
  'final-rds-subnet-group': ['rds', 'describe-db-subnet-groups', 'DBSubnetGroups', ['DBSubnetGroupNotFound', 'DBSubnetGroupNotFoundFault']],
  'final-rds-secret': ['secretsmanager', 'describe-secret', null, ['ResourceNotFoundException']],
  'final-rds-backups': ['rds', 'describe-db-instance-automated-backups', 'DBInstanceAutomatedBackups', ['DBInstanceAutomatedBackupNotFound', 'DBInstanceAutomatedBackupNotFoundFault']],
  'final-rds-snapshots': ['rds', 'describe-db-snapshots', 'DBSnapshots'],
};

export const firstOpenRdsOnlyFinalReadKeys = Object.freeze(Object.keys(selectors));

function need(condition, reason) {
  if (!condition) throw new Error(`T42_RDS_ONLY_EXIT_${reason}`);
}

function whole(response) {
  return record(response) && paginationFields.every(field => response[field] == null) &&
    (response.IsTruncated === undefined || response.IsTruncated === false) &&
    (response.$metadata === undefined || (response.$metadata?.httpStatusCode === 200 && response.$metadata.attempts === 1));
}

/** Convert the complete, independently read stack resource inventory to its exact current bindings. */
export function projectFirstOpenRdsOnlyStackBindings({ response, expectedResources, knownBindings = {} } = {}) {
  need(whole(response) && records(response.StackResourceSummaries), 'STACK_PAGE');
  need(record(expectedResources) && record(knownBindings), 'STACK_SCOPE');
  const rows = response.StackResourceSummaries.filter(row => row.ResourceStatus !== 'DELETE_COMPLETE');
  const current = new Map(rows.map(row => [row.LogicalResourceId, row]));
  const names = Object.keys(expectedResources).sort();
  const physicalIds = new Set(rows.map(row => JSON.stringify([row.ResourceType, row.PhysicalResourceId])));
  need(names.length > 0 && names.length === rows.length && current.size === rows.length && physicalIds.size === rows.length &&
    Object.keys(knownBindings).every(name => current.has(name)), 'STACK_SCOPE');
  return Object.fromEntries(names.map(name => {
    const row = current.get(name);
    const expected = expectedResources[name];
    const type = typeof expected === 'string' ? expected : expected?.Type ?? expected?.type;
    need(text(type) && row?.ResourceType === type && text(row.PhysicalResourceId) && completeStates.has(row.ResourceStatus) &&
      [undefined, 'IN_SYNC', 'NOT_CHECKED'].includes(row.DriftInformation?.StackResourceDriftStatus), 'STACK_BINDING');
    const binding = { type, physicalId: row.PhysicalResourceId };
    need(!Object.hasOwn(knownBindings, name) || isDeepStrictEqual(knownBindings[name], binding), 'BINDING_DRIFT');
    return [name, binding];
  }));
}

function scope(manifest) {
  const { region, account } = manifest?.identity ?? {};
  const resources = manifest?.resources;
  need(manifest?.schema === reviewSchema && region === 'ca-central-1' && account === '402010193138' && record(resources) &&
    resources.dbName === 'techlong-sandbox-control-pg16' && resources.dbArn === `arn:aws:rds:${region}:${account}:db:${resources.dbName}` &&
    resources.vpc === 'vpc-011dab69fff93972b' && Array.isArray(manifest.directAws?.reads), 'REVIEW_SCOPE');
  return { region, account, resources };
}

function checkedBinding(name, value, manifest) {
  if (Object.hasOwn(boundResource, name)) return typeof value === 'string' && boundResource[name][2].test(value);
  if (name === 'newDbiResourceId') return typeof value === 'string' && /^db-[A-Z0-9]{16,32}$/.test(value);
  if (name === 'newRdsMasterSecretArn') {
    const prefix = `arn:aws:secretsmanager:${manifest.identity.region}:${manifest.identity.account}:secret:rds!db-`;
    return typeof value === 'string' && value.startsWith(prefix) &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[A-Za-z0-9]{6}$/.test(value.slice(prefix.length));
  }
  return false;
}

/** Bind only resources independently attributed to this update; absent ownership leaves a selector unavailable. */
export function bindFirstOpenRdsOnlyFinalIdentifiers({ manifest, stackBindings, rdsResponse, creationStartedAt } = {}) {
  const { resources } = scope(manifest);
  need(record(stackBindings), 'STACK_SCOPE');
  const bindings = {};
  for (const [name, [logicalId, type]] of Object.entries(boundResource)) {
    if (!Object.hasOwn(stackBindings, logicalId)) continue;
    const binding = stackBindings[logicalId];
    need(binding?.type === type && checkedBinding(name, binding.physicalId, manifest), 'PHYSICAL_SCOPE');
    bindings[name] = binding.physicalId;
  }
  need(bindings.newRdsSubnetA === undefined || bindings.newRdsSubnetA !== bindings.newRdsSubnetB, 'PHYSICAL_SCOPE');
  need(bindings.newRdsRouteAssociationA === undefined || bindings.newRdsRouteAssociationA !== bindings.newRdsRouteAssociationB, 'PHYSICAL_SCOPE');
  if (rdsResponse === undefined) return Object.freeze(bindings);

  const startedAt = typeof creationStartedAt === 'number' ? creationStartedAt : Date.parse(creationStartedAt);
  const dbBinding = stackBindings.FirstOpenPostgresDatabase;
  const database = rdsResponse?.DBInstances?.[0];
  const createdAt = Date.parse(database?.InstanceCreateTime);
  need(whole(rdsResponse) && records(rdsResponse.DBInstances) && rdsResponse.DBInstances.length === 1 &&
    dbBinding?.type === 'AWS::RDS::DBInstance' && dbBinding.physicalId === resources.dbName &&
    database.DBInstanceIdentifier === resources.dbName && database.DBInstanceArn === resources.dbArn &&
    Number.isFinite(startedAt) && Number.isFinite(createdAt) && createdAt >= startedAt &&
    checkedBinding('newDbiResourceId', database.DbiResourceId, manifest) && bindings.newRdsSubnetGroup &&
    database.DBSubnetGroup?.DBSubnetGroupName === bindings.newRdsSubnetGroup && database.DBSubnetGroup.VpcId === resources.vpc &&
    bindings.targetRdsGroupId && records(database.VpcSecurityGroups) && database.VpcSecurityGroups.length === 1 &&
    database.VpcSecurityGroups[0].VpcSecurityGroupId === bindings.targetRdsGroupId, 'DATABASE_OWNERSHIP');
  bindings.newDbiResourceId = database.DbiResourceId;
  const secret = database.MasterUserSecret?.SecretArn;
  if (secret !== undefined) {
    need(checkedBinding('newRdsMasterSecretArn', secret, manifest), 'SECRET_SCOPE');
    bindings.newRdsMasterSecretArn = secret;
  }
  return Object.freeze(bindings);
}

function materialize(value, manifest, bindings) {
  if (typeof value === 'string' && value.startsWith('@')) {
    const name = value.slice(1);
    need(Object.hasOwn(bindings, name) && checkedBinding(name, bindings[name], manifest), 'UNBOUND_SELECTOR');
    return bindings[name];
  }
  if (Array.isArray(value)) return value.map(child => materialize(child, manifest, bindings));
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, materialize(child, manifest, bindings)]));
  return value;
}

/** Resolve only an approved final selector. Never substitute a stale or unresolved physical ID. */
export function resolveFirstOpenRdsOnlyFinalRead({ manifest, key, bindings = {} } = {}) {
  const { resources } = scope(manifest);
  need(Object.hasOwn(selectors, key) && record(bindings), 'SELECTOR_SCOPE');
  const matches = manifest.directAws.reads.filter(row => row.key === key);
  const [service, action] = selectors[key];
  const [request] = matches;
  need(matches.length === 1 && request.service === service && request.action === action && request.max === 1 &&
    record(request.parameters) && (key !== 'rds-final' || isDeepStrictEqual(request.parameters, { DBInstanceIdentifier: resources.dbName })), 'SELECTOR_SCOPE');
  return { ...request, parameters: materialize(request.parameters, manifest, bindings) };
}

function result(key, status, fields = {}) {
  return { key, status, ...fields };
}

function exactPresent(key, rows, parameters, manifest, bindings) {
  const { resources } = manifest;
  if (key === 'rds-final') {
    const [database] = rows;
    return rows.length === 1 && database.DBInstanceIdentifier === resources.dbName && database.DBInstanceArn === resources.dbArn &&
      checkedBinding('newDbiResourceId', database.DbiResourceId, manifest) &&
      (!bindings.newDbiResourceId || bindings.newDbiResourceId === database.DbiResourceId);
  }
  if (key === 'final-rds-parameters') return rows.length === 1 && rows[0].DBParameterGroupName === parameters.DBParameterGroupName;
  if (key === 'final-rds-subnet-group') {
    return rows.length === 1 && rows[0].DBSubnetGroupName === parameters.DBSubnetGroupName && rows[0].VpcId === resources.vpc;
  }
  if (key === 'final-rds-backups' || key === 'final-rds-snapshots') {
    return rows.every(row => row.DbiResourceId === parameters.DbiResourceId);
  }
  if (key === 'final-rds-route-associations') {
    const ids = parameters.Filters[0].Values;
    return rows.every(row => row.VpcId === resources.vpc && records(row.Associations) &&
      row.Associations.some(association => ids.includes(association.RouteTableAssociationId)));
  }
  const identityField = { 'final-rds-group': 'GroupId', 'final-rds-subnets': 'SubnetId', 'final-rds-route': 'RouteTableId' }[key];
  const ids = parameters.Filters[0].Values;
  return rows.every(row => row.VpcId === resources.vpc && ids.includes(row[identityField])) &&
    new Set(rows.map(row => row[identityField])).size === rows.length;
}

/** Project independent final reads without retaining raw responses or credentials. */
export function projectFirstOpenRdsOnlyFinalRead({ manifest, key, bindings, parameters, response, error } = {}) {
  const request = resolveFirstOpenRdsOnlyFinalRead({ manifest, key, bindings });
  need(isDeepStrictEqual(request.parameters, parameters), 'DISPATCH_SCOPE');
  const [, , collection, notFound] = selectors[key];
  if (error !== undefined) {
    const code = error?.message === providerError && /^[A-Za-z0-9_.-]{1,80}$/.test(error.awsErrorCode ?? '') ? error.awsErrorCode : undefined;
    if (response === undefined && notFound?.includes(code)) return result(key, 'ABSENT', { providerCode: code });
    return result(key, 'UNKNOWN', { reason: 'PROVIDER_READ_FAILED', ...(code && { providerCode: code }) });
  }
  if (!whole(response)) return result(key, 'UNKNOWN', { reason: 'INCOMPLETE_RESPONSE' });
  if (key === 'final-rds-secret') {
    if (response.ARN !== parameters.SecretId || Object.hasOwn(response, 'SecretString') || Object.hasOwn(response, 'SecretBinary') ||
        (response.DeletedDate != null && !Number.isFinite(Date.parse(response.DeletedDate)))) {
      return result(key, 'UNKNOWN', { reason: 'SECRET_SCOPE' });
    }
    return result(key, 'PRESENT', { scheduledDeletion: response.DeletedDate != null });
  }
  const rows = response[collection];
  if (!records(rows)) return result(key, 'UNKNOWN', { reason: 'UNCONFIRMED_COLLECTION' });
  if (rows.length === 0) {
    if (notFound && key !== 'final-rds-backups') return result(key, 'UNKNOWN', { reason: 'EXPECTED_TYPED_ABSENCE' });
    return result(key, 'ABSENT', { matchingCount: 0 });
  }
  return exactPresent(key, rows, parameters, manifest, bindings ?? {}) ? result(key, 'PRESENT', { matchingCount: rows.length }) :
    result(key, 'UNKNOWN', { reason: 'RESOURCE_SCOPE' });
}
