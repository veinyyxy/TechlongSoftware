import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { renderFirstOpenDedicatedNetwork } from "../aws-sandbox/first-open-shared-dedicated-network.mjs";
import { hash } from "../temporary-idle/environment-cfn.mjs";
import { readPermanentTarget, targetReleaseInputs } from "./permanent-target.mjs";
import { checkFoundationPreparationReceipt, foundationPreparationReceipt } from "./foundation-prepare-receipt.mjs";

const account = "402010193138";
const region = "ca-central-1";
const platformStack = "techlong-sandbox-platform-hosting-v1";
const cellStack = "techlong-sandbox-cell-sandbox-1";
const coordinationTable = "techlong-platform-operation-coordination";
const hostedZoneName = "sandbox.techlong.cloud.";
const gatewayServices = ["s3", "dynamodb"];
const digestPattern = /^[a-f0-9]{64}$/;
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const uuidPattern = new RegExp("^" + uuid + "$");
const iamPrincipal = new RegExp("^arn:aws:iam::" + account + ":(user|role)/[A-Za-z0-9+=,.@_/-]+$");
const iamRole = new RegExp("^arn:aws:iam::" + account + ":role/[A-Za-z0-9+=,.@_/-]+$");
const certificatePattern = new RegExp("^arn:aws:acm:" + region + ":" + account + ":certificate/" + uuid + "$");
const kmsPattern = new RegExp("^arn:aws:kms:" + region + ":" + account + ":key/" + uuid + "$");
const trustPattern = new RegExp("^arn:aws:elasticloadbalancing:" + region + ":" + account + ":truststore/[A-Za-z0-9-]+/[a-f0-9]{16}$");
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const resourceId = (kind, id) => typeof id === "string" && new RegExp("^" + kind + "-(?:[a-f0-9]{8}|[a-f0-9]{17})$").test(id);
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const byId = (a, b) => a.id.localeCompare(b.id);
const gatewayName = name => "com.amazonaws." + region + "." + name;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function requireFact(condition, code) {
  if (!condition) throw Error("PERMANENT_FOUNDATION_" + code);
}

function single(rows, code) {
  requireFact(Array.isArray(rows) && rows.length === 1, code);
  return rows[0];
}

function fresh(stamp, now) {
  const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|\+00:00)$/;
  if (typeof stamp !== "string" || !utc.test(stamp)) return false;
  const age = now - Date.parse(stamp);
  return age >= -30_000 && age < 5 * 60 * 60_000;
}

function readTarget(target) {
  const { scope, network, edge, databases, basisSha256 } = target ?? {};
  requireFact(scope?.partition === "aws" && scope.account === account && scope.region === region &&
    scope.environment === "sandbox" && scope.stackName === platformStack && scope.coordinationTable === coordinationTable &&
    matches(iamPrincipal, scope.principalArn), "TARGET_SCOPE");
  requireFact(resourceId("vpc", network?.vpcId) && resourceId("igw", network.internetGatewayId) &&
    resourceId("rtb", network.mainRouteTableId) && typeof network.vpcCidr === "string" &&
    Array.isArray(network.existingSubnets) && Array.isArray(network.publicSubnets) && Array.isArray(network.databaseSubnets), "NETWORK_TARGET");
  requireFact(matches(certificatePattern, edge?.certificateArn) && (edge?.trustStoreArn == null || matches(trustPattern, edge.trustStoreArn)) &&
    matches(/^[A-Z0-9]{4,32}$/, edge?.hostedZoneId), "EDGE_TARGET");
  requireFact(matches(kmsPattern, databases?.kmsKeyArn), "KMS_TARGET");
  requireFact(matches(digestPattern, basisSha256?.platform) && matches(digestPattern, basisSha256?.cell), "ORIGINAL_DIGESTS");
  return { scope: {
    partition: scope.partition, account, region, environment: scope.environment, stackName: platformStack,
    principalArn: scope.principalArn, coordinationTable,
  }, network, edge, databases, basisSha256 };
}

