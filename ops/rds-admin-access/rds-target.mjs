import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export function requireFact(condition, code, detail) {
  if (!condition) throw Object.assign(new Error(code), { detail })
}

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const same = (left, right) => digest(left) === digest(right)
export const sha256 = /^[a-f0-9]{64}$/
export const groupId = /^sg-[a-f0-9]{8,17}$/
const subnetId = /^subnet-[a-f0-9]{8,17}$/
const stackComplete = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE', 'IMPORT_COMPLETE'])

export async function readJson(path) {
  try { return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) }
  catch (error) {
    throw Object.assign(new Error(error.code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'FILE_UNREADABLE_OR_INVALID'), { detail: path })
  }
}

function scopeOf(value) {
  return [value?.account, value?.region, value?.environment, value?.stackName ?? value?.names?.platform]
}

function networkOf(target) {
  return [target?.network?.vpcId, target?.network?.publicSubnets?.map(row => [row.availabilityZone, row.cidrBlock])]
}

export async function loadTarget(directory, remove) {
  const load = name => readJson(join(directory, name))
  const target = await load('target.json')
  const [account, region, environment, stackName] = scopeOf(target)
  const partition = region?.startsWith('cn-') ? 'aws-cn' : region?.startsWith('us-gov-') ? 'aws-us-gov' : 'aws'
  const vpc = target?.network?.vpcId
  requireFact(target?.schema === 'techlong/platform-deployment-target/v1' && /^\d{12}$/.test(account) &&
    /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region) && /^[A-Za-z0-9_.-]{1,128}$/.test(environment) &&
    /^[A-Za-z][A-Za-z0-9-]{0,127}$/.test(stackName) && /^vpc-[a-f0-9]{8,17}$/.test(vpc), 'TARGET_SCOPE_INVALID')
  const iam = `arn:${partition}:iam::${account}:`
  requireFact(typeof target.principalArn === 'string' && target.principalArn.startsWith(iam) &&
    /^(user|role)\/[A-Za-z0-9+=,.@_/-]+$/.test(target.principalArn.slice(iam.length)) &&
    /^[A-Za-z0-9_-]+$/.test(target.principalId), 'TARGET_PRINCIPAL_INVALID')
  const scope = { account, region, partition, environment, stackName, vpc }
  const principal = { arn: target.principalArn, id: target.principalId }
  if (remove) return { scope, principal }

  const [config, ready, receipt] = await Promise.all([
    load('deploy-control.json'), load('control-readiness.json'), load('foundation-control.receipt.json'),
  ])
  const preparation = config?.controlPreparation
  requireFact(receipt?.schema === 'techlong/platform-foundation-control/v1' && preparation?.schema === receipt.schema &&
    ready?.schema === 'techlong/platform-control-readiness/v1' &&
    [config.target, config.scope, ready.scope, receipt.scope, preparation.scope].every(row => same(scopeOf(row), scopeOf(target))) &&
    [config.scope, receipt.scope, preparation.scope].every(row => row.partition === partition) &&
    same(networkOf(config.target), networkOf(target)), 'CONTROL_MATERIAL_SCOPE_MISMATCH')

  const stackId = target.stackIds?.platform
  const stackPrefix = `arn:${partition}:cloudformation:${region}:${account}:stack/${stackName}/`
  requireFact(typeof stackId === 'string' && stackId.startsWith(stackPrefix) && /^[0-9a-f-]{36}$/.test(stackId.slice(stackPrefix.length)) &&
    [config.target.stackIds?.platform, receipt.stackIds?.platform, preparation.stackIds?.platform, ready.stackId]
      .every(id => id === stackId), 'PLATFORM_STACK_ID_MISMATCH')
  const db = receipt.rds
  const instance = db?.identifier
  const host = db?.host
  const dnsSuffix = `.${region}.rds.amazonaws.com${partition === 'aws-cn' ? '.cn' : ''}`
  const binding = row => [row?.identifier, row?.resourceId, row?.host, row?.port]
  const role = receipt.master?.role
  const secretArn = receipt.master?.arn
  const secretPrefix = `arn:${partition}:secretsmanager:${region}:${account}:secret:`
  const caSha256 = target.rds?.ca?.sha256
  const subnetPlan = target.network.publicSubnets
  requireFact(typeof instance === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(instance) &&
    instance === target.rds.identifier && instance === config.target.rds?.identifier &&
    typeof host === 'string' && /^[a-z0-9.-]+$/.test(host) && host.startsWith(instance + '.') && host.endsWith(dnsSuffix) &&
    host === target.control?.host && host === config.target.control?.host && /^db-[A-Z0-9]{16,32}$/.test(db.resourceId) &&
    db.port === 5432 && db.publiclyAccessible === false && /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(db.database) &&
    [target.control.database, config.target.control?.database, ready.database, preparation.rds?.database].every(name => name === db.database) &&
    [ready.instance, preparation.rds].every(row => same(binding(row), binding(db))) &&
    /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(role) && typeof secretArn === 'string' && secretArn.startsWith(secretPrefix) &&
    /^[A-Za-z0-9/_+=.@!-]+$/.test(secretArn.slice(secretPrefix.length)) &&
    preparation.master?.role === role && preparation.master?.arn === secretArn &&
    sha256.test(receipt.approval) && preparation.approval === receipt.approval &&
    sha256.test(caSha256) && config.target.rds.ca?.sha256 === caSha256, 'CONTROL_DATABASE_BINDING_MISMATCH')
  requireFact(Array.isArray(subnetPlan) && subnetPlan.length === 2 && new Set(subnetPlan.map(row => row.availabilityZone)).size === 2 &&
    subnetPlan.every(row => typeof row.availabilityZone === 'string' && row.availabilityZone.startsWith(region) &&
      typeof row.cidrBlock === 'string'), 'APPLICATION_SUBNET_PLAN_INVALID')
  return { scope, principal, stackId, subnetPlan, rds: {
    instance, resourceId: db.resourceId, host, port: db.port, database: db.database, role, secretArn, caSha256,
  } }
}

