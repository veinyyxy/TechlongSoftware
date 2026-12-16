export const FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT = "FirstOpenTenantPrivateSubnetIds";
export const FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT = "FirstOpenPrivateHttpsListenerArn";
export const FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT = "FirstOpenPrivateControlListenerArn";
export const FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT = "FirstOpenTenantPublicSubnetIds";
export const FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT = "FirstOpenSharedHttpsListenerArn";
export const FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT = "FirstOpenSharedControlListenerArn";
export const FIRST_OPEN_SHARED_ALB_ARN_OUTPUT = "FirstOpenSharedAlbArn";
export const FIRST_OPEN_SHARED_ALB_DNS_OUTPUT = "FirstOpenSharedAlbDnsName";
export const FIRST_OPEN_SHARED_ALB_ZONE_OUTPUT = "FirstOpenSharedAlbCanonicalHostedZoneId";
export const FIRST_OPEN_SHARED_ALB_SECURITY_GROUP_OUTPUT = "FirstOpenSharedAlbSecurityGroupId";
export const FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT = "FirstOpenSharedTenantSecurityGroupId";
export const FIRST_OPEN_SHARED_WEB_SECURITY_GROUP_OUTPUT = "FirstOpenPlatformWebSecurityGroupId";
export const FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT = "FirstOpenSharedControlPort";
export const FIRST_OPEN_DIRECT_CONTROL_PORT = 9443;
export const FIRST_OPEN_SHARED_WEB_TARGET_GROUP_OUTPUT = "FirstOpenSharedWebTargetGroupArn";
export const FIRST_OPEN_SHARED_CONTROL_PATH_REGEX = "^/[aA][pP][iI]/[sS][aA][aA][sS](/.*)?$";

export type FirstOpenRdsIngress = Readonly<{
  albArn: string;
  dnsName: string;
  httpsListenerArn: string;
  controlListenerArn: string;
  vpcId: string;
  clusterArn: string;
  public: Readonly<{ albArn: string; dnsName: string; canonicalHostedZoneId: string; httpsListenerArn: string }>;
}>;

type SharedIngressBase = Readonly<{
  albArn: string;
  dnsName: string;
  canonicalHostedZoneId: string;
  httpsListenerArn: string;
  vpcId: string;
  clusterArn: string;
  albSecurityGroupId: string;
  tenantSecurityGroupId: string;
  webTargetGroupArn: string;
}>;

export type FirstOpenDirectIngress = SharedIngressBase & Readonly<{
  topology: "shared-private-management-v1";
  controlPort: typeof FIRST_OPEN_DIRECT_CONTROL_PORT;
  webSecurityGroupId: string;
  controlListenerArn?: never;
}>;

export type FirstOpenSharedIngress = FirstOpenDirectIngress | (SharedIngressBase & Readonly<{
  topology: "shared-public-v1";
  controlListenerArn: string;
  controlPort?: never;
  webSecurityGroupId?: never;
}>);

const albArnPrefix = "arn:aws:elasticloadbalancing:ca-central-1:402010193138:";
const elbDns = /^[a-z0-9][a-z0-9-]{1,127}\.ca-central-1\.elb\.amazonaws\.com$/;
const cellCluster = /^arn:aws:ecs:ca-central-1:402010193138:cluster\/[A-Za-z0-9_-]{1,128}$/;
const vpcId = /^vpc-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const securityGroupId = /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;

function ownsListener(alb: unknown, listener: unknown, arnPrefix = albArnPrefix): boolean {
  if (typeof alb !== "string" || typeof listener !== "string" || !alb.startsWith(arnPrefix + "loadbalancer/")) return false;
  const path = alb.slice((arnPrefix + "loadbalancer/").length);
  const prefix = arnPrefix + "listener/" + path + "/";
  return /^app\/[A-Za-z0-9-]{1,32}\/[a-f0-9]{16}$/.test(path) && listener.startsWith(prefix) && /^[a-f0-9]{16}$/.test(listener.slice(prefix.length));
}

