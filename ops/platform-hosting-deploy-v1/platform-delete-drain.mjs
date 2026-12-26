import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { readRdsControlDatabaseTarget, rdsControlPoolOptions } from '../../db/postgres-rds.ts';
import { hash } from '../temporary-idle/environment-cfn.mjs';
import { errorCode, requireState } from './permanent-cli.mjs';
import { checkRdsCaBytes } from '../platform-hosting-v1/rds-ca.mjs';

const frozenActions = [{ Type: 'fixed-response', Order: 1,
  FixedResponseConfig: { StatusCode: '503', ContentType: 'text/plain', MessageBody: 'Service retired' } }];
const block = (id, code) => ({ id, code, blocking: true });
const regionalArn = (scope, service, region, name) => `arn:${scope.partition}:${service}:${region}:${scope.account}:${name}`;
const digest = /^[a-f0-9]{64}$/;
const iamName = /^[\w+=,.@-]{1,64}$/;
const identifier = /^[a-z][a-z0-9-]{0,62}$/;
const providerDatabases = new Set(['postgres', 'rdsadmin', 'template0', 'template1']);
const scheduleFields = ['Name', 'GroupName', 'ScheduleExpression', 'ScheduleExpressionTimezone', 'StartDate', 'EndDate',
  'FlexibleTimeWindow', 'Target', 'KmsKeyArn', 'Description', 'ActionAfterCompletion'];
const codeOf = error => error?.providerCode ?? error?.code ?? error?.name;
const sorted = values => [...values].sort();

function only(rows, code) {
  requireState(Array.isArray(rows) && rows.length === 1, code);
  return rows[0];
}

function frozenRule(actions) {
  return actions?.length === 1 && actions[0].Type === 'fixed-response' && (actions[0].Order ?? 1) === 1 &&
    hash(actions[0].FixedResponseConfig ?? null) === hash(frozenActions[0].FixedResponseConfig);
}

function policyDocument(source) {
  if (source && typeof source === 'object') return source;
  if (typeof source !== 'string') return null;
  return JSON.parse(source.startsWith('{') ? source : decodeURIComponent(source));
}

export async function nativeReadOnlyDrain(database, region, caSha256) {
  requireState(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'DELETION_DRAIN_TLS');
  const connection = readRdsControlDatabaseTarget({ AWS_REGION: region,
    TECHLONG_SAAS_CONTROL_RDS_HOST: database.host, TECHLONG_SAAS_CONTROL_RDS_DATABASE: database.database,
    TECHLONG_SAAS_CONTROL_RDS_URL: process.env.TECHLONG_PLATFORM_DELETE_CONTROL_RDS_URL });
  requireState(connection.user === database.readRole, 'DELETION_DRAIN_DB_LOGIN');
  const ca = caSha256 ? await readFile(process.env.TECHLONG_PLATFORM_RDS_CA_FILE, 'utf8') :
    await readFile(new URL('../platform-hosting-v1/amazon-rds-ca-central-1.crt', import.meta.url), 'utf8');
  if (caSha256) checkRdsCaBytes(ca, { region, expectedSha256: caSha256 });
  const { Client } = createRequire(import.meta.url)('pg');
  const client = new Client({ ...rdsControlPoolOptions(connection, ca), application_name: 'techlong-platform-delete-readonly',
    statement_timeout: 10000, query_timeout: 12000, idle_in_transaction_session_timeout: 12000,
    options: '-c search_path=pg_catalog,public' });
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL row_security = off');
    const identity = only((await client.query(`SELECT current_database() AS database, session_user AS login, current_user AS role,
      current_setting('server_version_num') AS version, current_setting('transaction_read_only') AS read_only,
      pg_catalog.pg_is_in_recovery() AS recovery, pg_catalog.inet_server_port() AS port,
      pg_catalog.pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS activity_visible,
      (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()) AS tls`)).rows, 'DELETION_DRAIN_DB_IDENTITY');
    requireState(identity.database === database.database && identity.login === database.readRole && identity.role === database.readRole &&
      identity.version === '160014' && identity.read_only === 'on' && identity.recovery === false && identity.port === 5432 &&
      identity.activity_visible === true && identity.tls === true, 'DELETION_DRAIN_DB_IDENTITY');
    const catalog = (await client.query(`SELECT n.nspname AS schema, c.relname AS name
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema')
        AND n.nspname NOT LIKE 'pg_toast%' ORDER BY n.nspname,c.relname`)).rows;
    const exists = table => catalog.some(row => row.schema === 'public' && row.name === table);
    const required = ['first_open_executions', 'deployment_jobs', 'payment_webhook_events', 'payment_checkout_sessions', 'subscription_purchase_orders'];
    const complete = required.every(exists);
    const emptyPartialTables = new Set();
    if (!complete) {
      for (const table of required.filter(exists)) {
        const result = only((await client.query(`SELECT count(*)::text AS rows FROM public.${table}`)).rows,
          'DELETION_DRAIN_PARTIAL_TABLE_READ');
        requireState(/^\d+$/.test(result.rows), 'DELETION_DRAIN_PARTIAL_TABLE_READ');
        if (result.rows === '0') emptyPartialTables.add(table);
      }
    }
    const has = table => exists(table) && !emptyPartialTables.has(table);
    const count = (table, condition = '') => has(table) ? `(SELECT count(*) FROM public.${table} ${condition})` : '0';
    const childCount = count('first_open_executions', `WHERE dispatch_kind = 'web_child' AND dispatch_outcome = 'acknowledged' AND dispatch_child_exit_at IS NULL`);
    const ambiguousCount = has('first_open_executions') && has('deployment_jobs') ? `(SELECT count(*) FROM public.first_open_executions e JOIN public.deployment_jobs j ON j.id = e.job_id
        WHERE e.dispatch_started_at IS NOT NULL AND (e.dispatch_outcome IS NULL OR e.dispatch_outcome = 'unknown' OR
          (e.dispatch_kind IS NULL AND e.dispatch_outcome = 'acknowledged' AND j.status NOT IN ('succeeded','canceled','dead_letter'))))`
      : count('first_open_executions');
    // These are the dispatch-store's durable child launch and exit fields. Deliberately
    // distinguish an unknown launch from an acknowledged child that has not exited.
    const counts = only((await client.query(`WITH client AS (
      SELECT state FROM pg_catalog.pg_stat_activity AS a WHERE a.backend_type = 'client backend'
        AND a.pid <> pg_catalog.pg_backend_pid() AND (a.usename = 'rdsadmin' AND a.datname = 'rdsadmin'
          AND (a.client_addr IS NULL OR a.client_addr <<= '127.0.0.0/8'::inet OR a.client_addr = '::1'::inet)) IS NOT TRUE
    ) SELECT
      (${childCount})::text AS children,
      (${ambiguousCount})::text AS ambiguous,
      (${count('deployment_jobs', "WHERE status = 'running'")})::text AS running,
      (${count('payment_webhook_events', "WHERE processing_status = 'pending'")} +
        ${count('payment_checkout_sessions', "WHERE status IN ('creating','open') AND (expires_at IS NULL OR expires_at > (extract(epoch FROM clock_timestamp()) * 1000)::bigint)")} +
        ${count('subscription_purchase_orders', "WHERE status = 'checkout_pending' AND (expires_at IS NULL OR expires_at > (extract(epoch FROM clock_timestamp()) * 1000)::bigint)")})::text AS payments,
      (SELECT count(*)::text FROM client WHERE state IS DISTINCT FROM 'idle') AS active,
      (SELECT count(*)::text FROM client) AS connected`)).rows, 'DELETION_DRAIN_DB_COUNTS');
    const { rows } = await client.query('SELECT datname AS name FROM pg_catalog.pg_database ORDER BY datname');
    await client.query('ROLLBACK');
    return { ...counts, databaseNames: rows.map(row => row.name),
      catalogTables: catalog.length, schemaState: complete ? 'initialized' : catalog.length === 0 ? 'empty' : 'partial' };
  } catch {
    throw new Error('DELETION_DRAIN_DB_READBACK');
  } finally {
    await client.end().catch(() => {});
  }
}

