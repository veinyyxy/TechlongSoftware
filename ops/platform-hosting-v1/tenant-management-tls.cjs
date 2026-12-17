const { execFile } = require('node:child_process');
const { createHash, createPrivateKey, X509Certificate } = require('node:crypto');
const { promisify } = require('node:util');

const run = promisify(execFile);
const hostnamePattern = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const certificatePattern = /-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+?\r?\n-----END CERTIFICATE-----/;
const privateKeyPattern = /-----BEGIN PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+?\r?\n-----END PRIVATE KEY-----/;
const serverAuth = '1.3.6.1.5.5.7.3.1';
const fingerprintPattern = /^[a-f0-9]{64}$/;

/**
 * @param {string} pem
 * @param {string} hostname
 * @param {{ now?: number, through?: number, fingerprint?: string }} [options]
 * @param {boolean} [rotationSource]
 */
function inspectCertificate(pem, hostname, { now = Date.now(), through = now, fingerprint } = {}, rotationSource = false) {
  try {
    if (!hostnamePattern.test(hostname) || typeof pem !== 'string' || pem.length > 16384 ||
        certificatePattern.exec(pem)?.[0] !== pem.trim()) throw Error();
    const certificate = new X509Certificate(pem);
    const sha256 = createHash('sha256').update(certificate.raw).digest('hex');
    const validFrom = Date.parse(certificate.validFrom);
    const validTo = Date.parse(certificate.validTo);
    if (certificate.ca || certificate.subjectAltName !== `DNS:${hostname}` ||
        !certificate.checkHost(hostname, { subject: 'never', wildcards: false }) ||
        certificate.subject !== certificate.issuer || !certificate.verify(certificate.publicKey) ||
        certificate.keyUsage?.length !== 1 || certificate.keyUsage[0] !== serverAuth ||
        !Number.isFinite(now) || !Number.isFinite(through) || through < now ||
        !Number.isFinite(validFrom) || !Number.isFinite(validTo) || validFrom >= validTo || validFrom > now ||
        (!rotationSource && validTo <= through) || (rotationSource && !fingerprintPattern.test(fingerprint ?? '')) ||
        (fingerprint !== undefined && (!fingerprintPattern.test(fingerprint) || sha256 !== fingerprint))) throw Error();
    return { certificate, fingerprint: sha256, expiresAt: certificate.validTo };
  } catch {
    throw Error('TENANT_MANAGEMENT_TLS_CERTIFICATE');
  }
}

/**
 * @param {string} pem
 * @param {string} hostname
 * @param {{ now?: number, through?: number, fingerprint?: string }} [options]
 */
function checkTenantManagementCertificate(pem, hostname, options) {
  return inspectCertificate(pem, hostname, options);
}

/**
 * @param {Readonly<Record<string, unknown>>} material
 * @param {string} hostname
 * @param {{ now?: number, through?: number, fingerprint?: string }} [options]
 */
function inspectTenantManagementTls(material, hostname, options) {
  const inspected = checkTenantManagementCertificate(material?.management_tls_certificate, hostname, options);
  checkPrivateKey(inspected.certificate, material?.management_tls_private_key);
  return { managementTlsFingerprintSha256: inspected.fingerprint, managementTlsExpiresAt: inspected.expiresAt };
}

/**
 * Verify the already pinned source of a replacement. Expiration is evidence
 * for recovery only, never a valid TLS peer or rollback destination.
 * @param {Readonly<Record<string, unknown>>} material
 * @param {string} hostname
 * @param {{ now: number, fingerprint: string }} options
 */
function inspectTenantManagementTlsRotationSource(material, hostname, { now, fingerprint }) {
  const { certificate, expiresAt: validTo } = inspectCertificate(material?.management_tls_certificate, hostname, { now, fingerprint }, true);
  checkPrivateKey(certificate, material?.management_tls_private_key);
  const expiresAt = Date.parse(validTo);
  return { expired: expiresAt <= now, expiresAt };
}

/** @param {X509Certificate} certificate @param {unknown} privateKey */
function checkPrivateKey(certificate, privateKey) {
  try {
    if (typeof privateKey !== 'string' || privateKey.length > 16384 || privateKeyPattern.exec(privateKey)?.[0] !== privateKey.trim() ||
        !certificate.checkPrivateKey(createPrivateKey(privateKey))) throw Error();
  } catch {
    throw Error('TENANT_MANAGEMENT_TLS_PRIVATE_KEY');
  }
}

/**
 * OpenSSL creates and signs a fresh P-256 leaf. Its private output stays in process memory.
 * @param {string} hostname
 * @param {{ signal?: AbortSignal, opensslPath?: string }} [options]
 */
async function generateTenantManagementTls(hostname, { signal, opensslPath = 'openssl' } = {}) {
  if (!hostnamePattern.test(hostname)) throw Error('TENANT_MANAGEMENT_TLS_HOSTNAME');
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LANG: 'C' };
  try {
    // Common Name is limited to 64 bytes. The exact DNS SAN is the identity
    // verified by both services, including for longer valid DNS names.
    const { stdout } = await run(opensslPath, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
      '-nodes', '-keyout', '-', '-days', '90', '-subj', '/CN=Tenant Management',
      '-addext', `subjectAltName=DNS:${hostname}`, '-addext', 'basicConstraints=critical,CA:FALSE',
      '-addext', 'keyUsage=critical,digitalSignature', '-addext', 'extendedKeyUsage=serverAuth'],
    { signal, env, timeout: 5000, maxBuffer: 16384, windowsHide: true });
    const cert = certificatePattern.exec(stdout)?.[0];
    const key = privateKeyPattern.exec(stdout)?.[0];
    const material = { management_tls_certificate: `${cert}\n`, management_tls_private_key: `${key}\n` };
    inspectTenantManagementTls(material, hostname);
    return material;
  } catch {
    signal?.throwIfAborted();
    throw Error('TENANT_MANAGEMENT_TLS_ISSUE_FAILED');
  }
}

module.exports = { checkTenantManagementCertificate, inspectTenantManagementTls, inspectTenantManagementTlsRotationSource, generateTenantManagementTls };
