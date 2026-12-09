import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertExactChangeSetTemplate, canonicalJson } from './scripts/verify-change-set-template.mjs';

const readSchema = 'techlong/t42-platform-only-retention-disposition-review/v1';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0;
const hash = value => createHash('sha256').update(value).digest('hex');
const absent = value => value === undefined || value === null || value === '';
const pageFields = ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'];
const terminalResourceStates = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE']);

function need(condition, reason) {
  if (!condition) throw Error('T42_RETENTION_READBACK_' + reason);
}

function whole(response) {
  need(record(response) && pageFields.every(key => absent(response[key])) &&
    (response.IsTruncated === undefined || response.IsTruncated === false) &&
    (response.$metadata === undefined || (response.$metadata?.httpStatusCode === 200 && response.$metadata?.attempts === 1)), 'INCOMPLETE');
}

function list(value, valid = record) {
  need(Array.isArray(value) && value.every(valid), 'MISSING_COLLECTION');
  return value;
}

function exact(rows, key, ids) {
  const names = rows.map(row => row[key]);
  need(names.length === ids.length && new Set(names).size === rows.length && ids.every(id => names.includes(id)), 'RESOURCE_SCOPE');
}

function one(rows) {
  need(rows.length === 1, 'RESOURCE_SCOPE');
  return rows[0];
}

function evenEmpty(rows) {
  need(rows.length === 0, 'DEPENDENCY_PRESENT');
  return { count: 0 };
}

function scopedIds(manifest) {
  const retained = list(manifest?.facts?.retained);
  const byId = Object.fromEntries(retained.map(row => [row.logicalId, row.physicalId]));
  const byType = type => retained.filter(row => row.type === type).map(row => row.physicalId);
  const sg = byType('AWS::EC2::SecurityGroup');
  const subnet = byType('AWS::EC2::Subnet');
  const route = byType('AWS::EC2::RouteTable');
  const assoc = byType('AWS::EC2::SubnetRouteTableAssociation');
  const pg = byType('AWS::RDS::DBParameterGroup');
  const subnetGroup = byType('AWS::RDS::DBSubnetGroup');
  need(retained.length === 10 && Object.keys(byId).length === 10 &&
    retained.every(row => text(row.logicalId) && text(row.physicalId)) && new Set(Object.values(byId)).size === 10 &&
    sg.length === 3 && subnet.length === 2 && route.length === 1 && assoc.length === 2 && pg.length === 1 && subnetGroup.length === 1, 'BOUND_IDS');
  return { byId, sg, subnet, route: route[0], assoc, pg: pg[0], subnetGroup: subnetGroup[0] };
}

function rowValues(rows, key, value, transform = entry => entry) {
  list(rows);
  need(rows.every(row => text(row[key]) && typeof row[value] === 'string') && new Set(rows.map(row => row[key])).size === rows.length, 'METADATA_SHAPE');
  return Object.fromEntries(rows.map(row => [row[key], transform(row[value])]));
}

function stackState(response, manifest, expected) {
  const stack = one(list(response.Stacks));
  const baseline = expected.stackBaseline;
  const retiredAt = Date.parse(expected.retiredReceipt?.observedAt);
  const startedAt = Date.parse(expected.retiredReceipt?.startedAt);
  const updatedAt = Date.parse(stack.LastUpdatedTime);
  const tags = rowValues(stack.Tags ?? [], 'Key', 'Value');
  const parameters = rowValues(stack.Parameters, 'ParameterKey', 'ParameterValue', hash);
  const expectedParameterNames = Object.keys(expected.retiredTemplate?.Parameters ?? {}).sort();
  const trusted = expected.expectedStackMetadata;
  need(stack.StackId === manifest.stackId && stack.StackName === manifest.stackId.split('/')[1] &&
    stack.StackStatus === 'UPDATE_COMPLETE' && absent(stack.RoleARN) && absent(stack.StackStatusReason) &&
    Number.isFinite(retiredAt) && Number.isFinite(startedAt) && updatedAt >= Math.floor(startedAt / 1000) * 1000 && updatedAt <= retiredAt &&
    baseline?.parametersMatch === true && baseline.tagsSha256 === hash(canonicalJson(tags)) && Object.keys(tags).length === baseline.tagCount &&
    isDeepStrictEqual(Object.keys(parameters).sort(), expectedParameterNames) &&
    list(stack.Parameters).every(row => text(row.ParameterValue) && row.ResolvedValue === undefined) &&
    Number.isFinite(Date.parse(stack.Parameters.find(row => row.ParameterKey === 'HostingExpiresAt')?.ParameterValue)) &&
    (trusted?.parameterHashes === undefined || isDeepStrictEqual(parameters, trusted.parameterHashes)) &&
    (trusted?.notificationArns === undefined || isDeepStrictEqual(stack.NotificationARNs ?? [], trusted.notificationArns)) &&
    (trusted?.terminationProtection === undefined || (stack.EnableTerminationProtection ?? null) === trusted.terminationProtection), 'STACK_DRIFT');
  const outputs = stack.Outputs ?? [];
  list(outputs);
  exact(outputs, 'OutputKey', Object.keys(expected.retiredTemplate?.Outputs ?? {}));
  need(outputs.every(row => typeof row.OutputValue === 'string' && (expected.retiredTemplate.Outputs[row.OutputKey].Export?.Name === undefined
    ? absent(row.ExportName) : row.ExportName === expected.retiredTemplate.Outputs[row.OutputKey].Export.Name)), 'STACK_DRIFT');
  return { stackId: stack.StackId, lastUpdatedAt: new Date(updatedAt).toISOString(), tagsSha256: baseline.tagsSha256,
    parameterHashes: parameters, outputsSha256: hash(canonicalJson(outputs.map(row => [row.OutputKey, row.OutputValue, row.ExportName ?? null]).sort())) };
}

