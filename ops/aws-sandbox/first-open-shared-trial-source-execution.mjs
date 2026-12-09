import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { firstOpenSharedTrialBootstrap as bootstrap } from './first-open-shared-trial-bootstrap-sql.mjs';
import { resolveFirstOpenSharedTrialTiming } from './first-open-shared-trial-timing.mjs';

const account = '402010193138';
const region = 'ca-central-1';
const operatorArn = `arn:aws:iam::${account}:user/techlong-sandbox-dev`;
const dbArn = `arn:aws:rds:${region}:${account}:db:techlong-sandbox-control-pg16`;
const vpcId = 'vpc-011dab69fff93972b';
const subnetId = 'subnet-023b1a81311709ed3';
const name = 'techlong-t42-rds-verify';
const caSha256 = '7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const iso = value => new Date(value).toISOString();
const sg = value => typeof value === 'string' && /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const sgr = value => typeof value === 'string' && /^sgr-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const eni = value => typeof value === 'string' && /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const shellId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(value);
const secretArn = value => typeof value === 'string' && /^arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-[A-Za-z0-9-]+$/.test(value);
const secretVersion = value => typeof value === 'string' && /^[a-zA-Z0-9-]{32,64}$/.test(value);
const tcp = { IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432 };

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_SOURCE_EXECUTION_' + code);
}

function matchesRule(result, groupId, egress) {
  const rules = result?.SecurityGroupRules;
  const rule = Array.isArray(rules) && rules.length === 1 ? rules[0] : undefined;
  need(result?.Return === true && sgr(rule?.SecurityGroupRuleId) && rule.GroupId === groupId && rule.IsEgress === egress,
    'RULE_ACK');
  return rule.SecurityGroupRuleId;
}

