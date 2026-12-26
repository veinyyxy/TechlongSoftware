import { digest, groupId, requireFact, same, sha256 } from './rds-target.mjs'

export const groupName = 'Techlong-RDS-Admin'
const tool = 'techlong:rds-admin-tool'
const owner = 'techlong:rds-admin-owner'
const approval = 'techlong:rds-admin-approval'
const marker = 'cloudshell-rds-access-v1'
const port = 5432
const filter = (Name, ...Values) => ({ Name, Values })
const tag = (tags, key) => tags?.find(row => row.Key === key)?.Value
const managed = (tags, scope) => tag(tags, tool) === marker && tag(tags, owner) === digest(scope) && sha256.test(tag(tags, approval))
const tagSpec = (ResourceType, scope, plan) => [{ ResourceType, Tags: [
  { Key: tool, Value: marker }, { Key: owner, Value: digest(scope) }, { Key: approval, Value: plan },
  ...(ResourceType === 'security-group' ? [{ Key: 'Name', Value: groupName }] : []),
] }]

const ruleId = /^sgr-[a-f0-9]{8,17}$/
const expectedTraffic = (row, account) => row.IpProtocol === 'tcp' && row.FromPort === port && row.ToPort === port &&
  groupId.test(row.ReferencedGroupInfo?.GroupId) && (!row.ReferencedGroupInfo.UserId || row.ReferencedGroupInfo.UserId === account) &&
  !row.CidrIpv4 && !row.CidrIpv6 && !row.PrefixListId

function normalizedPorts({ IpProtocol, FromPort, ToPort }) {
  // EC2 uses an omitted pair in IpPermissions and -1/-1 in SecurityGroupRules.
  if (IpProtocol === '-1' && FromPort === -1 && ToPort === -1) return [null, null]
  return [FromPort ?? null, ToPort ?? null]
}

const egressSignature = (row, type, peer) => JSON.stringify([row.IpProtocol, ...normalizedPorts(row), type, peer])
const isDefault = row => row.IsEgress === true && row.IpProtocol === '-1' &&
  ((row.CidrIpv4 === '0.0.0.0/0' && !row.CidrIpv6) || (row.CidrIpv6 === '::/0' && !row.CidrIpv4)) &&
  normalizedPorts(row).every(value => value === null) && !row.ReferencedGroupInfo && !row.PrefixListId && !row.Description && !row.Tags?.length

function checkRows(rows, field) {
  requireFact(Array.isArray(rows), 'AWS_INVENTORY_UNCONFIRMED', field)
  return rows
}

