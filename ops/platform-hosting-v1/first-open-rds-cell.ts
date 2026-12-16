import type { DeploymentExecutionBinding, SharedCellSecurityPreflightPort } from "../../lib/deployments/execution/contracts.ts";
import { FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT, FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT, FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT,
  FIRST_OPEN_SHARED_ALB_ARN_OUTPUT, FIRST_OPEN_SHARED_ALB_DNS_OUTPUT, FIRST_OPEN_SHARED_ALB_SECURITY_GROUP_OUTPUT, FIRST_OPEN_SHARED_ALB_ZONE_OUTPUT,
  FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT, FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT, FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT,
  FIRST_OPEN_SHARED_WEB_TARGET_GROUP_OUTPUT, FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT, isFirstOpenPublicSubnetIds,
  FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT, FIRST_OPEN_SHARED_WEB_SECURITY_GROUP_OUTPUT, isFirstOpenDirectIngress,
  isFirstOpenRdsIngress, isFirstOpenRdsPrivateSubnetIds, isFirstOpenSharedIngress, type FirstOpenSharedIngress } from "../../lib/deployments/execution/first-open-tenant-network.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import { portableTenantListenerPriority } from "../../lib/deployments/execution/first-open-listener-priority.ts";
import { FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT, FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT } from "../../lib/deployments/execution/first-open-shared-media.mjs";
import type { SingleDeploymentClaimScope } from "../../lib/deployments/execution/single-deployment-scope.ts";
import type { SupervisedCleanupReadinessPort } from "../../lib/deployments/execution/single-tenant-workload-strategy.ts";
import { assertFirstOpenSharedListenerRoster } from "../../lib/deployments/releases/sampling.ts";
import { createFirstOpenInspectorSdk } from "./first-open-inspector-sdk.ts";
import type { FirstOpenRdsInspectorMaterial } from "./first-open-rds-inspector.ts";
import { FIRST_OPEN_TASK_ACCOUNT, FIRST_OPEN_TASK_REGION } from "./first-open-task-identity.ts";
import type { FirstOpenEnvironmentScope } from "./first-open-environment.ts";

type Reader = ReturnType<typeof createFirstOpenInspectorSdk>["read"];
type Tenant = Pick<FirstOpenRdsInspectorMaterial["tenant"], "dbInstanceIdentifier" | "host" | "dbiResourceId" | "database">;
export type FirstOpenCellBinding = {
  templateSha256: string;
  parametersSha256: string;
  privateSubnetIds?: readonly string[];
  publicSubnetIds?: readonly string[];
  trustStoreArn?: string;
  cleanup: { scopeSha256: string; reviewSha256: string; permissionsEvidenceSha256: string; observedAt: number;
    validUntil: number; expiresAt: number; responsibleCallerArn: string; mode?: "failed-only/v1" };
};
const sha = /^[a-f0-9]{64}$/;
const archivedCleanupCaller = `arn:aws:iam::${FIRST_OPEN_TASK_ACCOUNT}:user/techlong-sandbox-dev` as const;
const healthyStacks = ["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"];
const trustedRole = `arn:aws:iam::${FIRST_OPEN_TASK_ACCOUNT}:role/TechlongSandboxProvisionerRole`;
const executionRole = `arn:aws:iam::${FIRST_OPEN_TASK_ACCOUNT}:role/TechlongSandboxCloudFormationExecutionRole`;
const splitSubnetIds = (value: string) => value.split(",").map(id => id.trim());

export const sharedCellOutputParameters = { ClusterName: "ClusterName", HttpsListenerArn: "HttpsListenerArn",
  ControlListenerArn: "ControlListenerArn", VpcId: "VpcId", TaskSecurityGroupId: "TaskSecurityGroupId",
  SubnetIds: FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT } as const;
export const directCellOutputParameters = { ClusterName: "ClusterName", HttpsListenerArn: "HttpsListenerArn",
  VpcId: "VpcId", TaskSecurityGroupId: "TaskSecurityGroupId", SubnetIds: FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT } as const;

type ObservedStack = { StackId?: string; StackStatus?: string; Outputs?: { OutputKey?: string; OutputValue?: string }[] };
type ObserveStacks = { Stacks?: ObservedStack[]; NextToken?: string };
type SharedMediaOutputs = { bucket: string; publicBaseUrl: string };
type GroupRule = { IpProtocol?: string; FromPort?: number; ToPort?: number;
  UserIdGroupPairs?: { GroupId?: string; UserId?: string; VpcPeeringConnectionId?: string }[];
  IpRanges?: unknown[]; Ipv6Ranges?: unknown[]; PrefixListIds?: unknown[] };
