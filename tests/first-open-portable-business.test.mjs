import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildFirstOnboardingJob, firstOnboardingExpressNames, loadFirstOnboardingReview, SELECT_FIRST_ONBOARDING } from '../lib/deployments/first-onboarding.ts';
import { AwsEcsCellPlanOnlyDriver } from '../lib/deployments/drivers/aws-ecs-cell.ts';
import { deriveTenantRuntimeSecretName } from '../lib/deployments/execution/tenant-database.ts';
import { assertEcsFirstOpenRdsApproval, createWebChildFirstOpenRdsAuthority } from '../lib/deployments/execution/gates.ts';
import { createFirstOpenChildDispatchStore } from '../lib/deployments/execution/ecs-first-open-dispatch-store.ts';
import { canonicalJson, sha256Hex } from '../lib/deployments/execution/hash.ts';
import { NeonDeploymentExecutionRepository } from '../lib/deployments/execution/neon-repository.ts';
import { readFirstOpenEnvironment } from '../ops/platform-hosting-v1/first-open-environment.ts';
import { createFirstOpenClaimedResourceAdmission } from '../ops/platform-hosting-v1/first-open-claimed-resources.ts';
import { runPreparedFirstOpenWebChild } from '../ops/platform-hosting-v1/first-open-task-runtime.ts';
import { FIRST_OPEN_BASELINE_OBJECTS } from '../lib/deployments/execution/first-onboarding-baseline-versions.ts';
import { createFirstOpenTenantMaterializer } from '../ops/platform-hosting-v1/first-open-tenant-materializer.ts';
import { sharedRdsTenantNames } from '../lib/deployments/execution/first-open-shared-rds.mjs';
import { sharedTenantObjectPrefix } from '../lib/deployments/execution/first-open-shared-media.mjs';
import { sharedTenantMediaTaskPolicy, sharedTenantMediaTaskRoleArn } from '../lib/deployments/execution/first-open-shared-media-access.ts';
import { permanentFirstOpenTenantParameters } from '../ops/platform-hosting-deploy-v1/permanent-first-open-environment.mjs';

const demo = 'app_' + 'd'.repeat(24);

function environment(account, region, label, tenantDomain) {
  const clusterArn = `arn:aws:ecs:${region}:${account}:cluster/${label}-cluster`;
  const registry = `${account}.dkr.ecr.${region}.amazonaws.com`;
  const elb = `arn:aws:elasticloadbalancing:${region}:${account}:`;
  const stack = name => `arn:aws:cloudformation:${region}:${account}:stack/${name}/0be47dbe-35bd-4987-a8d0-3a2471318cde`;
  const role = name => `arn:aws:iam::${account}:role/${label}-${name}`;
  const value = {
    version: 'techlong/first-open-environment/v1',
    account, region, environmentId: `env_${label}`, environmentKey: `${label}-env`, cellKey: `${label}-cell`,
    platformHost: `console.${tenantDomain}`, tenantDomain, hostedZoneId: 'ZTESTHOSTEDZONE', platformStackId: stack(`${label}-platform`),
    cellStackId: stack(`${label}-cell`), tenantStackPrefix: `${label}-`,
    tenantRepository: `${registry}/${label}-tenant`, tenantImage: `${registry}/${label}-tenant@sha256:${'b'.repeat(64)}`,
    platformRepository: `${registry}/${label}-web`, webClusterArn: clusterArn, webTaskFamily: `${label}-web`,
    webRoleArn: role('web'), provisionerRoleArn: role('provisioner'), cloudFormationRoleArn: role('execution'),
    tenantExecutionRoleArn: role('tenant-task'),
    cleanupCallerArn: role('cleanup'), ownershipTableArn: `arn:aws:dynamodb:${region}:${account}:table/${label}-ownership`,
    baselineBucket: `${label}-baseline`, mediaBucket: `${label}-media`, tenantMediaRolePrefix: `${label}-media-`,
    controlPublicKey: { arn: `arn:aws:secretsmanager:${region}:${account}:secret:${label}/control-AbCdEf`, versionId: '3'.repeat(32) },
    ingress: {
      topology: 'shared-private-management-v1', controlPort: 9443, clusterArn: clusterArn.replace(/-cluster$/, '-cell'), vpcId: 'vpc-6a1f2221',
      albArn: `${elb}loadbalancer/app/${label}/0000000000000001`, dnsName: `${label}-1234.${region}.elb.amazonaws.com`,
      canonicalHostedZoneId: 'ZEXAMPLEALB', httpsListenerArn: `${elb}listener/app/${label}/0000000000000001/0000000000000002`,
      albSecurityGroupId: 'sg-6a1f2221', tenantSecurityGroupId: 'sg-6a1f2222', webSecurityGroupId: 'sg-6a1f2223',
      webTargetGroupArn: `${elb}targetgroup/${label}-web/0000000000000003`,
    },
    rds: { identifier: `${label}-pg`, resourceId: 'db-AACSYNTHETIC4', host: `${label}-pg.example1.${region}.rds.amazonaws.com` },
  };
  const json = JSON.stringify(value);
  return readFirstOpenEnvironment({
    TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: json, TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: createHash('sha256').update(json).digest('hex'),
  });
}

