import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { firstOpenSharedTrialProfile } from './first-open-shared-trial-profile-cli.mjs';
import { parseCloudFormationTemplateDocument } from './scripts/cloudformation-template-document.mjs';

const approvedReviewSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const reviewUrl = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json', import.meta.url);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const { accountId, principalArn, principalUserId, region } = firstOpenSharedTrialProfile;
const vpcId = 'vpc-011dab69fff93972b';
const sourceSubnetId = 'subnet-023b1a81311709ed3';
const sourceSubnetCidr = '172.31.16.0/20';
const mainRouteTableId = 'rtb-006fb14f444eec219';
const internetGatewayId = 'igw-0bd95cc8d2c24d5d5';
const sourceNaclId = 'acl-0242cbc5a6e71b9b0';
const primaryCidr = '172.31.0.0/16';
const proposedCidrs = ['172.31.64.0/26', '172.31.64.64/26', '172.31.64.128/27', '172.31.64.160/27'];
const trialZones = [`${region}a`, `${region}b`];
const originalShape = Object.freeze({ platform: { bytes: 7876, resources: 7 }, cell: { bytes: 6835, resources: 12 } });
const confirmedAbsenceCodes = {
  rdsName: new Set(['DBInstanceNotFound', 'DBInstanceNotFoundFault']),
  albName: new Set(['LoadBalancerNotFound', 'LoadBalancerNotFoundException']),
};
const dependencies = {
  platformOriginal: ['platformStack'], platformChanges: ['platformStack'],
  cellOriginal: ['cellStack'], cellChanges: ['cellStack'],
  rdsStorageKeyPolicy: ['rdsStorageKey'], rdsStorageKeySimulation: ['rdsStorageKey', 'platformStack'],
};

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const canonicalJson = value => JSON.stringify(canonical(value));
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clock = value => Number.isSafeInteger(value) ? value
  : typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;

function loadApprovedReview(suppliedBytes) {
  const bytes = suppliedBytes === undefined ? readFileSync(reviewUrl) : suppliedBytes;
  if (!(bytes instanceof Uint8Array) || sha256(bytes) !== approvedReviewSha256) throw Error('PREFLIGHT_REVIEW_UNCONFIRMED');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function receipt(key, passed, reason, evidence = {}, observedAt) {
  return Object.freeze({ key, passed, reason, evidence: Object.freeze(evidence),
    ...(Number.isFinite(observedAt) ? { observedAt: new Date(observedAt).toISOString() } : {}) });
}

function incomplete(result) {
  return result.IsTruncated === true || ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'NextRecordName',
    'NextRecordType', 'ContinuationToken', 'NextContinuationToken'].some(key => Boolean(result[key]));
}

function sameSelector(request, approved) {
  return approved && request.service === approved.service && request.action === approved.action &&
    (request.limit === undefined || request.limit === approved.limit) && isDeepStrictEqual(request.parameters, approved.parameters);
}

function originalEvidence(key, input, result, expected, approvedReview) {
  const side = key === 'platformOriginal' ? 'platform' : 'cell';
  const digest = approvedReview.stackBaseline.originalSha256[side];
  const requiredDigest = expected.originalSha256?.[side] ?? digest;
  const shape = originalShape[side];
  const body = result.TemplateBody;
  const isRaw = typeof body === 'string';
  if (requiredDigest !== digest || input.TemplateStage !== 'Original' ||
      (result.StagesAvailable !== undefined && (!Array.isArray(result.StagesAvailable) ||
        !result.StagesAvailable.includes('Original'))) || (!isRaw && !record(body))) {
    return { passed: false, reason: 'ORIGINAL_STAGE_OR_BODY_UNCONFIRMED' };
  }
  const document = parseCloudFormationTemplateDocument(body);
  const proof = canonicalJson(document);
  const canonicalSha256 = sha256(proof);
  const canonicalBytes = Buffer.byteLength(proof, 'utf8');
  const logicalResourceCount = record(document.Resources) ? Object.keys(document.Resources).length : 0;
  const rawSha256 = isRaw ? sha256(body) : null;
  const rawBytes = isRaw ? Buffer.byteLength(body, 'utf8') : null;
  const rawMatch = isRaw ? rawSha256 === digest && rawBytes === shape.bytes : null;
  const canonicalMatch = canonicalSha256 === digest && canonicalBytes === shape.bytes && logicalResourceCount === shape.resources;
  const passed = canonicalMatch && rawMatch !== false && (!expected.requireRawOriginal || rawMatch === true);
  return { passed, reason: passed ? null : 'ORIGINAL_DIGEST_OR_FIDELITY_MISMATCH', evidence: {
    stackId: input.StackName, stage: 'Original', evidenceKind: isRaw ? 'native-raw-string' : 'canonical-native-object',
    canonicalSha256, canonicalBytes, canonicalMatch, rawSha256, rawBytes, rawMatch, logicalResourceCount,
  } };
}

