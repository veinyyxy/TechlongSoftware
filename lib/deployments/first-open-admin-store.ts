import { randomUUID } from "node:crypto";
import { stableId } from "../domain/ids.ts";
import { FIRST_OPEN_BASELINE_BINDING } from "./execution/first-onboarding-baseline-versions.ts";
import { canonicalJson, sha256Hex } from "./execution/hash.ts";
import { firstOpenApprovalScope, LIFECYCLE_FIRST_OPEN_VERSION } from "./first-open-approval-snapshot.ts";
import {
  FIRST_ONBOARDING_HOLD_AT, FIRST_ONBOARDING_PREFIX, SELECT_FIRST_ONBOARDING, loadFirstOnboardingReview,
  type FirstOnboardingReview, type FirstOnboardingReviewRow,
} from "./first-onboarding.ts";
import type { SoftwareRelease } from "./releases/contract.ts";
import { readFirstOpenPaymentPin, type FirstOpenPaymentMode, type FirstOpenPaymentPin } from "./first-open-payment-pin.ts";

export type FirstOpenStep = "approval" | "task_start" | "database_initialization" | "api_deployment" | "self_check" | "activation";
export type FirstOpenStatus = "waiting" | "running" | "failed" | "unknown" | "succeeded";

export interface FirstOpenExecutionView {
  id: string;
  status: FirstOpenStatus;
  step: FirstOpenStep;
  approvedAt: number;
}

export interface FirstOpenLogEvent {
  step: FirstOpenStep;
  status: "started" | "completed" | "failed" | "unknown";
  at: number;
  errorCode: string | null;
  reason: string | null;
}

export interface FirstOpenInstanceSummary {
  instanceId: string;
  eligible: boolean;
  execution: FirstOpenExecutionView | null;
  waitingForTenantPayment?: true;
}

export interface FirstOpenInstanceView extends FirstOpenInstanceSummary {
  events: FirstOpenLogEvent[];
  /** Present only when the caller requested the exact approved execution. */
  dispatch?: FirstOpenDispatchObservation;
}

export type FirstOpenDispatchObservation = {
  state: "reservation_not_observed" | "reserved" | "acknowledged" | "failed" | "result_unknown" | "inconsistent";
  reservedAt: number | null;
  taskArn: string | null;
  mode?: "web_child";
  hostTaskArn?: string | null;
  childPid?: number | null;
  childExit?: { at: number; code: number | null; signal: string | null } | null;
};

export interface FirstOpenApprovalOptions {
  databaseProfile: "full_password";
  dispatchKind?: "web_child";
  environment?: NonNullable<FirstOnboardingReviewRow["environment"]>;
  lifecycle?: true;
  tenantPaymentMode?: FirstOpenPaymentMode;
  verifyTenantPayment?(workspaceId: string, pin: FirstOpenPaymentPin): Promise<boolean>;
  reviewCheck?(review: FirstOnboardingReview): void;
  afterCommit(executionId: string): Promise<void>;
}

export class FirstOpenPaymentConfigurationRequired extends Error {
  constructor() { super("TENANT_PAYMENT_CONFIGURATION_REQUIRED"); }
}

type PaymentEnvironment = Pick<FirstOpenApprovalOptions, "environment" | "tenantPaymentMode">;

export interface FirstOpenAdminStore {
  approve(instanceId: string, actorId: string, options?: FirstOpenApprovalOptions): Promise<FirstOpenExecutionView | null>;
  read(instanceId: string, actorId: string, executionId?: string): Promise<FirstOpenInstanceView | null>;
  listSummaries(instanceIds: readonly string[], actorId: string): Promise<FirstOpenInstanceSummary[]>;
}

