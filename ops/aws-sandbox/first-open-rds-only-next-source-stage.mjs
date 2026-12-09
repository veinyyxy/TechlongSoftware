import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { prepareFirstOpenRdsOnlySourceStage } from './first-open-rds-only-source-stage.mjs';
import { isFirstOpenRdsOnlySameNameScope } from './first-open-rds-only-same-name-scope.mjs';
import { isFirstOpenRdsOnlyFreshScope } from './first-open-rds-only-fresh-scope.mjs';
import { isFirstOpenRdsOnlyWithdrawalAuthority } from './first-open-rds-only-withdrawal-authority.mjs';
import {
  projectFirstOpenRdsOnlyCloudTrailSourceIds, projectFirstOpenRdsOnlySourceBinding, projectFirstOpenRdsOnlySourceClosure,
} from './first-open-rds-only-source-binding.mjs';
import {
  projectFirstOpenRdsOnlySourceEni, projectFirstOpenRdsOnlySourceGroup, projectFirstOpenRdsOnlySourceWrite,
} from './first-open-rds-only-source.mjs';

const approvedScope = 'b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2';
const nativeReadTimeoutMs = 20_000;
const groupId = id => typeof id === 'string' && /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(id);
const consoleId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{5,79}$/.test(id);
const time = value => Number.isSafeInteger(value) ? value : typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const iso = value => new Date(value).toISOString();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function need(condition, reason) {
  if (!condition) throw Error(`T42_RDS_ONLY_NEXT_SOURCE_${reason}`);
}

function checked(scope, call, allowWithdrawal = false) {
  if (allowWithdrawal && isFirstOpenRdsOnlyWithdrawalAuthority(scope)) {
    need(scope.selectorSha256 === approvedScope && typeof call === 'function' &&
      scope.history.sourcePreparation.sourceGroupId === scope.manifest.resources.sourceGroupId &&
      scope.history.sourceBinding.eniId === scope.manifest.resources.sourceEniId, 'WITHDRAWAL_SOURCE');
    return;
  }
  need((scope?.scopeSha256 === approvedScope || (isFirstOpenRdsOnlySameNameScope(scope) || isFirstOpenRdsOnlyFreshScope(scope)) &&
    scope.selectorSha256 === approvedScope) && typeof call === 'function' &&
    typeof scope.manifest?.resources?.vpc === 'string' && /^\d{8}-\d{4}$/.test(scope.windowKey ?? '') &&
    groupId(scope.priorSource?.groupId) && /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(scope.priorSource?.eniId ?? '') &&
    Number.isSafeInteger(scope.window?.openedAt) &&
    scope.window.sourceReadyBy === scope.window.openedAt + 22 * 60_000 &&
    scope.window.retirementSubmitBy === scope.window.openedAt + 92 * 60_000 &&
    scope.window.independentStopBy === scope.window.openedAt + 120 * 60_000, 'SCOPE');
}

function newGroup(scope, id) {
  if (isFirstOpenRdsOnlyWithdrawalAuthority(scope)) return groupId(id) && id === scope.manifest.resources.sourceGroupId;
  return groupId(id) && id !== scope.priorSource.groupId && id !== scope.additionalPreviousSource?.groupId &&
    (scope.retiredSources ?? []).every(previous => id !== previous.groupId);
}

function newEni(scope, id) {
  if (isFirstOpenRdsOnlyWithdrawalAuthority(scope)) return id === scope.manifest.resources.sourceEniId;
  return id !== scope.priorSource.eniId && id !== scope.additionalPreviousSource?.eniId &&
    (scope.retiredSources ?? []).every(previous => id !== previous.eniId);
}

