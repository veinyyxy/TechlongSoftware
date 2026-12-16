import {readFileSync} from 'node:fs';
import pg from 'pg';
import {createRdsPostgresDatabase,readRdsControlDatabaseEnvironment,readRdsControlDatabaseTarget,RDS_CONTROL_DATABASE_MODE,
  rdsControlPoolOptions,SAAS_CONTROL_DATABASE_MODE} from '../../db/postgres-rds.ts';
import {readSandboxPurchaseConfiguration,SANDBOX_PURCHASE_WEBHOOK_URL} from '../../lib/purchases/sandbox-first-purchase-config.ts';
import {checkRdsCaBytes} from './rds-ca.mjs';
import {readPortablePurchaseMode} from './contract.mjs';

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

function createRdsDatabaseBinding(environment,readConnection,{readCa=readCaBundle,openPool=createPool}={}){
  let database;
  return ()=>{
    if(database)return database;
    const connection=readConnection();
    if(!connection)return undefined;
    let ca;
    try{ca=readCa(environment);}catch{throw Error('SAAS_CONTROL_RDS_CA_UNAVAILABLE');}
    database=createRdsPostgresDatabase(openPool(rdsControlPoolOptions(connection,ca)));
    return database;
  };
}

export function createSaasControlDatabaseBinding(environment,dependencies){
  return createRdsDatabaseBinding(environment,()=>readRdsControlDatabaseEnvironment(environment),dependencies);
}

export function createSandboxPurchaseWebhookDatabaseBinding(environment,dependencies){
  return createRdsDatabaseBinding(environment,()=>{
    if(readPortablePurchaseMode(environment))return readRdsControlDatabaseTarget(environment,SANDBOX_PURCHASE_WEBHOOK_URL);
    if(environment[SAAS_CONTROL_DATABASE_MODE]!==RDS_CONTROL_DATABASE_MODE||environment.TECHLONG_SANDBOX_FIRST_PURCHASE!=='true')return null;
    if(!readSandboxPurchaseConfiguration(environment))throw Error('SAAS_CONTROL_RDS_WEBHOOK_BINDING_INVALID');
    return readRdsControlDatabaseTarget(environment,SANDBOX_PURCHASE_WEBHOOK_URL);
  },dependencies);
}
