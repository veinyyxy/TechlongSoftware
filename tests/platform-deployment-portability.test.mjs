import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'
import { checkIngress, ingressPolicy } from '../ops/platform-hosting-v1/ingress.mjs'
import { serverOptions } from '../ops/platform-hosting-v1/contract.mjs'
import { readPlatformStripe } from '../lib/payments/platform-stripe-config.ts'
import { createRdsPostgresDatabase } from '../db/postgres-rds.ts'
import { CONTROL_RECEIPT_SCHEMA, controlReceiptScope } from '../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs'
import { permanentPurchaseDigest, stripeBillingMigrations } from '../ops/platform-hosting-deploy-v1/permanent-purchase.mjs'
import { deployedStripe } from '../ops/platform-hosting-deploy-v1/platform-stripe-preparation.mjs'
import { OWNER_TAG, platformStripePins, readPermanentTarget, TARGET_SCHEMA } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { renderFoundationWebExecutionPolicy, renderPermanentFirstOpenIamCandidate } from '../ops/aws-sandbox/first-open-web-iam-candidate.mjs'
import { planFirstOpenRds0014 } from '../scripts/apply-reviewed-first-open-rds-0014.ts'
import { readFirstOpenEnvironment } from '../ops/platform-hosting-v1/first-open-environment.ts'
import { sha256Hex } from '../lib/deployments/execution/hash.ts'
import { validateConfigurationSchema } from '../lib/templates/validation.ts'
import { createOfflineTransport, gatewayPolicy, modelControlBaselineTables } from './fixtures/platform-portable-aws.mjs'
import { importDatabase, importHistoricalTables, importIncidentDatabase } from './fixtures/platform-control-import-db.mjs'
import { controlHistory, controlHistoryFaults, controlHistoryReadback } from './fixtures/platform-control-history-sql.mjs'
import { newMockState, regionalCa } from './fixtures/platform-foundation-prepare-aws.mjs'
import { pg16ReleaseConstraints } from './fixtures/pg16-release-directory.mjs'
import { withPortableTenantRelease } from './fixtures/platform-portable-tenant-release.mjs'
import { nativeControlTemplate } from './fixtures/separated-first-open-http.mjs'
import { resolvePortableWebTaskSecrets } from './fixtures/platform-portable-web-secrets.mjs'
import { observeWebReadiness, readinessEnvironment } from './fixtures/stripe-web-readiness.mjs'
import { verifyPermanentTenantRelease } from '../ops/platform-hosting-deploy-v1/permanent-release-catalog.mjs'
import { firstOpenRdsControlGrantPlan, writerLifecycleClaimRead } from '../ops/aws-sandbox/first-open-rds-control-grants.mjs'
import { createEcsFirstOpenControlPorts } from '../lib/deployments/execution/ecs-first-open-runtime.ts'
import { CLAIM_FIRST_ONBOARDING } from '../lib/deployments/first-onboarding.ts'
import { cycleFixture } from './instance-release-cycle-fixture.ts'
import { readbackFaults } from './fixtures/first-open-entitlement-readback.mjs'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/platform-portable-aws.mjs', import.meta.url))
const prepareAdapter = fileURLToPath(new URL('./fixtures/platform-foundation-prepare-aws.mjs', import.meta.url))
const deleteMaterialsAdapter = fileURLToPath(new URL('./fixtures/platform-delete-materials-full-aws.mjs', import.meta.url))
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
  async function run(file, args, expected = 0, extraEnv = {}) {
    const accepted = Array.isArray(expected) ? expected : [expected]
    try {
      const { stdout } = await exec(process.execPath, ['--experimental-strip-types', repo + file, ...args], {
        cwd: root, env: { ...process.env, TECHLONG_PORTABILITY_TEST_STATE: statePath, TECHLONG_DELETE_MATERIALS_TEST_STATE: statePath, ...extraEnv },
        maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      })
      assert.ok(accepted.includes(0), stdout)
      return JSON.parse(stdout)
    } catch (error) {
      if (expected === 77 && error.code === 77) return null
      if (!accepted.includes(error.code)) {
        const output = error.stdout?.trim() || error.stderr?.trim() || 'null'
        let result
        try { result = JSON.parse(output) } catch { throw Error(file + ' ' + args[0] + ' exited ' + error.code + '\n' + output) }
        const facts = result?.manifest?.details ?? result
        throw new Error(`${file} ${args[0]} exited ${error.code} instead of ${expected}\n${JSON.stringify({
          code: facts?.code, outcome: facts?.outcome, blockers: facts?.blockers ?? facts?.summary?.阻塞, remaining: facts?.remaining?.map(row =>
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
    if (raw.stripe?.enabled) assert.equal(plan.stripe.costs.newSecrets, 2)
    const prepared = await runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, '--apply', '--approve', plan.approval)
    assert.equal(prepared.outcome, 'FOUNDATION_PREPARE_READY')
    const built = await runNpm(folder, 'foundation:config')
    assert.equal(built.outcome, 'FOUNDATION_CONFIG_READY')
    const config = JSON.parse(await readFile(built.output, 'utf8'))
    assert.deepEqual(config.foundationPreparation.resources, prepared.resources)
    const provider = JSON.parse(await readFile(join(folder, 'provider-state.json'), 'utf8'))
    const deployment = await read()
    const environment = deployment.environments[readPermanentTarget(config.target).names.platform]
    if (provider.stripeSecrets) environment.stripeSecrets = provider.stripeSecrets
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
  const bootstrapMaterials = async ({ region = 'eu-west-1', domain = 'console.bootstrap.example.net', tenantDomain = 'bootstrap.example.net' } = {}) => {
    const folder = join(dir, 'four-input-materials')
    const plan = await runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, '--region', region,
      '--domain', domain, '--tenant-domain', tenantDomain)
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
  const toolNpm = async (script, folder, args = [], expected = 0) => {
    try {
      const { stdout } = await exec(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'run', '--silent', script, '--', folder,
        '--offline-adapter', adapter, ...args], { cwd: root, windowsHide: true, env: { ...process.env, TECHLONG_PORTABILITY_TEST_STATE: statePath,
        ...(script === 'foundation:import-data' && { TECHLONG_CONTROL_IMPORT_SOURCE_URL:'postgres://test_read:neon-fixture-secret@synthetic.neon.tech/neondb?sslmode=require' }) }, maxBuffer: 4 * 1024 * 1024 })
      assert.equal(expected, 0, stdout)
      return JSON.parse(stdout)
    } catch (error) {
      if (error.code !== expected) {
        const failures = Object.values((await read()).environments).map(env => env.controlHistorySqlError).filter(Boolean)
        throw Error(`${script} exited ${error.code}: ${error.stdout || error.stderr || error.message} ${failures.join(', ')}`)
      }
      if (expected === 77) return null
      return JSON.parse(error.stdout?.trim() || error.stderr)
    }
  }
  const controlNpm = (folder, args, expected) => toolNpm('foundation:control', folder, args, expected)
  const initNpm = (folder, args, expected) => toolNpm('foundation:init', folder, args, expected)
  const stripeStatusNpm = folder => toolNpm('foundation:stripe-status', folder, ['--json'])
  const importNpm = (folder, args, expected) => toolNpm('foundation:import-data', folder, args, expected)
  return { names, targets, byName, initial, read, save, materials, prepareMaterials, bootstrapMaterials, continueMaterials, plan, apply, fault, statePath, controlNpm, initNpm, stripeStatusNpm, importNpm, run, runNpm }
}

async function syntheticReceipt(raw, state) {
  const { scope, rds } = readPermanentTarget(raw)
  const migrationBinding = { host: state.host, databaseOid: '16414', migratorRoleOid: '17734', approvedUntil: '2026-12-31T12:00:00.000Z' }
  const { plan, planSha256 } = await planFirstOpenRds0014(migrationBinding, { region: scope.region, instanceId: rds.identifier, caSha256: rds.ca.sha256 })
  const receipt = { schema: CONTROL_RECEIPT_SCHEMA, scope: controlReceiptScope(scope), stackId: state.stackIds.platform, database: 'techlong_control',
    instance: { identifier: rds.identifier, resourceId: state.dbi, host: state.host, port: 5432, engineVersion: '16.14' },
    logins: raw.control.logins, migrationBinding, migration: { outcome: 'applied', planSha256, migration: [plan.migration.filename, plan.migration.checksum] },
    evidence: { databaseSwitchSha256: hash('synthetic control cutover'), migration0014ReadbackSha256: hash('synthetic ledger readback'),
      secretBindingsSha256: hash(raw.control.logins) }, record }
  const { controlApprovedLedger } = await import('../ops/platform-hosting-deploy-v1/prepare-platform-control.mjs')
  const { webAdminReadinessDigest } = await import('../ops/platform-hosting-deploy-v1/permanent-admin-acl.mjs')
  const ledger = await controlApprovedLedger(readPermanentTarget(raw), state.host)
  receipt.evidence.controlLedgerSha256 = hash(ledger)
  receipt.evidence.controlLedgerVersion = ledger.at(-1).filename
  receipt.evidence.webAdminAclSha256 = await webAdminReadinessDigest(receipt, ledger)
  return receipt
}

const deploy = 'deploy.mjs', retire = 'delete-platform.mjs'
const writes = state => state.calls.filter(row => !/:(?:describe|get|head|list|simulate|batch-get)-/.test(row.operation))

async function inspectModeledHistory(io, config, scope) {
  const { connectControl } = await createOfflineTransport({ config, scope, operation: 'history-readback', stateFile: io.statePath })
  const client = await connectControl({ role: 'techlongadmin', host: config.target.control.host, database: 'techlong_control' })
  try {
    await client.query('BEGIN READ ONLY')
    const { rows: [{ tables }] } = await client.query('SELECT tables FROM offline_control_history')
    await client.query('ROLLBACK')
    return tables
  } finally { await client.end() }
}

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
  return { normal, foundation, foundationConfig, foundationPreparation, parked }
}

async function initializePreparedControl(io, key, { normal, foundationConfig, foundation, parked }) {
  const folder = dirname(foundationConfig)
  await writeFile(join(folder, 'foundation.plan.json'), JSON.stringify(foundation.manifest))
  await mkdir(join(folder, 'evidence'))
  await writeFile(join(folder, 'evidence', basename(parked.evidence)), await readFile(parked.evidence))
  const state = await io.read()
  const environment = state.environments[io.byName(key)]
  environment.privateInit = { releaseImages: [{ imageDigest: normal.release.image.split('@')[1],
    imageTags: [`sha-${normal.release.sourceCommit}-12345`] }] }
  environment.controlFoundation = { secrets: {}, master: {
    ARN: `arn:aws:secretsmanager:${normal.region}:${normal.account}:secret:rds!db-${environment.dbi}-abc001`,
    Name: 'rds!db-' + environment.dbi, OwningService: 'rds', VersionIdsToStages: { [snapshotId(22)]: ['AWSCURRENT'] },
    value: JSON.stringify({ username: 'techlongadmin', password: 'synthetic-master-credential-only-%@' }),
  } }
  await io.save(state)
  await io.controlNpm(folder)
  await io.controlNpm(folder, ['--apply'])
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  return { controlConfig: join(folder, 'deploy-control.json'), normal: JSON.parse(await readFile(join(folder, 'target.json'), 'utf8')),
    receipt: JSON.parse(await readFile(join(folder, 'control-readiness.json'), 'utf8')) }
}

function seedDeployedPreparationInventory(provider, instance, target, keyArn, runtime) {
  const network = target.network
  provider.basePolicies = instance.foundationBase.policies
  provider.bootstrapStacks = Object.entries(instance.stacks).map(([side, row]) => ({
    StackId: instance.stackIds[side], StackName: instance.stackIds[side].split('/')[1], StackStatus: row.status,
    ...(row.role && { RoleARN: row.role }), Tags: row.tags, Outputs: [{ OutputKey: 'FirstOpenSharedVpcId', OutputValue: network.vpcId }],
  }))
  provider.bootstrapTemplates = Object.fromEntries(Object.entries(instance.stacks).map(([side, row]) => [instance.stackIds[side], row.template]))
  if (runtime) {
    const { serviceArn, taskDefinitionArn } = runtime
    provider.webBindings = { Cluster: serviceArn.replace(':service/', ':cluster/').split('/').slice(0,-1).join('/'),
      Service: serviceArn, TaskDefinition: taskDefinitionArn }
    provider.webService = { serviceArn, serviceName: serviceArn.split('/').at(-1), taskDefinition: taskDefinitionArn, status: 'ACTIVE', desiredCount: 1, runningCount: 1,
      pendingCount: 0, deployments: [{ rolloutState: 'COMPLETED' }] }
    provider.webTask = { taskArn: runtime.taskArn, taskDefinitionArn, lastStatus: 'RUNNING', group: 'service:' + provider.webService.serviceName }
    const props = instance.stacks.platform.template.Resources.TaskDefinition.Properties
    const container = props.ContainerDefinitions[0]
    Object.assign(provider.webTask, { clusterArn: provider.webBindings.Cluster,
      containers: [{ lastStatus: 'RUNNING', imageDigest: container.Image.split('@')[1] }] })
    provider.webDefinition = { taskDefinitionArn, status: 'ACTIVE', executionRoleArn: props.ExecutionRoleArn, containerDefinitions: [{
      name: 'web', image: container.Image, environment: container.Environment.map(({ Name: name, Value: value }) => ({ name, value })),
      secrets: container.Secrets.map(({ Name: name, ValueFrom: valueFrom }) => ({ name, valueFrom })),
    }] }
  }
  provider.bootstrapResources = Object.entries(instance.stacks.platform.template.Resources)
    .filter(([name, row]) => instance.physical[name] && ['AWS::EC2::Subnet','AWS::EC2::RouteTable'].includes(row.Type))
    .map(([name, row]) => ({ LogicalResourceId: name, PhysicalResourceId: instance.physical[name], ResourceType: row.Type }))
  provider.subnets = provider.bootstrapResources.filter(row => row.ResourceType === 'AWS::EC2::Subnet').map(row => {
    const name = row.LogicalResourceId
    const pair = name.includes('Application') ? network.publicSubnets : network.databaseSubnets
    const { cidrBlock, availabilityZone } = pair[name.endsWith('A') ? 0 : 1]
    return { SubnetId: row.PhysicalResourceId, VpcId: network.vpcId, CidrBlock: cidrBlock, AvailabilityZone: availabilityZone, State: 'available' }
  })
  provider.routeTables = [{ RouteTableId: network.applicationRouteTableId ?? instance.physical.FirstOpenSharedApplicationRouteTable,
    VpcId: network.vpcId, Associations: [], Routes: [{ DestinationCidrBlock: '0.0.0.0/0', GatewayId: network.internetGatewayId, State: 'active' }] }]
  provider.bootstrapDb = { DBInstanceIdentifier: target.rds.identifier, StorageEncrypted: true, KmsKeyId: keyArn }
  if (target.rds.kmsMode === 'aws-managed-default') {
    provider.key = { Arn: keyArn, KeyId: keyArn.split('/').at(-1), AWSAccountId: target.account,
      Enabled: true, KeyState: 'Enabled', KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', KeyManager: 'AWS' }
    provider.keyAlias = 'alias/aws/rds'
  }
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

test('A03 A04 foundation preparation rejects changing a live Stripe environment without local history', async t => {
  const io = await scene(t)
  const configure = io.names.second
  const folder = dirname(await io.materials(configure))
  const target = { ...configure, mode: 'update', stackIds: io.targets.second.stackIds }
  const { scope, names } = readPermanentTarget(target)
  const arn = service => `arn:aws:${service}:${scope.region}:${scope.account}:`
  const taskDefinitionArn = arn('ecs') + 'task-definition/' + names.taskFamily + ':7'
  const serviceArn = arn('ecs') + 'service/' + names.cluster + '/' + names.service
  const clusterArn = arn('ecs') + 'cluster/' + names.cluster
  const makePin = (name, key) => arn('secretsmanager') + `secret:review/mock-${name}-abc123:${key}::${snapshotId(61)}`
  const environment = [{ name: 'TECHLONG_PLATFORM_STRIPE_ENABLED', value: 'true' }, { name: 'TECHLONG_PLATFORM_STRIPE_MODE', value: 'live' }]
  const secrets = [{ name: 'STRIPE_SECRET_KEY', valueFrom: makePin('api', 'secret_key') },
    { name: 'STRIPE_WEBHOOK_SECRET', valueFrom: makePin('hook', 'webhook_secret') }]
  const container = { Name: 'web', Image: target.release.image, Environment: environment.map(({ name, value }) => ({ Name: name, Value: value })),
    Secrets: secrets.map(({ name, valueFrom }) => ({ Name: name, ValueFrom: valueFrom })) }
  const providerFile = join(folder, 'provider-state.json')
  const provider = newMockState({
    bootstrapStacks: ['platform','cell'].map(side => ({ StackName: names[side], StackId: target.stackIds[side],
      StackStatus: 'UPDATE_COMPLETE', RoleARN: target.roles[side] })),
    bootstrapTemplates: { [target.stackIds.platform]: { Resources: {
      Service: { Type: 'AWS::ECS::Service', Properties: { ServiceName: names.service } },
      TaskDefinition: { Type: 'AWS::ECS::TaskDefinition', Properties: { ExecutionRoleArn: target.roles.webExecution, ContainerDefinitions: [container] } },
    } } },
    webBindings: { Cluster: names.cluster, Service: serviceArn, TaskDefinition: taskDefinitionArn },
    webService: { serviceArn, serviceName: names.service, taskDefinition: taskDefinitionArn, status: 'ACTIVE', runningCount: 1,
      desiredCount: 1, pendingCount: 0, deployments: [{ rolloutState: 'COMPLETED' }] },
    webDefinition: { taskDefinitionArn, executionRoleArn: target.roles.webExecution, status: 'ACTIVE',
      containerDefinitions: [{ name: 'web', image: target.release.image, environment, secrets }] },
    webTask: { taskArn: arn('ecs') + `task/${names.cluster}/${'a'.repeat(32)}`, clusterArn,
      taskDefinitionArn, group: `service:${names.service}`, lastStatus: 'RUNNING', desiredStatus: 'RUNNING',
      containers: [{ name: 'web', lastStatus: 'RUNNING', imageDigest: target.release.image.split('@')[1] }] },
  })
  await writeFile(providerFile, JSON.stringify(provider))
  for (const [stripe, code] of [[{ enabled: true, mode: 'test', publishableKey: 'pk_test_audit_synthetic' }, 'STRIPE_ACTIVE_MODE_CHANGE_REQUIRES_DRAIN'],
    [undefined, 'STRIPE_ACTIVE_CONFIGURATION_REMOVED']]) {
    await writeFile(join(folder, 'target.json'), JSON.stringify({ ...target, stripe }))
    await assert.rejects(io.runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter), error =>
      (error.stdout + error.stderr).includes(code))
    const persisted = JSON.parse(await readFile(providerFile))
    assert.deepEqual(persisted.writes, [])
    assert.deepEqual(persisted.webDefinition, provider.webDefinition)
  }
})

function mockStripeWeb(target) {
  const { scope, names } = readPermanentTarget(target)
  const ecs = `arn:aws:ecs:${scope.region}:${scope.account}:`
  const clusterArn = ecs + 'cluster/' + names.cluster
  const serviceArn = ecs + `service/${names.cluster}/${names.service}`
  const taskDefinitionArn = ecs + `task-definition/${names.taskFamily}:1`
  const { secretKey, webhookSecret, mode, publishableKey } = target.stripe
  const secrets = Object.entries({ STRIPE_SECRET_KEY: secretKey, STRIPE_WEBHOOK_SECRET: webhookSecret })
    .map(([name, pin]) => ({ name, valueFrom: `${pin.arn}:${pin.jsonKey}::${pin.versionId}` }))
  const environment = Object.entries({ TECHLONG_PLATFORM_STRIPE_ENABLED: 'true', TECHLONG_PLATFORM_STRIPE_MODE: mode,
    STRIPE_PUBLISHABLE_KEY: publishableKey }).map(([name, value]) => ({ name, value }))
  const image = target.release.image
  return { webBindings: { Cluster: clusterArn, Service: serviceArn, TaskDefinition: taskDefinitionArn },
    webDefinition: { taskDefinitionArn, executionRoleArn: target.roles.webExecution, status: 'ACTIVE',
      containerDefinitions: [{ name: 'web', image, environment, secrets }] },
    webService: { clusterArn, serviceArn, serviceName: names.service, taskDefinition: taskDefinitionArn, status: 'ACTIVE',
      desiredCount: 1, runningCount: 1, pendingCount: 0, deployments: [{ rolloutState: 'COMPLETED' }] },
    webTask: { taskArn: ecs + `task/${names.cluster}/${'a'.repeat(32)}`, clusterArn, taskDefinitionArn,
      group: `service:${names.service}`, desiredStatus: 'RUNNING', lastStatus: 'RUNNING',
      containers: [{ name: 'web', lastStatus: 'RUNNING', imageDigest: image.split('@')[1] }] } }
}

async function orphanStripeWebFixture(t) {
  const io = await scene(t)
  const key = 'second'
  io.names[key].stripe = { enabled: true, mode: 'test', publishableKey: 'pk_test_orphan_web_synthetic' }
  const { normal, foundationConfig } = await installFoundation(io, key, true)
  const folder = dirname(foundationConfig)
  const receiptName = 'foundation-prepare.receipt.json'
  const receipt = await readFile(join(folder, receiptName))
  const initialProvider = JSON.parse(await readFile(join(folder, 'provider-state.json')))
  initialProvider.webClusterPresent = true
  const instance = (await io.read()).environments[readPermanentTarget(normal).names.platform]
  seedDeployedPreparationInventory(initialProvider, instance, normal, normal.rds.kmsKeyArn)
  const platform = initialProvider.bootstrapTemplates[normal.stackIds.platform].Resources
  assert.ok(platform.Cluster)
  assert.equal(platform.Service, undefined)
  assert.equal(platform.TaskDefinition, undefined)
  const web = mockStripeWeb(normal)
  const activeStripe = deployedStripe(web.webDefinition.containerDefinitions[0])
  assert.equal(activeStripe.mode, 'test')
  const oldPins = Object.values(activeStripe.pins)
  assert.equal(oldPins.length, 2)
  const role = normal.roles.webExecution.split('/').at(-1)
  const held = provider => oldPins.filter(pin => provider.basePolicies[role]?.TechlongPlatformFoundation?.Statement.some(row =>
    row.Action === 'secretsmanager:GetSecretValue' && row.Resource === pin.arn &&
    [row.Condition.StringEquals['secretsmanager:VersionId']].flat().includes(pin.versionId))).length
  assert.equal(held(initialProvider), 2)
  const scenario = async (label, stripe, overrides = {}) => {
    const dir = join(dirname(folder), `orphan-${label}`)
    await mkdir(dir)
    const statePath = join(dir, 'provider-state.json')
    const targetPath = join(dir, 'target.json')
    const run = (...args) => io.runNpm(dir, 'foundation:prepare', '--offline-adapter', prepareAdapter, ...args)
      .catch(error => JSON.parse(error.stdout?.trim() || error.stderr))
    const readState = async () => JSON.parse(await readFile(statePath))
    await writeFile(targetPath, JSON.stringify({ ...normal, stripe }))
    await writeFile(join(dir, receiptName), receipt)
    await writeFile(statePath, JSON.stringify({ ...initialProvider, ...overrides }))
    return { run, readState, save: state => writeFile(statePath, JSON.stringify(state)),
      sameReceipt: async () => receipt.equals(await readFile(join(dir, receiptName))) }
  }
  return { scenario, web, initialProvider, held, stripe: normal.stripe,
    live: { enabled: true, mode: 'live', publishableKey: 'pk_live_orphan_web_synthetic' } }
}

test('P1 update rejects an orphan Stripe Web before preview or approved apply can change its pins', { timeout: 180_000 }, async t => {
  const { scenario, web, held, live } = await orphanStripeWebFixture(t)
  const results = []
  for (const [label, stripe, afterReview] of [['remove', undefined, false], ['test-to-live', live, false],
    ['appeared-after-preview-remove', undefined, true], ['appeared-after-preview-test-to-live', live, true]]) {
    const { run, readState, save, sameReceipt } = await scenario(label, stripe, afterReview ? {} : web)
    const beforePreview = await readState()
    const preview = await run()
    const afterPreview = await readState()
    if (afterReview) {
      assert.equal(preview.outcome, 'FOUNDATION_PREPARE_PLAN')
      assert.deepEqual(preview.issues, [])
      await save({ ...afterPreview, ...web })
    }
    const apply = preview.approval ? await run('--apply', '--approve', preview.approval) : null
    const after = await readState()
    const writes = after.writes.slice(beforePreview.writes.length)
    const ecsReads = calls => calls.filter(action => action.startsWith('ecs:')).length
    const result = { label, preview: preview.outcome, previewCode: preview.code ?? null,
      previewEcsReads: ecsReads(afterPreview.calls.slice(beforePreview.calls.length)), apply: apply?.outcome ?? null,
      applyCode: apply?.code ?? null, applyEcsReads: ecsReads(after.calls.slice(afterPreview.calls.length)),
      writes: { iam: writes.filter(action => action.startsWith('iam:')).length,
        secrets: writes.filter(action => /^(secretsmanager|stripe):/.test(action)).length,
        cloudFormation: writes.filter(action => action.startsWith('cloudformation:')).length,
        ecs: writes.filter(action => action.startsWith('ecs:')).length, total: writes.length },
      originalPinsHeld: held(after), sameService: hash(after.webService) === hash(web.webService),
      sameTask: hash(after.webTask) === hash(web.webTask), originalReceipt: await sameReceipt() }
    results.push({ result, afterReview })
    t.diagnostic('P1 UPDATE WEB ' + JSON.stringify(result))
  }
  for (const { result, afterReview } of results) {
    assert.equal(afterReview ? result.applyCode : result.previewCode, 'UPDATE_WEB_SERVICE_OCCUPIED', result.label)
    assert.ok((afterReview ? result.applyEcsReads : result.previewEcsReads) > 0, result.label)
    assert.deepEqual(result.writes, { iam: 0, secrets: 0, cloudFormation: 0, ecs: 0, total: 0 })
    assert.equal(result.originalPinsHeld, 2)
    assert.ok(result.sameService && result.sameTask && result.originalReceipt)
  }
})

test('P1 update scopes the Web inventory and rechecks it before and between approved writes', { timeout: 180_000 }, async t => {
  const { scenario, web, initialProvider, held, live, stripe } = await orphanStripeWebFixture(t)
  const task = web.webTask
  const occupied = 'UPDATE_WEB_SERVICE_OCCUPIED'
  const serviceUnconfirmed = 'STRIPE_RUNNING_SERVICE_UNCONFIRMED'
  const taskUnconfirmed = 'STRIPE_RUNNING_TASK_UNCONFIRMED'
  const unrelated = { ...task, taskArn: task.taskArn.replace(/a{32}$/, 'b'.repeat(32)),
    group: 'service:unrelated-tenant', taskDefinitionArn: task.taskDefinitionArn.replace(/\/[^/:]+:/, '/unrelated-tenant:') }
  const stopped = { ...task, desiredStatus: 'STOPPED', lastStatus: 'STOPPED' }
  const partialTemplates = structuredClone(initialProvider.bootstrapTemplates)
  partialTemplates[initialProvider.bootstrapStacks.find(row => row.StackName.endsWith('-platform')).StackId].Resources.Service = {
    Type: 'AWS::ECS::Service', Properties: { ServiceName: web.webService.serviceName } }
  for (const [label, change, expected] of [
    ['cluster-absent', { webClusterPresent: false }, null],
    ['cluster-empty', {}, null],
    ['terminal-task', { webTaskInventory: [stopped] }, null],
    ['unrelated-task', { webTaskInventory: [unrelated] }, null],
    ['running-task', { webTaskInventory: [task] }, occupied],
    ['starting-task', { webTaskInventory: [{ ...task, lastStatus: 'PENDING' }] }, occupied],
    ['stopping-task', { webTaskInventory: [{ ...stopped, lastStatus: 'STOPPING' }] }, occupied],
    ['detached-web-family', { webTaskInventory: [{ ...task, group: 'family:detached' }] }, occupied],
    ['service-draining', { webService: { ...web.webService, status: 'DRAINING' } }, occupied],
    ['service-zero', { webService: { ...web.webService, desiredCount: 0, runningCount: 0 } }, occupied],
    ['service-inactive', { webService: { ...web.webService, status: 'INACTIVE', desiredCount: 0, runningCount: 0 } }, occupied],
    ['service-other-cluster', { webService: { ...web.webService, clusterArn: web.webService.clusterArn + '-other' } }, serviceUnconfirmed],
    ['service-unknown-status', { webService: { ...web.webService, status: 'UNKNOWN' } }, serviceUnconfirmed],
    ['service-failures', { webServiceReply: { services: [], failures: [{ reason: 'MISSING', arn: 'foreign-service' }] } }, serviceUnconfirmed],
    ['service-malformed', { webServiceReply: null }, serviceUnconfirmed],
    ['service-appears-during-inventory', { appearWebOnRead: { action: 'ecs:list-tasks', remaining: 4,
      web: { webService: { ...web.webService, desiredCount: 0, runningCount: 0 } } } }, occupied],
    ['read-denied', { denyOnce: 'ecs:describe-services' }, 'AccessDeniedException'],
    ['running-page-incomplete', { webTaskListReply: { RUNNING: { nextToken: 'page-2' } } }, 'STRIPE_RUNNING_TASK_INVENTORY_INCOMPLETE'],
    ['stopped-page-incomplete', { webTaskListReply: { STOPPED: { nextToken: 'page-2' } } }, 'STRIPE_RUNNING_TASK_INVENTORY_INCOMPLETE'],
    ['task-description-failure', { webTaskInventory: [stopped], webTaskDescriptionReply: { tasks: [], failures: [{ arn: task.taskArn, reason: 'MISSING' }] } }, taskUnconfirmed],
    ['task-wrong-definition', { webTaskInventory: [{ ...task, taskDefinitionArn: unrelated.taskDefinitionArn }] }, taskUnconfirmed],
    ['task-wrong-account', { webTaskListReply: { RUNNING: { taskArns: [task.taskArn.replace(/:\d{12}:task\//, ':999999999999:task/')] } } }, taskUnconfirmed],
    ['task-wrong-group', { webTaskListReply: { RUNNING: { taskArns: [task.taskArn] } },
      webTaskDescriptionReply: { tasks: [{ ...task, group: unrelated.group }] } }, taskUnconfirmed],
    ['incomplete-stack-resources', { bootstrapTemplates: partialTemplates }, 'STRIPE_RUNNING_STACK_UNCONFIRMED'],
  ]) {
    const { run, readState, sameReceipt } = await scenario(label, undefined, change)
    const result = await run()
    const observed = await readState()
    assert.equal(result.code ?? null, expected, label)
    assert.equal(result.outcome, expected ? 'FOUNDATION_PREPARE_STOPPED' : 'FOUNDATION_PREPARE_PLAN', label)
    if (!expected) assert.deepEqual(result.issues, [])
    assert.deepEqual(observed.writes, initialProvider.writes, label)
    assert.equal(held(observed), 2, label)
    assert.ok(await sameReceipt(), label)
    t.diagnostic('P1 UPDATE BOUNDARY ' + JSON.stringify({ label, outcome: result.outcome, code: expected,
      ecsReads: observed.calls.slice(initialProvider.calls.length).filter(action => action.startsWith('ecs:')).length, writes: 0, originalPinsHeld: 2 }))
  }
  const empty = await scenario('cluster-empty-apply', stripe)
  const emptyPlan = await empty.run()
  assert.equal(emptyPlan.outcome, 'FOUNDATION_PREPARE_PLAN')
  assert.deepEqual(emptyPlan.issues, [])
  const beforeEmptyApply = await empty.readState()
  const emptyApply = await empty.run('--apply', '--approve', emptyPlan.approval)
  assert.equal(emptyApply.outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
  const afterEmptyApply = await empty.readState()
  assert.deepEqual(afterEmptyApply.writes, beforeEmptyApply.writes)
  assert.equal(held(afterEmptyApply), 2)
  t.diagnostic('P1 UPDATE BOUNDARY ' + JSON.stringify({ label: 'cluster-empty-apply', outcome: emptyApply.outcome,
    ecsReads: afterEmptyApply.calls.slice(beforeEmptyApply.calls.length).filter(action => action.startsWith('ecs:')).length, writes: 0, originalPinsHeld: 2 }))
  for (const [label, trigger, expectedWrites] of [
    ['appeared-before-first-write', { appearWebOnRead: { action: 'ecr:describe-repositories', remaining: 1, web } }, []],
    ['appeared-after-first-secret', { appearWebAfterStripeWrite: web }, ['stripe:create-secret']],
  ]) {
    const { run, readState, save, sameReceipt } = await scenario(label, live)
    const preview = await run()
    assert.equal(preview.outcome, 'FOUNDATION_PREPARE_PLAN')
    assert.deepEqual(preview.issues, [])
    const before = await readState()
    await save({ ...before, ...trigger })
    const result = await run('--apply', '--approve', preview.approval)
    assert.equal(result.code, occupied, label)
    const observed = await readState()
    assert.deepEqual(observed.writes.slice(before.writes.length), expectedWrites, label)
    assert.equal(held(observed), 2, label)
    assert.deepEqual(observed.basePolicies, before.basePolicies)
    assert.ok(await sameReceipt(), label)
    assert.deepEqual(result.completedOperations, expectedWrites.length ? [{ step: 'stripe-secret-secretKey', status: 'acknowledged' }] : [])
    t.diagnostic('P1 UPDATE BOUNDARY ' + JSON.stringify({ label, outcome: result.outcome, code: occupied,
      ecsReads: observed.calls.slice(before.calls.length).filter(action => action.startsWith('ecs:')).length, writes: expectedWrites, originalPinsHeld: 2 }))
  }
})

test('FIX01 stale install materials cannot change a running platform or pass an earlier empty-environment approval', { timeout: 120_000 }, async t => {
  const io = await scene(t)
  const key = 'second'
  const initial = { ...io.names[key], stripe: { enabled: true, mode: 'test', publishableKey: 'pk_test_install_guard_synthetic' } }
  const prepared = await io.prepareMaterials(initial)
  const folder = dirname(prepared.file)
  const targetPath = join(folder, 'target.json'), statePath = join(folder, 'provider-state.json')
  const readState = async () => JSON.parse(await readFile(statePath, 'utf8'))
  const run = (...args) => io.runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, ...args)
  const ready = await readState()
  const { names } = readPermanentTarget(prepared.target)
  const reviewed = await run()
  const runtime = mockStripeWeb(prepared.target)
  const { image, environment, secrets } = runtime.webDefinition.containerDefinitions[0]
  const stacks = ['platform','cell'].map(side => ({ StackName: names[side], StackId: io.targets[key].stackIds[side],
    StackStatus: 'CREATE_COMPLETE', RoleARN: prepared.target.roles[side] }))
  const active = { ...ready, ...runtime, bootstrapStacks: stacks,
    bootstrapTemplates: { [stacks[0].StackId]: { Resources: {
      Service: { Type: 'AWS::ECS::Service', Properties: { ServiceName: names.service } },
      TaskDefinition: { Type: 'AWS::ECS::TaskDefinition', Properties: { ExecutionRoleArn: prepared.target.roles.webExecution,
        ContainerDefinitions: [{ Name: 'web', Image: image,
          Environment: environment.map(({ name, value }) => ({ Name: name, Value: value })),
          Secrets: secrets.map(({ name, valueFrom }) => ({ Name: name, ValueFrom: valueFrom })) }] } },
    } } },
  }
  await writeFile(statePath, JSON.stringify(active))
  const lastReceipt = await readFile(join(folder, 'foundation-prepare.receipt.json'))
  const guard = async (name, operation, code = 'INSTALL_STACK_NAME_OCCUPIED') => {
    const before = await readState()
    await assert.rejects(operation, error => (error.stdout + error.stderr).includes(code))
    const after = await readState()
    assert.deepEqual(after.writes, before.writes)
    assert.deepEqual(after.basePolicies, before.basePolicies)
    assert.deepEqual(after.stripeSecrets, before.stripeSecrets)
    assert.deepEqual(await readFile(join(folder, 'foundation-prepare.receipt.json')), lastReceipt)
    assert.equal((await io.read()).calls.length, 0)
    const reads = after.calls.slice(before.calls.length).filter(call => call === 'cloudformation:describe-stacks').length
    t.diagnostic(`FIX01 ${name} ${code} stack-reads=${reads} iam=0 secrets=0 cfn=0 ecs=0`)
  }
  await guard('appeared-before-apply', () => run('--apply', '--approve', reviewed.approval))
  for (const [name, stripe] of [['removed', undefined], ['disabled', { enabled: false }],
    ['test-to-live', { enabled: true, mode: 'live', publishableKey: 'pk_live_install_guard_synthetic' }]]) {
    await writeFile(targetPath, JSON.stringify({ ...prepared.target, stripe }))
    await guard(name, () => run())
  }
  const beforeLive = await readState()
  const livePrepared = await io.prepareMaterials({ ...initial, stripe: { enabled: true, mode: 'live', publishableKey: 'pk_live_install_guard_synthetic' } })
  const liveState = JSON.parse(await readFile(join(dirname(livePrepared.file), 'provider-state.json')))
  const liveRuntime = mockStripeWeb(livePrepared.target)
  const liveContainer = liveRuntime.webDefinition.containerDefinitions[0]
  const liveStripe = deployedStripe(liveContainer)
  assert.equal(liveStripe.mode, 'live')
  assert.equal(liveStripe.publishableKey, livePrepared.target.stripe.publishableKey)
  assert.equal(initial.stripe.mode, 'test')
  assert.notEqual(liveStripe.mode, initial.stripe.mode)
  for (const [purpose, pin] of Object.entries(liveStripe.pins)) {
    const secret = Object.values(liveState.stripeSecrets).find(row => row.ARN === pin.arn)
    assert.ok(secret?.VersionIdsToStages[pin.versionId])
    assert.ok(secret.Tags.some(tag => tag.Key === 'techlong:stripe-purpose' && tag.Value === purpose))
    assert.ok(secret.Tags.some(tag => tag.Key === 'techlong:stripe-mode' && tag.Value === 'live'))
  }
  await writeFile(statePath, JSON.stringify({ ...beforeLive, ...liveRuntime, stripeSecrets: liveState.stripeSecrets, basePolicies: liveState.basePolicies,
    bootstrapTemplates: { [stacks[0].StackId]: { Resources: {
      ...beforeLive.bootstrapTemplates[stacks[0].StackId].Resources,
      TaskDefinition: { Type: 'AWS::ECS::TaskDefinition', Properties: { ExecutionRoleArn: livePrepared.target.roles.webExecution,
        ContainerDefinitions: [{ Name: 'web', Image: liveContainer.image,
          Environment: liveContainer.environment.map(({ name, value }) => ({ Name: name, Value: value })),
          Secrets: liveContainer.secrets.map(({ name, valueFrom }) => ({ Name: name, ValueFrom: valueFrom })) }] } },
    } } } }))
  await writeFile(targetPath, JSON.stringify({ ...prepared.target, stripe: initial.stripe }))
  await guard('live-to-test', () => run())
  const afterLive = await readState()
  t.diagnostic(`FIX01 live-to-test verified running=${liveStripe.mode} target=${initial.stripe.mode} pinnedSecrets=${Object.keys(liveStripe.pins).length}`)
  await writeFile(statePath, JSON.stringify({ ...beforeLive, calls: afterLive.calls }))
  const update = { ...prepared.target, mode: 'update', stackIds: io.targets[key].stackIds }
  for (const [name, stripe, code] of [['update-removed', undefined, 'STRIPE_ACTIVE_CONFIGURATION_REMOVED'],
    ['update-test-to-live', { enabled: true, mode: 'live', publishableKey: 'pk_live_install_guard_synthetic' }, 'STRIPE_ACTIVE_MODE_CHANGE_REQUIRES_DRAIN']]) {
    await writeFile(targetPath, JSON.stringify({ ...update, stripe }))
    await guard(name, () => run(), code)
  }
  await writeFile(targetPath, JSON.stringify({ ...update, stackIds: { ...update.stackIds,
    cell: update.stackIds.cell.replace(/[^/]+$/, snapshotId(102)) } }))
  await guard('mismatched-cell-id', () => run(), 'STRIPE_RUNNING_STACK_UNCONFIRMED')
  const present = await readState()
  await writeFile(statePath, JSON.stringify({ ...present, denyStackRead: true }))
  await writeFile(targetPath, JSON.stringify(prepared.target))
  await guard('stack-read-denied', () => run(), 'AccessDeniedException')
  await writeFile(statePath, JSON.stringify({ ...present, bootstrapStacks: [] }))
  await guard('orphan-service', () => run(), 'INSTALL_WEB_SERVICE_OCCUPIED')
  await writeFile(statePath, JSON.stringify({ ...present, bootstrapStacks: [], webService: undefined, webClusterPresent: true }))
  await guard('orphan-task', () => run(), 'INSTALL_WEB_SERVICE_OCCUPIED')
})

test('Stripe phase 2 CLI prepares fixed test/live secrets, resumes creation and rotates each purpose separately', { timeout: 180_000 }, async t => {
  const io = await scene(t)
  for (const [key, mode] of [['sandbox', 'test'], ['second', 'live']]) {
    await t.test(`${mode} preparation`, async () => {
      const folder = join(dirname(io.statePath), `stripe-${mode}`)
      await mkdir(folder)
      const targetPath = join(folder, 'target.json'), providerPath = join(folder, 'provider-state.json')
      const target = structuredClone(io.names[key])
      target.stripe = { enabled: true, mode, publishableKey: `pk_${mode}_synthetic_public` }
      Object.assign(target.edge, { hostedZoneId: null, certificateArn: null })
      target.rds.ca.sha256 = null
      Object.assign(target.rds.ca.pin, { arn: null, versionId: null })
      const read = async file => JSON.parse(await readFile(file, 'utf8'))
      const saveProvider = value => writeFile(providerPath, JSON.stringify(value))
      await writeFile(targetPath, JSON.stringify(target))
      await saveProvider(newMockState({ missingBase: ['webExecutionRole'] }))
      const run = (...args) => io.runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, ...args)
      const preview = await run()
      assert.equal(preview.stripe.costs.newSecrets, 2)
      assert.equal(preview.stripe.mode, mode)
      assert.equal(preview.stripe.webhookUrl, `https://${target.edge.domain}/api/stripe/webhook`)
      assert.equal(preview.stripe.dashboardEvents.length, 5)
      const apply = (...options) => run(...options, '--apply', '--approve', preview.approval)
      const stop = async (operation, code) => assert.rejects(operation, error =>
        String(error.stderr + error.stdout).includes(code) && !/(?:[rs]k_(?:test|live)_synthetic_|whsec_synthetic_)/.test(error.stderr + error.stdout))
      if (mode === 'test') {
        const fresh = await read(providerPath)
        await saveProvider({ ...fresh, stripeInputFailure: true })
        await stop(apply(), 'STRIPE_PRIVATE_INPUT_CANCELLED')
        assert.deepEqual((await read(providerPath)).writes, [])
        await saveProvider({ ...fresh, stripeWrongMode: true })
        await stop(apply(), 'STRIPE_PRIVATE_INPUT_INVALID')
        assert.deepEqual((await read(providerPath)).writes, [])
        await saveProvider({ ...fresh, stripeWriteFailure: 'webhookSecret' })
        await stop(apply(), 'STRIPE_SECRET_WRITE_UNCONFIRMED')
        assert.equal((await read(providerPath)).writes.filter(row => row === 'stripe:create-secret').length, 1)
      }
      assert.equal((await apply()).outcome, 'FOUNDATION_PREPARE_READY')
      const prepared = await read(targetPath)
      const provider = await read(providerPath)
      const ownedPins = platformStripePins(readPermanentTarget(prepared))
      assert.equal(ownedPins.length, 2)
      assert.notEqual(ownedPins[0].arn, ownedPins[1].arn)
      for (const pin of ownedPins) {
        assert.match(pin.versionId, /^[a-f0-9]{64}$/)
        const secret = Object.values(provider.stripeSecrets).find(row => row.ARN === pin.arn)
        assert.deepEqual(Object.keys(secret.versions[pin.versionId]), [pin.jsonKey])
      }
      assert.equal(provider.writes.filter(row => row === 'stripe:create-secret').length, 2)
      assert.equal((await apply()).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
      assert.deepEqual((await read(providerPath)).writes, provider.writes)
      const next = await run()
      assert.equal(next.stripe.costs.newSecrets, 0)
      assert.equal(next.stripe.costs.reusedSecrets, 2)
      if (mode === 'test') {
        for (const arn of [prepared.stripe.secretKey.arn.replace(prepared.account, '111122223333'),
          prepared.stripe.secretKey.arn.replace(prepared.region, 'us-west-2')]) {
          await writeFile(targetPath, JSON.stringify({ ...prepared, stripe: { ...prepared.stripe,
            secretKey: { ...prepared.stripe.secretKey, arn } } }))
          await stop(run(), 'stripe.secretKey')
          assert.deepEqual((await read(providerPath)).writes, provider.writes)
        }
        await writeFile(targetPath, JSON.stringify(prepared))
        const otherEnvironment = await read(providerPath)
        const api = Object.values(otherEnvironment.stripeSecrets).find(row => row.ARN === prepared.stripe.secretKey.arn)
        api.Tags.find(row => row.Key === 'techlong:foundation-owner').Value = 'different-environment'
        await saveProvider(otherEnvironment)
        await stop(run(), 'STRIPE_SECRET_BINDING_CHANGED')
        assert.deepEqual((await read(providerPath)).writes, provider.writes)
        await saveProvider(provider)
        for (const [field, other, option] of [['secretKey', 'webhookSecret', '--rotate-stripe-api'],
          ['webhookSecret', 'secretKey', '--rotate-stripe-webhook']]) {
          const before = await read(targetPath)
          const rotation = await run(option)
          assert.equal(rotation.stripe.entries[field].disposition, 'rotate')
          assert.equal(rotation.stripe.entries[other].disposition, 'reuse')
          assert.deepEqual([rotation.stripe.costs.newSecrets, rotation.stripe.costs.newSecretVersions], [0, 1])
          const failed = await read(providerPath)
          await saveProvider({ ...failed, stripeWriteFailure: rotation.stripe.entries[field].name, stripeInputGeneration: field })
          const rotate = () => run(option, '--apply', '--approve', rotation.approval)
          await stop(rotate(), 'STRIPE_SECRET_WRITE_UNCONFIRMED')
          assert.deepEqual(await read(targetPath), before)
          assert.deepEqual((await read(providerPath)).writes, failed.writes)
          assert.equal((await rotate()).outcome, 'FOUNDATION_PREPARE_READY')
          const after = await read(targetPath)
          assert.deepEqual(after.stripe[other], before.stripe[other])
          assert.deepEqual(after.stripe.previous[field], before.stripe[field])
          assert.equal(after.stripe[field].arn, before.stripe[field].arn)
          assert.notEqual(after.stripe[field].versionId, before.stripe[field].versionId)
          assert.deepEqual(after.control, before.control)
          assert.deepEqual(after.rds, before.rds)
          const state = await read(providerPath)
          const iamDocument = state.basePolicies[prepared.roles.webExecution.split('/').at(-1)].TechlongPlatformFoundation
          const statements = iamDocument.Statement
          assert.ok(statements.some(row => row.Action === 'secretsmanager:GetSecretValue' && row.Resource === after.stripe[field].arn &&
            [before.stripe[field].versionId, after.stripe[field].versionId].every(version =>
              row.Condition.StringEquals['secretsmanager:VersionId'].includes(version))))
          assert.equal((await rotate()).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
          assert.deepEqual((await read(providerPath)).writes, state.writes)
          const rollback = { ...after, stripe: { ...after.stripe, [field]: before.stripe[field],
            previous: { ...after.stripe.previous, [field]: after.stripe[field] } } }
          await writeFile(targetPath, JSON.stringify(rollback))
          const rollbackPlan = await run()
          assert.equal(rollbackPlan.stripe.entries[field].versionId, before.stripe[field].versionId)
          assert.equal((await run('--apply', '--approve', rollbackPlan.approval)).outcome, 'FOUNDATION_PREPARE_ALREADY_READY')
          assert.deepEqual((await read(providerPath)).writes, state.writes)
        }
      }
      const state = await read(providerPath)
      for (const filename of ['target.json', 'foundation-prepare.plan.json', 'foundation-prepare.receipt.json']) {
        assert.doesNotMatch(await readFile(join(folder, filename), 'utf8'), /(?:[rs]k_(?:test|live)_synthetic_|whsec_synthetic_)/)
      }
      const { loadDeleteMaterials } = await import('../ops/platform-hosting-deploy-v1/platform-delete-materials.mjs')
      const [api, webhook] = mode === 'test' ? ['stripeApiTest', 'stripeWebhookTest'] : ['stripeApiLive', 'stripeWebhookLive']
      const owned = await loadDeleteMaterials(folder)
      assert.deepEqual([owned.materials.created[api], owned.materials.created[webhook]], [preview.approval, preview.approval])
      const receiptPath = join(folder, 'foundation-prepare.receipt.json')
      const receipt = await read(receiptPath)
      await writeFile(receiptPath, JSON.stringify({ ...receipt, resources: { ...receipt.resources,
        [webhook]: { ...receipt.resources[webhook], ownership: 'shared' } } }))
      const mixed = await loadDeleteMaterials(folder)
      assert.equal(mixed.materials.created[api], preview.approval)
      assert.equal(mixed.materials.created[webhook], undefined)
      t.diagnostic(`${mode} Stripe Secret creates=2; versions=${state.writes.filter(row => row === 'stripe:put-version').length}`)
    })
  }
})

test('Stripe phase 2 CLI publishes standalone Stripe, checks status and blocks shutdown until payments drain', { timeout: 600_000 }, async t => {
  const io = await scene(t)
  const key = 'sandbox'
  const target = io.names[key], platform = io.byName(key)
  delete target.control
  target.stripe = { enabled: true, mode: 'test', publishableKey: 'pk_test_standalone_synthetic' }
  const installed = await installFoundation(io, key, true)
  io.names[key] = installed.normal
  const { normal, controlConfig } = await initializePreparedControl(io, key, installed)
  const folder = dirname(controlConfig)
  const config = join(folder, 'deploy-web-standalone.json')
  await io.runNpm(folder, 'foundation:config', '--web', '--out', config)
  assert.equal((await io.stripeStatusNpm(folder)).issues[0].code, 'STRIPE_WEB_NOT_DEPLOYED')
  const plan = await io.plan(deploy, config)
  const initialWeb = await io.apply(deploy, config, plan)
  assert.equal(initialWeb.outcome, 'DEPLOYED')
  const status = await io.stripeStatusNpm(folder)
  assert.deepEqual([status.web, status.payments, status.renewals, status.firstPurchase, status.opening, status.paymentMigration],
    ['VERIFIED', 'READY', 'READY', 'BLOCKED', 'DISABLED', '0029'])
  const platformState = state => state.environments[platform]
  const running = await io.read()
  const container = platformState(running).stacks.platform.template.Resources.TaskDefinition.Properties.ContainerDefinitions[0]
  const variables = Object.fromEntries(container.Environment.map(({ Name, Value }) => [Name, Value]))
  const configFor = async (name, stripe) => {
    const file = join(folder, `${name}.json`)
    await writeFile(join(folder, 'target.json'), JSON.stringify({ ...normal, stripe }))
    await io.runNpm(folder, 'foundation:config', '--out', file)
    return file
  }
  const previousHistory = await readFile(join(folder, 'history/current.json'))
  const preparationState = join(folder, 'provider-state.json')
  const initialPreparation = await readFile(preparationState)
  const modeledPreparation = JSON.parse(initialPreparation)
  seedDeployedPreparationInventory(modeledPreparation, platformState(running), normal,
    plan.manifest.details.environment.rdsEncryptionKeyArn, initialWeb.runtime)
  assert.deepEqual(deployedStripe(modeledPreparation.webDefinition.containerDefinitions[0]), deployedStripe(container, true))
  modeledPreparation.stripeSecrets = platformState(running).stripeSecrets
  await writeFile(preparationState, JSON.stringify(modeledPreparation))
  const runPrepare = (...args) => io.runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, ...args)
  const checkRejected = async (stripe, code) => {
    await writeFile(join(folder, 'target.json'), JSON.stringify({ ...normal, stripe }))
    await assert.rejects(runPrepare(), error => (error.stdout + error.stderr).includes(code))
    const provider = JSON.parse(await readFile(preparationState))
    assert.deepEqual(provider.writes, modeledPreparation.writes)
    assert.deepEqual(writes(await io.read()), writes(running))
    assert.deepEqual(await readFile(join(folder, 'history/current.json')), previousHistory)
  }
  await checkRejected(undefined, 'STRIPE_ACTIVE_CONFIGURATION_REMOVED')
  await checkRejected({ enabled: true, mode: 'live', publishableKey: 'pk_live_stripe_audit' }, 'STRIPE_ACTIVE_MODE_CHANGE_REQUIRES_DRAIN')
  await checkRejected({ enabled: false }, 'STRIPE_CLOSE_REQUIRES_DRAIN_EVIDENCE')
  await writeFile(join(folder, 'target.json'), JSON.stringify({ ...normal, stripe: {
    enabled: true, mode: 'test', publishableKey: normal.stripe.publishableKey,
  } }))
  const reuse = await runPrepare()
  assert.deepEqual([reuse.stripe.costs.newSecrets, reuse.stripe.costs.newSecretVersions], [0, 0])
  const providerAfterPreview = JSON.parse(await readFile(preparationState))
  providerAfterPreview.webDefinition.containerDefinitions[0].environment = providerAfterPreview.webDefinition.containerDefinitions[0].environment
    .map(row => row.name === 'TECHLONG_PLATFORM_STRIPE_MODE' ? { ...row, value: 'live' } : row)
  await writeFile(preparationState, JSON.stringify(providerAfterPreview))
  await assert.rejects(runPrepare('--apply', '--approve', reuse.approval),
    error => (error.stdout + error.stderr).includes('STRIPE_RUNNING_TASK_UNCONFIRMED'))
  for (const [drift, code, change] of [
    ['public-key', 'STRIPE_RUNNING_TASK_UNCONFIRMED', state => {
      const key = state.webDefinition.containerDefinitions[0].environment.find(row => row.name === 'STRIPE_PUBLISHABLE_KEY')
      key.value = 'pk_test_synthetic_unapproved'
    }],
    ['running-revision', 'STRIPE_RUNNING_TASK_BINDING', state => {
      state.webTask.taskDefinitionArn = state.webTask.taskDefinitionArn.replace(/:\d+$/, ':901')
    }],
  ]) {
    const state = structuredClone(modeledPreparation)
    change(state)
    await writeFile(preparationState, JSON.stringify(state))
    await assert.rejects(runPrepare(), error => (error.stdout + error.stderr).includes(code))
    await assert.rejects(runPrepare('--apply', '--approve', reuse.approval), error => (error.stdout + error.stderr).includes(code))
    assert.deepEqual(JSON.parse(await readFile(preparationState)).writes, modeledPreparation.writes)
    t.diagnostic(`A04/A05 rejected ${drift} in preview and apply; writes=0`)
  }
  assert.deepEqual(JSON.parse(await readFile(preparationState)).writes, modeledPreparation.writes)
  assert.deepEqual(await readFile(join(folder, 'history/current.json')), previousHistory)
  await writeFile(preparationState, initialPreparation)
  t.diagnostic('A01/A02/A05 rejected removal, mode switching and post-preview task drift; writes=0; both unfilled pins reused')
  const wrongVersion = { ...normal.stripe, secretKey: { ...normal.stripe.secretKey, versionId: 'f'.repeat(64) } }
  await configFor('stripe-wrong-version', wrongVersion)
  assert.equal((await io.stripeStatusNpm(folder)).issues[0].code, 'STRIPE_SECRET_BINDING_CHANGED')
  const kmsKeyArn = `arn:aws:kms:${normal.region}:${normal.account}:key/${snapshotId(91)}`
  const apiArn = normal.stripe.secretKey.arn
  const apiName = Object.values(platformState(running).stripeSecrets).find(row => row.ARN === apiArn).Name
  const encrypted = await io.read()
  platformState(encrypted).stripeSecrets[apiName].KmsKeyId = kmsKeyArn
  await io.save(encrypted)
  await configFor('stripe-missing-kms', { ...normal.stripe, secretKey: { ...normal.stripe.secretKey, kmsKeyArn } })
  assert.match((await io.stripeStatusNpm(folder)).issues[0].code, /KMS|SECRET_VERSION/)
  const restored = await io.read()
  delete platformState(restored).stripeSecrets[apiName].KmsKeyId
  await io.save(restored)
  const preparationFile = join(folder, 'foundation-prepare.receipt.json')
  const previousPreparation = await readFile(preparationFile, 'utf8')
  function verifyCandidateFault(fault) {
    const bindings = { ...variables, ...resolvePortableWebTaskSecrets({ providerLedgerPath: io.statePath,
      foundationStackName: platform, secretBindings: container.Secrets }), AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE',
    ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/rollout-fixture' }
    if (fault === 'startup') {
      assert.throws(() => serverOptions([], { ...bindings, PORT: '1' }), /PLATFORM_HOSTING_PORT/)
      return 'PLATFORM_HOSTING_PORT'
    }
    if (fault === 'configuration') {
      const invalid = readPlatformStripe({ ...bindings, STRIPE_PUBLISHABLE_KEY: 'pk_live_synthetic_wrong_mode' })
      assert.deepEqual(invalid, { status: 'invalid', reason: 'STRIPE_PUBLISHABLE_KEY_INVALID' })
      return invalid.reason
    }
    if (fault === 'secret-read') {
      const secrets = container.Secrets.map(row => row.Name !== 'STRIPE_SECRET_KEY' ? row :
        { ...row, ValueFrom: row.ValueFrom.replace(/:[^:]+$/, ':' + '0'.repeat(64)) })
      assert.throws(() => resolvePortableWebTaskSecrets({ providerLedgerPath: io.statePath,
        foundationStackName: platform, secretBindings: secrets }), /resolve the exact simulated Secret version/)
      return 'ECS_SECRET_VERSION_UNAVAILABLE'
    }
    if (fault === 'database') {
      const connection = createRdsPostgresDatabase({ async query() {
        throw Object.assign(Error('synthetic control read timeout'), { code: 'ETIMEDOUT' })
      } })
      return assert.rejects(connection.prepare('SELECT id FROM subscriptions').all(), { code: 'ETIMEDOUT' }).then(() => 'ETIMEDOUT')
    }
    return fault === 'alb-health' ? 'Target.FailedHealthChecks' : null
  }
  for (const [field, label, fault] of [
    ['secretKey', 'api', 'secret-read'], ['webhookSecret', 'webhook', 'alb-health'],
    ['secretKey', 'startup', 'startup'], ['secretKey', 'configuration', 'configuration'], ['secretKey', 'database', 'database'],
    ['secretKey', 'other-revision', 'other-revision'],
  ]) {
    const faultCode = await verifyCandidateFault(fault)
    const readiness = ['configuration', 'database'].includes(fault) && await observeWebReadiness({ ...readinessEnvironment(),
      ...(fault === 'configuration' && { STRIPE_PUBLISHABLE_KEY: 'pk_live_synthetic_wrong_mode' }) },
    fault === 'database' ? 'timeout' : undefined)
    if (readiness) assert.deepEqual([readiness.status, readiness.readiness], [503, null])
    const before = await io.read()
    const simulated = platformState(before)
    simulated.observeWebRollout = fault
    simulated.webRolloutFaultCode = faultCode
    if (readiness) simulated.webRolloutReadiness = readiness
    const prior = normal.stripe[field]
    const secret = Object.values(simulated.stripeSecrets).find(row => row.ARN === prior.arn)
    const candidate = { ...prior, versionId: hash(['rotation rollback', label]) }
    secret.VersionIdsToStages[candidate.versionId] = ['candidate']
    secret.versions[candidate.versionId] = { [prior.jsonKey]: field === 'secretKey' ? 'rk_test_candidate_api_key' : 'whsec_candidate_webhook' }
    const policy = renderFoundationWebExecutionPolicy({ account: normal.account, region: normal.region, repository: normal.repository,
      secrets: [...Object.values(normal.control.logins), ...platformStripePins(readPermanentTarget(normal)), candidate, normal.rds.ca.pin],
      versionOverlap: [prior.arn] })
    const roles = simulated.foundationBase.policies
    const roleName = normal.roles.webExecution.split('/').at(-1)
    const policyBefore = roles[roleName].TechlongPlatformFoundation
    roles[roleName].TechlongPlatformFoundation = policy
    await io.save(before)
    // The preparation CLI's rotation and policy writes are tested separately.
    // Model their matching receipt before exercising a failed Web publication.
    const prepared = JSON.parse(previousPreparation)
    Object.assign(prepared.foundationResources.webExecutionRole, { currentPolicy: policy, policySha256: hash(policy) })
    await writeFile(preparationFile, JSON.stringify(prepared))
    const staged = await configFor(`stripe-rotation-${label}`, { ...normal.stripe, [field]: candidate, previous: { [field]: prior } })
    const proposed = await io.plan(deploy, staged)
    await io.fault(key, 'web-rollback')
    const rejected = await io.apply(deploy, staged, proposed, 2)
    assert.equal(rejected.outcome, 'ROLLED_BACK')
    assert.deepEqual(await readFile(join(folder, 'history/current.json')), previousHistory)
    assert.equal(rejected.rolloutReadback.length, fault === 'other-revision' ? 1 : 2)
    assert.ok(rejected.rolloutReadback.every(rows => rows.some(row => row.revision === 'previous' && row.ready)))
    assert.ok(rejected.rolloutReadback.every(rows => rows.every(row => row.revision !== 'candidate' || !row.ready)))
    if (fault === 'other-revision') {
      assert.equal(rejected.code, 'PLATFORM_PERMANENT_WEB_ROLLOUT_CANDIDATE_UNCONFIRMED')
      t.diagnostic('A11 healthy same-image revision outside the approved change-set rejected; no ready candidate or accepted history')
    } else {
      const attempted = rejected.rolloutReadback[1].find(row => row.revision === 'candidate')
      assert.deepEqual([attempted.state, attempted.health, attempted.targetHealth], ({
        startup: ['STOPPED', 'UNKNOWN', 'initial'], 'secret-read': ['STOPPED', 'UNKNOWN', 'initial'],
        configuration: ['RUNNING', 'UNHEALTHY', 'initial'], database: ['RUNNING', 'UNHEALTHY', 'initial'],
        'alb-health': ['RUNNING', 'HEALTHY', 'unhealthy'],
      })[fault])
    }
    const observed = await io.read()
    const afterRollback = platformState(observed)
    if (faultCode) assert.equal(afterRollback.lastWebRolloutFailure, faultCode)
    delete afterRollback.observeWebRollout
    delete afterRollback.webRolloutFaultCode
    delete afterRollback.webRolloutReadiness
    delete afterRollback.lastWebRolloutFailure
    assert.deepEqual(afterRollback.stacks.platform.template.Resources.TaskDefinition.Properties.ContainerDefinitions[0].Secrets, container.Secrets)
    assert.deepEqual(afterRollback.foundationBase.policies[roleName].TechlongPlatformFoundation, policy)
    afterRollback.foundationBase.policies[roleName].TechlongPlatformFoundation = policyBefore
    await io.save(observed)
    await io.fault(key, undefined)
    await writeFile(preparationFile, previousPreparation)
    if (fault !== 'other-revision') t.diagnostic(`A12 ${fault} ${faultCode} candidate Web publication rolled back to both original pinned versions${readiness ? ` real-health-http=${readiness.status}` : ''}`)
  }
  const disabled = await configFor('stripe-direct-close', { enabled: false })
  const close = await io.plan(deploy, disabled, 2)
  assert.match(JSON.stringify(close), /STRIPE_CLOSE_REQUIRES_DRAIN_EVIDENCE/)
  const beforeDrain = await io.read()
  assert.ok(writes(beforeDrain).every(row => row.entry !== 'delete'))
  const draining = await configFor('stripe-draining', { ...normal.stripe, draining: true })
  platformState(beforeDrain).observeWebRollout = true
  await io.save(beforeDrain)
  const drainingPlan = await io.plan(deploy, draining)
  assert.deepEqual(drainingPlan.manifest.details.web.target.Resources.Service.Properties.DeploymentConfiguration,
    { MinimumHealthyPercent: 100, MaximumPercent: 200, DeploymentCircuitBreaker: { Enable: true, Rollback: true } })
  const rolling = await io.apply(deploy, draining, drainingPlan)
  assert.equal(rolling.outcome, 'DEPLOYED')
  assert.deepEqual(rolling.rolloutReadback.map(rows => rows.map(row => [row.revision, row.state, row.targetHealth, row.ready])), [
    [['previous', 'RUNNING', 'healthy', true], ['candidate', 'PENDING', 'initial', false]],
    [['previous', 'RUNNING', 'healthy', true], ['candidate', 'RUNNING', 'initial', false]],
    [['previous', 'RUNNING', 'healthy', true], ['candidate', 'RUNNING', 'healthy', true]],
    [['previous', 'RUNNING', 'draining', false], ['candidate', 'RUNNING', 'healthy', true]],
  ])
  t.diagnostic(JSON.stringify({ rollout: rolling.rolloutReadback }))
  assert.equal((await io.stripeStatusNpm(folder)).payments, 'DRAINING')
  const active = await io.read()
  const drainContainer = platformState(active).stacks.platform.template.Resources.TaskDefinition.Properties.ContainerDefinitions[0]
  const drainCheckoutFlag = drainContainer.Environment.find(row => row.Name === 'TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS').Value
  const { stdout } = await exec(process.execPath, ['--experimental-transform-types', '--test', '--test-name-pattern',
    'S13 deployed Stripe task', 'tests/platform-stripe-independent.test.mjs'], { cwd: root, windowsHide: true, env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'NODE_TEST_CONTEXT')), TEST_STRIPE_STANDALONE_WEB_TASK: JSON.stringify({ region: normal.region, variables,
      secretBindings: container.Secrets, providerLedgerPath: io.statePath, foundationStackName: platform, drainCheckoutFlag }),
  } }).catch(error => { throw Error(error.stdout || error.stderr || error.message) })
  assert.match(stdout, /# pass 1/)
  t.diagnostic(stdout.split('\n').find(line => line.includes('S13 payment=')))
  assert.equal(platformState(active).controlSim.acceptanceOrder.provider, 'manual')
  const runCounts = async (expected = [0, 0, 0], applyReceipt = false) => {
    const control = 'prepare-platform-control.mjs'
    const preview = await io.plan(control, draining)
    const result = applyReceipt ? (await io.apply(control, draining, preview)).controlReceipt.stripeDrain : preview.manifest.details.stripeDrain
    assert.deepEqual([result.purchaseOrders, result.checkouts, result.webhooks], expected)
    return result
  }
  await runCounts()
  const legacy = await io.read()
  platformState(legacy).controlSim.acceptanceOrder.provider = 'stripe'
  await io.save(legacy)
  await runCounts()
  const pending = platformState(legacy)
  pending.purchaseOrders = [{ id: 'ord_acceptance_similar', amount: 100, provider: 'stripe', status: 'draft' },
    { id: 'different-order', provider: 'stripe', status: 'checkout_pending' }]
  pending.paymentCheckouts = [{ provider: 'stripe', status: 'open' }]
  pending.paymentEvents = [{ provider: 'stripe', status: 'pending' }, { provider: 'stripe', status: 'failed' }]
  await io.save(legacy)
  await runCounts([2, 1, 2])
  const mismatch = await io.read()
  platformState(mismatch).controlSim.acceptanceOrder.intent = 'pi_synthetic_readback_mismatch'
  await io.save(mismatch)
  const mismatchPlan = await io.plan('prepare-platform-control.mjs', draining, 2)
  assert.match(JSON.stringify(mismatchPlan), /STRIPE_DRAIN_ACCEPTANCE_BINDING/)
  Object.assign(platformState(active), { purchaseOrders: [{ provider: 'stripe', status: 'draft' }],
    paymentCheckouts: [{ provider: 'stripe', status: 'creating' }], paymentEvents: [{ provider: 'stripe', status: 'pending' }] })
  await io.save(active)
  const blocked = await runCounts([1, 1, 1], true)
  assert.deepEqual([blocked.purchaseOrders, blocked.checkouts, blocked.webhooks], [1, 1, 1])
  const stillPending = await configFor('stripe-close-pending', { enabled: false })
  assert.match(JSON.stringify(await io.plan(deploy, stillPending, 2)), /STRIPE_CLOSE_PAYMENTS_OUTSTANDING/)
  const settled = await io.read()
  Object.assign(platformState(settled), { purchaseOrders: [{ provider: 'stripe', status: 'paid' }],
    paymentCheckouts: [{ provider: 'stripe', status: 'completed' }], paymentEvents: [{ provider: 'stripe', status: 'processed' }] })
  await io.save(settled)
  await writeFile(join(folder, 'target.json'), JSON.stringify({ ...normal, stripe: { ...normal.stripe, draining: true } }))
  const fresh = await runCounts(undefined, true)
  assert.deepEqual([fresh.purchaseOrders, fresh.checkouts, fresh.webhooks], [0, 0, 0])
  const approved = await configFor('stripe-close-drained', { enabled: false })
  const disabledPlan = await io.plan(deploy, approved)
  for (const identity of [{ taskArn: null, taskDefinitionArn: null }, { taskArn: fresh.taskArn.replace(/[^/]+$/, 'f'.repeat(32)) },
    { taskDefinitionArn: fresh.taskDefinitionArn.replace(/:\d+$/, ':901') }]) {
    const wrong = await io.read()
    platformState(wrong).stripeDrainHttpIdentity = identity
    await io.save(wrong)
    const rejected = await io.apply(deploy, approved, disabledPlan, 2)
    assert.match(JSON.stringify(rejected), /STRIPE_DRAIN_LIVE_READBACK/)
    assert.deepEqual(writes(await io.read()), writes(wrong))
  }
  t.diagnostic('A09/S16 HTTP 0/0/0 missing task, different task and different revision rejected; writes=0')
  const disabledContainer = disabledPlan.manifest.details.web.target.Resources.TaskDefinition.Properties.ContainerDefinitions[0]
  assert.ok(disabledContainer.Environment.some(row => row.Name === 'TECHLONG_PLATFORM_STRIPE_ENABLED' && row.Value === 'false'))
  assert.ok(disabledContainer.Secrets.every(row => !['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'].includes(row.Name)))
  const late = await io.read()
  delete platformState(late).stripeDrainHttpIdentity
  platformState(late).paymentEvents.push({ provider: 'stripe', status: 'pending' })
  await io.save(late)
  const refusedAfterPreview = await io.apply(deploy, approved, disabledPlan, 2)
  assert.match(JSON.stringify(refusedAfterPreview), /STRIPE_CLOSE_PAYMENTS_OUTSTANDING/)
  assert.deepEqual(writes(await io.read()), writes(late))
  const cleared = await io.read()
  platformState(cleared).paymentEvents.at(-1).status = 'processed'
  await io.save(cleared)
  assert.equal((await io.apply(deploy, approved, disabledPlan)).outcome, 'DEPLOYED')
  const after = await io.read()
  assert.equal((await io.stripeStatusNpm(folder)).web, 'VERIFIED')
  assert.deepEqual(platformState(after).stripeSecrets, platformState(beforeDrain).stripeSecrets)
  assert.deepEqual(platformState(after).datasets, platformState(running).datasets)
  assert.equal(after.calls.filter(row => row.entry === 'delete').length, 0)
  t.diagnostic('S16 rejected direct close and outstanding counts 1/1/1; close with 0/0/0 retained both Secrets and data')
})

