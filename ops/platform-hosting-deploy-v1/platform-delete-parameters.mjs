import { hash } from '../temporary-idle/environment-cfn.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'

const batchLimit = 10
const parameterName = /^\/?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/
const regionName = /^[a-z]{2}(?:-[a-z]+)+-\d+$/
const parameterTypes = new Set(['String', 'StringList', 'SecureString'])
const parameterTiers = new Set(['Standard', 'Advanced', 'Intelligent-Tiering'])

function parameterTime(value) {
  return typeof value === 'number' ? Math.round(value * 1000) : Date.parse(value)
}

function parameterBatches(items) {
  requireState(Array.isArray(items) && items.length > 0, 'SSM_DELETE_SCOPE_EMPTY')
  const ids = new Set()
  const regions = new Map()
  for (const item of items) {
    const { id, kind, region, physicalId, data, ownership, action } = item
    requireState(typeof id === 'string' && id.length > 0 && !ids.has(id) && kind === 'ssm-parameter' &&
      regionName.test(region ?? '') && typeof physicalId === 'string' && physicalId.length <= 2048 && parameterName.test(physicalId) &&
      (action === undefined || action === 'delete') && (ownership === undefined || ownership === 'exclusive'),
    'SSM_DELETE_SCOPE_INVALID')
    requireState(parameterTypes.has(data?.type) && parameterTiers.has(data?.tier) &&
      Number.isFinite(parameterTime(data.lastModifiedAt)) && (data.version === undefined ||
        Number.isSafeInteger(data.version) && data.version > 0), 'SSM_PARAMETER_BASELINE_REQUIRED')
    ids.add(id)
    const byName = regions.get(region) ?? new Map()
    requireState(!byName.has(physicalId), 'SSM_DELETE_TARGET_DUPLICATE')
    byName.set(physicalId, item)
    regions.set(region, byName)
  }
  const batches = []
  for (const [region, byName] of regions) {
    const targets = [...byName.keys()].sort().map(name => byName.get(name))
    for (let index = 0; index < targets.length; index += batchLimit) {
      batches.push({ region, targets: targets.slice(index, index + batchLimit) })
    }
  }
  return batches
}

function matchesBaseline(item, metadata, account) {
  const { data, physicalId, region } = item
  const { ARN, Type, Tier, Version, LastModifiedDate } = metadata
  const expectedArn = `arn:aws:ssm:${region}:${account}:parameter${physicalId.startsWith('/') ? '' : '/'}${physicalId}`
  return (!ARN || ARN === expectedArn) && Type === data.type && Tier === data.tier &&
    Number.isSafeInteger(Version) && Version > 0 && (data.version === undefined || Version === data.version) &&
    parameterTime(LastModifiedDate) === parameterTime(data.lastModifiedAt)
}

function acknowledged(response, names) {
  const deleted = response?.DeletedParameters ?? []
  const invalid = response?.InvalidParameters ?? []
  requireState(Array.isArray(deleted) && Array.isArray(invalid), 'SSM_DELETE_RESPONSE_UNCONFIRMED')
  const overall = [...deleted, ...invalid]
  requireState(overall.length === names.length && new Set(overall).size === names.length &&
    overall.every(name => names.includes(name)), 'SSM_DELETE_RESPONSE_UNCONFIRMED')
  return { deleted, invalid }
}

export function createPlatformDeleteParameters({ scope, request }) {
  const { account } = scope
  requireState(/^\d{12}$/.test(account ?? '') && typeof request === 'function', 'SSM_DELETE_ACCOUNT_REQUIRED')

  async function readBatch({ region, targets }) {
    const names = targets.map(item => item.physicalId)
    const metadata = new Map()
    const cursors = new Set()
    let cursor
    try {
      do {
        const page = await request('ssm', 'describe-parameters', {
          ParameterFilters: [{ Key: 'Name', Option: 'Equals', Values: names }],
          ...(cursor && { NextToken: cursor }),
        }, region)
        requireState(Array.isArray(page?.Parameters), 'SSM_PARAMETER_READ_UNCONFIRMED')
        for (const row of page.Parameters) {
          requireState(names.includes(row?.Name) && !metadata.has(row.Name), 'SSM_PARAMETER_READ_OUTSIDE_SCOPE')
          metadata.set(row.Name, row)
        }
        cursor = page.NextToken
        requireState(cursor === undefined || typeof cursor === 'string' && cursor.length > 0 &&
          !cursors.has(cursor) && cursors.size < 50, 'SSM_PARAMETER_READ_INCOMPLETE')
        if (cursor) cursors.add(cursor)
      } while (cursor)
    } catch (error) {
      return targets.map(item => [item.id, { state: 'unknown', code: errorCode(error) }])
    }
    return targets.map(item => {
      const row = metadata.get(item.physicalId)
      if (!row) return [item.id, { state: 'absent' }]
      if (!matchesBaseline(item, row, account)) return [item.id, { state: 'unknown', code: 'SSM_PARAMETER_BASELINE_CHANGED' }]
      const { Type, Tier, Version, LastModifiedDate } = row
      return [item.id, { state: 'present', metadata: { Type, Tier, Version, LastModifiedDate } }]
    })
  }

  async function readAll(batches) {
    return new Map((await Promise.all(batches.map(readBatch))).flat())
  }

  async function read(items) {
    return readAll(parameterBatches(items))
  }

  async function remove(items, { writeOnce }) {
    requireState(typeof writeOnce === 'function', 'SSM_DELETE_WRITE_COORDINATION_REQUIRED')
    const groups = parameterBatches(items)
    const before = await readAll(groups)
    if ([...before.values()].some(item => item.state === 'unknown')) return { before, after: before, batches: [] }
    const batches = []
    for (const { region, targets } of groups) {
      const selected = targets.filter(item => before.get(item.id).state === 'present')
      if (!selected.length) continue
      const names = selected.map(item => item.physicalId)
      const step = { region, ids: selected.map(item => item.id), attempted: false }
      batches.push(step)
      try {
        const id = 'ssm:delete-parameters:' + hash([account, region, targets.map(item => item.physicalId)])
        const writeKeys = selected.map(item => 'ssm:parameter:' +
          hash([region, item.physicalId, parameterTime(item.data.lastModifiedAt)]))
        const response = await writeOnce(id, { Names: names }, () => {
          step.attempted = true
          return request('ssm', 'delete-parameters', { Names: names }, region)
        }, writeKeys)
        step.ack = acknowledged(response, names)
      } catch (error) {
        step.code = errorCode(error)
      }
    }
    return { before, after: batches.length ? await readAll(groups) : before, batches }
  }

  return { read, remove }
}