function readScope({ network, edge, databases }) {
  const { vpcId, internetGatewayId } = network;
  const vpcFilter = { Name: "vpc-id", Values: [vpcId] };
  return [
    ["identity", "sts", "get-caller-identity", {}],
    ["coordination", "dynamodb", "describe-table", { TableName: coordinationTable }],
    ["vpc", "ec2", "describe-vpcs", { VpcIds: [vpcId] }],
    ["dnsSupport", "ec2", "describe-vpc-attribute", { VpcId: vpcId, Attribute: "enableDnsSupport" }],
    ["dnsHostnames", "ec2", "describe-vpc-attribute", { VpcId: vpcId, Attribute: "enableDnsHostnames" }],
    ["subnets", "ec2", "describe-subnets", { Filters: [vpcFilter], MaxResults: 100 }],
    ["routeTables", "ec2", "describe-route-tables", { Filters: [vpcFilter], MaxResults: 100 }],
    ["igw", "ec2", "describe-internet-gateways", { InternetGatewayIds: [internetGatewayId] }],
    ["gateways", "ec2", "describe-vpc-endpoints", { Filters: [vpcFilter, { Name: "vpc-endpoint-type", Values: ["Gateway"] },
      { Name: "service-name", Values: gatewayServices.map(gatewayName) }], MaxResults: 100 }],
    ["certificate", "acm", "describe-certificate", { CertificateArn: edge.certificateArn }],
    ...(edge.trustStoreArn ? [["trust", "elbv2", "describe-trust-stores", { TrustStoreArns: [edge.trustStoreArn] }]] : []),
    ["zone", "route53", "get-hosted-zone", { Id: edge.hostedZoneId }],
    ["kms", "kms", "describe-key", { KeyId: databases.kmsKeyArn }],
  ].map(([key, service, action, input]) => ({ key, service, action, input }));
}

function checkedIdentity(identity, scope) {
  const assumed = new RegExp("^arn:aws:sts::" + account + ":assumed-role/([^/]+)/[^/]+$").exec(identity.Arn ?? "");
  const roleMatches = assumed && iamRole.test(scope.principalArn) && scope.principalArn.split("/").at(-1) === assumed[1];
  requireFact(identity.Account === account && (identity.Arn === scope.principalArn || roleMatches) &&
    matches(/^[A-Za-z0-9_-]+(?::.+)?$/, identity.UserId), "IDENTITY");
}

function checkedCoordination({ Table: table }) {
  const key = single(table?.KeySchema, "COORDINATION_TABLE");
  requireFact(table.TableName === coordinationTable && table.TableStatus === "ACTIVE" &&
    table.TableArn === "arn:aws:dynamodb:" + region + ":" + account + ":table/" + coordinationTable &&
    matches(uuidPattern, table.TableId) && key?.AttributeName === "operationKey" && key.KeyType === "HASH" &&
    Array.isArray(table.AttributeDefinitions) &&
    table.AttributeDefinitions.some(attribute => attribute.AttributeName === "operationKey" && attribute.AttributeType === "S"),
  "COORDINATION_TABLE");
  return table.TableId;
}

function checkedNetwork(target, results, observedAtUtc) {
  const { vpcId, internetGatewayId, mainRouteTableId } = target;
  const vpc = single(results.vpc.Vpcs, "VPC");
  requireFact(vpc?.VpcId === vpcId && vpc.OwnerId === account && vpc.State === "available" && vpc.CidrBlock === target.vpcCidr &&
    results.dnsSupport.VpcId === vpcId && results.dnsSupport.EnableDnsSupport?.Value === true &&
    results.dnsHostnames.VpcId === vpcId && results.dnsHostnames.EnableDnsHostnames?.Value === true, "VPC_OR_DNS_DRIFT");
  const igw = single(results.igw.InternetGateways, "INTERNET_GATEWAY");
  requireFact(igw?.InternetGatewayId === internetGatewayId &&
    igw.Attachments?.some(row => row.VpcId === vpcId && row.State === "available"), "INTERNET_GATEWAY");

  const routes = results.routeTables.RouteTables;
  requireFact(Array.isArray(routes) && routes.every(row => row?.VpcId === vpcId && resourceId("rtb", row.RouteTableId)), "ROUTE_TABLES");
  const main = single(routes.filter(table => table.Associations?.some(row => row.Main === true)), "MAIN_ROUTE_TABLE");
  requireFact(main.RouteTableId === mainRouteTableId && main.Routes?.some(route => route.DestinationCidrBlock === "0.0.0.0/0" &&
    route.GatewayId === internetGatewayId && route.State === "active"), "MAIN_ROUTE_TABLE");
  requireFact(Array.isArray(results.subnets.Subnets) && results.subnets.Subnets.every(
    subnet => subnet?.VpcId === vpcId && subnet.State === "available" && resourceId("subnet", subnet.SubnetId)), "EXISTING_SUBNETS");
  const existingSubnets = results.subnets.Subnets.map(subnet => {
    const associated = routes.filter(table => table.Associations?.some(row => row.SubnetId === subnet.SubnetId));
    requireFact(associated.length <= 1, "SUBNET_ROUTE_ASSOCIATION");
    return { id: subnet.SubnetId, cidrBlock: subnet.CidrBlock, availabilityZone: subnet.AvailabilityZone,
      routeTableId: associated[0]?.RouteTableId ?? mainRouteTableId };
  }).sort(byId);
  requireFact(target.existingSubnets.every(subnet => resourceId("subnet", subnet?.id)) &&
    hash(existingSubnets) === hash(target.existingSubnets.slice().sort(byId)), "EXISTING_SUBNETS_CHANGED");
  requireFact(Array.isArray(results.gateways.VpcEndpoints) && results.gateways.VpcEndpoints.length === 0, "GATEWAYS_ALREADY_PRESENT");

  const readbackSha256 = hash({ observedAtUtc, identity: results.identity, response: results.gateways });
  const network = {
    vpcId, vpcCidr: vpc.CidrBlock, internetGatewayId, mainRouteTableId, dnsSupport: true, dnsHostnames: true,
    existingSubnets, publicSubnets: target.publicSubnets, databaseSubnets: target.databaseSubnets,
    gatewayEndpoints: Object.fromEntries(gatewayServices.map(name => [name, {
      mode: "add", exactEndpointAbsent: true, serviceName: gatewayName(name), vpcId, readbackSha256,
    }])),
  };
  renderFirstOpenDedicatedNetwork(network);
  return network;
}

