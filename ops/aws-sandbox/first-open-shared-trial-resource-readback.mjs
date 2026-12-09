import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import {
  FIRST_OPEN_SHARED_RDS_ENGINE_VERSION as engineVersion,
  FIRST_OPEN_SHARED_RDS_INSTANCE_ID as dbInstanceIdentifier,
  isFirstOpenSharedRdsEndpoint,
} from '../../lib/deployments/execution/first-open-shared-rds.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const vpc = 'vpc-011dab69fff93972b';
const platform = `arn:aws:cloudformation:${region}:${account}:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`;
const dbInstanceArn = `arn:aws:rds:${region}:${account}:db:${dbInstanceIdentifier}`;
const kmsKey = `arn:aws:kms:${region}:${account}:key/637acceb-4c09-49d5-ac95-7ff8b22069a9`;
const albName = 'techlong-sandbox-shared-v1';
const albArnPattern = new RegExp(`^arn:aws:elasticloadbalancing:${region}:${account}:loadbalancer/(app/${albName}/[a-f0-9]{16})$`);
const id = (prefix, value) => typeof value === 'string' && new RegExp(`^${prefix}-(?:[a-f0-9]{8}|[a-f0-9]{17})$`).test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const time = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const rdsAbsentCodes = new Set(['DBInstanceNotFound', 'DBInstanceNotFoundFault']);
const albAbsentCodes = new Set(['LoadBalancerNotFound', 'LoadBalancerNotFoundException']);

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_RESOURCE_' + code);
}

function expectOne(result, field) {
  need(page(result, field) && result[field].length === 1, 'EXACT_RESULT');
  return result[field][0];
}

function page(result, field) {
  return object(result) && Array.isArray(result[field]) &&
    ![result.NextToken, result.nextToken, result.Marker, result.NextMarker].some(Boolean) && result.IsTruncated !== true;
}

function exactAlb(arn) {
  return typeof arn === 'string' && albArnPattern.exec(arn)?.[1];
}

/** Parameters for the original exact request families. The caller enforces their shared limits and deadlines. */
export function firstOpenSharedTrialResourceSelector(key, { albArn } = {}) {
  if (['rdsForward', 'rdsBeforeDisarm', 'rdsAfterDisarm', 'rdsFinal'].includes(key)) {
    return { service: 'rds', action: 'describe-db-instances', parameters: { DBInstanceIdentifier: dbInstanceIdentifier } };
  }
  if (key === 'albForward') {
    return { service: 'elbv2', action: 'describe-load-balancers', parameters: { Names: [albName] } };
  }
  const suffix = exactAlb(albArn);
  need(suffix, 'ALB_ARN');
  if (key === 'albFinal') {
    return { service: 'elbv2', action: 'describe-load-balancers', parameters: { LoadBalancerArns: [albArn] } };
  }
  need(key === 'albEniForward' || key === 'albEniFinal', 'SELECTOR');
  return { service: 'ec2', action: 'describe-network-interfaces', parameters: {
    Filters: [{ Name: 'vpc-id', Values: [vpc] }, { Name: 'description', Values: ['ELB ' + suffix] }], MaxResults: 100,
  } };
}

