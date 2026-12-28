// Node hosting candidate, not a hosted deployment-controller activation.
import { readSandboxPurchaseConfiguration, SANDBOX_PURCHASE_BINDINGS } from '../../lib/purchases/sandbox-first-purchase-config.ts';
import { isRdsControlDatabaseDeployment, readRdsControlDatabaseTarget } from '../../db/postgres-rds-target.ts';
import { readFirstOpenEnvironment } from './first-open-environment.ts';
import { platformStripeFlag, platformStripeMode, readPlatformStripe } from '../../lib/payments/platform-stripe-config.ts';
export const CLOSED_BINDINGS=Object.freeze({
  AWS_INITIALIZED_REQUESTS_ENABLED:'false',DEPLOYMENT_WORKER_ENABLED:'false',AWS_APPLY_ENABLED:'false',
  TECHLONG_PLATFORM_CONTROLLER_ENABLED:'false',TECHLONG_PLATFORM_CONTROL_LOCAL:'false',TECHLONG_PLATFORM_CONTROL_HOSTED:'false',
  TECHLONG_PLATFORM_CONTROLLER_LEASE:'',TECHLONG_PLATFORM_REQUEST_WINDOW_V6:'',
});
export const FORBIDDEN=Object.freeze(['TECHLONG_PLATFORM_CONTROLLER_PRIVATE_KEY','TECHLONG_PLATFORM_CONTROLLER_DATABASE_URL',
  'AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','AWS_SESSION_TOKEN','AWS_PROFILE','AWS_DEFAULT_PROFILE',
  'AWS_WEB_IDENTITY_TOKEN_FILE','AWS_ROLE_ARN','NODE_OPTIONS','NODE_PATH','NODE_EXTRA_CA_CERTS',
  'VINEXT_TRUSTED_HOSTS','VINEXT_TRUST_PROXY','STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET']);
export const must=(v,code)=>{if(!v)throw Error('PLATFORM_HOSTING_'+code);};
export const portablePurchaseFlag = 'TECHLONG_PLATFORM_FIRST_PURCHASE';
export const portableStripeMode = platformStripeMode;
const stripeBindingNames = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'];
export function readPortablePurchaseMode(env) {
  if (env[platformStripeFlag] !== undefined) return null;
  if (env[portablePurchaseFlag] === undefined && env[portableStripeMode] === undefined) return null;
  const mode = env[portableStripeMode];
  must(env[portablePurchaseFlag] === 'enabled-v1' && (mode === 'test' || mode === 'live') &&
    !env.TECHLONG_SANDBOX_FIRST_PURCHASE && env.TECHLONG_PLATFORM_INGRESS === 'alb-https-v1' &&
    env.TECHLONG_SAAS_CONTROL_DATABASE_MODE === 'rds-postgresql' && isRdsControlDatabaseDeployment(env) &&
    new RegExp(`^(?:sk|rk)_${mode}_[A-Za-z0-9_]{8,256}$`).test(env.STRIPE_SECRET_KEY ?? '') &&
    /^whsec_[A-Za-z0-9_]{8,256}$/.test(env.STRIPE_WEBHOOK_SECRET ?? ''), 'PORTABLE_PURCHASE_SCOPE');
  const environment = readFirstOpenEnvironment(env);
  const web = readRdsControlDatabaseTarget(env);
  const webhook = readRdsControlDatabaseTarget(env, 'TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB');
  must(env.AWS_REGION === environment.region && env.TECHLONG_PLATFORM_PUBLIC_ORIGIN === `https://${environment.platformHost}` &&
    web.host === environment.rds.host && webhook.host === web.host && web.database === 'techlong_control' &&
    web.user === 'techlong_platform_web_acceptance_v1' && webhook.user === 'techlong_sandbox_first_purchase_webhook',
    'PORTABLE_PURCHASE_SCOPE');
  return mode;
}
export const canonicalBuildEpoch=/^(?:0|[1-9][0-9]{0,10})$/;
export function assertRuntimeEnvironment(env){
  const portable = readPortablePurchaseMode(env);
  const stripeConfigured = env[platformStripeFlag] !== undefined;
  must(FORBIDDEN.every(k=>!env[k] || ((portable || stripeConfigured) && stripeBindingNames.includes(k)))&&env.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&
    !Object.keys(env).some(k=>/^AWS_ENDPOINT_URL/.test(k))&&Object.entries(CLOSED_BINDINGS).every(([k,v])=>!env[k]||env[k]===v),'CLOSED_RUNTIME_REQUIRED');
  if(env.TECHLONG_SANDBOX_FIRST_PURCHASE==='true') {
    must(readSandboxPurchaseConfiguration(env)&&
      CLOSED_BINDINGS.TECHLONG_PLATFORM_CONTROL_HOSTED===(env.TECHLONG_PLATFORM_CONTROL_HOSTED??'false'),'FIRST_PURCHASE_SCOPE');
  } else {
    must(SANDBOX_PURCHASE_BINDINGS.filter(k=>k.startsWith('TECHLONG_SANDBOX_')&&k!=='TECHLONG_SANDBOX_FIRST_PURCHASE')
      .every(k=>!env[k] || ((portable || stripeConfigured) && k==='TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB')),'FIRST_PURCHASE_DISABLED');
  }
}
export const independentStripeMode = env => {
  const stripe = readPlatformStripe(env);
  return stripe.status === 'ready' && stripe.native ? stripe.mode : null;
};
export function buildEnvironment(env){
  // Never forward DATABASE_URL, NEXT_PUBLIC_*, AWS/Git/Cloudflare or Node overrides.
  const names=new Set(['systemroot','windir','temp','tmp','localappdata','appdata','userprofile','path']);
  const epoch=env.SOURCE_DATE_EPOCH;
  must(epoch===undefined||(typeof epoch==='string'&&canonicalBuildEpoch.test(epoch)),'BUILD_SOURCE_DATE_EPOCH');
  return {...Object.fromEntries(Object.entries(env).filter(([k])=>names.has(k.toLowerCase()))),
    ...(epoch===undefined?{}:{SOURCE_DATE_EPOCH:epoch}),NODE_ENV:'production',CI:'true',GITHUB_ACTIONS:'true',...CLOSED_BINDINGS};
}
export function assertBuildChildEnvironment(env){
  const expected=buildEnvironment(env);
  must(Object.keys(env).length===Object.keys(expected).length&&Object.entries(env).every(([k,v])=>expected[k]===v),'BUILD_ENVIRONMENT');
}
export function serverOptions(args,env){
  must(args.length===0||(args.length===1&&args[0]==='--loopback'),'ARGUMENTS');assertRuntimeEnvironment(env);
  const port=env.PORT??'3000';must(/^[1-9][0-9]{0,4}$/.test(port)&&Number(port)>1023&&Number(port)<65536,'PORT');
  return {port:Number(port),host:args.length?'127.0.0.1':'0.0.0.0'};
}
