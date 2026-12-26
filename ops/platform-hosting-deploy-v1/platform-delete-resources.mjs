import { setTimeout as delay } from "node:timers/promises";
import { canonical, hash, references, tagMap } from "../temporary-idle/environment-cfn.mjs";
import { projectFirstOpenSharedTrialListImportsResult } from "../aws-sandbox/first-open-shared-trial-list-imports-proof.mjs";
import { createPlatformDeleteAssets, isEmptyEcsCluster } from "./platform-delete-assets.mjs";
import { reviewedImportRemoval } from "./platform-delete-inventory.mjs";

const stableStack = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE", "DELETE_FAILED"]);
const pendingStack = new Set(["CREATE_IN_PROGRESS", "UPDATE_IN_PROGRESS", "DELETE_IN_PROGRESS",
  "UPDATE_ROLLBACK_IN_PROGRESS", "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS", "UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS"]);
const rdsId = /^db-[A-Z0-9]{16,32}$/;
const automatedBackupNotFound = new Set(["DBInstanceAutomatedBackupNotFound", "DBInstanceAutomatedBackupNotFoundFault"]);
const retainBeforeDirectRemoval = new Set(["AWS::RDS::DBInstance", "AWS::RDS::DBSubnetGroup",
  "AWS::RDS::DBParameterGroup", "AWS::EC2::SecurityGroup"]);
const armPolicyTypes = new Set(["AWS::RDS::DBSubnetGroup", "AWS::RDS::DBParameterGroup",
  "AWS::EC2::SecurityGroup", "AWS::EC2::Subnet", "AWS::EC2::RouteTable", "AWS::EC2::Route",
  "AWS::EC2::SubnetRouteTableAssociation", "AWS::EC2::SecurityGroupIngress", "AWS::EC2::SecurityGroupEgress", "AWS::S3::Bucket"]);
const proof = (state, facts = {}) => ({ state, ...facts });
const approvedItems = inventory => inventory?.objects ?? inventory?.items ?? inventory ?? [];
const groups = {
  "rds-parameter-group": {
    suffix: "db-parameter-group", key: "DBParameterGroupName", rows: "DBParameterGroups",
    arn: "DBParameterGroupArn", arnKind: "pg:",
    notFound: new Set(["DBParameterGroupNotFound", "DBParameterGroupNotFoundFault"]),
  },
  "rds-subnet-group": {
    suffix: "db-subnet-group", key: "DBSubnetGroupName", rows: "DBSubnetGroups",
    arn: "DBSubnetGroupArn", arnKind: "subgrp:",
    notFound: new Set(["DBSubnetGroupNotFound", "DBSubnetGroupNotFoundFault"]),
  },
};

function need(condition, code) {
  if (!condition) throw Error("PLATFORM_DELETE_" + code);
}

function codeOf(error) {
  return error?.providerCode ?? error?.code ?? error?.name;
}

function detailOf(error) {
  return error?.providerDetail ?? error?.message;
}

function passed(response) {
  return response && typeof response === "object" && !Array.isArray(response);
}

function single(rows) {
  return Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
}

function exactlyAbsent(error, stackId) {
  return codeOf(error) === "ValidationError" &&
    [`Stack with id ${stackId} does not exist`, `Stack with id ${stackId} does not exist.`].includes(detailOf(error));
}

function scopedArn(scope, item, service, resource) {
  return `arn:${scope.partition}:${service}:${item.region}:${scope.account}:${resource}`;
}

function dbIdentifier(physicalId) {
  return physicalId.split(":db:").at(-1);
}

function snapshotIdentifier(physicalId) {
  return physicalId.split(":snapshot:").at(-1);
}

function matchesIdentifier(item, identifier, arn) {
  return item.physicalId === identifier || item.physicalId === arn;
}

function arrayKeyHash(value) {
  return hash(Object.keys(value).sort());
}

