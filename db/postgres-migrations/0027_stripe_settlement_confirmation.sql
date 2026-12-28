ALTER TABLE public.payment_records
  ADD COLUMN IF NOT EXISTS stripe_settlement_confirmation text;

-- Leave historical rows unconfirmed until their settlement is verified independently.
DO $roles$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_sandbox_first_purchase_webhook') THEN
    GRANT SELECT (stripe_settlement_confirmation), UPDATE (stripe_settlement_confirmation)
      ON public.payment_records TO techlong_sandbox_first_purchase_webhook;
  END IF;
END;
$roles$;
