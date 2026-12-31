import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test, before, after } from 'node:test'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'
import { discoverMaterialDeletion, loadDeleteMaterials, materialTenantGuard } from '../ops/platform-hosting-deploy-v1/platform-delete-materials.mjs'
import { readPermanentTarget, stripeSecretName } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { renderPermanentSharedWeb } from '../ops/aws-sandbox/first-open-shared-install-candidate.mjs'
import { createSyntheticMaterials } from './fixtures/platform-delete-materials-source.mjs'

let generated, actual, alternateSource
before(async () => {
  generated = await mkdtemp(join(tmpdir(), 'delete-review-source-'))
  actual = await createSyntheticMaterials(join(generated, 'primary'))
  alternateSource = await createSyntheticMaterials(join(generated, 'alternate'), { alternate: true })
})
after(async () => { if (generated) await rm(generated, { recursive: true, force: true }) })
const entry = fileURLToPath(new URL('../ops/platform-hosting-deploy-v1/delete-platform.mjs', import.meta.url))
const fixture = fileURLToPath(new URL('./fixtures/platform-delete-materials-aws.mjs', import.meta.url))
const fullFixture = fileURLToPath(new URL('./fixtures/platform-delete-materials-full-aws.mjs', import.meta.url))
const invoke = promisify(execFile)

async function setup(t, changes = {}, adapter = fixture, source = actual) {
  const temp = await mkdtemp(join(tmpdir(), 'delete-materials-'))
  const directory = join(temp, 'materials')
  await cp(source, directory, { recursive: true, filter: file => !file.includes('delete-runs') })
  const stateFile = join(temp, 'state.json')
  t.after(async () => {
    try {
      const current = await readFile(stateFile, 'utf8').then(JSON.parse)
      const extra = await readFile(stateFile + '.prepared.json', 'utf8').then(JSON.parse).catch(error => {
        if (error.code === 'ENOENT') return {}
        throw error
      })
      assert.equal((current.databaseReads ?? 0) + (extra.databaseReads ?? 0), 0)
      t.diagnostic('databaseConnections=0; all AWS requests served by local transport')
    } finally { await rm(temp, { recursive: true, force: true }) }
  })
  const state = { calls: [], writes: [], ...changes }
  const save = () => writeFile(stateFile, JSON.stringify(state))
  await save()
  async function run(...args) {
    try {
      const result = await invoke(process.execPath, ['--experimental-strip-types', entry, directory, '--offline-adapter', adapter, ...args],
        { env: Object.fromEntries(Object.entries({ ...process.env, TECHLONG_DELETE_MATERIALS_TEST_STATE: stateFile }).filter(([key]) =>
          !['TECHLONG_PLATFORM_DELETE_CONTROL_RDS_URL', 'TECHLONG_PLATFORM_RDS_CA_FILE', 'DATABASE_URL', 'PGPASSWORD', 'PGHOST', 'PGUSER'].includes(key))), maxBuffer: 8 * 1024 * 1024 })
      return { status: 0, result: JSON.parse(result.stdout) }
    } catch (error) {
      return { status: error.code, result: JSON.parse(error.stdout || error.stderr) }
    }
  }
  return { state, save, run, directory, readState: async () => JSON.parse(await readFile(stateFile, 'utf8')),
    readSupplement: async () => JSON.parse(await readFile(stateFile + '.prepared.json', 'utf8')) }
}

test('independent synthetic install materials load all 39 logical resources and creation provenance without changing files', async () => {
  const config = await loadDeleteMaterials(actual)
  assert.equal(config.materials.target.mode, 'install')
  assert.equal(config.materials.stages.reduce((sum, stage) => sum + Object.keys(stage.template.Resources).length, 0), 39)
  assert.ok(config.materials.created.webExecutionRole)
  assert.ok(config.materials.created.vpc)
  assert.ok(config.materials.created.rdsCa)
  assert.ok(config.materials.created.certificate)
})

test('short CLI previews an already absent foundation, applies no destructive calls and repeats safely', async t => {
  const io = await setup(t)
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  assert.equal(preview.result.summary.删除或解除关联, 0)
  const noApproval = await io.run('--apply', '--approve', '0'.repeat(64))
  assert.notEqual(noApproval.status, 0)
  assert.notEqual((await io.run('--apply')).status, 0)
  const apply = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(apply.status, 0, JSON.stringify(apply.result))
  assert.equal(apply.result.writes, 0)
  const repeated = await io.run()
  assert.equal(repeated.status, 0, JSON.stringify(repeated.result))
  assert.deepEqual((await io.readState()).writes, [])
  assert.equal(hash((await loadDeleteMaterials(io.directory)).materials.evidence), hash((await loadDeleteMaterials(actual)).materials.evidence))
})

