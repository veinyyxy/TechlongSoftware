// The control worker and the hosted Web use the same fixture and in-flight predicates.
export const platformStripeDrainSql = `WITH verified_acceptance AS (
      SELECT o.id FROM public.subscription_purchase_orders o
      JOIN public.payment_records p ON p.id = o.payment_record_id AND p.workspace_id = o.workspace_id
      JOIN public.workspaces w ON w.id = o.workspace_id
      JOIN public.users u ON u.id = w.owner_id
      JOIN public.workspace_members m ON m.workspace_id = w.id AND m.user_id = u.id AND m.role = 'owner'
      WHERE o.id = $1 AND o.workspace_id = $2 AND p.id = $3 AND u.id = $4 AND u.email = $5
        AND u.status = 'active' AND u.is_platform_admin = 0
        AND o.created_by_user_id = u.id AND p.recorded_by_user_id = u.id
        AND o.amount = $6 AND p.amount = o.amount AND o.currency = $7 AND p.currency = o.currency
        AND o.status = 'draft' AND o.order_type = 'new_subscription' AND o.provider IN ('manual','stripe')
        AND o.subscription_id IS NULL AND o.renewal_subscription_id IS NULL AND o.checkout_url IS NULL
        AND o.provider_session_id IS NULL AND o.provider_payment_id IS NULL AND o.completed_at IS NULL
        AND p.provider = 'manual' AND p.payment_method = 'manual' AND p.status = 'pending'
        AND p.provider_payment_id IS NULL AND p.provider_event_id IS NULL AND p.subscription_id IS NULL AND p.paid_at IS NULL
        AND coalesce(p.reference, '') !~ '^cs_'
        AND NOT EXISTS (SELECT 1 FROM public.payment_checkout_sessions c WHERE c.payment_record_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM public.payment_webhook_events e WHERE e.purchase_order_id = o.id)
    ) SELECT
      EXISTS (SELECT 1 FROM verified_acceptance) AS "acceptanceVerified",
      (SELECT count(*)::int FROM public.subscription_purchase_orders o
        WHERE o.provider = 'stripe' AND o.status IN ('draft','checkout_pending')
          AND NOT EXISTS (SELECT 1 FROM verified_acceptance a WHERE a.id = o.id)) AS "purchaseOrders",
      (SELECT count(*)::int FROM public.payment_checkout_sessions WHERE provider = 'stripe' AND status IN ('creating','open')) AS "checkouts",
      (SELECT count(*)::int FROM public.payment_webhook_events WHERE provider = 'stripe' AND processing_status IN ('pending','failed')) AS "webhooks"`

export const platformStripeDrainColumns = {
  users: ['email', 'status', 'is_platform_admin'],
  workspaces: ['owner_id'],
  workspace_members: ['workspace_id', 'user_id', 'role'],
  payment_records: ['recorded_by_user_id', 'payment_method', 'paid_at', 'reference'],
}
