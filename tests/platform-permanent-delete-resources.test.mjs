import assert from "node:assert/strict";
import test from "node:test";
import { hash } from "../ops/temporary-idle/environment-cfn.mjs";
import { createPlatformDeleteResources } from "../ops/platform-hosting-deploy-v1/platform-delete-resources.mjs";

const scope = { partition: "aws", account: "402010193138", region: "ca-central-1" };
const arn = (service, suffix) => `arn:aws:${service}:${scope.region}:${scope.account}:${suffix}`;
const failure = (providerCode, providerDetail) => Object.assign(Error("AWS_REQUEST_UNCONFIRMED"), { providerCode, providerDetail });
const stackId = arn("cloudformation", "stack/platform-permanent-synthetic/12345678-1234-4321-abcd-123456789012");
const roleArn = "arn:aws:iam::" + scope.account + ":role/synthetic-operator";
const template = {
  Resources: {
    Platform: { Type: "AWS::S3::Bucket" },
    External: { Type: "AWS::EC2::VPC" },
  },
  Outputs: {
    Published: { Value: { Ref: "Platform" }, Export: { Name: "synthetic-platform-output" } },
  },
};
const resourceBindings = {
  Platform: { type: "AWS::S3::Bucket", physicalId: "synthetic-permanent-bucket" },
  External: { type: "AWS::EC2::VPC", physicalId: "vpc-12345678" },
};

