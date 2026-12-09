import assert from 'node:assert/strict'
import test from 'node:test'
import { createPlatformDeleteAssets, planBucketDeleteGuard } from '../ops/platform-hosting-deploy-v1/platform-delete-assets.mjs'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'

const scope = { account: '123456789012', region: 'ca-central-1', partition: 'aws' }
const input = (kind, physicalId, data = {}, region = scope.region) => ({ kind, physicalId, data, region, id: kind + ':' + physicalId,
  ownership: 'exclusive', action: 'delete' })
const missing = code => Object.assign(new Error(code), { providerCode: code })

function fixture(answer) {
  const calls = []
  const intents = []
  const adapter = createPlatformDeleteAssets({ scope, request: async (service, action, params, region) => {
    calls.push({ service, action, params, region })
    return answer(action, params)
  } })
  const remove = item => adapter.removeAsset(item, { writeOnce: async (id, params, run) => {
    intents.push({ id, params })
    return run()
  } })
  return { ...adapter, calls, intents, remove }
}

test('an exact budget is checked and deleted through the account billing endpoint', async () => {
  const Budget = { BudgetName: 'Example zero spend', BudgetType: 'COST', TimeUnit: 'MONTHLY',
    BudgetLimit: { Amount: '1.0', Unit: 'USD' } }
  let exists = true
  const io = fixture((action, params) => {
    assert.deepEqual(params, { AccountId: scope.account, BudgetName: Budget.BudgetName })
    if (action === 'describe-budget') {
      if (!exists) throw missing('NotFoundException')
      return { Budget }
    }
    assert.equal(action, 'delete-budget')
    exists = false
    return {}
  })
  const target = input('aws-budget', Budget.BudgetName, { budgetType: 'COST', timeUnit: 'MONTHLY', amount: '1.0', currency: 'USD' }, 'global')
  assert.equal((await io.observeAsset({ ...target, data: { ...target.data, amount: '5.0' } })).state, 'unknown')
  assert.equal(io.intents.length, 0)
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'absent')
  assert.ok(io.calls.every(call => call.service === 'budgets' && call.region === 'us-east-1'))
})

test('an IAM role selected from inventory never detaches a managed policy or an instance profile', async () => {
  const name = 'OldCellRole'
  const arn = 'arn:aws:iam::' + scope.account + ':role/' + name
  const Role = { Arn: arn, RoleName: name, RoleId: 'AROAEXACT', CreateDate: '2026-07-01T00:00:00Z',
    AssumeRolePolicyDocument: { Statement: [{ Effect: 'Allow', Principal: { Service: 'cloudformation.amazonaws.com' } }] } }
  const existing = input('iam-role', arn, {}, 'global')
  let managed = [{ PolicyArn: 'arn:aws:iam::aws:policy/Example' }]
  let profiles = []
  let names = ['Legacy', 'LegacyTags']
  let deleted = false
  const io = fixture((action, params) => {
    assert.equal(params.RoleName, name)
    if (action === 'get-role') {
      if (deleted) throw missing('NoSuchEntity')
      return { Role }
    }
    if (action === 'list-role-policies') return { PolicyNames: names }
    if (action === 'list-attached-role-policies') return { AttachedPolicies: managed }
    if (action === 'list-instance-profiles-for-role') return { InstanceProfiles: profiles }
    if (action === 'delete-role-policy') names = names.filter(name => name !== params.PolicyName)
    else if (action === 'delete-role') {
      assert.deepEqual(names, [])
      deleted = true
    } else assert.fail(action)
    return {}
  })
  const observedAt = '2026-12-03T00:00:00Z'
  assert.equal((await io.prepareIamAsset(existing, { observedAt })).observation.code, 'IAM_ROLE_HAS_EXTERNAL_ASSOCIATIONS')
  managed = []
  profiles = [{ InstanceProfileName: 'LiveProfile' }]
  assert.equal((await io.prepareIamAsset(existing, { observedAt })).observation.code, 'IAM_ROLE_HAS_EXTERNAL_ASSOCIATIONS')
  profiles = []
  const plan = await io.prepareIamAsset(existing, { observedAt })
  assert.deepEqual(plan.observation.servicePrincipals, ['cloudformation.amazonaws.com'])
  assert.equal(plan.item.data.roleId, Role.RoleId)
  assert.deepEqual(io.intents, [])
  names.push('Unreviewed')
  await assert.rejects(io.remove(plan.item), /IAM_DELETE_CHILDREN_OR_IDENTITY_CHANGED/)
  assert.deepEqual(io.intents, [])
  names.pop()
  await io.remove(plan.item)
  assert.deepEqual(io.intents.map(row => row.params.PolicyName ?? row.params.RoleName), ['Legacy', 'LegacyTags', name])
  assert.equal(new Set(io.intents.map(row => row.id)).size, 3)
  assert.deepEqual(await io.observeAsset(plan.item), { state: 'absent' })
})

