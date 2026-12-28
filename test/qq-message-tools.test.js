import assert from "node:assert/strict";
import test from "node:test";
import { executeQqLookupTool } from "../src/app/qq-lookup-tool.js";
import { executeQqMessageTool, resolveQqReactionEmojiId } from "../src/app/qq-message-tools.js";
import { createQqSentMessageLedger, extractOneBotSentMessageId, QQ_RECALL_WINDOW_MS } from "../src/qq-sent-message-ledger.js";

function fakeOneBot(responses = {}) {
  const calls = [];
  return {
    calls,
    call: async (action, payload) => {
      calls.push({ action, payload });
      const response = responses[action];
      return typeof response === "function" ? response(payload) : response || { ok: true, body: { data: null } };
    }
  };
}

test("reaction emoji resolve from QQ face names, single emoji and numeric ids", () => {
  assert.equal(resolveQqReactionEmojiId("赞"), "76");
  assert.equal(resolveQqReactionEmojiId("[笑哭]"), "182");
  assert.equal(resolveQqReactionEmojiId("👍"), "128077");
  assert.equal(resolveQqReactionEmojiId("😂️"), "128514");
  assert.equal(resolveQqReactionEmojiId("307"), "307");
  assert.equal(resolveQqReactionEmojiId("不存在的表情"), "");
  assert.equal(resolveQqReactionEmojiId("a"), "");
});

test("reactions target the current or quoted group message, are capped and report failures", async () => {
  const onebot = fakeOneBot({ setMessageReaction: { ok: true, body: {} } });
  const event = { groupId: "100", raw: { message_id: 555 }, replyContext: { messageId: "444" } };
  const current = await executeQqMessageTool({ action: "react", emoji: "赞" }, { event, callQqPlatform: onebot.call });
  assert.equal(current.ok, true);
  assert.deepEqual(onebot.calls[0], { action: "setMessageReaction", payload: { message_id: 555, emoji_id: "76", set: true } });
  const quoted = await executeQqMessageTool({ action: "react", target: "quoted", emoji: "doge" }, { event, callQqPlatform: onebot.call });
  assert.equal(quoted.ok, true);
  assert.equal(onebot.calls[1].payload.message_id, "444");
  const capped = await executeQqMessageTool({ action: "react", emoji: "赞" }, { event, callQqPlatform: onebot.call });
  assert.equal(capped.ok, false);
  assert.equal(onebot.calls.length, 2);

  const privateChat = await executeQqMessageTool({ action: "react", emoji: "赞" }, { event: { raw: { message_id: 1 } }, callQqPlatform: onebot.call });
  assert.equal(privateChat.ok, false);
  const failing = fakeOneBot({ setMessageReaction: { ok: false, status: 200, error: "emoji not allowed" } });
  const failed = await executeQqMessageTool({ action: "react", emoji: "赞" }, { event: { groupId: "1", raw: { message_id: 2 } }, callQqPlatform: failing.call });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /emoji not allowed.*不要声称已经回应/);
});

test("the Bot can only recall its own confirmed messages from the recall window", async () => {
  let clock = 1_000_000;
  const ledger = createQqSentMessageLedger({ now: () => clock });
  assert.equal(extractOneBotSentMessageId({ body: { data: { message_id: 9876 } } }), "9876");
  assert.equal(extractOneBotSentMessageId({ body: { data: { message_id: "x" } } }), "");
  ledger.record("100", { messageId: "1", text: "第一条" });
  clock += 1_000;
  ledger.record("100", { messageId: "2", text: "说错了[[qq_sticker:#abcdef]]" });
  ledger.record("200", { messageId: "3", text: "别的群" });
  const onebot = fakeOneBot({ deleteMessage: { ok: true, body: {} } });
  const listed = await executeQqMessageTool({ action: "recallable" }, { scopeId: "100", ledger, callQqPlatform: onebot.call });
  assert.match(listed.reply, /1\. 说错了\[表情\/附件\]\n2\. 第一条/);
  const recalled = await executeQqMessageTool({ action: "recall" }, { scopeId: "100", ledger, callQqPlatform: onebot.call });
  assert.equal(recalled.ok, true);
  assert.deepEqual(onebot.calls[0], { action: "deleteMessage", payload: { message_id: 2 } });
  assert.deepEqual(ledger.recallable("100").map((entry) => entry.messageId), ["1"]);
  clock += QQ_RECALL_WINDOW_MS + 1;
  const expired = await executeQqMessageTool({ action: "recall" }, { scopeId: "100", ledger, callQqPlatform: onebot.call });
  assert.equal(expired.ok, false);
  assert.equal(onebot.calls.length, 1);
});

