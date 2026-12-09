import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { t42PrivateEcrArtifactScope as scope } from '../ops/releases/first-open-ecr-private-artifacts.mjs';
import { t42RawEcrTargets } from '../ops/releases/first-open-ecr-raw-artifacts.mjs';
import { retireT42HostedConfigArchives, stageT42HostedConfigArchives }
  from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-archives.mjs';

const base = Date.parse('2026-11-28T02:00:00.000Z');
const at = offset => new Date(base + offset).toISOString();
const scopeSha256 = 'a'.repeat(64);
const retireByUtc = at(3_600_000);
const stage = { operation: 'stage', scopeSha256, opensAtUtc: at(0), closesAtUtc: at(600_000), retireByUtc };
const policyReadback = { scopeSha256, bucketPolicySha256: 'b'.repeat(64), observedAtUtc: at(-1_000),
  owner: scope.owner, bucket: scope.bucket, current: true };
const empty = { Name: scope.bucket, Prefix: `${scope.prefix}/`, MaxKeys: 1, IsTruncated: false, $metadata: { httpStatusCode: 200 } };
const response = (code, fields = {}) => ({ $metadata: { httpStatusCode: code }, ...fields });
const targetMap = new Map(t42RawEcrTargets.map(target => [scope.keys[target.short], target]));
const realArchives = { skip: ![
  '../outputs/t42-platform-release-seal-20261127/platform.oci.tar.gz',
  '../outputs/t42-tenant-os-remediation/sandbox-candidate-20261127/candidate.oci.tar.gz',
].every(path => existsSync(new URL(path, import.meta.url))) && 'the two locally sealed archives are required for this fixture' };

function stageFixture({ unsafe = false, inventory = empty } = {}) {
  const calls = [], notes = [], accepted = new Map();
  async function record(caller, service, operation, input) {
    calls.push({ caller, operation, key: input.Key ?? input.Prefix });
    assert.equal(service, 's3');
    assert.equal(input.Bucket, scope.bucket);
    assert.equal(input.ExpectedBucketOwner, scope.owner);
    if (operation === 'ListObjectVersions') {
      assert.equal(caller, 'independent');
      assert.deepEqual(input, { Bucket: scope.bucket, ExpectedBucketOwner: scope.owner, Prefix: `${scope.prefix}/`, MaxKeys: 1 });
      return inventory;
    }
    const target = targetMap.get(input.Key);
    assert.ok(target);
    if (operation === 'PutObject') {
      assert.equal(caller, 'writer');
      assert.equal(input.IfNoneMatch, '*');
      assert.equal(input.ContentLength, target.archiveBytes);
      assert.equal(input.ServerSideEncryption, 'AES256');
      const meter = createHash('sha256');
      let bytes = 0;
      for await (const chunk of input.Body) { bytes += chunk.length; meter.update(chunk); }
      assert.equal(bytes, target.archiveBytes);
      const checksum = meter.digest('base64');
      assert.equal(checksum, input.ChecksumSHA256);
      const version = `exact-version-${target.short}`;
      accepted.set(input.Key, { VersionId: version, ServerSideEncryption: 'AES256', ChecksumSHA256: checksum });
      return unsafe ? response(200, { VersionId: version }) : response(200, accepted.get(input.Key));
    }
    assert.equal(operation, 'HeadObject');
    assert.equal(caller, 'independent');
    assert.equal(input.VersionId, accepted.get(input.Key).VersionId);
    assert.equal(input.ChecksumMode, 'ENABLED');
    assert.ok(notes.some(note => note.state === 'PUT_VERSION_UNVERIFIED' && note.key === input.Key && note.versionId === input.VersionId));
    return response(200, { ...accepted.get(input.Key), ContentLength: target.archiveBytes });
  }
  const args = { approval: stage, policyReadback, now: () => base + 1,
    send: (...command) => record('writer', ...command), readbackSend: (...command) => record('independent', ...command),
    note: async event => { notes.push(event); } };
  return { calls, notes, run: extra => stageT42HostedConfigArchives({ ...args, ...extra }) };
}