test('an IAM managed policy verifies binding and boundary usage before removing its non-default versions', async () => {
  const arn = 'arn:aws:iam::' + scope.account + ':policy/OldCellBoundary'
  const Policy = { Arn: arn, PolicyId: 'ANPAEXACT', CreateDate: '2026-07-01T00:00:00Z', AttachmentCount: 0,
    PermissionsBoundaryUsageCount: 1, DefaultVersionId: 'v2' }
  const existing = input('iam-policy', arn, {}, 'global')
  let versions = ['v1', 'v2', 'v3']
  let deleted = false
  const io = fixture((action, params) => {
    assert.equal(params.PolicyArn, arn)
    if (action === 'get-policy') {
      if (deleted) throw missing('NoSuchEntity')
      return { Policy }
    }
    if (action === 'list-policy-versions') return { Versions: versions.map(VersionId => ({ VersionId,
      IsDefaultVersion: VersionId === Policy.DefaultVersionId })) }
    if (action === 'delete-policy-version') {
      assert.notEqual(params.VersionId, Policy.DefaultVersionId)
      versions = versions.filter(id => id !== params.VersionId)
    } else if (action === 'delete-policy') {
      assert.deepEqual(versions, ['v2'])
      deleted = true
    } else assert.fail(action)
    return {}
  })
  const observedAt = '2026-12-03T00:00:00Z'
  assert.equal((await io.prepareIamAsset(existing, { observedAt })).observation.code, 'IAM_POLICY_STILL_REFERENCED')
  Policy.PermissionsBoundaryUsageCount = 0
  const plan = await io.prepareIamAsset(existing, { observedAt })
  assert.equal(plan.item.data.policyId, Policy.PolicyId)
  assert.deepEqual(plan.observation.nonDefaultVersions, ['v1', 'v3'])
  Policy.PolicyId = 'ANPAREPLACEMENT'
  await assert.rejects(io.remove(plan.item), /IAM_DELETE_IDENTITY_CHANGED/)
  Policy.PolicyId = 'ANPAEXACT'
  Policy.AttachmentCount = 1
  await assert.rejects(io.remove(plan.item), /IAM_POLICY_STILL_REFERENCED/)
  assert.deepEqual(io.intents, [])
  Policy.AttachmentCount = 0
  await io.remove(plan.item)
  assert.deepEqual(io.intents.map(row => row.params.VersionId ?? 'policy'), ['v1', 'v3', 'policy'])
  assert.deepEqual(await io.observeAsset(plan.item), { state: 'absent' })
})

test('API Gateway domain delete waits for both API and REST mappings and preserves the endpoint binding', async () => {
  const DomainName = 'api.example.test'
  const endpoint = 'd-bound.execute-api.ca-central-1.amazonaws.com'
  let actualEndpoint = endpoint
  let apiMapped = true
  let restMapped = true
  let deleted = false
  const io = fixture((action, input) => {
    assert.equal(input.DomainName, DomainName)
    if (action === 'get-domain-name') {
      if (deleted) throw missing('NotFoundException')
      return { DomainName, RoutingMode: 'API_MAPPING_ONLY', DomainNameConfigurations: [{ ApiGatewayDomainName: actualEndpoint,
        DomainNameStatus: 'AVAILABLE' }] }
    }
    if (action === 'get-api-mappings') return input.NextToken ? { Items: apiMapped ? [{ ApiId: 'api0123' }] : [] } :
      { Items: [], NextToken: 'page-two' }
    if (action === 'get-base-path-mappings') return { items: restMapped ? [{ restApiId: 'rest0123' }] : [] }
    assert.equal(action, 'delete-domain-name')
    deleted = true
    return {}
  })
  const target = input('apigatewayv2-domain', DomainName, { regionalDomainName: endpoint })
  assert.equal((await io.observeAsset(target)).mappings, 2)
  await assert.rejects(io.remove(target), /APIGATEWAY_DOMAIN_STILL_REFERENCED_OR_NOT_READY/)
  apiMapped = false
  await assert.rejects(io.remove(target), /APIGATEWAY_DOMAIN_STILL_REFERENCED_OR_NOT_READY/)
  restMapped = false
  actualEndpoint = 'd-replaced.execute-api.ca-central-1.amazonaws.com'
  await assert.rejects(io.remove(target), /EXACT_ASSET_NOT_READY_TO_REMOVE/)
  assert.deepEqual(io.intents, [])
  actualEndpoint = endpoint
  await io.remove(target)
  assert.deepEqual(io.intents.map(row => row.params), [{ DomainName }])
  assert.deepEqual(await io.observeAsset(target), { state: 'absent' })
})