function selector(scope, key, bindings) {
  const selectors = (scope.selectorManifest ?? scope.manifest).directAws;
  const rows = [...selectors.reads, ...selectors.mutations].filter(row => row.key === key);
  need(rows.length === 1, 'SELECTOR');
  const resolve = value => {
    if (typeof value === 'string') return value.replace(/@([A-Za-z0-9]+)/g, (_, key) => {
      const item = bindings[key];
      need(typeof item === 'string' && item !== '' && !item.includes('@'), 'UNBOUND_SELECTOR');
      return item;
    });
    if (Array.isArray(value)) return value.map(resolve);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolve(entry)]));
    return value;
  };
  return resolve(rows[0].parameters);
}

function complete(result, key, category) {
  need(result && Array.isArray(result[key]) && result.IsTruncated !== true &&
    [result.NextToken, result.nextToken, result.Marker, result.NextMarker, result.ContinuationToken,
      result.NextContinuationToken].every(cursor => cursor == null), category);
  return result[key];
}

function sourceContext(scope, sourcePreparation, evidence, { allowOwnedPartial = false } = {}) {
  const manifest = scope.selectorManifest ?? scope.manifest;
  const id = sourcePreparation?.sourceGroupId;
  need(newGroup(scope, id) && evidence?.userConfirmed === true &&
    evidence.sourceGroupId === id && evidence.vpcId === manifest.resources.vpc && evidence.subnetId === manifest.resources.subnet &&
    evidence.name === manifest.resources.cloudShellName && evidence.account === manifest.identity.account && evidence.region === manifest.identity.region &&
    evidence.principalArn === manifest.identity.consolePrincipalArn, 'CONSOLE_SCOPE');
  const { readbackSha256, ...isolation } = sourcePreparation.isolatedReadback ?? {};
  const isIsolated = isolation.phase === 'isolated' && isolation.groupId === id && isolation.ingressCount === 0 && isolation.egressCount === 0 &&
    readbackSha256 === hash(isolation);
  if (!isIsolated && allowOwnedPartial && evidence.state === 'never-started') {
    const { readbackSha256: partialHash, ...partial } = sourcePreparation;
    const { readbackSha256: createdHash, ...created } = partial.created ?? {};
    const { readbackSha256: groupHash, ...group } = partial.groupReadback ?? {};
    need(partialHash === hash(partial) && partial.state === 'NEXT_SOURCE_GROUP_CREATED_AND_OWNED' && partial.scopeSha256 === scope.scopeSha256 &&
      partial.windowKey === scope.windowKey && createdHash === hash(created) && created.action === 'create-security-group' &&
      created.state === 'acknowledged' && created.groupId === id && groupHash === hash(group) && group.phase === 'present' &&
      group.groupId === id && group.vpcId === manifest.resources.vpc && group.account === manifest.identity.account &&
      group.groupName === manifest.resources.cloudShellName && group.ingressCount === 0, 'PARTIAL_SOURCE_OWNERSHIP');
  } else {
    need(isIsolated, 'SOURCE_ISOLATION');
  }
  return id;
}

function privateSourceIp(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b, c, d] = ip.split('.').map(Number);
  return a === 172 && b === 31 && c >= 16 && c <= 31 && (c !== 16 || d >= 4) && (c !== 31 || d < 255);
}

async function waitUntil(at, cutoff, wait, now) {
  if (at >= cutoff) return false;
  let before = now();
  while (before < at) {
    await wait(Math.min(60_000, at - before));
    const after = now();
    need(after > before && after < cutoff, 'WAIT_CLOCK');
    before = after;
  }
  return now() < cutoff;
}

async function readAt({ scope, call, bindings, now }, key, deadlineMs, observation) {
  need(now() >= scope.window.openedAt && now() < deadlineMs, 'DEADLINE');
  const result = await call(key, selector(scope, key, bindings), { deadlineMs, ...(observation && { observation }) });
  need(now() < deadlineMs, 'DEADLINE');
  return result;
}

