import { setTimeout as delay } from "node:timers/promises";
import { renderFirstOpenSharedInstallCandidate, renderPermanentSharedEnvironment,
  renderPermanentSharedWeb } from "../aws-sandbox/first-open-shared-install-candidate.mjs";
import { WEB_INSTALL_STACKS } from "../aws-sandbox/first-open-web-install-candidate.mjs";
import { canonical, hash, readStack, references, tagMap } from "../temporary-idle/environment-cfn.mjs";
import { FIRST_OPEN_SHARED_RDS_INSTANCE_ID, isFirstOpenSharedRdsEndpoint } from "../../lib/deployments/execution/first-open-shared-rds.mjs";
import {
  FIRST_OPEN_SHARED_TENANT_BUCKET, FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT, FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT,
  FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER,
} from "../../lib/deployments/execution/first-open-shared-media.mjs";
import { PUBLIC_ORIGIN } from "../platform-hosting-v1/ingress.mjs";
import { OWNER_TAG, platformStripePins, targetImage, targetOwnsStack } from "./permanent-target.mjs";
import { readRunningStripe, requireStripeTransition, verifyStripePins } from "./platform-stripe-preparation.mjs";
import { legacyWebOpeningSource, verifyLegacyWebOpeningFence } from "./legacy-web-opening-handoff.mjs";
import { checkLegacyStackPassRole, checkTargetPrerequisites, checkTargetWebRole, targetNetwork } from "./permanent-target-cloud.mjs";
import { verifyPermanentFirstOpenInputs, verifyPermanentOpeningIam, verifyPermanentOpeningInstallation } from "./permanent-first-open-environment.mjs";
import { renderPermanentFirstOpenIamCandidate } from "../aws-sandbox/first-open-web-iam-candidate.mjs";
import { readFirstOpenInstallation } from "../platform-hosting-v1/first-open-installation.ts";
import { readRdsEncryptionKey } from './rds-encryption-key.mjs';
import { isExactStackMissing, platformOperationIntentKey } from "./permanent-cli.mjs";

const originalDomain = new URL(PUBLIC_ORIGIN).hostname;
const permanentPurpose = "platform-permanent-hosting";
const legacyParameters = ["ControllerLease", "HostingExpiresAt"];
const platformWebIds = ["TaskDefinition", "Service", "FirstOpenSharedWebDns", "FirstOpenWebTaskRole"];
const stable = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"]);
const sides = ["platform", "cell"];
const oldManagementListener = "FirstOpenSharedControlListener";
const oldManagementExport = "FirstOpenSharedControlListenerArn";
const privateManagementTopology = "shared-private-management-v1";
const error = code => new Error("PLATFORM_PERMANENT_" + code);

function requireFact(condition, code) {
  if (!condition) throw error(code);
}

function only(rows, code) {
  requireFact(Array.isArray(rows) && rows.length === 1, code);
  return rows[0];
}

function stackName(id) {
  return id.split("/")[1];
}

function normalizeStackId(scope, name, id) {
  requireFact(typeof id === "string" && id.startsWith(
    `arn:${scope.partition}:cloudformation:${scope.region}:${scope.account}:stack/${name}/`
  ) && /^[0-9a-f-]{36}$/.test(id.split("/").at(-1)), "STACK_ID");
  return id;
}

function desiredTemplate(candidate, side, domain, activeTask) {
  const template = structuredClone(candidate);
  if (side === "cell") return template;
  delete template.Outputs.HostingExpiresAt;
  for (const name of legacyParameters) delete template.Parameters[name];
  if (activeTask !== undefined) {
    for (const id of platformWebIds) {
      if (activeTask[id] === undefined) delete template.Resources[id];
      else template.Resources[id] = structuredClone(activeTask[id]);
    }
  }
  for (const r of Object.values(template.Resources)) {
    const tags = r.Properties?.Tags;
    if (Array.isArray(tags)) {
      r.Properties.Tags = tags.filter(tag => tag.Key !== "HostingExpiresAt").map(tag =>
        tag.Key === "Purpose" && tag.Value === "platform-web-two-hour" ? { ...tag, Value: permanentPurpose } : tag);
    }
  }
  requireFact(!references(template).some(id => legacyParameters.includes(id)), "TRIAL_PARAMETER_REFERENCE");
  template.Outputs.Url.Value = "https://" + domain;
  template.Resources.FirstOpenSharedWebListenerRule.Properties.Conditions[0].HostHeaderConfig.Values = [domain];
  const dns = template.Resources.FirstOpenSharedWebDns;
  if (dns) dns.Properties.Name = domain + ".";
  const container = template.Resources.TaskDefinition?.Properties.ContainerDefinitions[0];
  const origin = container?.Environment.find(e => e.Name === "TECHLONG_PLATFORM_PUBLIC_ORIGIN");
  if (origin) origin.Value = "https://" + domain;
  return template;
}

function reviewParameters(target, current, overrides = {}) {
  requireFact(Object.keys(overrides).every(key => Object.hasOwn(target.Parameters ?? {}, key)), "UNKNOWN_PARAMETER");
  return Object.entries(target.Parameters ?? {}).sort(([a], [b]) => a.localeCompare(b)).flatMap(([key, definition]) => {
    requireFact(!Object.hasOwn(overrides, key) || !definition.NoEcho, "SENSITIVE_PARAMETER");
    if (Object.hasOwn(overrides, key)) {
      requireFact(typeof overrides[key] === "string" && overrides[key].length > 0, "PARAMETER_VALUE");
      return [{ ParameterKey: key, ParameterValue: overrides[key] }];
    }
    if (current?.parameterKeys.includes(key)) return [{ ParameterKey: key, UsePreviousValue: true }];
    requireFact(Object.hasOwn(definition, "Default"), "MISSING_PARAMETER");
    return [];
  });
}

function parameterChange(current, parameters) {
  return parameters.filter(p => Object.hasOwn(p, "ParameterValue") &&
    current?.parameterHashes[p.ParameterKey] !== hash(p.ParameterValue)).map(p => p.ParameterKey);
}

function resourceChanges(current, target, changedParameters, removal = {}) {
  const before = current?.template.Resources ?? {};
  const after = target.Resources;
  requireFact(Object.keys(before).every(id => Object.hasOwn(after, id) || Object.hasOwn(removal, id)),
    "RESOURCE_REMOVAL_OUTSIDE_DEPLOYMENT");
  const changes = Object.fromEntries(Object.keys(removal).map(id => [id, "Remove"]));
  for (const [id, resource] of Object.entries(after)) {
    const preceding = before[id];
    requireFact(!preceding || preceding.Type === resource.Type, "RESOURCE_TYPE_CHANGED");
    if (!preceding) changes[id] = "Add";
    else if (hash(preceding) !== hash(resource)) changes[id] = "Modify";
  }
  // An immutable task revision alters its consumers even where only Ref changes.
  const referenceChanges = new Set([...Object.keys(changes), ...changedParameters]);
  let size;
  do {
    size = referenceChanges.size;
    for (const [id, resource] of Object.entries(after)) {
      if (references(resource).some(name => referenceChanges.has(name))) referenceChanges.add(id);
    }
  } while (referenceChanges.size !== size);
  for (const id of referenceChanges) if (Object.hasOwn(after, id)) changes[id] ??= "Modify";
  return changes;
}

function snapshot(stack) {
  if (!stack) return null;
  return {
    stackId: stack.stackId, stackStatus: stack.stackStatus, templateSha256: stack.templateSha256,
    bindings: stack.bindings, outputs: stack.outputs, roleArn: stack.roleArn, tagHash: stack.tagHash,
    parameterHashes: stack.parameterHashes, lastUpdatedAt: stack.lastUpdatedAt,
  };
}

function canReplace(stage, id) {
  return stage.side === "platform" && id === "TaskDefinition" &&
    stage.target.Resources[id]?.Type === "AWS::ECS::TaskDefinition";
}

function readTarget(stage, after) {
  if (!after || stage.targetSha256 !== after.templateSha256 ||
      (stage.before && stage.before.stackId !== after.stackId) ||
      stage.roleArn !== after.roleArn || hash(tagMap(stage.tags)) !== after.tagHash) return false;
  for (const [id, row] of Object.entries(stage.before?.bindings ?? {})) {
    if (stage.changes[id] === "Remove") {
      if (after.bindings[id]) return false;
    } else if (!canReplace(stage, id) && row.physicalId !== after.bindings[id]?.physicalId) return false;
  }
  for (const p of stage.parameters) {
    const expected = p.UsePreviousValue ? stage.before.parameterHashes[p.ParameterKey] : hash(p.ParameterValue);
    if (expected !== after.parameterHashes[p.ParameterKey]) return false;
  }
  return true;
}

function reviewChangeSet(response, stage, changeSetId, stackId, executionStatus = "AVAILABLE") {
  requireFact(response.ChangeSetId === changeSetId && response.StackId === stackId &&
    response.Status === "CREATE_COMPLETE" && response.ExecutionStatus === executionStatus &&
    !response.IncludeNestedStacks && !response.ParentChangeSetId && !response.RootChangeSetId &&
    !response.ImportExistingResources && !response.DeploymentMode && !response.NextToken &&
    (!response.DeploymentConfig || (response.DeploymentConfig.Mode ?? "STANDARD") === "STANDARD" &&
      !response.DeploymentConfig.DisableRollback) &&
    hash(response.Capabilities ?? []) === hash(stage.capabilities) &&
    hash(tagMap(response.Tags)) === hash(tagMap(stage.tags)), "CHANGE_SET_STATE");
  const reviewed = new Set();
  for (const row of response.Changes ?? []) {
    const change = row.ResourceChange;
    const id = change?.LogicalResourceId;
    requireFact(row.Type === "Resource" && id && !reviewed.has(id) &&
      stage.changes[id] === change.Action && change.ResourceType === (stage.target.Resources[id]?.Type ?? stage.removal?.[id]?.type),
    "CHANGE_SET_UNPLANNED_RESOURCE");
    if (change.Action === "Modify") {
      requireFact(change.PhysicalResourceId === stage.before?.bindings[id]?.physicalId &&
        (change.Replacement === "False" || canReplace(stage, id)), "CHANGE_SET_REPLACEMENT");
    }
    if (change.Action === "Remove") {
      requireFact(change.PhysicalResourceId === stage.removal[id].arn &&
        (!change.PolicyAction || change.PolicyAction === "Delete"), "CHANGE_SET_MANAGEMENT_LISTENER_REMOVAL");
    }
    reviewed.add(id);
  }
  requireFact(Object.entries(stage.changes).every(([id, action]) => action === "Modify" || reviewed.has(id)), "CHANGE_SET_MISSING_REQUIRED_CHANGES");
  if (stage.kind === "web") {
    requireFact(reviewed.size === Object.keys(stage.changes).length, "CHANGE_SET_MISSING_WEB_CHANGES");
  }
}

