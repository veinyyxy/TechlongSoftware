import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { hash } from '../ops/temporary-idle/environment-cfn.mjs';
import { createPermanentCloud } from '../ops/platform-hosting-deploy-v1/permanent-cloud.mjs';
import { WEB_INSTALL_STACKS } from '../ops/aws-sandbox/first-open-web-install-candidate.mjs';
import {
  FIRST_OPEN_SHARED_TENANT_BUCKET, FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT, FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT,
  FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER, sharedTenantObjectPrefix, sharedTenantS3Statements,
} from '../lib/deployments/execution/first-open-shared-media.mjs';
import { fixtureAccount, fixtureRegion, sharedInstallFixture } from './fixtures/first-open-shared-install.mjs';

const stacks = Object.fromEntries(Object.entries(WEB_INSTALL_STACKS).filter(([key]) => key === 'platform' || key === 'cell')
  .map(([key, arn]) => [key, { arn, name: arn.split('/')[1] }]));
const scope = { partition: 'aws', account: fixtureAccount, region: fixtureRegion, environment: 'sandbox', stackName: stacks.platform.name };
const dbName = 'techlong-sandbox-control-pg16';
const dbHost = `${dbName}.abcdef.ca-central-1.rds.amazonaws.com`;
const dbResource = `db-${'A'.repeat(24)}`;
const subnetA = 'subnet-44444444';
const subnetB = 'subnet-55555555';
const permanentTags = [{ Key: 'Environment', Value: 'aws-sandbox' }, { Key: 'Purpose', Value: 'platform-permanent-hosting' }];
const mediaDistribution = 'ESYNTHETICMEDIA';
const mediaDns = 'd123456789.cloudfront.net';

function fixtureInputs(native = 'none') {
  const fixture = sharedInstallFixture({ native });
  delete fixture.inputs.network.tenantMediaBucket;
  fixture.inputs.networkEvidenceSha256 = hash(fixture.inputs.network);
  fixture.inputs.handoff.previousGenerationRetirementSha256 = hash({ fixturePreviousGenerationRetired: true });
  delete fixture.inputs.databases.tenantIdentity;
  fixture.inputs.parameters = {};
  return fixture;
}

