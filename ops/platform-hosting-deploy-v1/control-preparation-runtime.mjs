import { createHmac } from 'node:crypto'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { checkRdsCaBytes } from '../platform-hosting-v1/rds-ca.mjs'
import { readRdsControlDatabaseTarget } from '../../db/postgres-rds-target.ts'
import { boundIdentity, requireState } from './permanent-cli.mjs'
import { targetSecretPin } from './permanent-target.mjs'

export const controlPreparationSchema = 'techlong/platform-foundation-control/v1'
export const controlLoginRoles = { web: 'techlong_platform_web_acceptance_v1', stripe: 'techlong_sandbox_first_purchase_webhook' }
const digest = /^[a-f0-9]{64}$/

export function controlPreparationBinding(receipt) {
  const { schema, scope, approval, source, stackIds, rds, master, loginsSha256, acceptanceNonce } = receipt
  return { schema, scope, approval, source, stackIds, rds, master, loginsSha256, acceptanceNonce }
}

export function controlUrl(host, role, password) {
  const url = new URL(`postgresql://${host}:5432/techlong_control?sslmode=verify-full`)
  url.username = encodeURIComponent(role)
  url.password = encodeURIComponent(password)
  return url.toString()
}

export function currentSecretVersion(metadata) {
  const versions = Object.entries(metadata?.VersionIdsToStages ?? {}).filter(([, stages]) => Array.isArray(stages) && stages.includes('AWSCURRENT'))
  requireState(versions.length === 1 && /^[A-Za-z0-9-]{32,64}$/.test(versions[0][0]) && !metadata.DeletedDate, 'CONTROL_SECRET_VERSION_MISMATCH')
  return versions[0][0]
}

export async function readPinnedControlSecret(request, pin) {
  const secret = await request('secretsmanager', 'get-secret-value', { SecretId: pin.arn, VersionId: pin.versionId })
  requireState(secret.ARN === pin.arn && secret.VersionId === pin.versionId && typeof secret.SecretString === 'string', 'CONTROL_SECRET_VALUE_BINDING')
  try {
    const value = pin.jsonKey ? JSON.parse(secret.SecretString)[pin.jsonKey] : secret.SecretString
    requireState(typeof value === 'string' && value.length > 0, 'CONTROL_SECRET_PAYLOAD')
    return value
  } catch { throw Error('CONTROL_SECRET_PAYLOAD') }
}

export async function readControlCa(request, target, verifiedMetadata = false) {
  const { pin, sha256 } = target.rds.ca
  if (!verifiedMetadata) {
    const metadata = await request('secretsmanager', 'describe-secret', { SecretId: pin.arn })
    requireState(metadata?.ARN === pin.arn && !metadata.DeletedDate && metadata.VersionIdsToStages?.[pin.versionId]?.length > 0 &&
      (pin.kmsKeyArn ? metadata.KmsKeyId === pin.kmsKeyArn : !metadata.KmsKeyId || metadata.KmsKeyId === 'alias/aws/secretsmanager'), 'CONTROL_CA_SECRET_VERSION_MISMATCH')
  }
  const pem = await readPinnedControlSecret(request, pin)
  checkRdsCaBytes(pem, { region: target.scope.region, expectedSha256: sha256 })
  return pem
}

export async function readControlLogin(request, scope, control, pin) {
  targetSecretPin(scope, pin, ['role'])
  const url = await readPinnedControlSecret(request, pin)
  const login = readRdsControlDatabaseTarget({ AWS_REGION: scope.region, TECHLONG_SAAS_CONTROL_RDS_HOST: control.host,
    TECHLONG_SAAS_CONTROL_RDS_DATABASE: control.database, TECHLONG_SAAS_CONTROL_RDS_URL: url })
  requireState(login.user === pin.role, 'CONTROL_CONNECTION_ROLE')
  return { url, login }
}

export async function readMasterBinding(request, target, environment) {
  const { scope } = target
  const { DBInstances } = await request('rds', 'describe-db-instances', { DBInstanceIdentifier: target.rds.identifier })
  const db = DBInstances?.[0]
  requireState(DBInstances?.length === 1 && db.DBInstanceArn === `arn:aws:rds:${scope.region}:${scope.account}:db:${target.rds.identifier}` &&
    db.DBInstanceIdentifier === environment.rds.identifier && db.DbiResourceId === environment.rds.resourceId &&
    db.DBInstanceStatus === 'available' && db.Engine === 'postgres' && db.EngineVersion === environment.rds.engineVersion &&
    db.Endpoint?.Address === environment.rds.host && db.Endpoint.Port === environment.rds.port && db.DBName === 'techlong_control' &&
    db.MasterUsername === 'techlongadmin' && db.PubliclyAccessible === false && db.StorageEncrypted === true &&
    db.DeletionProtection === true && db.KmsKeyId === environment.rdsEncryptionKeyArn, 'CONTROL_RDS_BINDING_CHANGED')
  const arn = db.MasterUserSecret?.SecretArn
  requireState(typeof arn === 'string' && db.MasterUserSecret.SecretStatus === 'active', 'CONTROL_MASTER_SECRET_REQUIRED')
  const metadata = await request('secretsmanager', 'describe-secret', { SecretId: arn })
  const versionId = currentSecretVersion(metadata)
  targetSecretPin(scope, { arn, versionId, jsonKey: '' })
  requireState(metadata.ARN === arn && (!metadata.OwningService || metadata.OwningService === 'rds') &&
    (!db.MasterUserSecret.KmsKeyId || !metadata.KmsKeyId || db.MasterUserSecret.KmsKeyId === metadata.KmsKeyId), 'CONTROL_MASTER_SECRET_BINDING')
  return { arn, versionId, role: db.MasterUsername, ...(db.MasterUserSecret.KmsKeyId && { kmsKeyId: db.MasterUserSecret.KmsKeyId }) }
}

