import { DescribeStacksCommand, GetTemplateCommand, UpdateStackCommand,
  type CloudFormationClient } from "@aws-sdk/client-cloudformation";
import { GetPolicyCommand, GetPolicyVersionCommand, type IAMClient } from "@aws-sdk/client-iam";
import type { TenantExternalOperationFence } from "../../lib/deployments/execution/contracts.ts";
import { canonicalJson, sha256Hex } from "../../lib/deployments/execution/hash.ts";
import type { FirstOpenEnvironmentScope } from "./first-open-environment.ts";
import { readExactFirstOpenRole, renderFirstOpenTenantExecutionStack, verifyFirstOpenTenantExecutionBoundary,
  type verifyFirstOpenTenantExecutionRole } from "./first-open-tenant-media.ts";

type RoleReceipt = Awaited<ReturnType<typeof verifyFirstOpenTenantExecutionRole>>;
type Pin = RoleReceipt["applicationSecret"];
export type TenantTlsExecutionRole = { fence: TenantExternalOperationFence; role: RoleReceipt };
export type TenantTlsRolePorts = { cfn: Pick<CloudFormationClient, "send">; iam: Pick<IAMClient, "send"> };
type Binding = "previous" | "candidate" | "overlap";
const stable = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"]);
const pending = new Set(["UPDATE_IN_PROGRESS", "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS", "UPDATE_ROLLBACK_IN_PROGRESS",
  "UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS"]);
const cfId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
function check(condition: unknown, detail: string): asserts condition {
  if (!condition) throw Error("TENANT_MANAGEMENT_TLS_AWS_ROLE_" + detail);
}

export async function openTenantTlsExecutionRole({ environment, binding, previous, candidate, approvedSha256, ports, signal }: {
  environment: FirstOpenEnvironmentScope; binding: TenantTlsExecutionRole; previous: Pin; candidate: Pin;
  approvedSha256: string; ports: TenantTlsRolePorts; signal: AbortSignal;
}) {
  const { fence, role } = binding;
  const boundaryArn = role.boundaryProof.arn;
  const render = (applicationSecret: Pin, overlap?: Pin) =>
    renderFirstOpenTenantExecutionStack({ environment, fence, boundaryArn, applicationSecret }, overlap);
  const plans = { previous: render(previous), candidate: render(candidate), overlap: render(previous, candidate) };
  const original = plans.previous;
  const stackPrefix = `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/${original.stackName}/`;
  check(role.roleArn === original.roleArn && /^AROA[A-Z0-9]{16,32}$/.test(role.roleId) && role.stackId.startsWith(stackPrefix) &&
    cfId.test(role.stackId.slice(stackPrefix.length)) && same(role.applicationSecret, previous) &&
    role.policyDocumentSha256 === await sha256Hex(original.policy), "PIN");
  const options = { abortSignal: signal };
  const StackName = role.stackId;
  const requestBoundary = (async (_service: "iam", action: "get-policy" | "get-policy-version",
    params: { PolicyArn: string; VersionId?: string }) => {
    const { PolicyArn, VersionId } = params;
    if (action === "get-policy") return ports.iam.send(new GetPolicyCommand({ PolicyArn }), options);
    check(VersionId, "BOUNDARY_VERSION");
    return ports.iam.send(new GetPolicyVersionCommand({ PolicyArn, VersionId }), options);
  }) as Parameters<typeof verifyFirstOpenTenantExecutionBoundary>[0];

  async function observe() {
    signal.throwIfAborted();
    const { Stacks } = await ports.cfn.send(new DescribeStacksCommand({ StackName }), options);
    const stack = Stacks?.[0];
    const tags = stack?.Tags?.filter(tag => !tag.Key?.startsWith("aws:"));
    check(Stacks?.length === 1 && stack?.StackId === StackName && stack.StackName === original.stackName &&
      stack.RoleARN === environment.cloudFormationRoleArn && !stack.ParentId && !stack.RootId &&
      tags?.length === Object.keys(original.tags).length && same(Object.fromEntries(tags.map(tag => [tag.Key, tag.Value])), original.tags), "SCOPE");
    if (pending.has(stack.StackStatus ?? "")) return { state: "pending" } as const;
    check(stable.has(stack.StackStatus ?? ""), "STATUS");
    const [template, boundary] = await Promise.all([
      ports.cfn.send(new GetTemplateCommand({ StackName, TemplateStage: "Original" }), options),
      verifyFirstOpenTenantExecutionBoundary(requestBoundary, environment, boundaryArn),
    ]);
    check(same(boundary, role.boundaryProof) && typeof template.TemplateBody === "string", "BOUNDARY");
    const observed: unknown = JSON.parse(template.TemplateBody);
    const state = (Object.keys(plans) as Binding[]).find(key => same(plans[key].template, observed));
    check(state, "POLICY");
    const proof = await readExactFirstOpenRole({ environment, observed: stack, plan: plans[state], boundaryArn, ports, abortSignal: signal });
    check(proof.roleId === role.roleId && proof.roleArn === role.roleArn &&
      (state !== "previous" || proof.effectiveScopeReadbackSha256 === role.effectiveScopeReadbackSha256), "READBACK");
    return { state, proof, boundary };
  }

  const read = async () => (await observe()).state;
  return { read, async receipt() {
    const result = await observe();
    check(result.state !== "pending" && result.state !== "overlap" && result.proof && result.boundary, "RECEIPT");
    return { ...result.proof, boundaryProof: result.boundary, applicationSecret: result.state === "previous" ? previous : candidate };
  }, async transition(from: Binding, to: Binding): Promise<"ready" | "pending" | "unconfirmed"> {
    const current = await read();
    if (current === to) return "ready";
    if (current === "pending") return "pending";
    check(current === from && ((from === "overlap") !== (to === "overlap")), "TRANSITION");
    signal.throwIfAborted();
    try {
      const result = await ports.cfn.send(new UpdateStackCommand({ StackName, RoleARN: environment.cloudFormationRoleArn,
        Capabilities: ["CAPABILITY_NAMED_IAM"], TemplateBody: canonicalJson(plans[to].template),
        ClientRequestToken: `tls-role-${approvedSha256}-${from}-${to}` }), options);
      check(result.StackId === StackName, "ACK");
    } catch { signal.throwIfAborted(); }
    const after = await read();
    if (after === to) return "ready";
    return after === "pending" ? "pending" : "unconfirmed";
  } };
}
