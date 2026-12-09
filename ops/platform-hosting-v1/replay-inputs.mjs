import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalBuildEpoch, must } from './contract.mjs';

const shaPattern = /^[a-f0-9]{64}$/;
const buildxSha256 = '5fb31a097304fbf6dd4038649a0decf32c2b9510e4047acd7d68b9d700c46194';
const buildkitManifestSha256 = 'a521fc1fd903a46c611c733dd692548512232fba2e0386d6055846a903d05a71';
const buildkitImage = `docker.io/moby/buildkit@sha256:${buildkitManifestSha256}`;
const expectedBuildkitConfig = 'sha256:04715b97f7210e7d3fa070701cc44fbd15b2bfceeecf060b2bbba8237c60a9fb';
const materialFile = 't42-replay-materials.json';
const fontFamilies = ['geist-8ac0455e797f', 'geist-mono-00e989178794'];
const sourceArchiveSizeLimit = 512 * 1024 * 1024;

const hash = buffer => createHash('sha256').update(buffer).digest('hex');

function keysAre(obj, keys) {
  return obj && Object.keys(obj).sort().join() === [...keys].sort().join();
}

async function regular(file, max) {
  const stat = await lstat(file);
  must(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= max, 'REPLAY_INPUT_FILE');
  return stat;
}

async function fileHash(file, max, expectedSize) {
  const stat = await regular(file, max);
  const digest = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    must(bytes <= stat.size, 'REPLAY_INPUT_CHANGED');
    digest.update(chunk);
  }
  must(bytes === stat.size && (expectedSize === undefined || bytes === expectedSize), 'REPLAY_INPUT_SIZE');
  return digest.digest('hex');
}

async function jsonBytes(file, max) {
  const stat = await regular(file, max);
  const bytes = await readFile(file);
  must(bytes.length === stat.size, 'REPLAY_INPUT_CHANGED');
  return bytes;
}

async function ordinaryDirectory(path) {
  const root = resolve(path);
  const stat = await lstat(root);
  const actual = await realpath(root);
  const samePath = process.platform === 'win32' ? actual.toLowerCase() === root.toLowerCase() : actual === root;
  must(stat.isDirectory() && !stat.isSymbolicLink() && samePath, 'REPLAY_INPUT_DIRECTORY');
  return root;
}

async function listMaterialFiles(root, directory = '', paths = []) {
  const items = await readdir(join(root, directory), { withFileTypes: true });
  for (const entry of items) {
    must(/^[A-Za-z0-9_.+-]+$/.test(entry.name), 'REPLAY_MATERIAL_PATH');
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      must(/^((apk(\/repo(\/(main|community)(\/x86_64)?)?)?)|(npm-cache(\/_cacache(\/[-a-z0-9]+)*)?)|(fonts(\/geist(-mono)?-[a-f0-9]{12})?))$/.test(path),
        'REPLAY_MATERIAL_DIRECTORY');
      await listMaterialFiles(root, path, paths);
    } else {
      must(entry.isFile() && !entry.isSymbolicLink(), 'REPLAY_MATERIAL_FILE');
      if (path !== materialFile) paths.push(path);
    }
  }
  return paths.sort();
}

function materialPath(path) {
  return typeof path === 'string' && (/^apk\/repo\/(main|community)\/x86_64\/(APKINDEX\.tar\.(gz|zst)|[A-Za-z0-9_.+-]+\.apk)$/.test(path) ||
    /^npm-cache\/_cacache\/(content-v2\/(sha512|sha384|sha256|sha1)|index-v5)\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]+$/.test(path) ||
    /^fonts\/geist(-mono)?-[a-f0-9]{12}\/(style\.css|geist(-mono)?-[a-f0-9]{8}\.woff2)$/.test(path));
}

async function verifyFonts(root, paths) {
  const suppliedFonts = paths.filter(path => path.startsWith('fonts/'));
  must(suppliedFonts.length === 13, 'REPLAY_FONT_INVENTORY');
  for (const family of fontFamilies) {
    const prefix = `fonts/${family}/`;
    const stylePath = `${prefix}style.css`;
    must(suppliedFonts.includes(stylePath), 'REPLAY_FONT_STYLES');
    const css = await readFile(join(root, stylePath), 'utf8');
    const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map(([, url]) => url);
    const expected = suppliedFonts.filter(path => path.startsWith(prefix) && path !== stylePath)
      .map(path => `/app/.vinext/${path}`);
    must(expected.length > 0 && urls.length === expected.length && new Set(urls).size === urls.length &&
      urls.every(url => expected.includes(url)), 'REPLAY_FONT_URL');
  }
}

