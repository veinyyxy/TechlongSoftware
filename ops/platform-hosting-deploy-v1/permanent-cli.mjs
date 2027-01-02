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

export function isExactStackMissing(error, stack) {
  const code = error?.providerCode ?? error?.code ?? error?.name
  return code === 'ValidationError' && new RegExp(
    '^Stack with id ' + stack.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' does not exist\\.?$'
  ).test(error?.providerDetail ?? error?.message)
}

export function errorCode(error) {
  if (error?.code === 'ENOENT') return 'INPUT_OR_OUTPUT_PATH_MISSING'
  if (error?.code === 'EEXIST') return 'OUTPUT_EXISTS'
  if (error?.code === '28P01' || error?.code === '28000') return 'CONTROL_DATABASE_AUTHENTICATION_FAILED'
  if (['ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN'].includes(error?.code) ||
      /^(timeout expired|Connection terminated due to connection timeout)$/i.test(error?.message ?? '')) return 'CONTROL_DATABASE_PRIVATE_CONNECTION_FAILED'
  if (/^(ERR_TLS_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_(VERIFY|GET_ISSUER))/.test(error?.code ?? '')) return 'CONTROL_DATABASE_TLS_FAILED'
  if (error instanceof SyntaxError) return 'INVALID_JSON'
  const value = error?.providerCode ?? error?.message
  return /^[A-Za-z][A-Za-z0-9_.]{2,110}$/.test(value ?? '') ? value : 'OPERATION_FAILED'
}

