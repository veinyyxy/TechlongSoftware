import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createFirstOpenRdsOnlyNextAuth, firstOpenRdsOnlyFreshReadinessReviewSha256 as scopeSha256,
  firstOpenRdsOnlyFreshLoginBracketSupplementSha256 as supplementSha256, prepareFirstOpenRdsOnlyNextAuth,
  verifyFirstOpenRdsOnlyFreshLoginBracketSupplement } from '../ops/aws-sandbox/first-open-rds-only-next-auth.mjs';

const reviewBytes = readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.review.pending.json', import.meta.url));
const reviewed = JSON.parse(reviewBytes);
const approvalBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-same-name-fresh-readiness-approval/v1',
  scopeSha256, confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true,
  observedAtLocal: '2026-11-30T23:11:00.000-05:00' }));
const hash = value => createHash('sha256').update(value).digest('hex');
const iso = value => new Date(value).toISOString();
const initial = Date.parse('2026-11-30T23:13:00.000-05:00');
const identity = { Account: reviewed.identity.account, Arn: reviewed.identity.principalArn, UserId: reviewed.identity.principalUserId };
const sessionArn = `arn:aws:signin:ca-central-1:${identity.Account}:session/new-fixed-same-device-fixture`;
const testKeyId = 'ASIA0123456789ABCDEF';
const initialCache = { generation: hash(testKeyId), expiresAt: initial + 8 * 60_000, refreshPresent: true };

function fixture(grant = 'authorization_code', current = initial, eventAt = current - 30_000) {
  const sent = [];
  const claims = [];
  const options = { reviewBytes, approvalBytes, now: () => current,
    readSession: () => ({ ...initialCache, expiresAt: current + 8 * 60_000 }),
    loginBracket: { startedAt: iso(current - 40_600), finishedAt: iso(current - 20_100) },
    attempt: item => { claims.push(item); return true; },
    callTransport(request) {
      sent.push(request);
      if (request.service === 'sts') return identity;
      if (request.service === 'cloudtrail') return { Events: [{ CloudTrailEvent: JSON.stringify({
        eventSource: 'signin.amazonaws.com', eventName: 'CreateOAuth2Token', awsRegion: 'ca-central-1', eventTime: iso(eventAt),
        userIdentity: { type: 'IAMUser', accountId: identity.Account, arn: identity.Arn, principalId: identity.UserId },
        requestParameters: { client_id: 'arn:aws:signin:::devtools/same-device' },
        additionalEventData: { grant_type: grant, success: true, signInSessionArn: sessionArn },
        responseElements: { accessToken: { accessKeyId: testKeyId } },
      }) }] };
      return { sessionArn, principalArn: identity.Arn, status: 'ACTIVE', clientType: 'CLI', issuedInRegion: 'ca-central-1',
        issuedAt: Math.floor(eventAt / 1000), expiresAt: Math.floor((current + 3 * 3_600_000) / 1000) };
    },
  };
  return { options, claims, sent, eventAt };
}

test('fresh authority uses exactly the new login reads after the old cutoff and preserves no raw IDs or historical state', async () => {
  const { options, claims, sent, eventAt } = fixture();
  assert.ok(initial > Date.parse(reviewed.timing.priorClosedLatestStartUtc));
  const proof = await prepareFirstOpenRdsOnlyNextAuth(options);
  assert.equal(proof.scopeSha256, scopeSha256);
  assert.equal(proof.usedFallbackReads, 3);
  assert.equal(proof.freshLoginEventUtc, iso(eventAt));
  assert.equal(proof.historicalRenewalsObserved, undefined);
  assert.equal(proof.sessionArnSha256, hash(sessionArn));
  assert.doesNotMatch(JSON.stringify(proof), /new-fixed-same-device-fixture|ASIA0123456789ABCDEF/);
  assert.deepEqual(sent.map(request => `${request.service}:${request.action}`), ['sts:get-caller-identity', 'cloudtrail:lookup-events', 'signin:get-session']);
  assert.deepEqual(sent[1].parameters, { LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: 'CreateOAuth2Token' }],
    StartTime: iso(initial - 41_000), EndTime: iso(initial - 21_000), MaxResults: 50 });
  assert.deepEqual(sent[2].parameters, { principalArn: identity.Arn, sessionArn });
  assert.deepEqual(claims.map(row => row.ordinal), [1, 2, 3]);
});

