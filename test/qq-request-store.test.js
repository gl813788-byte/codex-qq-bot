import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createQqRequestStore, formatQqRequestEntry, isQqRequestGoneFailure, normalizeOneBotRequest, parseQqRequestDecision } from "../src/qq-request-store.js";

test("normalizeOneBotRequest normalizes friend and group requests", () => {
  const friend = normalizeOneBotRequest({
    post_type: "request",
    request_type: "friend",
    flag: "friend-flag",
    user_id: 123456,
    comment: "hi"
  }, { now: () => new Date("2026-07-13T08:00:00.000Z") });
  assert.equal(friend.requestType, "friend");
  assert.equal(friend.subType, "add");
  assert.equal(friend.userId, "123456");
  assert.equal(friend.status, "pending");
  assert.equal(friend.receivedAt, "2026-07-13T08:00:00.000Z");

  const invite = normalizeOneBotRequest({
    post_type: "request",
    request_type: "group",
    sub_type: "invite",
    flag: "group-flag",
    user_id: 654321,
    group_id: 10001
  });
  assert.equal(invite.requestType, "group");
  assert.equal(invite.subType, "invite");
  assert.equal(invite.groupId, "10001");

  const doubt = normalizeOneBotRequest({
    post_type: "request",
    request_type: "friend",
    sub_type: "doubt",
    flag: "doubt-uid",
    user_id: 998877,
    comment: "问题：项目口令\n答案：OpenAI"
  });
  const addBack = normalizeOneBotRequest({ post_type: "request", request_type: "friend", sub_type: "add_back", flag: "u_friend", user_id: 667788 });
  assert.match(formatQqRequestEntry(addBack), /免验证加回/);
  assert.equal(doubt.subType, "doubt");
  assert.equal(doubt.verificationQuestion, "项目口令");
  assert.equal(doubt.verificationAnswer, "OpenAI");
  assert.match(formatQqRequestEntry(doubt), /可疑好友申请/);
  assert.doesNotMatch(formatQqRequestEntry(doubt, { brief: true }), /OpenAI|口令|998877/);

  const bounded = normalizeOneBotRequest({
    post_type: "request",
    request_type: "friend",
    flag: "x".repeat(20_000),
    user_id: "1234567890123456789012345",
    comment: "y".repeat(10_000)
  });
  assert.equal(bounded.flag.length, 512);
  assert.equal(bounded.comment.length, 500);
  assert.equal(bounded.userId, "");
});

test("QQ request store persists, deduplicates and updates requests", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qq-request-store-"));
  const filePath = join(dir, "requests.json");
  const store = createQqRequestStore({ filePath });
  await store.load();
  const payload = {
    post_type: "request",
    request_type: "group",
    sub_type: "add",
    flag: "same-flag",
    user_id: 123456,
    group_id: 998877,
    comment: "申请加入"
  };
  const first = await store.record(payload);
  const duplicate = await store.record({ ...payload, comment: "更新后的留言" });
  assert.equal(first.isNew, true);
  assert.equal(duplicate.isNew, false);
  assert.equal(store.list().length, 1);
  assert.match(formatQqRequestEntry(duplicate.entry), /入群申请/);
  assert.match(formatQqRequestEntry(duplicate.entry), /更新后的留言/);

  const updated = await store.update(first.entry.id, {
    status: "approved",
    handledBy: "owner",
    handledAt: "2026-07-13T08:01:00.000Z"
  });
  assert.equal(updated.status, "approved");
  assert.equal(store.list().length, 0);
  assert.equal(store.list({ status: "all" }).length, 1);

  const reloaded = createQqRequestStore({ filePath });
  await reloaded.load();
  assert.equal(reloaded.find(first.entry.id).status, "approved");
  const body = JSON.parse(await readFile(filePath, "utf8"));
  assert.equal(body.version, 2);
});