test('short CLI retires a proven prepared role, its inline policy and boundary in dependency order', async t => {
  const io = await setup(t, { role: true, inline: true, boundary: true })
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  assert.equal(preview.result.summary.删除或解除关联, 2)
  const apply = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(apply.status, 0, JSON.stringify(apply.result))
  assert.deepEqual((await io.readState()).writes, ['iam:delete-role-policy', 'iam:delete-role', 'iam:delete-policy'])
})

test('preparation receipt alone is enough to remove its proven exclusive IAM resources', async t => {
  const io = await setup(t, { role: true, inline: true, boundary: true })
  await unlink(join(io.directory, 'deploy.json'))
  await unlink(join(io.directory, 'foundation.plan.json'))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  assert.equal((await io.run('--apply', '--approve', preview.result.sha256)).status, 0)
  assert.deepEqual((await io.readState()).writes, ['iam:delete-role-policy', 'iam:delete-role', 'iam:delete-policy'])
})

test('changed immutable role ID stops apply before any destructive call', async t => {
  const io = await setup(t, { role: true, inline: true, boundary: true })
  const plan = await io.run()
  assert.equal(plan.status, 0, JSON.stringify(plan.result))
  const current = await io.readState()
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify({ ...current, roleId: 'AROACHANGEDIDENTITY0000' }))
  const result = await io.run('--apply', '--approve', plan.result.sha256)
  assert.notEqual(result.status, 0)
  assert.deepEqual((await io.readState()).writes, [])
})

test('changed IAM boundary policy on the same physical PolicyId blocks an approved deletion', async t => {
  const io = await setup(t, { role: true, inline: true, boundary: true })
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const state = await io.readState()
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify({ ...state, boundaryDocumentChanged: true }))
  const result = await io.run('--apply', '--approve', preview.result.sha256)
  assert.notEqual(result.status, 0)
  assert.deepEqual((await io.readState()).writes, [])
})

test('a successful role-delete write with a lost response is reconciled without a repeated delete', async t => {
  const io = await setup(t, { role: true, inline: true, boundary: true, loseResponse: true })
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const result = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(result.status, 0, JSON.stringify(result.result))
  assert.equal((await io.readState()).writes.filter(action => action === 'iam:delete-role').length, 1)
})

test('a proven CA secret is retired with recovery time and the pending state is reported', async t => {
  const io = await setup(t, { role: true, inline: true, boundary: true, ca: true })
  const receiptPath = join(io.directory, 'foundation-prepare.receipt.json')
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
  const { approval: oldApproval, ...basePlan } = JSON.parse(await readFile(join(io.directory, 'foundation-prepare.plan.json'), 'utf8'))
  const caPlan = { ...basePlan, resources: { ...basePlan.resources, rdsCa: { disposition: 'create', id: null } } }
  const approval = hash(caPlan)
  await writeFile(join(io.directory, 'foundation-prepare.ca-created.plan.json'), JSON.stringify({ ...caPlan, approval }))
  receipt.resources.rdsCa = { ...receipt.resources.rdsCa, creationApproval: approval, origin: 'created' }
  await writeFile(receiptPath, JSON.stringify(receipt))
  const deployPath = join(io.directory, 'deploy.json')
  const deploy = JSON.parse(await readFile(deployPath, 'utf8'))
  await writeFile(deployPath, JSON.stringify({ ...deploy, foundationPreparation: receipt }))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  assert.equal(preview.result.summary.删除或解除关联, 3)
  const result = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(result.status, 2, JSON.stringify(result.result))
  assert.ok(result.result.summary.等待释放.some(row => row.includes(receipt.resources.rdsCa.id)))
  assert.equal((await io.readState()).writes.at(-1), 'secretsmanager:delete-secret')
})

