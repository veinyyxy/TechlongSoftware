import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectFirstOpenRdsOnlyFreshDrainHistory } from '../ops/aws-sandbox/first-open-rds-only-fresh-drain-checkpoint.mjs';
import { bindFirstOpenRdsOnlyWithdrawalAuthority, firstOpenRdsOnlyDirectWithdrawalSha256, firstOpenRdsOnlyWithdrawalSha256 as scopeSha256,
  firstOpenRdsOnlyWithdrawalRestartSha256, firstOpenRdsOnlyWithdrawalSourceClosedSha256, verifyFirstOpenRdsOnlyWithdrawalHistoryReview,
  verifyFirstOpenRdsOnlyWithdrawalRestartReview, verifyFirstOpenRdsOnlyWithdrawalSourceClosedReview,
  verifyFirstOpenRdsOnlyWithdrawalReview } from '../ops/aws-sandbox/first-open-rds-only-withdrawal-authority.mjs';
import { createFirstOpenRdsOnlyWithdrawalAuth, prepareFirstOpenRdsOnlyWithdrawalAuth,
  prepareFirstOpenRdsOnlyWithdrawalCarriedAuth, prepareFirstOpenRdsOnlyWithdrawalLookbackAuth,
  prepareFirstOpenRdsOnlyWithdrawalRestartAuth, prepareFirstOpenRdsOnlyWithdrawalSourceClosedAuth,
  restoreFirstOpenRdsOnlyWithdrawalRestartAuth } from '../ops/aws-sandbox/first-open-rds-only-withdrawal-auth.mjs';

const directory = 'outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/';
const earlier = directory + 't42-rds-private-verification-same-name-fresh-readiness';
const root = new URL('../', import.meta.url);
const readArtifact = file => readFileSync(new URL(file, root));
const decode = file => JSON.parse(readArtifact(file));
const encode = value => Buffer.from(JSON.stringify(value));
const sha = value => createHash('sha256').update(value).digest('hex');
const minute = 60_000;
const iso = value => new Date(value).toISOString();
const local = value => iso(value - 5 * 60 * minute).replace('Z', '-05:00');
const started = Date.parse('2026-12-01T00:42:00.000-05:00');
const reviewBytes = readArtifact(directory + 't42-rds-only-withdrawal-resume-20261201.review.pending.json');
const directReviewBytes = readArtifact(directory + 't42-rds-only-withdrawal-resume-20261201.direct.review.pending.json');
const { identity } = JSON.parse(reviewBytes);
const providerIdentity = { Account: identity.account, Arn: identity.principalArn, UserId: identity.principalUserId };
const sessionArn = `arn:aws:signin:${identity.region}:${identity.account}:session/withdrawal-fixture`;
const keyId = 'ASIA0123456789ABCDEF';
const loginAt = started - 4_000;
const bracket = { startedAt: local(started - 4 * minute), finishedAt: local(started - 2_500) };
const oldClaim = decode(earlier + '.field.attempt.json');
const oldAuthority = decode(earlier + '.review.pending.json');
const oldScope = { ...oldClaim, authorityManifest: oldAuthority, manifest: decode(oldAuthority.binds.selectors.file),
  window: Object.fromEntries(Object.entries(oldClaim.dueUtc).map(([key, value]) => [key, Date.parse(value)])) };
const oldClaims = ['.field.events.ndjson', '.field.continuation.events.ndjson', '.field.source-continuation.events.ndjson',
  '.field.forward-continuation.events.ndjson'].flatMap(suffix => readArtifact(earlier + suffix).toString('utf8').trim().split(/\r?\n/).map(JSON.parse))
  .filter(row => row.state === 'REQUEST_CLAIMED' && row.namespace === 'aws');
const oldAttemptNames = oldClaims.map(({ key, ordinal }) => earlier.split('/').at(-1) + `.field.aws-${key}-${ordinal}.attempt.json`);
const oldHistory = () => projectFirstOpenRdsOnlyFreshDrainHistory({ scope: oldScope, listAttemptNames: oldAttemptNames, readArtifact, now: started });

