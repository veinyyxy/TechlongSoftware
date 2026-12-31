import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hash } from '../../ops/temporary-idle/environment-cfn.mjs';
import { OWNER_TAG, readPermanentTarget } from '../../ops/platform-hosting-deploy-v1/permanent-target.mjs';
import { deriveTenantRuntimeSecretName } from '../../lib/deployments/execution/tenant-database.ts';
import { sharedRdsTenantNames } from '../../lib/deployments/execution/first-open-shared-rds.mjs';
import { sharedTenantObjectPrefix } from '../../lib/deployments/execution/first-open-shared-media.mjs';
import { renderFirstOpenTenantExecutionStack, renderFirstOpenTenantMediaStack } from '../../ops/platform-hosting-v1/first-open-tenant-media.ts';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../../ops/platform-hosting-deploy-v1/delete-platform.mjs', import.meta.url));
const adapter = fileURLToPath(new URL('./tenant-retirement-aws.mjs', import.meta.url));
const tags = record => Object.entries(record).map(([Key, Value]) => ({ Key, Value }));

function projectOrder(target, environment, tenant, index) {
  const { binding, bindingSha256, workloadTemplate: template, workloadTags, approvedScope } = tenant.retirement;
  const { instanceId, executionId, tenantStackId, tenantServiceArn } = tenant;
  assert.equal(hash(binding), bindingSha256);
  assert.equal(binding.selection.instanceId, instanceId);
  const { jobId, workspaceId, ...scope } = approvedScope;
  assert.equal(binding.selection.jobId, jobId);
  assert.equal(binding.selection.workspaceId, workspaceId);
  assert.deepEqual(binding.scope, scope);
  assert.equal(scope.appInstanceId, instanceId);
  assert.equal(binding.scope.environmentId, environment.environmentId);
  assert.equal(hash(template), binding.management.stack.templateSha256);
  assert.equal(tenantServiceArn.split('/').at(-1), template.Resources.TenantService.Properties.ServiceName);
  const { deploymentId } = binding.scope;
  const workload = {
    tenant: instanceId, template,
    stack: { StackId: tenantStackId, StackName: tenantStackId.split('/')[1], RoleARN: environment.cloudFormationRoleArn,
      EnableTerminationProtection: false, StackStatus: 'CREATE_COMPLETE', Tags: tags(workloadTags) },
    resources: [{ LogicalResourceId: 'TenantService', ResourceType: 'AWS::ECS::Service', PhysicalResourceId: tenantServiceArn }],
  };
  const taskDefinition = `arn:aws:ecs:${environment.region}:${environment.account}:task-definition/${instanceId}:1`;
  if (template.Resources.TenantTaskDefinition) {
    workload.resources.push({ LogicalResourceId: 'TenantTaskDefinition', ResourceType: 'AWS::ECS::TaskDefinition', PhysicalResourceId: taskDefinition });
  }
  workload.service = { serviceArn: tenantServiceArn, clusterArn: environment.ingress.clusterArn, taskDefinition, status: 'ACTIVE' };
  const fence = binding.management.fence;
  const { resourceFence: { identity, ownershipMarker } } = fence;
  const mediaAccess = binding.inspector.sampling.persistence.mediaAccess;
  const prefix = sharedTenantObjectPrefix(instanceId);
  assert.deepEqual({ bucket: tenant.mediaBucket, prefix: tenant.mediaPrefix }, { bucket: environment.mediaBucket, prefix });
  assert.equal(binding.inspector.sampling.persistence.keyPrefix, prefix);
  const app = binding.applicationSecret;
  const media = renderFirstOpenTenantMediaStack(environment, fence, target.firstOpen.installation.mediaRoleBoundaryArn);
  const execution = renderFirstOpenTenantExecutionStack({
    environment, fence, boundaryArn: target.firstOpen.installation.tenantExecutionRoleBoundaryArn, applicationSecret: app,
  });
  const mediaStackId = `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/${media.stackName}/00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
  const stacks = { [tenantStackId]: workload };
  const roles = {}, rolePolicies = {};
  for (const [plan, receipt, id] of [[media, mediaAccess, mediaStackId], [execution, binding.tenantExecution, binding.tenantExecution.stackId]]) {
    const [logicalId, { Properties }] = Object.entries(plan.template.Resources)[0];
    const [policy] = Properties.Policies;
    assert.equal(plan.roleArn, receipt.roleArn);
    assert.equal(hash(policy.PolicyDocument), receipt.policyDocumentSha256);
    roles[plan.roleName] = {
      Arn: plan.roleArn, RoleName: plan.roleName, RoleId: receipt.roleId, Tags: tags(plan.tags),
      PermissionsBoundary: { PermissionsBoundaryArn: Properties.PermissionsBoundary, PermissionsBoundaryType: 'PermissionsBoundaryPolicy' },
      AssumeRolePolicyDocument: Properties.AssumeRolePolicyDocument,
    };
    rolePolicies[plan.roleName] = policy;
    stacks[id] = {
      tenant: instanceId, roleName: plan.roleName, template: plan.template,
      stack: { StackId: id, StackName: plan.stackName, RoleARN: environment.cloudFormationRoleArn, Tags: tags(plan.tags),
        EnableTerminationProtection: false, StackStatus: 'CREATE_COMPLETE',
        Outputs: [{ OutputKey: 'RoleArn', OutputValue: plan.roleArn }, { OutputKey: 'RoleId', OutputValue: receipt.roleId }] },
      resources: [{ LogicalResourceId: logicalId, ResourceType: 'AWS::IAM::Role', PhysicalResourceId: plan.roleName }],
    };
  }
  const db = binding.management.target;
  assert.equal(db.database, tenant.tenantDatabase);
  assert.equal(app.arn, tenant.runtimeSecretArn);
  const comment = (name, type) => JSON.stringify({
    schemaVersion: 1, kind: `techlong_tenant_${type}`, ownershipMarker,
    marker: { ownershipMarker, stableIdentityHash: identity.stableIdentityHash, resourceGeneration: 1,
      ownerDeploymentId: deploymentId, externalOperationHash: fence.operationHash, externalOperationMarker: fence.marker,
      name, lifecycleState: 'reserved' },
  });
  const names = sharedRdsTenantNames(identity.stableIdentityHash);
  const ownerOid = 28000 + index * 3;
  const pg = { database: { name: db.database, oid: db.databaseOid, ownerOid: String(ownerOid), open: true,
    canSetOwner: true, clients: 0, comment: comment(db.database, 'database') },
  roles: [names.managementRole, names.applicationRole, names.inspectorRole]
    .map((name, i) => ({ name, oid: String(ownerOid + i), clients: 0, manageable: true, comment: comment(name, 'role') })) };
  const secret = { ARN: app.arn, Name: deriveTenantRuntimeSecretName(fence.resourceFence),
    Tags: tags({ ManagedBy: 'techlong-deployment-worker', SecretSchema: 'techlong-runtime-management-tls-v1',
      ResourceGeneration: '1', OwnershipMarker: ownershipMarker }),
    VersionIdsToStages: { [app.versionId]: ['AWSCURRENT'] } };
  const control = { instanceId, status: 'active', source: 'payment_success', environment,
    environmentId: environment.environmentId, workspaceId, deploymentId, executionId, workloadId: tenantStackId,
    binding, bindingSha256, environmentBindingSha256: hash(environment), eligible: true, image: environment.tenantImage };
  return { control, prefix, stacks, roles, rolePolicies, pg, secret,
    object: { Key: prefix + 'offline-media.png', VersionId: `media-version-${index}` } };
}

function cohortState(state, cohort) {
  const keys = cohort.map(({ control }) => control.instanceId);
  const shared = Object.fromEntries(Object.entries(state.stacks).filter(([, row]) => !row.tenant));
  return {
    shared, rds: state.rds, bucket: state.bucket, coordinationTableId: state.coordinationTableId,
    stacks: Object.fromEntries(Object.entries(state.stacks).filter(([, row]) => keys.includes(row.tenant))),
    catalogs: keys.map(key => state.survivingDatabases[key]),
    roles: cohort.flatMap(order => Object.keys(order.roles).map(name => [state.roles[name], state.rolePolicies[name]])),
    secrets: cohort.map(({ secret }) => state.secrets[secret.ARN]),
    objects: state.objects.filter(object => cohort.some(({ prefix }) => object.Key.startsWith(prefix))),
  };
}

export async function runDynamicTenantRetirement(t, { target: targetInput, environment, tenant, survivors, wholePlatform = false }) {
  const targetDocument = { ...targetInput, mode: 'update', stackIds: { platform: environment.platformStackId, cell: environment.cellStackId },
    deletion: { principalArn: environment.cleanupCallerArn } };
  const target = readPermanentTarget(targetDocument);
  const [subject, ...other] = [tenant, ...survivors].map((order, index) => projectOrder(target, environment, order, index));
  if (wholePlatform) assert.ok(other.length <= 3);
  else assert.equal(other.length, 2);
  assert.equal(new Set([subject, ...other].map(order => order.control.instanceId)).size, 1 + other.length);
  const parentStacks = Object.fromEntries(Object.entries(targetDocument.stackIds).map(([side, StackId]) => [StackId, {
    stack: { StackId, StackName: target.names[side], ...(target.roles[side] && { RoleARN: target.roles[side] }), StackStatus: 'CREATE_COMPLETE',
      Tags: tags({ [OWNER_TAG]: target.owner }), Outputs: [{ OutputKey: 'FirstOpenPostgresResourceId', OutputValue: environment.rds.resourceId }] },
  }]));
  const all = [subject, ...other];
  assert.equal(new Set(all.map(order => order.pg.database.oid)).size, all.length);
  const state = {
    stacks: Object.assign(parentStacks, ...all.map(order => order.stacks)), roles: Object.assign({}, ...all.map(order => order.roles)),
    rolePolicies: Object.assign({}, ...all.map(order => order.rolePolicies)),
    secrets: Object.fromEntries(all.map(order => [order.secret.ARN, order.secret])), objects: all.map(order => order.object),
    retiringDatabase: subject.pg.database.name, pg: subject.pg, row: subject.control,
    survivingDatabases: Object.fromEntries(other.map(order => [order.control.instanceId, order.pg])),
    bucket: environment.mediaBucket, prefix: subject.prefix, coordinationTableId: target.coordinationTableId, locks: {}, writes: [],
    rds: { DBInstanceIdentifier: environment.rds.identifier, DBInstanceArn: `arn:aws:rds:${environment.region}:${environment.account}:db:${environment.rds.identifier}`,
      DbiResourceId: environment.rds.resourceId, DBInstanceStatus: 'available', DBName: 'techlong_control', Engine: 'postgres',
      EngineVersion: '16.14', PubliclyAccessible: false, DBSubnetGroup: { VpcId: target.network.vpcId },
      Endpoint: { Address: environment.rds.host, Port: 5432 } },
  };
  const initial = structuredClone(cohortState(state, other));
  const dir = await mkdtemp(join(tmpdir(), 'dynamic-tenant-retirement-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const provider = join(dir, 'provider.json'), config = join(dir, 'deploy.json'), planPath = join(dir, 'plan.json');
  const read = async () => JSON.parse(await readFile(provider, 'utf8'));
  const save = data => writeFile(provider, JSON.stringify(data));
  await save(state);
  await writeFile(config, JSON.stringify({ target: targetDocument, scope: target.scope, coordinationTableId: target.coordinationTableId }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|WINDIR|PATH|TEMP|TMP)$/i.test(key)));
  async function run(command, args, expected = 0) {
    const result = await exec(process.execPath, ['--experimental-strip-types', cli, 'tenant', tenant.instanceId,
      command, '--config', config, '--offline-adapter', adapter, ...args], {
      env: { ...env, TECHLONG_TEST_TENANT_RETIREMENT_STATE: provider }, windowsHide: true,
    }).then(result => ({ ...result, code: 0 }), error => error);
    assert.equal(result.code, expected, result.stdout || result.stderr);
    return JSON.parse(result.stdout);
  }
  const preview = await run('plan', ['--out', planPath]);
  assert.equal(preview.manifest.details.blocked, false);
  assert.equal(preview.manifest.details.exact.instanceId, tenant.instanceId);
  assert.deepEqual((await read()).writes, []);
  const apply = expected => run('apply', ['--plan', planPath, '--approve', preview.sha256], expected);
  const pending = await apply(2);
  assert.equal(pending.code, 'TENANT_RETIREMENT_SECRET_RECOVERY_PENDING');
  const after = await read();
  assert.deepEqual(cohortState(after, other), initial);
  assert.deepEqual(after.pg, { database: null, roles: [] });
  assert.ok(after.secrets[subject.secret.ARN].DeletedDate);
  assert.ok(Object.keys(subject.stacks).every(id => !after.stacks[id]));
  assert.ok(!after.objects.some(object => object.Key.startsWith(subject.prefix)));
  // Emulate Secrets Manager's recovery window expiring. The second execution
  // reads absence through the same SDK port and reconciles using the same plan.
  delete after.secrets[subject.secret.ARN];
  await save(after);
  const finished = await apply(0);
  assert.equal(finished.status, 'TENANT_RETIRED');
  const result = await read();
  assert.deepEqual(cohortState(result, other), initial);
  const resourceWrites = result.writes.filter(row => !row.action.startsWith('dynamodb:'));
  assert.equal(resourceWrites.filter(row => row.action === 'cloudformation:delete-stack').length, 3);
  assert.equal(resourceWrites.filter(row => row.action === 'secretsmanager:delete-secret').length, 1);
  assert.equal(resourceWrites.filter(row => row.action === 's3api:delete-object').length, 1);
  assert.equal(resourceWrites.filter(row => row.action === 'postgres:drop').length, 1);
  assert.ok(resourceWrites.every(({ action, input }) => action === 'cloudformation:delete-stack' ? Object.hasOwn(subject.stacks, input.StackName) :
    action === 'secretsmanager:delete-secret' ? input.SecretId === subject.secret.ARN :
      action === 's3api:delete-object' ? input.Key.startsWith(subject.prefix) :
        action.startsWith('postgres:') ? input.database === subject.pg.database.name : action.startsWith('control:') &&
          input?.instanceId === tenant.instanceId));
  await apply(0);
  assert.deepEqual((await read()).writes.filter(row => !row.action.startsWith('dynamodb:')), resourceWrites);
  return { outcome: finished.status, tenantOnlyWrites: resourceWrites.length, otherTenantWrites: 0, sharedResourceWrites: 0,
    ...(wholePlatform && { retiredStacks: Object.values(subject.stacks).map(row => row.stack) }) };
}
