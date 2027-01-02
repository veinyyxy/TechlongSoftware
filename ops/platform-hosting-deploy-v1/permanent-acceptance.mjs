import { hash } from '../temporary-idle/environment-cfn.mjs';
import { assertWebCandidateSecretPin } from '../aws-sandbox/first-open-web-iam-candidate.mjs';
import { hasSharedWebDatabaseLogins } from '../aws-sandbox/first-open-shared-install-candidate.mjs';
import { bindPermanentFirstOpenEnvironment } from './permanent-first-open-environment.mjs';
import { assertPlatformHealth, assertPlatformLogin } from '../platform-hosting-v1/smoke.mjs';
import { platformPublicOrigin, PUBLIC_ORIGIN } from '../platform-hosting-v1/ingress.mjs';
import { platformPurchaseMode, targetSecretPin, targetStackId } from './permanent-target.mjs';
import { permanentPurchaseDigest, stripeBillingDigest } from './permanent-purchase.mjs';
import { planFirstOpenRds0014 } from '../../scripts/apply-reviewed-first-open-rds-0014.ts';
import {
  FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE, FIRST_OPEN_SHARED_RDS_ENGINE_VERSION, FIRST_OPEN_SHARED_RDS_INSTANCE_ID,
  isFirstOpenSharedRdsEndpoint,
} from '../../lib/deployments/execution/first-open-shared-rds.mjs';

export const CONTROL_RECEIPT_SCHEMA = 'techlong/platform-control-readiness/v1';
const digest = /^[a-f0-9]{64}$/;
const id = /^[a-zA-Z0-9_-]{1,128}$/;
const regions = /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/;
const orderStatuses = ['draft', 'checkout_pending', 'paid', 'failed', 'canceled', 'expired'];
const paymentStatuses = ['pending', 'paid', 'failed', 'canceled'];

function requireEvidence(condition, code) {
  if (!condition) throw new Error('PLATFORM_PERMANENT_' + code);
}

function approvedRecord(record) {
  const { workspaceId, orderId, orderStatus, paymentRecordId, paymentStatus, amount, currency } = record ?? {};
  requireEvidence([workspaceId, orderId, paymentRecordId].every(value => typeof value === 'string' && id.test(value)) &&
    orderStatuses.includes(orderStatus) && paymentStatuses.includes(paymentStatus) &&
    Number.isSafeInteger(amount) && amount >= 0 && typeof currency === 'string' && /^[A-Za-z]{3}$/.test(currency),
  'CONTROL_RECORD_SCOPE');
  return { workspaceId, orderId, orderStatus, paymentRecordId, paymentStatus, amount, currency };
}

function databaseLogins(scope, control, enableOpening = false, target) {
  requireEvidence(hasSharedWebDatabaseLogins(control?.logins, enableOpening), 'CONTROL_LOGIN_SCOPE');
  const entries = Object.entries(control.logins);
  const prefix = `arn:${scope.partition ?? 'aws'}:secretsmanager:${scope.region}:${scope.account}:secret:`;
  const logins = Object.fromEntries(entries.map(([name, pin]) => {
    if (target) targetSecretPin(scope, pin, ['role']);
    else assertWebCandidateSecretPin(pin);
    requireEvidence(pin.arn.startsWith(prefix) &&
      typeof pin.jsonKey === 'string' && /^[A-Za-z0-9_-]{0,64}$/.test(pin.jsonKey), 'CONTROL_LOGIN_SCOPE');
    return [name, { role: pin.role, arn: pin.arn, jsonKey: pin.jsonKey, versionId: pin.versionId,
      ...(pin.kmsKeyArn !== undefined && { kmsKeyArn: pin.kmsKeyArn }) }];
  }));
  requireEvidence(hash(logins) === hash(control.logins), 'CONTROL_LOGIN_SCOPE');
  return logins;
}

export function controlReceiptScope({ account, region, environment, stackName }) {
  return { account, region, environment, stackName };
}

