import assert from "node:assert/strict";
import test from "node:test";
import { analyzeQqConversationIntent } from "../src/qq-message-content.js";
import {
  analyzeQqBotChatStyle,
  analyzeQqHumanChatStyle,
  applyQqHumanReplyGuard,
  buildQqHumanBehaviorPlan,
  formatQqHumanBehaviorContext,
  getQqAdaptiveStickerChance,
  getQqAdaptiveBubbleDelayMs,
  isQqStickerStyleMessage,
  isQqSilentReply
} from "../src/qq-human-behavior.js";
import { buildQqSendPlan } from "../src/qq-enhancer/index.js";

test("learns short group rhythm from humans while excluding assistant messages", () => {
  const entries = [
    { senderId: "1", text: "好", at: "2026-07-13T10:00:00.000Z" },
    { senderId: "2", text: "什么游戏", at: "2026-07-13T10:00:10.000Z" },
    { senderId: "2", text: "我也想玩", at: "2026-07-13T10:00:18.000Z" },
    { senderId: "3", text: "[图片]", at: "2026-07-13T10:00:30.000Z" },
    { senderId: "assistant", isAssistant: true, text: "这是一个非常完整而详细的机器人回答。", at: "2026-07-13T10:00:40.000Z" }
  ];
  const style = analyzeQqHumanChatStyle(entries);
  assert.equal(style.sampleSize, 4);
  assert.equal(style.textSampleSize, 3);
  assert.ok(style.medianTextChars <= 5);
  assert.ok(style.mediaMessageRatio > 0);
  assert.ok(style.sameSpeakerContinuationRatio > 0);
  assert.ok(style.multiMessageRunRatio > 0);
  assert.ok(Array.isArray(style.emojiPalette));
});

test("recognizes QQ animated, marketplace and face stickers without counting their URLs as text", () => {
  const entries = [
    { senderId: "1", text: "[CQ:image,summary=[动画表情],file=a.jpg,sub_type=1,url=https://example.test/very-long-url]" },
    { senderId: "2", text: "[CQ:image,summary=[嘻嘻],file=b.gif,emoji_id=abc,emoji_package_id=123]" },
    { senderId: "3", text: "[CQ:face,id=477,raw={\"faceType\":3}]" },
    { senderId: "4", text: "普通图片[CQ:image,file=c.png,sub_type=0,url=https://example.test/image]" },
    { senderId: "5", text: "一句正常文字" },
    { senderId: "6", text: ",file=legacy.jpg,sub_type=1,url=https://example.test/legacy" }
  ];
  const style = analyzeQqHumanChatStyle(entries);
  assert.equal(style.sampleSize, 6);
  assert.equal(style.stickerMessageRatio, 0.667);
  assert.equal(style.imageMessageRatio, 0.167);
  assert.equal(style.textSampleSize, 2);
  assert.ok(style.p90TextChars < 20);
  assert.equal(isQqStickerStyleMessage(entries[0]), true);
});

test("tracks bot sticker frequency separately from anonymous human frequency", () => {
  const bot = analyzeQqBotChatStyle([
    { senderId: "1", text: "真人" },
    { senderId: "assistant", isAssistant: true, text: "收到", stickerCount: 1 },
    { senderId: "assistant", isAssistant: true, text: "普通回复", stickerCount: 0 }
  ]);
  assert.equal(bot.sampleSize, 2);
  assert.equal(bot.stickerMessages, 1);
  assert.equal(bot.stickerMessageRatio, 0.5);
  assert.equal(bot.textSampleSize, 2);
  assert.equal(bot.averageTextChars, 3);
});

test("measures bot language habits for periodic human-versus-bot review", () => {
  const bot = analyzeQqBotChatStyle([
    { senderId: "assistant", isAssistant: true, text: "好的，下面是一段很完整的回答。", bubbleCount: 2 },
    { senderId: "assistant", isAssistant: true, text: "如果需要我可以继续帮你。" },
    { senderId: "1", text: "真人消息不计入" }
  ]);
  assert.equal(bot.sampleSize, 2);
  assert.equal(bot.multiBubbleRatio, 0.5);
  assert.equal(bot.genericOpeningRatio, 0.5);
  assert.equal(bot.serviceEndingRatio, 0.5);
  assert.equal(bot.terminalPeriodRatio, 1);
});

