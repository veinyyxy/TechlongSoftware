import { createHash } from "node:crypto";
import { canonical, hash, references } from "../temporary-idle/environment-cfn.mjs";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { FIRST_OPEN_BASELINE_BUCKET, FIRST_OPEN_BASELINE_OBJECTS } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { COST_CONTROL_SCOPE_V1 } from "../../lib/deployments/execution/sandbox-cost-controls-v1.ts";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, isFirstOpenSharedRdsEndpoint } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import {
  FIRST_OPEN_SHARED_TENANT_BUCKET, renderFirstOpenSharedTenantMedia, sharedTenantObjectPrefix,
} from "../../lib/deployments/execution/first-open-shared-media.mjs";
import { awsSandboxTenantStackName } from "../../lib/deployments/cloudformation/tenant-stack.ts";
import {
  FIRST_OPEN_SHARED_ALB_ARN_OUTPUT, FIRST_OPEN_SHARED_ALB_DNS_OUTPUT, FIRST_OPEN_SHARED_ALB_SECURITY_GROUP_OUTPUT,
  FIRST_OPEN_SHARED_ALB_ZONE_OUTPUT, FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT, FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT,
  FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT, FIRST_OPEN_SHARED_WEB_TARGET_GROUP_OUTPUT,
  FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT, FIRST_OPEN_SHARED_WEB_SECURITY_GROUP_OUTPUT, FIRST_OPEN_DIRECT_CONTROL_PORT,
  FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT, isFirstOpenDirectIngress, isFirstOpenSharedIngress,
} from "../../lib/deployments/execution/first-open-tenant-network.ts";
import {
  FIRST_OPEN_TASK_CLUSTER, FIRST_OPEN_WEB_CHILD_CONTAINER, FIRST_OPEN_WEB_CHILD_FAMILY, FIRST_OPEN_WEB_CHILD_ROLE,
  readFirstOpenWebChildBinding,
} from "../platform-hosting-v1/first-open-task-identity.ts";
import { readFirstOpenWebChildResourceBinding } from "../platform-hosting-v1/first-open-resources-binding.ts";
import { WEB_INSTALL_STACKS } from "./first-open-web-install-candidate.mjs";
import { assertWebCandidateSecretPin, renderFirstOpenWebIamCandidate } from "./first-open-web-iam-candidate.mjs";
import { renderFirstOpenSharedRdsCandidate } from "./first-open-rds-candidate.mjs";
import { renderFirstOpenDedicatedNetwork } from "./first-open-shared-dedicated-network.mjs";
import { resolveFirstOpenSharedTrialTiming } from "./first-open-shared-trial-timing.mjs";
import { readFirstOpenSharedPlatformTrialReview } from "./first-open-shared-platform-trial-review.mjs";
import { platformStripeSettings } from "../platform-hosting-deploy-v1/permanent-target.mjs";