function fixture() {
  const log = [];
  const writes = [];
  const current = {
    db: {
      DBInstanceIdentifier: "synthetic-pg16", DBInstanceArn: arn("rds", "db:synthetic-pg16"),
      DbiResourceId: "db-" + "A".repeat(24), DBInstanceStatus: "available", DeletionProtection: true,
    },
    backups: [], snapshots: [],
    stack: {
      StackId: stackId, StackStatus: "CREATE_COMPLETE", RoleARN: roleArn, EnableTerminationProtection: false,
      Tags: [{ Key: "Environment", Value: "synthetic-only" }],
      Outputs: [{ OutputKey: "Published", ExportName: "synthetic-platform-output" }],
    },
    template: structuredClone(template), bindings: structuredClone(resourceBindings), imports: [], changeSet: null,
  };
  const request = async (service, operation, input, region) => {
    assert.equal(region, scope.region);
    log.push({ service, operation, input });
    if (service === "rds") {
      if (operation === "describe-db-instance-automated-backups") {
        assert.equal(input.DbiResourceId, "db-" + "A".repeat(24));
        if (current.backups === null || input.Marker) throw failure("DBInstanceAutomatedBackupNotFound");
        return { DBInstanceAutomatedBackups: structuredClone(current.backups), Marker: current.backupMarker };
      }
      if (operation === "describe-db-snapshots" && input.SnapshotType === "automated") {
        assert.deepEqual(input, { DBInstanceIdentifier: "synthetic-pg16", SnapshotType: "automated" });
        return { DBSnapshots: structuredClone(current.snapshots) };
      }
      assert.equal(input.DBInstanceIdentifier, "synthetic-pg16");
      switch (operation) {
        case "describe-db-instances":
          if (!current.db) throw failure("DBInstanceNotFound");
          return { DBInstances: [structuredClone(current.db)] };
        case "modify-db-instance":
          assert.equal(input.DeletionProtection, false);
          current.db.DeletionProtection = false;
          current.afterUnprotect?.();
          return {};
        case "delete-db-instance":
          assert.equal(current.db.DeletionProtection, false);
          current.db.DBInstanceStatus = "deleting";
          return current.deleteReceipt ?? { DBInstance: structuredClone(current.db) };
      }
    }
    assert.equal(service, "cloudformation");
    if (input.StackName === current.nested?.StackId && current.nested) {
      if (operation === "describe-stacks") return { Stacks: [current.nested] };
      if (operation === "get-template") return { TemplateBody: current.nestedTemplate };
      if (operation === "list-stack-resources") {
        return { StackResourceSummaries: [{ LogicalResourceId: "Volume", ResourceType: "AWS::EC2::Volume",
          PhysicalResourceId: current.nestedVolume, ResourceStatus: "CREATE_COMPLETE" }] };
      }
      throw Error("UNEXPECTED_NESTED_PROVIDER_OPERATION");
    }
    if (operation !== "list-imports") assert.equal(input.StackName, stackId);
    switch (operation) {
      case "describe-stacks":
        if (!current.stack) throw failure("ValidationError", "Stack with id " + stackId + " does not exist");
        return { Stacks: [structuredClone(current.stack)] };
      case "describe-stack-resource":
        return { StackResourceDetail: current.resourceDetail };
      case "get-template":
        return { TemplateBody: input.ChangeSetName ? current.changeSet.template : current.template };
      case "list-stack-resources": {
        const rows = Object.entries(current.bindings).map(([LogicalResourceId, row]) => ({
          LogicalResourceId, ResourceType: row.type, PhysicalResourceId: row.physicalId, ResourceStatus: "CREATE_COMPLETE",
        }));
        const first = rows.length > 1 && !input.NextToken;
        return first ? { StackResourceSummaries: [rows[0]], NextToken: "next" } :
          { StackResourceSummaries: input.NextToken ? rows.slice(1) : rows };
      }
      case "list-imports":
        assert.equal(input.ExportName, "synthetic-platform-output");
        return { Imports: current.imports };
      case "delete-stack":
        assert.equal(current.stack.EnableTerminationProtection, false);
        current.stack.StackStatus = "DELETE_IN_PROGRESS";
        return {};
      case "update-termination-protection":
        assert.equal(input.EnableTerminationProtection, false);
        current.stack.EnableTerminationProtection = false;
        return {};
      case "list-change-sets":
        return { Summaries: [] };
      case "create-change-set": {
        const Id = arn("cloudformation", "changeSet/" + input.ChangeSetName + "/12dddddd-1234-4321-abcd-123456789012");
        current.changeSet = { Id, template: JSON.parse(input.TemplateBody) };
        return { Id, StackId: stackId };
      }
      case "describe-change-set":
        return {
          StackId: stackId, ChangeSetId: current.changeSet.Id, Status: "CREATE_COMPLETE", ExecutionStatus: "AVAILABLE",
          Tags: current.stack.Tags,
          Changes: Object.entries(current.template.Resources).flatMap(([id, resource]) => {
            const after = current.changeSet.template.Resources[id];
            const binding = { LogicalResourceId: current.unexpectedChange ? "External" : id,
              ResourceType: current.bindings[id].type, PhysicalResourceId: current.bindings[id].physicalId };
            if (!after) return [{ Type: "Resource", ResourceChange: { ...binding, Action: "Remove",
              ...(resource.DeletionPolicy === "Retain" ? { PolicyAction: "Retain" } : {}) } }];
            if (resource.DeletionPolicy !== after.DeletionPolicy) return [{ Type: "Resource", ResourceChange: {
              ...binding, Action: "Modify", Replacement: "False", Scope: ["DeletionPolicy"],
              Details: [{ Target: { Attribute: "DeletionPolicy", RequiresRecreation: "Never" } }],
            } }];
            return [];
          }),
        };
      case "execute-change-set":
        assert.equal(input.ChangeSetName, current.changeSet.Id);
        current.template = current.changeSet.template;
        current.bindings = Object.fromEntries(Object.entries(current.bindings).filter(([id]) => Object.hasOwn(current.template.Resources, id)));
        current.stack.Outputs = current.stack.Outputs.filter(output => Object.hasOwn(current.template.Outputs, output.OutputKey));
        return {};
      default:
        throw Error("UNEXPECTED_PROVIDER_OPERATION");
    }
  };
  const provider = createPlatformDeleteResources({ scope, request });
  const run = {
    inventory: [], approval: "a".repeat(64),
    async writeOnce(key, input, operation) {
      assert.ok(writes.every(row => row.key !== key));
      writes.push({ key, input });
      return operation();
    },
  };
  const row = (id, kind, action, physicalId, data) => ({ id, kind, action, physicalId, data, region: scope.region });
  const db = row("rds", "rds-instance", "delete", current.db.DBInstanceIdentifier, {
    dbiResourceId: current.db.DbiResourceId, resourceArn: current.db.DBInstanceArn, deletionProtection: true,
    snapshotDisposition: "delete", deleteAutomatedBackups: true,
  });
  const whole = row("stack", "stack", "delete", stackId, {
    stackId, roleArn, templateSha256: hash(template), resourceBindings,
  });
  const mixed = row("mixed", "stack-change", "remove-from-stack", stackId, {
    ...whole.data, removeLogicalIds: ["Platform"], removeOutputNames: ["Published"],
    targetTemplateSha256: hash({ Resources: { External: template.Resources.External }, Outputs: {} }),
  });
  run.inventory = Object.entries(resourceBindings).map(([logicalId, member]) => row(logicalId, "bucket", "stack-member",
    member.physicalId, { stackId, logicalId, resourceType: member.type }));
  return { provider, run, current, log, writes, db, whole, mixed };
}

