import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createFirstOpenSharedTrialProfileCli,
  firstOpenSharedTrialProfile as profile,
  firstOpenSharedTrialProfileConfig,
  readFirstOpenSharedTrialProfileSession,
  verifyFirstOpenSharedTrialFreshCliBuild,
} from '../ops/aws-sandbox/first-open-shared-trial-profile-cli.mjs';
import {
  createFirstOpenSharedTrialProfileExecution,
  openFirstOpenSharedTrialProfileExecution,
} from '../ops/aws-sandbox/first-open-shared-trial-profile-execution.mjs';

const minute = 60_000;
const initial = Date.parse('2026-11-29T13:20:00.000Z');
const identity = {
  Account: profile.accountId,
  Arn: profile.principalArn,
  UserId: profile.principalUserId,
};
const identityRequest = { service: 'sts', action: 'get-caller-identity', parameters: {} };
const output = body => ({ status: 0, stdout: JSON.stringify(body), stderr: '' });

function nativeFixture(t, onSpawn, { preserveOriginalTemplate = false, allowFreshSignInCoverage = false,
  normalizeKnownExportZeroImports = false, authorizedImportedExports, allowRetentionDispositionReads = false,
  allowRetentionRecoveryContinuation = false, allowFinalRetentionAssociationPages = false } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 't42-profile-test-'));
  const configPath = path.join(directory, 'config');
  writeFileSync(configPath, firstOpenSharedTrialProfileConfig);
  t.after(() => {
    unlinkSync(configPath);
    rmdirSync(directory);
  });
  const calls = [];
  const cli = createFirstOpenSharedTrialProfileCli({
    configPath, requestDirectory: directory, userHome: directory, now: () => initial, preserveOriginalTemplate, allowFreshSignInCoverage,
    normalizeKnownExportZeroImports, authorizedImportedExports, allowRetentionDispositionReads, allowRetentionRecoveryContinuation,
    allowFinalRetentionAssociationPages,
    processEnv: {
      SystemRoot: 'C:/Windows', TEMP: directory, AWS_PROFILE: 'foreign', AWS_CONFIG_FILE: 'foreign.conf',
      AWS_ACCESS_KEY_ID: 'wrong-key', AWS_SECRET_ACCESS_KEY: 'wrong-secret', AWS_SESSION_TOKEN: 'wrong-session',
      AWS_ENDPOINT_URL_STS: 'https://example.invalid', AWS_LOGIN_CACHE_DIRECTORY: 'foreign-cache',
      AWS_WEB_IDENTITY_TOKEN_FILE: 'foreign-token', HTTP_PROXY: 'https://example.invalid',
    },
    spawn(binary, argv, options) {
      const data = argv[argv.indexOf('--cli-input-json') + 1];
      const requestPath = data.startsWith('file://') ? data.slice('file://'.length) : undefined;
      const call = { binary, argv, options, requestPath, parameters: JSON.parse(requestPath ? readFileSync(requestPath, 'utf8') : data) };
      calls.push(call);
      return onSpawn(call, calls.length);
    },
  });
  return { cli, calls, configPath, directory };
}

test('native entry binds exact approval bytes and window before reserving a single durable run', t => {
  const fixture = nativeFixture(t, () => assert.fail('opening must not start the AWS CLI'));
  const parentReviewSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
  const opensAt = initial + 10 * minute;
  const window = { opensAt, freezeAt: opensAt + 20 * minute, submitBy: opensAt + 50 * minute, closesAt: opensAt + 120 * minute };
  const windowUtc = Object.fromEntries(Object.entries(window).map(([key, value]) => [key, new Date(value).toISOString()]));
  const reviewBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-native-profile-continuation-review/v1', parentReviewSha256, windowUtc }));
  const scopeSha256 = createHash('sha256').update(reviewBytes).digest('hex');
  const approval = { state: 'USER_APPROVED_PROFILE_CONTINUATION', scopeSha256, parentReviewSha256 };
  const claims = new Set();
  const options = {
    approval, window, reviewBytes, configPath: fixture.configPath, requestDirectory: fixture.directory,
    userHome: fixture.directory, authorize: () => false, now: () => initial,
    claimAttempt(key) {
      if (claims.has(key)) return false;
      claims.add(key);
      return true;
    },
  };
  assert.throws(() => openFirstOpenSharedTrialProfileExecution({ ...options, reviewBytes: Buffer.from('{}') }), /APPROVAL_REQUIRED/);
  assert.throws(() => openFirstOpenSharedTrialProfileExecution({ ...options, window: { ...window, closesAt: window.closesAt + 1 } }), /LIVE_REVIEW_SCOPE/);
  assert.equal(claims.size, 0);
  assert.equal(openFirstOpenSharedTrialProfileExecution(options).usage().reads.preflight, 0);
  assert.throws(() => openFirstOpenSharedTrialProfileExecution(options), /WINDOW_ATTEMPT/);
  assert.deepEqual([...claims], ['profile-window:' + scopeSha256]);
});

