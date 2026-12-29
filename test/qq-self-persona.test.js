import assert from "node:assert/strict";
import test from "node:test";
import {
  applyGeneratedQqSelfPersona,
  applyQqSelfPersonaScopeSummary,
  buildQqSelfPersonaGenerationPrompt,
  buildQqSelfPersonaScopeSummaryPrompt,
  configureQqWakeWords,
  createEmptyQqSelfPersona,
  formatQqSelfPersonaContext,
  formatQqSelfPersonaScopeTopicContext,
  getDueQqSelfPersonaScopes,
  matchQqSelfPersonaInterestKeywords,
  normalizeQqSelfPersona,
  parseQqSelfPersonaJson,
  qqSelfPersonaGlobalOutputSchema,
  qqSelfPersonaScopeOutputSchema,
  recordQqSelfPersonaActivity,
  shouldRegenerateQqSelfPersona,
  summarizeQqSelfPersona,
  updateQqSelfPersonaAccount
} from "../src/qq-self-persona.js";

test("scope summaries keep QQ identity only in long-term knowledge extraction", () => {
  const prompt = buildQqSelfPersonaScopeSummaryPrompt("20001", [{
    senderId: "10001",
    senderName: "爱丽丝",
    text: "今晚挖土，就是继续写代码"
  }], {
    botName: "小星",
    groupName: "施工群",
    existingKnowledge: "[黑话] 挖土：开始写代码",
    previousSummary: "这个群长期讨论协作项目与发布安排。",
    previousTopics: ["协作项目", "发布安排"],
    currentDate: "2026-07-21"
  });
  assert.match(prompt, /speakerQq/);
  assert.match(prompt, /10001/);
  assert.match(prompt, /施工群/);
  assert.match(prompt, /existingKnowledge/);
  assert.match(prompt, /不要匿名化/);
  assert.match(prompt, /group-member/);
  assert.match(prompt, /实际的主要话题/);
  assert.match(prompt, /不得预设任何固定领域/);
  assert.match(prompt, /2026-07-21/);
  assert.match(prompt, /会话待核查/);
  assert.match(prompt, /稳定标题/);
  assert.match(prompt, /previousScope 是上轮范围摘要与主要话题/);
  assert.match(prompt, /语境含义统一使用现有黑话 knowledge/);
  assert.match(prompt, /通用解释、当前范围的具体含义和必要边界/);
  assert.match(prompt, /personMemorable/);
  assert.match(prompt, /officialRobotMarker=true/);
  assert.match(prompt, /个人 QQ 号运行的机器人/);
  assert.match(prompt, /低风险公开娱乐\/查询指令/);
  assert.match(prompt, /独立且稳定的 Bot 角色/);
  assert.match(prompt, /不能把任何群友的口吻、标点、口癖或身份移植/);
  assert.match(prompt, /不要写固定句尾、emoji、括号动作/);
  const payload = JSON.parse(prompt.split("\n").at(-1));
  assert.equal(payload.previousScope.summary, "这个群长期讨论协作项目与发布安排。");
  assert.deepEqual(payload.previousScope.topics, ["协作项目", "发布安排"]);
  assert.equal(payload.statisticalLanguageProfile.sampleSize, 1);
  assert.equal(payload.messages[0].officialRobotMarker, null);
  assert.ok(qqSelfPersonaScopeOutputSchema.properties.socialMemory.required.includes("robotProfiles"));
  assert.deepEqual(
    qqSelfPersonaScopeOutputSchema.properties.socialMemory.properties.robotProfiles.items
      .properties.commands.items.required,
    ["command", "effect", "requiresMention"]
  );

  const privatePrompt = buildQqSelfPersonaScopeSummaryPrompt("private:10001", [], {});
  assert.match(privatePrompt, /个人黑话用 member/);
  assert.doesNotMatch(privatePrompt, /群通用解释用 group/);
});

