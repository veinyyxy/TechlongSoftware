import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  firstOpenRdsOnlyFinalReadKeys,
  projectFirstOpenRdsOnlyFinalRead,
  resolveFirstOpenRdsOnlyFinalRead,
} from './first-open-rds-only-exit.mjs';
import { isFirstOpenRdsOnlySameNameScope } from './first-open-rds-only-same-name-scope.mjs';
import { isFirstOpenRdsOnlyFreshScope } from './first-open-rds-only-fresh-scope.mjs';
import { isFirstOpenRdsOnlyWithdrawalAuthority } from './first-open-rds-only-withdrawal-authority.mjs';
import { runFirstOpenRdsOnlyStage } from './first-open-rds-only-stages.mjs';
import { projectFirstOpenRdsOnlySourceIngress } from './first-open-rds-only-source.mjs';
import { projectFirstOpenRdsOnlySecretMetadata, projectFirstOpenRdsOnlyTarget } from './first-open-rds-only-target.mjs';
import { canonicalJson } from './scripts/verify-change-set-template.mjs';

const nextSha256 = 'b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2';
const oldSha256 = '499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a';
const phases = ['forward', 'disarm', 'retire'];
const targetKeys = ['rds-forward', 'rds-before-disarm', 'rds-after-disarm', 'rds-secret-metadata', 'rds-secret-permission'];
const sha = value => createHash('sha256').update(value).digest('hex');
const hash = value => sha(canonicalJson(value));
const iso = value => new Date(value).toISOString();
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const noAddresses = value => value === undefined || Array.isArray(value) && value.length === 0;

function need(condition, reason) {
  if (!condition) throw Error(`T42_RDS_ONLY_NEXT_RDS_${reason}`);
}

function resolve(value, bindings) {
  if (Array.isArray(value)) return value.map(item => resolve(item, bindings));
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, bindings)]));
  if (typeof value !== 'string' || !value.includes('@')) return value;
  if (/^@[A-Za-z0-9]+$/.test(value)) {
    const field = bindings[value.slice(1)];
    need(Object.hasOwn(bindings, value.slice(1)) && field != null && field !== '', 'MISSING_SELECTOR_BINDING');
    return field;
  }
  return value.replace(/@([A-Za-z0-9]+)/g, (_, key) => {
    const field = bindings[key];
    need(typeof field === 'string' && field.length > 0 && !field.includes('@'), 'MISSING_SELECTOR_BINDING');
    return field;
  });
}

function acceptedArn(result, manifest, phase, windowKey) {
  const prefix = `arn:aws:cloudformation:${manifest.identity.region}:${manifest.identity.account}:changeSet/t42p-${windowKey}-${phase}/`;
  const arn = result?.Id;
  need(result?.StackId === manifest.resources.stackId && typeof arn === 'string' && arn.startsWith(prefix) &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(arn.slice(prefix.length)), 'CREATE_ACK');
  return arn;
}

