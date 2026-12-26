import assert from 'node:assert/strict'

const fields = {
  users: 'id name email status is_platform_admin created_at updated_at',
  products: 'id name slug description status created_at updated_at',
  app_instance_templates: 'id product_id name description status created_at updated_at',
  app_instance_template_versions: 'id template_id version configuration_schema default_configuration deployment_driver deployment_workflow_version status created_at updated_at',
  plans: 'id product_id template_version_id name description price_amount currency billing_interval status features limits template_configuration deployment_profile_key created_at updated_at',
  workspaces: 'id name owner_id status contact_name contact_email plan_id subscription_status app_instance_status created_at updated_at',
  workspace_members: 'id workspace_id user_id role joined_at',
  subscriptions: 'id workspace_id product_id plan_id template_version_id instance_configuration status current_period_start current_period_end cancel_at_period_end creation_source created_by_user_id deployment_profile_key created_at updated_at',
  payment_records: 'id workspace_id subscription_id amount currency status paid_at payment_method provider provider_payment_id provider_event_id reference note failure_reason recorded_by_user_id created_at updated_at',
  subscription_purchase_orders: 'id workspace_id product_id plan_id template_version_id subscription_id renewal_subscription_id payment_record_id order_type configuration_snapshot amount currency billing_interval status provider provider_session_id provider_payment_id checkout_url failure_reason created_by_user_id expires_at completed_at deployment_profile_key created_at updated_at',
  user_credentials: 'user_id password_hash',
  deployment_jobs: 'id status',
  schema_migrations: 'filename checksum',
}
const ts = '9223372036854775806'
const base = { created_at:ts, updated_at:ts }
export function importClientStream(host, tls = {}) {
  return { encrypted:tls.encrypted ?? true, authorized:tls.authorized ?? true,
    getPeerCertificate:()=>({ subjectaltname:'DNS:' + (tls.hostname ?? host) }) }
}

export function importDatabase({ number = 5011 } = {}) {
  return { connections:0, writes:0, sqlCommits:0, sourceWrites:0, pages:0, tls:{ source:{ backend:false }, target:{ backend:true } },
    source:{
      users:Array.from({length:number}, (_,i) => ({ ...base,id:'usr'+String(i).padStart(5,'0'),name:'Synthetic '+i,email:`user${i}@example.invalid`,status:'active',is_platform_admin:i===0?1:0 })),
      products:[{ ...base,id:'prod',name:'Catalog',slug:'catalog',description:'',status:'active' }],
      app_instance_templates:[{ ...base,id:'tpl',product_id:'prod',name:'Template',description:'',status:'inactive' }],
      app_instance_template_versions:[{ ...base,id:'tv',template_id:'tpl',version:1,status:'archived' }],
      plans:[{ ...base,id:'plan',product_id:'prod',template_version_id:'tv',name:'Plan',description:'',price_amount:500,currency:'CAD',billing_interval:'month',status:'active',deployment_profile_key:'standard-v1' }],
      workspaces:[{...base,id:'ws',name:'Workspace',owner_id:'usr00000',status:'active',contact_name:null,contact_email:null,plan_id:'plan',subscription_status:'active'}],
      workspace_members:[{id:'mem',workspace_id:'ws',user_id:'usr00000',role:'owner',joined_at:ts}],
      subscriptions:[{...base,id:'sub',workspace_id:'ws',product_id:'prod',plan_id:'plan',template_version_id:'tv',status:'active',current_period_start:ts,current_period_end:ts,cancel_at_period_end:0,creation_source:'admin_manual',created_by_user_id:'usr00000',deployment_profile_key:'standard-v1'}],
      payment_records:[{...base,id:'pay',workspace_id:'ws',subscription_id:'sub',amount:500,currency:'CAD',status:'pending',paid_at:null,recorded_by_user_id:'usr00000'}],
      subscription_purchase_orders:[{...base,id:'order',workspace_id:'ws',product_id:'prod',plan_id:'plan',template_version_id:'tv',subscription_id:null,renewal_subscription_id:null,payment_record_id:'pay',order_type:'new_subscription',amount:500,currency:'CAD',billing_interval:'month',status:'checkout_pending',created_by_user_id:'usr00000',expires_at:ts,completed_at:null,deployment_profile_key:'standard-v1'}],
      user_credentials:[{user_id:'usr00000',password_hash:'SHOULD_NOT_COPY'}],deployment_jobs:[{id:'job',status:'queued'}],
    },target:{users:[{id:'protected-fixture',name:'keep'}]} }
}