test('API Gateway exact API and VPC Link use provider keys and preserve an asynchronous deletion state', async () => {
  const api = input('apigatewayv2-api', 'api0123', { name: 'old-api', protocol: 'HTTP', createdAt: '2026-07-01T00:00:00Z' })
  const link = input('apigatewayv2-vpc-link', 'link001', { name: 'old-link', securityGroupIds: ['sg-001', 'sg-002'] })
  let apiExists = true
  let linkState = 'AVAILABLE'
  const io = fixture((action, params) => {
    if (action === 'get-api' || action === 'delete-api') {
      assert.deepEqual(params, { ApiId: api.physicalId })
      if (!apiExists) throw missing('NotFoundException')
      if (action === 'get-api') return { ApiId: params.ApiId, Name: 'old-api', ProtocolType: 'HTTP',
        CreatedDate: '2026-07-01T00:00:00Z' }
      apiExists = false
      return {}
    }
    assert.deepEqual(params, { VpcLinkId: link.physicalId })
    if (!linkState) throw missing('NotFoundException')
    if (action === 'get-vpc-link') return { VpcLinkId: params.VpcLinkId, Name: 'old-link', VpcLinkStatus: linkState,
      SecurityGroupIds: ['sg-002', 'sg-001'] }
    assert.equal(action, 'delete-vpc-link')
    linkState = 'DELETING'
    return {}
  })
  await io.remove(api)
  await io.remove(link)
  assert.deepEqual(await io.observeAsset(api), { state: 'absent' })
  assert.deepEqual(await io.observeAsset(link), { state: 'pending', lifecycle: 'DELETING' })
  await assert.rejects(io.remove(link), /EXACT_ASSET_NOT_READY_TO_REMOVE/)
  linkState = null
  assert.deepEqual(await io.observeAsset(link), { state: 'absent' })
  assert.equal(io.intents.length, 2)
})

test('shared bucket cleanup reads every page and sends only the approved version to the owning region', async () => {
  const bucketOwnerAccount = '999999999999'
  const version = { Key: 'platform/uploads/report.pdf', VersionId: 'reviewed-version', ETag: '"etag"' }
  let removed = false
  const io = fixture((action, params) => {
    if (action === 'list-object-versions') {
      return params.KeyMarker
        ? { Versions: removed ? [] : [version], IsTruncated: false }
        : { Versions: [{ ...version, VersionId: 'unrelated-version' }], IsTruncated: true,
          NextKeyMarker: version.Key, NextVersionIdMarker: 'marker' }
    }
    assert.equal(action, 'delete-object')
    removed = true
    return {}
  })
  const target = { ...input('bucket-object', 'object-pin', {
    bucket: 'existing-shared-bucket', key: version.Key, versionId: version.VersionId,
    etag: version.ETag, bucketOwnerAccount,
  }, 'us-east-1'), ownership: 'shared-association', action: 'detach' }
  assert.equal((await io.observeAsset(target)).state, 'present')
  await io.remove(target)
  assert.deepEqual(io.intents.map(row => row.params), [{
    Bucket: 'existing-shared-bucket', ExpectedBucketOwner: bucketOwnerAccount, Key: version.Key, VersionId: version.VersionId,
  }])
  assert.ok(io.calls.every(call => call.region === 'us-east-1'))
  assert.ok(io.calls.every(call => call.params.ExpectedBucketOwner === bucketOwnerAccount))
  assert.equal((await io.observeAsset(target)).state, 'absent')
})

test('owned bucket requires independent empty versions, multipart uploads and current objects before exact deletion', async () => {
  const bucket = 'owned-platform-media'
  const bucketTarget = input('bucket', bucket, { bucketRegion: scope.region }, 'us-east-1')
  const key = 'tenants/sample/products/old.jpg'
  const etag = '"file-hash"'
  let present = true
  let malformed = false
  let deletedBucket = false
  const io = fixture((action, params) => {
    assert.equal(params.ExpectedBucketOwner, scope.account)
    assert.equal(params.Bucket, bucket)
    if (deletedBucket) throw missing('NoSuchBucket')
    if (action === 'list-multipart-uploads' || action === 'list-object-versions') return { IsTruncated: false }
    if (action === 'get-bucket-versioning') return {}
    if (action === 'list-objects-v2') {
      if (malformed) return { Contents: [] }
      return { IsTruncated: false, ...(present && { Contents: [{ Key: key, ETag: etag, Size: 6 }] }) }
    }
    if (action === 'delete-object') {
      assert.deepEqual(params, { Bucket: bucket, ExpectedBucketOwner: scope.account, Key: key, IfMatch: etag })
      present = false
    } else if (action === 'delete-bucket') deletedBucket = true
    else assert.fail(action)
    return {}
  })
  await assert.rejects(io.remove(bucketTarget), /S3_BUCKET_NOT_EMPTY/)
  assert.equal(io.intents.length, 0)
  await io.remove(input('bucket-object', 'reviewed-file', { bucket, key, versionId: 'null', etag, size: 6 }))
  malformed = true
  assert.deepEqual(await io.observeAsset(bucketTarget), { state: 'unknown', code: 'S3_LISTING_UNCONFIRMED' })
  await assert.rejects(io.remove(bucketTarget), /S3_LISTING_UNCONFIRMED/)
  malformed = false
  await io.remove(bucketTarget)
  assert.equal((await io.observeAsset(bucketTarget)).state, 'absent')
  assert.ok(io.calls.every(call => call.region === scope.region))
  assert.equal(io.intents.length, 2)
})

