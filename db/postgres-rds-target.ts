export const SAAS_CONTROL_DATABASE_MODE = "TECHLONG_SAAS_CONTROL_DATABASE_MODE";
export const RDS_CONTROL_DATABASE_MODE = "rds-postgresql";

type Environment = Readonly<Record<string, unknown>>;
type RdsConnection = {
  host: string;
  port: 5432;
  database: string;
  user: string;
  password: string;
};

const stringValue = (env: Environment, key: string) => typeof env[key] === "string" ? env[key] : "";

export function isRdsControlDatabaseDeployment(env: Environment) {
  return env.AWS_EXECUTION_ENV === "AWS_ECS_FARGATE" &&
    /^http:\/\/169\.254\.170\.2\/v4\/[a-zA-Z0-9-]{1,128}$/.test(stringValue(env, "ECS_CONTAINER_METADATA_URI_V4")) &&
    env.NODE_TLS_REJECT_UNAUTHORIZED !== "0";
}

/** Parse a pinned target after the caller has verified its host runtime. */
export function readRdsControlDatabaseTarget(env: Environment, urlKey = "TECHLONG_SAAS_CONTROL_RDS_URL"): RdsConnection {
  try {
    const region = stringValue(env, "AWS_REGION");
    const url = new URL(stringValue(env, urlKey));
    const host = stringValue(env, "TECHLONG_SAAS_CONTROL_RDS_HOST");
    const database = stringValue(env, "TECHLONG_SAAS_CONTROL_RDS_DATABASE");
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const regionSuffix = `.${region}.rds.amazonaws.com`;
    // RDS DB instance endpoints have an instance name and DNS identifier.
    // Cluster, proxy, alias and alternate-region endpoints are separate bindings.
    const instance = host.slice(0, -regionSuffix.length);
    if (!/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region) || !host.endsWith(regionSuffix) ||
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9]+$/.test(instance) ||
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        url.hostname !== host || (url.port && url.port !== "5432") ||
        !/^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/.test(database) || url.pathname !== `/${database}` ||
        !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(user) || !password || password.includes("\0") ||
        url.hash || [...url.searchParams].length !== 1 || url.searchParams.get("sslmode") !== "verify-full") {
      throw new Error();
    }
    return { host, port: 5432, database, user, password };
  } catch {
    // Driver/URL parse errors can contain the connection string.
    throw new Error("SAAS_CONTROL_RDS_TARGET_INVALID");
  }
}
