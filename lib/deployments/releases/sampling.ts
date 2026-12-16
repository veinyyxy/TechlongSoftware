import type { Service, Task, TaskDefinition } from "@aws-sdk/client-ecs";
import type { DescribeChangeSetOutput } from "@aws-sdk/client-cloudformation";
import type { Action, Listener, LoadBalancer, Rule, TargetGroup, TargetHealthDescription } from "@aws-sdk/client-elastic-load-balancing-v2";
import type { InstanceBinding, SoftwareRelease, ImageUpdatePlan, InstanceReleaseObservation } from "./contract.ts";
import type { ReleaseRuntimeFacts, ReleaseRuntimeReader } from "./inspection.ts";
import { releaseRuntimeDigests, targetHealthMatches } from "./inspection.ts";
import { canonicalJson, sha256Hex } from "../execution/hash.ts";
import { bindSharedTenantMediaAccess, type SharedTenantMediaInputs } from "../execution/first-open-shared-media-access.ts";
import { portableTenantListenerPriority } from "../execution/first-open-listener-priority.ts";
import { isFirstOpenTenantHostname, type FirstOpenEnvironmentScope } from "../../../ops/platform-hosting-v1/first-open-environment.ts";
import {
  FIRST_OPEN_PRIVATE_CONTROL_LISTENER_OUTPUT as privateControlListener,
  FIRST_OPEN_PRIVATE_HTTPS_LISTENER_OUTPUT as privateHealthListener,
  FIRST_OPEN_SHARED_CONTROL_PATH_REGEX,
  isFirstOpenDirectIngress, isFirstOpenRdsIngress, isFirstOpenSharedIngress, type FirstOpenRdsIngress, type FirstOpenSharedIngress,
} from "../execution/first-open-tenant-network.ts";

/** Imported once into the authoritative instance binding, not workflow inputs or fixed job files. */
export interface ReleaseSamplingBinding {
  cellStackId: string; platformStackId: string; hostedZoneId: string; apiHostname: string;
  cellOutputParameters: Record<string, string>;
  database: { kind: "cluster" | "instance"; identifier: string; profile: InstanceReleaseObservation["databaseProfile"]; schemaVersion: string };
  secrets: { arn: string; versionId: string }[];
  persistence: SharedTenantMediaInputs & { providerVariable: string; bucketVariable: string; verificationSha256: string };
}
export interface ReleaseMetadataApi {
  read<T>(service: string, operation: string, input: Record<string, unknown>): Promise<T>;
  getTechnical(path: "/health" | "/ready", origin: string): Promise<{ status: number; tlsVerified: boolean; checkedAt: number }>;
}
interface Stack { StackId: string; StackStatus: string; LastUpdatedTime?: string; CreationTime: string;
  RoleARN?: string; Tags?: { Key: string; Value: string }[]; Parameters?: { ParameterKey: string; ParameterValue: string }[];
  Outputs?: { OutputKey: string; OutputValue: string }[] }
const map = (values: { key: string; value: string }[]) => Object.fromEntries(values.map(v => [v.key, v.value]));

export type FirstOpenRdsIngressSampling = { ingress: FirstOpenRdsIngress | FirstOpenSharedIngress; trustStoreArn?: string;
  publicDnsTarget: string; environment?: FirstOpenEnvironmentScope };
export const FIRST_OPEN_RDS_TARGET_GROUPS = ["TenantTargetGroup", "TenantPrivateTargetGroup"] as const;
export const FIRST_OPEN_RDS_INGRESS_RULES = ["TenantBusinessControlDenyRule", "TenantListenerRule", "TenantPrivateHealthListenerRule", "TenantControlListenerRule"] as const;
export const FIRST_OPEN_SHARED_INGRESS_RULES = ["TenantBusinessControlDenyRule", "TenantListenerRule", "TenantControlListenerRule"] as const;
export const FIRST_OPEN_DIRECT_INGRESS_RULES = ["TenantBusinessControlDenyRule", "TenantListenerRule"] as const;

export function samplingBinding(binding: InstanceBinding, firstOpenRds = false, direct = false, environment?: FirstOpenEnvironmentScope): ReleaseSamplingBinding {
  const s = (binding as InstanceBinding & { sampling?: ReleaseSamplingBinding }).sampling;
  const arnPrefix = `arn:aws:cloudformation:${binding.region}:${binding.accountId}:stack/`;
  if (!s || ![s.cellStackId, s.platformStackId].every(v => v.startsWith(arnPrefix)) ||
    !(environment ? binding.accountId === environment.account && binding.region === environment.region &&
      binding.environmentId === environment.environmentId && s.cellStackId === environment.cellStackId &&
      s.platformStackId === environment.platformStackId && s.hostedZoneId === environment.hostedZoneId &&
      isFirstOpenTenantHostname(s.apiHostname, environment.tenantDomain) :
      s.hostedZoneId && /^[a-z0-9.-]+$/.test(s.apiHostname) && s.apiHostname.endsWith(".sandbox.techlong.cloud")) ||
    !s.database.identifier || !s.database.schemaVersion || !["cluster", "instance"].includes(s.database.kind) ||
    !s.persistence.bucket || !s.persistence.providerVariable || !s.persistence.bucketVariable || !/^[a-f0-9]{64}$/.test(s.persistence.verificationSha256) ||
    !["HttpsListenerArn", ...(firstOpenRds ? [privateHealthListener, privateControlListener] : direct ? [] : ["ControlListenerArn"]), "ClusterName"]
      .every(k => Object.values(s.cellOutputParameters).includes(k)) ||
    !s.secrets.length || s.secrets.some(r => !r.arn.startsWith(`arn:aws:secretsmanager:${binding.region}:${binding.accountId}:secret:`) || !r.versionId)) {
    throw new Error("RELEASE_SAMPLING_BINDING_REQUIRED");
  }
  return s;
}

const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right);
function requireIngress(value: unknown): asserts value {
  if (!value) throw new Error("RELEASE_FIRST_OPEN_RDS_INGRESS_CHANGED");
}

function fixedNotFound(action: Action) {
  return action.Type === "fixed-response" && action.FixedResponseConfig?.StatusCode === "404" &&
    !action.TargetGroupArn && !action.ForwardConfig;
}