test('the exact suspended-bucket delete marker and multipart upload may be purged in an owned bucket', async () => {
  const bucket = 'owned-platform-media'
  const key = 'tenants/example/object'
  const marker = { Key: key, VersionId: 'null', LastModified: '2026-12-02T01:07:00.000Z' }
  const upload = { Key: key, UploadId: 'upload-pin', Initiated: '2026-12-02T01:08:00.000Z' }
  const sibling = { ...upload, UploadId: 'unreviewed' }
  let markers = [marker]
  let uploads = [upload, sibling]
  const io = fixture((action, params) => {
    if (action === 'get-bucket-versioning') return { Status: 'Suspended' }
    if (action === 'list-object-versions') return { IsTruncated: false, DeleteMarkers: markers }
    if (action === 'list-multipart-uploads') return { IsTruncated: false, Uploads: uploads }
    if (action === 'delete-object') {
      assert.deepEqual(params, { Bucket: bucket, ExpectedBucketOwner: scope.account, Key: key, VersionId: 'null' })
      markers = []
    } else if (action === 'abort-multipart-upload') {
      assert.deepEqual(params, { Bucket: bucket, ExpectedBucketOwner: scope.account, Key: key, UploadId: upload.UploadId })
      uploads = [sibling]
    } else assert.fail(action)
    return {}
  })
  const tombstone = input('bucket-object', 'reviewed-marker', {
    bucket, key, versionId: marker.VersionId, lastModified: marker.LastModified, deleteMarker: true,
  })
  const multipart = input('bucket-upload', 'reviewed-upload', { bucket, key, uploadId: upload.UploadId, initiated: upload.Initiated })
  await assert.rejects(io.remove({ ...tombstone, ownership: 'shared-association', action: 'detach' }), /NOT_READY_TO_REMOVE/)
  await assert.rejects(io.remove({ ...multipart, ownership: undefined }), /OUTSIDE_OWNERSHIP/)
  assert.equal(io.intents.length, 0)
  await io.remove(tombstone)
  await io.remove(multipart)
  assert.equal((await io.observeAsset(tombstone)).state, 'absent')
  assert.equal((await io.observeAsset(multipart)).state, 'absent')
  assert.equal((await io.observeAsset(input('bucket', bucket))).empty, false)
  assert.equal(io.intents.length, 2)
})

test('owned S3 delete guard removes only pinned deny actions and independently confirms the changed policy', async () => {
  const bucket = 'owned-retained-baseline'
  const arn = 'arn:aws:s3:::' + bucket
  const tls = { Effect: 'Deny', Principal: '*', Action: 's3:*', Resource: [arn, arn + '/*'],
    Condition: { Bool: { 'aws:SecureTransport': 'false' } } }
  const protectedPrefix = { Effect: 'Deny', Principal: '*', Action: ['s3:DeleteObject', 's3:DeleteObjectVersion', 's3:PutObject'],
    Resource: arn + '/baseline/*' }
  const original = { Version: '2012-10-17', Statement: [tls, protectedPrefix] }
  const reduced = { ...original, Statement: [tls, { ...protectedPrefix, Action: ['s3:PutObject'] }] }
  const guard = input('s3-delete-policy-guard', arn, { ...planBucketDeleteGuard(original, arn), bucket })
  let current = original
  const io = fixture((action, params) => {
    assert.equal(params.ExpectedBucketOwner, scope.account)
    assert.equal(params.Bucket, bucket)
    if (action === 'get-public-access-block') return { PublicAccessBlockConfiguration: { BlockPublicAcls: true,
      IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } }
    if (action === 'get-bucket-ownership-controls') return { OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] } }
    if (action === 'get-bucket-policy') return { Policy: JSON.stringify(current) }
    assert.equal(action, 'put-bucket-policy')
    current = JSON.parse(params.Policy)
    return {}
  })
  assert.deepEqual(await io.observeAsset(guard), { state: 'present' })
  await io.remove(guard)
  assert.deepEqual(current, reduced)
  assert.equal((await io.observeAsset(guard)).state, 'absent')
  assert.equal(io.calls.at(-1).action, 'get-bucket-policy')
  assert.equal(io.intents.length, 1)
})

