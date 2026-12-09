import { createHash } from 'node:crypto';
import {
  FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE as controlDatabase,
  FIRST_OPEN_SHARED_RDS_INSTANCE_ID as instanceId,
  FIRST_OPEN_SHARED_RDS_REGION as region,
  FIRST_OPEN_SHARED_RDS_SERVER_VERSION as serverVersion,
  isFirstOpenSharedRdsEndpoint,
} from '../../lib/deployments/execution/first-open-shared-rds.mjs';
import { firstOpenSharedTrialBootstrap as bootstrap } from './first-open-shared-trial-bootstrap-sql.mjs';

const account = '402010193138';
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const dbArn = `arn:aws:rds:${region}:${account}:db:${instanceId}`;
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const bindingFields = ['account', 'region', 'vpcId', 'subnetId', 'operatorArn', 'dbArn', 'dbiResourceId',
  'sourceGroupId', 'targetGroupId', 'targetIngressRuleId', 'environmentId', 'eniId', 'sessionId', 'trialScopeSha256'];
const rawReceiptFields = ['schema', 'trialScopeSha256', 'phase', 'dbInstanceArn', 'dbiResourceId', 'host', 'port',
  'sourceBindingSha256', 'sessionId', 'eniId', 'targetGroupId', 'afterReadbackSha256', 'database', 'login', 'role',
  'serverVersionNum', 'sslmode', 'tlsVerified', 'inRecovery', 'statsVisible', 'readOnly', 'caSha256', 'querySha256',
  'openClientSessions', 'observedAt', 'observerClosed', 'observerClosedAt'];

