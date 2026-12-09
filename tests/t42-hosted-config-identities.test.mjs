import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createT42HostedConfigIdentities } from '../outputs/t42-sandbox-release-rehearsal-20261127/t42-hosted-config-identities.mjs';

const manifest = JSON.parse(await readFile(new URL('../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff.pending.json', import.meta.url), 'utf8'));
const sourceProof = {
  repositoryId: 1323312747, headSha: '3a0c178a20800d22bb06e1ba751c66e744eff323', ciRunId: 46093466370,
  runAttempt: 1, conclusion: 'success',
};
const repository = '/repos/veinyyxy/TechlongSoftware';
const existing = '/environments/techlong-sandbox-deploy';
const environmentPath = '/environments/techlong-sandbox-ecr-read';
const branchPath = `${environmentPath}/deployment-branch-policies`;
const environmentId = 99001;
const branchPolicyId = 99002;
const roleId = index => 'AROA' + String(index + 1).repeat(17);
const github = (method, path, body) => ({ method, path: repository + path, ...(body && { body }) });

function missing(name = 'NoSuchEntityException', status = 404) {
  return Object.assign(Error('raw-iam-message-fixture'), { name, $metadata: { httpStatusCode: status } });
}

function observedRole(index) {
  const scope = manifest.authority.roles[index];
  return { RoleName: scope.name, Arn: scope.arn, RoleId: roleId(index), Path: '/',
    MaxSessionDuration: 3600, AssumeRolePolicyDocument: encodeURIComponent(JSON.stringify(scope.lockedTrust)) };
}

function observedEnvironment() {
  return { id: environmentId, name: 'techlong-sandbox-ecr-read', can_admins_bypass: false,
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [
      { type: 'branch_policy' },
      { type: 'required_reviewers', prevent_self_review: false, reviewers: [{ type: 'User', reviewer: { id: 14145707 } }] },
    ],
  };
}

function fixture({ awsOverride, githubOverride, source = sourceProof } = {}) {
  const awsCalls = [], githubCalls = [], created = new Set();
  let madeEnvironment = false;
  const controller = createT42HostedConfigIdentities({
    sourceProof: source,
    async sendAWS(service, operation, input) {
      assert.equal(service, 'iam');
      const index = manifest.authority.roles.findIndex(role => input.RoleName === role.name);
      assert.ok(index >= 0);
      awsCalls.push({ operation, input });
      const result = await awsOverride?.(operation, input, index, created.has(index));
      if (result !== undefined) return result;
      const role = observedRole(index);
      switch (operation) {
        case 'GetRole':
          if (!created.has(index)) throw missing();
          return { Role: role };
        case 'CreateRole':
          assert.equal(created.has(index), false);
          created.add(index);
          return { Role: role };
        case 'ListRolePolicies':
          return { IsTruncated: false, PolicyNames: [] };
        case 'ListAttachedRolePolicies':
          return { IsTruncated: false, AttachedPolicies: [] };
        default:
          return assert.fail('unexpected AWS call');
      }
    },
    async sendGitHub(request) {
      githubCalls.push(request);
      const result = await githubOverride?.(request, madeEnvironment);
      if (result !== undefined) return result;
      const { method, path } = request;
      if (method === 'GET' && path === repository + existing) return { status: 200, body: { name: 'techlong-sandbox-deploy', id: 24613410405 } };
      if (method === 'GET' && path === repository + environmentPath) return madeEnvironment
        ? { status: 200, body: observedEnvironment() } : { status: 404, body: { message: 'Not Found' } };
      if (method === 'PUT' && path === repository + environmentPath) {
        madeEnvironment = true;
        return { status: 200, body: observedEnvironment() };
      }
      const branch = { id: branchPolicyId, name: 'main', type: 'branch' };
      if (method === 'POST' && path === repository + branchPath) return { status: 201, body: branch };
      if (method === 'GET' && path === repository + branchPath + '?per_page=1')
        return { status: 200, body: { total_count: 1, branch_policies: [branch] } };
      return assert.fail('unexpected GitHub call');
    },
  });
  return { controller, awsCalls, githubCalls };
}

