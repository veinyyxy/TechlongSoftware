import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createFirstOpenChildDispatchStore } from '../lib/deployments/execution/ecs-first-open-dispatch-store.ts';
import { canonicalJson, sha256Hex } from '../lib/deployments/execution/hash.ts';
import { firstOpenTestEnvironment } from './fixtures/first-open-environment.mjs';

const executionId = 'exec_' + 'a'.repeat(32);
const environment = {
  ...firstOpenTestEnvironment('123456789012', 'eu-west-1', 'digest-fixture', 'example.invalid'),
  // Exercise text encoding separately from the production environment allowlist.
  probe: { quoted: '安省·开通 "A" \\ 路径\n第 2 行', nested: [{ x: '有 空格', y: 'é🙂' }, 2] },
};
const host = {
  taskArn: environment.webClusterArn.replace(':cluster/', ':task/') + '/' + '1'.repeat(32),
  taskDefinitionArn: `arn:aws:ecs:${environment.region}:${environment.account}:task-definition/${environment.webTaskFamily}:7`,
};
const selection = {
  jobId: 'job_' + 'b'.repeat(24), instanceId: 'app_' + 'c'.repeat(24), workspaceId: 'wsp_' + 'd'.repeat(24),
  releaseId: 'release_' + 'e'.repeat(32), reviewSha256: 'f'.repeat(64), hostname: 'order.' + environment.tenantDomain,
};

function postgresDigest(sql, parameter) {
  // PostgreSQL resolves the parameter type from its first use. A jsonb first
  // cast would change the bytes of a later text cast.
  assert.match(sql.match(/\$11(?:\s*::\s*[a-z]+)?/i)?.[0] ?? '', /^\$11::text$/);
  assert.match(sql, /convert_to\(\$11::text, 'UTF8'\)/);
  assert.match(sql, /\(\$11::text\)::jsonb/);
  return createHash('sha256').update(Buffer.from(parameter, 'utf8')).digest('hex');
}

function reverseObjectKeys(value) {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseObjectKeys(item)]));
}

async function reserve(input, statement = sql => sql) {
  const expected = await sha256Hex(environment);
  const parameters = [];
  let writes = 0;
  const db = { prepare(sql) {
    return { bind(...args) {
      return { async first() {
        assert.equal(args.length, 11);
        const text = args[10];
        parameters.push(text);
        if (postgresDigest(statement(sql), text) !== expected || canonicalJson(JSON.parse(text)) !== canonicalJson(environment)) return null;
        writes++;
        return { execution_id: executionId };
      } };
    } };
  } };
  const approved = await createFirstOpenChildDispatchStore(db, input, { lifecycle: true }).begin(executionId, host, selection);
  return { approved, text: parameters[0], writes };
}

test('R04 dispatch hashes the canonical UTF-8 parameter before the JSONB coercion', async () => {
  const reversed = reverseObjectKeys(environment);
  assert.notEqual(JSON.stringify(reversed), JSON.stringify(environment));
  assert.deepEqual(await reserve(environment), { approved: true, text: canonicalJson(environment), writes: 1 });
  assert.deepEqual(await reserve(reversed), { approved: true, text: canonicalJson(environment), writes: 1 });
  await assert.rejects(reserve(environment, sql => sql.replaceAll('($11::text)::jsonb', '$11::jsonb')),
    /\$11::jsonb/);
});

test('R05 a replaced nested environment is denied before dispatch writes', async () => {
  const replaced = structuredClone(environment);
  replaced.probe.nested[0].x = '有  空格';
  assert.deepEqual(await reserve(replaced), { approved: false, text: canonicalJson(replaced), writes: 0 });
});
