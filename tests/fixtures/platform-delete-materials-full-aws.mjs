import assert from 'node:assert/strict'
import { createOfflineTransport as portable } from './platform-portable-aws.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { readPermanentTarget } from '../../ops/platform-hosting-deploy-v1/permanent-target.mjs'

const missing = providerCode => Object.assign(new Error(providerCode), { providerCode })

// Extend the common portable AWS model only for this deletion test. The
// deployment provider and the real preparation/configuration code stay intact.
export async function createOfflineTransport({ config, scope, operation }) {
  const path = process.env.TECHLONG_DELETE_MATERIALS_TEST_STATE
  const supplementPath = path + '.prepared.json'
  const model = async () => JSON.parse(await readFile(path, 'utf8')).environments[scope.stackName]
  const first = await model()
  const target = config.materials.target
  const normalized = readPermanentTarget(target)
  const receipt = config.materials.preparation
  const role = receipt.foundationResources.webExecutionRole
  const ca = receipt.resources.rdsCa
  const state = await readFile(supplementPath, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return { role: true, inline: true, boundary: true, ca: true, backup: first.dbPresent, eniReads: {}, calls: [], writes: [], polls: 0, databaseReads: 0 }
  })
  const save = () => writeFile(supplementPath, JSON.stringify(state))
  const transport = await portable({ config: { ...config, target }, scope, operation, stateFile: path })
  const tags = approval => [{ Key: 'techlong:foundation-owner', Value: receipt.owner }, { Key: 'techlong:foundation-prepare-approval', Value: approval }]
  const arn = (service, resource) => `arn:aws:${service}:${scope.region}:${scope.account}:${resource}`
  const backupArn = arn('rds', 'auto-backup:' + first.dbi)
  const eniId = { alb: 'eni-00000000000000001', rds: 'eni-00000000000000002', ecs: 'eni-00000000000000003', external: 'eni-00000000000000004' }
  const physical = first.physical
  const interfaces = Object.entries({ alb: ['FirstOpenSharedApplicationSubnetA', 'FirstOpenSharedAlbSecurityGroup', 'ELB app/' + normalized.names.alb + '/1111111111111111', 'load_balancer', 'amazon-elb'],
    rds: ['FirstOpenSharedRdsSubnetA', 'FirstOpenPostgresSecurityGroup', 'RDSNetworkInterface', 'interface', 'amazon-rds'],
    ecs: ['FirstOpenSharedApplicationSubnetA', 'FirstOpenPlatformWebSecurityGroup', 'arn:aws:ecs:synthetic-task', 'interface', 'amazon-ecs'],
    external: ['FirstOpenSharedApplicationSubnetA', 'FirstOpenPlatformWebSecurityGroup', 'unrelated external consumer', 'interface', 'external'] }).map(([kind, [subnet, group, Description, InterfaceType, RequesterId]]) => ({ kind,
    NetworkInterfaceId: eniId[kind], OwnerId: scope.account, VpcId: target.network.vpcId, SubnetId: physical[subnet],
    Groups: [{ GroupId: physical[group] }], Description, InterfaceType, RequesterId, RequesterManaged: kind !== 'external', Status: 'in-use' }))
  if (!state.initialInterfaces) state.initialInterfaces = first.stacks.platform?.status !== 'CREATE_FAILED' && first.stacks.platform?.template?.Resources ? ['alb', ...(first.dbPresent ? ['rds'] : []),
    ...(first.stacks.platform.template.Resources.Service ? ['ecs'] : [])] : []

  async function respond(service, action, input, region) {
    const active = await model()
    if (service === 'cloudformation' && action === 'describe-stack-events') {
      const stages = config.materials.stages.filter(row => input.StackName.includes(`/` + row.name + `/`))
      return { StackEvents: stages.map(stage => ({ StackId: input.StackName, PhysicalResourceId: input.StackName,
        ResourceType: 'AWS::CloudFormation::Stack', ClientRequestToken: stage.token, ResourceStatus: 'CREATE_IN_PROGRESS' })) }
    }
    if (service === 'cloudfront' && action === 'list-distributions') return { DistributionList: { IsTruncated: false, Items: [] } }
    if (service === 'ec2' && action === 'describe-regions') return { Regions: [{ RegionName: scope.region }] }
    if (service === 'ec2' && action === 'describe-network-interfaces') {
      if (active.interruptRelease && !active.dbPresent && input.NetworkInterfaceIds?.includes(eniId.rds)) throw missing('AccessDenied')
      const rows = interfaces.filter(row => (row.kind === 'external' ? active.externalEni : state.initialInterfaces.includes(row.kind)) &&
        (!input.NetworkInterfaceIds || input.NetworkInterfaceIds.includes(row.NetworkInterfaceId)) &&
        (input.Filters ?? []).every(filter => filter.Name === 'vpc-id' ? filter.Values.includes(row.VpcId) :
          filter.Name === 'group-id' && row.Groups.some(group => filter.Values.includes(group.GroupId))))
      const remaining = []
      for (const row of rows) {
        const running = row.kind === 'alb' ? Boolean(active.stacks.platform?.template.Resources.FirstOpenSharedAlb) :
          row.kind === 'rds' ? active.dbPresent : row.kind === 'ecs' ? Boolean(active.stacks.platform?.template.Resources.Service) && active.scaled !== 0 : true
        if (!running) state.eniReads[row.kind] = (state.eniReads[row.kind] ?? 0) + 1
        if (running) remaining.push(row)
        else if (state.eniReads[row.kind] <= (active.eniReleaseDelay ?? 3)) remaining.push({ ...row, Status: 'available', RequesterManaged: false,
          RequesterId: '', Description: '' })
      }
      if (input.NetworkInterfaceIds && !remaining.length) throw missing('InvalidNetworkInterfaceID.NotFound')
      return { NetworkInterfaces: remaining.map(({ kind, ...row }) => row) }
    }
    if (service === 'ec2' && ['delete-network-interface', 'detach-network-interface'].includes(action)) throw Error('PROVIDER_ENI_DIRECT_MUTATION')
    if (service === 'iam') {
      if (action === 'get-role') {
        assert.equal(input.RoleName, role.name)
        if (!state.role) throw missing('NoSuchEntity')
        return { Role: { Arn: role.arn, RoleId: role.roleId, Tags: tags(role.creationApproval), AssumeRolePolicyDocument: role.trust,
          PermissionsBoundary: { PermissionsBoundaryArn: role.boundary.arn } } }
      }
      if (action === 'get-policy') {
        assert.equal(input.PolicyArn, role.boundary.arn)
        if (!state.boundary) throw missing('NoSuchEntity')
        return { Policy: { Arn: role.boundary.arn, PolicyId: role.boundary.id } }
      }
      if (action === 'list-policy-tags') return { Tags: tags(role.boundary.creationApproval) }
      if (action === 'list-role-policies') return { PolicyNames: state.inline ? ['TechlongPlatformFoundation'] : [], IsTruncated: false }
      if (action === 'get-role-policy') return { RoleName: role.name, PolicyName: 'TechlongPlatformFoundation', PolicyDocument: role.currentPolicy }
      if (action === 'list-attached-role-policies') return { AttachedPolicies: [], IsTruncated: false }
      if (action === 'list-instance-profiles-for-role') return { InstanceProfiles: [], IsTruncated: false }
      if (action === 'list-entities-for-policy') return { PolicyRoles: state.role ? [{ RoleName: role.name, RoleId: role.roleId }] : [], PolicyGroups: [], PolicyUsers: [], IsTruncated: false }
      if (action === 'list-policy-versions') return { Versions: [{ VersionId: 'v1', IsDefaultVersion: true }], IsTruncated: false }
      if (action === 'get-policy-version') return { PolicyVersion: { VersionId: 'v1', IsDefaultVersion: true, Document: role.boundary.document } }
      if (action === 'delete-role-policy') { assert.ok(state.inline); state.inline = false; return {} }
      if (action === 'delete-role') { assert.ok(state.role && !state.inline); state.role = false; return {} }
      if (action === 'delete-policy') { assert.ok(state.boundary && !state.role); state.boundary = false; return {} }
    }
    if (service === 'secretsmanager' && input.SecretId === ca.id) {
      if (action === 'describe-secret') {
        if (!state.ca) throw missing('ResourceNotFoundException')
        return { ARN: ca.id, VersionIdsToStages: { [ca.versionId]: ['AWSCURRENT'] }, Tags: tags(ca.creationApproval) }
      }
      if (action === 'get-resource-policy') return {}
      if (action === 'delete-secret') {
        assert.ok(state.ca && !state.role)
        assert.equal(input.RecoveryWindowInDays, 7)
        // Model expiry of the provider's recovery window. The separate CA
        // test covers a pending Secret and preserves the original policy.
        state.ca = false
        return { ARN: ca.id }
      }
    }
    if (service === 'secretsmanager') {
      if (action === 'describe-secret' && input.SecretId === active.controlFoundation?.master?.ARN &&
        !active.dbPresent && !(state.pendingRdsReads > 0)) throw missing('ResourceNotFoundException')
      const stripe = Object.values(active.stripeSecrets ?? {}).find(secret => secret.ARN === input.SecretId)
      if (stripe) {
        if (action === 'get-resource-policy') return stripe.resourcePolicy ? { ResourcePolicy: stripe.resourcePolicy } : {}
        if ((state.expiredStripeRecovery ?? []).includes(stripe.ARN)) throw missing('ResourceNotFoundException')
        if (action === 'delete-secret') {
          assert.deepEqual(input, { SecretId: stripe.ARN, RecoveryWindowInDays: 7 })
          assert.ok(!stripe.resourcePolicy)
          // Model passage of the recovery window before the next readback.
          state.expiredStripeRecovery ??= []
          state.expiredStripeRecovery.push(stripe.ARN)
          return { ARN: stripe.ARN }
        }
      }
    }
    if (service === 'rds' && action === 'describe-db-instance-automated-backups') {
      return { DBInstanceAutomatedBackups: state.backup ? [{ DBInstanceAutomatedBackupsArn: backupArn,
        DbiResourceId: first.dbi, DBInstanceIdentifier: target.rds.identifier, Status: 'active' }] : [] }
    }
    if (service === 'rds' && action === 'describe-db-instances' && state.pendingRdsReads > 0 && !active.dbPresent) {
      state.pendingRdsReads--
      return { DBInstances: [{ ...state.deletingDb, DBInstanceStatus: state.pendingRdsReads === 1 ? 'available' : 'deleting' }] }
    }
    if (service === 'rds' && action === 'describe-db-instances' && !input.DBInstanceIdentifier && !active.dbPresent) return { DBInstances: [] }
    const response = await transport.request(service, action,
      service === 'rds' && action === 'describe-db-instances' && !input.DBInstanceIdentifier ? { ...input, DBInstanceIdentifier: target.rds.identifier } : input, region)
    if (active.stacks.platform?.status === 'CREATE_FAILED') {
      // This partial-creation scenario has only the actual ECS cluster. The
      // provider's template still declares the other uncreated resources.
      if (service === 'ec2' && action === 'describe-subnets') return { Subnets: [] }
      if (service === 'ec2' && action === 'describe-security-groups') return { SecurityGroups: [] }
      if (service === 'ec2' && action === 'describe-route-tables') return { RouteTables: response.RouteTables.filter(row => row.Associations?.some(association => association.Main)) }
      if (service === 'ec2' && action === 'describe-vpc-endpoints') return { VpcEndpoints: [] }
      if (service === 'rds' && action === 'describe-db-subnet-groups') return { DBSubnetGroups: [] }
      if (service === 'acm' && action === 'describe-certificate') return { Certificate: { ...response.Certificate, InUseBy: [] } }
    }
    if (service === 'rds' && action === 'delete-db-instance') {
      assert.equal(input.SkipFinalSnapshot, true)
      assert.equal(input.DeleteAutomatedBackups, true)
      assert.equal(active.protected, false)
      state.backup = false
      state.pendingRdsReads = 2
      state.deletingDb = { ...response.DBInstance, DBInstanceStatus: 'deleting' }
    }
    if (service === 'cloudformation' && ['describe-stacks', 'list-stack-resources'].includes(action)) {
      if (active.stacks.platform?.status === 'CREATE_FAILED' && [scope.stackName, active.stackIds.platform].includes(input.StackName)) {
        if (action === 'describe-stacks') return { Stacks: response.Stacks.map(row => ({ ...row, Outputs: [] })) }
        return { StackResourceSummaries: response.StackResourceSummaries.map(row => row.LogicalResourceId === 'Cluster' ? row :
          { ...row, PhysicalResourceId: undefined, ResourceStatus: 'CREATE_FAILED' }) }
      }
    }
    if (service === 'rds' && action === 'describe-db-instances') {
      return { ...response, DBInstances: response.DBInstances.map(db => ({ ...db, ...(active.dbStatus && { DBInstanceStatus: active.dbStatus }),
        ...(active.omitEndpoint && { Endpoint: undefined }),
        DBSubnetGroup: { ...db.DBSubnetGroup, Subnets: ['A','B'].map(letter => ({ SubnetIdentifier: physical[`FirstOpenSharedRdsSubnet${letter}`] })) } })) }
    }
    if (service === 'ecs' && action === 'describe-tasks') return { ...response, tasks: response.tasks.map(task => ({ ...task, attachments: [
      ...task.attachments, { type: 'ElasticNetworkInterface', details: [{ name: 'networkInterfaceId', value: eniId.ecs }] }] })) }
    return response
  }

  let queue = Promise.resolve()
  const request = (service, action, input, region) => {
    const result = queue.then(async () => {
      const row = { operation: `${service}:${action}`, input }
      state.calls.push(row)
      if (!/^(get|list|describe|head)-/.test(action)) state.writes.push(row)
      try { return await respond(service, action, input, region) }
      finally { await save() }
    })
    queue = result.catch(() => {})
    return result
  }
  return { ...transport, request, sleep: async () => { state.polls++; await save() },
    readDatabase: async () => { state.databaseReads++; await save(); throw Error('DATABASE_CONNECTION_FORBIDDEN') } }
}