function retirement(staged, { deleteReply = input => response(204, { VersionId: input.VersionId }), inventory = empty } = {}) {
  const calls = [], notes = [];
  const approval = { operation: 'retire', scopeSha256, opensAtUtc: at(1_200_000), closesAtUtc: at(1_500_000), retireByUtc,
    stagedReceiptSha256: staged.receiptSha256 };
  const consumers = { scopeSha256, stagedReceiptSha256: staged.receiptSha256, observedAtUtc: at(1_200_001),
    noActiveConsumers: true, noUnknownConsumers: true, noWritesInFlight: true, readbackSha256: 'c'.repeat(64) };
  const args = { approval, staged, consumers, now: () => base + 1_200_001, note: async event => { notes.push(event); },
    async send(service, operation, input) {
      calls.push({ service, operation, input });
      assert.equal(operation, 'DeleteObject');
      return deleteReply(input);
    },
    async readbackSend(service, operation, input) {
      calls.push({ service, operation, input });
      assert.equal(operation, 'ListObjectVersions');
      assert.equal(input.Prefix, `${scope.prefix}/`);
      return inventory;
    } };
  return { calls, notes, args, run: extra => retireT42HostedConfigArchives({ ...args, ...extra }) };
}

function confirmedStagingFixture() {
  const versions = [...targetMap].map(([key, target]) => ({ key, versionId: `fixture-verified-${target.short}`,
    bytes: target.archiveBytes, sha256: target.archiveSHA, putObservedAtUtc: at(1000), verification: 'INDEPENDENTLY_CONFIRMED' }));
  const payload = { status: 'ARCHIVES_STAGED', scopeSha256, retireByUtc, versions, putAttempts: versions.length };
  return { ...payload, receiptSha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
}

test('existing policy witness and approved open window are required before any S3 call', async () => {
  const fixture = stageFixture();
  await assert.rejects(() => fixture.run({ now: () => base - 1 }), /WINDOW/);
  await assert.rejects(() => fixture.run({ policyReadback: { ...policyReadback, current: false } }), /BUCKET_POLICY/);
  assert.equal(fixture.calls.length, 0);
});

test('fixed private archives use one prefix preflight, at most two puts and exact independent metadata readbacks', realArchives, async () => {
  const fixture = stageFixture();
  const result = await fixture.run();
  assert.equal(result.status, 'ARCHIVES_STAGED');
  assert.equal(result.putAttempts, 2);
  assert.deepEqual(fixture.calls.map(row => row.operation), ['ListObjectVersions', 'PutObject', 'HeadObject', 'PutObject', 'HeadObject']);
  assert.deepEqual(result.versions.map(row => row.verification), ['INDEPENDENTLY_CONFIRMED', 'INDEPENDENTLY_CONFIRMED']);
  const cleanup = retirement(result);
  await assert.rejects(() => cleanup.run({ consumers: { ...cleanup.args.consumers, noUnknownConsumers: false } }), /CONSUMER_CLOSURE/);
  await assert.rejects(() => cleanup.run({ approval: { ...cleanup.args.approval, stagedReceiptSha256: '0'.repeat(64) } }), /STAGED_RECEIPT/);
  assert.equal(cleanup.calls.length, 0);
  assert.equal((await cleanup.run()).status, 'ARCHIVES_RETIRED_INDEPENDENTLY_CONFIRMED');
  assert.deepEqual(cleanup.calls.map(row => row.operation), ['DeleteObject', 'DeleteObject', 'ListObjectVersions']);
  assert.deepEqual(cleanup.calls.slice(0, 2).map(row => row.input.VersionId), result.versions.map(row => row.versionId));
  const unknown = retirement(result, { deleteReply: () => response(204, { DeleteMarker: true }) });
  assert.equal((await unknown.run()).status, 'ARCHIVE_RETIRE_UNCONFIRMED_RETAIN');
  assert.equal(unknown.calls.length, 1);
});

test('204 without the optional VersionId header continues to independent empty-prefix readback', async () => {
  const staged = confirmedStagingFixture();
  const cleanup = retirement(staged, { deleteReply: () => response(204) });
  const result = await cleanup.run();
  assert.equal(result.status, 'ARCHIVES_RETIRED_INDEPENDENTLY_CONFIRMED');
  assert.deepEqual(cleanup.calls.map(row => row.operation), ['DeleteObject', 'DeleteObject', 'ListObjectVersions']);
  const expected = staged.versions.map(({ key, versionId }) => ({ key, versionId, versionEchoed: false }));
  assert.deepEqual(result.acknowledged, expected);
  assert.deepEqual(cleanup.notes.filter(row => row.state === 'DELETE_VERSION_ACKNOWLEDGED'),
    expected.map(row => ({ state: 'DELETE_VERSION_ACKNOWLEDGED', ...row })));
  assert.deepEqual(cleanup.calls.slice(0, 2).map(row => row.input.VersionId), expected.map(row => row.versionId));
  assert.deepEqual(cleanup.calls.at(-1).input, { Bucket: scope.bucket, ExpectedBucketOwner: scope.owner, Prefix: `${scope.prefix}/`, MaxKeys: 1 });

  const persisted = retirement(staged, { deleteReply: () => response(204), inventory: { ...empty,
    Versions: [{ Key: staged.versions[1].key, VersionId: staged.versions[1].versionId }] } });
  const unconfirmed = await persisted.run();
  assert.equal(unconfirmed.status, 'ARCHIVE_RETIRE_UNCONFIRMED_RETAIN');
  assert.equal(unconfirmed.acknowledged.length, 2);
  assert.match(unconfirmed.code, /ROOT_NOT_EMPTY_OR_UNCONFIRMED/);
});

test('204 with a different VersionId stops after one submission and avoids further deletes', async () => {
  const staged = confirmedStagingFixture();
  const wrong = retirement(staged, { deleteReply: () => response(204, { VersionId: 'fixture-unexpected-version' }) });
  const result = await wrong.run();
  assert.equal(result.status, 'ARCHIVE_RETIRE_UNCONFIRMED_RETAIN');
  assert.match(result.code, /DELETE_ACK/);
  assert.deepEqual(result.acknowledged, []);
  assert.deepEqual(wrong.calls.map(row => row.operation), ['DeleteObject']);
  assert.equal(wrong.calls[0].input.VersionId, staged.versions[0].versionId);
});

test('a returned version ID is durably noted before failed acknowledgment, and partial evidence cannot retire', realArchives, async () => {
  const fixture = stageFixture({ unsafe: true });
  const result = await fixture.run();
  assert.equal(result.status, 'ARCHIVE_STAGE_UNCONFIRMED_RETAIN');
  assert.equal(result.putAttempts, 1);
  assert.deepEqual(fixture.calls.map(row => row.operation), ['ListObjectVersions', 'PutObject']);
  assert.equal(result.versions[0].verification, 'ACK_ONLY');
  assert.ok(fixture.notes.some(row => row.state === 'PUT_VERSION_UNVERIFIED' && row.versionId === 'exact-version-platform'));
  const cleanup = retirement(result);
  await assert.rejects(() => cleanup.run(), /STAGED_RECEIPT/);
  assert.equal(cleanup.calls.length, 0);
});

test('any previous object version or delete marker stops both uploads', realArchives, async () => {
  const fixture = stageFixture({ inventory: { ...empty, DeleteMarkers: [{ Key: scope.keys.platform, VersionId: 'older' }] } });
  const result = await fixture.run();
  assert.equal(result.status, 'ARCHIVE_STAGE_STOPPED_BEFORE_PUT');
  assert.equal(result.putAttempts, 0);
  assert.deepEqual(fixture.calls.map(row => row.operation), ['ListObjectVersions']);
});
