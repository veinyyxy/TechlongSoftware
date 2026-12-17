import { EventEmitter } from 'node:events'
import { X509Certificate, generateKeyPairSync, verify } from 'node:crypto'
import { createServer, request as httpsRequest } from 'node:https'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstOpenControlAudience, Rs256SaaSControlTokenProvider } from '../lib/deployments/execution/control-jwt.ts'
import { canonicalJson, sha256Hex } from '../lib/deployments/execution/hash.ts'
import { deriveTenantResourceIdentityFromPlan, deriveTenantRuntimeSecretName } from '../lib/deployments/execution/tenant-database.ts'
import { sharedRdsTenantNames } from '../lib/deployments/execution/first-open-shared-rds.mjs'
import { createFirstOpenPrivateTarget } from '../ops/platform-hosting-v1/first-open-private-target.ts'
import { createFirstOpenDirectControlTransport } from '../ops/platform-hosting-v1/first-open-direct-control-transport.ts'
import { createFirstOpenEc2PrivateReader, parseFirstOpenEniResponse, parseFirstOpenSecurityGroupsResponse } from '../ops/platform-hosting-v1/first-open-ec2-eni.ts'
import { generateTenantManagementTls, inspectTenantManagementTls } from '../ops/platform-hosting-v1/tenant-management-tls.cjs'
import { assertPrivateControlSecurityGroups } from '../ops/platform-hosting-v1/first-open-rds-cell.ts'
import { verifyTenantManagementEndpoint } from '../ops/platform-hosting-v1/tenant-management-tls-probe.ts'
import { createTenantTlsWebProbe } from '../ops/platform-hosting-v1/tenant-management-tls-probe-web.ts'
import { createTenantTlsProofHandler } from '../ops/platform-hosting-v1/tenant-management-tls-probe-http.ts'
import { requestTenantTlsManagementProof, requestTenantTlsSourceAdmission } from '../ops/platform-hosting-v1/tenant-management-tls-probe-client.ts'
import { firstOpenTenantStackName } from '../ops/platform-hosting-v1/first-open-environment.ts'
import { firstOpenInstallationVariables } from '../ops/platform-hosting-v1/first-open-installation.ts'
import { firstOpenTestEnvironment } from './fixtures/first-open-environment.mjs'