export async function prepareFirstOpenRdsOnlyNextSourceStage({ scope, call, bind, onPartial } = {}) {
  checked(scope, call);
  need(onPartial == null || typeof onPartial === 'function', 'PARTIAL_CALLBACK');
  let created;
  const observe = async (key, parameters, options) => {
    const result = await call(key, parameters, options);
    if (key === 'source-create') {
      created = projectFirstOpenRdsOnlySourceWrite({ action: 'create-security-group', result });
      need(newGroup(scope, created.groupId), 'PRIOR_GROUP');
    }
    if (onPartial && key === 'source-specific-group') {
      need(created, 'PARTIAL_SOURCE_ACK');
      const groupReadback = projectFirstOpenRdsOnlySourceGroup({ result, groupId: created.groupId, phase: 'present' });
      const partial = { state: 'NEXT_SOURCE_GROUP_CREATED_AND_OWNED', scopeSha256: scope.scopeSha256, windowKey: scope.windowKey,
        sourceGroupId: created.groupId, created, groupReadback };
      await onPartial(Object.freeze({ ...partial, readbackSha256: hash(partial) }));
    }
    return result;
  };
  return prepareFirstOpenRdsOnlySourceStage({ manifest: scope.manifest, call: observe, bind,
    runUtcMinute: scope.windowKey, deadlineMs: scope.window.sourceReadyBy });
}

function trailAwaitingEvents(result, manifest, consoleEvidence, after, before) {
  const rows = complete(result, 'Events', 'TRAIL_PAGE');
  if (rows.length > 50) return false;
  const events = [];
  const seen = new Set();
  for (const row of rows) {
    let event;
    try { event = JSON.parse(row?.CloudTrailEvent); } catch { return false; }
    if (event?.eventSource !== 'cloudshell.amazonaws.com' || !Number.isFinite(time(event.eventTime)) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event.eventID ?? '') ||
      (row.EventName != null && row.EventName !== event.eventName) || (row.EventId != null && row.EventId !== event.eventID) ||
      (row.EventSource != null && row.EventSource !== event.eventSource) ||
      (row.EventTime != null && time(row.EventTime) !== time(event.eventTime)) || seen.has(event.eventID)) return false;
    seen.add(event.eventID);
    if (!['createEnvironment', 'createSession'].includes(event.eventName) || event.userIdentity?.arn !== manifest.identity.principalArn ||
      time(event.eventTime) < after || time(event.eventTime) > before) continue;
    if (event.errorCode != null || event.errorMessage != null || (event.readOnly != null && event.readOnly !== false) ||
      event.awsRegion !== manifest.identity.region || event.userIdentity.type !== 'IAMUser' ||
      event.recipientAccountId !== manifest.identity.account || event.userIdentity.accountId !== manifest.identity.account ||
      event.userIdentity.principalId !== manifest.identity.principalUserId) return false;
    events.push(event);
  }
  if (events.length === 0) return true;
  if (events.length !== 1) return false;
  const [event] = events;
  const anchor = consoleEvidence.environmentId;
  const parameters = event.requestParameters;
  const prefix = `arn:aws:cloudshell:${manifest.identity.region}:${manifest.identity.account}:environment/`;
  const resourceIds = (Array.isArray(event.resources) ? event.resources : []).map(row => row?.ARN)
    .filter(value => typeof value === 'string' && value.includes(':cloudshell:')).map(value =>
      value.startsWith(prefix) ? value.slice(prefix.length) : null);
  const ids = [event.requestParameters?.environmentId, event.responseElements?.environmentId,
    ...resourceIds].filter(value => value !== undefined);
  const [seenEnvironmentId] = ids;
  if (!consoleId(seenEnvironmentId) || !ids.every(value => value === seenEnvironmentId) ||
      (anchor != null && anchor !== seenEnvironmentId)) return false;
  if (event.eventName === 'createSession') {
    const session = event.responseElements?.sessionId;
    return consoleId(anchor) && consoleId(session) && (consoleEvidence.sessionId == null || consoleEvidence.sessionId === session);
  }
  if (parameters != null && (typeof parameters !== 'object' || Array.isArray(parameters))) return false;
  const names = [parameters?.name, parameters?.environmentName].filter(value => value != null);
  const groups = parameters?.securityGroupIds;
  return (anchor != null || (names.length > 0 && parameters?.vpcId != null && parameters?.subnetId != null && groups != null)) &&
    names.every(value => value === consoleEvidence.name) && (parameters?.vpcId == null || parameters.vpcId === consoleEvidence.vpcId) &&
    (parameters?.subnetId == null || parameters.subnetId === consoleEvidence.subnetId) &&
    (groups == null || (Array.isArray(groups) && groups.length === 1 && groups[0] === consoleEvidence.sourceGroupId));
}

