import { FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE, FIRST_OPEN_SHARED_RDS_INSTANCE_ID } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { renderFirstOpenSharedDatabasePlan } from "./first-open-shared-rds-databases.mjs";

const account = "402010193138";
const region = "ca-central-1";
const id = kind => new RegExp(`^${kind}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`);
const availabilityZone = /^ca-central-1[a-z]$/;
const kmsKey = new RegExp(`^arn:aws:kms:${region}:${account}:key/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`);

const scopes = {
  control: { ownerStack: "techlong-sandbox-platform-hosting-v1", vpcId: "vpc-011dab69fff93972b",
    instanceId: "techlong-sandbox-control-pg16", database: /^techlong_control$/,
    sources: ["Web", "Launcher", "FirstOpenTask"] },
  tenant: { ownerStack: "techlong-sandbox-cell-sandbox-1", vpcId: "vpc-0136b6ba92a72cbf9",
    instanceId: "techlong-sandbox-tenant-pg16", database: /^tenant_[a-z0-9]{1,16}_db$/,
    sources: ["TenantApi", "FirstOpenTask"] },
};

function checkedSubnets(items, expectedVpc) {
  if (!Array.isArray(items) || items.length < 2 ||
      new Set(items.map(item => item?.id)).size !== items.length ||
      new Set(items.map(item => item?.availabilityZone)).size !== items.length ||
      items.some(item => !item || !id("subnet").test(item.id) || !id("rtb").test(item.routeTableId) ||
        item.vpcId !== expectedVpc || !availabilityZone.test(item.availabilityZone) ||
        item.mapPublicIpOnLaunch !== false || item.ipv4DefaultRoutePresent !== false || item.ipv6DefaultRoutePresent !== false)) {
    throw Error("FIRST_OPEN_RDS_PRIVATE_SUBNET_SCOPE");
  }
  return items.map(item => item.id);
}

function render(scope, target, sourceAllowed = value => typeof value === "string" && id("sg").test(value), resolveSubnets = checkedSubnets) {
  if (!target || !/^db\.[a-z][a-z0-9]*\.[a-z0-9]+$/.test(target.instanceClass) ||
      !scope.database.test(target.databaseName) ||
      !Number.isSafeInteger(target.storageGiB) || target.storageGiB < 20 || target.storageGiB > 65_536 ||
      !Number.isSafeInteger(target.backupRetentionDays) || target.backupRetentionDays < 1 || target.backupRetentionDays > 35 ||
      typeof target.multiAz !== "boolean" || !(scope.nativeEncryption === true || (scope.kmsKey ?? kmsKey).test(target.kmsKeyArn))) throw Error("FIRST_OPEN_RDS_INSTANCE_SCOPE");
  const SubnetIds = resolveSubnets(target.subnets, scope.vpcId);
  const sources = target.applicationSecurityGroups;
  if (!sources || Object.keys(sources).length !== scope.sources.length ||
      !scope.sources.every(name => sourceAllowed(sources[name], name)) ||
      new Set(Object.values(sources).map(value => JSON.stringify(value))).size !== scope.sources.length) {
    throw Error("FIRST_OPEN_RDS_SECURITY_GROUP_SCOPE");
  }
  const ingress = Object.fromEntries(scope.sources.map(name => [`FirstOpenPostgresIngress${name}`, {
    Type: "AWS::EC2::SecurityGroupIngress",
    Properties: { GroupId: { "Fn::GetAtt": ["FirstOpenPostgresSecurityGroup", "GroupId"] },
      IpProtocol: "tcp", FromPort: 5432, ToPort: 5432, SourceSecurityGroupId: sources[name] },
  }]));
  return {
    ownerStack: scope.ownerStack,
    Resources: {
      FirstOpenPostgresSubnetGroup: { Type: "AWS::RDS::DBSubnetGroup",
        Properties: { DBSubnetGroupDescription: "First-open private PostgreSQL target", SubnetIds } },
      FirstOpenPostgresSecurityGroup: { Type: "AWS::EC2::SecurityGroup",
        Properties: { GroupDescription: "PostgreSQL from the reviewed first-open callers", VpcId: scope.vpcId } },
      ...ingress,
      FirstOpenPostgresParameters: { Type: "AWS::RDS::DBParameterGroup",
        Properties: { Description: "Require TLS for the PostgreSQL 16 first-open target", Family: "postgres16",
          Parameters: { "rds.force_ssl": "1" } } },
      FirstOpenPostgresDatabase: {
        Type: "AWS::RDS::DBInstance", DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain",
        Properties: { DBInstanceIdentifier: scope.instanceId, DBName: target.databaseName, Engine: "postgres", EngineVersion: "16.14",
          AutoMinorVersionUpgrade: false, DBInstanceClass: target.instanceClass, Port: 5432, NetworkType: "IPV4",
          PubliclyAccessible: false, DeletionProtection: true, StorageEncrypted: true,
          ...(!scope.nativeEncryption && { KmsKeyId: target.kmsKeyArn }),
          StorageType: "gp3", AllocatedStorage: String(target.storageGiB), BackupRetentionPeriod: target.backupRetentionDays,
          MultiAZ: target.multiAz, DBSubnetGroupName: { Ref: "FirstOpenPostgresSubnetGroup" },
          DBParameterGroupName: { Ref: "FirstOpenPostgresParameters" },
          VPCSecurityGroups: [{ "Fn::GetAtt": ["FirstOpenPostgresSecurityGroup", "GroupId"] }],
          MasterUsername: "techlongadmin", ManageMasterUserPassword: true, EnableIAMDatabaseAuthentication: false },
      },
    },
    Outputs: {
      FirstOpenPostgresHost: { Value: { "Fn::GetAtt": ["FirstOpenPostgresDatabase", "Endpoint.Address"] } },
      FirstOpenPostgresResourceId: { Value: { "Fn::GetAtt": ["FirstOpenPostgresDatabase", "DbiResourceId"] } },
    },
  };
}

