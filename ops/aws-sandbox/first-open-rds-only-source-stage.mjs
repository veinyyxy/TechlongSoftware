import { createHash } from 'node:crypto';
import {
  projectFirstOpenRdsOnlySourceEni, projectFirstOpenRdsOnlySourceGroup, projectFirstOpenRdsOnlySourceRules,
  projectFirstOpenRdsOnlySourceWrite,
} from './first-open-rds-only-source.mjs';

const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const sg = value => typeof value === 'string' && /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const eni = value => typeof value === 'string' && /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const consoleId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{5,79}$/.test(value);
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const noMissing = value => value == null || (Array.isArray(value) && value.length === 0);
const dynamicSimulations = ['sim-ec2-exact-security-group', 'sim-shell-create', 'sim-shell-eni-create'];

function need(condition, reason) {
  if (!condition) throw Error(`T42_RDS_ONLY_SOURCE_STAGE_${reason}`);
}

function selector(manifest, key, bindings) {
  const rows = [...(manifest?.directAws?.reads ?? []), ...(manifest?.directAws?.mutations ?? [])].filter(row => row.key === key);
  need(rows.length === 1 && rows[0].parameters && typeof rows[0].parameters === 'object', 'MANIFEST_SELECTOR');
  const substitute = value => {
    if (typeof value === 'string') {
      return value.replace(/@([a-zA-Z0-9]+)/g, (_, name) => {
        const id = bindings[name];
        need(typeof id === 'string' && id && !id.includes('@'), 'UNBOUND_SELECTOR');
        return id;
      });
    }
    if (Array.isArray(value)) return value.map(substitute);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substitute(entry)]));
    }
    return value;
  };
  return substitute(rows[0].parameters);
}

function relevantResourceArns(key, action, resources) {
  if (key === 'sim-platform-control-and-retirement') return resources.filter(arn => arn.includes(':stack/'));
  if (key !== 'sim-ec2-exact-security-group') return resources;
  const [vpc, sourceGroup, targetFixture] = resources;
  if (action === 'ec2:CreateSecurityGroup') return [vpc, sourceGroup];
  if (action.endsWith('Ingress')) return [targetFixture];
  return [sourceGroup];
}