export function createPlatformDeleteResources({ config, scope = config?.scope, request, sleep = delay, now = Date.now }) {
  need(scope?.partition === "aws" && /^\d{12}$/.test(scope.account ?? "") && typeof request === "function", "RESOURCE_SCOPE");
  const { observeAsset } = createPlatformDeleteAssets({ scope, request });
  const call = (item, service, method, body) => request(service, method, body, item.region);
  const cfn = (item, method, body) => call(item, "cloudformation", method, body);
  const rds = (item, method, body) => call(item, "rds", method, body);
  const write = (item, run, key, service, action, args) =>
    run.writeOnce(item.id + "/" + key, args, () => call(item, service, action, args));

  async function pages(item, service, method, params, field, token = "NextToken", notFound) {
    const output = [];
    const visited = new Set();
    let next;
    do {
      let result;
      try {
        result = await call(item, service, method, { ...params, ...(next ? { [token]: next } : {}) });
      } catch (error) {
        if (!next && notFound?.has(codeOf(error))) return [];
        throw error;
      }
      need(passed(result) && Array.isArray(result[field]), "INCOMPLETE_" + service.toUpperCase());
      output.push(...result[field]);
      next = result[token];
      need(!next || (typeof next === "string" && !visited.has(next) && visited.size < 100), "PAGINATION");
      if (next) visited.add(next);
    } while (next);
    return output;
  }

  async function stack(item, stackId) {
    need(/^stack\/[A-Za-z][A-Za-z0-9-]+\/[0-9a-f-]{36}$/.test(stackId?.split(":").at(-1) ?? "") &&
      stackId.startsWith(scopedArn(scope, item, "cloudformation", "stack/")), "CLOUDFORMATION_STACK_SCOPE");
    try {
      const response = await cfn(item, "describe-stacks", { StackName: stackId });
      const info = single(response.Stacks);
      need(!response.NextToken && info?.StackId === stackId && typeof info.StackStatus === "string", "CLOUDFORMATION_STACK_ID");
      return info;
    } catch (error) {
      if (exactlyAbsent(error, stackId)) return null;
      throw error;
    }
  }

  function ownerStackTarget(item, stackId) {
    const region = stackId?.split(":")[3];
    need(/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region ?? ""), "CLOUDFORMATION_STACK_SCOPE");
    if (item.kind === "stack" || item.kind === "stack-change") {
      need(item.region === region, "CLOUDFORMATION_STACK_SCOPE");
    }
    return { ...item, region };
  }

  async function stackProof(item) {
    const stackId = ["stack", "stack-change"].includes(item.kind) ? item.physicalId :
      item.data?.stackId ?? item.physicalId;
    // Global resources can be owned by a stack in a different region.
    const target = ownerStackTarget(item, stackId);
    const info = await stack(target, stackId);
    if (!info || info.StackStatus === "DELETE_COMPLETE") return proof("absent", { stackId });
    if (pendingStack.has(info.StackStatus)) return proof("pending", { stackId, status: info.StackStatus });
    const partial = item.data?.materialPartial === true && ["CREATE_FAILED", "ROLLBACK_COMPLETE", "ROLLBACK_FAILED", "DELETE_FAILED"].includes(info.StackStatus);
    if (!stableStack.has(info.StackStatus) && !partial) return proof("unknown", { stackId, status: info.StackStatus });
    const [original, rows] = await Promise.all([
      cfn(target, "get-template", { StackName: stackId, TemplateStage: "Original" }),
      pages(target, "cloudformation", "list-stack-resources", { StackName: stackId }, "StackResourceSummaries"),
    ]);
    const template = typeof original.TemplateBody === "string" ? JSON.parse(original.TemplateBody) : original.TemplateBody;
    need(passed(template?.Resources) && !template.Transform, "CLOUDFORMATION_ORIGINAL");
    const bindings = {};
    const historical = new Set(["DELETE_COMPLETE", "DELETE_SKIPPED"]);
    for (const row of rows) {
      if (row.ResourceStatus === "DELETE_COMPLETE" || !partial && historical.has(row.ResourceStatus) ||
        partial && row.ResourceStatus === "CREATE_FAILED" && !row.PhysicalResourceId) continue;
      need(row.LogicalResourceId && row.ResourceType && row.PhysicalResourceId && !Object.hasOwn(bindings, row.LogicalResourceId),
        "CLOUDFORMATION_BINDINGS");
      bindings[row.LogicalResourceId] = { type: row.ResourceType, physicalId: row.PhysicalResourceId };
    }
    need(Object.entries(bindings).every(([id, value]) => template.Resources[id]?.Type === value.type), "CLOUDFORMATION_BINDINGS_TEMPLATE");
    const final = await stack(target, stackId);
    need(final && hash(info) === hash(final), "CLOUDFORMATION_CHANGED_WHILE_READING");
    return proof("present", { stackId, info, template, templateSha256: hash(template), bindings, roleArn: info.RoleARN ?? null });
  }

  async function listStackImports(item, current, outputs) {
    // DescribeStacks supplies the provider-resolved ExportName (including Fn::Sub exports).
    const actualOutputs = current.info.Outputs ?? [];
    const wanted = outputs.filter(key => current.template.Outputs?.[key]?.Export);
    for (const key of wanted) {
      const name = single(actualOutputs.filter(out => out.OutputKey === key))?.ExportName;
      if (item.data?.materialPartial === true && !actualOutputs.some(out => out.OutputKey === key)) continue;
      need(typeof name === "string" && name.length > 0, "CLOUDFORMATION_EXPORT_UNBOUND");
      try {
        const importers = await pages(item, "cloudformation", "list-imports", { ExportName: name }, "Imports");
        need(importers.length === 0, "CLOUDFORMATION_EXPORT_IN_USE");
      } catch (error) {
        const detail = detailOf(error);
        if (/^TechlongSandboxPlatformFirstOpenSharedV1-[A-Za-z0-9]+$/.test(name) && codeOf(error) === "ValidationError") {
          const known = projectFirstOpenSharedTrialListImportsResult({
            exportName: name,
            result: { status: 1, stderr: `An error occurred (ValidationError) when calling the ListImports operation: ${detail}` },
          });
          if (known.state === "NO_IMPORTERS") continue;
        }
        const exact = [name, `"${name}"`, `'${name}'`].flatMap(quoted =>
          [`Export ${quoted} is not imported by any stack`, `Export ${quoted} is not imported by any stack.`]);
        if (codeOf(error) !== "ValidationError" || !exact.includes(detail)) throw error;
      }
    }
  }

  function validateStackOwnership(item, current) {
    const { templateSha256, roleArn, resourceBindings } = item.data ?? {};
    const stackId = item.kind === "stack" && item.action === "stack-member" ? item.physicalId : item.data?.stackId;
    need(current.state === "present" && item.physicalId === stackId && stackId === current.stackId &&
      templateSha256 === current.templateSha256 && roleArn === current.roleArn &&
      passed(resourceBindings) && hash(resourceBindings) === hash(current.bindings) &&
      (item.data?.materialPartial === true || arrayKeyHash(current.bindings) === arrayKeyHash(current.template.Resources)), "STACK_APPROVED_BASELINE_CHANGED");
  }

  async function verifyStackDeletion(item, run, ancestors = new Set()) {
    const current = await stackProof(item);
    validateStackOwnership(item, current);
    need(!ancestors.has(current.stackId), "STACK_NESTED_OWNERSHIP_CYCLE");
    if (item.action === "stack-member") {
      need(current.info.ParentId === item.data.stackId, "STACK_NESTED_PARENT_CHANGED");
    }
    await listStackImports(item, current, Object.keys(current.template.Outputs ?? {}));
    const members = approvedItems(run.inventory).filter(row => row.data?.stackId === current.stackId &&
      row.kind !== "stack-change" && (row.kind !== "stack" || row.action === "stack-member"));
    for (const [id, bound] of Object.entries(current.bindings)) {
      const member = single(members.filter(row => row.data?.logicalId === id));
      need(member?.physicalId === bound.physicalId && member.data.resourceType === bound.type, "STACK_MEMBER_NOT_APPROVED");
      const policy = current.template.Resources[id].DeletionPolicy;
      const directAfterStack = policy === "Retain" && member.action === "delete" && member.after?.includes(item.id);
      const ordinary = (policy === undefined || policy === "Delete") && member.action === "stack-member";
      need(directAfterStack || ordinary, "STACK_MEMBER_DISPOSITION_UNAPPROVED");
      if (bound.type === "AWS::RDS::DBInstance") {
        need(directAfterStack || policy === "Delete" && member.data.snapshotDisposition === "delete" &&
          member.data.deleteAutomatedBackups === true &&
          [true, undefined].includes(current.template.Resources[id].Properties?.DeleteAutomatedBackups) &&
          (member.observation?.deletionProtection ?? member.data.deletionProtection) === false, "STACK_RDS_DISPOSITION_UNAPPROVED");
        const db = await readInstance(member);
        need(db.state === "present" && db.status === "available" && (directAfterStack || db.deletionProtection === false),
          "STACK_RDS_LIVE_BINDING");
        if (!directAfterStack) {
          await run.verifyRetirementDatabase?.(member);
          await verifyAutomaticBackupScope(member, run, db);
        }
      }
      if (bound.type === "AWS::RDS::DBCluster") {
        need(directAfterStack, "STACK_RDS_CLUSTER_DISPOSITION_UNAPPROVED");
      }
      if (bound.type === "AWS::ECS::Cluster") {
        const cluster = await observeAsset(member);
        need(isEmptyEcsCluster(cluster), "STACK_ECS_CLUSTER_NOT_DRAINED");
      }
      if (bound.type === "AWS::CloudFormation::Stack") {
        need(ordinary, "STACK_NESTED_DISPOSITION_UNAPPROVED");
        await verifyStackDeletion(member, run, new Set([...ancestors, current.stackId]));
      }
    }
    return current;
  }

  async function removeStack(item, run) {
    const current = await verifyStackDeletion(item, run);
    if (current.info.EnableTerminationProtection === true) {
      need(item.data.disableTerminationProtection === true, "STACK_TERMINATION_PROTECTED");
      await write(item, run, "unprotect-stack", "cloudformation", "update-termination-protection",
        { StackName: current.stackId, EnableTerminationProtection: false });
      const after = await verifyStackDeletion(item, run);
      need(after.info.EnableTerminationProtection === false, "STACK_TERMINATION_PROTECTION_NOT_RELEASED");
    }
    const ClientRequestToken = "techlong-delete-" + hash([run.approval ?? null, item.id]).slice(0, 32);
    await write(item, run, "delete-stack", "cloudformation", "delete-stack", { StackName: current.stackId, ClientRequestToken });
  }

  function mixTarget(item, original) {
    const names = item.data?.removeLogicalIds;
    const outputs = item.data?.removeOutputNames ?? [];
    const policies = item.data?.deletePolicyLogicalIds ?? [];
    const detach = item.data?.detachImports;
    need(Array.isArray(names) && (detach ? names.length === 0 : names.length > 0) && new Set(names).size === names.length &&
      Array.isArray(outputs) && new Set(outputs).size === outputs.length &&
      Array.isArray(policies) && new Set(policies).size === policies.length &&
      policies.every(id => !names.includes(id) && original.Resources[id]?.DeletionPolicy === "Retain" &&
        armPolicyTypes.has(original.Resources[id].Type)) &&
      names.every(id => Object.hasOwn(original.Resources, id)) && outputs.every(id => Object.hasOwn(original.Outputs ?? {}, id)),
    "SHARED_STACK_APPROVED_REMOVAL_SCOPE");
    if (detach) {
      need(outputs.length > 0 && policies.length === 0 && detach.templateSha256 === hash(original) &&
        typeof detach.sourceStackId === "string" && detach.sourceStackId !== item.physicalId &&
        detach.sourceStackId.startsWith(scopedArn(scope, item, "cloudformation", "stack/")) &&
        (!config?.deletion?.platformStackId || detach.sourceStackId === config.deletion.platformStackId) &&
        detach.outputs && typeof detach.outputs === "object" && !Array.isArray(detach.outputs) &&
        hash(outputs.slice().sort()) === hash(Object.keys(detach.outputs).sort()), "SHARED_STACK_APPROVED_IMPORT_OUTPUT_SCOPE");
      return reviewedImportRemoval(original, detach.outputs);
    }
    const target = structuredClone(original);
    for (const name of names) delete target.Resources[name];
    for (const name of outputs) delete target.Outputs[name];
    for (const id of policies) target.Resources[id].DeletionPolicy = "Delete";
    const removed = new Set(names);
    need(Object.keys(target.Resources).length > 0 && !references(target).some(name => removed.has(name)),
      "SHARED_STACK_REMAINING_REFERENCES");
    return target;
  }

  async function removeMixedStack(item, run) {
    const before = await stackProof(item);
    validateStackOwnership(item, before);
    const target = mixTarget(item, before.template);
    need(item.data.targetTemplateSha256 === hash(target), "SHARED_STACK_TEMPLATE_APPROVAL");
    await listStackImports(item, before, item.data.removeOutputNames ?? []);
    const affected = new Set(item.data.removeLogicalIds);
    const policies = new Set(item.data.deletePolicyLogicalIds ?? []);
    const retainIds = item.data.retainLogicalIds ?? [];
    need(Array.isArray(retainIds) && new Set(retainIds).size === retainIds.length &&
      retainIds.every(id => affected.has(id)), "SHARED_STACK_RETAIN_SCOPE");
    const items = approvedItems(run.inventory);
    for (const id of affected) {
      const matching = items.filter(row => row.data?.stackId === before.stackId && row.data?.logicalId === id);
      const source = before.template.Resources[id];
      const retain = retainIds.includes(id);
      const special = retain && matching[0]?.action === "delete" && source.DeletionPolicy === "Retain" &&
        retainBeforeDirectRemoval.has(source.Type) && matching[0].after?.includes(item.id);
      const ordinary = !retain && matching[0]?.action === "stack-member" && source.Type !== "AWS::RDS::DBInstance" &&
        !["Retain", "Snapshot", "RetainExceptOnCreate"].includes(source.DeletionPolicy);
      need(matching.length === 1 && matching[0].physicalId === before.bindings[id]?.physicalId && (special || ordinary),
        "SHARED_STACK_MEMBER_NOT_APPROVED");
      if (source.Type === "AWS::RDS::DBInstance") {
        const facts = await readInstance(matching[0]);
        need(facts.state === "present" && (matching[0].data.wholeInstance === true || facts.status === "available"), "SHARED_STACK_RETAINED_RDS_BINDING");
      }
    }
    for (const id of policies) {
      const entry = single(items.filter(row => row.data?.stackId === before.stackId && row.data?.logicalId === id));
      need(entry?.action === "stack-member" && entry.physicalId === before.bindings[id]?.physicalId &&
        entry.data.deletionPolicy === "Delete", "SHARED_STACK_POLICY_MEMBER_NOT_APPROVED");
    }
    const name = "techlong-remove-" + hash([run.approval ?? null, item.id]).slice(0, 32);
    const previous = await pages(item, "cloudformation", "list-change-sets", { StackName: before.stackId }, "Summaries");
    need(!previous.some(row => row.ChangeSetName !== name && (row.ExecutionStatus === "AVAILABLE" ||
      ["CREATE_PENDING", "CREATE_IN_PROGRESS"].includes(row.Status))), "SHARED_STACK_OTHER_CHANGE_SET");
    const capabilities = Object.values(target.Resources).some(row => row.Type.startsWith("AWS::IAM:")) ? ["CAPABILITY_NAMED_IAM"] : [];
    const body = JSON.stringify(canonical(target));
    need(Buffer.byteLength(body) <= 51_200, "SHARED_STACK_INLINE_TEMPLATE_LIMIT");
    const tags = (before.info.Tags ?? []).filter(tag => !tag.Key.startsWith("aws:"));
    const parameters = Object.keys(target.Parameters ?? {}).map(ParameterKey => ({ ParameterKey, UsePreviousValue: true }));
    const creation = { StackName: before.stackId, ChangeSetName: name, ClientToken: name + "-create",
      TemplateBody: body, ChangeSetType: "UPDATE", Parameters: parameters, Tags: tags, IncludeNestedStacks: false,
      ImportExistingResources: false, ...(capabilities.length ? { Capabilities: capabilities } : {}) };
    const ack = await write(item, run, "create-change-set", "cloudformation", "create-change-set", creation);
    need(ack?.Id?.startsWith(scopedArn(scope, item, "cloudformation", "changeSet/" + name + "/")) &&
      ack.StackId === before.stackId, "SHARED_STACK_CHANGE_SET_ID");
    const exact = { StackName: before.stackId, ChangeSetName: ack.Id };
    const limit = now() + 120_000;
    for (;;) {
      const result = await cfn(item, "describe-change-set", exact);
      need(result.ChangeSetId === ack.Id && result.StackId === before.stackId && !result.NextToken &&
        !result.ParentChangeSetId && !result.RootChangeSetId && !result.IncludeNestedStacks &&
        !result.ImportExistingResources && !result.DeploymentMode &&
        (!result.DeploymentConfig || (result.DeploymentConfig.Mode ?? "STANDARD") === "STANDARD" &&
          !result.DeploymentConfig.DisableRollback), "SHARED_STACK_CHANGE_SET_BINDING");
      if (result.Status === "CREATE_COMPLETE") {
        const seen = new Set();
        for (const change of result.Changes ?? []) {
          const row = change.ResourceChange;
          const id = row?.LogicalResourceId;
          const policy = retainIds.includes(id) ? row?.PolicyAction === "Retain" :
            [undefined, "Delete"].includes(row?.PolicyAction);
          const removal = affected.has(id) && row.Action === "Remove" && policy && [undefined, "False"].includes(row.Replacement);
          const policyOnly = policies.has(id) && row.Action === "Modify" && row.Replacement === "False" &&
            row.PolicyAction === undefined && hash(row.Scope ?? []) === hash(["DeletionPolicy"]) &&
            Array.isArray(row.Details) && row.Details.length > 0 && row.Details.every(detail =>
              detail.Target?.Attribute === "DeletionPolicy" &&
              [undefined, null].includes(detail.Target.Name) && [undefined, "Never"].includes(detail.Target.RequiresRecreation));
          need(change.Type === "Resource" && !seen.has(id) && (removal || policyOnly) &&
            row.ResourceType === before.bindings[id]?.type && row.PhysicalResourceId === before.bindings[id]?.physicalId,
          "SHARED_STACK_UNAPPROVED_CHANGE");
          seen.add(id);
        }
        need(result.ExecutionStatus === "AVAILABLE" && seen.size === affected.size + policies.size &&
          hash(tagMap(result.Tags)) === hash(tagMap(tags)), "SHARED_STACK_CHANGE_SET_SCOPE");
        break;
      }
      need(["CREATE_PENDING", "CREATE_IN_PROGRESS"].includes(result.Status) && now() < limit, "SHARED_STACK_CHANGE_SET_WAIT");
      await sleep(Math.min(5000, limit - now()));
    }
    const original = await cfn(item, "get-template", { ...exact, TemplateStage: "Original" });
    need(hash(typeof original.TemplateBody === "string" ? JSON.parse(original.TemplateBody) : original.TemplateBody) === hash(target),
      "SHARED_STACK_PROPOSED_TEMPLATE_MISMATCH");
    const current = await stackProof(item);
    validateStackOwnership(item, current);
    need(hash(before.info) === hash(current.info), "SHARED_STACK_CHANGED_BEFORE_EXECUTE");
    await listStackImports(item, current, item.data.removeOutputNames ?? []);
    await write(item, run, "execute-change-set", "cloudformation", "execute-change-set",
      { ...exact, ClientRequestToken: name + "-execute", DisableRollback: false });
  }

  async function readInstance(item) {
    const id = dbIdentifier(item.physicalId);
    const expected = item.data;
    const arn = scopedArn(scope, item, "rds", "db:" + id);
    if (!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(id) || !rdsId.test(expected?.dbiResourceId) ||
        expected.resourceArn !== arn || !matchesIdentifier(item, id, arn)) {
      return proof("unknown", { reason: "RDS_APPROVED_IMMUTABLE_ID_REQUIRED" });
    }
    try {
      const response = await rds(item, "describe-db-instances", { DBInstanceIdentifier: id });
      const row = single(response.DBInstances);
      if (response.Marker || row?.DBInstanceIdentifier !== id || row.DBInstanceArn !== arn ||
          row.DbiResourceId !== expected.dbiResourceId || typeof row.DeletionProtection !== "boolean" ||
          (row.MasterUserSecret?.SecretArn ?? null) !== (expected.masterSecretArn ?? null)) {
        return proof("unknown", { reason: "RDS_IMMUTABLE_ID_MISMATCH" });
      }
      return proof(row.DBInstanceStatus === "deleting" ? "pending" : "present",
        { identifier: id, status: row.DBInstanceStatus, dbiResourceId: row.DbiResourceId, deletionProtection: row.DeletionProtection });
    } catch (error) {
      if (["DBInstanceNotFound", "DBInstanceNotFoundFault"].includes(codeOf(error))) return proof("absent", { identifier: id });
      throw error;
    }
  }

  async function automatedBackups(item, dbiResourceId) {
    return pages(item, "rds", "describe-db-instance-automated-backups", { DbiResourceId: dbiResourceId },
      "DBInstanceAutomatedBackups", "Marker", automatedBackupNotFound);
  }

  async function verifyAutomaticBackupScope(item, run, { dbiResourceId, identifier }) {
    const approved = approvedItems(run.approvedInventory ?? run.inventory).filter(row => row.region === item.region &&
      row.data?.dbiResourceId === dbiResourceId && row.data.dbInstanceIdentifier === identifier);
    const [backups, snapshots] = await Promise.all([
      automatedBackups(item, dbiResourceId),
      pages(item, "rds", "describe-db-snapshots", { DBInstanceIdentifier: identifier, SnapshotType: "automated" },
        "DBSnapshots", "Marker"),
    ]);
    // DeleteDBInstance can remove these resources even when no explicit backup deletion is sent.
    need(new Set(backups.map(row => row.DBInstanceAutomatedBackupsArn)).size === backups.length && backups.every(row => {
      const arn = row.DBInstanceAutomatedBackupsArn;
      return row.DbiResourceId === dbiResourceId && row.DBInstanceIdentifier === identifier &&
        arn?.startsWith(scopedArn(scope, item, "rds", "auto-backup:")) &&
        single(approved.filter(target => target.kind === "rds-automated-backup" && target.action === "delete" &&
          target.physicalId === arn && target.data.backupArn === arn));
    }), "RDS_AUTOMATED_BACKUP_OUTSIDE_APPROVAL");
    need(new Set(snapshots.map(row => row.DBSnapshotArn)).size === snapshots.length && snapshots.every(row => {
      const id = row.DBSnapshotIdentifier;
      const arn = row.DBSnapshotArn;
      return row.DbiResourceId === dbiResourceId && row.DBInstanceIdentifier === identifier &&
        typeof id === "string" && arn === scopedArn(scope, item, "rds", "snapshot:" + id) &&
        row.SnapshotType === "automated" && typeof row.SnapshotCreateTime === "string" &&
        single(approved.filter(target => target.kind === "rds-snapshot" && ["delete", "stack-member"].includes(target.action) &&
          matchesIdentifier(target, id, arn) && target.data.snapshotArn === arn && target.data.snapshotType === "automated" &&
          target.data.snapshotCreateTime === row.SnapshotCreateTime));
    }), "RDS_AUTOMATED_SNAPSHOT_OUTSIDE_APPROVAL");
  }

  async function removeRdsInstance(item, run) {
    const details = item.data;
    if (details?.stackId && details.logicalId) {
      const owner = await stackProof(item);
      need(owner.state === "absent" || owner.state === "present" &&
        !Object.hasOwn(owner.bindings, details.logicalId) && !Object.hasOwn(owner.template.Resources, details.logicalId),
      "RDS_CLOUDFORMATION_OWNER_STILL_PRESENT");
    }
    const development = details.wholeInstance === true;
    const deletable = facts => facts.status === "available" || development &&
      ["failed", "incompatible-restore", "incompatible-network", "incompatible-parameters", "storage-full", "stopped"].includes(facts.status);
    let facts = await readInstance(item);
    if (development) {
      for (let poll = 0; facts.state === "present" && !deletable(facts) && poll < 120; poll++) {
        await sleep(5000);
        facts = await readInstance(item);
      }
    }
    need(facts.state === "present" && deletable(facts), "RDS_NOT_READY");
    const retain = details.snapshotDisposition === "retain";
    need((retain || details.snapshotDisposition === "delete") && typeof details.deleteAutomatedBackups === "boolean" &&
      (!retain || /^[A-Za-z](?:[A-Za-z0-9-]{0,253}[A-Za-z0-9])?$/.test(details.finalSnapshotIdentifier ?? "") &&
        !details.finalSnapshotIdentifier.includes("--")) &&
      (retain || details.finalSnapshotIdentifier === undefined), "RDS_BACKUP_DISPOSITION_UNAPPROVED");
    if (retain) {
      const id = details.finalSnapshotIdentifier;
      const final = await readSnapshot({ ...item, physicalId: id, data: {
        snapshotArn: scopedArn(scope, item, "rds", "snapshot:" + id), dbiResourceId: facts.dbiResourceId,
        dbInstanceIdentifier: facts.identifier, prospective: true,
      } });
      need(final.state === "absent", "RDS_FINAL_SNAPSHOT_NAME_OCCUPIED");
    }
    if (facts.deletionProtection) {
      await run.verifyRetirementDatabase?.(item);
      need((item.observation?.deletionProtection ?? details.deletionProtection) === true, "RDS_PROTECTION_CHANGED_SINCE_PREVIEW");
      if (details.deleteAutomatedBackups) await verifyAutomaticBackupScope(item, run, facts);
      await write(item, run, "disable-deletion-protection", "rds", "modify-db-instance",
        { DBInstanceIdentifier: facts.identifier, DeletionProtection: false, ApplyImmediately: true });
      const limit = now() + (development ? 600_000 : 90_000);
      for (;;) {
        facts = await readInstance(item);
        need(facts.state === "present" && now() < limit, "RDS_PROTECTION_READBACK");
        if (deletable(facts) && !facts.deletionProtection) break;
        await sleep(Math.min(5000, limit - now()));
      }
    }
    await run.verifyRetirementDatabase?.(item);
    if (details.deleteAutomatedBackups) await verifyAutomaticBackupScope(item, run, facts);
    const receipt = await write(item, run, "delete-db-instance", "rds", "delete-db-instance", {
      DBInstanceIdentifier: facts.identifier,
      DeleteAutomatedBackups: details.deleteAutomatedBackups,
      SkipFinalSnapshot: !retain,
      ...(retain ? { FinalDBSnapshotIdentifier: details.finalSnapshotIdentifier } : {}),
    });
    need(receipt?.DBInstance?.DbiResourceId === facts.dbiResourceId &&
      receipt.DBInstance.DBInstanceIdentifier === facts.identifier && receipt.DBInstance.DBInstanceArn === details.resourceArn,
    "RDS_DELETE_ACK_UNCONFIRMED");
  }

  async function readSnapshot(item) {
    const id = snapshotIdentifier(item.physicalId);
    const data = item.data;
    const copiedFrom = data?.sourceSnapshotArn;
    const copied = typeof copiedFrom === "string" && new RegExp("^arn:aws:rds:[a-z0-9-]+:" +
      scope.account + ":snapshot:[A-Za-z0-9:-]+$").test(copiedFrom) && rdsId.test(data?.sourceDatabaseResourceId);
    if (!id || data?.snapshotArn !== scopedArn(scope, item, "rds", "snapshot:" + id) ||
      !matchesIdentifier(item, id, data.snapshotArn) ||
      (!rdsId.test(data.dbiResourceId) && !copied)) {
      return proof("unknown", { reason: "RDS_SNAPSHOT_APPROVED_ID_REQUIRED" });
    }
    try {
      const response = await rds(item, "describe-db-snapshots", { DBSnapshotIdentifier: id });
      const row = single(response.DBSnapshots);
      const provenance = data.prospective === true ? ["manual", "final"].includes(row?.SnapshotType) :
        row?.SnapshotType === data.snapshotType && row?.SnapshotCreateTime === data.snapshotCreateTime;
      const sourceMatches = data.dbiResourceId ? row?.DbiResourceId === data.dbiResourceId :
        copied && !row?.DbiResourceId && row?.SourceDBSnapshotIdentifier === copiedFrom;
      if (response.Marker || row?.DBSnapshotIdentifier !== id || row.DBSnapshotArn !== data.snapshotArn ||
          !sourceMatches || (copied && row.SourceDBSnapshotIdentifier !== copiedFrom) ||
          row.DBInstanceIdentifier !== data.dbInstanceIdentifier ||
          !provenance) {
        return proof("unknown", { reason: "RDS_SNAPSHOT_BINDING_MISMATCH" });
      }
      return proof(row.Status === "available" ? "present" : "pending",
        { identifier: id, status: row.Status, snapshotType: row.SnapshotType });
    } catch (error) {
      if (["DBSnapshotNotFound", "DBSnapshotNotFoundFault"].includes(codeOf(error))) return proof("absent", { identifier: id });
      throw error;
    }
  }

  async function readAutomatedBackup(item) {
    const data = item.data;
    if (!data?.backupArn?.startsWith(scopedArn(scope, item, "rds", "auto-backup:")) ||
        data.backupArn !== item.physicalId || !rdsId.test(data.dbiResourceId)) {
      return proof("unknown", { reason: "RDS_AUTOMATED_BACKUP_APPROVED_ID_REQUIRED" });
    }
    const rows = await automatedBackups(item, data.dbiResourceId);
    const matches = rows.filter(row => row.DBInstanceAutomatedBackupsArn === data.backupArn);
    if (matches.length === 0) return proof("absent", { arn: data.backupArn });
    const row = single(matches);
    if (row?.DbiResourceId !== data.dbiResourceId || row.DBInstanceIdentifier !== data.dbInstanceIdentifier) {
      return proof("unknown", { reason: "RDS_AUTOMATED_BACKUP_BINDING_MISMATCH" });
    }
    return proof(row.Status === "deleting" ? "pending" : "present", { arn: data.backupArn, status: row.Status });
  }

  async function readRdsGroup(item) {
    const group = groups[item.kind];
    const identifier = item.physicalId.split(group.arnKind).at(-1);
    const intendedArn = scopedArn(scope, item, "rds", group.arnKind + identifier);
    if (!/^[a-z][a-z0-9.-]{0,254}$/.test(identifier) || identifier.startsWith("default.") ||
        !matchesIdentifier(item, identifier, intendedArn)) {
      return proof("unknown", { reason: "RDS_GROUP_IDENTIFIER" });
    }
    try {
      const response = await rds(item, "describe-" + group.suffix + "s", { [group.key]: identifier });
      const row = single(response[group.rows]);
      if (response.Marker || row?.[group.key] !== identifier || row[group.arn] !== intendedArn) {
        return proof("unknown", { reason: "RDS_GROUP_BINDING_MISMATCH" });
      }
      return proof("present", { identifier, arn: intendedArn });
    } catch (error) {
      if (group.notFound.has(codeOf(error))) return proof("absent", { identifier, arn: intendedArn });
      throw error;
    }
  }

  async function removeRdsGroup(item, run) {
    const group = groups[item.kind];
    if (item.data?.stackId && item.data.logicalId) {
      const owner = await stackProof(item);
      need(owner.state === "absent" || owner.state === "present" &&
        !Object.hasOwn(owner.bindings, item.data.logicalId) && !Object.hasOwn(owner.template.Resources, item.data.logicalId),
      "RDS_GROUP_CLOUDFORMATION_OWNER_STILL_PRESENT");
    }
    const current = await readRdsGroup(item);
    need(current.state === "present", "RDS_GROUP_NOT_VERIFIED");
    const instances = await pages(item, "rds", "describe-db-instances", {}, "DBInstances", "Marker");
    const consumers = item.kind === "rds-subnet-group"
      ? instances.filter(row => row.DBSubnetGroup?.DBSubnetGroupName === current.identifier)
      : instances.filter(row => row.DBParameterGroups?.some(bound => bound.DBParameterGroupName === current.identifier));
    if (item.kind === "rds-subnet-group") {
      const clusters = await pages(item, "rds", "describe-db-clusters", {}, "DBClusters", "Marker");
      consumers.push(...clusters.filter(row => row.DBSubnetGroup === current.identifier));
    }
    need(!consumers.length, "RDS_GROUP_IN_USE");
    const action = "delete-" + group.suffix;
    return write(item, run, action, "rds", action, { [group.key]: current.identifier });
  }

  async function observeCurrent(item) {
    const { kind, action } = item;
    if (kind === "stack" || kind === "stack-change") {
      const current = await stackProof(item);
      if (current.state !== "present") return current;
      if (kind === "stack-change") {
        const detach = item.data?.detachImports;
        const target = current.templateSha256 === item.data?.targetTemplateSha256 &&
          item.data.removeLogicalIds.every(id => !Object.hasOwn(current.bindings, id)) &&
          Object.entries(item.data.resourceBindings).every(([id, before]) => item.data.removeLogicalIds.includes(id) ||
            current.bindings[id]?.physicalId === before.physicalId && current.bindings[id]?.type === before.type) &&
          (!detach || current.roleArn === item.data.roleArn && (current.info.Outputs ?? []).every(
            row => !Object.hasOwn(detach.outputs, row.OutputKey)));
        if (target) return proof("detached", { stackId: current.stackId, templateSha256: current.templateSha256 });
      }
      return proof("present", { stackId: current.stackId, templateSha256: current.templateSha256, status: current.info.StackStatus });
    }
    if (kind === "rds-instance") return readInstance(item);
    if (kind === "rds-snapshot") return readSnapshot(item);
    if (kind === "rds-automated-backup") return readAutomatedBackup(item);
    if (Object.hasOwn(groups, kind)) return readRdsGroup(item);
    if (action === "stack-member") {
      const state = await stackProof(item);
      if (state.state === "present") {
        const actual = state.bindings[item.data?.logicalId];
        if (actual?.physicalId === item.physicalId && actual.type === item.data.resourceType) {
          return proof("present", { physicalId: item.physicalId });
        }
      }
      if (state.state !== "pending" && item.data?.deletionPolicy === "Delete") {
        const target = ownerStackTarget(item, item.data.stackId);
        const row = (await cfn(target, "describe-stack-resource", { StackName: item.data.stackId,
          LogicalResourceId: item.data.logicalId })).StackResourceDetail;
        if (row?.StackId === item.data.stackId && row.LogicalResourceId === item.data.logicalId &&
            row.PhysicalResourceId === item.physicalId && row.ResourceType === item.data.resourceType &&
            row.ResourceStatus === "DELETE_COMPLETE") {
          return proof("absent", { physicalId: item.physicalId, source: "CLOUDFORMATION_EXACT_DELETE_COMPLETE" });
        }
      }
      // An empty stack or disappeared logical ID could also indicate a Retain policy.
      return proof(state.state === "pending" ? "pending" : "unknown", { reason: "INDEPENDENT_SERVICE_READ_REQUIRED" });
    }
    return proof("unknown", { reason: "NO_EXACT_RESOURCE_ADAPTER" });
  }

  async function observe(item) {
    try { return await observeCurrent(item); }
    catch (error) {
      return proof("unknown", { reason: "PROVIDER_RESOURCE_READ_UNCONFIRMED", providerCode: codeOf(error) });
    }
  }

  async function remove(item, run) {
    if (item.kind === "stack" && item.action === "delete") return removeStack(item, run);
    if (item.kind === "stack-change" && item.action === "remove-from-stack") return removeMixedStack(item, run);
    if (item.kind === "rds-instance" && item.action === "delete") return removeRdsInstance(item, run);
    if (Object.hasOwn(groups, item.kind) && item.action === "delete") return removeRdsGroup(item, run);
    if (item.kind === "rds-snapshot" && item.action === "delete") {
      const snapshot = await readSnapshot(item);
      need(snapshot.state === "present" && snapshot.status === "available" && snapshot.snapshotType === "manual",
        "RDS_SNAPSHOT_NOT_DELETABLE");
      return write(item, run, "delete-db-snapshot", "rds", "delete-db-snapshot", { DBSnapshotIdentifier: snapshot.identifier });
    }
    if (item.kind === "rds-automated-backup" && item.action === "delete") {
      const backup = await readAutomatedBackup(item);
      need(backup.state === "present" && backup.status === "retained", "RDS_AUTOMATED_BACKUP_NOT_RETAINED");
      return write(item, run, "delete-db-instance-automated-backup", "rds", "delete-db-instance-automated-backup",
        { DBInstanceAutomatedBackupsArn: backup.arn });
    }
    throw Error("PLATFORM_DELETE_RESOURCE_OPERATION_UNAVAILABLE");
  }

  return { observe, remove, stackProof };
}