function vpcEvidence(result) {
  const [vpc] = Array.isArray(result.Vpcs) && result.Vpcs.length === 1 ? result.Vpcs : [];
  const matchingVpc = vpc?.VpcId === vpcId && vpc.OwnerId === accountId;
  const cidrMatches = matchingVpc && vpc.CidrBlock === primaryCidr;
  const associated = matchingVpc && Array.isArray(vpc.CidrBlockAssociationSet) &&
    vpc.CidrBlockAssociationSet.some(row => row.CidrBlock === primaryCidr && row.CidrBlockState?.State === 'associated');
  return { passed: matchingVpc && cidrMatches && associated && vpc.State === 'available', evidence: {
    vpcId: matchingVpc ? vpcId : null, primaryCidr: cidrMatches ? primaryCidr : null, associated: Boolean(associated),
    available: matchingVpc && vpc.State === 'available',
  } };
}

function rowsOf(result, member) {
  const rows = result[member];
  if (!Array.isArray(rows) || !rows.every(record)) throw Error('UNCONFIRMED_RESULT_ROWS');
  return rows;
}

function exactRow(result, member, matches) {
  const rows = rowsOf(result, member);
  if (rows.length !== 1 || !matches(rows[0])) throw Error('UNCONFIRMED_EXACT_RESULT');
  return rows[0];
}

function vpcRows(result, member, idKey) {
  const rows = rowsOf(result, member);
  if (!rows.every(row => row.VpcId === vpcId && typeof row[idKey] === 'string' &&
    (row.OwnerId === undefined || row.OwnerId === accountId)) || new Set(rows.map(row => row[idKey])).size !== rows.length) {
    throw Error('UNCONFIRMED_VPC_ROWS');
  }
  return rows;
}

