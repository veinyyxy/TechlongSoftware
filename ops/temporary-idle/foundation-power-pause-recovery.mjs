import { hash } from './environment-cfn.mjs'
import { checkImports, powerChangeToken, settledPauseAliases } from './foundation-power-cfn.mjs'
import { arn, pages, same } from './foundation-power-inventory.mjs'
import { suspended } from './foundation-power-runtime.mjs'
import { requireState } from '../platform-hosting-deploy-v1/permanent-cli.mjs'

const attempted = row => row && row.status !== 'REJECTED'

export async function readPauseReversal(request, materials, base, state, observed, parking, before) {
  const { actions, pendingApproval: approval } = state
  requireState(before && approval, 'POWER_LEGACY_PENDING_READBACK_REQUIRED')
  const stacks = [], unusedChangeSets = []
  for (const [index, live] of observed.stacks.entries()) {
    const original = base.stacks[index]
    const parked = parking?.rows.find(row => row.stackId === live.stackId)?.template
    const key = 'stop-' + live.stackId
    const execute = actions[key + '-execute']
    const create = actions[key + '-create']
    const token = powerChangeToken(approval, key, live.stackId)
    const previouslyParked = parked && before.stacks[live.stackId] === hash(parked)
    let expected = previouslyParked ? parked : original.template
    if (attempted(execute)) {
      const events = await pages(request, 'cloudformation', 'describe-stack-events', {StackName:live.stackId}, 'StackEvents')
      const eventsForWrite = events.filter(row => row.StackId === live.stackId && row.PhysicalResourceId === live.stackId &&
        row.ClientRequestToken === token + '-execute')
      if (eventsForWrite.some(row => row.ResourceStatus === 'UPDATE_COMPLETE')) expected = parked
      else requireState(live.status === 'UPDATE_ROLLBACK_COMPLETE' &&
        eventsForWrite.some(row => row.ResourceStatus === 'UPDATE_ROLLBACK_COMPLETE'),
      'POWER_PAUSE_STACK_EXECUTION_UNCONFIRMED_' + live.name)
    }
    requireState(expected && same(live.template, expected) && same(live.parameterHashes, original.parameterHashes) && Object.entries(live.bindings).every(([id, value]) =>
      same(original.bindings[id], value)), 'POWER_PAUSE_STACK_DRIFT_' + live.name)
    if (!same(live.template, original.template)) stacks.push(live.stackId)

    if (!parking) continue
    const sets = await pages(request, 'cloudformation', 'list-change-sets', {StackName:live.stackId}, 'Summaries')
    const actionable = sets.filter(row => row.ExecutionStatus === 'AVAILABLE' || ['CREATE_PENDING','CREATE_IN_PROGRESS'].includes(row.Status))
    requireState(actionable.every(row => row.ChangeSetName === token) && actionable.length <= 1,
      'POWER_OTHER_CHANGE_SET_PENDING_' + live.name)
    const own = sets.find(row => row.ChangeSetName === token)
    requireState(!attempted(create) || ['ACK','VERIFIED'].includes(create.status) || own || attempted(execute),
      'POWER_PAUSE_CHANGE_SET_CREATE_UNCONFIRMED_' + live.name)
    if (!actionable.length) continue
    const [set] = actionable
    requireState(attempted(create) && !attempted(execute) && set.Status === 'CREATE_COMPLETE' &&
      set.ExecutionStatus === 'AVAILABLE' && set.StackId === live.stackId &&
      set.ChangeSetId.startsWith(arn(materials.scope,'cloudformation','changeSet/'+token+'/')),
    'POWER_PAUSE_CHANGE_SET_UNCONFIRMED_' + live.name)
    const reply = await request('cloudformation', 'get-template', {StackName:live.stackId,ChangeSetName:set.ChangeSetId,TemplateStage:'Original'})
    requireState(same(typeof reply.TemplateBody==='string'?JSON.parse(reply.TemplateBody):reply.TemplateBody,parked),
      'POWER_PAUSE_CHANGE_SET_TEMPLATE_DRIFT_' + live.name)
    unusedChangeSets.push({stackId:live.stackId,id:set.ChangeSetId,token})
  }

  for (const live of observed.services) {
    const id = live.binding.id, old = before.services[id]
    const original = base.services.find(row => row.binding.id === id)
    requireState(old && live.desired === (attempted(actions['service-'+id]) ? 0 : old.desired) &&
      same(live.scale, attempted(actions['scaling-'+original.scale?.ResourceId]) ? suspended(original.scale) : old.scale),
    'POWER_PAUSE_SERVICE_OUTCOME_UNCONFIRMED_' + id)
  }
  requireState(observed.sources.length === Object.keys(before.sources).length && observed.sources.every(row => {
    const old = before.sources[row.id]
    return old && row.sha256 === old.sha256 && row.state === (attempted(actions['source-'+row.id]) ? 'DISABLED' : old.state)
  }), 'POWER_PAUSE_SCHEDULE_OUTCOME_UNCONFIRMED')
  requireState(observed.rds.status === (attempted(actions['rds-stopped']) ? 'stopped' : before.database),
    'POWER_PAUSE_RDS_OUTCOME_UNCONFIRMED_' + observed.rds.binding.id)
  if (observed.edge && parking) await checkImports(request, parking, observed.stacks)
  const aliases = await settledPauseAliases(request, state.dnsAliases ?? [], actions, state.originMode === 'deep')
  return {cycle:state.cycle, pauseApproval:approval, journalSha256:hash(actions), stacks, aliases, unusedChangeSets}
}

export async function retireUnusedPauseChanges(request, entries, before, step) {
  for (const {stackId,id,token} of entries) {
    await step('cancel-'+id, 'cloudformation','delete-change-set',{StackName:stackId,ChangeSetName:id},async()=>{
      const sets=await pages(request,'cloudformation','list-change-sets',{StackName:stackId},'Summaries')
      const set=sets.find(row=>row.ChangeSetId===id)
      if(!set) return true
      requireState(set.StackId===stackId && set.ChangeSetName===token &&
        (['DELETE_PENDING','DELETE_IN_PROGRESS','DELETE_COMPLETE'].includes(set.Status) ||
          set.Status==='CREATE_COMPLETE' && set.ExecutionStatus==='AVAILABLE'), 'POWER_PAUSE_CHANGE_SET_NO_LONGER_UNUSED_'+id)
      if(set.Status==='CREATE_COMPLETE') {
        const observed=await request('cloudformation','get-template',{StackName:stackId,TemplateStage:'Original'})
        requireState(hash(typeof observed.TemplateBody==='string'?JSON.parse(observed.TemplateBody):observed.TemplateBody)===before.stacks[stackId],
          'POWER_PAUSE_CHANGE_SET_STACK_CHANGED_'+id)
      }
      return set.Status==='DELETE_COMPLETE'
    })
  }
}
