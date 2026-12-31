import { hash } from '../temporary-idle/environment-cfn.mjs'
import { inspectControlFoundation, controlApprovedLedger } from './prepare-platform-control.mjs'
import { checkManagedControlPreparation, readMasterBinding } from './control-preparation-runtime.mjs'
import { targetNetwork, checkTargetPrerequisites } from './permanent-target-cloud.mjs'
import { platformPurchaseMode, platformStripePins, targetSecretPin } from './permanent-target.mjs'
import { readPlatformWebRelease } from './platform-web-release.mjs'
import { verifyPermanentTenantRelease } from './permanent-release-catalog.mjs'
import { rejectedAwsWrite, requireState } from './permanent-cli.mjs'

const operationTag = 'techlong:control-init'
const policyName = 'ControlInit'
const equal = (a, b) => hash(a ?? null) === hash(b ?? null)
const regional = ({ region, account }, service, resource) => 'arn:aws:' + service + ':' + region + ':' + account + ':' + resource
const tagValue = (rows, key) => rows?.find(t => (t.Key ?? t.key) === key)?.Value ?? rows?.find(t => t.key === key)?.value
const ir = (Name, ...Values) => ({ Name, Values })
const absent = (error, ...codes) => codes.includes(error.providerCode)
const statement = (Action, Resource, Condition) => ({ Effect: 'Allow', Action, Resource, ...(Condition && { Condition }) })

async function page(request, service, action, params, field, tokenKey = 'NextToken') {
  const values = [], seen = new Set()
  let token
  do {
    const r = await request(service, action, { ...params, ...(token && { [tokenKey]: token }) })
    requireState(Array.isArray(r[field]) && !seen.has(r[tokenKey]), 'CONTROL_INIT_INCOMPLETE_INVENTORY')
    values.push(...r[field])
    token = r[tokenKey]
    if (token) seen.add(token)
    requireState(seen.size <= 30, 'CONTROL_INIT_INCOMPLETE_INVENTORY')
  } while (token)
  return values
}

