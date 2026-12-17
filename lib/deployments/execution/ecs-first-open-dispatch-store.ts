import { eligibleFirstOpenEnvironment, FIRST_ONBOARDING_HOLD_AT, FIRST_ONBOARDING_PREFIX } from "../first-onboarding.ts";
import { firstOpenTaskDefinitionArnPattern, isFirstOpenDispatchSelection,
  type FirstOpenDispatchSelection, type FirstOpenDispatchState, type FirstOpenDispatchStore } from "./ecs-first-open-dispatch.ts";
import { FIRST_OPEN_BASELINE_BINDING } from "./first-onboarding-baseline-versions.ts";
import { isFirstOpenExecutionId } from "./ecs-first-open.ts";
import { canonicalJson } from "./hash.ts";
import type { FirstOpenEnvironmentScope } from "../../../ops/platform-hosting-v1/first-open-environment.ts";
import { FIRST_OPEN_WRITE_WINDOW_MS, LIFECYCLE_FIRST_OPEN_VERSION } from "../first-open-approval-snapshot.ts";

const dispatchableAttempt = (lifecycle: boolean) => lifecycle ?
  "job.max_attempts BETWEEN 1 AND 20 AND job.attempts = job.max_attempts - 1" : "job.attempts = 0 AND job.max_attempts = 1";