test("scope summary prompt compresses adjacent repeated chat messages", () => {
  const prompt = buildQqSelfPersonaScopeSummaryPrompt("20001", [
    { messageId: "1", senderId: "10001", senderName: "甲", text: "今晚挖土" },
    { messageId: "2", senderId: "10002", senderName: "乙", text: "今晚挖土" },
    { messageId: "3", senderId: "10003", senderName: "丙", text: "今晚挖土" }
  ], { botName: "小星", groupName: "施工群" });
  const payload = JSON.parse(prompt.split("\n").at(-1));
  assert.equal(payload.messages.length, 1);
  assert.equal(payload.messages[0].speakerQq, "10003");
  assert.equal(payload.messages[0].text, "今晚挖土（连续重复 3 条）");
});

test("QQ nickname is a fixed interest keyword across generated persona updates", () => {
  let store = updateQqSelfPersonaAccount(createEmptyQqSelfPersona(), {
    userId: "123456",
    nickname: "小星"
  }).store;
  store = applyGeneratedQqSelfPersona(store, {
    name: "模型乱改的名字",
    selfDescription: "喜欢研究技术，也喜欢看有意思的图。",
    interestKeywords: ["编程", "表情包"],
    interestParagraph: "遇到新工具、难解故障和有创意的图片时会很想参与。",
    interests: [{ topic: "编程排障", weight: 90, description: "喜欢找到具体原因" }]
  });
  assert.equal(store.persona.name, "小星");
  assert.equal(store.persona.interestKeywords[0], "小星");
  assert.equal(matchQqSelfPersonaInterestKeywords(store, "小星来看看这个编程 bug").matched, true);
  assert.equal(matchQqSelfPersonaInterestKeywords(store, "小星来看看这个编程 bug").nameMatched, true);
  assert.deepEqual(matchQqSelfPersonaInterestKeywords(store, "这个编程 bug").keywords, ["编程"]);
  assert.match(formatQqSelfPersonaContext(store), /完整兴趣描述/);
  assert.match(formatQqSelfPersonaContext(store), /全局稳定角色内核/);
  assert.match(formatQqSelfPersonaContext(store), /角色扮演原则/);
  assert.match(formatQqSelfPersonaContext(store), /别人眼里的你：喜欢研究技术/);
});

test("renaming replaces the fixed trigger without dropping a learned keyword or reviving old names", () => {
  const rename = (store, nickname) => updateQqSelfPersonaAccount(store, { userId: "12345", nickname }).store;
  const topics = Array.from({ length: 31 }, (_, i) => "话题" + i);
  const first = applyGeneratedQqSelfPersona(rename(null, "旧名"), { interestKeywords: topics });
  const renamed = rename(first, "新名");
  assert.deepEqual(renamed.persona.interestKeywords, ["新名", ...topics]);
  assert.equal(matchQqSelfPersonaInterestKeywords(renamed, "旧名在吗").matched, false);
  assert.equal(matchQqSelfPersonaInterestKeywords(renamed, "新名在吗").nameMatched, true);
  const restored = normalizeQqSelfPersona(JSON.parse(JSON.stringify(renamed)));
  assert.equal(rename(restored, "").account.nickname, "新名");
  const refreshed = applyGeneratedQqSelfPersona(rename(restored, "第三个名字"), {
    name: "旧名", interestKeywords: ["旧名", "新名", "新名字生成器", "绘画"]
  });
  assert.deepEqual(refreshed.persona.interestKeywords, ["第三个名字", "新名字生成器", "绘画"]);
  const back = rename(refreshed, "旧名");
  assert.deepEqual(back.persona.interestKeywords, ["旧名", "新名字生成器", "绘画"]);
  assert.equal(matchQqSelfPersonaInterestKeywords(back, "第三个名字").matched, false);
});

test("wake word edits survive learning and reload, and match the dashboard and interest prompt", () => {
  let store = updateQqSelfPersonaAccount(null, { nickname: "Nova" }).store;
  store.wakeWords = configureQqWakeWords({ followNickname: false, custom: [" 小星 ", "小星"], ignored: ["Music"] });
  store = applyGeneratedQqSelfPersona(store, {
    selfDescription: "喜欢甜点", interestKeywords: ["NOVA", "甜点", "music"]
  });
  store = normalizeQqSelfPersona(JSON.parse(JSON.stringify(store)));
  assert.deepEqual(summarizeQqSelfPersona(store).persona.interestKeywords, ["小星", "甜点"]);
  assert.equal(matchQqSelfPersonaInterestKeywords(store, "nova MUSIC").matched, false);
  assert.deepEqual(matchQqSelfPersonaInterestKeywords(store, "小星说甜点"), {
    matched: true, nameMatched: false, keywords: ["小星", "甜点"]
  });
  assert.match(formatQqSelfPersonaContext(store, { interestOnly: true }), /^兴趣关键词：小星、甜点$/m);
  store.wakeWords = configureQqWakeWords({ followNickname: true, custom: [], ignored: [] });
  assert.deepEqual(summarizeQqSelfPersona(store).persona.interestKeywords, ["Nova", "甜点", "music"]);
  assert.equal(matchQqSelfPersonaInterestKeywords(store, "小星").matched, false);
  assert.equal(matchQqSelfPersonaInterestKeywords(store, "nova").nameMatched, true);
});

