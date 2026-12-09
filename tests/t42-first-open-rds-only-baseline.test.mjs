import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { buildFirstOpenRdsOnlyExpectedBaseline } from '../ops/aws-sandbox/first-open-rds-only-baseline.mjs';
import { buildFirstOpenTrialRdsVerificationChangeSetRequests } from '../ops/aws-sandbox/first-open-shared-trial-changeset.mjs';

const checkout = new URL('../', import.meta.url);
const template = new URL('outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.forward.template.json',
  checkout);
const historical = new URL('.local-secrets/d2-6-step4-finish-c96a34b0521ff7b3/independent/response-010.json', checkout);
const tested = (name, run) => test(name, { skip: !existsSync(historical) && 'Pinned local observations absent' }, run);

tested('projects an expected baseline from verified historical metadata and newer seven-resource receipts', () => {
  const { snapshot, receipt } = buildFirstOpenRdsOnlyExpectedBaseline();
  assert.equal(receipt.state, 'EXPECTED_BASELINE_FROM_PINNED_EVIDENCE');
  assert.equal(receipt.freshProviderObservation, false);
  assert.equal(receipt.requiresIndependentForwardPreExecuteStack, true);
  assert.equal(receipt.logicalResources, 7);
  assert.equal(receipt.bindingsSha256, '98919ed9f6d38f007096d3e35ce9f2d5e317b52c8318ae8664305d0c91b53356');
  assert.equal(snapshot.lastUpdatedAt, '2026-11-30T18:29:09.183Z');
  assert.equal(receipt.lastUpdatedAt, snapshot.lastUpdatedAt);
  assert.equal(receipt.evidenceSha256.historicalResponse, 'a48bc9f466e5e6ad6575a87e664090dd452f5c9cac4703b9051f0fe9fc8a93ee');
  assert.equal(Object.keys(receipt.evidenceSha256).length, 9);
  assert.doesNotMatch(JSON.stringify(receipt), /Parameters|ParameterValue|ControllerLease|ReviewNonce|StackResourceSummaries/);
  const stage = buildFirstOpenTrialRdsVerificationChangeSetRequests({
    phase: 'forward', windowKey: '20261130-1910', templateBytes: readFileSync(template), baseline: snapshot,
  });
  assert.equal(Object.keys(stage.expectedResourceChanges).length, 9);
  assert.deepEqual(stage.create.Tags, snapshot.stackTags);
});

tested('refuses any changed historical response or current stack evidence before constructing a planning snapshot', () => {
  for (const [suffix, code] of [['/response-010.json', 'HISTORICALRESPONSE'], ['/nov30-rds-private-verification-readiness.result.json', 'READINESS']]) {
    assert.throws(() => buildFirstOpenRdsOnlyExpectedBaseline({ read: path => {
      const bytes = readFileSync(path);
      return path.pathname.endsWith(suffix) ? Buffer.concat([bytes, Buffer.from('\n')]) : bytes;
    } }), new RegExp('T42_RDS_ONLY_BASELINE_EVIDENCE_DIGEST_' + code));
  }
});