function checkedEdge(target, results, observedAtUtc, now) {
  const certificate = results.certificate.Certificate;
  const trust = target.trustStoreArn && single(results.trust.TrustStores, "TRUST_STORE");
  const zone = results.zone.HostedZone;
  requireFact(certificate?.CertificateArn === target.certificateArn && certificate.Status === "ISSUED" &&
    Array.isArray(certificate.SubjectAlternativeNames) && certificate.SubjectAlternativeNames.includes("*." + hostedZoneName.slice(0, -1)) &&
    Date.parse(certificate.NotAfter) > now, "CERTIFICATE");
  requireFact(!target.trustStoreArn || trust?.TrustStoreArn === target.trustStoreArn && trust.Status === "ACTIVE" &&
    Number.isSafeInteger(trust.NumberOfCaCertificates) && trust.NumberOfCaCertificates > 0, "TRUST_STORE");
  requireFact(zone?.Id === "/hostedzone/" + target.hostedZoneId && zone.Name === hostedZoneName &&
    zone.Config?.PrivateZone === false, "HOSTED_ZONE");
  return { certificateArn: target.certificateArn, certificateStatus: certificate.Status,
    certificateNames: certificate.SubjectAlternativeNames, ...(target.trustStoreArn && { trustStoreArn: target.trustStoreArn }), hostedZoneId: target.hostedZoneId,
    evidenceSha256: hash({ observedAtUtc, certificate, trust, zone }) };
}

function checkedHandoff(handoff, now) {
  requireFact(fresh(handoff?.observedAtUtc, now) && handoff.account === account && handoff.region === region &&
    handoff.platformStackName === platformStack && handoff.cellStackName === cellStack &&
    matches(iamRole, handoff.cellRoleArn) && handoff.ownersAndDependentsReviewed === true &&
    handoff.legacyTenantWorkloadsRemaining === 0 && handoff.legacyCellNetworkResourcesRemaining === 0, "CELL_HANDOFF");
  return hash(handoff);
}

function checkedBasis(basis, basisSha256) {
  return Object.fromEntries([["platform", "TaskDefinition"], ["cell", "CellCluster"]].map(([side, key]) => {
    const raw = basis?.[side];
    requireFact((typeof raw === "string" || raw instanceof Uint8Array) && sha256(raw) === basisSha256[side], "ORIGINAL_" + side.toUpperCase());
    const text = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
    requireFact(sha256(text) === basisSha256[side], "ORIGINAL_" + side.toUpperCase());
    const template = JSON.parse(text);
    requireFact(isRecord(template?.Resources?.[key]) && isRecord(template?.Parameters) && isRecord(template?.Outputs), "ORIGINAL_SHAPE");
    return [side, text];
  }));
}

