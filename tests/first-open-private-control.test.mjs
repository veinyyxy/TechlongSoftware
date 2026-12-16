import { EventEmitter } from 'node:events'
import { X509Certificate } from 'node:crypto'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstOpenControlAudience } from '../lib/deployments/execution/control-jwt.ts'
import { createFirstOpenPrivateTarget } from '../ops/platform-hosting-v1/first-open-private-target.ts'
import { createFirstOpenDirectControlTransport } from '../ops/platform-hosting-v1/first-open-direct-control-transport.ts'
import { createFirstOpenEc2PrivateReader, parseFirstOpenEniResponse, parseFirstOpenSecurityGroupsResponse } from '../ops/platform-hosting-v1/first-open-ec2-eni.ts'
import { generateTenantManagementTls, inspectTenantManagementTls } from '../ops/platform-hosting-v1/tenant-management-tls.cjs'
import { assertPrivateControlSecurityGroups } from '../ops/platform-hosting-v1/first-open-rds-cell.ts'

const id = '00000000-0000-4000-8000-000000000000'
const privateFixture = ({ region = 'ca-central-1', account = '402010193138', hostname = 'tenant.example.net' } = {}) => {
  const ecs = `arn:aws:ecs:${region}:${account}:`
  const binding = { account, region, hostname, clusterArn: ecs + 'cluster/tenants', vpcId: 'vpc-12345678',
    subnetIds: ['subnet-12345678', 'subnet-abcdef01'], securityGroupId: 'sg-12345678', stackName: 'tenant-example',
    instanceId: 'inst_demo', workspaceId: 'wsp_demo', productId: 'prod_demo', cellKey: 'cell-demo', ownerDeploymentId: 'dep_demo',
    operationMarker: `tl_epoch_${'b'.repeat(24)}_g1_e1`, operationHash: 'c'.repeat(64), executionId: 'exec_' + 'd'.repeat(32),
    image: `${account}.dkr.ecr.${region}.amazonaws.com/example/backend@sha256:${'e'.repeat(64)}`,
    applicationSecret: { arn: `arn:aws:secretsmanager:${region}:${account}:secret:tenant/runtime-abcd01`, versionId: id },
    executionRoleArn: `arn:aws:iam::${account}:role/example-exec`,
  }
  const tags = { AppInstanceId: binding.instanceId, WorkspaceId: binding.workspaceId, ProductId: binding.productId, CellId: binding.cellKey,
    DeploymentId: binding.ownerDeploymentId, ManagedBy: 'techlong-provisioner', ExternalOperationIntent: 'provision',
    ExternalOperationMarker: binding.operationMarker, ExternalOperationHash: binding.operationHash }
  const scopedStackId = `arn:aws:cloudformation:${region}:${account}:stack/${binding.stackName}/${id}`
  const serviceArn = ecs + 'service/tenants/tenant-example'
  const definition = revision => `${ecs}task-definition/example:${revision}`
  let revision = 1
  let addresses = ['10.91.1.2', '10.91.1.3']
  const overrides = {}
  const calls = []
  const active = []
  const taskRows = () => addresses.map((address, index) => ({ address, taskArn: `${ecs}task/tenants/${(index + revision).toString(16).repeat(32)}`,
    eniId: `eni-${(index + revision).toString(16).repeat(8)}`, subnet: binding.subnetIds[0] }))
  const appSecret = key => `${binding.applicationSecret.arn}:${key}::${binding.applicationSecret.versionId}`
  const data = {
    'cloudformation:describe-stacks': () => ({ Stacks: [{ StackId: scopedStackId, StackName: binding.stackName,
      StackStatus: 'CREATE_COMPLETE', Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) }] }),
    'cloudformation:list-stack-resources': () => ({ StackResourceSummaries: [
      ['TenantService', serviceArn, 'AWS::ECS::Service'], ['TenantTaskDefinition', definition(revision), 'AWS::ECS::TaskDefinition'],
    ].map(([LogicalResourceId, PhysicalResourceId, ResourceType]) => ({ LogicalResourceId, PhysicalResourceId, ResourceType,
      ResourceStatus: 'CREATE_COMPLETE' })) }),
    'ecs:describe-services': () => ({ services: [{ serviceArn, serviceName: 'tenant-example', clusterArn: binding.clusterArn,
      taskDefinition: definition(revision), status: 'ACTIVE', networkConfiguration: { awsvpcConfiguration: {
        subnets: binding.subnetIds, securityGroups: [binding.securityGroupId], assignPublicIp: 'ENABLED',
      } } }] }),
    'ecs:describe-task-definition': () => ({ taskDefinition: { taskDefinitionArn: definition(revision), networkMode: 'awsvpc', status: 'ACTIVE',
      executionRoleArn: binding.executionRoleArn,
      containerDefinitions: [{ name: 'speedfeast-backend', image: binding.image, portMappings: [{ containerPort: 9443, protocol: 'tcp' }],
        environment: Object.entries({ SAAS_INSTANCE_ID: binding.instanceId,
          SAAS_JWT_AUDIENCE: firstOpenControlAudience(binding.instanceId, binding.executionId),
          TECHLONG_SAAS_CONTROL_TLS_NAME: hostname, TECHLONG_SAAS_CONTROL_TLS_PORT: '9443' }).map(([name, value]) => ({ name, value })),
        secrets: Object.entries({ DATABASE_URL: 'database_url', HMAC_SECRET_KEY: 'hmac_secret_key',
          TECHLONG_SAAS_CONTROL_TLS_CERTIFICATE: 'management_tls_certificate',
          TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY: 'management_tls_private_key' }).map(([name, field]) => ({ name, valueFrom: appSecret(field) })),
      }],
    } }),
    'ecs:list-tasks': () => ({ taskArns: taskRows().map(row => row.taskArn) }),
    'ecs:describe-tasks': () => ({ tasks: taskRows().map(row => ({ taskArn: row.taskArn, clusterArn: binding.clusterArn,
      group: 'service:tenant-example', taskDefinitionArn: definition(revision), lastStatus: 'RUNNING', desiredStatus: 'RUNNING',
      attachments: [{ type: 'ElasticNetworkInterface', status: 'ATTACHED', details: Object.entries({
        networkInterfaceId: row.eniId, subnetId: row.subnet, privateIPv4Address: row.address }).map(([name, value]) => ({ name, value })) }],
    })) }),
    'ec2:describe-network-interfaces': () => ({ NetworkInterfaces: taskRows().map(row => ({ NetworkInterfaceId: row.eniId,
      OwnerId: account, VpcId: binding.vpcId, SubnetId: row.subnet, PrivateIpAddress: row.address, Status: 'in-use',
      Groups: [{ GroupId: binding.securityGroupId }], Attachment: { Status: 'attached' }, Association: { PublicIp: '203.0.113.18' },
    })) }),
  }
  const resolve = createFirstOpenPrivateTarget(binding, {
    assertActive: async () => { active.push(true) },
    async read(service, operation, input) {
      const key = `${service}:${operation}`
      assert.ok(Object.hasOwn(data, key), key)
      calls.push({ key, input })
      const result = data[key]()
      overrides[key]?.(result)
      return result
    },
  })
  return { binding, resolve, calls, active, overrides, replace(newRevision, newAddresses) { revision = newRevision; addresses = newAddresses } }
}

