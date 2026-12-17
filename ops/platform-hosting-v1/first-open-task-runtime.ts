import { setTimeout as delay } from "node:timers/promises";
import { createEcsFirstOpenControlPorts, createEcsFirstOpenTaskPorts } from "../../lib/deployments/execution/ecs-first-open-runtime.ts";
import { isFirstOpenExecutionId, runEcsFirstOpen, type EcsFirstOpenAdmissionPorts, type EcsFirstOpenApproval,
  type EcsFirstOpenPorts, type FirstOpenClaimedOrder } from "../../lib/deployments/execution/ecs-first-open.ts";
import type { WebChildFirstOpenReceipt } from "../../lib/deployments/execution/ecs-first-open-completion.ts";
import { assertEcsFirstOpenRdsApproval, createEcsFirstOpenRdsAuthority,
  createWebChildFirstOpenRdsAuthority } from "../../lib/deployments/execution/gates.ts";
import { FIRST_OPEN_TASK_ACCOUNT, FIRST_OPEN_TASK_REGION, attestFirstOpenTask, attestFirstOpenWebChildHost,
  readFirstOpenTaskBinding, readFirstOpenWebChildBinding, type FirstOpenRuntimeIdentity, type FirstOpenTaskBinding } from "./first-open-task-identity.ts";
import { createFirstOpenTaskRds } from "./first-open-task-rds.mjs";
import { readBoundRdsCa } from "./rds-ca.mjs";
import { eligibleFirstOpenEnvironment } from "../../lib/deployments/first-onboarding.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { isFirstOpenTenantHostname, readFirstOpenEnvironment, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";

const readDispatchAck = `SELECT e.id AS "executionId", e.approved_by AS "approvedBy", e.approved_at AS "approvedAt",
  e.job_id AS "jobId", e.instance_id AS "instanceId", i.workspace_id AS "workspaceId", e.release_id AS "releaseId",
  e.review_sha256 AS "reviewSha256", i.slug || '.sandbox.techlong.cloud' AS hostname,
  e.dispatch_started_at AS "startedAt", e.dispatch_outcome AS outcome, e.dispatch_task_arn AS "taskArn",
  e.dispatch_task_definition_arn AS "taskDefinitionArn", ack.at AS "ackAt"
  FROM first_open_executions e JOIN app_instances i ON i.id = e.instance_id
  LEFT JOIN first_open_execution_events ack ON ack.execution_id = e.id AND ack.sequence = 3
    AND ack.step = 'task_start' AND ack.status = 'completed'
  WHERE e.id = $1 AND e.dispatch_token = e.id AND e.dispatch_started_at IS NOT NULL`;
const readWebChildDispatchAck = readDispatchAck.replace(
  'e.dispatch_task_arn AS "taskArn",\n  e.dispatch_task_definition_arn AS "taskDefinitionArn"',
  'e.dispatch_host_task_arn AS "taskArn",\n  e.dispatch_host_task_definition_arn AS "taskDefinitionArn",\n' +
  '  e.dispatch_child_pid AS pid, e.dispatch_child_token_sha256 AS "tokenSha256"')
  .replace("e.dispatch_started_at IS NOT NULL", "e.dispatch_started_at IS NOT NULL AND e.dispatch_kind = 'web_child'");
const readBoundWebChildDispatchAck = readWebChildDispatchAck
  .replace("i.slug || '.sandbox.techlong.cloud'", "i.slug || '.' || target.base_domain")
  .replace("LEFT JOIN first_open_execution_events", `JOIN app_instance_deployments d ON d.id=e.deployment_id AND d.app_instance_id=i.id
  JOIN deployment_environments target ON target.id=d.environment_id AND d.cell_key=target.cell_key
  JOIN deployment_jobs j ON j.id=e.job_id AND j.deployment_id=d.id AND j.payload::jsonb#>'{scope,environment}'=$2::jsonb
  LEFT JOIN first_open_execution_events`)
  .concat(" AND " + eligibleFirstOpenEnvironment("($2::jsonb)").replaceAll(/\be\./g, "target."));