test('permanent platform accepts one private media bucket only after legacy retirement, with disjoint tenant access', async () => {
  const fixture = fixtureInputs();
  const { request, state } = transport(fixture);
  const provider = createPermanentCloud({ scope, inputs: fixture.inputs, request });
  const stage = await provider.prepareEnvironment();
  const template = stage.stacks.find(item => item.side === 'platform').target;
  const cell = stage.stacks.find(item => item.side === 'cell').target;
  assert.deepEqual(Object.keys(cell.Resources), ['CellCluster']);
  assert.deepEqual(Object.keys(JSON.parse(fixture.inputs.basis.cell).Rules), ['DistinctAvailabilityZones']);
  assert.deepEqual(cell.Parameters, {});
  assert.equal(cell.Rules, undefined);
  assert.ok(!cell.Resources.CellCluster.Properties.Tags.some(tag => tag.Key === 'ExpiresAt'));
  assert.equal(cell.Outputs.CellExpiresAt, undefined);
  const bucket = template.Resources.FirstOpenSharedTenantFiles.Properties;
  assert.equal(bucket.BucketName, FIRST_OPEN_SHARED_TENANT_BUCKET);
  assert.equal(bucket.OwnershipControls.Rules[0].ObjectOwnership, 'BucketOwnerEnforced');
  assert.deepEqual(Object.values(bucket.PublicAccessBlockConfiguration), [true, true, true, true]);
  assert.equal(template.Outputs.FirstOpenPostgresTenantDatabase, undefined);
  const s3Gateway = template.Resources.FirstOpenSharedS3Gateway.Properties.PolicyDocument.Statement;
  assert.deepEqual(s3Gateway.find(item => item.Action === 's3:ListBucket').Condition, { StringLike: { 's3:prefix': 'tenants/*' } });
  const first = 'app_' + 'a'.repeat(32);
  const second = 'app_' + 'b'.repeat(32);
  const image = 'products/2026/12/c28b45da-a87b-4cd2-9782-da183bca67c9.webp';
  const acl = sharedTenantS3Statements(first);
  assert.equal(acl[0].Condition.StringLike['s3:prefix'][0], sharedTenantObjectPrefix(first) + '*');
  assert.ok(acl[1].Resource.endsWith('/' + sharedTenantObjectPrefix(first) + '*'));
  assert.notEqual(acl[1].Resource, sharedTenantS3Statements(second)[1].Resource);
  assert.throws(() => sharedTenantObjectPrefix('../' + first), /INSTANCE_ID_REQUIRED/);
  const viewer = runInNewContext(template.Resources.FirstOpenSharedTenantMediaViewer.Properties.FunctionCode + '\nhandler');
  const product = { uri: '/' + sharedTenantObjectPrefix(first) + image };
  assert.equal(viewer({ request: product }), product);
  for (const uri of ['/' + image, '/' + sharedTenantObjectPrefix(first) + 'private/' + image,
    '/' + sharedTenantObjectPrefix(first) + '%2e%2e/' + image]) {
    assert.equal(viewer({ request: { uri } }).statusCode, 404);
  }
  const legacyCell = structuredClone(cell);
  legacyCell.Resources.CellCluster.Properties.Tags = JSON.parse(fixture.inputs.basis.cell).Resources.CellCluster.Properties.Tags;
  const unrelatedTags = [{ Key: 'Environment', Value: 'aws-sandbox' }, { Key: 'Purpose', Value: 'shared-cell' }];
  state.set(stacks.cell.name, { template: legacyCell, values: {}, status: 'UPDATE_COMPLETE', tags: [...unrelatedTags,
    { Key: 'ExpiresAt', Value: '2026-10-15T16:44:56.246Z' }, { Key: 'CleanupMode', Value: 'supervised-reviewed' },
    { Key: 'DeliveryTrack', Value: 'single-tenant-acceptance' }] });
  const cellUpdate = (await provider.prepareEnvironment()).stacks.find(item => item.side === 'cell');
  assert.equal(cellUpdate.action, 'update');
  assert.deepEqual(cellUpdate.changes, { CellCluster: 'Modify' });
  assert.deepEqual(cellUpdate.tags, [...unrelatedTags, { Key: 'DeliveryTrack', Value: 'platform-permanent-hosting' }]);
  delete fixture.inputs.handoff.previousGenerationRetirementSha256;
  await assert.rejects(provider.prepareEnvironment(), /PREVIOUS_GENERATION_RETIREMENT_REQUIRED/);
});

