import assert from "node:assert/strict";
import test from "node:test";
import {
  judgeQqColdGroupTopicStart,
  judgeQqPrivateProactiveStart,
  runQqInterestModelStructuredTask,
  shouldProactivelyReplyToQq
} from "../src/qq-enhancer/proactive-interest.js";
import { resetQqProactiveCycleAfterBotReply } from "../src/qq-proactive-cycle-state.js";

test("cold-group interest model decides only whether to start before the main model researches", async () => {
  let requestBody = null;
  const result = await judgeQqColdGroupTopicStart({
    apiKey: "test-key",
    baseUrl: "https://openrouter.test/api/v1",
    model: "test/interest-model",
    timeoutMs: 1500,
    selfPersona: { interests: [{ topic: "AI 工具", weight: 90 }] },
    coldInterest: {
      idleHours: 6,
      idleHoursRequired: 4,
      unansweredBotStreak: 0,
      interestMultiplier: 1,
      socialHours: { label: "13:00–03:00" }
    },
    recentMessages: [{ sender: "群友", text: "最近在折腾新工具", at: "2026-08-26T14:00:00.000Z" }],
    fetch: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        choices: [{
          message: { content: JSON.stringify({ shouldStart: true, mode: "topic", interest: 82, reason: "现在适合启动" }) },
          finish_reason: "stop"
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.shouldStart, true);
  assert.equal(requestBody.temperature, 0.8);
  assert.match(requestBody.messages[0].content, /不能提供具体话题、搜索词、回复草稿或聊天风格/);
  assert.match(requestBody.messages[0].content, /topic（让主模型按自身兴趣选题/);
  assert.match(requestBody.messages[0].content, /几小时前或几天前/);
  const payload = JSON.parse(requestBody.messages[1].content);
  assert.match(payload.recentMessages[0].time, /2026年8月26日|8月26日|昨天|今天/);
  assert.deepEqual(requestBody.response_format.json_schema.schema.required, ["shouldStart", "mode", "interest", "reason"]);
});

test("cold-group start safely repairs common DeepSeek JSON shape drift without a failed retry", async () => {
  let fetchCount = 0;
  const result = await judgeQqColdGroupTopicStart({
    provider: "deepseek",
    apiKey: "test-key",
    baseUrl: "https://deepseek.test",
    model: "deepseek-test",
    timeoutMs: 1500,
    fetch: async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({
        choices: [{
          message: { content: JSON.stringify({ shouldStart: true, mode: "topic", interest: 0.85 }) },
          finish_reason: "stop"
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });

  assert.equal(result.ok, true);
  assert.equal(fetchCount, 1);
  assert.equal(result.formatRetryCount, 0);
  assert.equal(result.normalizedOutput, true);
  assert.deepEqual(result.value, {
    shouldStart: true,
    mode: "topic",
    interest: 85,
    reason: "兴趣模型选择现在主动出现。"
  });
});

test("cold-group start converts boolean and label interest values while keeping the start switch strict", async () => {
  const outputs = [
    { shouldStart: true, mode: "topic", interest: true },
    { shouldStart: false, mode: "silent", interest: "low" }
  ];
  for (const [index, output] of outputs.entries()) {
    const result = await judgeQqColdGroupTopicStart({
      provider: "deepseek",
      apiKey: "test-key",
      baseUrl: "https://deepseek.test",
      model: "deepseek-test",
      timeoutMs: 1500,
      fetch: async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(output) }, finish_reason: "stop" }]
      }), { status: 200, headers: { "content-type": "application/json" } })
    });
    assert.equal(result.ok, true, `output ${index} should be normalized`);
    assert.equal(typeof result.value.interest, "number");
    assert.equal(typeof result.value.reason, "string");
  }
});

test("cold-group interest input compresses adjacent duplicate messages from two onward", async () => {
  let requestBody = null;
  await judgeQqColdGroupTopicStart({
    apiKey: "test-key",
    baseUrl: "https://openrouter.test/api/v1",
    model: "test/interest-model",
    timeoutMs: 1500,
    maxRecentMessages: 2,
    recentMessages: [
      { messageId: "1", senderId: "10000", text: "有人吗" },
      { messageId: "2", senderId: "20000", text: "有人吗" },
      { messageId: "3", senderId: "30000", text: "有人吗" }
    ],
    fetch: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        choices: [{
          message: { content: JSON.stringify({ shouldStart: false, mode: "silent", interest: 10, reason: "继续安静" }) },
          finish_reason: "stop"
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });

  const payload = JSON.parse(requestBody.messages[1].content);
  assert.equal(payload.recentMessages.length, 1);
  assert.equal(payload.recentMessages[0].sender, "QQ 30000");
  assert.equal(payload.recentMessages[0].text, "有人吗（连续重复 3 条）");
});

test("private proactive interest model owns the start decision while the main model owns wording", async () => {
  let requestBody = null;
  const result = await judgeQqPrivateProactiveStart({
    apiKey: "test-key",
    baseUrl: "https://openrouter.test/api/v1",
    model: "test/interest-model",
    timeoutMs: 1500,
    selfPersona: { interests: [{ topic: "语言", weight: 80 }] },
    privateInterest: { phase: "long", frequency: "low", idleHours: 30, unansweredBotStreak: 0 },
    frequencyPrior: { probability: 0.12, roll: 0.09 },
    recentMessages: [{ senderId: "10000", senderName: "联系人", text: "下次再聊语法" }],
    fetch: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        choices: [{
          message: { content: JSON.stringify({ shouldStart: true, interest: 72, reason: "有自然延续点" }) },
          finish_reason: "stop"
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.shouldStart, true);
  assert.equal(requestBody.temperature, 0.8);
  assert.match(requestBody.messages[0].content, /不能写具体私聊内容、开场句或风格建议/);
  const payload = JSON.parse(requestBody.messages[1].content);
  assert.equal(payload.frequencyPrior.probability, 0.12);
  assert.equal(payload.frequencyPrior.roll, 0.09);
});

test("a planned routine chat reaches both judges as an intention without null prompt lines", async () => {
  const bodies = [];
  const fetch = (decision) => async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(decision) }, finish_reason: "stop" }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const common = { apiKey: "test-key", baseUrl: "https://openrouter.test/api/v1", model: "test/interest-model", timeoutMs: 1500 };
  const routinePlan = { source: "daily_routine", activity: "找朋友聊聊天", intention: "把下午刷到的视频分享过去".repeat(5), window: "15:00-16:00" };
  await judgeQqPrivateProactiveStart({
    ...common,
    routinePlan,
    recentMessages: [{ senderId: "10000", text: "下次聊" }],
    fetch: fetch({ shouldStart: true, interest: 70, reason: "计划内的自然分享" })
  });
  await judgeQqColdGroupTopicStart({
    ...common,
    routinePlan,
    recentMessages: [{ senderId: "10000", text: "有人吗" }],
    fetch: fetch({ shouldStart: false, mode: "silent", interest: 20, reason: "群里正在聊别的" })
  });
  for (const body of bodies) {
    assert.doesNotMatch(body.messages[0].content, /^null$/m);
    assert.match(body.messages[0].content, /routinePlan/);
    const payload = JSON.parse(body.messages[1].content);
    assert.equal(payload.routinePlan.source, "daily_routine");
    assert.equal([...payload.routinePlan.intention].length, 60);
  }
  // Without a plan neither the field nor its instruction appears.
  bodies.length = 0;
  await judgeQqPrivateProactiveStart({ ...common, recentMessages: [], fetch: fetch({ shouldStart: false, interest: 5, reason: "没话说" }) });
  assert.doesNotMatch(bodies[0].messages[0].content, /routinePlan|^null$/m);
  assert.equal(JSON.parse(bodies[0].messages[1].content).routinePlan, undefined);
});

function sse(data) {
  return `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;
}

function waitForChunk(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

function streamResponse(chunks, signal) {
  const encoder = new TextEncoder();
  let index = 0;
  return new Response(new ReadableStream({
    async pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      const chunk = chunks[index++];
      await waitForChunk(chunk.delayMs || 0, signal);
      controller.enqueue(encoder.encode(chunk.data));
    }
  }), {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  });
}

function proactiveState(timeoutMs = 1500, overrides = {}) {
  return {
    ownerUserIds: [],
    proactive: {
      enabled: true,
      judgeEveryMessages: overrides.judgeEveryMessages ?? 1,
      judgeEveryMinutes: overrides.judgeEveryMinutes ?? 5,
      messageCountByGroupId: {},
      judge: {
        enabled: true,
        model: overrides.model ?? "test/streaming-model",
        baseUrl: "https://openrouter.test/api/v1",
        timeoutMs,
        minInterest: 20,
        maxRecentMessages: 8
      }
    }
  };
}

function jsonJudgeResponse({
  shouldReply = true,
  interest = 88
} = {}) {
  return new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          shouldReply,
          interest,
          reason: "测试"
        })
      },
      finish_reason: "stop"
    }]
  }), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

const event = {
  type: "group_message",
  groupId: "12345",
  text: "这个编程工具挺有意思"
};

test("runs bounded miscellaneous triage through the configured interest model", async () => {
  let requestBody;
  const result = await runQqInterestModelStructuredTask({
    apiKey: "configured-for-test",
    baseUrl: "https://openrouter.test/api/v1",
    model: "test/interest-model",
    taskName: "qq_knowledge_deletion_triage",
    temperature: 0.15,
    systemPrompt: "只对低频黑话删除申请做有界初筛，主模型随后终审。",
    payload: { title: "挖土", retainedOccurrenceCount: 8, occurrenceSample: [{ at: "2025-01-01", text: "继续挖土" }] },
    responseSchema: {
      type: "object",
      properties: {
        recommendDelete: { type: "boolean" },
        reason: { type: "string" }
      },
      required: ["recommendDelete", "reason"],
      additionalProperties: false
    },
    validate: (value) => typeof value?.recommendDelete === "boolean" && typeof value?.reason === "string",
    fetch: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        choices: [{
          message: { content: JSON.stringify({ recommendDelete: false, reason: "含义稳定，应交主模型复核" }) },
          finish_reason: "stop"
        }]
      }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.model, "test/interest-model");
  assert.deepEqual(result.value, { recommendDelete: false, reason: "含义稳定，应交主模型复核" });
  assert.equal(requestBody.model, "test/interest-model");
  assert.equal(requestBody.response_format.json_schema.name, "qq_knowledge_deletion_triage");
  assert.equal(requestBody.response_format.json_schema.strict, true);
  assert.equal(requestBody.temperature, 0.15);
  assert.match(requestBody.messages[0].content, /后台兴趣与杂项判断模型/);
  assert.match(requestBody.messages[0].content, /不和群友聊天/);
  assert.match(requestBody.messages[0].content, /【唯一任务】qq_knowledge_deletion_triage/);
  assert.deepEqual(JSON.parse(requestBody.messages[1].content), {
    title: "挖土",
    retainedOccurrenceCount: 8,
    occurrenceSample: [{ at: "2025-01-01", text: "继续挖土" }]
  });
});

test("runs structured interest tasks through DeepSeek-compatible JSON mode", async () => {
  let request;
  const result = await runQqInterestModelStructuredTask({
    provider: "deepseek",
    apiKey: "deep-key",
    baseUrl: "https://api.deepseek.test",
    model: "deepseek-v4-flash",
    taskName: "deepseek_interest_test",
    payload: { topic: "AI" },
    responseSchema: {
      type: "object",
      properties: { interested: { type: "boolean" } },
      required: ["interested"],
      additionalProperties: false
    },
    validate: (value) => typeof value?.interested === "boolean",
    fetch: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"interested":true}' }, finish_reason: "stop" }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.provider, "deepseek");
  assert.equal(request.url, "https://api.deepseek.test/chat/completions");
  assert.deepEqual(request.body.response_format, { type: "json_object" });
  assert.equal("reasoning" in request.body, false);
  assert.equal("provider" in request.body, false);
  assert.equal("http-referer" in request.options.headers, false);
});

test("proactive judge resets its idle timeout while reasoning and content tokens continue", async () => {
  let requestBody;
  const fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return streamResponse([
      { data: sse({ choices: [{ delta: { reasoning: "分析一" } }] }) },
      { delayMs: 900, data: sse({ choices: [{ delta: { reasoning: "分析二" } }] }) },
      { delayMs: 900, data: sse({ choices: [{ delta: { content: "ANALYSIS: 话题相关，可以自然补充。\nFINAL_JSON: " } }] }) },
      { delayMs: 900, data: sse({ choices: [{ delta: { content: "{\"shouldReply\":true,\"interest\":88,\"reason\":\"相关\"}" }, finish_reason: "stop" }] }) },
      { data: sse("[DONE]") }
    ], options.signal);
  };

  const result = await shouldProactivelyReplyToQq(event, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    fetch,
    recentMessages: [
      {
        senderId: "10000",
        senderName: "测试群友",
        text: "前面在讨论 Node 部署",
        atMentions: [{ userId: "20000", name: "被艾特者" }]
      },
      { senderId: "assistant", isAssistant: true, text: "可以看日志定位" }
    ],
    humanStyle: {
      sampleSize: 120,
      messagesPerHour: 42,
      sameSpeakerContinuationRatio: 0.42,
      multiMessageRunRatio: 0.38,
      messagesInMultiRunsRatio: 0.6,
      runP90: 3,
      maxRun: 5,
      activeMinuteMedianMessages: 2,
      activeMinuteP90Messages: 5,
      sameSpeakerGapMedianSeconds: 18,
      speakerSwitchGapMedianSeconds: 34,
      medianTextChars: 6,
      p90TextChars: 12,
      imageMessageRatio: 0.18,
      emojiMessageRatio: 0.06,
      replyMessageRatio: 0.12,
      adaptiveLearning: {
        group: {
          sampleSize: 800,
          burstContinuationRatio: 0.21,
          gapSampleSize: 64,
          medianGapSeconds: 41,
          interruptionSampleSize: 48,
          interruptionRate: 0.625,
          interruptionWindowSeconds: 120
        }
      }
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.modelJudge.interest, 88);
  assert.equal(result.autonomous, true);
  assert.equal(result.proactiveKind, "ordinary_group_reply");
  assert.equal(result.modelPipeline.interestGate.approved, true);
  assert.equal(result.modelPipeline.mainContent.role, "conversation_content");
  assert.equal(result.modelJudge.finishReason, "stop");
  assert.deepEqual(result.replyContext, [
    {
      sender: "测试群友(QQ 10000)",
      text: "前面在讨论 Node 部署",
      replyToBot: false,
      mentions: ["被艾特者(QQ 20000)"]
    },
    { sender: "bot", text: "可以看日志定位", replyToBot: false }
  ]);
  assert.ok(result.modelJudge.durationMs >= 2500);
  assert.equal(requestBody.stream, true);
  assert.equal(requestBody.temperature, 0.65);
  assert.equal(requestBody.max_tokens, 2048);
  assert.deepEqual(requestBody.reasoning, { effort: "none" });
  assert.deepEqual(requestBody.provider, { require_parameters: true });
  assert.equal(requestBody.response_format.type, "json_schema");
  assert.equal(requestBody.response_format.json_schema.strict, true);
  assert.deepEqual(requestBody.response_format.json_schema.schema.required, [
    "shouldReply",
    "interest",
    "reason"
  ]);
  assert.match(requestBody.messages[0].content, /只返回 JSON Schema 指定的对象/);
  assert.match(requestBody.messages[0].content, /结合当前消息、引用和最近上下文/);
  const judgeInput = JSON.parse(requestBody.messages[1].content);
  assert.equal(judgeInput.recentMessages[0].sender, "测试群友(QQ 10000)");
  assert.deepEqual(judgeInput.recentMessages[0].mentions, ["被艾特者(QQ 20000)"]);
  assert.deepEqual(judgeInput.groupHumanRhythm.conversationContinuity.recentRememberedWindow, {
    sampleSize: 120,
    sameSpeakerContinuationMessageRatio: 0.42,
    multiMessageRunRatio: 0.38,
    messagesInMultiMessageRunsRatio: 0.6,
    p90SameSpeakerRunLength: 3,
    maxSameSpeakerRunLength: 5,
    activeMinuteMedianMessages: 2,
    activeMinuteP90Messages: 5,
    medianSameSpeakerGapSeconds: 18,
    medianSpeakerSwitchGapSeconds: 34
  });
  assert.deepEqual(judgeInput.groupHumanRhythm.conversationContinuity.learnedHistory, {
    humanMessageSampleSize: 800,
    activeTransitionSampleSize: 48,
    activeTransitionWindowSeconds: 120,
    speakerSwitchRatioWithinActiveTransitions: 0.625,
    sameSpeakerRatioWithinActiveTransitions: 0.375,
    sameSpeakerContinuationMessageRatio: 0.21,
    recentGapSampleSize: 64,
    medianRecentAdjacentGapSeconds: 41
  });
  assert.match(judgeInput.groupHumanRhythm.conversationContinuity.interpretation, /当前消息与最近上下文优先/);
  assert.match(requestBody.messages[0].content, /近期同一人连续补充/);
  assert.match(requestBody.messages[0].content, /任何高比例都不能自动触发回复/);
});

test("ordinary interest input shows a repeated current message once with its total count", async () => {
  let requestBody;
  const repeatedEvent = {
    ...event,
    raw: { message_id: "3" },
    text: "复读内容"
  };
  const result = await shouldProactivelyReplyToQq(repeatedEvent, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    fetch: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return jsonJudgeResponse({ shouldReply: true, interest: 90 });
    },
    recentMessages: [
      { messageId: "0", senderId: "400", text: "前一段话" },
      { messageId: "1", senderId: "100", text: "复读内容" },
      { messageId: "2", senderId: "200", text: "复读内容" },
      { messageId: "3", senderId: "300", text: "复读内容" }
    ]
  });

  const judgeInput = JSON.parse(requestBody.messages[1].content);
  assert.equal(judgeInput.currentMessage.text, "复读内容（连续重复 3 条）");
  assert.deepEqual(judgeInput.recentMessages.map((item) => item.text), ["前一段话"]);
  assert.deepEqual(result.replyContext.map((item) => item.text), ["前一段话"]);
});

test("proactive judge retries once when structured output omits a required decision field", async () => {
  let fetchCount = 0;
  const requestBodies = [];
  const result = await shouldProactivelyReplyToQq(event, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    fetch: async (_url, options) => {
      fetchCount += 1;
      requestBodies.push(JSON.parse(options.body));
      if (fetchCount === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                shouldReply: true,
                reason: "测试"
              })
            },
            finish_reason: "stop"
          }]
        }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      return jsonJudgeResponse({ shouldReply: true, interest: 76 });
    }
  });

  assert.equal(result.ok, true);
  assert.equal(fetchCount, 2);
  assert.equal(result.modelJudge.attemptCount, 2);
  assert.equal(result.modelJudge.formatRetryCount, 1);
  assert.equal(result.modelJudge.structuredOutput, true);
  assert.equal(result.modelJudge.interest, 76);
  assert.equal(requestBodies[1].response_format.type, "json_schema");
  assert.match(requestBodies[1].messages[0].content, /唯一一次格式重试/);
});

test("proactive judge aborts only after the token stream stays idle", async () => {
  const fetch = async (_url, options) => streamResponse([
    { data: sse({ choices: [{ delta: { reasoning: "开始分析" } }] }) },
    { delayMs: 2500, data: sse({ choices: [{ delta: { content: "too late" } }] }) }
  ], options.signal);

  const result = await shouldProactivelyReplyToQq(event, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    fetch
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /produced no new token for 1500ms/);
  assert.ok(result.modelJudge.durationMs >= 1400);
  assert.ok(result.modelJudge.durationMs < 2400);
});

test("minute trigger does nothing when no new ordinary group message exists", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 2 });
  let fetchCount = 0;
  const result = await shouldProactivelyReplyToQq(event, state, {
    triggerMode: "time",
    countMessage: false,
    now: () => 10 * 60 * 1000,
    openRouterApiKey: "configured-for-test",
    fetch: async () => {
      fetchCount += 1;
      return jsonJudgeResponse();
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "no new proactive messages to inspect");
  assert.equal(fetchCount, 0);
  assert.equal(state.proactive.messageCountByGroupId[event.groupId] || 0, 0);
});

test("ordinary time checks keep stale-topic protection unless restored for wall-clock catch-up", async () => {
  const nowMs = 60 * 60 * 1000;
  const staleEvent = { ...event, proactiveObservedAtMs: 1_000 };
  const regularState = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 2 });
  regularState.proactive.messageCountByGroupId[event.groupId] = 1;
  regularState.proactive.lastJudgeAtByGroupId = { [event.groupId]: 1_000 };
  let fetchCount = 0;
  const helpers = {
    triggerMode: "time",
    countMessage: false,
    now: () => nowMs,
    openRouterApiKey: "configured-for-test",
    fetch: async () => {
      fetchCount += 1;
      return jsonJudgeResponse();
    }
  };

  const regular = await shouldProactivelyReplyToQq(staleEvent, regularState, helpers);
  assert.equal(regular.reason, "latest proactive topic is stale");
  assert.equal(fetchCount, 0);

  const restoredState = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 2 });
  restoredState.proactive.messageCountByGroupId[event.groupId] = 1;
  restoredState.proactive.lastJudgeAtByGroupId = { [event.groupId]: 1_000 };
  const restored = await shouldProactivelyReplyToQq({
    ...staleEvent,
    proactiveRestoredCatchUp: true
  }, restoredState, helpers);
  assert.equal(restored.ok, true);
  assert.equal(fetchCount, 1);
  assert.equal(restoredState.proactive.lastJudgeAtByGroupId[event.groupId], nowMs);
});

test("explicit mentions and replies to the bot never enter a proactive cycle", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 1, judgeEveryMinutes: 1 });
  let fetchCount = 0;
  const result = await shouldProactivelyReplyToQq({ ...event, isReplyToSelf: true }, state, {
    openRouterApiKey: "configured-for-test",
    fetch: async () => {
      fetchCount += 1;
      return jsonJudgeResponse();
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "explicit mention is handled by mention-only route");
  assert.equal(fetchCount, 0);
  assert.equal(state.proactive.messageCountByGroupId[event.groupId] || 0, 0);
});

test("a frozen post-reply message batch enters one semantic interest review before the main model", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 5 });
  let requestBody;
  const followUpEvent = {
    ...event,
    senderId: "10001",
    text: "看了，第一条是连接超时",
    raw: { message_id: "3" }
  };
  const conversationFollowUp = {
    candidate: true,
    anchorText: "先看日志里的第一条报错",
    anchorAt: "2026-08-13T03:59:00.000Z",
    gapSeconds: 60,
    windowSeconds: 240,
    messageLimit: 4,
    batchMessageCount: 2,
    quietWindowMs: 5000,
    interveningHumanCount: 0,
    interveningOtherSenderCount: 0,
    statisticalBasis: {
      memberSampleSize: 40,
      memberMedianGapSeconds: 60,
      memberBurstContinuationRatio: 0.4
    }
  };
  const result = await shouldProactivelyReplyToQq(followUpEvent, state, {
    openRouterApiKey: "configured-for-test",
    conversationFollowUp,
    recentMessages: [
      { senderId: "assistant", isAssistant: true, replyTargetId: "10001", text: conversationFollowUp.anchorText },
      { senderId: "10001", messageId: "3", text: followUpEvent.text }
    ],
    fetch: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return jsonJudgeResponse({ shouldReply: true, interest: 86 });
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.triggerReason, "bot_conversation_follow_up");
  assert.equal(result.messageCount, 1);
  assert.equal(result.conversationFollowUp.anchorText, conversationFollowUp.anchorText);
  assert.match(result.promptHint, /语义上延续/);
  assert.equal(result.modelPipeline.interestGate.task, "qq_ordinary_group_reply");
  const systemPrompt = requestBody.messages[0].content;
  const payload = JSON.parse(requestBody.messages[1].content);
  assert.match(systemPrompt, /自适应分钟窗与条数上限/);
  assert.match(systemPrompt, /本批只允许这一次判断/);
  assert.match(systemPrompt, /开放闲聊.*即兴接梗.*不要求点名/);
  assert.doesNotMatch(systemPrompt, /不得为制造笑点/);
  assert.match(systemPrompt, /只剩应声、笑声.*shouldReply=false/);
  assert.match(systemPrompt, /追问、纠正.*不按字数或消息类型一刀切/);
  assert.equal(payload.proactiveJudgeInterval.triggeredBy, "bot_conversation_follow_up");
  assert.equal(payload.conversationFollowUpCandidate.anchorText, conversationFollowUp.anchorText);
  assert.equal(payload.conversationFollowUpCandidate.messageLimit, 4);
  assert.equal(payload.conversationFollowUpCandidate.batchMessageCount, 2);
  assert.equal(payload.conversationFollowUpCandidate.quietWindowMs, 5000);
  assert.match(payload.conversationFollowUpCandidate.decisionRule, /真实语义承接/);
});

test("affirmative proactive decisions retain context images only for the formal reply", async () => {
  let requestBody;
  const result = await shouldProactivelyReplyToQq(event, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    fetch: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return jsonJudgeResponse({ shouldReply: true, interest: 90 });
    },
    recentMessages: [
      {
        senderId: "100",
        text: "看前面这张截图",
        images: [{ file: "context.png", url: "https://example.test/context.png", raw: { secret: "drop" } }]
      },
      {
        senderId: "200",
        text: "",
        images: [{ file: "image-only.jpg", url: "https://example.test/image-only.jpg" }]
      }
    ]
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.replyContext.map((item) => item.imageCount), [1, 1]);
  assert.deepEqual(result.replyContext.flatMap((item) => item.images).map((image) => image.file), [
    "context.png",
    "image-only.jpg"
  ]);
  const judgeInput = JSON.parse(requestBody.messages[1].content);
  assert.deepEqual(judgeInput.recentMessages.map((item) => item.imageCount), [1, 1]);
  assert.equal(judgeInput.recentMessages.some((item) => "images" in item), false);
  assert.doesNotMatch(requestBody.messages[1].content, /example\.test|context\.png|image-only\.jpg/);
});

test("declined proactive decisions do not expose context images to a formal reply", async () => {
  let requestBody;
  const result = await shouldProactivelyReplyToQq(event, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    fetch: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return jsonJudgeResponse({ shouldReply: false, interest: 95 });
    },
    recentMessages: [{ senderId: "100", text: "截图", images: [{ file: "private-context.png" }] }]
  });

  assert.equal(result.ok, false);
  assert.equal("replyContext" in result, false);
  assert.doesNotMatch(requestBody.messages[1].content, /private-context\.png/);
});

test("minute trigger consumes pending messages and resets both cycles", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 2 });
  let nowMs = 1_000_000;
  let fetchCount = 0;
  const helpers = {
    now: () => nowMs,
    openRouterApiKey: "configured-for-test",
    fetch: async () => {
      fetchCount += 1;
      return jsonJudgeResponse();
    }
  };

  const first = await shouldProactivelyReplyToQq(event, state, helpers);
  assert.equal(first.reason, "waiting for proactive judge message interval");
  assert.equal(state.proactive.messageCountByGroupId[event.groupId], 1);

  nowMs += 2 * 60 * 1000 - 1;
  const early = await shouldProactivelyReplyToQq(event, state, {
    ...helpers,
    triggerMode: "time",
    countMessage: false
  });
  assert.equal(early.reason, "waiting for proactive judge minute interval");
  assert.equal(fetchCount, 0);

  nowMs += 1;
  const due = await shouldProactivelyReplyToQq({ ...event, proactiveObservedAtMs: nowMs }, state, {
    ...helpers,
    triggerMode: "time",
    countMessage: false
  });
  assert.equal(due.ok, true);
  assert.equal(due.triggerReason, "minute_interval");
  assert.equal(due.consumedMessageCount, 1);
  assert.equal(due.messageCountRemaining, 0);
  assert.equal(state.proactive.messageCountByGroupId[event.groupId], 0);
  assert.equal(state.proactive.lastJudgeAtByGroupId[event.groupId], nowMs);
  assert.equal(fetchCount, 1);

  nowMs += 5 * 60 * 1000;
  const emptyCycle = await shouldProactivelyReplyToQq(event, state, {
    ...helpers,
    triggerMode: "time",
    countMessage: false
  });
  assert.equal(emptyCycle.reason, "no new proactive messages to inspect");
  assert.equal(fetchCount, 1);
});

test("message-count trigger also restarts the minute cycle", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 2, judgeEveryMinutes: 5 });
  let nowMs = 2_000_000;
  let fetchCount = 0;
  const helpers = {
    now: () => nowMs,
    openRouterApiKey: "configured-for-test",
    fetch: async () => {
      fetchCount += 1;
      return jsonJudgeResponse();
    }
  };

  const first = await shouldProactivelyReplyToQq(event, state, helpers);
  assert.equal(first.ok, false);
  nowMs += 1000;
  const second = await shouldProactivelyReplyToQq(event, state, helpers);
  assert.equal(second.ok, true);
  assert.equal(second.triggerReason, "message_count");
  assert.equal(second.messageCountRemaining, 0);
  assert.equal(state.proactive.lastJudgeAtByGroupId[event.groupId], nowMs);

  nowMs += 6 * 60 * 1000;
  const timer = await shouldProactivelyReplyToQq(event, state, {
    ...helpers,
    triggerMode: "time",
    countMessage: false
  });
  assert.equal(timer.reason, "no new proactive messages to inspect");
  assert.equal(fetchCount, 1);
});

test("uses per-group learned proactive intervals supplied by the runtime", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 5 });
  const helpers = {
    judgeEveryMessages: 2,
    judgeEveryMinutes: 1,
    openRouterApiKey: "configured-for-test",
    fetch: async () => jsonJudgeResponse()
  };
  const first = await shouldProactivelyReplyToQq(event, state, helpers);
  const second = await shouldProactivelyReplyToQq(event, state, helpers);
  assert.equal(first.reason, "waiting for proactive judge message interval");
  assert.equal(first.judgeEveryMessages, 2);
  assert.equal(second.ok, true);
  assert.equal(second.judgeEveryMinutes, 1);
});

test("persona keyword immediately triggers one contextual judge with all interest signals combined", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 5 });
  let requestBody;
  const result = await shouldProactivelyReplyToQq({ ...event, text: "小星看看这个编程问题" }, state, {
    openRouterApiKey: "configured-for-test",
    interestKeywordMatch: { matched: true, keywords: ["小星", "编程"], nameMatched: true },
    relationshipInterest: {
      hasInteraction: true,
      messagesSinceInteraction: 1,
      minutesSinceInteraction: 0.5,
      recency: 0.9,
      interestBoost: 28,
      unansweredBotStreak: 0,
      interestMultiplier: 1
    },
    selfPersona: "Bot 全局人格名称：小星\n兴趣关键词：小星、编程\n完整兴趣描述：喜欢定位技术问题。",
    interestSignals: {
      currentAndQuotedKeywords: ["小星", "编程"],
      recentContextKeywords: ["部署", "Node"],
      cadence: { judgeEveryMessages: 1, judgeEveryMinutes: 1 }
    },
    recentMessages: [
      { senderId: "100", text: "前面在聊 Node 部署" },
      { senderId: "200", text: "小星也许会对这个感兴趣" }
    ],
    fetch: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return jsonJudgeResponse({ shouldReply: true, interest: 80 });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.triggerReason, "persona_keyword");
  assert.equal(result.consumedMessageCount, 1);
  const input = JSON.parse(requestBody.messages[1].content);
  assert.deepEqual(input.personaKeywordMatch.keywords, ["小星", "编程"]);
  assert.deepEqual(input.combinedInterestSignals.recentContextKeywords, ["部署", "Node"]);
  assert.match(input.botInterestProfile, /喜欢定位技术问题/);
  assert.equal(input.relationshipInterest.interestBoost, 28);
  assert.equal(input.heuristicHints.possibleTopics.includes("AI / Codex / 编程排障"), true);
  assert.equal(input.ruleAssessment, undefined);
  assert.equal(input.recentMessages.length, 2);
});

test("only distinctive learned slang starts an immediate judge; punctuation and single characters wait for the cycle", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 20, judgeEveryMinutes: 5 });
  let calls = 0;
  const helpers = (knowledgeMatches) => ({
    openRouterApiKey: "configured-for-test",
    knowledgeMatches,
    fetch: async () => {
      calls += 1;
      return jsonJudgeResponse({ shouldReply: false, interest: 10 });
    }
  });
  for (const matches of [
    [{ title: "？", matchedTerm: "？" }],
    [{ title: "（）", matchedTerm: "（" }, { title: "～", matchedTerm: "～" }],
    [{ title: "6", matchedTerm: "6" }],
    [{ title: "给", matchedTerm: "给" }]
  ]) {
    const result = await shouldProactivelyReplyToQq({ ...event, text: "真的吗？" }, state, helpers(matches));
    assert.equal(result.reason, "waiting for proactive judge message interval");
  }
  assert.equal(calls, 0);

  const result = await shouldProactivelyReplyToQq({ ...event, text: "这就开香槟了？" }, state, helpers([
    { title: "？", matchedTerm: "？" },
    { title: "开香槟", matchedTerm: "开香槟" }
  ]));
  assert.equal(calls, 1);
  assert.equal(result.triggerReason, "knowledge_slang");
  assert.equal(result.knowledgeMatches.length, 2);
});

test("messages arriving during a judge stay in the next cycle", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 1, judgeEveryMinutes: 5 });
  let releaseJudge;
  const fetch = async () => {
    await new Promise((resolve) => { releaseJudge = resolve; });
    return jsonJudgeResponse();
  };
  const firstPromise = shouldProactivelyReplyToQq(event, state, {
    openRouterApiKey: "configured-for-test",
    fetch
  });
  await new Promise((resolve) => setImmediate(resolve));
  const during = await shouldProactivelyReplyToQq({ ...event, text: "第二条新消息" }, state, {
    openRouterApiKey: "configured-for-test",
    fetch
  });
  assert.equal(during.reason, "proactive judge already in flight");
  releaseJudge();
  const first = await firstPromise;
  assert.equal(first.ok, true);
  assert.equal(first.messageCountRemaining, 1);
  assert.equal(state.proactive.messageCountByGroupId[event.groupId], 1);
});

test("a delivered bot reply clears pre-reply messages before cadence is evaluated again", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 2, judgeEveryMinutes: 5 });
  state.proactive.messageCountByGroupId[event.groupId] = 2;
  state.proactive.lastJudgeAtByGroupId = { [event.groupId]: 1_000_000 };
  const reset = resetQqProactiveCycleAfterBotReply(state.proactive, event.groupId);
  assert.equal(reset.changed, true);
  assert.equal(reset.clearedMessageCount, 2);
  assert.equal(state.proactive.messageCountByGroupId[event.groupId], undefined);
  assert.equal(state.proactive.lastJudgeAtByGroupId[event.groupId], undefined);

  let fetchCount = 0;
  const afterReply = await shouldProactivelyReplyToQq(
    { ...event, text: "Bot 发言后的第一条消息" },
    state,
    {
      judgeEveryMessages: 2,
      openRouterApiKey: "configured-for-test",
      fetch: async () => {
        fetchCount += 1;
        return jsonJudgeResponse();
      }
    }
  );
  assert.equal(afterReply.reason, "waiting for proactive judge message interval");
  assert.equal(afterReply.messageCount, 1);
  assert.equal(fetchCount, 0);
});

test("a bot delivery supersedes an in-flight old judge without consuming newer messages", async () => {
  const state = proactiveState(1500, { judgeEveryMessages: 1, judgeEveryMinutes: 5 });
  let nowMs = 1_000_000;
  let releaseJudge;
  const fetch = async () => {
    await new Promise((resolve) => { releaseJudge = resolve; });
    return jsonJudgeResponse();
  };
  const oldJudgePromise = shouldProactivelyReplyToQq(
    { ...event, text: "Bot 发言前的旧消息" },
    state,
    { now: () => nowMs, openRouterApiKey: "configured-for-test", fetch }
  );
  await new Promise((resolve) => setImmediate(resolve));

  const reset = resetQqProactiveCycleAfterBotReply(state.proactive, event.groupId);
  assert.equal(reset.judgeInFlight, true);
  nowMs = 2_000_000;
  const afterReply = await shouldProactivelyReplyToQq(
    { ...event, text: "Bot 发言后的新消息" },
    state,
    { now: () => nowMs, openRouterApiKey: "configured-for-test", fetch }
  );
  assert.equal(afterReply.reason, "proactive judge already in flight");
  assert.equal(afterReply.messageCount, 1);

  releaseJudge();
  const oldJudge = await oldJudgePromise;
  assert.equal(oldJudge.ok, false);
  assert.equal(oldJudge.superseded, true);
  assert.equal(oldJudge.reason, "bot delivery reset proactive cycle");
  assert.equal(oldJudge.messageCountRemaining, 1);
  assert.equal(state.proactive.messageCountByGroupId[event.groupId], 1);
  assert.equal(state.proactive.lastJudgeAtByGroupId[event.groupId], 2_000_000);
});

test("ordinary interest judge loads labeled cross-session material only before a model call", async () => {
  let loads = 0;
  let requestBody = null;
  const crossSessionContext = {
    aboutSender: [{ session: "群 学习群(20002)", selector: "group:20002", time: "昨天 18:00", sender: "小赵(QQ 60006)", text: "下周答辩", matchedBy: ["sender"] }],
    relatedElsewhere: [],
    privacySkippedScopeCount: 1
  };
  const waiting = await shouldProactivelyReplyToQq(event, proactiveState(1500, { judgeEveryMessages: 3 }), {
    openRouterApiKey: "configured-for-test",
    loadCrossSessionContext: async () => {
      loads += 1;
      return crossSessionContext;
    },
    fetch: async () => assert.fail("must not call the provider before the cycle is due")
  });
  assert.equal(waiting.ok, false);
  assert.equal(loads, 0);

  const result = await shouldProactivelyReplyToQq(event, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    loadCrossSessionContext: async () => {
      loads += 1;
      return crossSessionContext;
    },
    fetch: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return jsonJudgeResponse();
    }
  });
  assert.equal(loads, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(result.crossSessionContext, { aboutSenderCount: 1, relatedElsewhereCount: 0 });
  assert.match(requestBody.messages[0].content, /【跨会话材料】/);
  assert.match(requestBody.messages[0].content, /不代表当前群正在讨论的内容/);
  const payload = JSON.parse(requestBody.messages[1].content);
  assert.deepEqual(payload.crossSessionContext, crossSessionContext);

  const failingLoader = await shouldProactivelyReplyToQq(event, proactiveState(), {
    openRouterApiKey: "configured-for-test",
    loadCrossSessionContext: async () => { throw new Error("index unavailable"); },
    fetch: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return jsonJudgeResponse();
    }
  });
  assert.equal(failingLoader.ok, true);
  assert.doesNotMatch(requestBody.messages[0].content, /【跨会话材料】/);
  assert.equal(JSON.parse(requestBody.messages[1].content).crossSessionContext, undefined);
});

test("private proactive judge receives the contact's labeled activity from other sessions", async () => {
  let requestBody = null;
  await judgeQqPrivateProactiveStart({
    apiKey: "test-key",
    baseUrl: "https://openrouter.test/api/v1",
    model: "test/interest-model",
    timeoutMs: 1500,
    privateInterest: { phase: "long", frequency: "low", idleHours: 30 },
    frequencyPrior: { probability: 0.12, roll: 0.09 },
    recentMessages: [],
    crossSessionContext: {
      aboutSender: [{ session: "群 学习群(20002)", selector: "group:20002", sender: "小赵(QQ 60006)", text: "下周答辩" }],
      relatedElsewhere: []
    },
    fetch: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ shouldStart: false, interest: 10, reason: "不急" }) }, finish_reason: "stop" }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.match(requestBody.messages[0].content, /它不是私聊里发生的事/);
  assert.doesNotMatch(requestBody.messages[0].content, /\nnull\n|^null|null$/);
  assert.equal(JSON.parse(requestBody.messages[1].content).crossSessionContext.aboutSender[0].selector, "group:20002");
});

test("the interest judge sees attached pictures and falls back to text when a model rejects images", async () => {
  const { createQqInterestVisionCapabilityCache } = await import("../src/qq-enhancer/interest-vision.js");
  const cache = createQqInterestVisionCapabilityCache();
  const images = [{ dataUrl: "data:image/jpeg;base64,AAAA", origin: "当前消息", sender: "小明", at: null }];
  let loads = 0;
  const bodies = [];
  const helpers = (fetch) => ({
    openRouterApiKey: "configured-for-test",
    interestVision: { mode: "auto", cache },
    loadJudgeImages: async () => { loads += 1; return images; },
    fetch
  });

  const seen = await shouldProactivelyReplyToQq(event, proactiveState(), helpers(async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return jsonJudgeResponse();
  }));
  assert.equal(seen.ok, true);
  assert.equal(seen.modelJudge.visionImageCount, 1);
  const multimodal = bodies[0].messages[1].content;
  assert.equal(multimodal[0].type, "text");
  assert.deepEqual(JSON.parse(multimodal[0].text).attachedImages, [{ index: 1, origin: "当前消息", sender: "小明", at: null }]);
  assert.deepEqual(multimodal[1], { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } });
  assert.match(bodies[0].messages[0].content, /【图片】/);

  // A text-only model: one rejected image request, then the same attempt as text.
  const model = "text-only-model";
  bodies.length = 0;
  const rejected = await shouldProactivelyReplyToQq(event, proactiveState(1500, { model }), helpers(async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (Array.isArray(body.messages[1].content)) {
      return new Response(JSON.stringify({ error: { message: "No endpoints found that support image input" } }), { status: 404 });
    }
    return jsonJudgeResponse();
  }));
  assert.equal(rejected.ok, true);
  assert.equal(bodies.length, 2);
  assert.equal(typeof bodies[1].messages[1].content, "string");
  assert.equal(rejected.modelJudge.visionFallback, true);
  assert.equal(rejected.modelJudge.visionImageCount, 0);
  assert.equal(rejected.modelJudge.formatRetryCount, 0);

  // Remembered: no picture preparation for that model any more.
  const loadsBefore = loads;
  await shouldProactivelyReplyToQq(event, proactiveState(1500, { model }), helpers(async () => jsonJudgeResponse()));
  assert.equal(loads, loadsBefore);

  const off = await shouldProactivelyReplyToQq(event, proactiveState(), {
    ...helpers(async () => jsonJudgeResponse()),
    interestVision: { mode: "off", cache }
  });
  assert.equal(off.ok, true);
  assert.equal(loads, loadsBefore);
});

test("a subscription interest judge runs through the agent runner with personality context", async () => {
  const calls = [];
  const state = proactiveState();
  state.proactive.judge.provider = "codex";
  state.proactive.judge.model = "default";
  const result = await shouldProactivelyReplyToQq(event, state, {
    fetch: async () => { throw new Error("HTTP must not be used for a subscription provider"); },
    interestAgent: {
      reasoningEffort: "low",
      timeoutMs: 60000,
      runner: async (task) => {
        calls.push(task);
        // The first answer omits interest, so the format retry runs once.
        return calls.length === 1
          ? { ok: true, content: "{\"shouldReply\":true,\"reason\":\"x\"}" }
          : { ok: true, content: "{\"shouldReply\":true,\"interest\":0.82,\"reason\":\"编程话题\"}" };
      }
    },
    botPersonality: { traits: ["外向健谈，乐意接话"], likes: [], dislikes: [], relationship: { affinityLevel: "友好", affinity: 20, familiarity: "认识" } }
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].engine, "codex");
  assert.equal(calls[0].model, null, "\"default\" lets the CLI choose its default model");
  assert.equal(calls[0].reasoningEffort, "low");
  assert.equal(calls[0].timeoutMs, 60000);
  assert.match(calls[0].systemPrompt, /性格与关系/);
  assert.match(calls[0].userText, /botPersonality/);
  assert.match(calls[1].systemPrompt, /唯一一次格式重试/);
  assert.equal(result.modelJudge.transport, "agent");
  assert.equal(result.modelJudge.interest, 82, "a 0-1 answer is read on the 0-100 scale");
});

test("subscription structured tasks sanitize the Schema and report a missing runner", async () => {
  const missing = await judgeQqColdGroupTopicStart({ provider: "claude", recentMessages: [] });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /Claude 订阅/);
  let schema = null;
  const result = await judgeQqPrivateProactiveStart({
    provider: "claude",
    model: "haiku",
    recentMessages: [],
    agent: {
      runner: async (task) => {
        schema = task.outputSchema;
        return { ok: true, content: JSON.stringify({ shouldStart: false, interest: 10, reason: "太晚了" }) };
      }
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.transport, "agent");
  assert.equal(schema.properties.reason.maxLength, undefined, "length keywords are removed for strict agent Schemas");
  assert.equal(schema.additionalProperties, false);
  const failed = await runQqInterestModelStructuredTask({
    provider: "codex",
    agent: { runner: async () => ({ ok: false, reason: "app server did not become ready" }) }
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /app server did not become ready/);
});
