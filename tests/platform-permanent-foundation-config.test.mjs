import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildPermanentFoundationConfig } from "../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs";
import { readPermanentTarget, validateFoundationPrepareTarget } from "../ops/platform-hosting-deploy-v1/permanent-target.mjs";
import { hash } from "../ops/temporary-idle/environment-cfn.mjs";

const script = fileURLToPath(new URL("../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs", import.meta.url));
const exec = promisify(execFile);
const digest = text => createHash("sha256").update(text).digest("hex");
const hour = 60 * 60 * 1000;
const account = "402010193138";
const region = "ca-central-1";
const tableId = "f00df00d-0000-4321-abcd-f00df00df00d";
const zoneA = region + "a";
const zoneB = region + "b";

function fixture(now = Date.now()) {
  const principalArn = "arn:aws:iam::" + account + ":user/fixture";
  const stackName = "techlong-sandbox-platform-hosting-v1";
  const coordinationTable = "techlong-platform-operation-coordination";
  const vpcId = "vpc-abc12345";
  const internetGatewayId = "igw-abc12345";
  const mainRouteTableId = "rtb-abc12345";
  const vpcCidr = "10.42.0.0/16";
  const certificateArn = "arn:aws:acm:" + region + ":" + account + ":certificate/01234567-0123-0123-0123-0123456789ab";
  const trustStoreArn = "arn:aws:elasticloadbalancing:" + region + ":" + account + ":truststore/fixture/000000000000beef";
  const hostedZoneId = "ZFIXTURE014";
  const kmsKeyArn = "arn:aws:kms:" + region + ":" + account + ":key/89abcdef-abcd-abcd-abcd-0123456789ab";
  const basis = {
    platform: '{\r\n  "Resources":{"TaskDefinition":{"Type":"AWS::ECS::TaskDefinition"}},"Parameters":{},"Outputs":{}\r\n}',
    cell: '{"Resources":{"CellCluster":{"Type":"AWS::ECS::Cluster"}},"Parameters":{},"Outputs":{}}\n',
  };
  const existingSubnets = [
    { id: "subnet-00000002", cidrBlock: "10.42.0.0/24", availabilityZone: zoneB, routeTableId: mainRouteTableId },
    { id: "subnet-00000001", cidrBlock: "10.42.1.0/24", availabilityZone: zoneA, routeTableId: mainRouteTableId },
  ];
  const target = {
    scope: { partition: "aws", account, region, environment: "sandbox", stackName, principalArn, coordinationTable },
    network: { vpcId, vpcCidr, internetGatewayId, mainRouteTableId, existingSubnets,
      publicSubnets: [{ availabilityZone: zoneA, cidrBlock: "10.42.2.0/26" }, { availabilityZone: zoneB, cidrBlock: "10.42.2.64/26" }],
      databaseSubnets: [{ availabilityZone: zoneA, cidrBlock: "10.42.2.128/27" }, { availabilityZone: zoneB, cidrBlock: "10.42.2.160/27" }] },
    edge: { certificateArn, trustStoreArn, hostedZoneId },
    databases: { kmsKeyArn },
    basisSha256: { platform: digest(basis.platform), cell: digest(basis.cell) },
  };
  const observedAtUtc = new Date(now - 10_000).toISOString();
  const results = {
    identity: { Account: account, Arn: principalArn, UserId: "AIDAFIXTURE" },
    coordination: { Table: { TableArn: "arn:aws:dynamodb:" + region + ":" + account + ":table/" + coordinationTable,
      TableName: coordinationTable, TableId: tableId, TableStatus: "ACTIVE",
      KeySchema: [{ AttributeName: "operationKey", KeyType: "HASH" }],
      AttributeDefinitions: [{ AttributeName: "operationKey", AttributeType: "S" }] } },
    vpc: { Vpcs: [{ VpcId: vpcId, State: "available", OwnerId: account, CidrBlock: vpcCidr }] },
    dnsSupport: { VpcId: vpcId, EnableDnsSupport: { Value: true } },
    dnsHostnames: { VpcId: vpcId, EnableDnsHostnames: { Value: true } },
    subnets: { Subnets: existingSubnets.map(({ id, cidrBlock, availabilityZone }) =>
      ({ VpcId: vpcId, SubnetId: id, CidrBlock: cidrBlock, AvailabilityZone: availabilityZone, State: "available" })) },
    routeTables: { RouteTables: [{ VpcId: vpcId, RouteTableId: mainRouteTableId,
      Associations: [{ Main: true }, { SubnetId: existingSubnets[0].id }],
      Routes: [{ DestinationCidrBlock: "0.0.0.0/0", GatewayId: internetGatewayId, State: "active" }] }] },
    igw: { InternetGateways: [{ InternetGatewayId: internetGatewayId, Attachments: [{ VpcId: vpcId, State: "available" }] }] },
    gateways: { VpcEndpoints: [] },
    certificate: { Certificate: { CertificateArn: certificateArn, Status: "ISSUED",
      SubjectAlternativeNames: ["*.sandbox.techlong.cloud"], NotAfter: new Date(now + 24 * hour).toISOString() } },
    trust: { TrustStores: [{ TrustStoreArn: trustStoreArn, Status: "ACTIVE", NumberOfCaCertificates: 1 }] },
    zone: { HostedZone: { Id: "/hostedzone/" + hostedZoneId, Name: "sandbox.techlong.cloud.", Config: { PrivateZone: false } } },
    kms: { KeyMetadata: { Arn: kmsKeyArn, AWSAccountId: account, Enabled: true, KeyState: "Enabled",
      KeyUsage: "ENCRYPT_DECRYPT", KeySpec: "SYMMETRIC_DEFAULT" } },
  };
  return { target, observations: { observedAtUtc, results }, basis, handoff: { observedAtUtc, account, region,
    platformStackName: stackName, cellStackName: "techlong-sandbox-cell-sandbox-1", cellRoleArn: "arn:aws:iam::" + account + ":role/current-cell",
    ownersAndDependentsReviewed: true, legacyTenantWorkloadsRemaining: 0, legacyCellNetworkResourcesRemaining: 0 } };
}

