import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { projectFirstOpenSharedTrialPreflightResult } from '../ops/aws-sandbox/first-open-shared-trial-preflight-results.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const reviewPath = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json', import.meta.url);
const reviewBytes = existsSync(reviewPath) ? readFileSync(reviewPath) : null;
const rows = reviewBytes ? JSON.parse(reviewBytes).preflight : [];
const requests = Object.fromEntries(rows.map(row => [row.key, row]));
const reviewedTest = (name, run) => test(name, { skip: !reviewBytes && 'Pinned local T4.2 approval materials are absent' }, run);
const clock = { notBefore: '2026-11-29T14:40:00Z', observedAt: '2026-11-29T14:45:00Z', closesAt: '2026-11-29T16:50:00Z' };
const vpcId = requests.vpcPrimaryCidr?.parameters.VpcIds[0];
const sourceSubnetId = 'subnet-023b1a81311709ed3';
const operator = {
  Account: '402010193138',
  Arn: 'arn:aws:iam::402010193138:user/techlong-sandbox-dev',
  UserId: 'AIDAV3GNMXTZEO7SHLC2X',
};
const requestResult = (key, response, prior, overrides) => projectFirstOpenSharedTrialPreflightResult({
  request: requests[key], result: response, prior, expected: { ...clock, reviewBytes, ...overrides },
});
const identity = requestResult('identity', operator);
const prior = { identity };
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

function stackResponse(side) {
  const platform = side === 'platform';
  const stackId = requests[`${side}Stack`].parameters.StackName;
  const bindings = platform ? { ControllerLease: 'synthetic-lease-not-for-persistence', HostingExpiresAt: '2026-10-23T20:58:42.592Z' } : {
    AvailabilityZoneA: 'ca-central-1a', AvailabilityZoneB: 'ca-central-1b',
    CertificateArn: requests.certificate.parameters.CertificateArn, ControlTrustStoreArn: requests.trust.parameters.TrustStoreArns[0],
  };
  return { Stacks: [{ StackId: stackId, StackName: stackId.split('/')[1], StackStatus: 'UPDATE_COMPLETE',
    LastUpdatedTime: '2026-11-24T17:19:01.907Z',
    ...(!platform ? { RoleARN: 'arn:aws:iam::402010193138:role/TechlongSandboxFirstAcceptanceCellExecutionRole' } : {}),
    Parameters: Object.entries(bindings).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })),
    Tags: [{ Key: 'Owner', Value: 'synthetic-tag-not-for-persistence' }],
    Outputs: ['VpcId', 'SubnetIds', 'TaskSecurityGroupId'].map(OutputKey => ({ OutputKey, OutputValue: 'synthetic-value' })),
  }] };
}

test('rejects a missing or substituted selector review before projecting a reply', () => {
  for (const unapproved of [null, Buffer.from('{}')]) {
    const denied = projectFirstOpenSharedTrialPreflightResult({ result: operator, expected: { reviewBytes: unapproved } });
    assert.equal(denied.reason, 'SELECTOR_REVIEW_UNCONFIRMED');
    assert.deepEqual(denied.evidence, {});
  }
});

reviewedTest('pins selectors and identity and excludes values from failed replies', () => {
  assert.equal(identity.passed, true);
  const foreign = requestResult('identity', { ...operator, UserId: 'private-foreign-identity' });
  assert.equal(foreign.passed, false);
  assert.doesNotMatch(JSON.stringify(foreign), /private-foreign-identity/);
  const outOfScopeRequest = { ...requests.rdsName, parameters: { DBInstanceIdentifier: 'other-target' } };
  assert.equal(projectFirstOpenSharedTrialPreflightResult({ request: outOfScopeRequest, result: {}, prior }).reason,
    'SELECTOR_OUTSIDE_SCOPE');
  assert.equal(requestResult('albName', { awsErrorCode: 'LoadBalancerNotFound' }).reason, 'DEPENDENCY_NOT_PROVED');
});

reviewedTest('rejects stale observations and refuses a dependency from outside the admitted window', () => {
  assert.equal(requestResult('identity', operator, {}, { observedAt: '2026-11-29T14:39:59Z' }).reason, 'OBSERVATION_OUTSIDE_WINDOW');
  assert.equal(requestResult('albName', { awsErrorCode: 'LoadBalancerNotFound' }, prior,
    { notBefore: '2026-11-29T14:45:30Z', observedAt: '2026-11-29T14:46:00Z' }).reason, 'DEPENDENCY_NOT_PROVED');
  const fromFuture = { identity: { ...identity, observedAt: '2026-11-29T14:46:00Z' } };
  assert.equal(requestResult('albName', { awsErrorCode: 'LoadBalancerNotFound' }, fromFuture).reason, 'DEPENDENCY_NOT_PROVED');
});