async function chooseConsoleIds(ctx, consoleEvidence, bracket, wait) {
  const { scope, bind, now } = ctx;
  const start = time(bracket?.startAt);
  const end = time(bracket?.endAt);
  const cutoff = scope.window.sourceReadyBy;
  need(start >= scope.window.openedAt && end >= start && end - start <= 600_000 && end <= time(consoleEvidence.observedAt) &&
    time(consoleEvidence.observedAt) <= now() && now() < cutoff, 'TRAIL_BRACKET');
  const values = { sourceConsoleStartUtc: iso(start), sourceConsoleEndUtc: iso(end) };
  for (const [key, value] of Object.entries(values)) { ctx.bindings[key] = value; bind(key, value); }
  const knownEnvironmentId = consoleEvidence.environmentId ?? undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await readAt(ctx, 'source-cloudshell-audit', cutoff,
      { browserFieldsMissing: true, ...(attempt === 1 && { ingestionDelayPlausible: true }) });
    const seenAt = now();
    complete(result, 'Events', 'TRAIL_PAGE');
    try {
      const ids = projectFirstOpenRdsOnlyCloudTrailSourceIds({ result, sourceGroupId: consoleEvidence.sourceGroupId, knownEnvironmentId,
        openedAt: start, sourceReadyBy: cutoff, observedAt: seenAt });
      need(time(ids.createdAt) >= Math.floor(start / 1000) * 1000 && time(ids.connectedAt) <= end &&
        (consoleEvidence.sessionId == null || consoleEvidence.sessionId === ids.sessionId), 'TRAIL_ID_CONFLICT');
      return { ids, result };
    } catch (error) {
      const pending = error.message === 'T42_RDS_ONLY_SOURCE_BINDING_TRAIL_ID_CHAIN' &&
        trailAwaitingEvents(result, scope.manifest, consoleEvidence, Math.floor(start / 1000) * 1000, end);
      if (attempt !== 0 || !pending || seenAt - end > 300_000 || !await waitUntil(seenAt + 300_000, cutoff, wait, now)) throw error;
    }
  }
}

