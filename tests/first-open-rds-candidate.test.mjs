import assert from "node:assert/strict";
import test from "node:test";
import { renderFirstOpenRdsCandidate, renderFirstOpenSharedRdsCandidate } from "../ops/aws-sandbox/first-open-rds-candidate.mjs";
import { sharedRdsTenantNames } from "../lib/deployments/execution/first-open-shared-rds.mjs";
import { firstOnboardingExpressNames } from "../lib/deployments/first-onboarding.ts";

function fixture() {
  const target = (vpcId, databaseName, subnetPrefix, applicationSecurityGroups) => ({
    databaseName, instanceClass: "db.t4g.micro", storageGiB: 20, backupRetentionDays: 7, multiAz: false,
    kmsKeyArn: "arn:aws:kms:ca-central-1:402010193138:key/01234567-0123-0123-0123-0123456789ab",
    subnets: ["a", "b"].map((letter, index) => ({ id: `subnet-${subnetPrefix}00000${index + 1}`,
      vpcId, availabilityZone: `ca-central-1${letter}`, routeTableId: `rtb-${subnetPrefix}00000${index + 1}`,
      mapPublicIpOnLaunch: false, ipv4DefaultRoutePresent: false, ipv6DefaultRoutePresent: false })),
    applicationSecurityGroups,
  });
  return {
    control: target("vpc-011dab69fff93972b", "techlong_control", "11",
      { Web: "sg-33000001", Launcher: "sg-33000002", FirstOpenTask: "sg-33000003" }),
    tenant: target("vpc-0136b6ba92a72cbf9", "tenant_fixture_db", "22",
      { TenantApi: "sg-44000001", FirstOpenTask: "sg-33000003" }),
  };
}

test("T4.2 renders two additive private PostgreSQL 16.14 targets under their existing owner stacks", () => {
  const result = renderFirstOpenRdsCandidate(fixture());
  assert.equal(result.installationAuthorized, false);
  assert.equal(result.control.ownerStack, "techlong-sandbox-platform-hosting-v1");
  assert.equal(result.tenant.ownerStack, "techlong-sandbox-cell-sandbox-1");
  for (const [fragment, sourceCount] of [[result.control, 3], [result.tenant, 2]]) {
    const { FirstOpenPostgresDatabase: database, FirstOpenPostgresParameters: parameters } = fragment.Resources;
    assert.equal(database.Type, "AWS::RDS::DBInstance");
    assert.equal(database.DeletionPolicy, "Retain");
    assert.equal(database.UpdateReplacePolicy, "Retain");
    const p = database.Properties;
    assert.deepEqual([p.Engine, p.EngineVersion, p.PubliclyAccessible, p.DeletionProtection, p.StorageEncrypted,
      p.ManageMasterUserPassword, p.MasterUserPassword, p.AutoMinorVersionUpgrade],
    ["postgres", "16.14", false, true, true, true, undefined, false]);
    assert.deepEqual(parameters.Properties.Parameters, { "rds.force_ssl": "1" });
    const ingress = Object.values(fragment.Resources).filter(r => r.Type === "AWS::EC2::SecurityGroupIngress");
    assert.equal(ingress.length, sourceCount);
    assert.ok(ingress.every(r => r.Properties.FromPort === 5432 && r.Properties.ToPort === 5432 &&
      r.Properties.SourceSecurityGroupId && !r.Properties.CidrIp && !r.Properties.CidrIpv6));
  }
  assert.notEqual(result.control.Resources.FirstOpenPostgresDatabase.Properties.DBInstanceIdentifier,
    result.tenant.Resources.FirstOpenPostgresDatabase.Properties.DBInstanceIdentifier);
});

