import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'
import { checkIngress, ingressPolicy } from '../ops/platform-hosting-v1/ingress.mjs'
import { CONTROL_RECEIPT_SCHEMA, controlReceiptScope } from '../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs'
import { permanentPurchaseDigest } from '../ops/platform-hosting-deploy-v1/permanent-purchase.mjs'
import { OWNER_TAG, platformStripePins, readPermanentTarget, TARGET_SCHEMA } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { renderPermanentFirstOpenIamCandidate } from '../ops/aws-sandbox/first-open-web-iam-candidate.mjs'
import { planFirstOpenRds0014 } from '../scripts/apply-reviewed-first-open-rds-0014.ts'
import { readFirstOpenEnvironment } from '../ops/platform-hosting-v1/first-open-environment.ts'
import { sha256Hex } from '../lib/deployments/execution/hash.ts'
import { validateConfigurationSchema } from '../lib/templates/validation.ts'
import { createOfflineTransport, gatewayPolicy, modelControlBaselineTables } from './fixtures/platform-portable-aws.mjs'
import { newMockState } from './fixtures/platform-foundation-prepare-aws.mjs'
import { pg16ReleaseConstraints } from './fixtures/pg16-release-directory.mjs'
import { withPortableTenantRelease } from './fixtures/platform-portable-tenant-release.mjs'
import { nativeControlTemplate } from './fixtures/separated-first-open-http.mjs'
import { verifyPermanentTenantRelease } from '../ops/platform-hosting-deploy-v1/permanent-release-catalog.mjs'
import { firstOpenRdsControlGrantPlan, writerLifecycleClaimRead } from '../ops/aws-sandbox/first-open-rds-control-grants.mjs'
import { createEcsFirstOpenControlPorts } from '../lib/deployments/execution/ecs-first-open-runtime.ts'
import { CLAIM_FIRST_ONBOARDING } from '../lib/deployments/first-onboarding.ts'
import { cycleFixture } from './instance-release-cycle-fixture.ts'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/platform-portable-aws.mjs', import.meta.url))
const prepareAdapter = fileURLToPath(new URL('./fixtures/platform-foundation-prepare-aws.mjs', import.meta.url))
const repo = 'ops/platform-hosting-deploy-v1/'
const imageDigest = 'sha256:' + 'a'.repeat(64)
const tenantImageDigest = (await cycleFixture()).planningInput.release.image.manifestDigest
const snapshotId = (number = 1) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const record = { workspaceId: 'wsp_portability', orderId: 'ord_portability', orderStatus: 'draft', paymentRecordId: 'pay_portability',
  paymentStatus: 'pending', amount: 100, currency: 'CAD' }

function material({ sandbox = false, shared, prefix = 'alpine', number: serial = 1 } = {}) {
  const account = sandbox ? '402010193138' : '123456789012'
  const region = sandbox ? 'ca-central-1' : 'eu-west-1'
  const zoneName = sandbox ? 'sandbox.techlong.cloud' : 'example.net'
  const zones = sandbox ? [region + 'a', region + 'b'] : [region + 'b', region + 'c']
  const subnets = (x, y) => zones.map((availabilityZone, i) => ({ availabilityZone, cidrBlock: `10.12.${i ? y : x}.0/24` }))
  const kmsKeyArn = `arn:aws:kms:${region}:${account}:key/${snapshotId(3)}`
  const pin = (name, number) => ({ arn: `arn:aws:secretsmanager:${region}:${account}:secret:${prefix}/${name}-abcde1`,
    versionId: snapshotId(number), jsonKey: name === 'rds-ca' ? 'pem' : 'database_url', ...(name === 'web' && { kmsKeyArn }) })
  const principalArn = `arn:aws:iam::${account}:user/${prefix}-deploy`
  const names = sandbox ? { platform: 'techlong-sandbox-platform-hosting-v1', cell: 'techlong-sandbox-cell-sandbox-1',
    cluster: 'techlong-platform-web', cellCluster: 'cell-sandbox-1', service: 'techlong-sandbox-platform-web',
    taskFamily: 'techlong-sandbox-platform-web-v1', alb: 'techlong-sandbox-shared-v1', coordination: 'techlong-platform-operation-coordination',
    mediaBucket: 'techlong-sandbox-tenant-files-402010193138-ca-central-1', mediaOrigin: 'techlong-sandbox-shared-tenant-media',
    mediaViewer: 'techlong-sandbox-shared-tenant-products', exports: 'TechlongSandboxPlatformFirstOpenSharedV1-' } : undefined
  const identifier = sandbox ? 'techlong-sandbox-control-pg16' : `${prefix}-control-pg16`
  const repository = sandbox ? 'techlong-sandbox-platform-web' : `${prefix}/web`
  return { schema: TARGET_SCHEMA, mode: 'install', prefix: sandbox ? 'techlong-sandbox' : prefix,
    environment: sandbox ? 'aws-sandbox' : prefix, account, region, principalArn, names, repository,
    coordinationTableId: snapshotId(2), roles: {
      platform: `arn:aws:iam::${account}:role/${prefix}-PlatformCfn`, cell: `arn:aws:iam::${account}:role/${prefix}-CellCfn`,
      webExecution: `arn:aws:iam::${account}:role/${prefix}-WebPull`,
    }, edge: { zoneName, domain: sandbox ? 'console.' + zoneName : `console.${prefix}.${zoneName}`, tenantDomain: `tenants.${prefix}.${zoneName}`,
      hostedZoneId: sandbox ? 'ZSANDBOX12' : 'ZPORTABLE12', certificateArn: `arn:aws:acm:${region}:${account}:certificate/${snapshotId(5)}` },
    network: { vpcId: sandbox ? 'vpc-011dab69fff93972b' : 'vpc-12345678', internetGatewayId: 'igw-12345678', vpcCidr: '10.12.0.0/16',
      zones, publicSubnets: subnets(serial * 10, serial * 10 + 1), databaseSubnets: subnets(serial * 10 + 2, serial * 10 + 3),
      ...(shared && { applicationRouteTableId: 'rtb-11111111', gatewayEndpoints: Object.fromEntries([['s3', 'vpce-11111111'],
        ['dynamodb', 'vpce-22222222']].map(([key, id]) => [key, { id, policySha256: hash(gatewayPolicy) }])) }) },
    rds: { identifier, kmsKeyArn, ca: { sha256: 'c'.repeat(64), pin: pin('rds-ca', 3) } },
    release: { image: `${account}.dkr.ecr.${region}.amazonaws.com/${repository}@${imageDigest}`, sourceCommit: 'd'.repeat(40) },
    control: { host: `${identifier}.abcdef.${region}.rds.amazonaws.com`, database: 'techlong_control',
      logins: { web: { ...pin('web', 1), role: 'techlong_platform_web_acceptance_v1' },
        stripe: { ...pin('stripe', 2), role: 'techlong_sandbox_first_purchase_webhook' } } },
  }
}

function model(raw, index) {
  const { scope, names } = readPermanentTarget(raw)
  const stackIds = Object.fromEntries(['platform', 'cell'].map((side, i) => [side,
    `arn:aws:cloudformation:${scope.region}:${scope.account}:stack/${names[side]}/${snapshotId(index * 10 + i)}`]))
  const id = (label, kind) => kind + '-' + hash([names.platform, label]).slice(0, 8)
  const physical = Object.fromEntries(['Application', 'Rds'].flatMap(group => ['A', 'B'].flatMap(letter => [
    [`FirstOpenShared${group}Subnet${letter}`, id(group + letter, 'subnet')],
    [`FirstOpenShared${group}SubnetRoute${letter}`, id(group + letter, 'rtbassoc')],
  ])))
  const additional = { FirstOpenSharedApplicationRouteTable: 'rtb', FirstOpenSharedRdsRouteTable: 'rtb',
    FirstOpenSharedAlbSecurityGroup: 'sg', FirstOpenPlatformWebSecurityGroup: 'sg', FirstOpenSharedTenantSecurityGroup: 'sg',
    FirstOpenPostgresSecurityGroup: 'sg', FirstOpenSharedS3Gateway: 'vpce', FirstOpenSharedDynamoDbGateway: 'vpce' }
  for (const [logical, kind] of Object.entries(additional)) physical[logical] = id(logical, kind)
  for (const logical of ['FirstOpenSharedAlbToTenantApi', 'FirstOpenSharedAlbToWeb', 'FirstOpenSharedTenantApiToRds',
    'FirstOpenSharedWebToRds', 'FirstOpenPostgresIngressTenantApi', 'FirstOpenPostgresIngressWeb']) physical[logical] = id(logical, 'sgr')
  Object.assign(physical, { FirstOpenPostgresSubnetGroup: `${raw.prefix}-db-subnet`, FirstOpenPostgresParameters: `${raw.prefix}-db-params`,
    FirstOpenSharedTenantMediaDistribution: 'E' + hash(names.platform).slice(0, 10).toUpperCase(),
    FirstOpenSharedTenantMediaOrigin: 'O' + hash(names.platform).slice(0, 10).toUpperCase() })
  return { stackIds, physical, stacks: {}, host: raw.control?.host ?? `${raw.rds.identifier}.abcdef.${raw.region}.rds.amazonaws.com`, dbi: 'db-' + hash(raw.prefix).slice(0, 20).toUpperCase(),
    dbPresent: false, datasets: [record.orderId], databases: ['tenant_alpha_db'] }
}

async function scene(t) {
  const dir = await mkdtemp(join(tmpdir(), 'platform-portability-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const statePath = join(dir, 'mock-provider.json')
  const names = { sandbox: material({ sandbox: true }), second: material({ shared: true }),
    neighbor: material({ shared: true, prefix: 'neighbor', number: 2 }) }
  const shared = { records: [{ Name: names.neighbor.edge.domain + '.', Type: 'A', TTL: 60, ResourceRecords: [{ Value: '192.0.2.40' }] }],
    routeTable: 'rtb-11111111', association: { RouteTableAssociationId: 'rtbassoc-11111111', SubnetId: 'subnet-11111111', Main: false,
      AssociationState: { State: 'associated' } }, bucket: 'another-environments-bucket', objects: ['tenants/neighbor/file'] }
  const targets = Object.fromEntries(Object.entries(names).map(([key, raw], index) => [key, model(raw, index + 1)]))
  const byName = Environment => readPermanentTarget(names[Environment]).names.platform
  targets.neighbor.dbPresent = true
  targets.neighbor.stacks.platform = { template: { Resources: {}, Outputs: {} }, status: 'CREATE_COMPLETE' }
  const initial = { environments: Object.fromEntries(Object.entries(targets).map(([key, value]) => [byName(key), value])),
    calls: [], webReads: [], databaseReads: 0, shared, locks: {}, unexpected: [] }
  const save = state => writeFile(statePath, JSON.stringify(state))
  await save(initial)
  const read = async () => JSON.parse(await readFile(statePath, 'utf8'))
  async function run(file, args, expected = 0) {
    try {
      const { stdout } = await exec(process.execPath, ['--experimental-strip-types', repo + file, ...args], {
        cwd: root, env: { ...process.env, TECHLONG_PORTABILITY_TEST_STATE: statePath }, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      })
      assert.equal(expected, 0, stdout)
      return JSON.parse(stdout)
    } catch (error) {
      if (error.code !== expected) {
        const result = JSON.parse(error.stdout?.trim() || error.stderr?.trim() || 'null')
        const facts = result?.manifest?.details ?? result
        throw new Error(`${file} ${args[0]} exited ${error.code} instead of ${expected}\n${JSON.stringify({
          code: facts?.code, outcome: facts?.outcome, blockers: facts?.blockers, remaining: facts?.remaining?.map(row =>
            ({ id: row.id, status: row.status, observation: row.observation, attempt: row.attempt })), unexpected: (await read()).unexpected,
        })}`)
      }
      return JSON.parse(error.stdout?.trim() || error.stderr)
    }
  }
  let count = 0
  const npm = process.env.npm_execpath ?? (process.platform === 'win32' ?
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null)
  const runNpm = async (folder, script, ...args) => JSON.parse((await exec(npm ? process.execPath : 'npm',
    [...(npm ? [npm] : []), 'run', '--silent', script, '--', folder, ...args], { cwd: root, windowsHide: true })).stdout)
  const prepareMaterials = async (raw, { newNetwork = false } = {}) => {
    const folder = join(dir, 'prepared-materials ' + ++count)
    await mkdir(folder)
    const target = structuredClone(raw)
    Object.assign(target.edge, { hostedZoneId: null, certificateArn: null })
    target.rds.ca.sha256 = null
    Object.assign(target.rds.ca.pin, { arn: null, versionId: null })
    if (newNetwork) delete target.network
    await writeFile(join(folder, 'target.json'), JSON.stringify(target))
    await writeFile(join(folder, 'provider-state.json'), JSON.stringify(newMockState({ missingBase: ['webExecutionRole'] })))
    const plan = await runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter)
    assert.deepEqual(plan.issues, [])
    assert.deepEqual(Object.keys(plan.resources).sort(), ['certificate', 'hostedZone', 'internetGateway', 'rdsCa', 'vpc'])
    const prepared = await runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, '--apply', '--approve', plan.approval)
    assert.equal(prepared.outcome, 'FOUNDATION_PREPARE_READY')
    const built = await runNpm(folder, 'foundation:config')
    assert.equal(built.outcome, 'FOUNDATION_CONFIG_READY')
    const config = JSON.parse(await readFile(built.output, 'utf8'))
    assert.deepEqual(config.foundationPreparation.resources, prepared.resources)
    const provider = JSON.parse(await readFile(join(folder, 'provider-state.json'), 'utf8'))
    const deployment = await read()
    const environment = deployment.environments[readPermanentTarget(config.target).names.platform]
    environment.foundationBase = { roles: provider.baseRoles, policies: provider.basePolicies, boundaries: provider.boundaries,
      repository: provider.repository, repositoryTags: provider.repositoryTags, coordinationTags: provider.coordinationTags, keyTags: provider.keyTags,
      keyAlias: provider.keyAlias, caTags: provider.secret?.tags }
    if (newNetwork) {
      environment.foundationNetwork = {
        vpc: provider.vpcs.find(row => row.VpcId === config.target.network.vpcId),
        gateway: provider.internetGateways.find(row => row.InternetGatewayId === config.target.network.internetGatewayId),
        dns: provider.vpcDns[config.target.network.vpcId],
      }
    }
    await save(deployment)
    return { file: built.output, target: config.target, receipt: config.foundationPreparation }
  }
  const bootstrapMaterials = async () => {
    const folder = join(dir, 'four-input-materials')
    const plan = await runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, '--region', 'eu-west-1',
      '--domain', 'console.bootstrap.example.net', '--tenant-domain', 'bootstrap.example.net')
    assert.deepEqual(plan.issues, [])
    const ready = await runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, '--apply', '--approve', plan.approval)
    assert.equal(ready.outcome, 'FOUNDATION_PREPARE_READY')
    const built = await runNpm(folder, 'foundation:config')
    const config = JSON.parse(await readFile(built.output, 'utf8'))
    const provider = JSON.parse(await readFile(join(folder, 'provider-state.json'), 'utf8'))
    const state = await read()
    const environment = model(config.target, 9)
    environment.foundationBase = { roles: provider.baseRoles, policies: provider.basePolicies, boundaries: provider.boundaries,
      repository: provider.repository, repositoryTags: provider.repositoryTags, coordinationTags: provider.coordinationTags, keyTags: provider.keyTags,
      keyAlias: provider.keyAlias, caTags: provider.secret?.tags }
    environment.preparedFoundation = { owner: config.foundationPreparation.owner, records: provider.records }
    environment.foundationNetwork = { vpc: provider.vpcs[0], gateway: provider.internetGateways[0], dns: provider.vpcDns[provider.vpcs[0].VpcId] }
    names.bootstrap = config.target
    targets.bootstrap = environment
    state.environments[byName('bootstrap')] = environment
    await save(state)
    return { file: built.output, target: config.target, receipt: config.foundationPreparation }
  }
  const continueMaterials = async (file, raw, receipt) => {
    const folder = dirname(file)
    const output = join(folder, receipt ? 'web-stage.json' : 'control-stage.json')
    await writeFile(join(folder, 'target.json'), JSON.stringify(raw))
    if (receipt) await writeFile(join(folder, 'control-readiness.json'), JSON.stringify(receipt))
    const built = await runNpm(folder, 'foundation:config', '--out', output)
    assert.equal(built.outcome, 'FOUNDATION_CONFIG_READY')
    assert.equal(built.output, output)
    const configuration = JSON.parse(await readFile(output, 'utf8'))
    assert.ok(configuration.foundationPreparation, 'reuse the original prepared material receipt')
    return output
  }
  const materials = async (raw, receipt, expected = 0, foundationPreparation) => {
    const folder = join(dir, 'materials ' + ++count)
    await mkdir(folder)
    await writeFile(join(folder, 'target.json'), JSON.stringify(raw))
    if (receipt) await writeFile(join(folder, 'control-readiness.json'), JSON.stringify(receipt))
    if (foundationPreparation) await writeFile(join(folder, 'foundation-prepare.receipt.json'), JSON.stringify(foundationPreparation))
    const response = await run('build-permanent-foundation-config.mjs', [folder], expected)
    if (expected) return response
    assert.equal(response.awsRequests, 0)
    assert.equal(response.output, join(folder, 'deploy.json'))
    return response.output
  }
  const plan = (entry, config, expected = 0) => {
    const out = join(dir, 'plan-' + ++count + '.json')
    const [file, ...prefix] = [entry].flat()
    return run(file, [...prefix, 'plan', '--config', config, '--offline-adapter', adapter, '--out', out], expected).then(result => ({ ...result, out }))
  }
  const apply = (entry, config, approved, expected = 0) => {
    const [file, ...prefix] = [entry].flat()
    return run(file, [...prefix, 'apply', '--config', config, '--offline-adapter', adapter,
      '--plan', approved.out, '--approve', approved.sha256, '--evidence', join(dir, 'evidence')], expected)
  }
  const fault = async (key, fault) => {
    const state = await read()
    state.environments[byName(key)].fault = fault
    await save(state)
  }
  return { names, targets, byName, initial, read, save, materials, prepareMaterials, bootstrapMaterials, continueMaterials, plan, apply, fault, statePath }
}

