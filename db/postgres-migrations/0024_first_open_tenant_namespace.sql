-- Retain historical Sandbox rows. New lifecycles use the exact deployment binding.
ALTER TABLE public.deployment_tenant_resources
  DROP CONSTRAINT deployment_tenant_resources_secret_name_check,
  DROP CONSTRAINT deployment_tenant_resources_runtime_secret_ref_check,
  ADD CONSTRAINT deployment_tenant_resources_secret_name_check CHECK (
    secret_name ~ '^techlong/[a-z0-9][a-z0-9_-]{1,62}/tenant/[a-z0-9][a-z0-9_-]{2,63}/runtime$'
  ),
  ADD CONSTRAINT deployment_tenant_resources_runtime_secret_ref_check CHECK (
    runtime_secret_ref IS NULL
    OR runtime_secret_ref ~ '^arn:aws:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:techlong/[a-z0-9][a-z0-9_-]{1,62}/tenant/[A-Za-z0-9_/-]+-[A-Za-z0-9]{6}$'
  );

CREATE FUNCTION public.guard_first_open_tenant_namespace() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $tenant_namespace$
DECLARE
  target record;
  expected_prefix text;
  legacy_namespace boolean := false;
BEGIN
  SELECT e.key, e.cell_key, e.expected_account_id, e.region, e.policy::jsonb->'firstOpenEnvironment' AS binding
  INTO target FROM public.deployment_environments e WHERE e.id = NEW.environment_id;
  IF NOT FOUND OR target.cell_key IS DISTINCT FROM NEW.cell_key THEN
    RAISE EXCEPTION 'FIRST_OPEN_TENANT_NAMESPACE_SCOPE';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    legacy_namespace := OLD.environment_id = NEW.environment_id AND OLD.cell_key = NEW.cell_key
      AND OLD.secret_name = NEW.secret_name AND OLD.secret_name LIKE 'techlong/sandbox/tenant/%';
    IF legacy_namespace AND OLD.generation = NEW.generation AND OLD.runtime_secret_ref IS NOT DISTINCT FROM NEW.runtime_secret_ref THEN
      RETURN NEW;
    END IF;
  END IF;
  IF target.binding IS NULL THEN
    IF NEW.secret_name NOT LIKE 'techlong/sandbox/tenant/%'
      OR (NEW.runtime_secret_ref IS NOT NULL AND NEW.runtime_secret_ref NOT LIKE
        'arn:aws:secretsmanager:%:secret:techlong/sandbox/tenant/%') THEN
      RAISE EXCEPTION 'FIRST_OPEN_TENANT_NAMESPACE_SCOPE';
    END IF;
    RETURN NEW;
  END IF;

  IF target.binding->>'environmentKey' IS DISTINCT FROM target.key
    OR target.binding->>'environmentId' IS DISTINCT FROM NEW.environment_id
    OR target.binding->>'cellKey' IS DISTINCT FROM NEW.cell_key
    OR target.binding->>'account' IS DISTINCT FROM target.expected_account_id
    OR target.binding->>'region' IS DISTINCT FROM target.region
    OR (NOT legacy_namespace AND split_part(NEW.secret_name, '/', 2) IS DISTINCT FROM target.key) THEN
    RAISE EXCEPTION 'FIRST_OPEN_TENANT_NAMESPACE_SCOPE';
  END IF;
  expected_prefix := 'arn:aws:secretsmanager:' || target.region || ':' || target.expected_account_id
    || ':secret:' || NEW.secret_name || '/g' || NEW.generation::text || '-';
  IF NEW.runtime_secret_ref IS NOT NULL AND (
    left(NEW.runtime_secret_ref, char_length(expected_prefix)) IS DISTINCT FROM expected_prefix
    OR substring(NEW.runtime_secret_ref FROM char_length(expected_prefix) + 1) !~ '^[A-Za-z0-9]{6}$'
  ) THEN
    RAISE EXCEPTION 'FIRST_OPEN_TENANT_NAMESPACE_SCOPE';
  END IF;
  RETURN NEW;
END;
$tenant_namespace$;

REVOKE ALL ON FUNCTION public.guard_first_open_tenant_namespace() FROM PUBLIC;
CREATE TRIGGER first_open_tenant_namespace_guard
BEFORE INSERT OR UPDATE OF environment_id, cell_key, generation, secret_name, runtime_secret_ref
ON public.deployment_tenant_resources FOR EACH ROW EXECUTE FUNCTION public.guard_first_open_tenant_namespace();