export async function readControlInitTarget(request, config, target, pinned, now, { existingImageOnly = false } = {}) {
  const { scope } = target
  const managed = checkManagedControlPreparation(config, target)
  requireState(managed && target.mode === 'update', 'CONTROL_PREPARATION_RECEIPT_MISMATCH')
  const foundation = await inspectControlFoundation({ config, target, request, now })
  const { environment } = foundation
  requireState(environment.stackId === target.stackIds.platform && environment.cellStackId === target.stackIds.cell &&
    environment.rds.resourceId === managed.rds.resourceId && environment.rdsEncryptionKeyArn === managed.rds.kmsKeyArn &&
    environment.rds.port === 5432 && environment.rds.publiclyAccessible === false, 'CONTROL_INIT_RDS_SCOPE')
  const master = await readMasterBinding(request, target, environment)
  requireState(master.arn === managed.master.arn && master.role === managed.master.role, 'CONTROL_MASTER_SECRET_BINDING')
  const ca = target.rds.ca.pin
  const caMeta = await request('secretsmanager', 'describe-secret', { SecretId: ca.arn })
  requireState(caMeta.ARN === ca.arn && !caMeta.DeletedDate && caMeta.VersionIdsToStages?.[ca.versionId]?.length > 0 &&
    (ca.kmsKeyArn ? caMeta.KmsKeyId === ca.kmsKeyArn : !caMeta.KmsKeyId || caMeta.KmsKeyId === 'alias/aws/secretsmanager'), 'CONTROL_CA_SECRET_VERSION_MISMATCH')
  const pins = [master, ca, ...Object.values(config.target.control.logins)]
  requireState(new Set(pins.map(p => p.arn)).size === pins.length, 'CONTROL_INIT_SECRET_COLLISION')
  requireState(!platformStripePins(target).some(pin => pins.some(other => pin.arn === other.arn)), 'CONTROL_INIT_SECRET_COLLISION')
  for (const pin of pins) targetSecretPin(scope, { arn: pin.arn, versionId: pin.versionId, jsonKey: pin.jsonKey ?? '',
    ...(pin.kmsKeyArn && pin.kmsKeyArn !== 'alias/aws/secretsmanager' && { kmsKeyArn: pin.kmsKeyArn }) })
  const declared = config.target.release
  requireState(!pinned || !declared || pinned === declared.image, 'PLATFORM_WEB_RELEASE_SELECTION_CONFLICT')
  const [orig, coordination, webRelease, tenantRelease] = await Promise.all([
    request('cloudformation', 'get-template', { StackName: environment.stackId, TemplateStage: 'Original' }),
    checkTargetPrerequisites(request, target, undefined, { selected: ['coordination'] }),
    readPlatformWebRelease(request, target, { image: pinned ?? declared?.image, sourceCommit: declared?.sourceCommit, exactImageOnly: existingImageOnly }),
    !existingImageOnly && (platformPurchaseMode(target) || target.firstOpen?.enabled) ? verifyPermanentTenantRelease(request, target.firstOpen, now) : null,
  ])
  const template = typeof orig.TemplateBody === 'string' ? JSON.parse(orig.TemplateBody) : orig.TemplateBody
  requireState(hash(template) === environment.templateSha256 && !coordination.blockers.length, 'CONTROL_INIT_FOUNDATION_CHANGED')
  const net = await targetNetwork(request, target, { bindings: environment.bindings, template })
  requireState(!net.blockers.length && net.network.gatewayEndpoints?.dynamodb && environment.publicSubnets.length === 2,
    'CONTROL_INIT_NETWORK_UNCONFIRMED')
  const rdsGroup = environment.bindings.FirstOpenPostgresSecurityGroup.physicalId
  const cluster = regional(scope, 'ecs', 'cluster/' + target.names.cluster)
  requireState([cluster, target.names.cluster].includes(environment.bindings.Cluster?.physicalId), 'CONTROL_INIT_CLUSTER_SCOPE')
  const [clusters, group] = await Promise.all([
    request('ecs', 'describe-clusters', { clusters: [cluster] }),
    request('ec2', 'describe-security-groups', { GroupIds: [rdsGroup] }),
  ])
  requireState(clusters.clusters?.length === 1 && !clusters.failures?.length && clusters.clusters[0].clusterArn === cluster &&
    clusters.clusters[0].status === 'ACTIVE', 'CONTROL_INIT_CLUSTER_SCOPE')
  requireState(group.SecurityGroups?.length === 1 && group.SecurityGroups[0].GroupId === rdsGroup &&
    group.SecurityGroups[0].OwnerId === scope.account && group.SecurityGroups[0].VpcId === target.network.vpcId, 'CONTROL_INIT_RDS_GROUP_SCOPE')
  const subnets = environment.publicSubnets.map(s => s.id).sort()
  const ledger = await controlApprovedLedger(target, environment.rds.host)
  return { handoff: { foundation, master, tenantRelease }, pins, ledger, cluster, rdsGroup, subnets, vpc: target.network.vpcId,
    image: webRelease.image, webRelease, repository: target.repository, tableArn: regional(scope, 'dynamodb', 'table/' + scope.coordinationTable) }
}

export function initAttemptNames(plan, attempt) {
  const family = 'techlong-control-init-' + plan.id + '-' + attempt
  const prefix = 'control-init#' + plan.scope.account + '#' + plan.scope.region + '#' + plan.id + '#' + attempt + '#'
  return { family, executionRole: family + '-pull', taskRole: family + '-task', prefix,
    token: plan.id + '-run-' + attempt, owner: plan.id + '-' + attempt }
}