export function validateControlReceiptTarget(receipt, target, control) {
  if (!receipt) return;
  const { scope } = target;
  requireEvidence(receipt.schema === CONTROL_RECEIPT_SCHEMA && hash(receipt.scope ?? null) === hash(controlReceiptScope(scope)) &&
    targetStackId(scope, scope.stackName, receipt.stackId) && (!target.stackIds || receipt.stackId === target.stackIds.platform) &&
    receipt.instance?.identifier === target.rds.identifier && control &&
    isFirstOpenSharedRdsEndpoint(receipt.instance.host, target.rds.identifier, scope.region) &&
    (!control.host || receipt.instance.host === control.host) &&
    receipt.database === control.database && hash(receipt.logins ?? null) === hash(control.logins), 'CONTROL_RECEIPT_TARGET');
}

// The existing migration tool makes the transaction and its independent RDS readback.
// Deploy only re-verifies the local plan and the operator-approved receipt binding.
export async function requireWebAdminReadiness(receipt, target) {
  const evidence = receipt?.evidence;
  const { adminAclMigrations, webAdminReadinessDigest } = await import('./permanent-admin-acl.mjs');
  requireEvidence(evidence?.controlLedgerVersion === adminAclMigrations.at(-1) &&
    digest.test(evidence.webAdminAclSha256 ?? ''), 'CONTROL_ADMIN_ACL_READINESS');
  const { controlApprovedLedger } = await import('./prepare-platform-control.mjs');
  const ledger = await controlApprovedLedger(target, receipt.instance.host);
  requireEvidence(evidence.controlLedgerSha256 === hash(ledger) && receipt.migrationBinding?.databaseOid &&
    evidence.webAdminAclSha256 === await webAdminReadinessDigest(receipt, ledger), 'CONTROL_ADMIN_ACL_READINESS');
}

