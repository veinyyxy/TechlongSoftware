import assert from 'node:assert/strict';
import test from 'node:test';
import { runT42HostedRuntimeGitHubReads } from '../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-github-reads.mjs';
import { loadT42HostedRuntimeApproval, t42HostedRuntimeWindow } from '../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight-run.mjs';

test('the approved readback opens only inside the absolute Winnipeg slot and closes before a request would overrun', async () => {
  const scope = await loadT42HostedRuntimeApproval();
  const start = Date.parse(scope.window.startUtc);
  const end = Date.parse(scope.window.endUtc);
  assert.equal(t42HostedRuntimeWindow(start - 1), 'BEFORE_APPROVED_WINDOW');
  assert.equal(t42HostedRuntimeWindow(start), 'APPROVED_WINDOW_OPEN');
  assert.equal(t42HostedRuntimeWindow(end - 22_000), 'APPROVED_WINDOW_CLOSED_OR_INSUFFICIENT');
  assert.equal(t42HostedRuntimeWindow(end), 'APPROVED_WINDOW_CLOSED_OR_INSUFFICIENT');
});

const repo = { id: 1323312747, owner: { id: 14145707 }, full_name: 'veinyyxy/TechlongSoftware', default_branch: 'main',
  visibility: 'public', private: false, archived: false, disabled: false };
const refs = { ref: 'refs/heads/main', object: { type: 'commit', sha: 'a'.repeat(40) } };
const environment = { id: 24613410405, name: 'techlong-sandbox-deploy', protection_rules: [
  { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { id: 14145707 } }] },
] };

test('the GitHub lane reads each approved pointer once, and 404 is an absence observation only with confirmed environment access', async () => {
  const scope = await loadT42HostedRuntimeApproval();
  const replies = [{ status: 200, body: repo }, { status: 200, body: refs }, { status: 200, body: environment }, { status: 404 }];
  const paths = [];
  const notes = [];
  const result = await runT42HostedRuntimeGitHubReads({ approvedScope: scope,
    send: async row => { paths.push(row.path); return replies.shift(); }, canSend: () => true, note: async row => notes.push(row) });
  assert.equal(result.attempts, 4);
  assert.equal(result.responses, 4);
  assert.equal(result.entries[2].projection.expectedReviewerPresent, true);
  assert.equal(result.entries[3].state, 'OBSERVED_CANDIDATE_NOT_FOUND');
  assert.deepEqual(paths, scope.github.map(row => row.path));
  assert.equal(notes.filter(row => row.state === 'REQUEST_STARTED').length, 4);

  const partial = [{ status: 200, body: repo }, { status: 500 }, { status: 403 }, { status: 404 }];
  const result2 = await runT42HostedRuntimeGitHubReads({ approvedScope: scope,
    send: async () => partial.shift(), canSend: () => true, note: async () => {} });
  assert.equal(result2.attempts, 4);
  assert.equal(result2.entries[3].state, 'UNCONFIRMED');
});

test('changed selectors fail before transport, and a repository mismatch holds all dependent reads', async () => {
  const scope = await loadT42HostedRuntimeApproval();
  let attempts = 0;
  const send = async () => { attempts++; return { status: 200, body: { ...repo, id: 1 } }; };
  const common = { send, canSend: () => true, note: async () => {} };
  const changed = { ...scope, github: scope.github.map((row, i) => i === 0 ? { ...row, path: '/repos/another/repo' } : row) };
  await assert.rejects(runT42HostedRuntimeGitHubReads({ ...common, approvedScope: changed }), /GITHUB_APPROVED_PATHS/);
  assert.equal(attempts, 0);
  const result = await runT42HostedRuntimeGitHubReads({ ...common, approvedScope: scope });
  assert.equal(attempts, 1);
  assert.deepEqual(result.entries.slice(1).map(row => row.code), Array(3).fill('REPOSITORY_UNCONFIRMED'));
});
