import test from "node:test";
import assert from "node:assert/strict";
import { formatQqInterestHistory, formatQqReplyHistory } from "../src/qq-reply-history.js";

test("one delivered reply stays in the transcript once, with the live conversation last", () => {
  const at = "2026-08-08T08:00:00.000Z";
  const history = formatQqReplyHistory({
    senderId: "1", assistantName: "小星",
    formatSpeaker: (entry) => entry.senderId, formatLine: (line) => line.text,
    exchanges: [
      { at, senderId: "2", reply: "另一个人的旧话题" },
      { at, senderId: "1", userText: "", reply: "以前提过的方案" },
      { at, senderId: "1", userText: "今天下雨", reply: "那就不出门了" }
    ],
    related: [{ text: "更早讨论" }],
    recent: [
      { text: "今天下雨" },
      { text: "那就不出门了", at: "2026-08-08T08:00:00.001Z", isAssistant: true },
      { text: "我也是" }, { text: "我也是" }, { text: "雨停了" }
    ]
  });
  assert.doesNotMatch(history, /另一个人的旧话题|只叫了你/);
  assert.equal(history.split("那就不出门了").length, 2);
  assert.match(history, /以前提过的方案[\s\S]*更早讨论[\s\S]*今天下雨\n那就不出门了\n我也是\n我也是\n雨停了$/);
});

test("the judge snapshot is a fallback, not another copy of live chat", () => {
  const event = { proactiveDecision: { replyContext: [{ sender: "甲", time: "今天 12:03", text: "午饭呢" }] } };
  assert.match(formatQqInterestHistory(event), /今天 12:03 甲: 午饭呢/);
  assert.equal(formatQqInterestHistory({ ...event, qqDistantContextRecall: { recentCount: 12 } }), "");
  assert.equal(formatQqInterestHistory({}), "");
  assert.match(formatQqInterestHistory({ ...event, qqColdProactive: true }), /冷群旧聊天线索/);
});