const account = "402010193138";
const region = "ca-central-1";
const topology = "shared-alb-rds-v1";
const platformDomain = "console.sandbox.techlong.cloud";
const sharedAlbName = "techlong-sandbox-shared-v1";
const sha256 = value => createHash("sha256").update(value).digest("hex");
const isDigest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const id = prefix => new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`);
const ref = name => ({ Ref: name });
const get = (resource, name) => ({ "Fn::GetAtt": [resource, name] });
const tcp = port => ({ FromPort: port, ToPort: port, IpProtocol: "tcp" });
const open = port => ({ ...tcp(port), CidrIp: "0.0.0.0/0" });
const absentEgress = [{ ...tcp(1), CidrIp: "127.0.0.1/32" }];
const alb = "FirstOpenSharedAlb";
const albGroup = "FirstOpenSharedAlbSecurityGroup";
const webGroup = "FirstOpenPlatformWebSecurityGroup";
const tenantGroup = "FirstOpenSharedTenantSecurityGroup";
const rdsGroup = "FirstOpenPostgresSecurityGroup";
const businessListener = "FirstOpenSharedHttpsListener";
const controlListener = "FirstOpenSharedControlListener";
const webTarget = "FirstOpenSharedWebTargetGroup";
const webRule = "FirstOpenSharedWebListenerRule";
const webDns = "FirstOpenSharedWebDns";
const sharedVpcOutput = "FirstOpenSharedVpcId";
const webGroupOutput = FIRST_OPEN_SHARED_WEB_SECURITY_GROUP_OUTPUT;
const webToTenantControl = "FirstOpenWebToTenantControl";
const tenantControlFromWeb = "FirstOpenTenantControlFromWeb";
const originalDigests = {
  platform: "c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27",
  cell: "42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355",
};
const webDbLogins = {
  web: ["techlong_platform_web_acceptance_v1", "TECHLONG_SAAS_CONTROL_RDS_URL"],
  writer: ["techlong_saas_first_open_writer", "TECHLONG_FIRST_OPEN_CONTROL_WRITE_RDS_URL"],
  reader: ["techlong_saas_first_open_reader", "TECHLONG_FIRST_OPEN_CONTROL_READ_RDS_URL"],
  stripe: ["techlong_sandbox_first_purchase_webhook", "TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB"],
};

export function hasSharedWebDatabaseLogins(logins, enableOpening = false) {
  const entries = Object.entries(logins ?? {});
  return (entries.length === Object.keys(webDbLogins).length || (!enableOpening && entries.length === 2)) &&
    Object.hasOwn(logins, "web") && Object.hasOwn(logins, "stripe") &&
    entries.every(([name, pin]) => Object.hasOwn(webDbLogins, name) && pin?.role === webDbLogins[name][0]) &&
    new Set(entries.map(([, pin]) => pin.arn)).size === entries.length;
}

function requireScope(valid, code) {
  if (!valid) throw Error("FIRST_OPEN_SHARED_INSTALL_" + code);
}

function loadOriginal(basis, side) {
  const raw = basis?.[side];
  requireScope((typeof raw === "string" || raw instanceof Uint8Array) && sha256(raw) === originalDigests[side], "ORIGINAL_" + side);
  return JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
}

function changes(before, after) {
  return Object.fromEntries(["Resources", "Parameters", "Outputs"].map(section => {
    const from = before[section] ?? {}, to = after[section] ?? {};
    const names = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
    const delta = names.flatMap(name => !(name in from) ? [[name, "Add"]] : !(name in to) ? [[name, "Remove"]] :
      hash(from[name]) === hash(to[name]) ? [] : [[name, "Modify"]]);
    return [section.toLowerCase(), Object.fromEntries(delta)];
  }));
}

function stage(side, name, template, comparison) {
  const defined = new Set([...Object.keys(template.Resources), ...Object.keys(template.Parameters)]);
  requireScope(references({ Resources: template.Resources, Outputs: template.Outputs }).every(key => key.startsWith("AWS::") || defined.has(key)),
    "DANGLING_REFERENCE");
  const body = JSON.stringify(canonical(template));
  requireScope(Buffer.byteLength(body) <= 51_200, "TEMPLATE_INLINE_SIZE");
  return { side, name, stackId: WEB_INSTALL_STACKS[side], template, templateSha256: sha256(body),
    runtimeTemplateSha256: sha256(canonicalJson(template)), differences: changes(comparison, template), installationAuthorized: false };
}

function checkedEdge(edge, direct = false) {
  const acm = /^arn:aws:acm:ca-central-1:402010193138:certificate\/[a-f0-9-]{36}$/;
  const trust = /^arn:aws:elasticloadbalancing:ca-central-1:402010193138:truststore\/[A-Za-z0-9-]+\/[a-f0-9]{16}$/;
  requireScope(edge && isDigest(edge.evidenceSha256) && acm.test(edge.certificateArn) && (direct || trust.test(edge.trustStoreArn)) &&
    edge.certificateStatus === "ISSUED" && Array.isArray(edge.certificateNames) &&
    edge.certificateNames.includes("*.sandbox.techlong.cloud") &&
    /^[A-Z0-9]{4,32}$/.test(edge.hostedZoneId), "EDGE_IDENTITIES");
}

function gatewayPolicy(service, media, sharedTenantStorage, deploymentTarget) {
  const allow = (Action, Resource) => ({ Effect: "Allow", Principal: "*", Action, Resource });
  if (service === "dynamodb") {
    const scope = deploymentTarget?.scope;
    return [allow(["dynamodb:GetItem", "dynamodb:PutItem"], scope ?
      `arn:aws:dynamodb:${scope.region}:${scope.account}:table/${scope.coordinationTable}` : COST_CONTROL_SCOPE_V1.tableArn)];
  }
  const mediaArn = media && `arn:aws:s3:::${media}`;
  const mediaStatements = sharedTenantStorage ? [
    { ...allow("s3:ListBucket", mediaArn), Condition: { StringLike: { "s3:prefix": "tenants/*" } } },
    allow(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], mediaArn + "/tenants/*"),
  ] : media === undefined ? [] : [
    allow("s3:ListBucket", mediaArn),
    allow(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], mediaArn + "/*"),
  ];
  return [
    allow("s3:GetObject", `arn:aws:s3:::prod-${deploymentTarget?.scope.region ?? region}-starport-layer-bucket/*`),
    ...(!deploymentTarget ? [allow("s3:GetObjectVersion", Object.values(FIRST_OPEN_BASELINE_OBJECTS)
      .map(object => `arn:aws:s3:::${FIRST_OPEN_BASELINE_BUCKET}/${object.key}`))] : []),
    ...mediaStatements,
  ];
}

function addGateways(platform, network, applicationRouteTable, environmentTrial, sharedTenantStorage, deploymentTarget) {
  const { gatewayEndpoints, tenantMediaBucket } = network;
  requireScope(gatewayEndpoints && Object.keys(gatewayEndpoints).sort().join(",") === "dynamodb,s3" &&
    (environmentTrial || sharedTenantStorage ? tenantMediaBucket === undefined :
      typeof tenantMediaBucket === "string" && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(tenantMediaBucket)), "GATEWAY_SCOPE");
  for (const [service, logicalId] of [["s3", "FirstOpenSharedS3Gateway"], ["dynamodb", "FirstOpenSharedDynamoDbGateway"]]) {
    const record = gatewayEndpoints[service];
    const serviceName = `com.amazonaws.${deploymentTarget?.scope.region ?? region}.${service}`;
    if (deploymentTarget && record?.mode === "reuse") {
      platform.Outputs[logicalId + "Id"] = { Value: record.id };
      continue;
    }
    requireScope(record && Object.keys(record).sort().join(",") === "exactEndpointAbsent,mode,readbackSha256,serviceName,vpcId" &&
      record.serviceName === serviceName && isDigest(record.readbackSha256) && record.vpcId === network.vpcId &&
      record.mode === "add" && record.exactEndpointAbsent === true, "GATEWAY_BINDING");
    platform.Resources[logicalId] = { Type: "AWS::EC2::VPCEndpoint", Properties: {
      VpcEndpointType: "Gateway", VpcId: network.vpcId, ServiceName: serviceName, RouteTableIds: [applicationRouteTable],
      PolicyDocument: { Version: "2012-10-17", Statement: gatewayPolicy(service,
        sharedTenantStorage ? deploymentTarget?.names.mediaBucket ?? FIRST_OPEN_SHARED_TENANT_BUCKET : tenantMediaBucket,
        sharedTenantStorage, deploymentTarget) },
    } };
    platform.Outputs[logicalId + "Id"] = { Value: ref(logicalId) };
  }
}

const sharedOutputValues = (vpcId, publicSubnets, direct = false) => ({
  [sharedVpcOutput]: vpcId,
  [FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT]: { "Fn::Join": [",", publicSubnets] },
  [FIRST_OPEN_SHARED_ALB_ARN_OUTPUT]: ref(alb),
  [FIRST_OPEN_SHARED_ALB_DNS_OUTPUT]: get(alb, "DNSName"),
  [FIRST_OPEN_SHARED_ALB_ZONE_OUTPUT]: get(alb, "CanonicalHostedZoneID"),
  [FIRST_OPEN_SHARED_ALB_SECURITY_GROUP_OUTPUT]: get(albGroup, "GroupId"),
  [FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT]: ref(businessListener),
  ...(direct ? { [FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT]: String(FIRST_OPEN_DIRECT_CONTROL_PORT) } :
    { [FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT]: ref(controlListener) }),
  [FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT]: get(tenantGroup, "GroupId"),
  [FIRST_OPEN_SHARED_WEB_TARGET_GROUP_OUTPUT]: ref(webTarget),
  [webGroupOutput]: get(webGroup, "GroupId"),
});
const sharedDbOutputs = ["FirstOpenPostgresHost", "FirstOpenPostgresResourceId", "FirstOpenPostgresPort",
  "FirstOpenPostgresInstanceIdentifier", "FirstOpenPostgresControlDatabase", "FirstOpenPostgresTenantDatabase"];
const platformDbOutputs = sharedTenantStorage => sharedTenantStorage ? sharedDbOutputs.slice(0, -1) : sharedDbOutputs;
const exportName = output => "TechlongSandboxPlatformFirstOpenSharedV1-" + output;

function preparePlatform(original, network, dedicated, edge, databases, environmentTrial, sharedTenantStorage, deploymentTarget,
  direct = Boolean(deploymentTarget)) {
  const platform = structuredClone(original);
  const { vpcId } = network;
  const { publicSubnets, databaseSubnets, applicationRouteTable, publicRouteDependencies, privateRouteDependencies } = dedicated;
  Object.assign(platform.Resources, dedicated.resources);
  const { certificateArn, trustStoreArn } = edge;
  const tags = [{ Key: "Environment", Value: deploymentTarget?.scope.environment ?? "aws-sandbox" },
    { Key: "DeliveryTrack", Value: "first-open-shared-v1" }];
  const sharedExport = name => deploymentTarget ? deploymentTarget.names.exports + name : exportName(name);
  const retained = resource => Object.assign(resource, { DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain" });
  const securityGroup = (description, ingress, egress) => ({ Type: "AWS::EC2::SecurityGroup", Properties: {
    GroupDescription: description, VpcId: vpcId, SecurityGroupIngress: ingress, SecurityGroupEgress: egress, Tags: tags,
  } });
  // Keep the physical groups on update. GroupDescription changes replace them.
  platform.Resources[albGroup] = securityGroup("Shared ALB HTTPS and mTLS ingress", direct ? [open(443)] : [open(443), open(8443)], absentEgress);
  for (const [caller, label, egress] of [[webGroup, "Web", direct ? [open(443)] : [open(443), open(8443)]], [tenantGroup, "TenantApi", [open(443)]]]) {
    platform.Resources[caller] = retained(securityGroup(`Shared ${label} task ingress from ALB only`,
      [{ ...tcp(3000), SourceSecurityGroupId: get(albGroup, "GroupId") }], egress));
    platform.Resources[`FirstOpenSharedAlbTo${label}`] = { Type: "AWS::EC2::SecurityGroupEgress", Properties: {
      GroupId: get(albGroup, "GroupId"), DestinationSecurityGroupId: get(caller, "GroupId"), ...tcp(3000),
    } };
    platform.Resources[`FirstOpenShared${label}ToRds`] = { Type: "AWS::EC2::SecurityGroupEgress", Properties: {
      GroupId: get(caller, "GroupId"), DestinationSecurityGroupId: get(rdsGroup, "GroupId"), ...tcp(5432),
    } };
  }
  if (direct) {
    const port = tcp(FIRST_OPEN_DIRECT_CONTROL_PORT);
    platform.Resources[webToTenantControl] = { Type: "AWS::EC2::SecurityGroupEgress", Properties: {
      GroupId: get(webGroup, "GroupId"), DestinationSecurityGroupId: get(tenantGroup, "GroupId"), ...port,
    } };
    platform.Resources[tenantControlFromWeb] = { Type: "AWS::EC2::SecurityGroupIngress", Properties: {
      GroupId: get(tenantGroup, "GroupId"), SourceSecurityGroupId: get(webGroup, "GroupId"), ...port,
    } };
  }
  platform.Resources[alb] = { Type: "AWS::ElasticLoadBalancingV2::LoadBalancer", DependsOn: publicRouteDependencies, Properties: {
    Name: deploymentTarget?.names.alb ?? sharedAlbName, Type: "application", Scheme: "internet-facing", IpAddressType: "ipv4",
    Subnets: publicSubnets, SecurityGroups: [get(albGroup, "GroupId")], Tags: tags,
    LoadBalancerAttributes: [
      { Key: "routing.http.preserve_host_header.enabled", Value: "true" },
      { Key: "routing.http.drop_invalid_header_fields.enabled", Value: "true" },
      { Key: "routing.http.desync_mitigation_mode", Value: "strictest" },
    ],
  } };
  for (const [logicalId, port] of direct ? [[businessListener, 443]] : [[businessListener, 443], [controlListener, 8443]]) {
    platform.Resources[logicalId] = { Type: "AWS::ElasticLoadBalancingV2::Listener", Properties: {
      LoadBalancerArn: ref(alb), Port: port, Protocol: "HTTPS", Certificates: [{ CertificateArn: certificateArn }],
      SslPolicy: "ELBSecurityPolicy-TLS13-1-2-2021-06",
      DefaultActions: [{ Type: "fixed-response", FixedResponseConfig: { StatusCode: "404", ContentType: "text/plain" } }],
      ...(port === 8443 && { MutualAuthentication: { Mode: "verify", TrustStoreArn: trustStoreArn, IgnoreClientCertificateExpiry: false } }),
    } };
  }
  platform.Resources[webTarget] = { Type: "AWS::ElasticLoadBalancingV2::TargetGroup", Properties: {
    Protocol: "HTTP", Port: 3000, VpcId: vpcId, TargetType: "ip", HealthCheckEnabled: true,
    HealthCheckPath: "/api/health", Matcher: { HttpCode: "200" }, Tags: tags,
  } };
  platform.Resources[webRule] = { Type: "AWS::ElasticLoadBalancingV2::ListenerRule", Properties: {
    ListenerArn: ref(businessListener), Priority: 10, Conditions: [{ Field: "host-header",
      HostHeaderConfig: { Values: [deploymentTarget?.edge.domain ?? platformDomain] } }],
    Actions: [{ Type: "forward", TargetGroupArn: ref(webTarget) }],
  } };
  if (sharedTenantStorage) {
    const media = renderFirstOpenSharedTenantMedia(deploymentTarget?.names);
    Object.assign(platform.Resources, media.resources);
    Object.assign(platform.Outputs, media.outputs);
  }
  addGateways(platform, network, applicationRouteTable, environmentTrial, sharedTenantStorage, deploymentTarget);
  const rds = renderFirstOpenSharedRdsCandidate({
    vpcId, subnets: databaseSubnets, kmsKeyArn: databases?.kmsKeyArn, tenantIdentity: databases?.tenantIdentity,
    webGroupId: get(webGroup, "GroupId"), tenantApiGroupId: get(tenantGroup, "GroupId"), deferTenant: sharedTenantStorage, deploymentTarget,
  });
  rds.platform.Resources.FirstOpenPostgresSubnetGroup.DependsOn = privateRouteDependencies;
  Object.assign(platform.Resources, rds.platform.Resources);
  Object.assign(platform.Outputs, rds.platform.Outputs);
  for (const [name, Value] of Object.entries(sharedOutputValues(vpcId, publicSubnets, direct))) {
    platform.Outputs[name] = { Value, Export: { Name: sharedExport(name) } };
  }
  for (const name of platformDbOutputs(sharedTenantStorage)) platform.Outputs[name].Export = { Name: sharedExport(name) };
  return { platform, rds };
}

// Versioned permanent foundation. Exact Original templates and physical IDs
// are read by the deployment adapter on every update and bound to its plan.
export function renderPermanentSharedEnvironment(target, network) {
  const baseline = (logicalId, name) => ({ AWSTemplateFormatVersion: "2010-09-09", Parameters: {},
    Resources: { [logicalId]: { Type: "AWS::ECS::Cluster", Properties: { ClusterName: name } } },
    Outputs: { ClusterName: { Value: ref(logicalId) } } });
  const dedicated = renderFirstOpenDedicatedNetwork(network, target);
  const { platform } = preparePlatform(baseline("Cluster", target.names.cluster), network, dedicated, target.edge,
    target.rds, false, true, target);
  platform.Outputs.Url = { Value: `https://${target.edge.domain}` };
  platform.Outputs.TenantDomainSuffix = { Value: target.edge.tenantDomain };
  const cell = baseline("CellCluster", target.names.cellCluster);
  const imported = source => ({ Value: { "Fn::ImportValue": target.names.exports + source } });
  for (const source of [...Object.keys(sharedOutputValues(network.vpcId, dedicated.publicSubnets, true)), ...platformDbOutputs(true)]) {
    cell.Outputs[source] = source === FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT ? { Value: String(FIRST_OPEN_DIRECT_CONTROL_PORT) } : imported(source);
  }
  Object.assign(cell.Outputs, {
    VpcId: imported(sharedVpcOutput), SubnetIds: imported(FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT),
    TaskSecurityGroupId: imported(FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT),
    HttpsListenerArn: imported(FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT), ControlPort: { Value: String(FIRST_OPEN_DIRECT_CONTROL_PORT) },
    PlatformWebSecurityGroupId: imported(webGroupOutput),
    TenantDomainSuffix: { Value: target.edge.tenantDomain },
  });
  return { platform, cell, publicSubnets: dedicated.publicSubnets };
}

export function renderPermanentSharedWeb(target, environment, { platform, publicSubnets }, release, control, firstOpenEnvironment,
  { purchaseReady = false, stripeReady = false, openingVariables } = {}) {
  const web = structuredClone(platform);
  const hasOpeningBinding = Boolean(firstOpenEnvironment);
  requireScope(hasOpeningBinding === Boolean(target.firstOpen) && hasSharedWebDatabaseLogins(control.logins, hasOpeningBinding),
    "PERMANENT_OPENING_BINDING");
  const env = { NODE_ENV: "production", PORT: "3000", AWS_REGION: target.scope.region,
    TECHLONG_PLATFORM_INGRESS: "alb-https-v1", TECHLONG_PLATFORM_PUBLIC_ORIGIN: `https://${target.edge.domain}`,
    TECHLONG_PLATFORM_WEB_READINESS: "v1",
    TECHLONG_PLATFORM_HOSTED_SOURCE_COMMIT: release.sourceCommit, TECHLONG_SAAS_CONTROL_DATABASE_MODE: "rds-postgresql",
    TECHLONG_SAAS_CONTROL_RDS_HOST: environment.rds.host, TECHLONG_SAAS_CONTROL_RDS_DATABASE: control.database,
    TECHLONG_PLATFORM_RDS_CA_SHA256: target.rds.ca.sha256, TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED: "false" };
  const pins = { [webDbLogins.web[1]]: control.logins.web,
    TECHLONG_PLATFORM_RDS_CA_PEM: target.rds.ca.pin };
  if (hasOpeningBinding) Object.assign(env, fixedInput("TECHLONG_FIRST_OPEN_ENVIRONMENT", firstOpenEnvironment));
  const stripe = platformStripeSettings(target);
  requireScope(!stripe?.enabled || (stripe.legacy ? hasOpeningBinding && purchaseReady :
    stripeReady && (!hasOpeningBinding || purchaseReady)), "PERMANENT_PURCHASE_BINDING");
  if (target.stripe !== undefined) env.TECHLONG_PLATFORM_STRIPE_ENABLED = String(target.stripe.enabled);
  if (stripe?.enabled) {
    if (stripe.legacy) env.TECHLONG_PLATFORM_FIRST_PURCHASE = "enabled-v1";
    else env.STRIPE_PUBLISHABLE_KEY = stripe.publishableKey;
    if (stripe.draining) {
      env.TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS = "false";
      env.TECHLONG_PLATFORM_STRIPE_DRAIN_FIXTURE = target.owner.slice(0, 24);
    }
    env.TECHLONG_PLATFORM_STRIPE_MODE = stripe.mode;
    pins.STRIPE_SECRET_KEY = stripe.secretKey;
    pins.STRIPE_WEBHOOK_SECRET = stripe.webhookSecret;
    pins[webDbLogins.stripe[1]] = control.logins.stripe;
  }
  const active = Boolean(openingVariables);
  requireScope(active === (target.firstOpen?.enabled === true) &&
    (!active || target.firstOpen?.installation), "PERMANENT_OPENING_INSTALLATION");
  if (active) {
    env.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED = "true";
    Object.assign(env, openingVariables, fixedInput("TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING", {
      version: "techlong/web-child-host/v1", clusterArn: firstOpenEnvironment.webClusterArn, family: firstOpenEnvironment.webTaskFamily,
      containerName: FIRST_OPEN_WEB_CHILD_CONTAINER, taskRoleArn: firstOpenEnvironment.webRoleArn, image: release.image,
      controlHost: control.host ?? environment.rds.host, controlDatabase: control.database,
      writeDbRole: webDbLogins.writer[0], readDbRole: webDbLogins.reader[0],
    }));
    env.TECHLONG_FIRST_OPEN_ECS_TASK_PROTECTION = "required-v1";
    readFirstOpenWebChildBinding(env);
    for (const name of ["writer", "reader"]) pins[webDbLogins[name][1]] = control.logins[name];
  }
  web.Resources.TaskDefinition = { Type: "AWS::ECS::TaskDefinition", DeletionPolicy: "Retain", Properties: {
    Family: target.names.taskFamily, Cpu: "512", Memory: "1024", NetworkMode: "awsvpc", RequiresCompatibilities: ["FARGATE"],
    RuntimePlatform: { CpuArchitecture: "X86_64", OperatingSystemFamily: "LINUX" }, ExecutionRoleArn: target.roles.webExecution,
    ...(active && { TaskRoleArn: firstOpenEnvironment.webRoleArn }),
    ContainerDefinitions: [{ Name: "web", Image: release.image, Command: ["node", "ops/platform-hosting-v1/start.mjs"],
      Essential: true, PortMappings: [{ ContainerPort: 3000, Protocol: "tcp" }],
      HealthCheck: { Command: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/health',{signal:AbortSignal.timeout(3500)}).then(r=>{if(r.status!==200||r.headers.get('x-techlong-web-readiness')!=='v1')process.exit(1)},()=>process.exit(1))"],
        Interval: 15, Timeout: 5, Retries: 3, StartPeriod: 30 },
      Environment: Object.entries(env).map(([Name, Value]) => ({ Name, Value })),
      Secrets: Object.entries(pins).map(([Name, pin]) => ({ Name, ValueFrom: `${pin.arn}:${pin.jsonKey}::${pin.versionId}` })),
    }],
  } };
  web.Resources.Service = { Type: "AWS::ECS::Service", DependsOn: [webRule, "FirstOpenSharedAlbToWeb", "FirstOpenSharedWebToRds"],
    Properties: { Cluster: ref("Cluster"), ServiceName: target.names.service, TaskDefinition: ref("TaskDefinition"),
      LaunchType: "FARGATE", PlatformVersion: "1.4.0", DesiredCount: 1, EnableExecuteCommand: false,
      DeploymentConfiguration: { MinimumHealthyPercent: 100, MaximumPercent: 200, DeploymentCircuitBreaker: { Enable: true, Rollback: true } },
      NetworkConfiguration: { AwsvpcConfiguration: { AssignPublicIp: "ENABLED", SecurityGroups: [get(webGroup, "GroupId")], Subnets: publicSubnets } },
      LoadBalancers: [{ ContainerName: "web", ContainerPort: 3000, TargetGroupArn: ref(webTarget) }],
    },
  };
  web.Resources[webDns] = { Type: "AWS::Route53::RecordSet", DependsOn: [webRule], Properties: {
    HostedZoneId: target.edge.hostedZoneId, Name: target.edge.domain + ".", Type: "A",
    AliasTarget: { DNSName: get(alb, "DNSName"), HostedZoneId: get(alb, "CanonicalHostedZoneID"), EvaluateTargetHealth: true },
  } };
  return web;
}

function prepareCell(original, network, dedicated, handoff, sharedTenantStorage, direct) {
  requireScope(handoff && handoff.ownersAndDependentsReviewed === true && isDigest(handoff.evidenceSha256),
    "CELL_OUTPUT_HANDOFF_SCOPE");
  requireScope(!sharedTenantStorage || isDigest(handoff.previousGenerationRetirementSha256),
    "PREVIOUS_GENERATION_RETIREMENT_REQUIRED");
  const cell = structuredClone(original);
  if (sharedTenantStorage) {
    // Old network resources are retired separately. The normal deploy path
    // rejects live removals, so it cannot delete or recreate them by accident.
    const cluster = cell.Resources.CellCluster;
    cell.Resources = { CellCluster: cluster };
    cluster.Properties.Tags = cluster.Properties.Tags.filter(tag => !["ExpiresAt", "DeliveryTrack", "CleanupMode"].includes(tag.Key));
    cluster.Properties.Tags.push({ Key: "DeliveryTrack", Value: "platform-permanent-hosting" });
    cell.Parameters = {};
    delete cell.Rules;
    delete cell.Outputs.CellExpiresAt;
  }
  const imported = source => ({ Value: { "Fn::ImportValue": exportName(source) } });
  for (const name of [...Object.keys(sharedOutputValues(network.vpcId, dedicated.publicSubnets, direct)), ...platformDbOutputs(sharedTenantStorage)]) {
    cell.Outputs[name] = name === FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT ? { Value: String(FIRST_OPEN_DIRECT_CONTROL_PORT) } : imported(name);
  }
  Object.assign(cell.Outputs, {
    VpcId: imported(sharedVpcOutput), SubnetIds: imported(FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT),
    TaskSecurityGroupId: imported(FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT),
    HttpsListenerArn: imported(FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT),
    ...(direct ? { ControlPort: { Value: String(FIRST_OPEN_DIRECT_CONTROL_PORT) }, PlatformWebSecurityGroupId: imported(webGroupOutput) } :
      { ControlListenerArn: imported(FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT) }),
  });
  return cell;
}

function fixedInput(prefix, doc) {
  const bytes = JSON.stringify(canonical(doc));
  return { [prefix + "_JSON"]: bytes, [prefix + "_SHA256"]: sha256(bytes) };
}

function secretVersion(value) {
  const pieces = value.split(":");
  const pin = { arn: pieces.slice(0, 7).join(":"), jsonKey: pieces[7], versionId: pieces[9] };
  requireScope(pieces.length === 10 && !pieces[8], "SECRET_REFERENCE");
  assertWebCandidateSecretPin(pin);
  return pin;
}

function prepareNativeWeb(prerequisite, cell, network, publicSubnets, edge, native, databases, databasePlan, sharedTenantStorage) {
  const { control, evidence, release, reviewed, enableOpening: active = false, resourceBinding, window } = native;
  const published = /^402010193138\.dkr\.ecr\.ca-central-1\.amazonaws\.com\/techlong-sandbox-platform-web@sha256:[a-f0-9]{64}$/;
  requireScope(typeof active === "boolean" && published.test(release?.image) && /^[a-f0-9]{40}$/.test(release.sourceCommit) &&
    [release.ecrReadbackSha256, evidence?.databaseSwitchSha256, evidence?.migration0014ReadbackSha256,
      evidence?.webExecutionEffectivePolicySha256, evidence?.secretBindingsSha256, evidence?.deploymentReviewSha256,
      reviewed?.readbackSha256].every(isDigest) &&
    reviewed.platformTemplateSha256 === prerequisite.runtimeTemplateSha256 && reviewed.cellTemplateSha256 === cell.runtimeTemplateSha256 &&
    reviewed.rdsInstanceIdentifier === FIRST_OPEN_SHARED_RDS_INSTANCE_ID && reviewed.rdsHost === control?.host &&
    /^db-[A-Z0-9]{16,32}$/.test(reviewed.rdsResourceId) && isFirstOpenSharedRdsEndpoint(control?.host) &&
    isFirstOpenSharedIngress(reviewed.ingress) && reviewed.ingress.vpcId === network.vpcId &&
    reviewed.ingress.albArn.includes(":loadbalancer/app/" + sharedAlbName + "/") &&
    reviewed.ingress.dnsName.startsWith(sharedAlbName + "-") &&
    control.database === "techlong_control" && hash(control.logins) === evidence.secretBindingsSha256, "NATIVE_CUTOVER_EVIDENCE");
  const subnetReadback = reviewed.publicSubnets;
  requireScope(Array.isArray(subnetReadback) && subnetReadback.length === publicSubnets.length &&
    publicSubnets.every(({ Ref }, index) => {
      const row = subnetReadback[index];
      return row && row.logicalId === Ref && typeof row.id === "string" && id("subnet").test(row.id) &&
        network.existingSubnets.every(existing => existing.id !== row.id);
    }) && new Set(subnetReadback.map(row => row.id)).size === publicSubnets.length, "APPLICATION_SUBNET_READBACK");
  const publicIds = subnetReadback.map(row => row.id);
  const logins = control.logins;
  requireScope(hasSharedWebDatabaseLogins(logins, active), "DISTINCT_DATABASE_ROLES");
  const platform = structuredClone(prerequisite.template);
  const task = platform.Resources.TaskDefinition.Properties;
  const web = task.ContainerDefinitions[0];
  requireScope(task.ContainerDefinitions.length === 1 && web.Name === "web" &&
    hash(web.Command) === hash(["node", "ops/platform-hosting-v1/start.mjs"]), "DEFAULT_WEB_ENTRY");
  web.Image = release.image;
  web.Environment.find(item => item.Name === "TECHLONG_PLATFORM_HOSTED_SOURCE_COMMIT").Value = release.sourceCommit;
  delete web.LogConfiguration;
  web.Secrets = web.Secrets.filter(secret => secret.Name !== "DATABASE_URL" && secret.Name !== webDbLogins.stripe[1]);
  const executionSecrets = web.Secrets.map(secret => secretVersion(secret.ValueFrom));
  const selectedRoles = active ? Object.keys(webDbLogins) : ["web", "stripe"];
  for (const name of selectedRoles) {
    const login = logins[name];
    assertWebCandidateSecretPin(login);
    requireScope(!executionSecrets.some(pin => pin.arn === login.arn) &&
      typeof login.jsonKey === "string" && /^[A-Za-z0-9_-]{0,64}$/.test(login.jsonKey), "SECRET_ROLE_SCOPE");
    executionSecrets.push(login);
    web.Secrets.push({ Name: webDbLogins[name][1], ValueFrom: `${login.arn}:${login.jsonKey}::${login.versionId}` });
  }
  const env = { TECHLONG_SAAS_CONTROL_DATABASE_MODE: "rds-postgresql", TECHLONG_SAAS_CONTROL_RDS_HOST: control.host,
    TECHLONG_SAAS_CONTROL_RDS_DATABASE: control.database, TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED: String(active) };
  if (active) {
    const ingress = resourceBinding?.inspector?.ingress;
    const alias = reviewed.tenantAlias;
    const persistence = resourceBinding?.inspector?.sampling?.persistence;
    requireScope(!sharedTenantStorage || (persistence?.bucket === FIRST_OPEN_SHARED_TENANT_BUCKET &&
      persistence.keyPrefix === sharedTenantObjectPrefix(resourceBinding?.selection?.instanceId) &&
      reviewed.sharedTenantMediaImage === resourceBinding?.scope?.artifactRef &&
      isDigest(evidence.sharedTenantMediaImageReadbackSha256)), "SHARED_TENANT_MEDIA_SCOPE");
    requireScope(isFirstOpenSharedIngress(ingress) && hash(ingress) === hash(reviewed.ingress) &&
      ingress.vpcId === network.vpcId && ingress.clusterArn.endsWith(":cluster/cell-sandbox-1") &&
      resourceBinding.version === "techlong/ecs-first-open-resources/v3" &&
      resourceBinding.inspector.sampling.platformStackId === WEB_INSTALL_STACKS.platform &&
      resourceBinding.inspector.sampling.cellStackId === WEB_INSTALL_STACKS.cell &&
      resourceBinding.inspector.route53Endpoint === "https://route53.amazonaws.com" &&
      persistence?.bucket === (sharedTenantStorage ? FIRST_OPEN_SHARED_TENANT_BUCKET : network.tenantMediaBucket) &&
      resourceBinding.selection.instanceId === databases.tenantIdentity?.appInstanceId && databasePlan.tenant !== null &&
      resourceBinding.selection.hostname !== platformDomain &&
      alias?.name === resourceBinding.selection.hostname + "." && alias.type === "A" &&
      alias.hostedZoneId === resourceBinding.inspector.sampling.hostedZoneId &&
      alias.canonicalHostedZoneId === ingress.canonicalHostedZoneId &&
      alias.target === resourceBinding.settings.dnsTarget && isDigest(alias.readbackSha256) &&
      resourceBinding.management.target.database === databasePlan.tenant.database &&
      resourceBinding.inspector.tenant.database === databasePlan.tenant.database &&
      resourceBinding.inspector.tenant.dbiResourceId === reviewed.rdsResourceId &&
      resourceBinding.management.target.host === control.host && resourceBinding.inspector.tenant.host === control.host &&
      hash(resourceBinding.cell.publicSubnetIds) === hash(publicIds) &&
      resourceBinding.cell.templateSha256 === cell.runtimeTemplateSha256 &&
      [evidence.strippedLegacySourcesSha256, evidence.tenantExecutionEffectivePolicySha256,
        reviewed.tenantListenerSlotsUnoccupiedSha256].every(isDigest) &&
      !/(?:postgres(?:ql)?:\/\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|"(?:password|secretString|privateKey|databaseUrl|secretAccessKey|sessionToken)"\s*:)/i
        .test(JSON.stringify(resourceBinding)), "ORDER_NETWORK_SCOPE");
    Object.assign(env, fixedInput("TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING", {
      version: "techlong/web-child-host/v1", clusterArn: FIRST_OPEN_TASK_CLUSTER, family: FIRST_OPEN_WEB_CHILD_FAMILY,
      containerName: FIRST_OPEN_WEB_CHILD_CONTAINER, taskRoleArn: FIRST_OPEN_WEB_CHILD_ROLE, image: release.image,
      controlHost: control.host, controlDatabase: control.database, writeDbRole: webDbLogins.writer[0], readDbRole: webDbLogins.reader[0],
    }), fixedInput("TECHLONG_FIRST_OPEN_WEB_CHILD_RESOURCES", [resourceBinding]));
    readFirstOpenWebChildBinding(env);
    readFirstOpenWebChildResourceBinding(env, resourceBinding.selection);
  } else {
    requireScope(resourceBinding === undefined && window === undefined, "INACTIVE_CHILD_BINDING");
  }
  web.Environment.push(...Object.entries(env).map(([Name, Value]) => ({ Name, Value })));
  const iam = renderFirstOpenWebIamCandidate({ topology, webExecutionSecrets: executionSecrets, ...(active && { resourceBinding, window }) });
  if (active) {
    platform.Resources.FirstOpenWebTaskRole = { Type: "AWS::IAM::Role", Properties: {
      RoleName: FIRST_OPEN_WEB_CHILD_ROLE.split("/").at(-1), AssumeRolePolicyDocument: iam.sharedWebTask.trustDocument,
      Policies: [{ PolicyName: "ReviewedTenantFirstOpen", PolicyDocument: iam.sharedWebTask.policyDocument }],
    } };
    task.TaskRoleArn = get("FirstOpenWebTaskRole", "Arn");
  }
  platform.Resources.Service = { Type: "AWS::ECS::Service", DependsOn: [webRule, "FirstOpenSharedAlbToWeb", "FirstOpenSharedWebToRds"], Properties: {
    Cluster: ref("Cluster"), ServiceName: "techlong-sandbox-platform-web", TaskDefinition: ref("TaskDefinition"),
    LaunchType: "FARGATE", PlatformVersion: "1.4.0", DesiredCount: 1, EnableExecuteCommand: false,
    DeploymentConfiguration: { MinimumHealthyPercent: 0, MaximumPercent: 100, DeploymentCircuitBreaker: { Enable: true, Rollback: true } },
    NetworkConfiguration: { AwsvpcConfiguration: {
      AssignPublicIp: "ENABLED", SecurityGroups: [get(webGroup, "GroupId")], Subnets: publicSubnets,
    } },
    LoadBalancers: [{ ContainerName: "web", ContainerPort: 3000, TargetGroupArn: ref(webTarget) }],
  } };
  platform.Resources[webDns] = { Type: "AWS::Route53::RecordSet", DependsOn: [webRule], Properties: {
    HostedZoneId: edge.hostedZoneId, Name: platformDomain + ".", Type: "A",
    AliasTarget: { DNSName: get(alb, "DNSName"), HostedZoneId: get(alb, "CanonicalHostedZoneID"), EvaluateTargetHealth: true },
  } };
  return { platform, iam };
}

function renderPlatformStage(original, { network, networkEvidenceSha256, edge, databases, sharedTenantStorage = false, direct = false }, environmentTrial) {
  requireScope(network && isDigest(networkEvidenceSha256) && hash(network) === networkEvidenceSha256, "NETWORK_BINDING");
  const dedicated = renderFirstOpenDedicatedNetwork(network);
  checkedEdge(edge, direct);
  const { platform, rds } = preparePlatform(original, network, dedicated, edge, databases, environmentTrial, sharedTenantStorage, undefined, direct);
  return { dedicated, databasePlan: rds.databasePlan, prerequisite: stage("platform", "shared-platform-environment", platform, original) };
}

function checkedPlatformOnlyReview(platformOnlyReviewSha256, parentTrialScopeSha256, handoff, native) {
  if (handoff !== undefined || native !== undefined) return null;
  const review = readFirstOpenSharedPlatformTrialReview(platformOnlyReviewSha256);
  return review?.parentTrialReviewSha256 === parentTrialScopeSha256 ? review : null;
}

/** Review the Platform template and its static retirement deltas while the Cell handoff is pending. */
export function renderFirstOpenSharedTrialPlatformPreview(inputs = {}) {
  requireScope(resolveFirstOpenSharedTrialTiming(inputs.trialScopeSha256, inputs.trialTiming)?.directEcr === true && !inputs.native, "TRIAL_SCOPE");
  const original = loadOriginal(inputs.basis, "platform");
  const { prerequisite, databasePlan } = renderPlatformStage(original, inputs, true);
  const { detach, withdraw } = trialPlatformExitStages(prerequisite, original, true);
  return { installationAuthorized: false, platform: prerequisite, retirementPreview: [detach, withdraw], databasePlan };
}

