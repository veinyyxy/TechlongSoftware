import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlatformDeleteDrain } from '../ops/platform-hosting-deploy-v1/platform-delete-drain.mjs';
import { hash } from '../ops/temporary-idle/environment-cfn.mjs';

const scope = { partition: 'aws', account: '402010193138', region: 'ca-central-1', stackName: 'techlong-sandbox-platform-hosting-v1' };
const regional = service => `arn:aws:${service}:${scope.region}:${scope.account}:`;
const ruleArn = regional('elasticloadbalancing') + 'listener-rule/app/test/alb/listener/rule';
const clusterArn = regional('ecs') + 'cluster/platform';
const serviceArn = regional('ecs') + 'service/platform/web';
const taskDefinitionArn = regional('ecs') + 'task-definition/web:3';
const roleArn = `arn:aws:iam::${scope.account}:role/fixture-release`;
const roleId = 'AROA' + 'A'.repeat(20);
const repository = 'fixture/platform';
const repositoryArn = regional('ecr') + `repository/${repository}`;
const event = { name: 'fixture-legacy-dispatch', eventBusName: 'default', ruleArn: regional('events') + 'rule/fixture-legacy-dispatch' };
const schedule = { Name: 'fixture-legacy', GroupName: 'platform', State: 'ENABLED', ScheduleExpression: 'rate(15 minutes)',
  FlexibleTimeWindow: { Mode: 'OFF' }, Target: { RoleArn: roleArn, Arn: regional('lambda') + 'function:legacy', Input: 'private_fixture' } };
const scheduleArn = regional('scheduler') + 'schedule/platform/fixture-legacy';
const sourceMapping = { UUID: '11111111-2222-3333-4444-555555555555', FunctionArn: schedule.Target.Arn,
  EventSourceArn: regional('sqs') + 'platform-legacy' };
const database = { identifier: 'test-rds', resourceId: `db-${'A'.repeat(24)}`, host: 'test-rds.test.ca-central-1.rds.amazonaws.com',
  database: 'techlong_control', readRole: 'test_reader' };
const conditions = [{ Field: 'host-header', HostHeaderConfig: { Values: ['console.sandbox.techlong.cloud'] } }];
const forward = [{ Type: 'forward', TargetGroupArn: regional('elasticloadbalancing') + 'targetgroup/web/one', Order: 1 }];
const names = ['techlong_control', 'tenant_example_db'];
const empty = { children: '0', ambiguous: '0', running: '0', payments: '0', active: '0', connected: '0',
  databaseNames: [...names, 'postgres', 'rdsadmin', 'template0', 'template1'] };