export async function verifyIdentity(request, target) {
  const { scope: { account, partition }, principal } = target
  const caller = await request('sts', 'get-caller-identity')
  const stsRole = `arn:${partition}:sts::${account}:assumed-role/${principal.arn.split('/').at(-1)}/`
  const assumed = principal.arn.includes(':role/') && typeof caller.Arn === 'string' && caller.Arn.startsWith(stsRole) &&
    /^[A-Za-z0-9+=,.@_-]+$/.test(caller.Arn.slice(stsRole.length))
  requireFact(caller.Account === account && (caller.Arn === principal.arn || assumed) &&
    typeof caller.UserId === 'string' && caller.UserId.split(':')[0] === principal.id, 'AWS_IDENTITY_MISMATCH')
  return principal
}

export async function verifyVpc(request, { scope }) {
  const { vpc, account } = scope
  const { Vpcs } = await request('ec2', 'describe-vpcs', { VpcIds: [vpc] })
  requireFact(Vpcs?.length === 1 && Vpcs[0].OwnerId === account && Vpcs[0].VpcId === vpc && Vpcs[0].State === 'available',
    'VPC_BINDING_MISMATCH', vpc)
}

export async function verifyDatabase(request, target) {
  const { scope, stackId, rds } = target
  const [stacks, resources, instances, secret] = await Promise.all([
    request('cloudformation', 'describe-stacks', { StackName: stackId }),
    request('cloudformation', 'list-stack-resources', { StackName: stackId }),
    request('rds', 'describe-db-instances', { DBInstanceIdentifier: rds.instance }),
    request('secretsmanager', 'describe-secret', { SecretId: rds.secretArn }),
  ])
  const stack = stacks.Stacks?.[0]
  requireFact(stacks.Stacks?.length === 1 && stack?.StackId === stackId && stack.StackName === scope.stackName &&
    stackComplete.has(stack.StackStatus) && stack.Tags?.some(tag => tag.Key === 'Environment' && tag.Value === scope.environment),
    'PLATFORM_STACK_OWNERSHIP_MISMATCH', scope.stackName)
  const bind = (logicalId, type) => {
    const rows = resources.StackResourceSummaries?.filter(row => row.LogicalResourceId === logicalId)
    requireFact(rows?.length === 1 && rows[0].ResourceType === type && stackComplete.has(rows[0].ResourceStatus) &&
      typeof rows[0].PhysicalResourceId === 'string', 'STACK_RESOURCE_BINDING_MISMATCH', logicalId)
    return rows[0].PhysicalResourceId
  }
  const databaseGroup = bind('FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup')
  const protectedGroups = ['FirstOpenPlatformWebSecurityGroup', 'FirstOpenSharedAlbSecurityGroup', 'FirstOpenSharedTenantSecurityGroup']
    .map(id => resources.StackResourceSummaries?.find(row => row.LogicalResourceId === id)?.PhysicalResourceId)
  const outputs = Object.fromEntries((stack.Outputs ?? []).map(row => [row.OutputKey, row.OutputValue]))
  protectedGroups.push(outputs.FirstOpenSharedTenantSecurityGroupId, outputs.FirstOpenPlatformWebSecurityGroupId, outputs.FirstOpenSharedAlbSecurityGroupId)
  const db = instances.DBInstances?.[0]
  const attached = db?.VpcSecurityGroups?.map(row => row.VpcSecurityGroupId).sort()
  requireFact(instances.DBInstances?.length === 1 && db.DBInstanceIdentifier === rds.instance &&
    db.DBInstanceArn === `arn:${scope.partition}:rds:${scope.region}:${scope.account}:db:${rds.instance}` &&
    db.DbiResourceId === rds.resourceId && db.Engine === 'postgres' && db.DBInstanceStatus === 'available' &&
    db.PubliclyAccessible === false && db.DBSubnetGroup?.VpcId === scope.vpc && db.DBName === rds.database &&
    db.Endpoint?.Address === rds.host && db.Endpoint.Port === rds.port && db.MasterUsername === rds.role &&
    db.MasterUserSecret?.SecretArn === rds.secretArn && db.MasterUserSecret.SecretStatus === 'active' &&
    secret.ARN === rds.secretArn && !secret.DeletedDate &&
    groupId.test(databaseGroup) && !protectedGroups.includes(databaseGroup) && attached?.includes(databaseGroup) &&
    attached.every(id => groupId.test(id)) && db.VpcSecurityGroups.every(row => row.Status === 'active') &&
    new Set(attached).size === attached.length && bind('FirstOpenPostgresDatabase', 'AWS::RDS::DBInstance') === rds.instance &&
    outputs.FirstOpenPostgresResourceId === rds.resourceId && outputs.FirstOpenPostgresHost === rds.host &&
    outputs.FirstOpenSharedVpcId === scope.vpc, 'LIVE_RDS_BINDING_MISMATCH', rds.instance)
  const ids = ['A', 'B'].map(slot => bind(`FirstOpenSharedApplicationSubnet${slot}`, 'AWS::EC2::Subnet'))
  requireFact(ids.every(id => subnetId.test(id)) && ids[0] !== ids[1], 'APPLICATION_SUBNET_BINDING_MISMATCH')
  const [{ Subnets }, { SecurityGroups }] = await Promise.all([
    request('ec2', 'describe-subnets', { SubnetIds: ids }),
    request('ec2', 'describe-security-groups', { GroupIds: attached }),
  ])
  const subnets = ids.map(id => Subnets?.find(row => row.SubnetId === id))
  requireFact(Subnets?.length === ids.length && subnets.every(row => row?.VpcId === scope.vpc && row.OwnerId === scope.account &&
    row.State === 'available' && row.Ipv6Native !== true && target.subnetPlan.some(expected =>
      expected.cidrBlock === row.CidrBlock && expected.availabilityZone === row.AvailabilityZone)) &&
    new Set(subnets.map(row => row.AvailabilityZone)).size === 2, 'APPLICATION_SUBNET_BINDING_MISMATCH')
  const subnet = subnets.find(row => row.AvailableIpAddressCount > 0)?.SubnetId
  requireFact(subnet, 'NO_APPLICATION_SUBNET_CAPACITY')
  requireFact(SecurityGroups?.length === attached.length && attached.every(id => SecurityGroups.some(row => row.GroupId === id &&
    row.VpcId === scope.vpc && row.OwnerId === scope.account)), 'RDS_SECURITY_GROUP_SCOPE_MISMATCH')
  return { stackId, ...rds, group: databaseGroup, attachedGroups: attached, subnet, protectedGroups: [...new Set(protectedGroups.filter(Boolean))].sort() }
}
