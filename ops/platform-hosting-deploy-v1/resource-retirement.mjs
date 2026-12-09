import { randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import {
  createAwsRequest, deletionPreviewRequest, errorCode, readAwsIdentity, requireState, writeNew,
} from './permanent-cli.mjs'
import { createPlatformDeleteAssets } from './platform-delete-assets.mjs'
import { createPlatformDeleteParameters } from './platform-delete-parameters.mjs'
import { selectReviewedResources } from './resource-review-selection.mjs'
import { createRetirementChecks } from './resource-retirement-checks.mjs'

const assetTypes = {
  'IAM 角色': 'iam-role',
  'IAM 客户托管策略': 'iam-policy',
  '参数存储': 'ssm-parameter',
  'ECS 集群': 'ecs-cluster',
  'ECS 任务定义': 'ecs-task-definition',
  'ECS 服务': 'ecs-service',
  'ACM 证书': 'acm-certificate',
  'CloudFront 源站控制': 'origin-access-control',
  'EC2 密钥对': 'ec2-key-pair',
  '安全组': 'security-group',
  '网络接口': 'network-interface',
  '目标组': 'target-group',
  'Lambda 函数': 'lambda-function',
  '日志组': 'logs-group',
  Secret: 'secret',
  'ECR 仓库': 'ecr-repository',
  'S3 桶': 's3-bucket',
  'DynamoDB 表': 'dynamodb-table',
  'HTTP/WebSocket API': 'apigatewayv2-api',
  'API 自定义域名': 'apigatewayv2-domain',
  'API VPC Link': 'apigatewayv2-vpc-link',
  '预算规则': 'aws-budget',
}

const usage = 'node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs resources'

function parseArguments(argv) {
  const values = {}
  let apply = false
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index]
    if (key === '--apply') {
      requireState(!apply, 'DUPLICATE_RESOURCE_RETIREMENT_ARGUMENT')
      apply = true
      continue
    }
    const value = argv[++index]
    requireState(['--review', '--inventory', '--settings', '--profile', '--principal', '--ids'].includes(key) &&
      value && !value.startsWith('--') && !Object.hasOwn(values, key), 'INVALID_RESOURCE_RETIREMENT_ARGUMENT')
    values[key] = value
  }
  requireState(values['--review'] && values['--ids'], 'RESOURCE_RETIREMENT_REVIEW_AND_IDS_REQUIRED')
  return { values, apply }
}

async function loadJson(path, optional = false) {
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (error) {
    if (optional && error.code === 'ENOENT') return {}
    throw error
  }
}

function assetFor(selection) {
  const { reviewId: id, observed: row } = selection
  const kind = assetTypes[selection.kind]
  const base = { id, kind, region: selection.region === '全局' ? 'global' : selection.region,
    physicalId: selection.physicalId, action: 'delete', ownership: 'exclusive' }
  const bindings = {
    'iam-role': { physicalId: row.Arn, data: { createdAt: row.CreateDate, roleId: row.RoleId } },
    'iam-policy': { physicalId: row.Arn, data: { createdAt: row.CreateDate, policyId: row.PolicyId } },
    'ssm-parameter': { data: { type: row.Type, tier: row.Tier, version: row.Version, lastModifiedAt: row.LastModifiedDate } },
    'ecs-service': { data: { clusterArn: row.clusterArn } },
    'target-group': { physicalId: row.TargetGroupArn },
    'security-group': { data: { vpcId: row.VpcId } },
    'network-interface': { data: { vpcId: row.VpcId } },
    'ec2-key-pair': { data: { keyName: row.KeyName } },
    'lambda-function': { physicalId: row.FunctionArn, data: { lastModifiedAt: row.LastModified } },
    'origin-access-control': { data: { name: row.Name } },
    'logs-group': { data: { creationTime: row.creationTime } },
    secret: { physicalId: row.ARN, data: { recoveryWindowDays: 7 } },
    'ecr-repository': { data: { repositoryArn: row.repositoryArn, createdAt: row.createdAt } },
    's3-bucket': { data: { bucketRegion: selection.region, bucketOwnerAccount: row.expectedBucketOwner } },
    'dynamodb-table': { physicalId: row.arn, data: { tableName: row.id, tableId: row.tableId } },
    'apigatewayv2-api': { data: { name: row.Name, protocol: row.ProtocolType, createdAt: row.CreatedDate } },
    'apigatewayv2-domain': { data: { certificateArn: row['DomainNameConfigurations.0.CertificateArn'],
      regionalDomainName: row['DomainNameConfigurations.0.ApiGatewayDomainName'] } },
    'apigatewayv2-vpc-link': { data: { name: row.Name, subnetIds: row.SubnetIds, securityGroupIds: row.SecurityGroupIds } },
    'aws-budget': { data: { budgetType: row.BudgetType, timeUnit: row.TimeUnit,
      amount: row['BudgetLimit.Amount'], currency: row['BudgetLimit.Unit'] } },
  }
  return { ...base, ...bindings[kind] }
}