function fixture({ read = async () => empty, mismatch = false, additionalLegacySources = false,
  scoped = false, skipDatabaseDrain = false } = {}) {
  const config = { deletion: { freeze: { routes: [{ ruleArn }], services: [{ serviceArn, clusterArn }],
    controlDatabase: database, eventRules: [event], publishers: [{ roleArn, roleId, repositories: [repositoryArn] }],
    publicationSourcesSha256: 'a'.repeat(64), waitSeconds: 1 } } };
  if (scoped) config.deletion.inventory = 'scoped';
  if (skipDatabaseDrain) config.deletion.freeze.skipDatabaseDrain = true;
  const object = (id, kind, physicalId, data, observation = {}) => ({ id, kind, physicalId, data, observation,
    ownership: 'exclusive', action: 'delete', region: scope.region });
  const inventory = { objects: [
    object('rule', 'listener-rule', ruleArn, { conditionsSha256: hash(conditions) }, { actionsSha256: hash(forward) }),
    object('service', 'ecs-service', serviceArn, { clusterArn, taskDefinitionArn }, { desiredCount: 1 }),
    object('event', 'event-rule', event.ruleArn, { name: event.name, eventBusName: 'default' }, { state: 'ENABLED' }),
    object('db', 'rds-instance', database.identifier, { host: database.host, dbiResourceId: database.resourceId,
      databases: names.map((name, index) => ({ name, owner: index === 0 ? 'platform' : 'tenant' })) }),
    object('repo', 'ecr-repository', repositoryArn, { repositoryArn }),
  ] };
  if (additionalLegacySources) {
    inventory.objects.push(object('schedule', 'schedule', scheduleArn, { name: schedule.Name, groupName: schedule.GroupName, arn: scheduleArn },
      { state: 'ENABLED' }));
    inventory.objects.push(object('mapping', 'event-source-mapping', sourceMapping.UUID, { functionArn: sourceMapping.FunctionArn,
      eventSourceArn: sourceMapping.EventSourceArn }, { state: 'Enabled' }));
  }
  const filled = { actions: forward, desired: 1, legacy: 'ENABLED', policyText: null, reads: 0, elapsed: 0, dbAbsent: false,
    scheduleState: 'ENABLED', mappingState: 'Enabled', scheduleConfig: schedule };
  const writes = [];
  const request = async (service, action, body, region) => {
    assert.equal(region, scope.region);
    switch (service + '/' + action) {
      case 'elbv2/describe-rules':
        assert.deepEqual(body.RuleArns, [ruleArn]);
        return { Rules: [{ RuleArn: ruleArn, Actions: filled.actions, Conditions: conditions, IsDefault: false }] };
      case 'elbv2/modify-rule':
        assert.equal(body.RuleArn, ruleArn);
        assert.equal(body.Actions[0].FixedResponseConfig.StatusCode, '503');
        filled.actions = body.Actions;
        return {};
      case 'ecs/describe-services':
        assert.deepEqual(body, { cluster: clusterArn, services: [serviceArn] });
        return { services: [{ serviceArn, clusterArn, taskDefinition: taskDefinitionArn, status: 'ACTIVE', serviceName: 'web',
          desiredCount: filled.desired, runningCount: filled.desired, pendingCount: 0 }] };
      case 'ecs/update-service':
        assert.deepEqual(body, { cluster: clusterArn, service: serviceArn, desiredCount: 0 });
        filled.desired = 0;
        return {};
      case 'application-autoscaling/describe-scalable-targets':
        assert.deepEqual(body, { ServiceNamespace: 'ecs', ScalableDimension: 'ecs:service:DesiredCount',
          ResourceIds: ['service/platform/web'] });
        return { ScalableTargets: [] };
      case 'ecs/list-tasks':
        assert.deepEqual(body, { cluster: clusterArn, serviceName: 'web', desiredStatus: 'RUNNING' });
        return { taskArns: [] };
      case 'events/describe-rule':
        assert.deepEqual(body, { Name: event.name, EventBusName: 'default' });
        return { Arn: event.ruleArn, Name: event.name, EventBusName: 'default', State: filled.legacy };
      case 'events/disable-rule':
        assert.deepEqual(body, { Name: event.name, EventBusName: 'default' });
        filled.legacy = 'DISABLED';
        return {};
      case 'lambda/get-event-source-mapping': {
        assert.deepEqual(body, { UUID: sourceMapping.UUID });
        const result = { ...sourceMapping, State: filled.mappingState };
        if (filled.mappingState === 'Disabling') filled.mappingState = 'Disabled';
        return result;
      }
      case 'lambda/update-event-source-mapping':
        assert.deepEqual(body, { UUID: sourceMapping.UUID, Enabled: false });
        filled.mappingState = 'Disabling';
        return {};
      case 'scheduler/get-schedule':
        assert.deepEqual(body, { Name: schedule.Name, GroupName: schedule.GroupName });
        return { ...filled.scheduleConfig, Arn: scheduleArn, State: filled.scheduleState };
      case 'scheduler/update-schedule':
        assert.deepEqual(body, { ...schedule, State: 'DISABLED' });
        filled.scheduleState = 'DISABLED';
        return {};
      case 'iam/get-role':
        assert.deepEqual(body, { RoleName: 'fixture-release' });
        return { Role: { Arn: roleArn, RoleId: roleId } };
      case 'ecr/get-repository-policy':
        assert.deepEqual(body, { registryId: scope.account, repositoryName: repository });
        if (!filled.policyText) throw Object.assign(new Error('absent'), { code: 'RepositoryPolicyNotFoundException' });
        return { registryId: scope.account, repositoryName: repository, policyText: filled.policyText };
      case 'ecr/set-repository-policy':
        assert.equal(body.registryId, scope.account);
        assert.equal(body.repositoryName, repository);
        assert.equal(JSON.parse(body.policyText).Statement[0].Principal, '*');
        filled.policyText = body.policyText;
        return {};
      case 'rds/describe-db-instances':
        assert.equal(body.DBInstanceIdentifier, database.identifier);
        if (filled.dbAbsent) throw Object.assign(new Error('typed absent'), { code: 'DBInstanceNotFound' });
        return { DBInstances: [{ DBInstanceIdentifier: database.identifier, DbiResourceId: mismatch ? 'db-wrong' : database.resourceId,
          Endpoint: { Address: database.host, Port: 5432 }, DBName: database.database, Engine: 'postgres', EngineVersion: '16.14',
          PubliclyAccessible: false, DBInstanceStatus: 'available' }] };
      default: assert.fail('Unexpected AWS API ' + service + '/' + action);
    }
  };
  const adapter = createPlatformDeleteDrain({ config, scope, request, now: () => filled.elapsed,
    pause: async time => { filled.elapsed += time; }, readDatabase: async bound => {
      assert.deepEqual(bound, { region: scope.region, ...database, databaseNames: names });
      return read(++filled.reads);
    } });
  const writeOnce = async (id, _, run) => {
    writes.push(id);
    return run();
  };
  return { inventory, adapter, writeOnce, writes, filled };
}

