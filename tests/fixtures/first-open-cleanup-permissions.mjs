import assert from 'node:assert/strict';
import { observeFirstOpenCleanupPermissions } from '../../ops/platform-hosting-v1/first-open-cleanup-permissions.ts';

export function firstOpenCleanupPermissionsFixture({ stacks = new Map(), deny, calls = [] } = {}) {
  return input => observeFirstOpenCleanupPermissions(input, async (service, action, request, signal) => {
    signal.throwIfAborted();
    calls.push({ service, action, request });
    if (service === 'cloudformation' && action === 'describe-stacks') {
      const { StackName } = request;
      const stack = stacks.get(StackName);
      if (stack) return { Stacks: [stack] };
      throw Object.assign(Error(`Stack with id ${StackName} does not exist`), { name: 'ValidationError' });
    }
    assert.equal(service, 'iam');
    assert.equal(action, 'simulate-principal-policy');
    assert.equal(request.PolicySourceArn, input.environment.cleanupCallerArn);
    assert.equal(request.ResourceArns.length, 1);
    assert.deepEqual(request.ActionNames, ['cloudformation:DescribeStacks', 'cloudformation:DeleteStack']);
    const [arn] = request.ResourceArns;
    return { EvaluationResults: request.ActionNames.map(name => ({ EvalActionName: name, EvalResourceName: arn,
      EvalDecision: name === 'cloudformation:DeleteStack' && deny?.(arn) ? 'implicitDeny' : 'allowed' })) };
  });
}
