import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { firstOpenSharedTrialProfile as profile } from '../ops/aws-sandbox/first-open-shared-trial-profile-cli.mjs';
import {
  createFirstOpenSharedTrialOnDemandCoverageReview,
  createFirstOpenSharedTrialPreflightReview,
  runFirstOpenSharedTrialPreflight,
} from '../ops/aws-sandbox/first-open-shared-trial-preflight.mjs';
import {
  createFirstOpenSharedTrialCliCoverageReview,
  diagnoseFirstOpenSharedTrialCliSession,
  runFirstOpenSharedTrialCliCoverage,
} from '../ops/aws-sandbox/first-open-shared-trial-fresh-cli-coverage.mjs';
import { bindFirstOpenSharedTrialTiming } from '../ops/aws-sandbox/first-open-shared-trial-timing.mjs';
import { createFirstOpenSharedTrialWindowReview, openFirstOpenSharedTrialWindow } from '../ops/aws-sandbox/first-open-shared-trial-window.mjs';

const parentEvidence = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json', import.meta.url);
const originalTemplates = new URL('../outputs/t42-i4-network-completion/stacks/', import.meta.url);
const starts = '2026-11-29T10:30:00-05:00';
const recorded = '2026-11-29T10:20:00-05:00';
const approved = '2026-11-29T10:21:00-05:00';
const login = '2026-11-29T10:22:00-05:00';
const observed = '2026-11-29T10:23:00-05:00';
const deviceClockLocal = '2026-11-29T10:24:00-05:00';
const firstRead = Date.parse(deviceClockLocal);
const shortTokenExpires = firstRead + 15 * 60_000;
const secret = 'fixture-body-must-not-persist';
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const gatewayId = 'igw-0bd95cc8d2c24d5d5';
const aclId = 'acl-0242cbc5a6e71b9b0';
const role = `arn:aws:iam::${profile.accountId}:role/TechlongSandboxFirstAcceptanceCellExecutionRole`;
const certificate = `arn:aws:acm:${profile.region}:${profile.accountId}:certificate/6d1f2880-9f83-449c-930a-6b17516ef49d`;
const trustStore = `arn:aws:elasticloadbalancing:${profile.region}:${profile.accountId}:truststore/techlong-sandbox-control-v1/aa1771fd0469cc44`;
const identity = { Account: profile.accountId, Arn: profile.principalArn, UserId: profile.principalUserId };
const json = body => Buffer.from(JSON.stringify(body));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function stackParameter(ParameterKey, ParameterValue) {
  return { ParameterKey, ParameterValue };
}

function providerError(awsErrorCode) {
  return Object.assign(new Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode });
}

