import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { renderFirstOpenCellIngressCandidate } from "../ops/aws-sandbox/first-open-cell-ingress-candidate.mjs";
import { canonicalTemplateSha256 } from "../ops/aws-sandbox/scripts/verify-change-set-template.mjs";

const originalUrl = new URL("../ops/deployment-baseline/cell-detach-draft.template.json", import.meta.url);
const ownerStackId = "arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1";

const privateAlbGroup = "FirstOpenPrivateAlbSecurityGroup";
const platformTaskGroup = "FirstOpenPlatformTaskSecurityGroupId";
const cellTaskGroup = "TaskSecurityGroup";
const privateAlb = "FirstOpenPrivateAlb";
const privateHttps = "FirstOpenPrivateHttpsListener";
const privateControl = "FirstOpenPrivateControlListener";

function loadBasis() {
  // Reproduce the locked Cell data from the local private-network and subnet-output receipts.
  const resources = {
    FirstOpenPrivateRouteTable: { Type: "AWS::EC2::RouteTable", Properties: { VpcId: ref("CellVpc") } },
  };
  for (const [suffix, cidr, az] of [["A", "10.88.2.0/27", "ca-central-1a"], ["B", "10.88.2.32/27", "ca-central-1b"]]) {
    const subnet = `FirstOpenPrivateSubnet${suffix}`;
    resources[subnet] = {
      Type: "AWS::EC2::Subnet",
      Properties: {
        VpcId: ref("CellVpc"), CidrBlock: cidr, AvailabilityZone: az,
        MapPublicIpOnLaunch: false, AssignIpv6AddressOnCreation: false,
      },
    };
    resources[`FirstOpenPrivateRouteAssociation${suffix}`] = {
      Type: "AWS::EC2::SubnetRouteTableAssociation",
      Properties: { SubnetId: ref(subnet), RouteTableId: ref("FirstOpenPrivateRouteTable") },
    };
  }
  return {
    original: JSON.parse(readFileSync(originalUrl, "utf8")),
    network: { installationAuthorized: false, fragments: { cell: { ownerStackId, Resources: resources } } },
    subnetOutput: {
      state: "LOCAL_CELL_OUTPUT_CANDIDATE_VERIFIED",
      installationAuthorized: false,
      ownerStackId,
      basisSha256: "89e578f8dac07e998a03bd89a79fe05bc033e286e65050816a6ff72d9bbe743c",
      originalCellCanonicalSha256: "42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355",
      Outputs: {
        FirstOpenTenantPrivateSubnetIds: {
          Description: "First-open tenant ECS private subnets in AZ A, B order",
          Value: { "Fn::Join": [",", [ref("FirstOpenPrivateSubnetA"), ref("FirstOpenPrivateSubnetB")]] },
        },
      },
    },
  };
}

function ref(logicalId) {
  return { Ref: logicalId };
}

function groupId(logicalId) {
  return { "Fn::GetAtt": [logicalId, "GroupId"] };
}

function tcp(port) {
  return { IpProtocol: "tcp", FromPort: port, ToPort: port };
}

function withoutDescription(rule) {
  return Object.fromEntries(Object.entries(rule).filter(([key]) => key !== "Description"));
}

