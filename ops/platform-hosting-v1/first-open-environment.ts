import { createHash } from "node:crypto";
import { isFirstOpenDirectIngress, type FirstOpenDirectIngress } from "../../lib/deployments/execution/first-open-tenant-network.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import type { DeploymentEnvironment } from "../../lib/deployments/environment.ts";

export const FIRST_OPEN_ENVIRONMENT_ENV = "TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON";
export const FIRST_OPEN_ENVIRONMENT_SHA_ENV = "TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256";

export type FirstOpenEnvironmentScope = Readonly<{
  version: "techlong/first-open-environment/v1";
  account: string;
  region: string;
  environmentId: string;
  environmentKey: string;
  cellKey: string;
  platformHost: string;
  tenantDomain: string;
  hostedZoneId: string;
  platformStackId: string;
  cellStackId: string;
  tenantStackPrefix: string;
  tenantRepository: string;
  tenantImage: string;
  platformRepository: string;
  webClusterArn: string;
  webTaskFamily: string;
  webRoleArn: string;
  provisionerRoleArn: string;
  cloudFormationRoleArn: string;
  tenantExecutionRoleArn: string;
  cleanupCallerArn: string;
  ownershipTableArn: string;
  baselineBucket: string;
  mediaBucket: string;
  tenantMediaRolePrefix: string;
  controlPublicKey: Readonly<{ arn: string; versionId: string; jsonKey?: string }>;
  ingress: FirstOpenDirectIngress;
  rds: Readonly<{ identifier: string; host: string; resourceId: string }>;
}>;

const hostname = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const stackSuffix = /^[A-Za-z][A-Za-z0-9-]{0,127}\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const repositoryName = /^[a-z0-9][a-z0-9._/-]{1,254}$/;
const roleName = /^[A-Za-z0-9+=,.@_-]+(?:\/[A-Za-z0-9+=,.@_-]+)*$/;
const names = ["account", "region", "environmentId", "environmentKey", "cellKey", "platformHost", "tenantDomain", "hostedZoneId",
  "platformStackId", "cellStackId", "tenantStackPrefix", "tenantRepository", "tenantImage", "platformRepository", "webClusterArn",
  "webTaskFamily", "webRoleArn", "provisionerRoleArn", "cloudFormationRoleArn", "tenantExecutionRoleArn", "cleanupCallerArn",
  "ownershipTableArn", "baselineBucket", "mediaBucket", "tenantMediaRolePrefix"] as const;

type Env = Readonly<Record<string, string | undefined>>;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const matches = (value: string, prefix: string, suffix: RegExp) => value.startsWith(prefix) && suffix.test(value.slice(prefix.length));