const windowMs = 60 * 60_000;
const maxWaitMs = 25_000;
type TaskSettings = Pick<EcsFirstOpenApproval, "baselineDigest" | "databaseSchemaVersion" | "dnsTarget" | "writeBefore">;
type ApprovedExecution = Readonly<Omit<EcsFirstOpenApproval, keyof TaskSettings>>;
type TaskIdentity = FirstOpenRuntimeIdentity;
type TaskConnections = Awaited<ReturnType<typeof createFirstOpenTaskRds>>;
type Env = Readonly<Record<string, string | undefined>>;
type AckRow = Omit<ApprovedExecution, "approvedAt"> & {
  approvedAt: number | string;
  startedAt: number | string;
  ackAt: number | string | null;
  outcome: string | null;
  taskArn: string | null;
  taskDefinitionArn: string | null;
  pid?: number | string | null;
  tokenSha256?: string | null;
};
type WebChild = { pid: number; tokenSha256: string; announceReady(): Promise<void> };

export type FirstOpenTaskResources = {
  settings: TaskSettings;
  management: EcsFirstOpenPorts["management"];
  reader: EcsFirstOpenPorts["reader"];
};

/** Bind-only factory. Any preparatory observation must be read-only; business
 * writes remain in the Worker -> Management -> Inspector path after claim. */
export type FirstOpenResourceInputs = {
  approval: ApprovedExecution;
  identity: TaskIdentity;
  readDb: ApplicationDatabase;
  repositorySql: TaskConnections["repositorySql"];
  maxWriteBefore: number;
  signal: AbortSignal;
  claimed?: FirstOpenClaimedOrder;
  provisionPorts?: FirstOpenProvisionPorts;
  assertClaim?(signal: AbortSignal): Promise<void>;
  databaseCredentials?: {
    readManagement(signal: AbortSignal): Promise<string>;
    readInspector(signal: AbortSignal): Promise<string>;
  };
};
export type FirstOpenProvisionPorts = {
  dependencies: import("../../lib/deployments/execution/worker.ts").FirstOnboardingAdmissionDependencies;
  ownership: ReturnType<typeof import("./first-open-rds-ownership.ts").createFirstOpenRdsOwnership>;
};
export type FirstOpenTaskResourceFactory = ((input: FirstOpenResourceInputs) => Promise<FirstOpenTaskResources>) & {
  bindAdmission?(input: FirstOpenResourceInputs & {
    environment: FirstOpenEnvironmentScope;
    order: FirstOpenClaimedOrder;
    fence: import("../../lib/deployments/execution/contracts.ts").TenantExternalOperationFence;
    reviewed: import("./first-open-tenant-materializer.ts").FirstOpenReviewedInputs;
  }): Promise<FirstOpenProvisionPorts>;
};

export type FirstOpenTaskAdmissionFactory = (input: FirstOpenResourceInputs & {
  environment: FirstOpenEnvironmentScope;
  child: WebChildFirstOpenReceipt;
}) => Promise<{
  settings: TaskSettings;
  prepareClaimed(order: FirstOpenClaimedOrder, signal: AbortSignal,
    admit: import("../../lib/deployments/execution/ecs-first-open.ts").AdmitFirstOpenProvisioning): Promise<FirstOpenTaskResources>;
}>;

