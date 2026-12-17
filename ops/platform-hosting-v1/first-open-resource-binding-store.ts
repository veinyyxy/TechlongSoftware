import type { ClaimedDeploymentJob } from "../../lib/deployments/execution/contracts.ts";
import type { WebChildFirstOpenReceipt } from "../../lib/deployments/execution/ecs-first-open-completion.ts";
import { isFirstOpenExecutionId, type EcsFirstOpenApproval } from "../../lib/deployments/execution/ecs-first-open.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import type { FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { FIRST_OPEN_RESOURCE_BINDING_ENV, FIRST_OPEN_RESOURCE_BINDING_SHA_ENV,
  readFirstOpenRdsResourceBinding, type FirstOpenRdsResourceBinding } from "./first-open-resources-binding.ts";

const readSql = `SELECT resource_binding AS "resourceBinding", resource_binding_sha256 AS "resourceBindingSha256"
  FROM public.deployment_first_open_resource_bindings WHERE execution_id = $1 AND environment_id = $2`;
const writeSql = `SELECT public.persist_first_open_resource_binding($1::jsonb, $2::jsonb, $3) AS persisted`;
const claimSql = `WITH input AS (SELECT $1::jsonb AS request)
SELECT EXISTS (
  SELECT 1 FROM input
  JOIN public.first_open_executions opened ON opened.id = request#>>'{approval,executionId}'
  JOIN public.deployment_jobs job ON job.id = opened.job_id AND job.deployment_id = opened.deployment_id
  JOIN public.app_instance_deployments deployment ON deployment.id = opened.deployment_id AND deployment.app_instance_id = opened.instance_id
  JOIN public.app_instances instance ON instance.id = opened.instance_id
  JOIN public.deployment_environments env ON env.id = deployment.environment_id AND env.cell_key = deployment.cell_key
  WHERE job.id = request#>>'{approval,jobId}' AND deployment.id = request->>'deploymentId'
    AND opened.instance_id = request#>>'{approval,instanceId}' AND instance.workspace_id = request#>>'{approval,workspaceId}'
    AND opened.release_id = request#>>'{approval,releaseId}' AND opened.review_sha256 = request#>>'{approval,reviewSha256}'
    AND instance.slug || '.' || env.base_domain = request#>>'{approval,hostname}'
    AND opened.dispatch_kind = 'web_child' AND opened.dispatch_token = opened.id AND opened.dispatch_outcome = 'acknowledged'
    AND opened.dispatch_host_task_arn = request#>>'{child,taskArn}'
    AND opened.dispatch_host_task_definition_arn = request#>>'{child,taskDefinitionArn}'
    AND opened.dispatch_child_pid::text = request#>>'{child,pid}'
    AND opened.dispatch_child_token_sha256 = request#>>'{child,tokenSha256}'
    AND opened.superseded_at IS NULL AND job.job_type = 'apply' AND job.status = 'running'
    AND job.attempts::text = request->>'attempt' AND job.max_attempts = job.attempts
    AND job.lease_owner = opened.id AND job.lease_token = request->>'leaseToken' AND job.completed_at IS NULL
    AND job.lease_expires_at::text = request#>>'{approval,writeBefore}'
    AND job.lease_expires_at > floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
    AND env.status = 'active' AND env.apply_enabled = 0
    AND env.policy::jsonb->'firstOpenEnvironment' = request->'environment'
    AND job.payload::jsonb#>'{scope,environment}' = request->'environment'
    AND env.id = request#>>'{environment,environmentId}' AND env.expected_account_id = request#>>'{environment,account}'
    AND env.region = request#>>'{environment,region}' AND env.cell_key = request#>>'{environment,cellKey}'
    AND env.base_domain = request#>>'{environment,tenantDomain}'
    AND deployment.artifact_ref = opened.artifact_ref AND deployment.artifact_ref = request#>>'{environment,tenantImage}'
) AS claimed`;
const digestPattern = /^[a-f0-9]{64}$/;

type Writer = { query(sql: string, values: string[]): Promise<{ rows: { persisted?: boolean }[] }> };
type StoredBinding = { resourceBinding: unknown; resourceBindingSha256: string };
type ClaimInput = {
  environment: FirstOpenEnvironmentScope;
  approval: Pick<EcsFirstOpenApproval, "executionId" | "jobId" | "instanceId" | "workspaceId" | "releaseId" | "reviewSha256" | "hostname" | "writeBefore">;
  job: ClaimedDeploymentJob;
  child: WebChildFirstOpenReceipt;
  signal: AbortSignal;
};
type PersistInput = ClaimInput & { binding: FirstOpenRdsResourceBinding };