const isPortableTarget = target => target?.schema !== undefined || target?.mode !== undefined || target?.account !== undefined;

export function buildPermanentFoundationConfig({ target, observations, handoff, basis, controlReceipt, foundationPreparation }, now = Date.now()) {
  if (isPortableTarget(target)) {
    const reviewed = readPermanentTarget(target);
    targetReleaseInputs(target, reviewed);
    renderFirstOpenDedicatedNetwork({ ...reviewed.network, dnsSupport: true, dnsHostnames: true, existingSubnets: [] }, reviewed);
    return { target, scope: reviewed.scope, coordinationTableId: reviewed.coordinationTableId,
      ...(controlReceipt && { controlReceipt }),
      ...(foundationPreparation && { foundationPreparation: checkFoundationPreparationReceipt(foundationPreparation, reviewed) }) };
  }
  const reviewed = readTarget(target);
  const { observedAtUtc, results } = observations ?? {};
  requireFact(fresh(observedAtUtc, now) && readScope(reviewed).every(({ key }) => {
    const row = results?.[key];
    return isRecord(row) && !row.NextToken && !row.NextMarker && !row.Marker && !row.IsTruncated;
  }), "CURRENT_COMPLETE_OBSERVATIONS_REQUIRED");
  checkedIdentity(results.identity, reviewed.scope);
  const coordinationTableId = checkedCoordination(results.coordination);
  const network = checkedNetwork(reviewed.network, results, observedAtUtc);
  const edge = checkedEdge(reviewed.edge, results, observedAtUtc, now);
  const kms = results.kms.KeyMetadata;
  requireFact(kms?.Arn === reviewed.databases.kmsKeyArn && kms.AWSAccountId === account && kms.Enabled === true &&
    kms.KeyState === "Enabled" && kms.KeyUsage === "ENCRYPT_DECRYPT" && kms.KeySpec === "SYMMETRIC_DEFAULT", "KMS_KEY");
  const handoffSha256 = checkedHandoff(handoff, now);
  return {
    scope: reviewed.scope, coordinationTableId,
    inputs: { basis: checkedBasis(basis, reviewed.basisSha256), network, networkEvidenceSha256: hash(network), edge,
      databases: { kmsKeyArn: kms.Arn }, roles: { cell: handoff.cellRoleArn },
      handoff: { ownersAndDependentsReviewed: true, evidenceSha256: handoffSha256, previousGenerationRetirementSha256: handoffSha256 } },
    provenance: { observedAtUtc, freshAwsReceiptSha256: hash(observations),
      handoffObservedAtUtc: handoff.observedAtUtc, handoffSha256,
      originalSha256: { platform: reviewed.basisSha256.platform, cell: reviewed.basisSha256.cell }, operation: "READ_ONLY_FOUNDATION_PLAN" },
  };
}

const usage = [
  "npm.cmd run foundation:config -- <materials-directory>",
  "npm.cmd run foundation:config -- <materials-directory> --read-scope",
  "node ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs --target <target.json> --read-scope",
  "node ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs --target <target.json> --observations <observations.json> --handoff <handoff.json> --platform-original <template.json> --cell-original <template.json> --out <deploy.json>",
];
const options = {
  "help": { type: "boolean" }, "read-scope": { type: "boolean" }, "target": { type: "string" },
  "observations": { type: "string" }, "handoff": { type: "string" }, "platform-original": { type: "string" },
  "cell-original": { type: "string" }, "control-readiness": { type: "string" }, "out": { type: "string" },
};
const materialFiles = {
  target: "target.json",
  observations: "observations.json",
  handoff: "handoff.json",
  "platform-original": "platform-original.json",
  "cell-original": "cell-original.json",
  out: "deploy.json",
};
const readJson = async path => JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));