function stackEvidence(key, result, input, expected) {
  const stack = exactRow(result, 'Stacks', row => row.StackId === input.StackName && row.StackName === input.StackName.split('/')[1]);
  const parameters = rowsOf(stack, 'Parameters');
  const bindings = new Map(parameters.map(row => [row.ParameterKey, row.ParameterValue]));
  if (bindings.size !== parameters.length) throw Error('UNCONFIRMED_STACK_PARAMETERS');
  const cellRole = `arn:aws:iam::${accountId}:role/TechlongSandboxFirstAcceptanceCellExecutionRole`;
  const platform = key === 'platformStack';
  const roleMatches = platform ? stack.RoleARN == null : stack.RoleARN === cellRole;
  const terminalMatches = stack.StackStatus === 'UPDATE_COMPLETE';
  const tags = stack.Tags === undefined ? [] : stack.Tags;
  const validTags = Array.isArray(tags) && tags.every(tag => typeof tag?.Key === 'string' &&
    tag.Key.length > 0 && typeof tag.Value === 'string') && new Set(tags.map(tag => tag.Key)).size === tags.length;
  const lease = bindings.get('ControllerLease');
  const validParameters = platform ? typeof lease === 'string' && lease.length > 0 &&
    Number.isFinite(clock(bindings.get('HostingExpiresAt'))) && parameters.length === 2 :
    bindings.get('AvailabilityZoneA') === trialZones[0] && bindings.get('AvailabilityZoneB') === trialZones[1] &&
    bindings.get('CertificateArn') === expected.certificateArn && bindings.get('ControlTrustStoreArn') === expected.trustStoreArn &&
    ['VpcId', 'SubnetIds', 'TaskSecurityGroupId'].every(key => stack.Outputs?.some(output => output.OutputKey === key && !output.ExportName));
  const observedAt = clock(expected.observedAt);
  const updatedAt = clock(stack.LastUpdatedTime);
  const updateTimeMatches = Number.isFinite(updatedAt) && (!Number.isFinite(observedAt) || updatedAt <= observedAt);
  const tagSnapshot = validTags ? Object.fromEntries(tags.map(tag => [tag.Key, tag.Value])) : null;
  return { passed: roleMatches && terminalMatches && updateTimeMatches && validTags && validParameters, evidence: {
    stackId: stack.StackId, roleMatches, terminalMatches, lastUpdatedAt: updateTimeMatches ? new Date(updatedAt).toISOString() : null,
    parametersMatch: validParameters,
    tagCount: validTags ? tags.length : null, tagsSha256: tagSnapshot ? sha256(canonicalJson(tagSnapshot)) : null,
  } };
}

function changeSetEvidence(result, input) {
  const rows = rowsOf(result, 'Summaries');
  if (!rows.every(row => row.StackId === input.StackName && typeof row.Status === 'string' &&
      typeof row.ExecutionStatus === 'string')) throw Error('UNCONFIRMED_CHANGE_SET_SCOPE');
  const pending = rows.filter(row => !['FAILED', 'DELETE_COMPLETE'].includes(row.Status) &&
    !['EXECUTE_COMPLETE', 'OBSOLETE'].includes(row.ExecutionStatus));
  return { passed: pending.length === 0, evidence: { observedCount: rows.length, pendingCount: pending.length } };
}

function cidrRange(cidr) {
  const [ip, prefix, ...extra] = typeof cidr === 'string' ? cidr.split('/') : [];
  if (extra.length || !isIPv4(ip ?? '') || !/^(?:[0-9]|[12][0-9]|3[0-2])$/.test(prefix ?? '')) throw Error('UNCONFIRMED_IPV4_CIDR');
  const start = ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
  const size = 2 ** (32 - Number(prefix));
  if (start % size) throw Error('UNCONFIRMED_IPV4_CIDR');
  return { start, stop: start + size - 1 };
}

function subnetEvidence(result) {
  const subnets = vpcRows(result, 'Subnets', 'SubnetId');
  const source = subnets.find(row => row.SubnetId === sourceSubnetId);
  const sourceMatches = source?.CidrBlock === sourceSubnetCidr && source.AvailabilityZone === trialZones[0] &&
    source.State === 'available';
  const availableZones = trialZones.filter(zone => subnets.some(row => row.AvailabilityZone === zone && row.State === 'available'));
  const proposed = proposedCidrs.map(cidrRange);
  const existing = subnets.map(row => cidrRange(row.CidrBlock));
  const conflictingSubnetCount = existing.filter(range => proposed.some(candidate =>
    range.start <= candidate.stop && candidate.start <= range.stop)).length;
  return { passed: sourceMatches && availableZones.length === trialZones.length && conflictingSubnetCount === 0,
    evidence: { sourceSubnetId, sourceMatches, availableZones, conflictingSubnetCount } };
}