test("RDS removes approved protection and submits exact delete once; only typed absence closes the item", async () => {
  const { provider, run, current, writes, db } = fixture();
  assert.equal((await provider.observe(db)).state, "present");
  delete db.data.deletionProtection;
  const checked = [];
  await provider.remove({ ...db, observation: { deletionProtection: true } }, {
    ...run, verifyRetirementDatabase: async target => { checked.push([target.id, current.db.DeletionProtection]); },
  });
  assert.deepEqual(checked, [["rds", true], ["rds", false]]);
  assert.deepEqual(writes.map(row => row.key), ["rds/disable-deletion-protection", "rds/delete-db-instance"]);
  assert.deepEqual(writes[1].input, { DBInstanceIdentifier: "synthetic-pg16", DeleteAutomatedBackups: true, SkipFinalSnapshot: true });
  assert.equal((await provider.observe(db)).state, "pending");
  current.db = null;
  assert.equal((await provider.observe(db)).state, "absent");
});

test("an unbound RDS delete receipt leaves the independently observed operation pending", async () => {
  const { provider, run, current, writes, db } = fixture();
  current.db.DeletionProtection = false;
  current.deleteReceipt = { DBInstance: { ...current.db, DbiResourceId: "db-" + "B".repeat(24) } };
  await assert.rejects(provider.remove(db, run), /RDS_DELETE_ACK_UNCONFIRMED/);
  assert.deepEqual(writes.map(row => row.key), ["rds/delete-db-instance"]);
  assert.equal((await provider.observe(db)).state, "pending");
});

test("RDS rejects automatic backups and snapshots outside the approved cascade before disabling protection", async () => {
  const { provider, run, current, writes, db } = fixture();
  const backupArn = arn("rds", "auto-backup:ab-approved");
  const backup = {
    id: "backup", kind: "rds-automated-backup", action: "delete", region: scope.region, physicalId: backupArn,
    data: { backupArn, dbiResourceId: current.db.DbiResourceId, dbInstanceIdentifier: db.physicalId },
  };
  const snapshotId = "rds:synthetic-pg16-2026-12-01";
  const snapshotArn = arn("rds", "snapshot:" + snapshotId);
  const snapshotCreateTime = "2026-12-01T00:00:00.000Z";
  const snapshot = {
    id: "snapshot", kind: "rds-snapshot", action: "stack-member", region: scope.region, physicalId: snapshotId,
    data: { ...backup.data, snapshotArn, snapshotType: "automated", snapshotCreateTime },
  };
  current.backups = [{ DBInstanceAutomatedBackupsArn: backupArn, DbiResourceId: current.db.DbiResourceId,
    DBInstanceIdentifier: db.physicalId }];
  current.snapshots = [{ DBSnapshotIdentifier: snapshotId, DBSnapshotArn: snapshotArn, SnapshotType: "automated",
    SnapshotCreateTime: snapshotCreateTime, DbiResourceId: current.db.DbiResourceId, DBInstanceIdentifier: db.physicalId }];
  run.inventory.push(backup, snapshot);
  const approved = { ...run, approvedInventory: { objects: [] } };
  await assert.rejects(provider.remove(db, approved), /RDS_AUTOMATED_BACKUP_OUTSIDE_APPROVAL/);
  approved.approvedInventory.objects.push(backup);
  await assert.rejects(provider.remove(db, approved), /RDS_AUTOMATED_SNAPSHOT_OUTSIDE_APPROVAL/);
  assert.equal(writes.length, 0);
  approved.approvedInventory.objects.push(snapshot);
  await provider.remove(db, approved);
  assert.deepEqual(writes.map(row => row.key), ["rds/disable-deletion-protection", "rds/delete-db-instance"]);
});

