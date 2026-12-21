import { foundationOwner } from './foundation-prepare-receipt.mjs'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'

const kinds = { coordination: 'ddb-table', repository: 'ecr-repository', kms: 'kms-key', platformRole: 'iam-role', cellRole: 'iam-role', webExecutionRole: 'iam-role',
  platformRoleBoundary: 'iam-policy', cellRoleBoundary: 'iam-policy', webExecutionRoleBoundary: 'iam-policy', kmsAlias: 'kms-alias' }
const prefix = 'prepared-foundation-base:'
const retainedReasons = { coordination: 'OPERATION_LOCK_AND_INTENT_LEDGER', kms: 'DATA_AND_BACKUP_KEY_CONSUMERS',
  platformRole: 'CLOUDFORMATION_ROLE_CONSUMERS', cellRole: 'CLOUDFORMATION_ROLE_CONSUMERS', webExecutionRole: 'ECS_EXECUTION_ROLE_CONSUMERS' }

export function createPreparedBaseDeletion({ receipt, target, request }) {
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
  async function append(inventory) {
    const objects = []
    for (const key of names) {
      const entry = resources[key]
      // Existing explicitly shared references are already covered by the normal shared-resource readback.
      if (entry.ownership === 'shared') continue
      const row = await probe(key)
      if (row.state === 'unknown') inventory.blockers.push({ id: prefix + key, code: row.code })
      const deletable = key === 'repository' && entry.origin === 'created' && (row.state === 'absent' || row.empty && (row.noPolicy || row.fenced))
      const physicalId = key === 'coordination' ? entry.arn : entry.id
      const item = { id: prefix + key, kind: kinds[key], region: scope.region, physicalId,
        ownership: 'exclusive', action: deletable ? 'delete' : 'retain', consumers: [],
        after: deletable ? inventory.objects.filter(item => item.action === 'delete' && item.kind === 'stack').map(item => item.id) : [],
        evidence: ['foundation-preparation:' + hash([owner, key, entry.id, entry.creationApproval])],
        data: { preparedBase: key }, ...(deletable ? {} : { observation: { disposition: retainedReasons[key] ??
          (key.endsWith('Boundary') ? 'ROLE_BOUNDARY_DEPENDENCY' : key === 'kmsAlias' ? 'KMS_KEY_DEPENDENCY' : 'ECR_IMAGES_OR_POLICY_PRESENT') } }) }
      const previous = inventory.objects.find(other => other.physicalId === physicalId && other.region === scope.region)
      requireState(!previous || previous.action === 'retain' && item.action === 'retain', 'FOUNDATION_BASE_DUPLICATE_DELETE_CLAIM')
      if (previous) continue
      objects.push(item)
    }
    inventory.objects.push(...objects)
    inventory.coverage.preparedBase = objects.map(({ id, kind, physicalId, action, ownership, observation }) =>
      ({ id, kind, physicalId, action, ownership, ...(observation && { reason: observation.disposition }) }))
    if (inventory.blockers.some(row => row.blocking !== false)) inventory.coverage.complete = false
  }
  const isPrepared = item => Object.hasOwn(item.data ?? {}, 'preparedBase')
  return { append, isPrepared, exclusiveChecks: resources.repository.ownership === 'exclusive' ? ['repository'] : [],
    handlesRemoval: item => isPrepared(item) && item.action === 'delete',
    observe: item => probe(keyOf(item)), async remove(item, { writeOnce }) {
      const key = keyOf(item)
      const result = await probe(key)
      requireState(key === 'repository' && resources[key].ownership === 'exclusive' && resources[key].origin === 'created' &&
        result.state === 'present' && result.empty && result.fenced, 'FOUNDATION_BASE_REPOSITORY_IN_USE')
      const input = { registryId: scope.account, repositoryName: resources[key].name, force: false }
      return writeOnce(item.id, input, () => request('ecr', 'delete-repository', input, scope.region))
    } }
}
