import { CLAIM_FIRST_ONBOARDING, eligibleFirstOpenEnvironment, SELECT_FIRST_ONBOARDING, type FirstOnboardingReviewRow } from "../first-onboarding.ts";
import type { SoftwareRelease } from "../releases/contract.ts";
import { createEcsFirstOpenCompletion, type WebChildFirstOpenReceipt } from "./ecs-first-open-completion.ts";
import type { EcsFirstOpenApproval, EcsFirstOpenPorts, FirstOpenBoundResources } from "./ecs-first-open.ts";
import { canonicalJson, sha256Hex } from "./hash.ts";
import { LIFECYCLE_FIRST_OPEN_VERSION } from "../first-open-approval-snapshot.ts";

const READ_APPROVAL = `SELECT opened.id AS "executionId", opened.approved_by AS "approvedBy",
  opened.approved_at AS "approvedAt", opened.job_id AS "jobId", instance.id AS "instanceId",
  instance.workspace_id AS "workspaceId", opened.release_id AS "releaseId",
  opened.review_sha256 AS "reviewSha256", instance.slug || '.sandbox.techlong.cloud' AS hostname
  FROM first_open_executions opened JOIN app_instances instance ON instance.id = opened.instance_id
  WHERE opened.id = $1 AND opened.dispatch_token = opened.id AND opened.dispatch_outcome = 'acknowledged'
    AND opened.dispatch_task_arn = $2 AND opened.dispatch_task_definition_arn = $3`;

const READ_RELEASE = `SELECT document || jsonb_build_object('status', status) AS document
  FROM deployment_release.releases WHERE id = $1 AND status = 'ecr_verified' AND component = 'tenant_api'
    AND product_id = document->>'productId'`;

export async function readEcsFirstOpenRelease(db: ApplicationDatabase, releaseId: string) {
  const row = await db.prepare(READ_RELEASE).bind(releaseId).first<{ document: SoftwareRelease }>();
  return row?.document ?? null;
}

// Keep the original held-job claim and lock the matching SaaS approval with it.
const CLAIM_APPROVED = CLAIM_FIRST_ONBOARDING.replace("WITH eligible", `WITH approval AS MATERIALIZED (
  SELECT opened.id FROM first_open_executions opened
  JOIN users actor ON actor.id = opened.approved_by AND actor.status = 'active' AND actor.is_platform_admin = 1
  WHERE opened.id = $2 AND opened.job_id = $1 AND opened.deployment_id = $5 AND opened.instance_id = $10
    AND opened.dispatch_token = opened.id AND opened.dispatch_outcome = 'acknowledged' AND opened.dispatch_task_arn = $19
    AND opened.approved_by = $20 AND opened.approved_at = $21::bigint
    AND opened.review_sha256 = $22 AND opened.release_id = $23 AND opened.dispatch_task_definition_arn = $24
    AND opened.artifact_ref = ($8::jsonb)->>'artifactRef' AND $4::bigint <= opened.approved_at + 3600000
  FOR SHARE OF opened, actor
), eligible`).replace(SELECT_FIRST_ONBOARDING,
  `${SELECT_FIRST_ONBOARDING} AND EXISTS (SELECT 1 FROM approval)`);

const WRITE_EVENT = `WITH scope AS MATERIALIZED (
  SELECT opened.id, job.lease_expires_at
  FROM first_open_executions opened
  JOIN deployment_jobs job ON job.id = opened.job_id AND job.deployment_id = opened.deployment_id
  WHERE opened.id = $1 AND job.id = $2 AND opened.dispatch_token = opened.id
    AND opened.dispatch_outcome = 'acknowledged' AND opened.dispatch_task_arn = $3
    AND opened.dispatch_task_definition_arn = $10
    AND job.status = 'running' AND job.attempts = 1 AND job.max_attempts = 1
    AND job.lease_owner = opened.id AND job.lease_token = $4
  FOR SHARE OF opened, job
), timed AS MATERIALIZED (
  SELECT scope.*, (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now_ms FROM scope
)
INSERT INTO first_open_execution_events (execution_id, sequence, step, status, error_code, at)
SELECT timed.id, $6::integer, $7, $8, $9, timed.now_ms FROM timed
JOIN first_open_execution_events previous ON previous.execution_id = timed.id AND previous.sequence = $6::integer - 1
WHERE timed.now_ms < $5::bigint AND timed.now_ms < timed.lease_expires_at
  AND previous.status = CASE WHEN $8 = 'started' THEN 'completed' ELSE 'started' END
RETURNING execution_id`;

