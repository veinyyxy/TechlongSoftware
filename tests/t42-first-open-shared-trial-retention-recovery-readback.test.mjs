import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  fuseFirstOpenSharedTrialRetentionRecoveryReadback as fuse,
  getFirstOpenSharedTrialRetentionRecoveryContinuation as continuation,
} from '../ops/aws-sandbox/first-open-shared-trial-retention-recovery-readback.mjs';

const manifest = JSON.parse(readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-recovery.pending.json', import.meta.url), 'utf8'));
const finalManifest = JSON.parse(readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.pending.json', import.meta.url), 'utf8'));
const { blockedReads, permissionReads, onlyConditionalPagesOnAfterArm } = manifest.requestAdditions;
const [association, instances, clusters] = blockedReads;
const prefix = `arn:aws:rds:${manifest.region}:${manifest.account}:`;
const targetSecurity = manifest.inheritedPending.sameTemplatesAndPhysicalIds.find(row => row.type === 'AWS::EC2::SecurityGroup').physicalId;
const targetSubnet = manifest.inheritedPending.sameTemplatesAndPhysicalIds.find(row => row.type === 'AWS::RDS::DBSubnetGroup').physicalId;
const targetParameter = manifest.inheritedPending.sameTemplatesAndPhysicalIds.find(row => row.type === 'AWS::RDS::DBParameterGroup').physicalId;
const secretCursor = 'sandbox-ephemeral-opaque-cursor';
const express = () => ({
  DBClusterIdentifier: 'unrelated-express-cluster', DBClusterArn: prefix + 'cluster:unrelated-express-cluster',
  Engine: 'aurora-postgresql', Status: 'available', VPCNetworkingEnabled: false,
  DBClusterMembers: [{ DBInstanceIdentifier: 'unrelated-express-owner' }],
  VpcSecurityGroups: [],
});
const expressMember = () => ({
  DBInstanceIdentifier: 'unrelated-express-owner', DBInstanceArn: prefix + 'db:unrelated-express-owner',
  DBClusterIdentifier: 'unrelated-express-cluster', Engine: 'aurora-postgresql',
  DBParameterGroups: [{ DBParameterGroupName: 'default.aurora-postgresql17' }],
});
const vpcCluster = () => ({
  DBClusterIdentifier: 'unrelated-vpc-cluster', DBClusterArn: prefix + 'cluster:unrelated-vpc-cluster',
  Engine: 'aurora-postgresql', DBSubnetGroup: 'unrelated-subnet-group',
  DBClusterMembers: [{ DBInstanceIdentifier: 'unrelated-vpc-member' }],
  VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-0123456789abcdef1' }],
});
const vpcMember = () => ({
  DBInstanceIdentifier: 'unrelated-vpc-member', DBInstanceArn: prefix + 'db:unrelated-vpc-member',
  DBClusterIdentifier: 'unrelated-vpc-cluster', Engine: 'aurora-postgresql',
  VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-0123456789abcdef1' }], DBParameterGroups: [],
});
const pick = (request, response) => ({ pages: [{ input: structuredClone(request.input), response }] });
const permission = request => ({ EvaluationResults: request.expected[0].resources.map(EvalResourceName => ({
  EvalResourceName, EvalActionName: request.expected[0].action.toLowerCase(), EvalDecision: 'allowed', MissingContextValues: [],
})), IsTruncated: false });

function fixtures({ vpcAssociations = [], dbInstances = [], dbClusters = [], phase = 'preflight' } = {}) {
  const [sg, db, pool] = phase === 'afterArm' ? onlyConditionalPagesOnAfterArm : blockedReads;
  return {
    [sg.id]: pick(sg, { SecurityGroupVpcAssociations: vpcAssociations }),
    [db.id]: pick(db, { DBInstances: dbInstances }),
    [pool.id]: pick(pool, { DBClusters: dbClusters }),
    ...Object.fromEntries((phase === 'afterArm' ? [] : permissionReads).map(request => [request.id, pick(request, permission(request))])),
  };
}

test('approved preflight and after-arm request IDs yield only count evidence, with no-VPC and ordinary parent proof', () => {
  const reads = fixtures({ dbInstances: [expressMember(), vpcMember()], dbClusters: [express(), vpcCluster()] });
  const result = fuse({ manifest, phase: 'preflight', reads });
  assert.equal(Object.keys(result).length, 9);
  assert.ok(Object.values(result).every(row => row.status === 'CONFIRMED'));
  assert.equal(result[instances.id].resolvedViaParent, 2);
  assert.equal(result[clusters.id].explicitNoVpc, 1);
  assert.doesNotMatch(JSON.stringify(result), /unrelated-|default\.aurora|arn:aws/);
  const phase = 'afterArm';
  const after = fuse({ manifest, phase, reads: fixtures({ dbInstances: [expressMember()], dbClusters: [express()], phase }) });
  assert.equal(Object.keys(after).length, 3);
  assert.ok(Object.values(after).every(row => row.status === 'CONFIRMED'));
});

test('fuses only the terminal second page bound to the exact response cursor without persisting it', () => {
  for (const [request, field, cursor] of [[association, 'SecurityGroupVpcAssociations', 'NextToken'],
    [instances, 'DBInstances', 'Marker'], [clusters, 'DBClusters', 'Marker']]) {
    const reads = fixtures();
    const [first] = reads[request.id].pages;
    first.response[cursor] = secretCursor;
    const args = { manifest, phase: 'preflight', id: request.id, ...first };
    assert.deepEqual(continuation(args), { parameter: cursor, value: secretCursor });
    assert.throws(() => continuation({ ...args, input: { ...args.input, unrelated: true } }), /INPUT_SCOPE/);
    assert.equal(fuse({ manifest, phase: 'preflight', reads })[request.id].code, 'T42_RETENTION_RECOVERY_MISSING_PAGE');
    const second = { input: { ...first.input, [cursor]: secretCursor }, response: { [field]: [] } };
    reads[request.id].pages.push(second);
    const result = fuse({ manifest, phase: 'preflight', reads })[request.id];
    assert.equal(result.status, 'CONFIRMED');
    assert.equal(result.pages, 2);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(secretCursor));
    second.response[cursor] = secretCursor;
    assert.equal(fuse({ manifest, phase: 'preflight', reads })[request.id].code, 'T42_RETENTION_RECOVERY_DUPLICATE_CURSOR');
    second.response[cursor] = 'another-secret';
    assert.equal(fuse({ manifest, phase: 'preflight', reads })[request.id].code, 'T42_RETENTION_RECOVERY_EXCESS_PAGES');
    delete second.response[cursor];
    second.input[cursor] = 'invented';
    assert.equal(fuse({ manifest, phase: 'preflight', reads })[request.id].code, 'T42_RETENTION_RECOVERY_INPUT_SCOPE');
  }
});

test('unknown associations, missing page lists, malformed provider errors, and resumed responses are fail closed', () => {
  function associationProof(vpcAssociations) {
    return fuse({ manifest, phase: 'preflight', reads: fixtures({ vpcAssociations }) })[association.id];
  }
  assert.equal(associationProof([{ GroupId: 'sg-0123456789abcdef1', State: 'associating' }]).unknownAssociations, 1);
  assert.equal(associationProof([{ GroupId: targetSecurity, State: 'associated' }]).code, 'T42_RETENTION_RECOVERY_DEPENDENCY_PRESENT');
  const reads = fixtures();
  const [first] = reads[association.id].pages;
  first.response = { NextToken: secretCursor };
  assert.equal(fuse({ manifest, phase: 'preflight', reads })[association.id].code, 'T42_RETENTION_RECOVERY_MISSING_COLLECTION');
  try { continuation({ manifest, phase: 'preflight', id: association.id, ...first }); }
  catch (error) { reads[association.id].error = error; }
  assert.equal(fuse({ manifest, phase: 'preflight', reads })[association.id].code, 'T42_RETENTION_RECOVERY_MISSING_COLLECTION');
  reads[association.id] = { error: Object.assign(new Error('secret raw response'), { awsErrorCode: secretCursor }) };
  assert.equal(fuse({ manifest, phase: 'preflight', reads })[association.id].providerCode, undefined);
  reads[association.id] = { error: Object.assign(new Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode: 'AccessDenied' }) };
  assert.equal(fuse({ manifest, phase: 'preflight', reads })[association.id].providerCode, 'AccessDenied');
});