test("RDS rechecks automatic backups after releasing protection and rejects an incomplete paginated read", async () => {
  const { provider, run, current, writes, db } = fixture();
  current.backupMarker = "another-page";
  await assert.rejects(provider.remove(db, run), { providerCode: "DBInstanceAutomatedBackupNotFound" });
  assert.equal(writes.length, 0);
  current.backupMarker = undefined;
  current.backups = null;
  const backupArn = arn("rds", "auto-backup:ab-later");
  const backup = { kind: "rds-automated-backup", region: scope.region, physicalId: backupArn,
    data: { backupArn, dbiResourceId: current.db.DbiResourceId, dbInstanceIdentifier: db.physicalId } };
  assert.equal((await provider.observe(backup)).state, "absent");
  current.afterUnprotect = () => { current.backups = [{ DBInstanceAutomatedBackupsArn: backupArn,
    DbiResourceId: current.db.DbiResourceId, DBInstanceIdentifier: db.physicalId }]; };
  await assert.rejects(provider.remove(db, run), /RDS_AUTOMATED_BACKUP_OUTSIDE_APPROVAL/);
  assert.deepEqual(writes.map(row => row.key), ["rds/disable-deletion-protection"]);
});

test("a cross-region snapshot missing its raw DBI is bound by the exact same-account source snapshot ARN", async () => {
  const destination = "us-east-1";
  const snapshotArn = `arn:aws:rds:${destination}:${scope.account}:snapshot:copy-20261201`;
  const inheritedFrom = arn("rds", "snapshot:manual-original");
  let source = inheritedFrom;
  let removed = false;
  const request = async (service, action, input, region) => {
    assert.equal(service, "rds");
    assert.equal(region, destination);
    assert.deepEqual(input, { DBSnapshotIdentifier: "copy-20261201" });
    if (action === "delete-db-snapshot") {
      removed = true;
      return {};
    }
    if (removed) throw failure("DBSnapshotNotFound");
    return { DBSnapshots: [{ DBSnapshotIdentifier: "copy-20261201", DBSnapshotArn: snapshotArn,
      SnapshotType: "manual", SnapshotCreateTime: "2026-12-01", SourceDBSnapshotIdentifier: source,
      DBInstanceIdentifier: "synthetic-pg16", Status: "available" }] };
  };
  const item = { id: "rds/cross-region-copy", kind: "rds-snapshot", action: "delete", region: destination,
    physicalId: "copy-20261201", data: { snapshotArn, sourceSnapshotArn: inheritedFrom,
      sourceDatabaseResourceId: "db-" + "A".repeat(24), snapshotType: "manual", snapshotCreateTime: "2026-12-01",
      dbInstanceIdentifier: "synthetic-pg16" } };
  const { observe, remove } = createPlatformDeleteResources({ scope, request });
  source = arn("rds", "snapshot:other");
  assert.equal((await observe(item)).state, "unknown");
  source = inheritedFrom;
  await remove(item, { writeOnce: async (key, params, effect) => effect() });
  assert.equal((await observe(item)).state, "absent");
});

test("RDS name reuse, changed protection and unsigned snapshot disposition stop before writes", async () => {
  const { provider, run, current, writes, db } = fixture();
  const original = current.db.DbiResourceId;
  current.db.DbiResourceId = "db-" + "B".repeat(24);
  assert.equal((await provider.observe(db)).state, "unknown");
  await assert.rejects(provider.remove(db, run), /RDS_NOT_READY/);
  current.db.DbiResourceId = original;
  current.db.MasterUserSecret = { SecretArn: arn("secretsmanager", "secret:synthetic-unapproved") };
  assert.equal((await provider.observe(db)).state, "unknown");
  await assert.rejects(provider.remove(db, run), /RDS_NOT_READY/);
  delete current.db.MasterUserSecret;
  await assert.rejects(provider.remove({ ...db, data: { ...db.data, deletionProtection: false } }, run), /PROTECTION_CHANGED/);
  await assert.rejects(provider.remove({ ...db, data: { ...db.data, snapshotDisposition: "retain" } }, run), /BACKUP_DISPOSITION/);
  assert.equal(writes.length, 0);
});

