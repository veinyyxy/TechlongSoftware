import { tenantRuntimeManagementSecretExactJsonKeys } from "../../lib/deployments/execution/tenant-aws-one-shot-adapters.ts";
import tenantManagementTls from "./tenant-management-tls.cjs";

export type TenantManagementTlsPin = Readonly<{
  arn: string;
  versionId: string;
  managementTlsFingerprintSha256: string;
}>;

type Version = { arn: string; versionId: string; material: Record<string, string> };
export type TenantManagementTlsRotation = Readonly<{ hostname: string; previous: TenantManagementTlsPin; candidate: TenantManagementTlsPin }>;
type FixedVersionStore = {
  read(arn: string, versionId: string, signal: AbortSignal): Promise<Version | null>;
  /** Stage one version of the same Secret under the caller's durable request token. */
  stage(version: Version, signal: AbortSignal): Promise<void>;
};
type WorkloadVersion = Readonly<{ pin: TenantManagementTlsPin; ready: boolean; previousTasks: number }>;
type Workload = {
  read(signal: AbortSignal): Promise<WorkloadVersion>;
  publish(pin: TenantManagementTlsPin, signal: AbortSignal): Promise<void>;
};

const versionPattern = /^[A-Za-z0-9-]{32,64}$/;
const fingerprintPattern = /^[a-f0-9]{64}$/;
const secretPattern = /^arn:aws:secretsmanager:[a-z]{2}(?:-[a-z]+)+-\d:\d{12}:secret:[A-Za-z0-9/_.+=@-]+-[A-Za-z0-9]{6}$/;
const businessKeys = tenantRuntimeManagementSecretExactJsonKeys.filter(key => !key.startsWith("management_tls_"));

function fail(reason: string): never {
  throw Error(`TENANT_MANAGEMENT_TLS_ROTATION_${reason}`);
}

function validPin(pin: TenantManagementTlsPin) {
  return Boolean(pin) && secretPattern.test(pin.arn) && versionPattern.test(pin.versionId) && fingerprintPattern.test(pin.managementTlsFingerprintSha256);
}

function matches(a: TenantManagementTlsPin, b: TenantManagementTlsPin) {
  return a.arn === b.arn && a.versionId === b.versionId && a.managementTlsFingerprintSha256 === b.managementTlsFingerprintSha256;
}

function checkVersion(version: Version | null, arn: string, versionId: string): Version {
  if (!version || version.arn !== arn || version.versionId !== versionId ||
      Object.keys(version.material).length !== tenantRuntimeManagementSecretExactJsonKeys.length ||
      tenantRuntimeManagementSecretExactJsonKeys.some(key => typeof version.material[key] !== "string" || !version.material[key].length)) fail("VERSION");
  return version;
}

async function readVersion(store: FixedVersionStore, arn: string, versionId: string, signal: AbortSignal) {
  try {
    return await store.read(arn, versionId, signal);
  } catch {
    signal.throwIfAborted();
    return fail("SECRET_READ");
  }
}

/**
 * Preserve the active binding while staging an independently read candidate in
 * the same Secret. A receipt contains public identity metadata only.
 */
