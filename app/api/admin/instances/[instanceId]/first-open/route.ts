import { getDatabase } from "@/db";
import { requirePlatformAdminApi } from "@/lib/auth/admin-api";
import { createFirstOpenAdminHandlers } from "@/lib/deployments/first-open-admin-http";
import { createFirstOpenAdminStore } from "@/lib/deployments/first-open-admin-store";
import { env } from "cloudflare:workers";
import { readFirstOpenEnvironment } from "@/ops/platform-hosting-v1/first-open-environment";

export const dynamic = "force-dynamic";

const handlers = createFirstOpenAdminHandlers({
  authorize: requirePlatformAdminApi,
  store: () => createFirstOpenAdminStore(getDatabase()),
  approvalOptions: () => {
    const afterCommit = env.TECHLONG_FIRST_OPEN_WEB_CHILD;
    const reviewCheck = (env as unknown as { TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK?: unknown }).TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK;
    if (typeof afterCommit !== "function" || typeof reviewCheck !== "function") throw Error("FIRST_OPEN_WEB_CHILD_UNAVAILABLE");
    return {
      databaseProfile: "full_password",
      dispatchKind: "web_child",
      lifecycle: true,
      environment: readFirstOpenEnvironment(env as unknown as Record<string, string | undefined>),
      reviewCheck: review => { reviewCheck(review); },
      async afterCommit(executionId) { await afterCommit(executionId, getDatabase()); },
    };
  },
});

export const GET = handlers.GET;
export const POST = handlers.POST;
