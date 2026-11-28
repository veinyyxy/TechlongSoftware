import { hash } from "../temporary-idle/environment-cfn.mjs";
import {
  FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT, FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT,
} from "../../lib/deployments/execution/first-open-tenant-network.ts";

const ownerStackId = "arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1";
const originalSha256 = "42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355";
const networkSha256 = "89e578f8dac07e998a03bd89a79fe05bc033e286e65050816a6ff72d9bbe743c";
const cellNetworkCanonicalSha256 = "49b5bdf2a85916ccca98c37094d050849a00314b3f8c974b1dd73971cf2c9b76";
const subnetOutputCanonicalSha256 = "bb9b0feb2ae0951ce13ca1817455228be78bf5617c9b47c5e6c63b4dd976a692";
const callerParameter = "FirstOpenPlatformTaskSecurityGroupId";
const albId = "FirstOpenPrivateAlb";
const albGroupId = "FirstOpenPrivateAlbSecurityGroup";
const httpsId = "FirstOpenPrivateHttpsListener";
const controlId = "FirstOpenPrivateControlListener";
const ownershipTags = ["Environment", "ManagedBy", "CellId", "DeliveryTrack", "CleanupMode"];
const ref = name => ({ Ref: name });
const groupId = name => ({ "Fn::GetAtt": [name, "GroupId"] });

function scopedPort(port) {
  return { IpProtocol: "tcp", FromPort: port, ToPort: port };
}

function listener(port) {
  return {
    Type: "AWS::ElasticLoadBalancingV2::Listener",
    Properties: {
      LoadBalancerArn: ref(albId),
      Port: port,
      Protocol: "HTTPS",
      Certificates: [{ CertificateArn: ref("CertificateArn") }],
      SslPolicy: "ELBSecurityPolicy-TLS13-1-2-2021-06",
      DefaultActions: [{ Type: "fixed-response", FixedResponseConfig: { StatusCode: "404", ContentType: "text/plain" } }],
    },
  };
}

/** Render a local additive candidate using the already verified Cell and private subnets. */
export function renderFirstOpenCellIngressCandidate({ original, network, subnetOutput } = {}) {
  const cell = network?.fragments?.cell;
  if (!original || !cell || !subnetOutput ||
    hash(original) !== originalSha256 || hash(cell) !== cellNetworkCanonicalSha256 ||
    hash(subnetOutput) !== subnetOutputCanonicalSha256 || network.installationAuthorized !== false ||
    cell.ownerStackId !== ownerStackId || subnetOutput.ownerStackId !== ownerStackId || subnetOutput.basisSha256 !== networkSha256) {
    throw Error("FIRST_OPEN_CELL_INGRESS_BASIS");
  }

  const tags = original.Resources.LoadBalancerSecurityGroup.Properties.Tags.filter(tag => ownershipTags.includes(tag.Key));
  const control = listener(8443);
  control.Properties.MutualAuthentication = {
    Mode: "verify", TrustStoreArn: ref("ControlTrustStoreArn"), IgnoreClientCertificateExpiry: false,
  };
  const fragment = {
    Parameters: {
      [callerParameter]: {
        Type: "String",
        AllowedPattern: "^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$",
        Description: "Reviewed dedicated first-open ECS task security group in the platform VPC",
      },
    },
    Resources: {
      [albGroupId]: {
        Type: "AWS::EC2::SecurityGroup",
        Properties: {
          GroupDescription: "First-open private Cell application load balancer",
          VpcId: ref("CellVpc"),
          SecurityGroupIngress: [443, 8443].map(port => ({ ...scopedPort(port), SourceSecurityGroupId: ref(callerParameter) })),
          SecurityGroupEgress: [{ ...scopedPort(3000), DestinationSecurityGroupId: groupId("TaskSecurityGroup") }],
          Tags: structuredClone(tags),
        },
      },
      [albId]: {
        Type: "AWS::ElasticLoadBalancingV2::LoadBalancer",
        DependsOn: ["FirstOpenPrivateRouteAssociationA", "FirstOpenPrivateRouteAssociationB"],
        Properties: {
          Name: "techlong-sandbox-cell-private-v1",
          Scheme: "internal",
          Type: "application",
          IpAddressType: "ipv4",
          Subnets: [ref("FirstOpenPrivateSubnetA"), ref("FirstOpenPrivateSubnetB")],
          SecurityGroups: [groupId(albGroupId)],
          LoadBalancerAttributes: [
            { Key: "routing.http.preserve_host_header.enabled", Value: "true" },
            { Key: "routing.http.drop_invalid_header_fields.enabled", Value: "true" },
            { Key: "idle_timeout.timeout_seconds", Value: "30" },
          ],
          Tags: structuredClone(tags),
        },
      },
      [httpsId]: listener(443),
      [controlId]: control,
      FirstOpenPrivateTenantTaskIngress: {
        Type: "AWS::EC2::SecurityGroupIngress",
        Properties: { GroupId: groupId("TaskSecurityGroup"), ...scopedPort(3000), SourceSecurityGroupId: groupId(albGroupId) },
      },
    },
    Outputs: {
      [FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT]: { Value: ref(httpsId) },
      [FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT]: { Value: ref(controlId) },
    },
  };
  const template = structuredClone(original);
  const additions = [
    ["Resources", cell.Resources],
    ["Outputs", subnetOutput.Outputs],
    ...Object.entries(fragment),
  ];
  for (const [section, entries] of additions) {
    if (Object.keys(entries).some(key => Object.hasOwn(template[section], key))) throw Error("FIRST_OPEN_CELL_INGRESS_COLLISION");
    Object.assign(template[section], structuredClone(entries));
  }
  return { installationAuthorized: false, ownerStackId, fragment, template, templateSha256: hash(template) };
}
