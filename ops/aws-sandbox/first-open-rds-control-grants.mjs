import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const controlDatabaseRoles = Object.freeze({
  web: "techlong_platform_web_acceptance_v1",
  writer: "techlong_saas_first_open_writer",
  reader: "techlong_saas_first_open_reader",
  migrator: "techlong_saas_control_migrator",
  stripeWebhook: "techlong_sandbox_first_purchase_webhook",
});

const publicTable = relation => relation.includes(".") ? relation : `public.${relation}`;
const roleSql = role => `"${role}"`;
const columns = line => line.split(/\s+/);

const reviewRead = {
  app_instances: "id workspace_id product_id tenant_key configuration_snapshot slug status provisioning_source provisioned_at access_url subscription_id template_version_id",
  subscriptions: "id workspace_id product_id status plan_id template_version_id instance_configuration deployment_profile_key current_period_start current_period_end",
  workspaces: "id status",
  deployment_environments: "id key status kind driver apply_enabled region cell_key expected_account_id",
  app_instance_deployments: "id app_instance_id subscription_id environment_id status plan_hash configuration_hash desired_plan mode driver workflow_version cell_key deployment_profile_key artifact_ref",
  deployment_jobs: "id deployment_id lease_expires_at status job_type attempts max_attempts dedupe_key available_at lease_owner lease_token completed_at payload",
  deployment_tenant_resources: "app_instance_id",
  "deployment_release.releases": "id product_id component status document",
};
const paymentRead = {
  subscription_purchase_orders: "id workspace_id product_id plan_id template_version_id subscription_id payment_record_id order_type configuration_snapshot amount currency status provider provider_payment_id completed_at",
  payment_records: "id workspace_id subscription_id status paid_at amount currency provider provider_payment_id",
  users: "id status is_platform_admin",
};
const approvalRead = {
  first_open_executions: "id instance_id job_id deployment_id purchase_order_id release_id artifact_ref review_sha256 approved_by approved_at",
  first_open_execution_events: "execution_id sequence step status at",
};
const childReceiptRead = {
  first_open_executions: "dispatch_kind dispatch_token dispatch_started_at dispatch_outcome dispatch_host_task_arn dispatch_host_task_definition_arn dispatch_child_pid dispatch_child_token_sha256",
};
const completionRead = {
  deployment_jobs: "payload",
  app_instance_deployments: "current_step ready_at control_payload_hash outputs purchase_order_id",
  "deployment_release.instance_state": "instance_id component binding current_release_id revision active_request_id last_evidence",
};

function merge(...projections) {
  const merged = new Map();
  for (const projection of projections) {
    for (const [name, fields] of Object.entries(projection)) {
      const entries = merged.get(name) ?? new Set();
      for (const field of columns(fields)) entries.add(field);
      merged.set(name, entries);
    }
  }
  return Object.fromEntries([...merged].sort(([a], [b]) => a < b ? -1 : 1).map(([name, fields]) => [
    publicTable(name), [...fields].sort(),
  ]));
}

const webDispatchUpdates = "dispatch_started_at dispatch_token dispatch_host_task_arn dispatch_host_task_definition_arn dispatch_outcome dispatch_child_pid dispatch_child_token_sha256 dispatch_child_exit_at dispatch_child_exit_code dispatch_child_exit_signal";
const eventsInsert = "execution_id sequence step status at error_code";
const resourceInsert = "app_instance_id created_by_deployment_id owner_deployment_id generation stable_identity_hash environment_id workspace_id product_id cell_key database_name role_name secret_name runtime_secret_ref ownership_marker lifecycle_status baseline_digest migration_contract evidence_hash evidence last_error created_at updated_at destroyed_at";
const operationFields = "app_instance_id generation epoch stable_identity_hash owner_deployment_id created_by_job_id created_by_attempt intent operation_hash marker state evidence_hash evidence created_at updated_at activated_at completed_at";

// A locking SELECT in PostgreSQL requires UPDATE on at least one column of
// each locked relation. Prefer an existing bookkeeping column and enumerate
// the necessary exceptions. Application predicates scope individual rows.
const webLockColumns = {
  app_instances: "updated_at", app_instance_deployments: "updated_at",
  subscriptions: "updated_at", workspaces: "updated_at", deployment_environments: "updated_at",
  deployment_jobs: "updated_at", ...Object.fromEntries(Object.keys(paymentRead).map(key => [key, "updated_at"])),
  "deployment_release.releases": "id",
};
const workerLockColumns = {
  first_open_executions: "id", subscriptions: "updated_at", workspaces: "updated_at",
  deployment_environments: "updated_at", deployment_environment_capacity_reservations: "reserved_at",
  ...Object.fromEntries(Object.keys(paymentRead).map(key => [key, "updated_at"])),
  "deployment_release.releases": "id", "deployment_release.instance_state": "instance_id",
};

