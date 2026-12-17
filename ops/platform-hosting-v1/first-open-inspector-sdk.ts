import { get } from "node:https";
import { checkServerIdentity, type TLSSocket } from "node:tls";
import { CloudFormationClient, DescribeStackEventsCommand, DescribeStacksCommand, GetTemplateCommand, ListStackResourcesCommand, ListChangeSetsCommand } from "@aws-sdk/client-cloudformation";
import { ECRClient, BatchGetImageCommand } from "@aws-sdk/client-ecr";
import { ECSClient, DescribeServicesCommand, DescribeTaskDefinitionCommand, ListTasksCommand, DescribeTasksCommand } from "@aws-sdk/client-ecs";
import { ElasticLoadBalancingV2Client, DescribeListenersCommand, DescribeLoadBalancersCommand, DescribeTargetGroupsCommand,
  DescribeTargetHealthCommand, DescribeRulesCommand } from "@aws-sdk/client-elastic-load-balancing-v2";
import { RDSClient, DescribeDBInstancesCommand } from "@aws-sdk/client-rds";
import { Route53Client, ListResourceRecordSetsCommand } from "@aws-sdk/client-route-53";
import { S3Client, HeadBucketCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { SecretsManagerClient, DescribeSecretCommand } from "@aws-sdk/client-secrets-manager";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { IAMClient, SimulatePrincipalPolicyCommand } from "@aws-sdk/client-iam";
import { FIRST_OPEN_TASK_REGION, type attestFirstOpenTask } from "./first-open-task-identity.ts";
import { createFirstOpenHttpsHandler, firstOpenPrivateLookup, FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT,
  isFirstOpenPrivateV4, isFirstOpenRoute53Endpoint, type FirstOpenAwsRouting } from "./first-open-https-scope.ts";
import { resolveFirstOpenSharedAlbV4, type FirstOpenAddressLookup } from "./first-open-shared-alb.ts";
import { createFirstOpenEc2PrivateReader } from "./first-open-ec2-eni.ts";

export { isFirstOpenRoute53Endpoint } from "./first-open-https-scope.ts";

type Credentials = Awaited<ReturnType<typeof attestFirstOpenTask>>["credentials"];
type RoleObservation = { Account?: string; Arn?: string };
export type InspectorRead = (service: string, operation: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

export function createFirstOpenInspectorSdk(credentials: Credentials, route53Endpoint: string, routing: FirstOpenAwsRouting = "private",
  region: string = FIRST_OPEN_TASK_REGION) {
  if ((routing === "private" ? !isFirstOpenRoute53Endpoint(route53Endpoint) : route53Endpoint !== FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT) ||
    typeof credentials !== "function") {
    throw Error("ECS_FIRST_OPEN_INSPECTOR_SCOPE");
  }
  const sdk = { region, maxAttempts: 1, credentials, useFipsEndpoint: false, useDualstackEndpoint: false };
  const optionsFor = (service: string) => {
    const endpoint = `https://${service}.${region}.amazonaws.com`;
    return { ...sdk, endpoint, requestHandler: createFirstOpenHttpsHandler(endpoint, routing, region) };
  };
  const sts = new STSClient(optionsFor("sts"));
  const cfn = new CloudFormationClient(optionsFor("cloudformation"));
  const ecs = new ECSClient(optionsFor("ecs"));
  const privateNetwork = createFirstOpenEc2PrivateReader(credentials, region, routing);
  const ecRegistry = new ECRClient(optionsFor("api.ecr"));
  const loadBalancing = new ElasticLoadBalancingV2Client(optionsFor("elasticloadbalancing"));
  const rds = new RDSClient(optionsFor("rds"));
  const dns = new Route53Client({ ...sdk, region: "us-east-1", endpoint: route53Endpoint, requestHandler: createFirstOpenHttpsHandler(route53Endpoint, routing, region) });
  const secrets = new SecretsManagerClient(optionsFor("secretsmanager"));
  const s3 = new S3Client({ ...optionsFor("s3"), forcePathStyle: true, followRegionRedirects: false });
  const iamEndpoint = "https://iam.amazonaws.com";
  const iam = routing === "official" && new IAMClient({ ...sdk, region: "us-east-1", endpoint: iamEndpoint,
    requestHandler: createFirstOpenHttpsHandler(iamEndpoint, routing, region) });

  const read: InspectorRead = async (service, operation, input, signal) => {
    signal.throwIfAborted();
    const options = { abortSignal: signal };
    // This input is constructed and bounded by the adapter before it reaches the SDK.
    const exact = input as never;
    switch (service + ":" + operation) {
      case "cloudformation:describe-stacks": return cfn.send(new DescribeStacksCommand(exact), options);
      case "cloudformation:describe-stack-events": return cfn.send(new DescribeStackEventsCommand(exact), options);
      case "cloudformation:get-template": return cfn.send(new GetTemplateCommand(exact), options);
      case "cloudformation:list-stack-resources": return cfn.send(new ListStackResourcesCommand(exact), options);
      case "cloudformation:list-change-sets": return cfn.send(new ListChangeSetsCommand(exact), options);
      case "ecs:describe-services": return ecs.send(new DescribeServicesCommand(exact), options);
      case "ecs:describe-task-definition": return ecs.send(new DescribeTaskDefinitionCommand(exact), options);
      case "ecs:list-tasks": return ecs.send(new ListTasksCommand(exact), options);
      case "ecs:describe-tasks": return ecs.send(new DescribeTasksCommand(exact), options);
      case "ec2:describe-network-interfaces":
      case "ec2:describe-security-groups": return privateNetwork(service, operation, input, signal);
      case "ecr:batch-get-image": return ecRegistry.send(new BatchGetImageCommand(exact), options);
      case "elbv2:describe-listeners": return loadBalancing.send(new DescribeListenersCommand(exact), options);
      case "elbv2:describe-load-balancers": return loadBalancing.send(new DescribeLoadBalancersCommand(exact), options);
      case "elbv2:describe-target-groups": return loadBalancing.send(new DescribeTargetGroupsCommand(exact), options);
      case "elbv2:describe-target-health": return loadBalancing.send(new DescribeTargetHealthCommand(exact), options);
      case "elbv2:describe-rules": return loadBalancing.send(new DescribeRulesCommand(exact), options);
      case "rds:describe-db-instances": return rds.send(new DescribeDBInstancesCommand(exact), options);
      case "route53:list-resource-record-sets": return dns.send(new ListResourceRecordSetsCommand(exact), options);
      case "secretsmanager:describe-secret": return secrets.send(new DescribeSecretCommand(exact), options);
      case "iam:simulate-principal-policy":
        if (iam) return iam.send(new SimulatePrincipalPolicyCommand(exact), options);
        throw Error("ECS_FIRST_OPEN_INSPECTOR_OPERATION");
      case "s3api:head-bucket": return s3.send(new HeadBucketCommand(exact), options);
      case "s3api:list-objects-v2": return s3.send(new ListObjectsV2Command(exact), options);
      default: throw Error("ECS_FIRST_OPEN_INSPECTOR_OPERATION");
    }
  };
  return { read, caller: (signal: AbortSignal): Promise<RoleObservation> => sts.send(new GetCallerIdentityCommand({}), { abortSignal: signal }) };
}

type TechnicalInput = Parameters<typeof readFirstOpenPrivateTechnical>[0];

/** Follow the buyer's DNS, Host and TLS identity for the two health checks. */
export async function readFirstOpenBuyerTechnical({ path, hostname, albDnsName, signal, now }: TechnicalInput, {
  lookup, getResponse = get, environment,
}: { lookup?: FirstOpenAddressLookup; getResponse?: typeof get; environment?: import("./first-open-environment.ts").FirstOpenEnvironmentScope } = {}):
  ReturnType<typeof readFirstOpenPrivateTechnical> {
  if (path !== "/health" && path !== "/ready") throw Error("ECS_FIRST_OPEN_INSPECTOR_HTTP_SCOPE");
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(7_000)]);
  bounded.throwIfAborted();
  const address = await resolveFirstOpenSharedAlbV4(hostname, albDnsName, lookup, environment);
  bounded.throwIfAborted();
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error("ECS_FIRST_OPEN_INSPECTOR_HTTP_UNVERIFIED"));
    const request = getResponse({ hostname: address, port: 443, servername: hostname, headers: { host: hostname }, path,
      checkServerIdentity: (_host, cert) => checkServerIdentity(hostname, cert), family: 4, agent: false,
      rejectUnauthorized: true, minVersion: "TLSv1.2", signal: bounded }, response => {
      const socket = response.socket as TLSSocket;
      const matched = response.statusCode === 200 && socket.authorized === true && socket.remoteAddress === address;
      response.destroy();
      if (!matched) return fail();
      resolve({ status: 200, tlsVerified: true, checkedAt: now() });
    });
    request.once("error", fail);
  });
}

