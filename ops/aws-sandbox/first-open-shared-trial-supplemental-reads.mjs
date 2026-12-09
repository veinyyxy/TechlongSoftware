import { createHash } from 'node:crypto';
import { matchesFirstOpenSharedTrialPhaseWindow } from './first-open-shared-trial-timing.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const operatorUserId = 'AIDAV3GNMXTZEO7SHLC2X';
const platform = `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`;
const dbName = 'techlong-sandbox-control-pg16';
const dbArn = `arn:aws:rds:${region}:${account}:db:${dbName}`;
const vpc = 'vpc-011dab69fff93972b';
const subnet = 'subnet-023b1a81311709ed3';
const cloudShell = 'cloudshell.amazonaws.com';
const albArn = /^arn:aws:elasticloadbalancing:ca-central-1:402010193138:loadbalancer\/app\/techlong-sandbox-shared-v1\/[a-f0-9]{16}$/;
const eventId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const iso = value => new Date(value).toISOString();
const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const object = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const exactId = (value, prefix) => typeof value === 'string' && new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`).test(value);
const shellId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(value);
const filter = (Name, ...Values) => ({ Name, Values });
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

export function hashFirstOpenSharedTrialSupplementalEvidence(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_SUPPLEMENTAL_' + code);
}

function checkedBinding(binding, scope, sessionRequired = true) {
  need(binding?.trialScopeSha256 === scope && binding.account === account && binding.region === region &&
    binding.operatorArn === operatorArn && binding.vpcId === vpc && binding.subnetId === subnet &&
    binding.dbArn === dbArn && /^db-[A-Z0-9]{16,32}$/.test(binding.dbiResourceId ?? '') &&
    exactId(binding.sourceGroupId, 'sg') && exactId(binding.targetGroupId, 'sg') &&
    binding.sourceGroupId !== binding.targetGroupId && exactId(binding.targetIngressRuleId, 'sgr') &&
    exactId(binding.eniId, 'eni') && shellId(binding.environmentId) &&
    (shellId(binding.sessionId) || (!sessionRequired && binding.sessionId === null)), 'SOURCE_BINDING');
  return hashFirstOpenSharedTrialSupplementalEvidence(binding);
}

function checkedStage(stage, tag, scope, earliest, latest) {
  const started = utc(stage?.startedAt);
  const observed = utc(stage?.observedAt);
  need(stage?.state === 'confirmed' && stage.trialScopeSha256 === scope && stage.stackId === platform &&
    stage.stackStatus === 'UPDATE_COMPLETE' && digest(stage.readbackSha256) && digest(stage.templateSha256) &&
    typeof stage.changeSetArn === 'string' && stage.changeSetArn.startsWith(`arn:aws:cloudformation:${region}:${account}:changeSet/t42p-`) &&
    stage.changeSetArn.includes(`-${tag}/`) && started >= earliest && observed >= started && observed <= latest &&
    object(stage.bindings), 'STACK_STAGE');
  return observed;
}

function completePage(response, field) {
  need(object(response) && Array.isArray(response[field]) && response.IsTruncated !== true &&
    ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'].every(key =>
      response[key] === undefined || response[key] === null), 'INCOMPLETE_PAGE');
  return response[field];
}

function result(fields) {
  return Object.freeze({ ...fields, readbackSha256: hashFirstOpenSharedTrialSupplementalEvidence(fields) });
}

function matchIngress(rows, { targetGroupId, sourceGroupId, targetIngressRuleId }) {
  need(rows.every(rule => rule?.GroupId === targetGroupId && rule.GroupOwnerId === account &&
    exactId(rule.SecurityGroupRuleId, 'sgr') && typeof rule.IsEgress === 'boolean') &&
    new Set(rows.map(rule => rule.SecurityGroupRuleId)).size === rows.length, 'RULE_ROW_BINDING');
  const inbound = rows.filter(rule => !rule.IsEgress);
  const [rule] = inbound;
  need(inbound.length === 1 && rule.SecurityGroupRuleId === targetIngressRuleId &&
    rule.ReferencedGroupInfo?.GroupId === sourceGroupId && rule.ReferencedGroupInfo.UserId === account &&
    (rule.ReferencedGroupInfo.VpcId === undefined || rule.ReferencedGroupInfo.VpcId === vpc) &&
    !rule.ReferencedGroupInfo.VpcPeeringConnectionId && rule.IpProtocol === 'tcp' &&
    rule.FromPort === 5432 && rule.ToPort === 5432 && !rule.CidrIpv4 && !rule.CidrIpv6 && !rule.PrefixListId, 'SOLE_INGRESS');
}

function trailEvent(record) {
  let event;
  try { event = JSON.parse(record?.CloudTrailEvent); } catch { /* Incomplete evidence stays rejected. */ }
  need(object(event) && event.eventSource === cloudShell && typeof event.eventName === 'string' &&
    eventId.test(event.eventID ?? '') && Number.isFinite(utc(event.eventTime)) &&
    (record.EventSource === undefined || record.EventSource === event.eventSource) &&
    (record.EventName === undefined || record.EventName === event.eventName) &&
    (record.EventId === undefined || record.EventId === event.eventID) &&
    (record.EventTime === undefined || utc(record.EventTime) === utc(event.eventTime)), 'TRAIL_EVENT_SHAPE');
  return event;
}

function exactExitEvents(rows, binding, started, completed) {
  need(rows.length <= 50, 'TRAIL_PAGE_LIMIT');
  const events = rows.map(trailEvent);
  need(new Set(events.map(event => event.eventID)).size === events.length, 'TRAIL_DUPLICATE_EVENT');
  const matchingExit = (name, resourceKey) => {
    const expected = binding[resourceKey];
    const matches = events.filter(event => event.eventName === name && event.requestParameters?.[resourceKey] === expected);
    need(matches.length === 1, 'TRAIL_EXIT_EVENT_REQUIRED');
    const [event] = matches;
    const eventTime = utc(event.eventTime);
    const params = event.requestParameters;
    need(object(params) && event.awsRegion === region && event.recipientAccountId === account &&
      event.userIdentity?.type === 'IAMUser' && event.userIdentity.accountId === account &&
      event.userIdentity.arn === operatorArn && event.userIdentity.principalId === operatorUserId &&
      (event.readOnly === undefined || event.readOnly === false) && event.errorCode == null && event.errorMessage == null &&
      (params.sessionId === undefined || params.sessionId === binding.sessionId) &&
      (params.environmentId === undefined || params.environmentId === binding.environmentId) &&
      eventTime >= started && eventTime <= completed, 'TRAIL_EXIT_EVENT_BINDING');
    return Object.freeze({ eventName: name, eventId: event.eventID, eventTime: iso(eventTime), resourceId: expected });
  };
  const session = binding.sessionId === null ? null : matchingExit('deleteSession', 'sessionId');
  const environment = matchingExit('deleteEnvironment', 'environmentId');
  need(!session || utc(environment.eventTime) >= utc(session.eventTime), 'TRAIL_EXIT_ORDER');
  return Object.freeze(session ? [session, environment] : [environment]);
}

/** One attempt per C1–C4 selector, with the same trial's aggregate supplemental read limits. */
export function createFirstOpenSharedTrialSupplementalReads({ trialScopeSha256, window, now, read } = {}) {
  need(digest(trialScopeSha256) && typeof now === 'function' && typeof read === 'function' &&
    matchesFirstOpenSharedTrialPhaseWindow(window), 'CONTEXT');
  const scope = trialScopeSha256;
  const attempted = new Set();
  let ec2Count = 0;
  let sourceBranch;
  let activeBindingSha256;

  function once(key, service, action, parameters, deadlineMs, branch, bindingSha256) {
    const started = now();
    need(Number.isSafeInteger(started) && started >= window.freezeAt && started < deadlineMs, 'WINDOW');
    need(!attempted.has(key) && attempted.size < 3 && (service !== 'ec2' || ec2Count < 2), 'READ_CAP');
    need(!branch || !sourceBranch || branch === sourceBranch, 'SOURCE_BRANCH');
    need(!bindingSha256 || !activeBindingSha256 || activeBindingSha256 === bindingSha256, 'SOURCE_REPLACED');
    attempted.add(key);
    if (service === 'ec2') ec2Count++;
    if (branch) sourceBranch = branch;
    if (bindingSha256) activeBindingSha256 = bindingSha256;
    const response = read({ key, service, action, parameters, deadlineMs });
    const observed = now();
    need(Number.isSafeInteger(observed) && observed >= started && observed < deadlineMs, 'WINDOW');
    return { response, observedAt: iso(observed) };
  }

  function readPostDisarmIngress({ disarmed, binding } = {}) {
    const bindingSha256 = checkedBinding(binding, scope);
    checkedStage(disarmed, 'disarm', scope, window.freezeAt, now());
    need(disarmed.bindings.FirstOpenPostgresSecurityGroup?.physicalId === binding.targetGroupId &&
      disarmed.bindings.FirstOpenPostgresDatabase?.physicalId === dbName, 'DISARM_TARGET_BINDING');
    const { response, observedAt } = once('postDisarmIngress', 'ec2', 'describe-security-group-rules',
      { Filters: [filter('group-id', binding.targetGroupId)] }, window.submitBy, 'started', bindingSha256);
    matchIngress(completePage(response, 'SecurityGroupRules'), binding);
    return result({ trialScopeSha256: scope, observedAt, bindingSha256, dbiResourceId: binding.dbiResourceId,
      sourceGroupId: binding.sourceGroupId, targetGroupId: binding.targetGroupId, targetIngressRuleId: binding.targetIngressRuleId,
      afterReadbackSha256: disarmed.readbackSha256, soleIngress: true,
      providerReadbackSha256: hashFirstOpenSharedTrialSupplementalEvidence(response) });
  }

  function readCloudShellExit({ binding, actionStartedAt, afterCleanupAt } = {}) {
    const bindingSha256 = checkedBinding(binding, scope, false);
    const started = utc(actionStartedAt);
    const completed = utc(afterCleanupAt);
    const requested = now();
    need(Number.isSafeInteger(requested) && started >= window.freezeAt && completed >= started && requested >= completed, 'CLEANUP_TIME');
    const start = Math.floor(started / 1000) * 1000;
    const { response, observedAt } = once('cloudShellExit', 'cloudtrail', 'lookup-events', {
      LookupAttributes: [{ AttributeKey: 'EventSource', AttributeValue: cloudShell }],
      StartTime: iso(start), EndTime: iso(requested), MaxResults: 50,
    }, window.submitBy, 'started', bindingSha256);
    const events = exactExitEvents(completePage(response, 'Events'), binding, start, completed);
    return result({ trialScopeSha256: scope, observedAt, bindingSha256, actionStartedAt, afterCleanupAt,
      independent: true, complete: true, events,
      ...(binding.sessionId !== null && { session: Object.freeze({ id: binding.sessionId, state: 'closed' }) }),
      environment: Object.freeze({ id: binding.environmentId, state: 'absent' }),
      providerReadbackSha256: hashFirstOpenSharedTrialSupplementalEvidence(response) });
  }

  function readAlbRelease({ edge, retired, approvedSourceScopeSha256, approvalSha256 } = {}) {
    checkedStage(retired, 'retire', scope, window.freezeAt, now());
    need(edge?.trialScopeSha256 === scope && albArn.test(edge.albArn ?? '') && digest(edge.readbackSha256) &&
      utc(edge.observedAt) >= window.opensAt && utc(edge.observedAt) <= utc(retired.startedAt) &&
      !Object.hasOwn(retired.bindings, 'FirstOpenSharedAlb') && !Object.hasOwn(retired.bindings, 'FirstOpenPostgresDatabase') &&
      digest(approvedSourceScopeSha256) && digest(approvalSha256) && approvalSha256 !== scope &&
      Array.isArray(edge.interfaces) && edge.interfaces.length >= 2 && edge.interfaces.length <= 100,
    'ALB_BINDING');
    const ids = edge.interfaces.map(row => row?.id).sort();
    need(ids.every(id => exactId(id, 'eni')) && new Set(ids).size === ids.length, 'ALB_ENI_IDS');
    const { response, observedAt } = once('albExactEniRelease', 'ec2', 'describe-network-interfaces',
      { Filters: [filter('network-interface-id', ...ids)], IncludeManagedResources: true, MaxResults: 100 }, window.closesAt);
    need(completePage(response, 'NetworkInterfaces').length === 0, 'ALB_ENI_STILL_PRESENT');
    return result({ source: 'approved-independent-eni-id-filter', operation: 'DescribeNetworkInterfaces', trialScopeSha256: scope,
      approvedSourceScopeSha256, approvalSha256, edgeReadbackSha256: edge.readbackSha256, observedAt,
      retiredReadbackSha256: retired.readbackSha256, includeManagedResources: true, complete: true,
      filterIds: Object.freeze(ids), returnedCount: 0, providerReadbackSha256: hashFirstOpenSharedTrialSupplementalEvidence(response) });
  }

  function readNeverStartedInventory({ after } = {}) {
    need(after?.trialScopeSha256 === scope && digest(after.readbackSha256) && after.sourceActionsClosed === true &&
      utc(after.observedAt) >= window.opensAt && utc(after.observedAt) <= now() &&
      [0, 1].includes(after.sourceGroupCreates) && [0, 1].includes(after.targetIngressAuthorizations) &&
      after.targetIngressAuthorizations <= after.sourceGroupCreates &&
      [after.ambiguities, after.environmentCreates, after.sessionsStarted, after.databaseConnections,
        after.adminDatabaseConnections].every(count => count === 0), 'ZERO_ATTEMPT_LEDGER');
    const { response, observedAt } = once('neverStartedEniInventory', 'ec2', 'describe-network-interfaces', {
      Filters: [filter('vpc-id', vpc), filter('subnet-id', subnet), filter('tag-key', 'ManagedByCloudShell')],
      IncludeManagedResources: true, MaxResults: 100,
    }, window.submitBy, 'never-started');
    need(completePage(response, 'NetworkInterfaces').length === 0, 'SOURCE_ENI_STILL_PRESENT');
    return result({ trialScopeSha256: scope, observedAt, afterReadbackSha256: after.readbackSha256,
      managedEni: Object.freeze({ matches: 0 }), independent: true, complete: true,
      providerReadbackSha256: hashFirstOpenSharedTrialSupplementalEvidence(response) });
  }

  return Object.freeze({ readPostDisarmIngress, readCloudShellExit, readAlbRelease, readNeverStartedInventory });
}