test("Cell private ingress adds only the bound ALB, two listeners and scoped security group rules", () => {
  const { fragment } = renderFirstOpenCellIngressCandidate(loadBasis());
  const { Resources, Parameters, Outputs } = fragment;
  assert.deepEqual(Object.fromEntries(Object.entries(Resources).map(([id, { Type }]) => [id, Type])), {
    [privateAlbGroup]: "AWS::EC2::SecurityGroup",
    [privateAlb]: "AWS::ElasticLoadBalancingV2::LoadBalancer",
    [privateHttps]: "AWS::ElasticLoadBalancingV2::Listener",
    [privateControl]: "AWS::ElasticLoadBalancingV2::Listener",
    FirstOpenPrivateTenantTaskIngress: "AWS::EC2::SecurityGroupIngress",
  });

  const group = Resources[privateAlbGroup].Properties;
  assert.deepEqual(group.VpcId, ref("CellVpc"));
  assert.deepEqual(group.SecurityGroupIngress.map(withoutDescription).sort((a, b) => a.FromPort - b.FromPort), [
    { ...tcp(443), SourceSecurityGroupId: ref(platformTaskGroup) },
    { ...tcp(8443), SourceSecurityGroupId: ref(platformTaskGroup) },
  ]);
  assert.deepEqual(group.SecurityGroupEgress.map(withoutDescription), [
    { ...tcp(3000), DestinationSecurityGroupId: groupId(cellTaskGroup) },
  ]);
  assert.deepEqual(withoutDescription(Resources.FirstOpenPrivateTenantTaskIngress.Properties), {
    ...tcp(3000), GroupId: groupId(cellTaskGroup), SourceSecurityGroupId: groupId(privateAlbGroup),
  });

  const alb = Resources[privateAlb].Properties;
  assert.deepEqual(Resources[privateAlb].DependsOn, ["FirstOpenPrivateRouteAssociationA", "FirstOpenPrivateRouteAssociationB"]);
  assert.equal(alb.Name, "techlong-sandbox-cell-private-v1");
  assert.equal(alb.Scheme, "internal");
  assert.equal(alb.Type, "application");
  assert.equal(alb.IpAddressType ?? "ipv4", "ipv4");
  assert.deepEqual(alb.Subnets, [ref("FirstOpenPrivateSubnetA"), ref("FirstOpenPrivateSubnetB")]);
  assert.equal(Object.hasOwn(alb, "SubnetMappings"), false);
  assert.deepEqual(alb.SecurityGroups, [groupId(privateAlbGroup)]);
  assert.ok(alb.LoadBalancerAttributes.some(({ Key, Value }) => Key === "routing.http.preserve_host_header.enabled" && Value === "true"));
  for (const properties of [group, alb]) {
    assert.deepEqual(properties.Tags.map(({ Key }) => Key).sort(), ["CellId", "CleanupMode", "DeliveryTrack", "Environment", "ManagedBy"]);
  }

  for (const [id, port] of [[privateHttps, 443], [privateControl, 8443]]) {
    const listener = Resources[id].Properties;
    assert.equal(listener.Port, port);
    assert.equal(listener.Protocol, "HTTPS");
    assert.deepEqual(listener.LoadBalancerArn, ref(privateAlb));
    assert.deepEqual(listener.Certificates, [{ CertificateArn: ref("CertificateArn") }]);
    assert.equal(listener.DefaultActions.length, 1);
    const [action] = listener.DefaultActions;
    assert.equal(action.Type, "fixed-response");
    assert.equal(action.FixedResponseConfig.StatusCode, "404");
    assert.equal(Object.hasOwn(action, "TargetGroupArn"), false);
    assert.equal(Object.hasOwn(action, "ForwardConfig"), false);
  }
  assert.equal(Resources[privateHttps].Properties.MutualAuthentication?.Mode ?? "off", "off");
  const controlAuthentication = Resources[privateControl].Properties.MutualAuthentication;
  assert.equal(controlAuthentication.Mode, "verify");
  assert.deepEqual(controlAuthentication.TrustStoreArn, ref("ControlTrustStoreArn"));
  assert.equal(controlAuthentication.IgnoreClientCertificateExpiry ?? false, false);

  assert.deepEqual(Object.keys(Parameters), [platformTaskGroup]);
  assert.equal(Parameters[platformTaskGroup].Type, "String");
  assert.equal(Object.hasOwn(Parameters[platformTaskGroup], "Default"), false);
  const securityGroupIdPattern = new RegExp(Parameters[platformTaskGroup].AllowedPattern);
  assert.match("sg-1234abcd", securityGroupIdPattern);
  assert.match("sg-0123456789abcdef0", securityGroupIdPattern);
  assert.doesNotMatch("sg-0123456789abcdef", securityGroupIdPattern);
  assert.doesNotMatch("sg-1234abcd,sg-1234abcd", securityGroupIdPattern);
  assert.deepEqual(Object.fromEntries(Object.entries(Outputs).map(([id, { Value }]) => [id, Value])), {
    FirstOpenPrivateHttpsListenerArn: ref(privateHttps),
    FirstOpenPrivateControlListenerArn: ref(privateControl),
  });
});

test("Cell private ingress combines the approved local bases additively and pins the template digest", () => {
  const basis = loadBasis();
  const snapshot = structuredClone(basis);
  const candidate = renderFirstOpenCellIngressCandidate(basis);
  const { original, subnetOutput, network } = snapshot;
  const { Resources: networkResources } = network.fragments.cell;
  const { fragment, template } = candidate;

  assert.equal(candidate.ownerStackId, ownerStackId);
  assert.equal(candidate.ownerStackId, subnetOutput.ownerStackId);
  assert.equal(candidate.installationAuthorized, false);
  assert.deepEqual(basis, snapshot);
  assert.deepEqual(template, {
    ...original,
    Resources: { ...original.Resources, ...networkResources, ...fragment.Resources },
    Parameters: { ...original.Parameters, ...fragment.Parameters },
    Outputs: { ...original.Outputs, ...subnetOutput.Outputs, ...fragment.Outputs },
  });
  assert.deepEqual([template.Resources, template.Parameters, template.Outputs].map((section) => Object.keys(section).length), [22, 5, 8]);
  assert.equal(candidate.templateSha256, canonicalTemplateSha256(JSON.stringify(template)));
  assert.deepEqual(renderFirstOpenCellIngressCandidate(loadBasis()), candidate);
});

test("Cell private ingress fails closed with missing or incomplete local bases", () => {
  assert.throws(() => renderFirstOpenCellIngressCandidate({}), { message: "FIRST_OPEN_CELL_INGRESS_BASIS" });
});

const driftCases = {
  "changed Original": ({ original }) => { original.Description += " changed"; },
  "new resource colliding with the Original": ({ original }) => { original.Resources[privateAlb] = original.Resources.CellVpc; },
  "different Cell owner": ({ network }) => { network.fragments.cell.ownerStackId += "-changed"; },
  "different reserved subnet": ({ network }) => { network.fragments.cell.Resources.FirstOpenPrivateSubnetA.Properties.CidrBlock = "10.88.2.128/27"; },
  "network marked authorized for installation": ({ network }) => { network.installationAuthorized = true; },
  "subnet output with reversed AZ order": ({ subnetOutput }) => {
    subnetOutput.Outputs.FirstOpenTenantPrivateSubnetIds.Value["Fn::Join"][1].reverse();
  },
};

for (const [label, change] of Object.entries(driftCases)) {
  test(`Cell private ingress rejects ${label}`, () => {
    const basis = loadBasis();
    change(basis);
    assert.throws(() => renderFirstOpenCellIngressCandidate(basis), { message: "FIRST_OPEN_CELL_INGRESS_BASIS" });
  });
}