test("dedicated stack requires every physical member and zero live importers, then independently reads deletion", async () => {
  const { provider, run, current, log, writes, whole } = fixture();
  current.imports = ["outside-live-stack"];
  await assert.rejects(provider.remove(whole, run), /EXPORT_IN_USE/);
  current.imports = [];
  await assert.rejects(provider.remove(whole, { ...run, inventory: run.inventory.slice(0, 1) }), /MEMBER_NOT_APPROVED/);
  assert.equal(writes.length, 0);
  await provider.remove(whole, run);
  assert.equal(writes.length, 1);
  assert.ok(log.some(row => row.operation === "list-stack-resources" && row.input.NextToken === "next"));
  assert.equal((await provider.observe(whole)).state, "pending");
  current.stack = null;
  assert.equal((await provider.observe(whole)).state, "absent");
});

test("protected stack needs explicit approval to release protection before exact native delete", async () => {
  const { provider, run, current, writes, whole } = fixture();
  current.stack.EnableTerminationProtection = true;
  await assert.rejects(provider.remove(whole, run), /STACK_TERMINATION_PROTECTED/);
  assert.equal(writes.length, 0);
  whole.data.disableTerminationProtection = true;
  await provider.remove(whole, run);
  assert.equal((await provider.observe(whole)).state, "pending");
  assert.deepEqual(writes.map(row => row.key), ["stack/unprotect-stack", "stack/delete-stack"]);
  assert.deepEqual(writes[0].input, { StackName: stackId, EnableTerminationProtection: false });
  assert.equal(writes[1].input.StackName, stackId);
});

test("dedicated stack waits for the exact ECS cluster to be empty before submitting deletion", async () => {
  const clusterName = "synthetic-cell";
  const clusterArn = arn("ecs", "cluster/" + clusterName);
  const clusterTemplate = { Resources: { CellCluster: { Type: "AWS::ECS::Cluster" } } };
  const bindings = { CellCluster: { physicalId: clusterName, type: "AWS::ECS::Cluster" } };
  const stack = { id: stackId, kind: "stack", action: "delete", physicalId: stackId, region: scope.region,
    data: { stackId, roleArn, templateSha256: hash(clusterTemplate), resourceBindings: bindings } };
  const member = { id: clusterArn, kind: "ecs-cluster", action: "stack-member", physicalId: clusterName, region: scope.region,
    data: { stackId, logicalId: "CellCluster", resourceType: "AWS::ECS::Cluster", clusterArn }, after: [stackId] };
  const cluster = { clusterArn, status: "ACTIVE", registeredContainerInstancesCount: 1, runningTasksCount: 0,
    pendingTasksCount: 0, activeServicesCount: 0 };
  let deletes = 0;
  const adapter = createPlatformDeleteResources({ scope, request: async (service, operation, input) => {
    if (operation === "describe-clusters") {
      assert.equal(service, "ecs");
      assert.deepEqual(input, { clusters: [clusterArn] });
      return { clusters: [{ ...cluster }], failures: [] };
    }
    assert.equal(service, "cloudformation");
    assert.equal(input.StackName, stackId);
    if (operation === "describe-stacks") return { Stacks: [{ StackId: stackId, StackStatus: "UPDATE_COMPLETE", RoleARN: roleArn }] };
    if (operation === "get-template") return { TemplateBody: clusterTemplate };
    if (operation === "list-stack-resources") return { StackResourceSummaries: [{ LogicalResourceId: "CellCluster",
      PhysicalResourceId: clusterName, ResourceType: "AWS::ECS::Cluster", ResourceStatus: "CREATE_COMPLETE" }] };
    assert.equal(operation, "delete-stack");
    deletes++;
    return {};
  } });
  const run = { inventory: [stack, member], writeOnce: (_key, _input, effect) => effect() };
  await assert.rejects(adapter.remove(stack, run), /STACK_ECS_CLUSTER_NOT_DRAINED/);
  cluster.registeredContainerInstancesCount = 0;
  cluster.pendingTasksCount = 1;
  await assert.rejects(adapter.remove(stack, run), /STACK_ECS_CLUSTER_NOT_DRAINED/);
  assert.equal(deletes, 0);
  cluster.pendingTasksCount = 0;
  await adapter.remove(stack, run);
  assert.equal(deletes, 1);
});

