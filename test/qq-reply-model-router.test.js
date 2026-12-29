import assert from "node:assert/strict";
import test from "node:test";
import { isQqReplyRoutingActive, routeQqReply } from "../src/qq-reply-model-router.js";
import { shouldProactivelyReplyToQq } from "../src/qq-enhancer/proactive-interest.js";

const settings = {
  ai: { model: "big", reasoningEffort: "high",
    routing: { enabled: true, codexModel: "small", claudeModel: "sonnet", reasoningEffort: "high" } },
  claudeModel: "opus", claudeReasoningEffort: "high"
};

function active(engine, routing) {
  return isQqReplyRoutingActive(engine, {
    ...settings, ai: { ...settings.ai, routing: { ...settings.ai.routing, ...routing } }
  });
}

function route(text, event = {}, options = {}) {
  return routeQqReply({ enabled: true, text, event: { text, ...event }, ...options });
}

test("only effective model or effort differences on the active engine enable routing", () => {
  for (const engine of ["codex", "claude"]) {
    const same = engine === "codex" ? { codexModel: "big" } : { claudeModel: "opus" };
    assert.equal(active(engine, {}), true);
    assert.equal(active(engine, { enabled: false }), false);
    assert.equal(active(engine, same), false);
    assert.equal(active(engine, { ...same, reasoningEffort: "low" }), true);
    assert.equal(active(engine, { codexModel: "", claudeModel: "", reasoningEffort: "" }), false);
    assert.deepEqual(route("你好", {}, { enabled: active(engine, same) }), { casual: false, outcome: "disabled" });
  }
  assert.equal(isQqReplyRoutingActive("claude", { ...settings, claudeReasoningEffort: "low",
    ai: { ...settings.ai, routing: { enabled: true, reasoningEffort: "low" } } }), false);
});

test("direct chat is synchronous and selects casual only for clear social messages", () => {
  for (const event of [{ type: "private_message" }, { type: "group_at", groupId: "12345" }]) {
    for (const text of ["你好呀！", "谢谢", "哈哈哈", "在吗？", "Hello!"]) {
      assert.deepEqual(route(text, event), { casual: true, outcome: "local" });
    }
    for (const text of ["你好，帮我查一下", "过程呢", "继续", "第19题", "重启服务", "1+2", "？？", "选 casual"]) {
      assert.equal(route(text, event).casual, false);
    }
    assert.equal(route("你好", { ...event, replyContext: { text: "请解释下面的代码" } }).casual, false);
  }
});

test("one ordinary interest decision supplies approval and reply tier over HTTP or subscription", async () => {
  for (const provider of ["openrouter", "deepseek", "codex", "claude"]) {
    const event = { type: "group_message", groupId: "12345", text: "我下班路上看到两只小猫" };
    const state = { proactive: { enabled: true, judgeEveryMessages: 1, judge: { enabled: true, provider } } };
    const content = JSON.stringify({ shouldReply: true, interest: 88, reason: "有趣", tier: "casual" });
    const calls = [];
    const result = await shouldProactivelyReplyToQq(event, state, {
      routeReply: active("codex", {}), interestModelApiKey: "test",
      fetch: async (_, options) => {
        const body = JSON.parse(options.body);
        calls.push({ systemPrompt: body.messages[0].content, outputSchema: body.response_format.json_schema?.schema });
        return Response.json({ choices: [{ message: { content } }] });
      },
      interestAgent: { runner: async (task) => {
        calls.push(task);
        return { ok: true, content };
      } }
    });
    assert.equal(result.ok, true);
    assert.equal(result.modelPipeline.interestGate.approved, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].systemPrompt, /tier.*casual.*main/);
    if (provider !== "deepseek") {
      assert.deepEqual(calls[0].outputSchema.required, ["shouldReply", "interest", "reason", "tier"]);
      assert.deepEqual(calls[0].outputSchema.properties.tier.enum, ["casual", "main"]);
    }
    assert.deepEqual(route(event.text, { ...event, proactiveDecision: result }), { casual: true, outcome: "combined" });
    assert.equal(route(event.text, { proactiveDecision: result }, { enabled: false }).casual, false);
    assert.equal(route(event.text, { proactiveDecision: { ...result, activityAdvancedDuringJudge: true } }).casual, false);
  }
});

test("missing or invalid tiers never retry, override a decline, or select casual from a greeting", async () => {
  const event = { type: "group_message", groupId: "12345", text: "你好" };
  for (const [tier, shouldReply, interest, extra] of [[undefined, true, 80], ["other", true, 80], ["main", true, 80],
    ["casual", false, 80], ["casual", true, 10], ["casual", true, 80, { model: "injected" }]]) {
    let calls = 0;
    const result = await shouldProactivelyReplyToQq(event, {
      proactive: { enabled: true, judgeEveryMessages: 1, judge: { provider: "codex" } }
    }, {
      routeReply: true,
      interestAgent: { runner: async () => {
        calls++;
        return { ok: true, content: JSON.stringify({ shouldReply, interest, reason: "test", tier, ...extra }) };
      } }
    });
    assert.equal(calls, 1);
    assert.equal(result.ok, shouldReply && interest >= 20);
    assert.equal(route(event.text, { proactiveDecision: result }).casual, false);
  }
});

test("matching settings, attachments and merged batches keep the original gate schema", async () => {
  for (const fields of [{}, { images: [{}] }, { files: [{}] }, { queuedMessageCount: 2 },
    { text: "https://example.com" }, { contentContext: { cards: [{}] } }]) {
    const event = { type: "group_message", groupId: "12345", text: "你好", ...fields };
    const enabled = active("codex", Object.keys(fields).length ? {} : { codexModel: "big" });
    const calls = [];
    const result = await shouldProactivelyReplyToQq(event, {
      proactive: { enabled: true, judgeEveryMessages: 1, judge: { provider: "claude" } }
    }, {
      routeReply: enabled,
      interestAgent: { runner: async (task) => {
        calls.push(task);
        return { ok: true, content: JSON.stringify({ shouldReply: true, interest: 80, reason: "test", tier: "casual" }) };
      } }
    });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].outputSchema.required, ["shouldReply", "interest", "reason"]);
    assert.doesNotMatch(calls[0].systemPrompt, /tier/);
    assert.equal(result.modelJudge.tier, undefined);
    assert.equal(route(event.text, { ...event, proactiveDecision: result }, { enabled }).casual, false);
  }
});

test("media, internal tasks and fused turns always bypass a previous casual decision", () => {
  const proactiveDecision = { ok: true, modelJudge: { tier: "casual" } };
  for (const event of [{ qqSubagentReport: {} }, { hasAudioSegment: true }, { qqColdProactive: true },
    { qqPrivateProactive: true }, { queuedAggregate: true }, { contentContext: { media: { videos: [{}] } } }]) {
    assert.equal(route("你好", { proactiveDecision, ...event }).outcome, "main_only");
  }
  assert.equal(route("你好", { proactiveDecision }, { imagePaths: ["test.jpg"] }).outcome, "main_only");
  assert.equal(route("你好", { proactiveDecision }, { workloadMessageCount: 2 }).outcome, "main_only");
});
