import { createHash } from "node:crypto";
import { canonical, hash, references } from "../temporary-idle/environment-cfn.mjs";
import { isFirstOpenRoute53Endpoint } from "../platform-hosting-v1/first-open-inspector-sdk.ts";
import {
  FIRST_OPEN_TASK_CLUSTER, FIRST_OPEN_WEB_CHILD_CONTAINER, FIRST_OPEN_WEB_CHILD_FAMILY, FIRST_OPEN_WEB_CHILD_ROLE,
  readFirstOpenWebChildBinding,
} from "../platform-hosting-v1/first-open-task-identity.ts";
import { readFirstOpenWebChildResourceBinding } from "../platform-hosting-v1/first-open-resources-binding.ts";
import { assertWebCandidateSecretPin, renderFirstOpenWebIamCandidate } from "./first-open-web-iam-candidate.mjs";
import { renderFirstOpenWebRdsCandidate } from "./first-open-rds-candidate.mjs";

const account = "402010193138";
const region = "ca-central-1";
export const WEB_INSTALL_STACKS = Object.freeze({
  platform: "arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7",
  cell: "arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1",
});
const platformVpc = "vpc-011dab69fff93972b";
const cellVpc = "vpc-0136b6ba92a72cbf9";
const tenantApiGroup = "sg-0df75af0d0661492a";
const webGroupLogical = "FirstOpenPlatformWebSecurityGroup";
const initialDigests = {
  platform: "c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27",
  cell: "42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355",
};
const sourceDigests = {
  ...initialDigests,
  platformNetwork: "8432459d3265ebee2bd3a07a5d4501aba768105bc792805a52d37cae6e689ce8",
  cellNetwork: "5415b5cbf805c4b816659fd18bb1aa0d9fe734e5b14af5458eeb8d4a62697f2b",
  publicPlatform: "85a891d8ad184bf334f1e59125c53bb8ffb2b8ab29385d42cdbbc464556562e2",
  publicCell: "a913a7534e0cfbf954ca6858112a0effd68efa1040d2c91b25ab21e204da27cb",
};
const edgeResources = {
  platform: ["LoadBalancer", "HttpsListener", "DnsRecord", "Service"],
  cell: ["CellLoadBalancer", "BusinessHttpsListener", "BusinessControlDenyRule"],
};
const platformPrivate = [
  "FirstOpenCellVpcPeeringConnection", "FirstOpenPrivatePeerRoute", "FirstOpenPrivateSubnetA",
  "FirstOpenPrivateSubnetB", "FirstOpenPrivateRouteTable", "FirstOpenPrivateRouteAssociationA", "FirstOpenPrivateRouteAssociationB",
];
const cellPrivate = platformPrivate.filter(id => id !== "FirstOpenCellVpcPeeringConnection");
const cellPrivateIngress = [
  "FirstOpenPrivateAlb", "FirstOpenPrivateAlbSecurityGroup", "FirstOpenPrivateControlListener",
  "FirstOpenPrivateHttpsListener", "FirstOpenPrivateTenantTaskIngress",
];
const privateSubnets = ["FirstOpenPrivateSubnetA", "FirstOpenPrivateSubnetB"];
const platformPrivateOutputs = ["FirstOpenPlatformPrivateRouteTableId", "FirstOpenPlatformPrivateSubnetIds"];
const cellPrivateOutputs = ["FirstOpenCellPrivateRouteTableId", "FirstOpenTenantPrivateSubnetIds"];
const cellPrivateIngressOutputs = ["FirstOpenCellPrivateAlbSecurityGroupId", "FirstOpenPrivateControlListenerArn", "FirstOpenPrivateHttpsListenerArn"];
const peeringParameter = "FirstOpenPlatformCellVpcPeeringConnectionId";
const webGroupParameter = "FirstOpenPlatformWebSecurityGroupId";
const shaPattern = /^[a-f0-9]{64}$/;
const networkId = type => new RegExp(`^${type}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`);
const sha = value => createHash("sha256").update(value).digest("hex");
const ref = name => ({ Ref: name });
const tcp = port => ({ IpProtocol: "tcp", FromPort: port, ToPort: port });
const noEgress = { ...tcp(1), CidrIp: "127.0.0.1/32", Description: "Inactive Web task group; suppress default outbound grants" };
const webRegionalServices = ["ecr.api", "ecr.dkr", "secretsmanager", "ecs", "sts", "cloudformation", "elasticloadbalancing", "rds"];
const primaryDbLogins = {
  web: ["techlong_platform_web_acceptance_v1", "TECHLONG_SAAS_CONTROL_RDS_URL"],
  worker: ["techlong_saas_first_open_writer", "TECHLONG_FIRST_OPEN_CONTROL_WRITE_RDS_URL"],
  inspector: ["techlong_saas_first_open_reader", "TECHLONG_FIRST_OPEN_CONTROL_READ_RDS_URL"],
  stripeWebhook: ["techlong_sandbox_first_purchase_webhook", "TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB"],
};
const releasedWebImage = new RegExp(`^${account}\\.dkr\\.ecr\\.${region}\\.amazonaws\\.com/techlong-sandbox-platform-web@sha256:[a-f0-9]{64}$`);
const controlHostPattern = /^techlong-sandbox-control-pg16\.[a-z0-9]+\.ca-central-1\.rds\.amazonaws\.com$/;
const tenantHostPattern = /^techlong-sandbox-tenant-pg16\.[a-z0-9]+\.ca-central-1\.rds\.amazonaws\.com$/;

