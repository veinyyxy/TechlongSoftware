import { createRequire } from 'node:module'
import { checkServerIdentity } from 'node:tls'
import { rdsControlPoolOptions } from '../../db/postgres-rds.ts'

const tlsCodes = /^(?:ERR_TLS_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_(?:VERIFY|GET_ISSUER))/
const safeDriverCode = /^(?:[0-9A-Z]{5}|ERR_TLS_[A-Z_]+|CERT_[A-Z_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_[A-Z_]+|ETIMEDOUT|ECONN[A-Z]+|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE)$/

export function databaseFailure(code, diagnostic) {
  return Object.assign(Error(code), { databaseDiagnostic: diagnostic })
}

export function annotateDatabaseError(error, diagnostic) {
  if (error.databaseDiagnostic) return error
  const driverCode = safeDriverCode.test(error.code ?? '') ? error.code : undefined
  const tlsFailure = driverCode && tlsCodes.test(driverCode)
  error.databaseDiagnostic = { ...diagnostic, ...(driverCode && { driverCode }), ...(tlsFailure && {
    certificateAuthorized: driverCode === 'ERR_TLS_CERT_ALTNAME_INVALID' ? true : false,
    serverIdentityVerified: driverCode === 'ERR_TLS_CERT_ALTNAME_INVALID' ? false : null,
  }) }
  if (tlsFailure) error.databaseCode = driverCode === 'ERR_TLS_CERT_ALTNAME_INVALID' ? 'CONTROL_IMPORT_TLS_HOSTNAME' : 'CONTROL_IMPORT_TLS_CERTIFICATE'
  return error
}

export function checkImportClientTls(client, host, diagnostic) {
  const stream = client.connection?.stream
  diagnostic.clientEncrypted = stream?.encrypted === true
  diagnostic.certificateAuthorized = stream?.authorized === true
  diagnostic.serverIdentityVerified = null
  if (!diagnostic.clientEncrypted) throw databaseFailure('CONTROL_IMPORT_TLS_UNENCRYPTED', diagnostic)
  if (!diagnostic.certificateAuthorized) throw databaseFailure('CONTROL_IMPORT_TLS_CERTIFICATE', diagnostic)
  const peer = stream.getPeerCertificate?.()
  diagnostic.serverIdentityVerified = Boolean(peer && !checkServerIdentity(host, peer))
  if (!diagnostic.serverIdentityVerified) throw databaseFailure('CONTROL_IMPORT_TLS_HOSTNAME', diagnostic)
}

export function importPgOptions(binding, { side, address = binding.host, ca }) {
  const options = side === 'RDS' ? rdsControlPoolOptions(binding, ca) : { ...binding, host: address,
    ssl: { rejectUnauthorized: true, servername: binding.host, minVersion: 'TLSv1.2' } }
  // For Neon the TCP address is pinned separately from the approved DNS name.
  // Verify the approved name even when pg connects to an IPv4 address.
  options.ssl.checkServerIdentity = (_name, cert) => checkServerIdentity(binding.host, cert)
  return { ...options, connectionTimeoutMillis: 8000, query_timeout: 45000, application_name: 'techlong-control-test-data-import' }
}

export async function openImportPgClient(binding, options) {
  const { Client } = createRequire(import.meta.url)('pg')
  const client = new Client(importPgOptions(binding, options))
  try { await client.connect(); return client }
  catch (error) {
    await client.end().catch(() => {})
    throw error
  }
}
