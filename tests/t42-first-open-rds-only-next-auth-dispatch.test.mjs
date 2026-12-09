import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createFirstOpenRdsOnlyNextAuth, firstOpenRdsOnlyNextReviewSha256, prepareFirstOpenRdsOnlyNextAuth,
} from '../ops/aws-sandbox/first-open-rds-only-next-auth.mjs';
import { createFirstOpenRdsOnlyNextDispatcher } from '../ops/aws-sandbox/first-open-rds-only-next-dispatch.mjs';

const root = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const stem = 'nov30-rds-private-verification-execution';
const bytes = suffix => readFileSync(new URL(suffix, root));
const read = suffix => JSON.parse(bytes(stem + suffix));
const reviewBytes = bytes('nov30-rds-private-verification-next-source.review.pending.json');
const manifest = JSON.parse(reviewBytes);
const scopeSha256 = firstOpenRdsOnlyNextReviewSha256;
const approvalTime = '2026-11-30T15:33:00.000-05:00';
const opened = Date.parse('2026-11-30T15:37:00.000-05:00');
const stamp = value => new Date(value).toISOString();
const approvalBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-next-source-field-approval/v1',
  scopeSha256, confirmedInUserChat: true, attendsUntilIndependentStop: true, privatePsqlHandoffByUser: true, observedAtLocal: approvalTime }));
const hash = value => createHash('sha256').update(value).digest('hex');
const window = { openedAt: opened, ...Object.fromEntries(Object.entries(manifest.timing.elapsedMinutes).map(([name, value]) => [name, opened + value * 60_000])) };
const scope = { scopeSha256, approvalSha256: hash(approvalBytes), manifest, window, windowKey: '20261130-2037' };
const identity = { Account: manifest.identity.account, Arn: manifest.identity.principalArn, UserId: manifest.identity.principalUserId };
const latest = read('.field.renewal-4.result.json');
const history = { openedAt: read('.field.attempt.json').openedAtLocal, outerProof: read('.cli-continuity.proof.result.json'),
  renewals: [1, 2, 3, 4].map(i => ({ attempt: read(`.field.renewal-${i}.attempt.json`), receipt: read(`.field.renewal-${i}.result.json`) })) };
const short = () => ({ generation: latest.generation, expiresAt: latest.expiresAt, refreshPresent: true });

async function authenticationFixture() {
  let now = opened - 60_000;
  let session = short();
  const attempts = [];
  const calls = [];
  const proof = await prepareFirstOpenRdsOnlyNextAuth({ reviewBytes, approvalBytes, history, readSession: () => session, now: () => now });
  now = opened;
  const guard = createFirstOpenRdsOnlyNextAuth({ scope, proof, readSession: () => session, now: () => now,
    attempt: item => { attempts.push(item); return true; }, callTransport(request) {
      calls.push(request);
      session = { ...session, generation: hash(`new-native-${calls.length}`), expiresAt: now + 15 * 60_000 };
      return identity;
    },
  });
  return { proof, guard, attempts, calls, setSession: value => { session = value; }, move: value => { now = value; } };
}

test('local historical proof matches the four actual prior receipts and requires the exact latest short generation', async () => {
  const { proof, guard, attempts } = await authenticationFixture();
  assert.equal(proof.historicalRenewalsObserved, 4);
  assert.equal(proof.usedFallbackReads, 0);
  assert.equal(proof.outerExpiresAt, history.outerProof.outerExpiryUtc);
  assert.equal(guard.usage().nativeRefreshReserveUsed, 0);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ reviewBytes, approvalBytes, history: { ...history, renewals: history.renewals.slice(0, 3) },
    readSession: short, now: () => opened - 60_000 }), /HISTORICAL_GENERATION/);
  const corrupted = structuredClone(history);
  corrupted.renewals[2].receipt.identity.UserId = 'foreign';
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ reviewBytes, approvalBytes, history: corrupted, readSession: short,
    now: () => opened - 60_000 }), /EVIDENCE_DIGEST/);
  assert.throws(() => guard.assertCurrent(), /HEADROOM/);
  assert.equal(attempts.length, 0);
});