test('RDS does not infer absence without valid stable Express, exact ownership and reciprocal membership', () => {
  for (const overrides of [{ Engine: 'aurora-mysql' }, { VPCNetworkingEnabled: undefined }, { Status: 'modifying' },
    { PendingModifiedValues: { VpcNetworkingEnabled: true } }, { DBSubnetGroup: 'some-other-subnet' },
    { VpcSecurityGroups: [{ VpcSecurityGroupId: 'sg-0123456789abcdef1' }] }]) {
    const reads = fixtures({ dbInstances: [expressMember()], dbClusters: [{ ...express(), ...overrides }] });
    const result = fuse({ manifest, phase: 'preflight', reads });
    assert.equal(result[clusters.id].status, 'BLOCKED');
    assert.equal(result[instances.id].status, 'BLOCKED');
  }
  for (const dbClusters of [[], [{ ...express(), DBClusterArn: 'arn:aws:rds:ca-west-1:123456789012:cluster:unrelated-express-cluster' }],
    [{ ...express(), DBClusterMembers: [] }], [express(), express()]]) {
    const reads = fixtures({ dbInstances: [expressMember()], dbClusters });
    assert.equal(fuse({ manifest, phase: 'preflight', reads })[instances.id].status, 'BLOCKED');
  }
  const reads = fixtures({ dbInstances: [{ ...expressMember(), PendingModifiedValues: { DBSubnetGroupName: targetSubnet },
    DBParameterGroups: [{ DBParameterGroupName: targetParameter }], VpcSecurityGroups: [{ VpcSecurityGroupId: targetSecurity }] }],
  dbClusters: [express()] });
  const proof = fuse({ manifest, phase: 'preflight', reads })[instances.id];
  assert.equal(proof.matchedReferences, 3);
  assert.equal(proof.code, 'T42_RETENTION_RECOVERY_DEPENDENCY_PRESENT');
  assert.doesNotMatch(JSON.stringify(proof), /unrelated-|sg-|firstopenpostgres/);
});

