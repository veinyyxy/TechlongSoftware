import { createHash } from "node:crypto";
import { isFirstOpenDispatchSelection, type FirstOpenDispatchSelection } from "../../lib/deployments/execution/ecs-first-open-dispatch.ts";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { checkedSharedTenantMediaInputs } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import type { SingleDeploymentClaimScope } from "../../lib/deployments/execution/single-deployment-scope.ts";
import { isFirstOpenPublicSubnetIds, isFirstOpenRdsIngress, isFirstOpenRdsPrivateSubnetIds,
  isFirstOpenSharedIngress } from "../../lib/deployments/execution/first-open-tenant-network.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT, isFirstOpenRoute53Endpoint } from "./first-open-https-scope.ts";
import type { FirstOpenCellBinding } from "./first-open-rds-cell.ts";
import type { createFirstOpenRdsControl } from "./first-open-rds-control.ts";
import type { FirstOpenRdsInspectorMaterial } from "./first-open-rds-inspector.ts";
import type { createFirstOpenRdsManagement } from "./first-open-rds-management.ts";
import type { FirstOpenTaskResources } from "./first-open-task-runtime.ts";
import type { FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { firstOpenTenantExecutionRoleName, firstOpenTenantExecutionStackName,
  type prepareFirstOpenTenantExecutionRole } from "./first-open-tenant-media.ts";

type ManagementInput = Parameters<typeof createFirstOpenRdsManagement>[0];
type ControlInput = Parameters<typeof createFirstOpenRdsControl>[0];
type Env = Readonly<Record<string, string | undefined>>;
export type FirstOpenResourceSecretPin = { arn: string; versionId: string };
export type FirstOpenTenantExecutionReceipt = Awaited<ReturnType<typeof prepareFirstOpenTenantExecutionRole>>;

export const FIRST_OPEN_RESOURCE_BINDING_ENV = "TECHLONG_FIRST_OPEN_RESOURCES_JSON";
export const FIRST_OPEN_RESOURCE_BINDING_SHA_ENV = "TECHLONG_FIRST_OPEN_RESOURCES_SHA256";
export const FIRST_OPEN_WEB_CHILD_RESOURCES_ENV = "TECHLONG_FIRST_OPEN_WEB_CHILD_RESOURCES_JSON";
export const FIRST_OPEN_WEB_CHILD_RESOURCES_SHA_ENV = "TECHLONG_FIRST_OPEN_WEB_CHILD_RESOURCES_SHA256";

export type FirstOpenRdsResourceBinding = {
  version: "techlong/ecs-first-open-resources/v2" | "techlong/ecs-first-open-resources/v3";
  selection: FirstOpenDispatchSelection;
  settings: FirstOpenTaskResources["settings"];
  scope: SingleDeploymentClaimScope;
  management: Omit<ManagementInput["scope"], "writeBefore" | "applicationSecretRef">;
  inspector: Omit<FirstOpenRdsInspectorMaterial, "tenant" | "privateSubnetIds" | "publicSubnetIds" | "trustStoreArn" | "tenantExecutionRoleArn"> & { tenant: Omit<FirstOpenRdsInspectorMaterial["tenant"], "databaseUrl">;
    readSecret?: FirstOpenResourceSecretPin; mediaPublicBaseUrl: string };
  databaseCredentialMode?: "process-lease/v1";
  tenantExecution?: FirstOpenTenantExecutionReceipt;
  ownershipTableArn: string;
  cell: FirstOpenCellBinding;
  applicationSecret: FirstOpenResourceSecretPin & { managementTlsFingerprintSha256?: string };
  controlPublicKey: FirstOpenResourceSecretPin & { jsonKey?: string };
  control: { credentials: ControlInput["credentials"]; configurationSchemaSha256: string };
};

const fields = ["version", "selection", "settings", "scope", "management", "inspector", "ownershipTableArn", "cell",
  "applicationSecret", "controlPublicKey", "control"];
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value: unknown, keys: string[]) => record(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function assertFirstOpenTenantExecutionReceipt(receipt: FirstOpenTenantExecutionReceipt,
  environment: FirstOpenEnvironmentScope, instanceId: string, secret: FirstOpenResourceSecretPin) {
  const stackPrefix = `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/` +
    firstOpenTenantExecutionStackName(environment, instanceId) + "/";
  const boundaryPrefix = `arn:aws:iam::${environment.account}:policy/`;
  const secretPrefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:`;
  const roleArn = `arn:aws:iam::${environment.account}:role/${firstOpenTenantExecutionRoleName(environment, instanceId)}`;
  if (!exactKeys(receipt, ["stackId", "roleArn", "roleId", "policyDocumentSha256", "effectiveScopeReadbackSha256", "boundaryProof", "applicationSecret"]) ||
      receipt.roleArn !== roleArn || receipt.roleArn === environment.tenantExecutionRoleArn || typeof receipt.roleId !== "string" ||
      !/^AROA[A-Z0-9]{16,32}$/.test(receipt.roleId) || typeof receipt.stackId !== "string" || !receipt.stackId.startsWith(stackPrefix) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(receipt.stackId.slice(stackPrefix.length)) ||
      !digest(receipt.policyDocumentSha256) || !digest(receipt.effectiveScopeReadbackSha256) ||
      !exactKeys(receipt.boundaryProof, ["arn", "versionId", "policyDocumentSha256"]) ||
      typeof receipt.boundaryProof.arn !== "string" || !receipt.boundaryProof.arn.startsWith(boundaryPrefix) ||
      !/^[A-Za-z0-9/_+=.@-]{1,255}$/.test(receipt.boundaryProof.arn.slice(boundaryPrefix.length)) ||
      typeof receipt.boundaryProof.versionId !== "string" || !/^v[1-9][0-9]{0,8}$/.test(receipt.boundaryProof.versionId) ||
      !digest(receipt.boundaryProof.policyDocumentSha256) || !exactKeys(receipt.applicationSecret, ["arn", "versionId"]) ||
      typeof secret.arn !== "string" || !secret.arn.startsWith(secretPrefix) || secret.arn === environment.controlPublicKey.arn ||
      !/^[A-Za-z0-9/_+=.@-]{1,504}-[A-Za-z0-9]{6}$/.test(secret.arn.slice(secretPrefix.length)) ||
      typeof secret.versionId !== "string" || !/^[A-Za-z0-9-]{32,64}$/.test(secret.versionId) ||
      receipt.applicationSecret.arn !== secret.arn || receipt.applicationSecret.versionId !== secret.versionId) {
    throw Error("WEB_FIRST_OPEN_TENANT_EXECUTION_RECEIPT_SCOPE");
  }
}

/** A Web host can carry reviewed pins for more than one execution. The
 * stored approval selects the exact resource scope; no process argument
 * selects a resource, a file, or a configuration version. */
export function readFirstOpenWebChildResourceBinding(env: Env, selection: FirstOpenDispatchSelection) {
  const payload = env[FIRST_OPEN_WEB_CHILD_RESOURCES_ENV];
  try {
    if (!payload || Buffer.byteLength(payload) > 96_000 ||
        createHash("sha256").update(payload).digest("hex") !== env[FIRST_OPEN_WEB_CHILD_RESOURCES_SHA_ENV]) throw Error();
    const items: unknown = JSON.parse(payload);
    if (!Array.isArray(items) || items.length === 0 || items.length > 8) throw Error();
    const pins = new Map<string, FirstOpenRdsResourceBinding>();
    for (const item of items) {
      if (!record(item)) throw Error();
      const document = JSON.stringify(item);
      const pin = readFirstOpenRdsResourceBinding({
        [FIRST_OPEN_RESOURCE_BINDING_ENV]: document,
        [FIRST_OPEN_RESOURCE_BINDING_SHA_ENV]: createHash("sha256").update(document).digest("hex"),
      });
      if (!pin) throw Error();
      const key = canonicalJson(pin.selection);
      if (pins.has(key)) throw Error();
      pins.set(key, pin);
    }
    const selected = pins.get(canonicalJson(selection));
    if (selected) return selected;
  } catch { /* don't expose a partially parsed resource pin */ }
  throw Error("WEB_FIRST_OPEN_RESOURCE_BINDING_SCOPE");
}

/** Parse only the reviewed, pre-registration material shared by the launcher and the worker. */
export function readFirstOpenRdsResourceBinding(env: Env, environment?: FirstOpenEnvironmentScope): FirstOpenRdsResourceBinding | undefined {
  const payload = env[FIRST_OPEN_RESOURCE_BINDING_ENV];
  const digest = env[FIRST_OPEN_RESOURCE_BINDING_SHA_ENV];
  if (payload === undefined && digest === undefined) return undefined;
  try {
    if (payload && Buffer.byteLength(payload) <= 24_576 && createHash("sha256").update(payload).digest("hex") === digest) {
      const value: unknown = JSON.parse(payload);
      if (record(value) && ["techlong/ecs-first-open-resources/v2", "techlong/ecs-first-open-resources/v3"].includes(value.version as string) &&
        Object.keys(value).length === fields.length + Number(Object.hasOwn(value, "databaseCredentialMode")) + Number(Object.hasOwn(value, "tenantExecution")) &&
        fields.every(field => Object.hasOwn(value, field)) &&
        isFirstOpenDispatchSelection(value.selection, environment)) {
        const pin = value as FirstOpenRdsResourceBinding;
        if ([pin.settings, pin.scope, pin.management, pin.cell, pin.control, pin.inspector, pin.inspector.tenant,
          pin.inspector.sampling, pin.inspector.ingress, pin.management.target, pin.management.fence, pin.cell.cleanup,
          pin.control.credentials, pin.applicationSecret, pin.controlPublicKey].every(record) &&
          (Object.hasOwn(pin, "databaseCredentialMode") ?
            pin.version === "techlong/ecs-first-open-resources/v3" && Boolean(environment) &&
              pin.databaseCredentialMode === "process-lease/v1" && !Object.hasOwn(pin.management, "managementSecret") &&
              !Object.hasOwn(pin.inspector, "readSecret") :
            record(pin.management.managementSecret) && record(pin.inspector.readSecret)) &&
          !["privateSubnetIds", "publicSubnetIds", "trustStoreArn", "tenantExecutionRoleArn"].some(key => Object.hasOwn(pin.inspector, key)) &&
          !Object.hasOwn(pin.inspector.tenant, "databaseUrl")) {
          const { ingress, route53Endpoint } = pin.inspector;
          if (Object.hasOwn(pin, "tenantExecution")) {
            if (!environment || pin.databaseCredentialMode !== "process-lease/v1" || !pin.tenantExecution) throw Error();
            assertFirstOpenTenantExecutionReceipt(pin.tenantExecution, environment, pin.selection.instanceId, pin.applicationSecret);
          }
          const { persistence } = pin.inspector.sampling;
          if (persistence !== undefined && !record(persistence)) throw Error();
          const sharedMedia = persistence && checkedSharedTenantMediaInputs(persistence, pin.selection.instanceId, environment);
          if (sharedMedia && pin.version !== "techlong/ecs-first-open-resources/v3") throw Error();
          if (pin.version === "techlong/ecs-first-open-resources/v3" ?
            isFirstOpenSharedIngress(ingress) && isFirstOpenPublicSubnetIds(pin.cell.publicSubnetIds) && !Object.hasOwn(pin.cell, "privateSubnetIds") &&
            route53Endpoint === FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT && [ingress.dnsName, "dualstack." + ingress.dnsName].includes(pin.settings.dnsTarget) :
            isFirstOpenRdsIngress(ingress) && isFirstOpenRdsPrivateSubnetIds(pin.cell.privateSubnetIds) && !Object.hasOwn(pin.cell, "publicSubnetIds") &&
            isFirstOpenRoute53Endpoint(route53Endpoint) && [ingress.public.dnsName, "dualstack." + ingress.public.dnsName].includes(pin.settings.dnsTarget)) return pin;
        }
      }
    }
  } catch { /* Keep the binding contents out of parse errors. */ }
  throw Error("ECS_FIRST_OPEN_RESOURCE_BINDING");
}