function providerResponse(key, input) {
  const vpcScope = { VpcId: vpcId, OwnerId: profile.accountId };
  switch (key) {
    case 'identity': return identity;
    case 'platformStack':
      return { Stacks: [{ StackId: input.StackName, StackName: input.StackName.split('/')[1], StackStatus: 'UPDATE_COMPLETE',
        LastUpdatedTime: '2026-11-24T17:19:01.907Z', Parameters: [stackParameter('HostingExpiresAt', '2026-10-23T20:58:42.592Z'),
          stackParameter('ControllerLease', secret)] }] };
    case 'cellStack':
      return { Stacks: [{ StackId: input.StackName, StackName: input.StackName.split('/')[1], StackStatus: 'UPDATE_COMPLETE', RoleARN: role,
        LastUpdatedTime: '2026-11-24T17:22:48.984Z', Parameters: [stackParameter('AvailabilityZoneA', 'ca-central-1a'),
          stackParameter('AvailabilityZoneB', 'ca-central-1b'), stackParameter('CertificateArn', certificate),
          stackParameter('ControlTrustStoreArn', trustStore)], Outputs: [
          { OutputKey: 'CellExpiresAt', OutputValue: '2026-10-15T16:44:56.246Z' },
          { OutputKey: 'VpcId', OutputValue: vpcId }, { OutputKey: 'SubnetIds', OutputValue: subnetId },
          { OutputKey: 'TaskSecurityGroupId', OutputValue: 'sg-0123456789abcdef0' }, { OutputKey: 'Ignored', OutputValue: secret },
        ] }] };
    case 'platformOriginal': case 'cellOriginal':
      return { StagesAvailable: ['Original'], TemplateBody: readFileSync(new URL(
        `${key === 'platformOriginal' ? 'platform' : 'cell'}-original.template.json`, originalTemplates), 'utf8') };
    case 'platformChanges': case 'cellChanges': return { Summaries: [] };
    case 'vpcPrimaryCidr': return { Vpcs: [{ ...vpcScope, State: 'available', CidrBlock: '172.31.0.0/16',
      CidrBlockAssociationSet: [{ CidrBlock: '172.31.0.0/16', CidrBlockState: { State: 'associated' } }] }] };
    case 'subnets': return { Subnets: [
      { ...vpcScope, SubnetId: subnetId, AvailabilityZone: 'ca-central-1a', State: 'available', CidrBlock: '172.31.16.0/20', MapPublicIpOnLaunch: true },
      { ...vpcScope, SubnetId: 'subnet-059d0bb14c42ff523', AvailabilityZone: 'ca-central-1b', State: 'available', CidrBlock: '172.31.0.0/20', MapPublicIpOnLaunch: true },
    ] };
    case 'gateways': return { VpcEndpoints: [] };
    case 'internetGateway': return { InternetGateways: [{ InternetGatewayId: gatewayId, OwnerId: profile.accountId,
      Attachments: [{ VpcId: vpcId, State: 'available' }] }] };
    case 'routeTables': return { RouteTables: [{ ...vpcScope, RouteTableId: 'rtb-006fb14f444eec219',
      Associations: [{ Main: true, AssociationState: { State: 'associated' } }],
      Routes: [{ DestinationCidrBlock: '0.0.0.0/0', State: 'active', GatewayId: gatewayId },
        { DestinationCidrBlock: '172.31.0.0/16', State: 'active', GatewayId: 'local' }] }] };
    case 'enableDnsSupport': return { VpcId: vpcId, EnableDnsSupport: { Value: true } };
    case 'enableDnsHostnames': return { VpcId: vpcId, EnableDnsHostnames: { Value: true } };
    case 'sourceNacl': return { NetworkAcls: [{ ...vpcScope, NetworkAclId: aclId, IsDefault: true,
      Associations: [{ SubnetId: subnetId }], Entries: [true, false].flatMap(Egress => [
        { Egress, RuleNumber: 100, RuleAction: 'allow', Protocol: '-1', CidrBlock: '0.0.0.0/0' },
        { Egress, RuleNumber: 32767, RuleAction: 'deny', Protocol: '-1', CidrBlock: '0.0.0.0/0' },
      ]) }] };
    case 'cloudShellGroupName': return { SecurityGroups: [] };
    case 'certificate': return { Certificate: { CertificateArn: certificate, DomainName: 'sandbox.techlong.cloud',
      SubjectAlternativeNames: ['sandbox.techlong.cloud', '*.sandbox.techlong.cloud'], Status: 'ISSUED', Type: 'AMAZON_ISSUED',
      NotBefore: '2026-10-10T19:00:00-05:00', NotAfter: '2027-04-26T18:59:59-05:00' } };
    case 'trust': return { TrustStores: [{ TrustStoreArn: trustStore, Name: 'techlong-sandbox-control-v1', Status: 'ACTIVE',
      NumberOfCaCertificates: 1, TotalRevokedEntries: 0 }] };
    case 'rdsName': throw providerError('DBInstanceNotFound');
    case 'albName': throw providerError('LoadBalancerNotFound');
    case 'rdsStorageKey': return { KeyMetadata: { Arn: input.KeyId, KeyId: input.KeyId.split('/').at(-1), AWSAccountId: profile.accountId,
      KeyManager: 'AWS', KeyState: 'Enabled', Enabled: true, KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT' } };
    case 'rdsStorageKeyPolicy': return { PolicyName: 'default', Policy: JSON.stringify({ Statement: [{ Sid: secret,
      Effect: 'Allow', Action: ['kms:DescribeKey', 'kms:CreateGrant'], Resource: '*', Principal: { AWS: '*' },
      Condition: { StringEquals: { 'kms:ViaService': 'rds.ca-central-1.amazonaws.com', 'kms:CallerAccount': profile.accountId } } }] }) };
    case 'rdsStorageKeySimulation': return { EvaluationResults: input.ActionNames.map(action => ({ EvalActionName: action,
      EvalResourceName: input.ResourceArns[0], EvalDecision: 'allowed', MissingContextValues: [] })) };
    case 'orderable': return { OrderableDBInstanceOptions: [{ Engine: input.Engine, EngineVersion: input.EngineVersion,
      DBInstanceClass: input.DBInstanceClass, Vpc: input.Vpc, StorageType: 'gp3', SupportsStorageEncryption: true,
      MinStorageSize: 20, MaxStorageSize: 6144, AvailabilityZones: [{ Name: 'ca-central-1a' }, { Name: 'ca-central-1b' }] }] };
    case 'AWSServiceRoleForRDS': case 'AWSServiceRoleForElasticLoadBalancing': {
      const service = key === 'AWSServiceRoleForRDS' ? 'rds' : 'elasticloadbalancing';
      const Path = `/aws-service-role/${service}.amazonaws.com/`;
      return { Role: { RoleName: input.RoleName, Arn: `arn:aws:iam::${profile.accountId}:role${Path}${input.RoleName}`, Path } };
    }
    default: assert.fail(`Unexpected selector ${key}`);
  }
}

function setup(t, options = {}) {
  const evidenceDirectory = mkdtempSync(path.join(tmpdir(), 't42-trial-preflight-'));
  t.after(() => {
    for (const name of readdirSync(evidenceDirectory)) unlinkSync(path.join(evidenceDirectory, name));
    rmdirSync(evidenceDirectory);
  });
  if (options.coverageDirectory) {
    for (const name of readdirSync(options.coverageDirectory)) {
      copyFileSync(path.join(options.coverageDirectory, name), path.join(evidenceDirectory, name));
    }
  }
  const parent = readFileSync(parentEvidence);
  assert.equal(sha256(parent), 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5');
  const expected = JSON.parse(parent).preflight;
  const fresh = options.cliCoverage !== undefined || options.cliCoverageReview !== undefined;
  const clocks = fresh ? {
    starts: '2026-11-30T09:00:00-05:00', recorded: '2026-11-30T08:55:00-05:00', approved: '2026-11-30T08:56:00-05:00',
    login: '2026-11-30T08:57:00-05:00', observed: '2026-11-30T08:58:00-05:00', device: '2026-11-30T08:59:00-05:00',
  } : { starts, recorded, approved, login, observed, device: deviceClockLocal };
  const live = fresh ? expected : expected.filter(row => row.key !== 'AWSServiceRoleForRDS');
  const reviewBytes = createFirstOpenSharedTrialPreflightReview({ opensAtLocal: clocks.starts, recordedAtLocal: clocks.recorded,
    cliCoverage: options.cliCoverage, cliCoverageReview: options.cliCoverageReview, cliProviderExpiryUtc: options.cliProviderExpiryUtc });
  const reviewSha256 = sha256(reviewBytes);
  const approval = { schema: 'techlong/t42-platform-preflight-approval/v1', state: 'USER_APPROVED_PLATFORM_PREFLIGHT',
    reviewSha256, approvedAtLocal: clocks.approved, installationAuthorized: false,
    ...(options.cliCoverageApprovalSha256 === undefined ? {} : { cliCoverageApprovalSha256: options.cliCoverageApprovalSha256 }) };
  const consoleEvidence = { schema: 'techlong/t42-platform-preflight-console/v1', reviewSha256,
    accountId: profile.accountId, region: profile.region, iamUser: 'techlong-sandbox-dev',
    authenticationHost: 'ca-central-1.signin.aws.amazon.com', loginStartedAtLocal: clocks.login, observedAtLocal: clocks.observed,
    operatorAvailableThroughCutoff: true };
  const requests = [];
  let generation = '1'.repeat(64);
  let expiresAt = options.rotateAt === 'identity' ? firstRead + 10 * 60_000 :
    options.expiresAt ?? (options.cliCoverage ? Date.parse(options.cliCoverage.observedShortExpiryUtc) : shortTokenExpires);
  const input = {
    reviewBytes, approvalBytes: json(approval), consoleEvidenceBytes: json(consoleEvidence), evidenceDirectory, deviceClockLocal: clocks.device,
    now: () => Date.parse(clocks.device),
    readSession: () => ({ generation, expiresAt, refreshPresent: true }),
    call({ service, action, parameters }) {
      const [row] = live.filter(candidate => candidate.service === service && candidate.action === action &&
        isDeepStrictEqual(candidate.parameters, parameters));
      assert.ok(row, `provider request outside exact reviewed selectors: ${service}/${action}`);
      requests.push(row.key);
      if (options.rotateAt === row.key) {
        generation = '2'.repeat(64);
        expiresAt = shortTokenExpires;
      }
      const fallback = () => providerResponse(row.key, parameters);
      return options.onRequest ? options.onRequest(row.key, parameters, fallback) : fallback();
    },
  };
  return { input, expected, live, requests, approval, consoleEvidence, reviewSha256,
    run: overrides => runFirstOpenSharedTrialPreflight({ ...input, ...overrides }) };
}

function coverageSetup(t, { closesAtUtc } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 't42-trial-coverage-'));
  t.after(() => {
    for (const file of readdirSync(directory)) unlinkSync(path.join(directory, file));
    rmdirSync(directory);
  });
  const opensAtLocal = '2026-11-30T09:00:00-05:00';
  const recordedAtLocal = '2026-11-30T08:54:01-05:00';
  const loginStartedAtLocal = '2026-11-30T08:53:00-05:00';
  const loginObservedAtLocal = '2026-11-30T08:54:00-05:00';
  const generation = '1'.repeat(64);
  const reviewBytes = createFirstOpenSharedTrialCliCoverageReview({ opensAtLocal, recordedAtLocal, loginStartedAtLocal, loginObservedAtLocal,
    generationSha256: generation, ...(closesAtUtc === undefined ? {} : { closesAtUtc }) });
  const approval = { schema: 'techlong/t42-platform-fresh-cli-coverage-approval/v1', state: 'USER_APPROVED_FRESH_CLI_COVERAGE',
    reviewSha256: sha256(reviewBytes), approvedAtLocal: '2026-11-30T08:54:05-05:00', installationAuthorized: false };
  const sessionArn = `arn:aws:signin:${profile.region}:${profile.accountId}:session/fresh-fixture`;
  const event = { eventSource: 'signin.amazonaws.com', eventName: 'CreateOAuth2Token', awsRegion: profile.region,
    eventTime: '2026-11-30T13:53:30Z', userIdentity: { type: 'IAMUser', accountId: profile.accountId, arn: profile.principalArn,
      principalId: profile.principalUserId }, requestParameters: { client_id: 'arn:aws:signin:::devtools/same-device', fixture: secret },
    additionalEventData: { grant_type: 'authorization_code', success: true, signInSessionArn: sessionArn } };
  const session = { sessionArn, principalArn: profile.principalArn, status: 'ACTIVE', clientType: 'CLI', issuedInRegion: profile.region,
    issuedAt: Date.parse(event.eventTime) / 1000, lastUsedAt: Date.parse('2026-11-30T13:54:08Z') / 1000,
    expiresAt: Date.parse('2026-11-30T16:30:00Z') / 1000, fixture: secret };
  const requests = [];
  const input = { reviewBytes, approvalBytes: json(approval), evidenceDirectory: directory,
    readSession: () => ({ generation, expiresAt: Date.parse(event.eventTime) + 15 * 60_000, refreshPresent: true }),
    now: () => Date.parse('2026-11-30T13:54:10Z'),
    call(request) {
      requests.push(request);
      if (request.action === 'get-caller-identity') return identity;
      if (request.action === 'lookup-events') return { Events: [{ CloudTrailEvent: JSON.stringify(event) }] };
      assert.deepEqual(request.parameters, { principalArn: profile.principalArn, sessionArn });
      return session;
    },
  };
  return { input, requests, event, session, directory, run: overrides => runFirstOpenSharedTrialCliCoverage({ ...input, ...overrides }) };
}

function setupPendingCoverage(t) {
  const coverage = coverageSetup(t);
  const coverageReview = JSON.parse(coverage.input.reviewBytes);
  const approval = { ...JSON.parse(coverage.input.approvalBytes), approvedAtLocal: '2026-11-30T08:56:00-05:00' };
  const approvalBytes = json(approval);
  const fixture = setup(t, {
    cliCoverageReview: coverageReview,
    cliProviderExpiryUtc: '2026-11-30T16:30:00.000Z',
    cliCoverageApprovalSha256: sha256(approvalBytes),
    expiresAt: coverage.input.readSession().expiresAt,
  });
  return {
    coverage, coverageReview, approval, approvalBytes, fixture,
    produceCoverage: overrides => coverage.run({ evidenceDirectory: fixture.input.evidenceDirectory, approvalBytes,
      now: () => Date.parse('2026-11-30T13:58:30Z'), ...overrides }),
  };
}

test('SignIn session diagnosis accepts omitted last-used time and preserves the other checks', t => {
  const { input, event, session } = coverageSetup(t);
  const observedAtMs = input.now();
  const requiredThroughMs = Date.parse(JSON.parse(input.reviewBytes).closesAtUtc);
  const context = { sessionArn: session.sessionArn, eventTimeUtc: event.eventTime, observedAtMs, requiredThroughMs };
  const modelPath = new URL('./coverage-source/models/signin/2023-01-01/service-2.json', parentEvidence);
  const model = JSON.parse(readFileSync(modelPath, 'utf8'));
  const shape = model.shapes[model.operations.GetSession.output.shape];
  const optionalFields = ['status', 'clientType', 'issuedInRegion', 'lastUsedAt'];
  assert.deepEqual(shape.required, ['sessionArn', 'principalArn', 'issuedAt', 'expiresAt']);
  assert.ok(optionalFields.every(field => Object.hasOwn(shape.members, field)));
  const freshSession = { ...session };
  delete freshSession.lastUsedAt;
  const cases = [
    ['valid response', session, []],
    ['fresh session', freshSession, []],
    ['missing binding fields', { sessionArn: session.sessionArn, principalArn: session.principalArn,
      issuedAt: session.issuedAt, expiresAt: session.expiresAt },
      ['status', 'clientType', 'issuedInRegion'].map(field => ({ field, reason: 'MISSING' }))],
    ['explicit null last-used time', { ...freshSession, lastUsedAt: null }, [{ field: 'lastUsedAt', reason: 'MISSING' }]],
    ['explicit undefined last-used time', { ...freshSession, lastUsedAt: undefined }, [{ field: 'lastUsedAt', reason: 'MISSING' }]],
    ['incorrect fixed values', { ...session, sessionArn: secret, principalArn: secret, status: 'EXPIRED', clientType: 'CONSOLE', issuedInRegion: 'ca-west-1' },
      ['sessionArn', 'principalArn', 'status', 'clientType', 'issuedInRegion'].map(field => ({ field, reason: 'MISMATCH' }))],
    ['wrong fresh session ARN', { ...freshSession, sessionArn: secret }, [{ field: 'sessionArn', reason: 'MISMATCH' }]],
    ['wrong scalar types', { ...session, sessionArn: {}, issuedAt: String(session.issuedAt), lastUsedAt: 1.5, expiresAt: Number.MAX_SAFE_INTEGER + 1 },
      ['sessionArn', 'issuedAt', 'lastUsedAt', 'expiresAt'].map(field => ({ field, reason: 'INVALID_TYPE' }))],
    ['issue after login', { ...freshSession, issuedAt: session.issuedAt + 1 }, [{ field: 'issuedAt', reason: 'AFTER_LOGIN_EVENT' }]],
    ['issue after observation', freshSession, [{ field: 'issuedAt', reason: 'AFTER_OBSERVATION' }], session.issuedAt * 1000 - 1],
    ['last used before issue', { ...session, lastUsedAt: session.issuedAt - 1 }, [{ field: 'lastUsedAt', reason: 'BEFORE_ISSUED_AT' }]],
    ['last used after observation', { ...session, lastUsedAt: observedAtMs / 1000 + 1 }, [{ field: 'lastUsedAt', reason: 'AFTER_OBSERVATION' }]],
    ['expiration exactly at end', { ...freshSession, expiresAt: requiredThroughMs / 1000 }, [{ field: 'expiresAt', reason: 'INSUFFICIENT_COVERAGE' }]],
    ['expiration just after end', { ...freshSession, expiresAt: requiredThroughMs / 1000 + 1 }, []],
  ];
  for (const [name, response, expected, observedAt = observedAtMs] of cases) {
    assert.deepEqual(diagnoseFirstOpenSharedTrialCliSession(response, { ...context, observedAtMs: observedAt }), expected, name);
  }
});

test('failed SignIn metadata records only scoped redacted issues and consumes the existing attempt', t => {
  const coverage = coverageSetup(t);
  const originalSessionArn = coverage.session.sessionArn;
  coverage.session.sessionArn = secret;
  coverage.session.lastUsedAt = null;
  assert.throws(() => coverage.run(), /T42_TRIAL_CLI_COVERAGE_SESSION_EXPIRY/);
  assert.deepEqual(coverage.requests.map(row => row.action), ['get-caller-identity', 'lookup-events', 'get-session']);
  const files = readdirSync(coverage.directory);
  const attempt = files.find(file => file.endsWith('.attempt.json'));
  assert.ok(attempt);
  const diagnostic = attempt.replace(/\.attempt\.json$/, '.session-diagnostics.json');
  assert.deepEqual(files.sort(), [attempt, diagnostic].sort());
  const diagnosticPath = path.join(coverage.directory, diagnostic);
  const raw = readFileSync(diagnosticPath, 'utf8');
  const report = JSON.parse(raw);
  assert.equal(report.state, 'SESSION_METADATA_MISMATCH');
  assert.equal(report.reviewSha256, sha256(coverage.input.reviewBytes));
  assert.equal(report.approvalSha256, sha256(coverage.input.approvalBytes));
  assert.equal(report.readAttempts, 3);
  assert.equal(report.installationAuthorized, false);
  assert.deepEqual(report.issues, [{ field: 'sessionArn', reason: 'MISMATCH' }, { field: 'lastUsedAt', reason: 'MISSING' }]);
  for (const value of [secret, originalSessionArn, profile.principalArn]) assert.equal(raw.includes(value), false);
  assert.throws(() => coverage.run(), /ATTEMPT_USED/);
  assert.equal(coverage.requests.length, 3);
  assert.equal(readFileSync(diagnosticPath, 'utf8'), raw);
});

test('exact same-login coverage without a last-used time supports the 26-step preflight', t => {
  const coverage = coverageSetup(t);
  delete coverage.session.lastUsedAt;
  const cliCoverage = coverage.run();
  assert.deepEqual(coverage.requests.map(row => row.action), ['get-caller-identity', 'lookup-events', 'get-session']);
  assert.deepEqual(coverage.requests[1].parameters, { LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: 'CreateOAuth2Token' }],
    MaxResults: 50, StartTime: '2026-11-30T13:53:00.000Z', EndTime: '2026-11-30T13:54:00.000Z' });
  assert.equal(cliCoverage.outerExpiryUtc, '2026-11-30T16:30:00.000Z');
  assert.equal(JSON.stringify(cliCoverage).includes(coverage.session.sessionArn), false);
  for (const file of readdirSync(coverage.directory)) {
    assert.equal(file.endsWith('.session-diagnostics.json'), false);
    assert.equal(readFileSync(path.join(coverage.directory, file), 'utf8').includes(secret), false);
  }
  const fixture = setup(t, { cliCoverage, coverageDirectory: coverage.directory });
  const review = JSON.parse(fixture.input.reviewBytes);
  assert.equal(review.nativeAuthReserve, 0);
  assert.equal(review.reusedFact, null);
  assert.deepEqual(createFirstOpenSharedTrialPreflightReview(review), fixture.input.reviewBytes);
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_PASSED', JSON.stringify(result.stop));
  assert.deepEqual(fixture.requests, fixture.expected.map(row => row.key));
  assert.deepEqual(result.usage, { providerCalls: 26, nativeAuthReserved: 0, nativeRotationObserved: false, chargedPreflightUnits: 26, reused: 0 });
  assert.ok(result.rows.every(row => row.source === 'profile'));
  assert.equal(result.rows.find(row => row.key === 'AWSServiceRoleForRDS').evidence.present, true);
  assert.equal(result.cliSessionEvidence.observedCacheGenerationSha256, cliCoverage.generationSha256);
  assert.equal(result.cliSessionEvidence.coverageSha256, review.cliCoverageSha256);
});

