import test from "node:test";
import assert from "node:assert/strict";
import { applyQqKnowledgePatches, createEmptyQqKnowledgeBase } from "../src/qq-knowledge-base.js";
import { buildQqChatSendToolNamespace } from "../src/infrastructure/codex/qq-native-tools.js";
import { formatQqMainModelInstructions } from "../src/qq-main-prompt.js";

const event = { groupId: "20001", senderId: "30001", selfId: "40001" };
const human = { senderId: event.senderId, text: "又来一碗电子榨菜" };
const patch = { kind: "meme", title: "电子榨菜", content: "吃饭时看的节目", scope: "group" };

test("meme extraction needs actual group text or search evidence and excludes quoted, private and bot messages", () => {
  const apply = (context, extra = {}) => applyQqKnowledgePatches(createEmptyQqKnowledgeBase(), [{ ...patch, ...extra }], context, { sourceType: "style-review" });
  for (const entry of [
    { ...human, senderId: "assistant" }, { ...human, isAssistant: true }, { ...human, senderId: event.selfId },
    { ...human, officialRobotMarker: true }, { ...human, groupId: "11111" }, { ...human, text: "", replyContext: human }
  ]) assert.equal(apply({ ...event, recentMessages: [entry] }).applied.length, 0);
  assert.equal(apply({ senderId: "30001", recentMessages: [human] }, { scope: "member" }).applied.length, 0);
  const context = { ...event, recentMessages: [human] };
  const result = apply(context);
  assert.equal(result.applied.length, 1);
  assert.equal(apply(context, { aliases: ["没说过的梗"] }).applied.length, 0);
  assert.equal(apply(context, { scope: "global" }).applied.length, 0);
  assert.equal(result.store.entries[0].variants[0].sources[0].type, "group-meme");
  assert.equal(apply({ ...event, webResults: [{ title: "别的词" }] }).applied.length, 0);
  const online = apply({ ...event, webResults: [{ title: "电子榨菜是什么" }] });
  assert.equal(online.applied.length, 1);
  assert.equal(online.store.entries[0].variants[0].sources[0].type, "searched-meme");
});

test("both delivery modes guide natural language without requiring meme metadata to send", () => {
  for (const replyDelivery of ["tool", "final"]) {
    const prompt = formatQqMainModelInstructions({ replyDelivery });
    assert.match(prompt, /即兴接梗.*不用先查出处/);
    assert.match(prompt, /群内梗只依据本群真人原话留在原群/);
    assert.doesNotMatch(prompt, /梗只能用网上|别编段子|不创作新台词/);
    assert.doesNotMatch(prompt, /qq_chat\.send 的 meme 字段/);
  }
  const send = buildQqChatSendToolNamespace().tools.find((tool) => tool.name === "send");
  assert.ok(!Object.hasOwn(send.inputSchema.properties, "meme"));
});