function acceptedSimulation(key, parameters, result) {
  const actions = parameters.ActionNames;
  const resources = parameters.ResourceArns;
  const evaluations = result?.EvaluationResults;
  need(Array.isArray(actions) && actions.length > 0 && Array.isArray(resources) && resources.length > 0 &&
    Array.isArray(evaluations) && evaluations.length > 0 && result.IsTruncated !== true &&
    result.Marker == null && result.NextToken == null && evaluations.every(row =>
      typeof row?.EvalActionName === 'string' && actions.some(action => action.toLowerCase() === row.EvalActionName.toLowerCase()) &&
      noMissing(row.MissingContextValues) && row.OrganizationsDecisionDetail?.AllowedByOrganizations !== false &&
      row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false &&
      (row.ResourceSpecificResults == null || (Array.isArray(row.ResourceSpecificResults) && row.ResourceSpecificResults.every(item =>
        resources.includes(item?.EvalResourceName) && noMissing(item.MissingContextValues) &&
        item.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false)))), 'SIMULATION_OUTCOME');
  for (const action of actions) {
    const rows = evaluations.filter(row => action.toLowerCase() === row.EvalActionName.toLowerCase());
    const specific = rows.flatMap(row => row.ResourceSpecificResults?.length ? row.ResourceSpecificResults
      : resources.includes(row.EvalResourceName) && row.EvalResourceName !== '*'
        ? [{ EvalResourceName: row.EvalResourceName, EvalResourceDecision: row.EvalDecision }] : []);
    const required = relevantResourceArns(key, action, resources);
    need(required.length > 0 && required.every(arn => typeof arn === 'string' && resources.includes(arn)), 'SIMULATION_RESOURCES');
    if (specific.length) {
      need(required.every(arn => {
        const matches = specific.filter(row => row.EvalResourceName === arn);
        return matches.length === 1 && matches[0].EvalResourceDecision === 'allowed';
      }), 'SIMULATION_DENIED');
    } else {
      need(rows.length === 1 && rows[0].EvalDecision === 'allowed' &&
        (rows[0].EvalResourceName == null || rows[0].EvalResourceName === '*' || /^arn:aws:[a-z0-9-]+:\$\{/.test(rows[0].EvalResourceName)),
      'SIMULATION_DENIED');
    }
  }
  return Object.freeze({ key, state: 'SIMULATED_ONLY', requestSha256: sha(parameters), providerReadbackSha256: sha(result) });
}

/** Bind the only temporary group and revoke its only default rule before opening the authorized source. */
export async function prepareFirstOpenRdsOnlySourceStage({ manifest, call, bind, runUtcMinute, deadlineMs } = {}) {
  need(typeof call === 'function' && typeof bind === 'function' && /^\d{8}-\d{4}$/.test(runUtcMinute ?? '') &&
    Number.isSafeInteger(deadlineMs), 'CONTEXT');
  const bindings = { runUtcMinute };
  const request = (key, parameters) => call(key, parameters, { deadlineMs });
  const execute = key => request(key, selector(manifest, key, bindings));
  async function simulate(key) {
    const parameters = selector(manifest, key, bindings);
    return acceptedSimulation(key, parameters, await request(key, parameters));
  }
  const permissions = [await simulate('sim-platform-control-and-retirement')];
  const created = projectFirstOpenRdsOnlySourceWrite({ action: 'create-security-group', result: await execute('source-create') });
  const { groupId: sourceGroupId } = created;
  bindings.sourceGroupId = sourceGroupId;
  bind('sourceGroupId', sourceGroupId);
  const groupReadback = projectFirstOpenRdsOnlySourceGroup({ result: await execute('source-specific-group'), groupId: sourceGroupId, phase: 'present' });
  const ruleReadback = projectFirstOpenRdsOnlySourceRules({ result: await execute('source-rules'), groupId: sourceGroupId, phase: 'created' });
  const { defaultIpv4RuleId: sourceDefaultIpv4RuleId } = ruleReadback;
  bindings.sourceDefaultIpv4RuleId = sourceDefaultIpv4RuleId;
  bind('sourceDefaultIpv4RuleId', sourceDefaultIpv4RuleId);
  for (const key of dynamicSimulations) permissions.push(await simulate(key));
  const revoked = projectFirstOpenRdsOnlySourceWrite({ action: 'revoke-security-group-egress', result: await execute('source-revoke-ipv4-default'),
    groupId: sourceGroupId, ruleId: sourceDefaultIpv4RuleId });
  const isolatedReadback = projectFirstOpenRdsOnlySourceRules({ result: await execute('source-rules'), groupId: sourceGroupId, phase: 'isolated' });
  return Object.freeze({ sourceGroupId, sourceDefaultIpv4RuleId, created, groupReadback, ruleReadback, revoked,
    isolatedReadback, permissions: Object.freeze(permissions) });
}

/** Pre-paid source withdrawal. The caller supplies separately observed closure and durable known IDs. */
export async function withdrawFirstOpenRdsOnlySourceStage({ manifest, call, deadlineMs, sourceGroupId, eniId,
  environmentId, sessionId, closedSource } = {}) {
  need(typeof call === 'function' && Number.isSafeInteger(deadlineMs) && sg(sourceGroupId), 'CONTEXT');
  need(closedSource?.sourceGroupId === sourceGroupId && closedSource.vpcId === vpcId && closedSource.subnetId === subnetId &&
    closedSource.userConfirmed === true, 'SOURCE_CLOSURE');
  const neverStarted = closedSource.state === 'never-started';
  need(neverStarted ? [eniId, environmentId, sessionId, closedSource.environmentId, closedSource.sessionId, closedSource.eniId]
    .every(value => value == null) : closedSource.state === 'closed' && eni(eniId) && consoleId(environmentId) && consoleId(sessionId) &&
    closedSource.environmentId === environmentId && closedSource.sessionId === sessionId &&
    (closedSource.eniId == null || closedSource.eniId === eniId), 'SOURCE_CLOSURE');
  const bindings = { sourceGroupId, sourceManagedEniId: eniId };
  const execute = key => call(key, selector(manifest, key, bindings), { deadlineMs });
  const released = projectFirstOpenRdsOnlySourceEni({ result: await execute(neverStarted ? 'source-eni-inventory' : 'source-eni-release'),
    sourceGroupId, eniId, phase: neverStarted ? 'inventory-empty' : 'absent' });
  const deleted = projectFirstOpenRdsOnlySourceWrite({ action: 'delete-security-group', result: await execute('source-delete'), groupId: sourceGroupId });
  const absent = projectFirstOpenRdsOnlySourceGroup({ result: await execute('source-specific-group'), groupId: sourceGroupId, phase: 'absent' });
  return Object.freeze({ sourceGroupId, ...(eniId && { eniId }), released, deleted, absent });
}