test('each IAM singleton requires exact resource coverage, allowed decision and no context gaps', () => {
  const request = permissionReads.find(row => row.input.ActionNames[0] === 'ec2:DisassociateRouteTable');
  assert.equal(Object.hasOwn(request.input, 'ResourceArns'), false);
  const reads = fixtures();
  const proof = () => fuse({ manifest, phase: 'preflight', reads })[request.id];
  const [page] = reads[request.id].pages;
  assert.equal(proof().allowed, 1);
  page.response.EvaluationResults[0].EvalResourceName = 'unknown';
  assert.equal(proof().code, 'T42_RETENTION_RECOVERY_PERMISSION_SHAPE');
  page.response = permission(request);
  page.response.EvaluationResults[0].MissingContextValues = ['aws:ResourceTag/foo'];
  assert.equal(proof().code, 'T42_RETENTION_RECOVERY_PERMISSION_DENIED');
  page.response = permission(request);
  page.response.EvaluationResults[0].OrganizationsDecisionDetail = { AllowedByOrganizations: false };
  assert.equal(proof().code, 'T42_RETENTION_RECOVERY_PERMISSION_DENIED');
  page.response = { ...permission(request), IsTruncated: true, Marker: secretCursor };
  assert.equal(proof().code, 'T42_RETENTION_RECOVERY_INCOMPLETE_RESPONSE');
});

