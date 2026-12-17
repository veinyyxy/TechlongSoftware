import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { createFirstOpenChildDispatchStore } from "../../lib/deployments/execution/ecs-first-open-dispatch-store.ts";
import { isFirstOpenDispatchLookupId } from "../../lib/deployments/first-open-admin-store.ts";
import { attestFirstOpenWebChildHost, readFirstOpenWebChildBinding } from "./first-open-task-identity.ts";
import { readFirstOpenEnvironment } from "./first-open-environment.ts";
import type { FirstOnboardingReview } from "../../lib/deployments/first-onboarding.ts";
import { FIRST_OPEN_INSTALLATION_ENV, FIRST_OPEN_INSTALLATION_SHA_ENV, assertInstalledFirstOpenReview,
  readFirstOpenInstallation, readInstalledFirstOpenDispatchSelection } from "./first-open-installation.ts";

type Env = Readonly<Record<string, string | undefined>>;
type Store = ReturnType<typeof createFirstOpenChildDispatchStore>;
type Host = Parameters<Store["begin"]>[1];

const childEnvironmentKeys = [
  "AWS_EXECUTION_ENV", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "ECS_CONTAINER_METADATA_URI_V4", "TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED",
  "TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_JSON", "TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING_SHA256",
  "TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON", "TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256",
  FIRST_OPEN_INSTALLATION_ENV, FIRST_OPEN_INSTALLATION_SHA_ENV,
  "TECHLONG_SAAS_CONTROL_DATABASE_MODE", "TECHLONG_SAAS_CONTROL_RDS_HOST", "TECHLONG_SAAS_CONTROL_RDS_DATABASE",
  "TECHLONG_PLATFORM_RDS_CA_PEM", "TECHLONG_PLATFORM_RDS_CA_SHA256",
  "TECHLONG_FIRST_OPEN_CONTROL_READ_RDS_URL",
] as const;

function readReadyMessage(message: unknown) {
  if (typeof message !== "object" || message === null || Object.keys(message).length !== 2 ||
      !("type" in message) || message.type !== "techlong-first-open-web-child-ready/v1" ||
      !("tokenSha256" in message) || typeof message.tokenSha256 !== "string" || !/^[a-f0-9]{64}$/.test(message.tokenSha256)) return null;
  return message.tokenSha256;
}

/** The database owns the start permit. Losing a response or a process never grants another permit. */
export async function launchFirstOpenWebChild(executionId: string, host: Host, store: Store,
  startChild: (executionId: string) => ChildProcess, readyTimeoutMs = 20_000) {
  if (!isFirstOpenDispatchLookupId(executionId) || !await store.begin(executionId, host)) return;
  let child: ChildProcess;
  try {
    child = startChild(executionId);
  } catch {
    await store.finish(executionId, host, { status: "failed" });
    return;
  }

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(done => {
    child.once("exit", (code, signal) => done({ code, signal }));
  });
  const launch = await new Promise<Parameters<Store["finish"]>[2]>(done => {
    let spawned = false;
    const settle = (result: Parameters<Store["finish"]>[2]) => {
      clearTimeout(timer);
      done(result);
    };
    const timer = setTimeout(() => {
      settle({ status: "unknown" });
      child.kill();
    }, readyTimeoutMs);
    timer.unref();
    child.once("spawn", () => { spawned = true; });
    child.on("error", () => settle({ status: spawned ? "unknown" : "failed" }));
    child.once("message", (message: unknown) => {
      const tokenSha256 = readReadyMessage(message);
      const pid = child.pid;
      if (!tokenSha256 || !pid || !Number.isSafeInteger(pid) || pid < 1) {
        settle({ status: "unknown" });
        child.kill();
        return;
      }
      settle({ status: "acknowledged", pid, tokenSha256 });
    });
    void exited.then(() => settle({ status: "unknown" }));
  });
  if (launch.status === "acknowledged") {
    try {
      await store.finish(executionId, host, launch);
    } finally {
      // A lost acknowledgement response may still have committed. The exact
      // exit observation only applies to the persisted launch identity.
      void exited.then(exit => store.recordExit(executionId, host, {
        ...exit, pid: launch.pid, tokenSha256: launch.tokenSha256,
      })).catch(() => console.error("FIRST_OPEN_WEB_CHILD_EXIT_UNCONFIRMED"));
    }
    return;
  }
  await store.finish(executionId, host, launch);
}

export function createFirstOpenWebChildBinding(environment: Env) {
  return () => {
    if (environment.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED !== "true") return undefined;
    const scope = readFirstOpenEnvironment(environment);
    const installation = readFirstOpenInstallation(environment, scope);
    const binding = readFirstOpenWebChildBinding(environment);
    const writer = environment.TECHLONG_FIRST_OPEN_CONTROL_WRITE_RDS_URL;
    if (!writer || !environment.TECHLONG_FIRST_OPEN_CONTROL_READ_RDS_URL || writer === environment.TECHLONG_SAAS_CONTROL_RDS_URL) {
      throw Error("FIRST_OPEN_WEB_CHILD_DATABASE_BINDING");
    }
    return async (executionId: string, db: ApplicationDatabase) => {
      const selection = await readInstalledFirstOpenDispatchSelection(installation, scope, executionId, db, Date.now());
      if (!selection) return;
      const host = await attestFirstOpenWebChildHost({ env: environment, binding, signal: AbortSignal.timeout(5_000) });
      const env: NodeJS.ProcessEnv = { NODE_ENV: "production", PATH: "/usr/local/bin:/usr/bin:/bin", TECHLONG_SAAS_CONTROL_RDS_URL: writer };
      for (const key of childEnvironmentKeys) if (environment[key] !== undefined) env[key] = environment[key];
      const store = createFirstOpenChildDispatchStore(db, scope, { lifecycle: true });
      const guardedStore = { ...store, begin: (id: string, currentHost: Host) => store.begin(id, currentHost, selection) };
      await launchFirstOpenWebChild(executionId, host, guardedStore, id =>
        spawn(process.execPath, [resolve("ops/platform-hosting-v1/first-open-child.mjs"), id], {
          env, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true, shell: false,
        }));
    };
  };
}

export function createFirstOpenWebReviewBinding(environment: Env) {
  return () => {
    if (environment.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED !== "true") return undefined;
    const scope = readFirstOpenEnvironment(environment);
    const installation = readFirstOpenInstallation(environment, scope);
    return Object.assign((review: FirstOnboardingReview) => assertInstalledFirstOpenReview(installation, scope, review, Date.now()),
      { tenantPaymentMode: installation.tenantPayment.mode });
  };
}
