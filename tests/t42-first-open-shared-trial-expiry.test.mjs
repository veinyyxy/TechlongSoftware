import assert from 'node:assert/strict';
import test from 'node:test';
import { renderFirstOpenSharedTrialExpiry } from '../ops/aws-sandbox/first-open-shared-trial-expiry.mjs';
import { WEB_INSTALL_STACKS } from '../ops/aws-sandbox/first-open-web-install-candidate.mjs';
import { t42RawEcrTargets } from '../ops/releases/first-open-ecr-raw-artifacts.mjs';
import { hash } from '../ops/temporary-idle/environment-cfn.mjs';
import { sharedInstallFixture } from './fixtures/first-open-shared-install.mjs';

const stackId = WEB_INSTALL_STACKS.platform;
const logicalId = 'FirstOpenPostgresSecurityGroup';
const physicalId = 'sg-1234567890abcdef0';
const dbInstanceIdentifier = 'techlong-sandbox-control-pg16';
const dbInstanceArn = `arn:aws:rds:ca-central-1:402010193138:db:${dbInstanceIdentifier}`;
const dbiResourceId = `db-${'A'.repeat(24)}`;
const managedSecretArn = 'arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-fixture-ABCDEF';
const proof = digit => String(digit).repeat(64);
const exitedAt = '2026-11-28T01:30:00.000Z';
const observedAt = '2026-11-28T04:10:00.000Z';
const observed = { observedAt, readbackSha256: proof(6) };
const attempt = { outcome: 'not-attempted', afterReadbackSha256: observed.readbackSha256, observedAt, readbackSha256: proof(7) };

function fixture(policy = 'Retain') {
  const { inputs } = sharedInstallFixture({ native: 'none' });
  const original = Buffer.from(inputs.basis.platform).toString('utf8');
  const template = JSON.parse(original);
  const type = 'AWS::EC2::SecurityGroup';
  template.Resources[logicalId] = { Type: type, DeletionPolicy: policy, UpdateReplacePolicy: 'Retain' };
  const templateSha256 = hash(template);
  const releaseBindingSha256 = proof(3);
  const images = Object.fromEntries(t42RawEcrTargets.map(target => {
    const exact = { registryId: '402010193138', repositoryName: target.repositoryName,
      imageTag: target.imageTag, imageDigest: target.manifest };
    return [target.short, {
      before: { ...exact, releaseBindingSha256, observedAt: '2026-11-27T23:15:00Z', readbackSha256: proof(4),
        operation: 'DescribeImages', digestState: 'absent', tagState: 'absent', code: 'ImageNotFoundException' },
      publication: { ...exact, releaseBindingSha256, confirmed: true, observedAt: '2026-11-27T23:45:00Z', ackSha256: proof(5),
        independentReadbackSha256: proof(8) },
      current: { ...exact, ...observed, tagState: 'present', digestState: 'present', complete: true,
        publicationReadbackSha256: proof(8), newlyCreatedInTrial: true, tagMutability: 'IMMUTABLE',
        tagMutabilityExclusionCount: 0, imageTags: [target.imageTag],
        activeConsumers: 0, parentManifestCount: 0, unknownReferenceCount: 0 },
      attempt,
    }];
  }));
  return {
    retirement: { status: 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE', installationAuthorized: false, exitedAt,
      durableRetentionDeadline: '2026-11-29T01:30:00.000Z', platform: { stackId, templateSha256, readbackSha256: proof(1) },
      rds: { status: 'absent', dbInstanceIdentifier, dbInstanceArn, dbiResourceId, readbackSha256: proof(2), ownershipReadbackSha256: proof(8) } },
    creation: { stackId, dbInstanceIdentifier, dbInstanceArn, dbiResourceId, managedSecretArn,
      newlyCreatedInTrial: true, observedAt: '2026-11-28T00:12:00.000Z', readbackSha256: proof(2),
      ownershipReadbackSha256: proof(8), releaseBindingSha256 },
    platform: { ...observed, stackId, stackStatus: 'UPDATE_COMPLETE', templateSha256,
      retiredTemplateSha256: templateSha256, retirementReadbackSha256: proof(1), dbiResourceId, activeChangeSets: 0,
      template, original, approvedResidue: { [logicalId]: physicalId }, attempt,
      resources: [{ logicalId, physicalId, type, ownerStackId: stackId, newlyCreatedInTrial: true,
        activeConsumers: 0, unknownConsumers: 0, observationsComplete: true, state: 'present', readbackSha256: proof(9) }] },
    database: {
      secret: { ...observed, operation: 'DescribeSecret', secretArn: managedSecretArn, status: 'absent', code: 'ResourceNotFoundException' },
      automatedBackups: { ...observed, operation: 'DescribeDBInstanceAutomatedBackups', dbiResourceId, complete: true, items: [] },
      snapshots: { ...observed, operation: 'DescribeDBSnapshots', dbiResourceId, complete: true, items: [] },
    }, images, observedAt,
  };
}