const id = '00000000-0000-4000-8000-000000000000'
const privateFixture = ({ region = 'ca-central-1', account = '402010193138', hostname = 'tenant.example.net',
  bindingOverrides = {}, serviceName = 'tenant-example' } = {}) => {
  const ecs = `arn:aws:ecs:${region}:${account}:`
  const binding = { account, region, hostname, clusterArn: ecs + 'cluster/tenants', vpcId: 'vpc-12345678',
    subnetIds: ['subnet-12345678', 'subnet-abcdef01'], securityGroupId: 'sg-12345678', stackName: 'tenant-example',
    instanceId: 'inst_demo', workspaceId: 'wsp_demo', productId: 'prod_demo', cellKey: 'cell-demo', ownerDeploymentId: 'dep_demo',
    operationMarker: `tl_epoch_${'b'.repeat(24)}_g1_e1`, operationHash: 'c'.repeat(64), executionId: 'exec_' + 'd'.repeat(32),
    image: `${account}.dkr.ecr.${region}.amazonaws.com/example/backend@sha256:${'e'.repeat(64)}`,
    applicationSecret: { arn: `arn:aws:secretsmanager:${region}:${account}:secret:tenant/runtime-abcd01`, versionId: id },
    executionRoleArn: `arn:aws:iam::${account}:role/example-exec`,
    ...bindingOverrides,
  }
  const tags = { AppInstanceId: binding.instanceId, WorkspaceId: binding.workspaceId, ProductId: binding.productId, CellId: binding.cellKey,
    DeploymentId: binding.ownerDeploymentId, ManagedBy: 'techlong-provisioner', ExternalOperationIntent: 'provision',
    ExternalOperationMarker: binding.operationMarker, ExternalOperationHash: binding.operationHash }
  const scopedStackId = `arn:aws:cloudformation:${region}:${account}:stack/${binding.stackName}/${id}`
  const cluster = binding.clusterArn.split('/').at(-1)
  const serviceArn = ecs + 'service/' + cluster + '/' + serviceName
  const definition = revision => `${ecs}task-definition/example:${revision}`
  let revision = 1
  let addresses = ['10.91.1.2', '10.91.1.3']
  const overrides = {}
  const calls = []
  const active = []
  const taskRows = () => addresses.map((address, index) => ({ address, taskArn: `${ecs}task/${cluster}/${(index + revision).toString(16).repeat(32)}`,
    eniId: `eni-${(index + revision).toString(16).repeat(8)}`, subnet: binding.subnetIds[0] }))
  const appSecret = key => `${binding.applicationSecret.arn}:${key}::${binding.applicationSecret.versionId}`
  const data = {
    'cloudformation:describe-stacks': () => ({ Stacks: [{ StackId: scopedStackId, StackName: binding.stackName,
      StackStatus: 'CREATE_COMPLETE', Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) }] }),
    'cloudformation:list-stack-resources': () => ({ StackResourceSummaries: [
      ['TenantService', serviceArn, 'AWS::ECS::Service'], ['TenantTaskDefinition', definition(revision), 'AWS::ECS::TaskDefinition'],
    ].map(([LogicalResourceId, PhysicalResourceId, ResourceType]) => ({ LogicalResourceId, PhysicalResourceId, ResourceType,
      ResourceStatus: 'CREATE_COMPLETE' })) }),
    'ecs:describe-services': () => ({ services: [{ serviceArn, serviceName, clusterArn: binding.clusterArn,
      desiredCount: addresses.length, runningCount: addresses.length, pendingCount: 0,
      deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED', taskDefinition: definition(revision) }],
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
      group: 'service:' + serviceName, taskDefinitionArn: definition(revision), lastStatus: 'RUNNING', desiredStatus: 'RUNNING',
      healthStatus: 'HEALTHY',
      attachments: [{ type: 'ElasticNetworkInterface', status: 'ATTACHED', details: Object.entries({
        networkInterfaceId: row.eniId, subnetId: row.subnet, privateIPv4Address: row.address }).map(([name, value]) => ({ name, value })) }],
    })) }),
    'ec2:describe-network-interfaces': () => ({ NetworkInterfaces: taskRows().map(row => ({ NetworkInterfaceId: row.eniId,
      OwnerId: account, VpcId: binding.vpcId, SubnetId: row.subnet, PrivateIpAddress: row.address, Status: 'in-use',
      Groups: [{ GroupId: binding.securityGroupId }], Attachment: { Status: 'attached' }, Association: { PublicIp: '203.0.113.18' },
    })) }),
  }
  const read = async (service, operation, input) => {
      const key = `${service}:${operation}`
      assert.ok(Object.hasOwn(data, key), key)
      calls.push({ key, input })
      const result = data[key]()
      overrides[key]?.(result, input)
      return result
  }
  const resolve = createFirstOpenPrivateTarget(binding, {
    assertActive: async () => { active.push(true) }, read,
  })
  return { binding, resolve, serviceArn, scopedStackId, read, calls, active, overrides,
    replace(newRevision, newAddresses) { revision = newRevision; addresses = newAddresses } }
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

