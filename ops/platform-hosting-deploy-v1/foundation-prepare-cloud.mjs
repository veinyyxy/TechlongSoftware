import { createHash, X509Certificate } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { hash } from '../temporary-idle/environment-cfn.mjs'
import { checkRdsCaBytes } from '../platform-hosting-v1/rds-ca.mjs'
import { createFoundationPrepareNetwork } from './foundation-prepare-network.mjs'
import { foundationOwner } from './foundation-prepare-receipt.mjs'
import { errorCode } from './permanent-cli.mjs'
import { foundationIdentityTags } from './foundation-bootstrap-discovery.mjs'
import { bootstrapDnsZone } from './foundation-bootstrap-target.mjs'

const ownerTag = 'techlong:foundation-owner'
const caTag = 'techlong:foundation-ca-sha256'
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const dns = value => typeof value === 'string' ? value.toLowerCase().replace(/\.$/, '') : ''
const dot = value => dns(value) + '.'
const zoneId = value => typeof value === 'string' && value.replace(/^\/hostedzone\//, '')
const unique = values => [...new Set(values)].sort()
const same = (a, b) => hash(a) === hash(b)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const sameNames = (a, b) => same(unique(a.map(dns)), unique(b.map(dns)))
const publicDns = new Resolver({ timeout: 2000, tries: 2 })

export function foundationCloudIssue(field, code, reason, solution) {
  return Object.assign(new Error(code), { issue: { field, code, reason, solution } })
}

function check(condition, field, code, reason, solution) {
  if (!condition) throw foundationCloudIssue(field, code, reason, solution)
}

function disposition(ownership, fields) {
  return { disposition: 'reuse', ownership, ...fields }
}

function absent(fields = {}) {
  return { disposition: 'create', ownership: 'exclusive', id: null, ...fields }
}

function discoveryIssue(field, error) {
  return { ...(error?.issue ?? { field, code: errorCode(error), reason: 'The resource could not be verified.',
    solution: 'Confirm the target binding and Profile permissions, then run the preview again.' }), ...(error.awsDiagnostic && { aws: error.awsDiagnostic }) }
}

function scopedCertificate(scope, arn) {
  return new RegExp(`^arn:aws:acm:${scope.region}:${scope.account}:certificate/${uuid}$`).test(arn ?? '')
}

function scopedSecret(scope, arn) {
  return new RegExp(`^arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:[A-Za-z0-9/_+=.@!-]+-[A-Za-z0-9]{6}$`).test(arn ?? '')
}

function tagsOf(tags, field) {
  check(Array.isArray(tags) && tags.every(row => typeof row?.Key === 'string' && typeof row.Value === 'string') &&
    new Set(tags.map(row => row.Key)).size === tags.length, field, 'FOUNDATION_TAG_READBACK_INVALID',
  'The service did not return an unambiguous tag inventory.', 'Read the resource tags with the target Profile.')
  return Object.fromEntries(tags.map(row => [row.Key, row.Value]))
}

function ownership(tags, owner, field, { managed = false } = {}) {
  const actual = tags[ownerTag]
  check(actual === undefined || actual === owner, field, 'FOUNDATION_RESOURCE_FOREIGN_OWNER',
    'The resource is tagged for a different environment.', 'Select a resource assigned to this environment or remove the conflicting reference from target.json.')
  return actual === owner || managed ? 'exclusive' : 'shared'
}

function verifyApproved(approved, current, field) {
  const kept = approved.id && approved.id === current.id && approved.ownership === current.ownership
  const created = approved.disposition === 'create' && (!current.id || current.ownership === 'exclusive')
  check(kept || created, field, 'FOUNDATION_RESOURCE_PLAN_DRIFT',
    'A resource no longer matches the earlier preview.', 'Generate a new preview before applying.')
}

async function boundedBytes(url, limit) {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('FOUNDATION_CA_TLS_VERIFICATION_REQUIRED')
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) })
  if (!response.ok || Number(response.headers.get('content-length')) > limit || !response.body) {
    throw Error('FOUNDATION_PUBLIC_CA_DOWNLOAD_FAILED')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw Error('FOUNDATION_PUBLIC_CA_DOWNLOAD_SIZE')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

export function loadOfficialRegionalCa(region) {
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region ?? '')) throw Error('FOUNDATION_RDS_CA_REGION')
  return boundedBytes(`https://truststore.pki.rds.amazonaws.com/${region}/${region}-bundle.pem`, 64 * 1024)
}

