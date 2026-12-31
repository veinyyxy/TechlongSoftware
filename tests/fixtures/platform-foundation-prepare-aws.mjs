import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const fixture = name => readFile(new URL(name, import.meta.url))
export const regionalCa = region => {
  assert.ok(['ca-central-1', 'eu-west-1'].includes(region))
  return region === 'ca-central-1' ? fixture('../../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt') :
    fixture('platform-foundation-eu-west-1-test-ca.crt')
}
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const nameservers = ['ns-100.awsdns-01.com.', 'ns-200.awsdns-02.net.', 'ns-300.awsdns-03.org.', 'ns-400.awsdns-04.co.uk.']
const now = () => Date.parse('2027-01-01')
const arnId = '00000000-0000-4000-8000-000000000011'
const denied = providerCode => Object.assign(Error(providerCode), { providerCode })

export function newMockState(overrides = {}) {
  return { writes: [], calls: [], records: [], ...overrides }
}

export const preparedVpcId = 'vpc-0a000000000000001'
export const preparedGatewayId = 'igw-0a000000000000001'

export function testVpc(owner, cidr, id, fields = {}) {
  return { VpcId: id, OwnerId: owner, CidrBlock: cidr, State: 'available', IsDefault: false,
    CidrBlockAssociationSet: [{ CidrBlock: cidr, CidrBlockState: { State: 'associated' } }],
    Tags: [], ...fields }
}

export function testInternetGateway(owner, id, vpcId, fields = {}) {
  return { InternetGatewayId: id, OwnerId: owner, Tags: [],
    Attachments: vpcId ? [{ VpcId: vpcId, State: 'available' }] : [], ...fields }
}

function selectEc2(rows, input, ids, id, filter) {
  if (input[ids]) {
    const selected = rows.filter(row => input[ids].includes(row[id]))
    if (!selected.length) throw denied(id === 'VpcId' ? 'InvalidVpcID.NotFound' : 'InvalidInternetGatewayID.NotFound')
    return selected
  }
  return rows.filter(row => (input.Filters ?? []).every(({ Name, Values }) => {
    const entries = Name.startsWith('tag:') ? row.Tags?.filter(tag => tag.Key === Name.slice(4)).map(tag => tag.Value) : filter(Name, row)
    return entries?.some(value => Values.includes(value))
  }))
}

