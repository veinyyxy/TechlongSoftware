import {readFileSync} from 'node:fs';
import pg from 'pg';
import {createRdsPostgresDatabase,createRdsStripeWebhookDatabase,readRdsControlDatabaseEnvironment,readRdsControlDatabaseTarget,RDS_CONTROL_DATABASE_MODE,
  rdsControlPoolOptions,SAAS_CONTROL_DATABASE_MODE} from '../../db/postgres-rds.ts';
import {readSandboxPurchaseConfiguration,SANDBOX_PURCHASE_WEBHOOK_URL,SANDBOX_PURCHASE_WEB_ROLE,
  SANDBOX_PURCHASE_WEBHOOK_ROLE} from '../../lib/purchases/sandbox-first-purchase-config.ts';
import {readPlatformStripe} from '../../lib/payments/platform-stripe-config.ts';
import {checkRdsCaBytes} from './rds-ca.mjs';
import {independentStripeMode,readPortablePurchaseMode} from './contract.mjs';

function readCaBundle(environment){
  const pem=environment.TECHLONG_PLATFORM_RDS_CA_PEM,expectedSha256=environment.TECHLONG_PLATFORM_RDS_CA_SHA256;
  if(pem!==undefined||expectedSha256!==undefined){
    checkRdsCaBytes(pem,{region:environment.AWS_REGION,expectedSha256});
    return pem;
  }
  if(environment.AWS_REGION!=='ca-central-1')throw Error('SAAS_CONTROL_RDS_CA_REGION_REQUIRED');
  return readFileSync('/app/certs/amazon-rds.pem','utf8');
}
export function createPool(options){
  const pool=new pg.Pool(options);
  pool.on('error',()=>console.error('SAAS_CONTROL_RDS_IDLE_CONNECTION_LOST'));
  return pool;
}

function createRdsDatabaseBinding(environment,readConnection,{readCa=readCaBundle,openPool=createPool}={},stripe=false){
  let database;
  return ()=>{
    if(database)return database;
    const connection=readConnection();
    if(!connection)return undefined;
    let ca;
    try{ca=readCa(environment);}catch{throw Error('SAAS_CONTROL_RDS_CA_UNAVAILABLE');}
    const options=rdsControlPoolOptions(connection,ca);
    const pool=openPool(options);
    let readback;
    // A separate small pool prevents concurrent webhooks from holding all writer
    // sessions while waiting for a free session to verify their commits.
    database=stripe?createRdsStripeWebhookDatabase(pool,connection.user,connection.database,
      ()=>readback??=openPool({...options,max:2})):createRdsPostgresDatabase(pool);
    Object.defineProperty(database,'probeReadiness',{value:async (role,relation)=>{
      if(connection.user!==role||connection.database!=='techlong_control')return false;
      const {rows}=await pool.query({text: 'SELECT current_user AS role, current_database() AS database, ' +
        (relation==='billing'?'EXISTS (SELECT id FROM public.payment_webhook_events WHERE FALSE)':
          'EXISTS (SELECT id FROM public.subscriptions WHERE FALSE)') + ' AS permitted', query_timeout:2000});
      return rows.length===1&&rows[0].role===role&&rows[0].database==='techlong_control'&&rows[0].permitted===false;
    }});
    return database;
  };
}

export function createHostedWebReadiness(environment,web,webhook){
  let checking;
  return async ()=>{
    if(!checking){
      const run=async()=>{
        const stripe=readPlatformStripe(environment);
        if(stripe.status==='invalid'||(stripe.status==='ready'&&!stripe.native))return false;
        const stripeEnabled=stripe.status==='ready'||(stripe.status==='legacy'&&
          (readPortablePurchaseMode(environment)||environment.TECHLONG_SANDBOX_FIRST_PURCHASE==='true'));
        const results=await Promise.allSettled([Promise.resolve().then(()=>web()?.probeReadiness(SANDBOX_PURCHASE_WEB_ROLE,'control')),
          ...(stripeEnabled?[Promise.resolve().then(()=>webhook()?.probeReadiness(SANDBOX_PURCHASE_WEBHOOK_ROLE,'billing'))]:[])]);
        return results.every(result=>result.status==='fulfilled'&&result.value===true);
      };
      checking=run().catch(()=>false).finally(()=>{checking=undefined;});
    }
    let timer;
    try{return await Promise.race([checking,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),2500);})]);}
    finally{clearTimeout(timer);}
  };
}

export function createSaasControlDatabaseBinding(environment,dependencies){
  return createRdsDatabaseBinding(environment,()=>readRdsControlDatabaseEnvironment(environment),dependencies);
}

export function createSandboxPurchaseWebhookDatabaseBinding(environment,dependencies){
  return createRdsDatabaseBinding(environment,()=>{
    if(independentStripeMode(environment)||readPortablePurchaseMode(environment))return readRdsControlDatabaseTarget(environment,SANDBOX_PURCHASE_WEBHOOK_URL);
    if(environment[SAAS_CONTROL_DATABASE_MODE]!==RDS_CONTROL_DATABASE_MODE||environment.TECHLONG_SANDBOX_FIRST_PURCHASE!=='true')return null;
    if(!readSandboxPurchaseConfiguration(environment))throw Error('SAAS_CONTROL_RDS_WEBHOOK_BINDING_INVALID');
    return readRdsControlDatabaseTarget(environment,SANDBOX_PURCHASE_WEBHOOK_URL);
  },dependencies,true);
}
