import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { projectFirstOpenSharedTrialPreflightResult } from './first-open-shared-trial-preflight-results.mjs';
import { isFirstOpenRdsOnlyFreshSourceCheckpoint } from './first-open-rds-only-fresh-source-checkpoint.mjs';

export const firstOpenRdsOnlyReadinessRefreshKeys = Object.freeze([
  'vpcPrimaryCidr', 'subnets', 'routeTables', 'enableDnsSupport', 'enableDnsHostnames', 'sourceNacl',
  'rdsStorageKey', 'rdsStorageKeyPolicy', 'rdsStorageKeySimulation', 'orderable', 'AWSServiceRoleForRDS',
]);

const readinessSha256 = 'aaa35dab403aaaa8b00d326fa373aae4b5baff0acfd302508a4e3483da1adc54';
const projectorReviewSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const freshScopeSha256 = 'fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11';
const prerequisites = Object.freeze({
  vpcPrimaryCidr: ['identity'], subnets: ['identity', 'vpcPrimaryCidr'], routeTables: ['identity', 'subnets'],
  enableDnsSupport: ['identity', 'vpcPrimaryCidr'], enableDnsHostnames: ['identity', 'vpcPrimaryCidr'], sourceNacl: ['identity', 'subnets'],
  rdsStorageKey: ['identity'], rdsStorageKeyPolicy: ['identity', 'rdsStorageKey'],
  rdsStorageKeySimulation: ['identity', 'rdsStorageKey', 'pre-start-stack'], orderable: ['identity'], AWSServiceRoleForRDS: ['identity'],
});
const issuedReceipts = new WeakMap();
const cursorFields = ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'NextRecordName', 'NextRecordType',
  'ContinuationToken', 'NextContinuationToken'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const hashJson = value => hash(JSON.stringify(value));
const iso = value => new Date(value).toISOString();
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function need(condition, code) {
  if (!condition) throw Error('T42_RDS_ONLY_READINESS_REFRESH_' + code);
}

function historical(readinessBytes) {
  need(readinessBytes instanceof Uint8Array && hash(readinessBytes) === readinessSha256, 'HISTORICAL_SELECTORS');
  return JSON.parse(Buffer.from(readinessBytes).toString('utf8'));
}

function selectorRows(readiness) {
  return firstOpenRdsOnlyReadinessRefreshKeys.map(key => {
    const matches = readiness.readinessRequests.filter(row => row.key === key);
    need(matches.length === 1 && matches[0].max === 1, 'SELECTOR_COUNT');
    const { service, action, parameters, max } = matches[0];
    return { key, service, action, parameters, max };
  });
}

/** Reuse the legacy selectors as new request definitions without reusing any old authorization or observations. */
export function loadFirstOpenRdsOnlyReadinessRefreshSelectors({ readinessBytes } = {}) {
  return selectorRows(historical(readinessBytes));
}

export const isFirstOpenRdsOnlyReadinessRefreshReceipt = (receipt, scope) => record(scope) && issuedReceipts.get(receipt) === scope;

/** Restore the already accepted projection in this exact active slot. This performs no provider reads. */
export function restoreFirstOpenRdsOnlyReadinessRefreshReceipt(safeCheckpoint, scope) {
  need(isFirstOpenRdsOnlyFreshSourceCheckpoint(safeCheckpoint, scope) && scope?.scopeSha256 === freshScopeSha256, 'CHECKPOINT_CONTEXT');
  const receipt = safeCheckpoint.readiness;
  const { readbackSha256, ...proof } = receipt ?? {};
  const { openedAt, sourceReadyBy } = scope.window;
  const began = Date.parse(proof.startedAtUtc);
  const observed = Date.parse(proof.observedAtUtc);
  const selectors = scope.authorityManifest.directAws.onlyAdd;
  const keys = firstOpenRdsOnlyReadinessRefreshKeys;
  need(digest(readbackSha256) && readbackSha256 === hashJson(proof) && proof.scopeSha256 === scope.scopeSha256 &&
    proof.windowKey === scope.windowKey && proof.state === 'RDS_ONLY_FRESH_READINESS_CONFIRMED' &&
    proof.maximum === keys.length && proof.reads === keys.length && Array.isArray(proof.rows) && proof.rows.length === keys.length &&
    began >= openedAt && observed >= began && observed < sourceReadyBy && selectors.length === keys.length, 'CHECKPOINT_RECEIPT');
  let previous = began;
  for (const [index, row] of proof.rows.entries()) {
    const { readbackSha256: rowHash, ...fields } = row ?? {};
    const when = Date.parse(fields.observedAt);
    need(fields.key === keys[index] && fields.key === selectors[index]?.key && fields.passed === true && fields.reason === null &&
      record(fields.evidence) && when >= previous && when <= observed && digest(fields.providerReadbackSha256) &&
      fields.requestSha256 === hashJson(selectors[index].parameters) && digest(rowHash) && rowHash === hashJson(fields), 'CHECKPOINT_ROW');
    previous = when;
  }
  need(previous === observed, 'CHECKPOINT_OBSERVED');
  issuedReceipts.set(receipt, scope);
  return receipt;
}