async function waitForDispatch(executionId: string, { taskArn, taskDefinitionArn }: TaskIdentity, db: ApplicationDatabase,
  { now, pause, signal, child }: { now: () => number; pause(ms: number, signal: AbortSignal): Promise<void>;
    signal: AbortSignal; child?: WebChild }, environment?: FirstOpenEnvironmentScope) {
  const stopWaiting = now() + maxWaitMs;
  // Also cap the number of reads even if an injected test clock does not move.
  for (let attempt = 0; attempt < 26; attempt++) {
    signal.throwIfAborted();
    const sql = environment ? readBoundWebChildDispatchAck : child ? readWebChildDispatchAck : readDispatchAck;
    const row = await db.prepare(sql).bind(executionId, ...(environment ? [canonicalJson(environment)] : [])).first<AckRow>();
    const clock = now();
    const approvedAt = Number(row?.approvedAt);
    const startedAt = Number(row?.startedAt);
    const maxWriteBefore = approvedAt + windowMs;
    if (!row || row.executionId !== executionId || !Number.isSafeInteger(approvedAt) || approvedAt <= 0 ||
      !Number.isSafeInteger(startedAt) || startedAt < approvedAt || startedAt > clock || clock >= maxWriteBefore) break;

    if (row.outcome === "acknowledged" && row.taskArn === taskArn && row.taskDefinitionArn === taskDefinitionArn &&
        (!child || (Number(row.pid) === child.pid && row.tokenSha256 === child.tokenSha256))) {
      const ackAt = Number(row.ackAt);
      if (!Number.isSafeInteger(ackAt) || ackAt < startedAt || ackAt > clock || ackAt >= maxWriteBefore) break;
      const { approvedBy, jobId, instanceId, workspaceId, releaseId, reviewSha256, hostname } = row;
      if (![approvedBy, instanceId, workspaceId].every(value => typeof value === "string" && /^[A-Za-z0-9_-]{3,128}$/.test(value)) ||
        !/^job_[a-f0-9]{24}$/.test(jobId) ||
        !/^release_[a-f0-9]{32}$/.test(releaseId) || !/^[a-f0-9]{64}$/.test(reviewSha256) ||
        !isFirstOpenTenantHostname(hostname, environment?.tenantDomain ?? "sandbox.techlong.cloud")) break;
      return { approval: Object.freeze({ executionId, approvedBy, approvedAt, jobId, instanceId, workspaceId,
        releaseId, reviewSha256, hostname }), maxWriteBefore };
    }

    // An ECS container can start before the dispatcher commits its ACK.
    // Only a reserved, unresolved dispatch can be observed again.
    const remaining = Math.min(stopWaiting, maxWriteBefore) - clock;
    if (row.outcome !== null || row.ackAt !== null || remaining <= 0 ||
        (child ? row.taskArn !== taskArn || row.taskDefinitionArn !== taskDefinitionArn || row.pid !== null || row.tokenSha256 !== null
          : row.taskArn !== null || row.taskDefinitionArn !== null)) break;
    await pause(Math.min(1_000, remaining), signal);
  }
  throw Error("ECS_FIRST_OPEN_DISPATCH_ACK_REQUIRED");
}