function requireScope(condition, code) {
  if (!condition) throw Error("WEB_INSTALL_" + code);
}

function original(input, name) {
  requireScope((typeof input === "string" || input instanceof Uint8Array) && sha(input) === sourceDigests[name], "SEALED_TEMPLATE_" + name);
  return JSON.parse(typeof input === "string" ? input : Buffer.from(input).toString("utf8"));
}

function addEntries(target, source, section, names) {
  for (const name of names) {
    requireScope(Object.hasOwn(source[section] ?? {}, name) && !Object.hasOwn(target[section], name), "TEMPLATE_LOGICAL_ID");
    target[section][name] = structuredClone(source[section][name]);
  }
}

function addFragment(template, fragment) {
  for (const section of ["Resources", "Outputs"]) addEntries(template, fragment, section, Object.keys(fragment[section]));
}

function stage(side, name, template, bindings = {}) {
  const allowedReferences = new Set([...Object.keys(template.Resources), ...Object.keys(template.Parameters)]);
  requireScope(references({ Resources: template.Resources, Outputs: template.Outputs }).every(key =>
    allowedReferences.has(key) || key.startsWith("AWS::")), "TEMPLATE_DANGLING_REFERENCE");
  const text = JSON.stringify(canonical(template));
  requireScope(Buffer.byteLength(text) <= 51_200, "TEMPLATE_INLINE_SIZE");
  return { side, name, stackId: WEB_INSTALL_STACKS[side], template, templateSha256: sha(text),
    bindings: canonical(bindings), bindingsSha256: hash(bindings), installationAuthorized: false };
}

function inactiveAnchor(basis) {
  const platform = original(basis?.platform, "platform");
  const p2 = original(basis?.platformNetwork, "platformNetwork");
  addEntries(platform, p2, "Resources", platformPrivate);
  addEntries(platform, p2, "Outputs", platformPrivateOutputs);
  const originalGroup = platform.Resources.TaskSecurityGroup.Properties;
  platform.Resources[webGroupLogical] = {
    Type: "AWS::EC2::SecurityGroup",
    Properties: {
      GroupDescription: "Reviewed Web-only tasks in the platform private subnets",
      VpcId: platformVpc, SecurityGroupEgress: [noEgress], Tags: structuredClone(originalGroup.Tags),
    },
  };
  platform.Outputs.FirstOpenPlatformWebSecurityGroupId = { Value: ref(webGroupLogical) };
  return platform;
}