const publicFailureReasons = {
  AccessDenied: "执行身份无权操作目标资源。",
  TENANT_CAPACITY_UNAVAILABLE: "当前环境没有可用租户容量，尚未开始创建租户资源。",
  TENANT_PAYMENT_CONFIGURATION_REQUIRED: "本租户授权的收款配置缺失或已变更。",
  TENANT_PAYMENT_PREWRITE_REQUIRED: "租户收款授权变更，开通已在创建资源前停止。",
  CHILD_PROCESS_CREATION_FAILED: "无法启动开通子进程。",
  DATABASE_INITIALIZATION_FAILED: "数据库初始化失败。",
  API_DEPLOYMENT_FAILED: "API 部署失败。",
  SELF_CHECK_FAILED: "技术自检失败。",
  ACTIVATION_FAILED: "实例激活失败。",
  RESULT_UNCONFIRMED: "操作结果尚未确认。",
} as const;

const paidOrderMatches = `purchase.workspace_id = instance.workspace_id AND purchase.product_id = instance.product_id
  AND purchase.subscription_id = instance.subscription_id AND purchase.template_version_id = instance.template_version_id
  AND purchase.configuration_snapshot::jsonb = instance.configuration_snapshot::jsonb
  AND purchase.order_type = 'new_subscription' AND purchase.status = 'paid' AND purchase.completed_at IS NOT NULL
  AND payment.workspace_id = purchase.workspace_id AND payment.subscription_id = purchase.subscription_id
  AND payment.status = 'paid' AND payment.paid_at IS NOT NULL AND payment.amount = purchase.amount
  AND payment.currency = purchase.currency AND payment.provider = purchase.provider
  AND payment.provider_payment_id = purchase.provider_payment_id`;

function heldApprovalTarget(lock: boolean) {
  return `SELECT reviewed.*, purchase.id AS "purchaseOrderId"
  FROM (${SELECT_FIRST_ONBOARDING}${lock ? " FOR SHARE OF j,d,a,s,w,e" : ""}) reviewed
  JOIN app_instances instance ON instance.id = reviewed."appInstanceId"
  JOIN app_instance_deployments deployment ON deployment.id = reviewed.deployment->>'id'
  JOIN subscription_purchase_orders purchase ON purchase.id = deployment.purchase_order_id
  JOIN payment_records payment ON payment.id = purchase.payment_record_id
  JOIN users actor ON actor.id = $3 AND actor.status = 'active' AND actor.is_platform_admin = 1
  WHERE instance.id = $2 AND ${paidOrderMatches} AND purchase.plan_id = reviewed."planId"
    AND reviewed."instancePendingFirstOpen" AND reviewed."subscriptionActiveAndCurrent"
    AND reviewed."scopeStillEligible" AND reviewed."noOtherDeploymentOrTenantGeneration"
  ${lock ? "FOR SHARE OF purchase,payment,actor" : ""}`;
}

const READ_RELEASE = `SELECT document || jsonb_build_object('status', status) AS document
  FROM deployment_release.releases WHERE id = $1 AND status = 'ecr_verified' AND component = 'tenant_api'
    AND product_id = document->>'productId'`;

type ApprovalTarget = FirstOnboardingReviewRow & { purchaseOrderId: string };

