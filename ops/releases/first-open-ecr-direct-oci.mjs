import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inspectT42OciLayout } from './first-open-ecr-oci-evidence.mjs';

export const t42DirectOciApprovalSchema = 'techlong/t42-direct-oci-byte-review/v2';

const sides = Object.freeze({
  platform: {
    name: 'veinyyxy/TechlongSoftware', id: '1323312747', workflow: 'platform-hosting-candidate.yml',
    ecr: 'techlong-sandbox-platform-web', selfCheck: 'self-check.json',
  },
  tenant: {
    name: 'veinyyxy/SpeedFeast_Backend_main', id: '1064124445', workflow: 'backend-image-candidate.yml',
    ecr: 'techlong-sandbox-speedfeast', selfCheck: 'oci-self-check.json',
  },
});
const sha256 = /^[a-f0-9]{64}$/;
const imageDigest = /^sha256:[a-f0-9]{64}$/;
const sourceCommit = /^[a-f0-9]{40}$/;
const fixedReplayInputs = Object.freeze({
  schema: 'techlong/t42-oci-replay-inputs/v1',
  buildxSha256: '5fb31a097304fbf6dd4038649a0decf32c2b9510e4047acd7d68b9d700c46194',
  buildkitManifestDigest: 'sha256:a521fc1fd903a46c611c733dd692548512232fba2e0386d6055846a903d05a71',
  buildkitConfigDigest: 'sha256:04715b97f7210e7d3fa070701cc44fbd15b2bfceeecf060b2bbba8237c60a9fb',
  platform: 'linux/amd64', compression: 'gzip', compressionLevel: 6, rewriteTimestamp: true,
  buildCache: 'disabled', runNetwork: 'none',
});
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const text = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

function need(condition, code) {
  if (!condition) throw Error(`T42_ECR_DIRECT_OCI_${code}`);
}

function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

