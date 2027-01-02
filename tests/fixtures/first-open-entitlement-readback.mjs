import assert from 'node:assert/strict';

export const entitlementReadbackSql = `SELECT e.workspace_id, e.product_id, e.current_subscription_id, e.app_instance_id, e.status,
  s.workspace_id AS subscription_workspace, s.product_id AS subscription_product, s.status AS subscription_status,
  (s.current_period_start <= a.provisioned_at AND a.provisioned_at < s.current_period_end) AS subscription_current_at_activation,
  a.workspace_id AS instance_workspace, a.product_id AS instance_product, a.subscription_id AS instance_subscription,
  a.status AS instance_status, x.id AS execution_id, x.instance_id AS execution_instance, j.status AS execution_status,
  d.status AS deployment_status, v.status AS confirmation_status, r.revision AS release_revision,
  (a.provisioned_at = d.ready_at AND d.ready_at = j.completed_at) AS atomic_timestamps_match
  FROM public.workspace_product_entitlements e
  LEFT JOIN public.subscriptions s ON s.id = e.current_subscription_id
  LEFT JOIN public.app_instances a ON a.id = e.app_instance_id
  LEFT JOIN public.first_open_executions x ON x.instance_id = a.id AND x.id = $3
  LEFT JOIN public.deployment_jobs j ON j.id = x.job_id AND j.deployment_id = x.deployment_id
  LEFT JOIN public.app_instance_deployments d ON d.id = x.deployment_id AND d.app_instance_id = a.id
  LEFT JOIN deployment_release.instance_state r ON r.instance_id = a.id AND r.current_release_id = x.release_id
  LEFT JOIN public.first_open_execution_events v ON v.execution_id = x.id AND v.step = 'activation' AND v.status = 'completed'
  WHERE (e.workspace_id = $1 AND e.product_id = $2) OR e.app_instance_id = $4`;

export async function readBackActivatedEntitlement(connect, expected) {
  const connection = await connect();
  try {
    const { rows } = await connection.query(entitlementReadbackSql, [expected.workspace, expected.product, expected.execution, expected.instance]);
    assert.equal(rows.filter(row => row.workspace_id === expected.workspace && row.product_id === expected.product).length,
      1, 'B15 expected exactly one entitlement for the workspace and product');
    assert.equal(rows.filter(row => row.app_instance_id === expected.instance).length,
      1, 'B15 expected exactly one entitlement for the instance');
    assert.equal(rows.length, 1, 'B15 both lookups must identify the same committed entitlement');
    const [row] = rows;
    assert.deepEqual(row, {
      workspace_id: expected.workspace, product_id: expected.product, current_subscription_id: expected.subscription,
      app_instance_id: expected.instance, status: 'pending', subscription_workspace: expected.workspace,
      subscription_product: expected.product, subscription_status: 'active', subscription_current_at_activation: true, instance_workspace: expected.workspace,
      instance_product: expected.product, instance_subscription: expected.subscription, instance_status: 'active',
      execution_id: expected.execution, execution_instance: expected.instance, execution_status: 'succeeded', deployment_status: 'ready',
      confirmation_status: 'completed', release_revision: 0, atomic_timestamps_match: true,
    }, 'B15 committed entitlement, subscription, instance and execution must agree');
    return row;
  } finally { connection.release(); }
}

export const readbackFaults = {
  'deleted entitlement': (state, { entitlement }) => { state.entitlements = state.entitlements.filter(row => row !== entitlement); },
  'replaced subscription': (_state, { entitlement }) => { entitlement.current_subscription_id = 'sub_missing'; },
  'other workspace subscription': (state, { entitlement, subscription }) => {
    entitlement.current_subscription_id = 'sub_other_workspace';
    state.subscriptions.push({ ...subscription, id: 'sub_other_workspace', workspace_id: 'wsp_other' });
  },
  'other product subscription': (state, { entitlement, subscription }) => {
    entitlement.current_subscription_id = 'sub_other_product';
    state.subscriptions.push({ ...subscription, id: 'sub_other_product', product_id: 'prd_other' });
  },
  'replaced instance': (_state, { entitlement }) => { entitlement.app_instance_id = 'app_missing'; },
  'other workspace instance': (state, { entitlement, instance }) => {
    entitlement.app_instance_id = 'app_other_workspace';
    state.instances.push({ ...instance, id: 'app_other_workspace', workspace_id: 'wsp_other' });
  },
  'wrong entitlement state': (_state, { entitlement }) => { entitlement.status = 'ended'; },
  'expired subscription': (_state, { subscription, instance }) => { subscription.current_period_end = instance.provisioned_at; },
  'unactivated instance': (_state, { instance }) => { instance.status = 'pending'; },
  'query failure': () => { throw Error('OFFLINE_ENTITLEMENT_READBACK_CONNECTION'); },
  'incomplete query projection': null,
  'same scope and instance duplicate': (state, { entitlement }) => duplicate(state, entitlement),
  'same scope different instance': (state, { entitlement, instance }) => {
    duplicate(state, entitlement, { app_instance_id: 'app_second' });
    state.instances.push({ ...instance, id: 'app_second' });
  },
  'same scope different subscription': (state, { entitlement, subscription }) => {
    duplicate(state, entitlement, { current_subscription_id: 'sub_second' });
    state.subscriptions.push({ ...subscription, id: 'sub_second' });
  },
  'same scope null instance': (state, { entitlement }) => duplicate(state, entitlement, { app_instance_id: null }),
  'same instance different workspace and product': (state, { entitlement }) => {
    duplicate(state, entitlement, { workspace_id: 'wsp_outside', product_id: 'prd_outside' });
  },
  'unjoinable scope duplicate': (state, { entitlement }) => {
    duplicate(state, entitlement, { current_subscription_id: 'sub_missing', app_instance_id: 'app_missing' });
  },
  'duplicate with unchanged paid fields': (state, { entitlement }) => duplicate(state, entitlement, { status: 'active' }),
  'two wire rows': null,
  'duplicate filtered by activation join': (state, { entitlement, instance }) => {
    duplicate(state, entitlement, { app_instance_id: 'app_unactivated' });
    state.instances.push({ ...instance, id: 'app_unactivated', status: 'pending', provisioned_at: null });
  },
};

function duplicate(state, entitlement, changes = {}) {
  state.entitlements.push({ ...entitlement, id: 'ent_duplicate_readback', ...changes });
}