function matchesRule(rule: Rule, listenerArn: string, hostname: string, paths: readonly string[], targetGroupArn?: string, pathRegex?: string) {
  const parent = listenerArn.replace(":listener/", ":listener-rule/") + "/";
  const host = rule.Conditions?.find(c => c.Field === "host-header");
  const path = rule.Conditions?.find(c => c.Field === "path-pattern");
  const matches = (specific: string[] | undefined, general: string[] | undefined, expected: readonly string[]) =>
    (specific !== undefined || general !== undefined) && [specific, general].every(values => values === undefined ||
      same([...values].sort(), [...expected].sort()));
  const hasPath = paths.length > 0 || pathRegex !== undefined;
  const validPath = pathRegex === undefined ? !path?.RegexValues?.length && !path?.PathPatternConfig?.RegexValues?.length &&
    (!paths.length || matches(path?.PathPatternConfig?.Values, path?.Values, paths)) :
    !path?.Values?.length && !path?.PathPatternConfig?.Values?.length &&
    matches(path?.PathPatternConfig?.RegexValues, path?.RegexValues, [pathRegex]);
  if (!rule.RuleArn?.startsWith(parent) || !/^[a-f0-9]{16}$/.test(rule.RuleArn.slice(parent.length)) || rule.IsDefault === true ||
    !/^[1-9][0-9]{0,4}$/.test(rule.Priority ?? "") || Number(rule.Priority) > 50_000 ||
    rule.Conditions?.length !== (hasPath ? 2 : 1) || !matches(host?.HostHeaderConfig?.Values, host?.Values, [hostname]) ||
    host?.RegexValues?.length || host?.HostHeaderConfig?.RegexValues?.length || !validPath || rule.Actions?.length !== 1) return false;
  const action = rule.Actions[0];
  if (!targetGroupArn) return fixedNotFound(action);
  const groups = action.ForwardConfig?.TargetGroups;
  return action.Type === "forward" && Boolean(action.TargetGroupArn || groups?.length) &&
    (!action.TargetGroupArn || action.TargetGroupArn === targetGroupArn) &&
    (groups === undefined || (groups.length === 1 && groups[0].TargetGroupArn === targetGroupArn && groups[0].Weight !== 0));
}

function forwardedTarget(rule: Rule) {
  const action = rule.Actions?.[0];
  return action?.TargetGroupArn ?? action?.ForwardConfig?.TargetGroups?.[0]?.TargetGroupArn;
}

function otherTenantListenerPairs(rules: Rule[], listenerArn: string, tenantDomain: string, reservedGroups: readonly string[], candidateHostname?: string) {
  const hostRules = new Map<string, Rule[]>();
  const targetPrefix = listenerArn.slice(0, listenerArn.indexOf("listener/")) + "targetgroup/";
  for (const rule of rules) {
    const condition = rule.Conditions?.find(row => row.Field === "host-header");
    const host = (condition?.HostHeaderConfig?.Values ?? condition?.Values)?.[0];
    if (!host || host === candidateHostname || !isFirstOpenTenantHostname(host, tenantDomain)) return false;
    hostRules.set(host, [...(hostRules.get(host) ?? []), rule]);
  }
  const groups = new Set(reservedGroups);
  for (const [host, pair] of hostRules) {
    if (pair.length !== 2) return false;
    const [deny, forward] = pair.sort((a, b) => Number(a.Priority) - Number(b.Priority));
    const target = forwardedTarget(forward);
    if (!target || !target.startsWith(targetPrefix) || !/^[A-Za-z0-9-]{1,32}\/[a-f0-9]{16}$/.test(target.slice(targetPrefix.length)) ||
      groups.has(target) || !matchesRule(deny, listenerArn, host, [], undefined, FIRST_OPEN_SHARED_CONTROL_PATH_REGEX) ||
      !matchesRule(forward, listenerArn, host, [], target)) return false;
    groups.add(target);
  }
  return true;
}

/** Verify the platform entry and the exact reviewed tenant rule pair. */
export function assertFirstOpenSharedListenerRoster({ Rules, NextMarker }: { Rules?: Rule[]; NextMarker?: string },
  ingress: FirstOpenSharedIngress, listenerArn: string, expectedTenantRules: readonly Rule[] = [],
  environment?: FirstOpenEnvironmentScope, candidateHostname?: string) {
  const business = listenerArn === ingress.httpsListenerArn;
  const parent = listenerArn.replace(":listener/", ":listener-rule/") + "/";
  const defaults = Rules?.filter(rule => rule.IsDefault === true);
  const platform = (Rules ?? []).filter(rule => rule.Priority === "10");
  const baseCount = business ? 2 : 1;
  const reservedGroups = [ingress.webTargetGroupArn, ...expectedTenantRules.map(forwardedTarget).filter((arn): arn is string => Boolean(arn))];
  const otherRules = (Rules ?? []).filter(rule => !rule.IsDefault && rule.Priority !== "10" &&
    !expectedTenantRules.some(expected => expected.RuleArn === rule.RuleArn));
  const portable = environment && business && isFirstOpenDirectIngress(ingress);
  if ((!business && listenerArn !== ingress.controlListenerArn) || NextMarker || !Array.isArray(Rules) ||
    (portable ? !otherTenantListenerPairs(otherRules, listenerArn, environment.tenantDomain, reservedGroups, candidateHostname) :
      Rules.length !== baseCount + expectedTenantRules.length) ||
    new Set(Rules.map(rule => rule.RuleArn)).size !== Rules.length || new Set(Rules.map(rule => rule.Priority)).size !== Rules.length ||
    Rules.some(rule => rule.Transforms?.length || !rule.RuleArn?.startsWith(parent) || !/^[a-f0-9]{16}$/.test(rule.RuleArn.slice(parent.length))) ||
    defaults?.length !== 1 || defaults[0].Priority !== "default" || (defaults[0].Conditions?.length ?? 0) !== 0 ||
    defaults[0].Actions?.length !== 1 || !fixedNotFound(defaults[0].Actions[0]) ||
    (business ? platform.length !== 1 || !matchesRule(platform[0], listenerArn, environment?.platformHost ?? "console.sandbox.techlong.cloud", [], ingress.webTargetGroupArn) :
      platform.length !== 0) || !expectedTenantRules.every(expected => Rules.some(actual => actual.RuleArn === expected.RuleArn && same(actual, expected)))) {
    throw Error("ECS_FIRST_OPEN_SHARED_LISTENER_ROSTER_UNVERIFIED");
  }
}