export type FirstOpenPrepareOptions = {
  env: Env;
  signal: AbortSignal;
  createResources?: FirstOpenTaskResourceFactory;
  createAdmission?: FirstOpenTaskAdmissionFactory;
  approvalLifecycle?: true;
  now?: () => number;
  readLocal?: NonNullable<Parameters<typeof attestFirstOpenTask>[0]["readLocal"]>;
  openRds?: (env: Env, binding: Readonly<Pick<FirstOpenTaskBinding, "controlHost" | "controlDatabase" | "writeDbRole" | "readDbRole">>) => TaskConnections;
  pause?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export function prepareFirstOpenTaskRuntime(executionId: string, options: FirstOpenPrepareOptions) {
  return prepareFirstOpenRuntime(executionId, options);
}

export function prepareFirstOpenWebChildRuntime(executionId: string, options: FirstOpenPrepareOptions, child: WebChild) {
  if (!Number.isSafeInteger(child.pid) || child.pid <= 0 || !/^[a-f0-9]{64}$/.test(child.tokenSha256)) {
    throw Error("WEB_FIRST_OPEN_CHILD_SCOPE");
  }
  return prepareFirstOpenRuntime(executionId, options, child);
}

async function prepareFirstOpenRuntime(executionId: string, {
  createResources, ...options
}: FirstOpenPrepareOptions, child?: WebChild) {
  if (!isFirstOpenExecutionId(executionId)) throw Error("ECS_FIRST_OPEN_EXECUTION_ID");
  if (!createResources) throw Error("ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE");
  const { now = Date.now, signal } = options;
  const { identity, connections, environment, approval, maxWriteBefore } = await openAcknowledgedRuntime(executionId, options, child);
  try {
    const resources = await createResources({ approval, identity, readDb: connections.readDb,
      repositorySql: connections.repositorySql, maxWriteBefore, signal });
    const { settings, management, reader } = resources;
    assertSettings(settings, maxWriteBefore, now());
    assertManagement(resources, identity, environment);
    const exact = { ...approval, writeBefore: settings.writeBefore };
    const material = { ...identity, ...exact };
    const rdsAuthority = child ? createWebChildFirstOpenRdsAuthority(material, environment) : createEcsFirstOpenRdsAuthority(material);
    assertEcsFirstOpenRdsApproval(rdsAuthority, management.config, exact, now());
    const ports = createEcsFirstOpenTaskPorts({ ...settings, ...connections, management: { ...management, rdsAuthority },
      reader, taskArn: identity.taskArn, taskDefinitionArn: identity.taskDefinitionArn, environment,
      ...(child && { signal, webChild: { pid: child.pid, tokenSha256: child.tokenSha256 } }) });
    bindAcknowledgedApproval(ports, approval, signal);
    return { ports, verifyWriter: connections.verifyWriter, close: connections.close };
  } catch (error) {
    await connections.close();
    throw error;
  }
}

async function openAcknowledgedRuntime(executionId: string, {
  env, signal, now = Date.now, readLocal, openRds, pause = async (ms, signal) => { await delay(ms, undefined, { signal }); },
}: FirstOpenPrepareOptions, child?: WebChild) {
  if (!isFirstOpenExecutionId(executionId)) throw Error("ECS_FIRST_OPEN_EXECUTION_ID");
  const environment = child ? readFirstOpenEnvironment(env) : undefined;
  const ca = environment && readBoundRdsCa(env, environment.region);
  const binding = child ? readFirstOpenWebChildBinding(env) : readFirstOpenTaskBinding(env);
  const identity = binding.version === "techlong/web-child-host/v1"
    ? await attestFirstOpenWebChildHost({ env, binding, signal, now, readLocal })
    : await attestFirstOpenTask({ env, binding, signal, now, readLocal });
  if (child) {
    signal.throwIfAborted();
    await child.announceReady();
  }
  const connections = openRds ? openRds(env, binding) :
    createFirstOpenTaskRds(env, binding, ca ? { readCa: () => ca } : undefined);
  try {
    // Couple the dispatcher's provider ACK to this task and revision before binding resources.
    const { approval, maxWriteBefore } = await waitForDispatch(executionId, identity, connections.readDb, { now, pause, signal, child }, environment);
    signal.throwIfAborted();
    return { approval, maxWriteBefore, identity, connections, environment };
  } catch (error) {
    await connections.close();
    throw error;
  }
}

function assertSettings(settings: TaskSettings, maxWriteBefore: number, now: number) {
  if (!Number.isSafeInteger(settings.writeBefore) || settings.writeBefore > maxWriteBefore || settings.writeBefore <= now) {
    throw Error("ECS_FIRST_OPEN_MANAGEMENT_SCOPE");
  }
}

function assertManagement({ management, reader }: FirstOpenTaskResources, identity: TaskIdentity, environment?: FirstOpenEnvironmentScope) {
  if (management.databaseProfile !== "full_password" || management.express || management.config.workerEnabled || management.config.applyEnabled ||
      management.config.expectedAccountId !== (environment?.account ?? FIRST_OPEN_TASK_ACCOUNT) ||
      management.config.expectedRegion !== (environment?.region ?? FIRST_OPEN_TASK_REGION) ||
      management.config.workerRoleArn !== identity.roleArn || !management.dependencies.tenantExternalOperationCoordinator ||
      !management.dependencies.tenantDatabase || typeof reader?.capture !== "function") {
    throw Error("ECS_FIRST_OPEN_MANAGEMENT_SCOPE");
  }
}

function bindAcknowledgedApproval(ports: Pick<EcsFirstOpenPorts, "readApproval">, approval: ApprovedExecution, signal: AbortSignal) {
  const readApproval = ports.readApproval;
  ports.readApproval = async (id) => {
    signal.throwIfAborted();
    if (id !== approval.executionId) return null;
    const row = await readApproval(id);
    return row && Object.entries(approval).every(([key, value]) => row[key as keyof ApprovedExecution] === value) ? row : null;
  };
}

export async function runPreparedFirstOpenTask(executionId: string, options: FirstOpenPrepareOptions) {
  return runPrepared(executionId, await prepareFirstOpenTaskRuntime(executionId, options));
}

export async function runPreparedFirstOpenWebChild(executionId: string, options: FirstOpenPrepareOptions, child: WebChild) {
  if (options.createAdmission) return runAdmittedWebChild(executionId, options, child, options.createAdmission);
  return runPrepared(executionId, await prepareFirstOpenWebChildRuntime(executionId, options, child));
}

async function runAdmittedWebChild(executionId: string, options: FirstOpenPrepareOptions, child: WebChild,
  createAdmission: FirstOpenTaskAdmissionFactory) {
  if (!Number.isSafeInteger(child.pid) || child.pid <= 0 || !/^[a-f0-9]{64}$/.test(child.tokenSha256)) {
    throw Error("WEB_FIRST_OPEN_CHILD_SCOPE");
  }
  const { signal, now = Date.now } = options;
  const { approval, connections, identity, environment, maxWriteBefore } = await openAcknowledgedRuntime(executionId, options, child);
  try {
    if (!environment) throw Error("ECS_FIRST_OPEN_ENVIRONMENT_BINDING");
    const { taskArn, taskDefinitionArn } = identity;
    const receipt = { taskArn, taskDefinitionArn, pid: child.pid, tokenSha256: child.tokenSha256 };
    const { settings, prepareClaimed } = await createAdmission({ approval, identity, readDb: connections.readDb,
      repositorySql: connections.repositorySql, maxWriteBefore, signal, environment, child: receipt });
    assertSettings(settings, maxWriteBefore, now());
    const authority = createWebChildFirstOpenRdsAuthority({ ...identity, ...approval, writeBefore: settings.writeBefore }, environment, true);
    const config = { workerEnabled: false, applyEnabled: false, confirmation: "", environmentKey: environment.environmentKey,
      expectedAccountId: environment.account, expectedRegion: environment.region, workerRoleArn: environment.webRoleArn,
      leaseDurationMs: 60_000, pollIntervalMs: 5_000 };
    const ports: EcsFirstOpenAdmissionPorts = {
      ...createEcsFirstOpenControlPorts({ ...settings, ...connections, ...receipt, signal, environment, webChild: receipt,
        approvalLifecycle: options.approvalLifecycle }),
      environment, config, authority, now, approvalLifecycle: options.approvalLifecycle,
      async prepareClaimed(order, admit) {
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, order.approval.writeBefore - now()))]);
        bounded.throwIfAborted();
        const resources = await prepareClaimed(order, bounded, admit);
        assertManagement(resources, identity, environment);
        if (canonicalJson(resources.settings) !== canonicalJson(settings)) throw Error("ECS_FIRST_OPEN_MANAGEMENT_SCOPE");
        return { reader: resources.reader, management: { ...resources.management, rdsAuthority: authority } };
      },
    };
    bindAcknowledgedApproval(ports, approval, signal);
    await connections.verifyWriter();
    return await runEcsFirstOpen(executionId, ports);
  } finally {
    await connections.close();
  }
}

async function runPrepared(executionId: string, runtime: Awaited<ReturnType<typeof prepareFirstOpenRuntime>>) {
  try {
    await runtime.verifyWriter();
    return await runEcsFirstOpen(executionId, runtime.ports);
  } finally {
    await runtime.close();
  }
}