function safeValidationRecords(certificate, domains, zoneName, field) {
  const byName = new Map()
  const validated = new Set()
  for (const option of certificate.DomainValidationOptions ?? []) {
    const domain = dns(option.DomainName)
    if (!domains.includes(domain) || !option.ResourceRecord) continue
    const record = option.ResourceRecord
    const name = dns(record.Name)
    const domainBase = domain.replace(/^\*\./, '')
    const value = dns(record.Value)
    check(option.ValidationMethod === 'DNS' && record.Type === 'CNAME' &&
      name.split('.').slice(1).join('.') === domainBase && (domainBase === zoneName || domainBase.endsWith('.' + zoneName)) &&
      /^_[a-f0-9]{32,64}$/.test(name.split('.')[0]) &&
      /^_[a-z0-9-]{8,128}\.(?:[a-z0-9-]{1,63}\.)?acm-validations\.aws$/.test(value),
    field, 'FOUNDATION_ACM_DNS_VALIDATION_RECORD',
    'ACM returned an unexpected validation record.', 'Check that the certificate uses DNS validation for the exact target names.')
    const row = { Name: dot(name), Type: 'CNAME', TTL: 300, ResourceRecords: [{ Value: dot(value) }] }
    const previous = byName.get(name)
    check(!previous || same(previous, row), field, 'FOUNDATION_ACM_DNS_VALIDATION_CONFLICT',
      'Multiple ACM validation values target the same name.', 'Resolve the conflicting certificate requests before applying.')
    byName.set(name, row)
    validated.add(domain)
  }
  return { records: [...byName.values()].sort((a, b) => a.Name.localeCompare(b.Name)),
    recordsReady: domains.every(domain => validated.has(domain)) }
}

