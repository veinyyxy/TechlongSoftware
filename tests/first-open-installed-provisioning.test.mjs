import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { SELECT_FIRST_ONBOARDING } from '../lib/deployments/first-onboarding.ts';
import { canonicalJson, sha256Hex } from '../lib/deployments/execution/hash.ts';
import { sharedTenantObjectPrefix } from '../lib/deployments/execution/first-open-shared-media.mjs';
import { validateConfigurationSchema } from '../lib/templates/validation.ts';
import { deriveTenantOwnershipMarker, deriveTenantResourceIdentityFromPlan } from '../lib/deployments/execution/tenant-database.ts';
import { permanentFirstOpenEnvironmentVariables, permanentFirstOpenTenantParameters } from '../ops/platform-hosting-deploy-v1/permanent-first-open-environment.mjs';
import { assertInstalledFirstOpenApproval, assertInstalledFirstOpenReview, createInstalledFirstOpenProvisioning, firstOpenInstallationVariables,
  FIRST_OPEN_INSTALLATION_ENV, FIRST_OPEN_INSTALLATION_SHA_ENV, readFirstOpenInstallation,
  readInstalledFirstOpenDispatchSelection } from '../ops/platform-hosting-v1/first-open-installation.ts';
import { firstOpenTestEnvironment } from './fixtures/first-open-environment.mjs';
import { firstOpenCleanupPermissionsFixture } from './fixtures/first-open-cleanup-permissions.mjs';
import { createFirstOpenTenantMaterializer } from '../ops/platform-hosting-v1/first-open-tenant-materializer.ts';

const a = firstOpenTestEnvironment('111122223333', 'ca-central-1', 'north', 'north.example');
const b = firstOpenTestEnvironment('444455556666', 'eu-west-1', 'west', 'west.example');
const now = 1_800_000_000_000;
const fixtureHash = 'a'.repeat(64);
const jobId = `job_${'c'.repeat(24)}`;
const deploymentId = `dep_${'d'.repeat(24)}`;
const appInstanceId = `app_${'e'.repeat(24)}`;
const workspaceId = `wsp_${'f'.repeat(24)}`;
const releaseId = `release_${'b'.repeat(32)}`;
const readSignal = new AbortController().signal;
const staticSha = text => createHash('sha256').update(text).digest('hex');
const template = { fields: [] };