const first = environment('402010193138', 'ca-central-1', 'sandbox', 'sandbox.techlong.cloud');
const second = environment('618079513246', 'eu-west-1', 'district', 'stage.example.test');

test('portable reservation pins the installed production Cell and requires open admission for a new slot', async () => {
  const observed = [];
  const repository = new NeonDeploymentExecutionRepository({ async query(sql, values) {
    assert.match(sql, /FOR UPDATE OF environment/);
    assert.match(sql, /environment\.kind IN \('aws_sandbox','aws_production'\)/);
    assert.match(sql, /environment\.policy::jsonb->'firstOpenEnvironment' = \$8::jsonb/);
    assert.match(sql, /environment\.admission_state = 'open' AS admission_open/);
    assert.match(sql, /WHERE environment\.admission_open/);
    observed.push(values[7]);
    return { rows: values[7] === canonicalJson(second) ? [{ deployment_id: values[0] }] : [] };
  } });
  const request = { environmentId: second.environmentId, maxTenants: 1, now: 1_800_000_000_000, lease: {
    deploymentId: 'dep_fixture', jobId: 'job_fixture', attempt: 1, workerId: 'exec_fixture', leaseToken: 'lease_fixture',
  } };
  assert.equal(await repository.reserveEnvironmentCapacity(request, second), true);
  assert.equal(await repository.reserveEnvironmentCapacity(request, first), false);
  assert.deepEqual(observed, [canonicalJson(second), canonicalJson(first)]);
});

test('a portable heartbeat rejects a changed lease deadline and retains the approval deadline', async () => {
  const deadline = 1_800_000_060_000;
  const repository = new NeonDeploymentExecutionRepository({ async query(sql, values) {
    assert.match(sql, /NOT \$8::boolean OR job\.lease_expires_at = \$7::bigint/);
    assert.match(sql, /CASE WHEN \$8::boolean THEN job\.lease_expires_at/);
    assert.equal(values[7], true);
    return { rows: values[6] === deadline ? [{ id: values[1] }] : [] };
  } });
  const heartbeat = { lease: { deploymentId: 'dep_fixture', jobId: 'job_fixture', attempt: 1,
    workerId: 'exec_fixture', leaseToken: 'lease_fixture' }, now: deadline - 45_000, leaseDurationMs: 30_000 };
  assert.equal(await repository.heartbeat({ ...heartbeat, notAfter: deadline }, true), true);
  assert.equal(await repository.heartbeat({ ...heartbeat, notAfter: deadline + 1 }, true), false);
});

