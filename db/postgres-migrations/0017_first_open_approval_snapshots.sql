ALTER TABLE public.first_open_executions
  ADD COLUMN binding_version text,
  ADD COLUMN environment_id text REFERENCES public.deployment_environments(id) ON DELETE RESTRICT,
  ADD COLUMN environment_binding_sha256 text,
  ADD COLUMN approved_scope jsonb,
  ADD COLUMN approved_scope_sha256 text,
  ADD CONSTRAINT first_open_executions_approval_snapshot CHECK (
    (binding_version IS NULL AND environment_id IS NULL AND environment_binding_sha256 IS NULL
      AND approved_scope IS NULL AND approved_scope_sha256 IS NULL)
    OR (binding_version IS NOT DISTINCT FROM 'lifecycle/v1' AND dispatch_kind IS NOT DISTINCT FROM 'web_child'
      AND environment_id IS NOT NULL AND environment_binding_sha256 IS NOT NULL
      AND environment_binding_sha256 ~ '^[a-f0-9]{64}$' AND approved_scope_sha256 IS NOT NULL
      AND approved_scope_sha256 ~ '^[a-f0-9]{64}$' AND approved_scope IS NOT NULL
      AND jsonb_typeof(approved_scope) = 'object'
      AND approved_scope - ARRAY['jobId','workspaceId','deploymentId','appInstanceId','environmentId','planHash','configurationHash','artifactRef'] = '{}'::jsonb
      AND coalesce(approved_scope->>'workspaceId', '') ~ '^[A-Za-z0-9_-]{3,128}$'
      AND coalesce(approved_scope->>'planHash', '') ~ '^[a-f0-9]{64}$'
      AND coalesce(approved_scope->>'configurationHash', '') ~ '^[a-f0-9]{64}$'
      AND approved_scope->>'jobId' IS NOT DISTINCT FROM job_id
      AND approved_scope->>'appInstanceId' IS NOT DISTINCT FROM instance_id
      AND approved_scope->>'deploymentId' IS NOT DISTINCT FROM deployment_id
      AND approved_scope->>'environmentId' IS NOT DISTINCT FROM environment_id
      AND approved_scope->>'artifactRef' IS NOT DISTINCT FROM artifact_ref)
  );

-- Existing approvals keep their original format. Even an owner cannot change
-- the approval associated with a spent dispatch slot through a normal update.
CREATE FUNCTION public.keep_first_open_approval_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $first_open_approval$
BEGIN
  IF (OLD.binding_version IS NOT NULL OR NEW.binding_version IS NOT NULL)
    AND ROW(OLD.id, OLD.instance_id, OLD.job_id, OLD.deployment_id, OLD.purchase_order_id, OLD.release_id,
      OLD.artifact_ref, OLD.review_sha256, OLD.approved_by, OLD.approved_at, OLD.dispatch_kind,
      OLD.binding_version, OLD.environment_id, OLD.environment_binding_sha256, OLD.approved_scope, OLD.approved_scope_sha256)
    IS DISTINCT FROM ROW(NEW.id, NEW.instance_id, NEW.job_id, NEW.deployment_id, NEW.purchase_order_id, NEW.release_id,
      NEW.artifact_ref, NEW.review_sha256, NEW.approved_by, NEW.approved_at, NEW.dispatch_kind,
      NEW.binding_version, NEW.environment_id, NEW.environment_binding_sha256, NEW.approved_scope, NEW.approved_scope_sha256)
  THEN
    RAISE EXCEPTION 'FIRST_OPEN_APPROVAL_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$first_open_approval$;

CREATE TRIGGER first_open_execution_approval_snapshot_immutable
  BEFORE UPDATE OF id, instance_id, job_id, deployment_id, purchase_order_id, release_id, artifact_ref, review_sha256,
    approved_by, approved_at, dispatch_kind, binding_version, environment_id, environment_binding_sha256,
    approved_scope, approved_scope_sha256 ON public.first_open_executions
  FOR EACH ROW EXECUTE FUNCTION public.keep_first_open_approval_snapshot();

REVOKE ALL ON FUNCTION public.keep_first_open_approval_snapshot() FROM PUBLIC;

ALTER TABLE public.first_open_execution_events
  DROP CONSTRAINT first_open_execution_events_error_code_check,
  ADD CONSTRAINT first_open_execution_events_error_code_check CHECK (error_code IN (
    'AccessDenied', 'CHILD_PROCESS_CREATION_FAILED', 'DATABASE_INITIALIZATION_FAILED', 'API_DEPLOYMENT_FAILED',
    'SELF_CHECK_FAILED', 'ACTIVATION_FAILED', 'RESULT_UNCONFIRMED', 'TENANT_CAPACITY_UNAVAILABLE', 'TENANT_PAYMENT_CONFIGURATION_REQUIRED'
  ));

DO $grant$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_platform_web_acceptance_v1') THEN
    GRANT SELECT (binding_version, environment_id, environment_binding_sha256, approved_scope, approved_scope_sha256),
      INSERT (binding_version, environment_id, environment_binding_sha256, approved_scope, approved_scope_sha256)
      ON public.first_open_executions TO techlong_platform_web_acceptance_v1;
    GRANT SELECT (admission_state) ON public.deployment_environments TO techlong_platform_web_acceptance_v1;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_saas_first_open_reader') THEN
    GRANT SELECT (binding_version, environment_id, environment_binding_sha256, approved_scope, approved_scope_sha256)
      ON public.first_open_executions TO techlong_saas_first_open_reader;
  END IF;
END; $grant$;