export async function createFoundationPrepareOfflineTransport({ target, directory }) {
  const path = join(directory, 'provider-state.json')
  const state = await readFile(path, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return newMockState()
    throw error
  })
  const { scope, edge } = target
  const network = target.network ?? {}
  if (!state.baseSeeded && target.coordinationTableId && target.rds.kmsKeyArn && !state.coordination) {
    state.baseSeeded = true
    const name = target.names.coordination
    state.coordination ??= { TableName: name, TableArn: `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${name}`,
      TableId: target.coordinationTableId, TableStatus: 'ACTIVE', KeySchema: [{ AttributeName: 'operationKey', KeyType: 'HASH' }],
      AttributeDefinitions: [{ AttributeName: 'operationKey', AttributeType: 'S' }] }
    state.repository ??= { repositoryName: target.repository, repositoryArn: `arn:aws:ecr:${scope.region}:${scope.account}:repository/${target.repository}`,
      registryId: scope.account, imageTagMutability: 'IMMUTABLE', imageScanningConfiguration: { scanOnPush: true }, encryptionConfiguration: { encryptionType: 'AES256' } }
    state.repositoryTags ??= []
    state.key ??= { KeyId: target.rds.kmsKeyArn.split('/').at(-1), Arn: target.rds.kmsKeyArn, AWSAccountId: scope.account,
      KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', KeyManager: 'CUSTOMER', KeyState: 'Enabled', Enabled: true }
    state.baseRoles ??= Object.fromEntries(Object.entries(target.roles).map(([key, arn], index) => [arn.split('/').at(-1), {
      Arn: arn, RoleName: arn.split('/').at(-1), RoleId: `AROATESTEXAMPLE000${index + 1}`, Tags: [],
      AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: {
        Service: key === 'webExecution' ? 'ecs-tasks.amazonaws.com' : 'cloudformation.amazonaws.com' }, Action: 'sts:AssumeRole' }] },
    }]))
    for (const key of state.missingBase ?? []) {
      if (key === 'platformRole' || key === 'cellRole' || key === 'webExecutionRole') {
        const arn = target.roles[key.replace(/Role$/, '')]
        if (arn) delete state.baseRoles[arn.split('/').at(-1)]
      }
      else delete state[key]
    }
  }
  state.vpcs ??= network.vpcId ? [testVpc(scope.account, network.vpcCidr, network.vpcId)] : []
  state.internetGateways ??= network.internetGatewayId
    ? [testInternetGateway(scope.account, network.internetGatewayId, network.vpcId)] : []
  state.vpcDns ??= Object.fromEntries(state.vpcs.map(vpc => [vpc.VpcId, { EnableDnsSupport: true, EnableDnsHostnames: true }]))
  state.routeTables ??= network.applicationRouteTableId ? [{ RouteTableId: network.applicationRouteTableId,
    VpcId: network.vpcId, Associations: [{ Main: false }],
    Routes: [{ DestinationCidrBlock: '0.0.0.0/0', GatewayId: network.internetGatewayId, State: 'active' }] }] : []
  const ca = await regionalCa(scope.region)
  const acmArn = `arn:aws:acm:${scope.region}:${scope.account}:certificate/${arnId}`
  const secretArn = name => `arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:${name}-test01`
  const save = () => writeFile(path, JSON.stringify(state))
  let serial = Promise.resolve()

  function makeCertificate(input) {
    const domains = [input.DomainName, ...input.SubjectAlternativeNames]
    return { CertificateArn: acmArn, DomainName: input.DomainName, SubjectAlternativeNames: domains,
      Type: 'AMAZON_ISSUED', Status: 'PENDING_VALIDATION', NotBefore: '2026-01-01', NotAfter: '2028-01-01',
      DomainValidationOptions: domains.map((domain, i) => ({ DomainName: domain, ValidationMethod: 'DNS',
        ResourceRecord: { Name: `_${String(i + 1).repeat(32)}.${domain.replace(/^\*\./, '')}.`,
          Type: 'CNAME', Value: `_${String(i + 3).repeat(32)}.acm-validations.aws.` } })) }
  }

  function model(key, input) {
    switch (key) {
      case 'sts:get-caller-identity': return { Account: state.foreignIdentity ? '222222222222' : scope.account,
        Arn: state.bootstrapIdentity?.Arn ?? scope.principalArn, UserId: state.bootstrapIdentity?.UserId ?? scope.principalId ?? 'AIDATESTEXAMPLE123456' }
      case 'cloudformation:describe-stacks': {
        if (state.denyStackRead) throw denied('AccessDeniedException')
        const Stacks = (state.bootstrapStacks ?? []).filter(row => !input.StackName || [row.StackName, row.StackId].includes(input.StackName))
        if (input.StackName && !Stacks.length) throw Object.assign(denied('ValidationError'), {
          providerDetail: `Stack with id ${input.StackName} does not exist`,
        })
        return { Stacks }
      }
      case 'cloudformation:get-template': return { TemplateBody: state.bootstrapTemplates?.[input.StackName] ?? { Resources: {} } }
      case 'cloudformation:describe-stack-resource': return { StackResourceDetail: {
        StackId: input.StackName, LogicalResourceId: input.LogicalResourceId, PhysicalResourceId: state.webBindings?.[input.LogicalResourceId],
      } }
      case 'ecs:describe-services': {
        if (Object.hasOwn(state, 'webServiceReply')) return state.webServiceReply
        if (!state.webService && !state.webClusterPresent && !state.webTaskInventory?.length) throw denied('ClusterNotFoundException')
        return state.webService ? { services: [state.webService] } :
          { services: [], failures: [{ arn: input.services[0], reason: 'MISSING' }] }
      }
      case 'ecs:describe-task-definition': return { taskDefinition: state.webDefinition }
      case 'ecs:list-tasks': {
        const inventory = state.webTaskInventory ?? (state.webTask ? [state.webTask] : [])
        const taskArns = inventory.filter(task => task.clusterArn === input.cluster &&
          (task.desiredStatus ?? 'RUNNING') === input.desiredStatus &&
          (!input.serviceName || task.group === 'service:' + input.serviceName) &&
          (!input.family || task.taskDefinitionArn.split('/').at(-1).split(':')[0] === input.family)).map(task => task.taskArn)
        return { taskArns, ...state.webTaskListReply?.[input.desiredStatus] }
      }
      case 'ecs:describe-tasks': return { tasks: (state.webTaskInventory ?? (state.webTask ? [state.webTask] : []))
        .filter(task => input.tasks.includes(task.taskArn)), ...state.webTaskDescriptionReply }
      case 'cloudformation:list-stack-resources': return { StackResourceSummaries: state.bootstrapResources ?? [] }
      case 'rds:describe-db-instances': return { DBInstances: state.bootstrapDb ? [state.bootstrapDb] : [] }
      case 'dynamodb:describe-table': {
        if (!state.coordination) throw denied('ResourceNotFoundException')
        assert.equal(input.TableName, state.coordination.TableName)
        return { Table: state.coordination }
      }
      case 'dynamodb:list-tags-of-resource': return { Tags: state.coordinationTags ?? [] }
      case 'dynamodb:create-table': {
        assert.ok(!state.coordination)
        state.coordination = { TableName: input.TableName, TableArn: `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${input.TableName}`,
          TableId: state.nextCoordinationId ?? '00000000-0000-4000-8000-000000000031', KeySchema: input.KeySchema,
          AttributeDefinitions: input.AttributeDefinitions, TableStatus: 'ACTIVE' }
        state.coordinationTags = input.Tags
        return { TableDescription: state.coordination }
      }
      case 'ecr:describe-repositories': if (!state.repository) throw denied('RepositoryNotFoundException'); else return { repositories: [state.repository] }
      case 'ecr:list-tags-for-resource': return { tags: state.repositoryTags }
      case 'ecr:describe-images': return { imageDetails: state.images ?? [] }
      case 'ecr:get-repository-policy':
        if (!state.repositoryPolicy) throw denied('RepositoryPolicyNotFoundException')
        return { registryId: scope.account, repositoryName: input.repositoryName, policyText: state.repositoryPolicy }
      case 'ecr:set-repository-policy': state.repositoryPolicy = input.policyText; return {}
      case 'ecr:delete-repository': assert.equal(input.force, false); assert.equal((state.images ?? []).length, 0); delete state.repository; return {}
      case 'ecr:create-repository': {
        assert.ok(!state.repository)
        state.repository = { repositoryName: input.repositoryName, registryId: scope.account,
          repositoryArn: `arn:aws:ecr:${scope.region}:${scope.account}:repository/${input.repositoryName}`,
          repositoryUri: `${scope.account}.dkr.ecr.${scope.region}.amazonaws.com/${input.repositoryName}`,
          imageTagMutability: input.imageTagMutability, imageScanningConfiguration: input.imageScanningConfiguration,
          encryptionConfiguration: input.encryptionConfiguration }
        state.repositoryTags = input.tags
        return { repository: state.repository }
      }
      case 'kms:describe-key': {
        const row = state.key
        if (!row || ![row.KeyId, row.Arn, state.keyAlias].filter(Boolean).includes(input.KeyId)) throw denied('NotFoundException')
        return { KeyMetadata: row }
      }
      case 'kms:list-keys': return { Keys: state.key ? [{ KeyId: state.key.KeyId, KeyArn: state.key.Arn }] : [], Truncated: false }
      case 'kms:list-resource-tags': return { Tags: state.keyTags ?? [], Truncated: false }
      case 'kms:list-aliases': return { Aliases: state.keyAlias ? [{ AliasName: state.keyAlias, TargetKeyId: state.key?.KeyId }] : [], Truncated: false }
      case 'kms:get-key-policy': return { Policy: state.keyPolicy ?? JSON.stringify({ Version: '2012-10-17', Statement: [
        { Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${scope.account}:root` }, Action: 'kms:*', Resource: '*' },
      ] }) }
      case 'kms:create-key': {
        assert.ok(!state.key)
        const KeyId = state.nextKeyId ?? '00000000-0000-4000-8000-000000000032'
        state.key = { KeyId, Arn: `arn:aws:kms:${scope.region}:${scope.account}:key/${KeyId}`, AWSAccountId: scope.account,
          KeyUsage: input.KeyUsage, KeySpec: input.KeySpec, KeyManager: 'CUSTOMER', KeyState: 'Enabled', Enabled: true }
        state.keyTags = input.Tags
        state.keyPolicy = input.Policy
        return { KeyMetadata: state.key }
      }
      case 'kms:create-alias': assert.equal(input.TargetKeyId, state.key.KeyId); state.keyAlias = input.AliasName; return {}
      case 'iam:get-role': {
        const role = state.baseRoles?.[input.RoleName]
        if (!role) throw denied('NoSuchEntity')
        return { Role: role }
      }
      case 'iam:list-role-policies': return { PolicyNames: Object.keys(state.basePolicies?.[input.RoleName] ?? {}), IsTruncated: false }
      case 'iam:list-attached-role-policies': return { AttachedPolicies: [], IsTruncated: false }
      case 'iam:get-role-policy': return { PolicyDocument: state.basePolicies[input.RoleName][input.PolicyName] }
      case 'iam:get-policy': {
        const row = state.boundaries?.[input.PolicyArn]
        if (!row) throw denied('NoSuchEntity')
        return { Policy: row.policy }
      }
      case 'iam:list-policy-tags': return { Tags: state.boundaries[input.PolicyArn].tags, IsTruncated: false }
      case 'iam:get-policy-version': return { PolicyVersion: { Document: state.boundaries[input.PolicyArn].document, VersionId: 'v1' } }
      case 'iam:create-policy': {
        state.boundaries ??= {}
        const arn = `arn:aws:iam::${scope.account}:policy/${input.PolicyName}`
        assert.ok(!state.boundaries[arn])
        const policy = { Arn: arn, PolicyId: `ANPATESTEXAMPLE${String(Object.keys(state.boundaries).length + 1).padStart(4, '0')}`, DefaultVersionId: 'v1' }
        state.boundaries[arn] = { policy, tags: input.Tags, document: JSON.parse(input.PolicyDocument) }
        return { Policy: policy }
      }
      case 'iam:simulate-principal-policy': return { EvaluationResults: input.ActionNames.flatMap(EvalActionName => input.ResourceArns.map(EvalResourceName => {
        const override = state.iamEvaluationOverrides?.find(row => (!row.principal || row.principal === input.PolicySourceArn) &&
          row.action === EvalActionName && (!row.resource || row.resource === EvalResourceName) && (!row.contextName ||
            input.ContextEntries?.some(entry => entry.ContextKeyName === row.contextName && entry.ContextKeyValues.includes(row.contextValue) &&
              (!row.contextType || entry.ContextKeyType === row.contextType))))
        return { EvalActionName, EvalResourceName, EvalDecision: override?.decision ??
          (state.missingIamActions?.includes(EvalActionName) ? 'implicitDeny' : 'allowed'),
          ...(override?.missingContext && { MissingContextValues: override.missingContext }),
          ...(override?.boundaryBlocked && { PermissionsBoundaryDecisionDetail: { AllowedByPermissionsBoundary: false } }) }
      })) }
      case 'iam:create-role': {
        state.baseRoles ??= {}
        assert.ok(!state.baseRoles[input.RoleName])
        const role = { RoleName: input.RoleName, Arn: `arn:aws:iam::${scope.account}:role/${input.RoleName}`,
          RoleId: `AROATESTEXAMPLE${String(Object.keys(state.baseRoles).length + 1).padStart(4, '0')}`,
          AssumeRolePolicyDocument: JSON.parse(input.AssumeRolePolicyDocument), Tags: input.Tags,
          PermissionsBoundary: { PermissionsBoundaryArn: input.PermissionsBoundary } }
        state.baseRoles[input.RoleName] = role
        return { Role: role }
      }
      case 'iam:put-role-policy': {
        state.basePolicies ??= {}
        state.basePolicies[input.RoleName] ??= {}
        state.basePolicies[input.RoleName][input.PolicyName] = JSON.parse(input.PolicyDocument)
        return {}
      }
      case 'ec2:describe-availability-zones': {
        const zones = state.availabilityZones ?? ['a', 'b', 'c', 'd'].map((suffix, index) => ({
          ZoneName: scope.region + suffix, ZoneId: `test-az${index + 1}`, ZoneType: 'availability-zone',
          RegionName: state.foreignNetworkRegion ?? scope.region, State: 'available', OptInStatus: 'opt-in-not-required',
        }))
        return { AvailabilityZones: input.ZoneNames ? zones.filter(zone => input.ZoneNames.includes(zone.ZoneName)) : zones }
      }
      case 'ec2:describe-vpcs': return { Vpcs: selectEc2(state.vpcs, input, 'VpcIds', 'VpcId', (name, row) =>
        ({ 'cidr-block': [row.CidrBlock], 'owner-id': [row.OwnerId], state: [row.State] })[name]) }
      case 'ec2:describe-vpc-attribute': {
        const flags = state.vpcDns[input.VpcId]
        if (!flags) throw denied('InvalidVpcID.NotFound')
        const attr = input.Attribute[0].toUpperCase() + input.Attribute.slice(1)
        assert.ok(Object.hasOwn(flags, attr))
        return { VpcId: input.VpcId, [attr]: { Value: flags[attr] } }
      }
      case 'ec2:describe-subnets': return { Subnets: (state.subnets ?? []).filter(row =>
        (input.Filters ?? []).every(({ Name, Values }) => Name === 'vpc-id' && Values.includes(row.VpcId))) }
      case 'ec2:describe-route-tables': {
        const rows = state.routeTables.filter(row => (!input.RouteTableIds || input.RouteTableIds.includes(row.RouteTableId)) &&
          (input.Filters ?? []).every(({ Name, Values }) => Name === 'vpc-id' && Values.includes(row.VpcId)))
        if (input.RouteTableIds && !rows.length) throw denied('InvalidRouteTableID.NotFound')
        return { RouteTables: rows }
      }
      case 'ec2:describe-vpc-peering-connections': return { VpcPeeringConnections: (state.peerings ?? []).filter(row =>
        (input.Filters ?? []).every(({ Name, Values }) => ({ 'status-code': [row.Status?.Code],
          'requester-vpc-info.vpc-id': [row.RequesterVpcInfo?.VpcId], 'accepter-vpc-info.vpc-id': [row.AccepterVpcInfo?.VpcId],
        })[Name]?.some(value => Values.includes(value)))) }
      case 'ec2:describe-internet-gateways': return { InternetGateways: selectEc2(state.internetGateways, input,
        'InternetGatewayIds', 'InternetGatewayId', (name, row) => name === 'attachment.vpc-id'
          ? row.Attachments.map(attachment => attachment.VpcId) : undefined) }
      case 'ec2:create-vpc': {
        assert.ok(!state.vpcs.some(row => row.VpcId === preparedVpcId))
        const vpc = testVpc(scope.account, input.CidrBlock, preparedVpcId,
          { Tags: input.TagSpecifications.find(row => row.ResourceType === 'vpc').Tags })
        state.vpcs.push(vpc)
        state.vpcDns[vpc.VpcId] = { EnableDnsSupport: true, EnableDnsHostnames: false }
        return { Vpc: vpc }
      }
      case 'ec2:modify-vpc-attribute': {
        const attr = ['EnableDnsSupport', 'EnableDnsHostnames'].filter(key => input[key])
        assert.equal(attr.length, 1)
        assert.ok(state.vpcDns[input.VpcId])
        assert.equal(input[attr[0]].Value, true)
        state.vpcDns[input.VpcId][attr[0]] = true
        return {}
      }
      case 'ec2:create-internet-gateway': {
        assert.ok(!state.internetGateways.some(row => row.InternetGatewayId === preparedGatewayId))
        const gateway = testInternetGateway(scope.account, preparedGatewayId, null,
          { Tags: input.TagSpecifications.find(row => row.ResourceType === 'internet-gateway').Tags })
        state.internetGateways.push(gateway)
        return { InternetGateway: gateway }
      }
      case 'ec2:attach-internet-gateway': {
        const gateway = state.internetGateways.find(row => row.InternetGatewayId === input.InternetGatewayId)
        assert.ok(state.vpcs.some(row => row.VpcId === input.VpcId))
        assert.ok(gateway && gateway.Attachments.length === 0)
        assert.ok(!state.internetGateways.some(row => row.Attachments.some(attachment => attachment.VpcId === input.VpcId)))
        gateway.Attachments = [{ VpcId: input.VpcId, State: 'available' }]
        return {}
      }
      case 'route53:list-hosted-zones-by-name': return { HostedZones: state.zone ? state.ambiguousZone ?
        [state.zone, { ...state.zone, Id: '/hostedzone/ZDUPLICATE' }] : [state.zone] : [] }
      case 'route53:get-hosted-zone':
        assert.equal(input.Id, state.zone.Id.replace('/hostedzone/', ''))
        return { HostedZone: state.zone, DelegationSet: { NameServers: nameservers } }
      case 'route53:list-tags-for-resource': return { ResourceTagSet: { Tags: state.zoneTags ?? [] } }
      case 'route53:create-hosted-zone':
        assert.equal(state.zone, undefined)
        state.zone = { Id: '/hostedzone/ZFOUNDATION01', Name: input.Name, CallerReference: input.CallerReference,
          Config: { ...input.HostedZoneConfig, PrivateZone: false } }
        return { HostedZone: state.zone }
      case 'route53:change-tags-for-resource': state.zoneTags = input.AddTags; return {}
      case 'route53:list-resource-record-sets': return { ResourceRecordSets: state.records }
      case 'route53:change-resource-record-sets':
        for (const { Action, ResourceRecordSet } of input.ChangeBatch.Changes) {
          assert.equal(Action, 'CREATE')
          assert.ok(!state.records.some(record => record.Name === ResourceRecordSet.Name))
          state.records.push(ResourceRecordSet)
        }
        return { ChangeInfo: { Id: '/change/CFOUNDATION' } }
      case 'acm:list-certificates': return { CertificateSummaryList: state.cert ? [state.cert] : [] }
      case 'acm:describe-certificate': {
        if (input.CertificateArn !== state.cert?.CertificateArn) throw denied('ResourceNotFoundException')
        const verified = !state.externalDns && state.cert.DomainValidationOptions.every(({ ResourceRecord }) =>
          state.records.some(row => row.Name === ResourceRecord.Name)) || state.externalCnameDone
        if (verified && !state.wrongCertificate) state.cert.Status = 'ISSUED'
        return { Certificate: state.wrongCertificate ? { ...state.cert, SubjectAlternativeNames: [edge.domain] } : state.cert }
      }
      case 'acm:list-tags-for-certificate': return { Tags: state.certTags ?? [] }
      case 'acm:request-certificate':
        assert.equal(state.cert, undefined)
        assert.equal(input.Options.Export, 'DISABLED')
        state.cert = makeCertificate(input)
        state.certTags = input.Tags
        return { CertificateArn: acmArn }
      case 'secretsmanager:describe-secret':
        for (const secret of Object.values(state.stripeSecrets ?? {})) {
          if ([secret.Name, secret.ARN].includes(input.SecretId)) {
            const metadata = { ...secret }
            delete metadata.versions
            return metadata
          }
        }
        if (!state.secret || ![state.secret.name, state.secret.arn].includes(input.SecretId)) throw denied('ResourceNotFoundException')
        return { ARN: state.secret.arn, Name: state.secret.name, KmsKeyId: state.secret.kmsKeyId,
          Description: state.secret.description, VersionIdsToStages: { [state.secret.version]: ['AWSCURRENT'] }, Tags: state.secret.tags }
      case 'secretsmanager:list-secrets': return { SecretList: state.secret ? [{ ARN: state.secret.arn,
        Name: state.secret.name, Description: state.secret.description, Tags: state.secret.tags }] : [] }
      case 'secretsmanager:get-secret-value':
        assert.equal(input.SecretId, state.secret.arn)
        assert.equal(input.VersionId, state.secret.version)
        return { ARN: state.secret.arn, VersionId: state.secret.version, SecretString: state.secret.value }
      case 'secretsmanager:create-secret':
        assert.equal(state.secret, undefined)
        assert.ok(Object.values(JSON.parse(input.SecretString)).includes(ca.toString('utf8')))
        state.secret = { arn: secretArn(input.Name), name: input.Name, version: input.ClientRequestToken,
          tags: input.Tags, description: input.Description, value: input.SecretString, kmsKeyId: input.KmsKeyId }
        return { ARN: state.secret.arn, VersionId: state.secret.version }
      default: throw Error('Unexpected offline AWS request: ' + key)
    }
  }

  function request(service, action, input) {
    const run = serial.then(async () => {
      const key = `${service}:${action}`
      state.calls.push(key)
      if (!/^(list|get|describe|head|simulate)-/.test(action)) state.writes.push(key)
      try {
        if (key === 'ec2:describe-vpcs' && !input.VpcIds && state.appearVpcOnInventory) {
          if (--state.appearVpcOnInventory.remaining === 0) {
            const { vpc } = state.appearVpcOnInventory
            state.vpcs.push(vpc)
            state.vpcDns[vpc.VpcId] = { EnableDnsSupport: true, EnableDnsHostnames: true }
            delete state.appearVpcOnInventory
          }
        }
        if (state.denyOnce === key) {
          delete state.denyOnce
          throw denied('AccessDeniedException')
        }
        if (state.appearWebOnRead?.action === key && --state.appearWebOnRead.remaining === 0) {
          Object.assign(state, state.appearWebOnRead.web)
          delete state.appearWebOnRead
        }
        if (state.throttleOnce === key) {
          delete state.throttleOnce
          throw denied('ThrottlingException')
        }
        const result = model(key, input)
        if (state.loseOnce === key) {
          delete state.loseOnce
          throw Error('AWS_REQUEST_UNCONFIRMED')
        }
        return structuredClone(result)
      } finally {
        await save()
      }
    })
    serial = run.catch(() => {})
    return run
  }

  async function writeStripeSecret(input, versionOnly) {
    state.stripeSecrets ??= {}
    const purpose = input.Tags?.find(row => row.Key === 'techlong:stripe-purpose')?.Value
    const found = Object.values(state.stripeSecrets).find(secret => secret.ARN === input.SecretId)
    if (state.stripeWriteFailure === (purpose ?? found?.Name)) {
      delete state.stripeWriteFailure
      await save()
      throw Object.assign(Error('OFFLINE_STRIPE_WRITE_REJECTED'), { preMutation: true })
    }
    const { ClientRequestToken, SecretString } = input
    assert.ok(!SecretString.includes('real'))
    const entry = versionOnly ? found : { Name: input.Name, ARN: secretArn(input.Name), Tags: input.Tags, VersionIdsToStages: {}, versions: {} }
    assert.ok(entry && (versionOnly || !state.stripeSecrets[input.Name]))
    assert.ok(!entry.versions[ClientRequestToken])
    entry.VersionIdsToStages[ClientRequestToken] = versionOnly ? input.VersionStages : ['AWSCURRENT']
    entry.versions[ClientRequestToken] = JSON.parse(SecretString)
    state.stripeSecrets[entry.Name] = entry
    state.writes.push(versionOnly ? 'stripe:put-version' : 'stripe:create-secret')
    if (state.appearWebAfterStripeWrite) {
      Object.assign(state, state.appearWebAfterStripeWrite)
      delete state.appearWebAfterStripeWrite
    }
    await save()
    return { ARN: entry.ARN, VersionId: ClientRequestToken }
  }
  const stripeInput = (_, key, mode) => {
    if (state.stripeInputFailure) throw Error('STRIPE_PRIVATE_INPUT_CANCELLED')
    if (key === 'secretKey' && state.stripeWrongMode) mode = mode === 'live' ? 'test' : 'live'
    const suffix = scope.region.replaceAll('-', '') + (state.stripeInputGeneration ?? 'first')
    return key === 'secretKey' ? `rk_${mode}_synthetic_${suffix}` : `whsec_synthetic_${suffix}`
  }
  return { request, writeStripeSecret, stripeInput, loadRegionalCa: regionalCa, sleep: async () => {}, now,
    resolveNs: async () => state.externalDns ? ['ns.example.net.'] : nameservers }
}

export async function createFoundationBootstrapIdentityRequest({ directory, inputs }) {
  const path = join(directory, 'provider-state.json')
  const state = await readFile(path, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return newMockState()
    throw error
  })
  const account = inputs.region === 'eu-west-1' ? '123456789012' : '402010193138'
  state.bootstrapIdentity ??= { Account: account, Arn: `arn:aws:iam::${account}:user/bootstrap-test`, UserId: 'AIDATESTEXAMPLE123456' }
  await writeFile(path, JSON.stringify(state))
  const request = async (service, action, input) => {
    state.calls.push(`${service}:${action}`)
    await writeFile(path, JSON.stringify(state))
    if (service === 'sts' && action === 'get-caller-identity') return state.bootstrapIdentity
    if (service === 'iam' && action === 'get-role') return { Role: state.baseRoles?.[input.RoleName] ?? state.bootstrapCallerRole }
    if (service === 'route53' && action === 'list-hosted-zones-by-name') return { HostedZones: state.zone ? [state.zone] : [], IsTruncated: false }
    if (service === 'route53' && action === 'get-hosted-zone') return { HostedZone: state.zone, DelegationSet: { NameServers: nameservers } }
    if (service === 'cloudformation' && action === 'describe-stacks') return { Stacks: state.bootstrapStacks ?? [] }
    if (service === 'cloudformation' && action === 'get-template') return { TemplateBody: state.bootstrapTemplates?.[input.StackName] }
    if (service === 'cloudformation' && action === 'list-stack-resources') return { StackResourceSummaries: state.bootstrapResources ?? [] }
    if (service === 'ec2' && action === 'describe-vpcs') return { Vpcs: state.vpcs.filter(row => input.VpcIds.includes(row.VpcId)) }
    if (service === 'ec2' && action === 'describe-internet-gateways') return { InternetGateways: state.internetGateways }
    if (service === 'ec2' && action === 'describe-subnets') return { Subnets: state.subnets.filter(row => input.SubnetIds.includes(row.SubnetId)) }
    if (service === 'rds' && action === 'describe-db-instances') return { DBInstances: state.bootstrapDb ? [state.bootstrapDb] : [] }
    if (service === 'secretsmanager' && action === 'list-secrets') return { SecretList: state.secret ? [{ ARN: state.secret.arn,
      Name: state.secret.name, Description: state.secret.description, Tags: state.secret.tags }] : [] }
    if (service === 'resourcegroupstaggingapi' && action === 'get-resources') return { ResourceTagMappingList: [
      ...(state.coordination ? [{ ResourceARN: state.coordination.TableArn, Tags: state.coordinationTags }] : []),
      ...(state.repository ? [{ ResourceARN: state.repository.repositoryArn, Tags: state.repositoryTags.map(row => ({ Key: row.key, Value: row.value })) }] : []),
      ...(state.vpcs ?? []).map(vpc => ({ ResourceARN: `arn:aws:ec2:${inputs.region}:${account}:vpc/${vpc.VpcId}`, Tags: vpc.Tags })),
    ].filter(row => row.Tags?.some(t => t.Key === 'techlong:foundation-owner' && t.Value === input.TagFilters[0].Values[0])) }
    if (service === 'iam' && action === 'list-roles') return { Roles: Object.values(state.baseRoles ?? {}) }
    if (service === 'dynamodb' && action === 'describe-table') return { Table: state.coordination }
    if (service === 'dynamodb' && action === 'list-tables') return { TableNames: state.coordination ? [state.coordination.TableName] : [] }
    if (service === 'dynamodb' && action === 'list-tags-of-resource') return { Tags: state.coordinationTags ?? [] }
    if (service === 'ecr' && action === 'describe-repositories') {
      if (!state.repository) throw Object.assign(Error('RepositoryNotFoundException'), { providerCode: 'RepositoryNotFoundException' })
      return { repositories: [state.repository] }
    }
    if (service === 'ecr' && action === 'list-tags-for-resource') return { tags: state.repositoryTags ?? [] }
    if (service === 'kms' && action === 'describe-key') {
      if (state.key?.Arn !== input.KeyId) throw Object.assign(Error('NotFoundException'), { providerCode: 'NotFoundException' })
      return { KeyMetadata: state.key }
    }
    if (service === 'kms' && action === 'list-aliases') return { Aliases: state.keyAlias ? [{ AliasName: state.keyAlias, TargetKeyId: state.key?.KeyId }] : [] }
    if (service === 'acm' && action === 'list-certificates') return { CertificateSummaryList: state.cert ? [state.cert] : [] }
    if (service === 'acm' && action === 'describe-certificate') return { Certificate: state.cert }
    if (service === 'acm' && action === 'list-tags-for-certificate') return { Tags: state.certTags ?? [] }
    throw Error(`Unexpected bootstrap identity request: ${service}:${action}`)
  }
  request.resolveNs = async () => state.externalDns ? ['ns.example.net.'] : nameservers
  return request
}