export function createPlatformDeleteDrain({ config, scope, request, readDatabase = nativeReadOnlyDrain, now = Date.now, pause = sleep }) {
  const names = Object.freeze({ routes: 'listener-rule', services: 'ecs-service', events: 'event-rule', databases: 'rds-instance' });
  const call = (target, service, operation, input) => request(service, operation, input, target.region);

  async function publisherIdentity(pin) {
    const { Role } = await call({ region: scope.region }, 'iam', 'get-role', { RoleName: pin.roleArn.split('/').at(-1) });
    requireState(Role?.Arn === pin.roleArn && Role.RoleId === pin.roleId, 'DELETION_DRAIN_ROLE_CHANGED');
  }

  async function readRepositoryPolicy(target, input) {
    const { registryId, repositoryName } = input;
    try {
      const reply = await call(target, 'ecr', 'get-repository-policy', { registryId, repositoryName });
      requireState(reply.registryId === registryId && reply.repositoryName === repositoryName, 'DELETION_DRAIN_REPO_POLICY_SCOPE');
      const document = policyDocument(reply.policyText);
      requireState(document && Array.isArray(document.Statement), 'DELETION_DRAIN_REPO_POLICY_SHAPE');
      return document;
    } catch (error) {
      if (codeOf(error) === 'RepositoryPolicyNotFoundException') return null;
      throw error;
    }
  }

  async function observation(item) {
    if (item.kind === 'route') {
      const rule = only((await call(item, 'elbv2', 'describe-rules', { RuleArns: [item.physicalId] })).Rules, 'DELETION_DRAIN_RULE_COUNT');
      requireState(rule.RuleArn === item.physicalId && !rule.IsDefault && hash(rule.Conditions) === item.conditionsSha256, 'DELETION_DRAIN_RULE_CHANGED');
      return frozenRule(rule.Actions) ? 'stopped' : hash(rule.Actions) === item.actionsSha256 ? 'unchanged' : 'changed';
    }
    if (item.kind === 'listener') {
      const row = await readListener(item);
      return frozenRule(row.DefaultActions) ? 'stopped' : hash(row.DefaultActions) === item.actionsSha256 ? 'unchanged' : 'changed';
    }
    if (item.kind === 'event') {
      const rule = await call(item, 'events', 'describe-rule', item.input);
      requireState(rule.Arn === item.physicalId && rule.Name === item.input.Name && (rule.EventBusName ?? 'default') === item.input.EventBusName,
        'DELETION_DRAIN_EVENT_CHANGED');
      return rule.State === 'DISABLED' ? 'stopped' : rule.State === item.originalState ? 'unchanged' : 'changed';
    }
    if (item.kind === 'mapping') {
      const row = await call(item, 'lambda', 'get-event-source-mapping', { UUID: item.physicalId });
      requireState(row.UUID === item.physicalId && row.FunctionArn === item.functionArn && row.EventSourceArn === item.eventSourceArn,
        'DELETION_DRAIN_EVENT_SOURCE_CHANGED');
      if (row.State === 'Disabling') return 'pending';
      return row.State === 'Disabled' ? 'stopped' : row.State === item.originalState ? 'unchanged' : 'changed';
    }
    if (item.kind === 'schedule') {
      const row = await readSchedule(item);
      requireState(hash(scheduleUpdate(row)) === item.inputSha256, 'DELETION_DRAIN_SCHEDULE_CHANGED');
      return row.State === 'DISABLED' ? 'stopped' : 'unchanged';
    }
    if (item.kind === 'publisher') {
      const observed = hash(await readRepositoryPolicy(item, item.input));
      if (observed === item.resultingPolicySha256) return 'stopped';
      for (const publisher of item.publishers) await publisherIdentity(publisher);
      return observed === item.originalPolicySha256 ? 'unchanged' : 'changed';
    }
    const data = await call(item, 'ecs', 'describe-services', { cluster: item.input.cluster, services: [item.physicalId] });
    if (data.services?.length === 0 && data.failures?.length === 1 && data.failures[0].arn === item.physicalId &&
      data.failures[0].reason === 'MISSING') return 'absent';
    const service = only(data.services, 'DELETION_DRAIN_SERVICE_COUNT');
    requireState(!data.failures?.length && service.serviceArn === item.physicalId && service.clusterArn === item.input.cluster &&
      service.taskDefinition === item.taskDefinitionArn, 'DELETION_DRAIN_SERVICE_CHANGED');
    if (service.status === 'INACTIVE' && service.desiredCount === 0 && service.runningCount === 0 && service.pendingCount === 0) return 'absent';
    requireState(service.status === 'ACTIVE', 'DELETION_DRAIN_SERVICE_CHANGED');
    const resourceId = `service/${item.input.cluster.split('/').at(-1)}/${item.physicalId.split('/').at(-1)}`;
    const scaling = await call(item, 'application-autoscaling', 'describe-scalable-targets', {
      ServiceNamespace: 'ecs', ScalableDimension: 'ecs:service:DesiredCount',
      ResourceIds: [resourceId],
    });
    requireState(!scaling.NextToken && Array.isArray(scaling.ScalableTargets) && scaling.ScalableTargets.length <= 1 &&
      scaling.ScalableTargets.every(target => target.ResourceId === resourceId && target.MinCapacity === 0 &&
      ['DynamicScalingInSuspended', 'DynamicScalingOutSuspended', 'ScheduledScalingSuspended']
        .every(key => target.SuspendedState?.[key] === true)), 'DELETION_DRAIN_EXTERNAL_SCALING_ACTIVE');
    if (service.desiredCount === 0) return 'stopped';
    return service.desiredCount === item.originalDesired ? 'unchanged' : 'changed';
  }

  async function readListener(item) {
    const row = only((await call(item, 'elbv2', 'describe-listeners', { ListenerArns: [item.physicalId] })).Listeners,
      'DELETION_DRAIN_LISTENER_COUNT');
    requireState(row.ListenerArn === item.physicalId && Array.isArray(row.DefaultActions), 'DELETION_DRAIN_LISTENER_CHANGED');
    return row;
  }

  async function readSchedule(item) {
    const { Name, GroupName } = item.input;
    const row = await call(item, 'scheduler', 'get-schedule', { Name, GroupName });
    requireState(row.Arn === item.physicalId && row.Name === Name && row.GroupName === GroupName &&
      ['ENABLED', 'DISABLED'].includes(row.State) && typeof row.ScheduleExpression === 'string' && row.FlexibleTimeWindow &&
      typeof row.Target?.Arn === 'string' && typeof row.Target.RoleArn === 'string', 'DELETION_DRAIN_SCHEDULE_SCOPE');
    return row;
  }

  function scheduleUpdate(row) {
    // Preserve the existing scheduler settings. Only a hash of the complete payload
    // goes into the plan because a historical schedule can contain private target input.
    const output = Object.fromEntries(scheduleFields.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
    return { ...output, State: 'DISABLED' };
  }

  function targets(records, kind, key, selected, blockers, identityOf = item => item.physicalId) {
    const rows = records.filter(item => item.kind === kind && item.action !== 'retain');
    const required = sorted(rows.map(identityOf));
    if (!Array.isArray(selected) || hash(sorted(selected.map(pin => pin[key]))) !== hash(required)) {
      blockers.push(block(kind, 'DELETION_DRAIN_TARGETS_NOT_COMPLETE'));
      return [];
    }
    return selected.map(pin => [pin, rows.find(item => identityOf(item) === pin[key])]);
  }

  async function databaseIdentity(database, allowAbsence = false) {
    let result;
    try {
      result = await call(database, 'rds', 'describe-db-instances', { DBInstanceIdentifier: database.identifier });
    } catch (error) {
      if (allowAbsence && ['DBInstanceNotFound', 'DBInstanceNotFoundFault'].includes(codeOf(error))) return false;
      throw error;
    }
    const db = only(result.DBInstances, 'DELETION_DRAIN_DB_COUNT');
    requireState(db.DBInstanceIdentifier === database.identifier && db.DbiResourceId === database.resourceId &&
      db.Endpoint?.Address === database.host && db.Endpoint?.Port === 5432 && db.DBName === database.database &&
      db.Engine === 'postgres' && db.EngineVersion === '16.14' && db.DBInstanceStatus === 'available' &&
      db.PubliclyAccessible === false, 'DELETION_DRAIN_DB_TARGET_CHANGED');
    return true;
  }

  async function databaseCounts(database) {
    if (!database) return { children: 0, ambiguous: 0, running: 0, payments: 0, active: 0, connected: 0 };
    const values = await readDatabase(database, database.region, config.target?.rds.ca.sha256);
    requireState(Array.isArray(values?.databaseNames) && values.databaseNames.every(name => typeof name === 'string') &&
      new Set(values.databaseNames).size === values.databaseNames.length, 'DELETION_DRAIN_DB_CATALOG_READBACK');
    const logical = sorted(values.databaseNames.filter(name => !providerDatabases.has(name)));
    requireState(hash(logical) === hash(database.databaseNames), 'DELETION_DRAIN_DB_CATALOG_OUTSIDE_APPROVAL');
    return Object.fromEntries(['children', 'ambiguous', 'running', 'payments', 'active', 'connected'].map(key => {
      requireState((typeof values?.[key] === 'string' && /^\d+$/.test(values[key])) ||
        (Number.isSafeInteger(values?.[key]) && values[key] >= 0), 'DELETION_DRAIN_DB_RESULT');
      return [key, String(values[key]) === '0' ? 0 : String(values[key])];
    }));
  }

  async function verifyRetirementDatabase(approved, item) {
    const database = approved.database;
    const catalog = item?.data?.databases;
    requireState(database && item?.kind === 'rds-instance' && item.region === database.region &&
      [database.identifier, regionalArn(scope, 'rds', database.region, 'db:' + database.identifier)].includes(item.physicalId) &&
      item.data.dbiResourceId === database.resourceId && item.data.host === database.host &&
      Array.isArray(catalog) && catalog.every(db => ['platform', 'tenant'].includes(db.owner)) &&
      hash(sorted(catalog.map(db => db.name))) === hash(database.databaseNames), 'DELETION_RDS_FINAL_DATABASE_SCOPE');
    await databaseIdentity(database);
    if (approved.skipDatabaseDrain) {
      const proof = { verified: true, instanceIdentifier: database.identifier, databaseResourceId: database.resourceId,
        databaseConnected: false, activitySkipped: true, approvedCatalogSha256: hash(database.databaseNames) };
      return { ...proof, evidenceSha256: hash(proof) };
    }
    const activity = await databaseCounts(database);
    requireState(Object.values(activity).every(value => value === 0), 'DELETION_RDS_FINAL_ACTIVITY_UNCONFIRMED');
    const proof = { verified: true, instanceIdentifier: database.identifier, databaseResourceId: database.resourceId,
      databaseNamesVerified: database.databaseNames.length, databaseNamesSha256: hash(database.databaseNames), activity };
    return { ...proof, evidenceSha256: hash(proof) };
  }

  async function planDrain(inventory) {
    const freeze = config.deletion?.freeze;
    if (!freeze) return { blockers: [block('freeze', 'DELETION_DRAIN_CONFIG_REQUIRED')] };
    const skipDatabaseDrain = freeze.skipDatabaseDrain === true;
    requireState(!skipDatabaseDrain || config.deletion.inventory === 'scoped', 'SCOPED_DELETION_REQUIRED_TO_SKIP_SQL_DRAIN');
    const records = inventory.objects;
    const blockers = [];
    const actions = [];
    const independentTasks = [];
    const waitSeconds = freeze.waitSeconds ?? 120;
    requireState(Number.isInteger(waitSeconds) && waitSeconds > 0 && waitSeconds <= 600, 'DELETION_DRAIN_WAIT_SCOPE');
    // Direct gateway/function URLs need independent fencing evidence.
    for (const item of records.filter(item => ['api-gateway-route', 'lambda-function-url']
      .includes(item.kind) && item.action !== 'retain')) blockers.push(block(item.id, 'DELETION_DRAIN_LEGACY_SOURCE_UNSUPPORTED'));

    for (const [pin, target] of targets(records, names.routes, 'ruleArn', freeze.routes, blockers)) {
      const data = { ...target.observation, ...target.data };
      requireState(pin.ruleArn.startsWith(regionalArn(scope, 'elasticloadbalancing', target.region, 'listener-rule/')) &&
        digest.test(data.conditionsSha256) && digest.test(data.actionsSha256), 'DELETION_DRAIN_RULE_SCOPE');
      actions.push({ id: target.id, physicalId: pin.ruleArn, region: target.region, kind: 'route',
        conditionsSha256: data.conditionsSha256, actionsSha256: data.actionsSha256, mutation: ['elbv2', 'modify-rule'],
        input: { RuleArn: pin.ruleArn, Actions: frozenActions } });
    }
    for (const listener of records.filter(item => item.kind === 'listener' && item.action !== 'retain')) {
      requireState(listener.physicalId.startsWith(regionalArn(scope, 'elasticloadbalancing', listener.region, 'listener/')),
        'DELETION_DRAIN_LISTENER_SCOPE');
      try {
        const row = await readListener(listener);
        if (row.DefaultActions.every(action => action.Type === 'fixed-response' || action.Type === 'redirect')) continue;
        requireState(listener.ownership === 'exclusive', 'DELETION_DRAIN_SHARED_LISTENER_DEFAULT');
        actions.push({ id: listener.id, physicalId: listener.physicalId, region: listener.region, kind: 'listener',
          actionsSha256: hash(row.DefaultActions), mutation: ['elbv2', 'modify-listener'],
          input: { ListenerArn: listener.physicalId, DefaultActions: frozenActions } });
      } catch (error) { blockers.push(block(listener.id, errorCode(error))); }
    }
    const eventArn = item => item.physicalId.startsWith('arn:') ? item.physicalId : regionalArn(scope, 'events', item.region,
      'rule/' + (!item.data?.eventBusName || item.data.eventBusName === 'default' ? '' : item.data.eventBusName + '/') + item.physicalId);
    for (const [pin, target] of targets(records, names.events, 'ruleArn', freeze.eventRules ?? [], blockers, eventArn)) {
      const data = { ...target.observation, ...target.data };
      if (target.ownership !== 'exclusive') {
        blockers.push(block(target.id, 'DELETION_DRAIN_SHARED_EVENT_RULE'));
        continue;
      }
      requireState(pin.ruleArn.startsWith(regionalArn(scope, 'events', target.region, 'rule/')) && pin.name === data.name &&
        pin.eventBusName === data.eventBusName && /^[A-Za-z0-9_.-]{1,64}$/.test(pin.name) &&
        /^[A-Za-z0-9_.-]{1,256}$/.test(pin.eventBusName), 'DELETION_DRAIN_EVENT_SCOPE');
      actions.push({ id: target.id, physicalId: pin.ruleArn, region: target.region, kind: 'event', originalState: data.state,
        mutation: ['events', 'disable-rule'], input: { Name: pin.name, EventBusName: pin.eventBusName } });
    }
    for (const target of records.filter(item => ['event-source-mapping', 'lambda-event-source-mapping'].includes(item.kind) &&
      item.action !== 'retain')) {
      const data = { ...target.observation, ...target.data };
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(target.physicalId) ||
          !data.functionArn?.startsWith(regionalArn(scope, 'lambda', target.region, 'function:')) ||
          typeof data.eventSourceArn !== 'string' || !['Enabled', 'Disabled', 'Disabling'].includes(data.state)) {
        blockers.push(block(target.id, 'DELETION_DRAIN_EVENT_SOURCE_UNCONFIRMED'));
        continue;
      }
      actions.push({ id: target.id, physicalId: target.physicalId, region: target.region, kind: 'mapping',
        functionArn: data.functionArn, eventSourceArn: data.eventSourceArn, originalState: data.state,
        mutation: ['lambda', 'update-event-source-mapping'], input: { UUID: target.physicalId, Enabled: false } });
    }
    for (const target of records.filter(item => item.kind === 'schedule' && item.action !== 'retain')) {
      const { name, groupName, arn } = target.data ?? {};
      const scheduleArn = regionalArn(scope, 'scheduler', target.region, `schedule/${groupName}/${name}`);
      if (!/^[\w.-]{1,64}$/.test(name ?? '') || !/^[\w.-]{1,64}$/.test(groupName ?? '') ||
          (arn ?? target.physicalId) !== scheduleArn || target.ownership !== 'exclusive') {
        blockers.push(block(target.id, 'DELETION_DRAIN_SCHEDULE_SCOPE'));
        continue;
      }
      const action = { id: target.id, physicalId: scheduleArn, region: target.region, kind: 'schedule',
        mutation: ['scheduler', 'update-schedule'], input: { Name: name, GroupName: groupName, State: 'DISABLED' } };
      try {
        const inputSha256 = hash(scheduleUpdate(await readSchedule(action)));
        actions.push({ ...action, inputSha256 });
      } catch (error) { blockers.push(block(target.id, errorCode(error))); }
    }
    const publishers = freeze.publishers ?? [];
    requireState(Array.isArray(publishers) && new Set(publishers.map(pin => pin.roleArn)).size === publishers.length,
      'DELETION_DRAIN_PUBLISHERS_SCOPE');
    const repositories = records.filter(item => item.kind === 'ecr-repository' && item.action !== 'retain').map(item => ({ item,
      arn: item.data?.repositoryArn ?? (item.physicalId.startsWith('arn:') ? item.physicalId :
        regionalArn(scope, 'ecr', item.region, 'repository/' + item.physicalId)) }));
    const preparedRepository = config.foundationPreparation?.foundationResources?.repository;
    const unpublished = item => item.id === 'prepared-foundation-base:repository' && item.data?.preparedBase === 'repository' &&
      preparedRepository?.id === item.physicalId && preparedRepository.origin === 'created' && preparedRepository.ownership === 'exclusive' &&
      !config.target?.publication && !config.target?.release;
    const repoArns = repositories.map(repo => repo.arn);
    const declared = new Set(publishers.flatMap(pin => pin.repositories ?? []));
    const requiredArns = repositories.filter(({ item }) => !unpublished(item)).map(repo => repo.arn);
    if (requiredArns.some(arn => !declared.has(arn)) || [...declared].some(arn => !repoArns.includes(arn)) ||
      (declared.size && !digest.test(freeze.publicationSourcesSha256 ?? ''))) {
      blockers.push(block('publishers', 'DELETION_DRAIN_PUBLICATION_SOURCES_UNCONFIRMED'));
    }
    for (const pin of publishers) {
      const roleName = pin.roleArn?.split('/').at(-1);
      requireState(pin.roleArn?.startsWith(regionalArn(scope, 'iam', '', 'role/')) && iamName.test(roleName ?? '') &&
        /^AROA[A-Z0-9]{16,}$/.test(pin.roleId ?? '') && Array.isArray(pin.repositories) && pin.repositories.length > 0,
      'DELETION_DRAIN_PUBLISHER_SCOPE');
      const role = records.find(item => item.kind === 'iam-role' && (item.data?.roleArn ?? item.physicalId) === pin.roleArn);
      requireState(!role?.data?.roleId || role.data.roleId === pin.roleId, 'DELETION_DRAIN_PUBLISHER_ROLE_ID');
    }
    for (const { item, arn } of repositories) {
      const relevant = publishers.filter(pin => pin.repositories.includes(arn));
      if ((!relevant.length && !unpublished(item)) || item.ownership !== 'exclusive') {
        blockers.push(block(item.id, 'DELETION_DRAIN_REPOSITORY_NOT_EXCLUSIVE_OR_UNBOUND'));
        continue;
      }
      const prefix = regionalArn(scope, 'ecr', item.region, 'repository/');
      const repositoryName = arn.slice(prefix.length);
      requireState(arn.startsWith(prefix) && /^[a-z0-9][a-z0-9._/-]{1,255}$/.test(repositoryName), 'DELETION_DRAIN_REPOSITORY_SCOPE');
      const input = { registryId: scope.account, repositoryName };
      try {
        const old = await readRepositoryPolicy(item, input);
        const sid = 'TechlongRetire' + hash([scope.account, scope.region, scope.stackName]).slice(0, 24);
        const freezeStatement = { Sid: sid, Effect: 'Deny', Principal: '*',
          Action: ['ecr:CompleteLayerUpload', 'ecr:InitiateLayerUpload', 'ecr:PutImage', 'ecr:UploadLayerPart'] };
        const bounded = old?.Statement.find(entry => entry.Sid === sid);
        requireState(!bounded || hash(bounded) === hash(freezeStatement), 'DELETION_DRAIN_REPOS_POLICY_CHANGED');
        const target = bounded ? old : { Version: '2012-10-17', ...old, Statement: [...(old?.Statement ?? []), freezeStatement] };
        actions.push({ id: item.id, physicalId: arn, region: item.region, kind: 'publisher',
          publishers: relevant.map(({ roleArn, roleId }) => ({ roleArn, roleId })), mutation: ['ecr', 'set-repository-policy'],
          originalPolicySha256: hash(old), resultingPolicySha256: hash(target),
          input: { ...input, policyText: JSON.stringify(target) } });
      } catch (error) { blockers.push(block(item.id, errorCode(error))); }
    }
    for (const [pin, target] of targets(records, names.services, 'serviceArn', freeze.services, blockers)) {
      const data = { ...target.observation, ...target.data };
      if (target.ownership !== 'exclusive') {
        blockers.push(block(target.id, 'DELETION_DRAIN_SHARED_ECS_SERVICE'));
        continue;
      }
      requireState(pin.serviceArn.startsWith(regionalArn(scope, 'ecs', target.region, 'service/')) &&
        pin.clusterArn === data.clusterArn && pin.clusterArn.startsWith(regionalArn(scope, 'ecs', target.region, 'cluster/')) &&
        Number.isSafeInteger(data.desiredCount) && data.desiredCount >= 0 && typeof data.taskDefinitionArn === 'string',
      'DELETION_DRAIN_SERVICE_SCOPE');
      actions.push({ id: target.id, physicalId: pin.serviceArn, region: target.region, kind: 'service',
        taskDefinitionArn: data.taskDefinitionArn, originalDesired: data.desiredCount, mutation: ['ecs', 'update-service'],
        input: { cluster: pin.clusterArn, service: pin.serviceArn, desiredCount: 0 } });
    }
    for (const task of records.filter(item => item.kind === 'ecs-task' && item.action !== 'retain')) {
      const cluster = task.data?.clusterArn;
      if (typeof cluster !== 'string' || !cluster.startsWith(regionalArn(scope, 'ecs', task.region, 'cluster/')) ||
          !task.physicalId.startsWith(regionalArn(scope, 'ecs', task.region, 'task/'))) {
        blockers.push(block(task.id, 'DELETION_DRAIN_TASK_SCOPE'));
        continue;
      }
      independentTasks.push({ id: task.id, region: task.region, physicalId: task.physicalId, cluster });
    }
    let database = null;
    const dbs = records.filter(item => item.kind === names.databases && item.action !== 'retain');
    const pin = freeze.controlDatabase;
    if (config.deletion.developmentRdsDeletion !== 'aws-only/v1' && (dbs.length > 0 || pin || actions.some(action => action.kind === 'service'))) {
      const row = dbs.find(item => item.physicalId === pin?.identifier || item.data?.identifier === pin?.identifier);
      const data = { ...row?.observation, ...row?.data };
      const approvedNames = data.databases?.filter(db => ['platform', 'tenant'].includes(db.owner)).map(db => db.name);
      if (!row || row.region !== scope.region || dbs.length !== 1 || !identifier.test(pin?.identifier ?? '') || pin.resourceId !== data.dbiResourceId ||
          pin.host !== data.host || pin.database !== 'techlong_control' || !/^[a-z_][a-z0-9_]{0,62}$/.test(pin.readRole ?? '') ||
          !approvedNames?.includes(pin.database) || approvedNames.length !== data.databases.length ||
          new Set(approvedNames).size !== approvedNames.length ||
          approvedNames.some(name => !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(name ?? '') || providerDatabases.has(name))) {
        blockers.push(block('database', 'DELETION_DRAIN_DATABASE_TARGET_UNCONFIRMED'));
      } else {
        database = { region: row.region, identifier: pin.identifier, resourceId: pin.resourceId, host: pin.host,
          database: pin.database, readRole: pin.readRole, databaseNames: sorted(approvedNames) };
        try { await databaseIdentity(database); } catch (error) { blockers.push(block('database', errorCode(error))); }
      }
    }
    if (new Set(actions.map(action => action.id)).size !== actions.length) blockers.push(block('freeze', 'DELETION_DRAIN_DUPLICATE_TARGET'));
    for (const action of actions) {
      try {
        if (await observation(action) === 'changed') blockers.push(block(action.id, 'DELETION_DRAIN_TARGET_CHANGED'));
      } catch (error) { blockers.push(block(action.id, errorCode(error))); }
    }
    return { required: actions.length > 0 || database !== null || independentTasks.length > 0,
      blockers, actions, independentTasks, database, waitSeconds, ...(skipDatabaseDrain && { skipDatabaseDrain }) };
  }

  async function freezeAndDrain(approved, { writeOnce, inventory }) {
    requireState(approved.blockers.length === 0, 'DELETION_DRAIN_PLAN_HAS_BLOCKERS');
    if (!approved.required) return { verified: true, controls: [], evidenceSha256: hash([]) };
    const until = now() + approved.waitSeconds * 1000;
    const complete = [];
    const services = approved.actions.filter(action => action.kind === 'service');
    const presentIds = new Set((inventory?.objects ?? []).map(item => item.id));
    const absenceCodes = {
      route: ['RuleNotFound', 'RuleNotFoundException'], event: ['ResourceNotFoundException'],
      publisher: ['RepositoryNotFoundException'], service: ['ClusterNotFoundException', 'ServiceNotFoundException'],
      listener: ['ListenerNotFound', 'ListenerNotFoundException'], mapping: ['ResourceNotFoundException'],
      schedule: ['ResourceNotFoundException'],
    };
    async function current(action) {
      let state;
      try {
        state = await observation(action);
      } catch (error) {
        if (!absenceCodes[action.kind]?.includes(codeOf(error))) throw error;
        state = 'absent';
      }
      requireState(state !== 'absent' || !presentIds.has(action.id), 'DELETION_DRAIN_SOURCE_ABSENCE_CONFLICT');
      return state;
    }
    async function freeze(action) {
      const state = await current(action);
      requireState(state !== 'changed', 'DELETION_DRAIN_TARGET_CHANGED');
      if (state === 'unchanged') {
        const input = action.kind === 'schedule' ? scheduleUpdate(await readSchedule(action)) : action.input;
        requireState(action.kind !== 'schedule' || hash(input) === action.inputSha256, 'DELETION_DRAIN_SCHEDULE_CHANGED');
        await writeOnce('drain/' + action.kind + '/' + action.id, input, () => call(action, ...action.mutation, input));
      }
      await waitFor(async () => {
        const result = await current(action);
        requireState(result !== 'changed', 'DELETION_DRAIN_TARGET_CHANGED');
        return ['stopped', 'absent'].includes(result);
      }, 'DELETION_DRAIN_FENCE_UNCONFIRMED');
      complete.push(action.id);
    }
    async function waitFor(check, code) {
      for (;;) {
        const result = await check();
        if (result) return result;
        requireState(now() < until, code);
        await pause(Math.min(5000, until - now()));
      }
    }
    async function computeDrained() {
      for (const action of services) {
        if (await current(action) === 'absent') continue;
        const result = await call(action, 'ecs', 'describe-services', { cluster: action.input.cluster, services: [action.physicalId] });
        requireState(!result.failures?.length, 'DELETION_DRAIN_SERVICE_READBACK');
        const service = only(result.services, 'DELETION_DRAIN_SERVICE_COUNT');
        requireState(service.serviceArn === action.physicalId && service.clusterArn === action.input.cluster &&
          service.desiredCount === 0 && service.serviceName === action.physicalId.split('/').at(-1), 'DELETION_DRAIN_SERVICE_SCOPE');
        const tasks = await call(action, 'ecs', 'list-tasks', { cluster: action.input.cluster, serviceName: service.serviceName,
          desiredStatus: 'RUNNING' });
        requireState(!tasks.nextToken && Array.isArray(tasks.taskArns), 'DELETION_DRAIN_TASK_READBACK');
        if (service.runningCount !== 0 || service.pendingCount !== 0 || tasks.taskArns.length > 0) return null;
      }
      for (const task of approved.independentTasks) {
        let result;
        try {
          result = await call(task, 'ecs', 'describe-tasks', { cluster: task.cluster, tasks: [task.physicalId] });
        } catch (error) {
          if (codeOf(error) === 'ClusterNotFoundException') continue;
          throw error;
        }
        if (result.tasks?.length === 0 && result.failures?.length === 1 && result.failures[0].arn === task.physicalId &&
          result.failures[0].reason === 'MISSING') continue;
        const readback = only(result.tasks, 'DELETION_DRAIN_TASK_COUNT');
        requireState(!result.failures?.length && readback.taskArn === task.physicalId && readback.clusterArn === task.cluster,
          'DELETION_DRAIN_TASK_SCOPE');
        if (readback.lastStatus !== 'STOPPED') return null;
      }
      return true;
    }
    if (approved.database && !await databaseIdentity(approved.database, true)) {
      requireState(!(inventory?.objects ?? []).some(item => item.kind === 'rds-instance' &&
        item.data?.dbiResourceId === approved.database.resourceId), 'DELETION_DRAIN_DB_ABSENCE_CONFLICT');
      for (const action of approved.actions) {
        requireState(['stopped', 'absent'].includes(await current(action)), 'DELETION_DRAIN_SOURCE_UNVERIFIED_AFTER_DB_EXIT');
      }
      requireState(await computeDrained(), 'DELETION_DRAIN_COMPUTE_UNVERIFIED_AFTER_DB_EXIT');
      const receipt = { verified: true, status: 'RDS_ABSENT_AND_RUNTIME_FENCED_OR_ABSENT', databaseConnected: false,
        databaseResourceId: approved.database.resourceId, controls: approved.actions.map(action => action.id) };
      return { ...receipt, evidenceSha256: hash(receipt) };
    }
    if (approved.database && !approved.skipDatabaseDrain) await databaseCounts(approved.database);
    for (const action of approved.actions.filter(action => action.kind !== 'service')) await freeze(action);
    const first = await waitFor(async () => {
      if (approved.skipDatabaseDrain) return {};
      const value = await databaseCounts(approved.database);
      return ['children', 'ambiguous', 'running', 'payments', 'active'].every(field => value[field] === 0) && value;
    }, 'DELETION_DRAIN_LIVE_OR_UNKNOWN_ACTIVITY');
    for (const action of services) await freeze(action);
    const final = await waitFor(async () => {
      if (!await computeDrained()) return null;
      if (approved.skipDatabaseDrain) return {};
      const value = await databaseCounts(approved.database);
      return Object.values(value).every(count => count === 0) && value;
    }, 'DELETION_DRAIN_SERVICES_OR_CLIENTS_REMAIN');
    for (const action of approved.actions) {
      requireState(['stopped', 'absent'].includes(await current(action)), 'DELETION_DRAIN_FENCE_UNCONFIRMED');
    }
    if (approved.database) await databaseIdentity(approved.database);
    if (approved.skipDatabaseDrain) {
      const result = { verified: true, status: 'RUNTIME_FENCED_SQL_DRAIN_SKIPPED', controls: complete,
        databaseConnected: false, activitySkipped: true, databaseResourceId: approved.database?.resourceId ?? null };
      return { ...result, evidenceSha256: hash(result) };
    }
    const result = { verified: true, controls: complete, childrenRemaining: final.children, ambiguitiesRemaining: final.ambiguous,
      paymentsRemaining: final.payments, databaseConnected: approved.database !== null,
      databaseResourceId: approved.database?.resourceId ?? null, activeBeforeServiceDrain: first.active,
      databaseNamesVerified: approved.database?.databaseNames.length ?? 0,
      databaseNamesSha256: approved.database ? hash(approved.database.databaseNames) : null,
      clientSessionsRemaining: final.connected, newApprovalsBlocked: true };
    return { ...result, evidenceSha256: hash(result) };
  }

  return { planDrain, freezeAndDrain, verifyRetirementDatabase };
}
