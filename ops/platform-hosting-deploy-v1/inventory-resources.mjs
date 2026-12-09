import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  boundIdentity, createAwsRequest, deletionPreviewRequest, isEntryPoint, printCli,
  readAwsIdentity, requireState, writeNew,
} from './permanent-cli.mjs'
import { indexReviewedResources, isResourceInventoryRegion } from './resource-review-selection.mjs'

const command = 'node --experimental-strip-types ops/platform-hosting-deploy-v1/inventory-resources.mjs'
const evidenceName = 'inventory-evidence.json'
const reviewName = 'aws-residual-review.md'

function optionsFor(argv) {
  const [mode, ...argumentsList] = argv
  requireState(mode === 'scan' || mode === 'render', 'INVENTORY_USE_SCAN_OR_RENDER')
  const required = mode === 'scan' ? ['--account', '--profile', '--principal', '--regions', '--out'] : ['--inventory', '--out']
  const allowed = [...required, '--notes', '--timezone']
  const options = {}
  for (let index = 0; index < argumentsList.length; index += 2) {
    const [key, value] = argumentsList.slice(index, index + 2)
    requireState(allowed.includes(key) && value && !value.startsWith('--') && !Object.hasOwn(options, key),
      'INVALID_INVENTORY_ARGUMENT')
    options[key] = value
  }
  requireState(required.every(key => options[key]), 'INVENTORY_SCOPE_AND_OUTPUT_REQUIRED')
  return { mode, options }
}

function scanScope(options) {
  const account = options['--account']
  const profile = options['--profile']
  const principalArn = options['--principal']
  const regions = options['--regions'].split(',').map(region => region.trim())
  requireState(/^\d{12}$/.test(account) && /^[A-Za-z0-9_.-]+$/.test(profile) &&
    new RegExp('^arn:aws:iam::' + account + ':(?:user|role)/[A-Za-z0-9+=,.@_/-]+$').test(principalArn) &&
    regions.every(isResourceInventoryRegion) && new Set(regions).size === regions.length, 'INVALID_INVENTORY_AWS_SCOPE')
  return { account, profile, principalArn, regions }
}

async function checkNewOutput(file) {
  try {
    await lstat(file)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  throw new Error('INVENTORY_OUTPUT_ALREADY_EXISTS')
}

export async function inventoryResourcesMain(argv = process.argv.slice(2), { makeRequest = createAwsRequest } = {}) {
  if (!argv.length || argv.length === 1 && argv[0] === '--help') {
    return { usage: [
      command + ' scan --profile <profile> --account <id> --principal <IAM ARN> --regions <comma-separated> --out <new-folder>',
      command + ' render --inventory <evidence.json> --out <new-folder>',
    ], optional: ['--notes <notes.json>', '--timezone <IANA time zone>'], artifacts: [evidenceName, reviewName] }
  }
  const { mode, options } = optionsFor(argv)
  const directory = resolve(options['--out'])
  const outputs = { evidence: join(directory, evidenceName), review: join(directory, reviewName) }
  const [notes] = await Promise.all([
    options['--notes'] && readFile(options['--notes'], 'utf8').then(JSON.parse),
    ...Object.values(outputs).map(checkNewOutput),
  ])
  const timeZone = options['--timezone'] ?? 'America/Winnipeg'
  try {
    new Intl.DateTimeFormat('en', { timeZone })
  } catch {
    throw new Error('INVALID_INVENTORY_TIMEZONE')
  }
  const { renderResourceReview } = await import('./resource-inventory-review.mjs')
  let evidence
  if (mode === 'scan') {
    const scope = scanScope(options)
    const request = deletionPreviewRequest(makeRequest({ profile: scope.profile, region: scope.regions[0] }), {})
    boundIdentity(scope, await readAwsIdentity(request))
    const { collectResourceInventory } = await import('./resource-inventory-collect.mjs')
    evidence = await collectResourceInventory({ ...scope, request })
  } else {
    evidence = JSON.parse(await readFile(options['--inventory'], 'utf8'))
  }
  const review = renderResourceReview(evidence, { notes, timeZone, evidenceLink: evidenceName })
  await mkdir(directory, { recursive: true })
  await writeNew(outputs.evidence, evidence)
  await writeFile(outputs.review, review, { encoding: 'utf8', flag: 'wx' })
  const unconfirmedChecks = evidence.checks.filter(check => check.state === 'unconfirmed').length
  return {
    outcome: unconfirmedChecks ? 'INVENTORY_REVIEW_PARTIAL' : 'INVENTORY_REVIEW_READY',
    mode, account: evidence.account, regions: evidence.regions, reviewItems: indexReviewedResources(evidence).size,
    unconfirmedChecks, ...outputs,
  }
}

if (isEntryPoint(import.meta.url)) await printCli(() => inventoryResourcesMain())