function transport({ inputs, ingress, replacement = false } = {}) {
  const state = new Map();
  const calls = [];
  let change;
  const ids = {
    FirstOpenPostgresDatabase: dbName, FirstOpenSharedAlb: ingress.albArn,
    FirstOpenSharedTenantFiles: FIRST_OPEN_SHARED_TENANT_BUCKET, FirstOpenSharedTenantMediaDistribution: mediaDistribution,
    FirstOpenSharedApplicationSubnetA: subnetA, FirstOpenSharedApplicationSubnetB: subnetB, CellCluster: ingress.clusterArn,
    FirstOpenSharedWebListenerRule: ingress.httpsListenerArn.replace(':listener/', ':listener-rule/') + '/0000000000000001',
    Cluster: 'techlong-synthetic-platform-cluster',
    Service: `arn:aws:ecs:${fixtureRegion}:${fixtureAccount}:service/techlong-synthetic-platform-cluster/platform-web`,
    TaskDefinition: `arn:aws:ecs:${fixtureRegion}:${fixtureAccount}:task-definition/techlong-sandbox-platform-web-v1:2`,
  };
  const taskArn = `arn:aws:ecs:${fixtureRegion}:${fixtureAccount}:task/techlong-synthetic-platform-cluster/11111111111111111111111111111111`;
  const taskIp = '172.31.48.25';
  const secretVersions = new Map(JSON.parse(inputs.basis.platform).Resources.TaskDefinition.Properties.ContainerDefinitions[0].Secrets
    .map(({ ValueFrom }) => [ValueFrom.split(':').slice(0, 7).join(':'), ValueFrom.split(':')[9]]));
  for (const binding of Object.values(inputs.native?.control.logins ?? {})) secretVersions.set(binding.arn, binding.versionId);
  const faults = { dns: false };
  const platformOutputs = {
    FirstOpenPostgresResourceId: dbResource, FirstOpenPostgresHost: dbHost, FirstOpenPostgresControlDatabase: 'techlong_control',
    FirstOpenSharedVpcId: ingress.vpcId, FirstOpenSharedAlbArn: ingress.albArn, FirstOpenSharedAlbDnsName: ingress.dnsName,
    FirstOpenSharedAlbCanonicalHostedZoneId: ingress.canonicalHostedZoneId, FirstOpenSharedAlbSecurityGroupId: ingress.albSecurityGroupId,
    FirstOpenSharedTenantSecurityGroupId: ingress.tenantSecurityGroupId, FirstOpenSharedHttpsListenerArn: ingress.httpsListenerArn,
    FirstOpenSharedControlListenerArn: ingress.controlListenerArn, FirstOpenSharedWebTargetGroupArn: ingress.webTargetGroupArn,
    [FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT]: FIRST_OPEN_SHARED_TENANT_BUCKET,
    [FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT]: 'https://' + mediaDns,
  };
  const cellOutputs = {
    VpcId: ingress.vpcId, TaskSecurityGroupId: ingress.tenantSecurityGroupId, HttpsListenerArn: ingress.httpsListenerArn,
    ControlListenerArn: ingress.controlListenerArn, FirstOpenPostgresResourceId: dbResource, FirstOpenPostgresHost: dbHost,
    SubnetIds: `${subnetA},${subnetB}`,
  };
  const selected = input => Object.values(stacks).find(stack => [stack.arn, stack.name].includes(input.StackName));
  const binding = id => ids[id] ?? `physical-${id}`;
  const missing = name => Object.assign(new Error(`Stack with id ${name} does not exist`), { code: 'ValidationError' });
  async function request(service, operation, input, region) {
    calls.push([service, operation, input]);
    const active = () => state.get(stacks.platform.name).template;
    if (service === 'ecr' && operation === 'describe-images') {
      const [imageId] = input.imageIds;
      assert.equal(input.registryId, fixtureAccount);
      assert.equal(input.repositoryName, 'techlong-sandbox-platform-web');
      return { imageDetails: [{ registryId: fixtureAccount, repositoryName: input.repositoryName, imageDigest: imageId.imageDigest }] };
    }
    if (service === 'secretsmanager' && operation === 'describe-secret') {
      assert.ok(secretVersions.has(input.SecretId));
      return { ARN: input.SecretId, VersionIdsToStages: { [secretVersions.get(input.SecretId)]: ['AWSCURRENT'] } };
    }
    if (service === 'rds' && operation === 'describe-db-instances') {
      assert.equal(input.DBInstanceIdentifier, dbName);
      return { DBInstances: [{ DBInstanceIdentifier: dbName, DBInstanceStatus: 'available', Engine: 'postgres', EngineVersion: '16.14',
        DBName: 'techlong_control', PubliclyAccessible: false, DeletionProtection: true, StorageEncrypted: true,
        KmsKeyId: inputs.databases.kmsKeyArn, DbiResourceId: dbResource, Endpoint: { Address: dbHost, Port: 5432 },
        DBSubnetGroup: { VpcId: ingress.vpcId, DBSubnetGroupName: binding('FirstOpenPostgresSubnetGroup') },
        VpcSecurityGroups: [{ VpcSecurityGroupId: binding('FirstOpenPostgresSecurityGroup'), Status: 'active' }] }] };
    }
    if (service === 'elbv2' && operation === 'describe-load-balancers') {
      assert.deepEqual(input.LoadBalancerArns, [ingress.albArn]);
      return { LoadBalancers: [{ LoadBalancerArn: ingress.albArn, Type: 'application', Scheme: 'internet-facing', IpAddressType: 'ipv4',
        State: { Code: 'active' }, VpcId: ingress.vpcId, DNSName: ingress.dnsName, CanonicalHostedZoneId: ingress.canonicalHostedZoneId,
        SecurityGroups: [ingress.albSecurityGroupId], AvailabilityZones: [{ SubnetId: subnetA }, { SubnetId: subnetB }] }] };
    }
    if (service === 's3api' && operation === 'get-bucket-location') {
      assert.deepEqual(input, { Bucket: FIRST_OPEN_SHARED_TENANT_BUCKET, ExpectedBucketOwner: fixtureAccount });
      return { LocationConstraint: fixtureRegion };
    }
    if (service === 's3api' && operation === 'get-public-access-block') {
      assert.deepEqual(input, { Bucket: FIRST_OPEN_SHARED_TENANT_BUCKET, ExpectedBucketOwner: fixtureAccount });
      return { PublicAccessBlockConfiguration: {
        BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true,
      } };
    }
    if (service === 'cloudfront' && operation === 'get-distribution') {
      assert.deepEqual(input, { Id: mediaDistribution });
      assert.equal(region, 'us-east-1');
      return { Distribution: { Id: mediaDistribution, Status: 'Deployed', DomainName: mediaDns,
        ARN: `arn:aws:cloudfront::${fixtureAccount}:distribution/${mediaDistribution}`,
        DistributionConfig: { Origins: { Items: [{ DomainName: `${FIRST_OPEN_SHARED_TENANT_BUCKET}.s3.${fixtureRegion}.amazonaws.com`,
          OriginAccessControlId: binding('FirstOpenSharedTenantMediaOrigin') }] },
        DefaultCacheBehavior: { FunctionAssociations: { Items: [{ EventType: 'viewer-request',
          FunctionARN: `arn:aws:cloudfront::${fixtureAccount}:function/${FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER}` }] } } } } };
    }
    if (service === 'ecs') {
      const definition = active().Resources.TaskDefinition.Properties;
      const web = definition.ContainerDefinitions[0];
      if (operation === 'describe-services') {
        assert.deepEqual(input, { cluster: ids.Cluster, services: [ids.Service] });
        return { services: [{ serviceArn: ids.Service, serviceName: 'platform-web', status: 'ACTIVE', launchType: 'FARGATE',
          enableExecuteCommand: false, desiredCount: 1, runningCount: 1, pendingCount: 0, platformVersion: '1.4.0',
          taskDefinition: ids.TaskDefinition, deployments: [{ rolloutState: 'COMPLETED' }],
          loadBalancers: [{ targetGroupArn: ingress.webTargetGroupArn, containerName: 'web', containerPort: 3000 }],
          deploymentConfiguration: { deploymentCircuitBreaker: { enable: true, rollback: true } },
          networkConfiguration: { awsvpcConfiguration: { assignPublicIp: 'ENABLED', subnets: [subnetA, subnetB],
            securityGroups: [binding('FirstOpenPlatformWebSecurityGroup')] } },
        }] };
      }
      if (operation === 'describe-task-definition') {
        assert.deepEqual(input, { taskDefinition: ids.TaskDefinition });
        return { taskDefinition: { taskDefinitionArn: ids.TaskDefinition, status: 'ACTIVE', networkMode: 'awsvpc',
          family: definition.Family, executionRoleArn: definition.ExecutionRoleArn, requiresCompatibilities: ['FARGATE'],
          cpu: definition.Cpu, memory: definition.Memory, containerDefinitions: [{
            image: web.Image, name: 'web', command: web.Command,
            secrets: web.Secrets.map(s => ({ name: s.Name, valueFrom: s.ValueFrom })),
            environment: web.Environment.map(e => ({ name: e.Name, value: e.Value })),
          }],
        } };
      }
      if (operation === 'list-tasks') {
        assert.deepEqual(input, { cluster: ids.Cluster, serviceName: 'platform-web', desiredStatus: 'RUNNING' });
        return { taskArns: [taskArn] };
      }
      if (operation === 'describe-tasks') {
        assert.deepEqual(input, { cluster: ids.Cluster, tasks: [taskArn] });
        return { tasks: [{ taskArn, lastStatus: 'RUNNING', taskDefinitionArn: ids.TaskDefinition,
          containers: [{ lastStatus: 'RUNNING', imageDigest: web.Image.split('@')[1] }],
          attachments: [{ details: [{ name: 'privateIPv4Address', value: taskIp }] }],
        }] };
      }
    }
    if (service === 'elbv2' && operation === 'describe-target-health') {
      assert.deepEqual(input, { TargetGroupArn: ingress.webTargetGroupArn });
      return { TargetHealthDescriptions: [{ Target: { Id: taskIp, Port: 3000 }, TargetHealth: { State: 'healthy' } }] };
    }
    if (service === 'elbv2' && operation === 'describe-rules') {
      assert.deepEqual(input, { RuleArns: [ids.FirstOpenSharedWebListenerRule] });
      return { Rules: [{ RuleArn: ids.FirstOpenSharedWebListenerRule,
        Conditions: [{ Field: 'host-header', HostHeaderConfig: { Values: ['console.sandbox.techlong.cloud'] } }],
        Actions: [{ Type: 'forward', TargetGroupArn: ingress.webTargetGroupArn }],
      }] };
    }
    if (service === 'route53' && operation === 'list-resource-record-sets') {
      assert.equal(input.HostedZoneId, inputs.edge.hostedZoneId);
      assert.equal(input.StartRecordName, 'console.sandbox.techlong.cloud.');
      assert.equal(input.MaxItems, '1');
      return { ResourceRecordSets: [{ Name: input.StartRecordName, Type: 'A', AliasTarget: {
        DNSName: faults.dns ? 'wrong.example.invalid.' : ingress.dnsName + '.', HostedZoneId: ingress.canonicalHostedZoneId,
        EvaluateTargetHealth: true,
      } }] };
    }
    assert.equal(service, 'cloudformation');
    const stack = selected(input);
    assert.ok(stack, `${operation} must be scoped to an exact stack`);
    const current = state.get(stack.name);
    if (operation === 'describe-stacks') {
      if (!current) throw missing(input.StackName);
      const data = stack.name === stacks.platform.name ? platformOutputs : cellOutputs;
      const keys = Object.keys(current.template.Parameters ?? {});
      return { Stacks: [{ StackName: stack.name, StackId: stack.arn, StackStatus: current.status,
        Tags: current.tags, CreationTime: '2026-12-01T21:00:00Z', Parameters: keys.map(ParameterKey => ({
          ParameterKey, ParameterValue: current.values[ParameterKey] ?? current.template.Parameters[ParameterKey].Default ?? 'old-bound-value',
        })), Outputs: Object.entries(data).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })) }] };
    }
    if (operation === 'get-template') {
      assert.equal(input.TemplateStage, 'Original');
      return { TemplateBody: input.ChangeSetName ? change.template : current.template };
    }
    if (operation === 'list-stack-resources') {
      return { StackResourceSummaries: Object.entries(current.template.Resources).map(([LogicalResourceId, resource]) => ({
        LogicalResourceId, ResourceType: resource.Type, PhysicalResourceId: binding(LogicalResourceId), ResourceStatus: 'CREATE_COMPLETE',
      })) };
    }
    if (operation === 'list-change-sets') return { Summaries: [] };
    if (operation === 'create-change-set') {
      const template = JSON.parse(input.TemplateBody);
      const previous = current?.template.Resources ?? {};
      change = { id: `arn:aws:cloudformation:${fixtureRegion}:${fixtureAccount}:changeSet/${input.ChangeSetName}/fixed`, template,
        stackId: stack.arn, execution: 'AVAILABLE', tags: input.Tags, capabilities: input.Capabilities, type: input.ChangeSetType,
        changes: Object.entries(template.Resources).flatMap(([LogicalResourceId, after]) => {
          const before = previous[LogicalResourceId];
          if (before && hash(before) === hash(after)) return [];
          return [{ Type: 'Resource', ResourceChange: { LogicalResourceId, ResourceType: after.Type, Action: before ? 'Modify' : 'Add',
            ...(before && { PhysicalResourceId: binding(LogicalResourceId), Replacement: replacement ? 'True' : 'False' }) } }];
        }), values: { ...current?.values, ...Object.fromEntries(input.Parameters.filter(p => !p.UsePreviousValue)
          .map(p => [p.ParameterKey, p.ParameterValue])) } };
      if (!current) state.set(stack.name, { ...change, status: 'REVIEW_IN_PROGRESS' });
      return { Id: change.id, StackId: stack.arn };
    }
    if (operation === 'describe-change-set') {
      assert.equal(input.ChangeSetName, change.id);
      return { ChangeSetId: change.id, StackId: change.stackId, Status: 'CREATE_COMPLETE', ExecutionStatus: change.execution,
        Tags: change.tags, Capabilities: change.capabilities, Changes: change.changes };
    }
    if (operation === 'execute-change-set') {
      assert.equal(input.DisableRollback, false);
      change.execution = 'EXECUTE_COMPLETE';
      state.set(stack.name, { ...change, status: `${change.type}_COMPLETE` });
      return {};
    }
    assert.fail(`unexpected call ${service} ${operation}`);
  }
  return { state, calls, request, faults };
}

