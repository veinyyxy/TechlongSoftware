import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const providerError = providerCode => Object.assign(Error(providerCode), { providerCode })
const tagged = tags => tags?.some(t => (t.Key ?? t.key) === 'techlong:control-init')

async function unpackWorker(files, run, importData) {
  const dir = await mkdtemp(fileURLToPath(new URL('./.control-init-packet-', import.meta.url)))
  try {
    await writeFile(join(dir, 'package.json'), '{"type":"module"}')
    for (const [name, value] of Object.entries(files)) {
      assert.ok(!name.split('/').includes('..'))
      const path = join(dir, name)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, Buffer.from(value, 'base64'))
    }
    const module = importData ? 'control-import-worker.mjs' : 'control-init-worker.mjs'
    const { runControlInitWorker } = await import(pathToFileURL(join(dir, 'ops/platform-hosting-deploy-v1', module)).href)
    return await run(runControlInitWorker)
  } finally { await rm(dir, { recursive: true, force: true }) }
}

export function privateInitProvider({ current, all, account, region, cluster, vpc, rdsGroup, networkSubnets, repository, connectControl, connectImport, now, save }) {
  const data = current.privateInit ??= {}
  const roles = data.roles ??= {}, definitions = data.definitions ??= {}, groups = data.groups ??= {}, tasks = data.tasks ??= {}, rules = data.rules ??= {}
  const sends = data.sends ??= []
  let respond
  async function handle(service, action, input, delegate) {
    respond = delegate
    if (service === 'secretsmanager' && [input.Name,input.SecretId].some(value=>value?.includes('techlong-control-import-'))) {
      const secrets = data.importSecrets ??= {}
      if (action === 'create-secret') {
        assert.ok(!secrets[input.Name] && input.Tags.length === 2)
        const ARN = `arn:aws:secretsmanager:${region}:${account}:secret:${input.Name}-test01`
        secrets[input.Name] = { Name:input.Name,ARN,Tags:input.Tags,VersionIdsToStages:{[input.ClientRequestToken]:['AWSCURRENT']}, value:input.SecretString }
        return { ARN,VersionId:input.ClientRequestToken }
      }
      const row = Object.values(secrets).find(secret=>[secret.Name,secret.ARN].includes(input.SecretId))
      if (!row) throw providerError('ResourceNotFoundException')
      if (action === 'describe-secret') { const { value, ...metadata } = row; return metadata }
      if (action === 'get-secret-value') {
        assert.ok(row.VersionIdsToStages[input.VersionId])
        return { ARN:row.ARN, VersionId:input.VersionId, SecretString:row.value }
      }
      if (action === 'delete-secret') { assert.equal(input.ForceDeleteWithoutRecovery,true); delete secrets[row.Name]; return {} }
    }
    if (service === 'dynamodb') {
      const id = (input.Key ?? input.Item ?? {}).operationKey?.S
      if (action === 'get-item' && id?.endsWith('#sql-intent') && data.importEmptyIntentOnce) {
        assert.equal(input.ConsistentRead,true)
        assert.equal(all.locks[id],undefined)
        delete data.importEmptyIntentOnce
        throw Error('OFFLINE_EMPTY_GET_ITEM_STDOUT')
      }
      if (action === 'get-item' && id?.endsWith('#sql-plan') && data.importReadFaults?.length) {
        assert.equal(input.ConsistentRead,true)
        const fault = data.importReadFaults.shift()
        if (fault === 'encoding') throw Error('OFFLINE_CP1252')
        if (fault === 'timeout') throw Error('OFFLINE_READ_TIMEOUT')
        throw providerError(fault)
      }
      if (action === 'put-item' && id) {
        const prior = all.locks[id]
        const reattach = prior?.owner?.S && prior.owner.S === input.Item.owner?.S && prior.approval?.S === input.Item.approval?.S
        const previous = input.ExpressionAttributeValues?.[':previous']?.S
        const resumeAcceptance = previous && prior?.owner?.S === previous && prior.state.S === 'PENDING' && prior.approval.S === input.Item.approval.S
        if (previous ? !resumeAcceptance : prior && !reattach) throw providerError('ConditionalCheckFailedException')
        all.locks[id] = input.Item
        return {}
      }
      if (action === 'delete-item' && id) {
        const prior = all.locks[id]
        const values = input.ExpressionAttributeValues
        assert.ok(prior && (values[':value'] ? prior.payload.S === values[':value'].S : prior.owner.S === values[':owner'].S))
        if (values[':active']) assert.deepEqual([prior.state, prior.approval], [values[':active'], values[':approval']])
        delete all.locks[id]
        return {}
      }
    }
    if (service === 'ecr' && action === 'describe-images' && input.repositoryName === repository) {
      const rows = data.releaseImages ?? [{ imageDigest: 'sha256:' + 'a'.repeat(64), imageTags: ['sha-' + 'b'.repeat(40) + '-12345'] }]
      return { imageDetails: rows.filter(row => !input.imageIds || input.imageIds[0].imageDigest === row.imageDigest)
        .map(row => ({ registryId: account, repositoryName: repository, imageManifestMediaType: 'application/vnd.oci.image.manifest.v1+json',
          imagePushedAt: '2026-01-01T12:00:00.000Z', ...row, ...data.releaseImageDrift })) }
    }
    if (service === 'iam' && input.RoleName?.startsWith('techlong-control-init-')) {
      const name = input.RoleName
      const row = roles[name]
      if (action === 'create-role') {
        assert.ok(!row && tagged(input.Tags))
        const Role = { RoleName: name, Arn: 'arn:aws:iam::' + account + ':role/' + name,
          RoleId: 'AROA' + String(Object.keys(roles).length + 1).padStart(16,'0'), Tags: input.Tags,
          AssumeRolePolicyDocument: JSON.parse(input.AssumeRolePolicyDocument) }
        roles[name] = { Role }
        return { Role }
      }
      if (!row) throw providerError('NoSuchEntity')
      if (action === 'get-role') return { Role: row.Role }
      if (action === 'list-role-policies') return { PolicyNames: row.policy ? ['ControlInit'] : [] }
      if (action === 'list-attached-role-policies') return { AttachedPolicies: [] }
      if (action === 'put-role-policy') { row.policy = JSON.parse(input.PolicyDocument); return {} }
      if (action === 'get-role-policy') return { PolicyDocument: row.policy }
      if (action === 'delete-role-policy') { delete row.policy; return {} }
      if (action === 'delete-role') {
        if (data.roleDeletionDenied) throw providerError('AccessDeniedException')
        assert.ok(!row.policy)
        delete roles[name]
        return {}
      }
    }
    if (service === 'ec2') {
      const groupFilter = input.Filters?.find(row => row.Name === 'group-id')?.Values
      const nameFilter = input.Filters?.find(row => row.Name === 'group-name')?.Values
      if (action === 'describe-security-groups' && nameFilter) return { SecurityGroups: Object.values(groups).filter(g => nameFilter.includes(g.GroupName)) }
      if (action === 'describe-security-groups' && input.GroupIds?.every(id => groups[id]))
        return { SecurityGroups: input.GroupIds.map(id => groups[id]) }
      if (action === 'create-security-group') {
        assert.equal(input.VpcId, vpc)
        const GroupId = 'sg-' + createHash('sha256').update(input.GroupName).digest('hex').slice(0,17)
        assert.ok(!groups[GroupId] && tagged(input.TagSpecifications[0].Tags))
        groups[GroupId] = { GroupId, GroupName: input.GroupName, OwnerId: account, VpcId: vpc, Tags: input.TagSpecifications[0].Tags }
        rules[GroupId + '-default'] = { GroupId, IsEgress: true, IpProtocol: '-1', CidrIpv4: '0.0.0.0/0', SecurityGroupRuleId: GroupId + '-default' }
        return { GroupId }
      }
      if (action === 'describe-security-group-rules') {
        const prior = groupFilter?.includes(rdsGroup) ? await delegate(service, action, input) : { SecurityGroupRules: [] }
        return { SecurityGroupRules: [...prior.SecurityGroupRules, ...Object.values(rules).filter(r => groupFilter.includes(r.GroupId))] }
      }
      if (action === 'authorize-security-group-egress' || action === 'authorize-security-group-ingress') {
        const IsEgress = action.endsWith('egress')
        assert.ok(IsEgress ? groups[input.GroupId] : input.GroupId === rdsGroup)
        for (const p of input.IpPermissions) {
          const peer = p.UserIdGroupPairs?.[0]?.GroupId
          assert.ok(IsEgress ? peer === rdsGroup && p.FromPort === 5432 || !peer && (p.FromPort === 443 ||
            p.FromPort === 5432 && p.IpRanges?.[0]?.CidrIp === '8.8.4.4/32') : groups[peer] && p.FromPort === 5432)
          const id = 'sgr-' + createHash('sha256').update(JSON.stringify([input.GroupId, p])).digest('hex').slice(0,17)
          rules[id] = { SecurityGroupRuleId: id, GroupId: input.GroupId, IsEgress, IpProtocol: p.IpProtocol,
            FromPort: p.FromPort, ToPort: p.ToPort, CidrIpv4: p.IpRanges?.[0].CidrIp,
            ReferencedGroupInfo: peer && { GroupId: peer }, Tags: input.TagSpecifications[0].Tags }
        }
        return {}
      }
      if (action === 'revoke-security-group-egress' || action === 'revoke-security-group-ingress') {
        for (const id of input.SecurityGroupRuleIds) { assert.equal(rules[id]?.GroupId, input.GroupId); delete rules[id] }
        return {}
      }
      if (action === 'describe-network-interfaces' && groupFilter) {
        const related = Object.values(tasks).filter(t => groupFilter.includes(t.groupId))
        const attached = related.find(t => t.lastStatus !== 'STOPPED')
        if (attached || related.length && data.eniDelay > 0) {
          if (!attached) data.eniDelay--
          return { NetworkInterfaces: [{ NetworkInterfaceId: 'eni-fixture', VpcId: vpc, RequesterManaged: true, Association: { PublicIp: '192.0.2.90' } }] }
        }
        return { NetworkInterfaces: [] }
      }
      if (action === 'delete-security-group') {
        assert.ok(groups[input.GroupId] && !Object.values(rules).some(r => r.ReferencedGroupInfo?.GroupId === input.GroupId))
        assert.ok(Object.values(tasks).filter(t => t.groupId === input.GroupId).every(t => t.lastStatus === 'STOPPED'))
        const fault = data.groupDeleteFailures?.shift()
        if (fault === 'denied') throw providerError('UnauthorizedOperation')
        if (fault === 'dependency') { data.eniDelay = 2; throw providerError('DependencyViolation') }
        for (const r of Object.values(rules).filter(r => r.GroupId === input.GroupId)) delete rules[r.SecurityGroupRuleId]
        delete groups[input.GroupId]
        if (fault === 'lost-response') throw Object.assign(Error('AWS_REQUEST_UNCONFIRMED'), { transportFailure:'CLI_OR_NETWORK_UNCONFIRMED' })
        return {}
      }
    }
    if (service === 'ecs') {
      if (action === 'list-task-definitions') return { taskDefinitionArns: Object.values(definitions).filter(r => r.status === input.status &&
        r.family.startsWith(input.familyPrefix)).map(r => r.taskDefinitionArn) }
      if (action === 'register-task-definition') {
        const taskDefinitionArn = 'arn:aws:ecs:' + region + ':' + account + ':task-definition/' + input.family + ':1'
        assert.ok(!definitions[taskDefinitionArn] && input.containerDefinitions.length === 1)
        definitions[taskDefinitionArn] = { ...input, taskDefinitionArn, status: 'ACTIVE' }
        return { taskDefinition: definitions[taskDefinitionArn] }
      }
      if (action === 'describe-task-definition') {
        const taskDefinition = definitions[input.taskDefinition]
        return { taskDefinition, tags: taskDefinition.tags }
      }
      if (action === 'deregister-task-definition') { definitions[input.taskDefinition].status = 'INACTIVE'; return {} }
      if (action === 'delete-task-definitions') {
        const ids = input.taskDefinitions
        for (const id of ids) {
          if (data.definitionPending) definitions[id].status = 'DELETE_IN_PROGRESS'
          else delete definitions[id]
        }
        return { failures: [] }
      }
      if (action === 'run-task') {
        assert.equal(input.cluster, cluster)
        assert.equal(input.count, 1)
        assert.equal(input.enableExecuteCommand, false)
        assert.equal(input.networkConfiguration.awsvpcConfiguration.assignPublicIp, 'ENABLED')
        assert.deepEqual(input.networkConfiguration.awsvpcConfiguration.subnets, [...networkSubnets()].sort())
        const [groupId] = input.networkConfiguration.awsvpcConfiguration.securityGroups
        assert.ok(groups[groupId] && Object.values(rules).some(r => r.GroupId === rdsGroup && r.ReferencedGroupInfo?.GroupId === groupId))
        assert.ok(!Object.values(tasks).some(t => t.startedBy === input.startedBy))
        const taskArn = cluster.replace(':cluster/', ':task/') + '/' + String(Object.keys(tasks).length + 10).padStart(32,'0')
        const task = tasks[taskArn] = { taskArn, clusterArn: cluster, taskDefinitionArn: input.taskDefinition, startedBy: input.startedBy,
          launchType: 'FARGATE', groupId, tags: input.tags, lastStatus: 'RUNNING', containers: [{ name: 'control-init' }] }
        if (!data.timeout) {
          const td = definitions[input.taskDefinition]
          const con = td.containerDefinitions[0]
          assert.ok(!con.logConfiguration && !con.environment && !con.secrets && !con.portMappings)
          const descriptor = JSON.parse(con.command.at(-1))
          const bytes = Buffer.concat(descriptor.parts.map(p => Buffer.from(all.locks[p].payload.S,'base64')))
          assert.equal(createHash('sha256').update(bytes).digest('hex'), descriptor.sha256)
          const { work, files } = JSON.parse(gunzipSync(bytes))
          const isImport = work.operation === 'control-import'
          if (isImport) {
            assert.ok(!JSON.stringify(work).includes('neon-fixture-secret'))
            assert.deepEqual(work.addresses,['8.8.4.4'])
            assert.ok(Object.values(rules).some(r=>r.GroupId === groupId && r.IsEgress && r.FromPort === 5432 && r.CidrIpv4 === '8.8.4.4/32'))
          }
          assert.ok(Object.hasOwn(files, 'db/postgres-schema.sql') && Object.hasOwn(files, 'ops/releases/schema.draft.sql'))
          const policy = roles[td.taskRoleArn.split('/').at(-1)].policy.Statement
          const allowed = new Set(policy.filter(row => row.Action === 'secretsmanager:GetSecretValue')
            .map(row => row.Resource + '#' + row.Condition.StringEquals['secretsmanager:VersionId']))
          assert.deepEqual([...allowed].sort(), work.pins.map(pin => pin.arn + '#' + pin.versionId).sort())
          assert.ok(![...allowed].some(x => x.includes('unrelated')))
          if (isImport) {
            assert.equal(allowed.size, 3)
            assert.ok(!Object.values(work.config.target.control.logins).some(pin => allowed.has(pin.arn + '#' + pin.versionId)))
          }
          const result = await unpackWorker(files, run => run(work, { now, transport: { connectControl, connectImport, now },
            request: async (s,a,p) => {
              assert.ok(allowed.has(p.SecretId + '#' + p.VersionId))
              sends.push({ service: s, action: a, pin: p })
              if (isImport && p.SecretId.includes('techlong-control-import-')) return handle(s,a,p,respond)
              return respond(s,a,p)
            },
            emit: async (name, value) => {
              const id = descriptor.out[name]
              assert.ok(policy.some(row => row.Action === 'dynamodb:PutItem' && row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'].includes(id)))
              assert.ok(!all.locks[id])
              all.locks[id] = { operationKey: { S: id }, payload: { S: JSON.stringify({ approval: descriptor.approval, attempt: descriptor.attempt, value }) } }
            } }), isImport)
          const loseImportResult = isImport && work.mode === 'apply' && data.loseImportResult && result.outcome === 'CONTROL_IMPORT_INDEPENDENTLY_VERIFIED'
          if (loseImportResult) delete data.loseImportResult
          if ((!data.loseResult || descriptor.attempt !== 0) && !loseImportResult) {
            const id = descriptor.out.result
            all.locks[id] = { operationKey: { S: id }, payload: { S: JSON.stringify({ approval: descriptor.approval, attempt: descriptor.attempt, value: result }) } }
          }
          task.lastStatus = 'STOPPED'
          task.containers[0].exitCode = result.ok ? 0 : 2
        }
        if (data.exitAfterRun) { delete data.exitAfterRun; await save(); process.exit(77) }
        if (data.loseRunAck) throw providerError('OFFLINE_RUN_TASK_ACK_LOST')
        return { tasks: [task], failures: [] }
      }
      if (action === 'list-tasks' && input.family) return { taskArns: Object.values(tasks).filter(t => t.clusterArn === input.cluster &&
        t.startedBy === input.family && t.lastStatus === input.desiredStatus).map(t => t.taskArn) }
      if (action === 'describe-tasks') return { tasks: input.tasks.map(id => tasks[id]).filter(Boolean), failures: [] }
      if (action === 'stop-task') { tasks[input.task].lastStatus = 'STOPPED'; return { task: tasks[input.task] } }
    }
    return null
  }
  return { handle }
}
