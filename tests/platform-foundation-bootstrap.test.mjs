import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { readPermanentTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'
import { createPreparedBaseDeletion } from '../ops/platform-hosting-deploy-v1/platform-delete-prepared-base.mjs'
import { createFoundationPrepareOfflineTransport } from './fixtures/platform-foundation-prepare-aws.mjs'
import { createBootstrapTarget } from '../ops/platform-hosting-deploy-v1/foundation-bootstrap-target.mjs'
import { foundationRoleTrust } from '../ops/platform-hosting-deploy-v1/foundation-iam-trust.mjs'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/platform-foundation-prepare-aws.mjs', import.meta.url))
async function scene(t, region = 'ca-central-1') {
  const temporary = await mkdtemp(join(tmpdir(), 'foundation-bootstrap-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const folder = join(temporary, 'never-created')
  const npm = process.env.npm_execpath ?? (process.platform === 'win32' ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null)
  const run = async (script, args, code) => {
    try {
      const { stdout } = await exec(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'run', '--silent', script, '--', folder, ...args],
        { cwd: root, maxBuffer: 2 * 1024 * 1024, windowsHide: true })
      assert.equal(code ?? 0, 0, stdout)
      return JSON.parse(stdout)
    } catch (error) {
      const result = JSON.parse(error.stderr?.trim() || error.stdout)
      assert.equal(error.code, code ?? (result.outcome === 'FOUNDATION_PREPARE_BLOCKED' ? 1 : 0), error.stderr || error.stdout || error.message)
      return result
    }
  }
  const input = ['--region', region, '--domain', 'console.bootstrap.example.net', '--tenant-domain', 'bootstrap.example.net']
  const prepare = (args = [], code) => run('foundation:prepare', ['--offline-adapter', adapter, ...args], code)
  const read = name => readFile(join(folder, name), 'utf8').then(JSON.parse)
  return { folder, input, prepare, read, config: code => run('foundation:config', [], code), state: () => read('provider-state.json'),
    save: async value => { await mkdir(folder, { recursive: true }); await writeFile(join(folder, 'provider-state.json'), JSON.stringify(value)) } }
}

test('the formal npm command prepares a completely absent materials folder from four inputs', { timeout: 90_000 }, async t => {
  const io = await scene(t)
  const plan = await io.prepare(io.input)
  assert.deepEqual(plan.issues, [], JSON.stringify(plan.issues))
  assert.ok(plan.bootstrapTarget && plan.network.zones.length === 2)
  assert.equal(plan.costs.estimatedNewMonthlyBase, 0.9)
  assert.equal(plan.baseResources.kms.disposition, 'default')
  assert.equal(Object.values(plan.baseResources).filter(row => row.disposition === 'create').length, 3)
  assert.deepEqual(Object.keys(plan.bootstrapTarget.roles), ['webExecution'])
  assert.ok(!plan.baseResources.platformRole && !plan.baseResources.cellRole)
  assert.ok(!((await io.state()).calls.includes('iam:simulate-principal-policy')))
  assert.equal((await io.config(1)).code, 'PERMANENT_FOUNDATION_PREPARATION_REQUIRED')
  assert.ok(!(await readdir(io.folder)).includes('target.json'))
  assert.deepEqual((await io.state()).writes, [])
  const result = await io.prepare(['--apply', '--approve', plan.approval])
  assert.equal(result.outcome, 'FOUNDATION_PREPARE_READY')
  const raw = await io.read('target.json')
  const target = readPermanentTarget(raw)
  const state = await io.state()
  assert.equal(raw.coordinationTableId, state.coordination.TableId)
  assert.equal(raw.rds.kmsKeyArn, null)
  assert.equal(raw.rds.kmsMode, 'aws-managed-default')
  assert.ok(!state.writes.some(action => action.startsWith('kms:')))
  assert.equal(Object.keys(state.baseRoles).length, 1)
  assert.equal(raw.account, plan.account)
  const statements = state.basePolicies[raw.roles.webExecution.split('/').at(-1)].TechlongPlatformFoundation.Statement
  const caGrant = statements.find(row => row.Action === 'secretsmanager:GetSecretValue' && row.Resource === raw.rds.ca.pin.arn)
  assert.ok(caGrant)
  assert.equal(caGrant.Condition.StringEquals['secretsmanager:VersionId'], raw.rds.ca.pin.versionId)
  assert.ok(!statements.some(row => [row.Action].flat().some(action => action === '*' || action.startsWith('iam:') || action.startsWith('sts:'))))
  assert.equal(state.calls.filter(action => action === 'iam:simulate-principal-policy').length, 0)
  assert.deepEqual(Object.keys(raw.roles), ['webExecution'])
  assert.equal(raw.names.platform, target.names.platform)
  assert.equal(raw.repository, state.repository.repositoryName)
  assert.ok(!Object.hasOwn(raw, 'release'))
  assert.equal((await io.config()).outcome, 'FOUNDATION_CONFIG_READY')
  assert.equal((await io.prepare(['--apply', '--approve', plan.approval])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  assert.deepEqual((await io.state()).writes, state.writes)
  await io.save({ ...await io.state(), missingIamActions: ['iam:PutRolePolicy'] })
  const repeated = await io.prepare()
  assert.deepEqual(repeated.issues, [], JSON.stringify(repeated.issues))
  assert.ok(Object.values(repeated.baseResources).every(row => ['reuse', 'default'].includes(row.disposition)))
  assert.equal(repeated.costs.estimatedNewMonthlyBase, 0)
  assert.equal((await io.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  const receipt = await io.read('foundation-prepare.receipt.json')
  assert.equal(receipt.foundationResources.kms.origin, 'native-default')
  const transport = await createFoundationPrepareOfflineTransport({ target, directory: io.folder })
  const deletion = createPreparedBaseDeletion({ receipt, target, request: transport.request })
  const inventory = { objects: [{ id: 'platform-stack', action: 'delete', kind: 'stack' }], blockers: [], coverage: { complete: true } }
  await deletion.append(inventory)
  assert.deepEqual(inventory.blockers, [])
  assert.equal(inventory.coverage.preparedBase.length, 4)
  const repository = inventory.objects.find(item => item.kind === 'ecr-repository')
  assert.equal(repository.action, 'delete')
  assert.deepEqual(repository.after, ['platform-stack'])
  assert.ok(inventory.coverage.preparedBase.filter(row => row.kind !== 'ecr-repository').every(row => row.action === 'retain'))
  await assert.rejects(deletion.remove(repository, { writeOnce: (_id, _input, run) => run() }), /FOUNDATION_BASE_REPOSITORY_IN_USE/)
  await transport.request('ecr', 'set-repository-policy', { registryId: raw.account, repositoryName: raw.repository,
    policyText: JSON.stringify({ Version: '2012-10-17', Statement: [{ Sid: 'TechlongRetire' + hash([target.scope.account, target.scope.region, target.scope.stackName]).slice(0, 24),
      Effect: 'Deny', Principal: '*', Action: ['ecr:CompleteLayerUpload', 'ecr:InitiateLayerUpload', 'ecr:PutImage', 'ecr:UploadLayerPart'] }] }) })
  await deletion.remove(repository, { writeOnce: (_id, _input, run) => run() })
  assert.equal((await deletion.observe(repository)).state, 'absent')
})

test('the administrator is not simulated; a real denied mutation reports identity and resumes without duplicating resources', async t => {
  const io = await scene(t, 'eu-west-1')
  await io.save({ writes: [], calls: [], records: [], missingIamActions: ['iam:CreateRole', 'iam:PutRolePolicy'],
    denyOnce: 'iam:create-role', throttleOnce: 'dynamodb:describe-table' })
  const plan = await io.prepare(io.input)
  assert.equal(plan.account, '123456789012')
  assert.deepEqual(plan.issues, [])
  const denied = await io.prepare(['--apply'], 1)
  assert.equal(denied.code, 'AccessDeniedException')
  assert.equal(denied.aws.operation, 'iam:create-role')
  assert.equal(denied.aws.identity, plan.identity.principalArn)
  assert.equal(denied.aws.target.RoleName, plan.baseResources.webExecutionRole.name)
  assert.equal((await io.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_READY')
  const state = await io.state()
  assert.equal(state.calls.filter(action => action === 'iam:simulate-principal-policy').length, 0)
  assert.equal(state.writes.filter(action => action === 'ec2:create-vpc').length, 1)
  assert.equal(state.writes.filter(action => action === 'iam:create-policy').length, 1)
  assert.equal(Object.keys(state.baseRoles).length, 1)
})

test('an existing dedicated execution role receives only the pinned CA and new Web credentials on re-prepare', async t => {
  const io = await scene(t)
  const initial = await io.prepare(io.input)
  await io.prepare(['--apply', '--approve', initial.approval])
  const raw = await io.read('target.json'), state = await io.state()
  const name = raw.roles.webExecution.split('/').at(-1)
  const policy = state.basePolicies[name].TechlongPlatformFoundation
  policy.Statement = policy.Statement.filter(row => row.Resource !== raw.rds.ca.pin.arn)
  raw.control = { database: 'techlong_control', logins: Object.fromEntries([
    ['web', 'techlong_platform_web_acceptance_v1'], ['stripe', 'techlong_sandbox_first_purchase_webhook'],
  ].map(([key, role]) => [key, { role, arn: `arn:aws:secretsmanager:${raw.region}:${raw.account}:secret:store/${key}-000001`,
    versionId: '00000000-0000-4000-8000-000000000011', jsonKey: 'database_url' }])) }
  await writeFile(join(io.folder, 'target.json'), JSON.stringify(raw))
  await io.save(state)
  const preview = await io.prepare()
  assert.deepEqual(preview.issues, [])
  await io.prepare(['--apply', '--approve', preview.approval])
  const after = await io.state()
  assert.deepEqual(after.writes, [...state.writes, 'iam:put-role-policy'])
  const grants = after.basePolicies[name].TechlongPlatformFoundation.Statement
  for (const pin of [raw.rds.ca.pin, ...Object.values(raw.control.logins)]) assert.ok(grants.some(row =>
    row.Action === 'secretsmanager:GetSecretValue' && row.Resource === pin.arn &&
    row.Condition.StringEquals['secretsmanager:VersionId'] === pin.versionId))
  assert.equal(after.baseRoles[name].RoleId, state.baseRoles[name].RoleId)
  assert.deepEqual(Object.keys(after.baseRoles), [name])
})

test('a lost coordination creation response resumes the original four-input plan without creating a KMS key', { timeout: 90_000 }, async t => {
  const io = await scene(t, 'eu-west-1')
  await io.save({ writes: [], calls: [], records: [], loseOnce: 'dynamodb:create-table', externalDns: true })
  const plan = await io.prepare(io.input)
  assert.deepEqual(plan.issues, [])
  const failed = await io.prepare(['--apply'], 1)
  assert.equal(failed.code, 'AWS_REQUEST_UNCONFIRMED')
  const waiting = await io.prepare(['--apply', '--approve', plan.approval])
  assert.equal(waiting.outcome, 'FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM')
  assert.ok(!(await readdir(io.folder)).includes('target.json'))
  const partial = await io.state()
  await io.save({ ...partial, externalDns: false })
  const ready = await io.prepare(['--apply', '--approve', plan.approval])
  assert.equal(ready.outcome, 'FOUNDATION_PREPARE_READY')
  const writes = (await io.state()).writes
  for (const action of ['ec2:create-vpc', 'ec2:create-internet-gateway', 'dynamodb:create-table', 'ecr:create-repository']) {
    assert.equal(writes.filter(value => value === action).length, 1, action)
  }
  assert.equal(writes.filter(value => value === 'iam:create-role').length, 1)
  assert.equal(writes.filter(value => value === 'iam:create-policy').length, 1)
  assert.ok(!writes.some(action => action.startsWith('kms:')))
  assert.equal((await io.read('target.json')).account, '123456789012')
})

test('an assumed role is resolved to its immutable IAM path and rejects a changed account', async t => {
  const io = await scene(t)
  const account = '402010193138', roleId = 'AROATESTEXAMPLE123456', role = 'bootstrap-role'
  await io.save({ writes: [], calls: [], records: [], bootstrapIdentity: {
    Account: account, Arn: `arn:aws:sts::${account}:assumed-role/${role}/session`, UserId: roleId + ':session',
  }, bootstrapCallerRole: { RoleName: role, RoleId: roleId, Arn: `arn:aws:iam::${account}:role/operations/${role}` } })
  const plan = await io.prepare(io.input)
  assert.equal(plan.bootstrapTarget.principalArn, `arn:aws:iam::${account}:role/operations/${role}`)
  assert.equal(plan.bootstrapTarget.principalId, roleId)
  await io.save({ ...await io.state(), foreignIdentity: true })
  const refused = await io.prepare(['--apply'], 1)
  assert.match(refused.code, /IDENTITY_MISMATCH/)
  assert.deepEqual((await io.state()).writes, [])
})

test('a partial first-install target preserves explicit names and backs up its exact original content', { timeout: 90_000 }, async t => {
  const io = await scene(t)
  await io.save({ writes: [], calls: [], records: [] })
  const initial = { region: 'ca-central-1', prefix: 'my-platform', environment: 'custom-environment',
    edge: { domain: 'console.bootstrap.example.net', tenantDomain: 'bootstrap.example.net' }, network: { vpcCidr: '10.77.0.0/16' },
    names: { coordination: 'custom-operation-table' } }
  const bytes = JSON.stringify(initial, null, 2) + '\n'
  await writeFile(join(io.folder, 'target.json'), bytes)
  const plan = await io.prepare()
  assert.deepEqual(plan.issues, [], JSON.stringify(plan.issues))
  assert.equal(plan.bootstrapTarget.prefix, initial.prefix)
  assert.equal(plan.resourceNames.coordination, initial.names.coordination)
  assert.equal(plan.network.vpcCidr, initial.network.vpcCidr)
  const ready = await io.prepare(['--apply', '--approve', plan.approval])
  assert.equal(await readFile(ready.backup, 'utf8'), bytes)
  const target = await io.read('target.json')
  assert.equal(target.prefix, initial.prefix)
  assert.equal(target.environment, initial.environment)
  assert.equal(target.names.coordination, initial.names.coordination)
  assert.equal(target.network.vpcCidr, initial.network.vpcCidr)
  assert.equal((await io.config()).outcome, 'FOUNDATION_CONFIG_READY')
})

test('an installed preparation receipt can recover a stale table before stacks exist without creating a KMS key', { timeout: 90_000 }, async t => {
  const io = await scene(t)
  const first = await io.prepare(io.input)
  await io.prepare(['--apply', '--approve', first.approval])
  const original = await io.read('target.json')
  const state = await io.state()
  state.baseSeeded = true
  delete state.coordination
  delete state.key
  delete state.keyAlias
  state.nextCoordinationId = '00000000-0000-4000-8000-000000000041'
  state.nextKeyId = '00000000-0000-4000-8000-000000000042'
  await io.save(state)
  const plan = await io.prepare()
  assert.deepEqual(plan.issues, [], JSON.stringify(plan.issues))
  assert.equal(plan.baseResources.coordination.stalePin, original.coordinationTableId)
  assert.equal(plan.baseResources.kms.disposition, 'default')
  assert.equal(plan.baseResources.repository.disposition, 'reuse')
  await io.prepare(['--apply', '--approve', plan.approval])
  const recovered = await io.read('target.json')
  assert.equal(recovered.coordinationTableId, state.nextCoordinationId)
  assert.equal(recovered.rds.kmsKeyArn, null)
  assert.deepEqual(recovered.roles, original.roles)
  assert.deepEqual(recovered.network, original.network)
  assert.equal((await io.state()).writes.filter(action => action === 'iam:create-role').length, 1)
})

test('empty materials rediscover a historically named environment using correlated zone, certificate, CA and resource ownership', { timeout: 90_000 }, async t => {
  const old = await scene(t)
  const account = '402010193138', region = 'ca-central-1', prefix = 'techlong-sandbox', environment = 'aws-sandbox-ca-central-1'
  const arn = name => `arn:aws:iam::${account}:role/${name}`
  const keyId = '637acceb-4c09-49d5-ac95-7ff8b22069a9'
  const kmsKeyArn = `arn:aws:kms:${region}:${account}:key/${keyId}`
  await old.save({ writes: [], calls: [], records: [], keyAlias: 'alias/aws/rds', key: { KeyId: keyId, Arn: kmsKeyArn,
    AWSAccountId: account, KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', KeyManager: 'AWS', KeyState: 'Enabled', Enabled: true } })
  const historic = { region, prefix, environment, edge: { domain: 'console.sandbox.techlong.cloud', tenantDomain: 'sandbox.techlong.cloud' },
    names: { platform: `${prefix}-platform-hosting-v1`, cell: `${prefix}-cell-sandbox-1`, coordination: 'techlong-platform-operation-coordination' },
    repository: `${prefix}-platform-web`, roles: { platform: arn('TechlongSandboxPlatformStackExecutionRole'),
      cell: arn('TechlongSandboxCellStackExecutionRole'), webExecution: arn('TechlongSandboxPlatformWebExecutionRole') } }
  await writeFile(join(old.folder, 'target.json'), JSON.stringify(historic))
  const created = await old.prepare()
  assert.deepEqual(created.issues, [], JSON.stringify(created.issues))
  assert.equal(created.costs.estimatedNewMonthlyBase, 0.9)
  await old.prepare(['--apply', '--approve', created.approval])
  const state = await old.state()
  // Use the original legacy edge ownership format, before the domain tags existed.
  state.secret.tags = state.secret.tags.filter(row => ['techlong:foundation-owner', 'techlong:foundation-ca-sha256'].includes(row.Key))
  const original = await old.read('target.json')
  const next = await scene(t)
  await next.save(state)
  const preview = await next.prepare(['--region', region, '--domain', historic.edge.domain, '--tenant-domain', historic.edge.tenantDomain])
  assert.deepEqual(preview.issues, [], JSON.stringify(preview.issues))
  assert.equal(preview.bootstrapTarget.environment, environment)
  assert.equal(preview.bootstrapTarget.prefix, prefix)
  assert.equal(preview.bootstrapTarget.names.platform, historic.names.platform)
  assert.equal(preview.bootstrapTarget.names.cell, historic.names.cell)
  assert.deepEqual(preview.bootstrapTarget.roles, { webExecution: historic.roles.webExecution })
  assert.equal(preview.bootstrapTarget.repository, historic.repository)
  assert.equal(preview.costs.estimatedNewMonthlyBase, 0)
  assert.equal(preview.costs.existingFixedMonthlyBase, 0.9)
  await next.prepare(['--apply', '--approve', preview.approval])
  const recovered = await next.read('target.json')
  assert.equal(recovered.rds.kmsKeyArn, kmsKeyArn)
  assert.deepEqual(recovered.edge, original.edge)
  assert.equal(recovered.coordinationTableId, original.coordinationTableId)
  assert.deepEqual((await next.state()).writes, state.writes)
  assert.equal((await next.config()).outcome, 'FOUNDATION_CONFIG_READY')

  const provisional = await scene(t)
  await provisional.save(state)
  const automatic = createBootstrapTarget({ region, domain: historic.edge.domain, tenantDomain: historic.edge.tenantDomain },
    { account, principalArn: original.principalArn, principalId: original.principalId }, historic.edge.tenantDomain)
  assert.notEqual(automatic.environment, environment)
  const oldBytes = JSON.stringify(automatic, null, 2)
  await writeFile(join(provisional.folder, 'target.json'), oldBytes)
  const repaired = await provisional.prepare()
  assert.deepEqual(repaired.issues, [], JSON.stringify(repaired.issues))
  assert.equal(repaired.bootstrapTarget.environment, environment)
  const repairedReady = await provisional.prepare(['--apply', '--approve', repaired.approval])
  assert.equal(await readFile(repairedReady.backup, 'utf8'), oldBytes)
  assert.deepEqual((await provisional.state()).writes, state.writes)

  const active = await scene(t)
  const deployed = readPermanentTarget(original)
  const stackIds = { platform: `arn:aws:cloudformation:${region}:${account}:stack/${deployed.names.platform}/00000000-0000-4000-8000-000000000071`,
    cell: `arn:aws:cloudformation:${region}:${account}:stack/${deployed.names.cell}/00000000-0000-4000-8000-000000000072` }
  const ownership = [{ Key: 'Environment', Value: environment }, { Key: 'TechlongPlatformOwner', Value: deployed.owner }]
  state.bootstrapStacks = Object.entries(stackIds).map(([side, StackId]) => ({ StackId, StackName: deployed.names[side], RoleARN: deployed.roles[side],
    StackStatus: 'CREATE_COMPLETE', Tags: ownership, Outputs: side === 'platform' ? [
      { OutputKey: 'Url', OutputValue: 'https://' + deployed.edge.domain }, { OutputKey: 'TenantDomainSuffix', OutputValue: deployed.edge.tenantDomain },
      { OutputKey: 'FirstOpenSharedVpcId', OutputValue: deployed.network.vpcId },
    ] : [] }))
  const properties = fields => ({ Properties: fields })
  state.bootstrapTemplates = { [stackIds.platform]: { Resources: {
    Cluster: properties({ ClusterName: deployed.names.cluster }), FirstOpenSharedAlb: properties({ Name: deployed.names.alb }),
    FirstOpenSharedTenantFiles: properties({ BucketName: deployed.names.mediaBucket }),
    FirstOpenSharedTenantMediaOrigin: properties({ OriginAccessControlConfig: { Name: deployed.names.mediaOrigin } }),
    FirstOpenSharedTenantMediaViewer: properties({ Name: deployed.names.mediaViewer }),
    FirstOpenPostgresDatabase: properties({ StorageEncrypted: true }),
    FirstOpenSharedHttpsListener: properties({ Certificates: [{ CertificateArn: deployed.edge.certificateArn }] }),
    FirstOpenSharedWebDns: properties({ HostedZoneId: deployed.edge.hostedZoneId }),
    Service: properties({ ServiceName: deployed.names.service }), TaskDefinition: properties({ Family: deployed.names.taskFamily,
      ExecutionRoleArn: deployed.roles.webExecution, ContainerDefinitions: [{ Name: 'web', Image: `${account}.dkr.ecr.${region}.amazonaws.com/${deployed.repository}@sha256:${'a'.repeat(64)}` }] }),
  }, Outputs: { FirstOpenSharedVpcId: { Export: { Name: deployed.names.exports + 'FirstOpenSharedVpcId' } } } },
  [stackIds.cell]: { Resources: { CellCluster: properties({ ClusterName: deployed.names.cellCluster }) } } }
  state.bootstrapResources = [{ LogicalResourceId: 'FirstOpenPostgresDatabase', PhysicalResourceId: deployed.rds.identifier, ResourceType: 'AWS::RDS::DBInstance' },
    { LogicalResourceId: 'FirstOpenSharedApplicationRouteTable', PhysicalResourceId: 'rtb-00000001', ResourceType: 'AWS::EC2::RouteTable' }]
  state.subnets = []
  for (const [index, [kind, subnet]] of [...deployed.network.publicSubnets.map(row => ['Application', row]),
    ...deployed.network.databaseSubnets.map(row => ['Rds', row])].entries()) {
    const SubnetId = `subnet-0000000${index + 1}`
    const letter = subnet.availabilityZone === deployed.network.zones[0] ? 'A' : 'B'
    state.bootstrapResources.push({ LogicalResourceId: `FirstOpenShared${kind}Subnet${letter}`, PhysicalResourceId: SubnetId, ResourceType: 'AWS::EC2::Subnet' })
    state.subnets.push({ SubnetId, VpcId: deployed.network.vpcId, OwnerId: account, AvailabilityZone: subnet.availabilityZone,
      CidrBlock: subnet.cidrBlock, State: 'available' })
  }
  state.routeTables = [{ RouteTableId: 'rtb-00000001', VpcId: deployed.network.vpcId, Associations: [{ Main: false }],
    Routes: [{ DestinationCidrBlock: '0.0.0.0/0', GatewayId: deployed.network.internetGatewayId, State: 'active' }] }]
  state.bootstrapDb = { DBInstanceIdentifier: deployed.rds.identifier, StorageEncrypted: true, KmsKeyId: kmsKeyArn,
    DBSubnetGroup: { VpcId: deployed.network.vpcId } }
  await active.save(state)
  const existing = await active.prepare(['--region', region, '--domain', historic.edge.domain, '--tenant-domain', historic.edge.tenantDomain])
  assert.deepEqual(existing.issues, [], JSON.stringify(existing.issues))
  assert.equal(existing.bootstrapTarget.mode, 'update')
  assert.deepEqual(existing.bootstrapTarget.stackIds, stackIds)
  assert.deepEqual(existing.network.publicSubnets, deployed.network.publicSubnets)
  await active.prepare(['--apply', '--approve', existing.approval])
  assert.deepEqual((await active.state()).writes, state.writes)
  const legacy = await scene(t)
  const sharedArn = historic.roles.platform
  const roleName = sharedArn.split('/').at(-1)
  const legacyTrust = foundationRoleTrust(deployed, 'platform')
  legacyTrust.Statement[0].Condition.ArnLikeIfExists['aws:SourceArn'] = Object.keys(stackIds).map(side =>
    `arn:aws:cloudformation:${region}:${account}:stack/${deployed.names[side]}/*`)
  state.bootstrapStacks.forEach(stack => { stack.RoleARN = sharedArn })
  state.baseRoles[roleName] = { Arn: sharedArn, RoleName: roleName, RoleId: 'AROASHAREDSTACK0001', Tags: [], AssumeRolePolicyDocument: legacyTrust }
  await legacy.save(state)
  const legacyPlan = await legacy.prepare(['--region', region, '--domain', historic.edge.domain, '--tenant-domain', historic.edge.tenantDomain])
  assert.deepEqual(legacyPlan.issues, [])
  assert.equal(legacyPlan.bootstrapTarget.roles.platform, sharedArn)
  assert.equal(legacyPlan.bootstrapTarget.roles.cell, sharedArn)
  assert.equal(legacyPlan.baseResources.platformRole.boundStackId, stackIds.platform)
  assert.equal(legacyPlan.baseResources.cellRole.boundStackId, stackIds.cell)
  await legacy.prepare(['--apply', '--approve', legacyPlan.approval])
  assert.deepEqual((await legacy.state()).writes, state.writes)
})

test('a delegated shared parent zone is reused, and a CA with a different name is discovered by metadata', { timeout: 90_000 }, async t => {
  const first = await scene(t, 'eu-west-1')
  await first.save({ writes: [], calls: [], records: [], zone: { Id: '/hostedzone/ZSHAREDPARENT', Name: 'example.net.',
    Config: { PrivateZone: false }, CallerReference: 'external-infrastructure' } })
  const plan = await first.prepare(first.input)
  assert.deepEqual(plan.issues, [], JSON.stringify(plan.issues))
  assert.equal(plan.bootstrapTarget.edge.zoneName, 'example.net')
  assert.equal(plan.resources.hostedZone.ownership, 'shared')
  assert.equal(plan.costs.estimatedNewMonthlyBase, 0.4)
  await first.prepare(['--apply', '--approve', plan.approval])
  const state = await first.state()
  state.secret.name = 'shared-cas/eu-west-1-public-rds-bundle'
  state.secret.arn = `arn:aws:secretsmanager:eu-west-1:123456789012:secret:${state.secret.name}-test01`
  const second = await scene(t, 'eu-west-1')
  await second.save(state)
  const again = await second.prepare(second.input)
  assert.deepEqual(again.issues, [], JSON.stringify(again.issues))
  assert.equal(again.resources.rdsCa.id, state.secret.arn)
  assert.equal(again.costs.estimatedNewMonthlyBase, 0)
  assert.equal(again.resources.hostedZone.ownership, 'shared')
  await second.prepare(['--apply', '--approve', again.approval])
  const rebound = await second.state()
  assert.deepEqual(rebound.writes, [...state.writes, 'iam:put-role-policy'])
  const policy = rebound.basePolicies[again.bootstrapTarget.roles.webExecution.split('/').at(-1)].TechlongPlatformFoundation
  assert.ok(policy.Statement.some(row => row.Resource === state.secret.arn && row.Condition.StringEquals['secretsmanager:VersionId'] === state.secret.version))
  assert.equal((await second.read('target.json')).rds.ca.pin.arn, state.secret.arn)
  const existing = await scene(t, 'eu-west-1')
  await existing.save(rebound)
  const oldTarget = await second.read('target.json')
  oldTarget.edge = { ...oldTarget.edge, zoneName: 'bootstrap.example.net', hostedZoneId: null }
  await writeFile(join(existing.folder, 'target.json'), JSON.stringify(oldTarget))
  const reuseParent = await existing.prepare()
  assert.deepEqual(reuseParent.issues, [], JSON.stringify(reuseParent.issues))
  assert.equal(reuseParent.resources.hostedZone.name, 'example.net')
  assert.equal(reuseParent.costs.estimatedNewMonthlyBase, 0)
  await existing.prepare(['--apply', '--approve', reuseParent.approval])
  assert.equal((await existing.read('target.json')).edge.zoneName, 'example.net')
  assert.deepEqual((await existing.state()).writes, rebound.writes)
})

test('the default RDS alias rejects a foreign, disabled or customer-managed key before writes', { timeout: 90_000 }, async t => {
  const io = await scene(t)
  await io.save({ writes: [], calls: [], records: [], keyAlias: 'alias/aws/rds' })
  const uninitialized = await io.prepare(io.input)
  assert.equal(uninitialized.baseResources.kms.disposition, 'default')
  assert.deepEqual(uninitialized.issues, [])
  const firstRead = await io.state()
  assert.ok(firstRead.calls.includes('kms:list-aliases'))
  assert.ok(!firstRead.calls.includes('kms:describe-key'))
  assert.deepEqual(firstRead.writes, [])
  const id = '00000000-0000-4000-8000-000000000031'
  const valid = { KeyId: id, Arn: `arn:aws:kms:ca-central-1:402010193138:key/${id}`, AWSAccountId: '402010193138',
    KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', KeyManager: 'AWS', KeyState: 'Enabled', Enabled: true }
  for (const fault of [{ KeyManager: 'CUSTOMER' }, { KeyState: 'Disabled', Enabled: false }, { AWSAccountId: '123456789012' },
    { Arn: valid.Arn.replace('ca-central-1', 'eu-west-1') }]) {
    await io.save({ writes: [], calls: [], records: [], keyAlias: 'alias/aws/rds', key: { ...valid, ...fault } })
    const plan = await io.prepare(io.input)
    assert.ok(plan.issues.some(row => row.code === 'RDS_KMS_KEY_MISMATCH'), JSON.stringify(plan.issues))
    assert.equal(plan.outcome, 'FOUNDATION_PREPARE_BLOCKED')
    assert.ok(!Object.hasOwn(plan.摘要, '执行命令'))
    assert.ok((await io.config(1)).issues[0].blockers.some(row => row.code === 'RDS_KMS_KEY_MISMATCH'))
    assert.equal((await io.prepare(['--apply'], 1)).outcome, 'FOUNDATION_PREPARE_BLOCKED')
    assert.deepEqual((await io.state()).writes, [])
  }
})

test('legacy untagged physical bindings reuse the Web role but ignore retired stack-role simulation failures', { timeout: 120_000 }, async t => {
  const original = await scene(t)
  const account = '402010193138', region = 'ca-central-1', prefix = 'techlong-sandbox', environment = 'aws-sandbox-ca-central-1'
  const roleArn = name => 'arn:aws:iam::' + account + ':role/' + name
  const keyId = '637acceb-4c09-49d5-ac95-7ff8b22069a9'
  const kmsArn = 'arn:aws:kms:' + region + ':' + account + ':key/' + keyId
  const roles = { webExecution: roleArn('TechlongSandboxPlatformWebExecutionRole') }
  await original.save({ writes: [], calls: [], records: [], keyAlias: 'alias/aws/rds', key: { KeyId: keyId, Arn: kmsArn,
    AWSAccountId: account, KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', KeyManager: 'AWS', KeyState: 'Enabled', Enabled: true } })
  await writeFile(join(original.folder, 'target.json'), JSON.stringify({ region, prefix, environment, roles,
    names: { coordination: 'techlong-platform-operation-coordination', platform: prefix + '-platform-hosting-v1', cell: prefix + '-cell-sandbox-1' },
    repository: prefix + '-platform-web', edge: { domain: 'console.bootstrap.example.net', tenantDomain: 'bootstrap.example.net' } }))
  const initial = await original.prepare()
  await original.prepare(['--apply', '--approve', initial.approval])
  const historic = await original.read('target.json'), state = await original.state()
  const retired = roleArn('TechlongSandboxPlatformStackExecutionRole')
  historic.roles.platform = historic.roles.cell = retired
  const retiredName = retired.split('/').at(-1)
  state.baseRoles[retiredName] = { Arn: retired, RoleName: retiredName, RoleId: 'AROARETIREDSTACK0001', Tags: [],
    AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'sts:AssumeRole', Principal: { Service: 'cloudformation.amazonaws.com' } }] } }
  state.iamEvaluationOverrides = [
    ...Array.from({ length: 28 }, (_, n) => ({ principal: retired, action: 'ec2:CreateSubnet', resource: 'resource-' + n, decision: 'implicitDeny' })),
    ...Array.from({ length: 24 }, (_, n) => ({ principal: retired, action: 'rds:CreateDBInstance', resource: 'resource-' + n, decision: 'implicitDeny', missingContext: ['aws:RequestTag/Owner'] })),
  ]
  state.coordinationTags = []
  state.repositoryTags = [{ key: 'Project', value: 'Techlong' }, { key: 'Environment', value: 'aws-sandbox' }]
  state.secret.tags = state.secret.tags.filter(row => ['techlong:foundation-owner', 'techlong:foundation-ca-sha256'].includes(row.Key))
  const without = await scene(t)
  await without.save(state)
  assert.equal((await without.prepare(without.input, 1)).code, 'FOUNDATION_BOOTSTRAP_LEGACY_COORDINATION_UNCONFIRMED')
  const io = await scene(t)
  await io.save(state)
  await mkdir(join(io.folder, 'delete'), { recursive: true })
  const file = join(io.folder, 'delete', 'target.json')
  const bytes = JSON.stringify(historic)
  await writeFile(file, bytes)
  const noEvidence = structuredClone(state); delete noEvidence.secret
  await io.save(noEvidence)
  assert.equal((await io.prepare(io.input, 1)).code, 'FOUNDATION_BOOTSTRAP_HISTORICAL_ENVIRONMENT_UNCONFIRMED')
  await io.save(state)
  const plan = await io.prepare(io.input)
  assert.deepEqual(plan.issues, [])
  assert.equal(plan.bootstrapTarget.environment, environment)
  assert.deepEqual(plan.bootstrapTarget.roles, roles)
  assert.equal(plan.bootstrapTarget.coordinationTableId, historic.coordinationTableId)
  assert.equal(plan.costs.estimatedNewMonthlyBase, 0)
  assert.ok(!plan.baseResources.platformRole && !plan.baseResources.cellRole)
  assert.ok(!Object.values(plan.baseResources).some(row => row.policySupplement))
  assert.equal((await io.state()).calls.filter(value => value === 'iam:simulate-principal-policy').length, 0)
  assert.equal(await readFile(file, 'utf8'), bytes)
  await writeFile(file, JSON.stringify({ ...historic, coordinationTableId: '00000000-0000-4000-8000-000000000099' }))
  assert.equal((await io.prepare(['--apply'], 1)).code, 'FOUNDATION_PREPARE_HISTORICAL_BINDING_CHANGED')
  assert.equal((await io.prepare(io.input, 1)).code, 'FOUNDATION_BOOTSTRAP_HISTORICAL_COORDINATION_ID_CHANGED')
  await writeFile(file, bytes)
  const ready = await io.prepare(io.input)
  await io.prepare(['--apply', '--approve', ready.approval])
  assert.deepEqual((await io.state()).writes, state.writes)
  assert.deepEqual((await io.state()).baseRoles[retiredName], state.baseRoles[retiredName])

  // The old Web role has no ownership marker and cannot read the CA. A new
  // uninstalled platform may use a dedicated role without mutating that role.
  const alternative = await scene(t)
  const sharedState = structuredClone(state)
  const oldWebName = roles.webExecution.split('/').at(-1)
  sharedState.baseRoles[oldWebName].Tags = []
  sharedState.basePolicies[oldWebName].TechlongPlatformFoundation.Statement =
    sharedState.basePolicies[oldWebName].TechlongPlatformFoundation.Statement.filter(item => item.Resource !== historic.rds.ca.pin.arn)
  sharedState.iamEvaluationOverrides.push({ principal: roles.webExecution, action: 'secretsmanager:GetSecretValue',
    resource: historic.rds.ca.pin.arn, decision: 'implicitDeny' })
  sharedState.loseOnce = 'iam:create-role'
  await alternative.save(sharedState)
  await mkdir(join(alternative.folder, 'delete'), { recursive: true })
  await writeFile(join(alternative.folder, 'delete', 'target.json'), bytes)
  const alternativePlan = await alternative.prepare(alternative.input)
  assert.deepEqual(alternativePlan.issues, [])
  assert.equal(alternativePlan.runtimeRoleSelection.from, roles.webExecution)
  assert.equal(alternativePlan.runtimeRoleSelection.to, roleArn(prefix + '-web-exec'))
  assert.equal(alternativePlan.baseResources.webExecutionRole.disposition, 'create')
  assert.equal((await alternative.prepare(['--apply'], 1)).code, 'AWS_REQUEST_UNCONFIRMED')
  assert.equal((await alternative.prepare(['--apply'])).outcome, 'FOUNDATION_PREPARE_READY')
  const replacement = await alternative.state()
  assert.deepEqual(replacement.baseRoles[oldWebName], sharedState.baseRoles[oldWebName])
  assert.deepEqual(replacement.basePolicies[oldWebName], sharedState.basePolicies[oldWebName])
  assert.equal(replacement.writes.filter(value => value === 'iam:create-role').length,
    sharedState.writes.filter(value => value === 'iam:create-role').length + 1)
})