test('freeze plan uses read-only calls; apply fences exact writes and validates independent drain', async () => {
  const { inventory, adapter, writeOnce, writes, filled } = fixture();
  const plan = await adapter.planDrain(inventory);
  assert.deepEqual(plan.blockers, []);
  assert.equal(filled.reads, 0);
  assert.deepEqual(writes, []);
  const result = await adapter.freezeAndDrain(plan, { writeOnce });
  assert.equal(result.verified, true);
  assert.equal(result.clientSessionsRemaining, 0);
  assert.equal(filled.reads, 3);
  assert.deepEqual(writes, ['drain/route/rule', 'drain/event/event', 'drain/publisher/repo', 'drain/service/service']);
  await adapter.freezeAndDrain(plan, { writeOnce: () => assert.fail('confirmed existing fences must never be resent') });
});

test('an explicit scoped skip records unobserved SQL activity while fencing services and binding the RDS', async () => {
  const legacy = fixture({ skipDatabaseDrain: true });
  await assert.rejects(legacy.adapter.planDrain(legacy.inventory), /SCOPED_DELETION_REQUIRED_TO_SKIP_SQL_DRAIN/);
  const { inventory, adapter, writeOnce, writes, filled } = fixture({ scoped: true, skipDatabaseDrain: true,
    read: async () => assert.fail('SQL connection must be skipped') });
  const plan = await adapter.planDrain(inventory);
  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.skipDatabaseDrain, true);
  const drained = await adapter.freezeAndDrain(plan, { writeOnce });
  assert.equal(drained.databaseConnected, false);
  assert.equal(drained.activitySkipped, true);
  assert.equal(drained.clientSessionsRemaining, undefined);
  assert.ok(writes.includes('drain/service/service'));
  const target = inventory.objects.find(item => item.id === 'db');
  const retired = await adapter.verifyRetirementDatabase(plan, target);
  assert.equal(retired.verified, true);
  assert.equal(retired.activitySkipped, true);
  assert.equal(filled.reads, 0);
  await assert.rejects(adapter.verifyRetirementDatabase(plan, { ...target,
    data: { ...target.data, dbiResourceId: 'db-WRONG' } }), /DELETION_RDS_FINAL_DATABASE_SCOPE/);
});