test('fresh authority rejects historical input, excessive brackets and same-session refresh with no GetSession request', async () => {
  const { options, sent } = fixture('refresh_token');
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options, history: {} }), /FRESH_LOGIN_REQUIRED/);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options, loginBracket: undefined }), /FRESH_LOGIN_REQUIRED/);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options, loginBracket: { ...options.loginBracket, startedAt: iso(initial - 240_000) } }), /LOGIN_BRACKET/);
  assert.equal(sent.length, 0);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth(options), /FRESH_LOGIN_EVENT/);
  assert.deepEqual(sent.map(request => request.service), ['sts', 'cloudtrail']);
});

test('one approved login bracket supplement authorizes only the two witnessed timestamps and the original three calls', async () => {
  const loginBracketReviewBytes = readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.auth-bracket.supplement.pending.json', import.meta.url));
  const supplement = JSON.parse(loginBracketReviewBytes);
  const loginBracket = { startedAt: supplement.operatorReported.startedAtLocal, finishedAt: supplement.operatorReported.finishedAtLocal };
  const loginBracketApprovalBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-fresh-login-bracket-supplement-approval/v1',
    scopeSha256: supplementSha256, linkedScopeSha256: scopeSha256, confirmedInUserChat: true,
    observedAtLocal: '2026-11-30T23:20:15.000-05:00' }));
  const current = Date.parse('2026-11-30T23:21:00.000-05:00');
  const { options, sent } = fixture('authorization_code', current, Date.parse('2026-11-30T23:17:50.000-05:00'));
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options, loginBracket }), /LOGIN_BRACKET/);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options, loginBracket, loginBracketReviewBytes }), /BRACKET_SUPPLEMENT_REVIEW/);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options, loginBracket: { ...loginBracket, startedAt: iso(Date.parse(loginBracket.startedAt)) },
    loginBracketReviewBytes, loginBracketApprovalBytes }), /BRACKET_SUPPLEMENT_SCOPE/);
  assert.equal(sent.length, 0);
  const verified = verifyFirstOpenRdsOnlyFreshLoginBracketSupplement({ reviewBytes: loginBracketReviewBytes,
    approvalBytes: loginBracketApprovalBytes, loginBracket, now: current });
  assert.deepEqual(verified.parameters, supplement.read.parameters);
  const proof = await prepareFirstOpenRdsOnlyNextAuth({ ...options, loginBracket, loginBracketReviewBytes, loginBracketApprovalBytes });
  assert.deepEqual(sent.map(row => row.service), ['sts', 'cloudtrail', 'signin']);
  assert.deepEqual(sent[1].parameters, supplement.read.parameters);
  assert.equal(proof.loginBracketSupplementSha256, supplementSha256);
  assert.equal(proof.loginBracketSupplementApprovalSha256, hash(loginBracketApprovalBytes));
});

test('fresh authority has exactly 12 separate native STS renewals and closes instead of spending a thirteenth', async () => {
  const { options } = fixture();
  const proof = await prepareFirstOpenRdsOnlyNextAuth(options);
  const scope = { scopeSha256, approvalSha256: hash(approvalBytes), window: { openedAt: initial, independentStopBy: initial + 120 * 60_000 } };
  let now = initial;
  let session = initialCache;
  const calls = [];
  const attempts = [];
  const guard = createFirstOpenRdsOnlyNextAuth({ scope, proof, now: () => now, readSession: () => session,
    attempt: item => { attempts.push(item); return true; }, callTransport(request) {
      calls.push(request);
      session = { ...session, generation: hash(`new-native-${calls.length}`), expiresAt: now + 10 * 60_000 };
      return identity;
    },
  });
  for (let index = 0; index < 12; index++) {
    now = session.expiresAt - 5 * 60_000;
    assert.equal((await guard.renew()).ordinal, index + 1);
  }
  now = session.expiresAt - 5 * 60_000;
  await assert.rejects(guard.renew(), /RESERVE/);
  assert.deepEqual(guard.usage(), { fallbackReads: 3, nativeRefreshReserveUsed: 12, stsReserveUsed: 12, stopped: true });
  assert.equal(calls.length, 12);
  assert.equal(attempts.length, 12);
});