export async function prepareTenantManagementTlsRotation(input: {
  hostname: string;
  previous: TenantManagementTlsPin;
  candidateVersionId: string;
  store: FixedVersionStore;
  signal: AbortSignal;
}, { generate = tenantManagementTls.generateTenantManagementTls, now = Date.now } = {}): Promise<TenantManagementTlsRotation> {
  const { hostname, previous, candidateVersionId, store, signal } = input;
  signal.throwIfAborted();
  if (!validPin(previous) || !versionPattern.test(candidateVersionId) || previous.versionId === candidateVersionId) fail("PLAN");
  const prior = checkVersion(await readVersion(store, previous.arn, previous.versionId, signal), previous.arn, previous.versionId);
  tenantManagementTls.inspectTenantManagementTlsRotationSource(prior.material, hostname,
    { now: now(), fingerprint: previous.managementTlsFingerprintSha256 });
  let found = await readVersion(store, previous.arn, candidateVersionId, signal);
  if (!found) {
    const replacement = await generate(hostname, { signal });
    signal.throwIfAborted();
    if (Object.keys(replacement).length !== 2 ||
      !Object.hasOwn(replacement, "management_tls_certificate") || !Object.hasOwn(replacement, "management_tls_private_key")) fail("GENERATOR");
    const material = { ...prior.material, ...replacement };
    tenantManagementTls.inspectTenantManagementTls(replacement, hostname, { now: now() });
    try {
      await store.stage({ arn: previous.arn, versionId: candidateVersionId, material }, signal);
    } catch {
      signal.throwIfAborted();
    }
    found = await readVersion(store, previous.arn, candidateVersionId, signal);
    if (!found) fail("SECRET_WRITE_UNCONFIRMED");
  }
  signal.throwIfAborted();
  const next = checkVersion(found, previous.arn, candidateVersionId);
  if (businessKeys.some(key => prior.material[key] !== next.material[key])) fail("BUSINESS_MATERIAL_CHANGED");
  const { managementTlsFingerprintSha256 } = tenantManagementTls.inspectTenantManagementTls(next.material, hostname, { now: now() });
  if (managementTlsFingerprintSha256 === previous.managementTlsFingerprintSha256) fail("UNCHANGED");
  return Object.freeze({ hostname, previous: Object.freeze({ arn: previous.arn, versionId: previous.versionId,
    managementTlsFingerprintSha256: previous.managementTlsFingerprintSha256 }),
    candidate: Object.freeze({ arn: previous.arn, versionId: candidateVersionId, managementTlsFingerprintSha256 }) });
}

/**
 * Publish only one exact binding per call. A missing response gets an
 * independent read, with no automatic second publish or rollback.
 */
export async function publishTenantManagementTlsRotation(input: {
  rotation: TenantManagementTlsRotation;
  direction: "activate" | "rollback";
  store: FixedVersionStore;
  workload: Workload;
  signal: AbortSignal;
}, now = Date.now): Promise<"ALREADY_READY" | "READY" | "PENDING" | "UNCONFIRMED"> {
  const { rotation, direction, store, workload, signal } = input;
  signal.throwIfAborted();
  const { hostname, previous, candidate } = rotation;
  if (!["activate", "rollback"].includes(direction) || !validPin(previous) || !validPin(candidate) || previous.arn !== candidate.arn ||
      previous.versionId === candidate.versionId || previous.managementTlsFingerprintSha256 === candidate.managementTlsFingerprintSha256) fail("PLAN");
  const destination = direction === "activate" ? candidate : previous;
  const source = direction === "activate" ? previous : candidate;
  const version = checkVersion(await readVersion(store, destination.arn, destination.versionId, signal), destination.arn, destination.versionId);
  tenantManagementTls.inspectTenantManagementTls(version.material, hostname, { now: now(), fingerprint: destination.managementTlsFingerprintSha256 });
  const observe = async () => {
    const observation = await workload.read(signal);
    if (!observation || !validPin(observation.pin) || typeof observation.ready !== "boolean" ||
      !Number.isSafeInteger(observation.previousTasks) || observation.previousTasks < 0) fail("WORKLOAD_OBSERVATION");
    return observation;
  };
  let before: WorkloadVersion;
  try {
    before = await observe();
  } catch {
    signal.throwIfAborted();
    return fail("WORKLOAD_READ");
  }
  signal.throwIfAborted();
  if (matches(before.pin, destination)) return before.ready && before.previousTasks === 0 ? "ALREADY_READY" : "PENDING";
  if (!matches(before.pin, source)) fail("WORKLOAD_BINDING");
  try {
    await workload.publish(destination, signal);
  } catch {
    signal.throwIfAborted();
  }
  let after: WorkloadVersion;
  try {
    after = await observe();
  } catch {
    signal.throwIfAborted();
    return "UNCONFIRMED";
  }
  signal.throwIfAborted();
  if (matches(after.pin, destination)) return after.ready && after.previousTasks === 0 ? "READY" : "PENDING";
  if (matches(after.pin, source)) return "UNCONFIRMED";
  return fail("WORKLOAD_BINDING");
}
