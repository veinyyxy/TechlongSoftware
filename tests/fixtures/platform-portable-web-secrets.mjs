import assert from 'node:assert/strict';

export function portableWebInjectedSecrets(variables, secretNames) {
  if (variables.TECHLONG_PLATFORM_FIRST_PURCHASE !== 'enabled-v1') return {};
  const host = variables.TECHLONG_SAAS_CONTROL_RDS_HOST;
  const url = role => `postgresql://${role}:synthetic-${role}@${host}/techlong_control?sslmode=verify-full`;
  const keys = {
    STRIPE_SECRET_KEY: `sk_${variables.TECHLONG_PLATFORM_STRIPE_MODE}_synthetic_hosted_fixture`,
    STRIPE_WEBHOOK_SECRET: 'whsec_synthetic_hosted_fixture',
    TECHLONG_SAAS_CONTROL_RDS_URL: url('techlong_platform_web_acceptance_v1'),
    TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB: url('techlong_sandbox_first_purchase_webhook'),
  };
  if (variables.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED === 'true') {
    keys.TECHLONG_FIRST_OPEN_CONTROL_WRITE_RDS_URL = url('techlong_saas_first_open_writer');
    keys.TECHLONG_FIRST_OPEN_CONTROL_READ_RDS_URL = url('techlong_saas_first_open_reader');
  }
  assert.ok(Object.keys(keys).every(name => secretNames.includes(name)));
  // The task agent supplies these platform markers alongside the pinned values.
  return { ...keys, AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE',
    ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/offline-fixture' };
}
