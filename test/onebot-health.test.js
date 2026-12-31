import assert from "node:assert/strict";
import test from "node:test";
import { createOneBotHealthCheck } from "../src/app/onebot-health.js";
import { createQqPlatformClient } from "../src/infrastructure/qq-platform/qq-platform-client.js";

const ok = (data) => ({ ok: true, status: 200, body: { status: "ok", retcode: 0, data } });
const online = ok({ online: true, user_id: 12345, nickname: "Test" });
const refused = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
const timeout = new DOMException("timed out", "TimeoutError");
const unsupported = { ok: false, status: 404, body: { retcode: 1404 } };

function fixture(replies, backend = "llbot") {
  let now = 0;
  const calls = [], warnings = [], successes = [], identities = [], timers = [];
  const controller = new AbortController();
  const maintenance = { startedAt: new Date(0).toISOString(), oneBot: { ok: false, lastCheckedAt: null } };
  const platform = createQqPlatformClient({
    backend,
    async postAction(action, _, { signal }) {
      assert.ok(signal instanceof AbortSignal);
      calls.push(action);
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    }
  });
  const check = createOneBotHealthCheck({
    platform, maintenance, ttlMs: 15_000, now: () => now,
    logger: { warn: (message) => warnings.push(message), info: (message) => successes.push(message) },
    onIdentity: (value) => identities.push(value.selfId),
    shutdownSignal: controller.signal,
    schedule(fn, ms) {
      timers.push({ fn, ms });
      return {};
    }
  });
  return {
    check, calls, warnings, successes, identities, timers, controller,
    advance(ms) { now += ms; },
    tick() {
      const { fn, ms } = timers.shift();
      now += ms;
      return fn();
    }
  };
}

test("startup waits for the port without reporting success or failure, then rechecks without a dashboard", async () => {
  const f = fixture([refused, online, refused]);
  const first = await f.check();
  assert.equal(first.ok, false);
  assert.equal(first.starting, true);
  assert.equal(first.lastError, null);
  assert.equal(f.warnings.length, 0);
  assert.equal(f.timers[0].ms, 3000);
  assert.equal((await f.tick()).ok, true);
  assert.deepEqual(f.identities, ["12345"]);
  assert.equal(f.timers.length, 0);
  assert.equal(f.successes.length, 1);
  // Once there has been a good login, the grace period must never hide a real outage.
  const failed = await f.check({ force: true });
  assert.equal(failed.starting, false);
  assert.equal(failed.ok, false);
  assert.equal(f.warnings.length, 1);
});

test("a missing protocol side becomes an outage at 45 seconds and recovers with a short failure cache", async () => {
  const f = fixture([...Array(17).fill(refused), online]);
  await f.check();
  for (let i = 1; i <= 15; i++) assert.equal((await f.tick()).starting, i < 15);
  assert.equal(f.timers.length, 0);
  assert.equal((await f.check()).lastError, "fetch failed");
  await f.check({ force: true });
  assert.deepEqual(f.warnings, ["OneBot health check failed"]);
  f.advance(3000);
  assert.equal((await f.check()).ok, true);
});

test("LLBot reads only the local identity, shares in-flight probes and respects TTL and force", async () => {
  const f = fixture([online, online, ok({ user_id: "54321", online: true })]);
  const [a, b] = await Promise.all([f.check(), f.check({ force: true })]);
  assert.equal(a, b);
  assert.equal(a.nickname, "Test");
  f.advance(14_999);
  assert.equal(await f.check(), a);
  assert.deepEqual(f.calls, ["get_remote_contact_status"]);
  f.advance(1);
  await f.check();
  const switched = await f.check({ force: true });
  assert.equal(switched.selfId, "54321");
  assert.equal(switched.nickname, null);
  assert.equal(f.successes.length, 2);
  assert.equal(f.calls.length, 3);
});

test("a timeout or dropped keep-alive retries once, persistent failure is not masked", async () => {
  const reset = new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } });
  const f = fixture([online, timeout, online, reset, online, timeout, timeout]);
  for (let i = 0; i < 3; i++) assert.equal((await f.check({ force: true })).ok, true);
  assert.equal(f.warnings.length, 0);
  assert.equal(f.successes.length, 1);
  assert.equal((await f.check({ force: true })).ok, false);
  assert.equal(f.calls.length, 7);
  assert.equal(f.warnings.length, 1);
});

test("offline, incomplete, failed or unauthorized responses are never hidden or retried", async () => {
  for (const reply of [
    ok({ user_id: 12345, online: false }), ok({ online: true, user_id: 0 }), ok({ user_id: 12345 }),
    { ...online, body: { ...online.body, retcode: 100 } }, { ok: false, status: 401, body: {} },
    { ...unsupported, status: 403 }
  ]) {
    const f = fixture([reply, online]);
    const status = await f.check();
    assert.equal(status.ok, false);
    assert.equal(status.starting, false);
    assert.equal(f.warnings.length, 1);
    assert.deepEqual(f.identities, []);
    assert.deepEqual(f.calls, ["get_remote_contact_status"]);
  }
});

test("legacy LLBot must report online before the nickname lookup, other platforms use the standard login action", async () => {
  const f = fixture([unsupported, ok({ online: false }), online]);
  assert.equal((await f.check()).ok, false);
  assert.deepEqual(f.calls, ["get_remote_contact_status", "get_status"]);
  const legacy = fixture([unsupported, ok({ online: true }), ok({ user_id: 12345 })]);
  assert.equal((await legacy.check()).ok, true);
  assert.deepEqual(legacy.calls, ["get_remote_contact_status", "get_status", "get_login_info"]);
  for (const backend of ["napcat", "onebot11"]) {
    const other = fixture([ok({ user_id: 12345 })], backend);
    assert.equal((await other.check()).ok, true);
    assert.deepEqual(other.calls, ["get_login_info"]);
  }
});

test("auto mode detects LLBot and re-detects after a backend outage", async () => {
  const f = fixture([ok({ app_name: "LLOneBot" }), online, refused, ok({ app_name: "NapCat" }), online], "auto");
  assert.equal((await f.check()).platform.active, "llbot");
  assert.equal((await f.check({ force: true })).ok, false);
  assert.equal((await f.check({ force: true })).platform.active, "napcat");
  assert.deepEqual(f.calls, ["get_version_info", "get_remote_contact_status", "get_remote_contact_status", "get_version_info", "get_login_info"]);
});

test("shutdown prevents a queued startup retry from initiating another request", async () => {
  const f = fixture([refused, online]);
  await f.check();
  f.controller.abort();
  await f.tick();
  assert.equal(f.calls.length, 1);
});
