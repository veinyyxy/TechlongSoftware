import { createHash } from "node:crypto";
import { canonical, hash, references } from "../temporary-idle/environment-cfn.mjs";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { FIRST_OPEN_BASELINE_BUCKET, FIRST_OPEN_BASELINE_OBJECTS } from "../../lib/deployments/execution/first-onboarding-baseline-versions.ts";
import { COST_CONTROL_SCOPE_V1 } from "../../lib/deployments/execution/sandbox-cost-controls-v1.ts";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, isFirstOpenSharedRdsEndpoint } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import { awsSandboxTenantStackName } from "../../lib/deployments/cloudformation/tenant-stack.ts";
import {
  FIRST_OPEN_SHARED_ALB_ARN_OUTPUT, FIRST_OPEN_SHARED_ALB_DNS_OUTPUT, FIRST_OPEN_SHARED_ALB_SECURITY_GROUP_OUTPUT,
  FIRST_OPEN_SHARED_ALB_ZONE_OUTPUT, FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT, FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT,
  FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT, FIRST_OPEN_SHARED_WEB_TARGET_GROUP_OUTPUT,
  FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT, isFirstOpenSharedIngress,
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
const webGroupOutput = "FirstOpenPlatformWebSecurityGroupId";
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

function checkedEdge(edge) {
  const acm = /^arn:aws:acm:ca-central-1:402010193138:certificate\/[a-f0-9-]{36}$/;
  const trust = /^arn:aws:elasticloadbalancing:ca-central-1:402010193138:truststore\/[A-Za-z0-9-]+\/[a-f0-9]{16}$/;
  requireScope(edge && isDigest(edge.evidenceSha256) && acm.test(edge.certificateArn) && trust.test(edge.trustStoreArn) &&
    edge.certificateStatus === "ISSUED" && Array.isArray(edge.certificateNames) &&
    edge.certificateNames.includes("*.sandbox.techlong.cloud") &&
    /^[A-Z0-9]{4,32}$/.test(edge.hostedZoneId), "EDGE_IDENTITIES");
}

function gatewayPolicy(service, media) {
  const allow = (Action, Resource) => ({ Effect: "Allow", Principal: "*", Action, Resource });
  if (service === "dynamodb") return [allow(["dynamodb:GetItem", "dynamodb:PutItem"], COST_CONTROL_SCOPE_V1.tableArn)];
  const objects = Object.values(FIRST_OPEN_BASELINE_OBJECTS).map(object => `arn:aws:s3:::${FIRST_OPEN_BASELINE_BUCKET}/${object.key}`);
  return [
    allow("s3:GetObject", `arn:aws:s3:::prod-${region}-starport-layer-bucket/*`),
    allow("s3:GetObjectVersion", objects),
    allow("s3:ListBucket", `arn:aws:s3:::${media}`),
    allow(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], `arn:aws:s3:::${media}/*`),
  ];
}

function addGateways(platform, network, applicationRouteTable) {
  const { gatewayEndpoints, tenantMediaBucket } = network;
  requireScope(gatewayEndpoints && Object.keys(gatewayEndpoints).sort().join(",") === "dynamodb,s3" &&
    typeof tenantMediaBucket === "string" && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(tenantMediaBucket), "GATEWAY_SCOPE");
  for (const [service, logicalId] of [["s3", "FirstOpenSharedS3Gateway"], ["dynamodb", "FirstOpenSharedDynamoDbGateway"]]) {
    const record = gatewayEndpoints[service];
    const serviceName = `com.amazonaws.${region}.${service}`;
    requireScope(record && Object.keys(record).sort().join(",") === "exactEndpointAbsent,mode,readbackSha256,serviceName,vpcId" &&
      record.serviceName === serviceName && isDigest(record.readbackSha256) && record.vpcId === network.vpcId &&
      record.mode === "add" && record.exactEndpointAbsent === true, "GATEWAY_BINDING");
    platform.Resources[logicalId] = { Type: "AWS::EC2::VPCEndpoint", Properties: {
      VpcEndpointType: "Gateway", VpcId: network.vpcId, ServiceName: serviceName, RouteTableIds: [applicationRouteTable],
      PolicyDocument: { Version: "2012-10-17", Statement: gatewayPolicy(service, tenantMediaBucket) },
    } };
    platform.Outputs[logicalId + "Id"] = { Value: ref(logicalId) };
  }
}

const sharedOutputValues = (vpcId, publicSubnets) => ({
  [sharedVpcOutput]: vpcId,
  [FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT]: { "Fn::Join": [",", publicSubnets] },
  [FIRST_OPEN_SHARED_ALB_ARN_OUTPUT]: ref(alb),
  [FIRST_OPEN_SHARED_ALB_DNS_OUTPUT]: get(alb, "DNSName"),
  [FIRST_OPEN_SHARED_ALB_ZONE_OUTPUT]: get(alb, "CanonicalHostedZoneID"),
  [FIRST_OPEN_SHARED_ALB_SECURITY_GROUP_OUTPUT]: get(albGroup, "GroupId"),
  [FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT]: ref(businessListener),
  [FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT]: ref(controlListener),
  [FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT]: get(tenantGroup, "GroupId"),
  [FIRST_OPEN_SHARED_WEB_TARGET_GROUP_OUTPUT]: ref(webTarget),
  [webGroupOutput]: get(webGroup, "GroupId"),
});
const sharedDbOutputs = ["FirstOpenPostgresHost", "FirstOpenPostgresResourceId", "FirstOpenPostgresPort",
  "FirstOpenPostgresInstanceIdentifier", "FirstOpenPostgresControlDatabase", "FirstOpenPostgresTenantDatabase"];