test('preflight and trial scopes can be reviewed before A evidence, then consume the same proof', t => {
  const { coverage, coverageReview, fixture, produceCoverage } = setupPendingCoverage(t);
  const preflightReviewBytes = fixture.input.reviewBytes;
  const preflight = JSON.parse(preflightReviewBytes);
  const trialReviewBytes = createFirstOpenSharedTrialWindowReview({ preflightReviewBytes });
  const trial = JSON.parse(trialReviewBytes);
  assert.deepEqual(preflight.cliCoverageReview, coverageReview);
  assert.equal(preflight.cliCoverage, undefined);
  assert.equal(preflight.nativeAuthReserve, 0);
  assert.deepEqual(trial.windowUtc, preflight.windowUtc);
  assert.equal(trial.installationAuthorized, false);
  const scopeSha256 = sha256(trialReviewBytes);
  const supplementalReadbackApprovalBytes = json({ schema: 'techlong/t42-platform-trial-supplemental-readback-approval/v1',
    state: 'USER_APPROVED_EXACT_WITHDRAWAL_READBACKS', readOnly: true, trialScopeSha256: scopeSha256,
    verificationMode: 'manual-rds-handoff', executionPath: 'source-and-never-started/v1',
    sourceScopeSha256: Object.fromEntries(['albEni', 'cloudShell', 'rdsConnections', 'neverStartedRetirement', 'sourceExecution']
      .map(name => [name, sha256(name)])) });
  const trialApprovalBytes = json({ schema: 'techlong/t42-platform-trial-window-approval/v1', state: 'USER_APPROVED_PLATFORM_TRIAL_WINDOW',
    reviewSha256: scopeSha256, approvedAtLocal: fixture.approval.approvedAtLocal, installationAuthorized: true,
    administratorSecretAuthorized: false, cleanupAuthorized: false, sourceExecutionAuthorized: true, neverStartedRetirementAuthorized: true,
    supplementalReadbackApprovalSha256: sha256(supplementalReadbackApprovalBytes),
    cliCoverageApprovalSha256: fixture.approval.cliCoverageApprovalSha256 });
  const preflightApprovalBytes = json({ ...fixture.approval, parentApprovalSha256: sha256(trialApprovalBytes) });
  assert.deepEqual(readdirSync(fixture.input.evidenceDirectory), []);
  assert.deepEqual(coverage.requests, []);

  const formalCoverage = produceCoverage();
  assert.ok(Date.parse(formalCoverage.observedAtUtc) > Date.parse(fixture.consoleEvidence.observedAtLocal));
  assert.deepEqual(coverage.requests.map(request => request.action), ['get-caller-identity', 'lookup-events', 'get-session']);
  assert.deepEqual(createFirstOpenSharedTrialPreflightReview(preflight), preflightReviewBytes);
  assert.deepEqual(createFirstOpenSharedTrialWindowReview({ preflightReviewBytes }), trialReviewBytes);

  const result = fixture.run({ approvalBytes: preflightApprovalBytes });
  assert.equal(result.state, 'PREFLIGHT_PASSED', JSON.stringify(result.stop));
  assert.equal(result.installationAuthorized, false);
  assert.deepEqual(fixture.requests, fixture.expected.map(row => row.key));
  assert.deepEqual(result.usage, { providerCalls: 26, nativeAuthReserved: 0, nativeRotationObserved: false, chargedPreflightUnits: 26, reused: 0 });
  assert.equal(result.cliSessionEvidence.observedCacheGenerationSha256, formalCoverage.generationSha256);
  assert.equal(result.cliSessionEvidence.coverageSha256, sha256(Buffer.from(JSON.stringify(formalCoverage, null, 2) + '\n')));

  const evidenceDirectory = fixture.input.evidenceDirectory;
  const preflightSlot = path.join(evidenceDirectory, `preflight-${preflight.windowUtc.opensAt.replace(/[^\dTZ]/g, '')}`);
  const opened = openFirstOpenSharedTrialWindow({ reviewBytes: trialReviewBytes, approvalBytes: trialApprovalBytes,
    preflightReviewBytes, preflightApprovalBytes, consoleEvidenceBytes: fixture.input.consoleEvidenceBytes,
    preflightAttemptBytes: readFileSync(preflightSlot + '.attempt.json'), preflightResultBytes: readFileSync(preflightSlot + '.result.json'),
    supplementalReadbackApprovalBytes, evidenceDirectory, requireCollectedReadbacks: true,
    readSession: fixture.input.readSession, now: () => Date.parse(preflight.windowUtc.opensAt),
    call: () => assert.fail('opening must not send provider requests'),
    sourcePorts: { callConsole: () => assert.fail('opening must not contact the console'),
      callBootstrap: () => assert.fail('opening must not bootstrap a source') } });
  assert.equal(opened.scopeSha256, scopeSha256);
});