async function cliFixture(t, input = fixture()) {
  const cwd = await mkdtemp(join(tmpdir(), "techlong foundation config "));
  const files = { "target.json": JSON.stringify(input.target), "observations.json": JSON.stringify(input.observations),
    "handoff.json": JSON.stringify(input.handoff), "platform-original.json": input.basis.platform, "cell-original.json": input.basis.cell };
  const output = join(cwd, "deploy.json");
  t.after(async () => {
    await Promise.all([...Object.keys(files).map(name => join(cwd, name)), output].map(file => rm(file, { force: true })));
    await rmdir(cwd);
  });
  await Promise.all(Object.entries(files).map(([name, body]) => writeFile(join(cwd, name), body)));
  const run = (...args) => exec(process.execPath, [script, ...args], { cwd });
  const build = () => run("--target", "target.json", "--observations", "observations.json", "--handoff", "handoff.json",
    "--platform-original", "platform-original.json", "--cell-original", "cell-original.json", "--out", "deploy.json");
  return { run, build, directory: cwd, output, input };
}

test("the offline CLI lists exact reads from its supplied target", async t => {
  const { run, input, output } = await cliFixture(t);
  const result = JSON.parse((await run("--target", "target.json", "--read-scope")).stdout);
  assert.equal(result.maximumCalls, 13);
  assert.equal(result.awsRequests, 0);
  assert.deepEqual(result.readScope.map(item => item.key).sort(), Object.keys(input.observations.results).sort());
  const action = key => result.readScope.find(read => read.key === key).input;
  assert.deepEqual(action("vpc"), { VpcIds: [input.target.network.vpcId] });
  assert.deepEqual(action("coordination"), { TableName: input.target.scope.coordinationTable });
  assert.deepEqual(action("certificate"), { CertificateArn: input.target.edge.certificateArn });
  assert.deepEqual(action("gateways").Filters.at(-1).Values, [
    "com.amazonaws.ca-central-1.s3", "com.amazonaws.ca-central-1.dynamodb",
  ]);
  await assert.rejects(access(output), { code: "ENOENT" });
});