test('S19 formal delete entry retires only an owned Stripe Secret and preserves the externally shared Secret', async t => {
  const io = await setup(t, { role: true, inline: true, boundary: true })
  const receiptPath = join(io.directory, 'foundation-prepare.receipt.json')
  const deployPath = join(io.directory, 'deploy.json')
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
  const deploy = JSON.parse(await readFile(deployPath, 'utf8'))
  const target = readPermanentTarget(deploy.target)
  const base = JSON.parse(await readFile(join(io.directory, 'foundation-prepare.plan.json'), 'utf8'))
  delete base.approval
  const apiName = stripeSecretName(target, 'secretKey', 'test')
  const webhookName = stripeSecretName(target, 'webhookSecret', 'test')
  const plan = { ...base, stripe: { mode: 'test', entries: {
    secretKey: { disposition: 'create', name: apiName }, webhookSecret: { disposition: 'reuse', name: webhookName },
  } } }
  const approval = hash(plan)
  await writeFile(join(io.directory, 'foundation-prepare.stripe-created.plan.json'), JSON.stringify({ ...plan, approval }))
  io.state.stripeSecrets = {}
  for (const [resource, purpose, name, jsonKey, shared, tag] of [
    ['stripeApiTest', 'secretKey', apiName, 'secret_key', false, 'aaa001'],
    ['stripeWebhookTest', 'webhookSecret', webhookName, 'webhook_secret', true, 'aaa002'],
  ]) {
    const arn = `arn:aws:secretsmanager:${target.scope.region}:${target.scope.account}:secret:${name}-${tag}`
    const versionId = hash(name)
    receipt.resources[resource] = { id: arn, name, arn, jsonKey, versionId, ownership: shared ? 'shared' : 'exclusive',
      origin: shared ? 'reused' : 'created', ...(!shared && { creationApproval: approval }) }
    io.state.stripeSecrets[arn] = { ARN: arn, Name: name, VersionIdsToStages: { [versionId]: ['AWSCURRENT'] }, Tags: [
      { Key: 'techlong:foundation-owner', Value: receipt.owner }, { Key: 'techlong:stripe-purpose', Value: purpose },
      { Key: 'techlong:stripe-mode', Value: 'test' }, ...(!shared ? [{ Key: 'techlong:foundation-prepare-approval', Value: approval }] : []),
    ], ...(shared && { resourcePolicy: 'external-consumer-fixture' }) }
  }
  await io.save()
  await writeFile(receiptPath, JSON.stringify(receipt))
  await writeFile(deployPath, JSON.stringify({ ...deploy, foundationPreparation: receipt }))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  assert.ok(preview.result.summary.资源.includes(`secret ${receipt.resources.stripeApiTest.arn}`))
  assert.ok(preview.result.summary.保留.some(row => row.资源 === receipt.resources.stripeWebhookTest.arn))
  const result = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(result.status, 2, JSON.stringify(result.result))
  assert.ok(result.result.summary.等待释放.some(row => row.includes(receipt.resources.stripeApiTest.arn)))
  const state = await io.readState()
  assert.deepEqual(state.stripeDeletes, [receipt.resources.stripeApiTest.arn])
  assert.equal(state.stripeSecrets[receipt.resources.stripeWebhookTest.arn].DeletedDate, undefined)
})

test('tenant and unproven workload resources are retained and block the entire plan', () => {
  const inventory = { objects: [
    { id: 'old-version', kind: 'bucket-object', physicalId: 'bucket/tenant/a#old', action: 'delete' },
    { id: 'tenant-api', kind: 'ecs-service', physicalId: 'tenant-api', action: 'delete' },
    { id: 'web', kind: 'ecs-service', physicalId: 'web', action: 'stack-member' },
  ], blockers: [], coverage: { complete: true } }
  materialTenantGuard(inventory, { members: [{ PhysicalResourceId: 'web' }], blockers: [] })
  assert.deepEqual(inventory.objects.map(row => row.action), ['retain', 'retain', 'stack-member'])
  assert.equal(inventory.coverage.complete, false)
  assert.equal(inventory.blockers.length, 2)
})

test('same-name stack with the expected tag but without the creation token is never claimed', async () => {
  const config = await loadDeleteMaterials(actual)
  const target = readPermanentTarget(config.materials.target)
  const name = target.names.platform
  const id = `arn:aws:cloudformation:${target.scope.region}:${target.scope.account}:stack/${name}/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`
  const stack = { StackName: name, StackId: id, StackStatus: 'CREATE_COMPLETE', Tags: [{ Key: 'TechlongPlatformOwner', Value: target.owner }] }
  const request = async (service, action, input) => {
    if (action === 'describe-stacks') return { Stacks: [name, id].includes(input.StackName) ? [stack] : [] }
    if (action === 'describe-stack-events') return { StackEvents: [] }
    if (action === 'list-stacks') return { StackSummaries: [stack] }
    throw new Error('UNEXPECTED_REQUEST')
  }
  const result = await discoverMaterialDeletion(config, request)
  assert.deepEqual(result.settings.stacks, [])
  assert.ok(result.blockers.some(row => row.code === 'DELETE_MATERIALS_STACK_CREATION_UNPROVEN'))
})