function rdsStatus(result, expectedGroup, expectedProtection, earliest, observedAt) {
  const row = expectOne(result, 'DBInstances');
  const groups = row?.VpcSecurityGroups;
  const created = time(row?.InstanceCreateTime);
  need(row?.DBInstanceIdentifier === dbInstanceIdentifier && row.DBInstanceArn === dbInstanceArn &&
    /^db-[A-Z0-9]{16,32}$/.test(row.DbiResourceId ?? '') && row.DBSubnetGroup?.VpcId === vpc &&
    row.DBInstanceClass === 'db.t4g.micro' && row.Engine === 'postgres' && row.EngineVersion === engineVersion &&
    row.StorageType === 'gp3' && row.AllocatedStorage === 20 && row.StorageEncrypted === true && row.KmsKeyId === kmsKey &&
    row.MultiAZ === false && row.PubliclyAccessible === false && row.DeletionProtection === expectedProtection &&
    row.Endpoint?.Port === 5432 && isFirstOpenSharedRdsEndpoint(row.Endpoint?.Address) &&
    Array.isArray(groups) && groups.length === 1 && groups[0].VpcSecurityGroupId === expectedGroup && groups[0].Status === 'active' &&
    created >= Math.floor(earliest / 1000) * 1000 && created <= observedAt, 'RDS_IDENTITY_OR_CONFIGURATION');
  need(row.DBInstanceStatus === 'available' && object(row.PendingModifiedValues ?? {}) &&
    Object.keys(row.PendingModifiedValues ?? {}).length === 0, 'RDS_NOT_AVAILABLE');
  const managedMaster = row.MasterUserSecret;
  if (managedMaster !== undefined) {
    need(row.MasterUsername === 'techlongadmin' && managedMaster?.SecretStatus === 'active' &&
      /^arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-[A-Za-z0-9-]+$/.test(managedMaster.SecretArn ?? ''),
    'RDS_MANAGED_MASTER_METADATA');
  }
  return { dbInstanceIdentifier, dbInstanceArn, dbiResourceId: row.DbiResourceId, createdAt: new Date(created).toISOString(),
    status: row.DBInstanceStatus, deletionProtection: row.DeletionProtection, targetGroupId: expectedGroup,
    endpoint: row.Endpoint.Address, port: row.Endpoint.Port, engineVersion,
    ...(managedMaster && { masterUsername: row.MasterUsername, masterUserSecretArn: managedMaster.SecretArn,
      masterUserSecretStatus: managedMaster.SecretStatus }) };
}

function albState(result, arn, expectedSubnets) {
  const row = expectOne(result, 'LoadBalancers');
  need(row?.LoadBalancerArn === arn && row.LoadBalancerName === albName && row.VpcId === vpc &&
    row.Type === 'application' && row.Scheme === 'internet-facing' && row.IpAddressType === 'ipv4' && row.State?.Code === 'active' &&
    Array.isArray(row.AvailabilityZones) && row.AvailabilityZones.length === 2 &&
    new Set(row.AvailabilityZones.map(zone => zone?.ZoneName)).size === 2 &&
    expectedSubnets.every(subnet => row.AvailabilityZones.some(zone => zone?.SubnetId === subnet)), 'ALB_IDENTITY_OR_CONFIGURATION');
  return { albArn: arn, subnetIds: [...expectedSubnets].sort() };
}

function albInterfaces(result, arn, subnetIds) {
  need(page(result, 'NetworkInterfaces'), 'ENI_PAGE');
  const description = 'ELB ' + exactAlb(arn);
  const interfaces = result.NetworkInterfaces.map(row => {
    need(row?.VpcId === vpc && row.Description === description && subnetIds.includes(row.SubnetId) &&
      id('eni', row.NetworkInterfaceId) && row.RequesterManaged === true && row.Status === 'in-use' &&
      ['interface', 'load_balancer'].includes(row.InterfaceType) && (row.OwnerId === undefined || row.OwnerId === account) &&
      Array.isArray(row.PrivateIpAddresses ?? []), 'ALB_ENI_SCOPE');
    const addresses = [row.Association, ...(row.PrivateIpAddresses ?? []).map(item => item?.Association)]
      .flatMap(association => association?.PublicIp === undefined ? [] : [association.PublicIp]);
    need(addresses.every(isIPv4), 'PUBLIC_IPV4');
    return { id: row.NetworkInterfaceId, subnetId: row.SubnetId, publicIpv4: [...new Set(addresses)].sort() };
  });
  need(new Set(interfaces.map(row => row.id)).size === interfaces.length, 'DUPLICATE_ENI');
  return interfaces.sort((left, right) => left.id.localeCompare(right.id));
}