function routeEvidence(result) {
  const tables = vpcRows(result, 'RouteTables', 'RouteTableId');
  const mainTables = tables.filter(table => table.Associations?.some(row => row.Main === true && row.AssociationState?.State === 'associated'));
  const [mainTable] = mainTables;
  const mainMatches = mainTables.length === 1 && mainTable.RouteTableId === mainRouteTableId;
  const sourceTables = tables.filter(table => table.Associations?.some(row => row.SubnetId === sourceSubnetId));
  const sourceUsesMain = sourceTables.length === 0 || (sourceTables.length === 1 && sourceTables[0] === mainTable);
  const mainHasInternetRoute = mainTable?.Routes?.some(route => route.DestinationCidrBlock === '0.0.0.0/0' &&
    route.GatewayId === internetGatewayId && route.State === 'active') === true;
  const sourceHasLocalRoute = mainTable?.Routes?.some(route => route.DestinationCidrBlock === primaryCidr &&
    route.GatewayId === 'local' && route.State === 'active') === true;
  return { passed: mainMatches && sourceUsesMain && mainHasInternetRoute && sourceHasLocalRoute,
    evidence: { mainMatches, sourceUsesMain, mainHasInternetRoute, sourceHasLocalRoute } };
}

function aclEvidence(result) {
  const matching = vpcRows(result, 'NetworkAcls', 'NetworkAclId').filter(row =>
    row.Associations?.some(association => association.SubnetId === sourceSubnetId));
  if (matching.length !== 1) throw Error('UNCONFIRMED_SOURCE_ACL');
  const [acl] = matching;
  const rules = rowsOf(acl, 'Entries');
  const firstIpv4RuleAllows = egress => {
    const entries = rules.filter(row => row.Egress === egress && typeof row.CidrBlock === 'string');
    if (!entries.every(row => Number.isSafeInteger(row.RuleNumber))) return false;
    const [first, next] = entries.sort((a, b) => a.RuleNumber - b.RuleNumber);
    return first?.RuleNumber !== next?.RuleNumber && first?.Protocol === '-1' &&
      first?.CidrBlock === '0.0.0.0/0' && first?.RuleAction === 'allow';
  };
  const ingressAllowed = firstIpv4RuleAllows(false);
  const egressAllowed = firstIpv4RuleAllows(true);
  const defaultMatches = acl.IsDefault === true && acl.NetworkAclId === sourceNaclId;
  return { passed: defaultMatches && ingressAllowed && egressAllowed,
    evidence: { sourceSubnetId, defaultMatches, ingressAllowed, egressAllowed } };
}

function certificateEvidence(result, input, expected) {
  const certificate = result.Certificate;
  if (certificate?.CertificateArn !== input.CertificateArn) throw Error('UNCONFIRMED_CERTIFICATE_SCOPE');
  const notBefore = clock(certificate.NotBefore);
  const notAfter = clock(certificate.NotAfter);
  const observedAt = clock(expected.observedAt);
  const requiredThrough = clock(expected.closesAt ?? expected.observedAt);
  const coversWindow = Number.isFinite(observedAt) && Number.isFinite(requiredThrough) && notBefore <= observedAt && notAfter > requiredThrough;
  const wildcardCovered = Array.isArray(certificate.SubjectAlternativeNames) &&
    certificate.SubjectAlternativeNames.includes('*.sandbox.techlong.cloud');
  return { passed: certificate.Status === 'ISSUED' && wildcardCovered && coversWindow, evidence: {
    certificateArn: input.CertificateArn, issued: certificate.Status === 'ISSUED', wildcardCovered, coversWindow,
    notAfter: Number.isFinite(notAfter) ? new Date(notAfter).toISOString() : null,
  } };
}

function keyEvidence(result, input) {
  const key = result.KeyMetadata;
  if (key?.Arn !== input.KeyId || key.KeyId !== input.KeyId.split('/')[1] || key.AWSAccountId !== accountId) {
    throw Error('UNCONFIRMED_KMS_KEY_SCOPE');
  }
  const awsManaged = key.KeyManager === 'AWS';
  const symmetricEncryption = key.KeyUsage === 'ENCRYPT_DECRYPT' && (key.KeySpec ?? key.CustomerMasterKeySpec) === 'SYMMETRIC_DEFAULT';
  const enabled = key.Enabled === true && key.KeyState === 'Enabled';
  return { passed: awsManaged && symmetricEncryption && enabled,
    evidence: { arn: input.KeyId, awsManaged, symmetricEncryption, enabled } };
}