/** Render candidate shape only. Original bytes and checked projections are
 * prerequisites, while real resource availability and permissions are separate evidence. */
export function renderFirstOpenSharedInstallCandidate({ basis, network, networkEvidenceSha256, edge, databases, handoff, native,
  trialScopeSha256, platformOnlyReviewSha256, trialTiming, sharedTenantStorage = false } = {}) {
  const environmentTrial = trialScopeSha256 !== undefined;
  const direct = isFirstOpenDirectIngress(native?.reviewed?.ingress);
  requireScope(typeof sharedTenantStorage === "boolean" && (!sharedTenantStorage || !environmentTrial), "SHARED_TENANT_STORAGE_MODE");
  requireScope(!direct || sharedTenantStorage, "DIRECT_CONTROL_SHARED_STORAGE_REQUIRED");
  const trialWindow = environmentTrial ? resolveFirstOpenSharedTrialTiming(trialScopeSha256, trialTiming) : null;
  const parentTrialScopeSha256 = trialWindow?.parentTrialScopeSha256 ?? trialScopeSha256;
  const platformOnly = platformOnlyReviewSha256 === undefined ? null :
    checkedPlatformOnlyReview(platformOnlyReviewSha256, parentTrialScopeSha256, handoff, native);
  requireScope(platformOnlyReviewSha256 === undefined || platformOnly, "PLATFORM_ONLY_TRIAL_SCOPE");
  if (environmentTrial || trialTiming !== undefined) {
    requireScope(trialWindow?.directEcr === true && !native &&
      (trialWindow.platformOnly !== true || (platformOnly && platformOnlyReviewSha256 === trialWindow.platformOnlyReviewSha256)), "TRIAL_SCOPE");
  }
  const originals = { platform: loadOriginal(basis, "platform"), cell: loadOriginal(basis, "cell") };
  const { dedicated, databasePlan, prerequisite } = renderPlatformStage(originals.platform,
    { network, networkEvidenceSha256, edge, databases, sharedTenantStorage, direct }, environmentTrial);
  const stages = [prerequisite];
  let iam = null;
  if (platformOnly) {
    requireScope(platformOnly.platform.stackId === prerequisite.stackId && platformOnly.cell.stackId === WEB_INSTALL_STACKS.cell &&
      platformOnly.platform.originalSha256 === originalDigests.platform && platformOnly.cell.originalSha256 === originalDigests.cell &&
      platformOnly.platform.plannedEnvironmentTemplateSha256 === prerequisite.templateSha256, "PLATFORM_ONLY_TRIAL_BINDING");
  } else {
    const cellTemplate = prepareCell(originals.cell, network, dedicated, handoff, sharedTenantStorage, direct);
    const cell = stage("cell", "shared-cell-output-binding", cellTemplate, originals.cell);
    stages.push(cell);
    if (native) {
      const web = prepareNativeWeb(prerequisite, cell, network, dedicated.publicSubnets, edge, native, databases, databasePlan, sharedTenantStorage);
      stages.push(stage("platform", "shared-native-web", web.platform, prerequisite.template));
      iam = web.iam;
    }
  }
  return { topology, installationAuthorized: false, stages, databasePlan, iam,
    ...(platformOnly ? { platformOnlyReviewSha256, originalSha256: { ...originalDigests }, cellDisposition: platformOnly.cell.mode } : {}),
    tenantListenerSlots: direct ? { 443: [100, 101] } : { 443: [100, 101], 8443: [100] },
    tenantDnsHandoff: native?.enableOpening === true ? structuredClone(native.reviewed.tenantAlias) : null,
    networkEvidenceSha256, gatewayModes: Object.fromEntries(Object.entries(network.gatewayEndpoints).map(([key, row]) => [key, row.mode])),
    counts: { vpcsInUse: 1, publicAlbs: 1, databaseInstances: 1, logicalDatabases: databasePlan.tenant ? 2 : 1,
      natGateways: 0, dedicatedEips: 0, interfaceEndpoints: 0, internalAlbs: 0, crossVpcPeerings: 0 } };
}