function cidrRange(cidr) {
  const [ip, prefix, ...extra] = typeof cidr === 'string' ? cidr.split('/') : [];
  need(extra.length === 0 && isIPv4(ip ?? '') && /^(?:[0-9]|[12][0-9]|3[0-2])$/.test(prefix ?? ''), 'SUBNET_CIDR');
  const start = ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
  const size = 2 ** (32 - Number(prefix));
  need(start % size === 0, 'SUBNET_CIDR');
  return [start, start + size - 1];
}

function subnetEvidence(result, { authorityRequested: identity, candidate }) {
  const rows = result.Subnets;
  need(Array.isArray(rows) && rows.every(row => record(row) && row.VpcId === candidate.vpc && row.OwnerId === identity.account &&
    /^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(row.SubnetId ?? '')) &&
    new Set(rows.map(row => row.SubnetId)).size === rows.length, 'SUBNET_OWNERSHIP');
  const zones = [`${identity.region}a`, `${identity.region}b`];
  const source = rows.find(row => row.SubnetId === candidate.existingCloudShellSubnet);
  const sourceMatches = source?.State === 'available' && source.AvailabilityZone === zones[0] && source.CidrBlock === '172.31.16.0/20' &&
    Number.isSafeInteger(source.AvailableIpAddressCount) && source.AvailableIpAddressCount > 0;
  const availableZones = zones.filter(zone => rows.some(row => row.AvailabilityZone === zone && row.State === 'available'));
  const proposed = candidate.privateSubnetCidrs.map(cidrRange);
  const conflictingPrivateSubnetCount = rows.map(row => cidrRange(row.CidrBlock)).filter(([start, end]) =>
    proposed.some(([proposedStart, proposedEnd]) => start <= proposedEnd && end >= proposedStart)).length;
  const passed = sourceMatches && availableZones.length === zones.length && conflictingPrivateSubnetCount === 0;
  return { passed, reason: passed ? null : 'SOURCE_OR_PRIVATE_CIDR_UNCONFIRMED', evidence: {
    sourceSubnetId: candidate.existingCloudShellSubnet, sourceMatches, availableZones, subnetCount: rows.length, conflictingPrivateSubnetCount,
  } };
}

function strengthenKms(key, result, projection, request) {
  if (!projection.passed) return projection;
  if (key === 'rdsStorageKeyPolicy') {
    const raw = result.Policy;
    const policy = typeof raw === 'string' ? JSON.parse(raw.startsWith('%') ? decodeURIComponent(raw) : raw) : raw;
    const statements = Array.isArray(policy.Statement) ? policy.Statement : [policy.Statement];
    if (statements.some(row => row.Effect === 'Deny')) return { ...projection, passed: false, reason: 'KMS_POLICY_DENY_UNCONFIRMED' };
  }
  if (key === 'rdsStorageKeySimulation') {
    const [expectedArn] = request.parameters.ResourceArns;
    const exact = result.EvaluationResults.every(row => row.ResourceSpecificResults === undefined ||
      (Array.isArray(row.ResourceSpecificResults) && row.ResourceSpecificResults.length <= 1 && row.ResourceSpecificResults.every(resource =>
        resource?.EvalResourceName === expectedArn && resource.EvalResourceDecision === 'allowed' &&
        (resource.MissingContextValues === undefined || Array.isArray(resource.MissingContextValues) && resource.MissingContextValues.length === 0) &&
        resource.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false)));
    if (!exact) return { ...projection, passed: false, reason: 'KMS_SIMULATION_RESOURCE_UNCONFIRMED' };
  }
  return projection;
}

function sameSelector(left, right) {
  return left?.key === right.key && left.service === right.service && left.action === right.action && left.max === right.max &&
    isDeepStrictEqual(left.parameters, right.parameters);
}

function safeObservation(request, result, readiness, prior, expected) {
  if (!record(result) || Object.hasOwn(result, 'awsErrorCode')) return { passed: false, reason: 'PROVIDER_READ_FAILED', evidence: {} };
  if ((result.IsTruncated !== false && result.IsTruncated !== undefined) || cursorFields.some(key => result[key] != null)) {
    return { passed: false, reason: 'FIRST_PAGE_INCOMPLETE', evidence: {} };
  }
  if (result.$metadata !== undefined && (result.$metadata?.httpStatusCode !== 200 || result.$metadata?.attempts !== 1)) {
    return { passed: false, reason: 'PROVIDER_TRANSPORT_UNCONFIRMED', evidence: {} };
  }
  if (request.key === 'subnets') return subnetEvidence(result, readiness);
  const projection = projectFirstOpenSharedTrialPreflightResult({ request, result, prior, expected });
  return strengthenKms(request.key, result, projection, request);
}

