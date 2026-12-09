import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { P as hostedPublisher } from '../platform-image-publication-v2/plan.mjs';
import { t42RawEcrTargets } from './first-open-ecr-raw-artifacts.mjs';
import { resolveT42RawEcrHandoff } from './first-open-ecr-protected-handoff.mjs';
import { openT42ProtectedEcrLedger } from './first-open-ecr-protected-ledger.mjs';
import { openT42RawEcrIndependentReader, parseT42RawEcrReview, publishT42RawEcr } from './first-open-ecr-raw-publication.mjs';

const schema = 'techlong/t42-protected-ecr-source/v1';
const reviewSchema = 'techlong/t42-raw-ecr-publication-review/v1';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const workflowPath = value => typeof value === 'string' && /^\.github\/workflows\/[a-z0-9][a-z0-9-]*\.ya?ml$/.test(value);
const id = value => Number.isSafeInteger(value) && value > 0;

function requireBinding(condition, code) {
  if (!condition) throw Error('T42_ECR_PROTECTED_' + code);
}

function hasKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function absolutePath(value) {
  return typeof value === 'string' && isAbsolute(value) && resolve(value) === value;
}

function inside(directory, base) {
  if (!absolutePath(base)) return false;
  const difference = relative(base, directory);
  return difference === '' || (!isAbsolute(difference) && difference !== '..' && !difference.startsWith('..' + sep));
}

export function parseT42ProtectedEcrSource(text, expectedSha256) {
  requireBinding(typeof text === 'string' && text.length <= 16_384 && digest(expectedSha256) &&
    createHash('sha256').update(text).digest('hex') === expectedSha256, 'SOURCE_DIGEST');
  const source = JSON.parse(text);
  requireBinding(hasKeys(source, ['schema', 'repositoryId', 'publisher', 'artifacts', 'ledgerDirectories', 'readerTransportSha256']) &&
    source.schema === schema && source.repositoryId === hostedPublisher.repositoryId && digest(source.readerTransportSha256), 'SOURCE_SCOPE');
  const { publisher, ledgerDirectories, artifacts } = source;
  requireBinding(hasKeys(publisher, ['callerPath', 'callerCommit', 'reusablePath', 'reusableCommit']) &&
    workflowPath(publisher.callerPath) && workflowPath(publisher.reusablePath) && publisher.callerPath !== publisher.reusablePath &&
    commit(publisher.callerCommit) && commit(publisher.reusableCommit), 'WORKFLOW_SCOPE');
  requireBinding(hasKeys(ledgerDirectories, ['publisher', 'reader']) && absolutePath(ledgerDirectories.publisher) &&
    absolutePath(ledgerDirectories.reader) && !inside(ledgerDirectories.publisher, ledgerDirectories.reader) &&
    !inside(ledgerDirectories.reader, ledgerDirectories.publisher), 'DURABLE_CUSTODY');
  requireBinding(hasKeys(artifacts, ['platform', 'tenant']) && Object.values(artifacts).every(artifact =>
    hasKeys(artifact, ['runId', 'artifactId', 'headSha', 'artifactDigest']) && id(artifact.runId) && id(artifact.artifactId) &&
    commit(artifact.headSha) && typeof artifact.artifactDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(artifact.artifactDigest)) &&
    artifacts.platform.artifactId !== artifacts.tenant.artifactId, 'ARTIFACT_REVIEW');
  return source;
}