test("request decisions accept either order and English verbs", () => {
  assert.deepEqual(parseQqRequestDecision("同意 #b85c93e069 欢迎"), { approve: true, selector: "#b85c93e069", note: "欢迎" });
  assert.deepEqual(parseQqRequestDecision("拒绝"), { approve: false, selector: "最新", note: "" });
  assert.deepEqual(parseQqRequestDecision("reject 13a69c6c1c"), { approve: false, selector: "13a69c6c1c", note: "" });
  assert.deepEqual(parseQqRequestDecision("b85c93e069 reject spam"), { approve: false, selector: "b85c93e069", note: "spam" });
  assert.deepEqual(parseQqRequestDecision("#b85c93e069 通过"), { approve: true, selector: "#b85c93e069", note: "" });
  assert.deepEqual(parseQqRequestDecision("APPROVE latest"), { approve: true, selector: "latest", note: "" });
  assert.equal(parseQqRequestDecision("rejected"), null);
  assert.equal(parseQqRequestDecision("列表"), null);
  assert.equal(parseQqRequestDecision("someone 拒绝"), null);
});

test("only a definite unknown-request answer marks a request gone", () => {
  assert.equal(isQqRequestGoneFailure({ ok: false, error: "flag 不存在" }), true);
  assert.equal(isQqRequestGoneFailure({ ok: false, body: { message: "flag not found" } }), true);
  assert.equal(isQqRequestGoneFailure({ ok: false, error: "request_not_found" }), true);
  assert.equal(isQqRequestGoneFailure({ ok: false, error: "flag 不存在", ambiguous: true }), false);
  assert.equal(isQqRequestGoneFailure({ ok: false, error: "flag 不存在", timedOut: true }), false);
  assert.equal(isQqRequestGoneFailure({ ok: false, error: "request_target_mismatch" }), false);
  assert.equal(isQqRequestGoneFailure({ ok: false, error: "网络错误" }), false);
  assert.equal(isQqRequestGoneFailure({ ok: true, error: "flag 不存在" }), false);
});

test("an expired request leaves the pending list and says so", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qq-request-store-expired-"));
  const store = createQqRequestStore({ filePath: join(dir, "requests.json") });
  await store.load();
  const { entry } = await store.record({ post_type: "request", request_type: "group", sub_type: "invite", flag: "1787753613625995", user_id: 10001, group_id: 20002 });
  const updated = await store.update(entry.id, { status: "expired", handledAt: new Date().toISOString(), lastError: "flag 不存在" });
  assert.equal(updated.status, "expired");
  assert.equal(store.find(entry.id, { pendingOnly: true }), null);
  assert.equal(store.list({ status: "pending" }).length, 0);
  assert.match(formatQqRequestEntry(updated), /已失效/);
  const reloaded = createQqRequestStore({ filePath: join(dir, "requests.json") });
  await reloaded.load();
  assert.equal(reloaded.list({ status: "all" })[0].status, "expired");
});

test("a fresh application with a reused UID survives old webhook replays and reloads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qq-reapply-"));
  const filePath = join(dir, "requests.json");
  const store = createQqRequestStore({ filePath });
  const payload = { post_type: "request", request_type: "friend", user_id: 123456, flag: "u_friend", time: 1700000000 };
  const first = await store.record(payload);
  await store.update(first.entry.id, { status: "rejected", handledAt: new Date(1700000010000).toISOString() });
  assert.equal((await store.record(payload)).isNew, false);
  const second = await store.record({ ...payload, time: 1700000030, comment: "new" });
  assert.equal(second.isNew, true);
  assert.notEqual(first.entry.id, second.entry.id);
  assert.equal((await store.record({ ...payload, comment: "old" })).isNew, false);
  const reload = createQqRequestStore({ filePath });
  await reload.load();
  assert.equal(reload.list().length, 1);
  assert.equal(reload.find(first.entry.id).status, "rejected");
  assert.equal(reload.find(second.entry.id).comment, "new");
});