export function initPolicies(scope, live, parts, out) {
  const region = { 'aws:RequestedRegion': scope.region }
  const byKeys = values => ({ 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': values }, Null: { 'dynamodb:LeadingKeys': 'false' },
    StringEquals: region })
  return {
    execution: { Version: '2012-10-17', Statement: [
      statement('ecr:GetAuthorizationToken', '*', { StringEquals: region }),
      statement(['ecr:BatchCheckLayerAvailability', 'ecr:GetDownloadUrlForLayer', 'ecr:BatchGetImage'],
        regional(scope, 'ecr', 'repository/' + live.repository), { StringEquals: region }),
    ] },
    task: { Version: '2012-10-17', Statement: [
      statement('dynamodb:GetItem', live.tableArn, byKeys(parts)),
      statement('dynamodb:PutItem', live.tableArn, byKeys(Object.values(out))),
      ...live.pins.flatMap(pin => [
        statement('secretsmanager:GetSecretValue', pin.arn, { StringEquals: { ...region, 'secretsmanager:VersionId': pin.versionId } }),
        ...(pin.kmsKeyArn?.startsWith('arn:') ? [statement('kms:Decrypt', pin.kmsKeyArn, { StringEquals: { ...region,
          'kms:ViaService': 'secretsmanager.' + scope.region + '.amazonaws.com', 'kms:EncryptionContext:SecretARN': pin.arn } })] : []),
      ]),
    ] },
  }
}

