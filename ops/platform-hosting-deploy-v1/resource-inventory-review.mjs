import { requireState } from './permanent-cli.mjs'
import { formatReviewedResourceCell, indexReviewedResources } from './resource-review-selection.mjs'

const global = '全局'
const regionLabels = {
  'ap-northeast-1': '东京',
  'ap-south-1': '孟买',
  'ca-central-1': '加拿大中部',
  'us-east-1': '弗吉尼亚北部',
  [global]: '全局服务',
}
const indexKinds = new Set(['带标签资源索引', 'Resource Explorer 资源索引', 'Resource Explorer 索引'])
const resourcePurposes = {
  'CloudFormation 栈': '由 CloudFormation 管理的资源，处置前核对整个栈及其引用。',
  'API 自定义域名': 'API Gateway 自定义入口域名。',
  'REST API 自定义域名': 'REST API Gateway 自定义入口域名。',
  'HTTP/WebSocket API': 'API Gateway HTTP 或 WebSocket 接口。',
  'REST API': 'API Gateway REST 接口。',
  'API VPC Link': 'API Gateway 访问 VPC 内部资源的连接。',
  'ECS 集群': 'ECS 服务与任务运行范围。',
  'ECS 任务定义': 'ECS 容器运行配置版本。',
  'ECS 服务': 'ECS 按期望数量维持任务的服务。',
  'ECS 任务': 'ECS 容器工作负载实例。',
  'EC2 密钥对': 'EC2 实例 SSH 登录使用的公钥登记。',
  '安全组': 'VPC 资源出入站访问控制。',
  '网络接口': 'VPC 资源的网络连接。',
  '目标组': '负载均衡后端目标及健康检查配置。',
  'ACM 证书': 'TLS 证书。',
  'ECR 仓库': '容器镜像存储。',
  'S3 桶': '对象存储容器。',
  'DynamoDB 表': 'DynamoDB 数据表。',
  'CloudFront 源站控制': 'CloudFront 向源站发出签名请求的访问控制。',
  'Lambda 函数': 'Lambda 事件驱动计算函数。',
  '日志组': 'CloudWatch Logs 日志分组与保留配置。',
  'Secret': 'Secrets Manager 管理项。',
  '参数存储': 'Systems Manager Parameter Store 配置项。',
  'IAM 角色': 'IAM 可承担身份。',
  'IAM 客户托管策略': 'IAM 客户托管权限策略。',
  'IAM 用户': 'AWS 账户身份。',
  'IAM OIDC 提供者': 'IAM 账户级 OIDC 联合信任。',
  '预算规则': 'AWS Budgets 用量、费用或预算告警配置。',
}

const resourceKey = (region, kind, id) => JSON.stringify([region, kind, id])
const count = value => Number.isInteger(value) && value >= 0 ? value : '未核实'
const serviceCheck = (checks, region, service, api) => checks.some(check =>
  check.region === region && check.service === service && check.api === api && check.state === 'ok')

