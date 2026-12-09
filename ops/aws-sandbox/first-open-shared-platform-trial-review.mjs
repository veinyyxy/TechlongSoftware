import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256 = 'ada6d05463f15ed8cc5014bda2e4d0dc25fc33670d6a535e16c4713254ccbf56';

const evidenceRoot = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** This confirmation binds a local scope only. The live window and mutation approvals remain separate. */
export function readFirstOpenSharedPlatformTrialReview(digest) {
  if (digest !== FIRST_OPEN_SHARED_PLATFORM_TRIAL_REVIEW_SHA256) return null;
  try {
    const bytes = readFileSync(new URL('shared-trial-platform-only.confirmed.json', evidenceRoot));
    if (sha(bytes) !== digest) return null;
    const review = JSON.parse(bytes);
    if (review.schema !== 'techlong/t42-platform-only-trial-local-review/v1' || review.state !== 'LOCAL_SCOPE_USER_CONFIRMED' ||
      review.cell.mode !== 'LEAVE_ORIGINAL' || review.cell.writesMaximum !== 0 ||
      review.window.installationAuthorized !== false || review.window.startAt !== null || review.window.endAt !== null) return null;
    for (const { file, sha256 } of review.evidence) {
      if (!/^[a-z0-9-]+(?:\.[a-z]+)+$/.test(file) || sha(readFileSync(new URL(file, evidenceRoot))) !== sha256) return null;
    }
    return review;
  } catch {
    return null;
  }
}
