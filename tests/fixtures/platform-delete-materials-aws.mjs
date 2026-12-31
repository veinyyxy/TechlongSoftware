import { readFile, writeFile } from 'node:fs/promises'

const missing = (providerCode, providerDetail) => Object.assign(new Error(providerCode), { providerCode, providerDetail })
export async function createOfflineTransport({ config, scope }) {
  const path = process.env.TECHLONG_DELETE_MATERIALS_TEST_STATE
  if (!path) throw new Error('OFFLINE_STATE_REQUIRED')
  const state = JSON.parse(await readFile(path, 'utf8'))
  const receipt = config.materials.preparation
  const base = receipt.foundationResources
  const role = base.webExecutionRole
  const owner = receipt.owner
  const tags = approval => [{ Key: 'techlong:foundation-owner', Value: owner }, { Key: 'techlong:foundation-prepare-approval', Value: approval }]
  let pendingSave = Promise.resolve()
  const save = () => {
    const bytes = JSON.stringify(state)
    pendingSave = pendingSave.then(() => writeFile(path, bytes))
    return pendingSave
  }
  const absent = code => { throw missing(code) }
  async function request(service, action, input, region) {
    state.calls.push(`${service}:${action}`)
    await save()
    if (service === 'sts' && action === 'get-caller-identity') return { Account: scope.account, Arn: scope.principalArn, UserId: scope.principalId }
    if (service === 'cloudformation') {
      if (action === 'describe-stacks') {
        const stack = state.stacks?.find(row => [row.StackName, row.StackId].includes(input.StackName))
        if (!stack) throw missing('ValidationError', `Stack with id ${input.StackName} does not exist`)
        return { Stacks: [stack] }
      }
      if (action === 'list-stacks') return { StackSummaries: state.stacks ?? [] }
      if (action === 'describe-stack-events') return { StackEvents: state.events ?? [] }
      if (action === 'get-template') return { TemplateBody: state.templates[input.StackName] }
      if (action === 'list-stack-resources') return { StackResourceSummaries: state.members?.[input.StackName] ?? [] }
      if (action === 'list-imports') return { Imports: [] }
    }
    if (service === 'dynamodb') {
      if (action === 'describe-table') return { Table: { TableArn: base.coordination.arn, TableId: base.coordination.id,
        TableStatus: 'ACTIVE', KeySchema: [{ AttributeName: 'operationKey', KeyType: 'HASH' }] } }
      if (action === 'list-tags-of-resource') return { Tags: [] }
      if (['put-item', 'delete-item', 'update-item'].includes(action)) return {}
    }
    if (service === 'ecr') {
      if (action === 'describe-repositories') return { repositories: [{ repositoryArn: base.repository.id }] }
      if (action === 'list-tags-for-resource') return { tags: [] }
      if (action === 'describe-images') return { imageDetails: [{}] }
      if (action === 'get-repository-policy') return absent('RepositoryPolicyNotFoundException')
    }
    if (service === 'kms' && action === 'describe-key') return { KeyMetadata: { Arn: base.kms.id, KeyId: base.kms.keyId, KeyManager: 'AWS' } }
    if (service === 'route53' && action === 'get-hosted-zone') return absent('NoSuchHostedZone')
    if (service === 'acm' && action === 'describe-certificate') return absent('ResourceNotFoundException')
    if (service === 'secretsmanager') {
      const stripe = state.stripeSecrets?.[input.SecretId]
      if (action === 'describe-secret') {
        if (stripe) return stripe
        if (!state.ca && !state.caPending) return absent('ResourceNotFoundException')
        const ca = receipt.resources.rdsCa
        return { ARN: ca.id, VersionIdsToStages: { [ca.versionId]: ['AWSCURRENT'] }, Tags: tags(ca.creationApproval),
          ...(state.caPending && { DeletedDate: '2027-01-01T00:00:00Z' }) }
      }
      if (action === 'get-resource-policy') return stripe?.resourcePolicy ? { ResourcePolicy: stripe.resourcePolicy } : {}
      if (action === 'delete-secret') {
        if (input.RecoveryWindowInDays !== 7 || input.ForceDeleteWithoutRecovery) throw new Error('UNSAFE_SECRET_DELETE')
        if (stripe) {
          if (stripe.resourcePolicy) throw new Error('SHARED_STRIPE_SECRET_DELETE')
          stripe.DeletedDate = '2027-01-01T00:00:00Z'
          state.stripeDeletes ??= []
          state.stripeDeletes.push(input.SecretId)
        } else {
          state.ca = false
          state.caPending = true
        }
        state.writes.push(`${service}:${action}`)
        await save()
        return {}
      }
    }
    if (service === 'ec2') {
      if (action === 'describe-vpcs') return absent('InvalidVpcID.NotFound')
      if (action === 'describe-internet-gateways') return absent('InvalidInternetGatewayID.NotFound')
      if (action === 'describe-regions') return { Regions: [{ RegionName: scope.region }] }
    }
    if (service === 'ecs' && action === 'list-task-definitions') return { taskDefinitionArns: [] }
    if (service === 'iam') {
      if (action === 'get-role') {
        if (!state.role) return absent('NoSuchEntity')
        return { Role: { Arn: role.arn, RoleId: state.roleId ?? role.roleId, Tags: tags(role.creationApproval),
          AssumeRolePolicyDocument: role.trust, PermissionsBoundary: { PermissionsBoundaryArn: role.boundary.arn } } }
      }
      if (action === 'get-policy') {
        if (!state.boundary) return absent('NoSuchEntity')
        return { Policy: { Arn: role.boundary.arn, PolicyId: role.boundary.id } }
      }
      if (action === 'list-policy-tags') return { Tags: tags(role.boundary.creationApproval) }
      if (action === 'list-role-policies') return { PolicyNames: state.inline ? ['TechlongPlatformFoundation'] : [], IsTruncated: false }
      if (action === 'list-attached-role-policies') return { AttachedPolicies: [], IsTruncated: false }
      if (action === 'list-instance-profiles-for-role') return { InstanceProfiles: [], IsTruncated: false }
      if (action === 'get-role-policy') return { RoleName: role.name, PolicyName: 'TechlongPlatformFoundation', PolicyDocument: role.currentPolicy }
      if (action === 'list-entities-for-policy') return { PolicyRoles: state.role ? [{ RoleName: role.name, RoleId: role.roleId }] : [], PolicyUsers: [], PolicyGroups: [], IsTruncated: false }
      if (action === 'list-policy-versions') return { Versions: [{ VersionId: 'v1', IsDefaultVersion: true }], IsTruncated: false }
      if (action === 'get-policy-version') return { PolicyVersion: { VersionId: 'v1', IsDefaultVersion: true,
        Document: state.boundaryDocumentChanged ? { Version: '2012-10-17', Statement: [] } : role.boundary.document } }
      if (action === 'delete-role-policy') state.inline = false
      else if (action === 'delete-role') state.role = false
      else if (action === 'delete-policy') state.boundary = false
      else throw new Error('UNEXPECTED_OFFLINE_IAM_REQUEST')
      state.writes.push(`${service}:${action}`)
      await save()
      if (action === 'delete-role' && state.loseResponse) throw missing('AWS_REQUEST_UNCONFIRMED')
      return {}
    }
    throw new Error('UNEXPECTED_OFFLINE_REQUEST')
  }
  return { request, readDatabase: async () => { state.databaseReads = (state.databaseReads ?? 0) + 1; await save(); throw new Error('OFFLINE_DATABASE_NOT_EXPECTED') } }
}
