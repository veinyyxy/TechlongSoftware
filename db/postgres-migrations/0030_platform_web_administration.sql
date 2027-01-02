-- The application authorizes the administrator or workspace owner. Database
-- grants below cover the columns used by those operations. The invoker guard
-- keeps the shared Web login out of the Webhook and opening-writer roles.
CREATE FUNCTION public.guard_platform_web_business_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $web_admin$
BEGIN
  IF current_user <> 'techlong_platform_web_acceptance_v1' THEN
    RETURN NEW;
  END IF;

  CASE TG_TABLE_NAME
    WHEN 'payment_records' THEN
      IF (TG_OP = 'UPDATE' AND OLD.status = 'paid')
        OR (NEW.provider = 'stripe' AND (NEW.status NOT IN ('pending', 'failed', 'canceled') OR NEW.paid_at IS NOT NULL))
        OR (TG_OP = 'INSERT' AND (NEW.provider_payment_id IS NOT NULL OR NEW.provider_event_id IS NOT NULL))
        OR (TG_OP = 'UPDATE' AND (NEW.provider_payment_id IS DISTINCT FROM OLD.provider_payment_id
          OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id)) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_PAYMENT_SETTLEMENT_FORBIDDEN';
      END IF;
    WHEN 'payment_checkout_sessions' THEN
      IF (TG_OP = 'UPDATE' AND OLD.status = 'completed')
        OR NEW.status NOT IN ('creating', 'open', 'failed', 'expired', 'canceled') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_PAYMENT_SETTLEMENT_FORBIDDEN';
      END IF;
    WHEN 'subscription_purchase_orders' THEN
      IF (TG_OP = 'UPDATE' AND OLD.status = 'paid')
        OR NEW.status NOT IN ('draft', 'checkout_pending', 'failed', 'expired', 'canceled')
        OR (TG_OP = 'INSERT' AND NEW.subscription_id IS NOT NULL) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_PAYMENT_SETTLEMENT_FORBIDDEN';
      END IF;
    WHEN 'user_credentials', 'auth_invitations' THEN
      IF NOT EXISTS (SELECT 1 FROM public.users u
        WHERE u.id = NEW.user_id AND u.is_platform_admin = 0 AND u.status = 'active') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_PRIVILEGED_CREDENTIAL_FORBIDDEN';
      END IF;
    WHEN 'workspace_members' THEN
      IF NEW.role <> 'owner' OR NOT EXISTS (SELECT 1 FROM public.workspaces w
        WHERE w.id = NEW.workspace_id AND w.owner_id = NEW.user_id) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_MEMBERSHIP_SCOPE_FORBIDDEN';
      END IF;
    WHEN 'app_instances' THEN
      IF (NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'active'))
        OR (TG_OP = 'INSERT' AND (NEW.provisioned_at IS NOT NULL OR NEW.provisioning_source <> 'manual'))
        OR (TG_OP = 'UPDATE' AND (NEW.provisioned_at IS DISTINCT FROM OLD.provisioned_at OR
          ((OLD.provisioning_source = 'payment_success' OR OLD.provisioned_at IS NOT NULL) AND
            ROW(NEW.tenant_key, NEW.slug, NEW.domain, NEW.access_url)
              IS DISTINCT FROM ROW(OLD.tenant_key, OLD.slug, OLD.domain, OLD.access_url)))) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_INSTANCE_ACTIVATION_FORBIDDEN';
      END IF;
    WHEN 'workspace_product_entitlements' THEN
      IF (NEW.app_instance_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.app_instances a
        WHERE a.id = NEW.app_instance_id AND a.workspace_id = NEW.workspace_id AND a.product_id = NEW.product_id
          AND (NEW.status <> 'active' OR a.status = 'active')))
        OR (NEW.app_instance_id IS NULL AND NEW.status = 'active') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_ENTITLEMENT_SCOPE_FORBIDDEN';
      END IF;
    ELSE
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_WRITE_GUARD_SCOPE';
  END CASE;
  RETURN NEW;
END;
$web_admin$;

REVOKE EXECUTE ON FUNCTION public.guard_platform_web_business_write() FROM PUBLIC;

-- The existing admission trigger locks environment rows when a suspended
-- instance becomes pending. Keep that lock local to the trigger so a Web
-- login can manage an instance without UPDATE on deployment_environments.
CREATE OR REPLACE FUNCTION public.enforce_app_instance_activation_admission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $instance_admission$
DECLARE
  locked_environment record;