function stackBindings(response, expected) {
  need(record(expected.retiredBindings) && record(expected.retiredTemplate?.Resources), 'BOUND_IDS');
  const rows = list(response.StackResourceSummaries).filter(row => row.ResourceStatus !== 'DELETE_COMPLETE');
  exact(rows, 'LogicalResourceId', Object.keys(expected.retiredTemplate.Resources));
  need(rows.every(row => {
    const binding = expected.retiredBindings[row.LogicalResourceId];
    return terminalResourceStates.has(row.ResourceStatus) && row.PhysicalResourceId === binding?.physicalId && text(row.PhysicalResourceId) &&
      row.ResourceType === binding.type && row.ResourceType === expected.retiredTemplate.Resources[row.LogicalResourceId].Type;
  }), 'STACK_BINDING_DRIFT');
  return { resourceCount: rows.length, bindingsSha256: hash(canonicalJson(expected.retiredBindings)) };
}

function changes(response, stackId) {
  const records = list(response.Summaries);
  need(records.every(row => row.StackId === stackId && (['FAILED', 'DELETE_COMPLETE'].includes(row.Status) ||
    (row.Status === 'CREATE_COMPLETE' && ['EXECUTE_COMPLETE', 'OBSOLETE'].includes(row.ExecutionStatus)))), 'PENDING_CHANGE_SET');
  return { activeChangeSets: 0 };
}

function policy(response, logicalIds) {
  if (response.StackPolicyBody === undefined && Object.keys(response).every(key => key === '$metadata')) return { policy: 'absent' };
  let document;
  try { document = JSON.parse(response.StackPolicyBody); } catch { throw Error('T42_RETENTION_READBACK_STACK_POLICY'); }
  need(record(document) && Object.keys(document).every(key => key === 'Version' || key === 'Statement'), 'STACK_POLICY');
  const statements = list(Array.isArray(document.Statement) ? document.Statement : [document.Statement]);
  const fields = value => list(Array.isArray(value) ? value : [value], text);
  const decisions = statements.map(row => {
    need(Object.keys(row).every(key => ['Effect', 'Principal', 'Action', 'Resource', 'Sid'].includes(key)) &&
      ['Allow', 'Deny'].includes(row.Effect) && row.Principal === '*', 'STACK_POLICY');
    const actions = fields(row.Action);
    const resources = fields(row.Resource);
    need(actions.every(value => /^(?:\*|Update:(?:\*|Modify|Delete|Replace))$/.test(value)) &&
      resources.every(value => value === '*' || /^LogicalResourceId\/(?:\*|[A-Za-z][A-Za-z0-9]*)$/.test(value)), 'STACK_POLICY');
    return { effect: row.Effect, actions, resources };
  });
  for (const logicalId of logicalIds) {
    for (const action of ['Update:Modify', 'Update:Delete']) {
      const matched = decisions.filter(row => row.actions.some(value => ['*', 'Update:*', action].includes(value)) &&
        row.resources.some(value => ['*', 'LogicalResourceId/*', 'LogicalResourceId/' + logicalId].includes(value)));
      need(matched.some(row => row.effect === 'Allow') && !matched.some(row => row.effect === 'Deny'), 'STACK_POLICY');
    }
  }
  return { policy: 'permits-exact-updates', policySha256: hash(canonicalJson(document)) };
}

