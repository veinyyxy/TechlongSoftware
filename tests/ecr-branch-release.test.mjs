import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  guardBranchEcrRelease, requireEcrReview, selectEcrPush, verifyEcrUpload,
} from '../.github/scripts/ecr-branch-release.mjs';
import { collectEcrOidcProof } from '../.github/scripts/ecr-branch-oidc-proof.mjs';
import { branchEcrTarget, renderBranchEcrPublication } from '../ops/releases/branch-ecr-target.mjs';

const owner = 14145707;
const environment = { name: 'techlong-sandbox-ecr-publish' };
const platform = { repository: 'veinyyxy/TechlongSoftware', id: '1323312747', ecr: 'techlong-sandbox-platform-web' };
const tenant = { repository: 'veinyyxy/SpeedFeast_Backend_main', id: '1064124445', ecr: 'techlong-sandbox-speedfeast' };
const sandboxScope = ecr => branchEcrTarget({ account: '402010193138', region: 'ca-central-1', repository: ecr,
  publication: { environment: environment.name, roleArn: 'arn:aws:iam::402010193138:role/test-ecr-release' } });

function source(target, branch = 'main', selected, scope = sandboxScope(target.ecr)) {
  const env = {
    ECR_RELEASE_BRANCH: selected,
    ECR_RELEASE_ROLE_ARN: scope.roleArn,
    ECR_RELEASE_ENVIRONMENT: scope.environment,
    ECR_RELEASE_TARGET: JSON.stringify(scope),
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/' + branch,
    GITHUB_SHA: 'a'.repeat(40),
    GITHUB_RUN_ID: '102030',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: target.repository,
    GITHUB_REPOSITORY_ID: target.id,
    GITHUB_REPOSITORY_OWNER_ID: String(owner),
  };
  return [env, { ref: env.GITHUB_REF, after: env.GITHUB_SHA, deleted: false, repository: { id: Number(target.id) } }];
}

test('each repository defaults to main and can use a named branch with slashes', () => {
  assert.deepEqual(selectEcrPush('platform', ...source(platform)),
    { repository: platform.repository, ownerId: String(owner), run: '102030', target: sandboxScope(platform.ecr) });
  assert.deepEqual(selectEcrPush('tenant', ...source(tenant, 'release/sandbox', 'release/sandbox')),
    { repository: tenant.repository, ownerId: String(owner), run: '102030', target: sandboxScope(tenant.ecr) });
});

test('case changes, branch globs, other branch pushes and deleted refs fail closed', () => {
  for (const [branch, selected] of [['Main', 'main'], ['main', 'feature/x'], ['release/x', 'release/*']]) {
    assert.throws(() => selectEcrPush('platform', ...source(platform, branch, selected)), /ECR_RELEASE_(?:PUSH|BRANCH)/);
  }
  const [env, event] = source(platform);
  assert.throws(() => selectEcrPush('platform', env, { ...event, deleted: true }), /PUSH/);
  assert.throws(() => selectEcrPush('platform', { ...env, GITHUB_EVENT_NAME: 'pull_request' }, event), /PUSH/);
});

test('wrong repository, changed source, reruns and foreign IAM accounts are refused', () => {
  const [env, event] = source(platform);
  assert.throws(() => selectEcrPush('tenant', env, event), /REPOSITORY/);
  assert.throws(() => selectEcrPush('platform', env, { ...event, after: 'b'.repeat(40) }), /RUN/);
  assert.throws(() => selectEcrPush('platform', { ...env, GITHUB_RUN_ATTEMPT: '2' }, event), /RUN/);
  assert.throws(() => selectEcrPush('platform', { ...env, ECR_RELEASE_ROLE_ARN: 'arn:aws:iam::123456789012:role/test' }, event), /ROLE_ARN/);
});

