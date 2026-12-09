import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runT42HostedRuntimeAwsReads } from '../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-aws-reads.mjs';
import { renderT42HostedEcrLedgerBucketGuard } from '../ops/releases/first-open-ecr-hosted-ledger.mjs';

const scope = JSON.parse(readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.pending.json', import.meta.url)));
const { account, region, awsOperator } = scope;
const { roles, archiveBucket } = scope.preparedChoice;
const privateFixture = 'fixture-sensitive-content-excluded';
const stackName = scope.aws.find(row => row.operation === 'DescribeStacks').input.StackName;
const policy = Statement => ({ Version: '2012-10-17', Statement });
const arn = name => `arn:aws:iam::${account}:role/${name}`;
const original = ` { "Resources": { "Fixture": "${privateFixture}" } }\r\n`;
const sha = data => createHash('sha256').update(data).digest('hex');

function failed(code) { throw Object.assign(Error(privateFixture), { code }); }

function fixture(row) {
  const { input, operation } = row;
  switch (operation) {
    case 'GetCallerIdentity': return { Account: account, Arn: awsOperator.arn, UserId: awsOperator.userId };
    case 'GetBucketVersioning': return { Status: 'Enabled' };
    case 'GetBucketOwnershipControls': return { OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] } };
    case 'GetPublicAccessBlock': return { PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true,
      BlockPublicPolicy: true, RestrictPublicBuckets: true } };
    case 'GetBucketPolicy': return { Policy: JSON.stringify(policy([
      ...renderT42HostedEcrLedgerBucketGuard({ publisherPrincipalArn: arn(roles.custodyCandidate), readerPrincipalArn: arn(roles.readerCandidate) }).Statement,
      { Sid: privateFixture, Effect: 'Deny', Action: 's3:DeleteObject', Resource: `arn:aws:s3:::${archiveBucket}/worker-v5/*` },
    ])) };
    case 'GetBucketLifecycleConfiguration': return { Rules: [{ ID: privateFixture, Status: 'Enabled', Filter: { Prefix: 'worker-v5/' }, Expiration: { Days: 3 } }] };
    case 'ListObjectVersions': return { Name: input.Bucket, Prefix: input.Prefix, MaxKeys: 1, IsTruncated: false };
    case 'GetOpenIDConnectProvider': return { Url: 'token.actions.githubusercontent.com', ClientIDList: ['sts.amazonaws.com', privateFixture] };
    case 'GetRole': {
      if ([roles.readerCandidate, roles.custodyCandidate].includes(input.RoleName)) return failed('NoSuchEntity');
      const isPlatform = input.RoleName === roles.platform;
      const roleId = isPlatform ? 'AROAV3GNMXTZID6CJJBA2' : 'AROAV3GNMXTZA2DT2FTQA';
      const boundary = isPlatform ? 'TechlongSandboxPlatformImagePublishBoundaryV1' : 'TechlongSandboxInstanceReleasePublisherBoundaryV1';
      return { Role: { Arn: arn(input.RoleName), RoleName: input.RoleName, RoleId: roleId,
        AssumeRolePolicyDocument: policy([]), PermissionsBoundary: { PermissionsBoundaryArn: `arn:aws:iam::${account}:policy/${boundary}` },
        Description: privateFixture } };
    }
    case 'DescribeStacks': return { Stacks: [{ StackId: stackName, StackName: stackName.split('/')[1], StackStatus: 'UPDATE_COMPLETE',
      Outputs: [{ OutputKey: 'internal', OutputValue: privateFixture }] }] };
    case 'GetTemplate': return { StagesAvailable: ['Original', 'Processed'], TemplateBody: original };
    case 'DescribeRepositories': return { repositories: input.repositoryNames.map(repositoryName => ({ repositoryName, registryId: account,
      repositoryArn: `arn:aws:ecr:${region}:${account}:repository/${repositoryName}`,
      repositoryUri: `${account}.dkr.ecr.${region}.amazonaws.com/${repositoryName}`, imageTagMutability: 'IMMUTABLE' })) };
    case 'GetRepositoryPolicy':
      if (input.repositoryName === 'techlong-sandbox-platform-web') return failed('RepositoryPolicyNotFoundException');
      return { registryId: account, repositoryName: input.repositoryName,
        policyText: JSON.stringify(policy([{ Sid: privateFixture, Effect: 'Allow' }])) };
    default: throw Error('unexpected fixture selector');
  }
}

