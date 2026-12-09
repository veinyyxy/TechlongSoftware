import { isDeepStrictEqual } from 'node:util';

const recoverySchema = 'techlong/t42-platform-only-retention-preflight-recovery-review/v1';
const finalSchema = 'techlong/t42-platform-only-retention-preflight-final-review/v1';
const finalAssociationIds = new Set(['last-security-group-vpc-associations', 'last-after-arm-security-group-vpc-associations']);
const cursorFields = ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'];
const readsByAction = {
  DescribeSecurityGroupVpcAssociations: { cursor: 'NextToken', list: 'SecurityGroupVpcAssociations' },
  DescribeDBInstances: { cursor: 'Marker', list: 'DBInstances' },
  DescribeDBClusters: { cursor: 'Marker', list: 'DBClusters' },
};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const supplied = value => value !== undefined && value !== null;
const name = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9-]*$/.test(value);
const parameterGroupName = value => name(value) || (typeof value === 'string' && /^default\.[A-Za-z0-9-]+$/.test(value));
const groupId = value => typeof value === 'string' && /^sg-(?:[0-9a-f]{8}|[0-9a-f]{17})$/.test(value);
const records = value => Array.isArray(value) && value.every(record);

function need(condition, reason) {
  if (!condition) throw new Error(`T42_RETENTION_RECOVERY_${reason}`);
}

function requests(manifest, phase) {
  need(phase === 'preflight' || phase === 'afterArm', 'SCOPE');
  if (manifest?.schema === finalSchema) {
    if (phase === 'afterArm') {
      const afterArm = manifest.onlyPreviouslyApprovedActions?.afterArm;
      need(records(afterArm), 'SCOPE');
      const paged = afterArm.filter(row => row.conditionalContinuation !== undefined);
      need(paged.length === 3 && Object.keys(readsByAction).every(action => paged.some(row => row.action === action)), 'SCOPE');
      return paged;
    }
    const { association, iam } = manifest.supplemental ?? {};
    need(record(association) && records(iam) && iam.length === 2, 'SCOPE');
    return [association, ...iam];
  }
  const additions = manifest?.requestAdditions;
  need(manifest?.schema === recoverySchema && record(additions), 'SCOPE');
  if (phase === 'afterArm') return additions.onlyConditionalPagesOnAfterArm;
  return [...additions.blockedReads, ...additions.permissionReads];
}

function responseCursor(response, cursor) {
  need(record(response) && (response.IsTruncated === undefined || response.IsTruncated === false) &&
    (response.$metadata === undefined || (response.$metadata?.httpStatusCode === 200 && response.$metadata.attempts === 1)) &&
    cursorFields.every(key => key === cursor || !supplied(response[key])), 'INCOMPLETE_RESPONSE');
  const value = cursor && response[cursor];
  if (!supplied(value)) return null;
  need(typeof value === 'string' && value.trim().length > 0 && !value.includes('\0'), 'INVALID_CURSOR');
  return value;
}

function pageScope(manifest, request) {
  const descriptor = readsByAction[request.action];
  const association = manifest.schema === finalSchema && request.action === 'DescribeSecurityGroupVpcAssociations';
  const maximum = association ? 7 : 1;
  need(descriptor && request.max === 1 && request.conditionalContinuation?.maximum === maximum &&
    request.conditionalContinuation.parameter === descriptor.cursor && (!association || finalAssociationIds.has(request.id)), 'SCOPE');
  return { ...descriptor, maxPages: maximum + 1 };
}

function pageChain({ manifest, request, pages }) {
  need(request?.max === 1 && Array.isArray(pages) && pages.length >= 1, 'INPUT_SCOPE');
  const { cursor, list, maxPages } = pageScope(manifest, request);
  need(pages.length <= maxPages, 'EXCESS_PAGES');
  const entries = [];
  const observed = new Set();
  let value = null;
  for (const [index, page] of pages.entries()) {
    if (index) need(value !== null, 'UNEXPECTED_PAGE');
    const expected = index ? { ...request.input, [cursor]: value } : request.input;
    need(isDeepStrictEqual(page?.input, expected), 'INPUT_SCOPE');
    value = responseCursor(page.response, cursor);
    need(records(page.response[list]), 'MISSING_COLLECTION');
    entries.push(...page.response[list]);
    if (value !== null) {
      need(!observed.has(value), 'DUPLICATE_CURSOR');
      observed.add(value);
    }
  }
  need(value === null || pages.length < maxPages, 'EXCESS_PAGES');
  return { entries, continuation: value === null ? null : { parameter: cursor, value } };
}

