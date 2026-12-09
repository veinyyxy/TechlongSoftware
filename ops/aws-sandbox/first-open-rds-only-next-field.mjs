import { setTimeout as wait } from 'node:timers/promises';
import { projectFirstOpenRdsOnlyConsoleReport } from './first-open-rds-only-console-report.mjs';
import { isFirstOpenRdsOnlyFreshPreflightCheckpoint } from './first-open-rds-only-fresh-preflight-checkpoint.mjs';
import { isFirstOpenRdsOnlyFreshSourceCheckpoint } from './first-open-rds-only-fresh-source-checkpoint.mjs';
import { isFirstOpenRdsOnlyFreshForwardCheckpoint } from './first-open-rds-only-fresh-forward-checkpoint.mjs';
import { isFirstOpenRdsOnlyFreshDrainCheckpoint } from './first-open-rds-only-fresh-drain-checkpoint.mjs';
import { isFirstOpenRdsOnlyDrainPeerProof } from './first-open-rds-only-drain-peer-proof.mjs';
import { isFirstOpenRdsOnlyWithdrawalAuthority } from './first-open-rds-only-withdrawal-authority.mjs';
import { isFirstOpenRdsOnlyWithdrawalStatusContinuation } from './first-open-rds-only-withdrawal-availability-continuation.mjs';
import { isFirstOpenRdsOnlyWithdrawalPeerProof } from './first-open-rds-only-withdrawal-peer-proof.mjs';
import { rehydrateFirstOpenRdsOnlyForwardInstalled } from './first-open-rds-only-forward-terminal.mjs';
import { isFirstOpenRdsOnlyFreshScope } from './first-open-rds-only-fresh-scope.mjs';
import { isFirstOpenRdsOnlyReadinessRefreshReceipt, restoreFirstOpenRdsOnlyReadinessRefreshReceipt } from './first-open-rds-only-readiness-refresh.mjs';
import { bindFirstOpenRdsOnlyFinalIdentifiers, firstOpenRdsOnlyFinalReadKeys } from './first-open-rds-only-exit.mjs';
import { assertFirstOpenRdsOnlyNextPaidForward } from './first-open-rds-only-next-scope.mjs';
import { preflightFirstOpenRdsOnlyNext } from './first-open-rds-only-next-preflight.mjs';
import { createFirstOpenRdsOnlyNextRdsStage } from './first-open-rds-only-next-rds-stage.mjs';
import { projectFirstOpenRdsOnlySourceClosure } from './first-open-rds-only-source-binding.mjs';
import {
  collectFirstOpenRdsOnlyNextSourceStage, prepareFirstOpenRdsOnlyNextSourceStage,
  withdrawFirstOpenRdsOnlyNextSourceStage,
} from './first-open-rds-only-next-source-stage.mjs';
import {
  projectFirstOpenRdsOnlySourceIngress, projectFirstOpenRdsOnlySourceRules,
  projectFirstOpenRdsOnlySourceWrite,
} from './first-open-rds-only-source.mjs';

const minute = 60_000;
const safeCode = error => /^T42_[A-Z0-9_]{1,120}$/.test(error?.message ?? '') ? error.message : 'UNCONFIRMED';
const mutationsByMode = {
  source: ['source-create', 'source-revoke-ipv4-default'],
  forward: ['forward-create', 'forward-execute'],
  link: ['source-permit-egress', 'target-permit-ingress'],
  disarm: ['disarm-create', 'disarm-execute'],
  closure: ['target-revoke-ingress', 'source-delete'],
  retire: ['retire-create', 'retire-execute'],
};

function need(condition, code) {
  if (!condition) throw Error('T42_RDS_ONLY_NEXT_FIELD_' + code);
}

function permitSecret(permissions, arn) {
  const row = permissions?.EvaluationResults?.[0];
  if (permissions?.EvaluationResults?.length !== 1 || permissions.IsTruncated || permissions.NextToken ||
      row?.EvalActionName?.toLowerCase() !== 'secretsmanager:getsecretvalue' || row.EvalDecision !== 'allowed' ||
      row.MissingContextValues?.length || row.PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary === false ||
      row.OrganizationsDecisionDetail?.AllowedByOrganizations === false) return false;
  const differentiated = row.ResourceSpecificResults;
  if (differentiated === undefined || differentiated.length === 0) return [arn, '*'].includes(row.EvalResourceName);
  return Array.isArray(differentiated) && differentiated.length === 1 && differentiated[0].EvalResourceName === arn &&
    differentiated[0].EvalResourceDecision === 'allowed' && !differentiated[0].MissingContextValues?.length &&
    differentiated[0].PermissionsBoundaryDecisionDetail?.AllowedByPermissionsBoundary !== false;
}