// Table names and counts from the stopped preview. No source business rows.
export const importHistoricalTables = {
  deployment_control_v6: { approvals:17, dispatch_attempts:17, plans:22 },
  t41_neon_b7400f56b97e406b85f0af60791a09b6: {
    app_instance_deployments:1, app_instance_template_versions:1, app_instance_templates:1, app_instances:1,
    auth_invitations:0, auth_sessions:0, deployment_cleanup_schedules:0, deployment_environment_bindings:0,
    deployment_environment_capacity_reservations:0, deployment_environments:1, deployment_jobs:1, deployment_step_runs:0,
    deployment_tenant_cleanup_events:0, deployment_tenant_cleanup_phases:0, deployment_tenant_cleanup_runs:0,
    deployment_tenant_external_operation_events:0, deployment_tenant_external_operations:0, deployment_tenant_resource_events:0,
    deployment_tenant_resources:0, first_open_execution_events:3, first_open_executions:1, fixture_identity:1,
    payment_checkout_sessions:0, payment_records:1, payment_webhook_events:1, plans:1, products:1, releases:1,
    shared_cell_author_compensation_events:0, shared_cell_author_compensation_lifecycle_actions:0,
    shared_cell_author_compensation_operations:0, shared_cell_author_compensation_phase_attempts:0,
    shared_cell_author_compensation_review_windows:0, subscription_purchase_orders:1, subscriptions:1,
    user_credentials:0, users:3, workspace_members:1, workspace_product_entitlements:1, workspaces:1,
  },
}

