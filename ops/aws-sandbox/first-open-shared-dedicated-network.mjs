import { isIPv4 } from "node:net";

const zones = ["ca-central-1a", "ca-central-1b"];
const applicationRouteTable = "FirstOpenSharedApplicationRouteTable";
const rdsRouteTable = "FirstOpenSharedRdsRouteTable";
const internetRoute = "FirstOpenSharedApplicationInternetRoute";
const ref = logicalId => ({ Ref: logicalId });
const id = (prefix, value) => typeof value === "string" && new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`).test(value);
const retain = resource => ({ ...resource, DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain" });

function requireScope(valid, code) {
  if (!valid) throw Error("FIRST_OPEN_SHARED_INSTALL_" + code);
}

export function ipv4Range(value, maximumPrefix = 28, minimumPrefix = 16) {
  const [address, prefixText, extra] = typeof value === "string" ? value.split("/") : [];
  requireScope(extra === undefined && typeof address === "string" && isIPv4(address) && /^(?:[0-9]|[1-9][0-9])$/.test(prefixText), "SUBNET_CIDR");
  const prefix = Number(prefixText);
  requireScope(prefix >= minimumPrefix && prefix <= maximumPrefix, "SUBNET_CIDR");
  const start = address.split(".").reduce((number, octet) => number * 256 + Number(octet), 0);
  const size = 2 ** (32 - prefix);
  requireScope(start % size === 0, "SUBNET_CIDR");
  return { start, end: start + size - 1 };
}

const overlaps = (left, right) => left.start <= right.end && right.start <= left.end;
const inside = (inner, outer) => inner.start >= outer.start && inner.end <= outer.end;

function candidates(pair, vpcRange, maximumPrefix, zones) {
  requireScope(Array.isArray(pair) && pair.length === zones.length && pair.every(subnet =>
    subnet && Object.keys(subnet).sort().join(",") === "availabilityZone,cidrBlock"), "SUBNET_BINDING");
  return zones.map(zone => {
    const subnet = pair.find(item => item.availabilityZone === zone);
    requireScope(subnet, "SUBNET_BINDING");
    const range = ipv4Range(subnet.cidrBlock, maximumPrefix);
    requireScope(inside(range, vpcRange), "SUBNET_CIDR");
    return { ...subnet, range };
  });
}

export function renderFirstOpenDedicatedNetwork(network, target) {
  const selectedZones = target?.network.zones ?? zones;
  requireScope(network && id("vpc", network.vpcId) && id("igw", network.internetGatewayId) &&
    (target || id("rtb", network.mainRouteTableId)) && network.dnsSupport === true && network.dnsHostnames === true, "NETWORK_BINDING");
  const { vpcId, internetGatewayId, mainRouteTableId, existingSubnets } = network;
  const vpcRange = ipv4Range(network.vpcCidr);
  requireScope(Array.isArray(existingSubnets) && existingSubnets.every(subnet => subnet && id("subnet", subnet.id) &&
    (target || id("rtb", subnet.routeTableId) && /^ca-central-1[a-z]$/.test(subnet.availabilityZone))) &&
    new Set(existingSubnets.map(subnet => subnet.id)).size === existingSubnets.length &&
    (target || zones.every(zone => existingSubnets.some(subnet => subnet.availabilityZone === zone && subnet.routeTableId === mainRouteTableId))),
  "EXISTING_SUBNET_BINDING");
  const occupiedRanges = existingSubnets.map(subnet => ipv4Range(subnet.cidrBlock));
  const associatedRanges = [vpcRange, ...(target ? network.associatedVpcCidrs ?? [] : []).map(cidr => ipv4Range(cidr))];
  requireScope(occupiedRanges.every(range => associatedRanges.some(vpc => inside(range, vpc))), "SUBNET_CIDR");
  const application = candidates(network.publicSubnets, vpcRange, 27, selectedZones);
  const database = candidates(network.databaseSubnets, vpcRange, 28, selectedZones);
  for (const { range } of [...application, ...database]) {
    requireScope(occupiedRanges.every(occupied => !overlaps(range, occupied)), "SUBNET_CIDR_OVERLAP");
    occupiedRanges.push(range);
  }

  const externalRouteTable = target?.network.applicationRouteTableId;
  const resources = {
    [applicationRouteTable]: { Type: "AWS::EC2::RouteTable", Properties: { VpcId: vpcId } },
    [rdsRouteTable]: retain({ Type: "AWS::EC2::RouteTable", Properties: { VpcId: vpcId } }),
    [internetRoute]: { Type: "AWS::EC2::Route", Properties: {
      RouteTableId: ref(applicationRouteTable), DestinationCidrBlock: "0.0.0.0/0", GatewayId: internetGatewayId,
    } },
  };
  if (externalRouteTable) {
    delete resources[applicationRouteTable];
    delete resources[internetRoute];
  }

  function addSubnet({ availabilityZone, cidrBlock }, name, routeTableId, isPublic, index) {
    const suffix = index === 0 ? "A" : "B";
    const subnet = `FirstOpenShared${name}Subnet${suffix}`;
    const association = `FirstOpenShared${name}SubnetRoute${suffix}`;
    const subnetResource = { Type: "AWS::EC2::Subnet", Properties: {
      VpcId: vpcId, AvailabilityZone: availabilityZone, CidrBlock: cidrBlock, MapPublicIpOnLaunch: isPublic,
    } };
    const routeAssociation = { Type: "AWS::EC2::SubnetRouteTableAssociation", Properties: {
      SubnetId: ref(subnet), RouteTableId: routeTableId,
    } };
    // A retained RDS subnet must stay associated with its private route table.
    resources[subnet] = isPublic ? subnetResource : retain(subnetResource);
    resources[association] = isPublic ? routeAssociation : retain(routeAssociation);
    return { subnet: ref(subnet), association };
  }

  const appRoute = externalRouteTable ?? ref(applicationRouteTable);
  const publicBindings = application.map((subnet, index) => addSubnet(subnet, "Application", appRoute, true, index));
  const privateBindings = database.map((subnet, index) => addSubnet(subnet, "Rds", ref(rdsRouteTable), false, index));
  return {
    resources,
    publicSubnets: publicBindings.map(item => item.subnet),
    databaseSubnets: privateBindings.map(item => item.subnet),
    applicationRouteTable: appRoute,
    publicRouteDependencies: [...(externalRouteTable ? [] : [internetRoute]), ...publicBindings.map(item => item.association)],
    privateRouteDependencies: privateBindings.map(item => item.association),
  };
}
