import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  prepareT42HostedWorkflowPush, projectT42HostedWorkflowPushAck, renderT42HostedWorkflowPrePushHook,
  t42HostedWorkflowPushCoordinates, verifyT42HostedWorkflowPrePush,
} from '../outputs/t42-sandbox-release-rehearsal-20261127/hosted-workflow-push-transport.mjs';

const { remote, expectedOld, requestedNew, targetRef } = t42HostedWorkflowPushCoordinates;
const approvalSha256 = 'a'.repeat(64);
const binding = { expectedOld, requestedNew, targetRef };
const input = `${requestedNew} ${requestedNew} ${targetRef} ${expectedOld}\n`;
const workspace = fileURLToPath(new URL('..', import.meta.url));
const gitDir = resolve(workspace, 'outputs/t42-sandbox-release-rehearsal-20261127/hosted-workflow-source/candidate.git');

test('the pre-push gate accepts one exact advertised old and new ref before the hard close', () => {
  const context = { remoteName: remote, remoteUrl: remote, input, startedAtMs: 10_000, expiresAtMs: 15_000, now: 11_000 };
  assert.deepEqual(verifyT42HostedWorkflowPrePush(context), { ...binding, observedAtMs: 11_000 });
  for (const invalid of [
    { remoteName: 'origin' }, { remoteUrl: remote.replace('.com', '.example') },
    { input: '' }, { input: input.replace(expectedOld, '0'.repeat(40)) },
    { input: input.replace(targetRef, 'refs/heads/another') }, { input: input.replace(requestedNew, 'HEAD') },
    { input: input.repeat(2) }, { input: input.replace(expectedOld, requestedNew) },
  ]) assert.throws(() => verifyT42HostedWorkflowPrePush({ ...context, ...invalid }), /HOOK_(?:REMOTE|REF_BINDING)/);
  for (const invalid of [{ now: 9999 }, { now: 15_000 }, { now: NaN }]) {
    assert.throws(() => verifyT42HostedWorkflowPrePush({ ...context, ...invalid }), /HOOK_WINDOW/);
  }
});

test('only ordinary fast-forward porcelain is projected as acknowledgement', () => {
  const observed = `To ${remote}\n \t${requestedNew}:${targetRef}\t${expectedOld.slice(0, 8)}..${requestedNew.slice(0, 8)}\nDone\n`;
  assert.deepEqual(projectT42HostedWorkflowPushAck(observed), binding);
  for (const invalid of [observed.replace(' \t', '+\t'), observed.replace(' \t', '=\t'),
    observed.replace(expectedOld.slice(0, 8), '0'.repeat(8)), observed.replace(targetRef, 'refs/heads/another'),
    observed.replace('Done\n', 'extra\nDone\n'), '', 'unconfirmed transport output']) {
    assert.throws(() => projectT42HostedWorkflowPushAck(invalid), /ACK_UNCONFIRMED_NO_RETRY/);
  }
});

test('native Git hook launches the fixed validator after stripping child credential config, without pushing', t => {
  const directory = mkdtempSync(join(tmpdir(), 't42-hosted-push-hook-test-'));
  const receipt = join(directory, 'result.json');
  const stdin = join(directory, 'advertised-ref.fixture');
  const hook = join(directory, 'pre-push');
  t.after(() => {
    for (const file of [stdin, hook, receipt]) rmSync(file, { force: true });
    rmdirSync(directory);
  });
  writeFileSync(stdin, input, { flag: 'wx' });
  writeFileSync(hook, renderT42HostedWorkflowPrePushHook(), { flag: 'wx', mode: 0o700 });
  const now = Date.now();
  const basic = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(key)));
  const environment = { ...basic, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: 'Authorization: synthetic-fixture-only', TECHLONG_T42_PUSH_STARTED_MS: String(now),
    TECHLONG_T42_PUSH_EXPIRES_MS: String(now + 60_000), TECHLONG_T42_PUSH_HOOK_RECEIPT: receipt, TECHLONG_T42_PUSH_APPROVAL: approvalSha256,
  };
  const command = ['--no-replace-objects', '--no-lazy-fetch', `--git-dir=${gitDir}`, '-c', `core.hooksPath=${directory.replaceAll('\\', '/')}`,
    'hook', 'run', `--to-stdin=${stdin}`, 'pre-push', '--', remote, remote];
  execFileSync('git', command, { env: environment, cwd: workspace, timeout: 10_000, windowsHide: true, stdio: 'pipe' });
  const evidence = JSON.parse(readFileSync(receipt));
  assert.deepEqual({ ...evidence, observedAtMs: undefined }, { approvalSha256, ...binding, observedAtMs: undefined });
  assert.ok(evidence.observedAtMs >= now);
  assert.throws(() => execFileSync('git', command, { env: environment, cwd: workspace, timeout: 10_000, windowsHide: true, stdio: 'pipe' }),
    error => error.status === 1 && error.stderr.toString().includes('PRE_PUSH_REFUSED'));
});

test('sealed local source prepares but the expired batch refuses before invoking credential or provider code',
  { skip: process.platform !== 'win32' }, async () => {
    const scope = { approvalSha256, ...binding, startsAtMs: Date.parse('2026-11-28T01:15:00.000Z'),
      latestStartMs: Date.parse('2026-11-28T01:20:00.000Z'), expiresAtMs: Date.parse('2026-11-28T01:40:00.000Z') };
    const transport = await prepareT42HostedWorkflowPush({ scope, workspace, gitDir });
    const record = () => assert.fail('invalid batch must not reach intent');
    await assert.rejects(transport.pushOnce({ record, batchStartedAtMs: scope.latestStartMs + 6000 }), /WINDOW_OR_ALREADY_USED/);
    transport.close();
    await assert.rejects(transport.pushOnce({ record, batchStartedAtMs: scope.startsAtMs }), /WINDOW_OR_ALREADY_USED/);
  });
