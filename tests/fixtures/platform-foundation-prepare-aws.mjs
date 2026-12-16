import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const fixture = name => readFile(new URL(name, import.meta.url))
export const regionalCa = region => {
  assert.ok(['ca-central-1', 'eu-west-1'].includes(region))
  return region === 'ca-central-1' ? fixture('../../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt') :
    fixture('platform-foundation-eu-west-1-test-ca.crt')
}
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const nameservers = ['ns-100.awsdns-01.com.', 'ns-200.awsdns-02.net.', 'ns-300.awsdns-03.org.', 'ns-400.awsdns-04.co.uk.']
const now = () => Date.parse('2027-01-01')
const arnId = '00000000-0000-4000-8000-000000000011'
const denied = providerCode => Object.assign(Error(providerCode), { providerCode })

export function newMockState(overrides = {}) {
  return { writes: [], calls: [], records: [], ...overrides }
}

export async function createFoundationPrepareOfflineTransport({ target, directory }) {
  const path = join(directory, 'provider-state.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const { scope, edge } = target
  const ca = await regionalCa(scope.region)
  const acmArn = `arn:aws:acm:${scope.region}:${scope.account}:certificate/${arnId}`
  const secretArn = name => `arn:aws:secretsmanager:${scope.region}:${scope.account}:secret:${name}-test01`
  const save = () => writeFile(path, JSON.stringify(state))
  let serial = Promise.resolve()

  function makeCertificate(input) {
    const domains = [input.DomainName, ...input.SubjectAlternativeNames]
    return { CertificateArn: acmArn, DomainName: input.DomainName, SubjectAlternativeNames: domains,
      Type: 'AMAZON_ISSUED', Status: 'PENDING_VALIDATION', NotBefore: '2026-01-01', NotAfter: '2028-01-01',
      DomainValidationOptions: domains.map((domain, i) => ({ DomainName: domain, ValidationMethod: 'DNS',
        ResourceRecord: { Name: `_${String(i + 1).repeat(32)}.${domain.replace(/^\*\./, '')}.`,
          Type: 'CNAME', Value: `_${String(i + 3).repeat(32)}.acm-validations.aws.` } })) }
  }

  function model(key, input) {
    switch (key) {
      case 'sts:get-caller-identity': return { Account: state.foreignIdentity ? '222222222222' : scope.account,
        Arn: scope.principalArn, UserId: 'AIDATESTEXAMPLE123456' }
      case 'route53:list-hosted-zones-by-name': return { HostedZones: state.zone ? state.ambiguousZone ?
        [state.zone, { ...state.zone, Id: '/hostedzone/ZDUPLICATE' }] : [state.zone] : [] }
      case 'route53:get-hosted-zone':
        assert.equal(input.Id, state.zone.Id.replace('/hostedzone/', ''))
        return { HostedZone: state.zone, DelegationSet: { NameServers: nameservers } }
      case 'route53:list-tags-for-resource': return { ResourceTagSet: { Tags: state.zoneTags ?? [] } }
      case 'route53:create-hosted-zone':
        assert.equal(state.zone, undefined)
        state.zone = { Id: '/hostedzone/ZFOUNDATION01', Name: input.Name, CallerReference: input.CallerReference,
          Config: { PrivateZone: false } }
        return { HostedZone: state.zone }
      case 'route53:change-tags-for-resource': state.zoneTags = input.AddTags; return {}
      case 'route53:list-resource-record-sets': return { ResourceRecordSets: state.records }
      case 'route53:change-resource-record-sets':
        for (const { Action, ResourceRecordSet } of input.ChangeBatch.Changes) {
          assert.equal(Action, 'CREATE')
          assert.ok(!state.records.some(record => record.Name === ResourceRecordSet.Name))
          state.records.push(ResourceRecordSet)
        }
        return { ChangeInfo: { Id: '/change/CFOUNDATION' } }
      case 'acm:list-certificates': return { CertificateSummaryList: state.cert ? [state.cert] : [] }
      case 'acm:describe-certificate': {
        if (input.CertificateArn !== state.cert?.CertificateArn) throw denied('ResourceNotFoundException')
        const verified = !state.externalDns && state.cert.DomainValidationOptions.every(({ ResourceRecord }) =>
          state.records.some(row => row.Name === ResourceRecord.Name)) || state.externalCnameDone
        if (verified && !state.wrongCertificate) state.cert.Status = 'ISSUED'
        return { Certificate: state.wrongCertificate ? { ...state.cert, SubjectAlternativeNames: [edge.domain] } : state.cert }
      }
      case 'acm:list-tags-for-certificate': return { Tags: state.certTags ?? [] }
      case 'acm:request-certificate':
        assert.equal(state.cert, undefined)
        assert.equal(input.Options.Export, 'DISABLED')
        state.cert = makeCertificate(input)
        state.certTags = input.Tags
        return { CertificateArn: acmArn }
      case 'secretsmanager:describe-secret':
        if (!state.secret) throw denied('ResourceNotFoundException')
        return { ARN: state.secret.arn, Name: state.secret.name, KmsKeyId: state.secret.kmsKeyId,
          VersionIdsToStages: { [state.secret.version]: ['AWSCURRENT'] }, Tags: state.secret.tags }
      case 'secretsmanager:get-secret-value':
        assert.equal(input.SecretId, state.secret.arn)
        assert.equal(input.VersionId, state.secret.version)
        return { ARN: state.secret.arn, VersionId: state.secret.version, SecretString: state.secret.value }
      case 'secretsmanager:create-secret':
        assert.equal(state.secret, undefined)
        assert.ok(Object.values(JSON.parse(input.SecretString)).includes(ca.toString('utf8')))
        state.secret = { arn: secretArn(input.Name), name: input.Name, version: input.ClientRequestToken,
          tags: input.Tags, value: input.SecretString, kmsKeyId: input.KmsKeyId }
        return { ARN: state.secret.arn, VersionId: state.secret.version }
      default: throw Error('Unexpected offline AWS request: ' + key)
    }
  }

  function request(service, action, input) {
    const run = serial.then(async () => {
      const key = `${service}:${action}`
      state.calls.push(key)
      if (!/^(list|get|describe|head)-/.test(action)) state.writes.push(key)
      try {
        if (state.denyOnce === key) {
          delete state.denyOnce
          throw denied('AccessDeniedException')
        }
        const result = model(key, input)
        if (state.loseOnce === key) {
          delete state.loseOnce
          throw Error('AWS_REQUEST_UNCONFIRMED')
        }
        return structuredClone(result)
      } finally {
        await save()
      }
    })
    serial = run.catch(() => {})
    return run
  }

  return { request, loadRegionalCa: regionalCa, sleep: async () => {}, now,
    resolveNs: async () => state.externalDns ? ['ns.example.net.'] : nameservers }
}