/** Claims are supplied by the trusted protected workflow from its own verified GitHub identity token. */
export function verifyT42ProtectedEcrPublisherContext(source, { env, verifiedClaims } = {}) {
  const { repository, repositoryId, actorId, ownerId, environment, subject } = hostedPublisher;
  const { callerPath, callerCommit, reusablePath, reusableCommit } = source.publisher;
  const callerRef = `${repository}/${callerPath}@refs/heads/main`;
  const expectedEnv = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repository, GITHUB_REPOSITORY_ID: String(repositoryId),
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_SHA: callerCommit, GITHUB_ACTOR_ID: actorId, GITHUB_WORKFLOW_REF: callerRef };
  requireBinding(env && Object.entries(expectedEnv).every(([key, value]) => env[key] === value), 'GITHUB_RUN');
  // GitHub assigns the run ID at dispatch. Bind it to the verified job claim instead of predicting it in the review.
  const runId = env.GITHUB_RUN_ID;
  requireBinding(typeof runId === 'string' && /^[1-9][0-9]{5,19}$/.test(runId), 'GITHUB_RUN');
  requireBinding(!Object.entries(env).some(([key, value]) => value &&
    /^(AWS_|DOCKER_HOST$|DOCKER_CONTEXT$|DOCKER_TLS_|NODE_OPTIONS$|NODE_PATH$|NODE_EXTRA_CA_CERTS$|NODE_USE_ENV_PROXY$)/.test(key)) &&
    env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'AMBIENT_OVERRIDE');
  requireBinding(absolutePath(env.RUNNER_TEMP) && absolutePath(env.GITHUB_WORKSPACE) &&
    !Object.values(source.ledgerDirectories).some(directory => inside(directory, env.RUNNER_TEMP) ||
      inside(directory, env.GITHUB_WORKSPACE)), 'EPHEMERAL_LEDGER');
  const expectedClaims = { iss: 'https://token.actions.githubusercontent.com', aud: 'sts.amazonaws.com', sub: subject,
    repository, repository_id: String(repositoryId), repository_owner_id: ownerId, actor_id: actorId,
    ref: 'refs/heads/main', event_name: 'workflow_dispatch', environment, run_id: runId, run_attempt: '1',
    sha: callerCommit, workflow_ref: callerRef, job_workflow_ref: `${repository}/${reusablePath}@${reusableCommit}`,
    job_workflow_sha: reusableCommit };
  const now = Date.now();
  requireBinding(verifiedClaims && Object.entries(expectedClaims).every(([key, value]) => verifiedClaims[key] === value) &&
    Number.isSafeInteger(verifiedClaims.iat) && Number.isSafeInteger(verifiedClaims.exp) &&
    verifiedClaims.iat * 1000 <= now + 300_000 && verifiedClaims.exp > verifiedClaims.iat && verifiedClaims.exp * 1000 > now, 'OIDC_CONTEXT');
  return { runId };
}

function checkedActivation({ reviewText, approvedSha256, sourceBindingText, sourceBindingSha256 }) {
  const source = parseT42ProtectedEcrSource(sourceBindingText, sourceBindingSha256);
  const review = parseT42RawEcrReview(reviewText, approvedSha256, sourceBindingSha256);
  requireBinding(review.schema === reviewSchema, 'REVIEW_SCHEMA');
  const now = Date.now();
  requireBinding(now >= review.startsAtMs && now < review.expiresAtMs, 'WINDOW');
  return source;
}

/** Entry for the approved protected writer job, with an independently established reader port. */
export async function runT42ProtectedEcrPublisher(input) {
  const source = checkedActivation(input);
  const { reviewText, approvedSha256, sourceBindingSha256, publisherContext, reviewedDirectory, artifactMetadata,
    writerCredentials, readerPort } = input;
  const context = verifyT42ProtectedEcrPublisherContext(source, publisherContext);
  requireBinding(readerPort?.approvedSha256 === approvedSha256 && readerPort.transportSha256 === source.readerTransportSha256 &&
    typeof readerPort.identity === 'function' && typeof readerPort.read === 'function', 'INDEPENDENT_TRANSPORT');
  const archives = await resolveT42RawEcrHandoff({ reviewedDirectory, approval: { repositoryId: source.repositoryId,
    artifacts: source.artifacts }, artifacts: artifactMetadata });
  const ledger = await openT42ProtectedEcrLedger({ directory: source.ledgerDirectories.publisher, stage: 'publisher',
    approvedSha256, sourceBindingSha256 });
  try {
    const result = await publishT42RawEcr({ reviewText, approvedSha256, sourceBindingSha256, archives, writerCredentials, readerPort,
      claimOnce: ledger.claimOnce, appendEvidence: ledger.appendEvidence });
    return { ...result, protectedRunId: context.runId };
  } finally {
    await ledger.close();
  }
}