/** Get the next authorized continuation from the complete in-memory chain observed so far. */
export function getFirstOpenSharedTrialRetentionRecoveryContinuation({ manifest, phase, id, pages, input, response }) {
  const request = requests(manifest, phase).find(row => row.id === id);
  const { entries, continuation } = pageChain({ manifest, request, pages: pages ?? [{ input, response }] });
  if (continuation !== null && request.action === 'DescribeSecurityGroupVpcAssociations') {
    const counts = associationResults(entries, retained(manifest));
    need(!counts.unknownAssociations, 'ASSOCIATION_SCOPE');
    need(!counts.matchedReferences, 'DEPENDENCY_PRESENT');
  }
  return continuation;
}

const iamDecisions = new Set(['allowed', 'implicitDeny', 'explicitDeny']);

function requireAllowedDecision(row, decision) {
  need(iamDecisions.has(decision) &&
    (row.MissingContextValues === undefined || (Array.isArray(row.MissingContextValues) &&
      row.MissingContextValues.every(key => typeof key === 'string' && key.length > 0))) &&
    (row.OrganizationsDecisionDetail === undefined || typeof row.OrganizationsDecisionDetail?.AllowedByOrganizations === 'boolean') &&
    (row.PermissionsBoundaryDecisionDetail === undefined || typeof row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary === 'boolean') &&
    (row.EvalDecisionDetails === undefined || (record(row.EvalDecisionDetails) && Object.values(row.EvalDecisionDetails).every(value => iamDecisions.has(value)))),
  'PERMISSION_SHAPE');
  need(decision === 'allowed' && !row.MissingContextValues?.length &&
    row.OrganizationsDecisionDetail?.AllowedByOrganizations !== false &&
    row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false &&
    !Object.values(row.EvalDecisionDetails ?? {}).includes('explicitDeny'), 'PERMISSION_DENIED');
}

function resourceDecisions(rows, resources, decisionField) {
  need(records(rows) && rows.length === resources.length, 'PERMISSION_SHAPE');
  const byResource = new Map(rows.map(row => [row.EvalResourceName, row]));
  need(byResource.size === resources.length && resources.every(resource => byResource.has(resource)), 'PERMISSION_SHAPE');
  for (const resource of resources) {
    const row = byResource.get(resource);
    requireAllowedDecision(row, row[decisionField]);
  }
}

function permission(request, pages) {
  need(Array.isArray(pages) && pages.length === 1 && isDeepStrictEqual(pages[0]?.input, request.input), 'INPUT_SCOPE');
  const { response } = pages[0];
  responseCursor(response);
  const [expected] = request.expected;
  const rows = response.EvaluationResults;
  need(records(rows) && rows.every(row => typeof row.EvalActionName === 'string' &&
    row.EvalActionName.toLowerCase() === expected.action.toLowerCase() &&
    (row.ResourceSpecificResults === undefined || records(row.ResourceSpecificResults))), 'PERMISSION_SHAPE');
  if (rows.some(row => row.ResourceSpecificResults?.length)) {
    // Current IAM response has one aggregate per action. Only the nested rows identify exact resources.
    need(rows.length === 1, 'PERMISSION_SHAPE');
    const [aggregate] = rows;
    need(aggregate.EvalResourceName === undefined ||
      (typeof aggregate.EvalResourceName === 'string' && aggregate.EvalResourceName.length > 0), 'PERMISSION_SHAPE');
    requireAllowedDecision(aggregate, aggregate.EvalDecision);
    resourceDecisions(aggregate.ResourceSpecificResults, expected.resources, 'EvalResourceDecision');
  } else {
    resourceDecisions(rows, expected.resources, 'EvalDecision');
  }
  return { requiredDecisions: expected.resources.length, allowed: expected.resources.length };
}

function retained(manifest) {
  const ids = manifest.schema === finalSchema ? manifest.onlyPreviouslyApprovedActions?.exactPhysicalIds :
    manifest.inheritedPending?.sameTemplatesAndPhysicalIds;
  need(records(ids), 'SCOPE');
  const find = type => ids.filter(row => row.type === type).map(row => row.physicalId);
  const groups = find('AWS::EC2::SecurityGroup');
  const [subnetGroup, ...extraSubnet] = find('AWS::RDS::DBSubnetGroup');
  const [parameterGroup, ...extraParameter] = find('AWS::RDS::DBParameterGroup');
  need(groups.length === 3 && new Set(groups).size === 3 && groups.every(groupId) && name(subnetGroup) &&
    name(parameterGroup) && !extraSubnet.length && !extraParameter.length, 'SCOPE');
  return { groups, subnetGroup, parameterGroup };
}

