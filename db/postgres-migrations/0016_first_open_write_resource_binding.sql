CREATE FUNCTION public.persist_first_open_resource_binding(request jsonb, candidate jsonb, digest text)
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
    AND job.job_type = 'apply' AND job.status = 'running' AND job.attempts = 1 AND job.max_attempts = 1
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

REVOKE ALL ON FUNCTION public.persist_first_open_resource_binding(jsonb, jsonb, text) FROM PUBLIC;

DO $grant$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_saas_first_open_writer') THEN
    GRANT EXECUTE ON FUNCTION public.persist_first_open_resource_binding(jsonb, jsonb, text) TO techlong_saas_first_open_writer;
  END IF;
END;
$grant$;
