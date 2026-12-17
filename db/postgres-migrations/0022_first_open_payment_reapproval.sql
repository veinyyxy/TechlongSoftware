-- A successor retires the launch intent but retains its original approval and logs.
ALTER TABLE public.first_open_executions
  ADD COLUMN tenant_payment_arn text,
  ADD COLUMN tenant_payment_version_id text,
  ADD COLUMN superseded_at bigint CHECK (superseded_at >= approved_at),
  ADD CONSTRAINT first_open_executions_payment_pair CHECK (
    (tenant_payment_arn IS NULL AND tenant_payment_version_id IS NULL)
    OR (binding_version IS NOT DISTINCT FROM 'lifecycle/v1'
      AND tenant_payment_arn IS NOT NULL AND tenant_payment_version_id IS NOT NULL
      AND tenant_payment_arn ~ '^arn:aws:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:techlong/[A-Za-z0-9_-]+/tenant-payment/wsp_[a-f0-9]{24}-[A-Za-z0-9]{6}$'
      AND tenant_payment_version_id ~ '^[A-Za-z0-9-]{32,64}$')
  ),
  DROP CONSTRAINT first_open_executions_instance_id_key,
  DROP CONSTRAINT first_open_executions_job_id_key,
  DROP CONSTRAINT first_open_executions_deployment_id_key;

CREATE UNIQUE INDEX first_open_executions_current_instance ON public.first_open_executions (instance_id) WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX first_open_executions_current_job ON public.first_open_executions (job_id) WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX first_open_executions_current_deployment ON public.first_open_executions (deployment_id) WHERE superseded_at IS NULL;

CREATE FUNCTION public.keep_first_open_payment_pin() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $payment_pin$
BEGIN
  IF ROW(OLD.tenant_payment_arn, OLD.tenant_payment_version_id)
    IS DISTINCT FROM ROW(NEW.tenant_payment_arn, NEW.tenant_payment_version_id)
    OR (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at)
  THEN RAISE EXCEPTION 'FIRST_OPEN_PAYMENT_APPROVAL_IMMUTABLE'; END IF;
  RETURN NEW;
END;
$payment_pin$;

CREATE TRIGGER first_open_execution_payment_pin_immutable
  BEFORE UPDATE OF tenant_payment_arn, tenant_payment_version_id, superseded_at ON public.first_open_executions
  FOR EACH ROW EXECUTE FUNCTION public.keep_first_open_payment_pin();