test('pending A returns no preflight slot or provider reads until its exact evidence is available', t => {
  const missing = setupPendingCoverage(t);
  assert.throws(() => missing.fixture.run(), /T42_TRIAL_CLI_COVERAGE_ARTIFACT_UNAVAILABLE/);
  const { cliCoverageApprovalSha256, ...unboundApproval } = missing.fixture.approval;
  assert.equal(cliCoverageApprovalSha256, sha256(missing.approvalBytes));
  assert.throws(() => missing.fixture.run({ approvalBytes: json(unboundApproval) }), /T42_PREFLIGHT_COVERAGE_APPROVAL_REQUIRED/);
  assert.deepEqual(missing.fixture.requests, []);
  assert.deepEqual(readdirSync(missing.fixture.input.evidenceDirectory), []);
  const preflightReview = JSON.parse(missing.fixture.input.reviewBytes);
  assert.throws(() => createFirstOpenSharedTrialPreflightReview({ ...preflightReview,
    cliCoverageReview: { ...missing.coverageReview, maxReadAttempts: 4 } }), /T42_PREFLIGHT_COVERAGE_REVIEW_SCOPE/);

  const exactBindingError = /T42_PREFLIGHT_COVERAGE_REVIEW_SCOPE/;
  for (const [description, error] of [
    ['wrong review', exactBindingError], ['wrong approval', exactBindingError], ['wrong expiry', exactBindingError],
    ['future result', /T42_TRIAL_CLI_COVERAGE_RECEIPT/], ['changed cache', /T42_TRIAL_PROFILE_FRESH_PREFLIGHT_SESSION_REQUIRED/],
  ]) {
    const current = setupPendingCoverage(t);
    const { coverageReview, coverage, approval, approvalBytes, fixture, produceCoverage } = current;
    let coverageOverrides = {};
    let preflightOverrides = {};
    if (description === 'wrong review') {
      const reviewBytes = createFirstOpenSharedTrialCliCoverageReview({ ...coverageReview, loginStartedAtLocal: '2026-11-30T08:52:59-05:00' });
      const alternateApprovalBytes = json({ ...approval, reviewSha256: sha256(reviewBytes) });
      coverageOverrides = { reviewBytes, approvalBytes: alternateApprovalBytes };
      preflightOverrides = { approvalBytes: json({ ...fixture.approval, cliCoverageApprovalSha256: sha256(alternateApprovalBytes) }) };
    } else if (description === 'wrong approval') {
      coverageOverrides = { approvalBytes: Buffer.concat([approvalBytes, Buffer.from('\n')]) };
    } else if (description === 'wrong expiry') {
      coverage.session.expiresAt = Date.parse('2026-11-30T16:31:00Z') / 1000;
    } else if (description === 'future result') {
      coverageOverrides = { now: () => Date.parse('2026-11-30T13:59:30Z') };
    } else if (description === 'changed cache') {
      preflightOverrides = { readSession: () => ({ ...fixture.input.readSession(), generation: '9'.repeat(64) }) };
    }
    produceCoverage(coverageOverrides);
    assert.throws(() => fixture.run(preflightOverrides), error, description);
    assert.deepEqual(fixture.requests, [], description);
    const files = readdirSync(fixture.input.evidenceDirectory);
    assert.ok(files.some(name => name.startsWith('cli-coverage-') && name.endsWith('.result.json')), description);
    assert.ok(files.every(name => !name.startsWith('preflight-')), description);
  }
});

