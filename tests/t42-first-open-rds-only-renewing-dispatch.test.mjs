import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createFirstOpenRdsOnlyRenewingDispatch } from '../ops/aws-sandbox/first-open-rds-only-renewing-dispatch.mjs';

const root = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const reviewBytes = readFileSync(new URL('nov30-rds-private-verification-execution.review.pending.json', root));
const renewalReviewBytes = readFileSync(new URL('nov30-rds-private-verification-execution.cli-continuity.review.pending.json', root));
const manifest = JSON.parse(reviewBytes);
const hash = value => createHash('sha256').update(value).digest('hex');
const scopeSha256 = hash(reviewBytes);
const supplement = hash(renewalReviewBytes);
const openedAt = '2026-11-30T14:18:00.000-05:00';
const opening = Date.parse(openedAt);
const at = minutes => opening + minutes * 60_000;
const iso = timestamp => new Date(timestamp).toISOString();
const identity = { Account: manifest.identity.account, Arn: manifest.identity.principalArn, UserId: manifest.identity.principalUserId };
const parameters = key => [...manifest.directAws.reads, ...manifest.directAws.mutations].find(row => row.key === key).parameters;

function fixture({ handle, firstExpiry = at(9), ...overrides } = {}) {
  let time = opening;
  let session = { generation: hash('initial-generation'), expiresAt: firstExpiry, refreshPresent: true };
  const attempts = [];
  const refreshAttempts = [];
  const calls = [];
  const proof = {
    schema: 'techlong/t42-rds-only-cli-outer-proof/v1', state: 'EXACT_ACTIVE_CLI_SESSION',
    scopeSha256: supplement, mainScopeSha256: scopeSha256, account: identity.Account, region: 'ca-central-1',
    profile: 'techlong-sandbox-user', principalArn: identity.Arn, principalUserId: identity.UserId,
    observedAtUtc: iso(at(-2)), sessionArnSha256: hash('outer-session'), generationSha256: session.generation,
    outerExpiryUtc: iso(at(120)), observedShortExpiryUtc: iso(session.expiresAt), readAttempts: 3, refreshPresent: true,
  };
  const replaceSession = value => { session = value; };
  const dispatch = createFirstOpenRdsOnlyRenewingDispatch({
    reviewBytes, renewalReviewBytes, openedAt, now: () => time, readSession: () => session,
    outerProof: { ...proof, readbackSha256: hash(JSON.stringify(proof)) },
    approval: { scopeSha256, confirmedInUserChat: true, attendsUntilIndependentStop: true,
      privatePsqlHandoffByUser: true, actualSecretVersionRequiresSeparateApproval: true },
    renewalApproval: { schema: 'techlong/t42-rds-only-cli-continuity-approval/v1', scopeSha256: supplement,
      confirmedInUserChat: true, observedAtLocal: '2026-11-30T14:14:00.000-05:00' },
    previousAttempts: ['identity', 'pre-start-stack'],
    bindings: () => ({ sourceGroupId: 'sg-1234567890abcdef0' }), gateWrite: () => true,
    claimAttempt: row => { attempts.push(row); return true; },
    claimRenewalAttempt: row => { refreshAttempts.push(row); return true; },
    send(request) {
      calls.push(request);
      if (request.service === 'sts') {
        if (session.expiresAt <= time + 5 * 60_000) {
          session = { generation: hash(`native-${calls.length}`), expiresAt: time + 15 * 60_000, refreshPresent: true };
        }
        return identity;
      }
      return handle?.({ request, replaceSession, session }) ?? {};
    }, ...overrides,
  });
  return { dispatch, calls, attempts, refreshAttempts, getSession: () => session, replaceSession,
    move: minutes => { time = at(minutes); } };
}

test('uses real initial identity and multiple explicit renewals without resetting the original approvals or counters', async () => {
  const { dispatch, attempts, refreshAttempts, calls, move, getSession } = fixture();
  await assert.rejects(dispatch.renew(), /NOT_IN_NATIVE_REFRESH_WINDOW/);
  await assert.rejects(dispatch('pre-start-original', parameters('pre-start-original')), /IDENTITY_REQUIRED/);
  assert.deepEqual(await dispatch('identity', {}), identity);
  assert.equal(calls.length, 1);
  assert.equal(attempts[0].ordinal, 2);
  await dispatch('pre-start-original', parameters('pre-start-original'));
  move(3);
  await assert.rejects(dispatch('source-name-before-create', parameters('source-name-before-create')), /HEADROOM/);
  await assert.rejects(dispatch.renew(), /NOT_IN_NATIVE_REFRESH_WINDOW/);
  move(4);
  const first = await dispatch.renew();
  assert.equal(first.generation, getSession().generation);
  await dispatch('source-name-before-create', parameters('source-name-before-create'));
  move(14);
  const second = await dispatch.renew();
  assert.equal(second.generation, getSession().generation);
  assert.notEqual(first.generation, second.generation);
  await assert.rejects(dispatch('pre-start-stack', parameters('pre-start-stack')), /ATTEMPT_LIMIT/);
  await assert.rejects(dispatch('pre-start-original', parameters('pre-start-original')), /ATTEMPT_LIMIT/);
  await dispatch('source-eni-inventory', parameters('source-eni-inventory'));
  assert.deepEqual(refreshAttempts.map(row => row.ordinal), [1, 2]);
  assert.equal(attempts.filter(row => row.key === 'identity').length, 1);
  assert.equal(calls.filter(row => row.service === 'sts').length, 3);
  assert.equal(dispatch.renewalUsage().attempts, 2);
});

