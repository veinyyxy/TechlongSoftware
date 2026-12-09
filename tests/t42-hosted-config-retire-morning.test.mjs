import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  bindT42MorningRetirement, buildT42MorningRetirement, loadT42MorningRetirement, resolveT42MorningRetirementClose,
  t42MorningRetirementFiles, t42WindowsLocalRetirementFiles,
} from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-retire-morning.mjs';

const overlay = await buildT42MorningRetirement();
const asBytes = input => Buffer.from(JSON.stringify(input, null, 2) + '\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const overlayBytes = asBytes(overlay);
const scopeSha256 = hash(overlayBytes);
const approval = { schema: 'techlong/t42-hosted-config-retire-morning-approval/v1', decision: 'USER_APPROVED',
  approvedAtUtc: '2026-11-28T03:30:00.000Z', phase: 'retire', scopeSha256 };
const approvalBytes = asBytes(approval);
const window = { opensAtUtc: '2026-11-28T14:00:00.000Z', latestStartAtUtc: '2026-11-28T14:52:00.000Z',
  closesAtUtc: '2026-11-28T15:00:00.000Z' };

test('the pending overlay changes time only and copies both actual version selectors', async () => {
  assert.equal(scopeSha256, '0010d1c1630734dcf704890146404a1b88d38eb324cc392b83ea6da2a965305e');
  assert.deepEqual(asBytes(await buildT42MorningRetirement()), overlayBytes);
  assert.deepEqual(overlay.window, window);
  assert.equal(overlay.durationMs, 480_000);
  assert.equal(overlay.originalRetireByUtc, '2026-11-29T02:10:00.000Z');
  assert.equal(overlay.existingClaimScopeSha256, overlay.prior.scopeSha256);
  assert.deepEqual(overlay.providerMaximum, { aws: 4, github: 0 });
  const directory = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/', import.meta.url);
  const stage = JSON.parse(await readFile(new URL(overlay.prior.stageFile, directory))).result;
  const old = JSON.parse(await readFile(new URL(overlay.prior.scopeFile, directory)));
  const controls = { Bucket: old.archive.bucket, ExpectedBucketOwner: old.archive.owner };
  assert.deepEqual(overlay.requests, [
    { service: 'sts', operation: 'GetCallerIdentity', input: {}, maximum: 1 },
    ...stage.versions.map(({ key, versionId }) => ({ service: 's3', operation: 'DeleteObject', maximum: 1,
      input: { ...controls, Key: key, VersionId: versionId } })),
    { service: 's3', operation: 'ListObjectVersions', maximum: 1, input: { ...controls, Prefix: old.archive.prefix, MaxKeys: 1 } },
  ]);
  assert.equal(stage.retireByUtc, overlay.originalRetireByUtc);
});

test('an opening uses one eight-minute close and cannot start after 08:52 Winnipeg', () => {
  const open = Date.parse(window.opensAtUtc), latest = Date.parse(window.latestStartAtUtc), hardClose = Date.parse(window.closesAtUtc);
  const bind = now => bindT42MorningRetirement({ overlay, overlaySha256: scopeSha256, approval, now });
  assert.deepEqual(bind(open), window);
  assert.deepEqual(bind(latest), window);
  assert.throws(() => bind(open - 1), /MORNING_WINDOW/);
  assert.throws(() => bind(latest + 1), /MORNING_WINDOW/);
  assert.equal(resolveT42MorningRetirementClose({ overlay, startedAtMs: open }), open + 480_000);
  assert.equal(resolveT42MorningRetirementClose({ overlay, startedAtMs: open + 1 }), open + 480_001);
  assert.equal(resolveT42MorningRetirementClose({ overlay, startedAtMs: latest }), hardClose);
  assert.throws(() => resolveT42MorningRetirementClose({ overlay, startedAtMs: latest + 1 }), /ACTUAL_START/);
});

test('new approval, fixed version selectors and exact stage receipt bytes are mandatory', async () => {
  const dupe = structuredClone(overlay);
  dupe.requests[1].input.VersionId = 'fixture-unapproved-version';
  const changedDigest = hash(asBytes(dupe));
  const open = Date.parse(window.opensAtUtc);
  assert.throws(() => bindT42MorningRetirement({ overlay: dupe, overlaySha256: changedDigest,
    approval: { ...approval, scopeSha256: changedDigest }, now: open }), /MORNING_OVERLAY/);
  assert.throws(() => bindT42MorningRetirement({ overlay, overlaySha256: scopeSha256,
    approval: { ...approval, scopeSha256: overlay.prior.scopeSha256 }, now: open }), /MORNING_APPROVAL/);
  await assert.rejects(buildT42MorningRetirement(async url => {
    const bytes = await readFile(url);
    return url.pathname.endsWith(overlay.prior.stageFile) ? Buffer.concat([bytes, Buffer.from('\n')]) : bytes;
  }), /BASIS_DIGEST/);
});

test('the loader refuses unapproved, swapped or reformatted overlays', async () => {
  const reader = (pending, approved) => async url => {
    if (url.pathname.endsWith(t42MorningRetirementFiles.pending)) return pending;
    if (url.pathname.endsWith(t42MorningRetirementFiles.approved)) {
      if (approved === undefined) throw Object.assign(Error('fixture unavailable'), { code: 'ENOENT' });
      return approved;
    }
    return readFile(url);
  };
  const valid = await loadT42MorningRetirement({ read: reader(overlayBytes, approvalBytes) });
  assert.deepEqual(valid, { overlay, overlaySha256: scopeSha256, approval, approvalSha256: hash(approvalBytes) });
  await assert.rejects(loadT42MorningRetirement({ read: reader(overlayBytes) }), /APPROVAL_MISSING/);
  await assert.rejects(loadT42MorningRetirement({ read: reader(Buffer.from(JSON.stringify(overlay)), approvalBytes) }), /PENDING_BYTES/);
  await assert.rejects(loadT42MorningRetirement({ read: reader(overlayBytes, asBytes({ ...approval, decision: 'PENDING' })) }), /MORNING_APPROVAL/);
});

test('device-local retiming binds the same staged versions and accepts only new approval', async () => {
  const clock = 'windows-local';
  const device = await buildT42MorningRetirement(undefined, { clock });
  const bytes = asBytes(device);
  const deviceSha256 = hash(bytes);
  assert.equal(deviceSha256, '5d3804baf6f080982562ffa67f5ffe6dc2df1b1d0bd6e7d0412c358aaf3a9479');
  const directory = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/', import.meta.url);
  assert.deepEqual(await readFile(new URL(t42WindowsLocalRetirementFiles.pending, directory)), bytes);
  assert.deepEqual(device.window, { opensAtUtc: '2026-11-28T13:00:00.000Z', latestStartAtUtc: '2026-11-28T13:52:00.000Z',
    closesAtUtc: '2026-11-28T14:00:00.000Z' });
  for (const property of ['requests', 'prior', 'existingClaimScopeSha256', 'originalRetireByUtc', 'durationMs', 'providerMaximum']) {
    assert.deepEqual(device[property], overlay[property]);
  }
  const newApproval = { ...approval, scopeSha256: deviceSha256, approvedAtUtc: '2026-11-28T13:28:51.001Z' };
  const args = { overlay: device, overlaySha256: deviceSha256, now: Date.parse(device.window.latestStartAtUtc), clock };
  assert.throws(() => bindT42MorningRetirement({ ...args, approval }), /MORNING_APPROVAL/);
  assert.throws(() => bindT42MorningRetirement({ ...args, approval: { ...newApproval, approvedAtUtc: '2026-11-28T13:28:51.000Z' } }), /MORNING_APPROVAL/);
  assert.throws(() => bindT42MorningRetirement({ ...args, approval: newApproval, now: args.now + 1 }), /MORNING_WINDOW/);
  assert.deepEqual(bindT42MorningRetirement({ ...args, approval: newApproval }), device.window);
  assert.equal(resolveT42MorningRetirementClose({ overlay: device, startedAtMs: args.now, clock }), Date.parse(device.window.closesAtUtc));
  assert.throws(() => resolveT42MorningRetirementClose({ overlay: device, startedAtMs: args.now }), /ACTUAL_START/);
  const deviceRead = fixture => async url => {
    if (url.pathname.endsWith(t42WindowsLocalRetirementFiles.approved)) {
      if (!fixture) throw Object.assign(Error('fixture unavailable'), { code: 'ENOENT' });
      return asBytes(fixture);
    }
    return readFile(url);
  };
  await assert.rejects(loadT42MorningRetirement({ clock, read: deviceRead() }), /APPROVAL_MISSING/);
  await assert.rejects(loadT42MorningRetirement({ clock, read: deviceRead(approval) }), /MORNING_APPROVAL/);
  const loaded = await loadT42MorningRetirement({ clock, read: deviceRead(newApproval) });
  assert.equal(loaded.clock, clock);
  assert.deepEqual(bindT42MorningRetirement({ ...loaded, now: args.now }), device.window);
});