/** Supply the fresh projected platform stack from this slot's successful STS/Original preflight, not a stored artifact. */
export async function refreshFirstOpenRdsOnlyReadiness({ scope, readinessBytes, preflightReviewBytes, currentPlatformStack,
  call, now = Date.now, onResult = () => {} } = {}) {
  const readiness = historical(readinessBytes);
  const rows = selectorRows(readiness);
  const platform = currentPlatformStack;
  const { openedAt, sourceReadyBy: deadlineMs } = scope?.window ?? {};
  need(typeof call === 'function' && typeof now === 'function' && typeof onResult === 'function' &&
    scope?.scopeSha256 === freshScopeSha256 && /^\d{8}-\d{4}$/.test(scope.windowKey ?? '') &&
    preflightReviewBytes instanceof Uint8Array && hash(preflightReviewBytes) === projectorReviewSha256 &&
    Number.isSafeInteger(openedAt) && deadlineMs === openedAt + 22 * 60_000, 'CONTEXT');
  const began = now();
  const { authorityRequested: identity, candidate } = readiness;
  const manifest = scope.manifest;
  need(began >= openedAt && began < deadlineMs && manifest?.identity?.account === identity.account &&
    manifest.identity.region === identity.region && manifest.identity.profile === identity.profile &&
    manifest.identity.principalArn === identity.principalArn && manifest.identity.principalUserId === identity.principalUserId &&
    manifest.resources?.stackId === candidate.stackId && manifest.resources.vpc === candidate.vpc &&
    manifest.resources.subnet === candidate.existingCloudShellSubnet &&
    isDeepStrictEqual(manifest.resources.privateSubnetCidrs, candidate.privateSubnetCidrs), 'ROUND_IDENTITY_OR_NETWORK');
  need(platform?.stackId === candidate.stackId && platform.role === 'platform' && platform.roleArn === null &&
    platform.stackStatus === 'UPDATE_COMPLETE' && platform.templateSha256 === candidate.originalTemplateSha256 &&
    record(platform.bindings) && Object.keys(platform.bindings).length === readiness.priorPhysicalState.originalPlatformResourceCount &&
    Date.parse(platform.lastUpdatedAt) <= began, 'FRESH_CALLER_OWNED_PLATFORM');
  const authority = scope.authorityManifest?.directAws;
  const approvedRows = authority?.onlyAdd;
  need(authority?.additionalReadMaximum === rows.length && authority.noRetries === true && authority.noImplicitPages === true &&
    Array.isArray(approvedRows) && approvedRows.length === rows.length && rows.every((row, index) =>
      sameSelector(approvedRows[index], row) && isDeepStrictEqual(approvedRows[index].after, prerequisites[row.key])), 'CURRENT_SELECTORS');

  const prior = {
    identity: { passed: true, observedAt: iso(began), evidence: { match: true, Account: identity.account,
      Arn: identity.principalArn, UserId: identity.principalUserId } },
    platformStack: { passed: true, observedAt: iso(began), evidence: { stackId: platform.stackId, roleArn: platform.roleArn } },
  };
  prior['pre-start-stack'] = prior.platformStack;
  const outcomes = [];
  for (const request of rows) {
    const started = now();
    need(started >= began && started < deadlineMs, 'DEADLINE');
    need(prerequisites[request.key].every(key => prior[key]?.passed === true), 'PRECONDITION_MISSING');
    let result;
    let providerReadbackSha256;
    let projection;
    try {
      result = await call(request.key, request.parameters, { deadlineMs });
    } catch {
      projection = { passed: false, reason: 'PROVIDER_READ_FAILED', evidence: {} };
    }
    const observedAt = now();
    if (observedAt < started || observedAt >= deadlineMs) {
      projection = { passed: false, reason: 'DEADLINE', evidence: {} };
    } else if (projection === undefined) {
      try {
        providerReadbackSha256 = hashJson(result);
        projection = safeObservation(request, result, readiness, prior,
          { reviewBytes: preflightReviewBytes, notBefore: openedAt, observedAt, closesAt: deadlineMs });
      } catch {
        projection = { passed: false, reason: 'PROJECTION_UNCONFIRMED', evidence: {} };
      }
    }
    const { passed, reason, evidence } = projection;
    const facts = { key: request.key, passed, reason, evidence, observedAt: iso(observedAt), requestSha256: hashJson(request.parameters),
      ...(providerReadbackSha256 && { providerReadbackSha256 }) };
    const row = Object.freeze({ ...facts, readbackSha256: hashJson(facts) });
    await onResult(row);
    need(passed, reason);
    outcomes.push(row);
    prior[request.key] = row;
  }
  const receipt = { state: 'RDS_ONLY_FRESH_READINESS_CONFIRMED', scopeSha256: scope.scopeSha256, windowKey: scope.windowKey,
    reads: outcomes.length, maximum: firstOpenRdsOnlyReadinessRefreshKeys.length, startedAtUtc: iso(began),
    observedAtUtc: outcomes.at(-1).observedAt, rows: Object.freeze(outcomes) };
  const sealed = Object.freeze({ ...receipt, readbackSha256: hashJson(receipt) });
  issuedReceipts.set(sealed, scope);
  return sealed;
}