function cell(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\r\n]+/g, ' ').replace(/[\\|\`\[\]*_!]/g, '\\$&')
}

function tableLine(cells) {
  return '| ' + cells.join(' | ') + ' |'
}

function table(out, headers) {
  out.push(tableLine(headers), tableLine(headers.map(() => '---')))
}

function noteIndex(notes) {
  requireState(Array.isArray(notes), 'RESOURCE_REVIEW_NOTES_INVALID')
  const index = new Map()
  for (const note of notes) {
    requireState(note && [note.region, note.kind, note.physicalId, note.purpose]
      .every(value => typeof value === 'string' && value.trim()) &&
      [note.warning, note.source].every(value => value === undefined || typeof value === 'string'),
    'RESOURCE_REVIEW_NOTES_INVALID')
    const key = resourceKey(note.region, note.kind, note.physicalId)
    requireState(!index.has(key), 'RESOURCE_REVIEW_DUPLICATE_NOTE')
    index.set(key, note)
  }
  return index
}

function stackMembers(rows) {
  const members = new Map()
  for (const stack of rows.filter(row => row.kind === 'CloudFormation 栈')) {
    for (const resource of stack.liveMembers ?? []) {
      if (resource.status === 'DELETE_COMPLETE' || resource.status === 'DELETE_SKIPPED') continue
      const id = resource.physical
      if (!id) continue
      const owners = members.get(id) ?? new Map()
      owners.set(resourceKey(stack.region, stack.kind, stack.id), { region: stack.region, name: stack.id })
      members.set(id, owners)
    }
  }
  return members
}

function interfaceCounts(rows) {
  const references = new Map()
  for (const row of rows.filter(row => row.kind === '网络接口')) {
    for (const group of row.securityGroups ?? []) {
      const key = resourceKey(row.region, '安全组', group)
      references.set(key, (references.get(key) ?? 0) + 1)
    }
  }
  return references
}

function resourceState(row, context) {
  const parts = []
  const status = row.StackStatus ?? row.DBInstanceStatus ?? row.VpcLinkStatus ?? row.LifeCycleState ??
    row['State.Name'] ?? row['State.Code'] ?? row['Status.Code'] ?? row.status ?? row.Status ??
    row.State ?? row.StateValue ?? row.Type
  if (typeof status === 'string') parts.push(status)
  switch (row.kind) {
    case 'CloudFormation 栈':
      parts.push('栈成员 ' + count(row.liveMembers?.length))
      break
    case 'API 自定义域名':
      if (row.mappings?.length) parts.push('映射 ' + row.mappings.map(item => item.api + '/' + item.stage).join('、'))
      else parts.push('API 映射 ' + count(row.mappings?.length))
      break
    case 'HTTP/WebSocket API': {
      const links = new Set(row.integrations?.map(item => item.connection).filter(Boolean))
      if (row.stages?.length) parts.push('阶段 ' + row.stages.join('、'))
      if (links.size) parts.push('私网连接 ' + [...links].join('、'))
      break
    }
    case '安全组': {
      const interfaces = context.interfaces.get(resourceKey(row.region, row.kind, row.id))
      if (interfaces) parts.push('盘点中有 ' + interfaces + ' 张网卡引用')
      break
    }
    case 'ACM 证书':
      if (Array.isArray(row.inUseBy)) parts.push('服务引用 ' + row.inUseBy.length)
      else if (row.InUse === true) parts.push('存在服务引用')
      break
    case 'ECS 集群':
      parts.push('活跃服务 ' + count(row.activeServices), '运行任务 ' + count(row.running))
      break
    case 'ECR 仓库':
      parts.push('镜像 ' + count(row.imageCount))
      break
    case 'DynamoDB 表':
      if (Number.isFinite(row.size)) parts.push('大小 ' + row.size + ' B')
      break
    case 'S3 桶':
      if (row.versioning) parts.push('版本控制 ' + row.versioning)
      break
    case 'Secret':
      if (row.DeletedDate) parts.push('已排定删除')
      break
    case '日志组':
      if (Number.isFinite(row.storedBytes)) parts.push('已存 ' + row.storedBytes + ' B')
      if (Number.isFinite(row.retentionInDays)) parts.push(row.retentionInDays + ' 天保留')
      break
    case 'IAM 客户托管策略':
      parts.push('附着 ' + count(row.AttachmentCount), '作权限边界 ' + count(row.PermissionsBoundaryUsageCount))
      break
    case '预算规则':
      if (row['BudgetLimit.Amount'] && row['BudgetLimit.Unit']) {
        parts.push([row.TimeUnit, row['BudgetLimit.Unit'], row['BudgetLimit.Amount']].filter(Boolean).join(' ') + ' 阈值')
      }
      break
    case '目标组':
      parts.push('负载均衡器 ' + count(row.LoadBalancerArns?.length), '注册目标 ' + count(row.registeredTargets?.length))
      break
    default:
      break
  }
  return parts.join('，') || '已列出'
}

function resourceWarnings(row, note, owners) {
  const warnings = []
  if (row.DeletedDate) warnings.push('等待 AWS 删除')
  if (row.kind === 'ECS 集群' && row.status === 'INACTIVE') warnings.push('非活动记录')
  if (row.RequesterManaged === true) warnings.push('服务托管')
  if (row.InUse === true || row.inUseBy?.length || row.mappings?.length || row.LoadBalancerArns?.length ||
    row.AttachmentCount > 0 || row.PermissionsBoundaryUsageCount > 0) {
    warnings.push('仍有关联')
  }
  if (owners.size) warnings.push('核对所属栈 ' + [...owners].join('、'))
  if (note?.warning) warnings.push(note.warning)
  return warnings.join('。') || '待审核'
}

function incomplete(checks) {
  return checks.filter(check => check.state === 'unconfirmed' &&
    !(check.service === 'resource-explorer-2' && check.api === 'search' &&
      serviceCheck(checks, check.region, 'resource-explorer-2', 'list-resources')))
}

function formatTimeZone(timeZone) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone, dateStyle: 'medium', timeStyle: 'medium', hour12: false,
    })
  } catch {
    throw new Error('RESOURCE_REVIEW_TIME_ZONE_INVALID')
  }
}

export function renderResourceReview(evidence, {
  timeZone = 'America/Winnipeg', notes = [], evidenceLink = 'inventory-evidence.json',
} = {}) {
  requireState(/^\d{12}$/.test(evidence?.account ?? '') && Number.isFinite(Date.parse(evidence.observedAt)) &&
    (evidence.startedAt === undefined || Number.isFinite(Date.parse(evidence.startedAt))) &&
    Array.isArray(evidence.checks) && evidence.checks.every(check => check &&
      [check.region, check.service, check.api, check.state].every(value => typeof value === 'string')),
  'INVALID_RESOURCE_REVIEW_INVENTORY')
  const index = indexReviewedResources(evidence)
  const annotations = noteIndex(notes)
  const observedTime = formatTimeZone(timeZone)
  const label = region => region === global ? regionLabels[global] :
    [regionLabels[region], region].filter(Boolean).join(' ')
  const regions = [...evidence.regions, global]
  const checks = evidence.checks
  const unconfirmed = incomplete(checks)
  const domainKeys = new Set(evidence.resources.filter(row => row.kind === 'API 自定义域名')
    .map(row => resourceKey(row.region, row.kind, row.id)))
  const listed = evidence.resources.filter(row => !row.outsideRegion && !indexKinds.has(row.kind) &&
    !(row.kind === 'REST API 自定义域名' && domainKeys.has(resourceKey(row.region, 'API 自定义域名', row.id))))
  const context = { owners: stackMembers(listed), interfaces: interfaceCounts(listed) }
  const output = [
    '# AWS 资源盘点审核清单',
    '',
    'AWS 账户 `' + evidence.account + '`。盘点记录 ' + observedTime.format(new Date(evidence.observedAt)) + '（' +
      cell(timeZone) + '）。',
    ...(evidence.startedAt ? ['开始时间 ' + observedTime.format(new Date(evidence.startedAt)) + '。'] : []),
    '',
    '编号仅绑定本次清册。核对删除对象时，请使用本表与同一份盘点证据。',
    '',
    '## 覆盖概览',
    '',
  ]
  table(output, ['区域', '盘点对象', '审核编号', '成功或确认查无的检查', '仍未核实的检查'])
  const reviewed = [...index]
  for (const region of regions) {
    const rows = listed.filter(row => row.region === region)
    const selected = reviewed.filter(([, entry]) => entry.observed.region === region)
    output.push(tableLine([
      label(region), rows.length, selected.length,
      checks.filter(check => check.region === region && ['ok', 'absent'].includes(check.state)).length,
      unconfirmed.filter(check => check.region === region).length,
    ]))
  }
  output.push('', '盘点对象数以服务返回的对象及配置记录为准。默认资源和辅助索引省略审核编号。', '')
  for (const region of regions) {
    output.push('## ' + label(region), '')
    const rows = reviewed.filter(([, entry]) => entry.observed.region === region)
    if (!rows.length) {
      output.push('在已取得的证据中没有可列出审核编号的对象。', '')
      continue
    }
    table(output, ['编号', '类型', '资源', '盘点状态', '用途', '审核提示'])
    for (const [id, { observed: row, display }] of rows) {
      const note = annotations.get(resourceKey(row.region, row.kind, row.id))
      const purpose = note
        ? note.purpose + (note.source ? '（依据 ' + note.source + '）' : '')
        : resourcePurposes[row.kind] ?? '具体用途待核实。'
      const owners = new Set([row.id, row.Arn, row.ARN].flatMap(id =>
        [...(context.owners.get(id)?.values() ?? [])].filter(owner => row.region === global || row.region === owner.region)
          .map(owner => owner.name)))
      output.push(tableLine([
        id, cell(row.kind), formatReviewedResourceCell(display), cell(resourceState(row, context)),
        cell(purpose), cell(resourceWarnings(row, note, owners)),
      ]))
    }
    output.push('')
  }
  const numbered = new Set(reviewed.map(([, { observed }]) => observed))
  const defaults = listed.filter(row => !numbered.has(row))
  if (defaults.length) {
    output.push('## 未编号的默认资源', '')
    table(output, ['区域', '默认 VPC', '已列出的类型与数量'])
    for (const region of regions) {
      const rows = defaults.filter(row => row.region === region)
      if (!rows.length) continue
      const types = new Map()
      for (const row of rows) types.set(row.kind, (types.get(row.kind) ?? 0) + 1)
      const vpcs = rows.filter(row => row.kind === 'VPC').map(row => row.id)
      output.push(tableLine([
        cell(label(region)), cell(vpcs.join('、') || '未列出'),
        cell([...types].map(([kind, total]) => kind + ' ' + total).join('、')),
      ]))
    }
    output.push('')
  }
  output.push('## 未核实或确认查无的检查', '')
  const checksToShow = [...unconfirmed, ...checks.filter(check => check.state === 'absent')]
  if (!checksToShow.length) {
    output.push('本次证据没有记录未核实或精确查无的查询。', '')
  } else {
    table(output, ['区域', '查询', '范围', '结果'])
    for (const check of checksToShow) {
      output.push(tableLine([
        cell(label(check.region)), cell(check.service + ' ' + check.api), cell(check.scope),
        cell([check.state === 'absent' ? '精确查无' : '未核实', check.code].filter(Boolean).join('，')),
      ]))
    }
    output.push('')
  }
  if (checks.some(check => check.service === 'resource-explorer-2' && check.api === 'list-resources')) {
    output.push('Resource Explorer 和标签索引只作辅助证据。按物理标识取得的服务回读优先。', '')
  }
  requireState(typeof evidenceLink === 'string' && evidenceLink.trim() && !/[\r\n]/.test(evidenceLink) &&
    !/^[a-z]+:/i.test(evidenceLink), 'RESOURCE_REVIEW_EVIDENCE_LINK_INVALID')
  const href = encodeURI(evidenceLink.replaceAll('\\', '/')).replace(/[()]/g, character => character === '(' ? '%28' : '%29')
  output.push('[盘点证据](' + href + ')', '')
  return output.join('\n')
}