async function verifyMaterials(root, source, expectedSha) {
  must(shaPattern.test(expectedSha), 'REPLAY_MATERIAL_APPROVAL');
  const bytes = await jsonBytes(join(root, materialFile), 2 * 1024 * 1024);
  must(hash(bytes) === expectedSha, 'REPLAY_MATERIAL_APPROVAL');
  const manifest = JSON.parse(bytes);
  must(keysAre(manifest, ['schema', 'role', 'lockSha256', 'backendLockSha256', 'files']) &&
    manifest.schema === 'techlong/t42-replay-materials/v1' && manifest.role === 'platform' &&
    shaPattern.test(manifest.lockSha256) && shaPattern.test(manifest.backendLockSha256) &&
    Array.isArray(manifest.files) && manifest.files.length <= 2000, 'REPLAY_MATERIAL_MANIFEST');

  const lock = await fileHash(join(source, 'package-lock.json'), 8 * 1024 * 1024);
  const backendLock = await fileHash(join(source, 'ops/platform-hosting-v1/first-open-backend/package-lock.json'), 8 * 1024 * 1024);
  must(lock === manifest.lockSha256 && backendLock === manifest.backendLockSha256, 'REPLAY_SOURCE_LOCK');
  const paths = await listMaterialFiles(root);
  must(paths.length === manifest.files.length && paths.some(path => path.startsWith('npm-cache/_cacache/content-v2/')) &&
    paths.some(path => path.startsWith('npm-cache/_cacache/index-v5/')) &&
    ['main', 'community'].every(repo => paths.some(path => path.startsWith(`apk/repo/${repo}/x86_64/APKINDEX.tar.`))),
  'REPLAY_MATERIAL_INVENTORY');
  let totalBytes = 0;
  for (const [index, row] of manifest.files.entries()) {
    must(keysAre(row, ['path', 'size', 'sha256']) && row.path === paths[index] && materialPath(row.path) &&
      Number.isSafeInteger(row.size) && row.size > 0 && shaPattern.test(row.sha256), 'REPLAY_MATERIAL_MANIFEST');
    totalBytes += row.size;
    must(totalBytes <= 1024 * 1024 * 1024, 'REPLAY_MATERIAL_SIZE');
    const digest = await fileHash(join(root, row.path), 128 * 1024 * 1024, row.size);
    must(digest === row.sha256, 'REPLAY_MATERIAL_SHA256');
  }
  await verifyFonts(root, paths);
  return { sha256: expectedSha, lockSha256: lock, backendLockSha256: backendLock, files: paths.length };
}

async function verifyTools(root, requestedImage) {
  must(requestedImage === buildkitImage, 'REPLAY_BUILDKIT_IMAGE');
  const manifestBytes = await jsonBytes(join(root, 'buildkit-manifest.json'), 128 * 1024);
  const configBytes = await jsonBytes(join(root, 'buildkit-config.json'), 128 * 1024);
  must(hash(manifestBytes) === buildkitManifestSha256, 'REPLAY_BUILDKIT_MANIFEST');
  const manifest = JSON.parse(manifestBytes);
  const config = JSON.parse(configBytes);
  const configDigest = `sha256:${hash(configBytes)}`;
  must(manifest.schemaVersion === 2 && Array.isArray(manifest.layers) && manifest.layers.length > 0 &&
    configDigest === expectedBuildkitConfig && manifest.config?.digest === configDigest && manifest.config.size === configBytes.length &&
    config.os === 'linux' && config.architecture === 'amd64', 'REPLAY_BUILDKIT_CONFIG');
  must(await fileHash(join(root, 'buildx'), 128 * 1024 * 1024) === buildxSha256, 'REPLAY_BUILDX');
  return { buildkitManifestDigest: `sha256:${buildkitManifestSha256}`, buildkitConfigDigest: configDigest, buildxSha256 };
}

function replaceOnce(source, needle, replacement) {
  must(source.split(needle).length === 2, 'REPLAY_DOCKERFILE_CONTRACT');
  return source.replace(needle, replacement);
}

