import { getDatabase } from "@/db";
import { requirePlatformAdminApi } from "@/lib/auth/admin-api";
import { createFirstOpenAdminHandlers } from "@/lib/deployments/first-open-admin-http";
import { createFirstOpenAdminStore } from "@/lib/deployments/first-open-admin-store";
import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

const handlers = createFirstOpenAdminHandlers({
  authorize: requirePlatformAdminApi,
  store: () => createFirstOpenAdminStore(getDatabase()),
  approvalOptions: () => {
    const afterCommit = env.TECHLONG_FIRST_OPEN_WEB_CHILD;
    if (typeof afterCommit !== "function") throw Error("FIRST_OPEN_WEB_CHILD_UNAVAILABLE");
    return {
      databaseProfile: "full_password",
      dispatchKind: "web_child",
      async afterCommit(executionId) { await afterCommit(executionId, getDatabase()); },
    };
  },
});

export const GET = handlers.GET;
export const POST = handlers.POST;