function fixture({ grant = 'authorization_code', expiresIn = 180 * minute, refreshFails = false, direct = false } = {}) {
  let now = started;
  let current = { generation: sha(keyId), expiresAt: started + 8 * minute, refreshPresent: true };
  const attempts = [];
  const requests = [];
  const authority = verifyFirstOpenRdsOnlyWithdrawalReview({ reviewBytes: direct ? directReviewBytes : reviewBytes, readArtifact, now,
    approvalBytes: encode({ schema: 'techlong/t42-rds-only-withdrawal-approval/v1', scopeSha256: direct ? firstOpenRdsOnlyDirectWithdrawalSha256 : scopeSha256,
      confirmedInUserChat: true, ...(direct && { acceptsDisconnectionAndNoSql: true }),
      observedAtLocal: local(started - 4 * minute - 5_000) }) });
  const proofOptions = { authority, loginBracket: bracket, now: () => now, readSession: () => current,
    attempt(row) { attempts.push(row); return true; },
    callTransport(row) {
      requests.push(row);
      if (row.service === 'sts') return providerIdentity;
      if (row.service === 'cloudtrail') return { Events: [{ CloudTrailEvent: JSON.stringify({
        eventSource: 'signin.amazonaws.com', eventName: 'CreateOAuth2Token', awsRegion: identity.region, eventTime: iso(loginAt),
        userIdentity: { type: 'IAMUser', accountId: identity.account, arn: identity.principalArn, principalId: identity.principalUserId },
        requestParameters: { client_id: 'arn:aws:signin:::devtools/same-device' },
        additionalEventData: { grant_type: grant, success: true, signInSessionArn: sessionArn },
        responseElements: { accessToken: { accessKeyId: keyId } },
      }) }] };
      return { sessionArn, principalArn: identity.principalArn, status: 'ACTIVE', clientType: 'CLI', issuedInRegion: identity.region,
        issuedAt: Math.floor(loginAt / 1000), expiresAt: Math.floor((started + expiresIn) / 1000) };
    },
  };
  const renewals = [];
  function create(proof, options = {}) {
    const history = oldHistory();
    const scope = bindFirstOpenRdsOnlyWithdrawalAuthority({ review: authority, actor: proof, history, openedAtLocal: local(started), now: started });
    const authOptions = { scope, proof, now: () => now, readSession: () => current,
      attempt(row) { attempts.push(row); return true; },
      callTransport(row) {
        renewals.push(row);
        if (refreshFails) throw Error('offline provider failure');
        current = { generation: sha('renewed:' + renewals.length), expiresAt: now + 12 * minute, refreshPresent: true };
        return providerIdentity;
      },
    };
    return { guard: createFirstOpenRdsOnlyWithdrawalAuth({ ...authOptions, ...options }), authOptions, scope };
  }
  return { proofOptions, requests, attempts, renewals, create, changeCache: value => { current = value; },
    advance: () => { now = current.expiresAt - 5 * minute; } };
}

test('uses one exact new login chain within the approved broader time bracket and stores no raw session identifier', async () => {
  const f = fixture();
  await assert.rejects(prepareFirstOpenRdsOnlyWithdrawalAuth({ ...f.proofOptions, authority: { ...f.proofOptions.authority } }), /AUTHORITY/);
  assert.equal(f.requests.length, 0);
  const proof = await prepareFirstOpenRdsOnlyWithdrawalAuth(f.proofOptions);
  assert.deepEqual(f.attempts.map(({ scopeSha256, key, ordinal }) => [scopeSha256, key, ordinal]),
    [[scopeSha256, 'outer-identity', 1], [scopeSha256, 'outer-login-event', 2], [scopeSha256, 'outer-session', 3]]);
  assert.deepEqual(f.requests.map(row => `${row.service}:${row.action}`), ['sts:get-caller-identity', 'cloudtrail:lookup-events', 'signin:get-session']);
  assert.deepEqual(f.requests[1].parameters, { LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: 'CreateOAuth2Token' }],
    StartTime: iso(started - 4 * minute), EndTime: iso(started - 3000), MaxResults: 50 });
  assert.equal(proof.sessionArnSha256, sha(sessionArn));
  assert.doesNotMatch(JSON.stringify(proof), /withdrawal-fixture|ASIA0123456789ABCDEF/);
  const { guard } = f.create(proof);
  assert.equal(guard.assertCurrent().generation, sha(keyId));
});