export function importIncidentDatabase(record) {
  const db = importDatabase({ number:6 })
  const { source, target } = db
  const seed = {
    products: { ...base, id:'prd_restaurant_order_system', name:'餐饮订单系统', slug:'restaurant-order-system',
      description:'面向餐饮企业的订单管理系统。', status:'active' },
    app_instance_templates: { ...base, id:'tpl_restaurant_standard', product_id:'prd_restaurant_order_system',
      name:'餐饮订单系统标准模板', description:'餐饮订单系统默认实例模板；发布版本不可修改。', status:'active' },
    app_instance_template_versions: { ...base, id:'tplver_restaurant_standard_v1', template_id:'tpl_restaurant_standard',
      version:1, configuration_schema:'{"fields":[{"key":"theme","type":"select"}]}', default_configuration:'{"theme":"classic"}',
      deployment_driver:'manual', deployment_workflow_version:'v1', status:'published' },
  }
  for (const [name,row] of Object.entries(seed)) {
    target[name] = [row]
    source[name] = [{ ...row, created_at:'120', updated_at:'130' }]
  }
  source.app_instance_templates[0].status = 'inactive'
  for (let index=1; index<=3; index++) source.app_instance_templates.push({ ...seed.app_instance_templates,
    id:'template-extra-'+index, name:'额外模板 '+index, status:'active' })
  for (let index=1; index<=2; index++) source.app_instance_template_versions.push({ ...seed.app_instance_template_versions,
    id:'version-extra-'+index, template_id:'template-extra-'+index })
  source.plans = [0,1,2].map(index => ({ ...source.plans[0], id:'plan-'+index, name:'测试套餐 '+index, product_id:seed.products.id,
    template_version_id:index===0 ? seed.app_instance_template_versions.id : 'version-extra-'+index }))
  source.workspaces = Array.from({length:7},(_,index) => ({ ...source.workspaces[0], id:'workspace-'+index,
    owner_id:source.users[index%6].id, plan_id:source.plans[index%3].id }))
  source.workspace_members = source.workspaces.map((row,index) => ({ ...source.workspace_members[0], id:'member-'+index,
    workspace_id:row.id,user_id:row.owner_id }))
  source.subscriptions = [0,1,2].map(index => ({ ...source.subscriptions[0], id:'subscription-'+index, workspace_id:source.workspaces[index].id,
    created_by_user_id:source.workspaces[index].owner_id, ...Object.fromEntries(['product_id','template_version_id'].map(key=>[key,source.plans[index][key]])),
    plan_id:source.plans[index].id }))
  source.payment_records = [0,1].map(index => ({ ...source.payment_records[0], id:'payment-'+index,
    workspace_id:source.workspaces[index].id, subscription_id:source.subscriptions[index].id, recorded_by_user_id:source.workspaces[index].owner_id }))
  source.subscription_purchase_orders = [0,1].map(index => ({ ...source.subscription_purchase_orders[0], id:'order-'+index,
    workspace_id:source.workspaces[index].id, product_id:seed.products.id, plan_id:source.plans[index].id,
    template_version_id:source.plans[index].template_version_id, payment_record_id:source.payment_records[index].id,
    created_by_user_id:source.workspaces[index].owner_id }))
  target.users = [{ ...source.users[0], id:'fixture-user', email:'fixture@acceptance.invalid' }]
  target.plans = [{ ...source.plans[0], id:'fixture-plan', name:'Deployment acceptance' }]
  target.workspaces = [{ ...source.workspaces[0], id:record.workspaceId, owner_id:target.users[0].id, plan_id:null }]
  target.workspace_members = [{ ...source.workspace_members[0], id:'fixture-member', workspace_id:record.workspaceId, user_id:target.users[0].id }]
  target.payment_records = [{ ...source.payment_records[0], id:record.paymentRecordId, workspace_id:record.workspaceId,
    subscription_id:null, recorded_by_user_id:target.users[0].id }]
  target.subscription_purchase_orders = [{ ...source.subscription_purchase_orders[0], id:record.orderId, workspace_id:record.workspaceId,
    plan_id:target.plans[0].id, payment_record_id:record.paymentRecordId, created_by_user_id:target.users[0].id }]
  target.auth_sessions = [{ id:'fixture-session', user_id:target.users[0].id, token_hash:'fixture-must-not-emit', created_at:ts }]
  db.sourceHistory = structuredClone(importHistoricalTables)
  db.enforceReferences = true
  return db
}

function acceptanceRows(tx, args, initialized, enforceReferences) {
  const [workspaceId,orderId,paymentId] = args
  assert.deepEqual(args,[initialized.record.workspaceId,initialized.record.orderId,initialized.record.paymentRecordId])
  if (!enforceReferences) return [{ user_id:initialized.user.id, plan_id:'not-in-this-business-fixture',
    member_ids:['not-in-this-business-fixture'], account_row:JSON.stringify(initialized.user), order_row:JSON.stringify(initialized.record),
    session_ids:initialized.session ? [initialized.session.id] : [] }]
  const workspace = tx.workspaces.find(row=>row.id===workspaceId)
  const user = tx.users.find(row=>row.id===workspace?.owner_id)
  const order = tx.subscription_purchase_orders.find(row=>row.id===orderId && row.workspace_id===workspaceId && row.created_by_user_id===user?.id)
  const payment = tx.payment_records.find(row=>row.id===paymentId && row.workspace_id===workspaceId && row.id===order?.payment_record_id)
  const plan = tx.plans.find(row=>row.id===order?.plan_id && row.product_id===order.product_id && row.template_version_id===order.template_version_id)
  const members = tx.workspace_members.filter(row=>row.workspace_id===workspaceId)
  if (!workspace || !user || !order || !payment || !plan || !members.some(row=>row.user_id===user.id && row.role==='owner')) return []
  return [{ user_id:user.id, plan_id:plan.id, account_row:JSON.stringify(user),workspace_row:JSON.stringify(workspace),
    order_row:JSON.stringify(order),payment_row:JSON.stringify(payment),plan_row:JSON.stringify(plan),
    member_ids:members.map(row=>row.id),member_rows:members.map(row=>JSON.stringify(row)),
    session_ids:tx.auth_sessions.filter(row=>row.user_id===user.id).map(row=>row.id) }]
}

