import { hash } from '../temporary-idle/environment-cfn.mjs'
import { checkFoundationPreparationReceipt, foundationOwner } from './foundation-prepare-receipt.mjs'
import { errorCode, requireState } from './permanent-cli.mjs'
import { createPreparedNetworkDeletion } from './platform-delete-prepared-network.mjs'
import { createPreparedBaseDeletion } from './platform-delete-prepared-base.mjs'
import { stripeSecretName, targetSecretPin } from './permanent-target.mjs'

const ownerTag = 'techlong:foundation-owner'
const globalRegion = 'us-east-1'
const names = { hostedZone: 'hosted-zone', certificate: 'certificate', trustStore: 'trust-store', rdsCa: 'secret',
  vpc: 'vpc', internetGateway: 'internet-gateway',
  stripeApiTest: 'secret', stripeApiLive: 'secret', stripeWebhookTest: 'secret', stripeWebhookLive: 'secret' }
const networkKeys = ['vpc', 'internetGateway']
const attachmentKey = 'gatewayAttachment'
const absent = { state: 'absent' }
const present = (details = {}) => ({ state: 'present', ...details })
const name = value => typeof value === 'string' ? value.toLowerCase().replace(/\.$/, '') : ''
const notFound = (error, code) => typeof code === 'string' && [code, code + 'Exception'].includes(error.providerCode)
const presentTags = (tags, owner) => Array.isArray(tags) && tags.filter(tag => tag.Key === ownerTag).length === 1 &&
  tags.some(tag => tag.Key === ownerTag && tag.Value === owner)
const recordKey = record => `${name(record.Name)}:${record.Type}`
const exactValidation = (record, row) => name(row?.Name) === name(record.Name) && row.Type === 'CNAME' &&
  name(row.Value) === name(record.ResourceRecords[0].Value)

function validationRecord(record, zoneName, certificate) {
  const recordName = name(record?.name)
  const value = name(record?.value)
  const valid = /^_[a-z0-9-]+(?:\.[a-z0-9-]+)+$/
  requireState(record?.type === 'CNAME' && valid.test(recordName) && valid.test(value) &&
    recordName.endsWith('.' + zoneName) && value.endsWith('.acm-validations.aws') &&
    certificate.records?.some(row => name(row.Name ?? row.name) === recordName &&
      (row.Type ?? row.type) === 'CNAME' && name(row.ResourceRecords?.[0]?.Value ?? row.Value ?? row.value) === value),
  'FOUNDATION_PREPARED_DNS_RECEIPT_INVALID')
  return { Name: recordName + '.', Type: 'CNAME', TTL: 300, ResourceRecords: [{ Value: value + '.' }] }
}

