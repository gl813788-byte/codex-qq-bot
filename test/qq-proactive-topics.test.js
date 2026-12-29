import test from "node:test";
import assert from "node:assert/strict";
import { formatQqProactiveTopicGuide } from "../src/qq-proactive-topics.js";
import { detectQqConversationFollowUp } from "../src/qq-conversation-follow-up.js";
import { formatQqApprovedProactivePrompt } from "../src/qq-main-prompt.js";
import { buildQqHumanBehaviorPlan, applyQqHumanReplyGuard } from "../src/qq-human-behavior.js";
import { buildQqBotRoutinePrompt, parseQqBotRoutineOutput, pickQqRoutineVariety } from "../src/qq-bot-daily-routine.js";
import { buildQqLifeActivityTask, selectQqLifeActivityDue } from "../src/qq-bot-life-activities.js";

const now = Date.parse("2026-11-05T06:45:00Z");
const segment = { start: "14:00", end: "16:00", activity: "找梗", kind: "meme", plan: "内部计划" };

test("outreach rotates perspectives, avoids recent openings and never expands a chatter or a normal turn", () => {
  const event = { qqColdProactive: true };
  const options = { event, date: "2026-12-29" };
  const scopes = Array.from({ length: 16 }, (_, i) => ({ ...options, scopeId: "g:" + i }));
  const first = scopes.find((input) => formatQqProactiveTopicGuide(input).includes("存在的意义"));
  assert.ok(first);
  assert.ok(scopes.some((input) => formatQqProactiveTopicGuide(input).includes("游戏和规则")));
  const exchanges = [{ senderId: "system", reply: "我这些记忆要是都换掉了呢" }, { senderId: "12345", reply: "普通消息" }];
  const next = formatQqProactiveTopicGuide({ ...first, exchanges });
  assert.doesNotMatch(next, /自己与存在|普通消息/);
  assert.match(next, /没人接就停/);
  assert.equal(formatQqProactiveTopicGuide({ event: {} }), "");
  assert.equal(formatQqProactiveTopicGuide({ event: { ...event, proactiveDecision: { coldTopicStart: { mode: "chatter" } } } }), "");
  const priv = { qqPrivateProactive: true };
  for (const input of [options, { event: priv }]) {
    const guide = formatQqProactiveTopicGuide(input);
    assert.match(guide, /分享一个好笑的细节.*带头接龙/);
    assert.match(guide, /别编造线下生活或把假设当回忆/);
    assert.doesNotMatch(guide, /只接有本群|一般两三句|不要为了开场去找笑点/);
  }
  const plan = buildQqHumanBehaviorPlan(priv);
  assert.ok(plan.openEnded && !plan.compact && plan.maxSentences >= 3);
  const body = "有一件事想不通。要是我忘了比赛的胜负，还记得怎么玩，算重新开始吗？";
  assert.equal(applyQqHumanReplyGuard(body, plan), body);
});

test("only a marked new group topic opens a bounded follow-up window for the first speaker", () => {
  const anchor = { senderId: "assistant", isAssistant: true, topicOpening: true, text: "存档读回去还是原来的我吗", at: new Date(now - 20_000).toISOString() };
  const event = { senderId: "10001", groupId: "30001", text: "我觉得还是，之前的选择还在" };
  const detect = (recentMessages, changes = {}) => detectQqConversationFollowUp({ ...event, ...changes }, { recentMessages, now });
  const hit = detect([anchor]);
  assert.ok(hit.candidate && hit.topicResponse);
  assert.equal(hit.anchorText, anchor.text);
  assert.match(formatQqApprovedProactivePrompt({ conversationFollowUp: true, topicResponse: true }), /群友接了你刚开的头/);
  assert.equal(detect([{ ...anchor, topicOpening: false }]).candidate, false);
  assert.equal(detect([{ ...anchor, replyTargetId: "12345" }]).candidate, false);
  assert.equal(detect([{ ...anchor, at: new Date(now - 3600_000).toISOString() }]).candidate, false);
  assert.equal(detect([anchor], { atTargets: ["10002"] }).candidate, false);
  assert.equal(detect([anchor, { senderId: "10002", text: "我先说" }]).candidate, false);
});

test("routine schedules a single isolated study only when allowed, within existing activity limits", () => {
  const segments = [segment, { ...segment, start: "16:00", end: "18:00", plan: "另一个" }];
  const routine = parseQqBotRoutineOutput({ segments }, { now, canStudyMemes: true });
  assert.deepEqual(routine.segments.map((s) => s.kind), ["meme", undefined]);
  assert.equal(parseQqBotRoutineOutput({ segments }, { now, canStudyMemes: false }).segments[0].kind, undefined);
  assert.equal(selectQqLifeActivityDue({ routine }, { now, canStudyMemes: false }), null);
  assert.equal(selectQqLifeActivityDue({ routine }, { now, canStudyMemes: true, dailyLimit: 0 }), null);
  assert.equal(selectQqLifeActivityDue({ routine }, { now, canStudyMemes: true }).segment.kind, "meme");
  const task = buildQqLifeActivityTask({ segment, interests: "私人兴趣", experiences: [{ summary: "秘密" }], friends: [{ userId: "123456" }] });
  assert.match(task, /sourceId/);
  assert.doesNotMatch(task, /秘密|私人兴趣|内部计划|123456/);
});

test("surfing follows real media selectors, changes routes, and avoids repeating recent activities", () => {
  const surf = { ...segment, kind: "surf", activity: "闲逛", plan: "看看稀奇的东西" };
  const first = buildQqLifeActivityTask({ segment: surf, now });
  const second = buildQqLifeActivityTask({ segment: surf, now, experiences: [{ summary: "逛过", kind: "surf" }] });
  assert.match(first, /qq_media\.bilibili.*qq_media\.analyze.*selector=bili-N.*frames.*speech/);
  assert.doesNotMatch(first, /qq_media\.video/);
  assert.notEqual(first.match(/这次可以从.+/)[0], second.match(/这次可以从.+/)[0]);
  const recentExperiences = ["video", "learn", "browse"].map((kind) => ({ kind }));
  const variety = pickQqRoutineVariety({ recentExperiences });
  assert.ok(variety.suggestions.every((kind) => !["video", "learn", "browse", "meme"].includes(kind)));
  const parsed = parseQqBotRoutineOutput({ segments: [surf, { ...surf, start: "16:00", end: "18:00", kind: "browse", plan: surf.plan + "！" }] }, { now });
  assert.equal(parsed.segments[1].kind, undefined);
  assert.match(buildQqBotRoutinePrompt({ canStudyMemes: true }), /空闲上网时间安排 kind=meme/);
});