test('only configures the two vacancy-proved locked IAM roles and protected main-only reader environment', async () => {
  const { controller, awsCalls, githubCalls } = fixture();
  await assert.rejects(controller.apply(), /APPLY_REQUIRES_VACANCY/);
  assert.equal((await controller.preflight()).phase, 'VACANCY_VERIFIED');
  assert.equal(awsCalls.length, 2);
  assert.deepEqual(githubCalls, [github('GET', existing), github('GET', environmentPath)]);
  const result = await controller.apply();
  assert.equal(result.phase, 'VERIFIED');
  assert.deepEqual(result.calls, { iam: 10, github: 6 });
  assert.deepEqual(result.roles.reader, {
    name: manifest.authority.roles[0].name, arn: manifest.authority.roles[0].arn, roleId: roleId(0), state: 'LOCKED_VERIFIED',
  });
  assert.equal(result.roles.custody.roleId, roleId(1));
  assert.deepEqual(result.readerEnvironment, { name: 'techlong-sandbox-ecr-read', state: 'PROTECTED_VERIFIED', environmentId, branchPolicyId });
  assert.deepEqual(awsCalls.map(x => x.operation), [
    'GetRole', 'GetRole',
    'CreateRole', 'GetRole', 'ListRolePolicies', 'ListAttachedRolePolicies',
    'CreateRole', 'GetRole', 'ListRolePolicies', 'ListAttachedRolePolicies',
  ]);
  for (const [index, { input }] of awsCalls.filter(call => call.operation === 'CreateRole').entries()) {
    const { AssumeRolePolicyDocument, ...request } = input;
    const role = manifest.authority.roles[index];
    assert.deepEqual(JSON.parse(AssumeRolePolicyDocument), role.lockedTrust);
    assert.deepEqual(request, { RoleName: role.name, Path: '/', MaxSessionDuration: 3600 });
  }
  for (const policy of awsCalls.filter(call => call.operation.startsWith('List'))) assert.equal(policy.input.MaxItems, 1);
  assert.deepEqual(githubCalls, [
    github('GET', existing), github('GET', environmentPath),
    github('PUT', environmentPath, manifest.authority.readerEnvironment.create),
    github('POST', branchPath, manifest.authority.readerEnvironment.branchPolicy),
    github('GET', environmentPath), github('GET', branchPath + '?per_page=1'),
  ]);
  await assert.rejects(controller.apply(), /APPLY_REQUIRES_VACANCY/);
  await assert.rejects(controller.preflight(), /PREFLIGHT_ONCE/);
  assert.deepEqual(controller.evidence(), result);
});

test('unknown source, occupied names, permission errors, and unconfirmed old environment cannot reach writes', async () => {
  assert.throws(() => fixture({ source: { ...sourceProof, ciRunId: 1 } }), /SOURCE/);
  const cases = [
    [{ awsOverride: (_, __, index) => index === 0 ? { Role: observedRole(0) } : undefined }, /ROLE_OCCUPIED/],
    [{ awsOverride: () => { throw missing('AccessDeniedException', 403); } }, /ROLE_VACANCY_UNCONFIRMED/],
    [{ githubOverride: ({ path }) => path.endsWith(existing) ? { status: 404 } : undefined }, /ENVIRONMENT_ACCESS_UNCONFIRMED/],
    [{ githubOverride: ({ path }) => path.endsWith(environmentPath) ? { status: 403 } : undefined }, /ENVIRONMENT_VACANCY_UNCONFIRMED/],
    [{ githubOverride: ({ path }) => path.endsWith(environmentPath) ? { status: 200 } : undefined }, /ENVIRONMENT_OCCUPIED/],
  ];
  for (const [overrides, expected] of cases) {
    const { controller, awsCalls, githubCalls } = fixture(overrides);
    await assert.rejects(controller.preflight(), expected);
    assert.equal(controller.evidence().phase, 'STOPPED');
    await assert.rejects(controller.apply(), /APPLY_REQUIRES_VACANCY/);
    assert.ok(awsCalls.every(call => call.operation === 'GetRole'));
    assert.ok(githubCalls.every(call => call.method === 'GET'));
  }
});

