import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import { promisify } from 'node:util'
import { awsDiagnostic, parseAwsCliFailure, requireState, writeNew } from './permanent-cli.mjs'

const exec = promisify(execFile)
const utf8 = new TextDecoder('utf-8', { fatal: true })
const retryable = new Set(['Throttling','ThrottlingException','TooManyRequestsException','RequestLimitExceeded',
  'ProvisionedThroughputExceededException','LimitExceededException','InternalServerError','InternalError','InternalFailure',
  'ServiceUnavailable','ServiceUnavailableException','RequestTimeout','RequestTimeoutException','CONTROL_IMPORT_AWS_NETWORK_TIMEOUT',
  'CONTROL_IMPORT_AWS_NETWORK_RETRYABLE', 'AWS_REQUEST_UNCONFIRMED'])

export const importAwsReasons = {
  CONTROL_IMPORT_AWS_ENCODING: 'AWS CLI 字符编码失败，或输出包含无效 UTF-8。',
  CONTROL_IMPORT_AWS_CLI_FAILED: 'AWS CLI 子进程退出，且未返回可识别的 AWS 服务错误。',
  CONTROL_IMPORT_AWS_NETWORK_TIMEOUT: 'AWS CLI 请求超时。',
  CONTROL_IMPORT_AWS_NETWORK_RETRYABLE: 'AWS CLI 连接端点或读取响应时中断。',
  CONTROL_IMPORT_AWS_JSON_INVALID: 'AWS CLI 返回的 UTF-8 内容不是有效 JSON。',
  CONTROL_IMPORT_AWS_RESPONSE_TOO_LARGE: 'AWS CLI 输出超过本机缓冲上限。',
  AWS_LOGIN_REQUIRED: '当前 AWS 登录凭据已过期或不可用。',
  CONTROL_IMPORT_RESULT_MISSING: '原任务已正常退出，但准确的 DynamoDB 结果记录缺失。',
  CONTROL_IMPORT_RESULT_TOO_LARGE: 'DynamoDB 导入结果超过导入执行程序的传输上限。',
  CONTROL_IMPORT_RESULT_JSON_INVALID: '原 DynamoDB 结果载荷不是有效 JSON。',
  CONTROL_IMPORT_RESULT_BINDING: '原 DynamoDB 结果的批次、步骤、目标或计划摘要不匹配。',
}

