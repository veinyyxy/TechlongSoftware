import { readFile, writeFile } from 'node:fs/promises'
import { hash } from '../../ops/temporary-idle/environment-cfn.mjs'

const region = 'ca-central-1'
function asset(id, kind, after = [], extra = {}) {
  return {
    id, kind, region, physicalId: 'fixture:' + id, ownership: 'exclusive',
    action: 'delete', evidence: [{ type: 'immutable-provider-relation', stack: 'fixture-stack-id', physicalId: id }],
    consumers: ['fixture-platform'], data: { immutableIdentity: id }, after, ...extra,
  }
}

export const objects = [
  asset('platform-web', 'ecs-service'),
  asset('alpha-service', 'ecs-service'),
  asset('beta-service', 'ecs-service'),
  asset('public-dns', 'dns-record', ['platform-web', 'alpha-service', 'beta-service'], {
    ownership: 'shared-association', action: 'detach', consumers: ['fixture-platform', 'external-domain-zone-owner'],
  }),
  asset('shared-platform-rds', 'rds-instance', ['public-dns']),
  asset('old-snapshot', 'rds-snapshot', ['shared-platform-rds'], { region: 'us-east-1' }),
  asset('uploads', 's3-object-version', ['public-dns'], {
    ownership: 'shared-association', action: 'detach', consumers: ['fixture-platform', 'external-media-bucket-owner'],
  }),
  asset('kms', 'kms-key', ['old-snapshot', 'uploads']),
  asset('aws-managed-key', 'kms-key', [], { ownership: 'provider-history', action: 'history' }),
]

export function nativeDeletionSettings(scope) {
  const platformStackId = `arn:aws:cloudformation:${scope.region}:${scope.account}:stack/${scope.stackName}/11111111-1111-1111-1111-111111111111`
  const repositoryName = 'retained-repository'
  const repositoryArn = `arn:aws:ecr:${scope.region}:${scope.account}:repository/${repositoryName}`
  return { inventory: 'scoped', platformStackId, freeze: { services: [], routes: [] }, assets: [{
    kind: 'ecr-repository', physicalId: repositoryName, ownership: 'exclusive', action: 'retain', consumers: [],
    region: scope.region, evidenceSha256: 'a'.repeat(64),
    identitySha256: hash({ kind: 'ecr-repository', physicalId: repositoryName, data: {
      repositoryArn, repositoryName, createdAt: '2026-01-01T12:00:00Z',
    } }),
  }] }
}

function nativeDeleteRequest(config, scope, read, save) {
  const stackId = config.deletion.platformStackId
  const logGroup = { logGroupName: '/fixture/platform', arn: `arn:aws:logs:${scope.region}:${scope.account}:log-group:/fixture/platform:*` }
  const repo = config.deletion.assets[0].physicalId
  const request = async (service, action, input = {}, region = scope.region) => {
    const state = await read()
    if (region !== scope.region) throw new Error('UNEXPECTED_FIXTURE_REGION')
    if (service === 'sts' && action === 'get-caller-identity') {
      return { Account: scope.account, Arn: scope.principalArn, UserId: 'AROAEXAMPLEDELETES' }
    }
    state.requests = [...(state.requests ?? []), { service, action, input }]
    await save(state)
    if (service === 'cloudformation' && input.StackName === stackId) {
      if (action === 'describe-stacks') {
        if (state.stackDeleted) throw Object.assign(new Error('STACK_ABSENT'), { providerCode: 'ValidationError',
          providerDetail: 'Stack with id ' + stackId + ' does not exist' })
        return { Stacks: [{ StackId: stackId, StackName: scope.stackName, StackStatus: 'UPDATE_COMPLETE', Outputs: [],
          EnableTerminationProtection: false }] }
      }
      if (action === 'get-template') return { TemplateBody: { Resources: { WebLog: { Type: 'AWS::Logs::LogGroup' } } } }
      if (action === 'list-stack-resources') return { StackResourceSummaries: [{ LogicalResourceId: 'WebLog',
        PhysicalResourceId: logGroup.logGroupName, ResourceType: 'AWS::Logs::LogGroup', ResourceStatus: 'UPDATE_COMPLETE' }] }
      if (action === 'delete-stack') {
        state.stackDeleted = true
        await save(state)
        return {}
      }
    }
    if (service === 'logs' && action === 'describe-log-groups' && input.logGroupNamePrefix === logGroup.logGroupName) {
      return { logGroups: state.stackDeleted ? [] : [logGroup] }
    }
    if (service === 'ecr' && action === 'describe-repositories' && input.repositoryNames?.[0] === repo) {
      return { repositories: [{ repositoryName: repo, repositoryArn: `arn:aws:ecr:${scope.region}:${scope.account}:repository/${repo}`,
        createdAt: '2026-01-01T12:00:00Z' }] }
    }
    if (service === 'ecr' && action === 'list-images' && input.repositoryName === repo) {
      return { imageIds: [{ imageDigest: 'sha256:' + 'a'.repeat(64) }] }
    }
    throw new Error('UNEXPECTED_FIXTURE_AWS_CALL')
  }
  let pending = Promise.resolve()
  return (...args) => {
    const result = pending.then(() => request(...args))
    pending = result.catch(() => {})
    return result
  }
}

