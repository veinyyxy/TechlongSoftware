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
