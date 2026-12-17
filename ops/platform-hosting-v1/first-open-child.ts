import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isFirstOpenExecutionId } from "../../lib/deployments/execution/ecs-first-open.ts";
import { checkFirstOpenImageDependencies } from "./first-open-image-dependencies.ts";
import { createFirstOpenRdsResourceFactory } from "./first-open-rds-resources.ts";
import { createFirstOpenClaimedResourceAdmission, type ClaimedFirstOpenMaterializer } from "./first-open-claimed-resources.ts";
import { bindFirstOpenInstallationProvisioning, type FirstOpenInstallationProvisioning } from "./first-open-tenant-materializer.ts";
import { readFirstOpenEnvironment } from "./first-open-environment.ts";
import { assertInstalledFirstOpenApproval, createInstalledFirstOpenProvisioning, FIRST_OPEN_INSTALLATION_ENV,
  FIRST_OPEN_INSTALLATION_SHA_ENV, readFirstOpenInstallation } from "./first-open-installation.ts";
import { readBoundRdsCa } from "./rds-ca.mjs";
import { assumeFirstOpenOrderSession } from "./first-open-order-session.ts";
import { runPreparedFirstOpenWebChild, type FirstOpenPrepareOptions } from "./first-open-task-runtime.ts";

type Options = Omit<FirstOpenPrepareOptions, "env" | "signal"> & {
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  verifyImage?: () => Promise<unknown>;
  run?: typeof runPreparedFirstOpenWebChild;
  materialize?: ClaimedFirstOpenMaterializer;
  installationProvisioning?: FirstOpenInstallationProvisioning;
  installationIo?: {
    media?: Parameters<typeof createInstalledFirstOpenProvisioning>[2];
    execution?: Parameters<typeof createInstalledFirstOpenProvisioning>[3];
    observeCleanupPermissions?: Parameters<typeof createInstalledFirstOpenProvisioning>[4];
    credentials?: Parameters<typeof bindFirstOpenInstallationProvisioning>[2];
    orderSessionClient?: NonNullable<Parameters<typeof assumeFirstOpenOrderSession>[1]>["client"];
  };
};

/** Production CLI supplies only args. The optional ports support locally
 * built verification fixtures, never environment-selected modules. */
export async function runFirstOpenWebChildCommand(args: readonly string[], options: Options = {}) {
  if (args.length !== 1 || !isFirstOpenExecutionId(args[0]) || !process.connected || !process.send) {
    throw Error("WEB_FIRST_OPEN_CHILD_SCOPE");
  }
  const { env = process.env, signal: suppliedSignal, verifyImage = checkFirstOpenImageDependencies,
    run = runPreparedFirstOpenWebChild, createResources, createAdmission, materialize: suppliedMaterializer,
    installationProvisioning, installationIo, ...ports } = options;
  const interrupted = new AbortController();
  const signals = [interrupted.signal, AbortSignal.timeout(3_600_000)];
  if (suppliedSignal) signals.push(suppliedSignal);
  const signal = AbortSignal.any(signals);
  const stop = () => interrupted.abort(Error("WEB_FIRST_OPEN_CHILD_INTERRUPTED"));
  process.once("disconnect", stop);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const tokenSha256 = createHash("sha256").update(randomBytes(32)).digest("hex");
  const announceReady = async () => {
    signal.throwIfAborted();
    if (!process.connected || !process.send) throw Error("WEB_FIRST_OPEN_CHILD_PARENT_UNAVAILABLE");
    await new Promise<void>((resolve, reject) => {
      process.send!({ type: "techlong-first-open-web-child-ready/v1", tokenSha256 }, error => {
        if (error) reject(Error("WEB_FIRST_OPEN_CHILD_PARENT_UNAVAILABLE"));
        else resolve();
      });
    });
    signal.throwIfAborted();
  };
  try {
    signal.throwIfAborted();
    await verifyImage();
    signal.throwIfAborted();
    const now = ports.now ?? Date.now;
    const overrides = Boolean(installationProvisioning || suppliedMaterializer || createAdmission || createResources);
    const hasInstalledMaterial = env[FIRST_OPEN_INSTALLATION_ENV] !== undefined || env[FIRST_OPEN_INSTALLATION_SHA_ENV] !== undefined;
    if (suppliedMaterializer && installationProvisioning || hasInstalledMaterial && (installationProvisioning || suppliedMaterializer || createAdmission)) {
      throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
    }
    const installed = hasInstalledMaterial || !overrides ? readFirstOpenInstallation(env, readFirstOpenEnvironment(env)) : undefined;
    const bindResources = createResources ?? createFirstOpenRdsResourceFactory(env,
      { now: ports.now, tenantExecutionRoleBoundaryArn: installed?.tenantExecutionRoleBoundaryArn }, "web_child");
    const provisioning = installed ? createInstalledFirstOpenProvisioning(installed, now, installationIo?.media,
      installationIo?.execution, installationIo?.observeCleanupPermissions) : installationProvisioning;
    const materialize = provisioning ?
      bindFirstOpenInstallationProvisioning(provisioning, environment => readBoundRdsCa(env, environment.region), installationIo?.credentials) :
      suppliedMaterializer;
    if (materialize && (!bindResources || createAdmission)) throw Error("WEB_FIRST_OPEN_PROVISIONING_SCOPE");
    const admission = materialize && bindResources ? createFirstOpenClaimedResourceAdmission({ materialize, bindResources,
      ...(installed && { scopeOrderIdentity: installationIo?.orderSessionClient ?
        (input: Parameters<typeof assumeFirstOpenOrderSession>[0]) => assumeFirstOpenOrderSession(input,
          { now, client: installationIo.orderSessionClient }) : assumeFirstOpenOrderSession }) }) : createAdmission;
    const admit: FirstOpenPrepareOptions["createAdmission"] = installed && admission ? async input => {
      await assertInstalledFirstOpenApproval(installed, input, now());
      return admission(input);
    } : admission;
    return await run(args[0], {
      ...ports, env, signal,
      createResources: bindResources, createAdmission: admit, ...(installed && { approvalLifecycle: true }),
    }, { pid: process.pid, tokenSha256, announceReady });
  } finally {
    process.removeListener("disconnect", stop);
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    if (process.connected) process.disconnect?.();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runFirstOpenWebChildCommand(process.argv.slice(2)).then(result => {
    if (result.completion?.outcome !== "activated") process.exitCode = 1;
  }).catch(() => { process.exitCode = 1; });
}