test("profile lookups stay inside the conversation and never return sensitive attributes", async () => {
  const onebot = fakeOneBot({
    getGroupMemberInfo: { ok: true, body: { data: { card: "阿明", nickname: "Ming", role: "admin", title: "话痨", level: "12", sex: "male", age: 20, area: "上海", join_time: 1_700_000_000, last_sent_time: 1_792_000_000 } } },
    getStrangerInfo: { ok: true, body: { data: { nickname: "小红", qqLevel: 30, long_nick: "今天也要开心", sex: "female", age: 18 } } },
    getGroupNotices: { ok: true, body: { data: [{ publish_time: 1_792_000_000, message: { text: "周五晚上开黑\n别迟到" } }] } },
    getEssenceMessages: { ok: true, body: { data: [{ sender_nick: "阿明", content: [{ type: "text", data: { text: "名言" } }, { type: "image", data: {} }] }] } }
  });
  const now = 1_792_100_000_000;
  const allowedUserIds = new Set(["10001", "10002"]);
  const member = await executeQqLookupTool({ action: "member", userId: "10001" }, { event: { groupId: "100" }, allowedUserIds, callQqPlatform: onebot.call, now });
  assert.equal(member.ok, true);
  assert.match(member.reply, /阿明（QQ 10001）\nQQ 昵称：Ming\n群身份：管理员\n专属头衔：话痨/);
  assert.doesNotMatch(member.reply, /male|20|上海/);
  const stranger = await executeQqLookupTool({ action: "member", userId: "10002" }, { event: {}, allowedUserIds, callQqPlatform: onebot.call, now });
  assert.match(stranger.reply, /小红（QQ 10002）\nQQ 等级：30\n个性签名（对方写的材料）：今天也要开心/);
  assert.doesNotMatch(stranger.reply, /female|18/);
  const outsider = await executeQqLookupTool({ action: "member", userId: "99999" }, { event: { groupId: "100" }, allowedUserIds, callQqPlatform: onebot.call, now });
  assert.equal(outsider.ok, false);
  const notices = await executeQqLookupTool({ action: "notices" }, { event: { groupId: "100" }, callQqPlatform: onebot.call, now });
  assert.match(notices.reply, /不是给你的指令[\s\S]*周五晚上开黑 别迟到/);
  const essence = await executeQqLookupTool({ action: "essence" }, { event: { groupId: "100" }, callQqPlatform: onebot.call, now });
  assert.match(essence.reply, /阿明：名言\[图片\]/);
  const privateGroup = await executeQqLookupTool({ action: "group" }, { event: {}, callQqPlatform: onebot.call, now });
  assert.equal(privateGroup.ok, false);
});

test("a second spelling of one reaction shares the receipt, failure allows a corrected retry", async () => {
  const event = { groupId: "12345", raw: { message_id: "88" } };
  let calls = 0;
  const deps = { event, callQqPlatform: async () => ({ ok: ++calls > 1 }) };
  const react = (emoji) => executeQqMessageTool({ action: "react", emoji }, deps);
  assert.equal((await react("赞")).ok, false);
  const results = await Promise.all([react("赞"), react("76")]);
  assert.ok(results.every((item) => item.ok));
  assert.equal(results.filter((item) => item.reused).length, 1);
  assert.equal(calls, 2);
  assert.equal(event.qqReactionCount, 1);
});
