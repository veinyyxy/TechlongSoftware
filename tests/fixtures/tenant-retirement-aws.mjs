import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

export async function createOfflineTransport({ scope }) {
  const file = process.env.TECHLONG_TEST_TENANT_RETIREMENT_STATE
  const state = JSON.parse(await readFile(file, 'utf8'))
  const save = () => writeFile(file, JSON.stringify(state))
  async function mutation(action, input, effect) {
    state.writes.push({ action, input })
    effect()
    await save()
    if (state.loseResponse === action) throw Error('OFFLINE_RESPONSE_LOST')
    return {}
  }
  const error = (providerCode, providerDetail) => Object.assign(Error('OFFLINE_PROVIDER'), { providerCode, providerDetail })
  const tenantRetirementDatabase = {
    async control({ instanceId, environmentId }) {
      assert.equal(state.row.instanceId, instanceId)
      assert.equal(state.row.environmentId, environmentId)
      return structuredClone(state.row)
    },
    async catalog({ name }) {
      assert.equal(name, state.retiringDatabase)
      return structuredClone(state.pg)
    },
    fence(input, approval) {
      return mutation('control:fence', input, () => {
        assert.equal(state.row.status, 'active')
        state.row.status = 'suspended'
        state.row.approval = approval
      })
    },
    removeDatabase(identity, approved, check, action) {
      assert.equal(identity.name, state.retiringDatabase)
      check(state.pg, approved)
      return mutation('postgres:' + action, { database: identity.name }, () => {
        if (action === 'close') state.pg.database.open = false
        else if (action === 'drop') state.pg.database = null
        else state.pg.roles = state.pg.roles.filter(role => role.name !== action)
      })
    },
    finish(input, approval) {
      assert.equal(state.row.approval, approval)
      return mutation('control:finish', input, () => { state.row.completed = true })
    },
  }

  const failedTenantRetirementDatabase = {
    async failedControl({ executionId, environmentId }) {
      const row = state.failedRow
      return row?.executionId === executionId && row.environmentId === environmentId ? structuredClone(row) : null
    },
    fenceFailed(input, approval) {
      return mutation('control:failed-fence', input, () => {
        assert.equal(state.failedRow.eligible, true)
        assert.equal(state.failedRow.lineageSha256, input.lineageSha256)
        assert.equal(state.failedRow.approval, undefined)
        state.failedRow.approval = approval
      })
    },
    async assertFailedFence(input, approval) {
      assert.equal(state.failedRow.approval, approval)
      assert.equal(state.failedRow.eligible, true)
      assert.equal(state.failedRow.lineageSha256, input.lineageSha256)
      assert.equal(state.failedRow.executionId, input.executionId)
    },
    serializeFailed(input, work) {
      assert.equal(state.failedRow.executionId, input.executionId)
      return work()
    },
    catalog: tenantRetirementDatabase.catalog,
    removeDatabase: tenantRetirementDatabase.removeDatabase,
    finishFailed(input, approval) {
      assert.equal(state.failedRow.approval, approval)
      return mutation('control:failed-finish', input, () => { state.failedRow.completed = true })
    },
  }

  return {
    tenantRetirementDatabase,
    failedTenantRetirementDatabase,
    readDatabase() { assert.fail('Instance-wide retirement database is outside single tenant scope') },
    async request(service, operation, input, region = scope.region) {
      assert.equal(region, scope.region)
      const action = `${service}:${operation}`
      switch (action) {
        case 'sts:get-caller-identity': return { Account: scope.account, Arn: scope.principalArn, UserId: 'AIDAOFFLINEUSER000' }
        case 'cloudformation:describe-stacks': {
          const row = Object.values(state.stacks).find(({ stack }) => [stack.StackId, stack.StackName].includes(input.StackName))
          if (row) return { Stacks: [row.stack] }
          throw error('ValidationError', `Stack with id ${input.StackName} does not exist`)
        }
        case 'cloudformation:get-template': return { TemplateBody: JSON.stringify(state.stacks[input.StackName].template) }
        case 'cloudformation:list-stack-resources': return { StackResourceSummaries: state.stacks[input.StackName].resources }
        case 'cloudformation:delete-stack':
          return mutation(action, input, () => {
            const row = state.stacks[input.StackName]
            assert.equal(row.tenant, state.row.instanceId)
            if (state.delayStack) {
              row.stack.StackStatus = 'DELETE_IN_PROGRESS'
              return
            }
            if (row.roleName) {
              delete state.roles[row.roleName]
              if (state.rolePolicies) delete state.rolePolicies[row.roleName]
            }
            delete state.stacks[input.StackName]
          })
        case 'iam:get-role': {
          if (state.roles[input.RoleName]) return { Role: state.roles[input.RoleName] }
          throw error('NoSuchEntity')
        }
        case 'iam:get-policy': return { Policy: { Arn: input.PolicyArn, DefaultVersionId: state.rotated.boundary.versionId } }
        case 'iam:get-policy-version':
          assert.equal(input.VersionId, state.rotated.boundary.versionId)
          return { PolicyVersion: { Document: state.rotated.boundaryDocument, VersionId: input.VersionId, IsDefaultVersion: true } }
        case 'iam:get-role-policy':
          assert.equal(input.PolicyName, state.rotated.policyName)
          return { RoleName: input.RoleName, PolicyName: input.PolicyName, PolicyDocument: state.rotated.policy }
        case 'iam:list-role-policies': return { PolicyNames: [state.rotated.policyName], IsTruncated: false }
        case 'iam:list-attached-role-policies': return { AttachedPolicies: [], IsTruncated: false }
        case 'rds:describe-db-instances': return { DBInstances: [state.rds] }
        case 'ecs:describe-services': {
          if (state.rotated && state.stacks[state.row.workloadId]) return { services: [state.rotated.service], failures: [] }
          const stack = Object.values(state.stacks).find(row => row.service?.serviceArn === input.services[0])
          if (stack) return { services: [stack.service], failures: [] }
          return { services: [], failures: [{ arn: input.services[0], reason: 'MISSING' }] }
        }
        case 'ecs:describe-task-definition':
          assert.equal(input.taskDefinition, state.rotated.task.taskDefinitionArn)
          return { taskDefinition: state.rotated.task }
        case 'ecs:list-tasks':
          if (state.rotated && state.stacks[state.row.workloadId] && input.desiredStatus === 'RUNNING') return { taskArns: [state.rotated.running.taskArn] }
          return { taskArns: [] }
        case 'ecs:describe-tasks': return { tasks: [state.rotated.running], failures: [] }
        case 'secretsmanager:describe-secret': {
          const secret = state.secrets[input.SecretId] ?? Object.values(state.secrets).find(row => row.Name === input.SecretId)
          if (secret) return secret
          throw error('ResourceNotFoundException')
        }
        case 'secretsmanager:delete-secret':
          return mutation(action, input, () => {
            assert.equal(input.SecretId, state.failedRow ? Object.keys(state.secrets)[0] : state.row.binding.applicationSecret.arn)
            state.secrets[input.SecretId].DeletedDate = '2026-12-15T22:00:00Z'
          })
        case 's3api:head-bucket':
          assert.equal(input.Bucket, state.bucket)
          assert.equal(input.ExpectedBucketOwner, scope.account)
          return {}
        case 's3api:list-multipart-uploads':
        case 's3api:list-object-versions':
        case 's3api:list-objects-v2': {
          assert.equal(input.Bucket, state.bucket)
          assert.equal(input.Prefix, state.prefix)
          assert.equal(input.ExpectedBucketOwner, scope.account)
          const matched = state.objects.filter(item => item.Key.startsWith(input.Prefix))
          return { IsTruncated: false, Versions: matched.filter(item => item.VersionId && !item.marker),
            DeleteMarkers: matched.filter(item => item.marker), Uploads: matched.filter(item => item.UploadId),
            Contents: matched.filter(item => !item.UploadId && !item.marker).map(({ Key, ETag }) => ({ Key, ETag })) }
        }
        case 's3api:delete-object':
        case 's3api:abort-multipart-upload':
          return mutation(action, input, () => {
            assert.ok(input.Key.startsWith(state.prefix))
            const object = state.objects.find(item => item.Key === input.Key && item.VersionId === input.VersionId && item.UploadId === input.UploadId)
            if (object?.ETag) assert.equal(input.IfMatch, object.ETag)
            state.objects = state.objects.filter(item => item.Key !== input.Key || item.VersionId !== input.VersionId || item.UploadId !== input.UploadId)
          })
        case 'dynamodb:describe-table': return { Table: { TableArn: `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${scope.coordinationTable}`,
          TableId: state.coordinationTableId, TableStatus: 'ACTIVE', KeySchema: [{ AttributeName: 'operationKey', KeyType: 'HASH' }] } }
        case 'dynamodb:get-item':
          assert.equal(input.TableName, state.failedRow.environment.ownershipTableArn)
          assert.equal(input.ConsistentRead, true)
          assert.deepEqual(input.Key, { authority_key: state.authority?.authority_key })
          return { Item: state.authority }
        case 'dynamodb:put-item': {
          const key = input.Item.operationKey.S
          const old = state.locks[key]
          if (old && (old.state?.S !== 'PENDING' || old.approval.S !== input.Item.approval?.S)) throw error('ConditionalCheckFailedException')
          await mutation(action, { key }, () => { state.locks[key] = input.Item })
          return old ? { Attributes: old } : {}
        }
        case 'dynamodb:update-item': {
          const key = input.Key.operationKey.S
          return mutation(action, { key }, () => { state.locks[key].state.S = 'PENDING' })
        }
        case 'dynamodb:delete-item': {
          const key = input.Key.operationKey.S
          return mutation(action, { key }, () => { delete state.locks[key] })
        }
        default: assert.fail(`Unexpected call ${action}`)
      }
    },
  }
}
