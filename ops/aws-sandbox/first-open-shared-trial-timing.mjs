import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256 } from './first-open-shared-platform-trial-review.mjs';

export const FIRST_OPEN_SHARED_DIRECT_ECR_TRIAL_SCOPE_SHA256 = '85396d66b6d64b6eb5601072e9b4e7c4758789323d51b56f84cd5e266bec5931';

const reviewRoot = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/', import.meta.url);
const scopePath = new URL('shared-trial-direct-ecr-local-review.json', reviewRoot);
const confirmationPath = new URL('shared-trial-direct-ecr-local-review.approved.json', reviewRoot);
const platformParentReviewSha256 = 'f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5';
const retentionHours = 24;
const minute = 60_000;
const hour = 60 * minute;
export const firstOpenSharedTrialMaximumMs = 2 * hour;
const disarmBudgetMs = 30 * minute;
const exitReadbackBudgetMs = 70 * minute;
const reviewedTimings = new WeakSet();
const legacy = Object.freeze({
  opensAt: '2026-11-28T00:00:00.000Z', freezeBy: '2026-11-28T00:20:00.000Z', submitBy: '2026-11-28T00:50:00.000Z',
  exitBy: '2026-11-28T01:30:00.000Z', closesAt: '2026-11-28T02:00:00.000Z', latestExpiry: '2026-11-29T02:00:00.000Z',
  retentionHours, directEcr: false,
});

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const localOffset = value => typeof value === 'string' ? value.match(/[+-]\d\d:\d\d$/)?.[0] : undefined;
function canonicalUtc(value) {
  if (typeof value !== 'string') return NaN;
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString() === value ? instant : NaN;
}

export function firstOpenSharedTrialPhaseWindow(opensAt, closesAt = opensAt + firstOpenSharedTrialMaximumMs) {
  if (!Number.isSafeInteger(opensAt) || !Number.isSafeInteger(closesAt) ||
      closesAt - opensAt > firstOpenSharedTrialMaximumMs) return null;
  const submitBy = closesAt - exitReadbackBudgetMs;
  const freezeAt = submitBy - disarmBudgetMs;
  return freezeAt > opensAt ? { opensAt, freezeAt, submitBy, closesAt } : null;
}

export function matchesFirstOpenSharedTrialPhaseWindow(window) {
  if (!Number.isSafeInteger(window?.closesAt)) return false;
  const expected = firstOpenSharedTrialPhaseWindow(window.opensAt, window.closesAt);
  return expected !== null && window.freezeAt === expected.freezeAt && window.submitBy === expected.submitBy;
}

function readHistoricalTiming() {
  const trialScopeSha256 = FIRST_OPEN_SHARED_DIRECT_ECR_TRIAL_SCOPE_SHA256;
  try {
    const bytes = readFileSync(scopePath);
    if (sha(bytes) !== trialScopeSha256) return null;
    const scope = JSON.parse(bytes);
    const { candidateWindow: window, images, evidence } = scope;
    const confirmation = JSON.parse(readFileSync(confirmationPath));
    const confirmed = confirmation.confirmed?.trialWindowCandidate;
    const readOnly = confirmation.confirmed?.readOnly;
    if (scope.state !== 'LOCAL_REVIEW_NO_CLOUD_AUTHORIZATION' || window.isApproved !== false ||
      confirmation.scopeSha256 !== trialScopeSha256 || confirmation.state !== 'USER_CONFIRMED' ||
      confirmed?.executionAuthorized !== false || confirmed.opensUtc !== window.openUtc || confirmed.closesUtc !== window.closeUtc ||
      readOnly?.opensUtc !== window.preReadOpenUtc || readOnly?.closesUtc !== window.preReadCloseUtc ||
      readOnly?.maximumAwsRequests !== scope.readOnlyCandidate.maximumAwsRequests ||
      !(Date.parse(confirmation.recordedAtUtc) >= Date.parse(scope.reviewedAtUtc) &&
        Date.parse(confirmation.recordedAtUtc) < Date.parse(window.preReadOpenUtc))) return null;
    if (window.timeZone !== 'America/Winnipeg' || window.budgetUsd !== 5 ||
      window.maximumTrialRetentionHoursAfterVerifiedExit !== retentionHours ||
      Date.parse(window.closeUtc) - Date.parse(window.openUtc) !== 2 * hour ||
      Date.parse(window.freezeByUtc) - Date.parse(window.openUtc) !== 20 * minute ||
      Date.parse(window.retireSubmitByUtc) - Date.parse(window.openUtc) !== 50 * minute ||
      Date.parse(window.maximumExpiryUtc) - Date.parse(window.closeUtc) !== retentionHours * hour ||
      Date.parse(window.scanDatabaseFreshUntilUtc) < Date.parse(window.closeUtc)) return null;

    const preservedImages = [
      ['techlong-sandbox-platform-web', images.platform, 'first-real-ecr-release.platform-readback-retry.result.json'],
      ['techlong-sandbox-speedfeast', images.tenant, 'tenant-sandbox-high-release.readback.result.json'],
    ].map(([repositoryName, imageDigest, receipt]) => {
      const receiptSha256 = evidence.find(row => row.file.endsWith('/' + receipt))?.sha256;
      if (!/^sha256:[a-f0-9]{64}$/.test(imageDigest) || !/^[a-f0-9]{64}$/.test(receiptSha256) ||
        sha(readFileSync(new URL(receipt, reviewRoot))) !== receiptSha256) throw Error('TRIAL_ECR_RECEIPT');
      return Object.freeze({ registryId: scope.source.accountId, repositoryName, imageDigest, receiptSha256 });
    });
    const timing = Object.freeze({ opensAt: window.openUtc, freezeBy: window.freezeByUtc, submitBy: window.retireSubmitByUtc,
      exitBy: window.freezeByUtc, closesAt: window.closeUtc, latestExpiry: window.maximumExpiryUtc,
      retentionHours, directEcr: true, trialScopeSha256, preservedImages: Object.freeze(preservedImages) });
    return { timing, scanEvidenceThroughUtc: window.scanDatabaseFreshUntilUtc };
  } catch {
    return null;
  }
}