/** An operator supplies independently read state and transports. No live transport is created here. */
export function createFirstOpenSharedTrialSourceExecution({ trialScopeSha256, trialTiming, target, now,
  sourceOperationsAuthorized, renderForward, claimAttempt, recordResult = () => {},
  callEc2, callConsole, readSecretMetadata, callBootstrap } = {}) {
  const timing = resolveFirstOpenSharedTrialTiming(trialScopeSha256, trialTiming);
  need(timing?.platformOnly === true && timing.directEcr === true && sourceOperationsAuthorized === true &&
    [now, renderForward, claimAttempt, recordResult, callEc2, callConsole, readSecretMetadata, callBootstrap].every(fn => typeof fn === 'function'), 'ENTRY');
  const opens = Date.parse(timing.opensAt);
  const freeze = Date.parse(timing.freezeBy);
  const submit = Date.parse(timing.submitBy);
  const db = structuredClone(target);
  need(db?.dbArn === dbArn && /^db-[A-Z0-9]{16,32}$/.test(db.dbiResourceId ?? '') && db.vpcId === vpcId &&
    db.newForTrial === true && db.syntheticOnly === true && digest(db.creationSha256) && sg(db.securityGroupId) &&
    db.masterUsername === bootstrap.administrator && db.masterUserSecretStatus === 'active' && secretArn(db.masterUserSecretArn), 'TARGET');

  const attempts = new Map();
  const completed = new Map();
  let active = false;
  let uncertain = false;
  let uncertainMutation = false;
  let bootstrapApprovalSha256;

  function deadline(phase) {
    const t = now();
    const finish = phase === 'forward' ? freeze : submit;
    need(Number.isSafeInteger(t) && t >= (phase === 'forward' ? opens : freeze) && t < finish, 'WINDOW');
    return finish;
  }

  async function one(stage, phase, request, dispatch, project = () => ({})) {
    const deadlineMs = deadline(phase);
    need(!active && !uncertain && !attempts.has(stage), 'ATTEMPT');
    const readbackSha256 = hash(request);
    const attempt = Object.freeze({ trialScopeSha256, stage, phase, attemptedAt: iso(now()), requestSha256: readbackSha256 });
    need(claimAttempt(attempt) === true, 'ATTEMPT');
    attempts.set(stage, attempt);
    active = true;
    try {
      const raw = await dispatch({ ...request, requestSha256: readbackSha256, deadlineMs });
      deadline(phase);
      const projected = project(raw, readbackSha256);
      const receipt = { ...attempt, ...projected, observedAt: iso(now()), state: 'acknowledged' };
      const saved = Object.freeze({ ...receipt, readbackSha256: hash(receipt) });
      recordResult(saved);
      completed.set(stage, saved);
      return saved;
    } catch {
      uncertain = true;
      uncertainMutation = stage !== 'describe-bootstrap-secret';
      recordResult({ ...attempt, observedAt: iso(now()), state: 'unknown' });
      throw Error('T42_TRIAL_SOURCE_EXECUTION_OUTCOME_UNKNOWN');
    } finally {
      active = false;
    }
  }

  function readBootstrapVersion() {
    return one('describe-bootstrap-secret', 'forward', { service: 'secretsmanager', action: 'describe-secret',
      parameters: { SecretId: db.masterUserSecretArn } }, readSecretMetadata, raw => {
      const versions = raw?.VersionIdsToStages;
      need(raw?.ARN === db.masterUserSecretArn && !raw.DeletedDate && versions && typeof versions === 'object' && !Array.isArray(versions), 'SECRET_METADATA');
      const current = Object.entries(versions).filter(([, stages]) => Array.isArray(stages) && stages.includes('AWSCURRENT'));
      need(current.length === 1 && secretVersion(current[0][0]), 'SECRET_VERSION');
      return { dbArn, dbiResourceId: db.dbiResourceId, creationSha256: db.creationSha256,
        credentialArn: db.masterUserSecretArn, credentialVersionId: current[0][0] };
    });
  }

  function ec2(stage, phase, action, parameters, project) {
    return one(stage, phase, { stage, phase, service: 'ec2', action, parameters }, callEc2, project);
  }

  function consoleAction(stage, phase, parameters, project) {
    return one(stage, phase, { stage, parameters }, callConsole, project);
  }

  function expectedBinding(binding, next) {
    const created = completed.get('create-source-group');
    const ingress = completed.get('allow-source-ingress');
    const environment = completed.get('create-vpc-environment');
    const session = completed.get('start-console-session');
    need(binding?.trialScopeSha256 === trialScopeSha256 && binding.account === account && binding.region === region &&
      binding.operatorArn === operatorArn && binding.vpcId === vpcId && binding.subnetId === subnetId && binding.dbArn === dbArn &&
      binding.dbiResourceId === db.dbiResourceId && binding.targetGroupId === db.securityGroupId &&
      binding.sourceGroupId === created?.sourceGroupId && binding.targetIngressRuleId === ingress?.ruleId &&
      (binding.environmentId ?? null) === (environment?.environmentId ?? null) &&
      (binding.sessionId ?? null) === (session?.sessionId ?? null) &&
      (environment ? eni(binding.eniId) : binding.eniId == null) &&
      (!(session?.eniId ?? environment?.eniId) || binding.eniId === (session?.eniId ?? environment.eniId)), 'SOURCE_BINDING');
    if (next) need(eni(binding.eniId) && shellId(binding.sessionId), 'SOURCE_BINDING');
    return binding;
  }

  function bootstrapInSource(plan) {
    const { stage, next, binding } = plan;
    expectedBinding(binding, next);
    const version = completed.get('describe-bootstrap-secret');
    need(typeof db.host === 'string' && next.host === db.host && next.port === 5432 && next.dbArn === dbArn && next.dbiResourceId === db.dbiResourceId &&
      next.database === bootstrap.controlDatabase && next.administrator === bootstrap.administrator && next.sslmode === 'verify-full' &&
      next.caSha256 === caSha256 && next.sqlSha256 === bootstrap.sqlSha256 && next.adminDatabaseConnectionLimit === 1 &&
      next.credentialInput === 'operator-approved-non-echo' && next.credentialArn === version?.credentialArn &&
      next.credentialVersionId === version?.credentialVersionId && next.executionApprovalSha256 === bootstrapApprovalSha256 &&
      plan.bindingSha256 === hash(binding), 'BOOTSTRAP_SCOPE');
    const connection = { host: db.host, port: 5432, database: bootstrap.controlDatabase, administrator: bootstrap.administrator,
      sslmode: 'verify-full', caSha256, environmentId: binding.environmentId, sessionId: binding.sessionId, eniId: binding.eniId,
      dbArn, dbiResourceId: db.dbiResourceId };
    const credentialRequest = { service: 'secretsmanager', action: 'get-secret-value',
      parameters: { SecretId: version.credentialArn, VersionId: version.credentialVersionId, VersionStage: 'AWSCURRENT' } };
    return one(stage, 'forward', { credentialRequest, connection, sql: bootstrap.sql, sqlSha256: bootstrap.sqlSha256 }, callBootstrap,
      (raw, requestSha256) => {
        need(raw?.requestSha256 === requestSha256 && raw.tlsVerified === true && raw.administratorConnectionClosed === true &&
          raw.leastPrivilegeVerified === true && raw.outcome === 'confirmed-synthetic-logins', 'BOOTSTRAP_RESULT');
        return { bootstrapReadback: { host: db.host, port: 5432, dbArn, dbiResourceId: db.dbiResourceId,
          database: bootstrap.controlDatabase, administrator: bootstrap.administrator, sslmode: 'verify-full', caSha256,
          tlsVerified: true, administratorConnectionClosed: true, outcome: 'confirmed-synthetic-logins',
          bindingSha256: hash(binding), executionApprovalSha256: next.executionApprovalSha256, sqlSha256: bootstrap.sqlSha256,
          controlRole: bootstrap.controlRole, tenantDatabase: bootstrap.tenantDatabase, tenantRole: bootstrap.tenantRole,
          ownershipMarker: bootstrap.ownershipMarker, leastPrivilegeVerified: true } };
      }).then(receipt => ({ ...receipt, bootstrapReadback: { ...receipt.bootstrapReadback, observedAt: receipt.observedAt,
        readbackSha256: receipt.readbackSha256 } }));
  }

  async function executeForward(request = {}) {
    deadline('forward');
    need(!active && !uncertain, 'ATTEMPT');
    const version = completed.get('describe-bootstrap-secret');
    const approval = request.bootstrapAuthorization;
    const approvalSha256 = approval?.executionApprovalSha256;
    need(version && approval?.credentialArn === version.credentialArn && approval.credentialVersionId === version.credentialVersionId &&
      digest(approvalSha256) && approvalSha256 !== trialScopeSha256 && (!bootstrapApprovalSha256 || bootstrapApprovalSha256 === approvalSha256),
      'SECRET_VERSION_APPROVAL');
    const plan = renderForward(request);
    need(plan?.status === 'REVIEW_CLOUDSHELL_ACTION', 'FORWARD_REVIEW');
    bootstrapApprovalSha256 = approvalSha256;
    const { stage, next } = plan;
    if (['connect-control', 'connect-tenant', 'connect-cross-denial'].includes(stage)) return { stage, state: 'manual-verification-required' };
    if (stage === 'bootstrap-synthetic-logins') return bootstrapInSource(plan);
    const created = completed.get('create-source-group');
    const ingress = completed.get('allow-source-ingress');
    const environment = completed.get('create-vpc-environment');
    switch (stage) {
      case 'create-source-group':
        need(!created && isDeepStrictEqual(next, { name, vpcId }), 'CREATE_SCOPE');
        return ec2(stage, 'forward', 'create-security-group', { GroupName: name,
          Description: 'T4.2 one-window RDS validation source', VpcId: vpcId }, raw => {
          need(sg(raw?.GroupId), 'GROUP_ACK');
          return { sourceGroupId: raw.GroupId };
        });
      case 'revoke-default-egress':
        need(created && next.sourceGroupId === created.sourceGroupId && sgr(next.ruleId), 'EGRESS_SCOPE');
        return ec2(stage, 'forward', 'revoke-security-group-egress', { GroupId: created.sourceGroupId, SecurityGroupRuleIds: [next.ruleId] }, raw => {
          need(raw?.Return === true, 'REVOKE_ACK');
          return { removedRuleId: next.ruleId };
        });
      case 'allow-rds-egress':
        need(created && next.sourceGroupId === created.sourceGroupId && next.destinationGroupId === db.securityGroupId &&
          next.protocol === 'tcp' && next.fromPort === 5432 && next.toPort === 5432, 'EGRESS_SCOPE');
        return ec2(stage, 'forward', 'authorize-security-group-egress', { GroupId: created.sourceGroupId,
          IpPermissions: [{ ...tcp, UserIdGroupPairs: [{ GroupId: db.securityGroupId }] }] }, raw => ({ ruleId: matchesRule(raw, created.sourceGroupId, true) }));
      case 'allow-source-ingress':
        need(created && completed.has('allow-rds-egress') && next.sourceGroupId === created.sourceGroupId && next.targetGroupId === db.securityGroupId &&
          next.protocol === 'tcp' && next.fromPort === 5432 && next.toPort === 5432, 'INGRESS_SCOPE');
        return ec2(stage, 'forward', 'authorize-security-group-ingress', { GroupId: db.securityGroupId,
          IpPermissions: [{ ...tcp, UserIdGroupPairs: [{ GroupId: created.sourceGroupId }] }] }, raw => ({ ruleId: matchesRule(raw, db.securityGroupId, false) }));
      case 'create-vpc-environment': {
        const parameters = { name, account, region, operatorArn, vpcId, subnetId, securityGroupIds: [created?.sourceGroupId], publicIpv4: false };
        need(created && ingress && request.targetIngress?.id === ingress.ruleId && isDeepStrictEqual(next, parameters), 'ENVIRONMENT_SCOPE');
        return consoleAction(stage, 'forward', parameters, raw => {
          need(raw?.confirmed === true && shellId(raw.environmentId) && (raw.eniId === undefined || eni(raw.eniId)), 'ENVIRONMENT_ACK');
          return { environmentId: raw.environmentId, ...(raw.eniId && { eniId: raw.eniId }) };
        });
      }
      case 'start-console-session': {
        const parameters = { environmentId: environment?.environmentId, operatorArn };
        const observedEni = request.eni;
        need(environment && isDeepStrictEqual(next, parameters) && eni(observedEni?.id) &&
          observedEni.environmentId === environment.environmentId && request.environment?.eniId === observedEni.id &&
          (!environment.eniId || environment.eniId === observedEni.id), 'SESSION_SCOPE');
        return consoleAction(stage, 'forward', parameters, raw => {
          need(raw?.confirmed === true && raw.environmentId === environment.environmentId && shellId(raw.sessionId), 'SESSION_ACK');
          return { environmentId: raw.environmentId, sessionId: raw.sessionId, eniId: observedEni.id };
        });
      }
      default: throw Error('T42_TRIAL_SOURCE_EXECUTION_FORWARD_STAGE');
    }
  }

  function executeCleanup({ stage, binding, readbacks } = {}) {
    deadline('retirement');
    need(!active && !uncertain, 'ATTEMPT');
    const created = completed.get('create-source-group');
    const ingress = completed.get('allow-source-ingress');
    const environment = completed.get('create-vpc-environment');
    const session = completed.get('start-console-session');
    need(created && binding?.trialScopeSha256 === trialScopeSha256 && binding.dbArn === dbArn &&
      binding.account === account && binding.region === region && binding.operatorArn === operatorArn && binding.vpcId === vpcId && binding.subnetId === subnetId &&
      binding.dbiResourceId === db.dbiResourceId && binding.targetGroupId === db.securityGroupId &&
      binding.sourceGroupId === created.sourceGroupId && (binding.targetIngressRuleId ?? null) === (ingress?.ruleId ?? null) &&
      (binding.environmentId ?? null) === (environment?.environmentId ?? null) &&
      (binding.sessionId ?? null) === (session?.sessionId ?? null) &&
      (!(session?.eniId ?? environment?.eniId) || binding.eniId === (session?.eniId ?? environment.eniId)), 'CLEANUP_BINDING');
    switch (stage) {
      case 'close-console-session':
        need(session, 'CLEANUP_ORDER');
        return consoleAction(stage, 'retirement', { environmentId: environment.environmentId, sessionId: session.sessionId, operatorArn }, raw => {
          need(raw?.confirmed === true && raw.environmentId === environment.environmentId && raw.sessionId === session.sessionId, 'CLOSE_ACK');
          return { sessionId: raw.sessionId };
        });
      case 'revoke-target-ingress':
        need(ingress && (!session || completed.has('close-console-session')), 'CLEANUP_ORDER');
        return ec2(stage, 'retirement', 'revoke-security-group-ingress', { GroupId: db.securityGroupId,
          SecurityGroupRuleIds: [ingress.ruleId] }, raw => {
          need(raw?.Return === true, 'REVOKE_ACK');
          return { removedRuleId: ingress.ruleId };
        });
      case 'delete-vpc-environment':
        need(environment && completed.has('revoke-target-ingress'), 'CLEANUP_ORDER');
        return consoleAction(stage, 'retirement', { environmentId: environment.environmentId, operatorArn }, raw => {
          need(raw?.confirmed === true && raw.environmentId === environment.environmentId, 'DELETE_ENVIRONMENT_ACK');
          return { environmentId: raw.environmentId };
        });
      case 'delete-source-group': {
        const removedEnvironment = completed.get('delete-vpc-environment');
        const absent = readbacks?.eniAbsent;
        need((!ingress || completed.has('revoke-target-ingress')) && (!environment ||
          (removedEnvironment && eni(binding.eniId) && absent?.id === binding.eniId && absent.independent === true && absent.absent === true &&
            digest(absent.readbackSha256) && Date.parse(absent.observedAt) >= Date.parse(removedEnvironment.observedAt) && Date.parse(absent.observedAt) <= now())),
        'CLEANUP_ORDER');
        return ec2(stage, 'retirement', 'delete-security-group', { GroupId: created.sourceGroupId }, raw => {
          // AWS DeleteSecurityGroup is also represented by a successful empty JSON result.
          need(raw && typeof raw === 'object' && !Array.isArray(raw) && (raw.Return === true || Object.keys(raw).length === 0), 'DELETE_GROUP_ACK');
          return { sourceGroupId: created.sourceGroupId };
        });
      }
      default: throw Error('T42_TRIAL_SOURCE_EXECUTION_CLEANUP_STAGE');
    }
  }

  function knownResources() {
    const environment = completed.get('create-vpc-environment');
    const session = completed.get('start-console-session');
    return {
      sourceGroupId: completed.get('create-source-group')?.sourceGroupId,
      sourceEgressRuleId: completed.get('allow-rds-egress')?.ruleId,
      targetIngressRuleId: completed.get('allow-source-ingress')?.ruleId,
      environmentId: environment?.environmentId, sessionId: session?.sessionId,
      eniId: session?.eniId ?? environment?.eniId,
      sessionClosed: completed.has('close-console-session'), targetIngressRevoked: completed.has('revoke-target-ingress'),
      environmentDeleted: completed.has('delete-vpc-environment'), sourceGroupDeleted: completed.has('delete-source-group'),
      sourceCloseStartedAt: [...attempts.values()].find(attempt => attempt.phase === 'retirement')?.attemptedAt,
    };
  }

  return Object.freeze({ readBootstrapVersion, executeForward, executeCleanup, knownResources,
    usage: () => ({ attempted: [...attempts.keys()], acknowledged: [...completed.keys()], attempts: [...attempts.values()],
      mutationAttempts: attempts.size - Number(attempts.has('describe-bootstrap-secret')), active, uncertain, uncertainMutation }) });
}
