import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { checkServerIdentity, type TLSSocket } from "node:tls";
import type { SaaSControlTransport } from "../../lib/deployments/execution/control-client.ts";
import { isFirstOpenPrivateV4 } from "./first-open-https-scope.ts";
import { FIRST_OPEN_PRIVATE_CONTROL_PORT, type FirstOpenPrivateAddress } from "./first-open-private-target.ts";
import tenantManagementTls from "./tenant-management-tls.cjs";

type Request = (options: RequestOptions, receive: (response: IncomingMessage) => void) => ClientRequest;
const hostnamePattern = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const sourceHeaders = new Set(["authorization", "accept", "host", "content-type", "idempotency-key",
  "x-techlong-external-operation-epoch", "x-techlong-external-operation-intent", "x-techlong-external-operation-marker",
  "x-techlong-external-operation-hash"]);

function controlError(reason: string, retryable = false) {
  const code = `ECS_FIRST_OPEN_DIRECT_CONTROL_${reason}`;
  return Object.assign(Error(code), { code, retryable });
}

/** Use only the current attested task IP, with DNS-name and exact leaf checks on TLS. */
export function createFirstOpenDirectControlTransport({ hostname, certificatePem, certificateFingerprintSha256,
  resolve, request = httpsRequest, now = Date.now }: {
  hostname: string;
  certificatePem: string;
  certificateFingerprintSha256: string;
  resolve: (signal: AbortSignal) => Promise<FirstOpenPrivateAddress>;
  request?: Request;
  now?: () => number;
}): SaaSControlTransport {
  if (!hostnamePattern.test(hostname)) throw controlError("ENDPOINT_SCOPE");
  if (!/^[a-f0-9]{64}$/.test(certificateFingerprintSha256)) throw controlError("CERTIFICATE");
  const certificate = () => {
    try {
      return tenantManagementTls.checkTenantManagementCertificate(certificatePem, hostname,
        { now: now(), fingerprint: certificateFingerprintSha256 }).certificate;
    } catch {
      throw controlError("CERTIFICATE");
    }
  };
  certificate();
  return Object.freeze<SaaSControlTransport>({
    async send(input, { signal }) {
      signal.throwIfAborted();
      const expectedCertificate = certificate();
      const method = input.method;
      const path = method === "GET" ? "/api/saas/control" : "/api/saas/provision";
      if ((method !== "GET" && method !== "POST") || input.url !== `https://${hostname}:${FIRST_OPEN_PRIVATE_CONTROL_PORT}${path}` ||
        (method === "POST") !== (typeof input.body === "string") ||
        Object.entries(input.headers).some(([name, value]) => !sourceHeaders.has(name) || typeof value !== "string" || /[\r\n]/.test(value)) ||
        (input.headers.host !== undefined && input.headers.host !== hostname)) throw controlError("ENDPOINT_SCOPE");
      const bodyBytes = input.body === undefined ? 0 : Buffer.byteLength(input.body);
      if (bodyBytes > 262_144) throw controlError("REQUEST_SIZE");
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      const { address } = await resolve(bounded);
      bounded.throwIfAborted();
      if (!isFirstOpenPrivateV4(address)) throw controlError("ADDRESS_SCOPE");
      return new Promise((resolveBody, reject) => {
        // A POST handed to TLS is never transparently retried after any socket or HTTP error.
        const unconfirmed = () => reject(signal.aborted ? signal.reason : controlError("TRANSPORT_UNCONFIRMED", method === "GET"));
        try {
          const req = request({ protocol: "https:", hostname: address, port: FIRST_OPEN_PRIVATE_CONTROL_PORT, servername: hostname,
            checkServerIdentity: (_host, peer) => checkServerIdentity(hostname, peer) ??
              (!peer.raw?.equals(expectedCertificate.raw) ? controlError("PEER_CERTIFICATE") : undefined),
            ca: certificatePem, rejectUnauthorized: true, minVersion: "TLSv1.3", agent: false, family: 4, path, method, signal: bounded,
            headers: { ...input.headers, host: hostname, ...(bodyBytes ? { "content-length": String(bodyBytes) } : {}) },
          }, async response => {
            try {
              const socket = response.socket as TLSSocket;
              if (!socket.authorized || socket.remoteAddress !== address || !socket.getPeerCertificate().raw?.equals(expectedCertificate.raw)) {
                throw controlError("PEER_SCOPE");
              }
              const chunks: Buffer[] = [];
              let bytes = 0;
              for await (const raw of response) {
                bounded.throwIfAborted();
                const chunk = Buffer.from(raw);
                if ((bytes += chunk.byteLength) > 1_048_576) throw controlError("RESPONSE_SIZE");
                chunks.push(chunk);
              }
              bounded.throwIfAborted();
              resolveBody({ status: response.statusCode ?? 0,
                body: bytes ? JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")) as unknown : {} });
            } catch {
              response.destroy();
              unconfirmed();
            }
          });
          req.once("error", unconfirmed);
          req.end(input.body);
        } catch {
          unconfirmed();
        }
      });
    },
  });
}
