import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareFirstOpenRdsOnlySourceStage, withdrawFirstOpenRdsOnlySourceStage } from '../ops/aws-sandbox/first-open-rds-only-source-stage.mjs';

const manifest = JSON.parse(readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.review.pending.json', import.meta.url), 'utf8'));
const runUtcMinute = '20261130-1918';
const deadlineMs = Date.parse('2026-11-30T19:30:00Z');
const account = '402010193138';
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const sourceGroupId = 'sg-11112222333344445';
const defaultRuleId = 'sgr-11112222333344445';
const eniId = 'eni-11112222333344445';
const environmentId = 'environment-abcd1234';
const sessionId = 'session-abcd1234';
const groupRow = { GroupId: sourceGroupId, OwnerId: account, VpcId: vpcId, GroupName: 'techlong-t42-rds-verify',
  Description: 'T4.2 one-time private RDS verification source', IpPermissions: [] };
const defaultRow = { GroupId: sourceGroupId, GroupOwnerId: account, SecurityGroupRuleId: defaultRuleId,
  IsEgress: true, IpProtocol: '-1', CidrIpv4: '0.0.0.0/0' };

function syntheticSimulation(key, request) {
  return { EvaluationResults: request.ActionNames.map(EvalActionName => key === 'sim-platform-control-and-retirement' ? {
    EvalActionName, EvalDecision: 'allowed', EvalResourceName: 'arn:aws:cloudformation:${Region}:${Account}:${ResourceType}/${Id}',
    ResourceSpecificResults: request.ResourceArns.map(EvalResourceName => ({ EvalResourceName,
      EvalResourceDecision: EvalResourceName.includes(':stack/') ? 'allowed' : 'implicitDeny' })),
  } : { EvalActionName, EvalDecision: 'allowed', EvalResourceName: '*' }) };
}

function fixture(override = () => undefined) {
  const bindings = {};
  const calls = [];
  let ruleReads = 0;
  return { calls, bindings, inputs: { manifest, runUtcMinute, deadlineMs, bind(name, value) { bindings[name] = value; },
    async call(key, parameters, options) {
      calls.push({ key, parameters, options });
      const extra = override(key, parameters);
      if (extra !== undefined) return extra;
      if (key.startsWith('sim-')) return syntheticSimulation(key, parameters);
      if (key === 'source-create') return { GroupId: sourceGroupId };
      if (key === 'source-specific-group') return { SecurityGroups: [groupRow] };
      if (key === 'source-rules') return { SecurityGroupRules: ruleReads++ === 0 ? [defaultRow] : [] };
      if (key === 'source-revoke-ipv4-default') return { Return: true };
      throw Error('Unexpected offline selector');
    },
  } };
}

test('source preparation simulates platform before writes, binds only known IDs, then proves isolation', async () => {
  const run = fixture();
  const result = await prepareFirstOpenRdsOnlySourceStage(run.inputs);
  assert.deepEqual(run.calls.map(row => row.key), ['sim-platform-control-and-retirement', 'source-create', 'source-specific-group',
    'source-rules', 'sim-ec2-exact-security-group', 'sim-shell-create', 'sim-shell-eni-create', 'source-revoke-ipv4-default', 'source-rules']);
  assert(run.calls.every(row => row.options.deadlineMs === deadlineMs));
  assert.deepEqual(run.bindings, { sourceGroupId, sourceDefaultIpv4RuleId: defaultRuleId });
  assert.deepEqual(run.calls.at(-2).parameters, { GroupId: sourceGroupId, SecurityGroupRuleIds: [defaultRuleId] });
  assert.match(run.calls[0].parameters.ResourceArns[1], new RegExp(`t42p-${runUtcMinute}-forward`));
  assert(run.calls[4].parameters.ResourceArns.some(arn => arn.endsWith(sourceGroupId)));
  assert.equal(result.permissions.length, 4);
  assert(result.permissions.every(row => row.state === 'SIMULATED_ONLY'));
  assert.equal(result.isolatedReadback.egressCount, 0);
});

test('aggregate allowed cannot conceal denied authoritative stack rows or missing context', async () => {
  for (const condition of ['stack-denied', 'missing-context']) {
    const run = fixture((key, parameters) => {
      const result = syntheticSimulation(key, parameters);
      if (condition === 'stack-denied') result.EvaluationResults[0].ResourceSpecificResults[0].EvalResourceDecision = 'implicitDeny';
      else result.EvaluationResults[0].MissingContextValues = ['required-input'];
      return result;
    });
    await assert.rejects(prepareFirstOpenRdsOnlySourceStage(run.inputs), /SIMULATION_DENIED|SIMULATION_OUTCOME/);
    assert.deepEqual(run.calls.map(row => row.key), ['sim-platform-control-and-retirement']);
    assert.deepEqual(run.bindings, {});
  }
});

test('known dispatch facts survive later denial and no source opening or egress revocation is inferred', async () => {
  const run = fixture((key, params) => key === 'sim-shell-create'
    ? { EvaluationResults: params.ActionNames.map(EvalActionName => ({ EvalActionName, EvalDecision: 'explicitDeny' })) } : undefined);
  await assert.rejects(prepareFirstOpenRdsOnlySourceStage(run.inputs), /SIMULATION_DENIED/);
  assert.deepEqual(run.bindings, { sourceGroupId, sourceDefaultIpv4RuleId: defaultRuleId });
  assert.equal(run.calls.at(-1).key, 'sim-shell-create');
  assert(!run.calls.some(row => row.key === 'source-revoke-ipv4-default'));
});

test('source withdrawal binds user-observed current console closure to still-absent exact ENI and group', async () => {
  const run = fixture(key => key === 'source-specific-group' ? { SecurityGroups: [] }
    : key === 'source-delete' ? {} : { NetworkInterfaces: [] });
  const closedSource = { state: 'closed', sourceGroupId, vpcId, subnetId, userConfirmed: true, environmentId, sessionId };
  await assert.rejects(withdrawFirstOpenRdsOnlySourceStage({ ...run.inputs, sourceGroupId, environmentId,
    sessionId: 'session-substitute', eniId, closedSource }), /SOURCE_CLOSURE/);
  assert.equal(run.calls.length, 0);
  const result = await withdrawFirstOpenRdsOnlySourceStage({ ...run.inputs, sourceGroupId, environmentId, sessionId, eniId, closedSource });
  assert.deepEqual(run.calls.map(row => row.key), ['source-eni-release', 'source-delete', 'source-specific-group']);
  assert(run.calls[0].parameters.Filters.some(filter => filter.Name === 'network-interface-id' && filter.Values[0] === eniId));
  assert.deepEqual(run.calls[1].parameters, { GroupId: sourceGroupId });
  assert(result.absent.absent);
});

test('source withdrawal without a session requires confirmed never-started and empty managed-interface inventory', async () => {
  const closedSource = { state: 'never-started', sourceGroupId, vpcId, subnetId, userConfirmed: true };
  const unknown = fixture(() => ({ NetworkInterfaces: [{ NetworkInterfaceId: eniId }] }));
  await assert.rejects(withdrawFirstOpenRdsOnlySourceStage({ ...unknown.inputs, sourceGroupId, closedSource }), /ENI_NOT_ABSENT/);
  assert.deepEqual(unknown.calls.map(row => row.key), ['source-eni-inventory']);
  const never = fixture(key => key === 'source-eni-inventory' ? { NetworkInterfaces: [] }
    : key === 'source-delete' ? { Return: true } : { SecurityGroups: [] });
  const result = await withdrawFirstOpenRdsOnlySourceStage({ ...never.inputs, sourceGroupId, closedSource });
  assert.equal(result.eniId, undefined);
  assert(result.absent.absent);
  assert.deepEqual(never.calls.map(row => row.key), ['source-eni-inventory', 'source-delete', 'source-specific-group']);
});
