import { Hash } from "@smithy/core/serde";
import { HttpRequest } from "@smithy/core/transport";
import { SignatureV4 } from "@smithy/signature-v4";
import { parseXML } from "@aws-sdk/xml-builder";
import { createFirstOpenHttpsHandler, type FirstOpenAwsRouting } from "./first-open-https-scope.ts";
import type { InspectorRead } from "./first-open-inspector-sdk.ts";

type Credentials = ConstructorParameters<typeof SignatureV4>[0]["credentials"];
type XmlFields = Record<string, unknown>;
const eniId = /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const groupId = /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/;
const failure = () => Error("ECS_FIRST_OPEN_EC2_PRIVATE_READBACK");

function object(value: unknown): XmlFields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw failure();
  return value as XmlFields;
}

function rows(value: unknown): XmlFields[] {
  if (value === "" || value === undefined) return [];
  const set = object(value).item;
  return set === undefined ? [] : (Array.isArray(set) ? set : [set]).map(object);
}

function responseObject(xml: string, tag: string) {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) || Buffer.byteLength(xml) > 512_000) throw failure();
  let decoded: unknown;
  try { decoded = parseXML(xml); } catch { throw failure(); }
  const result = object(object(decoded)[tag]);
  if (result.nextToken !== undefined && typeof result.nextToken !== "string") throw failure();
  return result;
}

export function parseFirstOpenEniResponse(xml: string) {
  const result = responseObject(xml, "DescribeNetworkInterfacesResponse");
  return {
    ...(typeof result.nextToken === "string" && result.nextToken && { NextToken: result.nextToken }),
    NetworkInterfaces: rows(result.networkInterfaceSet).map(eni => ({ NetworkInterfaceId: eni.networkInterfaceId,
      OwnerId: eni.ownerId, VpcId: eni.vpcId, SubnetId: eni.subnetId, Status: eni.status, PrivateIpAddress: eni.privateIpAddress,
      Attachment: eni.attachment === undefined ? undefined : { Status: object(eni.attachment).status },
      Groups: rows(eni.groupSet).map(group => ({ GroupId: group.groupId })),
    })),
  };
}

function port(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^-?\d{1,5}$/.test(value) || Number(value) < -1 || Number(value) > 65_535) throw failure();
  return Number(value);
}

function rules(value: unknown) {
  return rows(value).map(rule => ({ IpProtocol: rule.ipProtocol, FromPort: port(rule.fromPort), ToPort: port(rule.toPort),
    UserIdGroupPairs: rows(rule.groups).map(group => ({ GroupId: group.groupId, UserId: group.userId, VpcId: group.vpcId,
      VpcPeeringConnectionId: group.vpcPeeringConnectionId })),
    IpRanges: rows(rule.ipRanges).map(range => ({ CidrIp: range.cidrIp })),
    Ipv6Ranges: rows(rule.ipv6Ranges).map(range => ({ CidrIpv6: range.cidrIpv6 })),
    PrefixListIds: rows(rule.prefixListIds).map(list => ({ PrefixListId: list.prefixListId })),
  }));
}

export function parseFirstOpenSecurityGroupsResponse(xml: string) {
  const result = responseObject(xml, "DescribeSecurityGroupsResponse");
  return { ...(typeof result.nextToken === "string" && result.nextToken.length > 0 ? { NextToken: result.nextToken } : {}),
    SecurityGroups: rows(result.securityGroupInfo).map(group => ({
    GroupId: group.groupId, VpcId: group.vpcId, OwnerId: group.ownerId, IpPermissions: rules(group.ipPermissions),
    IpPermissionsEgress: rules(group.ipPermissionsEgress),
  })) };
}

/** Narrow EC2 Query binding. The runtime ships Smithy and AWS's XML parser. */
export function createFirstOpenEc2PrivateReader(credentials: Credentials, region: string, routing: FirstOpenAwsRouting,
  { handle }: { handle?: ReturnType<typeof createFirstOpenHttpsHandler>["handle"] } = {}): InspectorRead {
  const hostname = `ec2.${region}.amazonaws.com`;
  const handler = createFirstOpenHttpsHandler(`https://${hostname}`, routing, region);
  const submit = handle ?? handler.handle.bind(handler);
  const sign = new SignatureV4({ credentials, region, service: "ec2", sha256: Hash.bind(null, "sha256") });
  return async (service, operation, input, signal) => {
    const interfaces = operation === "describe-network-interfaces";
    const ids = interfaces ? input.NetworkInterfaceIds : input.GroupIds;
    if (service !== "ec2" || (!interfaces && operation !== "describe-security-groups") || Object.keys(input).length !== 1 ||
      !Array.isArray(ids) || !ids.length || ids.length > 16 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== "string" || !(interfaces ? eniId : groupId).test(id))) throw failure();
    signal.throwIfAborted();
    const params = new URLSearchParams({ Action: interfaces ? "DescribeNetworkInterfaces" : "DescribeSecurityGroups", Version: "2016-11-15" });
    ids.forEach((id, index) => params.set(`${interfaces ? "NetworkInterfaceId" : "GroupId"}.${index + 1}`, id));
    const request = await sign.sign(new HttpRequest({ protocol: "https:", hostname, port: 443, path: "/", method: "POST",
      headers: { host: hostname, "content-type": "application/x-www-form-urlencoded; charset=utf-8" }, body: params.toString() }));
    signal.throwIfAborted();
    const { response } = await submit(new HttpRequest(request), { abortSignal: signal });
    const body = response.body;
    if (response.statusCode !== 200 || !body || !(Symbol.asyncIterator in body)) {
      body?.destroy?.();
      throw failure();
    }
    const data: Buffer[] = [];
    let bytes = 0;
    try {
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        signal.throwIfAborted();
        if (!(chunk instanceof Uint8Array) || (bytes += chunk.byteLength) > 512_000) throw failure();
        data.push(Buffer.from(chunk));
      }
    } finally {
      body.destroy?.();
    }
    const xml = Buffer.concat(data, bytes).toString("utf8");
    return interfaces ? parseFirstOpenEniResponse(xml) : parseFirstOpenSecurityGroupsResponse(xml);
  };
}