/** Collect one manual active console chain and a complete EC2 observation before any paid write. */
export async function collectFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation, call, bind, consoleEvidence,
  diagnostics, browserEvidence, consoleBracket, wait, now = Date.now } = {}) {
  checked(scope, call);
  const id = sourceContext(scope, sourcePreparation, consoleEvidence);
  need([bind, wait, now].every(fn => typeof fn === 'function') && consoleEvidence.state === 'active' &&
    time(consoleEvidence.observedAt) >= scope.window.openedAt && time(diagnostics?.observedAt) >= time(consoleEvidence.observedAt) &&
    time(diagnostics.observedAt) <= now() && now() < scope.window.sourceReadyBy && privateSourceIp(diagnostics.privateIpv4) &&
    diagnostics.caSha256 === scope.manifest.handoff.ca.sha256 && diagnostics.sqlSha256 === scope.manifest.handoff.sql.sha256 &&
    /^(?:psql \(PostgreSQL\) )?16\.\d{1,2}$/.test(diagnostics.psqlVersion ?? ''), 'DIAGNOSTICS');
  const ctx = { scope, call, bind, now, bindings: { sourceGroupId: id, sourcePrivateIpv4: diagnostics.privateIpv4 } };
  let trail;
  if (browserEvidence == null) trail = await chooseConsoleIds(ctx, consoleEvidence, consoleBracket, wait);
  const environmentId = trail?.ids.environmentId ?? consoleEvidence.environmentId;
  const sessionId = trail?.ids.sessionId ?? consoleEvidence.sessionId;
  need(consoleId(environmentId) && consoleId(sessionId) &&
    (diagnostics.environmentId == null || diagnostics.environmentId === environmentId) &&
    (diagnostics.sessionId == null || diagnostics.sessionId === sessionId), 'DIAGNOSTIC_ID_CONFLICT');
  if (browserEvidence != null) {
    const { environment, session } = browserEvidence;
    need(environment?.operation === 'createEnvironment' && environment.succeeded === true && environment.environmentId === environmentId &&
      session?.operation === 'createSession' && session.succeeded === true && session.requestEnvironmentId === environmentId &&
      session.sessionId === sessionId && time(environment.observedAt) >= scope.window.openedAt &&
      time(session.observedAt) >= time(environment.observedAt) && time(session.observedAt) <= time(consoleEvidence.observedAt), 'BROWSER_CHAIN');
  }
  bind('sourcePrivateIpv4', diagnostics.privateIpv4);
  const cutoff = scope.window.sourceReadyBy;
  let eniResult = await readAt(ctx, 'source-eni-bound', cutoff);
  if (complete(eniResult, 'NetworkInterfaces', 'ENI_PAGE').length === 0) {
    need(await waitUntil(now() + 30_000, cutoff, wait, now), 'ENI_PENDING');
    eniResult = await readAt(ctx, 'source-eni-bound', cutoff);
    complete(eniResult, 'NetworkInterfaces', 'ENI_PAGE');
  }
  const sourceEvidence = { sourceGroupId: id, eniResult,
    consoleEvidence: { ...consoleEvidence, environmentId, sessionId },
    diagnostics: { ...diagnostics, environmentId, sessionId }, browserEvidence, cloudTrailResult: trail?.result, observedAt: iso(now()) };
  const binding = projectFirstOpenRdsOnlySourceBinding({ ...sourceEvidence, openedAt: scope.window.openedAt, sourceReadyBy: cutoff });
  need(newEni(scope, binding.eniId), 'PRIOR_ENI');
  bind('sourceManagedEniId', binding.eniId);
  return Object.freeze({ binding, sourceEvidence });
}

function releaseAttached(row, binding) {
  return row?.NetworkInterfaceId === binding.eniId && row.VpcId === binding.vpcId && row.SubnetId === binding.subnetId &&
    row.OwnerId === binding.account && row.PrivateIpAddress === binding.privateIpv4 && Array.isArray(row.Groups) &&
    row.Groups.length === 1 && row.Groups[0]?.GroupId === binding.sourceGroupId && row.Status === 'in-use' &&
    ['attaching', 'attached', 'detaching'].includes(row.Attachment?.Status);
}

async function readBoundRelease(ctx, binding, cutoff, wait) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    let result;
    try { result = await readAt(ctx, 'source-eni-release', cutoff); } catch (error) {
      if (error?.message === 'T42_PROFILE_CLI_PROVIDER_ERROR' && error.awsErrorCode === 'InvalidNetworkInterfaceID.NotFound' &&
          ctx.now() < cutoff) return Object.freeze({ absent: true, eniId: binding.eniId, providerCode: error.awsErrorCode, attempts: attempt });
      throw error;
    }
    const rows = complete(result, 'NetworkInterfaces', 'RELEASE_PAGE');
    if (rows.length === 0) return Object.freeze({ ...projectFirstOpenRdsOnlySourceEni({ result, sourceGroupId: binding.sourceGroupId,
      eniId: binding.eniId, phase: 'absent' }), attempts: attempt });
    need(rows.length === 1 && releaseAttached(rows[0], binding), 'ENI_RELEASE_UNCONFIRMED');
    need(attempt < 5 && await waitUntil(ctx.now() + 420_000, cutoff, wait, ctx.now), 'ENI_RELEASE_PENDING');
  }
}