test('the exact run needs a single approval by the owner in the dedicated environment', () => {
  const review = { environments: [environment], user: { id: owner }, state: 'approved' };
  const approvalScope = selectEcrPush('platform', ...source(platform));
  assert.doesNotThrow(() => requireEcrReview([review], approvalScope));
  for (const history of [[], [review, review], [{ ...review, user: { id: owner + 1 } }],
    [{ ...review, state: 'rejected' }], [{ ...review, environments: [{ name: 'techlong-sandbox-deploy' }] }]]) {
    assert.throws(() => requireEcrReview(history, approvalScope), /OWNER_APPROVAL/);
  }
});

const sha = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const imageId = sha('local-image-config');
const tag = 'sha-' + 'a'.repeat(40) + '-102030';

function pushed(target, config = imageId, scope = sandboxScope(target.ecr)) {
  const mediaType = 'application/vnd.docker.distribution.manifest.v2+json';
  const wire = JSON.stringify({ schemaVersion: 2, mediaType, config: { digest: config }, layers: [ { digest: sha('layer') } ] });
  return { failures: [], images: [{ registryId: scope.account, repositoryName: scope.repository,
    imageId: { imageTag: tag, imageDigest: sha(wire) }, imageManifest: wire, imageManifestMediaType: mediaType }] };
}

test('ECR readback ties the exact tag and repo to the scanned local image configuration', () => {
  for (const target of [platform, tenant]) {
    const result = pushed(target);
    assert.equal(verifyEcrUpload(sandboxScope(target.ecr), imageId, tag, result),
      '402010193138.dkr.ecr.ca-central-1.amazonaws.com/' + target.ecr + '@' + result.images[0].imageId.imageDigest);
  }
});

test('wrong repository, another image configuration and corrupted manifest are refused', () => {
  const scope = sandboxScope(platform.ecr);
  assert.throws(() => verifyEcrUpload(scope, imageId, tag, pushed(tenant)), /ECR_IDENTITY/);
  assert.throws(() => verifyEcrUpload(scope, imageId, tag, pushed(platform, sha('different'))), /IMAGE_CONFIG/);
  const result = pushed(platform);
  result.images[0].imageManifest += ' ';
  assert.throws(() => verifyEcrUpload(scope, imageId, tag, result), /MANIFEST_DIGEST/);
});

const sample = JSON.parse(readFileSync(new URL('../ops/platform-hosting-deploy-v1/target.example.json', import.meta.url), 'utf8'));
const second = branchEcrTarget(sample);

test('render and manual review bind the same role, region, allowed account and one registry in each environment', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'ecr-target-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const sandbox = JSON.parse(JSON.stringify(sample).replaceAll('123456789012', '402010193138').replaceAll('eu-west-1', 'ca-central-1'));
  sandbox.repository = platform.ecr;
  sandbox.publication = { environment: environment.name, roleArn: sandboxScope(platform.ecr).roleArn };
  for (const material of [sandbox, sample]) {
    const path = join(folder, 'target.json');
    writeFileSync(path, JSON.stringify(material));
    const receipt = JSON.parse(execFileSync(process.execPath, ['.github/scripts/ecr-branch-release.mjs', 'render', 'platform', path], { encoding: 'utf8' }));
    const { target, repositoryVariables, environmentVariables, roleTemplate } = receipt;
    const [env, event] = source(platform, 'release/v1', 'release/v1', target);
    const output = await guardBranchEcrRelease('platform', { ...env, ...repositoryVariables, ...environmentVariables }, event,
      async ({ run }) => {
        assert.equal(run, '102030');
        return [{ environments: [{ name: material.publication.environment }], state: 'approved', user: { id: owner } }];
      });
    assert.equal(output.account, material.account);
    assert.equal(output.region, material.region);
    assert.equal(output.repository, material.repository);
    assert.equal(output.role_arn, material.publication.roleArn);
    const { Properties } = roleTemplate.Resources.EcrReleaseRole;
    assert.equal(`arn:aws:iam::${output.account}:role${Properties.Path}${Properties.RoleName}`, output.role_arn);
    const [assume] = Properties.AssumeRolePolicyDocument.Statement;
    assert.equal(assume.Principal.Federated, `arn:aws:iam::${output.account}:oidc-provider/token.actions.githubusercontent.com`);
    assert.equal(assume.Condition.StringEquals['token.actions.githubusercontent.com:sub'],
      'repo:veinyyxy@14145707/TechlongSoftware@1323312747:environment:' + material.publication.environment);
    const policy = JSON.parse(output.session_policy);
    assert.deepEqual(policy, Properties.Policies[0].PolicyDocument);
    assert.equal(policy.Statement[1].Resource, `arn:aws:ecr:${output.region}:${output.account}:repository/${output.repository}`);
    assert.ok(policy.Statement.every(statement => statement.Condition.StringEquals['aws:RequestedRegion'] === output.region));
    const response = pushed(platform, imageId, target);
    assert.equal(verifyEcrUpload(target, imageId, tag, response),
      `${output.account}.dkr.ecr.${output.region}.amazonaws.com/${output.repository}@${response.images[0].imageId.imageDigest}`);
  }
});