function cellNetworkTemplate(basis, ingress, webGroup) {
  const cell = original(basis?.cell, "cell");
  const c1 = original(basis?.cellNetwork, "cellNetwork");
  addEntries(cell, c1, "Resources", cellPrivate);
  addEntries(cell, c1, "Outputs", cellPrivateOutputs);
  addEntries(cell, c1, "Parameters", [peeringParameter]);
  if (ingress) {
    addEntries(cell, c1, "Resources", cellPrivateIngress);
    addEntries(cell, c1, "Outputs", cellPrivateIngressOutputs);
    cell.Parameters[webGroupParameter] = { Type: "String", AllowedValues: [webGroup] };
    cell.Resources.FirstOpenPrivateAlbSecurityGroup.Properties.SecurityGroupIngress =
      [443, 8443].map(port => ({ ...tcp(port), SourceSecurityGroupId: ref(webGroupParameter) }));
  }
  return cell;
}

function verifiedWebLocation(network, expectedHash) {
  requireScope(shaPattern.test(expectedHash) && hash(network) === expectedHash, "NETWORK_EVIDENCE_DIGEST");
  const subnets = network?.web?.subnets;
  const routeTableId = network?.web?.routeTableId;
  const webGroup = network?.web?.securityGroupId;
  requireScope(network?.web?.vpcId === platformVpc && networkId("sg").test(webGroup) && webGroup !== tenantApiGroup &&
    network.web.securityGroupOwner === WEB_INSTALL_STACKS.platform && network.web.securityGroupLogicalId === webGroupLogical &&
    network.web.assignPublicIp === false && network.web.ipv4DefaultRoutePresent === false &&
    network.web.ipv6DefaultRoutePresent === false && network.web.otherTransitRoutePresent === false &&
    networkId("rtb").test(routeTableId) && networkId("pcx").test(network.peeringConnectionId) &&
    shaPattern.test(network.web.proofSha256) && Array.isArray(subnets) && subnets.length === 2 &&
    new Set(subnets.map(x => x?.id)).size === 2 && subnets.every((x, i) => x &&
      x.cidr === ["172.31.48.0/27", "172.31.48.32/27"][i] && x.availabilityZone === ["ca-central-1a", "ca-central-1b"][i] &&
      x.routeTableId === routeTableId && x.vpcId === platformVpc && x.mapPublicIpOnLaunch === false && networkId("subnet").test(x.id)),
  "WEB_HOST_LOCATION");
  return { subnets, routeTableId };
}

