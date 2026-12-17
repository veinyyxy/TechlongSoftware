import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../lib/deployments/execution/hash.ts";
import { firstOpenMediaBoundaryPolicy, sharedTenantMediaTaskPolicy } from "../../lib/deployments/execution/first-open-shared-media-access.ts";
import { firstOpenTenantExecutionBoundaryPolicy, firstOpenTenantExecutionStackName, renderFirstOpenTenantExecutionRole,
  renderFirstOpenTenantMediaStack } from "../../ops/platform-hosting-v1/first-open-tenant-media.ts";

export function firstOpenRolePorts({ environment, fence, boundaryArn, applicationSecret }, { injection, fault, now }) {
  const { identity } = fence.resourceFence;
  const logicalId = injection ? "TenantExecutionRole" : "TenantMediaRole";
  const plan = injection ? (() => {
    const role = renderFirstOpenTenantExecutionRole(environment, fence, boundaryArn, applicationSecret);
    const roleOutput = attribute => ({ Value: { "Fn::GetAtt": [logicalId, attribute] } });
    return { ...role, stackName: firstOpenTenantExecutionStackName(environment, identity.appInstanceId),
      template: { AWSTemplateFormatVersion: "2010-09-09", Resources: { [logicalId]: role.resource },
        Outputs: { RoleArn: roleOutput("Arn"), RoleId: roleOutput("RoleId") } } };
  })() : renderFirstOpenTenantMediaStack(environment, fence, boundaryArn);
  const { stackName, roleArn, roleName, tags, template } = plan;
  const stackId = `arn:aws:cloudformation:${environment.region}:${environment.account}:stack/${stackName}/11345678-2345-3456-4567-567890abcdef`;
  let roleId = "AROA" + createHash("sha256").update(roleArn).digest("hex").slice(0, 16).toUpperCase();
  const cfnTags = Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
  let created = false, writes = 0;
  /** @returns {import('@aws-sdk/client-cloudformation').Stack | undefined} */
  const readStack = () => created ? { StackId: stackId, StackName: stackName, RoleARN: environment.cloudFormationRoleArn,
    StackStatus: "CREATE_COMPLETE", CreationTime: new Date(now()), EnableTerminationProtection: false,
    Tags: cfnTags, Outputs: [{ OutputKey: "RoleArn", OutputValue: roleArn }, { OutputKey: "RoleId", OutputValue: roleId }] } : undefined;
  const iam = { async send({ constructor: { name }, input }) {
    if (name === "GetPolicyCommand") return { Policy: { Arn: input.PolicyArn, DefaultVersionId: "v1" } };
    if (name === "GetPolicyVersionCommand") return { PolicyVersion: { Document: encodeURIComponent(canonicalJson(fault === "boundary" ? {} :
      injection ? firstOpenTenantExecutionBoundaryPolicy(environment) : firstOpenMediaBoundaryPolicy(environment))), VersionId: "v1", IsDefaultVersion: true } };
    assert.equal(input.RoleName, roleName);
    if (name === "GetRoleCommand") return { Role: { RoleName: roleName, Arn: roleArn, RoleId: roleId,
      PermissionsBoundary: { PermissionsBoundaryArn: boundaryArn, PermissionsBoundaryType: "PermissionsBoundaryPolicy" }, Tags: cfnTags,
      AssumeRolePolicyDocument: template.Resources[logicalId].Properties.AssumeRolePolicyDocument } };
    if (name === "GetRolePolicyCommand") return { ...input, PolicyDocument: fault === "foreign-policy" ? sharedTenantMediaTaskPolicy(`app_${"9".repeat(24)}`, environment) :
      template.Resources[logicalId].Properties.Policies[0].PolicyDocument };
    if (name === "ListRolePoliciesCommand") return { PolicyNames: [template.Resources[logicalId].Properties.Policies[0].PolicyName] };
    if (name === "ListAttachedRolePoliciesCommand") return { AttachedPolicies: [] };
    assert.fail(name);
  } };
  const cfn = { async send({ constructor: { name }, input }) {
    if (name === "DescribeStacksCommand") {
      if (!created) throw Object.assign(Error(`Stack with id ${stackName} does not exist`), { name: "ValidationError" });
      return { Stacks: [readStack()] };
    }
    if (name === "CreateStackCommand") {
      assert.equal(created, false);
      assert.equal(input.TemplateBody, canonicalJson(template));
      assert.deepEqual(input.Tags, cfnTags);
      assert.equal(input.RoleARN, environment.cloudFormationRoleArn);
      assert.deepEqual(input.Capabilities, ["CAPABILITY_NAMED_IAM"]);
      writes++; created = true;
      if (fault === "lost") throw Error("lost fixture reply");
      return { StackId: stackId };
    }
    assert.equal(input.StackName, stackId);
    if (name === "GetTemplateCommand") return { TemplateBody: canonicalJson(template) };
    if (name === "ListStackResourcesCommand") return { StackResourceSummaries: [{ LogicalResourceId: logicalId,
      PhysicalResourceId: roleName, ResourceType: "AWS::IAM::Role", ResourceStatus: "CREATE_COMPLETE" }] };
    assert.fail(name);
  } };

  const sts = { send: async () => ({ Account: environment.account,
    Arn: `arn:aws:sts::${environment.account}:assumed-role/${environment.webRoleArn.split("/").at(-1)}/sandbox-test` }) };
  const secrets = { async send({ constructor: { name }, input }) {
    assert.equal(name, "DescribeSecretCommand");
    assert.deepEqual(input, { SecretId: applicationSecret.arn });
    return { ARN: applicationSecret.arn, VersionIdsToStages: { [applicationSecret.versionId]: [fault === "version" ? "AWSPREVIOUS" : "AWSCURRENT"] } };
  } };

  return { deps: { now, ports: { iam, cfn, sts, secrets } }, plan, writes: () => writes, roleId, readStack,
    replaceRole() { roleId = "AROA" + "E".repeat(16); } };
}
