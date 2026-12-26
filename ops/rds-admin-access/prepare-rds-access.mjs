import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { digest, loadTarget, readJson, requireFact, same, verifyDatabase, verifyIdentity, verifyVpc } from './rds-target.mjs'
import { applyAccess, changesFor, groupName, observeAccess, readDependencies } from './security-groups.mjs'

const exec = promisify(execFile)
const schema = 'techlong/rds-admin-access-plan/v1'
const usage = 'node .\\ops\\rds-admin-access\\prepare-rds-access.mjs <materials> --profile <profile> [--remove] [--apply]'

function parse(argv) {
  const [directory, ...rest] = argv
  const flags = new Set(rest.filter(value => value.startsWith('--')))
  const index = rest.indexOf('--profile')
  const profile = rest[index + 1]
  requireFact(directory && !directory.startsWith('-') && index >= 0 && /^[a-zA-Z0-9_.-]+$/.test(profile ?? '') &&
    [...flags].every(flag => ['--profile', '--remove', '--apply'].includes(flag)) && rest.length === flags.size + 1 &&
    rest.every((value, position) => position === index + 1 || flags.has(value)) &&
    new Set(rest.filter((_, position) => position !== index + 1)).size === flags.size, 'INVALID_ARGUMENTS', usage)
  return { directory: resolve(directory), profile, remove: flags.has('--remove'), apply: flags.has('--apply') }
}

function awsRequest(region, profile) {
  const env = { ...process.env, AWS_CLI_OUTPUT_ENCODING: 'UTF-8', AWS_CLI_FILE_ENCODING: 'UTF-8',
    AWS_CLI_ERROR_FORMAT: 'json', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true', AWS_MAX_ATTEMPTS: '1' }
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_SECURITY_TOKEN',
    'AWS_ROLE_ARN', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_DEFAULT_PROFILE']) delete env[name]
  return async (service, operation, input = {}) => {
    const read = /^(?:get|describe|list)-/.test(operation)
    const detail = { operation: `${service}:${operation}` }
    let stdout
    try {
      ;({ stdout } = await exec('aws', [service, operation, '--region', region, '--profile', profile, '--output', 'json',
        '--no-cli-pager', '--no-cli-auto-prompt', '--cli-input-json', JSON.stringify(input)],
      { env, timeout: 45000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }))
    } catch (error) {
      let providerCode
      const stderr = String(error.stderr ?? '')
      try { providerCode = JSON.parse(stderr).Code } catch { providerCode = /\(([A-Za-z0-9._-]+)\)/.exec(stderr)?.[1] }
      if (!/^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(providerCode ?? '')) providerCode = undefined
      throw Object.assign(new Error(read ? 'AWS_READ_FAILED' : 'AWS_WRITE_UNCONFIRMED'),
        { detail: { ...detail, providerCode, exitCode: Number.isInteger(error.code) ? error.code : null } })
    }
    if (!read && !stdout.trim()) return {}
    let value
    try { value = JSON.parse(stdout) } catch { /* report only the operation */ }
    requireFact(value && typeof value === 'object' && !Array.isArray(value), 'AWS_RESPONSE_INVALID', detail)
    return value
  }
}

async function writeJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  try { await rename(temporary, path) } finally { await unlink(temporary).catch(() => {}) }
}

function showConnection(scope, live, admin) {
  console.log('\nCloudShell VPC 环境')
  for (const [label, value] of Object.entries({ Region: scope.region, 'VPC ID': scope.vpc, 'Subnet ID': live.subnet,
    'Security Group': groupName, 'Security Group ID': admin, 'RDS ID': live.instance, 'RDS physical ID': live.resourceId,
    Endpoint: live.host, Database: live.database, Port: live.port, Username: live.role, 'Secrets Manager ARN': live.secretArn })) {
    console.log(`${label} = ${value}`)
  }
  const connection = `host=${live.host} port=${live.port} dbname=${live.database} user=${live.role} sslmode=verify-full connect_timeout=8`
  console.log(`\nCloudShell TCP 连通性测试\ntimeout 8 bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ '${live.host}' ${live.port} && echo TCP_OK`)
  console.log(`\nWindows PowerShell 复制本地 RDS CA（运行后将剪贴板内容粘贴到 CloudShell）
$ca = Read-Host '输入本地 RDS CA PEM 文件路径'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $ca).Hash.ToLowerInvariant() -ne '${live.caSha256}') { throw 'RDS CA SHA-256 不匹配' }
$ca64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $ca).Path))
Set-Clipboard -Value ('umask 077 && ca_tmp="$(mktemp)" && printf %s ' + $ca64 + ' | base64 -d > "$ca_tmp" && printf "%s  %s\\n" ${live.caSha256} "$ca_tmp" | sha256sum -c - && RDS_CA_FILE="$ca_tmp"')`)
  console.log(`\nCloudShell 连接 PostgreSQL（在 psql 的提示中输入密码）
PGSSLROOTCERT="${'${RDS_CA_FILE:?先验证 CA 文件}'}" psql -X -W '${connection}'

psql 只读查看
\\conninfo
\\l
\\dn
\\dt public.*
BEGIN READ ONLY;
SELECT current_database(), current_user;
SELECT schemaname, tablename FROM pg_catalog.pg_tables ORDER BY 1, 2;
ROLLBACK;`)
}