test('same resolver enumerates replicas, verifies exact ENIs, and discovers a replacement task on every request', async () => {
  const fixture = privateFixture({ region: 'eu-west-1', account: '123456789012', hostname: 'tenant.alpine.example.net' })
  const signal = new AbortController().signal
  assert.equal((await fixture.resolve(signal)).address, '10.91.1.2')
  assert.equal((await fixture.resolve(signal)).address, '10.91.1.3')
  fixture.replace(3, ['10.91.2.17'])
  assert.deepEqual(await fixture.resolve(signal), { address: '10.91.2.17',
    taskArn: 'arn:aws:ecs:eu-west-1:123456789012:task/tenants/' + '3'.repeat(32), eniId: 'eni-33333333' })
  assert.equal(fixture.active.length, 6)
  assert.deepEqual(fixture.calls.filter(call => call.key === 'ec2:describe-network-interfaces').at(-1).input, { NetworkInterfaceIds: ['eni-33333333'] })
  assert.ok(fixture.calls.filter(call => call.key === 'ecs:list-tasks').every(call => call.input.serviceName === 'tenant-example'))
})

test('unrelated tenant, Cell, task or service cannot provide a private management destination', async t => {
  const cases = [
    ['tenant', 'cloudformation:describe-stacks', row => { row.Stacks[0].Tags.find(tag => tag.Key === 'AppInstanceId').Value = 'inst_foreign' }, /STACK_IDENTITY/],
    ['Cell', 'cloudformation:describe-stacks', row => { row.Stacks[0].Tags.find(tag => tag.Key === 'CellId').Value = 'cell-foreign' }, /STACK_IDENTITY/],
    ['service', 'ecs:describe-services', row => { row.services[0].serviceArn += '-another' }, /SERVICE_BINDING/],
    ['old order definition', 'ecs:describe-task-definition', row => { row.taskDefinition.containerDefinitions[0].environment.find(x => x.name === 'SAAS_JWT_AUDIENCE').value += '-wrong-order' }, /TASK_DEFINITION/],
    ['foreign execution role', 'ecs:describe-task-definition', row => { row.taskDefinition.executionRoleArn += '-foreign' }, /TASK_DEFINITION/],
    ['TLS key version', 'ecs:describe-task-definition', row => {
      row.taskDefinition.containerDefinitions[0].secrets.find(x => x.name === 'TECHLONG_SAAS_CONTROL_TLS_PRIVATE_KEY').valueFrom += '-wrong'
    }, /TASK_SECRET_BINDING/],
    ['task', 'ecs:describe-tasks', row => { row.tasks[0].group = 'service:tenant-other' }, /TASK_SERVICE/],
    ['VPC', 'ec2:describe-network-interfaces', row => { row.NetworkInterfaces[0].VpcId = 'vpc-abcdef01' }, /ENI_OWNERSHIP/],
    ['ENI', 'ec2:describe-network-interfaces', row => { row.NetworkInterfaces[0].NetworkInterfaceId = 'eni-ffffffff' }, /ENI_INVENTORY/],
    ['account', 'ec2:describe-network-interfaces', row => { row.NetworkInterfaces[0].OwnerId = '999999999999' }, /ENI_OWNERSHIP/],
    ['security groups', 'ec2:describe-network-interfaces', row => { row.NetworkInterfaces[0].Groups.push({ GroupId: 'sg-abcdef01' }) }, /ENI_OWNERSHIP/],
    ['public IP', 'ecs:describe-tasks', row => { row.tasks[0].attachments[0].details.find(detail => detail.name === 'privateIPv4Address').value = '203.0.113.18' }, /TASK_ENI/],
  ]
  for (const [label, key, mutate, expected] of cases) {
    await t.test(label, async () => {
      const fixture = privateFixture()
      fixture.overrides[key] = mutate
      await assert.rejects(fixture.resolve(new AbortController().signal), expected)
      if (key === 'ecs:describe-task-definition') assert.equal(fixture.calls.some(call => call.key === 'ecs:list-tasks'), false)
    })
  }
})