async function fixture(environment) {
  const makePin = (name, digit) => ({ arn: `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${name}-A00001`,
    versionId: digit.repeat(32) });
  const scope = { deploymentId, appInstanceId, environmentId: environment.environmentId, planHash: fixtureHash,
    configurationHash: 'b'.repeat(64), artifactRef: environment.tenantImage };
  const publicSubnetIds = ['subnet-1a234567', 'subnet-2a234567'];
  const params = permanentFirstOpenTenantParameters({ firstOpen: { stripePublishableKey: 'pk_test_' + 'p'.repeat(24) } },
    { publicSubnets: publicSubnetIds.map(id => ({ id })) }, environment);
  const cell = { publicSubnetIds, templateSha256: fixtureHash, parametersSha256: await sha256Hex(params),
    mediaPublicBaseUrl: 'https://verified.cloudfront.net', cleanupPermissionsEvidenceSha256: fixtureHash };
  const control = { credentials: { ...makePin('signing', '1'), signingPublicKeySha256: fixtureHash, subject: 'platform-control' },
    configurationSchemaSha256: await sha256Hex(validateConfigurationSchema(template).data) };
  const raw = { baselineVersions: { archive: 'archive-verified', manifest: 'manifest-verified' }, control,
    bootstrapLogin: { purpose: 'rds-bootstrap-login', ...makePin('bootstrap', '2'), databaseRole: 'first_open_bootstrap' },
    bootstrapSeed: { purpose: 'tenant-role-seed', ...makePin('bootstrap', '2') },
    mediaRoleBoundaryArn: `arn:aws:iam::${environment.account}:policy/media`,
    tenantExecutionRoleBoundaryArn: `arn:aws:iam::${environment.account}:policy/execution`,
    cleanup: { failedResourceRetentionSeconds: 1800 },
    tenantPayment: { mode: 'test', pin: makePin('environment-payment', '3') },
  };
  const approvedAt = now - 2_000, maxWriteBefore = approvedAt + 3_600_000;
  const approval = { executionId: `exec_${'1'.repeat(32)}`, approvedAt, jobId, instanceId: appInstanceId, workspaceId, releaseId,
    reviewSha256: fixtureHash, hostname: 'buyer.' + environment.tenantDomain };
  const approvedScope = { ...scope, jobId, workspaceId };
  const tenant = await deriveTenantResourceIdentityFromPlan({ appInstanceId, workspaceId, productId: 'prd_restaurant_order_system',
    environmentId: environment.environmentId, cellKey: environment.cellKey }, { databaseName: 'tenant_fixture_db', roleName: 'tenant_fixture_app' },
  environment.environmentKey);
  const fence = { schemaVersion: 1, ownerDeploymentId: deploymentId, intent: 'provision', epoch: 1, state: 'active',
    marker: `tl_epoch_${tenant.stableIdentityHash.slice(0, 24)}_g1_e1`, operationHash: fixtureHash,
    resourceFence: { schemaVersion: 1, identity: tenant, generation: 1,
      ownerDeploymentId: deploymentId, ownershipMarker: deriveTenantOwnershipMarker(tenant, 1) } };
  const snapshot = { ...approval, ...scope, approvedScope, approvedScopeSha256: await sha256Hex(approvedScope),
    environmentBindingSha256: await sha256Hex(environment) };
  const saved = { appInstanceId, workspaceId, environment, environmentId: environment.environmentId, accountId: environment.account,
    slug: 'buyer', subscriptionActiveAndCurrent: true,
    deployment: { id: deploymentId, planHash: scope.planHash, configurationHash: scope.configurationHash, artifactRef: scope.artifactRef },
    job: { id: jobId, status: 'pending', attempts: 0, maxAttempts: 1, payload: { scope: { releaseId } } } };
  const catalog = { id: deploymentId, app_instance_id: appInstanceId, environment_id: environment.environmentId,
    deployment_status: 'planned', plan_hash: scope.planHash, configuration_hash: scope.configurationHash, artifact_ref: scope.artifactRef,
    desired_plan: {}, created_at: now, environment_key: environment.environmentKey, environment_name: 'fixture',
    environment_kind: environment === a ? 'aws_sandbox' : 'aws_production', environment_driver: 'aws_ecs_cell',
    expected_account_id: environment.account, region: environment.region, cell_key: environment.cellKey, base_domain: environment.tenantDomain,
    apply_enabled: 0, environment_policy: { firstOpenEnvironment: environment, budgetLimitCents: 5000, ttlSeconds: 7200,
      maxCells: 1, maxTenants: 2, maxTaskCount: 1, allowedProfiles: ['standard-v1'], allowNatGateway: false, allowInterfaceEndpoints: false,
      databaseMode: 'tenant_database', databaseEngine: 'aurora-postgresql-serverless-v2', auroraPostgresMinimumVersion: '16.3',
      auroraPostgresEngineVersion: '16.14', auroraEngineMode: 'provisioned', allowLimitlessDatabase: false,
      auroraServerlessMinAcu: 0, auroraServerlessMaxAcu: 2, auroraSecondsUntilAutoPause: 300,
      allowDedicatedDatabase: false, allowMultiAzDatabase: false, allowRdsProxy: false, allowGlobalDatabase: false,
      logRetentionDays: 1 }, environment_status: 'active', binding_environment_id: environment.environmentId,
    worker_role_arn: environment.provisionerRoleArn, cloudformation_role_arn: environment.cloudFormationRoleArn, tenant_stack_parameters: params,
    binding_status: 'active', workspace_id: workspaceId, product_id: 'prd_restaurant_order_system', subscription_id: 'sub_fixture',
    instance_status: 'pending', template_version_id: 'tplver_restaurant_standard_v1', slug: 'buyer', tenant_key: 'tenant_fixture',
    configuration_snapshot: {}, workspace_status: 'active', subscription_status: 'active',
  };
  const templateRow = { id: catalog.template_version_id, status: 'published', configuration_schema: JSON.stringify(template) };
  let reads = 0;
  const input = { approval, environment, fence, identity: { roleArn: environment.webRoleArn }, maxWriteBefore, signal: readSignal,
    readDb: { prepare(sql) {
      return { bind(value) {
        return { async first() {
          reads++;
          if (sql === SELECT_FIRST_ONBOARDING) { assert.equal(value, jobId); return saved; }
          if (sql.includes('opened.approved_scope AS "approvedScope"')) return snapshot;
          assert.match(sql, /^SELECT id, status, configuration_schema/);
          assert.equal(value, catalog.template_version_id);
          return templateRow;
        } };
      } };
    } },
    repositorySql: { async query(sql, values) {
      reads++;
      assert.match(sql, /^SELECT\b/);
      if (sql.includes('count(DISTINCT app_instance_id)')) { assert.deepEqual(values, [environment.environmentId, deploymentId]); return { rows: [{ tenant_count: 0 }] }; }
      assert.deepEqual(values, [deploymentId]);
      return { rows: [catalog] };
    } },
    order: { approval: { ...approval, writeBefore: maxWriteBefore }, job: { deploymentId },
      review: { payload: { scope: { ...scope, workspaceId, accountId: environment.account } } } } };
  return { raw, cell, input, catalog, saved, snapshot, templateRow, reads: () => reads };
}