test("T4.2 RDS fragments reject public or unmatched routes, AZs, databases and callers", () => {
  for (const [change, reason] of [
    [input => { input.control.subnets[0].ipv4DefaultRoutePresent = true; }, /PRIVATE_SUBNET_SCOPE/],
    [input => { input.tenant.subnets[0].ipv6DefaultRoutePresent = true; }, /PRIVATE_SUBNET_SCOPE/],
    [input => { input.control.subnets[0].mapPublicIpOnLaunch = true; }, /PRIVATE_SUBNET_SCOPE/],
    [input => { input.control.subnets[0].vpcId = input.tenant.subnets[0].vpcId; }, /PRIVATE_SUBNET_SCOPE/],
    [input => { input.control.subnets[0].availabilityZone = input.control.subnets[1].availabilityZone; }, /PRIVATE_SUBNET_SCOPE/],
    [input => { input.tenant.databaseName = "techlong_control"; }, /RDS_INSTANCE_SCOPE/],
    [input => { input.tenant.applicationSecurityGroups.FirstOpenTask = "sg-44000003"; }, /SPLIT_SCOPE/],
    [input => { input.tenant.applicationSecurityGroups.Web = "sg-44000006"; }, /SECURITY_GROUP_SCOPE/],
  ]) {
    const input = fixture();
    change(input);
    assert.throws(() => renderFirstOpenRdsCandidate(input), reason);
  }
});

const stableIdentityHash = "3a".repeat(32);
const tenant = sharedRdsTenantNames(stableIdentityHash);
function sharedFixture() {
  const { control } = fixture();
  return { vpcId: control.subnets[0].vpcId, subnets: control.subnets, kmsKeyArn: control.kmsKeyArn,
    webGroupId: { "Fn::GetAtt": ["FirstOpenPlatformWebSecurityGroup", "GroupId"] },
    tenantApiGroupId: { "Fn::GetAtt": ["FirstOpenSharedTenantSecurityGroup", "GroupId"] },
    tenantIdentity: { stableIdentityHash, databaseName: tenant.database, roleName: tenant.applicationRole } };
}

test("shared baseline creates one platform-owned PostgreSQL instance and a pair of logical database names", () => {
  const input = sharedFixture();
  const plan = renderFirstOpenSharedRdsCandidate(input);
  assert.equal(plan.installationAuthorized, false);
  assert.equal(plan.databasePlan.installationAuthorized, false);
  assert.equal(plan.platform.ownerStack, "techlong-sandbox-platform-hosting-v1");
  assert.equal(Object.values(plan.platform.Resources).filter(({ Type }) => Type === "AWS::RDS::DBInstance").length, 1);
  const { FirstOpenPostgresDatabase: instance, FirstOpenPostgresParameters: parameters, FirstOpenPostgresSubnetGroup: subnets,
    FirstOpenPostgresSecurityGroup: group, FirstOpenPostgresIngressWeb: web, FirstOpenPostgresIngressTenantApi: api } = plan.platform.Resources;
  assert.deepEqual([instance.Properties.DBInstanceIdentifier, instance.Properties.EngineVersion, instance.Properties.DBInstanceClass,
    instance.Properties.DBName, instance.Properties.AllocatedStorage, instance.Properties.Port, instance.Properties.MultiAZ,
    instance.Properties.PubliclyAccessible, instance.Properties.DeletionProtection, instance.Properties.BackupRetentionPeriod],
  ["techlong-sandbox-control-pg16", "16.14", "db.t4g.micro", "techlong_control", "20", 5432, false, false, true, 1]);
  assert.ok([instance, parameters, subnets, group].every(resource =>
    resource.DeletionPolicy === "Retain" && resource.UpdateReplacePolicy === "Retain"));
  assert.deepEqual(parameters.Properties.Parameters, { "rds.force_ssl": "1" });
  assert.equal(group.Properties.VpcId, input.vpcId);
  assert.deepEqual([web, api].map(resource => resource.Properties), [input.webGroupId, input.tenantApiGroupId].map(source => ({
    GroupId: { "Fn::GetAtt": ["FirstOpenPostgresSecurityGroup", "GroupId"] }, IpProtocol: "tcp", FromPort: 5432,
    ToPort: 5432, SourceSecurityGroupId: source,
  })));
  assert.deepEqual(plan.platform.Outputs.FirstOpenPostgresHost.Value, { "Fn::GetAtt": ["FirstOpenPostgresDatabase", "Endpoint.Address"] });
  assert.equal(plan.platform.Outputs.FirstOpenPostgresControlDatabase.Value, "techlong_control");
  assert.equal(plan.platform.Outputs.FirstOpenPostgresTenantDatabase.Value, tenant.database);
  assert.equal(plan.databasePlan.tenant.database, tenant.database);
});