export async function createOfflineAdapter({ operation, config, scope, createAdapter }) {
  if (operation !== 'delete') throw new Error('WRONG_OFFLINE_OPERATION')
  const read = async () => JSON.parse(await readFile(config.fixture, 'utf8'))
  const save = state => writeFile(config.fixture, JSON.stringify(state), 'utf8')
  if (config.nativeFixture) return createAdapter({ config, scope, request: nativeDeleteRequest(config, scope, read, save) })
  return {
    identity: async () => ({ account: scope.account, arn: scope.principalArn, userId: 'AROAEXAMPLEDELETES' }),
    inventory: async () => {
      const state = await read()
      const items = state.objects.filter(item => state.states[item.id] !== 'absent' && state.states[item.id] !== 'detached')
      const ids = new Set(items.map(item => item.id))
      return {
        objects: items.map(item => ({ ...item, after: item.after.filter(id => ids.has(id)) })),
        blockers: state.blockers ?? [],
        coverage: { complete: !state.incompleteScan, regions: [region, 'us-east-1'],
          ...(config.deletion.inventory === 'scoped' && { mode: 'scoped' }) },
        dataImpact: { databases: state.databases ?? ['techlong_control', 'tenant_alpha_db', 'tenant_beta_db'],
          backups: [{ id: 'old-snapshot', disposition: state.retain ? 'retain' : 'delete', lastCopy: true }] },
      }
    },
    planDrain: async inventory => ({
      required: true, blockers: [], platform: scope.stackName, actions: ['freeze-publication-and-traffic', 'scale-owned-services'],
      sha256: hash(inventory.objects.map(item => item.id).sort()),
    }),
    async freezeAndDrain(approved, { writeOnce }) {
      const state = await read()
      if (!state.frozen) {
        await writeOnce('freeze-platform', { platform: approved.platform }, async () => {
          state.frozen = true
          state.calls.push('freeze-platform')
          if (state.lateResource) state.objects.push(state.lateResource)
          await save(state)
        })
      }
      if (state.active) throw new Error('APPROVAL_OR_PAYMENT_IN_FLIGHT')
      return { verified: true, subprocessesInFlight: 0, pendingPayments: 0, environment: scope.environment }
    },
    async observe(item) {
      const state = await read()
      return { state: state.states[item.id] ?? 'present', exact: item.physicalId }
    },
    async remove(item, { writeOnce }) {
      const state = await read()
      await writeOnce('remove:' + item.id, { id: item.physicalId, action: item.action }, async () => {
        state.calls.push('remove:' + item.id)
        if (state.failure?.id === item.id) {
          state.states[item.id] = state.failure.effect ?? 'unknown'
          await save(state)
          throw new Error('OFFLINE_RESPONSE_LOST')
        }
        state.states[item.id] = item.action === 'detach' ? 'detached' : 'absent'
        await save(state)
      })
    },
  }
}