function harness({ respond = fixture, canSend = () => true, approvedScope = scope, onNote } = {}) {
  const calls = [];
  const notes = [];
  const result = runT42HostedRuntimeAwsReads({ approvedScope, canSend, note: event => {
    notes.push(event);
    return onNote?.(event);
  }, send: row => {
    assert.ok(Object.isFrozen(row) && Object.isFrozen(row.input));
    assert.equal(row.maxAttempts, 1);
    calls.push(row);
    return respond(row);
  } });
  return { calls, notes, result };
}

test('dispatches exactly the approved 18 rows, and records sanitized metadata and Original hash', async () => {
  const run = harness();
  const result = await run.result;
  assert.deepEqual(run.calls, scope.aws);
  assert.equal(result.attempts, 18);
  assert.equal(result.responses, 18);
  assert.equal(result.projected, 18);
  assert.equal(result.identityConfirmed, true);
  assert.equal(result.stop, null);
  assert.equal(run.notes.filter(note => note.state === 'REQUEST_STARTED').length, 18);
  assert.equal(run.notes.filter(note => note.state === 'EXPECTED_ABSENT').length, 3);
  const row = key => result.entries.find(item => item.key === key).projection;
  assert.equal(row('bucketVersioning').versioningEnabled, true);
  assert.equal(row('bucketOwnership').bucketOwnerEnforced, true);
  assert.equal(row('bucketPublicAccess').privateBucketControls, true);
  assert.equal(row('bucketPolicy').ledgerGuardReadbackComplete, true);
  assert.equal(row('bucketLifecycle').ledgerNonExpiryConfirmed, true);
  assert.equal(row('ledgerPrefix').inventoryEmpty, true);
  assert.equal(row('archivePrefix').inventoryEmpty, true);
  assert.equal(row('publisherOriginal').originalSha256, sha(original));
  assert.equal(row('readerCandidate').nameAvailable, true);
  assert.equal(row('ecrRepositories').repositories.every(item => item.immutableWithoutExclusions), true);
  assert.equal(JSON.stringify([run.notes, result]).includes(privateFixture), false);
});

test('records independent S3/IAM failures and continues, but only reads Original after confirmed terminal stack', async () => {
  const run = harness({ respond: row => {
    switch (row.operation) {
      case 'GetBucketOwnershipControls': return failed('AccessDenied');
      case 'GetBucketLifecycleConfiguration': return failed('NoSuchLifecycleConfiguration');
      case 'ListObjectVersions': return { ...fixture(row), DeleteMarkers: [{ Key: `${row.input.Prefix}fixture` }] };
      case 'GetOpenIDConnectProvider': throw Error(privateFixture);
      case 'DescribeStacks': return { Stacks: [{ StackId: stackName, StackName: stackName.split('/')[1], StackStatus: 'UPDATE_IN_PROGRESS' }] };
      default: return fixture(row);
    }
  } });
  const { attempts, responses, entries } = await run.result;
  assert.equal(attempts, 17);
  assert.equal(responses, 16);
  const row = key => entries.find(item => item.key === key);
  assert.equal(row('bucketOwnership').code, 'AccessDenied');
  assert.equal(row('bucketLifecycle').state, 'EXPECTED_ABSENT');
  assert.equal(row('ledgerPrefix').projection.inventoryEmpty, false);
  assert.equal(row('archivePrefix').projection.deleteMarkers, 1);
  assert.equal(row('oidcProvider').code, 'AWS_PROVIDER_RESULT_UNCONFIRMED');
  assert.equal(row('publisherOriginal').code, 'AWS_STACK_NOT_CONFIRMED_TERMINAL');
  assert.equal(row('ecrRepositories').state, 'OBSERVED');
  assert.equal(run.calls.some(call => call.operation === 'GetTemplate'), false);
  assert.equal(JSON.stringify(entries).includes(privateFixture), false);
});

