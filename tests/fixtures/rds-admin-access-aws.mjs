import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'

const path = process.env.RDS_ADMIN_AWS_FIXTURE
const providerError = Code => Object.assign(Error('synthetic AWS failure'), { code: 255, stderr: JSON.stringify({ Code }) })
const tag = (row, key) => row.Tags?.find(tag => tag.Key === key)?.Value
const value = (filter, actual) => filter.Values.includes(actual)

function findGroups(state, input) {
  const groups = Object.values(state.groups)
  if (input.GroupIds) return input.GroupIds.map(id => state.groups[id] ?? (() => { throw providerError('InvalidGroup.NotFound') })())
  const references = (group, outgoing, filter) => Object.values(state.rules).some(row => row.GroupId === group.GroupId &&
    row.IsEgress === outgoing && value(filter, row.ReferencedGroupInfo?.GroupId))
  return groups.filter(group => input.Filters.every(filter => {
    switch (filter.Name) {
      case 'vpc-id': return value(filter, group.VpcId)
      case 'group-name': return value(filter, group.GroupName)
      case 'ip-permission.group-id': return references(group, false, filter)
      case 'egress.ip-permission.group-id': return references(group, true, filter)
      default: assert.fail(filter.Name)
    }
  }))
}

function newRule(state, group, outgoing, fields) {
  const id = 'sgr-' + (++state.sequence).toString(16).padStart(17, '0')
  return state.rules[id] = { SecurityGroupRuleId: id, GroupId: group, GroupOwnerId: state.account, IsEgress: outgoing, ...fields }
}

function groupPermissions(state, group, outgoing) {
  return Object.values(state.rules).filter(row => row.GroupId === group.GroupId && row.IsEgress === outgoing)
    .map(row => state.aggregatePermissions?.[row.SecurityGroupRuleId] ?? ({
      IpProtocol: row.IpProtocol, FromPort: row.FromPort, ToPort: row.ToPort,
      IpRanges: row.CidrIpv4 ? [{ CidrIp: row.CidrIpv4 }] : [], Ipv6Ranges: row.CidrIpv6 ? [{ CidrIpv6: row.CidrIpv6 }] : [],
      UserIdGroupPairs: row.ReferencedGroupInfo ? [row.ReferencedGroupInfo] : [],
    }))
}