// Conflicting clicks leave the winning execution and original audit time intact.
// The caller reads persisted progress from a fresh statement within the same transaction.
function registerApprovalStatement(child: boolean, lifecycle = false) {
  const snapshotColumns = lifecycle ? ", binding_version, environment_id, environment_binding_sha256, approved_scope, approved_scope_sha256, tenant_payment_arn, tenant_payment_version_id" : "";
  const snapshotValues = lifecycle ? `, '${LIFECYCLE_FIRST_OPEN_VERSION}', "environmentId", $10, $8::jsonb, $9, $12, $13` : "";
  const checkedSnapshot = lifecycle ? `
      AND target.environment = ($11::text)::jsonb
      AND $9 = encode(sha256(convert_to($8::text, 'UTF8')), 'hex')
      AND $10 = encode(sha256(convert_to($11::text, 'UTF8')), 'hex')
      AND $8::jsonb = jsonb_build_object('jobId', target.job->>'id', 'workspaceId', target."workspaceId",
        'deploymentId', target.deployment->>'id', 'appInstanceId', target."appInstanceId", 'environmentId', target."environmentId",
        'planHash', target.deployment->>'planHash', 'configurationHash', target.deployment->>'configurationHash', 'artifactRef', target.deployment->>'artifactRef')
      AND EXISTS (SELECT 1 FROM deployment_environments current_environment
        WHERE current_environment.id = target."environmentId" AND current_environment.admission_state = 'open')
      AND (($14::text = 'test' AND $12::text IS NULL AND $13::text IS NULL)
        OR ($14::text = 'tenant-authorized' AND EXISTS (
          SELECT FROM public.read_current_tenant_payment_authorization(target."environmentId", target."workspaceId",
            floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint) authorized
          WHERE authorized.arn = $12 AND authorized.version_id = $13)))` : "";
  return `WITH target AS MATERIALIZED (${heldApprovalTarget(true)}),
  exact AS MATERIALIZED (
    SELECT target.*, (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS approved_at
    FROM target JOIN deployment_release.releases release ON release.id = target.job #>> '{payload,scope,releaseId}'
    WHERE release.status = 'ecr_verified' AND release.component = 'tenant_api'
      AND release.product_id = release.document->>'productId'
      AND release.document || jsonb_build_object('status', release.status) = $7::jsonb
      AND jsonb_build_object('configuration', target.configuration, 'desiredPlan', target."desiredPlan",
        'deployment', target.deployment, 'job', target.job, 'purchaseOrderId', target."purchaseOrderId") = $6::jsonb
      ${checkedSnapshot}
    FOR SHARE OF release
  ), inserted AS (
    INSERT INTO first_open_executions
      (id, instance_id, job_id, deployment_id, purchase_order_id, release_id, artifact_ref, review_sha256, approved_by, approved_at${child ? ", dispatch_kind" : ""}${snapshotColumns})
    SELECT $4, "appInstanceId", job->>'id', deployment->>'id', "purchaseOrderId", job #>> '{payload,scope,releaseId}',
      deployment->>'artifactRef', $5, $3, approved_at${child ? ", 'web_child'" : ""}${snapshotValues} FROM exact
    ON CONFLICT ${lifecycle ? "(instance_id) WHERE superseded_at IS NULL " : ""}DO NOTHING RETURNING id, approved_at
  )
  INSERT INTO first_open_execution_events (execution_id, sequence, step, status, at)
  SELECT id, 1, 'approval', 'completed', approved_at FROM inserted`;
}

const REGISTER_APPROVAL = registerApprovalStatement(false);
const REGISTER_CHILD_APPROVAL = registerApprovalStatement(true);
const REGISTER_LIFECYCLE_APPROVAL = registerApprovalStatement(true, true);