export function isFirstOpenRdsIngress(value: unknown): value is FirstOpenRdsIngress {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<FirstOpenRdsIngress>;
  const business = candidate.public;
  return Boolean(business && typeof business === "object" && !Array.isArray(business) &&
    typeof candidate.dnsName === "string" && elbDns.test(candidate.dnsName) && candidate.dnsName.startsWith("internal-") &&
    typeof business.dnsName === "string" && elbDns.test(business.dnsName) && !business.dnsName.startsWith("internal-") &&
    typeof business.canonicalHostedZoneId === "string" && /^[A-Z0-9]{4,32}$/.test(business.canonicalHostedZoneId) &&
    typeof candidate.vpcId === "string" && vpcId.test(candidate.vpcId) && typeof candidate.clusterArn === "string" && cellCluster.test(candidate.clusterArn) &&
    candidate.albArn !== business.albArn && candidate.httpsListenerArn !== candidate.controlListenerArn &&
    ownsListener(candidate.albArn, candidate.httpsListenerArn) && ownsListener(candidate.albArn, candidate.controlListenerArn) &&
    ownsListener(business.albArn, business.httpsListenerArn));
}

export function isFirstOpenSharedIngress(value: unknown): value is FirstOpenSharedIngress {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<FirstOpenSharedIngress> & { public?: unknown };
  const direct = candidate.topology === "shared-private-management-v1";
  const binding = direct && /^arn:aws:ecs:([a-z]{2}(?:-[a-z]+)+-\d+):(\d{12}):cluster\/[A-Za-z0-9_-]{1,128}$/.exec(candidate.clusterArn ?? "");
  const arnPrefix = binding ? `arn:aws:elasticloadbalancing:${binding[1]}:${binding[2]}:` : albArnPrefix;
  const dns = binding ? new RegExp(`^[a-z0-9][a-z0-9-]{1,127}\\.${binding[1]}\\.elb\\.amazonaws\\.com$`) : elbDns;
  const targetGroup = typeof candidate.webTargetGroupArn === "string" && candidate.webTargetGroupArn.startsWith(arnPrefix);
  return (direct ? Boolean(binding) && !Object.hasOwn(candidate, "controlListenerArn") &&
    candidate.controlPort === FIRST_OPEN_DIRECT_CONTROL_PORT && typeof candidate.webSecurityGroupId === "string" &&
    securityGroupId.test(candidate.webSecurityGroupId) && candidate.webSecurityGroupId !== candidate.tenantSecurityGroupId &&
    candidate.webSecurityGroupId !== candidate.albSecurityGroupId : candidate.topology === "shared-public-v1" &&
    cellCluster.test(candidate.clusterArn ?? "") && candidate.httpsListenerArn !== candidate.controlListenerArn &&
    ownsListener(candidate.albArn, candidate.controlListenerArn)) && !Object.hasOwn(candidate, "public") &&
    typeof candidate.dnsName === "string" && dns.test(candidate.dnsName) && !candidate.dnsName.startsWith("internal-") &&
    typeof candidate.canonicalHostedZoneId === "string" && /^[A-Z0-9]{4,32}$/.test(candidate.canonicalHostedZoneId) &&
    typeof candidate.vpcId === "string" && vpcId.test(candidate.vpcId) &&
    typeof candidate.albSecurityGroupId === "string" && securityGroupId.test(candidate.albSecurityGroupId) &&
    typeof candidate.tenantSecurityGroupId === "string" && securityGroupId.test(candidate.tenantSecurityGroupId) &&
    candidate.albSecurityGroupId !== candidate.tenantSecurityGroupId &&
    targetGroup && /^targetgroup\/[A-Za-z0-9-]{1,32}\/[a-f0-9]{16}$/.test(candidate.webTargetGroupArn!.slice(arnPrefix.length)) &&
    ownsListener(candidate.albArn, candidate.httpsListenerArn, arnPrefix);
}

export function isFirstOpenDirectIngress(value: unknown): value is FirstOpenDirectIngress {
  return isFirstOpenSharedIngress(value) && value.topology === "shared-private-management-v1";
}

const subnetId = /^subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;

function isSubnetPair(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [first, second] = value;
  return typeof first === "string" && typeof second === "string" && first !== second &&
    subnetId.test(first) && subnetId.test(second);
}

export const isFirstOpenRdsPrivateSubnetIds = isSubnetPair;
export const isFirstOpenPublicSubnetIds = isSubnetPair;
