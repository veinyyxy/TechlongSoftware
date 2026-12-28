ALTER TABLE public.payment_records
  ADD COLUMN IF NOT EXISTS stripe_original_event_sha256 text
    CHECK (stripe_original_event_sha256 ~ '^[0-9a-f]{64}$');

-- The scoped purchase function is unchanged. Only its first accepted write
-- seals the signed arguments, in the same transaction as the payment.
CREATE FUNCTION public.complete_portable_stripe_purchase(
  p_event text, p_event_type text, p_order text, p_session text, p_intent text,
  p_amount int, p_currency text, p_payload_hash text, p_plan text, p_release text, p_image text
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $purchase$
DECLARE
  outcome text;
BEGIN
  outcome := platform_first_purchase.complete(
    p_event, p_event_type, p_order, p_session, p_intent,
    p_amount, p_currency, p_payload_hash, p_plan, p_release, p_image);
  IF outcome = 'accepted' THEN
    UPDATE public.payment_records p
      SET stripe_original_event_sha256 = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        'stripe-original-payment/v1:' || p_event || ':' || p_event_type || ':' || p_payload_hash, 'UTF8')), 'hex')
      FROM public.subscription_purchase_orders o
      WHERE o.id = p_order AND o.status = 'paid' AND o.provider = 'stripe'
        AND o.provider_session_id = p_session AND o.provider_payment_id = p_intent
        AND p.id = o.payment_record_id AND p.workspace_id = o.workspace_id
        AND p.status = 'paid' AND p.provider = 'stripe' AND p.provider_event_id = p_event
        AND p.provider_payment_id = p_intent AND p.stripe_original_event_sha256 IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Stripe first-purchase binding was not recorded';
    END IF;
  END IF;
  RETURN outcome;
END;
$purchase$;

REVOKE ALL ON FUNCTION public.complete_portable_stripe_purchase(text,text,text,text,text,int,text,text,text,text,text)
  FROM PUBLIC;

DO $roles$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'techlong_sandbox_first_purchase_webhook') THEN
    GRANT SELECT (stripe_original_event_sha256), UPDATE (stripe_original_event_sha256)
      ON public.payment_records TO techlong_sandbox_first_purchase_webhook;
    GRANT EXECUTE ON FUNCTION public.complete_portable_stripe_purchase(text,text,text,text,text,int,text,text,text,text,text)
      TO techlong_sandbox_first_purchase_webhook;
  END IF;
END;
$roles$;
