import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { t42DirectOciApprovalSchema } from '../ops/releases/first-open-ecr-direct-oci.mjs';
import { runT42HostedEntry } from '../ops/releases/first-open-ecr-hosted-entry.mjs';
import { inspectT42OciLayout, recordT42OciEvidence, verifyT42LoadedImage } from '../ops/releases/first-open-ecr-oci-evidence.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = bytes => `sha256:${sha256(bytes)}`;
const oci = 'application/vnd.oci.image';
const descriptor = (bytes, mediaType) => ({ mediaType, digest: digest(bytes), size: bytes.length });
const identities = {
  platform: ['veinyyxy/TechlongSoftware', '1323312747', 'platform-hosting-candidate.yml'],
  tenant: ['veinyyxy/SpeedFeast_Backend_main', '1064124445', 'backend-image-candidate.yml'],
};

async function writeBlob(layout, bytes, mediaType) {
  const value = descriptor(bytes, mediaType);
  await writeFile(join(layout, 'blobs', 'sha256', value.digest.slice(7)), bytes);
  return value;
}

async function indexManifest(layout, wire) {
  const manifest = await writeBlob(layout, wire, `${oci}.manifest.v1+json`);
  await writeFile(join(layout, 'index.json'), JSON.stringify({ schemaVersion: 2, mediaType: `${oci}.index.v1+json`,
    manifests: [{ ...manifest, platform: { os: 'linux', architecture: 'amd64' } }] }));
}

async function makeSide(root, side) {
  const replayDirectory = join(root, `${side}-replay`);
  const layout = join(replayDirectory, 'layout');
  const evidenceDirectory = join(root, `${side}-evidence`);
  await mkdir(join(layout, 'blobs', 'sha256'), { recursive: true });
  await mkdir(evidenceDirectory);
  await writeFile(join(layout, 'oci-layout'), '{"imageLayoutVersion":"1.0.0"}');
  const plainLayers = [Buffer.alloc(1024), Buffer.alloc(2048)]; // empty tars, used solely as test data
  const layers = await Promise.all(plainLayers.map(layer => writeBlob(layout, gzipSync(layer), `${oci}.layer.v1.tar+gzip`)));
  const diffIds = plainLayers.map(digest);
  const configBytes = Buffer.from(JSON.stringify({ os: 'linux', architecture: 'amd64', config: { Labels: { side } },
    rootfs: { type: 'layers', diff_ids: diffIds } }));
  const config = await writeBlob(layout, configBytes, `${oci}.config.v1+json`);
  const manifest = { schemaVersion: 2, mediaType: `${oci}.manifest.v1+json`, config, layers };
  const wire = JSON.stringify(manifest);
  await indexManifest(layout, wire);
  const validated = await inspectT42OciLayout(layout);
  const [repository, repositoryId, workflow] = identities[side];
  const commit = '1'.repeat(40);
  const candidateProofPath = join(evidenceDirectory, 'replay-inputs.json');
  const reproducedProofPath = join(replayDirectory, 'replay-inputs.json');
  const replayProof = {
    schema: 'techlong/t42-oci-replay-inputs/v1', role: side, sourceCommit: commit, sourceDateEpoch: '1795881600',
    materialsManifestSha256: sha256(side),
    buildxSha256: '5fb31a097304fbf6dd4038649a0decf32c2b9510e4047acd7d68b9d700c46194',
    buildkitManifestDigest: 'sha256:a521fc1fd903a46c611c733dd692548512232fba2e0386d6055846a903d05a71',
    buildkitConfigDigest: 'sha256:04715b97f7210e7d3fa070701cc44fbd15b2bfceeecf060b2bbba8237c60a9fb',
    platform: 'linux/amd64', compression: 'gzip', compressionLevel: 6, rewriteTimestamp: true,
    buildCache: 'disabled', runNetwork: 'none',
  };
  const replayProofBytes = JSON.stringify(replayProof) + '\n';
  await writeFile(candidateProofPath, replayProofBytes);
  await writeFile(reproducedProofPath, replayProofBytes);
  const scanReport = join(evidenceDirectory, 'os-scan.json');
  const scanSummary = join(evidenceDirectory, 'os-scan-summary.json');
  const selfCheck = join(evidenceDirectory, side === 'platform' ? 'self-check.json' : 'oci-self-check.json');
  const rawReport = JSON.stringify({ ArtifactType: 'container_image', Metadata: { ImageID: config.digest, DiffIDs: diffIds },
    Results: [{ Class: 'os-pkgs', Packages: Array.from({ length: 10 }, (_, index) => ({ Name: `fixture-${index}` })) }] });
  await writeFile(scanReport, rawReport);
  await writeFile(scanSummary, JSON.stringify({ imageConfigDigest: config.digest, reportSha256: sha256(rawReport),
    scope: 'os', scannerVersion: '0.75.0', outcome: 'OS_HIGH_CRITICAL_ZERO', ignoredFindingsAllowed: false,
    ignoreUnfixedAllowed: false, findingSeverityCounts: { HIGH: 0, CRITICAL: 0 },
    databaseUpdatedAt: new Date(Date.now() - 1000).toISOString(), databaseSha256: 'a'.repeat(64), databaseMetadataSha256: 'b'.repeat(64),
  }));
  await writeFile(selfCheck, JSON.stringify({ schema: 'techlong/t42-oci-self-check/v1', sourceCommit: commit,
    imageConfigDigest: config.digest, platform: 'linux/amd64', network: 'none', outcome: 'PASSED',
    replayInputsSha256: sha256(replayProofBytes) }));
  const { receiptSha256 } = await recordT42OciEvidence({ layout, outputDirectory: evidenceDirectory, scanReport, scanSummary, selfCheck,
    dockerInspect: [{ Id: config.digest, Os: 'linux', Architecture: 'amd64', RootFS: { Layers: diffIds } }], env: {
      GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1',
      GITHUB_REPOSITORY: repository, GITHUB_REPOSITORY_ID: repositoryId, GITHUB_SHA: commit,
      GITHUB_WORKFLOW_REF: `${repository}/.github/workflows/${workflow}@refs/heads/main`, GITHUB_RUN_ID: '98765432',
    } });
  const manifestPath = join(evidenceDirectory, 'oci-manifest.json');
  assert.equal(await readFile(manifestPath, 'utf8'), wire);
  return { layout, evidenceDirectory, manifestPath, manifest, wire, validated,
    candidateProofPath, reproducedProofPath, replayProof,
    approval: { manifest: validated.manifest, config: config.digest, receiptSha256,
      replayInputsSha256: sha256(replayProofBytes) } };
}