BEGIN
  IF OLD.status IN ('pending', 'active') OR NEW.status NOT IN ('pending', 'active') THEN
    RETURN NEW;
  END IF;
  FOR locked_environment IN
    SELECT environment.id, environment.admission_state
    FROM public.deployment_environments AS environment
    WHERE environment.id IN (
      SELECT deployment.environment_id FROM public.app_instance_deployments AS deployment
      WHERE deployment.app_instance_id = NEW.id
    )
    ORDER BY environment.id
    FOR UPDATE OF environment
  LOOP
    IF locked_environment.admission_state IS DISTINCT FROM 'open' THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'application instance cannot become active in a draining environment';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$instance_admission$;

REVOKE EXECUTE ON FUNCTION public.enforce_app_instance_activation_admission() FROM PUBLIC;

DO $admin_acl$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['payment_records', 'payment_checkout_sessions', 'subscription_purchase_orders',
    'user_credentials', 'auth_invitations', 'app_instances', 'workspace_members', 'workspace_product_entitlements'] LOOP
    EXECUTE pg_catalog.format('CREATE TRIGGER platform_web_business_write_guard BEFORE INSERT OR UPDATE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.guard_platform_web_business_write()', relation);
  END LOOP;

  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_platform_web_acceptance_v1') THEN
    GRANT INSERT (id, product_id, template_version_id, name, description, price_amount, currency, billing_interval,
      deployment_profile_key, status, features, limits, template_configuration, created_at, updated_at),
      UPDATE (name, description, price_amount, currency, billing_interval, deployment_profile_key, status, features, limits,
        template_configuration, updated_at) ON public.plans TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, product_id, name, description, status, created_at, updated_at),
      UPDATE (name, description, status, updated_at) ON public.app_instance_templates TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, template_id, version, configuration_schema, default_configuration, deployment_driver,
      deployment_workflow_version, status, created_at, updated_at),
      UPDATE (configuration_schema, default_configuration, deployment_driver, deployment_workflow_version, status, updated_at)
      ON public.app_instance_template_versions TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, email, name, status, created_at, updated_at), UPDATE (name, updated_at)
      ON public.users TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, name, owner_id, status, contact_name, contact_email, subscription_status, app_instance_status, created_at, updated_at),
      UPDATE (name, contact_name, contact_email, status, app_instance_status)
      ON public.workspaces TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, workspace_id, user_id, role, joined_at) ON public.workspace_members TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (user_id, password_hash, password_salt, password_iterations, password_changed_at, created_at, updated_at)
      ON public.user_credentials TO techlong_platform_web_acceptance_v1;
    GRANT SELECT (id, user_id, token_hash, expires_at, accepted_at),
      INSERT (id, user_id, token_hash, expires_at, accepted_at, created_by_user_id, created_at), UPDATE (expires_at, accepted_at)
      ON public.auth_invitations TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, workspace_id, product_id, plan_id, template_version_id, instance_configuration, status, current_period_start,
      current_period_end, cancel_at_period_end, deployment_profile_key, created_by_user_id, created_at, updated_at),
      UPDATE (plan_id, template_version_id, instance_configuration, deployment_profile_key, current_period_start, current_period_end)
      ON public.subscriptions TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, workspace_id, product_id, subscription_id, template_version_id, configuration_snapshot, name, slug, domain,
      access_url, seller_apk_url, tenant_key, status, provisioned_at, suspended_at, created_by_user_id, created_at, updated_at),
      UPDATE (name, slug, domain, access_url, seller_apk_url, tenant_key, status, provisioned_at, suspended_at, updated_at)
      ON public.app_instances TO techlong_platform_web_acceptance_v1;

    -- Older initialization granted whole-table order reads. REVOKE also clears
    -- column SELECT grants issued by the same owner, so reapply the projection.
    REVOKE SELECT ON TABLE public.subscription_purchase_orders FROM techlong_platform_web_acceptance_v1 RESTRICT;
    GRANT SELECT (id, workspace_id, product_id, plan_id, template_version_id, subscription_id, renewal_subscription_id,
      payment_record_id, order_type, configuration_snapshot, amount, currency, billing_interval, deployment_profile_key,
      status, provider, provider_session_id, provider_payment_id, checkout_url, failure_reason, created_by_user_id,
      expires_at, completed_at, created_at, updated_at) ON public.subscription_purchase_orders TO techlong_platform_web_acceptance_v1;
  END IF;
END;
$admin_acl$;
