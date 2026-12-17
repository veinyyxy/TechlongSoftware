import { getDatabase } from "@/db";
import { isFirstOpenAdmin, type FirstOpenAdminActor } from "./first-open-admin-http";
import { createFirstOpenAdminStore } from "./first-open-admin-store";
import { env } from "cloudflare:workers";
import { readFirstOpenEnvironment } from "../../ops/platform-hosting-v1/first-open-environment";
import type { FirstOpenPaymentMode } from "./first-open-payment-pin";

function store() {
  const mode = (env as unknown as { TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK?: { tenantPaymentMode?: FirstOpenPaymentMode } })
    .TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK?.tenantPaymentMode;
  return createFirstOpenAdminStore(getDatabase(), mode ? { tenantPaymentMode: mode,
    environment: readFirstOpenEnvironment(env as unknown as Record<string, string | undefined>) } : undefined);
}

async function readForInstancesPage<T>(read: () => Promise<T>, unavailable: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    // Keep the existing instance pages available while the T2 schema and grants await installation.
    if (error && typeof error === "object" && "code" in error &&
      (error.code === "42P01" || error.code === "42501" || error.code === "42703" || error.code === "42883")) return unavailable;
    throw error;
  }
}

export function listFirstOpenAdminSummaries(actor: FirstOpenAdminActor, instanceIds: readonly string[]) {
  if (!isFirstOpenAdmin(actor) || !instanceIds.length) return Promise.resolve([]);
  return readForInstancesPage(() => store().listSummaries(instanceIds, actor.id), []);
}

export function readFirstOpenForAdmin(actor: FirstOpenAdminActor, instanceId: string) {
  if (!isFirstOpenAdmin(actor)) return Promise.resolve(null);
  return readForInstancesPage(() => store().read(instanceId, actor.id), null);
}