const exportName = output => "TechlongSandboxPlatformFirstOpenSharedV1-" + output;

function preparePlatform(original, network, dedicated, edge, databases) {
  const platform = structuredClone(original);
  const { vpcId } = network;
  const { publicSubnets, databaseSubnets, applicationRouteTable, publicRouteDependencies, privateRouteDependencies } = dedicated;
  Object.assign(platform.Resources, dedicated.resources);
  const { certificateArn, trustStoreArn } = edge;
  const tags = [{ Key: "Environment", Value: "aws-sandbox" }, { Key: "DeliveryTrack", Value: "first-open-shared-v1" }];
  const retained = resource => Object.assign(resource, { DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain" });
  const securityGroup = (description, ingress, egress) => ({ Type: "AWS::EC2::SecurityGroup", Properties: {
    GroupDescription: description, VpcId: vpcId, SecurityGroupIngress: ingress, SecurityGroupEgress: egress, Tags: tags,
  } });
  platform.Resources[albGroup] = securityGroup("Shared ALB HTTPS and mTLS ingress", [open(443), open(8443)], absentEgress);
  for (const [caller, label, egress] of [[webGroup, "Web", [open(443), open(8443)]], [tenantGroup, "TenantApi", [open(443)]]]) {
    platform.Resources[caller] = retained(securityGroup(`Shared ${label} task ingress from ALB only`,
      [{ ...tcp(3000), SourceSecurityGroupId: get(albGroup, "GroupId") }], egress));
    platform.Resources[`FirstOpenSharedAlbTo${label}`] = { Type: "AWS::EC2::SecurityGroupEgress", Properties: {
      GroupId: get(albGroup, "GroupId"), DestinationSecurityGroupId: get(caller, "GroupId"), ...tcp(3000),
    } };
    platform.Resources[`FirstOpenShared${label}ToRds`] = { Type: "AWS::EC2::SecurityGroupEgress", Properties: {
      GroupId: get(caller, "GroupId"), DestinationSecurityGroupId: get(rdsGroup, "GroupId"), ...tcp(5432),
    } };
  }
  platform.Resources[alb] = { Type: "AWS::ElasticLoadBalancingV2::LoadBalancer", DependsOn: publicRouteDependencies, Properties: {
    Name: sharedAlbName, Type: "application", Scheme: "internet-facing", IpAddressType: "ipv4",
    Subnets: publicSubnets, SecurityGroups: [get(albGroup, "GroupId")], Tags: tags,
    LoadBalancerAttributes: [
      { Key: "routing.http.preserve_host_header.enabled", Value: "true" },
      { Key: "routing.http.drop_invalid_header_fields.enabled", Value: "true" },
      { Key: "routing.http.desync_mitigation_mode", Value: "strictest" },
    ],
  } };
  for (const [logicalId, port] of [[businessListener, 443], [controlListener, 8443]]) {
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
    ListenerArn: ref(businessListener), Priority: 10, Conditions: [{ Field: "host-header", HostHeaderConfig: { Values: [platformDomain] } }],
    Actions: [{ Type: "forward", TargetGroupArn: ref(webTarget) }],
  } };
  addGateways(platform, network, applicationRouteTable);
  const rds = renderFirstOpenSharedRdsCandidate({
    vpcId, subnets: databaseSubnets, kmsKeyArn: databases?.kmsKeyArn, tenantIdentity: databases?.tenantIdentity,
    webGroupId: get(webGroup, "GroupId"), tenantApiGroupId: get(tenantGroup, "GroupId"),
  });
  rds.platform.Resources.FirstOpenPostgresSubnetGroup.DependsOn = privateRouteDependencies;
  Object.assign(platform.Resources, rds.platform.Resources);
  Object.assign(platform.Outputs, rds.platform.Outputs);
  for (const [name, Value] of Object.entries(sharedOutputValues(vpcId, publicSubnets))) {
    platform.Outputs[name] = { Value, Export: { Name: exportName(name) } };
  }
  for (const name of sharedDbOutputs) platform.Outputs[name].Export = { Name: exportName(name) };
  return { platform, rds };
}

function prepareCell(original, network, dedicated, handoff) {
  requireScope(handoff && handoff.ownersAndDependentsReviewed === true && isDigest(handoff.evidenceSha256),
    "CELL_OUTPUT_HANDOFF_SCOPE");
  const cell = structuredClone(original);
  const imported = source => ({ Value: { "Fn::ImportValue": exportName(source) } });
  for (const name of [...Object.keys(sharedOutputValues(network.vpcId, dedicated.publicSubnets)), ...sharedDbOutputs]) {
    cell.Outputs[name] = imported(name);
  }
  Object.assign(cell.Outputs, {
    VpcId: imported(sharedVpcOutput), SubnetIds: imported(FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT),
    TaskSecurityGroupId: imported(FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT),
    HttpsListenerArn: imported(FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT), ControlListenerArn: imported(FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT),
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

function prepareNativeWeb(prerequisite, cell, network, publicSubnets, edge, native, databases, databasePlan) {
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
  requireScope(logins && Object.keys(logins).length === Object.keys(webDbLogins).length &&
    Object.entries(webDbLogins).every(([name, [role]]) => logins[name]?.role === role) &&
    new Set(Object.values(logins).map(credential => credential.arn)).size === Object.keys(webDbLogins).length,
    "DISTINCT_DATABASE_ROLES");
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
    requireScope(isFirstOpenSharedIngress(ingress) && hash(ingress) === hash(reviewed.ingress) &&
      ingress.vpcId === network.vpcId && ingress.clusterArn.endsWith(":cluster/cell-sandbox-1") &&
      resourceBinding.version === "techlong/ecs-first-open-resources/v3" &&
      resourceBinding.inspector.sampling.platformStackId === WEB_INSTALL_STACKS.platform &&
      resourceBinding.inspector.sampling.cellStackId === WEB_INSTALL_STACKS.cell &&
      resourceBinding.inspector.route53Endpoint === "https://route53.amazonaws.com" &&
      resourceBinding.inspector.sampling.persistence.bucket === network.tenantMediaBucket &&
      resourceBinding.selection.instanceId === databases.tenantIdentity.appInstanceId &&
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

/** Render candidate shape only. Original bytes and checked projections are
 * prerequisites, while real resource availability and permissions are separate evidence. */
export function renderFirstOpenSharedInstallCandidate({ basis, network, networkEvidenceSha256, edge, databases, handoff, native } = {}) {
  const originals = { platform: loadOriginal(basis, "platform"), cell: loadOriginal(basis, "cell") };
  requireScope(network && isDigest(networkEvidenceSha256) && hash(network) === networkEvidenceSha256, "NETWORK_BINDING");
  const dedicated = renderFirstOpenDedicatedNetwork(network);
  checkedEdge(edge);
  const { platform, rds } = preparePlatform(originals.platform, network, dedicated, edge, databases);
  const prerequisite = stage("platform", "shared-platform-environment", platform, originals.platform);
  const cellTemplate = prepareCell(originals.cell, network, dedicated, handoff);
  const cell = stage("cell", "shared-cell-output-binding", cellTemplate, originals.cell);
  const stages = [prerequisite, cell];
  let iam = null;
  if (native) {
    const web = prepareNativeWeb(prerequisite, cell, network, dedicated.publicSubnets, edge, native, databases, rds.databasePlan);
    stages.push(stage("platform", "shared-native-web", web.platform, prerequisite.template));
    iam = web.iam;
  }
  return { topology, installationAuthorized: false, stages, databasePlan: rds.databasePlan, iam,
    tenantListenerSlots: { 443: [100, 101], 8443: [100] },
    tenantDnsHandoff: native?.enableOpening === true ? structuredClone(native.reviewed.tenantAlias) : null,
    networkEvidenceSha256, gatewayModes: Object.fromEntries(Object.entries(network.gatewayEndpoints).map(([key, row]) => [key, row.mode])),
    counts: { vpcsInUse: 1, publicAlbs: 1, databaseInstances: 1, logicalDatabases: 2,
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
    const tenantStackName = typeof inputs.databases?.tenantIdentity?.appInstanceId === "string"
      ? awsSandboxTenantStackName(inputs.databases.tenantIdentity.appInstanceId) : null;
    const stackPrefix = `arn:aws:cloudformation:${region}:${account}:stack/${tenantStackName}/`;
    if (!tenantStackName || tenant.stackName !== tenantStackName || typeof tenant.stackId !== "string" ||
      !tenant.stackId.startsWith(stackPrefix) || !/^[a-f0-9-]{36}$/.test(tenant.stackId.slice(stackPrefix.length)) ||
      !["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(tenant.stackStatus) || tenant.state !== "confirmed" ||
      !isDigest(tenant.templateSha256) || tenant.templateSha256 !== tenant.reviewedTemplateSha256 || !isDigest(tenant.readbackSha256) ||
      !Array.isArray(tenant.logicalResources) || hash([...tenant.logicalResources].sort()) !== hash(tenantWorkloadIds) ||
      tenant.database !== target.database || tenant.role !== candidate.databasePlan.applicationRole) return response("STOP_UNCONFIRMED_TENANT");
    return response("REVIEW_TENANT_ONLY_WITHDRAWAL", { tenant: {
      stackId: tenant.stackId, reviewedTemplateSha256: tenant.templateSha256, logicalResources: [...tenantWorkloadIds],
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