export function initResources(request, plan, attempt, state, save, pause) {
  const { scope, live } = plan
  const names = initAttemptNames(plan, attempt)
  const tags = [{ Key: operationTag, Value: names.owner }, { Key: 'techlong:control-init-approval', Value: plan.approval }]
  const ecsTags = tags.map(({ Key: key, Value: value }) => ({ key, value }))
  const owned = rows => tags.every(({ Key, Value }) => tagValue(rows, Key) === Value)
  const tagSpec = ResourceType => [{ ResourceType, Tags: tags }]
  const ec2 = (action, input) => request('ec2', action, input)
  const iam = (action, input) => request('iam', action, input)
  const ecs = (action, input) => request('ecs', action, input)
  const stateMark = async (name, data) => { state[name] = data; await save() }
  const enter = async (name, data = {}) => {
    requireState(!state[name], 'CONTROL_INIT_CREATE_RESULT_UNCONFIRMED')
    await stateMark(name, { attempted: true, ...data })
  }
  async function create(name, effect) {
    try { return await effect() }
    catch (error) {
      if (rejectedAwsWrite(error)) await stateMark(name, { ...state[name], rejected: true })
      throw error
    }
  }
  const confirmAbsent = name => requireState(!state[name] || state[name].rejected || state[name].deleteRequested,
    'CONTROL_INIT_CREATE_RESULT_UNCONFIRMED')
  const trust = { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'ecs-tasks.amazonaws.com' },
    Action: 'sts:AssumeRole', Condition: { StringEquals: { 'aws:SourceAccount': scope.account },
      ArnLike: { 'aws:SourceArn': regional(scope, 'ecs', '*') } } }] }
  const readDoc = d => typeof d === 'string' ? JSON.parse(decodeURIComponent(d)) : d

  async function group() {
    const rows = await page(request, 'ec2', 'describe-security-groups', { Filters: [ir('group-name', names.family), ir('vpc-id', live.vpc)] }, 'SecurityGroups')
    requireState(rows.length <= 1, 'CONTROL_INIT_GROUP_CONFLICT')
    const g = rows[0]
    if (g) requireState(state.group && g.GroupName === names.family && g.VpcId === live.vpc && g.OwnerId === scope.account &&
      owned(g.Tags) && (!state.group.id || state.group.id === g.GroupId), 'CONTROL_INIT_GROUP_OWNERSHIP')
    return g
  }
  const rules = GroupId => page(request, 'ec2', 'describe-security-group-rules', { Filters: [ir('group-id', GroupId)] }, 'SecurityGroupRules')
  const ingress = async GroupId => (await rules(live.rdsGroup)).filter(r => r.IsEgress === false && r.ReferencedGroupInfo?.GroupId === GroupId)
  const isDb = r => r.IpProtocol === 'tcp' && r.FromPort === 5432 && r.ToPort === 5432
  const isHttps = r => r.IpProtocol === 'tcp' && r.FromPort === 443 && r.ToPort === 443 && r.CidrIpv4 === '0.0.0.0/0'
  const isDefault = r => r.IpProtocol === '-1' && (r.CidrIpv4 === '0.0.0.0/0' || r.CidrIpv6 === '::/0')
  const sourceRanges = live.neonIpv4 ?? []
  const isSource = r => isDb(r) && sourceRanges.includes(r.CidrIpv4) && !r.ReferencedGroupInfo

  async function prepareGroup() {
    let g = await group()
    if (!g) {
      await enter('group')
      const result = await create('group', () => ec2('create-security-group', { GroupName: names.family, Description: 'One time platform control initialization',
        VpcId: live.vpc, TagSpecifications: tagSpec('security-group') }))
      requireState(/^sg-[a-f0-9]+$/.test(result.GroupId), 'CONTROL_INIT_GROUP_ACK')
      await stateMark('group', { id: result.GroupId })
      g = await waitUntil(group, 10, 'CONTROL_INIT_GROUP_UNCONFIRMED')
    }
    requireState(g, 'CONTROL_INIT_GROUP_UNCONFIRMED')
    const GroupId = g.GroupId
    let entries = await rules(GroupId)
    const db = r => isDb(r) && r.ReferencedGroupInfo?.GroupId === live.rdsGroup
    requireState(entries.every(r => r.IsEgress && (isDefault(r) || (isHttps(r) || db(r) || isSource(r)) && owned(r.Tags))),
      'CONTROL_INIT_UNREVIEWED_GROUP_RULE')
    const defaults = entries.filter(isDefault)
    if (defaults.length) await ec2('revoke-security-group-egress', { GroupId, SecurityGroupRuleIds: defaults.map(r => r.SecurityGroupRuleId) })
    const make = (port, destination) => ({ IpProtocol: 'tcp', FromPort: port, ToPort: port, ...destination })
    entries = (await rules(GroupId)).filter(r => r.IsEgress)
    const add = [...(!entries.some(isHttps) ? [make(443, { IpRanges: [{ CidrIp: '0.0.0.0/0' }] })] : []),
      ...(!entries.some(db) ? [make(5432, { UserIdGroupPairs: [{ GroupId: live.rdsGroup, UserId: scope.account }] })] : []),
      ...sourceRanges.filter(cidr => !entries.some(r => isSource(r) && r.CidrIpv4 === cidr)).map(CidrIp => make(5432, { IpRanges: [{ CidrIp }] }))]
    if (add.length) await ec2('authorize-security-group-egress', { GroupId, IpPermissions: add, TagSpecifications: tagSpec('security-group-rule') })
    entries = await rules(GroupId)
    requireState(entries.length === 2 + sourceRanges.length && entries.every(r => r.IsEgress && owned(r.Tags)) && entries.some(isHttps) &&
      entries.some(db) && sourceRanges.every(cidr => entries.some(r => isSource(r) && r.CidrIpv4 === cidr)),
      'CONTROL_INIT_EGRESS_READBACK')
    const prior = await ingress(GroupId)
    requireState(prior.length <= 1 && prior.every(r => isDb(r) && owned(r.Tags)), 'CONTROL_INIT_INGRESS_CONFLICT')
    if (!prior.length) await ec2('authorize-security-group-ingress', { GroupId: live.rdsGroup,
      IpPermissions: [make(5432, { UserIdGroupPairs: [{ GroupId, UserId: scope.account }] })], TagSpecifications: tagSpec('security-group-rule') })
    const actual = await ingress(GroupId)
    requireState(actual.length === 1 && isDb(actual[0]) && owned(actual[0].Tags), 'CONTROL_INIT_INGRESS_READBACK')
    return GroupId
  }

  async function getRole(RoleName) {
    const response = await iam('get-role', { RoleName }).catch(error => {
      if (absent(error, 'NoSuchEntity', 'NoSuchEntityException')) return null
      throw error
    })
    const role = response?.Role
    if (role) requireState(state[RoleName] && role.Arn === 'arn:aws:iam::' + scope.account + ':role/' + RoleName &&
      role.RoleName === RoleName && owned(role.Tags) && (!state[RoleName].roleId || role.RoleId === state[RoleName].roleId), 'CONTROL_INIT_ROLE_OWNERSHIP')
    return role
  }
  async function policies(RoleName) {
    const [inline, attached] = await Promise.all([iam('list-role-policies', { RoleName }), iam('list-attached-role-policies', { RoleName })])
    requireState(!inline.IsTruncated && !attached.IsTruncated && Array.isArray(inline.PolicyNames) && Array.isArray(attached.AttachedPolicies) &&
      inline.PolicyNames.every(name => name === policyName) && attached.AttachedPolicies.length === 0, 'CONTROL_INIT_UNREVIEWED_ROLE_POLICY')
    return inline.PolicyNames
  }
  async function ensureRole(RoleName, policy) {
    let role = await getRole(RoleName)
    if (!role) {
      await enter(RoleName)
      const ack = await create(RoleName, () => iam('create-role', { RoleName, AssumeRolePolicyDocument: JSON.stringify(trust), Tags: tags, MaxSessionDuration: 3600 }))
      requireState(typeof ack.Role?.RoleId === 'string' && ack.Role.RoleId, 'CONTROL_INIT_ROLE_ACK')
      await stateMark(RoleName, { roleId: ack.Role?.RoleId })
      role = await waitUntil(() => getRole(RoleName), 10, 'CONTROL_INIT_ROLE_UNCONFIRMED')
    }
    requireState(role && !role.PermissionsBoundary && equal(readDoc(role.AssumeRolePolicyDocument), trust), 'CONTROL_INIT_ROLE_TRUST')
    if (!(await policies(RoleName)).length) await iam('put-role-policy', { RoleName, PolicyName: policyName, PolicyDocument: JSON.stringify(policy) })
    await waitUntil(async () => {
      const observed = await iam('get-role-policy', { RoleName, PolicyName: policyName }).catch(error => {
        if (absent(error, 'NoSuchEntity', 'NoSuchEntityException')) return null
        throw error
      })
      return observed && equal(readDoc(observed.PolicyDocument), policy)
    }, 10, 'CONTROL_INIT_ROLE_POLICY_READBACK')
    return role.Arn
  }

  const definitionPrefix = regional(scope, 'ecs', 'task-definition/' + names.family + ':')
  async function definitions() {
    const rows = (await Promise.all(['ACTIVE','INACTIVE','DELETE_IN_PROGRESS'].map(status =>
      page(request, 'ecs', 'list-task-definitions', { familyPrefix: names.family, status }, 'taskDefinitionArns', 'nextToken')))).flat()
    const ids = [...new Set(rows.filter(id => id.startsWith(definitionPrefix) && /^[1-9][0-9]*$/.test(id.slice(definitionPrefix.length))))]
    requireState(ids.length <= 1 && (!ids.length || state.definition), 'CONTROL_INIT_TASK_DEFINITION_CONFLICT')
    if (!ids.length) return null
    const { taskDefinition, tags: observed } = await ecs('describe-task-definition', { taskDefinition: ids[0], include: ['TAGS'] })
    requireState(taskDefinition?.taskDefinitionArn === ids[0] && owned(observed) &&
      (!state.definition.id || state.definition.id === ids[0]), 'CONTROL_INIT_TASK_DEFINITION_OWNERSHIP')
    return taskDefinition
  }
  async function ensureDefinition(descriptor, bootstrap, executionRoleArn, taskRoleArn) {
    const input = { family: names.family, executionRoleArn, taskRoleArn, networkMode: 'awsvpc', requiresCompatibilities: ['FARGATE'],
      cpu: '256', memory: '512', runtimePlatform: { operatingSystemFamily: 'LINUX', cpuArchitecture: 'X86_64' },
      containerDefinitions: [{ name: 'control-init', image: live.image, essential: true, user: '1000', stopTimeout: 30,
        entryPoint: ['node'], command: ['--input-type=module', '-e', bootstrap, '--', JSON.stringify(descriptor)] }], tags: ecsTags }
    let definition = await definitions()
    if (!definition) {
      await enter('definition')
      const ack = await create('definition', () => ecs('register-task-definition', input))
      requireState(ack.taskDefinition?.taskDefinitionArn?.startsWith(definitionPrefix), 'CONTROL_INIT_TASK_DEFINITION_ACK')
      await stateMark('definition', { id: ack.taskDefinition.taskDefinitionArn })
      definition = await waitUntil(definitions, 10, 'CONTROL_INIT_TASK_DEFINITION_UNCONFIRMED')
    }
    const c = definition?.containerDefinitions?.[0]
    requireState(definition?.status === 'ACTIVE' && definition.executionRoleArn === executionRoleArn &&
      definition.taskRoleArn === taskRoleArn && definition.cpu === input.cpu && definition.memory === input.memory &&
      definition.networkMode === 'awsvpc' && equal(definition.runtimePlatform, input.runtimePlatform) &&
      definition.containerDefinitions?.length === 1 && c?.image === live.image && c.name === 'control-init' && c.user === '1000' &&
      equal(c.entryPoint, input.containerDefinitions[0].entryPoint) && equal(c.command, input.containerDefinitions[0].command) &&
      !c.logConfiguration && !c.environment?.length && !c.secrets?.length && !c.portMappings?.length, 'CONTROL_INIT_TASK_DEFINITION_READBACK')
    return definition.taskDefinitionArn
  }
  async function locateTask() {
    if (!state.run) return null
    const listed = state.run.id ? [state.run.id] : [...new Set((await Promise.all(['RUNNING', 'STOPPED'].map(desiredStatus =>
      page(request, 'ecs', 'list-tasks', { cluster: live.cluster, family: names.family, desiredStatus }, 'taskArns', 'nextToken')))).flat())]
    requireState(listed.length <= 1, 'CONTROL_INIT_MULTIPLE_TASKS')
    if (!listed.length) return null
    const { tasks, failures } = await ecs('describe-tasks', { cluster: live.cluster, tasks: listed, include: ['TAGS'] })
    requireState(!failures?.length && tasks?.length === 1, 'CONTROL_INIT_TASK_READBACK')
    const t = tasks[0]
    requireState(t.taskArn === listed[0] && t.clusterArn === live.cluster && t.startedBy === names.family &&
      t.taskDefinitionArn === state.run.definition && t.launchType === 'FARGATE' && owned(t.tags), 'CONTROL_INIT_TASK_OWNERSHIP')
    if (!state.run.id) await stateMark('run', { ...state.run, id: t.taskArn })
    return t
  }
  async function launch(GroupId, definition) {
    await enter('run', { definition })
    const ack = await create('run', () => ecs('run-task', { cluster: live.cluster, taskDefinition: definition, launchType: 'FARGATE', platformVersion: '1.4.0',
      count: 1, clientToken: names.token, startedBy: names.family, enableExecuteCommand: false, tags: ecsTags,
      networkConfiguration: { awsvpcConfiguration: { subnets: live.subnets, securityGroups: [GroupId], assignPublicIp: 'ENABLED' } } }))
    if (ack.tasks?.length === 0 && ack.failures?.length) {
      await stateMark('run', { ...state.run, rejected: true })
      throw Error('CONTROL_INIT_TASK_REJECTED')
    }
    requireState(!ack.failures?.length && ack.tasks?.length === 1 && ack.tasks[0].taskArn?.startsWith(regional(scope, 'ecs', 'task/' + live.cluster.split('/').at(-1) + '/')),
      'CONTROL_INIT_TASK_ACK')
    await stateMark('run', { ...state.run, id: ack.tasks[0].taskArn })
  }
  async function waitUntil(check, attempts, code) {
    for (let i = 0; i < attempts; i++) {
      const result = await check()
      if (result) return result
      if (i < attempts - 1) await pause(3000)
    }
    throw Error(code)
  }
  async function revokeIngress() {
    const g = await group()
    if (!g) return
    const rows = await ingress(g.GroupId)
    requireState(rows.every(r => isDb(r) && owned(r.Tags)), 'CONTROL_INIT_INGRESS_CONFLICT')
    if (rows.length) await ec2('revoke-security-group-ingress', { GroupId: live.rdsGroup, SecurityGroupRuleIds: rows.map(r => r.SecurityGroupRuleId) })
    requireState(!(await ingress(g.GroupId)).length, 'CONTROL_INIT_INGRESS_RELEASE_PENDING')
  }
  async function stop() {
    if (!state.run || state.run.rejected || state.taskStopped) return
    let task = await waitUntil(locateTask, 12, 'CONTROL_INIT_TASK_SUBMISSION_UNRESOLVED')
    if (task.lastStatus !== 'STOPPED') {
      await ecs('stop-task', { cluster: live.cluster, task: task.taskArn, reason: 'Control database initialization cleanup' })
      task = await waitUntil(async () => {
        const observed = await locateTask()
        return observed?.lastStatus === 'STOPPED' ? observed : null
      }, 40, 'CONTROL_INIT_TASK_STOP_PENDING')
    }
    state.exitCode = task.containers?.find(c => c.name === 'control-init')?.exitCode ?? null
    await stateMark('taskStopped', task.taskArn)
  }
  async function deleteGroup() {
    const g = await group()
    if (!g) return confirmAbsent('group')
    const GroupId = g.GroupId
    await waitUntil(async () => !(await page(request, 'ec2', 'describe-network-interfaces',
      { Filters: [ir('group-id', GroupId), ir('vpc-id', live.vpc)] }, 'NetworkInterfaces')).length, 40, 'CONTROL_INIT_MANAGED_ENI_RELEASE_PENDING')
    await stateMark('group', { ...state.group, id: GroupId, deleteRequested: true })
    await ec2('delete-security-group', { GroupId })
    requireState(!await group(), 'CONTROL_INIT_GROUP_RELEASE_PENDING')
  }
  async function deleteDefinition() {
    let d = await definitions()
    if (!d) return confirmAbsent('definition')
    const id = d.taskDefinitionArn
    if (d.status === 'ACTIVE') {
      requireState(!state.definition?.deleteRequested, 'CONTROL_INIT_TASK_DEFINITION_DELETION_UNCONFIRMED')
      await ecs('deregister-task-definition', { taskDefinition: id })
      d = await definitions()
    }
    if (d?.status === 'INACTIVE') {
      await stateMark('definition', { ...state.definition, id, deleteRequested: true })
      const result = await ecs('delete-task-definitions', { taskDefinitions: [id] })
      requireState(!result.failures?.length, 'CONTROL_INIT_TASK_DEFINITION_DELETE_REJECTED')
    }
    const observed = await waitUntil(async () => {
      try { return { pending: await readDefinitionDeletion() } }
      catch (error) {
        if (error.message !== 'CONTROL_INIT_TASK_DEFINITION_DELETION_UNCONFIRMED') throw error
        return null
      }
    }, 10, 'CONTROL_INIT_TASK_DEFINITION_DELETION_UNCONFIRMED')
    return observed.pending
  }
  async function readDefinitionDeletion() {
    const definition = await definitions()
    if (!definition) { confirmAbsent('definition'); return null }
    requireState(state.definition?.deleteRequested === true && state.definition.id === definition.taskDefinitionArn &&
      definition.status === 'DELETE_IN_PROGRESS', 'CONTROL_INIT_TASK_DEFINITION_DELETION_UNCONFIRMED')
    return { arn: definition.taskDefinitionArn, status: definition.status }
  }
  async function deleteRoles() {
    for (const RoleName of [names.taskRole, names.executionRole]) {
      if (!await getRole(RoleName)) { confirmAbsent(RoleName); continue }
      if ((await policies(RoleName)).length) await iam('delete-role-policy', { RoleName, PolicyName: policyName })
      await stateMark(RoleName, { ...state[RoleName], deleteRequested: true })
      await iam('delete-role', { RoleName })
      requireState(!await getRole(RoleName), 'CONTROL_INIT_ROLE_RELEASE_PENDING')
    }
  }
  return { names, ensureRole, ensureDefinition, prepareGroup, locateTask, launch, waitUntil,
    revokeIngress, stop, deleteGroup, deleteDefinition, readDefinitionDeletion, deleteRoles }
}