function confirmedStage(stage, scope, now) {
  const confirmed = time(stage?.observedAt);
  const started = time(stage?.startedAt);
  need(stage?.state === 'confirmed' && stage.trialScopeSha256 === scope && stage.stackId === platform &&
    stage.stackStatus === 'UPDATE_COMPLETE' && digest(stage.readbackSha256) && digest(stage.templateSha256) &&
    typeof stage.changeSetArn === 'string' && stage.changeSetArn.startsWith(`arn:aws:cloudformation:${region}:${account}:changeSet/t42p-`) &&
    started <= confirmed && confirmed <= now, 'STACK_STAGE');
  return started;
}

function physical(stage, logicalId, type) {
  const binding = stage.bindings?.[logicalId];
  need(binding?.type === type && typeof binding.physicalId === 'string', 'PHYSICAL_BINDING');
  return binding.physicalId;
}

async function typedAbsence(read, key, parameters, codes) {
  try { await read(key, parameters); }
  catch (error) {
    if (error?.message === 'T42_PROFILE_CLI_PROVIDER_ERROR' && codes.has(error.awsErrorCode)) return error.awsErrorCode;
    throw error;
  }
  need(false, 'TYPED_ABSENCE_REQUIRED');
}

function receipt(evidence) {
  return Object.freeze({ ...evidence, readbackSha256: hash(evidence) });
}

function linkedObservation(observation, lower, upper) {
  const observed = time(observation?.observedAt);
  return digest(observation?.readbackSha256) && observed >= lower && observed <= upper;
}

/** Accept a separate zero-connection proof. DescribeDBInstances only supplies identity, state and deletion protection. */
function connectionProof(row, scope, ownership, after, observed) {
  const approvedProbe = row?.source === 'approved-database-observation' && digest(row.approvalSha256) &&
    row.approvalSha256 !== scope;
  const observedWithoutConnection = row?.source === 'verified-network-and-attempt-ledger' &&
    digest(row.networkReadbackSha256) && digest(row.attemptLedgerSha256) && row.neverConnected === true;
  need((approvedProbe || observedWithoutConnection) && row.trialScopeSha256 === scope &&
    row.dbInstanceArn === dbInstanceArn && row.dbiResourceId === ownership.dbiResourceId &&
    row.ownershipReadbackSha256 === ownership.readbackSha256 && row.afterReadbackSha256 === after.readbackSha256 &&
    row.activeConsumers === 0 && row.openDbConnections === 0 && row.syntheticOnly === true &&
    linkedObservation(row, time(after.observedAt), observed), 'INDEPENDENT_CONNECTION_PROOF');
  return row.readbackSha256;
}

function exactReleaseProof(evidence, edge, scope, earliest, now) {
  if (evidence === undefined) return false;
  const expected = edge.interfaces.map(row => row.id).sort();
  const oneExactFilter = evidence?.source === 'approved-independent-eni-id-filter' && evidence.operation === 'DescribeNetworkInterfaces' &&
    evidence.complete === true && evidence.returnedCount === 0 && Array.isArray(evidence.filterIds) &&
    isDeepStrictEqual([...evidence.filterIds].sort(), expected);
  const individuallyAbsent = evidence?.source === 'approved-independent-exact-eni-lookup' &&
    Array.isArray(evidence.rows) && evidence.rows.length === expected.length &&
    evidence.rows.every(row => row?.errorCode === 'InvalidNetworkInterfaceID.NotFound' &&
      linkedObservation(row, earliest, time(evidence.observedAt))) &&
    isDeepStrictEqual(evidence.rows.map(row => row.id).sort(), expected);
  need((oneExactFilter || individuallyAbsent) && evidence.trialScopeSha256 === scope &&
    digest(evidence.approvalSha256) && evidence.approvalSha256 !== scope &&
    evidence.edgeReadbackSha256 === edge.readbackSha256 && linkedObservation(evidence, earliest, now), 'EXACT_ENI_RELEASE_PROOF');
  return true;
}

