import { createHash } from 'node:crypto'
import { canonical, hash } from '../temporary-idle/environment-cfn.mjs'
import { FIRST_OPEN_BASELINE_OBJECTS } from '../../lib/deployments/execution/first-onboarding-baseline-versions.ts'
import { firstOpenTenantExecutionStackName, firstOpenTenantMediaStackName, verifyFirstOpenMediaBoundary,
  verifyFirstOpenTenantExecutionBoundary } from '../platform-hosting-v1/first-open-tenant-media.ts'
import { iamPolicyDocument } from '../../lib/deployments/execution/first-open-shared-media-access.ts'
import {
  FIRST_OPEN_ENVIRONMENT_ENV, FIRST_OPEN_ENVIRONMENT_SHA_ENV, firstOpenTenantStackName, readFirstOpenEnvironment,
} from '../platform-hosting-v1/first-open-environment.ts'
import { firstOpenInstallationVariables, readFirstOpenInstallation } from '../platform-hosting-v1/first-open-installation.ts'
import { platformStripePins, targetStackId } from './permanent-target.mjs'

const sha256 = text => createHash('sha256').update(text).digest('hex')

export function permanentFirstOpenEnvironmentVariables(value) {
  const text = JSON.stringify(canonical(value))
  return { [FIRST_OPEN_ENVIRONMENT_ENV]: text, [FIRST_OPEN_ENVIRONMENT_SHA_ENV]: sha256(text) }
}

export function bindPermanentFirstOpenEnvironment(target, environment, environmentId) {
  const configuration = target.firstOpen
  if (!configuration) return null
  const { scope, names, edge } = target
  if (!environment?.ready || !targetStackId(scope, names.platform, environment.stackId) ||
    !targetStackId(scope, names.cell, environment.cellStackId) ||
    (target.stackIds && (target.stackIds.platform !== environment.stackId || target.stackIds.cell !== environment.cellStackId)) ||
    environment.rds?.identifier !== target.rds.identifier || environment.media?.bucket !== names.mediaBucket) {
    throw Error('PLATFORM_FIRST_OPEN_FOUNDATION_BINDING')
  }
  const webCluster = environment.bindings.Cluster?.physicalId
  const clusterPrefix = `arn:aws:ecs:${scope.region}:${scope.account}:cluster/`
  const webClusterArn = webCluster?.startsWith('arn:') ? webCluster : clusterPrefix + webCluster
  if (webClusterArn !== clusterPrefix + names.cluster ||
    environment.ingress?.clusterArn !== clusterPrefix + names.cellCluster || environment.ingress?.vpcId !== target.network.vpcId) {
    throw Error('PLATFORM_FIRST_OPEN_NETWORK_BINDING')
  }
  return readFirstOpenEnvironment(permanentFirstOpenEnvironmentVariables({
    version: 'techlong/first-open-environment/v1',
    account: scope.account, region: scope.region, environmentId, environmentKey: scope.environment, cellKey: names.cellCluster,
    platformHost: edge.domain, tenantDomain: edge.tenantDomain, platformStackId: environment.stackId,
    cellStackId: environment.cellStackId, tenantStackPrefix: configuration.tenantStackPrefix,
    tenantRepository: configuration.tenantImage.split('@')[0], tenantImage: configuration.tenantImage,
    platformRepository: `${scope.account}.dkr.ecr.${scope.region}.amazonaws.com/${target.repository}`,
    webClusterArn, webTaskFamily: names.taskFamily, webRoleArn: configuration.webRoleArn,
    provisionerRoleArn: configuration.provisionerRoleArn, cloudFormationRoleArn: configuration.cloudFormationRoleArn,
    tenantExecutionRoleArn: configuration.tenantExecutionRoleArn,
    cleanupCallerArn: configuration.cleanupCallerArn, ownershipTableArn: configuration.ownershipTableArn,
    baselineBucket: configuration.baselineBucket, ingress: environment.ingress, mediaBucket: environment.media.bucket,
    tenantMediaRolePrefix: configuration.tenantMediaRolePrefix,
    hostedZoneId: edge.hostedZoneId, controlPublicKey: { arn: configuration.controlPublicKey.arn,
      versionId: configuration.controlPublicKey.versionId,
      ...(configuration.controlPublicKey.jsonKey && { jsonKey: configuration.controlPublicKey.jsonKey }) },
    rds: { identifier: environment.rds.identifier, host: environment.rds.host, resourceId: environment.rds.resourceId },
  }))
}