function keyPolicyEvidence(result, input) {
  if (result.PolicyName !== undefined && result.PolicyName !== input.PolicyName) throw Error('UNCONFIRMED_KMS_POLICY_SCOPE');
  const raw = result.Policy;
  let policy = raw;
  if (typeof raw === 'string' && Buffer.byteLength(raw) <= 262_144) {
    policy = JSON.parse(raw.startsWith('%') ? decodeURIComponent(raw) : raw);
  }
  if (!record(policy)) throw Error('UNCONFIRMED_KMS_POLICY');
  const statements = Array.isArray(policy.Statement) ? policy.Statement : [policy.Statement];
  if (statements.length === 0 || statements.length > 256 ||
      !statements.every(row => record(row) && ['Allow', 'Deny'].includes(row.Effect))) throw Error('UNCONFIRMED_KMS_POLICY');
  const oneValue = (actual, expected) => (Array.isArray(actual) ? actual.length === 1 && actual[0] === expected : actual === expected);
  const list = value => Array.isArray(value) ? value : [value];
  const callers = ['*', accountId, `arn:aws:iam::${accountId}:root`, principalArn];
  const matches = statements.filter(row => row.Effect === 'Allow' &&
    list(row.Principal === '*' ? '*' : row.Principal?.AWS).some(value => callers.includes(value)) &&
    list(row.Resource).some(value => value === '*' || value === input.KeyId) &&
    oneValue(row.Condition?.StringEquals?.['kms:ViaService'], `rds.${region}.amazonaws.com`) &&
    oneValue(row.Condition?.StringEquals?.['kms:CallerAccount'], accountId));
  const allowsRequiredActions = ['kms:describekey', 'kms:creategrant'].every(action => matches.some(row =>
    list(row.Action).some(value => typeof value === 'string' && ['*', 'kms:*', action].includes(value.toLowerCase()))));
  return { passed: allowsRequiredActions, evidence: { policyName: input.PolicyName, policySha256: sha256(canonicalJson(policy)),
    statementCount: statements.length, rdsServiceAndAccountAllowCount: matches.length } };
}

function keySimulationEvidence(result, input) {
  const rows = rowsOf(result, 'EvaluationResults');
  if (rows.length !== input.ActionNames.length) throw Error('INCOMPLETE_KMS_SIMULATION');
  const expectedActions = new Map(input.ActionNames.map(action => [action.toLowerCase(), action]));
  const decisions = rows.map(row => {
    const normalized = typeof row.EvalActionName === 'string' ? row.EvalActionName.toLowerCase() : '';
    const action = expectedActions.get(normalized);
    if (!action || row.EvalResourceName !== input.ResourceArns[0] ||
        !['allowed', 'explicitDeny', 'implicitDeny'].includes(row.EvalDecision) ||
        (row.MissingContextValues !== undefined && !Array.isArray(row.MissingContextValues))) throw Error('UNCONFIRMED_KMS_SIMULATION');
    expectedActions.delete(normalized);
    const missingContextCount = row.MissingContextValues?.length ?? 0;
    const allowed = row.EvalDecision === 'allowed' && missingContextCount === 0 &&
      row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false &&
      row.OrganizationsDecisionDetail?.AllowedByOrganizations !== false;
    return { action, decision: row.EvalDecision, missingContextCount, allowed };
  });
  return { passed: decisions.every(row => row.allowed), evidence: { decisions } };
}