test('rejects preapproval or long brackets, refresh grants and an outer session short of independent stop', async () => {
  const f = fixture({ grant: 'refresh_token' });
  await assert.rejects(prepareFirstOpenRdsOnlyWithdrawalAuth({ ...f.proofOptions,
    loginBracket: { ...bracket, startedAt: local(started - 6 * minute) } }), /LOGIN_BRACKET/);
  assert.equal(f.requests.length, 0);
  await assert.rejects(prepareFirstOpenRdsOnlyWithdrawalAuth(f.proofOptions), /FRESH_LOGIN_EVENT/);
  assert.equal(f.requests.length, 2);
  const short = fixture({ expiresIn: 100 * minute });
  await assert.rejects(prepareFirstOpenRdsOnlyWithdrawalAuth(short.proofOptions), /OUTER_COVERAGE/);
  assert.equal(short.requests.length, 3);
});

test('links eight verified native renewals and refuses ninth or a clone of withdrawal authority', async () => {
  const f = fixture();
  const proof = await prepareFirstOpenRdsOnlyWithdrawalAuth(f.proofOptions);
  const { guard, authOptions, scope } = f.create(proof);
  assert.throws(() => createFirstOpenRdsOnlyWithdrawalAuth({ ...authOptions, scope: { ...scope } }), /PROOF_BINDING/);
  const accepted = [];
  for (let i = 1; i <= 8; ++i) {
    f.advance();
    const receipt = await guard.renew();
    assert.equal(receipt.ordinal, i);
    accepted.push({ attempt: f.attempts.at(-1), receipt });
  }
  const restored = createFirstOpenRdsOnlyWithdrawalAuth({ ...authOptions, previousRenewals: accepted });
  assert.equal(restored.assertCurrent().generation, accepted.at(-1).receipt.generation);
  f.advance();
  await assert.rejects(guard.renew(), /RESERVE/);
  assert.deepEqual(guard.usage(), { fallbackReads: 3, nativeRefreshReserveUsed: 8, stsReserveUsed: 8, stopped: true });
  assert.equal(f.renewals.length, 8);
});

test('an uncertain native refresh still consumes its one pair and closes the guard', async () => {
  const f = fixture({ refreshFails: true });
  const proof = await prepareFirstOpenRdsOnlyWithdrawalAuth(f.proofOptions);
  const { guard } = f.create(proof);
  f.advance();
  await assert.rejects(guard.renew(), /offline provider failure/);
  assert.deepEqual(guard.usage(), { fallbackReads: 3, nativeRefreshReserveUsed: 1, stsReserveUsed: 1, stopped: true });
  assert.throws(() => guard.assertCurrent(), /WINDOW/);
});

test('a paired STS response with a different actor closes the withdrawal guard', async () => {
  const f = fixture();
  const proof = await prepareFirstOpenRdsOnlyWithdrawalAuth(f.proofOptions);
  const { guard } = f.create(proof, { callTransport: () => ({ ...providerIdentity, UserId: 'different-actor' }) });
  f.advance();
  await assert.rejects(guard.renew(), /IDENTITY/);
  assert.deepEqual(guard.usage(), { fallbackReads: 3, nativeRefreshReserveUsed: 1, stsReserveUsed: 1, stopped: true });
});

test('source-first no-SQL withdrawal authenticates only with its own exact approval and module-issued proof', async () => {
  const current = fixture({ direct: true });
  const prior = fixture();
  const currentProof = await prepareFirstOpenRdsOnlyWithdrawalAuth(current.proofOptions);
  const priorProof = await prepareFirstOpenRdsOnlyWithdrawalAuth(prior.proofOptions);
  const { guard, scope, authOptions } = current.create(currentProof);
  assert.equal(scope.manifest.disposalMode, 'SOURCE_FIRST_NO_SQL');
  assert.equal(currentProof.scopeSha256, firstOpenRdsOnlyDirectWithdrawalSha256);
  assert.equal(guard.assertCurrent().generation, currentProof.generation);
  assert.throws(() => createFirstOpenRdsOnlyWithdrawalAuth({ ...authOptions, proof: { ...currentProof } }), /LOCAL_PROOF/);
  assert.throws(() => createFirstOpenRdsOnlyWithdrawalAuth({ ...authOptions, proof: priorProof }), /PROOF_BINDING/);
});