export async function runFirstOpenRdsOnlyNextField({ scope, reviewBytes, oldReviewBytes, expected, templates,
  createDispatcher, journal, demand, refreshReadiness, restorePreflight, restoreSource, browserReport, restoreForward, confirmForward,
  restoreDrain, beforeDrainProof, verifyAfterDrain, withdrawal: withdrawalOptions, continuation,
  verifyPaid = assertFirstOpenRdsOnlyNextPaidForward,
  now = Date.now, sleep = wait } = {}) {
  const { window, windowKey } = scope;
  const withdrawal = isFirstOpenRdsOnlyWithdrawalAuthority(scope);
  const directDisposal = withdrawal && scope.manifest.disposalMode === 'SOURCE_FIRST_NO_SQL';
  const afterStatus = continuation !== undefined;
  need(!afterStatus || directDisposal && isFirstOpenRdsOnlyWithdrawalStatusContinuation(continuation, scope), 'WITHDRAWAL_CONTINUATION');
  const preconfirmedSource = continuation?.consoleClosure;
  const manifest = withdrawal ? scope.selectorManifest : scope.manifest;
  const fresh = isFirstOpenRdsOnlyFreshScope(scope);
  const old = JSON.parse(oldReviewBytes);
  const bindings = {};
  let mode = 'preflight';
  let charged = withdrawal || restoreForward !== undefined || restoreDrain !== undefined;
  let bootsAllowed = false;
  let ingressAttempted = false;
  let sourcePreparation;
  let partialSource;
  let sourceBinding;
  let sourceWithdrawal;
  let sourceOffered = false;
  let sourceCloseOffered = false;
  let readiness;
  let paidGate;
  let allowLink = false;
  let target;
  let outcome = 'NOT_STARTED';
  let usedOperator = false;
  let protectedPeer;
  let unprotectedPeer;
  let sourceSessionClosed = false;
  let alreadyAbsentSource;
  let directlyProtectedTarget;
  const gateWrite = ({ key }) => {
    const authorized = mutationsByMode[mode]?.includes(key) === true &&
      (!fresh || isFirstOpenRdsOnlyReadinessRefreshReceipt(readiness, scope)) &&
      (mode !== 'forward' || paidGate?.state === 'RDS_ONLY_PAID_FORWARD_READY') &&
      (mode !== 'link' || allowLink) && (mode !== 'retire' || sourceWithdrawal != null);
    if (!authorized || !withdrawal) return authorized;
    if (key === 'disarm-create' || key === 'disarm-execute') {
      return directDisposal ? sourceWithdrawal != null && directlyProtectedTarget?.deletionProtection === true
        : isFirstOpenRdsOnlyWithdrawalPeerProof(protectedPeer, scope, 'before', now());
    }
    if (key === 'target-revoke-ingress') {
      return sourceSessionClosed && (directDisposal || isFirstOpenRdsOnlyWithdrawalPeerProof(unprotectedPeer, scope, 'after', now()));
    }
    if (key === 'source-delete') return sourceSessionClosed && (directDisposal || unprotectedPeer != null);
    return sourceWithdrawal != null && (directDisposal || unprotectedPeer != null);
  };
  const dispatch = createDispatcher(gateWrite);
  function bind(name, value) {
    need(value !== undefined, 'UNBOUND_IDENTIFIER');
    if (Object.hasOwn(bindings, name)) {
      need(JSON.stringify(bindings[name]) === JSON.stringify(value), 'IDENTIFIER_CHANGED');
      return;
    }
    dispatch.bind({ [name]: value });
    bindings[name] = value;
  }
  function bindAll(values) {
    for (const [name, value] of Object.entries(values)) bind(name, value);
  }
  const note = (state, facts = {}) => journal({ state, windowKey, ...facts });
  const consoleScope = {
    account: manifest.identity.account, region: manifest.identity.region, principalArn: manifest.identity.consolePrincipalArn,
    name: manifest.resources.cloudShellName, vpcId: manifest.resources.vpc, subnetId: manifest.resources.subnet,
  };
  let pendingInstallation;
  let initialSourceGroup;
  function noteAttempt(key) {
    if (key === 'forward-execute') charged = true;
    if (key === 'target-permit-ingress') ingressAttempted = true;
  }
  async function invoke(method, key, ...args) {
    const result = await dispatch[method](key, ...args);
    if (key === 'source-create') initialSourceGroup = result?.GroupId;
    return result;
  }
  const call = (key, parameters, options) => invoke('call', key, parameters, options);
  const callRow = (key, options) => invoke('callRow', key, options);
  const rowCall = (key, deadlineMs) => callRow(key, { deadlineMs });
  const readCounts = new Map(withdrawal ? scope.manifest.aws.reads.map(row => [row.key, row.maximum])
    : manifest.directAws.reads.map(row => [row.key, row.max]));
  const stages = createFirstOpenRdsOnlyNextRdsStage({ reviewBytes, oldReviewBytes, scope, call, bind, now, sleep,
    onEvent(event) {
      if (event.state === 'STAGE_REQUEST') noteAttempt(event.key);
      note('RDS_STAGE', { detail: event });
    },
  });
  // Mark a sensitive request before submission. A missing write response never proves it failed.
  async function request(key, deadlineMs) {
    noteAttempt(key);
    return rowCall(key, deadlineMs);
  }
  async function ask(kind, deadline, facts = {}) {
    if (now() >= deadline) return null;
    note('OPERATOR_INPUT_NEEDED', { kind, deadline, ...facts });
    return demand(kind, deadline, facts);
  }
  function checkSourceAbsenceTime(close) {
    const observedAt = Date.parse(close?.consoleEvidence?.observedAt);
    need(close === preconfirmedSource ? observedAt <= window.openedAt : observedAt >= window.openedAt, 'SOURCE_ABSENCE_STALE');
  }
  async function closeSource(deadline) {
    if (sourceWithdrawal) return sourceWithdrawal;
    need(!sourceCloseOffered, 'SOURCE_CLOSURE_ALREADY_REQUESTED');
    sourceCloseOffered = true;
    const group = bindings.sourceGroupId ?? initialSourceGroup;
    if (!group) return;
    bind('sourceGroupId', group);
    const close = alreadyAbsentSource ?? await ask('source-close', Math.min(deadline, withdrawal ? window.sourceCloseBy : window.retirementSubmitBy - 16 * minute), {
      sourceGroupId: group, environmentId: sourceBinding?.environmentId, sessionId: sourceBinding?.sessionId,
      userAlreadyExited: ingressAttempted, environmentOffered: sourceOffered, ...consoleScope,
      ...(directDisposal && { acceptsAlreadyAbsent: true, reopenAllowed: false }),
    });
    need(close?.userConfirmed === true && close.environmentAbsent === true, 'SOURCE_CLOSURE_UNCONFIRMED');
    if (directDisposal) checkSourceAbsenceTime(close);
    mode = 'closure';
    sourceWithdrawal = await withdrawFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation: sourcePreparation ?? partialSource,
      call, binding: sourceBinding, consoleEvidence: sourceBinding ? close.consoleEvidence : undefined,
      confirmedNamedClosure: sourceBinding ? undefined : close, wait: sleep, now });
    note('SOURCE_WITHDRAWAL_CONFIRMED', { readback: sourceWithdrawal });
    return sourceWithdrawal;
  }
  async function runStage(phase, baseline) {
    mode = phase;
    const result = await stages.runStage({ phase, baseline, templateBytes: templates[phase] });
    note('STAGE_RECEIPT', { receipt: result.receipt });
    return result;
  }
  async function readTarget(key, installed, expectedProtection, previous, deadlineMs, maximum = readCounts.get(key)) {
    for (let ordinal = 0; ordinal < maximum; ordinal++) {
      if (ordinal) {
        need(now() + 30_000 < deadlineMs, 'RDS_READ_DEADLINE');
        await sleep(30_000);
      }
      const parameters = stages.resolveTargetRead({ key, bindings }).parameters;
      const result = await call(key, parameters, { deadlineMs });
      try {
        return stages.projectTarget({ stackBindings: installed.receipt.bindings, result,
          creationStartedAt: installed.receipt.startedAt, expectedProtection, previous, observedAt: now() });
      } catch (error) {
        if (error.message !== 'T42_RDS_ONLY_TARGET_NOT_AVAILABLE') throw error;
      }
    }
    throw Error('T42_RDS_ONLY_NEXT_FIELD_RDS_AVAILABILITY');
  }
  async function checkNoAccess(phase, cutoff) {
    need(!ingressAttempted && !bootsAllowed, 'DB_ACCESS_ATTEMPTED');
    return stages.projectNoAccess({ phase, sourceBinding, target,
      ledger: { targetIngressAttempts: 0, databaseConnectionAttempts: 0, ambiguities: 0 },
      eniResult: await callRow('source-eni-bound', { deadlineMs: cutoff, observation: { zeroAccess: true } }),
      targetIngressResult: await rowCall('target-ingress', cutoff), observedAt: now() });
  }
  async function checkNoClients(kind, cutoff, protection) {
    let result;
    if (withdrawal) {
      const phase = protection ? 'before' : 'after';
      const report = await ask(kind, cutoff, { endpoint: target.endpoint, dbiResourceId: target.dbiResourceId, phase,
        environmentId: sourceBinding.environmentId, sessionId: sourceBinding.sessionId, sourcePrivateIpv4: sourceBinding.privateIpv4 });
      result = await withdrawalOptions.projectPeerProof({ report, sourceBinding, targetObservation: target, phase,
        beforeProof: protectedPeer, now: now() });
      need(isFirstOpenRdsOnlyWithdrawalPeerProof(result, scope, phase, now()), 'RDS_CLIENT_CLASSIFICATION_UNCONFIRMED');
      if (protection) protectedPeer = result;
      else unprotectedPeer = result;
    } else if (restoreDrain && protection) {
      result = beforeDrainProof;
    } else {
      const reported = await ask(kind, cutoff, { endpoint: target.endpoint, dbiResourceId: target.dbiResourceId });
      result = restoreDrain ? await verifyAfterDrain(reported, target.observedAt) : reported;
    }
    need(!restoreDrain || now() < cutoff && isFirstOpenRdsOnlyDrainPeerProof(result, scope, protection ? 'before' : 'after'),
      'RDS_CLIENT_CLASSIFICATION_UNCONFIRMED');
    need(result?.userConfirmed === true && result.dbiResourceId === target.dbiResourceId &&
      result.endpoint === target.endpoint && result.port === 5432 &&
      result.database === manifest.handoff.roles.controlDatabase && result.role === manifest.handoff.roles.administrator &&
      result.serverVersionNum === 160014 && result.ssl === true && result.inRecovery === false &&
      result.statsVisible === true && result.clientCount === 0 && result.exited === true &&
      result.deletionProtection === protection, 'RDS_CLIENT_COUNT_UNCONFIRMED');
    note('USER_DRAIN_CONFIRMED', { protection, clientCount: 0, ...((restoreDrain || withdrawal) && { classification: result }) });
  }
  async function checkConnection() {
    const cutoff = window.forwardFreezeBy;
    const secret = stages.projectSecretMetadata({ target, result: await rowCall('rds-secret-metadata', cutoff) });
    if (!permitSecret(await rowCall('rds-secret-permission', cutoff), secret.secretArn)) return 'SECRET_PERMISSION_UNCONFIRMED';
    const approval = await ask('secret-version-approval', cutoff - 9 * minute, {
      secretArn: secret.secretArn, versionId: secret.versionId, versionStage: secret.versionStage,
      dbiResourceId: target.dbiResourceId, endpoint: target.endpoint,
    });
    if (!(approval?.userApproved === true && approval.secretArn === secret.secretArn && approval.versionId === secret.versionId &&
      approval.versionStage === 'AWSCURRENT')) return 'SECRET_NOT_APPROVED';
    usedOperator = true;
    const credentials = await ask('user-private-credential-ready', cutoff - 7 * minute, { dbiResourceId: target.dbiResourceId });
    if (!(credentials?.confirmed === true && credentials.dbiResourceId === target.dbiResourceId)) return 'CREDENTIAL_NOT_READY';
    allowLink = true;
    mode = 'link';
    const groupId = bindings.sourceGroupId;
    const targetGroupId = target.targetGroupId;
    projectFirstOpenRdsOnlySourceIngress({ targetGroupId, ruleId: null, result: await rowCall('target-ingress', cutoff) });
    const egress = projectFirstOpenRdsOnlySourceWrite({ action: 'authorize-security-group-egress', groupId,
      sourceGroupId: groupId, targetGroupId, result: await request('source-permit-egress', cutoff) });
    projectFirstOpenRdsOnlySourceRules({ phase: 'bound', groupId, targetGroupId, egressRuleId: egress.ruleId,
      result: await rowCall('source-rules', cutoff) });
    const ingress = projectFirstOpenRdsOnlySourceWrite({ action: 'authorize-security-group-ingress', groupId: targetGroupId,
      sourceGroupId: groupId, targetGroupId, result: await request('target-permit-ingress', cutoff) });
    bind('exactTemporaryRdsIngressRuleId', ingress.ruleId);
    projectFirstOpenRdsOnlySourceIngress({ targetGroupId, sourceGroupId: groupId, ruleId: ingress.ruleId,
      result: await rowCall('target-ingress', cutoff) });
    bootsAllowed = true;
    const bootstrap = await ask('psql-bootstrap', cutoff - 3 * minute, { endpoint: target.endpoint, dbiResourceId: target.dbiResourceId });
    if (bootstrap?.userConfirmed !== true || bootstrap.dbiResourceId !== target.dbiResourceId ||
        bootstrap.committed !== true || bootstrap.exited !== true) return 'BOOTSTRAP_UNCONFIRMED';
    const probes = await ask('psql-probes', cutoff, { endpoint: target.endpoint, dbiResourceId: target.dbiResourceId });
    return probes?.userConfirmed === true && probes.dbiResourceId === target.dbiResourceId &&
      probes.controlTls === true && probes.tenantTls === true &&
      probes.tenantOwnerMatches === true && (probes.crossDatabaseSqlstate === '42501' ||
        probes.crossDatabaseMessageConfirmed === true) ? 'USER_PROBES_PASSED' : 'USER_PROBES_UNCONFIRMED';
  }
  async function retire(installed) {
    // Reserve most of the evidenced ENI release latency before the retirement submit deadline.
    const cutoff = withdrawal ? window.beforeProofBy : window.retirementSubmitBy - 27 * minute;
    const afterBy = withdrawal ? window.afterProofBy : window.retirementSubmitBy - 24 * minute;
    const before = await readTarget('rds-before-disarm', installed, true, target, cutoff);
    if (withdrawal) target = before;
    else target ??= before;
    bindAll(before.finalIdentifiers);
    if (ingressAttempted) await checkNoClients('psql-zero-before', cutoff, true);
    else note('NO_ACCESS_BEFORE_DISARM', await checkNoAccess('before-disarm', cutoff));
    const disarmed = await runStage('disarm', installed.snapshot);
    target = await readTarget('rds-after-disarm', installed, false, target, afterBy);
    if (ingressAttempted) {
      await checkNoClients('psql-zero-after', afterBy, false);
      await closeLinkedIngress();
    } else note('NO_ACCESS_AFTER_DISARM', await checkNoAccess('after-disarm', afterBy));
    await closeSource(window.retirementSubmitBy);
    await completeRetirement(disarmed);
  }
  async function closeLinkedIngress() {
    const actionBy = withdrawal ? window.sourceCloseBy : window.retirementSubmitBy;
    const closed = preconfirmedSource ?? await ask('source-session-close', withdrawal ? actionBy : window.retirementSubmitBy - 22 * minute, {
      environmentId: sourceBinding.environmentId, sessionId: sourceBinding.sessionId,
      ...(directDisposal && { sourceGroupId: sourceBinding.sourceGroupId, ...consoleScope,
        acceptsAlreadyClosed: true, acceptsAlreadyAbsent: true, reopenAllowed: false }),
    });
    need(closed?.userConfirmed === true && closed.sessionId === sourceBinding.sessionId, 'SESSION_CLOSE_UNCONFIRMED');
    if (directDisposal && closed.environmentAbsent === true) {
      const evidence = closed.consoleEvidence;
      checkSourceAbsenceTime(closed);
      projectFirstOpenRdsOnlySourceClosure({ binding: sourceBinding, consoleEvidence: evidence, deadline: actionBy, observedAt: now() });
      alreadyAbsentSource = closed;
      if (closed === preconfirmedSource) note('SOURCE_OPERATOR_CLOSURE_RESTORED', {
        environmentId: sourceBinding.environmentId, sessionId: sourceBinding.sessionId, observedAt: evidence.observedAt,
      });
    }
    sourceSessionClosed = true;
    const ruleId = bindings.exactTemporaryRdsIngressRuleId;
    need(ruleId || directDisposal, 'TEMPORARY_INGRESS_UNKNOWN');
    mode = 'closure';
    if (ruleId) projectFirstOpenRdsOnlySourceWrite({ action: 'revoke-security-group-ingress', groupId: target.targetGroupId, ruleId,
      result: await request('target-revoke-ingress', actionBy) });
    projectFirstOpenRdsOnlySourceIngress({ targetGroupId: target.targetGroupId, ruleId: null,
      result: await rowCall('target-ingress', actionBy) });
  }
  async function completeRetirement(disarmed) {
    await runStage('retire', disarmed.snapshot);
    const identity = await rowCall('identity', window.independentStopBy);
    need(identity.Account === manifest.identity.account && identity.Arn === manifest.identity.principalArn &&
      identity.UserId === manifest.identity.principalUserId, 'EXIT_IDENTITY');
    const readbacks = [];
    for (const key of firstOpenRdsOnlyFinalReadKeys) {
      const { parameters } = stages.resolveFinalRead({ key, bindings });
      let response;
      let error;
      try { response = await call(key, parameters, { deadlineMs: window.independentStopBy }); }
      catch (failure) { error = failure; }
      readbacks.push(stages.projectFinalRead({ key, bindings, parameters, response, error }));
    }
    note('INDEPENDENT_STOP_READS', { readbacks });
    need(readbacks.every(row => row.status === 'ABSENT'), 'INDEPENDENT_STOP_UNCONFIRMED');
    note('INDEPENDENT_STOP_CONFIRMED', { outcome });
  }
  try {
    if (withdrawal) {
      const history = scope.history;
      need(restoreDrain === undefined && restoreForward === undefined && restoreSource === undefined && restorePreflight === undefined &&
        (directDisposal || typeof withdrawalOptions?.projectPeerProof === 'function'), 'WITHDRAWAL_SCOPE');
      sourcePreparation = history.sourcePreparation;
      sourceBinding = history.sourceBinding;
      if (preconfirmedSource !== undefined) {
        need(continuation.priorScopeSha256 !== undefined && continuation.priorWindowKey !== undefined &&
          preconfirmedSource.userConfirmed === true && preconfirmedSource.sessionId === sourceBinding.sessionId &&
          preconfirmedSource.environmentAbsent === true, 'SOURCE_CLOSURE_CONTEXT');
        checkSourceAbsenceTime(preconfirmedSource);
        projectFirstOpenRdsOnlySourceClosure({ binding: sourceBinding, consoleEvidence: preconfirmedSource.consoleEvidence,
          deadline: window.sourceCloseBy, observedAt: now() });
      }
      sourceOffered = true;
      ingressAttempted = true;
      usedOperator = true;
      target = history.target;
      pendingInstallation = rehydrateFirstOpenRdsOnlyForwardInstalled({ scope, templateBytes: templates.forward,
        baseline: history.preflight.snapshot, receipt: history.installationReceipt });
      note('DRAIN_BASELINE_RESTORED', { evidence: pendingInstallation.planningEvidence });
      bindAll({ ...history.bindings, runUtcMinute: windowKey, unchangedCurrentUserTags: pendingInstallation.snapshot.stackTags,
        ...Object.fromEntries(Object.entries(templates).map(([phase, bytes]) => [phase + 'TemplateBytes', bytes.toString('utf8')])) });
      mode = 'drain-readback';
      if (afterStatus) {
        note('WITHDRAWAL_TARGET_STATUS_RESTORED', { readback: continuation.status, spentOrdinals: [2, 3] });
      } else if (directDisposal) {
        target = await readTarget('rds-before-disarm', pendingInstallation, true, target, window.beforeProofBy, 1);
        note('WITHDRAWAL_TARGET_CONFIRMED', { readback: target });
      }
      const row = await rowCall('target-ingress', window.beforeProofBy);
      const ruleId = row.SecurityGroupRules?.find(rule => rule.IsEgress === false)?.SecurityGroupRuleId ?? null;
      need(ruleId || directDisposal, 'TEMPORARY_INGRESS_UNKNOWN');
      const ingress = projectFirstOpenRdsOnlySourceIngress({ targetGroupId: target.targetGroupId,
        sourceGroupId: bindings.sourceGroupId, ruleId, result: row });
      if (ruleId) bind('exactTemporaryRdsIngressRuleId', ingress.ruleId);
      note('EXISTING_INGRESS_CONFIRMED', { readback: ingress });
      outcome = 'USER_PROBES_INCOMPLETE_WITHDRAWAL_ONLY';
      if (directDisposal) {
        await closeLinkedIngress();
        await closeSource(window.retirementSubmitBy);
        const protectedReadDue = Date.parse(afterStatus ? continuation.status.observedAtUtc : target.observedAt) + 30_000;
        if (now() < protectedReadDue) {
          need(protectedReadDue < window.disarmBy, 'RDS_READ_DEADLINE');
          await sleep(protectedReadDue - now());
        }
        directlyProtectedTarget = await readTarget('rds-before-disarm', pendingInstallation, true, target, window.disarmBy, 1);
        note('WITHDRAWAL_TARGET_CONFIRMED', { readback: directlyProtectedTarget });
        const disarmed = await runStage('disarm', pendingInstallation.snapshot);
        target = await readTarget('rds-after-disarm', pendingInstallation, false, directlyProtectedTarget, window.afterProofBy);
        note('WITHDRAWAL_TARGET_UNPROTECTED_CONFIRMED', { readback: target });
        await completeRetirement(disarmed);
      } else await retire(pendingInstallation);
      return { outcome, charged, sourceClosed: true, independentStop: true, usedOperator };
    }
    if (restoreDrain !== undefined) {
      need(fresh && restoreForward === undefined && restoreSource === undefined && restorePreflight === undefined &&
        isFirstOpenRdsOnlyFreshDrainCheckpoint(restoreDrain, scope) && typeof verifyAfterDrain === 'function' &&
        isFirstOpenRdsOnlyDrainPeerProof(beforeDrainProof, scope, 'before'), 'DRAIN_RESTORE');
      const cutoff = window.retirementSubmitBy - 27 * minute;
      need(now() < cutoff, 'DRAIN_WINDOW');
      readiness = restoreFirstOpenRdsOnlyReadinessRefreshReceipt(restoreDrain.sourceCheckpoint, scope);
      sourcePreparation = restoreDrain.sourcePreparation;
      sourceBinding = restoreDrain.sourceBinding;
      sourceOffered = true;
      ingressAttempted = true;
      usedOperator = true;
      target = restoreDrain.target;
      pendingInstallation = rehydrateFirstOpenRdsOnlyForwardInstalled({ scope, templateBytes: templates.forward,
        baseline: restoreDrain.preflight.snapshot, receipt: restoreDrain.installationReceipt });
      note('DRAIN_BASELINE_RESTORED', { evidence: pendingInstallation.planningEvidence });
      bindAll({ ...restoreDrain.bindings, runUtcMinute: windowKey, unchangedCurrentUserTags: pendingInstallation.snapshot.stackTags,
        ...Object.fromEntries(Object.entries(templates).map(([phase, bytes]) => [phase + 'TemplateBytes', bytes.toString('utf8')])) });
      mode = 'drain-readback';
      const row = await rowCall('target-ingress', cutoff);
      const ruleId = row.SecurityGroupRules?.find(rule => rule.IsEgress === false)?.SecurityGroupRuleId;
      const ingress = projectFirstOpenRdsOnlySourceIngress({ targetGroupId: target.targetGroupId,
        sourceGroupId: bindings.sourceGroupId, ruleId, result: row });
      bind('exactTemporaryRdsIngressRuleId', ingress.ruleId);
      note('EXISTING_INGRESS_CONFIRMED', { readback: ingress });
      outcome = 'USER_PROBES_INCOMPLETE_WITHDRAWAL_ONLY';
      await retire(pendingInstallation);
      return { outcome, charged, sourceClosed: true, independentStop: true, usedOperator };
    }

    const forwardRestored = restoreForward !== undefined;
    need(!forwardRestored || fresh && restoreSource === undefined && restorePreflight === undefined &&
      isFirstOpenRdsOnlyFreshForwardCheckpoint(restoreForward, scope) && typeof confirmForward === 'function', 'FORWARD_RESTORE');
    const sourceCheckpoint = restoreForward?.sourceCheckpoint ?? restoreSource;
    const sourceRestored = sourceCheckpoint !== undefined;
    need(!sourceRestored || fresh && restorePreflight === undefined &&
      isFirstOpenRdsOnlyFreshSourceCheckpoint(sourceCheckpoint, scope), 'SOURCE_RESTORE');
    need(restorePreflight === undefined || fresh && isFirstOpenRdsOnlyFreshPreflightCheckpoint(restorePreflight, scope),
      'PREFLIGHT_RESTORE');
    const preflight = sourceCheckpoint?.preflight ?? restorePreflight?.preflight ??
      await preflightFirstOpenRdsOnlyNext({ scope, expected, callRow, onResult: row => note('PREFLIGHT', { row }) });
    bindAll({ runUtcMinute: windowKey, unchangedCurrentUserTags: preflight.snapshot.stackTags,
      ...Object.fromEntries(Object.entries(templates).map(([phase, bytes]) => [phase + 'TemplateBytes', bytes.toString('utf8')])) });
    note(restorePreflight || sourceRestored ? 'PREFLIGHT_RESTORED' : 'PREFLIGHT_PASSED', { checks: preflight.checksPassed });
    if (sourceRestored) {
      sourcePreparation = sourceCheckpoint.sourcePreparation;
      sourceOffered = true;
      bind('sourceGroupId', sourcePreparation.sourceGroupId);
      readiness = restoreFirstOpenRdsOnlyReadinessRefreshReceipt(sourceCheckpoint, scope);
      note('SOURCE_AND_READINESS_RESTORED', { group: sourcePreparation.sourceGroupId, readiness: readiness.readbackSha256 });
    } else if (fresh) {
      need(typeof refreshReadiness === 'function', 'FRESH_READINESS_ENTRY');
      readiness = await refreshReadiness({ currentPlatformStack: preflight.snapshot, call,
        onResult: row => note('READINESS_REFRESH', { row }) });
      need(isFirstOpenRdsOnlyReadinessRefreshReceipt(readiness, scope), 'FRESH_READINESS_MISSING');
      note('READINESS_REFRESH_PASSED', { readback: readiness });
    }
    mode = 'source';
    if (!sourceRestored) {
      sourcePreparation = await prepareFirstOpenRdsOnlyNextSourceStage({ scope, call, bind, onPartial(receipt) {
        partialSource = receipt;
        note('SOURCE_GROUP_INDEPENDENTLY_BOUND', { readback: receipt });
      } });
      note('SOURCE_ISOLATED', { group: sourcePreparation.sourceGroupId, readback: sourcePreparation.isolatedReadback });
      sourceOffered = true;
    }
    if (forwardRestored) {
      sourceBinding = restoreForward.sourceBinding;
      bindAll(restoreForward.bindings);
      mode = 'forward-readback';
      pendingInstallation = await confirmForward({ baseline: preflight.snapshot, callRow });
      note('STAGE_RECEIPT', { receipt: pendingInstallation.receipt });
    } else {
      const input = sourceRestored ? { report: browserReport } :
        await ask('cloudshell', window.sourceReadyBy, { sourceGroupId: bindings.sourceGroupId, ...consoleScope });
      if (fresh) need(typeof input?.report === 'string', 'FRESH_CONSOLE_REPORT_REQUIRED');
      const source = input?.report === undefined ? input : projectFirstOpenRdsOnlyConsoleReport({
        report: input.report, scope, sourceGroupId: bindings.sourceGroupId, now: now(),
      });
      need(source?.started === true, 'SOURCE_NOT_READY');
      const { consoleEvidence, diagnostics, browserEvidence, consoleBracket } = source;
      const proof = await collectFirstOpenRdsOnlyNextSourceStage({ scope, sourcePreparation, call, bind, consoleEvidence, diagnostics,
        browserEvidence, consoleBracket, wait: sleep, now });
      sourceBinding = proof.binding;
      const counts = dispatch.usage();
      paidGate = verifyPaid({ scope, sourceEvidence: proof.sourceEvidence, sourcePreparation, readiness,
        remainingReads: manifest.directAws.readMaximum - counts.reads, remainingWrites: manifest.directAws.writeMaximum - counts.writes, now: now() });
      note('SOURCE_AND_RESERVE_CONFIRMED', { readback: paidGate });
      pendingInstallation = await runStage('forward', preflight.snapshot);
    }
    bindAll(bindFirstOpenRdsOnlyFinalIdentifiers({ manifest: old, stackBindings: pendingInstallation.receipt.bindings }));
    try {
      target = await readTarget('rds-forward', pendingInstallation, true, undefined, window.forwardFreezeBy);
      bindAll(target.finalIdentifiers);
      note('TARGET_CONFIRMED', { readback: target });
      outcome = await checkConnection();
    } catch (error) {
      outcome = 'USER_PROBES_UNCONFIRMED';
      note('FORWARD_FROZEN', { code: safeCode(error) });
    }
    await retire(pendingInstallation);
    return { outcome, charged, sourceClosed: true, independentStop: true, usedOperator };
  } catch (error) {
    note('FIELD_STOPPED', { code: safeCode(error), phase: error.phase ?? mode, checkpoint: error.checkpoint ?? null,
      charged, installedConfirmed: !!pendingInstallation, sourceGroupId: bindings.sourceGroupId ?? initialSourceGroup ?? null });
    if (!withdrawal && charged && !pendingInstallation && restoreForward === undefined && now() < window.independentStopBy) {
      try {
        const response = await rowCall('stack-failure-diagnostic', window.independentStopBy);
        note('STACK_FAILURE_DIAGNOSTIC', { eventCount: response?.StackEvents?.length ?? null,
          nextPage: Boolean(response?.NextToken) });
      } catch (failure) { note('STACK_FAILURE_DIAGNOSTIC_UNCONFIRMED', { code: safeCode(failure) }); }
    }
    // Where the sole source can still be safely identified, close it after a pre-RDS stop.
    if ((!charged || restoreForward !== undefined && !pendingInstallation && !ingressAttempted) &&
        (sourcePreparation || partialSource) && !sourceCloseOffered) {
      try { await closeSource(window.independentStopBy); }
      catch (failure) { note('SOURCE_WITHDRAWAL_UNCONFIRMED', { code: safeCode(failure) }); }
    }
    return { outcome: 'INCOMPLETE', charged, sourceClosed: !!sourceWithdrawal, independentStop: false,
      code: safeCode(error), checkpoint: error.checkpoint ?? null, usedOperator };
  }
}