/** Adapt only the reviewed, unchanged RDS request families. The caller owns slots, phase gates and transport. */
export function createFirstOpenRdsOnlyNextRdsStage({ reviewBytes, oldReviewBytes, scope,
  call, bind, now = Date.now, sleep, onEvent = () => {} } = {}) {
  need(reviewBytes instanceof Uint8Array && sha(reviewBytes) === nextSha256 &&
    oldReviewBytes instanceof Uint8Array && sha(oldReviewBytes) === oldSha256, 'REVIEW_BYTES');
  const manifest = JSON.parse(Buffer.from(reviewBytes));
  const old = JSON.parse(Buffer.from(oldReviewBytes));
  const withdrawal = isFirstOpenRdsOnlyWithdrawalAuthority(scope);
  const sameName = withdrawal || isFirstOpenRdsOnlySameNameScope(scope) || isFirstOpenRdsOnlyFreshScope(scope);
  need((sameName ? scope.selectorSha256 === nextSha256 : scope?.scopeSha256 === nextSha256 && scope.selectorSha256 === undefined) &&
    digest(scope.approvalSha256) && isDeepStrictEqual(withdrawal ? scope.selectorManifest : scope.manifest, manifest) &&
    manifest.binds.oldReview.sha256 === oldSha256 && isDeepStrictEqual(manifest.stages, old.stages) &&
    isDeepStrictEqual(manifest.resources, old.resources) && isDeepStrictEqual(manifest.identity, old.identity), 'REVIEW_SCOPE');
  const { scopeSha256, window, windowKey } = scope;
  need(Number.isSafeInteger(window?.openedAt) && /^\d{8}-\d{4}$/.test(windowKey ?? '') &&
    windowKey === iso(window.openedAt).slice(0, 16).replace(/[-:]/g, '').replace('T', '-') &&
    (withdrawal || Object.entries(manifest.timing.elapsedMinutes).every(([key, minutes]) => window[key] === window.openedAt + minutes * 60_000)),
    'WINDOW');
  need([call, bind, now, onEvent].every(fn => typeof fn === 'function') && (sleep === undefined || typeof sleep === 'function'), 'DEPENDENCIES');

  const oldRows = new Map([...old.directAws.reads, ...old.directAws.mutations].map(row => [row.key, row]));
  const approvedRows = new Map([...manifest.directAws.reads, ...manifest.directAws.mutations].map(row => [row.key, row]));
  const approved = key => {
    const row = approvedRows.get(key);
    need(row && isDeepStrictEqual(row, oldRows.get(key)), 'SELECTOR_REVIEW');
    return row;
  };
  const stackKeys = [...oldRows.values()].filter(row => row.service === 'cloudformation' &&
    phases.some(phase => row.key.startsWith(phase + '-'))).map(row => row.key);
  for (const key of [...stackKeys, ...targetKeys, ...firstOpenRdsOnlyFinalReadKeys]) approved(key);

  let active = false;
  const attempted = new Set();
  async function runStage({ phase, baseline, templateBytes } = {}) {
    need(!active && phases.includes(phase) && (!withdrawal || phase !== 'forward') && !attempted.has(phase), 'STAGE_ATTEMPT');
    const disarmBy = withdrawal ? window.disarmBy : window.retirementSubmitBy;
    const writeDeadlineMs = phase === 'forward' ? window.paidForwardSubmitBy : phase === 'disarm' ? disarmBy : window.retirementSubmitBy;
    const deadlineMs = phase === 'forward' ? window.forwardFreezeBy : phase === 'disarm' ? disarmBy : window.independentStopBy;
    need(now() >= window.openedAt && now() < writeDeadlineMs && templateBytes instanceof Uint8Array, 'STAGE_WINDOW');
    const bindings = { runUtcMinute: windowKey, [phase + 'TemplateBytes']: Buffer.from(templateBytes).toString('utf8'),
      unchangedCurrentUserTags: baseline?.stackTags };
    const nextPollAt = new Map();
    active = true;
    attempted.add(phase);
    const emit = fields => onEvent(Object.freeze({ phase, scopeSha256, windowKey, observedAt: iso(now()), ...fields }));
    try {
      await emit({ state: 'STAGE_BEGAN' });
      const verified = await runFirstOpenRdsOnlyStage({ reviewBytes: oldReviewBytes, phase, windowKey, templateBytes, baseline,
        now, sleep, writeDeadlineMs, deadlineMs,
        async call(key, parameters, options) {
          need(stackKeys.includes(key) && key.startsWith(phase + '-'), 'STAGE_SELECTOR');
          const row = approved(key);
          const expected = resolve(row.parameters, bindings);
          need(isDeepStrictEqual(parameters, expected), 'REQUEST_PARAMETERS');
          const mutation = row.action === 'create-change-set' || row.action === 'execute-change-set';
          need(options?.deadlineMs === (mutation ? writeDeadlineMs : deadlineMs) && now() < options.deadlineMs, 'REQUEST_DEADLINE');
          const interval = key.endsWith('-preview') ? 30_000 : key.endsWith('-execute-poll') ? (phase === 'retire' ? 120_000 : 60_000) : 0;
          const notBefore = nextPollAt.get(key) ?? 0;
          const delay = notBefore - now();
          if (delay > 0) {
            need(notBefore < options.deadlineMs, 'REQUEST_DEADLINE');
            await (sleep ?? wait)(delay);
            need(now() >= notBefore && now() < options.deadlineMs, 'POLL_INTERVAL');
          }
          await emit({ state: 'STAGE_REQUEST', key, mutation, requestSha256: hash(parameters) });
          need(now() < options.deadlineMs, 'REQUEST_DEADLINE');
          const result = await call(key, parameters, options);
          // The transport can renew authentication before actually submitting a request.
          if (interval > 0) nextPollAt.set(key, now() + interval);
          if (row.action === 'create-change-set') {
            const changeSetArn = acceptedArn(result, manifest, phase, windowKey);
            const name = phase + 'ChangeSetArn';
            bindings[name] = changeSetArn;
            await bind(name, changeSetArn);
            await emit({ state: 'STAGE_CREATE_ACKNOWLEDGED', key, changeSetArn });
          } else if (row.action === 'execute-change-set') {
            await emit({ state: 'STAGE_EXECUTE_ACKNOWLEDGED', key, changeSetArn: bindings[phase + 'ChangeSetArn'] });
          }
          return result;
        },
      });
      const { readbackSha256: stageVerificationSha256, ...facts } = verified.receipt;
      const normalized = { ...facts, trialScopeSha256: scopeSha256, stageVerificationSha256 };
      const receipt = Object.freeze({ ...normalized, readbackSha256: hash(normalized) });
      await emit({ state: 'STAGE_CONFIRMED', changeSetArn: receipt.changeSetArn, readbackSha256: receipt.readbackSha256 });
      return Object.freeze({ receipt, snapshot: verified.snapshot });
    } catch (error) {
      const code = /^T42_[A-Z0-9_]{1,120}$/.test(error?.message ?? '') ? error.message : 'T42_RDS_ONLY_NEXT_RDS_UNCONFIRMED';
      const checkpoint = error?.checkpoint ?? 'PLAN_NOT_CONFIRMED';
      const changeSetArn = error?.changeSetArn ?? bindings[phase + 'ChangeSetArn'];
      await emit({ state: 'STAGE_STOPPED', code, checkpoint, ...(changeSetArn && { changeSetArn }) });
      throw Object.assign(Error(code), { phase, checkpoint, ...(changeSetArn && { changeSetArn }) });
    } finally {
      active = false;
    }
  }

  function resolveTargetRead({ key, bindings = {} } = {}) {
    need(targetKeys.includes(key) && (!withdrawal || key === 'rds-before-disarm' || key === 'rds-after-disarm'), 'TARGET_SELECTOR');
    const row = approved(key);
    const parameters = resolve(row.parameters, bindings);
    if (key.startsWith('rds-secret-')) {
      const arn = key === 'rds-secret-metadata' ? parameters.SecretId : parameters.ResourceArns[0];
      need(typeof arn === 'string' &&
        /^arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-[A-Za-z0-9]{6}$/.test(arn),
      'TARGET_SECRET_SELECTOR');
    }
    return Object.freeze({ ...row, parameters });
  }

  function resolveFinalRead({ key, bindings = {} } = {}) {
    need(firstOpenRdsOnlyFinalReadKeys.includes(key), 'FINAL_SELECTOR');
    const row = resolveFirstOpenRdsOnlyFinalRead({ manifest: old, key, bindings });
    need(isDeepStrictEqual(row.parameters, resolve(approved(key).parameters, bindings)), 'FINAL_PARAMETERS');
    return row;
  }

  function projectFinalRead(input = {}) {
    const expected = resolveFinalRead(input);
    need(isDeepStrictEqual(input.parameters, expected.parameters), 'FINAL_PARAMETERS');
    return projectFirstOpenRdsOnlyFinalRead({ ...input, manifest: old });
  }

  function projectNoAccess({ phase, sourceBinding, target, ledger, eniResult, targetIngressResult, observedAt = now() } = {}) {
    const before = phase === 'before-disarm';
    need((before || phase === 'after-disarm') && Number.isSafeInteger(observedAt) && observedAt <= now() &&
      observedAt < window.retirementSubmitBy && ledger?.targetIngressAttempts === 0 && ledger.databaseConnectionAttempts === 0 &&
      ledger.ambiguities === 0 && [undefined, 0].includes(ledger.adminDatabaseConnectionAttempts), 'NO_ACCESS_LEDGER');
    const { readbackSha256: sourceSha, ...source } = sourceBinding ?? {};
    const { readbackSha256: targetSha, ...rds } = target ?? {};
    need(source.state === 'EXACT_ACTIVE_CLOUDSHELL_SOURCE' && sourceSha === sha(JSON.stringify(source)) &&
      Date.parse(source.observedAt) >= window.openedAt && Date.parse(source.observedAt) < window.sourceReadyBy &&
      source.account === manifest.identity.account && source.region === manifest.identity.region && source.vpcId === manifest.resources.vpc &&
      source.subnetId === manifest.resources.subnet && rds.state === 'RDS_TARGET_CONFIRMED' && targetSha === hash(rds) &&
      rds.dbInstanceArn === manifest.resources.dbArn && rds.deletionProtection === before &&
      Date.parse(rds.observedAt) <= observedAt && Date.parse(rds.trialStartedAt) >= window.openedAt, 'NO_ACCESS_SCOPE');
    if (sameName) need([scope.priorSource, scope.additionalPreviousSource].every(previous =>
      source.sourceGroupId !== previous.groupId && source.eniId !== previous.eniId), 'PRIOR_SOURCE');

    const rows = eniResult?.NetworkInterfaces;
    const [eni] = Array.isArray(rows) ? rows : [];
    need(record(eniResult) && Array.isArray(rows) && rows.length === 1 && eniResult.IsTruncated !== true &&
      [eniResult.NextToken, eniResult.nextToken, eniResult.Marker, eniResult.NextMarker].every(cursor => cursor == null) &&
      eni?.NetworkInterfaceId === source.eniId && eni.OwnerId === source.account && eni.VpcId === source.vpcId &&
      eni.SubnetId === source.subnetId && eni.Status === 'in-use' && eni.PrivateIpAddress === source.privateIpv4 &&
      eni.Association == null && !eni.PublicDnsName && !eni.Ipv6Address && noAddresses(eni.Ipv6Addresses) &&
      noAddresses(eni.Ipv6Prefixes) && noAddresses(eni.Ipv4Prefixes) &&
      (eni.PrivateIpAddresses === undefined || Array.isArray(eni.PrivateIpAddresses) &&
        eni.PrivateIpAddresses.every(row => row?.Association == null)) &&
      Array.isArray(eni.TagSet) && eni.TagSet.filter(tag => tag?.Key === 'ManagedByCloudShell').length === 1 &&
      Array.isArray(eni.Groups) && eni.Groups.length === 1 && eni.Groups[0]?.GroupId === source.sourceGroupId, 'NO_ACCESS_ENI');
    const ingress = projectFirstOpenRdsOnlySourceIngress({ result: targetIngressResult, targetGroupId: rds.targetGroupId,
      sourceGroupId: source.sourceGroupId, ruleId: null });
    const facts = { state: 'NO_DATABASE_ACCESS_PROVED', trialScopeSha256: scopeSha256, windowKey, phase,
      dbInstanceArn: rds.dbInstanceArn, dbiResourceId: rds.dbiResourceId, targetReadbackSha256: targetSha, sourceBindingSha256: sourceSha,
      eniId: source.eniId, eniReadbackSha256: hash(eniResult), ingressReadbackSha256: ingress.readbackSha256,
      targetIngressAttempts: 0, databaseConnectionAttempts: 0, observedAt: iso(observedAt) };
    return Object.freeze({ ...facts, readbackSha256: hash(facts) });
  }

  return Object.freeze({ runStage, resolveTargetRead, resolveFinalRead, projectFinalRead, projectNoAccess,
    projectTarget: (input = {}) => projectFirstOpenRdsOnlyTarget({ ...input, manifest: old }),
    projectSecretMetadata: projectFirstOpenRdsOnlySecretMetadata });
}
