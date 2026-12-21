import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { configuredPlatformDeletion, configuredPlatformScope } from './permanent-target.mjs'

const exec = promisify(execFile)
const digestPattern = /^[a-f0-9]{64}$/

export function requireState(condition, code) {
  if (!condition) throw new Error(code)
}

export function errorCode(error) {
  const value = error?.providerCode ?? error?.message
  return /^[A-Za-z][A-Za-z0-9_.]{2,110}$/.test(value ?? '') ? value : 'OPERATION_FAILED'
}

const retryableRead = new Set(['Throttling', 'ThrottlingException', 'TooManyRequestsException', 'RequestLimitExceeded',
  'ServiceUnavailable', 'InternalError', 'InternalFailure', 'AWS_REQUEST_UNCONFIRMED'])
export const rejectedAwsWrite = error => /^(AccessDenied|AccessDeniedException|UnauthorizedOperation|ValidationError|ValidationException|Throttling|ThrottlingException|TooManyRequestsException|RequestLimitExceeded)$/.test(error.providerCode ?? '')

export function awsDiagnostic(service, operation, input, identity) {
  const fields = /^(StackName|RoleName|PolicyArn|TableName|DBInstanceIdentifier|VpcId|InternetGatewayId|SecretId|CertificateArn|HostedZoneId|KeyId|repositoryName|Name|Bucket|Id|ChangeSetName)$/
  return { operation: service + ':' + operation, target: Object.fromEntries(Object.entries(input ?? {})
    .filter(([key, value]) => fields.test(key) && typeof value === 'string')), ...(identity && { identity }) }
}

export function guardedAwsRequest(request, { identity, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  return async (service, operation, input, region) => {
    const limit = /^(get|list|describe|head|simulate)-/.test(operation) ? 3 : 1
    for (let attempt = 1; ; attempt++) {
      try { return await request(service, operation, input, region) }
      catch (error) {
        error.awsDiagnostic = { ...awsDiagnostic(service, operation, input, identity), ...(error.transportFailure && { transport: error.transportFailure }) }
        if (attempt >= limit || !retryableRead.has(errorCode(error))) throw error
        await pause(250 * attempt)
      }
    }
  }
}

export function isEntryPoint(url) {
  return Boolean(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === url)
}

export function validateScope(scope) {
  const { partition, account, region, environment, stackName, principalArn, coordinationTable } = scope ?? {}
  requireState(partition === 'aws' && /^\d{12}$/.test(account ?? '') &&
    /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region ?? '') &&
    /^[a-z][a-z0-9-]{1,62}$/.test(environment ?? '') &&
    /^[A-Za-z][A-Za-z0-9-]{1,127}$/.test(stackName ?? '') &&
    new RegExp('^arn:aws:iam::' + account + ':(user|role)/[A-Za-z0-9+=,.@_/-]+$').test(principalArn ?? '') &&
    (scope.principalId === undefined || /^[A-Z0-9]{16,32}$/.test(scope.principalId)) &&
    /^[A-Za-z0-9_.-]{3,255}$/.test(coordinationTable ?? ''), 'INVALID_PLATFORM_SCOPE')
  return scope
}

export function parseAwsCliFailure(stderr) {
  const output = typeof stderr === 'string' ? stderr.trim() : ''
  const codePattern = /^[A-Za-z][A-Za-z0-9_.]{1,110}$/
  if (output.startsWith('{')) {
    try {
      const failure = JSON.parse(output)
      if (typeof failure.Code === 'string' && codePattern.test(failure.Code)) {
        const detail = failure.Message ?? failure.message
        return { providerCode: failure.Code, providerDetail: typeof detail === 'string' ? detail : undefined }
      }
    } catch {
      // Fall through to the text format for older CLI releases.
    }
  }
  const text = /^(?:aws:\s*\[ERROR\]:\s*)?An error occurred \(([A-Za-z][A-Za-z0-9_.]{1,110})\) when calling the [A-Za-z0-9]+ operation(?: \(reached max retries: \d+\))?:[ \t]*([^\r\n]*)/im.exec(output)
  return { providerCode: text?.[1], providerDetail: text?.[2] }
}