test('modern IAM aggregates per action and proves every one of the exact approved subnets or groups', () => {
  for (const request of permissionReads.filter(row => row.expected[0].resources.length > 1)) {
    const reads = fixtures();
    const [page] = reads[request.id].pages;
    const proof = () => fuse({ manifest, phase: 'preflight', reads })[request.id];
    const [expected] = request.expected;
    const modern = () => ({ EvaluationResults: [{
      EvalActionName: expected.action.toLowerCase(), EvalDecision: 'allowed',
      EvalResourceName: 'arn:${Partition}:ec2:${Region}:${Account}:resource/${ResourceId}',
      ResourceSpecificResults: [...expected.resources].reverse().map(EvalResourceName => ({
        EvalResourceName, EvalResourceDecision: 'allowed', EvalDecisionDetails: {},
      })),
    }], IsTruncated: false });
    const aggregate = () => page.response.EvaluationResults[0];
    const leaf = () => aggregate().ResourceSpecificResults[0];

    assert.equal(proof().allowed, expected.resources.length);
    page.response = modern();
    assert.deepEqual(proof(), { id: request.id, status: 'CONFIRMED', requiredDecisions: expected.resources.length, allowed: expected.resources.length });
    delete aggregate().EvalResourceName;
    assert.equal(proof().status, 'CONFIRMED');
    for (const mutate of [
      () => aggregate().ResourceSpecificResults.pop(),
      () => { leaf().EvalResourceName = 'outside-approved-resources'; },
      () => { leaf().EvalResourceName = aggregate().ResourceSpecificResults[1].EvalResourceName; },
      () => { delete leaf().EvalResourceDecision; },
      () => { aggregate().ResourceSpecificResults = 'malformed'; },
      () => { aggregate().EvalActionName = 'ec2:DeleteRouteTable'; },
      () => page.response.EvaluationResults.push(permission(request).EvaluationResults[0]),
    ]) {
      page.response = modern();
      mutate();
      assert.equal(proof().code, 'T42_RETENTION_RECOVERY_PERMISSION_SHAPE');
    }
    for (const mutate of [
      () => { aggregate().EvalDecision = 'explicitDeny'; },
      () => { aggregate().MissingContextValues = ['aws:PrincipalTag/Scope']; },
      () => { leaf().EvalResourceDecision = 'implicitDeny'; },
      () => { leaf().MissingContextValues = ['aws:ResourceTag/Scope']; },
      () => { leaf().PermissionsBoundaryDecisionDetail = { AllowedByPermissionsBoundary: false }; },
      () => { leaf().EvalDecisionDetails = { Organizations: 'explicitDeny' }; },
    ]) {
      page.response = modern();
      mutate();
      assert.equal(proof().code, 'T42_RETENTION_RECOVERY_PERMISSION_DENIED');
      assert.doesNotMatch(JSON.stringify(proof()), /arn:aws|ResourceTag|PrincipalTag/);
    }
  }
});

const finalPreflight = finalManifest.supplemental;
const [finalAfterArmAssociation, finalAfterArmInstances, finalAfterArmClusters] =
  finalManifest.onlyPreviouslyApprovedActions.afterArm.filter(row => row.conditionalContinuation);

function associationPages(request, total = 8) {
  const page = index => `${secretCursor}-${index}`;
  return Array.from({ length: total }, (_, index) => ({
    input: { ...request.input, ...(index > 0 && { NextToken: page(index - 1) }) },
    response: { SecurityGroupVpcAssociations: [], NextToken: index === total - 1 ? null : page(index) },
  }));
}

