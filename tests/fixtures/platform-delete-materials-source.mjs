import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { hash } from '../../ops/temporary-idle/environment-cfn.mjs'
import { renderPermanentSharedEnvironment } from '../../ops/aws-sandbox/first-open-shared-install-candidate.mjs'
import { readPermanentTarget, TARGET_SCHEMA } from '../../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { newMockState } from './platform-foundation-prepare-aws.mjs'

const run = promisify(execFile)
const fixture = fileURLToPath(new URL('./platform-foundation-prepare-aws.mjs', import.meta.url))
const script = name => fileURLToPath(new URL('../../ops/platform-hosting-deploy-v1/' + name, import.meta.url))
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

export async function createSyntheticMaterials(directory, { alternate = false } = {}) {
  await mkdir(directory, { recursive: true })
  const account = alternate ? '123456789012' : '111122223333'
  const region = alternate ? 'eu-west-1' : 'ca-central-1'
  const prefix = alternate ? 'review-alpine' : 'review-sandbox'
  const zoneName = alternate ? 'trial.example.net' : 'sandbox.example.net'
  const target = { schema: TARGET_SCHEMA, mode: 'install', prefix, environment: `${prefix}-${region}`, account, region,
    principalArn: `arn:aws:iam::${account}:user/synthetic-admin`, principalId: 'AIDATESTEXAMPLE123456', repository: `${prefix}/web`,
    coordinationTableId: uuid(2), roles: { webExecution: `arn:aws:iam::${account}:role/${prefix}-WebPull` },
    edge: { zoneName, domain: `console.${zoneName}`, tenantDomain: `tenants.${zoneName}`, hostedZoneId: null, certificateArn: null },
    rds: { identifier: `${prefix}-control-pg16`, kmsKeyArn: `arn:aws:kms:${region}:${account}:key/${uuid(3)}`,
      ca: { sha256: null, pin: { arn: null, versionId: null, jsonKey: 'pem' } } } }
  await writeFile(join(directory, 'target.json'), JSON.stringify(target))
  await writeFile(join(directory, 'provider-state.json'), JSON.stringify(newMockState({ missingBase: ['webExecutionRole'] })))
  const invoke = async (file, args) => JSON.parse((await run(process.execPath, ['--experimental-strip-types', script(file), ...args],
    { maxBuffer: 8 * 1024 * 1024 })).stdout)
  const preview = await invoke('prepare-foundation.mjs', [directory, '--offline-adapter', fixture])
  if (preview.issues?.length) throw Error(JSON.stringify(preview.issues))
  await invoke('prepare-foundation.mjs', [directory, '--offline-adapter', fixture, '--apply', '--approve', preview.approval])
  await invoke('build-permanent-foundation-config.mjs', [directory])
  const config = JSON.parse(await readFile(join(directory, 'deploy.json'), 'utf8'))
  const normalized = readPermanentTarget(config.target)
  const gatewayEndpoints = Object.fromEntries(['s3', 'dynamodb'].map(service => [service, { mode: 'add',
    exactEndpointAbsent: true, readbackSha256: hash(['synthetic', service]), serviceName: `com.amazonaws.${region}.${service}`,
    vpcId: normalized.network.vpcId }]))
  const templates = renderPermanentSharedEnvironment(normalized, { ...normalized.network, dnsSupport: true, dnsHostnames: true, existingSubnets: [], gatewayEndpoints })
  const stacks = ['platform', 'cell'].map(side => ({ name: normalized.names[side], side, kind: 'environment', action: 'create',
    target: templates[side], targetSha256: hash(templates[side]), tags: [{ Key: 'TechlongPlatformOwner', Value: normalized.owner }] }))
  const plan = { schema: 'techlong/platform-operation/v1', operation: 'deploy', scope: normalized.scope, configSha256: hash(config),
    details: { foundation: { stacks } } }
  await writeFile(join(directory, 'foundation.plan.json'), JSON.stringify(plan))
  // Keep a separately bound, synthetic deployment result as well as the
  // prepare tool's original creation plan, receipt and journal.
  const stackId = side => `arn:aws:cloudformation:${region}:${account}:stack/${normalized.names[side]}/${uuid(side === 'platform' ? 1 : 2)}`
  await writeFile(join(directory, 'deployment-result.json'), JSON.stringify({ operation: 'deploy', approval: hash(plan), scope: normalized.scope,
    result: { writes: 2, environment: { ready: true, stackId: stackId('platform'), cellStackId: stackId('cell') } } }))
  return directory
}