function verifiedWebEgress(network, expectedHash) {
  const { routeTableId } = verifiedWebLocation(network, expectedHash);
  const webGroup = network.web.securityGroupId;
  const { interfaceEndpoints, gatewayEndpoints, route53, rds, cellLoadBalancer, stripe } = network;
  requireScope(Array.isArray(interfaceEndpoints) &&
    interfaceEndpoints.length === webRegionalServices.length &&
    new Set(interfaceEndpoints.map(endpoint => endpoint?.service)).size === webRegionalServices.length &&
    interfaceEndpoints.every(endpoint => endpoint && webRegionalServices.includes(endpoint.service) &&
      networkId("vpce").test(endpoint.endpointId) && networkId("sg").test(endpoint.groupId) &&
      endpoint.vpcId === platformVpc && endpoint.privateDns === true && shaPattern.test(endpoint.proofSha256)),
  "INTERFACE_ENDPOINTS");
  requireScope(Array.isArray(gatewayEndpoints) && gatewayEndpoints.length === 2 &&
    new Set(gatewayEndpoints.map(endpoint => endpoint?.service)).size === 2 &&
    gatewayEndpoints.every(endpoint => endpoint && ["s3", "dynamodb"].includes(endpoint.service) && endpoint.routeTableId === routeTableId &&
      networkId("vpce").test(endpoint.endpointId) && networkId("pl").test(endpoint.prefixListId) && shaPattern.test(endpoint.proofSha256)),
  "GATEWAY_ENDPOINTS");
  const destinations = [
    [route53, platformVpc, 443], [rds?.control, platformVpc, 5432], [rds?.tenant, cellVpc, 5432],
    [cellLoadBalancer, cellVpc, 443], [cellLoadBalancer, cellVpc, 8443], [stripe, platformVpc, 443],
  ];
  requireScope(destinations.every(([target, vpc]) => target?.vpcId === vpc &&
    networkId("sg").test(target.groupId) && target.groupId !== webGroup && shaPattern.test(target.proofSha256)),
  "DESTINATION_GROUPS");
  requireScope(isFirstOpenRoute53Endpoint(route53.endpoint) && network.route53.privatePath === true &&
    [rds.control, rds.tenant, cellLoadBalancer].every(target => target.privatePath === true) &&
    stripe.host === "api.stripe.com" && stripe.port === 443 && stripe.exclusiveStripe === true &&
    stripe.privateDns === true && stripe.tlsPassthrough === true && stripe.genericProxy === false &&
    networkId("vpce").test(stripe.endpointId) &&
    new Set(destinations.filter(([target]) => target !== cellLoadBalancer).map(([target]) => target.groupId)
      .concat(cellLoadBalancer.groupId)).size === 5 &&
    interfaceEndpoints.every(endpoint => !destinations.some(([target]) => endpoint.groupId === target.groupId) && endpoint.groupId !== webGroup) &&
    shaPattern.test(network.githubDenyProofSha256), "STRIPE_AND_PRIVATE_PATH");
  return [
    ...destinations.map(([target, , port]) => ({ ...tcp(port), DestinationSecurityGroupId: target.groupId })),
    ...new Set(interfaceEndpoints.map(endpoint => endpoint.groupId)),
  ].map(rule => typeof rule === "string" ? { ...tcp(443), DestinationSecurityGroupId: rule } : rule)
    .concat(gatewayEndpoints.map(endpoint => ({ ...tcp(443), DestinationPrefixListId: endpoint.prefixListId })));
}

function parseSecretReference(value) {
  const pieces = value.split(":");
  const pin = { arn: pieces.slice(0, 7).join(":"), versionId: pieces[9] };
  requireScope(pieces.length === 10 && pieces[8] === "", "ORIGINAL_VERSION_SCOPE");
  assertWebCandidateSecretPin(pin);
  return pin;
}

function ecsSecret(name, pin) {
  assertWebCandidateSecretPin(pin);
  requireScope(pin.jsonKey === "" || /^[A-Za-z0-9_-]{1,64}$/.test(pin.jsonKey), "SECRET_JSON_KEY");
  return { Name: name, ValueFrom: `${pin.arn}:${pin.jsonKey}::${pin.versionId}` };
}

function fixedInput(prefix, data) {
  const raw = JSON.stringify(canonical(data));
  return { [prefix + "_JSON"]: raw, [prefix + "_SHA256"]: sha(raw) };
}

