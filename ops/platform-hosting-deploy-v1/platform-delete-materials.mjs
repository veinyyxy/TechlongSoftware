import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, requireState, writeNew } from './permanent-cli.mjs'
import { readPermanentTarget, targetOwnsStack, targetStackId } from './permanent-target.mjs'
import { firstOpenSharedInstallCost } from '../aws-sandbox/first-open-shared-install-cost.mjs'
import { assertIncrementalTarget, readDeploymentHistory } from './deployment-history.mjs'
import { checkFoundationPreparationReceipt } from './foundation-prepare-receipt.mjs'

const digest = /^[a-f0-9]{64}$/
export const permanentRdsWarning = '⚠️ 本次操作将永久删除测试环境的 RDS 实例及其中的全部数据库和数据，包括可能存在的租户数据库。不会创建最终快照，自动备份也将删除，数据不可恢复。'
const isMissingStack = (error, name) => error.providerCode === 'ValidationError' &&
  [`Stack with id ${name} does not exist`, `Stack with id ${name} does not exist.`].includes(error.providerDetail)

async function files(directory, prefix = '') {
  const found = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'delete-runs' || entry.isSymbolicLink()) continue
    const name = join(prefix, entry.name)
    if (entry.isDirectory()) found.push(...await files(join(directory, entry.name), name))
    else if (entry.isFile() && /(?:plan|receipt|journal|result|execution|deploy|target|readiness).*\.json$/i.test(entry.name)) found.push(name)
  }
  return found.sort()
}