const READ_WEB_CHILD_APPROVAL = READ_APPROVAL.replace(
  "opened.dispatch_task_arn = $2 AND opened.dispatch_task_definition_arn = $3",
  `opened.dispatch_kind = 'web_child' AND opened.dispatch_host_task_arn = $2 AND opened.dispatch_host_task_definition_arn = $3
    AND opened.dispatch_child_pid = $4 AND opened.dispatch_child_token_sha256 = $5`);
const READ_BOUND_WEB_CHILD_APPROVAL = READ_WEB_CHILD_APPROVAL
  .replace("instance.slug || '.sandbox.techlong.cloud'", "instance.slug || '.' || e.base_domain")
  .replace("WHERE opened.id", `JOIN app_instance_deployments d ON d.id=opened.deployment_id AND d.app_instance_id=instance.id
    JOIN deployment_environments e ON e.id=d.environment_id AND d.cell_key=e.cell_key
    JOIN deployment_jobs j ON j.id=opened.job_id AND j.deployment_id=d.id AND j.payload::jsonb#>'{scope,environment}'=$6::jsonb
    WHERE opened.id`)
  .concat(" AND " + eligibleFirstOpenEnvironment("($6::jsonb)"));
const CLAIM_WEB_CHILD_APPROVED = CLAIM_APPROVED.replace(
  "opened.dispatch_task_arn = $19", "opened.dispatch_kind = 'web_child' AND opened.dispatch_host_task_arn = $19")
  .replace("opened.dispatch_task_definition_arn = $24",
    "opened.dispatch_host_task_definition_arn = $24 AND opened.dispatch_child_pid = $25 AND opened.dispatch_child_token_sha256 = $26");
const CLAIM_LIFECYCLE_WEB_CHILD_APPROVED = CLAIM_WEB_CHILD_APPROVED.replace("WHERE opened.id = $2", `JOIN app_instance_deployments ordered
      ON ordered.id = opened.deployment_id AND ordered.app_instance_id = opened.instance_id AND ordered.purchase_order_id = opened.purchase_order_id
    JOIN subscription_purchase_orders purchase ON purchase.id = opened.purchase_order_id
    JOIN payment_records payment ON payment.id = purchase.payment_record_id AND payment.workspace_id = purchase.workspace_id
      AND payment.subscription_id = purchase.subscription_id
    WHERE opened.binding_version = '${LIFECYCLE_FIRST_OPEN_VERSION}' AND opened.superseded_at IS NULL AND opened.environment_id = $14
    AND opened.environment_binding_sha256 = $27
    AND opened.approved_scope = jsonb_build_object('jobId', $1::text, 'workspaceId', $11::text, 'deploymentId', $5::text,
      'appInstanceId', $10::text, 'environmentId', $14::text, 'planHash', $8::jsonb->>'planHash',
      'configurationHash', $8::jsonb->>'configurationHash', 'artifactRef', $8::jsonb->>'artifactRef')
    AND purchase.workspace_id = $11 AND purchase.subscription_id = $12 AND purchase.plan_id = $16
    AND purchase.template_version_id = $17 AND purchase.configuration_snapshot::jsonb = $6::jsonb
    AND purchase.product_id = $9::jsonb#>>'{payload,scope,productId}' AND purchase.order_type = 'new_subscription'
    AND purchase.status = 'paid' AND purchase.completed_at IS NOT NULL AND payment.status = 'paid' AND payment.paid_at IS NOT NULL
    AND payment.amount = purchase.amount AND payment.currency = purchase.currency AND payment.provider = purchase.provider
    AND payment.provider_payment_id = purchase.provider_payment_id
    AND opened.id = $2`)
  .replace("FOR SHARE OF opened, actor", "FOR SHARE OF opened, actor, ordered, purchase, payment")
  .replace("status='running',attempts=1", "status='running',attempts=j.attempts+1")
  .replace("j.attempts=0 AND j.max_attempts=1", "j.attempts=j.max_attempts-1 AND j.max_attempts BETWEEN 1 AND 20")
  .replace("AND EXISTS (SELECT 1 FROM approval)", "AND e.admission_state = 'open' AND EXISTS (SELECT 1 FROM approval)");
const WRITE_WEB_CHILD_EVENT = WRITE_EVENT.replace(
  "opened.dispatch_task_arn = $3", "opened.dispatch_kind = 'web_child' AND opened.dispatch_host_task_arn = $3")
  .replace("opened.dispatch_task_definition_arn = $10",
    "opened.dispatch_host_task_definition_arn = $10 AND opened.dispatch_child_pid = $11 AND opened.dispatch_child_token_sha256 = $12");
const WRITE_LIFECYCLE_WEB_CHILD_EVENT = WRITE_WEB_CHILD_EVENT.replace(
  "job.attempts = 1 AND job.max_attempts = 1",
  "opened.superseded_at IS NULL AND job.attempts = job.max_attempts AND job.max_attempts BETWEEN 1 AND 20");