test('S3 delete guard rejects drift, shared ownership and nonprivate buckets before a write', async () => {
  const bucket = 'owned-media-bucket'
  const arn = 'arn:aws:s3:::' + bucket
  const deny = { Effect: 'Deny', Principal: '*', Action: 's3:DeleteObject', Resource: arn + '/baseline/*' }
  const unrelated = { ...deny, Action: 's3:PutObject' }
  const original = { Statement: [deny, unrelated] }
  const guard = input('s3-delete-policy-guard', bucket, planBucketDeleteGuard(original, arn))
  assert.equal(planBucketDeleteGuard({ Statement: [unrelated] }, arn), null)
  assert.throws(() => planBucketDeleteGuard({ Statement: [deny] }, arn), /S3_BUCKET_POLICY_WOULD_BE_EMPTY/)
  assert.throws(() => planBucketDeleteGuard({ Statement: [{ ...deny, Resource: '*' }, unrelated] }, arn),
    /S3_BUCKET_POLICY_SCOPE_CHANGED/)
  assert.throws(() => planBucketDeleteGuard({ Statement: [deny, { ...unrelated, Effect: 'Allow' }] }, arn),
    /S3_BUCKET_POLICY_SCOPE_CHANGED/)
  let isPrivate = true
  let current = { Statement: [deny, { ...unrelated, Sid: 'Changed' }] }
  const io = fixture(action => {
    if (action === 'get-public-access-block') return { PublicAccessBlockConfiguration: { BlockPublicAcls: true,
      IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: isPrivate } }
    if (action === 'get-bucket-ownership-controls') return { OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] } }
    assert.equal(action, 'get-bucket-policy')
    return { Policy: JSON.stringify(current) }
  })
  await assert.rejects(io.remove({ ...guard, ownership: 'shared-association', action: 'detach' }), /ASSET_OPERATION_OUTSIDE_OWNERSHIP/)
  assert.deepEqual(await io.observeAsset(guard), { state: 'unknown', code: 'S3_BUCKET_POLICY_SCOPE_CHANGED' })
  await assert.rejects(io.remove(guard), /S3_BUCKET_POLICY_SCOPE_CHANGED/)
  current = original
  isPrivate = false
  await assert.rejects(io.remove(guard), /S3_BUCKET_POLICY_REQUIRES_PRIVATE_OWNED_BUCKET/)
  assert.equal(io.intents.length, 0)
})

test('shared Route 53 record drift does not submit a change and exact removal leaves the hosted zone intact', async () => {
  const zoneId = 'Z123ABCDEF'
  const record = { Name: 'tenant.example.com.', Type: 'CNAME', TTL: 60, ResourceRecords: [{ Value: 'old.example.net.' }] }
  let actual = { ...record, TTL: 300 }
  const io = fixture((action, params) => {
    if (action === 'get-hosted-zone') return { HostedZone: { Id: '/hostedzone/' + zoneId, Name: 'example.com.' } }
    if (action === 'list-resource-record-sets') return { IsTruncated: false, ResourceRecordSets: actual ? [actual] : [] }
    assert.equal(action, 'change-resource-record-sets')
    assert.deepEqual(params.ChangeBatch.Changes, [{ Action: 'DELETE', ResourceRecordSet: record }])
    actual = null
    return {}
  })
  const target = input('dns-record', 'exact-record', { zoneId, resourceRecordSet: record })
  assert.equal((await io.observeAsset(target)).state, 'unknown')
  await assert.rejects(io.remove(target), /EXACT_ASSET_NOT_READY/)
  assert.equal(io.intents.length, 0)
  actual = record
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'detached')
  assert.ok(!io.calls.some(call => call.action === 'delete-hosted-zone'))
})