async function fixture(environment) {
  const configuration = { customer: 'synthetic' };
  const productId = 'prd_restaurant_order_system';
  const seed = { appInstanceId: demo, workspaceId: 'wsp_demo', subscriptionId: 'sub_demo', tenantKey: 'tenant_demo', productId,
    planId: 'plan_demo', deploymentProfileKey: 'standard-v1', cellKey: environment.cellKey, region: environment.region };
  const desiredPlan = new AwsEcsCellPlanOnlyDriver({ mode: 'aws_production', region: environment.region, cellKey: environment.cellKey }).buildPlan(seed);
  const { databaseName, roleName } = await firstOnboardingExpressNames({ ...seed, environmentId: environment.environmentId });
  Object.assign(desiredPlan.resources.tenant.database, { databaseName, roleName });
  const scope = {
    appInstanceId: demo, workspaceId: 'wsp_demo', subscriptionId: 'sub_demo', tenantKey: 'tenant_demo',
    environmentId: environment.environmentId, accountId: environment.account, environment,
    planId: 'plan_demo', templateVersionId: 'tpl_demo', releaseId: 'release_' + 'a'.repeat(32),
    artifactRef: environment.tenantImage, configurationHash: await sha256Hex(configuration), planHash: await sha256Hex(desiredPlan),
  };
  const held = await buildFirstOnboardingJob(scope);
  assert.ok(held);
  const release = {
    id: scope.releaseId, productId: 'prd_restaurant_order_system', component: 'tenant_api', status: 'ecr_verified',
    image: { repository: environment.tenantRepository, manifestDigest: 'sha256:' + 'b'.repeat(64),
      platformDigest: 'sha256:' + 'b'.repeat(64), verificationSha256: 'c'.repeat(64), runtimePlatform: 'linux/amd64' },
    compatibility: { applicationPort: 3000, schemaVersions: ['schema-v1'], databaseProfiles: ['full_password'],
      startupWrites: false, requiresMigration: false },
  };
  const row = {
    ...scope, configuration, desiredPlan, slug: 'demo', subscriptionEnd: Date.now() + 7_200_000,
    instancePendingFirstOpen: true, subscriptionActiveAndCurrent: true, scopeStillEligible: true, noOtherDeploymentOrTenantGeneration: true,
    deployment: { id: held.deploymentId, status: 'planned', planHash: scope.planHash, configurationHash: scope.configurationHash, artifactRef: scope.artifactRef },
    job: { id: held.jobId, deploymentId: held.deploymentId, status: 'pending', jobType: 'apply', payload: held.payload, dedupeKey: held.dedupeKey,
      attempts: 0, maxAttempts: 1, availableAt: held.availableAt, leaseOwner: null, leaseToken: null, leaseExpiresAt: null, completedAt: null },
  };
  return { held, row, release, scope };
}

test('the held order and verified catalog must match the exact installed environment and digest', async () => {
  const a = await fixture(first);
  const b = await fixture(second);
  assert.equal(a.release.image.manifestDigest, b.release.image.manifestDigest);
  assert.equal(await buildFirstOnboardingJob({ ...b.scope, artifactRef: a.scope.artifactRef }), null);
  assert.equal(await buildFirstOnboardingJob({ ...b.scope, artifactRef: second.tenantRepository + '@sha256:' + 'c'.repeat(64) }), null);
  let catalogReads = 0;
  const readOne = async (sql, args) => {
    assert.equal(sql, SELECT_FIRST_ONBOARDING);
    assert.deepEqual(args, [b.held.jobId]);
    assert.match(sql, /e\.policy::jsonb->'firstOpenEnvironment'/);
    return b.row;
  };
  const readRelease = async () => { catalogReads++; return b.release; };
  for (const bad of [undefined, first, { ...second, webRoleArn: first.webRoleArn }, { ...second, tenantDomain: first.tenantDomain }]) {
    assert.equal(await loadFirstOnboardingReview(b.held.jobId, { environment: bad, readOne, readRelease, databaseProfile: 'full_password' }), null);
  }
  assert.equal(catalogReads, 0);
  const review = await loadFirstOnboardingReview(b.held.jobId, { environment: second, readOne, readRelease, databaseProfile: 'full_password' });
  assert.deepEqual(review.payload.scope.environment, second);
  assert.equal(catalogReads, 1);
});