const modelFks = {
  app_instance_templates:{product_id:'products'}, app_instance_template_versions:{template_id:'app_instance_templates'},
  plans:{product_id:'products',template_version_id:'app_instance_template_versions'}, workspaces:{owner_id:'users',plan_id:'plans'},
  workspace_members:{workspace_id:'workspaces',user_id:'users'}, subscriptions:{workspace_id:'workspaces',product_id:'products',
    plan_id:'plans',template_version_id:'app_instance_template_versions',created_by_user_id:'users'},
  payment_records:{workspace_id:'workspaces',subscription_id:'subscriptions',recorded_by_user_id:'users'},
  subscription_purchase_orders:{workspace_id:'workspaces',product_id:'products',plan_id:'plans',template_version_id:'app_instance_template_versions',
    subscription_id:'subscriptions',renewal_subscription_id:'subscriptions',payment_record_id:'payment_records',created_by_user_id:'users'},
}

function verifyInsertRelationships(tx, name, row) {
  for (const [key, parent] of Object.entries(modelFks[name] ?? {})) assert.ok(row[key] == null ||
    tx[parent]?.some(candidate=>candidate.id===row[key]), `${name}.${key} must reference ${parent}`)
  if (name === 'plans') {
    const version=tx.app_instance_template_versions.find(candidate=>candidate.id===row.template_version_id)
    const template=tx.app_instance_templates.find(candidate=>candidate.id===version.template_id)
    assert.deepEqual([version.status,template.status,template.product_id],['published','active',row.product_id])
  }
}