function cliFailure(cause) {
  const stderr = Buffer.isBuffer(cause.stderr) ? cause.stderr.toString('utf8') : String(cause.stderr ?? '')
  const { providerCode: provider } = parseAwsCliFailure(stderr)
  const login = /^(?:ExpiredToken(?:Exception)?|InvalidClientTokenId|UnrecognizedClientException|InvalidIdentityToken|TokenRefreshRequired)$/i.test(provider ?? '') ||
    /(?:Error loading SSO Token|SSO session.*expired|Token has expired|Unable to locate credentials|login session.*expired)/i.test(stderr)
  let code
  if (cause.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') code = 'CONTROL_IMPORT_AWS_RESPONSE_TOO_LARGE'
  else if (/(?:charmap|codec).*(?:can't|cannot|could not) encode|Unicode(?:Encode|Decode)Error/i.test(stderr)) code = 'CONTROL_IMPORT_AWS_ENCODING'
  else if (login) code = 'AWS_LOGIN_REQUIRED'
  else if (provider) code = provider
  else if (cause.killed || cause.code === 'ETIMEDOUT' || /(?:connect|read) timeout|timed out/i.test(stderr)) code = 'CONTROL_IMPORT_AWS_NETWORK_TIMEOUT'
  else if (/Could not connect to the endpoint|Connection (?:was closed|reset|aborted)|NameResolutionError|Temporary failure in name resolution/i.test(stderr)) code = 'CONTROL_IMPORT_AWS_NETWORK_RETRYABLE'
  else code = 'CONTROL_IMPORT_AWS_CLI_FAILED'
  return Object.assign(Error(code), { ...(provider && { providerCode:provider }), ...(Number.isInteger(cause.code) && { exitCode:cause.code }) })
}

export function createControlImportAwsRequest({ region, profile, run = exec }) {
  requireState(/^[A-Za-z0-9_.-]+$/.test(profile ?? ''), 'EXPLICIT_AWS_PROFILE_REQUIRED')
  return async (service, operation, input = {}, requestRegion = region) => {
    requireState(/^[a-z][a-z0-9-]+$/.test(service) && /^[a-z][a-z0-9-]+$/.test(operation) &&
      /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(requestRegion), 'INVALID_AWS_OPERATION')
    const payload = JSON.stringify(input)
    // AWS CLI can render an empty GetItem response as zero bytes. Project the
    // optional member so absence is explicit and empty stdout remains an error.
    const getItem = service === 'dynamodb' && operation === 'get-item'
    const file = Buffer.byteLength(payload) > 8000 || /[^\x00-\x7f]/.test(payload) ? join(tmpdir(), `techlong-import-aws-${randomUUID()}.json`) : null
    if (file) await writeNew(file, input)
    const env = { ...process.env, AWS_CLI_OUTPUT_ENCODING:'UTF-8', AWS_CLI_FILE_ENCODING:'UTF-8', AWS_MAX_ATTEMPTS:'1',
      AWS_PAGER:'', AWS_CLI_AUTO_PROMPT:'off', AWS_CLI_ERROR_FORMAT:'json', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true' }
    for (const name of ['TECHLONG_CONTROL_IMPORT_SOURCE_URL','TECHLONG_CONTROL_IMPORT_TARGET_URL','TECHLONG_PLATFORM_CONTROL_ADMIN_RDS_URL',
      'TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN','TECHLONG_PLATFORM_ACCEPTANCE_COOKIE','TECHLONG_PLATFORM_DELETE_CONTROL_RDS_URL']) delete env[name]
    try {
      let stdout
      try {
        ;({ stdout } = await run('aws', [service,operation,'--region',requestRegion,'--profile',profile,'--output','json',
          '--no-cli-auto-prompt','--no-cli-pager','--no-paginate', ...(getItem ? ['--query','{Item:Item}'] : []),
          '--cli-input-json',file ? 'file://' + file : payload],
        { env, windowsHide:true, timeout:60000, maxBuffer:16*1024*1024, encoding:'buffer' }))
      } catch (cause) { throw cliFailure(cause) }
      let json
      try { json = utf8.decode(stdout) } catch { throw Object.assign(Error('CONTROL_IMPORT_AWS_ENCODING'), { exitCode:0 }) }
      const invalidJson = transportFailure => Object.assign(Error('CONTROL_IMPORT_AWS_JSON_INVALID'),
        { exitCode:0, ...(getItem && { transportFailure }) })
      if (!json.trim() && /^(get|list|describe|head|simulate)-/.test(operation)) throw invalidJson('EMPTY_STDOUT')
      let response
      try { response = json.trim() ? JSON.parse(json) : {} }
      catch { throw invalidJson('INVALID_JSON') }
      if (getItem && (response === null || typeof response !== 'object' || !Object.hasOwn(response,'Item') ||
        (response.Item !== null && (typeof response.Item !== 'object' || Array.isArray(response.Item)))))
        throw invalidJson('INVALID_GET_ITEM_SHAPE')
      return response
    } finally { if (file) await unlink(file) }
  }
}

export function guardImportAws(request, { identity, pause }) {
  return async (service, operation, input, region) => {
    const maxAttempts = /^(get|list|describe|head|simulate)-/.test(operation) ? 3 : 1
    for (let attempt = 1; ; attempt++) {
      try { return await request(service, operation, input, region) }
      catch (error) {
        const code = error.message === 'AWS_LOGIN_REQUIRED' ? error.message : error.providerCode ?? error.message
        error.awsDiagnostic = { ...awsDiagnostic(service, operation, input, identity),
          ...(error.providerCode && { providerCode:error.providerCode }), ...(Number.isInteger(error.exitCode) && { exitCode:error.exitCode }),
          ...(error.transportFailure && { transport:error.transportFailure }), attempts:attempt,
          reason:importAwsReasons[code] ?? (/AccessDenied|Unauthorized/.test(code) ? '当前 AWS 身份缺少此操作权限。' :
            retryable.has(code) ? 'AWS 服务或连接暂不可用。' : 'AWS 未确认该操作成功。') }
        if (attempt >= maxAttempts || !retryable.has(code)) throw error
        await pause(attempt*250)
      }
    }
  }
}
