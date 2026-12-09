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

type ManagementInput = Parameters<typeof createFirstOpenRdsManagement>[0];
type ControlInput = Parameters<typeof createFirstOpenRdsControl>[0];
type Env = Readonly<Record<string, string | undefined>>;
export type FirstOpenResourceSecretPin = { arn: string; versionId: string };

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
  inspector: Omit<FirstOpenRdsInspectorMaterial, "tenant" | "privateSubnetIds" | "publicSubnetIds" | "trustStoreArn"> & { tenant: Omit<FirstOpenRdsInspectorMaterial["tenant"], "databaseUrl">;
    readSecret: FirstOpenResourceSecretPin; mediaPublicBaseUrl: string };
  ownershipTableArn: string;
  cell: FirstOpenCellBinding;
  applicationSecret: FirstOpenResourceSecretPin;
  controlPublicKey: FirstOpenResourceSecretPin & { jsonKey?: string };
  control: { credentials: ControlInput["credentials"]; configurationSchemaSha256: string };
};

const fields = ["version", "selection", "settings", "scope", "management", "inspector", "ownershipTableArn", "cell",
  "applicationSecret", "controlPublicKey", "control"];
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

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
export function readFirstOpenRdsResourceBinding(env: Env): FirstOpenRdsResourceBinding | undefined {
  const payload = env[FIRST_OPEN_RESOURCE_BINDING_ENV];
  const digest = env[FIRST_OPEN_RESOURCE_BINDING_SHA_ENV];
  if (payload === undefined && digest === undefined) return undefined;
  try {
    if (payload && Buffer.byteLength(payload) <= 24_576 && createHash("sha256").update(payload).digest("hex") === digest) {
      const value: unknown = JSON.parse(payload);
      if (record(value) && ["techlong/ecs-first-open-resources/v2", "techlong/ecs-first-open-resources/v3"].includes(value.version as string) &&
        Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field)) &&
        isFirstOpenDispatchSelection(value.selection)) {
        const pin = value as FirstOpenRdsResourceBinding;
        if ([pin.settings, pin.scope, pin.management, pin.cell, pin.control, pin.inspector, pin.inspector.tenant,
          pin.inspector.sampling, pin.inspector.ingress, pin.management.target, pin.management.fence, pin.cell.cleanup,
          pin.control.credentials, pin.applicationSecret, pin.controlPublicKey, pin.inspector.readSecret].every(record) &&
          !["privateSubnetIds", "publicSubnetIds", "trustStoreArn"].some(key => Object.hasOwn(pin.inspector, key)) &&
          !Object.hasOwn(pin.inspector.tenant, "databaseUrl")) {
          const { ingress, route53Endpoint } = pin.inspector;
          const { persistence } = pin.inspector.sampling;
          if (persistence !== undefined && !record(persistence)) throw Error();
          const sharedMedia = persistence && checkedSharedTenantMediaInputs(persistence, pin.selection.instanceId);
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
