import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectFirstOpenRdsOnlyConsoleReport } from '../ops/aws-sandbox/first-open-rds-only-console-report.mjs';

const openedAt = Date.parse('2026-11-30T15:58:43.022-05:00');
const now = Date.parse('2026-11-30T16:07:00.000-05:00');
const sourceGroupId = 'sg-0123456789abcdef1';
const environmentId = '00000000-0000-4000-8000-000000000012';
const sessionId = 'cloudshell-session-example1';
const caSha256 = '1'.repeat(64);
const sqlSha256 = '2'.repeat(64);
const scope = {
  window: { openedAt, sourceReadyBy: openedAt + 22 * 60_000 },
  priorSource: { groupId: 'sg-0123456789abcdef2' },
  additionalPreviousSource: { groupId: 'sg-0123456789abcdef3' },
  manifest: {
    identity: { account: '402010193138', region: 'ca-central-1',
      consolePrincipalArn: 'arn:aws:iam::402010193138:user/techlong-sandbox-dev' },
    resources: { cloudShellName: 'techlong-t42-rds-verify', vpc: 'vpc-011dab69fff93972b', subnet: 'subnet-023b1a81311709ed3' },
    handoff: { ca: { sha256: caSha256 }, sql: { sha256: sqlSha256 } },
  },
};
const tools = { toolsAtLocal: '2026-11-30T16:06:21.4531578-05:00', privateIpv4: '172.31.22.143',
  psqlVersion: 'psql (PostgreSQL) 16.15', caSha256, sqlSha256 };
const browser = { ...tools, environmentId, requestEnvironmentId: environmentId, sessionId,
  createdAtLocal: '2026-11-30T16:01:03.225-05:00', connectedAtLocal: '2026-11-30T16:05:19.278-05:00' };
const lookup = { ...tools, requestEnvironmentId: environmentId, createStartedAtLocal: '2026-11-30T16:00:59.355-05:00',
  connectFinishedAtLocal: '2026-11-30T16:05:25.554-05:00' };
const project = (data, options) => projectFirstOpenRdsOnlyConsoleReport({ report: JSON.stringify(data), scope, sourceGroupId, now, ...options });

test('projects verified browser IDs and terminal output with scope metadata from the current handoff', () => {
  const result = project(browser);
  assert.equal(result.started, true);
  assert.equal(result.consoleEvidence.sourceGroupId, sourceGroupId);
  assert.equal(result.browserEvidence.session.requestEnvironmentId, environmentId);
  assert.equal(result.browserEvidence.session.sessionId, sessionId);
  assert.equal(result.diagnostics.caSha256, caSha256);
  assert.equal(result.consoleBracket, undefined);
});

test('missing IDs can use only a witnessed same-run ten-minute CloudTrail bracket', () => {
  const result = project(lookup);
  assert.equal(result.browserEvidence, undefined);
  assert.equal(result.consoleEvidence.environmentId, environmentId);
  assert.equal(result.consoleEvidence.sessionId, undefined);
  assert.deepEqual(result.consoleBracket, { startAt: lookup.createStartedAtLocal, endAt: lookup.connectFinishedAtLocal });
  assert.throws(() => project({ ...lookup, toolsAtLocal: '2026-11-30T16:16:00.000-05:00',
    connectFinishedAtLocal: '2026-11-30T16:15:30.000-05:00' }, { now: Date.parse('2026-11-30T16:17:00.000-05:00') }),
  /CLOUDTRAIL_BRACKET/);
});

test('rejects extra and embedded credential fields without disclosing submitted contents', () => {
  const mockToken = 'mock-token-that-must-not-appear-in-errors';
  const url = 'wss://ssmmessages.example.test/channel?credential=' + mockToken;
  const cases = [{ ...browser, TokenValue: mockToken }, { ...browser, StreamUrl: url }, { ...browser, sessionId: url }];
  for (const data of cases) {
    assert.throws(() => project(data), error => /^T42_RDS_ONLY_CONSOLE_REPORT_(?:FIELDS|IDS)$/.test(error.message) &&
      !error.message.includes(mockToken));
  }
});

test('rejects contradictions, stale or out-of-order observations, old groups and wrong digests', () => {
  assert.throws(() => project({ ...browser, requestEnvironmentId: 'different-environment' }), /IDS/);
  assert.throws(() => project({ ...browser, connectedAtLocal: '2026-11-30T16:00:00-05:00' }), /BROWSER_TIME/);
  assert.throws(() => project({ ...browser, createdAtLocal: '2026-11-30T20:57:00Z' }), /BROWSER_TIME/);
  assert.throws(() => project(browser, { sourceGroupId: scope.additionalPreviousSource.groupId }), /SCOPE/);
  assert.throws(() => project(browser, { now: scope.window.sourceReadyBy }), /SCOPE/);
  assert.throws(() => project({ ...browser, sqlSha256: caSha256 }), /TERMINAL/);
});
