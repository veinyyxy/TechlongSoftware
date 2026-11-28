import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadFirstOpenBackend } from "./first-open-backend.mjs";

const runTool = promisify(execFile);
const toolOptions = { encoding: "utf8" as const, timeout: 5_000, maxBuffer: 4_096,
  env: { NODE_ENV: "production" as const, LANG: "C", PATH: "/usr/bin:/bin" } };

export class FirstOpenImageDependencyError extends Error {}

export async function checkFirstOpenImageDependencies() {
  try {
    const [backend, restore] = await Promise.all([
      loadFirstOpenBackend("/app/first-open-backend"),
      runTool("/usr/bin/pg_restore", ["--version"], toolOptions),
    ]);
    const { isPgRestore16_14, ...provenance } = backend;
    const pgRestore = restore.stdout.trim();
    if (!isPgRestore16_14(pgRestore) || provenance.atsRootCount !== 5) throw Error();
    return { ...provenance, pgRestore };
  } catch {
    throw new FirstOpenImageDependencyError("ECS_FIRST_OPEN_IMAGE_DEPENDENCIES");
  }
}
