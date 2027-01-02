import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { requireState } from './permanent-cli.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
export const digestBytes = value => createHash('sha256').update(value).digest('hex')
export const bootstrapSource = () => readFile(new URL('./control-init-bootstrap.mjs', import.meta.url), 'utf8')
const worker = 'ops/platform-hosting-deploy-v1/control-init-worker.mjs'

// Keep the dependency closure's source layout so the existing SQL checks can
// continue to resolve import.meta.url and validate the historical ledger.
export async function controlInitFiles({ importData = false } = {}) {
  const { build } = await import('esbuild')
  const { metafile } = await build({ absWorkingDir: root,
    entryPoints: [importData ? 'ops/platform-hosting-deploy-v1/control-import-worker.mjs' : worker], bundle: true,
    format: 'esm', platform: 'node', packages: 'external', write: false, metafile: true, logLevel: 'silent' })
  const sql = (await readdir(resolve(root, 'db/postgres-migrations'))).filter(name => /^00(?:0[1-9]|[12][0-9]|3[01])_[-a-z0-9_]+\.sql$/.test(name))
  requireState(sql.length === 31, 'CONTROL_INIT_MIGRATION_PACKAGE_CHANGED')
  const files = [...new Set([...Object.keys(metafile.inputs), 'db/postgres-schema.sql', 'ops/releases/schema.draft.sql',
    ...sql.map(name => 'db/postgres-migrations/' + name)])].sort()
  requireState(files.every(file => /^(ops|lib|db|scripts|config)\/[A-Za-z0-9_./-]+$/.test(file) && !file.split('/').includes('..') &&
    resolve(root, file).startsWith(root.endsWith(sep) ? root : root + sep)), 'CONTROL_INIT_PACKAGE_SOURCE_OUT_OF_SCOPE')
  return Object.fromEntries(await Promise.all(files.map(async file => [file, (await readFile(resolve(root, file))).toString('base64')])))
}

export function packControlInit(files, work) {
  const bytes = gzipSync(JSON.stringify({ files, work }), { level: 9 })
  requireState(bytes.length <= 2 * 1024 * 1024, 'CONTROL_INIT_PACKAGE_TOO_LARGE')
  const parts = []
  for (let i = 0; i < bytes.length; i += 180_000) parts.push(bytes.subarray(i, i + 180_000).toString('base64'))
  return { parts, sha256: digestBytes(bytes) }
}