function nativeTask({ task, native, network, cell, active }) {
  const { release, control, resourceBinding, window, evidence } = native;
  requireScope(releasedWebImage.test(release?.image) && /^[a-f0-9]{40}$/.test(release.sourceCommit) &&
    [release.ecrReadbackSha256, evidence?.migration0014ReadbackSha256, evidence?.databaseSwitchSha256, evidence?.webExecutionEffectivePolicySha256,
      evidence?.strippedLegacySourcesSha256, evidence?.secretBindingsSha256].every(digest => shaPattern.test(digest)) &&
    controlHostPattern.test(control?.host) && control.host === network.rds.control.host && control.database === "techlong_control" &&
    hash(control.logins) === evidence.secretBindingsSha256, "NATIVE_CUTOVER_EVIDENCE");
  requireScope(Object.keys(control.logins ?? {}).length === Object.keys(primaryDbLogins).length &&
    new Set(Object.values(control.logins).map(pin => pin?.arn)).size === Object.keys(primaryDbLogins).length &&
    Object.entries(primaryDbLogins).every(([name, [role]]) => control.logins[name]?.role === role),
  "NATIVE_DATABASE_ROLES");
  const next = structuredClone(task);
  const web = next.Properties.ContainerDefinitions[0];
  const originalSecrets = web.Secrets.filter(secret => !["DATABASE_URL", "TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB"].includes(secret.Name));
  const bindings = Object.fromEntries(Object.entries(primaryDbLogins).filter(([name]) => active || ["web", "stripeWebhook"].includes(name)));
  web.Secrets = [...originalSecrets, ...Object.entries(bindings).map(([name, [, env]]) => ecsSecret(env, control.logins[name]))];
  const originalSecretPins = originalSecrets.map(secret => parseSecretReference(secret.ValueFrom));
  const executionSecrets = originalSecretPins.concat(Object.keys(bindings).map(name => control.logins[name]));
  requireScope(new Set(Object.values(control.logins).map(pin => pin.arn)).size === 4 &&
    !Object.values(control.logins).some(pin => originalSecretPins.some(secret => pin.arn === secret.arn)), "NATIVE_SECRET_SEPARATION");
  web.Image = release.image;
  delete web.LogConfiguration;
  web.Environment.find(x => x.Name === "TECHLONG_PLATFORM_HOSTED_SOURCE_COMMIT").Value = release.sourceCommit;
  const env = {
    TECHLONG_SAAS_CONTROL_DATABASE_MODE: "rds-postgresql",
    TECHLONG_SAAS_CONTROL_RDS_HOST: control.host,
    TECHLONG_SAAS_CONTROL_RDS_DATABASE: control.database,
    TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED: String(active),
  };
  if (active) {
    requireScope(shaPattern.test(evidence.tenantExecutionEffectivePolicySha256) &&
      resourceBinding?.inspector?.sampling?.platformStackId === WEB_INSTALL_STACKS.platform &&
      resourceBinding.inspector.sampling.cellStackId === WEB_INSTALL_STACKS.cell &&
      resourceBinding.inspector.route53Endpoint === network.route53.endpoint &&
      resourceBinding.inspector.ingress.vpcId === cellVpc &&
      resourceBinding.inspector.ingress.albArn === network.cellLoadBalancer.albArn &&
      resourceBinding.inspector.ingress.dnsName === network.cellLoadBalancer.dnsName &&
      tenantHostPattern.test(network.rds.tenant.host) && resourceBinding.inspector.tenant.host === network.rds.tenant.host &&
      resourceBinding.management?.target?.host === network.rds.tenant.host &&
      hash(resourceBinding.cell?.privateSubnetIds) === hash(network.tenantSubnets) &&
      resourceBinding.cell.templateSha256 === hash(cell), "ORDER_NETWORK_SCOPE");
    requireScope(!/(?:postgres(?:ql)?:\/\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|"(?:password|secretString|privateKey|databaseUrl|secretAccessKey|sessionToken)"\s*:)/i
      .test(JSON.stringify(resourceBinding)), "UNEXPECTED_LITERAL_CREDENTIAL");
    Object.assign(env, fixedInput("TECHLONG_FIRST_OPEN_WEB_CHILD_BINDING", {
      version: "techlong/web-child-host/v1", clusterArn: FIRST_OPEN_TASK_CLUSTER, family: FIRST_OPEN_WEB_CHILD_FAMILY,
      containerName: FIRST_OPEN_WEB_CHILD_CONTAINER, taskRoleArn: FIRST_OPEN_WEB_CHILD_ROLE, image: release.image,
      controlHost: control.host, controlDatabase: control.database, writeDbRole: primaryDbLogins.worker[0], readDbRole: primaryDbLogins.inspector[0],
    }), fixedInput("TECHLONG_FIRST_OPEN_WEB_CHILD_RESOURCES", [resourceBinding]));
    readFirstOpenWebChildBinding(env);
    readFirstOpenWebChildResourceBinding(env, resourceBinding.selection);
  }
  web.Environment.push(...Object.entries(env).map(([Name, Value]) => ({ Name, Value })));
  const iam = renderFirstOpenWebIamCandidate({
    webExecutionSecrets: executionSecrets, ...(active ? { resourceBinding, window } : {}),
  });
  return { task: next, iam };
}

