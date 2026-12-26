import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'

const d = JSON.parse(process.argv[1])
const timer = setTimeout(() => process.exit(124), Math.max(1, Math.min(600000, d.deadline - Date.now())))
let dir, db, sm
try {
  const dep = createRequire('/app/package.json')
  const { DynamoDBClient, GetItemCommand, PutItemCommand } = dep('@aws-sdk/client-dynamodb')
  const { SecretsManagerClient, GetSecretValueCommand } = dep('@aws-sdk/client-secrets-manager')
  const uri = process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI
  if (!/^\/v2\/credentials\/[A-Za-z0-9-]+$/.test(uri || '')) throw Error('CONTROL_INIT_TASK_CREDENTIALS')
  const credentials = async () => {
    const response = await fetch('http://169.254.170.2' + uri, { signal: AbortSignal.timeout(5000), redirect: 'error' })
    const x = await response.json()
    if (!response.ok || !x.AccessKeyId || !x.SecretAccessKey || !x.Token) throw Error('CONTROL_INIT_TASK_CREDENTIALS')
    return { accessKeyId: x.AccessKeyId, secretAccessKey: x.SecretAccessKey, sessionToken: x.Token, expiration: new Date(x.Expiration) }
  }
  const opts = { region: d.region, credentials, maxAttempts: 1, ignoreConfiguredEndpointUrls: true }
  db = new DynamoDBClient(opts)
  sm = new SecretsManagerClient(opts)
  const key = name => ({ operationKey: { S: name } })
  const emit = async (name, value) => {
    const payload = JSON.stringify({ approval: d.approval, attempt: d.attempt, value })
    if (Buffer.byteLength(payload) > 360000 || !Object.hasOwn(d.out, name)) throw Error('CONTROL_INIT_RESULT_SIZE')
    await db.send(new PutItemCommand({ TableName: d.table, Item: { ...key(d.out[name]), payload: { S: payload } },
      ConditionExpression: 'attribute_not_exists(operationKey)' }), { abortSignal: AbortSignal.timeout(12000) })
  }
  const pieces = []
  for (const name of d.parts) {
    const r = await db.send(new GetItemCommand({ TableName: d.table, Key: key(name), ConsistentRead: true }), { abortSignal: AbortSignal.timeout(12000) })
    pieces.push(Buffer.from(r.Item?.payload?.S || '', 'base64'))
  }
  const compressed = Buffer.concat(pieces)
  if (createHash('sha256').update(compressed).digest('hex') !== d.sha256) throw Error('CONTROL_INIT_PACKAGE_DIGEST')
  const { files, work } = JSON.parse(gunzipSync(compressed, { maxOutputLength: 24 * 1024 * 1024 }))
  if (work.deadline !== d.deadline) throw Error('CONTROL_INIT_DEADLINE')
  dir = await mkdtemp('/tmp/techlong-control-init-')
  await symlink('/app/node_modules', join(dir, 'node_modules'), 'dir')
  await writeFile(join(dir, 'package.json'), '{"type":"module"}', { flag: 'wx' })
  for (const [name, value] of Object.entries(files)) {
    if (!/^(ops|lib|db|scripts|config)\/[A-Za-z0-9_./-]+$/.test(name) || name.split('/').includes('..')) throw Error('CONTROL_INIT_PACKAGE_PATH')
    const dest = join(dir, name)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, Buffer.from(value, 'base64'), { flag: 'wx' })
  }
  const impl = work.operation === 'control-import' ? 'control-import-worker.mjs' : 'control-init-worker.mjs'
  const { runControlInitWorker } = await import(pathToFileURL(join(dir, 'ops/platform-hosting-deploy-v1', impl)).href)
  const result = await runControlInitWorker(work, { emit, request: (_s, _a, params) =>
    sm.send(new GetSecretValueCommand(params), { abortSignal: AbortSignal.timeout(12000) }) })
  await emit('result', result)
  if (!result.ok) process.exitCode = 2
} catch { process.exitCode = 2 }
finally {
  clearTimeout(timer)
  db?.destroy()
  sm?.destroy()
  if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
}