function stackOwns(item, row, inventory) {
  return inventory.resources.some(stack => stack.kind === 'CloudFormation 栈' &&
    (item.region === 'global' || stack.region === item.region) &&
    stack.liveMembers?.some(member => member.physical && member.status !== 'DELETE_SKIPPED' &&
      [item.physicalId, row.id, row.Arn, row.ARN].includes(member.physical)))
}

function projectResult(selection, observation, reason) {
  const { reviewId: id, kind, region, physicalId } = selection
  return { id, kind, region, physicalId, status: reason ? 'blocked' : observation.state,
    ...(reason && { code: reason }), ...(observation.state === 'pending' && {
      ...(observation.lifecycle && { lifecycle: observation.lifecycle }),
      ...(observation.reconcileAfter && { reconcileAfter: observation.reconcileAfter }),
    }) }
}

function createReceiptWriter(directory, scope, attempts) {
  return async (id, input, effect, writeKeys) => {
    const keys = writeKeys ?? [id]
    const intent = { id, inputSha256: hash(input), principalArn: scope.principalArn, recordedAt: new Date().toISOString() }
    const files = []
    try {
      for (const key of keys) {
        const file = join(directory, hash([scope.account, key]) + '.json')
        await writeNew(file, intent)
        files.push(file)
      }
    } catch (error) {
      await Promise.all(files.map(file => unlink(file)))
      if (error.code === 'EEXIST') throw new Error('PRIOR_REQUEST_REQUIRES_READBACK')
      throw error
    }
    const attempt = { ...intent, state: 'submitted' }
    attempts.push(attempt)
    try {
      const response = await effect()
      attempt.state = 'acknowledged'
      return response
    } catch (error) {
      attempt.state = 'no_ack'
      attempt.code = errorCode(error)
      if (['AccessDenied', 'AccessDeniedException', 'UnauthorizedOperation', 'ExpiredToken', 'ExpiredTokenException',
        'DependencyViolation', 'ResourceInUseException', 'ConflictException', 'DeleteConflict',
        'BucketNotEmpty', 'RepositoryNotEmptyException', 'OriginAccessControlInUse']
        .includes(error.providerCode)) {
        attempt.state = 'rejected'
        await Promise.all(files.map(file => unlink(file)))
      }
      throw error
    }
  }
}

