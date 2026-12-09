import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const cli = fileURLToPath(new URL('../.github/scripts/github-image-download.mjs', import.meta.url));

function run(args, input) {
  const result = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  return result;
}

function succeeds(args, input) {
  const result = run(args, input);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'github-image-download-test-'));
  t.after(async () => {
    const path = await realpath(root);
    assert.equal(dirname(path), parent);
    assert.ok(basename(path).startsWith('github-image-download-test-'));
    await rm(path, { recursive: true });
  });
  const key = join(root, 'recipient.pem');
  const recipient = succeeds(['keygen', key]);
  const ciphertext = join(root, 'image.tar.gz.enc');
  const recovered = join(root, 'image.tar.gz');
  const image = gzipSync(Buffer.alloc(1024, 42));
  return { root, key, recipient, ciphertext, recovered, image };
}

test('the runner stream and local decrypt preserve archive bytes', async t => {
  const { key, recipient, ciphertext, recovered, image } = await fixture(t);
  succeeds(['validate-key', recipient]);
  succeeds(['encrypt', recipient, '-', ciphertext], image);
  assert.notDeepEqual(await readFile(ciphertext), image);
  succeeds(['decrypt', key, ciphertext, recovered]);
  assert.deepEqual(await readFile(recovered), image);
});

test('the wrong private key or modified ciphertext creates no output', async t => {
  const { root, key, recipient, ciphertext, recovered, image } = await fixture(t);
  succeeds(['encrypt', recipient, '-', ciphertext], image);
  const otherKey = join(root, 'other.pem');
  succeeds(['keygen', otherKey]);
  assert.equal(run(['decrypt', otherKey, ciphertext, recovered]).status, 1);
  await assert.rejects(access(recovered), { code: 'ENOENT' });

  const changed = await readFile(ciphertext);
  changed[changed.length - 17] ^= 1;
  await writeFile(ciphertext, changed);
  assert.equal(run(['decrypt', key, ciphertext, recovered]).status, 1);
  await assert.rejects(access(recovered), { code: 'ENOENT' });
});

test('invalid public keys and an empty image stream fail', async t => {
  const { recipient, ciphertext } = await fixture(t);
  assert.equal(run(['validate-key', 'invalid']).status, 1);
  assert.equal(run(['encrypt', 'invalid', '-', ciphertext], Buffer.from('data')).status, 1);
  assert.equal(run(['encrypt', recipient, '-', ciphertext], Buffer.alloc(0)).status, 1);
  await assert.rejects(access(ciphertext), { code: 'ENOENT' });
});

test('download and private key commands preserve existing files', async t => {
  const { key, recipient, ciphertext, recovered, image } = await fixture(t);
  const saved = await readFile(key);
  assert.equal(run(['keygen', key]).status, 1);
  assert.deepEqual(await readFile(key), saved);
  succeeds(['encrypt', recipient, '-', ciphertext], image);
  const encrypted = await readFile(ciphertext);
  assert.equal(run(['encrypt', recipient, '-', ciphertext], Buffer.from('other')).status, 1);
  assert.deepEqual(await readFile(ciphertext), encrypted);
  await writeFile(recovered, 'keep');
  assert.equal(run(['decrypt', key, ciphertext, recovered]).status, 1);
  assert.equal(await readFile(recovered, 'utf8'), 'keep');
});