/** Withdraw only an independently closed source or a positively confirmed named source with no bound ENI. */
export async function withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation, call, binding, consoleEvidence,
  confirmedNamedClosure, wait, now = Date.now } = {}) {
  checked(scope, call, true);
  const withdrawal = isFirstOpenRdsOnlyWithdrawalAuthority(scope);
  if (withdrawal) need(binding === scope.history.sourceBinding && sourcePreparation === scope.history.sourcePreparation &&
    confirmedNamedClosure === undefined, 'WITHDRAWAL_SOURCE');
  const id = sourceContext(scope, sourcePreparation, binding ? consoleEvidence : confirmedNamedClosure,
    { allowOwnedPartial: binding == null });
  need(typeof wait === 'function' && typeof now === 'function' && (binding != null) !== (confirmedNamedClosure != null), 'CLOSURE_CONTEXT');
  const writeCutoff = scope.window.retirementSubmitBy;
  const releaseCutoff = writeCutoff - 2 * nativeReadTimeoutMs;
  const ctx = { scope, call, now, bindings: { sourceGroupId: id, ...(binding && { sourceManagedEniId: binding.eniId }) } };
  let closure, released;
  if (binding) {
    need(binding.sourceGroupId === id && newEni(scope, binding.eniId), 'CLOSURE_BINDING');
    closure = projectFirstOpenRdsOnlySourceClosure({ binding, consoleEvidence,
      deadline: withdrawal ? scope.window.sourceCloseBy : releaseCutoff, observedAt: now() });
    released = await readBoundRelease(ctx, binding, releaseCutoff, wait);
  } else {
    const attested = time(confirmedNamedClosure.observedAt);
    need(['never-started', 'closed-no-ids'].includes(confirmedNamedClosure.state) && confirmedNamedClosure.environmentAbsent === true &&
      (confirmedNamedClosure.state === 'never-started' || confirmedNamedClosure.sessionClosed === true) &&
      [confirmedNamedClosure.eniId, confirmedNamedClosure.environmentId, confirmedNamedClosure.sessionId].every(value => value == null) &&
      attested >= scope.window.openedAt && attested <= now(), 'NAMED_CLOSURE');
    closure = Object.freeze({ state: confirmedNamedClosure.state, sourceGroupId: id, observedAt: iso(attested) });
    released = projectFirstOpenRdsOnlySourceEni({ result: await readAt(ctx, 'source-eni-inventory', releaseCutoff),
      sourceGroupId: id, phase: 'inventory-empty' });
  }
  const dependencies = await readAt(ctx, 'source-vpc-group-dependencies', writeCutoff - nativeReadTimeoutMs);
  need(complete(dependencies, 'NetworkInterfaces', 'GROUP_DEPENDENCY_PAGE').length === 0, 'GROUP_DEPENDENCIES_REMAIN');
  const deleted = projectFirstOpenRdsOnlySourceWrite({ action: 'delete-security-group',
    result: await readAt(ctx, 'source-delete', writeCutoff), groupId: id });
  let absent;
  try {
    absent = projectFirstOpenRdsOnlySourceGroup({ result: await readAt(ctx, 'source-specific-group', scope.window.independentStopBy),
      groupId: id, phase: 'absent' });
  } catch (error) {
    if (error?.message !== 'T42_PROFILE_CLI_PROVIDER_ERROR' || error.awsErrorCode !== 'InvalidGroup.NotFound' ||
        now() >= scope.window.independentStopBy) throw error;
    absent = { phase: 'absent', groupId: id, absent: true, providerCode: error.awsErrorCode };
  }
  const result = { state: 'NEXT_SOURCE_WITHDRAWAL_INDEPENDENTLY_CONFIRMED', scopeSha256: scope.scopeSha256, closure,
    released, dependencyReadbackSha256: hash(dependencies), deleted, absent, observedAt: iso(now()) };
  return Object.freeze({ ...result, readbackSha256: hash(result) });
}