const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(JSON.stringify(value));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const iso = value => new Date(value).toISOString();
const consoleId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(value);
const ec2Id = (value, prefix) => typeof value === 'string' && new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`).test(value);

export const FIRST_OPEN_SHARED_TRIAL_MANUAL_RDS_SCHEMA = 'techlong/t42-manual-rds-observation/v1';
export const FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL =
  "SELECT count(*) AS open_client_sessions FROM pg_catalog.pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid();";
export const FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL_SHA256 = sha(FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL);
export const FIRST_OPEN_SHARED_TRIAL_RDS_CA_SHA256 = '7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f';

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_MANUAL_RDS_' + code);
}

function exactFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

function timestamp(value) {
  // PowerShell Get-Date -Format o may emit seven fractional digits and a local offset.
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,7})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) {
    return NaN;
  }
  const day = Date.parse(value.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(day) && iso(day).slice(0, 10) === value.slice(0, 10) ? Date.parse(value) : NaN;
}

function validWindow(window, now) {
  return Number.isSafeInteger(now) && [window?.opensAt, window?.freezeAt, window?.submitBy, window?.closesAt].every(Number.isSafeInteger) &&
    window.opensAt < window.freezeAt && window.freezeAt < window.submitBy && window.submitBy < window.closesAt;
}

function eligibleOwnership(ownership, trialScopeSha256, opensAt, now) {
  const ownedAt = timestamp(ownership?.observedAt);
  return digest(trialScopeSha256) && ownership?.trialScopeSha256 === trialScopeSha256 &&
    digest(ownership.readbackSha256) && ownership.dbInstanceArn === dbArn &&
    /^db-[A-Z0-9]{16,32}$/.test(ownership.dbiResourceId ?? '') && ownership.port === 5432 &&
    ownership.createdByTrial === true && ownership.nameAbsentBeforeTrial === true && ownership.status === 'available' &&
    ownership.deletionProtection === true && isFirstOpenSharedRdsEndpoint(ownership.endpoint) &&
    ec2Id(ownership.targetGroupId, 'sg') && ownedAt >= opensAt && ownedAt <= now;
}

function boundCloudShell(binding, bindingSha256, ownership, trialScopeSha256) {
  return exactFields(binding, bindingFields) && digest(bindingSha256) && hash(binding) === bindingSha256 &&
    binding.account === account && binding.region === region && binding.vpcId === vpcId && binding.subnetId === subnetId &&
    binding.operatorArn === operatorArn && binding.trialScopeSha256 === trialScopeSha256 &&
    binding.dbArn === dbArn && binding.dbiResourceId === ownership.dbiResourceId && binding.targetGroupId === ownership.targetGroupId &&
    ec2Id(binding.sourceGroupId, 'sg') && binding.sourceGroupId !== binding.targetGroupId &&
    ec2Id(binding.targetIngressRuleId, 'sgr') && ec2Id(binding.eniId, 'eni') &&
    consoleId(binding.environmentId) && consoleId(binding.sessionId);
}

/** Seal the positive CloudShell result already rendered by the coordinator in the forward phase. */
export function bindFirstOpenSharedTrialManualRdsSource({ binding, bindingSha256, ownership, trialScopeSha256, window, now } = {}) {
  need(validWindow(window, now) && now >= window.opensAt && now < window.freezeAt, 'SOURCE_WINDOW');
  need(eligibleOwnership(ownership, trialScopeSha256, window.opensAt, now), 'OWNERSHIP');
  need(boundCloudShell(binding, bindingSha256, ownership, trialScopeSha256), 'SOURCE_IDENTITY');
  const proof = { trialScopeSha256, dbiResourceId: ownership.dbiResourceId, dbInstanceArn: dbArn,
    endpoint: ownership.endpoint, ownershipReadbackSha256: ownership.readbackSha256,
    binding: Object.freeze({ ...binding }), bindingSha256, observedAt: iso(now) };
  return Object.freeze({ ...proof, readbackSha256: hash(proof) });
}

function validRetainedSource(retainedSource, ownership, trialScopeSha256, window) {
  const { readbackSha256, ...proof } = retainedSource ?? {};
  const sourceAt = timestamp(proof.observedAt);
  return digest(readbackSha256) && readbackSha256 === hash(proof) && proof.trialScopeSha256 === trialScopeSha256 &&
    proof.dbInstanceArn === dbArn && proof.dbiResourceId === ownership.dbiResourceId && proof.endpoint === ownership.endpoint &&
    proof.ownershipReadbackSha256 === ownership.readbackSha256 &&
    boundCloudShell(proof.binding, proof.bindingSha256, ownership, trialScopeSha256) &&
    sourceAt >= timestamp(ownership.observedAt) && sourceAt >= window.opensAt && sourceAt < window.freezeAt;
}

function matchingIngress(ingress, after, retainedSource, trialScopeSha256, earliest, latest) {
  const binding = retainedSource.binding;
  const seen = timestamp(ingress?.observedAt);
  return ingress?.soleIngress === true && ingress.trialScopeSha256 === trialScopeSha256 &&
    ingress.dbiResourceId === binding.dbiResourceId && ingress.targetGroupId === binding.targetGroupId &&
    ingress.sourceGroupId === binding.sourceGroupId && ingress.targetIngressRuleId === binding.targetIngressRuleId &&
    ingress.afterReadbackSha256 === after.readbackSha256 && digest(ingress.readbackSha256) && seen >= earliest && seen <= latest;
}

/** Project one user-attested SQL observation into the existing independent RDS readback contract. */
export function projectFirstOpenSharedTrialManualRdsReceipt({ receipt, phase, ownership, retainedSource, after, ingressReadback,
  trialScopeSha256, approvalSha256, approvedSourceScopeSha256, window, now } = {}) {
  need(validWindow(window, now) && now >= window.freezeAt && now < window.submitBy, 'OBSERVATION_WINDOW');
  const before = phase === 'before-disarm';
  need(before || phase === 'after-disarm', 'PHASE');
  need(digest(approvalSha256) && approvalSha256 !== trialScopeSha256 && digest(approvedSourceScopeSha256), 'APPROVAL');
  need(eligibleOwnership(ownership, trialScopeSha256, window.opensAt, now) &&
    validRetainedSource(retainedSource, ownership, trialScopeSha256, window), 'RETAINED_SOURCE');

  const observed = timestamp(receipt?.observedAt);
  const closed = timestamp(receipt?.observerClosedAt);
  const preceding = timestamp(after?.observedAt);
  need(after?.trialScopeSha256 === trialScopeSha256 && digest(after.readbackSha256) && preceding >= window.freezeAt &&
    (before ? after.complete === true && after.activeImports === 0 : after.state === 'confirmed' &&
      after.stackStatus === 'UPDATE_COMPLETE' && /-disarm\//.test(after.changeSetArn ?? '')), 'PREDECESSOR');
  need(observed >= preceding && closed >= observed && closed <= now && receipt.observerClosed === true, 'OBSERVER_CLOSURE');
  need(before ? ingressReadback === undefined : matchingIngress(ingressReadback, after, retainedSource, trialScopeSha256, preceding, observed), 'INGRESS_READBACK');
  need(exactFields(receipt, before ? rawReceiptFields : [...rawReceiptFields, 'ingressReadbackSha256']) &&
    receipt.schema === FIRST_OPEN_SHARED_TRIAL_MANUAL_RDS_SCHEMA && receipt.trialScopeSha256 === trialScopeSha256 &&
    receipt.phase === phase && receipt.dbInstanceArn === dbArn && receipt.dbiResourceId === ownership.dbiResourceId &&
    receipt.host === ownership.endpoint && receipt.port === 5432 && receipt.targetGroupId === ownership.targetGroupId &&
    receipt.sourceBindingSha256 === retainedSource.readbackSha256 && receipt.sessionId === retainedSource.binding.sessionId &&
    receipt.eniId === retainedSource.binding.eniId && receipt.afterReadbackSha256 === after.readbackSha256 &&
    (before || receipt.ingressReadbackSha256 === ingressReadback.readbackSha256), 'RECEIPT_BINDING');
  need(receipt.database === controlDatabase && receipt.login === bootstrap.administrator && receipt.role === bootstrap.administrator &&
    receipt.serverVersionNum === serverVersion && receipt.sslmode === 'verify-full' && receipt.tlsVerified === true &&
    receipt.caSha256 === FIRST_OPEN_SHARED_TRIAL_RDS_CA_SHA256 && receipt.inRecovery === false && receipt.statsVisible === true &&
    receipt.readOnly === true && receipt.querySha256 === FIRST_OPEN_SHARED_TRIAL_RDS_CONNECTION_COUNT_SQL_SHA256 &&
    receipt.openClientSessions === 0, 'ZERO_CLIENT_SESSIONS');

  const manualReceiptSha256 = hash(receipt);
  const observerClosedAt = iso(closed);
  const proof = { source: 'approved-database-observation', approvalSha256, approvedSourceScopeSha256,
    phase, trialScopeSha256, dbInstanceArn: dbArn, dbiResourceId: ownership.dbiResourceId,
    ownershipReadbackSha256: ownership.readbackSha256, sourceBindingSha256: retainedSource.readbackSha256,
    afterReadbackSha256: after.readbackSha256, activeConsumers: 0, openDbConnections: 0, syntheticOnly: true,
    querySha256: receipt.querySha256, statsVisibility: 'all-client-sessions', observedAt: iso(observed), observerClosedAt,
    observerCloseReadbackSha256: hash({ manualReceiptSha256, observerClosedAt }), manualReceiptSha256,
    ...(!before && { ingressReadbackSha256: ingressReadback.readbackSha256 }) };
  return Object.freeze({ ...proof, readbackSha256: hash(proof) });
}