test('permanent CloudFormation adapter creates reviewed stacks from absence and rereads identical stacks without a write', async () => {
  const fixture = fixtureInputs();
  const aws = transport(fixture);
  const cloud = createPermanentCloud({ scope, inputs: fixture.inputs, request: aws.request });
  const original = await cloud.prepareEnvironment();
  assert.deepEqual(original.stacks.map(s => s.action), ['create', 'create']);
  const writes = [];
  const operation = { token: 'fixture-environment', writeOnce: async (id, input, run) => {
    writes.push(id);
    return run(input);
  } };
  await cloud.applyStage(original, operation);
  assert.deepEqual(writes, ['environment/platform/create', 'environment/platform/execute', 'environment/cell/create', 'environment/cell/execute']);
  const inspected = await cloud.inspect();
  assert.equal(inspected.environment.ready, true);
  assert.equal(inspected.environment.rds.resourceId, dbResource);
  assert.equal(inspected.environment.alb.arn, fixture.ingress.albArn);
  const identical = await cloud.prepareEnvironment();
  assert.deepEqual(identical.stacks.map(s => s.action), ['noop', 'noop']);
  await cloud.applyStage(identical, { ...operation, writeOnce: () => assert.fail('identical release must not write') });
});

test('protected RDS preview replacement and non-typed lookup failures stop before execution', async () => {
  const fixture = fixtureInputs();
  const aws = transport({ ...fixture, replacement: true });
  const cloud = createPermanentCloud({ scope, inputs: fixture.inputs, request: aws.request });
  const [platform, cell] = (await cloud.prepareEnvironment()).stacks;
  platform.target.Resources.FirstOpenPostgresDatabase.Properties.DBInstanceClass = 'db.t4g.invalid';
  for (const stage of [platform, cell]) aws.state.set(stage.name, { template: stage.target,
    tags: stage.side === 'platform' ? permanentTags : stage.tags, values: fixture.inputs.parameters[stage.side] ?? {}, status: 'UPDATE_COMPLETE' });
  const update = await cloud.prepareEnvironment();
  assert.equal(update.stacks[0].changes.FirstOpenPostgresDatabase, 'Modify');
  await assert.rejects(cloud.applyStage(update, { token: 'fixture-replacement', writeOnce: (_, __, run) => run() }), /CHANGE_SET_REPLACEMENT/);
  assert.equal(aws.calls.filter(([, method]) => method === 'create-change-set').length, 1);
  assert.equal(aws.calls.filter(([, method]) => method === 'execute-change-set').length, 0);
  const failRead = createPermanentCloud({ scope, inputs: fixture.inputs, request: async () => {
    throw Object.assign(new Error(`Stack with id ${scope.stackName} does not exist`), { code: 'AccessDenied' });
  } });
  await assert.rejects(failRead.prepareEnvironment(), error => error.code === 'AccessDenied');
});

