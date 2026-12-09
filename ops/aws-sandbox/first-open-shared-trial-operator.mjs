import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { isFirstOpenSharedRdsEndpoint } from '../../lib/deployments/execution/first-open-shared-rds.mjs';
import { prepareNativeFirstOpenSharedTrialWindow } from './first-open-shared-trial-window.mjs';

const evidenceKeys = ['reviewBytes', 'approvalBytes', 'preflightReviewBytes', 'preflightApprovalBytes', 'consoleEvidenceBytes',
  'supplementalReadbackApprovalBytes'];
const reviewedForwardInput = new URL('../../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-0900.render-forward.ndjson', import.meta.url);
const reviewedForwardInputSha256 = '3afea1c5e094a5a5b10e6b1d2951f95a16ab4d366ac18862cc93714ddf8f15df';
const actions = new Set([
  'renderForward', 'createPlatformChangeSet', 'executePlatformChangeSet', 'confirmPlatformStage', 'collectForwardResources',
  'checkSourceGroupBeforeCreation', 'readBootstrapVersion', 'executeSourceForward', 'executeSourceCleanup', 'readSourceProviderEvidence',
  'sourceUsage', 'renderCloudShell', 'beginWithdrawal', 'collectSourceWithdrawal', 'collectNeverStartedWithdrawal',
  'collectCellAndImports', 'prepareManualRdsObservation', 'collectRdsAvailability', 'collectNoSourceRdsAvailability',
  'renderRetirement', 'collectFeeStop', 'renderExpiry', 'usage',
]);
const consoleParameters = new Map([
  ['create-vpc-environment', ['name', 'account', 'region', 'operatorArn', 'vpcId', 'subnetId', 'securityGroupIds', 'publicIpv4']],
  ['start-console-session', ['environmentId', 'operatorArn']],
  ['close-console-session', ['environmentId', 'sessionId', 'operatorArn']],
  ['delete-vpc-environment', ['environmentId', 'operatorArn']],
]);
const bootstrapFields = ['requestSha256', 'tlsVerified', 'administratorConnectionClosed', 'leastPrivilegeVerified', 'outcome'];
const connectionFields = ['host', 'port', 'database', 'administrator', 'sslmode', 'caSha256', 'environmentId', 'sessionId', 'eniId',
  'dbArn', 'dbiResourceId'];
const privateFields = new Set(['password', 'credential', 'credentials', 'secret', 'secretvalue', 'secretstring', 'secretbinary',
  'secretaccesskey', 'sessiontoken', 'accesstoken', 'refreshtoken', 'masteruserpassword', 'pgpassword', 'passwd', 'privatekey']);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value);
const scopeDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const shellId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/.test(value);
const eniId = value => typeof value === 'string' && /^eni-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(value);
const publicError = error => /^T42_[A-Z0-9_]{1,120}$/.test(error?.message ?? '') ? error.message : 'T42_TRIAL_OPERATOR_OPERATION_UNKNOWN';

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_OPERATOR_' + code);
}