test('mixed account, region, repository or role never reaches the mocked AWS session', async t => {
  const [env, event] = source(platform, 'main', undefined, second);
  const legacy = sandboxScope(platform.ecr);
  const tests = [
    ['account', { ECR_RELEASE_TARGET: JSON.stringify({ ...second, account: legacy.account }) }, /ROLE_ARN/],
    ['region', { ECR_RELEASE_TARGET: JSON.stringify({ ...second, region: legacy.region }) }, /REPOSITORY_ARN/],
    ['repository', { ECR_RELEASE_TARGET: JSON.stringify({ ...second, repository: legacy.repository }) }, /REPOSITORY_ARN/],
    ['role', { ECR_RELEASE_ROLE_ARN: `arn:aws:iam::${second.account}:role/ForeignPublisher` }, /ROLE_ARN/],
    ['environment', { ECR_RELEASE_ENVIRONMENT: legacy.environment }, /ENVIRONMENT/],
  ];
  for (const [field, patch, error] of tests) await t.test(field, async () => {
    let reviews = 0, awsSessions = 0;
    await assert.rejects(async () => {
      await guardBranchEcrRelease('platform', { ...env, ...patch }, event, async () => { reviews++; return []; });
      awsSessions++;
    }, error);
    assert.deepEqual([reviews, awsSessions], [0, 0]);
  });
  const review = { environments: [{ name: legacy.environment }], user: { id: owner }, state: 'approved' };
  await assert.rejects(guardBranchEcrRelease('platform', env, event, async () => [review]), /OWNER_APPROVAL/);
});

test('workflow obtains AWS credentials and pushes only the reviewed guard outputs', () => {
  const workflow = readFileSync(new URL('../.github/workflows/platform-ecr-release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /environment: \$\{\{ vars\.ECR_RELEASE_ENVIRONMENT \}\}/);
  assert.ok(workflow.indexOf('id: release_scope') < workflow.indexOf('uses: aws-actions/configure-aws-credentials'));
  for (const [input, output] of [['aws-region', 'region'], ['allowed-account-ids', 'account'], ['role-to-assume', 'role_arn'],
    ['inline-session-policy', 'session_policy'], ['ECR_ACCOUNT', 'account'], ['ECR_REGION', 'region'], ['ECR_REPOSITORY', 'repository']]) {
    assert.ok(workflow.includes(`${input}: \${{ steps.release_scope.outputs.${output} }}`), input);
  }
  const target = renderBranchEcrPublication('platform', second).target;
  assert.throws(() => verifyEcrUpload(target, imageId, tag, pushed(platform)), /ECR_IDENTITY/);
});

test('the workflow guard CLI leaves its AWS step outputs empty for a mixed target', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ecr-guard-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const [env, event] = source(platform, 'main', undefined, second);
  const eventFile = join(directory, 'event.json');
  const outputFile = join(directory, 'outputs');
  writeFileSync(eventFile, JSON.stringify(event));
  writeFileSync(outputFile, '');
  const wrong = { ...second, repository: sandboxScope(platform.ecr).repository };
  assert.throws(() => execFileSync(process.execPath, ['.github/scripts/ecr-branch-release.mjs', 'guard', 'platform'], {
    encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, ...env, ECR_RELEASE_TARGET: JSON.stringify(wrong), GH_TOKEN: '', GITHUB_EVENT_PATH: eventFile, GITHUB_OUTPUT: outputFile },
  }), error => error.status === 1 && error.stderr.trim() === 'ECR_RELEASE_REPOSITORY_ARN');
  assert.equal(readFileSync(outputFile, 'utf8'), '');
});