function validateClaimInput({ job, approval, child, signal }: ClaimInput) {
  signal.throwIfAborted();
  if (!isFirstOpenExecutionId(approval.executionId) || job.id !== approval.jobId ||
      job.jobType !== "apply" || !Number.isSafeInteger(job.attempt) || job.attempt < 1 || job.attempt > 20 || job.attempt !== job.maxAttempts ||
      !/^lease_[a-f0-9]{32}$/.test(job.leaseToken) || job.leaseExpiresAt !== approval.writeBefore ||
      !Number.isSafeInteger(child.pid) || child.pid <= 0 || !digestPattern.test(child.tokenSha256)) {
    throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_SCOPE");
  }
}

function containsSecretMaterial(value: unknown): boolean {
  if (typeof value === "string") {
    return /-----BEGIN|postgres(?:ql)?:\/\/|(?:AKIA|ASIA)[A-Z0-9]{16}/i.test(value);
  }
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, entry]) =>
    /^(?:databaseurl|password|databasepassword|secretstring|secretbinary|accesskeyid|secretaccesskey|sessiontoken|privatekey(?:pem)?|signingkey(?:pem)?)$/i
      .test(key.replaceAll("_", "")) || containsSecretMaterial(entry));
}

function parseBinding(document: string, digest: string, environment: FirstOpenEnvironmentScope): FirstOpenRdsResourceBinding {
  const binding = readFirstOpenRdsResourceBinding({
    [FIRST_OPEN_RESOURCE_BINDING_ENV]: document, [FIRST_OPEN_RESOURCE_BINDING_SHA_ENV]: digest,
  }, environment);
  if (binding?.version !== "techlong/ecs-first-open-resources/v3" || containsSecretMaterial(binding) ||
      binding.scope.environmentId !== environment.environmentId || binding.scope.artifactRef !== environment.tenantImage) {
    throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_SCOPE");
  }
  return binding;
}

export function createFirstOpenResourceBindingStore({ repositorySql, readDb }: { repositorySql: Writer; readDb: ApplicationDatabase }) {
  if ((repositorySql as object) === readDb) throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_CONNECTIONS");

  async function read(executionId: string, environment: FirstOpenEnvironmentScope, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!isFirstOpenExecutionId(executionId)) throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_SCOPE");
    const row = await readDb.prepare(readSql).bind(executionId, environment.environmentId).first<StoredBinding>();
    signal.throwIfAborted();
    if (!row) return null;
    if (!row.resourceBinding || typeof row.resourceBinding !== "object" || Array.isArray(row.resourceBinding) ||
        !digestPattern.test(row.resourceBindingSha256)) throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_SCOPE");
    return parseBinding(canonicalJson(row.resourceBinding), row.resourceBindingSha256, environment);
  }

  async function assertClaim(input: ClaimInput) {
    validateClaimInput(input);
    const { environment, approval, job, child, signal } = input;
    const { executionId, jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname, writeBefore } = approval;
    const proof = await readDb.prepare(claimSql).bind(canonicalJson({
      environment, approval: { executionId, jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname, writeBefore },
      deploymentId: job.deploymentId, attempt: job.attempt, leaseToken: job.leaseToken, child,
    })).first<{ claimed: boolean }>();
    signal.throwIfAborted();
    if (proof?.claimed !== true) throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_CLAIM_SCOPE");
  }

  async function persist({ environment, approval, job, binding, child, signal }: PersistInput) {
    validateClaimInput({ environment, approval, job, child, signal });
    const { executionId, jobId, writeBefore, instanceId, workspaceId, releaseId, reviewSha256, hostname } = approval;
    const document = canonicalJson(binding);
    const digest = await sha256Hex(document);
    const candidate = parseBinding(document, digest, environment);
    const expectedSelection = { jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname };
    if (job.deploymentId !== candidate.scope.deploymentId || candidate.settings.writeBefore !== writeBefore ||
        canonicalJson(candidate.selection) !== canonicalJson(expectedSelection)) {
      throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_SCOPE");
    }
    const request = canonicalJson({ executionId, jobId, leaseToken: job.leaseToken, child, environment });
    signal.throwIfAborted();
    let commitUnconfirmed = false;
    try {
      const { rows } = await repositorySql.query(writeSql, [request, document, digest]);
      if (rows.length !== 1 || rows[0]?.persisted !== true) throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_WRITE_SCOPE");
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.message === "WEB_FIRST_OPEN_RESOURCE_BINDING_WRITE_SCOPE") throw error;
      if (!(error instanceof Error) || error.message !== "ECS_FIRST_OPEN_CONTROL_SQL_COMMIT_UNCONFIRMED") {
        throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_WRITE");
      }
      commitUnconfirmed = true;
    }

    const stored = await read(executionId, environment, signal);
    if (!stored || canonicalJson(stored) !== document) {
      throw Error(commitUnconfirmed ? "WEB_FIRST_OPEN_RESOURCE_BINDING_WRITE_UNCONFIRMED" : "WEB_FIRST_OPEN_RESOURCE_BINDING_READBACK");
    }
    return stored;
  }

  return { read, assertClaim, persist };
}
