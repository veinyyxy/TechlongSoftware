import { createHash } from 'node:crypto';

const approvalScope = 'da70e984ac88ff5a6b980956d83b95e03cbf6566e5bf82980f7af3f7725e835c';
const issued = new WeakMap();
const sha = data => createHash('sha256').update(data).digest('hex');
const local = value => typeof value === 'string' && /[+-]\d\d:\d\d$/.test(value) ? Date.parse(value) : NaN;

function need(value, reason) {
  if (!value) throw Error('T42_RDS_ONLY_DRAIN_PEER_' + reason);
}

export function summarizeFirstOpenRdsOnlyDrainPeerRows(peerRows) {
  need(Array.isArray(peerRows), 'ROWS');
  const keys = new Set();
  let total = 0;
  let managed = 0;
  for (const row of peerRows) {
    const key = JSON.stringify([row?.login, row?.database, row?.source]);
    need(!keys.has(key) && Number.isSafeInteger(row?.sessions) && row.sessions > 0, 'ROWS');
    keys.add(key);
    total += row.sessions;
    if (row.login === 'rdsadmin' && typeof row.database === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(row.database) &&
        (row.source === 'local_socket' || row.source === 'loopback')) managed += row.sessions;
  }
  need(Number.isSafeInteger(total), 'NON_INTERNAL_CLIENTS');
  return Object.freeze({ total, managed, other: total - managed, observedRowsSha256: sha(JSON.stringify(peerRows)) });
}

/** Apply the approved row classifier to a current, exited administrator observation. */
export function projectFirstOpenRdsOnlyDrainPeerProof({ reviewBytes, approvalBytes, scope, phase, observation,
  notBefore, now = Date.now() } = {}) {
  need(reviewBytes instanceof Uint8Array && approvalBytes instanceof Uint8Array &&
    sha(reviewBytes) === approvalScope && ['before', 'after'].includes(phase), 'REVIEW');
  const review = JSON.parse(Buffer.from(reviewBytes));
  const approval = JSON.parse(Buffer.from(approvalBytes));
  const limits = review.conditions.originalCutoffs;
  const approved = local(approval.observedAtLocal);
  const observed = local(observation?.observedAtLocal);
  const cutoff = local(phase === 'before' ? limits.beforeLocal : limits.afterLocal);
  need(review.linkedScopeSha256 === scope?.scopeSha256 && review.windowKey === scope.windowKey &&
    Date.parse(limits.retirementSubmitByUtc) === scope.window.retirementSubmitBy &&
    Date.parse(limits.independentStopByUtc) === scope.window.independentStopBy &&
    approval.schema === 'techlong/t42-rds-only-drain-peer-metadata-approval/v1' && approval.scopeSha256 === approvalScope &&
    approval.linkedScopeSha256 === scope.scopeSha256 && approval.windowKey === scope.windowKey && approval.confirmedInUserChat === true &&
    approved >= local(review.recordedAtLocalPowerShell) && observed >= Math.max(approved, notBefore) &&
    observed <= now && now < cutoff, 'AUTHORITY_OR_TIME');
  need(observation.dbiResourceId === review.instance.dbiResourceId && observation.endpoint === review.instance.endpoint &&
    observation.database === review.instance.database && observation.login === review.instance.role &&
    observation.role === review.instance.role && observation.serverVersionNum === 160014 && observation.port === review.instance.port &&
    observation.ssl === true && observation.inRecovery === false && observation.statsVisible === true &&
    observation.rollback === true && observation.exitCode === 0 && Array.isArray(observation.peerRows), 'CONNECTION');

  const { total, managed, other, observedRowsSha256 } = summarizeFirstOpenRdsOnlyDrainPeerRows(observation.peerRows);
  need(other === 0, 'NON_INTERNAL_CLIENTS');
  const facts = { userConfirmed: true, dbiResourceId: review.instance.dbiResourceId, endpoint: review.instance.endpoint,
    database: review.instance.database, role: review.instance.role, serverVersionNum: 160014, port: review.instance.port,
    ssl: true, inRecovery: false, statsVisible: true, clientCount: other, exited: true, deletionProtection: phase === 'before',
    phase, totalOtherClientSessions: total, managedLocalClientSessions: managed, observedAtLocal: observation.observedAtLocal,
    observedRowsSha256, supplementSha256: approvalScope, approvalSha256: sha(approvalBytes) };
  const receipt = Object.freeze({ ...facts, readbackSha256: sha(JSON.stringify(facts)) });
  issued.set(receipt, scope);
  return receipt;
}

export function isFirstOpenRdsOnlyDrainPeerProof(receipt, scope, phase) {
  return issued.get(receipt) === scope && receipt?.phase === phase;
}