function reserveStatement(child: boolean, bound = false, lifecycle = false) {
  const mode = child ? "execution.dispatch_kind = 'web_child'" : "execution.dispatch_kind IS NULL";
  const host = child ? ", dispatch_host_task_arn = $9, dispatch_host_task_definition_arn = $10" : "";
  return `WITH eligible AS MATERIALIZED (
  SELECT execution.id, execution.approved_at
  FROM first_open_executions execution
  JOIN users actor ON actor.id = execution.approved_by AND actor.status = 'active' AND actor.is_platform_admin = 1
  JOIN app_instances instance ON instance.id = execution.instance_id
  JOIN app_instance_deployments deployment ON deployment.id = execution.deployment_id
    AND deployment.app_instance_id = instance.id AND deployment.subscription_id = instance.subscription_id
    AND deployment.purchase_order_id = execution.purchase_order_id AND deployment.artifact_ref = execution.artifact_ref
  JOIN deployment_jobs job ON job.id = execution.job_id AND job.deployment_id = deployment.id
  ${bound ? "JOIN deployment_environments e ON e.id = deployment.environment_id" : ""}
  ${lifecycle ? `JOIN subscriptions subscription ON subscription.id = instance.subscription_id AND subscription.workspace_id = instance.workspace_id
    AND subscription.product_id = instance.product_id` : ""}
  JOIN subscription_purchase_orders purchase ON purchase.id = execution.purchase_order_id
    AND purchase.subscription_id = instance.subscription_id AND purchase.workspace_id = instance.workspace_id
  JOIN payment_records payment ON payment.id = purchase.payment_record_id
    AND payment.subscription_id = purchase.subscription_id AND payment.workspace_id = purchase.workspace_id
  JOIN first_open_execution_events approval ON approval.execution_id = execution.id AND approval.sequence = 1
    AND approval.step = 'approval' AND approval.status = 'completed' AND approval.at = execution.approved_at
  WHERE execution.id = $1 AND execution.dispatch_started_at IS NULL AND execution.job_id <> $2
    AND ${mode}${lifecycle ? " AND execution.superseded_at IS NULL" : ""}
    AND ($3::text IS NULL OR (
      job.id = $3 AND instance.id = $4 AND instance.workspace_id = $5
      AND execution.release_id = $6 AND execution.review_sha256 = $7
      AND instance.slug || ${bound ? "'.' || e.base_domain" : "'.sandbox.techlong.cloud'"} = $8
    ))
    AND instance.status = 'pending' AND instance.provisioning_source = 'payment_success'
    AND instance.provisioned_at IS NULL AND instance.access_url = ''
    AND deployment.status = 'planned' AND deployment.mode = ${bound ? "e.kind" : "'aws_sandbox'"}
    ${bound ? `AND ${eligibleFirstOpenEnvironment("(($11::text)::jsonb)")}
      AND job.payload::jsonb#>'{scope,environment}'=($11::text)::jsonb AND deployment.cell_key=e.cell_key` : ""}
    ${lifecycle ? `AND execution.binding_version = '${LIFECYCLE_FIRST_OPEN_VERSION}' AND execution.environment_id = e.id
      AND e.admission_state = 'open'
      AND execution.environment_binding_sha256 = encode(sha256(convert_to($11::text, 'UTF8')), 'hex')
      AND execution.approved_scope = jsonb_build_object('jobId', job.id, 'workspaceId', instance.workspace_id,
        'deploymentId', deployment.id, 'appInstanceId', instance.id, 'environmentId', e.id,
        'planHash', deployment.plan_hash, 'configurationHash', deployment.configuration_hash, 'artifactRef', deployment.artifact_ref)
      AND subscription.status = 'active' AND subscription.current_period_start <= execution.approved_at
      AND subscription.current_period_end > (extract(epoch FROM clock_timestamp()) * 1000)::bigint
      AND purchase.provider_payment_id = payment.provider_payment_id AND purchase.amount = payment.amount
      AND purchase.currency = payment.currency AND purchase.provider = payment.provider` : ""}
    AND purchase.status = 'paid' AND purchase.completed_at IS NOT NULL
    AND payment.status = 'paid' AND payment.paid_at IS NOT NULL
    AND job.job_type = 'apply' AND job.dedupe_key = '${FIRST_ONBOARDING_PREFIX}' || instance.id
    AND job.payload::jsonb #>> '{scope,releaseId}' = execution.release_id
    AND job.status = 'pending' AND ${dispatchableAttempt(lifecycle)}
    AND job.available_at = ${FIRST_ONBOARDING_HOLD_AT} AND job.lease_owner IS NULL AND job.lease_token IS NULL
    AND job.lease_expires_at IS NULL AND job.completed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM first_open_execution_events event WHERE event.execution_id = execution.id AND event.sequence > 1)
  FOR SHARE OF instance, deployment, job, purchase, payment${bound ? ",e" : ""}${lifecycle ? ",subscription" : ""}
), timed AS MATERIALIZED (
  SELECT eligible.*, (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS at FROM eligible
), reserved AS (
  UPDATE first_open_executions execution SET dispatch_token = execution.id, dispatch_started_at = timed.at${host}
  FROM timed WHERE execution.id = timed.id AND execution.dispatch_started_at IS NULL AND ${mode}${lifecycle ? " AND execution.superseded_at IS NULL" : ""}
    AND ($3::text IS NULL OR (
      execution.job_id = $3 AND execution.instance_id = $4
      AND execution.release_id = $6 AND execution.review_sha256 = $7
    ))
    AND timed.at >= timed.approved_at AND timed.at < timed.approved_at + ${FIRST_OPEN_WRITE_WINDOW_MS}
  RETURNING execution.id, execution.dispatch_started_at
)
INSERT INTO first_open_execution_events (execution_id, sequence, step, status, at)
SELECT id, 2, 'task_start', 'started', dispatch_started_at FROM reserved RETURNING execution_id`;
}

const RESERVE = reserveStatement(false);
const RESERVE_CHILD = reserveStatement(true);
const RESERVE_BOUND_CHILD = reserveStatement(true, true);
const RESERVE_LIFECYCLE_CHILD = reserveStatement(true, true, true);

const RECORD_RESULT = `WITH observed AS MATERIALIZED (
  SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS at
), completed AS (
  UPDATE first_open_executions execution SET dispatch_outcome = $2, dispatch_task_arn = $3, dispatch_task_definition_arn = $4
  FROM observed
  WHERE execution.id = $1 AND execution.dispatch_token = execution.id AND execution.dispatch_outcome IS NULL
    AND execution.dispatch_kind IS NULL
    AND observed.at >= execution.dispatch_started_at
    AND EXISTS (SELECT 1 FROM first_open_execution_events event WHERE event.execution_id = execution.id
      AND event.sequence = 2 AND event.step = 'task_start' AND event.status = 'started' AND event.at = execution.dispatch_started_at)
  RETURNING execution.id, execution.dispatch_outcome, observed.at
)
INSERT INTO first_open_execution_events (execution_id, sequence, step, status, at, error_code)
SELECT id, 3, 'task_start', CASE WHEN dispatch_outcome = 'acknowledged' THEN 'completed' ELSE dispatch_outcome END, at,
  CASE WHEN dispatch_outcome = 'unknown' THEN 'RESULT_UNCONFIRMED' END
FROM completed RETURNING execution_id`;

const READ = `SELECT coalesce(dispatch_outcome, 'waiting') AS status, dispatch_task_arn AS "taskArn"
  FROM first_open_executions WHERE id = $1 AND dispatch_kind IS NULL`;

export function createFirstOpenDispatchStore(db: ApplicationDatabase): FirstOpenDispatchStore {
  return {
    async begin(executionId, selection) {
      if (selection !== undefined && !isFirstOpenDispatchSelection(selection)) return false;
      return Boolean(await db.prepare(RESERVE).bind(executionId, FIRST_OPEN_BASELINE_BINDING.jobId,
        selection?.jobId ?? null, selection?.instanceId ?? null, selection?.workspaceId ?? null,
        selection?.releaseId ?? null, selection?.reviewSha256 ?? null, selection?.hostname ?? null).first<{ execution_id: string }>());
    },
    async finish(executionId, outcome, taskDefinitionArn) {
      if (taskDefinitionArn !== undefined) {
        const scope = typeof taskDefinitionArn === "string" && firstOpenTaskDefinitionArnPattern.exec(taskDefinitionArn)?.[1];
        if (!scope || outcome.status !== "acknowledged" || !outcome.taskArn.startsWith(scope + ":task/")) return false;
      }
      return Boolean(await db.prepare(RECORD_RESULT).bind(executionId, outcome.status, outcome.taskArn, taskDefinitionArn ?? null)
        .first<{ execution_id: string }>());
    },
    read(executionId) {
      return db.prepare(READ).bind(executionId).first<FirstOpenDispatchState>();
    },
  };
}

export type FirstOpenChildHost = Readonly<{ taskArn: string; taskDefinitionArn: string }>;
export type FirstOpenChildDispatchOutcome = { status: "acknowledged"; pid: number; tokenSha256: string }
  | { status: "failed" | "unknown" };
export type FirstOpenChildExit = { pid: number; tokenSha256: string; code: number | null; signal: string | null };

const CHILD_IDENTITY = `execution.id = $1 AND execution.dispatch_kind = 'web_child'
  AND execution.dispatch_token = execution.id AND execution.dispatch_host_task_arn = $2
  AND execution.dispatch_host_task_definition_arn = $3`;

const recordChildResult = (lifecycle: boolean) => `WITH observed AS MATERIALIZED (
  SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS at
), completed AS (
  UPDATE first_open_executions execution
  SET dispatch_outcome = $4, dispatch_child_pid = $5, dispatch_child_token_sha256 = $6
  FROM observed WHERE ${CHILD_IDENTITY} AND execution.dispatch_outcome IS NULL${lifecycle ? " AND execution.superseded_at IS NULL" : ""}
    AND observed.at >= execution.dispatch_started_at
    AND EXISTS (SELECT 1 FROM deployment_jobs job WHERE job.id = execution.job_id
      AND job.deployment_id = execution.deployment_id
      AND ($4 <> 'acknowledged' OR (job.status = 'pending' AND ${dispatchableAttempt(lifecycle)}
        AND job.available_at = ${FIRST_ONBOARDING_HOLD_AT} AND job.lease_owner IS NULL
        AND job.lease_token IS NULL AND job.lease_expires_at IS NULL AND job.completed_at IS NULL
        AND observed.at < execution.approved_at + 3600000)))
    AND EXISTS (SELECT 1 FROM first_open_execution_events event WHERE event.execution_id = execution.id
      AND event.sequence = 2 AND event.step = 'task_start' AND event.status = 'started' AND event.at = execution.dispatch_started_at)
  RETURNING execution.id, execution.dispatch_outcome, observed.at
)
INSERT INTO first_open_execution_events (execution_id, sequence, step, status, at, error_code)
SELECT id, 3, 'task_start', CASE WHEN dispatch_outcome = 'acknowledged' THEN 'completed' ELSE dispatch_outcome END, at,
  CASE WHEN dispatch_outcome = 'unknown' THEN 'RESULT_UNCONFIRMED'
    WHEN dispatch_outcome = 'failed' THEN 'CHILD_PROCESS_CREATION_FAILED' END
FROM completed RETURNING execution_id`;
const RECORD_CHILD_RESULT = recordChildResult(false);
const RECORD_LIFECYCLE_CHILD_RESULT = recordChildResult(true);

const RECORD_CHILD_EXIT = `WITH observed AS MATERIALIZED (
  SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS at
)
UPDATE first_open_executions execution
SET dispatch_child_exit_at = observed.at, dispatch_child_exit_code = $6, dispatch_child_exit_signal = $7
FROM observed WHERE ${CHILD_IDENTITY} AND execution.dispatch_outcome = 'acknowledged'
  AND execution.dispatch_child_pid = $4 AND execution.dispatch_child_token_sha256 = $5
  AND execution.dispatch_child_exit_at IS NULL
  AND EXISTS (SELECT 1 FROM first_open_execution_events event WHERE event.execution_id = execution.id
    AND event.sequence = 3 AND event.step = 'task_start' AND event.status = 'completed' AND event.at <= observed.at)
RETURNING execution.id AS execution_id`;

function validChildHost(host: FirstOpenChildHost) {
  const taskDefinition = firstOpenTaskDefinitionArnPattern.exec(host.taskDefinitionArn);
  const taskArn = /^(arn:aws:ecs:[a-z0-9-]+:[0-9]{12}):task\/[A-Za-z0-9_-]{1,255}\/[0-9a-f]{32}$/.exec(host.taskArn);
  return taskDefinition !== null && taskArn !== null && taskDefinition[1] === taskArn[1];
}

function validProcessProof(pid: number, tokenSha256: string) {
  return Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff && /^[a-f0-9]{64}$/.test(tokenSha256);
}

export function createFirstOpenChildDispatchStore(db: ApplicationDatabase, environment?: FirstOpenEnvironmentScope, { lifecycle = false } = {}) {
  const matches = (executionId: string, host: FirstOpenChildHost) => isFirstOpenExecutionId(executionId) && validChildHost(host) &&
    (!environment || (host.taskArn.slice(0, -33) === environment.webClusterArn.replace(":cluster/", ":task/") &&
      host.taskDefinitionArn.slice(0, host.taskDefinitionArn.lastIndexOf(":")) ===
        `arn:aws:ecs:${environment.region}:${environment.account}:task-definition/${environment.webTaskFamily}`));
  return {
    async begin(executionId: string, host: FirstOpenChildHost, selection?: FirstOpenDispatchSelection) {
      if (!matches(executionId, host) || lifecycle && (!environment || !selection) ||
        (selection !== undefined && !isFirstOpenDispatchSelection(selection, environment))) return false;
      return Boolean(await db.prepare(lifecycle ? RESERVE_LIFECYCLE_CHILD : environment ? RESERVE_BOUND_CHILD : RESERVE_CHILD).bind(executionId, FIRST_OPEN_BASELINE_BINDING.jobId,
        selection?.jobId ?? null, selection?.instanceId ?? null, selection?.workspaceId ?? null,
        selection?.releaseId ?? null, selection?.reviewSha256 ?? null, selection?.hostname ?? null, host.taskArn, host.taskDefinitionArn,
        ...(environment ? [canonicalJson(environment)] : []))
        .first<{ execution_id: string }>());
    },
    async finish(executionId: string, host: FirstOpenChildHost, outcome: FirstOpenChildDispatchOutcome) {
      if (!matches(executionId, host)) return false;
      if (outcome.status === "acknowledged" ? !validProcessProof(outcome.pid, outcome.tokenSha256) :
        outcome.status !== "failed" && outcome.status !== "unknown") return false;
      return Boolean(await db.prepare(lifecycle ? RECORD_LIFECYCLE_CHILD_RESULT : RECORD_CHILD_RESULT)
        .bind(executionId, host.taskArn, host.taskDefinitionArn, outcome.status,
        outcome.status === "acknowledged" ? outcome.pid : null, outcome.status === "acknowledged" ? outcome.tokenSha256 : null)
        .first<{ execution_id: string }>());
    },
    async recordExit(executionId: string, host: FirstOpenChildHost, exit: FirstOpenChildExit) {
      if (!matches(executionId, host) || !validProcessProof(exit.pid, exit.tokenSha256) ||
        (exit.code !== null && (!Number.isInteger(exit.code) || exit.code < 0 || exit.code > 0x7fffffff || exit.signal !== null)) ||
        (exit.signal !== null && !/^SIG[A-Z0-9]{1,20}$/.test(exit.signal))) return false;
      return Boolean(await db.prepare(RECORD_CHILD_EXIT).bind(executionId, host.taskArn, host.taskDefinitionArn,
        exit.pid, exit.tokenSha256, exit.code, exit.signal).first<{ execution_id: string }>());
    },
  };
}
