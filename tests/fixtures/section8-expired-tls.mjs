import assert from 'node:assert/strict'
import { randomUUID, X509Certificate } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { canonicalJson, sha256Hex } from '../../lib/deployments/execution/hash.ts'
import { tenantRuntimeManagementSecretExactJsonKeys } from '../../lib/deployments/execution/tenant-aws-one-shot-adapters.ts'
import { renderFirstOpenTenantExecutionStack } from '../../ops/platform-hosting-v1/first-open-tenant-media.ts'
import { keyEntries, openTenantManagementTlsAwsRotation, replaceTemplatePin } from '../../ops/platform-hosting-v1/tenant-management-tls-aws.ts'
import { verifyTenantManagementEndpoint } from '../../ops/platform-hosting-v1/tenant-management-tls-probe.ts'
import tls from '../../ops/platform-hosting-v1/tenant-management-tls.cjs'
import { rotateTenantManagementTlsMain } from '../../scripts/rotate-tenant-management-tls.ts'

export async function runSection8ExpiredTls({ environment, tenant, runtimeTls, deployManagementTls,
  setManagementReadUnavailable, managementVerificationPorts, checkUnaffectedDuringOutage, readActiveSource, historicalStopCount }) {
  const { binding, bindingSha256, workloadTemplate, workloadTags, workloadRotation,
    approval: openingApproval, approvedScope } = tenant.retirement
  assert.equal(await sha256Hex(binding), bindingSha256)
  assert.equal(await sha256Hex(workloadTemplate), binding.management.stack.templateSha256)
  assert.ok(workloadRotation && binding.tenantExecution)
  const { service: openingService, taskDefinition: openingDefinition, tasks: openingTasks, parameters } = workloadRotation
  const { FirstOpenExecutionId, ...reviewedParameters } = parameters
  assert.equal(FirstOpenExecutionId, tenant.executionId)
  assert.equal(await sha256Hex(reviewedParameters), binding.management.stack.parametersSha256)
  const { account, region } = environment
  const cluster = environment.ingress.clusterArn
  const { tenantStackId: stackId, tenantServiceArn: serviceArn, executionId, instanceId } = tenant
  const { applicationSecret, tenantExecution: role } = binding
  const { arn, versionId: previousVersion, managementTlsFingerprintSha256: fingerprint } = applicationSecret
  assert.deepEqual([tenant.runtimeSecretArn, tenant.runtimeSecretVersionId, tenant.certificateFingerprintSha256,
    tenant.tenantExecutionRoleArn], [arn, previousVersion, fingerprint, role.roleArn])
  const hostname = binding.selection.hostname
  const retiredCertificate = new X509Certificate(runtimeTls.management_tls_certificate)
  assert.equal(tls.inspectTenantManagementTls(runtimeTls, hostname).managementTlsFingerprintSha256, fingerprint)
  const expiresAt = Date.parse(retiredCertificate.validTo)
  const now = () => expiresAt + 1_000
  assert.throws(() => tls.inspectTenantManagementTls(runtimeTls, hostname, { now: now(), fingerprint }),
    /TENANT_MANAGEMENT_TLS_CERTIFICATE/)
  const candidateVersionId = randomUUID()
  const operatorArn = `arn:aws:iam::${account}:role/section8-offline-rotation-operator`
  const plan = { environment, operatorArn, instanceId, workspaceId: binding.selection.workspaceId,
    deploymentId: binding.scope.deploymentId, executionId, hostname, stackId, serviceArn,
    templateSha256: binding.management.stack.templateSha256, previous: { arn, versionId: previousVersion, managementTlsFingerprintSha256: fingerprint },
    candidateVersionId, executionRole: { fence: binding.management.fence, role } }
  const approval = await sha256Hex(plan)
  const fence = binding.management.fence
  const { identity } = fence.resourceFence
  const sourceTags = {
    AppInstanceId: instanceId, WorkspaceId: plan.workspaceId, DeploymentId: plan.deploymentId,
    ProductId: identity.productId, CellId: identity.cellKey, EnvironmentKey: environment.environmentKey,
    ResourceGeneration: String(fence.resourceFence.generation), ExternalOperationEpoch: String(fence.epoch),
    ExternalOperationIntent: fence.intent, ExternalOperationMarker: fence.marker, ExternalOperationHash: fence.operationHash,
  }
  for (const [key, expected] of Object.entries(sourceTags)) assert.equal(workloadTags[key], expected)
  const businessKeys = tenantRuntimeManagementSecretExactJsonKeys.filter(key => !key.startsWith('management_tls_'))
  const initialMaterial = { ...Object.fromEntries(businessKeys.map(key => [key, `offline:${instanceId}:${key}`])), ...runtimeTls }
  const candidateStage = 'techlong-tls-' + candidateVersionId
  const initialDefinition = openingDefinition.taskDefinitionArn
  const candidateDefinition = initialDefinition.replace(/:(\d+)$/, (_, revision) => `:${Number(revision) + 1}`)
  assert.notEqual(initialDefinition, candidateDefinition)
  assert.equal(openingService.serviceArn, serviceArn)
  assert.equal(openingService.clusterArn, cluster)
  assert.equal(openingService.taskDefinition, initialDefinition)
  assert.equal(openingDefinition.executionRoleArn, role.roleArn)
  assert.equal(openingTasks.length, openingService.desiredCount)
  assert.equal(openingTasks.length, 1)
  const initialTasks = openingTasks.map(task => ({ ...task, desiredStatus: 'RUNNING', healthStatus: 'UNHEALTHY' }))
  const replacementTask = structuredClone(openingTasks[0])
  const attachment = replacementTask.attachments.find(row => row.type === 'ElasticNetworkInterface')
  const subnet = attachment.details.find(row => row.name === 'subnetId').value
  const eni = attachment.details.find(row => row.name === 'networkInterfaceId')
  const ip = attachment.details.find(row => row.name === 'privateIPv4Address')
  const transition = value => value.slice(0, -1) + (value.endsWith('1') ? '2' : '1')
  eni.value = transition(eni.value)
  ip.value = transition(ip.value)
  replacementTask.taskArn = transition(replacementTask.taskArn)
  replacementTask.taskDefinitionArn = candidateDefinition
  replacementTask.containers[0].networkInterfaces[0].privateIpv4Address = ip.value
  const taskPrefix = initialTasks[0].taskArn.slice(0, initialTasks[0].taskArn.lastIndexOf('/') + 1)
  const historicalTasks = new Map([[initialTasks[0].taskArn, { ...initialTasks[0], desiredStatus: 'STOPPED', lastStatus: 'STOPPED' }]])
  for (let index = 1; historicalTasks.size < historicalStopCount; index++) {
    const taskArn = taskPrefix + index.toString(16).padStart(32, '0')
    if (taskArn !== replacementTask.taskArn && !historicalTasks.has(taskArn)) historicalTasks.set(taskArn, {
      taskArn, clusterArn: cluster, group: `service:${openingService.serviceName}`, taskDefinitionArn: initialDefinition,
      desiredStatus: 'STOPPED', lastStatus: 'STOPPED',
    })
  }
  const historyArns = [...historicalTasks.keys()]
  const historyReads = []
  const expectedPageSizes = Array.from({ length: Math.ceil(historicalStopCount / 100) },
    (_, page) => Math.min(100, historicalStopCount - page * 100))
  const managementStatuses = []
  const { tokenProvider, configurationHash, request } = managementVerificationPorts(ip.value, status => managementStatuses.push(status))
  assert.equal(configurationHash, binding.scope.configurationHash)
  const setCandidateHealth = status => {
    replacementTask.healthStatus = status
    replacementTask.containers[0].healthStatus = status
  }
  setCandidateHealth('UNKNOWN')
  const replacements = [replacementTask]
  const successfulManagementStatus = () => managementStatuses.filter(status => status === 200).length
  const rolePlan = (versionId, overlap) => renderFirstOpenTenantExecutionStack({ environment, fence: plan.executionRole.fence,
    boundaryArn: role.boundaryProof.arn, applicationSecret: { arn, versionId } }, overlap && { arn, versionId: overlap })
  const rolePlans = { previous: rolePlan(previousVersion), overlap: rolePlan(previousVersion, candidateVersionId),
    candidate: rolePlan(candidateVersionId) }
  const writes = []
  let roleState = 'previous', generationCount = 0, candidateMaterial, switched = false, draining = false, receipt
  let sourceZeroRunning = false, sourceUnhealthyReads = 0, sourceZeroRunningReads = 0
  let sourceGuardReads = 0
  const currentDefinition = () => switched ? candidateDefinition : initialDefinition
  const currentTasks = () => switched ? replacements : sourceZeroRunning ? [] : initialTasks
  const versionFor = () => switched ? candidateVersionId : previousVersion
  const toTags = values => Object.entries(values).map(([Key, Value]) => ({ Key, Value }))
  function listTasks(input, maxResults) {
    const { nextToken, ...scope } = input
    assert.deepEqual(scope, { cluster, serviceName: openingService.serviceName, desiredStatus: input.desiredStatus, maxResults })
    assert.ok(['RUNNING', 'STOPPED'].includes(input.desiredStatus))
    if (!switched && input.desiredStatus === 'RUNNING' && !sourceZeroRunning) sourceUnhealthyReads++
    if (!switched && input.desiredStatus === 'RUNNING' && sourceZeroRunning) sourceZeroRunningReads++
    if (input.desiredStatus === 'RUNNING' || !sourceZeroRunning) {
      assert.equal(nextToken, undefined)
      return { taskArns: input.desiredStatus === 'RUNNING' ? currentTasks().map(task => task.taskArn) : [] }
    }
    assert.equal(maxResults, 100)
    if (nextToken === undefined) historyReads.push({ pages: [], batches: [] })
    const { pages } = historyReads.at(-1)
    const offset = pages.length * maxResults
    assert.equal(nextToken, offset === 0 ? undefined : `history-${offset}`)
    const taskArns = historyArns.slice(offset, offset + maxResults)
    pages.push(taskArns.length)
    return { taskArns, ...(offset + maxResults < historyArns.length && { nextToken: `history-${offset + maxResults}` }) }
  }
  const clients = {
    async identity() { return { Account: account, Arn: operatorArn } },
    async stack({ input }) {
      assert.deepEqual(input, { StackName: stackId })
      return { Stacks: [{ StackId: stackId, StackName: stackId.split('/')[1], RoleARN: environment.cloudFormationRoleArn,
        StackStatus: switched ? 'UPDATE_COMPLETE' : 'CREATE_COMPLETE', Tags: toTags(workloadTags),
        Parameters: Object.entries(parameters).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })) }] }
    },
    async template({ input }) {
      assert.deepEqual(input, { StackName: stackId, TemplateStage: 'Original' })
      return { TemplateBody: canonicalJson(replaceTemplatePin(workloadTemplate, previousVersion, versionFor())) }
    },
    async resources({ input }) {
      assert.deepEqual(input, { StackName: stackId })
      return { StackResourceSummaries: [
        { LogicalResourceId: 'TenantService', ResourceType: 'AWS::ECS::Service', PhysicalResourceId: serviceArn,
          ResourceStatus: switched ? 'UPDATE_COMPLETE' : 'CREATE_COMPLETE' },
        { LogicalResourceId: 'TenantTaskDefinition', ResourceType: 'AWS::ECS::TaskDefinition', PhysicalResourceId: currentDefinition(),
          ResourceStatus: switched ? 'UPDATE_COMPLETE' : 'CREATE_COMPLETE' },
      ] }
    },
    async service({ input }) {
      assert.deepEqual(input, { cluster, services: [serviceArn] })
      return { services: [{ ...openingService, taskDefinition: currentDefinition(), runningCount: currentTasks().length, deployments: [
        { status: 'PRIMARY', taskDefinition: currentDefinition(), rolloutState: 'COMPLETED' },
      ] }] }
    },
    async definition({ input }) {
      assert.deepEqual(input, { taskDefinition: currentDefinition() })
      const definition = structuredClone(openingDefinition)
      definition.taskDefinitionArn = currentDefinition()
      const secrets = definition.containerDefinitions[0].secrets
      for (const [name, field] of keyEntries) {
        const pin = secrets.find(row => row.name === name)
        assert.equal(pin.valueFrom, `${arn}:${field}::${previousVersion}`)
        pin.valueFrom = `${arn}:${field}::${versionFor()}`
      }
      return { taskDefinition: definition }
    },
    async listTasks({ input }) { return listTasks(input, 100) },
    async tasks({ input }) {
      assert.equal(input.cluster, cluster)
      assert.ok(input.tasks.length > 0 && input.tasks.length <= 100)
      if (sourceZeroRunning && historicalTasks.has(input.tasks[0])) {
        const read = historyReads.at(-1)
        assert.deepEqual(read.pages, expectedPageSizes)
        const offset = read.batches.length * 100
        assert.deepEqual(input.tasks, historyArns.slice(offset, offset + 100))
        read.batches.push(input.tasks.length)
        return { tasks: input.tasks.map(taskArn => ({
          ...historicalTasks.get(taskArn),
          ...(draining && taskArn === initialTasks[0].taskArn && { lastStatus: 'STOPPING' }),
        })) }
      }
      const observed = input.tasks.map(arn => {
        const task = currentTasks().find(task => task.taskArn === arn)
        assert.ok(task, 'rotation read outside target task roster')
        return task
      })
      return { tasks: observed }
    },
    async readSecret({ input: { SecretId, VersionId } }) {
      assert.equal(SecretId, arn)
      assert.ok([previousVersion, candidateVersionId].includes(VersionId))
      const original = VersionId === previousVersion
      const material = original ? initialMaterial : candidateMaterial
      if (!material) throw Object.assign(Error('candidate not staged'), { name: 'ResourceNotFoundException' })
      return { ARN: arn, VersionId, VersionStages: original ? ['AWSCURRENT'] : [candidateStage], SecretString: JSON.stringify(material) }
    },
    async stageSecret({ input }) {
      assert.deepEqual([input.SecretId, input.ClientRequestToken, input.VersionStages], [arn, candidateVersionId, [candidateStage]])
      assert.ok(sourceZeroRunning && sourceZeroRunningReads > 0)
      assert.deepEqual(historyReads.at(-1), { pages: expectedPageSizes, batches: expectedPageSizes })
      assert.equal(candidateMaterial, undefined)
      const material = JSON.parse(input.SecretString)
      assert.deepEqual(businessKeys.map(key => material[key]), businessKeys.map(key => initialMaterial[key]))
      candidateMaterial = material
      writes.push('stage')
      throw Error('modeled lost staging acknowledgement')
    },
    async update({ input }) {
      assert.equal(roleState, 'overlap')
      assert.equal(switched, false)
      assert.deepEqual([input.StackName, input.RoleARN, input.ClientRequestToken],
        [stackId, environment.cloudFormationRoleArn, `tls-${approval}-activate`])
      assert.deepEqual(JSON.parse(input.TemplateBody), replaceTemplatePin(workloadTemplate, previousVersion, candidateVersionId))
      assert.deepEqual(input.Parameters, Object.keys(parameters).map(ParameterKey => ({ ParameterKey, UsePreviousValue: true })))
      await deployManagementTls(candidateMaterial)
      switched = draining = true
      writes.push('workload')
      throw Error('modeled lost update acknowledgement')
    },
    rolePorts: {
      cfn: { async send({ constructor: { name }, input }) {
        assert.equal(input.StackName, role.stackId)
        const model = rolePlans[roleState]
        if (name === 'DescribeStacksCommand') return { Stacks: [{ StackId: role.stackId, StackName: model.stackName,
          RoleARN: environment.cloudFormationRoleArn, StackStatus: 'UPDATE_COMPLETE', Tags: toTags(model.tags),
          Outputs: [{ OutputKey: 'RoleArn', OutputValue: role.roleArn }, { OutputKey: 'RoleId', OutputValue: role.roleId }] }] }
        if (name === 'GetTemplateCommand') return { TemplateBody: canonicalJson(model.template) }
        if (name === 'ListStackResourcesCommand') return { StackResourceSummaries: [{ LogicalResourceId: model.logicalId,
          PhysicalResourceId: model.roleName, ResourceType: 'AWS::IAM::Role', ResourceStatus: 'UPDATE_COMPLETE' }] }
        assert.equal(name, 'UpdateStackCommand')
        const next = roleState === 'previous' ? 'overlap' : 'candidate'
        if (next === 'candidate') assert.ok(switched && !draining && replacementTask.healthStatus === 'HEALTHY' &&
          successfulManagementStatus() > 0)
        assert.equal(input.ClientRequestToken, `tls-role-${approval}-${roleState}-${next}`)
        assert.equal(input.TemplateBody, canonicalJson(rolePlans[next].template))
        roleState = next
        writes.push('role:' + next)
        return { StackId: role.stackId }
      } },
      iam: { async send({ constructor: { name }, input }) {
        const model = rolePlans[roleState]
        const { arn: boundaryArn, versionId } = role.boundaryProof
        if (name === 'GetPolicyCommand') {
          assert.deepEqual(input, { PolicyArn: boundaryArn })
          return { Policy: { Arn: boundaryArn, DefaultVersionId: versionId } }
        }
        if (name === 'GetPolicyVersionCommand') {
          assert.deepEqual(input, { PolicyArn: boundaryArn, VersionId: versionId })
          return { PolicyVersion: { VersionId: versionId, IsDefaultVersion: true, Document: model.boundary } }
        }
        assert.equal(input.RoleName, model.roleName)
        if (name === 'GetRoleCommand') return { Role: { RoleName: model.roleName, Arn: role.roleArn, RoleId: role.roleId,
          Tags: toTags(model.tags), AssumeRolePolicyDocument: model.template.Resources[model.logicalId].Properties.AssumeRolePolicyDocument,
          PermissionsBoundary: { PermissionsBoundaryArn: boundaryArn, PermissionsBoundaryType: 'PermissionsBoundaryPolicy' } } }
        if (name === 'GetRolePolicyCommand') return { RoleName: model.roleName, PolicyName: model.policyName, PolicyDocument: model.policy }
        if (name === 'ListRolePoliciesCommand') return { PolicyNames: [model.policyName] }
        assert.equal(name, 'ListAttachedRolePoliciesCommand')
        return { AttachedPolicies: [] }
      } },
    },
  }
  const verifyRead = async (provider, operation, input, signal) => {
    signal.throwIfAborted()
    if (provider === 'cloudformation' && operation === 'describe-stacks') return clients.stack({ input })
    if (provider === 'cloudformation' && operation === 'list-stack-resources') return clients.resources({ input })
    if (provider === 'ecs' && operation === 'describe-services') return clients.service({ input })
    if (provider === 'ecs' && operation === 'describe-task-definition') return clients.definition({ input })
    if (provider === 'ecs' && operation === 'list-tasks') return listTasks(input, 16)
    if (provider === 'ecs' && operation === 'describe-tasks') return clients.tasks({ input })
    assert.equal(provider, 'ec2')
    assert.equal(operation, 'describe-network-interfaces')
    assert.deepEqual(input, { NetworkInterfaceIds: [eni.value] })
    return { NetworkInterfaces: [{ NetworkInterfaceId: eni.value, OwnerId: account, VpcId: environment.ingress.vpcId,
      SubnetId: subnet, Status: 'in-use', PrivateIpAddress: ip.value, Attachment: { Status: 'attached' },
      Groups: [{ GroupId: environment.ingress.tenantSecurityGroupId }] }] }
  }
  async function verifySource(proof) {
    assert.equal(switched, false)
    const { plan: observed, approvedSha256, direction, versionId, fingerprint: observedFingerprint, taskArns, signal } = proof
    signal.throwIfAborted()
    assert.deepEqual(observed, plan)
    assert.deepEqual([approvedSha256, direction, versionId, observedFingerprint, taskArns],
      [approval, 'activate', previousVersion, fingerprint, currentTasks().map(task => task.taskArn)])
    assert.deepEqual([observed.executionId, observed.instanceId, observed.workspaceId, observed.hostname],
      [openingApproval.executionId, openingApproval.instanceId, openingApproval.workspaceId, openingApproval.hostname])
    assert.deepEqual([observed.deploymentId, observed.environment.environmentId, observed.environment.tenantImage,
      binding.scope.configurationHash], [approvedScope.deploymentId, approvedScope.environmentId, approvedScope.artifactRef,
      approvedScope.configurationHash])
    assert.equal(fence.state, 'active')
    assert.equal(fence.intent, 'provision')
    assert.deepEqual(observed.executionRole.fence, fence)
    const active = await readActiveSource(observed.instanceId, signal)
    assert.deepEqual([active.id, active.status], [observed.executionId, 'succeeded'])
    sourceGuardReads++
    if (sourceGuardReads === 1) {
      assert.ok(sourceUnhealthyReads > 0)
      sourceZeroRunning = true
    }
    return true
  }
  let verificationError
  async function verifyManagement(proof) {
    assert.ok(switched && !draining)
    assert.equal(replacementTask.healthStatus, 'HEALTHY')
    const { plan: observedPlan, approvedSha256, direction, versionId, fingerprint: observedFingerprint, taskArns, signal } = proof
    assert.deepEqual(observedPlan, plan)
    assert.deepEqual([approvedSha256, direction, versionId, observedFingerprint, taskArns],
      [approval, 'activate', candidateVersionId, receipt.rotation.candidate.managementTlsFingerprintSha256, [replacementTask.taskArn]])
    const target = {
      account, region, vpcId: environment.ingress.vpcId, clusterArn: cluster, subnetIds: binding.cell.publicSubnetIds,
      securityGroupId: environment.ingress.tenantSecurityGroupId, stackName: stackId.split('/')[1], stackId,
      instanceId, workspaceId: binding.selection.workspaceId, productId: fence.resourceFence.identity.productId,
      cellKey: environment.cellKey, ownerDeploymentId: fence.ownerDeploymentId, operationMarker: fence.marker,
      operationHash: fence.operationHash, executionId, hostname, image: environment.tenantImage,
      applicationSecret: { arn, versionId }, executionRoleArn: role.roleArn,
    }
    const before = managementStatuses.length
    try {
      const verified = await verifyTenantManagementEndpoint({ target, tenantDomain: environment.tenantDomain,
        serviceArn, fence, certificatePem: candidateMaterial.management_tls_certificate,
        certificateFingerprintSha256: observedFingerprint, expectedConfigurationHash: configurationHash, tokenProvider, signal },
      { read: verifyRead, request, now })
      assert.deepEqual(verified, taskArns)
      assert.deepEqual(managementStatuses.slice(before), [200])
      return true
    } catch (error) {
      if (managementStatuses.length === before + 1 && managementStatuses[before] === 503) return false
      verificationError = error
      throw error
    }
  }
  const deps = {
    async read(path) {
      assert.ok(['plan', 'receipt'].includes(path))
      return JSON.stringify(path === 'plan' ? plan : receipt)
    },
    openRotation: options => openTenantManagementTlsAwsRotation({ ...options, clients, now, verifyManagement, verifySource,
      async generate(name, options) {
        assert.equal(name, hostname)
        generationCount++
        // Both leaves have 90-day validity. Ensure the new leaf's end is after the modeled old expiry plus one second.
        await delay(Math.max(0, Date.parse(retiredCertificate.validFrom) + 2_100 - Date.now()))
        return tls.generateTenantManagementTls(name, { ...options, opensslPath: process.env.TEST_OPENSSL_EXECUTABLE })
      } }),
  }
  const run = operation => rotateTenantManagementTlsMain(
    [operation, 'plan', approval, 'offline', ...(operation === 'prepare' ? [] : ['receipt'])], deps)
  receipt = await run('prepare')
  assert.ok(sourceUnhealthyReads > 0)
  assert.deepEqual(await run('prepare'), receipt)
  assert.ok(sourceZeroRunningReads > 0)
  assert.equal(generationCount, 1)
  assert.equal(receipt.rotation.previous.managementTlsFingerprintSha256, fingerprint)
  assert.notEqual(receipt.rotation.candidate.managementTlsFingerprintSha256, fingerprint)
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE KEY|offline:|SecretString/)
  assert.deepEqual(writes, ['stage'])
  assert.equal((await run('activate')).outcome, 'PENDING')
  assert.equal((await run('activate')).outcome, 'PENDING')
  assert.deepEqual(writes, ['stage', 'role:overlap', 'workload'])
  draining = false
  assert.equal((await run('activate')).outcome, 'PENDING', 'UNKNOWN ECS health cannot narrow the role')
  assert.deepEqual(managementStatuses, [])
  assert.equal(roleState, 'overlap')
  setCandidateHealth('HEALTHY')
  await setManagementReadUnavailable(true)
  assert.equal((await run('activate')).outcome, 'PENDING',
    verificationError?.message ?? 'HEALTHY with management unavailable cannot narrow the role')
  assert.deepEqual(managementStatuses, [503])
  assert.equal(roleState, 'overlap')
  assert.deepEqual(writes, ['stage', 'role:overlap', 'workload'])
  await checkUnaffectedDuringOutage()
  await setManagementReadUnavailable(false)
  const active = await run('activate')
  assert.equal(active.outcome, 'ALREADY_READY', verificationError?.message)
  assert.deepEqual(managementStatuses, [503, 200])
  assert.deepEqual(active.executionRole.applicationSecret, { arn, versionId: candidateVersionId })
  assert.equal(active.executionRole.roleId, role.roleId)
  assert.deepEqual(await run('activate'), active)
  assert.deepEqual(managementStatuses, [503, 200, 200])
  await assert.rejects(run('rollback'), /TENANT_MANAGEMENT_TLS_CERTIFICATE|TENANT_MANAGEMENT_TLS_(?:AWS_|ROTATION_)[A-Z_]*EXPIRED[A-Z_]*/)
  assert.deepEqual(writes, ['stage', 'role:overlap', 'workload', 'role:candidate'])
  assert.ok(sourceGuardReads >= 4)
  assert.ok(historyReads.length > 0)
  for (const read of historyReads) assert.deepEqual(read, { pages: expectedPageSizes, batches: expectedPageSizes })
  return { generated: generationCount, staged: writes.filter(value => value === 'stage').length,
    published: writes.filter(value => value === 'workload').length, scopedRoleUpdates: writes.filter(value => value.startsWith('role:')).length,
    managementStatuses, sourceGuardReads, historicalStopCount, historyScans: historyReads.length,
    pagesPerScan: expectedPageSizes.length, batchesPerScan: expectedPageSizes.length }
}