function ownedSgs(response, manifest, ids, template) {
  const rows = list(response.SecurityGroups);
  exact(rows, 'GroupId', ids.sg);
  for (const row of rows) {
    const logicalId = Object.keys(ids.byId).find(name => ids.byId[name] === row.GroupId);
    const expected = template?.Resources?.[logicalId]?.Properties;
    const egress = one(list(row.IpPermissionsEgress));
    const target = one(list(egress.IpRanges));
    const knownRule = one(list(expected?.SecurityGroupEgress));
    need(row.OwnerId === manifest.account && row.VpcId === manifest.vpc && row.Description === expected.GroupDescription &&
      list(row.IpPermissions).length === 0 && egress.IpProtocol === knownRule.IpProtocol && egress.FromPort === knownRule.FromPort &&
      egress.ToPort === knownRule.ToPort && target.CidrIp === knownRule.CidrIp &&
      ['Ipv6Ranges', 'PrefixListIds', 'UserIdGroupPairs'].every(key => egress[key] === undefined || list(egress[key]).length === 0), 'SECURITY_GROUP_DRIFT');
  }
  return { physicalIds: ids.sg };
}

function ownedSubnets(response, manifest, ids, template) {
  const rows = list(response.Subnets);
  exact(rows, 'SubnetId', ids.subnet);
  need(rows.every(row => {
    const logicalId = Object.keys(ids.byId).find(name => ids.byId[name] === row.SubnetId);
    const expected = template?.Resources?.[logicalId]?.Properties;
    return row.OwnerId === manifest.account && row.VpcId === manifest.vpc && row.State === 'available' &&
      row.CidrBlock === expected?.CidrBlock && row.AvailabilityZone === expected.AvailabilityZone &&
      row.MapPublicIpOnLaunch === false && row.DefaultForAz === false && row.AssignIpv6AddressOnCreation !== true &&
      row.EnableDns64 !== true && row.Ipv6Native !== true && (row.Ipv6CidrBlockAssociationSet === undefined || list(row.Ipv6CidrBlockAssociationSet).length === 0);
  }), 'SUBNET_DRIFT');
  return { physicalIds: ids.subnet };
}

function routes(response, manifest, ids) {
  const route = one(list(response.RouteTables));
  const associations = list(route.Associations);
  exact(associations, 'RouteTableAssociationId', ids.assoc);
  exact(associations, 'SubnetId', ids.subnet);
  const pairs = ['A', 'B'].map(side => [ids.byId['FirstOpenSharedRdsSubnetRoute' + side], ids.byId['FirstOpenSharedRdsSubnet' + side]]);
  need(route.RouteTableId === ids.route && route.OwnerId === manifest.account && route.VpcId === manifest.vpc && list(route.PropagatingVgws).length === 0 &&
    associations.every(row => row.Main === false && absent(row.GatewayId) && (row.RouteTableId === undefined || row.RouteTableId === ids.route) &&
      (row.AssociationState === undefined || row.AssociationState?.State === 'associated') &&
      pairs.some(([association, subnet]) => association === row.RouteTableAssociationId && subnet === row.SubnetId)) &&
    list(route.Routes).length > 0 && route.Routes.every(row => row.GatewayId === 'local' && row.State === 'active' &&
      (text(row.DestinationCidrBlock) || text(row.DestinationIpv6CidrBlock)) && !['DestinationPrefixListId', 'CarrierGatewayId', 'CoreNetworkArn',
        'EgressOnlyInternetGatewayId', 'InstanceId', 'LocalGatewayId', 'NatGatewayId', 'NetworkInterfaceId', 'TransitGatewayId', 'VpcPeeringConnectionId', 'VpcEndpointId']
        .some(key => !absent(row[key]))), 'ROUTING_DRIFT');
  return { physicalId: ids.route, associations: ids.assoc };
}

