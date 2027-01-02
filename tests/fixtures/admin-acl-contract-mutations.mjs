import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';

const v30 = '0030_platform_web_administration.sql';
const v31 = '0031_platform_web_administration_review.sql';
const planUpdate = /(UPDATE \(name, description, price_amount, currency, billing_interval, deployment_profile_key, )status, (features, limits,\s+template_configuration, updated_at\))/;
export const aclMutations = {
  'C07 plan status UPDATE': [v30, planUpdate, '$1$2'],
  'C07 plan updated_at UPDATE': [v30, /(?<=features, limits,\s+template_configuration), updated_at(?=\) ON public.plans)/, ''],
  'C07 payment reference UPDATE': ['0025_platform_stripe_billing.sql', 'UPDATE (reference, status, failure_reason, updated_at) ON public.payment_records', 'UPDATE (status, failure_reason, updated_at) ON public.payment_records'],
  'C07 entitlement status UPDATE': ['0025_platform_stripe_billing.sql', 'UPDATE (current_subscription_id, app_instance_id, status, updated_at)', 'UPDATE (current_subscription_id, app_instance_id, updated_at)'],
  'C07 sensitive column': [v30, '$admin_acl$;', '$admin_acl$;\nGRANT UPDATE (is_platform_admin) ON public.users TO techlong_platform_web_acceptance_v1;'],
  'C07 whole table': [v30, '$admin_acl$;', '$admin_acl$;\nGRANT UPDATE ON public.users TO techlong_platform_web_acceptance_v1;'],
  'C07 PUBLIC table': [v30, '$admin_acl$;', '$admin_acl$;\nGRANT SELECT ON public.users TO PUBLIC;'],
  'C07 wrong role': [v30, /ON public\.plans TO techlong_platform_web_acceptance_v1/, 'ON public.plans TO techlong_sandbox_first_purchase_webhook'],
  'C08 reversed equality': [v31, 'IS DISTINCT FROM (pg_catalog.to_jsonb(OLD)', 'IS NOT DISTINCT FROM (pg_catalog.to_jsonb(OLD)'],
  'C08 administrator flag': [v31, 'u.is_platform_admin = 0', 'u.is_platform_admin = 1'],
  'C08 password hash writable': [v31, /'failed_attempts', 'locked_until', 'updated_at'/g, "'password_hash', 'failed_attempts', 'locked_until', 'updated_at'"],
  'C08 omit credential UPDATE': [v31, /      ELSIF \(pg_catalog.to_jsonb\(NEW\)[\s\S]+?(?=      END IF;\n    WHEN 'auth_invitations')/, ''],
  'C08 omit invitation INSERT': [v31, /    WHEN 'auth_invitations' THEN[\s\S]+?(?=    WHEN 'workspace_members')/, "    WHEN 'auth_invitations' THEN\n      IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;\n"],
  'C08 omit protected table': [v30, "'user_credentials', 'auth_invitations', 'app_instances'", "'user_credentials', 'app_instances'"],
  'C08 disabled trigger': [v30, '$admin_acl$;', '$admin_acl$;\nALTER TABLE public.user_credentials DISABLE TRIGGER platform_web_business_write_guard;'],
  'C08 wrong table': [v30, "'user_credentials', 'auth_invitations', 'app_instances'", "'auth_sessions', 'auth_invitations', 'app_instances'"],
  'C08 wrong role': [v31, "current_user <> 'techlong_platform_web_acceptance_v1'", "current_user <> 'unrelated_login'"],
  'C08 definer instead of invoker': [v31, 'SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $web_admin$', 'SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $web_admin$'],
  'C08 wrong workspace condition': [v31, 's.workspace_id = workspace_key', 's.workspace_id <> workspace_key'],
  'C08 wrong product condition': [v31, 's.product_id = product_key', 's.product_id <> product_key'],
  'C08 PUBLIC EXECUTE': [v31, 'REVOKE EXECUTE ON FUNCTION public.guard_platform_web_business_write() FROM PUBLIC', 'GRANT EXECUTE ON FUNCTION public.guard_platform_web_business_write() TO PUBLIC'],
};

export function mutateAclSql(name, sql) {
  const [, from, to] = aclMutations[name];
  const changed = sql.replace(from, to);
  if (changed === sql) throw Error(`Missing ACL mutation location: ${name}`);
  return changed;
}

export async function readMutatedMigration(url, encoding) {
  const sql = await readFile(url, encoding);
  const name = process.env.TECHLONG_OFFLINE_ACL_MUTATION;
  return url.pathname.endsWith('/' + aclMutations[name][0]) ? mutateAclSql(name, sql) : sql;
}

if (process.env.TECHLONG_OFFLINE_ACL_MUTATION) {
  if (!Object.hasOwn(aclMutations, process.env.TECHLONG_OFFLINE_ACL_MUTATION)) throw Error('Unknown offline ACL mutation');
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith('/ops/platform-hosting-deploy-v1/permanent-admin-acl.mjs')) return loaded;
    const source = String(loaded.source).replace("import { readFile } from 'node:fs/promises'",
      `import { readMutatedMigration as readFile } from ${JSON.stringify(import.meta.url)}`);
    return { ...loaded, source };
  } });
}
