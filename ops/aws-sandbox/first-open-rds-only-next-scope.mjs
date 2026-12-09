import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { projectFirstOpenRdsOnlySourceBinding } from './first-open-rds-only-source-binding.mjs';

const oldDigest = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const closedDigest = 'ba41d7bbb75f06dfe389478ec6ec7f22d418f4c6a1d44c86de83b72c0490f9a6';
const reviewSchema = 'techlong/t42-rds-only-next-source-field-review/v1';
const approvalSchema = 'techlong/t42-rds-only-next-source-field-approval/v1';
const previousWindow = '20261130-1929';
const elapsedMinutes = { sourceReadyBy: 22, paidForwardSubmitBy: 27, forwardFreezeBy: 49, retirementSubmitBy: 92, independentStopBy: 120 };
const evidenceKeys = ['oldReview', 'sourceClosed', 'sourceBindingModule', 'manualRunbook', 'publicSourceInput', 'tests'];
const identityKeys = ['account', 'region', 'profile', 'principalArn', 'principalUserId', 'consolePrincipalArn'];
const scoped = new WeakSet();
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const time = value => Number.isSafeInteger(value) ? value :
  typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const iso = value => new Date(value).toISOString();

function need(condition, reason) {
  if (!condition) throw Error(`T42_RDS_ONLY_NEXT_SCOPE_${reason}`);
}

