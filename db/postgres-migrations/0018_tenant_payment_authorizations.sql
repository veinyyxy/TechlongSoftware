CREATE TABLE public.deployment_tenant_payment_bindings (
  environment_id text NOT NULL REFERENCES public.deployment_environments(id),
  workspace_id text NOT NULL REFERENCES public.workspaces(id),
  secret_arn text NOT NULL CHECK (secret_arn ~ '^arn:aws:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:techlong/[A-Za-z0-9_-]+/tenant-payment/wsp_[a-f0-9]{24}-[A-Za-z0-9]{6}$'),
  secret_version_id text NOT NULL CHECK (secret_version_id ~ '^[A-Za-z0-9-]{32,64}$'),
  authorized_at bigint NOT NULL CHECK (authorized_at > 0),
  revoked_at bigint CHECK (revoked_at >= authorized_at),
  PRIMARY KEY (environment_id, workspace_id, authorized_at)
);

CREATE UNIQUE INDEX deployment_tenant_payment_active_binding
  ON public.deployment_tenant_payment_bindings (environment_id, workspace_id) WHERE revoked_at IS NULL;

CREATE FUNCTION public.guard_deployment_tenant_payment_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR
    (to_jsonb(NEW) - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at') THEN
    RAISE EXCEPTION 'FIRST_OPEN_PAYMENT_AUTHORIZATION_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$guard$;

CREATE TRIGGER deployment_tenant_payment_binding_immutable
  BEFORE UPDATE OR DELETE ON public.deployment_tenant_payment_bindings
  FOR EACH ROW EXECUTE FUNCTION public.guard_deployment_tenant_payment_binding();

REVOKE ALL ON TABLE public.deployment_tenant_payment_bindings FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_saas_first_open_reader') THEN
    GRANT SELECT ON public.deployment_tenant_payment_bindings TO techlong_saas_first_open_reader;
  END IF;
END;
$grant$;
