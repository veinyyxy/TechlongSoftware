export const FIRST_OPEN_SHARED_RDS_INSTANCE_ID = "techlong-sandbox-control-pg16";
export const FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE = "techlong_control";
export const FIRST_OPEN_SHARED_RDS_REGION = "ca-central-1";
export const FIRST_OPEN_SHARED_RDS_ENGINE_VERSION = "16.14";
export const FIRST_OPEN_SHARED_RDS_SERVER_VERSION = 160014;

export function isFirstOpenSharedRdsEndpoint(host, identifier = FIRST_OPEN_SHARED_RDS_INSTANCE_ID, region = FIRST_OPEN_SHARED_RDS_REGION) {
  if (typeof host !== "string") return false;
  const parts = host.split(".");
  return parts.length === 6 && parts[0] === identifier && /^[a-z0-9]{6,63}$/.test(parts[1]) &&
    parts[2] === region && parts.slice(3).join(".") === "rds.amazonaws.com";
}

export function sharedRdsTenantNames(stableIdentityHash) {
  if (typeof stableIdentityHash !== "string" || !/^[a-f0-9]{64}$/.test(stableIdentityHash)) {
    throw Error("FIRST_OPEN_SHARED_RDS_TENANT_IDENTITY");
  }
  return sharedRdsTenantNamesFromMarker(`tl_owner_${stableIdentityHash.slice(0, 32)}_g1`);
}

export function sharedRdsTenantNamesFromMarker(ownershipMarker) {
  const matched = typeof ownershipMarker === "string" && /^tl_owner_([a-f0-9]{32})_g1$/.exec(ownershipMarker);
  if (!matched) throw Error("FIRST_OPEN_SHARED_RDS_TENANT_IDENTITY");
  const prefix = `tenant_${matched[1].slice(0, 16)}`;
  return Object.freeze({ database: `${prefix}_db`, applicationRole: `${prefix}_role`, managementRole: `${prefix}_owner`,
    inspectorRole: `${prefix}_inspect`, ownershipMarker });
}