test('source-first can carry the exact old active outer session only after one new native and STS pair', async () => {
  const f = fixture({ direct: true });
  const history = oldHistory();
  const priorOuterProofBytes = readArtifact(earlier + '.auth-proof.result.json');
  const { generation, expiresAt } = history.authRenewals.at(-1).receipt;
  const previous = { generation, expiresAt, refreshPresent: true };
  const options = { authority: f.proofOptions.authority, history, priorOuterProofBytes, readSession: () => previous, now: () => started };
  assert.throws(() => prepareFirstOpenRdsOnlyWithdrawalCarriedAuth({ ...options, readSession: () => ({ ...previous, generation: sha('new-cache') }) }),
    /CARRIED_CACHE/);
  assert.throws(() => prepareFirstOpenRdsOnlyWithdrawalCarriedAuth({ ...options, priorOuterProofBytes: Buffer.from('{}') }), /CARRIED_PROOF/);
  const proof = prepareFirstOpenRdsOnlyWithdrawalCarriedAuth(options);
  f.changeCache(previous);
  const { guard, scope } = f.create(proof);
  assert.equal(proof.usedFallbackReads, 0);
  assert.equal(proof.priorRenewalsVerified, 4);
  assert.equal(scope.window.independentStopBy, Date.parse('2026-12-01T01:42:52.000-05:00'));
  assert.throws(() => guard.assertCurrent(), /FIRST_NATIVE_PAIR_REQUIRED/);
  assert.equal((await guard.renew()).ordinal, 1);
  assert.equal(guard.assertCurrent().generation, sha('renewed:1'));
  assert.equal(f.requests.length, 0);
  assert.equal(f.renewals.length, 1);
  assert.deepEqual(guard.usage(), { fallbackReads: 0, nativeRefreshReserveUsed: 1, stsReserveUsed: 1, stopped: false });
});

function lookbackFixture({ late = false, expired = false, minutesRemaining = 90 } = {}) {
  const stem = directory + 't42-rds-only-withdrawal-resume-20261201.direct';
  const supplementReviewBytes = readArtifact(stem + '.session-lookback.review.pending.json');
  const supplement = JSON.parse(supplementReviewBytes);
  const cacheWriteAt = Date.parse(supplement.exactAttestedLocalWrite);
  const now = Date.parse(expired ? '2026-12-01T01:28:01-05:00' : late ? '2026-12-01T00:49:01-05:00' : '2026-12-01T00:46:01-05:00');
  const verify = expired ? verifyFirstOpenRdsOnlyWithdrawalHistoryReview : verifyFirstOpenRdsOnlyWithdrawalReview;
  const authority = verify({ reviewBytes: directReviewBytes, readArtifact, now, approvalBytes: readArtifact(stem + '.review.approved.json') });
  const preliminary = suffix => readArtifact(stem + '.cache-attested.field' + suffix);
  const prior = { admissionBytes: preliminary('.attempt.json'), outcomeBytes: preliminary('.result.json'), eventsBytes: preliminary('.events.ndjson'),
    claimBytes: ['outer-identity-1', 'outer-login-event-2', 'outer-session-3'].map(name => preliminary('.auth-' + name + '.attempt.json')) };
  const eventTime = Date.parse(supplement.reads[0].parameters.EndTime) - 2_000;
  let short = { generation: sha(keyId), expiresAt: cacheWriteAt + 15 * minute, refreshPresent: true };
  const calls = [];
  const claims = [];
  const natives = [];
  const outer = Math.floor((now + minutesRemaining * minute) / 1000);
  const claim = list => request => { list.push(request); return true; };
  return { now, authority, calls, claims, natives, outer, options: { authority, supplementReviewBytes, prior, cacheWriteAt,
    supplementApprovalBytes: encode({ schema: 'techlong/t42-rds-only-direct-withdrawal-session-lookback-approval/v1',
      scopeSha256: sha(supplementReviewBytes), priorScopeSha256: firstOpenRdsOnlyDirectWithdrawalSha256,
      confirmedInUserChat: true, observedAtLocal: expired ? '2026-12-01T01:27:21.456-05:00' : '2026-12-01T00:45:33-05:00' }), now: () => now,
    readSession: () => short, attempt: claim(claims), reservedNativePair: { attempt: claim(natives) },
    callTransport(input) {
      calls.push(input);
      if (input.service === 'sts') {
        short = { ...short, generation: sha('late-renewal'), expiresAt: now + 15 * minute };
        return providerIdentity;
      }
      if (input.service === 'cloudtrail') return { Events: [{ CloudTrailEvent: JSON.stringify({
        eventSource: 'signin.amazonaws.com', eventName: 'CreateOAuth2Token', awsRegion: identity.region, eventTime: iso(eventTime),
        userIdentity: { type: 'IAMUser', accountId: identity.account, arn: identity.principalArn, principalId: identity.principalUserId },
        requestParameters: { client_id: 'arn:aws:signin:::devtools/same-device' },
        additionalEventData: { grant_type: 'authorization_code', success: true, signInSessionArn: sessionArn },
        responseElements: { accessToken: { accessKeyId: keyId } },
      }) }] };
      return { sessionArn, principalArn: identity.principalArn, status: 'ACTIVE', clientType: 'CLI', issuedInRegion: identity.region,
        issuedAt: Math.floor(eventTime / 1000), expiresAt: outer };
    } } };
}