const releaseImage = image => /^402010193138\.dkr\.ecr\.ca-central-1\.amazonaws\.com\/techlong-sandbox-platform-web@sha256:[a-f0-9]{64}$/.test(image ?? "");
const digestOf = image => image.slice(image.lastIndexOf("@") + 1);
const dnsName = value => String(value ?? "").replace(/\.$/, "").toLowerCase();
const readyResource = row => ["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"].includes(row?.ResourceStatus);
const missingChangeSet = err => ["ChangeSetNotFound", "ChangeSetNotFoundException"].includes(err?.providerCode);

export function createPermanentCloud({ scope, inputs, target, request, foundationPreparation, verifyStripeDrain, sleep = delay, now = Date.now }) {
  requireFact(scope?.partition === "aws" && typeof request === "function" && (target ? hash(scope) === hash(target.scope) :
    scope.account === "402010193138" && scope.region === "ca-central-1" && scope.stackName === stackName(WEB_INSTALL_STACKS.platform)), "SCOPE");
  const names = target?.names ?? { platform: scope.stackName, cell: stackName(WEB_INSTALL_STACKS.cell) };
  const domain = target?.edge.domain ?? inputs.domain ?? originalDomain;
  requireFact(target || domain === originalDomain, "DOMAIN_NOT_SUPPORTED_BY_WEB_IMAGE");
  requireFact(!inputs.trialScopeSha256 && !inputs.trialTiming && !inputs.platformOnlyReviewSha256, "TRIAL_SCOPE");
  const staticInputs = {
    basis: inputs.basis, network: inputs.network, networkEvidenceSha256: inputs.networkEvidenceSha256,
    edge: inputs.edge, databases: inputs.databases, handoff: inputs.handoff, sharedTenantStorage: true,
  };
  const waitMs = 20 * 60_000;
  const call = (service, operation, body) => request(service, operation, body);
  const cfn = (operation, body) => call("cloudformation", operation, body);
  const instanceId = target?.rds.identifier ?? FIRST_OPEN_SHARED_RDS_INSTANCE_ID;
  const scopedImage = image => target ? targetImage(target, image) : releaseImage(image);
  const changeSetName = (stage, token) => "techlong-platform-" + hash([token, stage.kind, stage.side]).slice(0, 32);
  let prerequisites;
  let approvedInstall;
  const knownInstallChanges = new Map();
  const completedInstalls = new Map();
  const observedStacks = new Map();
  const rolloutReadback = [];

  function changeRequest(stage, token, current) {
    const name = changeSetName(stage, token);
    return { StackName: current?.stackId ?? stage.name, ChangeSetName: name, ClientToken: name + "-create",
      ChangeSetType: current ? "UPDATE" : "CREATE", TemplateBody: JSON.stringify(canonical(stage.target)),
      Parameters: stage.parameters, Tags: stage.tags, IncludeNestedStacks: false, ImportExistingResources: false,
      ...(stage.capabilities.length ? { Capabilities: stage.capabilities } : {}),
      ...(stage.roleArn ? { RoleARN: stage.roleArn } : {}) };
  }

  function executeRequest(ref, name) {
    return { ...ref, ClientRequestToken: name + "-execute", DisableRollback: false };
  }

  function installChangeId(stage, token, id) {
    const prefix = `arn:${scope.partition}:cloudformation:${scope.region}:${scope.account}:changeSet/${changeSetName(stage, token)}/`;
    requireFact(typeof id === "string" && id.startsWith(prefix) && /^[A-Za-z0-9-]+$/.test(id.slice(prefix.length)),
      "INSTALL_CHANGE_SET_UNCONFIRMED");
    return id;
  }

  function stackFailure(err, side, row, stage, api, changeSetId) {
    if (err.stackDiagnostic) return err;
    row ??= observedStacks.get(side);
    const token = approvedInstall?.token;
    err.stackDiagnostic = {
      stackName: names[side], stackId: row?.StackId ?? null, stackStatus: row?.StackStatus ?? null,
      changeSetName: stage && token ? changeSetName(stage, token) : null,
      changeSetId: changeSetId ?? row?.ChangeSetId ?? knownInstallChanges.get(side) ?? null,
      api: err.awsDiagnostic?.operation ?? api, awsErrorCode: err.providerCode ?? err.awsDiagnostic?.transport ?? null,
      originalPlanResumeAllowed: Boolean(token && (err.providerCode || err.message === "AWS_REQUEST_UNCONFIRMED" ||
        (err.message === "PLATFORM_PERMANENT_APPROVED_INSTALL_STACK_STATE" && row?.StackStatus === "CREATE_IN_PROGRESS"))),
      completedStages: [...completedInstalls.values()],
    };
    return err;
  }

  async function verifyInstallIntent(stage, token, kind, input) {
    const operationKey = platformOperationIntentKey(scope, token, stage.kind + "/" + stage.side + "/" + kind);
    const { Item } = await call("dynamodb", "get-item", {
      TableName: scope.coordinationTable, Key: { operationKey: { S: operationKey } }, ConsistentRead: true,
    });
    requireFact(Item?.operationKey?.S === operationKey && Item.inputSha256?.S === hash(input), "INSTALL_WRITE_INTENT_CHANGED");
  }

  async function rotateRead(method, input, itemKey) {
    const rows = [];
    const seen = new Set();
    let token;
    do {
      const response = await cfn(method, { ...input, ...(token ? { NextToken: token } : {}) });
      requireFact(Array.isArray(["list-imports", "describe-stack-events", "list-stack-resources"].includes(method) ?
        response[itemKey] : response[itemKey] ?? []) &&
        !seen.has(response.NextToken), "STACK_PAGINATION");
      rows.push(...(response[itemKey] ?? []));
      token = response.NextToken;
      if (token) seen.add(token);
      requireFact(seen.size <= 100, "STACK_PAGINATION");
    } while (token);
    return rows;
  }

  async function describe(name, id = name) {
    try {
      const result = await cfn("describe-stacks", { StackName: id });
      requireFact(!result.NextToken, "STACK_DESCRIBE_PAGINATION");
      const response = only(result.Stacks, "STACK_COUNT");
      normalizeStackId(scope, name, response.StackId);
      requireFact(response.StackName === name && (id === name || response.StackId === id), "STACK_NAME");
      const side = sides.find(key => names[key] === name);
      if (side) observedStacks.set(side, response);
      return response;
    } catch (err) {
      if (isExactStackMissing(err, id)) return null;
      throw err;
    }
  }

  async function readExact(side, firstProviderRow) {
    const name = names[side];
    completedInstalls.delete(side);
    let first, installProof;
    const stage = approvedInstall?.foundation.stacks.find(row => row.side === side);
    let api = "cloudformation:describe-stacks";
    try {
      first = firstProviderRow ?? await describe(name);
      if (!first) {
        requireFact(!target?.stackIds, "EXPECTED_STACK_MISSING_" + side.toUpperCase());
        return null;
      }
      requireFact(!target || targetOwnsStack(target, side, first), "STACK_OWNER_OR_ID_" + side.toUpperCase());
      if (target?.mode === "install") {
        requireFact(approvedInstall, "INSTALL_STACK_NAME_OCCUPIED");
        api = "cloudformation:describe-change-set";
        installProof = await readInstallChange(stage, approvedInstall.token, first);
        if (first.StackStatus === "REVIEW_IN_PROGRESS") return null;
      }
      requireFact(stable.has(first.StackStatus), "STACK_NOT_STABLE");
      const io = { call: async (_service, method, body) => {
        if (method === "describe-stacks") {
          requireFact(body.StackName === first.StackId, "STACK_ID_CHANGED");
          // The older exact reader uses just the successful create/update states.
          // Keep the independently observed rollback state with the returned proof.
          return { Stacks: [{ ...first, StackStatus: first.StackStatus === "UPDATE_ROLLBACK_COMPLETE" ? "UPDATE_COMPLETE" : first.StackStatus }] };
        }
        if (method === "list-stack-resources") {
          api = "cloudformation:list-stack-resources";
          const rows = await rotateRead(method, body, "StackResourceSummaries");
          requireFact(rows.every(row => row.ResourceStatus === "DELETE_COMPLETE" || readyResource(row)), "STACK_RESOURCE_NOT_STABLE");
          if (installProof) requireFact(rows.length === Object.keys(stage.target.Resources).length &&
            rows.every(row => row.ResourceStatus === "CREATE_COMPLETE" && stage.target.Resources[row.LogicalResourceId]?.Type === row.ResourceType &&
              typeof row.PhysicalResourceId === "string" && row.PhysicalResourceId.length > 0), "APPROVED_INSTALL_RESOURCE_SET_CHANGED");
          return { StackResourceSummaries: rows.map(row => row.ResourceStatus === "UPDATE_ROLLBACK_COMPLETE" ?
            { ...row, ResourceStatus: "UPDATE_COMPLETE" } : row) };
        }
        api = "cloudformation:" + method;
        return cfn(method, body);
      } };
      const exact = await readStack({ stacks: { [side]: { stackId: first.StackId } } }, io, side);
      api = "cloudformation:describe-stacks";
      const second = await describe(name, first.StackId);
      requireFact(second && hash(first) === hash(second), "STACK_CHANGED_DURING_READ");
      requireFact(Object.values(exact.bindings).every(row => typeof row.physicalId === "string" && row.physicalId.length > 0),
        "PHYSICAL_BINDING_MISSING");
      const expectedRole = inputs.roles?.[side];
      requireFact(expectedRole === undefined || expectedRole === exact.roleArn, "STACK_ROLE_CHANGED");
      if (installProof) {
        requireFact(readTarget(stage, exact), "APPROVED_INSTALL_READBACK_CHANGED");
        const expectedOutputs = stage.target.Outputs ?? {};
        requireFact(hash(Object.keys(expectedOutputs).sort()) === hash(Object.keys(exact.outputs).sort()) &&
          (first.Outputs ?? []).length === Object.keys(expectedOutputs).length &&
          Object.entries(expectedOutputs).every(([key, output]) => typeof exact.outputs[key] === "string" &&
            exact.outputs[key].length > 0 && (typeof output.Value !== "string" || exact.outputs[key] === output.Value) &&
            (typeof output.Export?.Name !== "string" || first.Outputs.find(o => o.OutputKey === key)?.ExportName === output.Export.Name)),
        "APPROVED_INSTALL_OUTPUTS_CHANGED");
        for (const [key, { Value }] of Object.entries(expectedOutputs)) {
          const ref = exact.bindings[Value?.Ref];
          if (ref && ref.type !== "AWS::ECS::Cluster") requireFact(exact.outputs[key] === ref.physicalId,
            "APPROVED_INSTALL_OUTPUT_BINDING_CHANGED");
          if (ref?.type === "AWS::ECS::Cluster") {
            const clusterArn = `arn:${scope.partition}:ecs:${scope.region}:${scope.account}:cluster/${ref.physicalId.split("/").at(-1)}`;
            requireFact([clusterArn, clusterArn.split("/").at(-1)].includes(ref.physicalId) &&
              [clusterArn, clusterArn.split("/").at(-1)].includes(exact.outputs[key]), "APPROVED_INSTALL_OUTPUT_BINDING_CHANGED");
          }
          const groupRef = Value?.["Fn::GetAtt"];
          if (Array.isArray(groupRef) && groupRef[1] === "GroupId") requireFact(exact.outputs[key] === exact.bindings[groupRef[0]]?.physicalId,
            "APPROVED_INSTALL_OUTPUT_BINDING_CHANGED");
        }
        for (const [key, definition] of Object.entries(stage.target.Parameters ?? {})) {
          const supplied = stage.parameters.find(p => p.ParameterKey === key);
          if (!definition.NoEcho) requireFact(exact.parameterHashes[key] === hash(String(supplied?.ParameterValue ?? definition.Default)),
            "APPROVED_INSTALL_PARAMETERS_CHANGED");
        }
        completedInstalls.set(side, { side, stackName: name, stackId: first.StackId, stackStatus: first.StackStatus,
          changeSetId: installProof.ref.ChangeSetName, verification: installProof.verification,
          ...(installProof.awsErrorCode && { awsErrorCode: installProof.awsErrorCode }),
          resources: Object.keys(exact.bindings).length, templateSha256: exact.templateSha256 });
      }
      return { ...exact, stackStatus: first.StackStatus };
    } catch (err) {
      const failure = stackFailure(err, side, first, stage, api, installProof?.ref.ChangeSetName);
      if (installProof?.awsErrorCode) failure.stackDiagnostic.originalChangeSetError = installProof.awsErrorCode;
      throw failure;
    }
  }

  async function checkChangeTemplate(stage, changeRef) {
    const submitted = await cfn("get-template", { ...changeRef, TemplateStage: "Original" });
    requireFact(stage.targetSha256 === hash(typeof submitted.TemplateBody === "string" ? JSON.parse(submitted.TemplateBody) :
      submitted.TemplateBody), "CHANGE_SET_TEMPLATE_CHANGED");
  }

  async function readInstallChange(stage, token, row) {
    const name = changeSetName(stage, token);
    const running = row.StackStatus === "REVIEW_IN_PROGRESS";
    let id, ref, missing, api = "cloudformation:describe-change-set";
    try {
      requireFact((running || row.StackStatus === "CREATE_COMPLETE") && !row.ParentId && !row.RootId, "APPROVED_INSTALL_STACK_STATE");
      const acknowledged = knownInstallChanges.get(stage.side);
      if (row.ChangeSetId) installChangeId(stage, token, row.ChangeSetId);
      requireFact(!acknowledged || !row.ChangeSetId || acknowledged === row.ChangeSetId, "INSTALL_CHANGE_SET_UNCONFIRMED");
      id = row.ChangeSetId ?? acknowledged;
      if (id) installChangeId(stage, token, id);
      try {
        const preview = await cfn("describe-change-set", { StackName: row.StackId, ChangeSetName: id ?? name });
        requireFact(!id || preview.ChangeSetId === id, "INSTALL_CHANGE_SET_UNCONFIRMED");
        id = installChangeId(stage, token, preview.ChangeSetId);
        reviewChangeSet(preview, stage, id, row.StackId, running ? "AVAILABLE" : "EXECUTE_COMPLETE");
        ref = { StackName: row.StackId, ChangeSetName: id };
        api = "cloudformation:get-template";
        await checkChangeTemplate(stage, ref);
      } catch (err) {
        if (!missingChangeSet(err)) throw err;
        if (running || !id) {
          const failure = error("INSTALL_CHANGE_SET_UNCONFIRMED");
          failure.awsDiagnostic = err.awsDiagnostic;
          failure.stackDiagnostic = { ...stackFailure(err, stage.side, row, stage, api, id).stackDiagnostic,
            originalPlanResumeAllowed: true };
          throw failure;
        }
        missing = err.providerCode;
        ref = { StackName: row.StackId, ChangeSetName: id };
      }
      knownInstallChanges.set(stage.side, id);
      api = "dynamodb:get-item";
      await verifyInstallIntent(stage, token, "create", changeRequest(stage, token, null));
      if (!running) {
        await verifyInstallIntent(stage, token, "execute", executeRequest(ref, name));
        api = "cloudformation:describe-stack-events";
        const events = await rotateRead("describe-stack-events", { StackName: row.StackId }, "StackEvents");
        const rootCompleted = events.filter(event => event.StackId === row.StackId && event.PhysicalResourceId === row.StackId &&
          event.ResourceType === "AWS::CloudFormation::Stack" && event.ResourceStatus === "CREATE_COMPLETE");
        requireFact(rootCompleted.length === 1 && rootCompleted[0].StackName === row.StackName &&
          rootCompleted[0].LogicalResourceId === row.StackName && rootCompleted[0].ClientRequestToken === name + "-execute",
        "INSTALL_EXECUTION_TOKEN_UNCONFIRMED");
      }
      return { ref, verification: missing ? "STACK_EVENTS_AND_WRITE_INTENTS" : "CHANGE_SET_AND_WRITE_INTENTS",
        ...(missing && { awsErrorCode: missing }) };
    } catch (err) {
      const failure = stackFailure(err, stage.side, row, stage, api, id);
      if (missing) failure.stackDiagnostic.originalChangeSetError = missing;
      throw failure;
    }
  }

  function makeStackStage(side, current, target, kind, removal = {}) {
    const existingDb = side === 'platform' && current?.template?.Resources?.FirstOpenPostgresDatabase?.Properties;
    const nextDb = side === 'platform' && target.Resources.FirstOpenPostgresDatabase?.Properties;
    if (existingDb && nextDb) {
      requireFact(existingDb.StorageEncrypted === true && nextDb.StorageEncrypted === true, 'RDS_STORAGE_ENCRYPTION_CHANGE');
      if (existingDb.KmsKeyId && nextDb.KmsKeyId === undefined && inputs.databases?.kmsMode === 'aws-managed-default' &&
        existingDb.KmsKeyId === inputs.databases.kmsKeyArn) nextDb.KmsKeyId = existingDb.KmsKeyId;
      requireFact(hash(existingDb.KmsKeyId ?? null) === hash(nextDb.KmsKeyId ?? null), 'RDS_KMS_TEMPLATE_CHANGE');
    }
    const tags = current?.stackTags ?? [{ Key: "Environment", Value: owner ? scope.environment : "aws-sandbox" }];
    const replacedTagKeys = side === "platform" ? ["HostingExpiresAt", "Purpose"] : ["ExpiresAt", "CleanupMode", "DeliveryTrack"];
    const targetTags = tags.filter(tag => !replacedTagKeys.includes(tag.Key));
    targetTags.push({ Key: side === "platform" ? "Purpose" : "DeliveryTrack", Value: permanentPurpose });
    if (owner && !targetTags.some(tag => tag.Key === OWNER_TAG && tag.Value === owner)) {
      requireFact(!targetTags.some(tag => tag.Key === OWNER_TAG), "STACK_OWNER_TAG_DRIFT");
      targetTags.push({ Key: OWNER_TAG, Value: owner });
    }
    const parameters = reviewParameters(target, current, inputs.parameters?.[side]);
    const changed = parameterChange(current, parameters);
    const changes = resourceChanges(current, target, changed, removal);
    const targetSha256 = hash(target);
    requireFact(Buffer.byteLength(JSON.stringify(canonical(target))) <= 51_200, "TEMPLATE_INLINE_LIMIT");
    const action = !current ? "create" : current.templateSha256 === targetSha256 && changed.length === 0 &&
      current.tagHash === hash(tagMap(targetTags)) ? "noop" : "update";
    const roleArn = current?.roleArn ?? inputs.roles?.[side] ?? null;
    requireFact(roleArn === null || roleArn.startsWith(`arn:${scope.partition}:iam::${scope.account}:role/`), "STACK_ROLE_SCOPE");
    const capabilities = Object.values(target.Resources).some(resource => resource.Type.startsWith("AWS::IAM:")) ? ["CAPABILITY_NAMED_IAM"] : [];
    requireFact(kind !== "web" || Object.keys(changes).every(id => platformWebIds.includes(id)), "WEB_CHANGES_SHARED_RESOURCES");
    return { side, kind, name: names[side], action, target, targetSha256, changes, before: snapshot(current),
      ...(Object.keys(removal).length && { removal }),
      parameters, tags: targetTags, roleArn, capabilities };
  }
  const owner = target?.owner;

  async function environmentState(platform, cell) {
    if (!platform) return null;
    const state = {
      stackId: platform.stackId, stackStatus: platform.stackStatus, templateSha256: platform.templateSha256,
      cellStackId: cell?.stackId ?? null, cellTemplateSha256: cell?.templateSha256 ?? null,
      bindings: platform.bindings, outputs: platform.outputs, rds: null, alb: null, media: null,
      ingress: null, publicSubnets: [], ready: false,
    };
    const bind = id => platform.bindings[id]?.physicalId;
    if (!bind("FirstOpenPostgresDatabase") && !bind("FirstOpenSharedAlb")) return state;
    const rdsId = bind("FirstOpenPostgresDatabase");
    const albArn = bind("FirstOpenSharedAlb");
    requireFact(rdsId === instanceId && typeof albArn === "string", "SHARED_RESOURCE_BINDING");
    const [dbResponse, albResponse] = await Promise.all([
      call("rds", "describe-db-instances", { DBInstanceIdentifier: rdsId }),
      call("elbv2", "describe-load-balancers", { LoadBalancerArns: [albArn] }),
    ]);
    const db = only(dbResponse.DBInstances, "RDS_READBACK");
    const lb = only(albResponse.LoadBalancers, "ALB_READBACK");
    const o = platform.outputs;
    requireFact(db.DBInstanceIdentifier === rdsId && db.DBInstanceStatus === "available" && db.Engine === "postgres" &&
      db.EngineVersion === "16.14" && db.DBName === "techlong_control" && db.PubliclyAccessible === false &&
      db.DeletionProtection === true && db.StorageEncrypted === true && typeof db.KmsKeyId === 'string' &&
      (target || db.KmsKeyId === inputs.databases?.kmsKeyArn) &&
      db.DBSubnetGroup?.VpcId === inputs.network?.vpcId && db.DBSubnetGroup.DBSubnetGroupName === bind("FirstOpenPostgresSubnetGroup") &&
      db.VpcSecurityGroups?.length === 1 && db.VpcSecurityGroups[0].VpcSecurityGroupId === bind("FirstOpenPostgresSecurityGroup") &&
      db.VpcSecurityGroups[0].Status === "active" && /^db-[A-Z0-9]{16,32}$/.test(db.DbiResourceId) &&
      db.DbiResourceId === o.FirstOpenPostgresResourceId &&
      db.Endpoint?.Address === o.FirstOpenPostgresHost && (target ? isFirstOpenSharedRdsEndpoint(db.Endpoint?.Address, instanceId, scope.region) :
        isFirstOpenSharedRdsEndpoint(db.Endpoint?.Address)) &&
      db.Endpoint.Port === 5432 && o.FirstOpenPostgresControlDatabase === "techlong_control", "RDS_PHYSICAL_FACTS");
    if (target) await readRdsEncryptionKey(request, scope, target.rds, { actualArn: db.KmsKeyId });
    const publicSubnets = ["FirstOpenSharedApplicationSubnetA", "FirstOpenSharedApplicationSubnetB"].map(logicalId =>
      ({ logicalId, id: bind(logicalId) }));
    requireFact(new Set(publicSubnets.map(s => s.id)).size === 2 && publicSubnets.every(s => s.id) &&
      lb.LoadBalancerArn === albArn && lb.LoadBalancerArn === o.FirstOpenSharedAlbArn &&
      lb.Type === "application" && lb.Scheme === "internet-facing" && lb.IpAddressType === "ipv4" && lb.State?.Code === "active" &&
      lb.VpcId === inputs.network?.vpcId && lb.VpcId === o.FirstOpenSharedVpcId && lb.DNSName === o.FirstOpenSharedAlbDnsName &&
      lb.CanonicalHostedZoneId === o.FirstOpenSharedAlbCanonicalHostedZoneId &&
      lb.SecurityGroups?.length === 1 && lb.SecurityGroups[0] === o.FirstOpenSharedAlbSecurityGroupId &&
      hash((lb.AvailabilityZones ?? []).map(row => row.SubnetId).sort()) === hash(publicSubnets.map(row => row.id).sort()),
    "ALB_PHYSICAL_FACTS");
    const bucket = bind("FirstOpenSharedTenantFiles");
    const distribution = bind("FirstOpenSharedTenantMediaDistribution");
    const mediaUrl = o[FIRST_OPEN_SHARED_TENANT_MEDIA_URL_OUTPUT];
    requireFact(bucket === (target?.names.mediaBucket ?? FIRST_OPEN_SHARED_TENANT_BUCKET) && o[FIRST_OPEN_SHARED_TENANT_BUCKET_OUTPUT] === bucket &&
      /^[A-Z0-9]{6,32}$/.test(distribution ?? "") && /^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(mediaUrl ?? ""),
    "SHARED_MEDIA_BINDING");
    const [bucketInfo, accessBlock, mediaInfo] = await Promise.all([
      call("s3api", "get-bucket-location", { Bucket: bucket, ExpectedBucketOwner: scope.account }),
      call("s3api", "get-public-access-block", { Bucket: bucket, ExpectedBucketOwner: scope.account }),
      request("cloudfront", "get-distribution", { Id: distribution }, "us-east-1"),
    ]);
    const deployedMedia = mediaInfo.Distribution;
    const distributionConfig = deployedMedia?.DistributionConfig;
    const mediaViewer = distributionConfig?.DefaultCacheBehavior?.FunctionAssociations?.Items;
    const bucketRegion = bucketInfo.LocationConstraint === "EU" ? "eu-west-1" : bucketInfo.LocationConstraint ?? "us-east-1";
    requireFact(bucketRegion === scope.region && deployedMedia?.Id === distribution &&
      ["BlockPublicAcls", "IgnorePublicAcls", "BlockPublicPolicy", "RestrictPublicBuckets"].every(
        field => accessBlock.PublicAccessBlockConfiguration?.[field] === true) &&
      deployedMedia.ARN === `arn:${scope.partition}:cloudfront::${scope.account}:distribution/${distribution}` &&
      deployedMedia.Status === "Deployed" && "https://" + deployedMedia.DomainName === mediaUrl &&
      distributionConfig?.Origins?.Items?.length === 1 &&
      distributionConfig.Origins.Items[0].DomainName === `${bucket}.s3.${scope.region}.amazonaws.com` &&
      distributionConfig.Origins.Items[0].OriginAccessControlId === bind("FirstOpenSharedTenantMediaOrigin") &&
      (distributionConfig.CacheBehaviors?.Quantity ?? 0) === 0 &&
      mediaViewer?.length === 1 && mediaViewer[0].EventType === "viewer-request" &&
      mediaViewer[0].FunctionARN === `arn:${scope.partition}:cloudfront::${scope.account}:function/${target?.names.mediaViewer ?? FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER}`,
    "SHARED_MEDIA_PHYSICAL_FACTS");
    const controlReady = target ? o.FirstOpenSharedControlPort === "9443" && !o[oldManagementExport] &&
      !bind(oldManagementListener) && !cell?.outputs.ControlListenerArn && cell?.outputs.ControlPort === "9443" &&
      cell.outputs.PlatformWebSecurityGroupId === bind("FirstOpenPlatformWebSecurityGroup") &&
      o.FirstOpenPlatformWebSecurityGroupId === bind("FirstOpenPlatformWebSecurityGroup") :
      cell?.outputs.ControlListenerArn === o[oldManagementExport];
    const ready = cell?.outputs.VpcId === lb.VpcId &&
      cell.outputs.TaskSecurityGroupId === o.FirstOpenSharedTenantSecurityGroupId &&
      cell.outputs.HttpsListenerArn === o.FirstOpenSharedHttpsListenerArn &&
      controlReady &&
      cell.outputs.FirstOpenPostgresResourceId === db.DbiResourceId && cell.outputs.FirstOpenPostgresHost === db.Endpoint.Address &&
      hash((cell.outputs.SubnetIds ?? "").split(",").sort()) === hash(publicSubnets.map(row => row.id).sort());
    const cluster = cell?.bindings.CellCluster?.physicalId;
    const clusterArn = cluster?.startsWith("arn:") ? cluster : cluster &&
      `arn:${scope.partition}:ecs:${scope.region}:${scope.account}:cluster/${cluster}`;
    if (ready) {
      requireFact(typeof clusterArn === "string" && clusterArn.startsWith(
        `arn:${scope.partition}:ecs:${scope.region}:${scope.account}:cluster/`), "CELL_CLUSTER");
      if (target) {
        requireFact(clusterArn.endsWith("/" + target.names.cellCluster) &&
          albArn.startsWith(`arn:aws:elasticloadbalancing:${scope.region}:${scope.account}:loadbalancer/app/${target.names.alb}/`) &&
          platform.outputs.TenantDomainSuffix === target.edge.tenantDomain && cell.outputs.TenantDomainSuffix === target.edge.tenantDomain,
        "TARGET_ENVIRONMENT_BINDINGS");
        const { Listeners, NextMarker } = await call("elbv2", "describe-listeners", { LoadBalancerArn: albArn });
        const listener = only(Listeners, "PUBLIC_LISTENER_SCOPE");
        requireFact(!NextMarker && listener.ListenerArn === o.FirstOpenSharedHttpsListenerArn &&
          listener.LoadBalancerArn === albArn && listener.Protocol === "HTTPS" && listener.Port === 443 &&
          (!listener.MutualAuthentication || listener.MutualAuthentication.Mode === "off"), "PUBLIC_LISTENER_SCOPE");
      }
    }
    return { ...state, ready: Boolean(ready), publicSubnets, media: { bucket, distribution, publicBaseUrl: mediaUrl },
      ...(target && { rdsEncryptionKeyArn: db.KmsKeyId }),
      rds: { identifier: rdsId, resourceId: db.DbiResourceId, host: db.Endpoint.Address, port: db.Endpoint.Port,
        engineVersion: db.EngineVersion, publiclyAccessible: db.PubliclyAccessible },
      alb: { arn: albArn, dnsName: lb.DNSName, canonicalHostedZoneId: lb.CanonicalHostedZoneId },
      ingress: ready ? { topology: target ? privateManagementTopology : "shared-public-v1", albArn, dnsName: lb.DNSName,
        canonicalHostedZoneId: lb.CanonicalHostedZoneId, httpsListenerArn: o.FirstOpenSharedHttpsListenerArn,
        ...(target ? { controlPort: 9443, webSecurityGroupId: o.FirstOpenPlatformWebSecurityGroupId } :
          { controlListenerArn: o[oldManagementExport] }),
        vpcId: lb.VpcId, clusterArn, albSecurityGroupId: o.FirstOpenSharedAlbSecurityGroupId,
        tenantSecurityGroupId: o.FirstOpenSharedTenantSecurityGroupId, webTargetGroupArn: o.FirstOpenSharedWebTargetGroupArn } : null,
    };
  }

  function describeRelease(stack) {
    const definition = stack?.template.Resources.TaskDefinition?.Properties;
    const record = stack?.template.Resources.FirstOpenSharedWebDns?.Properties;
    const service = stack?.template.Resources.Service?.Properties;
    if (!record || !service || !definition) return null;
    const image = definition.ContainerDefinitions?.[0]?.Image;
    requireFact(scopedImage(image), "EXISTING_IMAGE_NOT_PINNED");
    requireFact(!target || (dnsName(record.Name) === domain && record.HostedZoneId === target.edge.hostedZoneId &&
      service.ServiceName === target.names.service && definition.ExecutionRoleArn === target.roles.webExecution), "EXISTING_WEB_TARGET_SCOPE");
    const physicalCluster = stack.bindings.Cluster.physicalId;
    const cluster = target ? `arn:${scope.partition}:ecs:${scope.region}:${scope.account}:cluster/${target.names.cluster}` : physicalCluster;
    requireFact(!target || [cluster, target.names.cluster].includes(physicalCluster), "EXISTING_WEB_TARGET_SCOPE");
    return { stackId: stack.stackId, stackStatus: stack.stackStatus, image, imageDigest: digestOf(image),
      domain: dnsName(record.Name), zoneId: record.HostedZoneId, serviceArn: stack.bindings.Service.physicalId,
      taskDefinitionArn: stack.bindings.TaskDefinition.physicalId, cluster,
      definition };
  }

  async function readAll() {
    const [platform, cell] = await Promise.all(sides.map(side => readExact(side)));
    if (approvedInstall && platform && cell) {
      const exports = new Map(Object.entries(platform.template.Outputs ?? {}).filter(([, o]) => typeof o.Export?.Name === "string")
        .map(([key, o]) => [o.Export.Name, platform.outputs[key]]));
      for (const [key, output] of Object.entries(cell.template.Outputs ?? {})) {
        const imported = output.Value?.["Fn::ImportValue"];
        if (typeof imported === "string" && (!exports.has(imported) || exports.get(imported) !== cell.outputs[key])) {
          throw stackFailure(error("APPROVED_INSTALL_OUTPUT_BINDING_CHANGED"), "cell", undefined,
            approvedInstall.foundation.stacks.find(stage => stage.side === "cell"), "cloudformation:describe-stacks");
        }
      }
    }
    return { platform, cell, environment: await environmentState(platform, cell), release: describeRelease(platform) };
  }

  async function inspect() {
    const { environment, release } = await readAll();
    return { environment, release };
  }

  function managementRetirement(platform) {
    const resource = platform?.template.Resources[oldManagementListener];
    const output = platform?.template.Outputs[oldManagementExport];
    if (!target || (!resource && !output)) return null;
    const albArn = platform.bindings.FirstOpenSharedAlb?.physicalId;
    const arn = platform.bindings[oldManagementListener]?.physicalId;
    const expectedPrefix = albArn?.replace(":loadbalancer/", ":listener/") + "/";
    const exportName = target.names.exports + oldManagementExport;
    requireFact(resource?.Type === "AWS::ElasticLoadBalancingV2::Listener" && resource.Properties?.Protocol === "HTTPS" &&
      resource.Properties?.Port === 8443 && (!resource.DeletionPolicy || resource.DeletionPolicy === "Delete") &&
      arn?.startsWith(expectedPrefix) && arn.length > expectedPrefix.length && platform.outputs[oldManagementExport] === arn &&
      output?.Value?.Ref === oldManagementListener && output.Export?.Name === exportName, "HISTORICAL_MANAGEMENT_BINDING");
    return { arn, type: resource.Type, exportName, port: 8443 };
  }

  async function retirementBlockers(retirement, allowCell) {
    if (!retirement) return [];
    const importers = await rotateRead("list-imports", { ExportName: retirement.exportName }, "Imports");
    const { Rules, NextMarker } = await call("elbv2", "describe-rules", { ListenerArn: retirement.arn });
    requireFact(!NextMarker && Array.isArray(Rules) && Rules.filter(rule => rule.IsDefault).length === 1 &&
      Rules.every(rule => typeof rule.RuleArn === "string" && typeof rule.IsDefault === "boolean"), "MANAGEMENT_LISTENER_READBACK");
    const outstanding = importers.filter(name => !allowCell || name !== names.cell);
    const rules = Rules.filter(rule => !rule.IsDefault).map(rule => rule.RuleArn);
    return [...(outstanding.length ? [{ id: oldManagementListener, code: "MANAGEMENT_EXPORT_STILL_IMPORTED", importers: outstanding }] : []),
      ...(rules.length ? [{ id: oldManagementListener, code: "MANAGEMENT_LISTENER_HAS_TENANT_RULES", rules }] : [])];
  }

  async function preflight(approved) {
    if (!target) return;
    if (target.mode === "install" && approved) {
      const { foundation, token } = approved;
      requireFact(/^[a-f0-9]{64}$/.test(token) && foundation?.kind === "environment" && foundation.action === "create" &&
        foundation.stacks?.length === sides.length && foundation.stacks.every((stage, i) => stage.side === sides[i] &&
          stage.name === names[stage.side] && stage.kind === "environment" && stage.action === "create" && stage.before === null),
      "APPROVED_INSTALL_SCOPE");
      approvedInstall = approved;
    }
    const [platformRow, cellRow] = await Promise.all(sides.map(async side => {
      try { return await describe(names[side]); }
      catch (err) {
        throw stackFailure(err, side, undefined, approvedInstall?.foundation.stacks.find(stage => stage.side === side),
          "cloudformation:describe-stacks");
      }
    }));
    if (target.mode === "install") {
      if (!approved) {
        const blockers = [platformRow, cellRow].flatMap((row, i) => row ? [{ id: sides[i], code: "INSTALL_STACK_NAME_OCCUPIED",
          name: row.StackName, stackId: row.StackId }] : []);
        if (blockers.length) return { evidence: {}, blockers };
      }
    }
    const [platform] = await Promise.all([readExact("platform", platformRow), readExact("cell", cellRow)]);
    prerequisites = await checkTargetPrerequisites(request, target, platform);
    const preparedBase = foundationPreparation?.foundationResources;
    if (preparedBase) {
      for (const key of ['platformRole', 'cellRole', 'webExecutionRole']) {
        const entry = preparedBase[key];
        if (!entry) continue;
        if (prerequisites.verified[key]?.id !== entry.roleId) prerequisites.blockers.push({ id: key, code: 'PREPARED_ROLE_PHYSICAL_ID_CHANGED' });
        if (entry.trust && prerequisites.verified[key]?.trustSha256 !== hash(entry.trust))
          prerequisites.blockers.push({ id: key, code: 'PREPARED_ROLE_TRUST_CHANGED' });
        if (entry.ownership === 'exclusive') {
          try {
            const [inline, boundary, identity] = await Promise.all([
              call('iam', 'get-role-policy', { RoleName: entry.name, PolicyName: 'TechlongPlatformFoundation' }),
              call('iam', 'get-policy', { PolicyArn: entry.boundary.arn }),
              call('iam', 'get-role', { RoleName: entry.name }),
            ]);
            const version = await call('iam', 'get-policy-version', { PolicyArn: entry.boundary.arn, VersionId: boundary.Policy.DefaultVersionId });
            const doc = value => typeof value === 'string' ? JSON.parse(decodeURIComponent(value)) : value;
            requireFact(identity.Role?.RoleId === entry.roleId && identity.Role.PermissionsBoundary?.PermissionsBoundaryArn === entry.boundary.arn &&
              hash(doc(identity.Role.AssumeRolePolicyDocument)) === hash(entry.trust) && boundary.Policy.PolicyId === entry.boundary.id && hash(doc(inline.PolicyDocument)) === entry.policySha256 &&
              hash(doc(version.PolicyVersion.Document)) === hash(entry.boundary.document), 'PREPARED_ROLE_POLICY_CHANGED');
          } catch (error) {
            prerequisites.blockers.push({ id: key, code: 'PREPARED_ROLE_POLICY_UNCONFIRMED' });
          }
        }
      }
    }
    const retiring = managementRetirement(platform);
    const activeWeb = platform?.template.Resources.TaskDefinition?.Properties.ContainerDefinitions?.find(row => row.Name === "web");
    if (retiring && activeWeb?.Environment?.some(row => row.Name === "TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED" && row.Value === "true")) {
      prerequisites.blockers.push({ id: oldManagementListener, code: "MANAGEMENT_LEGACY_OPENING_ENABLED" });
    }
    prerequisites.blockers.push(...await retirementBlockers(retiring, true));
    const { network, ...external } = prerequisites.verified;
    const evidence = { ...external, network: network?.ownership };
    return { evidence, blockers: prerequisites.blockers };
  }

  function portableFoundation() {
    requireFact(prerequisites && !prerequisites.blockers.length, "PREREQUISITES_UNCONFIRMED");
    return renderPermanentSharedEnvironment(target, prerequisites.verified.network.network);
  }

  async function prepareEnvironment() {
    const { platform, cell, release } = await readAll();
    const { platform: baseTemplate, cell: cellTemplate } = target ? portableFoundation() : legacyFoundation();
    const preserve = platform?.template.Resources ?? {};
    requireFact(!preserve.Service || release, "LIVE_WEB_NOT_ON_SHARED_ROUTE");
    const activeResources = Object.fromEntries(platformWebIds.map(id => [id, preserve[id]]));
    const baseTarget = desiredTemplate(baseTemplate, "platform", release?.domain ?? domain, activeResources);
    const retiring = managementRetirement(platform);
    const stacks = [
      makeStackStage("platform", platform, baseTarget, "environment", retiring ? { [oldManagementListener]: retiring } : {}),
      makeStackStage("cell", cell, desiredTemplate(cellTemplate, "cell", domain), "environment"),
    ];
    if (retiring) stacks.reverse();
    const outstanding = stacks.find(stage => stage.action !== "noop");
    return { action: outstanding?.action ?? "noop", kind: "environment", stacks };
  }

  function legacyFoundation() {
    const [platform, cell] = renderFirstOpenSharedInstallCandidate(staticInputs).stages;
    return { platform: platform.template, cell: cell.template };
  }

  function webDeploymentConfiguration(service, minimum, maximum) {
    const config = service?.deploymentConfiguration;
    return service?.desiredCount === 1 && config?.minimumHealthyPercent === minimum &&
      config.maximumPercent === maximum && config.deploymentCircuitBreaker?.enable === true &&
      config.deploymentCircuitBreaker.rollback === true;
  }

  async function checkWebRollout(current, candidate, legacyOpeningFence) {
    const prior = describeRelease(current);
    if (!target || !prior) return;
    const configuration = candidate.Resources.Service.Properties.DeploymentConfiguration;
    requireFact(candidate.Resources.Service.Properties.DesiredCount === 1 &&
      configuration.MinimumHealthyPercent === 100 && configuration.MaximumPercent === 200 &&
      configuration.DeploymentCircuitBreaker?.Enable === true && configuration.DeploymentCircuitBreaker?.Rollback === true,
    "WEB_ROLLOUT_REQUIRES_HEALTHY_OVERLAP");
    const old = current.template.Resources.Service.Properties.DeploymentConfiguration;
    const response = await call("ecs", "describe-services", { cluster: prior.cluster, services: [prior.serviceArn] });
    const service = only(response.services, "ECS_SERVICE");
    requireFact(!response.failures?.length && service.serviceArn === prior.serviceArn && service.status === "ACTIVE" &&
      service.taskDefinition === prior.taskDefinitionArn && service.runningCount === 1 && service.pendingCount === 0 &&
      service.deployments?.length === 1 && service.deployments[0].rolloutState === "COMPLETED" &&
      webDeploymentConfiguration(service, old.MinimumHealthyPercent, old.MaximumPercent), "WEB_ROLLOUT_SOURCE_UNCONFIRMED");
    const variables = prior.definition.ContainerDefinitions.find(row => row.Name === "web")?.Environment ?? [];
    if (!variables.some(row => row.Name === "TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED" && row.Value === "true")) return;
    if (legacyWebOpeningSource(prior)) {
      verifyLegacyWebOpeningFence(prior, legacyOpeningFence);
      return;
    }
    const tasks = await call("ecs", "list-tasks", { cluster: prior.cluster, serviceName: service.serviceName, desiredStatus: "RUNNING" });
    requireFact(!tasks.nextToken && tasks.taskArns?.length === 1, "WEB_ROLLOUT_SOURCE_UNCONFIRMED");
    const protectedTasks = await call("ecs", "get-task-protection", { cluster: prior.cluster, tasks: tasks.taskArns });
    const protection = only(protectedTasks.protectedTasks, "WEB_OPENING_TASK_PROTECTION_UNCONFIRMED");
    requireFact(!protectedTasks.failures?.length && protection.taskArn === tasks.taskArns[0] &&
      typeof protection.protectionEnabled === "boolean", "WEB_OPENING_TASK_PROTECTION_UNCONFIRMED");
    requireFact(!protection.protectionEnabled, "WEB_OPENING_IN_PROGRESS");
  }

  async function observeWebOverlap(current, stage) {
    const previous = describeRelease(current);
    const service = current.template.Resources.Service.Properties.ServiceName;
    const group = current.bindings.FirstOpenSharedWebTargetGroup.physicalId;
    const { taskArns, nextToken } = await call("ecs", "list-tasks", { cluster: previous.cluster, serviceName: service, desiredStatus: "RUNNING" });
    requireFact(!nextToken && taskArns?.length >= 1 && taskArns.length <= 2 && new Set(taskArns).size === taskArns.length,
      "WEB_ROLLOUT_TASKS_UNCONFIRMED");
    const [{ tasks, failures }, { TargetHealthDescriptions }] = await Promise.all([
      call("ecs", "describe-tasks", { cluster: previous.cluster, tasks: taskArns }),
      call("elbv2", "describe-target-health", { TargetGroupArn: group }),
    ]);
    requireFact(!failures?.length && tasks?.length === taskArns.length &&
      new Set(tasks.map(task => task.taskArn)).size === taskArns.length &&
      tasks.every(task => taskArns.includes(task.taskArn) && task.group === "service:" + service &&
        task.clusterArn === previous.cluster), "WEB_ROLLOUT_TASKS_UNCONFIRMED");
    const nextTasks = tasks.filter(task => task.taskDefinitionArn !== previous.taskDefinitionArn);
    if (nextTasks.length) {
      const { StackResourceDetail: resource } = await cfn("describe-stack-resource", {
        StackName: current.stackId, LogicalResourceId: "TaskDefinition",
      });
      requireFact(resource?.StackId === current.stackId && resource.LogicalResourceId === "TaskDefinition" &&
        resource.ResourceType === "AWS::ECS::TaskDefinition" && nextTasks.every(task => task.taskDefinitionArn === resource.PhysicalResourceId),
      "WEB_ROLLOUT_CANDIDATE_UNCONFIRMED");
      const { taskDefinition } = await call("ecs", "describe-task-definition", { taskDefinition: resource.PhysicalResourceId });
      const intended = stage.target.Resources.TaskDefinition.Properties;
      const expected = intended.ContainerDefinitions.find(row => row.Name === "web");
      const actual = taskDefinition?.containerDefinitions?.find(row => row.name === "web");
      const values = (pairs, key, value) => Object.fromEntries((pairs ?? []).map(row => [row[key], row[value]]));
      requireFact(taskDefinition?.taskDefinitionArn === resource.PhysicalResourceId && taskDefinition.status === "ACTIVE" &&
        taskDefinition.family === intended.Family && taskDefinition.executionRoleArn === intended.ExecutionRoleArn &&
        actual?.image === expected.Image &&
        hash(values(actual.environment, "name", "value")) === hash(values(expected.Environment, "Name", "Value")) &&
        hash(values(actual.secrets, "name", "valueFrom")) === hash(values(expected.Secrets, "Name", "ValueFrom")),
      "WEB_ROLLOUT_CANDIDATE_UNCONFIRMED");
    }
    const health = tasks.map(task => {
      const ip = task.attachments?.flatMap(row => row.details ?? []).find(row => row.name === "privateIPv4Address")?.value;
      const targetHealth = TargetHealthDescriptions?.find(row => row.Target?.Id === ip && row.Target.Port === 3000)?.TargetHealth?.State;
      const revision = task.taskDefinitionArn === previous.taskDefinitionArn ? "previous" : "candidate";
      const expectedImage = revision === "previous" ? previous.imageDigest : stage.imageDigest;
      const running = task.containers?.length === 1 && task.containers[0].lastStatus === "RUNNING" &&
        task.containers[0].imageDigest === expectedImage;
      const ready = task.lastStatus === "RUNNING" && targetHealth === "healthy" &&
        running &&
        (revision === "previous" && [undefined, "UNKNOWN"].includes(task.healthStatus) && !previous.definition.ContainerDefinitions[0].HealthCheck ||
          task.healthStatus === "HEALTHY");
      return { revision, state: task.lastStatus, health: task.healthStatus ?? null, targetHealth: targetHealth ?? null, ready };
    });
    requireFact(health.some(task => task.revision === "previous" && task.ready) ||
      health.some(task => task.revision === "candidate" && task.ready) &&
      (health.some(task => task.revision === "previous" && task.targetHealth === "draining") ||
        rolloutReadback.some(rows => rows.some(task => task.revision === "candidate" && task.ready))),
    "WEB_ROLLOUT_HANDOFF_UNCONFIRMED");
    if (hash(rolloutReadback.at(-1) ?? null) !== hash(health)) rolloutReadback.push(health);
    requireFact(health.some(task => task.ready), "WEB_ROLLOUT_NO_HEALTHY_TARGET");
  }

  async function prepareWeb({ environment, receipt }) {
    const current = await readAll();
    requireFact(environment?.ready && hash(environment) === hash(current.environment), "ENVIRONMENT_CHANGED");
    const release = inputs.release ?? inputs.native?.release;
    requireFact(scopedImage(release?.image), "PINNED_IMAGE");
    const control = inputs.control ?? inputs.native?.control;
    requireFact(control?.database === "techlong_control" && (!control.host || control.host === environment.rds.host),
      "CONTROL_TARGET");
    const priorStripe = target && await readRunningStripe(request, current.release);
    if (target) requireStripeTransition(priorStripe, target, { receipt: receipt?.stripeDrain, now });
    if (priorStripe?.enabled && target.stripe?.enabled === false) {
      requireFact(typeof verifyStripeDrain === "function", "STRIPE_DRAIN_LIVE_READBACK_REQUIRED");
      await verifyStripeDrain(priorStripe);
    }
    await verifyStripePins(request, target ?? {});
    requireFact(target?.firstOpen?.enabled !== true || receipt?.firstOpenEnvironment && receipt.lifecycleReady,
      "OPENING_INSTALLATION_RECEIPT");
    const openingVariables = target?.firstOpen?.enabled === true ?
      await verifyPermanentOpeningInstallation(request, target, environment, receipt.firstOpenEnvironment, control) : undefined;
    let openingIam;
    if (openingVariables) {
      const installation = readFirstOpenInstallation(openingVariables, receipt.firstOpenEnvironment);
      const iam = renderPermanentFirstOpenIamCandidate({ environment: receipt.firstOpenEnvironment, installation,
        webExecutionSecrets: [target.rds.ca.pin, ...Object.values(control.logins), ...platformStripePins(target)],
        roles: target.roles });
      openingIam = await verifyPermanentOpeningIam(request, iam);
    }
    const template = target ? renderPermanentSharedWeb(target, environment, portableFoundation(), release, control, receipt?.firstOpenEnvironment,
      { purchaseReady: receipt?.purchaseReady, stripeReady: receipt?.stripeReady, openingVariables }) :
      legacyWebTemplate(current, environment, release, control, receipt);
    const existingOpeningRole = current.platform.template.Resources.FirstOpenWebTaskRole;
    if (existingOpeningRole && !template.Resources.FirstOpenWebTaskRole) {
      // Turning off opening removes the task binding. Retiring its role is a separate operation.
      template.Resources.FirstOpenWebTaskRole = existingOpeningRole;
    }
    const stage = makeStackStage("platform", current.platform, template, "web");
    if (stage.action !== "noop") await checkWebRollout(current.platform, template, receipt?.legacyOpeningFence);
    const [registry, path] = release.image.split(/\/(.*)/s);
    const repositoryName = path.split("@")[0];
    const imageDigest = digestOf(release.image);
    requireFact(registry.startsWith(scope.account + ".dkr.ecr." + scope.region + "."), "REGISTRY_SCOPE");
    const ecr = await call("ecr", "describe-images", { registryId: scope.account, repositoryName, imageIds: [{ imageDigest }] });
    const image = only(ecr.imageDetails, "ECR_IMAGE");
    requireFact(image.registryId === scope.account && image.repositoryName === repositoryName && image.imageDigest === imageDigest, "ECR_DIGEST");
    const secrets = template.Resources.TaskDefinition.Properties.ContainerDefinitions[0].Secrets;
    const configuredPins = target && [target.rds.ca.pin, ...Object.values(control.logins), ...platformStripePins(target)];
    const versions = await Promise.all(secrets.map(async secret => {
      const pieces = secret.ValueFrom.split(":");
      const arn = pieces.slice(0, 7).join(":");
      const version = pieces[9];
      const result = await call("secretsmanager", "describe-secret", { SecretId: arn });
      const pin = configuredPins && configuredPins.find(item => item.arn === arn && item.versionId === version && item.jsonKey === pieces[7]);
      requireFact(result.ARN === arn && !result.DeletedDate && typeof version === "string" &&
        Object.hasOwn(result.VersionIdsToStages ?? {}, version) && (!target || pin &&
          (pin.kmsKeyArn ? result.KmsKeyId === pin.kmsKeyArn : !result.KmsKeyId || result.KmsKeyId === "alias/aws/secretsmanager")), "SECRET_VERSION");
      return { arn, version };
    }));
    let executionRole;
    if (target) {
      const taskRole = template.Resources.TaskDefinition.Properties.TaskRoleArn;
      await checkLegacyStackPassRole(request, target, [target.roles.webExecution, ...(typeof taskRole === "string" ? [taskRole] : [])]);
      const dns = await call("route53", "list-resource-record-sets", { HostedZoneId: target.edge.hostedZoneId,
        StartRecordName: domain + ".", MaxItems: "100" });
      const exact = dns.ResourceRecordSets?.filter(record => dnsName(record.Name) === domain && ["A", "CNAME"].includes(record.Type));
      requireFact(exact && (!dns.IsTruncated || dnsName(dns.NextRecordName) !== domain) && (current.release ?
        exact.length === 1 && exact[0].Type === "A" && !exact[0].SetIdentifier &&
          dnsName(exact[0].AliasTarget?.DNSName) === dnsName(environment.alb.dnsName) &&
          exact[0].AliasTarget.HostedZoneId === environment.alb.canonicalHostedZoneId : exact.length === 0), "WEB_DNS_OWNERSHIP");
      executionRole = await checkTargetWebRole(request, target, configuredPins.filter(pin => versions.some(row => row.arn === pin.arn)), release.image);
    }
    const firstOpenInputs = target?.firstOpen && await verifyPermanentFirstOpenInputs(request, target);
    return { ...stage, domain, image: release.image, imageDigest, versions, ...(executionRole && { executionRole }),
      ...(priorStripe && stage.action !== "noop" && { priorStripe, ...(receipt?.stripeDrain && { stripeDrain: receipt.stripeDrain }) }),
      ...(receipt?.legacyOpeningFence && { legacyOpeningFence: receipt.legacyOpeningFence }),
      ...(firstOpenInputs && { firstOpenInputs }), ...(openingIam && { openingIam }) };
  }

  function legacyWebTemplate(current, environment, release, control, receipt) {
    const [prerequisite, cell] = renderFirstOpenSharedInstallCandidate(staticInputs).stages;
    const active = inputs.native?.enableOpening ?? false;
    requireFact(!active || (current.platform.stackId === WEB_INSTALL_STACKS.platform && current.cell.stackId === WEB_INSTALL_STACKS.cell &&
      inputs.native?.resourceBinding?.selection.hostname !== domain &&
      inputs.native?.resourceBinding?.inspector?.sampling?.persistence?.bucket === environment.media.bucket &&
      inputs.native?.resourceBinding?.inspector?.sampling?.mediaPublicBaseUrl === environment.media.publicBaseUrl), "OPENING_SCOPE");
    const native = {
      ...inputs.native,
      release, control: { ...control, host: environment.rds.host },
      reviewed: { ...inputs.native?.reviewed, platformTemplateSha256: prerequisite.runtimeTemplateSha256,
        cellTemplateSha256: cell.runtimeTemplateSha256, readbackSha256: hash(environment),
        rdsInstanceIdentifier: environment.rds.identifier, rdsHost: environment.rds.host, rdsResourceId: environment.rds.resourceId,
        ingress: environment.ingress, publicSubnets: environment.publicSubnets },
      evidence: { ...inputs.native?.evidence, ...receipt?.evidence },
    };
    return desiredTemplate(renderFirstOpenSharedInstallCandidate({ ...staticInputs, native }).stages[2].template, "platform", domain);
  }

  async function poll(check, code) {
    const before = now() + waitMs;
    for (;;) {
      const result = await check();
      if (result) return result;
      requireFact(now() < before, code);
      await sleep(Math.min(10_000, before - now()));
    }
  }

  async function runStackStage(stage, { token, writeOnce, resuming }) {
    const name = changeSetName(stage, token);
    const current = await readExact(stage.side);
    if (readTarget(stage, current)) return;
    requireFact(stage.action !== "noop" && hash(snapshot(current)) === hash(stage.before), "UNAPPROVED_STACK_DRIFT");
    if (stage.kind === "web") await checkWebRollout(current, stage.target, stage.legacyOpeningFence);
    if (stage.removal) {
      const retirement = managementRetirement(current);
      requireFact(hash(retirement) === hash(stage.removal[oldManagementListener]) &&
        (await retirementBlockers(retirement, false)).length === 0, "MANAGEMENT_LISTENER_STILL_IN_USE");
    }
    const key = stage.kind + "/" + stage.side;
    const other = current ? await rotateRead("list-change-sets", { StackName: current.stackId }, "Summaries") : [];
    requireFact(!other.some(row => row.ChangeSetName !== name &&
      (row.ExecutionStatus === "AVAILABLE" || ["CREATE_PENDING", "CREATE_IN_PROGRESS", "DELETE_PENDING", "DELETE_IN_PROGRESS"].includes(row.Status))),
    "OTHER_CHANGE_SET");
    const plan = changeRequest(stage, token, current);
    const pendingInstall = target?.mode === "install" && await describe(stage.name);
    const pendingUpdate = stage.kind === "web" && resuming && current && other.find(row => row.ChangeSetName === name);
    let changeRef;
    if (pendingInstall) {
      requireFact(approvedInstall?.token === token && pendingInstall.StackStatus === "REVIEW_IN_PROGRESS" &&
        targetOwnsStack(target, stage.side, pendingInstall), "APPROVED_INSTALL_STACK_STATE");
      changeRef = (await readInstallChange(stage, token, pendingInstall)).ref;
    } else if (pendingUpdate) {
      requireFact(pendingUpdate.StackId === current.stackId && pendingUpdate.ChangeSetId?.startsWith(
        `arn:${scope.partition}:cloudformation:${scope.region}:${scope.account}:changeSet/${name}/`
      ), "CHANGE_SET_ACK");
      changeRef = { StackName: current.stackId, ChangeSetName: pendingUpdate.ChangeSetId };
    } else {
      const ack = await writeOnce(key + "/create", plan, () => cfn("create-change-set", plan));
      requireFact(typeof ack?.Id === "string" && ack.Id.startsWith(
        `arn:${scope.partition}:cloudformation:${scope.region}:${scope.account}:changeSet/${name}/`
      ) && (!current || ack.StackId === current.stackId), "CHANGE_SET_ACK");
      changeRef = { StackName: normalizeStackId(scope, stage.name, ack.StackId), ChangeSetName: ack.Id };
      if (target?.mode === "install") knownInstallChanges.set(stage.side, installChangeId(stage, token, ack.Id));
    }
    const { StackName: stackId, ChangeSetName: changeSetId } = changeRef;
    const preview = await poll(async () => {
      const response = await cfn("describe-change-set", changeRef);
      requireFact(response.Status !== "FAILED", "CHANGE_SET_CREATION_FAILED");
      return response.Status === "CREATE_COMPLETE" ? response : null;
    }, "CHANGE_SET_CREATION_WAIT");
    reviewChangeSet(preview, stage, changeSetId, stackId);
    await checkChangeTemplate(stage, changeRef);
    if (current) {
      const beforeExecute = await readExact(stage.side);
      requireFact(hash(snapshot(beforeExecute)) === hash(stage.before), "STACK_CHANGED_BEFORE_EXECUTE");
      if (stage.kind === "web") {
        await checkWebRollout(beforeExecute, stage.target, stage.legacyOpeningFence);
        if (target) {
          const live = await readRunningStripe(request, describeRelease(beforeExecute));
          requireFact(hash(live) === hash(stage.priorStripe ?? null), "STRIPE_RUNNING_APPROVAL_CHANGED");
          requireStripeTransition(live, target, { receipt: stage.stripeDrain, now });
          if (live?.enabled && target.stripe?.enabled === false) await verifyStripeDrain(live);
        }
      }
    } else {
      const pending = await describe(stage.name, stackId);
      requireFact(pending?.StackStatus === "REVIEW_IN_PROGRESS", "CREATE_STACK_CHANGED_BEFORE_EXECUTE");
    }
    if (stage.removal) requireFact((await retirementBlockers(stage.removal[oldManagementListener], false)).length === 0,
      "MANAGEMENT_LISTENER_STILL_IN_USE");
    const execute = executeRequest(changeRef, name);
    await writeOnce(key + "/execute", execute, () => cfn("execute-change-set", execute));
    await poll(async () => {
      const status = await describe(stage.name, stackId);
      if (target && current && stage.kind === "web" && status?.StackStatus === "UPDATE_IN_PROGRESS") {
        await observeWebOverlap(current, stage);
      }
      let change;
      try { change = await cfn("describe-change-set", changeRef); }
      catch (err) {
        if (target?.mode === "install" && status?.StackStatus === "CREATE_COMPLETE" && missingChangeSet(err)) {
          requireFact(readTarget(stage, await readExact(stage.side, status)), "STACK_TARGET_READBACK");
          return true;
        }
        throw stackFailure(err, stage.side, status, stage, "cloudformation:describe-change-set", changeSetId);
      }
      requireFact(status && change.ChangeSetId === changeSetId && change.StackId === stackId, "CHANGE_SET_READBACK_BINDING");
      const settledRollback = status.StackStatus === "UPDATE_ROLLBACK_COMPLETE" &&
        (change.ExecutionStatus === "EXECUTE_COMPLETE" || (status.LastUpdatedTime ?? status.CreationTime) !== stage.before?.lastUpdatedAt);
      requireFact(!["EXECUTE_FAILED", "OBSOLETE"].includes(change.ExecutionStatus) && !settledRollback &&
        !["UPDATE_ROLLBACK_FAILED", "ROLLBACK_COMPLETE", "ROLLBACK_FAILED", "CREATE_FAILED",
          "UPDATE_FAILED", "DELETE_FAILED"].includes(status.StackStatus), "STACK_APPLY_FAILED");
      return change.ExecutionStatus === "EXECUTE_COMPLETE" && stable.has(status.StackStatus) ? true : null;
    }, "STACK_APPLY_WAIT");
    requireFact(readTarget(stage, await readExact(stage.side)), "STACK_TARGET_READBACK");
  }

  async function applyStage(stage, options) {
    const stacks = stage.kind === "environment" ? stage.stacks : [stage];
    for (const plan of stacks) {
      try { await runStackStage(plan, options); }
      catch (err) { throw stackFailure(err, plan.side, undefined, plan, "cloudformation"); }
    }
    if (target && stage.kind === "environment" && stage.action !== "noop") {
      const network = await targetNetwork(request, target, await readExact("platform"));
      requireFact(!network.blockers.length, "NETWORK_READBACK");
    }
  }

  async function confirmApprovedFoundation(approved, publishedWeb) {
    const proposed = await prepareEnvironment();
    requireFact(approved.stacks.length === sides.length, "APPROVED_FOUNDATION_SCOPE");
    requireFact(new Set(approved.stacks.map(stage => stage.side)).size === sides.length &&
      (!approved.stacks.some(stage => stage.removal) || approved.stacks[0].side === "cell"), "APPROVED_FOUNDATION_STAGE_ORDER");
    for (const stage of approved.stacks) {
      const current = proposed.stacks.find(row => row.side === stage.side);
      requireFact(current, "APPROVED_FOUNDATION_SCOPE");
      if (publishedWeb?.kind === "web" && stage.side === "platform" && stage.action === "noop" &&
          current.action === "noop" && readTarget(publishedWeb, current.before)) continue;
      requireFact(hash(current) === hash(stage) || (current.side === stage.side && current.action === "noop" &&
        readTarget(stage, { ...current.before })), "UNAPPROVED_STACK_DRIFT");
    }
  }

  async function verifyWeb({ stage, environment, release, previous }) {
    const wanted = stage ?? previous ?? release;
    requireFact(wanted && environment?.ready, "WEB_VERIFICATION_CONTEXT");
    return poll(async () => {
      const actual = await readAll();
      const target = actual.release;
      requireFact(actual.environment?.ready && actual.environment.rds.resourceId === environment.rds.resourceId &&
        actual.environment.rds.host === environment.rds.host && actual.environment.alb.arn === environment.alb.arn,
      "WEB_CHANGED_SHARED_TARGET");
      if (!target || target.imageDigest !== wanted.imageDigest || target.domain !== wanted.domain) return null;
      if (stage) requireFact(readTarget(stage, actual.platform), "WEB_TEMPLATE_READBACK");
      if (!stage) requireFact(target.taskDefinitionArn === wanted.taskDefinitionArn && target.serviceArn === wanted.serviceArn,
        "PREVIOUS_WEB_PHYSICAL_BINDING");
      const serviceBinding = { cluster: target.cluster, services: [target.serviceArn] };
      const [serviceResponse, taskDefinitionResponse] = await Promise.all([
        call("ecs", "describe-services", serviceBinding),
        call("ecs", "describe-task-definition", { taskDefinition: target.taskDefinitionArn }),
      ]);
      const service = only(serviceResponse.services, "ECS_SERVICE");
      requireFact(!serviceResponse.failures?.length && service.serviceArn === target.serviceArn && service.status === "ACTIVE" &&
        service.launchType === "FARGATE" && service.enableExecuteCommand === false &&
        service.loadBalancers?.length === 1 && service.loadBalancers[0].targetGroupArn === actual.environment.ingress.webTargetGroupArn &&
        service.loadBalancers[0].containerName === "web" && service.loadBalancers[0].containerPort === 3000,
      "ECS_BINDING");
      const network = service.networkConfiguration?.awsvpcConfiguration;
      const expected = actual.platform.template.Resources.Service.Properties.DeploymentConfiguration;
      requireFact(webDeploymentConfiguration(service, expected.MinimumHealthyPercent, expected.MaximumPercent) &&
        service.platformVersion === "1.4.0" && network?.assignPublicIp === "ENABLED" &&
        hash((network.subnets ?? []).slice().sort()) === hash(actual.environment.publicSubnets.map(row => row.id).sort()) &&
        hash(network.securityGroups ?? []) === hash([actual.platform.bindings.FirstOpenPlatformWebSecurityGroup.physicalId]),
      "ECS_DEPLOYMENT_CONFIGURATION");
      if (service.taskDefinition !== target.taskDefinitionArn || service.pendingCount !== 0 || service.runningCount !== 1 ||
          service.deployments?.length !== 1 || service.deployments[0].rolloutState !== "COMPLETED") return null;
      const td = taskDefinitionResponse.taskDefinition;
      const container = only(td?.containerDefinitions, "TASK_CONTAINER");
      const intended = only(target.definition.ContainerDefinitions, "TASK_TEMPLATE_CONTAINER");
      const expectedHealth = intended.HealthCheck && { command: intended.HealthCheck.Command, interval: intended.HealthCheck.Interval,
        timeout: intended.HealthCheck.Timeout, retries: intended.HealthCheck.Retries, startPeriod: intended.HealthCheck.StartPeriod };
      const sameByName = (a, b) => hash((a ?? []).slice().sort((x, y) => x.name.localeCompare(y.name))) ===
        hash((b ?? []).slice().sort((x, y) => x.name.localeCompare(y.name)));
      const roleName = actual.platform.bindings.FirstOpenWebTaskRole?.physicalId;
      const taskRole = typeof target.definition.TaskRoleArn === "string" ? target.definition.TaskRoleArn :
        target.definition.TaskRoleArn ? `arn:${scope.partition}:iam::${scope.account}:role/${roleName}` : undefined;
      requireFact(td.taskDefinitionArn === target.taskDefinitionArn && td.status === "ACTIVE" && td.networkMode === "awsvpc" &&
        td.family === target.definition.Family && td.executionRoleArn === target.definition.ExecutionRoleArn &&
        td.taskRoleArn === taskRole && td.requiresCompatibilities?.includes("FARGATE") &&
        td.cpu === target.definition.Cpu && td.memory === target.definition.Memory &&
        container.name === "web" && container.image === target.image &&
        hash(container.command ?? []) === hash(intended.Command) && !container.logConfiguration &&
        hash(container.healthCheck ?? null) === hash(expectedHealth ?? null) &&
        sameByName(container.secrets, intended.Secrets.map(s => ({ name: s.Name, valueFrom: s.ValueFrom }))) &&
        sameByName(container.environment, intended.Environment.map(e => ({ name: e.Name, value: e.Value }))),
      "TASK_DEFINITION_BINDING");
      const active = await call("ecs", "list-tasks", { cluster: target.cluster, serviceName: service.serviceName, desiredStatus: "RUNNING" });
      if (active.nextToken || active.taskArns?.length !== 1) return null;
      const runtime = await call("ecs", "describe-tasks", { cluster: target.cluster, tasks: active.taskArns });
      const task = only(runtime.tasks, "RUNNING_TASK");
      const running = only(task.containers, "RUNNING_CONTAINER");
      const privateIp = task.attachments?.flatMap(a => a.details ?? []).find(d => d.name === "privateIPv4Address")?.value;
      if (runtime.failures?.length || !privateIp || task.taskArn !== active.taskArns[0] || task.lastStatus !== "RUNNING" ||
          task.taskDefinitionArn !== target.taskDefinitionArn || running.lastStatus !== "RUNNING" || running.imageDigest !== target.imageDigest ||
          intended.HealthCheck && task.healthStatus !== "HEALTHY") return null;
      const { webTargetGroupArn, httpsListenerArn } = actual.environment.ingress;
      const [health, rule, dns] = await Promise.all([
        call("elbv2", "describe-target-health", { TargetGroupArn: webTargetGroupArn }),
        call("elbv2", "describe-rules", { RuleArns: [actual.platform.bindings.FirstOpenSharedWebListenerRule.physicalId] }),
        call("route53", "list-resource-record-sets", { HostedZoneId: target.zoneId, StartRecordName: target.domain + ".",
          StartRecordType: "A", MaxItems: "1" }),
      ]);
      const route = only(rule.Rules, "ALB_RULE");
      requireFact(route.RuleArn === actual.platform.bindings.FirstOpenSharedWebListenerRule.physicalId &&
        route.RuleArn.startsWith(httpsListenerArn.replace(":listener/", ":listener-rule/") + "/") &&
        route.Conditions?.length === 1 && route.Conditions[0].Field === "host-header" &&
        hash(route.Conditions[0].HostHeaderConfig?.Values ?? []) === hash([target.domain]) &&
        route.Actions?.length === 1 && route.Actions[0].Type === "forward" && route.Actions[0].TargetGroupArn === webTargetGroupArn,
      "ALB_ROUTE");
      const record = only(dns.ResourceRecordSets, "DNS_RECORD");
      requireFact(dnsName(record.Name) === target.domain && record.Type === "A" && !record.SetIdentifier &&
        dnsName(record.AliasTarget?.DNSName) === dnsName(actual.environment.alb.dnsName) &&
        record.AliasTarget.HostedZoneId === actual.environment.alb.canonicalHostedZoneId && record.AliasTarget.EvaluateTargetHealth === true,
      "DNS_BINDING");
      if (health.TargetHealthDescriptions?.length !== 1 || !health.TargetHealthDescriptions.some(h =>
        h.Target?.Id === privateIp && h.Target.Port === 3000 && h.TargetHealth?.State === "healthy")) return null;
      return { verified: true, stackId: target.stackId, stackStatus: target.stackStatus, serviceArn: target.serviceArn,
        taskArn: task.taskArn, taskDefinitionArn: target.taskDefinitionArn, imageDigest: running.imageDigest,
        domain: target.domain, url: "https://" + target.domain, targetHealthy: true, dnsAliasVerified: true,
        rdsResourceId: actual.environment.rds.resourceId };
    }, "WEB_ACCEPTANCE_WAIT");
  }

  return { inspect, prepareEnvironment, prepareWeb, applyStage, verifyWeb, completedStages: () => [...completedInstalls.values()],
    rolloutReadback: () => [...rolloutReadback],
    ...(target && { preflight, confirmApprovedFoundation }) };
}