test('rotation on two owned replicas requires a real authenticated HTTPS read on each task', async t => {
  const environment = firstOpenTestEnvironment('123456789012', 'eu-west-1', 'probe', 'example.net')
  const { account, region, ingress } = environment
  const tenantDomain = environment.tenantDomain
  const hostname = 'one.' + tenantDomain
  const instanceId = 'app_' + '1'.repeat(24), workspaceId = 'wsp_' + '2'.repeat(24)
  const executionId = 'exec_' + '3'.repeat(32), deploymentId = 'dep_' + '4'.repeat(24), productId = 'prod_demo'
  const owner = { appInstanceId: instanceId, workspaceId, productId, cellKey: environment.cellKey, environmentId: environment.environmentId }
  const names = sharedRdsTenantNames(await sha256Hex(owner))
  const identity = await deriveTenantResourceIdentityFromPlan(owner, { databaseName: names.database, roleName: names.applicationRole }, environment.environmentKey)
  const resourceFence = { schemaVersion: 1, identity, generation: 1, ownerDeploymentId: deploymentId, ownershipMarker: names.ownershipMarker }
  const fence = { schemaVersion: 1, intent: 'provision', state: 'active', ownerDeploymentId: deploymentId, epoch: 1,
    marker: `tl_epoch_${identity.stableIdentityHash.slice(0, 24)}_g1_e1`, operationHash: 'c'.repeat(64), resourceFence }
  const secretPrefix = `arn:aws:secretsmanager:${region}:${account}:secret:`
  const applicationSecret = { arn: secretPrefix + deriveTenantRuntimeSecretName(resourceFence) + '-Ab12Cd', versionId: 'b'.repeat(32) }
  const stackName = firstOpenTenantStackName(environment, instanceId)
  const fixture = privateFixture({ account, region, hostname,
    serviceName: stackName.slice(environment.tenantStackPrefix.length) + '-ecs-service',
    bindingOverrides: { clusterArn: ingress.clusterArn, vpcId: ingress.vpcId, securityGroupId: ingress.tenantSecurityGroupId,
      instanceId, workspaceId, productId, cellKey: environment.cellKey, ownerDeploymentId: deploymentId, stackName,
      operationMarker: fence.marker, operationHash: fence.operationHash, executionId, image: environment.tenantImage,
      applicationSecret, executionRoleArn: environment.tenantExecutionRoleArn },
  })
  const { binding: target, serviceArn, read, scopedStackId } = fixture
  const tlsOptions = { opensslPath: process.env.TEST_OPENSSL_EXECUTABLE }
  const [approved, foreign, wrongDomain] = await Promise.all([generateTenantManagementTls(hostname, tlsOptions),
    generateTenantManagementTls(hostname, tlsOptions), generateTenantManagementTls('another.example.net', tlsOptions)])
  const keys = generateKeyPairSync('rsa', { modulusLength: 3072 })
  const signingPrivateKeyPem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' })
  const tokenProvider = new Rs256SaaSControlTokenProvider({ issuer: `https://${environment.platformHost}`, subject: 'rotation-probe',
    keyId: 'rotation-probe-key', firstOpenExecutionId: executionId, lifetimeSeconds: 60,
    privateKeyPem: signingPrivateKeyPem })
  const expectedConfigurationHash = '9'.repeat(64)
  const reply = { success: true, control: { control_api_version: '1.1', desired_configuration_hash: expectedConfigurationHash,
    image_revision: target.image.split('@')[1], external_operation_epoch: fence.epoch, external_operation_intent: fence.intent,
    external_operation_marker: fence.marker, external_operation_hash: fence.operationHash,
    instance: { external_instance_id: instanceId, status: 'active' } } }
  let responseMode = 200
  let controller
  let authenticated = 0
  const server = createServer({ key: approved.management_tls_private_key, cert: approved.management_tls_certificate }, (incoming, outgoing) => {
    assert.equal(incoming.method, 'GET')
    assert.equal(incoming.url, '/api/saas/control')
    assert.equal(incoming.headers.host, hostname)
    assert.equal(incoming.headers['x-techlong-external-operation-marker'], fence.marker)
    const [header, body, signature] = incoming.headers.authorization.slice('Bearer '.length).split('.')
    assert.equal(verify('RSA-SHA256', Buffer.from(header + '.' + body), keys.publicKey, Buffer.from(signature, 'base64url')), true)
    const claims = JSON.parse(Buffer.from(body, 'base64url'))
    assert.equal(claims.aud, firstOpenControlAudience(instanceId, executionId))
    assert.equal(claims.scope, 'speedfeast:control')
    authenticated++
    if (responseMode === 'timeout') { controller.abort(); return }
    if (responseMode === 'lost response') { incoming.socket.destroy(); return }
    const payload = structuredClone(reply)
    if (responseMode === 'wrong instance') payload.control.instance.external_instance_id = 'inst_foreign'
    if (responseMode === 'wrong deployment') payload.control.external_operation_hash = '0'.repeat(64)
    if (responseMode === 'wrong effective configuration') payload.control.desired_configuration_hash = '0'.repeat(64)
    if (responseMode === 'replaced during read') fixture.replace(2, ['10.91.2.2', '10.91.2.3'])
    outgoing.writeHead(typeof responseMode === 'number' ? responseMode : 200, { 'content-type': 'application/json' })
    outgoing.end(JSON.stringify(payload))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  let closed = false
  t.after(async () => { if (!closed) await new Promise(resolve => server.close(resolve)) })
  const dials = []
  const request = (options, receive) => {
    dials.push(options.hostname)
    assert.equal(options.port, 9443)
    assert.equal(options.rejectUnauthorized, true)
    return httpsRequest({ ...options, hostname: '127.0.0.1', port }, response => {
      assert.equal(response.socket.remoteAddress, '127.0.0.1')
      Object.defineProperty(response.socket, 'remoteAddress', { value: options.hostname })
      receive(response)
    })
  }
  const probe = (overrides = {}) => {
    controller = new AbortController()
    return verifyTenantManagementEndpoint({ target, tenantDomain, serviceArn, fence, tokenProvider,
      certificatePem: approved.management_tls_certificate, certificateFingerprintSha256: inspectTenantManagementTls(approved, hostname).managementTlsFingerprintSha256,
      expectedConfigurationHash, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]), ...overrides }, { read, request })
  }
  const tasks = await probe()
  assert.equal(tasks.length, 2)
  assert.deepEqual(dials.sort(), ['10.91.1.2', '10.91.1.3'])
  assert.equal(authenticated, 2)
  await t.test('authenticated CLI request runs the deployed Web procedure and validates its scoped live task proof', async handles => {
    const pin = (name, versionId) => ({ arn: secretPrefix + name + '-Ab12Cd', versionId })
    const signingPublicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' })
    const signing = { ...pin('signing', 'd'.repeat(32)), subject: 'rotation-probe', signingPublicKeySha256: await sha256Hex(signingPublicKeyPem) }
    const control = { credentials: signing, configurationSchemaSha256: '1'.repeat(64) }
    const cell = { templateSha256: '2'.repeat(64), parametersSha256: '3'.repeat(64), publicSubnetIds: target.subnetIds,
      mediaPublicBaseUrl: 'https://democdn.cloudfront.net', cleanupPermissionsEvidenceSha256: '4'.repeat(64) }
    const environmentJson = canonicalJson(environment)
    const web = canonicalJson({ version: 'techlong/web-child-host/v1', clusterArn: environment.webClusterArn,
      family: environment.webTaskFamily, containerName: 'web', taskRoleArn: environment.webRoleArn,
      image: environment.platformRepository + '@sha256:' + '6'.repeat(64), controlHost: environment.rds.host,
      controlDatabase: 'techlong_control', writeDbRole: 'techlong_saas_first_open_writer', readDbRole: 'techlong_saas_first_open_reader' })
    const env = { TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED: 'true', TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: environmentJson,
      TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: await sha256Hex(environmentJson), TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_JSON: web,
      TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_SHA256: await sha256Hex(web),
      ...firstOpenInstallationVariables({ baselineVersions: { archive: 'baseline-archive', manifest: 'baseline-manifest' }, control,
        bootstrapLogin: { ...pin('login', 'e'.repeat(32)), purpose: 'rds-bootstrap-login', databaseRole: 'bootstrap' },
        bootstrapSeed: { ...pin('seed', 'f'.repeat(32)), purpose: 'tenant-role-seed' }, tenantPayment: { mode: 'tenant-authorized' },
        mediaRoleBoundaryArn: `arn:aws:iam::${account}:policy/media`, tenantExecutionRoleBoundaryArn: `arn:aws:iam::${account}:policy/execution`,
        cleanup: { failedResourceRetentionSeconds: 3600 } }, environment, cell),
    }
    const persisted = { version: 'techlong/ecs-first-open-resources/v3', settings: { dnsTarget: ingress.dnsName },
      selection: { instanceId, workspaceId, hostname, jobId: 'job_' + '7'.repeat(24), releaseId: 'release_' + '8'.repeat(32), reviewSha256: '7'.repeat(64) },
      scope: { environmentId: environment.environmentId, deploymentId, configurationHash: expectedConfigurationHash, artifactRef: environment.tenantImage },
      management: { fence, target: {} }, inspector: { ingress, stackName, route53Endpoint: 'https://route53.amazonaws.com', tenant: {}, sampling: {} },
      databaseCredentialMode: 'process-lease/v1', cell: { publicSubnetIds: target.subnetIds, cleanup: {} },
      ownershipTableArn: environment.ownershipTableArn, applicationSecret: { ...applicationSecret, versionId: 'a'.repeat(32) },
      controlPublicKey: environment.controlPublicKey, control,
    }
    const row = { binding: persisted, digest: await sha256Hex(canonicalJson(persisted)), workspaceId, productId, deploymentId, hostname,
      stackId: scopedStackId, configurationHash: expectedConfigurationHash }
    const approvedSha256 = '8'.repeat(64)
    const event = { StackId: scopedStackId, PhysicalResourceId: scopedStackId, LogicalResourceId: stackName, ResourceType: 'AWS::CloudFormation::Stack',
      ResourceStatus: 'UPDATE_COMPLETE', EventId: 'tls-event', ClientRequestToken: 'tls-' + approvedSha256 + '-activate' }
    const host = { roleArn: environment.webRoleArn, credentials: async () => { throw Error('AWS forbidden') } }
    let reads = 0, stages = [], blocked
    const handler = createTenantTlsProofHandler({ authorize: async () => true, allowedOrigin: () => `https://${environment.platformHost}`,
      verify: () => createTenantTlsWebProbe(env, {
        openDb() { return { readDb: { prepare(query) {
          assert.match(query, /a.status='active'.*d.status='ready'/s)
          assert.match(query, /x.superseded_at IS NULL/)
          assert.match(query, /other.app_instance_id=a.id AND q.status IN \('pending','running','retry_wait'\)/)
          return { bind(...values) {
            assert.deepEqual(values, [executionId, instanceId, environment.environmentId, environmentJson, environment.tenantImage, env.TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256])
            return { async all() { reads++; return { results: blocked === 'no active binding' ? [] : [row] } } }
          } }
        } }, close: async () => {} } },
        attestHost: async () => host,
        assumeSession: async ({ executionId: exactId, fence: exactFence }, { policy }) => {
          assert.equal(exactId, executionId)
          assert.deepEqual(exactFence, fence)
          assert.equal(JSON.parse(policy).Statement.some(item => item.Action?.includes('UpdateStack')), false)
          assert.ok(policy.length <= 2048)
          return host
        },
        openCloud() { return { async caller() {
          return { Account: account, Arn: `arn:aws:sts::${account}:assumed-role/${host.roleArn.split('/').at(-1)}/${executionId}` }
        }, async read(service, operation, values) {
          if (operation !== 'describe-stack-events') return read(service, operation, values)
          assert.deepEqual(values, { StackName: scopedStackId })
          return { StackEvents: [blocked === 'foreign token' ? { ...event, ClientRequestToken: 'wrong' } : event] }
        } } },
        openSecrets() { return async ({ input: pinRequest }) => {
          stages.push(pinRequest.SecretId)
          if (pinRequest.SecretId === signing.arn) {
            assert.equal(pinRequest.VersionId, signing.versionId)
            return { ARN: signing.arn, VersionId: signing.versionId, SecretString: JSON.stringify({ signingPublicKeyPem, signingPrivateKeyPem }) }
          }
          assert.deepEqual(pinRequest, { SecretId: applicationSecret.arn, VersionId: applicationSecret.versionId })
          return { ARN: applicationSecret.arn, VersionId: applicationSecret.versionId, SecretString: JSON.stringify(approved),
            VersionStages: [blocked === 'wrong Secret version' ? 'AWSCURRENT' : 'techlong-tls-' + applicationSecret.versionId] }
        } },
        request,
      }),
    })
    const adminCookie = process.env.TECHLONG_TENANT_TLS_ADMIN_COOKIE
    process.env.TECHLONG_TENANT_TLS_ADMIN_COOKIE = 'synthetic_session=fixture'
    handles.after(() => { if (adminCookie === undefined) delete process.env.TECHLONG_TENANT_TLS_ADMIN_COOKIE
      else process.env.TECHLONG_TENANT_TLS_ADMIN_COOKIE = adminCookie })
    handles.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(options.redirect, 'error')
      assert.equal(options.headers.cookie, 'synthetic_session=fixture')
      assert.doesNotMatch(options.body, /arn:|10\.91|9443|fixture/)
      const response = await handler(new Request(url, options), { params: Promise.resolve({ instanceId }) })
      if (blocked === 'wrong nonce') return Response.json({ ...await response.json(), nonce: '0'.repeat(32) })
      return response
    })
    const requestInput = () => ({ approvedSha256, plan: { environment, deploymentId, workspaceId, executionId, instanceId, stackId: scopedStackId },
      direction: 'activate', versionId: applicationSecret.versionId,
      fingerprint: inspectTenantManagementTls(approved, hostname).managementTlsFingerprintSha256,
      taskArns: tasks, signal: AbortSignal.timeout(2000) })
    const cli = () => requestTenantTlsManagementProof(requestInput())
    const admit = () => requestTenantTlsSourceAdmission({ ...requestInput(), taskArns: [] })
    assert.equal(await admit(), true)
    assert.equal(reads, 1)
    assert.deepEqual(stages, [])
    assert.equal(authenticated, 2)
    blocked = 'no active binding'
    assert.equal(await admit(), false)
    assert.equal(reads, 2)
    assert.deepEqual(stages, [])
    blocked = undefined
    assert.equal(await cli(), true)
    assert.equal(reads, 4)
    assert.deepEqual(stages, [applicationSecret.arn, signing.arn])
    assert.equal(authenticated, 4)
    for (blocked of ['no active binding', 'foreign token', 'wrong Secret version']) {
      assert.equal(await cli(), false)
      assert.equal(authenticated, 4)
    }
    blocked = 'wrong nonce'
    assert.equal(await cli(), false)
  })
  await t.test('the Web proof reads short active pages without increasing the active task limit', async () => {
    const tokens = []
    const before = authenticated
    fixture.overrides['ecs:list-tasks'] = (row, input) => {
      assert.equal(input.maxResults, 16)
      tokens.push(input.nextToken ?? 'first')
      if (input.nextToken) {
        row.taskArns = row.taskArns.slice(1)
      } else {
        row.taskArns = row.taskArns.slice(0, 1)
        row.nextToken = 'replica-next'
      }
    }
    try {
      assert.deepEqual(await probe(), tasks)
      assert.deepEqual(tokens, ['first', 'replica-next', 'first', 'replica-next'])
      assert.equal(authenticated - before, 2)
    } finally {
      delete fixture.overrides['ecs:list-tasks']
    }
  })
  await t.test('the Web proof rejects more than 16 active tasks across pages before TLS', async () => {
    const before = authenticated
    const described = fixture.calls.filter(call => call.key === 'ecs:describe-tasks').length
    const taskPrefix = tasks[0].slice(0, tasks[0].lastIndexOf('/') + 1)
    fixture.overrides['ecs:list-tasks'] = (row, input) => {
      assert.equal(input.maxResults, 16)
      if (input.nextToken) {
        row.taskArns = [taskPrefix + '1'.padStart(32, '0')]
      } else {
        row.taskArns = Array.from({ length: 16 }, (_, index) => taskPrefix + (index + 16).toString(16).padStart(32, '0'))
        row.nextToken = 'active-limit-next'
      }
    }
    try {
      await assert.rejects(probe(), /ECS_FIRST_OPEN_PRIVATE_TARGET_TASK_LIST_COUNT_LIMIT/)
      assert.equal(authenticated, before)
      assert.equal(fixture.calls.filter(call => call.key === 'ecs:describe-tasks').length, described)
    } finally {
      delete fixture.overrides['ecs:list-tasks']
    }
  })
  for (const mode of [401, 403, 404, 500, 'timeout', 'lost response', 'wrong instance', 'wrong deployment', 'wrong effective configuration']) {
    await t.test(String(mode), async () => {
      responseMode = mode
      await assert.rejects(probe())
    })
  }
  await t.test('two valid HTTPS replies cannot attest a task set replaced during the read', async () => {
    const before = authenticated
    responseMode = 'replaced during read'
    await assert.rejects(probe(), /TENANT_MANAGEMENT_TLS_AWS_MANAGEMENT_UNCONFIRMED/)
    assert.equal(authenticated - before, 2)
    fixture.replace(1, ['10.91.1.2', '10.91.1.3'])
  })
  responseMode = 200
  await t.test('wrong certificate actually presented by the new task', async () => {
    server.setSecureContext({ cert: foreign.management_tls_certificate, key: foreign.management_tls_private_key })
    await assert.rejects(probe(), /TRANSPORT_UNCONFIRMED/)
  })
  await t.test('wrong management hostname in the candidate certificate', async () => {
    await assert.rejects(probe({ certificatePem: wrongDomain.management_tls_certificate,
      certificateFingerprintSha256: inspectTenantManagementTls(wrongDomain, 'another.example.net').managementTlsFingerprintSha256 }), /CERTIFICATE/)
  })
  await new Promise(resolve => server.close(resolve))
  closed = true
  await t.test('network connect refused', async () => { await assert.rejects(probe(), /TRANSPORT_UNCONFIRMED/) })
})