async function syntheticReceipt(raw, state) {
  const { scope, rds } = readPermanentTarget(raw)
  const migrationBinding = { host: state.host, databaseOid: '16414', migratorRoleOid: '17734', approvedUntil: '2026-12-31T12:00:00.000Z' }
  const { plan, planSha256 } = await planFirstOpenRds0014(migrationBinding, { region: scope.region, instanceId: rds.identifier, caSha256: rds.ca.sha256 })
  return { schema: CONTROL_RECEIPT_SCHEMA, scope: controlReceiptScope(scope), stackId: state.stackIds.platform, database: 'techlong_control',
    instance: { identifier: rds.identifier, resourceId: state.dbi, host: state.host, port: 5432, engineVersion: '16.14' },
    logins: raw.control.logins, migrationBinding, migration: { outcome: 'applied', planSha256, migration: [plan.migration.filename, plan.migration.checksum] },
    evidence: { databaseSwitchSha256: hash('synthetic control cutover'), migration0014ReadbackSha256: hash('synthetic ledger readback'),
      secretBindingsSha256: hash(raw.control.logins) }, record }
}

const deploy = 'deploy.mjs', retire = 'delete-platform.mjs'
const writes = state => state.calls.filter(row => !/:(?:describe|get|head|list|simulate|batch-get)-/.test(row.operation))