async function main(argv) {
  const args = parse(argv)
  const action = args.remove ? 'remove' : 'prepare'
  const target = await loadTarget(args.directory, args.remove)
  const { scope } = target
  const request = awsRequest(scope.region, args.profile)
  const local = join(args.directory, '.rds-admin-access')
  const path = join(local, 'plan.json')
  const saved = args.apply ? await readJson(path) : null
  if (args.apply) {
    const { manifest, approval } = saved ?? {}
    requireFact(manifest?.schema === schema && manifest.action === action && manifest.profile === args.profile &&
      same(manifest.scope, scope) && approval === digest(manifest) &&
      same(manifest.changes, changesFor(manifest.snapshot, manifest.live, args.remove)), 'PLAN_REVIEW_REQUIRED', path)
  }
  const identity = await verifyIdentity(request, target)
  await verifyVpc(request, target)
  const checkLive = () => args.remove ? null : verifyDatabase(request, target)
  const live = await checkLive()
  if (!args.apply) {
    const snapshot = await observeAccess(request, scope, live)
    const changes = changesFor(snapshot, live, args.remove)
    const manifest = { schema, action, profile: args.profile, scope, identity, live, snapshot, changes }
    const approval = digest(manifest)
    const dependencies = args.remove ? await readDependencies(request, snapshot.group) : undefined
    await mkdir(local, { recursive: true })
    await writeJson(path, { approval, manifest })
    console.log(JSON.stringify({ outcome: args.remove ? 'REMOVE_PREVIEW' : 'ACCESS_PREVIEW', approval, scope, live, groupName,
      currentGroup: snapshot.group?.id ?? null, changes, dependencies, rulePort: 5432, plan: path, newFixedMonthlyUsd: 0 }, null, 2))
    console.log('\n核对上述计划后执行')
    console.log(`node .\\ops\\rds-admin-access\\prepare-rds-access.mjs '${args.directory.replaceAll("'", "''")}' --profile ${args.profile}${args.remove ? ' --remove' : ''} --apply`)
    return
  }
  const { manifest, approval } = saved
  requireFact(same(manifest.identity, identity) && same(manifest.live, live), 'AWS_TARGET_CHANGED_REPREVIEW_REQUIRED')
  const finalPath = join(local, `applied-${approval}.json`)
  const previous = await readJson(finalPath).catch(error => {
    if (error.message === 'FILE_NOT_FOUND') return null
    throw error
  })
  requireFact(!previous || previous.approval === approval, 'APPLY_RECEIPT_MISMATCH')
  const attempted = []
  const verifyLive = async () => requireFact(same(await checkLive(), live), 'AWS_TARGET_CHANGED_REPREVIEW_REQUIRED')
  let result
  try {
    result = await applyAccess({ request, manifest, scope, verifyLive, approval, wasApplied: Boolean(previous), attempted })
  } catch (error) {
    const receipt = join(local, `stopped-${approval}-${randomUUID()}.json`)
    await writeJson(receipt, { action, approval, scope, attempted, code: error.message, detail: error.detail })
    error.receipt = receipt
    throw error
  }
  const receipt = { ...result, action, approval, scope, live, attempted, completedAt: new Date().toISOString() }
  const receiptPath = join(local, `result-${approval}-${randomUUID()}.json`)
  await writeJson(receiptPath, receipt)
  if (!previous) await writeJson(finalPath, receipt)
  console.log(JSON.stringify({ ...receipt, receipt: receiptPath, newFixedMonthlyUsd: 0 }, null, 2))
  if (!args.remove) showConnection(scope, live, result.group)
}

try { await main(process.argv.slice(2)) }
catch (error) {
  const solution = {
    ADMIN_GROUP_IN_USE: '退出并删除使用该组的 CloudShell 环境，等 ENI 释放后重跑原 --remove --apply。其他引用由所属资源的操作者核对。',
    ADMIN_GROUP_OWNERSHIP_MISMATCH: '核对同名安全组的归属，工具只管理自身创建且带有准确归属标签的安全组。',
    AWS_READ_FAILED: '核对 Profile 登录、该 API 的权限及网络。',
    AWS_WRITE_UNCONFIRMED: '核对 AWS 错误和当前资源状态后重跑原 --apply，工具会先回读已完成的变更。',
    AWS_WRITE_READBACK_UNCONFIRMED: '待 AWS 资源状态稳定后重跑原 --apply。',
    PLAN_REVIEW_REQUIRED: '使用同一 Profile、材料目录和操作类型生成并核对新预览。',
    FILE_NOT_FOUND: '核对材料目录。缺少工具计划时先运行不带 --apply 的命令。',
  }[error.message] ?? '核对报错对应的材料、资源及当前计划。目标变化时先生成并核对新预览。'
  console.error(JSON.stringify({ outcome: 'ADMIN_ACCESS_STOPPED', code: error.detail !== undefined ||
    /^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : 'LOCAL_IO_OR_PROGRAM_ERROR', detail: error.detail,
    receipt: error.receipt, solution }, null, 2))
  process.exitCode = 1
}