test('on-demand preflight binds a shorter forward phase and preserves both retirement periods', t => {
  const closesAtUtc = '2026-11-30T15:50:00.000Z';
  const coverage = coverageSetup(t, { closesAtUtc });
  coverage.session.expiresAt = Date.parse('2026-11-30T15:55:00Z') / 1000;
  const cliCoverage = coverage.run();
  const expectedWindow = {
    opensAt: '2026-11-30T14:00:00.000Z', freezeAt: '2026-11-30T14:10:00.000Z',
    submitBy: '2026-11-30T14:40:00.000Z', closesAt: closesAtUtc,
  };
  assert.equal(cliCoverage.closesAtUtc, expectedWindow.closesAt);
  assert.equal(cliCoverage.outerExpiryUtc, '2026-11-30T15:55:00.000Z');
  assert.equal(coverage.requests.length, 3);

  const fixture = setup(t, { cliCoverage, coverageDirectory: coverage.directory });
  const preflightReviewBytes = fixture.input.reviewBytes;
  const preflight = JSON.parse(preflightReviewBytes);
  assert.deepEqual(preflight.windowUtc, expectedWindow);
  assert.deepEqual(createFirstOpenSharedTrialPreflightReview(preflight), preflightReviewBytes);
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_PASSED', JSON.stringify(result.stop));
  assert.deepEqual(result.windowUtc, expectedWindow);
  assert.equal(result.installationAuthorized, false);
  assert.deepEqual(fixture.requests, fixture.expected.map(row => row.key));
  assert.deepEqual(result.usage, { providerCalls: 26, nativeAuthReserved: 0, nativeRotationObserved: false, chargedPreflightUnits: 26, reused: 0 });

  const reviewBytes = createFirstOpenSharedTrialWindowReview({ preflightReviewBytes });
  const review = JSON.parse(reviewBytes);
  const timing = bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256: sha256(reviewBytes) });
  assert.deepEqual(review.windowUtc, expectedWindow);
  assert.ok(timing);
  assert.deepEqual({ opensAt: timing.opensAt, freezeAt: timing.freezeBy, submitBy: timing.submitBy, closesAt: timing.closesAt }, expectedWindow);
  assert.ok(review.stages.every(stage => stage.submitBefore === (stage.id === 'forward' ? expectedWindow.freezeAt : expectedWindow.submitBy)));
  assert.equal(review.installationAuthorized, false);
});