export function readFirstOpenPrivateTechnical(input: {
  path: "/health" | "/ready"; hostname: string; albDnsName: string; signal: AbortSignal; now: () => number;
}): Promise<{ status: number; tlsVerified: boolean; checkedAt: number }> {
  const { path, hostname, albDnsName, signal, now } = input;
  if ((path !== "/health" && path !== "/ready") || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sandbox\.techlong\.cloud$/.test(hostname) ||
    !/^internal-[a-z0-9-]{2,128}\.ca-central-1\.elb\.amazonaws\.com$/.test(albDnsName)) {
    throw Error("ECS_FIRST_OPEN_INSPECTOR_HTTP_SCOPE");
  }
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    // The connection goes to the explicitly pinned internal ALB. Preserve the
    // tenant's DNS name for certificate validation and the Host route.
    const request = get({ hostname: albDnsName, servername: hostname, host: albDnsName, port: 443, path, family: 4,
      headers: { host: hostname }, agent: false, lookup: firstOpenPrivateLookup(albDnsName), rejectUnauthorized: true,
      minVersion: "TLSv1.2", signal: AbortSignal.any([signal, AbortSignal.timeout(7_000)]) }, response => {
      const status = response.statusCode;
      const remoteAddress = response.socket.remoteAddress;
      response.destroy();
      if (status !== 200 || !remoteAddress || !isFirstOpenPrivateV4(remoteAddress)) {
        reject(Error("ECS_FIRST_OPEN_INSPECTOR_HTTP_UNVERIFIED")); return;
      }
      resolve({ status, tlsVerified: true, checkedAt: now() });
    });
    request.on("error", () => reject(Error("ECS_FIRST_OPEN_INSPECTOR_HTTP_UNVERIFIED")));
  });
}