test('native CLI uses the pinned login profile and removes credential and endpoint overrides', t => {
  const fixture = nativeFixture(t, () => output(identity));
  assert.deepEqual(fixture.cli({ ...identityRequest, deadlineMs: initial + 80_000 }), identity);
  assert.equal(fixture.calls.length, 1);
  const [{ binary, argv, options, parameters }] = fixture.calls;
  assert.equal(binary, profile.awsPath);
  assert.deepEqual(argv.slice(0, 6), ['sts', 'get-caller-identity', '--profile', profile.profile, '--region', profile.region]);
  assert.ok(argv.includes('--no-paginate'));
  assert.ok(argv.includes('--no-cli-pager'));
  assert.equal(argv[argv.indexOf('--cli-connect-timeout') + 1], '5');
  assert.equal(argv[argv.indexOf('--cli-read-timeout') + 1], '15');
  assert.equal(options.timeout, 20_000);
  assert.equal(options.shell, false);
  assert.equal(options.env.AWS_MAX_ATTEMPTS, '1');
  assert.equal(options.env.AWS_CONFIG_FILE, fixture.configPath);
  assert.equal(options.env.AWS_SHARED_CREDENTIALS_FILE, 'NUL');
  assert.equal(options.env.AWS_LOGIN_CACHE_DIRECTORY, path.join(fixture.directory, '.aws', 'login', 'cache'));
  assert.equal(options.env.SYSTEMROOT ?? options.env.SystemRoot, 'C:/Windows');
  for (const key of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE',
    'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ENDPOINT_URL_STS', 'HTTP_PROXY']) assert.ok(!(key in options.env));
  assert.deepEqual(parameters, {});
  assert.deepEqual(readdirSync(fixture.directory), ['config']);
});

test('native CLI checks account ARN and stable UserId on every STS response', t => {
  const responses = [
    { ...identity, Account: '000000000000' },
    { ...identity, Arn: 'arn:aws:iam::402010193138:user/other' },
    { ...identity, UserId: 'WRONG-STABLE-ID' },
    identity,
  ];
  const fixture = nativeFixture(t, (_call, index) => output(responses[index - 1]));
  for (let index = 0; index < responses.length - 1; index++) {
    assert.throws(() => fixture.cli({ ...identityRequest, deadlineMs: initial + 5_000 }), /IDENTITY_MISMATCH/);
  }
  assert.deepEqual(fixture.cli({ ...identityRequest, deadlineMs: initial + 5_000 }), identity);
  assert.equal(fixture.calls.length, 4);
});

test('only opted-in regional SignIn metadata can use the pinned coverage model', t => {
  const sessionArn = `arn:aws:signin:${profile.region}:${profile.accountId}:session/fixture`;
  const request = { service: 'signin', action: 'get-session', deadlineMs: initial + 10_000,
    parameters: { principalArn: profile.principalArn, sessionArn } };
  const ordinary = nativeFixture(t, () => assert.fail('ordinary transport must not call SignIn'));
  assert.throws(() => ordinary.cli(request), /ACTION_OUTSIDE_SCOPE/);
  const scoped = nativeFixture(t, () => output({ sessionArn, status: 'ACTIVE' }), { allowFreshSignInCoverage: true });
  assert.throws(() => scoped.cli({ ...request, action: 'list-sessions' }), /ACTION_OUTSIDE_SCOPE/);
  assert.throws(() => scoped.cli({ ...request, parameters: { ...request.parameters, sessionArn: sessionArn.replace('ca-central-1', 'us-east-1') } }),
    /PARAMETERS_OUTSIDE_SCOPE/);
  assert.equal(scoped.cli(request).status, 'ACTIVE');
  const [{ argv, options, parameters }] = scoped.calls;
  assert.deepEqual(argv.slice(0, 6), ['signin', 'get-session', '--profile', profile.profile, '--region', profile.region]);
  assert.equal(argv[argv.indexOf('--endpoint-url') + 1], 'https://signin.ca-central-1.api.aws');
  assert.match(options.env.AWS_DATA_PATH, /coverage-source[\\/]models[\\/]?$/);
  assert.deepEqual(parameters, request.parameters);
});