function addPublicPlatform(platform, basis, restore) {
  requireScope(shaPattern.test(restore.webEdgeReviewSha256) && [1, 2].includes(restore.webDesiredCount), "WEB_EDGE_REVIEW");
  const historical = original(basis.publicPlatform, "publicPlatform");
  addEntries(platform, historical, "Resources", edgeResources.platform);
  const service = platform.Resources.Service.Properties;
  platform.Resources.FirstOpenPublicAlbToWebEgress = {
    Type: "AWS::EC2::SecurityGroupEgress",
    Properties: { GroupId: ref("AlbSecurityGroup"), ...tcp(3000), DestinationSecurityGroupId: ref(webGroupLogical) },
  };
  platform.Resources.FirstOpenWebIngress = {
    Type: "AWS::EC2::SecurityGroupIngress",
    Properties: { GroupId: ref(webGroupLogical), ...tcp(3000), SourceSecurityGroupId: ref("AlbSecurityGroup") },
  };
  platform.Resources.Service.DependsOn.push("FirstOpenPublicAlbToWebEgress", "FirstOpenWebIngress");
  service.DesiredCount = restore.webDesiredCount;
  service.NetworkConfiguration.AwsvpcConfiguration = {
    AssignPublicIp: "DISABLED", SecurityGroups: [ref(webGroupLogical)], Subnets: privateSubnets.map(ref),
  };
}

function addPublicCell(cell, basis, restore) {
  requireScope(shaPattern.test(restore.cellEdgeReviewSha256), "CELL_EDGE_REVIEW");
  const historical = original(basis.publicCell, "publicCell");
  addEntries(cell, historical, "Resources", edgeResources.cell);
  addEntries(cell, historical, "Outputs", ["HttpsListenerArn"]);
}

/** Offline shape plus exact input checks. Each stage still requires fresh Original, approved scope and independent post-update readback. */
export function renderFirstOpenWebAnchorCandidate({ basis } = {}) {
  return stage("platform", "web-private-anchor", inactiveAnchor(basis));
}