async function discoveryExample({ sides = ['platform', 'cell'], schemaState = 'empty', names = ['postgres', 'techlong_control'],
  failed = false, readFailure = false, foreign = false, foreignGateway = false, foreignCdn = false } = {}) {
  const config = await loadDeleteMaterials(actual)
  const target = readPermanentTarget(config.materials.target)
  const stacks = []
  const stageById = new Map()
  for (const stage of config.materials.stages.filter(stage => sides.includes(stage.side))) {
    const id = `arn:aws:cloudformation:${target.scope.region}:${target.scope.account}:stack/${stage.name}/${stage.side === 'platform' ? 'a' : 'b'}aaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`
    const stack = { StackName: stage.name, StackId: id, StackStatus: failed ? 'CREATE_FAILED' : 'CREATE_COMPLETE',
      Tags: [{ Key: 'TechlongPlatformOwner', Value: target.owner }] }
    stacks.push(stack)
    stageById.set(id, stage)
  }
  if (foreign) stacks.push({ StackName: 'tenant', StackId: 'synthetic-tenant-stack', StackStatus: 'CREATE_COMPLETE',
    Tags: [{ Key: 'CellId', Value: target.names.cellCluster }, { Key: 'AppInstanceId', Value: 'synthetic' }] })
  const request = async (service, action, input) => {
    const stage = stageById.get(input.StackName)
    if (action === 'describe-stacks') return { Stacks: stacks.filter(row => [row.StackId, row.StackName].includes(input.StackName)) }
    if (action === 'describe-stack-events') return { StackEvents: [{ StackId: input.StackName, PhysicalResourceId: input.StackName,
      ResourceType: 'AWS::CloudFormation::Stack', ClientRequestToken: stage.token, ResourceStatus: 'CREATE_IN_PROGRESS' }] }
    if (action === 'get-template') return { TemplateBody: stage.template }
    if (action === 'list-stack-resources') return { StackResourceSummaries: Object.entries(stage.template.Resources).map(([LogicalResourceId, resource], index) => ({
      LogicalResourceId, ResourceType: resource.Type, PhysicalResourceId: failed && index > 0 ? undefined : resource.Type === 'AWS::RDS::DBInstance' ? target.rds.identifier :
        `synthetic-${stage.side}-${LogicalResourceId}`, ResourceStatus: failed && index > 0 ? 'CREATE_FAILED' : 'CREATE_COMPLETE' })) }
    if (action === 'list-stacks') return { StackSummaries: stacks }
    if (action === 'describe-vpc-endpoints') return { VpcEndpoints: [{ VpcEndpointId: input.VpcEndpointIds[0], VpcId: target.network.vpcId,
      VpcEndpointType: 'Gateway', RouteTableIds: [foreignGateway ? 'rtb-external' : 'synthetic-platform-FirstOpenSharedApplicationRouteTable'] }] }
    if (action === 'list-distributions') return { DistributionList: { IsTruncated: false, Items: foreignCdn ? [{ Id: 'foreign-cdn',
      Origins: { Items: [{ DomainName: 'synthetic-platform-FirstOpenSharedTenantFiles.s3.amazonaws.com' }] } }] : [] } }
    if (action === 'describe-db-instances') return { DBInstances: [{ DBInstanceIdentifier: target.rds.identifier, DbiResourceId: 'db-SYNTHETICRESOURCE1234',
      DBInstanceArn: `arn:aws:rds:${target.scope.region}:${target.scope.account}:db:${target.rds.identifier}`, DeletionProtection: true,
      DBName: 'techlong_control', MasterUsername: 'techlongadmin', PubliclyAccessible: false, DBInstanceStatus: 'available',
      Endpoint: { Address: `${target.rds.identifier}.synthetic.${target.scope.region}.rds.amazonaws.com`, Port: 5432 } }] }
    throw new Error('UNEXPECTED_REQUEST')
  }
  return discoverMaterialDeletion(config, request)
}

test('both stack creation tokens and all 39 physical resource bindings are discovered from the actual plan', async () => {
  const result = await discoveryExample()
  assert.equal(result.settings.stacks.length, 2)
  assert.equal(result.members.length, 39)
  assert.deepEqual(result.blockers, [])
  assert.equal(result.settings.databases.length, 1)
  assert.equal(result.settings.databases[0].snapshotDisposition, 'delete')
})