test('exact lookback verifies a shorter real session with two reads, without replaying STS or leaking the raw ARN', async () => {
  const f = lookbackFixture();
  await assert.rejects(prepareFirstOpenRdsOnlyWithdrawalLookbackAuth({ ...f.options, cacheWriteAt: f.options.cacheWriteAt + 1 }), /LOOKBACK_CACHE/);
  assert.equal(f.calls.length, 0);
  const { proof, diagnostics } = await prepareFirstOpenRdsOnlyWithdrawalLookbackAuth(f.options);
  assert.equal(proof.mode, 'VERIFIED_SESSION_LOOKBACK');
  assert.equal(proof.effectiveStopAt, f.outer * 1000 - 6 * minute);
  assert.equal(diagnostics.outerExpiresAt, iso(f.outer * 1000));
  assert.deepEqual(f.calls.map(row => row.service), ['cloudtrail', 'signin']);
  assert.deepEqual(f.claims.map(({ key, ordinal }) => [key, ordinal]), [['lookback-login-event', 1], ['lookback-session', 2]]);
  assert.doesNotMatch(JSON.stringify({ proof, diagnostics }), /withdrawal-fixture|ASIA0123456789ABCDEF/);
});

test('lookback records short expiry and distinguishes an explicitly reserved first native pair from its two reads', async () => {
  const fail = lookbackFixture({ minutesRemaining: 35 });
  const stopped = await prepareFirstOpenRdsOnlyWithdrawalLookbackAuth(fail.options);
  assert.equal(stopped.proof, null);
  assert.equal(stopped.diagnostics.outerExpiresAt, iso(fail.outer * 1000));
  assert.deepEqual(stopped.diagnostics.issues, [{ field: 'expiresAt', reason: 'WITHDRAWAL_WINDOW_INSUFFICIENT' }]);
  const late = lookbackFixture({ late: true });
  const result = await prepareFirstOpenRdsOnlyWithdrawalLookbackAuth(late.options);
  assert.equal(result.proof.generation, sha('late-renewal'));
  assert.equal(result.proof.initialNativePairsUsed, 1);
  assert.equal(result.nativeProof.ordinal, 1);
  assert.deepEqual(late.calls.map(row => row.service), ['sts', 'cloudtrail', 'signin']);
  const scope = bindFirstOpenRdsOnlyWithdrawalAuthority({ review: late.authority, actor: result.proof,
    history: oldHistory(), openedAtLocal: local(late.now), now: late.now });
  const guard = createFirstOpenRdsOnlyWithdrawalAuth({ scope, proof: result.proof, now: () => late.now,
    readSession: late.options.readSession, callTransport: late.options.callTransport, attempt: () => true });
  assert.equal(guard.assertCurrent().generation, sha('late-renewal'));
  assert.deepEqual(guard.usage(), { fallbackReads: 2, nativeRefreshReserveUsed: 1, stsReserveUsed: 1, stopped: false });
});