test('each installed environment runs the child claim, durable write and independent read in order', async t => {
  for (const scope of [first, second]) {
    await t.test(scope.region, async () => {
      const { held, row, release } = await fixture(scope);
      const review = await loadFirstOnboardingReview(held.jobId, { environment: scope, readOne: async () => row,
        readRelease: async () => release, databaseProfile: 'full_password' });
      const now = Date.now();
      const executionId = 'exec_' + 'a'.repeat(32);
      const receipt = { pid: 523, tokenSha256: '1'.repeat(64),
        taskArn: scope.webClusterArn.replace(':cluster/', ':task/') + '/' + 'a'.repeat(32),
        taskDefinitionArn: `arn:aws:ecs:${scope.region}:${scope.account}:task-definition/${scope.webTaskFamily}:3` };
      const approval = { executionId, jobId: held.jobId, instanceId: row.appInstanceId, workspaceId: row.workspaceId,
        hostname: 'demo.' + scope.tenantDomain, releaseId: release.id, reviewSha256: review.reviewSha256,
        approvedAt: now - 5000, approvedBy: 'admin_fixture' };
      const host = { version: 'techlong/web-child-host/v1', clusterArn: scope.webClusterArn, family: scope.webTaskFamily,
        containerName: 'web', taskRoleArn: scope.webRoleArn, image: scope.platformRepository + '@sha256:' + 'a'.repeat(64),
        controlHost: scope.rds.host, controlDatabase: 'techlong_control', writeDbRole: 'writer', readDbRole: 'reader' };
      const ca = readFileSync(new URL(scope.region === 'ca-central-1' ? '../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt' :
        './fixtures/platform-foundation-eu-west-1-test-ca.crt', import.meta.url), 'utf8');
      const hash = input => createHash('sha256').update(input).digest('hex');
      const json = JSON.stringify(scope), hostJson = JSON.stringify(host);
      const events = [];
      let claimed = false, stored;
      const localEnvironment = { id: scope.environmentId, key: scope.environmentKey, name: 'fixture', kind: 'aws_production', driver: 'aws_ecs_cell',
        expectedAccountId: scope.account, region: scope.region, cellKey: scope.cellKey, baseDomain: scope.tenantDomain,
        status: 'active', applyEnabled: false, policy: { firstOpenEnvironment: scope, budgetLimitCents: 5000, ttlSeconds: 7200, maxCells: 1,
          maxTenants: 1, maxTaskCount: 1, allowedProfiles: ['standard-v1'], allowNatGateway: false, allowInterfaceEndpoints: false,
          databaseMode: 'tenant_database', logRetentionDays: 1 } };
      const subnets = ['subnet-12345678', 'subnet-87654321'];
      const parameters = permanentFirstOpenTenantParameters({ firstOpen: { stripePublishableKey: 'pk_test_' + 'f'.repeat(20) } },
        { publicSubnets: subnets.map(id => ({ id })) }, scope);
      const proof = 'b'.repeat(64);
      const materialize = createFirstOpenTenantMaterializer({
        async readReviewedInputs() {
          return {
            context: { environment: localEnvironment, appInstance: { id: demo, workspaceId: approval.workspaceId },
              activeCellCount: 1, activeTenantCount: 0, deployment: { ...row.deployment, appInstanceId: demo, desiredPlan: row.desiredPlan, createdAt: now },
              binding: { environmentId: scope.environmentId, status: 'active', workerRoleArn: scope.provisionerRoleArn,
                cloudFormationRoleArn: scope.cloudFormationRoleArn, tenantStackParameters: parameters } },
            cell: { publicSubnetIds: subnets, templateSha256: proof, parametersSha256: await sha256Hex(parameters), cleanup: {
              observedAt: now - 1000, validUntil: now + 3_600_000, expiresAt: now + 7_200_000,
              reviewSha256: proof, permissionsEvidenceSha256: proof, responsibleCallerArn: scope.cleanupCallerArn,
              scopeSha256: await sha256Hex({ deploymentId: held.deploymentId, appInstanceId: approval.instanceId, environmentId: scope.environmentId,
                planHash: row.deployment.planHash, configurationHash: row.deployment.configurationHash, artifactRef: scope.tenantImage }),
            } },
            control: { credentials: { arn: scope.controlPublicKey.arn, versionId: '1'.repeat(32) }, configurationSchemaSha256: proof },
            baselineVersions: { archive: 'fixture-archive-v1', manifest: 'fixture-manifest-v1' },
            persistence: { bucket: scope.mediaBucket, keyPrefix: sharedTenantObjectPrefix(demo), mediaAccess: {
              roleArn: sharedTenantMediaTaskRoleArn(demo, scope), roleId: 'AROA' + 'B'.repeat(18),
              policyDocumentSha256: await sha256Hex(sharedTenantMediaTaskPolicy(demo, scope)), effectiveScopeReadbackSha256: proof },
            providerVariable: 'IMAGE_STORAGE_PROVIDER', bucketVariable: 'IMAGE_S3_BUCKET',
            verificationSha256: proof, mediaPublicBaseUrl: 'https://fixture.cloudfront.net' },
          };
        },
        async prepareCredentials({ order, fence, signal, assertClaim }) {
          await assertClaim(signal);
          assert.equal(fence.resourceFence.identity.environmentId, scope.environmentId);
          assert.equal(order.job.leaseExpiresAt, settings.writeBefore);
          events.push('prepare');
          return { applicationSecret: { arn: `arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:${deriveTenantRuntimeSecretName(fence.resourceFence)}-ABC123`,
            versionId: 'a'.repeat(32), managementTlsFingerprintSha256: proof },
          passwords: { management: 'fixture-management', application: 'fixture-application', inspector: 'fixture-inspector' } };
        },
        async prepareDatabase({ fence }) {
          events.push('bootstrap');
          const { database, applicationRole, managementRole, inspectorRole, ownershipMarker } = sharedRdsTenantNames(fence.resourceFence.identity.stableIdentityHash);
          return { database, applicationRole, owner: managementRole, inspectorRole, ownershipMarker, databaseOid: '16507' };
        },
      });
      const settings = { writeBefore: approval.approvedAt + 3_600_000, baselineDigest: FIRST_OPEN_BASELINE_OBJECTS.archive.sha256,
        databaseSchemaVersion: 'schema-v1', dnsTarget: 'dualstack.' + scope.ingress.dnsName };
      const statement = fn => ({ prepare: sql => ({ bind: (...args) => ({ first: async () => fn(sql, args) }) }) });
      const options = {
        env: { AWS_REGION: scope.region, AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE',
          ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/web-host',
          AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/credentials/web-role',
          TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_JSON: hostJson, TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_SHA256: hash(hostJson),
          TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON: json, TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256: hash(json),
          TECHLONG_PLATFORM_RDS_CA_PEM: ca, TECHLONG_PLATFORM_RDS_CA_SHA256: hash(ca) },
        signal: new AbortController().signal, now: () => now,
        readLocal: async url => url.pathname.endsWith('/task') ? { Cluster: host.clusterArn, Family: host.family,
          Revision: '3', LaunchType: 'FARGATE', TaskARN: receipt.taskArn, Containers: [{ Name: 'web', Image: host.image, ImageID: 'sha256:' + 'a'.repeat(64) }] } :
          { RoleArn: scope.webRoleArn, AccessKeyId: 'ASIA' + 'A'.repeat(16), SecretAccessKey: 'b'.repeat(40),
            Token: 'c'.repeat(32), Expiration: new Date(now + 60_000).toISOString() },
        openRds: () => ({
          verifyWriter: async () => events.push('writer'), close: async () => events.push('closed'),
          db: statement((sql, args) => {
            if (sql.startsWith('SELECT opened.id')) return approval;
            if (sql === SELECT_FIRST_ONBOARDING) return row;
            if (sql.includes('FROM deployment_release.releases')) return { document: release };
            if (sql.startsWith('WITH approval AS MATERIALIZED')) {
              events.push('claim');
              if (claimed) return null;
              assert.equal(args[1], executionId);
              assert.equal(args.at(-1), receipt.tokenSha256);
              claimed = true;
              return { jobId: held.jobId };
            }
            assert.match(sql, /INSERT INTO first_open_execution_events/);
            events.push(args[6] + ':' + args[7]);
            return { execution_id: executionId };
          }),
          readDb: statement((sql, args) => {
            if (sql.includes(' AS outcome')) return { ...approval, ...receipt, startedAt: now - 4000, ackAt: now - 3000, outcome: 'acknowledged' };
            if (sql.includes('FROM deployment_release.releases')) return { document: release };
            if (sql.includes('AS claimed')) {
              assert.equal(JSON.parse(args[0]).environment.account, scope.account);
              events.push('guard');
              return { claimed };
            }
            assert.match(sql, /deployment_first_open_resource_bindings/);
            events.push('read');
            assert.deepEqual(args, [executionId, scope.environmentId]);
            return stored;
          }),
          repositorySql: { async query(sql, [proof, document, digest]) {
            assert.match(sql, /persist_first_open_resource_binding/);
            assert.equal(JSON.parse(proof).child.pid, receipt.pid);
            assert.equal(JSON.parse(proof).environment.account, scope.account);
            assert.equal(claimed, true);
            assert.equal(stored, undefined);
            events.push('persist');
            stored = { resourceBinding: JSON.parse(document), resourceBindingSha256: digest };
            return { rows: [{ persisted: true }] };
          } },
        }),
        createAdmission: createFirstOpenClaimedResourceAdmission({
          materialize,
          bindResources: Object.assign(async input => {
            assert.equal(input.claimed.job.id, held.jobId);
            const inspectorUrl = new URL(await input.databaseCredentials.readInspector(input.signal));
            assert.equal(inspectorUrl.hostname, scope.rds.host);
            assert.equal(inspectorUrl.password, 'fixture-inspector');
            assert.equal(inspectorUrl.searchParams.get('sslmode'), 'verify-full');
            events.push('bind');
            throw Object.assign(Error('synthetic binding failure'), { retryable: false });
          }, {
            async bindAdmission({ order, fence, reviewed }) {
              let admitted = false;
              const current = { ...reviewed.context, job: order.job, tenantResources: null, tenantExternalOperation: null,
                deployment: { ...reviewed.context.deployment, environmentId: scope.environmentId },
                workspace: { id: row.workspaceId, status: 'active' }, subscription: { id: row.subscriptionId, status: 'active' },
                appInstance: { ...reviewed.context.appInstance, tenantKey: row.tenantKey, subscriptionId: row.subscriptionId,
                  productId: fence.resourceFence.identity.productId, templateVersionId: row.templateVersionId, status: 'pending', slug: row.slug,
                  configurationSnapshot: row.configuration },
              };
              const coordinator = { async prepareAndActivate(request) {
                assert.deepEqual(request.resourceFence, fence.resourceFence);
                assert.equal(stored, undefined);
                assert.equal(admitted, true);
                events.push('ownership');
                current.tenantExternalOperation = fence;
                return fence;
              } };
              return { ownership: { coordinator, async assertActive(observed) {
                assert.deepEqual(observed, current.tenantExternalOperation);
              } }, dependencies: { now: () => now, tenantExternalOperationCoordinator: coordinator,
                repository: { async loadContext(job) { assert.deepEqual(job, order.job); return current; },
                  async beginStep() { return { id: 'fixture-step', alreadySucceeded: false }; },
                  async finishStep() { return true; }, async heartbeat() { return true; },
                  async reserveEnvironmentCapacity({ environmentId }) {
                    assert.equal(environmentId, scope.environmentId);
                    assert.equal(admitted, false);
                    events.push('capacity');
                    admitted = true;
                    return true;
                  },
                  async claimTenantResourceGeneration({ identity }) {
                    assert.deepEqual(identity, fence.resourceFence.identity);
                    current.tenantResources = { ...fence.resourceFence };
                    return { fence: fence.resourceFence };
                  },
                  async assertTenantExternalOperation({ externalFence }) {
                    return admitted && externalFence === current.tenantExternalOperation;
                  },
                }, aws: { region: scope.region,
                  async getCallerIdentity() { return { accountId: scope.account,
                    arn: `arn:aws:sts::${scope.account}:assumed-role/${scope.webRoleArn.split('/').at(-1)}/fixture` }; },
                  async describeTenantStack() { return { state: 'missing' }; },
                }, sharedCellSecurityPreflight: { async verify() { events.push('cell'); return { verified: true, evidenceHash: proof }; } },
              } };
            },
          }),
        }),
      };
      const child = { ...receipt, async announceReady() { events.push('ready'); } };
      await assert.rejects(runPreparedFirstOpenWebChild(executionId, options, child), /synthetic binding failure/);
      await assert.rejects(runPreparedFirstOpenWebChild(executionId, options, child), /CLAIM_UNCONFIRMED/);
      assert.deepEqual(events, ['ready', 'writer', 'claim', 'database_initialization:started', 'guard', 'read',
        'guard', 'cell', 'capacity', 'ownership', 'guard', 'guard', 'guard', 'prepare', 'guard', 'bootstrap', 'guard',
        'persist', 'read', 'guard', 'guard', 'bind', 'database_initialization:failed', 'closed',
        'ready', 'writer', 'claim', 'closed']);
      assert.doesNotMatch(JSON.stringify(stored), /fixture-(?:inspector|management|application)/);
    });
  }
});