test("plans reactions, short answers and tasks with different behavior budgets", () => {
  const style = analyzeQqHumanChatStyle([
    { senderId: "1", text: "好" },
    { senderId: "2", text: "有点困" },
    { senderId: "3", text: "啥意思" }
  ]);
  const imagePlan = buildQqHumanBehaviorPlan({ groupId: "g", senderId: "u", text: "[图片]" }, { hasImages: true }, style, { text: "[图片]" });
  const answerPlan = buildQqHumanBehaviorPlan({ groupId: "g", senderId: "u", text: "这是啥" }, { isQuestion: true }, style, { text: "这是啥" });
  const taskPlan = buildQqHumanBehaviorPlan({ groupId: "g", senderId: "u", text: "帮我查一下" }, { asksAction: true }, style, { text: "帮我查一下" });
  assert.equal(imagePlan.mode, "visual_reaction");
  assert.equal(answerPlan.mode, "casual_answer");
  assert.equal(taskPlan.mode, "task");
  assert.ok(imagePlan.maxChars < answerPlan.maxChars);
  assert.equal(taskPlan.maxChars, null);
  assert.equal(taskPlan.maxSentences, null);
  assert.equal(taskPlan.openEnded, true);
  assert.equal(taskPlan.completionDriven, true);
});

test("plans quoted content without falling back to an online-status ping", () => {
  const style = analyzeQqHumanChatStyle([
    { senderId: "1", text: "咋那么像 iPad 的那个功能", at: "2026-08-29T11:00:00.000Z" }
  ]);
  const plan = buildQqHumanBehaviorPlan({
    groupId: "g",
    senderId: "u",
    text: "",
    replyContext: { text: "咋那么像 iPad 的那个功能" }
  }, {
    replyOnly: true,
    isQuestion: false,
    hasReply: true
  }, style, { text: "" });
  assert.equal(plan.mode, "quoted_continuation");
  assert.match(plan.goal, /把被引用消息当作当前话头自然接上/);
  assert.doesNotMatch(plan.goal, /怎么了|在场/);
});

test("cold-group interest keeps normal reply freedom for model-led research and topic opening", () => {
  const style = analyzeQqHumanChatStyle([{ senderId: "1", text: "这个挺好玩" }]);
  const plan = buildQqHumanBehaviorPlan({
    groupId: "g",
    senderId: "0",
    text: "",
    qqColdProactive: true
  }, {}, style, { text: "" });
  assert.equal(plan.mode, "cold_proactive");
  assert.equal(plan.compact, false);
  assert.equal(plan.openEnded, true);
  assert.equal(plan.maxSentences, 3);
  assert.match(plan.goal, /自由检索、探索/);
});

test("treats playful social requests as compact chat instead of a formal task report", () => {
  const style = analyzeQqHumanChatStyle([{ senderId: "1", text: "行", at: "2026-07-13T10:00:00.000Z" }]);
  const plan = buildQqHumanBehaviorPlan({ groupId: "g", senderId: "u", text: "给我点十个赞" }, { asksAction: true }, style, { text: "给我点十个赞" });
  assert.equal(plan.mode, "social_request");
  assert.equal(plan.compact, true);
  assert.ok(plan.maxChars < 50);
});

test("learned burst rate raises multi-bubble frequency without making every turn multi-bubble", () => {
  const style = {
    privateChat: false,
    casualMax: 18,
    answerMax: 64,
    multiMessageRunRatio: 0.38,
    runP90: 2,
    emojiMessageRatio: 0.06,
    emojiPalette: ["🤔"]
  };
  let multi = 0;
  for (let index = 0; index < 500; index += 1) {
    const plan = buildQqHumanBehaviorPlan({
      groupId: "g",
      senderId: "u",
      text: "这个有点意思",
      raw: { message_id: String(index) }
    }, {}, style, { text: "这个有点意思" });
    if (plan.preferMultiBubble) multi += 1;
  }
  assert.ok(multi > 180 && multi < 280, `unexpected multi-bubble count: ${multi}`);
});