export function createFoundationPrepareCloud({
  request, target, prefix = target.prefix ?? target.scope.environment.slice(0, 25),
  loadRegionalCa = loadOfficialRegionalCa,
  resolveNs = hostname => publicDns.resolveNs(hostname), sleep = delay, now = Date.now,
  networkApproval, networkJournal,
  beforeWrite = async () => {}, afterWrite = async () => {},
}) {
  const { scope, edge, rds } = target
  const owner = foundationOwner(scope)
  const tags = [{ Key: ownerTag, Value: owner }]
  const callerReference = 'techlong-foundation-' + owner
  const requiredDomains = [edge.domain, '*.' + edge.tenantDomain]
  const secretName = prefix + '/foundation/rds-ca'
  const zoneField = 'edge.hostedZoneId'
  const certField = 'edge.certificateArn'
  const secretField = 'rds.ca.pin.arn'
  let regionalCa

  async function write(step, service, operation, input, recordedInput = input) {
    await beforeWrite(step, recordedInput)
    const response = await request(service, operation, input)
    await afterWrite(step, recordedInput)
    return response
  }

  async function until(read, ready, attempts = 10, interval = 1600) {
    let value
    for (let i = 0; i < attempts; i++) {
      value = await read()
      if (ready(value)) break
      if (i + 1 < attempts) await sleep(interval)
    }
    return value
  }

  async function zoneDelegation(names, zoneName) {
    const read = async hostname => {
      try { return await resolveNs(hostname) } catch (error) {
        if (!['ENODATA', 'ENOTFOUND'].includes(error.code)) throw error
        return []
      }
    }
    const actual = await read(zoneName)
    if (!Array.isArray(actual) || !sameNames(actual, names)) return false
    const descendants = new Set()
    for (const hostname of [edge.domain, edge.tenantDomain]) {
      const parts = hostname.split('.')
      while (parts.join('.') !== zoneName) { descendants.add(parts.join('.')); parts.shift() }
    }
    const observed = await Promise.all([...descendants].map(read))
    check(observed.every(servers => !servers.length || sameNames(servers, names)), zoneField,
      'FOUNDATION_HOSTED_ZONE_DESCENDANT_DELEGATED', 'A required descendant domain is delegated to another DNS authority.',
      'Choose the actual authoritative zone or coordinate DNS validation with its owner.')
    return true
  }

  async function zoneDetails(id, expectedName = edge.zoneName) {
    check(/^[A-Z0-9]{4,32}$/.test(id), zoneField, 'FOUNDATION_HOSTED_ZONE_ID',
      'Route 53 did not return a valid hosted zone ID.', 'Pin the exact public hosted zone ID.')
    const [{ HostedZone: zone, DelegationSet }, { ResourceTagSet }] = await Promise.all([
      request('route53', 'get-hosted-zone', { Id: id }),
      request('route53', 'list-tags-for-resource', { ResourceType: 'hostedzone', ResourceId: id }),
    ])
    const servers = DelegationSet?.NameServers
    check(zoneId(zone?.Id) === id && dns(zone?.Name) === expectedName && zone.Config?.PrivateZone === false &&
      Array.isArray(servers) && servers.length === 4 && unique(servers.map(dns)).length === 4 &&
      servers.every(server => /^ns-\d+\.awsdns-\d+\.(com|net|org|co\.uk)$/.test(dns(server))),
    zoneField, 'FOUNDATION_HOSTED_ZONE_MISMATCH',
    'The zone is not the target public hosted zone with a valid delegation set.', 'Choose the exact public Route 53 hosted zone.')
    const currentTags = tagsOf(ResourceTagSet?.Tags ?? [], zoneField)
    const managed = zone.CallerReference === callerReference
    const delegated = await zoneDelegation(servers, expectedName)
    return disposition(ownership(currentTags, owner, zoneField, { managed }), {
      id, name: expectedName, nameServers: servers.map(dot).sort(), delegated, callerReference: zone.CallerReference ?? null,
      needsTag: managed && currentTags[ownerTag] === undefined,
      manual: delegated ? [] : [{ field: zoneField, code: 'EXT_DNS_DELEGATION_REQUIRED', type: 'NS',
        name: dot(expectedName), values: servers.map(dot).sort() }],
    })
  }

  async function discoverHostedZone() {
    if (edge.hostedZoneId) return zoneDetails(edge.hostedZoneId)
    const listing = await request('route53', 'list-hosted-zones-by-name', { DNSName: dot(edge.zoneName), MaxItems: '100' })
    const candidates = (listing.HostedZones ?? []).filter(zone => dns(zone.Name) === edge.zoneName && zone.Config?.PrivateZone === false)
    check(Array.isArray(listing.HostedZones) && (!listing.IsTruncated || dns(listing.NextDNSName) !== edge.zoneName),
      zoneField, 'FOUNDATION_HOSTED_ZONE_INVENTORY', 'Hosted zone discovery was incomplete.', 'Pin the exact public hosted zone ID.')
    check(candidates.length <= 1, zoneField, 'FOUNDATION_HOSTED_ZONE_AMBIGUOUS',
      'Multiple public hosted zones match this domain.', 'Pin the correct hosted zone ID after checking its NS delegation.')
    const zone = candidates.length ? await zoneDetails(zoneId(candidates[0].Id)) : null
    if (!zone || !zone.delegated && zone.ownership === 'shared') {
      const preferred = await bootstrapDnsZone({ region: scope.region, domain: edge.domain, tenantDomain: edge.tenantDomain }, request, resolveNs)
      if (preferred.id && preferred.name !== edge.zoneName) return zoneDetails(preferred.id, preferred.name)
    }
    if (!zone) return absent({ name: edge.zoneName, callerReference })
    check(zone.ownership === 'exclusive' || zone.delegated, zoneField, 'FOUNDATION_HOSTED_ZONE_UNVERIFIED',
      'The matching zone is neither tagged for this environment nor publicly delegated.', 'Confirm the intended hosted zone ID or correct the NS delegation.')
    return zone
  }

  async function ensureHostedZone(approved) {
    let zone = await discoverHostedZone()
    verifyApproved(approved, zone, zoneField)
    if (!zone.id) {
      const created = await write('create-hosted-zone', 'route53', 'create-hosted-zone', {
        Name: dot(edge.zoneName), CallerReference: callerReference,
        HostedZoneConfig: { Comment: 'Techlong platform foundation ' + scope.environment, PrivateZone: false },
      })
      const id = zoneId(created.HostedZone?.Id)
      check(/^[A-Z0-9]{4,32}$/.test(id), zoneField, 'FOUNDATION_HOSTED_ZONE_CREATE_UNCONFIRMED',
        'The create response did not identify the hosted zone.', 'Run the same preparation again to discover the exact result.')
      zone = await zoneDetails(id)
      check(zone.callerReference === callerReference, zoneField, 'FOUNDATION_HOSTED_ZONE_CREATE_UNCONFIRMED',
        'The created zone did not have the expected caller reference.', 'Check the zone ownership before continuing.')
    }
    if (zone.needsTag) {
      await write('tag-hosted-zone', 'route53', 'change-tags-for-resource', {
        ResourceType: 'hostedzone', ResourceId: zone.id, AddTags: tags,
      })
      zone = await until(() => zoneDetails(zone.id), result => !result.needsTag)
      check(!zone.needsTag, zoneField, 'FOUNDATION_HOSTED_ZONE_TAG_UNCONFIRMED',
        'The zone owner tag was not visible on readback.', 'Run the same preparation again after the tag is visible.')
    }
    return zone
  }

  function covers(cert) {
    const names = [cert?.DomainName, ...(cert?.SubjectAlternativeNames ?? [])].map(dns)
    return (names.includes(edge.domain) || names.includes('*.' + edge.domain.split('.').slice(1).join('.'))) &&
      names.includes('*.' + edge.tenantDomain)
  }

  async function certificateDetails(id, described) {
    check(scopedCertificate(scope, id), certField, 'FOUNDATION_CERTIFICATE_SCOPE',
      'The certificate is outside the target account and region.', 'Pin the ACM certificate in the target account and region.')
    const cert = described ?? (await request('acm', 'describe-certificate', { CertificateArn: id })).Certificate
    const valid = cert?.CertificateArn === id && cert.Type === 'AMAZON_ISSUED' && covers(cert) &&
      (cert.Status === 'PENDING_VALIDATION' || (cert.Status === 'ISSUED' &&
        Date.parse(cert.NotBefore) <= now() && Date.parse(cert.NotAfter) > now()))
    check(valid, certField, 'FOUNDATION_CERTIFICATE_INVALID',
      'The certificate is outside the target scope, not a valid ACM public certificate or does not cover both required names.',
      'Pin a public ACM certificate in the target region that covers the platform and the tenant wildcard.')
    const found = await request('acm', 'list-tags-for-certificate', { CertificateArn: id })
    const owned = ownership(tagsOf(found.Tags ?? [], certField), owner, certField)
    const actualNames = [cert.DomainName, ...(cert.SubjectAlternativeNames ?? [])].map(dns)
    const platformValidationName = actualNames.includes(edge.domain) ? edge.domain : '*.' + edge.domain.split('.').slice(1).join('.')
    const validation = cert.Status === 'ISSUED' ? { records: [], recordsReady: false } :
      safeValidationRecords(cert, [platformValidationName, requiredDomains[1]], edge.zoneName, certField)
    return disposition(owned, { id, status: cert.Status, domains: requiredDomains, ...validation,
      notAfter: cert.Status === 'ISSUED' ? cert.NotAfter : null })
  }

  async function discoverCertificate() {
    if (edge.certificateArn) return certificateDetails(edge.certificateArn)
    const listed = await request('acm', 'list-certificates', { CertificateStatuses: ['PENDING_VALIDATION', 'ISSUED'],
      Includes: { keyTypes: ['RSA_1024', 'RSA_2048', 'RSA_3072', 'RSA_4096', 'EC_prime256v1', 'EC_secp384r1', 'EC_secp521r1'] } })
    check(!listed.NextToken && Array.isArray(listed.CertificateSummaryList), certField, 'FOUNDATION_CERTIFICATE_INVENTORY',
      'Certificate discovery was incomplete.', 'Pin the exact ACM certificate ARN.')
    const candidates = []
    for (const row of listed.CertificateSummaryList) {
      if (!scopedCertificate(scope, row.CertificateArn)) {
        throw foundationCloudIssue(certField, 'FOUNDATION_CERTIFICATE_SCOPE', 'A listed certificate is outside the target scope.',
          'Check the target region and execute with the intended Profile.')
      }
      // The list is sometimes shortened and can omit a matching SAN.
      const mightCover = covers(row) || row.HasAdditionalSubjectAlternativeNames === true ||
        !Array.isArray(row.SubjectAlternativeNameSummaries) ||
        covers({ ...row, SubjectAlternativeNames: row.SubjectAlternativeNameSummaries })
      if (!mightCover) continue
      const { Certificate } = await request('acm', 'describe-certificate', { CertificateArn: row.CertificateArn })
      if (Certificate?.Type === 'AMAZON_ISSUED' && covers(Certificate) &&
          (Certificate.Status === 'PENDING_VALIDATION' || Certificate.Status === 'ISSUED' &&
            Date.parse(Certificate.NotBefore) <= now() && Date.parse(Certificate.NotAfter) > now())) {
        candidates.push([row.CertificateArn, Certificate])
      }
    }
    const issued = candidates.filter(([, cert]) => cert.Status === 'ISSUED')
    const preferred = issued.length ? issued : candidates
    check(preferred.length <= 1, certField, 'FOUNDATION_CERTIFICATE_AMBIGUOUS',
      'Multiple ACM public certificates cover the requested names.', 'Pin the intended certificate ARN.')
    return preferred.length ? certificateDetails(...preferred[0]) : absent({ domains: requiredDomains, status: 'ABSENT', records: [] })
  }

  async function existingValidationRecord(hostedZoneId, wanted) {
    const result = await request('route53', 'list-resource-record-sets', {
      HostedZoneId: hostedZoneId, StartRecordName: wanted.Name, MaxItems: '100',
    })
    const rows = result.ResourceRecordSets?.filter(row => dns(row.Name) === dns(wanted.Name))
    check(rows && (!result.IsTruncated || dns(result.NextRecordName) !== dns(wanted.Name)), certField,
      'FOUNDATION_ACM_DNS_INVENTORY', 'The validation record read did not cover the full record name.', 'Review the existing validation records.')
    if (!rows.length) return false
    check(rows.length === 1 && rows[0].Type === 'CNAME' && !rows[0].SetIdentifier && !rows[0].AliasTarget &&
      rows[0].ResourceRecords?.length === 1 && dns(rows[0].ResourceRecords[0].Value) === dns(wanted.ResourceRecords[0].Value),
    certField, 'FOUNDATION_ACM_DNS_RECORD_OCCUPIED', 'An existing DNS record conflicts with ACM validation.',
    'Review the named DNS record; this tool will leave the existing record intact.')
    return true
  }

  async function missingValidationRecords(zone, cert) {
    const records = []
    for (const record of cert.records) {
      if (!(await existingValidationRecord(zone.id, record))) records.push(record)
    }
    return records
  }

  async function ensureCertificate(approved, zone, { wait = true } = {}) {
    let cert = await discoverCertificate()
    verifyApproved(approved, cert, certField)
    if (!cert.id) {
      const created = await write('request-certificate', 'acm', 'request-certificate', {
        DomainName: edge.domain, SubjectAlternativeNames: [requiredDomains[1]], ValidationMethod: 'DNS',
        KeyAlgorithm: 'RSA_2048', Options: { Export: 'DISABLED', CertificateTransparencyLoggingPreference: 'ENABLED' },
        IdempotencyToken: hash([owner, requiredDomains]).slice(0, 32), Tags: tags,
      })
      check(scopedCertificate(scope, created.CertificateArn), certField, 'FOUNDATION_ACM_REQUEST_UNCONFIRMED',
        'The request response did not contain a certificate ARN in the target account and region.', 'Run the same preparation again to find the original certificate.')
      cert = await until(() => certificateDetails(created.CertificateArn), state => state.status === 'ISSUED' || state.recordsReady)
      check(cert.ownership === 'exclusive', certField, 'FOUNDATION_ACM_CREATE_OWNER_UNCONFIRMED',
        'The new certificate does not have the expected owner tag.', 'Check the recorded certificate ARN before continuing.')
    }
    if (cert.status === 'ISSUED') return cert
    if (wait && !cert.recordsReady) {
      cert = await until(() => certificateDetails(cert.id), state => state.status === 'ISSUED' || state.recordsReady)
    }
    if (cert.status === 'ISSUED') return cert
    check(!approved.recordsReady || same(cert.records, approved.records), certField, 'FOUNDATION_ACM_DNS_PLAN_DRIFT',
      'The validation records changed after preview.', 'Generate a new preview for the current ACM validation records.')
    const createdRecords = []
    const manual = []
    if (cert.records.length) {
      if (cert.recordsReady && cert.ownership === 'exclusive' && (zone.ownership === 'exclusive' || zone.delegated)) {
        const currentZone = await zoneDetails(zone.id)
        verifyApproved(zone, currentZone, zoneField)
        check(currentZone.ownership === 'exclusive' || currentZone.delegated, zoneField, 'FOUNDATION_DNS_AUTHORITY_DRIFT',
          'The shared zone is no longer authoritative for the target DNS name.', 'Confirm its public NS delegation and preview again.')
        createdRecords.push(...await missingValidationRecords(currentZone, cert))
        check(!approved.validationRecordsToCreate || createdRecords.every(record =>
          approved.validationRecordsToCreate.some(item => same(item, record))), certField, 'FOUNDATION_ACM_DNS_PLAN_DRIFT',
        'A validation record not included in the preview is now missing.',
        'Generate a new preview before creating additional validation records.')
        if (createdRecords.length) {
          const changed = await write('create-acm-validation-records', 'route53', 'change-resource-record-sets', {
            HostedZoneId: zone.id, ChangeBatch: { Changes: createdRecords.map(row => ({ Action: 'CREATE', ResourceRecordSet: row })) },
          })
          check(typeof changed.ChangeInfo?.Id === 'string', certField, 'FOUNDATION_ACM_DNS_CREATE_UNCONFIRMED',
            'Route 53 did not return the validation change ID.', 'Run the same preparation again to read the affected record names.')
          for (const record of createdRecords) {
            check(await until(() => existingValidationRecord(zone.id, record), Boolean),
              certField, 'FOUNDATION_ACM_DNS_READBACK_UNCONFIRMED', 'A validation record was not visible after the write.',
              'Wait for Route 53 to apply the change before retrying.')
          }
        }
      }
      if (!zone.delegated || cert.ownership === 'shared') {
        manual.push(...cert.records.map(row => ({ field: certField, code: 'EXT_DNS_CNAME_REQUIRED',
          type: 'CNAME', name: row.Name, values: row.ResourceRecords.map(record => record.Value) })))
      }
    }
    if (wait && zone.delegated && cert.recordsReady) {
      cert = await until(() => certificateDetails(cert.id), state => state.status === 'ISSUED', 15, 4000)
    }
    return { ...cert, createdRecords, manual: cert.status === 'ISSUED' ? [] : manual }
  }

  async function checkedRegionalCa() {
    regionalCa ??= Promise.resolve().then(async () => {
      const bytes = Buffer.from(await loadRegionalCa(scope.region))
      const checksum = sha256(bytes)
      checkRdsCaBytes(bytes, { region: scope.region, expectedSha256: checksum })
      const roots = bytes.toString('utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)
      const instant = now()
      check(roots.every(pem => {
        const root = new X509Certificate(pem)
        return Date.parse(root.validFrom) <= instant && Date.parse(root.validTo) > instant
      }), 'rds.ca.sha256', 'FOUNDATION_RDS_CA_CERTIFICATE_DATE',
      'The regional bundle contains a certificate outside its validity period.', 'Check the system clock and the official regional CA bundle.')
      check(!rds.ca.sha256 || rds.ca.sha256 === checksum, 'rds.ca.sha256', 'FOUNDATION_RDS_CA_DIGEST_CONFLICT',
        'The configured CA SHA-256 differs from the official regional bundle.',
        'Review CA rotation and the exact regional bundle before changing the existing pin.')
      return { bytes, sha256: checksum }
    })
    return regionalCa
  }

  async function discoverRdsCa() {
    const pin = rds.ca.pin ?? {}
    check(!pin.arn || scopedSecret(scope, pin.arn), secretField, 'FOUNDATION_RDS_CA_SECRET_SCOPE',
      'The CA Secret ARN is outside the target account and region.', 'Pin the approved CA Secret in the target account and region.')
    const ca = await checkedRegionalCa()
    let secret = await request('secretsmanager', 'describe-secret', { SecretId: pin.arn ?? secretName }).catch(error => {
      if (!pin.arn && error.providerCode === 'ResourceNotFoundException') return null
      throw error
    })
    let discovered = false
    if (!pin.arn && !secret) {
      const list = await request('secretsmanager', 'list-secrets', { Filters: [{ Key: 'tag-key', Values: [caTag] }] })
      check(Array.isArray(list.SecretList) && !list.NextToken, secretField, 'FOUNDATION_RDS_CA_INVENTORY',
        'CA Secret metadata discovery was incomplete.', 'Check the metadata inventory or pin the exact CA ARN.')
      const ownedCandidates = list.SecretList.filter(row => !row.DeletedDate && row.Tags?.some(tag => tag.Key === caTag) &&
        row.Tags.some(tag => tag.Key === ownerTag && tag.Value === owner))
      check(ownedCandidates.every(row => row.Tags.some(tag => tag.Key === caTag && tag.Value === ca.sha256)), secretField,
        'FOUNDATION_RDS_CA_SECRET_DIGEST', 'A CA Secret assigned to this environment has a different checksum.',
        'Review the exact version and official regional CA before creating or replacing any Secret.')
      const candidates = ownedCandidates.length ? ownedCandidates : list.SecretList.filter(row => !row.DeletedDate &&
        row.Tags?.some(tag => tag.Key === caTag && tag.Value === ca.sha256) && !row.Tags.some(tag => tag.Key === ownerTag) &&
        row.Description === 'Techlong regional RDS public CA bundle')
      check(candidates.length <= 1, secretField, 'FOUNDATION_RDS_CA_SECRET_AMBIGUOUS',
        'Multiple approved CA Secret candidates match the official bundle.', 'Pin the intended Secret ARN and version.')
      if (candidates.length) {
        const candidate = candidates[0]
        check(scopedSecret(scope, candidate.ARN), secretField, 'FOUNDATION_RDS_CA_SECRET_SCOPE',
          'Discovered CA Secret is outside the target scope.', 'Check Profile and region.')
        secret = await request('secretsmanager', 'describe-secret', { SecretId: candidate.ARN })
        check(secret.ARN === candidate.ARN, secretField, 'FOUNDATION_RDS_CA_SECRET_SCOPE',
          'CA Secret differs from the discovered metadata.', 'Re-run preview after verifying the resource.')
        discovered = true
      }
    }
    const jsonKey = pin.jsonKey ?? 'pem'
    if (!secret) {
      check(!pin.versionId, 'rds.ca.pin.versionId', 'FOUNDATION_RDS_CA_SECRET_VERSION_WITHOUT_SECRET',
        'A Secret version was configured but the CA Secret does not exist.', 'Provide the Secret ARN for this version or clear the version.')
      return absent({ name: secretName, jsonKey, versionId: null, sha256: ca.sha256,
        ...(pin.kmsKeyArn && { kmsKeyArn: pin.kmsKeyArn }) })
    }
    const kmsKeyArn = new RegExp(`^${uuid}$`).test(secret.KmsKeyId ?? '')
      ? `arn:aws:kms:${scope.region}:${scope.account}:key/${secret.KmsKeyId}` : secret.KmsKeyId
    const scopedKms = new RegExp(`^arn:aws:kms:${scope.region}:${scope.account}:key/${uuid}$`)
    check(scopedSecret(scope, secret.ARN) && (pin.arn ? pin.arn === secret.ARN : discovered || secret.Name === secretName) &&
      !secret.DeletedDate && (!kmsKeyArn || scopedKms.test(kmsKeyArn)) && (!pin.kmsKeyArn || kmsKeyArn === pin.kmsKeyArn),
    secretField, 'FOUNDATION_RDS_CA_SECRET_SCOPE',
    'The CA Secret is outside the target account or region, pending deletion, or has a different KMS key.',
    'Pin the existing approved CA Secret and the expected KMS key, if one is used.')
    const actualTags = tagsOf(secret.Tags ?? [], secretField)
    const owned = ownership(actualTags, owner, secretField)
    check(pin.arn || owned === 'exclusive' || actualTags[caTag] === ca.sha256 &&
      secret.Description === 'Techlong regional RDS public CA bundle', secretField, 'FOUNDATION_RDS_CA_SECRET_OWNERSHIP',
      'The chosen name belongs to an untagged Secret. No Secret value was read.',
      'Pin the exact approved public CA Secret ARN or choose a different prefix.')
    check(!actualTags[caTag] || actualTags[caTag] === ca.sha256, secretField, 'FOUNDATION_RDS_CA_SECRET_DIGEST',
      'The CA Secret ownership metadata has a different bundle checksum.', 'Review the regional CA and the existing Secret version.')
    const versions = secret.VersionIdsToStages ?? {}
    const current = Object.entries(versions).filter(([, stages]) => stages?.includes('AWSCURRENT')).map(([version]) => version)
    const versionId = pin.versionId ?? (current.length === 1 ? current[0] : null)
    check(/^[A-Za-z0-9-]{32,64}$/.test(versionId ?? '') && Object.hasOwn(versions, versionId),
      'rds.ca.pin.versionId', 'FOUNDATION_RDS_CA_SECRET_VERSION',
      'The configured version is missing or there is no unique current version.', 'Supply the exact available CA Secret version.')
    const value = await request('secretsmanager', 'get-secret-value', { SecretId: secret.ARN, VersionId: versionId })
    let pem
    try { pem = jsonKey ? JSON.parse(value.SecretString)[jsonKey] : value.SecretString } catch { pem = null }
    check(value.ARN === secret.ARN && value.VersionId === versionId && typeof pem === 'string' && Buffer.from(pem).equals(ca.bytes),
      'rds.ca.pin.versionId', 'FOUNDATION_RDS_CA_SECRET_BYTES',
      'The pinned Secret version does not contain the official regional CA bytes.', 'Review the existing version or pin the correct CA Secret.')
    return disposition(owned, { id: secret.ARN, name: secret.Name, jsonKey, versionId, sha256: ca.sha256,
      ...(kmsKeyArn && { kmsKeyArn }) })
  }

  async function ensureRdsCa(approved) {
    let ca = await discoverRdsCa()
    verifyApproved(approved, ca, secretField)
    check(approved.sha256 === ca.sha256 && (!approved.versionId || ca.versionId === approved.versionId),
      'rds.ca.pin.versionId', 'FOUNDATION_RDS_CA_PLAN_DRIFT',
      'The regional CA or pinned version changed after preview.', 'Generate a new preview for the observed CA and version.')
    if (!ca.id) {
      const remote = await checkedRegionalCa()
      const metadata = { Name: secretName, Description: 'Techlong regional RDS public CA bundle',
        ClientRequestToken: hash([owner, secretName, remote.sha256]),
        Tags: [...tags, ...foundationIdentityTags({ ...target, prefix }), { Key: caTag, Value: remote.sha256 }], ...(ca.kmsKeyArn && { KmsKeyId: ca.kmsKeyArn }),
      }
      const result = await write('create-rds-ca-secret', 'secretsmanager', 'create-secret', { ...metadata,
        SecretString: ca.jsonKey ? JSON.stringify({ [ca.jsonKey]: remote.bytes.toString('utf8') }) : remote.bytes.toString('utf8'),
      }, { ...metadata, caSha256: remote.sha256, jsonKey: ca.jsonKey })
      check(scopedSecret(scope, result.ARN) && result.VersionId === metadata.ClientRequestToken,
        secretField, 'FOUNDATION_RDS_CA_CREATE_UNCONFIRMED', 'The Secret create response did not identify the reviewed initial version.',
        'Run the same command again to discover the existing Secret and version.')
      ca = await until(discoverRdsCa, resource => resource.id === result.ARN && resource.versionId === result.VersionId)
      check(ca.id === result.ARN && ca.versionId === result.VersionId, secretField, 'FOUNDATION_RDS_CA_READBACK_UNCONFIRMED',
        'The exact initial Secret version was not yet visible.', 'Wait for Secrets Manager to return the original version and retry.')
    }
    return ca
  }

  async function discover() {
    let vpc
    const items = [
      ['hostedZone', zoneField, discoverHostedZone],
      ['certificate', certField, discoverCertificate],
      ['rdsCa', secretField, discoverRdsCa],
      ['vpc', 'network.vpcId', async () => (vpc = await network.discoverVpc())],
    ]
    const found = await Promise.allSettled(items.map(([, , inspect]) => inspect()))
    const resources = {}
    const issues = []
    for (const [[name, field], result] of items.map((entry, index) => [entry, found[index]])) {
      if (result.status === 'fulfilled') resources[name] = result.value
      else {
        resources[name] = { disposition: 'blocked', id: null }
        issues.push(discoveryIssue(field, result.reason))
      }
    }
    resources.internetGateway = { disposition: 'blocked', id: null }
    if (vpc) {
      try {
        resources.internetGateway = await network.discoverInternetGateway(vpc)
      } catch (error) {
        issues.push(discoveryIssue('network.internetGatewayId', error))
      }
    }
    const manual = Object.values(resources).flatMap(resource => resource.manual ?? [])
    const { hostedZone, certificate } = resources
    if (hostedZone.disposition === 'create') manual.push({ field: zoneField,
      code: 'EXT_DNS_DELEGATION_AFTER_CREATION', type: 'NS', name: dot(edge.zoneName), values: [] })
    if (certificate.status === 'PENDING_VALIDATION' && (!hostedZone.delegated || certificate.ownership === 'shared')) {
      manual.push(...certificate.records.map(row => ({ field: certField, code: 'EXT_DNS_CNAME_REQUIRED',
        type: 'CNAME', name: row.Name, values: row.ResourceRecords.map(record => record.Value) })))
    }
    if (certificate.status === 'PENDING_VALIDATION' && certificate.recordsReady && certificate.ownership === 'exclusive' &&
        hostedZone.id && (hostedZone.ownership === 'exclusive' || hostedZone.delegated)) {
      try {
        certificate.validationRecordsToCreate = await missingValidationRecords(hostedZone, certificate)
      } catch (error) {
        issues.push(discoveryIssue(certField, error))
      }
    }
    return { resources, issues, manual }
  }

  const network = createFoundationPrepareNetwork({ target, prefix, owner, approval: networkApproval, journal: networkJournal, request, write, until })
  const discoverNetwork = async () => {
    const vpc = await network.discoverVpc()
    return { vpc, internetGateway: await network.discoverInternetGateway(vpc) }
  }
  return { discover, ensureHostedZone, ensureCertificate, ensureRdsCa,
    discoverNetwork, ensureVpc: network.ensureVpc, ensureInternetGateway: network.ensureInternetGateway }
}