export async function bindControlReceipt({ receipt, scope, environment, control, target, requirePaymentReadiness = true,
  requireAdminReadiness = false }) {
  if (receipt === undefined || receipt === null) return null;
  const { account, region, stackName } = scope;
  const binding = controlReceiptScope(scope);
  if (target) validateControlReceiptTarget(receipt, target, control);
  const stackPrefix = `arn:${scope.partition ?? 'aws'}:cloudformation:${region}:${account}:stack/${stackName}/`;
  const { identifier, resourceId, host, port, engineVersion, publiclyAccessible } = environment?.rds ?? {};
  const instance = { identifier, resourceId, host, port, engineVersion };
  requireEvidence(receipt.schema === CONTROL_RECEIPT_SCHEMA && /^\d{12}$/.test(account) && regions.test(region) &&
    hash(receipt.scope ?? null) === hash(binding) && environment?.stackId?.startsWith(stackPrefix) &&
    receipt.stackId === environment.stackId && hash(receipt.instance ?? null) === hash(instance) &&
    identifier === (target?.rds.identifier ?? FIRST_OPEN_SHARED_RDS_INSTANCE_ID) && /^db-[A-Z0-9]{16,32}$/.test(resourceId) &&
    (target ? isFirstOpenSharedRdsEndpoint(host, identifier, region) : isFirstOpenSharedRdsEndpoint(host)) &&
    port === 5432 && engineVersion === FIRST_OPEN_SHARED_RDS_ENGINE_VERSION &&
    publiclyAccessible === false, 'CONTROL_INSTANCE_BINDING');
  const logins = databaseLogins(scope, control, Boolean(target?.firstOpen), target);
  const evidence = receipt.evidence;
  requireEvidence((control.host === host || target && control.host === undefined) && control.database === FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE &&
    receipt.database === control.database && hash(receipt.logins ?? null) === hash(logins) &&
    [evidence?.databaseSwitchSha256, evidence?.migration0014ReadbackSha256, evidence?.secretBindingsSha256]
      .every(value => typeof value === 'string' && digest.test(value)) && evidence.secretBindingsSha256 === hash(logins),
  'CONTROL_DATABASE_BINDING');
  const migration = receipt.migration;
  const migrationBinding = receipt.migrationBinding;
  requireEvidence(migrationBinding?.host === host && ['applied', 'already_applied'].includes(migration?.outcome),
    'CONTROL_MIGRATION_BINDING');
  const { plan, planSha256 } = await planFirstOpenRds0014(migrationBinding, target && {
    region, instanceId: identifier, caSha256: target.rds.ca.sha256,
  });
  requireEvidence(plan.engine === 160014 && plan.database === receipt.database && planSha256 === migration.planSha256 &&
    hash(migration.migration ?? null) === hash([plan.migration.filename, plan.migration.checksum]), 'CONTROL_MIGRATION_BINDING');
  if (requireAdminReadiness) await requireWebAdminReadiness(receipt, target);
  const { databaseSwitchSha256, migration0014ReadbackSha256, secretBindingsSha256 } = evidence;
  let firstOpenEnvironment;
  let purchaseReady = false;
  let lifecycleReady = false;
  if (target?.firstOpen) {
    const published = receipt.deploymentEnvironment;
    firstOpenEnvironment = bindPermanentFirstOpenEnvironment(target, environment, published?.id);
    requireEvidence(published?.key === scope.environment && published.status === 'active' &&
      hash(published.firstOpenEnvironment ?? null) === hash(firstOpenEnvironment) &&
      evidence.firstOpenEnvironmentSha256 === hash(firstOpenEnvironment), 'CONTROL_FIRST_OPEN_ENVIRONMENT');
    if (platformPurchaseMode(target)) {
      purchaseReady = evidence.portablePurchaseSha256 === permanentPurchaseDigest(target, firstOpenEnvironment);
      requireEvidence(!requirePaymentReadiness || purchaseReady, 'CONTROL_PURCHASE_BINDING');
    }
    if (target.firstOpen.enabled === true) {
      const tenantRelease = receipt.tenantRelease;
      requireEvidence(tenantRelease?.id === target.firstOpen.tenantReleaseCandidate?.id &&
        typeof tenantRelease?.sha256 === 'string' && digest.test(tenantRelease.sha256) &&
        evidence.firstOpenLifecycleSha256 === hash({ version: 'lifecycle/v4', environment: firstOpenEnvironment, tenantRelease }),
        'CONTROL_OPENING_LIFECYCLE_BINDING');
      lifecycleReady = true;
    }
  }
  const stripeReady = target?.stripe?.enabled === true && evidence.stripeBillingSha256 === await stripeBillingDigest();
  requireEvidence(!requirePaymentReadiness || target?.stripe?.enabled !== true || stripeReady, 'CONTROL_STRIPE_BILLING_READINESS');
  return { receiptSha256: hash(receipt), record: approvedRecord(receipt.record),
    ...(firstOpenEnvironment && { firstOpenEnvironment }),
    ...(purchaseReady && { purchaseReady }),
    ...(stripeReady && { stripeReady }),
    ...(receipt.stripeDrain && { stripeDrain: receipt.stripeDrain }),
    ...(receipt.legacyOpeningFence && { legacyOpeningFence: receipt.legacyOpeningFence }),
    ...(lifecycleReady && { lifecycleReady }),
    evidence: { databaseSwitchSha256, migration0014ReadbackSha256, secretBindingsSha256 } };
}

export async function verifyControlSecretPins({ request, scope, control, enableOpening = false, target }) {
  const logins = databaseLogins(scope, control, enableOpening, target);
  const names = enableOpening ? ['web', 'stripe', 'reader', 'writer'] : ['web', 'stripe'];
  const confirmed = [];
  for (const name of names) {
    const pin = logins[name];
    const metadata = await request('secretsmanager', 'describe-secret', { SecretId: pin.arn });
    const stages = metadata?.VersionIdsToStages?.[pin.versionId];
    requireEvidence(metadata?.ARN === pin.arn && !metadata.DeletedDate && Array.isArray(stages) && stages.length > 0 &&
      (pin.kmsKeyArn === undefined ? !metadata.KmsKeyId || metadata.KmsKeyId === 'alias/aws/secretsmanager'
        : metadata.KmsKeyId === pin.kmsKeyArn), 'CONTROL_SECRET_READBACK');
    confirmed.push({ role: pin.role, arn: pin.arn, versionId: pin.versionId });
  }
  return { verified: confirmed.length, sha256: hash(confirmed) };
}