test('reviews only newly published exact tags, never the digest or a retained platform resource', () => {
  const result = renderFirstOpenSharedTrialExpiry(fixture());
  assert.equal(result.status, 'REVIEW_TRIAL_EXPIRY');
  assert.equal(result.installationAuthorized, false);
  assert.equal(result.mutationAuthorized, false);
  assert.equal(result.rds.status, 'RDS_RESIDUE_ABSENCE_CONFIRMED');
  assert.equal(result.stack.status, 'STOP_PLATFORM_DELETION_POLICY_NOT_ARMED');
  assert.deepEqual(result.stack.retainedLogicalIds, [logicalId]);
  assert.equal(result.stack.changeSet, undefined);
  assert.deepEqual(result.ecr.map(row => row.request), t42RawEcrTargets.map(({ repositoryName, imageTag }) => ({
    operation: 'BatchDeleteImage', maxCalls: 1, input: { registryId: '402010193138', repositoryName, imageIds: [{ imageTag }] },
  })));
});

test('projects one exact no-replacement platform change set for an independently armed residue', () => {
  const input = fixture('Delete');
  const result = renderFirstOpenSharedTrialExpiry(input);
  assert.equal(result.stack.status, 'REVIEW_PLATFORM_RESIDUE_CHANGE_SET');
  const original = JSON.parse(input.platform.original);
  assert.deepEqual(result.stack.changeSet, { stackId,
    template: original, templateSha256: hash(original), beforeTemplateSha256: input.retirement.platform.templateSha256,
    exactRemovals: { [logicalId]: physicalId }, maxCreate: 1, maxExecute: 1, requireNoReplacement: true });

  input.platform.template.Resources.FirstOpenSharedTenantSecurityGroup = {
    Type: 'AWS::EC2::SecurityGroup', DependsOn: logicalId, DeletionPolicy: 'Retain',
  };
  const sha = hash(input.platform.template);
  input.retirement.platform.templateSha256 = input.platform.retiredTemplateSha256 = input.platform.templateSha256 = sha;
  assert.equal(renderFirstOpenSharedTrialExpiry(input).stack.status, 'STOP_PLATFORM_RESIDUE_STILL_REFERENCED');
});

test('records unknown or shared resources independently without retries or fallback mutation', () => {
  const input = fixture('Delete');
  input.images.platform.before.digestState = 'present';
  input.images.tenant.current.parentManifestCount = 1;
  input.platform.attempt = { ...attempt, outcome: 'unknown' };
  input.database.secret.status = 'present';
  const result = renderFirstOpenSharedTrialExpiry(input);
  assert.equal(result.rds.status, 'RECORD_RDS_RESIDUAL_STORAGE');
  assert.equal(result.rds.retained.managedSecretPresent, true);
  assert.equal(result.stack.status, 'WAIT_PLATFORM_RESIDUE_ATTEMPT_READBACK');
  assert.deepEqual(result.ecr.map(row => row.status), ['RETAIN_ECR_PREEXISTING_OR_UNKNOWN', 'RETAIN_ECR_SHARED_OR_UNCONFIRMED']);
  assert.ok(result.ecr.every(row => row.request === undefined));

  const uncertain = fixture();
  uncertain.images.tenant.attempt = { ...attempt, outcome: 'unknown' };
  assert.equal(renderFirstOpenSharedTrialExpiry(uncertain).ecr[1].status, 'WAIT_ECR_TAG_DELETE_ATTEMPT_READBACK');
});

test('requires a confirmed exact trial absence before the deadline and emits no expiry actions at its cutoff', () => {
  for (const mutate of [
    x => { x.retirement.rds.status = 'stopped'; },
    x => { x.retirement.rds.dbiResourceId = `db-${'B'.repeat(24)}`; },
    x => { x.creation.ownershipReadbackSha256 = proof(0); },
    x => { x.retirement.exitedAt = '2026-11-28T02:00:00Z'; },
    x => { x.retirement.durableRetentionDeadline = '2026-11-29T02:00:00Z'; },
  ]) {
    const input = fixture('Delete');
    mutate(input);
    assert.equal(renderFirstOpenSharedTrialExpiry(input).status, 'WAIT_EXACT_TRIAL_RETIREMENT');
  }
  const input = fixture('Delete');
  input.observedAt = input.retirement.durableRetentionDeadline;
  for (const record of [input.platform, ...Object.values(input.database), ...Object.values(input.images).map(image => image.current)]) {
    record.observedAt = input.observedAt;
  }
  const expired = renderFirstOpenSharedTrialExpiry(input);
  assert.equal(expired.status, 'STOP_TRIAL_EXPIRY_DEADLINE');
  assert.equal(expired.stack.changeSet, undefined);
  assert.ok(expired.ecr.every(row => row.request === undefined));
});

test('completion needs physical residue absence plus separate exact tag and digest readbacks', () => {
  const input = fixture('Delete');
  input.platform.template = JSON.parse(input.platform.original);
  input.platform.templateSha256 = hash(input.platform.template);
  assert.equal(renderFirstOpenSharedTrialExpiry(input).stack.status, 'RECORD_PLATFORM_PHYSICAL_RESIDUE');
  input.platform.resources[0].state = 'absent';
  for (const { current } of Object.values(input.images)) {
    Object.assign(current, { tagState: 'absent', digestState: 'absent', tagCode: 'ImageNotFoundException',
      digestCode: 'ImageNotFoundException', tagReadbackSha256: proof(1), digestReadbackSha256: proof(2) });
  }
  assert.equal(renderFirstOpenSharedTrialExpiry(input).status, 'TRIAL_EXPIRY_READBACK_COMPLETE');
  delete input.images.tenant.current.tagReadbackSha256;
  assert.equal(renderFirstOpenSharedTrialExpiry(input).ecr[1].status, 'RETAIN_ECR_SHARED_OR_UNCONFIRMED');
});