export async function resourceRetirementMain(argv, { makeRequest = createAwsRequest } = {}) {
  if (argv.length === 1 && argv[0] === '--help') return {
    usage: usage + ' --review <review.md> --ids <id,list,or-range> [--apply] [--profile <profile>] [--principal <arn>]',
    defaultAction: 'read-only preview', inventory: 'inventory-evidence.json next to the review, or --inventory <json>',
    settings: 'resource-retirement.json next to the review, or --settings <json>',
  }
  const { values, apply } = parseArguments(argv)
  const reviewPath = resolve(values['--review'])
  const directory = dirname(reviewPath)
  const [review, inventory, settings] = await Promise.all([
    readFile(reviewPath, 'utf8'),
    loadJson(values['--inventory'] ?? join(directory, 'inventory-evidence.json')),
    loadJson(values['--settings'] ?? join(directory, 'resource-retirement.json'), !values['--settings']),
  ])
  const selection = selectReviewedResources({ review, inventory, ids: values['--ids'] })
  requireState(settings.account === undefined || settings.account === selection.account, 'RESOURCE_RETIREMENT_ACCOUNT_MISMATCH')
  const principalArn = values['--principal'] ?? settings.principalArn ?? selection.principal
  requireState(principalArn && [settings.principalArn, selection.principal].every(arn => !arn || arn === principalArn) &&
    new RegExp('^arn:aws:iam::' + selection.account + ':(?:user|role)/[A-Za-z0-9+=,.@_/-]+$').test(principalArn),
  'RESOURCE_RETIREMENT_PRINCIPAL_REQUIRED')
  const region = settings.region ?? selection.regions[0]
  requireState(selection.regions.includes(region), 'RESOURCE_RETIREMENT_REGION_OUTSIDE_INVENTORY')
  const scope = { partition: 'aws', account: selection.account, region, principalArn,
    coordinationTable: 'techlong-platform-operation-coordination' }
  const profile = values['--profile'] ?? selection.profile
  const request = makeRequest({ region, profile })
  const read = deletionPreviewRequest(request, {})
  const identity = await readAwsIdentity(read)
  const roleName = principalArn.startsWith(`arn:aws:iam::${scope.account}:role/`) && principalArn.split('/').at(-1)
  requireState(identity.account === scope.account && (identity.arn === principalArn ||
    roleName && identity.arn?.startsWith(`arn:aws:sts::${scope.account}:assumed-role/${roleName}/`)),
  'RESOURCE_RETIREMENT_IDENTITY_MISMATCH')

  const result = { ok: false, mode: apply ? 'apply' : 'preview', account: scope.account, principalArn,
    inventoryObservedAt: selection.observedAt, targetSha256: hash(selection.selected), resources: [], attempts: [] }
  const evidenceDir = join(directory, 'delete-evidence')
  const intents = join(evidenceDir, 'resource-intents')
  if (apply) await mkdir(intents, { recursive: true })
  const effects = { writeOnce: createReceiptWriter(intents, scope, result.attempts) }
  const assets = createPlatformDeleteAssets({ scope, request: apply ? request : read })
  const parameters = createPlatformDeleteParameters({ scope, request: apply ? request : read })
  const checks = createRetirementChecks({ request: read, scope, observedAt: selection.observedAt, regions: selection.regions, settings })

  const parameterItems = []
  for (const selected of selection.selected) {
    let item = assetFor(selected)
    try {
      if (item.kind === 'ssm-parameter') {
        requireState(!stackOwns(item, selected.observed, inventory), 'RESOURCE_MANAGED_BY_CLOUDFORMATION')
        parameterItems.push({ selected, item })
        continue
      }
      requireState(item.kind, selected.kind === 'CloudFormation 栈' ? 'USE_PLATFORM_STACK_PLAN' : 'RESOURCE_TYPE_REQUIRES_REVIEW')
      requireState(typeof item.physicalId === 'string' && item.physicalId.length > 0, 'RESOURCE_IMMUTABLE_IDENTIFIER_REQUIRED')
      requireState(item.kind !== 'dynamodb-table' || item.data.tableName !== scope.coordinationTable,
        'EXTERNAL_OPERATION_COORDINATION_TABLE')
      const prepared = ['iam-role', 'iam-policy'].includes(item.kind)
        ? await assets.prepareIamAsset(item, { observedAt: selection.observedAt })
        : { item, observation: await assets.observeAsset(item) }
      item = prepared.item
      let observation = prepared.observation
      if (observation.state === 'present') {
        requireState(!stackOwns(item, selected.observed, inventory), 'RESOURCE_MANAGED_BY_CLOUDFORMATION')
        await checks.checkAsset(item, observation, selected.observed)
        if (apply) {
          let failed
          try { await assets.removeAsset(item, effects) }
          catch (error) { failed = errorCode(error) }
          observation = await assets.observeAsset(item)
          if (failed && !['absent', 'pending'].includes(observation.state)) {
            observation = { ...observation, code: failed }
          }
        }
      }
      result.resources.push(projectResult(selected, observation, observation.code))
    } catch (error) {
      result.resources.push(projectResult(selected, {}, errorCode(error)))
    }
  }
  if (parameterItems.length) {
    const items = parameterItems.map(entry => entry.item)
    try {
      const before = await parameters.read(items)
      const ready = items.filter(item => before.get(item.id)?.state === 'present')
      const unconfirmed = [...before.values()].some(observation => observation.state === 'unknown')
      if (ready.length && !unconfirmed) await checks.checkParameters(ready)
      const applied = apply && ready.length && !unconfirmed ? await parameters.remove(items, effects) : null
      if (applied) result.parameterBatches = applied.batches
      for (const { selected, item } of parameterItems) {
        const observation = (applied?.after ?? before).get(item.id)
        const batch = applied?.batches.find(entry => entry.ids.includes(item.id))
        const code = observation.code ?? (observation.state === 'present' ? unconfirmed
          ? 'PARAMETER_BATCH_HAS_UNCONFIRMED_METADATA' : batch?.code ?? (batch && 'PARAMETER_STILL_PRESENT_AFTER_SUBMISSION') : undefined)
        result.resources.push(projectResult(selected, observation, code))
      }
    } catch (error) {
      for (const { selected } of parameterItems) result.resources.push(projectResult(selected, {}, errorCode(error)))
    }
  }
  const order = new Map(selection.selected.map(({ reviewId }, index) => [reviewId, index]))
  result.resources.sort((a, b) => order.get(a.id) - order.get(b.id))
  result.ok = result.resources.every(row => apply ? row.status === 'absent' : ['absent', 'present', 'pending'].includes(row.status))
  if (apply) {
    const evidence = join(evidenceDir, 'resources-' + randomUUID() + '.json')
    await writeNew(evidence, result)
    result.evidence = evidence
  }
  return result
}
