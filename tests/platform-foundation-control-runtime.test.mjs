import assert from 'node:assert/strict'
import { test } from 'node:test'
import { controlUrl, createPrivateControlSecret } from '../ops/platform-hosting-deploy-v1/control-preparation-runtime.mjs'
import { describePlatformError } from '../ops/platform-hosting-deploy-v1/permanent-cli.mjs'

const scope = { account: '123456789012', region: 'eu-west-1', principalArn: 'arn:aws:iam::123456789012:user/deploy' }
const identity = { account: scope.account, principalArn: scope.principalArn, principalId: 'AIDATESTEXAMPLE123456' }
const password = 'synthetic-only-password-%@#/'
const input = { Name: 'synthetic/runtime', ClientRequestToken: '00000000-0000-4000-8000-000000000001',
  SecretString: JSON.stringify({ database_url: controlUrl('private.example.test', 'techlongadmin', password) }) }

function sdk({ foreign = false, loginExpired = false, providerFailure = false } = {}) {
  const calls = [], credential = { accessKeyId: 'TEST', secretAccessKey: 'TEST' }
  class Command { constructor(value) { this.input = value } }
  class STSClient {
    constructor(settings) { calls.push({ action: 'stsClient', settings }) }
    async send() { calls.push({ action: 'identity' }); return { Account: foreign ? '999999999999' : scope.account, Arn: scope.principalArn, UserId: identity.principalId } }
    destroy() {}
  }
  class SecretsManagerClient {
    constructor(settings) { calls.push({ action: 'secretClient', settings }) }
    async send(command) {
      calls.push({ action: 'create', input: command.input })
      if (providerFailure) throw Object.assign(Error(password), { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } })
      return { ARN: 'synthetic-secret-arn' }
    }
    destroy() {}
  }
  const modules = [{ defaultProvider: options => async () => {
    calls.push({ action: 'profile', options })
    if (loginExpired) throw Object.assign(Error(password), { name: 'CredentialsProviderError' })
    return credential
  } }, { STSClient, GetCallerIdentityCommand: Command }, { SecretsManagerClient, CreateSecretCommand: Command }]
  return { calls, modules }
}

test('password-bearing Secret creation uses one in-memory SDK request bound to the same Profile and identity', async () => {
  const mock = sdk()
  await createPrivateControlSecret({ profile: 'synthetic-admin', scope, identity, input }, mock.modules)
  assert.deepEqual(mock.calls.map(row => row.action), ['profile', 'stsClient', 'identity', 'secretClient', 'create'])
  assert.deepEqual(mock.calls[0].options, { profile: 'synthetic-admin' })
  assert.equal(mock.calls[1].settings.credentials, mock.calls[3].settings.credentials)
  assert.equal(mock.calls[3].settings.maxAttempts, 1)
  assert.equal(mock.calls[3].settings.ignoreConfiguredEndpointUrls, true)
  assert.deepEqual(mock.calls[4].input, input)
  assert.equal(decodeURIComponent(new URL(JSON.parse(input.SecretString).database_url).password), password)
})

test('wrong SDK identity rejects before the Secret request and marks the intent as unsent', async () => {
  const mock = sdk({ foreign: true })
  await assert.rejects(createPrivateControlSecret({ profile: 'synthetic-admin', scope, identity, input }, mock.modules), error =>
    error.message === 'PLATFORM_EXECUTION_IDENTITY_MISMATCH' && error.preMutation === true)
  assert.equal(mock.calls.some(row => row.action === 'create'), false)
})

test('expired profile and AWS permission failures are classified without secret values in diagnostics', async () => {
  for (const [options, code, preMutation] of [[{ loginExpired: true }, 'AWS_LOGIN_REQUIRED', true], [{ providerFailure: true }, 'AccessDeniedException', false]]) {
    const mock = sdk(options)
    await assert.rejects(createPrivateControlSecret({ profile: 'synthetic-admin', scope, identity, input }, mock.modules), error => {
      assert.equal(error.preMutation, preMutation)
      const evidence = describePlatformError(error)
      assert.equal(evidence.code, code)
      assert.ok(!JSON.stringify(evidence).includes(password))
      return true
    })
  }
})