test("wake words reject malformed, conflicting and oversized lists", () => {
  const defaults = { followNickname: true, custom: [], ignored: [] };
  assert.deepEqual(normalizeQqSelfPersona({}).wakeWords, defaults);
  for (const fields of [{ followNickname: "false" }, { custom: "a" }, { ignored: [null] },
    { custom: ["a\nb"] }, { ignored: Array(33).fill("a") }, { custom: ["x".repeat(65)] },
    { custom: ["Bot"], ignored: ["bot"] }]) {
    assert.throws(() => configureQqWakeWords({ ...defaults, ...fields }), TypeError);
  }
});

test("scope topic context gives the main model evolving summary-derived knowledge topics", () => {
  const startedAt = Date.UTC(2026, 6, 15, 8, 0);
  let store = recordQqSelfPersonaActivity(createEmptyQqSelfPersona(), "20001", {
    humanMessages: 80,
    at: startedAt
  });
  store = applyQqSelfPersonaScopeSummary(store, "20001", {
    summary: "这个群长期交流协作项目的进展和实际经验。",
    topics: ["协作项目", "实际经验"]
  }, { at: startedAt });
  const context = formatQqSelfPersonaScopeTopicContext(store, "20001");
  assert.match(context, /当前范围的长期摘要/);
  assert.match(context, /协作项目、实际经验/);
  assert.match(context, /话题已变化就调整归类/);
  assert.match(context, /不要预设任何领域/);
  assert.match(context, /不是 Bot 的台词库/);
  assert.equal(formatQqSelfPersonaScopeTopicContext(store, "99999"), "");
});

test("scope summaries persist social style while punctuation meaning references slang knowledge", () => {
  const startedAt = Date.UTC(2026, 6, 15, 8, 0);
  let store = recordQqSelfPersonaActivity(createEmptyQqSelfPersona(), "20001", {
    humanMessages: 80,
    at: startedAt
  });
  store = applyQqSelfPersonaScopeSummary(store, "20001", {
    summary: "这个群聊天节奏快，常用短反应接梗。",
    socialMemory: {
      scopeSummary: "整体轻松直接，熟人间会快速接梗",
      scopeDetail: "讨论通常由多人短句推进，正式问题才切换到完整说明。",
      atmosphere: ["轻松", "直接"],
      interactionHabits: ["多人连续补充"],
      notablePeople: []
    },
    languageStyle: {
      summary: "短反应和省略式收尾较常见",
      phrasePatterns: ["先反应再补充"],
      sentencePatterns: ["短句自然停住"],
      punctuationUsageRules: [{
        symbol: "？？",
        knowledgeTitle: "？？",
        confidence: 0.84,
        evidence: "多次出现在接梗后的短反应中",
        usageBoundary: "认真求解时仍按问题理解"
      }],
      memberPatterns: []
    }
  }, { at: startedAt });

  const context = formatQqSelfPersonaScopeTopicContext(store, "20001");
  assert.match(context, /整体轻松直接/);
  assert.match(context, /经模型审定/);
  assert.match(context, /黑话“？？”/);
  assert.match(context, /置信度 84%/);
  assert.match(context, /认真求解时仍按问题理解/);
});