export function createPreparedFoundationDeletion({ receipt, target, request, creationEvidence }) {
  if (!receipt) return null
  const { scope, edge } = target
  const owner = foundationOwner(scope)
  const { resources } = checkFoundationPreparationReceipt(receipt, target)
  const base = createPreparedBaseDeletion({ receipt, target, request, creationEvidence })
  const createdHere = key => creationEvidence === undefined || Boolean(creationEvidence[key])
  const keys = Object.keys(names).filter(key => resources[key])
  const created = resources.certificate.createdValidationRecords ?? []
  requireState(Array.isArray(created) && (!created.length || Array.isArray(resources.certificate.records)),
    'FOUNDATION_PREPARED_DNS_RECEIPT_INVALID')
  const records = created.map(record => validationRecord(record, edge.zoneName, resources.certificate))
  requireState(new Set(records.map(recordKey)).size === records.length, 'FOUNDATION_PREPARED_DNS_RECEIPT_INVALID')

  async function pages(service, action, first, rows, next) {
    const collected = []
    const seen = new Set()
    for (let input = first; input;) {
      const response = await request(service, action, input, scope.region)
      requireState(Array.isArray(response[rows]), 'FOUNDATION_PREPARED_INVENTORY_UNCONFIRMED')
      collected.push(...response[rows])
      input = next(response)
      if (input) {
        requireState(seen.size < 199 && !seen.has(hash(input)), 'FOUNDATION_PREPARED_INVENTORY_UNCONFIRMED')
        seen.add(hash(input))
        input = { ...first, ...input }
      }
    }
    return collected
  }

  const network = createPreparedNetworkDeletion({ resources, target, owner, request, pages })

  async function probe(key) {
    const { id, ownership } = resources[key]
    const own = ownership === 'exclusive'
    const read = (service, action, input) => request(service, action, input, scope.region)
    const verifyTags = tags => requireState(!own || presentTags(tags, owner), 'FOUNDATION_PREPARED_OWNERSHIP_CHANGED')
    let identityRead = false
    try {
      if (networkKeys.includes(key)) return await network.probe(key)
      if (key === 'hostedZone') {
        const { HostedZone } = await read('route53', 'get-hosted-zone', { Id: id })
        identityRead = true
        requireState(HostedZone?.Id === '/hostedzone/' + id && name(HostedZone.Name) === edge.zoneName &&
          HostedZone.Config?.PrivateZone === false && (!own || HostedZone.CallerReference === 'techlong-foundation-' + owner),
        'FOUNDATION_PREPARED_ZONE_IDENTITY_CHANGED')
        if (!own) return present()
        const { ResourceTagSet } = await read('route53', 'list-tags-for-resource', { ResourceType: 'hostedzone', ResourceId: id })
        requireState(ResourceTagSet?.ResourceId === id, 'FOUNDATION_PREPARED_ZONE_IDENTITY_CHANGED')
        verifyTags(ResourceTagSet.Tags)
        const list = await pages('route53', 'list-resource-record-sets', { HostedZoneId: id }, 'ResourceRecordSets', response => {
          if (!response.IsTruncated) return null
          requireState(response.NextRecordName && response.NextRecordType, 'FOUNDATION_PREPARED_INVENTORY_UNCONFIRMED')
          return { StartRecordName: response.NextRecordName, StartRecordType: response.NextRecordType,
            ...(response.NextRecordIdentifier && { StartRecordIdentifier: response.NextRecordIdentifier }) }
        })
        return present({ records: list.filter(record => !(name(record.Name) === edge.zoneName && ['NS', 'SOA'].includes(record.Type))) })
      }
      if (key === 'certificate') {
        const { Certificate } = await read('acm', 'describe-certificate', { CertificateArn: id })
        identityRead = true
        requireState(Certificate?.CertificateArn === id, 'FOUNDATION_PREPARED_CERTIFICATE_IDENTITY_CHANGED')
        if (!own) return present()
        const { Tags } = await read('acm', 'list-tags-for-certificate', { CertificateArn: id })
        verifyTags(Tags)
        requireState(Array.isArray(Certificate.InUseBy) && Certificate.InUseBy.every(arn => typeof arn === 'string'),
          'FOUNDATION_PREPARED_CONSUMERS_UNCONFIRMED')
        return present({ references: Certificate.InUseBy, validation: (Certificate.DomainValidationOptions ?? [])
          .map(option => option.ResourceRecord).filter(Boolean) })
      }
      if (key === 'trustStore') {
        const { TrustStores } = await read('elbv2', 'describe-trust-stores', { TrustStoreArns: [id] })
        identityRead = true
        requireState(TrustStores?.length === 1 && TrustStores[0].TrustStoreArn === id, 'FOUNDATION_PREPARED_TRUST_IDENTITY_CHANGED')
        if (!own) return present()
        const { TagDescriptions } = await read('elbv2', 'describe-tags', { ResourceArns: [id] })
        requireState(TagDescriptions?.length === 1 && TagDescriptions[0].ResourceArn === id, 'FOUNDATION_PREPARED_TRUST_IDENTITY_CHANGED')
        verifyTags(TagDescriptions[0].Tags)
        const associations = await pages('elbv2', 'describe-trust-store-associations', { TrustStoreArn: id },
          'TrustStoreAssociations', response => response.NextMarker ? { Marker: response.NextMarker } : null)
        requireState(associations.every(association => typeof association.ResourceArn === 'string'),
          'FOUNDATION_PREPARED_CONSUMERS_UNCONFIRMED')
        return present({ references: associations.map(association => association.ResourceArn) })
      }
      const secret = await read('secretsmanager', 'describe-secret', { SecretId: id })
      requireState(secret.ARN === id && Array.isArray(secret.VersionIdsToStages?.[resources[key].versionId]),
        'FOUNDATION_PREPARED_CA_IDENTITY_CHANGED')
      if (key === 'rdsCa' && creationEvidence?.rdsCa && !secret.DeletedDate) requireState(
        secret.VersionIdsToStages[resources.rdsCa.versionId].includes('AWSCURRENT') && Object.keys(secret.VersionIdsToStages).length === 1,
      'FOUNDATION_PREPARED_CA_VERSION_CHANGED')
      if (key !== 'rdsCa') {
        const { arn, jsonKey, versionId, kmsKeyArn, creationApproval } = resources[key]
        targetSecretPin(scope, { arn, jsonKey, versionId, ...(kmsKeyArn && { kmsKeyArn }) })
        const mode = key.endsWith('Test') ? 'test' : 'live'
        const purpose = key.startsWith('stripeApi') ? 'secretKey' : 'webhookSecret'
        const tags = Object.fromEntries((secret.Tags ?? []).map(tag => [tag.Key, tag.Value]))
        requireState(id === arn && tags['techlong:stripe-purpose'] === purpose && tags['techlong:stripe-mode'] === mode &&
          (!own || secret.Name === stripeSecretName(target, purpose, mode) &&
            tags['techlong:foundation-prepare-approval'] === creationApproval) &&
          !secret.OwningService && !secret.PrimaryRegion && !secret.ReplicationStatus?.length, 'FOUNDATION_PREPARED_STRIPE_SECRET_SCOPE')
      }
      verifyTags(secret.Tags)
      return secret.DeletedDate ? { state: 'pending', reconcileAfter: secret.DeletedDate } : present()
    } catch (error) {
      const missing = { hostedZone: 'NoSuchHostedZone', certificate: 'ResourceNotFound', trustStore: 'TrustStoreNotFound',
        rdsCa: 'ResourceNotFound' }
      if (!identityRead && notFound(error, names[key] === 'secret' ? 'ResourceNotFound' : missing[key])) return absent
      return { state: 'unknown', code: errorCode(error) }
    }
  }

  function object(key, action, after = [], reason) {
    const { id, ownership } = resources[key]
    return { id: 'prepared-foundation:' + key, kind: names[key], physicalId: id,
      region: key === 'hostedZone' ? globalRegion : scope.region, action,
      ownership: ownership === 'shared' ? 'shared-association' : 'exclusive', after, consumers: [],
      evidence: ['foundation-preparation:' + hash([owner, key, id])],
      data: { preparedFoundation: key, ...(key === 'hostedZone' && { hostedZoneId: id, zoneName: edge.zoneName + '.' }) },
      ...(reason && { observation: { disposition: reason } }),
    }
  }

  function recordObject(record, after) {
    const zoneId = resources.hostedZone.id
    return { id: 'prepared-foundation:dns:' + hash(record), kind: 'dns-record', region: globalRegion,
      physicalId: [zoneId, record.Name, record.Type].join('/'), action: 'detach', ownership: 'exclusive', after, consumers: [],
      evidence: ['foundation-preparation:' + hash([owner, record])],
      data: { preparedFoundation: 'validationRecord', hostedZoneId: zoneId, zoneName: edge.zoneName + '.', resourceRecordSet: record },
    }
  }

  function attachmentObject(after) {
    const physicalId = resources.internetGateway.id + '/' + resources.vpc.id
    return { id: 'prepared-foundation:' + attachmentKey, kind: 'internet-gateway-attachment', region: scope.region,
      physicalId, action: 'detach', ownership: 'exclusive', after, consumers: [],
      evidence: ['foundation-preparation:' + hash([owner, physicalId])], data: { preparedFoundation: attachmentKey } }
  }

  async function appendNetwork(prepared, attachments, inventory, observations, stackIds, owned) {
    const shared = network.eligible.length !== 2 || !networkKeys.every(createdHere) || target.network.applicationRouteTableId ||
      Object.keys(target.network.gatewayEndpoints ?? {}).length > 0
    let foreign = []
    let dependencies = []
    let unconfirmed = observations.vpc.state === 'unknown' || observations.internetGateway.state === 'unknown'
    const ownedSubnetIds = owned.filter(item => item.kind === 'subnet').map(item => item.physicalId)
    if ((!shared || ownedSubnetIds.length) && observations.vpc.state === 'present') {
      try {
        dependencies = (await Promise.all([shared ? [] : network.dependencies(), network.subnetConsumers(ownedSubnetIds)])).flat()
        foreign = dependencies.filter(row => !owned.some(item => item.kind === row.kind && item.physicalId === row.physicalId))
        const ownedGroupIds = owned.filter(item => item.kind === 'security-group').map(item => item.physicalId)
        for (const row of foreign.filter(row => row.subnetIds?.some(id => ownedSubnetIds.includes(id)) ||
          row.groupIds?.some(id => ownedGroupIds.includes(id)))) {
          inventory.blockers.push({ id: row.kind + ':' + row.physicalId, code: 'FOUNDATION_PREPARED_SUBNET_EXTERNAL_CONSUMER' })
        }
      } catch (error) {
        unconfirmed = true
        inventory.blockers.push({ id: 'prepared-foundation:network-consumers', code: errorCode(error) })
      }
    }
    const deletable = !shared && !unconfirmed && foreign.length === 0
    const reason = shared ? 'EXTERNAL_SHARED_RESOURCE' : unconfirmed ? 'UNCONFIRMED_NETWORK_CONSUMERS' :
      foreign.length ? 'EXTERNAL_NETWORK_CONSUMER' : undefined
    const vpcConsumers = owned.filter(item => dependencies.some(row => item.kind === row.kind && item.physicalId === row.physicalId))
    const after = [...new Set([...stackIds, ...vpcConsumers.map(item => item.id)])].sort()
    const attachment = attachmentObject(after)
    if (deletable) attachments.push(attachment)
    prepared.push(object('internetGateway', deletable ? 'delete' : 'retain', deletable ? [...after, attachment.id] : [], reason))
    prepared.push(object('vpc', deletable ? 'delete' : 'retain', deletable ? [...after, 'prepared-foundation:internetGateway'] : [], reason))
    if (foreign.length) {
      inventory.coverage.preparedNetworkExternalConsumers = foreign.map(({ kind, physicalId }) => ({ kind, physicalId }))
        .sort((a, b) => `${a.kind}/${a.physicalId}`.localeCompare(`${b.kind}/${b.physicalId}`))
    }
  }

  async function append(inventory, previousObjects = []) {
    const ownedStacks = inventory.objects.filter(item => item.kind === 'stack' && item.action === 'delete' &&
      Object.values(target.stackIds).includes(item.physicalId))
    const stackIds = ownedStacks.map(item => item.id)
    const owned = inventory.objects.filter(item => ['stack-member', 'delete', 'detach'].includes(item.action) &&
      item.ownership === 'exclusive' && (Object.values(target.stackIds).includes(item.data?.stackId) ||
        creationEvidence && item.kind === 'network-interface' && item.data?.providerRelease))
    const observations = Object.fromEntries(await Promise.all(keys.map(async key => [key, await probe(key)])))
    for (const [key, observation] of Object.entries(observations)) {
      if (observation.state === 'unknown') inventory.blockers.push({ id: 'prepared-foundation:' + key, code: observation.code })
    }
    const prepared = []
    for (const key of ['certificate', 'trustStore'].filter(key => resources[key])) {
      const resource = resources[key]
      const row = observations[key]
      const refs = owned.filter(item => key === 'certificate' ? item.kind === 'load-balancer' : item.kind === 'listener')
      const foreign = row.references?.some(arn => !refs.some(item => item.physicalId === arn))
      const deletable = resource.ownership === 'exclusive' && createdHere(key) && !foreign
      prepared.push(object(key, deletable ? 'delete' : 'retain', deletable ? stackIds : [],
        foreign ? 'EXTERNAL_CONSUMER' : (deletable ? undefined : 'EXTERNAL_SHARED_RESOURCE')))
    }
    const exactStackRecords = owned.filter(item => item.kind === 'dns-record' &&
      item.data?.zoneId === resources.hostedZone.id).map(item => item.data.resourceRecordSet)
    const certificate = observations.certificate
    const liveValidation = certificate.state === 'present' && prepared[0].action === 'delete'
    const priorValidation = certificate.state === 'absent' && previousObjects.some(item =>
      item.id === prepared[0].id && item.physicalId === resources.certificate.id && item.action === 'delete')
    const removableRecords = records.filter(record => liveValidation ? certificate.validation?.some(row => exactValidation(record, row)) :
      priorValidation && previousObjects.some(item => item.id === recordObject(record, []).id &&
        hash(item.data?.resourceRecordSet ?? null) === hash(record) && item.after.includes(prepared[0].id)))
    const allowed = new Set([...exactStackRecords, ...removableRecords].map(hash))
    const external = observations.hostedZone.records?.some(record => !allowed.has(hash(record)))
    const zoneDeletion = resources.hostedZone.ownership === 'exclusive' && createdHere('hostedZone') && !external
    const dns = zoneDeletion ? removableRecords.map(record => recordObject(record, [prepared[0].id])) : []
    prepared.push(object('hostedZone', zoneDeletion ? 'delete' : 'retain',
      zoneDeletion ? [...stackIds, ...dns.map(item => item.id)] : [],
      external ? 'EXTERNAL_DNS_RECORDS' : (zoneDeletion ? undefined : 'EXTERNAL_SHARED_RESOURCE')))
    // Secret consumers can be outside the stack. Only a proven creation, exact
    // version, no resource policy and a verified execution-role retirement can
    // authorize this separate deletion.
    for (const key of keys.filter(key => names[key] === 'secret')) {
      let retire = false
      if (creationEvidence?.[key] && resources[key].ownership === 'exclusive' && base) {
        if (observations[key].state === 'absent' || observations[key].state === 'pending') {
          retire = previousObjects.some(item => item.id === 'prepared-foundation:' + key && item.action === 'delete') ||
            observations[key].state === 'pending'
        } else try {
          const response = await request('secretsmanager', 'get-resource-policy', { SecretId: resources[key].id }, scope.region)
          retire = !response.ResourcePolicy && await base.canRetireWebRole(owned, resources[key].id)
        } catch (error) { inventory.blockers.push({ id: 'prepared-foundation:' + key, code: errorCode(error) }) }
      }
      const roleAfter = retire && (await base.observeWebRole()).state !== 'absent' ? ['prepared-foundation-base:webExecutionRole'] : []
      prepared.push(object(key, retire ? 'delete' : 'retain', retire ? [...stackIds, ...roleAfter] : [], retire ? undefined :
        creationEvidence && !creationEvidence[key] ? 'CREATION_EVIDENCE_MISSING' : 'SECRET_CONSUMERS_NOT_ENUMERABLE'))
    }
    const attachments = []
    if (network) await appendNetwork(prepared, attachments, inventory, observations, stackIds, owned)
    for (const item of [...prepared, ...dns, ...attachments]) {
      if (creationEvidence && observations[item.data.preparedFoundation]?.state === 'absent' &&
        !previousObjects.some(previous => previous.id === item.id)) continue
      if (creationEvidence && item.data.preparedFoundation === attachmentKey && observations.internetGateway.state === 'absent' &&
        !previousObjects.some(previous => previous.id === item.id)) continue
      requireState(!inventory.objects.some(other => other.region === item.region && other.physicalId === item.physicalId),
        'FOUNDATION_PREPARED_DUPLICATE_DELETE_CLAIM')
      inventory.objects.push(item)
    }
    if (inventory.blockers.some(item => item.blocking !== false)) inventory.coverage.complete = false
    inventory.coverage.preparedFoundation = prepared.map(({ id, kind, physicalId, action, ownership, observation }) =>
      ({ id, kind, physicalId, action, ownership, ...(observation && { reason: observation.disposition }) }))
    if (base) await base.append(inventory, previousObjects)
    if (creationEvidence) {
      const ids = new Set(inventory.objects.map(item => item.id))
      for (const item of inventory.objects.filter(item => item.data?.preparedFoundation)) {
        item.after = item.after.filter(id => ids.has(id))
      }
    }
  }

  function checkedKey(item) {
    const key = item.data.preparedFoundation
    if (key === 'validationRecord') {
      requireState(resources.hostedZone.ownership === 'exclusive' && resources.certificate.ownership === 'exclusive' &&
        records.some(record => hash(record) === hash(item.data.resourceRecordSet) && recordObject(record, []).id === item.id),
      'FOUNDATION_PREPARED_DNS_RECEIPT_INVALID')
    } else if (key === attachmentKey) {
      const expected = network && attachmentObject([])
      requireState(expected && network.eligible.length === 2 && item.id === expected.id && item.kind === expected.kind &&
        item.physicalId === expected.physicalId && item.action === expected.action, 'FOUNDATION_PREPARED_RECEIPT_SCOPE_MISMATCH')
    } else {
      requireState(Object.hasOwn(names, key) && item.id === 'prepared-foundation:' + key &&
        item.kind === names[key] && item.physicalId === resources[key]?.id &&
        (item.action === 'retain' || createdHere(key) && (names[key] !== 'secret' || Boolean(creationEvidence?.[key])) && resources[key].ownership === 'exclusive' &&
         (!networkKeys.includes(key) || network.eligible.length === 2)),
      'FOUNDATION_PREPARED_RECEIPT_SCOPE_MISMATCH')
    }
    return key
  }

  async function observe(item) {
    if (base?.isPrepared(item)) return base.observe(item)
    const key = checkedKey(item)
    if (key === attachmentKey) {
      const gateway = await probe('internetGateway')
      return gateway.state === 'absent' || gateway.state === 'present' && !gateway.attached ? { state: 'detached' } : gateway
    }
    if (key !== 'validationRecord') {
      const result = await probe(key)
      return result.state === 'present' ? present({ ...(result.records && { recordCount: result.records.length }),
        ...(result.references && { references: result.references }) }) : result
    }
    const zone = await probe('hostedZone')
    if (zone.state === 'absent') return { state: 'detached' }
    if (zone.state !== 'present') return zone
    const same = zone.records.filter(record => recordKey(record) === recordKey(item.data.resourceRecordSet))
    if (same.length === 0) return { state: 'detached' }
    return same.length === 1 && hash(same[0]) === hash(item.data.resourceRecordSet) ? present() :
      { state: 'unknown', code: 'FOUNDATION_PREPARED_DNS_RECORD_CHANGED' }
  }

  async function guardRemove(item) {
    const key = checkedKey(item)
    const observation = key === 'validationRecord' ? await observe(item) : await probe(key)
    requireState(observation.state === 'present', observation.code ?? 'FOUNDATION_PREPARED_SCOPE_UNCONFIRMED')
    if (key === 'certificate' || key === 'trustStore') requireState(observation.references.length === 0,
      'FOUNDATION_PREPARED_EXTERNAL_CONSUMER')
    if (key === 'hostedZone') requireState(observation.records.length === 0, 'FOUNDATION_PREPARED_ZONE_NOT_EMPTY')
    if (key === 'validationRecord') {
      requireState((await probe('certificate')).state === 'absent', 'FOUNDATION_PREPARED_CERTIFICATE_STILL_EXISTS')
      const zone = await probe('hostedZone')
      requireState(zone.state === 'present' && zone.records.every(row => records.some(record => hash(row) === hash(record))),
        'FOUNDATION_PREPARED_ZONE_HAS_EXTERNAL_RECORDS')
    }
  }

  return { append, observe, guardRemove,
    isPrepared: item => Object.hasOwn(item.data ?? {}, 'preparedFoundation') || base?.isPrepared(item),
    handlesRemoval: item => base?.handlesRemoval(item) ||
      names[item.data?.preparedFoundation] === 'secret' && item.action === 'delete' && Boolean(creationEvidence?.[item.data.preparedFoundation]) ||
      network && [...networkKeys, attachmentKey].includes(item.data?.preparedFoundation),
    async remove(item, options) {
      if (base?.isPrepared(item)) return base.remove(item, options)
      const key = checkedKey(item)
      if (names[key] === 'secret') {
        await guardRemove(item)
        requireState(await base.canRetireWebRole([], item.physicalId) && (await base.observeWebRole()).state === 'absent', 'FOUNDATION_PREPARED_CA_ROLE_STILL_PRESENT')
        const policy = await request('secretsmanager', 'get-resource-policy', { SecretId: item.physicalId }, scope.region)
        requireState(!policy.ResourcePolicy, 'FOUNDATION_PREPARED_CA_EXTERNAL_ACCESS')
        const input = { SecretId: item.physicalId, RecoveryWindowInDays: 7 }
        return options.writeOnce(item.id, input, () => request('secretsmanager', 'delete-secret', input, scope.region))
      }
      return network.remove(item, options)
    },
    exclusiveChecks: [...keys.filter(key => names[key] !== 'secret' && resources[key].ownership === 'exclusive' &&
      (!networkKeys.includes(key) || network.eligible.length === 2)), ...(base?.exclusiveChecks ?? [])],
  }
}