export async function loadDeleteMaterials(directory) {
  const root = resolve(directory)
  const source = {}
  const evidence = []
  for (const file of await files(root)) {
    const bytes = await readFile(join(root, file))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const object = file.replaceAll('\\', '/').match(/^history\/objects\/([a-f0-9]{64})\//)
    requireState(!object || object[1] === sha256, 'DEPLOYMENT_HISTORY_OBJECT_CHANGED')
    source[file] = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
    evidence.push({ file, sha256 })
  }
  const config = source['deploy.json']
  const raw = config?.target ?? source['target.json']
  requireState(raw, 'DELETE_MATERIALS_TARGET_REQUIRED')
  const target = readPermanentTarget(raw)
  const history = await readDeploymentHistory(root, target.scope)
  requireState(!config || hash(config.scope) === hash(target.scope) && config.coordinationTableId === target.coordinationTableId,
    'DELETE_MATERIALS_SCOPE_MISMATCH')
  const desired = source['target.json'] ?? raw
  if (history) {
    assertIncrementalTarget(history, raw)
    assertIncrementalTarget(history, desired)
  } else requireState(!config || hash(desired) === hash(raw), 'DELETE_MATERIALS_TARGET_CHANGED')
  const preparation = history && source['foundation-prepare.receipt.json'] ?
    checkFoundationPreparationReceipt(source['foundation-prepare.receipt.json'], readPermanentTarget(desired)) :
    config?.foundationPreparation ?? source['foundation-prepare.receipt.json']
  requireState(history || !preparation || !source['foundation-prepare.receipt.json'] ||
    hash(preparation) === hash(source['foundation-prepare.receipt.json']), 'DELETE_MATERIALS_PREPARATION_CHANGED')
  const stages = []
  for (const [file, plan] of Object.entries(source)) {
    if (plan.schema !== 'techlong/platform-operation/v1' || plan.operation !== 'deploy' ||
      hash(plan.scope) !== hash(target.scope) || plan.details?.blocked) continue
    const approval = hash(plan)
    const completed = Object.values(source).filter(receipt => receipt.operation === 'deploy' && receipt.approval === approval &&
      hash(receipt.scope) === hash(target.scope) && receipt.result?.environment?.ready === true && receipt.result.writes > 0)
    for (const stage of [...(plan.details?.foundation?.stacks ?? []), plan.details?.web].filter(Boolean)) {
      if (stage.name !== target.names[stage.side] || !stage.target?.Resources ||
        stage.targetSha256 !== hash(stage.target)) continue
      const token = 'techlong-platform-' + hash([approval, stage.kind, stage.side]).slice(0, 32) + '-execute'
      const receiptIds = completed.map(receipt => receipt.result.environment[stage.side === 'platform' ? 'stackId' : 'cellStackId'])
        .filter(id => targetStackId(target.scope, stage.name, id))
      // Independently accepted Web history can follow a lost write response.
      // It proves this exact live template, while stack creation still needs
      // the original creation evidence or service-side events.
      if (stage.kind === 'web' && stage.side === 'platform' && history?.manifest.approval === approval &&
        history.manifest.webTemplateSha256 === stage.targetSha256) receiptIds.push(history.manifest.stackIds.platform)
      stages.push({ file, approval, side: stage.side, kind: stage.kind, name: stage.name, token, receiptIds: [...new Set(receiptIds)],
        action: stage.action, template: stage.target, templateSha256: stage.targetSha256,
        stackId: stage.before?.stackId ?? null })
    }
  }
  // An exclusive label on a reused resource is not creation evidence. Bind it
  // to the original preparation approval and the same physical identity.
  const created = {}
  if (preparation) {
    const receipts = Object.values(source).filter(row => row.owner === preparation.owner &&
      row.account === target.scope.account && row.region === target.scope.region &&
      /^techlong\/platform-foundation-preparation\//.test(row.schema ?? ''))
    const plans = Object.values(source).filter(row => {
      const { approval, ...body } = row
      return row.owner === preparation.owner && row.account === target.scope.account && row.region === target.scope.region &&
        /^techlong\/platform-foundation-prepare-plan\//.test(row.schema ?? '') && digest.test(approval ?? '') && hash(body) === approval
    })
    for (const [key, row] of Object.entries({ ...preparation.resources, ...preparation.foundationResources })) {
      if (row.ownership !== 'exclusive' || !row.id) continue
      const prior = receipts.map(receipt => ({ receipt, entry: receipt.resources?.[key] ?? receipt.foundationResources?.[key] }))
        .find(({ receipt, entry }) => entry?.id === row.id && entry.origin === 'created' &&
          entry.ownership === 'exclusive' && (entry.creationApproval ?? receipt.approval) === (row.creationApproval ?? receipt.approval) &&
          (!row.roleId || row.roleId === entry.roleId))
      const approval = prior && (prior.entry.creationApproval ?? prior.receipt.approval)
      if (digest.test(approval ?? '') && plans.some(plan => plan.approval === approval &&
        (plan.resources?.[key]?.disposition === 'create' || plan.baseResources?.[key]?.disposition === 'create' ||
          /^stripe(Api|Webhook)(Test|Live)$/.test(key) &&
          key.endsWith(plan.stripe?.mode === 'test' ? 'Test' : 'Live') &&
          plan.stripe?.entries?.[key.startsWith('stripeApi') ? 'secretKey' : 'webhookSecret']?.name === row.name &&
          plan.stripe.entries[key.startsWith('stripeApi') ? 'secretKey' : 'webhookSecret'].disposition === 'create'))) {
        created[key] = approval
      }
    }
  }
  return { scope: target.scope, coordinationTableId: target.coordinationTableId,
    deletion: { inventory: 'scoped', developmentRdsDeletion: 'aws-only/v1', deployPrincipalArn: target.scope.principalArn,
      runtimePrincipalArns: [...Object.values(target.roles).filter(arn => arn !== target.scope.principalArn),
        ...['webRoleArn', 'provisionerRoleArn', 'cloudFormationRoleArn', 'tenantExecutionRoleArn', 'cleanupCallerArn']
          .map(key => target.firstOpen?.[key]).filter(Boolean)] },
    materials: { target: history?.documents['target.json'].value ?? raw, preparation, evidence, stages, created } }
}

async function paged(request, service, action, input, field, region) {
  const result = []
  const seen = new Set()
  for (;;) {
    const page = await request(service, action, input, region)
    requireState(Array.isArray(page[field]), 'DELETE_MATERIALS_INVENTORY_UNCONFIRMED')
    result.push(...page[field])
    if (!page.NextToken) return result
    requireState(!seen.has(page.NextToken) && seen.size < 500, 'DELETE_MATERIALS_INVENTORY_PAGINATION')
    seen.add(page.NextToken)
    input = { ...input, NextToken: page.NextToken }
  }
}

export async function discoverMaterialDeletion(config, request, previousObjects = []) {
  const input = config.materials
  const target = readPermanentTarget(input.target)
  const { scope, names } = target
  const blockers = []
  const claims = []
  const members = []
  const stackIds = {}
  const addBlocker = (id, code) => blockers.push({ id, code })
  const read = (service, action, params) => request(service, action, params, scope.region)
  for (const side of ['platform', 'cell']) {
    const name = names[side]
    try {
      const response = await read('cloudformation', 'describe-stacks', { StackName: name })
        .catch(error => { if (isMissingStack(error, name)) return { Stacks: [] }; throw error })
      requireState(Array.isArray(response.Stacks) && response.Stacks.length <= 1 && !response.NextToken, 'DELETE_MATERIALS_STACK_READ')
      const stack = response.Stacks[0]
      if (!stack || stack.StackStatus === 'DELETE_COMPLETE') continue
      requireState(targetOwnsStack(target, side, stack, { requireTag: true }), 'DELETE_MATERIALS_STACK_OWNER')
      const id = stack.StackId
      const stages = input.stages.filter(stage => stage.side === side)
      const events = await paged(request, 'cloudformation', 'describe-stack-events', { StackName: id }, 'StackEvents', scope.region)
      const created = stages.some(stage => stage.action === 'create' && (stage.receiptIds.includes(id) || events.some(event => event.StackId === id &&
        event.PhysicalResourceId === id && event.ResourceType === 'AWS::CloudFormation::Stack' &&
        event.ClientRequestToken === stage.token && ['CREATE_IN_PROGRESS', 'CREATE_COMPLETE', 'CREATE_FAILED'].includes(event.ResourceStatus))))
      requireState(created, 'DELETE_MATERIALS_STACK_CREATION_UNPROVEN')
      stackIds[side] = id
      const original = await read('cloudformation', 'get-template', { StackName: id, TemplateStage: 'Original' })
      const template = typeof original.TemplateBody === 'string' ? JSON.parse(original.TemplateBody) : original.TemplateBody
      const previousChange = previousObjects.find(item => item.kind === 'stack-change' && item.physicalId === id &&
        item.data.targetTemplateSha256 === hash(template))
      requireState(previousChange || stages.some(stage => stage.templateSha256 === hash(template) &&
        (stage.action === 'create' || stage.receiptIds.includes(id) || events.some(event => event.StackId === id && event.ClientRequestToken === stage.token))),
      'DELETE_MATERIALS_STACK_TEMPLATE_UNPROVEN')
      const rows = await paged(request, 'cloudformation', 'list-stack-resources', { StackName: id }, 'StackResourceSummaries', scope.region)
      requireState(rows.every(row => template.Resources[row.LogicalResourceId]?.Type === row.ResourceType), 'DELETE_MATERIALS_STACK_MEMBER_CHANGED')
      requireState(rows.every(row => row.PhysicalResourceId || ['CREATE_FAILED', 'DELETE_COMPLETE'].includes(row.ResourceStatus)),
        'DELETE_MATERIALS_STACK_MEMBER_PHYSICAL_ID_UNVERIFIED')
      const active = rows.filter(row => row.PhysicalResourceId && row.ResourceStatus !== 'DELETE_COMPLETE')
      requireState(new Set(active.map(row => row.LogicalResourceId)).size === active.length, 'DELETE_MATERIALS_STACK_MEMBER_DUPLICATE')
      claims.push({ stackId: id, mode: 'exclusive', evidenceSha256: hash([id, stages.map(stage => stage.approval)]),
        reviewedOriginalSha256: hash(template) })
      members.push(...active.map(row => ({ ...row, stackId: id })))
    } catch (error) { addBlocker(name, errorCode(error)) }
  }

  // Check workload stacks even for a foundation-only install config, where
  // firstOpen settings have not yet been provided.
  try {
    const rows = await paged(request, 'cloudformation', 'list-stacks', {}, 'StackSummaries', scope.region)
    for (const row of rows.filter(row => row.StackStatus !== 'DELETE_COMPLETE' && !Object.values(stackIds).includes(row.StackId))) {
      const { Stacks } = await read('cloudformation', 'describe-stacks', { StackName: row.StackId })
      requireState(Stacks?.length === 1 && Stacks[0].StackId === row.StackId, 'DELETE_MATERIALS_FOREIGN_STACK_READ')
      const tags = Object.fromEntries((Stacks[0].Tags ?? []).map(tag => [tag.Key, tag.Value]))
      if (tags.CellId === names.cellCluster || tags.AppInstanceId &&
        [tags.Environment, tags.EnvironmentKey].includes(scope.environment)) addBlocker(row.StackId, 'SAAS_TENANT_RETIREMENT_REQUIRED')
    }
  } catch (error) { addBlocker('tenant-stacks', errorCode(error)) }

  // Shared associations created after the approved stack must not disappear
  // as a side effect of deleting a CloudFormation-owned endpoint.
  const routeTables = new Set(members.filter(row => row.ResourceType === 'AWS::EC2::RouteTable').map(row => row.PhysicalResourceId))
  for (const endpoint of members.filter(row => row.ResourceType === 'AWS::EC2::VPCEndpoint')) {
    try {
      const { VpcEndpoints } = await read('ec2', 'describe-vpc-endpoints', { VpcEndpointIds: [endpoint.PhysicalResourceId] })
      const row = VpcEndpoints?.[0]
      requireState(VpcEndpoints?.length === 1 && row.VpcEndpointId === endpoint.PhysicalResourceId &&
        row.VpcId === target.network.vpcId && row.VpcEndpointType === 'Gateway' && Array.isArray(row.RouteTableIds),
      'DELETE_MATERIALS_GATEWAY_BINDING_UNVERIFIED')
      if (row.RouteTableIds.some(id => !routeTables.has(id))) addBlocker(endpoint.PhysicalResourceId, 'GATEWAY_SHARED_ROUTE_DEPENDENCY')
    } catch (error) { addBlocker(endpoint.PhysicalResourceId, errorCode(error)) }
  }
  const buckets = members.filter(row => row.ResourceType === 'AWS::S3::Bucket').map(row => row.PhysicalResourceId)
  if (buckets.length) {
    try {
      const distributions = new Set(members.filter(row => row.ResourceType === 'AWS::CloudFront::Distribution').map(row => row.PhysicalResourceId))
      const seen = new Set()
      let Marker
      do {
        const { DistributionList } = await read('cloudfront', 'list-distributions', Marker ? { Marker } : {})
        requireState(DistributionList && Array.isArray(DistributionList.Items ?? []) &&
          typeof DistributionList.IsTruncated === 'boolean', 'DELETE_MATERIALS_MEDIA_CONSUMERS_UNVERIFIED')
        for (const row of DistributionList.Items ?? []) {
          requireState(typeof row.Id === 'string' && Array.isArray(row.Origins?.Items), 'DELETE_MATERIALS_MEDIA_CONSUMERS_UNVERIFIED')
          if (!distributions.has(row.Id) && row.Origins.Items.some(origin => buckets.some(bucket =>
            origin.DomainName?.startsWith(bucket + '.') && /\.amazonaws\.com(?:\.cn)?$/.test(origin.DomainName)))) {
            addBlocker(row.Id, 'EXTERNAL_CLOUDFRONT_USES_PLATFORM_BUCKET')
          }
        }
        Marker = DistributionList.IsTruncated ? DistributionList.NextMarker : null
        requireState(!DistributionList.IsTruncated || Marker && !seen.has(Marker) && seen.size < 500, 'DELETE_MATERIALS_MEDIA_CONSUMERS_UNVERIFIED')
        seen.add(Marker)
      } while (Marker)
    } catch (error) { addBlocker('media-consumers', errorCode(error)) }
  }

  const databases = []
  const freeze = { routes: [], services: [], eventRules: [], skipDatabaseDrain: true }
  const rdsMembers = members.filter(row => row.ResourceType === 'AWS::RDS::DBInstance')
  for (const prior of previousObjects.filter(item => item.kind === 'rds-instance' && item.data?.dbiResourceId)) {
    if (!rdsMembers.some(row => row.PhysicalResourceId === prior.physicalId)) rdsMembers.push({ PhysicalResourceId: prior.physicalId,
      previousResourceId: prior.data.dbiResourceId })
  }
  for (const row of rdsMembers) {
    try {
      const result = await read('rds', 'describe-db-instances', { DBInstanceIdentifier: row.PhysicalResourceId }).catch(error => {
        if (row.previousResourceId && ['DBInstanceNotFound', 'DBInstanceNotFoundFault'].includes(error.providerCode)) return { DBInstances: [] }
        throw error
      })
      const { DBInstances } = result
      if (row.previousResourceId && Array.isArray(DBInstances) && DBInstances.length === 0) continue
      const db = DBInstances?.[0]
      const arn = `arn:${scope.partition}:rds:${scope.region}:${scope.account}:db:${row.PhysicalResourceId}`
      requireState(DBInstances?.length === 1 && !result.Marker && db.DBInstanceIdentifier === target.rds.identifier &&
        db.DBInstanceIdentifier === row.PhysicalResourceId && db.DBInstanceArn === arn && /^db-[A-Za-z0-9]+$/.test(db.DbiResourceId ?? '') &&
        typeof db.DeletionProtection === 'boolean' && typeof db.DBInstanceStatus === 'string' &&
        (!row.previousResourceId || db.DbiResourceId === row.previousResourceId), 'DELETE_MATERIALS_RDS_IDENTITY_UNVERIFIED')
      databases.push({ dbiResourceId: db.DbiResourceId, instanceIdentifier: db.DBInstanceIdentifier, resourceArn: arn,
        evidenceSha256: hash([arn, db.DbiResourceId]), wholeInstance: true, snapshotDisposition: 'delete', deleteAutomatedBackups: true })
    } catch (error) { addBlocker(row.PhysicalResourceId, errorCode(error)) }
  }
  const priorMembers = previousObjects.filter(item => item.data?.stackId && item.data?.logicalId).map(item => item.physicalId)
  return { target: { ...target, stackIds }, blockers, members, priorMembers, settings: { ...config.deletion, materialScope: true,
    platformStackId: claims.find(claim => claim.stackId === stackIds.platform)?.stackId, stacks: claims, assets: [], databases, freeze } }
}

export function materialTenantGuard(inventory, discovery) {
  const bound = new Set([...discovery.members.map(row => row.PhysicalResourceId), ...(discovery.priorMembers ?? [])])
  const excluded = []
  for (const item of inventory.objects) {
    // The platform file bucket is reserved for tenant business objects. A
    // nonempty bucket, including historical versions/uploads, needs retirement.
    if (['bucket-object', 'bucket-upload'].includes(item.kind) ||
      ['ecs-service', 'ecs-task-definition', 'listener-rule', 'target-group'].includes(item.kind) &&
      !bound.has(item.physicalId) && item.action !== 'retain' ||
      item.kind === 'ecs-task' && !bound.has(item.data?.taskDefinitionArn)) {
      excluded.push({ id: item.id, physicalId: item.physicalId, kind: item.kind, reason: 'TENANT_OR_UNPROVEN_WORKLOAD_RESOURCE' })
      inventory.blockers.push({ id: item.id, code: 'SAAS_TENANT_OR_EXTERNAL_DEPENDENCY_RETIREMENT_REQUIRED' })
      item.action = 'retain'
      item.after = []
      item.observation = { ...item.observation, disposition: 'SAAS_TENANT_OR_UNPROVEN_RESOURCE' }
    }
  }
  inventory.coverage.excludedTenantResources = excluded
  inventory.blockers.push(...discovery.blockers)
  if (inventory.blockers.some(row => row.blocking !== false)) inventory.coverage.complete = false
}

export function materialRetainedReferences(config) {
  const target = readPermanentTarget(config.materials.target)
  const prep = config.materials.preparation
  const references = [
    ...(!prep ? [target.network.vpcId, target.network.internetGatewayId, target.edge.hostedZoneId, target.edge.certificateArn,
      target.rds.ca.pin.arn, target.rds.kmsKeyArn, ...Object.values(target.roles),
      `arn:aws:ecr:${target.scope.region}:${target.scope.account}:repository/${target.repository}`] : []),
    ...Object.values(config.materials.target.control?.logins ?? {}).map(pin => pin.arn),
    ...Object.values(target.firstOpen?.stripe ?? {}).map(pin => pin?.arn), target.firstOpen?.controlPublicKey?.arn,
    target.firstOpen?.ownershipTableArn, target.firstOpen?.baselineBucket,
  ].filter(Boolean)
  return [...new Set(references)].sort().map(physicalId => ({ physicalId, disposition: 'RETAIN_EXTERNAL_OR_CREATION_UNPROVEN',
    verified: false }))
}

async function journalRow(path, row) {
  const file = await open(path, 'a', 0o600)
  try {
    await file.writeFile(JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n')
    await file.sync()
  } finally { await file.close() }
}

export function journaledDeleteRequest(request, path) {
  return async (service, action, input, region) => {
    if (/^(get|list|describe|head)-/.test(action)) return request(service, action, input, region)
    const operation = { service, action, region, inputSha256: hash(input) }
    await journalRow(path, { ...operation, state: 'requested' })
    try {
      const response = await request(service, action, input, region)
      await journalRow(path, { ...operation, state: 'acknowledged' })
      return response
    } catch (error) {
      await journalRow(path, { ...operation, state: 'readback-required', code: errorCode(error) })
      throw error
    }
  }
}

export function materialDeleteSummary(manifest, approval, command) {
  const { details, scope, identity } = manifest
  const removals = details.objects.filter(item => ['delete', 'detach', 'stack-member', 'remove-from-stack'].includes(item.action))
  const monthly = remainingOnly => {
    const rows = details.objects.filter(item => (!remainingOnly || item.action === 'retain') &&
      ['present', 'pending'].includes(details.observations?.[item.id]?.state))
    const regional = firstOpenSharedInstallCost().monthly
    const fees = []
    for (const item of rows) {
      if (item.kind === 'hosted-zone') fees.push({ 资源: item.id, USD: 0.50, 条件: '前 25 个标准公网托管区' })
      if (item.kind === 'secret' && !item.data?.managedByRds) fees.push({ 资源: item.id, USD: 0.40, 条件: '标准 Secret' })
      if (scope.region !== 'ca-central-1') continue
      if (item.kind === 'load-balancer') fees.push({ 资源: item.id, USD: Math.round((regional.loadBalancer + regional.albUsage + regional.publicIpv4 / 2) * 100) / 100,
        条件: '730 小时、平均 1 LCU、两公网 IPv4 的历史区域 ALB 基准' })
      if (item.kind === 'rds-instance') fees.push({ 资源: item.id, USD: Math.round(regional.database * 100) / 100,
        条件: '历史 db.t4g.micro、20 GiB gp3、单 AZ、含管理员 Secret 的示例' })
      if (item.kind === 'ecs-service' && Number.isSafeInteger(item.observation?.desiredCount)) fees.push({ 资源: item.id,
        USD: Math.round(item.observation.desiredCount * (regional.fargate / 2 + regional.publicIpv4 / 4) * 100) / 100,
        条件: '每副本 0.5 vCPU、1 GiB、1 公网 IPv4、730 小时的历史示例' })
    }
    return { 已列示固定及示例费用USD每月: Math.round(fees.reduce((sum, fee) => sum + fee.USD, 0) * 100) / 100, 明细: fees,
      未计: '实际规格差异、ECR／S3／CloudFront／DynamoDB 用量、DNS 请求和注册、额外备份、其他区域及未核实资源',
      依据: '仓库已有的 Sandbox 价格口径，未读取实时费率或账单' }
  }
  return { 账号: scope.account, 区域: scope.region, 环境: scope.environment, 执行身份: identity.principalArn,
    删除或解除关联: removals.length, 资源: removals.map(item => `${item.kind} ${item.physicalId}`),
    保留: details.objects.filter(item => item.action === 'retain').map(item => ({ 资源: item.physicalId,
      原因: item.observation?.disposition ?? '共享或外部资源' })), 外部或缺创建凭证保留引用: details.coverage.retainedMaterialReferences ?? [],
    租户依赖: details.coverage.excludedTenantResources ?? [], 数据库和备份: details.dataImpact,
    数据损失: permanentRdsWarning,
    当前预计月费: monthly(false), 删除后预计月费: { ...monthly(true), 条件: '所有获准删除资源已经释放；待释放或未核实需另计' },
    阻塞: details.blockers, 摘要: approval, 执行命令: command }
}

export async function materialDeleteMain(argv, run) {
  const args = [...argv]
  const mode = ['plan', 'apply'].includes(args[0]) ? args.shift() : 'plan'
  const directory = resolve(args.shift() ?? '.')
  const options = {}
  let apply = mode === 'apply'
  while (args.length) {
    const key = args.shift()
    if (key === '--apply') { requireState(!apply, 'INVALID_COMMAND_ARGUMENTS'); apply = true; continue }
    requireState(['--profile', '--offline-adapter', '--approve', '--out', '--plan', '--evidence'].includes(key) && !Object.hasOwn(options, key) && args[0] &&
      !args[0].startsWith('--'), 'INVALID_COMMAND_ARGUMENTS')
    options[key] = args.shift()
  }
  requireState(Boolean(options['--profile']) !== Boolean(options['--offline-adapter']), 'CONFIG_AND_EXECUTION_SOURCE_REQUIRED')
  const config = await loadDeleteMaterials(directory)
  const runs = join(directory, 'delete-runs')
  await mkdir(runs, { recursive: true })
  const configFile = join(runs, 'materials-' + hash(config) + '.json')
  await writeNew(configFile, config).catch(error => { if (error.code !== 'EEXIST') throw error })
  requireState(hash(JSON.parse(await readFile(configFile, 'utf8'))) === hash(config), 'DELETE_MATERIALS_DERIVED_CONFIG_CHANGED')
  const source = options['--profile'] ? ['--profile', options['--profile']] : ['--offline-adapter', resolve(options['--offline-adapter'])]
  if (!apply) {
    requireState(!options['--approve'] && !options['--plan'] && !options['--evidence'], 'INVALID_COMMAND_ARGUMENTS')
    const planFile = join(runs, 'plan-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(16).slice(2) + '.json')
    const { sha256, manifest } = await run(['plan', '--config', configFile, ...source, '--out', planFile])
    if (options['--out']) await writeNew(resolve(options['--out']), manifest)
    return { ok: !manifest.details.blocked, summary: materialDeleteSummary(manifest, sha256,
      `npm.cmd run foundation:delete -- "${directory}" ${source.join(' ')} --apply --approve ${sha256}`), evidence: planFile, sha256 }
  }
  const plans = []
  requireState(!options['--out'], 'INVALID_COMMAND_ARGUMENTS')
  for (const name of (await readdir(runs)).filter(name => /^plan-.*\.json$/.test(name))) {
    const path = join(runs, name)
    const manifest = JSON.parse(await readFile(path, 'utf8'))
    if (manifest.configSha256 === hash(config)) plans.push({ path, manifest, approval: hash(manifest), time: (await stat(path)).mtimeMs })
  }
  plans.sort((a, b) => b.time - a.time)
  let pendingApproval
  if (!options['--approve']) {
    const receipts = []
    for (const name of (await readdir(runs)).filter(name => /^[a-f0-9]{64}-result-.*\.json$/.test(name))) {
      const file = join(runs, name)
      receipts.push({ receipt: JSON.parse(await readFile(file, 'utf8')), time: (await stat(file)).mtimeMs })
    }
    receipts.sort((a, b) => b.time - a.time)
    if (receipts[0]?.receipt.result?.hold === true) pendingApproval = receipts[0].receipt.approval
  }
  const explicitPlanApproval = options['--plan'] && hash(JSON.parse(await readFile(resolve(options['--plan']), 'utf8')))
  const chosen = explicitPlanApproval ? plans.find(plan => plan.approval === options['--approve'] && explicitPlanApproval === plan.approval) :
    options['--approve'] || pendingApproval ? plans.find(plan => plan.approval === (options['--approve'] ?? pendingApproval)) : plans[0]
  requireState(chosen && !chosen.manifest.details.blocked, 'DELETE_MATERIALS_APPROVED_PREVIEW_REQUIRED')
  let approval = options['--approve']
  if (!approval && process.stdin.isTTY) {
    console.log(JSON.stringify(materialDeleteSummary(chosen.manifest, chosen.approval), null, 2))
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    try { approval = (await prompt.question(`${permanentRdsWarning}\n请输入上方完整计划摘要，确认整批永久删除：`)).trim() } finally { prompt.close() }
  }
  requireState(approval === chosen.approval, 'DELETE_MATERIALS_APPROVAL_MISMATCH')
  const journalPath = join(runs, `execution-${approval}-${randomUUID()}.jsonl`)
  await journalRow(journalPath, { state: 'started', approval })
  let result
  try {
    result = await run(['apply', '--config', configFile, ...source, '--plan', chosen.path, '--approve', approval, '--evidence', options['--evidence'] ?? runs], { journalPath })
    await journalRow(journalPath, { state: 'readback-complete', outcome: result.outcome, evidence: result.evidence })
  } catch (error) {
    await journalRow(journalPath, { state: 'stopped', code: errorCode(error) })
    return { ok: false, code: errorCode(error), approvedSha256: approval, journal: journalPath }
  }
  const rows = result.resources ?? []
  const show = status => rows.filter(row => row.status === status).map(row => `${row.kind} ${row.physicalId}`)
  return { ok: result.ok, outcome: result.outcome, writes: result.writes, approvedSha256: approval, evidence: result.evidence, journal: journalPath,
    summary: { 范围核销: result.ok ? '获批资源终态已核销' : '仍有获批资源待核销', 已删除: show('absent'), 已解除关联: show('detached'), 等待释放: show('pending'), 已保留: show('retained'),
      删除失败或未完成: rows.filter(row => row.status === 'present').map(row => ({ 资源: row.physicalId, 结果: row.attempt })),
      未核实: [...show('unknown'), ...show('retention_unverified')], 阻塞: result.blockers, 当前可能计费: result.possibleResourceCharges,
      保留资源可能计费: result.possibleRetainedResourceCharges, 外部或缺创建凭证保留引用: chosen.manifest.details.coverage.retainedMaterialReferences ?? [],
      费用: '获批范围内资源核销及账单停费分别确认。需独立账单核对，尚无实际金额结论。' } }
}
