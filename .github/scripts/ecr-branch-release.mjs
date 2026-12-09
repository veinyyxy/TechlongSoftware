import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { branchEcrPolicy, configuredBranchEcrTarget, ecrBranchSource, renderBranchEcrPublication } from '../../ops/releases/branch-ecr-target.mjs';

const digest = /^sha256:[0-9a-f]{64}$/;
const revision = /^[0-9a-f]{40}$/;
const runId = /^[1-9][0-9]{0,19}$/;
const tagPattern = /^sha-[0-9a-f]{40}-[1-9][0-9]{0,19}$/;
const supportedManifests = new Set([
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
]);

function requireValue(ok, code) {
  if (!ok) throw Error('ECR_RELEASE_' + code);
}

export function selectEcrPush(role, env, event) {
  const source = ecrBranchSource(role);
  const branch = env.ECR_RELEASE_BRANCH || 'main';
  requireValue(typeof branch === 'string' && branch.length <= 1024 && !branch.includes('\0'), 'BRANCH');
  const expectedRef = 'refs/heads/' + branch;
  try {
    execFileSync('git', ['check-ref-format', expectedRef], { stdio: 'ignore', windowsHide: true });
  } catch {
    throw Error('ECR_RELEASE_BRANCH');
  }
  requireValue(env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === expectedRef && event?.ref === expectedRef &&
    event.deleted === false, 'PUSH');
  requireValue(env.GITHUB_REPOSITORY === source.repository && env.GITHUB_REPOSITORY_ID === source.id &&
    env.GITHUB_REPOSITORY_OWNER_ID === source.ownerId && String(event.repository?.id) === source.id, 'REPOSITORY');
  requireValue(revision.test(env.GITHUB_SHA) && event.after === env.GITHUB_SHA && runId.test(env.GITHUB_RUN_ID) &&
    env.GITHUB_RUN_ATTEMPT === '1', 'RUN');
  return { repository: source.repository, ownerId: source.ownerId, run: env.GITHUB_RUN_ID, target: configuredBranchEcrTarget(env) };
}

export function requireEcrReview(history, { ownerId, target: { environment } }) {
  requireValue(Array.isArray(history), 'REVIEW');
  const reviews = history.filter(item =>
    Array.isArray(item?.environments) && item.environments.some(entry => entry?.name === environment));
  requireValue(reviews.length === 1 && reviews[0].state === 'approved' && String(reviews[0].user?.id) === ownerId,
    'OWNER_APPROVAL');
}

async function readEcrReviews({ repository, run }, token) {
  requireValue(typeof token === 'string' && token.length > 0, 'REVIEW_TOKEN');
  const response = await fetch('https://api.github.com/repos/' + repository + '/actions/runs/' + run + '/approvals', {
    headers: { accept: 'application/vnd.github+json', authorization: 'Bearer ' + token },
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  requireValue(response.ok && response.body, 'REVIEW_HTTP');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    requireValue(size <= 256 * 1024, 'REVIEW_SIZE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function guardBranchEcrRelease(role, env, event, readReviews = readEcrReviews) {
  const source = selectEcrPush(role, env, event);
  requireEcrReview(await readReviews(source, env.GH_TOKEN), source);
  const { account, region, repository, roleArn, environment } = source.target;
  return { account, region, repository, environment, target: JSON.stringify(source.target), role_arn: roleArn,
    session_policy: JSON.stringify(branchEcrPolicy(source.target)) };
}

export function verifyEcrUpload(target, imageId, tag, result) {
  const { account, region, repository } = target;
  requireValue(digest.test(imageId) && tagPattern.test(tag), 'EXPECTED_IMAGE');
  requireValue(Array.isArray(result?.images) && result.images.length === 1 &&
    Array.isArray(result.failures) && result.failures.length === 0, 'ECR_RESPONSE');
  const [image] = result.images;
  requireValue(image?.registryId === account && image.repositoryName === repository &&
    image.imageId?.imageTag === tag && digest.test(image.imageId.imageDigest) &&
    typeof image.imageManifest === 'string' && Buffer.byteLength(image.imageManifest) <= 1024 * 1024,
  'ECR_IDENTITY');
  const wire = image.imageManifest;
  const manifestDigest = 'sha256:' + createHash('sha256').update(wire).digest('hex');
  requireValue(manifestDigest === image.imageId.imageDigest, 'MANIFEST_DIGEST');
  const manifest = JSON.parse(wire);
  requireValue(manifest?.schemaVersion === 2 && supportedManifests.has(manifest.mediaType) &&
    (!image.imageManifestMediaType || image.imageManifestMediaType === manifest.mediaType) &&
    manifest.config?.digest === imageId && Array.isArray(manifest.layers), 'IMAGE_CONFIG');
  return account + '.dkr.ecr.' + region + '.amazonaws.com/' + repository + '@' + manifestDigest;
}

async function main([command, role, image, tag, responsePath, ...extra]) {
  if (command === 'guard' && image === undefined) {
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const approved = await guardBranchEcrRelease(role, process.env, event);
    await appendFile(process.env.GITHUB_OUTPUT, Object.entries(approved).map(([key, value]) => `${key}=${value}\n`).join(''));
    return;
  }
  if (command === 'confirm' && responsePath && !extra.length) {
    ecrBranchSource(role);
    const target = configuredBranchEcrTarget(process.env);
    requireValue(process.env.ECR_ACCOUNT === target.account && process.env.ECR_REGION === target.region &&
      process.env.ECR_REPOSITORY === target.repository, 'TARGET_OUTPUT');
    const result = JSON.parse(await readFile(responsePath, 'utf8'));
    console.log(verifyEcrUpload(target, image, tag, result));
    return;
  }
  if (command === 'render' && image && tag === undefined) {
    const { readPermanentTarget } = await import('../../ops/platform-hosting-deploy-v1/permanent-target.mjs');
    const { publication } = readPermanentTarget(JSON.parse(await readFile(image, 'utf8')));
    requireValue(publication, 'PUBLICATION');
    console.log(JSON.stringify(renderBranchEcrPublication(role, publication), null, 2));
    return;
  }
  throw Error('ECR_RELEASE_ARGUMENTS');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    const message = error?.message ?? '';
    console.error(/^ECR_RELEASE_[A-Z_]+$/.test(message) ? message : 'ECR_RELEASE_STOP');
    process.exitCode = 1;
  });
}