function retainDatabaseDependencies({ Resources }) {
  for (const logicalId of ["FirstOpenPostgresSubnetGroup", "FirstOpenPostgresSecurityGroup", "FirstOpenPostgresParameters"]) {
    Object.assign(Resources[logicalId], { DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain" });
  }
  // Suppress AWS's implicit allow-all egress; PostgreSQL replies are stateful.
  Resources.FirstOpenPostgresSecurityGroup.Properties.SecurityGroupEgress =
    [{ IpProtocol: "tcp", FromPort: 1, ToPort: 1, CidrIp: "127.0.0.1/32" }];
}

/** Render only additive fragments. Callers supply reviewed network facts and compare each to the fresh Original before installation. */
export function renderFirstOpenRdsCandidate({ control, tenant } = {}) {
  const controlFragment = render(scopes.control, control);
  const tenantFragment = render(scopes.tenant, tenant);
  if (control.applicationSecurityGroups.FirstOpenTask !== tenant.applicationSecurityGroups.FirstOpenTask ||
      tenant.subnets.some(subnet => control.subnets.some(other => other.id === subnet.id))) {
    throw Error("FIRST_OPEN_RDS_SPLIT_SCOPE");
  }
  return { installationAuthorized: false, control: controlFragment, tenant: tenantFragment };
}

/** Web child and parent share the same source group. The stopped legacy path keeps its historical renderer. */
export function renderFirstOpenWebRdsCandidate({ control, tenant, webGroupId, tenantApiGroupId } = {}) {
  if (!id("sg").test(webGroupId) || !id("sg").test(tenantApiGroupId) || webGroupId === tenantApiGroupId ||
      [control, tenant].some(target => !target || target.instanceClass !== "db.t4g.micro" ||
        target.storageGiB !== 20 || target.backupRetentionDays !== 1 || target.multiAz !== false)) {
    throw Error("FIRST_OPEN_WEB_RDS_SCOPE");
  }
  const controlFragment = render({ ...scopes.control, sources: ["Web"] }, {
    ...control, applicationSecurityGroups: { Web: webGroupId },
  });
  const tenantFragment = render({ ...scopes.tenant, sources: ["TenantApi", "Web"] }, {
    ...tenant, applicationSecurityGroups: { TenantApi: tenantApiGroupId, Web: webGroupId },
  });
  if (tenant.subnets.some(subnet => control.subnets.some(other => other.id === subnet.id))) throw Error("FIRST_OPEN_RDS_SPLIT_SCOPE");
  [controlFragment, tenantFragment].forEach(retainDatabaseDependencies);
  return { installationAuthorized: false, control: controlFragment, tenant: tenantFragment };
}
const sharedSourceLogicalIds = { Web: "FirstOpenPlatformWebSecurityGroup", TenantApi: "FirstOpenSharedTenantSecurityGroup" };
function sharedSourceAllowed(value, role) {
  if (typeof value === "string") return id("sg").test(value);
  const ref = value?.["Fn::GetAtt"];
  return value && Object.keys(value).length === 1 && Array.isArray(ref) && ref.length === 2 &&
    ref[0] === sharedSourceLogicalIds[role] && ref[1] === "GroupId";
}

function checkedSharedSubnets(items, expectedVpc) {
  const dedicated = ["FirstOpenSharedRdsSubnetA", "FirstOpenSharedRdsSubnetB"];
  if (items.length === dedicated.length && dedicated.every((logicalId, index) => {
    const item = items[index];
    return item && Object.keys(item).length === 1 && item.Ref === logicalId;
  })) return items;
  return checkedSubnets(items, expectedVpc);
}

/** Platform is the only stack with database resources. The Cell and tenant
 * consume pointers; a PostgreSQL operator handles the second logical database. */
export function renderFirstOpenSharedRdsCandidate({ vpcId, subnets, kmsKeyArn, tenantIdentity, webGroupId, tenantApiGroupId,
  deferTenant = false, deploymentTarget } = {}) {
  if (typeof vpcId !== "string" || !id("vpc").test(vpcId) || !Array.isArray(subnets) || subnets.length !== 2) {
    throw Error("FIRST_OPEN_SHARED_RDS_VPC_SCOPE");
  }
  const instanceId = deploymentTarget?.rds.identifier ?? FIRST_OPEN_SHARED_RDS_INSTANCE_ID;
  const databasePlan = deferTenant && tenantIdentity === undefined
    ? Object.freeze({ installationAuthorized: false, dbInstanceIdentifier: instanceId,
      control: Object.freeze({ database: FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE }), tenant: null })
    : renderFirstOpenSharedDatabasePlan(tenantIdentity);
  const key = deploymentTarget?.rds.kmsKeyArn;
  const platform = render({ ...scopes.control, vpcId, instanceId, ...(deploymentTarget && {
    ownerStack: deploymentTarget.names.platform, kmsKey: new RegExp('^' + key + '$'),
    nativeEncryption: deploymentTarget.rds.kmsMode === 'aws-managed-default',
  }),
    sources: ["Web", "TenantApi"] }, {
    subnets, kmsKeyArn, instanceClass: "db.t4g.micro", databaseName: FIRST_OPEN_SHARED_RDS_CONTROL_DATABASE,
    storageGiB: 20, backupRetentionDays: 1, multiAz: false,
    applicationSecurityGroups: { Web: webGroupId, TenantApi: tenantApiGroupId },
  }, sharedSourceAllowed, checkedSharedSubnets);
  retainDatabaseDependencies(platform);
  Object.assign(platform.Outputs, {
    FirstOpenPostgresPort: { Value: { "Fn::GetAtt": ["FirstOpenPostgresDatabase", "Endpoint.Port"] } },
    FirstOpenPostgresInstanceIdentifier: { Value: { Ref: "FirstOpenPostgresDatabase" } },
    FirstOpenPostgresControlDatabase: { Value: databasePlan.control.database },
    ...(!deferTenant && { FirstOpenPostgresTenantDatabase: { Value: databasePlan.tenant.database } }),
  });
  return { installationAuthorized: false, platform, databasePlan };
}
