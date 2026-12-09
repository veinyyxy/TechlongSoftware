import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createFirstOpenRdsOnlyRenewal } from '../ops/aws-sandbox/first-open-rds-only-renewal.mjs';

const reviewBytes = readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.cli-continuity.review.pending.json', import.meta.url));
const scopeSha256 = 'ab726aec1073b5ac564cf10321d16dfe5222544a46ad23fe128f3107c2847f2b';
const mainScopeSha256 = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const principal = { Account: '402010193138', Arn: 'arn:aws:iam::402010193138:user/techlong-sandbox-dev', UserId: 'AIDAV3GNMXTZEO7SHLC2X' };
const approval = { schema: 'techlong/t42-rds-only-cli-continuity-approval/v1', scopeSha256,
  confirmedInUserChat: true, observedAtLocal: '2026-11-30T14:14:00.000-05:00' };
const openedAt = '2026-11-30T14:18:00.000-05:00';
const opening = Date.parse(openedAt);
const at = minutes => opening + minutes * 60_000;
const iso = timestamp => new Date(timestamp).toISOString();
const sha = content => createHash('sha256').update(content).digest('hex');

function outerProof(expiry, overrides = {}) {
  const proof = { schema: 'techlong/t42-rds-only-cli-outer-proof/v1', state: 'EXACT_ACTIVE_CLI_SESSION',
    scopeSha256, mainScopeSha256, account: principal.Account, region: 'ca-central-1', profile: 'techlong-sandbox-user',
    principalArn: principal.Arn, principalUserId: principal.UserId, observedAtUtc: iso(at(-2)), sessionArnSha256: sha('outer'),
    generationSha256: sha('initial'), outerExpiryUtc: iso(at(120)), observedShortExpiryUtc: iso(expiry), readAttempts: 3,
    refreshPresent: true, ...overrides };
  return { ...proof, readbackSha256: sha(JSON.stringify(proof)) };
}

function fixture({ firstExpiry = at(8), send, claimAttempt, ...options } = {}) {
  let current = opening;
  let session = { generation: sha('initial'), expiresAt: firstExpiry, refreshPresent: true };
  const calls = [];
  const attempts = [];
  const set = value => { session = value; };
  const adapter = createFirstOpenRdsOnlyRenewal({ reviewBytes, approval, outerProof: outerProof(firstExpiry), openedAt,
    now: () => current, readSession: () => session,
    claimAttempt(attempt) { attempts.push(attempt); return claimAttempt?.(attempt) ?? true; },
    async send(request) {
      calls.push(request);
      const fresh = { generation: sha(`renewed-${calls.length}`), expiresAt: current + 600_000, refreshPresent: true };
      if (send) return send({ request, set, fresh, current });
      set(fresh);
      return principal;
    }, ...options });
  return { ...adapter, calls, attempts, set, session: () => session, move: minutes => { current = at(minutes); } };
}

test('requires the current outer proof and exact immutable supplement before issuing any call', () => {
  assert.throws(() => fixture({ reviewBytes: Buffer.from('{}') }), /REVIEW/);
  assert.throws(() => fixture({ approval: { ...approval, confirmedInUserChat: false } }), /APPROVAL/);
  assert.throws(() => fixture({ outerProof: outerProof(at(8), { outerExpiryUtc: iso(at(110)) }) }), /EXACT_OUTER_PROOF/);
  assert.throws(() => fixture({ outerProof: outerProof(at(8), { principalUserId: 'wrong' }) }), /EXACT_OUTER_PROOF/);
  assert.throws(() => fixture({ outerProof: { ...outerProof(at(8)), readbackSha256: sha('altered') } }), /EXACT_OUTER_PROOF/);
  const adapter = fixture();
  assert.equal(adapter.assertCurrent().generation, sha('initial'));
  assert.equal(adapter.calls.length, 0);
});

