import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { promisify } from 'node:util'

export async function tenantManagementTlsExpiryFixture(hostname) {
  const { stdout } = await promisify(execFile)(process.env.TEST_OPENSSL_EXECUTABLE ?? 'openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', '-',
    '-days', '1', '-subj', '/CN=Synthetic Tenant Management', '-addext', `subjectAltName=DNS:${hostname}`,
    '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'keyUsage=critical,digitalSignature',
    '-addext', 'extendedKeyUsage=serverAuth',
  ], { windowsHide: true, timeout: 5000, maxBuffer: 16384 })
  const certificate = stdout.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)?.[0]
  const key = stdout.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/)?.[0]
  assert.ok(certificate && key)
  const expiresAt = Date.parse(new X509Certificate(certificate).validTo)
  assert.ok(Number.isSafeInteger(expiresAt))
  return { material: { management_tls_certificate: `${certificate}\n`, management_tls_private_key: `${key}\n` }, expiresAt }
}