test('fresh native execution refuses a different CLI binary before any invocation', () => {
  assert.throws(() => verifyFirstOpenSharedTrialFreshCliBuild({ readFile(file) {
    assert.equal(file, profile.awsPath);
    return Buffer.from('different, unaudited build');
  } }), /FRESH_BUILD_MISMATCH/);
});

test('the retention transport opts into only the four additional read actions', t => {
  const requests = [
    ['cloudformation', 'get-stack-policy', { StackName: 'fixture-stack' }],
    ['ec2', 'describe-security-group-references', { GroupId: ['sg-020a6cfcbd895a476'] }],
    ['ec2', 'describe-security-group-vpc-associations', { Filters: [{ Name: 'group-id', Values: ['sg-020a6cfcbd895a476'] }] }],
    ['rds', 'describe-db-clusters', { MaxRecords: 100 }],
  ];
  const ordinary = nativeFixture(t, () => assert.fail('ordinary transport must not start the CLI'));
  const optedIn = nativeFixture(t, () => output({ ok: true }), { allowRetentionDispositionReads: true });
  const deadlineMs = initial + 10_000;
  for (const [service, action, parameters] of requests) {
    const request = { service, action, parameters, deadlineMs };
    assert.throws(() => ordinary.cli(request), /ACTION_OUTSIDE_SCOPE/);
    assert.deepEqual(optedIn.cli(request), { ok: true });
  }
  assert.throws(() => optedIn.cli({ service: 'ec2', action: 'associate-security-group-vpc', parameters: {}, deadlineMs }), /ACTION_OUTSIDE_SCOPE/);
  assert.throws(() => optedIn.cli({ service: 'rds', action: 'delete-db-subnet-group', parameters: {}, deadlineMs }), /ACTION_OUTSIDE_SCOPE/);
  assert.throws(() => optedIn.cli({ service: 'rds', action: 'describe-db-clusters', parameters: { Marker: 'next' }, deadlineMs }), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.deepEqual(optedIn.calls.map(({ argv, parameters }) => [argv[0], argv[1], parameters]), requests);
});

test('only the exact retention recovery selector can consume its own cursor once without a request file', t => {
  const requests = [
    ['ec2', 'describe-security-group-vpc-associations', 'NextToken', {
      Filters: [{ Name: 'group-id', Values: ['sg-020a6cfcbd895a476', 'sg-0d47b406e2e876d85', 'sg-03da8c35c2ec3afb2'] }], MaxResults: 1000,
    }],
    ['rds', 'describe-db-instances', 'Marker', { MaxRecords: 100 }],
    ['rds', 'describe-db-clusters', 'Marker', { MaxRecords: 100 }],
  ];
  const ordinary = nativeFixture(t, () => assert.fail('a disabled cursor path must not start the CLI'),
    { allowRetentionDispositionReads: true });
  const recoveryOnly = nativeFixture(t, () => assert.fail('the retention transport must be explicitly enabled'),
    { allowRetentionRecoveryContinuation: true });
  const deadlineMs = initial + 10_000;
  for (const [service, action, cursorKey, parameters] of requests) {
    const expectedCursor = 'fixture opaque provider value';
    const secondCursor = 'fixture cursor from the disallowed third page';
    const request = { service, action, parameters, deadlineMs };
    const next = (value, overrides = {}) => ({ ...request, parameters: { ...parameters, [cursorKey]: value, ...overrides } });
    const fixture = nativeFixture(t, (call, index) => {
      assert.ok(call.argv.includes('--no-paginate'));
      assert.equal(call.options.env.AWS_CLI_HISTORY_ENABLED, 'false');
      if (index === 1) {
        assert.ok(call.requestPath);
        return output({ [cursorKey]: expectedCursor });
      }
      assert.equal(call.requestPath, undefined);
      assert.deepEqual(readdirSync(fixture.directory), ['config']);
      return output({ [cursorKey]: secondCursor });
    }, { allowRetentionDispositionReads: true, allowRetentionRecoveryContinuation: true });
    assert.throws(() => ordinary.cli(next(expectedCursor)), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.throws(() => recoveryOnly.cli(next(expectedCursor)), /(?:PARAMETERS|ACTION)_OUTSIDE_SCOPE/);
    assert.throws(() => fixture.cli(next(expectedCursor)), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.deepEqual(fixture.cli(request), { [cursorKey]: expectedCursor });
    assert.throws(() => fixture.cli(next('foreign cursor')), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.throws(() => fixture.cli(next(expectedCursor, { Extra: true })), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.throws(() => fixture.cli(next(expectedCursor, { StartingToken: 'unsupported' })), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.deepEqual(fixture.cli(next(expectedCursor)), { [cursorKey]: secondCursor });
    assert.throws(() => fixture.cli(next(expectedCursor)), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.throws(() => fixture.cli(next(secondCursor)), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.equal(fixture.calls.length, 2);
  }
});

test('final retention admits eight exact association pages, never a repeated cursor or a ninth page', t => {
  const options = {
    allowRetentionDispositionReads: true, allowRetentionRecoveryContinuation: true, allowFinalRetentionAssociationPages: true,
  };
  const deadlineMs = initial + 10_000;
  const parameters = {
    Filters: [{ Name: 'group-id', Values: ['sg-020a6cfcbd895a476', 'sg-0d47b406e2e876d85', 'sg-03da8c35c2ec3afb2'] }], MaxResults: 1000,
  };
  const request = { service: 'ec2', action: 'describe-security-group-vpc-associations', parameters, deadlineMs };
  const next = NextToken => ({ ...request, parameters: { ...parameters, NextToken } });
  const fixture = nativeFixture(t, (call, index) => {
    if (index > 1) {
      assert.equal(call.requestPath, undefined);
      assert.equal(call.parameters.NextToken, 'cursor-' + (index - 1));
    }
    return output({ NextToken: 'cursor-' + index });
  }, options);
  let { NextToken } = fixture.cli(request);
  for (let index = 1; index < 8; index++) {
    if (index > 1) assert.throws(() => fixture.cli(next('cursor-' + (index - 1))), /PARAMETERS_OUTSIDE_SCOPE/);
    ({ NextToken } = fixture.cli(next(NextToken)));
  }
  assert.equal(NextToken, 'cursor-8');
  assert.throws(() => fixture.cli(next(NextToken)), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.equal(fixture.calls.length, 8);

  const repeated = nativeFixture(t, (_call, index) => output({ NextToken: index === 2 ? 'second' : 'first' }), options);
  assert.equal(repeated.cli(request).NextToken, 'first');
  assert.equal(repeated.cli(next('first')).NextToken, 'second');
  assert.throws(() => repeated.cli(next('second')), /RETENTION_ASSOCIATION_CURSOR_REPEAT/);
  assert.throws(() => repeated.cli(next('first')), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.equal(repeated.calls.length, 3);

  const rds = nativeFixture(t, (_call, index) => output({ Marker: 'rds-' + index }), options);
  const list = { service: 'rds', action: 'describe-db-instances', parameters: { MaxRecords: 100 }, deadlineMs };
  const rdsNext = Marker => ({ ...list, parameters: { ...list.parameters, Marker } });
  assert.equal(rds.cli(list).Marker, 'rds-1');
  assert.equal(rds.cli(rdsNext('rds-1')).Marker, 'rds-2');
  assert.throws(() => rds.cli(rdsNext('rds-2')), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.equal(rds.calls.length, 2);
});

test('only the retention opt-in accepts the two exact platform Change Set ARNs for raw Original', t => {
  const stack = 'arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7';
  const original = ' {\n "Resources" : {}\n } ';
  const ordinary = nativeFixture(t, () => assert.fail('ordinary transport must not read a retention Change Set'),
    { preserveOriginalTemplate: true });
  const optedIn = nativeFixture(t, () => output({ TemplateBody: original, StagesAvailable: ['Original'] }),
    { preserveOriginalTemplate: true, allowRetentionDispositionReads: true });
  const request = { service: 'cloudformation', action: 'get-template', deadlineMs: initial + 10_000 };
  for (const phase of ['arm', 'cleanup']) {
    const ChangeSetName = `arn:aws:cloudformation:ca-central-1:402010193138:changeSet/t42p-20261130-1153-residue-${phase}/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`;
    const parameters = { StackName: stack, TemplateStage: 'Original', ChangeSetName };
    assert.throws(() => ordinary.cli({ ...request, parameters }), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.throws(() => optedIn.cli({ ...request, parameters: { ...parameters, StackName: 'wrong-stack' } }), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.throws(() => optedIn.cli({ ...request, parameters: { ...parameters, ChangeSetName: ChangeSetName.replace('-1153-', '-1154-') } }),
      /PARAMETERS_OUTSIDE_SCOPE/);
    assert.throws(() => optedIn.cli({ ...request, parameters: { ...parameters, TemplateStage: 'Processed' } }), /PARAMETERS_OUTSIDE_SCOPE/);
    assert.equal(optedIn.cli({ ...request, parameters }).TemplateBody, original);
  }
  assert.deepEqual(optedIn.calls.map(({ argv }) => argv.slice(0, 2)), [
    ['t42-stack-original', 'get-template'], ['t42-stack-original', 'get-template'],
  ]);
});

test('preflight Original uses the pinned wire model and rejects another stage before spawning', t => {
  const original = ' {\n "Resources" : {}\n } ';
  const fixture = nativeFixture(t, () => output({ TemplateBody: original, StagesAvailable: ['Original'] }),
    { preserveOriginalTemplate: true });
  const request = {
    service: 'cloudformation', action: 'get-template', deadlineMs: initial + 10_000,
    parameters: { StackName: 'synthetic-exact-stack', TemplateStage: 'Original' },
  };
  assert.throws(() => fixture.cli({ ...request, parameters: { ...request.parameters, TemplateStage: 'Processed' } }), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.throws(() => fixture.cli({ ...request, parameters: { ...request.parameters, ChangeSetName: 'other' } }), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.equal(fixture.cli(request).TemplateBody, original);
  assert.equal(fixture.calls.length, 1);
  const [{ argv, options, parameters }] = fixture.calls;
  assert.deepEqual(argv.slice(0, 6), ['t42-stack-original', 'get-template', '--profile', profile.profile, '--region', profile.region]);
  assert.equal(argv[argv.indexOf('--endpoint-url') + 1], 'https://cloudformation.ca-central-1.amazonaws.com');
  assert.equal(options.env.AWS_MAX_ATTEMPTS, '1');
  assert.ok(options.env.AWS_DATA_PATH.endsWith(path.sep + 'aws-cli-models' + path.sep));
  assert.deepEqual(parameters, request.parameters);
  assert.deepEqual(readdirSync(fixture.directory), ['config']);
  const changeSet = 'arn:aws:cloudformation:ca-central-1:402010193138:changeSet/t42p-20261129-1100-forward/11111111-2222-3333-4444-555555555555';
  assert.throws(() => fixture.cli({ ...request, parameters: { ...request.parameters, ChangeSetName: changeSet.replace('-forward/', '-cleanup/') } }),
    /PARAMETERS_OUTSIDE_SCOPE/);
  assert.equal(fixture.cli({ ...request, parameters: { ...request.parameters, ChangeSetName: changeSet } }).TemplateBody, original);
  assert.deepEqual(fixture.calls[1].parameters, { ...request.parameters, ChangeSetName: changeSet });
});

test('native CLI stops on expired deadline config drift unsupported request and unknown child result', t => {
  const fixture = nativeFixture(t, () => ({ status: null, error: new Error('mock sensitive child diagnostics') }));
  assert.throws(() => fixture.cli({ ...identityRequest, deadlineMs: initial }), /DEADLINE/);
  assert.throws(() => fixture.cli({ ...identityRequest, parameters: { NextToken: 'x' }, deadlineMs: initial + 500 }), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.throws(() => fixture.cli({
    service: 'secretsmanager', action: 'get-secret-value', parameters: {}, deadlineMs: initial + 500,
  }), /ACTION_OUTSIDE_SCOPE/);
  writeFileSync(fixture.configPath, firstOpenSharedTrialProfileConfig.replace('techlong-sandbox-dev', 'foreign'));
  assert.throws(() => fixture.cli({ ...identityRequest, deadlineMs: initial + 500 }), /CONFIG_MISMATCH/);
  assert.equal(fixture.calls.length, 0);
  writeFileSync(fixture.configPath, firstOpenSharedTrialProfileConfig);
  assert.throws(() => fixture.cli({ ...identityRequest, deadlineMs: initial + 500 }),
    error => /PROCESS_UNKNOWN/.test(error.message) && !error.message.includes('sensitive'));
  assert.equal(fixture.calls[0].options.timeout, 500);
  assert.equal(fixture.calls.length, 1);
});

test('cache metadata returns only locally bound generation expiry and refresh presence', () => {
  const keyId = 'ASIA' + 'A'.repeat(16);
  const expiresAt = initial + 15 * minute;
  const userHome = tmpdir();
  const observed = readFirstOpenSharedTrialProfileSession({
    userHome,
    readFile(filename, encoding) {
      const cacheKey = createHash('sha256').update(profile.principalArn).digest('hex');
      assert.equal(filename, path.join(userHome, '.aws', 'login', 'cache', cacheKey + '.json'));
      assert.equal(encoding, 'utf8');
      return JSON.stringify({ accessToken: {
        accountId: profile.accountId, accessKeyId: keyId, expiresAt: new Date(expiresAt).toISOString(),
        secretAccessKey: 'never exposed', sessionToken: 'never exposed',
      }, refreshToken: 'never exposed' });
    },
  });
  assert.deepEqual(observed, {
    generation: createHash('sha256').update(keyId).digest('hex'), expiresAt, refreshPresent: true,
  });
});

test('native CLI keeps expected provider absence typed while omitting diagnostic text', t => {
  const fixture = nativeFixture(t, () => ({
    status: 255, stdout: '', stderr: 'An error occurred (DBInstanceNotFound) when calling the DescribeDBInstances operation: mock private diagnostics',
  }));
  assert.throws(() => fixture.cli({
    service: 'rds', action: 'describe-db-instances',
    parameters: { DBInstanceIdentifier: 'reviewed-test-db' }, deadlineMs: initial + 5_000,
  }), error => error.awsErrorCode === 'DBInstanceNotFound' && !error.message.includes('private'));
  assert.equal(fixture.calls.length, 1);
});

test('native CLI reads current zero-retry errors only for the invoked operation', t => {
  const responses = [
    'aws: [ERROR]: An error occurred (DBInstanceNotFound) when calling the DescribeDBInstances operation (reached max retries: 0): mock private diagnostics',
    'aws: [ERROR]: An error occurred (DBInstanceNotFound) when calling the GetCallerIdentity operation (reached max retries: 0): mock private diagnostics',
    'aws: [ERROR]: An error occurred (DBInstanceNotFound) when calling the DescribeDBInstances operation (reached max retries: 1): mock private diagnostics',
  ];
  const fixture = nativeFixture(t, (_call, index) => ({ status: 254, stdout: '', stderr: responses[index - 1] }));
  const request = { service: 'rds', action: 'describe-db-instances',
    parameters: { DBInstanceIdentifier: 'reviewed-test-db' }, deadlineMs: initial + 5_000 };
  assert.throws(() => fixture.cli(request), error => error.awsErrorCode === 'DBInstanceNotFound' && !error.message.includes('private'));
  for (const _ of responses.slice(1)) {
    assert.throws(() => fixture.cli(request), error => error.awsErrorCode === undefined && !error.message.includes('private'));
  }
});

test('native CLI projects exact ListImports diagnostics only for the explicitly approved export', t => {
  const name = 'TechlongSandboxPlatformFirstOpenSharedV1-FirstOpenPlatformWebSecurityGroupId';
  const other = 'TechlongSandboxPlatformFirstOpenSharedV1-FirstOpenPostgresHost';
  const request = { service: 'cloudformation', action: 'list-imports', parameters: { ExportName: name }, deadlineMs: initial + 5_000 };
  const result = message => ({ status: 254, stdout: '', stderr:
    `aws: [ERROR]: An error occurred (ValidationError) when calling the ListImports operation (reached max retries: 0): ${message}\r\n` });
  const positive = `Export '${name}' is not imported by any stack.`;
  const standard = nativeFixture(t, () => result(positive));
  assert.throws(() => standard.cli(request), error => error.awsErrorCode === 'ValidationError' &&
    error.awsListImportsEvidence === undefined);

  const responses = [result(positive), result(`Export ${name} does not exist.`),
    result(`Export ${other} is not imported by any stack.`), output({ Imports: ['one-consumer'] })];
  const enabled = nativeFixture(t, (_call, index) => responses[index - 1], {
    normalizeKnownExportZeroImports: true, authorizedImportedExports: [name],
  });
  assert.throws(() => enabled.cli({ ...request, parameters: { ExportName: other } }), /PARAMETERS_OUTSIDE_SCOPE/);
  assert.equal(enabled.calls.length, 0);
  assert.deepEqual(enabled.cli(request), { Imports: [], listImportsProviderEvidence: {
    state: 'NO_IMPORTERS', exportName: name, source: 'exact-list-imports-no-importers-diagnostic', activeImports: 0,
    providerCode: 'ValidationError', providerDiagnostic: positive,
    providerDiagnosticSha256: createHash('sha256').update(positive).digest('hex'),
  } });
  for (const _ of [0, 1]) {
    assert.throws(() => enabled.cli(request), error => error.awsErrorCode === 'ValidationError' &&
      error.awsListImportsEvidence?.state === 'UNCONFIRMED' && error.awsListImportsEvidence?.providerDiagnostic === undefined);
  }
  assert.deepEqual(enabled.cli(request), { Imports: ['one-consumer'] });
  assert.equal(enabled.calls.length, 4);
});

const approval = {
  state: 'USER_APPROVED_PROFILE_CONTINUATION',
  scopeSha256: 'a'.repeat(64),
  parentReviewSha256: 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5',
};
const window = { opensAt: initial + 10 * minute, freezeAt: initial + 30 * minute,
  submitBy: initial + 60 * minute, closesAt: initial + 130 * minute };
const resourceRead = { lane: 'window', service: 'cloudformation', action: 'describe-stacks',
  parameters: { StackName: 'reviewed-platform' }, deadlineMs: window.freezeAt };
const retirement = { lane: 'window', phase: 'retirement', service: 'cloudformation', action: 'execute-change-set',
  parameters: { StackName: 'reviewed-platform', ChangeSetName: 'reviewed-retirement' },
  attemptKey: 'reviewed-retirement-attempt', deadlineMs: window.submitBy };

function executionFixture(overrides = {}) {
  let now = initial;
  let generation = '1'.repeat(64);
  let expiresAt = now + 15 * minute;
  let nextIdentity = identity;
  let nextGeneration;
  let midRequestGeneration;
  let ready = true;
  let resourceError;
  const calls = [];
  const claims = new Set();
  const executor = createFirstOpenSharedTrialProfileExecution({
    now: () => now, window, approval,
    readSession: () => ({ generation, expiresAt, refreshPresent: true }),
    call(request) {
      calls.push(request);
      if (request.service === 'sts') {
        if (nextGeneration) {
          generation = nextGeneration;
          expiresAt = now + 15 * minute;
          nextGeneration = undefined;
        }
        return nextIdentity;
      }
      if (midRequestGeneration) {
        generation = midRequestGeneration;
        expiresAt = now + 15 * minute;
        midRequestGeneration = undefined;
      }
      if (resourceError) throw resourceError;
      return { ok: true };
    },
    authorize: () => ready,
    claimAttempt(key) {
      if (claims.has(key)) return false;
      claims.add(key);
      return true;
    },
    ...overrides,
  });
  return {
    executor, calls, claims,
    moveTo(value) { now = value; },
    renew(n, proof = identity) {
      generation = String(n).repeat(64);
      expiresAt = now + 15 * minute;
      nextIdentity = proof;
    },
    queueRenew(n, proof = identity) {
      nextGeneration = String(n).repeat(64);
      nextIdentity = proof;
    },
    changeDuringRequest(n) { midRequestGeneration = String(n).repeat(64); },
    setAuthorized(value) { ready = value; },
    failResource(error) { resourceError = error; },
  };
}

test('renewal requires a fresh identity proof before another resource command', () => {
  const fixture = executionFixture();
  const { executor, calls } = fixture;
  executor.checkpoint({ lane: 'preflight' });
  fixture.moveTo(window.opensAt + minute);
  fixture.queueRenew(2);
  assert.throws(() => executor.dispatch(resourceRead));
  assert.equal(calls.length, 1);
  assert.deepEqual(executor.checkpoint({ lane: 'window' }), {
    identity, renewed: true, tokenExpiresAt: window.opensAt + 16 * minute,
  });
  assert.deepEqual(executor.dispatch(resourceRead), { ok: true });
  assert.deepEqual(calls.map(({ service, action }) => [service, action]),
    [['sts', 'get-caller-identity'], ['sts', 'get-caller-identity'], ['cloudformation', 'describe-stacks']]);
});

test('out-of-process generation changes require a new identity checkpoint', () => {
  const fixture = executionFixture();
  const { executor, calls } = fixture;
  executor.checkpoint({ lane: 'preflight' });
  fixture.moveTo(window.opensAt + minute);
  fixture.renew(2);
  assert.throws(() => executor.dispatch(resourceRead), /IDENTITY_CHECK_REQUIRED/);
  assert.equal(calls.length, 1);
  executor.checkpoint({ lane: 'window' });
  assert.deepEqual(executor.dispatch(resourceRead), { ok: true });
  assert.equal(calls.length, 3);
});

test('wrong renewed stable identity produces no resource call or mutation attempt', () => {
  const fixture = executionFixture();
  const { executor, calls, claims } = fixture;
  executor.checkpoint({ lane: 'preflight' });
  fixture.moveTo(window.opensAt + minute);
  fixture.renew(2, { ...identity, UserId: 'wrong-stable-identity' });
  assert.throws(() => executor.checkpoint({ lane: 'window' }));
  assert.throws(() => executor.dispatch(resourceRead));
  assert.equal(calls.length, 2);
  assert.equal(claims.size, 0);
});

test('profile renewal preserves evidence gates and prevents replay after an ambiguous retirement write', () => {
  const fixture = executionFixture();
  const { executor, calls, claims } = fixture;
  executor.checkpoint({ lane: 'preflight' });
  fixture.moveTo(window.freezeAt + minute);
  fixture.renew(2);
  executor.checkpoint({ lane: 'window' });
  fixture.setAuthorized(false);
  assert.throws(() => executor.dispatch(retirement));
  assert.equal(calls.length, 2);
  assert.equal(claims.size, 0);
  fixture.setAuthorized(true);
  assert.throws(() => executor.dispatch({ ...retirement, phase: 'forward', deadlineMs: window.freezeAt }));
  assert.equal(calls.length, 2);
  fixture.failResource(new Error('unknown resource mutation response'));
  assert.throws(() => executor.dispatch(retirement), /unknown resource mutation response/);
  assert.throws(() => executor.dispatch(retirement));
  assert.equal(calls.length, 3);
  assert.equal(claims.size, 1);
  fixture.moveTo(window.submitBy);
  assert.throws(() => executor.dispatch({ ...retirement, attemptKey: 'after-submit' }));
  assert.equal(calls.length, 3);
});

test('identity and possible native refresh are charged against the existing read caps', () => {
  const fixture = executionFixture();
  const { executor, calls } = fixture;
  const preflightRead = { ...resourceRead, lane: 'preflight', deadlineMs: window.opensAt };
  executor.checkpoint({ lane: 'preflight' });
  for (let attempt = 0; attempt < 24; attempt++) executor.dispatch(preflightRead);
  assert.throws(() => executor.dispatch(preflightRead), /READ_LIMIT/);
  assert.throws(() => executor.checkpoint({ lane: 'preflight' }), /IDENTITY_CHECK_LIMIT/);
  fixture.moveTo(window.opensAt + minute);
  fixture.renew(2);
  for (let attempt = 0; attempt < 16; attempt++) executor.checkpoint({ lane: 'window' });
  assert.throws(() => executor.checkpoint({ lane: 'window' }), /IDENTITY_CHECK_LIMIT/);
  for (let attempt = 0; attempt < 97; attempt++) executor.dispatch(resourceRead);
  assert.throws(() => executor.dispatch(resourceRead), /READ_LIMIT/);
  for (let attempt = 0; attempt < 7; attempt++) executor.dispatch({ ...resourceRead, lane: 'ownership' });
  assert.throws(() => executor.dispatch({ ...resourceRead, lane: 'ownership' }), /READ_LIMIT/);
  for (let attempt = 0; attempt < 3; attempt++) executor.dispatch({ ...resourceRead, lane: 'residue' });
  assert.throws(() => executor.dispatch({ ...resourceRead, lane: 'residue' }), /READ_LIMIT/);
  assert.deepEqual(executor.usage().reads, { preflight: 26, window: 129, ownership: 7, residue: 3 });
  assert.deepEqual(executor.usage().checkpoints, { preflight: 1, window: 16 });
  assert.equal(calls.length, 148);
});

test('a generation change during a write leaves the attempt unknown and stops another write', () => {
  const fixture = executionFixture();
  const { executor, calls, claims } = fixture;
  executor.checkpoint({ lane: 'preflight' });
  fixture.moveTo(window.freezeAt + minute);
  fixture.renew(2);
  executor.checkpoint({ lane: 'window' });
  fixture.changeDuringRequest(3);
  assert.throws(() => executor.dispatch(retirement), /GENERATION_CHANGED_DURING_REQUEST/);
  assert.equal(executor.usage().writeUncertain, true);
  executor.checkpoint({ lane: 'window' });
  assert.throws(() => executor.dispatch({ ...retirement, attemptKey: 'distinct-mutation-after-unknown' }), /WRITE_ATTEMPT/);
  assert.equal(calls.length, 4);
  assert.equal(claims.size, 1);
});

test('missing approval and the elapsed preflight phase stop before the native CLI', () => {
  const unapproved = executionFixture({ approval: { ...approval, state: 'PREPARED_ONLY' } });
  assert.throws(() => unapproved.executor.checkpoint({ lane: 'preflight' }), /APPROVAL_REQUIRED/);
  assert.equal(unapproved.calls.length, 0);
  const elapsed = executionFixture();
  elapsed.moveTo(window.opensAt);
  assert.throws(() => elapsed.executor.checkpoint({ lane: 'preflight' }), /PHASE_CLOSED/);
  assert.equal(elapsed.calls.length, 0);
});
