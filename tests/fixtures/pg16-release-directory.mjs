// Standalone pg_constraint / pg_get_constraintdef(oid) projections modeled on
// PostgreSQL 16's output, including the reviewed names for multi-column CHECKs.
// Source CHECK expressions are independent of the actual DDL sent to the double.
const releaseDocument = `CHECK (((NOT ((document ->> 'id'::text) IS DISTINCT FROM id)) AND (NOT ((document ->> 'productId'::text) IS DISTINCT FROM product_id)) AND (NOT ((document ->> 'component'::text) IS DISTINCT FROM component)) AND (NOT ((document ->> 'version'::text) IS DISTINCT FROM version))))`
const instanceBinding = `CHECK ((NOT ((binding ->> 'instanceId'::text) IS DISTINCT FROM instance_id)))`
const sourceDocument = `(
  document->>'id' IS NOT DISTINCT FROM id AND
  document->>'productId' IS NOT DISTINCT FROM product_id AND
  document->>'component' IS NOT DISTINCT FROM component AND
  document->>'version' IS NOT DISTINCT FROM version)`
const sourceBinding = `(binding->>'instanceId' IS NOT DISTINCT FROM instance_id)`
const releaseStatuses = ['candidate', 'ecr_verified', 'revoked']
const requestStatuses = ['AWAITING_APPROVAL', 'CLAIMED', 'CHANGE_SET_CREATED', 'EXECUTING', 'VERIFYING',
  'SUCCEEDED', 'RECONCILIATION_REQUIRED', 'NO_CHANGE', 'BLOCKED', 'BLOCKED_RESTORE_REQUIRED', 'EXPIRED',
  'REJECTED_CHANGE_SET', 'FAILED_ROLLED_BACK_VERIFIED', 'FAILED_NEEDS_INSPECTION']
const statusList = (states, cast = '') => states.map(state => `'${state}'${cast}`).join(', ')
const pgStatus = states => `CHECK ((status = ANY (ARRAY[${statusList(states, '::text')}])))`
const sourceStatus = states => `(status IN (${statusList(states)}))`
const sourceChecks = {
  releases_component_check: "(component = 'tenant_api')",
  releases_status_check: sourceStatus(releaseStatuses),
  releases_document_check: sourceDocument,
  instance_state_component_check: "(component = 'tenant_api')",
  instance_state_binding_check: sourceBinding,
  instance_state_revision_check: '(revision >= 0)',
  requests_plan_sha256_check: "(plan_sha256 ~ '^[a-f0-9]{64}$')",
  requests_status_check: sourceStatus(requestStatuses),
}
const keys = [
  ['releases', 'releases_pkey', 'p', ['id'], 'PRIMARY KEY (id)'],
  ['releases', 'releases_product_id_component_version_key', 'u', ['product_id', 'component', 'version'], 'UNIQUE (product_id, component, version)'],
  ['releases', 'releases_component_check', 'c', ['component'], `CHECK ((component = 'tenant_api'::text))`],
  ['releases', 'releases_status_check', 'c', ['status'], pgStatus(releaseStatuses)],
  ['releases', 'releases_document_check', 'c', ['id', 'product_id', 'component', 'version', 'document'], releaseDocument],
  ['instance_state', 'instance_state_pkey', 'p', ['instance_id'], 'PRIMARY KEY (instance_id)'],
  ['instance_state', 'instance_state_component_check', 'c', ['component'], `CHECK ((component = 'tenant_api'::text))`],
  ['instance_state', 'instance_state_binding_check', 'c', ['instance_id', 'binding'], instanceBinding],
  ['instance_state', 'instance_state_revision_check', 'c', ['revision'], 'CHECK ((revision >= 0))'],
  ['instance_state', 'instance_state_current_release_id_fkey', 'f', ['current_release_id'], 'FOREIGN KEY (current_release_id) REFERENCES deployment_release.releases(id)'],
  ['instance_state', 'active_request_fk', 'f', ['active_request_id'], 'FOREIGN KEY (active_request_id) REFERENCES deployment_release.requests(id)'],
  ['requests', 'requests_pkey', 'p', ['id'], 'PRIMARY KEY (id)'],
  ['requests', 'requests_instance_id_fkey', 'f', ['instance_id'], 'FOREIGN KEY (instance_id) REFERENCES deployment_release.instance_state(instance_id)'],
  ['requests', 'requests_target_release_id_fkey', 'f', ['target_release_id'], 'FOREIGN KEY (target_release_id) REFERENCES deployment_release.releases(id)'],
  ['requests', 'requests_plan_sha256_check', 'c', ['plan_sha256'], `CHECK ((plan_sha256 ~ '^[a-f0-9]{64}$'::text))`],
  ['requests', 'requests_status_check', 'c', ['status'], pgStatus(requestStatuses)],
]

export function pg16ReleaseConstraints({ names = 'explicit', expression = 'pg16' } = {}) {
  const automatic = { releases_document_check: 'releases_check', instance_state_binding_check: 'instance_state_check' }
  return keys.map(([relation, name, kind, columns, definition]) => ({ relation, kind, valid: true, columns: [...columns],
    name: (names === 'automatic' && automatic[name]) || name,
    definition: expression === 'source' && kind === 'c' ? sourceChecks[name] : definition,
  }))
}