reviewedTest('accepts typed exact-name absence and rejects access-denied, an empty page and partial replies', () => {
  assert.equal(requestResult('rdsName', { awsErrorCode: 'DBInstanceNotFound' }, prior).passed, true);
  assert.equal(requestResult('albName', { awsErrorCode: 'LoadBalancerNotFound' }, prior).passed, true);
  const denied = requestResult('rdsName', { awsErrorCode: 'AccessDenied', stderr: 'fixture private diagnostics' }, prior);
  assert.equal(denied.reason, 'PROVIDER_READ_FAILED');
  assert.deepEqual(denied.evidence, { providerCode: 'AccessDenied' });
  assert.doesNotMatch(JSON.stringify(denied), /private diagnostics/);
  assert.deepEqual(requestResult('rdsName', { awsErrorCode: 'fixture private diagnostics' }, prior).evidence, { providerCode: null });
  assert.equal(requestResult('rdsName', { DBInstances: [] }, prior).passed, false);
  const occupied = requestResult('rdsName', { DBInstances: [{ DBInstanceIdentifier: 'techlong-sandbox-control-pg16',
    DBInstanceArn: 'arn:aws:rds:ca-central-1:402010193138:db:techlong-sandbox-control-pg16',
    MasterUsername: 'synthetic-private-field' }] }, prior);
  assert.equal(occupied.reason, 'EXPECTED_ABSENCE_NOT_PROVED');
  assert.doesNotMatch(JSON.stringify(occupied), /synthetic-private-field/);
  assert.equal(requestResult('albName', { LoadBalancers: [], NextMarker: 'private-marker' }, prior).reason, 'FIRST_PAGE_INCOMPLETE');
});

reviewedTest('checks primary CIDR, ownership, association and complete page', () => {
  const base = { Vpcs: [{ VpcId: vpcId, OwnerId: operator.Account, State: 'available', CidrBlock: '172.31.0.0/16',
    CidrBlockAssociationSet: [{ CidrBlock: '172.31.0.0/16', CidrBlockState: { State: 'associated' } }] }] };
  assert.equal(requestResult('vpcPrimaryCidr', base, prior).passed, true);
  const wrong = structuredClone(base);
  wrong.Vpcs[0].CidrBlock = '172.30.0.0/16';
  assert.equal(requestResult('vpcPrimaryCidr', wrong, prior).passed, false);
  assert.equal(requestResult('vpcPrimaryCidr', { ...base, NextToken: 'not-recorded' }, prior).reason, 'FIRST_PAGE_INCOMPLETE');
});

reviewedTest('requires exact Original bytes when requested and distinguishes canonical CLI evidence', () => {
  const cellStack = requestResult('cellStack', stackResponse('cell'), prior);
  assert.equal(cellStack.passed, true);
  const history = { ...prior, cellStack };
  const cell = JSON.parse(read('../ops/deployment-baseline/cell-detach-draft.template.json'));
  const raw = JSON.stringify(canonical(cell));
  const response = { TemplateBody: raw, StagesAvailable: ['Original'] };
  const exact = requestResult('cellOriginal', response, history, { requireRawOriginal: true });
  assert.equal(exact.passed, true);
  assert.equal(exact.evidence.rawMatch, true);
  assert.equal(exact.evidence.logicalResourceCount, 12);
  assert.doesNotMatch(JSON.stringify(exact), /TemplateBody|AWS::EC2/);
  assert.equal(requestResult('cellOriginal', { ...response, TemplateBody: cell }, history).evidence.rawMatch, null);
  assert.equal(requestResult('cellOriginal', { ...response, TemplateBody: cell }, history, { requireRawOriginal: true }).passed, false);
  assert.equal(requestResult('cellOriginal', { ...response, TemplateBody: raw + '\n' }, history).passed, false);
  assert.equal(requestResult('cellOriginal', { ...response, StagesAvailable: ['Processed'] }, history).passed, false);
  assert.equal(requestResult('cellOriginal', { ...response, $metadata: { attempts: 2, httpStatusCode: 200 } }, history).passed, false);
});

reviewedTest('keeps stack values private and catches active change sets', () => {
  const platformStack = requestResult('platformStack', stackResponse('platform'), prior);
  assert.equal(platformStack.passed, true);
  assert.doesNotMatch(JSON.stringify(platformStack), /synthetic-lease|synthetic-tag|synthetic-value/);
  const preceding = { ...prior, platformStack };
  assert.equal(requestResult('platformChanges', { Summaries: [] }, preceding).passed, true);
  const change = { StackId: requests.platformChanges.parameters.StackName, ExecutionStatus: 'AVAILABLE', Status: 'CREATE_COMPLETE' };
  assert.equal(requestResult('platformChanges', { Summaries: [change] }, preceding).passed, false);
  const drift = stackResponse('platform');
  drift.Stacks[0].RoleARN = 'unexpected-role';
  assert.equal(requestResult('platformStack', drift, prior).passed, false);
});

reviewedTest('checks bidirectional first IPv4 NACL rules and certificate coverage to the cutoff', () => {
  const allow = Egress => ({ Egress, RuleNumber: 100, Protocol: '-1', CidrBlock: '0.0.0.0/0', RuleAction: 'allow' });
  const acl = { VpcId: vpcId, NetworkAclId: 'acl-0242cbc5a6e71b9b0', IsDefault: true,
    Associations: [{ SubnetId: sourceSubnetId }], Entries: [allow(false), allow(true)] };
  assert.equal(requestResult('sourceNacl', { NetworkAcls: [acl] }, prior).passed, true);
  acl.Entries.push({ ...allow(true), RuleNumber: 90, RuleAction: 'deny' });
  assert.equal(requestResult('sourceNacl', { NetworkAcls: [acl] }, prior).passed, false);
  const cert = { CertificateArn: requests.certificate.parameters.CertificateArn, Status: 'ISSUED',
    SubjectAlternativeNames: ['*.sandbox.techlong.cloud'], NotBefore: '2026-11-29T03:00:00Z', NotAfter: '2026-11-29T17:00:00Z' };
  assert.equal(requestResult('certificate', { Certificate: cert }, prior).passed, true);
  cert.NotAfter = clock.closesAt;
  assert.equal(requestResult('certificate', { Certificate: cert }, prior).passed, false);
});