test("boosts casual bot sticker planning above the learned human rate while keeping it bounded", () => {
  const style = { stickerMessageRatio: 0.12, privateChat: false };
  const target = getQqAdaptiveStickerChance(style);
  assert.ok(target > style.stickerMessageRatio);
  assert.ok(target <= 0.34);
  let preferred = 0;
  for (let index = 0; index < 1000; index += 1) {
    const plan = buildQqHumanBehaviorPlan({
      groupId: "g",
      senderId: "u",
      text: "这也太好笑了",
      raw: { message_id: String(index) }
    }, {}, style, { text: "这也太好笑了" });
    if (plan.preferSticker) preferred += 1;
  }
  assert.ok(preferred > 140 && preferred < 260, `unexpected sticker preference count: ${preferred}`);
});

test("keeps over-budget casual replies whole and preserves invisible memory markers", () => {
  const reply = "收到，确实有点离谱。这个展开说其实还有不少背景。\n[[qq_memory:{\"recentTopic\":\"群聊节奏\"}]]";
  const guarded = applyQqHumanReplyGuard(reply, {
    mode: "casual",
    compact: true,
    maxChars: 12,
    preferMultiBubble: false
  });
  assert.match(guarded, /^确实有点离谱。这个展开说其实还有不少背景。\n/);
  assert.match(guarded, /\[\[qq_memory:/);
});

test("keeps every sentence while preserving a structured reply target", () => {
  const guarded = applyQqHumanReplyGuard("正文还在。后面的解释也要保留。\n[[qq_reply:quote:2134857442]]", {
    mode: "casual",
    compact: true,
    maxChars: 8,
    preferMultiBubble: false
  });
  assert.match(guarded, /^正文还在。后面的解释也要保留/);
  assert.match(guarded, /\[\[qq_reply:quote:2134857442\]\]$/);
});

test("never drops a multi-line answer that exceeds the casual length hint", () => {
  const reply = "对，刚才只说了两个集合。一般是交替下去。\n\n三个集合时：\n|A∪B∪C|＝|A|＋|B|＋|C|－|A∩B|－|A∩C|－|B∩C|＋|A∩B∩C|";
  for (const preferMultiBubble of [false, true]) {
    const guarded = applyQqHumanReplyGuard(reply, {
      mode: "casual",
      compact: true,
      maxChars: 28,
      maxSentences: 1,
      maxBubbles: 3,
      preferMultiBubble
    });
    assert.equal(guarded, reply);
  }
});

test("bubble splitting keeps repeated punctuation", () => {
  const guarded = applyQqHumanReplyGuard("哈哈？？后劲好大", {
    mode: "casual",
    compact: true,
    maxChars: 16,
    preferMultiBubble: true
  });
  assert.equal(guarded, "哈哈？？\n|||\n后劲好大");
});

test("turns two natural beats into two bubbles when the round prefers it", () => {
  const guarded = applyQqHumanReplyGuard("这个确实挺好笑，后劲还挺大。", {
    mode: "casual",
    compact: true,
    maxChars: 16,
    preferMultiBubble: true
  });
  assert.match(guarded, /\n\|\|\|\n/);
  assert.equal(buildQqSendPlan({}, guarded).bubbles.length, 2);
});

test("formats anonymous evidence and recognizes proactive silence", () => {
  const context = formatQqHumanBehaviorContext({
    textSampleSize: 80,
    medianTextChars: 6,
    p90TextChars: 12,
    shortMessageRatio: 0.82
  }, {
    mode: "casual",
    goal: "自然接话",
    maxChars: 18,
    maxSentences: 1,
    preferMultiBubble: true,
    preferSticker: true
  }, { proactive: true, stickerSuggestions: "手边可直接发的表情包：\n  #abcdef 狗头：狗头" });
  assert.match(context, /匿名统计/);
  assert.match(context, /实质任务.*闲聊长度与句数建议自动失效/);
  assert.match(context, /有兴致就展开.*顺着语气分开发/);
  assert.doesNotMatch(context, /字以内|最多 \d+ 条|别补第二句/);
  assert.match(context, /表情包规划/);
  assert.match(context, /#编号 填进 sticker 字段/);
  assert.match(context, /#abcdef 狗头/);
  assert.doesNotMatch(context, /\[\[qq_sticker/);
  assert.match(context, /兴趣模型已经批准的执行轮/);
  assert.match(context, /互动重复无价值.*已经厌烦/);
  assert.match(context, /status 设为 silent/);
  assert.equal(isQqSilentReply("[[qq_silent]]\n[[qq_memory:{\"recentTopic\":\"闲聊\"}]]"), true);
});

test("group typing habits reach the plan and only shared forms are named", () => {
  const lines = [
    ["1", "笑死我了（bushi）"], ["2", "这也太离谱了吧（bushi）"], ["3", "刚醒QAQ"], ["1", "晚安QAQ"],
    ["2", "草 这是什么"], ["3", "草 绝了"], ["1", "离谱 上周才涨过"], ["2", "好困 昨晚三点才睡"],
    ["3", "我先溜了（我妈喊我）"], ["1", "明天见"], ["2", "确实 有道理"], ["3", "嗯 那个新番太上头了"]
  ];
  const entries = lines.map(([senderId, text], index) => ({ senderId, text, at: new Date(Date.UTC(2026, 10, 1, 10, index)).toISOString() }));
  const style = analyzeQqHumanChatStyle(entries);
  assert.ok(style.symbolHabits.bracketAsideRatio > 0.2);
  assert.deepEqual(style.symbolHabits.bracketAsides.map((item) => item.form), ["（bushi）"], "a one-person aside is never named");
  assert.deepEqual(style.symbolHabits.kaomoji.map((item) => item.form), ["QAQ"]);
  const plan = buildQqHumanBehaviorPlan({ text: "哈哈", groupId: "1" }, {}, style, { text: "哈哈" });
  assert.ok(plan.typingHabits.some((line) => /空格代替逗号/.test(line)));
  assert.ok(plan.typingHabits.some((line) => /（bushi）/.test(line)));
  const context = formatQqHumanBehaviorContext(style, plan);
  assert.match(context, /这里的打字习惯（群友整体统计，不是某一个人）/);
  assert.match(context, /括号补充或颜文字/);
});

test("persona speech sliders scale chat length and expression odds but not tasks", () => {
  const style = { casualMax: 24, answerMax: 80, multiMessageRunRatio: 0.4, emojiMessageRatio: 0.1 };
  const event = { text: "哈哈哈", groupId: "1", raw: { message_id: 1 } };
  const neutral = buildQqHumanBehaviorPlan(event, {}, style, { text: "哈哈哈" });
  const terse = buildQqHumanBehaviorPlan(event, {}, style, { text: "哈哈哈", expression: { lengthScale: 0.5, emojiScale: 0, stickerScale: 0, bubbleScale: 2 } });
  assert.equal(terse.maxChars, Math.round(neutral.maxChars * 0.5));
  assert.equal(terse.emojiChance, 0);
  assert.equal(terse.stickerChance, 0);
  assert.ok(terse.multiBubbleChance > neutral.multiBubbleChance);
  const task = buildQqHumanBehaviorPlan({ ...event, text: "帮我写个脚本" }, { asksAction: true }, style, { text: "帮我写个脚本", expression: { lengthScale: 0.5 } });
  assert.equal(task.maxChars, null, "task turns keep no length cap");
});

test("space-separated chat splits into a reaction bubble and a follow-up", () => {
  const guarded = applyQqHumanReplyGuard("困了 但还想赖一会儿 再聊下去要赶上早饭了（", {
    mode: "casual",
    compact: true,
    maxChars: 24,
    preferMultiBubble: true,
    maxBubbles: 2
  });
  assert.equal(guarded, "困了\n|||\n但还想赖一会儿 再聊下去要赶上早饭了（");
  const english = applyQqHumanReplyGuard("ok sure thing", { mode: "casual", compact: true, maxChars: 24, preferMultiBubble: true, maxBubbles: 2 });
  assert.equal(english, "ok sure thing");
});

test("compresses learned human follow-up gaps into a bounded bubble delay", () => {
  assert.equal(getQqAdaptiveBubbleDelayMs({ sameSpeakerGapMedianSeconds: 8.6 }, { configuredMs: 650 }), 1290);
  assert.equal(getQqAdaptiveBubbleDelayMs({ sameSpeakerGapMedianSeconds: 30 }, { configuredMs: 650 }), 1800);
  assert.equal(getQqAdaptiveBubbleDelayMs({}, { configuredMs: 700 }), 700);
});

test("bracketed actions, punctuation-only messages and bursts are learned as group habits", () => {
  const lines = [
    ["1", "麦麦（亲亲）"], ["2", "好困（倒地）"], ["3", "？"], ["1", "？？？"], ["2", "！！！！！"],
    ["3", "真的吗！！"], ["1", "确实"], ["2", "确实"], ["3", "今天吃什么"], ["1", "随便吧"],
    ["2", "哈哈哈哈"], ["3", "我先走了（关门）"], ["1", "晚上见"]
  ];
  const entries = lines.map(([senderId, text], index) => ({ senderId, text, at: new Date(Date.UTC(2026, 10, 1, 10, index)).toISOString() }));
  const style = analyzeQqHumanChatStyle(entries);
  const habits = style.symbolHabits;
  assert.equal(habits.bracketActionPeople, 3);
  assert.ok(habits.bracketActionRatio > 0.2);
  assert.deepEqual(habits.bracketActions, [], "each action was written once, so none is named");
  assert.equal(habits.punctuationOnlyPeople, 3);
  assert.deepEqual(habits.punctuationOnly.map((item) => item.form), [], "no punctuation form was shared by two people twice");
  assert.ok(habits.punctuationBurstRatio > 0);
  assert.deepEqual(habits.shortReactions.map((item) => item.form), ["确实"], "a short reaction two people send is a shared reaction");
  const plan = buildQqHumanBehaviorPlan({ text: "哈哈", groupId: "1" }, {}, style, { text: "哈哈" });
  assert.ok(plan.typingHabits.some((line) => /括号里写一个很短的动作或情景.*3 人这样写过/.test(line)), plan.typingHabits.join("\n"));
  assert.ok(plan.typingHabits.some((line) => /单独发一条只有标点的消息/.test(line)));
  assert.ok(!plan.typingHabits.some((line) => /常加括号补充语/.test(line)), "actions are not reported as remarks");
});

test("a private chat follows the contact's own bracketed actions", () => {
  const lines = ["（蹭蹭）在吗", "今天好累（瘫）", "（蹭蹭）晚安", "嗯嗯", "好耶", "明天见", "吃了吗", "睡了", "早", "哈哈", "好", "行"];
  const entries = lines.map((text, index) => ({ senderId: "42", text, at: new Date(Date.UTC(2026, 10, 1, 10, index)).toISOString() }));
  const style = analyzeQqHumanChatStyle(entries, { privateChat: true });
  assert.equal(style.symbolHabits.minPeople, 1);
  assert.deepEqual(style.symbolHabits.bracketActions.map((item) => item.form), ["（蹭蹭）"]);
  const group = analyzeQqHumanChatStyle(entries);
  assert.deepEqual(group.symbolHabits.bracketActions, [], "in a group one person's action is never named");
});

test("read a bare question mark in context and keep media, vents and requests distinct", () => {
  for (const [event, mode] of [
    [{ text: "？" }, "context_answer"],
    [{ text: "写作业写到现在 好累" }, "social_emotion"],
    [{ text: "帮我写作业里的证明，给出完整过程" }, "task"],
    [{ text: "", images: [{}] }, "visual_reaction"],
    [{ text: "" }, "ping"]
  ]) {
    const plan = buildQqHumanBehaviorPlan(event, analyzeQqConversationIntent(event));
    assert.equal(plan.mode, mode, event.text);
    if (mode === "context_answer") assert.match(plan.goal, /质疑你.*改正/);
    if (mode === "task") assert.equal(plan.maxChars, null);
  }
  const text = formatQqHumanBehaviorContext({}, { preferMultiBubble: true, maxChars: 20 });
  assert.match(text, /一句就够时别拆/);
  assert.doesNotMatch(text, /补一句后劲|先给具体反应/);
});

test("short task follow-ups and structured content never get split like casual chat", () => {
  const event = { text: "过程呢？" };
  const plan = buildQqHumanBehaviorPlan(event, analyzeQqConversationIntent(event));
  assert.equal(plan.completionDriven, true);
  for (const text of ["要是下雨，就明天再去", "看 https://example.test/?id=1,2", "打印 `f(a,b)`", "还差 1,200 个", "书名\n第一章"]) {
    assert.equal(applyQqHumanReplyGuard(text, { compact: true, preferMultiBubble: true }), text);
  }
});