export function permanentFirstOpenTenantParameters(target, foundation, binding) {
  return {
    ClusterName: binding.cellKey, VpcId: binding.ingress.vpcId,
    SubnetIds: foundation.publicSubnets.map(row => row.id).join(','),
    TaskSecurityGroupId: binding.ingress.tenantSecurityGroupId, HttpsListenerArn: binding.ingress.httpsListenerArn,
    TaskExecutionRoleArn: binding.tenantExecutionRoleArn, ControlPublicKeyValueFrom: binding.controlPublicKey.arn,
    ControlIssuer: `https://${binding.platformHost}`,
    StripePublishableKey: target.firstOpen.stripePublishableKey,
  }
}

async function confirmFixedSecret(request, pin) {
  const result = await request('secretsmanager', 'describe-secret', { SecretId: pin.arn })
  if (result.ARN !== pin.arn || result.DeletedDate || !result.VersionIdsToStages?.[pin.versionId]?.length ||
    (pin.kmsKeyArn ? result.KmsKeyId !== pin.kmsKeyArn : result.KmsKeyId && result.KmsKeyId !== 'alias/aws/secretsmanager')) {
    throw Error('PLATFORM_FIRST_OPEN_FIXED_SECRET')
  }
}

async function confirmOpeningPermissions(request, binding, pins, raw) {
  const context = (ContextKeyName, value) => ({ ContextKeyName, ContextKeyType: 'string', ContextKeyValues: [value] })
  const scoped = context('aws:RequestedRegion', binding.region)
  const attest = async (PolicySourceArn, ResourceArn, ActionNames, extra = []) => {
    const { EvaluationResults, IsTruncated } = await request('iam', 'simulate-principal-policy', {
      PolicySourceArn, ResourceArns: [ResourceArn], ActionNames, ContextEntries: [scoped, ...extra],
    })
    if (IsTruncated || EvaluationResults?.length !== ActionNames.length || ActionNames.some(action =>
      !EvaluationResults.some(row => row.EvalActionName === action && row.EvalResourceName === ResourceArn &&
        row.EvalDecision === 'allowed' && !row.MissingContextValues?.length))) throw Error('PLATFORM_FIRST_OPEN_EFFECTIVE_PERMISSION')
    return { PolicySourceArn, ResourceArn, ActionNames }
  }
  const sample = 'app_' + '0'.repeat(24)
  // Simulation uses a prospective stack ARN. The proof records policy evaluation,
  // while the per-order worker must read actual ownership before any mutation.
  const stackArns = [firstOpenTenantStackName(binding, sample), firstOpenTenantMediaStackName(binding, sample),
    firstOpenTenantExecutionStackName(binding, sample)].map(name =>
    `arn:aws:cloudformation:${binding.region}:${binding.account}:stack/${name}/00000000-0000-4000-8000-000000000000`)
  const tags = [context('aws:ResourceTag/AppInstanceId', sample), context('aws:ResourceTag/CellId', binding.cellKey),
    context('aws:ResourceTag/FirstOpenEnvironmentId', binding.environmentId)]
  const [cleanup, boundary, executionBoundary] = await Promise.all([
    Promise.all(stackArns.map(arn => attest(binding.cleanupCallerArn, arn, ['cloudformation:DescribeStacks', 'cloudformation:DeleteStack'], tags))),
    verifyFirstOpenMediaBoundary(request, binding, raw.mediaRoleBoundaryArn),
    verifyFirstOpenTenantExecutionBoundary(request, binding, raw.tenantExecutionRoleBoundaryArn),
    ...pins.map(pin => attest(binding.webRoleArn, pin.arn, ['secretsmanager:GetSecretValue'],
      [context('secretsmanager:VersionId', pin.versionId)])),
    attest(binding.webRoleArn, binding.cloudFormationRoleArn, ['iam:PassRole'], [context('iam:PassedToService', 'cloudformation.amazonaws.com')]),
  ])
  return hash({ cleanup, boundary, executionBoundary, environmentId: binding.environmentId, role: binding.cleanupCallerArn })
}