function observedStage(stage, actual) {
  return Boolean(stage && actual && actual.state === "confirmed" && actual.stackStatus === "UPDATE_COMPLETE" &&
    actual.stackId === stage.stackId && actual.templateSha256 === stage.templateSha256 && isDigest(actual.readbackSha256) &&
    typeof actual.changeSetArn === "string" &&
    /^arn:aws:cloudformation:ca-central-1:402010193138:changeSet\/[A-Za-z0-9-]+\/[a-f0-9-]{36}$/.test(actual.changeSetArn));
}

const response = (status, extra = {}) => ({ status, installationAuthorized: false, stages: [], ...extra });
const tenantWorkloadIds = ["TenantBusinessControlDenyRule", "TenantControlListenerRule", "TenantListenerRule",
  "TenantService", "TenantTargetGroup", "TenantTaskDefinition"];

export function renderFirstOpenSharedWithdrawal({ inputs, actual, drained, tenant } = {}) {
  const candidate = renderFirstOpenSharedInstallCandidate(inputs);
  const platform = candidate.stages.find(item => item.side === "platform" && item.templateSha256 === actual?.platform?.templateSha256);
  const cell = candidate.stages.find(item => item.side === "cell");
  if (!observedStage(platform, actual?.platform) || !observedStage(cell, actual?.cell)) return response("STOP_UNCONFIRMED_STACK");
  const platformHasWeb = Object.hasOwn(platform.template.Resources, "Service");
  if (!drained || drained.fromTemplateSha256 !== platform.templateSha256 || drained.newApprovalsBlocked !== true ||
    drained.childrenRemaining !== 0 || drained.ambiguitiesRemaining !== 0 || !isDigest(drained.readbackSha256)) {
    return response("WAIT_HOLD_AND_DRAIN");
  }
  if (tenant) {
    const target = candidate.databasePlan.tenant;
    if (!target) return response("STOP_TENANT_BINDING");
    const workloadIds = Object.hasOwn(candidate.tenantListenerSlots, 8443) ? tenantWorkloadIds :
      tenantWorkloadIds.filter(id => id !== "TenantControlListenerRule");
    const tenantStackName = typeof inputs.databases?.tenantIdentity?.appInstanceId === "string"
      ? awsSandboxTenantStackName(inputs.databases.tenantIdentity.appInstanceId) : null;
    const stackPrefix = `arn:aws:cloudformation:${region}:${account}:stack/${tenantStackName}/`;
    if (!tenantStackName || tenant.stackName !== tenantStackName || typeof tenant.stackId !== "string" ||
      !tenant.stackId.startsWith(stackPrefix) || !/^[a-f0-9-]{36}$/.test(tenant.stackId.slice(stackPrefix.length)) ||
      !["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(tenant.stackStatus) || tenant.state !== "confirmed" ||
      !isDigest(tenant.templateSha256) || tenant.templateSha256 !== tenant.reviewedTemplateSha256 || !isDigest(tenant.readbackSha256) ||
      !Array.isArray(tenant.logicalResources) || hash([...tenant.logicalResources].sort()) !== hash(workloadIds) ||
      tenant.database !== target.database || tenant.role !== candidate.databasePlan.applicationRole) return response("STOP_UNCONFIRMED_TENANT");
    return response("REVIEW_TENANT_ONLY_WITHDRAWAL", { tenant: {
      stackId: tenant.stackId, reviewedTemplateSha256: tenant.templateSha256, logicalResources: [...workloadIds],
      database: target.database, role: candidate.databasePlan.applicationRole, action: "withdraw-reviewed-tenant-workload-and-revoke-tenant-login-only",
    }, retain: ["platform-stack", "cell-stack", "shared-alb", "shared-rds-instance", "techlong_control", target.database] });
  }
  if (!platformHasWeb) return response("REVIEW_PARKED_SHARED_ENVIRONMENT", { retain: ["shared-alb", "shared-rds-instance", "cell-bindings"] });
  const next = structuredClone(platform.template);
  for (const resource of ["Service", webRule, webDns]) delete next.Resources[resource];
  const stopWeb = stage("platform", "withdraw-web-only-shared-retained", next, platform.template);
  return response("REVIEW_WEB_ONLY_WITHDRAWAL", { stages: [stopWeb],
    retain: ["cell-bindings", "tenant-workloads", "shared-alb", "shared-rds-instance", "shared-routes", "first-open-role-until-task-exit-readback"] });
}

const trialDatabase = "FirstOpenPostgresDatabase";
const trialDbArn = `arn:aws:rds:${region}:${account}:db:${FIRST_OPEN_SHARED_RDS_INSTANCE_ID}`;
const retainedPrivateResources = [trialDatabase, "FirstOpenPostgresParameters", rdsGroup,
  "FirstOpenPostgresSubnetGroup", "FirstOpenSharedRdsRouteTable", "FirstOpenSharedRdsSubnetA", "FirstOpenSharedRdsSubnetB",
  "FirstOpenSharedRdsSubnetRouteA", "FirstOpenSharedRdsSubnetRouteB"];
const trialDatabaseRules = ["FirstOpenPostgresIngressTenantApi", "FirstOpenPostgresIngressWeb",
  "FirstOpenSharedTenantApiToRds", "FirstOpenSharedWebToRds"];
const trialEdgeResources = [alb, albGroup, businessListener, controlListener, webTarget, webRule,
  "FirstOpenSharedAlbToTenantApi", "FirstOpenSharedAlbToWeb", "FirstOpenSharedApplicationInternetRoute",
  "FirstOpenSharedApplicationRouteTable", "FirstOpenSharedApplicationSubnetA", "FirstOpenSharedApplicationSubnetB",
  "FirstOpenSharedApplicationSubnetRouteA", "FirstOpenSharedApplicationSubnetRouteB", "FirstOpenSharedDynamoDbGateway",
  "FirstOpenSharedS3Gateway"];
const empty = object => Object.keys(object).length === 0;
const removed = keys => Object.fromEntries(keys.map(name => [name, "Remove"]));

function trialPlatformExitStages(platform, original, direct) {
  const protectedResources = [...Object.keys(original.Resources), ...retainedPrivateResources.filter(name => !direct || name !== trialDatabase)];
  const knownTrialResources = [...retainedPrivateResources, ...trialDatabaseRules, ...trialEdgeResources, webGroup, tenantGroup];
  requireScope(hash(platform.differences.resources) === hash(Object.fromEntries(knownTrialResources.map(name => [name, "Add"]))) &&
    empty(platform.differences.parameters), "TRIAL_ENVIRONMENT_DELTA");
  const detachedTemplate = structuredClone(platform.template);
  for (const group of [webGroup, tenantGroup]) {
    detachedTemplate.Resources[group].Properties.SecurityGroupIngress = [];
    detachedTemplate.Resources[group].Properties.SecurityGroupEgress = structuredClone(absentEgress);
  }
  for (const name of trialDatabaseRules) delete detachedTemplate.Resources[name];
  const expectedDetach = { ...removed(trialDatabaseRules), [webGroup]: "Modify", [tenantGroup]: "Modify" };
  if (direct) {
    const database = detachedTemplate.Resources[trialDatabase];
    requireScope(database.Type === "AWS::RDS::DBInstance" && database.DeletionPolicy === "Retain" &&
      database.UpdateReplacePolicy === "Retain" && database.Properties.DBInstanceIdentifier === FIRST_OPEN_SHARED_RDS_INSTANCE_ID &&
      database.Properties.DeletionProtection === true, "TRIAL_DISPOSABLE_DATABASE_DELTA");
    database.DeletionPolicy = "Delete";
    database.Properties.DeletionProtection = false;
    database.Properties.DeleteAutomatedBackups = true;
    expectedDetach[trialDatabase] = "Modify";
  }
  const detach = stage("platform", direct ? "trial-detach-and-disarm-disposable-rds" : "trial-detach-application-connections",
    detachedTemplate, platform.template);
  requireScope(hash(detach.differences.resources) === hash(expectedDetach) &&
    empty(detach.differences.parameters) && empty(detach.differences.outputs), "TRIAL_DETACH_DELTA");

  // The previous update removes inline incoming references to the ALB group.
  // Both application groups remain closed and stack-owned under their Retain policies.
  const exitTemplate = structuredClone(detachedTemplate);
  const retireResources = direct ? [...trialEdgeResources, trialDatabase] : trialEdgeResources;
  for (const name of retireResources) {
    requireScope(exitTemplate.Resources[name].DeletionPolicy !== "Retain", "TRIAL_EDGE_RETAIN");
    delete exitTemplate.Resources[name];
  }
  for (const name of Object.keys(exitTemplate.Outputs)) {
    if (!Object.hasOwn(original.Outputs, name) && (direct || !sharedDbOutputs.includes(name))) delete exitTemplate.Outputs[name];
  }
  const withdraw = stage("platform", direct ? "trial-retire-edge-and-disposable-rds" : "trial-withdraw-edge-and-application-network",
    exitTemplate, detachedTemplate);
  requireScope(hash(withdraw.differences.resources) === hash(removed(retireResources)) && empty(withdraw.differences.parameters) &&
    protectedResources.every(name => hash(exitTemplate.Resources[name]) === hash(platform.template.Resources[name])) &&
    (direct || exitTemplate.Resources[trialDatabase].Properties.DeletionProtection === true), "TRIAL_WITHDRAWAL_DELTA");
  return { detach, withdraw, protectedResources };
}

const hasTrialChangeSet = (stage, receipt, earlier) => observedStage(stage, receipt) &&
  earlier.every(previous => receipt.changeSetArn !== previous.changeSetArn);
const utcTime = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) ? Date.parse(value) : NaN;