async function sampleFirstOpenRdsIngress({ ingress, trustStoreArn, publicDnsTarget }: FirstOpenRdsIngressSampling & { ingress: FirstOpenRdsIngress },
  sampling: ReleaseSamplingBinding, binding: InstanceBinding, facts: ReleaseRuntimeFacts, outputs: Record<string, string>,
  read: ReleaseMetadataApi["read"]) {
  const { public: publicIngress } = ingress;
  const albArns = [publicIngress.albArn, ingress.albArn];
  const listenerArns = [publicIngress.httpsListenerArn, ingress.httpsListenerArn, ingress.controlListenerArn];
  const groupArns = FIRST_OPEN_RDS_TARGET_GROUPS.map(id => facts.resources[id]?.physicalId);
  const ruleArns = FIRST_OPEN_RDS_INGRESS_RULES.map(id => facts.resources[id]?.physicalId);
  requireIngress(outputs.VpcId === ingress.vpcId && facts.service.clusterArn === ingress.clusterArn &&
    [outputs.HttpsListenerArn, outputs[privateHealthListener], outputs[privateControlListener]].every((value, i) => value === listenerArns[i]) &&
    new Set(albArns).size === 2 && new Set(listenerArns).size === 3 && groupArns.every(Boolean) && new Set(groupArns).size === 2 &&
    ruleArns.every(Boolean) && new Set(ruleArns).size === 4 && Object.values(facts.resources)
      .filter(resource => resource.type === "AWS::ElasticLoadBalancingV2::ListenerRule").length === 4 &&
    FIRST_OPEN_RDS_INGRESS_RULES.every(id => facts.resources[id]?.type === "AWS::ElasticLoadBalancingV2::ListenerRule") &&
    FIRST_OPEN_RDS_TARGET_GROUPS.every(id => facts.resources[id]?.type === "AWS::ElasticLoadBalancingV2::TargetGroup"));
  const registrations = facts.service.loadBalancers;
  const container = "speedfeast-backend";
  requireIngress(registrations?.length === 2 && same(registrations.map(row => row.targetGroupArn).sort(), [...groupArns].sort()) &&
    registrations.every(row => row.containerName === container && row.containerPort === binding.applicationPort));

  const { Listeners, NextMarker: nextListener } = await read<{ Listeners: Listener[]; NextMarker?: string }>("elbv2", "describe-listeners", { ListenerArns: listenerArns });
  const listeners = listenerArns.map(arn => Listeners.find(listener => listener.ListenerArn === arn));
  requireIngress(!nextListener && Listeners.length === 3 && listeners.every((listener, index) => listener?.Protocol === "HTTPS" &&
    listener.LoadBalancerArn === albArns[index === 0 ? 0 : 1] && listener.Port === (index === 2 ? 8443 : 443) &&
    (index === 0 || (listener.DefaultActions?.length === 1 && fixedNotFound(listener.DefaultActions[0]))) &&
    (index === 2 ? listener.MutualAuthentication?.Mode === "verify" && listener.MutualAuthentication.TrustStoreArn === trustStoreArn &&
      listener.MutualAuthentication.TrustStoreAssociationStatus === "active" :
      !listener.MutualAuthentication?.Mode || listener.MutualAuthentication.Mode === "off")));
  const { LoadBalancers, NextMarker: nextAlb } = await read<{ LoadBalancers: LoadBalancer[]; NextMarker?: string }>("elbv2", "describe-load-balancers", { LoadBalancerArns: albArns });
  const albs = albArns.map(arn => LoadBalancers.find(alb => alb.LoadBalancerArn === arn));
  requireIngress(!nextAlb && LoadBalancers.length === 2 && albs.every((alb, index) => alb?.State?.Code === "active" && alb.Type === "application" &&
    alb.VpcId === ingress.vpcId &&
    alb.Scheme === (index === 0 ? "internet-facing" : "internal") && alb.DNSName === (index === 0 ? publicIngress.dnsName : ingress.dnsName)) &&
    albs[0]?.CanonicalHostedZoneId === publicIngress.canonicalHostedZoneId);
  const { TargetGroups, NextMarker: nextGroup } = await read<{ TargetGroups: TargetGroup[]; NextMarker?: string }>("elbv2", "describe-target-groups", { TargetGroupArns: groupArns });
  const groups = groupArns.map(arn => TargetGroups.find(group => group.TargetGroupArn === arn));
  requireIngress(!nextGroup && TargetGroups.length === 2 && groups.every((group, index) => group?.VpcId === ingress.vpcId && group.Port === binding.applicationPort &&
    group.Protocol === "HTTP" && group.TargetType === "ip" && group.HealthCheckPath === "/ready" && same(group.LoadBalancerArns, [albArns[index]])));
  const observeHealth = async (groupArn: string) => {
    const result = await read<{ TargetHealthDescriptions: TargetHealthDescription[] }>("elbv2", "describe-target-health", { TargetGroupArn: groupArn });
    requireIngress(result.TargetHealthDescriptions.every(row => row.Target?.Port === binding.applicationPort));
    return { groupArn, targets: result.TargetHealthDescriptions.map(({ Target, TargetHealth }) => ({ ip: Target?.Id ?? "", state: TargetHealth?.State ?? "" })) };
  };
  const publicTargets = await observeHealth(groupArns[0]);
  const privateTargets = await observeHealth(groupArns[1]);
  const taskIps = facts.tasks.map(task => task.containers?.find(row => row.name === container)?.networkInterfaces?.[0]?.privateIpv4Address ?? "");
  requireIngress(targetHealthMatches(taskIps, [publicTargets, privateTargets]));

  const { Rules, NextMarker: nextRule } = await read<{ Rules: Rule[]; NextMarker?: string }>("elbv2", "describe-rules", { RuleArns: ruleArns });
  const [deny, business, health, control] = ruleArns.map(arn => Rules.find(rule => rule.RuleArn === arn));
  const controlPaths = ["/api/saas", "/api/saas/*"];
  requireIngress(!nextRule && Rules.length === 4 && deny && business && health && control &&
    matchesRule(deny, listenerArns[0], sampling.apiHostname, controlPaths) &&
    matchesRule(business, listenerArns[0], sampling.apiHostname, [], groupArns[0]) && Number(deny.Priority) < Number(business.Priority) &&
    matchesRule(health, listenerArns[1], sampling.apiHostname, ["/health", "/ready"], groupArns[1]) &&
    matchesRule(control, listenerArns[2], sampling.apiHostname, controlPaths, groupArns[1]));
  const { ResourceRecordSets } = await read<{ ResourceRecordSets: { Name: string; Type: string; SetIdentifier?: string;
    AliasTarget?: { DNSName: string; HostedZoneId: string } }[] }>("route53", "list-resource-record-sets",
    { HostedZoneId: sampling.hostedZoneId, StartRecordName: sampling.apiHostname + ".", StartRecordType: "A", MaxItems: "1" });
  const record = ResourceRecordSets[0];
  if (ResourceRecordSets.length !== 1 || record.Name !== sampling.apiHostname + "." || record.Type !== "A" || record.SetIdentifier !== undefined ||
    record.AliasTarget?.HostedZoneId !== publicIngress.canonicalHostedZoneId || record.AliasTarget.DNSName !== publicDnsTarget + "." ||
    ![publicIngress.dnsName, "dualstack." + publicIngress.dnsName].includes(publicDnsTarget)) throw new Error("RELEASE_API_DNS_CHANGED");
  facts.albPresent = true;
  facts.targets = publicTargets;
  facts.privateTargets = privateTargets;
  Object.assign(facts.relatedBindings, { listeners: await sha256Hex(listeners), loadBalancers: await sha256Hex(albs),
    targetGroup: await sha256Hex(groups), rules: await sha256Hex([deny, business, health, control]), dns: await sha256Hex(record) });
}