async function readEvidenceFile(path, maxBytes) {
  const named = await lstat(path);
  need(named.isFile() && named.size > 0 && named.size <= maxBytes, 'EVIDENCE_FILE');
  const handle = await open(path, 'r');
  try {
    const opened = await handle.stat();
    need(opened.isFile() && opened.dev === named.dev && opened.ino === named.ino && opened.size === named.size,
      'EVIDENCE_FILE');
    const bytes = Buffer.alloc(opened.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    need(offset === opened.size, 'EVIDENCE_FILE');
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

function approvedTargets(reviewText, approvedSha256) {
  need(typeof reviewText === 'string' && Buffer.byteLength(reviewText) <= 8192 &&
    sha256.test(approvedSha256) && checksum(reviewText) === approvedSha256, 'REVIEW_DIGEST');
  const review = JSON.parse(reviewText);
  need(exact(review, ['schema', 'targets']) && review.schema === t42DirectOciApprovalSchema &&
    exact(review.targets, Object.keys(sides)), 'REVIEW_SCOPE');
  for (const target of Object.values(review.targets)) {
    need(exact(target, ['receiptSha256', 'replayInputsSha256', 'manifest', 'config']) &&
      sha256.test(target.receiptSha256) && sha256.test(target.replayInputsSha256) &&
      imageDigest.test(target.manifest) && imageDigest.test(target.config), 'REVIEW_TARGET');
  }
  return review.targets;
}

async function verifyReplayInputs(short, input, approved, commit) {
  const candidatePath = resolve(input.evidenceDirectory, 'replay-inputs.json');
  const reproducedPath = resolve(dirname(input.layout), 'replay-inputs.json');
  need(candidatePath !== reproducedPath, 'REPLAY_INPUT_LOCATION');
  const candidate = await readEvidenceFile(candidatePath, 8192);
  need(checksum(candidate) === approved, 'REVIEWED_REPLAY_INPUTS');
  const lock = JSON.parse(text(candidate));
  need(lock?.role === short && lock.sourceCommit === commit && typeof lock.materialsManifestSha256 === 'string' &&
    sha256.test(lock.materialsManifestSha256) &&
    typeof lock.sourceDateEpoch === 'string' && /^(0|[1-9]\d{0,10})$/.test(lock.sourceDateEpoch) &&
    Object.entries(fixedReplayInputs).every(([key, expected]) => lock[key] === expected), 'REPLAY_INPUT_CONTRACT');
  const reproduced = await readEvidenceFile(reproducedPath, 8192);
  need(candidate.equals(reproduced), 'REPLAY_INPUT_MISMATCH');
}

async function verifySide(short, input, reviewed) {
  const repository = sides[short];
  need(exact(input, ['layout', 'evidenceDirectory']) && [input.layout, input.evidenceDirectory].every(
    path => typeof path === 'string' && isAbsolute(path)), 'PATHS');
  const receiptBytes = await readEvidenceFile(join(input.evidenceDirectory, 'oci-receipt.json'), 128 * 1024);
  need(checksum(receiptBytes) === reviewed.receiptSha256, 'RECEIPT_DIGEST');
  const evidence = JSON.parse(text(receiptBytes));
  const source = evidence?.source;
  need(source?.repository === repository.name && String(source.repositoryId) === repository.id &&
    source.workflowRef === `${repository.name}/.github/workflows/${repository.workflow}@refs/heads/main` &&
    sourceCommit.test(source.commit) && /^[1-9]\d{0,18}$/.test(source.runId) && String(source.runAttempt) === '1', 'SOURCE');
  await verifyReplayInputs(short, input, reviewed.replayInputsSha256, source.commit);
  const selfCheckBytes = await readEvidenceFile(join(input.evidenceDirectory, repository.selfCheck), 8192);
  need(checksum(selfCheckBytes) === evidence.selfCheck?.sha256, 'CANDIDATE_SELF_CHECK');
  const selfCheck = JSON.parse(text(selfCheckBytes));
  need(selfCheck?.schema === 'techlong/t42-oci-self-check/v1' && selfCheck.sourceCommit === source.commit &&
    selfCheck.imageConfigDigest === reviewed.config && selfCheck.platform === fixedReplayInputs.platform &&
    selfCheck.network === 'none' && selfCheck.outcome === 'PASSED' &&
    selfCheck.replayInputsSha256 === reviewed.replayInputsSha256, 'CANDIDATE_SELF_CHECK');
  const scan = evidence.scan;
  const databaseAge = Date.now() - Date.parse(scan?.databaseUpdatedAt);
  need(scan?.formalReleaseGatePassed === true && scan.findingSeverityCounts?.HIGH === 0 &&
    scan.findingSeverityCounts.CRITICAL === 0 && databaseAge >= 0 && databaseAge <= 48 * 60 * 60 * 1000, 'SCAN');
  const reviewedManifest = await readEvidenceFile(join(input.evidenceDirectory, 'oci-manifest.json'), 1024 * 1024);
  need(`sha256:${checksum(reviewedManifest)}` === reviewed.manifest, 'REVIEWED_MANIFEST');
  const current = await inspectT42OciLayout(input.layout);
  need(current.manifest === reviewed.manifest && current.config === reviewed.config &&
    Buffer.from(current.wire, 'utf8').equals(reviewedManifest), 'BYTE_MISMATCH');
  const received = Object.fromEntries(Object.keys(current.receipt).map(key => [key, evidence[key]]));
  need(isDeepStrictEqual(received, current.receipt), 'RECEIPT_MISMATCH');
  return Object.freeze({ short, repositoryName: repository.ecr, imageTag: `t42-sandbox-${current.manifest.slice(7, 23)}`,
    manifest: current.manifest, config: current.config, manifestMediaType: current.manifestMediaType,
    replayInputsSha256: reviewed.replayInputsSha256, wire: current.wire,
    blobs: Object.freeze(current.blobs.map(blob => Object.freeze({ ...blob }))) });
}

/** Verify both reproduced layouts without initializing AWS clients or discovering credentials. */
export async function prepareT42DirectOci({ reviewText, approvedSha256, inputs } = {}) {
  const reviewed = approvedTargets(reviewText, approvedSha256);
  need(exact(inputs, Object.keys(sides)), 'INPUTS');
  const targets = [];
  for (const short of Object.keys(sides)) targets.push(await verifySide(short, inputs[short], reviewed[short]));
  return Object.freeze({ approvedSha256, targets: Object.freeze(targets) });
}

/** The future protected publisher supplies explicit sessions and the existing transport. */
export async function runT42DirectOciPublisher(input, { openAwsSessions, publishVerified } = {}) {
  const prepared = await prepareT42DirectOci(input);
  need(typeof openAwsSessions === 'function' && typeof publishVerified === 'function', 'PROTECTED_PORTS');
  const sessions = await openAwsSessions(prepared);
  return publishVerified(prepared, sessions);
}