function observedUnchangedTrialCell(stackId, receipt, exitStarted, time) {
  const observed = utcTime(receipt.observedAt);
  return receipt.stackId === stackId && receipt.stackStatus === "UPDATE_COMPLETE" &&
    receipt.originalSha256 === originalDigests.cell && receipt.pendingChangeSets === 0 &&
    receipt.applyOutcome === "not-attempted" && receipt.changeSetArn === undefined &&
    isDigest(receipt.applyAttemptReadbackSha256) && isDigest(receipt.readbackSha256) &&
    Number.isFinite(observed) && observed >= exitStarted && observed <= time;
}

function observedUnusedTrialExports(platform, unchangedCell, receipt, time, requireRowReadbacks) {
  const observed = utcTime(receipt?.observedAt);
  if (!Number.isFinite(observed) || observed < utcTime(unchangedCell.observedAt) || observed > time ||
    receipt.platformTemplateSha256 !== platform.templateSha256 || receipt.complete !== true ||
    !Array.isArray(receipt.checkedExportNames)) return false;
  const names = Object.keys(platform.differences.outputs)
    .flatMap(name => platform.template.Outputs[name]?.Export?.Name ?? []);
  const namesSha256 = hash(names.sort());
  if (hash([...receipt.checkedExportNames].sort()) !== namesSha256) return false;
  if (!requireRowReadbacks) return true;
  const exhausted = nextToken => nextToken === undefined || nextToken === null || nextToken === "";
  return exhausted(receipt.nextToken) && Array.isArray(receipt.checkedExports) && receipt.checkedExports.length === 17 &&
    receipt.checkedExports.every(row => row?.activeImports === 0 && row.complete === true &&
      typeof row.exportName === "string" && isDigest(row.readbackSha256) && exhausted(row.nextToken)) &&
    hash(receipt.checkedExports.map(row => row.exportName).sort()) === namesSha256;
}