test('an independently approved lookback on expired write authority returns identity diagnostics without an executable proof', async () => {
  const f = lookbackFixture({ expired: true });
  assert.throws(() => bindFirstOpenRdsOnlyWithdrawalAuthority({ review: f.authority, history: oldHistory(),
    openedAtLocal: local(f.now), now: f.now, actor: {} }), /HISTORY/);
  await assert.rejects(prepareFirstOpenRdsOnlyWithdrawalLookbackAuth({ ...f.options,
    now: () => Date.parse('2026-12-01T01:32:21.456-05:00') }), /LOOKBACK_DEADLINE/);
  assert.equal(f.calls.length, 0);
  const outcome = await prepareFirstOpenRdsOnlyWithdrawalLookbackAuth(f.options);
  assert.equal(outcome.proof, null);
  assert.equal(outcome.diagnostics.actionWindowClosed, true);
  assert.equal(outcome.diagnostics.effectiveStopAtUtc, null);
  assert.equal(outcome.diagnostics.outerExpiresAt, iso(f.outer * 1000));
  assert.deepEqual(f.calls.map(row => row.service), ['sts', 'cloudtrail', 'signin']);
  assert.equal(f.claims.length, 2);
  assert.equal(f.natives[0].lookbackScopeSha256, f.claims[0].scopeSha256);
});

test('morning restart uses its default clock to bind the sealed cache and independently verified shorter outer coverage', async t => {
  const stem = directory + 't42-rds-only-withdrawal-resume-20261201.direct';
  const current = Date.parse('2026-12-01T08:38:45.000-05:00');
  t.mock.method(Date, 'now', () => current);
  const args = { reviewBytes: directReviewBytes, priorApprovalBytes: readArtifact(stem + '.review.approved.json'),
    restartReviewBytes: readArtifact(stem + '.morning-restart.review.pending.json'),
    restartApprovalBytes: readArtifact(stem + '.morning-restart.review.approved.json'), readArtifact, now: current };
  const authority = verifyFirstOpenRdsOnlyWithdrawalRestartReview(args);
  assert.equal(authority.scopeSha256, firstOpenRdsOnlyWithdrawalRestartSha256);
  assert.equal(authority.reusedWithdrawalScopeSha256, firstOpenRdsOnlyDirectWithdrawalSha256);
  assert.deepEqual(authority.manifest, JSON.parse(directReviewBytes));
  assert.throws(() => verifyFirstOpenRdsOnlyWithdrawalReview({ reviewBytes: directReviewBytes,
    approvalBytes: args.priorApprovalBytes, readArtifact, now: current }), /APPROVAL/);
  assert.throws(() => verifyFirstOpenRdsOnlyWithdrawalRestartReview({ ...args, now: authority.latestStartAt }), /RESTART_APPROVAL/);
  assert.throws(() => verifyFirstOpenRdsOnlyWithdrawalRestartReview({ ...args, restartApprovalBytes: args.priorApprovalBytes }), /RESTART_APPROVAL/);
  const { actualCacheWriteLocal, shortExpiresAtUtc, only } = authority.restart.authentication;
  const cacheWriteAt = Date.parse(actualCacheWriteLocal);
  const eventAt = Math.floor(cacheWriteAt / 1000) * 1000;
  const expiresAt = current + 90 * minute;
  const cache = { generation: sha(keyId), expiresAt: Date.parse(shortExpiresAtUtc), refreshPresent: true };
  const requests = [];
  const claims = [];
  const options = { authority, cacheWriteAt, readSession: () => cache,
    attempt(row) { claims.push(row); return true; }, callTransport(row) {
      requests.push(row);
      if (row.service === 'sts') return providerIdentity;
      if (row.service === 'cloudtrail') return { Events: [{ CloudTrailEvent: JSON.stringify({
        eventSource: 'signin.amazonaws.com', eventName: 'CreateOAuth2Token', awsRegion: identity.region, eventTime: iso(eventAt),
        userIdentity: { type: 'IAMUser', accountId: identity.account, arn: identity.principalArn, principalId: identity.principalUserId },
        requestParameters: { client_id: 'arn:aws:signin:::devtools/same-device' },
        additionalEventData: { grant_type: 'authorization_code', success: true, signInSessionArn: sessionArn },
        responseElements: { accessToken: { accessKeyId: keyId } },
      }) }] };
      return { sessionArn, principalArn: identity.principalArn, status: 'ACTIVE', clientType: 'CLI', issuedInRegion: identity.region,
        issuedAt: eventAt / 1000, expiresAt: expiresAt / 1000 };
    } };
  await assert.rejects(prepareFirstOpenRdsOnlyWithdrawalRestartAuth({ ...options, cacheWriteAt: cacheWriteAt + 1 }), /RESTART_CACHE/);
  assert.equal(requests.length, 0);
  const proof = await prepareFirstOpenRdsOnlyWithdrawalRestartAuth(options);
  assert.equal(proof.effectiveStopAt, expiresAt - 6 * minute);
  assert.deepEqual(requests.map(row => row.service), ['sts', 'cloudtrail', 'signin']);
  assert.equal(requests[1].parameters.StartTime, only.startUtc);
  assert.equal(requests[1].parameters.EndTime, only.endUtc);
  assert.ok(claims.every(row => row.scopeSha256 === firstOpenRdsOnlyWithdrawalRestartSha256));
  const scope = bindFirstOpenRdsOnlyWithdrawalAuthority({ review: authority, history: oldHistory(), openedAtLocal: local(current), now: current,
    actor: proof });
  const guard = createFirstOpenRdsOnlyWithdrawalAuth({ ...options, scope, proof });
  assert.equal(guard.assertCurrent().generation, cache.generation);
  assert.equal(scope.window.independentStopBy, proof.effectiveStopAt);
});