test('on-demand review rejects a missing forward phase, an extension beyond two hours and changed cutoffs', t => {
  const coverage = coverageSetup(t, { closesAtUtc: '2026-11-30T15:50:00.000Z' });
  const coverageInput = JSON.parse(coverage.input.reviewBytes);
  for (const closesAtUtc of ['2026-11-30T15:40:00.000Z', '2026-11-30T16:00:00.001Z']) {
    assert.throws(() => createFirstOpenSharedTrialCliCoverageReview({ ...coverageInput, closesAtUtc }), /T42_TRIAL_CLI_COVERAGE/);
  }

  const fixture = setup(t, { cliCoverage: coverage.run(), coverageDirectory: coverage.directory });
  const preflight = JSON.parse(fixture.input.reviewBytes);
  const windowUtc = { ...preflight.windowUtc, freezeAt: '2026-11-30T14:11:00.000Z' };
  const tamperedPreflight = json({ ...preflight, windowUtc });
  assert.throws(() => createFirstOpenSharedTrialWindowReview({ preflightReviewBytes: tamperedPreflight }), /PREFLIGHT_SCOPE/);

  const review = JSON.parse(createFirstOpenSharedTrialWindowReview({ preflightReviewBytes: fixture.input.reviewBytes }));
  const reviewBytes = json({ ...review, windowUtc });
  assert.equal(bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256: sha256(reviewBytes) }), null);
  assert.equal(fixture.requests.length, 0);
});

test('on-demand preparation derives the opening and chooses the earliest verified cutoff', () => {
  const generationSha256 = '1'.repeat(64);
  const input = {
    recordedAtLocal: '2026-11-30T08:54:05.010-05:00', preparationMs: 61_000,
    loginStartedAtLocal: '2026-11-30T08:52:00-05:00', loginObservedAtLocal: '2026-11-30T08:53:00-05:00',
    operatorAvailableThroughLocal: '2026-11-30T11:30:00-05:00', cliExpiryUtc: '2026-11-30T16:30:00.000Z',
    generationSha256,
    readSession: () => ({ generation: generationSha256, refreshPresent: true, expiresAt: Date.parse('2026-11-30T14:08:00Z') }),
  };
  const prepare = overrides => JSON.parse(createFirstOpenSharedTrialOnDemandCoverageReview({ ...input, ...overrides }));
  const prepared = prepare();
  assert.equal(prepared.opensAtUtc, '2026-11-30T13:56:00.000Z');
  assert.equal(prepared.closesAtUtc, '2026-11-30T15:56:00.000Z');
  assert.equal(prepared.maxReadAttempts, 3);
  assert.equal(prepared.nativeAuthReserve, 0);
  assert.equal(prepared.installationAuthorized, false);

  assert.equal(prepare({ cliExpiryUtc: '2026-11-30T15:48:36.000Z' }).closesAtUtc, '2026-11-30T15:48:35.999Z');
  assert.equal(prepare({ operatorAvailableThroughLocal: '2026-11-30T10:41:00-05:00' }).closesAtUtc, '2026-11-30T15:41:00.000Z');
  const scanThrough = JSON.parse(readFileSync(parentEvidence)).evidence.scanEvidenceThroughUtc;
  const scanBound = prepare({
    recordedAtLocal: '2026-11-30T12:08:05.010-05:00', loginStartedAtLocal: '2026-11-30T12:06:00-05:00',
    loginObservedAtLocal: '2026-11-30T12:07:00-05:00', operatorAvailableThroughLocal: '2026-11-30T15:00:00-05:00',
    cliExpiryUtc: '2026-11-30T20:00:00.000Z', readSession: () => ({ ...input.readSession(), expiresAt: Date.parse('2026-11-30T17:22:00Z') }),
  });
  assert.equal(scanBound.opensAtUtc, '2026-11-30T17:10:00.000Z');
  assert.equal(Date.parse(scanBound.closesAtUtc), Date.parse(scanThrough) - 1);

  assert.throws(() => prepare({ operatorAvailableThroughLocal: '2026-11-30T10:36:00-05:00' }), /ON_DEMAND_WITHDRAWAL_COVERAGE/);
  assert.throws(() => prepare({ readSession: () => ({ ...input.readSession(), expiresAt: Date.parse('2026-11-30T14:02:00Z') }) }),
    /FRESH_PREFLIGHT_SESSION_REQUIRED/);
});