function observedTimelyTrialDetach(receipt, exportsUnused, time, exitBy) {
  const started = utcTime(receipt.startedAt);
  const observed = utcTime(receipt.observedAt);
  return receipt.exportsUnusedReadbackSha256 === exportsUnused.readbackSha256 &&
    Number.isFinite(started) && started >= utcTime(exportsUnused.observedAt) && started <= utcTime(exitBy) &&
    Number.isFinite(observed) && observed >= started && observed <= time;
}

function observedTrialResource(receipt, dbiResourceId) {
  return receipt?.dbInstanceIdentifier === FIRST_OPEN_SHARED_RDS_INSTANCE_ID &&
    receipt.dbInstanceArn === trialDbArn && receipt.dbiResourceId === dbiResourceId;
}

function ownedTrialResource(actual) {
  const database = actual.resources.rdsOwnership;
  return observedTrialResource(database, actual.resources.dbiResourceId) &&
    database.logicalId === trialDatabase && database.ownerStackId === actual.platform.stackId &&
    database.installChangeSetArn === actual.platform.changeSetArn &&
    database.installReadbackSha256 === actual.platform.readbackSha256 &&
    database.createdByTrial === true && database.nameAbsentBeforeTrial === true && isDigest(database.readbackSha256);
}

function observedBetween(value, earliest, latest) {
  const observed = utcTime(value);
  return Number.isFinite(observed) && observed >= earliest && observed <= latest;
}

function availableDisposableTrialResource(receipt, resource, previous, protection, time) {
  return observedTrialResource(receipt, resource.dbiResourceId) && receipt.status === "available" &&
    receipt.deletionProtection === protection && receipt.syntheticOnly === true &&
    receipt.activeConsumers === 0 && receipt.openDbConnections === 0 &&
    receipt.ownershipReadbackSha256 === resource.rdsOwnership.readbackSha256 &&
    receipt.afterReadbackSha256 === previous.readbackSha256 && isDigest(receipt.readbackSha256) &&
    observedBetween(receipt.observedAt, utcTime(previous.observedAt), time);
}

function timelyTrialRetirementMutation(receipt, previous, time, submitBy) {
  return receipt.afterReadbackSha256 === previous.readbackSha256 &&
    observedBetween(receipt.startedAt, utcTime(previous.observedAt), utcTime(submitBy)) &&
    observedBetween(receipt.observedAt, utcTime(receipt.startedAt), time);
}

const trialPrivateDependencies = retainedPrivateResources.filter(name => name !== trialDatabase);
const trialClosedApplicationGroups = [webGroup, tenantGroup];