function json(bytes, reason) {
  need(bytes instanceof Uint8Array, reason);
  try { return JSON.parse(Buffer.from(bytes).toString('utf8')); }
  catch { throw Error(`T42_RDS_ONLY_NEXT_SCOPE_${reason}`); }
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function fileRef(reference) {
  return record(reference) && typeof reference.file === 'string' && /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(reference.file) &&
    !reference.file.split('/').some(part => part === '.' || part === '..') && digest(reference.sha256);
}

function verifyFiles(bindings, readArtifact) {
  need(record(bindings) && evidenceKeys.every(key => fileRef(bindings[key])) && typeof readArtifact === 'function', 'ARTIFACTS');
  const files = {};
  for (const [key, reference] of Object.entries(bindings)) {
    need(fileRef(reference), 'ARTIFACT_SCOPE');
    const bytes = readArtifact(reference.file);
    need(bytes instanceof Uint8Array && sha(bytes) === reference.sha256, 'ARTIFACT_DIGEST');
    files[key] = bytes;
  }
  return files;
}

function scopeReads(next, old) {
  need(Array.isArray(next) && next.length === old.length + 2 && new Set(next.map(row => row?.key)).size === next.length &&
    next.every(row => record(row) && Number.isSafeInteger(row.max) && row.max > 0) && next.reduce((sum, row) => sum + row.max, 0) === 143,
  'READ_CAP');
  const rows = new Map(next.map(row => [row.key, row]));
  for (const row of old) {
    const selected = rows.get(row.key);
    if (row.key === 'source-eni-bound') {
      const parameters = { ...row.parameters, Filters: [...row.parameters.Filters, { Name: 'private-ip-address', Values: ['@sourcePrivateIpv4'] }] };
      need(selected?.max === 4 && selected.service === row.service && selected.action === row.action &&
        isDeepStrictEqual(selected.parameters, parameters), 'SOURCE_ENI_BOUND');
    } else if (row.key === 'source-eni-release') {
      need(selected?.max === 5 && selected.service === row.service && selected.action === row.action &&
        isDeepStrictEqual(selected.parameters, { NetworkInterfaceIds: ['@sourceManagedEniId'], IncludeManagedResources: true }) &&
        Number.isSafeInteger(selected.minimumIntervalSeconds) && selected.minimumIntervalSeconds >= 420, 'SOURCE_ENI_RELEASE');
    } else {
      need(isDeepStrictEqual(selected, row), 'INHERITED_READ_SCOPE');
    }
  }
  const dependencies = rows.get('source-vpc-group-dependencies');
  const vpcFilter = rows.get('source-eni-bound').parameters.Filters.find(item => item.Name === 'vpc-id');
  need(dependencies?.service === 'ec2' && dependencies.action === 'describe-network-interfaces' && dependencies.max === 1 &&
    isDeepStrictEqual(dependencies.parameters, { Filters: [vpcFilter, { Name: 'group-id', Values: ['@sourceGroupId'] }],
      IncludeManagedResources: true, MaxResults: 100 }), 'SOURCE_DEPENDENCIES');
  const audit = rows.get('source-cloudshell-audit');
  need(audit?.service === 'cloudtrail' && audit.action === 'lookup-events' && audit.max === 2 &&
    Number.isSafeInteger(audit.minimumIntervalSeconds) && audit.minimumIntervalSeconds >= 300 &&
    isDeepStrictEqual(audit.parameters, { LookupAttributes: [{ AttributeKey: 'EventSource', AttributeValue: 'cloudshell.amazonaws.com' }],
      StartTime: '@sourceConsoleStartUtc', EndTime: '@sourceConsoleEndUtc', MaxResults: 50 }), 'SOURCE_TRAIL_SCOPE');
}

/** Bind the exact new approved window. Reading bytes is injected. This performs no network requests. */
export function bindFirstOpenRdsOnlyNextScope({ reviewBytes, approvalBytes, openedAt, actor, readArtifact, now = Date.now() } = {}) {
  const manifest = json(reviewBytes, 'REVIEW');
  const approval = json(approvalBytes, 'APPROVAL');
  const scopeSha256 = sha(reviewBytes);
  need(manifest?.schema === reviewSchema && manifest.state === 'NOT_APPROVED' &&
    approval?.schema === approvalSchema && approval.scopeSha256 === scopeSha256 && approval.confirmedInUserChat === true &&
    approval.attendsUntilIndependentStop === true && approval.privatePsqlHandoffByUser === true, 'APPROVAL');
  const files = verifyFiles(manifest.binds, readArtifact);
  need(manifest.binds.oldReview.sha256 === oldDigest && manifest.binds.sourceClosed.sha256 === closedDigest &&
    manifest.binds.sourceBindingModule.file === 'ops/aws-sandbox/first-open-rds-only-source-binding.mjs', 'PRIOR_SCOPE');
  const old = json(files.oldReview, 'OLD_REVIEW');
  const closed = json(files.sourceClosed, 'PRIOR_CLOSURE');
  need(closed.main === oldDigest && closed.windowKey === previousWindow && closed.state === 'SOURCE_ONLY_WITHDRAWN_INDEPENDENTLY_CONFIRMED' &&
    closed.paidWriteAttempted === false && closed.dbConnections === 0 && closed.secretValueReads === 0 &&
    closed.eniState?.released === true && closed.groupCheck?.empty === true && closed.independentGroupStatus?.absent === true, 'PRIOR_CLOSURE');
  need(isDeepStrictEqual(manifest.identity, old.identity) && isDeepStrictEqual(manifest.resources, old.resources) &&
    isDeepStrictEqual(manifest.stages, old.stages) &&
    isDeepStrictEqual(manifest.console?.actions, old.console.actions) && manifest.console?.publicIpv4 === false &&
    isDeepStrictEqual(manifest.handoff?.awsSecret, old.handoff.awsSecret) &&
    isDeepStrictEqual(manifest.handoff?.ca, old.handoff.ca) && isDeepStrictEqual(manifest.handoff?.sql, old.handoff.sql), 'INHERITED_SCOPE');
  need(manifest.budget?.currency === 'USD' && manifest.budget.maximumIncremental === 5 && manifest.budget.retentionHoursAfterVerifiedExit === 0 &&
    manifest.directAws?.readMaximum === 143 && manifest.directAws.writeMaximum === 12 &&
    manifest.directAws.noRetries === true && manifest.directAws.noImplicitPages === true &&
    isDeepStrictEqual(manifest.directAws.mutations, old.directAws.mutations), 'BUDGET');
  scopeReads(manifest.directAws.reads, old.directAws.reads);

  const admitted = time(openedAt);
  const recorded = time(manifest.recordedAtLocalPowerShell ?? manifest.recordedAtLocal);
  const approved = time(approval.observedAtLocal);
  const latest = time(manifest.timing?.observationsLatestStartUtc);
  need(Number.isSafeInteger(now) && recorded >= time(closed.observedAtUtc) && recorded <= approved && approved <= admitted && admitted <= now &&
    admitted < latest && latest <= time(old.timing.observationsLatestStartUtc) &&
    isDeepStrictEqual(manifest.timing.elapsedMinutes, elapsedMinutes), 'WINDOW');
  const windowKey = iso(admitted).slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const window = Object.freeze({ openedAt: admitted, ...Object.fromEntries(Object.entries(elapsedMinutes)
    .map(([key, minutes]) => [key, admitted + minutes * 60_000])) });
  need(windowKey !== previousWindow && now < window.sourceReadyBy && actor?.cliIdentityVerified === true &&
    actor.consoleIdentityVerified === true && identityKeys.every(key => actor[key] === manifest.identity[key]) &&
    time(actor.identityObservedAt) <= admitted && time(actor.identityObservedAt) >= admitted - 5 * 3_600_000 &&
    time(actor.consoleObservedAt) <= admitted && time(actor.consoleObservedAt) >= admitted - 5 * 3_600_000 &&
    time(actor.outerExpiresAt) >= window.independentStopBy && actor.withdrawalReserved === true, 'ACTOR_OR_RESERVE');
  const scope = Object.freeze({ manifest: freeze(manifest), scopeSha256, approvalSha256: sha(approvalBytes), windowKey, window,
    priorSource: Object.freeze({ groupId: closed.group, eniId: closed.eniState.eniId }) });
  scoped.add(scope);
  return scope;
}

/** Use the exact independently observed source and keep enough remaining calls for teardown. */
export function assertFirstOpenRdsOnlyNextPaidForward({ scope, sourceEvidence, sourcePreparation, remainingReads, remainingWrites,
  now = Date.now() } = {}) {
  need(scoped.has(scope) && Number.isSafeInteger(now) && now >= scope.window.openedAt && now < scope.window.paidForwardSubmitBy,
    'PAID_WINDOW');
  // Preserve all 77 remaining CFN stage reads, 12 RDS/Secret reads, 8 firewall/zero-access reads,
  // 8 source withdrawal reads, 10 final absence reads, an identity check and one diagnostic.
  const minimumReads = 117;
  // 3 Create/Execute pairs plus source egress, target ingress/revoke and source group deletion.
  const minimumWrites = 10;
  need(Number.isSafeInteger(remainingReads) && remainingReads >= minimumReads && remainingReads <= scope.manifest.directAws.readMaximum &&
    remainingWrites === minimumWrites,
  'PAID_RESERVE');
  const { readbackSha256, ...isolated } = sourcePreparation?.isolatedReadback ?? {};
  need(digest(readbackSha256) && hash(isolated) === readbackSha256 && digest(isolated.providerReadbackSha256) &&
    isolated.phase === 'isolated' && isolated.groupId === sourcePreparation.sourceGroupId &&
    isolated.ingressCount === 0 && isolated.egressCount === 0 && sourceEvidence?.sourceGroupId === isolated.groupId &&
    time(sourceEvidence.observedAt) <= now, 'SOURCE_ISOLATION');
  const binding = projectFirstOpenRdsOnlySourceBinding({
    ...sourceEvidence, openedAt: scope.window.openedAt, sourceReadyBy: scope.window.sourceReadyBy,
  });
  need(binding.sourceGroupId !== scope.priorSource.groupId && binding.eniId !== scope.priorSource.eniId, 'SOURCE_ALREADY_RETIRED');
  const facts = { state: 'RDS_ONLY_PAID_FORWARD_READY', scopeSha256: scope.scopeSha256, windowKey: scope.windowKey,
    sourceBindingSha256: binding.readbackSha256, sourceIsolationSha256: readbackSha256,
    sourceGroupId: binding.sourceGroupId, environmentId: binding.environmentId, sessionId: binding.sessionId, eniId: binding.eniId,
    observedAt: iso(now), paidForwardSubmitBy: iso(scope.window.paidForwardSubmitBy), withdrawalSubmitBy: iso(scope.window.retirementSubmitBy),
    independentStopBy: iso(scope.window.independentStopBy) };
  return Object.freeze({ ...facts, readbackSha256: hash(facts), binding });
}