test('native Web publishes the pinned image and independently binds ECS, target health and the actual domain', async () => {
  const fixture = fixtureInputs('disabled');
  const { web: webLogin, stripe: stripeLogin } = fixture.inputs.native.control.logins;
  fixture.inputs.native.control.logins = { web: webLogin, stripe: stripeLogin };
  fixture.inputs.native.evidence.secretBindingsSha256 = hash(fixture.inputs.native.control.logins);
  const aws = transport(fixture);
  const cloud = createPermanentCloud({ scope, inputs: fixture.inputs, request: aws.request });
  const operation = { token: 'fixture-web-environment', async writeOnce(_, __, run) { return run(); } };
  const foundation = await cloud.prepareEnvironment();
  await cloud.applyStage(foundation, operation);
  const platform = aws.state.get(stacks.platform.name);
  platform.template.Resources.TaskDefinition = JSON.parse(fixture.inputs.basis.platform).Resources.TaskDefinition;
  const { environment } = await cloud.inspect();
  const receipt = { evidence: fixture.inputs.native.evidence };
  const web = await cloud.prepareWeb({ environment, receipt });
  assert.equal(web.action, 'update');
  assert.equal(web.image, fixture.inputs.native.release.image);
  assert.deepEqual(Object.keys(web.changes).sort(), ['FirstOpenSharedWebDns', 'Service', 'TaskDefinition']);
  assert.equal(web.changes.TaskDefinition, 'Modify');
  const container = web.target.Resources.TaskDefinition.Properties.ContainerDefinitions[0];
  const runtimePins = new Set([webLogin.arn, stripeLogin.arn]);
  const runtimeSecrets = container.Secrets.filter((secret) => runtimePins.has(secret.ValueFrom.split(':').slice(0, 7).join(':')));
  assert.deepEqual(runtimeSecrets.map(({ Name }) => Name).sort(),
    ['TECHLONG_SAAS_CONTROL_RDS_URL', 'TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB']);
  assert.deepEqual(web.versions.filter(({ arn }) => runtimePins.has(arn)).map(({ arn, version }) => [arn, version]).sort(),
    [[webLogin.arn, webLogin.versionId], [stripeLogin.arn, stripeLogin.versionId]].sort());
  const missingTaskChange = createPermanentCloud({ scope, inputs: fixture.inputs, async request(service, method, input, region) {
    const result = await aws.request(service, method, input, region);
    return method === 'describe-change-set' ? { ...result, Changes: result.Changes.filter(row =>
      row.ResourceChange.LogicalResourceId !== 'TaskDefinition') } : result;
  } });
  const priorExecutions = aws.calls.filter(([, method]) => method === 'execute-change-set').length;
  await assert.rejects(missingTaskChange.applyStage(web, { ...operation, token: 'fixture-web-incomplete' }), /CHANGE_SET_MISSING_WEB_CHANGES/);
  assert.equal(aws.calls.filter(([, method]) => method === 'execute-change-set').length, priorExecutions);
  await cloud.applyStage(web, { ...operation, token: 'fixture-web-release' });
  const actual = await cloud.inspect();
  assert.equal(actual.environment.rds.resourceId, environment.rds.resourceId);
  const result = await cloud.verifyWeb({ stage: web, environment: actual.environment, release: actual.release });
  assert.equal(result.verified, true);
  assert.equal(result.domain, 'console.sandbox.techlong.cloud');
  assert.equal(result.imageDigest, web.image.split('@')[1]);
  assert.equal(result.targetHealthy, true);
  assert.equal(result.dnsAliasVerified, true);
  assert.equal((await cloud.prepareEnvironment()).action, 'noop');
  assert.equal((await cloud.prepareWeb({ environment: actual.environment, receipt })).action, 'noop');
  aws.faults.dns = true;
  await assert.rejects(cloud.verifyWeb({ stage: web, environment: actual.environment, release: actual.release }), /DNS_BINDING/);
});
