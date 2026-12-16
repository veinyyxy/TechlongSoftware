/* eslint-disable @typescript-eslint/no-require-imports -- Shared by the CommonJS tenant test entry. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

// Models the tenant baseline singleton and default store. Only a committed
// transaction becomes visible to separate pool connections used by GET.
module.exports = function tenantPostgresDouble() {
  const store = {
    store_id: randomUUID(), store_code: 'MAIN', slug: 'main', is_default: true,
    status: 'active', phone: null, address: {},
  };
  let committed = {
    instance: {
      instance_id: randomUUID(), status: 'active', external_instance_id: null,
      metadata: {}, provisioned_at: null, external_operation_epoch: null,
      external_operation_intent: null, external_operation_marker: null,
      external_operation_hash: null, external_operation_request_sha256: null,
      external_operation_result: null, external_operation_updated_at: null,
    },
    operations: new Map(), entitlements: new Map(), configuration: new Map(),
    audit: [], owners: [],
  };
  let pending = false;
  const evidence = { commits: 0, rollbacks: 0, preflightPoolReads: 0, provisionedPoolReads: 0 };

  function rows(...values) { return { rows: structuredClone(values), rowCount: values.length }; }
  function write(rowCount = 1) { return { rows: [], rowCount }; }
  function configKey(scope, region, environment, id, key) {
    return JSON.stringify([scope, region, environment, id, key]);
  }
  function matchesFence(instance, key, epoch, intent, marker, hash, requestHash) {
    return instance.instance_id === key && instance.external_operation_epoch === epoch &&
      instance.external_operation_intent === intent && instance.external_operation_marker === marker &&
      instance.external_operation_hash === hash && instance.external_operation_request_sha256 === requestHash;
  }

  function query(state, statement, values = [], independent = false) {
    const sql = statement.trim().replace(/\s+/g, ' ');
    const { instance, operations, entitlements, configuration, audit, owners } = state;
    assert.ok(!independent || /^SELECT /.test(sql), 'tenant pool permits only independent reads');
    if (sql.includes('profile.config_value AS store_profile') && sql.includes('FROM public.stores s')) {
      const profile = [...configuration.values()].find(row => row.config_key === 'store.profile');
      return rows({ ...store, latitude: null, longitude: null, timezone: 'UTC', currency: 'CAD',
        store_profile: profile?.config_value });
    }
    if (sql.includes('LEFT JOIN public.saas_licenses')) {
      if (independent) {
        if (instance.provisioned_at) evidence.provisionedPoolReads++;
        else evidence.preflightPoolReads++;
      }
      return rows(instance);
    }
    if (sql.includes('FROM public.saas_instances WHERE singleton_key = TRUE FOR UPDATE')) return rows(instance);
    if (sql.startsWith('UPDATE public.saas_instances SET external_operation_epoch = $2')) {
      const [key, epoch, intent, marker, hash, requestHash] = values;
      if (instance.instance_id !== key || (instance.external_operation_epoch ?? 0) >= epoch) return write(0);
      Object.assign(instance, {
        external_operation_epoch: epoch, external_operation_intent: intent,
        external_operation_marker: marker, external_operation_hash: hash,
        external_operation_request_sha256: requestHash, external_operation_result: null,
        external_operation_updated_at: new Date().toISOString(),
      });
      return write();
    }
    if (sql.startsWith('UPDATE public.saas_instances SET external_instance_id = COALESCE')) {
      const [externalInstanceId, metadata, ...fence] = values;
      if (!matchesFence(instance, ...fence)) return write(0);
      instance.external_instance_id = externalInstanceId ?? instance.external_instance_id;
      instance.metadata = { ...instance.metadata, ...JSON.parse(metadata) };
      instance.status = 'active';
      instance.provisioned_at ??= new Date().toISOString();
      return write();
    }
    if (sql.startsWith('UPDATE public.saas_instances SET external_operation_result = $2')) {
      const [key, result, ...fence] = values;
      if (!matchesFence(instance, key, ...fence)) return write(0);
      instance.external_operation_result = JSON.parse(result);
      return write();
    }
    if (sql.startsWith('INSERT INTO public.saas_provisioning_operations')) {
      const [key, owner, hash, actor] = values;
      if (operations.has(key)) return write(0);
      operations.set(key, { instance_id: owner, request_sha256: hash, actor_subject: actor, status: 'processing' });
      return write();
    }
    if (sql.startsWith('SELECT request_sha256') && sql.includes('FROM public.saas_provisioning_operations')) {
      return operations.has(values[0]) ? rows(operations.get(values[0])) : rows();
    }
    if (sql.startsWith('UPDATE public.saas_provisioning_operations')) {
      const operation = operations.get(values[0]);
      if (!operation || operation.status !== 'processing') return write(0);
      Object.assign(operation, { status: 'completed', result: JSON.parse(values[1]) });
      return write();
    }
    if (sql.startsWith('SELECT entitlement_key, entitlement_value')) {
      return rows(...[...entitlements].map(([key, value]) => ({ entitlement_key: key, entitlement_value: value })));
    }
    if (sql.startsWith('INSERT INTO public.saas_entitlements')) {
      entitlements.set(values[0], JSON.parse(values[1]));
      return write();
    }
    if (sql.startsWith('DELETE FROM public.saas_access_leases')) return write(0);
    if (sql.startsWith('SELECT COUNT(*)::integer AS usage')) {
      const usage = sql.includes('FROM public.stores') ? 1 :
        sql.includes('FROM public.merchant_users') ? owners.length : 0;
      return rows({ usage });
    }
    if (sql.startsWith('SELECT stores.store_id')) return rows(store);
    if (sql.startsWith('SELECT store_id FROM public.stores')) {
      return values[0] && values[0] !== store.store_id ? rows() : rows(store);
    }
    if (sql.startsWith('SELECT store_code, phone, address FROM public.stores')) {
      return values[0] === store.store_id ? rows(store) : rows();
    }
    if (sql.startsWith('SELECT config_id, config_key') && sql.includes('FROM public.system_config')) {
      const [scope, environment, , region, , id, keys] = values;
      return rows(...(keys ?? []).map(key => configuration.get(configKey(scope, region, environment, id, key))).filter(Boolean));
    }
    if (sql.startsWith('UPDATE public.system_config')) {
      const [value, type, , key, scope, environment, , region, , id] = values;
      const record = configuration.get(configKey(scope, region, environment, id, key));
      if (!record) return write(0);
      Object.assign(record, { config_value: JSON.parse(value), value_type: type, version: record.version + 1 });
      return rows({ config_id: record.config_id });
    }
    if (sql.startsWith('INSERT INTO public.system_config')) {
      const [key, value, scope, , region, , id, environment, type] = values;
      configuration.set(configKey(scope, region, environment, id, key), {
        config_id: randomUUID(), config_key: key, config_value: JSON.parse(value), value_type: type, version: 1,
      });
      return write();
    }
    if (sql.startsWith('SELECT merchant_user_id, username')) return rows(...owners);
    if (sql.startsWith('SELECT 1 FROM public.merchant_users WHERE username')) return rows(...owners.filter(row => row.username === values[0]));
    if (sql.startsWith('INSERT INTO public.merchant_users')) {
      const [username, passwordHash, displayName] = values;
      assert.match(passwordHash, /^\$2[ab]\$/);
      const owner = { merchant_user_id: randomUUID(), username, display_name: displayName,
        role: 'owner', active: true, must_change_password: true, auth_version: 1 };
      owners.push(owner);
      return rows(owner);
    }
    if (sql.startsWith('INSERT INTO public.saas_audit_logs')) {
      audit.push({ audit_id: randomUUID(), action: values[2], resource_type: values[3] });
      return write();
    }
    if (sql.startsWith('SELECT audit_id, actor_subject')) return rows(...audit);
    throw Error(`Unmapped tenant database statement: ${sql}`);
  }

  function readinessQuery(statement) {
    const sql = typeof statement === 'string' ? statement : statement.text;
    if (sql === 'SET LOCAL search_path = pg_catalog') return write(0);
    if (sql.includes('current_database() AS database')) return rows({
      database: process.env.PGDATABASE, username: process.env.PGUSER, session_username: process.env.PGUSER,
      database_oid: '17000', role_oid: '17001', version: 160014, read_only: 'on',
      isolation: 'repeatable read', backend_tls: true,
    });
    if (sql.includes('to_regclass')) return rows({
      tables: statement.values[0].length, present: true, dml: true, schema_usage: true, instance_function: true,
    });
    assert.ok(sql.includes('FROM public.saas_instances i WHERE singleton_key=TRUE'), 'unmapped readiness SQL');
    const { instance, configuration, owners, entitlements } = committed;
    const [instanceId, hash, entitlementKeys] = statement.values;
    const fence = { external_operation_epoch: instance.external_operation_epoch, external_operation_intent: instance.external_operation_intent,
      external_operation_marker: instance.external_operation_marker, external_operation_hash: instance.external_operation_hash };
    const matchesFence = source => Object.entries(fence).every(([key, value]) => source?.[key] === value);
    return rows({
      instance_matches: instance.external_instance_id === instanceId, active: instance.status === 'active', provisioned: !!instance.provisioned_at,
      configuration_matches: instance.metadata.configuration_hash === hash,
      epoch_valid: instance.external_operation_epoch > 0 && instance.external_operation_intent === 'provision',
      marker_valid: new RegExp(`^tl_epoch_[a-f0-9]{24}_g[1-9][0-9]*_e${instance.external_operation_epoch}$`).test(instance.external_operation_marker ?? ''),
      hashes_valid: [instance.external_operation_hash, instance.external_operation_request_sha256].every(value => /^[a-f0-9]{64}$/.test(value ?? '')),
      metadata_fence_matches: matchesFence(instance.metadata),
      receipt_matches: instance.external_operation_result?.success === true && matchesFence(instance.external_operation_result),
      entitlements_present: entitlements.size === entitlementKeys.length && entitlementKeys.every(key => entitlements.has(key)),
      default_store_present: store.is_default === true && store.status === 'active',
      store_profile_present: [...configuration.values()].some(row => row.config_key === 'store.profile' && row.config_value?.name?.trim()),
      owner_present: owners.some(({ role, active }) => role === 'owner' && active),
    });
  }

  const pool = {
    async query(statement, values) { return query(committed, statement, values, true); },
    async connect() {
      let transaction;
      let readOnly = false;
      return {
        connection: { stream: { encrypted: true, authorized: true, servername: process.env.PGHOST } },
        async query(statement, values) {
          if (statement === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY') {
            assert.equal(readOnly, false);
            readOnly = true;
            return write(0);
          }
          if (readOnly) {
            if (statement === 'COMMIT' || statement === 'ROLLBACK') {
              readOnly = false;
              return write(0);
            }
            return readinessQuery(statement);
          }
          if (statement === 'BEGIN') {
            assert.equal(pending, false);
            pending = true;
            transaction = structuredClone(committed);
            return write(0);
          }
          assert.ok(transaction, 'transaction required for tenant client statement');
          if (statement === 'ROLLBACK' || statement === 'COMMIT') {
            if (statement === 'COMMIT') {
              committed = transaction;
              evidence.commits++;
            } else evidence.rollbacks++;
            transaction = undefined;
            pending = false;
            return write(0);
          }
          return query(transaction, statement, values);
        },
        release() { assert.ok(!transaction && !readOnly, 'tenant transaction was left open'); },
      };
    },
  };
  return { pool, proof: () => ({
    ...evidence,
    instances: committed.instance.provisioned_at && committed.instance.external_instance_id &&
      committed.instance.external_operation_result?.success === true ? 1 : 0,
    completedOperations: [...committed.operations.values()].filter(row => row.status === 'completed').length,
    provisioningAuditRows: committed.audit.filter(row => row.action === 'instance.provisioned').length,
  }) };
};
