DROP INDEX IF EXISTS public.subscription_purchase_orders_subscription_unique;
CREATE UNIQUE INDEX subscription_purchase_orders_subscription_unique
  ON public.subscription_purchase_orders (subscription_id)
  WHERE order_type = 'new_subscription';

ALTER TABLE public.payment_records
  ADD COLUMN IF NOT EXISTS stripe_subscription_snapshot text,
  ADD COLUMN IF NOT EXISTS stripe_period_start bigint,
  ADD COLUMN IF NOT EXISTS stripe_period_end bigint;

-- Invoker rights. A failed check aborts both an interactive RDS transaction
-- and a Neon HTTP transaction batch before either can commit.
CREATE FUNCTION public.require_stripe_billing_write(p_valid boolean)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $settlement$
BEGIN
  IF p_valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'STRIPE_BILLING_WRITE_MISMATCH';
  END IF;
  RETURN true;
END;
$settlement$;

DO $roles$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_platform_web_acceptance_v1') THEN
    GRANT INSERT (stripe_subscription_snapshot) ON public.payment_records TO techlong_platform_web_acceptance_v1;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_sandbox_first_purchase_webhook') THEN
    GRANT SELECT (stripe_subscription_snapshot, stripe_period_start, stripe_period_end),
      UPDATE (stripe_period_start, stripe_period_end) ON public.payment_records TO techlong_sandbox_first_purchase_webhook;
  END IF;
END;
$roles$;
