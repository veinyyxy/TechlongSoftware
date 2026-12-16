CREATE TABLE public.deployment_first_open_resource_bindings (
  execution_id text PRIMARY KEY REFERENCES public.first_open_executions(id) ON DELETE CASCADE,
  environment_id text NOT NULL REFERENCES public.deployment_environments(id),
  resource_binding jsonb NOT NULL CHECK (
    jsonb_typeof(resource_binding) = 'object'
    AND resource_binding->>'version' IS NOT DISTINCT FROM 'techlong/ecs-first-open-resources/v3'
    AND octet_length(resource_binding::text) <= 65536
  ),
  resource_binding_sha256 text NOT NULL CHECK (resource_binding_sha256 ~ '^[a-f0-9]{64}$')
);

REVOKE ALL ON public.deployment_first_open_resource_bindings FROM PUBLIC;

DO $grant$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_saas_first_open_reader') THEN
    GRANT SELECT ON public.deployment_first_open_resource_bindings TO techlong_saas_first_open_reader;
  END IF;
END;
$grant$;
