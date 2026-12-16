import { lookup } from "node:dns/promises";
import { isIPv4 } from "node:net";
import { isFirstOpenTenantHostname, type FirstOpenEnvironmentScope } from "./first-open-environment.ts";

export const firstOpenTenantHostname = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sandbox\.techlong\.cloud$/;
export const firstOpenSharedAlbDnsName = /^(?!internal-)[a-z0-9][a-z0-9-]{1,127}\.ca-central-1\.elb\.amazonaws\.com$/;

export type FirstOpenAddressLookup = (hostname: string) => Promise<readonly { address: string; family: number }[]>;
export const lookupFirstOpenV4: FirstOpenAddressLookup = hostname => lookup(hostname, { all: true, family: 4 });

function isPublicV4(address: string): boolean {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
}

/** Read the buyer hostname and the attested ALB's DNS separately before opening a socket. */
export async function resolveFirstOpenSharedAlbV4(hostname: string, albDnsName: string, resolve = lookupFirstOpenV4, environment?: FirstOpenEnvironmentScope) {
  if (!(environment ? isFirstOpenTenantHostname(hostname, environment.tenantDomain) && albDnsName === environment.ingress.dnsName :
    firstOpenTenantHostname.test(hostname) && firstOpenSharedAlbDnsName.test(albDnsName))) {
    throw Error("ECS_FIRST_OPEN_SHARED_ALB_DNS_SCOPE");
  }
  const [buyer, alb] = await Promise.all([resolve(hostname), resolve(albDnsName)]).catch(() => {
    throw Object.assign(Error("ECS_FIRST_OPEN_SHARED_ALB_DNS_UNAVAILABLE"), { retryable: true });
  });
  const valid = (rows: readonly { family: number; address: string }[]) => rows.length > 0 &&
    rows.every(row => row.family === 4 && isPublicV4(row.address));
  if (!valid(buyer) || !valid(alb) || buyer.some(row => !alb.some(target => target.address === row.address))) {
    throw Error("ECS_FIRST_OPEN_SHARED_ALB_DNS_SCOPE");
  }
  return buyer[0].address;
}
