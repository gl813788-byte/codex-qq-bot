import assert from "node:assert/strict";
import test from "node:test";
import { routeQqReply } from "../src/qq-reply-model-router.js";
import { runQqInterestModelStructuredTask } from "../src/qq-enhancer/proactive-interest.js";

function route(overrides = {}) {
  return routeQqReply({
    enabled: true, event: { senderId: "123" }, text: "你好", intent: {}, workloadMessageCount: 1,
    imagePaths: [], interest: { provider: "claude", model: "haiku", agent: { timeoutMs: 1000 } },
    timeoutMs: 6500, runTask: runQqInterestModelStructuredTask, ...overrides
  });
}

test("the subscription interest model decides, including follow-ups, independent of keywords", async () => {
  const tasks = [];
  const interest = { provider: "claude", model: "haiku", agent: {
    timeoutMs: 1000, reasoningEffort: "low",
    runner: async (task) => {
      tasks.push(task);
      return { ok: true, content: JSON.stringify({ tier: tasks.length === 1 ? "main" : "casual" }) };
    }
  } };
  const exchanges = [{ senderId: "123", userText: "question", reply: "answer" }, { senderId: "987", reply: "private" }];
  assert.equal((await route({ interest, exchanges })).casual, false);
  assert.equal((await route({ interest, text: "我下班路上看到两只小猫" })).casual, true);
  assert.equal(tasks[0].model, "haiku");
  assert.equal(tasks[0].reasoningEffort, "low");
  assert.deepEqual(JSON.parse(tasks[0].userText), {
    currentMessage: "你好", quotedText: null, previousExchange: { user: "question", assistant: "answer" }
  });
  assert.equal(tasks.length, 2);
});

test("HTTP interest providers use the configured model and receive only bounded text", async () => {
  let request;
  const result = await route({
    event: { replyContext: { text: "a".repeat(1000) } }, intent: { hasReply: true },
    interest: { provider: "openrouter", apiKey: "test", model: "example/chat" },
    runTask: (task) => runQqInterestModelStructuredTask({ ...task, fetch: async (_, options) => {
      request = JSON.parse(options.body);
      return Response.json({ choices: [{ message: { content: '{"tier":"casual"}' } }] });
    } })
  });
  assert.equal(result.casual, true);
  assert.equal(request.model, "example/chat");
  assert.equal(JSON.parse(request.messages[1].content).quotedText.length, 600);
});

test("missing, invalid, failed and cancelled decisions keep the main model", async () => {
  for (const result of [null, { ok: false }, { ok: true, value: { tier: "other" } },
    { ok: true, value: { tier: "casual", model: "injected" } }]) {
    assert.equal((await route({ runTask: async () => result })).outcome, "fallback");
  }
  assert.equal((await route({ runTask: async () => { throw new Error("oops"); } })).outcome, "fallback");
  const stop = new AbortController();
  const result = await route({ signal: stop.signal, runTask: ({ signal }) => {
    stop.abort();
    assert.equal(signal.aborted, true);
    return new Promise(() => {});
  } });
  assert.deepEqual(result, { casual: false, outcome: "cancelled" });
});

test("disabled routing, attachments, internal tasks and merged batches skip the classifier", async () => {
  for (const fields of [{ enabled: false }, { workloadMessageCount: 2 }, { imagePaths: ["image"] }, { intent: { hasFiles: true } },
    { event: { qqSubagentReport: {} } }, { event: { hasAudioSegment: true } }, { event: { qqColdProactive: true } }]) {
    let calls = 0;
    assert.equal((await route({ ...fields, runTask: () => { calls++; } })).casual, false);
    assert.equal(calls, 0);
  }
});