function endpointReferences(response, manifest, ids) {
  let count = 0;
  for (const endpoint of list(response.VpcEndpoints)) {
    const type = endpoint.VpcEndpointType;
    need(endpoint.VpcId === manifest.vpc && text(endpoint.VpcEndpointId) && ['Gateway', 'Interface', 'GatewayLoadBalancer'].includes(type), 'ENDPOINT_SCOPE');
    const groups = list(endpoint.Groups ?? (type === 'Interface' ? undefined : []));
    const subnets = list(endpoint.SubnetIds ?? (type === 'Gateway' ? [] : undefined), text);
    const routes = list(endpoint.RouteTableIds ?? (type === 'Gateway' ? undefined : []), text);
    need(groups.every(group => text(group.GroupId)), 'ENDPOINT_SCOPE');
    if (groups.some(group => ids.sg.includes(group.GroupId)) || subnets.some(id => ids.subnet.includes(id)) || routes.includes(ids.route)) count++;
  }
  need(count === 0, 'DEPENDENCY_PRESENT');
  return { matchingConsumers: count };
}

function databaseReferences(response, ids, cluster) {
  let count = 0;
  const member = cluster ? 'DBClusters' : 'DBInstances';
  for (const row of list(response[member])) {
    const groups = list(row.VpcSecurityGroups);
    const subnets = cluster ? row.DBSubnetGroup : row.DBSubnetGroup?.DBSubnetGroupName;
    const parameters = cluster ? [] : list(row.DBParameterGroups);
    need(text(subnets) && groups.every(group => text(group.VpcSecurityGroupId)) &&
      parameters.every(group => text(group.DBParameterGroupName)), 'DATABASE_INVENTORY_SHAPE');
    if (subnets === ids.subnetGroup || groups.some(group => ids.sg.includes(group.VpcSecurityGroupId)) ||
      parameters.some(group => group.DBParameterGroupName === ids.pg)) count++;
  }
  need(count === 0, 'DEPENDENCY_PRESENT');
  return { matchingConsumers: count };
}

function permissions(response, request) {
  const decisions = Object.entries(request.exactRequiredDecisions ?? {}).flatMap(([action, resources]) =>
    resources.map(resource => [action.toLowerCase(), resource]));
  need(decisions.length > 0, 'POLICY_SCOPE');
  const rows = list(response.EvaluationResults);
  for (const [action, resource] of decisions) {
    const row = one(rows.filter(entry => entry.EvalActionName?.toLowerCase() === action && entry.EvalResourceName === resource));
    need(row.EvalDecision === 'allowed' && (row.MissingContextValues === undefined || list(row.MissingContextValues, text).length === 0) &&
      row.OrganizationsDecisionDetail?.AllowedByOrganizations !== false &&
      row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false, 'INSUFFICIENT_PERMISSION');
  }
  return { requiredDecisions: decisions.length, allowed: decisions.length };
}

const dependencies = {
  'security-group-ingress-references': 'SecurityGroups', 'security-group-egress-references': 'SecurityGroups',
  'security-group-vpc-associations': 'SecurityGroupVpcAssociations', 'security-group-remote-references': 'SecurityGroupReferenceSet',
  'eni-by-security-group': 'NetworkInterfaces', 'eni-by-subnet': 'NetworkInterfaces',
};

const physicalCollections = {
  'security-groups-absent': 'SecurityGroups', 'subnets-absent': 'Subnets',
  'route-table-absent': 'RouteTables', 'route-associations-absent': 'RouteTables',
};

// The approved request selectors and the API's stable codes control typed absence. The manifest's legacy descriptive
// expectedAbsenceCodes entries for named RDS groups and backups are not provider codes.
const typedAbsence = {
  'parameter-group-absent': ['DBParameterGroupNotFound', 'DBParameterGroupNotFoundFault'],
  'subnet-group-absent': ['DBSubnetGroupNotFound', 'DBSubnetGroupNotFoundFault'],
  'rds-managed-secret': ['ResourceNotFoundException'],
  'rds-automated-backups': ['DBInstanceAutomatedBackupNotFound', 'DBInstanceAutomatedBackupNotFoundFault'],
};