test('rolling deployment skips an old revision while a current owned replica receives management traffic', async () => {
  const fixture = privateFixture()
  fixture.overrides['ecs:describe-tasks'] = row => { row.tasks[0].taskDefinitionArn = row.tasks[0].taskDefinitionArn.replace(':1', ':2') }
  fixture.overrides['ec2:describe-network-interfaces'] = row => { row.NetworkInterfaces.shift() }
  assert.equal((await fixture.resolve(new AbortController().signal)).address, '10.91.1.3')
})

test('EC2 signed Query response parser returns only exact private interface attributes', () => {
  const xml = `<?xml version="1.0"?><DescribeNetworkInterfacesResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
    <networkInterfaceSet><item><networkInterfaceId>eni-12345678</networkInterfaceId><ownerId>012345678901</ownerId>
    <vpcId>vpc-12345678</vpcId><subnetId>subnet-12345678</subnetId><status>in-use</status><privateIpAddress>10.0.0.4</privateIpAddress>
    <attachment><status>attached</status></attachment><association><publicIp>203.0.113.20</publicIp></association>
    <groupSet><item><groupId>sg-12345678</groupId></item></groupSet></item></networkInterfaceSet></DescribeNetworkInterfacesResponse>`
  assert.deepEqual(parseFirstOpenEniResponse(xml), { NetworkInterfaces: [{ NetworkInterfaceId: 'eni-12345678', OwnerId: '012345678901',
    VpcId: 'vpc-12345678', SubnetId: 'subnet-12345678', Status: 'in-use', PrivateIpAddress: '10.0.0.4',
    Attachment: { Status: 'attached' }, Groups: [{ GroupId: 'sg-12345678' }] }] })
  assert.throws(() => parseFirstOpenEniResponse('<!DOCTYPE document [<!ENTITY malicious SYSTEM "file:///dev/null">]>'), /EC2_PRIVATE_READBACK/)
})