test("dedicated stack refuses an implicit retain or snapshot disposition before deleting", async () => {
  const { provider, run, current, writes, whole } = fixture();
  for (const policy of ["Retain", "RetainExceptOnCreate", "Snapshot"]) {
    current.template.Resources.Platform.DeletionPolicy = policy;
    whole.data.templateSha256 = hash(current.template);
    await assert.rejects(provider.remove(whole, run), /STACK_MEMBER_DISPOSITION_UNAPPROVED/);
  }
  assert.equal(writes.length, 0);
});

test("global stack member independently reads the exact deletion result in its owner's region", async () => {
  const { provider, run, current, log } = fixture();
  const bucket = { ...run.inventory[0], region: "us-east-1", data: {
    ...run.inventory[0].data, deletionPolicy: "Delete",
  } };
  assert.equal((await provider.observe(bucket)).state, "present");
  current.stack = null;
  current.resourceDetail = { StackId: stackId, LogicalResourceId: bucket.data.logicalId, PhysicalResourceId: bucket.physicalId,
    ResourceType: bucket.data.resourceType, ResourceStatus: "DELETE_SKIPPED" };
  assert.equal((await provider.observe(bucket)).state, "unknown");
  current.resourceDetail.ResourceStatus = "DELETE_COMPLETE";
  current.resourceDetail.PhysicalResourceId = "another-bucket";
  assert.equal((await provider.observe(bucket)).state, "unknown");
  current.resourceDetail.PhysicalResourceId = bucket.physicalId;
  assert.equal((await provider.observe(bucket)).state, "absent");
  assert.ok(log.some(row => row.operation === "describe-stack-resource" && row.input.StackName === stackId));
});

test("deletion of a parent checks its covered nested stack and every nested physical member first", async () => {
  const { provider, run, current, writes, whole } = fixture();
  const nestedId = arn("cloudformation", "stack/nested-synthetic/87654321-1234-4321-abcd-123456789012");
  current.nested = { StackId: nestedId, StackStatus: "CREATE_COMPLETE", RoleARN: roleArn, ParentId: stackId };
  current.nestedTemplate = { Resources: { Volume: { Type: "AWS::EC2::Volume" } } };
  current.nestedVolume = "vol-00000001";
  current.template.Resources.Nested = { Type: "AWS::CloudFormation::Stack" };
  current.bindings.Nested = { type: "AWS::CloudFormation::Stack", physicalId: nestedId };
  whole.data.templateSha256 = hash(current.template);
  whole.data.resourceBindings = structuredClone(current.bindings);
  const nested = { id: "nested", kind: "stack", action: "stack-member", region: scope.region, physicalId: nestedId,
    data: { stackId, logicalId: "Nested", resourceType: "AWS::CloudFormation::Stack",
      templateSha256: hash(current.nestedTemplate), roleArn,
      resourceBindings: { Volume: { type: "AWS::EC2::Volume", physicalId: current.nestedVolume } } } };
  run.inventory.push(nested);
  await assert.rejects(provider.remove(whole, run), /STACK_MEMBER_NOT_APPROVED/);
  run.inventory.push({ id: "volume", kind: "cfn-resource", action: "stack-member", region: scope.region,
    physicalId: current.nestedVolume, data: { stackId: nestedId, logicalId: "Volume", resourceType: "AWS::EC2::Volume" } });
  current.nestedVolume = "vol-00000002";
  await assert.rejects(provider.remove(whole, run), /STACK_APPROVED_BASELINE_CHANGED/);
  assert.equal(writes.length, 0);
  current.nestedVolume = "vol-00000001";
  await provider.remove(whole, run);
  assert.deepEqual(writes.map(row => row.key), ["stack/delete-stack"]);
});

test("mixed stack removes only the approved logical resource and export and preserves its external resource", async () => {
  const { provider, run, current, writes, mixed } = fixture();
  assert.equal((await provider.observe(mixed)).state, "present");
  await provider.remove(mixed, run);
  assert.equal((await provider.observe(mixed)).state, "detached");
  assert.deepEqual(Object.keys(current.bindings), ["External"]);
  assert.deepEqual(writes.map(row => row.key), ["mixed/create-change-set", "mixed/execute-change-set"]);
});

