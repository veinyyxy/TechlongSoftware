import { isIPv4 } from 'node:net';

const cloudShellName = 'techlong-t42-rds-verify';
const browserKeys = ['environmentId', 'requestEnvironmentId', 'sessionId', 'createdAtLocal', 'connectedAtLocal'];
const toolKeys = ['toolsAtLocal', 'privateIpv4', 'psqlVersion', 'caSha256', 'sqlSha256'];
const fallbackKeys = ['createStartedAtLocal', 'connectFinishedAtLocal'];
const sourceGroup = /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const id = /^[a-zA-Z0-9][a-zA-Z0-9._-]{5,119}$/;
const time = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?[+-]\d\d:\d\d$/.test(value)
  ? Date.parse(value) : NaN;

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_CONSOLE_REPORT_' + reason);
}

function parse(report) {
  if (typeof report !== 'string' || report.length > 2_048) throw Error('T42_RDS_ONLY_CONSOLE_REPORT_FORMAT');
  try { return JSON.parse(report); }
  catch { throw Error('T42_RDS_ONLY_CONSOLE_REPORT_FORMAT'); }
}

function onlyFields(data, keys) {
  return data && Object.getPrototypeOf(data) === Object.prototype && Object.keys(data).every(key => keys.includes(key));
}

function optionalId(value) {
  return value === undefined || (typeof value === 'string' && id.test(value));
}

/** Convert a small, manually transcribed JSON record into the current source-binding input. */
export function projectFirstOpenRdsOnlyConsoleReport({ report, scope, sourceGroupId, now = Date.now() } = {}) {
  const data = parse(report);
  const { window, manifest } = scope ?? {};
  const { identity, resources, handoff } = manifest ?? {};
  need(onlyFields(data, [...browserKeys, ...toolKeys, ...fallbackKeys]), 'FIELDS');
  need(Number.isSafeInteger(now) && Number.isSafeInteger(window?.openedAt) && Number.isSafeInteger(window.sourceReadyBy) &&
    now >= window.openedAt && now < window.sourceReadyBy && resources?.cloudShellName === cloudShellName &&
    sourceGroup.test(sourceGroupId ?? '') && sourceGroupId !== scope.priorSource?.groupId &&
    sourceGroupId !== scope.additionalPreviousSource?.groupId, 'SCOPE');
  const toolsAt = time(data.toolsAtLocal);
  need(toolsAt >= window.openedAt && toolsAt <= now && isIPv4(data.privateIpv4 ?? '') &&
    typeof data.psqlVersion === 'string' && /^(?:psql \(PostgreSQL\) )?16\.\d{1,2}$/.test(data.psqlVersion) &&
    data.caSha256 === handoff.ca.sha256 && data.sqlSha256 === handoff.sql.sha256, 'TERMINAL');
  const { environmentId, requestEnvironmentId, sessionId } = data;
  need([environmentId, requestEnvironmentId, sessionId].every(optionalId) &&
    (environmentId === undefined || requestEnvironmentId === undefined || environmentId === requestEnvironmentId) &&
    (sessionId === undefined || sessionId !== environmentId && sessionId !== requestEnvironmentId), 'IDS');
  const consoleEvidence = { userConfirmed: true, state: 'active', account: identity.account, region: identity.region,
    principalArn: identity.consolePrincipalArn, name: resources.cloudShellName, vpcId: resources.vpc, subnetId: resources.subnet,
    sourceGroupId, environmentId, sessionId };
  const diagnostics = { environmentId, sessionId, privateIpv4: data.privateIpv4, psqlVersion: data.psqlVersion,
    caSha256: data.caSha256, sqlSha256: data.sqlSha256, observedAt: data.toolsAtLocal };

  if ([environmentId, requestEnvironmentId, sessionId].every(value => value !== undefined)) {
    const createdAt = time(data.createdAtLocal);
    const connectedAt = time(data.connectedAtLocal);
    need(fallbackKeys.every(key => data[key] === undefined) && createdAt >= window.openedAt &&
      connectedAt >= createdAt && toolsAt >= connectedAt, 'BROWSER_TIME');
    const browserEvidence = {
      environment: { operation: 'createEnvironment', environmentId, succeeded: true, observedAt: data.createdAtLocal },
      session: { operation: 'createSession', requestEnvironmentId, sessionId, succeeded: true, observedAt: data.connectedAtLocal },
    };
    return { started: true, consoleEvidence: { ...consoleEvidence, observedAt: data.connectedAtLocal }, diagnostics, browserEvidence };
  }

  const first = time(data.createStartedAtLocal);
  const last = time(data.connectFinishedAtLocal);
  need(data.createdAtLocal === undefined && data.connectedAtLocal === undefined && first >= window.openedAt && last >= first &&
    last - first <= 600_000 && last <= toolsAt, 'CLOUDTRAIL_BRACKET');
  if (consoleEvidence.environmentId === undefined && requestEnvironmentId !== undefined) {
    consoleEvidence.environmentId = requestEnvironmentId;
    diagnostics.environmentId = requestEnvironmentId;
  }
  return { started: true, consoleEvidence: { ...consoleEvidence, observedAt: data.connectFinishedAtLocal }, diagnostics,
    consoleBracket: { startAt: data.createStartedAtLocal, endAt: data.connectFinishedAtLocal } };
}
