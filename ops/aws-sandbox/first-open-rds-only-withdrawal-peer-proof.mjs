import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { summarizeFirstOpenRdsOnlyDrainPeerRows } from './first-open-rds-only-drain-peer-proof.mjs';
import { isFirstOpenRdsOnlyFreshDrainHistory } from './first-open-rds-only-fresh-drain-checkpoint.mjs';
import { isFirstOpenRdsOnlyWithdrawalAuthority } from './first-open-rds-only-withdrawal-authority.mjs';
import { isFirstOpenRdsOnlyLiveTargetObservation } from './first-open-rds-only-target.mjs';

const caSha256 = '7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f';
const maximumObservationAgeMs = 5 * 60_000;
const issued = new WeakMap();
const reportFields = new Set(['userConfirmed', 'observedAtLocal', 'environmentId', 'sessionId', 'sourcePrivateIpv4', 'dbiResourceId',
  'endpoint', 'database', 'login', 'role', 'serverVersionNum', 'port', 'ssl', 'sslMode', 'caSha256', 'inRecovery', 'statsVisible',
  'rollback', 'exitCode', 'peerRows', 'deletionProtection']);
const peerFields = new Set(['login', 'database', 'source', 'sessions']);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const local = value => typeof value === 'string' && /[+-]\d\d:\d\d$/.test(value) ? Date.parse(value) : NaN;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const iso = value => new Date(value).toISOString();

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_WITHDRAWAL_PEER_' + reason);
}

function sameTarget(target, previous) {
  return Boolean(previous) && isFirstOpenRdsOnlyLiveTargetObservation(target) &&
    ['dbInstanceArn', 'dbInstanceIdentifier', 'dbiResourceId', 'trialStartedAt', 'createdAt', 'endpoint', 'port', 'database',
      'vpcId', 'targetGroupId', 'engineVersion', 'masterUsername', 'masterUserSecretArn']
      .every(name => target[name] === previous[name]) && isDeepStrictEqual(target.finalIdentifiers, previous.finalIdentifiers);
}

function attestedSource(source, observation) {
  const { readbackSha256, ...facts } = source ?? {};
  return digest(readbackSha256) && readbackSha256 === hash(JSON.stringify(facts)) && facts.state === 'EXACT_ACTIVE_CLOUDSHELL_SOURCE' &&
    typeof facts.environmentId === 'string' && facts.environmentId === observation.environmentId &&
    typeof facts.sessionId === 'string' && facts.sessionId === observation.sessionId &&
    typeof facts.privateIpv4 === 'string' && facts.privateIpv4 === observation.sourcePrivateIpv4 && facts.publicIpv4 === null;
}