test("unapproved mixed-stack change or remaining reference refuses execute", async () => {
  const { provider, run, current, writes, mixed } = fixture();
  await assert.rejects(provider.remove({ ...mixed, data: { ...mixed.data, removeOutputNames: [] } }, run), /REMAINING_REFERENCES/);
  assert.equal(writes.length, 0);
  current.unexpectedChange = true;
  await assert.rejects(provider.remove(mixed, run), /UNAPPROVED_CHANGE/);
  assert.deepEqual(writes.map(row => row.key), ["mixed/create-change-set"]);
});

test("an exact output-only Cell update preserves resource bindings and positively reads back removed imports", async () => {
  const { provider, run, current, writes, mixed } = fixture();
  current.template.Outputs.Imported = { Value: { "Fn::ImportValue": "fixture-platform-export" } };
  current.stack.Outputs.push({ OutputKey: "Imported", OutputValue: "imported-value" });
  const original = structuredClone(current.template);
  const target = structuredClone(original);
  delete target.Outputs.Imported;
  const item = { ...mixed, data: { ...mixed.data, templateSha256: hash(original), removeLogicalIds: [],
    removeOutputNames: ["Imported"], targetTemplateSha256: hash(target),
    detachImports: { sourceStackId: arn("cloudformation", "stack/synthetic-root/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"),
      templateSha256: hash(original), outputs: { Imported: "fixture-platform-export" } } } };
  await assert.rejects(provider.remove({ ...item, data: { ...item.data, detachImports: {
    ...item.data.detachImports, outputs: { Imported: "other-platform-export" },
  } } }, run), /IMPORT_OUTPUT_CHANGED/);
  assert.equal(writes.length, 0);

  await provider.remove(item, run);
  assert.deepEqual(current.template, target);
  assert.deepEqual(current.bindings, resourceBindings);
  assert.deepEqual(writes.map(row => row.key), ["mixed/create-change-set", "mixed/execute-change-set"]);
  assert.equal((await provider.observe(item)).state, "detached");
  current.stack.Outputs.push({ OutputKey: "Imported", OutputValue: "still-visible" });
  assert.equal((await provider.observe(item)).state, "present");
});

test("a retained RDS instance first detaches without a physical delete and then releases protection", async () => {
  const { provider, run, current, writes, mixed, db } = fixture();
  current.template.Resources.Database = { Type: "AWS::RDS::DBInstance", DeletionPolicy: "Retain" };
  current.template.Outputs.Database = { Value: { Ref: "Database" } };
  current.bindings.Database = { type: "AWS::RDS::DBInstance", physicalId: db.physicalId };
  db.data.stackId = stackId;
  db.data.logicalId = "Database";
  db.data.resourceType = "AWS::RDS::DBInstance";
  db.after = [mixed.id];
  run.inventory.push(db);
  const change = { ...mixed, data: { ...mixed.data, templateSha256: hash(current.template),
    resourceBindings: structuredClone(current.bindings), retainLogicalIds: ["Database"], removeLogicalIds: ["Database"],
    removeOutputNames: ["Database"], targetTemplateSha256: hash(template) } };
  await assert.rejects(provider.remove(db, run), /CLOUDFORMATION_OWNER_STILL_PRESENT/);
  assert.equal(writes.length, 0);
  await provider.remove(change, run);
  assert.equal((await provider.observe(change)).state, "detached");
  assert.equal(current.db.DeletionProtection, true);
  assert.deepEqual(writes.map(row => row.key), ["mixed/create-change-set", "mixed/execute-change-set"]);
  await provider.remove(db, run);
  assert.equal((await provider.observe(db)).state, "pending");
  assert.deepEqual(writes.slice(2).map(row => row.key), ["rds/disable-deletion-protection", "rds/delete-db-instance"]);
});