const readerRead = merge(reviewRead, approvalRead, childReceiptRead, completionRead, {
  deployment_environment_bindings: "environment_id worker_role_arn cloudformation_role_arn tenant_stack_parameters status",
  app_instance_template_versions: "id status configuration_schema",
});
const writerRead = merge(reviewRead, paymentRead, approvalRead, childReceiptRead, completionRead, {
  app_instances: "provisioned_at",
  app_instance_deployments: "created_at started_at",
  deployment_environments: "name base_domain policy admission_state",
  deployment_environment_bindings: "environment_id worker_role_arn cloudformation_role_arn tenant_stack_parameters status",
  deployment_cleanup_schedules: "id deployment_id status expires_at provider_schedule_ref confirmed_at",
  deployment_environment_capacity_reservations: "deployment_id environment_id slot",
  deployment_tenant_resources: `${resourceInsert} external_operation_epoch`,
  deployment_tenant_external_operations: operationFields,
  deployment_tenant_resource_events: "id",
  deployment_tenant_external_operation_events: "id",
  deployment_step_runs: "id job_id deployment_id attempt step_key status input_hash output finished_at",
});
const lifecycleApprovalRead = 'binding_version environment_id environment_binding_sha256 approved_scope';

export const writerLifecycleClaimColumns = Object.freeze([...new Set([
  ...writerRead['public.first_open_executions'], ...columns(lifecycleApprovalRead), 'superseded_at',
])].sort());
export const writerLifecycleClaimRead = Object.freeze(Object.fromEntries([
  'app_instances', 'app_instance_deployments', 'deployment_environments', 'deployment_jobs', 'deployment_tenant_resources',
  'payment_records', 'subscription_purchase_orders', 'subscriptions', 'users', 'workspaces',
].map(table => ['public.' + table, writerRead['public.' + table]]).concat(
  [['public.first_open_executions', writerLifecycleClaimColumns]])));

export const stripeRoutineGrants = Object.freeze({
  [controlDatabaseRoles.web]: Object.freeze([
    "reserve(text,text,text,text,text,text,text,integer,text)",
    "attach(text,text,text,text,bigint)", "read_order(text,text)", "read_billing_order(text,text)",
  ]),
  [controlDatabaseRoles.stripeWebhook]: Object.freeze([
    "webhook_order(text)", "complete(text,text,text,text,text,integer,text,text,text,text,text)",
  ]),
});

function loginPrecondition(portable) {
  const roles = Object.values(controlDatabaseRoles).map(name => `'${name}'`).join(", ");
  const loginPredicate = portable ? `rolcanlogin = (rolname <> '${controlDatabaseRoles.migrator}')` : "rolcanlogin";
  return `DO $precondition$
BEGIN
  IF current_database() <> 'techlong_control' OR current_setting('server_version_num')::integer <> 160014 THEN
    RAISE EXCEPTION 'FIRST_OPEN_CONTROL_GRANT_TARGET';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN (${roles}) AND ${loginPredicate}
    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) <> 5 OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid = m.member
      WHERE r.rolname IN (${roles})
    ) THEN RAISE EXCEPTION 'FIRST_OPEN_CONTROL_ROLE_PRECONDITION'; END IF;
END $precondition$`;
}

// The dedicated reader must have no effective write privileges, including any
// grants inherited through PUBLIC or by ownership. The Web baseline is kept
// independently and neither it nor the Stripe definer is replayed here.
const readerGuard = `DO $verify$
BEGIN
  IF has_database_privilege('${controlDatabaseRoles.reader}', current_database(), 'CREATE')
    OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast%'
        AND has_schema_privilege('${controlDatabaseRoles.reader}', n.oid, 'CREATE')
    ) OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast%'
        AND (
          has_table_privilege('${controlDatabaseRoles.reader}', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
          OR has_any_column_privilege('${controlDatabaseRoles.reader}', c.oid, 'INSERT,UPDATE')
        )
    ) OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND has_function_privilege('${controlDatabaseRoles.reader}', p.oid, 'EXECUTE')
    ) THEN RAISE EXCEPTION 'FIRST_OPEN_CONTROL_READER_WRITE_PRIVILEGE'; END IF;
END $verify$`;

const grantColumns = (operation, map, role) => Object.entries(map).map(([table, fields]) =>
  `GRANT ${operation} (${fields.join(", ")}) ON TABLE ${table} TO ${roleSql(role)}`);