test('fresh coverage refuses mistimed session proof, extra event pages, or a replay after the first call', t => {
  const premature = coverageSetup(t);
  assert.throws(() => premature.run({ readSession: () => ({ ...premature.input.readSession(), expiresAt: Date.parse('2026-11-30T14:06:00Z') }) }),
    /FRESH_PREFLIGHT_SESSION_REQUIRED/);
  assert.deepEqual(premature.requests, []);
  assert.deepEqual(readdirSync(premature.directory), []);
  const extra = coverageSetup(t);
  assert.throws(() => extra.run({ call(request) {
    const result = extra.input.call(request);
    return request.action === 'lookup-events' ? { ...result, NextToken: 'do-not-follow' } : result;
  } }), /EVENT_PAGE/);
  assert.deepEqual(extra.requests.map(row => row.action), ['get-caller-identity', 'lookup-events']);
  assert.throws(() => extra.run(), /ATTEMPT_USED/);
  const stale = coverageSetup(t);
  stale.session.expiresAt = Date.parse('2026-11-30T16:00:00Z') / 1000;
  assert.throws(() => stale.run(), /SESSION_EXPIRY/);
});

test('fresh preflight rejects a replaced login before claiming the only window slot and role failure stops at the real read', t => {
  const coverage = coverageSetup(t);
  const cliCoverage = coverage.run();
  const missingArtifact = setup(t, { cliCoverage });
  assert.throws(() => missingArtifact.run(), /ARTIFACT_UNAVAILABLE/);
  assert.deepEqual(missingArtifact.requests, []);
  const fixture = setup(t, { cliCoverage, coverageDirectory: coverage.directory, onRequest(key, _parameters, fallback) {
    if (key === 'AWSServiceRoleForRDS') throw providerError('NoSuchEntity');
    return fallback();
  } });
  assert.throws(() => fixture.run({ readSession: () => ({ ...fixture.input.readSession(), generation: '9'.repeat(64) }) }),
    /FRESH_PREFLIGHT_SESSION_REQUIRED/);
  assert.deepEqual(fixture.requests, []);
  assert.deepEqual(readdirSync(fixture.input.evidenceDirectory).filter(name => name.startsWith('preflight-')), []);
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.equal(result.stop.key, 'AWSServiceRoleForRDS');
  assert.equal(fixture.requests.at(-1), 'AWSServiceRoleForRDS');
});

test('fresh preflight halts on a cache rotation during its sole STS request', t => {
  const coverage = coverageSetup(t);
  const fixture = setup(t, { cliCoverage: coverage.run(), coverageDirectory: coverage.directory });
  const original = fixture.input.readSession();
  let current = original;
  const result = fixture.run({ readSession: () => current, call(request) {
    const answer = fixture.input.call(request);
    current = { ...original, generation: '2'.repeat(64) };
    return answer;
  } });
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.equal(result.stop.reason, 'T42_TRIAL_PROFILE_GENERATION_CHANGED_DURING_REQUEST');
  assert.deepEqual(fixture.requests, ['identity']);
  assert.equal(result.usage.nativeAuthReserved, 0);
});

test('the sealed November 29 preflight still rebuilds to the exact historical bytes', () => {
  const original = readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-1220.preflight.review.json', import.meta.url));
  assert.deepEqual(createFirstOpenSharedTrialPreflightReview(JSON.parse(original)), original);
});

function assertWholeBatch(fixture, result, rotated) {
  assert.equal(result.state, 'PREFLIGHT_PASSED', JSON.stringify(result.rows.filter(row => !row.passed)));
  assert.deepEqual(result.rows.map(row => row.key), fixture.expected.map(row => row.key));
  assert.equal(result.rows.length, 26);
  assert.ok(result.rows.every(row => row.passed));
  assert.deepEqual(fixture.requests, fixture.live.map(row => row.key));
  assert.equal(new Set(fixture.requests).size, 25);
  assert.equal(result.usage.providerCalls, 25);
  assert.equal(result.usage.nativeAuthReserved, 1);
  assert.equal(result.usage.nativeRotationObserved, rotated);
  assert.equal(result.usage.chargedPreflightUnits, 26);
  assert.equal(result.usage.reused, 1);
  assert.equal(result.scopeSha256, fixture.reviewSha256);
  assert.equal(result.deviceClockLocal, deviceClockLocal);
  assert.deepEqual(result.cliSessionEvidence, {
    reviewedOuterExpiryUtc: '2026-11-30T00:08:14.000Z', observedShortExpiryUtc: new Date(shortTokenExpires).toISOString(),
  });
  assert.ok(shortTokenExpires < Date.parse(result.windowUtc.closesAt));
  assert.equal(result.installationAuthorized, false);
  assert.equal(result.rows.find(row => row.key === 'AWSServiceRoleForRDS').source, 'pinned-prior-read');
  assert.equal(result.rows.find(row => row.key === 'AWSServiceRoleForElasticLoadBalancing').source, 'profile');
  assert.equal(JSON.stringify(result).includes(secret), false);
  const files = readdirSync(fixture.input.evidenceDirectory);
  assert.equal(files.length, 3);
  for (const file of files) {
    const bytes = readFileSync(path.join(fixture.input.evidenceDirectory, file), 'utf8');
    assert.equal(bytes.includes(secret), false, `unprojected provider bytes in ${file}`);
  }
  const receipt = files.find(file => file.endsWith('.result.json'));
  assert.deepEqual(JSON.parse(readFileSync(path.join(fixture.input.evidenceDirectory, receipt), 'utf8')), result);
  const journal = files.find(file => file.endsWith('.events.ndjson'));
  const events = readFileSync(path.join(fixture.input.evidenceDirectory, journal), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.state === 'ATTEMPTED').map(event => event.key), fixture.requests);
  for (const [index, event] of events.entries()) {
    if (event.state === 'ATTEMPTED') assert.equal(events[index + 1]?.key, event.key);
  }
}