const summaryColumns = (lifecycle: boolean) => `instance.id AS "instanceId", instance.workspace_id AS "workspaceId",
  ((opened.id IS NULL${lifecycle ? " OR public.first_open_payment_retryable(opened.id)" : ""}) AND instance.status = 'pending'
  AND instance.provisioning_source = 'payment_success' AND instance.provisioned_at IS NULL AND instance.access_url = ''
  AND EXISTS (
    SELECT 1 FROM app_instance_deployments deployment
    JOIN deployment_jobs job ON job.deployment_id = deployment.id
    JOIN subscription_purchase_orders purchase ON purchase.id = deployment.purchase_order_id
    JOIN payment_records payment ON payment.id = purchase.payment_record_id
    WHERE deployment.app_instance_id = instance.id AND deployment.status = 'planned' AND deployment.mode IN ('aws_sandbox','aws_production')
      AND deployment.subscription_id = instance.subscription_id AND ${paidOrderMatches}
      AND job.dedupe_key = '${FIRST_ONBOARDING_PREFIX}' || instance.id AND job.id <> '${FIRST_OPEN_BASELINE_BINDING.jobId}'
      AND job.job_type = 'apply' AND job.available_at = ${FIRST_ONBOARDING_HOLD_AT}
      AND (${lifecycle ? "public.first_open_payment_retryable(opened.id) OR " : ""}
        (job.status = 'pending' AND ${lifecycle ? "job.attempts = job.max_attempts - 1" : "job.attempts = 0 AND job.max_attempts = 1"}
          AND job.lease_owner IS NULL AND job.lease_token IS NULL AND job.lease_expires_at IS NULL AND job.completed_at IS NULL))
  )) AS eligible, opened.id AS "executionId", opened.approved_at AS "approvedAt",
  opened.dispatch_kind AS "dispatchKind", opened.dispatch_started_at AS "dispatchStartedAt",
  CASE
    WHEN progress.status IN ('failed', 'unknown') THEN progress.status
    WHEN progress.step = 'activation' AND progress.status = 'completed' THEN
      CASE WHEN instance.status = 'active' AND bound_deployment.status = 'ready' AND bound_job.status = 'succeeded'
        THEN 'succeeded' ELSE 'unknown' END
    WHEN opened.dispatch_kind = 'web_child' AND (opened.dispatch_child_exit_at IS NOT NULL
      OR (opened.dispatch_started_at IS NOT NULL
        AND opened.approved_at + 3600000 <= (extract(epoch FROM clock_timestamp()) * 1000)::bigint)) THEN 'unknown'
    WHEN bound_job.status IS NULL OR bound_job.status NOT IN ('pending', 'running')
      OR (bound_job.status = 'running' AND (bound_job.lease_owner IS DISTINCT FROM opened.id
        OR bound_job.lease_expires_at IS NULL
        OR bound_job.lease_expires_at <= (extract(epoch FROM clock_timestamp()) * 1000)::bigint)) THEN 'unknown'
    WHEN progress.step IN ('database_initialization', 'api_deployment', 'self_check', 'activation')
      OR (bound_job.status = 'running' AND bound_job.lease_owner = opened.id) THEN 'running'
    ELSE 'waiting'
  END AS status, coalesce(progress.step, 'approval') AS step`;

const summaryTables = (activeOnly: boolean) => `FROM app_instances instance
  JOIN users actor ON actor.id = $1 AND actor.status = 'active' AND actor.is_platform_admin = 1
  LEFT JOIN first_open_executions opened ON opened.instance_id = instance.id${activeOnly ? " AND opened.superseded_at IS NULL" : ""}
  LEFT JOIN app_instance_deployments bound_deployment ON bound_deployment.id = opened.deployment_id
    AND bound_deployment.app_instance_id = instance.id
  LEFT JOIN deployment_jobs bound_job ON bound_job.id = opened.job_id AND bound_job.deployment_id = bound_deployment.id
  LEFT JOIN LATERAL (
    SELECT step, status FROM first_open_execution_events event WHERE event.execution_id = opened.id
    ORDER BY sequence DESC LIMIT 1
  ) progress ON true`;

const READ_SUMMARY = `SELECT ${summaryColumns(false)} ${summaryTables(false)} WHERE instance.id = $2`;
const READ_LIFECYCLE_SUMMARY = `SELECT ${summaryColumns(true)}, opened.binding_version AS "bindingVersion" ${summaryTables(true)} WHERE instance.id = $2`;
const listSummariesSql = (lifecycle: boolean) => `SELECT ${summaryColumns(lifecycle)} ${summaryTables(lifecycle)}
  WHERE instance.id IN (SELECT jsonb_array_elements_text($2::jsonb))`;
const logColumns = (lifecycle: boolean) => `${summaryColumns(lifecycle)}, coalesce((
    SELECT jsonb_agg(jsonb_build_object('step', event.step, 'status', event.status, 'at', event.at,
      'errorCode', event.error_code) ORDER BY event.sequence)
    FROM first_open_execution_events event WHERE event.execution_id = opened.id
  ), '[]'::jsonb) AS events`;