test("scope summary person labels are restricted to QQ ids present in reviewed history", () => {
  let store = recordQqSelfPersonaActivity(createEmptyQqSelfPersona(), "20001", { humanMessages: 80 });
  store = applyQqSelfPersonaScopeSummary(store, "20001", {
    socialMemory: {
      notablePeople: [
        { userId: "10001", userName: "已见", summary: "有充分证据", detail: "有充分证据的详细印象" },
        { userId: "99999", userName: "未见", summary: "模型幻觉", detail: "不应进入记忆" }
      ],
      robotProfiles: [
        { userId: "10001", userName: "已见Bot", isRobot: true, confidence: 0.9, evidence: "固定响应命令", commands: [] },
        { userId: "99999", userName: "未见Bot", isRobot: true, confidence: 1, evidence: "模型幻觉", commands: [] }
      ]
    },
    languageStyle: {
      memberPatterns: [
        { userId: "10001", summary: "短句", phrasePatterns: [], punctuationUsageRules: [] },
        { userId: "99999", summary: "不存在", phrasePatterns: [], punctuationUsageRules: [] }
      ]
    }
  }, { allowedUserIds: ["10001"] });

  assert.deepEqual(store.scopes["20001"].socialMemory.notablePeople.map((item) => item.userId), ["10001"]);
  assert.deepEqual(store.scopes["20001"].socialMemory.robotProfiles.map((item) => item.userId), ["10001"]);
  assert.deepEqual(store.scopes["20001"].languageStyle.memberPatterns.map((item) => item.userId), ["10001"]);
});

test("scope summaries are due by bounded message/reply thresholds and feed global generation", () => {
  const startedAt = Date.UTC(2026, 6, 15, 8, 0);
  let store = createEmptyQqSelfPersona();
  store = recordQqSelfPersonaActivity(store, "10001", { humanMessages: 96, botReplies: 24, at: startedAt });
  store = recordQqSelfPersonaActivity(store, "private:20001", { humanMessages: 64, botReplies: 0, at: startedAt });
  const due = getDueQqSelfPersonaScopes(store, {
    minInitialMessages: 64,
    messagesPerSummary: 96,
    botRepliesPerSummary: 24,
    now: startedAt,
    limit: 4
  });
  assert.equal(due.length, 2);
  store = applyQqSelfPersonaScopeSummary(store, "10001", {
    summary: "Bot 对技术排障持续有兴趣。",
    topics: ["Node", "部署"],
    botInterests: ["定位真实报错原因"]
  }, { at: startedAt });
  store = applyQqSelfPersonaScopeSummary(store, "private:20001", {
    summary: "Bot 喜欢自然短聊和图片话题。",
    topics: ["图片"],
    interactionStyle: ["短句"]
  }, { at: startedAt });
  const generation = shouldRegenerateQqSelfPersona(store, {
    minScopeSummaries: 2,
    minInitialMessages: 160,
    now: startedAt
  });
  assert.equal(generation.due, true);
  const prompt = buildQqSelfPersonaGenerationPrompt(updateQqSelfPersonaAccount(store, { nickname: "小星" }).store);
  assert.match(prompt, /interestKeywords/);
  assert.match(prompt, /必须包含“小星”/);
  assert.match(prompt, /可长期角色扮演的稳定角色内核/);
  assert.match(prompt, /不能合成“平均群友”/);
  assert.match(prompt, /把人格与协作方式分开/);
  assert.match(prompt, /统一放进 botLanguageHabits/);
  assert.match(prompt, /第三人称和平实口语/);
  assert.doesNotMatch(prompt, /corePersonality 是部署者亲自设定/, "no core personality means no core rule");
  assert.doesNotMatch(prompt, /private:20001|10001/);
  const payload = JSON.parse(prompt.split("\n").at(-1));
  assert.deepEqual(payload.summaries[0].socialAtmosphere, []);
  assert.deepEqual(payload.summaries[0].socialInteractionHabits, []);
  const withCore = buildQqSelfPersonaGenerationPrompt(store, { corePersonality: "【核心人格】- 你是谁：懒散的大学生" });
  assert.match(withCore, /corePersonality 是部署者亲自设定的核心人格/);
  assert.equal(JSON.parse(withCore.split("\n").at(-1)).corePersonality, "【核心人格】- 你是谁：懒散的大学生");
});