test('the signed GitHub proof uses the same environment subject as the rendered IAM role', async () => {
  const [env, event] = source(platform, 'main', undefined, second);
  env.GITHUB_REF_TYPE = 'branch';
  env.GITHUB_ACTOR = 'veinyyxy';
  env.GITHUB_ACTOR_ID = String(owner);
  env.GITHUB_WORKFLOW = 'Platform branch release to ECR';
  env.GITHUB_WORKFLOW_REF = `${platform.repository}/.github/workflows/platform-ecr-release.yml@${env.GITHUB_REF}`;
  env.GITHUB_WORKFLOW_SHA = env.GITHUB_SHA;
  env.ACTIONS_ID_TOKEN_REQUEST_URL = 'https://fixture.actions.githubusercontent.com/actions/oidc?audience=sts.amazonaws.com';
  env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = 'synthetic-token';
  Object.assign(event, { before: '813bde87fb1c3f9887bd83cce19339d77ed0fb2c', created: false, forced: false,
    sender: { login: 'veinyyxy', id: owner } });
  Object.assign(event.repository, { full_name: platform.repository, owner: { id: owner } });
  const issuer = 'https://token.actions.githubusercontent.com';
  const { roleTemplate } = renderBranchEcrPublication('platform', second);
  const { Condition } = roleTemplate.Resources.EcrReleaseRole.Properties.AssumeRolePolicyDocument.Statement[0];
  const subject = Condition.StringEquals['token.actions.githubusercontent.com:sub'];
  const time = 1_800_000_000;
  const claims = { iss: issuer, aud: 'sts.amazonaws.com', sub: subject, repository: env.GITHUB_REPOSITORY,
    repository_id: env.GITHUB_REPOSITORY_ID, repository_owner: 'veinyyxy', repository_owner_id: String(owner),
    ref: env.GITHUB_REF, ref_type: 'branch', environment: second.environment, workflow: env.GITHUB_WORKFLOW,
    workflow_ref: env.GITHUB_WORKFLOW_REF, workflow_sha: env.GITHUB_SHA, sha: env.GITHUB_SHA, run_id: env.GITHUB_RUN_ID,
    run_attempt: '1', event_name: 'push', actor: 'veinyyxy', actor_id: String(owner), iat: time, nbf: time, exp: time + 60 };
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwtPart = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${jwtPart({ alg: 'RS256', kid: 'fixture' })}.${jwtPart(claims)}`;
  const jwt = input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
  const calls = [];
  const ports = { now: () => time * 1000, fetchImpl: async (url, options) => {
    calls.push(url);
    if (url === env.ACTIONS_ID_TOKEN_REQUEST_URL) {
      assert.match(options.headers.authorization, /^Bearer synthetic-token$/);
      return Response.json({ value: jwt });
    }
    assert.equal(url, issuer + '/.well-known/jwks');
    return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' }] });
  } };
  const result = await collectEcrOidcProof('platform', env, event, ports);
  assert.equal(result.subject, subject);
  assert.equal(result.environment, second.environment);
  assert.equal(result.signatureVerified, true);
  assert.equal(calls.length, 2);
  await assert.rejects(collectEcrOidcProof('platform', { ...env, ECR_RELEASE_ROLE_ARN: sandboxScope(platform.ecr).roleArn }, event, ports),
    /T42_ECR_OIDC_RELEASE_TARGET/);
  assert.equal(calls.length, 2);
});