test('only Cell and failed platform creation with one physical member are scoped separately', async () => {
  const cell = await discoveryExample({ sides: ['cell'] })
  assert.equal(cell.members.length, 1)
  assert.equal(cell.settings.platformStackId, undefined)
  assert.equal(cell.settings.stacks.length, 1)
  const partial = await discoveryExample({ sides: ['platform'], failed: true })
  assert.equal(partial.members.length, 1)
  assert.equal(partial.settings.stacks.length, 1)
  assert.equal(partial.settings.databases.length, 0)
})

test('database schema state and database names are irrelevant to AWS whole-instance deletion', async () => {
  for (const schemaState of ['empty', 'partial', 'initialized']) {
    const result = await discoveryExample({ schemaState })
    assert.deepEqual(result.blockers, [])
    assert.equal(result.settings.databases[0].wholeInstance, true)
    assert.equal(result.settings.freeze.skipDatabaseDrain, true)
  }
})

test('external tenant stack blocks infrastructure deletion; tenant databases inside RDS are approved for removal', async () => {
  const result = await discoveryExample({ foreign: true, names: ['postgres', 'techlong_control', 'tenant_synthetic_db'] })
  assert.ok(result.blockers.some(row => row.code === 'SAAS_TENANT_RETIREMENT_REQUIRED'))
  assert.ok(!result.blockers.some(row => row.id === 'tenant_synthetic_db'))
  assert.equal(result.settings.databases[0].wholeInstance, true)
  assert.deepEqual((await discoveryExample()).blockers, [])
})

test('external gateway association and external CDN block deletion of their shared dependency', async () => {
  const result = await discoveryExample({ foreignGateway: true, foreignCdn: true })
  assert.ok(result.blockers.some(row => row.code === 'GATEWAY_SHARED_ROUTE_DEPENDENCY'))
  assert.ok(result.blockers.some(row => row.code === 'EXTERNAL_CLOUDFRONT_USES_PLATFORM_BUCKET'))
})

