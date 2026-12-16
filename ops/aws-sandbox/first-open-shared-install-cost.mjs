import compute from "./reviews/platform-hosting-w7b.prices.json" with { type: "json" };
import ingress from "../deployment-baseline/cell-a2-cost-estimate.json" with { type: "json" };

const hours = 730;
const runningServices = 2;
const publicAddresses = 4;
const task = 0.5 * Number(compute.rates.x86LinuxVcpuHour.usd) + Number(compute.rates.x86LinuxMemoryGbHour.usd);
const publicAddress = ingress.rates.inUsePublicIpv4Hour.usd;
const loadBalancer = ingress.rates.albHour.usd;
const trustStore = ingress.rates.trustStoreAssociationUnitHour.usd;
const lcu = ingress.rates.usedLcuHour.usd;
// The accepted ca-central-1 Single-AZ PostgreSQL 16.14 example, one instance total.
const databaseCompute = 0.018;
const databaseStorage = 20 * 0.127;
const databaseManagedAdminSecret = Number(compute.rates.secretMonth.usd);
const round = value => Math.round(value * 100_000) / 100_000;

export function firstOpenSharedInstallCost({ historicalPublicManagement = false } = {}) {
  const trustStoreRate = historicalPublicManagement ? trustStore : 0;
  return {
    currency: "USD", region: "ca-central-1", monthlyHours: hours,
    services: runningServices, publicIps: { alb: 2, tasks: 2 }, totalAverageAlbLcu: 1,
    monthly: {
      fargate: round(runningServices * task * hours),
      database: round(databaseCompute * hours + databaseStorage + databaseManagedAdminSecret),
      loadBalancer: round(loadBalancer * hours),
      albUsage: round(lcu * hours),
      trustStoreAssociation: round(trustStoreRate * hours),
      publicIpv4: round(publicAddresses * publicAddress * hours),
      natEipInterfaceEndpointInternalAlb: 0,
    },
    monthlySubtotal: round((runningServices * task + loadBalancer + lcu + trustStoreRate +
      publicAddresses * publicAddress + databaseCompute) * hours + databaseStorage + databaseManagedAdminSecret),
    twoHourAllRunningExample: {
      sharedEdgeAndTasks: round(2 * (runningServices * task + loadBalancer + trustStoreRate + publicAddresses * publicAddress + lcu)),
      databaseCompute: round(2 * databaseCompute),
    },
    separateCharges: ["extra task replicas and rolling overlap", "application Secrets and requests", "KMS", "RDS overage and backup",
      "ECR", "DNS", "CDN and S3", "data transfer", "Stripe", "network filtering if approved", "tax", "parallel source or recovery"],
  };
}
