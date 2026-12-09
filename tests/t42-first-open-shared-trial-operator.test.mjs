import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { runFirstOpenSharedTrialOperator } from '../ops/aws-sandbox/first-open-shared-trial-operator.mjs';

const evidence = Object.fromEntries(['reviewBytes', 'approvalBytes', 'preflightReviewBytes', 'preflightApprovalBytes',
  'consoleEvidenceBytes', 'supplementalReadbackApprovalBytes'].map(key => [key, Buffer.from(key)]));
const operatorArn = 'arn:aws:iam::402010193138:user/techlong-sandbox-dev';
const digest = 'a'.repeat(64);
const environmentId = 'env-fixture';
const sessionId = 'session-fixture';
const bootstrapReply = { requestSha256: digest, tlsVerified: true, administratorConnectionClosed: true,
  leastPrivilegeVerified: true, outcome: 'confirmed-synthetic-logins' };
const bootstrapRequest = {
  requestSha256: digest, sqlSha256: digest, sql: 'fixture private bootstrap body',
  credentialRequest: { service: 'secretsmanager', action: 'get-secret-value', parameters: {
    SecretId: 'arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-test', VersionId: 'a'.repeat(32), VersionStage: 'AWSCURRENT' } },
  connection: { host: 'techlong-sandbox-control-pg16.fixture.ca-central-1.rds.amazonaws.com', port: 5432,
    database: 'techlong_control', administrator: 'techlongadmin', sslmode: 'verify-full', caSha256: digest, environmentId, sessionId,
    eniId: 'eni-12345678', dbArn: 'arn:aws:rds:ca-central-1:402010193138:db:techlong-sandbox-control-pg16', dbiResourceId: 'db-' + 'A'.repeat(24) },
};

function fixture({ timeoutMs = 2000 } = {}) {
  const input = new PassThrough();
  const events = [];
  const calls = [];
  const forwardInputs = [];
  const operator = runFirstOpenSharedTrialOperator({ input, output: { write: line => { events.push(JSON.parse(line)); } }, evidence,
    prepare: ({ sourcePorts, ...received }) => {
      calls.push('prepare');
      assert.deepEqual(received, evidence);
      return { preflight: { state: 'PREFLIGHT_PASSED', usage: { calls: 26 }, stop: null, password: 'fixture-secret' },
        open() {
          calls.push('open');
          return { scopeSha256: digest, timing: { scope: 'test-only' },
            renderForward(value) { forwardInputs.push(value); return { state: 'RENDERED' }; },
            executeSourceForward({ kind }) {
              calls.push(kind);
              const deadlineMs = Date.now() + timeoutMs;
              return kind === 'console' ? sourcePorts.callConsole({ stage: 'start-console-session', deadlineMs,
                parameters: { environmentId, operatorArn } }) : sourcePorts.callBootstrap({ ...bootstrapRequest, deadlineMs });
            },
            collectNeverStartedWithdrawal() { calls.push('never-started'); return { state: 'confirmed' }; },
            collectNoSourceRdsAvailability(value) { calls.push(value.phase); return { state: 'confirmed' }; },
            renderRetirement() { calls.push('retirement'); return { status: 'review' }; },
            collectFeeStop() { calls.push('fee-stop'); return { state: 'confirmed' }; },
          };
        } };
    } });
  const send = message => input.write(JSON.stringify(message) + '\n');
  async function wait(predicate) {
    const timeout = Date.now() + 3000;
    while (Date.now() < timeout) {
      const event = events.find(predicate);
      if (event) { await tick(); return event; }
      await tick();
    }
    throw Error('No matching operator event');
  }
  const event = (kind, id) => wait(row => row.event === kind && row.id === id);
  async function open() {
    send({ id: 'prepare', action: 'prepare' });
    assert.equal((await event('result', 'prepare')).result.state, 'PREFLIGHT_PASSED');
    send({ id: 'open', action: 'open' });
    assert.equal((await event('result', 'open')).result.state, 'TRIAL_OPEN');
  }
  return { input, events, calls, forwardInputs, operator, send, wait, event, open };
}

test('renderForward reuses the sealed inputs only after opening and still accepts explicit inputs', async t => {
  const f = fixture();
  t.after(() => { f.input.end(); });
  const sealed = readFileSync(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-0900.render-forward.ndjson',
    import.meta.url));
  assert.equal(createHash('sha256').update(sealed).digest('hex'), '3afea1c5e094a5a5b10e6b1d2951f95a16ab4d366ac18862cc93714ddf8f15df');
  const packet = JSON.parse(sealed);

  f.send({ id: 'early-render', action: 'renderForward' });
  assert.equal((await f.event('error', 'early-render')).code, 'T42_TRIAL_OPERATOR_COMMAND_SCOPE');
  assert.deepEqual(f.forwardInputs, []);
  await f.open();

  f.send({ id: 'sealed-forward', action: 'renderForward' });
  assert.deepEqual((await f.event('result', 'sealed-forward')).result, { state: 'RENDERED' });
  const inline = { basis: { platform: 'explicit fixture platform' } };
  f.send({ id: 'inline-forward', action: 'renderForward', input: inline });
  assert.deepEqual((await f.event('result', 'inline-forward')).result, { state: 'RENDERED' });
  assert.deepEqual(f.forwardInputs, [packet.input, inline]);

  f.send({ id: 'finish', action: 'finish' });
  await f.operator;
});

