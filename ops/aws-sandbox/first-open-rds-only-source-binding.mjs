import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';

const account = '402010193138';
const region = 'ca-central-1';
const principalArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const principalUserId = 'AIDAV3GNMXTZEO7SHLC2X';
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const name = 'techlong-t42-rds-verify';
const caSha256 = '7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f';
const sqlSha256 = '13c02a485b1503fc3f99db9a34aa631dcc13b21c89b7e87bdbdcdccdd2fd2398';
const source = 'cloudshell.amazonaws.com';
const environmentArnPrefix = `arn:aws:cloudshell:${region}:${account}:environment/`;
const sg = value => typeof value === 'string' && /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const eni = value => typeof value === 'string' && /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const consoleId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{5,79}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const eventId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const time = value => Number.isSafeInteger(value) ? value
  : typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const iso = value => new Date(value).toISOString();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const object = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const emptyIfPresent = value => value === undefined || (Array.isArray(value) && value.length === 0);

function need(condition, reason) {
  if (!condition) throw Error(`T42_RDS_ONLY_SOURCE_BINDING_${reason}`);
}

function fields(value, allowed) {
  return object(value) && Object.keys(value).every(key => allowed.includes(key));
}

function receipt(fields) {
  return Object.freeze({ ...fields, readbackSha256: hash(fields) });
}

function inSourceSubnet(ip) {
  if (!isIPv4(ip)) return false;
  const [first, second, third, fourth] = ip.split('.').map(Number);
  return first === 172 && second === 31 && third >= 16 && third <= 31 &&
    (third !== 16 || fourth >= 4) && (third !== 31 || fourth < 255);
}

function consoleContext(evidence, sourceGroupId) {
  return evidence?.userConfirmed === true && evidence.account === account && evidence.region === region &&
    evidence.principalArn === principalArn && evidence.name === name && evidence.vpcId === vpcId && evidence.subnetId === subnetId &&
    evidence.sourceGroupId === sourceGroupId && consoleId(evidence.environmentId) && consoleId(evidence.sessionId);
}

function browserChain(value, evidence, after, before) {
  const { environment, session } = value ?? {};
  const createdAt = time(environment?.observedAt);
  const connectedAt = time(session?.observedAt);
  need(fields(value, ['environment', 'session']) &&
    fields(environment, ['operation', 'environmentId', 'succeeded', 'observedAt']) &&
    fields(session, ['operation', 'requestEnvironmentId', 'sessionId', 'succeeded', 'observedAt']) &&
    environment.operation === 'createEnvironment' && environment.succeeded === true &&
    environment.environmentId === evidence.environmentId && session.operation === 'createSession' && session.succeeded === true &&
    session.requestEnvironmentId === environment.environmentId && session.sessionId === evidence.sessionId &&
    createdAt >= after && connectedAt >= createdAt && connectedAt <= before, 'BROWSER_ID_CHAIN');
  // These are allowlisted user observations of the CloudShell API. SSM WebSocket IDs are not CloudShell response IDs.
  return { kind: 'user-observed-cloudshell-requests', createdAt, connectedAt };
}

function cloudTrailEvent(row) {
  let event;
  try { event = JSON.parse(row?.CloudTrailEvent); } catch { /* Unreadable provider results stay unconfirmed. */ }
  need(object(event) && event.eventSource === source && eventId(event.eventID) &&
    typeof event.eventName === 'string' && Number.isFinite(time(event.eventTime)) &&
    (row.EventSource == null || row.EventSource === event.eventSource) && (row.EventName == null || row.EventName === event.eventName) &&
    (row.EventId == null || row.EventId === event.eventID) && (row.EventTime == null || time(row.EventTime) === time(event.eventTime)),
  'TRAIL_EVENT_SHAPE');
  return event;
}