function trialDependencyPhysicalId(type, value) {
  if (typeof value !== "string") return false;
  if (type === "AWS::RDS::DBSubnetGroup" || type === "AWS::RDS::DBParameterGroup") {
    return /^[a-zA-Z][a-zA-Z0-9-]{0,254}$/.test(value);
  }
  const prefix = { "AWS::EC2::SecurityGroup": "sg", "AWS::EC2::Subnet": "subnet", "AWS::EC2::RouteTable": "rtb",
    "AWS::EC2::SubnetRouteTableAssociation": "rtbassoc" }[type];
  return Boolean(prefix && id(prefix).test(value));
}

function armProvedTrialPrivateDependencies(withdraw, detached, evidence, resource, rdsDisarmed, time) {
  if (!observedTrialResource(evidence, resource.dbiResourceId) || evidence.stackId !== detached.stackId ||
    evidence.installChangeSetArn !== resource.rdsOwnership.installChangeSetArn ||
    evidence.installReadbackSha256 !== resource.rdsOwnership.installReadbackSha256 ||
    evidence.platformTemplateSha256 !== detached.templateSha256 || evidence.afterReadbackSha256 !== rdsDisarmed.readbackSha256 ||
    !isDigest(evidence.readbackSha256) || !observedBetween(evidence.observedAt, utcTime(rdsDisarmed.observedAt), time) ||
    !Array.isArray(evidence.rows) || evidence.rows.length < trialPrivateDependencies.length ||
    evidence.rows.length > trialPrivateDependencies.length + trialClosedApplicationGroups.length) return null;
  const names = new Set(), ids = new Set();
  const template = structuredClone(withdraw.template);
  for (const row of evidence.rows) {
    const name = row?.logicalId;
    const closedGroup = trialClosedApplicationGroups.includes(name);
    if ((!trialPrivateDependencies.includes(name) && !closedGroup) || names.has(name) ||
      !trialDependencyPhysicalId(row.type, row.physicalId) || ids.has(row.physicalId) ||
      row.type !== template.Resources[name].Type || row.ownerStackId !== detached.stackId ||
      row.createdByTrial !== true || row.otherConsumers !== 0) return null;
    const asset = template.Resources[name];
    requireScope(asset.DeletionPolicy === "Retain" && asset.UpdateReplacePolicy === "Retain", "TRIAL_PRIVATE_DEPENDENCY_POLICY");
    if (closedGroup && (asset.Properties.SecurityGroupIngress.length !== 0 ||
      hash(asset.Properties.SecurityGroupEgress) !== hash(absentEgress))) return null;
    names.add(name);
    ids.add(row.physicalId);
    asset.DeletionPolicy = "Delete";
  }
  if (!trialPrivateDependencies.every(name => names.has(name))) return null;
  const armed = stage("platform", "trial-retire-edge-and-disposable-rds-arm-private-expiry", template, detached.template);
  const policyOnly = Object.fromEntries([...names].map(name => [name, "Modify"]));
  requireScope(hash(armed.differences.resources) === hash({ ...withdraw.differences.resources, ...policyOnly }) &&
    hash(armed.differences.parameters) === hash(withdraw.differences.parameters) &&
    hash(armed.differences.outputs) === hash(withdraw.differences.outputs), "TRIAL_PRIVATE_EXPIRY_DELTA");
  return { stage: armed, policyOnlyResources: [...names] };
}

/** Project one review step for the two-hour environment trial from supplied readbacks.
 * The reviewer supplies the independent receipts and the current attempt state. */