export function describePlatformError(error) {
  const code = errorCode(error)
  const messages = {
    CONTROL_WEB_PAYMENT_ACL_DRIFT: ['付款表归属、Web 授权来源或列级读取范围无法核实。', '核对表所有者、Web 角色成员关系及 PUBLIC、整表和列级授权来源。保留现有 ACL，确认差异后重新预览。'],
    CONTROL_ADMIN_ACL_READBACK: ['后台数据库有效权限与当前契约不符。', '核对 Web 的表级、列级和 PUBLIC 授权来源。数据库就绪回执暂停签发。'],
    CONTROL_ADMIN_ACL_GUARD: ['后台数据库写入保护未通过核对。', '核对保护触发器及函数身份、执行权限和函数摘要。'],
    PLATFORM_PERMANENT_CONTROL_ADMIN_ACL_READINESS: ['后台权限契约摘要或迁移账本缺失，或与目标环境不匹配。', '使用同一环境材料重新预览并批准 foundation:init，独立回读后重新生成 Web 配置和发布计划。'],
    PLATFORM_ENTITLEMENT_SCOPE_DRIFT: ['已有权益的订阅、实例或状态与其归属不一致。', '先只读核对已有权益，确认修正范围后再重新预览。'],
    INSTALL_STACK_NAME_OCCUPIED: ['目标平台或 Cell 栈已存在。', '使用已有平台的实际栈绑定和 update 材料。已批准的首次部署续跑沿用原部署计划。'],
    INSTALL_WEB_SERVICE_OCCUPIED: ['目标 Web 服务或任务已存在。', '核对其栈、集群和任务归属后，以实际绑定重新预览。'],
    UPDATE_WEB_SERVICE_OCCUPIED: ['平台栈模板缺少 Web 资源，但目标 ECS 服务或仍占用支付配置的任务已存在。', '核对原 Web 的实际归属和固定版本权限，保留原资源。确认绑定后重新预览。'],
    STRIPE_RUNNING_TASK_INVENTORY_INCOMPLETE: ['ECS Web 任务清册存在后续页，当前无法证明服务和任务均已退出。', '核对原 Web 任务是否已排空，取得完整状态后重新预览。'],
    CONTROL_CONFIG_NOT_FOUND: ['未找到控制数据库部署配置文件。', '请先执行 foundation:control，或核对 --config 的完整路径。'],
    INPUT_OR_OUTPUT_PATH_MISSING: ['输入文件或输出目录不存在。', '核对材料、配置、计划文件及输出目录的完整路径。'],
    OUTPUT_DIRECTORY_NOT_FOUND: ['输出目录不存在。', '创建并核对目标目录，再执行原命令。'],
    OUTPUT_EXISTS: ['输出文件已存在。', '保留原计划或回执，指定一个新的 --out 文件；续跑请使用原 plan/apply。'],
    INVALID_JSON: ['材料文件的 JSON 格式错误。', '核对文件格式及原回执，不要修改已批准的计划。'],
    PLATFORM_CONTROL_TARGET_REQUIRED: ['缺少完整的控制库目标及运行身份配置。', '先执行 foundation:control 并使用生成的 deploy-control.json。'],
    CONTROL_DEPLOYMENT_RECEIPT_MISSING_OR_CONFLICTING: ['没有与原批准计划匹配的唯一基础设施完成回执。', '核对 evidence 目录、两栈实际 StackId、模板摘要和原部署结果。'],
    CONTROL_DEPLOYMENT_RECEIPT_CHANGED: ['本轮绑定的基础设施部署回执缺失或发生变化。', '恢复原回执后按同一计划继续。'],
    CONTROL_FOUNDATION_PLAN_MISMATCH: ['基础设施计划与原部署配置或目标环境不匹配。', '恢复原 deploy.json、foundation.plan.json 和历史备份。'],
    CONTROL_MASTER_SECRET_REQUIRED: ['RDS 托管管理员 Secret 尚未就绪。', '核对已部署 RDS 的 MasterUserSecret 状态；只有同实例的有效托管 Secret 可自动使用。'],
    CONTROL_PREPARATION_RECEIPT_MISMATCH: ['控制库准备回执与目标配置不一致。', '恢复本环境的 deploy-control.json 及 foundation:control 回执。'],
    CONTROL_INIT_APPROVED_IMAGE_REQUIRED: ['目标仓库没有符合条件的现有初始化镜像。', '核对平台发布回执；可在预览时用 --image 指定该私有仓库的完整镜像摘要。'],
    CONTROL_INIT_ECR_REPOSITORY: ['无法确认本环境的 ECR 仓库或其不可变标签。', '核对目标私有仓库；仓库使用可变标签时，在预览中用 --image 固定批准的镜像摘要。'],
    PLATFORM_WEB_RELEASE_IMAGE_SCOPE: ['发布镜像的账号、区域、仓库或摘要与目标绑定不一致。', '使用同一材料、Profile 和目标私有 ECR 的完整镜像摘要。'],
    PLATFORM_WEB_RELEASE_TAG_MISSING: ['固定镜像没有可追溯的 GitHub Actions 发布标签。', '核对该摘要对应的发布记录及 sha-<40位提交>-<运行号> 标签。'],
    PLATFORM_WEB_RELEASE_COMMIT_CONFLICT: ['同一镜像摘要的发布标签或显式提交存在冲突。', '核对 ECR 中该摘要的发布标签及指定版本；确认来源后重试原命令。'],
    PLATFORM_WEB_RELEASE_RECEIPT_MISMATCH: ['Web 发布回执与原计划、数据库就绪回执或镜像绑定不一致。', '保留原材料，核对同一次初始化及该摘要的 ECR 发布记录。'],
    PLATFORM_WEB_RELEASE_SELECTION_CONFLICT: ['预览的 --image 与材料里显式指定的发布镜像不同。', '选定同一镜像摘要后再预览。'],
    CONTROL_INIT_APPROVED_TARGET_CHANGED: ['预览后的配置、资源、Secret 版本或工具源码发生变化。', '核对实际差异；确认无在途操作后重新预览。'],
    CONTROL_INIT_TASK_TIMEOUT: ['任务在本轮时限内未确认退出，已进入清理。', '检查本次结果；若报告待清理，使用原 --apply 继续核销。'],
    CONTROL_INIT_TASK_SUBMISSION_UNRESOLVED: ['尚未从 ECS 确认本次 RunTask 的结果。', '保留计划与 journal，使用原 --apply 回查本次任务身份。'],
    CONTROL_INIT_MANAGED_ENI_RELEASE_PENDING: ['ECS 托管网络接口或临时 IPv4 尚未释放。', '等待服务释放后使用原 --apply 独立核销。'],
    CONTROL_INIT_TASK_DEFINITION_RELEASE_PENDING: ['ECS 任务定义删除仍在等待服务完成。', '等待任务定义释放后使用原 --apply 核销。'],
    CONTROL_INIT_TASK_DEFINITION_DELETION_UNCONFIRMED: ['尚未确认原任务定义进入 DELETE_IN_PROGRESS。', '使用原初始化 --apply 核对任务定义状态。'],
    CONTROL_INIT_SAVED_READBACK_MISMATCH: ['控制库原回执、SQL 计划、任务或目标绑定不一致。', '保留原初始化材料，核对同一批准下的 journal、SQL 计划及原回执。'],
    CONTROL_INIT_WEB_DEPLOYMENT_BLOCKED: ['控制库初始化的安全资源尚未完成核销。', '按原批准运行 foundation:init --apply，取得允许 Web 发布的就绪回执后重新生成 Web 配置。'],
    CONTROL_SECRET_CREATE_UNCONFIRMED: ['Secret 创建结果尚未独立确认。', '保留本次计划和 journal，原命令 --apply 再次回读。'],
    CONTROL_WEB_POLICY_WRITE_UNCONFIRMED: ['Web 执行角色权限写入结果尚未确认。', '保留原计划及 journal，重复 --apply 核对准确策略。'],
    FOUNDATION_CONTROL_PLAN_CHANGED: ['基础设施、Secret 或执行身份与已批准的控制库计划不一致。', '核对原计划与现场变化，再决定是否重新预览。'],
    CONTROL_DATABASE_PRIVATE_CONNECTION_FAILED: ['本机无法建立 RDS 私网连接。', '使用已有获批的 VPC 私网来源再次执行控制库 plan/apply；已完成的 AWS 配置准备继续有效。'],
    CONTROL_DATABASE_AUTHENTICATION_FAILED: ['控制数据库认证失败。', '核对 RDS 托管管理员 Secret 及固定版本的运行凭据；先确认实际数据库状态。'],
    CONTROL_DATABASE_TLS_FAILED: ['控制数据库 TLS 身份校验失败。', '核对目标私网端点及固定版本 RDS CA，不关闭 TLS 验证。'],
  }
  const pair = messages[code] ?? (/ExpiredToken|InvalidClientTokenId|UnrecognizedClient|AWS_LOGIN_REQUIRED/.test(code) ?
    ['AWS 登录已过期或凭据无效。', '刷新同一 AWS Profile 的登录后重新执行。'] :
    /AccessDenied|Unauthorized/.test(code) ? ['AWS 实际操作权限不足。', '核对所报告的执行身份、API 和资源权限后重试。'] :
    /(?:RDS_CA_|CONTROL_DATABASE_TLS)/.test(code) ? ['固定版本 RDS CA 或 TLS 校验失败。', '核对区域 CA 的摘要、证书和目标端点。'] :
    /Secret|SECRET/.test(code) ? ['Secret 资源、归属或固定版本无法核实。', '核对指定 Secret 的 ARN、版本和归属，保留原凭据。'] :
    /STACK|StackId/.test(code) ? ['栈物理身份或状态无法核实。', '核对原部署计划及实际 StackId，保留历史回执。'] :
    ['部署工具未能通过当前步骤的校验。', '核对所报告的具体配置字段、操作或资源，并保留已批准的计划及回执。'])
  return { code, message: pair[0], solution: pair[1], ...(error?.file && { file: error.file }),
    ...(Array.isArray(error?.issues) && { issues: error.issues }), ...(error?.awsDiagnostic && { aws: error.awsDiagnostic }) }
}