export async function verifyPermanentOpeningIam(request, candidate) {
  const { sharedWebTask: web, tenantCloudFormation: cloud } = candidate
  if (candidate.tenantExecution.requiresTenantScopedRuntimeInjection || !candidate.tenantExecutionBoundary) {
    throw Error('PLATFORM_PERMANENT_TENANT_EXECUTION_INJECTION_UNVERIFIED')
  }
  const observe = async ({ roleArn, policyName, managedPolicies }, expected, trust) => {
    const RoleName = roleArn.split('/').at(-1)
    const { Role } = await request('iam', 'get-role', { RoleName })
    if (Role?.Arn !== roleArn || Role.RoleName !== RoleName || !/^AROA[A-Z0-9]{16,32}$/.test(Role.RoleId ?? '')) {
      throw Error('PLATFORM_FIRST_OPEN_RUNTIME_ROLE_POLICY')
    }
    if (!trust) {
      const policy = await request('iam', 'get-role-policy', { RoleName, PolicyName: policyName })
      if (policy.RoleName !== RoleName || policy.PolicyName !== policyName || hash(iamPolicyDocument(policy.PolicyDocument)) !== hash(expected)) {
        throw Error('PLATFORM_FIRST_OPEN_RUNTIME_ROLE_POLICY')
      }
      return { arn: roleArn, id: Role.RoleId, policySha256: hash(expected) }
    }
    const [inline, attached] = await Promise.all([
      request('iam', 'list-role-policies', { RoleName }), request('iam', 'list-attached-role-policies', { RoleName }),
    ])
    if (!Array.isArray(attached.AttachedPolicies) || hash(attached.AttachedPolicies.map(row => row.PolicyArn).sort()) !==
      hash(managedPolicies.map(row => row.arn).sort())) throw Error('PLATFORM_FIRST_OPEN_RUNTIME_ROLE_POLICY')
    if (hash(iamPolicyDocument(Role.AssumeRolePolicyDocument)) !== hash(trust) || Role.PermissionsBoundary ||
      inline.IsTruncated !== false || attached.IsTruncated !== false || !Array.isArray(inline.PolicyNames) || inline.PolicyNames.length) {
      throw Error('PLATFORM_FIRST_OPEN_RUNTIME_WEB_ROLE_SCOPE')
    }
    const policies = await Promise.all(managedPolicies.map(async ({ arn, policyDocument }) => {
      const { Policy } = await request('iam', 'get-policy', { PolicyArn: arn })
      const versionId = Policy?.DefaultVersionId
      if (Policy?.Arn !== arn || !/^v[1-9][0-9]*$/.test(versionId ?? '')) throw Error('PLATFORM_FIRST_OPEN_RUNTIME_ROLE_POLICY')
      const { PolicyVersion } = await request('iam', 'get-policy-version', { PolicyArn: arn, VersionId: versionId })
      if (PolicyVersion?.VersionId !== versionId || PolicyVersion.IsDefaultVersion !== true ||
        hash(iamPolicyDocument(PolicyVersion.Document)) !== hash(policyDocument)) throw Error('PLATFORM_FIRST_OPEN_RUNTIME_ROLE_POLICY')
      return { arn, versionId, policySha256: hash(policyDocument) }
    }))
    return { arn: roleArn, id: Role.RoleId, policySha256: hash(expected), trustSha256: hash(trust), policies }
  }
  const [webTask, cloudFormation] = await Promise.all([
    observe(web, web.policyDocument, web.trustDocument), observe(cloud, cloud.policySupplement),
  ])
  return { webTask, cloudFormation, executionBoundary: candidate.tenantExecutionBoundary.arn }
}