for (const environment of [a, b]) test(`installed scope enables only the verified ${environment.region} order and its exact credential versions`, async () => {
  const { raw, cell, input, reads, catalog, templateRow } = await fixture(environment);
  const variables = firstOpenInstallationVariables(raw, environment, cell);
  const installation = readFirstOpenInstallation(variables, environment);
  const calls = [];
  const source = createInstalledFirstOpenProvisioning(installation, () => now, undefined, undefined, firstOpenCleanupPermissionsFixture({ calls }));
  await assertInstalledFirstOpenApproval(installation, input, now);
  assert.equal(reads(), 2);
  const reviewed = await source.readReviewedInputs(input);
  assert.equal(reviewed.context.deployment.id, deploymentId);
  assert.equal(reviewed.context.environment.id, environment.environmentId);
  assert.deepEqual(reviewed.control, raw.control);
  assert.deepEqual(reviewed.baselineVersions, raw.baselineVersions);
  assert.equal(reviewed.persistence.keyPrefix, sharedTenantObjectPrefix(appInstanceId));
  assert.equal(reviewed.persistence.mediaAccess, undefined);
  assert.equal(reviewed.cell.cleanup.mode, 'failed-only/v1');
  assert.equal(reviewed.cell.cleanup.expiresAt, input.maxWriteBefore + 1_800_000);
  assert.equal(reviewed.cell.cleanup.observedAt, now);
  assert.notEqual(reviewed.cell.cleanup.permissionsEvidenceSha256, cell.cleanupPermissionsEvidenceSha256);
  assert.equal(calls.length, 6);
  const checks = calls.filter(call => call.service === 'iam').map(call => call.request);
  const stackNames = ['tenant', 'media', 'exec'].map(kind => `${environment.tenantStackPrefix}${kind}-${appInstanceId.slice(-16)}`);
  assert.deepEqual(checks.map(row => row.ResourceArns[0]), stackNames.map(name =>
    `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/${name}/00000000-0000-4000-8000-000000000000`));
  assert.ok(checks.every(row => row.ContextEntries.some(context => context.ContextKeyName === 'aws:ResourceTag/AppInstanceId' &&
    context.ContextKeyValues[0] === appInstanceId)));
  assert.equal(reads(), 6);
  const pin = await source.readCredentialPins(input);
  assert.equal(staticSha(pin.document), pin.sha256);
  const document = JSON.parse(pin.document);
  assert.deepEqual(document.bootstrapLogin, raw.bootstrapLogin);
  assert.deepEqual(document.bootstrapSeed, raw.bootstrapSeed);
  assert.deepEqual(document.payment, { ...raw.tenantPayment.pin, purpose: 'tenant-test-payments', appInstanceId, workspaceId });
  assert.equal(document.rdsResourceId, environment.rds.resourceId);
  assert.equal(document.rdsHost, environment.rds.host);
  assert.equal(document.callerRoleArn, environment.webRoleArn);
  catalog.tenant_stack_parameters = { ...catalog.tenant_stack_parameters, VpcId: 'vpc-00001111' };
  await assert.rejects(source.readReviewedInputs(input), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  catalog.tenant_stack_parameters.VpcId = environment.ingress.vpcId;
  templateRow.configuration_schema = JSON.stringify({ ...template, contract: 'unexpected.change' });
  await assert.rejects(source.readReviewedInputs(input), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
});

test('cleanup permission proof uses physical IDs when present and blocks tenant writes on denied or foreign stacks', async () => {
  const { raw, cell, input } = await fixture(a);
  const installation = readFirstOpenInstallation(firstOpenInstallationVariables(raw, a, cell), a);
  const calls = [];
  const stacks = new Map();
  let denied;
  const source = createInstalledFirstOpenProvisioning(installation, () => now, undefined, undefined,
    firstOpenCleanupPermissionsFixture({ stacks, calls, deny: arn => arn === denied }));
  const before = await source.readReviewedInputs(input);
  const stackName = `${a.tenantStackPrefix}media-${appInstanceId.slice(-16)}`;
  const prefix = `arn:aws:cloudformation:${a.region}:${a.account}:stack/${stackName}/`;
  const prospective = calls.find(call => call.request.ResourceArns?.[0].startsWith(prefix));
  const id = prefix + '00000000-0000-4000-8000-000000000007';
  const physical = { StackName: stackName, StackId: id, StackStatus: 'CREATE_COMPLETE', RoleARN: a.cloudFormationRoleArn,
    EnableTerminationProtection: false, Tags: prospective.request.ContextEntries.filter(row => row.ContextKeyName.startsWith('aws:ResourceTag/'))
      .map(row => ({ Key: row.ContextKeyName.replace('aws:ResourceTag/', ''), Value: row.ContextKeyValues[0] })) };
  stacks.set(stackName, physical);
  const after = await source.readReviewedInputs(input);
  assert.ok(calls.some(call => call.request.ResourceArns?.[0] === id));
  assert.notEqual(before.cell.cleanup.permissionsEvidenceSha256, after.cell.cleanup.permissionsEvidenceSha256);

  let writes = 0;
  const forbidden = async () => { writes++; assert.fail('tenant write attempted before cleanup authority was proved'); };
  const materialize = createFirstOpenTenantMaterializer({ readReviewedInputs: source.readReviewedInputs,
    prepareMedia: forbidden, prepareExecution: forbidden, prepareCredentials: forbidden, prepareDatabase: forbidden }, () => now);
  const claimed = { ...input, admitProvisioning: forbidden, assertClaim: forbidden };
  denied = id;
  await assert.rejects(materialize(claimed), /ECS_FIRST_OPEN_ORDER_CLEANUP_PERMISSIONS_UNVERIFIED/);
  denied = undefined;
  physical.Tags.find(tag => tag.Key === 'AppInstanceId').Value = 'app_' + '0'.repeat(24);
  calls.length = 0;
  await assert.rejects(materialize(claimed), /ECS_FIRST_OPEN_ORDER_CLEANUP_PERMISSIONS_UNVERIFIED/);
  assert.equal(calls.filter(call => call.request.ResourceArns?.[0] === id).length, 0);
  assert.equal(writes, 0);
});

test('foreign, modified, expired, unreviewed and private installation fields fail before writes', async () => {
  const { raw, cell, input, reads, saved } = await fixture(a);
  const variables = firstOpenInstallationVariables(raw, a, cell);
  const installation = readFirstOpenInstallation(variables, a);
  assert.throws(() => readFirstOpenInstallation(variables, b), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  assert.throws(() => readFirstOpenInstallation({ ...variables, [FIRST_OPEN_INSTALLATION_ENV]: variables[FIRST_OPEN_INSTALLATION_ENV] + ' ' }, a),
    /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  const rawNoncanonical = JSON.stringify({ version: installation.version, ...installation });
  assert.throws(() => readFirstOpenInstallation({ [FIRST_OPEN_INSTALLATION_ENV]: rawNoncanonical,
    [FIRST_OPEN_INSTALLATION_SHA_ENV]: staticSha(rawNoncanonical) }, a), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  for (const tamper of [
    raw => { raw.bootstrapLogin.database_url = 'password-must-not-enter-task-config'; },
    raw => { raw.tenantPayment.pin.arn = raw.control.credentials.arn; },
    raw => { raw.mediaRoleBoundaryArn = b.webRoleArn; },
    raw => { raw.orders = []; },
    raw => { raw.cleanup.failedResourceRetentionSeconds = 1; },
  ]) {
    const changed = structuredClone(raw);
    tamper(changed);
    assert.throws(() => firstOpenInstallationVariables(changed, a, cell), /^Error: WEB_FIRST_OPEN_INSTALLATION_SCOPE$/);
  }
  await assert.rejects(assertInstalledFirstOpenApproval(installation, { ...input, maxWriteBefore: now - 1 }, now), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  await assert.rejects(assertInstalledFirstOpenApproval(installation, { ...input, approval: { ...input.approval, workspaceId: 'other-workspace' } }, now),
    /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  assert.equal(reads(), 1);
  saved.deployment.planHash = '9'.repeat(64);
  await assert.rejects(assertInstalledFirstOpenApproval(installation, input, now), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  assert.equal(reads(), 3);
  const source = createInstalledFirstOpenProvisioning(installation, () => now);
  const changed = structuredClone(input.order);
  changed.review.payload.scope.artifactRef = b.tenantImage;
  await assert.rejects(source.readReviewedInputs({ ...input, order: changed }), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  assert.equal(reads(), 4);
});

test('production uses a preapproved tenant workspace payment reference and never falls back to the platform or test Stripe', async () => {
  const { raw, cell, input, snapshot } = await fixture(b);
  const variables = firstOpenInstallationVariables({ ...raw, tenantPayment: { mode: 'tenant-authorized' } }, b, cell);
  const source = createInstalledFirstOpenProvisioning(readFirstOpenInstallation(variables, b), () => now,
    undefined, undefined, firstOpenCleanupPermissionsFixture());
  const authorized = { arn: `arn:aws:secretsmanager:${b.region}:${b.account}:secret:techlong/${b.environmentKey}/tenant-payment/${workspaceId}-A00001`,
    versionId: '1'.repeat(32) };
  Object.assign(snapshot, { paymentArn: authorized.arn, paymentVersionId: authorized.versionId });
  const prepare = input.readDb.prepare.bind(input.readDb);
  let authorization;
  input.readDb.prepare = sql => {
    if (!sql.includes('public.read_current_tenant_payment_authorization')) return prepare(sql);
    assert.match(sql, /public\.read_current_tenant_payment_authorization\(\$1, \$2,[\s\S]*coalesce\(\$3::bigint/);
    return { bind(...parameters) {
      assert.deepEqual(parameters, [b.environmentId, workspaceId, input.approval.approvedAt]);
      return { async first() { return authorization; } };
    } };
  };
  for (const rejected of [null, raw.tenantPayment.pin, { ...authorized, arn: authorized.arn.replace(b.account, a.account) },
    { ...authorized, arn: authorized.arn.replace(workspaceId, `wsp_${'0'.repeat(24)}`) }, { ...authorized, versionId: 'AWSCURRENT' },
    { ...authorized, versionId: '2'.repeat(32) }]) {
    authorization = rejected;
    await assert.rejects(source.readReviewedInputs(input), /WEB_FIRST_OPEN_TENANT_PAYMENT_PREWRITE_REQUIRED/);
  }
  authorization = authorized;
  await source.readReviewedInputs(input);
  const pins = JSON.parse((await source.readCredentialPins(input)).document);
  assert.deepEqual(pins.payment, { ...authorized, purpose: 'tenant-live-payments', appInstanceId, workspaceId });
  authorization = null;
  await assert.rejects(source.readCredentialPins(input), /WEB_FIRST_OPEN_TENANT_PAYMENT_AUTHORIZATION_REQUIRED/);
});

test('Web dispatch checks installation before reserving a one-shot launch', async () => {
  const { raw, cell, input, snapshot } = await fixture(a);
  const installation = readFirstOpenInstallation(firstOpenInstallationVariables(raw, a, cell), a);
  const executionId = `exec_${'1'.repeat(32)}`;
  const { executionId: omitted, approvedAt: stamp, ...approval } = input.approval;
  const review = { ...input.order.review, jobId };
  assert.doesNotThrow(() => assertInstalledFirstOpenReview(installation, a, review, now));
  assert.doesNotThrow(() => assertInstalledFirstOpenReview(installation, a, review, now + 3_600_000));
  let row = snapshot;
  let reads = 0;
  const database = { prepare(sql) {
    assert.match(sql, /opened.approved_scope AS "approvedScope"/);
    return { bind(...values) {
      assert.deepEqual(values, [executionId, a.environmentId, canonicalJson(a)]);
      return { async first() { reads++; return row; } };
    } };
  } };
  assert.deepEqual(await readInstalledFirstOpenDispatchSelection(installation, a, executionId, database, now), approval);
  await assert.rejects(readInstalledFirstOpenDispatchSelection(installation, b, executionId, database, now), /WEB_FIRST_OPEN_INSTALLATION_SCOPE/);
  assert.equal(reads, 1);
  row = { ...row, planHash: '2'.repeat(64) };
  assert.equal(await readInstalledFirstOpenDispatchSelection(installation, a, executionId, database, now), null);
  row = null;
  assert.equal(await readInstalledFirstOpenDispatchSelection(installation, a, executionId, database, now), null);
  assert.equal(reads, 3);
});

test('real child entry selects scoped installed admission or stops before a DB read', { timeout: 30_000 }, async t => {
  for (const environment of [a, b]) await t.test(environment.region, async childTest => {
    const { raw, cell, input, saved, snapshot } = await fixture(environment);
    const executionId = `exec_${'0'.repeat(32)}`;
    const release = { status: 'ecr_verified', component: 'tenant_api',
      image: { repository: environment.tenantRepository, manifestDigest: environment.tenantImage.split('@')[1] },
      compatibility: { schemaVersions: ['v1'] } };
    const synthetic = JSON.stringify({ approval: { ...input.approval, executionId }, snapshot: { ...snapshot, executionId },
      saved, release, now, maxWriteBefore: input.maxWriteBefore });
    async function invocation(installVariables) {
      const processChild = fork(new URL('./fixtures/first-open-installed-child.mjs', import.meta.url), [executionId], {
        execArgv: ['--experimental-strip-types'], silent: true, windowsHide: true, env: {
          ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:SystemRoot|WINDIR|PATH|TEMP|TMP)$/i.test(key))),
          ...permanentFirstOpenEnvironmentVariables(environment), ...installVariables, FIRST_OPEN_INSTALLED_CHILD_TEST_INPUT: synthetic,
        },
      });
      childTest.after(() => { if (processChild.exitCode === null && !processChild.signalCode) processChild.kill(); });
      const messages = [];
      let out = '';
      processChild.on('message', message => messages.push(message));
      processChild.stdout.on('data', data => { out += data.toString(); });
      processChild.stderr.resume();
      const [code] = await once(processChild, 'close');
      return { code, messages, result: JSON.parse(out.trim()), pid: processChild.pid };
    }
    const accepted = await invocation(firstOpenInstallationVariables(raw, environment, cell));
    assert.equal(accepted.code, 0);
    assert.notEqual(accepted.pid, process.pid);
    assert.deepEqual(accepted.result, { outcome: 'admission_selected', region: environment.region, pid: accepted.pid,
      queried: ['approval-snapshot', 'held-order', 'pinned-release'] });
    assert.equal(accepted.messages.length, 1);
    assert.equal(accepted.messages[0].type, 'techlong-first-open-web-child-ready/v1');
    assert.match(accepted.messages[0].tokenSha256, /^[a-f0-9]{64}$/);
    const stopped = await invocation({});
    assert.equal(stopped.code, 1);
    assert.deepEqual(stopped.messages, []);
    assert.deepEqual(stopped.result, { outcome: 'WEB_FIRST_OPEN_INSTALLATION_SCOPE', queried: [] });
  });
});
