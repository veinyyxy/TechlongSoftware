CREATE TABLE public.deployment_failed_tenant_retirements (
  instance_id text PRIMARY KEY REFERENCES public.app_instances(id),
  environment_id text NOT NULL REFERENCES public.deployment_environments(id),
  execution_id text NOT NULL UNIQUE REFERENCES public.first_open_executions(id),
  lineage_sha256 text NOT NULL CHECK (lineage_sha256 ~ '^[a-f0-9]{64}$'),
  approval_sha256 text NOT NULL CHECK (approval_sha256 ~ '^[a-f0-9]{64}$'),
  fenced_at bigint NOT NULL,
  completed_at bigint CHECK (completed_at >= fenced_at)
);

REVOKE ALL ON TABLE public.deployment_failed_tenant_retirements FROM PUBLIC;

CREATE FUNCTION public.guard_failed_tenant_retirement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $failed_tenant_guard$
DECLARE
  before_id text;
  after_id text;
BEGIN
  IF TG_TABLE_NAME = 'deployment_jobs' THEN
    IF TG_OP <> 'INSERT' THEN
      SELECT app_instance_id INTO before_id FROM public.app_instance_deployments WHERE id=OLD.deployment_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT app_instance_id INTO after_id FROM public.app_instance_deployments WHERE id=NEW.deployment_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'app_instances' THEN
    IF TG_OP <> 'INSERT' THEN before_id := OLD.id; END IF;
    IF TG_OP <> 'DELETE' THEN after_id := NEW.id; END IF;
  ELSIF TG_TABLE_NAME = 'instance_state' THEN
    IF TG_OP <> 'INSERT' THEN before_id := OLD.instance_id; END IF;
    IF TG_OP <> 'DELETE' THEN after_id := NEW.instance_id; END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN before_id := OLD.app_instance_id; END IF;
    IF TG_OP <> 'DELETE' THEN after_id := NEW.app_instance_id; END IF;
  END IF;
  IF TG_TABLE_NAME <> 'app_instances' THEN
    -- A competing activation, lease or successor must serialize against the
    -- same instance rows used by the approval transaction.
    PERFORM 1 FROM public.app_instances WHERE id IN (before_id, after_id) ORDER BY id FOR SHARE;
  END IF;
  IF EXISTS (SELECT 1 FROM public.deployment_failed_tenant_retirements WHERE instance_id IN (before_id, after_id)) THEN
    RAISE EXCEPTION 'FAILED_TENANT_RETIREMENT_FENCED';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$failed_tenant_guard$;

REVOKE ALL ON FUNCTION public.guard_failed_tenant_retirement() FROM PUBLIC;

CREATE TRIGGER failed_tenant_instance_fence
  BEFORE UPDATE OF id, workspace_id, product_id, status, provisioned_at, access_url, tenant_key ON public.app_instances
  FOR EACH ROW EXECUTE FUNCTION public.guard_failed_tenant_retirement();
CREATE TRIGGER failed_tenant_release_fence
  BEFORE INSERT OR UPDATE OR DELETE ON deployment_release.instance_state
  FOR EACH ROW EXECUTE FUNCTION public.guard_failed_tenant_retirement();
CREATE TRIGGER failed_tenant_deployment_fence
  BEFORE INSERT OR UPDATE OR DELETE ON public.app_instance_deployments
  FOR EACH ROW EXECUTE FUNCTION public.guard_failed_tenant_retirement();
CREATE TRIGGER failed_tenant_job_fence
  BEFORE INSERT OR UPDATE OR DELETE ON public.deployment_jobs
  FOR EACH ROW EXECUTE FUNCTION public.guard_failed_tenant_retirement();
CREATE TRIGGER failed_tenant_resource_fence
  BEFORE INSERT OR UPDATE OR DELETE ON public.deployment_tenant_resources
  FOR EACH ROW EXECUTE FUNCTION public.guard_failed_tenant_retirement();
CREATE TRIGGER failed_tenant_epoch_fence
  BEFORE INSERT OR UPDATE OR DELETE ON public.deployment_tenant_external_operations
  FOR EACH ROW EXECUTE FUNCTION public.guard_failed_tenant_retirement();
