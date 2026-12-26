import { hash } from '../temporary-idle/environment-cfn.mjs'
import { targetImage } from './permanent-target.mjs'
import { requireState } from './permanent-cli.mjs'

export const initPlanSchema = 'techlong/platform-foundation-init/v1'
export const webReleaseFile = 'foundation-web-release.receipt.json'
const schema = 'techlong/platform-web-release/v1'
const releaseTag = /^sha-([a-f0-9]{40})-[1-9][0-9]*$/
const imageDigest = /^sha256:[a-f0-9]{64}$/
const same = (a, b) => hash(a ?? null) === hash(b ?? null)

export function checkFoundationInitPlan(plan) {
  const { approval, ...body } = plan ?? {}
  requireState(body.schema === initPlanSchema && /^[a-f0-9]{24}$/.test(body.id ?? '') && hash(body) === approval,
    'CONTROL_INIT_APPROVED_PLAN_REQUIRED')
  return plan
}

function releaseFromTags(target, image, tags, expectedCommit) {
  requireState(targetImage(target, image), 'PLATFORM_WEB_RELEASE_IMAGE_SCOPE')
  const verified = [...new Set((Array.isArray(tags) ? tags : []).filter(tag => typeof tag === 'string' && releaseTag.test(tag)))].sort()
  const commits = [...new Set(verified.map(tag => releaseTag.exec(tag)[1]))]
  requireState(commits.length > 0, 'PLATFORM_WEB_RELEASE_TAG_MISSING')
  requireState(commits.length === 1 && (!expectedCommit || commits[0] === expectedCommit), 'PLATFORM_WEB_RELEASE_COMMIT_CONFLICT')
  return { image, sourceCommit: commits[0], tags: verified }
}

export async function readPlatformWebRelease(request, target, { image, sourceCommit, exactImageOnly = false } = {}) {
  const { account, region } = target.scope
  const { repository } = target
  if (image) requireState(targetImage(target, image), 'PLATFORM_WEB_RELEASE_IMAGE_SCOPE')
  requireState(!exactImageOnly || image, 'CONTROL_INIT_APPROVED_IMAGE_REQUIRED')
  const uri = `${account}.dkr.ecr.${region}.amazonaws.com/${repository}`
  const input = { registryId: account, repositoryName: repository }
  const { repositories } = await request('ecr', 'describe-repositories', { registryId: account, repositoryNames: [repository] })
  requireState(repositories?.length === 1 && repositories[0].repositoryArn === `arn:aws:ecr:${region}:${account}:repository/${repository}` &&
    repositories[0].registryId === account && repositories[0].repositoryName === repository &&
    (!repositories[0].repositoryUri || repositories[0].repositoryUri === uri) &&
    (image || repositories[0].imageTagMutability === 'IMMUTABLE'), 'CONTROL_INIT_ECR_REPOSITORY')
  const rows = []
  const seen = new Set()
  let nextToken
  do {
    const response = await request('ecr', 'describe-images', { ...input, ...(image ? { imageIds: [{ imageDigest: image.split('@')[1] }] } :
      { filter: { tagStatus: 'TAGGED' }, ...(nextToken && { nextToken }) }) }).catch(error => {
      if (error.providerCode === 'ImageNotFoundException') throw Error('CONTROL_INIT_APPROVED_IMAGE_REQUIRED')
      throw error
    })
    requireState(Array.isArray(response.imageDetails) && !seen.has(response.nextToken) &&
      (!image || !response.nextToken), 'CONTROL_INIT_INCOMPLETE_INVENTORY')
    rows.push(...response.imageDetails)
    nextToken = response.nextToken
    if (nextToken) seen.add(nextToken)
    requireState(seen.size <= 30, 'CONTROL_INIT_INCOMPLETE_INVENTORY')
  } while (nextToken)
  requireState(rows.every(row => row.registryId === account && row.repositoryName === repository && imageDigest.test(row.imageDigest) &&
    (!image || `${uri}@${row.imageDigest}` === image)), 'PLATFORM_WEB_RELEASE_IMAGE_SCOPE')
  const candidates = rows.filter(row => (!row.imageStatus || row.imageStatus === 'ACTIVE') &&
    /^(?:application\/vnd\.docker\.distribution\.manifest\.v2\+json|application\/vnd\.oci\.image\.manifest\.v1\+json)$/.test(row.imageManifestMediaType ?? '') &&
    (image || row.imageTags?.some(tag => releaseTag.test(tag))))
    .sort((a, b) => Date.parse(b.imagePushedAt) - Date.parse(a.imagePushedAt) || a.imageDigest.localeCompare(b.imageDigest))
  requireState(candidates.length > 0 && (!image || rows.length === 1), 'CONTROL_INIT_APPROVED_IMAGE_REQUIRED')
  if (exactImageOnly) return { image }
  return releaseFromTags(target, `${uri}@${candidates[0].imageDigest}`, candidates[0].imageTags, sourceCommit)
}

export function initializationReadback(receipt) {
  const { initialization, acceptanceNonce, ...readback } = receipt ?? {}
  return readback
}

export function webReleaseReceipt(plan, target, readiness, release, origin) {
  const verified = releaseFromTags(target, release.image, release.tags, release.sourceCommit)
  const body = { schema, approval: plan.approval, scope: plan.scope, repository: target.repository,
    initializedImage: plan.live.image, readinessSha256: hash(initializationReadback(readiness)), ...verified, origin }
  return { ...body, sha256: hash(body) }
}

export function checkWebReleaseReceipt(receipt, plan, target, readiness) {
  const { sha256, ...body } = receipt ?? {}
  requireState(body.schema === schema && sha256 === hash(body) && same(body.scope, target.scope) && same(plan.scope, target.scope) &&
    body.approval === plan.approval && (!readiness.initialization || readiness.initialization.approval === body.approval) &&
    body.repository === target.repository && body.repository === plan.live?.repository && body.initializedImage === plan.live.image &&
    targetImage(target, body.initializedImage) && body.readinessSha256 === hash(initializationReadback(readiness)) &&
    ['INITIALIZATION_PLAN', 'FIXED_DIGEST_READBACK', 'EXPLICIT_RELEASE_READBACK'].includes(body.origin) &&
    (body.origin === 'EXPLICIT_RELEASE_READBACK' || body.image === body.initializedImage), 'PLATFORM_WEB_RELEASE_RECEIPT_MISMATCH')
  const { image, sourceCommit, tags } = releaseFromTags(target, body.image, body.tags, body.sourceCommit)
  requireState(same(tags, body.tags) && sourceCommit === body.sourceCommit &&
    (body.origin !== 'INITIALIZATION_PLAN' || same({ image, sourceCommit, tags }, plan.live.webRelease)), 'PLATFORM_WEB_RELEASE_RECEIPT_MISMATCH')
  return { image, sourceCommit }
}
