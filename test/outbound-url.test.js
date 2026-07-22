import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import {
  fetchPublicUrl,
  isPublicIpAddress,
  requestUrlOnce,
} from "../src/outbound-url.js";

test("rejects private, local, link-local, documentation, and reserved addresses", () => {
  for (const address of [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "2001:db8::1",
  ]) {
    assert.equal(isPublicIpAddress(address), false, address);
  }
  assert.equal(isPublicIpAddress("1.1.1.1"), true);
  assert.equal(isPublicIpAddress("2606:4700:4700::1111"), true);
});

test("rejects a hostname when any DNS answer is private", async () => {
  await assert.rejects(
    () => fetchPublicUrl("https://example.com", {
      lookupImpl: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
      transport: async () => assert.fail("transport must not run"),
    }),
    /outbound_url_resolves_private_address/,
  );
});

test("revalidates every redirect hop before transport", async () => {
  let calls = 0;
  await assert.rejects(
    () => fetchPublicUrl("https://example.com/start", {
      lookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
      transport: async () => {
        calls += 1;
        return {
          status: 302,
          ok: false,
          headers: new Headers({ location: "http://127.0.0.1/private" }),
          body: Buffer.alloc(0),
          url: "https://example.com/start",
        };
      },
    }),
    /outbound_url_private_address/,
  );
  assert.equal(calls, 1);
});

test("request transport rejects declared and chunked oversized responses", async (t) => {
  const server = http.createServer((request, response) => {
    if (request.url === "/declared") {
      response.writeHead(200, { "content-length": "100" });
      response.end("x".repeat(100));
      return;
    }
    response.writeHead(200);
    response.write("x".repeat(40));
    response.end("y".repeat(40));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  for (const pathname of ["/declared", "/chunked"]) {
    await assert.rejects(
      () => requestUrlOnce({
        url: new URL(`http://example.test:${port}${pathname}`),
        endpoint: { address: "127.0.0.1", family: 4 },
        timeoutMs: 1000,
        maxBytes: 64,
        headers: {},
      }),
      /outbound_response_too_large/,
    );
  }
});