test("the CLI writes a deployment config from only the five supplied files and preserves the Original bytes", async t => {
  const { build, output, input } = await cliFixture(t);
  const receipt = JSON.parse((await build()).stdout);
  const bytes = await readFile(output, "utf8");
  const config = JSON.parse(bytes);
  assert.deepEqual(receipt, { outcome: "FOUNDATION_CONFIG_READY", configSha256: hash(config), output: "deploy.json", awsRequests: 0 });
  assert.deepEqual(config.scope, input.target.scope);
  assert.equal(config.coordinationTableId, tableId);
  assert.deepEqual(config.inputs.basis, input.basis);
  assert.deepEqual(config.inputs.network.existingSubnets.map(row => row.id), ["subnet-00000001", "subnet-00000002"]);
  assert.equal(config.inputs.networkEvidenceSha256, hash(config.inputs.network));
  assert.deepEqual(config.inputs.databases, input.target.databases);
  assert.equal(config.inputs.roles.cell, input.handoff.cellRoleArn);
  assert.equal(config.inputs.handoff.previousGenerationRetirementSha256, hash(input.handoff));
  assert.equal(config.provenance.freshAwsReceiptSha256, hash(input.observations));
  assert.equal(config.provenance.observedAtUtc, input.observations.observedAtUtc);
  assert.deepEqual(config.provenance.originalSha256, input.target.basisSha256);
  await assert.rejects(build(), error => JSON.parse(error.stderr).code === "OUTPUT_EXISTS");
  assert.equal(await readFile(output, "utf8"), bytes);
});

test("one directory argument works for read scope and build, including spaces in its path", async t => {
  const { run, directory, output, input } = await cliFixture(t);
  const scoped = JSON.parse((await run(directory, "--read-scope")).stdout);
  const explicit = JSON.parse((await run("--target", "target.json", "--read-scope")).stdout);
  assert.deepEqual(scoped, explicit);
  await assert.rejects(access(output), { code: "ENOENT" });
  await assert.rejects(run(directory, "--out", output), error => JSON.parse(error.stderr).code === "PERMANENT_FOUNDATION_ARGUMENTS");
  const receipt = JSON.parse((await run(directory)).stdout);
  const generated = JSON.parse(await readFile(output, "utf8"));
  assert.deepEqual(generated, buildPermanentFoundationConfig(input));
  assert.equal(receipt.output, output);
  assert.equal(receipt.awsRequests, 0);
  await assert.rejects(run(directory), error => JSON.parse(error.stderr).code === "OUTPUT_EXISTS");
});

test("a refused CLI build leaves no configuration file", async t => {
  const input = fixture();
  input.observations.results.routeTables.NextToken = "fixture-page";
  const { build, output } = await cliFixture(t, input);
  await assert.rejects(build(), error => JSON.parse(error.stderr).code === "PERMANENT_FOUNDATION_CURRENT_COMPLETE_OBSERVATIONS_REQUIRED");
  await assert.rejects(access(output), { code: "ENOENT" });
});

test("the configuration accepts a verified session for its reviewed IAM role", () => {
  const input = fixture();
  input.target.scope.principalArn = "arn:aws:iam::" + account + ":role/deploy/current";
  input.observations.results.identity.Arn = "arn:aws:sts::" + account + ":assumed-role/current/session";
  assert.equal(buildPermanentFoundationConfig(input).scope.principalArn, input.target.scope.principalArn);
});

const rejectedInputs = [
  ["stale observations", (input, now) => { input.observations.observedAtUtc = new Date(now - 5 * hour).toISOString(); },
    "CURRENT_COMPLETE_OBSERVATIONS_REQUIRED"],
  ["missing readback", input => { delete input.observations.results.vpc; }, "CURRENT_COMPLETE_OBSERVATIONS_REQUIRED"],
  ["wrong principal", input => { input.observations.results.identity.Arn = "arn:aws:iam::" + account + ":user/other"; }, "IDENTITY"],
  ["wrong coordination key", input => { input.observations.results.coordination.Table.AttributeDefinitions[0].AttributeType = "N"; }, "COORDINATION_TABLE"],
  ["unexpected existing subnet", input => { input.observations.results.subnets.Subnets[0].CidrBlock = "10.42.4.0/24"; }, "EXISTING_SUBNETS_CHANGED"],
  ["existing gateway", input => { input.observations.results.gateways.VpcEndpoints.push({ VpcEndpointId: "vpce-00000001" }); }, "GATEWAYS_ALREADY_PRESENT"],
  ["overlapping new subnet", input => { input.target.network.publicSubnets[0].cidrBlock = "10.42.1.0/26"; }, "SUBNET_CIDR_OVERLAP"],
  ["incorrect certificate", input => { input.observations.results.certificate.Certificate.CertificateArn += "-wrong"; }, "CERTIFICATE"],
  ["stale handoff", (input, now) => { input.handoff.observedAtUtc = new Date(now - 6 * hour).toISOString(); }, "CELL_HANDOFF"],
  ["remaining legacy resources", input => { input.handoff.legacyCellNetworkResourcesRemaining = 1; }, "CELL_HANDOFF"],
  ["altered Original bytes", input => { input.basis.platform += "\n"; }, "ORIGINAL_PLATFORM"],
];
for (const [label, change, code] of rejectedInputs) {
  test("rejects " + label, () => {
    const now = Date.now();
    const input = fixture(now);
    change(input, now);
    assert.throws(() => buildPermanentFoundationConfig(input, now), new RegExp(code + "$"));
  });
}