test('an exclusive domain with renewal already disabled still needs actual registrar deletion and absence', async () => {
  const DomainName = 'retire.example'
  const registryDomainId = 'reviewed-registry-domain'
  const target = input('registered-domain', DomainName, { registryDomainId })
  const inProgress = 'registrar-operation'
  let state = 'registered'
  let actualId = 'different-registration'
  const io = fixture((action, params) => {
    if (action === 'list-domains') {
      assert.deepEqual(params.FilterConditions, [{ Name: 'DomainName', Operator: 'BEGINS_WITH', Values: [DomainName] }])
      return params.Marker ? { Domains: state === 'deleted' ? [] : [{ DomainName }] }
        : { NextPageMarker: 'next', Domains: [{ DomainName: DomainName + '-unrelated.com' }] }
    }
    if (action === 'get-domain-detail') return { DomainName, AutoRenew: false, RegistryDomainId: actualId }
    if (action === 'list-operations') {
      assert.deepEqual(params, { Status: ['SUBMITTED', 'IN_PROGRESS'], Type: ['DELETE_DOMAIN'] })
      return { Operations: state === 'pending' ? [{ DomainName, Type: 'DELETE_DOMAIN', Status: 'IN_PROGRESS', OperationId: inProgress }] : [] }
    }
    assert.equal(action, 'delete-domain')
    assert.deepEqual(params, { DomainName })
    state = 'pending'
    return { OperationId: inProgress }
  })
  await assert.rejects(io.remove({ ...target, ownership: 'shared-association', action: 'detach' }), /OUTSIDE_OWNERSHIP/)
  await assert.rejects(io.remove(input('domain-renewal', DomainName)), /OUTSIDE_OWNERSHIP/)
  await assert.rejects(io.remove(target), /NOT_READY_TO_REMOVE/)
  assert.equal(io.intents.length, 0)
  actualId = registryDomainId
  assert.deepEqual(await io.observeAsset(target), { state: 'present', autoRenew: false, expiresAt: null })
  await io.remove(target)
  assert.deepEqual(await io.observeAsset(target), { state: 'pending', operationId: inProgress })
  state = 'deleted'
  assert.equal((await io.observeAsset(target)).state, 'absent')
  assert.ok(io.calls.every(call => call.region === 'us-east-1'))
  assert.equal(io.intents.length, 1)
})

test('secret recovery and KMS scheduled deletion report pending, and permission failures never report absence', async () => {
  const secret = 'arn:aws:secretsmanager:ca-central-1:123456789012:secret:sample-abCdEF'
  const key = 'arn:aws:kms:ca-central-1:123456789012:key/00000000-0000-0000-0000-000000000001'
  let state = 'active'
  const when = '2026-12-10T00:00:00Z'
  const io = fixture((action, params) => {
    if (action === 'describe-secret') return { ARN: secret, ...(state === 'scheduled' && { DeletedDate: when }) }
    if (action === 'delete-secret') {
      assert.equal(params.RecoveryWindowInDays, 7)
      state = 'scheduled'
      return {}
    }
    if (action === 'describe-key') {
      if (state === 'denied') throw missing('AccessDeniedException')
      return { KeyMetadata: { Arn: key, KeyManager: 'CUSTOMER', KeyState: 'PendingDeletion', DeletionDate: when } }
    }
    assert.fail(action)
  })
  const target = input('secret', secret, { recoveryWindowDays: 7 })
  await io.remove(target)
  assert.deepEqual(await io.observeAsset(target), { state: 'pending', reconcileAfter: when })
  assert.equal((await io.observeAsset(input('kms-key', key))).state, 'pending')
  state = 'denied'
  assert.deepEqual(await io.observeAsset(input('kms-key', key)), { state: 'unknown', code: 'AccessDeniedException' })
})

test('exclusive secret defaults to no recovery and is pending until the resource itself disappears', async () => {
  const arn = 'arn:aws:secretsmanager:ca-central-1:123456789012:secret:runtime-role-pQr123'
  const target = input('secret', arn)
  const keyArn = 'arn:aws:kms:ca-central-1:123456789012:key/00000000-0000-0000-0000-000000000002'
  const key = input('kms-key', keyArn)
  let keyScheduled = false
  let state = 'replicated'
  const io = fixture((action, params) => {
    if (action === 'describe-key') return { KeyMetadata: { Arn: keyArn, KeyManager: 'CUSTOMER', KeyState: keyScheduled ? 'PendingDeletion' : 'Enabled' } }
    if (action === 'schedule-key-deletion') {
      assert.deepEqual(params, { KeyId: keyArn, PendingWindowInDays: 7 })
      keyScheduled = true
      return {}
    }
    if (action === 'describe-secret') {
      if (state === 'deleted') throw missing('ResourceNotFoundException')
      return { ARN: arn, PrimaryRegion: scope.region,
        ...(state === 'replicated' && { ReplicationStatus: [{ Region: 'us-east-1' }] }),
        ...(state === 'pending' && { DeletedDate: '2026-12-02T12:00:00Z' }) }
    }
    assert.equal(action, 'delete-secret')
    assert.deepEqual(params, { SecretId: arn, ForceDeleteWithoutRecovery: true })
    state = 'pending'
    return {}
  })
  await assert.rejects(io.remove(target), /SECRET_REPLICATION_REQUIRES_RETIREMENT/)
  assert.equal(io.intents.length, 0)
  state = 'active'
  assert.deepEqual(await io.observeAsset(target), { state: 'present', deletion: { ForceDeleteWithoutRecovery: true } })
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'pending')
  state = 'deleted'
  assert.equal((await io.observeAsset(target)).state, 'absent')
  await io.remove(key)
  assert.equal((await io.observeAsset(key)).state, 'pending')
})