export async function readPlatformJson(file, missingCode = 'INPUT_OR_OUTPUT_PATH_MISSING') {
  try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')) }
  catch (error) {
    if (error.code === 'ENOENT') throw Object.assign(Error(missingCode), { file })
    if (error instanceof SyntaxError) throw Object.assign(Error('INVALID_JSON'), { file })
    throw error
  }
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
      if (!error.providerCode && /(?:Error loading SSO Token|SSO session.*expired|Token has expired|Unable to locate credentials|login session.*expired)/i.test(cause.stderr ?? ''))
        error.providerCode = 'AWS_LOGIN_REQUIRED'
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

export const platformOperationLockKey = scope => 'platform#' + scope.account + '#' + scope.region + '#' + scope.stackName
export const platformOperationIntentKey = (scope, approval, id) =>
  platformOperationLockKey(scope) + '#intent#' + approval + '#' + hash(id)

function awsCoordination(request, scope, approval, config) {
  const TableName = scope.coordinationTable
  const lockKey = platformOperationLockKey(scope)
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
          TableName, Item: { ...key(platformOperationIntentKey(scope, approval, id)), inputSha256: { S: inputSha256 } },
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

export async function runPlatformCli(options) {
  const { operation, argv, lockMaterials } = options
  if (argv.length === 1 && argv[0] === '--help') {
    const entry = { deploy: 'deploy.mjs', delete: 'delete-platform.mjs', control: 'prepare-platform-control.mjs' }[operation]
    const command = 'node --experimental-strip-types ops/platform-hosting-deploy-v1/' + entry
    return { usage: [
      command + ' [plan] --config <json> --profile <profile> --out <plan.json>',
      command + ' apply --config <json> --profile <profile> --plan <plan.json> --approve <sha256> ' +
        (operation === 'delete' ? '[--evidence <directory>]' : '--evidence <external-directory>'),
      ...(operation === 'deploy' ? [command + ' recover-acceptance --config <original-config> --profile <profile> --plan <original-plan> --approve <sha256> --evidence <original-directory>'] : []),
      ...(operation === 'delete' ? [command + ' resources --review <review.md> --ids <id,list,or-range> [--apply]'] : []),
      ...(operation === 'delete' ? [
        command + ' failed-first-open <executionId> plan --config <json> --profile <profile> --out <plan.json>',
        command + ' failed-first-open <executionId> apply --config <json> --profile <profile> --plan <plan.json> --approve <sha256>',
      ] : []),
    ], defaultAction: 'plan', offlineTestSourceOption: '--offline-adapter <module>' }
  }
  const { command, values } = argumentsFor(argv, operation)
  const readConfig = () => readPlatformJson(values['--config'], operation === 'control' ? 'CONTROL_CONFIG_NOT_FOUND' : 'INPUT_OR_OUTPUT_PATH_MISSING')
  const rawConfig = await readConfig()
  const unlock = await lockMaterials?.(rawConfig, dirname(resolve(values['--config'])))
  try {
    if (unlock) requireState(hash(await readConfig()) === hash(rawConfig), 'DEPLOYMENT_CONFIG_CHANGED_BEFORE_LOCK')
    return await runConfiguredPlatformCli(options, command, values, rawConfig)
  } finally { await unlock?.() }
}

async function runConfiguredPlatformCli({ operation, argv, createAdapter, plan, apply, validateApproved, preflightApproved,
  afterIdentity, afterResult, recoverAcceptance, tenantCleanup = false }, command, values, rawConfig) {
  const scope = validateScope(configuredPlatformScope(rawConfig, operation, { tenantCleanup }))
  const configSha256 = hash(rawConfig)
  const config = operation === 'delete' && rawConfig.target ?
    { ...rawConfig, deletion: configuredPlatformDeletion(rawConfig.target).settings } : rawConfig
  const filename = values['--offline-adapter'] && resolve(values['--offline-adapter'])
  const execution = filename ? 'offline:' + createHash('sha256').update(await readFile(filename)).digest('hex') : 'aws'
  const approval = values['--approve']
  const expected = command === 'apply' ? await readPlatformJson(values['--plan']) : null
  if (expected) {
    requireState(expected.schema === 'techlong/platform-operation/v1' && expected.operation === operation &&
      expected.execution === execution && expected.configSha256 === configSha256 &&
      hash(expected.scope) === hash(scope) && hash(expected) === approval, 'APPROVED_PLAN_MISMATCH')
    validateApproved?.(expected.details, scope, config)
    requireState(expected.details?.blocked !== true, 'DEPLOYMENT_PLAN_HAS_BLOCKERS')
  }
  const offline = filename ? await import(pathToFileURL(filename).href) : null
  const transport = offline?.createOfflineTransport ? await offline.createOfflineTransport({ operation, config, scope,
    ...(recoverAcceptance && { acceptanceRecovery: true }) }) : null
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
  const adapter = await factory({ operation, config, scope, request, transport, approvedDetails: expected?.details,
    ...(filename && { createAdapter }) })
  const identify = async () => boundIdentity(scope, await adapter.identity())
  const identity = await identify()
  if (expected) requireState(hash(expected.identity) === hash(identity), 'APPROVED_EXECUTION_IDENTITY_CHANGED')
  if (recoverAcceptance) {
    requireState(expected && request, 'WEB_ACCEPTANCE_RECOVERY_APPROVED_PLAN_REQUIRED')
    const result = await recoverAcceptance({ config, scope, request, transport, adapter, identity, approval, expected,
      directory: dirname(resolve(values['--config'])), evidence: resolve(values['--evidence']) })
    const deploymentHistory = result.ok && await afterResult?.({ configPath: resolve(values['--config']),
      planPath: resolve(values['--plan']), resultPath: result.evidence })
    return { ...result, ...(deploymentHistory && { deploymentHistory }) }
  }
  const followup = await afterIdentity?.({ directory: dirname(resolve(values['--config'])), config, scope, identity, request, command,
    ...(values['--evidence'] && { evidence: resolve(values['--evidence']) }) })
  const context = { scope, config, adapter, identify, identity, followup }
  if (command === 'plan') {
    const details = await plan(context)
    const manifest = {
      schema: 'techlong/platform-operation/v1', operation, execution, scope, identity, configSha256,
      planId: randomUUID(), plannedAt: new Date().toISOString(), details: readCounts ? { ...details, readCounts } : details,
    }
    let output = values['--out']
    if (output) try { await writeNew(output, manifest) }
    catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(Error('OUTPUT_DIRECTORY_NOT_FOUND'), { file: values['--out'] })
      if (error.code !== 'EEXIST') throw error
      if (operation !== 'deploy' || !config.controlPreparation) throw Object.assign(Error('OUTPUT_EXISTS'), { file: values['--out'] })
      const prior = await readPlatformJson(output)
      requireState(prior.schema === manifest.schema && prior.operation === 'deploy' && hash(prior.scope) === hash(scope), 'DEPLOYMENT_PLAN_OUTPUT_SCOPE')
      output = resolve(dirname(output), 'web.plan.' + hash(manifest) + '.json')
      await writeNew(output, manifest)
    }
    return { sha256: hash(manifest), manifest, ...(output && operation === 'deploy' && config.controlPreparation && { output }), ...followup }
  }

  const directory = resolve(values['--evidence'] ?? join(dirname(resolve(values['--plan'])), 'delete-evidence'))
  const deploymentRecovery = result => {
    if (operation !== 'deploy' || !result.stack) return result
    const allowed = result.stack.originalPlanResumeAllowed && result.readbackStack?.originalPlanResumeAllowed !== false
    const quote = value => /^[A-Za-z0-9_./\\:-]+$/.test(value) ? value : "'" + value.replaceAll("'", "''") + "'"
    return { ...result, originalPlanResumeAllowed: Boolean(allowed),
      ...(allowed ? {
        resumeCommand: ['node', '--experimental-strip-types', '.\\ops\\platform-hosting-deploy-v1\\deploy.mjs', ...argv].map(quote).join(' '),
        nextAction: 'Resolve the reported AWS read/authorization condition, then resume the unchanged approved plan. The original write intents remain in force.',
      } : { nextAction: 'Verify the reported stack identity, approved source or physical bindings before continuing.' }) }
  }
  try {
    await preflightApproved?.({ ...context, approval }, expected.details)
  } catch (error) {
    if (operation !== 'deploy' || !error.stackDiagnostic) throw error
    await mkdir(directory, { recursive: true })
    const evidence = join(directory, approval + '-result-' + randomUUID() + '.json')
    const result = deploymentRecovery({ ok: false, outcome: 'RESULT_UNCONFIRMED', stage: 'PREFLIGHT', writes: 0,
      automaticCleanup: false, lockTouched: false, code: errorCode(error), stack: error.stackDiagnostic,
      completedStages: adapter.completedStages?.() ?? [], ...(error.awsDiagnostic && { aws: error.awsDiagnostic }) })
    await writeNew(evidence, { operation, approval, scope, result })
    return { ...result, approvedSha256: approval, evidence }
  }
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
    const result = deploymentRecovery(await apply(context, expected.details, { approval, writeOnce, resuming }))
    await writeNew(resultPath, { operation, approval, scope, result })
    finished = true
    let deploymentHistory
    if (result.ok && afterResult) try {
      deploymentHistory = await afterResult({ configPath: resolve(values['--config']), planPath: resolve(values['--plan']), resultPath })
    } catch (error) {
      hold = true
      return { ok: false, outcome: 'RESULT_UNCONFIRMED', stage: 'DEPLOYMENT_HISTORY', webAccepted: true, writes: result.writes,
        code: errorCode(error), approvedSha256: approval, evidence: resultPath, hold }
    }
    hold = result.hold ?? (result.ok === true ? false : hold)
    return { ...result, approvedSha256: approval, evidence: resultPath, ...(deploymentHistory && { deploymentHistory }), ...followup }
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
    console.error(JSON.stringify({ status: 'INCOMPLETE', ...describePlatformError(error) }))
    process.exitCode = 2
  }
}
