// Build-only alias for cloudflare:workers in the isolated Node candidate.
// The original Workers code and cloud execution closure are not modified.
import {CLOSED_BINDINGS} from './contract.mjs';
import {createSaasControlDatabaseBinding,createSandboxPurchaseWebhookDatabaseBinding} from './control-database.mjs';
import {createFirstOpenWebChildBinding} from './first-open-web-child.ts';
import {PUBLIC_CONTROL_BINDINGS,PRIVATE_CONTROL_BINDINGS,hostedControlBinding} from './control-runtime.mjs';
import {SANDBOX_PURCHASE_BINDINGS} from '../../lib/purchases/sandbox-first-purchase-config.ts';
if(typeof window!=='undefined')throw Error('PLATFORM_HOSTING_SERVER_BINDINGS_ONLY');
const bindings={...CLOSED_BINDINGS};
Object.defineProperty(bindings,'TECHLONG_SAAS_CONTROL_NATIVE_DB',{get:createSaasControlDatabaseBinding(process.env)});
Object.defineProperty(bindings,'TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB',{get:createSandboxPurchaseWebhookDatabaseBinding(process.env)});
Object.defineProperty(bindings,'TECHLONG_FIRST_OPEN_WEB_CHILD',{get:createFirstOpenWebChildBinding(process.env)});
for(const name of ['DATABASE_URL','AUTH_SESSION_DAYS','TECHLONG_PLATFORM_INGRESS','TECHLONG_PLATFORM_PUBLIC_ORIGIN',
  'TECHLONG_SAAS_CONTROL_DATABASE_MODE','TECHLONG_SAAS_CONTROL_RDS_HOST','TECHLONG_SAAS_CONTROL_RDS_DATABASE','TECHLONG_SAAS_CONTROL_RDS_URL',
  'AWS_REGION','AWS_EXECUTION_ENV','ECS_CONTAINER_METADATA_URI_V4','NODE_TLS_REJECT_UNAUTHORIZED','NODE_USE_ENV_PROXY',
  ...SANDBOX_PURCHASE_BINDINGS])Object.defineProperty(bindings,name,{enumerable:true,
  get:()=>process.env[name]});
for(const name of [...PUBLIC_CONTROL_BINDINGS,...PRIVATE_CONTROL_BINDINGS])Object.defineProperty(bindings,name,{enumerable:true,
  get:()=>hostedControlBinding(name)});
// No D1/R2 or general Stripe bindings. Private controller values have no env fallback here:
// only the explicitly installed, live hosted capability can supply them.
export const env=Object.freeze(bindings);
