import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createFirstOpenRdsOnlyDispatch } from '../ops/aws-sandbox/first-open-rds-only-dispatch.mjs';

const scopeFile = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.review.pending.json', import.meta.url);
const scopeSha256 = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const openedAt = '2026-11-30T14:12:00.000-05:00';
const start = Date.parse(openedAt);
const identity = {
  Account: '402010193138',
  Arn: 'arn:aws:iam::402010193138:user/techlong-sandbox-dev',
  UserId: 'AIDAV3GNMXTZEO7SHLC2X',
};

function fixture(overrides = {}) {
  const reviewBytes = readFileSync(scopeFile);
  const review = JSON.parse(reviewBytes);
  const claims = [];
  const calls = [];
  let time = start;
  let session = { generation: 'first', expiresAt: start + 90 * 60_000 };
  const dispatch = createFirstOpenRdsOnlyDispatch({
    reviewBytes, openedAt,
    approval: {
      scopeSha256, confirmedInUserChat: true, attendsUntilIndependentStop: true,
      privatePsqlHandoffByUser: true, actualSecretVersionRequiresSeparateApproval: true,
    },
    bindings: () => ({}),
    claimAttempt: row => { claims.push(row); return true; },
    gateWrite: () => false,
    readSession: () => session,
    now: () => time,
    send: request => { calls.push(request); return request.service === 'sts' ? identity : {}; },
    ...overrides,
  });
  const parameters = key => [...review.directAws.reads, ...review.directAws.mutations].find(row => row.key === key).parameters;
  return { dispatch, parameters, calls, claims, moveTo: t => { time = t; }, changeSession: s => { session = s; } };
}

test('ties exact keyed selectors to the same authenticated Sandbox generation and counts the existing preflight attempt', { skip: !existsSync(scopeFile) }, async () => {
  const { dispatch, parameters, claims, calls } = fixture({ previousAttempts: ['pre-start-stack'] });
  await assert.rejects(dispatch('pre-start-original', parameters('pre-start-original')), /IDENTITY_REQUIRED/);
  await dispatch('identity', {});
  await assert.rejects(dispatch('pre-start-stack', parameters('pre-start-stack')), /ATTEMPT_LIMIT/);
  await assert.rejects(dispatch('pre-start-original', { ...parameters('pre-start-original'), TemplateStage: 'Processed' }), /REQUEST_PARAMETERS/);
  await assert.rejects(dispatch('get-secret-value', {}), /SELECTOR/);
  await dispatch('pre-start-original', parameters('pre-start-original'));
  assert.equal(claims.length, 2);
  assert.equal(calls.length, 2);
});

test('requires the external source or withdrawal gate and spends an acknowledged cloud mutation only once', { skip: !existsSync(scopeFile) }, async () => {
  const blocked = fixture();
  await blocked.dispatch('identity', {});
  await assert.rejects(blocked.dispatch('source-create', blocked.parameters('source-create')), /WRITE_GATE/);
  assert.equal(blocked.claims.length, 1);
  const allowed = fixture({ gateWrite: ({ key }) => key === 'source-create' });
  await allowed.dispatch('identity', {});
  await allowed.dispatch('source-create', allowed.parameters('source-create'));
  await assert.rejects(allowed.dispatch('source-create', allowed.parameters('source-create')), /ATTEMPT_LIMIT/);
  assert.equal(allowed.calls.length, 2);
});

test('suppresses implicit renewal, checks one changed login generation, and rejects a second change or missed source cutoff', { skip: !existsSync(scopeFile) }, async () => {
  const instance = fixture({ gateWrite: () => true });
  const { dispatch, parameters, calls, moveTo, changeSession } = instance;
  await dispatch('identity', {});
  changeSession({ generation: 'second', expiresAt: start + 90 * 60_000 });
  await assert.rejects(dispatch('pre-start-original', parameters('pre-start-original')), /IDENTITY_REQUIRED/);
  await dispatch('identity', {});
  moveTo(start + 12 * 60_000);
  await assert.rejects(dispatch('source-create', parameters('source-create')), /SESSION_OR_PHASE_CUTOFF/);
  changeSession({ generation: 'third', expiresAt: start + 90 * 60_000 });
  await assert.rejects(dispatch('identity', {}), /IDENTITY_RELOGIN_LIMIT/);
  assert.equal(calls.length, 2);
  const short = fixture();
  short.changeSession({ generation: 'short', expiresAt: start + 6 * 60_000 + 19_999 });
  await assert.rejects(short.dispatch('identity', {}), /SESSION_OR_PHASE_CUTOFF/);
  assert.equal(short.calls.length, 0);
});

test('allows a scoped read after an unknown write and blocks later mutations', { skip: !existsSync(scopeFile) }, async () => {
  const { dispatch, parameters, claims } = fixture({
    bindings: () => ({ sourceGroupId: 'sg-1234567890abcdef0' }),
    gateWrite: () => true,
    send: ({ service, action }) => {
      if (service === 'sts') return identity;
      if (action === 'create-security-group') throw Error('unknown outcome');
      return {};
    },
  });
  await dispatch('identity', {});
  await assert.rejects(dispatch('source-create', parameters('source-create')), /unknown outcome/);
  await dispatch('source-name-before-create', parameters('source-name-before-create'));
  await assert.rejects(dispatch('source-delete', { GroupId: 'sg-1234567890abcdef0' }), /PREVIOUS_WRITE_UNCONFIRMED/);
  assert.equal(claims.length, 3);
});
