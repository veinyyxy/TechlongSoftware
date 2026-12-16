import assert from 'node:assert/strict';
import { SELECT_FIRST_ONBOARDING } from '../../lib/deployments/first-onboarding.ts';
import { runFirstOpenWebChildCommand } from '../../ops/platform-hosting-v1/first-open-child.ts';
import { readFirstOpenEnvironment } from '../../ops/platform-hosting-v1/first-open-environment.ts';

const { approval, snapshot, saved, release, now, maxWriteBefore } = JSON.parse(process.env.FIRST_OPEN_INSTALLED_CHILD_TEST_INPUT);
const environment = readFirstOpenEnvironment(process.env);
const queried = [];

try {
  await runFirstOpenWebChildCommand(process.argv.slice(2), {
    now: () => now,
    verifyImage: async () => {},
    async run(id, { createAdmission, signal }, child) {
      assert.equal(id, approval.executionId);
      assert.equal(child.pid, process.pid);
      await child.announceReady();
      assert.equal(typeof createAdmission, 'function');
      const admitted = await createAdmission({ approval, environment, identity: { roleArn: environment.webRoleArn },
        maxWriteBefore, child, signal, repositorySql: { query: () => assert.fail('read-only child test') },
        readDb: { prepare(sql) {
          return { bind(id) { return { async first() {
            if (sql.includes('opened.approved_scope AS "approvedScope"')) {
              assert.equal(id, approval.executionId);
              queried.push('approval-snapshot');
              return snapshot;
            }
            if (sql === SELECT_FIRST_ONBOARDING) {
              assert.equal(id, approval.jobId);
              queried.push('held-order');
              return saved;
            }
            assert.match(sql, /FROM deployment_release\.releases WHERE id = \$1 AND status = 'ecr_verified'/);
            assert.equal(id, approval.releaseId);
            queried.push('pinned-release');
            return { document: release };
          } }; } };
        } },
      });
      assert.equal(admitted.settings.dnsTarget, 'dualstack.' + environment.ingress.dnsName);
      assert.equal(typeof admitted.prepareClaimed, 'function');
      return { completion: null };
    },
  });
  console.log(JSON.stringify({ outcome: 'admission_selected', region: environment.region, pid: process.pid, queried }));
} catch (error) {
  console.log(JSON.stringify({ outcome: error.message, queried }));
  process.exitCode = 1;
}