async function fullFoundation(t, databases = [], web = false, alternate = false) {
  const source = alternate ? alternateSource : actual
  const materialText = file => readFile(join(source, file), 'utf8')
  const config = JSON.parse(await materialText('deploy.json'))
  const provider = JSON.parse(await materialText('provider-state.json'))
  const sourcePlan = JSON.parse(await materialText('foundation.plan.json'))
  const plan = { ...sourcePlan, configSha256: hash(config) }
  const target = readPermanentTarget(config.target)
  plan.scope = target.scope
  for (const stage of plan.details.foundation.stacks) {
    stage.targetSha256 = hash(stage.target)
    stage.tags = stage.tags.map(tag => tag.Key === 'TechlongPlatformOwner' ? { ...tag, Value: target.owner } : tag)
  }
  const stackIds = Object.fromEntries(['platform', 'cell'].map((side, i) => [side, `arn:aws:cloudformation:${target.scope.region}:${target.scope.account}:stack/${target.names[side]}/00000000-0000-4000-8000-00000000000${i + 1}`]))
  const physical = {}
  const id = (label, kind) => kind + '-' + hash(label).slice(0, 8)
  for (const group of ['Application', 'Rds']) for (const letter of ['A', 'B']) {
    physical[`FirstOpenShared${group}Subnet${letter}`] = id(group + letter, 'subnet')
    physical[`FirstOpenShared${group}SubnetRoute${letter}`] = id(group + letter, 'rtbassoc')
  }
  for (const [key, prefix] of Object.entries({ FirstOpenSharedApplicationRouteTable: 'rtb', FirstOpenSharedRdsRouteTable: 'rtb',
    FirstOpenSharedAlbSecurityGroup: 'sg', FirstOpenPlatformWebSecurityGroup: 'sg', FirstOpenSharedTenantSecurityGroup: 'sg',
    FirstOpenPostgresSecurityGroup: 'sg', FirstOpenSharedS3Gateway: 'vpce', FirstOpenSharedDynamoDbGateway: 'vpce' })) physical[key] = id(key, prefix)
  for (const row of Object.entries(plan.details.foundation.stacks[0].target.Resources).filter(([, resource]) => /SecurityGroup(Ingress|Egress)/.test(resource.Type))) physical[row[0]] = id(row[0], 'sgr')
  Object.assign(physical, { FirstOpenPostgresSubnetGroup: 'synthetic-db-subnet', FirstOpenPostgresParameters: 'synthetic-db-params',
    FirstOpenSharedTenantMediaDistribution: 'ESYNTHETIC20', FirstOpenSharedTenantMediaOrigin: 'OSYNTHETIC20' })
  const stacks = Object.fromEntries(plan.details.foundation.stacks.map(stage => [stage.side, { template: stage.target, tags: stage.tags,
    status: 'CREATE_COMPLETE', role: stage.roleArn ?? undefined }]))
  const model = { stackIds, physical, stacks, host: `${target.rds.identifier}.abcdef.${target.scope.region}.rds.amazonaws.com`,
    dbi: 'db-SYNTHETICRESOURCES12', dbPresent: true, datasets: [], databases,
    foundationBase: { roles: provider.baseRoles, policies: provider.basePolicies, boundaries: provider.boundaries,
      repository: provider.repository, repositoryTags: provider.repositoryTags, coordinationTags: provider.coordinationTags,
      keyTags: provider.keyTags, keyAlias: provider.keyAlias, caTags: provider.secret?.tags },
    preparedFoundation: { owner: config.foundationPreparation.owner, records: provider.records },
    foundationNetwork: { vpc: provider.vpcs[0], gateway: provider.internetGateways[0], dns: provider.vpcDns[provider.vpcs[0].VpcId] } }
  if (web) {
    const login = (name, role) => ({ arn: `arn:aws:secretsmanager:${target.scope.region}:${target.scope.account}:secret:synthetic/${name}-aaaaaa`,
      versionId: '00000000-0000-4000-8000-000000000005', jsonKey: 'database_url', role })
    config.target.control = { database: 'techlong_control', host: model.host, logins: {
      web: login('web', 'techlong_platform_web_acceptance_v1'), stripe: login('stripe', 'techlong_sandbox_first_purchase_webhook') } }
    const release = { sourceCommit: 'a'.repeat(40), image: `${target.scope.account}.dkr.ecr.${target.scope.region}.amazonaws.com/${target.repository}@sha256:${'b'.repeat(64)}` }
    const platform = renderPermanentSharedWeb(target, { rds: { host: model.host } }, { platform: stacks.platform.template,
      publicSubnets: ['FirstOpenSharedApplicationSubnetA', 'FirstOpenSharedApplicationSubnetB'].map(Ref => ({ Ref })) }, release, config.target.control)
    plan.details.web = { name: target.names.platform, side: 'platform', kind: 'web', action: 'update', target: platform, targetSha256: hash(platform) }
    plan.configSha256 = hash(config)
    if (web === 'failed') stacks.platform.status = 'UPDATE_ROLLBACK_COMPLETE'
    else { stacks.platform.template = platform; stacks.platform.status = 'UPDATE_COMPLETE' }
  }
  const state = { environments: { [target.names.platform]: model }, webReads: [], databaseReads: 0, shared: { records: [] }, locks: {}, unexpected: [] }
  if (alternate) state.environments['another-environment'] = { dbPresent: true, stacks: { platform: { status: 'CREATE_COMPLETE' } }, datasets: ['external'] }
  const io = await setup(t, state, fullFixture, source)
  await writeFile(join(io.directory, 'target.json'), JSON.stringify(config.target))
  await writeFile(join(io.directory, 'deploy.json'), JSON.stringify(config))
  await writeFile(join(io.directory, 'foundation.plan.json'), JSON.stringify(plan))
  return io
}

test('formal short CLI accepts permanent loss of every database on the owned test RDS instance', async t => {
  const io = await fullFoundation(t, ['tenant_synthetic_db'])
  const result = await io.run()
  assert.equal(result.status, 0, JSON.stringify(result.result))
  assert.match(result.result.summary.数据损失, /包括可能存在的租户数据库/)
  assert.ok((await io.readState()).calls.every(row => /:(?:get|list|describe|head)-/.test(row.operation)))
  assert.equal((await io.run('--apply', '--approve', result.result.sha256)).status, 0)
  assert.equal((await io.readSupplement()).databaseReads, 0)
})

