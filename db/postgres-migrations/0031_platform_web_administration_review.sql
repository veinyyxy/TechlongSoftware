-- Preserve the original 0030 migration. Separate login bookkeeping from credential creation.
CREATE OR REPLACE FUNCTION public.guard_platform_web_business_write() RETURNS trigger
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
    WHEN 'user_credentials' THEN
      IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM public.users u
          WHERE u.id = NEW.user_id AND u.is_platform_admin = 0 AND u.status = 'active') THEN
          RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_PRIVILEGED_CREDENTIAL_FORBIDDEN';
        END IF;
      ELSIF (pg_catalog.to_jsonb(NEW) - ARRAY['failed_attempts', 'locked_until', 'updated_at'])
        IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - ARRAY['failed_attempts', 'locked_until', 'updated_at']) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_WEB_PRIVILEGED_CREDENTIAL_FORBIDDEN';
      END IF;
    WHEN 'auth_invitations' THEN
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

-- Active instances may predate the current subscription. Both subscriptions
-- must be in scope. Pending and suspended manual instances may be unlinked.
CREATE FUNCTION public.workspace_entitlement_scope_valid(
  workspace_key text, product_key text, subscription_key text, instance_key text, entitlement_status text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $entitlement_scope$
  SELECT entitlement_status IN ('pending', 'active', 'suspended', 'ended')
    AND (entitlement_status <> 'ended' OR subscription_key IS NULL)
    AND (subscription_key IS NULL OR EXISTS (
      SELECT 1 FROM public.subscriptions s
      WHERE s.id = subscription_key AND s.workspace_id = workspace_key AND s.product_id = product_key
        AND s.status IN ('manual_pending', 'active', 'past_due', 'paused')
    ))
    AND (instance_key IS NOT NULL OR entitlement_status <> 'active')
    AND (instance_key IS NULL OR EXISTS (
      SELECT 1 FROM public.app_instances a
      WHERE a.id = instance_key AND a.workspace_id = workspace_key AND a.product_id = product_key
        AND (entitlement_status <> 'active' OR a.status = 'active')
        AND (a.subscription_id IS NULL OR EXISTS (
          SELECT 1 FROM public.subscriptions history
          WHERE history.id = a.subscription_id AND history.workspace_id = workspace_key AND history.product_id = product_key
        ))
    ))
$entitlement_scope$;
REVOKE EXECUTE ON FUNCTION public.workspace_entitlement_scope_valid(text,text,text,text,text) FROM PUBLIC;

-- The owner only supplies visibility for the cross-table checks. All callers,
-- including writes through settlement functions, must satisfy the same check.
CREATE FUNCTION public.guard_workspace_entitlement_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $entitlement_guard$
BEGIN
  IF public.workspace_entitlement_scope_valid(NEW.workspace_id, NEW.product_id, NEW.current_subscription_id,
      NEW.app_instance_id, NEW.status) IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PLATFORM_ENTITLEMENT_SCOPE_FORBIDDEN';
  END IF;
  RETURN NEW;
END;
$entitlement_guard$;
REVOKE EXECUTE ON FUNCTION public.guard_workspace_entitlement_scope() FROM PUBLIC;

CREATE TRIGGER workspace_entitlement_scope_guard BEFORE INSERT OR UPDATE ON public.workspace_product_entitlements
FOR EACH ROW EXECUTE FUNCTION public.guard_workspace_entitlement_scope();

DO $validate_entitlements$
BEGIN
  IF EXISTS (SELECT FROM public.workspace_product_entitlements e
    WHERE public.workspace_entitlement_scope_valid(e.workspace_id, e.product_id, e.current_subscription_id,
      e.app_instance_id, e.status) IS DISTINCT FROM true) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PLATFORM_ENTITLEMENT_SCOPE_DRIFT';
  END IF;
END;
$validate_entitlements$;