test('explicit prepare and open keep all source and retirement steps in one process with exact public handoffs', async () => {
  const f = fixture();
  assert.deepEqual(f.calls, []);
  f.send({ id: 'early', action: 'collectFeeStop' });
  assert.equal((await f.event('error', 'early')).code, 'T42_TRIAL_OPERATOR_COMMAND_SCOPE');
  assert.deepEqual(f.calls, []);
  await f.open();
  f.send({ id: 'console', action: 'executeSourceForward', input: { kind: 'console' } });
  const consoleRequest = await f.event('handoff', 'console');
  assert.deepEqual(consoleRequest.operation, { stage: 'start-console-session', parameters: { environmentId, operatorArn } });
  const consoleReply = { action: 'resolveHandoff', handoffId: consoleRequest.handoffId, result: { confirmed: true, environmentId, sessionId } };
  f.send(consoleReply);
  assert.deepEqual((await f.event('result', 'console')).result, consoleReply.result);
  f.send(consoleReply);
  await f.wait(row => row.event === 'rejected' && row.code === 'T42_TRIAL_OPERATOR_HANDOFF_RESPONSE_SCOPE');
  f.send({ id: 'bootstrap', action: 'executeSourceForward', input: { kind: 'bootstrap' } });
  const bootstrapHandoff = await f.event('handoff', 'bootstrap');
  assert.deepEqual(bootstrapHandoff.operation.credentialRequest, bootstrapRequest.credentialRequest);
  assert.equal(bootstrapHandoff.operation.sqlSha256, digest);
  assert.equal('sql' in bootstrapHandoff.operation, false);
  f.send({ action: 'resolveHandoff', handoffId: bootstrapHandoff.handoffId, result: bootstrapReply });
  assert.deepEqual((await f.event('result', 'bootstrap')).result, bootstrapReply);
  for (const action of ['collectNeverStartedWithdrawal', 'collectNoSourceRdsAvailability', 'renderRetirement', 'collectFeeStop']) {
    f.send({ id: action, action, ...(action === 'collectNoSourceRdsAvailability' && { input: { phase: 'before-disarm' } }) });
    await f.event('result', action);
  }
  f.send({ id: 'prepare-again', action: 'prepare' });
  assert.equal((await f.event('error', 'prepare-again')).code, 'T42_TRIAL_OPERATOR_PREPARE_ONCE');
  f.send({ id: 'finish', action: 'finish' });
  await f.operator;
  assert.deepEqual(f.calls, ['prepare', 'open', 'console', 'bootstrap', 'never-started', 'before-disarm', 'retirement', 'fee-stop']);
  assert.doesNotMatch(JSON.stringify(f.events), /fixture (?:private|secret)|fixture-secret/);
});

test('a misplaced or secret-bearing bootstrap reply fails the pending call and is never echoed', async () => {
  const f = fixture();
  await f.open();
  f.send({ id: 'private', action: 'executeSourceForward', input: { kind: 'bootstrap', secret: 'secret-fixture' } });
  await f.wait(row => row.event === 'rejected' && row.code === 'T42_TRIAL_OPERATOR_INPUT');
  f.send({ id: 'wrong-id', action: 'executeSourceForward', input: { kind: 'bootstrap' } });
  await f.event('handoff', 'wrong-id');
  f.send({ action: 'resolveHandoff', handoffId: 'unrelated', result: bootstrapReply });
  assert.equal((await f.event('error', 'wrong-id')).code, 'T42_TRIAL_OPERATOR_HANDOFF_RESPONSE_SCOPE');
  f.send({ id: 'extra', action: 'executeSourceForward', input: { kind: 'bootstrap' } });
  const current = await f.event('handoff', 'extra');
  f.send({ action: 'resolveHandoff', handoffId: current.handoffId, result: { ...bootstrapReply, secretString: 'secret-fixture' } });
  assert.equal((await f.event('error', 'extra')).code, 'T42_TRIAL_OPERATOR_BOOTSTRAP_RESPONSE');
  f.input.end();
  await f.operator;
  assert.doesNotMatch(JSON.stringify(f.events), /secret-fixture/);
});

test('expiry and input EOF fail pending operator work', async () => {
  const expired = fixture({ timeoutMs: 60 });
  await expired.open();
  expired.send({ id: 'expired', action: 'executeSourceForward', input: { kind: 'console' } });
  assert.equal((await expired.event('error', 'expired')).code, 'T42_TRIAL_OPERATOR_HANDOFF_TIMEOUT');
  expired.input.end();
  await expired.operator;

  const interrupted = fixture();
  await interrupted.open();
  interrupted.send({ id: 'interrupted', action: 'executeSourceForward', input: { kind: 'bootstrap' } });
  await interrupted.event('handoff', 'interrupted');
  interrupted.input.end();
  await interrupted.operator;
  assert.equal(interrupted.events.find(row => row.event === 'error' && row.id === 'interrupted').code, 'T42_TRIAL_OPERATOR_INPUT_CLOSED');
});