type Group = { GroupId?: string; OwnerId?: string; VpcId?: string; IpPermissions?: GroupRule[]; IpPermissionsEgress?: GroupRule[] };

export function assertPrivateControlSecurityGroups(groups: Group[], input: {
  account: string; vpcId: string; albSecurityGroupId: string; webSecurityGroupId: string; tenantSecurityGroupId: string;
}) {
  const [alb, web, tenant] = [input.albSecurityGroupId, input.webSecurityGroupId, input.tenantSecurityGroupId]
    .map(id => groups.filter(group => group.GroupId === id && group.OwnerId === input.account && group.VpcId === input.vpcId));
  const at = (rows: GroupRule[] | undefined, port: number) => rows?.filter(row => row.IpProtocol === "-1" ||
    (["tcp", "6"].includes(row.IpProtocol ?? "") && row.FromPort! <= port && row.ToPort! >= port));
  const onlyGroup = (rows: GroupRule[] | undefined, port: number, groupId: string) => {
    const rule = rows?.[0], pair = rule?.UserIdGroupPairs?.[0];
    return rows?.length === 1 && rule?.FromPort === port && rule.ToPort === port && rule.UserIdGroupPairs?.length === 1 &&
      !rule.IpRanges?.length && !rule.Ipv6Ranges?.length && !rule.PrefixListIds?.length && pair?.GroupId === groupId &&
      (!pair.UserId || pair.UserId === input.account) && !pair.VpcPeeringConnectionId;
  };
  if (groups.length !== 3 || [alb, web, tenant].some(rows => rows.length !== 1) ||
    at(alb[0].IpPermissions, 8443)?.length !== 0 || at(alb[0].IpPermissions, 9443)?.length !== 0 ||
    !onlyGroup(at(tenant[0].IpPermissions, 3000), 3000, input.albSecurityGroupId) ||
    !onlyGroup(at(tenant[0].IpPermissions, 9443), 9443, input.webSecurityGroupId) ||
    !onlyGroup(at(web[0].IpPermissionsEgress, 9443), 9443, input.tenantSecurityGroupId)) {
    throw Error("ECS_FIRST_OPEN_PRIVATE_CONTROL_SECURITY_GROUPS");
  }
}