export async function observeAccess(request, scope, live) {
  const tagFilters = [filter('tag:' + tool, marker), filter('tag:' + owner, digest(scope))]
  const [groups, tagged] = await Promise.all([
    request('ec2', 'describe-security-groups', { Filters: [filter('vpc-id', scope.vpc), filter('group-name', groupName)] }),
    request('ec2', 'describe-security-group-rules', { Filters: tagFilters }),
  ])
  const matches = checkRows(groups.SecurityGroups, 'SecurityGroups')
  const taggedRules = checkRows(tagged.SecurityGroupRules, 'SecurityGroupRules')
  requireFact(matches.length <= 1, 'ADMIN_GROUP_AMBIGUOUS')
  if (!matches.length) {
    requireFact(!taggedRules.length, 'ADMIN_GROUP_MISSING_WITH_TAGGED_RULES')
    return { group: null, rules: [] }
  }
  const [admin] = matches
  requireFact(admin.GroupName === groupName && admin.VpcId === scope.vpc && admin.OwnerId === scope.account &&
    groupId.test(admin.GroupId) && managed(admin.Tags, scope), 'ADMIN_GROUP_OWNERSHIP_MISMATCH', admin.GroupId)
  requireFact(!live || (!live.attachedGroups.includes(admin.GroupId) && !live.protectedGroups.includes(admin.GroupId)),
    'ADMIN_GROUP_USED_BY_PLATFORM', admin.GroupId)
  const group = { id: admin.GroupId, approval: tag(admin.Tags, approval) }
  const groupRules = async id => checkRows((await request('ec2', 'describe-security-group-rules',
    { Filters: [filter('group-id', id)] })).SecurityGroupRules, 'SecurityGroupRules')
  const [adminRules, rdsRules] = await Promise.all([groupRules(group.id), live ? groupRules(live.group) : []])
  requireFact(!admin.IpPermissions?.length, 'ADMIN_GROUP_HAS_INGRESS', group.id)
  // Check the aggregate EC2 view as well as the per-rule view. A default
  // egress rule can still be visible in one API while a write propagates.
  const aggregateEgress = checkRows(admin.IpPermissionsEgress, 'IpPermissionsEgress').flatMap(permission => [
    ...(permission.IpRanges ?? []).map(row => ['ipv4', row.CidrIp]),
    ...(permission.Ipv6Ranges ?? []).map(row => ['ipv6', row.CidrIpv6]),
    ...(permission.UserIdGroupPairs ?? []).map(row => ['group', row.GroupId]),
    ...(permission.PrefixListIds ?? []).map(row => ['prefix', row.PrefixListId]),
  ].map(([type, peer]) => egressSignature(permission, type, peer)))
  const detailedEgress = adminRules.filter(row => row.IsEgress).map(row => {
    const [type, peer] = row.CidrIpv4 ? ['ipv4', row.CidrIpv4] : row.CidrIpv6 ? ['ipv6', row.CidrIpv6] :
      row.PrefixListId ? ['prefix', row.PrefixListId] : ['group', row.ReferencedGroupInfo?.GroupId]
    return egressSignature(row, type, peer)
  })
  requireFact(same(aggregateEgress.sort(), detailedEgress.sort()), 'ADMIN_EGRESS_READBACK_CHANGED', group.id)
  for (const row of rdsRules.filter(row => row.IsEgress === false && row.ReferencedGroupInfo?.GroupId === group.id)) {
    requireFact(managed(row.Tags, scope), 'UNMANAGED_RDS_RULE_REFERENCES_ADMIN_GROUP', row.SecurityGroupRuleId)
  }
  const combined = new Map()
  for (const row of [...adminRules, ...taggedRules, ...rdsRules.filter(row => managed(row.Tags, scope))]) {
    requireFact(ruleId.test(row.SecurityGroupRuleId) && groupId.test(row.GroupId) &&
      (row.IsEgress === true || row.IsEgress === false) && (!row.GroupOwnerId || row.GroupOwnerId === scope.account),
    'SECURITY_RULE_IDENTITY_MISMATCH')
    const isAdmin = row.GroupId === group.id
    const peer = row.ReferencedGroupInfo?.GroupId
    const baseline = isAdmin && isDefault(row)
    requireFact(baseline || (managed(row.Tags, scope) && expectedTraffic(row, scope.account) &&
      (isAdmin ? row.IsEgress && peer !== group.id : !row.IsEgress && peer === group.id && !live?.protectedGroups.includes(row.GroupId))),
    'SECURITY_RULE_OUTSIDE_TOOL_SCOPE', row.SecurityGroupRuleId)
    const view = { id: row.SecurityGroupRuleId, group: row.GroupId, outgoing: row.IsEgress,
      peer: baseline ? row.CidrIpv4 ?? row.CidrIpv6 : peer, kind: baseline ? 'default' : 'managed',
      approval: baseline ? null : tag(row.Tags, approval) }
    requireFact(!combined.has(view.id) || same(combined.get(view.id), view), 'SECURITY_RULE_READBACK_CHANGED', view.id)
    combined.set(view.id, view)
  }
  const priorDestinations = [...new Set([...combined.values()].filter(row => !row.outgoing && row.group !== live?.group)
    .map(row => row.group))]
  if (priorDestinations.length) {
    const { SecurityGroups } = await request('ec2', 'describe-security-groups', { GroupIds: priorDestinations })
    requireFact(SecurityGroups?.length === priorDestinations.length && priorDestinations.every(id => SecurityGroups.some(row =>
      row.GroupId === id && row.OwnerId === scope.account && row.VpcId === scope.vpc)), 'PREVIOUS_RDS_SECURITY_GROUP_SCOPE_MISMATCH')
  }
  return { group, rules: [...combined.values()].sort((a, b) => a.id.localeCompare(b.id)) }
}

function desiredRules(snapshot, live) {
  return [
    { group: snapshot.group?.id ?? null, outgoing: true, peer: live.group },
    { group: live.group, outgoing: false, peer: snapshot.group?.id ?? null },
  ]
}
const matchesRule = (row, spec) => row.kind === 'managed' && row.group === spec.group && row.outgoing === spec.outgoing && row.peer === spec.peer

export function changesFor(snapshot, live, remove) {
  if (remove) return { createGroup: false, deleteGroup: Boolean(snapshot.group),
    revoke: snapshot.rules.filter(rule => !rule.outgoing), add: [] }
  const desired = desiredRules(snapshot, live)
  const keep = desired.map(spec => snapshot.rules.find(row => matchesRule(row, spec))).filter(Boolean)
  return { createGroup: !snapshot.group, deleteGroup: false, revoke: snapshot.rules.filter(row => !keep.includes(row))
    .sort((a, b) => Number(a.outgoing) - Number(b.outgoing)),
    add: desired.filter(spec => !keep.some(row => matchesRule(row, spec))) }
}

export async function readDependencies(request, group) {
  if (!group) return { interfaces: [], referencingGroups: [] }
  const [eni, ingress, egress] = await Promise.all([
    request('ec2', 'describe-network-interfaces', { Filters: [filter('group-id', group.id)] }),
    request('ec2', 'describe-security-groups', { Filters: [filter('ip-permission.group-id', group.id)] }),
    request('ec2', 'describe-security-groups', { Filters: [filter('egress.ip-permission.group-id', group.id)] }),
  ])
  const interfaces = checkRows(eni.NetworkInterfaces, 'NetworkInterfaces').map(row => row.NetworkInterfaceId)
  const referencingGroups = [...new Set([...checkRows(ingress.SecurityGroups, 'SecurityGroups'),
    ...checkRows(egress.SecurityGroups, 'SecurityGroups')].map(row => row.GroupId))].filter(id => id !== group.id).sort()
  requireFact(interfaces.every(id => /^eni-[a-f0-9]{8,17}$/.test(id)) && referencingGroups.every(id => groupId.test(id)),
    'ADMIN_GROUP_DEPENDENCY_UNCONFIRMED')
  return { interfaces: interfaces.sort(), referencingGroups }
}

