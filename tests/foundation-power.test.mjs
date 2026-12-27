import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { powerFixture, readPowerFixture, writePowerFixture, createFoundationPowerOffline } from './fixtures/foundation-power-aws.mjs'
import { edgeIds } from '../ops/temporary-idle/foundation-power-inventory.mjs'

const exec = promisify(execFile)
const cwd = fileURLToPath(new URL('../',import.meta.url))
const adapter = fileURLToPath(new URL('./fixtures/foundation-power-aws.mjs',import.meta.url))
const npm = [process.env.npm_execpath,join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js')].find(x=>x && existsSync(x))
const mutations=state=>state.calls.filter(([op])=>/:(create-change-set|execute-change-set|delete-change-set|register-scalable-target|update-service|put-item|delete-item|stop-db-instance|start-db-instance|update-schedule|change-resource-record-sets|enable-rule|disable-rule)$/.test(op))
const resourceWrites=state=>mutations(state).filter(([op])=>!op.startsWith('dynamodb:'))

async function example(t, options) {
  const directory=await mkdtemp(join(tmpdir(),'techlong-power-test-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const fixture=await powerFixture(directory,options)
  const run=async (command, args=[],errorCode)=>{
    const argv=['run','--silent','foundation:'+command,'--',directory,'--profile','fixture-profile','--offline-adapter',adapter,...args]
    try {
      const {stdout}=await exec(npm?process.execPath:'npm',npm?[npm,...argv]:argv,{cwd,windowsHide:true,timeout:120000,maxBuffer:4*1024*1024})
      assert.equal(errorCode,undefined,stdout)
      return JSON.parse(stdout)
    }catch(error){
      if(errorCode===77 && error.code===77)return null
      if(error.code!==2 || !errorCode)throw Error(`${command} ${args.join(' ')}: ${error.stderr || error.stdout || error.message}`)
      const failure=JSON.parse(error.stderr)
      assert.match(failure.code,errorCode)
      return failure
    }
  }
  const materialIntact=async()=>{
    for(const [name,value] of Object.entries(fixture.files))assert.equal(await readFile(join(directory,name),'utf8'),JSON.stringify(value))
  }
  const read=()=>readPowerFixture(directory)
  const change=async fn=>{const value=await read();fn(value);await writePowerFixture(directory,value)}
  return {directory,read,run,change,materialIntact,original:fixture.state}
}

test('foundation status and ordinary stop/start retain runtime, data, exact replicas and original controls', {timeout:120000}, async t=>{
  const io=await example(t,{scheduled:true,tenants:1,replicas:3})
  await io.change(state=>{state.omitSystemTags=true})
  const status=await io.run('status')
  assert.equal(status.outcome,'RUNNING_OR_MANUAL_STATE')
  assert.equal(status.cost.current.ecsTasks,4)
  assert.equal(status.cost.estimated.ordinaryPaused.monthly,27.91)
  assert.equal(resourceWrites(await io.read()).length,0)
  const preview=await io.run('stop')
  assert.equal(preview.preview.cfn,null)
  const pause=await io.run('stop',['--apply'])
  assert.equal(pause.outcome,'PAUSED')
  let state=await io.read()
  assert.equal(state.db.DBInstanceStatus,'stopped')
  assert.equal(state.schedule.State,'DISABLED')
  assert.ok(state.lock && state.objects[0].template.Resources[edgeIds.alb])
  assert.deepEqual(resourceWrites(state).map(([name])=>name),['scheduler:update-schedule','application-autoscaling:register-scalable-target',
    'ecs:update-service','ecs:update-service','rds:stop-db-instance'])
  assert.equal((await io.run('stop',['--apply'])).writes,0)
  assert.equal(mutations(await io.read()).length,mutations(state).length)
  await io.run('start')
  const result=await io.run('start',['--apply'])
  assert.equal(result.outcome,'RESTORED')
  state=await io.read()
  assert.equal(state.lock,null)
  assert.equal(state.db.DBInstanceStatus,'available')
  assert.equal(state.schedule.State,'ENABLED')
  assert.equal(state.calls.filter(([op])=>op==='https:health').length,3)
  assert.deepEqual(state.scales,io.original.scales)
  assert.deepEqual(state.objects,io.original.objects)
  assert.deepEqual(Object.values(state.desired).sort(),[1,3])
  assert.equal((await io.run('start',['--apply'])).writes,0)
  assert.equal(mutations(await io.read()).length,mutations(state).length)
  await io.materialIntact()
  assert.ok((await readdir(join(io.directory,'power','evidence'))).filter(name=>name.endsWith('receipt.json')).length>=2)
})

test('deep stop with two tenants detaches imports before ALB and restores aliases to new bindings', {timeout:120000}, async t=>{
  const io=await example(t,{second:true,tenants:2})
  const before=await io.run('status')
  assert.equal(before.cost.pricing,'区域或规格缺少仓库已核验单价')
  const preview=await io.run('stop',['--deep'])
  assert.equal(preview.preview.cfn.stackOrder.length,4)
  assert.equal((await io.run('stop',['--deep','--apply'])).outcome,'PAUSED')
  let state=await io.read()
  assert.ok(!state.objects[0].template.Resources[edgeIds.alb])
  assert.deepEqual(resourceWrites(state).filter(([op])=>op==='cloudformation:execute-change-set').map(([,input])=>input.StackName),
    [...state.objects].reverse().map(row=>row.id))
  assert.ok(state.objects[0].template.Resources.FirstOpenPostgresDatabase && state.objects[0].template.Resources.FirstOpenSharedTenantFiles)
  assert.equal((await io.run('start')).mode,'deep')
  await io.change(state=>{state.inject={op:'cloudformation:execute-change-set',exit:true}})
  await io.run('start',['--apply'],77)
  assert.equal((await io.run('status')).outcome,'PARTIALLY_RESTORED')
  const result=await io.run('start',['--apply'])
  assert.equal(result.outcome,'RESTORED')
  state=await io.read()
  assert.equal(state.lock,null)
  assert.notEqual(before.alb.id,result.bindings.elb.id)
  assert.notEqual(before.alb.dns,result.bindings.elb.dns)
  assert.notEqual(before.alb.listener,result.bindings.elb.listener)
  assert.notEqual(before.alb.zone,result.bindings.elb.zone)
  assert.ok(result.bindings.aliases.every(alias=>alias.record.AliasTarget.DNSName.replace(/^dualstack\./,'').replace(/\.$/,'')===result.bindings.elb.dns))
  for(const [i,row] of state.objects.entries()){
    const expected=structuredClone(io.original.objects[i].template)
    if(row.side==='tenant') {
      assert.equal(row.params.HttpsListenerArn,result.bindings.elb.listener)
      assert.equal(row.template.Resources.TenantDns,undefined)
      assert.equal(row.template.Resources.TenantCleanupSchedule,undefined)
      expected.Parameters.HttpsListenerArn.Default=result.bindings.elb.listener
      expected.Parameters.HttpsListenerArn.AllowedValues=[result.bindings.elb.listener]
    }
    assert.deepEqual(row.template,expected)
  }
  assert.equal(resourceWrites(state).filter(([op])=>op==='route53:change-resource-record-sets').length,4)
  assert.equal(resourceWrites(state).filter(([op])=>op==='cloudformation:execute-change-set').length,8)
  t.diagnostic('双租户正式模板深度暂停并恢复，栈更新累计 8 次、Alias DELETE/CREATE 各 2 次，恢复中断后首笔栈写入未重放')
  assert.equal((await io.run('start',['--apply'])).writes,0)
  await io.materialIntact()
})

test('ordinary upgrade preserves original replica counts and seven day auto restart supports another stop', {timeout:120000}, async t=>{
  const io=await example(t,{replicas:2})
  await io.run('stop'); await io.run('stop',['--apply'])
  await io.change(state=>{state.clock+=7*86400000;state.db.DBInstanceStatus='available';state.db.AutomaticRestartTime=null})
  assert.equal((await io.run('status')).rdsRestartedWhilePaused,true)
  await io.run('stop');await io.run('stop',['--apply'])
  assert.equal(resourceWrites(await io.read()).filter(([op])=>op==='rds:stop-db-instance').length,2)
  await io.run('stop',['--deep']);await io.run('stop',['--deep','--apply'])
  await io.run('start');await io.run('start',['--apply'])
  assert.deepEqual(Object.values((await io.read()).desired),[])
  const status=await io.run('status')
  assert.equal(status.services[0].desired,2)
})

test('originally stopped RDS and zero Web replicas are never started', {timeout:120000},async t=>{
  const io=await example(t,{alreadyStopped:true,scaling:false})
  await io.run('stop',['--deep']);await io.run('stop',['--deep','--apply'])
  await io.run('start');await io.run('start',['--apply'])
  const state=await io.read()
  assert.equal(state.db.DBInstanceStatus,'stopped')
  assert.ok(!mutations(state).some(([op])=>op.startsWith('rds:') || op==='ecs:update-service'))
  assert.equal((await io.run('status')).services[0].desired,0)
})

test('replays no acknowledged writes after a partial failure and reconciles a lost change-set execute response', {timeout:120000},async t=>{
  const io=await example(t,{tenants:1,scheduled:true})
  await io.run('stop',['--deep'])
  await io.change(state=>{state.inject={op:'ecs:update-service',before:true}})
  await io.run('stop',['--deep','--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  assert.ok((await io.read()).lock)
  await io.change(state=>{state.inject={op:'cloudformation:execute-change-set',before:false}})
  const paused=await io.run('stop',['--deep','--apply'])
  assert.equal(paused.outcome,'PAUSED')
  const writes=resourceWrites(await io.read())
  assert.equal(writes.filter(([op])=>op==='scheduler:update-schedule').length,1)
  assert.equal(writes.filter(([op])=>op==='cloudformation:execute-change-set').length,3)
  assert.equal(writes.filter(([op])=>op==='rds:stop-db-instance').length,1)
})

test('interrupted process resumes from durable intent and confirms the submitted stop with no replay', {timeout:120000},async t=>{
  const io=await example(t)
  await io.run('stop')
  await io.change(state=>{state.inject={op:'rds:stop-db-instance',exit:true}})
  await io.run('stop',['--apply'],77)
  assert.equal((await io.run('status')).outcome,'PARTIALLY_PAUSED')
  assert.equal((await io.read()).db.DBInstanceStatus,'stopped')
  assert.equal((await io.run('stop',['--apply'])).outcome,'PAUSED')
  assert.equal(resourceWrites(await io.read()).filter(([op])=>op==='rds:stop-db-instance').length,1)
  await io.materialIntact()
})

test('a later resume keeps confirmed ECS writes and completes the original pause approval', {timeout:120000},async t=>{
  const io=await example(t)
  const plan=await io.run('stop')
  await io.change(state=>{state.inject={op:'ecs:update-service',exit:true}})
  await io.run('stop',['--apply'],77)
  await io.change(state=>{state.clock+=8*3600000})
  const paused=await io.run('stop',['--apply'])
  assert.equal(paused.approval,plan.approval)
  assert.equal(paused.outcome,'PAUSED')
  const writes=resourceWrites(await io.read())
  assert.equal(writes.filter(([op])=>op==='ecs:update-service').length,1)
  assert.equal(writes.filter(([op])=>op==='rds:stop-db-instance').length,1)
})

test('review 1 and 2 stop resumed writes on a new service and release a failed lock attempt for a fresh preview', {timeout:120000},async t=>{
  const io=await example(t,{scheduled:true})
  await io.run('stop')
  await io.change(state=>{state.inject={op:'ecs:update-service',before:true}})
  await io.run('stop',['--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  const pausedPartly=await io.read()
  const hold=(await io.run('status')).outcome
  assert.equal(hold,'PARTIALLY_PAUSED')
  await io.change(state=>{state.foreignService=['unexpected-live-service']})
  await io.run('stop',['--apply'],/^POWER_UNKNOWN_ECS_SERVICE$/)
  const result=await io.read()
  assert.equal(resourceWrites(result).length,resourceWrites(pausedPartly).length)
  assert.deepEqual(result.desired,pausedPartly.desired)
  t.diagnostic('续跑发现新增 ECS 服务，写入增量 0，服务副本计数原样')
  assert.ok(result.lock)
  await io.change(state=>{delete state.foreignService})
  assert.equal((await io.run('stop',['--apply'])).outcome,'PAUSED')

  const unlocked=await example(t,{scaling:false})
  const original=await unlocked.run('stop')
  await unlocked.change(state=>{state.inject={op:'dynamodb:put-item',before:true}})
  const denied=await unlocked.run('stop',['--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  assert.match(denied.next,/foundation:stop/);assert.doesNotMatch(denied.next,/--apply/)
  const before=await unlocked.read()
  const id=`arn:aws:ecs:${before.scope.region}:${before.scope.account}:service/${before.names.cluster}/${before.names.service}`
  await unlocked.change(state=>{state.desired[id]=2})
  await unlocked.run('stop',['--apply'],/^POWER_OBSERVATION_CHANGED_REPREVIEW$/)
  assert.equal((await unlocked.run('status')).outcome,'RUNNING_OR_MANUAL_STATE')
  const clean=await unlocked.read()
  assert.equal(clean.lock,null)
  assert.equal(clean.desired[id],2)
  assert.equal(resourceWrites(clean).length,0)
  const fresh=await unlocked.run('stop')
  assert.notEqual(fresh.approval,original.approval)
  t.diagnostic('获取锁失败后原计划因 ECS 漂移失效，锁为空，实际副本 2，写入 0，新预览通过')
  assert.equal((await unlocked.run('stop',['--apply'])).outcome,'PAUSED')
})

test('review 3 live drift invalidates successful pause and restore receipts including ALB drift', {timeout:120000},async t=>{
  const io=await example(t)
  await io.run('stop');await io.run('stop',['--apply'])
  const prior=await io.read()
  const service=Object.keys(prior.desired)[0]
  await io.change(state=>{state.desired[service]=1})
  const drift=await io.run('status')
  assert.equal(drift.outcome,'EXTERNAL_DRIFT')
  assert.deepEqual(drift.differences,['services'])
  assert.equal(drift.services[0].running,1)
  await io.run('stop',['--apply'],/^POWER_COMPLETED_STATE_DRIFT_REPREVIEW$/)
  await io.change(state=>{state.desired[service]=0;state.albMissing=true})
  assert.equal((await io.run('status')).outcome,'EXTERNAL_DRIFT')
  await io.change(state=>{delete state.albMissing})
  await io.run('stop',['--deep']);await io.run('stop',['--deep','--apply'])
  await io.change(state=>{state.foreignAlb='unmanaged-replacement'})
  const external=await io.run('status')
  assert.equal(external.outcome,'EXTERNAL_DRIFT')
  assert.ok(external.differences.includes('POWER_UNMANAGED_ALB_PRESENT'))
  const before=await io.read()
  await io.run('start',[],/^POWER_UNMANAGED_ALB_PRESENT$/)
  assert.equal(resourceWrites(await io.read()).length,resourceWrites(before).length)
  await io.change(state=>{delete state.foreignAlb})
  await io.run('start');await io.run('start',['--apply'])
  await io.change(state=>{state.desired[service]=0;state.db.DBInstanceStatus='stopped'})
  const live=await io.run('status')
  assert.equal(live.outcome,'EXTERNAL_DRIFT')
  assert.deepEqual(live.differences,['database','services'])
  const beforeRetry=await io.read()
  await io.run('start',['--apply'],/^POWER_COMPLETED_STATE_DRIFT_REPREVIEW$/)
  assert.equal(resourceWrites(await io.read()).length,resourceWrites(beforeRetry).length)
  t.diagnostic('暂停后 ECS 复起、ALB 被移除和同名 ALB 被加回、恢复后 RDS/ECS 停止均报告 EXTERNAL_DRIFT，重放写入 0')
})

test('review 4 same-cluster foreign scheduler target prevents preview without changing the schedule', {timeout:120000},async t=>{
  const io=await example(t,{scheduled:true})
  await io.change(state=>{state.schedule.Target.EcsParameters.TaskDefinitionArn=
    `arn:aws:ecs:${state.scope.region}:${state.scope.account}:task-definition/foreign-job:2`})
  await io.run('stop',[],/^POWER_UNOWNED_COMPUTE_SCHEDULE_/)
  const state=await io.read()
  assert.equal(state.schedule.State,'ENABLED')
  assert.equal(mutations(state).length,0)
  t.diagnostic('同集群外部任务命中 POWER_UNOWNED_COMPUTE_SCHEDULE，保持 ENABLED，写入 0')
})

test('review 4 checks every EventBridge target and preserves a previously disabled control', {timeout:120000},async t=>{
  const io=await example(t,{scheduled:true,scaling:false})
  await io.change(state=>{
    state.schedule.State='DISABLED'
    state.eventRule={Name:'scoped-compute',Arn:`arn:aws:events:${state.scope.region}:${state.scope.account}:rule/scoped-compute`,State:'ENABLED'}
    state.eventTargets=[{...state.schedule.Target,Id:'owned'},{...state.schedule.Target,Id:'foreign',EcsParameters:{
      TaskDefinitionArn:`arn:aws:ecs:${state.scope.region}:${state.scope.account}:task-definition/foreign-job:2`}}]
  })
  await io.run('stop',[],/^POWER_UNOWNED_COMPUTE_SCHEDULE_/)
  assert.equal((await io.read()).eventRule.State,'ENABLED')
  assert.equal(mutations(await io.read()).length,0)
  await io.change(state=>{state.eventTargets.pop()})
  await io.run('stop');await io.run('stop',['--apply']);await io.run('start');await io.run('start',['--apply'])
  const state=await io.read()
  assert.equal(state.eventRule.State,'ENABLED');assert.equal(state.schedule.State,'DISABLED')
  assert.deepEqual(resourceWrites(state).filter(([op])=>/^(scheduler|events):/.test(op)).map(([op])=>op),['events:disable-rule','events:enable-rule'])
})

test('review 5 rendered tenant stack exposes outside Alias; without creation proof ordinary works and deep stays read-only', {timeout:120000},async t=>{
  const io=await example(t,{tenants:1})
  await io.change(state=>{state.trail=[]})
  assert.equal((await io.run('stop')).outcome,'POWER_PREVIEW')
  await io.run('stop',['--deep'],/^POWER_EXTERNAL_DNS_DEPENDENCY_/)
  const state=await io.read()
  assert.equal(state.externalAliases.length,1)
  assert.equal(mutations(state).length,0)
  t.diagnostic('正式租户模板无 TenantDns，原栈外 Alias 保留，缺创建证据时仅深度预览被拦截，写入 0')
})

test('review 6 missing image, exact Secret version and inactive task definition prevent writes; restoration rechecks evidence', {timeout:120000},async t=>{
  const io=await example(t)
  for(const [flag,code] of [['imageMissing',/^POWER_RECOVERY_ECR_IMAGE_/],['secretVersionMissing',/^POWER_RECOVERY_SECRET_VERSION_/],
    ['taskUnavailable',/^POWER_IMAGE_DIGEST_BINDING$/]]) {
    await io.change(state=>{state[flag]=true})
    await io.run('stop',['--deep'],code)
    assert.equal(mutations(await io.read()).length,0)
    await io.change(state=>{delete state[flag]})
  }
  const planned=await io.run('stop',['--deep'])
  assert.equal(planned.recoveryMaterials.images,1)
  assert.equal(planned.recoveryMaterials.secretVersions,1)
  await io.run('stop',['--deep','--apply'])
  await io.run('start')
  const before=await io.read()
  await io.change(state=>{state.secretVersionMissing=true})
  await io.run('start',['--apply'],/^POWER_RECOVERY_SECRET_VERSION_/)
  const blocked=await io.read()
  assert.equal(resourceWrites(blocked).length,resourceWrites(before).length)
  assert.equal(blocked.db.DBInstanceStatus,'stopped')
  assert.ok(blocked.lock)
  await io.change(state=>{delete state.secretVersionMissing;state.wrongHealthIp='10.0.0.90'})
  await io.run('start');await io.run('start',['--apply'],/^POWER_TARGET_GROUP_NOT_HEALTHY$/)
  await io.change(state=>{delete state.wrongHealthIp;state.runningDigest='sha256:'+'f'.repeat(64)})
  await io.run('start',['--apply'],/^POWER_RESTORED_RUNNING_IMAGE_OR_IP$/)
  await io.change(state=>{delete state.runningDigest})
  assert.equal((await io.run('start',['--apply'])).outcome,'RESTORED')
  assert.ok(!(await io.read()).calls.some(([op])=>op==='secretsmanager:get-secret-value'))
  t.diagnostic('缺镜像、固定版本、活跃任务定义期间写入 0，健康 IP 或实际摘要错时不确认恢复，Secret 正文读取 0')
})

test('third review reverses a rejected ordinary pause without starting an already available RDS', {timeout:120000},async t=>{
  const io=await example(t,{scheduled:true,replicas:2})
  const pause=await io.run('stop')
  await io.change(state=>{state.inject={op:'rds:stop-db-instance',before:true}})
  const denied=await io.run('stop',['--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  assert.equal(denied.providerCode,'AccessDenied')
  const partial=await io.run('status')
  assert.equal(partial.outcome,'PARTIALLY_PAUSED');assert.equal(partial.services[0].desired,0)
  assert.equal(partial.rds.status,'available');assert.match(partial.recoveryPreview,/foundation:start/)
  const preview=await io.run('start')
  assert.equal(preview.outcome,'POWER_PREVIEW');assert.equal(preview.preview.database.writeRequired,false)
  await io.change(state=>{state.inject={op:'ecs:update-service',exit:true}})
  await io.run('start',['--apply'],77)
  await io.run('stop',['--apply'],/^POWER_PAUSE_SUPERSEDED_BY_RESTORE$/)
  const result=await io.run('start',['--apply'])
  assert.equal(result.outcome,'RESTORED');assert.equal(result.cancelledPauseApproval,pause.approval)
  const final=await io.read(),writes=resourceWrites(final)
  assert.equal(final.db.DBInstanceStatus,'available');assert.equal(final.lock,null)
  assert.deepEqual(Object.values(final.desired),[2]);assert.equal(final.schedule.State,'ENABLED')
  assert.equal(writes.filter(([op])=>op==='rds:start-db-instance').length,0)
  assert.equal(writes.filter(([op])=>op==='ecs:update-service').length,2)
  await io.run('stop',['--apply'],/^POWER_PAUSE_SUPERSEDED_BY_RESTORE$/)
  t.diagnostic('普通 RDS AccessDenied：PARTIALLY_PAUSED → POWER_PREVIEW → 恢复中断 → RESTORED；ECS 归零/恢复各 1，RDS 启动 0，旧暂停拒绝，锁已释放')
})

test('third review reverses a deep pause after the ALB was removed and the RDS stop was denied', {timeout:120000},async t=>{
  const io=await example(t,{tenants:1,scaling:false})
  const original=await io.run('status')
  await io.run('stop',['--deep'])
  await io.change(state=>{state.inject={op:'rds:stop-db-instance',before:true}})
  await io.run('stop',['--deep','--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  const paused=await io.run('status')
  assert.equal(paused.outcome,'PARTIALLY_PAUSED');assert.equal(paused.alb,null)
  const reverse=await io.run('start')
  assert.equal(reverse.preview.dns.length,1);assert.equal(reverse.preview.database.writeRequired,false)
  const result=await io.run('start',['--apply'])
  assert.notEqual(result.bindings.elb.id,original.alb.id)
  const final=await io.read(),writes=resourceWrites(final)
  assert.equal(final.externalAliases.length,1);assert.equal(final.lock,null)
  assert.equal(writes.filter(([op])=>op==='rds:start-db-instance').length,0)
  assert.equal(writes.filter(([op])=>op==='route53:change-resource-record-sets').length,2)
  assert.equal(writes.filter(([op])=>op==='cloudformation:execute-change-set').length,6)
  t.diagnostic('深度 RDS AccessDenied：ALB 暂缺 → 新 ALB/监听器/Alias 已回读；栈执行累计 6，Alias 写入 2，RDS 启动 0')
})

test('third review reverses only the effects of a partial service drain or a lost pause response', {timeout:120000},async t=>{
  for(const lost of [false,true]) await t.test(lost?'lost successful ECS response':'second ECS service rejected',async sub=>{
    const io=await example(sub,{tenants:1,replicas:2,scaling:false})
    await io.run('stop')
    await io.change(state=>{state.inject=lost?{op:'ecs:update-service',exit:true}:{op:'ecs:update-service',skip:1,before:true}})
    await io.run('stop',['--apply'],lost?77:/^AWS_REQUEST_UNCONFIRMED$/)
    const start=await io.run('start')
    assert.equal(start.preview.services.length,1)
    assert.equal((await io.run('start',['--apply'])).outcome,'RESTORED')
    const after=await io.read()
    assert.deepEqual(Object.values(after.desired),[2]);assert.equal(after.lock,null)
    assert.equal(resourceWrites(after).filter(([op])=>op==='ecs:update-service').length,lost?2:3)
    assert.ok(!resourceWrites(after).some(([op])=>op.startsWith('rds:')))
    sub.diagnostic(`ECS 写入尝试 ${lost?2:3}，仅恢复一项；RDS 写入 0`)
  })
})

test('third review waits for independent settlement of an ambiguous database stop', {timeout:120000},async t=>{
  const io=await example(t,{scaling:false})
  await io.run('stop')
  await io.change(state=>{state.inject={op:'rds:stop-db-instance',before:true,code:'RequestTimeout'}})
  await io.run('stop',['--apply'],/^POWER_WRITE_READBACK_UNCONFIRMED$/)
  const before=resourceWrites(await io.read()).length
  await io.run('start',[],/^POWER_PAUSE_RDS_OUTCOME_UNCONFIRMED_/)
  assert.equal(resourceWrites(await io.read()).length,before)
  assert.ok((await io.read()).lock)
  await io.change(state=>{state.db.DBInstanceStatus='stopped'})
  await io.run('start');assert.equal((await io.run('start',['--apply'])).outcome,'RESTORED')
  const final=await io.read(),calls=resourceWrites(final)
  assert.equal(calls.filter(([op])=>op==='rds:stop-db-instance').length,1)
  assert.equal(calls.filter(([op])=>op==='rds:start-db-instance').length,1)
  assert.equal(final.db.DBInstanceStatus,'available');assert.equal(final.lock,null)
  t.diagnostic('RDS 停止回包不明且未证实效果时，恢复预览停在具体资源，新增写入 0；读到 stopped 后仅启动 1 次')
})

test('third review restores only removed DNS and retires an unused approved pause change set', {timeout:120000},async t=>{
  for(const dnsOnly of [true,false]) await t.test(dnsOnly?'second Alias deletion rejected':'CloudFormation execute rejected',async sub=>{
    const io=await example(sub,{tenants:2,scaling:false})
    const original=await io.run('status')
    await io.run('stop',['--deep'])
    await io.change(state=>{state.inject=dnsOnly?{op:'route53:change-resource-record-sets',skip:1,before:true}:
      {op:'cloudformation:execute-change-set',before:true}})
    await io.run('stop',['--deep','--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
    const reverse=await io.run('start')
    assert.equal(reverse.preview.dns.length,dnsOnly?1:2)
    assert.equal(reverse.preview.unusedChangeSets.length,dnsOnly?0:1)
    const result=await io.run('start',['--apply'])
    assert.equal(result.bindings.elb.id,original.alb.id)
    const after=await io.read(),writes=resourceWrites(after)
    assert.equal(after.externalAliases.length,2);assert.equal(after.lock,null)
    assert.equal(writes.filter(([op])=>op==='cloudformation:delete-change-set').length,dnsOnly?0:1)
    assert.equal(writes.filter(([op])=>op==='cloudformation:execute-change-set').length,dnsOnly?0:1)
    assert.equal(writes.filter(([op])=>op==='route53:change-resource-record-sets').length,dnsOnly?3:4)
    assert.ok(!writes.some(([op])=>op.startsWith('rds:')))
    sub.diagnostic(`保留原 ALB；恢复 Alias ${dnsOnly?1:2} 条；撤销未执行的变更集 ${dnsOnly?0:1} 份；RDS 写入 0`)
  })
})

test('third review detects missing or replaced pause locks and repairs only an absent record', {timeout:120000},async t=>{
  for(const deep of [false,true]) await t.test(deep?'deep lock':'ordinary lock',async sub=>{
    const io=await example(sub,{scaling:false}), flags=deep?['--deep']:[]
    await io.run('stop',flags);await io.run('stop',[...flags,'--apply'])
    const stopped=await io.read()
    for(const [field,value,reason] of [['owner','other-cycle','LOCK_CYCLE_MISMATCH'],['approval','other-approval','LOCK_APPROVAL_MISMATCH'],
      ['state','PENDING','LOCK_STATE_NOT_ACTIVE']]) {
      await io.change(state=>{state.lock={...stopped.lock,[field]:{S:value}}})
      const report=await io.run('status')
      assert.equal(report.outcome,'COORDINATION_CONFLICT');assert.ok(report.differences.includes(reason))
      await io.run('stop',flags,/^PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED$/)
    }
    await io.change(state=>{state.lock=null;if(deep)state.imageMissing=true})
    const report=await io.run('status')
    assert.equal(report.outcome,'PAUSE_LOCK_MISSING');assert.ok(report.differences.includes('LOCK_ROW_ABSENT'))
    await io.run('stop',[...flags,'--apply'],/^POWER_PAUSE_LOCK_MISSING_REPREVIEW$/)
    assert.equal((await io.run('stop',flags)).outcome,'POWER_LOCK_REPAIR_PREVIEW')
    if(!deep) {
      const competing={...stopped.lock,owner:{S:'deployment-owner'}}
      await io.change(state=>{state.lockRace=competing})
      await io.run('stop',[...flags,'--apply'],/^PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED$/)
      assert.deepEqual((await io.read()).lock,competing)
      await io.change(state=>{state.lock=null});await io.run('stop',flags)
    }
    const repaired=await io.run('stop',[...flags,'--apply'])
    assert.equal(repaired.outcome,'PAUSE_LOCK_REPAIRED');assert.equal(repaired.writes,0)
    assert.equal((await io.run('status')).outcome,'PAUSED')
    assert.deepEqual((await io.read()).lock,stopped.lock)
    assert.equal(resourceWrites(await io.read()).length,resourceWrites(stopped).length)
    const count=mutations(await io.read()).length
    assert.equal((await io.run('stop',[...flags,'--apply'])).writes,0)
    assert.equal(mutations(await io.read()).length,count)
    if(deep)await io.change(state=>{delete state.imageMissing})
    await io.run('start');await io.run('start',['--apply'])
    assert.equal((await io.read()).lock,null)
    sub.diagnostic('锁缺失及三种归属差异均可见；补锁业务写入 0，重复执行总写入 0，恢复后锁为空')
  })
})

test('third review reports missing locks in partial pause and restore and can repair without replay', {timeout:120000},async t=>{
  const io=await example(t,{scaling:false})
  await io.run('stop');await io.change(state=>{state.inject={op:'rds:stop-db-instance',before:true}})
  await io.run('stop',['--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  const held=(await io.read()).lock
  await io.change(state=>{state.lock=null})
  assert.equal((await io.run('status')).outcome,'PAUSE_LOCK_MISSING')
  const before=resourceWrites(await io.read()).length
  assert.equal((await io.run('stop')).outcome,'POWER_LOCK_REPAIR_PREVIEW')
  assert.equal((await io.run('stop',['--apply'])).outcome,'PAUSE_LOCK_REPAIRED')
  assert.equal(resourceWrites(await io.read()).length,before)
  await io.run('start');await io.change(state=>{state.inject={op:'ecs:update-service',exit:true}})
  await io.run('start',['--apply'],77)
  await io.change(state=>{state.lock={...held,approval:{S:'foreign-active'}}})
  assert.equal((await io.run('status')).outcome,'COORDINATION_CONFLICT')
  await io.run('start',['--apply'],/^PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED$/)
  await io.change(state=>{state.lock=null})
  assert.equal((await io.run('status')).outcome,'PAUSE_LOCK_MISSING')
  const restoring=resourceWrites(await io.read()).length
  await io.run('start',['--apply'],/^POWER_PAUSE_LOCK_MISSING_REPREVIEW$/)
  assert.equal((await io.run('start')).outcome,'POWER_LOCK_REPAIR_PREVIEW')
  assert.equal((await io.run('start',['--apply'])).outcome,'PAUSE_LOCK_REPAIRED')
  assert.equal(resourceWrites(await io.read()).length,restoring)
  assert.equal((await io.run('start',['--apply'])).outcome,'RESTORED')
  assert.equal((await io.read()).lock,null)
  t.diagnostic('部分暂停与部分恢复分别补锁，业务写入增量均为 0；错误审批锁保留；最终释放')
})

test('third review scheduler fixture enforces group ARNs and group tags cannot authorize a sibling schedule', {timeout:120000},async t=>{
  const io=await example(t,{scheduled:true,scaling:false})
  const {scope,schedule}=await io.read()
  const port=await createFoundationPowerOffline({directory:io.directory})
  await assert.rejects(port.request('scheduler','list-tags-for-resource',{ResourceArn:schedule.Arn}),error=>error.providerCode==='ValidationException')
  const group=`arn:aws:scheduler:${scope.region}:${scope.account}:schedule-group/${schedule.GroupName}`
  assert.ok((await port.request('scheduler','list-tags-for-resource',{ResourceArn:group})).Tags.length)
  await io.change(state=>{state.otherSchedules=[{...schedule,Name:'outside',Arn:schedule.Arn.replace(/[^/]+$/,'outside')}]})
  await io.run('stop',[],/^POWER_UNOWNED_COMPUTE_SCHEDULE_/)
  assert.equal((await io.read()).otherSchedules[0].State,'ENABLED')
  await io.change(state=>{state.otherSchedules=[];state.schedule.GroupName='default';state.schedule.Arn=schedule.Arn.replace('/'+schedule.GroupName+'/','/default/')})
  await io.run('stop',[],/^POWER_UNOWNED_COMPUTE_SCHEDULE_/)
  await io.change(state=>{state.schedule=schedule})
  await io.run('stop')
  const final=await io.read()
  assert.equal(mutations(final).length,0)
  assert.ok(final.calls.filter(([op])=>op==='scheduler:list-tags-for-resource').slice(1).every(([,p])=>p.ResourceArn===group))
  t.diagnostic('单任务 ARN 得到 ValidationException；组 ARN 正常；共享组内同目标的无归属任务及 default 组均拦截，写入 0')
})

test('third review retries an unconfirmed lock release separately after the website recovers', {timeout:120000},async t=>{
  const io=await example(t,{scaling:false})
  await io.run('stop');await io.run('stop',['--apply']);await io.run('start')
  await io.change(state=>{state.inject={op:'dynamodb:delete-item',before:true}})
  await io.run('start',['--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  const state=await io.read()
  assert.equal(state.db.DBInstanceStatus,'available');assert.ok(state.lock)
  assert.equal((await io.run('status')).outcome,'RESTORE_LOCK_RELEASE_PENDING')
  const result=await io.run('start',['--apply'])
  assert.equal(result.coordination,'RELEASED')
  assert.equal(resourceWrites(await io.read()).length,resourceWrites(state).length)
  assert.equal((await io.read()).lock,null)
  assert.ok((await readdir(join(io.directory,'power','evidence'))).some(name=>name.endsWith('-coordination.json')))
})

test('unchanged deploy and delete preview entry points read one evolving environment across all power states', {timeout:240000}, async t=>{
  const io=await example(t,{compat:true,scaling:false})
  async function previews(phase) {
    const before=await io.read()
    const results={}
    for(const [key,file,args] of [['deploy','deploy.mjs',['--config',join(io.directory,'deploy-web.json')]],
      ['delete','delete-platform.mjs',[io.directory]]]){
      try {
        const {stdout}=await exec(process.execPath,['--experimental-strip-types',join(cwd,'ops/platform-hosting-deploy-v1',file),'plan',
          ...args,'--offline-adapter',adapter],{cwd,env:{...process.env,TECHLONG_POWER_COMPAT_TEST_MATERIALS:io.directory},windowsHide:true,
          timeout:90000,maxBuffer:4*1024*1024})
        results[key]=JSON.parse(stdout)
      } catch(error) {results[key]=JSON.parse(error.stderr||error.stdout)}
    }
    const after=await io.read()
    assert.equal(mutations(after).length,mutations(before).length,phase)
    assert.ok(!after.calls.some(([op])=>/delete-stack|delete-db-instance/.test(op)))
    const deploy=results.deploy.manifest?.details
    const remove=results.delete.summary
    t.diagnostic(JSON.stringify({phase,deploy:results.deploy.code ?? deploy?.blockers ?? {
      ready:deploy?.environment?.ready,web:deploy?.web?.action,alb:deploy?.environment?.alb?.arn},
    delete:results.delete.code ?? {blocked:remove?.['阻塞'],alb:remove?.['资源']?.find(id=>id.includes('loadbalancer/app/'))},writes:0}))
    return results
  }
  const ready=await previews('before-pause')
  await io.run('stop');await io.run('stop',['--apply'])
  const ordinary=await previews('ordinary-pause')
  await io.run('stop',['--deep']);await io.run('stop',['--deep','--apply'])
  const deep=await previews('deep-pause')
  await io.run('start');const restored=await io.run('start',['--apply'])
  const final=await previews('restored')
  assert.equal(ordinary.deploy.code,'PLATFORM_PERMANENT_RDS_PHYSICAL_FACTS')
  assert.equal(deep.deploy.code,'PLATFORM_PERMANENT_SHARED_RESOURCE_BINDING')
  assert.equal(ready.deploy.manifest?.details.environment?.ready,true)
  assert.equal(ready.delete.ok,true)
  assert.equal(final.deploy.manifest?.details.environment?.alb.arn,restored.bindings.elb.id)
  assert.equal(final.deploy.manifest.details.foundation.action,ready.deploy.manifest.details.foundation.action)
  assert.equal(deep.delete.ok,false)
  assert.ok(deep.delete.summary?.['阻塞'].some(row=>row.code==='DELETE_MATERIALS_STACK_TEMPLATE_UNPROVEN'))
  assert.ok(final.delete.summary?.['资源'].some(id=>id.endsWith(restored.bindings.elb.id)))
  assert.ok(final.delete.summary?.['资源'].some(id=>id.endsWith(restored.bindings.elb.listener)))
  assert.ok(!final.delete.summary?.['资源'].some(id=>id.endsWith(ready.deploy.manifest.details.environment.alb.arn)))
  assert.equal(final.delete.ok,true)
  await io.run('stop');await io.change(state=>{state.inject={op:'rds:stop-db-instance',before:true}})
  await io.run('stop',['--apply'],/^AWS_REQUEST_UNCONFIRMED$/)
  await io.run('start');assert.equal((await io.run('start',['--apply'])).outcome,'RESTORED')
  const reversed=await previews('restored-from-partial-pause')
  assert.equal(reversed.deploy.manifest?.details.environment?.alb.arn,restored.bindings.elb.id)
  assert.equal(reversed.delete.ok,true)
  await io.materialIntact()
})

test('ownership, unknown workload, external references and coordination conflicts stop before AWS writes', {timeout:120000},async t=>{
  const rows=[
    ['account',state=>{state.actor.Account='999999999999'},/PLATFORM_EXECUTION_IDENTITY_MISMATCH/],
    ['region',state=>{state.db.DBInstanceArn=state.db.DBInstanceArn.replace(state.scope.region,'us-east-1')},/POWER_RDS_PHYSICAL_BINDING/],
    ['stack id',state=>{state.wrongStackId=true},/EXACT_STACK_UUID_REQUIRED/],
    ['RDS ID',state=>{state.db.DbiResourceId='different'},/POWER_RDS_PHYSICAL_BINDING/],
    ['stack ownership',state=>{state.objects[0].tags=[]},/POWER_STACK_OWNERSHIP/],
    ['unknown service',state=>{state.foreignService=['foreign-service']},/POWER_UNKNOWN_ECS_SERVICE/],
    ['unknown tenant',state=>{state.objects.push({...state.objects[1],id:state.objects[1].id.replace('000002','000099'),
      tags:[{Key:'CellId',Value:state.names.cellCluster}]})},/POWER_UNPROVEN_TENANT_ASSOCIATION/],
    ['external RDS network consumer',state=>{state.foreignEnis=[{NetworkInterfaceId:'eni-99999999',VpcId:state.target.network.vpcId}]},
      /POWER_EXTERNAL_RDS_NETWORK_CONSUMER/],
    ['external import',state=>{state.externalImports=['another-environment']},/POWER_EXTERNAL_EXPORT_IMPORTER/],
    ['external alias',state=>{state.externalAliases=[{Name:'foreign.example.test',Type:'A',AliasTarget:{
      DNSName:`alb-1.${state.scope.region}.elb.amazonaws.com`,HostedZoneId:'ZALB1'}}]},/POWER_EXTERNAL_DNS_DEPENDENCY/],
    ['paid operation lock',state=>{state.lock={owner:{S:'other'},approval:{S:'other'},state:{S:'ACTIVE'}}},/PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED/],
  ]
  for(const [name,mutate,code] of rows) await t.test(name,async s=>{
    const io=await example(s)
    await io.change(mutate)
    await io.run('stop',['--deep'],code)
    assert.equal(mutations(await io.read()).length,0)
  })
})
