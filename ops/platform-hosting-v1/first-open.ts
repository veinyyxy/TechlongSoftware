import { pathToFileURL } from "node:url";
import { isFirstOpenExecutionId, runEcsFirstOpen, type EcsFirstOpenPorts } from "../../lib/deployments/execution/ecs-first-open.ts";
import { checkFirstOpenImageDependencies, FirstOpenImageDependencyError } from "./first-open-image-dependencies.ts";
import { createFirstOpenRdsResourceFactory } from "./first-open-rds-resources.ts";
import { runPreparedFirstOpenTask } from "./first-open-task-runtime.ts";

export { createEcsFirstOpenTaskPorts } from "../../lib/deployments/execution/ecs-first-open-runtime.ts";
export { createFirstOpenRdsManagement } from "./first-open-rds-management.ts";
export { createFirstOpenRdsInspector } from "./first-open-rds-inspector.ts";
export { createTenantPostgresAdapter, tenantRdsApplicationConfiguration } from "./first-open-tenant-postgres.mjs";
export { prepareFirstOpenTaskRuntime, runPreparedFirstOpenTask, type FirstOpenTaskResourceFactory } from "./first-open-task-runtime.ts";
export { checkFirstOpenImageDependencies } from "./first-open-image-dependencies.ts";

class FirstOpenEntryError extends Error {}

type EntryOptions = Omit<Parameters<typeof runPreparedFirstOpenTask>[1], "env" | "signal" | "createResources"> & {
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  verifyImage?: () => Promise<unknown>;
  resourceAdapters?: Parameters<typeof createFirstOpenRdsResourceFactory>[1];
};

async function runRuntime(executionId: string, {
  env = process.env, signal = AbortSignal.timeout(3_600_000), verifyImage = checkFirstOpenImageDependencies,
  resourceAdapters, ...runtimeOptions
}: EntryOptions = {}) {
  await verifyImage();
  try {
    const createResources = createFirstOpenRdsResourceFactory(env, { now: runtimeOptions.now, ...resourceAdapters });
    return await runPreparedFirstOpenTask(executionId, { ...runtimeOptions, env, signal, createResources });
  } catch (error) {
    if (error instanceof Error && error.message === "ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE") {
      throw new FirstOpenEntryError(error.message);
    }
    throw error;
  }
}

export async function runFirstOpenCommand(args: readonly string[], loadPorts?: (executionId: string) => Promise<EcsFirstOpenPorts>, options?: EntryOptions) {
  if (args.length !== 1 || !isFirstOpenExecutionId(args[0])) throw new FirstOpenEntryError("ECS_FIRST_OPEN_EXECUTION_ID");
  return loadPorts ? runEcsFirstOpen(args[0], await loadPorts(args[0])) : runRuntime(args[0], options);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runFirstOpenCommand(process.argv.slice(2)).catch(error => {
    console.error(error instanceof FirstOpenEntryError || error instanceof FirstOpenImageDependencyError
      ? error.message : "ECS_FIRST_OPEN_STOPPED");
    process.exitCode = 1;
  });
}