const readLogSql = (lifecycle: boolean) => `SELECT ${logColumns(lifecycle)} ${summaryTables(lifecycle)} WHERE instance.id = $2`;
const readDispatchLogSql = (lifecycle: boolean) => `SELECT ${logColumns(lifecycle)},
  opened.dispatch_token AS "dispatchToken", opened.dispatch_outcome AS "dispatchOutcome", opened.dispatch_task_arn AS "dispatchTaskArn",
  opened.dispatch_host_task_arn AS "dispatchHostTaskArn", opened.dispatch_child_pid AS "dispatchChildPid",
  opened.dispatch_child_exit_at AS "dispatchChildExitAt", opened.dispatch_child_exit_code AS "dispatchChildExitCode",
  opened.dispatch_child_exit_signal AS "dispatchChildExitSignal"
  ${summaryTables(false)} WHERE instance.id = $2 AND opened.id = $3`;

interface SummaryRow {
  instanceId: string;
  workspaceId: string;
  eligible: boolean;
  executionId: string | null;
  approvedAt: number | string | null;
  dispatchKind?: "web_child" | null;
  dispatchStartedAt?: number | string | null;
  bindingVersion?: string | null;
  status: FirstOpenStatus;
  step: FirstOpenStep;
}

type FirstOpenLogRow = SummaryRow & { events: Omit<FirstOpenLogEvent, "reason">[] };
type FirstOpenDispatchLogRow = FirstOpenLogRow & {
  dispatchToken: string | null;
  dispatchStartedAt: number | string | null;
  dispatchOutcome: string | null;
  dispatchTaskArn: string | null;
  dispatchHostTaskArn: string | null;
  dispatchChildPid: number | null;
  dispatchChildExitAt: number | string | null;
  dispatchChildExitCode: number | null;
  dispatchChildExitSignal: string | null;
};

export function isFirstOpenDispatchLookupId(value: string) {
  return value.length === 37 && /^exec_[a-f0-9]{32}$/.test(value);
}

function dispatchObservation(row: FirstOpenDispatchLogRow): FirstOpenDispatchObservation {
  const { executionId, dispatchToken, dispatchStartedAt, dispatchOutcome, dispatchTaskArn } = row;
  if (row.dispatchKind === "web_child") {
    const childExit = row.dispatchChildExitAt === null ? null : { at: Number(row.dispatchChildExitAt),
      code: row.dispatchChildExitCode, signal: row.dispatchChildExitSignal };
    const details = { mode: "web_child" as const, taskArn: null, hostTaskArn: row.dispatchHostTaskArn, childPid: row.dispatchChildPid, childExit };
    if (dispatchStartedAt === null && dispatchToken === null && dispatchOutcome === null && dispatchTaskArn === null) {
      return { ...details, state: "reservation_not_observed", reservedAt: null };
    }
    const reservedAt = Number(dispatchStartedAt);
    if (dispatchToken === executionId && dispatchTaskArn === null && row.dispatchHostTaskArn &&
        Number.isSafeInteger(reservedAt) && reservedAt >= Number(row.approvedAt)) {
      switch (dispatchOutcome) {
        case "acknowledged": return { ...details, state: "acknowledged", reservedAt };
        case "failed": return { ...details, state: "failed", reservedAt };
        case "unknown": return { ...details, state: "result_unknown", reservedAt };
        case null: return { ...details, state: "reserved", reservedAt };
      }
    }
    return { ...details, state: "inconsistent", reservedAt: null };
  }
  if (dispatchStartedAt === null && dispatchToken === null && dispatchOutcome === null && dispatchTaskArn === null) {
    // The DB snapshot cannot prove that a Web notification was not delivered.
    return { state: "reservation_not_observed", reservedAt: null, taskArn: null };
  }
  const reservedAt = Number(dispatchStartedAt);
  const approvedAt = Number(row.approvedAt);
  if (dispatchToken === executionId && Number.isSafeInteger(approvedAt) && approvedAt > 0 &&
      Number.isSafeInteger(reservedAt) && reservedAt >= approvedAt) {
    if (dispatchOutcome === "acknowledged" && typeof dispatchTaskArn === "string" &&
        /^arn:aws:ecs:[a-z0-9-]+:[0-9]{12}:task\/[A-Za-z0-9_-]{1,255}\/[0-9a-f]{32}$/.test(dispatchTaskArn)) {
      return { state: "acknowledged", reservedAt, taskArn: dispatchTaskArn };
    }
    if (dispatchTaskArn === null && (dispatchOutcome === null || dispatchOutcome === "failed" || dispatchOutcome === "unknown")) {
      return { state: dispatchOutcome === null ? "reserved" : dispatchOutcome === "unknown" ? "result_unknown" : "failed",
        reservedAt, taskArn: null };
    }
  }
  return { state: "inconsistent", reservedAt: null, taskArn: null };
}