/** Entry for a separately authorized read-only service. The approved caller authenticates its transport. */
export async function openT42ProtectedEcrReader(input) {
  const source = checkedActivation(input);
  const { reviewText, approvedSha256, sourceBindingSha256, credentials, transportSha256 } = input;
  requireBinding(transportSha256 === source.readerTransportSha256, 'INDEPENDENT_TRANSPORT');
  const ledger = await openT42ProtectedEcrLedger({ directory: source.ledgerDirectories.reader, stage: 'reader',
    approvedSha256, sourceBindingSha256 });
  const note = (state, details) => ledger.appendEvidence({ schema: reviewSchema, approvedSha256, state,
    at: new Date().toISOString(), ...details });
  let calls = 0;
  let identityConfirmed = false;
  let stopped = false;
  const requested = new Set();
  async function attempt(operation) {
    await note('ATTEMPT', { side: 'reader', operation, call: ++calls });
  }
  async function recordStop(error) {
    stopped = true;
    if (calls > 0) await note('STOP_NO_RETRY', { code: 'ECR_RESULT_UNCONFIRMED', calls, writerCalls: { platform: 0, tenant: 0 } });
    throw error;
  }
  try {
    const reader = openT42RawEcrIndependentReader({ reviewText, approvedSha256, sourceBindingSha256, credentials,
      claimOnce: async binding => {
        const claimed = await ledger.claimOnce(binding);
        if (claimed) await attempt('GetCallerIdentity');
        return claimed;
      } });
    return { approvedSha256, transportSha256,
      async identity() {
        requireBinding(!identityConfirmed && !stopped, 'READER_IDENTITY');
        try {
          const actual = await reader.identity();
          await note('RESPONSE_RECEIVED', { side: 'reader', operation: 'GetCallerIdentity', call: calls });
          await note('IDENTITY_CONFIRMED', { side: 'reader', arn: actual.Arn, userId: actual.UserId });
          identityConfirmed = true;
          return actual;
        } catch (error) { return recordStop(error); }
      },
      async read(request) {
        const target = t42RawEcrTargets.find(row => row.repositoryName === request?.repositoryName);
        requireBinding(identityConfirmed && !stopped && target && !requested.has(target.short) &&
          hasKeys(request, ['registryId', 'repositoryName', 'imageIds']) && request.registryId === '402010193138' &&
          request.imageIds?.length === 1 && hasKeys(request.imageIds[0], ['imageDigest']) &&
          request.imageIds[0].imageDigest === target.manifest, 'READER_REQUEST');
        requested.add(target.short);
        try {
          await attempt('BatchGetImage');
          const result = await reader.read(request);
          await note('RESPONSE_RECEIVED', { side: 'reader', operation: 'BatchGetImage', call: calls });
          const image = result?.images?.[0];
          requireBinding(result?.images?.length === 1 && (result.failures?.length ?? 0) === 0 &&
            image.registryId === request.registryId && image.repositoryName === target.repositoryName &&
            image.imageId?.imageDigest === target.manifest && typeof image.imageManifest === 'string' &&
            'sha256:' + createHash('sha256').update(image.imageManifest).digest('hex') === target.manifest &&
            JSON.parse(image.imageManifest).config?.digest === target.config &&
            (image.imageManifestMediaType === undefined || image.imageManifestMediaType === target.manifestMediaType), 'READER_RESULT');
          await note('INDEPENDENT_READBACK_VERIFIED', { side: target.short, repositoryName: target.repositoryName, digest: target.manifest });
          return result;
        } catch (error) { return recordStop(error); }
      },
      async close() { try { reader.close(); } finally { await ledger.close(); } } };
  } catch (error) {
    await ledger.close();
    throw error;
  }
}
