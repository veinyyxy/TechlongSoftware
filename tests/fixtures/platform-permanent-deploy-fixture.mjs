import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { hash } from '../../ops/temporary-idle/environment-cfn.mjs'

export const platformEnvironment = {
  ready: true,
  stackId: 'arn:aws:cloudformation:ca-central-1:111111111111:stack/platform-sandbox/11111111-1111-1111-1111-111111111111',
  alb: 'arn:aws:elasticloadbalancing:ca-central-1:111111111111:loadbalancer/app/platform/aaaaaaaaaaaaaaaa',
  rds: { resourceId: 'db-PLATFORMCONTROLPRIMARY', endpoint: 'platform-control.test.rds.amazonaws.com' },
}
export const domain = 'platform.example.test'
export const image = revision => '111111111111.dkr.ecr.ca-central-1.amazonaws.com/platform-web@sha256:' + revision.repeat(64)
export const controlRecord = { orderId: 'fixture-order-id', paymentId: 'fixture-payment-id', state: 'paid' }
export const release = revision => ({ domain, image: image(revision), stackStatus: 'UPDATE_COMPLETE' })

export async function createOfflineAdapter({ operation, config, scope }) {
  assert.equal(operation, 'deploy')
  const read = async () => JSON.parse(await readFile(config.mockState, 'utf8'))
  const save = async state => writeFile(config.mockState, JSON.stringify(state) + '\n', 'utf8')
  const target = { domain, image: config.image }
  return {
    async identity() {
      const state = await read()
      return { account: state.account ?? scope.account, arn: scope.principalArn, userId: 'ROOMOCKPLATFORM:synthetic-session' }
    },
    async inspect() {
      const state = await read()
      return { environment: state.environment, release: state.release }
    },
    async prepareEnvironment() {
      const state = await read()
      return { stage: 'environment', action: state.environment ? 'noop' : 'create' }
    },
    async prepareWeb({ environment, receipt }) {
      assert.equal(environment.ready, true)
      assert.deepEqual(receipt.record, controlRecord)
      const state = await read()
      const action = state.release?.image === target.image ? 'noop' : state.release ? 'update' : 'create'
      return { stage: 'web', action, ...target, targetSha256: hash(target), stackId: environment.stackId }
    },
    async bindControl(environment) {
      const state = await read()
      if (!state.controlReceipt) return null
      assert.equal(environment.rds.resourceId, state.controlReceipt.rdsResourceId)
      return { record: controlRecord, receiptSha256: hash(state.controlReceipt) }
    },
    async applyStage(stage, { writeOnce }) {
      if (stage.action === 'noop') return
      await writeOnce(stage.stage + ':' + stage.action, stage, async () => {
        const state = await read()
        state.writes.push([stage.stage, stage.action])
        if (stage.stage === 'environment') {
          assert.equal(state.environment, null)
          state.environment = platformEnvironment
        } else if (state.failure === 'rollback') {
          state.release.stackStatus = 'UPDATE_ROLLBACK_COMPLETE'
        } else if (state.failure !== 'unknown-before-change') {
          state.release = { ...target, stackStatus: stage.action === 'create' ? 'CREATE_COMPLETE' : 'UPDATE_COMPLETE' }
        }
        await save(state)
        if (stage.stage === 'web' && state.failure) throw Error('FIXTURE_PROVIDER_RESULT_UNKNOWN')
      })
    },
    async verifyWeb({ environment, release: observed }) {
      const state = await read()
      assert.deepEqual(environment, state.environment)
      assert.deepEqual(observed, state.release)
      return { verified: !state.invalidRuntime, image: observed.image, targetHealth: 'healthy' }
    },
    async verifyWebsite({ domain: observedDomain, record }) {
      const state = await read()
      assert.equal(observedDomain, domain)
      assert.deepEqual(record, controlRecord)
      return { verified: !state.invalidWebsite, health: 200, login: 200, controlRecord: record }
    },
  }
}
