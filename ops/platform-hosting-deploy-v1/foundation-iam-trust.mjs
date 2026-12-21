import { hash } from '../temporary-idle/environment-cfn.mjs'

const service = key => key === 'webExecution' ? 'ecs-tasks.amazonaws.com' : 'cloudformation.amazonaws.com'
const list = value => Array.isArray(value) ? value : [value]
const onlyKeys = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => allowed.includes(key))
const exactValue = (value, expected) => list(value).length === 1 && list(value)[0] === expected

function stackArn(target, key) {
  const { account, region } = target.scope
  return `arn:aws:cloudformation:${region}:${account}:stack/${target.names[key]}/*`
}

export function foundationRoleTrust(target, key) {
  const { account, region } = target.scope
  const Condition = key === 'webExecution' ? {
    StringEquals: { 'aws:SourceAccount': account },
    ArnLike: { 'aws:SourceArn': `arn:aws:ecs:${region}:${account}:*` },
  } : {
    StringEqualsIfExists: { 'aws:SourceAccount': account },
    ArnLikeIfExists: { 'aws:SourceArn': stackArn(target, key) },
  }
  return { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: service(key) },
    Action: 'sts:AssumeRole', Condition }] }
}

// Retain the actual policy. Recognize the former service-only trust and the
// source-account/source-ARN trust used by existing same-environment roles.
// Reject additional principals, actions, condition keys or cross-scope ARNs.
export function inspectFoundationRoleTrust(value, target, key) {
  let policy
  try { policy = typeof value === 'string' ? JSON.parse(decodeURIComponent(value)) : value } catch {}
  const refused = reason => ({ compatible: false, reason })
  if (!onlyKeys(policy, ['Version', 'Statement', 'Id']) || policy.Version !== '2012-10-17' ||
    list(policy.Statement).length !== 1) return refused('信任策略不是可核实的单一服务授权。')
  const statement = list(policy.Statement)[0]
  if (!onlyKeys(statement, ['Sid', 'Effect', 'Principal', 'Action', 'Condition']) || statement.Effect !== 'Allow' ||
    !onlyKeys(statement.Principal, ['Service']) || !exactValue(statement.Principal.Service, service(key)) ||
    !exactValue(statement.Action, 'sts:AssumeRole')) return refused('信任策略存在其他主体、动作或非预期授权。')
  if (statement.Condition === undefined) return { compatible: true, mode: 'legacy-service-only', policy, sha256: hash(policy) }
  const web = key === 'webExecution'
  const accountOperators = web ? ['StringEquals'] : ['StringEquals', 'StringEqualsIfExists']
  const arnOperators = web ? ['ArnLike', 'ArnEquals'] : ['ArnLike', 'ArnEquals', 'ArnLikeIfExists', 'ArnEqualsIfExists']
  if (!onlyKeys(statement.Condition, [...accountOperators, ...arnOperators])) return refused('信任策略含未获支持的来源条件。')
  const accounts = Object.entries(statement.Condition).filter(([operator]) => accountOperators.includes(operator))
  const arns = Object.entries(statement.Condition).filter(([operator]) => arnOperators.includes(operator))
  if (accounts.length !== 1 || arns.length !== 1 || !onlyKeys(accounts[0][1], ['aws:SourceAccount']) ||
    !exactValue(accounts[0][1]['aws:SourceAccount'], target.scope.account) || !onlyKeys(arns[0][1], ['aws:SourceArn'])) {
    return refused('信任策略的来源账号或 ARN 条件与目标不符。')
  }
  const sources = list(arns[0][1]['aws:SourceArn'])
  const own = web ? [`arn:aws:ecs:${target.scope.region}:${target.scope.account}:*`] :
    [stackArn(target, key), target.stackIds?.[key]].filter(Boolean)
  // The historical stack execution role was shared by the two stacks of this
  // environment. The existing union is retained, but a new role gets one stack.
  const allowed = web ? own : ['platform', 'cell'].flatMap(side => [stackArn(target, side), target.stackIds?.[side]].filter(Boolean))
  if (!sources.length || !sources.every(arn => allowed.includes(arn)) || !sources.some(arn => own.includes(arn))) {
    return refused('来源 ARN 超出本环境，或未覆盖本角色负责的实际服务。')
  }
  return { compatible: true, mode: 'source-restricted', policy, sha256: hash(policy) }
}