test('does not mistake conflicting lifecycle rules, occupied role or malformed Original for readiness', async () => {
  const run = harness({ respond: row => {
    if (row.operation === 'GetBucketLifecycleConfiguration') return { Rules: [
      { Status: 'Enabled', Filter: {}, Expiration: { Days: 1 } },
      { Status: 'Enabled', Filter: { And: { Prefix: scope.preparedChoice.archivePrefix + '/', ObjectSizeGreaterThan: 300_000_000 } },
        Transitions: [{ Days: 3 }] },
      { Status: 'Disabled', Filter: {}, Expiration: { Days: 1 } },
    ] };
    if (row.operation === 'GetRole' && row.input.RoleName === roles.readerCandidate) {
      return { Role: { RoleName: roles.readerCandidate, Arn: arn(roles.readerCandidate), Description: privateFixture } };
    }
    if (row.operation === 'GetTemplate') return { TemplateBody: { Resources: {} }, StagesAvailable: ['Original'] };
    return fixture(row);
  } });
  const { entries } = await run.result;
  const row = key => entries.find(item => item.key === key);
  assert.equal(row('bucketLifecycle').projection.ledgerExpiryRules, 1);
  assert.equal(row('bucketLifecycle').projection.archiveLifecycleRules, 2);
  assert.equal(row('readerCandidate').projection.nameAvailable, false);
  assert.equal(row('publisherOriginal').code, 'AWS_ORIGINAL_UNCONFIRMED');
  assert.equal(row('tenantRepositoryPolicy').state, 'OBSERVED');
});

test('invalid identity sends only STS and leaves upstream independent branches to the caller', async () => {
  const run = harness({ respond: row => ({ ...fixture(row), UserId: privateFixture }) });
  const { attempts, identityConfirmed, stop, entries } = await run.result;
  assert.equal(attempts, 1);
  assert.equal(identityConfirmed, false);
  assert.equal(stop, 'AWS_IDENTITY_GATE');
  assert.equal(entries[0].code, 'AWS_IDENTITY_MISMATCH');
  assert.equal(entries.slice(1).every(item => item.state === 'SKIPPED'), true);
  assert.equal(JSON.stringify(entries).includes(privateFixture), false);
});

test('closed window after starting a journal record never sends the recorded request', async () => {
  let canSend = true;
  const run = harness({ canSend: () => canSend, onNote: note => {
    if (note.key === 'bucketVersioning' && note.state === 'REQUEST_STARTED') canSend = false;
  } });
  const { attempts, stop, entries } = await run.result;
  assert.equal(attempts, 1);
  assert.equal(stop, 'AWS_SEND_WINDOW_CLOSED');
  assert.equal(entries[1].state, 'SKIPPED');
  assert.deepEqual(run.calls.map(row => row.operation), ['GetCallerIdentity']);
});

test('changed AWS selectors, counts, time and identity are rejected before any send', async () => {
  for (const alter of [
    altered => { altered.aws[6].input.MaxKeys = 2; },
    altered => { altered.aws[7].input.Prefix = 'worker-v5/'; },
    altered => { altered.aws[14].input.TemplateStage = 'Processed'; },
    altered => { altered.aws[17].input.repositoryName = 'another-repository'; },
    altered => { altered.aws[17].maxAttempts = 2; },
    altered => { altered.aws.push(altered.aws[0]); },
    altered => { altered.window.endUtc = '2026-11-28T17:16:00.000Z'; },
    altered => { altered.awsOperator.userId = privateFixture; },
  ]) {
    const approvedScope = structuredClone(scope);
    alter(approvedScope);
    const run = harness({ approvedScope });
    await assert.rejects(run.result, /AWS_APPROVED_SCOPE_MISMATCH/);
    assert.equal(run.calls.length, 0);
    assert.equal(run.notes.length, 0);
  }
});