const stepSequence = { database_initialization: 4, api_deployment: 6, self_check: 8 } as const;

type TaskSettings = Pick<EcsFirstOpenApproval, "writeBefore" | "baselineDigest" | "databaseSchemaVersion" | "dnsTarget">;

type TaskPortInputs = TaskSettings & {
  db: ApplicationDatabase;
  readDb: ApplicationDatabase;
  taskArn: string;
  taskDefinitionArn: string;
  webChild?: Omit<WebChildFirstOpenReceipt, "taskArn" | "taskDefinitionArn">;
  environment?: EcsFirstOpenPorts["environment"];
  approvalLifecycle?: true;
  signal?: AbortSignal;
};

/** Bind approval, claim, events and activation to the attested task and control database. */
export function createEcsFirstOpenControlPorts(input: TaskPortInputs): Omit<EcsFirstOpenPorts, keyof FirstOpenBoundResources> {
  const { db, readDb, taskArn, taskDefinitionArn, writeBefore, baselineDigest, databaseSchemaVersion, dnsTarget,
    webChild, signal, environment, approvalLifecycle } = input;
  const child = webChild && { taskArn, taskDefinitionArn, ...webChild };
  const childArgs = child ? [child.pid, child.tokenSha256] : [];
  if (approvalLifecycle && (!child || !environment)) throw Error("ECS_FIRST_OPEN_APPROVAL_SCOPE");
  return {
    environment, approvalLifecycle,
    ...(signal && { signal }),
    async readApproval(executionId) {
      signal?.throwIfAborted();
      const sql = environment ? READ_BOUND_WEB_CHILD_APPROVAL : child ? READ_WEB_CHILD_APPROVAL : READ_APPROVAL;
      const row = await db.prepare(sql).bind(executionId, taskArn, taskDefinitionArn, ...childArgs,
        ...(environment ? [canonicalJson(environment)] : []))
        .first<Omit<EcsFirstOpenApproval, keyof TaskSettings | "approvedAt"> & { approvedAt: number | string }>();
      if (!row) return null;
      const approvedAt = Number(row.approvedAt);
      return { ...row, approvedAt, writeBefore, baselineDigest, databaseSchemaVersion, dnsTarget };
    },
    readOne(sql, args) {
      signal?.throwIfAborted();
      if (sql !== SELECT_FIRST_ONBOARDING) throw Error("ECS_FIRST_OPEN_REVIEW_QUERY");
      return db.prepare(SELECT_FIRST_ONBOARDING).bind(...args).first<FirstOnboardingReviewRow>();
    },
    readRelease: releaseId => {
      signal?.throwIfAborted();
      return readEcsFirstOpenRelease(db, releaseId);
    },
    async claimApproved(approval, sql, bindings) {
      signal?.throwIfAborted();
      if (sql !== CLAIM_FIRST_ONBOARDING) throw Error("ECS_FIRST_OPEN_CLAIM_QUERY");
      const statement = approvalLifecycle ? CLAIM_LIFECYCLE_WEB_CHILD_APPROVED : child ? CLAIM_WEB_CHILD_APPROVED : CLAIM_APPROVED;
      const proof = approvalLifecycle && environment ? [await sha256Hex(environment)] : [];
      const claim = await db.prepare(statement).bind(...bindings, taskArn, approval.approvedBy,
        approval.approvedAt, approval.reviewSha256, approval.releaseId, taskDefinitionArn, ...childArgs, ...proof).first<{ jobId: string }>();
      return claim && { ...claim, executionId: approval.executionId };
    },
    lifecycle: {
      async record(approval, job, event) {
        signal?.throwIfAborted();
        const sequence = stepSequence[event.step] + (event.status === "started" ? 0 : 1);
        const statement = approvalLifecycle ? WRITE_LIFECYCLE_WEB_CHILD_EVENT : child ? WRITE_WEB_CHILD_EVENT : WRITE_EVENT;
        const updated = await db.prepare(statement).bind(approval.executionId, job.id, taskArn, job.leaseToken,
          approval.writeBefore, sequence, event.step, event.status, event.errorCode ?? null, taskDefinitionArn, ...childArgs).first();
        if (!updated) throw Error("ECS_FIRST_OPEN_PROGRESS_UNCONFIRMED");
      },
      complete: createEcsFirstOpenCompletion({ db, readDb, child, signal, approvalLifecycle }),
    },
  };
}

export function createEcsFirstOpenTaskPorts(input: TaskPortInputs & FirstOpenBoundResources): EcsFirstOpenPorts {
  return { ...createEcsFirstOpenControlPorts(input), management: input.management, reader: input.reader };
}