async function sampleFirstOpenSharedIngress({ ingress, trustStoreArn, publicDnsTarget, environment }: FirstOpenRdsIngressSampling & { ingress: FirstOpenSharedIngress },
  sampling: ReleaseSamplingBinding, binding: InstanceBinding, facts: ReleaseRuntimeFacts, outputs: Record<string, string>,
  read: ReleaseMetadataApi["read"]) {
  const { albArn, vpcId, httpsListenerArn, controlListenerArn, clusterArn, albSecurityGroupId, tenantSecurityGroupId } = ingress;
  const direct = ingress.topology === "shared-private-management-v1";
  const ruleIds = direct ? FIRST_OPEN_DIRECT_INGRESS_RULES : FIRST_OPEN_SHARED_INGRESS_RULES;
  const groupArn = facts.resources.TenantTargetGroup?.physicalId;
  const ruleArns = ruleIds.map(id => facts.resources[id]?.physicalId);
  const resources = Object.values(facts.resources);
  const [registration] = facts.service.loadBalancers ?? [];
  const port = binding.applicationPort;
  requireIngress(outputs.VpcId === vpcId && outputs.HttpsListenerArn === httpsListenerArn &&
    (direct ? !Object.hasOwn(outputs, "ControlListenerArn") && outputs.ControlPort === String(ingress.controlPort) &&
      outputs.PlatformWebSecurityGroupId === ingress.webSecurityGroupId : outputs.ControlListenerArn === controlListenerArn) &&
    outputs.TaskSecurityGroupId === tenantSecurityGroupId && facts.service.clusterArn === clusterArn && groupArn && groupArn !== ingress.webTargetGroupArn &&
    facts.resources.TenantTargetGroup?.type === "AWS::ElasticLoadBalancingV2::TargetGroup" &&
    resources.filter(resource => resource.type === "AWS::ElasticLoadBalancingV2::TargetGroup").length === 1 &&
    resources.filter(resource => resource.type === "AWS::ElasticLoadBalancingV2::ListenerRule").length === ruleArns.length &&
    ruleArns.every(Boolean) && new Set(ruleArns).size === ruleArns.length &&
    ruleIds.every(id => facts.resources[id]?.type === "AWS::ElasticLoadBalancingV2::ListenerRule") &&
    facts.service.loadBalancers?.length === 1 && registration.targetGroupArn === groupArn &&
    registration.containerName === "speedfeast-backend" && registration.containerPort === port);
  const listenerArns = controlListenerArn ? [httpsListenerArn, controlListenerArn] : [httpsListenerArn];
  const { Listeners, NextMarker: nextListener } = await read<{ Listeners: Listener[]; NextMarker?: string }>("elbv2", "describe-listeners",
    direct ? { LoadBalancerArn: albArn } : { ListenerArns: listenerArns });
  const listeners = listenerArns.map(arn => Listeners.find(listener => listener.ListenerArn === arn));
  requireIngress(!nextListener && Listeners.length === listenerArns.length && listeners.every((listener, i) => listener?.LoadBalancerArn === albArn &&
    listener.Protocol === "HTTPS" && listener.Port === (i === 0 ? 443 : 8443) &&
    listener.DefaultActions?.length === 1 && fixedNotFound(listener.DefaultActions[0]) &&
    (i === 0 ? !listener.MutualAuthentication?.Mode || listener.MutualAuthentication.Mode === "off" :
      listener.MutualAuthentication?.Mode === "verify" && listener.MutualAuthentication.TrustStoreArn === trustStoreArn &&
      listener.MutualAuthentication.TrustStoreAssociationStatus === "active" && listener.MutualAuthentication.IgnoreClientCertificateExpiry !== true)));
  const { LoadBalancers, NextMarker: nextAlb } = await read<{ LoadBalancers: LoadBalancer[]; NextMarker?: string }>("elbv2", "describe-load-balancers",
    { LoadBalancerArns: [albArn] });
  const alb = LoadBalancers[0];
  requireIngress(!nextAlb && LoadBalancers.length === 1 && alb.LoadBalancerArn === albArn && alb.State?.Code === "active" &&
    alb.Type === "application" && alb.VpcId === vpcId && alb.Scheme === "internet-facing" && alb.DNSName === ingress.dnsName &&
    alb.CanonicalHostedZoneId === ingress.canonicalHostedZoneId && same(alb.SecurityGroups, [albSecurityGroupId]) &&
    alb.AvailabilityZones?.length === 2 && new Set(alb.AvailabilityZones.map(zone => zone.ZoneName)).size === 2);
  const { TargetGroups, NextMarker: nextGroup } = await read<{ TargetGroups: TargetGroup[]; NextMarker?: string }>("elbv2", "describe-target-groups",
    { TargetGroupArns: [groupArn] });
  const group = TargetGroups[0];
  requireIngress(!nextGroup && TargetGroups.length === 1 && group.TargetGroupArn === groupArn && group.VpcId === vpcId && group.Port === port &&
    group.Protocol === "HTTP" && group.TargetType === "ip" && group.HealthCheckPath === "/ready" && same(group.LoadBalancerArns, [albArn]));
  const { TargetHealthDescriptions } = await read<{ TargetHealthDescriptions: TargetHealthDescription[] }>("elbv2", "describe-target-health",
    { TargetGroupArn: groupArn });
  const targets = { groupArn, targets: TargetHealthDescriptions.map(({ Target, TargetHealth }) => ({ ip: Target?.Id ?? "", state: TargetHealth?.State ?? "" })) };
  const taskIps = facts.tasks.map(task => task.containers?.find(row => row.name === registration.containerName)?.networkInterfaces?.[0]?.privateIpv4Address ?? "");
  requireIngress(TargetHealthDescriptions.every(row => row.Target?.Port === port) && targetHealthMatches(taskIps, [targets]));
  const { Rules, NextMarker: nextRule } = await read<{ Rules: Rule[]; NextMarker?: string }>("elbv2", "describe-rules", { RuleArns: ruleArns });
  const [deny, business, control] = ruleArns.map(arn => Rules.find(rule => rule.RuleArn === arn));
  const paths = ["/api/saas", "/api/saas/*"];
  const priority = environment && portableTenantListenerPriority(binding.instanceId);
  requireIngress(!nextRule && Rules.length === ruleArns.length && deny && business &&
    matchesRule(deny, httpsListenerArn, sampling.apiHostname, [], undefined, FIRST_OPEN_SHARED_CONTROL_PATH_REGEX) &&
    matchesRule(business, httpsListenerArn, sampling.apiHostname, [], groupArn) && Number(deny.Priority) < Number(business.Priority) &&
    (!priority || Number(deny.Priority) === priority && Number(business.Priority) === priority + 1) &&
    (direct || (control && controlListenerArn && matchesRule(control, controlListenerArn, sampling.apiHostname, paths, groupArn))));
  const listenerRules: [string, Rule[]][] = [[httpsListenerArn, [deny, business]]];
  if (controlListenerArn && control) listenerRules.push([controlListenerArn, [control]]);
  for (const [listenerArn, tenantRules] of listenerRules) {
    const roster = await read<Parameters<typeof assertFirstOpenSharedListenerRoster>[0]>("elbv2", "describe-rules", { ListenerArn: listenerArn, PageSize: 100 });
    assertFirstOpenSharedListenerRoster(roster, ingress, listenerArn, tenantRules, environment, sampling.apiHostname);
  }
  const { ResourceRecordSets } = await read<{ ResourceRecordSets: { Name: string; Type: string; SetIdentifier?: string;
    AliasTarget?: { DNSName: string; HostedZoneId: string } }[] }>("route53", "list-resource-record-sets",
    { HostedZoneId: sampling.hostedZoneId, StartRecordName: sampling.apiHostname + ".", StartRecordType: "A", MaxItems: "1" });
  const record = ResourceRecordSets[0];
  if (ResourceRecordSets.length !== 1 || record.Name !== sampling.apiHostname + "." || record.Type !== "A" || record.SetIdentifier !== undefined ||
    record.AliasTarget?.HostedZoneId !== ingress.canonicalHostedZoneId || record.AliasTarget.DNSName !== publicDnsTarget + "." ||
    ![ingress.dnsName, "dualstack." + ingress.dnsName].includes(publicDnsTarget)) throw new Error("RELEASE_API_DNS_CHANGED");
  facts.albPresent = true;
  facts.targets = targets;
  Object.assign(facts.relatedBindings, { listeners: await sha256Hex(listeners), loadBalancers: await sha256Hex(LoadBalancers),
    targetGroup: await sha256Hex(TargetGroups), rules: await sha256Hex([deny, business, control]), dns: await sha256Hex(record) });
}

