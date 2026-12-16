const digest = "a".repeat(64);
const token = "b".repeat(32);
const physicalId = "12345678-2345-3456-4567-567890abcdef";

export function firstOpenTestEnvironment(account, region, label, domain) {
  const elb = `arn:aws:elasticloadbalancing:${region}:${account}:`;
  const cluster = `arn:aws:ecs:${region}:${account}:cluster/`;
  const ecr = `${account}.dkr.ecr.${region}.amazonaws.com`;
  const roles = `arn:aws:iam::${account}:role/`;
  const stack = `arn:aws:cloudformation:${region}:${account}:stack/`;
  const elbPath = `app/${label}-public/0123456789abcdef`;
  return {
    version: "techlong/first-open-environment/v1", account, region,
    environmentId: `env_${label}`, environmentKey: label, cellKey: `${label}-cell`, platformHost: `web.${domain}`, tenantDomain: `tenant.${domain}`,
    hostedZoneId: "ZABCDE123", platformStackId: `${stack}${label}-platform/${physicalId}`, cellStackId: `${stack}${label}-cell/${physicalId}`,
    tenantStackPrefix: `${label}-`, platformRepository: `${ecr}/${label}-platform`, tenantRepository: `${ecr}/${label}-api`,
    tenantImage: `${ecr}/${label}-api@sha256:${digest}`, webClusterArn: cluster + label + "-web",
    webTaskFamily: label + "-platform-web", webRoleArn: roles + label + "-Web",
    provisionerRoleArn: roles + label + "-Provisioner", cloudFormationRoleArn: roles + label + "-CloudFormation",
    tenantExecutionRoleArn: roles + label + "-TaskExecution",
    cleanupCallerArn: roles + label + "-Cleanup", ownershipTableArn: `arn:aws:dynamodb:${region}:${account}:table/${label}-coordination`,
    baselineBucket: label + "-baselines", mediaBucket: label + "-media", tenantMediaRolePrefix: label + "-Files-",
    controlPublicKey: { arn: `arn:aws:secretsmanager:${region}:${account}:secret:${label}/control-public-ABC001`, versionId: token },
    rds: { identifier: label + "-db", host: `${label}-db.abcdefghijk1.${region}.rds.amazonaws.com`, resourceId: "db-A0123456789ABCDEFGH" },
    ingress: { topology: "shared-private-management-v1", albArn: elb + "loadbalancer/" + elbPath,
      dnsName: `${label}-000001.${region}.elb.amazonaws.com`, canonicalHostedZoneId: "ZABCDEF123",
      vpcId: "vpc-1234567890abcdef0", clusterArn: cluster + label + "-cell", httpsListenerArn: elb + "listener/" + elbPath + "/fedcba9876543210",
      albSecurityGroupId: "sg-1234567890abcdef0", webSecurityGroupId: "sg-1234567890abcdef1", tenantSecurityGroupId: "sg-1234567890abcdef2",
      webTargetGroupArn: elb + "targetgroup/web/0123456789abcdef", controlPort: 9443 },
  };
}
