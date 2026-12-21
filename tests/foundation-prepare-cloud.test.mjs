import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFoundationPrepareCloud } from '../ops/platform-hosting-deploy-v1/foundation-prepare-cloud.mjs'
import { foundationOwner } from '../ops/platform-hosting-deploy-v1/foundation-prepare-receipt.mjs'
import { validateFoundationPrepareTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { createFoundationPrepareOfflineTransport, newMockState } from './fixtures/platform-foundation-prepare-aws.mjs'

const template = new URL('../ops/platform-hosting-deploy-v1/target.example.json', import.meta.url)
const providerStateName = 'provider-state.json'
const fixtureSecretVersion = '00000000-0000-4000-8000-000000000004'

async function targetFixture() {
  const raw = JSON.parse(await readFile(template, 'utf8'))
  Object.assign(raw.edge, { hostedZoneId: null, certificateArn: null })
  raw.rds.ca = { sha256: null, pin: { arn: null, versionId: null, jsonKey: 'pem' } }
  return validateFoundationPrepareTarget(raw)
}

async function mockCloud(t, target, state) {
  const directory = await mkdtemp(join(tmpdir(), 'foundation-cloud-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const statePath = join(directory, providerStateName)
  await writeFile(statePath, JSON.stringify(newMockState(state)))
  const transport = await createFoundationPrepareOfflineTransport({ target, directory })
  return {
    cloud: createFoundationPrepareCloud({ ...transport, target }),
    state: async () => JSON.parse(await readFile(statePath, 'utf8')),
  }
}

function pendingFoundation(target) {
  const { scope, edge } = target
  const certificateArn = `arn:aws:acm:${scope.region}:${scope.account}:certificate/00000000-0000-4000-8000-000000000011`
  const hosts = [edge.domain, '*.' + edge.tenantDomain]
  const owner = foundationOwner(scope)
  const tags = [{ Key: 'techlong:foundation-owner', Value: owner }]
  return {
    zone: { Id: '/hostedzone/ZFOUNDATION01', Name: edge.zoneName + '.', Config: { PrivateZone: false },
      CallerReference: 'techlong-foundation-' + owner },
    zoneTags: tags,
    cert: { CertificateArn: certificateArn, DomainName: edge.domain, SubjectAlternativeNames: hosts,
      Status: 'PENDING_VALIDATION', Type: 'AMAZON_ISSUED', NotBefore: '2026-01-01', NotAfter: '2028-01-01',
      DomainValidationOptions: hosts.map((host, index) => ({ DomainName: host, ValidationMethod: 'DNS',
        ResourceRecord: { Name: `_${String(index + 1).repeat(32)}.${host.replace(/^\*\./, '')}.`,
          Type: 'CNAME', Value: `_${String(index + 3).repeat(32)}.acm-validations.aws.` } })),
    },
    certTags: tags,
  }
}

test('foreign ARN and region checks run before issuing requests for those targets', async t => {
  const target = await targetFixture()
  target.edge.certificateArn = 'arn:aws:acm:eu-west-1:999999999999:certificate/00000000-0000-4000-8000-000000000011'
  target.rds.ca.pin.arn = 'arn:aws:secretsmanager:eu-west-1:999999999999:secret:example-staging/rds-ca-abc123'
  const fixture = await mockCloud(t, target)
  const plan = await fixture.cloud.discover()
  assert.deepEqual(plan.issues.map(row => row.code),
    ['FOUNDATION_CERTIFICATE_SCOPE', 'FOUNDATION_RDS_CA_SECRET_SCOPE'])
  const observed = await fixture.state()
  assert.deepEqual(observed.writes, [])
  const edgeReads = observed.calls.filter(call => !call.startsWith('ec2:'))
  assert.ok(edgeReads.length > 0 && edgeReads.every(call => call === 'route53:list-hosted-zones-by-name'))
})

test('existing wrong certificate and foreign zone ownership are both reported in one preview', async t => {
  const target = await targetFixture()
  const pending = pendingFoundation(target)
  target.edge.certificateArn = pending.cert.CertificateArn
  const fixture = await mockCloud(t, target, { ...pending, wrongCertificate: true,
    zoneTags: [{ Key: 'techlong:foundation-owner', Value: 'foreign-owner' }] })
  const plan = await fixture.cloud.discover()
  assert.deepEqual(plan.issues.map(({ field, code }) => [field, code]),
    [['edge.hostedZoneId', 'FOUNDATION_RESOURCE_FOREIGN_OWNER'], ['edge.certificateArn', 'FOUNDATION_CERTIFICATE_INVALID']])
  assert.deepEqual((await fixture.state()).writes, [])
})

test('a pinned non-CA Secret version is rejected', async t => {
  const target = await targetFixture()
  const arn = 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:example-staging/rds-ca-abc123'
  Object.assign(target.rds.ca.pin, { arn, versionId: fixtureSecretVersion })
  const fixture = await mockCloud(t, target, { secret: {
    arn, name: 'example-staging/rds-ca', version: fixtureSecretVersion, tags: [],
    value: JSON.stringify({ pem: 'synthetic invalid certificate' }),
  } })
  const plan = await fixture.cloud.discover()
  assert.deepEqual(plan.issues.map(({ field, code }) => [field, code]),
    [['rds.ca.pin.versionId', 'FOUNDATION_RDS_CA_SECRET_BYTES']])
  assert.deepEqual((await fixture.state()).writes, [])
})

test('conflicting validation data is reported in preview and never overwritten', async t => {
  const target = await targetFixture()
  const pending = pendingFoundation(target)
  const name = pending.cert.DomainValidationOptions[0].ResourceRecord.Name
  const records = [{ Name: name, Type: 'CNAME', TTL: 600, ResourceRecords: [{ Value: 'external.example.net.' }] }]
  const fixture = await mockCloud(t, target, { ...pending, records })
  const plan = await fixture.cloud.discover()
  assert.ok(plan.issues.some(row => row.code === 'FOUNDATION_ACM_DNS_RECORD_OCCUPIED'))
  await assert.rejects(() => fixture.cloud.ensureCertificate(plan.resources.certificate, plan.resources.hostedZone, { wait: false }),
    { message: 'FOUNDATION_ACM_DNS_RECORD_OCCUPIED' })
  const observed = await fixture.state()
  assert.deepEqual(observed.records, records)
  assert.deepEqual(observed.writes, [])
})

test('pending partial ACM validation data does not submit only one name', async t => {
  const target = await targetFixture()
  const pending = pendingFoundation(target)
  pending.cert.DomainValidationOptions = pending.cert.DomainValidationOptions.slice(0, 1)
  const fixture = await mockCloud(t, target, pending)
  const plan = await fixture.cloud.discover()
  assert.equal(plan.resources.certificate.records.length, 1)
  assert.equal(plan.resources.certificate.recordsReady, false)
  const result = await fixture.cloud.ensureCertificate(plan.resources.certificate, plan.resources.hostedZone, { wait: false })
  assert.equal(result.status, 'PENDING_VALIDATION')
  assert.deepEqual((await fixture.state()).writes, [])
})
