import { foundationOwner } from './foundation-prepare-receipt.mjs'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'

const kinds = { coordination: 'ddb-table', repository: 'ecr-repository', kms: 'kms-key', platformRole: 'iam-role', cellRole: 'iam-role', webExecutionRole: 'iam-role',
  platformRoleBoundary: 'iam-policy', cellRoleBoundary: 'iam-policy', webExecutionRoleBoundary: 'iam-policy', kmsAlias: 'kms-alias' }
const prefix = 'prepared-foundation-base:'
const retainedReasons = { coordination: 'OPERATION_LOCK_AND_INTENT_LEDGER', kms: 'DATA_AND_BACKUP_KEY_CONSUMERS',
  platformRole: 'CLOUDFORMATION_ROLE_CONSUMERS', cellRole: 'CLOUDFORMATION_ROLE_CONSUMERS', webExecutionRole: 'ECS_EXECUTION_ROLE_CONSUMERS' }

export function createPreparedBaseDeletion({ receipt, target, request, creationEvidence }) {
  const base = receipt?.foundationResources
  if (!base) return null
  const resources = { ...base }
  for (const key of ['platformRole', 'cellRole', 'webExecutionRole']) {
    const boundary = base[key]?.boundary
    if (boundary?.id && boundary.ownership === 'exclusive') resources[key + 'Boundary'] = { ...boundary, policyId: boundary.id, id: boundary.arn }
  }
  if (base.kms.ownership === 'exclusive' && base.kms.aliasBound && base.kms.alias !== 'alias/aws/rds' && base.kms.keyManager !== 'AWS') {
    resources.kmsAlias = { ...base.kms, id: base.kms.alias }
  }
  const names = Object.keys(resources)
  const { scope } = target
  const owner = foundationOwner(scope)
  const read = (service, action, input) => request(service, action, input, scope.region)
  const roleKey = 'webExecutionRole'
  const boundaryKey = roleKey + 'Boundary'
  const policyName = 'TechlongPlatformFoundation'
  const approvedRole = Boolean(creationEvidence?.[roleKey] && resources[roleKey]?.ownership === 'exclusive')
  const approvedBoundary = approvedRole && resources[boundaryKey]?.creationApproval === creationEvidence[roleKey]
  const parsePolicy = value => typeof value === 'string' ? JSON.parse(value.startsWith('{') ? value : decodeURIComponent(value)) : value
  function owned(entry, tags) {
    const mapped = Object.fromEntries((tags ?? []).map(row => [row.Key ?? row.key ?? row.TagKey, row.Value ?? row.value ?? row.TagValue]))
    return entry.ownership !== 'exclusive' || mapped['techlong:foundation-owner'] === owner &&
      mapped['techlong:foundation-prepare-approval'] === entry.creationApproval
  }
  function keyOf(item) {
    const key = item.data?.preparedBase
    requireState(names.includes(key) && item.id === prefix + key && item.kind === kinds[key] &&
      item.physicalId === (key === 'coordination' ? resources[key].arn : resources[key].id), 'FOUNDATION_BASE_DELETE_SCOPE')
    return key
  }
  async function probe(key) {
    const entry = resources[key]
    try {
      if (key === 'coordination') {
        const { Table } = await read('dynamodb', 'describe-table', { TableName: entry.name })
        const { Tags } = await read('dynamodb', 'list-tags-of-resource', { ResourceArn: entry.arn })
        requireState(Table?.TableArn === entry.arn && Table.TableId === entry.id && owned(entry, Tags), 'FOUNDATION_BASE_DELETE_IDENTITY')
      } else if (key === 'repository') {
        const { repositories } = await read('ecr', 'describe-repositories', { registryId: scope.account, repositoryNames: [entry.name] })
        const tagResult = await read('ecr', 'list-tags-for-resource', { resourceArn: entry.id })
        requireState(repositories?.length === 1 && repositories[0].repositoryArn === entry.id && owned(entry, tagResult.tags), 'FOUNDATION_BASE_DELETE_IDENTITY')
        const result = await read('ecr', 'describe-images', { registryId: scope.account, repositoryName: entry.name, maxResults: 1 })
        const policy = await read('ecr', 'get-repository-policy', { registryId: scope.account, repositoryName: entry.name }).catch(error => {
          if (error.providerCode === 'RepositoryPolicyNotFoundException') return null
          throw error
        })
        requireState(Array.isArray(result.imageDetails) && (!policy || policy.registryId === scope.account && policy.repositoryName === entry.name),
          'FOUNDATION_BASE_DELETE_INVENTORY')
        const fence = { Version: '2012-10-17', Statement: [{ Sid: 'TechlongRetire' + hash([scope.account, scope.region, scope.stackName]).slice(0, 24),
          Effect: 'Deny', Principal: '*', Action: ['ecr:CompleteLayerUpload', 'ecr:InitiateLayerUpload', 'ecr:PutImage', 'ecr:UploadLayerPart'] }] }
        const fenced = policy !== null && hash(JSON.parse(policy.policyText)) === hash(fence)
        return { state: 'present', empty: result.imageDetails.length === 0 && !result.nextToken, noPolicy: policy === null, fenced }
      } else if (key === 'kms') {
        const { KeyMetadata } = await read('kms', 'describe-key', { KeyId: entry.id })
        if (creationEvidence && entry.ownership === 'shared') {
          requireState(KeyMetadata?.Arn === entry.id && KeyMetadata.KeyId === entry.keyId &&
            ['AWS', 'CUSTOMER'].includes(KeyMetadata.KeyManager), 'FOUNDATION_BASE_DELETE_IDENTITY')
          return { state: 'present' }
        }
        const result = await read('kms', 'list-resource-tags', { KeyId: entry.keyId })
        requireState(KeyMetadata?.Arn === entry.id && KeyMetadata.KeyId === entry.keyId && KeyMetadata.KeyManager === 'CUSTOMER' &&
          owned(entry, result.Tags), 'FOUNDATION_BASE_DELETE_IDENTITY')
      } else if (key === 'kmsAlias') {
        const result = await read('kms', 'list-aliases', { KeyId: entry.keyId })
        requireState(!result.Truncated && Array.isArray(result.Aliases), 'FOUNDATION_BASE_DELETE_INVENTORY')
        const alias = result.Aliases.find(row => row.AliasName === entry.id)
        if (!alias) return { state: 'absent' }
        requireState(alias.TargetKeyId === entry.keyId, 'FOUNDATION_BASE_DELETE_IDENTITY')
      } else if (key.endsWith('Boundary')) {
        const [{ Policy }, { Tags }] = await Promise.all([read('iam', 'get-policy', { PolicyArn: entry.id }),
          read('iam', 'list-policy-tags', { PolicyArn: entry.id })])
        requireState(Policy?.Arn === entry.id && Policy.PolicyId === entry.policyId && owned(entry, Tags), 'FOUNDATION_BASE_DELETE_IDENTITY')
      } else {
        const { Role } = await read('iam', 'get-role', { RoleName: entry.name })
        requireState(Role?.Arn === entry.id && Role.RoleId === entry.roleId && owned(entry, Role.Tags), 'FOUNDATION_BASE_DELETE_IDENTITY')
      }
      return { state: 'present' }
    } catch (error) {
      const missing = { coordination: ['ResourceNotFoundException'], repository: ['RepositoryNotFoundException'], kms: ['NotFoundException'],
        platformRole: ['NoSuchEntity', 'NoSuchEntityException'], cellRole: ['NoSuchEntity', 'NoSuchEntityException'], webExecutionRole: ['NoSuchEntity', 'NoSuchEntityException'] }
      if ((missing[key] ?? (key.endsWith('Boundary') ? ['NoSuchEntity', 'NoSuchEntityException'] : ['NotFoundException'])).includes(error.providerCode)) return { state: 'absent' }
      return { state: 'unknown', code: errorCode(error) }
    }
  }

  async function ecsRoleReferences(allowed, secretArn) {
    const { Regions } = await read('ec2', 'describe-regions', { AllRegions: false })
    requireState(Array.isArray(Regions) && Regions.some(row => row.RegionName === scope.region), 'FOUNDATION_BASE_ROLE_REGIONS_UNCONFIRMED')
    const roles = new Set([resources[roleKey].arn])
    for (const { RegionName } of Regions) {
      for (const status of ['ACTIVE', 'INACTIVE', 'DELETE_IN_PROGRESS']) {
        const seen = new Set()
        let nextToken
        do {
          const response = await request('ecs', 'list-task-definitions', { status, ...(nextToken && { nextToken }) }, RegionName)
          requireState(Array.isArray(response.taskDefinitionArns), 'FOUNDATION_BASE_ROLE_TASK_INVENTORY_UNCONFIRMED')
          for (const arn of response.taskDefinitionArns) {
            const { taskDefinition: task } = await request('ecs', 'describe-task-definition', { taskDefinition: arn }, RegionName)
            requireState(task?.taskDefinitionArn === arn, 'FOUNDATION_BASE_ROLE_TASK_IDENTITY_UNCONFIRMED')
            const secretReference = secretArn && (task.containerDefinitions ?? []).some(container => [
              ...(container.secrets ?? []).map(row => row.valueFrom),
              ...(container.logConfiguration?.secretOptions ?? []).map(row => row.valueFrom),
              container.repositoryCredentials?.credentialsParameter,
            ].some(value => value === secretArn || value?.startsWith(secretArn + ':')))
            if ((roles.has(task.executionRoleArn) || roles.has(task.taskRoleArn) || secretReference) && !allowed.has(arn)) return false
          }
          nextToken = response.nextToken
          requireState(!nextToken || !seen.has(nextToken) && seen.size < 1000, 'FOUNDATION_BASE_ROLE_TASK_INVENTORY_UNCONFIRMED')
          seen.add(nextToken)
        } while (nextToken)
      }
    }
    return true
  }

  async function rolePolicies() {
    const RoleName = resources[roleKey].name
    const [role, inline, attached, profiles] = await Promise.all([
      read('iam', 'get-role', { RoleName }), read('iam', 'list-role-policies', { RoleName }),
      read('iam', 'list-attached-role-policies', { RoleName }), read('iam', 'list-instance-profiles-for-role', { RoleName }),
    ])
    const entry = resources[roleKey]
    requireState(role.Role?.RoleId === entry.roleId && owned(entry, role.Role.Tags) &&
      hash(parsePolicy(role.Role.AssumeRolePolicyDocument)) === entry.trustSha256 &&
      role.Role.PermissionsBoundary?.PermissionsBoundaryArn === entry.boundary?.arn &&
      !inline.IsTruncated && !attached.IsTruncated && !profiles.IsTruncated && Array.isArray(inline.PolicyNames) &&
      inline.PolicyNames.every(name => name === policyName) && Array.isArray(attached.AttachedPolicies) && !attached.AttachedPolicies.length &&
      Array.isArray(profiles.InstanceProfiles) && !profiles.InstanceProfiles.length, 'FOUNDATION_BASE_ROLE_EXTERNAL_POLICY_OR_TRUST')
    if (inline.PolicyNames.length) {
      const result = await read('iam', 'get-role-policy', { RoleName, PolicyName: policyName })
      requireState(result.RoleName === RoleName && result.PolicyName === policyName &&
        hash(parsePolicy(result.PolicyDocument)) === hash(entry.currentPolicy), 'FOUNDATION_BASE_ROLE_POLICY_CHANGED')
    }
    return inline.PolicyNames
  }

  async function canRetireWebRole(ownedItems, secretArn) {
    if (!approvedRole) return false
    const row = await probe(roleKey)
    if (row.state === 'unknown') return false
    if (row.state === 'present') await rolePolicies()
    return ecsRoleReferences(new Set(ownedItems.filter(item => item.kind === 'ecs-task-definition').map(item => item.physicalId)), secretArn)
  }

  async function boundaryVersions(allowRole) {
    const PolicyArn = resources[boundaryKey].arn
    for (const PolicyUsageFilter of ['PermissionsPolicy', 'PermissionsBoundary']) {
      const page = await read('iam', 'list-entities-for-policy', { PolicyArn, PolicyUsageFilter })
      requireState(!page.IsTruncated && ['PolicyRoles', 'PolicyUsers', 'PolicyGroups'].every(key => Array.isArray(page[key])) &&
        !page.PolicyUsers.length && !page.PolicyGroups.length && page.PolicyRoles.every(row => allowRole &&
          row.RoleName === resources[roleKey].name && row.RoleId === resources[roleKey].roleId), 'FOUNDATION_BASE_BOUNDARY_EXTERNAL_CONSUMER')
    }
    const result = await read('iam', 'list-policy-versions', { PolicyArn })
    requireState(!result.IsTruncated && Array.isArray(result.Versions) && result.Versions.filter(row => row.IsDefaultVersion).length === 1 &&
      result.Versions.every(row => /^v\d+$/.test(row.VersionId)), 'FOUNDATION_BASE_BOUNDARY_VERSIONS_UNCONFIRMED')
    const defaultVersionId = result.Versions.find(row => row.IsDefaultVersion).VersionId
    const { PolicyVersion } = await read('iam', 'get-policy-version', { PolicyArn, VersionId: defaultVersionId })
    requireState(PolicyVersion?.VersionId === defaultVersionId && PolicyVersion.IsDefaultVersion === true &&
      hash(parsePolicy(PolicyVersion.Document)) === hash(resources[boundaryKey].document), 'FOUNDATION_BASE_BOUNDARY_DOCUMENT_CHANGED')
    return { defaultVersionId, versionIds: result.Versions.filter(row => !row.IsDefaultVersion).map(row => row.VersionId).sort() }
  }

  async function append(inventory, previousObjects = []) {
    const objects = []
    let roleDeletion = false
    let boundaryDeletion = false
    let boundaryBinding
    if (approvedRole) {
      try {
        roleDeletion = await canRetireWebRole(inventory.objects.filter(item => item.ownership === 'exclusive' && item.action !== 'retain'))
        if (approvedBoundary && roleDeletion && (await probe(boundaryKey)).state === 'present') {
          boundaryBinding = await boundaryVersions(true)
          const prior = previousObjects.find(item => item.id === prefix + boundaryKey)?.data?.boundaryBinding
          if (prior) {
            requireState(prior.defaultVersionId === boundaryBinding.defaultVersionId &&
              boundaryBinding.versionIds.every(id => prior.versionIds.includes(id)), 'FOUNDATION_BASE_BOUNDARY_VERSIONS_CHANGED')
            boundaryBinding = prior
          }
          boundaryDeletion = true
        } else if (approvedBoundary && roleDeletion) {
          boundaryDeletion = (await probe(boundaryKey)).state === 'absent'
          boundaryBinding = previousObjects.find(item => item.id === prefix + boundaryKey)?.data?.boundaryBinding
        }
      } catch (error) { inventory.blockers.push({ id: prefix + roleKey, code: errorCode(error) }) }
    }
    for (const key of names) {
      const entry = resources[key]
      // Existing explicitly shared references are already covered by the normal shared-resource readback.
      if (entry.ownership === 'shared' && creationEvidence === undefined || !entry.id) continue
      const row = await probe(key)
      if (row.state === 'unknown') inventory.blockers.push({ id: prefix + key, code: row.code })
      if (creationEvidence && row.state === 'absent' && !previousObjects.some(item => item.id === prefix + key)) continue
      const deletable = key === roleKey && roleDeletion || key === boundaryKey && boundaryDeletion ||
        key === 'repository' && entry.origin === 'created' && (creationEvidence === undefined || creationEvidence.repository) &&
        (row.state === 'absent' || row.empty && (row.noPolicy || row.fenced))
      const physicalId = key === 'coordination' ? entry.arn : entry.id
      const item = { id: prefix + key, kind: kinds[key], region: scope.region, physicalId,
        ownership: entry.ownership === 'shared' ? 'shared-association' : 'exclusive', action: deletable ? 'delete' : 'retain', consumers: [],
        after: deletable ? [...inventory.objects.filter(item => item.action === 'delete' && item.kind === 'stack').map(item => item.id),
          ...(key === boundaryKey && objects.some(item => item.id === prefix + roleKey) ? [prefix + roleKey] : [])] : [],
        evidence: ['foundation-preparation:' + hash([owner, key, entry.id, entry.creationApproval])],
        data: { preparedBase: key, ...(key === boundaryKey && boundaryBinding && { boundaryBinding }) }, ...(deletable ? {} : { observation: { disposition: entry.ownership === 'shared' ? 'EXTERNAL_SHARED_RESOURCE' : retainedReasons[key] ??
          (key.endsWith('Boundary') ? 'ROLE_BOUNDARY_DEPENDENCY' : key === 'kmsAlias' ? 'KMS_KEY_DEPENDENCY' : 'ECR_IMAGES_OR_POLICY_PRESENT') } }) }
      const previous = inventory.objects.find(other => other.physicalId === physicalId && other.region === scope.region)
      // The RDS inventory already accounts for the AWS-managed key. An
      // upgrade can pin its ARN after the native-default key materializes.
      const sameManagedRdsKey = key === 'kms' && entry.keyManager === 'AWS' && entry.alias === 'alias/aws/rds' &&
        entry.ownership === 'shared' && item.action === 'retain' && previous?.kind === 'kms-key' &&
        previous.action === 'history' && previous.data.keyManager === 'AWS' && previous.data.keyId === entry.keyId
      requireState(!previous || previous.action === 'retain' && item.action === 'retain' || sameManagedRdsKey,
        'FOUNDATION_BASE_DUPLICATE_DELETE_CLAIM')
      if (previous) continue
      objects.push(item)
    }
    inventory.objects.push(...objects)
    inventory.coverage.preparedBase = objects.map(({ id, kind, physicalId, action, ownership, observation }) =>
      ({ id, kind, physicalId, action, ownership, ...(observation && { reason: observation.disposition }) }))
    if (inventory.blockers.some(row => row.blocking !== false)) inventory.coverage.complete = false
  }
  const isPrepared = item => Object.hasOwn(item.data ?? {}, 'preparedBase')
  return { append, isPrepared, canRetireWebRole, observeWebRole: () => approvedRole ? probe(roleKey) : { state: 'unknown' },
    exclusiveChecks: resources.repository.ownership === 'exclusive' ? ['repository'] : [],
    handlesRemoval: item => isPrepared(item) && item.action === 'delete',
    observe: item => probe(keyOf(item)), async remove(item, { writeOnce }) {
      const key = keyOf(item)
      const result = await probe(key)
      if (key === roleKey && approvedRole) {
        requireState(result.state === 'present' && await canRetireWebRole([]), 'FOUNDATION_BASE_ROLE_IN_USE')
        const RoleName = resources[key].name
        for (const PolicyName of await rolePolicies()) {
          const input = { RoleName, PolicyName }
          await writeOnce(item.id + ':inline:' + PolicyName, input, () => read('iam', 'delete-role-policy', input))
        }
        const input = { RoleName }
        return writeOnce(item.id, input, () => read('iam', 'delete-role', input))
      }
      if (key === boundaryKey && approvedBoundary) {
        requireState(result.state === 'present' && (await probe(roleKey)).state === 'absent', 'FOUNDATION_BASE_ROLE_IN_USE')
        const PolicyArn = resources[key].arn
        const versionReadback = await boundaryVersions(false)
        requireState(versionReadback.defaultVersionId === item.data.boundaryBinding?.defaultVersionId &&
          versionReadback.versionIds.every(id => item.data.boundaryBinding.versionIds.includes(id)), 'FOUNDATION_BASE_BOUNDARY_VERSIONS_CHANGED')
        for (const VersionId of versionReadback.versionIds) {
          const input = { PolicyArn, VersionId }
          await writeOnce(item.id + ':version:' + VersionId, input, () => read('iam', 'delete-policy-version', input))
        }
        return writeOnce(item.id, { PolicyArn }, () => read('iam', 'delete-policy', { PolicyArn }))
      }
      requireState(key === 'repository' && resources[key].ownership === 'exclusive' && resources[key].origin === 'created' &&
        result.state === 'present' && result.empty && result.fenced, 'FOUNDATION_BASE_REPOSITORY_IN_USE')
      const input = { registryId: scope.account, repositoryName: resources[key].name, force: false }
      return writeOnce(item.id, input, () => request('ecr', 'delete-repository', input, scope.region))
    } }
}