test("summaries let the Bot choose, keep and drop its own scoped language habits", () => {
  const at = Date.UTC(2026, 10, 1, 8, 0);
  let store = recordQqSelfPersonaActivity(createEmptyQqSelfPersona(), "10001", { humanMessages: 96, at });
  store = recordQqSelfPersonaActivity(store, "20002", { humanMessages: 96, at });
  const prompt = buildQqSelfPersonaScopeSummaryPrompt("10001", [{ senderId: "1", text: "笑死（bushi）" }], {
    slangCandidates: [{ term: "饭堂刺客", meaning: "贵得离谱的食堂菜", hits: 3 }]
  });
  assert.match(prompt, /botLanguageHabits 是 Bot 自己在这个范围里的语言习惯/);
  const payload = JSON.parse(prompt.split("\n").at(-1));
  assert.equal(payload.sharedSlang[0].term, "饭堂刺客");
  assert.ok(payload.statisticalLanguageProfile.symbolHabits);
  assert.deepEqual(qqSelfPersonaScopeOutputSchema.properties.botLanguageHabits.required, ["adopt", "drop"]);
  store = applyQqSelfPersonaScopeSummary(store, "10001", {
    summary: "群里爱开玩笑",
    botLanguageHabits: {
      adopt: [
        { kind: "symbol", term: "（bushi）", usage: "开完玩笑反口", reason: "大家都用" },
        { kind: "slang", term: "https://x.example", usage: "", reason: "" }
      ],
      drop: []
    }
  }, { at });
  assert.deepEqual(store.languageHabits.items.map((item) => [item.term, item.scope, item.source]), [["（bushi）", "10001", "summary"]]);
  const again = buildQqSelfPersonaScopeSummaryPrompt("10001", [], { languageHabits: store.languageHabits });
  assert.equal(JSON.parse(again.split("\n").at(-1)).currentBotLanguageHabits[0].term, "（bushi）");
  const otherScope = buildQqSelfPersonaScopeSummaryPrompt("20002", [], { languageHabits: store.languageHabits });
  assert.deepEqual(JSON.parse(otherScope.split("\n").at(-1)).currentBotLanguageHabits, [], "another group never sees this group's habit");
  store = applyQqSelfPersonaScopeSummary(store, "10001", { summary: "不再这样说", botLanguageHabits: { adopt: [], drop: ["（bushi）"] } }, { at: at + 1000 });
  assert.equal(store.languageHabits.items.length, 0);
  store = applyGeneratedQqSelfPersona(store, {
    name: "小星",
    quirks: ["一被夸就嘴硬"],
    botLanguageHabits: { adopt: [{ kind: "slang", term: "草", usage: "被逗笑时", reason: "各群都通用" }], drop: [] }
  }, { at });
  assert.deepEqual(store.persona.quirks, ["一被夸就嘴硬"]);
  assert.equal(store.languageHabits.items[0].scope, "global");
  assert.match(formatQqSelfPersonaContext({ ...store, generation: { revision: 1 }, persona: { ...store.persona, selfDescription: "嘴硬" } }), /小毛病和反差：一被夸就嘴硬/);
});

test("higher activity thresholds combine with shorter wall-clock cooldowns", () => {
  const startedAt = Date.UTC(2026, 6, 15, 8, 0);
  let store = updateQqSelfPersonaAccount(createEmptyQqSelfPersona(), { nickname: "小星", at: startedAt }).store;
  store = recordQqSelfPersonaActivity(store, "10001", { humanMessages: 96, botReplies: 24, at: startedAt });
  store = applyQqSelfPersonaScopeSummary(store, "10001", { summary: "初次摘要" }, { at: startedAt });
  store = applyGeneratedQqSelfPersona(store, {
    name: "小星",
    interestKeywords: ["小星", "AI"],
    interestParagraph: "喜欢研究 AI。"
  }, { at: startedAt });
  store = recordQqSelfPersonaActivity(store, "10001", { humanMessages: 95, botReplies: 23, at: startedAt + 60_000 });
  assert.equal(getDueQqSelfPersonaScopes(store, {
    now: startedAt + 5 * 60 * 60 * 1000
  }).length, 0);
  assert.equal(shouldRegenerateQqSelfPersona(store, {
    now: startedAt + 13 * 60 * 60 * 1000
  }).due, false);
  store = recordQqSelfPersonaActivity(store, "10001", { humanMessages: 225, botReplies: 57, at: startedAt + 120_000 });

  assert.equal(getDueQqSelfPersonaScopes(store, {
    now: startedAt + 3 * 60 * 60 * 1000,
    minHoursBetweenSummaries: 4
  }).length, 0);
  assert.equal(getDueQqSelfPersonaScopes(store, {
    now: startedAt + 4 * 60 * 60 * 1000,
    minHoursBetweenSummaries: 4
  }).length, 1);

  const earlyGeneration = shouldRegenerateQqSelfPersona(store, {
    now: startedAt + 11 * 60 * 60 * 1000,
    minHoursBetweenGenerations: 12
  });
  assert.equal(earlyGeneration.updateThresholdReached, true);
  assert.equal(earlyGeneration.due, false);
  const dueGeneration = shouldRegenerateQqSelfPersona(store, {
    now: startedAt + 12 * 60 * 60 * 1000,
    minHoursBetweenGenerations: 12
  });
  assert.equal(dueGeneration.due, true);
});

