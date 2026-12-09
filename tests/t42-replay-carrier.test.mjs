import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { stageReplayCarrier } from '../ops/releases/t42-replay-carrier.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const doNotDownload = () => assert.fail('invalid input reached HTTPS');
const longPath = 'npm-cache/_cacache/content-v2/sha512/aa/bb/' + 'c'.repeat(124);

async function fixture(t, { archiveRole = 'platform', extra = false } = {}) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 't42-replay-carrier-test-'));
  t.after(async () => {
    const actual = await realpath(root);
    assert.equal(dirname(actual), temp);
    assert.ok(basename(actual).startsWith('t42-replay-carrier-test-'));
    await rm(actual, { recursive: true });
  });
  const members = ['buildx', 'buildkit-config.json', 'buildkit-manifest.json'];
  await Promise.all(members.map(path => writeFile(join(root, path), path)));
  const contentPath = join(root, archiveRole, longPath);
  const content = Buffer.from('fixed package bytes');
  await mkdir(dirname(contentPath), { recursive: true });
  await writeFile(contentPath, content);
  const manifest = JSON.stringify({ schema: 'techlong/t42-replay-materials/v1', role: archiveRole,
    files: [{ path: longPath, size: content.length, sha256: sha256(content) }] });
  const materialSha = sha256(manifest);
  await writeFile(join(root, archiveRole, 't42-replay-materials.json'), manifest);
  members.push(archiveRole + '/t42-replay-materials.json', archiveRole + '/' + longPath);
  if (extra) {
    await writeFile(join(root, archiveRole, 'extra'), 'unexpected');
    members.push(archiveRole + '/extra');
  }
  const archive = join(root, 'fixture.tar.gz');
  execFileSync('tar', ['-czf', archive, '--format', 'pax', '-C', root, ...members], { stdio: 'pipe' });
  const bytes = await readFile(archive);
  const archiveSha256 = sha256(bytes);
  const config = {
    schema: 'techlong/t42-oci-replay-carrier/v1', role: 'platform', archiveSha256,
    url: 'https://materials.invalid/platform/' + archiveSha256 + '.tar.gz',
    archiveBytes: bytes.length, materialsSha256: materialSha,
  };
  const configPath = join(root, 'config.json');
  async function approve(value) {
    const raw = JSON.stringify(value);
    await writeFile(configPath, raw);
    return sha256(raw);
  }
  const configSha = await approve(config);
  const target = join(root, 'target');
  const options = { role: 'platform', configPath, configSha, materialSha, target };
  const copy = async (_url, file) => copyFile(archive, file);
  return { options, config, content, copy, approve, root, archive };
}

test('two independent archives preserve a long PAX filename and all receipt fields', async t => {
  const { options, config, content, copy, root } = await fixture(t);
  let count = 0;
  const download = async (url, file, size) => {
    assert.equal(url.href, config.url);
    assert.equal(size, config.archiveBytes);
    count += 1;
    await copy(url, file);
  };
  const repeat = join(root, 'next-runner');
  const first = await stageReplayCarrier({ ...options, download });
  const second = await stageReplayCarrier({ ...options, target: repeat, download });
  assert.deepEqual(first, second);
  assert.equal(first.materialFiles, 1);
  assert.equal(first.archiveSha256, config.archiveSha256);
  assert.equal(count, 2);
  assert.deepEqual(await readFile(join(repeat, 'platform', longPath)), content);
});

test('unapproved config bytes or materials stop before HTTPS', async t => {
  const { options } = await fixture(t);
  await assert.rejects(stageReplayCarrier({ ...options, configSha: '1'.repeat(64), download: doNotDownload }), /APPROVAL_SHA256/);
  await assert.rejects(stageReplayCarrier({ ...options, materialSha: '1'.repeat(64), download: doNotDownload }), /CONFIG/);
});

test('network destinations must be bound to the expected HTTPS digest path', async t => {
  const { config, options, approve } = await fixture(t);
  for (const url of ['http://materials.invalid/abc', config.url + '?token=unexpected',
    config.url.replace('materials.invalid', '127.0.0.1'), config.url.replace(config.archiveSha256, '2'.repeat(64))]) {
    const configSha = await approve({ ...config, url });
    await assert.rejects(stageReplayCarrier({ ...options, configSha, download: doNotDownload }), /URL/);
  }
});

test('a pre-existing destination is never replaced or used', async t => {
  const { options } = await fixture(t);
  await mkdir(options.target);
  const sentinel = join(options.target, 'keep');
  await writeFile(sentinel, 'intact');
  await assert.rejects(stageReplayCarrier({ ...options, download: doNotDownload }), /TARGET_EXISTS/);
  assert.equal(await readFile(sentinel, 'utf8'), 'intact');
});

test('a same-size corrupted or truncated archive is refused without leaving a destination', async t => {
  const { options, archive } = await fixture(t);
  const original = await readFile(archive);
  const changed = Buffer.from(original);
  changed[Math.floor(changed.length / 2)] ^= 1;
  await assert.rejects(stageReplayCarrier({ ...options, download: (_url, file) => writeFile(file, changed) }), /FILE_SHA256/);
  await assert.rejects(stageReplayCarrier({ ...options, download: (_url, file) => writeFile(file, original.subarray(1)) }), /FILE_SIZE/);
  await assert.rejects(readFile(join(options.target, 'buildx')), { code: 'ENOENT' });
});

test('wrong role and added archive members fail before extraction to the destination', async t => {
  const wrong = await fixture(t, { archiveRole: 'tenant' });
  await assert.rejects(stageReplayCarrier({ ...wrong.options, download: wrong.copy }), /MEMBER_ROLE/);
  const extra = await fixture(t, { extra: true });
  await assert.rejects(stageReplayCarrier({ ...extra.options, download: extra.copy }), /MATERIAL_MANIFEST/);
});
