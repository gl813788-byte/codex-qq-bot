import test from "node:test";
import assert from "node:assert/strict";
import { normalizeVisibleQqReply } from "../src/qq-visible-reply.js";

test("keep conditional replies, distinct roles and paragraph breaks intact", () => {
  const options = { ownerLabel: "主人" };
  for (const text of [
    "要是你不想去了，我可以自己去",
    "如果你继续走，第二个路口就能看见",
    "群管理员和主人是两个人\n\n需要的话我能帮你问问管理员",
    "主人公遇到了管理员"
  ]) assert.equal(normalizeVisibleQqReply(text, options), text);
  assert.equal(normalizeVisibleQqReply("主人，管理员回了", options), "管理员回了");
  assert.equal(normalizeVisibleQqReply("主人，管理员回了", { ...options, isOwner: true }), "主人，管理员回了");
});

test("visible cleanup still strips internal markers and preserves QQ directives", () => {
  const text = "[说明](https://example.org)\n[[qq_context_more]]\n[[qq_silent]]\n[[qq_reply:plain]]";
  const clean = normalizeVisibleQqReply(text);
  assert.doesNotMatch(clean, /qq_context_more|qq_silent/);
  assert.match(clean, /说明 https:\/\/example.org\s+\[\[qq_reply:plain\]\]$/);
});