test('renews explicitly using only native STS and opens a separate new auth allowance', async () => {
  const { guard, attempts, calls, move, setSession } = await authenticationFixture();
  const renewed = await guard.renew();
  assert.equal(renewed.ordinal, 1);
  assert.deepEqual(renewed.identity, identity);
  assert.deepEqual(calls[0], { service: 'sts', action: 'get-caller-identity', parameters: {}, deadlineMs: window.independentStopBy });
  assert.deepEqual(guard.assertCurrent(), { generation: renewed.generation, expiresAt: renewed.expiresAt, refreshPresent: true });
  assert.equal(guard.usage().nativeRefreshReserveUsed, 1);
  setSession({ ...guard.assertCurrent(), generation: hash('unlinked-external-login') });
  assert.throws(() => guard.assertCurrent(), /SESSION_GENERATION/);
  move(window.openedAt + 10 * 60_000);
  await assert.rejects(guard.renew(), /CLOSED_OR_IN_PROGRESS/);
  assert.equal(attempts.length, 1);
});

test('fallback signs exactly identity, bracketed same-device event and its GetSession without exposing event values', async () => {
  const now = opened - 60_000;
  const attempted = [];
  const calls = [];
  const sessionArn = `arn:aws:signin:ca-central-1:${identity.Account}:session/authorized-fixture`;
  const keyId = 'ASIA0123456789ABCDEF';
  const session = { generation: hash(keyId), expiresAt: now + 15 * 60_000, refreshPresent: true };
  const login = { startedAt: stamp(now - 40_000), finishedAt: stamp(now - 20_000) };
  const eventAt = now - 30_000;
  const callTransport = request => {
    calls.push(request);
    if (request.service === 'sts') return identity;
    if (request.service === 'cloudtrail') return { Events: [{ CloudTrailEvent: JSON.stringify({ eventSource: 'signin.amazonaws.com',
      eventName: 'CreateOAuth2Token', awsRegion: 'ca-central-1', eventTime: stamp(eventAt),
      userIdentity: { type: 'IAMUser', accountId: identity.Account, arn: identity.Arn, principalId: identity.UserId },
      requestParameters: { client_id: 'arn:aws:signin:::devtools/same-device' },
      additionalEventData: { grant_type: 'authorization_code', success: true, signInSessionArn: sessionArn },
      responseElements: { accessToken: { accessKeyId: keyId } } }) }] };
    return { sessionArn, principalArn: identity.Arn, status: 'ACTIVE', clientType: 'CLI', issuedInRegion: 'ca-central-1',
      issuedAt: Math.floor(eventAt / 1000), expiresAt: Math.floor((now + 3 * 3_600_000) / 1000) };
  };
  const options = { reviewBytes, approvalBytes, loginBracket: login, now: () => now, readSession: () => session,
    attempt: item => { attempted.push(item); return true; }, callTransport };
  const proof = await prepareFirstOpenRdsOnlyNextAuth(options);
  assert.equal(proof.usedFallbackReads, 3);
  assert.deepEqual(calls.map(row => row.service), ['sts', 'cloudtrail', 'signin']);
  assert.deepEqual(calls[1].parameters, { LookupAttributes: [{ AttributeKey: 'EventName', AttributeValue: 'CreateOAuth2Token' }],
    StartTime: login.startedAt, EndTime: login.finishedAt, MaxResults: 50 });
  assert.deepEqual(calls[2].parameters, { principalArn: identity.Arn, sessionArn });
  assert.equal(proof.sessionArnSha256, hash(sessionArn));
  assert.doesNotMatch(JSON.stringify(proof), /authorized-fixture|ASIA0123456789ABCDEF/);
  assert.deepEqual(attempted.map(item => item.ordinal), [1, 2, 3]);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options, loginBracket: { ...login, startedAt: stamp(now - 180_000) } }), /LOGIN_BRACKET/);
  assert.equal(calls.length, 3);
});

function dispatcherFixture(options = {}) {
  let now = opened;
  const calls = [];
  const claims = [];
  const guard = { assertCurrent: () => ({ generation: hash('next-fixture'), expiresAt: now + 10 * 60_000 }) };
  const dispatch = createFirstOpenRdsOnlyNextDispatcher({ scope, guard: { assertCurrent: () => guard.assertCurrent() }, now: () => now,
    attempt: item => { claims.push(item); return true; }, gateWrite: () => true,
    callTransport(request) {
      calls.push(request);
      if (request.service === 'sts') return identity;
      return options.handle?.(request) ?? {};
    }, ...options.overrides });
  return { ...dispatch, calls, claims, move: value => { now = value; } };
}