function associationResults(entries, targets) {
  let matchedReferences = 0;
  let unknownAssociations = 0;
  for (const entry of entries) {
    if (targets.groups.includes(entry.GroupId)) matchedReferences++;
    else unknownAssociations++;
  }
  return { matchedReferences, unknownAssociations };
}

const emptyCounts = () => ({ matchedReferences: 0, missingBindings: 0, malformedBindings: 0, explicitNoVpc: 0, resolvedViaParent: 0 });

function networkPending(row) {
  const pending = row.PendingModifiedValues;
  const keys = Object.keys(row).filter(key => /^pending/i.test(key) && /network|vpc|subnet|security.?group/i.test(key));
  if (record(pending)) {
    keys.push(...Object.keys(pending).filter(key => key !== 'DBSubnetGroupName' && /network|vpc|subnet|security.?group/i.test(key)));
  }
  return { any: keys.length > 0 || supplied(pending?.DBSubnetGroupName), unknown: keys.length > 0 };
}

function parseDatabase(row, kind, targets, manifest, counts) {
  const cluster = kind === 'cluster';
  const malformedStart = counts.malformedBindings;
  const missingStart = counts.missingBindings;
  const matchedStart = counts.matchedReferences;
  const id = cluster ? row.DBClusterIdentifier : row.DBInstanceIdentifier;
  const arn = cluster ? row.DBClusterArn : row.DBInstanceArn;
  const parentId = cluster ? undefined : row.DBClusterIdentifier;
  const rawSubnet = row.DBSubnetGroup;
  const subnet = cluster ? rawSubnet : rawSubnet?.DBSubnetGroupName;
  const security = row.VpcSecurityGroups;
  const parameters = cluster ? row.DBClusterParameterGroup : row.DBParameterGroups;
  const prefix = `arn:aws:rds:${manifest.region}:${manifest.account}:${cluster ? 'cluster' : 'db'}:`;
  if (!name(id) || arn !== prefix + id || (supplied(parentId) && !name(parentId))) counts.malformedBindings++;
  if (supplied(rawSubnet) && !name(subnet)) counts.malformedBindings++;
  if (subnet === targets.subnetGroup) counts.matchedReferences++;
  if (supplied(security)) {
    if (!records(security)) counts.malformedBindings++;
    else for (const group of security) {
      if (!groupId(group.VpcSecurityGroupId)) counts.malformedBindings++;
      if (targets.groups.includes(group.VpcSecurityGroupId)) counts.matchedReferences++;
    }
  }
  if (cluster) {
    if (supplied(parameters) && !parameterGroupName(parameters)) counts.malformedBindings++;
    if (parameters === targets.parameterGroup) counts.matchedReferences++;
  } else if (!records(parameters)) {
    if (supplied(parameters)) counts.malformedBindings++;
    else counts.missingBindings++;
  } else for (const group of parameters) {
    if (!parameterGroupName(group.DBParameterGroupName)) counts.malformedBindings++;
    if (group.DBParameterGroupName === targets.parameterGroup) counts.matchedReferences++;
  }
  const pending = row.PendingModifiedValues;
  if (supplied(pending) && !record(pending)) counts.malformedBindings++;
  const pendingSubnet = pending?.DBSubnetGroupName;
  if (supplied(pendingSubnet) && !name(pendingSubnet)) counts.malformedBindings++;
  if (pendingSubnet === targets.subnetGroup) counts.matchedReferences++;
  if (cluster && supplied(row.VPCNetworkingEnabled) && typeof row.VPCNetworkingEnabled !== 'boolean') counts.malformedBindings++;
  const pendingNetwork = networkPending(row);
  if (pendingNetwork.unknown) counts.malformedBindings++;
  const noVpc = cluster && row.Engine === 'aurora-postgresql' && row.VPCNetworkingEnabled === false &&
    ['available', 'stopped'].includes(row.Status) && !supplied(rawSubnet) && (!supplied(security) || security.length === 0) && !pendingNetwork.any;
  if (cluster && row.VPCNetworkingEnabled === false && !noVpc) counts.malformedBindings++;
  if (noVpc) counts.explicitNoVpc++;
  if (cluster && !name(subnet) && !noVpc) counts.missingBindings++;
  if ((cluster || !name(parentId)) && !noVpc && !supplied(security)) counts.missingBindings++;
  const valid = counts.malformedBindings === malformedStart && counts.missingBindings === missingStart &&
    counts.matchedReferences === matchedStart;
  return { id, engine: row.Engine, subnet, parentId, security, noVpc, pendingNetwork: pendingNetwork.any, valid, members: row.DBClusterMembers };
}