test("the shared media bucket and RDS subnet group adopt Delete policy without replacement", async () => {
  const { provider, run, current, writes, mixed } = fixture();
  current.template.Resources.Dependency = { Type: "AWS::RDS::DBSubnetGroup",
    DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain", Properties: { DBSubnetGroupDescription: "same" } };
  current.bindings.Dependency = { type: "AWS::RDS::DBSubnetGroup", physicalId: "synthetic-db-subnet-group" };
  current.template.Resources.Media = { Type: "AWS::S3::Bucket",
    DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain", Properties: { VersioningConfiguration: { Status: "Enabled" } } };
  current.bindings.Media = { type: "AWS::S3::Bucket", physicalId: "synthetic-shared-media-bucket" };
  run.inventory.push({ id: "dependency", action: "stack-member", physicalId: "synthetic-db-subnet-group",
    data: { stackId, logicalId: "Dependency", deletionPolicy: "Delete", resourceType: "AWS::RDS::DBSubnetGroup" } },
  { id: "media", action: "stack-member", physicalId: "synthetic-shared-media-bucket",
    data: { stackId, logicalId: "Media", deletionPolicy: "Delete", resourceType: "AWS::S3::Bucket" } });
  const target = structuredClone(current.template);
  delete target.Resources.Platform;
  delete target.Outputs.Published;
  target.Resources.Dependency.DeletionPolicy = "Delete";
  target.Resources.Media.DeletionPolicy = "Delete";
  const change = { ...mixed, data: { ...mixed.data, resourceBindings: structuredClone(current.bindings),
    templateSha256: hash(current.template), deletePolicyLogicalIds: ["Dependency", "Media"], targetTemplateSha256: hash(target) } };
  await provider.remove(change, run);
  assert.equal((await provider.observe(change)).state, "detached");
  assert.deepEqual(current.template.Resources.Dependency, target.Resources.Dependency);
  assert.equal(current.bindings.Dependency.physicalId, "synthetic-db-subnet-group");
  assert.deepEqual(current.template.Resources.Media, target.Resources.Media);
  assert.equal(current.bindings.Media.physicalId, "synthetic-shared-media-bucket");
  assert.deepEqual(writes.map(row => row.key), ["mixed/create-change-set", "mixed/execute-change-set"]);
});

test("an RDS resource ARN outside the requested account or region never falls back to its name", async () => {
  const { provider, current, log, db } = fixture();
  const otherRegionArn = current.db.DBInstanceArn.replace(":ca-central-1:", ":us-east-1:");
  assert.equal((await provider.observe({ ...db, physicalId: otherRegionArn })).state, "unknown");
  const otherAccountGroup = arn("rds", "subgrp:name").replace(scope.account, "520000000014");
  assert.equal((await provider.observe({ ...db, kind: "rds-subnet-group", physicalId: otherAccountGroup })).state, "unknown");
  const otherBackup = arn("rds", "auto-backup:other");
  assert.equal((await provider.observe({ ...db, kind: "rds-automated-backup", physicalId: otherBackup,
    data: { backupArn: arn("rds", "auto-backup:owned"), dbiResourceId: current.db.DbiResourceId } })).state, "unknown");
  assert.equal(log.length, 0);
});

test("direct retained-parameter-group deletion is refused while any live instance still binds it", async () => {
  const identifier = "shared-pg16-synthetic-parameters";
  const physicalArn = arn("rds", "pg:" + identifier);
  let groupPresent = true;
  let instanceBound = true;
  let writes = 0;
  const request = async (service, operation, input) => {
    assert.equal(service, "rds");
    if (operation === "describe-db-parameter-groups") {
      assert.deepEqual(input, { DBParameterGroupName: identifier });
      if (!groupPresent) throw failure("DBParameterGroupNotFound");
      return { DBParameterGroups: [{ DBParameterGroupName: identifier, DBParameterGroupArn: physicalArn }] };
    }
    if (operation === "describe-db-instances") {
      return { DBInstances: instanceBound ? [{ DBParameterGroups: [{ DBParameterGroupName: identifier }] }] : [] };
    }
    if (operation === "delete-db-parameter-group") {
      assert.deepEqual(input, { DBParameterGroupName: identifier });
      groupPresent = false;
      return {};
    }
    throw Error("UNEXPECTED_PROVIDER_OPERATION");
  };
  const provider = createPlatformDeleteResources({ scope, request });
  const item = { id: "pg-parameters", region: scope.region, kind: "rds-parameter-group", physicalId: identifier, action: "delete" };
  const run = { async writeOnce(_key, _input, action) { writes++; return action(); } };
  assert.equal((await provider.observe(item)).state, "present");
  await assert.rejects(provider.remove(item, run), /RDS_GROUP_IN_USE/);
  assert.equal(writes, 0);
  instanceBound = false;
  await provider.remove(item, run);
  assert.equal(writes, 1);
  assert.equal((await provider.observe(item)).state, "absent");
});