test('EC2 group parser reports exact rule ports and grants', () => {
  const xml = `<DescribeSecurityGroupsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
    <securityGroupInfo><item><groupId>sg-12345678</groupId><vpcId>vpc-12345678</vpcId><ownerId>012345678901</ownerId>
    <ipPermissions><item><ipProtocol>tcp</ipProtocol><fromPort>9443</fromPort><toPort>9443</toPort><groups><item>
    <groupId>sg-abcdef01</groupId><userId>012345678901</userId></item></groups><prefixListIds/></item></ipPermissions>
    <ipPermissionsEgress><item><ipProtocol>-1</ipProtocol><ipv6Ranges><item><cidrIpv6>::/0</cidrIpv6></item></ipv6Ranges>
    </item></ipPermissionsEgress></item></securityGroupInfo></DescribeSecurityGroupsResponse>`
  const [group] = parseFirstOpenSecurityGroupsResponse(xml).SecurityGroups
  assert.equal(group.GroupId, 'sg-12345678')
  assert.equal(group.IpPermissions[0].FromPort, 9443)
  assert.equal(group.IpPermissions[0].UserIdGroupPairs[0].GroupId, 'sg-abcdef01')
  assert.deepEqual(group.IpPermissionsEgress[0].Ipv6Ranges, [{ CidrIpv6: '::/0' }])
})

test('EC2 reader signs only bounded exact interface IDs for the selected AWS region', async () => {
  const calls = []
  const outcome = '<DescribeNetworkInterfacesResponse><networkInterfaceSet/></DescribeNetworkInterfacesResponse>'
  const reader = createFirstOpenEc2PrivateReader({ accessKeyId: 'offline-key', secretAccessKey: 'synthetic' }, 'eu-west-1', 'official', {
    async handle(request) {
      assert.equal(request.hostname, 'ec2.eu-west-1.amazonaws.com')
      assert.equal(request.protocol, 'https:')
      assert.equal(request.port, 443)
      assert.match(request.headers.authorization, /eu-west-1\/ec2\/aws4_request/)
      calls.push(Object.fromEntries(new URLSearchParams(request.body)))
      return { response: { statusCode: 200, body: Readable.from([Buffer.from(outcome)]) } }
    },
  })
  const signal = new AbortController().signal
  await assert.rejects(reader('ec2', 'describe-network-interfaces', {}, signal), /EC2_PRIVATE_READBACK/)
  await assert.rejects(reader('ec2', 'describe-instances', { NetworkInterfaceIds: ['eni-12345678'] }, signal), /EC2_PRIVATE_READBACK/)
  await assert.rejects(reader('ec2', 'describe-network-interfaces', { NetworkInterfaceIds: ['eni-12345678'], Filters: [] }, signal), /EC2_PRIVATE_READBACK/)
  assert.deepEqual(await reader('ec2', 'describe-network-interfaces', { NetworkInterfaceIds: ['eni-12345678'] }, signal), { NetworkInterfaces: [] })
  assert.deepEqual(calls, [{ Action: 'DescribeNetworkInterfaces', Version: '2016-11-15', 'NetworkInterfaceId.1': 'eni-12345678' }])
})

