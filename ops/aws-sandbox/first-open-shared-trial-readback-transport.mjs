import { isDeepStrictEqual } from 'node:util';

const vpcId = 'vpc-011dab69fff93972b';
const sourceName = 'techlong-t42-rds-verify';
const rdsName = 'techlong-sandbox-control-pg16';
const albName = 'techlong-sandbox-shared-v1';
const albId = /^arn:aws:elasticloadbalancing:ca-central-1:402010193138:loadbalancer\/(app\/techlong-sandbox-shared-v1\/[a-f0-9]{16})$/;
const group = /^sg-[a-f0-9]{8,17}$/;
const eni = /^eni-[a-f0-9]{8,17}$/;
const filter = (Name, value) => ({ Name, Values: [value] });
const sourceByName = { Filters: [filter('vpc-id', vpcId), filter('group-name', sourceName)] };
const rds = { DBInstanceIdentifier: rdsName };

function need(condition, code) {
  if (!condition) throw Error('T42_TRIAL_READBACK_' + code);
}

/** The dispatcher is private to the same-window controller. Each selector has its original independent budget. */
export function createFirstOpenTrialWithdrawalReader({ parent, window, now, status, dispatch } = {}) {
  const reviewed = parent?.otherWindowReads;
  need(Array.isArray(reviewed) && reviewed.length === 12 && parent.counts?.standardWindowCliReads === 129 &&
    isDeepStrictEqual(reviewed.map(row => row.max), [1, 1, 1, 17, 1, 11, 1, 2, 4, 3, 6, 4]), 'PARENT_SCOPE');
  const [cellDescribe, cellGet, cellList, imports] = reviewed;
  const cell = parent.stackBaseline.cell;
  need([cellDescribe, cellGet, cellList].every(row => row.scope === cell) && Array.isArray(imports.scope) &&
    imports.scope.length === 17 && new Set(imports.scope).size === 17, 'CELL_SCOPE');
  const attempts = new Map();
  const stopped = new Set();
  const allowedExports = new Set(imports.scope);

  return function readWithdrawal(key, parameters, context = {}) {
    const time = now();
    need(time >= window.opensAt && time < window.closesAt && status('forward') === 'CONFIRMED', 'WINDOW_OR_FORWARD');
    let service, action, expected, cap, cutoff = window.submitBy, slot = key;
    const actualAlb = context.bindings?.FirstOpenSharedAlb?.physicalId;
    const actualRdsGroup = context.bindings?.FirstOpenPostgresSecurityGroup?.physicalId;
    const retirementProof = ['rdsFinal', 'albFinal', 'albEniFinal'].includes(key);
    if (retirementProof) {
      need(status('retire') === 'CONFIRMED', 'RETIREMENT_NOT_CONFIRMED');
      cutoff = window.closesAt;
    }
    switch (key) {
      case 'cellStack': case 'cellOriginal': case 'cellChanges': case 'exportImports': {
        need(time >= window.freezeAt, 'CELL_BEFORE_FREEZE');
        service = 'cloudformation';
        cap = 1;
        if (key === 'cellStack') [action, expected] = ['describe-stacks', { StackName: cell }];
        if (key === 'cellOriginal') [action, expected] = ['get-template', { StackName: cell, TemplateStage: 'Original' }];
        if (key === 'cellChanges') [action, expected] = ['list-change-sets', { StackName: cell }];
        if (key === 'exportImports') {
          const name = parameters?.ExportName;
          need(allowedExports.has(name), 'EXPORT_SCOPE');
          [action, expected] = ['list-imports', { ExportName: name }];
          slot = key + ':' + name;
        }
        break;
      }
      case 'rdsForward': case 'rdsBeforeDisarm': case 'rdsAfterDisarm': case 'rdsFinal': {
        need(context.bindings?.FirstOpenPostgresDatabase?.physicalId === rdsName, 'RDS_BINDING');
        if (key === 'rdsBeforeDisarm') need(status('disarm') === 'UNPLANNED' || status('disarm') === 'PLANNED', 'DISARM_STARTED');
        if (key === 'rdsAfterDisarm') need(status('disarm') === 'CONFIRMED', 'DISARM_NOT_CONFIRMED');
        if (key === 'rdsBeforeDisarm' || key === 'rdsAfterDisarm') need(time >= window.freezeAt, 'RDS_BEFORE_FREEZE');
        [service, action, expected] = ['rds', 'describe-db-instances', rds];
        cap = { rdsForward: 4, rdsBeforeDisarm: 3, rdsAfterDisarm: 3, rdsFinal: 1 }[key];
        break;
      }
      case 'albForward': case 'albFinal': {
        need(albId.test(actualAlb ?? ''), 'ALB_BINDING');
        [service, action, cap] = ['elbv2', 'describe-load-balancers', 1];
        expected = key === 'albForward' ? { Names: [albName] } : { LoadBalancerArns: [actualAlb] };
        break;
      }
      case 'albEniForward': case 'albEniFinal': {
        const match = albId.exec(actualAlb ?? '');
        need(match, 'ALB_BINDING');
        [service, action, cap] = ['ec2', 'describe-network-interfaces', key === 'albEniForward' ? 1 : 3];
        expected = { Filters: [filter('vpc-id', vpcId), filter('description', 'ELB ' + match[1])], MaxResults: 100 };
        break;
      }
      case 'sourceGroup': {
        [service, action] = ['ec2', 'describe-security-groups'];
        if (context.point === 'before-source-creation') {
          [expected, cap, slot] = [sourceByName, 1, 'sourceGroup:name'];
        } else {
          need(group.test(context.sourceGroupId ?? ''), 'SOURCE_GROUP_BINDING');
          [expected, cap, slot] = [{ GroupIds: [context.sourceGroupId] }, 2, 'sourceGroup:id'];
        }
        break;
      }
      case 'targetIngress': {
        need(group.test(actualRdsGroup ?? ''), 'TARGET_GROUP_BINDING');
        [service, action, cap, expected] = ['ec2', 'describe-security-group-rules', 3,
          { Filters: [filter('group-id', actualRdsGroup)] }];
        break;
      }
      case 'sourceRules': {
        need(group.test(context.sourceGroupId ?? '') && time < window.freezeAt, 'SOURCE_GROUP_BINDING');
        [service, action, cap, expected, cutoff] = ['ec2', 'describe-security-group-rules', 3,
          { Filters: [filter('group-id', context.sourceGroupId)] }, window.freezeAt];
        break;
      }
      case 'sourceEni': case 'sourceEniForward': {
        need(eni.test(context.sourceEniId ?? ''), 'SOURCE_ENI_BINDING');
        [service, action, cap, expected] = ['ec2', 'describe-network-interfaces', key === 'sourceEniForward' ? 1 : 3,
          { NetworkInterfaceIds: [context.sourceEniId], IncludeManagedResources: true }];
        if (key === 'sourceEniForward') cutoff = window.freezeAt;
        break;
      }
      case 'managedSecret': {
        need(/^arn:aws:secretsmanager:ca-central-1:402010193138:secret:rds!db-[A-Za-z0-9-]+$/.test(context.secretArn ?? ''), 'MANAGED_SECRET_BINDING');
        [service, action, cap, expected, cutoff] = ['secretsmanager', 'describe-secret', 1, { SecretId: context.secretArn }, window.freezeAt];
        break;
      }
      default: throw Error('T42_TRIAL_READBACK_UNREVIEWED_SELECTOR');
    }
    need(time < cutoff && isDeepStrictEqual(parameters, expected), 'EXACT_SELECTOR_OR_DEADLINE');
    const attempt = (attempts.get(slot) ?? 0) + 1;
    need(attempt <= cap, 'SELECTOR_CAP');
    need(!stopped.has(slot), 'SELECTOR_STOPPED');
    attempts.set(slot, attempt);
    try {
      const result = dispatch({ service, action, parameters, deadlineMs: cutoff, point: key, attempt });
      need(result && typeof result === 'object' && !Array.isArray(result) && result.IsTruncated !== true &&
        ['NextToken', 'nextToken', 'Marker', 'NextMarker', 'ContinuationToken', 'NextContinuationToken'].every(field => !result[field]), 'INCOMPLETE_READBACK');
      return result;
    } catch (error) {
      const absence = {
        rdsFinal: ['DBInstanceNotFound', 'DBInstanceNotFoundFault'], albFinal: ['LoadBalancerNotFound', 'LoadBalancerNotFoundException'],
        sourceGroup: context.sourceGroupId ? ['InvalidGroup.NotFound'] : [], sourceEni: ['InvalidNetworkInterfaceID.NotFound'],
      }[key];
      if (error?.message !== 'T42_PROFILE_CLI_PROVIDER_ERROR' || !absence?.includes(error.awsErrorCode)) stopped.add(slot);
      throw error;
    }
  };
}