test('formal short CLI previews and deletes the 39-resource foundation before control initialization', async t => {
  const io = await fullFoundation(t)
  const initial = await io.readState()
  Object.values(initial.environments)[0].omitEndpoint = true
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(initial))
  const result = await io.run()
  assert.equal(result.status, 0, JSON.stringify(result.result))
  const plan = JSON.parse(await readFile(result.result.evidence, 'utf8'))
  assert.equal(plan.details.objects.filter(item => item.data?.logicalId).length, 39)
  const owned = plan.details.objects.filter(item => ['vpc', 'internet-gateway', 'iam-role', 'iam-policy', 'secret'].includes(item.kind) && item.action === 'delete')
  assert.ok(['vpc', 'internet-gateway', 'iam-role', 'iam-policy', 'secret'].every(kind => owned.some(item => item.kind === kind)))
  assert.equal(plan.details.objects.filter(item => item.data?.providerRelease).length, 2)
  const applied = await io.run('--apply', '--approve', result.result.sha256)
  assert.equal(applied.status, 0, JSON.stringify(applied.result))
  if (process.env.TECHLONG_DELETE_TEST_EVIDENCE_DIR) {
    await mkdir(process.env.TECHLONG_DELETE_TEST_EVIDENCE_DIR, { recursive: true })
    await cp(result.result.evidence, join(process.env.TECHLONG_DELETE_TEST_EVIDENCE_DIR, 'synthetic-39-plan.json'))
    await cp(applied.result.evidence, join(process.env.TECHLONG_DELETE_TEST_EVIDENCE_DIR, 'synthetic-39-result.json'))
  }
  const state = await io.readState()
  const model = Object.values(state.environments)[0]
  assert.equal(model.dbPresent, false)
  assert.deepEqual(model.stacks, {})
  assert.ok(model.foundationNetwork.vpcDeleted && model.foundationNetwork.gatewayDeleted)
  assert.ok(model.preparedFoundation.zoneDeleted && model.preparedFoundation.certificateDeleted)
  const supplement = await io.readSupplement()
  assert.deepEqual([supplement.role, supplement.inline, supplement.boundary, supplement.ca, supplement.backup], [false, false, false, false, false])
  assert.equal(supplement.databaseReads, 0)
  assert.equal(state.databaseReads, 0)
  assert.ok(supplement.polls > 0, 'normal async ENI release must be polled')
  assert.ok(!supplement.writes.some(row => /(?:delete|detach)-network-interface$/.test(row.operation)))
  if (process.env.TECHLONG_DELETE_TEST_EVIDENCE_DIR) {
    await writeFile(join(process.env.TECHLONG_DELETE_TEST_EVIDENCE_DIR, 'synthetic-39-provider-result.json'), JSON.stringify({
      foundationNetwork: model.foundationNetwork, preparedFoundation: model.preparedFoundation, stacks: model.stacks,
      dbPresent: model.dbPresent, provider: supplement,
    }, null, 2))
  }
})

test('full prepared-only resources and ownership receipts can retire without stacks', async t => {
  const io = await fullFoundation(t)
  const state = await io.readState()
  const model = Object.values(state.environments)[0]
  model.stacks = {}; model.dbPresent = false
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  await unlink(join(io.directory, 'foundation.plan.json'))
  await unlink(join(io.directory, 'deployment-result.json'))
  await unlink(join(io.directory, 'deploy.json'))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const applied = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(applied.status, 0, JSON.stringify(applied.result))
  const final = Object.values((await io.readState()).environments)[0]
  assert.ok(final.foundationNetwork.vpcDeleted && final.foundationNetwork.gatewayDeleted)
  assert.deepEqual([(await io.readSupplement()).role, (await io.readSupplement()).ca], [false, false])
})

test('a real external ENI in the platform subnet blocks deletion and remains intact', async t => {
  const io = await fullFoundation(t)
  const state = await io.readState()
  Object.values(state.environments)[0].externalEni = true
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  const result = await io.run()
  assert.equal(result.status, 2, JSON.stringify(result.result))
  assert.ok(result.result.summary.阻塞.some(row => /EXTERNAL.*(INTERFACE|CONSUMER)/.test(row.code)))
  assert.notEqual((await io.run('--apply', '--approve', result.result.sha256)).status, 0)
  assert.deepEqual((await io.readSupplement()).writes, [])
  assert.ok(Object.values((await io.readState()).environments)[0].externalEni)
})

test('interrupted ENI readback resumes the same approved full plan without a second RDS delete', async t => {
  const io = await fullFoundation(t)
  const initial = await io.readState()
  Object.values(initial.environments)[0].interruptRelease = true
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(initial))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const interrupted = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(interrupted.status, 2, JSON.stringify(interrupted.result))
  const state = await io.readState()
  const model = Object.values(state.environments)[0]
  assert.equal(model.dbPresent, false)
  assert.equal(model.foundationNetwork.vpcDeleted, undefined)
  model.interruptRelease = false
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  const resumed = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(resumed.status, 0, JSON.stringify(resumed.result))
  const proof = await io.readSupplement()
  assert.equal(proof.writes.filter(row => row.operation === 'rds:delete-db-instance').length, 1)
  assert.equal(proof.databaseReads, 0)
  assert.ok(Object.values((await io.readState()).environments)[0].foundationNetwork.vpcDeleted)
})

