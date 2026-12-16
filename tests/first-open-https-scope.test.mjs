import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import test from "node:test";
import { HttpRequest, HttpResponse } from "@smithy/core/protocols";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { createFirstOpenHttpsHandler, firstOpenPrivateLookup, FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT } from "../ops/platform-hosting-v1/first-open-https-scope.ts";
import { createFirstOpenInspectorSdk, readFirstOpenBuyerTechnical, readFirstOpenPrivateTechnical } from "../ops/platform-hosting-v1/first-open-inspector-sdk.ts";
import { createFirstOpenPrivateControlTransport, createFirstOpenSharedControlTransport } from "../ops/platform-hosting-v1/first-open-rds-control.ts";

const denied = /ECS_FIRST_OPEN_AWS_ENDPOINT_SCOPE/;
const secrets = "secretsmanager.ca-central-1.amazonaws.com";
const route53 = "vpce-0123456789abcdef0.route53.us-east-1.vpce.amazonaws.com";
const github = ["github.com", "api.github.com", "raw.githubusercontent.com", "objects.githubusercontent.com", "ghcr.io"];

test("child SDK rejects GitHub, Stripe and arbitrary endpoints before handing off any request", async t => {
  const socketHandler = t.mock.method(NodeHttpHandler.prototype, "handle", async () => ({ response: new HttpResponse({ statusCode: 200 }) }));
  const handler = createFirstOpenHttpsHandler(`https://${secrets}`);
  for (const host of [...github, "api.stripe.com", "evil.example", "s3.ca-central-1.amazonaws.com", `${secrets}.evil.example`]) {
    if (host !== "s3.ca-central-1.amazonaws.com") assert.throws(() => createFirstOpenHttpsHandler(`https://${host}`), denied);
    await assert.rejects(handler.handle(new HttpRequest({ protocol: "https:", hostname: host })), denied);
  }
  for (const bad of [
    { protocol: "http:" }, { protocol: "https:", port: 8443 }, { protocol: "https:", headers: { Host: "api.github.com" } },
  ]) await assert.rejects(handler.handle(new HttpRequest({ hostname: secrets, ...bad })), denied);
  for (const url of [`https://proxy@${secrets}`, `https://${secrets}:8443`, `https://${secrets}/redirect`, `https://${secrets}?host=github.com`]) {
    assert.throws(() => createFirstOpenHttpsHandler(url), denied);
  }
  assert.equal(socketHandler.mock.callCount(), 0);
  await handler.handle(new HttpRequest({ protocol: "https:", hostname: secrets, port: 443, headers: { host: `${secrets}:443` } }));
  assert.equal(socketHandler.mock.callCount(), 1);
});

test("Inspector SDK serializes known interface, cross-region and gateway requests to the pinned hosts", async t => {
  const wire = t.mock.method(NodeHttpHandler.prototype, "handle", async request => ({ response: new HttpResponse({
    statusCode: 200, headers: {}, body: Readable.from(request.hostname === "rds.ca-central-1.amazonaws.com"
      ? ["<DescribeDBInstancesResponse><DescribeDBInstancesResult><DBInstances/></DescribeDBInstancesResult></DescribeDBInstancesResponse>"] : []),
  }) }));
  const sdk = createFirstOpenInspectorSdk(async () => ({ accessKeyId: "SYNTHETIC", secretAccessKey: "synthetic" }), `https://${route53}`);
  const signal = new AbortController().signal;
  await sdk.read("ecr", "batch-get-image", { repositoryName: "synthetic", imageIds: [{ imageTag: "test" }] }, signal);
  await sdk.read("ecs", "describe-services", { cluster: "synthetic", services: ["synthetic"] }, signal);
  await sdk.read("route53", "list-resource-record-sets", { HostedZoneId: "ZEXAMPLE" }, signal);
  await sdk.read("rds", "describe-db-instances", { DBInstanceIdentifier: "synthetic" }, signal);
  await sdk.read("s3api", "head-bucket", { Bucket: "synthetic-baseline" }, signal);
  const requests = wire.mock.calls.map(({ arguments: [request] }) => request);
  assert.deepEqual(requests.map(request => request.hostname), [
    "api.ecr.ca-central-1.amazonaws.com", "ecs.ca-central-1.amazonaws.com", route53,
    "rds.ca-central-1.amazonaws.com", "s3.ca-central-1.amazonaws.com",
  ]);
  assert.equal(requests.at(-1).path, "/synthetic-baseline/");
});

test("private request and DNS paths reject GitHub as either the target or the TLS hostname", async () => {
  const optedIn = () => assert.fail("must stop before a network operation");
  const signal = new AbortController().signal;
  for (const host of github) {
    await assert.rejects(new Promise((resolve, reject) => firstOpenPrivateLookup(secrets)(host, {}, (error, result) =>
      error ? reject(error) : resolve(result))), /ECS_FIRST_OPEN_PRIVATE_DNS_SCOPE/);
    assert.throws(() => readFirstOpenPrivateTechnical({ path: "/health", hostname: "a.sandbox.techlong.cloud", albDnsName: host, signal, now: Date.now }),
      /ECS_FIRST_OPEN_INSPECTOR_HTTP_SCOPE/);
    assert.throws(() => createFirstOpenPrivateControlTransport({ hostname: host, albDnsName: "internal-a1.ca-central-1.elb.amazonaws.com",
      clientCertificatePem: "", clientPrivateKeyPem: "", resolve: optedIn, request: optedIn }), /ECS_FIRST_OPEN_CONTROL_ENDPOINT_SCOPE/);
  }
});