test('the Web-child approval authority rejects foreign ECS task, role and release environment before dispatch', async () => {
  const { held } = await fixture(second);
  const executionId = 'exec_' + 'a'.repeat(32);
  const host = {
    taskArn: second.webClusterArn.replace(':cluster/', ':task/') + '/' + 'b'.repeat(32),
    taskDefinitionArn: `arn:aws:ecs:${second.region}:${second.account}:task-definition/${second.webTaskFamily}:2`,
  };
  const now = Date.now();
  const approved = { ...host, executionId, jobId: held.jobId, instanceId: demo, workspaceId: 'wsp_demo',
    roleArn: second.webRoleArn, writeBefore: now + 50_000 };
  for (const changed of [{ roleArn: first.webRoleArn }, { taskArn: host.taskArn.replace(second.account, first.account) },
    { taskDefinitionArn: host.taskDefinitionArn.replace(second.webTaskFamily, first.webTaskFamily) }]) {
    assert.throws(() => createWebChildFirstOpenRdsAuthority({ ...approved, ...changed }, second), /AUTHORITY_SCOPE/);
  }
  const authority = createWebChildFirstOpenRdsAuthority(approved, second);
  const config = { expectedAccountId: second.account, expectedRegion: second.region, environmentKey: second.environmentKey,
    workerRoleArn: second.webRoleArn, workerEnabled: false, applyEnabled: false };
  assert.equal(assertEcsFirstOpenRdsApproval(authority, config, approved, now), authority);
  assert.throws(() => assertEcsFirstOpenRdsApproval(authority, { ...config, environmentKey: first.environmentKey }, approved, now), /AUTHORITY_REQUIRED/);
  let writes = 0;
  const db = { prepare(sql) {
    assert.match(sql, /job\.payload::jsonb#>'\{scope,environment\}'=\(\$11::text\)::jsonb/);
    return { bind(...args) { return { async first() {
      if (args[10] !== canonicalJson(second) || writes) return null;
      writes++;
      return { execution_id: executionId };
    } }; } };
  } };
  assert.equal(await createFirstOpenChildDispatchStore(db, first).begin(executionId, host), false);
  const store = createFirstOpenChildDispatchStore(db, second);
  assert.deepEqual(await Promise.all([store.begin(executionId, host), store.begin(executionId, host)]), [true, false]);
  assert.equal(writes, 1);
});
