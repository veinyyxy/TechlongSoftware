import { fileURLToPath } from "node:url";
import vinext from "vinext";
import { build, defineConfig, esmExternalRequirePlugin, normalizePath, type Plugin } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";
import { localPlatformWorkerConfig } from "./scripts/local-deployment-platform.mjs";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

const deploymentContracts = normalizePath(fileURLToPath(new URL("./lib/deployments/execution/", import.meta.url)));
const tenantManagementTls = normalizePath(fileURLToPath(new URL("./ops/platform-hosting-v1/tenant-management-tls.cjs", import.meta.url)));

function workerCommonJs(): Plugin {
  return {
    name: "worker-local-commonjs",
    apply: "serve",
    enforce: "pre",
    applyToEnvironment: ({ name }) => name === "rsc" || name === "ssr",
    async transform(_code, id) {
      if (!id.endsWith(".cjs") || (!id.startsWith(deploymentContracts) && id !== tenantManagementTls)) return;

      // The dev module runner receives ESM. Use the same CommonJS interop as
      // Cloudflare's dependency optimizer for Node built-ins in these local files.
      const result = await build({
        configFile: false,
        envDir: false,
        publicDir: false,
        logLevel: "silent",
        build: {
          lib: { entry: id, formats: ["es"], fileName: "worker-module" },
          write: false,
          minify: false,
          sourcemap: true,
          rolldownOptions: {
            platform: "neutral",
            plugins: [esmExternalRequirePlugin({ external: [/^node:/], skipDuplicateCheck: true })],
          },
        },
      });
      const output = Array.isArray(result) ? result[0].output[0] : undefined;
      if (output?.type !== "chunk") throw new Error(`Could not compile local Worker module ${id}`);
      for (const file of Object.keys(output.modules)) {
        if (file.startsWith(deploymentContracts) && file !== id) this.addWatchFile(file);
      }
      return { code: output.code, map: output.map };
    },
  };
}

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const localPlatformConfig = localPlatformWorkerConfig(process.env);

const localBindingConfig = {
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  ...localPlatformConfig,
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: "site-creator-d1",
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async () => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      host: localPlatformConfig ? "127.0.0.1" : "0.0.0.0",
      allowedHosts: ["terminal.local"],
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    plugins: [
      vinext(),
      sites(),
      workerCommonJs(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