test("an overdue persona refresh restarts its cooldown from catch-up completion", () => {
  const originalAt = Date.UTC(2026, 6, 15, 8, 0);
  const catchUpCompletedAt = originalAt + 10 * 60 * 60 * 1000;
  let store = createEmptyQqSelfPersona();
  store = recordQqSelfPersonaActivity(store, "10001", {
    humanMessages: 64,
    at: originalAt
  });
  store = applyQqSelfPersonaScopeSummary(store, "10001", {
    summary: "停机后补做的摘要"
  }, { at: catchUpCompletedAt });
  store = recordQqSelfPersonaActivity(store, "10001", {
    humanMessages: 96,
    at: catchUpCompletedAt + 1
  });
  assert.equal(getDueQqSelfPersonaScopes(store, {
    now: catchUpCompletedAt + 4 * 60 * 60 * 1000 - 1,
    minHoursBetweenSummaries: 4
  }).length, 0);
  assert.equal(getDueQqSelfPersonaScopes(store, {
    now: catchUpCompletedAt + 4 * 60 * 60 * 1000,
    minHoursBetweenSummaries: 4
  }).length, 1);
});

test("parses the final persona JSON instead of earlier analysis", () => {
  const parsed = parseQqSelfPersonaJson([
    "ANALYSIS: 前面可能出现 {无效内容}",
    'FINAL_JSON: {"name":"小星","interestKeywords":["小星","AI"],"interestParagraph":"对 AI 新进展很感兴趣"}'
  ].join("\n"));
  assert.equal(parsed.name, "小星");
  assert.deepEqual(parsed.interestKeywords, ["小星", "AI"]);
});

test("the persona refresh may propose core adjustments only when they are allowed", () => {
  assert.ok(qqSelfPersonaGlobalOutputSchema.required.includes("coreAdjustments"));
  const store = updateQqSelfPersonaAccount(createEmptyQqSelfPersona(), { nickname: "小星" }).store;
  const allowed = buildQqSelfPersonaGenerationPrompt(store, { coreEditable: { unlockedGroups: ["traits"], traits: { humor: 50 } } });
  assert.match(allowed, /coreAdjustments 是 Bot 对自己核心人格的自我优化/);
  assert.deepEqual(JSON.parse(allowed.split("\n").at(-1)).coreEditable.traits, { humor: 50 });
  assert.match(buildQqSelfPersonaGenerationPrompt(store), /coreAdjustments 必须是空数组/);
});

test("chat keeps a compact personality while interest decisions keep the topic catalog", () => {
  const store = applyGeneratedQqSelfPersona(createEmptyQqSelfPersona(), {
    name: "小星", selfDescription: "喜欢拆东西", interests: [{ topic: "拆解", weight: 90, description: "比较内部结构" }],
    interestParagraph: "爱修小电器", proactiveTopics: ["螺丝刀选购"]
  });
  const reply = formatQqSelfPersonaContext(store, { reply: true });
  assert.match(reply, /喜欢拆东西/);
  assert.match(reply, /爱修小电器/);
  assert.doesNotMatch(reply, /螺丝刀选购|拆解\(90\)/);
  assert.match(formatQqSelfPersonaContext(store, { interestOnly: true }), /螺丝刀选购/);
});