test('a changed database or unknown child result cannot reach the ECS write', async () => {
  const wrong = fixture({ mismatch: true });
  const unbound = await wrong.adapter.planDrain(wrong.inventory);
  assert.deepEqual(unbound.blockers.map(row => row.code), ['DELETION_DRAIN_DB_TARGET_CHANGED']);
  await assert.rejects(wrong.adapter.freezeAndDrain(unbound, { writeOnce: wrong.writeOnce }), /PLAN_HAS_BLOCKERS/);
  assert.deepEqual(wrong.writes, []);
  const pending = fixture({ read: async () => ({ ...empty, ambiguous: '1' }) });
  const plan = await pending.adapter.planDrain(pending.inventory);
  await assert.rejects(pending.adapter.freezeAndDrain(plan, { writeOnce: pending.writeOnce }), /DELETION_DRAIN_LIVE_OR_UNKNOWN_ACTIVITY/);
  assert.equal(pending.writes.includes('drain/service/service'), false);
  assert.equal(pending.filled.desired, 1);
  const external = fixture({ read: async () => ({ ...empty, databaseNames: [...empty.databaseNames, 'unreviewed_external_db'] }) });
  const externalPlan = await external.adapter.planDrain(external.inventory);
  await assert.rejects(external.adapter.freezeAndDrain(externalPlan, { writeOnce: external.writeOnce }), /CATALOG_OUTSIDE_APPROVAL/);
  assert.deepEqual(external.writes, []);
});

test('resume after typed RDS deletion only continues when all approved runtime still reads fenced or absent', async () => {
  const { inventory, adapter, writeOnce, filled } = fixture();
  const plan = await adapter.planDrain(inventory);
  await adapter.freezeAndDrain(plan, { writeOnce });
  filled.dbAbsent = true;
  const resumedInventory = { objects: inventory.objects.filter(item => item.id !== 'db') };
  const noWrite = () => assert.fail('RDS-absent resume must only read already fenced runtime');
  const resumed = await adapter.freezeAndDrain(plan, { writeOnce: noWrite, inventory: resumedInventory });
  assert.equal(resumed.verified, true);
  assert.equal(resumed.status, 'RDS_ABSENT_AND_RUNTIME_FENCED_OR_ABSENT');
  assert.equal(filled.reads, 3);
  await assert.rejects(adapter.freezeAndDrain(plan, { writeOnce: noWrite, inventory }), /DB_ABSENCE_CONFLICT/);
  filled.desired = 1;
  await assert.rejects(adapter.freezeAndDrain(plan, { writeOnce: noWrite, inventory: resumedInventory }), /SOURCE_UNVERIFIED_AFTER_DB_EXIT/);
});

test('legacy scheduler and Lambda mapping preserve the approved scope while stopping writes', async () => {
  const { inventory, adapter, writeOnce, writes, filled } = fixture({ additionalLegacySources: true });
  const plan = await adapter.planDrain(inventory);
  assert.deepEqual(plan.blockers, []);
  assert.doesNotMatch(JSON.stringify(plan), /private_fixture/);
  assert.equal((await adapter.freezeAndDrain(plan, { writeOnce })).verified, true);
  assert.ok(writes.includes('drain/schedule/schedule'));
  assert.ok(writes.includes('drain/mapping/mapping'));
  filled.scheduleConfig = { ...schedule, ScheduleExpression: 'rate(1 minute)' };
  await assert.rejects(adapter.freezeAndDrain(plan, { writeOnce: () => assert.fail('changed scope must not write') }),
    /DELETION_DRAIN_SCHEDULE_CHANGED/);
});

test('immediately before this RDS deletion an independent read detects reappeared clients', async () => {
  const options = fixture({ read: async invocation => invocation > 4 ? { ...empty, connected: '1' } : empty });
  const { inventory, adapter, writeOnce } = options;
  const plan = await adapter.planDrain(inventory);
  assert.equal((await adapter.freezeAndDrain(plan, { writeOnce })).verified, true);
  const exact = inventory.objects.find(item => item.id === 'db');
  const final = await adapter.verifyRetirementDatabase(plan, exact);
  assert.equal(final.verified, true);
  assert.equal(final.databaseNamesSha256, hash(names));
  await assert.rejects(adapter.verifyRetirementDatabase(plan, { ...exact, physicalId: 'other-rds' }), /FINAL_DATABASE_SCOPE/);
  await assert.rejects(adapter.verifyRetirementDatabase(plan, exact), /FINAL_ACTIVITY_UNCONFIRMED/);
});
