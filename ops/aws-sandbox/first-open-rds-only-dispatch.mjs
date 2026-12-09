import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertFirstOpenSharedTrialProfileIdentity } from './first-open-shared-trial-profile-cli.mjs';

const reviewSha256 = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const minute = 60_000;
const renewalHeadroom = 6 * minute;

function need(condition, reason) {
  if (!condition) throw Error('T42_RDS_ONLY_DISPATCH_' + reason);
}

function substitute(item, bindings) {
  if (typeof item === 'string') {
    if (!item.includes('@')) return item;
    if (/^@[A-Za-z0-9]+$/.test(item)) {
      const key = item.slice(1);
      need(Object.hasOwn(bindings, key) && bindings[key] != null && bindings[key] !== '', 'UNBOUND_SELECTOR');
      return bindings[key];
    }
    return item.replace(/@[A-Za-z0-9]+/g, token => {
      const value = bindings[token.slice(1)];
      need(typeof value === 'string' && value.length > 0 && !value.includes('@'), 'UNBOUND_SELECTOR');
      return value;
    });
  }
  if (Array.isArray(item)) return item.map(value => substitute(value, bindings));
  if (item && typeof item === 'object') {
    return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, substitute(value, bindings)]));
  }
  return item;
}

function writeCutoff(key, limits) {
  if (key.startsWith('forward-')) return limits.paidForwardSubmitBy;
  if (key === 'source-create' || key === 'source-revoke-ipv4-default') return limits.sourceReadyBy;
  if (key === 'source-permit-egress' || key === 'target-permit-ingress') return limits.forwardFreezeBy;
  return limits.retirementSubmitBy;
}

/** Scope and accounting for this exact reviewed run. The caller supplies observed bindings and phase gates. */
export function createFirstOpenRdsOnlyDispatch({
  reviewBytes, approval, openedAt, previousAttempts = [], previousObservations = [],
  bindings, gateWrite, claimAttempt, send, readSession, now = Date.now,
} = {}) {
  need(reviewBytes instanceof Uint8Array && createHash('sha256').update(reviewBytes).digest('hex') === reviewSha256,
    'REVIEW');
  const review = JSON.parse(Buffer.from(reviewBytes));
  need(approval?.scopeSha256 === reviewSha256 && approval.confirmedInUserChat === true &&
    approval.attendsUntilIndependentStop === true && approval.privatePsqlHandoffByUser === true &&
    approval.actualSecretVersionRequiresSeparateApproval === true, 'APPROVAL');
  const admitted = Date.parse(openedAt);
  need(typeof openedAt === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(openedAt) && Number.isFinite(admitted) &&
    admitted <= now() && admitted < Date.parse(review.timing.observationsLatestStartUtc), 'ADMISSION_TIME');
  need([bindings, gateWrite, claimAttempt, send, readSession, now].every(fn => typeof fn === 'function'), 'DEPENDENCIES');
  const reads = new Map(review.directAws.reads.map(row => [row.key, row]));
  const writes = new Map(review.directAws.mutations.map(row => [row.key, row]));
  const limits = review.timing.elapsedMinutes;
  const counts = new Map();
  for (const key of previousAttempts) {
    const selector = reads.get(key);
    need(selector && !writes.has(key), 'PREVIOUS_SCOPE');
    const count = (counts.get(key) ?? 0) + 1;
    need(count <= selector.max, 'PREVIOUS_CAP');
    counts.set(key, count);
  }
  const previouslyChecked = new Set(previousObservations);
  need([...previouslyChecked].every(key => counts.has(key)), 'PREVIOUS_RESULTS');
  let trustedGeneration = null;
  let renewalCount = 0;
  let running = false;
  let uncertainWrite = false;

  function permissions(key) {
    const row = reads.get(key) ?? writes.get(key);
    need(row && (counts.get(key) ?? 0) < row.max, row ? 'ATTEMPT_LIMIT' : 'SELECTOR');
    return { row, isWrite: writes.has(key) };
  }

  return async function dispatch(key, parameters, { deadlineMs = Infinity, observation } = {}) {
    need(!running, 'CONCURRENT_OPERATION');
    const { row, isWrite } = permissions(key);
    const session = readSession();
    need(typeof session?.generation === 'string' && Number.isFinite(session.expiresAt), 'SESSION');
    const switching = trustedGeneration !== null && trustedGeneration !== session.generation;
    need(key === 'identity' || trustedGeneration === session.generation, 'IDENTITY_REQUIRED');
    need(!switching || key === 'identity' && renewalCount === 0, 'IDENTITY_RELOGIN_LIMIT');
    const ceiling = admitted + (isWrite ? writeCutoff(key, limits) : limits.independentStopBy) * minute;
    const finish = Math.min(deadlineMs, ceiling, session.expiresAt - renewalHeadroom);
    need(now() >= admitted && finish > now() + 20_000, 'SESSION_OR_PHASE_CUTOFF');
    const minutePart = new Date(admitted).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    const exact = substitute(row.parameters, { ...bindings(), runUtcMinute: minutePart });
    need(isDeepStrictEqual(parameters, exact), 'REQUEST_PARAMETERS');
    if (isWrite) {
      need(!uncertainWrite, 'PREVIOUS_WRITE_UNCONFIRMED');
      need(gateWrite({ key, parameters: exact, previouslyChecked: new Set(previouslyChecked), observation, ceiling }) === true,
        'WRITE_GATE');
    }
    const ordinal = (counts.get(key) ?? 0) + 1;
    need(claimAttempt({ reviewSha256, key, ordinal, isWrite, attemptedAt: new Date(now()).toISOString() }) === true, 'SLOT');
    counts.set(key, ordinal);
    running = true;
    try {
      const response = await send({ service: row.service, action: row.action, parameters: exact, deadlineMs: finish });
      const after = readSession();
      need(after.generation === session.generation && after.expiresAt === session.expiresAt, 'SESSION_CHANGED');
      if (key === 'identity') {
        assertFirstOpenSharedTrialProfileIdentity(response);
        if (switching) renewalCount += 1;
        trustedGeneration = session.generation;
      }
      return response;
    } catch (error) {
      if (isWrite) uncertainWrite = true;
      throw error;
    } finally {
      running = false;
    }
  };
}
