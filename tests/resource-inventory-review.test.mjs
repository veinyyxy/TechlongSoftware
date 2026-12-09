import assert from 'node:assert/strict'
import test from 'node:test'
import { renderResourceReview } from '../ops/platform-hosting-deploy-v1/resource-inventory-review.mjs'
import { indexReviewedResources, selectReviewedResources } from '../ops/platform-hosting-deploy-v1/resource-review-selection.mjs'

const account = '123456789012'
const region = 'eu-west-1'
const row = (kind, id, details = {}) => ({ region, kind, id, ...details })
const budgetName = 'Budget with `quoted` name | R&D'
const inventory = {
  account,
  profile: 'fixture',
  startedAt: '2026-01-01T00:00:00Z',
  observedAt: '2026-01-01T00:01:00Z',
  regions: [region, 'ca-central-1'],
  resources: [
    row('VPC', 'vpc-1', { IsDefault: true }),
    row('安全组', 'sg-1', { GroupName: 'custom' }),
    row('网络接口', 'eni-1', { Status: 'in-use', RequesterManaged: true, securityGroups: ['sg-1'] }),
    row('CloudFormation 栈', 'fixture-stack', { StackStatus: 'CREATE_COMPLETE',
      liveMembers: [{ status: 'CREATE_COMPLETE', physical: 'sg-1' }] }),
    row('REST API 自定义域名', 'api.example.test'),
    row('API 自定义域名', 'api.example.test', { mappings: [{ api: 'a1', stage: 'prod' }] }),
    row('ECR 仓库', 'fixture-image'),
    row('预算规则', budgetName, { region: '全局' }),
  ],
  checks: [
    { region, service: 'ec2', api: 'describe-network-interfaces', state: 'ok', count: 1 },
    { region, service: 'example', api: 'describe-one', state: 'unconfirmed', scope: 'target-1', code: 'AccessDenied' },
    { region, service: 'example', api: 'describe-other', state: 'absent', scope: 'target-2', code: 'NotFound' },
    { region, service: 'resource-explorer-2', api: 'search', state: 'unconfirmed', code: 'LostSearch' },
    { region, service: 'resource-explorer-2', api: 'list-resources', state: 'ok', count: 0 },
  ],
}

test('renders snapshot states, binds notes by exact resource and round-trips every generated review ID', () => {
  const review = renderResourceReview(inventory, {
    timeZone: 'UTC', evidenceLink: 'evidence/scope (a).json',
    notes: [
      { region, kind: 'ECR 仓库', physicalId: 'fixture-image', purpose: '自定义用途 | [说明]', warning: '人工复核' },
      { region: 'ca-central-1', kind: 'ECR 仓库', physicalId: 'fixture-image', purpose: '另一地区的笔记' },
    ],
  })
  const ids = [...indexReviewedResources(inventory).keys()]
  const readback = selectReviewedResources({ inventory, review, ids })
  assert.deepEqual(readback.selected.map(item => item.reviewId), ids)
  assert.equal(readback.selected.at(-1).physicalId, budgetName)
  assert.match(review, /盘点中有 1 张网卡引用/)
  assert.match(review, /核对所属栈 fixture-stack/)
  assert.match(review, /等待 AWS 删除|服务托管/)
  assert.match(review, /自定义用途 \\\| \\\[说明\\\]/)
  assert.match(review, /未编号的默认资源/)
  assert.match(review, /vpc-1/)
  assert.match(review, /target-1 \| 未核实，AccessDenied/)
  assert.match(review, /target-2 \| 精确查无，NotFound/)
  assert.match(review, /\[盘点证据\]\(evidence\/scope%20%28a%29\.json\)/)
  assert.doesNotMatch(review, /LostSearch|另一地区的笔记|REST API 自定义域名/)
})

test('rejects ambiguous notes and reports unknown counts without inventing a clean state', () => {
  const shared = { region, kind: 'ECR 仓库', physicalId: 'fixture-image', purpose: '用途' }
  assert.throws(() => renderResourceReview(inventory, { notes: [shared, shared] }),
    /RESOURCE_REVIEW_DUPLICATE_NOTE/)
  assert.match(renderResourceReview(inventory), /镜像 未核实/)
})
