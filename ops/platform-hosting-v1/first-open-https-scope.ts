import { lookup } from "node:dns/promises";
import { Agent } from "node:https";
import { isIPv4, type LookupFunction } from "node:net";
import { NodeHttpHandler } from "@smithy/node-http-handler";

export function isFirstOpenPrivateV4(address: string) {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split(".").map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

export function firstOpenPrivateLookup(expected: string): LookupFunction {
  return (hostname, options, callback) => {
    if (hostname !== expected) {
      callback(Error("ECS_FIRST_OPEN_PRIVATE_DNS_SCOPE"), "");
      return;
    }
    void lookup(hostname, { all: true, family: 4 }).then(records => {
      if (!records.length || records.some(record => !isFirstOpenPrivateV4(record.address))) {
        callback(Error("ECS_FIRST_OPEN_PRIVATE_DNS_SCOPE"), "");
        return;
      }
      callback(null, options.all ? records : records[0].address, 4);
    }, () => callback(Error("ECS_FIRST_OPEN_PRIVATE_DNS_UNAVAILABLE"), ""));
  };
}

const regionalInterfaceServices = ["sts", "cloudformation", "ecs", "api.ecr", "elasticloadbalancing", "rds", "secretsmanager", "ec2"];
const regionalGatewayServices = ["s3", "dynamodb"];

export function isFirstOpenRoute53Endpoint(value: string) {
  return /^https:\/\/vpce-[a-z0-9-]{9,95}\.route53\.us-east-1\.vpce\.amazonaws\.com$/.test(value);
}

export const FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT = "https://route53.amazonaws.com";
export type FirstOpenAwsRouting = "private" | "official";

/** Limit the final serialized SDK request before DNS resolution or socket creation. */
export function createFirstOpenHttpsHandler(endpoint: string, routing: FirstOpenAwsRouting = "private", region = "ca-central-1"): NodeHttpHandler {
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region) || /^(cn|us-gov|us-iso)/.test(region)) throw Error("ECS_FIRST_OPEN_AWS_ENDPOINT_SCOPE");
  const url = new URL(endpoint);
  const hostname = url.hostname;
  const regionalInterfaceHosts = new Set(regionalInterfaceServices.map(service => `${service}.${region}.amazonaws.com`));
  const regionalGatewayHosts = new Set(regionalGatewayServices.map(service => `${service}.${region}.amazonaws.com`));
  const usePrivateDns = routing === "private" && (regionalInterfaceHosts.has(hostname) || isFirstOpenRoute53Endpoint(endpoint));
  const isOfficial = routing === "official" && (regionalInterfaceHosts.has(hostname) || endpoint === FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT ||
    endpoint === "https://iam.amazonaws.com");
  // The S3 and DynamoDB gateway routes use the regional service's ordinary DNS.
  if (endpoint !== `https://${hostname}` || (!usePrivateDns && !isOfficial && !regionalGatewayHosts.has(hostname))) {
    throw Error("ECS_FIRST_OPEN_AWS_ENDPOINT_SCOPE");
  }
  return new class extends NodeHttpHandler {
    override async handle(request: Parameters<NodeHttpHandler["handle"]>[0], options?: Parameters<NodeHttpHandler["handle"]>[1]) {
      if (request.protocol !== "https:" || request.hostname !== hostname || (request.port !== undefined && request.port !== 443)) {
        throw Error("ECS_FIRST_OPEN_AWS_ENDPOINT_SCOPE");
      }
      const hostHeaders = Object.entries(request.headers).filter(([name]) => name.toLowerCase() === "host");
      if (hostHeaders.some(([, value]) => value !== hostname && value !== `${hostname}:443`)) {
        throw Error("ECS_FIRST_OPEN_AWS_ENDPOINT_SCOPE");
      }
      return super.handle(request, options);
    }
  }({ connectionTimeout: 4_000, requestTimeout: 7_000, throwOnRequestTimeout: true,
    httpsAgent: new Agent({ keepAlive: false, minVersion: "TLSv1.2", rejectUnauthorized: true,
      lookup: usePrivateDns ? firstOpenPrivateLookup(hostname) : undefined }) });
}
