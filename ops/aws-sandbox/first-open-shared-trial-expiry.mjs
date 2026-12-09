import { createHash } from 'node:crypto';
import { hash, references } from '../temporary-idle/environment-cfn.mjs';
import { t42RawEcrTargets } from '../releases/first-open-ecr-raw-artifacts.mjs';
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID as instanceId } from '../../lib/deployments/execution/first-open-shared-rds.mjs';
import { WEB_INSTALL_STACKS } from './first-open-web-install-candidate.mjs';
import { resolveFirstOpenSharedTrialTiming } from './first-open-shared-trial-timing.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const stackId = WEB_INSTALL_STACKS.platform;
const instanceArn = `arn:aws:rds:${region}:${account}:db:${instanceId}`;
const originalSha = 'c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27';
const factsMaxAgeMs = 5 * 60 * 60 * 1000;
const residues = {
  FirstOpenPostgresSecurityGroup: ['AWS::EC2::SecurityGroup', /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
  FirstOpenPlatformWebSecurityGroup: ['AWS::EC2::SecurityGroup', /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
  FirstOpenSharedTenantSecurityGroup: ['AWS::EC2::SecurityGroup', /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
  FirstOpenPostgresParameters: ['AWS::RDS::DBParameterGroup', /^techlong-sandbox-platform-hosting-v1-firstopenpostgresparameters-[a-z0-9]+$/],
  FirstOpenPostgresSubnetGroup: ['AWS::RDS::DBSubnetGroup', /^techlong-sandbox-platform-hosting-v1-firstopenpostgressubnetgroup-[a-z0-9]+$/],
  FirstOpenSharedRdsSubnetA: ['AWS::EC2::Subnet', /^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
  FirstOpenSharedRdsSubnetB: ['AWS::EC2::Subnet', /^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
  FirstOpenSharedRdsSubnetRouteA: ['AWS::EC2::SubnetRouteTableAssociation', /^rtbassoc-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
  FirstOpenSharedRdsSubnetRouteB: ['AWS::EC2::SubnetRouteTableAssociation', /^rtbassoc-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
  FirstOpenSharedRdsRouteTable: ['AWS::EC2::RouteTable', /^rtb-(?:[a-f0-9]{8}|[a-f0-9]{17})$/],
};

const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const secretArn = value => typeof value === 'string' &&
  /^arn:aws:secretsmanager:ca-central-1:402010193138:secret:[A-Za-z0-9_+=.@!/-]{7,512}$/.test(value);
const bytesHash = value => createHash('sha256').update(value).digest('hex');
function utc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  const iso = value.includes('.') ? value : value.replace(/Z$/, '.000Z');
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : NaN;
}

const pending = (status, details = {}) => ({ status, ...details });
const fresh = (receipt, earliest, time) => {
  const at = utc(receipt?.observedAt);
  return at >= earliest && at <= time && time - at < factsMaxAgeMs && sha(receipt.readbackSha256);
};
const notAttempted = (attempt, current, time) => attempt?.outcome === 'not-attempted' &&
  attempt.afterReadbackSha256 === current.readbackSha256 && fresh(attempt, utc(current.observedAt), time);

function exitScope(retirement, creation, time, timing) {
  const rds = retirement?.rds;
  const physicalId = rds?.dbiResourceId;
  const exited = utc(retirement?.exitedAt);
  const deadline = utc(retirement?.durableRetentionDeadline);
  const created = utc(creation?.observedAt);
  const opensAt = utc(timing.opensAt);
  const closesAt = utc(timing.closesAt);
  if (retirement?.status !== 'TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE' || retirement.installationAuthorized !== false ||
    retirement.platform?.stackId !== stackId || !sha(retirement.platform.templateSha256) || !sha(retirement.platform.readbackSha256) ||
    rds?.dbInstanceIdentifier !== instanceId || rds.dbInstanceArn !== instanceArn || rds.status !== 'absent' ||
    typeof physicalId !== 'string' || !/^db-[A-Z0-9]{16,32}$/.test(physicalId) || !sha(rds.readbackSha256) || !sha(rds.ownershipReadbackSha256) ||
    !(exited >= opensAt && exited < closesAt && exited <= time) || deadline !== exited + timing.retentionHours * 3_600_000 ||
    deadline > utc(timing.latestExpiry) ||
    creation?.stackId !== stackId || creation.dbInstanceIdentifier !== instanceId || creation.dbInstanceArn !== instanceArn ||
    creation.dbiResourceId !== physicalId || creation.ownershipReadbackSha256 !== rds.ownershipReadbackSha256 ||
    !secretArn(creation.managedSecretArn) || !sha(creation.readbackSha256) ||
    creation.newlyCreatedInTrial !== true || !(created >= opensAt && created <= exited) ||
    (timing.platformOnly === true && retirement.platformOnlyReviewSha256 !== timing.platformOnlyReviewSha256) ||
    (timing.directEcr && (retirement.trialScopeSha256 !== timing.trialScopeSha256 || creation.trialScopeSha256 !== timing.trialScopeSha256))) return null;
  return { exited, deadline, physicalId, opensAt, managedSecretArn: creation.managedSecretArn,
    releaseBindingSha256: creation.releaseBindingSha256 };
}

function databaseMetadata(observed, scope, time) {
  const { secret, automatedBackups, snapshots } = observed ?? {};
  const secretComplete = fresh(secret, scope.exited, time) && secret.secretArn === scope.managedSecretArn &&
    secret.operation === 'DescribeSecret' && (secret.status === 'present' ||
      (secret.status === 'absent' && secret.code === 'ResourceNotFoundException'));
  const list = (entry, operation) => fresh(entry, scope.exited, time) && entry.dbiResourceId === scope.physicalId &&
    entry.operation === operation && entry.complete === true && Array.isArray(entry.items);
  if (!secretComplete || !list(automatedBackups, 'DescribeDBInstanceAutomatedBackups') || !list(snapshots, 'DescribeDBSnapshots')) {
    return pending('WAIT_EXACT_RDS_RESIDUE_READBACK');
  }
  const retained = {
    managedSecretPresent: secret.status === 'present', automatedBackups: automatedBackups.items.length,
    snapshots: snapshots.items.length,
  };
  return pending(Object.values(retained).some(Boolean) ? 'RECORD_RDS_RESIDUAL_STORAGE' : 'RDS_RESIDUE_ABSENCE_CONFIRMED', { retained });
}

function residueBindings(approved, observed) {
  if (!approved || !Array.isArray(observed)) return null;
  const names = Object.keys(approved).sort();
  if (names.length === 0 || names.length !== observed.length || names.some(name => !Object.hasOwn(residues, name))) return null;
  const seen = new Set();
  return observed.every(row => {
    const selector = Object.hasOwn(residues, row?.logicalId) ? residues[row.logicalId] : null;
    if (!selector || seen.has(row.physicalId) || !Object.hasOwn(approved, row.logicalId) ||
      approved[row.logicalId] !== row.physicalId || row.type !== selector[0] || !selector[1].test(row.physicalId) ||
      row.ownerStackId !== stackId || row.newlyCreatedInTrial !== true || row.activeConsumers !== 0 ||
      row.unknownConsumers !== 0 || row.observationsComplete !== true || !sha(row.readbackSha256)) return false;
    seen.add(row.physicalId);
    return true;
  }) ? names : null;
}

function platformResidue(platform, retirement, scope, time, expired) {
  if (!fresh(platform, scope.exited, time) || platform.stackId !== stackId || platform.stackStatus !== 'UPDATE_COMPLETE' ||
    platform.retiredTemplateSha256 !== retirement.platform.templateSha256 ||
    platform.retirementReadbackSha256 !== retirement.platform.readbackSha256 || platform.dbiResourceId !== scope.physicalId ||
    platform.activeChangeSets !== 0 || !platform.template?.Resources || !sha(platform.templateSha256) ||
    hash(platform.template) !== platform.templateSha256 ||
    (typeof platform.original !== 'string' && !(platform.original instanceof Uint8Array)) || bytesHash(platform.original) !== originalSha) {
    return pending('WAIT_EXACT_PLATFORM_RESIDUE_READBACK');
  }
  const names = residueBindings(platform.approvedResidue, platform.resources);
  if (!names) return pending('STOP_UNAPPROVED_PLATFORM_RESIDUE');
  const original = JSON.parse(typeof platform.original === 'string' ? platform.original : Buffer.from(platform.original).toString('utf8'));
  const additions = Object.keys(platform.template.Resources).filter(name => !Object.hasOwn(original.Resources, name));
  if (additions.some(name => !Object.hasOwn(residues, name) || platform.template.Resources[name].Type !== residues[name][0])) {
    return pending('STOP_UNAPPROVED_PLATFORM_RESIDUE');
  }
  const baseline = structuredClone(platform.template);
  for (const name of additions) delete baseline.Resources[name];
  if (hash(baseline) !== hash(original)) return pending('STOP_UNAPPROVED_PLATFORM_RESIDUE');
  if (!names.some(name => additions.includes(name))) {
    if (!platform.resources.every(row => row.state === 'absent')) return pending('RECORD_PLATFORM_PHYSICAL_RESIDUE');
    return additions.length ? pending('RECORD_PLATFORM_OTHER_RETAINED_RESIDUE', { retainedLogicalIds: additions })
      : pending('PLATFORM_RESIDUE_ABSENCE_CONFIRMED');
  }
  if (platform.templateSha256 !== retirement.platform.templateSha256 ||
    !platform.resources.every(row => row.state === 'present') || names.some(name => !additions.includes(name))) {
    return pending('STOP_UNAPPROVED_PLATFORM_RESIDUE');
  }
  const reduced = structuredClone(platform.template);
  for (const name of names) delete reduced.Resources[name];
  if (references(reduced).some(name => names.includes(name))) return pending('STOP_PLATFORM_RESIDUE_STILL_REFERENCED');
  const retained = names.filter(name => platform.template.Resources[name].DeletionPolicy !== 'Delete');
  if (retained.length) return pending('STOP_PLATFORM_DELETION_POLICY_NOT_ARMED', { retainedLogicalIds: retained });
  if (expired) return pending('RECORD_PLATFORM_RESIDUE_AT_DEADLINE');
  if (!notAttempted(platform.attempt, platform, time)) return pending('WAIT_PLATFORM_RESIDUE_ATTEMPT_READBACK');
  return pending('REVIEW_PLATFORM_RESIDUE_CHANGE_SET', { changeSet: {
    stackId, template: reduced, templateSha256: hash(reduced), beforeTemplateSha256: platform.templateSha256,
    exactRemovals: Object.fromEntries(names.map(name => [name, platform.approvedResidue[name]])),
    maxCreate: 1, maxExecute: 1, requireNoReplacement: true,
  } });
}

function imageScope(receipt, target) {
  return receipt?.registryId === account && receipt.repositoryName === target.repositoryName &&
    receipt.imageTag === target.imageTag && receipt.imageDigest === target.manifest;
}

function imageExpiry(image, target, scope, time, expired) {
  const { before, publication, current, attempt } = image ?? {};
  const named = { repositoryName: target.repositoryName, imageTag: target.imageTag, imageDigest: target.manifest };
  const publishedAt = utc(publication?.observedAt);
  const preflightAt = utc(before?.observedAt);
  if (!sha(scope.releaseBindingSha256) || !imageScope(before, target) || before.releaseBindingSha256 !== scope.releaseBindingSha256 ||
    !sha(before.readbackSha256) || before.operation !== 'DescribeImages' ||
    !(preflightAt <= publishedAt && publishedAt - preflightAt < factsMaxAgeMs) ||
    !imageScope(publication, target) || !sha(publication.ackSha256) || !sha(publication.independentReadbackSha256) ||
    publication.releaseBindingSha256 !== scope.releaseBindingSha256 || !(publishedAt < scope.opensAt) || publication.confirmed !== true ||
    !imageScope(current, target) || current.publicationReadbackSha256 !== publication.independentReadbackSha256 ||
    !fresh(current, scope.exited, time) || current.complete !== true) return pending('WAIT_ECR_PROVENANCE', named);
  if (before.digestState !== 'absent' || before.tagState !== 'absent' || before.code !== 'ImageNotFoundException') {
    return pending('RETAIN_ECR_PREEXISTING_OR_UNKNOWN', named);
  }
  if (current.tagState === 'absent' && current.digestState === 'absent' && current.tagCode === 'ImageNotFoundException' &&
    current.digestCode === 'ImageNotFoundException' && sha(current.tagReadbackSha256) && sha(current.digestReadbackSha256)) {
    return pending('ECR_ABSENCE_CONFIRMED', named);
  }
  if (current.tagState !== 'present' || current.digestState !== 'present' || current.newlyCreatedInTrial !== true ||
    current.tagMutability !== 'IMMUTABLE' || current.tagMutabilityExclusionCount !== 0 || !Array.isArray(current.imageTags) ||
    current.imageTags.length !== 1 || current.imageTags[0] !== target.imageTag || current.activeConsumers !== 0 ||
    current.parentManifestCount !== 0 || current.unknownReferenceCount !== 0) {
    return pending('RETAIN_ECR_SHARED_OR_UNCONFIRMED', named);
  }
  if (!notAttempted(attempt, current, time)) return pending('WAIT_ECR_TAG_DELETE_ATTEMPT_READBACK', named);
  if (expired) return pending('RECORD_ECR_RESIDUE_AT_DEADLINE', named);
  return pending('REVIEW_ECR_TAG_DELETE', { ...named, request: { operation: 'BatchDeleteImage', maxCalls: 1,
    input: { registryId: account, repositoryName: target.repositoryName, imageIds: [{ imageTag: target.imageTag }] } } });
}

/** Produce independent, bounded review projections. No action here grants or uses execution authority. */
export function renderFirstOpenSharedTrialExpiry({ retirement, creation, platform, database, images, observedAt,
  trialScopeSha256 = retirement?.trialScopeSha256, trialTiming } = {}) {
  const time = utc(observedAt);
  const base = { installationAuthorized: false, mutationAuthorized: false };
  if (!Number.isFinite(time)) return { ...base, status: 'STOP_EXPIRY_OBSERVATION_TIME' };
  const timing = resolveFirstOpenSharedTrialTiming(trialScopeSha256, trialTiming);
  if (!timing || (retirement?.trialScopeSha256 !== undefined && retirement.trialScopeSha256 !== trialScopeSha256)) {
    return { ...base, status: 'STOP_TRIAL_EXPIRY_SCOPE' };
  }
  const scope = exitScope(retirement, creation, time, timing);
  if (!scope) return { ...base, status: 'WAIT_EXACT_TRIAL_RETIREMENT' };
  const watched = { ...base, ...(timing.directEcr ? { trialScopeSha256, maxEcrDeletionCalls: 0 } : {}),
    deadline: new Date(scope.deadline).toISOString(), rds: databaseMetadata(database, scope, time) };
  const expired = time >= scope.deadline;
  const stack = platformResidue(platform, retirement, scope, time, expired);
  const ecr = timing.directEcr
    ? timing.preservedImages.map(image => pending('RETAIN_ECR_PUBLISHED_TRIAL_INPUT', image))
    : t42RawEcrTargets.map(target => imageExpiry(images?.[target.short], target, scope, time, expired));
  if (expired) return { ...watched, status: 'STOP_TRIAL_EXPIRY_DEADLINE', stack, ecr };
  const complete = watched.rds.status === 'RDS_RESIDUE_ABSENCE_CONFIRMED' && stack.status === 'PLATFORM_RESIDUE_ABSENCE_CONFIRMED' &&
    (timing.directEcr || ecr.every(image => image.status === 'ECR_ABSENCE_CONFIRMED'));
  return { ...watched, status: complete ? 'TRIAL_EXPIRY_READBACK_COMPLETE' : 'REVIEW_TRIAL_EXPIRY', stack, ecr };
}