export function platformReplayDockerfile(trackedSource) {
  const source = trackedSource.replaceAll('\r\n', '\n');
  must(!/^#\s*syntax\s*=/mi.test(source) && /^FROM node:[^@\n]+@sha256:[a-f0-9]{64} AS base$/m.test(source) &&
    /^FROM postgres:[^@\n]+@sha256:[a-f0-9]{64} AS first-open-pg$/m.test(source), 'REPLAY_DOCKERFILE_BASE');
  const apkMount = '--mount=type=bind,from=replay-inputs,source=apk/repo,target=/t42-apk,ro';
  const apkRepositories = "printf '%s\\n' /t42-apk/main /t42-apk/community > /tmp/t42-apk-repositories";
  const apk = 'apk --no-network --repositories-file /tmp/t42-apk-repositories';
  const npmMount = '--mount=type=bind,from=replay-inputs,source=npm-cache,target=/t42-npm,ro ' +
    '--mount=type=tmpfs,target=/tmp/t42-npm-work';
  const npm = 'cp -R /t42-npm/_cacache /tmp/t42-npm-work/ && ' +
    'npm ci --offline --cache /tmp/t42-npm-work --registry https://registry.npmjs.org';
  let recipe = replaceOnce(source, 'RUN apk upgrade --no-cache',
    `RUN ${apkMount} ${apkRepositories} && ${apk} upgrade --no-cache && rm /tmp/t42-apk-repositories`);
  recipe = replaceOnce(recipe, 'RUN xargs apk add --no-cache ca-certificates < /tmp/first-open-apk-dependencies \\\n    && rm /tmp/first-open-apk-dependencies',
    `RUN ${apkMount} ${apkRepositories} \\\n    && xargs ${apk} add --no-cache ca-certificates < /tmp/first-open-apk-dependencies \\\n    && rm /tmp/first-open-apk-dependencies /tmp/t42-apk-repositories`);
  for (const scope of ['--omit=dev', '--include=dev']) {
    const npmFlags = `${scope} --ignore-scripts --no-audit --no-fund`;
    recipe = replaceOnce(recipe, `RUN npm ci ${npmFlags}`, `RUN ${npmMount} ${npm} ${npmFlags}`);
  }
  return replaceOnce(recipe, 'RUN node ops/platform-hosting-v1/build.mjs',
    'ARG SOURCE_DATE_EPOCH\n' +
    'RUN --mount=type=bind,from=replay-inputs,source=fonts,target=/app/.vinext/fonts,ro node ops/platform-hosting-v1/build.mjs');
}

export async function preparePlatformReplay({ sourcePath, stagingPath, outputPath, sourceArchive, sourceCommit, sourceDateEpoch, materialSha, image }) {
  must(/^[a-f0-9]{40}$/.test(sourceCommit) && typeof sourceDateEpoch === 'string' &&
    canonicalBuildEpoch.test(sourceDateEpoch), 'REPLAY_SOURCE_DATE_EPOCH');
  const source = await ordinaryDirectory(sourcePath);
  const staging = await ordinaryDirectory(stagingPath);
  const output = await ordinaryDirectory(outputPath);
  const context = await ordinaryDirectory(join(staging, 'platform'));
  const tools = await verifyTools(staging, image);
  const materials = await verifyMaterials(context, source, materialSha);
  const sourceArchiveSha256 = await fileHash(sourceArchive, sourceArchiveSizeLimit);
  const trackedDockerfile = await readFile(join(source, 'ops/platform-hosting-v1/Dockerfile'), 'utf8');
  const recipe = platformReplayDockerfile(trackedDockerfile);
  await writeFile(join(output, 'replay.Dockerfile'), recipe, { flag: 'wx', mode: 0o600 });
  const proof = { schema: 'techlong/t42-oci-replay-inputs/v1', role: 'platform', sourceCommit, sourceDateEpoch,
    materialsManifestSha256: materials.sha256, ...tools, platform: 'linux/amd64', compression: 'gzip', compressionLevel: 6,
    rewriteTimestamp: true, buildCache: 'disabled', runNetwork: 'none', sourceArchiveSha256, dockerfileSha256: hash(recipe),
    lockSha256: materials.lockSha256, backendLockSha256: materials.backendLockSha256, checkedMaterialFiles: materials.files,
    hostChecks: 'ordinary-source-ci', runtimeChecks: 'same-config-digest' };
  await writeFile(join(output, 'replay-inputs.json'), `${JSON.stringify(proof, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return proof;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [sourcePath, stagingPath, outputPath, sourceArchive, sourceCommit, sourceDateEpoch, materialSha, image] = process.argv.slice(2);
  preparePlatformReplay({ sourcePath, stagingPath, outputPath, sourceArchive, sourceCommit, sourceDateEpoch, materialSha, image }).catch(error => {
    const code = /^PLATFORM_HOSTING_REPLAY_[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'PLATFORM_HOSTING_REPLAY_MATERIALS_UNAVAILABLE';
    console.error(code);
    process.exitCode = 1;
  });
}