function updateReview(env, edit) {
  const review = JSON.parse(env.TECHLONG_T42_ECR_OCI_REVIEW_TEXT);
  edit(review);
  env.TECHLONG_T42_ECR_OCI_REVIEW_TEXT = JSON.stringify(review);
  env.TECHLONG_T42_ECR_APPROVAL_SHA = sha256(env.TECHLONG_T42_ECR_OCI_REVIEW_TEXT);
}

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const prefix = 't42-direct-oci-test-';
  const root = await mkdtemp(join(parent, prefix));
  t.after(async () => {
    const actual = await realpath(root);
    assert.equal(dirname(actual), parent);
    assert.ok(basename(actual).startsWith(prefix));
    await rm(actual, { recursive: true });
  });
  const platform = await makeSide(root, 'platform');
  const tenant = await makeSide(root, 'tenant');
  const reviewText = JSON.stringify({ schema: t42DirectOciApprovalSchema,
    targets: { platform: platform.approval, tenant: tenant.approval } });
  const env = {
    TECHLONG_T42_ECR_OCI_REVIEW_TEXT: reviewText,
    TECHLONG_T42_ECR_APPROVAL_SHA: sha256(reviewText),
    TECHLONG_T42_ECR_PLATFORM_OCI_LAYOUT: platform.layout,
    TECHLONG_T42_ECR_PLATFORM_OCI_EVIDENCE: platform.evidenceDirectory,
    TECHLONG_T42_ECR_TENANT_OCI_LAYOUT: tenant.layout,
    TECHLONG_T42_ECR_TENANT_OCI_EVIDENCE: tenant.evidenceDirectory,
  };
  const calls = [];
  const ports = {
    async openAwsSessions(prepared) {
      calls.push('session');
      assert.deepEqual(prepared.targets.map(target => target.short), ['platform', 'tenant']);
      assert.equal(prepared.targets[0].wire, platform.wire);
      assert.equal(prepared.targets[1].wire, tenant.wire);
      return { mockSession: true };
    },
    async publishVerified(prepared, sessions) {
      calls.push('publish');
      assert.deepEqual(sessions, { mockSession: true });
      assert.equal(prepared.targets.length, 2);
      return { status: 'MOCK_PUBLISHED' };
    },
  };
  return { tenant, platform, env, ports, calls };
}

test('hosted entry verifies both private layouts, then opens the simulated session once', async t => {
  const { env, ports, calls } = await fixture(t);
  const proof = await runT42HostedEntry('direct-oci-preflight', env);
  assert.equal(proof.status, 'OCI_BYTE_PREFLIGHT_VERIFIED');
  assert.deepEqual(proof.targets.map(target => target.blobs), [3, 3]);
  assert.ok(proof.targets.every(target => /^[0-9a-f]{64}$/.test(target.replayInputsSha256)));
  assert.deepEqual(calls, []);
  assert.deepEqual(await runT42HostedEntry('direct-oci-publisher', env, ports), { status: 'MOCK_PUBLISHED' });
  assert.deepEqual(calls, ['session', 'publish']);
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env), /PROTECTED_PORTS/);
});