export function renderFirstOpenWebInstallCandidate({ basis, network, networkEvidenceSha256, databases, trial = {}, native } = {}) {
  const platformOriginal = stage("platform", "platform-original", original(basis?.platform, "platform"));
  const cellOriginal = stage("cell", "cell-original", original(basis?.cell, "cell"));
  const anchor = renderFirstOpenWebAnchorCandidate({ basis });
  const platform = structuredClone(anchor.template);
  const stages = [anchor];
  verifiedWebLocation(network, networkEvidenceSha256);
  const webGroup = network.web.securityGroupId;
  const cell = cellNetworkTemplate(basis, trial.privateCellIngress === true, webGroup);
  requireScope(trial.privateCellIngress !== true || shaPattern.test(trial.privateCellIngressReviewSha256), "CELL_PRIVATE_INGRESS_REVIEW");
  const cellBindings = { [peeringParameter]: network.peeringConnectionId,
    ...(trial.privateCellIngress === true ? { [webGroupParameter]: webGroup } : {}) };
  stages.push(stage("cell", "cell-private-path", structuredClone(cell), cellBindings));
  if (databases !== undefined) {
    requireScope(databases.tenantApiGroupId === tenantApiGroup && network.tenantApiGroupId === tenantApiGroup &&
      shaPattern.test(databases.reviewSha256) && Array.isArray(databases.control?.subnets) && Array.isArray(databases.tenant?.subnets) &&
      databases.control.subnets.length === 2 && databases.control.subnets.every((subnet, i) => subnet.id === network.web.subnets[i]?.id) &&
      databases.tenant.subnets.length === 2 && databases.tenant.subnets.every((subnet, i) => subnet.id === network.tenantSubnets?.[i]), "RDS_APPROVED_BINDINGS");
    const rds = renderFirstOpenWebRdsCandidate({ ...databases, webGroupId: webGroup });
    addFragment(platform, rds.control);
    addFragment(cell, rds.tenant);
    stages.push(stage("platform", "platform-retained-rds", structuredClone(platform)),
      stage("cell", "cell-retained-rds", structuredClone(cell), cellBindings));
  }
  if (trial.restorePublicCell === true) {
    addPublicCell(cell, basis, trial);
    stages.push(stage("cell", "cell-reviewed-public-edge", structuredClone(cell), cellBindings));
  }
  let iam = null;
  if (native !== undefined) {
    requireScope(trial.privateCellIngress === true && shaPattern.test(native.evidence?.deploymentReviewSha256), "NATIVE_INSTALL_SCOPE");
    const active = native.enableOpening === true;
    requireScope(!active || (trial.restorePlatformWeb === true && trial.restorePublicCell === true), "NATIVE_ACTIVE_HOST");
    platform.Resources[webGroupLogical].Properties.SecurityGroupEgress = verifiedWebEgress(network, networkEvidenceSha256);
    const rendered = nativeTask({ task: platform.Resources.TaskDefinition, native, network, cell, active });
    platform.Resources.TaskDefinition = rendered.task;
    iam = rendered.iam;
    if (active) {
      platform.Resources.FirstOpenWebTaskRole = {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: FIRST_OPEN_WEB_CHILD_ROLE.split("/").at(-1),
          AssumeRolePolicyDocument: iam.sharedWebTask.trustDocument,
          Policies: [{ PolicyName: "ReviewedTenantFirstOpen", PolicyDocument: iam.sharedWebTask.policyDocument }],
        },
      };
      platform.Resources.TaskDefinition.Properties.TaskRoleArn = { "Fn::GetAtt": ["FirstOpenWebTaskRole", "Arn"] };
    }
  }
  if (trial.restorePlatformWeb === true) {
    requireScope(native !== undefined, "WEB_RESTORE_NATIVE_PREDECESSOR");
    addPublicPlatform(platform, basis, trial);
  }
  if (native !== undefined) stages.push(stage("platform", "native-web-only", structuredClone(platform)));
  return { installationAuthorized: false, originals: { platform: platformOriginal, cell: cellOriginal }, stages, iam };
}