test('direct HTTPS pins tenant server certificate and IP, refuses a public URL and never retries an ambiguous POST', async () => {
  const fixture = privateFixture()
  const { hostname } = fixture.binding
  const opensslPath = process.env.TEST_OPENSSL_EXECUTABLE
  const [approved, neighbor] = await Promise.all([generateTenantManagementTls(hostname, { opensslPath }), generateTenantManagementTls(hostname, { opensslPath })])
  const approvedCert = approved.management_tls_certificate
  const fingerprint = inspectTenantManagementTls(approved, hostname).managementTlsFingerprintSha256
  const peers = [new X509Certificate(approvedCert), new X509Certificate(neighbor.management_tls_certificate)]
  const signal = new AbortController().signal
  const counts = []
  let mode = 'ok'
  const options = { hostname, certificatePem: approvedCert, certificateFingerprintSha256: fingerprint, resolve: fixture.resolve }
  assert.throws(() => createFirstOpenDirectControlTransport({ ...options, certificateFingerprintSha256: '0'.repeat(64) }), /CERTIFICATE/)
  assert.throws(() => createFirstOpenDirectControlTransport({ ...options, hostname: 'wrong.example.net' }), /CERTIFICATE/)
  assert.throws(() => createFirstOpenDirectControlTransport({ ...options, now: () => Date.parse(peers[0].validTo) }), /CERTIFICATE/)
  const transport = createFirstOpenDirectControlTransport({ ...options,
    request(options, receive) {
      const cert = { subjectaltname: `DNS:${hostname}`, raw: peers[mode === 'wrong peer' ? 1 : 0].raw }
      counts.push(options)
      assert.equal(options.rejectUnauthorized, true)
      assert.equal(options.port, 9443)
      assert.equal(options.servername, hostname)
      assert.equal(options.ca, approvedCert)
      const outcome = options.checkServerIdentity(hostname, cert)
      const events = new EventEmitter()
      events.end = () => queueMicrotask(() => {
        if (outcome || mode === 'timeout') return events.emit('error', outcome ?? new Error('socket lost'))
        receive({ statusCode: 200, socket: { authorized: true, remoteAddress: options.hostname, getPeerCertificate: () => cert },
          async *[Symbol.asyncIterator]() { yield Buffer.from('{"ok":true}') }, destroy() {} })
      })
      return events
    },
  })
  const get = { method: 'GET', url: `https://${hostname}:9443/api/saas/control`, headers: { authorization: 'Bearer token' } }
  assert.deepEqual(await transport.send(get, { signal }), { status: 200, body: { ok: true } })
  mode = 'wrong peer'
  await assert.rejects(transport.send(get, { signal }), /TRANSPORT_UNCONFIRMED/)
  assert.deepEqual(counts.map(row => row.hostname), ['10.91.1.2', '10.91.1.3'])
  await assert.rejects(transport.send({ ...get, url: `https://${hostname}:8443/api/saas/control` }, { signal }), /ENDPOINT_SCOPE/)
  mode = 'timeout'
  await assert.rejects(transport.send({ ...get, method: 'POST', url: `https://${hostname}:9443/api/saas/provision`, body: '{}' }, { signal }),
    error => /TRANSPORT_UNCONFIRMED/.test(error.code) && error.retryable === false)
  assert.equal(counts.length, 3)
})
test('security readback restricts management to Web only and refuses extra or wildcard paths', () => {
  const input = { account: '123456789012', vpcId: 'vpc-12345678', albSecurityGroupId: 'sg-00000001',
    webSecurityGroupId: 'sg-00000002', tenantSecurityGroupId: 'sg-00000003' }
  const exact = (GroupId, port) => ({ IpProtocol: 'tcp', FromPort: port, ToPort: port,
    UserIdGroupPairs: [{ GroupId, UserId: input.account }] })
  const rows = [
    { GroupId: input.albSecurityGroupId, IpPermissions: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443 }] },
    { GroupId: input.webSecurityGroupId, IpPermissionsEgress: [exact(input.tenantSecurityGroupId, 9443)] },
    { GroupId: input.tenantSecurityGroupId, IpPermissions: [exact(input.albSecurityGroupId, 3000), exact(input.webSecurityGroupId, 9443)] },
  ].map(row => ({ ...row, OwnerId: input.account, VpcId: input.vpcId }))
  assert.doesNotThrow(() => assertPrivateControlSecurityGroups(rows, input))
  for (const change of [
    copy => copy[0].IpPermissions.push({ IpProtocol: 'tcp', FromPort: 8443, ToPort: 8443 }),
    copy => copy[1].IpPermissionsEgress.push({ IpProtocol: '-1' }),
    copy => copy[2].IpPermissions[1].UserIdGroupPairs.push({ GroupId: input.tenantSecurityGroupId }),
    copy => copy[2].IpPermissions[1].IpRanges = [{ CidrIp: '0.0.0.0/0' }],
  ]) {
    const changed = structuredClone(rows)
    change(changed)
    assert.throws(() => assertPrivateControlSecurityGroups(changed, input), /PRIVATE_CONTROL_SECURITY_GROUPS/)
  }
})