function morningRestoreFixture() {
  const stem = directory + 't42-rds-only-withdrawal-resume-20261201.direct';
  const current = Date.parse('2026-12-01T08:41:00-05:00');
  const authority = verifyFirstOpenRdsOnlyWithdrawalRestartReview({ reviewBytes: directReviewBytes,
    priorApprovalBytes: readArtifact(stem + '.review.approved.json'), restartReviewBytes: readArtifact(stem + '.morning-restart.review.pending.json'),
    restartApprovalBytes: readArtifact(stem + '.morning-restart.review.approved.json'), readArtifact, now: current });
  const proof = decode(stem + '.morning-restart.verified-preflight.field.auth-result.json');
  const history = oldHistory();
  const session = { generation: proof.generation, expiresAt: proof.expiresAt, refreshPresent: true };
  const inputs = { authority, history, readArtifact, readSession: () => session, now: () => current };
  return { inputs, session };
}

test('restores only the already-opened morning epoch and exact three spent auth requests', () => {
  const { inputs, session } = morningRestoreFixture();
  const recovered = restoreFirstOpenRdsOnlyWithdrawalRestartAuth(inputs);
  assert.equal(recovered.windowKey, '20261201-1339');
  assert.equal(recovered.openedAtLocal, '2026-12-01T08:39:44.0397083-05:00');
  assert.equal(recovered.targetReadClaim.ordinal, 2);
  const guard = createFirstOpenRdsOnlyWithdrawalAuth({ ...inputs, ...recovered,
    attempt: () => assert.fail('no repeated claims'), callTransport: () => assert.fail('no repeated queries') });
  assert.equal(guard.assertCurrent().generation, session.generation);
  assert.deepEqual(guard.usage(), { fallbackReads: 3, nativeRefreshReserveUsed: 0, stsReserveUsed: 0, stopped: false });
  assert.throws(() => restoreFirstOpenRdsOnlyWithdrawalRestartAuth({ ...inputs,
    readSession: () => ({ ...session, generation: sha('outside-current-epoch') }) }), /RESTART_RECOVERY_CACHE/);
  assert.throws(() => restoreFirstOpenRdsOnlyWithdrawalRestartAuth({ ...inputs,
    readArtifact: file => file.endsWith('.result.json') ? encode({}) : readArtifact(file) }), /RESTART_RECOVERY_ARTIFACT/);
  assert.throws(() => restoreFirstOpenRdsOnlyWithdrawalRestartAuth({ ...inputs,
    now: () => recovered.scope.window.beforeProofBy }), /OPEN_CLOCK/);
});