function grants(role, { read, insert = {}, update = {} }) {
  return [
    `GRANT CONNECT ON DATABASE techlong_control TO ${roleSql(role)}`,
    `GRANT USAGE ON SCHEMA public, deployment_release TO ${roleSql(role)}`,
    ...grantColumns("SELECT", read, role), ...grantColumns("INSERT", insert, role),
    ...grantColumns("UPDATE", update, role),
  ];
}

export function firstOpenRdsControlGrantPlan({ portable = false, lifecycle = false } = {}) {
  const claimRead = lifecycle ? { ...writerRead, 'public.first_open_executions': writerLifecycleClaimColumns } : writerRead;
  const sql = [
    "BEGIN", "SET LOCAL search_path = pg_catalog", loginPrecondition(portable),
    ...grants(controlDatabaseRoles.web, { read: merge(reviewRead, paymentRead, approvalRead, childReceiptRead, {
      app_instance_deployments: "purchase_order_id",
      first_open_executions: "dispatch_task_arn dispatch_child_exit_at dispatch_child_exit_code dispatch_child_exit_signal",
      first_open_execution_events: "error_code",
    }), insert: merge({
      first_open_executions: `${approvalRead.first_open_executions} dispatch_kind`, first_open_execution_events: eventsInsert,
    }), update: merge(webLockColumns, { first_open_executions: webDispatchUpdates }) }),
    ...grants(controlDatabaseRoles.writer, { read: claimRead, insert: merge({
      first_open_execution_events: eventsInsert,
      deployment_step_runs: "id deployment_id job_id step_key attempt status input_hash output started_at",
      deployment_environment_capacity_reservations: "deployment_id environment_id slot reserved_at",
      deployment_tenant_resources: resourceInsert,
      deployment_tenant_external_operations: operationFields,
      deployment_tenant_resource_events: "id app_instance_id generation deployment_id event_type from_status to_status evidence_hash evidence created_at",
      deployment_tenant_external_operation_events: "id app_instance_id generation epoch deployment_id event_type from_state to_state evidence_hash evidence created_at",
      "deployment_release.instance_state": completionRead["deployment_release.instance_state"],
    }), update: merge(workerLockColumns, {
      deployment_jobs: "status attempts lease_owner lease_token lease_expires_at completed_at updated_at",
      app_instances: "status access_url provisioned_at suspended_at updated_at",
      app_instance_deployments: "status current_step outputs started_at updated_at ready_at control_payload_hash",
      deployment_step_runs: "status output error_code error_message finished_at",
      deployment_tenant_resources: "owner_deployment_id generation ownership_marker lifecycle_status external_operation_epoch runtime_secret_ref baseline_digest migration_contract evidence_hash evidence last_error updated_at destroyed_at",
      deployment_tenant_external_operations: "state completed_at updated_at evidence evidence_hash activated_at",
    }) }),
    ...grants(controlDatabaseRoles.reader, { read: readerRead }),
    ...(portable ? [
      `GRANT SELECT (policy, base_domain) ON public.deployment_environments TO ${roleSql(controlDatabaseRoles.web)}, ${roleSql(controlDatabaseRoles.reader)}`,
      `GRANT SELECT (environment_id, worker_role_arn, cloudformation_role_arn, tenant_stack_parameters, status) ON public.deployment_environment_bindings TO ${roleSql(controlDatabaseRoles.web)}`,
    ] : []),
    readerGuard, "COMMIT",
  ].map(statement => `${statement};`).join("\n");
  return {
    roles: controlDatabaseRoles,
    sql: `${sql}\n`,
    sha256: createHash("sha256").update(`${sql}\n`).digest("hex"),
    stripeRoutineGrants,
    migratorRequires: {
      database: "techlong_control", connect: true, schemaUsage: ["public"],
      tableOwnership: ["public.first_open_executions", "public.first_open_execution_events", "public.schema_migrations"],
      ledger: "Ownership permits ACCESS EXCLUSIVE. The migration only reads filename/checksum and inserts the new filename/checksum/applied_at.",
    },
  };
}

export function firstOpenRdsReleaseDirectoryGrants() {
  return firstOpenRdsControlGrantPlan({ portable: true }).sql.split('\n')
    .filter(line => line.startsWith('GRANT') && /\bdeployment_release\b/.test(line));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 2) {
    process.stderr.write("FIRST_OPEN_CONTROL_GRANTS_ARGUMENTS\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(`${JSON.stringify(firstOpenRdsControlGrantPlan(), null, 2)}\n`);
  }
}
