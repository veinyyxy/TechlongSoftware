CREATE TABLE public.deployment_tenant_retirements (
  instance_id text PRIMARY KEY REFERENCES public.app_instances(id),
  environment_id text NOT NULL REFERENCES public.deployment_environments(id),
  execution_id text NOT NULL UNIQUE REFERENCES public.deployment_first_open_resource_bindings(execution_id),
  binding_sha256 text NOT NULL CHECK (binding_sha256 ~ '^[a-f0-9]{64}$'),
  approval_sha256 text NOT NULL CHECK (approval_sha256 ~ '^[a-f0-9]{64}$'),
  fenced_at bigint NOT NULL,
  completed_at bigint CHECK (completed_at >= fenced_at)
);

REVOKE ALL ON TABLE public.deployment_tenant_retirements FROM PUBLIC;

CREATE FUNCTION public.guard_tenant_retirement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $guard$
DECLARE
  tenant_id text;
BEGIN
  IF TG_TABLE_NAME = 'app_instances' THEN
    tenant_id := OLD.id;
  ELSIF TG_TABLE_NAME = 'instance_state' THEN
    tenant_id := NEW.instance_id;
  ELSE
    SELECT app_instance_id INTO tenant_id FROM public.app_instance_deployments WHERE id = NEW.deployment_id;
  END IF;

  -- Serialize new deployment work with the retirement transaction's instance lock.
  IF TG_TABLE_NAME <> 'app_instances' THEN
    PERFORM 1 FROM public.app_instances WHERE id = tenant_id FOR SHARE;
  END IF;
  IF EXISTS (SELECT FROM public.deployment_tenant_retirements WHERE instance_id = tenant_id) THEN
    RAISE EXCEPTION 'TENANT_RETIREMENT_FENCED';
  END IF;
  RETURN NEW;
END;
$guard$;

REVOKE ALL ON FUNCTION public.guard_tenant_retirement() FROM PUBLIC;

CREATE TRIGGER app_instance_retirement_fence
  BEFORE UPDATE OF id, status ON public.app_instances
  FOR EACH ROW WHEN (OLD.id IS DISTINCT FROM NEW.id OR OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.guard_tenant_retirement();

CREATE TRIGGER instance_release_retirement_fence
  BEFORE INSERT OR UPDATE ON deployment_release.instance_state
  FOR EACH ROW EXECUTE FUNCTION public.guard_tenant_retirement();

CREATE TRIGGER deployment_job_retirement_fence
  BEFORE INSERT OR UPDATE OF status, deployment_id ON public.deployment_jobs
  FOR EACH ROW WHEN (NEW.status IN ('pending', 'running', 'retry_wait'))
  EXECUTE FUNCTION public.guard_tenant_retirement();
