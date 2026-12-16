import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { FIRST_OPEN_DIRECT_CONTROL_PORT, FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT, FIRST_OPEN_SHARED_WEB_SECURITY_GROUP_OUTPUT,
  isFirstOpenDirectIngress } from '../lib/deployments/execution/first-open-tenant-network.ts'
import { renderPermanentSharedEnvironment } from '../ops/aws-sandbox/first-open-shared-install-candidate.mjs'
import { readPermanentTarget } from '../ops/platform-hosting-deploy-v1/permanent-target.mjs'

const raw = JSON.parse(await readFile(new URL('../ops/platform-hosting-deploy-v1/target.example.json', import.meta.url), 'utf8'))
const get = name => ({ 'Fn::GetAtt': [name, 'GroupId'] })

for (const second of [false, true]) {
  test(`permanent template provides only public 443 and platform-scoped TLS from ${second ? 'a second AWS environment' : 'the first AWS environment'}`, () => {
    const config = second ? JSON.parse(JSON.stringify(raw).replaceAll('123456789012', '234567890123')
      .replaceAll('eu-west-1', 'us-west-2').replaceAll('example.net', 'example.org')) : structuredClone(raw)
    delete config.edge.trustStoreArn
    const target = readPermanentTarget(config)
    const network = { ...target.network, existingSubnets: [], dnsSupport: true, dnsHostnames: true,
      gatewayEndpoints: { s3: { mode: 'reuse', id: 'vpce-12345678' }, dynamodb: { mode: 'reuse', id: 'vpce-23456789' } } }
    const { platform, cell } = renderPermanentSharedEnvironment(target, network)
    const resources = platform.Resources
    const listeners = Object.values(resources).filter(resource => resource.Type === 'AWS::ElasticLoadBalancingV2::Listener')
    assert.deepEqual(listeners.map(resource => [resource.Properties.Protocol, resource.Properties.Port]), [['HTTPS', 443]])
    assert.ok(!JSON.stringify({ platform, cell }).match(/8443|TrustStoreArn|ControlListenerArn|MutualAuthentication/))
    assert.deepEqual(resources.FirstOpenSharedAlbSecurityGroup.Properties.SecurityGroupIngress, [{
      CidrIp: '0.0.0.0/0', FromPort: 443, ToPort: 443, IpProtocol: 'tcp',
    }])
    const tenant = 'FirstOpenSharedTenantSecurityGroup', web = 'FirstOpenPlatformWebSecurityGroup'
    assert.deepEqual(resources[tenant].Properties.SecurityGroupIngress, [{
      FromPort: 3000, ToPort: 3000, IpProtocol: 'tcp', SourceSecurityGroupId: get('FirstOpenSharedAlbSecurityGroup'),
    }])
    assert.deepEqual(resources.FirstOpenTenantControlFromWeb.Properties, {
      GroupId: get(tenant), SourceSecurityGroupId: get(web), FromPort: 9443, ToPort: 9443, IpProtocol: 'tcp',
    })
    assert.deepEqual(resources.FirstOpenWebToTenantControl.Properties, {
      GroupId: get(web), DestinationSecurityGroupId: get(tenant), FromPort: 9443, ToPort: 9443, IpProtocol: 'tcp',
    })
    assert.deepEqual(resources[web].Properties.SecurityGroupEgress, [{
      CidrIp: '0.0.0.0/0', FromPort: 443, ToPort: 443, IpProtocol: 'tcp',
    }])
    const groupRules = Object.values(resources).filter(row => /^AWS::EC2::SecurityGroup(?:Ingress|Egress)$/.test(row.Type))
    assert.deepEqual(groupRules.filter(row => row.Properties.FromPort === 9443), [
      resources.FirstOpenWebToTenantControl, resources.FirstOpenTenantControlFromWeb,
    ])
    assert.equal(platform.Outputs[FIRST_OPEN_SHARED_CONTROL_PORT_OUTPUT].Value, String(FIRST_OPEN_DIRECT_CONTROL_PORT))
    assert.equal(cell.Outputs.ControlPort.Value, '9443')
    assert.equal(cell.Outputs.PlatformWebSecurityGroupId.Value['Fn::ImportValue'], target.names.exports + FIRST_OPEN_SHARED_WEB_SECURITY_GROUP_OUTPUT)

    const { account, region } = target.scope
    const alb = `arn:aws:elasticloadbalancing:${region}:${account}:`
    const ingress = { topology: 'shared-private-management-v1', albArn: `${alb}loadbalancer/app/edge/0000000000000001`,
      dnsName: `edge-123.${region}.elb.amazonaws.com`, canonicalHostedZoneId: 'ZALB',
      httpsListenerArn: `${alb}listener/app/edge/0000000000000001/0000000000000002`,
      vpcId: 'vpc-12345678', clusterArn: `arn:aws:ecs:${region}:${account}:cluster/cell`,
      albSecurityGroupId: 'sg-12345678', tenantSecurityGroupId: 'sg-23456789', webSecurityGroupId: 'sg-123456ab',
      webTargetGroupArn: `${alb}targetgroup/web/0000000000000003`, controlPort: 9443 }
    assert.equal(isFirstOpenDirectIngress(ingress), true)
    assert.equal(isFirstOpenDirectIngress({ ...ingress, webSecurityGroupId: ingress.tenantSecurityGroupId }), false)
    assert.equal(isFirstOpenDirectIngress({ ...ingress, clusterArn: ingress.clusterArn.replace(account, '000000000000') }), false)
    assert.equal(isFirstOpenDirectIngress({ ...ingress, controlListenerArn: ingress.httpsListenerArn }), false)
  })
}
