import { initAttemptNames } from './control-init-cloud.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'

const idPattern = /^sg-(?:[a-f0-9]{8}|[a-f0-9]{17})$/
const missing = error => error.providerCode === 'InvalidGroup.NotFound'
const reasonFor = code => {
  if (/DependencyViolation|DependentObject/.test(code)) return 'AWS 仍报告安全组依赖。'
  if (/AccessDenied|Unauthorized/.test(code)) return '当前 AWS 身份没有执行该请求的权限。'
  if (/Throttl|LimitExceeded/.test(code)) return 'AWS 限制了本次请求频率。'
  if (code === 'AWS_REQUEST_UNCONFIRMED') return 'AWS CLI 未返回可确认的响应或服务错误码。'
  if (code === 'CONTROL_IMPORT_GROUP_OWNERSHIP') return '安全组 ID、账号、VPC 或归属标签与原批次不符。'
  if (/ENI/.test(code)) return '原安全组仍有关联网络接口，等待 ECS 正常释放。'
  return 'AWS 尚未确认该资源已清理。'
}

function cleanupError(code, action, groupId, cause, extra = {}) {
  const providerCode = cause?.providerCode
  const aws = { operation: 'ec2:' + action, target: { GroupId: groupId },
    ...(providerCode && { providerCode }), ...(cause?.transportFailure && { transport: cause.transportFailure }),
    reason: reasonFor(providerCode ?? code), ...extra }
  return Object.assign(Error(code), { awsDiagnostic: aws })
}

export function importCleanupRequests(request, phase, pause) {
  const { state, scope, live } = phase
  const names = initAttemptNames(phase, phase.attempt)
  let absenceVerified = false
  const ownership = (group, id) => group.GroupId === id && group.OwnerId === scope.account && group.VpcId === live.vpc &&
    group.GroupName === names.family && group.Tags?.some(row => row.Key === 'techlong:control-init' && row.Value === names.owner) &&
    group.Tags.some(row => row.Key === 'techlong:control-init-approval' && row.Value === phase.approval)

  async function readGroup(id) {
    requireState(idPattern.test(id) && id === state.group?.id && id !== live.rdsGroup, 'CONTROL_IMPORT_GROUP_OWNERSHIP')
    try {
      const { SecurityGroups: groups, NextToken } = await request('ec2', 'describe-security-groups', { GroupIds: [id] })
      requireState(Array.isArray(groups) && groups.length <= 1 && !NextToken && (!groups.length || ownership(groups[0], id)),
        'CONTROL_IMPORT_GROUP_OWNERSHIP')
      if (groups[0]) {
        absenceVerified = false
        return groups[0]
      }
    } catch (error) {
      if (!missing(error)) throw cleanupError(errorCode(error), 'describe-security-groups', id, error)
    }
    absenceVerified = true
  }

  async function readInterfaces(id) {
    let response
    try {
      response = await request('ec2', 'describe-network-interfaces', { Filters: [{ Name:'group-id', Values:[id] }] })
    } catch (error) { throw cleanupError(errorCode(error), 'describe-network-interfaces', id, error) }
    const rows = response.NetworkInterfaces
    if (!Array.isArray(rows) || rows.some(row => row.VpcId !== live.vpc || row.RequesterManaged !== true ||
      row.Groups?.length && !row.Groups.some(group => group.GroupId === id))) {
      throw cleanupError('CONTROL_IMPORT_ENI_OWNERSHIP_UNCONFIRMED', 'describe-network-interfaces', id)
    }
    return Boolean(rows.length || response.NextToken)
  }

  async function remove(id) {
    if (!state.cleanupStarted || !state.group?.deleteRequested || (state.run && !state.run.rejected && !state.taskStopped))
      throw cleanupError('CONTROL_IMPORT_GROUP_DELETE_NOT_BOUND', 'delete-security-group', id)
    let attempts = 0, last
    // The shared runner already waits for ENIs. Check again by exact group ID
    // after every ambiguous delete and give AWS time to release late dependencies.
    for (let check = 0; check < 8; check++) {
      if (!await readGroup(id)) return {}
      if (!await readInterfaces(id) && attempts < 3) {
        attempts++
        last = undefined
        try { await request('ec2', 'delete-security-group', { GroupId: id }) }
        catch (error) { last = error }
        if (!await readGroup(id)) return {}
        if (last?.providerCode && !/^(?:DependencyViolation|InvalidGroup\.InUse|Throttling(?:Exception)?|RequestLimitExceeded|InternalError|ServiceUnavailable)$/.test(last.providerCode)) {
          throw cleanupError('CONTROL_IMPORT_GROUP_DELETE_REJECTED', 'delete-security-group', id, last, { groupStillPresent: true })
        }
      }
      if (check < 7) await pause(3000)
    }
    throw cleanupError('CONTROL_IMPORT_GROUP_RELEASE_PENDING', 'delete-security-group', id, last, { groupStillPresent: true, attempts })
  }

  return {
    get absenceVerified() { return absenceVerified },
    request: async (service, action, input, region) => {
      if (service === 'ec2' && action === 'delete-security-group') return remove(input.GroupId)
      if (service === 'ec2' && action === 'describe-security-groups' && state.cleanupStarted && state.group?.id &&
          input.Filters?.some(row => row.Name === 'group-name' && row.Values?.includes(names.family))) {
        const group = await readGroup(state.group.id)
        return { SecurityGroups: group ? [group] : [] }
      }
      return request(service, action, input, region)
    },
  }
}

export function importCleanupDiagnostic(row, phase) {
  const groupId = phase.state.group?.id
  const definition = phase.state.definition?.id
  const aws = row.step === 'SECURITY_GROUP_ENI_PUBLIC_IPV4' && groupId ? {
    operation: 'ec2:describe-network-interfaces', ...row.aws, target: { GroupId: groupId },
    reason: row.aws?.reason ?? reasonFor(row.aws?.providerCode ?? row.code),
  } : row.step === 'TASK_DEFINITION' && definition ? {
    operation: 'ecs:describe-task-definition', ...row.aws, target: { taskDefinition: definition },
  } : row.aws
  const { solution: _sharedSolution, ...diagnostic } = row
  return { ...diagnostic, ...(aws && { aws }), ...(aws?.reason && { message: aws.reason }) }
}