function validateResult(key, result, input, expected, approvedReview) {
  switch (key) {
    case 'identity': {
      const matched = result.Account === accountId && result.Arn === principalArn && result.UserId === principalUserId;
      return { passed: matched, evidence: matched ? { Account: accountId, Arn: principalArn, UserId: principalUserId, match: true } : {} };
    }
    case 'platformStack': case 'cellStack': {
      const certificateArn = approvedReview.preflight.find(row => row.key === 'certificate').parameters.CertificateArn;
      const [trustStoreArn] = approvedReview.preflight.find(row => row.key === 'trust').parameters.TrustStoreArns;
      return stackEvidence(key, result, input, { ...expected, certificateArn, trustStoreArn });
    }
    case 'platformOriginal': case 'cellOriginal': return originalEvidence(key, input, result, expected, approvedReview);
    case 'platformChanges': case 'cellChanges': return changeSetEvidence(result, input);
    case 'vpcPrimaryCidr': return vpcEvidence(result);
    case 'subnets': return subnetEvidence(result);
    case 'gateways': {
      const gateways = vpcRows(result, 'VpcEndpoints', 'VpcEndpointId');
      return { passed: gateways.length === 0, evidence: { existingGatewayCount: gateways.length } };
    }
    case 'internetGateway': {
      const gateway = exactRow(result, 'InternetGateways', row => row.InternetGatewayId === internetGatewayId && row.OwnerId === accountId);
      const attached = rowsOf(gateway, 'Attachments').some(row => row.VpcId === vpcId && ['available', 'attached'].includes(row.State));
      return { passed: attached, evidence: { gatewayId: internetGatewayId, attached } };
    }
    case 'routeTables': return routeEvidence(result);
    case 'enableDnsSupport': case 'enableDnsHostnames': {
      const attribute = key[0].toUpperCase() + key.slice(1);
      const confirmed = result.VpcId === vpcId && result[attribute]?.Value === true;
      return { passed: confirmed, evidence: { enabled: confirmed } };
    }
    case 'sourceNacl': return aclEvidence(result);
    case 'cloudShellGroupName': {
      const groups = vpcRows(result, 'SecurityGroups', 'GroupId');
      const name = input.Filters.find(row => row.Name === 'group-name').Values[0];
      if (!groups.every(row => row.GroupName === name)) throw Error('UNCONFIRMED_SECURITY_GROUP_SCOPE');
      return { passed: groups.length === 0, evidence: { name, absent: groups.length === 0, matchingCount: groups.length } };
    }
    case 'certificate': return certificateEvidence(result, input, expected);
    case 'trust': {
      const [trustStoreArn] = input.TrustStoreArns;
      const trust = exactRow(result, 'TrustStores', row => row.TrustStoreArn === trustStoreArn);
      const active = trust.Status === 'ACTIVE';
      const usableCaCount = Number.isSafeInteger(trust.NumberOfCaCertificates) ? trust.NumberOfCaCertificates : null;
      return { passed: active && usableCaCount > 0, evidence: { trustStoreArn, active, usableCaCount } };
    }
    case 'rdsName': case 'albName': return { passed: false, reason: 'EXPECTED_ABSENCE_NOT_PROVED' };
    case 'rdsStorageKey': return keyEvidence(result, input);
    case 'rdsStorageKeyPolicy': return keyPolicyEvidence(result, input);
    case 'rdsStorageKeySimulation': return keySimulationEvidence(result, input);
    case 'orderable': {
      const options = rowsOf(result, 'OrderableDBInstanceOptions');
      if (!options.every(row => row.Engine === input.Engine && row.EngineVersion === input.EngineVersion &&
          row.DBInstanceClass === input.DBInstanceClass && row.Vpc === true)) throw Error('UNCONFIRMED_RDS_OPTION_SCOPE');
      const usable = options.some(row => row.StorageType === 'gp3' && row.SupportsStorageEncryption === true &&
        Number.isInteger(row.MinStorageSize) && Number.isInteger(row.MaxStorageSize) && row.MinStorageSize <= 20 &&
        row.MaxStorageSize >= 20 && Array.isArray(row.AvailabilityZones) && trialZones.every(zone =>
          row.AvailabilityZones.some(entry => entry.Name === zone)));
      return { passed: usable, evidence: { encryptedGp3AvailableInBothZones: usable } };
    }
    case 'AWSServiceRoleForRDS': case 'AWSServiceRoleForElasticLoadBalancing': {
      const service = key === 'AWSServiceRoleForRDS' ? 'rds.amazonaws.com' : 'elasticloadbalancing.amazonaws.com';
      const path = `/aws-service-role/${service}/`;
      const arn = `arn:aws:iam::${accountId}:role${path}${input.RoleName}`;
      const present = result.Role?.Arn === arn && result.Role.RoleName === input.RoleName && result.Role.Path === path;
      return { passed: present, evidence: { arn, present } };
    }
    default: return { passed: false, reason: 'SELECTOR_OUTSIDE_SCOPE' };
  }
}

