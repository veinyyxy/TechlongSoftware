-- The native Web and webhook logins are provisioned separately from this migration.
-- Neon installations without these deployment roles keep their existing ownership.
DO $platform_stripe$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_platform_web_acceptance_v1') THEN
    GRANT SELECT (id, workspace_id, subscription_id, plan_id, payment_record_id, initiated_by_user_id, provider,
      provider_session_id, provider_payment_id, checkout_url, status, expires_at, completed_at, created_at)
      ON public.payment_checkout_sessions TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, workspace_id, subscription_id, plan_id, payment_record_id, initiated_by_user_id, provider,
      status, expires_at, created_at, updated_at), UPDATE (provider_session_id, checkout_url, status, expires_at, updated_at)
      ON public.payment_checkout_sessions TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, workspace_id, subscription_id, amount, currency, status, paid_at, payment_method, provider,
      provider_payment_id, provider_event_id, reference, note, failure_reason, recorded_by_user_id, created_at, updated_at),
      UPDATE (reference, status, failure_reason, updated_at) ON public.payment_records TO techlong_platform_web_acceptance_v1;
    GRANT SELECT (id, workspace_id, product_id, plan_id, template_version_id, subscription_id, renewal_subscription_id,
      payment_record_id, order_type, configuration_snapshot, amount, currency, billing_interval, deployment_profile_key,
      status, provider, provider_session_id, provider_payment_id, checkout_url, failure_reason, created_by_user_id,
      expires_at, completed_at, created_at, updated_at),
      INSERT (id, workspace_id, product_id, plan_id, template_version_id, subscription_id, renewal_subscription_id,
      payment_record_id, order_type, configuration_snapshot, amount, currency, billing_interval, deployment_profile_key,
      status, provider, created_by_user_id, expires_at, created_at, updated_at),
      UPDATE (provider_session_id, checkout_url, status, expires_at, failure_reason, updated_at)
      ON public.subscription_purchase_orders TO techlong_platform_web_acceptance_v1;
    GRANT UPDATE (status, cancel_at_period_end, updated_at) ON public.subscriptions TO techlong_platform_web_acceptance_v1;
    GRANT UPDATE (plan_id, subscription_status, updated_at) ON public.workspaces TO techlong_platform_web_acceptance_v1;
    GRANT INSERT (id, workspace_id, product_id, current_subscription_id, app_instance_id, status, created_at, updated_at),
      UPDATE (current_subscription_id, app_instance_id, status, updated_at)
      ON public.workspace_product_entitlements TO techlong_platform_web_acceptance_v1;
  END IF;

  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_sandbox_first_purchase_webhook') THEN
    GRANT USAGE ON SCHEMA public TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, name) ON public.users TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, name, status), UPDATE (plan_id, subscription_status, updated_at)
      ON public.workspaces TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, name, slug, status) ON public.products TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, name, product_id, price_amount, currency, billing_interval) ON public.plans TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, name) ON public.app_instance_templates TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, template_id, version) ON public.app_instance_template_versions TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, workspace_id, product_id, plan_id, deployment_profile_key, template_version_id, instance_configuration,
      status, current_period_start, current_period_end, cancel_at_period_end, creation_source, created_by_user_id, created_at, updated_at),
      UPDATE (plan_id, status, current_period_start, current_period_end, cancel_at_period_end, deployment_profile_key, updated_at)
      ON public.subscriptions TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, workspace_id, subscription_id, provider, status, amount, currency, provider_payment_id, provider_event_id, note, failure_reason),
      UPDATE (subscription_id, status, paid_at, provider_payment_id, provider_event_id, reference, note, failure_reason, updated_at)
      ON public.payment_records TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, workspace_id, subscription_id, plan_id, payment_record_id, initiated_by_user_id, provider,
      provider_session_id, provider_payment_id, checkout_url, status, expires_at, completed_at, created_at),
      UPDATE (provider_session_id, provider_payment_id, status, completed_at, updated_at)
      ON public.payment_checkout_sessions TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, workspace_id, product_id, plan_id, template_version_id, subscription_id, renewal_subscription_id,
      payment_record_id, order_type, configuration_snapshot, amount, currency, billing_interval, deployment_profile_key,
      status, provider, provider_session_id, provider_payment_id, checkout_url, failure_reason, created_by_user_id,
      expires_at, completed_at, created_at, updated_at),
      UPDATE (subscription_id, provider_session_id, provider_payment_id, status, completed_at, failure_reason, updated_at)
      ON public.subscription_purchase_orders TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (id, provider, provider_event_id, processing_status, received_at, payload_hash, checkout_session_id, purchase_order_id),
      INSERT (id, provider, provider_event_id, event_type, payload_hash, processing_status, received_at),
      UPDATE (event_type, payload_hash, processing_status, received_at, processed_at, last_error, checkout_session_id, purchase_order_id)
      ON public.payment_webhook_events TO techlong_sandbox_first_purchase_webhook;
  END IF;
END;
$platform_stripe$;
