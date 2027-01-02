import { createHash } from 'node:crypto';

export const webLogin = 'techlong_platform_web_acceptance_v1';
export const webhookLogin = 'techlong_sandbox_first_purchase_webhook';
export function permissionDenied(table) {
  return Object.assign(new Error(`permission denied for relation ${table}`), { code: '42501' });
}

export function applyWebGrants(acl, sql, grantor = 'techlongadmin') {
  for (const statement of sql.split(';')) {
    const change = /\b(GRANT|REVOKE)\s+([^;]+?)\s+ON\s+(?:TABLE\s+)?([^;]+?)\s+(?:TO|FROM)\s+"?([\w]+)"?(?:\s+RESTRICT)?\s*$/i.exec(statement);
    if (!change) continue;
    const [, action, operations, relations, grantee] = change;
    if (![webLogin, webhookLogin, 'PUBLIC'].includes(grantee)) continue;
    for (const relation of relations.split(',')) {
      const table = /^public\.([\w]+)$/.exec(relation.replaceAll('"', '').trim())?.[1];
      if (!table) continue;
      for (const operation of operations.match(/(?:SELECT|INSERT|UPDATE|DELETE|REFERENCES|TRIGGER|TRUNCATE)(?:\s*\([^()]+\))?/gi) ?? []) {
        const [, verb, list] = /^([a-z]+)(?:\s*\(([^)]+)\))?$/i.exec(operation);
        const columns = list ? list.replaceAll('"', '').trim().split(/\s*,\s*/) : [''];
        for (const column of columns) {
          const row = { table, column, operation: verb.toUpperCase(), grantee, grantor };
          const matches = entry => entry.table === table && entry.operation === row.operation && entry.grantee === grantee && entry.grantor === grantor;
          if (action.toUpperCase() === 'REVOKE') {
            for (let i = acl.length - 1; i >= 0; i--) if (matches(acl[i]) && (!column || acl[i].column === column)) acl.splice(i, 1);
          } else if (!acl.some(entry => matches(entry) && entry.column === column)) acl.push(row);
        }
      }
    }
  }
}

export function effectivePrivilege(acl, role, table, operation, column = '', inherited = {}) {
  const roles = new Set([role, 'PUBLIC']);
  for (const member of roles) for (const parent of inherited[member] ?? []) roles.add(parent);
  return acl.some(row => roles.has(row.grantee) && row.table === table && row.operation === operation && (!row.column || row.column === column));
}

export function readWebGuard(sql, previous) {
  const definition = [...sql.matchAll(/FUNCTION public\.guard_platform_web_business_write\(\) RETURNS trigger\s+([\s\S]+?) AS \$web_admin\$([\s\S]+?)\$web_admin\$/g)].at(-1);
  const functionBody = definition?.[2];
  if (!functionBody) return;
  const admission = sql.split('$instance_admission$')[1];
  const tableSet = /FOREACH relation IN ARRAY ARRAY\[([^\]]+)\]/.exec(sql)?.[1];
  return {
    role: /IF current_user <> '([^']+)'/.exec(functionBody)?.[1],
    legacyCredentialGuard: functionBody.includes("WHEN 'user_credentials', 'auth_invitations' THEN"),
    credentialWritable: [...(functionBody.match(/to_jsonb\(NEW\) - ARRAY\[([^\]]+)\]/)?.[1] ?? '').matchAll(/'(\w+)'/g)].map(match => match[1]),
    tables: tableSet ? [...tableSet.matchAll(/'([a-z_]+)'/g)].map(match => match[1]).sort() : previous?.tables ?? [],
    sha256: createHash('sha256').update(functionBody.replaceAll('\r', '')).digest('hex'),
    admissionSha256: admission ? sqlDigest(admission) : previous?.admissionSha256 ?? null,
    admissionRestricted: admission ? sql.includes('SECURITY DEFINER SET search_path = pg_catalog, pg_temp') &&
      sql.includes('REVOKE EXECUTE ON FUNCTION public.enforce_app_instance_activation_admission() FROM PUBLIC') : previous?.admissionRestricted,
    trigger: tableSet ? sql.includes('BEFORE INSERT OR UPDATE ON public.%I') &&
      sql.includes('FOR EACH ROW EXECUTE FUNCTION public.guard_platform_web_business_write()') &&
      !sql.includes('DISABLE TRIGGER platform_web_business_write_guard') : previous?.trigger,
    invoker: definition[1].includes('SECURITY INVOKER SET search_path = pg_catalog, pg_temp'),
    publicExecute: sql.lastIndexOf('REVOKE EXECUTE ON FUNCTION public.guard_platform_web_business_write() FROM PUBLIC') <=
      sql.lastIndexOf('GRANT EXECUTE ON FUNCTION public.guard_platform_web_business_write() TO PUBLIC'),
    entitlement: readEntitlementGuard(sql) ?? previous?.entitlement,
  };
}

