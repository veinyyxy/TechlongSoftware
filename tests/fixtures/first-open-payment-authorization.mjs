import assert from 'node:assert/strict';
import { canonicalJson } from '../../lib/deployments/execution/hash.ts';
import { stableId } from '../../lib/domain/ids.ts';
import { createTenantPaymentAuthorization } from '../../ops/platform-hosting-v1/tenant-payment-authorization.ts';
import { PORTABLE_FIXTURE_NOW } from './first-open-approval-db.mjs';

const authorizationSql = 'SELECT public.register_tenant_payment_authorization(?, ?, ?, ?::jsonb, ?, ?, ?) AS result';
const receiptPattern = /^[a-f0-9]{64}$/;
const versionPattern = /^[A-Za-z0-9-]{32,64}$/;
const workspacePattern = /^wsp_[a-f0-9]{24}$/;
const ownerFor = workspaceId => stableId('usr', workspaceId);
const nameFor = (environment, workspaceId) => `techlong/${environment.environmentKey}/tenant-payment/${workspaceId}`;
const arnFor = (environment, name) => `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${name}-abc123`;

export function createPaymentAuthorizationWebFixture(environment, ask) {
  return {
    authorize: createTenantPaymentAuthorization(environment, async (name, signal) => {
      signal.throwIfAborted();
      const metadata = await ask('paymentAuthorizationDescribe', name);
      signal.throwIfAborted();
      if (!metadata) throw Error('TENANT_PAYMENT_AUTHORIZATION_SOURCE');
      return metadata;
    }),
    isStatement: statement => statement === authorizationSql,
    database: { prepare(statement) {
      assert.equal(statement, authorizationSql);
      return { bind: (...args) => ({ first: async () => ({ result: await ask('paymentAuthorizationRegister', ...args) }) }) };
    } },
  };
}

// Runs in the test parent. Model the external metadata and DB rows independently
// so neither restoring an issuer version nor rotating AWSCURRENT rewrites consent.
export function createTenantPaymentAuthorizationStore({ environment, environmentKind = 'aws_production',
  now = () => PORTABLE_FIXTURE_NOW - 100 }) {
  const issued = new Map();
  const rows = new Map();
  const describes = [];
  const registered = [];
  const consumed = [];

  return {
    describes, registered, consumed,
    async issue(workspaceId, versionId, { previousVersionId, ownerId } = {}) {
      assert.match(workspaceId, workspacePattern);
      assert.match(versionId, versionPattern);
      const name = nameFor(environment, workspaceId);
      const arn = arnFor(environment, name);
      ownerId ??= await ownerFor(workspaceId);
      const versions = { [versionId]: ['AWSCURRENT'] };
      if (previousVersionId) {
        assert.match(previousVersionId, versionPattern);
        assert.notEqual(previousVersionId, versionId);
        versions[previousVersionId] = ['AWSPREVIOUS'];
      }
      issued.set(name, { Name: name, ARN: arn, VersionIdsToStages: versions,
        Tags: Object.entries({ ManagedBy: 'techlong-tenant-payment', EnvironmentId: environment.environmentId,
          WorkspaceId: workspaceId, AuthorizedOwnerId: ownerId, PaymentMode: 'live', AuthorizedVersionId: versionId })
          .map(([Key, Value]) => ({ Key, Value })) });
      return { arn, versionId, ownerId };
    },
    describe(name) {
      describes.push(name);
      return structuredClone(issued.get(name) ?? null);
    },
    allowsVersion(workspaceId, arn, versionId) {
      const metadata = issued.get(nameFor(environment, workspaceId));
      return Boolean(metadata && metadata.ARN === arn && Object.hasOwn(metadata.VersionIdsToStages, versionId) &&
        metadata.Tags.some(tag => tag.Key === 'AuthorizedVersionId' && tag.Value === versionId));
    },
    async register(action, workspaceId, actor, environmentJson, arn, versionId, receipt) {
      if (environmentKind !== 'aws_production' || !workspacePattern.test(workspaceId) || actor !== await ownerFor(workspaceId) ||
          environmentJson !== canonicalJson(environment)) return 'denied';
      const orders = rows.get(workspaceId) ?? [];
      const current = orders.find(row => row.revokedAt === null);
      if (action === 'status') {
        assert.deepEqual([arn, versionId, receipt], [null, null, null]);
        return current ? `authorized:${current.receipt}` : 'absent';
      }
      if (action === 'revoke') {
        assert.deepEqual([arn, versionId], [null, null]);
        assert.match(receipt, receiptPattern);
        if (!current) return 'absent';
        if (current.receipt !== receipt) return 'conflict';
        current.revokedAt = Math.max(current.authorizedAt, now());
        return 'revoked';
      }
      assert.equal(action, 'authorize');
      assert.equal(arn, arnFor(environment, nameFor(environment, workspaceId)));
      assert.match(versionId, versionPattern);
      assert.match(receipt, receiptPattern);
      if (current) return current.arn === arn && current.versionId === versionId && current.receipt === receipt
        ? `authorized:${receipt}` : 'conflict';
      const authorizedAt = now();
      if (orders.some(row => row.arn === arn && row.versionId === versionId || Math.max(row.authorizedAt, row.revokedAt) >= authorizedAt)) {
        return 'conflict';
      }
      const row = { arn, versionId, receipt, authorizedAt, revokedAt: null };
      rows.set(workspaceId, [...orders, row]);
      registered.push({ workspaceId, arn, versionId, receipt, authorizedAt });
      return `authorized:${receipt}`;
    },
    current(environmentId, workspaceId, approvedAt) {
      const row = environmentKind === 'aws_production' && environment.environmentId === environmentId &&
        rows.get(workspaceId)?.find(item => item.revokedAt === null && item.authorizedAt <= approvedAt);
      consumed.push({ environmentId, workspaceId, approvedAt, ...(row && { versionId: row.versionId }) });
      return row ? { arn: row.arn, versionId: row.versionId } : null;
    },
  };
}
