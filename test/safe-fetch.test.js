import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { assertSafeUrl, createPinnedLookup, fetchWithUrlPolicy, isPrivateOrReservedAddress, isProxyFakeIpAddress, isUniqueLocalIpv6Address } from "../src/safe-fetch.js";

test("blocks local, private, reserved, credentialed, and unsafe protocol URLs", async () => {
  for (const url of [
    "http://127.0.0.1/image.png",
    "http://[::1]/image.png",
    "http://169.254.169.254/latest/meta-data",
    "file:///etc/passwd",
    "https://user:password@example.com/image.png"
  ]) {
    await assert.rejects(assertSafeUrl(url, { resolveHostname: async () => ["93.184.216.34"] }), (error) => error.code?.startsWith("URL_"));
  }
});

test("allows public addresses, approved local origins, and bounded data images", async () => {
  await assert.doesNotReject(assertSafeUrl("https://example.com/image.png", {
    resolveHostname: async () => ["93.184.216.34"]
  }));
  await assert.doesNotReject(assertSafeUrl("http://127.0.0.1:3000/image", {
    allowedOrigins: new Set(["http://127.0.0.1:3000"])
  }));
  await assert.doesNotReject(assertSafeUrl("data:image/png;base64,AA==", { allowDataImages: true }));
});

test("proxy-compatible mode accepts DNS fake-IP results without allowing literal or ordinary private addresses", async () => {
  await assert.rejects(assertSafeUrl("https://multimedia.nt.qq.com.cn/image.png", {
    resolveHostname: async () => ["198.18.0.127"]
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
  await assert.doesNotReject(assertSafeUrl("https://multimedia.nt.qq.com.cn/image.png", {
    mode: "proxy-compatible",
    resolveHostname: async () => ["198.18.0.127"]
  }));
  await assert.rejects(assertSafeUrl("https://198.18.0.127/image.png", {
    mode: "proxy-compatible"
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
  await assert.rejects(assertSafeUrl("https://private.example/image.png", {
    mode: "proxy-compatible",
    resolveHostname: async () => ["192.168.1.5"]
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
  assert.equal(isProxyFakeIpAddress("198.18.0.127"), true);
  assert.equal(isProxyFakeIpAddress("198.19.255.255"), true);
  assert.equal(isProxyFakeIpAddress("198.20.0.1"), false);
});

test("proxy-compatible mode pins the IPv4 fake address when the fake DNS also answers with IPv6", async () => {
  // Seen on a phone proxy: api.bilibili.com → fc00::71 and 198.18.0.114.
  const fetched = [];
  const response = await fetchWithUrlPolicy("https://api.bilibili.com/x/web-interface/popular", {}, {
    mode: "proxy-compatible",
    resolveHostname: async () => ["fc00::71", "198.18.0.114"],
    fetchImpl: async (url) => {
      fetched.push(String(url));
      return new Response("{}", { status: 200 });
    }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(fetched, ["https://api.bilibili.com/x/web-interface/popular"]);
  await assert.rejects(assertSafeUrl("https://api.bilibili.com/", {
    resolveHostname: async () => ["fc00::71", "198.18.0.114"]
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
  // A unique-local address without a fake IPv4 answer is still private.
  await assert.rejects(assertSafeUrl("https://ula-only.example/", {
    mode: "proxy-compatible",
    resolveHostname: async () => ["fd00::5"]
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
  // Other private answers next to a fake address still block.
  await assert.rejects(assertSafeUrl("https://mixed.example/", {
    mode: "proxy-compatible",
    resolveHostname: async () => ["198.18.0.9", "::1"]
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
  await assert.rejects(assertSafeUrl("https://mixed.example/", {
    mode: "proxy-compatible",
    resolveHostname: async () => ["198.18.0.9", "127.0.0.1"]
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
  assert.equal(isUniqueLocalIpv6Address("fc00::71"), true);
  assert.equal(isUniqueLocalIpv6Address("fdfe:dcba:9876::1"), true);
  assert.equal(isUniqueLocalIpv6Address("fe80::1"), false);
  assert.equal(isUniqueLocalIpv6Address("2001:db8::1"), false);
  assert.equal(isUniqueLocalIpv6Address("198.18.0.1"), false);
});

test("revalidates every redirect target", async () => {
  const fetchImpl = async () => new Response(null, {
    status: 302,
    headers: { location: "http://127.0.0.1/private" }
  });
  await assert.rejects(fetchWithUrlPolicy("https://example.com/start", {}, {
    fetchImpl,
    resolveHostname: async () => ["93.184.216.34"]
  }), (error) => error.code === "URL_PRIVATE_ADDRESS");
});

test("recognizes representative private and public IP ranges", () => {
  assert.equal(isPrivateOrReservedAddress("10.0.0.1"), true);
  assert.equal(isPrivateOrReservedAddress("fd00::1"), true);
  assert.equal(isPrivateOrReservedAddress("8.8.8.8"), false);
  assert.equal(isPrivateOrReservedAddress("::7f00:1"), true);
  assert.equal(isPrivateOrReservedAddress("64:ff9b::7f00:1"), true);
  assert.equal(isPrivateOrReservedAddress("2002:7f00:1::"), true);
  assert.equal(isPrivateOrReservedAddress("3fff::1"), true);
  assert.equal(isPrivateOrReservedAddress("2606:4700:4700::1111"), false);
});

test("pins requests to prevalidated DNS results", async () => {
  const pinnedLookup = createPinnedLookup(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]);
  await new Promise((resolve, reject) => pinnedLookup("example.com", { family: 4 }, (error, address, family) => {
    if (error) return reject(error);
    assert.equal(address, "93.184.216.34");
    assert.equal(family, 4);
    resolve();
  }));
});

test("uses the pinned transport for an explicitly approved private origin", async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"ok":true}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetchWithUrlPolicy(`${origin}/status`, {}, { allowedPrivateOrigins: [origin] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});