test('approved final preflight includes only three missing proofs and accepts up to eight empty association pages', () => {
  const { association: scope, iam } = finalPreflight;
  const pages = associationPages(scope);
  const args = { manifest: finalManifest, phase: 'preflight', id: scope.id };
  for (let index = 0; index < 7; index++) {
    assert.deepEqual(continuation({ ...args, pages: pages.slice(0, index + 1) }), {
      parameter: 'NextToken', value: `${secretCursor}-${index}`,
    });
  }
  assert.equal(continuation({ ...args, pages }), null);
  const reads = {
    [scope.id]: { pages },
    ...Object.fromEntries(iam.map(request => [request.id, pick(request, { EvaluationResults: [{
      EvalActionName: request.expected[0].action, EvalDecision: 'allowed',
      ResourceSpecificResults: request.expected[0].resources.map(EvalResourceName => ({ EvalResourceName, EvalResourceDecision: 'allowed' })),
    }] })])),
  };
  const result = fuse({ ...args, reads });
  assert.equal(Object.keys(result).length, 3);
  assert.ok(Object.values(result).every(row => row.status === 'CONFIRMED'));
  assert.equal(result[scope.id].pages, 8);
  assert.doesNotMatch(JSON.stringify(result), /opaque-cursor|arn:aws/);
  assert.throws(() => fuse({ ...args, reads: { ...reads, [instances.id]: pick(instances, { DBInstances: [] }) } }), /SCOPE/);
});

test('final after-arm checks exact association cursor chain and retains two-page RDS limits', () => {
  const args = { manifest: finalManifest, phase: 'afterArm', id: finalAfterArmAssociation.id };
  const reads = {
    [finalAfterArmAssociation.id]: { pages: associationPages(finalAfterArmAssociation) },
    [finalAfterArmInstances.id]: pick(finalAfterArmInstances, { DBInstances: [expressMember()] }),
    [finalAfterArmClusters.id]: pick(finalAfterArmClusters, { DBClusters: [express()] }),
  };
  const results = () => fuse({ ...args, reads });
  assert.ok(Object.values(results()).every(row => row.status === 'CONFIRMED'));
  assert.equal(results()[finalAfterArmAssociation.id].pages, 8);
  assert.equal(results()[finalAfterArmInstances.id].resolvedViaParent, 1);
  const pages = reads[finalAfterArmAssociation.id].pages;
  pages[7].response.NextToken = 'new-ninth-page-token';
  assert.throws(() => continuation({ ...args, pages }), /EXCESS_PAGES/);
  assert.equal(results()[finalAfterArmAssociation.id].code, 'T42_RETENTION_RECOVERY_EXCESS_PAGES');
  pages[7].response.NextToken = pages[0].response.NextToken;
  assert.throws(() => continuation({ ...args, pages }), /DUPLICATE_CURSOR/);
  delete pages[7].response.NextToken;
  const savedInput = pages[7].input;
  pages[7].input = { ...savedInput, NextToken: pages[0].response.NextToken };
  assert.throws(() => continuation({ ...args, pages }), /INPUT_SCOPE/);
  pages[7].input = savedInput;
  pages[0].response.SecurityGroupVpcAssociations.push({ GroupId: targetSecurity });
  assert.throws(() => continuation({ ...args, pages: pages.slice(0, 1) }), /DEPENDENCY_PRESENT/);
  pages[0].response.SecurityGroupVpcAssociations.length = 0;
  const [first] = reads[finalAfterArmInstances.id].pages;
  first.response.Marker = 'first-rds-marker';
  const second = { input: { ...first.input, Marker: first.response.Marker }, response: { DBInstances: [], Marker: 'second-rds-marker' } };
  reads[finalAfterArmInstances.id].pages.push(second);
  assert.equal(results()[finalAfterArmInstances.id].code, 'T42_RETENTION_RECOVERY_EXCESS_PAGES');
  delete second.response.Marker;
  assert.equal(results()[finalAfterArmInstances.id].pages, 2);
});
