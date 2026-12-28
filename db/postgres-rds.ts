import { X509Certificate } from "node:crypto";
import {
  createPostgresDatabase,
  type PostgresResult,
  type PostgresStatement,
} from "./postgres-adapter.ts";
import { isRdsControlDatabaseDeployment, readRdsControlDatabaseTarget, RDS_CONTROL_DATABASE_MODE,
  SAAS_CONTROL_DATABASE_MODE } from "./postgres-rds-target.ts";
import { readSandboxPurchaseConfiguration } from "../lib/purchases/sandbox-first-purchase-config.ts";

export { readRdsControlDatabaseTarget, RDS_CONTROL_DATABASE_MODE, SAAS_CONTROL_DATABASE_MODE } from "./postgres-rds-target.ts";

type Environment = Readonly<Record<string, string | undefined>>;
type RdsConnection = ReturnType<typeof readRdsControlDatabaseTarget>;

export function readRdsControlDatabaseEnvironment(env: Environment): RdsConnection | null {
  const mode = env[SAAS_CONTROL_DATABASE_MODE];
  if (mode === undefined || mode === "neon") return null;
  if (mode !== RDS_CONTROL_DATABASE_MODE || !isRdsControlDatabaseDeployment(env) ||
      (env.TECHLONG_SANDBOX_FIRST_PURCHASE === "true" && !readSandboxPurchaseConfiguration(env))) {
    throw new Error("SAAS_CONTROL_RDS_DEPLOYMENT_REQUIRED");
  }

  return readRdsControlDatabaseTarget(env);
}

export function rdsControlPoolOptions(connection: RdsConnection, ca: string) {
  try {
    if (!ca || ca.length > 512 * 1024) throw new Error();
    const blocks = ca.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    if (!blocks?.length || !blocks.every(block => new X509Certificate(block).ca)) throw new Error();
  } catch {
    throw new Error("SAAS_CONTROL_RDS_CA_INVALID");
  }
  // Pass parsed fields, so pg cannot replace ssl settings from a connection URI.
  return {
    ...connection,
    ssl: { ca, rejectUnauthorized: true as const, servername: connection.host, minVersion: "TLSv1.2" as const },
    application_name: "techlong-saas-control",
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    max: 10,
  };
}

type Queryable = {
  query(text: string, values?: (DatabaseValue | Buffer)[]): Promise<PostgresResult>;
};
type Pool = Queryable & {
  connect(): Promise<Queryable & { release(destroy?: boolean): void }>;
};

function execute(client: Queryable, statement: PostgresStatement) {
  return client.query(statement.text, statement.values.map(value =>
    value instanceof ArrayBuffer ? Buffer.from(value) : value));
}

export function createRdsPostgresDatabase(pool: Pool): ApplicationDatabase {
  return createPostgresDatabase({
    query: statement => execute(pool, statement),
    async batch(statements) {
      if (statements.length === 0) return [];
      const client = await pool.connect();
      let state: "begin" | "transaction" | "commit" | "done" = "begin";
      let discard = false;
      try {
        await client.query("BEGIN");
        state = "transaction";
        const results = [];
        for (const statement of statements) results.push(await execute(client, statement));
        state = "commit";
        await client.query("COMMIT");
        state = "done";
        return results;
      } catch (error) {
        // Failed BEGIN or an unknown COMMIT outcome cannot be safely reused.
        discard = state !== "transaction";
        if (state === "transaction") {
          try { await client.query("ROLLBACK"); } catch { discard = true; }
        }
        throw error;
      } finally {
        client.release(discard);
      }
    },
  });
}

/** Run a signed delivery on its own role and verify the commit on a different connection. */
export function createRdsStripeWebhookDatabase(pool: Pool, role: string, database: string, readPool = () => pool) {
  const scoped = (client: Queryable) => createPostgresDatabase({
    query: statement => execute(client, statement),
    async batch(statements) {
      const results = [];
      for (const statement of statements) results.push(await execute(client, statement));
      return results;
    },
  });
  async function verifyIdentity(client: Queryable) {
    const { rows } = await client.query("SELECT current_user AS role, current_database() AS database");
    if (rows.length !== 1 || rows[0].role !== role || rows[0].database !== database) throw Error("STRIPE_WEBHOOK_DATABASE_IDENTITY");
  }
  return Object.assign(createRdsPostgresDatabase(pool), {
    async verifyDelivery<T>(key: string, apply: (db: ApplicationDatabase) => Promise<T>,
      read: (db: ApplicationDatabase, result?: T) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      let state: "begin" | "transaction" | "commit" | "done" = "begin";
      let result: T | undefined;
      let discard = false;
      try {
        await verifyIdentity(client);
        await client.query("BEGIN");
        state = "transaction";
        await client.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))", [key]);
        result = await apply(scoped(client));
        state = "commit";
        await client.query("COMMIT");
        state = "done";
      } catch (error) {
        discard = state !== "transaction";
        if (state === "transaction") {
          try { await client.query("ROLLBACK"); } catch { discard = true; }
        }
        if (state !== "commit") throw error;
      } finally {
        // Keep a confirmed writer checked out until readback obtains a different session.
        if (state !== "done") client.release(discard);
      }
      try {
        const reader = await readPool().connect();
        try {
          await verifyIdentity(reader);
          return await read(scoped(reader), result);
        } finally { reader.release(); }
      } finally {
        if (state === "done") client.release();
      }
    },
  });
}