test('enforces exact sealed request selectors, immutable bindings, phase cutoffs and real first STS', async () => {
  const dispatch = dispatcherFixture();
  await assert.rejects(dispatch.callRow('pre-start-stack'), /IDENTITY_OR_WINDOW/);
  assert.deepEqual(await dispatch.callRow('identity'), identity);
  await assert.rejects(dispatch.call('pre-start-original', { ...dispatch.parametersFor('pre-start-original'), TemplateStage: 'Processed' }), /REQUEST_PARAMETERS/);
  await dispatch.callRow('pre-start-original');
  await assert.rejects(dispatch.callRow('pre-start-original'), /ATTEMPT_LIMIT/);
  assert.throws(() => dispatch.bind({ sourceGroupId: 'sg-1234567890abcdef1', notInScope: 'unrelated' }), /BINDING_SCOPE/);
  assert.throws(() => dispatch.parametersFor('source-specific-group'), /UNBOUND_SELECTOR/);
  dispatch.bind({ sourceGroupId: 'sg-1234567890abcdef1' });
  assert.throws(() => dispatch.bind({ sourceGroupId: 'sg-1234567890abcdef2' }), /BINDING_SCOPE/);
  dispatch.move(window.sourceReadyBy);
  await assert.rejects(dispatch.callRow('source-create'), /SESSION_OR_PHASE_CUTOFF/);
  assert.equal(dispatch.usage().remainingReads, 141);
  assert.equal(dispatch.usage().remainingWrites, 12);
  assert.equal(dispatch.calls.length, 2);

  const forged = structuredClone(scope);
  forged.manifest.directAws.reads[0].service = 'secretsmanager';
  assert.throws(() => dispatcherFixture({ overrides: { scope: forged } }), /REVIEW_BYTES/);
});

test('limits staged source diagnostics, their cadence, and future writes after an unknown effect', async () => {
  const dispatch = dispatcherFixture({ handle(request) {
    if (request.action === 'lookup-events') return { Events: [] };
    if (request.action === 'create-security-group') throw Error('unknown write');
  } });
  await dispatch.callRow('identity');
  dispatch.bind({ sourceConsoleStartUtc: stamp(opened + 1000), sourceConsoleEndUtc: stamp(opened + 2000) });
  dispatch.move(opened + 5_000);
  await assert.rejects(dispatch.callRow('source-cloudshell-audit'), /CLOUDSHELL_AUDIT_SCOPE/);
  await dispatch.callRow('source-cloudshell-audit', { observation: { browserFieldsMissing: true } });
  await assert.rejects(dispatch.callRow('source-cloudshell-audit', { observation: { browserFieldsMissing: true, ingestionDelayPlausible: true } }), /POLL_INTERVAL/);
  dispatch.move(opened + 310_000);
  await assert.rejects(dispatch.callRow('source-cloudshell-audit', { observation: { browserFieldsMissing: true } }), /CLOUDSHELL_AUDIT_TERMINAL/);
  await dispatch.callRow('source-cloudshell-audit', { observation: { browserFieldsMissing: true, ingestionDelayPlausible: true } });
  await assert.rejects(dispatch.callRow('source-create'), /unknown write/);
  assert.equal(dispatch.usage().uncertainWrite, true);
  dispatch.bind({ sourceGroupId: 'sg-1234567890abcdef1' });
  await assert.rejects(dispatch.callRow('source-delete'), /PREVIOUS_WRITE_UNCONFIRMED/);
  await dispatch.callRow('source-name-before-create');
  assert.equal(dispatch.usage().reads, 4);
  assert.equal(dispatch.usage().writes, 1);
});

test('waits past a same-predecessor UPDATE_COMPLETE response and stops polling only at a fresh terminal result', async () => {
  let update = opened - 120_000;
  const dispatch = dispatcherFixture({ handle(request) {
    if (request.action === 'describe-stacks') return { Stacks: [{ StackId: manifest.resources.stackId,
      StackStatus: 'UPDATE_COMPLETE', LastUpdatedTime: stamp(update) }] };
  } });
  await dispatch.callRow('identity');
  dispatch.bind({ forwardChangeSetArn: 'arn:aws:cloudformation:ca-central-1:402010193138:changeSet/t42p-20261130-2037-forward/01234567-0123-0123-0123-0123456789ab' });
  await dispatch.callRow('forward-pre-execute-stack');
  await dispatch.callRow('forward-execute');
  await dispatch.callRow('forward-execute-poll');
  await assert.rejects(dispatch.callRow('forward-execute-poll'), /POLL_INTERVAL/);
  dispatch.move(opened + 60_001);
  update = opened + 1000;
  await dispatch.callRow('forward-execute-poll');
  dispatch.move(opened + 120_002);
  await assert.rejects(dispatch.callRow('forward-execute-poll'), /POLL_TERMINAL/);
  assert.equal(dispatch.usage().byKey['forward-execute-poll'], 2);
});
