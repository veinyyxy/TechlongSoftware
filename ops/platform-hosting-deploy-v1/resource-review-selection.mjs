import { requireState } from './permanent-cli.mjs'

const reviewPrefixes = {
  'ap-northeast-1': 'TK',
  'ap-south-1': 'MB',
  'ca-central-1': 'CA',
  'us-east-1': 'VA',
  全局: 'GL',
}
const kindOrder = [
  'CloudFormation 栈', 'API 自定义域名', 'HTTP/WebSocket API', 'API VPC Link', '网络接口', '安全组',
  '目标组', 'ACM 证书', 'ECS 任务定义', 'Lambda 函数', '日志组', 'ECR 仓库', 'S3 桶', 'DynamoDB 表',
  'Secret', '参数存储', 'EC2 密钥对', 'CloudFront 源站控制', '预算规则', 'IAM 用户',
  'IAM OIDC 提供者', 'IAM 角色', 'IAM 客户托管策略',
]

function reviewId(prefix, ordinal) {
  return prefix + '-' + String(ordinal).padStart(2, '0')
}

export function isResourceInventoryRegion(region) {
  return typeof region === 'string' && /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)
}

export function formatReviewedResourceCell(display) {
  const escaped = display.replaceAll('&', '&amp;').replaceAll('\x60', '&#96;')
    .replaceAll('\r', '&#13;').replaceAll('\n', '&#10;').replaceAll('|', '\\|')
  return '\x60' + escaped + '\x60'
}

export function renderReviewedResourceIdentity(resource) {
  const { id, kind } = resource
  if (kind === '安全组') return id + ' · ' + resource.GroupName
  if (kind === 'ACM 证书') return resource.DomainName + ' · ' + id.split('/').at(-1)
  if (kind === 'ECS 任务定义' || kind === 'IAM OIDC 提供者') return id.split('/').at(-1)
  if (kind === 'EC2 密钥对') return id + ' · ' + resource.KeyName
  return id
}

function isDefault(resource, defaultVpcs) {
  const { kind, id } = resource
  return resource.IsDefault === true || resource.DefaultForAz === true || resource.GroupName === 'default' ||
    resource.manager === 'AWS' || resource.Path?.startsWith('/aws-service-role/') ||
    kind === 'KMS 别名' && id.startsWith('alias/aws/') ||
    ['事件总线', '定时任务组'].includes(kind) && id === 'default' ||
    ['RDS 参数组', 'RDS 子网组', 'RDS 集群参数组'].includes(kind) && /^default[.-]/.test(id) ||
    kind === '路由表' && resource.main === true ||
    kind === '互联网网关' && defaultVpcs.has(resource['Attachments.0.VpcId'])
}

function rank(kind) {
  const index = kindOrder.indexOf(kind)
  return index === -1 ? kindOrder.length : index
}

// The existing readback predates review IDs. Derive them using the same ordering
// as the published review, and never take a physical identifier from Markdown.
export function indexReviewedResources(inventory) {
  const { regions, resources } = inventory ?? {}
  requireState(Array.isArray(regions) && regions.length > 0 && regions.every(isResourceInventoryRegion) &&
    new Set(regions).size === regions.length &&
    Array.isArray(resources) && resources.every(resource => typeof resource?.id === 'string' &&
      resource.id.length > 0 && typeof resource.kind === 'string' && typeof resource.region === 'string'),
  'INVALID_RESOURCE_REVIEW_INVENTORY')
  const regionalResources = resources.filter(row => !row.outsideRegion)
  const defaultVpcs = new Set(regionalResources.filter(row => row.kind === 'VPC' && row.IsDefault === true).map(row => row.id))
  const apiDomains = new Set(regionalResources.filter(row => row.kind === 'API 自定义域名')
    .map(row => JSON.stringify([row.region, row.id])))
  const reviewable = regionalResources.filter(row =>
    !['带标签资源索引', 'Resource Explorer 资源索引', 'Resource Explorer 索引'].includes(row.kind) &&
    !(row.kind === 'REST API 自定义域名' && apiDomains.has(JSON.stringify([row.region, row.id]))) &&
    !isDefault(row, defaultVpcs))
  const indexed = new Map()
  for (const region of [...regions, '全局']) {
    const prefix = reviewPrefixes[region] ?? region.toUpperCase()
    const rows = reviewable.filter(row => row.region === region).sort((a, b) =>
      rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind, 'en') || a.id.localeCompare(b.id, 'en'))
    const displays = new Set()
    for (const [index, row] of rows.entries()) {
      const display = renderReviewedResourceIdentity(row)
      const key = JSON.stringify([row.kind, display])
      requireState(!displays.has(key), 'AMBIGUOUS_RESOURCE_REVIEW_EVIDENCE')
      displays.add(key)
      indexed.set(reviewId(prefix, index + 1), { observed: row, display })
    }
  }
  return indexed
}