test("shared RDS plan isolates logical database access and makes the tenant-only withdrawal non-destructive", () => {
  const { databasePlan: plan } = renderFirstOpenSharedRdsCandidate(sharedFixture());
  const provision = plan.installDatabaseBoundary;
  for (const database of [plan.control.database, plan.tenant.database]) {
    assert.ok(provision.includes(`REVOKE CONNECT, TEMPORARY ON DATABASE "${database}" FROM PUBLIC`));
  }
  assert.match(plan.createTenantDatabase.preflightSql, /FIRST_OPEN_SHARED_RDS_DATABASE_OCCUPIED/);
  assert.match(plan.createTenantDatabase.preflightSql, /^BEGIN READ ONLY;/);
  assert.match(plan.createTenantDatabase.sql, /CREATE DATABASE "tenant_[a-f0-9]{16}_db" WITH OWNER "tenant_[a-f0-9]{16}_owner" TEMPLATE template0 ALLOW_CONNECTIONS false/);
  assert.equal(plan.createTenantDatabase.transaction, false);
  assert.ok(provision.includes(`REVOKE ALL PRIVILEGES ON DATABASE "techlong_control" FROM ${plan.tenant.roles.map(name => `"${name}"`).join(", ")}`));
  assert.ok(plan.tenant.roles.every(role => !plan.control.roles.includes(role)));
  assert.match(plan.verifyDatabaseBoundary, /has_database_privilege\(r.oid, 'techlong_control', 'CONNECT'\)/);
  assert.match(plan.verifyDatabaseBoundary, /FIRST_OPEN_SHARED_RDS_CROSS_DATABASE_CONNECT/);
  assert.match(plan.verifyDatabaseBoundary, /^BEGIN READ ONLY;/);
  assert.equal(plan.enablePreparedLogins.requiresApprovedFixedSecretVersions, true);
  assert.equal(plan.withdrawTenant.requiresConfirmedTenantDrain, true);
  const withdraw = plan.withdrawTenant.sql;
  assert.match(withdraw, /FIRST_OPEN_SHARED_RDS_TENANT_NOT_DRAINED/);
  assert.ok(withdraw.includes(`ALTER DATABASE "${tenant.database}" ALLOW_CONNECTIONS false`));
  assert.ok(plan.tenant.roles.every(role => withdraw.includes(`ALTER ROLE "${role}" NOLOGIN`)));
  assert.doesNotMatch(withdraw, /\b(DROP|TRUNCATE|DELETE|UPDATE)\b|\b(?:ALTER|REVOKE|GRANT)\b[^\n]*"techlong_control"/);
  assert.doesNotMatch(withdraw, new RegExp(sharedRdsTenantNames("9c".repeat(32)).database));
});

test("shared RDS rejects public subnets, foreign VPC, invalid source group and alternate tenant identity", () => {
  for (const alter of [
    input => { input.subnets[0].ipv4DefaultRoutePresent = true; },
    input => { input.subnets[0].vpcId = "vpc-00000000"; },
    input => { input.subnets[0].availabilityZone = input.subnets[1].availabilityZone; },
    input => { input.webGroupId["Fn::GetAtt"][0] = "ForeignGroup"; },
    input => { input.tenantApiGroupId = "0.0.0.0/0"; },
    input => { input.tenantIdentity.databaseName = "techlong_control"; },
    input => { input.tenantIdentity.roleName = sharedRdsTenantNames("cd".repeat(32)).applicationRole; },
  ]) {
    const input = sharedFixture();
    alter(input);
    assert.throws(() => renderFirstOpenSharedRdsCandidate(input), /FIRST_OPEN_(?:SHARED_RDS|RDS_)/);
  }
});

test("shared first-open identity matches the frozen names used by the existing held planner", async () => {
  const previous = await firstOnboardingExpressNames({ appInstanceId: "instance_fixture", workspaceId: "workspace_fixture",
    productId: "prd_restaurant_order_system", environmentId: "env_aws_sandbox_ca_central_1", cellKey: "cell-sandbox-1" });
  const input = sharedFixture();
  input.tenantIdentity = { stableIdentityHash: previous.stableIdentity, databaseName: previous.databaseName, roleName: previous.roleName };
  const { databasePlan } = renderFirstOpenSharedRdsCandidate(input);
  assert.equal(databasePlan.tenant.database, previous.databaseName);
  assert.equal(databasePlan.applicationRole, previous.roleName);
});
