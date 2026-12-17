import { createHash } from 'node:crypto'
import { sealReleaseCandidate } from '../../lib/deployments/releases/promotion.ts'

const sha = text => createHash('sha256').update(text).digest('hex')
const configDigest = 'sha256:' + 'c'.repeat(64)
export const portableTenantManifest = JSON.stringify({ schemaVersion: 2,
  mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { digest: configDigest }, layers: [] })
export const portableTenantDigest = 'sha256:' + sha(portableTenantManifest)

/** Supply synthetic external build inputs. The production verifier creates the catalog document. */
export async function withPortableTenantRelease(raw, compatibility = {}) {
  const imageRepository = raw.firstOpen.tenantImage.split('@')[0]
  const repository = 'fixture/TenantBackend', repositoryId = 100, buildTime = Date.parse('2026-12-08T00:00:00Z')
  const commit = '1'.repeat(40), id = 234, zipSha256 = 'a'.repeat(64), archiveSha256 = 'b'.repeat(64)
  const scannerArchiveSha256 = 'd'.repeat(64), scannerVersion = '0.69.3', nodeVersion = 'v22.19.0'
  const policy = { productId: 'prd_restaurant_order_system', version: '1.0.0', repository, repositoryId, imageRepository,
    nodeVersion, scannerVersion, scannerArchiveSha256, compatibility: { databaseProfiles: ['full_password'],
      schemaVersions: ['speedfeast-saas-control-v1'], clientApiVersions: ['v1'], applicationPort: 3000,
      requiresMigration: false, startupWrites: false, ...compatibility } }
  const run = { id, head_sha: commit, head_branch: 'main', run_attempt: 1,
    path: '.github/workflows/backend-image-candidate.yml', event: 'push', status: 'completed',
    conclusion: 'success', repository: { id: repositoryId, full_name: repository }, head_repository: { id: repositoryId } }
  const artifact = { id: 321, name: `checked-app-${commit}-${id}-1`, digest: 'sha256:' + zipSha256, size_in_bytes: 100,
    expired: false, expires_at: new Date(buildTime + 47 * 3600_000).toISOString(),
    workflow_run: { id, repository_id: repositoryId, head_repository_id: repositoryId, head_branch: 'main', head_sha: commit } }
  const selfCheck = { schemaVersion: 1, outcome: 'APP_CONTAINER_SMOKE_VERIFIED', nodeVersion, uid: 65532,
    platform: 'linux/amd64', healthStatus: 200, readyStatus: 503, network: 'none', cloudMutationPerformed: false }
  const osSecurityScan = { schemaVersion: 1, outcome: 'OS_HIGH_CRITICAL_ZERO', scanner: 'Trivy', scope: 'os',
    scannerVersion, scannerArchiveSha256, imageConfigDigest: configDigest, os: { Family: 'debian', Name: '13' },
    packageCount: 10, findingSeverityCounts: { HIGH: 0, CRITICAL: 0 }, databaseUpdatedAt: new Date(buildTime).toISOString(),
    ignoredFindingsAllowed: false, ignoreUnfixedAllowed: false, ecrScanPerformed: false, cloudMutationPerformed: false,
    reportSha256: 'e'.repeat(64), databaseSha256: 'f'.repeat(64), databaseMetadataSha256: '1'.repeat(64) }
  const receipt = JSON.stringify({ schemaVersion: 1, status: 'BUILT_SELF_CHECKED_NOT_PUBLISHED', kind: 'app', sourceCommit: commit,
    runId: String(id), runAttempt: '1', platform: 'linux/amd64', imageConfigDigest: configDigest, registryManifestDigest: null,
    selfCheck, osSecurityScan, ecrPublished: false, ecsDeploymentPerformed: false, awsMutationPerformed: false,
    baselineApproved: false, runtimeEnabled: false })
  const selfCheckText = JSON.stringify(selfCheck)
  const files = { zipSha256, archiveSha256, zipSizeBytes: 100, archiveSizeBytes: 20, receipt, selfCheck: selfCheckText,
    checksums: `${archiveSha256}  image.tar.gz\n${sha(receipt)}  candidate-receipt.json\n${sha(selfCheckText)}  self-check.json` }
  const tenantReleaseCandidate = await sealReleaseCandidate(policy, run, artifact, files, buildTime)
  return { ...raw, firstOpen: { ...raw.firstOpen, tenantImage: imageRepository + '@' + portableTenantDigest, tenantReleaseCandidate } }
}
