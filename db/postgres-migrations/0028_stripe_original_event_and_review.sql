ALTER TABLE public.payment_records
  ADD COLUMN IF NOT EXISTS stripe_review_reason text
    CHECK (stripe_review_reason IN ('order_ended', 'checkout_ended', 'checkout_subscription_changed'));

-- Display notes and historical billing records are preserved as written.
DO $roles$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_sandbox_first_purchase_webhook') THEN
    GRANT SELECT (event_type) ON public.payment_webhook_events TO techlong_sandbox_first_purchase_webhook;
    GRANT SELECT (stripe_review_reason), UPDATE (stripe_review_reason)
      ON public.payment_records TO techlong_sandbox_first_purchase_webhook;
  END IF;
END;
$roles$;