function summary(row: SummaryRow): FirstOpenInstanceSummary {
  const { instanceId, eligible, executionId, approvedAt, status, step } = row;
  return { instanceId, eligible, execution: executionId ? { id: executionId, status, step, approvedAt: Number(approvedAt) } : null };
}

function logEvent(event: Omit<FirstOpenLogEvent, "reason">): FirstOpenLogEvent {
  const { step, status, at, errorCode: code } = event;
  const errorCode = code && Object.hasOwn(publicFailureReasons, code) ? code as keyof typeof publicFailureReasons : null;
  const reason = errorCode ? publicFailureReasons[errorCode] : status === "failed" ? "当前阶段失败。"
    : status === "unknown" ? publicFailureReasons.RESULT_UNCONFIRMED : null;
  return { step, status, at, errorCode, reason };
}

export function createFirstOpenAdminStore(db: ApplicationDatabase, installed?: PaymentEnvironment): FirstOpenAdminStore {
  const lifecycleRead = Boolean(installed?.environment);
  async function visibleSummary(row: SummaryRow): Promise<FirstOpenInstanceSummary> {
    const view = summary(row);
    if (!view.eligible || installed?.tenantPaymentMode !== "tenant-authorized" || !installed.environment) return view;
    const pin = await readFirstOpenPaymentPin(db, installed.environment, row.workspaceId);
    return pin ? view : { ...view, eligible: false, waitingForTenantPayment: true };
  }
  return {
    async listSummaries(instanceIds: readonly string[], actorId: string): Promise<FirstOpenInstanceSummary[]> {
      if (instanceIds.length === 0) return [];
      const { results } = await db.prepare(listSummariesSql(lifecycleRead)).bind(actorId, JSON.stringify(instanceIds)).all<SummaryRow>();
      return Promise.all(results.map(visibleSummary));
    },
    async read(instanceId: string, actorId: string, executionId?: string): Promise<FirstOpenInstanceView | null> {
      if (executionId !== undefined) {
        if (!isFirstOpenDispatchLookupId(executionId)) return null;
        const row = await db.prepare(readDispatchLogSql(lifecycleRead)).bind(actorId, instanceId, executionId).first<FirstOpenDispatchLogRow>();
        if (!row || row.instanceId !== instanceId || row.executionId !== executionId) return null;
        return { ...summary(row), events: row.events.map(logEvent), dispatch: dispatchObservation(row) };
      }
      const row = await db.prepare(readLogSql(lifecycleRead)).bind(actorId, instanceId).first<FirstOpenLogRow>();
      return row ? { ...await visibleSummary(row), events: row.events.map(logEvent) } : null;
    },
    async approve(instanceId: string, actorId: string, options?: FirstOpenApprovalOptions): Promise<FirstOpenExecutionView | null> {
      const lifecycle = options?.lifecycle === true;
      if (lifecycle && (options?.dispatchKind !== "web_child" || !options.environment || !options.tenantPaymentMode)) return null;
      const readLatest = () => db.prepare(lifecycle ? READ_LIFECYCLE_SUMMARY : READ_SUMMARY).bind(actorId, instanceId);
      const startApproved = async (row: SummaryRow, insertedId?: string) => {
        if (!options || !row.executionId || (lifecycle && row.bindingVersion !== LIFECYCLE_FIRST_OPEN_VERSION) ||
          row.status !== "waiting" || (row.executionId !== insertedId &&
          (options.dispatchKind !== "web_child" || row.dispatchKind !== "web_child" || row.dispatchStartedAt !== null))) return;
        try { await options.afterCommit(row.executionId); }
        catch { console.error(options.dispatchKind === "web_child" ? "FIRST_OPEN_WEB_CHILD_START_UNCONFIRMED" : "FIRST_OPEN_WEB_INVOKE_UNCONFIRMED"); }
      };
      const readExecution = async () => {
        const row = await readLatest().first<SummaryRow>();
        if (row) await startApproved(row);
        return row ? summary(row).execution : null;
      };
      const initial = await readLatest().first<SummaryRow>();
      if (!initial) return null;
      if (!initial.eligible || (initial.executionId && !lifecycle)) {
        await startApproved(initial);
        return summary(initial).execution;
      }

      const paymentMode = options?.tenantPaymentMode ?? null;
      const payment = lifecycle && paymentMode === "tenant-authorized" && options.environment
        ? await readFirstOpenPaymentPin(db, options.environment, initial.workspaceId) : null;
      if (paymentMode === "tenant-authorized" && (!payment || options?.verifyTenantPayment &&
        !await options.verifyTenantPayment(initial.workspaceId, payment))) throw new FirstOpenPaymentConfigurationRequired();
      if (initial.executionId && options?.environment) {
        const reopened = await db.prepare(`SELECT public.reopen_first_open_payment_approval($1, $2, $3, $4) AS reopened`)
          .bind(initial.executionId, instanceId, actorId, canonicalJson(options.environment)).first<{ reopened: boolean }>();
        if (!reopened?.reopened) return readExecution();
      }
      const jobId = await stableId("job", FIRST_ONBOARDING_PREFIX + instanceId);
      if (jobId === FIRST_OPEN_BASELINE_BINDING.jobId) return null;
      const target = await db.prepare(heldApprovalTarget(false)).bind(jobId, instanceId, actorId).first<ApprovalTarget>();
      if (!target) return readExecution();
      let release: SoftwareRelease | null = null;
      const review = await loadFirstOnboardingReview(jobId, {
        databaseProfile: options?.databaseProfile,
        environment: options?.environment,
        allowReapproval: options?.lifecycle,
        readOne: async () => target,
        async readRelease(id) {
          const row = await db.prepare(READ_RELEASE).bind(id).first<{ document: SoftwareRelease }>();
          return release = row?.document ?? null;
        },
      });
      if (!review || !release) return readExecution();
      options?.reviewCheck?.(review);

      const executionId = `exec_${randomUUID().replaceAll("-", "")}`;
      const { configuration, desiredPlan, deployment, job, purchaseOrderId } = target;
      const register = lifecycle ? REGISTER_LIFECYCLE_APPROVAL : options?.dispatchKind === "web_child" ? REGISTER_CHILD_APPROVAL : REGISTER_APPROVAL;
      const scopeJson = lifecycle ? canonicalJson(firstOpenApprovalScope(review)) : null;
      const environmentJson = lifecycle ? canonicalJson(options?.environment) : null;
      const snapshot = scopeJson && environmentJson ?
        [scopeJson, await sha256Hex(scopeJson), await sha256Hex(environmentJson), environmentJson, payment?.arn ?? null, payment?.versionId ?? null, paymentMode] : [];
      const [, current] = await db.batch<SummaryRow>([db.prepare(register).bind(jobId, instanceId, actorId,
        executionId, review.reviewSha256, canonicalJson({ configuration, desiredPlan, deployment, job, purchaseOrderId }),
        canonicalJson(release), ...snapshot), readLatest()]);
      const [row] = current.results;
      if (!row?.executionId && payment && options?.environment) {
        const latest = await readFirstOpenPaymentPin(db, options.environment, initial.workspaceId);
        if (!latest || canonicalJson(latest) !== canonicalJson(payment)) throw new FirstOpenPaymentConfigurationRequired();
      }
      if (row) await startApproved(row, executionId);
      return row ? summary(row).execution : null;
    },
  };
}