test('partial role creation preserves the last proven Id and does not repeat, change environment, or delete', async () => {
  const { controller, awsCalls, githubCalls } = fixture({
    awsOverride: (operation, _, index) => {
      if (operation === 'CreateRole' && index === 1) throw Error('private-response-fixture');
    },
  });
  await controller.preflight();
  await assert.rejects(controller.apply(), { message: 'T42_HOSTED_CONFIG_IDENTITIES_REQUEST_UNCONFIRMED' });
  const evidence = controller.evidence();
  assert.equal(evidence.phase, 'STOPPED');
  assert.equal(evidence.step, 'CUSTODY_CREATE');
  assert.equal(evidence.roles.reader.roleId, roleId(0));
  assert.equal(evidence.roles.reader.state, 'LOCKED_VERIFIED');
  assert.equal(evidence.roles.custody.state, 'CREATE_UNCONFIRMED');
  assert.equal(evidence.roles.custody.roleId, undefined);
  assert.ok(githubCalls.every(call => call.method === 'GET'));
  assert.equal(awsCalls.filter(call => call.operation === 'CreateRole').length, 2);
  assert.ok(!JSON.stringify(evidence).includes('private-response-fixture'));
  const duplicate = fixture({
    awsOverride: (operation, _, index) => operation === 'CreateRole' && index === 1
      ? { Role: { ...observedRole(1), RoleId: roleId(0) } } : undefined,
  });
  await duplicate.controller.preflight();
  await assert.rejects(duplicate.controller.apply(), /ROLE_CREATE_UNCONFIRMED/);
  assert.equal(duplicate.controller.evidence().roles.custody.roleId, undefined);
});

test('wrong actual trust, identity, or role permissions preserves the creation ID and stops dependent work', async () => {
  for (const [operation, invalid, expected] of [
    ['GetRole', { Role: { ...observedRole(0), RoleId: roleId(1) } }, /ROLE_LOCK_UNCONFIRMED/],
    ['GetRole', { Role: { ...observedRole(0), AssumeRolePolicyDocument: '{"Version":"2012-10-17","Statement":[{"Effect":"Allow"}]}' } }, /ROLE_LOCK_UNCONFIRMED/],
    ['ListRolePolicies', { IsTruncated: false, PolicyNames: ['unexpected'] }, /INLINE_POLICIES_UNCONFIRMED/],
    ['ListAttachedRolePolicies', { IsTruncated: true, AttachedPolicies: [] }, /ATTACHED_POLICIES_UNCONFIRMED/],
  ]) {
    const { controller, awsCalls, githubCalls } = fixture({
      awsOverride: (attempt, _, index, created) => attempt === operation && index === 0 && created ? invalid : undefined,
    });
    await controller.preflight();
    await assert.rejects(controller.apply(), expected);
    assert.equal(controller.evidence().roles.reader.roleId, roleId(0));
    assert.equal(controller.evidence().roles.reader.state, 'CREATE_ACKNOWLEDGED');
    assert.equal(controller.evidence().roles.custody.state, 'VACANT');
    assert.equal(awsCalls.filter(call => call.operation === 'CreateRole').length, 1);
    assert.ok(githubCalls.every(call => call.method === 'GET'));
  }
});

test('ambiguous branch write, administrator bypass or extra branch retains known environment IDs and stops', async () => {
  for (const [override, expected, branchAcknowledged] of [
    [(method, path) => {
      if (method === 'POST' && path.endsWith(branchPath)) throw Error('raw-github-message');
    }, /REQUEST_UNCONFIRMED/, false],
    [(method, path, created) => created && method === 'GET' && path.endsWith(environmentPath)
      ? { status: 200, body: { ...observedEnvironment(), can_admins_bypass: true } } : undefined, /ENVIRONMENT_PROTECTION_UNCONFIRMED/, true],
    [(method, path) => method === 'GET' && path.endsWith('?per_page=1')
      ? { status: 200, body: { total_count: 2, branch_policies: [{ id: branchPolicyId, name: 'main', type: 'branch' }] } }
      : undefined, /BRANCH_PROTECTION_UNCONFIRMED/, true],
  ]) {
    const { controller, githubCalls } = fixture({ githubOverride: ({ method, path }, created) => override(method, path, created) });
    await controller.preflight();
    await assert.rejects(controller.apply(), expected);
    const evidence = controller.evidence();
    assert.equal(evidence.phase, 'STOPPED');
    assert.equal(evidence.readerEnvironment.environmentId, environmentId);
    assert.equal(evidence.readerEnvironment.branchPolicyId, branchAcknowledged ? branchPolicyId : undefined);
    assert.equal(githubCalls.filter(call => call.method === 'PUT').length, 1);
    assert.equal(githubCalls.filter(call => call.method === 'POST').length, 1);
    assert.ok(!githubCalls.some(call => call.method === 'DELETE'));
  }
});