test('CloudFront uses a pinned configuration and latest ETag, disables before attempting deletion', async () => {
  const id = 'EDISTRIBUTION'
  const arn = 'arn:aws:cloudfront::' + scope.account + ':distribution/' + id
  const original = { Enabled: true, CallerReference: 'original-distribution', Comment: 'approved' }
  let config = original
  const io = fixture((action, params) => {
    if (!config) throw missing('NoSuchDistribution')
    if (action === 'get-distribution') return { ETag: 'etag1', Distribution: { Id: id, ARN: arn, Status: 'Deployed', DistributionConfig: config } }
    if (action === 'get-distribution-config') return { ETag: 'etag2', DistributionConfig: config }
    assert.equal(params.IfMatch, 'etag2')
    if (action === 'update-distribution') config = params.DistributionConfig
    else if (action === 'delete-distribution') config = null
    return {}
  })
  const target = input('distribution', id, { distributionArn: arn, configSha256: hash(original) })
  await assert.rejects(io.remove({ ...target, action: 'detach', ownership: 'shared-association' }), /OUTSIDE_OWNERSHIP/)
  assert.equal(io.intents.length, 0)
  await io.remove(target)
  assert.deepEqual(config, { ...original, Enabled: false })
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'absent')
})

test('CloudFront media OAC and viewer function are independently verified and delete only with current ETag', async () => {
  const id = 'EORIGINCONTROL'
  const name = 'tenant-product-images'
  const functionArn = 'arn:aws:cloudfront::' + scope.account + ':function/' + name
  const createdTime = '2026-12-02T01:00:00.000Z'
  let currentTime = '2026-12-02T02:00:00.000Z'
  let oacDeleted = false
  let functionDeleted = false
  const io = fixture((action, params) => {
    if (action === 'get-origin-access-control') {
      if (oacDeleted) throw missing('NoSuchOriginAccessControl')
      return { OriginAccessControl: { Id: id, OriginAccessControlConfig: { Name: 'owned-media' } }, ETag: 'oac-etag' }
    }
    if (action === 'describe-function') {
      assert.deepEqual(params, { Name: name, Stage: 'DEVELOPMENT' })
      if (functionDeleted) throw missing('NoSuchFunctionExists')
      return { FunctionSummary: { Name: name, FunctionMetadata: { FunctionARN: functionArn, CreatedTime: currentTime } }, ETag: 'function-etag' }
    }
    if (action === 'delete-origin-access-control') {
      assert.deepEqual(params, { Id: id, IfMatch: 'oac-etag' })
      oacDeleted = true
    } else if (action === 'delete-function') {
      assert.deepEqual(params, { Name: name, IfMatch: 'function-etag' })
      functionDeleted = true
    } else assert.fail(action)
    return {}
  })
  const origin = input('origin-access-control', id, { name: 'owned-media' }, 'global')
  const viewer = input('cloudfront-function', name, { functionArn, createdTime }, 'global')
  assert.equal((await io.observeAsset(origin)).state, 'present')
  await assert.rejects(io.remove(viewer), /NOT_READY_TO_REMOVE/)
  assert.equal(io.intents.length, 0)
  currentTime = createdTime
  assert.equal((await io.observeAsset({ ...viewer, physicalId: functionArn })).state, 'present')
  await io.remove(origin)
  await io.remove({ ...viewer, physicalId: functionArn })
  assert.equal((await io.observeAsset(origin)).state, 'absent')
  assert.equal((await io.observeAsset(viewer)).state, 'absent')
})

test('an EC2 key pair deletes by immutable regional ID and checks an audited key name', async () => {
  const keyId = 'key-00000000000000001'
  const target = input('ec2-key-pair', keyId, { keyName: 'example-key' }, 'us-east-1')
  let name = 'different-key'
  let deleted = false
  const io = fixture((action, params) => {
    if (action === 'describe-key-pairs') {
      assert.deepEqual(params, { KeyPairIds: [keyId], IncludePublicKey: false })
      if (deleted) throw missing('InvalidKeyPair.NotFound')
      return { KeyPairs: [{ KeyPairId: keyId, KeyName: name }] }
    }
    assert.equal(action, 'delete-key-pair')
    assert.deepEqual(params, { KeyPairId: keyId })
    deleted = true
    return { Return: true, KeyPairId: keyId }
  })
  await assert.rejects(io.remove(target), /EXACT_ASSET_NOT_READY_TO_REMOVE/)
  assert.equal(io.intents.length, 0)
  assert.equal((await io.observeAsset({ ...target, physicalId: 'sg-00000000000000001' })).code, 'EC2_KEY_PAIR_ID_SCOPE')
  name = 'example-key'
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'absent')
  assert.ok(io.calls.every(call => call.service === 'ec2' && call.region === 'us-east-1'))
})