export async function connectImportDatabase(binding, current) {
  const db = current.importDb
  assert.ok(db)
  const source = binding.host.endsWith('.neon.tech')
  const tls = db.tls?.[source ? 'source' : 'target'] ?? {}
  assert.equal(binding.host,source ? 'synthetic.neon.tech' : current.host)
  if (!source && db.failReadsAfterCommit && db.sqlCommits) { db.failReadsAfterCommit--; throw Error('CONTROL_IMPORT_FIXTURE_READBACK_FAILED') }
  db.connections++
  let tx, readOnly, locked = false
  return { connection:{ stream:importClientStream(binding.host,tls) }, async query(sql,args=[]) {
    if (sql.startsWith('BEGIN')) { readOnly=sql.endsWith('READ ONLY'); assert.ok(!source || readOnly); tx=structuredClone(source ? db.source : db.target); return {} }
    if (sql.startsWith('SET LOCAL') || sql === 'ROLLBACK') return {}
    if (sql.startsWith('SELECT current_database()')) return { rows:[{ database:tls.database ?? binding.database,login:tls.login ?? binding.user,
      oid:tls.oid ?? (source?'16385':db.wrongOid?'9999':'16414'),version:160014,read_only:tls.readOnly ?? readOnly,
      in_recovery:false,tls:tls.backend ?? !source }] }
    if (sql.includes('FROM pg_class c JOIN')) return { rows:[...Object.keys(fields).filter(name=>name!=='schema_migrations' || !source),
      ...(source && db.unknown ? ['unmapped_custom_business'] : [])].map(name=>({schema:'public',name,kind:'r',rules:false,columns:(fields[name]??'id').split(' ')}))
      .concat(source ? Object.entries(db.sourceHistory ?? {}).flatMap(([schema, rows]) =>
        Object.keys(rows).map(name => ({schema,name,kind:'r',rules:false,columns:['id']}))) : []) }
    if (sql.includes('FROM pg_constraint f')) return {rows:[{schema:'public',name:'plans',ref_schema:'public',ref_name:'products'}]}
    if (sql.includes('FROM pg_trigger t')) return {rows: db.unknownTrigger ? [{name:'users',trigger:'external',procedure:'external',proc_schema:'public',enabled:'O',definition:'fixture'}] : []}
    if (sql.startsWith('SELECT filename')) return {rows:current.controlSim.ledger.map(row=>Array.isArray(row)?{filename:row[0],checksum:row[1]}:row)}
    if (sql.startsWith('SELECT w.owner_id AS user_id, o.plan_id,')) {
      assert.ok(!source && !sql.includes('token_hash'))
      if (readOnly && db.sqlCommits) db.acceptanceReadbacksAfterCommit=(db.acceptanceReadbacksAfterCommit ?? 0)+1
      return {rows:acceptanceRows(tx,args,current.controlSim,db.enforceReferences)}
    }
    if (sql.startsWith('LOCK TABLE')) { assert.ok(!source && !readOnly); locked=true; return {} }
    if (sql === 'COMMIT') {
      assert.ok(!source && !readOnly && locked)
      db.target=tx
      db.sqlCommits++
      if (db.loseCommit) throw Error('synthetic commit connection lost')
      return {}
    }
    const historical = /FROM "([a-z0-9_]+)"\."([a-z_]+)"/.exec(sql)
    if (historical && historical[1] !== 'public') {
      assert.ok(source && sql.startsWith('SELECT count(*)::text AS count'), 'historical table body access')
      db.historicalCountReads = (db.historicalCountReads ?? 0) + 1
      return {rows:[{count:String(db.sourceHistory[historical[1]][historical[2]])}]}
    }
    const name=/(?:FROM|JOIN|INSERT INTO|UPDATE) "?public"?\."([a-z_]+)"/.exec(sql)?.[1]
    assert.ok(name,sql)
    const rows=tx[name]??=[]
    if (sql.startsWith('SELECT count')) return {rows:[{count:String(rows.length)}]}
    if (sql.startsWith('SELECT DISTINCT')) {
      const incoming=JSON.parse(args[0]); const keys=[...sql.matchAll(/t\."([a-z_]+)"::text/g)].map(x=>x[1]);
      return {rows:incoming.filter(i=>rows.some(row=>row.id!==i.id && keys.every(k=>i[k]!=null && i[k]===row[k]))).map(i=>({id:i.id}))}
    }
    if (sql.startsWith('SELECT')) {
      assert.ok(!source || !['user_credentials','deployment_jobs'].includes(name))
      if (!source) { const ids=new Set(args[0]); return {rows:rows.filter(r=>ids.has(r.id))} }
      db.pages++
      const select=sql.slice(7,sql.indexOf(' FROM ')).split(', ')
      return {rows:rows.filter(row=>!args[0] || row.id > args[0]).slice(0,args[1]).map(row=>Object.fromEntries(select.map(field=>{
        const [,exp,col]=/^(.*) AS "([a-z_]+)"$/.exec(field); const value=exp.replace(/::text$/,'');
        return [col,value==='NULL'?null:value==='0'?0:value.startsWith("'")?value.slice(1,-1):value.startsWith('CASE')?'canceled':row[col]]
      })))}
    }
    if (source) db.sourceWrites++
    assert.ok(!source && !readOnly && locked)
    db.writes++
    if (db.failTable===name) throw Object.assign(Error('synthetic conflict'),{code:'23505'})
    if (sql.startsWith('UPDATE')) {
      const affected=rows.filter(row=>args[1].includes(row.id)&&row.status===args[2]); for(const row of affected)row.status=args[0]
      return {rowCount:affected.length}
    }
    const columns=/\(([^)]+)\) VALUES/.exec(sql)[1].split(', ').map(part=>part.slice(1,-1))
    for(let i=0;i<args.length;i+=columns.length) {
      const row=Object.fromEntries(columns.map((key,j)=>[key,args[i+j]]))
      assert.ok(!rows.some(r=>r.id===row.id))
      if (db.enforceReferences) verifyInsertRelationships(tx,name,row)
      rows.push(row)
    }
    return { rowCount:args.length/columns.length }
  }, async end(){} }
}