test('can explicitly renew a near-expiry or expired initial credential before a separate real base identity', async () => {
  for (const firstExpiry of [at(5), at(-1)]) {
    const { dispatch, attempts, refreshAttempts, calls, getSession } = fixture({ firstExpiry });
    await assert.rejects(dispatch('identity', {}), /HEADROOM/);
    assert.equal(calls.length, 0);
    const refreshed = await dispatch.renew();
    assert.deepEqual(refreshed.identity, identity);
    assert.equal(refreshed.generation, getSession().generation);
    assert.equal(refreshAttempts.length, 1);
    assert.equal(attempts.length, 0);
    await assert.rejects(dispatch('pre-start-original', parameters('pre-start-original')), /IDENTITY_REQUIRED/);
    assert.equal(calls.length, 1);
    assert.deepEqual(await dispatch('identity', {}), identity);
    await dispatch('pre-start-original', parameters('pre-start-original'));
    assert.equal(calls.filter(row => row.service === 'sts').length, 2);
    assert.deepEqual(attempts.map(row => row.key), ['identity', 'pre-start-original']);
  }
});

test('rejects an outside credential change before send and also discards typed provider failures if the real generation changes during dispatch', async () => {
  const outside = fixture();
  await outside.dispatch('identity', {});
  outside.replaceSession({ ...outside.getSession(), generation: hash('outside') });
  await assert.rejects(outside.dispatch('pre-start-original', parameters('pre-start-original')), /SESSION_GENERATION/);
  assert.equal(outside.calls.length, 1);
  assert.equal(outside.dispatch.renewalUsage().stopped, true);

  const inFlight = fixture({ handle({ replaceSession, session }) {
    replaceSession({ ...session, generation: hash('outside') });
    throw Object.assign(new Error('T42_PROFILE_CLI_PROVIDER_ERROR'), { awsErrorCode: 'DBInstanceNotFound' });
  } });
  await inFlight.dispatch('identity', {});
  await assert.rejects(inFlight.dispatch('pre-start-rds-name', parameters('pre-start-rds-name')), /SESSION_GENERATION/);
  assert.equal(inFlight.calls.length, 2);
  assert.equal(inFlight.dispatch.renewalUsage().stopped, true);
});

test('retains the original uncertain-write fence across verified renewal and keeps diagnostics available', async () => {
  const { dispatch, attempts, calls, move } = fixture({ handle({ request }) {
    if (request.action === 'create-security-group') throw new Error('unknown write result');
  } });
  await dispatch('identity', {});
  await assert.rejects(dispatch('source-create', parameters('source-create')), /unknown write result/);
  move(4);
  await dispatch.renew();
  await dispatch('source-name-before-create', parameters('source-name-before-create'));
  await assert.rejects(dispatch('source-delete', { GroupId: 'sg-1234567890abcdef0' }), /PREVIOUS_WRITE_UNCONFIRMED/);
  assert.equal(attempts.filter(row => row.isWrite).length, 1);
  assert.equal(calls.length, 4);
});

test('serializes resource dispatch and renewal and enforces closed or late session boundaries', async () => {
  let release;
  const { dispatch, calls, move } = fixture({ handle: () => new Promise(resolve => { release = resolve; }) });
  await dispatch('identity', {});
  const pending = dispatch('pre-start-original', parameters('pre-start-original'), { deadlineMs: at(1) });
  await assert.rejects(dispatch.renew(), /CONCURRENT_OPERATION/);
  await assert.rejects(dispatch('pre-start-rds-name', parameters('pre-start-rds-name')), /CONCURRENT_OPERATION/);
  move(1);
  release({});
  await assert.rejects(pending, /REQUEST_CUTOFF/);
  dispatch.close();
  await assert.rejects(dispatch('pre-start-rds-name', parameters('pre-start-rds-name')), /CLOSED_OR_IN_PROGRESS/);
  assert.equal(calls.length, 2);
});