/** Bind a Platform-only review to its clock and preserved release inputs. This conveys no execution authority. */
export function bindFirstOpenSharedTrialTiming({ reviewBytes, reviewSha256 } = {}) {
  if (!(reviewBytes instanceof Uint8Array) || !isDigest(reviewSha256) || sha(reviewBytes) !== reviewSha256) return null;
  let review;
  try { review = JSON.parse(Buffer.from(reviewBytes).toString('utf8')); }
  catch { return null; }
  if (review?.schema !== 'techlong/t42-platform-trial-window-review/v1' || review.state !== 'PENDING_EXACT_TRIAL_APPROVAL' ||
      review.parentReviewSha256 !== platformParentReviewSha256 ||
      review.platformOnlyReviewSha256 !== FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256 ||
      !isDigest(review.preflightReviewSha256) || review.budgetUsd !== 5 ||
      review.retentionMaxHoursAfterVerifiedExit !== retentionHours || review.installationAuthorized !== false) return null;
  const { opensAt, freezeAt, submitBy, closesAt } = review.windowUtc ?? {};
  const [opened, frozen, submit, closed] = [opensAt, freezeAt, submitBy, closesAt].map(canonicalUtc);
  const offset = localOffset(review.opensAtLocal);
  if (!offset || offset !== localOffset(review.recordedAtLocal) || Date.parse(review.opensAtLocal) !== opened ||
      !(Date.parse(review.recordedAtLocal) < opened) ||
      !matchesFirstOpenSharedTrialPhaseWindow({ opensAt: opened, freezeAt: frozen, submitBy: submit, closesAt: closed })) return null;
  const previous = readHistoricalTiming();
  if (!previous || !(closed < Date.parse(previous.scanEvidenceThroughUtc))) return null;
  const timing = Object.freeze({ opensAt, freezeBy: freezeAt, submitBy, closesAt, exitBy: freezeAt,
    latestExpiry: new Date(closed + retentionHours * hour).toISOString(), retentionHours, directEcr: true,
    platformOnly: true, platformOnlyReviewSha256: review.platformOnlyReviewSha256, trialScopeSha256: reviewSha256,
    parentTrialScopeSha256: previous.timing.trialScopeSha256, preservedImages: previous.timing.preservedImages });
  reviewedTimings.add(timing);
  return timing;
}

/** Resolve a historical window or a branded window for the exact same scope. */
export function resolveFirstOpenSharedTrialTiming(trialScopeSha256, trialTiming) {
  if (trialTiming !== undefined) {
    return reviewedTimings.has(trialTiming) && trialTiming.trialScopeSha256 === trialScopeSha256 ? trialTiming : null;
  }
  if (trialScopeSha256 === undefined) return legacy;
  if (trialScopeSha256 !== FIRST_OPEN_SHARED_DIRECT_ECR_TRIAL_SCOPE_SHA256) return null;
  return readHistoricalTiming()?.timing ?? null;
}