/** Validate one fixed T4.2 provider result. Only the returned projection is suitable for a durable receipt. */
export function projectFirstOpenSharedTrialPreflightResult({ request, result, prior = {}, expected = {} } = {}) {
  let approvedReview;
  try { approvedReview = loadApprovedReview(expected.reviewBytes); }
  catch { return receipt(null, false, 'SELECTOR_REVIEW_UNCONFIRMED'); }
  const approved = approvedReview.preflight.find(row => row.key === request?.key);
  const key = approved?.key ?? null;
  const observedAt = clock(expected.observedAt);
  const notBefore = clock(expected.notBefore);
  const closesAt = clock(expected.closesAt);
  const outcome = (passed, reason, evidence) => receipt(key, passed, reason, evidence, observedAt);
  if (!sameSelector(request, approved)) return outcome(false, 'SELECTOR_OUTSIDE_SCOPE');
  if ((expected.notBefore !== undefined && (!Number.isFinite(notBefore) || !(observedAt >= notBefore))) ||
      (expected.closesAt !== undefined && (!Number.isFinite(closesAt) || !(observedAt < closesAt)))) {
    return outcome(false, 'OBSERVATION_OUTSIDE_WINDOW');
  }
  const previous = Object.fromEntries(Object.entries(prior).filter(([, row]) => row?.passed === true &&
    (expected.notBefore === undefined || clock(row.observedAt) >= notBefore) &&
    (!Number.isFinite(observedAt) || clock(row.observedAt) <= observedAt)).map(([name, row]) => [name, row.evidence]));
  const identity = previous.identity;
  const identityMatches = identity?.match === true && identity.Account === accountId &&
    identity.Arn === principalArn && identity.UserId === principalUserId;
  if ((key !== 'identity' && !identityMatches) || (dependencies[key] ?? []).some(name => !previous[name])) {
    return outcome(false, 'DEPENDENCY_NOT_PROVED');
  }
  if (!record(result)) return outcome(false, 'MALFORMED_PROVIDER_RESPONSE');
  if (Object.hasOwn(result, 'awsErrorCode')) {
    const providerCode = typeof result.awsErrorCode === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(result.awsErrorCode)
      ? result.awsErrorCode : null;
    if (!confirmedAbsenceCodes[key]?.has(providerCode)) return outcome(false, 'PROVIDER_READ_FAILED', { providerCode });
    const name = key === 'rdsName' ? approved.parameters.DBInstanceIdentifier : approved.parameters.Names[0];
    return outcome(true, null, { exists: false, name, providerCode });
  }
  if (incomplete(result)) return outcome(false, 'FIRST_PAGE_INCOMPLETE');
  if (result.$metadata !== undefined && (result.$metadata?.httpStatusCode !== 200 || result.$metadata?.attempts !== 1)) {
    return outcome(false, 'PROVIDER_TRANSPORT_UNCONFIRMED');
  }
  try {
    const validation = validateResult(key, result, approved.parameters, expected, approvedReview);
    const passed = validation.passed === true;
    return outcome(passed, passed ? null : validation.reason ?? 'PRECONDITION_NOT_MET', validation.evidence);
  } catch {
    return outcome(false, 'RESPONSE_PROJECTION_UNCONFIRMED');
  }
}
