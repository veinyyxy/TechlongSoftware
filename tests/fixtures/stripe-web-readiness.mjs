import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const file = fileURLToPath(import.meta.url)
const exec = promisify(execFile)
const web = 'techlong_platform_web_acceptance_v1'
const webhook = 'techlong_sandbox_first_purchase_webhook'

export function readinessEnvironment(host = 'review-pg.synthetic.ca-central-1.rds.amazonaws.com') {
  const login = (role, database = 'techlong_control') => `postgresql://${role}:synthetic-${role}@${host}/${database}?sslmode=verify-full`
  return { AWS_REGION: 'ca-central-1', AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE',
    ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/offline-readiness',
    TECHLONG_PLATFORM_INGRESS: 'alb-https-v1', TECHLONG_PLATFORM_PUBLIC_ORIGIN: 'https://console.synthetic.example.org',
    TECHLONG_PLATFORM_WEB_READINESS: 'v1', TECHLONG_PLATFORM_STRIPE_ENABLED: 'true', TECHLONG_PLATFORM_STRIPE_MODE: 'test',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_synthetic_readiness', STRIPE_SECRET_KEY: 'rk_test_synthetic_readiness',
    STRIPE_WEBHOOK_SECRET: 'whsec_synthetic_readiness', TECHLONG_SAAS_CONTROL_DATABASE_MODE: 'rds-postgresql',
    TECHLONG_SAAS_CONTROL_RDS_HOST: host, TECHLONG_SAAS_CONTROL_RDS_DATABASE: 'techlong_control',
    TECHLONG_SAAS_CONTROL_RDS_URL: login(web), TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB: login(webhook) }
}

export async function observeWebReadiness(environment, databaseFault) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|SystemRoot|WINDIR|TEMP|TMP)$/i.test(name)))
  const { stdout } = await exec(process.execPath, ['--experimental-strip-types', file, '--fixture'], {
    env: { ...env, READINESS_MODEL: JSON.stringify({ environment, databaseFault }) }, windowsHide: true, timeout: 12_000,
  })
  return JSON.parse(stdout.trim().split(/\r?\n/).at(-1))
}

if (process.argv[1] === file && process.argv[2] === '--fixture') {
  const { environment, databaseFault } = JSON.parse(process.env.READINESS_MODEL)
  Object.assign(process.env, environment)
  // The model supplies the certificate bytes already mounted in the image.
  const region = environment.AWS_REGION
  const pem = new URL(region === 'ca-central-1' ? '../../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt' : './platform-foundation-eu-west-1-test-ca.crt', import.meta.url)
  process.env.TECHLONG_PLATFORM_RDS_CA_PEM = readFileSync(pem, 'utf8')
  if (!process.env.TECHLONG_PLATFORM_RDS_CA_SHA256) {
    const { createHash } = await import('node:crypto')
    process.env.TECHLONG_PLATFORM_RDS_CA_SHA256 = createHash('sha256').update(process.env.TECHLONG_PLATFORM_RDS_CA_PEM).digest('hex')
  }
  const queries = []
  const model = Symbol.for('techlong.test.stripe-readiness')
  const listen = (server, port) => new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  const close = server => new Promise(resolve => server.close(resolve))
  const reservation = createServer()
  await listen(reservation, 0)
  process.env.PORT = String(reservation.address().port)
  await close(reservation)
  let health
  globalThis[model] = {
    async start() {
      const server = createServer(async (request, response) => {
        assert.equal(request.url, '/api/health')
        const result = await health.GET()
        response.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text())
      })
      await listen(server, 0)
      return { server }
    },
    Pool: class {
      constructor(options) {
        assert.equal(options.ssl.rejectUnauthorized, true)
        assert.equal(options.host, environment.TECHLONG_SAAS_CONTROL_RDS_HOST)
        this.role = options.user
      }
      on() {}
      async query({ text, query_timeout }) {
        assert.equal(query_timeout, 2000)
        assert.match(text, this.role === webhook ? /FROM public\.payment_webhook_events WHERE FALSE/ : /FROM public\.subscriptions WHERE FALSE/)
        queries.push(this.role === webhook ? 'billing' : 'control')
        if (databaseFault === 'timeout') await new Promise(resolve => setTimeout(resolve, 2600))
        if (databaseFault === 'query' || databaseFault === 'permissions' && this.role === webhook) {
          throw Object.assign(Error('synthetic database query failed'), { code: databaseFault === 'permissions' ? '42501' : '08006' })
        }
        return { rows: [{ role: databaseFault === 'identity' ? 'different_login' : this.role,
          database: databaseFault === 'database' ? 'different_database' : 'techlong_control', permitted: false }] }
      }
    },
  }
  registerHooks({ resolve(specifier, context, next) {
    if (specifier === 'vinext/server/prod-server') return { url: `data:text/javascript,export const startProdServer=globalThis[Symbol.for("techlong.test.stripe-readiness")].start`, shortCircuit: true }
    if (specifier === 'pg') return { url: `data:text/javascript,export const Pool=globalThis[Symbol.for("techlong.test.stripe-readiness")].Pool;export default {Pool}`, shortCircuit: true }
    if (specifier === 'cloudflare:workers') return { url: new URL('../../ops/platform-hosting-v1/bindings.mjs', import.meta.url).href, shortCircuit: true }
    if (specifier === '@/config/platform' || specifier === '@/lib/api/response') return { url: new URL('../../' + specifier.slice(2) + '.ts', import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  } })
  health = await import('../../app/api/health/route.ts')
  const { main } = await import('../../ops/platform-hosting-v1/start.mjs')
  const server = await main([])
  try {
    const response = await fetch(`http://127.0.0.1:${process.env.PORT}/api/health`, { signal: AbortSignal.timeout(4000) })
    const { data } = await response.json()
    console.log(JSON.stringify({ status: response.status, readiness: response.headers.get('x-techlong-web-readiness'), data, queries: queries.sort() }))
  } finally { await close(server) }
}