test('completes the 26 original rows in order with 25 exact provider calls and a safe receipt', t => {
  const fixture = setup(t);
  let captured;
  assertWholeBatch(fixture, fixture.run({ captureApprovedPlatformBaseline: value => { captured = value; } }), false);
  assert.equal(captured.Stacks[0].StackId, fixture.expected.find(row => row.key === 'platformStack').parameters.StackName);
  assert.match(JSON.stringify(captured), new RegExp(secret));
});

test('counts one native cache rotation during the identity read within the original cap', t => {
  const fixture = setup(t, { rotateAt: 'identity' });
  assertWholeBatch(fixture, fixture.run(), true);
});

test('rejects changed approval scope, expired or future approval, late window, and wrong console identity without reserving a slot', t => {
  const fixture = setup(t);
  const { approval, consoleEvidence } = fixture;
  const forged = JSON.parse(fixture.input.reviewBytes);
  forged.selectors[0].limit = 2;
  const forgedBytes = Buffer.from(JSON.stringify(forged, null, 2) + '\n');
  const forgedSha = sha256(forgedBytes);
  for (const invalid of [
    { reviewBytes: Buffer.concat([fixture.input.reviewBytes, Buffer.from('\n')]) },
    { reviewBytes: forgedBytes, approvalBytes: json({ ...approval, reviewSha256: forgedSha }),
      consoleEvidenceBytes: json({ ...consoleEvidence, reviewSha256: forgedSha }) },
    { approvalBytes: json({ ...approval, reviewSha256: '0'.repeat(64) }) },
    { approvalBytes: json({ ...approval, approvedAtLocal: '2026-11-28T10:21:00-05:00' }) },
    { approvalBytes: json({ ...approval, approvedAtLocal: '2026-11-29T10:28:00-05:00' }) },
    { approvalBytes: json({ ...approval, installationAuthorized: true }) },
    { consoleEvidenceBytes: json({ ...consoleEvidence, iamUser: 'foreign' }) },
    { consoleEvidenceBytes: json({ ...consoleEvidence, authenticationHost: 'signin.aws.amazon.com' }) },
    { consoleEvidenceBytes: json({ ...consoleEvidence, operatorAvailableThroughCutoff: false }) },
    { deviceClockLocal: '2026-11-29T15:24:00+00:00' },
    { deviceClockLocal: '2026-11-29T10:29:00-05:00' },
    { now: () => Date.parse(starts) },
  ]) {
    assert.throws(() => fixture.run(invalid));
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(readdirSync(fixture.input.evidenceDirectory), []);
  }
  assertWholeBatch(fixture, fixture.run(), false);
});

test('rejects planning a window after the pinned RDS service role observation expires', () => {
  assert.throws(() => createFirstOpenSharedTrialPreflightReview({
    opensAtLocal: '2026-11-29T12:23:17-05:00', recordedAtLocal: '2026-11-29T12:13:00-05:00',
  }), /T42_PREFLIGHT_REUSED_FACT_EXPIRED/);
});

test('an unknown provider outcome stops the batch and prevents a fresh process from reclaiming its scope', t => {
  const fixture = setup(t, { onRequest(key, _input, fallback) {
    if (key === 'platformStack') throw new Error('T42_PROFILE_CLI_PROCESS_UNKNOWN', { cause: new Error(secret) });
    return fallback();
  } });
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.equal(result.installationAuthorized, false);
  assert.deepEqual(fixture.requests, ['identity', 'platformStack']);
  assert.equal(JSON.stringify(result).includes(secret), false);
  const receipt = readdirSync(fixture.input.evidenceDirectory).find(file => file.endsWith('.result.json'));
  unlinkSync(path.join(fixture.input.evidenceDirectory, receipt));
  const reviewBytes = createFirstOpenSharedTrialPreflightReview({ opensAtLocal: starts, recordedAtLocal: '2026-11-29T10:19:00-05:00' });
  const reviewSha256 = sha256(reviewBytes);
  assert.throws(() => fixture.run({ reviewBytes,
    approvalBytes: json({ ...fixture.approval, reviewSha256 }),
    consoleEvidenceBytes: json({ ...fixture.consoleEvidence, reviewSha256 }),
    call: () => assert.fail('attempted to resume a consumed window'),
  }), /T42_PREFLIGHT_ATTEMPT_USED/);
  assert.deepEqual(fixture.requests, ['identity', 'platformStack']);
});

test('a changed cache during a resource request fences all further reads instead of reserving another identity call', t => {
  const fixture = setup(t, { rotateAt: 'platformStack' });
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.deepEqual(fixture.requests, ['identity', 'platformStack']);
  assert.equal(result.installationAuthorized, false);
});

test('a response at the opening cutoff cannot finish preflight or permit another dispatch', t => {
  let wall = firstRead;
  const fixture = setup(t, { onRequest(key, _input, fallback) {
    if (key === 'platformStack') wall = Date.parse(starts);
    return fallback();
  } });
  const result = fixture.run({ now: () => wall });
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.equal(result.stop.key, 'platformStack');
  assert.deepEqual(fixture.requests, ['identity', 'platformStack']);
  assert.equal(result.installationAuthorized, false);
});

test('wrong stable STS identity cannot authorize resource reads', t => {
  const fixture = setup(t, { rotateAt: 'identity', onRequest: () => ({ ...identity, UserId: 'other-stable-identifier' }) });
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.deepEqual(fixture.requests, ['identity']);
  assert.equal(result.installationAuthorized, false);
});

test('critical network mismatch never sends a later read or makes the receipt ready', t => {
  const fixture = setup(t, { onRequest(key, _input, fallback) {
    if (key === 'enableDnsSupport') return { VpcId: vpcId, EnableDnsSupport: { Value: false } };
    return fallback();
  } });
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.equal(result.installationAuthorized, false);
  assert.equal(result.rows.find(row => row.key === 'enableDnsSupport').passed, false);
  assert.equal(fixture.requests.at(-1), 'enableDnsSupport');
  assert.ok(!fixture.requests.includes('enableDnsHostnames'));
});

test('an empty successful RDS response cannot impersonate the exact provider not-found outcome', t => {
  const fixture = setup(t, { onRequest(key, _input, fallback) {
    if (key === 'rdsName') return { DBInstances: [] };
    return fallback();
  } });
  const result = fixture.run();
  assert.equal(result.state, 'PREFLIGHT_STOPPED');
  assert.equal(result.rows.find(row => row.key === 'rdsName').passed, false);
  assert.equal(fixture.requests.at(-1), 'rdsName');
  assert.equal(result.installationAuthorized, false);
});
