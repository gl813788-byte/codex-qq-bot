import assert from "node:assert/strict";
import test from "node:test";

import { selectPendingQqFriendRequests } from "../src/qq-friend-requests.js";

test("only pending friend requests with a valid requester become request events", () => {
  const events = selectPendingQqFriendRequests([
    { flag: "u_pending", user_id: 123456, comment: "你好", source: "QQ群", state: 1, time: 1700000000 },
    { flag: "u_rejected", user_id: 223456, state: 5, time: 1 },
    { flag: "u_old", user_id: 323456, state: 9, time: 1 },
    { flag: "", user_id: 423456, state: 1 },
    { flag: "u_bad", user_id: "abc", state: 1 }
  ]);
  assert.deepEqual(events, [{
    post_type: "request",
    request_type: "friend",
    sub_type: "add",
    flag: "u_pending",
    user_id: "123456",
    comment: "你好",
    source: "QQ群",
    time: 1700000000
  }]);
  assert.deepEqual(selectPendingQqFriendRequests(null), []);
});

import { confirmFriendDecision, friendOutcome, parseFriendCommand } from "../src/qq-friend-requests.js";

test("friend checks cannot become writes and uncertain results cannot become success", () => {
  const check = parseFriendCommand("加好友 查询 123456");
  assert.deepEqual(check, { inspect: true, targetId: "123456" });
  assert.equal(parseFriendCommand("加好友 查询 123456 信息"), null);
  const send = parseFriendCommand("加好友 123456 你好 答案=xx");
  assert.deepEqual(send, { inspect: false, targetId: "123456", message: "你好", answer: "xx" });
  for (const result of [{ ok: true, body: {} }, { ok: true, body: { status: "submitted" } }, { ambiguous: true }, { timedOut: true }]) {
    const outcome = friendOutcome(result, send);
    assert.equal(outcome.ok, false);
    assert.match(outcome.reply, /勿重发/);
  }
  const refused = friendOutcome({ ok: false, status: 200, body: { native_code: 1, error: "添加失败，请稍后再试" } }, send);
  assert.equal(refused.ok, false);
  assert.match(refused.reply, /错误码 1.*没有发出.*名片/);
  const pending = { ok: true, body: { status: "outgoing_pending", new_request: true } };
  assert.equal(friendOutcome(pending, check).friendStatus, "pending");
  assert.equal(friendOutcome(pending, send).friendStatus, "requested");
  assert.match(friendOutcome(pending, send).reply, /无法确认对方已收到/);
  assert.equal(friendOutcome({ ok: true, body: { status: "already_friend" } }, send).friendStatus, "friend");
});

test("LLBot friend decisions require positive evidence for the right peer and request", async () => {
  const entry = { requestType: "friend", userId: "123456", flag: "u_current", eventTime: 100 };
  const result = { ok: true, backend: "llbot" };
  const confirm = (approve, data, decision = result) => confirmFriendDecision(async (op) => {
    assert.equal(op, approve ? "getFriendList" : "getFriendRequests");
    return { ok: true, body: { data } };
  }, entry, approve, decision, 0);
  assert.equal((await confirm(true, [])).ok, false);
  assert.equal((await confirm(true, [{ user_id: 999999 }])).ok, false);
  assert.equal((await confirm(true, [{ user_id: 123456 }])).ok, true);
  assert.equal((await confirm(true, [{ user_id: 123456 }], { ...result, ok: false })).actionUnclear, true);
  const row = { user_id: 123456, flag: "u_current", state: 7, time: 101 };
  for (const rows of [[], [{ ...row, time: 99 }], [{ ...row, state: 1 }], [{ ...row, flag: "other" }]]) {
    assert.equal((await confirm(false, rows)).ok, false);
  }
  assert.equal((await confirm(false, [row])).ok, true);
});

import { friendCommandKey } from "../src/qq-friend-requests.js";

test("direct friend commands reach their permission keys without an agent turn", () => {
  for (const command of ["加好友 123456", "加好友 查询 123456"]) assert.equal(friendCommandKey(command), "activeFriendAdd");
  for (const command of ["申请", "好友申请 列表", "申请 同意 #1234567890", "群申请 同步"]) assert.equal(friendCommandKey(command), "requests");
  for (const command of ["加好友了吗", "申请表", "随便聊天"]) assert.equal(friendCommandKey(command), "");
});

import { reconcileFriendRequests } from "../src/qq-friend-requests.js";

test("state 9 requires a checked missing friend and sync retires it after adding back", async () => {
  const row = { user_id: "220011", flag: "u_peer", state: 9, time: 100 };
  assert.deepEqual(selectPendingQqFriendRequests([row]), []);
  const [entry] = selectPendingQqFriendRequests([{ ...row, can_add_back: true }]);
  assert.equal(entry.sub_type, "add_back");
  const updates = [];
  const store = {
    list: () => [{ requestType: "friend", userId: entry.user_id, id: "f" }, { requestType: "group", userId: entry.user_id, id: "g" }],
    update: async (id, patch) => updates.push([id,patch.status])
  };
  await reconcileFriendRequests(store, async () => ({ ok: false }));
  assert.deepEqual(updates, []);
  await reconcileFriendRequests(store, async () => ({ ok: true, body: { data: [{ user_id: 220011 }] } }));
  assert.deepEqual(updates, [["f","approved"]]);
});