export function checkManagedControlPreparation(config, target) {
  const binding = config.controlPreparation
  if (!binding) return null
  const control = config.target.control
  requireState(binding.schema === controlPreparationSchema && binding.scope && hash(binding.scope) === hash(target.scope) &&
    binding.stackIds && hash(binding.stackIds) === hash(target.stackIds) && binding.rds?.identifier === target.rds.identifier &&
    binding.rds.host === control?.host && binding.rds.port === 5432 && binding.rds.database === control?.database &&
    control?.logins && binding.loginsSha256 === hash(control.logins) && digest.test(binding.acceptanceNonce) && digest.test(binding.approval) &&
    typeof binding.master?.arn === 'string' && binding.master.role === 'techlongadmin', 'CONTROL_PREPARATION_RECEIPT_MISMATCH')
  targetSecretPin(target.scope, { arn: binding.master.arn, versionId: binding.master.versionId, jsonKey: '' })
  return binding
}

export async function managedAdminUrl(request, target, binding, environment, reviewedMaster) {
  const actual = reviewedMaster ?? await readMasterBinding(request, target, environment)
  requireState(actual.arn === binding.master.arn && actual.role === binding.master.role &&
    binding.rds.resourceId === environment.rds.resourceId && binding.rds.kmsKeyArn === environment.rdsEncryptionKeyArn,
  'CONTROL_MASTER_SECRET_BINDING')
  const raw = await readPinnedControlSecret(request, { arn: actual.arn, versionId: actual.versionId, jsonKey: '' })
  let credential
  try { credential = JSON.parse(raw) } catch { throw Error('CONTROL_MASTER_SECRET_PAYLOAD') }
  requireState(credential?.username === actual.role && typeof credential.password === 'string' && credential.password.length > 0 &&
    (!credential.host || credential.host === environment.rds.host) && (!credential.port || Number(credential.port) === 5432) &&
    (!credential.dbname || credential.dbname === 'techlong_control'), 'CONTROL_MASTER_SECRET_PAYLOAD')
  return controlUrl(environment.rds.host, actual.role, credential.password)
}

// The public nonce has no authentication value. The token derives privately from the
// exact high-entropy Web credential, allowing another approved local process to
// recover the same four-hour session without storing or printing its Cookie.
export async function managedAcceptanceToken(request, target, control, binding, nonce = binding.acceptanceNonce) {
  requireState(digest.test(nonce), 'CONTROL_ACCEPTANCE_NONCE_INVALID')
  const { login } = await readControlLogin(request, target.scope, control, control.logins.web)
  return createHmac('sha256', login.password).update('techlong/control-acceptance/v1\0' + hash({ owner: target.owner, nonce,
    instance: binding.rds.resourceId, webVersion: control.logins.web.versionId })).digest('hex')
}

// For the password-bearing mutation, keep the request inside the process. The
// same explicitly selected Profile is independently bound using the SDK's actual
// STS identity before the credential is used for this single Secret write.
export async function createPrivateControlSecret({ profile, scope, identity, input, versionOnly = false }, sdkModules) {
  const [{ defaultProvider }, { STSClient, GetCallerIdentityCommand }, { SecretsManagerClient, CreateSecretCommand, PutSecretValueCommand }] = sdkModules ?? await Promise.all([
    import('@aws-sdk/credential-provider-node'), import('@aws-sdk/client-sts'), import('@aws-sdk/client-secrets-manager'),
  ])
  let sts, secrets, invoked = false
  try {
    const credentials = await defaultProvider({ profile })()
    const settings = { region: scope.region, credentials, maxAttempts: 1, ignoreConfiguredEndpointUrls: true }
    sts = new STSClient(settings)
    const actual = await sts.send(new GetCallerIdentityCommand({}), { abortSignal: AbortSignal.timeout(60000) })
    requireState(hash(boundIdentity(scope, { account: actual.Account, arn: actual.Arn, userId: actual.UserId })) === hash(identity),
      'CONTROL_FOUNDATION_EXECUTION_IDENTITY_MISMATCH')
    secrets = new SecretsManagerClient(settings)
    invoked = true
    const Command = versionOnly ? PutSecretValueCommand : CreateSecretCommand
    return await secrets.send(new Command(input), { abortSignal: AbortSignal.timeout(60000) })
  } catch (cause) {
    if (cause.message === 'PLATFORM_EXECUTION_IDENTITY_MISMATCH' || cause.message === 'PLATFORM_EXECUTION_PRINCIPAL_ID_MISMATCH' ||
        cause.message === 'CONTROL_FOUNDATION_EXECUTION_IDENTITY_MISMATCH') throw Object.assign(cause, { preMutation: !invoked })
    const error = Error('AWS_REQUEST_UNCONFIRMED')
    if (/^[A-Za-z][A-Za-z0-9_.]{2,110}$/.test(cause.name ?? '') && cause.$metadata?.httpStatusCode) error.providerCode = cause.name
    else if (cause.name === 'CredentialsProviderError') error.providerCode = 'AWS_LOGIN_REQUIRED'
    else error.transportFailure = 'CLI_OR_NETWORK_UNCONFIRMED'
    error.preMutation = !invoked
    throw error
  } finally { sts?.destroy(); secrets?.destroy() }
}