/** Fixed read operations only. Pagination/incomplete service lists never become positive evidence. */
export async function sampleInstanceRelease(binding: InstanceBinding, release: SoftwareRelease, api: ReleaseMetadataApi,
  now: () => number, changeSetId?: string, firstOpenRds?: FirstOpenRdsIngressSampling): Promise<ReleaseRuntimeFacts> {
  const shared = isFirstOpenSharedIngress(firstOpenRds?.ingress);
  const direct = isFirstOpenDirectIngress(firstOpenRds?.ingress);
  const privateMode = Boolean(firstOpenRds) && !shared;
  const s = samplingBinding(binding, privateMode, direct, firstOpenRds?.environment), read = api.read.bind(api);
  const media = await bindSharedTenantMediaAccess(s.persistence, binding.instanceId, firstOpenRds?.environment);
  if (media && privateMode) throw Error("FIRST_OPEN_MEDIA_SHARED_INGRESS_REQUIRED");
  if (firstOpenRds && (s.database.kind !== "instance" || s.database.profile !== "full_password" || changeSetId ||
    (shared ? !["HttpsListenerArn", ...(direct ? [] : ["ControlListenerArn"]), "VpcId", "TaskSecurityGroupId"].every(key => s.cellOutputParameters[key] === key) :
    !isFirstOpenRdsIngress(firstOpenRds.ingress) ||
    Object.hasOwn(s.cellOutputParameters, "ControlListenerArn") ||
    !["HttpsListenerArn", privateHealthListener, privateControlListener].every(key => s.cellOutputParameters[key] === key)))) {
    throw new Error("RELEASE_FIRST_OPEN_RDS_INGRESS_SCOPE");
  }
  if (release.productId !== binding.productId || release.component !== "tenant_api" || release.image.repository !== binding.imageRepository) throw new Error("RELEASE_SAMPLING_PRODUCT_MISMATCH");
  const ownStack = async (id: string) => {
    const result = await read<{ Stacks: Stack[] }>("cloudformation", "describe-stacks", { StackName: id });
    if (result.Stacks.length !== 1 || result.Stacks[0].StackId !== id) throw new Error("RELEASE_SAMPLING_STACK_MISMATCH");
    return result.Stacks[0];
  };
  const stack = await ownStack(binding.stackId), cell = await ownStack(s.cellStackId), platform = await ownStack(s.platformStackId);
  if ([cell, platform].some(v => !["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"].includes(v.StackStatus))) throw new Error("RELEASE_RELATED_STACK_NOT_STABLE");
  const templateResult = await read<{ TemplateBody: string | ReleaseRuntimeFacts["template"] }>("cloudformation", "get-template", { StackName: binding.stackId, TemplateStage: "Original" });
  const template = typeof templateResult.TemplateBody === "string" ? JSON.parse(templateResult.TemplateBody) : templateResult.TemplateBody;
  const resourceResult = await read<{ StackResourceSummaries: { LogicalResourceId: string; ResourceType: string; PhysicalResourceId: string; ResourceStatus: string }[]; NextToken?: string }>(
    "cloudformation", "list-stack-resources", { StackName: binding.stackId });
  const csResult = await read<{ Summaries: { ChangeSetId: string; ExecutionStatus: string; Status?: string }[]; NextToken?: string }>("cloudformation", "list-change-sets", { StackName: binding.stackId });
  if (resourceResult.NextToken || csResult.NextToken) throw new Error("RELEASE_METADATA_PAGE_INCOMPLETE");
  const parameters = map((stack.Parameters ?? []).map(p => ({ key: p.ParameterKey, value: p.ParameterValue })));
  const outputs = map((cell.Outputs ?? []).map(o => ({ key: o.OutputKey, value: o.OutputValue })));
  if (firstOpenRds) requireIngress(Object.entries(s.cellOutputParameters).every(([parameter, output]) =>
    stack.Parameters?.filter(row => row.ParameterKey === parameter).length === 1 && cell.Outputs?.filter(row => row.OutputKey === output).length === 1));
  const resources = Object.fromEntries(resourceResult.StackResourceSummaries.filter(r => r.ResourceStatus !== "DELETE_COMPLETE").map(r =>
    [r.LogicalResourceId, { type: r.ResourceType, physicalId: r.PhysicalResourceId }]));
  const f: ReleaseRuntimeFacts = { observedAt: now(), stackId: stack.StackId, stackStatus: stack.StackStatus,
    stackUpdatedAt: Date.parse(stack.LastUpdatedTime ?? stack.CreationTime), roleArn: stack.RoleARN ?? null,
    tags: map((stack.Tags ?? []).map(t => ({ key: t.Key, value: t.Value }))), template, parameters, resources,
    service: {}, taskDefinition: {}, tasks: [], targets: { groupArn: resources.TenantTargetGroup?.physicalId ?? "", targets: [] },
    relatedBindings: { cell: await sha256Hex({ id: cell.StackId, outputs: [...cell.Outputs ?? []].sort((a,b) => a.OutputKey.localeCompare(b.OutputKey)), role: cell.RoleARN }),
      platform: await sha256Hex({ id: platform.StackId, outputs: [...platform.Outputs ?? []].sort((a,b) => a.OutputKey.localeCompare(b.OutputKey)), role: platform.RoleARN }),
      schemaVersion: s.database.schemaVersion, database: s.database.identifier, persistenceEvidence: s.persistence.verificationSha256 },
    openChangeSetIds: csResult.Summaries.filter(c => ["AVAILABLE", "EXECUTE_IN_PROGRESS"].includes(c.ExecutionStatus) || ["CREATE_PENDING", "CREATE_IN_PROGRESS"].includes(c.Status ?? "")).map(c => c.ChangeSetId),
    albPresent: false, databaseAvailable: false, databaseProfile: s.database.profile, databaseSchemaVersion: s.database.schemaVersion,
    persistentUploadsReady: false, artifact: { repository: release.image.repository, manifest: "" }, checks: [] };
  const database = await read<{ DBClusters?: { DBClusterIdentifier: string; Status: string; Engine: string; IAMDatabaseAuthenticationEnabled?: boolean }[];
    DBInstances?: { DBInstanceIdentifier: string; DBInstanceStatus: string; Engine: string }[] }>("rds",
    s.database.kind === "cluster" ? "describe-db-clusters" : "describe-db-instances",
    s.database.kind === "cluster" ? { DBClusterIdentifier: s.database.identifier } : { DBInstanceIdentifier: s.database.identifier });
  f.databaseAvailable = s.database.kind === "cluster" ? database.DBClusters?.length === 1 &&
    database.DBClusters[0].DBClusterIdentifier === s.database.identifier && database.DBClusters[0].Status === "available" &&
    database.DBClusters[0].Engine === "aurora-postgresql" && (s.database.profile !== "express_iam" || database.DBClusters[0].IAMDatabaseAuthenticationEnabled === true) :
    database.DBInstances?.length === 1 && database.DBInstances[0].DBInstanceIdentifier === s.database.identifier &&
    database.DBInstances[0].DBInstanceStatus === "available" && database.DBInstances[0].Engine === "postgres";
  const listenerOutputs = privateMode ? [outputs[privateHealthListener], outputs[privateControlListener]] : direct ? [] : [outputs.ControlListenerArn];
  if (!resources.TenantService || !resources.TenantTaskDefinition || !outputs.HttpsListenerArn || listenerOutputs.some(listener => !listener) || !f.databaseAvailable) {
    f.observedAt = now(); return f; // STOPPED is a refusal, never an implicit restore or missing-positive default.
  }
  for (const [parameter, output] of Object.entries(s.cellOutputParameters)) {
    const a = parameters[parameter], b = outputs[output];
    if (!a || !b || (output === "SubnetIds" ? canonicalJson(a.split(",").map(v => v.trim()).sort()) !== canonicalJson(b.split(",").map(v => v.trim()).sort()) : a !== b)) {
      throw new Error("RELEASE_CELL_REFERENCE_CHANGED");
    }
  }
  const clusterPrefix = `arn:aws:ecs:${binding.region}:${binding.accountId}:cluster/`;
  const cluster = outputs.ClusterName.startsWith("arn:") ? outputs.ClusterName : clusterPrefix + outputs.ClusterName;
  if (!cluster.startsWith(clusterPrefix)) throw new Error("RELEASE_CLUSTER_BINDING_CHANGED");
  const serviceResult = await read<{ services: Service[]; failures?: unknown[] }>("ecs", "describe-services", { cluster, services: [resources.TenantService.physicalId] });
  if (serviceResult.failures?.length || serviceResult.services.length !== 1 || serviceResult.services[0].serviceArn !== resources.TenantService.physicalId ||
    serviceResult.services[0].clusterArn !== cluster) throw new Error("RELEASE_SERVICE_READ_INCOMPLETE");
  f.service = serviceResult.services[0];
  const definition = await read<{ taskDefinition: TaskDefinition }>("ecs", "describe-task-definition", { taskDefinition: resources.TenantTaskDefinition.physicalId });
  f.taskDefinition = definition.taskDefinition;
  if (f.taskDefinition.taskDefinitionArn !== resources.TenantTaskDefinition.physicalId) throw new Error("RELEASE_TASK_DEFINITION_CHANGED");
  const taskList = await read<{ taskArns: string[]; nextToken?: string }>("ecs", "list-tasks", { cluster, serviceName: resources.TenantService.physicalId.split("/").at(-1), desiredStatus: "RUNNING" });
  if (taskList.nextToken || taskList.taskArns.length > 100) throw new Error("RELEASE_TASK_PAGE_INCOMPLETE");
  if (taskList.taskArns.length) {
    const tasks = await read<{ tasks: Task[]; failures?: unknown[] }>("ecs", "describe-tasks", { cluster, tasks: taskList.taskArns });
    if (tasks.failures?.length || canonicalJson(tasks.tasks.map(t => t.taskArn).sort()) !== canonicalJson([...taskList.taskArns].sort())) throw new Error("RELEASE_TASK_READ_INCOMPLETE");
    f.tasks = tasks.tasks;
  }
  if (firstOpenRds && isFirstOpenSharedIngress(firstOpenRds.ingress)) {
    await sampleFirstOpenSharedIngress({ ...firstOpenRds, ingress: firstOpenRds.ingress }, s, binding, f, outputs, read);
  } else if (firstOpenRds && isFirstOpenRdsIngress(firstOpenRds.ingress)) {
    await sampleFirstOpenRdsIngress({ ...firstOpenRds, ingress: firstOpenRds.ingress }, s, binding, f, outputs, read);
  } else {
    const listeners = await read<{ Listeners: { ListenerArn: string; LoadBalancerArn: string; Port: number; Protocol: string; MutualAuthentication?: { Mode: string } }[] }>(
      "elbv2", "describe-listeners", { ListenerArns: [outputs.HttpsListenerArn, outputs.ControlListenerArn] });
    const https = listeners.Listeners.find(l => l.ListenerArn === outputs.HttpsListenerArn), control = listeners.Listeners.find(l => l.ListenerArn === outputs.ControlListenerArn);
    if (!https || !control || listeners.Listeners.length !== 2 || https.Port !== 443 || control.Port !== 8443 ||
      https.Protocol !== "HTTPS" || control.Protocol !== "HTTPS" || control.MutualAuthentication?.Mode !== "verify" || https.LoadBalancerArn !== control.LoadBalancerArn) throw new Error("RELEASE_LISTENER_BINDING_CHANGED");
    const alb = await read<{ LoadBalancers: { LoadBalancerArn: string; DNSName: string; State: { Code: string } }[] }>("elbv2", "describe-load-balancers", { LoadBalancerArns: [https.LoadBalancerArn] });
    f.albPresent = alb.LoadBalancers.length === 1 && alb.LoadBalancers[0].LoadBalancerArn === https.LoadBalancerArn && alb.LoadBalancers[0].State.Code === "active";
    const groups = await read<{ TargetGroups: { TargetGroupArn: string; VpcId: string; Port: number }[] }>("elbv2", "describe-target-groups", { TargetGroupArns: [f.targets.groupArn] });
    if (groups.TargetGroups.length !== 1 || groups.TargetGroups[0].TargetGroupArn !== f.targets.groupArn || groups.TargetGroups[0].VpcId !== outputs.VpcId || groups.TargetGroups[0].Port !== binding.applicationPort) throw new Error("RELEASE_TARGET_GROUP_CHANGED");
    const health = await read<{ TargetHealthDescriptions: { Target: { Id: string }; TargetHealth: { State: string } }[] }>("elbv2", "describe-target-health", { TargetGroupArn: f.targets.groupArn });
    f.targets.targets = health.TargetHealthDescriptions.map(t => ({ ip: t.Target.Id, state: t.TargetHealth.State }));
    const ruleArns = Object.values(resources).filter(r => r.type === "AWS::ElasticLoadBalancingV2::ListenerRule").map(r => r.physicalId);
    if (ruleArns.length !== 3) throw new Error("RELEASE_RULE_BINDING_CHANGED");
    const rules = await read<{ Rules: { RuleArn: string; Conditions?: { Field: string; HostHeaderConfig?: { Values: string[] }; Values?: string[] }[];
      Actions?: { Type: string; TargetGroupArn?: string; ForwardConfig?: { TargetGroups?: { TargetGroupArn: string }[] } }[] }[] }>("elbv2", "describe-rules", { RuleArns: ruleArns });
    if (canonicalJson(rules.Rules.map(r => r.RuleArn).sort()) !== canonicalJson(ruleArns.sort()) || ruleArns.some(r =>
      ![https.ListenerArn, control.ListenerArn].includes(r.replace(":listener-rule/", ":listener/").split("/").slice(0, -1).join("/")))) throw new Error("RELEASE_RULE_BINDING_CHANGED");
    if (!rules.Rules.some(r => r.RuleArn.startsWith(https.ListenerArn.replace(":listener/", ":listener-rule/") + "/") &&
      r.Conditions?.some(c => c.Field === "host-header" && (c.HostHeaderConfig?.Values ?? c.Values)?.includes(s.apiHostname)) &&
      r.Actions?.some(a => a.Type === "forward" && (a.TargetGroupArn === f.targets.groupArn || a.ForwardConfig?.TargetGroups?.some(g => g.TargetGroupArn === f.targets.groupArn))))) throw new Error("RELEASE_API_ROUTE_NOT_BOUND");
    if (rules.Rules.some(r => r.Actions?.some(a => a.Type === "forward" &&
      (a.TargetGroupArn && a.TargetGroupArn !== f.targets.groupArn || a.ForwardConfig?.TargetGroups?.some(g => g.TargetGroupArn !== f.targets.groupArn))))) throw new Error("RELEASE_API_ROUTE_NOT_BOUND");
    const dns = await read<{ ResourceRecordSets: { Name: string; Type: string; AliasTarget?: { DNSName: string } }[] }>("route53", "list-resource-record-sets",
      { HostedZoneId: s.hostedZoneId, StartRecordName: s.apiHostname + ".", StartRecordType: "A", MaxItems: "1" });
    const record = dns.ResourceRecordSets[0], lbDns = alb.LoadBalancers[0]?.DNSName;
    if (dns.ResourceRecordSets.length !== 1 || record.Name !== s.apiHostname + "." || record.Type !== "A" ||
      ![lbDns + ".", "dualstack." + lbDns + "."].includes(record.AliasTarget?.DNSName ?? "")) throw new Error("RELEASE_API_DNS_CHANGED");
    Object.assign(f.relatedBindings, { listeners: await sha256Hex(listeners), targetGroup: await sha256Hex(groups), rules: await sha256Hex(rules), dns: await sha256Hex(record) });
  }
  if (f.taskDefinition.containerDefinitions?.flatMap(c => c.secrets ?? []).some(v => !s.secrets.some(r =>
    v.valueFrom?.startsWith(r.arn + ":") && v.valueFrom.endsWith(":" + r.versionId)))) throw new Error("RELEASE_UNPINNED_SECRET_REFERENCE");
  for (const secret of s.secrets) {
    const metadata = await read<{ ARN: string; DeletedDate?: string; VersionIdsToStages: Record<string, string[]> }>("secretsmanager", "describe-secret", { SecretId: secret.arn });
    if (metadata.ARN !== secret.arn || metadata.DeletedDate || !metadata.VersionIdsToStages[secret.versionId] ||
      !f.taskDefinition.containerDefinitions?.some(c => c.secrets?.some(v => v.valueFrom?.startsWith(secret.arn + ":") && v.valueFrom.endsWith(":" + secret.versionId)))) throw new Error("RELEASE_FIXED_SECRET_VERSION_CHANGED");
    f.relatedBindings[secret.arn] = secret.versionId;
  }
  const apiContainer = f.taskDefinition.containerDefinitions?.find(c => c.name === f.service.loadBalancers?.[0]?.containerName);
  const entries = apiContainer?.environment ?? [];
  const environment = map(entries.map(e => ({ key: e.name ?? "", value: e.value ?? "" })));
  if (environment[s.persistence.providerVariable] === "s3" && environment[s.persistence.bucketVariable] === s.persistence.bucket) {
    if (media) {
      const values = (name: string) => entries.filter(row => row.name === name).map(row => row.value);
      if (!same(values(s.persistence.providerVariable), ["s3"]) || !same(values(s.persistence.bucketVariable), [media.bucket]) ||
        !same(values("IMAGE_S3_KEY_PREFIX"), [media.keyPrefix]) || f.taskDefinition.taskRoleArn !== media.access.roleArn) {
        throw Error("FIRST_OPEN_MEDIA_TASK_ROLE_SCOPE");
      }
      const listed = await read<{ Name?: string; Prefix?: string; KeyCount?: number; Contents?: unknown[] }>(
        "s3api", "list-objects-v2", { Bucket: media.bucket, Prefix: media.keyPrefix, MaxKeys: 0, ExpectedBucketOwner: binding.accountId });
      if (listed.Name !== media.bucket || listed.Prefix !== media.keyPrefix || listed.KeyCount !== 0 || listed.Contents?.length) {
        throw Error("FIRST_OPEN_MEDIA_PREFIX_READBACK");
      }
      f.relatedBindings.persistenceRoleEvidence = media.access.effectiveScopeReadbackSha256;
    } else {
      await read("s3api", "head-bucket", { Bucket: s.persistence.bucket, ExpectedBucketOwner: binding.accountId });
    }
    f.persistentUploadsReady = true;
  }
  const image = await read<{ images: { imageManifest: string; imageId: { imageDigest: string } }[]; failures?: unknown[] }>("ecr", "batch-get-image",
    { registryId: binding.accountId, repositoryName: release.image.repository.split("amazonaws.com/")[1], imageIds: [{ imageDigest: release.image.manifestDigest }] });
  if (image.failures?.length || image.images.length !== 1 || image.images[0].imageId.imageDigest !== release.image.manifestDigest) throw new Error("RELEASE_ECR_MANIFEST_UNAVAILABLE");
  f.artifact.manifest = image.images[0].imageManifest;
  if (changeSetId) {
    f.changeSet = await read<DescribeChangeSetOutput>("cloudformation", "describe-change-set", { StackName: binding.stackId, ChangeSetName: changeSetId });
    for (const path of ["/health", "/ready"] as const) f.checks.push({ path, ...await api.getTechnical(path, "https://" + s.apiHostname) });
  }
  f.observedAt = now(); return f;
}