const sqlDigest = sql => createHash('sha256').update(sql.replaceAll('\r', '')).digest('hex');
function readEntitlementGuard(sql) {
  const validator = sql.split('$entitlement_scope$')[1];
  const body = sql.split('$entitlement_guard$')[1];
  if (!body || !validator) return;
  return { bodySha256: sqlDigest(body), validatorSha256: sqlDigest(validator), installed:
    /SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS \$entitlement_guard\$/.test(sql) &&
    sql.includes('CREATE TRIGGER workspace_entitlement_scope_guard BEFORE INSERT OR UPDATE ON public.workspace_product_entitlements') &&
    sql.includes('FOR EACH ROW EXECUTE FUNCTION public.guard_workspace_entitlement_scope()') &&
    !sql.includes('DISABLE TRIGGER workspace_entitlement_scope_guard') &&
    sql.includes('REVOKE EXECUTE ON FUNCTION public.guard_workspace_entitlement_scope() FROM PUBLIC') &&
    sql.includes('REVOKE EXECUTE ON FUNCTION public.workspace_entitlement_scope_valid(text,text,text,text,text) FROM PUBLIC') };
}

export function entitlementScopeValid(row, subscriptions, instances) {
  const sameScope = target => target.workspace_id === row.workspace_id && target.product_id === row.product_id;
  const current = subscriptions.find(subscription => subscription.id === row.current_subscription_id && sameScope(subscription));
  const instance = instances.find(instance => instance.id === row.app_instance_id && sameScope(instance));
  return ['pending', 'active', 'suspended', 'ended'].includes(row.status) &&
    (row.status !== 'ended' || row.current_subscription_id == null) &&
    (row.current_subscription_id == null || ['manual_pending', 'active', 'past_due', 'paused'].includes(current?.status)) &&
    (row.status !== 'active' || instance?.status === 'active') &&
    (row.app_instance_id == null || instance && (instance.subscription_id == null ||
      subscriptions.some(subscription => subscription.id === instance.subscription_id && sameScope(subscription))));
}

export function enforceWebGuard(guard, role, table, operation, state, previous, proposed) {
  if (!guard?.trigger || !guard.tables.includes(table) || !guard.invoker || guard.role !== role) return;
  const updating = operation === 'UPDATE';
  const changed = column => (previous?.[column] ?? null) !== (proposed[column] ?? null);
  let rejected = false;
  if (table === 'auth_invitations' || table === 'user_credentials' && (guard.legacyCredentialGuard || operation === 'INSERT')) {
    rejected = !state.administration.users.some(user => user.id === proposed.user_id && user.is_platform_admin === 0 && user.status === 'active');
  } else if (table === 'user_credentials') {
    rejected = Object.keys({ ...previous, ...proposed }).some(column => !guard.credentialWritable.includes(column) && changed(column));
  } else if (table === 'workspace_members') {
    rejected = proposed.role !== 'owner' || !state.administration.workspaces.some(workspace =>
      workspace.id === proposed.workspace_id && workspace.owner_id === proposed.user_id);
  } else if (table === 'payment_records') {
    rejected = updating && previous.status === 'paid' || proposed.provider === 'stripe' &&
      (!['pending', 'failed', 'canceled'].includes(proposed.status) || proposed.paid_at != null) ||
      ['provider_payment_id', 'provider_event_id'].some(changed);
  } else if (table === 'payment_checkout_sessions') {
    rejected = updating && previous.status === 'completed' || !['creating', 'open', 'failed', 'expired', 'canceled'].includes(proposed.status);
  } else if (table === 'subscription_purchase_orders') {
    rejected = updating && previous.status === 'paid' || !['draft', 'checkout_pending', 'failed', 'expired', 'canceled'].includes(proposed.status) ||
      !updating && proposed.subscription_id != null;
  } else if (table === 'app_instances') {
    rejected = proposed.status === 'active' && (!updating || previous.status !== 'active') ||
      !updating && (proposed.provisioned_at != null || proposed.provisioning_source !== 'manual') ||
      updating && (changed('provisioned_at') || (previous.provisioning_source === 'payment_success' || previous.provisioned_at != null) &&
        ['tenant_key', 'slug', 'domain', 'access_url'].some(changed));
  } else if (table === 'workspace_product_entitlements') {
    rejected = proposed.app_instance_id == null ? proposed.status === 'active' : !state.instances.some(instance =>
      instance.id === proposed.app_instance_id && instance.workspace_id === proposed.workspace_id && instance.product_id === proposed.product_id &&
      (proposed.status !== 'active' || instance.status === 'active'));
  }
  if (rejected) {
    const error = permissionDenied(table);
    if (table === 'app_instances') error.message = 'PLATFORM_WEB_INSTANCE_ACTIVATION_FORBIDDEN';
    throw error;
  }
}