/**
 * Read only explicitly bounded provider operations. `read(key, parameters)` supplies native gate/accounting;
 * official not-found results must be typed native Profile errors. `now()` is the same execution-window clock.
 * Separate proof inputs record dual readbacks: connection evidence from an approved database observation or a
 * verified closed network + no-attempt ledger, and per-ENI exact absence under a separate approved read scope.
 */
export function createFirstOpenSharedTrialResourceReadback({ trialScopeSha256, read, now = Date.now } = {}) {
  need(digest(trialScopeSha256) && typeof read === 'function' && typeof now === 'function', 'CONTEXT');
  const scope = trialScopeSha256;
  const owners = new Map();
  const edges = new Map();
  const finalEdges = new Map();
  const observe = (key, target) => read(key, firstOpenSharedTrialResourceSelector(key, target).parameters);
  const absent = (key, codes, target) => typedAbsence(read, key, firstOpenSharedTrialResourceSelector(key, target).parameters, codes);
  const stamp = () => new Date(now()).toISOString();
  const known = (proof, stored) => digest(proof?.readbackSha256) && isDeepStrictEqual(proof, stored.get(proof.readbackSha256));

  async function observeForward({ forward, preflightRdsName } = {}) {
    const started = confirmedStage(forward, scope, now());
    const nameAbsence = preflightRdsName?.evidence;
    need(preflightRdsName?.key === 'rdsName' && preflightRdsName.passed === true && nameAbsence?.exists === false &&
      rdsAbsentCodes.has(nameAbsence.providerCode) && time(preflightRdsName.observedAt) < started &&
      /-forward\//.test(forward.changeSetArn), 'PRETRIAL_RDS_NAME');
    const rdsId = physical(forward, 'FirstOpenPostgresDatabase', 'AWS::RDS::DBInstance');
    const targetGroup = physical(forward, 'FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup');
    const albArn = physical(forward, 'FirstOpenSharedAlb', 'AWS::ElasticLoadBalancingV2::LoadBalancer');
    const subnets = ['FirstOpenSharedApplicationSubnetA', 'FirstOpenSharedApplicationSubnetB'].map(logicalId =>
      physical(forward, logicalId, 'AWS::EC2::Subnet'));
    need(rdsId === dbInstanceIdentifier && id('sg', targetGroup) && exactAlb(albArn) &&
      subnets[0] !== subnets[1] && subnets.every(value => id('subnet', value)), 'FORWARD_PHYSICAL_IDS');
    const rds = rdsStatus(await observe('rdsForward'), targetGroup, true, started, now());
    const ownership = receipt({ ...rds, logicalId: 'FirstOpenPostgresDatabase', ownerStackId: platform,
      installChangeSetArn: forward.changeSetArn, installReadbackSha256: forward.readbackSha256,
      createdByTrial: true, nameAbsentBeforeTrial: true, trialScopeSha256: scope, observedAt: stamp() });
    const alb = albState(await observe('albForward'), albArn, subnets);
    const interfaces = albInterfaces(await observe('albEniForward', { albArn }), albArn, alb.subnetIds);
    need(subnets.every(subnet => interfaces.some(row => row.subnetId === subnet)), 'ALB_ENI_COVERAGE');
    for (const iface of interfaces) Object.freeze(iface.publicIpv4);
    const edge = receipt({ ...alb, subnetIds: Object.freeze(alb.subnetIds),
      interfaces: Object.freeze(interfaces.map(row => Object.freeze(row))), installReadbackSha256: forward.readbackSha256,
      trialScopeSha256: scope, observedAt: stamp() });
    owners.set(ownership.readbackSha256, ownership);
    edges.set(edge.readbackSha256, edge);
    const resources = receipt({ dbInstanceIdentifier, dbInstanceArn, dbiResourceId: ownership.dbiResourceId, albArn,
      rdsOwnership: ownership, trialScopeSha256: scope, observedAt: edge.observedAt });
    return { ownership, edge, resources };
  }

  function restoreForward({ forward, prior } = {}) {
    confirmedStage(forward, scope, now());
    const { ownership, edge, resources } = prior ?? {};
    const valid = proof => {
      const { readbackSha256, ...fields } = proof ?? {};
      return proof?.trialScopeSha256 === scope && digest(readbackSha256) && hash(fields) === readbackSha256;
    };
    const albArn = physical(forward, 'FirstOpenSharedAlb', 'AWS::ElasticLoadBalancingV2::LoadBalancer');
    const targetGroupId = physical(forward, 'FirstOpenPostgresSecurityGroup', 'AWS::EC2::SecurityGroup');
    need(owners.size === 0 && edges.size === 0 && [ownership, edge, resources].every(valid) &&
      ownership.installReadbackSha256 === forward.readbackSha256 && edge.installReadbackSha256 === forward.readbackSha256 &&
      ownership.targetGroupId === targetGroupId && ownership.createdByTrial === true && ownership.nameAbsentBeforeTrial === true &&
      ownership.dbInstanceArn === dbInstanceArn && ownership.dbInstanceIdentifier === dbInstanceIdentifier &&
      ownership.installChangeSetArn === forward.changeSetArn && ownership.ownerStackId === forward.stackId &&
      edge.albArn === albArn && resources.albArn === albArn && resources.dbiResourceId === ownership.dbiResourceId &&
      isDeepStrictEqual(resources.rdsOwnership, ownership), 'RESTORED_FORWARD_BINDING');
    owners.set(ownership.readbackSha256, structuredClone(ownership));
    edges.set(edge.readbackSha256, structuredClone(edge));
    return structuredClone(prior);
  }

  function availabilityPhase(phase, ownership, after) {
    const lock = phase === 'before-disarm';
    need(lock || phase === 'after-disarm', 'RDS_PHASE');
    need(known(ownership, owners) && linkedObservation(after, time(ownership.observedAt), now()), 'RDS_PREREQUISITES');
    if (!lock) {
      confirmedStage(after, scope, now());
      need(/-disarm\//.test(after.changeSetArn), 'RDS_PHASE');
    }
    return lock;
  }

  async function readAvailability(lock, ownership) {
    const rds = rdsStatus(await observe(lock ? 'rdsBeforeDisarm' : 'rdsAfterDisarm'), ownership.targetGroupId, lock,
      time(ownership.createdAt), now());
    need(rds.dbiResourceId === ownership.dbiResourceId && time(rds.createdAt) === time(ownership.createdAt) &&
      rds.endpoint === ownership.endpoint && rds.masterUserSecretArn === ownership.masterUserSecretArn, 'RDS_REPLACED');
    return rds;
  }

  async function prepareRdsObservation({ phase, ownership, after } = {}) {
    const rds = await readAvailability(availabilityPhase(phase, ownership, after), ownership);
    return receipt({ ...rds, ownershipReadbackSha256: ownership.readbackSha256, afterReadbackSha256: after.readbackSha256, observedAt: stamp() });
  }

  async function observeRdsAvailability({ phase, ownership, after, connectionEvidence } = {}) {
    const lock = availabilityPhase(phase, ownership, after);
    // Missing drain evidence stops before another read and consumes no availability slot.
    const connectionReadbackSha256 = connectionProof(connectionEvidence, scope, ownership, after, now());
    const rds = await readAvailability(lock, ownership);
    return receipt({ ...rds, syntheticOnly: true, activeConsumers: 0, openDbConnections: 0, connectionReadbackSha256,
      ...(connectionEvidence.sourceBindingSha256 && { sourceBindingSha256: connectionEvidence.sourceBindingSha256,
        observerClosedAt: connectionEvidence.observerClosedAt }),
      ownershipReadbackSha256: ownership.readbackSha256, afterReadbackSha256: after.readbackSha256, observedAt: stamp() });
  }

  async function observeFeeStop({ retired, ownership, edge, cloudShellWithdrawn, eniReleaseEvidence } = {}) {
    const retiredStart = confirmedStage(retired, scope, now());
    const retiredAt = time(retired.observedAt);
    need(/-retire\//.test(retired.changeSetArn) && known(ownership, owners) && known(edge, edges) &&
      ownership.installReadbackSha256 === edge.installReadbackSha256 && retiredStart >= time(edge.observedAt) &&
      object(retired.bindings) && !Object.hasOwn(retired.bindings, 'FirstOpenPostgresDatabase') &&
      !Object.hasOwn(retired.bindings, 'FirstOpenSharedAlb'), 'RETIREMENT_BINDING');
    need(cloudShellWithdrawn?.trialScopeSha256 === scope && cloudShellWithdrawn.dbArn === dbInstanceArn &&
      cloudShellWithdrawn.dbiResourceId === ownership.dbiResourceId && digest(cloudShellWithdrawn.withdrawalSha256) &&
      [cloudShellWithdrawn.environmentAbsent, cloudShellWithdrawn.eniAbsent, cloudShellWithdrawn.targetIngressAbsent,
        cloudShellWithdrawn.sourceGroupAbsent].every(value => value === true) &&
      time(cloudShellWithdrawn.observedAt) <= retiredAt && time(cloudShellWithdrawn.observedAt) >= time(ownership.observedAt), 'CLOUDSHELL_EXIT');
    const releaseKnown = exactReleaseProof(eniReleaseEvidence, edge, scope, retiredAt, now());
    const target = { albArn: edge.albArn };
    const exitKey = retired.readbackSha256;
    let final = finalEdges.get(exitKey);
    if (!final) {
      final = { albProviderCode: await absent('albFinal', albAbsentCodes, target) };
      finalEdges.set(exitKey, final);
    }
    if (!final.scoped) {
      const pageResult = await observe('albEniFinal', target);
      need(page(pageResult, 'NetworkInterfaces') && pageResult.NetworkInterfaces.every(row => row?.VpcId === vpc &&
        row.Description === 'ELB ' + exactAlb(edge.albArn) && id('eni', row.NetworkInterfaceId)), 'FINAL_ALB_ENI_SCOPE');
      if (pageResult.NetworkInterfaces.length > 0) return { state: 'WAIT_ALB_ENI_ABSENCE', albArn: edge.albArn,
        remainingScopedEniIds: pageResult.NetworkInterfaces.map(row => row.NetworkInterfaceId) };
      final.scoped = receipt({ albArn: edge.albArn, ...final, observedAt: stamp(), descriptionScopedEnis: 0,
        retiredReadbackSha256: retired.readbackSha256, edgeReadbackSha256: edge.readbackSha256 });
    }
    if (!releaseKnown) return { state: 'WAIT_EXACT_ENI_RELEASE', scopedEdgeReadback: final.scoped,
      expectedEniIds: edge.interfaces.map(row => row.id) };
    need(!final.rdsReadback, 'FEE_ALREADY_OBSERVED');
    const platformWithdrawn = { ...retired, albArn: edge.albArn, albAbsent: true, remainingPublicIpv4: 0,
      cloudShellAbsent: true, cloudShellWithdrawalSha256: cloudShellWithdrawn.withdrawalSha256,
      edgeReleaseReadbackSha256: final.scoped.readbackSha256, eniReleaseReadbackSha256: eniReleaseEvidence.readbackSha256 };
    const errorCode = await absent('rdsFinal', rdsAbsentCodes);
    const rdsReadback = receipt({ dbInstanceIdentifier, dbInstanceArn, dbiResourceId: ownership.dbiResourceId,
      status: 'absent', operation: 'DescribeDBInstances', errorCode, observedAt: stamp(),
      platformWithdrawalReadbackSha256: retired.readbackSha256, ownershipReadbackSha256: ownership.readbackSha256 });
    final.rdsReadback = rdsReadback;
    return { state: 'INDEPENDENT_FEE_STOP_OBSERVED', platformWithdrawn, rdsReadback, scopedEdgeReadback: final.scoped };
  }

  return Object.freeze({ observeForward, restoreForward, prepareRdsObservation, observeRdsAvailability, observeFeeStop });
}
