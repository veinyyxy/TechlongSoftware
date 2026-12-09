import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isFirstOpenRdsOnlyDrainPeerProof, projectFirstOpenRdsOnlyDrainPeerProof }
  from '../ops/aws-sandbox/first-open-rds-only-drain-peer-proof.mjs';

const prefix = new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.drain-peer-metadata.review', import.meta.url);
const reviewBytes = readFileSync(new URL(prefix.href + '.pending.json'));
const review = JSON.parse(reviewBytes);
const limits = review.conditions.originalCutoffs;
const scope = { scopeSha256: review.linkedScopeSha256, windowKey: review.windowKey, window: {
  retirementSubmitBy: Date.parse(limits.retirementSubmitByUtc), independentStopBy: Date.parse(limits.independentStopByUtc),
} };
const at = '2026-12-01T00:16:00.000-05:00';
const approvalBytes = Buffer.from(JSON.stringify({ schema: 'techlong/t42-rds-only-drain-peer-metadata-approval/v1',
  scopeSha256: 'da70e984ac88ff5a6b980956d83b95e03cbf6566e5bf82980f7af3f7725e835c', linkedScopeSha256: scope.scopeSha256,
  windowKey: scope.windowKey, confirmedInUserChat: true, observedAtLocal: '2026-12-01T00:15:40.000-05:00' }));
const observation = { observedAtLocal: at, dbiResourceId: review.instance.dbiResourceId, endpoint: review.instance.endpoint,
  database: 'techlong_control', login: 'techlongadmin', role: 'techlongadmin', serverVersionNum: 160014, port: 5432,
  ssl: true, inRecovery: false, statsVisible: true, rollback: true, exitCode: 0,
  peerRows: [{ login: 'rdsadmin', database: 'rdsadmin', source: 'local_socket', sessions: 2 }] };
const project = options => projectFirstOpenRdsOnlyDrainPeerProof({ reviewBytes, approvalBytes, scope, phase: 'before',
  observation, now: Date.parse(at) + 1, notBefore: Date.parse('2026-12-01T00:15:45.000-05:00'), ...options });

test('recognizes only the approved internal rows and retains the actual total', () => {
  const result = project();
  assert.equal(result.clientCount, 0);
  assert.equal(result.totalOtherClientSessions, 2);
  assert.equal(result.managedLocalClientSessions, 2);
  assert.equal(isFirstOpenRdsOnlyDrainPeerProof(result, scope, 'before'), true);
  assert.equal(isFirstOpenRdsOnlyDrainPeerProof({ ...result }, scope, 'before'), false);
  assert.equal(isFirstOpenRdsOnlyDrainPeerProof(result, scope, 'after'), false);
});

test('rejects unknown, network, or non-service sessions and a failed terminal exit', () => {
  for (const overrides of [{ login: 'techlongadmin' }, { source: 'other_or_unobserved' }, { database: null }]) {
    assert.throws(() => project({ observation: { ...observation, peerRows: [{ ...observation.peerRows[0], ...overrides }] } }),
      /NON_INTERNAL_CLIENTS/);
  }
  assert.throws(() => project({ observation: { ...observation, exitCode: 1 } }), /CONNECTION/);
  assert.throws(() => project({ now: Date.parse(limits.beforeLocal) }), /AUTHORITY_OR_TIME/);
});