async function installFoundation(io, key, prepare = false) {
  let raw = io.names[key], foundationConfig, foundationPreparation
  const stack = io.targets[key]
  if (prepare) {
    const prepared = await io.prepareMaterials(raw, { newNetwork: prepare === 'auto' })
    raw = prepared.target
    foundationConfig = prepared.file
    foundationPreparation = prepared.receipt
  } else foundationConfig = await io.materials(raw)
  const foundation = await io.plan(deploy, foundationConfig)
  assert.deepEqual(foundation.manifest.details.foundation.stacks.map(row => row.action), ['create', 'create'])
  assert.equal(foundation.manifest.details.environment, null)
  const parked = await io.apply(deploy, foundationConfig, foundation, 2)
  assert.equal(parked.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED', JSON.stringify(parked))
  assert.equal(parked.environment.stackId, stack.stackIds.platform)
  assert.equal(parked.environment.cellStackId, stack.stackIds.cell)
  assert.equal(parked.environment.rds.host, stack.host)
  const normal = { ...raw, mode: 'update', stackIds: { platform: parked.environment.stackId, cell: parked.environment.cellStackId } }
  return { normal, foundation, foundationConfig, foundationPreparation }
}

async function install(io, key, prepare = false) {
  const raw = io.names[key]
  const { normal, foundation, foundationPreparation } = await installFoundation(io, key, prepare)
  const receipt = await syntheticReceipt(normal, io.targets[key])
  const webConfig = await io.materials(normal, receipt, 0, foundationPreparation)
  const web = await io.plan(deploy, webConfig)
  assert.equal(web.manifest.details.foundation.action, 'noop')
  assert.equal(web.manifest.details.web.roleArn, normal.roles.platform ?? null)
  assert.deepEqual(Object.keys(web.manifest.details.web.changes).sort(), ['FirstOpenSharedWebDns', 'Service', 'TaskDefinition'])
  const published = await io.apply(deploy, webConfig, web)
  assert.equal(published.outcome, 'DEPLOYED')
  assert.equal(published.url, 'https://' + raw.edge.domain)
  assert.equal(published.imageDigest, imageDigest)
  assert.ok(published.runtime.targetHealthy && published.website.controlRecord)
  return { normal, receipt, config: webConfig, foundation, foundationPreparation, web, published }
}

function openingTarget(raw, enabled = false) {
  const normal = structuredClone(raw)
  const { account, region, prefix } = normal
  delete normal.control.host
  const role = name => `arn:aws:iam::${account}:role/${prefix}-${name}`
  const pin = (name, serial, jsonKey) => ({
    arn: `arn:aws:secretsmanager:${region}:${account}:secret:${prefix}/${name}-abcde1`, versionId: snapshotId(serial),
    ...(jsonKey && { jsonKey }),
  })
  normal.firstOpen = {
    webRoleArn: role('WebTask'), provisionerRoleArn: role('Provision'), cloudFormationRoleArn: role('TenantStack'),
    tenantExecutionRoleArn: role('TenantPull'), cleanupCallerArn: role('TenantCleanup'),
    tenantImage: `${account}.dkr.ecr.${region}.amazonaws.com/${prefix}/tenant@${tenantImageDigest}`,
    ownershipTableArn: `arn:aws:dynamodb:${region}:${account}:table/${prefix}-tenant-authority`,
    baselineBucket: `${prefix}-baseline-${account}`, controlPublicKey: pin('public-key', 90, 'pem'),
    stripePublishableKey: 'pk_test_012345678901234567890123',
    stripe: { secretKey: pin('stripe-credentials', 93, 'secret_key'), webhookSecret: pin('stripe-credentials', 93, 'webhook_secret') },
  }
  normal.control.logins.writer = { ...pin('writer', 91, 'database_url'), role: 'techlong_saas_first_open_writer' }
  normal.control.logins.reader = { ...pin('reader', 92, 'database_url'), role: 'techlong_saas_first_open_reader' }
  if (enabled) {
    normal.firstOpen.enabled = true
    normal.firstOpen.installation = {
      baselineVersions: { archive: 'archive-version', manifest: 'manifest-version' },
      control: { credentials: { ...pin('control-signer', 94), signingPublicKeySha256: 'd'.repeat(64), subject: 'techlong-platform' },
        configurationSchemaSha256: 'f'.repeat(64) },
      bootstrapLogin: { ...pin('bootstrap-login', 95), purpose: 'rds-bootstrap-login', databaseRole: 'first_open_bootstrap' },
      bootstrapSeed: { ...pin('bootstrap-seed', 96), purpose: 'tenant-role-seed' },
      tenantPayment: { mode: 'test', pin: pin('tenant-test-payment', 97) },
      mediaRoleBoundaryArn: `arn:aws:iam::${account}:policy/${prefix}-MediaBoundary`,
      tenantExecutionRoleBoundaryArn: `arn:aws:iam::${account}:policy/${prefix}-ExecutionBoundary`,
      cleanup: { failedResourceRetentionSeconds: 86400 },
    }
  }
  return normal
}

async function installSimulatedOpeningIam(io, key, normal, environment) {
  const target = readPermanentTarget(normal)
  const iam = renderPermanentFirstOpenIamCandidate({ environment, installation: target.firstOpen.installation, roles: target.roles,
    webExecutionSecrets: [target.rds.ca.pin, ...Object.values(normal.control.logins), ...platformStripePins(target)] })
  const state = await io.read()
  state.environments[io.byName(key)].openingIam = [iam.sharedWebTask, iam.tenantCloudFormation]
  await io.save(state)
}

test('1 Sandbox settings regress through the same CLI and retain expected names', async t => {
  const io = await scene(t)
  const output = await install(io, 'sandbox')
  const resources = output.foundation.manifest.details.foundation.stacks[0].target.Resources
  assert.equal(resources.FirstOpenSharedAlb.Properties.Name, 'techlong-sandbox-shared-v1')
  assert.equal(resources.FirstOpenPostgresDatabase.Properties.DBInstanceIdentifier, 'techlong-sandbox-control-pg16')
  assert.equal(resources.FirstOpenSharedS3Gateway.Properties.ServiceName, 'com.amazonaws.ca-central-1.s3')
  const task = output.web.manifest.details.web.target.Resources.TaskDefinition.Properties
  assert.deepEqual([task.Cpu, task.Memory], ['512', '1024'])
  assert.equal(output.web.manifest.details.web.image, io.names.sandbox.release.image)
  assert.deepEqual((await io.read()).unexpected, [])
})

test('four-input bootstrap reaches deploy plan before any image is published', async t => {
  const io = await scene(t)
  const prepared = await io.bootstrapMaterials()
  const plan = await io.plan(deploy, prepared.file)
  assert.equal(plan.manifest.details.blocked, undefined)
  assert.deepEqual(plan.manifest.details.foundation.stacks.map(row => row.action), ['create', 'create'])
  assert.ok(plan.manifest.details.foundation.stacks.every(row => row.roleArn === null))
  assert.equal(prepared.target.rds.kmsMode, 'aws-managed-default')
  assert.equal(prepared.target.rds.kmsKeyArn, null)
  const dbProperties = plan.manifest.details.foundation.stacks[0].target.Resources.FirstOpenPostgresDatabase.Properties
  assert.equal(dbProperties.StorageEncrypted, true)
  assert.equal(Object.hasOwn(dbProperties, 'KmsKeyId'), false)
  assert.equal(plan.manifest.details.web, null)
  assert.ok(!prepared.target.release)
  assert.deepEqual(writes(await io.read()), [])
  const changed = await io.read()
  changed.environments[io.byName('bootstrap')].foundationBase.roles[prepared.target.roles.webExecution.split('/').at(-1)].RoleId = 'AROAFOREIGNPHYSICAL0001'
  await io.save(changed)
  const blocked = await io.plan(deploy, prepared.file, 2)
  assert.ok(blocked.manifest.details.blockers.some(row => row.code === 'PREPARED_ROLE_PHYSICAL_ID_CHANGED'))
})

test('four-input prepared resources enter the formal deletion preview with retention and dependencies', async t => {
  const io = await scene(t)
  const prepared = await io.bootstrapMaterials()
  const plan = await io.plan(deploy, prepared.file)
  const parked = await io.apply(deploy, prepared.file, plan, 2)
  assert.equal(parked.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED')
  assert.match(parked.environment.rdsEncryptionKeyArn, /^arn:aws:kms:eu-west-1:123456789012:key\//)
  const state = io.targets.bootstrap
  const normal = { ...prepared.target, mode: 'update', stackIds: state.stackIds }
  const deletion = { freeze: {
    routes: [{ ruleArn: parked.environment.bindings.FirstOpenSharedWebListenerRule.physicalId }], services: [],
    controlDatabase: { identifier: normal.rds.identifier, resourceId: state.dbi, host: state.host,
      database: 'techlong_control', readRole: 'techlong_retirement_reader' } },
  databases: [{ dbiResourceId: state.dbi, instanceIdentifier: normal.rds.identifier, host: state.host,
    evidenceSha256: hash('synthetic database catalog'), databases: [{ name: 'techlong_control', owner: 'platform' }, { name: 'tenant_alpha_db', owner: 'tenant' }],
    snapshotDisposition: 'delete', deleteAutomatedBackups: true }] }
  const config = await io.materials({ ...normal, deletion }, undefined, 0, prepared.receipt)
  const before = await io.read()
  const preview = await io.plan(retire, config)
  const bases = preview.manifest.details.coverage.preparedBase
  assert.ok(!bases.some(row => row.kind === 'kms-key' || row.kind === 'kms-alias'))
  assert.equal(bases.find(row => row.kind === 'ecr-repository').action, 'delete')
  assert.ok(bases.filter(row => row.kind !== 'ecr-repository').every(row => row.action === 'retain'))
  assert.deepEqual(writes(await io.read()), writes(before))
  const result = await io.apply(retire, config, preview)
  assert.equal(result.outcome, 'DELETION_VERIFIED')
  const after = await io.read()
  assert.deepEqual(after.environments[io.byName('neighbor')], before.environments[io.byName('neighbor')])
  assert.deepEqual(after.shared, before.shared)
  assert.equal(after.environments[io.byName('bootstrap')].foundationBase.repositoryDeleted, true)
  assert.equal(after.environments[io.byName('bootstrap')].nativeKmsCreated, true)
})

test('the approved native RDS installation resumes after the default key appears and execution acknowledgement is lost', async t => {
  const io = await scene(t)
  const prepared = await io.bootstrapMaterials()
  const original = await io.plan(deploy, prepared.file)
  await io.fault('bootstrap', 'install-lost-execute-ack')
  const interrupted = await io.apply(deploy, prepared.file, original, 2)
  assert.equal(interrupted.outcome, 'RESULT_UNCONFIRMED')
  await io.fault('bootstrap', undefined)
  const resumed = await io.apply(deploy, prepared.file, original, 2)
  assert.equal(resumed.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED', JSON.stringify(resumed))
  assert.match(resumed.environment.rdsEncryptionKeyArn, /^arn:aws:kms:eu-west-1:123456789012:key\//)
  const cloud = await io.read()
  const creates = cloud.calls.filter(row => row.operation === 'cloudformation:create-change-set')
  assert.equal(creates.length, 2)
  assert.ok(creates.every(row => !Object.hasOwn(row.input, 'RoleARN')))
  assert.equal(cloud.calls.filter(row => row.operation === 'cloudformation:execute-change-set').length, 2)
})

test('automatically planned network passes the deploy plan with an unchanged main route table', async t => {
  const io = await scene(t)
  const { file, target } = await io.prepareMaterials(io.names.second, { newNetwork: true })
  const provider = await io.read()
  const prepared = provider.environments[io.byName('second')].foundationNetwork
  const secondary = '172.30.0.0/16'
  assert.notEqual(target.network.vpcCidr, secondary)
  prepared.vpc.CidrBlockAssociationSet.push({ CidrBlock: secondary, CidrBlockState: { State: 'associated' } })
  prepared.externalSubnet = { SubnetId: 'subnet-99889988', VpcId: target.network.vpcId, OwnerId: target.account,
    AvailabilityZone: target.network.zones[0], CidrBlock: '172.30.0.0/24' }
  await io.save(provider)
  const { manifest } = await io.plan(deploy, file)
  const [platform, cell] = manifest.details.foundation.stacks
  const cloud = await io.read()
  assert.deepEqual([platform.action, cell.action], ['create', 'create'])
  const resources = platform.target.Resources
  assert.equal(resources.FirstOpenSharedApplicationRouteTable.Properties.VpcId, target.network.vpcId)
  assert.equal(resources.FirstOpenSharedApplicationInternetRoute.Properties.GatewayId, target.network.internetGatewayId)
  for (const [name, subnets] of [['Application', target.network.publicSubnets], ['Rds', target.network.databaseSubnets]]) {
    for (const [index, zone] of target.network.zones.entries()) {
      const subnet = resources[`FirstOpenShared${name}Subnet${index === 0 ? 'A' : 'B'}`]
      assert.equal(subnet.Properties.AvailabilityZone, zone)
      assert.equal(subnet.Properties.CidrBlock, subnets.find(entry => entry.availabilityZone === zone).cidrBlock)
    }
  }
  const endpoints = Object.values(resources).filter(resource => resource.Type === 'AWS::EC2::VPCEndpoint')
  assert.equal(endpoints.length, 2)
  for (const endpoint of endpoints) assert.deepEqual(endpoint.Properties.RouteTableIds, [{ Ref: 'FirstOpenSharedApplicationRouteTable' }])
  assert.deepEqual(writes(cloud), [])
  assert.deepEqual(cloud.environments[io.byName('second')].foundationNetwork.externalSubnet, prepared.externalSubnet)
  assert.deepEqual(cloud.unexpected, [])
})

test('2 second account prepares missing pins, creates both stacks and publishes the same image digest at its origin', async t => {
  const io = await scene(t)
  const output = await install(io, 'second', true)
  const [platform, cell] = output.foundation.manifest.details.foundation.stacks
  const { Resources, Outputs } = platform.target
  assert.equal(platform.name, 'alpine-platform')
  assert.equal(cell.name, 'alpine-cell')
  assert.ok(platform.tags.some(tag => tag.Key === OWNER_TAG))
  assert.equal(Outputs.FirstOpenSharedVpcId.Export.Name, 'alpine-shared-v1-FirstOpenSharedVpcId')
  assert.equal(cell.target.Outputs.VpcId.Value['Fn::ImportValue'], Outputs.FirstOpenSharedVpcId.Export.Name)
  assert.equal(Resources.FirstOpenSharedAlb.Properties.Name, 'alpine-alb')
  assert.deepEqual(Object.values(Resources).filter(resource => resource.Type === 'AWS::ElasticLoadBalancingV2::Listener')
    .map(resource => resource.Properties.Port), [443])
  assert.ok(!Object.values(Resources).some(resource => resource.Type === 'AWS::ElasticLoadBalancingV2::TrustStore'))
  assert.equal(cell.target.Outputs.ControlListenerArn, undefined)
  assert.equal(cell.target.Outputs.ControlPort.Value, '9443')
  assert.equal(Resources.FirstOpenSharedApplicationSubnetA.Properties.AvailabilityZone, 'eu-west-1b')
  assert.equal(Resources.FirstOpenSharedRdsSubnetB.Properties.AvailabilityZone, 'eu-west-1c')
  assert.equal(Resources.FirstOpenPostgresDatabase.Properties.DBInstanceIdentifier, 'alpine-control-pg16')
  assert.equal(Resources.FirstOpenPostgresDatabase.Properties.PubliclyAccessible, false)
  assert.equal(Resources.FirstOpenSharedApplicationRouteTable, undefined)
  assert.equal(Outputs.FirstOpenSharedS3GatewayId.Value, 'vpce-11111111')
  const { target, image } = output.web.manifest.details.web
  const task = target.Resources.TaskDefinition.Properties
  assert.equal(task.ExecutionRoleArn, io.names.second.roles.webExecution)
  assert.equal(image.split('@')[1], io.names.sandbox.release.image.split('@')[1])
  assert.deepEqual(task.ContainerDefinitions[0].Command, ['node', 'ops/platform-hosting-v1/start.mjs'])
  assert.ok(task.ContainerDefinitions[0].Secrets.every(pin => pin.ValueFrom.startsWith('arn:aws:secretsmanager:eu-west-1:123456789012:')))
  const env = Object.fromEntries(task.ContainerDefinitions[0].Environment.map(({ Name, Value }) => [Name, Value]))
  assert.ok(!Object.keys(env).some(key => /AWS_(ACCESS|SECRET_ACCESS|SESSION_TOKEN|PROFILE)/.test(key)))
  assert.ok(!task.TaskRoleArn)
  assert.ok(!platform.roleArn && !cell.roleArn)
  const policy = ingressPolicy(env, { host: '0.0.0.0', port: 3000 })
  for (const [host, expected] of [[io.names.second.edge.domain, 0], [io.names.sandbox.edge.domain, 421]]) {
    const headers = { host, 'x-forwarded-proto': 'https', 'x-forwarded-port': '443' }
    assert.equal(checkIngress({ rawHeaders: Object.entries(headers).flat(), headers, url: '/login', method: 'GET' }, policy), expected)
  }
  const state = await io.read()
  const webPolicy = state.environments[io.byName('second')].foundationBase.policies[task.ExecutionRoleArn.split('/').at(-1)].TechlongPlatformFoundation
  for (const pin of task.ContainerDefinitions[0].Secrets) {
    const parts = pin.ValueFrom.split(':')
    const arn = parts.slice(0, 7).join(':'), version = parts[9]
    assert.ok(webPolicy.Statement.some(row => row.Action === 'secretsmanager:GetSecretValue' && row.Resource === arn &&
      row.Condition.StringEquals['secretsmanager:VersionId'] === version), pin.Name)
  }
  assert.ok(state.webReads.every(read => read.origin === 'https://' + io.names.second.edge.domain))
  assert.ok(state.calls.some(row => row.operation === 'iam:simulate-principal-policy' && row.input.PolicySourceArn === task.ExecutionRoleArn))
  assert.deepEqual(state.unexpected, [])
})

test('legacy management listener retirement removes Cell import first and blocks external consumers before writing', async t => {
  const io = await scene(t)
  const { config, normal } = await install(io, 'second')
  const old = await io.read()
  const previous = old.environments[io.byName('second')]
  const { platform, cell } = previous.stacks
  const output = 'FirstOpenSharedControlListenerArn'
  const logicalId = 'FirstOpenSharedControlListener'
  const exportName = readPermanentTarget(normal).names.exports + output
  const listener = structuredClone(platform.template.Resources.FirstOpenSharedHttpsListener)
  listener.Properties.Port = 8443
  listener.Properties.MutualAuthentication = { Mode: 'verify', TrustStoreArn:
    'arn:aws:elasticloadbalancing:eu-west-1:123456789012:truststore/historical/0123456789abcdef' }
  platform.template.Resources[logicalId] = listener
  platform.template.Outputs[output] = { Value: { Ref: logicalId }, Export: { Name: exportName } }
  for (const key of ['ControlListenerArn', output]) cell.template.Outputs[key] = { Value: { 'Fn::ImportValue': exportName } }
  for (const stack of [platform, cell]) delete stack.template.Outputs.FirstOpenSharedControlPort
  delete cell.template.Outputs.ControlPort
  delete cell.template.Outputs.PlatformWebSecurityGroupId
  await io.save(old)

  const approved = await io.plan(deploy, config)
  const [cellStep, platformStep] = approved.manifest.details.foundation.stacks
  assert.deepEqual([cellStep.side, platformStep.side], ['cell', 'platform'])
  assert.equal(cellStep.target.Outputs.ControlListenerArn, undefined)
  assert.equal(platformStep.changes[logicalId], 'Remove')
  assert.equal(platformStep.removal[logicalId].port, 8443)

  const drift = await io.read()
  drift.environments[io.byName('second')].foreignManagementImporter = 'external-cell'
  drift.environments[io.byName('second')].foreignManagementRule = platformStep.removal[logicalId].arn + '/foreign-rule'
  await io.save(drift)
  const denied = await io.plan(deploy, config, 2)
  assert.deepEqual(denied.manifest.details.blockers.map(item => item.code),
    ['MANAGEMENT_EXPORT_STILL_IMPORTED', 'MANAGEMENT_LISTENER_HAS_TENANT_RULES'])
  assert.equal((await io.apply(deploy, config, approved, 2)).code, 'APPROVED_PREREQUISITES_CHANGED')
  const clean = await io.read()
  assert.equal(writes(clean).length, writes(old).length)
  delete clean.environments[io.byName('second')].foreignManagementImporter
  delete clean.environments[io.byName('second')].foreignManagementRule
  const gate = clean.environments[io.byName('second')].stacks.platform.template.Resources.TaskDefinition.Properties
    .ContainerDefinitions[0].Environment.find(row => row.Name === 'TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED')
  gate.Value = 'true'
  await io.save(clean)
  const active = await io.plan(deploy, config, 2)
  assert.deepEqual(active.manifest.details.blockers.map(item => item.code), ['MANAGEMENT_LEGACY_OPENING_ENABLED'])
  gate.Value = 'false'
  await io.save(clean)

  const applied = await io.apply(deploy, config, approved, 2)
  assert.equal(applied.outcome, 'ENVIRONMENT_READY_NEW_WEB_PLAN_REQUIRED', JSON.stringify(applied))
  assert.equal(applied.environment.ingress.topology, 'shared-private-management-v1')
  assert.equal(applied.environment.ingress.controlPort, 9443)
  const after = await io.read()
  assert.equal(after.environments[io.byName('second')].stacks.platform.template.Resources[logicalId], undefined)
  assert.equal(after.environments[io.byName('second')].stacks.cell.template.Outputs[output], undefined)
  const updates = writes(after).slice(writes(clean).length).filter(row => row.operation === 'cloudformation:create-change-set')
  assert.deepEqual(updates.map(row => row.input.StackName), [normal.stackIds.cell, normal.stackIds.platform])
  const repeat = await io.plan(deploy, config)
  assert.equal((await io.apply(deploy, config, repeat)).outcome, 'ALREADY_READY')
})

test('3 exact update, same-version repeat, and failed Web publish preserve the RDS and tenant data', async t => {
  const io = await scene(t)
  const { normal, receipt, config } = await install(io, 'second')
  const repeat = await io.plan(deploy, config)
  assert.equal((await io.apply(deploy, config, repeat)).outcome, 'ALREADY_READY')
  const update = { ...normal, release: { image: normal.release.image.replace(/a{64}$/, 'b'.repeat(64)), sourceCommit: 'e'.repeat(40) } }
  const newConfig = await io.materials(update, receipt)
  const newWeb = await io.plan(deploy, newConfig)
  assert.equal(newWeb.manifest.details.web.before.stackId, normal.stackIds.platform)
  const result = await io.apply(deploy, newConfig, newWeb)
  assert.equal(result.imageDigest, 'sha256:' + 'b'.repeat(64))
  const broken = { ...update, release: { ...update.release, image: normal.release.image.replace(/a{64}$/, 'f'.repeat(64)) } }
  const brokenConfig = await io.materials(broken, receipt)
  const failPlan = await io.plan(deploy, brokenConfig)
  await io.fault('second', 'web-rollback')
  const failure = await io.apply(deploy, brokenConfig, failPlan, 2)
  assert.equal(failure.outcome, 'ROLLED_BACK', JSON.stringify(failure))
  assert.equal(failure.automaticCleanup, false)
  const state = await io.read()
  assert.equal(state.calls.filter(row => row.entry === 'delete').length, 0)
  assert.equal(writes(state).filter(row => /:delete-(?:stack|db-instance)$/.test(row.operation)).length, 0)
  assert.equal(state.environments[io.byName('second')].dbPresent, true)
  assert.deepEqual(state.environments[io.byName('second')].datasets, [record.orderId])
  assert.deepEqual(state.environments[io.byName('second')].databases, ['tenant_alpha_db'])
  assert.deepEqual(state.unexpected, [])
})

test('review 3 occupied install names refuse a different certificate and only the original approved install can resume', async t => {
  const io = await scene(t)
  const raw = io.names.second
  const config = await io.materials(raw)
  const original = await io.plan(deploy, config)
  const other = await io.plan(deploy, config)
  await io.fault('second', 'install-lost-create-ack')
  const interrupted = await io.apply(deploy, config, original, 2)
  assert.deepEqual([interrupted.outcome, interrupted.code, interrupted.writes, interrupted.hold],
    ['RESULT_UNCONFIRMED', 'OFFLINE_CHANGE_SET_ACK_LOST', 1, true])
  const attempted = writes(await io.read()).length
  const unknown = await io.apply(deploy, config, other, 2)
  assert.equal(unknown.code, 'PLATFORM_PERMANENT_INSTALL_CHANGE_SET_UNCONFIRMED')
  assert.equal(writes(await io.read()).length - attempted, 0)

  await io.fault('second', undefined)
  const resumed = await io.apply(deploy, config, original, 2)
  assert.equal(resumed.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED', JSON.stringify(resumed))
  assert.equal(resumed.writes, 3)
  const state = await io.read()
  const cloudWrites = writes(state).filter(row => row.operation.startsWith('cloudformation:'))
  assert.deepEqual(cloudWrites.map(row => row.operation), [
    'cloudformation:create-change-set', 'cloudformation:execute-change-set',
    'cloudformation:create-change-set', 'cloudformation:execute-change-set',
  ])
  assert.equal((await io.apply(deploy, config, original, 2)).writes, 0)

  const otherCertificate = structuredClone(raw)
  otherCertificate.edge.certificateArn = raw.edge.certificateArn.replace(/[^/]+$/, snapshotId(77))
  const occupied = await io.materials(otherCertificate)
  const before = writes(await io.read()).length
  const refused = (await io.plan(deploy, occupied, 2)).manifest.details
  assert.equal(refused.foundation, undefined)
  assert.deepEqual(refused.blockers.map(row => [row.id, row.code, row.stackId]), Object.entries(io.targets.second.stackIds)
    .map(([side, id]) => [side, 'INSTALL_STACK_NAME_OCCUPIED', id]))
  assert.equal(writes(await io.read()).length - before, 0)
  t.diagnostic(JSON.stringify({ occupiedInstall: refused.blockers, previewWrites: 0, otherApprovalWrites: 0,
    interrupted: interrupted.outcome, resumed: resumed.outcome, resumeCloudFormationWrites: resumed.writes, replayCloudFormationWrites: 0 }))
})

test('4 foreign identities, physical IDs, hostname, image, Secret and control receipt stop before writes', async t => {
  const io = await scene(t)
  const { normal, receipt, config } = await install(io, 'second')
  const before = writes(await io.read()).length
  const approved = await io.plan(deploy, config)
  await io.fault('second', 'identity')
  assert.equal((await io.apply(deploy, config, approved, 2)).code, 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  await io.fault('second', 'wrong-stack')
  assert.equal((await io.apply(deploy, config, approved, 2)).code, 'PLATFORM_PERMANENT_STACK_OWNER_OR_ID_PLATFORM')
  await io.fault('second', 'missing-version')
  assert.equal((await io.apply(deploy, config, approved, 2)).code, 'PLATFORM_PERMANENT_CONTROL_SECRET_READBACK')
  await io.fault('second', undefined)
  const foreign = io.names.sandbox
  assert.equal((await io.materials({ ...normal, edge: { ...normal.edge, domain: foreign.edge.domain } }, null, 1)).code,
    'PLATFORM_TARGET_DOMAIN_OR_EDGE')
  assert.equal((await io.materials({ ...normal, release: foreign.release }, null, 1)).code, 'PLATFORM_TARGET_ECR_IMAGE')
  const wrongSecret = structuredClone(normal)
  wrongSecret.control.logins.web.arn = foreign.control.logins.web.arn
  assert.equal((await io.materials(wrongSecret, null, 1)).code, 'PLATFORM_TARGET_SECRET_PIN')
  const wrongReceipt = await io.materials(normal, await syntheticReceipt(foreign, io.targets.sandbox))
  assert.equal((await io.plan(deploy, wrongReceipt, 2)).code, 'PLATFORM_PERMANENT_CONTROL_RECEIPT_TARGET')
  await io.fault('second', 'unassociated')
  const blocked = await io.plan(deploy, config, 2)
  assert.ok(blocked.manifest.details.blockers.every(row => row.code === 'GATEWAY_ASSOCIATION_REQUIRED'))
  await io.fault('second', 'no-repository')
  assert.ok((await io.plan(deploy, config, 2)).manifest.details.blockers.some(row => row.id === 'repository'))
  const after = await io.read()
  assert.equal(writes(after).length, before)
  assert.deepEqual(after.unexpected, [])
  assert.ok(receipt.stackId.includes('/alpine-platform/'))
})

function deletionConfig(io, key, { normal, published }) {
  const { host, dbi } = io.targets[key]
  const scope = readPermanentTarget(normal)
  const { account, region } = scope.scope
  const clusterArn = `arn:aws:ecs:${region}:${account}:cluster/${scope.names.cluster}`
  const database = { identifier: normal.rds.identifier, resourceId: dbi, host, database: 'techlong_control', readRole: 'techlong_retirement_reader' }
  return { principalArn: `arn:aws:iam::${account}:user/independent-retire`, freeze: {
    routes: [{ ruleArn: published.environment.bindings.FirstOpenSharedWebListenerRule.physicalId }],
    services: [{ serviceArn: published.runtime.serviceArn, clusterArn }], controlDatabase: database },
  databases: [{ dbiResourceId: dbi, instanceIdentifier: normal.rds.identifier, host, evidenceSha256: hash('synthetic database catalog'),
    databases: [{ name: 'techlong_control', owner: 'platform' }, { name: 'tenant_alpha_db', owner: 'tenant' }],
    snapshotDisposition: 'delete', deleteAutomatedBackups: true }] }
}

test('5 deletes the approved platform and Cell, retaining a second environment and external resources', async t => {
  const io = await scene(t)
  const installed = await install(io, 'second')
  const { normal, receipt } = installed
  const { physical } = io.targets.second
  const deletion = deletionConfig(io, 'second', installed)
  const config = await io.materials({ ...normal, deletion }, receipt)
  const approved = await io.plan(retire, config)
  assert.equal(approved.manifest.scope.principalArn, normal.principalArn)
  assert.equal(approved.manifest.details.coverage.retainedShared.network.vpcId, normal.network.vpcId)
  const before = await io.read()
  const result = await io.apply(retire, config, approved)
  assert.equal(result.outcome, 'DELETION_VERIFIED')
  assert.equal(result.resources.find(row => row.kind === 'rds-instance').status, 'absent')
  assert.equal(result.resources.find(row => row.kind === 'dns-record').status, 'detached')
  assert.ok(result.resources.some(row => row.physicalId === physical.FirstOpenSharedApplicationSubnetA && row.status === 'absent'))
  assert.deepEqual(result.independentInventory.coverage.retainedShared, approved.manifest.details.coverage.retainedShared)
  const after = await io.read()
  assert.deepEqual(after.environments[io.byName('second')].stacks, {})
  assert.equal(after.environments[io.byName('second')].dbPresent, false)
  assert.deepEqual(after.environments[io.byName('neighbor')], before.environments[io.byName('neighbor')])
  assert.deepEqual(after.shared, before.shared)
  assert.ok(approved.manifest.details.objects.every(row => row.physicalId !== before.shared.association.RouteTableAssociationId))
  assert.equal(after.calls.filter(row => row.operation === 'cloudformation:delete-stack').length, 2)
  assert.ok(after.databaseReads > 0)
  assert.deepEqual(after.unexpected, [])
  const again = await io.apply(retire, config, approved)
  assert.equal(again.writes, 0)
})

test('a tenant opened after retirement preview blocks the actual CLI before the first write', async t => {
  const io = await scene(t)
  const installed = await install(io, 'second')
  const { normal } = installed
  const { account, region, prefix } = normal
  const role = name => `arn:aws:iam::${account}:role/${prefix}-${name}`
  const pin = (name, serial, jsonKey) => ({
    arn: `arn:aws:secretsmanager:${region}:${account}:secret:${prefix}/${name}-abcde1`, versionId: snapshotId(serial), jsonKey,
  })
  const control = { ...normal.control, logins: { ...normal.control.logins,
    writer: { ...pin('writer', 91, 'database_url'), role: 'techlong_saas_first_open_writer' },
    reader: { ...pin('reader', 92, 'database_url'), role: 'techlong_saas_first_open_reader' },
  } }
  const config = await io.materials({ ...normal, control, deletion: deletionConfig(io, 'second', installed), firstOpen: {
    enabled: false,
    webRoleArn: role('WebTask'), provisionerRoleArn: role('Provision'), cloudFormationRoleArn: role('TenantStack'),
    tenantExecutionRoleArn: role('TenantPull'), cleanupCallerArn: role('TenantCleanup'),
    tenantImage: `${account}.dkr.ecr.${region}.amazonaws.com/${prefix}/tenant@${imageDigest}`,
    ownershipTableArn: `arn:aws:dynamodb:${region}:${account}:table/${prefix}-tenant-authority`,
    baselineBucket: `${prefix}-baseline-${account}`,
    controlPublicKey: pin('public-key', 90, 'pem'),
    stripePublishableKey: 'pk_test_012345678901234567890123',
  } })
  const approved = await io.plan(retire, config)
  assert.deepEqual(approved.manifest.details.coverage.dynamicTenantStacks, { state: 'checked', stacks: [] })

  const normalized = readPermanentTarget(normal)
  const instanceId = `app_${'a'.repeat(24)}`
  const name = `${prefix}-tenant-${instanceId.slice(-16)}`
  const stackId = `arn:aws:cloudformation:${region}:${account}:stack/${name}/${snapshotId(100)}`
  const current = await io.read()
  current.environments[io.byName('second')].dynamicTenantStacks = [{
    StackId: stackId,
    StackName: name,
    StackStatus: 'CREATE_COMPLETE',
    RoleARN: role('TenantStack'),
    Tags: Object.entries({ Environment: normalized.scope.environment, EnvironmentKey: normalized.scope.environment,
      CellId: normalized.names.cellCluster, AppInstanceId: instanceId, WorkspaceId: `wsp_${'b'.repeat(24)}`,
      DeploymentId: `dep_${'c'.repeat(24)}`, ResourceGeneration: '1', ManagedBy: 'techlong-provisioner' })
      .map(([Key, Value]) => ({ Key, Value })),
  }]
  await io.save(current)

  const blocked = await io.plan(retire, config, 2)
  assert.equal(blocked.manifest.details.coverage.dynamicTenantStacks.stacks[0].stackId, stackId)
  assert.ok(blocked.manifest.details.blockers.some(row => row.id === stackId && row.code === 'DYNAMIC_TENANT_RETIREMENT_REQUIRED'))
  assert.equal((await io.apply(retire, config, approved, 2)).code, 'DYNAMIC_TENANT_RETIREMENT_REQUIRED')
  const after = await io.read()
  assert.equal(writes(after).length, writes(current).length)
  assert.deepEqual(after.environments, current.environments)
  assert.deepEqual(after.shared, current.shared)
  assert.deepEqual(after.locks, current.locks)
  assert.deepEqual(after.unexpected, [])
})

test('prepared foundation delete preview binds exclusive edge resources and retains the shared CA Secret', async t => {
  const io = await scene(t)
  io.names.second.edge.hostedZoneId = 'ZFOUNDATION12'
  io.names.second.edge.trustStoreArn = 'arn:aws:elasticloadbalancing:eu-west-1:123456789012:truststore/historical/0123456789abcdef'
  const installed = await install(io, 'second')
  const { normal, receipt } = installed
  const { scope } = readPermanentTarget(normal)
  const owner = hash([scope.account, scope.region, scope.environment, scope.stackName])
  const validation = { Name: '_verification.' + normal.edge.domain + '.', Type: 'CNAME', TTL: 300,
    ResourceRecords: [{ Value: '_target.acm-validations.aws.' }] }
  const foundation = { schema: 'techlong/platform-foundation-preparation/v1', owner,
    account: scope.account, region: scope.region, resources: {
      hostedZone: { id: normal.edge.hostedZoneId, ownership: 'exclusive' },
      certificate: { id: normal.edge.certificateArn, ownership: 'exclusive', records: [validation],
        createdValidationRecords: [{ name: validation.Name, type: validation.Type, value: validation.ResourceRecords[0].Value }] },
      trustStore: { id: normal.edge.trustStoreArn, ownership: 'exclusive' },
      rdsCa: { id: normal.rds.ca.pin.arn, versionId: normal.rds.ca.pin.versionId, sha256: normal.rds.ca.sha256, ownership: 'shared' },
    } }
  const config = await io.materials({ ...normal, deletion: deletionConfig(io, 'second', installed) }, receipt, 0, foundation)
  assert.equal(JSON.parse(await readFile(config, 'utf8')).foundationPreparation.owner, owner)
  const before = await io.read()
  before.environments[io.byName('second')].preparedFoundation = { owner, records: [validation] }
  await io.save(before)
  const approved = await io.plan(retire, config)
  const prepared = approved.manifest.details.coverage.preparedFoundation
  assert.deepEqual(Object.fromEntries(prepared.map(({ kind, action }) => [kind, action])), {
    certificate: 'delete', 'trust-store': 'delete', 'hosted-zone': 'delete', secret: 'retain',
  })
  assert.equal(prepared.find(row => row.kind === 'secret').reason, 'SECRET_CONSUMERS_NOT_ENUMERABLE')
  assert.ok(approved.manifest.details.objects.some(item => item.data.preparedFoundation === 'validationRecord' && item.action === 'detach'))
  const drift = await io.read()
  const drifted = drift.environments[io.byName('second')].preparedFoundation
  drifted.foreignListener = 'arn:aws:elasticloadbalancing:eu-west-1:123456789012:listener/app/other/abcdefabcdefabcd/abcdefabcdefabcd'
  const foreignRecord = { Name: 'other.' + normal.edge.zoneName + '.', Type: 'A', TTL: 30, ResourceRecords: [{ Value: '192.0.2.55' }] }
  drifted.records.push(foreignRecord)
  await io.save(drift)
  const shared = await io.plan(retire, config)
  assert.equal(shared.manifest.details.coverage.preparedFoundation.find(row => row.kind === 'trust-store').reason, 'EXTERNAL_CONSUMER')
  assert.equal(shared.manifest.details.coverage.preparedFoundation.find(row => row.kind === 'hosted-zone').reason, 'EXTERNAL_DNS_RECORDS')
  const rejected = await io.apply(retire, config, approved, 2)
  assert.ok(rejected.blockers.some(row => row.code === 'APPROVED_RESOURCE_OR_OWNERSHIP_CHANGED'))
  assert.equal(rejected.writes, 0)
  const restored = await io.read()
  delete restored.environments[io.byName('second')].preparedFoundation.foreignListener
  restored.environments[io.byName('second')].preparedFoundation.records = [validation]
  await io.save(restored)
  const result = await io.apply(retire, config, approved)
  const after = await io.read()
  const current = after.environments[io.byName('second')].preparedFoundation
  assert.equal(result.outcome, 'DELETION_VERIFIED')
  assert.deepEqual(current, { owner, records: [], zoneDeleted: true, certificateDeleted: true, trustDeleted: true })
  assert.ok(result.retained.some(row => row.physicalId === normal.rds.ca.pin.arn))
  assert.deepEqual(after.environments[io.byName('neighbor')], before.environments[io.byName('neighbor')])
  assert.deepEqual(after.unexpected, [])
})

test('prepared VPC deletion retains shared networking and stops before writes on foreign dependencies', async t => {
  const io = await scene(t)
  const installed = await install(io, 'second', 'auto')
  const { normal, receipt, foundationPreparation } = installed
  const { network } = normal
  const installedState = await io.read()
  const current = () => io.byName('second')
  assert.equal(installedState.environments[current()].foundationNetwork.vpc.VpcId, network.vpcId)
  const foundation = { ...foundationPreparation,
    resources: {
      hostedZone: { id: normal.edge.hostedZoneId, ownership: 'shared' },
      certificate: { id: normal.edge.certificateArn, ownership: 'shared' },
      rdsCa: { id: normal.rds.ca.pin.arn, versionId: normal.rds.ca.pin.versionId, sha256: normal.rds.ca.sha256, ownership: 'shared' },
      vpc: foundationPreparation.resources.vpc,
      internetGateway: foundationPreparation.resources.internetGateway,
    } }
  const target = { ...normal, deletion: deletionConfig(io, 'second', installed) }
  const actions = plan => Object.fromEntries(plan.manifest.details.coverage.preparedFoundation
    .filter(row => ['vpc', 'internet-gateway'].includes(row.kind)).map(row => [row.kind, row.action]))
  const shared = structuredClone(foundation)
  shared.resources.vpc = { id: network.vpcId, cidr: network.vpcCidr, ownership: 'shared', origin: 'reused' }
  const sharedConfig = await io.materials(target, receipt, 0, shared)
  assert.deepEqual(actions(await io.plan(retire, sharedConfig)), { 'internet-gateway': 'retain', vpc: 'retain' })

  const config = await io.materials(target, receipt, 0, foundation)
  const approved = await io.plan(retire, config)
  assert.equal(approved.manifest.details.blocked, false, JSON.stringify(approved.manifest.details.blockers))
  assert.deepEqual(actions(approved), { 'internet-gateway': 'delete', vpc: 'delete' })
  const drifted = await io.read()
  const outside = { SubnetId: 'subnet-ffeeddcc', VpcId: network.vpcId,
    CidrBlock: `${network.vpcCidr.split('.').slice(0, 2).join('.')}.80.0/24`, AvailabilityZone: network.zones[0] }
  const outsideGroup = { DBSubnetGroupName: 'outside-db-group', VpcId: network.vpcId,
    Subnets: [{ SubnetIdentifier: io.targets.second.physical.FirstOpenSharedRdsSubnetA }] }
  const privateZone = { HostedZoneId: 'ZPRIVATE13', Name: 'outside.example.test.' }
  Object.assign(drifted.environments[current()].foundationNetwork, {
    externalSubnet: outside, databaseGroups: [outsideGroup], privateZones: [privateZone],
  })
  await io.save(drifted)
  const driftPlan = await io.plan(retire, config, 2)
  assert.deepEqual(actions(driftPlan), { 'internet-gateway': 'retain', vpc: 'retain' })
  assert.deepEqual(driftPlan.manifest.details.coverage.preparedNetworkExternalConsumers, [
    { kind: 'private-hosted-zone', physicalId: privateZone.HostedZoneId },
    { kind: 'rds-subnet-group', physicalId: outsideGroup.DBSubnetGroupName },
    { kind: 'subnet', physicalId: outside.SubnetId },
  ])
  const rejected = await io.apply(retire, config, approved, 2)
  assert.equal(rejected.writes, 0)
  assert.ok(rejected.blockers.some(row => row.code === 'APPROVED_RESOURCE_OR_OWNERSHIP_CHANGED'))
  assert.ok(rejected.blockers.some(row => row.code === 'FOUNDATION_PREPARED_SUBNET_EXTERNAL_CONSUMER'))
  const restored = await io.read()
  assert.deepEqual(restored.environments[current()].foundationNetwork.externalSubnet, outside)
  assert.deepEqual(restored.environments[current()].foundationNetwork.databaseGroups, [outsideGroup])
  delete restored.environments[current()].foundationNetwork.externalSubnet
  delete restored.environments[current()].foundationNetwork.databaseGroups
  delete restored.environments[current()].foundationNetwork.privateZones
  await io.save(restored)

  const result = await io.apply(retire, config, approved)
  const after = await io.read()
  assert.equal(result.outcome, 'DELETION_VERIFIED')
  assert.equal(result.resources.find(row => row.kind === 'vpc').status, 'absent')
  assert.equal(result.resources.find(row => row.kind === 'internet-gateway').status, 'absent')
  assert.deepEqual(writes(after).slice(writes(restored).length).filter(row => row.operation.startsWith('ec2:')).map(row => row.operation),
    ['ec2:detach-internet-gateway', 'ec2:delete-internet-gateway', 'ec2:delete-vpc'])
  assert.deepEqual(after.environments[io.byName('neighbor')], installedState.environments[io.byName('neighbor')])
  assert.deepEqual(after.shared, installedState.shared)
  assert.deepEqual(after.unexpected, [])
})

test('review 1 blocks shared routes on stack-owned Gateway endpoints before deletion writes', async t => {
  const io = await scene(t)
  const { network } = io.names.second
  delete network.applicationRouteTableId
  delete network.gatewayEndpoints
  const installed = await install(io, 'second')
  const { normal, receipt } = installed
  const config = await io.materials({ ...normal, deletion: deletionConfig(io, 'second', installed) }, receipt)
  const approved = await io.plan(retire, config)
  assert.equal(approved.manifest.details.blocked, false)

  const before = await io.read()
  const platform = io.byName('second')
  const stack = before.environments[platform]
  const externalRoute = before.shared.routeTable
  const expectedRoute = stack.physical.FirstOpenSharedApplicationRouteTable
  assert.notEqual(expectedRoute, externalRoute)
  stack.extraGatewayRoutes = { s3: [externalRoute] }
  await io.save(before)

  const deployPreview = (await io.plan(deploy, installed.config, 2)).manifest.details
  const deletePreview = (await io.plan(retire, config, 2)).manifest.details
  const code = 'MANAGED_GATEWAY_SHARED_WITH_OTHER_ROUTES'
  const expected = [['s3', 'FirstOpenSharedS3Gateway'], ['dynamodb', 'FirstOpenSharedDynamoDbGateway']].map(([id, logicalId]) =>
    ({ id, code, endpointId: stack.physical[logicalId], expectedRouteTableId: expectedRoute,
      routeTableIds: [expectedRoute, externalRoute].sort() }))
  const [s3, dynamodb] = expected
  for (const preview of [deployPreview, deletePreview]) {
    assert.equal(preview.blocked, true)
    assert.deepEqual(preview.blockers.filter(blocker => blocker.code === code), [s3])
  }
  const beforeApply = await io.read()
  const apply = await io.apply(retire, config, approved, 2)
  assert.deepEqual(apply, { status: 'INCOMPLETE', code })
  const after = await io.read()
  const writeCounts = { previews: writes(beforeApply).length - writes(before).length,
    apply: writes(after).length - writes(beforeApply).length }
  assert.deepEqual(writeCounts, { previews: 0, apply: 0 })
  assert.deepEqual(after.environments[platform], stack)
  assert.deepEqual(after.environments[io.byName('neighbor')], before.environments[io.byName('neighbor')])
  assert.deepEqual(after.shared, before.shared)
  assert.deepEqual(after.unexpected, [])
  after.environments[platform].extraGatewayRoutes = { dynamodb: [externalRoute] }
  await io.save(after)
  const dynamodbPreview = (await io.plan(retire, config, 2)).manifest.details
  assert.deepEqual(dynamodbPreview.blockers.filter(blocker => blocker.code === code), [dynamodb])
  assert.equal(writes(await io.read()).length, writes(after).length)
  t.diagnostic(JSON.stringify({ deployPreview: deployPreview.blockers, deletePreview: deletePreview.blockers,
    apply, simulatedAwsWrites: writeCounts, retainedEndpointId: s3.endpointId, externalRoute, dynamodbPreview: dynamodbPreview.blockers }))
})

test('control setup keeps the baseline in public and independently reads the target environment and unchanged ledger', async t => {
  const originalBaseline = await readFile(new URL('../db/postgres-schema.sql', import.meta.url), 'utf8')
  assert.throws(() => modelControlBaselineTables(originalBaseline, ['pg_catalog', 'public']),
    /OFFLINE_CONTROL_SYSTEM_CATALOG_CREATE_REJECTED/)
  t.diagnostic('旧 search_path 模拟结果 OFFLINE_CONTROL_SYSTEM_CATALOG_CREATE_REJECTED，系统目录写入 0')
  const io = await scene(t)
  const { normal } = await installFoundation(io, 'second')
  const control = 'prepare-platform-control.mjs'
  const config = await io.materials(normal)
  const approved = await io.plan(control, config)
  assert.equal(approved.manifest.details.catalog.mode, 'initialize')
  assert.equal(approved.manifest.details.ledger.length, 14)
  const before = writes(await io.read()).length
  await io.fault('second', 'nonempty')
  assert.equal((await io.apply(control, config, approved, 2)).code, 'CONTROL_EMPTY_CATALOG_REQUIRED')
  assert.equal(writes(await io.read()).length, before)
  await io.fault('second', undefined)
  const applied = await io.apply(control, config, approved)
  assert.equal(applied.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(applied.writes, 1)
  assert.equal(applied.controlReceipt.migration.outcome, 'applied')
  assert.deepEqual(applied.controlReceipt.businessTables, { schema: 'public', tableCount: 38 })
  const { deploymentEnvironment } = applied.controlReceipt
  assert.deepEqual([deploymentEnvironment.account, deploymentEnvironment.region, deploymentEnvironment.cellKey,
    deploymentEnvironment.tenantDomain, deploymentEnvironment.platformDomain, deploymentEnvironment.applyEnabled,
    deploymentEnvironment.historicalSandboxStatus], ['123456789012', 'eu-west-1', 'alpine-cell', 'tenants.alpine.example.net',
    'console.alpine.example.net', 0, 'inactive'])
  const repeat = await io.plan(control, config)
  assert.equal(repeat.manifest.details.catalog.mode, 'verify')
  const verified = await io.apply(control, config, repeat)
  assert.equal(verified.writes, 0)
  const release = await io.materials(normal, verified.controlReceipt)
  assert.equal((await io.plan(deploy, release)).manifest.details.web.action, 'update')
  const facts = await io.read()
  const database = facts.environments[io.byName('second')].controlSim
  assert.equal(database.writes, 1)
  assert.deepEqual(database.ledger, approved.manifest.details.ledger)
  assert.ok(database.tables.some(row => row.name === 'users' && row.schema === 'public'))
  assert.ok(database.tables.every(row => row.schema === 'public'))
  assert.deepEqual(database.environments.filter(row => row.status === 'active').map(row => row.account), ['123456789012'])
  assert.ok(database.environments.some(row => row.id === 'env_aws_sandbox_ca_central_1' && row.status === 'inactive'))
  assert.ok(facts.controlIndependentSchemas > 0 && facts.controlIndependentEnvironmentReads > 0)
  t.diagnostic(`${applied.outcome} ${JSON.stringify(applied.controlReceipt.businessTables)}，${database.ledger.length} 条账本。` +
    `活动目标 ${deploymentEnvironment.account}/${deploymentEnvironment.region}/${deploymentEnvironment.cellKey}/${deploymentEnvironment.tenantDomain}，` +
    `Web ${deploymentEnvironment.platformDomain}。历史 Sandbox ${deploymentEnvironment.historicalSandboxStatus}。初始化写入 ${applied.writes}，复核写入 ${verified.writes}。`)
  assert.deepEqual(facts.unexpected, [])
})

test('expired acceptance cookie is rejected, rotating it reuses the same order and release without republishing', async t => {
  const io = await scene(t)
  const { normal } = await installFoundation(io, 'second')
  const control = 'prepare-platform-control.mjs', renewal = [control, 'renew-session']
  const config = await io.materials(normal)
  const initialized = await io.apply(control, config, await io.plan(control, config))
  const release = await io.materials(normal, initialized.controlReceipt)
  const published = await io.apply(deploy, release, await io.plan(deploy, release))
  assert.equal(published.outcome, 'DEPLOYED')
  assert.equal((await io.plan(renewal, config, 2)).code, 'CONTROL_ACCEPTANCE_SESSION_STILL_ACTIVE')
  const repeat = await io.plan(deploy, release)

  const sameVersionWrites = state => writes(state).filter(row => row.entry === 'deploy' && row.operation.startsWith('cloudformation:')).length
  const persist = state => state.environments[io.byName('second')]
  const before = await io.read()
  const original = persist(before).controlSim
  persist(before).clock = original.session.expiresAt
  await io.save(before)
  const expired = await io.apply(deploy, release, repeat, 2)
  assert.deepEqual([expired.outcome, expired.stage, expired.code, expired.writes],
    ['RESULT_UNCONFIRMED', 'ACCEPTANCE', 'PLATFORM_PERMANENT_CONTROL_RECORD_READBACK', 0])

  const approved = await io.plan(renewal, config)
  assert.equal(approved.manifest.details.lifetimeSeconds, 14_400)
  assert.equal((await io.apply(renewal, config, approved, 2)).code, 'CONTROL_ACCEPTANCE_REUSE_TOKEN')
  const incoming = await io.read()
  persist(incoming).renewalToken = true
  await io.save(incoming)
  const renewed = await io.apply(renewal, config, approved)
  assert.deepEqual([renewed.outcome, renewed.writes, renewed.orderId], ['CONTROL_ACCEPTANCE_SESSION_RENEWED', 1, original.record.orderId])
  const renewedAgain = await io.apply(renewal, config, approved)
  assert.deepEqual([renewedAgain.outcome, renewedAgain.writes], ['CONTROL_ACCEPTANCE_SESSION_ALREADY_RENEWED', 0])
  assert.equal((await io.apply(deploy, release, repeat, 2)).writes, 0)

  const withRenewedCookie = await io.read()
  persist(withRenewedCookie).useRenewedCookie = true
  await io.save(withRenewedCookie)
  const ready = await io.apply(deploy, release, repeat)
  assert.deepEqual([ready.outcome, ready.writes], ['ALREADY_READY', 0])
  const after = await io.read()
  const final = persist(after).controlSim
  assert.deepEqual(final.record, original.record)
  assert.equal(final.orderWrites, 1)
  assert.equal(final.writes, 2)
  assert.equal(final.session.id, original.session.id)
  assert.equal(final.session.expiresAt - final.session.issuedAt, 4 * 60 * 60_000)
  assert.equal(sameVersionWrites(after), sameVersionWrites(before))
  const logs = JSON.stringify([approved, renewed, renewedAgain, ready, after.calls, after.webReads]) +
    (await readFile(approved.out, 'utf8')) + (await readFile(renewed.evidence, 'utf8'))
  for (const secret of ['5'.repeat(64), '6'.repeat(64), original.session.tokenHash, final.session.tokenHash]) {
    assert.equal(logs.includes(secret), false, 'the acceptance credential may not appear in logs')
  }
  t.diagnostic(`过期 ${expired.code}，部署写入 ${expired.writes}。续发 ${renewed.outcome}，会话写入 ${renewed.writes}。` +
    `续发后 ${ready.outcome}，部署写入 ${ready.writes}，新增订单 0，Web 重新发布 0。`)
  assert.deepEqual(after.unexpected, [])
})

test('first-open release rejects compatibility that cannot complete a new tenant opening', async t => {
  for (const [label, compatibility, error] of [
    ['multiple client APIs', { clientApiVersions: ['v1', 'v2'] }, /CONTROL_TENANT_RELEASE_TARGET/],
    ['startup writes', { startupWrites: true }, /RELEASE_BUILD_COMPATIBILITY_REQUIRED/],
    ['extra migration', { requiresMigration: true }, /RELEASE_BUILD_COMPATIBILITY_REQUIRED/],
  ]) await t.test(label, async () => {
    await assert.rejects(async () => {
      const target = await withPortableTenantRelease(openingTarget(material(), true), compatibility)
      await verifyPermanentTenantRelease(() => assert.fail('registry contacted before compatibility checks'),
        target.firstOpen, () => Date.parse('2026-12-08T12:00:00Z'))
    }, error)
  })
})

const writerHashColumns = ['dispatch_child_token_sha256', 'environment_binding_sha256', 'review_sha256']
const writerClaimCode = 'CONTROL_FIRST_OPEN_WRITER_CLAIM_ACL'
const lifecycleWriterColumnsAddedAfter0018 = ['approved_scope', 'binding_version', 'environment_binding_sha256', 'environment_id', 'superseded_at']

test('R01–R03 control prerequisites reject the historical failures before any commit', { concurrency: 2 }, async t => {
  const faults = [
    ['R01', 'p0-control-release-missing', 'OFFLINE_CONTROL_GRANT_SCHEMA_MISSING'],
    ['R02', 'p0-control-role-order', 'OFFLINE_CONTROL_GRANT_ROLE_MISSING'],
    ...['approved_scope', 'binding_version', 'environment_id', ...writerHashColumns].map(column =>
      [`R03 missing Writer SELECT ${column}`, `p0-control-writer-column:${column}`, writerClaimCode, column]),
  ]
  await Promise.all(faults.map(([id, fault, code, column]) => t.test(id, async t => {
    const io = await scene(t)
    const { normal: installed } = await installFoundation(io, 'second')
    const control = 'prepare-platform-control.mjs'
    const config = await io.materials(await withPortableTenantRelease(openingTarget(installed, true)))
    const plan = await io.plan(control, config)
    assert.equal(plan.manifest.details.catalog.mode, 'initialize')
    await io.fault('second', fault)
    const rejection = await io.apply(control, config, plan, 2)
    assert.equal(rejection.code, code)
    assert.equal(rejection.controlReceipt, undefined)
    const state = await io.read()
    assert.equal(state.environments[io.byName('second')].controlSim, undefined)
    if (column) {
      assert.equal(state.controlWriterClaimAclReads.length, 1)
      assert.equal(state.controlWriterClaimAclReads[0].readOnly, false)
      assert.deepEqual(state.controlWriterClaimAclReads[0].missing, [`public.first_open_executions.${column}`])
    }
    t.diagnostic(`${id} ${code} committed SQL transactions=0 readiness receipts=0`)
  })))
})

async function writerClaimFields() {
  let statement
  const database = { prepare(sql) { statement = sql; return { bind: () => ({ first: async () => null }) } } }
  const ports = createEcsFirstOpenControlPorts({ db: database, readDb: { ...database }, taskArn: 'fixture', taskDefinitionArn: 'fixture',
    webChild: { pid: 1, tokenSha256: 'b'.repeat(64) }, approvalLifecycle: true, environment: {} })
  await ports.claimApproved({ approvedBy: 'fixture', approvedAt: 1, reviewSha256: 'a'.repeat(64), releaseId: 'fixture' },
    CLAIM_FIRST_ONBOARDING, [])
  const ctes = new Set([...statement.matchAll(/\b([a-z_][a-z0-9_]*) AS MATERIALIZED \(/g)].map(([, name]) => name))
  const relations = new Map()
  const derived = new Set([...statement.matchAll(/\bCROSS JOIN LATERAL \([^\n]*\) ([a-z_][a-z0-9_]*)/g)].map(([, alias]) => alias))
  const aliases = /\b(?:FROM|JOIN|UPDATE)\s+((?:[a-z_][a-z0-9_]*\.)?[a-z_][a-z0-9_]*)\s+(?:AS\s+)?([a-z_][a-z0-9_]*)(?=\s+(?:ON|JOIN|CROSS|FOR|WHERE|SET)\b)/gi
  for (const [, relation, alias] of statement.matchAll(aliases)) {
    if (ctes.has(relation)) derived.add(alias)
    else relations.set(alias, relation.includes('.') ? relation : `public.${relation}`)
  }
  const qualified = [...statement.matchAll(/\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b/g)]
  for (const [, alias] of qualified) assert.ok(relations.has(alias) || derived.has(alias), `unresolved claim SQL alias ${alias}`)
  const fields = matches => new Set([...matches].filter(([, alias]) => relations.has(alias))
    .map(([, alias, name]) => `${relations.get(alias)}.${name}`))
  return { actual: fields(qualified), historical: fields(statement.matchAll(/\b([a-z]+)\.([a-z_]+)\b/g)) }
}

function claimPermissions(projection) {
  return new Set(Object.entries(projection).flatMap(([relation, columns]) => columns.map(column => `${relation}.${column}`)))
}

function checkWriterClaimReadbacks(db, readbacks, claimFields) {
  const installed = claimPermissions(db.writerSelect)
  assert.deepEqual([...claimFields].filter(field => !installed.has(field)), [])
  assert.deepEqual(new Set(readbacks.map(read => read.readOnly)), new Set([true, false]))
  for (const readback of readbacks) {
    const checked = new Set(readback.checked)
    assert.deepEqual([...claimFields].filter(field => !checked.has(field)), [])
    assert.deepEqual(readback.missing, [])
  }
  return new Set(readbacks.at(-1).checked).size
}

test('Writer catalog projection covers every scoped table column of the actual lifecycle claim SQL', async t => {
  const { historical, actual } = await writerClaimFields()
  assert.deepEqual([...actual].filter(field => !historical.has(field)).sort(),
    writerHashColumns.map(column => `public.first_open_executions.${column}`))
  const catalogPermissions = claimPermissions(writerLifecycleClaimRead)
  assert.deepEqual([...actual].filter(field => !catalogPermissions.has(field)), [])

  const initial = firstOpenRdsControlGrantPlan({ portable: true }).sql
  const migrations = await Promise.all(['0022_first_open_payment_reapproval', '0023_first_open_writer_lifecycle_claim',
    '0024_first_open_tenant_namespace'].map(name => readFile(new URL(`../db/postgres-migrations/${name}.sql`, import.meta.url), 'utf8')))
  const readGrants = sql => new Set([...sql.matchAll(/\bGRANT SELECT \(([^)]+)\)\s+ON\s+(?:TABLE\s+)?([\w.]+)\s+TO\s+"?techlong_saas_first_open_writer"?\s*;/g)]
    .flatMap(([, columns, relation]) => columns.split(',').map(column => `${relation}.${column.trim()}`)))
  const initialGrants = readGrants(initial)
  const effective = new Set([...initialGrants, ...migrations.flatMap(sql => [...readGrants(sql)])])
  assert.deepEqual([...actual].filter(field => !effective.has(field)), [])
  const firstOpenDelta = [...actual].filter(field => !initialGrants.has(field)).sort()
  assert.deepEqual(firstOpenDelta, lifecycleWriterColumnsAddedAfter0018
    .map(column => `public.first_open_executions.${column}`))
  const tables = new Set([...actual].map(field => field.slice(0, field.lastIndexOf('.'))))
  assert.deepEqual([tables.size, actual.size, historical.size], [11, 113, 110])
  t.diagnostic(`formal claim tables=${tables.size} distinct column references=${actual.size} old regex=${historical.size} missing SELECT=0`)
})

test('portable opening trusts only the target and observed bindings from the formal control and Web commands', async t => {
  const io = await scene(t)
  const { normal: installed } = await installFoundation(io, 'second')
  const normal = await withPortableTenantRelease(openingTarget(installed))
  const { account, region } = normal
  const tool = 'prepare-platform-control.mjs'
  const config = await io.materials(normal)
  const plan = await io.plan(tool, config)
  assert.equal(plan.manifest.details.ledger.length, 16)
  const before = (await io.read()).environments[io.byName('second')].controlSim
  await io.fault('second', 'wrong-tenant-image')
  const rejected = await io.apply(tool, config, plan, 2)
  assert.equal(rejected.code, 'PLATFORM_FIRST_OPEN_TENANT_IMAGE')
  assert.deepEqual((await io.read()).environments[io.byName('second')].controlSim, before)
  await io.fault('second', undefined)
  const initialized = await io.apply(tool, config, plan)
  const binding = initialized.controlReceipt.deploymentEnvironment.firstOpenEnvironment
  assert.equal(initialized.writes, 1)
  assert.match(initialized.controlReceipt.evidence.portablePurchaseSha256, /^[a-f0-9]{64}$/)
  assert.deepEqual([binding.account, binding.region, binding.tenantDomain, binding.tenantImage, binding.webRoleArn],
    [account, region, normal.edge.tenantDomain, normal.firstOpen.tenantImage, normal.firstOpen.webRoleArn])
  assert.equal(binding.rds.host, io.targets.second.host)
  const verify = await io.apply(tool, config, await io.plan(tool, config))
  assert.equal(verify.writes, 0)
  assert.deepEqual(verify.controlReceipt.deploymentEnvironment.firstOpenEnvironment, binding)
  assert.deepEqual(verify.controlReceipt.tenantRelease, initialized.controlReceipt.tenantRelease)
  const releaseDb = (await io.read()).environments[io.byName('second')].controlSim
  assert.equal(releaseDb.releaseWrites, 1)
  assert.equal(releaseDb.releases.length, 1)
  assert.equal(releaseDb.releases[0].id, verify.controlReceipt.tenantRelease.id)
  assert.equal(releaseDb.releases[0].image.manifestDigest, normal.firstOpen.tenantImage.split('@')[1])
  const webConfig = await io.materials(normal, verify.controlReceipt)
  const missingProof = structuredClone(verify.controlReceipt)
  delete missingProof.evidence.portablePurchaseSha256
  const closed = await io.plan(deploy, await io.materials(normal, missingProof), 2)
  assert.equal(closed.code, 'PLATFORM_PERMANENT_CONTROL_PURCHASE_BINDING')
  const webPlan = await io.plan(deploy, webConfig)
  const definition = webPlan.manifest.details.web.target.Resources.TaskDefinition.Properties
  const env = Object.fromEntries(definition.ContainerDefinitions[0].Environment.map(row => [row.Name, row.Value]))
  assert.deepEqual(readFirstOpenEnvironment(env), binding)
  assert.equal(env.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED, 'false')
  assert.equal(env.TECHLONG_PLATFORM_FIRST_PURCHASE, 'enabled-v1')
  assert.equal(env.TECHLONG_PLATFORM_STRIPE_MODE, 'test')
  const { secretKey, webhookSecret } = normal.firstOpen.stripe
  const pins = Object.fromEntries(definition.ContainerDefinitions[0].Secrets.map(row => [row.Name, row.ValueFrom]))
  assert.equal(pins.STRIPE_SECRET_KEY, `${secretKey.arn}:${secretKey.jsonKey}::${secretKey.versionId}`)
  assert.equal(pins.STRIPE_WEBHOOK_SECRET, `${webhookSecret.arn}:${webhookSecret.jsonKey}::${webhookSecret.versionId}`)
  assert.equal(definition.TaskRoleArn, undefined)
  assert.ok(!definition.ContainerDefinitions[0].Secrets.some(row => row.Name.startsWith('TECHLONG_FIRST_OPEN_')))
  const installTarget = await withPortableTenantRelease(openingTarget(installed, true))
  const legacyTarget = structuredClone(installTarget)
  legacyTarget.firstOpen.installation.orders = []
  assert.throws(() => readPermanentTarget(legacyTarget), /PLATFORM_TARGET_FIRST_OPEN/)
  const controlConfig = await io.materials(installTarget)
  const lifecyclePlan = await io.plan(tool, controlConfig)
  assert.equal(lifecyclePlan.manifest.details.catalog.lifecycle, 'pending')
  const lifecycle = await io.apply(tool, controlConfig, lifecyclePlan)
  assert.equal(lifecycle.writes, 1)
  assert.match(lifecycle.controlReceipt.evidence.firstOpenLifecycleSha256, /^[a-f0-9]{64}$/)
  const installationConfig = await io.materials(installTarget, lifecycle.controlReceipt)
  await io.fault('second', 'wrong-baseline-version')
  const changedVersion = await io.plan(deploy, installationConfig, 2)
  assert.equal(changedVersion.code, 'PLATFORM_FIRST_OPEN_BASELINE_VERSION')
  await io.fault('second', undefined)
  const beforeOpeningPreview = writes(await io.read()).length
  const blockedInjection = await io.plan(deploy, installationConfig, 2)
  assert.equal(blockedInjection.code, 'PLATFORM_FIRST_OPEN_RUNTIME_ROLE_POLICY')
  assert.equal(writes(await io.read()).length, beforeOpeningPreview)
  await installSimulatedOpeningIam(io, 'second', installTarget, binding)
  const openingWebPlan = await io.plan(deploy, installationConfig)
  assert.equal(openingWebPlan.manifest.details.web.openingIam.webTask.arn, binding.webRoleArn)
  await io.fault('second', 'foreign-opening-iam')
  const changedPolicy = await io.apply(deploy, installationConfig, openingWebPlan, 2)
  assert.equal(changedPolicy.code, 'PLATFORM_FIRST_OPEN_RUNTIME_ROLE_POLICY')
  assert.equal(writes(await io.read()).length, beforeOpeningPreview)
  await io.fault('second', undefined)
  const facts = await io.read()
  const db = facts.environments[io.byName('second')].controlSim
  assert.equal(db.cellBinding.parameters.ControlIssuer, 'https://' + normal.edge.domain)
  assert.equal(db.cellBinding.parameters.TaskExecutionRoleArn, normal.firstOpen.tenantExecutionRoleArn)
  assert.equal(db.cellBinding.parameters.HttpsListenerArn, binding.ingress.httpsListenerArn)
  assert.equal(db.environments.filter(row => row.status === 'active')[0].account, account)
  assert.ok(db.resourceMigration)
  assert.ok(db.resourceBindingRoutine)
  assert.equal(Object.keys(db.purchase.routines).length, 6)
  assert.deepEqual(db.ledger.slice(-10).map(row => row.filename),
    ['0015_first_open_resource_bindings.sql', '0016_first_open_write_resource_binding.sql',
      '0017_first_open_approval_snapshots.sql', '0018_tenant_payment_authorizations.sql',
      '0019_tenant_payment_authorization_registration.sql', '0020_tenant_retirements.sql', '0021_failed_tenant_retirements.sql',
      '0022_first_open_payment_reapproval.sql', '0023_first_open_writer_lifecycle_claim.sql',
      '0024_first_open_tenant_namespace.sql'])
  assert.ok(db.tenantPaymentAuthorization && db.tenantRetirements && db.failedTenantRetirementGuard)
  assert.ok(db.paymentRecovery && db.tenantNamespaceGuard && db.writerSelect['public.first_open_executions'].includes('approved_scope'))
  const { actual: claimFields } = await writerClaimFields()
  const checkedColumns = checkWriterClaimReadbacks(db, facts.controlWriterClaimAclReads, claimFields)
  assert.deepEqual(facts.unexpected, [])
  // Resume the previously installed 0017–0018 lifecycle and preserve its exact ledger prefix.
  const completeLedger = db.ledger;
  db.ledger = completeLedger.slice(0, -6);
  delete db.purchase
  db.roles = db.roles.filter(role => role.name !== 'techlong_platform_first_purchase_definer')
  db.modelTables = db.modelTables.filter(name => name !== 'platform_first_purchase.order_scope')
  delete db.tenantPaymentAuthorization;
  delete db.tenantRetirements;
  delete db.failedTenantRetirementGuard;
  delete db.paymentRecovery;
  delete db.tenantNamespaceGuard;
  db.writerSelect['public.first_open_executions'] = db.writerSelect['public.first_open_executions']
    .filter(column => !lifecycleWriterColumnsAddedAfter0018.includes(column))
  await io.save(facts)
  const upgradePlan = await io.plan(tool, controlConfig)
  assert.equal(upgradePlan.manifest.details.catalog.purchase.state, 'absent')
  assert.equal(upgradePlan.manifest.details.catalog.lifecycle, 'upgrade');
  assert.equal(upgradePlan.manifest.details.catalog.appliedLifecycle, 2);
  const upgraded = await io.apply(tool, controlConfig, upgradePlan)
  assert.equal(upgraded.writes, 1)
  assert.equal(upgraded.controlReceipt.evidence.portablePurchaseSha256, initialized.controlReceipt.evidence.portablePurchaseSha256)
  const upgradedState = await io.read()
  const upgradedDb = upgradedState.environments[io.byName('second')].controlSim
  assert.equal(checkWriterClaimReadbacks(upgradedDb,
    upgradedState.controlWriterClaimAclReads.slice(facts.controlWriterClaimAclReads.length), claimFields), checkedColumns)
  t.diagnostic(`lifecycle apply and upgrade each verified ${checkedColumns} Writer SELECT grants in the write transaction and a fresh read-only connection, covering all ${claimFields.size} actual claim fields`)
  assert.deepEqual(upgradedDb.ledger, completeLedger);
  assert.ok(upgradedDb.tenantPaymentAuthorization && upgradedDb.tenantRetirements && upgradedDb.failedTenantRetirementGuard);
  assert.equal(upgradedDb.orderWrites, db.orderWrites)
  assert.equal(upgradedDb.releaseWrites, 1)
  const expiredEvidence = await io.read()
  const expiredEnv = expiredEvidence.environments[io.byName('second')]
  expiredEnv.clock = installTarget.firstOpen.tenantReleaseCandidate.build.validUntil + 60_000
  await io.save(expiredEvidence)
  const expiredReplay = await io.apply(tool, controlConfig, await io.plan(tool, controlConfig))
  assert.equal(expiredReplay.writes, 0)
  assert.deepEqual(expiredReplay.controlReceipt.tenantRelease, lifecycle.controlReceipt.tenantRelease)
  const expiredReplayDb = (await io.read()).environments[io.byName('second')].controlSim
  assert.equal(expiredReplayDb.releaseWrites, 1)
  expiredEnv.controlSim.releases = []
  await io.save(expiredEvidence)
  assert.equal((await io.plan(tool, controlConfig, 2)).code, 'CONTROL_TENANT_RELEASE_REVIEW_EXPIRED')
  expiredEnv.controlSim.releases = expiredReplayDb.releases
  expiredEnv.controlSim.releases[0].version = 'conflicting-version'
  await io.save(expiredEvidence)
  assert.equal((await io.plan(tool, controlConfig, 2)).code, 'CONTROL_RELEASE_CATALOG_CONFLICT')
  t.diagnostic(`scope=${binding.environmentKey} digest=${env.TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256} customerOrders=0 lifecycleWrites=${lifecycle.writes} purchaseUpgradeWrites=${upgraded.writes}`)
})

test('the formal control checkout upgrade preserves the v1 scope and blocks mixed or changed catalogs before writes', async t => {
  const io = await scene(t)
  const { normal: installed } = await installFoundation(io, 'second')
  const normal = await withPortableTenantRelease(openingTarget(installed))
  const tool = 'prepare-platform-control.mjs'
  const config = await io.materials(normal)
  const initialized = await io.apply(tool, config, await io.plan(tool, config))
  const binding = initialized.controlReceipt.deploymentEnvironment.firstOpenEnvironment
  const fullDigest = initialized.controlReceipt.evidence.portablePurchaseSha256
  const oldDigest = permanentPurchaseDigest(readPermanentTarget(normal), binding, { legacy: true })
  assert.notEqual(oldDigest, fullDigest)
  const state = await io.read()
  const database = state.environments[io.byName('second')].controlSim
  const currentRoutines = structuredClone(database.purchase.routines)
  const newRoutine = 'platform_first_purchase.reserve_checkout'
  assert.ok(currentRoutines[newRoutine])
  database.purchase.missingRecoveryConstraint = true
  await io.save(state)
  assert.equal((await io.plan(tool, config, 2)).code, 'CONTROL_PURCHASE_CONSTRAINT_DRIFT')
  delete database.purchase.missingRecoveryConstraint
  database.purchase.recoveryColumn = false
  await io.save(state)
  assert.equal((await io.plan(tool, config, 2)).code, 'CONTROL_PURCHASE_ROUTINE_SET')
  delete database.purchase.routines[newRoutine]
  await io.save(state)
  const v1Routines = structuredClone(database.purchase.routines)
  database.purchase.routines['platform_first_purchase.reserve'].foreignGrant = true
  await io.save(state)
  assert.equal((await io.plan(tool, config, 2)).code, 'CONTROL_PURCHASE_ROUTINE_ACL')
  database.purchase.routines = structuredClone(v1Routines)
  await io.save(state)
  const upgrade = await io.plan(tool, config)
  assert.deepEqual(upgrade.manifest.details.catalog.purchase, { state: 'upgrade', priorSha256: oldDigest, sha256: fullDigest })
  const oldRelease = structuredClone(initialized.controlReceipt)
  oldRelease.evidence.portablePurchaseSha256 = oldDigest
  assert.equal((await io.plan(deploy, await io.materials(normal, oldRelease), 2)).code,
    'PLATFORM_PERMANENT_CONTROL_PURCHASE_BINDING')

  database.purchase.routines['platform_first_purchase.reserve'].source += ' -- changed'
  await io.save(state)
  const before = await io.read()
  assert.equal((await io.apply(tool, config, upgrade, 2)).code, 'CONTROL_PURCHASE_ROUTINE_ACL')
  const afterRejected = await io.read()
  assert.deepEqual(afterRejected.environments[io.byName('second')].controlSim, before.environments[io.byName('second')].controlSim)
  assert.equal(writes(afterRejected).length, writes(before).length)

  database.purchase.routines = structuredClone(v1Routines)
  await io.save(state)
  const completed = await io.apply(tool, config, upgrade)
  assert.equal(completed.writes, 1)
  assert.equal(completed.controlReceipt.evidence.portablePurchaseSha256, fullDigest)
  const after = (await io.read()).environments[io.byName('second')].controlSim
  assert.deepEqual(after.purchase.routines, currentRoutines)
  assert.deepEqual(after.ledger, database.ledger)
  assert.equal(after.orderWrites, database.orderWrites)
  assert.equal(after.purchase.recoveryColumn, true)
  const repeated = await io.apply(tool, config, upgrade)
  assert.equal(repeated.writes, 0)
  assert.equal(repeated.controlReceipt.evidence.portablePurchaseSha256, fullDigest)
})

test('R01 release directory rejects seven wrong CHECKs in the CREATE TABLE sent by the formal CLI', { concurrency: 2 }, async t => {
  const faults = [
    ['wrong column', "document->>'version' IS NOT DISTINCT FROM version", "document->>'version' IS NOT DISTINCT FROM product_id"],
    ['missing required term', "    document->>'component' IS NOT DISTINCT FROM component AND\n", ''],
    ['AND changed to OR', "document->>'id' IS NOT DISTINCT FROM id AND", "document->>'id' IS NOT DISTINCT FROM id OR"],
    ['wrong comparison operator', 'revision >= 0', 'revision > 0'],
    ['NOT reversed', "binding->>'instanceId' IS NOT DISTINCT FROM instance_id", "binding->>'instanceId' IS DISTINCT FROM instance_id"],
    ['wrong JSON key', "document->>'productId'", "document->>'product_id'"],
    ['weakened SHA-256 pattern', "plan_sha256 ~ '^[a-f0-9]{64}$'", "plan_sha256 ~ '^[a-f0-9]{32,64}$'"],
  ]
  await Promise.all(faults.map(([label, original, replacement]) => t.test(label, async t => {
    const io = await scene(t)
    const { normal: installed } = await installFoundation(io, 'second')
    const config = await io.materials(await withPortableTenantRelease(openingTarget(installed, true)))
    const control = 'prepare-platform-control.mjs'
    const plan = await io.plan(control, config)
    assert.equal(plan.manifest.details.catalog.mode, 'initialize')
    const before = await io.read()
    before.environments[io.byName('second')].releaseDdlMutation = [original, replacement]
    await io.save(before)
    let result
    try {
      result = await io.apply(control, config, plan, 2)
    } finally {
      const after = await io.read()
      const database = after.environments[io.byName('second')].controlSim
      t.diagnostic(`R01 ${label}: sent changed DDL, transaction=${after.controlReleaseDdlMutationOutcome}, commits=${database?.writes ?? 0}`)
      assert.equal(after.controlReleaseDdlMutationOutcome, 'rolled-back')
      assert.equal(database, undefined)
    }
    assert.equal(result.code, 'OFFLINE_CONTROL_RELEASE_CHECK_EXPRESSION')
    assert.equal(result.controlReceipt, undefined)
  })))
})

test('R01 PG16 release constraints survive formal initialization, compatible upgrade and repeat', async t => {
  const io = await scene(t)
  const { normal: installed } = await installFoundation(io, 'second')
  const initial = await withPortableTenantRelease(openingTarget(installed))
  const control = 'prepare-platform-control.mjs'
  const initialConfig = await io.materials(initial)
  const initPlan = await io.plan(control, initialConfig)
  assert.equal(initPlan.manifest.details.catalog.mode, 'initialize')
  const initialized = await io.apply(control, initialConfig, initPlan)
  assert.equal(initialized.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(initialized.writes, 1)
  const state = await io.read()
  const database = state.environments[io.byName('second')].controlSim
  const tables = Object.values(database.releaseDirectory.tables)
  assert.deepEqual(tables.flatMap(table => table.constraints), pg16ReleaseConstraints())
  assert.equal(database.releaseWrites, 1)
  assert.equal(database.releases.length, 1)
  assert.equal(database.releases[0].status, 'ecr_verified')
  assert.ok(state.controlIndependentReleaseReads >= 1)

  const historical = pg16ReleaseConstraints({ names: 'automatic' })
  for (const table of tables) table.constraints = historical.filter(row => row.relation === table.columns[0].relation)
  await io.save(state)
  const upgradeTarget = await withPortableTenantRelease(openingTarget(installed, true))
  const config = await io.materials(upgradeTarget)
  const upgradePlan = await io.plan(control, config)
  assert.equal(upgradePlan.manifest.details.catalog.mode, 'verify')
  assert.equal(upgradePlan.manifest.details.catalog.lifecycle, 'pending')
  assert.deepEqual(upgradePlan.manifest.details.catalog.releaseDirectory, { schema: 'verified', record: 'verified' })

  const check = database.releaseDirectory.tables.releases.constraints.find(row => row.name === 'releases_check')
  check.valid = false
  await io.save(state)
  const rejected = await io.apply(control, config, upgradePlan, 2)
  assert.equal(rejected.code, 'CONTROL_RELEASE_CATALOG_CONSTRAINTS')
  assert.equal(rejected.controlReceipt, undefined)
  assert.deepEqual((await io.read()).environments[io.byName('second')].controlSim, database)
  check.valid = true
  await io.save(state)

  const upgraded = await io.apply(control, config, upgradePlan)
  assert.equal(upgraded.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(upgraded.writes, 1)
  assert.deepEqual(upgraded.controlReceipt.tenantRelease, initialized.controlReceipt.tenantRelease)
  const repeated = await io.apply(control, config, await io.plan(control, config))
  assert.equal(repeated.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(repeated.writes, 0)
  assert.deepEqual(repeated.controlReceipt.tenantRelease, upgraded.controlReceipt.tenantRelease)
  const final = await io.read()
  const upgradedDatabase = final.environments[io.byName('second')].controlSim
  assert.deepEqual(upgradedDatabase.ledger.slice(0, database.ledger.length), database.ledger)
  assert.deepEqual(Object.values(upgradedDatabase.releaseDirectory.tables).flatMap(table => table.constraints), historical)
  assert.deepEqual(upgradedDatabase.releases, database.releases)
  assert.equal(upgradedDatabase.releaseWrites, 1)
  assert.ok(final.controlIndependentReleaseReads >= 3)
  assert.deepEqual(final.unexpected, [])
  t.diagnostic('R01 PG16 named init commits=1 registrations=1, automatic-name upgrade commits=1 registrations=0, repeat commits=0, invalid constraint commits=0 readiness receipts=0')
})

test('both zero-order CLI installations carry their bound Web and tenant images through three dynamic openings', { timeout: 350_000 }, async t => {
  const keys = ['sandbox', 'second']
  const section8 = process.env.TEST_FIRST_OPEN_SECTION8 === '1'
  const nativeControlEnabled = process.env.TEST_FIRST_OPEN_NATIVE_CONTROL === '1'
  const nativeBaseline = process.env.TEST_FIRST_OPEN_NATIVE_BASELINE === '1' ? {
    archivePath: process.env.TEST_SECTION8_BASELINE_ARCHIVE, manifestPath: process.env.TEST_SECTION8_BASELINE_MANIFEST,
    pgRestorePath: process.env.TEST_SECTION8_PG_RESTORE, catalogPath: process.env.TEST_SECTION8_BASELINE_CATALOG,
  } : null
  if (nativeControlEnabled) assert.ok(section8)
  if (nativeBaseline) assert.ok(nativeControlEnabled && Object.values(nativeBaseline).every(Boolean))
  const verifyTenantIsolation = section8 || process.env.TEST_FIRST_OPEN_TENANT_ISOLATION === '1'
  if (verifyTenantIsolation) assert.ok(process.env.TEST_TENANT_BACKEND_ROOT, 'isolation acceptance requires the actual tenant backend')
  const targetDigest = async file => createHash('sha256').update(await readFile(file)).digest('hex')
  const results = await Promise.all(keys.map(async key => {
    const io = await scene(t)
    io.names[key] = await withPortableTenantRelease(openingTarget(io.names[key], true))
    const sandboxTestPayments = section8 && key === 'sandbox'
    if (sandboxTestPayments) {
      io.names[key].environment = 'aws-sandbox-ca-central-1'
      io.names[key].edge.tenantDomain = io.names[key].edge.zoneName
    } else {
      io.names[key].firstOpen.installation.tenantPayment = { mode: 'tenant-authorized' }
    }
    const keys = nativeControlEnabled && generateKeyPairSync('rsa', { modulusLength: 3072 })
    const nativeControl = keys ? {
      signingPublicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      signingPrivateKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    } : undefined
    if (nativeControl) io.names[key].firstOpen.installation.control.credentials.signingPublicKeySha256 = await sha256Hex(nativeControl.signingPublicKeyPem)
    io.names[key].firstOpen.installation.control.configurationSchemaSha256 = await sha256Hex(validateConfigurationSchema(
      nativeControl ? nativeControlTemplate.configurationSchema : { fields: [] }).data)
    const state = await io.read()
    const empty = state.environments[io.byName(key)]
    empty.datasets = []
    empty.databases = []
    await io.save(state)
    const { normal, foundationConfig } = await installFoundation(io, key, true)
    const control = 'prepare-platform-control.mjs'
    const controlConfig = await io.continueMaterials(foundationConfig, normal)
    const initialized = await io.apply(control, controlConfig, await io.plan(control, controlConfig))
    const receipt = initialized.controlReceipt
    assert.match(receipt.evidence.firstOpenLifecycleSha256, /^[a-f0-9]{64}$/)
    assert.equal(receipt.deploymentEnvironment.kind, sandboxTestPayments ? 'aws_sandbox' : 'aws_production')
    const bound = receipt.deploymentEnvironment.firstOpenEnvironment
    await installSimulatedOpeningIam(io, key, normal, bound)
    const config = await io.continueMaterials(controlConfig, normal, receipt)
    const web = await io.plan(deploy, config)
    assert.equal(web.manifest.details.foundation.action, 'noop')
    assert.equal(web.manifest.details.web.openingIam.webTask.arn, bound.webRoleArn)
    const published = await io.apply(deploy, config, web)
    assert.equal(published.outcome, 'DEPLOYED')
    let nativeFoundation
    if (nativeBaseline) {
      const configDoc = JSON.parse(await readFile(config, 'utf8'))
      const { scope } = readPermanentTarget(configDoc.target)
      const { request } = await createOfflineTransport({ config: configDoc, scope, operation: 'deploy', stateFile: io.statePath })
      const platform = await request('cloudformation', 'describe-stacks', { StackName: bound.platformStackId })
      const cell = await request('cloudformation', 'describe-stacks', { StackName: bound.cellStackId })
      const cellOriginal = await request('cloudformation', 'get-template', { StackName: bound.cellStackId, TemplateStage: 'Original' })
      nativeFoundation = { platform, cell, cellOriginal }
    }
    const before = await io.read()
    assert.equal(before.calls.filter(row => row.operation === 'cloudformation:execute-change-set').length, 3,
      'one platform/Cell infrastructure installation and one Web publication')
    const platform = before.environments[io.byName(key)].stacks.platform
    const task = platform.template.Resources.TaskDefinition.Properties
    assert.equal(task.TaskRoleArn, bound.webRoleArn)
    assert.equal(task.ContainerDefinitions[0].Image, normal.release.image)
    const variables = Object.fromEntries(task.ContainerDefinitions[0].Environment.map(row => [row.Name, row.Value]))
    assert.deepEqual(readFirstOpenEnvironment(variables), bound)
    assert.equal(variables.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED, 'true')
    assert.equal(before.environments[io.byName(key)].datasets.length, 0)
    const controlSim = before.environments[io.byName(key)].controlSim
    const tenantRelease = controlSim.releases?.find(record => record.id === receipt.tenantRelease?.id)
    if (section8) {
      assert.equal(controlSim.releases?.length, 1)
      assert.equal(await sha256Hex(tenantRelease), receipt.tenantRelease.sha256)
      assert.ok(controlSim.cellBinding?.parameters)
    }
    const targetFile = join(dirname(config), 'target.json')
    return { io, key, config, before, bound, targetFile, targetSha256: await targetDigest(targetFile),
      hosting: { variables, environmentKind: receipt.deploymentEnvironment.kind, secretNames: task.ContainerDefinitions[0].Secrets.map(row => row.Name),
        taskArn: published.runtime.taskArn, taskDefinitionArn: published.runtime.taskDefinitionArn,
        imageDigest: published.runtime.imageDigest, tenantRelease, section8, tenantStackParameters: controlSim.cellBinding.parameters,
        secretBindings: task.ContainerDefinitions[0].Secrets, ...(nativeControl && { nativeControl }),
        ...(nativeBaseline && { nativeBaseline, nativeFoundation }),
        ...(verifyTenantIsolation && { isolation: { config } }) } }
  }))
  assert.equal(results[0].hosting.imageDigest, results[1].hosting.imageDigest)
  assert.equal(results[0].bound.tenantImage.split('@')[1], results[1].bound.tenantImage.split('@')[1])
  const deployments = Object.fromEntries(results.map(row => [row.bound.region, row.hosting]))
  const webProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|WINDIR|PATH|TEMP|TMP|TEST_OPENSSL_EXECUTABLE|TEST_TENANT_BACKEND_ROOT)$/i.test(key)))
  const { stdout } = await exec(process.execPath, ['--experimental-strip-types', '--test', 'tests/first-open-web-child-process.test.mjs'],
    { cwd: root, windowsHide: true, env: { ...webProcessEnv,
      ...(nativeControlEnabled && { FIRST_OPEN_TEST_CLOCK_MS: String(Date.now()) }), FIRST_OPEN_TEST_DEPLOYMENTS: JSON.stringify(deployments),
      FIRST_OPEN_TEST_DEFAULT_START: join(root, 'ops/platform-hosting-v1/start.mjs') } }).catch(error => {
    throw Error(`Web subprocess exited ${error.code}\n${error.stdout ?? ''}\n${error.stderr ?? ''}`, { cause: error });
  })
  assert.match(stdout, /# fail 0/)
  if (!section8) assert.ok(stdout.includes('eu-west-1 tenant-payment-denied=6 runtime-secret-write=0 workload-stack-write=0 activation=0'))
  for (const { io, key, config, before, bound, targetFile, targetSha256, hosting } of results) {
    assert.ok(stdout.includes(`${bound.region} reused formal deployment ${hosting.taskDefinitionArn}`))
    const formalTenantHandlers = webProcessEnv.TEST_TENANT_BACKEND_ROOT ? 3 : 0
    assert.ok(stdout.includes(`${bound.region} purchase-http=3 approval-snapshot=3 cross-environment-write=0 formal-tenant-handler=${formalTenantHandlers}`))
    const testPayments = section8 && key === 'sandbox'
    assert.ok(stdout.includes(testPayments ? `${bound.region} sandbox-test-payment=3 exact-version-read=3 runtime-secret-write=3`
      : `${bound.region} authorized-tenant-payment=3 exact-version-read=3 runtime-secret-write=3`))
    const regressions = testPayments ? ['R09', 'R11', 'R12', 'R13'] : ['R06', 'R07', 'R08', 'R09', 'R11', 'R12', 'R13']
    if (section8) for (const regression of regressions) {
      assert.ok(stdout.includes(`${bound.region} ${regression} `), `missing ${bound.region} ${regression} evidence`)
    }
    if (nativeBaseline) {
      assert.ok(stdout.includes(`${bound.region} native-baseline restores=3 profile-verifications=3 commits=3 independent-readbacks=3`))
      assert.ok(stdout.includes(`${bound.region} expired-tenant-tls tenant=B expired-ms=1000 source-unhealthy=1 source-zero-running=1 candidate-unknown=pending management-http=503,200,200 generated=1 staged=1 published=1 scoped-role-updates=2 stale-pin-rejected=1 C-probed-during-outage=1 B/C-probed=2`))
      const [stopped, pages] = bound.region === 'ca-central-1' ? [101, 2] : [301, 4]
      assert.ok(stdout.includes(`${bound.region} expired-tenant-tls stopped=${stopped} pages-per-scan=${pages} batches-per-scan=${pages} scans=`))
    }
    if (section8) {
      assert.ok(stdout.includes(`${bound.region} ninth distinct paid order activated after 60 minutes`))
      assert.ok(stdout.includes(`${bound.region} lifecycle-wait 54:59 approved and activated once`))
    }
    if (verifyTenantIsolation) {
      assert.ok(stdout.includes(`${bound.region} tenant-isolation A-open-failed=1 A-retired=1 B/C-probed-after-failure=2 B/C-probed-after-retirement=2 swaps=6 unauthorized-writes=0`))
    }
    assert.equal(await targetDigest(targetFile), targetSha256)
    const after = await io.read()
    assert.deepEqual(after.environments[io.byName(key)].stacks, before.environments[io.byName(key)].stacks)
    assert.deepEqual(writes(after), writes(before))
    const repeated = await io.plan(deploy, config)
    assert.equal(repeated.manifest.details.web.action, 'noop')
    assert.deepEqual(writes(await io.read()), writes(before))
    t.diagnostic(`${bound.region} platform apply 1 Web release, target ${targetSha256}, platform/Cell and Web task unchanged during openings, replan noop`)
  }
  t.diagnostic(`fixed images web=${results[0].hosting.imageDigest} tenant=${results[0].bound.tenantImage.split('@')[1]}`)
  for (const row of stdout.split(/\r?\n/).filter(row => row.startsWith('# ca-central-1:') || row.startsWith('# eu-west-1:') ||
    row.includes('dynamically paid orders') || row.includes('reused formal deployment') || row.includes('ninth distinct paid order') ||
    row.includes('formal-tenant-handler=') || row.includes('authorized-tenant-payment=') ||
    row.includes('tenant-payment-denied=') || row.includes('sandbox-test-payment=') || row.includes('tenant-isolation') || row.includes('lifecycle-orders') ||
    row.includes('lifecycle-isolation') || row.includes('lifecycle-wait') || row.includes('native-baseline') || row.includes('expired-tenant-tls') ||
    /# [a-z]+-[a-z]+-\d R\d\d\b/.test(row))) t.diagnostic(row.slice(2))
})