function exactFields(value, required, optional = []) {
  return object(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function isPrivateKey(key) {
  return privateFields.has(key.toLowerCase().replace(/[^a-z]/g, ''));
}

function hasPrivateField(value) {
  return value && typeof value === 'object' && Object.entries(value).some(([key, item]) => isPrivateKey(key) || hasPrivateField(item));
}

function publicValue(value) {
  if (Array.isArray(value)) return value.map(publicValue);
  if (!object(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !isPrivateKey(key)).map(([key, item]) => [key, publicValue(item)]));
}

function readReviewedForwardInput() {
  let bytes;
  try { bytes = readFileSync(reviewedForwardInput); }
  catch { throw Error('T42_TRIAL_OPERATOR_FORWARD_INPUT_UNAVAILABLE'); }
  need(createHash('sha256').update(bytes).digest('hex') === reviewedForwardInputSha256, 'FORWARD_INPUT_DIGEST');
  const packet = JSON.parse(bytes);
  need(exactFields(packet, ['id', 'action', 'input']) && packet.action === 'renderForward' &&
    object(packet.input) && !hasPrivateField(packet.input), 'FORWARD_INPUT_SCOPE');
  return packet.input;
}

function consoleHandoff(request) {
  const keys = consoleParameters.get(request.stage);
  need(keys && exactFields(request.parameters, keys) && !hasPrivateField(request.parameters), 'CONSOLE_REQUEST');
  const params = request.parameters;
  need(params.operatorArn === 'arn:aws:iam::402010193138:user/techlong-sandbox-dev' &&
    (request.stage === 'create-vpc-environment' ? params.name === 'techlong-t42-rds-verify' && params.account === '402010193138' &&
      params.region === 'ca-central-1' && params.vpcId === 'vpc-011dab69fff93972b' && params.subnetId === 'subnet-023b1a81311709ed3' &&
      params.publicIpv4 === false && Array.isArray(params.securityGroupIds) && params.securityGroupIds.length === 1 &&
      /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(params.securityGroupIds[0]) : shellId(params.environmentId) &&
      (request.stage !== 'close-console-session' || shellId(params.sessionId))), 'CONSOLE_REQUEST');
  return { stage: request.stage, parameters: request.parameters };
}

function bootstrapHandoff(request) {
  const credential = request.credentialRequest;
  const params = credential?.parameters;
  const connection = request.connection;
  need(exactFields(credential, ['service', 'action', 'parameters']) && credential.service === 'secretsmanager' && credential.action === 'get-secret-value' &&
    exactFields(params, ['SecretId', 'VersionId', 'VersionStage']) && params.VersionStage === 'AWSCURRENT' &&
    /^arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-[A-Za-z0-9-]+$/.test(params.SecretId) &&
    /^[A-Za-z0-9-]{32,64}$/.test(params.VersionId) && scopeDigest(request.requestSha256) && scopeDigest(request.sqlSha256) &&
    exactFields(connection, connectionFields) && isFirstOpenSharedRdsEndpoint(connection.host) && connection.port === 5432 &&
    connection.database === 'techlong_control' && connection.administrator === 'techlongadmin' && connection.sslmode === 'verify-full' &&
    scopeDigest(connection.caSha256) && shellId(connection.environmentId) && shellId(connection.sessionId) && eniId(connection.eniId) &&
    connection.dbArn === 'arn:aws:rds:ca-central-1:402010193138:db:techlong-sandbox-control-pg16' &&
    /^db-[A-Z0-9]{16,32}$/.test(connection.dbiResourceId), 'BOOTSTRAP_REQUEST');
  return { credentialRequest: { ...credential }, connection: { ...request.connection }, requestSha256: request.requestSha256,
    sqlSha256: request.sqlSha256, sqlBundle: 'ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs' };
}

function handoffResult(pending, value) {
  if (pending.kind === 'bootstrap') {
    need(exactFields(value, bootstrapFields) && value.requestSha256 === pending.operation.requestSha256 &&
      value.tlsVerified === true && value.administratorConnectionClosed === true && value.leastPrivilegeVerified === true &&
      value.outcome === 'confirmed-synthetic-logins', 'BOOTSTRAP_RESPONSE');
    return Object.fromEntries(bootstrapFields.map(key => [key, value[key]]));
  }
  const stage = pending.operation.stage;
  const session = stage === 'start-console-session' || stage === 'close-console-session';
  need(exactFields(value, session ? ['confirmed', 'environmentId', 'sessionId'] : ['confirmed', 'environmentId'],
    stage === 'create-vpc-environment' ? ['eniId'] : []) && value.confirmed === true && shellId(value.environmentId) &&
    (pending.operation.parameters.environmentId === undefined || value.environmentId === pending.operation.parameters.environmentId) &&
    (!session || shellId(value.sessionId)) && (stage !== 'close-console-session' || value.sessionId === pending.operation.parameters.sessionId) &&
    (value.eniId === undefined || eniId(value.eniId)), 'CONSOLE_RESPONSE');
  return { confirmed: true, environmentId: value.environmentId, ...(session && { sessionId: value.sessionId }),
    ...(value.eniId && { eniId: value.eniId }) };
}

/** Keep the approved preflight, opening and all explicit operator actions in one process. */
export async function runFirstOpenSharedTrialOperator({ input, output, evidence, prepare = prepareNativeFirstOpenSharedTrialWindow, now = Date.now } = {}) {
  need(input && typeof output?.write === 'function' && typeof prepare === 'function' && typeof now === 'function' &&
    exactFields(evidence, evidenceKeys) && evidenceKeys.every(key => evidence[key] instanceof Uint8Array), 'ENTRY');
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  const seenIds = new Set();
  let preparation;
  let trial;
  let preparationAttempted = false;
  let active;
  let pending;
  let sequence = 0;
  let closed = false;
  const emit = event => output.write(JSON.stringify(event) + '\n');
  const rejectLine = code => emit({ event: 'rejected', code: 'T42_TRIAL_OPERATOR_' + code });

  function settleHandoff(current, error, value) {
    if (!current || pending !== current) return;
    pending = undefined;
    clearTimeout(current.timer);
    if (error) current.reject(error);
    else current.resolve(value);
  }

  function requestHandoff(kind, request) {
    const time = now();
    need(active && !closed && !pending && Number.isSafeInteger(request.deadlineMs) && time < request.deadlineMs, 'HANDOFF_OPEN');
    const operation = kind === 'console' ? consoleHandoff(request) : bootstrapHandoff(request);
    const handoffId = 'handoff-' + ++sequence;
    return new Promise((resolve, reject) => {
      const current = { kind, operation, handoffId, deadlineMs: request.deadlineMs, resolve, reject };
      pending = current;
      current.timer = setTimeout(() => settleHandoff(current, Error('T42_TRIAL_OPERATOR_HANDOFF_TIMEOUT')), request.deadlineMs - time);
      emit({ event: 'handoff', id: active.id, handoffId, kind, operation, deadlineAt: new Date(request.deadlineMs).toISOString() });
    });
  }

  async function invoke(action, value) {
    if (action === 'prepare') {
      need(value === undefined && !preparationAttempted, 'PREPARE_ONCE');
      preparationAttempted = true;
      const prepared = await prepare({ ...evidence, sourcePorts: {
        callConsole: request => requestHandoff('console', request), callBootstrap: request => requestHandoff('bootstrap', request),
      } });
      need(typeof prepared?.open === 'function' && typeof prepared.preflight?.state === 'string', 'PREPARE_RESULT');
      preparation = prepared;
      return { state: preparation.preflight.state, usage: preparation.preflight.usage, stop: preparation.preflight.stop };
    }
    if (action === 'open') {
      need(value === undefined && !trial && preparation?.preflight.state === 'PREFLIGHT_PASSED', 'OPEN_ORDER');
      const opened = await preparation.open();
      need(scopeDigest(opened?.scopeSha256), 'OPEN_RESULT');
      trial = opened;
      return { state: 'TRIAL_OPEN', scopeSha256: trial.scopeSha256, timing: trial.timing };
    }
    need(actions.has(action) && trial && typeof trial[action] === 'function', 'COMMAND_SCOPE');
    if (action === 'renderForward' && value === undefined) return trial.renderForward(readReviewedForwardInput());
    return trial[action](value);
  }

  try {
    for await (const line of lines) {
      let message;
      try { if (line.length <= 262_144) message = JSON.parse(line); } catch { /* The line is never echoed. */ }
      if (message?.action === 'resolveHandoff') {
        const current = pending;
        if (!current || !exactFields(message, ['action', 'handoffId', 'result']) || message.handoffId !== current.handoffId) {
          rejectLine('HANDOFF_RESPONSE_SCOPE');
          if (current) settleHandoff(current, Error('T42_TRIAL_OPERATOR_HANDOFF_RESPONSE_SCOPE'));
          continue;
        }
        try {
          need(now() < current.deadlineMs, 'HANDOFF_TIMEOUT');
          settleHandoff(current, null, handoffResult(current, message.result));
        } catch (error) {
          settleHandoff(current, error);
        }
        continue;
      }
      if (!exactFields(message, ['id', 'action'], ['input']) || !id(message.id) || typeof message.action !== 'string' ||
        (Object.hasOwn(message, 'input') && !object(message.input)) || hasPrivateField(message.input)) {
        rejectLine('INPUT');
        continue;
      }
      if (seenIds.has(message.id)) { rejectLine('COMMAND_REPLAY'); continue; }
      if (message.action === 'finish' && message.input === undefined) break;
      if (active) { rejectLine('BUSY'); continue; }
      seenIds.add(message.id);
      const command = active = { id: message.id };
      command.done = Promise.resolve().then(() => invoke(message.action, message.input)).then(result => {
        emit({ event: 'result', id: command.id, result: publicValue(result) ?? null });
      }).catch(error => {
        emit({ event: 'error', id: command.id, code: publicError(error) });
      }).finally(() => { active = undefined; });
    }
  } finally {
    closed = true;
    lines.close();
    settleHandoff(pending, Error('T42_TRIAL_OPERATOR_INPUT_CLOSED'));
    await active?.done;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [mode, ...files] = process.argv.slice(2);
    need(mode === '--execute' && files.length === evidenceKeys.length, 'USAGE');
    const evidence = Object.fromEntries(evidenceKeys.map((key, index) => [key, readFileSync(files[index])]));
    await runFirstOpenSharedTrialOperator({ input: process.stdin, output: process.stdout, evidence });
  } catch (error) {
    process.stderr.write(publicError(error) + '\n');
    process.exitCode = 1;
  }
}
