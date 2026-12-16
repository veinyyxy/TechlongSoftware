import {createHash, X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';

// https://truststore.pki.rds.amazonaws.com/ca-central-1/ca-central-1-bundle.pem
const digest = '7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f';
const legacy = {region: 'ca-central-1', expectedSha256: digest};

export function checkRdsCaBytes(bundle, {region, expectedSha256} = legacy) {
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region ?? '') || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '') ||
      !bundle?.length || bundle.length > 64 * 1024) throw Error('PLATFORM_IMAGE_RDS_CA_REGION');
  const sha256 = createHash('sha256').update(bundle).digest('hex');
  if (sha256 !== expectedSha256) throw Error('PLATFORM_IMAGE_RDS_CA_DIGEST');
  const certificates = bundle.toString('utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  const rootNames = ['ECC384', 'RSA2048', 'RSA4096'].map(kind => `Amazon RDS ${region} Root CA ${kind} G1`);
  const roots = certificates.map(pem => {
    const root = new X509Certificate(pem);
    if (!root.ca || !root.checkIssued(root) || !root.verify(root.publicKey)) throw Error('PLATFORM_IMAGE_RDS_CA_ROOT');
    return root.subject.split('\n').find(line => line.startsWith('CN='))?.slice(3);
  }).sort();
  if (JSON.stringify(roots) !== JSON.stringify(rootNames)) throw Error('PLATFORM_IMAGE_RDS_CA_REGION');
  return {region, sha256, rootCount: roots.length};
}

export async function checkRdsCaBundle(path = '/app/certs/amazon-rds.pem', target) {
  return checkRdsCaBytes(await readFile(path), target);
}

export function readBoundRdsCa(environment, region) {
  const pem = environment.TECHLONG_PLATFORM_RDS_CA_PEM;
  const expectedSha256 = environment.TECHLONG_PLATFORM_RDS_CA_SHA256;
  if (typeof pem !== 'string' || !expectedSha256) throw Error('ECS_FIRST_OPEN_RDS_CA_BINDING');
  checkRdsCaBytes(pem, { region, expectedSha256 });
  return pem;
}
