import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  requireEcrReview, selectEcrPush, verifyEcrUpload,
} from '../.github/scripts/ecr-branch-release.mjs';

const owner = 14145707;
const environment = { name: 'techlong-sandbox-ecr-publish' };
const platform = { repository: 'veinyyxy/TechlongSoftware', id: '1323312747', ecr: 'techlong-sandbox-platform-web' };
const tenant = { repository: 'veinyyxy/SpeedFeast_Backend_main', id: '1064124445', ecr: 'techlong-sandbox-speedfeast' };

function source(target, branch = 'main', selected) {
  const env = {
    ECR_RELEASE_BRANCH: selected,
    ECR_RELEASE_ROLE_ARN: 'arn:aws:iam::402010193138:role/test-ecr-release',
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
  assert.deepEqual(selectEcrPush('platform', ...source(platform)), { repository: platform.repository, run: '102030' });
  assert.deepEqual(selectEcrPush('tenant', ...source(tenant, 'release/sandbox', 'release/sandbox')),
    { repository: tenant.repository, run: '102030' });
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
  assert.doesNotThrow(() => requireEcrReview([review]));
  for (const history of [[], [review, review], [{ ...review, user: { id: owner + 1 } }],
    [{ ...review, state: 'rejected' }], [{ ...review, environments: [{ name: 'techlong-sandbox-deploy' }] }]]) {
    assert.throws(() => requireEcrReview(history), /OWNER_APPROVAL/);
  }
});

const sha = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const imageId = sha('local-image-config');
const tag = 'sha-' + 'a'.repeat(40) + '-102030';

function pushed(target, config = imageId) {
  const mediaType = 'application/vnd.docker.distribution.manifest.v2+json';
  const wire = JSON.stringify({ schemaVersion: 2, mediaType, config: { digest: config }, layers: [ { digest: sha('layer') } ] });
  return { failures: [], images: [{ registryId: '402010193138', repositoryName: target.ecr,
    imageId: { imageTag: tag, imageDigest: sha(wire) }, imageManifest: wire, imageManifestMediaType: mediaType }] };
}

test('ECR readback ties the exact tag and repo to the scanned local image configuration', () => {
  for (const [role, target] of [['platform', platform], ['tenant', tenant]]) {
    const result = pushed(target);
    assert.equal(verifyEcrUpload(role, imageId, tag, result),
      '402010193138.dkr.ecr.ca-central-1.amazonaws.com/' + target.ecr + '@' + result.images[0].imageId.imageDigest);
  }
});

test('wrong repository, another image configuration and corrupted manifest are refused', () => {
  assert.throws(() => verifyEcrUpload('platform', imageId, tag, pushed(tenant)), /ECR_IDENTITY/);
  assert.throws(() => verifyEcrUpload('platform', imageId, tag, pushed(platform, sha('different'))), /IMAGE_CONFIG/);
  const result = pushed(platform);
  result.images[0].imageManifest += ' ';
  assert.throws(() => verifyEcrUpload('platform', imageId, tag, result), /MANIFEST_DIGEST/);
});