-- Only a positive non-launch record or the dedicated pre-resource payment
-- failure can release a slot. Absence of a resource binding is insufficient.
CREATE FUNCTION public.first_open_payment_retryable(p_execution text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $payment_retryable$
  SELECT EXISTS (
    SELECT 1 FROM public.first_open_executions x
    JOIN public.app_instances a ON a.id = x.instance_id
    JOIN public.app_instance_deployments d ON d.id = x.deployment_id AND d.app_instance_id = a.id
    JOIN public.subscriptions s ON s.id = d.subscription_id AND s.id = a.subscription_id
      AND s.workspace_id = a.workspace_id AND s.product_id = a.product_id
    JOIN public.deployment_jobs j ON j.id = x.job_id AND j.deployment_id = d.id
    WHERE x.id = p_execution AND x.binding_version = 'lifecycle/v1' AND x.superseded_at IS NULL
      AND x.dispatch_kind = 'web_child'
      AND a.status = 'pending' AND a.provisioning_source = 'payment_success' AND a.provisioned_at IS NULL AND a.access_url = ''
      AND s.status = 'active' AND s.current_period_start <= floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint
      AND s.current_period_end > floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint
      AND d.status = 'planned' AND d.ready_at IS NULL AND j.job_type = 'apply' AND j.completed_at IS NULL
      AND j.max_attempts BETWEEN 1 AND 20
      AND NOT EXISTS (SELECT FROM public.first_open_execution_events successor WHERE successor.execution_id = x.id
        AND successor.step IN ('api_deployment', 'self_check', 'activation'))
      AND NOT EXISTS (SELECT FROM public.deployment_first_open_resource_bindings b WHERE b.execution_id = x.id)
      AND NOT EXISTS (SELECT FROM public.deployment_tenant_resources r WHERE r.app_instance_id = a.id)
      AND NOT EXISTS (SELECT FROM public.deployment_tenant_external_operations o WHERE o.app_instance_id = a.id)
      AND NOT EXISTS (SELECT FROM public.deployment_failed_tenant_retirements t WHERE t.instance_id = a.id)
      AND NOT EXISTS (SELECT FROM public.deployment_tenant_retirements t WHERE t.instance_id = a.id)
      AND NOT EXISTS (SELECT FROM deployment_release.instance_state s WHERE s.instance_id = a.id)
      AND (
        (j.status = 'pending' AND j.attempts = j.max_attempts - 1
          AND j.lease_owner IS NULL AND j.lease_token IS NULL AND j.lease_expires_at IS NULL
          AND ((x.dispatch_started_at IS NULL AND x.dispatch_token IS NULL AND x.dispatch_outcome IS NULL
              AND x.approved_at + 3600000 <= floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint)
            OR (x.dispatch_outcome = 'failed' AND x.dispatch_child_pid IS NULL
              AND EXISTS (SELECT FROM public.first_open_execution_events ev WHERE ev.execution_id = x.id AND ev.sequence = 3
                AND ev.step = 'task_start' AND ev.status = 'failed' AND ev.error_code = 'CHILD_PROCESS_CREATION_FAILED'))))
        OR (j.status = 'running' AND j.attempts = j.max_attempts AND j.max_attempts < 20
          AND j.lease_owner = x.id AND j.lease_token IS NOT NULL
          AND j.lease_expires_at <= floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint
          AND x.dispatch_outcome = 'acknowledged' AND x.dispatch_child_exit_at IS NOT NULL AND x.dispatch_child_exit_code > 0
          AND EXISTS (SELECT FROM public.first_open_execution_events ev WHERE ev.execution_id = x.id AND ev.sequence = 5
            AND ev.step = 'database_initialization' AND ev.status = 'failed' AND ev.error_code = 'TENANT_PAYMENT_PREWRITE_REQUIRED'))
      )
  )
$payment_retryable$;

CREATE FUNCTION public.reopen_first_open_payment_approval(p_execution text, p_instance text, p_actor text, p_environment text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $payment_reopen$
DECLARE
  target record;
  changed integer;
BEGIN
  SELECT x.job_id, j.status, a.workspace_id, e.id AS environment_id, e.kind AS environment_kind INTO target
  FROM public.first_open_executions x
  JOIN public.app_instances a ON a.id = x.instance_id
  JOIN public.app_instance_deployments d ON d.id = x.deployment_id AND d.app_instance_id = a.id
    AND d.purchase_order_id = x.purchase_order_id
  JOIN public.workspaces w ON w.id = a.workspace_id AND w.status = 'active'
  JOIN public.subscriptions s ON s.id = d.subscription_id AND s.id = a.subscription_id
    AND s.workspace_id = w.id AND s.product_id = a.product_id AND s.status = 'active'
    AND s.deployment_profile_key = d.deployment_profile_key AND s.template_version_id = a.template_version_id
    AND s.instance_configuration::jsonb = a.configuration_snapshot::jsonb
  JOIN public.subscription_purchase_orders p ON p.id = d.purchase_order_id AND p.workspace_id = a.workspace_id
    AND p.subscription_id = a.subscription_id AND p.status = 'paid' AND p.completed_at IS NOT NULL
    AND p.order_type = 'new_subscription' AND p.product_id = a.product_id AND p.plan_id = s.plan_id
    AND p.template_version_id = a.template_version_id AND p.configuration_snapshot::jsonb = a.configuration_snapshot::jsonb
  JOIN public.payment_records paid ON paid.id = p.payment_record_id AND paid.workspace_id = p.workspace_id
    AND paid.subscription_id = p.subscription_id AND paid.status = 'paid' AND paid.paid_at IS NOT NULL
    AND paid.amount = p.amount AND paid.currency = p.currency AND paid.provider = p.provider
    AND paid.provider_payment_id = p.provider_payment_id
  JOIN public.deployment_jobs j ON j.id = x.job_id AND j.deployment_id = x.deployment_id
  JOIN public.deployment_environments e ON e.id = x.environment_id AND e.id = d.environment_id
    AND e.status = 'active' AND e.admission_state = 'open' AND e.apply_enabled = 0 AND e.cell_key = d.cell_key AND e.kind = d.mode
  JOIN deployment_release.releases r ON r.id = x.release_id AND r.product_id = a.product_id
    AND r.component = 'tenant_api' AND r.status = 'ecr_verified'
  JOIN public.users actor ON actor.id = p_actor AND actor.status = 'active' AND actor.is_platform_admin = 1
  WHERE x.id = p_execution AND a.id = p_instance AND e.id = p_environment::jsonb->>'environmentId'
    AND x.binding_version = 'lifecycle/v1' AND x.superseded_at IS NULL
    AND e.policy::jsonb->'firstOpenEnvironment' = p_environment::jsonb
    AND j.payload::jsonb#>'{scope,environment}' = p_environment::jsonb
    AND x.environment_binding_sha256 = encode(sha256(convert_to(p_environment, 'UTF8')), 'hex')
    AND x.release_id = j.payload::jsonb#>>'{scope,releaseId}' AND x.artifact_ref = d.artifact_ref
    AND x.artifact_ref = (r.document#>>'{image,repository}') || '@' || (r.document#>>'{image,manifestDigest}')
    AND x.approved_scope = jsonb_build_object('jobId', j.id, 'workspaceId', a.workspace_id,
      'deploymentId', d.id, 'appInstanceId', a.id, 'environmentId', e.id, 'planHash', d.plan_hash,
      'configurationHash', d.configuration_hash, 'artifactRef', d.artifact_ref)
  FOR UPDATE OF x,a,j FOR SHARE OF d,p,paid,e,actor,w,s,r;

  IF NOT FOUND OR NOT public.first_open_payment_retryable(p_execution) THEN RETURN false; END IF;
  IF target.environment_kind = 'aws_production' AND NOT EXISTS (
      SELECT FROM public.read_current_tenant_payment_authorization(target.environment_id, target.workspace_id,
        floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint))
  THEN RETURN false; END IF;

  UPDATE public.first_open_executions SET superseded_at = floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
    WHERE id = p_execution AND superseded_at IS NULL;
  IF target.status = 'running' THEN
    UPDATE public.deployment_jobs SET status = 'pending', max_attempts = max_attempts + 1,
      lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
      updated_at = floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
      WHERE id = target.job_id AND lease_owner = p_execution AND attempts = max_attempts AND max_attempts < 20;
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 1 THEN RAISE EXCEPTION 'FIRST_OPEN_PAYMENT_REAPPROVAL_UNCONFIRMED'; END IF;
  END IF;
  RETURN true;
END;
$payment_reopen$;

ALTER TABLE public.first_open_execution_events
  DROP CONSTRAINT first_open_execution_events_error_code_check,
  ADD CONSTRAINT first_open_execution_events_error_code_check CHECK (error_code IN (
    'AccessDenied', 'CHILD_PROCESS_CREATION_FAILED', 'DATABASE_INITIALIZATION_FAILED', 'API_DEPLOYMENT_FAILED',
    'SELF_CHECK_FAILED', 'ACTIVATION_FAILED', 'RESULT_UNCONFIRMED', 'TENANT_CAPACITY_UNAVAILABLE',
    'TENANT_PAYMENT_CONFIGURATION_REQUIRED', 'TENANT_PAYMENT_PREWRITE_REQUIRED'
  ));

REVOKE ALL ON FUNCTION public.keep_first_open_payment_pin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.first_open_payment_retryable(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reopen_first_open_payment_approval(text,text,text,text) FROM PUBLIC;
DO $grants$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_platform_web_acceptance_v1') THEN
    GRANT SELECT (tenant_payment_arn, tenant_payment_version_id, superseded_at),
      INSERT (tenant_payment_arn, tenant_payment_version_id) ON public.first_open_executions TO techlong_platform_web_acceptance_v1;
    GRANT EXECUTE ON FUNCTION public.read_current_tenant_payment_authorization(text,text,bigint),
      public.first_open_payment_retryable(text), public.reopen_first_open_payment_approval(text,text,text,text)
      TO techlong_platform_web_acceptance_v1;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_saas_first_open_reader') THEN
    GRANT SELECT (tenant_payment_arn, tenant_payment_version_id, superseded_at)
      ON public.first_open_executions TO techlong_saas_first_open_reader;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_saas_first_open_writer') THEN
    GRANT SELECT (superseded_at) ON public.first_open_executions TO techlong_saas_first_open_writer;
  END IF;
END;
$grants$;

-- The same one-shot lease is enforced for a successor approval.
CREATE OR REPLACE FUNCTION public.persist_first_open_resource_binding(request jsonb, candidate jsonb, digest text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $binding$
DECLARE
  scoped_environment_id text;
  claimed_deadline bigint;
BEGIN
  IF session_user <> 'techlong_saas_first_open_writer' THEN
    RETURN false;
  END IF;

  SELECT env.id, job.lease_expires_at INTO scoped_environment_id, claimed_deadline
  FROM public.first_open_executions opened
  JOIN public.deployment_jobs job ON job.id = opened.job_id AND job.deployment_id = opened.deployment_id
  JOIN public.app_instance_deployments deployment ON deployment.id = opened.deployment_id
    AND deployment.app_instance_id = opened.instance_id
  JOIN public.app_instances instance ON instance.id = opened.instance_id
  JOIN public.deployment_environments env ON env.id = deployment.environment_id AND env.cell_key = deployment.cell_key
  WHERE opened.id = request->>'executionId' AND job.id = request->>'jobId'
    AND opened.dispatch_kind = 'web_child' AND opened.dispatch_token = opened.id
    AND opened.dispatch_outcome = 'acknowledged'
    AND opened.dispatch_host_task_arn = request#>>'{child,taskArn}'
    AND opened.dispatch_host_task_definition_arn = request#>>'{child,taskDefinitionArn}'
    AND opened.dispatch_child_pid::text = request#>>'{child,pid}'
    AND opened.dispatch_child_token_sha256 = request#>>'{child,tokenSha256}'
    AND opened.superseded_at IS NULL AND job.job_type = 'apply' AND job.status = 'running'
    AND job.attempts = job.max_attempts AND job.max_attempts BETWEEN 1 AND 20
    AND job.lease_owner = opened.id AND job.lease_token = request->>'leaseToken' AND job.completed_at IS NULL
    AND job.lease_expires_at::text = candidate#>>'{settings,writeBefore}'
    AND env.status = 'active' AND env.apply_enabled = 0
    AND env.policy::jsonb->'firstOpenEnvironment' = request->'environment'
    AND job.payload::jsonb#>'{scope,environment}' = request->'environment'
    AND env.id = request#>>'{environment,environmentId}'
    AND env.expected_account_id = request#>>'{environment,account}'
    AND env.region = request#>>'{environment,region}'
    AND env.cell_key = request#>>'{environment,cellKey}'
    AND env.base_domain = request#>>'{environment,tenantDomain}'
    AND candidate->>'version' = 'techlong/ecs-first-open-resources/v3'
    AND candidate#>>'{selection,jobId}' = job.id
    AND candidate#>>'{selection,instanceId}' = instance.id
    AND candidate#>>'{selection,workspaceId}' = instance.workspace_id
    AND candidate#>>'{selection,releaseId}' = opened.release_id
    AND candidate#>>'{selection,reviewSha256}' = opened.review_sha256
    AND candidate#>>'{selection,hostname}' = instance.slug || '.' || env.base_domain
    AND candidate#>>'{scope,appInstanceId}' = instance.id
    AND candidate#>>'{scope,deploymentId}' = deployment.id
    AND candidate#>>'{scope,environmentId}' = env.id
    AND candidate#>>'{scope,planHash}' = deployment.plan_hash
    AND candidate#>>'{scope,configurationHash}' = deployment.configuration_hash
    AND candidate#>>'{scope,artifactRef}' = deployment.artifact_ref
    AND deployment.artifact_ref = opened.artifact_ref
    AND deployment.artifact_ref = request#>>'{environment,tenantImage}'
  FOR SHARE OF opened, job, deployment, instance, env;

  IF NOT FOUND OR claimed_deadline <= floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint THEN
    RETURN false;
  END IF;

  INSERT INTO public.deployment_first_open_resource_bindings (execution_id, environment_id, resource_binding, resource_binding_sha256)
  VALUES (request->>'executionId', scoped_environment_id, candidate, digest)
  ON CONFLICT (execution_id) DO NOTHING;

  RETURN EXISTS (
    SELECT 1 FROM public.deployment_first_open_resource_bindings stored
    WHERE stored.execution_id = request->>'executionId' AND stored.environment_id = scoped_environment_id
      AND stored.resource_binding = candidate AND stored.resource_binding_sha256 = digest
  );
END;
$binding$;