export async function applyAccess({ request, manifest, scope, verifyLive, approval: approved, wasApplied, attempted }) {
  const { snapshot, live, changes } = manifest
  const remove = manifest.action === 'remove'
  const resolve = (spec, id) => ({ group: spec.group ?? id, outgoing: spec.outgoing, peer: spec.peer ?? id })
  const baseline = new Map(snapshot.rules.map(row => [row.id, row]))
  const revokedIds = new Set(changes.revoke.map(row => row.id))
  const current = async () => {
    const state = await observeAccess(request, scope, live)
    if (!state.group) {
      requireFact(remove || (!snapshot.group && !wasApplied), 'ADMIN_GROUP_DISAPPEARED_REPREVIEW_REQUIRED')
      return state
    }
    requireFact(snapshot.group ? same(state.group, snapshot.group) : changes.createGroup && state.group.approval === approved,
      'ADMIN_GROUP_CHANGED_REPREVIEW_REQUIRED', state.group.id)
    const id = state.group.id
    const added = changes.add.map(spec => resolve(spec, id))
    for (const row of state.rules) {
      requireFact((baseline.has(row.id) && same(row, baseline.get(row.id))) ||
        (changes.createGroup && row.kind === 'default') ||
        (row.approval === approved && added.some(spec => matchesRule(row, spec))), 'RULE_CHANGED_REPREVIEW_REQUIRED', row.id)
    }
    if (!remove) requireFact(snapshot.rules.filter(row => !revokedIds.has(row.id)).every(kept => state.rules.some(row => row.id === kept.id)),
      'RETAINED_RULE_DISAPPEARED_REPREVIEW_REQUIRED')
    return state
  }
  const write = async (operation, input, confirmed) => {
    attempted.push(operation)
    let problem
    try { await request('ec2', operation, input) } catch (error) { problem = error }
    for (const delay of [0, 350, 1000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay))
      const state = await current()
      if (confirmed(state)) return state
    }
    if (problem) throw problem
    throw Object.assign(new Error('AWS_WRITE_READBACK_UNCONFIRMED'), { detail: operation })
  }
  const revoke = async (row) => write(row.outgoing ? 'revoke-security-group-egress' : 'revoke-security-group-ingress',
    { GroupId: row.group, SecurityGroupRuleIds: [row.id] }, state => !state.rules.some(rule => rule.id === row.id))

  let state = await current()
  if (remove && !state.group) return { outcome: 'ADMIN_ACCESS_REMOVED', group: null }
  if (!state.group) state = await write('create-security-group', { GroupName: groupName,
    Description: 'VPC CloudShell access to the platform PostgreSQL instance', VpcId: scope.vpc,
    TagSpecifications: tagSpec('security-group', scope, approved) }, actual => Boolean(actual.group))

  for (const row of [...changes.revoke, ...state.rules.filter(rule => changes.createGroup && rule.kind === 'default')]) {
    state = await current()
    if (state.rules.some(rule => rule.id === row.id)) state = await revoke(row)
  }

  if (remove) {
    const dependencies = await readDependencies(request, state.group)
    requireFact(!dependencies.interfaces.length && !dependencies.referencingGroups.length, 'ADMIN_GROUP_IN_USE', dependencies)
    requireFact(changes.deleteGroup && state.group, 'ADMIN_GROUP_DELETE_NOT_APPROVED')
    await write('delete-security-group', { GroupId: state.group.id }, actual => actual.group === null)
    return { outcome: 'ADMIN_ACCESS_REMOVED', group: null }
  }

  await verifyLive()
  for (const unresolved of changes.add) {
    state = await current()
    const spec = resolve(unresolved, state.group.id)
    requireFact(!state.rules.some(row => row.kind === 'default'), 'DEFAULT_EGRESS_REMAINS')
    if (state.rules.some(row => matchesRule(row, spec))) continue
    state = await write(spec.outgoing ? 'authorize-security-group-egress' : 'authorize-security-group-ingress', {
      GroupId: spec.group, IpPermissions: [{ IpProtocol: 'tcp', FromPort: port, ToPort: port,
        UserIdGroupPairs: [{ GroupId: spec.peer, UserId: scope.account, Description: 'Techlong VPC CloudShell PostgreSQL' }] }],
      TagSpecifications: tagSpec('security-group-rule', scope, approved),
    }, actual => actual.rules.some(row => matchesRule(row, spec)))
  }
  await verifyLive()
  state = await current()
  requireFact(state.rules.length === 2 && desiredRules(state, live).every(spec => state.rules.some(row => matchesRule(row, spec))),
    'ADMIN_ACCESS_FINAL_RULES_UNCONFIRMED')
  return { outcome: 'ADMIN_ACCESS_READY', group: state.group.id, rules: state.rules }
}
