export const defaultRdsKeyAlias = 'alias/aws/rds'

export function usesDefaultRdsKey(rds) {
  return rds?.kmsMode === 'aws-managed-default' || rds?.kmsKeyArn === null && rds?.kmsMode === undefined
}

function verify(condition, reason) {
  if (!condition) throw Object.assign(Error('RDS_KMS_KEY_MISMATCH'), { issue: { field: 'rds.kmsKeyArn',
    code: 'RDS_KMS_KEY_MISMATCH', reason, solution: '核对目标账号的区域 AWS RDS 托管别名或明确批准的已有加密密钥，重新预览。' } })
}

async function resolveDefaultKeyId(request, scope) {
  // Describing a predefined AWS alias can initialize its AWS managed key.
  // Inspect the alias inventory first and describe only a physical KeyId.
  const response = await request('kms', 'list-aliases', {})
  verify(Array.isArray(response.Aliases) && !response.Truncated && !response.NextMarker,
    'RDS 托管密钥别名清册不完整。')
  const matches = response.Aliases.filter(row => row.AliasName === defaultRdsKeyAlias)
  verify(matches.length <= 1, 'RDS 托管密钥别名不唯一。')
  const alias = matches[0]
  verify(!alias?.AliasArn || alias.AliasArn === `arn:aws:kms:${scope.region}:${scope.account}:${defaultRdsKeyAlias}`,
    'RDS 托管密钥别名的账号或区域不符。')
  return alias?.TargetKeyId ?? null
}

export async function readRdsEncryptionKey(request, scope, rds, { allowAbsent = false, actualArn } = {}) {
  const managed = usesDefaultRdsKey(rds)
  const ref = managed ? await resolveDefaultKeyId(request, scope) : rds.kmsKeyArn
  if (!ref && managed && allowAbsent && !rds.kmsKeyArn && !actualArn) return null
  verify(ref, '预期的 RDS 加密密钥没有实际 KeyId。')
  const response = await request('kms', 'describe-key', { KeyId: ref })
  const key = response.KeyMetadata
  const arn = new RegExp(`^arn:aws:kms:${scope.region}:${scope.account}:key/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
  verify(arn.test(key?.Arn ?? '') && key.Arn.endsWith('/' + key.KeyId) && key.AWSAccountId === scope.account,
    '密钥 ARN、实际账号、区域或物理 KeyId 与目标不符。')
  verify(key.KeyState === 'Enabled' && key.Enabled === true && key.KeyUsage === 'ENCRYPT_DECRYPT' && key.KeySpec === 'SYMMETRIC_DEFAULT',
    '密钥未启用或用途、密钥类型不符合 RDS 存储加密。')
  verify((!rds.kmsKeyArn || key.Arn === rds.kmsKeyArn) && (!actualArn || key.Arn === actualArn), '密钥与已固定的 ARN 或现有 RDS 实例实际绑定不符。')
  verify(managed ? key.KeyManager === 'AWS' : rds.kmsMode === 'customer-managed' ? key.KeyManager === 'CUSTOMER' :
    ['AWS', 'CUSTOMER'].includes(key.KeyManager), '密钥实际管理类型与所选加密模式不符。')
  if (managed) verify(key.KeyId === ref, 'RDS 托管别名与实际 KeyId 不符。')
  if (!managed && key.KeyManager === 'AWS') {
    verify(await resolveDefaultKeyId(request, scope) === key.KeyId, '已固定 AWS 托管密钥与 alias/aws/rds 的实际绑定不符。')
  }
  return key
}
