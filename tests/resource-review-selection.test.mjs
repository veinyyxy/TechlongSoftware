import assert from 'node:assert/strict'
import { test } from 'node:test'
import { selectReviewedResources } from '../ops/platform-hosting-deploy-v1/resource-review-selection.mjs'

const account = '123456789012'
const canada = 'ca-central-1'
const virginia = 'us-east-1'
const clusterArn = `arn:aws:ecs:${canada}:${account}:cluster/retired-fixture`
const certificateArn = `arn:aws:acm:${virginia}:${account}:certificate/fixture-cert`
const policyArn = `arn:aws:iam::${account}:policy/FixtureBoundary`
const resource = (region, kind, id, details = {}) => ({ region, kind, id, ...details })

const inventory = {
  account,
  profile: 'sandbox-fixture',
  observedAt: '2026-01-01T00:00:00Z',
  regions: [canada, virginia],
  resources: [
    resource(canada, '参数存储', '/legacy/zeta', { Type: 'SecureString' }),
    resource(canada, 'ECS 集群', clusterArn),
    resource('全局', 'IAM 客户托管策略', 'FixtureBoundary', { Arn: policyArn }),
    resource(canada, 'VPC', 'vpc-fixture', { IsDefault: true }),
    resource(canada, 'REST API 自定义域名', 'old.example.test'),
    resource(canada, 'API 自定义域名', 'old.example.test'),
    resource(canada, '带标签资源索引', 'fixture-index-reference'),
    resource(canada, '参数存储', '/legacy/alpha', { Type: 'SecureString' }),
    resource(virginia, 'ACM 证书', certificateArn, { DomainName: 'old.example.test' }),
    resource('全局', 'IAM 角色', 'FixtureRole'),
  ],
}
const review = [
  'Sandbox 账户 `123456789012`。',
  '| CA-01 | API 自定义域名 | `old.example.test` | 修改后的现场说明 | 旧状态 | 已核对 |',
  '| CA-02 | 参数存储 | `/legacy/alpha` | 已删除，回读查无 | 备注 | 已核销 |',
  '| CA-03 | 参数存储 | `/legacy/zeta` | SecureString | 备注 | 请审核 |',
  `| CA-04 | ECS 集群 | \`${clusterArn}\` | INACTIVE | 备注 | 已核销 |`,
  '| VA-01 | ACM 证书 | `old.example.test · fixture-cert` | 未在用 | 备注 | 请审核 |',
  '| GL-01 | IAM 角色 | `FixtureRole` | 旧状态 | 备注 | 已核销 |',
  '| GL-02 | IAM 客户托管策略 | `FixtureBoundary` | 旧状态 | 备注 | 已核销 |',
].join('\r\n')

test('binds mixed selections and ranges to inventory identities while ignoring edited prose and results', () => {
  const principal = `arn:aws:iam::${account}:user/SandboxFixture`
  const result = selectReviewedResources({ review, inventory: { ...inventory, principalArn: principal },
    ids: [' CA-02 .. CA-04 ， CA-01 ', 'VA-01,GL-02'] })
  assert.equal(result.account, account)
  assert.equal(result.profile, inventory.profile)
  assert.equal(result.principal, principal)
  assert.deepEqual(result.regions, [canada, virginia])
  assert.deepEqual(result.selected.map(({ reviewId, physicalId, region }) => [reviewId, physicalId, region]), [
    ['CA-02', '/legacy/alpha', canada],
    ['CA-03', '/legacy/zeta', canada],
    ['CA-04', clusterArn, canada],
    ['CA-01', 'old.example.test', canada],
    ['VA-01', certificateArn, virginia],
    ['GL-02', 'FixtureBoundary', '全局'],
  ])
  assert.equal(result.selected.at(-1).observed.Arn, policyArn)
})

test('rejects edited identifiers even when they refer to another real asset of the same kind', () => {
  assert.throws(() => selectReviewedResources({ review: review.replace('`/legacy/alpha`', '`/legacy/zeta`'),
    inventory, ids: 'CA-02' }), /RESOURCE_REVIEW_EVIDENCE_MISMATCH/)
  assert.throws(() => selectReviewedResources({ review: review.replace('123456789012', '999999999999'),
    inventory, ids: 'CA-02' }), /RESOURCE_REVIEW_ACCOUNT_MISMATCH/)
})

test('rejects missing and duplicate IDs, cross-region ranges, and duplicate evidence', () => {
  for (const [ids, code] of [
    ['CA-02..CA-03,CA-03', /DUPLICATE_RESOURCE_REVIEW_SELECTION/],
    ['CA-91', /UNKNOWN_RESOURCE_REVIEW_ID/],
    ['CA-01..VA-01', /INVALID_RESOURCE_REVIEW_ID_RANGE/],
  ]) assert.throws(() => selectReviewedResources({ review, inventory, ids }), code)
  const duplicateRow = review.split('\r\n')[2]
  assert.throws(() => selectReviewedResources({ review: review + '\n' + duplicateRow,
    inventory, ids: 'CA-02' }), /DUPLICATE_RESOURCE_REVIEW_ROW/)
  assert.throws(() => selectReviewedResources({ review,
    inventory: { ...inventory, resources: [...inventory.resources, inventory.resources[0]] },
    ids: 'CA-02' }), /AMBIGUOUS_RESOURCE_REVIEW_EVIDENCE/)
})