function confirmedState(candidate, side, actual) {
  if (actual?.stackId !== WEB_INSTALL_STACKS[side] || actual.state !== "confirmed" ||
      !["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(actual.stackStatus) || !shaPattern.test(actual.readbackSha256)) return undefined;
  const steps = [candidate.originals[side], ...candidate.stages.filter(step => step.side === side)];
  const observed = steps.find(step => step.name === actual.stage && step.templateSha256 === actual.templateSha256 &&
    step.bindingsSha256 === actual.bindingsSha256);
  if (!observed) return undefined;
  if (observed !== candidate.originals[side] && (actual.stackStatus !== "UPDATE_COMPLETE" ||
      !new RegExp(`^arn:aws:cloudformation:${region}:${account}:changeSet/[A-Za-z0-9-]+/[a-f0-9-]{36}$`).test(actual.changeSetArn))) return undefined;
  return observed;
}

function removeEntries(template, section, ids) {
  for (const id of ids) delete template[section][id];
}

/** Compile the reverse transitions only from independently observed current state and known operation acknowledgements. */
export function renderFirstOpenWebWithdrawal({ inputs, actual, drained, detach } = {}) {
  const candidate = renderFirstOpenWebInstallCandidate(inputs);
  const platform = confirmedState(candidate, "platform", actual?.platform);
  const cell = confirmedState(candidate, "cell", actual?.cell);
  if (!platform || !cell) return { status: "STOP_UNCONFIRMED_STACK", stages: [], installationAuthorized: false };
  const nextPlatform = structuredClone(platform.template);
  const nextCell = structuredClone(cell.template);
  const steps = [];
  const rolePresent = Object.hasOwn(nextPlatform.Resources, "FirstOpenWebTaskRole");
  if (rolePresent) {
    // A task-definition update may terminate the existing Web containers.
    // Quiesce admission and finish or explicitly reconcile children first.
    if (drained?.fromTemplateSha256 !== platform.templateSha256 || drained.newApprovalsBlocked !== true ||
        drained.childrenRemaining !== 0 || drained.ambiguitiesRemaining !== 0 || !shaPattern.test(drained.readbackSha256)) {
      return { status: "WAIT_HOLD_AND_DRAIN", stages: [], installationAuthorized: false };
    }
    const task = nextPlatform.Resources.TaskDefinition.Properties.ContainerDefinitions[0];
    task.Environment.find(x => x.Name === "TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED").Value = "false";
    const current = stage("platform", "withdraw-disable-new-launch", structuredClone(nextPlatform), platform.bindings);
    steps.push(current);
    task.Environment = task.Environment.filter(x => !/^TECHLONG_FIRST_OPEN_WEB_CHILD_(?:BINDING|RESOURCES)_/.test(x.Name));
    task.Secrets = task.Secrets.filter(x => !/^TECHLONG_FIRST_OPEN_CONTROL_(?:WRITE|READ)_RDS_URL$/.test(x.Name));
    delete nextPlatform.Resources.TaskDefinition.Properties.TaskRoleArn;
    // Keep the role until the Web tasks that had it have also exited.
  }

  removeEntries(nextPlatform, "Resources", [...edgeResources.platform, "FirstOpenPublicAlbToWebEgress", "FirstOpenWebIngress"]);
  const platformStopped = stage("platform", "withdraw-stop-web-edge", structuredClone(nextPlatform), platform.bindings);
  if (platformStopped.templateSha256 !== platform.templateSha256) steps.push(platformStopped);
  const hasCellEdge = [...edgeResources.cell, ...cellPrivateIngress].some(id => Object.hasOwn(nextCell.Resources, id));
  if (rolePresent || hasCellEdge) {
    if (detach?.fromTemplateSha256 !== platformStopped.templateSha256 || detach.webTasksRemaining !== 0 ||
        detach.cellListenerDependents !== 0 || !shaPattern.test(detach.readbackSha256)) {
      return { status: "WAIT_EDGE_DEPENDENCY_READBACK", stages: steps, installationAuthorized: false };
    }
    removeEntries(nextCell, "Resources", [...edgeResources.cell, ...cellPrivateIngress]);
    removeEntries(nextCell, "Outputs", [...cellPrivateIngressOutputs, "HttpsListenerArn"]);
    removeEntries(nextCell, "Parameters", [webGroupParameter]);
    const cellBindings = { ...cell.bindings };
    delete cellBindings[webGroupParameter];
    const cellStopped = stage("cell", "withdraw-owned-cell-edge", nextCell, cellBindings);
    if (cellStopped.templateSha256 !== cell.templateSha256) steps.push(cellStopped);
  }
  if (rolePresent) {
    delete nextPlatform.Resources.FirstOpenWebTaskRole;
  }
  if (nextPlatform.Resources[webGroupLogical] &&
      (hash(nextPlatform.Resources[webGroupLogical].Properties.SecurityGroupEgress) !== hash([noEgress]) || rolePresent)) {
    // Keep the protected DB paths and all standing dependencies; any later
    // teardown of the two-VPC anchor needs its own evidence and approval.
    nextPlatform.Resources[webGroupLogical].Properties.SecurityGroupEgress = [noEgress];
    steps.push(stage("platform", "withdraw-final-web-relock", nextPlatform, platform.bindings));
  }
  return { status: "REVIEW_WITHDRAWAL_DIFF", stages: steps, installationAuthorized: false };
}