test('rules emitted by inventory use provider direction for exact readback and revoke', async () => {
  const ruleId = 'sgr-00000000000000001'
  const groupId = 'sg-00000000000000001'
  const target = input('security-group-rule', ruleId, { egress: true, groupId })
  let present = true
  const io = fixture((action, params) => {
    if (action === 'describe-security-group-rules') {
      assert.deepEqual(params, { SecurityGroupRuleIds: [ruleId] })
      if (!present) throw missing('InvalidSecurityGroupRuleId.NotFound')
      return { SecurityGroupRules: [{ SecurityGroupRuleId: ruleId, GroupId: groupId, IsEgress: true }] }
    }
    assert.equal(action, 'revoke-security-group-egress')
    assert.deepEqual(params, { SecurityGroupRuleIds: [ruleId], GroupId: groupId })
    present = false
    return {}
  })
  assert.equal((await io.observeAsset(target)).state, 'present')
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'absent')
})

test('AWS Backup deletion pins recovery point, source and same-account vault with independent readback', async () => {
  const vault = 'owned-backup-vault'
  const recoveryPointArn = 'arn:aws:backup:us-east-1:' + scope.account + ':recovery-point:point-id'
  const resourceArn = 'arn:aws:rds:ca-central-1:' + scope.account + ':db:owned-control'
  const vaultArn = 'arn:aws:backup:us-east-1:' + scope.account + ':backup-vault:' + vault
  const approved = { BackupVaultName: vault, RecoveryPointArn: recoveryPointArn }
  const target = input('backup-recovery-point', recoveryPointArn, {
    backupVaultName: vault, recoveryPointArn, resourceArn,
  }, 'us-east-1')
  let boundVaultArn = vaultArn + '-different'
  let gone = false
  const io = fixture((action, params) => {
    assert.deepEqual(params, approved)
    if (action === 'describe-recovery-point') {
      if (gone) throw missing('ResourceNotFoundException')
      return { ...approved, BackupVaultArn: boundVaultArn, ResourceArn: resourceArn, Status: 'COMPLETED' }
    }
    assert.equal(action, 'delete-recovery-point')
    gone = true
    return {}
  })
  await assert.rejects(io.remove(target), /NOT_READY_TO_REMOVE/)
  assert.equal(io.intents.length, 0)
  boundVaultArn = vaultArn
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'absent')
  assert.ok(io.calls.every(call => call.region === 'us-east-1'))
})

test('a shared DynamoDB ownership row uses an atomic owner condition and never deletes its table', async () => {
  const tableName = 'shared-ownership'
  const tableArn = 'arn:aws:dynamodb:ca-central-1:' + scope.account + ':table/' + tableName
  const data = { tableName, tableArn, tableId: 'immutable-table-id', key: { resourceId: { S: 'reviewed-key' } },
    ownerAttribute: 'platformOwner', ownerValue: 'the-platform' }
  const target = { ...input('ddb-record', 'exact-reviewed-row', data), action: 'detach', ownership: 'shared-association' }
  let owner = 'another-platform'
  const io = fixture((action, params) => {
    if (action === 'describe-table') return { Table: { TableArn: tableArn, TableId: data.tableId,
      KeySchema: [{ AttributeName: 'resourceId', KeyType: 'HASH' }] } }
    if (action === 'get-item') {
      assert.equal(params.ProjectionExpression, '#ownership')
      return owner ? { Item: { platformOwner: { S: owner } } } : {}
    }
    assert.equal(action, 'delete-item')
    assert.equal(params.ConditionExpression, '#ownership = :approved_owner')
    assert.deepEqual(params.Key, data.key)
    assert.deepEqual(params.ExpressionAttributeValues, { ':approved_owner': { S: 'the-platform' } })
    owner = null
    return {}
  })
  await assert.rejects(io.remove(target), /NOT_READY_TO_REMOVE/)
  assert.equal(io.intents.length, 0)
  owner = 'the-platform'
  await io.remove(target)
  assert.equal((await io.observeAsset(target)).state, 'detached')
  assert.equal(io.intents.length, 1)
})
