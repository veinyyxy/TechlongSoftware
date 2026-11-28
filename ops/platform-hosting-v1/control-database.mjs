import {readFileSync} from 'node:fs';
import pg from 'pg';
import {createRdsPostgresDatabase,readRdsControlDatabaseEnvironment,readRdsControlDatabaseTarget,RDS_CONTROL_DATABASE_MODE,
  rdsControlPoolOptions,SAAS_CONTROL_DATABASE_MODE} from '../../db/postgres-rds.ts';
import {readSandboxPurchaseConfiguration,SANDBOX_PURCHASE_WEBHOOK_URL} from '../../lib/purchases/sandbox-first-purchase-config.ts';

const readCaBundle=()=>readFileSync('/app/certs/amazon-rds.pem','utf8');
export function createPool(options){
  const pool=new pg.Pool(options);
  pool.on('error',()=>console.error('SAAS_CONTROL_RDS_IDLE_CONNECTION_LOST'));
  return pool;
}

function createRdsDatabaseBinding(readConnection,{readCa=readCaBundle,openPool=createPool}={}){
  let database;
  return ()=>{
    if(database)return database;
    const connection=readConnection();
    if(!connection)return undefined;
    let ca;
    try{ca=readCa();}catch{throw Error('SAAS_CONTROL_RDS_CA_UNAVAILABLE');}
    database=createRdsPostgresDatabase(openPool(rdsControlPoolOptions(connection,ca)));
    return database;
  };
}

export function createSaasControlDatabaseBinding(environment,dependencies){
  return createRdsDatabaseBinding(()=>readRdsControlDatabaseEnvironment(environment),dependencies);
}

export function createSandboxPurchaseWebhookDatabaseBinding(environment,dependencies){
  return createRdsDatabaseBinding(()=>{
    if(environment[SAAS_CONTROL_DATABASE_MODE]!==RDS_CONTROL_DATABASE_MODE||environment.TECHLONG_SANDBOX_FIRST_PURCHASE!=='true')return null;
    if(!readSandboxPurchaseConfiguration(environment))throw Error('SAAS_CONTROL_RDS_WEBHOOK_BINDING_INVALID');
    return readRdsControlDatabaseTarget(environment,SANDBOX_PURCHASE_WEBHOOK_URL);
  },dependencies);
}
