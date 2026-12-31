// Build-only alias for cloudflare:workers in the isolated Node candidate.
// The original Workers code and cloud execution closure are not modified.
import {CLOSED_BINDINGS,readPortablePurchaseMode,portablePurchaseFlag,portableStripeMode} from './contract.mjs';
import {createHostedWebReadiness,createSaasControlDatabaseBinding,createSandboxPurchaseWebhookDatabaseBinding} from './control-database.mjs';
import {createFirstOpenWebChildBinding,createFirstOpenWebReviewBinding} from './first-open-web-child.ts';
import {createTenantPaymentAuthorizationBinding} from './tenant-payment-authorization.ts';
import {createTenantTlsWebProbe} from './tenant-management-tls-probe-web.ts';
import {PUBLIC_CONTROL_BINDINGS,PRIVATE_CONTROL_BINDINGS,hostedControlBinding} from './control-runtime.mjs';
import {SANDBOX_PURCHASE_BINDINGS} from '../../lib/purchases/sandbox-first-purchase-config.ts';
import {platformStripeCheckoutFlag, platformStripeFlag, stripeCredentialNames, readPlatformStripe} from '../../lib/payments/platform-stripe-config.ts';
if(typeof window!=='undefined')throw Error('PLATFORM_HOSTING_SERVER_BINDINGS_ONLY');
const bindings={...CLOSED_BINDINGS};
const controlDb=createSaasControlDatabaseBinding(process.env);
const webhookDb=createSandboxPurchaseWebhookDatabaseBinding(process.env);
Object.defineProperty(bindings,'TECHLONG_SAAS_CONTROL_NATIVE_DB',{get:controlDb});
Object.defineProperty(bindings,'TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB',{get:webhookDb});
Object.defineProperty(bindings,'TECHLONG_PLATFORM_WEB_READY',{value:createHostedWebReadiness(process.env,controlDb,webhookDb)});
Object.defineProperty(bindings,'TECHLONG_FIRST_OPEN_WEB_CHILD',{get:createFirstOpenWebChildBinding(process.env)});
Object.defineProperty(bindings,'TECHLONG_FIRST_OPEN_WEB_REVIEW_CHECK',{get:createFirstOpenWebReviewBinding(process.env)});
Object.defineProperty(bindings,'TECHLONG_TENANT_PAYMENT_AUTHORIZATION',{get:createTenantPaymentAuthorizationBinding(process.env)});
Object.defineProperty(bindings,'TECHLONG_TENANT_TLS_WEB_PROBE',{get:()=>createTenantTlsWebProbe(process.env)});
for(const name of ['DATABASE_URL','AUTH_SESSION_DAYS','TECHLONG_PLATFORM_INGRESS','TECHLONG_PLATFORM_PUBLIC_ORIGIN',
  'TECHLONG_SAAS_CONTROL_DATABASE_MODE','TECHLONG_SAAS_CONTROL_RDS_HOST','TECHLONG_SAAS_CONTROL_RDS_DATABASE','TECHLONG_SAAS_CONTROL_RDS_URL',
  'AWS_DEPLOYMENT_ENVIRONMENT_KEY','TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED',
  'TECHLONG_FIRST_OPEN_ENVIRONMENT_JSON','TECHLONG_FIRST_OPEN_ENVIRONMENT_SHA256',
  'AWS_REGION','AWS_EXECUTION_ENV','ECS_CONTAINER_METADATA_URI_V4','NODE_TLS_REJECT_UNAUTHORIZED','NODE_USE_ENV_PROXY',
  ...SANDBOX_PURCHASE_BINDINGS])Object.defineProperty(bindings,name,{enumerable:true,
  get:()=>process.env[name]});
for(const name of [...PUBLIC_CONTROL_BINDINGS,...PRIVATE_CONTROL_BINDINGS])Object.defineProperty(bindings,name,{enumerable:true,
  get:()=>hostedControlBinding(name)});
Object.defineProperty(bindings,portablePurchaseFlag,{get:()=>process.env[portablePurchaseFlag]});
Object.defineProperty(bindings,platformStripeFlag,{get:()=>process.env[platformStripeFlag]});
Object.defineProperty(bindings,platformStripeCheckoutFlag,{get:()=>process.env[platformStripeCheckoutFlag]});
Object.defineProperty(bindings,'TECHLONG_PLATFORM_STRIPE_CONFIGURATION',{get:()=>readPlatformStripe(process.env)});
for (const name of stripeCredentialNames) Object.defineProperty(bindings,name,{
  get:()=>readPlatformStripe(process.env).status==='ready'?process.env[name]:undefined,
});
for(const [name,source] of [[portableStripeMode,portableStripeMode],
  ['TECHLONG_PLATFORM_STRIPE_SECRET_KEY','STRIPE_SECRET_KEY'],['TECHLONG_PLATFORM_STRIPE_WEBHOOK_SECRET','STRIPE_WEBHOOK_SECRET']]){
  Object.defineProperty(bindings,name,{get:()=>readPortablePurchaseMode(process.env)?process.env[source]:undefined});
}
// Private controller values come only from the explicitly installed hosted capability.
export const env=Object.freeze(bindings);
