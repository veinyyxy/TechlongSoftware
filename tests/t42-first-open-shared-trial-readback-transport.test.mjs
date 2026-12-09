import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createFirstOpenTrialWithdrawalReader } from '../ops/aws-sandbox/first-open-shared-trial-readback-transport.mjs';

const parent = JSON.parse(readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json', import.meta.url)));
const opensAt = Date.parse('2026-11-29T16:00:00Z');
const window = { opensAt, freezeAt: opensAt + 20 * 60_000, submitBy: opensAt + 50 * 60_000, closesAt: opensAt + 120 * 60_000 };
const albArn = 'arn:aws:elasticloadbalancing:ca-central-1:402010193138:loadbalancer/app/techlong-sandbox-shared-v1/1234567890abcdef';
const vpc = 'vpc-011dab69fff93972b';
const targetGroup = 'sg-11112222333344445';
const namedRds = { DBInstanceIdentifier: 'techlong-sandbox-control-pg16' };
const bindings = { FirstOpenSharedAlb: { physicalId: albArn }, FirstOpenPostgresDatabase: { physicalId: namedRds.DBInstanceIdentifier },
  FirstOpenPostgresSecurityGroup: { physicalId: targetGroup } };
const env = { bindings };

function fixture(callback) {
  const requests = [];
  const state = { forward: 'CONFIRMED', disarm: 'UNPLANNED', retire: 'UNPLANNED' };
  let time = window.freezeAt;
  const read = createFirstOpenTrialWithdrawalReader({ parent, now: () => time, window, status: key => state[key], dispatch(request) {
    requests.push(request);
    return callback?.(request) ?? { observed: true };
  } });
  return { read, state, requests, setTime: value => { time = value; } };
}

test('Cell and export reads use the exact stack, explicit Original, and one slot per reviewed export after freeze', () => {
  const { read, requests, setTime } = fixture();
  setTime(window.freezeAt - 1);
  assert.throws(() => read('cellStack', { StackName: parent.stackBaseline.cell }), /CELL_BEFORE_FREEZE/);
  setTime(window.freezeAt);
  assert.throws(() => read('cellOriginal', { StackName: parent.stackBaseline.platform, TemplateStage: 'Original' }), /EXACT_SELECTOR/);
  assert.throws(() => read('cellOriginal', { StackName: parent.stackBaseline.cell, TemplateStage: 'Processed' }), /EXACT_SELECTOR/);
  assert.equal(requests.length, 0);
  read('cellOriginal', { StackName: parent.stackBaseline.cell, TemplateStage: 'Original' });
  for (const ExportName of parent.otherWindowReads[3].scope) read('exportImports', { ExportName });
  assert.throws(() => read('exportImports', { ExportName: 'a-different-export' }), /EXPORT_SCOPE/);
  assert.throws(() => read('exportImports', { ExportName: parent.otherWindowReads[3].scope[0] }), /SELECTOR_CAP/);
  assert.equal(requests.filter(row => row.action === 'list-imports').length, 17);
  assert(requests.every(row => row.deadlineMs === window.submitBy));
});

test('RDS phase reads have independent original caps and cannot go beyond the confirmed physical resource', () => {
  const { read, requests, state, setTime } = fixture();
  assert.throws(() => read('rdsForward', namedRds, {}), /RDS_BINDING/);
  assert.throws(() => read('rdsForward', { DBInstanceIdentifier: 'other' }, env), /EXACT_SELECTOR/);
  for (let count = 0; count < 4; count++) read('rdsForward', namedRds, env);
  assert.throws(() => read('rdsForward', namedRds, env), /SELECTOR_CAP/);
  for (let count = 0; count < 3; count++) read('rdsBeforeDisarm', namedRds, env);
  assert.throws(() => read('rdsBeforeDisarm', namedRds, env), /SELECTOR_CAP/);
  assert.throws(() => read('rdsAfterDisarm', namedRds, env), /DISARM_NOT_CONFIRMED/);
  state.disarm = 'CONFIRMED';
  for (let count = 0; count < 3; count++) read('rdsAfterDisarm', namedRds, env);
  assert.throws(() => read('rdsAfterDisarm', namedRds, env), /SELECTOR_CAP/);
  assert.throws(() => read('rdsFinal', namedRds, env), /RETIREMENT_NOT_CONFIRMED/);
  state.retire = 'CONFIRMED';
  setTime(window.submitBy + 1);
  read('rdsFinal', namedRds, env);
  assert.throws(() => read('rdsFinal', namedRds, env), /SELECTOR_CAP/);
  assert.equal(requests.length, 11);
  assert.equal(requests.at(-1).deadlineMs, window.closesAt);
});

test('ALB release allows the recorded ARN and description but never widens to a new ENI or metric selector', () => {
  const { read, requests, state, setTime } = fixture();
  read('albForward', { Names: ['techlong-sandbox-shared-v1'] }, env);
  state.retire = 'CONFIRMED';
  setTime(window.submitBy);
  const eniRequest = { Filters: [{ Name: 'vpc-id', Values: [vpc] },
    { Name: 'description', Values: ['ELB app/techlong-sandbox-shared-v1/1234567890abcdef'] }], MaxResults: 100 };
  for (const [key, input] of [
    ['albFinal', { Names: ['techlong-sandbox-shared-v1'] }],
    ['albEniFinal', { NetworkInterfaceIds: ['eni-11112222333344445'] }],
    ['albEniFinal', { ...eniRequest, NextToken: 'unexpected' }],
    ['cloudShellInventory', {}], ['rdsMetric', {}],
  ]) assert.throws(() => read(key, input, env), /EXACT_SELECTOR|UNREVIEWED_SELECTOR/);
  read('albFinal', { LoadBalancerArns: [albArn] }, env);
  for (let count = 0; count < 3; count++) read('albEniFinal', eniRequest, env);
  assert.throws(() => read('albEniFinal', eniRequest, env), /SELECTOR_CAP/);
  assert.equal(requests.length, 5);
});

test('a provider failure consumes the exact selector, and no CloudShell ENI read is possible without a recorded ID', () => {
  const { read, requests } = fixture(request => {
    if (request.point === 'cellStack') throw Error('synthetic provider outcome');
  });
  const stack = { StackName: parent.stackBaseline.cell };
  assert.throws(() => read('cellStack', stack), /synthetic provider outcome/);
  assert.throws(() => read('cellStack', stack), /SELECTOR_CAP/);
  assert.throws(() => read('sourceEni', { IncludeManagedResources: true, NetworkInterfaceIds: [] }, env), /SOURCE_ENI_BINDING/);
  assert.throws(() => read('targetIngress', { Filters: [{ Name: 'group-id', Values: ['sg-99992222333344445'] }] }, env), /EXACT_SELECTOR/);
  read('targetIngress', { Filters: [{ Name: 'group-id', Values: [targetGroup] }] }, env);
  assert.equal(requests.length, 2);
});