async function main(args) {
  if (args.length === 1 && args[0] === "--help") return { usage, materialFiles, awsRequests: 0 };
  const { values, positionals, tokens } = parseArgs({ args, options, tokens: true, allowPositionals: true });
  const flags = Object.keys(values);
  requireFact(tokens.filter(token => token.kind === "option").length === flags.length &&
    positionals.length <= 1 && !values.help, "ARGUMENTS");
  const scopeOnly = values["read-scope"] === true;
  const [directory] = positionals;
  let paths = values;
  if (directory !== undefined) {
    requireFact(directory.length > 0 && flags.every(flag => ["read-scope", "out"].includes(flag)), "ARGUMENTS");
    paths = Object.fromEntries(Object.entries(materialFiles).map(([key, name]) => [key, resolve(directory, name)]));
    if (values.out) paths.out = values.out;
  }
  requireFact(paths.target, "ARGUMENTS");
  const target = await readJson(paths.target).catch(async error => {
    if (error.code !== "ENOENT" || directory === undefined) throw error;
    const [plan, receipt] = await Promise.all(["foundation-prepare.plan.json", foundationPreparationReceipt].map(name =>
      readJson(resolve(directory, name)).catch(failure => { if (failure.code !== "ENOENT") throw failure; })));
    throw Object.assign(Error("PERMANENT_FOUNDATION_PREPARATION_REQUIRED"), {
      issues: [{ field: "target.json", reason: receipt ? "Preparation receipt exists but target.json was not written; resume the approved preparation." :
        plan?.issues?.length ? "Foundation preparation is blocked by the recorded preview issues." :
          plan ? "Foundation preparation has not completed; finish the approved preparation." : "No foundation preparation plan exists.",
        ...(plan?.issues?.length && { blockers: plan.issues.map(({ field, code, reason }) => ({ field, code, reason })) }),
        solution: "Use foundation:prepare with the original materials and administrator Profile; run foundation:config after preparation is ready." }]
    });
  });
  if (isPortableTarget(target)) {
    requireFact(!scopeOnly || values.out === undefined, "ARGUMENTS");
    const reviewed = readPermanentTarget(target);
    if (scopeOnly) return { account: reviewed.scope.account, region: reviewed.scope.region, names: reviewed.names,
      prerequisitesCheckedBy: "deploy.mjs plan", awsRequests: 0 };
    requireFact(paths.out && (directory !== undefined || flags.every(flag => ["target", "control-readiness", "out"].includes(flag))), "ARGUMENTS");
    const receiptPath = paths["control-readiness"] ?? (directory === undefined ? null : resolve(directory, "control-readiness.json"));
    const controlReceipt = receiptPath ? await readJson(receiptPath).catch(error => {
      if (error.code !== "ENOENT" || paths["control-readiness"]) throw error;
    }) : undefined;
    const foundationPreparation = directory === undefined ? undefined : await readJson(resolve(directory, foundationPreparationReceipt)).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    const config = buildPermanentFoundationConfig({ target, controlReceipt, foundationPreparation });
    await writeFile(paths.out, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return { outcome: "FOUNDATION_CONFIG_READY", configSha256: hash(config), output: paths.out, awsRequests: 0 };
  }
  requireFact(directory === undefined || !values.out, "ARGUMENTS");
  if (scopeOnly) {
    requireFact(paths.target && (directory !== undefined || flags.length === 2), "ARGUMENTS");
    const reads = readScope(readTarget(target));
    return { account, region, readScope: reads, maximumCalls: reads.length, awsRequests: 0 };
  }
  requireFact(Object.keys(materialFiles).every(key => paths[key]), "ARGUMENTS");
  const [observations, handoff, platform, cell] = await Promise.all([
    readJson(paths.observations), readJson(paths.handoff),
    readFile(paths["platform-original"]), readFile(paths["cell-original"]),
  ]);
  const config = buildPermanentFoundationConfig({ target, observations, handoff, basis: { platform, cell } });
  await writeFile(paths.out, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return { outcome: "FOUNDATION_CONFIG_READY", configSha256: hash(config), output: paths.out, awsRequests: 0 };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = /^(PERMANENT_FOUNDATION_|FIRST_OPEN_SHARED_INSTALL_|PLATFORM_TARGET_)[A-Z_]+$/.test(message) ? message :
      ({ ENOENT: "INPUT_OR_OUTPUT_PATH_MISSING", EEXIST: "OUTPUT_EXISTS", ERR_PARSE_ARGS_UNKNOWN_OPTION: "ARGUMENTS",
        ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: "ARGUMENTS", ERR_PARSE_ARGS_INVALID_OPTION_VALUE: "ARGUMENTS" }[error?.code] ??
        (error instanceof SyntaxError ? "INVALID_JSON" : "BUILD_FAILED"));
    console.error(JSON.stringify({ outcome: "FOUNDATION_CONFIG_REJECTED", code, awsRequests: 0,
      ...(Array.isArray(error?.issues) && { issues: error.issues }) }));
    process.exitCode = 1;
  }
}