export function readFirstOpenEnvironment(env: Env): FirstOpenEnvironmentScope {
  try {
    const payload = env[FIRST_OPEN_ENVIRONMENT_ENV];
    if (!payload || Buffer.byteLength(payload) > 16_384 ||
      createHash("sha256").update(payload).digest("hex") !== env[FIRST_OPEN_ENVIRONMENT_SHA_ENV]) throw Error();
    const input: unknown = JSON.parse(payload);
    if (!record(input) || Object.keys(input).length !== names.length + 4 ||
      input.version !== "techlong/first-open-environment/v1" || !names.every(name => typeof input[name] === "string") ||
      !record(input.rds) || Object.keys(input.rds).length !== 3 || !isFirstOpenDirectIngress(input.ingress) ||
      !record(input.controlPublicKey) || Object.keys(input.controlPublicKey).some(key => !["arn", "versionId", "jsonKey"].includes(key))) throw Error();
    const scope = input as FirstOpenEnvironmentScope;
    const { account, region, rds, ingress, controlPublicKey } = scope;
    if (!/^\d{12}$/.test(account) || !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region) || /^(cn|us-gov|us-iso)/.test(region) ||
      ![scope.environmentId, scope.environmentKey, scope.cellKey, scope.webTaskFamily].every(value => id.test(value)) ||
      ![scope.platformHost, scope.tenantDomain].every(value => hostname.test(value)) ||
      !/^Z[A-Z0-9]{3,31}$/.test(scope.hostedZoneId) ||
      !/^[A-Za-z][A-Za-z0-9-]{0,103}-$/.test(scope.tenantStackPrefix) ||
      ![scope.platformStackId, scope.cellStackId].every(value => matches(value, `arn:aws:cloudformation:${region}:${account}:stack/`, stackSuffix)) ||
      scope.platformStackId === scope.cellStackId ||
      ![scope.tenantRepository, scope.platformRepository].every(value => matches(value, `${account}.dkr.ecr.${region}.amazonaws.com/`, repositoryName)) ||
      !matches(scope.tenantImage, scope.tenantRepository + "@sha256:", /^[a-f0-9]{64}$/) ||
      !matches(scope.webClusterArn, `arn:aws:ecs:${region}:${account}:cluster/`, id) ||
      !matches(ingress.clusterArn, `arn:aws:ecs:${region}:${account}:cluster/`, id) ||
      ![scope.webRoleArn, scope.provisionerRoleArn, scope.cloudFormationRoleArn, scope.tenantExecutionRoleArn]
        .every(value => matches(value, `arn:aws:iam::${account}:role/`, roleName)) ||
      new Set([scope.webRoleArn, scope.provisionerRoleArn, scope.cloudFormationRoleArn, scope.tenantExecutionRoleArn]).size !== 4 ||
      ![`arn:aws:iam::${account}:user/`, `arn:aws:iam::${account}:role/`].some(prefix => matches(scope.cleanupCallerArn, prefix, roleName)) ||
      !matches(scope.ownershipTableArn, `arn:aws:dynamodb:${region}:${account}:table/`, /^[A-Za-z0-9_.-]{3,255}$/) ||
      ![scope.baselineBucket, scope.mediaBucket].every(value => /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value)) ||
      !/^[A-Za-z0-9+=,.@_-]{1,31}-$/.test(scope.tenantMediaRolePrefix) ||
      typeof controlPublicKey.arn !== "string" ||
      !matches(controlPublicKey.arn, `arn:aws:secretsmanager:${region}:${account}:secret:`, /^[A-Za-z0-9/_.+=@-]+-[a-zA-Z0-9]{6}$/) ||
      typeof controlPublicKey.versionId !== "string" || !/^[A-Za-z0-9-]{32,64}$/.test(controlPublicKey.versionId) ||
      controlPublicKey.jsonKey !== undefined && (typeof controlPublicKey.jsonKey !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(controlPublicKey.jsonKey)) ||
      typeof rds.identifier !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(rds.identifier) ||
      typeof rds.resourceId !== "string" || !/^db-[A-Z0-9]{10,64}$/.test(rds.resourceId) ||
      typeof rds.host !== "string" || !rds.host.endsWith(`.${region}.rds.amazonaws.com`) ||
      !matches(rds.host.slice(0, -(`.${region}.rds.amazonaws.com`.length)), rds.identifier + ".", /^[a-z0-9]{1,64}$/)) throw Error();
    return Object.freeze({ ...scope, rds: Object.freeze(rds), ingress: Object.freeze(ingress), controlPublicKey: Object.freeze(controlPublicKey) });
  } catch {
    throw Error("ECS_FIRST_OPEN_ENVIRONMENT_BINDING");
  }
}

export function firstOpenTenantStackName(environment: FirstOpenEnvironmentScope, instanceId: string): string {
  const token = instanceId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-16);
  if (!token) throw Error("ECS_FIRST_OPEN_TENANT_STACK_SCOPE");
  return `${environment.tenantStackPrefix}tenant-${token}`;
}

export function isFirstOpenTenantHostname(hostname: string, tenantDomain: string) {
  const suffix = "." + tenantDomain;
  return hostname.endsWith(suffix) && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname.slice(0, -suffix.length));
}

export function matchesFirstOpenEnvironment(environment: DeploymentEnvironment, scope: FirstOpenEnvironmentScope) {
  return environment.id === scope.environmentId && environment.key === scope.environmentKey &&
    environment.expectedAccountId === scope.account && environment.region === scope.region &&
    environment.cellKey === scope.cellKey && environment.baseDomain === scope.tenantDomain &&
    environment.status === "active" && !environment.applyEnabled &&
    canonicalJson(environment.policy.firstOpenEnvironment ?? null) === canonicalJson(scope);
}
