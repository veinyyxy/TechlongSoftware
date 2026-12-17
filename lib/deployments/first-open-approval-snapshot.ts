import type { FirstOpenEnvironmentScope } from "../../ops/platform-hosting-v1/first-open-environment.ts";
import { canonicalJson, sha256Hex } from "./execution/hash.ts";
import { isFirstOpenDispatchSelection, type FirstOpenDispatchSelection } from "./execution/ecs-first-open-dispatch.ts";
import type { FirstOnboardingReview } from "./first-onboarding.ts";

export const LIFECYCLE_FIRST_OPEN_VERSION = "lifecycle/v1";
export const FIRST_OPEN_WRITE_WINDOW_MS = 3_600_000;

export function firstOpenApprovalScope(review: FirstOnboardingReview) {
  const { workspaceId, deploymentId, appInstanceId, environmentId, planHash, configurationHash, artifactRef } = review.payload.scope;
  return { jobId: review.jobId, workspaceId, deploymentId, appInstanceId, environmentId, planHash, configurationHash, artifactRef };
}

type Scope = ReturnType<typeof firstOpenApprovalScope>;
type SnapshotRow = FirstOpenDispatchSelection & Omit<Scope, "jobId" | "workspaceId" | "appInstanceId"> & {
  executionId: string;
  approvedAt: string | number;
  approvedScope: unknown;
  approvedScopeSha256: string;
  environmentBindingSha256: string;
  paymentArn?: string | null;
  paymentVersionId?: string | null;
};

const READ_LIFECYCLE_APPROVAL = `SELECT opened.id AS "executionId", opened.job_id AS "jobId", a.id AS "instanceId",
  a.workspace_id AS "workspaceId", opened.release_id AS "releaseId", opened.review_sha256 AS "reviewSha256",
  opened.approved_at AS "approvedAt", a.slug || '.' || e.base_domain AS hostname,
  d.id AS "deploymentId", e.id AS "environmentId", d.plan_hash AS "planHash", d.configuration_hash AS "configurationHash",
  d.artifact_ref AS "artifactRef", opened.approved_scope AS "approvedScope",
  opened.approved_scope_sha256 AS "approvedScopeSha256", opened.environment_binding_sha256 AS "environmentBindingSha256",
  opened.tenant_payment_arn AS "paymentArn", opened.tenant_payment_version_id AS "paymentVersionId"
  FROM public.first_open_executions opened JOIN public.app_instance_deployments d ON d.id = opened.deployment_id
  JOIN public.app_instances a ON a.id = opened.instance_id AND a.id = d.app_instance_id
  JOIN public.deployment_jobs j ON j.id = opened.job_id AND j.deployment_id = d.id
  JOIN public.deployment_environments e ON e.id = opened.environment_id AND e.id = d.environment_id AND e.cell_key = d.cell_key
  WHERE opened.id = $1 AND opened.superseded_at IS NULL
    AND opened.binding_version = '${LIFECYCLE_FIRST_OPEN_VERSION}' AND opened.dispatch_kind = 'web_child'
    AND e.id = $2 AND e.policy::jsonb->'firstOpenEnvironment' = $3::jsonb
    AND j.payload::jsonb#>'{scope,environment}' = $3::jsonb
    AND j.payload::jsonb#>>'{scope,releaseId}' = opened.release_id
    AND opened.artifact_ref = d.artifact_ref`;

/** Read and independently reproduce the immutable snapshot from current owned rows. */
export async function readLifecycleFirstOpenApproval(db: ApplicationDatabase, executionId: string, environment: FirstOpenEnvironmentScope) {
  if (!/^exec_[a-f0-9]{32}$/.test(executionId)) return null;
  const row = await db.prepare(READ_LIFECYCLE_APPROVAL).bind(executionId, environment.environmentId, canonicalJson(environment)).first<SnapshotRow>();
  if (!row || row.executionId !== executionId) return null;
  const { jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname, deploymentId, environmentId, planHash, configurationHash,
    artifactRef, approvedScope, approvedScopeSha256, environmentBindingSha256, paymentArn, paymentVersionId } = row;
  const selection = { jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname };
  if (!isFirstOpenDispatchSelection(selection, environment)) return null;
  const approvedAt = Number(row.approvedAt);
  const scope: Scope = { jobId, workspaceId, deploymentId, appInstanceId: instanceId, environmentId, planHash, configurationHash, artifactRef };
  if (!Number.isSafeInteger(approvedAt) || approvedAt <= 0 || environmentId !== environment.environmentId || artifactRef !== environment.tenantImage ||
    !/^dep_[a-f0-9]{24}$/.test(deploymentId) || ![planHash, configurationHash].every(value => /^[a-f0-9]{64}$/.test(value)) ||
    canonicalJson(scope) !== canonicalJson(approvedScope) || await sha256Hex(scope) !== approvedScopeSha256 ||
    await sha256Hex(environment) !== environmentBindingSha256) return null;
  if (Boolean(paymentArn) !== Boolean(paymentVersionId)) return null;
  return { ...selection, approvedAt, scope, approvedScopeSha256, environmentBindingSha256,
    ...(paymentArn && paymentVersionId && { payment: { arn: paymentArn, versionId: paymentVersionId } }) };
}