export function assertFirstOpenSharedStackOutputs(observed: ObserveStacks, stackId: string, which: "platform" | "cell",
  ingress: FirstOpenSharedIngress, publicSubnetIds: readonly string[], tenant: Tenant, media?: SharedMediaOutputs, environment?: FirstOpenEnvironmentScope) {
  const { account = FIRST_OPEN_TASK_ACCOUNT, region = FIRST_OPEN_TASK_REGION } = environment ?? {};
  const stack = observed.Stacks?.[0];
  if (observed.NextToken || observed.Stacks?.length !== 1 || stack?.StackId !== stackId || !healthyStacks.includes(stack.StackStatus ?? "")) {
    throw Error("ECS_FIRST_OPEN_SHARED_STACK_UNVERIFIED");
  }
  const pinned = {
    [FIRST_OPEN_SHARED_ALB_ARN_OUTPUT]: ingress.albArn, [FIRST_OPEN_SHARED_ALB_DNS_OUTPUT]: ingress.dnsName,
    [FIRST_OPEN_SHARED_ALB_ZONE_OUTPUT]: ingress.canonicalHostedZoneId, [FIRST_OPEN_SHARED_ALB_SECURITY_GROUP_OUTPUT]: ingress.albSecurityGroupId,
    [FIRST_OPEN_SHARED_HTTPS_LISTENER_OUTPUT]: ingress.httpsListenerArn,
    ...(isFirstOpenDirectIngress(ingress) ? { [FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT]: String(ingress.controlPort),
      [FIRST_OPEN_SHARED_WEB_SECURITY_GROUP_OUTPUT]: ingress.webSecurityGroupId } :
      { [FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT]: ingress.controlListenerArn }),
    [FIRST_OPEN_TENANT_PUBLIC_SUBNET_OUTPUT]: publicSubnetIds.join(","),
    ...(which === "platform" ? {
      FirstOpenSharedVpcId: ingress.vpcId, [FIRST_OPEN_SHARED_TENANT_SECURITY_GROUP_OUTPUT]: ingress.tenantSecurityGroupId,
      [FIRST_OPEN_SHARED_WEB_TARGET_GROUP_OUTPUT]: ingress.webTargetGroupArn,
      FirstOpenPostgresInstanceIdentifier: tenant.dbInstanceIdentifier, FirstOpenPostgresHost: tenant.host,
      FirstOpenPostgresResourceId: tenant.dbiResourceId, FirstOpenPostgresPort: "5432", FirstOpenPostgresControlDatabase: "techlong_control",
      ...(!environment && { FirstOpenPostgresTenantDatabase: tenant.database }),
      ...(media && { [FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT]: media.bucket, [FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT]: media.publicBaseUrl }),
    } : { VpcId: ingress.vpcId, HttpsListenerArn: ingress.httpsListenerArn,
      ...(isFirstOpenDirectIngress(ingress) ? { ControlPort: String(ingress.controlPort), PlatformWebSecurityGroupId: ingress.webSecurityGroupId } :
        { ControlListenerArn: ingress.controlListenerArn }),
      TaskSecurityGroupId: ingress.tenantSecurityGroupId }),
  };
  const output = (name: string) => stack.Outputs?.filter(row => row.OutputKey === name).map(row => row.OutputValue) ?? [];
  if (isFirstOpenDirectIngress(ingress) && [FIRST_OPEN_SHARED_CONTROL_LISTENER_OUTPUT, "ControlListenerArn"].some(key => output(key).length)) {
    throw Error("ECS_FIRST_OPEN_SHARED_LEGACY_CONTROL_PRESENT");
  }
  for (const [name, value] of Object.entries(pinned)) {
    const entries = output(name);
    if (entries.length !== 1 || entries[0] !== value) throw Error("ECS_FIRST_OPEN_SHARED_STACK_OUTPUT_UNVERIFIED");
  }
  if (which === "cell") {
    const cluster = output("ClusterName");
    if (cluster.length !== 1 || ![cluster[0], `arn:aws:ecs:${region}:${account}:cluster/${cluster[0]}`].includes(ingress.clusterArn)) {
      throw Error("ECS_FIRST_OPEN_SHARED_STACK_OUTPUT_UNVERIFIED");
    }
  }
}