function storage(response, request) {
  if (request.id === 'rds-managed-secret') {
    need(response.ARN === request.input.SecretId && !Object.hasOwn(response, 'SecretString') && !Object.hasOwn(response, 'SecretBinary'), 'SECRET_SCOPE');
    return { status: 'PRESENT', secretArn: response.ARN, scheduledDeletion: !absent(response.DeletedDate) };
  }
  const backup = request.id === 'rds-automated-backups';
  const items = list(response[backup ? 'DBInstanceAutomatedBackups' : 'DBSnapshots']);
  const arnKey = backup ? 'DBInstanceAutomatedBackupsArn' : 'DBSnapshotArn';
  need(items.every(row => row.DbiResourceId === request.input.DbiResourceId && text(row[arnKey]) &&
    Number.isSafeInteger(row.AllocatedStorage) && row.AllocatedStorage >= 0) &&
    new Set(items.map(row => row[arnKey])).size === items.length, 'STORAGE_SCOPE');
  return { status: items.length ? 'PRESENT' : 'ABSENT', dbiResourceId: request.input.DbiResourceId,
    items: items.map(row => ({ arn: row[arnKey], allocatedStorageGiB: row.AllocatedStorage })) };
}

/** Verify an already dispatched, exact manifest read; output only scoped evidence safe to persist. */
export function projectFirstOpenSharedTrialRetentionReadback({ manifest, phase, id, response, error, expected = {} } = {}) {
  need(manifest?.schema === readSchema && ['preflight', 'afterArmDependencyRecheck', 'physicalAbsence', 'storageMetadata'].includes(phase), 'SCOPE');
  const approved = phase === 'storageMetadata' ? manifest.requests?.storageMetadata?.reads : manifest.requests?.[phase];
  const request = one(list(approved).filter(row => row.id === id));
  need(request.max === 1 && record(request.input), 'SCOPE');
  const ids = scopedIds(manifest);
  if (error !== undefined) {
    need(response === undefined && error?.message === 'T42_PROFILE_CLI_PROVIDER_ERROR' && typedAbsence[id]?.includes(error.awsErrorCode), 'PROVIDER_ERROR');
    return { id, status: 'ABSENT', providerCode: error.awsErrorCode, selector: request.input };
  }
  whole(response);
  if (phase === 'storageMetadata') return { id, ...storage(response, request) };
  if (phase === 'physicalAbsence') {
    const collection = physicalCollections[id];
    need(collection !== undefined, 'EXPECTED_TYPED_ABSENCE');
    return { id, status: 'ABSENT', ...evenEmpty(list(response[collection])) };
  }
  const logical = phase === 'afterArmDependencyRecheck' ? id.replace(/^after-arm-/, '') : id;
  let result;
  if (Object.hasOwn(dependencies, logical)) result = evenEmpty(list(response[dependencies[logical]]));
  else if (logical === 'route-table-and-two-associations') result = routes(response, manifest, ids);
  else if (logical === 'vpc-endpoint-references') result = endpointReferences(response, manifest, ids);
  else if (logical === 'rds-instance-group-consumers' || logical === 'rds-cluster-subnet-group-consumers') {
    result = databaseReferences(response, ids, logical === 'rds-cluster-subnet-group-consumers');
  } else switch (logical) {
    case 'platform-stack': result = stackState(response, manifest, expected); break;
    case 'platform-original':
      need(record(expected.retiredTemplate), 'EXPECTED_TEMPLATE');
      result = { canonicalTemplateSha256: assertExactChangeSetTemplate(expected.retiredTemplate, response) }; break;
    case 'platform-bindings': result = stackBindings(response, expected); break;
    case 'platform-change-sets': result = changes(response, manifest.stackId); break;
    case 'platform-stack-policy': result = policy(response, Object.keys(ids.byId)); break;
    case 'security-groups-present': result = ownedSgs(response, manifest, ids, expected.retiredTemplate); break;
    case 'subnets-present': result = ownedSubnets(response, manifest, ids, expected.retiredTemplate); break;
    case 'parameter-group-present': {
      const row = one(list(response.DBParameterGroups));
      need(row.DBParameterGroupName === ids.pg && row.DBParameterGroupFamily === 'postgres16', 'PARAMETER_GROUP_SCOPE');
      result = { parameterGroupName: ids.pg, family: 'postgres16' }; break;
    }
    case 'subnet-group-present': {
      const row = one(list(response.DBSubnetGroups));
      need(row.DBSubnetGroupName === ids.subnetGroup && row.VpcId === manifest.vpc && row.SubnetGroupStatus === 'Complete', 'SUBNET_GROUP_SCOPE');
      exact(list(row.Subnets), 'SubnetIdentifier', ids.subnet);
      result = { subnetGroupName: ids.subnetGroup, subnetIds: ids.subnet }; break;
    }
    case 'cleanup-permissions': result = permissions(response, request); break;
    default: throw Error('T42_RETENTION_READBACK_SCOPE');
  }
  return { id, status: 'CONFIRMED', ...result };
}
