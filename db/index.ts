import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { getPostgresDatabase } from "./postgres";

const stripeWebhookDatabase = new AsyncLocalStorage<ApplicationDatabase>();

export function getDatabase() {
  return stripeWebhookDatabase.getStore() ?? getPostgresDatabase();
}

export function withStripeWebhookDatabase<T>(database: ApplicationDatabase, run: () => Promise<T>) {
  return stripeWebhookDatabase.run(database, run);
}

/**
 * The original Sites D1 database remains bound as a read-only rollback source
 * during the Neon cutover. Application requests must use getDatabase().
 */
export function getLegacyD1() {
  if (!env.DB) {
    throw new Error(
      "Cloudflare D1 binding `DB` is unavailable. Set the `d1` field in .openai/hosting.json to `DB` and apply the generated migration.",
    );
  }

  return env.DB;
}