function explicitEnvironmentId(event) {
  const arns = (Array.isArray(event.resources) ? event.resources : []).map(item => item?.ARN).filter(arn =>
    typeof arn === 'string' && /^arn:aws:cloudshell:[^:]+:[^:]+:environment\//.test(arn));
  if (arns.some(arn => !arn.startsWith(environmentArnPrefix))) return null;
  const values = [event.requestParameters?.environmentId, event.responseElements?.environmentId,
    ...arns.map(arn => arn.slice(environmentArnPrefix.length))].filter(value => value != null);
  const [first] = values;
  return consoleId(first) && values.every(value => value === first) ? first : null;
}

function trailSuccess(event) {
  return event.errorCode == null && event.errorMessage == null && (event.readOnly == null || event.readOnly === false);
}

function scopedCloudTrailEvents(result, after, before) {
  need(object(result) && Array.isArray(result.Events) && result.Events.length <= 50 && result.NextToken == null &&
    result.Marker == null && result.IsTruncated !== true, 'TRAIL_PAGE');
  const events = result.Events.map(cloudTrailEvent);
  need(new Set(events.map(event => event.eventID)).size === events.length, 'TRAIL_DUPLICATE');
  const bracketStart = Math.floor(after / 1000) * 1000;
  const sameOperator = events.filter(event => event.awsRegion === region && event.recipientAccountId === account &&
    event.userIdentity?.type === 'IAMUser' && event.userIdentity.arn === principalArn && event.userIdentity.accountId === account &&
    event.userIdentity.principalId === principalUserId && time(event.eventTime) >= bracketStart && time(event.eventTime) <= before);
  const created = sameOperator.filter(event => event.eventName === 'createEnvironment');
  const connected = sameOperator.filter(event => event.eventName === 'createSession');
  need(created.length === 1 && connected.length === 1 && trailSuccess(created[0]) && trailSuccess(connected[0]), 'TRAIL_ID_CHAIN');
  return { created: created[0], connected: connected[0] };
}

function agreesWithCreationScope(event, sourceGroupId, requireComplete) {
  const parameters = event.requestParameters ?? {};
  if (!object(parameters)) return false;
  const names = [parameters.name, parameters.environmentName].filter(value => value != null);
  const groups = parameters.securityGroupIds;
  return (!requireComplete || names.length > 0 && parameters.vpcId != null && parameters.subnetId != null && groups != null) &&
    names.every(value => value === name) && (parameters.vpcId == null || parameters.vpcId === vpcId) &&
    (parameters.subnetId == null || parameters.subnetId === subnetId) &&
    (groups == null || (Array.isArray(groups) && groups.length === 1 && groups[0] === sourceGroupId));
}

function cloudTrailChain(result, knownEnvironmentId, after, before, sourceGroupId) {
  const { created, connected } = scopedCloudTrailEvents(result, after, before);
  const environmentId = explicitEnvironmentId(created);
  const sessionId = connected.responseElements?.sessionId;
  need(environmentId !== null && (knownEnvironmentId == null || knownEnvironmentId === environmentId) &&
    agreesWithCreationScope(created, sourceGroupId, knownEnvironmentId == null) &&
    explicitEnvironmentId(connected) === environmentId && consoleId(sessionId) && time(connected.eventTime) >= time(created.eventTime),
  'TRAIL_ID_CHAIN');
  return { kind: 'cloudtrail-explicit-cloudshell-ids', environmentId, sessionId,
    createdAt: time(created.eventTime), connectedAt: time(connected.eventTime), creationEventId: created.eventID, sessionEventId: connected.eventID };
}

/** Extract missing IDs from the already bounded provider result only if the CloudShell records explicitly bind them. */
export function projectFirstOpenRdsOnlyCloudTrailSourceIds({ result, sourceGroupId, knownEnvironmentId,
  openedAt, sourceReadyBy, observedAt } = {}) {
  const opens = time(openedAt);
  const closes = time(sourceReadyBy);
  const now = time(observedAt);
  need(sg(sourceGroupId) && (knownEnvironmentId == null || consoleId(knownEnvironmentId)) && now >= opens && now < closes,
    'CONTEXT');
  const chain = cloudTrailChain(result, knownEnvironmentId, opens, now, sourceGroupId);
  return receipt({ ...chain, createdAt: iso(chain.createdAt), connectedAt: iso(chain.connectedAt),
    sourceGroupId, observedAt: iso(now) });
}

function observedEni(result, group, expectedId, ip) {
  const rows = result?.NetworkInterfaces;
  need(object(result) && Array.isArray(rows) && rows.length === 1 && result.IsTruncated !== true &&
    [result.NextToken, result.nextToken, result.Marker].every(value => value == null), 'ENI_INVENTORY');
  const [row] = rows;
  need(eni(row?.NetworkInterfaceId) && (expectedId == null || row.NetworkInterfaceId === expectedId) && row.OwnerId === account &&
    row.VpcId === vpcId && row.SubnetId === subnetId && row.Status === 'in-use' && Array.isArray(row.TagSet) &&
    row.TagSet.filter(tag => tag?.Key === 'ManagedByCloudShell').length === 1 && Array.isArray(row.Groups) && row.Groups.length === 1 &&
    row.Groups[0]?.GroupId === group && (row.Groups[0].GroupName == null || row.Groups[0].GroupName === name), 'ENI_IDENTITY');
  need(inSourceSubnet(ip) && row.PrivateIpAddress === ip && row.Association == null && !row.PublicDnsName && !row.Ipv6Address &&
    emptyIfPresent(row.Ipv6Addresses) && emptyIfPresent(row.Ipv6Prefixes) && emptyIfPresent(row.Ipv4Prefixes) &&
    (row.PrivateIpAddresses === undefined || (Array.isArray(row.PrivateIpAddresses) && row.PrivateIpAddresses.every(address =>
      inSourceSubnet(address?.PrivateIpAddress) && address.Association == null))), 'ENI_ADDRESS');
  return { eniId: row.NetworkInterfaceId, privateIpv4: ip, publicIpv4: null, managedByCloudShellTag: true,
    requesterManaged: row.RequesterManaged === true, operatorManaged: row.Operator?.Managed === true };
}

/** Use independent EC2 rows and one explicit CloudShell environment/session ID chain. No cloud client or secret output. */
export function projectFirstOpenRdsOnlySourceBinding({ sourceGroupId, eniResult, expectedEniId, consoleEvidence, diagnostics,
  browserEvidence, cloudTrailResult, openedAt, sourceReadyBy, observedAt } = {}) {
  const opens = time(openedAt);
  const closes = time(sourceReadyBy);
  const now = time(observedAt);
  const consoleAt = time(consoleEvidence?.observedAt);
  const toolsAt = time(diagnostics?.observedAt);
  need(sg(sourceGroupId) && (expectedEniId == null || eni(expectedEniId)) && closes > opens && now >= opens && now < closes &&
    consoleAt >= opens && toolsAt >= consoleAt && toolsAt <= now, 'CONTEXT');
  need(fields(consoleEvidence, ['userConfirmed', 'state', 'account', 'region', 'principalArn', 'name', 'vpcId', 'subnetId',
    'sourceGroupId', 'environmentId', 'sessionId', 'observedAt']) && consoleContext(consoleEvidence, sourceGroupId) &&
    consoleEvidence.state === 'active', 'CONSOLE_CONTEXT');
  need((browserEvidence != null) !== (cloudTrailResult != null), 'CHOOSE_ONE_ID_PROOF');
  const chain = browserEvidence != null ? browserChain(browserEvidence, consoleEvidence, opens, consoleAt)
    : cloudTrailChain(cloudTrailResult, consoleEvidence.environmentId, opens, consoleAt, sourceGroupId);
  need(browserEvidence != null || chain.sessionId === consoleEvidence.sessionId, 'TRAIL_ID_CHAIN');
  const { environmentId, sessionId } = consoleEvidence;
  const psqlVersion = typeof diagnostics?.psqlVersion === 'string' && /^(?:psql \(PostgreSQL\) )?(16\.\d{1,2})$/.exec(diagnostics.psqlVersion)?.[1];
  need(fields(diagnostics, ['environmentId', 'sessionId', 'privateIpv4', 'psqlVersion', 'caSha256', 'sqlSha256', 'observedAt']) &&
    diagnostics.environmentId === environmentId && diagnostics.sessionId === sessionId && psqlVersion &&
    diagnostics.caSha256 === caSha256 && diagnostics.sqlSha256 === sqlSha256, 'TOOLCHAIN');
  const network = observedEni(eniResult, sourceGroupId, expectedEniId, diagnostics.privateIpv4);
  return receipt({ state: 'EXACT_ACTIVE_CLOUDSHELL_SOURCE', ...network, account, region, principalArn, vpcId, subnetId, name,
    sourceGroupId, environmentId, sessionId, psqlVersion, caSha256, sqlSha256,
    idProof: Object.freeze({ ...chain, createdAt: iso(chain.createdAt), connectedAt: iso(chain.connectedAt) }),
    consoleObservedAt: iso(consoleAt), toolsObservedAt: iso(toolsAt), observedAt: iso(now), eniReadbackSha256: hash(eniResult) });
}

/** Console closure is an exact handoff for separately verifying ENI and security group release. */
export function projectFirstOpenRdsOnlySourceClosure({ binding, consoleEvidence, deadline, observedAt } = {}) {
  const { readbackSha256, ...sealed } = binding ?? {};
  const now = time(observedAt);
  const closedAt = time(consoleEvidence?.observedAt);
  need(sealed.state === 'EXACT_ACTIVE_CLOUDSHELL_SOURCE' && digest(readbackSha256) && hash(sealed) === readbackSha256 &&
    sg(sealed.sourceGroupId) && eni(sealed.eniId) && now < time(deadline) && closedAt >= time(sealed.observedAt) && closedAt <= now,
  'CLOSURE_CONTEXT');
  need(fields(consoleEvidence, ['userConfirmed', 'state', 'account', 'region', 'principalArn', 'name', 'vpcId', 'subnetId',
    'sourceGroupId', 'environmentId', 'sessionId', 'sessionClosed', 'environmentAbsent', 'observedAt']) && consoleContext(consoleEvidence, sealed.sourceGroupId) &&
    consoleEvidence.state === 'closed' && consoleEvidence.sessionClosed === true && consoleEvidence.environmentAbsent === true &&
    consoleEvidence.environmentId === sealed.environmentId && consoleEvidence.sessionId === sealed.sessionId, 'CLOSURE_IDS');
  return receipt({ state: 'closed', userConfirmed: true, sourceGroupId: sealed.sourceGroupId, vpcId, subnetId, eniId: sealed.eniId,
    environmentId: sealed.environmentId, sessionId: sealed.sessionId, sourceBindingSha256: readbackSha256,
    providerNetworkReleaseRequired: true, observedAt: iso(now) });
}
