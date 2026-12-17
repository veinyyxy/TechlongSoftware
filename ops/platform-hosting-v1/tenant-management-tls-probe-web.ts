import type { StackEvent } from "@aws-sdk/client-cloudformation";
import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { deriveTenantRuntimeSecretName } from "../../lib/deployments/execution/tenant-database.ts";
import { firstOpenTenantStackName, isFirstOpenTenantHostname, readFirstOpenEnvironment } from "./first-open-environment.ts";
import { FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "./first-open-https-scope.ts";
import { createFirstOpenInspectorSdk } from "./first-open-inspector-sdk.ts";
import { readFirstOpenInstallation } from "./first-open-installation.ts";
import { assumeFirstOpenOrderSession } from "./first-open-order-session.ts";
import { createFirstOpenPrivateSecretReader, readFirstOpenDirectControlTokenProvider } from "./first-open-rds-control.ts";
import { FIRST_OPEN_RESOURCE_BINDING_ENV, FIRST_OPEN_RESOURCE_BINDING_SHA_ENV, readFirstOpenRdsResourceBinding } from "./first-open-resources-binding.ts";
import { attestFirstOpenWebChildHost, isFirstOpenRuntimeSession, readFirstOpenWebChildBinding } from "./first-open-task-identity.ts";
import { createFirstOpenTaskRds } from "./first-open-task-rds.mjs";
import { readBoundRdsCa } from "./rds-ca.mjs";
import { tenantTlsProofDigest } from "./tenant-management-tls-probe-client.ts";
import type { TenantTlsProbe } from "./tenant-management-tls-probe-http.ts";
import { verifyTenantManagementEndpoint } from "./tenant-management-tls-probe.ts";

const readScope = `SELECT b.resource_binding AS "binding", b.resource_binding_sha256 AS "digest",
  a.workspace_id AS "workspaceId", a.product_id AS "productId", d.id AS "deploymentId",
  a.slug || '.' || e.base_domain AS "hostname", d.outputs::jsonb->>'stackId' AS "stackId",
  d.configuration_hash AS "configurationHash"
FROM public.first_open_executions x
JOIN public.deployment_first_open_resource_bindings b ON b.execution_id=x.id
JOIN public.app_instances a ON a.id=x.instance_id
JOIN public.app_instance_deployments d ON d.id=x.deployment_id AND d.app_instance_id=a.id
JOIN public.deployment_jobs j ON j.id=x.job_id AND j.deployment_id=d.id
JOIN public.workspaces w ON w.id=a.workspace_id
JOIN public.deployment_environments e ON e.id=d.environment_id AND e.id=b.environment_id
JOIN deployment_release.instance_state s ON s.instance_id=a.id AND s.current_release_id=x.release_id
WHERE x.id=$1 AND a.id=$2 AND e.id=$3 AND e.policy::jsonb->'firstOpenEnvironment'=$4::jsonb
  AND e.status='active' AND e.apply_enabled=0 AND d.cell_key=e.cell_key
  AND a.status='active' AND w.status='active' AND d.status='ready' AND j.status='succeeded'
  AND x.binding_version='lifecycle/v1' AND x.environment_id=e.id AND x.environment_binding_sha256=$6
  AND x.superseded_at IS NULL AND x.dispatch_kind='web_child' AND x.dispatch_outcome='acknowledged'
  AND s.component='tenant_api' AND s.active_request_id IS NULL AND s.binding->>'stackId'=d.outputs::jsonb->>'stackId'
  AND d.artifact_ref=$5 AND x.artifact_ref=d.artifact_ref
  AND NOT EXISTS (SELECT FROM public.deployment_jobs q JOIN public.app_instance_deployments other ON other.id=q.deployment_id
    WHERE other.app_instance_id=a.id AND q.status IN ('pending','running','retry_wait'))`;

type ScopeRow = {
  binding: unknown; digest: string; workspaceId: string; productId: string; deploymentId: string;
  hostname: string; stackId: string; configurationHash: string;
};
const unavailable = () => { throw Error("TENANT_MANAGEMENT_TLS_AWS_MANAGEMENT_UNCONFIRMED"); };

export function confirmTenantTlsOperation(events: StackEvent[] | undefined, stackId: string, stackName: string,
  approvedSha256: string, direction: "activate" | "rollback") {
  // CloudFormation lists events newest first. Never search backward for an earlier matching token.
  const event = events?.find(item => item.ResourceType === "AWS::CloudFormation::Stack" &&
    item.StackId === stackId && item.PhysicalResourceId === stackId && item.LogicalResourceId === stackName);
  if (event?.ResourceStatus !== "UPDATE_COMPLETE" || event.ClientRequestToken !== `tls-${approvedSha256}-${direction}` ||
      typeof event.EventId !== "string" || !event.EventId) return unavailable();
  return event.EventId;
}

/** Only the Web's existing deployment identity can convert this admin request into a VPC read. */
export function createTenantTlsWebProbe(env: Readonly<Record<string, string | undefined>>, {
  openDb = createFirstOpenTaskRds, attestHost = attestFirstOpenWebChildHost, assumeSession = assumeFirstOpenOrderSession,
  openCloud = createFirstOpenInspectorSdk, openSecrets = createFirstOpenPrivateSecretReader, request: httpsRequest, now = Date.now,
}: {
  openDb?: typeof createFirstOpenTaskRds; attestHost?: typeof attestFirstOpenWebChildHost;
  assumeSession?: typeof assumeFirstOpenOrderSession; openCloud?: typeof createFirstOpenInspectorSdk;
  openSecrets?: typeof createFirstOpenPrivateSecretReader;
  request?: Parameters<typeof verifyTenantManagementEndpoint>[1]["request"]; now?: () => number;
} = {}): TenantTlsProbe | undefined {
  if (env.TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED !== "true") return undefined;
  const environment = readFirstOpenEnvironment(env);
  const installation = readFirstOpenInstallation(env, environment);
  const webBinding = readFirstOpenWebChildBinding(env);
  return async (instanceId, request, signal) => {
    const { executionId, direction, approvedSha256, versionId, fingerprint } = request;
    const environmentJson = canonicalJson(environment), environmentSha256 = await sha256Hex(environmentJson);
    const pools = openDb({ ...env, TECHLONG_SAAS_CONTROL_RDS_URL: env.TECHLONG_FIRST_OPEN_CONTROL_WRITE_RDS_URL },
      webBinding, { readCa: () => readBoundRdsCa(env, environment.region) });
    try {
      const readActive = async () => {
        signal.throwIfAborted();
        const { results } = await pools.readDb.prepare(readScope).bind(executionId, instanceId, environment.environmentId,
          environmentJson, environment.tenantImage, environmentSha256).all<ScopeRow>();
        signal.throwIfAborted();
        if (results.length !== 1) return unavailable();
        return results[0];
      };
      const row = await readActive();
      const stored = readFirstOpenRdsResourceBinding({ [FIRST_OPEN_RESOURCE_BINDING_ENV]: canonicalJson(row.binding),
        [FIRST_OPEN_RESOURCE_BINDING_SHA_ENV]: row.digest }, environment);
      const stackName = firstOpenTenantStackName(environment, instanceId);
      const f = stored?.management.fence;
      if (stored?.version !== "techlong/ecs-first-open-resources/v3" || !f ||
          stored.selection.instanceId !== instanceId || stored.selection.workspaceId !== row.workspaceId ||
          stored.selection.hostname !== row.hostname || !isFirstOpenTenantHostname(row.hostname, environment.tenantDomain) ||
          stored.scope.environmentId !== environment.environmentId || stored.scope.deploymentId !== row.deploymentId ||
          stored.scope.configurationHash !== row.configurationHash || stored.scope.artifactRef !== environment.tenantImage ||
          stored.inspector.stackName !== stackName || f.ownerDeploymentId !== row.deploymentId ||
          f.resourceFence.identity.productId !== row.productId || canonicalJson(stored.inspector.ingress) !== canonicalJson(environment.ingress) ||
          canonicalJson(stored.cell.publicSubnetIds) !== canonicalJson(installation.cell.publicSubnetIds) ||
          canonicalJson(stored.control.credentials) !== canonicalJson(installation.control.credentials)) return unavailable();
      const stackPrefix = `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/${stackName}/`;
      const secretPrefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:${deriveTenantRuntimeSecretName(f.resourceFence)}-`;
      if (!row.stackId.startsWith(stackPrefix) ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.stackId.slice(stackPrefix.length)) ||
          !stored.applicationSecret.arn.startsWith(secretPrefix) || !/^[A-Za-z0-9]{6}$/.test(stored.applicationSecret.arn.slice(secretPrefix.length))) return unavailable();
      const bound = { instanceId, workspaceId: row.workspaceId, deploymentId: row.deploymentId,
        environmentId: environment.environmentId, stackSha256: await sha256Hex(row.stackId) };
      // An expired source may have no live task. Only the final phase checks the VPC endpoint.
      if (request.phase === "source") return { ...bound, taskCount: 0, taskSha256: await tenantTlsProofDigest([]) };
      const applicationSecret = { arn: stored.applicationSecret.arn, versionId };
      const { ingress } = environment;
      const cluster = ingress.clusterArn.split("/").at(-1);
      const partition = `arn:aws:ecs:${environment.region}:${environment.account}:`;
      const serviceArn = `${partition}service/${cluster}/${stackName.slice(environment.tenantStackPrefix.length)}-ecs-service`;
      const signer = installation.control.credentials;
      const policy = JSON.stringify({ Version: "2012-10-17", Statement: [
        { Effect: "Allow", Action: ["cloudformation:DescribeStacks", "cloudformation:DescribeStackEvents",
          "cloudformation:ListStackResources"], Resource: row.stackId },
        // The underlying role already restricts the service, task tags and cluster on this order's session.
        { Effect: "Allow", Action: ["ecs:DescribeServices", "ecs:DescribeTasks", "ecs:ListTasks",
          "ecs:DescribeTaskDefinition", "ec2:DescribeNetworkInterfaces"], Resource: "*",
          Condition: { StringEquals: { "aws:RequestedRegion": environment.region } } },
        ...[signer, applicationSecret].map(pin => ({ Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: pin.arn,
          Condition: { StringEquals: { "secretsmanager:VersionId": pin.versionId } } })),
      ] });
      if (policy.length > 2048) return unavailable();
      const host = await attestHost({ env, binding: webBinding, signal });
      const identity = await assumeSession({ environment, identity: host, fence: f,
        executionId, writeBefore: now() + 901_000, signal }, { policy, now });
      const cloud = openCloud(identity.credentials, FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT, "official", environment.region);
      const caller = await cloud.caller(signal);
      if (caller.Account !== environment.account || !isFirstOpenRuntimeSession(caller.Arn, environment.webRoleArn, 64, environment) ||
          !caller.Arn?.endsWith("/" + executionId)) return unavailable();
      const readOperation = async () => {
        const { StackEvents } = await cloud.read("cloudformation", "describe-stack-events", { StackName: row.stackId }, signal) as { StackEvents?: StackEvent[] };
        return confirmTenantTlsOperation(StackEvents, row.stackId, stackName, approvedSha256, direction);
      };
      const eventId = await readOperation();
      const readSecret = openSecrets(identity, "official", environment.region);
      const reply = await readSecret(new GetSecretValueCommand({ SecretId: applicationSecret.arn, VersionId: versionId }), signal);
      if (reply.ARN !== applicationSecret.arn || reply.VersionId !== versionId || reply.SecretBinary !== undefined ||
          typeof reply.SecretString !== "string" || Buffer.byteLength(reply.SecretString) > 65_536 ||
          direction === "activate" && (!reply.VersionStages?.includes("techlong-tls-" + versionId) ||
            reply.VersionStages.includes("AWSCURRENT"))) return unavailable();
      const certificatePem: unknown = JSON.parse(reply.SecretString).management_tls_certificate;
      if (typeof certificatePem !== "string") return unavailable();
      const tokenProvider = await readFirstOpenDirectControlTokenProvider({ identity, environment, pin: signer, executionId, signal, readSecret, now });
      const taskArns = await verifyTenantManagementEndpoint({ target: {
        account: environment.account, region: environment.region, vpcId: ingress.vpcId, clusterArn: ingress.clusterArn,
        subnetIds: installation.cell.publicSubnetIds, securityGroupId: ingress.tenantSecurityGroupId,
        stackName, stackId: row.stackId, instanceId, workspaceId: row.workspaceId, productId: row.productId,
        cellKey: environment.cellKey, ownerDeploymentId: row.deploymentId, operationMarker: f.marker, operationHash: f.operationHash,
        executionId, hostname: row.hostname, image: environment.tenantImage, applicationSecret,
        executionRoleArn: stored.tenantExecution?.roleArn ?? environment.tenantExecutionRoleArn,
      }, tenantDomain: environment.tenantDomain, serviceArn, fence: f, certificatePem, certificateFingerprintSha256: fingerprint,
      expectedConfigurationHash: row.configurationHash, tokenProvider, signal }, { read: cloud.read, request: httpsRequest, now });
      if (await readOperation() !== eventId || canonicalJson(await readActive()) !== canonicalJson(row)) return unavailable();
      return { ...bound, taskCount: taskArns.length, taskSha256: await tenantTlsProofDigest(taskArns) };
    } finally {
      await pools.close();
    }
  };
}