function addDatabase(map, entry, counts) {
  if (map.has(entry.id)) {
    counts.malformedBindings++;
    map.set(entry.id, null);
  } else map.set(entry.id, entry);
}

function databaseResults(instanceRows, clusterRows, targets, manifest) {
  const clusters = new Map();
  const instances = new Map();
  const instance = emptyCounts();
  const cluster = emptyCounts();
  for (const row of clusterRows ?? []) addDatabase(clusters, parseDatabase(row, 'cluster', targets, manifest, cluster), cluster);
  for (const row of instanceRows ?? []) addDatabase(instances, parseDatabase(row, 'db', targets, manifest, instance), instance);
  for (const row of instances.values()) {
    if (!row) continue;
    const parent = clusters.get(row.parentId);
    if (name(row.subnet)) {
      if (!supplied(row.security)) instance.missingBindings++;
      if (parent?.noVpc || (name(parent?.subnet) && parent.subnet !== row.subnet)) instance.malformedBindings++;
      continue;
    }
    if (parent?.valid && row.valid && name(row.engine) && parent.engine === row.engine && records(parent.members) &&
        parent.members.filter(member => member.DBInstanceIdentifier === row.id).length === 1 &&
        parent.members.every(member => name(member.DBInstanceIdentifier)) &&
        new Set(parent.members.map(member => member.DBInstanceIdentifier)).size === parent.members.length &&
        ((name(parent.subnet) && supplied(row.security)) ||
          (parent.noVpc && (!supplied(row.security) || row.security.length === 0) && !row.pendingNetwork))) {
      instance.resolvedViaParent++;
    } else instance.missingBindings++;
  }
  return { instance, cluster };
}

function proof(id, facts, code) {
  return { id, status: code ? 'BLOCKED' : 'CONFIRMED', ...(code ? { code } : {}), ...facts };
}

function localError(error) {
  return /^T42_RETENTION_RECOVERY_[A-Z_]+$/.test(error?.message) ? error.message : 'T42_RETENTION_RECOVERY_UNKNOWN';
}

/** Verify complete approved pages and report only exact-match and missing/malformed counts. */
export function fuseFirstOpenSharedTrialRetentionRecoveryReadback({ manifest, phase, reads }) {
  const selected = requests(manifest, phase);
  need(record(reads) && Object.keys(reads).every(id => selected.some(request => request.id === id)), 'SCOPE');
  const targets = retained(manifest);
  const results = {};
  const database = {};
  for (const request of selected) {
    const { id, action } = request;
    try {
      const read = reads[id];
      need(read, 'MISSING_READ');
      if (read.error) {
        if (read.error.message === 'T42_PROFILE_CLI_PROVIDER_ERROR') {
          const providerCode = /^[A-Za-z0-9_.-]{1,80}$/.test(read.error.awsErrorCode ?? '') ? read.error.awsErrorCode : undefined;
          results[id] = proof(id, providerCode ? { providerCode } : {}, 'T42_RETENTION_RECOVERY_PROVIDER_ERROR');
        } else results[id] = proof(id, {}, localError(read.error));
      } else if (action === 'SimulatePrincipalPolicy') {
        results[id] = proof(id, permission(request, read.pages));
      } else {
        const { entries, continuation } = pageChain({ manifest, request, pages: read.pages });
        need(continuation === null, 'MISSING_PAGE');
        if (action === 'DescribeSecurityGroupVpcAssociations') {
          const counts = associationResults(entries, targets);
          const code = counts.unknownAssociations ? 'T42_RETENTION_RECOVERY_ASSOCIATION_SCOPE' :
            counts.matchedReferences ? 'T42_RETENTION_RECOVERY_DEPENDENCY_PRESENT' : undefined;
          results[id] = proof(id, { ...counts, pages: read.pages.length }, code);
        } else database[action] = { id, entries, pages: read.pages.length };
      }
    } catch (error) {
      results[id] = proof(id, {}, localError(error));
    }
  }
  const instances = database.DescribeDBInstances;
  const clusters = database.DescribeDBClusters;
  const { instance, cluster } = databaseResults(instances?.entries, clusters?.entries, targets, manifest);
  for (const [result, counts] of [[instances, instance], [clusters, cluster]]) {
    if (!result) continue;
    const code = counts.matchedReferences ? 'T42_RETENTION_RECOVERY_DEPENDENCY_PRESENT' :
      counts.malformedBindings || counts.missingBindings ? 'T42_RETENTION_RECOVERY_DATABASE_INVENTORY_SHAPE' : undefined;
    results[result.id] = proof(result.id, { ...counts, pages: result.pages }, code);
  }
  return results;
}
