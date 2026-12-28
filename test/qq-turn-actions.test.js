import assert from "node:assert/strict";
import test from "node:test";
import { buildQqNativeToolSpecs } from "../src/infrastructure/codex/qq-native-tools.js";
import { createQqRecentActions, formatQqTurnActions } from "../src/qq-turn-actions.js";
import { buildQqHumanActionPlan } from "../src/qq-human-behavior.js";

test("a turn shows actual tool paths even without a sampled action, no privileged or missing tools", () => {
  const event = { groupId: "12345", raw: { message_id: 3 }, replyMessageId: "4" };
  const basic = buildQqNativeToolSpecs();
  const guide = formatQqTurnActions(basic, event);
  assert.match(guide, /qq_message.act react.*target=quoted/);
  assert.match(guide, /猜拳 rps/);
  assert.match(guide, /song-N.*qq_message.act music/);
  assert.match(guide, /group-member/);
  assert.doesNotMatch(guide, /qq_agent|qq_sticker|qq_session|qq_runtime/);
  assert.equal(formatQqTurnActions([], event), "");
  assert.doesNotMatch(formatQqTurnActions(basic, { raw: event.raw }), /react|group-member/);
  assert.doesNotMatch(formatQqTurnActions(basic, { ...event, queuedAggregate: true }), /react/);
  const extra = buildQqNativeToolSpecs({ hasStickerCandidates: true, canUseSubagents: true });
  assert.match(formatQqTurnActions(extra, event), /qq_sticker.manage search.*qq_agent.manage spawn/);
  assert.equal(formatQqTurnActions(extra, { qqPrivateProactive: true }), "");
});

test("only known actions in this conversation influence suggestions, briefly and without banning a replay", () => {
  let ms = 1000;
  const recent = createQqRecentActions({ now: () => ms, ttlMs: 100, maxScopes: 2 });
  recent.record("11111", "react");
  recent.record("11111", "invalid-user-text");
  recent.record("private:11111", "poke");
  assert.deepEqual(recent.recent("11111"), ["react"]);
  assert.deepEqual(recent.recent("private:11111"), ["poke"]);
  const event = { groupId: "11111", raw: { message_id: 4 } };
  const plan = buildQqHumanActionPlan(event, {}, { recent: recent.recent("11111") });
  assert.ok(plan.reactChance > 0 && plan.reactChance < buildQqHumanActionPlan(event).reactChance);
  const guide = formatQqTurnActions(buildQqNativeToolSpecs(), event, { recent: recent.recent("11111") });
  assert.match(guide, /刚才.*贴表情.*明确要继续玩/);
  assert.doesNotMatch(guide, /拍一拍|invalid-user-text/);
  recent.record("33333", "rps");
  assert.deepEqual(recent.recent("11111"), []);
  ms += 101;
  assert.deepEqual(recent.recent("33333"), []);
});
