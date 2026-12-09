import { createFirstOpenRdsOnlyDispatch } from './first-open-rds-only-dispatch.mjs';
import { createFirstOpenRdsOnlyRenewal } from './first-open-rds-only-renewal.mjs';
import { firstOpenSharedTrialFreshPreflightHeadroomMs } from './first-open-shared-trial-profile-execution.mjs';

function need(condition, reason) {
  if (!condition) throw new Error(`T42_RDS_ONLY_RENEWING_DISPATCH_${reason}`);
}

/** Keep one approved dispatcher and allow its pinned native transport to advance only through verified renewal. */
export function createFirstOpenRdsOnlyRenewingDispatch({
  reviewBytes, approval, renewalReviewBytes, renewalApproval, outerProof, openedAt,
  previousAttempts, previousObservations, bindings, gateWrite, claimAttempt, claimRenewalAttempt, send, readSession, now = Date.now,
} = {}) {
  const renewal = createFirstOpenRdsOnlyRenewal({ reviewBytes: renewalReviewBytes, approval: renewalApproval,
    outerProof, openedAt, claimAttempt: claimRenewalAttempt, send, readSession, now });
  const outerProofDigest = outerProof.readbackSha256;
  let busy = false;
  let requestSession;

  function observedSession(options) {
    const actual = renewal.assertCurrent(options);
    need(requestSession && actual.generation === requestSession.generation && actual.expiresAt === requestSession.expiresAt,
      'REQUEST_SESSION_CHANGED');
    return actual;
  }

  const base = createFirstOpenRdsOnlyDispatch({ reviewBytes, approval, openedAt, previousAttempts, previousObservations,
    bindings, gateWrite, claimAttempt, now,
    readSession() {
      const actual = observedSession();
      // The original dispatcher tracks the same proved outer session while the native adapter checks the real generation.
      return { generation: outerProofDigest, expiresAt: actual.expiresAt };
    },
    async send(request) {
      observedSession({ deadlineMs: request.deadlineMs });
      try { return await send(request); }
      finally {
        observedSession();
        need(now() < request.deadlineMs, 'REQUEST_CUTOFF');
      }
    },
  });

  async function dispatch(key, parameters, { deadlineMs = Infinity, observation } = {}) {
    need(!busy, 'CONCURRENT_OPERATION');
    need(deadlineMs === Infinity || Number.isSafeInteger(deadlineMs), 'REQUEST_CUTOFF');
    busy = true;
    try {
      requestSession = renewal.assertCurrent();
      const cutoff = requestSession.expiresAt - firstOpenSharedTrialFreshPreflightHeadroomMs - 1;
      return await base(key, parameters, { deadlineMs: Math.min(deadlineMs, cutoff), observation });
    } finally {
      requestSession = undefined;
      busy = false;
    }
  }

  async function renew(options) {
    need(!busy, 'CONCURRENT_OPERATION');
    busy = true;
    try {
      const receipt = await renewal.renew(options);
      const actual = renewal.assertCurrent();
      need(actual.generation === receipt.generation && actual.expiresAt === receipt.expiresAt, 'RENEWAL_READBACK');
      return receipt;
    } finally {
      busy = false;
    }
  }

  return Object.freeze(Object.assign(dispatch, {
    renew, assertCurrent: renewal.assertCurrent, renewalUsage: renewal.usage, close: renewal.close,
  }));
}