test('Stripe phase 2 CLI publishes automatic opening with Stripe explicitly disabled', { timeout: 160_000 }, async t => {
  const io = await scene(t)
  const key = 'second'
  const target = await withPortableTenantRelease(openingTarget(io.names[key], true))
  delete target.firstOpen.stripe
  delete target.control
  target.firstOpen.installation.tenantPayment = { mode: 'tenant-authorized' }
  target.stripe = { enabled: false }
  io.names[key] = target
  const installed = await installFoundation(io, key, true)
  io.names[key] = installed.normal
  const { normal, controlConfig, receipt } = await initializePreparedControl(io, key, installed)
  await installSimulatedOpeningIam(io, key, normal, receipt.deploymentEnvironment.firstOpenEnvironment)
  const folder = dirname(controlConfig)
  const file = join(folder, 'deploy-web-opening-only.json')
  await io.runNpm(folder, 'foundation:config', '--web', '--out', file)
  const plan = await io.plan(deploy, file)
  const task = plan.manifest.details.web.target.Resources.TaskDefinition.Properties.ContainerDefinitions[0]
  const variables = Object.fromEntries(task.Environment.map(({ Name, Value }) => [Name, Value]))
  assert.equal(variables.TECHLONG_PLATFORM_STRIPE_ENABLED, 'false')
  assert.equal(variables.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED, 'true')
  assert.equal(variables.TECHLONG_PLATFORM_FIRST_PURCHASE, undefined)
  assert.ok(!task.Secrets.some(({ Name }) => /^STRIPE_/.test(Name)))
  assert.equal((await io.apply(deploy, file, plan)).outcome, 'DEPLOYED')
  const state = await io.read()
  const prepared = JSON.parse(await readFile(join(folder, 'provider-state.json'), 'utf8'))
  assert.equal(prepared.writes.filter(action => action.startsWith('stripe:')).length, 0)
  assert.deepEqual(state.environments[io.byName(key)].stripeSecrets ?? {}, {})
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

test('approved 38+1 installation recovers purged change sets through exact original stack events and write intents', { timeout: 350_000 }, async t => {
  const io = await scene(t)
  const { file } = await io.bootstrapMaterials()
  const approved = await io.plan(deploy, file)
  assert.deepEqual(approved.manifest.details.foundation.stacks.map(stage => Object.keys(stage.target.Resources).length), [38, 1])
  const beforeInstall = await io.read()
  const environment = state => state.environments[io.byName('bootstrap')]
  const cloudWrites = state => state.calls.filter(row => /^cloudformation:(create-change-set|execute-change-set|delete-stack)$/.test(row.operation))
  const changes = (before, after) => cloudWrites(after).slice(cloudWrites(before).length)
  const noDeletion = state => {
    assert.equal(state.calls.filter(row => row.entry === 'delete' || row.operation === 'cloudformation:delete-stack').length, 0)
  }
  const assertOnlyCell = (before, after) => {
    const rows = changes(before, after)
    assert.deepEqual(rows.map(row => row.operation), ['cloudformation:create-change-set', 'cloudformation:execute-change-set'])
    assert.equal(rows[0].input.StackName, approved.manifest.details.foundation.stacks[1].name)
    assert.equal(rows[1].input.StackName, environment(after).stackIds.cell)
    noDeletion(after)
  }
  const lockKey = 'platform#' + approved.manifest.scope.account + '#' + approved.manifest.scope.region + '#' + approved.manifest.scope.stackName
  await io.fault('bootstrap', 'install-lost-execute-ack')
  const interrupted = await io.apply(deploy, file, approved, 2)
  assert.deepEqual([interrupted.outcome, interrupted.writes, interrupted.hold], ['RESULT_UNCONFIRMED', 2, true])
  const platformFinished = await io.read()
  assert.equal(environment(platformFinished).stacks.platform.status, 'CREATE_COMPLETE')
  assert.equal(environment(platformFinished).stacks.cell, undefined)
  assert.equal(platformFinished.locks[lockKey].state.S, 'PENDING')
  const platformChangeId = environment(platformFinished).stacks.platform.changeSetId
  const platformIntents = Object.entries(platformFinished.locks).filter(([key]) => key.startsWith(lockKey + '#intent#'))
  assert.equal(platformIntents.length, 2)
  const recoveredState = (faults = {}) => {
    const state = structuredClone(platformFinished)
    environment(state).fault = undefined
    environment(state).installEvidenceFaults = { platform: faults }
    return state
  }
  const nameMissing = recoveredState({ nameMissing: true })
  await io.save(nameMissing)
  const byArn = await io.apply(deploy, file, approved, 2)
  assert.equal(byArn.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED')
  assert.equal(byArn.writes, 2)
  const arnState = await io.read()
  const platformQueries = arnState.calls.slice(nameMissing.calls.length).filter(row =>
    row.operation === 'cloudformation:describe-change-set' && row.input.StackName === environment(arnState).stackIds.platform)
  assert.ok(platformQueries.length > 0 && platformQueries.every(row => row.input.ChangeSetName === platformChangeId))
  assertOnlyCell(nameMissing, arnState)

  const missing = recoveredState()
  delete environment(missing).changes[platformChangeId]
  await io.save(missing)
  const resumed = await io.apply(deploy, file, approved, 2)
  assert.equal(resumed.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED', JSON.stringify(resumed))
  assert.equal(resumed.hold, false)
  assert.equal(resumed.writes, 2)
  assert.equal(resumed.completedStages?.find(item => item.side === 'platform').verification, 'STACK_EVENTS_AND_WRITE_INTENTS')
  assert.deepEqual(resumed.completedStages.map(item => item.resources).sort((a,b) => a-b), [1,38])
  const bothFinished = await io.read()
  assertOnlyCell(missing, bothFinished)
  assert.equal(bothFinished.locks[lockKey], undefined, 'successful recovery releases the original lock')
  for (const [key, item] of platformIntents) assert.deepEqual(bothFinished.locks[key], item, 'original platform intent retained')
  const cellChange = environment(bothFinished).stacks.cell.changeSetId
  delete environment(bothFinished).changes[cellChange]
  await io.save(bothFinished)
  const replayed = await io.apply(deploy, file, approved, 2)
  assert.equal(replayed.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED')
  assert.equal(replayed.writes, 0)
  assert.equal(replayed.hold, false)
  assert.equal(changes(bothFinished, await io.read()).length, 0)
  assert.equal((await io.read()).locks[lockKey], undefined)

  const cellInterrupted = structuredClone(missing)
  environment(cellInterrupted).fault = 'install-lost-cell-execute-ack'
  await io.save(cellInterrupted)
  const unfinished = await io.apply(deploy, file, approved, 2)
  assert.deepEqual([unfinished.outcome, unfinished.writes, unfinished.hold], ['RESULT_UNCONFIRMED', 2, true])
  const afterCell = await io.read()
  assertOnlyCell(cellInterrupted, afterCell)
  delete environment(afterCell).changes[environment(afterCell).stacks.cell.changeSetId]
  environment(afterCell).fault = undefined
  await io.save(afterCell)
  const cellResumed = await io.apply(deploy, file, approved, 2)
  assert.equal(cellResumed.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED')
  assert.equal(cellResumed.writes, 0)
  assert.equal(changes(afterCell, await io.read()).length, 0)
  assert.equal((await io.read()).locks[lockKey], undefined)

  const purgedImmediately = structuredClone(beforeInstall)
  environment(purgedImmediately).installEvidenceFaults = { platform: { gone: true }, cell: { gone: true } }
  await io.save(purgedImmediately)
  const direct = await io.apply(deploy, file, approved, 2)
  assert.equal(direct.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED')
  assert.equal(direct.writes, 4)
  assert.deepEqual(direct.completedStages.map(item => item.verification), ['STACK_EVENTS_AND_WRITE_INTENTS', 'STACK_EVENTS_AND_WRITE_INTENTS'])
  t.diagnostic(JSON.stringify({ approvedSha256: approved.sha256, platformResources: 38, cellResources: 1,
    resumedPlatformCreate: 0, resumedPlatformExecute: 0, resumedCellCreate: 1, resumedCellExecute: 1,
    replayWrites: 0, cellRecoveryWrites: 0, lockReleased: true, automaticDeletion: 0 }))

  const corruptions = [
    ['foreign stack', state => { environment(state).stackIds.platform = environment(state).stackIds.platform.replace(/[^/]+$/, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') }, 'PLATFORM_PERMANENT_INSTALL_WRITE_INTENT_CHANGED'],
    ['foreign change ARN', state => { environment(state).stacks.platform.changeSetId = platformChangeId.replace(/techlong-platform-[a-f0-9]{32}/, 'techlong-platform-' + 'a'.repeat(32)) }, 'PLATFORM_PERMANENT_INSTALL_CHANGE_SET_UNCONFIRMED'],
    ['foreign change ID with same name', state => { environment(state).stacks.platform.changeSetId = platformChangeId.replace(/[^/]+$/, 'foreign-id') }, 'PLATFORM_PERMANENT_INSTALL_WRITE_INTENT_CHANGED'],
    ['wrong token', state => { environment(state).stacks.platform.events[0].ClientRequestToken = 'foreign-execute' }, 'PLATFORM_PERMANENT_INSTALL_EXECUTION_TOKEN_UNCONFIRMED'],
    ['changed Original', state => { environment(state).stacks.platform.template.Description = 'foreign original' }, 'PLATFORM_PERMANENT_APPROVED_INSTALL_READBACK_CHANGED'],
    ['missing member', state => { environment(state).installEvidenceFaults.platform.missingResource = 'FirstOpenPostgresDatabase' }, 'PLATFORM_PERMANENT_APPROVED_INSTALL_RESOURCE_SET_CHANGED'],
    ['extra member', state => { environment(state).installEvidenceFaults.platform.extraResource = true }, 'PLATFORM_PERMANENT_APPROVED_INSTALL_RESOURCE_SET_CHANGED'],
    ['unfinished member', state => { environment(state).installEvidenceFaults.platform.incompleteResource = 'FirstOpenPostgresDatabase' }, 'PLATFORM_PERMANENT_STACK_RESOURCE_NOT_STABLE'],
    ['wrong output binding', state => { environment(state).installEvidenceFaults.platform.wrongOutput = 'FirstOpenSharedS3GatewayId' }, 'PLATFORM_PERMANENT_APPROVED_INSTALL_OUTPUT_BINDING_CHANGED'],
    ['missing write intent', state => { delete state.locks[platformIntents[1][0]] }, 'PLATFORM_PERMANENT_INSTALL_WRITE_INTENT_CHANGED'],
    ['access denied', state => { environment(state).installEvidenceFaults.platform.changeReadError = 'AccessDeniedException' }, 'AccessDeniedException'],
    ['network timeout', state => { environment(state).installEvidenceFaults.platform.changeReadError = 'AWS_REQUEST_UNCONFIRMED' }, 'AWS_REQUEST_UNCONFIRMED'],
    ['creating', state => { environment(state).stacks.platform.status = 'CREATE_IN_PROGRESS' }, 'PLATFORM_PERMANENT_APPROVED_INSTALL_STACK_STATE'],
    ['rollback', state => { environment(state).stacks.platform.status = 'ROLLBACK_COMPLETE' }, 'PLATFORM_PERMANENT_APPROVED_INSTALL_STACK_STATE'],
  ]
  for (const [label, corrupt, code] of corruptions) await t.test(label, async () => {
    const state = structuredClone(missing)
    corrupt(state)
    await io.save(state)
    const rejected = await io.apply(deploy, file, approved, 2)
    assert.equal(rejected.code, code, JSON.stringify(rejected))
    assert.equal(rejected.outcome, 'RESULT_UNCONFIRMED')
    assert.equal(rejected.writes, 0)
    assert.equal(rejected.stack.stackName, approved.manifest.details.foundation.stacks[0].name)
    assert.ok(rejected.stack.changeSetName)
    assert.ok(rejected.stack.api)
    assert.equal(changes(state, await io.read()).length, 0)
    noDeletion(await io.read())
    if (['access denied', 'network timeout'].includes(label)) assert.equal(rejected.stack.awsErrorCode, code === 'AWS_REQUEST_UNCONFIRMED' ? code : 'AccessDeniedException')
    if (label === 'rollback') assert.equal(rejected.originalPlanResumeAllowed, false)
  })

  await io.save(missing)
  const wrongApproval = await io.apply(deploy, file, { ...approved, sha256: '0'.repeat(64) }, 2)
  assert.equal(wrongApproval.code, 'APPROVED_PLAN_MISMATCH')
  assert.equal((await io.read()).calls.length, missing.calls.length)

  await io.save(beforeInstall)
  await io.fault('bootstrap', 'install-lost-create-ack')
  const pending = await io.apply(deploy, file, approved, 2)
  assert.equal(pending.writes, 1)
  const beforePending = await io.read()
  environment(beforePending).fault = undefined
  environment(beforePending).installEvidenceFaults = { platform: { pendingGone: true } }
  await io.save(beforePending)
  const refused = await io.apply(deploy, file, approved, 2)
  assert.equal(refused.code, 'PLATFORM_PERMANENT_INSTALL_CHANGE_SET_UNCONFIRMED')
  assert.equal(refused.stack.stackStatus, 'REVIEW_IN_PROGRESS')
  assert.equal(refused.stack.awsErrorCode, 'ChangeSetNotFound')
  assert.match(refused.resumeCommand, /deploy\.mjs apply/)
  assert.equal(changes(beforePending, await io.read()).length, 0)
  noDeletion(await io.read())
  environment(beforePending).installEvidenceFaults = { platform: { pendingIncomplete: true } }
  await io.save(beforePending)
  const incomplete = await io.apply(deploy, file, approved, 2)
  assert.equal(incomplete.code, 'PLATFORM_PERMANENT_CHANGE_SET_MISSING_REQUIRED_CHANGES')
  assert.equal(incomplete.writes, 0)
  assert.equal(changes(beforePending, await io.read()).length, 0)
})

async function controlHandoff(t, settings) {
  const io = await scene(t)
  const { file, target } = await io.bootstrapMaterials(settings)
  const folder = dirname(file)
  const foundation = await io.plan(deploy, file)
  const ready = await io.apply(deploy, file, foundation, 2)
  assert.equal(ready.outcome, 'ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED')
  assert.deepEqual([ready.stageCompleted, ready.deploymentCompleted, ready.nextStep], [true, false, 'foundation:control'])
  assert.deepEqual(ready.completedStages.map(row => row.resources).sort((a,b) => a-b), [1,38])
  await writeFile(join(folder, 'foundation.plan.json'), JSON.stringify(foundation.manifest))
  await mkdir(join(folder, 'evidence'))
  await writeFile(join(folder, 'evidence', basename(ready.evidence)), await readFile(ready.evidence))
  const state = await io.read()
  const environment = state.environments[io.byName('bootstrap')]
  const masterArn = `arn:aws:secretsmanager:${target.region}:${target.account}:secret:rds!db-${environment.dbi}-abc001`
  environment.controlFoundation = { secrets: {}, master: { ARN: masterArn, Name: 'rds!db-' + environment.dbi,
    OwningService: 'rds', VersionIdsToStages: { [snapshotId(22)]: ['AWSCURRENT'] }, value: JSON.stringify({ username: 'techlongadmin', password: 'synthetic-master-credential-only-%@' }) } }
  await io.save(state)
  return { io, folder, target, state, environment, original: await readFile(file, 'utf8'), foundation }
}

test('foundation:control recovers the deployed 38+1 foundation, prepares fixed Secret pins and automatically hands off private initialization', { timeout: 350_000 }, async t => {
  const { io, folder, target, state, environment, original, foundation } = await controlHandoff(t)
  const configFile = join(folder, 'deploy-control.json')
  const control = 'prepare-platform-control.mjs'
  const missing = await io.plan(control, configFile, 2)
  assert.equal(missing.code, 'CONTROL_CONFIG_NOT_FOUND')
  assert.equal(missing.file, configFile)
  assert.match(missing.solution, /foundation:control/)
  const invalid = join(folder, 'invalid-control.json')
  await writeFile(invalid, '{')
  assert.equal((await io.plan(control, invalid, 2)).code, 'INVALID_JSON')
  const empty = join(folder, 'missing-materials')
  await mkdir(empty)
  const absentMaterials = await io.controlNpm(empty, [], 2)
  assert.equal(absentMaterials.issues.length, 5)
  const preview = await io.controlNpm(folder)
  assert.equal(preview.outcome, 'FOUNDATION_CONTROL_PLAN')
  assert.equal(preview.source.approval, foundation.sha256)
  assert.equal(preview.estimatedNewMonthlyBase, 0.8)
  assert.deepEqual(Object.keys(preview.resources).sort(), ['stripe','web'])
  assert.ok(Object.values(preview.resources).every(row => row.disposition === 'create'))
  assert.equal(preview.master.arn, environment.controlFoundation.master.ARN)
  const previewState = await io.read()
  assert.equal(writes(previewState).length, writes(state).length)
  assert.equal(previewState.calls.slice(state.calls.length).filter(row => row.operation === 'secretsmanager:get-secret-value').length, 0)
  assert.equal(previewState.databaseReads, 0)
  const staged = structuredClone(previewState)
  const model = staged.environments[io.byName('bootstrap')].controlFoundation
  model.loseSecretAck = preview.resources.web.name
  model.failSecret = preview.resources.stripe.name
  await io.save(staged)
  const partial = await io.controlNpm(folder, ['--apply'], 2)
  assert.equal(partial.code, 'AccessDeniedException')
  const one = await io.read()
  assert.equal(Object.keys(one.environments[io.byName('bootstrap')].controlFoundation.secrets).length, 1)
  const retry = one.environments[io.byName('bootstrap')].controlFoundation
  delete retry.failSecret
  retry.losePolicyAck = true
  await io.save(one)
  const prepared = await io.controlNpm(folder, ['--apply'])
  assert.equal(prepared.outcome, 'FOUNDATION_CONTROL_READY')
  assert.equal(prepared.createdSecrets, 1)
  assert.equal(prepared.policyWrites, 1)
  assert.equal(prepared.databaseConnectivity, 'NOT_CHECKED')
  const config = JSON.parse(await readFile(configFile, 'utf8'))
  const raw = JSON.parse(await readFile(join(folder, 'target.json'), 'utf8'))
  assert.equal(raw.mode, 'update')
  assert.deepEqual(raw.stackIds, environment.stackIds)
  assert.equal(raw.control.host, environment.host)
  assert.deepEqual(config.target, raw)
  assert.deepEqual(JSON.parse(await readFile(join(folder, 'deploy.json'), 'utf8')), config)
  assert.equal(await readFile(join(folder, 'evidence', 'foundation-control-original-deploy.json'), 'utf8'), original)
  assert.equal(config.controlPreparation.rds.resourceId, environment.dbi)
  assert.match(config.controlPreparation.rds.kmsKeyArn, new RegExp(`^arn:aws:kms:${target.region}:${target.account}:key/`))
  if (config.target.rds.kmsKeyArn) assert.equal(config.controlPreparation.rds.kmsKeyArn, config.target.rds.kmsKeyArn)
  const created = await io.read()
  const actual = created.environments[io.byName('bootstrap')]
  assert.equal(Object.keys(actual.controlFoundation.secrets).length, 2)
  assert.equal(created.calls.filter(row => row.operation === 'secretsmanager:create-secret' && row.input.Name === preview.resources.web.name).length, 1)
  assert.equal(created.calls.filter(row => row.operation === 'iam:put-role-policy').length, 1)
  const policy = actual.foundationBase.policies[target.roles.webExecution.split('/').at(-1)].TechlongPlatformFoundation
  for (const pin of Object.values(raw.control.logins)) assert.ok(policy.Statement.some(row => [row.Action].flat().includes('secretsmanager:GetSecretValue') &&
    [row.Resource].flat().includes(pin.arn) && row.Condition.StringEquals['secretsmanager:VersionId'] === pin.versionId))
  assert.equal(policy.Statement.some(row => [row.Resource].flat().includes(environment.controlFoundation.master.ARN)), false)
  const { loadDeleteMaterials } = await import('../ops/platform-hosting-deploy-v1/platform-delete-materials.mjs')
  const deletion = await loadDeleteMaterials(folder)
  assert.deepEqual(deletion.materials.target.stackIds, environment.stackIds)
  assert.equal(new Set(deletion.materials.stages.map(stage => stage.approval + ':' + stage.side)).size, 2)
  assert.equal(deletion.materials.stages.every(stage => stage.approval === foundation.sha256), true)
  actual.controlFoundation.databaseFailure = 'ETIMEDOUT'
  await io.save(created)
  const unreachable = await io.plan(control, configFile, 2)
  assert.equal(unreachable.code, 'CONTROL_DATABASE_PRIVATE_CONNECTION_FAILED')
  const connected = await io.read()
  connected.environments[io.byName('bootstrap')].controlFoundation.databaseFailure = '28P01'
  await io.save(connected)
  assert.equal((await io.plan(control, configFile, 2)).code, 'CONTROL_DATABASE_AUTHENTICATION_FAILED')
  connected.environments[io.byName('bootstrap')].controlFoundation.databaseFailure = 'ERR_TLS_CERT_ALTNAME_INVALID'
  await io.save(connected)
  assert.equal((await io.plan(control, configFile, 2)).code, 'CONTROL_DATABASE_TLS_FAILED')
  delete connected.environments[io.byName('bootstrap')].controlFoundation.databaseFailure
  await io.save(connected)
  const controlPlan = await io.plan(control, configFile)
  assert.equal(controlPlan.manifest.details.catalog.mode, 'initialize')
  const planArgs = ['plan', '--config', configFile, '--offline-adapter', adapter, '--out']
  assert.equal((await io.run(control, [...planArgs, controlPlan.out], 2)).code, 'OUTPUT_EXISTS')
  assert.equal((await io.run(control, [...planArgs, join(folder, 'absent-folder', 'control.plan.json')], 2)).code, 'OUTPUT_DIRECTORY_NOT_FOUND')
  const initialized = await io.apply(control, configFile, controlPlan)
  assert.equal(initialized.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED', JSON.stringify(initialized))
  assert.equal(initialized.controlReadinessFile, join(folder, 'control-readiness.json'))
  const initializedState = await io.read()
  assert.equal(initializedState.environments[io.byName('bootstrap')].controlSim.writes, 1)
  const webValue = Object.values(actual.controlFoundation.secrets).find(secret => secret.ARN === raw.control.logins.web.arn).value
  const webPassword = decodeURIComponent(new URL(JSON.parse(webValue).database_url).password)
  const derived = createHmac('sha256', webPassword).update('techlong/control-acceptance/v1\0' + hash({ owner: readPermanentTarget(raw).owner,
    nonce: config.controlPreparation.acceptanceNonce, instance: environment.dbi, webVersion: raw.control.logins.web.versionId })).digest('hex')
  assert.equal(initializedState.environments[io.byName('bootstrap')].controlSim.session.tokenHash, createHash('sha256').update(derived).digest('hex'))
  const built = await io.runNpm(folder, 'foundation:config', '--out', join(folder, 'web-stage.json'))
  const generated = JSON.parse(await readFile(built.output, 'utf8'))
  assert.equal(generated.controlPreparation.acceptanceNonce, config.controlPreparation.acceptanceNonce)
  assert.equal(generated.controlReceipt.stackId, environment.stackIds.platform)
  const priorWriteCount = writes(initializedState).length
  assert.equal((await io.controlNpm(folder, ['--apply'])).createdSecrets, 0)
  const reused = await io.controlNpm(folder)
  assert.equal(reused.estimatedNewMonthlyBase, 0)
  assert.equal(reused.databaseInitializationStatus, 'PREVIOUS_RECEIPT_VERIFIED')
  assert.equal(reused.databaseConnectivity, 'NOT_CHECKED')
  assert.ok(Object.values(reused.resources).every(row => row.disposition === 'reuse'))
  assert.equal((await io.controlNpm(folder, ['--apply'])).createdSecrets, 0)
  assert.equal(writes(await io.read()).length, priorWriteCount)
  const expiredState = await io.read()
  const expiredEnvironment = expiredState.environments[io.byName('bootstrap')]
  expiredEnvironment.clock = expiredEnvironment.controlSim.session.expiresAt + 1000
  await io.save(expiredState)
  const renewalPlan = await io.plan([control, 'renew-session'], configFile)
  assert.match(renewalPlan.manifest.details.acceptanceNonce, /^[a-f0-9]{64}$/)
  const renewal = await io.apply([control, 'renew-session'], configFile, renewalPlan)
  assert.equal(renewal.outcome, 'CONTROL_ACCEPTANCE_SESSION_RENEWED')
  const renewedState = await io.read()
  const renewedSession = renewedState.environments[io.byName('bootstrap')].controlSim.session
  assert.equal(renewedSession.expiresAt - renewedSession.issuedAt, 4 * 60 * 60_000)
  assert.notEqual(renewedSession.tokenHash, expiredEnvironment.controlSim.session.tokenHash)
  const renewedReceipt = JSON.parse(await readFile(join(folder, 'control-readiness.json'), 'utf8'))
  assert.equal(renewedReceipt.acceptanceNonce, renewalPlan.manifest.details.acceptanceNonce)
  assert.deepEqual(renewedReceipt.record, initialized.controlReceipt.record)
  const materialOutputs = await Promise.all(['target.json','deploy.json','deploy-control.json','foundation-control.plan.json','foundation-control.receipt.json','control-readiness.json'].map(name => readFile(join(folder,name),'utf8')))
  for (const value of [...materialOutputs, JSON.stringify(preview), JSON.stringify(prepared), JSON.stringify(initialized)]) {
    for (const secret of Object.values(actual.controlFoundation.secrets)) {
      const secretValue = JSON.parse(secret.value).database_url
      assert.ok(!value.includes(secretValue) && !value.includes(new URL(secretValue).password))
    }
    assert.ok(!value.includes('synthetic-master-credential-only') && !value.includes('saas_session=') && !value.includes(derived))
  }
  t.diagnostic(JSON.stringify({ foundation: readyCount(config), webSecretCreates: 1, stripeSecretCreates: 1, policyWrites: 1,
    reusedFixedMonthly: reused.estimatedNewMonthlyBase, privateFailure: unreachable.code, databaseInitializationWrites: initialized.writes, logins: 2 }))
})

const readyCount = config => Object.keys(config.target.stackIds).length

test('foundation:control supports a second account and rejects identity, version, and ownership conflicts before writes', { timeout: 200_000 }, async t => {
  const { io, folder, target, environment } = await controlHandoff(t, { region: 'ca-central-1', domain: 'console.other.example.org', tenantDomain: 'other.example.org' })
  const preview = await io.controlNpm(folder)
  assert.equal(preview.scope.account, '402010193138')
  assert.equal(preview.scope.region, 'ca-central-1')
  const preflight = await io.read()
  const targetFile = join(folder, 'target.json')
  const originalTarget = await readFile(targetFile, 'utf8')
  await writeFile(targetFile, JSON.stringify({ ...JSON.parse(originalTarget), region: 'eu-west-1' }))
  assert.equal((await io.controlNpm(folder, ['--apply'], 2)).code, 'CONTROL_TARGET_SOURCE_MISMATCH')
  await writeFile(targetFile, originalTarget)
  const wrongStack = structuredClone(preflight)
  wrongStack.environments[io.byName('bootstrap')].stackIds.platform = environment.stackIds.platform.replace(/[^/]+$/, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
  await io.save(wrongStack)
  assert.notEqual((await io.controlNpm(folder, ['--apply'], 2)).code, 'OPERATION_FAILED')
  assert.equal(writes(await io.read()).length, writes(preflight).length)
  const denied = structuredClone(preflight)
  denied.environments[io.byName('bootstrap')].fault = 'identity'
  await io.save(denied)
  assert.equal((await io.controlNpm(folder, ['--apply'], 2)).code, 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  assert.equal(writes(await io.read()).length, writes(preflight).length)
  await io.save(preflight)
  const prepared = await io.controlNpm(folder, ['--apply'])
  assert.equal(prepared.createdSecrets, 2)
  assert.equal((await io.plan('prepare-platform-control.mjs', join(folder, 'deploy-control.json'))).manifest.details.catalog.mode, 'initialize')
  const state = await io.read()
  const secrets = state.environments[io.byName('bootstrap')].controlFoundation.secrets
  const version = Object.values(secrets)[0]
  version.VersionIdsToStages = { [snapshotId(99)]: ['AWSCURRENT'] }
  await io.save(state)
  const wrongVersion = await io.controlNpm(folder, [], 2)
  assert.equal(wrongVersion.issues[0].code, 'CONTROL_SECRET_VERSION_MISMATCH')
  assert.equal(writes(await io.read()).length, writes(state).length)
  const recovered = await io.read()
  const foreign = Object.values(recovered.environments[io.byName('bootstrap')].controlFoundation.secrets)[0]
  foreign.Tags.find(row => row.Key === 'techlong:foundation-owner').Value = 'f'.repeat(64)
  await io.save(recovered)
  const wrongOwner = await io.controlNpm(folder, [], 2)
  assert.equal(wrongOwner.issues[0].code, 'CONTROL_SECRET_OWNER_OR_PIN_CONFLICT')
  assert.equal(writes(await io.read()).length, writes(recovered).length)
  assert.equal(environment.stackIds.platform.includes(`:${target.region}:${target.account}:`), true)
})

async function privateInitScene(t, settings) {
  const { io, folder, target } = await controlHandoff(t, settings)
  await io.controlNpm(folder)
  assert.equal((await io.controlNpm(folder, ['--apply'])).createdSecrets, 2)
  const current = state => state.environments[io.byName('bootstrap')]
  return { io, folder, target, current, config: join(folder, 'deploy-control.json') }
}

function verifyPrivateInitCleanup(state, environment) {
  const temporary = environment.privateInit
  for (const kind of ['roles','definitions','groups','rules']) assert.deepEqual(temporary[kind], {})
  assert.ok(Object.values(temporary.tasks).every(task => task.lastStatus === 'STOPPED'))
  assert.equal(Object.keys(state.locks).some(key => key.startsWith('control-init#') || key ===
    Object.keys(state.locks).find(k => state.locks[k].state?.S === 'ACTIVE')), false)
  assert.ok(!state.calls.some(call => /(?:delete-db-instance|delete-stack|delete-network-interface|detach-network-interface|create-service|create-cluster|create-nat-gateway)$/.test(call.operation)))
}

test('C01–C10, C14: Web plan rejects historical or changed administrative readiness before writes', { timeout: 240_000 }, async t => {
  const { io, folder } = await privateInitScene(t)
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  const config = (await io.runNpm(folder, 'foundation:config', '--out', join(folder, 'deploy-web.json'))).output
  const ready = JSON.parse(await readFile(config, 'utf8'))
  const candidate = join(folder, 'deploy-web-old.json')
  const before = await io.read()
  const noWrite = async () => {
    const after = await io.read()
    assert.deepEqual(writes(after), writes(before))
    for (const id of Object.keys(before.environments)) assert.equal(after.environments[id].controlSim?.writes, before.environments[id].controlSim?.writes)
  }
  const evidenceError = 'PLATFORM_PERMANENT_CONTROL_ADMIN_ACL_READINESS'
  const targetError = 'PLATFORM_PERMANENT_CONTROL_RECEIPT_TARGET'
  for (const [id, mutate, error] of [
    ['C01', receipt => { receipt.evidence.controlLedgerVersion = '0029_stripe_signed_payment_event.sql'; delete receipt.evidence.webAdminAclSha256 }, evidenceError],
    ['C02', receipt => { delete receipt.evidence.webAdminAclSha256 }, evidenceError],
    ['C03', receipt => { receipt.evidence.webAdminAclSha256 = 'a'.repeat(64) }, evidenceError],
    ['C04', receipt => { receipt.scope.account = '111111111111' }, targetError],
    ['C05', receipt => { receipt.logins.web.role = receipt.logins.stripe.role }, targetError],
    ['C06', receipt => { receipt.evidence.controlLedgerSha256 = '1'.repeat(64) }, evidenceError],
    ['C07', receipt => { receipt.evidence.webAdminAclSha256 = hash('0029 plus changed grants') }, evidenceError],
    ['C08', receipt => { receipt.evidence.webAdminAclSha256 = hash('0030 trigger bodies only') }, evidenceError],
  ]) {
    const changed = structuredClone(ready)
    mutate(changed.controlReceipt)
    await writeFile(candidate, JSON.stringify(changed))
    assert.equal((await io.plan(deploy, candidate, 2)).code, error, id)
    if (id === 'C01') {
      const receipt = join(folder, 'control-readiness.json')
      const original = await readFile(receipt, 'utf8')
      try {
        await writeFile(receipt, JSON.stringify(changed.controlReceipt))
        await assert.rejects(io.runNpm(folder, 'foundation:config', '--web', '--out', join(folder, 'deploy-web-blocked.json')),
          e => e.stdout.includes(evidenceError) || e.stderr.includes(evidenceError))
      } finally { await writeFile(receipt, original) }
    }
    await noWrite()
    t.diagnostic(`${id}: ${error}; CloudFormation/ECS/SQL/delete writes=0`)
  }
  const approved = await io.plan(deploy, config)
  assert.ok(approved.manifest.details.web, 'C09')
  assert.equal((await io.apply(deploy, candidate, approved, 2)).code, 'APPROVED_PLAN_MISMATCH', 'C14')
  await noWrite()
  assert.equal((await io.apply(deploy, config, approved)).outcome, 'DEPLOYED')
  const repeat = await io.plan(deploy, config)
  assert.equal((await io.apply(deploy, config, repeat)).outcome, 'ALREADY_READY', 'C10')
})

test('review C07/C08: immutable valid receipt rejects real contract mutations and separate database drift', { timeout: 300_000 }, async t => {
  const { io, folder, current, config } = await privateInitScene(t)
  const { aclMutations, mutateAclSql } = await import('./fixtures/admin-acl-contract-mutations.mjs')
  const { applyWebGrants, readWebGuard, webLogin, webhookLogin } = await import('./fixtures/control-web-acl.mjs')
  const { INSTALL_SQL } = await import('../ops/platform-web-database-role-v1/contract.mjs')
  const { adminAclPolicy, adminAclMigrations, webAdminReadinessDigest } = await import('../ops/platform-hosting-deploy-v1/permanent-admin-acl.mjs')
  await io.initNpm(folder)
  assert.equal((await io.initNpm(folder, ['--apply'])).databaseReady, true)
  const web = (await io.runNpm(folder, 'foundation:config', '--web')).output
  const readiness = join(folder, 'control-readiness.json')
  const original = await readFile(readiness, 'utf8'), webBytes = await readFile(web, 'utf8')
  const stable = await io.read()
  const baselineCalls = writes(stable)
  const catalogWrites = current(stable).controlSim.writes
  const revisions = [...stripeBillingMigrations, ...adminAclMigrations]
  const canonical = Object.fromEntries(await Promise.all(revisions.map(async filename => [filename,
    await readFile(new URL('../db/postgres-migrations/' + filename, import.meta.url), 'utf8')])))
  const loader = new URL('./fixtures/admin-acl-contract-mutations.mjs', import.meta.url).href
  const originalPolicy = await adminAclPolicy()
  const checkedTables = new Set(originalPolicy.grants.map(row => row.table))
  const identity = ({ table, column, operation }) => [table, column, operation].join(':')
  const directKey = row => [identity(row), row.grantee, row.grantor, Boolean(row.grantable)].join(':')
  const diff = (first, second) => {
    const existing = new Set(second.map(directKey))
    return first.filter(row => !existing.has(directKey(row)))
  }
  const replay = sources => {
    const grants = []
    for (const sql of [INSTALL_SQL, ...revisions.map(file => sources[file])]) applyWebGrants(grants, sql)
    return grants
  }
  const originalCatalog = current(stable).controlSim
  const replayed = replay(canonical)
  const webKeys = grants => grants.filter(row => checkedTables.has(row.table) && row.grantee === webLogin).map(identity).sort()
  const approvedKeys = originalPolicy.grants.map(identity).sort()
  const scopes = ['C07 plan status UPDATE', 'C07 plan updated_at UPDATE', 'C07 payment reference UPDATE', 'C07 entitlement status UPDATE']
  const omitted = ['plans:status:UPDATE', 'plans:updated_at:UPDATE', 'payment_records:reference:UPDATE', 'workspace_product_entitlements:status:UPDATE']
  await t.test('review C07/C08 clean catalog matches the formally initialized receipt', async sub => {
    assert.deepEqual(webKeys(replayed), approvedKeys, 'effective Web grants replayed from the production migration order')
    assert.deepEqual(webKeys(originalCatalog.webAdministrationGrants), approvedKeys, 'effective Web grants installed by foundation:init')
    const rejected = originalCatalog.webAdministrationGrants.filter(row => checkedTables.has(row.table) &&
      (row.grantee === 'PUBLIC' || row.grantee === webLogin && (row.grantor !== 'techlongadmin' || row.grantable)))
    assert.deepEqual(rejected, [])
    assert.deepEqual(diff(replayed.filter(row => row.grantee !== webLogin), originalCatalog.webAdministrationGrants), [],
      'migration grants to other recorded roles must match the initialized catalog')
    const readback = await io.plan('prepare-platform-control.mjs', config)
    assert.equal(readback.code, undefined)
    assert.equal((await io.plan(deploy, web)).code, undefined)
    const receipt = JSON.parse(original)
    assert.equal(await webAdminReadinessDigest(receipt, originalCatalog.ledger, originalPolicy.contractSha256), receipt.evidence.webAdminAclSha256)
    assert.deepEqual(writes(await io.read()), baselineCalls)
    sub.diagnostic('ACL-BASELINE ' + JSON.stringify({ grants: approvedKeys.length, missing: 0, extra: 0, unauthorizedGrants: rejected.length,
      sources: ['INSTALL_SQL', ...revisions], grantor: 'techlongadmin', grantable: false, contractSha256: originalPolicy.contractSha256,
      controlReadback: 'PASS', webPlan: 'PASS' }))
  })
  for (const [index, [name, [filename]]] of Object.entries(aclMutations).entries()) await t.test(name, async sub => {
    const childEnv = { NODE_OPTIONS: `--import=${loader}`, TECHLONG_OFFLINE_ACL_MUTATION: name }
    if (index === 0) {
      const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', `import { adminAclPolicy } from './ops/platform-hosting-deploy-v1/permanent-admin-acl.mjs';
        const { grants, contractSha256 } = await adminAclPolicy(); console.log(JSON.stringify({ count: grants.length, contractSha256 }));`],
      { cwd: root, env: { ...process.env, ...childEnv }, windowsHide: true })
      const variant = JSON.parse(stdout)
      assert.equal(variant.count, originalPolicy.grants.length - 1)
      assert.notEqual(variant.contractSha256, originalPolicy.contractSha256)
      sub.diagnostic(`effective grants ${originalPolicy.grants.length} → ${variant.count}; recalculated contract changed`)
    }
    const output = join(folder, 'deploy-web-blocked-' + index + '.json')
    const expected = 'PLATFORM_PERMANENT_CONTROL_ADMIN_ACL_READINESS'
    const rejectedConfig = await io.run('build-permanent-foundation-config.mjs', [folder, '--web', '--out', output], 1, childEnv)
    assert.equal(rejectedConfig.code, expected)
    assert.equal(rejectedConfig.awsRequests, 0)
    await assert.rejects(readFile(output), { code: 'ENOENT' })
    assert.equal((await io.run(deploy, ['plan', '--config', web, '--offline-adapter', adapter,
      '--out', join(folder, 'blocked-web-plan-' + index + '.json')], 2, childEnv)).code, expected)

    const copy = await io.read()
    const database = current(copy).controlSim
    const changed = { ...canonical, [filename]: mutateAclSql(name, canonical[filename]) }
    if (name.startsWith('C07')) {
      const mutated = replay(changed)
      const removed = diff(replayed, mutated)
      const added = diff(mutated, replayed)
      assert.deepEqual(diff(removed, database.webAdministrationGrants), [])
      assert.deepEqual(diff(added, database.webAdministrationGrants), added)
      const named = scopes.indexOf(name)
      const expectedRemoved = named !== -1 ? [omitted[named]] : name === 'C07 wrong role'
        ? originalPolicy.grants.filter(row => row.table === 'plans' && row.column && ['INSERT', 'UPDATE'].includes(row.operation)).map(identity) : []
      const expectedAdded = name === 'C07 sensitive column' ? [['users:is_platform_admin:UPDATE', webLogin]]
        : name === 'C07 whole table' ? [['users::UPDATE', webLogin]]
          : name === 'C07 PUBLIC table' ? [['users::SELECT', 'PUBLIC']]
            : name === 'C07 wrong role' ? expectedRemoved.map(key => [key, webhookLogin]) : []
      assert.deepEqual(removed.map(row => [identity(row), row.grantee]).sort(), expectedRemoved.map(key => [key, webLogin]).sort())
      assert.deepEqual(added.map(row => [identity(row), row.grantee]).sort(), expectedAdded.sort())
      assert.ok([...removed, ...added].every(row => row.grantor === 'techlongadmin' && !row.grantable))
      database.webAdministrationGrants = [...diff(database.webAdministrationGrants, removed), ...added]
      assert.deepEqual(diff(database.webAdministrationGrants, originalCatalog.webAdministrationGrants), added)
      assert.deepEqual(diff(originalCatalog.webAdministrationGrants, database.webAdministrationGrants), removed)
      sub.diagnostic('ACL-MUTATION ' + JSON.stringify({ name, removed, added }))
    } else {
      database.webAdministrationGuard = readWebGuard(changed['0030_platform_web_administration.sql'] + '\n' + changed['0031_platform_web_administration_review.sql'])
      assert.notDeepEqual(database.webAdministrationGuard, originalCatalog.webAdministrationGuard)
    }
    await io.save(copy)
    try {
      const denied = await io.plan('prepare-platform-control.mjs', config, 2)
      assert.equal(denied.code, name.startsWith('C07') ? 'CONTROL_ADMIN_ACL_READBACK' : 'CONTROL_ADMIN_ACL_GUARD')
      assert.equal(denied.controlReceipt, undefined)
      const after = await io.read()
      assert.deepEqual(writes(after), baselineCalls)
      assert.equal(current(after).controlSim.writes, catalogWrites)
      assert.equal(await readFile(readiness, 'utf8'), original)
      assert.equal(await readFile(web, 'utf8'), webBytes)
      sub.diagnostic(`${expected}; ${denied.code}; provider/SQL writes and Web receipts=0, receipts unchanged`)
    } finally { await io.save(stable) }
  })
  assert.equal((await io.plan('prepare-platform-control.mjs', config)).code, undefined)
  assert.equal((await io.plan(deploy, web)).code, undefined)
  assert.equal(await readFile(readiness, 'utf8'), original)
  assert.deepEqual(writes(await io.read()), baselineCalls)
})

test('recover-acceptance resumes the exact pending Web plan without publishing Web again', { timeout: 330_000 }, async t => {
  const { io, folder, target, current } = await privateInitScene(t)
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  const readiness = join(folder, 'control-readiness.json')
  const config = (await io.runNpm(folder, 'foundation:config', '--out', join(folder, 'deploy-web.json'))).output
  const original = await io.read()
  current(original).clock = current(original).controlSim.session.expiresAt + 1000
  await io.save(original)
  const approved = await io.plan(deploy, config)
  const failed = await io.apply(deploy, config, approved, 2)
  assert.equal(failed.stage, 'ACCEPTANCE')
  assert.equal(failed.code, 'PLATFORM_PERMANENT_CONTROL_RECORD_READBACK')
  assert.equal(failed.hold, true)
  const evidence = dirname(failed.evidence)
  const originals = await Promise.all([readiness, config, approved.out, failed.evidence].map(file => readFile(file, 'utf8')))
  const key = `platform#${target.account}#${target.region}#${approved.manifest.scope.stackName}`
  const resume = (status = 0, digest = approved.sha256) => io.run(deploy, ['recover-acceptance', '--config', config,
    '--offline-adapter', adapter, '--plan', approved.out, '--approve', digest, '--evidence', evidence], status)
  const pending = await io.read()
  assert.equal(pending.locks[key].state.S, 'PENDING')
  assert.equal(pending.locks[key].approval.S, approved.sha256)
  const importJournal = join(folder, 'control-data-import.run.json')
  assert.equal((await io.importNpm(folder, [], 2)).code, 'PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
  const blockedImport = JSON.parse(await readFile(importJournal, 'utf8'))
  assert.deepEqual(blockedImport.phases.scan.state, {})
  blockedImport.programSha256 = 'd'.repeat(64)
  await writeFile(importJournal, JSON.stringify(blockedImport))
  assert.equal((await resume(2, '1'.repeat(64))).code, 'APPROVED_PLAN_MISMATCH')
  const drift = structuredClone(pending)
  const container = current(drift).stacks.platform.template.Resources.TaskDefinition.Properties.ContainerDefinitions[0]
  container.Image = container.Image.replace(/sha256:[a-f0-9]{64}$/, 'sha256:' + 'f'.repeat(64))
  await io.save(drift)
  assert.equal((await resume(2)).code, 'WEB_ACCEPTANCE_RECOVERY_RELEASE_CHANGED')
  assert.equal(writes(await io.read()).length, writes(drift).length)
  const other = structuredClone(pending)
  other.locks[key].approval.S = '2'.repeat(64)
  await io.save(other)
  assert.equal((await resume(2)).code, 'WEB_ACCEPTANCE_RECOVERY_ORIGINAL_LOCK_REQUIRED')
  assert.equal(writes(await io.read()).length, writes(other).length)
  await io.save(pending)
  const attempted = current(pending)
  Object.assign(attempted.privateInit, { exitAfterRun: true, loseResult: true, definitionPending: true })
  attempted.acceptanceReadbackDenied = true
  await io.save(pending)
  await resume(77)
  const interrupted = await io.read()
  assert.equal(interrupted.locks[key].state.S, 'ACTIVE')
  assert.equal(current(interrupted).controlSim.writes, current(pending).controlSim.writes + 1)
  const notVerified = await resume(2)
  assert.equal(notVerified.code, 'PLATFORM_PERMANENT_CONTROL_RECORD_READBACK')
  assert.equal(notVerified.lockReleased, false)
  const held = await io.read()
  assert.equal(held.locks[key].state.S, 'PENDING')
  assert.equal(held.locks[key].approval.S, approved.sha256)
  assert.equal(current(held).controlSim.writes, current(interrupted).controlSim.writes)
  assert.deepEqual(current(held).controlSim.record, current(pending).controlSim.record)
  delete current(held).acceptanceReadbackDenied
  await io.save(held)
  const done = await resume()
  assert.equal(done.outcome, 'WEB_ACCEPTANCE_RECOVERED', JSON.stringify(done))
  assert.equal(done.website.controlRecord, true)
  assert.equal(done.webWrites, 0)
  assert.equal(done.lockReleased, true)
  assert.equal(done.cleanupComplete, false)
  assert.ok(done.pending.length > 0 && done.pending.every(row => row.step === 'TASK_DEFINITION'))
  assert.equal((await resume()).outcome, 'WEB_ACCEPTANCE_RECOVERED')
  const recovered = await io.read()
  assert.equal(recovered.locks[key], undefined)
  const lateCalls = recovered.calls.slice(pending.calls.length)
  assert.equal(lateCalls.filter(row => row.operation === 'ecs:run-task').length, 2)
  assert.ok(!lateCalls.some(row => /^cloudformation:(create|execute|update|delete)-|^ecs:update-service$/.test(row.operation)))
  assert.equal(current(recovered).controlSim.writes, current(interrupted).controlSim.writes)
  assert.equal(current(recovered).controlSim.orderWrites, current(pending).controlSim.orderWrites)
  assert.deepEqual(await Promise.all([readiness, config, approved.out, failed.evidence].map(file => readFile(file, 'utf8'))), originals)
  const recoveredProof = await readFile(done.evidence, 'utf8')
  assert.doesNotMatch(recoveredProof, /saas_session=|postgresql:\/\/|synthetic-master-credential-only/)
  Object.assign(current(recovered).privateInit, { definitions: {}, definitionPending: false, loseResult: false })
  await io.save(recovered)
  assert.equal((await resume()).cleanupComplete, true)
  const clean = await io.read()
  verifyPrivateInitCleanup(clean, current(clean))
  current(clean).importDb = importDatabase({ number: 2 })
  await io.save(clean)
  assert.equal((await io.importNpm(folder)).outcome, 'CONTROL_IMPORT_PLAN')
  t.diagnostic('Same approval and lock; one session-only SQL commit; one read-only ambiguous-result recovery; failed HTTP retained lock; zero Web writes; import preview could acquire after acceptance.')
})

test('Stripe S21–S32 incrementally upgrades a recovered legacy Web deployment with immutable local receipts', { timeout: 480_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t, { region: 'ca-central-1', domain: 'console.legacy-upgrade.example.org',
    tenantDomain: 'legacy-upgrade.example.org' })
  const path = name => join(folder, name)
  const read = async name => JSON.parse(await readFile(path(name), 'utf8'))
  const save = (name, value) => writeFile(path(name), JSON.stringify(value, null, 2) + '\n')
  const runPrepare = (...args) => io.runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, ...args)
  const history = () => io.run(deploy, ['history', folder])
  const webPlan = config => io.run(deploy, ['plan', '--config', config, '--offline-adapter', adapter, '--out', path('web.plan.json')])
    .then(result => ({ ...result, out: result.output }))
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  const initial = (await io.runNpm(folder, 'foundation:config', '--web')).output
  const first = await webPlan(initial)
  assert.equal(first.manifest.details.deploymentMode, 'INSTALL')
  const published = await io.apply(deploy, initial, first)
  const local = await read('deploy-web.json')
  const savedReadiness = { ...local.controlReceipt, evidence: {
    databaseSwitchSha256: local.controlReceipt.evidence.databaseSwitchSha256,
    migration0014ReadbackSha256: local.controlReceipt.evidence.migration0014ReadbackSha256,
    secretBindingsSha256: local.controlReceipt.evidence.secretBindingsSha256,
  } }
  const legacy = { ...local, controlReceipt: savedReadiness }
  first.manifest.configSha256 = hash(legacy)
  first.manifest.details.binding.receiptSha256 = hash(savedReadiness)
  delete first.manifest.details.deploymentMode
  delete first.manifest.details.resources
  const originalApproval = hash(first.manifest)
  const originalResult = `evidence/${originalApproval}-web-acceptance-recovered.json`
  await rename(path('history'), join(dirname(folder), 'test-bootstrap-history'))
  await save('deploy-web.json', legacy)
  await save('web.plan.json', first.manifest)
  await save('control-readiness.json', savedReadiness)
  await save(originalResult, { ok: true, outcome: 'WEB_ACCEPTANCE_RECOVERED', approval: originalApproval,
    runtime: published.runtime, website: published.website, webWrites: 0, lockReleased: true })
  const archived = ['deploy.json', 'deploy-control.json', 'deploy-web.json', 'web.plan.json', 'control-readiness.json', originalResult]
  const oldBytes = Object.fromEntries(await Promise.all(archived.map(async name => [name, await readFile(path(name))])))
  const state = await io.read()
  const instance = current(state)
  const provider = await read('provider-state.json')
  seedDeployedPreparationInventory(provider, instance, local.target, first.manifest.details.environment.rdsEncryptionKeyArn, published.runtime)
  instance.controlSim.ledger = instance.controlSim.ledger.filter(row => Number(row.filename.slice(0, 4)) <= 14)
  instance.controlSim.stripeIndex = 'legacy'
  for (const key of Object.keys(instance.controlSim).filter(name => /^stripe.*Acl$/.test(name))) delete instance.controlSim[key]
  instance.controlSim.businessTables = controlHistory()
  const originalLedger = structuredClone(instance.controlSim.ledger)
  const dbWritesBefore = instance.controlSim.writes
  await io.save(state)
  await save('provider-state.json', provider)
  const originalTarget = await read('target.json')
  await save('target.json', { ...originalTarget, stripe: { enabled: true, mode: 'test', publishableKey: 'pk_test_incremental_synthetic' } })
  const preparation = await runPrepare().catch(error => {
    const output = JSON.parse(error.stdout || '{}')
    throw Error(JSON.stringify(output.issues ?? { code: output.code, step: output.step, stderr: error.stderr }))
  })
  assert.deepEqual(preparation.issues, [])
  assert.equal(preparation.stripe.costs.newSecrets, 2)
  const baseline = (await history()).accepted[0]
  assert.equal(baseline.approval, originalApproval)
  assert.equal(baseline.evidenceKind, 'legacy-recovered-web')
  for (const [name, ref] of Object.entries(baseline.files)) {
    const bytes = await readFile(path('history/' + ref.file))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), ref.sha256)
    if (oldBytes[name]) assert.deepEqual(bytes, oldBytes[name])
  }
  assert.equal((await read('history/' + baseline.files['target.json'].file)).stripe, undefined)
  await save('provider-state.json', { ...await read('provider-state.json'), stripeWriteFailure: 'webhookSecret' })
  await assert.rejects(runPrepare('--apply', '--approve', preparation.approval), /STRIPE_SECRET_WRITE_UNCONFIRMED/)
  assert.equal((await history()).current, baseline.version)
  const partial = await read('provider-state.json')
  assert.equal(partial.writes.filter(row => row === 'stripe:create-secret').length, 1)
  await save('provider-state.json', { ...partial, stripeWriteFailure: undefined, loseOnce: 'iam:put-role-policy' })
  await assert.rejects(runPrepare('--apply', '--approve', preparation.approval), /AWS_REQUEST_UNCONFIRMED/)
  assert.equal((await history()).current, baseline.version)
  assert.equal((await runPrepare('--apply', '--approve', preparation.approval)).outcome, 'FOUNDATION_PREPARE_READY')
  const prepared = await read('provider-state.json')
  assert.deepEqual(prepared.writes.slice(provider.writes.length).sort(),
    ['iam:put-role-policy', 'stripe:create-secret', 'stripe:create-secret'].sort())
  const ready = await io.read()
  current(ready).stripeSecrets = prepared.stripeSecrets
  current(ready).foundationBase.policies = prepared.basePolicies
  await io.save(ready)
  const controlPlan = await io.controlNpm(folder)
  assert.ok(Object.values(controlPlan.resources).every(row => row.disposition === 'reuse'))
  const control = await io.controlNpm(folder, ['--apply'])
  assert.equal(control.createdSecrets, 0)
  assert.equal(control.policyWrites, 0)
  const initPreview = await io.initNpm(folder)
  const expectedMigrations = ['0025','0026','0027','0028','0029','0030','0031']
  assert.deepEqual(initPreview.plan.live.ledger.slice(14).map(row => row.filename.slice(0, 4)), expectedMigrations)
  const beforeMigration = await io.read()
  current(beforeMigration).privateInit.loseResult = true
  await io.save(beforeMigration)
  const initialization = await io.initNpm(folder, ['--apply'])
  assert.equal(initialization.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(initialization.temporaryTaskAttempts, 2)
  const migrated = await io.read()
  assert.deepEqual(current(migrated).controlSim.ledger.slice(0, 14), originalLedger)
  assert.deepEqual(current(migrated).controlSim.ledger.slice(14).map(row => row.filename.slice(0, 4)), expectedMigrations)
  assert.equal(current(migrated).controlSim.writes, dbWritesBefore + 1)
  const upgradedTables = await inspectModeledHistory(io, await read('deploy-control.json'), local.scope)
  const beforeHistory = controlHistoryReadback(instance.controlSim.businessTables)
  assert.deepEqual(controlHistoryReadback(upgradedTables, instance.controlSim.businessTables), beforeHistory)
  t.diagnostic(JSON.stringify({ historyTables: beforeHistory, appliedSql: current(migrated).controlSim.billingSql.length }))
  assert.deepEqual(current(migrated).databases, instance.databases)
  assert.deepEqual(current(migrated).controlFoundation.secrets, instance.controlFoundation.secrets)
  const candidate = (await io.runNpm(folder, 'foundation:config', '--web')).output
  assert.notEqual(candidate, initial)
  assert.equal((await io.runNpm(folder, 'foundation:config', '--web')).output, candidate)
  const update = await webPlan(candidate)
  assert.equal(update.manifest.details.deploymentMode, 'UPDATE')
  assert.deepEqual(update.manifest.details.foundation.stacks.map(row => row.action), ['noop', 'noop'])
  assert.deepEqual(update.manifest.details.web.changes, { Service: 'Modify', TaskDefinition: 'Modify' })
  await io.fault('bootstrap', 'web-rollback')
  assert.equal((await io.apply(deploy, candidate, update, 2)).outcome, 'ROLLED_BACK')
  assert.equal((await history()).current, baseline.version)
  await io.fault('bootstrap', undefined)
  const retry = await webPlan(candidate)
  const beforeWeb = await io.read()
  current(beforeWeb).fault = 'web-lost-execute-ack'
  current(beforeWeb).webTargetUnhealthy = true
  await io.save(beforeWeb)
  const unconfirmed = await io.apply(deploy, candidate, retry, 2)
  assert.equal(unconfirmed.outcome, 'RESULT_UNCONFIRMED')
  assert.match(unconfirmed.code, /EXECUTE_ACK_LOST|REQUEST_UNCONFIRMED/)
  assert.equal(unconfirmed.readbackCode, 'OFFLINE_OPERATOR_INTERRUPTED_BEFORE_WEB_READY')
  assert.equal((await history()).current, baseline.version)
  const settled = await io.read()
  delete current(settled).fault
  delete current(settled).webTargetUnhealthy
  await io.save(settled)
  const controlBytes = await readFile(path('deploy.json'))
  const objectsBefore = new Set(await readdir(path('history/objects')))
  await save('deploy.json', { ...await read('deploy.json'), private_key: 'synthetic-not-archivable' })
  const partialPublication = await io.apply(deploy, candidate, retry, 2)
  assert.equal(partialPublication.stage, 'DEPLOYMENT_HISTORY')
  assert.equal(partialPublication.webAccepted, true)
  assert.equal(partialPublication.code, 'DEPLOYMENT_HISTORY_PRIVATE_MATERIAL')
  assert.equal((await history()).current, baseline.version)
  const partialObjects = (await readdir(path('history/objects'))).filter(name => !objectsBefore.has(name))
  assert.ok(partialObjects.length > 0)
  const partialFiles = []
  for (const sha256 of partialObjects) for (const name of await readdir(path(`history/objects/${sha256}`))) {
    const file = `history/objects/${sha256}/${name}`
    assert.equal(createHash('sha256').update(await readFile(path(file))).digest('hex'), sha256)
    partialFiles.push({ file, sha256 })
  }
  await writeFile(path('deploy.json'), controlBytes)
  const recovered = await io.apply(deploy, candidate, retry)
  assert.equal(recovered.deploymentMode, 'RESUME')
  assert.equal(recovered.writes, 0)
  for (const { file, sha256 } of partialFiles) assert.equal(createHash('sha256').update(await readFile(path(file))).digest('hex'), sha256)
  t.diagnostic(`S29 partial history objects=${partialFiles.length} valid and retained; current pointer unchanged until resume; resume writes=0`)
  assert.equal((await io.stripeStatusNpm(folder)).payments, 'READY')
  const active = await history()
  assert.deepEqual(active.accepted.map(row => row.previousVersion), [baseline.version, null])
  const businessWrites = state => writes(state).filter(row =>
    /^(?:cloudformation:(?:create|execute|update|delete)-|iam:(?:create|put|delete)-|secretsmanager:(?:create|put|delete)-|rds:modify-|ecs:(?:register|update|delete)-)/.test(row.operation))
  const successful = await io.read()
  assert.deepEqual(businessWrites(successful).slice(businessWrites(beforeWeb).length).map(row => row.operation),
    ['cloudformation:create-change-set','cloudformation:execute-change-set'])
  const deployedContainer = current(successful).stacks.platform.template.Resources.TaskDefinition.Properties.ContainerDefinitions[0]
  const { stdout: billingEvidence } = await exec(process.execPath, ['--experimental-transform-types', '--test', '--test-name-pattern',
    'S13 deployed Stripe task', 'tests/platform-stripe-independent.test.mjs'], { cwd: root, windowsHide: true, env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'NODE_TEST_CONTEXT')),
    TEST_STRIPE_STANDALONE_WEB_TASK: JSON.stringify({ region: originalTarget.region, renewals: 3,
      variables: Object.fromEntries(deployedContainer.Environment.map(({ Name, Value }) => [Name, Value])),
      secretBindings: deployedContainer.Secrets, providerLedgerPath: io.statePath, foundationStackName: io.byName('bootstrap'),
      drainCheckoutFlag: 'false', controlHistory: upgradedTables }),
  } }).catch(error => { throw Error(error.stdout || error.stderr || error.message) })
  assert.match(billingEvidence, /# pass 1/)
  assert.match(billingEvidence, /S13 payment=1, renewal=3, new subscriptions=0, tenant instances=0, child starts=0/)
  t.diagnostic(billingEvidence.split('\n').find(line => line.includes('S13 payment=')))
  const repeated = []
  for (let run = 0; run < 2; run++) {
    const before = await io.read()
    const noop = await webPlan(candidate)
    assert.equal(noop.manifest.details.deploymentMode, 'ALREADY_READY')
    const applied = await io.apply(deploy, candidate, noop)
    assert.equal(applied.outcome, 'ALREADY_READY')
    assert.equal(applied.deploymentHistory.created, false)
    const after = await io.read()
    assert.deepEqual(businessWrites(before), businessWrites(after))
    assert.equal(current(after).controlSim.writes, current(before).controlSim.writes)
    repeated.push({ outcome: applied.outcome, cloudWrites: applied.writes, databaseWrites: 0, historyVersions: 0 })
  }
  assert.deepEqual(await history(), active)
  const desired = await read('target.json')
  await save('target.json', { ...desired, network: { ...desired.network, internetGatewayId: 'igw-01010101' } })
  await assert.rejects(runPrepare(), /DEPLOYMENT_INCREMENTAL_SCOPE_CHANGED/)
  assert.deepEqual(businessWrites(await io.read()), businessWrites(successful))
  await save('target.json', desired)
  for (const file of ['deploy-web.json', 'web.plan.json', originalResult]) assert.deepEqual(await readFile(path(file)), oldBytes[file])
  const deleteOutput = await io.run(retire, ['plan', folder, '--offline-adapter', deleteMaterialsAdapter])
  assert.equal(deleteOutput.ok, true)
  const deletion = JSON.parse(await readFile(deleteOutput.evidence, 'utf8'))
  const deleteConfigs = (await readdir(path('delete-runs'))).filter(name => /^materials-[a-f0-9]{64}\.json$/.test(name))
  assert.equal(deleteConfigs.length, 1)
  const removal = await read('delete-runs/' + deleteConfigs[0])
  assert.equal(removal.materials.target.release.image, legacy.target.release.image)
  assert.deepEqual(removal.materials.target.stackIds, originalTarget.stackIds)
  assert.ok(removal.materials.stages.some(stage => stage.kind === 'web' && stage.approval === retry.sha256 &&
    stage.receiptIds.includes(originalTarget.stackIds.platform)))
  assert.deepEqual(Object.entries(removal.materials.created).filter(([key]) => /^stripe/.test(key)).map(([, approval]) => approval),
    [preparation.approval, preparation.approval])
  assert.deepEqual(deletion.details.objects.filter(row => /^prepared-foundation:stripe/.test(row.id)).map(row => [row.id, row.action]).sort(),
    [['prepared-foundation:stripeApiTest', 'delete'], ['prepared-foundation:stripeWebhookTest', 'delete']])
  assert.deepEqual(businessWrites(await io.read()), businessWrites(successful))
  t.diagnostic(JSON.stringify({ legacyApproval: originalApproval, legacyFiles: baseline.files, previousLedger: 14, appendedMigrations: expectedMigrations,
    databaseWrites: 1, preservedCustomerHistory: true, prepareWrites: prepared.writes.slice(provider.writes.length),
    firstWebWrites: unconfirmed.writes, resumeWebWrites: recovered.writes, sameVersion: repeated, databaseAttempts: initialization.temporaryTaskAttempts,
    webStoppedBeforeHealth: unconfirmed.outcome, deletePreview: deleteOutput.code ?? deleteOutput.ok,
    deletionRecognizedStripe: 2, originalReceiptRetained: true, rolledBackBeforeRetry: true }))
})

test('foundation:import-data restores stopped scan output through the UTF-8 CLI without new tasks', { timeout: 320_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t)
  await io.initNpm(folder)
  await io.initNpm(folder,['--apply'])
  const ready = await io.read()
  current(ready).importDb=importDatabase({number:4})
  Object.assign(current(ready).privateInit,{ definitionPending:true, importCliFixture:true, importEmptyIntentOnce:true })
  await io.save(ready)
  const first=await io.importNpm(folder,[],2)
  assert.equal(first.outcome,'CONTROL_IMPORT_CLEANUP_PENDING')
  assert.equal(first.resultRecoveryStatus,'RETRY_READBACK')
  assert.equal(first.rescanRequired,false)
  const failure=first.pending.find(row=>row.step==='RESULT_READBACK')
  assert.equal(failure.code,'CONTROL_IMPORT_AWS_JSON_INVALID')
  assert.equal(failure.aws.operation,'dynamodb:get-item')
  assert.equal(failure.aws.exitCode,0)
  assert.equal(failure.aws.attempts,1)
  assert.equal(failure.aws.transport,'EMPTY_STDOUT')
  const file=join(folder,'control-data-import.run.json')
  const legacy=JSON.parse(await readFile(file,'utf8'))
  const phase=legacy.phases.scan
  assert.equal(phase.state.exitCode,0)
  assert.equal(phase.state.taskStopped,phase.state.run.id)
  assert.equal(phase.state.secret.cleaned,true)
  assert.equal(phase.state.captured,undefined)
  assert.equal(legacy.previewApproval,undefined)
  legacy.programSha256='a'.repeat(64)
  // The previous CLI adapter did not record an output-specific transport code.
  delete phase.pending.find(row=>row.step==='RESULT_READBACK').aws.transport
  phase.state.pending=phase.pending
  const original=JSON.stringify(legacy,null,2)
  const retained=await io.read()
  const ddb=phase.state.package.out
  const keys=[...phase.state.package.parts,ddb['sql-plan'],ddb.result]
  assert.ok(keys.every(key=>retained.locks[key]?.payload?.S))
  assert.equal(retained.locks[ddb['sql-intent']],undefined)
  assert.ok(retained.calls.slice(ready.calls.length).some(row=>row.operation==='dynamodb:get-item' && row.input.Key.operationKey.S===ddb['sql-intent']))
  assert.equal(current(retained).privateInit.groups[phase.state.group.id],undefined)
  const lock=Object.keys(retained.locks).find(key=>retained.locks[key].owner?.S===phase.owner)
  assert.ok(lock)
  const badResults=[
    ['missing sql-plan',state=>delete state.locks[ddb['sql-plan']],'CONTROL_IMPORT_RESULT_MISSING'],
    ['missing result',state=>delete state.locks[ddb.result],'CONTROL_IMPORT_RESULT_MISSING'],
    ['invalid json',state=>{state.locks[ddb['sql-plan']].payload.S='{'} ,'CONTROL_IMPORT_RESULT_JSON_INVALID'],
    ['wrong approval',state=>{const row=JSON.parse(state.locks[ddb.result].payload.S);row.approval='b'.repeat(64);state.locks[ddb.result].payload.S=JSON.stringify(row)},'CONTROL_IMPORT_RESULT_BINDING'],
    ['wrong digest',state=>{const row=JSON.parse(state.locks[ddb.result].payload.S);row.value.approval='b'.repeat(64);state.locks[ddb.result].payload.S=JSON.stringify(row)},'CONTROL_IMPORT_RESULT_BINDING'],
    ['over limit',state=>{state.locks[ddb.result].payload.S='中'.repeat(120001)},'CONTROL_IMPORT_RESULT_TOO_LARGE'],
  ]
  const assertNoNewResources=(state,before)=>{
    const counts=Object.fromEntries(['ecs:run-task','secretsmanager:create-secret','iam:create-role','ec2:create-security-group']
      .map(operation=>[operation,state.calls.slice(before.calls.length).filter(row=>row.operation===operation).length]))
    assert.deepEqual(Object.values(counts),[0,0,0,0])
    assert.equal(current(state).importDb.connections,current(before).importDb.connections)
    assert.equal(state.databaseReads,before.databaseReads)
    assert.equal(current(state).importDb.writes,0)
    assert.equal(current(state).importDb.sourceWrites,0)
    assert.equal(current(state).importDb.sqlCommits,0)
    assert.deepEqual(current(state).controlSim,current(before).controlSim)
    return { ...counts, databaseConnections:0, databaseWrites:0, databaseReinitializations:0 }
  }
  for (const [label,change,code] of badResults) await t.test(label,async()=>{
    const state=structuredClone(retained)
    change(state)
    await io.save(state)
    await writeFile(file,original)
    const out=await io.importNpm(folder,[],2)
    assert.equal(out.resultRecoveryStatus,'UNUSABLE')
    assert.equal(out.rescanRequired,true)
    assert.equal(out.canRepreview,false)
    assert.equal(out.pending.find(row=>row.step==='RESULT_READBACK').code,code)
    assert.doesNotMatch(out.next,/ --apply/)
    const after=await io.read()
    assertNoNewResources(after,state)
    assert.ok(after.locks[lock])
    assert.deepEqual(keys.map(key=>after.locks[key]),keys.map(key=>state.locks[key]))
  })
  const intact=structuredClone(retained)
  const scan=JSON.parse(intact.locks[ddb['sql-plan']].payload.S)
  const result=JSON.parse(intact.locks[ddb.result].payload.S)
  const unicode='中文、日本語 — café العربية 😀 \\ " '.repeat(4200)
  scan.value.inventory.specialData.encodingFixture=unicode
  intact.locks[ddb['sql-plan']].payload.S=JSON.stringify(scan)
  result.value.approval=hash(scan.value)
  intact.locks[ddb.result].payload.S=JSON.stringify(result)
  current(intact).privateInit.importReadFaults=['timeout','ProvisionedThroughputExceededException']
  await io.save(intact)
  await writeFile(file,original)
  const restored=await io.importNpm(folder)
  assert.equal(restored.outcome,'CONTROL_IMPORT_PLAN')
  assert.equal(restored.batch,legacy.id)
  assert.equal(restored.recoveredBatch.reusedScanResult,true)
  assert.equal(restored.recoveredBatch.taskIdentityEvidence,'ECS_STOPPED')
  assert.equal(restored.recoveredBatch.lockReleased,true)
  assert.equal(restored.cleanupStatus,'TASK_DEFINITION_ASYNC')
  assert.equal(restored.specialData.encodingFixture,unicode)
  assert.equal(await readFile(restored.recoveredBatch.originalJournal,'utf8'),original)
  const plan=JSON.parse(await readFile(restored.planFile,'utf8'))
  assert.equal(hash(plan.manifest),restored.approval)
  assert.equal(plan.manifest.programSha256,legacy.programSha256)
  assert.notEqual(plan.manifest.applyProgramSha256,legacy.programSha256)
  assert.deepEqual(plan.manifest.database,scan.value)
  const after=await io.read()
  const counts=assertNoNewResources(after,intact)
  assert.equal(after.locks[lock],undefined)
  assert.ok(keys.every(key=>after.locks[key]===undefined))
  const recoveryCalls=after.calls.slice(intact.calls.length)
  const readCalls=recoveryCalls.filter(row=>row.operation==='dynamodb:get-item' && row.input.Key.operationKey.S===ddb['sql-plan'])
  assert.ok(readCalls.length>=3 && readCalls.every(row=>row.input.ConsistentRead))
  assert.ok(recoveryCalls.some(row=>row.operation==='dynamodb:get-item' && row.input.Key.operationKey.S===ddb['sql-intent'] && row.input.ConsistentRead))
  for (const key of [...keys,lock]) {
    const deleted=recoveryCalls.findIndex(row=>row.operation==='dynamodb:delete-item' && row.input.Key.operationKey.S===key)
    assert.ok(deleted>=0)
    assert.ok(recoveryCalls.slice(deleted+1).some(row=>row.operation==='dynamodb:get-item' && row.input.Key.operationKey.S===key && row.input.ConsistentRead))
  }
  t.diagnostic(JSON.stringify({ recoveredBatch:legacy.id, ...counts, consistentPlanReads:readCalls.length,
    resultPayloadBytes:Buffer.byteLength(intact.locks[ddb['sql-plan']].payload.S), absentSqlIntent:true,
    independentDeletionReadbacks:keys.length+1, asyncDefinition:true, lockReleased:true }))
  assert.equal((await io.importNpm(folder)).approval,restored.approval)
  assertNoNewResources(await io.read(),after)
  const applied=await io.importNpm(folder,['--apply'])
  assert.equal(applied.outcome,'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED')
  assert.equal(current(await io.read()).importDb.sqlCommits,1)
})

test('foundation:import-data cleans the legacy failed scan before previewing with the fixed Neon TLS checks', { timeout: 320_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t,{region:'ca-central-1',domain:'console.import-cleanup.example.org',tenantDomain:'import-cleanup.example.org'})
  await io.initNpm(folder)
  await io.initNpm(folder,['--apply'])
  const initialized = await io.read()
  current(initialized).importDb = importDatabase({ number:2 })
  current(initialized).importDb.tls.source.encrypted = false
  Object.assign(current(initialized).privateInit, { definitionPending:true, groupDeleteFailures:['denied'] })
  await io.save(initialized)
  const failed = await io.importNpm(folder,[],2)
  assert.equal(failed.outcome,'CONTROL_IMPORT_CLEANUP_PENDING')
  assert.equal(failed.previewStatus,'FAILED')
  assert.equal(failed.databaseFailure.code,'CONTROL_IMPORT_TLS_UNENCRYPTED')
  assert.equal(failed.databaseFailure.side,'Neon')
  assert.equal(failed.databaseFailure.clientEncrypted,false)
  assert.equal(failed.cleanupStatus,'PENDING')
  assert.doesNotMatch(failed.next,/ --apply/)
  assert.equal(failed.pending[0].aws.providerCode,'UnauthorizedOperation')
  assert.equal(failed.pending[0].aws.operation,'ec2:delete-security-group')
  const file = join(folder,'control-data-import.run.json')
  const old = JSON.parse(await readFile(file,'utf8'))
  old.programSha256 = '0'.repeat(64)
  delete old.deferredDefinitions
  const phase = old.phases.scan
  const sg = phase.state.group.id
  assert.equal(failed.pending[0].aws.target.GroupId,sg)
  assert.equal(phase.state.exitCode,2)
  assert.equal(phase.state.taskStopped,phase.state.run.id)
  assert.equal(phase.state.secret.cleaned,true)
  assert.equal(phase.state.captured['sql-intent'],undefined)
  assert.equal((await io.importNpm(folder,['--apply'],2)).code,'CONTROL_IMPORT_PREVIEW_REQUIRED')
  Object.assign(phase.state.captured.result,{code:'CONTROL_IMPORT_CONNECTION_IDENTITY'})
  delete phase.state.captured.result.database
  phase.pending[0] = {step:'SECURITY_GROUP_ENI_PUBLIC_IPV4',code:'AWS_REQUEST_UNCONFIRMED',aws:{operation:'ec2:delete-security-group',target:{}}}
  phase.state.pending = phase.pending
  const legacy = JSON.stringify(old,null,2)
  const pending = await io.read()
  const tableLock = Object.entries(pending.locks).find(([key,row])=>key.startsWith('platform#') && row.owner?.S===phase.owner)?.[0]
  assert.ok(tableLock)
  assert.equal(pending.locks[tableLock].owner.S,phase.owner)
  assert.equal(current(pending).importDb.sqlCommits,0)

  const foreign = structuredClone(pending)
  current(foreign).privateInit.groups[sg].OwnerId='000000000000'
  await io.save(foreign)
  await writeFile(file,legacy)
  const rejected = await io.importNpm(folder,[],2)
  assert.ok(rejected.pending.some(row=>row.code==='CONTROL_IMPORT_GROUP_OWNERSHIP'))
  const foreignAfter = await io.read()
  assert.ok(foreignAfter.locks[tableLock])
  assert.ok(!foreignAfter.calls.slice(foreign.calls.length).some(row=>
    ['ec2:delete-security-group','ecs:run-task'].includes(row.operation)))

  for (const alreadyGone of [false,true]) {
    const recoveredState = structuredClone(pending)
    const provider = current(recoveredState).privateInit
    const db = current(recoveredState).importDb
    delete db.tls.source.encrypted
    db.tls.source.backend = alreadyGone
    provider.groupDeleteFailures = alreadyGone ? [] : ['dependency','lost-response']
    if (alreadyGone) {
      delete provider.groups[sg]
      for (const [key,rule] of Object.entries(provider.rules)) if (rule.GroupId === sg) delete provider.rules[key]
    }
    await io.save(recoveredState)
    await writeFile(file,legacy)
    const fresh = await io.importNpm(folder)
    assert.equal(fresh.outcome,'CONTROL_IMPORT_PLAN',JSON.stringify(fresh))
    assert.equal(fresh.previewStatus,'SUCCESS')
    assert.equal(fresh.cleanupStatus,'TASK_DEFINITION_ASYNC')
    assert.match(fresh.next,/ --apply$/)
    assert.equal(fresh.recoveredBatch.batch,old.id)
    assert.equal(fresh.recoveredBatch.databaseFailure.code,'CONTROL_IMPORT_CONNECTION_IDENTITY')
    assert.equal(fresh.recoveredBatch.originalCleanup[0].aws.target.GroupId,sg)
    assert.equal(fresh.recoveredBatch.newTasksDuringCleanup,0)
    assert.equal(fresh.recoveredBatch.lockReleased,true)
    assert.equal(await readFile(fresh.recoveredBatch.originalJournal,'utf8'),legacy)
    assert.equal(fresh.connections.source.databaseBackendTlsObserved,alreadyGone)
    assert.equal(fresh.connections.source.serverIdentityVerified,true)
    assert.equal(fresh.connections.target.databaseBackendTlsObserved,true)
    const after = await io.read()
    const calls = after.calls.slice(recoveredState.calls.length)
    const launches = calls.filter(row=>row.operation==='ecs:run-task')
    const release = calls.findIndex(row=>row.operation==='dynamodb:delete-item' && row.input.Key.operationKey.S===tableLock)
    assert.equal(launches.length,1)
    assert.notEqual(launches[0].input.startedBy,phase.state.run.definition.split('/').at(-1).split(':')[0])
    assert.ok(release>=0 && release<calls.indexOf(launches[0]))
    assert.equal(calls.filter(row=>row.operation==='ec2:delete-security-group' && row.input.GroupId===sg).length,alreadyGone?0:2)
    assert.ok(calls.some(row=>row.operation==='ec2:describe-security-groups' && row.input.GroupIds?.[0]===sg))
    assert.equal(calls.filter(row=>row.operation==='secretsmanager:create-secret').length,1)
    assert.equal(after.locks[tableLock],undefined)
    assert.equal(current(after).importDb.sqlCommits,0)
    assert.deepEqual(current(after).controlSim,current(initialized).controlSim)
  }
  t.diagnostic('Legacy stopped batch archived byte-for-byte; lost DeleteSecurityGroup response, delayed managed ENI and already absent SG; old tasks=0, unlock precedes fresh preview, Neon backend TLS false and true accepted.')
})

test('foundation:import-data reports TLS and identity failures at the npm entry', { timeout: 300_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t)
  await io.initNpm(folder)
  await io.initNpm(folder,['--apply'])
  const cases = [
    ['source', { authorized:false }, 'CONTROL_IMPORT_TLS_CERTIFICATE', 'certificateAuthorized'],
    ['source', { hostname:'other.neon.tech' }, 'CONTROL_IMPORT_TLS_HOSTNAME', 'serverIdentityVerified'],
    ['source', { database:'foreign' }, 'CONTROL_IMPORT_NEON_DATABASE_NAME', 'databaseMatches'],
    ['source', { login:'foreign' }, 'CONTROL_IMPORT_NEON_LOGIN', 'loginMatches'],
    ['source', { readOnly:false }, 'CONTROL_IMPORT_NEON_TRANSACTION_READ_ONLY', 'readOnlyMatches'],
    ['target', { backend:false }, 'CONTROL_IMPORT_RDS_BACKEND_TLS', 'databaseBackendTlsObserved'],
    ['target', { hostname:'different.rds.amazonaws.com' }, 'CONTROL_IMPORT_TLS_HOSTNAME', 'serverIdentityVerified'],
  ]
  for (const [side, fault, code, field] of cases) await t.test(`${side} ${field}`, async () => {
    const state=await io.read()
    current(state).importDb=importDatabase({number:2})
    Object.assign(current(state).importDb.tls[side],fault)
    await io.save(state)
    const result=await io.importNpm(folder,[],2)
    assert.equal(result.databaseFailure.code,code,JSON.stringify(result))
    assert.equal(result.databaseFailure.side,side==='source'?'Neon':'RDS')
    assert.equal(result.databaseFailure[field],false)
    assert.equal(result.previewStatus,'FAILED')
    assert.equal(result.cleanupStatus,'COMPLETE')
    assert.equal(result.canRepreview,true)
    assert.doesNotMatch(result.next,/ --apply/)
    assert.doesNotMatch(JSON.stringify(result),/neon-fixture-secret|postgresql?:\/\/|user0@example\.invalid/)
    assert.equal(current(await io.read()).importDb.writes,0)
  })
  t.diagnostic('Seven CLI failures exposed the precise side and failed TLS or identity check; every case was read-only with its temporary resources released.')
})

test('foundation:import-data restores 38 incident rows and preserves RDS seed and acceptance data', { timeout: 280_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t)
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  const ready = await io.read()
  const receipt = JSON.parse(await readFile(join(folder,'control-readiness.json'),'utf8'))
  current(ready).importDb = importIncidentDatabase(receipt.record)
  const baseline = structuredClone(current(ready).importDb.target)
  const init = structuredClone(current(ready).controlSim)
  await io.save(ready)
  const plan = await io.importNpm(folder)
  assert.equal(plan.outcome,'CONTROL_IMPORT_PLAN',JSON.stringify(plan))
  assert.deepEqual([plan.sourceRows,plan.insertRows,plan.reusedRows,plan.duplicateRows,plan.conflictRows,plan.excludedTables.length],[38,35,3,0,0,43])
  assert.deepEqual(plan.blockers,[])
  for (const [schema,tables] of Object.entries(importHistoricalTables)) for (const [name,count] of Object.entries(tables)) {
    assert.ok(plan.excludedTables.some(row=>row.table===`${schema}.${name}` && row.sourceRows===count && row.reason))
  }
  const counts = Object.fromEntries(Object.entries(plan.tables).filter(([key])=>key.startsWith('public.') && !plan.tables[key].reason)
    .map(([key,row])=>[key.slice(7),[row.sourceRows,row.insertRows,row.reusedRows]]))
  assert.deepEqual(counts,{ users:[6,6,0],products:[1,0,1],app_instance_templates:[4,3,1],app_instance_template_versions:[3,2,1],
    plans:[3,3,0],workspaces:[7,7,0],workspace_members:[7,7,0],subscriptions:[3,3,0],payment_records:[2,2,0],
    subscription_purchase_orders:[2,2,0] })
  for (const name of ['products','app_instance_templates','app_instance_template_versions']) {
    assert.equal(plan.tables['public.'+name].reuseReason,'RDS_INITIALIZED_DEFAULT_CATALOG')
    assert.equal(plan.reusedSha256[name],hash(baseline[name][0]))
  }
  const before = await io.read()
  assert.equal(current(before).importDb.historicalCountReads,43)
  current(before).importDb.loseCommit = true
  await io.save(before)
  const result = await io.importNpm(folder,['--apply'])
  assert.equal(result.outcome,'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED',JSON.stringify(result))
  assert.deepEqual([result.insertRows,result.reusedRows,result.conflictRows],[35,3,0])
  assert.deepEqual(result.readback.reusedSha256,plan.reusedSha256)
  assert.equal(result.readback.acceptanceSha256,plan.acceptanceSha256)
  const after = await io.read()
  const done = current(after)
  assert.equal(done.importDb.sqlCommits,1)
  assert.equal(done.importDb.sourceWrites,0)
  assert.ok(done.importDb.acceptanceReadbacksAfterCommit>=1)
  assert.deepEqual(done.controlSim,init)
  for (const [name,rows] of Object.entries(baseline)) assert.deepEqual(done.importDb.target[name].slice(0,rows.length),rows)
  assert.equal(done.importDb.target.plans.find(row=>row.id==='plan-0').template_version_id,baseline.app_instance_template_versions[0].id)
  assert.equal(done.importDb.target.deployment_jobs?.length ?? 0,0)
  for (const name of ['control-data-import.plan.json','control-data-import.run.json']) {
    assert.doesNotMatch(await readFile(join(folder,name),'utf8'),/fixture-must-not-emit|fixture@acceptance\.invalid|"theme":"classic"/)
  }
  verifyPrivateInitCleanup(after,done)
  await io.importNpm(folder,['--apply'])
  assert.equal(current(await io.read()).importDb.sqlCommits,1)
  const repeat = await io.importNpm(folder)
  assert.deepEqual([repeat.insertRows,repeat.duplicateRows,repeat.reusedRows],[0,35,3])
  t.diagnostic(JSON.stringify({ tables:counts, reusedRecordsUnchanged:3, acceptanceRowsUnchanged:7, cloudTemporaryResourcesClean:true }))
})

test('foundation:import-data requires a new policy preview and rejects catalog and acceptance drift', { timeout: 360_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t)
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  const receipt=JSON.parse(await readFile(join(folder,'control-readiness.json'),'utf8'))
  const initial=await io.read()
  const effects=[
    ['wrong template product',db=>{db.source.app_instance_templates[0].product_id='another-product'},'public.app_instance_templates','TARGET_ROWS_CONFLICT'],
    ['wrong version template',db=>{db.target.app_instance_template_versions[0].template_id='template-extra-1'},'public.app_instance_template_versions','TARGET_ROWS_CONFLICT'],
    ['incompatible version',db=>{db.source.app_instance_template_versions[0].version=2},'public.app_instance_template_versions','TARGET_ROWS_CONFLICT'],
    ['non-default ID collision',db=>{db.target.users.push({...db.source.users[0],name:'Existing different user'})},'public.users','TARGET_ROWS_CONFLICT'],
    ['natural key collision',db=>{db.target.users.push({...db.source.users[0],id:'another-user'})},'public.users','TARGET_ROWS_CONFLICT'],
    ['new table in historical schema',db=>{db.sourceHistory.t41_neon_b7400f56b97e406b85f0af60791a09b6.extra_business=1},
      't41_neon_b7400f56b97e406b85f0af60791a09b6.extra_business','UNKNOWN_TABLE'],
  ]
  for (const [label,mutate,table,reason] of effects) await t.test(label,async()=>{
    const state=await io.read()
    const db=importIncidentDatabase(receipt.record)
    mutate(db)
    current(state).importDb=db
    await io.save(state)
    const blocked=await io.importNpm(folder,[],2)
    assert.ok(blocked.blockers.some(row=>row.table===table && row.reason===reason),JSON.stringify(blocked.blockers))
    const after=await io.read()
    assert.equal(current(after).importDb.writes,0)
    assert.deepEqual(current(after).importDb.target,db.target)
    verifyPrivateInitCleanup(after,current(after))
  })
  const last=await io.read()
  current(last).importDb=importIncidentDatabase(receipt.record)
  await io.save(last)
  const review=await io.importNpm(folder)
  const planPath=join(folder,'control-data-import.plan.json'), journalPath=join(folder,'control-data-import.run.json')
  const old=JSON.parse(await readFile(planPath,'utf8')), journal=JSON.parse(await readFile(journalPath,'utf8'))
  const database=old.manifest.database
  delete database.policyRevision
  old.approval=hash(old.manifest)
  journal.previewApproval=old.approval
  journal.phases.scan.state.captured['sql-plan']=database
  journal.phases.scan.state.captured.result.approval=hash(database)
  const original=JSON.stringify(old,null,2)+'\n'
  const oldEvidence=join(folder,'evidence',`control-data-import-${old.approval}-plan.json`)
  await writeFile(planPath,original)
  await writeFile(oldEvidence,original)
  await writeFile(journalPath,JSON.stringify(journal))
  const stale=await io.importNpm(folder,['--apply'],2)
  assert.equal(stale.code,'CONTROL_IMPORT_PREVIEW_POLICY_CHANGED')
  const refreshed=await io.importNpm(folder)
  assert.notEqual(refreshed.batch,review.batch)
  assert.equal(refreshed.insertRows,35)
  assert.equal(await readFile(oldEvidence,'utf8'),original)
  const changed=await io.read()
  current(changed).importDb.target.app_instance_template_versions[0].default_configuration='{"theme":"warm"}'
  await io.save(changed)
  const drift=await io.importNpm(folder,['--apply'],2)
  assert.equal(drift.code,'CONTROL_IMPORT_REUSED_CATALOG_CHANGED',JSON.stringify(drift))
  const end=await io.read()
  assert.equal(current(end).importDb.sqlCommits,0)
  assert.equal(current(end).importDb.writes,0)
  assert.deepEqual(current(end).controlSim,current(initial).controlSim)
  verifyPrivateInitCleanup(end,current(end))
  await io.importNpm(folder)
  const acceptanceDrift=await io.read()
  current(acceptanceDrift).importDb.target.workspaces[0].name='Changed outside import'
  await io.save(acceptanceDrift)
  const rejected=await io.importNpm(folder,['--apply'],2)
  assert.equal(rejected.code,'CONTROL_IMPORT_ACCEPTANCE_CHANGED',JSON.stringify(rejected))
  const verified=await io.read()
  assert.equal(current(verified).importDb.writes,0)
  assert.equal(current(verified).importDb.target.workspaces[0].name,'Changed outside import')
  verifyPrivateInitCleanup(verified,current(verified))
})

test('foundation:import-data sends only an approved Neon snapshot projection through scoped temporary tasks', { timeout: 280_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t)
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  const init = await io.read()
  const db = current(init)
  const setup = structuredClone(db.controlSim)
  db.importDb = importDatabase()
  db.privateInit.definitionPending = true
  await io.save(init)
  const plan = await io.importNpm(folder)
  assert.equal(plan.outcome, 'CONTROL_IMPORT_PLAN',JSON.stringify(plan))
  assert.equal(plan.tables['public.users'].sourceRows,5011)
  assert.equal(plan.tables['public.users'].targetRows,1)
  assert.equal(plan.tables['public.users'].insertRows,5011)
  assert.equal(plan.tables['public.user_credentials'].reason,'PROTECTED_OPERATIONAL_DATA')
  assert.equal(plan.tables['public.deployment_jobs'].insertRows,0)
  assert.deepEqual(plan.blockers,[])
  assert.equal(plan.cleanupComplete,false)
  assert.deepEqual(plan.pending.map(row=>row.step),['TASK_DEFINITION'])
  assert.equal(plan.connections.source.databaseBackendTlsObserved,false)
  const before = await io.read()
  assert.equal(current(before).importDb.writes,0)
  assert.deepEqual(current(before).privateInit.importSecrets,{})
  assert.equal(before.databaseReads,init.databaseReads)
  current(before).importDb.loseCommit = true
  current(before).privateInit.loseImportResult = true
  await io.save(before)
  const loaded = await io.importNpm(folder,['--apply'])
  assert.equal(loaded.outcome,'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED',JSON.stringify(loaded))
  assert.equal(loaded.databaseVerified,true)
  assert.equal(loaded.cleanupComplete,false)
  assert.equal(loaded.tasks,3)
  const after = await io.read()
  const done = current(after)
  assert.equal(done.importDb.sqlCommits,1)
  assert.equal(done.importDb.sourceWrites,0)
  assert.ok(done.importDb.pages >= 18)
  assert.equal(done.importDb.target.users.length,5012)
  assert.equal(done.importDb.target.users[0].id,'protected-fixture')
  assert.equal(done.importDb.target.users[1].is_platform_admin,0)
  assert.equal(done.importDb.target.subscription_purchase_orders[0].status,'canceled')
  assert.equal(done.importDb.target.subscription_purchase_orders[0].provider,'manual')
  assert.equal(done.importDb.target.subscription_purchase_orders[0].provider_session_id,null)
  assert.equal(done.importDb.target.deployment_jobs?.length ?? 0,0)
  assert.equal(done.importDb.target.user_credentials?.length ?? 0,0)
  assert.deepEqual(done.controlSim,setup)
  assert.equal(after.databaseReads,init.databaseReads)
  assert.deepEqual(done.privateInit.importSecrets,{})
  assert.ok(!Object.keys(after.locks).some(key=>key.startsWith('control-init#') || after.locks[key].state?.S==='ACTIVE'))
  for (const name of ['control-data-import.plan.json','control-data-import.run.json']) {
    const local=await readFile(join(folder,name),'utf8')
    assert.ok(!local.includes('neon-fixture-secret')&&!local.includes('user0@example.invalid')&&!local.includes('postgres://'))
  }
  done.privateInit.definitions = {}
  done.privateInit.definitionPending = false
  await io.save(after)
  assert.equal((await io.importNpm(folder,['--apply'])).cleanupComplete,true)
  const repeated = await io.read()
  assert.equal(current(repeated).importDb.sqlCommits,1)
  assert.equal(current(repeated).importDb.writes,done.importDb.writes)
  assert.equal(repeated.calls.filter(row=>row.operation==='ecs:run-task').length,after.calls.filter(row=>row.operation==='ecs:run-task').length)
  verifyPrivateInitCleanup(repeated,current(repeated))
  const fresh=await io.importNpm(folder)
  assert.equal(fresh.tables['public.users'].insertRows,0)
  assert.equal(fresh.tables['public.users'].duplicateRows,5011)
  assert.equal((await io.importNpm(folder,['--apply'])).outcome,'CONTROL_IMPORT_ALREADY_PRESENT')
  const sameData = await io.read()
  assert.equal(current(sameData).importDb.writes,done.importDb.writes)
  verifyPrivateInitCleanup(sameData,current(sameData))
  t.diagnostic('5,011 users, 10 business tables; 1 SQL commit; lost SQL and task acknowledgement recovered by one strictly read-only task; same-plan repeat starts=0; new preview detects 5,011 duplicates and zero inserts')
})

test('foundation:import-data blocks drift and conflicts, rolls back and resumes a killed operator', { timeout: 300_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t,{region:'ca-central-1',domain:'data.fargate.example.org',tenantDomain:'fargate.example.org'})
  await io.initNpm(folder)
  await io.initNpm(folder,['--apply'])
  const prepared = await io.read()
  current(prepared).importDb = importDatabase({number:2})
  await io.save(prepared)
  for (const fault of ['identity','wrong-rds-vpc','wrong-rds-id']) {
    await io.fault('bootstrap',fault)
    const blocked=await io.importNpm(folder,[],2)
    assert.equal(blocked.outcome,'CONTROL_IMPORT_STOPPED',JSON.stringify(blocked))
    assert.equal(writes(await io.read()).length,writes(prepared).length)
  }
  await io.fault('bootstrap',undefined)
  const wrongDatabase=await io.read()
  current(wrongDatabase).importDb.wrongCa=true
  await io.save(wrongDatabase)
  const wrongCa=await io.importNpm(folder,[],2)
  assert.equal(wrongCa.databaseFailure.side,'RDS')
  assert.equal(wrongCa.databaseFailure.phase,'TARGET_CA')
  const wrongCaState=await io.read()
  delete current(wrongCaState).importDb.wrongCa
  current(wrongCaState).importDb.wrongOid=true
  await io.save(wrongCaState)
  const wrongReceipt=await io.importNpm(folder,[],2)
  assert.equal(wrongReceipt.code,'CONTROL_IMPORT_RDS_DATABASE_OID',JSON.stringify(wrongReceipt))
  assert.equal(wrongReceipt.databaseFailure.databaseOidMatches,false)
  assert.equal(wrongReceipt.cleanupComplete,true)
  const changed=await io.read()
  delete current(changed).importDb.wrongOid
  Object.assign(current(changed).importDb,{unknown:true,unknownTrigger:true})
  current(changed).importDb.target.users.push({id:'different',email:'user0@example.invalid'})
  await io.save(changed)
  const blocked=await io.importNpm(folder,[],2)
  assert.equal(blocked.outcome,'CONTROL_IMPORT_PREVIEW_BLOCKED',JSON.stringify(blocked))
  assert.equal(blocked.tables['public.users'].conflictRows,1)
  assert.ok(blocked.blockers.some(row=>row.reason==='UNKNOWN_TABLE'))
  assert.ok(blocked.blockers.some(row=>row.reason==='UNREVIEWED_TRIGGER'))
  assert.equal((await io.importNpm(folder,['--apply'],2)).code,'CONTROL_IMPORT_PREVIEW_BLOCKED')
  const tidy=await io.read()
  delete current(tidy).importDb.unknown
  delete current(tidy).importDb.unknownTrigger
  current(tidy).importDb.target.users.pop()
  await io.save(tidy)
  await io.importNpm(folder)
  const fail=await io.read()
  current(fail).importDb.failTable='plans'
  await io.save(fail)
  const rollback=await io.importNpm(folder,['--apply'],2)
  assert.equal(rollback.rollbackConfirmed,true,JSON.stringify(rollback))
  const rolledBack = await io.read()
  assert.equal(current(rolledBack).importDb.sqlCommits,0)
  assert.equal(current(rolledBack).importDb.target.users.length,1)
  delete current(rolledBack).importDb.failTable
  await io.save(rolledBack)
  await io.importNpm(folder)
  const interrupted=await io.read()
  current(interrupted).privateInit.exitAfterRun=true
  current(interrupted).importDb.failReadsAfterCommit=2
  await io.save(interrupted)
  await io.importNpm(folder,['--apply'],77)
  const unknown=await io.read()
  assert.equal(current(unknown).importDb.sqlCommits,1)
  const wrongCommand=await io.importNpm(folder,[],2)
  assert.equal(wrongCommand.code,'CONTROL_IMPORT_PREVIOUS_BATCH_PENDING')
  assert.match(wrongCommand.next,/ --apply$/)
  const uncertain=await io.importNpm(folder,['--apply'],2)
  assert.equal(uncertain.outcome,'CONTROL_IMPORT_COMMIT_UNCONFIRMED',JSON.stringify(uncertain))
  assert.equal(uncertain.databaseVerified,false)
  assert.equal(uncertain.cleanupComplete,true)
  const final=await io.read()
  assert.equal(current(final).importDb.sqlCommits,1)
  assert.equal(current(final).importDb.writes,current(unknown).importDb.writes)
  assert.equal(final.calls.filter(row=>row.operation==='ecs:run-task').length,unknown.calls.filter(row=>row.operation==='ecs:run-task').length+1)
  verifyPrivateInitCleanup(final,current(final))
  assert.equal((await io.importNpm(folder,['--apply'],2)).outcome,'CONTROL_IMPORT_COMMIT_UNCONFIRMED')
  assert.equal((await io.read()).calls.filter(row=>row.operation==='ecs:run-task').length,final.calls.filter(row=>row.operation==='ecs:run-task').length)
  t.diagnostic('Wrong account/VPC/RDS rejected before AWS writes; wrong database OID rejected before SQL writes; unknown tables, triggers and duplicate natural keys stop apply; failed INSERT rolls back; killed operator resumes without a second SQL write; failed readback remains unconfirmed')
})

test('foundation:init from PowerShell materials recovers a lost start and committed result with only read-only SQL recovery', { timeout: 200_000 }, async t => {
  const { io, folder, target, current, config } = await privateInitScene(t)
  const unavailable = await io.read()
  current(unavailable).controlFoundation.databaseFailure = 'ETIMEDOUT'
  await io.save(unavailable)
  assert.equal((await io.plan('prepare-platform-control.mjs', config, 2)).code, 'CONTROL_DATABASE_PRIVATE_CONNECTION_FAILED')
  const before = await io.read()
  const plan = await io.initNpm(folder)
  assert.equal(plan.outcome, 'CONTROL_INIT_PLAN')
  assert.equal(plan.plan.databaseState, 'AWAITING_PRIVATE_READ_ONLY_CATALOG')
  assert.equal(plan.plan.live.vpc, target.network.vpcId)
  assert.equal(plan.plan.live.subnets.length, 2)
  assert.equal(plan.plan.live.pins.length, 4)
  assert.equal(plan.plan.cost.addedFixedMonthlyAfterCleanup, 0)
  const preview = await io.read()
  assert.equal(preview.databaseReads, before.databaseReads)
  assert.equal(writes(preview).length, writes(before).length)
  const env = current(preview)
  delete env.controlFoundation.databaseFailure
  Object.assign(env.privateInit, { loseRunAck: true, loseResult: true, eniDelay: 3 })
  await io.save(preview)
  const result = await io.initNpm(folder, ['--apply'])
  assert.equal(result.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED', JSON.stringify(result))
  assert.equal(result.temporaryTaskAttempts, 2)
  assert.equal(result.cleanupComplete, true)
  assert.deepEqual(result.release, { image: plan.plan.live.image, sourceCommit: 'b'.repeat(40) })
  assert.equal(result.releaseReadback, false)
  const finished = await io.read()
  const initialized = current(finished)
  assert.equal(initialized.controlSim.writes, 1)
  assert.equal(initialized.controlSim.ledger.length, 21)
  assert.equal(finished.calls.filter(row => row.operation === 'ecs:run-task').length, 2)
  verifyPrivateInitCleanup(finished, initialized)
  const webPath = join(folder, 'deploy-web.json')
  const generated = await io.runNpm(folder, 'foundation:config', '--out', webPath)
  assert.equal(generated.awsRequests, 0)
  assert.deepEqual(JSON.parse(await readFile(webPath, 'utf8')).target.release, result.release)
  assert.ok((await io.plan(deploy, webPath)).manifest.details.web)
  for (const file of ['foundation-init.plan.json','control.plan.json','control-readiness.json']) {
    const contents = await readFile(join(folder, file), 'utf8')
    assert.ok(!contents.includes('synthetic-master-credential-only') && !contents.includes('postgresql://') && !contents.includes('saas_session='))
  }
  const beforeRepeat = await io.read()
  assert.equal((await io.initNpm(folder, ['--apply'])).outcome, result.outcome)
  assert.equal(writes(await io.read()).length, writes(beforeRepeat).length)
  await io.initNpm(folder)
  assert.equal((await io.initNpm(folder, ['--apply'])).outcome, result.outcome)
  const repeat = await io.read()
  assert.equal(current(repeat).controlSim.writes, 1)
  verifyPrivateInitCleanup(repeat, current(repeat))
  t.diagnostic(JSON.stringify({ initializeCommits: 1, initialRunTaskCalls: 1, recoveryRunTaskCalls: 1, repeatCommits: 0, released: true }))
})

test('foundation:init rejects drift in a second region and recovers timeout, delayed deletion and operator exit', { timeout: 220_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t, { region: 'ca-central-1', domain: 'control.fargate.example.org', tenantDomain: 'fargate.example.org' })
  const plan = await io.initNpm(folder)
  assert.equal(plan.plan.scope.region, 'ca-central-1')
  const safe = await io.read()
  const wrong = structuredClone(safe)
  current(wrong).fault = 'identity'
  await io.save(wrong)
  assert.equal((await io.initNpm(folder, ['--apply'], 2)).code, 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  assert.equal(writes(await io.read()).length, writes(safe).length)
  const badSecret = structuredClone(safe)
  Object.values(current(badSecret).controlFoundation.secrets)[0].VersionIdsToStages = {}
  await io.save(badSecret)
  const invalidSecret = await io.initNpm(folder, ['--apply'], 2)
  assert.equal(invalidSecret.code, 'PLATFORM_PERMANENT_CONTROL_SECRET_READBACK', JSON.stringify(invalidSecret))
  assert.equal(writes(await io.read()).length, writes(safe).length)
  for (const fault of ['wrong-rds-vpc', 'wrong-rds-id']) {
    const foreign = structuredClone(safe)
    current(foreign).fault = fault
    await io.save(foreign)
    const rejected = await io.initNpm(folder, ['--apply'], 2)
    assert.match(rejected.code, /^(CONTROL_INIT_RDS_SCOPE|PLATFORM_PERMANENT_RDS_)/)
    assert.equal(writes(await io.read()).length, writes(safe).length)
  }
  Object.assign(current(safe).privateInit, { timeout: true, eniDelay: 2, definitionPending: true })
  await io.save(safe)
  const pending = await io.initNpm(folder, ['--apply'], 2)
  assert.equal(pending.outcome, 'CONTROL_INIT_CLEANUP_PENDING', JSON.stringify(pending))
  assert.equal(pending.failure.code, 'CONTROL_INIT_TASK_TIMEOUT')
  assert.equal(pending.databaseReady, false)
  assert.equal(pending.webDeploymentAllowed, false)
  assert.deepEqual(pending.pending.map(row => row.step), ['TASK_DEFINITION'])
  const stopped = await io.read()
  const stalled = current(stopped).privateInit
  assert.equal(Object.values(stalled.tasks)[0].lastStatus, 'STOPPED')
  assert.deepEqual(stalled.groups, {})
  assert.deepEqual(stalled.roles, {})
  assert.equal(current(stopped).controlSim, undefined)
  stalled.definitions = {}
  stalled.timeout = false
  stalled.definitionPending = false
  await io.save(stopped)
  assert.equal((await io.initNpm(folder, ['--apply'], 2)).outcome, 'CONTROL_INIT_FAILED_CLEANED')
  await io.initNpm(folder)
  const occupied = await io.read()
  current(occupied).fault = 'nonempty'
  await io.save(occupied)
  const rejectedCatalog = await io.initNpm(folder, ['--apply'], 2)
  assert.equal(rejectedCatalog.outcome, 'CONTROL_INIT_FAILED_CLEANED')
  assert.equal(rejectedCatalog.code, 'CONTROL_EMPTY_CATALOG_REQUIRED')
  const afterRejection = await io.read()
  assert.equal(current(afterRejection).controlSim, undefined)
  verifyPrivateInitCleanup(afterRejection, current(afterRejection))
  delete current(afterRejection).fault
  await io.save(afterRejection)
  await io.initNpm(folder)
  const ready = await io.read()
  current(ready).privateInit.exitAfterRun = true
  await io.save(ready)
  await io.initNpm(folder, ['--apply'], 77)
  const interrupted = await io.read()
  const calls = interrupted.calls.filter(row => row.operation === 'ecs:run-task').length
  const resumed = await io.initNpm(folder, ['--apply'])
  assert.equal(resumed.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  const final = await io.read()
  assert.equal(final.calls.filter(row => row.operation === 'ecs:run-task').length, calls)
  assert.equal(current(final).controlSim.writes, 1)
  verifyPrivateInitCleanup(final, current(final))
  t.diagnostic(JSON.stringify({ targetDriftWrites: 0, outOfScopeCatalogWrites: 0, timeoutStopped: true,
    asynchronousDefinitionDeletionResumed: true, recoveredWithoutRunTask: true }))
})

test('foundation:init releases Web only for confirmed task-definition deletion and resumes the legacy receipt with zero task or SQL writes', { timeout: 240_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t)
  const { approval, plan } = await io.initNpm(folder)
  const apply = ['--apply', '--approve', approval]
  const saveJson = (name, value) => writeFile(join(folder, name), JSON.stringify(value))
  const readJson = async name => JSON.parse(await readFile(join(folder, name), 'utf8'))
  const target = await readJson('target.json')
  target.release = { image: plan.live.image, sourceCommit: 'b'.repeat(40) }
  await saveJson('target.json', target)
  const webConfig = async name => (await io.runNpm(folder, 'foundation:config', '--out', join(folder, name))).output
  const journalName = `foundation-init.${approval}.journal.json`
  const evidenceName = join('evidence', `foundation-init-${approval}-result.json`)
  const fixture = await io.read()
  Object.assign(current(fixture).privateInit, { definitionPending: true, roleDeletionDenied: true })
  await io.save(fixture)
  const blocked = await io.initNpm(folder, apply, 2)
  assert.equal(blocked.databaseInitialized, true)
  assert.equal(blocked.databaseReady, true)
  assert.equal(blocked.cleanupComplete, false)
  assert.equal(blocked.webDeploymentAllowed, false)
  assert.ok(blocked.pending.some(row => row.step === 'IAM_ROLES'))
  assert.equal((await readJson('control-readiness.json')).initialization.webDeploymentAllowed, false)
  assert.equal((await io.plan(deploy, await webConfig('blocked-web.json'), 2)).code, 'CONTROL_INIT_WEB_DEPLOYMENT_BLOCKED')
  const blockedState = await io.read()
  assert.ok(Object.values(blockedState.locks).some(row => row.state?.S === 'ACTIVE'))
  delete current(blockedState).privateInit.roleDeletionDenied
  await io.save(blockedState)
  const ready = await io.initNpm(folder, apply)
  assert.equal(ready.outcome, 'CONTROL_READY_TASK_DEFINITION_DELETE_PENDING')
  assert.deepEqual([ready.databaseInitialized, ready.databaseReady, ready.cleanupComplete, ready.webDeploymentAllowed], [true,true,false,true])
  assert.deepEqual(ready.pending.map(row => row.step), ['TASK_DEFINITION'])
  const live = await io.read()
  const db = current(live)
  assert.equal(db.controlSim.writes, 1)
  assert.equal(live.calls.filter(call => call.operation === 'ecs:run-task').length, 1)
  const hasOpenInit = state => Object.entries(state.locks).some(([key, row]) => key.startsWith('control-init#') || row.state?.S === 'ACTIVE')
  assert.equal(hasOpenInit(live), false)
  for (const kind of ['roles','groups','rules']) assert.deepEqual(db.privateInit[kind], {})
  const deployConfig = await webConfig('ready-web.json')
  const web = await io.plan(deploy, deployConfig)
  assert.ok(web.manifest.details.web && web.manifest.details.binding)
  assert.equal(web.controlInitCleanup.cleanupComplete, false)
  const wrongDefinition = await io.read()
  const definition = Object.values(current(wrongDefinition).privateInit.definitions)[0]
  definition.status = 'ACTIVE'
  await io.save(wrongDefinition)
  assert.equal((await io.plan(deploy, deployConfig, 2)).code, 'CONTROL_INIT_TASK_DEFINITION_DELETION_UNCONFIRMED')
  definition.status = 'DELETE_IN_PROGRESS'
  await io.save(wrongDefinition)

  // Recreate the former tool's exact persisted shape for a successful run with only cleanup pending.
  const journal = await readJson(journalName)
  const attempt = journal.attempts[0]
  delete journal.finished
  delete journal.deferred
  delete journal.controlConfigSha256
  await saveJson(journalName, journal)
  const original = { approval, scope: plan.scope, at: new Date(plan.createdAt).toISOString(), ok: false,
    outcome: 'CONTROL_INIT_CLEANUP_PENDING', cleanupComplete: false, databaseInitialized: true, temporaryTaskAttempts: 1,
    pending: attempt.pending, result: attempt.captured.result, sqlPlan: attempt.captured['sql-plan'] }
  await saveJson(evidenceName, original)
  await rm(join(folder, 'control-readiness.json'))
  const sql = await readJson('control.plan.json')
  const expired = await io.read()
  current(expired).clock = plan.validUntil + 1
  const lock = 'platform#' + plan.scope.account + '#' + plan.scope.region + '#' + plan.scope.stackName
  expired.locks[lock] = { operationKey: { S: lock }, approval: { S: approval }, owner: { S: journal.owner }, state: { S: 'ACTIVE' } }
  await io.save(expired)
  assert.equal((await io.plan(deploy, deployConfig, 2)).code, 'CONTROL_INIT_WEB_DEPLOYMENT_BLOCKED')
  await saveJson('control.plan.json', { ...sql, details: { ...sql.details, catalog: { ...sql.details.catalog, databaseOid: '1' } } })
  assert.equal((await io.initNpm(folder, apply, 2)).code, 'CONTROL_INIT_SAVED_READBACK_MISMATCH')
  await saveJson('control.plan.json', sql)
  await io.fault('bootstrap', 'wrong-rds-id')
  assert.equal((await io.initNpm(folder, apply, 2)).code, 'CONTROL_RDS_BINDING_CHANGED')
  await io.fault('bootstrap', 'identity')
  assert.equal((await io.initNpm(folder, apply, 2)).code, 'PLATFORM_EXECUTION_IDENTITY_MISMATCH')
  assert.equal(writes(await io.read()).length, writes(expired).length)
  await io.fault('bootstrap', undefined)
  assert.equal((await io.initNpm(folder, apply)).webDeploymentAllowed, true)
  assert.deepEqual(await readJson(evidenceName), original)
  assert.deepEqual(await readJson('control.plan.json'), sql)
  const recovery = await io.read()
  assert.equal(recovery.databaseReads, live.databaseReads)
  assert.equal(current(recovery).controlSim.writes, 1)
  assert.equal(recovery.calls.filter(call => call.operation === 'ecs:run-task').length, 1)
  assert.equal(recovery.calls.filter(call => call.operation === 'secretsmanager:create-secret').length,
    live.calls.filter(call => call.operation === 'secretsmanager:create-secret').length)
  assert.equal(hasOpenInit(recovery), false)
  assert.equal((await io.initNpm(folder, apply)).cleanupComplete, false)
  current(recovery).privateInit.definitions = {}
  await io.save(recovery)
  const settled = await io.plan(deploy, deployConfig)
  assert.equal(settled.controlInitCleanup.cleanupComplete, true)
  assert.ok(settled.manifest.details.web)
  assert.equal((await io.initNpm(folder, apply)).cleanupComplete, true)
  assert.deepEqual(await readJson(evidenceName), original)
  assert.equal((await readJson(journalName)).finished.cleanupComplete, true)
  const final = await io.read()
  verifyPrivateInitCleanup(final, current(final))
  t.diagnostic('legacy resume: new RunTask=0, SQL reads=0, SQL writes=0, Secret creates=0; Web plan succeeds while only task definition deletion is pending')
})

test('foundation:init applies the approved existing control database lifecycle upgrade through the packaged worker', { timeout: 180_000 }, async t => {
  const io = await scene(t)
  const { normal } = await installFoundation(io, 'second')
  const initial = await withPortableTenantRelease(openingTarget(normal))
  initial.release.sourceCommit = 'b'.repeat(40)
  const legacy = await io.materials(initial)
  const control = 'prepare-platform-control.mjs'
  const prior = await io.apply(control, legacy, await io.plan(control, legacy))
  assert.equal(prior.writes, 1)
  const target = await withPortableTenantRelease(openingTarget(normal, true))
  target.release.sourceCommit = initial.release.sourceCommit
  target.rds.ca.sha256 = createHash('sha256').update(await regionalCa(target.region)).digest('hex')
  target.control.host = io.targets.second.host
  const config = JSON.parse(await readFile(await io.materials(target), 'utf8'))
  const directory = dirname(legacy)
  const state = await io.read()
  const env = state.environments[io.byName('second')]
  const baseline = structuredClone(env.controlSim)
  const arn = 'arn:aws:secretsmanager:' + target.region + ':' + target.account + ':secret:rds!db-' + env.dbi + '-abc001'
  const versionId = snapshotId(21)
  env.controlFoundation = { secrets: {}, master: { ARN: arn, Name: 'rds!db-' + env.dbi, OwningService: 'rds',
    VersionIdsToStages: { [versionId]: ['AWSCURRENT'] }, value: JSON.stringify({ username: 'techlongadmin', password: 'synthetic-admin-only' }) } }
  config.controlPreparation = { schema: 'techlong/platform-foundation-control/v1', scope: readPermanentTarget(target).scope, stackIds: target.stackIds,
    rds: { identifier: target.rds.identifier, host: env.host, resourceId: env.dbi, database: 'techlong_control', port: 5432, kmsKeyArn: target.rds.kmsKeyArn },
    approval: 'a'.repeat(64), acceptanceNonce: 'b'.repeat(64), loginsSha256: hash(target.control.logins), master: { arn, versionId, role: 'techlongadmin' } }
  await writeFile(join(directory, 'deploy-control.json'), JSON.stringify(config))
  await io.save(state)
  const preview = await io.initNpm(directory)
  assert.equal(preview.plan.live.ledger.length, 31)
  const result = await io.initNpm(directory, ['--apply'])
  assert.equal(result.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  const final = await io.read()
  const db = final.environments[io.byName('second')]
  assert.equal(db.controlSim.writes, baseline.writes + 1)
  assert.deepEqual(db.controlSim.ledger.filter(row => baseline.ledger.some(old => old.filename === row.filename)), baseline.ledger)
  assert.equal(db.controlSim.ledger.length, 31)
  assert.deepEqual(db.controlSim.record, baseline.record)
  assert.deepEqual(db.controlSim.session, baseline.session)
  verifyPrivateInitCleanup(final, db)
})

test('foundation:init upgrades 0028 with the observed legacy Web payment table SELECT', { timeout: 300_000 }, async t => {
  const { io, folder, current, config } = await privateInitScene(t)
  const web = 'techlong_platform_web_acceptance_v1', webhook = 'techlong_sandbox_first_purchase_webhook'
  const signed = 'stripe_original_event_sha256'
  await io.initNpm(folder)
  await io.initNpm(folder, ['--apply'])
  const seeded = await io.read()
  const legacy = current(seeded).controlSim
  assert.equal(legacy.paymentAcl.table.length, 0)
  assert.equal(legacy.paymentAcl.columns.filter(row => row.grantee === web && row.privilege === 'SELECT').length, 17)
  assert.deepEqual(legacy.paymentAcl.columns.filter(row => row.column === signed).map(row => [row.grantee, row.privilege]),
    [[webhook, 'SELECT'], [webhook, 'UPDATE']])
  t.diagnostic('Empty control catalog initialized with 17 Web payment SELECT column grants, no table SELECT and Webhook-only signed digest')
  assert.equal(legacy.ledger.pop().filename, '0031_platform_web_administration_review.sql')
  assert.equal(legacy.ledger.pop().filename, '0030_platform_web_administration.sql')
  assert.equal(legacy.ledger.pop().filename, '0029_stripe_signed_payment_event.sql')
  delete legacy.stripeSignedEventAcl
  delete legacy.stripeSignedPurchaseExecute
  legacy.paymentAcl = { owner: 'techlongadmin', table: [{ grantor: 'techlongadmin',
    grantee: web, privilege: 'SELECT', grantable: false }], columns: legacy.paymentAcl.columns.filter(row =>
    row.column !== signed && !(row.grantee === web && row.privilege === 'SELECT')) }
  legacy.paymentAcl.table.push({ grantor: 'techlongadmin', grantee: 'auditor', privilege: 'SELECT', grantable: false })
  legacy.businessTables = controlHistory()
  for (const [label, mutate] of [['other grantor', acl => { acl.table[0].grantor = 'other_owner' }],
    ['grant option', acl => { acl.table[0].grantable = true }], ['PUBLIC', acl => { acl.table[0].grantee = 'PUBLIC' }],
    ['membership', acl => { acl.member = true }], ['ownership drift', acl => { acl.owner = 'other_owner' }],
    ['foreign column grant', acl => { acl.columns.push({ column: 'id', grantee: web, privilege: 'SELECT', grantor: 'other_owner' }) }]]) {
    const drift = structuredClone(seeded)
    mutate(current(drift).controlSim.paymentAcl)
    await io.save(drift)
    const blocked = await io.plan('prepare-platform-control.mjs', config, 2)
    assert.equal(blocked.code, 'CONTROL_WEB_PAYMENT_ACL_DRIFT', label)
    assert.equal(current(await io.read()).controlSim.writes, legacy.writes, label)
  }
  t.diagnostic('Six ACL drift cases blocked before SQL writes')
  current(seeded).suppressSignedEventGrant = true
  await io.save(seeded)
  const failedPlan = await io.initNpm(folder)
  const failure = await io.initNpm(folder, ['--apply', '--approve', failedPlan.approval], 2)
  const rolledBack = await io.read()
  assert.equal(failure.outcome, 'CONTROL_INIT_DATABASE_RESULT_UNCONFIRMED')
  assert.equal(failure.cleanupComplete, true)
  assert.equal(failure.webDeploymentAllowed, false)
  assert.deepEqual(current(rolledBack).controlSim, legacy)
  verifyPrivateInitCleanup(rolledBack, current(rolledBack))
  const oldJournal = join(folder, `foundation-init.${failedPlan.approval}.journal.json`)
  const oldBytes = await readFile(oldJournal)
  const oldPlan = await readFile(join(folder, 'foundation-init.plan.json'))
  const ambiguous = JSON.parse(oldBytes)
  assert.deepEqual(ambiguous.attempts.map(row => [row.captured.result.code, row.captured.result.writes]),
    [['CONTROL_STRIPE_SIGNED_EVENT_ACL', 1], ['CONTROL_INIT_RECOVERY_READ_ONLY', 0]])
  ambiguous.attempts[1].captured.result.code = 'CONTROL_INIT_RECOVERY_STATE_UNCONFIRMED'
  await writeFile(oldJournal, JSON.stringify(ambiguous))
  assert.equal((await io.initNpm(folder, [], 2)).outcome, 'CONTROL_INIT_RESUME_REQUIRED')
  await writeFile(oldJournal, oldBytes)
  delete current(rolledBack).suppressSignedEventGrant
  await io.save(rolledBack)
  const plan = await io.initNpm(folder)
  assert.equal(plan.outcome, 'CONTROL_INIT_PLAN')
  assert.equal(plan.plan.previousRolledBackApproval, failedPlan.approval)
  assert.notEqual(plan.approval, failedPlan.approval)
  const archived = join(folder, 'history', 'objects', createHash('sha256').update(oldPlan).digest('hex'), 'foundation-init.plan.json')
  assert.deepEqual(await readFile(archived), oldPlan)
  assert.deepEqual(await readFile(oldJournal), oldBytes)
  const result = await io.run('prepare-foundation-init.mjs', [folder, '--offline-adapter', adapter, '--apply', '--approve', plan.approval], [0,2])
  const after = await io.read()
  const db = current(after).controlSim
  const journal = JSON.parse(await readFile(join(folder, `foundation-init.${plan.approval}.journal.json`), 'utf8'))
  t.diagnostic(JSON.stringify({ outcome: result.outcome, cleanupComplete: result.cleanupComplete, databaseReady: result.databaseReady,
    webDeploymentAllowed: result.webDeploymentAllowed, commits: db.writes - legacy.writes, ledger0029: db.ledger.some(row => row.filename.startsWith('0029')),
    attempts: journal.attempts.map(row => row.captured.result?.code ?? row.captured.result?.outcome) }))
  assert.equal(result.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(db.writes, legacy.writes + 1)
  assert.deepEqual(db.ledger.slice(0, -3), legacy.ledger)
  assert.equal(db.ledger.at(-3).filename, '0029_stripe_signed_payment_event.sql')
  assert.equal(db.ledger.at(-2).filename, '0030_platform_web_administration.sql')
  assert.equal(db.ledger.at(-1).filename, '0031_platform_web_administration_review.sql')
  assert.equal(db.stripeSignedPurchaseExecute, true)
  assert.deepEqual(controlHistoryReadback(db.businessTables, legacy.businessTables), controlHistoryReadback(legacy.businessTables))
  assert.deepEqual([db.record, db.session], [legacy.record, legacy.session])
  assert.deepEqual(db.paymentAcl.table, legacy.paymentAcl.table.filter(row => row.grantee !== web))
  assert.deepEqual(db.paymentAcl.columns.filter(row => row.grantee === web && row.privilege !== 'SELECT'),
    legacy.paymentAcl.columns.filter(row => row.grantee === web))
  assert.equal(db.paymentAcl.columns.filter(row => row.grantee === web && row.privilege === 'SELECT').length, 17)
  assert.deepEqual(db.paymentAcl.columns.filter(row => row.column === signed).map(row => [row.grantee, row.privilege]),
    [[webhook, 'SELECT'], [webhook, 'UPDATE']])
  const beforeRepeat = after.calls.filter(row => row.operation === 'ecs:run-task').length
  assert.equal((await io.initNpm(folder, ['--apply', '--approve', plan.approval])).outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  const repeated = await io.read()
  assert.equal(repeated.calls.filter(row => row.operation === 'ecs:run-task').length, beforeRepeat)
  assert.equal(current(repeated).controlSim.writes, db.writes)
  verifyPrivateInitCleanup(after, current(after))
  t.diagnostic('Injected signed ACL failure: rollback=1, commits=0, recovery writes=0, both tasks cleaned. Replanned exact 0028 rollback: commits=1, same approval replay writes=0, new tasks=0.')
})

test('foundation:init upgrades an existing 0029 database to the verified Web administration ACL', { timeout: 240_000 }, async t => {
  const { io, folder, config, current } = await privateInitScene(t)
  const { applyWebGrants, effectivePrivilege, readWebGuard, webLogin } = await import('./fixtures/control-web-acl.mjs')
  const originalSql = await readFile('db/postgres-migrations/0030_platform_web_administration.sql', 'utf8')
  const reviewedSql = await readFile('db/postgres-migrations/0031_platform_web_administration_review.sql', 'utf8')
  const [{ INSTALL_SQL }, stripe, settlement] = await Promise.all([
    import('../ops/platform-web-database-role-v1/contract.mjs'),
    readFile('db/postgres-migrations/0025_platform_stripe_billing.sql', 'utf8'),
    readFile('db/postgres-migrations/0026_stripe_subscription_settlement.sql', 'utf8'),
  ])
  await io.initNpm(folder)
  const empty = await io.initNpm(folder, ['--apply'])
  assert.equal(empty.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  const seeded = await io.read()
  const legacy = current(seeded).controlSim
  assert.equal(legacy.ledger.pop().filename, '0031_platform_web_administration_review.sql')
  assert.equal(legacy.ledger.pop().filename, '0030_platform_web_administration.sql')
  assert.equal(legacy.ledger.at(-1).filename, '0029_stripe_signed_payment_event.sql')
  legacy.webAdministrationGrants = []
  applyWebGrants(legacy.webAdministrationGrants, `${INSTALL_SQL};${stripe};${settlement};GRANT SELECT ON public.subscription_purchase_orders TO ${webLogin};`)
  delete legacy.webAdministrationGuard
  legacy.businessTables = controlHistory()
  legacy.businessTables.workspace_product_entitlements = [{ id: 'ent-history', workspace_id: 'ws', product_id: 'prod',
    current_subscription_id: 'sub', app_instance_id: 'app-history', status: 'active' }]
  assert.equal(effectivePrivilege(legacy.webAdministrationGrants, webLogin, 'plans', 'UPDATE', 'status'), false)
  assert.equal(effectivePrivilege(legacy.webAdministrationGrants, webLogin, 'subscription_purchase_orders', 'SELECT'), true)
  current(seeded).omitAdminStatusGrant = true
  await io.save(seeded)
  const denied = await io.initNpm(folder)
  const failure = await io.initNpm(folder, ['--apply', '--approve', denied.approval], 2)
  assert.equal(failure.cleanupComplete, true, JSON.stringify(failure))
  assert.equal(failure.databaseReady, false)
  const failed = await io.read()
  assert.deepEqual(current(failed).controlSim, legacy)
  const attempts = JSON.parse(await readFile(join(folder, `foundation-init.${denied.approval}.journal.json`), 'utf8')).attempts
  assert.deepEqual(attempts.map(row => [row.captured.result.code, row.captured.result.writes]),
    [['CONTROL_ADMIN_ACL_READBACK', 1], ['CONTROL_INIT_RECOVERY_READ_ONLY', 0]])
  delete current(failed).omitAdminStatusGrant
  current(failed).privateInit.loseResult = true
  await io.save(failed)
  const approved = await io.initNpm(folder)
  assert.equal(approved.plan.previousRolledBackApproval, denied.approval)
  const result = await io.initNpm(folder, ['--apply', '--approve', approved.approval])
  assert.equal(result.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(result.temporaryTaskAttempts, 2)
  const observed = await io.read()
  const db = current(observed).controlSim
  assert.equal(db.writes, legacy.writes + 1)
  assert.deepEqual(db.ledger.slice(0, -2), legacy.ledger)
  assert.equal(db.ledger.at(-1).filename, '0031_platform_web_administration_review.sql')
  assert.deepEqual(db.businessTables, legacy.businessTables)
  t.diagnostic('B19: historical entitlement and related business rows retained exactly')
  assert.equal(effectivePrivilege(db.webAdministrationGrants, webLogin, 'plans', 'UPDATE', 'status'), true)
  assert.equal(effectivePrivilege(db.webAdministrationGrants, webLogin, 'subscription_purchase_orders', 'SELECT'), false)
  assert.equal(effectivePrivilege(db.webAdministrationGrants, webLogin, 'subscription_purchase_orders', 'SELECT', 'status'), true)
  assert.equal((await io.initNpm(folder, ['--apply', '--approve', approved.approval])).outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
  assert.equal(current(await io.read()).controlSim.writes, db.writes)
  const changedDefinition = (source, original, replacement) => row => {
    const changed = source.replace(original, replacement)
    assert.notEqual(changed, source)
    row.webAdministrationGuard = readWebGuard(changed)
  }
  const definitions = originalSql + '\n' + reviewedSql
  const guardCode = 'CONTROL_ADMIN_ACL_GUARD'
  for (const [mutate, code] of [
    [row => { row.webAdministrationGuard.publicExecute = true }, 'CONTROL_ADMIN_ACL_GUARD'],
    [row => { row.webAdministrationGrants.push({ grantee: 'PUBLIC', table: 'plans', operation: 'UPDATE', column: '', grantor: 'techlongadmin' }) }, 'CONTROL_ADMIN_ACL_READBACK'],
    [row => { row.webAdministrationGrants.push({ grantee: webLogin, table: 'users', operation: 'UPDATE', column: 'is_platform_admin', grantor: 'techlongadmin' }) }, 'CONTROL_ADMIN_ACL_READBACK'],
    [changedDefinition(definitions, "'user_credentials', 'auth_invitations', 'app_instances'", "'auth_invitations', 'app_instances'"), guardCode],
    [changedDefinition(definitions, 'CREATE TRIGGER platform_web_business_write_guard BEFORE INSERT OR UPDATE', 'CREATE TRIGGER platform_web_business_write_guard BEFORE INSERT'), guardCode],
    [changedDefinition(definitions, 'CREATE TRIGGER platform_web_business_write_guard BEFORE INSERT OR UPDATE', 'CREATE TRIGGER platform_web_business_write_guard BEFORE UPDATE'), guardCode],
    [changedDefinition(definitions, "'user_credentials', 'auth_invitations', 'app_instances'", "'auth_sessions', 'auth_invitations', 'app_instances'"), guardCode],
    [changedDefinition(definitions, '$admin_acl$;', "$admin_acl$;\nALTER TABLE public.user_credentials DISABLE TRIGGER platform_web_business_write_guard;"), guardCode],
    [changedDefinition(definitions, /u\.is_platform_admin = 0(?=[\s\S]*\$entitlement_scope\$)(?![\s\S]*CREATE OR REPLACE FUNCTION public.guard_platform_web_business_write)/, 'u.is_platform_admin = 1'), guardCode],
    [changedDefinition(definitions, 'IS DISTINCT FROM (pg_catalog.to_jsonb(OLD)', 'IS NOT DISTINCT FROM (pg_catalog.to_jsonb(OLD)'), guardCode],
    [changedDefinition(definitions, /current_user <> 'techlong_platform_web_acceptance_v1'(?=[\s\S]*\$entitlement_scope\$)(?![\s\S]*CREATE OR REPLACE FUNCTION public.guard_platform_web_business_write)/, "current_user <> 'unrelated_login'"), guardCode],
    [changedDefinition(definitions, "to_jsonb(NEW) - ARRAY['failed_attempts'", "to_jsonb(NEW) - ARRAY['password_hash', 'failed_attempts'"), guardCode],
    [changedDefinition(definitions, 'CREATE TRIGGER workspace_entitlement_scope_guard BEFORE INSERT OR UPDATE', 'CREATE TRIGGER workspace_entitlement_scope_guard BEFORE INSERT'), guardCode],
    [row => { row.webAdministrationGrants = row.webAdministrationGrants.filter(entry =>
      !(entry.grantee === webLogin && entry.table === 'plans' && entry.operation === 'UPDATE' && entry.column === 'status')) }, 'CONTROL_ADMIN_ACL_READBACK'],
    [row => { row.businessTables.workspace_product_entitlements[0].current_subscription_id = 'sub-manual' }, 'PLATFORM_ENTITLEMENT_SCOPE_DRIFT'],
  ]) {
    const drift = structuredClone(observed)
    mutate(current(drift).controlSim)
    await io.save(drift)
    assert.equal((await io.plan('prepare-platform-control.mjs', config, 2)).code, code)
    assert.equal(current(await io.read()).controlSim.writes, db.writes)
  }
  t.diagnostic('0030–0031: empty install; 0029 rollback writes=0; resumed upgrade commits=1, read-only recovery writes=0, repeat writes=0; trigger/ACL mutations and B20 historic scope drift rejected before writes')
})

test('foundation:init upgrades an original 0030 already applied without replaying it', { timeout: 240_000 }, async t => {
  const { io, folder, current } = await privateInitScene(t)
  const { readWebGuard } = await import('./fixtures/control-web-acl.mjs')
  await io.initNpm(folder)
  assert.equal((await io.initNpm(folder, ['--apply'])).databaseReady, true)
  const legacy = await io.read()
  const database = current(legacy).controlSim
  assert.equal(database.ledger.pop().filename, '0031_platform_web_administration_review.sql')
  database.webAdministrationGuard = readWebGuard(await readFile('db/postgres-migrations/0030_platform_web_administration.sql', 'utf8'))
  await io.save(legacy)
  const preview = await io.initNpm(folder)
  const ready = await io.initNpm(folder, ['--apply', '--approve', preview.approval])
  assert.equal(ready.outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED', JSON.stringify(ready))
  const verified = current(await io.read()).controlSim
  assert.equal(verified.writes, database.writes + 1)
  assert.deepEqual(verified.ledger.slice(0, -1), database.ledger)
  assert.deepEqual(verified.webAdministrationGrants, database.webAdministrationGrants)
  assert.deepEqual(verified.roles, database.roles)
  t.diagnostic('original 0030 already applied: 0031 only; migration commits=1; existing grants, roles and prior ledger retained')
})

test('foundation:init supplements a completed legacy plan by digest and builds Web config offline', { timeout: 240_000 }, async t => {
  const { io, folder, target, current } = await privateInitScene(t, { region: 'ca-central-1', domain: 'ship.fargate.example.org', tenantDomain: 'fargate.example.org' })
  const { plan: fresh } = await io.initNpm(folder)
  const ready = await io.initNpm(folder, ['--apply'])
  assert.equal(ready.webDeploymentAllowed, true)
  assert.equal(fresh.scope.region, 'ca-central-1')
  const saveJson = (name, payload) => writeFile(join(folder, name), JSON.stringify(payload))
  const readJson = async name => JSON.parse(await readFile(join(folder, name), 'utf8'))
  const { approval: previous, ...body } = fresh
  delete body.live.webRelease
  const approval = hash(body)
  const journal = await readJson(`foundation-init.${previous}.journal.json`)
  journal.approval = journal.finished.approval = approval
  const evidence = `evidence/foundation-init-${approval}-result.json`
  journal.finished.evidence = join(folder, evidence)
  const original = await readJson(`evidence/foundation-init-${previous}-result.json`)
  original.approval = approval
  const readiness = await readJson('control-readiness.json')
  readiness.initialization.approval = approval
  const sql = await readJson('control.plan.json')
  sql.approval = approval
  await saveJson('foundation-init.plan.json', { ...body, approval })
  await saveJson(`foundation-init.${approval}.journal.json`, journal)
  await saveJson(evidence, original)
  await saveJson('control-readiness.json', readiness)
  await saveJson('control.plan.json', sql)
  await rm(join(folder, 'foundation-web-release.receipt.json'))
  const legacyFiles = ['foundation-init.plan.json', `foundation-init.${approval}.journal.json`, evidence, 'control-readiness.json', 'control.plan.json', 'target.json']
  const before = await Promise.all(legacyFiles.map(name => readFile(join(folder, name), 'utf8')))
  const web = join(folder, 'deploy-web.json')
  const rejected = await io.run('build-permanent-foundation-config.mjs', [folder, '--out', web], 1)
  assert.equal(rejected.code, 'PERMANENT_FOUNDATION_WEB_RELEASE_REQUIRED')
  assert.deepEqual(rejected.issues.map(issue => issue.field), ['release.image','release.sourceCommit'])
  await assert.rejects(readFile(web), { code: 'ENOENT' })
  const foundationFile = join(folder, 'foundation-repeat.json')
  const oldConfig = await io.runNpm(folder, 'foundation:config', '--out', foundationFile)
  assert.equal(oldConfig.awsRequests, 0)
  assert.equal((await readJson('foundation-repeat.json')).target.release, undefined)
  await writeFile(web, await readFile(foundationFile)) // Prior versions wrote this incomplete file without reporting a blocker.
  const originalWeb = await readFile(web, 'utf8')
  const apply = ['--apply', '--approve', approval]
  const safe = await io.read()
  for (const [drift, code] of [
    [{ registryId: '111111111111' }, 'PLATFORM_WEB_RELEASE_IMAGE_SCOPE'],
    [{ repositoryName: 'another/platform' }, 'PLATFORM_WEB_RELEASE_IMAGE_SCOPE'],
    [{ imageDigest: 'sha256:' + 'e'.repeat(64) }, 'PLATFORM_WEB_RELEASE_IMAGE_SCOPE'],
    [{ imageTags: ['latest'] }, 'PLATFORM_WEB_RELEASE_TAG_MISSING'],
    [{ imageTags: ['sha-' + 'a'.repeat(40) + '-2','sha-' + 'b'.repeat(40) + '-3'] }, 'PLATFORM_WEB_RELEASE_COMMIT_CONFLICT'],
  ]) {
    const bad = await io.read()
    current(bad).privateInit.releaseImageDrift = drift
    await io.save(bad)
    assert.equal((await io.initNpm(folder, apply, 2)).code, code)
  }
  const fixed = await io.read()
  delete current(fixed).privateInit.releaseImageDrift
  await io.save(fixed)
  const supplemental = await io.initNpm(folder, apply)
  assert.equal(supplemental.releaseReadback, true)
  assert.deepEqual(supplemental.release, { image: body.live.image, sourceCommit: 'b'.repeat(40) })
  const after = await io.read()
  assert.deepEqual(after.calls.slice(fixed.calls.length).map(call => call.operation), ['sts:get-caller-identity','ecr:describe-repositories','ecr:describe-images'])
  assert.deepEqual(after.calls.at(-1).input.imageIds, [{ imageDigest: body.live.image.split('@')[1] }])
  assert.equal(after.databaseReads, safe.databaseReads)
  assert.equal(writes(after).length, writes(safe).length)
  assert.equal((await io.initNpm(folder, apply)).releaseReadback, false)
  assert.deepEqual((await io.read()).calls.slice(after.calls.length).map(call => call.operation), ['sts:get-caller-identity'])
  const offline = await io.runNpm(folder, 'foundation:config', '--out', web)
  assert.equal(offline.awsRequests, 0)
  assert.deepEqual(offline.release, supplemental.release)
  assert.equal(await readFile(join(folder, 'evidence', 'web-config-before-release-' + createHash('sha256').update(originalWeb).digest('hex') + '.json'), 'utf8'), originalWeb)
  assert.equal((await io.runNpm(folder, 'foundation:config', '--out', web)).configSha256, offline.configSha256)
  assert.ok((await io.plan(deploy, web)).manifest.details.web)
  assert.deepEqual(await Promise.all(legacyFiles.map(name => readFile(join(folder, name), 'utf8'))), before)

  const raw = await readJson('target.json')
  const otherDigest = 'sha256:' + 'c'.repeat(64)
  const requested = body.live.image.split('@')[0] + '@' + otherDigest
  raw.release = { image: requested.replace('.ca-central-1.', '.eu-west-1.'), sourceCommit: 'f'.repeat(40) }
  await saveJson('target.json', raw)
  assert.equal((await io.initNpm(folder, apply, 2)).code, 'PLATFORM_TARGET_ECR_IMAGE')
  const explicit = await io.read()
  current(explicit).privateInit.releaseImages = [{ imageDigest: otherDigest, imageTags: ['sha-' + 'f'.repeat(40) + '-99'] }]
  await io.save(explicit)
  raw.release.image = requested
  raw.release.sourceCommit = 'e'.repeat(40)
  await saveJson('target.json', raw)
  assert.equal((await io.initNpm(folder, apply, 2)).code, 'PLATFORM_WEB_RELEASE_COMMIT_CONFLICT')
  raw.release.sourceCommit = 'f'.repeat(40)
  await saveJson('target.json', raw)
  assert.deepEqual((await io.initNpm(folder, apply)).release, raw.release)
  const explicitWeb = join(folder, 'deploy-web-explicit.json')
  assert.deepEqual((await io.runNpm(folder, 'foundation:config', '--out', explicitWeb)).release, raw.release)
  assert.ok((await io.plan(deploy, explicitWeb)).manifest.details.web)
  t.diagnostic('Completed initialization supplement: 2 ECR metadata reads; SQL, new task starts and cloud writes = 0. Existing Web file upgraded with history; explicit version checked.')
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
  assert.deepEqual(apply, { status: 'INCOMPLETE', code, message: '部署工具未能通过当前步骤的校验。',
    solution: '核对所报告的具体配置字段、操作或资源，并保留已批准的计划及回执。' })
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
  assert.equal(approved.manifest.details.ledger.length, 21)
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
  // Older installations retained the original full index after migration 0025.
  database.ledger = database.ledger.filter(row => row.filename < '0026')
  database.stripeIndex = 'all'
  delete database.stripeWebAcl
  delete database.stripeWebhookAcl
  await io.save(facts)
  const billingUpgrade = await io.plan(control, config)
  assert.equal(billingUpgrade.manifest.details.catalog.appliedStripe, 1)
  const migrated = await io.apply(control, config, billingUpgrade)
  assert.equal(migrated.writes, 1)
  const migratedState = await io.read()
  const upgraded = migratedState.environments[io.byName('second')].controlSim
  assert.deepEqual(upgraded.ledger, approved.manifest.details.ledger)
  assert.equal(upgraded.stripeIndex, 'partial')
  assert.equal(upgraded.orderWrites, database.orderWrites)
  assert.equal(upgraded.stripeConfirmationAcl, true)
  assert.equal((await io.apply(control, config, billingUpgrade)).writes, 0)
  upgraded.stripeWebhookAcl = false
  await io.save(migratedState)
  assert.equal((await io.plan(control, config, 2)).code, 'CONTROL_STRIPE_COLUMN_ACL')
  assert.equal((await io.read()).environments[io.byName('second')].controlSim.writes, upgraded.writes)
  t.diagnostic('0025 full index → 0026 partial index, migration commits=1 repeat writes=0, missing webhook column ACL refused')
  upgraded.stripeWebhookAcl = true
  upgraded.stripeConfirmationAcl = false
  await io.save(migratedState)
  assert.equal((await io.plan(control, config, 2)).code, 'CONTROL_STRIPE_CONFIRMATION_ACL')
  upgraded.stripeConfirmationAcl = true
  upgraded.ledger = upgraded.ledger.filter(row => row.filename < '0028')
  delete upgraded.stripeOriginalEventAcl
  delete upgraded.stripeReviewAcl
  await io.save(migratedState)
  const reviewUpgrade = await io.plan(control, config)
  assert.equal(reviewUpgrade.manifest.details.catalog.appliedStripe, 3)
  assert.equal((await io.apply(control, config, reviewUpgrade)).writes, 1)
  assert.equal((await io.apply(control, config, reviewUpgrade)).writes, 0)
  const currentState = await io.read()
  const current = currentState.environments[io.byName('second')].controlSim
  assert.deepEqual(current.ledger, approved.manifest.details.ledger)
  assert.deepEqual([current.user, current.record, current.orderWrites], [upgraded.user, upgraded.record, upgraded.orderWrites])
  for (const [field, bad] of [['stripeOriginalEventAcl', false], ['stripeReviewAcl', false], ['stripeWebReviewWrite', true]]) {
    const original = current[field]
    current[field] = bad
    await io.save(currentState)
    assert.equal((await io.plan(control, config, 2)).code, 'CONTROL_STRIPE_ORIGINAL_EVENT_REVIEW_ACL')
    assert.equal((await io.read()).environments[io.byName('second')].controlSim.writes, current.writes)
    current[field] = original
  }
  t.diagnostic('0027 → 0028/0029: one upgrade commit, no repeat writes, history retained; missing Webhook or excess Web privilege rejected')
  assert.equal(current.ledger.pop().filename, '0031_platform_web_administration_review.sql')
  assert.equal(current.ledger.pop().filename, '0030_platform_web_administration.sql')
  assert.equal(current.ledger.pop().filename, '0029_stripe_signed_payment_event.sql')
  delete current.stripeSignedEventAcl
  delete current.stripeSignedPurchaseExecute
  current.businessTables = controlHistory()
  await io.save(currentState)
  const signedEventUpgrade = await io.plan(control, config)
  assert.equal(signedEventUpgrade.manifest.details.catalog.appliedStripe, 4)
  const raw = JSON.parse(await readFile(config, 'utf8'))
  const { createControlAdapter } = await import('../ops/platform-hosting-deploy-v1/prepare-platform-control.mjs')
  const baselineHistory = controlHistoryReadback(current.businessTables)
  for (const mutation of controlHistoryFaults) {
    currentState.environments[io.byName('second')].controlMigrationFault = mutation
    await io.save(currentState)
    const transport = await createOfflineTransport({ config: raw, scope: raw.scope, operation: 'control', stateFile: io.statePath })
    const actual = await createControlAdapter({ config: raw, scope: raw.scope, request: transport.request, transport })
    const failure = await actual.finish(signedEventUpgrade.manifest.details, (_key, _input, execute) => execute())
    assert.equal(failure.ok, false, mutation)
    const observed = (await io.read()).environments[io.byName('second')]
    assert.equal(observed.controlHistoryMutationOutcome, 'rolled-back', mutation)
    assert.equal(observed.controlSim.writes, current.writes, mutation)
    assert.deepEqual(observed.controlSim.ledger, current.ledger, mutation)
    assert.deepEqual(controlHistoryReadback(observed.controlSim.businessTables), baselineHistory, mutation)
    t.diagnostic(JSON.stringify({ migrationMutation: mutation, result: failure.outcome, commits: 0, rollback: true }))
  }
  delete currentState.environments[io.byName('second')].controlMigrationFault
  await io.save(currentState)
  assert.equal((await io.apply(control, config, signedEventUpgrade)).writes, 1)
  assert.equal((await io.apply(control, config, signedEventUpgrade)).writes, 0)
  const signedState = await io.read()
  const signed = signedState.environments[io.byName('second')].controlSim
  assert.deepEqual(signed.ledger, approved.manifest.details.ledger)
  assert.deepEqual([signed.user, signed.record, signed.orderWrites], [current.user, current.record, current.orderWrites])
  assert.deepEqual(controlHistoryReadback(await inspectModeledHistory(io, raw, raw.scope), current.businessTables), baselineHistory)
  for (const [field, bad] of [['stripeSignedEventAcl', false], ['stripeSignedPurchaseExecute', false],
    ['stripeSignedWebAccess', true], ['stripeSignedPublicExecute', true]]) {
    const original = signed[field]
    signed[field] = bad
    await io.save(signedState)
    assert.equal((await io.plan(control, config, 2)).code, 'CONTROL_STRIPE_SIGNED_EVENT_ACL')
    assert.equal((await io.read()).environments[io.byName('second')].controlSim.writes, signed.writes)
    signed[field] = original
  }
  t.diagnostic('0028 → 0029: one upgrade commit, zero repeat writes, history retained; missing Webhook and excess Web or PUBLIC access denied')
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
  assert.equal(plan.manifest.details.ledger.length, 23)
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
  assert.deepEqual(db.ledger.slice(-17).map(row => row.filename),
    ['0015_first_open_resource_bindings.sql', '0016_first_open_write_resource_binding.sql',
      '0017_first_open_approval_snapshots.sql', '0018_tenant_payment_authorizations.sql',
      '0019_tenant_payment_authorization_registration.sql', '0020_tenant_retirements.sql', '0021_failed_tenant_retirements.sql',
      '0022_first_open_payment_reapproval.sql', '0023_first_open_writer_lifecycle_claim.sql',
      '0024_first_open_tenant_namespace.sql', '0025_platform_stripe_billing.sql', '0026_stripe_subscription_settlement.sql',
      '0027_stripe_settlement_confirmation.sql', '0028_stripe_original_event_and_review.sql', '0029_stripe_signed_payment_event.sql',
      '0030_platform_web_administration.sql', '0031_platform_web_administration_review.sql'])
  assert.ok(db.tenantPaymentAuthorization && db.tenantRetirements && db.failedTenantRetirementGuard)
  assert.ok(db.paymentRecovery && db.tenantNamespaceGuard && db.writerSelect['public.first_open_executions'].includes('approved_scope'))
  const { actual: claimFields } = await writerClaimFields()
  const checkedColumns = checkWriterClaimReadbacks(db, facts.controlWriterClaimAclReads, claimFields)
  assert.deepEqual(facts.unexpected, [])
  // Resume the previously installed 0017–0018 lifecycle and preserve its exact ledger prefix.
  const completeLedger = db.ledger;
  db.ledger = completeLedger.filter(row => !/^002[0-4]_|^0019_/.test(row.filename));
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
  assert.deepEqual(upgradedDatabase.ledger.filter(row => database.ledger.some(old => old.filename === row.filename)), database.ledger)
  assert.deepEqual(Object.values(upgradedDatabase.releaseDirectory.tables).flatMap(table => table.constraints), historical)
  assert.deepEqual(upgradedDatabase.releases, database.releases)
  assert.equal(upgradedDatabase.releaseWrites, 1)
  assert.ok(final.controlIndependentReleaseReads >= 3)
  assert.deepEqual(final.unexpected, [])
  t.diagnostic('R01 PG16 named init commits=1 registrations=1, automatic-name upgrade commits=1 registrations=0, repeat commits=0, invalid constraint commits=0 readiness receipts=0')
})

async function verifyZeroOrderInstallations(t, independentStripe = false, upgradeStripe = false, legacyOpening = false) {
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
    const upgrading = upgradeStripe && key === 'sandbox'
    io.names[key] = await withPortableTenantRelease(openingTarget(io.names[key], true))
    io.names[key].rds.ca.sha256 = createHash('sha256').update(await regionalCa(io.names[key].region)).digest('hex')
    const platformStack = io.byName(key)
    if (independentStripe) {
      const raw = io.names[key]
      delete raw.firstOpen.stripe
      delete raw.control
      raw.stripe = upgrading ? { enabled: false } :
        { enabled: true, mode: 'test', publishableKey: `pk_test_${raw.region.replaceAll('-', '_')}_synthetic` }
    }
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
    const empty = state.environments[platformStack]
    empty.datasets = []
    empty.databases = []
    await io.save(state)
    const installed = await installFoundation(io, key, true)
    let { normal, foundationConfig } = installed
    if (independentStripe) io.names[key] = structuredClone(normal)
    const control = 'prepare-platform-control.mjs'
    let controlConfig, receipt
    if (independentStripe) {
      ({ normal, controlConfig, receipt } = await initializePreparedControl(io, key, installed))
    } else {
      controlConfig = await io.continueMaterials(foundationConfig, normal)
      receipt = (await io.apply(control, controlConfig, await io.plan(control, controlConfig))).controlReceipt
    }
    assert.match(receipt.evidence.firstOpenLifecycleSha256, /^[a-f0-9]{64}$/)
    assert.equal(receipt.deploymentEnvironment.kind, sandboxTestPayments ? 'aws_sandbox' : 'aws_production')
    const bound = receipt.deploymentEnvironment.firstOpenEnvironment
    await installSimulatedOpeningIam(io, key, normal, bound)
    let config = independentStripe ? join(dirname(controlConfig), 'deploy-web-stripe.json') : await io.continueMaterials(controlConfig, normal, receipt)
    if (independentStripe) await io.runNpm(dirname(config), 'foundation:config', '--web', '--out', config)
    const web = await io.plan(deploy, config)
    assert.equal(web.manifest.details.foundation.action, 'noop')
    assert.equal(web.manifest.details.web.openingIam.webTask.arn, bound.webRoleArn)
    let published = await io.apply(deploy, config, web)
    let historicalSubscription
    assert.equal(published.outcome, 'DEPLOYED')
    if (upgrading) {
      const folder = dirname(config)
      const file = name => join(folder, name)
      const read = async name => JSON.parse(await readFile(file(name), 'utf8'))
      const save = (name, value) => writeFile(file(name), JSON.stringify(value, null, 2) + '\n')
      const initial = await io.read()
      const platform = initial.environments[platformStack]
      const work = await read('target.json')
      const provider = await read('provider-state.json')
      const priorTask = platform.stacks.platform.template.Resources.TaskDefinition.Properties.ContainerDefinitions[0]
      assert.ok(priorTask.Environment.some(row => row.Name === 'TECHLONG_FIRST_OPEN_ECS_TASK_PROTECTION'))
      if (legacyOpening) {
        priorTask.Environment = priorTask.Environment.filter(row =>
          !['TECHLONG_FIRST_OPEN_ECS_TASK_PROTECTION', 'TECHLONG_PLATFORM_WEB_READINESS'].includes(row.Name))
        priorTask.HealthCheck.Command = ['CMD','node','-e',
          "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(r.status!==200)process.exit(1)},()=>process.exit(1))"]
        assert.equal(platform.stacks.platform.template.Resources.FirstOpenSharedWebTargetGroup.Properties.HealthCheckPath, '/api/health')
      }
      seedDeployedPreparationInventory(provider, platform, work, web.manifest.details.environment.rdsEncryptionKeyArn, published.runtime)
      platform.controlSim.ledger = platform.controlSim.ledger.filter(row => Number(row.filename.slice(0, 4)) <= 24)
      platform.controlSim.stripeIndex = 'legacy'
      for (const name of Object.keys(platform.controlSim).filter(key => /^stripe.*Acl$/.test(key))) delete platform.controlSim[name]
      platform.controlSim.businessTables = controlHistory()
      for (const rows of Object.values(platform.controlSim.businessTables)) for (const row of rows) {
        for (const [column, value] of Object.entries(row)) {
          if (['id', 'workspace_id'].includes(column) && value === 'ws-manual') row[column] = 'wsp_' + 'd'.repeat(24)
          if (['id', 'plan_id'].includes(column) && value === 'plan') row[column] = 'plan_basic'
          if (['id', 'product_id'].includes(column) && value === 'prod') row[column] = 'prd_restaurant_order_system'
        }
      }
      await save('provider-state.json', provider)
      await save('target.json', { ...work, stripe: { enabled: true, mode: 'test', publishableKey: 'pk_test_ca_central_1_upgrade' } })
      const preview = await io.runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter)
      assert.equal(preview.stripe.costs.newSecrets, 2)
      assert.deepEqual(preview.issues, [])
      await io.runNpm(folder, 'foundation:prepare', '--offline-adapter', prepareAdapter, '--apply', '--approve', preview.approval)
      const prepared = await read('provider-state.json')
      platform.stripeSecrets = prepared.stripeSecrets
      platform.foundationBase.policies = prepared.basePolicies
      await io.save(initial)
      await io.controlNpm(folder)
      const bindings = await io.controlNpm(folder, ['--apply'])
      assert.equal(bindings.createdSecrets, 0)
      await io.initNpm(folder)
      assert.equal((await io.initNpm(folder, ['--apply'])).outcome, 'CONTROL_READY_INDEPENDENTLY_VERIFIED')
      normal = await read('target.json')
      receipt = await read('control-readiness.json')
      assert.deepEqual(receipt.deploymentEnvironment.firstOpenEnvironment, bound)
      if (legacyOpening) assert.deepEqual([receipt.legacyOpeningFence?.taskDefinitionArn, receipt.legacyOpeningFence?.installed,
        receipt.legacyOpeningFence?.idle], [published.runtime.taskDefinitionArn, true, true])
      config = (await io.runNpm(folder, 'foundation:config', '--web')).output
      const idle = await io.read()
      idle.environments[platformStack].observeWebRollout = true
      await io.save(idle)
      if (!legacyOpening) {
        const busy = await io.read()
        busy.environments[platformStack].openingProtected = true
        await io.save(busy)
        const blocked = await io.plan(deploy, config, 2)
        assert.match(JSON.stringify(blocked), /WEB_OPENING_IN_PROGRESS/)
        assert.deepEqual(writes(await io.read()), writes(busy))
        await io.save(idle)
      }
      const upgrade = await io.plan(deploy, config)
      assert.equal(upgrade.manifest.details.deploymentMode, 'UPDATE')
      assert.deepEqual(upgrade.manifest.details.foundation.stacks.map(stage => stage.action), ['noop','noop'])
      assert.deepEqual(upgrade.manifest.details.web.changes, { Service: 'Modify', TaskDefinition: 'Modify' })
      if (!legacyOpening) {
        const busy = await io.read()
        busy.environments[platformStack].openingProtected = true
        await io.save(busy)
        assert.match(JSON.stringify(await io.apply(deploy, config, upgrade, 2)), /WEB_OPENING_IN_PROGRESS/)
        assert.deepEqual(writes(await io.read()), writes(busy))
        const racing = await io.read()
        delete racing.environments[platformStack].openingProtected
        racing.environments[platformStack].openingArrivesOnChangeSet = true
        await io.save(racing)
        assert.match(JSON.stringify(await io.apply(deploy, config, upgrade, 2)), /WEB_OPENING_IN_PROGRESS/)
        const raced = await io.read()
        const raceWrites = writes(raced).slice(writes(racing).length).map(row => row.operation)
        assert.deepEqual(raceWrites.filter(operation => !operation.startsWith('dynamodb:')), ['cloudformation:create-change-set'])
        assert.deepEqual(raceWrites.filter(operation => operation.startsWith('dynamodb:')),
          ['dynamodb:put-item', 'dynamodb:put-item', 'dynamodb:update-item'])
        delete raced.environments[platformStack].openingArrivesOnChangeSet
        delete raced.environments[platformStack].openingProtected
        await io.save(raced)
        t.diagnostic('A13 running Web opening blocked plan, apply and change-set execution; approved change set reused after release')
      }
      published = await io.apply(deploy, config, upgrade)
      assert.equal(published.outcome, 'DEPLOYED')
      assert.equal(published.rolloutReadback.length, 4)
      assert.ok(published.rolloutReadback.every(tasks => tasks.some(row => row.ready)))
      t.diagnostic(JSON.stringify({ region: normal.region, legacyOpeningFence: receipt.legacyOpeningFence, rollout: published.rolloutReadback }))
      const after = (await io.read()).environments[platformStack]
      assert.deepEqual(after.stacks.cell, platform.stacks.cell)
      assert.deepEqual(after.controlSim.releases, platform.controlSim.releases)
      assert.deepEqual(after.controlSim.ledger.slice(0, 24), platform.controlSim.ledger)
      assert.deepEqual(after.controlSim.ledger.slice(24).map(row => row.filename.slice(0, 4)), ['0025','0026','0027','0028','0029','0030','0031'])
      const historyConfig = await read('deploy-control.json')
      const upgradedBilling = await inspectModeledHistory(io, historyConfig, historyConfig.scope)
      assert.deepEqual(controlHistoryReadback(upgradedBilling, platform.controlSim.businessTables), controlHistoryReadback(platform.controlSim.businessTables))
      if (legacyOpening) {
        historicalSubscription = upgradedBilling.subscriptions.find(row => row.id === 'sub-manual' && row.status === 'manual_pending')
        assert.ok(historicalSubscription)
        assert.ok(after.controlSim.legacyOpeningTrigger)
      }
      assert.equal(after.controlSim.writes, platform.controlSim.writes + 1)
      assert.deepEqual(after.controlFoundation.secrets, platform.controlFoundation.secrets)
      assert.equal(after.dbi, platform.dbi)
      t.diagnostic(`${normal.region} upgraded existing Web; added 0025–0031 in one commit; shared state, releases, control logins and customer records retained`)
    }
    if (independentStripe) {
      const status = await io.stripeStatusNpm(dirname(config))
      assert.deepEqual(status.issues, [])
      assert.deepEqual([status.web, status.controlReceipt, status.payments, status.renewals, status.firstPurchase,
        status.liveControlDatabase, status.stripeApi], ['VERIFIED', 'VERIFIED', 'READY', 'READY', 'READY', 'NOT_TESTED', 'NOT_TESTED'])
    }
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
    assert.equal(before.calls.filter(row => row.operation === 'cloudformation:execute-change-set').length, upgrading ? 4 : 3,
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
        ...(upgrading && { expectedWebPublications: 2, historicalSubscription }),
        ...(upgradeStripe && key === 'second' && { wholePlatformRetirement: true }),
        secretBindings: task.ContainerDefinitions[0].Secrets, ...(nativeControl && { nativeControl }),
        ...(nativeBaseline && { nativeBaseline, nativeFoundation }),
        ...(verifyTenantIsolation && { isolation: { config } }),
        ...(independentStripe && { independentStripe, providerLedgerPath: io.statePath, foundationStackName: io.byName(key) }) } }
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
    if (independentStripe) assert.match(stdout, new RegExp(`INDEPENDENT_STRIPE_CHAIN {"region":"${bound.region}"`))
    if (independentStripe) {
      const entitlements = stdout.split(/\r?\n/).filter(row => row.startsWith(`# ${bound.region} B15 `))
      assert.equal(entitlements.length, 3)
      assert.equal(new Set(entitlements).size, 3)
      assert.equal(stdout.split(/\r?\n/).filter(row => row.startsWith(`# ${bound.region} B15-FAULT `)).length, Object.keys(readbackFaults).length)
      const prefix = `# ${bound.region} R11 two-Web-replicas executions=1 launches=1 claims=1 `
      const evidence = stdout.split(/\r?\n/).filter(row => row.startsWith(prefix))
      assert.equal(evidence.length, 1, `missing or duplicated A14 for ${bound.region}`)
      const proof = JSON.parse(evidence[0].slice(prefix.length))
      assert.equal(new Set(proof.pids).size, 2)
      assert.equal(new Set(proof.tasks).size, 2)
      assert.deepEqual([proof.intents, proof.databases, proof.runtimeSecrets, proof.activations, proof.activationReadbacks], [1, 1, 1, 1, 1])
    }
    if (hosting.historicalSubscription) assert.ok(stdout.includes('ca-central-1 HISTORICAL_SUBSCRIPTION payment=1 duplicate=1 same-subscription=1 child-starts=0'))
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
    if (verifyTenantIsolation && !hosting.wholePlatformRetirement) {
      assert.ok(stdout.includes(`${bound.region} tenant-isolation A-open-failed=1 A-retired=1 B/C-probed-after-failure=2 B/C-probed-after-retirement=2 swaps=6 unauthorized-writes=0`))
    }
    assert.equal(await targetDigest(targetFile), targetSha256)
    const after = await io.read()
    assert.deepEqual(after.environments[io.byName(key)].stacks, before.environments[io.byName(key)].stacks)
    assert.deepEqual(writes(after), writes(before))
    const repeated = await io.plan(deploy, config)
    assert.equal(repeated.manifest.details.web.action, 'noop')
    assert.deepEqual(writes(await io.read()), writes(before))
    if (upgradeStripe) {
      const verified = await io.apply(deploy, config, repeated)
      assert.equal(verified.outcome, 'ALREADY_READY')
      assert.equal(verified.writes, 0)
      assert.equal(verified.deploymentHistory.created, false)
    }
    t.diagnostic(`${bound.region} platform apply 1 Web release, target ${targetSha256}, platform/Cell and Web task unchanged during openings, replan noop`)
  }
  if (upgradeStripe) {
    const [existing, fresh] = results
    const prefix = '# PLATFORM_DELETE_HANDOFF '
    const handoff = JSON.parse(stdout.split(/\r?\n/).find(line => line.startsWith(prefix)).slice(prefix.length))
    assert.equal(handoff.region, fresh.bound.region)
    const context = fresh.io
    const folder = dirname(fresh.config)
    const { target: deployedTarget } = JSON.parse(await readFile(fresh.config, 'utf8'))
    const targetPath = join(folder, 'target.json')
    const compile = stripe => writeFile(targetPath, JSON.stringify({ ...deployedTarget, stripe }))
      .then(() => context.runNpm(folder, 'foundation:config', '--web'))
      .then(result => result.output)
    const drain = await compile({ ...deployedTarget.stripe, draining: true })
    assert.equal((await context.apply(deploy, drain, await context.plan(deploy, drain))).outcome, 'DEPLOYED')
    const control = 'prepare-platform-control.mjs'
    const counted = await context.apply(control, drain, await context.plan(control, drain))
    const { purchaseOrders, checkouts, webhooks } = counted.controlReceipt.stripeDrain
    assert.deepEqual([purchaseOrders, checkouts, webhooks], [0, 0, 0])
    const disabled = await compile({ enabled: false })
    assert.equal((await context.apply(deploy, disabled, await context.plan(deploy, disabled))).outcome, 'DEPLOYED')
    assert.equal((await context.stripeStatusNpm(folder)).payments, 'DISABLED')
    t.diagnostic(JSON.stringify({ region: fresh.bound.region, controlledStripeShutdown: { purchaseOrders, checkouts, webhooks, payments: 'DISABLED' } }))
    const state = await context.read()
    const freshName = context.byName(fresh.key)
    const existingName = existing.io.byName(existing.key)
    const protectedPlatform = (await existing.io.read()).environments[existingName]
    state.environments[existingName] = protectedPlatform
    const shared = structuredClone(state.shared)
    const tenantStacks = handoff.retiredStacks
    for (const row of tenantStacks) assert.ok(row.StackId.startsWith(`arn:aws:cloudformation:${fresh.bound.region}:${fresh.bound.account}:stack/`))
    const active = state.environments[freshName]
    const provider = JSON.parse(await readFile(join(folder, 'provider-state.json'), 'utf8'))
    const source = JSON.parse(await readFile(fresh.config, 'utf8'))
    active.preparedFoundation = { owner: source.foundationPreparation.owner, records: provider.records }
    active.foundationNetwork = { vpc: provider.vpcs.find(row => row.VpcId === source.target.network.vpcId),
      gateway: provider.internetGateways.find(row => row.InternetGatewayId === source.target.network.internetGatewayId),
      dns: provider.vpcDns[source.target.network.vpcId] }
    active.dynamicTenantStacks = tenantStacks
    await context.save(state)
    const run = (command, args = [], expected = 0) => context.run(retire,
      [command, folder, '--offline-adapter', deleteMaterialsAdapter, ...args], expected)
    const refused = await run('plan', [], 2)
    assert.equal(refused.ok, false)
    assert.ok(refused.summary.阻塞.some(row => row.code === 'SAAS_TENANT_RETIREMENT_REQUIRED'))
    const observed = await context.read()
    assert.deepEqual(writes(observed), writes(state))
    // Import the stack absences independently read by the same three tenant
    // retirement commands. The opposite environment is in the same fixture.
    const retiredIds = new Set(tenantStacks.map(row => row.StackId))
    observed.environments[freshName].dynamicTenantStacks = observed.environments[freshName].dynamicTenantStacks
      .filter(row => !retiredIds.has(row.StackId))
    await context.save(observed)
    const preview = await run('plan')
    let removed = await run('apply', ['--approve', preview.sha256], [0, 2])
    if (removed.outcome === 'DELETION_INCOMPLETE') {
      const status = removed.summary
      t.diagnostic(`PLATFORM_DELETE_FIRST_READBACK ${JSON.stringify({ waiting: status.等待释放,
        unconfirmed: status.未核实, unfinished: status.删除失败或未完成, blockers: status.阻塞 })}`)
      assert.deepEqual((await context.read()).environments[existingName], protectedPlatform)
      removed = await run('apply', ['--approve', preview.sha256], [0, 2])
    }
    assert.equal(removed.outcome, 'DELETION_VERIFIED', JSON.stringify({ outcome: removed.outcome, code: removed.code, summary: removed.summary }))
    const remaining = await context.read()
    assert.deepEqual(remaining.environments[existingName], protectedPlatform)
    assert.deepEqual(remaining.shared, shared)
    assert.deepEqual(remaining.environments[freshName].stacks, {})
    assert.equal(remaining.environments[freshName].dbPresent, false)
    const providerLog = JSON.parse(await readFile(context.statePath + '.prepared.json', 'utf8'))
    assert.equal(providerLog.databaseReads, 0)
    assert.ok(!providerLog.writes.some(row => row.operation === 'secretsmanager:delete-secret' &&
      row.input.SecretId === active.controlFoundation.master.ARN))
    t.diagnostic(`PLATFORM_DELETE_CHAIN ${JSON.stringify({ region: fresh.bound.region, retiredTenants: 3, retiredStacks: retiredIds.size,
      activeTenantPreview: 'BLOCKED', delete: removed.outcome, otherEnvironmentWrites: 0, sharedWrites: 0 })}`)
  }
  t.diagnostic(`fixed images web=${results[0].hosting.imageDigest} tenant=${results[0].bound.tenantImage.split('@')[1]}`)
  for (const row of stdout.split(/\r?\n/).filter(row => row.startsWith('# ca-central-1:') || row.startsWith('# eu-west-1:') ||
    row.includes('dynamically paid orders') || row.includes('reused formal deployment') || row.includes('ninth distinct paid order') ||
    row.includes('formal-tenant-handler=') || row.includes('authorized-tenant-payment=') ||
    row.includes('tenant-payment-denied=') || row.includes('sandbox-test-payment=') || row.includes('tenant-isolation') || row.includes('lifecycle-orders') ||
    row.includes('lifecycle-isolation') || row.includes('lifecycle-wait') || row.includes('native-baseline') || row.includes('expired-tenant-tls') ||
    row.includes('INDEPENDENT_STRIPE_CHAIN') || row.includes('HISTORICAL_SUBSCRIPTION') || /# [a-z]+-[a-z]+-\d (?:R\d\d|B15)\b/.test(row))) t.diagnostic(row.slice(2))
}

test('both zero-order CLI installations carry their bound Web and tenant images through three dynamic openings',
  { timeout: 350_000 }, t => verifyZeroOrderInstallations(t))

test('independent Stripe dual-environment CLI installations open three tenants and renew the same subscription',
  { timeout: 350_000 }, t => verifyZeroOrderInstallations(t, true))

test('Stripe joint upgrade opens and renews through the upgraded Web and an independent new environment',
  { timeout: 720_000 }, t => verifyZeroOrderInstallations(t, true, true))

test('Stripe joint upgrade safely takes over legacy Web and pays a migrated Canadian subscription alongside new openings',
  { timeout: 720_000 }, t => verifyZeroOrderInstallations(t, true, true, true))