function renderTrialExit({ inputs, actual, drained, cellRestored, exportsUnused,
  platformDetached, platformWithdrawn, rdsReadback, nextAttempt, observedAt,
  cloudShellWithdrawn, rdsAvailable, rdsDisarmed, residualOwnership, manualRdsHandoff, retainedSource,
  trialScopeSha256 = inputs?.trialScopeSha256,
  trialTiming = inputs?.trialTiming } = {}, direct) {
  const trialWindow = resolveFirstOpenSharedTrialTiming(trialScopeSha256, trialTiming);
  const platformOnlyReviewSha256 = inputs?.platformOnlyReviewSha256;
  const platformOnly = platformOnlyReviewSha256 !== undefined;
  const manual = manualRdsHandoff === true;
  if (!trialWindow || (trialWindow.directEcr && !direct) || (manual && (!direct || !trialWindow.platformOnly || !platformOnly)) ||
    (inputs?.trialScopeSha256 !== undefined && inputs.trialScopeSha256 !== trialScopeSha256) ||
    (inputs?.trialTiming !== undefined && inputs.trialTiming !== trialTiming) ||
    (trialWindow.platformOnly === true && platformOnlyReviewSha256 !== trialWindow.platformOnlyReviewSha256)) return response("STOP_TRIAL_SCOPE");
  const parentTrialScopeSha256 = trialWindow.parentTrialScopeSha256 ?? trialScopeSha256;
  if (platformOnly && (!trialWindow.directEcr ||
    !checkedPlatformOnlyReview(platformOnlyReviewSha256, parentTrialScopeSha256, inputs.handoff, inputs.native))) {
    return response("STOP_TRIAL_SCOPE");
  }
  const time = utcTime(observedAt);
  const openedAt = utcTime(trialWindow.opensAt);
  if (!Number.isFinite(time) || time < openedAt || time >= utcTime(trialWindow.closesAt)) {
    return response("STOP_TRIAL_WINDOW_CLOSED");
  }
  if (inputs?.native !== undefined) return response("STOP_TRIAL_SCOPE");
  const cellAtOriginal = actual?.cell?.state === "confirmed-original";
  if (platformOnly && !cellAtOriginal) return response("STOP_UNCONFIRMED_STACK");
  if ((cellAtOriginal && cellRestored) ||
    (!cellAtOriginal && !cellRestored && (exportsUnused || platformDetached || platformWithdrawn || rdsReadback)) ||
    (!exportsUnused && (platformDetached || platformWithdrawn || rdsReadback)) ||
    (!platformDetached && (platformWithdrawn || rdsReadback || (direct && rdsDisarmed))) ||
    (!platformWithdrawn && rdsReadback) || (direct && !rdsAvailable && platformDetached)) {
    return response("STOP_TRIAL_RECEIPT_CHAIN");
  }
  const installInputs = trialWindow.directEcr ? { ...inputs, trialScopeSha256, trialTiming } : inputs;
  const [platform, cell] = renderFirstOpenSharedInstallCandidate(installInputs).stages;
  const resource = actual?.resources;
  const trialAlbArn = new RegExp(`^arn:aws:elasticloadbalancing:${region}:${account}:loadbalancer/app/${sharedAlbName}/[a-f0-9]{16}$`);
  const exitStarted = utcTime(drained?.exitStartedAt);
  const cellConfirmed = cellAtOriginal
    ? observedUnchangedTrialCell(WEB_INSTALL_STACKS.cell, actual.cell, exitStarted, time)
    : observedStage(cell, actual?.cell);
  if (!observedStage(platform, actual?.platform) || !cellConfirmed ||
    !trialAlbArn.test(resource?.albArn) || !/^db-[A-Z0-9]{16,32}$/.test(resource?.dbiResourceId) || !isDigest(resource?.readbackSha256)) {
    return response("STOP_UNCONFIRMED_STACK");
  }
  if (trialWindow.directEcr && ![actual.platform, actual.cell, resource, resource.rdsOwnership].every(receipt =>
    receipt?.trialScopeSha256 === trialScopeSha256 && observedBetween(receipt.observedAt, openedAt, time))) {
    return response("STOP_TRIAL_SCOPE_READBACK");
  }
  if (direct && !ownedTrialResource(actual)) return response("STOP_TRIAL_RDS_OWNERSHIP_UNCONFIRMED");
  const originalCell = loadOriginal(inputs.basis, "cell");
  const restore = platformOnly ? null : stage("cell", "trial-restore-original-cell-outputs", originalCell, cell.template);
  requireScope(platformOnly || (empty(restore.differences.resources) && empty(restore.differences.parameters)), "TRIAL_CELL_RESTORE_DELTA");
  const originalCellTemplateSha256 = platformOnly ? hash(originalCell) : restore.templateSha256;
  const heldCellSha256 = cellAtOriginal ? originalCellTemplateSha256 : cell.templateSha256;
  const freezeDeadline = direct ? trialWindow.freezeBy : trialWindow.exitBy;
  if (!Number.isFinite(exitStarted) || exitStarted < openedAt || exitStarted > utcTime(freezeDeadline) ||
    exitStarted > time || drained.platformTemplateSha256 !== platform.templateSha256 || drained.cellTemplateSha256 !== heldCellSha256 ||
    drained.newApprovalsBlocked !== true || !isDigest(drained.readbackSha256) ||
    (manual ? !observedBetween(drained.observedAt, exitStarted, time) : drained.temporaryIngressAbsent !== true) ||
    [drained.childrenRemaining, drained.ambiguitiesRemaining, drained.inFlightOperations, drained.activeConsumers,
      drained.openDbConnections].some(count => count !== 0)) {
    return response("WAIT_HOLD_AND_DRAIN");
  }
  const confirmedCloudShellWithdrawal = earliest => drained.temporaryIngressAbsent === true &&
    cloudShellWithdrawn?.environmentAbsent === true && cloudShellWithdrawn.eniAbsent === true &&
    cloudShellWithdrawn.targetIngressAbsent === true && cloudShellWithdrawn.sourceGroupAbsent === true &&
    cloudShellWithdrawn.dbArn === trialDbArn && cloudShellWithdrawn.dbiResourceId === resource.dbiResourceId &&
    isDigest(cloudShellWithdrawn.withdrawalSha256) && drained.cloudShellWithdrawalSha256 === cloudShellWithdrawn.withdrawalSha256 &&
    (!trialWindow.directEcr || cloudShellWithdrawn.trialScopeSha256 === trialScopeSha256) &&
    observedBetween(cloudShellWithdrawn.observedAt, earliest, time) &&
    observedBetween(drained.observedAt, manual ? exitStarted : Math.max(exitStarted, utcTime(cloudShellWithdrawn.observedAt)), time);
  if (direct && !manual && !confirmedCloudShellWithdrawal(openedAt)) {
    return response("WAIT_TRIAL_CLOUDSHELL_WITHDRAWAL");
  }

  const review = (step, status, payload, after) => nextAttempt?.step === step && nextAttempt.outcome === "not-attempted" &&
    isDigest(nextAttempt.readbackSha256) && (!direct || (nextAttempt.afterReadbackSha256 === after.readbackSha256 &&
      observedBetween(nextAttempt.observedAt, utcTime(after.observedAt), time))) ? response(status,
      platformOnly ? { ...payload, platformOnlyReviewSha256 } : payload) :
    response("WAIT_TRIAL_MUTATION_READBACK", { step });
  const submitBy = utcTime(trialWindow.submitBy);
  if (direct ? (!platformWithdrawn && (manual ? time >= submitBy : time > submitBy)) :
    (!cellRestored && !platformDetached && time > utcTime(trialWindow.exitBy))) {
    return response("STOP_TRIAL_EXIT_RESERVE_EXHAUSTED");
  }
  if (!cellAtOriginal && !cellRestored) {
    return review("cellRestore", "REVIEW_TRIAL_CELL_RESTORE", { stages: [restore], originalCellSha256: originalDigests.cell }, drained);
  }
  const installed = [actual.platform, actual.cell];
  if (!cellAtOriginal && (!hasTrialChangeSet(restore, cellRestored, installed) ||
    (direct && !timelyTrialRetirementMutation(cellRestored, drained, time, trialWindow.submitBy)))) {
    return response("STOP_TRIAL_CELL_RESTORE_UNCONFIRMED");
  }
  const linkedReadback = cellAtOriginal
    ? exportsUnused?.cellOriginalReadbackSha256 === actual.cell.readbackSha256
    : exportsUnused?.cellRestoreReadbackSha256 === cellRestored.readbackSha256;
  if (exportsUnused?.cellTemplateSha256 !== originalCellTemplateSha256 || !linkedReadback ||
    exportsUnused.activeImports !== 0 || !isDigest(exportsUnused.readbackSha256) ||
    ((cellAtOriginal || direct) &&
      !observedUnusedTrialExports(platform, cellAtOriginal ? actual.cell : cellRestored, exportsUnused, time, platformOnly))) {
    return response(platformDetached ? "STOP_TRIAL_RECEIPT_CHAIN" : "WAIT_TRIAL_EXPORT_RELEASE");
  }

  const { detach, withdraw, protectedResources } = trialPlatformExitStages(platform, loadOriginal(inputs.basis, "platform"), direct);
  const providerReview = { protectedResources, requiresExactChangeSet: true, requireNoReplacements: true };
  const earlier = cellAtOriginal ? [actual.platform] : [...installed, cellRestored];
  if (direct && !availableDisposableTrialResource(rdsAvailable, resource, exportsUnused, true, time)) {
    return response("WAIT_TRIAL_AVAILABLE_DISPOSABLE_RDS");
  }
  if (manual && (retainedSource?.trialScopeSha256 !== trialScopeSha256 || retainedSource.dbiResourceId !== resource.dbiResourceId ||
    !isDigest(retainedSource.readbackSha256) || rdsAvailable.sourceBindingSha256 !== retainedSource.readbackSha256 ||
    !observedBetween(retainedSource.observedAt, utcTime(actual.platform.observedAt), utcTime(rdsAvailable.observedAt)) ||
    (!platformDetached && (drained.temporaryIngressAbsent !== false || cloudShellWithdrawn !== undefined)))) {
    return response("WAIT_TRIAL_RETAINED_CLOUDSHELL");
  }
  if (!platformDetached) return review(direct ? "platformDetachDisarm" : "platformDetach",
    direct ? "REVIEW_TRIAL_PLATFORM_DETACH_DISARM" : "REVIEW_TRIAL_PLATFORM_DETACH", { stages: [detach], providerReview }, rdsAvailable);
  if (!hasTrialChangeSet(detach, platformDetached, earlier) ||
    (manual && utcTime(platformDetached.startedAt) >= submitBy) ||
    (direct ? !timelyTrialRetirementMutation(platformDetached, rdsAvailable, time, trialWindow.submitBy) :
      (cellAtOriginal && !observedTimelyTrialDetach(platformDetached, exportsUnused, time, trialWindow.exitBy)))) {
    return response("STOP_TRIAL_PLATFORM_DETACH_UNCONFIRMED");
  }
  if (direct && (!availableDisposableTrialResource(rdsDisarmed, resource, platformDetached, false, time) ||
    (manual && rdsDisarmed.sourceBindingSha256 !== retainedSource.readbackSha256))) {
    return response("WAIT_TRIAL_RDS_DISARM_READBACK");
  }
  if (manual && (!confirmedCloudShellWithdrawal(utcTime(rdsDisarmed.observedAt)) ||
    cloudShellWithdrawn.sourceBindingSha256 !== retainedSource.readbackSha256)) {
    return response("WAIT_TRIAL_CLOUDSHELL_WITHDRAWAL");
  }
  let withdrawal = withdraw;
  let after = rdsDisarmed;
  if (direct && residualOwnership !== undefined) {
    const armed = armProvedTrialPrivateDependencies(withdraw, detach, residualOwnership, resource, rdsDisarmed, time);
    if (!armed) return response("STOP_TRIAL_PRIVATE_OWNERSHIP_UNCONFIRMED");
    withdrawal = armed.stage;
    providerReview.permittedDeletionPolicyUpdates = armed.policyOnlyResources;
    after = residualOwnership;
  }
  if (!platformWithdrawn) {
    if (manual && !observedBetween(nextAttempt?.observedAt, utcTime(cloudShellWithdrawn.observedAt), time)) {
      return response("WAIT_TRIAL_MUTATION_READBACK", { step: "platformRetirement" });
    }
    return review(direct ? "platformRetirement" : "platformWithdrawal",
      direct ? "REVIEW_TRIAL_DIRECT_RETIREMENT" : "REVIEW_TRIAL_PLATFORM_WITHDRAWAL", { stages: [withdrawal], providerReview }, after);
  }
  if (!hasTrialChangeSet(withdrawal, platformWithdrawn, [...earlier, platformDetached]) ||
    platformWithdrawn.albArn !== resource.albArn || platformWithdrawn.albAbsent !== true || platformWithdrawn.remainingPublicIpv4 !== 0 ||
    (manual && !(utcTime(platformWithdrawn.startedAt) >= utcTime(cloudShellWithdrawn.observedAt) &&
      utcTime(platformWithdrawn.startedAt) < submitBy)) ||
    (direct && (!timelyTrialRetirementMutation(platformWithdrawn, after, time, trialWindow.submitBy) ||
      platformWithdrawn.cloudShellWithdrawalSha256 !== cloudShellWithdrawn.withdrawalSha256 ||
      platformWithdrawn.cloudShellAbsent !== true))) {
    return response("STOP_TRIAL_EDGE_RELEASE_UNCONFIRMED");
  }

  const dbInstanceIdentifier = FIRST_OPEN_SHARED_RDS_INSTANCE_ID;
  const rds = { dbInstanceIdentifier, dbiResourceId: resource.dbiResourceId };
  const rdsObservedAt = utcTime(rdsReadback?.observedAt);
  if (direct) {
    if (!(observedTrialResource(rdsReadback, rds.dbiResourceId) && rdsReadback.status === "absent" &&
      rdsReadback.operation === "DescribeDBInstances" &&
      ["DBInstanceNotFound", "DBInstanceNotFoundFault"].includes(rdsReadback.errorCode) &&
      rdsReadback.platformWithdrawalReadbackSha256 === platformWithdrawn.readbackSha256 &&
      rdsReadback.ownershipReadbackSha256 === resource.rdsOwnership.readbackSha256 && isDigest(rdsReadback.readbackSha256) &&
      observedBetween(rdsReadback.observedAt, utcTime(platformWithdrawn.observedAt), time))) {
      return response("WAIT_TRIAL_RDS_ABSENCE_READBACK");
    }
    return response("TRIAL_DIRECT_RETIREMENT_READBACK_COMPLETE", {
      ...(trialWindow.directEcr ? { trialScopeSha256 } : {}),
      ...(platformOnly ? { platformOnlyReviewSha256 } : {}),
      rds: { ...rds, dbInstanceArn: trialDbArn, status: "absent", readbackSha256: rdsReadback.readbackSha256,
        ownershipReadbackSha256: resource.rdsOwnership.readbackSha256 },
      platform: { stackId: platformWithdrawn.stackId, templateSha256: platformWithdrawn.templateSha256,
        readbackSha256: platformWithdrawn.readbackSha256 },
      exitedAt: new Date(rdsObservedAt).toISOString(),
      durableRetentionDeadline: new Date(rdsObservedAt + trialWindow.retentionHours * 3_600_000).toISOString(),
    });
  }
  if (!Number.isFinite(rdsObservedAt) || rdsObservedAt < exitStarted || rdsObservedAt > time ||
    rdsReadback.dbInstanceIdentifier !== dbInstanceIdentifier || rdsReadback.dbiResourceId !== rds.dbiResourceId ||
    rdsReadback.platformWithdrawalReadbackSha256 !== platformWithdrawn.readbackSha256 || !isDigest(rdsReadback.readbackSha256)) {
    return response("WAIT_TRIAL_RDS_READBACK");
  }
  if (rdsReadback.status === "available") {
    return review("rdsStop", "REVIEW_TRIAL_RDS_STOP", { rds: { ...rds, action: "rds:StopDBInstance",
      dbInstanceArn: `arn:aws:rds:${region}:${account}:db:${dbInstanceIdentifier}` } });
  }
  if (rdsReadback.status !== "stopped") return response("WAIT_TRIAL_RDS_READBACK");
  const automaticRestartTime = rdsReadback.automaticRestartTime ?? null;
  if (automaticRestartTime !== null && (!Number.isFinite(utcTime(automaticRestartTime)) || utcTime(automaticRestartTime) <= time)) {
    return response("WAIT_TRIAL_RDS_READBACK");
  }
  return response("TRIAL_STOP_READBACK_COMPLETE", { rds: { ...rds, status: "stopped", automaticRestartTime },
    durableRetentionDeadline: new Date(rdsObservedAt + trialWindow.retentionHours * 3_600_000).toISOString() });
}

export function renderFirstOpenSharedTrialExit(request) {
  return renderTrialExit(request, false);
}

export function renderFirstOpenSharedTrialRetirement(request) {
  return renderTrialExit(request, true);
}
