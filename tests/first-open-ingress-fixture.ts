import type { FirstOpenRdsIngress } from "../lib/deployments/execution/first-open-tenant-network.ts";

const elb = "arn:aws:elasticloadbalancing:ca-central-1:402010193138:";
const privatePath = "app/fixture-private/1111111111111111";
const publicPath = "app/fixture-public/2222222222222222";

export function firstOpenIngressFixture({
  vpcId = "vpc-0123456789abcdef0",
  publicListenerArn = elb + "listener/" + publicPath + "/3333333333333333",
} = {}): FirstOpenRdsIngress {
  return {
    albArn: elb + "loadbalancer/" + privatePath, dnsName: "internal-fixture-private.ca-central-1.elb.amazonaws.com",
    httpsListenerArn: elb + "listener/" + privatePath + "/4444444444444444",
    controlListenerArn: elb + "listener/" + privatePath + "/5555555555555555",
    vpcId, clusterArn: "arn:aws:ecs:ca-central-1:402010193138:cluster/techlong-sandbox-cell-sandbox-1",
    public: { albArn: publicListenerArn.replace(":listener/", ":loadbalancer/").split("/").slice(0, -1).join("/"),
      httpsListenerArn: publicListenerArn, dnsName: "fixture-public.ca-central-1.elb.amazonaws.com", canonicalHostedZoneId: "ZPUBLIC443" },
  };
}
