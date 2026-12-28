import assert from "node:assert/strict";
import test from "node:test";
import { createLlbotUpdateScheduler } from "../src/app/llbot-update-scheduler.js";
import { createEnvironmentConfig } from "../src/config/environment.js";

test("only an explicitly managed LLBot runs the local updater", () => {
  const config = (backend, controller) => createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_QQ_PLATFORM: backend,
    CODEX_REMOTE_CONTACT_LLBOT_UPDATE_CONTROLLER: controller
  }).llbotUpdateController;
  assert.equal(config("llbot", "/opt/ncc"), "/opt/ncc");
  assert.equal(config("auto", "/opt/ncc"), "");
  assert.equal(config("napcat", "/opt/ncc"), "");
  assert.equal(config("llbot", "ncc"), "");
  assert.equal(config("llbot"), "");
});

test("the scheduler respects idle, warmup, host capacity and overlapping ticks", async () => {
  let time = 0, ready = false, reservations = 0, attempts = 0;
  const results = [];
  const scheduler = createLlbotUpdateScheduler({
    now: () => time, ready: () => ready, controller: "/opt/ncc",
    acquire: async () => { reservations++; return { release: () => reservations-- }; },
    run: async (path) => {
      assert.equal(path, "/opt/ncc");
      assert.equal(reservations, 1);
      attempts++;
      time += 3_600_000;
      await scheduler.tick();
      return "updated";
    },
    onResult: value => results.push(value)
  });
  await scheduler.tick();
  time += 300_000;
  await scheduler.tick();
  assert.equal(attempts, 0);
  ready = true;
  await scheduler.tick();
  assert.equal(reservations, 0);
  assert.deepEqual(results, ["updated"]);
});

test("failed and skipped jobs have bounded retries and do not leak stderr", async () => {
  let time = 0, released = 0;
  const results = [];
  const scheduler = createLlbotUpdateScheduler({
    controller: "/opt/ncc", now: () => time, ready: () => true,
    acquire: async () => ({ release: () => released++ }),
    run: async () => { throw new Error("sensitive"); },
    onResult: value => results.push(value)
  });
  time = 300_000;
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(released, 1);
  assert.deepEqual(results, ["failed"]);
});