test('the real ordinal-three target checkpoint keeps the original action clocks and permits only ordinary native renewal', async () => {
  const { inputs, session } = morningRestoreFixture();
  const later = Date.parse('2026-12-01T08:55:00-05:00');
  let currentCache = session;
  const options = { ...inputs, afterTargetStatus: true, readSession: () => currentCache, now: () => later };
  assert.throws(() => restoreFirstOpenRdsOnlyWithdrawalRestartAuth({ ...options, afterTargetStatus: false }), /OPEN_CLOCK/);
  assert.throws(() => restoreFirstOpenRdsOnlyWithdrawalRestartAuth({ ...options,
    readArtifact: file => file.endsWith('.target-status.json') ? encode({ status: 'available' }) : readArtifact(file) }), /RESTART_STATUS_ARTIFACT/);
  const restored = restoreFirstOpenRdsOnlyWithdrawalRestartAuth(options);
  assert.equal(restored.windowKey, '20261201-1339');
  assert.equal(restored.scope.window.beforeProofBy, Date.parse('2026-12-01T08:49:44.039-05:00'));
  assert.equal(restored.scope.window.independentStopBy, Date.parse('2026-12-01T10:39:43.664-05:00'));
  assert.equal(restored.targetReadClaim.ordinal, 3);
  assert.equal(restored.targetStatus.status, 'available');
  assert.equal(restored.requiresNativeRenewal, true);
  const requests = [];
  const guard = createFirstOpenRdsOnlyWithdrawalAuth({ ...options, ...restored, attempt: () => true, callTransport(row) {
    requests.push(row.service);
    currentCache = { generation: sha('current-consumed-native'), expiresAt: later + 15 * minute, refreshPresent: true };
    return providerIdentity;
  } });
  assert.throws(() => guard.assertCurrent(), /HEADROOM/);
  await guard.renew();
  assert.equal(guard.assertCurrent().generation, currentCache.generation);
  assert.deepEqual(requests, ['sts']);
  assert.deepEqual(guard.usage(), { fallbackReads: 3, nativeRefreshReserveUsed: 1, stsReserveUsed: 1, stopped: false });
});

test('source-closed restart retains archived auth and admits resources only after a new same-identity native pair', async () => {
  const stem = directory + 't42-rds-only-withdrawal-resume-20261201.direct';
  const now = Date.parse('2026-12-01T09:11:00-05:00');
  const args = { reviewBytes: directReviewBytes, priorApprovalBytes: readArtifact(stem + '.review.approved.json'),
    restartReviewBytes: readArtifact(stem + '.morning-restart.review.pending.json'),
    restartApprovalBytes: readArtifact(stem + '.morning-restart.review.approved.json'),
    sourceClosedReviewBytes: readArtifact(stem + '.morning-restart.source-closed.review.pending.json'),
    sourceClosedApprovalBytes: readArtifact(stem + '.morning-restart.source-closed.review.approved.json'), readArtifact, now };
  assert.throws(() => verifyFirstOpenRdsOnlyWithdrawalRestartReview(args), /RESTART_APPROVAL/);
  const authority = verifyFirstOpenRdsOnlyWithdrawalSourceClosedReview(args);
  assert.equal(authority.scopeSha256, firstOpenRdsOnlyWithdrawalSourceClosedSha256);
  assert.equal(authority.sourceClosure.evidence.environmentAbsent, true);
  assert.deepEqual(authority.sourceClosedClaims.map(item => item.ordinal), [2, 3]);
  const archived = decode(stem + '.morning-restart.verified-preflight.field.auth-result.json');
  let session = { generation: archived.generation, expiresAt: archived.expiresAt, refreshPresent: true };
  const common = { authority, readArtifact, readSession: () => session, now: () => now };
  assert.throws(() => prepareFirstOpenRdsOnlyWithdrawalSourceClosedAuth({ ...common,
    readSession: () => ({ ...session, generation: sha('changed-cache') }) }), /SOURCE_CLOSED_CACHE/);
  const proof = prepareFirstOpenRdsOnlyWithdrawalSourceClosedAuth(common);
  assert.equal(proof.usedFallbackReads, 0);
  assert.equal(proof.outerExpiresAt, archived.outerExpiresAt);
  const scope = bindFirstOpenRdsOnlyWithdrawalAuthority({ review: authority, history: oldHistory(), openedAtLocal: local(now), actor: proof, now });
  const requests = [];
  const guard = createFirstOpenRdsOnlyWithdrawalAuth({ ...common, scope, proof, attempt: () => true, callTransport(row) {
    requests.push(row.service);
    session = { generation: sha('actual-new-native-pair'), expiresAt: now + 15 * minute, refreshPresent: true };
    return providerIdentity;
  } });
  assert.throws(() => guard.assertCurrent(), /FIRST_NATIVE_PAIR_REQUIRED/);
  await guard.renew();
  assert.equal(guard.assertCurrent().generation, session.generation);
  assert.deepEqual(requests, ['sts']);
  assert.deepEqual(guard.usage(), { fallbackReads: 0, nativeRefreshReserveUsed: 1, stsReserveUsed: 1, stopped: false });
});