export async function bindFirstOpenRdsCell(input: {
  pin: FirstOpenCellBinding; scope: SingleDeploymentClaimScope; cellStackId: string; ingress: FirstOpenRdsInspectorMaterial["ingress"];
  platformStackId?: string; tenant: Tenant; cellOutputParameters: Record<string, string>; writeBefore: number; now: () => number; read: Reader;
  media?: SharedMediaOutputs; environment?: FirstOpenEnvironmentScope; tenantHostname?: string;
  observeCleanupPermissions?: (signal: AbortSignal) => Promise<{ observedAt: number; permissionsEvidenceSha256: string }>;
}) {
  const { pin, scope, cellStackId, platformStackId, ingress, tenant, cellOutputParameters, writeBefore, now, read, media, environment } = input;
  const { account = FIRST_OPEN_TASK_ACCOUNT, region = FIRST_OPEN_TASK_REGION, cleanupCallerArn = archivedCleanupCaller,
    provisionerRoleArn = trustedRole, cloudFormationRoleArn = executionRole } = environment ?? {};
  const { cleanup } = pin;
  const shared = isFirstOpenSharedIngress(ingress) ? ingress : undefined;
  const direct = isFirstOpenDirectIngress(ingress);
  const expectedOutputs = direct ? directCellOutputParameters : sharedCellOutputParameters;
  const legacy = isFirstOpenRdsIngress(ingress) ? ingress : undefined;
  const check = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (now() >= writeBefore || now() < cleanup.observedAt || now() >= cleanup.validUntil || cleanup.expiresAt <= now() + 5 * 60_000) {
      throw Error("ECS_FIRST_OPEN_CELL_EVIDENCE_WINDOW");
    }
  };
  if ((!shared && !legacy) || environment && (!direct || scope.environmentId !== environment.environmentId ||
    canonicalJson(ingress) !== canonicalJson(environment.ingress) || tenant.dbInstanceIdentifier !== environment.rds.identifier ||
    tenant.dbiResourceId !== environment.rds.resourceId || tenant.host !== environment.rds.host) ||
    (shared ? !isFirstOpenPublicSubnetIds(pin.publicSubnetIds) || pin.privateSubnetIds !== undefined ||
    typeof platformStackId !== "string" || !(environment ? platformStackId === environment.platformStackId :
      /^arn:aws:cloudformation:ca-central-1:402010193138:stack\/techlong-sandbox-platform-hosting-v1\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(platformStackId)) ||
    Object.keys(cellOutputParameters).length !== Object.keys(expectedOutputs).length ||
    Object.entries(expectedOutputs).some(([key, value]) => cellOutputParameters[key] !== value) :
    !isFirstOpenRdsPrivateSubnetIds(pin.privateSubnetIds) || pin.publicSubnetIds !== undefined ||
    cellOutputParameters.SubnetIds !== FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT) ||
    ![pin.templateSha256, pin.parametersSha256, cleanup.reviewSha256, cleanup.permissionsEvidenceSha256].every(v => sha.test(v)) ||
    cleanup.scopeSha256 !== await sha256Hex(scope) || cleanup.responsibleCallerArn !== cleanupCallerArn ||
    ![cleanup.observedAt, cleanup.validUntil, cleanup.expiresAt].every(Number.isSafeInteger) || cleanup.observedAt > now() ||
    cleanup.validUntil < writeBefore || cleanup.validUntil > cleanup.observedAt + 5 * 60 * 60_000 || cleanup.expiresAt <= writeBefore + 5 * 60_000 ||
    !(environment ? cellStackId === environment.cellStackId :
      /^arn:aws:cloudformation:ca-central-1:402010193138:stack\/techlong-sandbox-cell-sandbox-1\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(cellStackId)) ||
    (direct ? pin.trustStoreArn !== undefined :
      !/^arn:aws:elasticloadbalancing:ca-central-1:402010193138:truststore\/[A-Za-z0-9-]+\/[a-f0-9]{16}$/.test(pin.trustStoreArn ?? ""))) {
    throw Error("ECS_FIRST_OPEN_CELL_EVIDENCE_SCOPE");
  }
  const privateSubnetIds = [...(pin.privateSubnetIds ?? [])];
  const publicSubnetIds = [...(pin.publicSubnetIds ?? [])];
  const privateSubnetCsv = privateSubnetIds.join(",");
  const publicHttpsArn = shared?.httpsListenerArn ?? legacy!.public.httpsListenerArn;

  const checkBinding = async (binding: DeploymentExecutionBinding | null) => {
    if (binding?.status !== "active" || binding.environmentId !== scope.environmentId || binding.workerRoleArn !== provisionerRoleArn ||
      binding.cloudFormationRoleArn !== cloudFormationRoleArn || await sha256Hex(binding.tenantStackParameters) !== pin.parametersSha256) {
      throw Error("ECS_FIRST_OPEN_CELL_BINDING_CHANGED");
    }
    const p = binding.tenantStackParameters;
    const legacySubnetIds = typeof p.SubnetIds === "string" ? splitSubnetIds(p.SubnetIds) : [];
    if (p.VpcId !== ingress.vpcId || p.HttpsListenerArn !== publicHttpsArn ||
      environment && (p.TaskExecutionRoleArn !== environment.tenantExecutionRoleArn || p.ClusterName !== environment.cellKey) ||
      ![p.ClusterName, `arn:aws:ecs:${region}:${account}:cluster/${p.ClusterName}`].includes(ingress.clusterArn) ||
      (shared ? (direct ? Object.hasOwn(p, "ControlListenerArn") : p.ControlListenerArn !== shared.controlListenerArn) ||
        p.TaskSecurityGroupId !== shared.tenantSecurityGroupId ||
        legacySubnetIds.join(",") !== publicSubnetIds.join(",") :
        legacySubnetIds.length < 2 || legacySubnetIds.length > 6 || new Set(legacySubnetIds).size !== legacySubnetIds.length ||
        legacySubnetIds.some(id => !/^subnet-[a-f0-9]{8,17}$/.test(id) || privateSubnetIds.includes(id)))) {
      throw Error("ECS_FIRST_OPEN_CELL_BINDING_CHANGED");
    }
  };
  async function observeStack(parameters: DeploymentExecutionBinding["tenantStackParameters"], signal: AbortSignal) {
    check(signal);
    const result = await read("cloudformation", "describe-stacks", { StackName: cellStackId }, signal) as ObserveStacks;
    const stack = result.Stacks?.[0];
    if (result.NextToken || result.Stacks?.length !== 1 || stack?.StackId !== cellStackId || !healthyStacks.includes(stack.StackStatus ?? "")) {
      throw Error("ECS_FIRST_OPEN_CELL_STACK_UNVERIFIED");
    }
    const outputs = stack.Outputs ?? [];
    const out = (name: string) => outputs.filter(x => x.OutputKey === name).map(x => x.OutputValue);
    if (shared) {
      assertFirstOpenSharedStackOutputs(result, cellStackId, "cell", shared, publicSubnetIds, tenant, undefined, environment);
      const platform = await read("cloudformation", "describe-stacks", { StackName: platformStackId }, signal) as ObserveStacks;
      assertFirstOpenSharedStackOutputs(platform, platformStackId!, "platform", shared, publicSubnetIds, tenant, media, environment);
    } else {
      const pinnedOutputs: Record<string, string> = { VpcId: ingress.vpcId, HttpsListenerArn: publicHttpsArn,
        [FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT]: legacy!.httpsListenerArn, [FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT]: legacy!.controlListenerArn };
      for (const [name, value] of Object.entries(pinnedOutputs)) {
        const observed = out(name);
        if (observed.length !== 1 || observed[0] !== value) throw Error("ECS_FIRST_OPEN_CELL_OUTPUT_UNVERIFIED");
      }
      const cluster = out("ClusterName");
      if (cluster.length !== 1 || ![cluster[0], `arn:aws:ecs:${region}:${account}:cluster/${cluster[0]}`].includes(ingress.clusterArn)) {
        throw Error("ECS_FIRST_OPEN_CELL_OUTPUT_UNVERIFIED");
      }
      const legacySubnets = out("SubnetIds");
      const privateSubnets = out(FIRST_OPEN_TENANT_PRIVATE_SUBNET_OUTPUT);
      if (legacySubnets.length !== 1 || typeof legacySubnets[0] !== "string" || typeof parameters.SubnetIds !== "string" ||
        splitSubnetIds(legacySubnets[0]).sort().join(",") !== splitSubnetIds(parameters.SubnetIds).sort().join(",") ||
        privateSubnets.length !== 1 || privateSubnets[0] !== privateSubnetCsv) {
        throw Error("ECS_FIRST_OPEN_CELL_OUTPUT_UNVERIFIED");
      }
      for (const [name, output] of Object.entries(cellOutputParameters)) {
        if (name === "SubnetIds") continue;
        const values = out(output), expected = pinnedOutputs[output] ?? parameters[name];
        if (values.length !== 1 || !values[0] || !expected || values[0] !== expected) {
          throw Error("ECS_FIRST_OPEN_CELL_OUTPUT_UNVERIFIED");
        }
      }
    }
    const { TemplateBody } = await read("cloudformation", "get-template", { StackName: cellStackId, TemplateStage: "Original" }, signal) as { TemplateBody?: unknown };
    const document = typeof TemplateBody === "string" ? JSON.parse(TemplateBody) : TemplateBody;
    if (!document || typeof document !== "object" || await sha256Hex(document) !== pin.templateSha256) throw Error("ECS_FIRST_OPEN_CELL_ORIGINAL_CHANGED");
    check(signal);
  }
  async function observeSecurity(binding: DeploymentExecutionBinding, signal: AbortSignal) {
    await observeStack(binding.tenantStackParameters, signal);
    const [alb, listeners, db] = await Promise.all([
      read("elbv2", "describe-load-balancers", { LoadBalancerArns: shared ? [shared.albArn] : [legacy!.public.albArn, ingress.albArn] }, signal),
      read("elbv2", "describe-listeners", direct ? { LoadBalancerArn: ingress.albArn } :
        { ListenerArns: shared ? [shared.httpsListenerArn, shared.controlListenerArn] :
          [publicHttpsArn, ingress.httpsListenerArn, ingress.controlListenerArn] }, signal),
      read("rds", "describe-db-instances", { DBInstanceIdentifier: tenant.dbInstanceIdentifier }, signal),
    ]) as [{ LoadBalancers?: { LoadBalancerArn?: string; Scheme?: string; DNSName?: string; VpcId?: string; Type?: string;
      CanonicalHostedZoneId?: string; State?: { Code?: string }; SecurityGroups?: string[];
      AvailabilityZones?: { ZoneName?: string; SubnetId?: string }[] }[]; NextMarker?: string },
      { Listeners?: { ListenerArn?: string; LoadBalancerArn?: string; Port?: number; Protocol?: string;
        DefaultActions?: { Type?: string; FixedResponseConfig?: { StatusCode?: string } }[];
        MutualAuthentication?: { Mode?: string; TrustStoreArn?: string; TrustStoreAssociationStatus?: string; IgnoreClientCertificateExpiry?: boolean } }[]; NextMarker?: string },
      { Marker?: string; DBInstances?: { DBInstanceArn?: string; DbiResourceId?: string; Engine?: string; EngineVersion?: string;
        DBInstanceStatus?: string; PubliclyAccessible?: boolean; StorageEncrypted?: boolean; DeletionProtection?: boolean;
        Endpoint?: { Address?: string; Port?: number }; DBSubnetGroup?: { VpcId?: string } }[] }];
    const loadBalancer = alb.LoadBalancers?.find(lb => lb.LoadBalancerArn === ingress.albArn);
    const publicAlb = alb.LoadBalancers?.find(lb => lb.LoadBalancerArn === (shared?.albArn ?? legacy!.public.albArn));
    const publicHttps = listeners.Listeners?.find(l => l.ListenerArn === publicHttpsArn);
    const https = listeners.Listeners?.find(l => l.ListenerArn === ingress.httpsListenerArn);
    const control = listeners.Listeners?.find(l => l.ListenerArn === ingress.controlListenerArn);
    const database = db.DBInstances?.[0];
    if (alb.NextMarker || alb.LoadBalancers?.length !== (shared ? 1 : 2) || loadBalancer?.Scheme !== (shared ? "internet-facing" : "internal") ||
      loadBalancer.DNSName !== ingress.dnsName || publicAlb?.Scheme !== "internet-facing" || publicAlb.DNSName !== (shared?.dnsName ?? legacy!.public.dnsName) ||
      publicAlb.CanonicalHostedZoneId !== (shared?.canonicalHostedZoneId ?? legacy!.public.canonicalHostedZoneId) ||
      ![publicAlb, loadBalancer].every(lb => lb.VpcId === ingress.vpcId && lb.Type === "application" && lb.State?.Code === "active") ||
      listeners.NextMarker || listeners.Listeners?.length !== (direct ? 1 : shared ? 2 : 3) || publicHttps?.Port !== 443 || publicHttps.Protocol !== "HTTPS" ||
      publicHttps.LoadBalancerArn !== publicAlb.LoadBalancerArn || (publicHttps.MutualAuthentication && publicHttps.MutualAuthentication.Mode !== "off") ||
      ![https, ...(direct ? [] : [control])].every(l => l?.Protocol === "HTTPS" && l.LoadBalancerArn === ingress.albArn) || https?.Port !== 443 ||
      (!direct && (control?.Port !== 8443 || control.MutualAuthentication?.Mode !== "verify" || control.MutualAuthentication.TrustStoreArn !== pin.trustStoreArn ||
        control.MutualAuthentication.TrustStoreAssociationStatus !== "active")) || db.Marker || db.DBInstances?.length !== 1 ||
      database?.DBInstanceArn !== `arn:aws:rds:${region}:${account}:db:${tenant.dbInstanceIdentifier}` ||
      database.DbiResourceId !== tenant.dbiResourceId || database.Engine !== "postgres" || database.EngineVersion !== "16.14" ||
      database.DBInstanceStatus !== "available" || database.PubliclyAccessible !== false || database.StorageEncrypted !== true ||
      database.DeletionProtection !== true || database.DBSubnetGroup?.VpcId !== ingress.vpcId || database.Endpoint?.Address !== tenant.host ||
      database.Endpoint.Port !== 5432) throw Error("ECS_FIRST_OPEN_CELL_SECURITY_UNVERIFIED");
    if (shared) {
      if (loadBalancer.SecurityGroups?.length !== 1 || loadBalancer.SecurityGroups[0] !== shared.albSecurityGroupId ||
        loadBalancer.AvailabilityZones?.length !== 2 || new Set(loadBalancer.AvailabilityZones.map(zone => zone.ZoneName)).size !== 2 ||
        !publicSubnetIds.every(id => loadBalancer.AvailabilityZones!.some(zone => zone.SubnetId === id)) ||
        control?.MutualAuthentication?.IgnoreClientCertificateExpiry === true || [publicHttps, ...(direct ? [] : [control])].some(listener =>
          listener?.DefaultActions?.length !== 1 || listener.DefaultActions[0].Type !== "fixed-response" ||
          listener.DefaultActions[0].FixedResponseConfig?.StatusCode !== "404")) throw Error("ECS_FIRST_OPEN_CELL_SECURITY_UNVERIFIED");
      for (const arn of [publicHttpsArn, ...(shared.controlListenerArn ? [shared.controlListenerArn] : [])]) {
        const roster = await read("elbv2", "describe-rules", { ListenerArn: arn, PageSize: 100 }, signal) as Parameters<typeof assertFirstOpenSharedListenerRoster>[0];
        assertFirstOpenSharedListenerRoster(roster, shared, arn, undefined, environment, input.tenantHostname);
        if (environment) {
          const priority = portableTenantListenerPriority(scope.appInstanceId);
          if (roster.Rules?.some(rule => [String(priority), String(priority + 1)].includes(rule.Priority ?? ""))) {
            throw Error("ECS_FIRST_OPEN_SHARED_LISTENER_PRIORITY_OCCUPIED");
          }
        }
      }
    }
    if (direct) {
      const { SecurityGroups } = await read("ec2", "describe-security-groups", {
        GroupIds: [ingress.albSecurityGroupId, ingress.webSecurityGroupId, ingress.tenantSecurityGroupId],
      }, signal) as { SecurityGroups?: Group[] };
      assertPrivateControlSecurityGroups(SecurityGroups ?? [], { ...ingress, account });
    }
    check(signal);
    return sha256Hex({ cellStackId, templateSha256: pin.templateSha256, parametersSha256: pin.parametersSha256,
      ...(shared ? { publicSubnetIds } : { privateSubnetIds }), publicAlb, publicHttps, alb: loadBalancer, https, control, database });
  }
  const sharedCellSecurityPreflight: SharedCellSecurityPreflightPort = {
    async verify({ environment: observed, binding, signal }) {
      if (observed.id !== scope.environmentId || observed.expectedAccountId !== account || observed.region !== region ||
        observed.applyEnabled || observed.cellKey !== (environment?.cellKey ?? "cell-sandbox-1")) throw Error("ECS_FIRST_OPEN_CELL_EVIDENCE_SCOPE");
      await checkBinding(binding);
      return { verified: true, evidenceHash: await observeSecurity(binding, signal) };
    },
  };
  const cleanupReadiness: SupervisedCleanupReadinessPort = {
    ...(cleanup.mode === "failed-only/v1" && { permanent: true }),
    async verify({ scope: actual, context, signal }) {
      if (await sha256Hex(actual) !== cleanup.scopeSha256 ||
          (cleanup.mode !== "failed-only/v1" ? context.deployment.createdAt + context.environment.policy.ttlSeconds * 1000 !== cleanup.expiresAt :
            !environment || !input.observeCleanupPermissions || cleanup.validUntil !== writeBefore)) {
        throw Error("ECS_FIRST_OPEN_CLEANUP_EVIDENCE_SCOPE");
      }
      await checkBinding(context.binding);
      await observeStack(context.binding!.tenantStackParameters, signal);
      const evidence = cleanup.mode === "failed-only/v1" ? await input.observeCleanupPermissions!(signal) :
        { observedAt: now(), permissionsEvidenceSha256: cleanup.permissionsEvidenceSha256 };
      check(signal);
      return { scopeSha256: cleanup.scopeSha256, reviewSha256: cleanup.reviewSha256,
        permissionsEvidenceSha256: evidence.permissionsEvidenceSha256, cellStackId, verifiedAt: evidence.observedAt, expiresAt: cleanup.expiresAt,
        ...(cleanup.mode && { mode: cleanup.mode }),
        responsibleCallerArn: cleanupCallerArn, order: shared ? "workload_tenant_login_then_retain_shared" : "workload_database_role_generation_secret_then_cell" };
    },
  };
  return { sharedCellSecurityPreflight, cleanupReadiness, observeSecurity, checkBinding };
}