export async function verifyPermanentOpeningInstallation(request, target, foundation, binding, control) {
  const raw = target.firstOpen?.installation
  if (!raw) throw Error('PLATFORM_FIRST_OPEN_ENVIRONMENT_INPUTS')
  const resolved = bindPermanentFirstOpenEnvironment(target, foundation, binding.environmentId)
  if (hash(resolved) !== hash(binding)) throw Error('PLATFORM_FIRST_OPEN_INSTALLATION_ENVIRONMENT')
  const cell = { templateSha256: foundation.cellTemplateSha256,
    parametersSha256: hash(permanentFirstOpenTenantParameters(target, foundation, binding)),
    publicSubnetIds: foundation.publicSubnets.map(row => row.id), mediaPublicBaseUrl: foundation.media.publicBaseUrl }
  // Check the complete declaration before making requests with any supplied reference.
  const parsed = firstOpenInstallationVariables(raw, binding, { ...cell, cleanupPermissionsEvidenceSha256: '0'.repeat(64) })
  const installation = readFirstOpenInstallation(parsed, binding)
  const pins = [installation.control.credentials, installation.bootstrapLogin, installation.bootstrapSeed,
    ...(installation.tenantPayment.mode === 'test' ? [installation.tenantPayment.pin] : [])]
  const separatePins = [target.rds.ca.pin, target.firstOpen.controlPublicKey, ...platformStripePins(target), ...Object.values(control.logins)]
  if (pins.some(candidate => separatePins.some(pin => pin.arn === candidate.arn))) {
    throw Error('PLATFORM_FIRST_OPEN_INSTALLATION_PURPOSE')
  }
  const uniquePins = [...new Map(pins.map(pin => [pin.arn, pin])).values()]
  await Promise.all([
    ...uniquePins.map(pin => confirmFixedSecret(request, pin)),
    ...Object.entries(FIRST_OPEN_BASELINE_OBJECTS).map(async ([kind, object]) => {
      const version = installation.baselineVersions[kind]
      const head = await request('s3api', 'head-object', { Bucket: binding.baselineBucket, Key: object.key,
        VersionId: version, ExpectedBucketOwner: binding.account })
      if (head.VersionId !== version || head.DeleteMarker || head.ContentLength !== object.bytes) {
        throw Error('PLATFORM_FIRST_OPEN_BASELINE_VERSION')
      }
    }),
  ])
  const cleanupPermissionsEvidenceSha256 = await confirmOpeningPermissions(request, binding, uniquePins, raw)
  return firstOpenInstallationVariables(raw, binding, { ...cell, cleanupPermissionsEvidenceSha256 })
}

// Independent live readback for the immutable repository, IAM identities, and
// pre-seeded baseline and control-public-key bindings before enabling opening.
export async function verifyPermanentFirstOpenInputs(request, target) {
  const configuration = target.firstOpen
  if (!configuration) return null
  const { scope } = target
  const hostedRepository = configuration.tenantImage.split('@')[0].split('/').slice(1).join('/')
  const imageDigest = configuration.tenantImage.split('@')[1]
  const image = await request('ecr', 'describe-images', {
    registryId: scope.account, repositoryName: hostedRepository, imageIds: [{ imageDigest }],
  })
  if (image.imageDetails?.length !== 1 || image.imageDetails[0].registryId !== scope.account ||
    image.imageDetails[0].repositoryName !== hostedRepository || image.imageDetails[0].imageDigest !== imageDigest) {
    throw Error('PLATFORM_FIRST_OPEN_TENANT_IMAGE')
  }
  const identities = ['webRoleArn', 'provisionerRoleArn', 'cloudFormationRoleArn', 'tenantExecutionRoleArn']
  const roles = await Promise.all(identities.map(async name => {
    const arn = configuration[name]
    const result = await request('iam', 'get-role', { RoleName: arn.split('/').at(-1) })
    if (result.Role?.Arn !== arn || !result.Role.RoleId) throw Error('PLATFORM_FIRST_OPEN_IAM_BINDING')
    return [name, result.Role.RoleId]
  }))
  const secret = configuration.controlPublicKey
  const [metadata, bucket, table] = await Promise.all([
    request('secretsmanager', 'describe-secret', { SecretId: secret.arn }),
    request('s3api', 'get-bucket-location', { Bucket: configuration.baselineBucket, ExpectedBucketOwner: scope.account }),
    request('dynamodb', 'describe-table', { TableName: configuration.ownershipTableArn }),
  ])
  await Promise.all(platformStripePins(target).map(pin => confirmFixedSecret(request, pin)))
  if (metadata.ARN !== secret.arn || metadata.DeletedDate || !metadata.VersionIdsToStages?.[secret.versionId]?.length ||
    (secret.kmsKeyArn ? metadata.KmsKeyId !== secret.kmsKeyArn : metadata.KmsKeyId && metadata.KmsKeyId !== 'alias/aws/secretsmanager') ||
    (bucket.LocationConstraint === 'EU' ? 'eu-west-1' : bucket.LocationConstraint ?? 'us-east-1') !== scope.region ||
    table.Table?.TableArn !== configuration.ownershipTableArn || table.Table.TableStatus !== 'ACTIVE' ||
    !table.Table.TableId || table.Table.KeySchema?.length !== 1 || table.Table.KeySchema[0].AttributeName !== 'authority_key' ||
    table.Table.KeySchema[0].KeyType !== 'HASH') throw Error('PLATFORM_FIRST_OPEN_OWNED_RESOURCES')
  return { repository: hostedRepository, imageDigest, roles: Object.fromEntries(roles), ownershipTableId: table.Table.TableId,
    baselineBucket: configuration.baselineBucket, controlPublicKey: secret }
}