export function assertControlAcceptanceCookie(cookie = process.env.TECHLONG_PLATFORM_ACCEPTANCE_COOKIE) {
  requireEvidence(typeof cookie === 'string' && /^saas_session=[a-f0-9]{64}$/.test(cookie), 'CONTROL_ACCEPTANCE_SESSION');
  return cookie;
}

export async function verifyStripeDrainingPayments({ domain, record, mode, taskArn, taskDefinitionArn }, {
  fetch = globalThis.fetch, sessionCookie = process.env.TECHLONG_PLATFORM_ACCEPTANCE_COOKIE, configuredOrigin = PUBLIC_ORIGIN,
} = {}) {
  const binding = approvedRecord(record);
  const { origin, host } = platformPublicOrigin(configuredOrigin);
  requireEvidence(domain === host && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'WEBSITE_ORIGIN');
  const cookie = assertControlAcceptanceCookie(sessionCookie);
  const path = `/api/workspaces/${binding.workspaceId}/purchase-orders/${binding.orderId}`;
  let response, facts;
  try {
    response = await fetch(new URL(path, origin), { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { cookie, 'cache-control': 'no-cache', 'x-techlong-stripe-drain': 'readback-v1' } });
    facts = await response.json();
  } catch { requireEvidence(false, 'STRIPE_DRAIN_LIVE_READBACK'); }
  requireEvidence(response.status !== 409, 'STRIPE_CLOSE_PAYMENTS_OUTSTANDING');
  requireEvidence(response.status === 200 && response.headers.get('cache-control') === 'no-store' &&
    facts?.ready === true && facts.mode === mode && typeof taskArn === 'string' && typeof taskDefinitionArn === 'string' &&
    facts.taskArn === taskArn && facts.taskDefinitionArn === taskDefinitionArn, 'STRIPE_DRAIN_LIVE_READBACK');
}

export async function verifyPlatformWebsite({ domain, record, readiness }, {
  fetch = globalThis.fetch, sessionCookie = process.env.TECHLONG_PLATFORM_ACCEPTANCE_COOKIE, configuredOrigin = PUBLIC_ORIGIN,
} = {}) {
  const binding = approvedRecord(record);
  const { origin, host } = platformPublicOrigin(configuredOrigin);
  requireEvidence(domain === host && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
    'WEBSITE_ORIGIN');
  const cookie = assertControlAcceptanceCookie(sessionCookie);
  const get = (path, headers = {}) => fetch(new URL(path, origin), {
    method: 'GET', redirect: 'manual', headers: { 'cache-control': 'no-cache', ...headers }, signal: AbortSignal.timeout(10_000),
  });
  try {
    const health = await get('/api/health');
    if (readiness) requireEvidence(health.headers.get('x-techlong-web-readiness') === 'v1', 'WEBSITE_READINESS');
    await assertPlatformHealth(health);
    await assertPlatformLogin(await get('/login'));
  } catch {
    requireEvidence(false, 'WEBSITE_SMOKE');
  }
  try {
    const path = `/api/workspaces/${binding.workspaceId}/purchase-orders/${binding.orderId}`;
    const response = await get(path, { cookie });
    requireEvidence(response.status === 200 && response.headers.get('cache-control') === 'no-store', 'CONTROL_RECORD_READBACK');
    const { success, data, error } = await response.json();
    const actual = { workspaceId: data?.workspaceId, orderId: data?.id, orderStatus: data?.status,
      paymentRecordId: data?.paymentRecordId, paymentStatus: data?.paymentStatus, amount: data?.amount, currency: data?.currency };
    requireEvidence(success === true && error === null && hash(actual) === hash(binding), 'CONTROL_RECORD_READBACK');
    return { verified: true, domain, health: true, login: true, controlRecord: true, recordSha256: hash(actual) };
  } catch {
    // Avoid dumping an authenticated HTTP response or a request containing a cookie.
    requireEvidence(false, 'CONTROL_RECORD_READBACK');
  }
}