export async function sampledObservation(binding: InstanceBinding, facts: ReleaseRuntimeFacts): Promise<InstanceReleaseObservation> {
  const name = facts.service.loadBalancers?.[0]?.containerName;
  return { instanceId: binding.instanceId, stackId: facts.stackId, observedAt: facts.observedAt, ...await releaseRuntimeDigests(facts),
    state: !facts.service.serviceArn || !facts.service.desiredCount ? "STOPPED" : !facts.albPresent || !facts.databaseAvailable ? "PARTIAL" : "RUNNING",
    imageUri: facts.taskDefinition.containerDefinitions?.find(c => c.name === name)?.image ?? "",
    platformDigest: facts.tasks[0]?.containers?.find(c => c.name === name)?.imageDigest ?? "", parameterKeys: Object.keys(facts.parameters),
    servicePresent: !!facts.service.serviceArn, albPresent: facts.albPresent, databaseAvailable: facts.databaseAvailable,
    databaseProfile: facts.databaseProfile, databaseSchemaVersion: facts.databaseSchemaVersion, desiredCount: facts.service.desiredCount ?? 0,
    runningCount: facts.service.runningCount ?? 0, pendingCount: facts.service.pendingCount ?? 0,
    operationInProgress: facts.stackStatus.endsWith("_IN_PROGRESS") || facts.openChangeSetIds.length > 0,
    persistentUploadsReady: facts.persistentUploadsReady };
}

export function releaseReader(resolve: (plan: ImageUpdatePlan) => Promise<{ binding: InstanceBinding; release: SoftwareRelease }>,
  apiFactory: () => ReleaseMetadataApi, now: () => number): ReleaseRuntimeReader {
  return { capture: async (plan, changeSetId) => {
    const { binding, release } = await resolve(plan);
    if (binding.stackId !== plan.changeSet.StackName || binding.instanceId !== plan.selection.instanceId || release.id !== plan.to.releaseId) throw new Error("RELEASE_READER_TARGET_CHANGED");
    return sampleInstanceRelease(binding, release, apiFactory(), now, changeSetId);
  } };
}