test("shared child SDK only serializes pinned official AWS hosts, never GitHub, Stripe or a VPCE", async t => {
  const handler = createFirstOpenHttpsHandler(`https://${secrets}`, "official");
  for (const host of [...github, "api.stripe.com", route53]) {
    assert.throws(() => createFirstOpenHttpsHandler(`https://${host}`, "official"), denied);
    await assert.rejects(handler.handle(new HttpRequest({ protocol: "https:", hostname: host })), denied);
  }
  const calls = t.mock.method(NodeHttpHandler.prototype, "handle", async () => ({ response: new HttpResponse({
    statusCode: 200, body: Readable.from([]), headers: {},
  }) }));
  const sdk = createFirstOpenInspectorSdk(async () => ({ accessKeyId: "SYNTHETIC", secretAccessKey: "synthetic" }),
    FIRST_OPEN_PUBLIC_ROUTE53_ENDPOINT, "official");
  await sdk.read("route53", "list-resource-record-sets", { HostedZoneId: "ZEXAMPLE" }, new AbortController().signal);
  assert.equal(calls.mock.calls[0].arguments[0].hostname, "route53.amazonaws.com");
});

test("tenant media IAM readback is pinned to the one official global endpoint", async t => {
  const endpoint = "https://iam.amazonaws.com";
  assert.throws(() => createFirstOpenHttpsHandler(endpoint), denied);
  assert.throws(() => createFirstOpenHttpsHandler("https://iam.eu-west-1.amazonaws.com", "official", "eu-west-1"), denied);
  const handler = createFirstOpenHttpsHandler(endpoint, "official", "eu-west-1");
  const wire = t.mock.method(NodeHttpHandler.prototype, "handle", async () => ({ response: new HttpResponse({ statusCode: 200 }) }));
  await assert.rejects(handler.handle(new HttpRequest({ protocol: "https:", hostname: "iam.amazonaws.com.evil.example" })), denied);
  await assert.rejects(handler.handle(new HttpRequest({ protocol: "http:", hostname: "iam.amazonaws.com" })), denied);
  await handler.handle(new HttpRequest({ protocol: "https:", hostname: "iam.amazonaws.com" }));
  assert.equal(wire.mock.callCount(), 1);
});

test("shared buyer HTTPS and mTLS control use the attested public ALB with tenant Host, certificate and separate ports", async () => {
  const hostname = "fixture.sandbox.techlong.cloud", albDnsName = "shared-fixture.ca-central-1.elb.amazonaws.com";
  const address = "54.21.41.11", signal = new AbortController().signal;
  const trace = [];
  const lookup = async name => { trace.push(name); return [{ address, family: 4 }]; };
  let socket;
  const request = (options, receive) => {
    socket = options;
    const client = new EventEmitter();
    client.end = () => queueMicrotask(() => receive(Object.assign(Readable.from(['{"sampled":true}']), {
      statusCode: 200, socket: { authorized: true, remoteAddress: address },
    })));
    return client;
  };
  const control = createFirstOpenSharedControlTransport({ hostname, albDnsName, clientCertificatePem: "synthetic-cert",
    clientPrivateKeyPem: "synthetic-key", resolve: lookup, request });
  const input = { url: `https://${hostname}:8443/api/saas/control`, method: "GET", headers: {} };
  assert.deepEqual(await control.send(input, { signal }), { status: 200, body: { sampled: true } });
  assert.deepEqual(trace, [hostname, albDnsName]);
  assert.equal(socket.hostname, address);
  assert.equal(socket.servername, hostname);
  assert.equal(socket.headers.host, hostname);
  assert.equal(socket.port, 8443);
  assert.equal(socket.cert, "synthetic-cert");
  assert.equal(socket.rejectUnauthorized, true);
  assert.equal(socket.checkServerIdentity("unused", { subjectaltname: "DNS:foreign.sandbox.techlong.cloud" }).code, "ERR_TLS_CERT_ALTNAME_INVALID");
  await assert.rejects(control.send({ ...input, url: input.url.replace(hostname, "github.com") }, { signal }), /SaaS control|SCOPE/);
  await assert.rejects(control.send({ ...input, url: input.url.replace(":8443", "") }, { signal }), /SaaS control|SCOPE/);
  assert.equal(trace.length, 2);

  const buyerInput = { hostname, albDnsName, signal, now: () => 42, path: "/ready" };
  const getResponse = (options, receive) => {
    assert.equal(options.port, 443);
    assert.equal(options.headers.host, hostname);
    assert.equal(options.servername, hostname);
    assert.equal(options.hostname, address);
    assert.equal(options.cert, undefined);
    assert.equal(options.rejectUnauthorized, true);
    const result = request(options, receive);
    result.end();
    return result;
  };
  assert.deepEqual(await readFirstOpenBuyerTechnical(buyerInput, { lookup, getResponse }), { status: 200, checkedAt: 42, tlsVerified: true });
  await assert.rejects(readFirstOpenBuyerTechnical(buyerInput, {
    lookup: async name => [{ address: name === hostname ? "54.37.2.11" : address, family: 4 }],
    getResponse() { assert.fail("foreign buyer DNS reached a socket"); },
  }), /ECS_FIRST_OPEN_SHARED_ALB_DNS_SCOPE/);
  await assert.rejects(readFirstOpenBuyerTechnical(buyerInput, {
    lookup,
    getResponse(options, receive) {
      const result = request(options, response => { response.socket.authorized = false; receive(response); });
      result.end(); return result;
    },
  }), /ECS_FIRST_OPEN_INSPECTOR_HTTP_UNVERIFIED/);
});