function call(state, operation, input, region, profile) {
  assert.equal(region, state.region)
  assert.equal(profile, state.profile)
  switch (operation) {
    case 'sts:get-caller-identity': return state.caller
    case 'cloudformation:describe-stacks':
      assert.equal(input.StackName, state.stack.StackId)
      return { Stacks: [state.stack] }
    case 'cloudformation:list-stack-resources':
      assert.equal(input.StackName, state.stack.StackId)
      return { StackResourceSummaries: state.resources }
    case 'rds:describe-db-instances':
      assert.equal(input.DBInstanceIdentifier, state.db.DBInstanceIdentifier)
      return { DBInstances: [state.db] }
    case 'secretsmanager:describe-secret':
      assert.equal(input.SecretId, state.db.MasterUserSecret.SecretArn)
      return { ARN: input.SecretId }
    case 'ec2:describe-vpcs':
      assert.deepEqual(input.VpcIds, [state.vpc.VpcId])
      return { Vpcs: [state.vpc] }
    case 'ec2:describe-subnets':
      return { Subnets: state.subnets.filter(row => input.SubnetIds.includes(row.SubnetId)) }
    case 'ec2:describe-security-groups':
      return { SecurityGroups: findGroups(state, input).map(group => ({ ...group, IpPermissions: groupPermissions(state, group, false),
        IpPermissionsEgress: groupPermissions(state, group, true) })) }
    case 'ec2:describe-security-group-rules':
      return { SecurityGroupRules: Object.values(state.rules).filter(row => input.Filters.every(filter => {
        if (filter.Name === 'group-id') return value(filter, row.GroupId)
        assert.ok(filter.Name.startsWith('tag:'))
        return value(filter, tag(row, filter.Name.slice(4)))
      })) }
    case 'ec2:describe-network-interfaces':
      assert.equal(input.Filters[0].Name, 'group-id')
      return { NetworkInterfaces: state.enis.filter(row => value(input.Filters[0], row.group)) }
    case 'ec2:create-security-group': {
      assert.equal(input.VpcId, state.vpc.VpcId)
      assert.equal(input.GroupName, 'Techlong-RDS-Admin')
      assert.ok(!Object.values(state.groups).some(row => row.GroupName === input.GroupName))
      const [{ ResourceType, Tags }] = input.TagSpecifications
      assert.equal(ResourceType, 'security-group')
      const id = 'sg-' + (++state.sequence).toString(16).padStart(17, '0')
      state.groups[id] = { GroupId: id, GroupName: input.GroupName, OwnerId: state.account, VpcId: input.VpcId, Tags }
      newRule(state, id, true, { IpProtocol: '-1', CidrIpv4: '0.0.0.0/0' })
      if (state.ipv6) newRule(state, id, true, { IpProtocol: '-1', CidrIpv6: '::/0' })
      return { GroupId: id }
    }
    case 'ec2:authorize-security-group-ingress':
    case 'ec2:authorize-security-group-egress': {
      const outgoing = operation.endsWith('egress')
      const group = state.groups[input.GroupId]
      const [{ IpProtocol, FromPort, ToPort, UserIdGroupPairs, ...other }] = input.IpPermissions
      assert.deepEqual([IpProtocol, FromPort, ToPort, other], ['tcp', 5432, 5432, {}])
      const [{ GroupId, UserId, Description }] = UserIdGroupPairs
      assert.equal(UserId, state.account)
      const admin = Object.values(state.groups).find(row => row.GroupName === 'Techlong-RDS-Admin').GroupId
      const rdsGroup = state.resources.find(row => row.LogicalResourceId === 'FirstOpenPostgresSecurityGroup').PhysicalResourceId
      assert.deepEqual([group.GroupId, GroupId], outgoing ? [admin, rdsGroup] : [rdsGroup, admin])
      assert.ok(!Object.values(state.rules).some(rule => rule.GroupId === admin && (rule.CidrIpv4 || rule.CidrIpv6)))
      assert.ok(!Object.values(state.rules).some(rule => rule.GroupId === group.GroupId && rule.IsEgress === outgoing &&
        rule.ReferencedGroupInfo?.GroupId === GroupId))
      const [{ ResourceType, Tags }] = input.TagSpecifications
      assert.equal(ResourceType, 'security-group-rule')
      return { SecurityGroupRules: [newRule(state, group.GroupId, outgoing, {
        IpProtocol, FromPort, ToPort, ReferencedGroupInfo: { GroupId, UserId }, Description, Tags,
      })] }
    }
    case 'ec2:revoke-security-group-ingress':
    case 'ec2:revoke-security-group-egress': {
      const outgoing = operation.endsWith('egress')
      const [id] = input.SecurityGroupRuleIds
      const rule = state.rules[id]
      assert.equal(input.SecurityGroupRuleIds.length, 1)
      assert.ok(rule && rule.GroupId === input.GroupId && rule.IsEgress === outgoing && !state.originalRuleIds.includes(id))
      delete state.rules[id]
      return {}
    }
    case 'ec2:delete-security-group': {
      const group = state.groups[input.GroupId]
      assert.equal(group.GroupName, 'Techlong-RDS-Admin')
      assert.ok(!state.enis.some(row => row.group === group.GroupId))
      assert.ok(!Object.values(state.rules).some(row => row.ReferencedGroupInfo?.GroupId === group.GroupId))
      for (const row of Object.values(state.rules).filter(row => row.GroupId === group.GroupId)) delete state.rules[row.SecurityGroupRuleId]
      delete state.groups[group.GroupId]
      return {}
    }
    default: assert.fail(`Unexpected AWS operation: ${operation}`)
  }
}

const fakeExecFile = () => assert.fail('Use the mocked promise transport')
fakeExecFile[promisify.custom] = async (file, args, options) => {
  assert.equal(file, 'aws')
  assert.equal(options.env.AWS_CLI_OUTPUT_ENCODING, 'UTF-8')
  assert.equal(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS, 'true')
  assert.equal(options.env.AWS_ACCESS_KEY_ID, undefined)
  const state = JSON.parse(readFileSync(path, 'utf8'))
  const option = flag => args[args.indexOf(flag) + 1]
  const operation = args.slice(0, 2).join(':')
  const input = JSON.parse(option('--cli-input-json'))
  state.calls.push({ operation, input })
  try {
    const fail = state.fail?.operation === operation ? state.fail : null
    if (fail) delete state.fail
    if (fail?.before) throw providerError(fail.code)
    const response = call(state, operation, input, option('--region'), option('--profile'))
    if (fail) throw providerError(fail.code)
    return { stdout: JSON.stringify(response), stderr: '' }
  } finally { writeFileSync(path, JSON.stringify(state)) }
}
childProcess.execFile = fakeExecFile
syncBuiltinESMExports()