test('uses only one same-profile STS selector at exactly five minutes and verifies a genuinely fresh new generation', async () => {
  const adapter = fixture();
  await assert.rejects(adapter.renew(), /NOT_IN_NATIVE_REFRESH_WINDOW/);
  assert.equal(adapter.attempts.length, 0);
  adapter.move(2);
  assert.throws(() => adapter.assertCurrent(), /HEADROOM/);
  await assert.rejects(adapter.renew(), /NOT_IN_NATIVE_REFRESH_WINDOW/);
  adapter.move(3);
  const result = await adapter.renew({ deadlineMs: at(4) });
  assert.deepEqual(adapter.calls, [{ service: 'sts', action: 'get-caller-identity', parameters: {}, deadlineMs: at(4) }]);
  assert.equal(result.state, 'NATIVE_PROFILE_RENEWAL_OBSERVED');
  assert.deepEqual(result.identity, principal);
  assert.equal(result.previousGenerationSha256, sha('initial'));
  assert.equal(result.generation, sha('renewed-1'));
  assert.equal(result.expiresAt, at(13));
  assert.equal(adapter.assertCurrent({ deadlineMs: at(4) }).generation, result.generation);
  const { readbackSha256, ...projection } = result;
  assert.equal(readbackSha256, sha(JSON.stringify(projection)));
  assert.equal(adapter.attempts[0].ordinal, 1);
  assert.deepEqual(adapter.usage(), { attempts: 1, nativeRefreshReserveUsed: 1, stsReserveUsed: 1, stopped: false });
});

test('consumes exact reserve on unchanged or invalid refresh, and cannot be retried', async () => {
  for (const [send, expected] of [
    [() => principal, /RENEWAL_UNCONFIRMED/],
    [({ set, fresh, current }) => { set({ ...fresh, expiresAt: current + 360_000 }); return principal; }, /RENEWAL_UNCONFIRMED/],
    [({ set, fresh }) => { set(fresh); return { ...principal, UserId: 'wrong' }; }, /IDENTITY_MISMATCH/],
    [() => { throw Error('provider outcome unknown'); }, /provider outcome unknown/],
  ]) {
    const adapter = fixture({ firstExpiry: at(3), send });
    await assert.rejects(adapter.renew(), expected);
    await assert.rejects(adapter.renew(), /CLOSED_OR_IN_PROGRESS/);
    assert.throws(() => adapter.assertCurrent(), /CLOSED_OR_IN_PROGRESS/);
    assert.equal(adapter.calls.length, 1);
    assert.equal(adapter.usage().attempts, 1);
  }
});

test('permits an expired still-bound generation, rejects tampering before dispatch, and caps attempts at twelve', async () => {
  const changed = fixture({ firstExpiry: at(0) });
  changed.set({ ...changed.session(), generation: sha('unexpected') });
  await assert.rejects(changed.renew(), /SESSION_GENERATION/);
  assert.equal(changed.usage().stopped, true);
  assert.equal(changed.calls.length, 0);
  const adapter = fixture({ firstExpiry: at(0) });
  for (let index = 0; index < 12; index++) {
    adapter.move(index * 5);
    await adapter.renew();
  }
  adapter.move(60);
  await assert.rejects(adapter.renew(), /RESERVE/);
  assert.equal(adapter.calls.length, 12);
  assert.equal(adapter.usage().stopped, true);
  assert.equal(new Set(adapter.attempts.map(row => row.key)).size, 12);
});

test('serializes claimed refresh and enforces close and request deadlines', async () => {
  const reused = fixture({ firstExpiry: at(4), claimAttempt: () => false });
  await assert.rejects(reused.renew(), /ATTEMPT_ALREADY_CLAIMED/);
  assert.equal(reused.calls.length, 0);
  let release;
  const pending = fixture({ firstExpiry: at(4), send: ({ set, fresh }) => new Promise(resolve => {
    release = () => { set(fresh); resolve(principal); };
  }) });
  const underway = pending.renew({ deadlineMs: at(1) });
  await assert.rejects(pending.renew(), /CLOSED_OR_IN_PROGRESS/);
  pending.move(1);
  release();
  await assert.rejects(underway, /CUTOFF/);
  assert.equal(pending.calls.length, 1);
  const closed = fixture({ firstExpiry: at(4) });
  closed.close();
  await assert.rejects(closed.renew(), /CLOSED_OR_IN_PROGRESS/);
  assert.equal(closed.calls.length, 0);
  const expired = fixture({ firstExpiry: at(4) });
  expired.move(110);
  await assert.rejects(expired.renew(), /CLOSED/);
  assert.equal(expired.calls.length, 0);
});