/** Validate a new manual observation for the same held source and fresh AWS observation of the same target. */
export function projectFirstOpenRdsOnlyWithdrawalPeerProof({ authority, history, phase, observation,
  targetObservation, beforeProof, now = Date.now() } = {}) {
  need(isFirstOpenRdsOnlyWithdrawalAuthority(authority) && isFirstOpenRdsOnlyFreshDrainHistory(history) && authority.history === history &&
    digest(authority.scopeSha256) && digest(authority.approvalSha256) && Number.isSafeInteger(now) &&
    (phase === 'before' || phase === 'after'), 'AUTHORITY');
  const { openedAt, beforeProofBy, disarmBy, afterProofBy, sourceCloseBy } = authority.window;
  const priorTarget = history.target;
  const source = history.sourceBinding;
  const { resources } = authority.manifest;
  need(priorTarget.dbiResourceId === resources.dbiResourceId && priorTarget.endpoint === resources.endpoint &&
    priorTarget.targetGroupId === resources.targetGroupId && source.environmentId === resources.environmentId &&
    source.sessionId === resources.sessionId && source.sourceGroupId === resources.sourceGroupId && source.eniId === resources.sourceEniId &&
    source.privateIpv4 === resources.sourcePrivateIpv4, 'RESOURCE_BINDINGS');
  const before = phase === 'before';
  const observed = local(observation?.observedAtLocal);
  const checkedTargetAt = Date.parse(targetObservation?.observedAt);
  const cutoff = before ? beforeProofBy : afterProofBy;
  need(openedAt < beforeProofBy && beforeProofBy <= disarmBy && disarmBy < afterProofBy && afterProofBy <= sourceCloseBy &&
    checkedTargetAt >= openedAt && observed >= checkedTargetAt && observed - checkedTargetAt < maximumObservationAgeMs &&
    observed <= now && now < cutoff && now - observed < maximumObservationAgeMs, 'OBSERVATION_TIME');
  need(sameTarget(targetObservation, priorTarget) && targetObservation.deletionProtection === before &&
    targetObservation.engineVersion === '16.14' && targetObservation.database === 'techlong_control' &&
    targetObservation.masterUsername === 'techlongadmin' && targetObservation.port === 5432, 'TARGET');
  need(record(observation) && Object.keys(observation).every(key => reportFields.has(key)) && observation.userConfirmed === true &&
    attestedSource(source, observation) && observation.dbiResourceId === targetObservation.dbiResourceId &&
    observation.endpoint === targetObservation.endpoint && observation.database === targetObservation.database &&
    observation.role === targetObservation.masterUsername && observation.login === targetObservation.masterUsername &&
    observation.serverVersionNum === 160014 && observation.port === 5432 && observation.ssl === true &&
    observation.sslMode === 'verify-full' && observation.caSha256 === caSha256 && observation.inRecovery === false &&
    observation.statsVisible === true && observation.rollback === true && observation.exitCode === 0 &&
    observation.deletionProtection === before && Array.isArray(observation.peerRows) && observation.peerRows.every(row =>
      record(row) && Object.keys(row).length === peerFields.size && Object.keys(row).every(key => peerFields.has(key))), 'CONNECTION');
  if (before) need(beforeProof === undefined, 'PHASE');
  else {
    const previous = issued.get(beforeProof);
    need(previous?.authority === authority && previous.history === history && beforeProof.phase === 'before' &&
      Date.parse(beforeProof.observedAtUtc) < checkedTargetAt && beforeProof.sourceBindingSha256 === source.readbackSha256 &&
      beforeProof.dbiResourceId === targetObservation.dbiResourceId, 'PREVIOUS_DRAIN');
  }
  const { total, managed, other, observedRowsSha256 } = summarizeFirstOpenRdsOnlyDrainPeerRows(observation.peerRows);
  need(other === 0, 'NON_INTERNAL_CLIENTS');
  const facts = { state: 'WITHDRAWAL_PEER_ZERO_CONFIRMED', phase, scopeSha256: authority.scopeSha256, approvalSha256: authority.approvalSha256,
    originalWindowKey: history.windowKey, sourceBindingSha256: source.readbackSha256, targetReadbackSha256: targetObservation.readbackSha256,
    dbiResourceId: targetObservation.dbiResourceId, endpoint: targetObservation.endpoint, database: targetObservation.database,
    role: targetObservation.masterUsername, serverVersionNum: 160014, port: 5432, ssl: true, inRecovery: false, statsVisible: true,
    clientCount: other, exited: true, userConfirmed: true, deletionProtection: before, totalOtherClientSessions: total,
    managedLocalClientSessions: managed, observedRowsSha256, observedAtLocal: observation.observedAtLocal, observedAtUtc: iso(observed),
    targetObservedAtUtc: iso(checkedTargetAt), authorizationExpiresAtUtc: iso(before ? Math.min(disarmBy,
      observed + maximumObservationAgeMs) : sourceCloseBy), ...(beforeProof && { beforeProofSha256: beforeProof.readbackSha256 }) };
  const receipt = Object.freeze({ ...facts, readbackSha256: hash(JSON.stringify(facts)) });
  issued.set(receipt, { authority, history });
  return receipt;
}

export function isFirstOpenRdsOnlyWithdrawalPeerProof(receipt, authority, phase, now = Date.now()) {
  const context = issued.get(receipt);
  return context !== undefined && context.authority === authority && receipt.phase === phase && Number.isSafeInteger(now) &&
    Date.parse(receipt.observedAtUtc) <= now && now < Date.parse(receipt.authorizationExpiresAtUtc);
}
