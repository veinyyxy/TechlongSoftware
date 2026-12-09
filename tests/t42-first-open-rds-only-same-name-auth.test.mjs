import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import {
  createFirstOpenRdsOnlyNextAuth, firstOpenRdsOnlyNextReviewSha256, firstOpenRdsOnlySameNameReviewSha256 as scopeSha256,
  prepareFirstOpenRdsOnlyNextAuth,
} from '../ops/aws-sandbox/first-open-rds-only-next-auth.mjs';

const root = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/', import.meta.url);
const old = 'nov30-rds-private-verification-execution';
const next = 'nov30-rds-private-verification-next-source';
const bytes = path => readFileSync(new URL(path, root));
const read = path => JSON.parse(bytes(path));
const hash = input => createHash('sha256').update(input).digest('hex');
const reviewBytes = bytes('nov30-rds-private-verification-same-name.review.pending.json');
const approvalBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-same-name-field-approval/v1', scopeSha256,
  observedAtLocal: '2026-11-30T15:54:30.000-05:00', confirmedInUserChat: true, attendsUntilIndependentStop: true,
  privatePsqlHandoffByUser: true }));
const preparedAt = Date.parse('2026-11-30T15:57:30.000-05:00');
const openedAt = preparedAt + 30_000;
const historical = () => ({
  openedAt: read(old + '.field.attempt.json').openedAtLocal,
  outerProof: read(old + '.cli-continuity.proof.result.json'),
  renewals: [1, 2, 3, 4].map(index => ({ attempt: read(old + `.field.renewal-${index}.attempt.json`), receipt: read(old + `.field.renewal-${index}.result.json`) })),
  nextSource: {
    fieldAttempt: read(next + '.field.attempt.json'),
    renewalAttempt: read(readdirSync(root).find(name => name.startsWith(next + '.field.auth-native-cli-renewal-') && name.endsWith('.attempt.json'))),
    renewalReceiptBytes: bytes(next + '.field.native-renewal-1.result.json'),
  },
});
const prior = read(next + '.field.native-renewal-1.result.json');
const short = { generation: prior.generation, expiresAt: prior.expiresAt, refreshPresent: true };
const options = history => ({ reviewBytes, approvalBytes, history, readSession: () => short, now: () => preparedAt });

test('same-name authorization binds the exact four-plus-one native evidence chain and only current cache', async () => {
  const history = historical();
  const evidence = await prepareFirstOpenRdsOnlyNextAuth(options(history));
  assert.equal(evidence.scopeSha256, scopeSha256);
  assert.equal(evidence.historicalRenewalsObserved, 5);
  assert.equal(evidence.identityObservedAt, prior.observedAtUtc);
  assert.equal(evidence.outerExpiresAt, history.outerProof.outerExpiryUtc);
  assert.equal(evidence.expiresAt, short.expiresAt);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth({ ...options(history), readSession: () => ({ ...short, generation: hash('different') }) }),
    /HISTORICAL_GENERATION/);
  const alteredOpening = historical();
  alteredOpening.nextSource.fieldAttempt.approvalEvidenceSha256 = hash('different proof');
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth(options(alteredOpening)), /NEXT_SOURCE_PROOF/);
  const alteredBytes = historical();
  alteredBytes.nextSource.renewalReceiptBytes = Buffer.concat([alteredBytes.nextSource.renewalReceiptBytes, Buffer.from(' ')]);
  await assert.rejects(prepareFirstOpenRdsOnlyNextAuth(options(alteredBytes)), /NEXT_SOURCE_PROOF/);
});

test('same-name explicit renewal uses a fresh new allowance and requires local generation and actual STS match', async () => {
  const proof = await prepareFirstOpenRdsOnlyNextAuth(options(historical()));
  const scope = { scopeSha256, approvalSha256: hash(approvalBytes), window: { openedAt, independentStopBy: openedAt + 120 * 60_000 } };
  const checked = [];
  let current = short;
  const guard = createFirstOpenRdsOnlyNextAuth({ scope, proof, now: () => openedAt, readSession: () => current,
    attempt: item => { checked.push(item); return true; },
    callTransport(request) {
      assert.equal(request.service, 'sts');
      assert.equal(request.action, 'get-caller-identity');
      assert.deepEqual(request.parameters, {});
      current = { ...short, generation: hash('first same-name refresh'), expiresAt: openedAt + 15 * 60_000 };
      return prior.identity;
    },
  });
  assert.deepEqual(guard.usage(), { fallbackReads: 0, nativeRefreshReserveUsed: 0, stsReserveUsed: 0, stopped: false });
  assert.throws(() => guard.assertCurrent(), /HEADROOM/);
  const receipt = await guard.renew();
  assert.equal(receipt.ordinal, 1);
  assert.equal(receipt.scopeSha256, scopeSha256);
  assert.equal(receipt.previousGenerationSha256, prior.generation);
  assert.equal(checked.length, 1);
  assert.equal(guard.usage().nativeRefreshReserveUsed, 1);
  assert.deepEqual(guard.assertCurrent(), current);
  assert.throws(() => createFirstOpenRdsOnlyNextAuth({ scope: { ...scope, scopeSha256: firstOpenRdsOnlyNextReviewSha256 }, proof,
    now: () => openedAt, readSession: () => current, attempt: () => true, callTransport: () => prior.identity }), /AUTH_BINDING/);
});
