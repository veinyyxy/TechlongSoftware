import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const executable = fileURLToPath(new URL('../ops/rds-admin-access/prepare-rds-access.mjs', import.meta.url))
const mock = new URL('./fixtures/rds-admin-access-aws.mjs', import.meta.url).href
const json = value => JSON.stringify(value)
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const admin = state => Object.values(state.groups).find(row => row.GroupName === 'Techlong-RDS-Admin')
const mutations = state => state.calls.filter(row => !/:(describe|get|list)-/.test(row.operation)).map(row => row.operation)
const managedRules = state => Object.values(state.rules).filter(row => row.Tags?.length)
const outputJson = text => JSON.parse(text.split(/\r?\n\r?\n/)[0])

async function scene(t, second = false, account = second ? '222333444555' : '111222333444') {
  const directory = await mkdtemp(join(tmpdir(), 'rds-admin-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const stateFile = join(directory, 'mock-aws.json')
  const region = second ? 'eu-west-1' : 'ca-central-1'
  const profile = second ? 'second-offline' : 'first-offline'
  const environment = second ? 'second-environment' : 'first-environment'
  const stackName = environment + '-platform'
  const principalArn = second ? `arn:aws:iam::${account}:role/team/rds-operator` : `arn:aws:iam::${account}:user/offline-operator`
  const principalId = second ? 'AROA22222222222222222' : 'AIDA11111111111111111'
  const tag = [{ Key: 'Environment', Value: environment }]
  const token = second ? 'b' : 'a'
  const ids = {
    vpc: `vpc-${token.repeat(17)}`, rds: `sg-${token}0000000000000001`, web: `sg-${token}0000000000000002`,
    tenant: `sg-${token}0000000000000003`, alb: `sg-${token}0000000000000004`,
    subnetA: `subnet-${token}0000000000000011`, subnetB: `subnet-${token}0000000000000012`,
  }
  const stackId = `arn:aws:cloudformation:${region}:${account}:stack/${stackName}/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`
  const instance = `${environment}-db`
  const resourceId = `db-${token.toUpperCase().repeat(20)}`
  const host = `${instance}.fixture.${region}.rds.amazonaws.com`
  const database = 'techlong_control'
  const role = 'techlongadmin'
  const arn = `arn:aws:secretsmanager:${region}:${account}:secret:rds!db-offline-fixture-123abc`
  const caSha256 = token.repeat(64)
  const publicSubnets = ['a', 'b'].map((zone, index) => ({ availabilityZone: region + zone, cidrBlock: `10.50.${index}.0/26` }))
  const scope = { partition: 'aws', environment, stackName, region, account }
  const rds = { identifier: instance, resourceId, host, port: 5432, database, publiclyAccessible: false }
  const target = { schema: 'techlong/platform-deployment-target/v1', account, region, environment, principalArn, principalId,
    names: { platform: stackName }, network: { vpcId: ids.vpc, publicSubnets }, stackIds: { platform: stackId },
    rds: { identifier: instance, ca: { sha256: caSha256 } }, control: { host, database } }
  const receipt = { schema: 'techlong/platform-foundation-control/v1', scope, approval: token.repeat(64), stackIds: target.stackIds,
    master: { arn, role }, rds }
  const ready = { schema: 'techlong/platform-control-readiness/v1', scope, instance: rds, stackId, database }
  const materials = { 'target.json': target, 'deploy-control.json': { scope, target, controlPreparation: receipt },
    'control-readiness.json': ready, 'foundation-control.receipt.json': receipt }
  for (const [name, contents] of Object.entries(materials)) await writeFile(join(directory, name), json(contents))

  const group = (id, name) => ({ GroupId: id, GroupName: name, VpcId: ids.vpc, OwnerId: account })
  const businessRule = (index, group, outgoing, peer, port) => ({ SecurityGroupRuleId: `sgr-${token}${String(index).padStart(16, '0')}`,
    GroupId: group, IsEgress: outgoing, GroupOwnerId: account, IpProtocol: 'tcp', FromPort: port, ToPort: port,
    ReferencedGroupInfo: { GroupId: peer, UserId: account } })
  const rules = [businessRule(1, ids.rds, false, ids.web, 5432), businessRule(2, ids.rds, false, ids.tenant, 5432),
    businessRule(3, ids.web, true, ids.rds, 5432), businessRule(4, ids.tenant, false, ids.alb, 3000)]
  const outputs = { FirstOpenPostgresResourceId: resourceId, FirstOpenPostgresHost: host, FirstOpenSharedVpcId: ids.vpc,
    FirstOpenSharedTenantSecurityGroupId: ids.tenant, FirstOpenPlatformWebSecurityGroupId: ids.web, FirstOpenSharedAlbSecurityGroupId: ids.alb }
  const resource = (LogicalResourceId, ResourceType, PhysicalResourceId) => ({ LogicalResourceId, ResourceType, PhysicalResourceId,
    ResourceStatus: 'CREATE_COMPLETE' })
  const data = {
    account, region, profile, sequence: 100, ipv6: true, calls: [], enis: [],
    caller: { Account: account, Arn: second ? `arn:aws:sts::${account}:assumed-role/rds-operator/session-42` : principalArn,
      UserId: second ? `${principalId}:session-42` : principalId },
    stack: { StackId: stackId, StackName: stackName, StackStatus: 'CREATE_COMPLETE', Tags: tag,
      Outputs: Object.entries(outputs).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })) },
    resources: [resource('FirstOpenPostgresDatabase', 'AWS::RDS::DBInstance', instance),
      resource('FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup', ids.rds),
      resource('FirstOpenPlatformWebSecurityGroup', 'AWS::EC2::SecurityGroup', ids.web),
      resource('FirstOpenSharedTenantSecurityGroup', 'AWS::EC2::SecurityGroup', ids.tenant),
      resource('FirstOpenSharedAlbSecurityGroup', 'AWS::EC2::SecurityGroup', ids.alb),
      ...['A', 'B'].map(letter => resource('FirstOpenSharedApplicationSubnet' + letter, 'AWS::EC2::Subnet', ids['subnet' + letter]))],
    db: { DBInstanceIdentifier: instance, DBInstanceArn: `arn:aws:rds:${region}:${account}:db:${instance}`,
      DbiResourceId: resourceId, Engine: 'postgres', DBInstanceStatus: 'available', PubliclyAccessible: false, DBName: database,
      DBSubnetGroup: { VpcId: ids.vpc }, Endpoint: { Address: host, Port: 5432 }, MasterUsername: role,
      VpcSecurityGroups: [{ VpcSecurityGroupId: ids.rds, Status: 'active' }], MasterUserSecret: { SecretArn: arn, SecretStatus: 'active' } },
    vpc: { VpcId: ids.vpc, OwnerId: account, State: 'available' },
    subnets: publicSubnets.map((row, index) => ({ SubnetId: ids[index ? 'subnetB' : 'subnetA'], OwnerId: account,
      VpcId: ids.vpc, CidrBlock: row.cidrBlock, AvailabilityZone: row.availabilityZone, State: 'available', AvailableIpAddressCount: 30 })),
    groups: Object.fromEntries(Object.entries({ rds: ids.rds, web: ids.web, tenant: ids.tenant, alb: ids.alb })
      .map(([name, id]) => [id, group(id, name)])),
    rules: Object.fromEntries(rules.map(rule => [rule.SecurityGroupRuleId, rule])), originalRuleIds: rules.map(row => row.SecurityGroupRuleId),
  }
  const save = state => writeFile(stateFile, json(state))
  const state = () => read(stateFile)
  await save(data)
  const run = (flags = [], expected = 0) => {
    const result = spawnSync(process.execPath, ['--import', mock, executable, directory, '--profile', profile, ...flags], {
      env: { ...process.env, AWS_ACCESS_KEY_ID: 'fixture-must-be-stripped', RDS_ADMIN_AWS_FIXTURE: stateFile },
      encoding: 'utf8', timeout: 20000,
    })
    assert.equal(result.status, expected, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`)
    return { result: outputJson(expected ? result.stderr : result.stdout), stdout: result.stdout }
  }
  const ensureMaterialUnchanged = async () => {
    for (const [name, value] of Object.entries(materials)) assert.equal(await readFile(join(directory, name), 'utf8'), json(value))
  }
  return { directory, state, save, run, ids, data, ensureMaterialUnchanged }
}

// AWS responses from the stopped apply, with the original IDs and wire shapes.
const observedAggregateEgress = {
  IpProtocol: '-1', UserIdGroupPairs: [], IpRanges: [{ CidrIp: '0.0.0.0/0' }], Ipv6Ranges: [], PrefixListIds: [],
}
const observedDetailedEgress = {
  SecurityGroupRuleId: 'sgr-025fc47ca7ebc8cfa', GroupId: 'sg-06bd31234c4d3ae43', GroupOwnerId: '402010193138',
  IsEgress: true, IpProtocol: '-1', FromPort: -1, ToPort: -1, CidrIpv4: '0.0.0.0/0', Tags: [],
  SecurityGroupRuleArn: 'arn:aws:ec2:ca-central-1:402010193138:security-group-rule/sgr-025fc47ca7ebc8cfa',
}

async function stoppedAfterCreate(t, aggregate = observedAggregateEgress, detailed = observedDetailedEgress) {
  const io = await scene(t, false, observedDetailedEgress.GroupOwnerId)
  const preview = io.run().result
  assert.equal(preview.changes.createGroup, true)
  const state = await io.state()
  state.groups[detailed.GroupId] = { GroupName: 'Techlong-RDS-Admin', GroupId: detailed.GroupId, OwnerId: state.account,
    VpcId: state.vpc.VpcId, Tags: [
      { Key: 'techlong:rds-admin-tool', Value: 'cloudshell-rds-access-v1' },
      { Key: 'techlong:rds-admin-owner', Value: createHash('sha256').update(json(preview.scope)).digest('hex') },
      { Key: 'techlong:rds-admin-approval', Value: preview.approval },
    ] }
  state.rules[detailed.SecurityGroupRuleId] = detailed
  state.aggregatePermissions = { [detailed.SecurityGroupRuleId]: aggregate }
  await io.save(state)
  return { ...io, preview }
}

test('observed AWS port encoding resumes original apply with the existing security group and receipts', async t => {
  const io = await stoppedAfterCreate(t)
  const planDir = join(io.directory, '.rds-admin-access')
  const planPath = join(planDir, 'plan.json')
  const plan = await readFile(planPath, 'utf8')
  const prior = []
  for (const [number, attempted] of [[1, ['create-security-group']], [2, []]]) {
    const path = join(planDir, `stopped-${io.preview.approval}-fixture-${number}.json`)
    const body = json({ action: 'prepare', approval: io.preview.approval, scope: io.preview.scope, attempted,
      code: 'ADMIN_EGRESS_READBACK_CHANGED', detail: observedDetailedEgress.GroupId })
    await writeFile(path, body)
    prior.push([path, body])
  }
  const { result, stdout } = io.run(['--apply'])
  assert.equal(result.outcome, 'ADMIN_ACCESS_READY')
  assert.equal(result.group, observedDetailedEgress.GroupId)
  assert.equal(result.approval, io.preview.approval)
  assert.deepEqual(result.attempted, ['revoke-security-group-egress', 'authorize-security-group-egress', 'authorize-security-group-ingress'])
  const state = await io.state()
  assert.deepEqual(mutations(state), result.attempted.map(operation => 'ec2:' + operation))
  assert.deepEqual(state.calls.find(row => row.operation === 'ec2:revoke-security-group-egress').input,
    { GroupId: result.group, SecurityGroupRuleIds: [observedDetailedEgress.SecurityGroupRuleId] })
  assert.equal(state.rules[observedDetailedEgress.SecurityGroupRuleId], undefined)
  assert.deepEqual(managedRules(state).map(row => [row.GroupId, row.IsEgress, row.ReferencedGroupInfo.GroupId, row.FromPort, row.ToPort]), [
    [result.group, true, io.ids.rds, 5432, 5432], [io.ids.rds, false, result.group, 5432, 5432],
  ])
  assert.deepEqual(result.rules.map(row => row.id).sort(), managedRules(state).map(row => row.SecurityGroupRuleId).sort())
  for (const [id, rule] of Object.entries(io.data.rules)) assert.deepEqual(state.rules[id], rule)
  for (const [id, group] of Object.entries(io.data.groups)) assert.deepEqual(state.groups[id], group)
  for (const text of ['TCP_OK', 'Set-Clipboard', 'sslmode=verify-full']) assert.ok(stdout.includes(text))
  assert.deepEqual(io.run(['--apply']).result.attempted, [])
  assert.deepEqual(mutations(await io.state()), mutations(state))
  assert.equal(await readFile(planPath, 'utf8'), plan)
  for (const [path, body] of prior) assert.equal(await readFile(path, 'utf8'), body)
  await io.ensureMaterialUnchanged()
  t.diagnostic('ADMIN_ACCESS_READY on the original plan; create-security-group=0, revoke-default-egress=1, authorize-egress=1, authorize-ingress=1; repeat writes=0')
})

test('default all-protocol egress accepts matched and reversed port encodings for IPv4 and IPv6', async t => {
  const { FromPort, ToPort, CidrIpv4, ...omitted } = observedDetailedEgress
  const sentinel = { FromPort, ToPort }
  const cases = [
    ['IPv4 omitted on both', observedAggregateEgress, { ...omitted, CidrIpv4 }],
    ['IPv4 -1 on both', { ...observedAggregateEgress, ...sentinel }, observedDetailedEgress],
    ['IPv4 -1 in aggregate only', { ...observedAggregateEgress, ...sentinel }, { ...omitted, CidrIpv4 }],
    ['IPv6 omitted in aggregate and -1 in detailed', { ...observedAggregateEgress, IpRanges: [], Ipv6Ranges: [{ CidrIpv6: '::/0' }] },
      { ...omitted, ...sentinel, CidrIpv6: '::/0' }],
  ]
  for (const [name, aggregate, detailed] of cases) await t.test(name, async s => {
    const io = await stoppedAfterCreate(s, aggregate, detailed)
    const result = io.run(['--apply']).result
    assert.equal(result.outcome, 'ADMIN_ACCESS_READY')
    assert.equal(result.group, detailed.GroupId)
    assert.deepEqual(result.attempted, ['revoke-security-group-egress', 'authorize-security-group-egress', 'authorize-security-group-ingress'])
  })
})

test('egress cross-check preserves non-default port, protocol and peer distinctions', async t => {
  const detailed = { ...observedDetailedEgress, CidrIpv4: undefined, IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
    ReferencedGroupInfo: { GroupId: 'sg-aaaaaaaaaaaaaaaaa' } }
  const aggregate = { IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [detailed.ReferencedGroupInfo] }
  const cases = [
    ['TCP port', { ...aggregate, FromPort: 5433, ToPort: 5433 }, detailed],
    ['UDP port', { ...aggregate, IpProtocol: 'udp', FromPort: 53, ToPort: 53 }, { ...detailed, IpProtocol: 'udp', FromPort: 54, ToPort: 54 }],
    ['ICMP code', { ...aggregate, IpProtocol: 'icmp', FromPort: 8, ToPort: -1 }, { ...detailed, IpProtocol: 'icmp', FromPort: 8, ToPort: 0 }],
    ['target group', { ...aggregate, UserIdGroupPairs: [{ GroupId: 'sg-bbbbbbbbbbbbbbbbb' }] }, detailed],
    ['protocol', { ...aggregate, IpProtocol: 'udp' }, detailed],
    ['CIDR', { ...observedAggregateEgress, IpRanges: [{ CidrIp: '10.0.0.0/8' }] }, observedDetailedEgress],
    ['mixed all-protocol ports', observedAggregateEgress, { ...observedDetailedEgress, ToPort: undefined }],
  ]
  for (const [name, aggregateView, detailedView] of cases) await t.test(name, async s => {
    const io = await stoppedAfterCreate(s, aggregateView, detailedView)
    assert.equal(io.run(['--apply'], 1).result.code, 'ADMIN_EGRESS_READBACK_CHANGED')
    assert.deepEqual(mutations(await io.state()), [])
  })
})

test('non-default extra egress and ownership drift still block writes on original apply', async t => {
  for (const name of ['extra rule', 'non-default ports', 'rule description', 'rule tags', 'rule owner', 'group approval']) await t.test(name, async s => {
    const io = await stoppedAfterCreate(s)
    const state = await io.state()
    const rule = state.rules[observedDetailedEgress.SecurityGroupRuleId]
    let code = 'SECURITY_RULE_OUTSIDE_TOOL_SCOPE'
    switch (name) {
      case 'extra rule': {
        const id = 'sgr-eeeeeeeeeeeeeeeee'
        state.rules[id] = { ...rule, SecurityGroupRuleId: id, IpProtocol: 'tcp', FromPort: 443, ToPort: 443 }
        break
      }
      case 'non-default ports':
        Object.assign(rule, { FromPort: 0, ToPort: 0 })
        Object.assign(state.aggregatePermissions[rule.SecurityGroupRuleId], { FromPort: 0, ToPort: 0 })
        break
      case 'rule description': rule.Description = 'custom rule'; break
      case 'rule tags': rule.Tags = [{ Key: 'owner', Value: 'external' }]; break
      case 'rule owner': rule.GroupOwnerId = '111222333444'; code = 'SECURITY_RULE_IDENTITY_MISMATCH'; break
      case 'group approval':
        admin(state).Tags.find(row => row.Key === 'techlong:rds-admin-approval').Value = 'b'.repeat(64)
        code = 'ADMIN_GROUP_CHANGED_REPREVIEW_REQUIRED'
        break
    }
    await io.save(state)
    assert.equal(io.run(['--apply'], 1).result.code, code)
    assert.deepEqual(mutations(await io.state()), [])
  })
})

test('formal CLI previews first creation, restricts both rules and emits copyable verified TLS commands', async t => {
  const io = await scene(t)
  const preview = io.run().result
  assert.equal(preview.outcome, 'ACCESS_PREVIEW')
  assert.equal(preview.live.subnet, io.ids.subnetA)
  assert.equal(preview.changes.createGroup, true)
  assert.deepEqual(mutations(await io.state()), [])
  const { result, stdout } = io.run(['--apply'])
  const state = await io.state()
  assert.equal(result.outcome, 'ADMIN_ACCESS_READY')
  assert.equal(result.approval, preview.approval)
  assert.equal(result.group, admin(state).GroupId)
  assert.deepEqual(mutations(state), ['ec2:create-security-group', 'ec2:revoke-security-group-egress', 'ec2:revoke-security-group-egress',
    'ec2:authorize-security-group-egress', 'ec2:authorize-security-group-ingress'])
  assert.ok(!Object.values(state.rules).some(row => row.CidrIpv4 || row.CidrIpv6))
  assert.deepEqual(managedRules(state).map(row => [row.GroupId, row.IsEgress, row.ReferencedGroupInfo.GroupId, row.ToPort]), [
    [result.group, true, io.ids.rds, 5432], [io.ids.rds, false, result.group, 5432],
  ])
  for (const [id, rule] of Object.entries(io.data.rules)) assert.deepEqual(state.rules[id], rule)
  for (const text of ['TCP_OK', 'Set-Clipboard', 'sslmode=verify-full', 'sha256sum -c - && RDS_CA_FILE=', '\\conninfo',
    'BEGIN READ ONLY', io.data.db.MasterUserSecret.SecretArn]) assert.ok(stdout.includes(text), text)
  assert.ok(!state.calls.some(row => row.operation === 'secretsmanager:get-secret-value'))
  assert.deepEqual(io.run(['--apply']).result.attempted, [])
  assert.equal(io.run().result.changes.createGroup, false)
  assert.deepEqual(io.run(['--apply']).result.attempted, [])
  assert.deepEqual(mutations(await io.state()), mutations(state))
  await io.ensureMaterialUnchanged()
})

test('a lost group-creation response and partial ingress failure resume the original plan', async t => {
  const io = await scene(t)
  const planned = io.run().result
  const state = await io.state()
  state.fail = { operation: 'ec2:create-security-group', code: 'RequestTimeout', before: false }
  await io.save(state)
  assert.equal(io.run(['--apply']).result.group, admin(await io.state()).GroupId)
  assert.equal(mutations(await io.state()).filter(action => action === 'ec2:create-security-group').length, 1)

  const partial = await scene(t, true)
  const plan = partial.run().result
  const cloud = await partial.state()
  cloud.fail = { operation: 'ec2:authorize-security-group-ingress', code: 'UnauthorizedOperation', before: true }
  await partial.save(cloud)
  const blocked = partial.run(['--apply'], 1).result
  assert.equal(blocked.detail.providerCode, 'UnauthorizedOperation')
  assert.equal((await read(blocked.receipt)).approval, plan.approval)
  assert.deepEqual(managedRules(await partial.state()).map(row => row.IsEgress), [true])
  const recovered = partial.run(['--apply']).result
  assert.equal(recovered.approval, plan.approval)
  assert.deepEqual(recovered.attempted, ['authorize-security-group-ingress'])
  assert.equal(recovered.scope.region, cloud.region)
  assert.notEqual(planned.approval, plan.approval)
  await partial.ensureMaterialUnchanged()
})

test('identity, account, region, VPC, physical database and group ownership errors stop before writes', async t => {
  const cases = [
    ['wrong account', state => { state.caller.Account = '123456789012' }, 'AWS_IDENTITY_MISMATCH'],
    ['wrong principal', state => { state.caller.UserId = 'CHANGED' }, 'AWS_IDENTITY_MISMATCH'],
    ['wrong region', state => { state.db.DBInstanceArn = state.db.DBInstanceArn.replace(state.region, 'us-east-1') }, 'LIVE_RDS_BINDING_MISMATCH'],
    ['wrong VPC', state => { state.db.DBSubnetGroup.VpcId = 'vpc-eeeeeeeeeeeeeeeee' }, 'LIVE_RDS_BINDING_MISMATCH'],
    ['public RDS', state => { state.db.PubliclyAccessible = true }, 'LIVE_RDS_BINDING_MISMATCH'],
    ['wrong physical DB', state => { state.db.DbiResourceId = 'db-' + 'X'.repeat(20) }, 'LIVE_RDS_BINDING_MISMATCH'],
    ['wrong subnet', state => { state.subnets[0].OwnerId = '123456789012' }, 'APPLICATION_SUBNET_BINDING_MISMATCH'],
    ['wrong stack ownership', state => { state.stack.Tags[0].Value = 'other-env' }, 'PLATFORM_STACK_OWNERSHIP_MISMATCH'],
    ['RDS routed into Web group', (state, ids) => {
      state.resources.find(row => row.LogicalResourceId === 'FirstOpenPostgresSecurityGroup').PhysicalResourceId = ids.web
      state.db.VpcSecurityGroups[0].VpcSecurityGroupId = ids.web
    }, 'LIVE_RDS_BINDING_MISMATCH'],
    ['unknown same-name group', (state, ids) => {
      state.groups[ids.web].GroupName = 'Techlong-RDS-Admin'
    }, 'ADMIN_GROUP_OWNERSHIP_MISMATCH'],
  ]
  for (const [name, change, code] of cases) await t.test(name, async s => {
    const io = await scene(s)
    const state = await io.state()
    change(state, io.ids)
    await io.save(state)
    assert.equal(io.run([], 1).result.code, code)
    assert.deepEqual(mutations(await io.state()), [])
  })
})

test('apply rejects an unreviewed operation, modified plan, and changes in live resource binding', async t => {
  const io = await scene(t)
  assert.equal(io.run(['--apply'], 1).result.code, 'FILE_NOT_FOUND')
  io.run()
  assert.equal(io.run(['--remove', '--apply'], 1).result.code, 'PLAN_REVIEW_REQUIRED')
  const file = join(io.directory, '.rds-admin-access', 'plan.json')
  const plan = await read(file)
  await writeFile(file, json({ ...plan, approval: '1'.repeat(64) }))
  assert.equal(io.run(['--apply'], 1).result.code, 'PLAN_REVIEW_REQUIRED')
  await writeFile(file, json(plan))
  const state = await io.state()
  state.subnets[0].AvailableIpAddressCount = 0
  await io.save(state)
  assert.equal(io.run(['--apply'], 1).result.code, 'AWS_TARGET_CHANGED_REPREVIEW_REQUIRED')
  assert.deepEqual(mutations(await io.state()), [])
})

test('rebind removes only owned traffic to the old RDS group and requires a fresh preview', async t => {
  const io = await scene(t)
  io.run()
  const original = io.run(['--apply']).result
  const state = await io.state()
  const nextGroup = 'sg-fffffffffffffffff'
  state.groups[nextGroup] = { ...state.groups[io.ids.rds], GroupId: nextGroup, GroupName: 'replaced-rds' }
  state.resources.find(row => row.LogicalResourceId === 'FirstOpenPostgresSecurityGroup').PhysicalResourceId = nextGroup
  state.db.VpcSecurityGroups[0].VpcSecurityGroupId = nextGroup
  await io.save(state)
  assert.equal(io.run(['--apply'], 1).result.code, 'AWS_TARGET_CHANGED_REPREVIEW_REQUIRED')
  const rebind = io.run().result
  assert.equal(rebind.changes.createGroup, false)
  assert.equal(rebind.changes.revoke.length, 2)
  const after = io.run(['--apply']).result
  assert.equal(after.group, original.group)
  assert.deepEqual(after.attempted, ['revoke-security-group-ingress', 'revoke-security-group-egress',
    'authorize-security-group-egress', 'authorize-security-group-ingress'])
  const done = await io.state()
  for (const [id, rule] of Object.entries(io.data.rules)) assert.deepEqual(done.rules[id], rule)
  assert.deepEqual(managedRules(done).map(row => row.IsEgress ? row.ReferencedGroupInfo.GroupId : row.GroupId), [nextGroup, nextGroup])
})

test('unexpected admin ingress and an unmanaged RDS rule are rejected without deleting either', async t => {
  const io = await scene(t)
  io.run()
  const ready = io.run(['--apply']).result
  io.run()
  const state = await io.state()
  const before = mutations(state)
  const id = 'sgr-ddddddddddddddddd'
  state.rules[id] = { ...Object.values(io.data.rules)[0], SecurityGroupRuleId: id, GroupId: ready.group }
  await io.save(state)
  assert.equal(io.run(['--apply'], 1).result.code, 'ADMIN_GROUP_HAS_INGRESS')
  delete state.rules[id]
  const ingress = managedRules(state).find(row => !row.IsEgress)
  delete ingress.Tags
  await io.save(state)
  assert.equal(io.run(['--apply'], 1).result.code, 'UNMANAGED_RDS_RULE_REFERENCES_ADMIN_GROUP')
  assert.deepEqual(mutations(await io.state()), before)
})

test('standalone removal withdraws inbound, then waits for ENIs and external rules without detaching anything', async t => {
  const io = await scene(t)
  io.run()
  const ready = io.run(['--apply']).result
  let state = await io.state()
  state.enis.push({ NetworkInterfaceId: 'eni-aaaaaaaaaaaaaaaaa', group: ready.group })
  const external = 'sgr-eeeeeeeeeeeeeeeee'
  state.rules[external] = { ...Object.values(io.data.rules)[2], SecurityGroupRuleId: external,
    ReferencedGroupInfo: { GroupId: ready.group, UserId: state.account } }
  await io.save(state)
  const start = state.calls.length
  const preview = io.run(['--remove']).result
  assert.equal(preview.outcome, 'REMOVE_PREVIEW')
  assert.equal(preview.dependencies.interfaces.length, 1)
  const held = io.run(['--remove', '--apply'], 1).result
  assert.equal(held.code, 'ADMIN_GROUP_IN_USE')
  assert.deepEqual(held.detail.referencingGroups, [io.ids.web])
  state = await io.state()
  assert.ok(admin(state))
  assert.deepEqual(managedRules(state).map(row => row.IsEgress), [true])
  assert.ok(state.rules[external])
  state.enis = []
  delete state.rules[external]
  await io.save(state)
  const success = io.run(['--remove', '--apply']).result
  assert.equal(success.outcome, 'ADMIN_ACCESS_REMOVED')
  assert.equal(success.approval, preview.approval)
  assert.deepEqual(io.run(['--remove', '--apply']).result.attempted, [])
  state = await io.state()
  assert.equal(admin(state), undefined)
  assert.deepEqual(state.groups, io.data.groups)
  assert.deepEqual(state.rules, io.data.rules)
  assert.deepEqual(mutations({ calls: state.calls.slice(start) }), ['ec2:revoke-security-group-ingress', 'ec2:delete-security-group'])
  assert.ok(!state.calls.slice(start).some(row => /^(?:rds|cloudformation|secretsmanager):/.test(row.operation)))
  assert.ok(state.calls.slice(state.calls.findLastIndex(row => row.operation === 'ec2:delete-security-group') + 1)
    .some(row => row.operation === 'ec2:describe-security-groups'))
  await io.ensureMaterialUnchanged()
})
