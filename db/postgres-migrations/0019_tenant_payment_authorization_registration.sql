ALTER TABLE public.deployment_tenant_payment_bindings
  ADD COLUMN authorized_by_user_id text REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN authorization_evidence_sha256 text,
  ADD CONSTRAINT tenant_payment_owner_evidence CHECK (
    (authorized_by_user_id IS NULL AND authorization_evidence_sha256 IS NULL) OR
    (authorized_by_user_id IS NOT NULL AND authorization_evidence_sha256 IS NOT NULL
      AND authorization_evidence_sha256 ~ '^[a-f0-9]{64}$')
  );

CREATE FUNCTION public.register_tenant_payment_authorization(
  p_action text, p_workspace text, p_actor text, p_environment jsonb,
  p_arn text, p_version text, p_evidence text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $register$
DECLARE
  scope record;
  existing public.deployment_tenant_payment_bindings%ROWTYPE;
  stamp bigint;
  prefix text;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('status', 'authorize', 'revoke') OR
      p_workspace IS NULL OR p_workspace !~ '^wsp_[a-f0-9]{24}$' OR
      p_actor IS NULL OR p_actor !~ '^usr_[a-f0-9]{24}$' OR
      jsonb_typeof(p_environment) IS DISTINCT FROM 'object' OR
      octet_length(p_environment::text) > 16384 THEN
    RETURN 'denied';
  END IF;

  SELECT e.id, e.key, e.region, e.expected_account_id INTO scope
  FROM public.deployment_environments e
  JOIN public.deployment_environment_bindings b ON b.environment_id = e.id AND b.status = 'active'
  JOIN public.workspaces w ON w.id = p_workspace AND w.owner_id = p_actor AND w.status = 'active'
  JOIN public.users u ON u.id = p_actor AND u.status = 'active' AND u.is_platform_admin = 0
  JOIN public.workspace_members m ON m.workspace_id = w.id AND m.user_id = u.id AND m.role = 'owner'
  WHERE e.status = 'active' AND e.kind = 'aws_production' AND e.id = p_environment->>'environmentId'
    AND e.key = p_environment->>'environmentKey' AND e.region = p_environment->>'region'
    AND e.expected_account_id = p_environment->>'account'
    AND e.policy::jsonb->'firstOpenEnvironment' = p_environment
    AND NOT EXISTS (SELECT FROM public.deployment_environments other WHERE other.status = 'active' AND other.id <> e.id)
  FOR NO KEY UPDATE OF w FOR SHARE OF e,b,u,m;
  IF NOT FOUND THEN RETURN 'denied'; END IF;

  SELECT * INTO existing FROM public.deployment_tenant_payment_bindings binding
    WHERE binding.environment_id = scope.id AND binding.workspace_id = p_workspace AND binding.revoked_at IS NULL;

  IF p_action = 'status' THEN
    IF p_arn IS NOT NULL OR p_version IS NOT NULL OR p_evidence IS NOT NULL THEN RETURN 'denied'; END IF;
    IF existing.authorized_at IS NULL THEN RETURN 'absent'; END IF;
    IF existing.authorization_evidence_sha256 IS NULL THEN RETURN 'conflict'; END IF;
    IF existing.authorized_by_user_id IS DISTINCT FROM p_actor THEN RETURN 'stale:' || existing.authorization_evidence_sha256; END IF;
    RETURN 'authorized:' || existing.authorization_evidence_sha256;
  END IF;
  IF p_action = 'revoke' THEN
    IF p_arn IS NOT NULL OR p_version IS NOT NULL OR p_evidence IS NULL OR p_evidence !~ '^[a-f0-9]{64}$' THEN RETURN 'denied'; END IF;
    IF existing.authorized_at IS NULL THEN RETURN 'absent'; END IF;
    IF existing.authorization_evidence_sha256 IS DISTINCT FROM p_evidence THEN RETURN 'conflict'; END IF;
    UPDATE public.deployment_tenant_payment_bindings
    SET revoked_at = greatest(existing.authorized_at, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
    WHERE environment_id = scope.id AND workspace_id = p_workspace AND authorized_at = existing.authorized_at;
    RETURN 'revoked';
  END IF;

  prefix := 'arn:aws:secretsmanager:' || scope.region || ':' || scope.expected_account_id ||
    ':secret:techlong/' || scope.key || '/tenant-payment/' || p_workspace || '-';
  IF p_arn IS NULL OR left(p_arn, length(prefix)) <> prefix OR substring(p_arn FROM length(prefix) + 1) !~ '^[A-Za-z0-9]{6}$' OR
      p_version IS NULL OR p_version !~ '^[A-Za-z0-9-]{32,64}$' OR
      p_evidence IS NULL OR p_evidence !~ '^[a-f0-9]{64}$' THEN RETURN 'denied'; END IF;

  IF existing.authorized_at IS NOT NULL THEN
    IF existing.authorized_by_user_id = p_actor AND existing.secret_arn = p_arn AND
        existing.secret_version_id = p_version AND existing.authorization_evidence_sha256 = p_evidence THEN
      RETURN 'authorized:' || p_evidence;
    END IF;
    RETURN 'conflict';
  END IF;

  IF EXISTS (SELECT FROM public.deployment_tenant_payment_bindings binding
    WHERE binding.environment_id = scope.id AND binding.workspace_id = p_workspace
      AND binding.secret_arn = p_arn AND binding.secret_version_id = p_version AND binding.revoked_at IS NOT NULL) THEN
    RETURN 'conflict';
  END IF;
  stamp := (extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  IF EXISTS (SELECT FROM public.deployment_tenant_payment_bindings binding
    WHERE binding.environment_id = scope.id AND binding.workspace_id = p_workspace
      AND greatest(binding.authorized_at, binding.revoked_at) >= stamp) THEN RETURN 'conflict'; END IF;
  INSERT INTO public.deployment_tenant_payment_bindings
    (environment_id, workspace_id, secret_arn, secret_version_id, authorized_at, authorized_by_user_id, authorization_evidence_sha256)
  VALUES (scope.id, p_workspace, p_arn, p_version, stamp, p_actor, p_evidence);
  RETURN 'authorized:' || p_evidence;
END;
$register$;

REVOKE ALL ON FUNCTION public.register_tenant_payment_authorization(text,text,text,jsonb,text,text,text) FROM PUBLIC;

CREATE FUNCTION public.read_current_tenant_payment_authorization(p_environment text, p_workspace text, p_approved_at bigint)
RETURNS TABLE (arn text, version_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $current$
  SELECT b.secret_arn, b.secret_version_id
  FROM public.deployment_tenant_payment_bindings b
  JOIN public.deployment_environments e ON e.id = b.environment_id AND e.status = 'active' AND e.kind = 'aws_production'
  JOIN public.workspaces w ON w.id = b.workspace_id AND w.owner_id = b.authorized_by_user_id AND w.status = 'active'
  JOIN public.users u ON u.id = w.owner_id AND u.status = 'active' AND u.is_platform_admin = 0
  JOIN public.workspace_members m ON m.workspace_id = w.id AND m.user_id = u.id AND m.role = 'owner'
  WHERE b.environment_id = p_environment AND b.workspace_id = p_workspace AND b.authorized_at <= p_approved_at
    AND b.revoked_at IS NULL AND b.authorization_evidence_sha256 IS NOT NULL
$current$;

REVOKE ALL ON FUNCTION public.read_current_tenant_payment_authorization(text,text,bigint) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_platform_web_acceptance_v1') THEN
    GRANT EXECUTE ON FUNCTION public.register_tenant_payment_authorization(text,text,text,jsonb,text,text,text)
      TO techlong_platform_web_acceptance_v1;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_saas_first_open_reader') THEN
    GRANT EXECUTE ON FUNCTION public.read_current_tenant_payment_authorization(text,text,bigint)
      TO techlong_saas_first_open_reader;
  END IF;
END;
$grant$;