function requestedReviewIds(ids, index) {
  const inputs = typeof ids === 'string' ? [ids] : ids
  requireState(Array.isArray(inputs) && inputs.length > 0 && inputs.every(input => typeof input === 'string'),
    'RESOURCE_REVIEW_IDS_REQUIRED')
  const selected = new Set()
  for (const input of inputs.flatMap(value => value.split(/[,，]/))) {
    const match = /^([A-Z]{2}(?:-[A-Z]+)*?(?:-\d+)?)-(\d+)(?:\s*\.\.\s*([A-Z]{2}(?:-[A-Z]+)*?(?:-\d+)?)-(\d+))?$/.exec(input.trim())
    requireState(match && (!match[3] || match[3] === match[1]), 'INVALID_RESOURCE_REVIEW_ID_RANGE')
    const [, prefix, first, , last] = match
    const start = Number(first)
    const end = Number(last ?? first)
    requireState(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 &&
      end >= start && end - start < index.size, 'INVALID_RESOURCE_REVIEW_ID_RANGE')
    for (let ordinal = start; ordinal <= end; ordinal++) {
      const id = reviewId(prefix, ordinal)
      requireState(index.has(id), 'UNKNOWN_RESOURCE_REVIEW_ID')
      requireState(!selected.has(id), 'DUPLICATE_RESOURCE_REVIEW_SELECTION')
      selected.add(id)
    }
  }
  return selected
}

export function selectReviewedResources({ review, inventory, ids }) {
  const { account, profile, observedAt, regions } = inventory ?? {}
  const principal = inventory?.principalArn ?? inventory?.principal
  requireState(typeof review === 'string' && /^\d{12}$/.test(account ?? '') &&
    typeof profile === 'string' && profile.length > 0 && Number.isFinite(Date.parse(observedAt)),
  'INVALID_RESOURCE_REVIEW_INVENTORY')
  const reviewAccounts = new Set([...review.matchAll(/^[^|\r\n]*账户[ \t]+`(\d{12})`/gm)].map(match => match[1]))
  requireState(reviewAccounts.size === 1 && reviewAccounts.has(account), 'RESOURCE_REVIEW_ACCOUNT_MISMATCH')
  const index = indexReviewedResources(inventory)
  const selectedIds = requestedReviewIds(ids, index)
  const reviewRows = new Map()
  for (const line of review.split(/\r?\n/)) {
    const row = /^\|[ \t]*([A-Z]{2}(?:-[A-Z]+)*(?:-\d+)?-\d+)[ \t]*\|[ \t]*([^|]+?)[ \t]*\|[ \t]*`([^`]+)`[ \t]*\|/.exec(line)
    if (!row) continue
    const [, id, kind, display] = row
    if (!selectedIds.has(id)) continue
    requireState(!reviewRows.has(id), 'DUPLICATE_RESOURCE_REVIEW_ROW')
    reviewRows.set(id, { kind, display })
  }
  const selected = [...selectedIds].map(id => {
    const { observed, display } = index.get(id)
    const reviewed = reviewRows.get(id)
    requireState(reviewed?.kind === observed.kind &&
      (reviewed.display.replaceAll('\\|', '|') === display || reviewed.display === formatReviewedResourceCell(display).slice(1, -1)),
    'RESOURCE_REVIEW_EVIDENCE_MISMATCH')
    return { reviewId: id, region: observed.region, kind: observed.kind, physicalId: observed.id, observed }
  })
  return { account, profile, observedAt, regions: [...regions], ...(principal && { principal }), selected }
}