async function targetExample() {
  return JSON.parse(await readFile(new URL("../ops/platform-hosting-deploy-v1/target.example.json", import.meta.url), "utf8"));
}

test("foundation preparation allows unpinned resources while foundation:config requires all resource pins", async () => {
  const target = await targetExample();
  const ready = readPermanentTarget(target);
  for (const field of ["hostedZoneId", "certificateArn", "trustStoreArn"]) target.edge[field] = null;
  Object.assign(target.rds.ca.pin, { arn: null, versionId: null });
  target.rds.ca.sha256 = null;
  const preparation = validateFoundationPrepareTarget(target);
  assert.equal(preparation.owner, ready.owner);
  assert.deepEqual(preparation.edge, target.edge);
  assert.deepEqual(preparation.rds.ca, target.rds.ca);
  assert.throws(() => readPermanentTarget(target), error => {
    assert.equal(error.message, "PLATFORM_TARGET_DOMAIN_OR_EDGE");
    assert.deepEqual(error.issues.map(item => item.field), ["edge.hostedZoneId", "edge.certificateArn",
      "rds.ca.sha256", "rds.ca.pin.arn", "rds.ca.pin.versionId"]);
    return true;
  });
});

test("the configuration CLI reports separate actionable errors without exposing supplied data", async t => {
  const directory = await mkdtemp(join(tmpdir(), "techlong-foundation-target-diagnostics-"));
  const targetFile = join(directory, "target.json");
  t.after(async () => {
    await rm(targetFile, { force: true });
    await rmdir(directory);
  });
  const target = await targetExample();
  target.edge.certificateArn = target.edge.certificateArn.replace(target.region, "us-east-1");
  target.edge.domain = "PRIVATE_VALUE_MUST_NOT_BE_PRINTED";
  target.rds.ca.pin.arn = target.rds.ca.pin.arn.replace(target.account, "000000000999");
  target.rds.ca.pin.versionId = "short";
  target.roles.webExecution = null;
  target.network.publicSubnets[0].cidrBlock = target.network.databaseSubnets[0].cidrBlock;
  const expectedFields = ["roles.webExecution", "edge.domain", "edge.certificateArn", "network.databaseSubnets.0.cidrBlock",
    "rds.ca.pin.arn", "rds.ca.pin.versionId"];
  assert.throws(() => validateFoundationPrepareTarget(target), error => {
    assert.equal(error.message, "PLATFORM_TARGET_VALIDATION");
    assert.deepEqual(error.issues.map(item => item.field), expectedFields);
    return true;
  });
  await writeFile(targetFile, JSON.stringify(target));
  await assert.rejects(exec(process.execPath, [script, directory]), error => {
    const output = JSON.parse(error.stderr);
    assert.equal(output.code, "PLATFORM_TARGET_ROLE_ARNS");
    assert.equal(output.awsRequests, 0);
    assert.deepEqual(output.issues.map(item => item.field), expectedFields);
    assert.ok(output.issues.every(item => item.reason && item.fix));
    assert.doesNotMatch(error.stderr, /PRIVATE_VALUE_MUST_NOT_BE_PRINTED/);
    return true;
  });
  await assert.rejects(access(join(directory, "deploy.json")), { code: "ENOENT" });
});