export function createAwsRequest({ region, profile }) {
  requireState(/^[A-Za-z0-9_.-]+$/.test(profile ?? ''), 'EXPLICIT_AWS_PROFILE_REQUIRED')
  return async (service, operation, input = {}, overrideRegion = region) => {
    requireState(/^[a-z][a-z0-9-]+$/.test(service) && /^[a-z][a-z0-9-]+$/.test(operation) &&
      /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(overrideRegion), 'INVALID_AWS_OPERATION')
    const payload = JSON.stringify(input)
    const file = payload.length > 8000 ? join(tmpdir(), 'techlong-platform-aws-' + randomUUID() + '.json') : null
    if (file) await writeNew(file, input)
    const env = { ...process.env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off',
      AWS_CLI_ERROR_FORMAT: 'json', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true' }
    delete env.TECHLONG_PLATFORM_ACCEPTANCE_COOKIE
    delete env.TECHLONG_PLATFORM_DELETE_CONTROL_RDS_URL
  delete env.TECHLONG_PLATFORM_CONTROL_ADMIN_RDS_URL
  delete env.TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN
    try {
      const { stdout } = await exec('aws', [
        service, operation, '--region', overrideRegion, '--profile', profile, '--output', 'json',
        '--no-cli-auto-prompt', '--no-cli-pager', '--no-paginate', '--cli-input-json', file ? 'file://' + file : payload,
      ], {
        env,
        windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024,
      })
      return stdout.trim() ? JSON.parse(stdout) : {}
    } catch (cause) {
      const error = new Error('AWS_REQUEST_UNCONFIRMED')
      // Callers may classify exact provider absence. This detail never enters the receipts.
      Object.assign(error, parseAwsCliFailure(cause.stderr))
      if (!error.providerCode) error.transportFailure = cause.killed || cause.code === 'ETIMEDOUT' ? 'TIMEOUT' : 'CLI_OR_NETWORK_UNCONFIRMED'
      throw error
    } finally {
      if (file) await unlink(file)
    }
  }
}

export async function readAwsIdentity(request) {
  const response = await request('sts', 'get-caller-identity')
  return { account: response.Account, arn: response.Arn, userId: response.UserId }
}

export function deletionPreviewRequest(cloudRequest, counts, ceiling) {
  let attempted = 0
  if (ceiling) {
    requireState(Number.isSafeInteger(ceiling.max) && ceiling.max > 0 && Array.isArray(ceiling.operations) &&
      ceiling.operations.every(key => /^[a-z0-9-]+:(describe|get|head|list)-[a-z0-9-]+$/.test(key)),
    'INVALID_DELETION_PREVIEW_CEILING')
  }
  const allowed = ceiling && new Set(ceiling.operations)
  return async (service, action, input, region) => {
    requireState(/^(describe|get|head|list)-/.test(action) &&
      !['get-secret-value', 'get-object', 'get-parameter', 'get-parameters', 'get-parameters-by-path'].includes(action),
    'DELETION_PREVIEW_READ_ONLY')
    const key = service + ':' + action
    requireState(!ceiling || attempted < ceiling.max, 'DELETION_PREVIEW_REQUEST_CEILING')
    requireState(!allowed || allowed.has(key), 'DELETION_PREVIEW_ACTION_OUT_OF_SCOPE')
    attempted++
    counts[key] = (counts[key] ?? 0) + 1
    return cloudRequest(service, action, input, region)
  }
}

export function boundIdentity(scope, identity) {
  const arn = identity?.arn ?? ''
  const assumedRole = /^arn:aws:sts::(\d{12}):assumed-role\/([^/]+)\/[^/]+$/.exec(arn)
  const assumedMatches = assumedRole && assumedRole[1] === scope.account &&
    scope.principalArn.startsWith('arn:aws:iam::' + scope.account + ':role/') &&
    scope.principalArn.split('/').at(-1) === assumedRole[2]
  requireState(identity?.account === scope.account && (arn === scope.principalArn || assumedMatches) &&
    /^[A-Za-z0-9_-]+(?::.+)?$/.test(identity.userId ?? ''), 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  const principalId = identity.userId.split(':', 1)[0]
  requireState(!scope.principalId || scope.principalId === principalId, 'PLATFORM_EXECUTION_PRINCIPAL_ID_MISMATCH')
  return { account: identity.account, principalArn: scope.principalArn, principalId }
}

export async function writeNew(file, value) {
  const handle = await open(file, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

function awsCoordination(request, scope, approval, config) {
  const TableName = scope.coordinationTable
  const lockKey = 'platform#' + scope.account + '#' + scope.region + '#' + scope.stackName
  const key = value => ({ operationKey: { S: value } })
  const owner = randomUUID()
  const matchValues = { ':owner': { S: owner }, ':active': { S: 'ACTIVE' } }
  const owned = {
    ConditionExpression: '#owner = :owner AND #state = :active',
    ExpressionAttributeNames: { '#owner': 'owner', '#state': 'state' },
  }
  return {
    async acquire() {
      const { Table: table } = await request('dynamodb', 'describe-table', { TableName })
      requireState(table?.TableArn === 'arn:aws:dynamodb:' + scope.region + ':' + scope.account + ':table/' + TableName &&
        table.TableId === config.coordinationTableId && table.TableStatus === 'ACTIVE' &&
        table.KeySchema?.length === 1 && table.KeySchema[0].AttributeName === 'operationKey' &&
        table.KeySchema[0].KeyType === 'HASH', 'EXTERNAL_COORDINATION_TABLE_MISMATCH')
      try {
        const result = await request('dynamodb', 'put-item', {
          TableName, Item: { ...key(lockKey), owner: { S: owner }, state: { S: 'ACTIVE' }, approval: { S: approval } },
          ConditionExpression: 'attribute_not_exists(operationKey) OR (#state = :pending AND approval = :approval)',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: { ':pending': { S: 'PENDING' }, ':approval': { S: approval } },
          ReturnValues: 'ALL_OLD',
        })
        return result.Attributes?.state?.S === 'PENDING'
      } catch (error) {
        if (error.providerCode === 'ConditionalCheckFailedException') throw new Error('PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
        throw error
      }
    },
    async intent(id, inputSha256) {
      try {
        await request('dynamodb', 'put-item', {
          TableName, Item: { ...key(lockKey + '#intent#' + approval + '#' + hash(id)), inputSha256: { S: inputSha256 } },
          ConditionExpression: 'attribute_not_exists(operationKey)',
        })
      } catch (error) {
        if (error.providerCode === 'ConditionalCheckFailedException') throw new Error('WRITE_ALREADY_ATTEMPTED_INSPECT')
        throw error
      }
    },
    async release(hold) {
      if (hold) {
        await request('dynamodb', 'update-item', {
          TableName, Key: key(lockKey), ...owned, UpdateExpression: 'SET #state = :pending',
          ExpressionAttributeValues: { ...matchValues, ':pending': { S: 'PENDING' } },
        })
      } else {
        await request('dynamodb', 'delete-item', {
          TableName, Key: key(lockKey), ...owned, ExpressionAttributeValues: matchValues,
        })
      }
    },
  }
}

function offlineCoordination(directory, scope, approval) {
  const lock = join(directory, 'offline-lock-' + hash([scope.account, scope.region, scope.stackName]) + '.json')
  const pending = lock + '.pending'
  return {
    async acquire() {
      try {
        await writeNew(lock, { approval })
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error('PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
        throw error
      }
      try {
        const previous = JSON.parse(await readFile(pending, 'utf8'))
        requireState(previous.approval === approval, 'PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
        return true
      } catch (error) {
        if (error.code === 'ENOENT') return
        await unlink(lock)
        throw error
      }
    },
    async intent(id, inputSha256) {
      try {
        await writeNew(join(directory, approval + '-intent-' + hash(id) + '.json'), { id, inputSha256 })
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error('WRITE_ALREADY_ATTEMPTED_INSPECT')
        throw error
      }
    },
    async release(hold) {
      if (hold) {
        await writeNew(pending, { approval }).catch(error => { if (error.code !== 'EEXIST') throw error })
      } else {
        await unlink(pending).catch(error => { if (error.code !== 'ENOENT') throw error })
      }
      await unlink(lock)
    },
  }
}

function argumentsFor(argv, operation) {
  const args = [...argv]
  const command = args[0]?.startsWith('--') || !args.length ? 'plan' : args.shift()
  const values = {}
  requireState(['plan', 'apply'].includes(command), 'USE_PLAN_OR_APPLY')
  while (args.length) {
    const key = args.shift()
    const value = args.shift()
    requireState(['--config', '--profile', '--out', '--plan', '--approve', '--evidence', '--offline-adapter'].includes(key) &&
      value && !value.startsWith('--') && !Object.hasOwn(values, key), 'INVALID_COMMAND_ARGUMENTS')
    values[key] = value
  }
  requireState(values['--config'] && Boolean(values['--profile']) !== Boolean(values['--offline-adapter']), 'CONFIG_AND_EXECUTION_SOURCE_REQUIRED')
  requireState(command === 'plan'
    ? !values['--plan'] && !values['--approve'] && !values['--evidence']
    : values['--plan'] && digestPattern.test(values['--approve'] ?? '') &&
      (operation === 'delete' || values['--evidence']) && !values['--out'],
  'INVALID_PLAN_OR_APPROVAL_ARGUMENTS')
  return { command, values }
}

export async function runPlatformCli({ operation, argv, createAdapter, plan, apply, validateApproved, preflightApproved, tenantCleanup = false }) {
  if (argv.length === 1 && argv[0] === '--help') {
    const entry = { deploy: 'deploy.mjs', delete: 'delete-platform.mjs', control: 'prepare-platform-control.mjs' }[operation]
    const command = 'node --experimental-strip-types ops/platform-hosting-deploy-v1/' + entry
    return { usage: [
      command + ' [plan] --config <json> --profile <profile> --out <plan.json>',
      command + ' apply --config <json> --profile <profile> --plan <plan.json> --approve <sha256> ' +
        (operation === 'delete' ? '[--evidence <directory>]' : '--evidence <external-directory>'),
      ...(operation === 'delete' ? [command + ' resources --review <review.md> --ids <id,list,or-range> [--apply]'] : []),
      ...(operation === 'delete' ? [
        command + ' failed-first-open <executionId> plan --config <json> --profile <profile> --out <plan.json>',
        command + ' failed-first-open <executionId> apply --config <json> --profile <profile> --plan <plan.json> --approve <sha256>',
      ] : []),
    ], defaultAction: 'plan', offlineTestSourceOption: '--offline-adapter <module>' }
  }
  const { command, values } = argumentsFor(argv, operation)
  const rawConfig = JSON.parse(await readFile(values['--config'], 'utf8'))
  const scope = validateScope(configuredPlatformScope(rawConfig, operation, { tenantCleanup }))
  const configSha256 = hash(rawConfig)
  const config = operation === 'delete' && rawConfig.target ?
    { ...rawConfig, deletion: configuredPlatformDeletion(rawConfig.target).settings } : rawConfig
  const filename = values['--offline-adapter'] && resolve(values['--offline-adapter'])
  const execution = filename ? 'offline:' + createHash('sha256').update(await readFile(filename)).digest('hex') : 'aws'
  const approval = values['--approve']
  const expected = command === 'apply' ? JSON.parse(await readFile(values['--plan'], 'utf8')) : null
  if (expected) {
    requireState(expected.schema === 'techlong/platform-operation/v1' && expected.operation === operation &&
      expected.execution === execution && expected.configSha256 === configSha256 &&
      hash(expected.scope) === hash(scope) && hash(expected) === approval, 'APPROVED_PLAN_MISMATCH')
    validateApproved?.(expected.details, scope, config)
    requireState(expected.details?.blocked !== true, 'DEPLOYMENT_PLAN_HAS_BLOCKERS')
  }
  const offline = filename ? await import(pathToFileURL(filename).href) : null
  const transport = offline?.createOfflineTransport ? await offline.createOfflineTransport({ operation, config, scope }) : null
  requireState(!transport || typeof transport.request === 'function' &&
    typeof transport[{ deploy: 'fetch', delete: 'readDatabase', control: 'connectControl' }[operation]] === 'function',
  'OFFLINE_TRANSPORT_REQUIRED')
  requireState(!filename || !config.target || transport, 'PORTABLE_OFFLINE_TRANSPORT_REQUIRED')
  const rawRequest = filename ? transport?.request : createAwsRequest({ region: scope.region, profile: values['--profile'] })
  const cloudRequest = rawRequest && guardedAwsRequest(rawRequest, { identity: scope.principalArn, pause: transport?.sleep })
  const readCounts = cloudRequest && operation === 'delete' && command === 'plan' ? {} : null
  const request = readCounts ? deletionPreviewRequest(cloudRequest, readCounts, config.deletion?.previewReads) : cloudRequest
  const factory = filename && !transport ? offline.createOfflineAdapter : createAdapter
  requireState(typeof factory === 'function', 'PLATFORM_ADAPTER_REQUIRED')
  const adapter = await factory({ operation, config, scope, request, transport, ...(filename && { createAdapter }) })
  const identify = async () => boundIdentity(scope, await adapter.identity())
  const identity = await identify()
  if (expected) requireState(hash(expected.identity) === hash(identity), 'APPROVED_EXECUTION_IDENTITY_CHANGED')
  const context = { scope, config, adapter, identify, identity }
  if (command === 'plan') {
    const details = await plan(context)
    const manifest = {
      schema: 'techlong/platform-operation/v1', operation, execution, scope, identity, configSha256,
      planId: randomUUID(), plannedAt: new Date().toISOString(), details: readCounts ? { ...details, readCounts } : details,
    }
    if (values['--out']) await writeNew(values['--out'], manifest)
    return { sha256: hash(manifest), manifest }
  }

  await preflightApproved?.({ ...context, approval }, expected.details)
  const directory = resolve(values['--evidence'] ?? join(dirname(resolve(values['--plan'])), 'delete-evidence'))
  await mkdir(directory, { recursive: true })
  const resultPath = join(directory, approval + '-result-' + randomUUID() + '.json')
  const coordination = filename && !transport ? offlineCoordination(directory, scope, approval) : awsCoordination(request, scope, approval, config)
  const resuming = await coordination.acquire()
  let hold = resuming
  let finished = false
  try {
    const writeOnce = async (id, input, effect, writeScope = scope) => {
      requireState(typeof id === 'string' && id.length <= 512 &&
        hash(await identify()) === hash(identity) && hash(writeScope) === hash(scope), 'WRITE_IDENTITY_OR_SCOPE_CHANGED')
      hold = true
      await coordination.intent(id, hash(input))
      return effect()
    }
    const result = await apply(context, expected.details, { approval, writeOnce, resuming })
    await writeNew(resultPath, { operation, approval, scope, result })
    finished = true
    hold = result.hold ?? (result.ok === true ? false : hold)
    return { ...result, approvedSha256: approval, evidence: resultPath }
  } catch (error) {
    if (!finished) await writeNew(resultPath, { operation, approval, scope, outcome: 'INCOMPLETE', code: errorCode(error) })
    throw error
  } finally {
    await coordination.release(hold)
  }
}

export async function printCli(main) {
  try {
    const result = await main()
    console.log(JSON.stringify(result, null, 2))
    if (result.ok === false || result.manifest?.details?.blocked === true) process.exitCode = 2
  } catch (error) {
    console.error(JSON.stringify({ status: 'INCOMPLETE', code: errorCode(error), ...(error.awsDiagnostic && { aws: error.awsDiagnostic,
      solution: 'Check the named operation, resource and administrator permissions; retain the approved plan and progress for readback.' }) }))
    process.exitCode = 2
  }
}