test('changed candidate replay inputs fail before either AWS session', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  await writeFile(tenant.candidateProofPath, JSON.stringify({ ...tenant.replayProof, sourceDateEpoch: '1' }));
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /REVIEWED_REPLAY_INPUTS/);
  assert.deepEqual(calls, []);
});

test('matching OCI bytes cannot make up for different replay materials', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  await writeFile(tenant.reproducedProofPath, JSON.stringify({ ...tenant.replayProof, materialsManifestSha256: sha256('other') }));
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /REPLAY_INPUT_MISMATCH/);
  assert.deepEqual(calls, []);
});

test('an approved recipe with an unpinned Buildx still stops before either AWS session', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  const bytes = JSON.stringify({ ...tenant.replayProof, buildxSha256: sha256('another-buildx') });
  await writeFile(tenant.candidateProofPath, bytes);
  await writeFile(tenant.reproducedProofPath, bytes);
  updateReview(env, review => { review.targets.tenant.replayInputsSha256 = sha256(bytes); });
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /REPLAY_INPUT_CONTRACT/);
  assert.deepEqual(calls, []);
});

test('the candidate self-check must bind the recipe to the checked image config', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  const bytes = JSON.stringify({ ...tenant.replayProof, materialsManifestSha256: sha256('other') });
  await writeFile(tenant.candidateProofPath, bytes);
  await writeFile(tenant.reproducedProofPath, bytes);
  updateReview(env, review => { review.targets.tenant.replayInputsSha256 = sha256(bytes); });
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /CANDIDATE_SELF_CHECK/);
  assert.deepEqual(calls, []);
});

test('a valid but reserialized tenant manifest stops before either AWS session', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  await indexManifest(tenant.layout, JSON.stringify(tenant.manifest, null, 2));
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /BYTE_MISMATCH/);
  assert.deepEqual(calls, []);
});

test('a rebuilt tenant config with a new label stops before either AWS session', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  const config = JSON.parse(await readFile(tenant.validated.blobs[0].file, 'utf8'));
  config.config.Labels.side = 'other';
  const newlyBuilt = await writeBlob(tenant.layout, JSON.stringify(config), `${oci}.config.v1+json`);
  await indexManifest(tenant.layout, JSON.stringify({ ...tenant.manifest, config: newlyBuilt }));
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /BYTE_MISMATCH/);
  assert.deepEqual(calls, []);
});

test('tampering with a later compressed layer of the same size stops before either AWS session', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  const file = tenant.validated.blobs[2].file;
  const bytes = await readFile(file);
  bytes[9] ^= 1; // gzip OS header, uncompressed layer unchanged
  await writeFile(file, bytes);
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /OCI_.*(?:BLOB|LAYER|DIGEST)/);
  assert.deepEqual(calls, []);
});

test('changed reviewed manifest file stops before either AWS session', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  await writeFile(tenant.manifestPath, tenant.wire + '\n');
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /REVIEWED_MANIFEST/);
  assert.deepEqual(calls, []);
});

test('a reviewed receipt with unresolved HIGH findings cannot enter the session path', async t => {
  const { tenant, env, ports, calls } = await fixture(t);
  const file = join(tenant.evidenceDirectory, 'oci-receipt.json');
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  receipt.scan.formalReleaseGatePassed = false;
  receipt.scan.findingSeverityCounts.HIGH = 2;
  const bytes = JSON.stringify(receipt) + '\n';
  await writeFile(file, bytes);
  updateReview(env, review => { review.targets.tenant.receiptSha256 = sha256(bytes); });
  await assert.rejects(runT42HostedEntry('direct-oci-publisher', env, ports), /T42_ECR_DIRECT_OCI_SCAN/);
  assert.deepEqual(calls, []);
});

test('the candidate scanner only accepts the loaded config and ordered DiffIDs from its OCI layout', async t => {
  const { platform } = await fixture(t);
  const { validated } = platform;
  const loaded = { Id: validated.config, Os: 'linux', Architecture: 'amd64',
    RootFS: { Layers: validated.layers.map(layer => layer.diffId) } };
  verifyT42LoadedImage(validated, [loaded]);
  assert.throws(() => verifyT42LoadedImage(validated, [{ ...loaded, RootFS: { Layers: ['sha256:' + '0'.repeat(64)] } }]));
});