test('formal short CLI deletes a failed stack with only one physically created member', async t => {
  const io = await fullFoundation(t)
  const state = await io.readState()
  const model = Object.values(state.environments)[0]
  delete model.stacks.cell
  model.stacks.platform.status = 'CREATE_FAILED'
  model.dbPresent = false
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const plan = JSON.parse(await readFile(preview.result.evidence, 'utf8'))
  assert.equal(plan.details.objects.filter(item => item.data?.logicalId).length, 1)
  const applied = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(applied.status, 0, JSON.stringify(applied.result))
  assert.deepEqual(Object.values((await io.readState()).environments)[0].stacks, {})
})

test('formal short CLI withdraws the Cell-only foundation without inventing a platform StackId', async t => {
  const io = await fullFoundation(t)
  const state = await io.readState()
  const model = Object.values(state.environments)[0]
  delete model.stacks.platform
  model.dbPresent = false
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const applied = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(applied.status, 0, JSON.stringify(applied.result))
})

test('failed RDS instance can be deleted with protection cleared, without connecting to any database', async t => {
  const io = await fullFoundation(t)
  const state = await io.readState()
  Object.assign(Object.values(state.environments)[0], { dbStatus: 'failed', schemaState: 'partial' })
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const applied = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(applied.status, 0, JSON.stringify(applied.result))
  assert.equal((await io.readSupplement()).databaseReads, 0)
})

test('formal short CLI stops and removes the published Web with no tenant database', async t => {
  const io = await fullFoundation(t, [], true)
  const result = await io.run()
  assert.equal(result.status, 0, JSON.stringify(result.result))
  const manifest = JSON.parse(await readFile(result.result.evidence, 'utf8'))
  assert.ok(manifest.details.drain.actions.some(action => action.kind === 'service'))
  assert.equal(manifest.details.objects.filter(item => item.data?.providerRelease).length, 3)
  const applied = await io.run('--apply', '--approve', result.result.sha256)
  assert.equal(applied.status, 0, JSON.stringify(applied.result))
  const state = await io.readState()
  assert.ok(state.calls.some(call => call.operation === 'ecs:update-service'))
  assert.deepEqual(Object.values(state.environments)[0].stacks, {})
  assert.equal((await io.readSupplement()).databaseReads, 0)
})

test('formal short CLI retreats the original foundation after a Web update rolled back', async t => {
  const io = await fullFoundation(t, [], 'failed')
  const plan = await io.run()
  assert.equal(plan.status, 0, JSON.stringify(plan.result))
  const result = await io.run('--apply', '--approve', plan.result.sha256)
  assert.equal(result.status, 0, JSON.stringify(result.result))
  assert.deepEqual(Object.values((await io.readState()).environments)[0].stacks, {})
})

test('a tenant database appearing inside RDS after preview still uses the original whole-instance approval', async t => {
  const io = await fullFoundation(t)
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const state = await io.readState()
  Object.values(state.environments)[0].databases = ['tenant_new_dependency']
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  const result = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(result.status, 0, JSON.stringify(result.result))
  assert.equal((await io.readSupplement()).databaseReads, 0)
})

test('a replacement stack with the same name cannot be deleted by the previous physical plan', async t => {
  const io = await fullFoundation(t)
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  const state = await io.readState()
  const model = Object.values(state.environments)[0]
  const replacement = model.stackIds.platform.replace(/[^/]+$/, '11111111-1111-4111-8111-111111111111')
  model.stackIds.platform = replacement
  await writeFile(join(io.directory, '..', 'state.json'), JSON.stringify(state))
  const result = await io.run('--apply', '--approve', preview.result.sha256)
  assert.notEqual(result.status, 0)
  const after = await io.readState()
  assert.equal(Object.values(after.environments)[0].stackIds.platform, replacement)
  assert.ok(after.calls.every(row => /:(?:get|list|describe|head)-/.test(row.operation)))
})

test('same short CLI handles another account, region and domain, retains second environment, and repeats without destructive writes', async t => {
  const io = await fullFoundation(t, [], false, true)
  const before = await io.readState()
  const preview = await io.run()
  assert.equal(preview.status, 0, JSON.stringify(preview.result))
  assert.equal(preview.result.summary.账号, '123456789012')
  assert.equal(preview.result.summary.区域, 'eu-west-1')
  const result = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(result.status, 0, JSON.stringify(result.result))
  const repeated = await io.run('--apply', '--approve', preview.result.sha256)
  assert.equal(repeated.status, 0, JSON.stringify(repeated.result))
  assert.equal(repeated.result.writes, 0)
  const after = await io.readState()
  assert.deepEqual(after.environments['another-environment'], before.environments['another-environment'])
  assert.deepEqual(after.shared, before.shared)
})
