import { hash } from '../temporary-idle/environment-cfn.mjs'
import { foundationOwner } from './foundation-prepare-receipt.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'
import { renderFoundationWebExecutionPolicy } from '../aws-sandbox/first-open-web-iam-candidate.mjs'
import { defaultRdsKeyAlias, readRdsEncryptionKey, usesDefaultRdsKey } from './rds-encryption-key.mjs'
import { foundationIdentityTags } from './foundation-bootstrap-discovery.mjs'
import { foundationRoleTrust, inspectFoundationRoleTrust } from './foundation-iam-trust.mjs'
import { checkTargetWebRole } from './permanent-target-cloud.mjs'
import { targetOwnsStack } from './permanent-target.mjs'

const ownerTag = 'techlong:foundation-owner'
const approvalTag = 'techlong:foundation-prepare-approval'
const validDigest = /^[a-f0-9]{64}$/
const policyName = 'TechlongPlatformFoundation'
export const foundationBaseKeys = target => ['coordination', 'repository', 'kms', ...['platform', 'cell'].filter(key => target.mode === 'update' && target.roles[key]).map(key => key + 'Role'), 'webExecutionRole']

const issue = (field, code, reason, solution) => ({ field, code, reason, solution })
function check(condition, field, code, reason, solution = '核对目标环境的资源归属、配置及执行权限后重新预览。') {
  if (!condition) throw Object.assign(Error(code), { issue: issue(field, code, reason, solution) })
}
const absent = code => error => {
  if (code.includes(error.providerCode)) return null
  throw error
}
const document = value => typeof value === 'string' ? JSON.parse(decodeURIComponent(value)) : value
const equal = (left, right) => hash(left) === hash(right)
const planned = (fields = {}) => ({ disposition: 'create', ownership: 'exclusive', id: null, ...fields })
const existing = (fields = {}) => ({ disposition: 'reuse', ...fields })

function policyStatements(value) {
  const statements = [value?.Statement].flat()
  if (!statements.length || statements.some(row => !row || typeof row !== 'object')) throw Error('FOUNDATION_IAM_POLICY_DOCUMENT_INVALID')
  return statements
}

function boundaryFor(region) {
  return { Version: '2012-10-17', Statement: [{ Effect: 'Allow',
    Action: ['ecr:BatchCheckLayerAvailability', 'ecr:BatchGetImage', 'ecr:GetAuthorizationToken', 'ecr:GetDownloadUrlForLayer', 'kms:Decrypt', 'secretsmanager:GetSecretValue'],
    Resource: '*', Condition: { StringEquals: { 'aws:RequestedRegion': region } } }] }
}

// The new CA's ARN suffix is assigned by Secrets Manager. The reviewed plan
// binds only the exact approved CA creation; no wildcard Secret grant is used.
export function foundationWebPolicy(target, secrets, ca, stripe = {}, heldStripePins = []) {
  const { scope: { account, region }, repository } = target
  const prospective = ca?.disposition === 'create'
  const caArn = 'arn:aws:secretsmanager:' + region + ':' + account + ':secret:foundation-ca-placeholder-000000'
  const caVersion = '00000000-0000-4000-8000-000000000000'
  const caPin = prospective ? { arn: caArn, versionId: caVersion, ...(ca.kmsKeyArn && { kmsKeyArn: ca.kmsKeyArn }) } :
    ca?.id ? { arn: ca.id, versionId: ca.versionId, ...(ca.kmsKeyArn && { kmsKeyArn: ca.kmsKeyArn }) } : null
  const placeholders = Object.entries(stripe).filter(([, row]) => row.disposition !== 'reuse').map(([key, row], index) => ({
    key, arn: row.arn ?? `arn:aws:secretsmanager:${region}:${account}:secret:foundation-stripe-placeholder-${index}-000000`,
    versionId: `ffffffff-ffff-ffff-ffff-00000000000${index}`, created: !row.arn,
    ...(row.kmsKeyArn && { kmsKeyArn: row.kmsKeyArn }),
  }))
  const pins = [...secrets, ...heldStripePins, ...placeholders, ...(caPin ? [caPin] : [])]
  const policy = renderFoundationWebExecutionPolicy({ account, region, repository, secrets: pins,
    versionOverlap: [...Object.values(stripe).map(row => row.arn), ...Object.values(target.stripe?.previous ?? {}).map(pin => pin.arn),
      ...heldStripePins.map(pin => pin.arn)].filter(Boolean) })
  let encoded = JSON.stringify(policy)
  if (prospective) encoded = encoded.replaceAll(caArn, '@CA_ARN@').replaceAll(caVersion, '@CA_VERSION@')
  for (const row of placeholders) {
    if (row.created) encoded = encoded.replaceAll(row.arn, `@STRIPE_ARN_${row.key}@`)
    encoded = encoded.replaceAll(row.versionId, `@STRIPE_VERSION_${row.key}@`)
  }
  return { template: JSON.parse(encoded), pins: [...secrets, ...heldStripePins, ...(!prospective && caPin ? [caPin] : [])], prospective, placeholders }
}

function boundWebPolicy(template, ca, stripe = {}) {
  let encoded = JSON.stringify(template)
  if (encoded.includes('@CA_ARN@')) {
    requireState(ca?.id && ca.versionId, 'FOUNDATION_WEB_CA_BINDING_REQUIRED')
    encoded = encoded.replaceAll('@CA_ARN@', ca.id).replaceAll('@CA_VERSION@', ca.versionId)
  }
  for (const [key, pin] of Object.entries(stripe)) {
    encoded = encoded.replaceAll(`@STRIPE_ARN_${key}@`, pin.arn).replaceAll(`@STRIPE_VERSION_${key}@`, pin.versionId)
  }
  const policy = JSON.parse(encoded)
  for (const statement of policy.Statement) {
    const versions = statement.Condition?.StringEquals?.['secretsmanager:VersionId']
    if (Array.isArray(versions)) versions.sort()
  }
  return policy
}

export function createFoundationBase({ target, request, write, approval, journal, webPolicy, requireOwnedWebRole = false }) {
  const { scope, names, repository, rds, roles } = target
  const owner = foundationOwner(scope)
  const region = scope.region, account = scope.account
  const tableArn = `arn:aws:dynamodb:${region}:${account}:table/${names.coordination}`
  const repositoryArn = `arn:aws:ecr:${region}:${account}:repository/${repository}`
  const alias = `alias/${target.names.platform}-rds`
  const tags = () => [{ Key: ownerTag, Value: owner }, { Key: approvalTag, Value: approval }, ...foundationIdentityTags(target)]
  const read = (service, action, input) => request(service, action, input)
  const mutation = (step, service, action, input) => write(step, service, action, input)
  const keys = foundationBaseKeys(target)
  const roleKeys = keys.filter(key => key.endsWith('Role')).map(key => key.slice(0, -4))
  function provenance(rows, field, explicit) {
    check(Array.isArray(rows), field, 'FOUNDATION_BASE_TAGS_UNCONFIRMED', '资源标签未完整返回。')
    const normalized = Object.fromEntries(rows.map(row => [row.Key ?? row.key ?? row.TagKey, row.Value ?? row.value ?? row.TagValue]))
    check(Object.keys(normalized).length === rows.length && (!normalized[ownerTag] || normalized[ownerTag] === owner), field,
      'FOUNDATION_BASE_OWNER_CONFLICT', '资源属于其他环境或标签不唯一。')
    check(explicit || normalized[ownerTag] === owner, field, 'FOUNDATION_BASE_OWNER_UNCONFIRMED', '同名资源没有本环境归属证据。')
    const creationApproval = normalized[approvalTag]
    check(!creationApproval || normalized[ownerTag] === owner && validDigest.test(creationApproval), field, 'FOUNDATION_BASE_PROVENANCE', '资源创建证明无效。')
    return { ownership: creationApproval ? 'exclusive' : 'shared', ...(creationApproval && { creationApproval }) }
  }
  function noReplacement(field) {
    check(target.mode === 'install', field, 'FOUNDATION_BASE_UPDATE_BINDING_LOST', '已部署环境的资源绑定已丢失，需独立恢复。')
  }
  async function coordination() {
    const field = 'coordinationTableId'
    const result = await read('dynamodb', 'describe-table', { TableName: names.coordination }).catch(absent(['ResourceNotFoundException']))
    if (!result) { noReplacement(field); return planned({ arn: tableArn, name: names.coordination, stalePin: target.coordinationTableId ?? null }) }
    const { Table: row } = result
    check(row?.TableArn === tableArn && row.TableName === names.coordination && row.TableId &&
      row.KeySchema?.length === 1 && row.KeySchema[0].AttributeName === 'operationKey' && row.KeySchema[0].KeyType === 'HASH' &&
      row.AttributeDefinitions?.some(item => item.AttributeName === 'operationKey' && item.AttributeType === 'S'), field,
    'FOUNDATION_COORDINATION_SCHEMA', '协调表 ARN、主键或属性类型不符合要求。')
    const t = await read('dynamodb', 'list-tags-of-resource', { ResourceArn: tableArn })
    const p = provenance(t.Tags, field, target.coordinationTableId === row.TableId)
    check(!t.NextToken && (row.TableStatus === 'ACTIVE' || row.TableStatus === 'CREATING' && p.creationApproval === approval), field,
      'FOUNDATION_COORDINATION_STATUS', '协调表尚未就绪或标签不完整。')
    check(!target.coordinationTableId || target.coordinationTableId === row.TableId || target.mode === 'install' && p.creationApproval === approval,
      field, 'FOUNDATION_COORDINATION_ID_CHANGED', '同名协调表的物理 TableId 已变化。')
    return existing({ id: row.TableId, arn: tableArn, name: names.coordination, status: row.TableStatus, ...p })
  }
  async function ecr() {
    const field = 'repository'
    const result = await read('ecr', 'describe-repositories', { registryId: account, repositoryNames: [repository] }).catch(absent(['RepositoryNotFoundException']))
    if (!result) { noReplacement(field); return planned({ arn: repositoryArn, name: repository, imageAvailable: false }) }
    const [row] = result.repositories ?? []
    check(result.repositories?.length === 1 && row.repositoryArn === repositoryArn && row.registryId === account && row.repositoryName === repository &&
      row.imageTagMutability === 'IMMUTABLE' && row.imageScanningConfiguration?.scanOnPush === true && ['AES256', 'KMS'].includes(row.encryptionConfiguration?.encryptionType),
      field, 'FOUNDATION_ECR_CONFIGURATION', 'ECR 归属、不可变标签、扫描或加密设置不符。')
    const tagResult = await read('ecr', 'list-tags-for-resource', { resourceArn: repositoryArn })
    const p = provenance(tagResult.tags, field, Boolean(target.coordinationTableId))
    const images = await read('ecr', 'describe-images', { registryId: account, repositoryName: repository, maxResults: 1 })
    check(Array.isArray(images.imageDetails), field, 'FOUNDATION_ECR_IMAGES_UNCONFIRMED', 'ECR 镜像清册未返回。')
    return existing({ id: repositoryArn, arn: repositoryArn, name: repository, imageAvailable: images.imageDetails.length > 0,
      ...(row.createdAt !== undefined && { createdAt: row.createdAt }), ...p })
  }
  async function kms() {
    const field = 'rds.kmsKeyArn'
    const pinned = rds.kmsKeyArn
    let actualArn
    if (target.mode === 'update') {
      const { DBInstances } = await read('rds', 'describe-db-instances', { DBInstanceIdentifier: rds.identifier })
      const [db] = DBInstances ?? []
      check(DBInstances?.length === 1 && db.DBInstanceIdentifier === rds.identifier && db.StorageEncrypted === true &&
        typeof db.KmsKeyId === 'string', field, 'FOUNDATION_RDS_ENCRYPTION_UNCONFIRMED', '现有数据库的加密绑定未核实。')
      actualArn = db.KmsKeyId
    }
    if (usesDefaultRdsKey(rds)) {
      const key = await readRdsEncryptionKey(read, scope, rds, { allowAbsent: target.mode === 'install', actualArn })
      return key ? existing({ id: key.Arn, keyId: key.KeyId, alias: defaultRdsKeyAlias, aliasBound: true,
        keyManager: 'AWS', ownership: 'shared' }) : { disposition: 'default', id: null, alias: defaultRdsKeyAlias,
        keyManager: 'AWS', ownership: 'shared' }
    }
    const result = await read('kms', 'describe-key', { KeyId: pinned }).catch(absent(['NotFoundException']))
    check(result, field, 'FOUNDATION_KMS_EXPLICIT_KEY_MISSING', '指定的加密密钥不存在，不能自动替换。',
      '确认原数据库密钥；全新安装可明确选择 AWS 托管默认加密。')
    const row = result.KeyMetadata
    check(row?.AWSAccountId === account && row.Arn?.startsWith(`arn:aws:kms:${region}:${account}:key/`) && row.Arn.endsWith('/' + row.KeyId) && row.KeyUsage === 'ENCRYPT_DECRYPT' &&
      row.KeySpec === 'SYMMETRIC_DEFAULT' && row.KeyState === 'Enabled' && row.Enabled === true, field, 'FOUNDATION_KMS_CONFIGURATION', '密钥区、账号、用途或状态不符合要求。')
    check(row.Arn === pinned && (!actualArn || row.Arn === actualArn) && ['AWS', 'CUSTOMER'].includes(row.KeyManager) &&
      (rds.kmsMode !== 'customer-managed' || row.KeyManager === 'CUSTOMER'),
      field, 'FOUNDATION_KMS_CONFIGURATION', '实际密钥与明确指定的 ARN 或管理类型不符。')
    if (row.KeyManager === 'AWS') {
      await readRdsEncryptionKey(read, scope, rds)
      return existing({ id: row.Arn, keyId: row.KeyId, alias: defaultRdsKeyAlias, aliasBound: true,
        keyManager: 'AWS', ownership: 'shared' })
    }
    const p = provenance((await read('kms', 'list-resource-tags', { KeyId: row.KeyId })).Tags, field, pinned === row.Arn)
    const aliases = await read('kms', 'list-aliases', { KeyId: row.KeyId })
    check(Array.isArray(aliases.Aliases) && !aliases.Truncated, field, 'FOUNDATION_KMS_ALIASES', '密钥别名清册未完整返回。')
    const aliasBound = aliases.Aliases.some(item => item.AliasName === alias && item.TargetKeyId === row.KeyId)
    const policy = await read('kms', 'get-key-policy', { KeyId: row.KeyId, PolicyName: 'default' })
    const statements = document(policy.Policy)?.Statement
    check(Array.isArray(statements) && statements.some(item => item.Effect === 'Allow' &&
      [item.Principal?.AWS].flat().includes(`arn:aws:iam::${account}:root`) &&
      [item.Action].flat().some(action => ['kms:*', 'kms:CreateGrant'].includes(action))),
    field, 'FOUNDATION_KMS_POLICY', 'KMS 密钥没有可核实的账户 IAM 授权。')
    return existing({ id: row.Arn, keyId: row.KeyId, alias, aliasBound, keyManager: row.KeyManager, policySha256: hash(document(policy.Policy)), ...p })
  }
  async function role(key) {
    const field = `roles.${key}`, roleArn = roles[key], name = roleArn.split('/').at(-1)
    const result = await read('iam', 'get-role', { RoleName: name }).catch(absent(['NoSuchEntity', 'NoSuchEntityException']))
    const runtime = key === 'webExecution'
    if (!runtime) {
      // CloudFormation persists a service role on existing stacks. Verify the
      // actual stack and service trust; never assign, expand or replace it.
      const { Stacks } = await read('cloudformation', 'describe-stacks', { StackName: target.stackIds[key] })
      check(Stacks?.length === 1 && targetOwnsStack(target, key, Stacks[0]), field,
        'FOUNDATION_LEGACY_STACK_ROLE_BINDING', '历史 CloudFormation 服务角色与实际栈绑定不符。')
      check(result?.Role?.Arn === roleArn && result.Role.RoleId, field, 'FOUNDATION_IAM_ROLE_ID', '历史栈服务角色无法核实。')
      const inspected = inspectFoundationRoleTrust(result.Role.AssumeRolePolicyDocument, target, key)
      check(inspected.compatible, field, 'FOUNDATION_IAM_TRUST', inspected.reason)
      return existing({ id: roleArn, arn: roleArn, name, roleId: result.Role.RoleId,
        trust: inspected.policy, trustMode: inspected.mode, trustSha256: inspected.sha256, ownership: 'shared', boundStackId: target.stackIds[key] })
    }
    const template = webPolicy.template, trust = foundationRoleTrust(target, key)
    const boundaryName = `${name}-foundation-boundary`
    const boundaryArn = `arn:aws:iam::${account}:policy/${boundaryName}`
    const boundaryDocument = boundaryFor(region)
    const inspectBoundary = async () => {
      const response = await read('iam', 'get-policy', { PolicyArn: boundaryArn }).catch(absent(['NoSuchEntity', 'NoSuchEntityException']))
      if (!response) return { disposition: 'create', arn: boundaryArn, name: boundaryName, document: boundaryDocument }
      const row = response.Policy
      check(row?.Arn === boundaryArn && row.PolicyId && row.DefaultVersionId, field, 'FOUNDATION_IAM_BOUNDARY_ID', '权限边界身份无法验证。')
      const tagsResult = await read('iam', 'list-policy-tags', { PolicyArn: boundaryArn })
      const p = provenance(tagsResult.Tags, field, false)
      const version = await read('iam', 'get-policy-version', { PolicyArn: boundaryArn, VersionId: row.DefaultVersionId })
      check(!tagsResult.IsTruncated && equal(document(version.PolicyVersion?.Document), boundaryDocument), field,
        'FOUNDATION_IAM_BOUNDARY_POLICY_CHANGED', '当前权限边界与候选权限范围不符，不能自动扩权。')
      return { disposition: 'reuse', arn: boundaryArn, name: boundaryName, document: boundaryDocument, id: row.PolicyId, ...p }
    }
    if (!result) { noReplacement(field); return planned({ arn: roleArn, name, trust, policyTemplate: template, boundary: await inspectBoundary() }) }
    const row = result.Role
    check(row?.Arn === roleArn && row.RoleName === name && row.RoleId, field, 'FOUNDATION_IAM_ROLE_ID', 'IAM 角色 ARN 或物理身份不符合目标。')
    const inspected = inspectFoundationRoleTrust(row.AssumeRolePolicyDocument, target, key)
    check(inspected.compatible, field, 'FOUNDATION_IAM_TRUST', inspected.reason)
    const p = provenance(row.Tags ?? [], field, !requireOwnedWebRole && Boolean(target.coordinationTableId))
    const [inline, attachments] = await Promise.all([read('iam', 'list-role-policies', { RoleName: name }),
      read('iam', 'list-attached-role-policies', { RoleName: name })])
    check(Array.isArray(inline.PolicyNames) && Array.isArray(attachments.AttachedPolicies) && !inline.IsTruncated && !attachments.IsTruncated,
      field, 'FOUNDATION_IAM_POLICY_INVENTORY', 'IAM 策略清册不完整。')
    const policy = inline.PolicyNames.includes(policyName) ? await read('iam', 'get-role-policy', { RoleName: name, PolicyName: policyName }) : null
    check(p.ownership !== 'exclusive' || attachments.AttachedPolicies.length === 0 && inline.PolicyNames.every(value => value === policyName),
      field, 'FOUNDATION_IAM_FOREIGN_POLICY', '独占角色上存在非本工具管理的策略，需单独审核。')
    const boundary = p.ownership === 'exclusive' ? await inspectBoundary() : undefined
    check(!boundary || boundary.disposition === 'reuse' && row.PermissionsBoundary?.PermissionsBoundaryArn === boundary.arn,
      field, 'FOUNDATION_IAM_BOUNDARY_MISSING', '独占角色缺失已核实的权限边界。')
    const policyInventory = { inlinePolicies: [...inline.PolicyNames].sort(), attachedPolicies: attachments.AttachedPolicies.map(row => row.PolicyArn).sort(),
      permissionsBoundaryArn: row.PermissionsBoundary?.PermissionsBoundaryArn ?? null }
    if (p.ownership === 'shared') {
      const policies = []
      const inspectManaged = async PolicyArn => {
        const { Policy } = await read('iam', 'get-policy', { PolicyArn })
        check(Policy?.Arn === PolicyArn && Policy.DefaultVersionId, field, 'FOUNDATION_IAM_POLICY_ID', '已附加策略版本无法核实。')
        const { PolicyVersion } = await read('iam', 'get-policy-version', { PolicyArn, VersionId: Policy.DefaultVersionId })
        check(PolicyVersion && (!PolicyVersion.VersionId || PolicyVersion.VersionId === Policy.DefaultVersionId), field,
          'FOUNDATION_IAM_POLICY_ID', '已附加策略回读版本不符。')
        return { reference: PolicyArn, version: Policy.DefaultVersionId, document: document(PolicyVersion.Document) }
      }
      const reads = await Promise.allSettled([
        ...policyInventory.inlinePolicies.map(async PolicyName => ({ reference: PolicyName,
          document: document((PolicyName === policyName && policy ? policy : await read('iam', 'get-role-policy', { RoleName: name, PolicyName })).PolicyDocument) })),
        ...[...new Set([...policyInventory.attachedPolicies, policyInventory.permissionsBoundaryArn].filter(Boolean))].map(inspectManaged),
      ])
      for (const item of reads) if (item.status === 'fulfilled') {
        const statements = policyStatements(item.value.document)
        check(item.value.reference === policyInventory.permissionsBoundaryArn || !statements.some(row => row.Effect === 'Allow' && (row.NotAction !== undefined ||
          [row.Action].flat().some(action => action === '*' || /^(iam|sts|secretsmanager|kms|ec2|cloudformation):\*$/i.test(action)))),
        field, 'FOUNDATION_WEB_ROLE_OVERBROAD_POLICY', '已有 Web 执行角色含管理权限或服务全权限，需核对隔离。')
        policies.push(item.value)
      }
      policyInventory.documentsComplete = policies.length === reads.length
      check(policyInventory.documentsComplete, field, 'FOUNDATION_WEB_ROLE_POLICY_UNCONFIRMED', '已有 Web 执行角色的策略清册无法完整核实。')
      policyInventory.documents = policies.map(({ reference, version, document }) => ({ reference, ...(version && { version }), sha256: hash(document) }))

    }
    return existing({ id: roleArn, roleId: row.RoleId, name, arn: roleArn, trust: inspected.policy, trustMode: inspected.mode,
      trustSha256: inspected.sha256, policyTemplate: template,
      policyInventory, policyInventorySha256: hash(policyInventory),
      policySha256: policy ? hash(document(policy.PolicyDocument)) : null,
      ...(policy && p.ownership === 'exclusive' && { currentPolicy: document(policy.PolicyDocument) }), ...(boundary && { boundary }), ...p })
  }
  const readers = { coordination, repository: ecr, kms, ...Object.fromEntries(roleKeys.map(key => [key + 'Role', () => role(key)])) }
  async function discover() {
    const result = {}, issues = []
    const settled = await Promise.allSettled(keys.map(key => readers[key]()))
    for (const [index, observed] of settled.entries()) {
      const key = keys[index]
      if (observed.status === 'fulfilled') result[key] = observed.value
      else {
        result[key] = { disposition: 'blocked', id: null }
        issues.push({ ...(observed.reason.issue ?? issue(key, errorCode(observed.reason), '资源读取或验证失败。', '核对目标权限及该资源后重新预览。')),
          ...(observed.reason.awsDiagnostic && { aws: observed.reason.awsDiagnostic }) })
      }
    }
    return { resources: result, issues }
  }
  async function permissions(resources, ca) {
    const row = resources.webExecutionRole
    if (!row || row.disposition === 'blocked') return []
    if (row.ownership === 'exclusive') {
      const fullPolicy = boundWebPolicy(row.policyTemplate, ca?.id ? ca : webPolicy.prospective ?
        { id: 'arn:aws:secretsmanager:' + region + ':' + account + ':secret:' + (ca?.name ?? 'foundation-ca') + '-000000', versionId: '0'.repeat(64) } : null)
      if (JSON.stringify(fullPolicy).length > 10240) return [issue('roles.webExecution', 'FOUNDATION_IAM_POLICY_SIZE',
        'Web 执行角色的运行策略超过内联容量。', '核对实际任务引用的固定 Secret。')]
      return []
    }
    // A shared role is not modified by preparation. Verify only the actual
    // ECS runtime requests; the operator's admin rights are irrelevant here.
    if (webPolicy.placeholders.length) return [issue('roles.webExecution', 'WEB_SECRET_VERSION_PERMISSION',
      '共享 Web 执行角色缺少待创建的固定版本授权。', '请使用具有已核验权限的独立执行身份。')]
    try {
      await checkTargetWebRole(read, target, runtimePins(ca), null)
      return []
    } catch (error) {
      return [issue('roles.webExecution', errorCode(error), 'Web 执行身份的 ECR 或固定 Secret 访问无法确认。',
        '核对该运行角色的准确资源权限，保持管理员与运行角色隔离。')]
    }
  }
  function runtimePins(ca) {
    return [...webPolicy.pins, ...(webPolicy.prospective && ca?.id ?
      [{ arn: ca.id, versionId: ca.versionId, ...(ca.kmsKeyArn && { kmsKeyArn: ca.kmsKeyArn }) }] : [])]
  }
  function reviewed(key, before, after) {
    const field = `foundation.${key}`
    const creation = `base-create-${key}`
    const nativeAliasAppeared = key === 'kms' && before?.disposition === 'default' && after?.disposition === 'reuse' &&
      after.alias === defaultRdsKeyAlias && after.keyManager === 'AWS' && after.ownership === 'shared'
    check(before && after && (nativeAliasAppeared || (before.disposition === 'create' ? after.disposition === 'create' ||
      after.creationApproval === approval && ['attempted', 'acknowledged'].includes(journal?.[creation]?.status) :
      before.id === after.id && before.ownership === after.ownership && before.creationApproval === after.creationApproval &&
      (!before.roleId || before.roleId === after.roleId) && (before.createdAt === undefined || before.createdAt === after.createdAt))),
    field, 'FOUNDATION_BASE_PLAN_CHANGED', '资源与审批计划不符。')
    if (before.policyTemplate) check(equal(before.policyTemplate, after.policyTemplate), field, 'FOUNDATION_IAM_PLAN_CHANGED', '权限模板发生变化。')
    if (key.endsWith('Role')) {
      check(equal(before.trust, after.trust), field, 'FOUNDATION_IAM_TRUST_DRIFT', '已批准角色的实际信任策略发生变化。')
      if (before.disposition === 'reuse' && before.ownership === 'shared') check(before.policyInventorySha256 === after.policyInventorySha256,
        field, 'FOUNDATION_IAM_POLICY_INVENTORY_DRIFT', '已有角色的策略清册或权限边界发生变化。')
    }
    if (before.boundary) check(after.boundary && equal(before.boundary.document, after.boundary.document) &&
      (before.boundary.disposition === 'create' ? after.boundary.disposition === 'create' ||
        after.boundary.creationApproval === approval && ['attempted', 'acknowledged'].includes(journal?.['base-boundary-' + key]?.status) :
        before.boundary.id === after.boundary.id && after.boundary.creationApproval === before.boundary.creationApproval),
    field, 'FOUNDATION_IAM_BOUNDARY_PLAN_CHANGED', '权限边界与审批计划不符。')
    if (before.policySha256 && key === 'kms') check(before.policySha256 === after.policySha256, field, 'FOUNDATION_KMS_POLICY_CHANGED', '密钥策略发生变化。')
    if (key.endsWith('Role') && after.disposition === 'reuse' && after.ownership === 'exclusive') {
      check((before.disposition === 'create' ? after.policySha256 === null : before.policySha256 === after.policySha256) ||
        ['attempted', 'acknowledged'].includes(journal?.['base-role-policy-' + key]?.status), field,
      'FOUNDATION_IAM_POLICY_DRIFT', '角色权限在预览后发生未授权变化。')
    }
  }
  async function wait(key, ready) {
    for (let attempt = 0; attempt < 25; attempt++) {
      const value = await readers[key]()
      if (ready(value)) return value
      await new Promise(resolve => setTimeout(resolve, 1200))
    }
    throw Object.assign(Error('FOUNDATION_BASE_READBACK_PENDING'), { issue: issue(key, 'FOUNDATION_BASE_READBACK_PENDING', '资源尚未独立回读就绪。', '保留原计划并重复 --apply。') })
  }
  async function ensure(approved, pins) {
    const result = {}
    for (const key of keys) {
      let row = await readers[key]()
      reviewed(key, approved[key], row)
      if (row.disposition === 'create') {
        if (key === 'coordination') await mutation('base-create-' + key, 'dynamodb', 'create-table', { TableName: names.coordination,
          AttributeDefinitions: [{ AttributeName: 'operationKey', AttributeType: 'S' }], KeySchema: [{ AttributeName: 'operationKey', KeyType: 'HASH' }],
          BillingMode: 'PAY_PER_REQUEST', SSESpecification: { Enabled: true }, Tags: tags() })
        else if (key === 'repository') await mutation('base-create-' + key, 'ecr', 'create-repository', { repositoryName: repository,
          imageTagMutability: 'IMMUTABLE', imageScanningConfiguration: { scanOnPush: true }, encryptionConfiguration: { encryptionType: 'AES256' },
          tags: tags().map(tag => ({ key: tag.Key, value: tag.Value })) })
        else if (key === 'kms') throw Error('FOUNDATION_KMS_CREATION_NOT_APPROVED')
        else {
          if (row.boundary.disposition === 'create') {
            await mutation('base-boundary-' + key, 'iam', 'create-policy', { PolicyName: row.boundary.name,
              PolicyDocument: JSON.stringify(row.boundary.document), Tags: tags() })
            row = await wait(key, value => value.boundary?.disposition === 'reuse')
            reviewed(key, approved[key], row)
          }
          const rolePath = row.arn.split(':role/')[1].split('/').slice(0, -1).join('/')
          await mutation('base-create-' + key, 'iam', 'create-role', { RoleName: row.name, ...(rolePath && { Path: `/${rolePath}/` }),
            AssumeRolePolicyDocument: JSON.stringify(row.trust), PermissionsBoundary: row.boundary.arn, Tags: tags() })
        }
        row = await wait(key, value => value.disposition === 'reuse' && (key !== 'coordination' || value.status === 'ACTIVE'))
        reviewed(key, approved[key], row)
      }
      if (key === 'webExecutionRole') {
        const expected = boundWebPolicy(row.policyTemplate, pins.ca, pins.stripe)
        requireState(!JSON.stringify(expected).includes('@STRIPE_'), 'FOUNDATION_WEB_STRIPE_BINDING_REQUIRED')
        if (row.ownership === 'exclusive' && row.policySha256 !== hash(expected)) {
          check(approved[key].disposition === 'create' || row.policySha256 === approved[key].policySha256,
            key, 'FOUNDATION_IAM_POLICY_DRIFT', '角色策略与预览不一致。')
          await mutation('base-role-policy-' + key, 'iam', 'put-role-policy', { RoleName: row.name, PolicyName: policyName, PolicyDocument: JSON.stringify(expected) })
          row = await wait(key, value => value.policySha256 === hash(expected))
        }
        if (row.ownership === 'shared' || Object.keys(pins.stripe ?? {}).length) await checkTargetWebRole(read, target,
          [...runtimePins(pins.ca), ...Object.values(pins.stripe ?? {})], null)
        row = { ...row, policyTemplate: expected }
      }
      result[key] = row
    }
    return result
  }
  return { discover, ensure, reviewed, permissions, inspectWebExecutionRole: () => role('webExecution') }
}
