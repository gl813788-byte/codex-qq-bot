import assert from "node:assert/strict";
import test from "node:test";

import { createQqPlatformClient } from "../src/infrastructure/qq-platform/qq-platform-client.js";
import {
  QQ_PLATFORM_BACKENDS,
  detectQqPlatformBackendId,
  normalizeQqPlatformBackendId
} from "../src/infrastructure/qq-platform/qq-platform-backends.js";
import { QQ_PLATFORM_OPERATION_IDS } from "../src/infrastructure/qq-platform/qq-platform-operations.js";

function recorder(responses = {}) {
  const calls = [];
  const postAction = async (action, payload, options) => {
    calls.push({ action, payload, options });
    const response = typeof responses[action] === "function" ? responses[action](payload) : responses[action];
    if (response instanceof Error) throw response;
    return response || { ok: true, status: 200, body: { status: "ok", data: null }, endpoint: action };
  };
  return { calls, postAction };
}

test("every backend maps every operation id", () => {
  for (const backend of Object.values(QQ_PLATFORM_BACKENDS)) {
    for (const id of QQ_PLATFORM_OPERATION_IDS) {
      assert.ok(Object.hasOwn(backend.routes, id), `${backend.id} lacks ${id}`);
    }
    for (const id of Object.keys(backend.routes)) {
      assert.ok(QQ_PLATFORM_OPERATION_IDS.includes(id), `${backend.id} maps unknown ${id}`);
    }
  }
});

test("backend ids normalize and detect from get_version_info", () => {
  assert.equal(normalizeQqPlatformBackendId("NapCat"), "napcat");
  assert.equal(normalizeQqPlatformBackendId("LuckyLilliaBot"), "llbot");
  assert.equal(normalizeQqPlatformBackendId("LLOneBot"), "llbot");
  assert.equal(normalizeQqPlatformBackendId("onebot-11"), "onebot11");
  assert.equal(normalizeQqPlatformBackendId("snowluma"), "");
  assert.equal(detectQqPlatformBackendId({ app_name: "NapCat.Onebot" }), "napcat");
  assert.equal(detectQqPlatformBackendId({ app_name: "LLOneBot" }), "llbot");
  assert.equal(detectQqPlatformBackendId({ app_name: "Lagrange.OneBot" }), "onebot11");
  assert.equal(detectQqPlatformBackendId({}), "");
});

test("an unknown configured backend is refused", () => {
  assert.throws(() => createQqPlatformClient({ backend: "snowluma", postAction: async () => ({}) }), /Unknown QQ platform backend/);
});

test("operations translate to the backend's action and keep the OneBot result shape", async () => {
  const { calls, postAction } = recorder({
    send_group_msg: { ok: true, status: 200, body: { status: "ok", data: { message_id: 7 } }, endpoint: "send_group_msg" }
  });
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  const result = await client.call("sendGroupMessage", { group_id: 1, message: [] }, { timeoutMs: 9000 });
  assert.equal(result.ok, true);
  assert.equal(result.body.data.message_id, 7);
  assert.equal(result.operation, "sendGroupMessage");
  assert.equal(result.backend, "llbot");
  assert.deepEqual(calls, [{ action: "send_group_msg", payload: { group_id: 1, message: [] }, options: { timeoutMs: 9000 } }]);
});

test("unknown operation ids are programming errors", async () => {
  const client = createQqPlatformClient({ backend: "napcat", postAction: async () => ({}) });
  await assert.rejects(client.call("send_group_msg", {}), /Unknown QQ platform operation/);
  assert.throws(() => client.supports("nope"), /Unknown QQ platform operation/);
});

test("unsupported operations answer without a request", async () => {
  const { calls, postAction } = recorder();
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  assert.equal(client.supports("setCustomFaceDescription"), false);
  assert.equal(client.supports("listPendingRequests"), false);
  const result = await client.call("setCustomFaceDescription", { desc: "x" });
  assert.equal(result.ok, false);
  assert.equal(result.unsupported, true);
  assert.match(result.error, /LuckyLilliaBot/);
  assert.equal(calls.length, 0);
});

test("LLBot gets mini-app cards, favorite stickers and friend requests from the project plugin", async () => {
  const { calls, postAction } = recorder();
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  for (const id of ["getMiniAppArk", "addCustomFace", "getFriendRequests", "addFriend", "joinGroup"]) assert.equal(client.supports(id), true, id);
  await client.call("getMiniAppArk", { type: "bili", title: "t" });
  await client.call("addCustomFace", { file: "/tmp/a.png" });
  await client.call("getFriendRequests", { count: 5 });
  assert.deepEqual(calls.map((call) => call.action), ["get_mini_app_ark", "add_custom_face", "get_friend_requests"]);
  assert.equal(createQqPlatformClient({ backend: "napcat", postAction }).supports("getFriendRequests"), false);
});

test("a protocol side without the action reports it as unsupported", async () => {
  const { postAction } = recorder({
    get_mini_app_ark: { ok: false, status: 404, body: { status: "failed", retcode: 404, message: "get_mini_app_ark API 不存在" }, error: "get_mini_app_ark API 不存在" },
    add_custom_face: { ok: false, status: 200, body: { status: "failed", retcode: 1404 }, error: "missing" },
    get_friend_requests: { ok: false, status: 200, body: { status: "failed", retcode: 200 }, error: "busy" }
  });
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  assert.equal((await client.call("getMiniAppArk", {})).unsupported, true);
  assert.equal((await client.call("addCustomFace", {})).unsupported, true);
  assert.equal((await client.call("getFriendRequests", {})).unsupported, undefined);
});

test("LLBot shares contacts as native contact segments", async () => {
  const { calls, postAction } = recorder();
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  const person = await client.call("shareContact", { user_id: "12345" });
  const group = await client.call("shareContact", { group_id: "67890" });
  assert.deepEqual(person.body.data.segment, { type: "contact", data: { type: "qq", id: "12345" } });
  assert.deepEqual(group.body.data.segment, { type: "contact", data: { type: "group", id: "67890" } });
  assert.equal(calls.length, 0);
});

test("NapCat shares contacts through ark signing", async () => {
  const ark = JSON.stringify({ app: "com.tencent.contact.lua" });
  const { calls, postAction } = recorder({
    ArkSharePeer: { ok: true, status: 200, body: { status: "ok", data: { arkJson: ark } } },
    ArkShareGroup: { ok: true, status: 200, body: { status: "ok", data: "not json" } }
  });
  const client = createQqPlatformClient({ backend: "napcat", postAction });
  const person = await client.call("shareContact", { user_id: "12345" });
  assert.deepEqual(person.body.data.segment, { type: "json", data: { data: ark } });
  const group = await client.call("shareContact", { group_id: "67890" });
  assert.equal(group.ok, false);
  assert.deepEqual(calls.map((call) => [call.action, call.payload]), [
    ["ArkSharePeer", { user_id: "12345" }],
    ["ArkShareGroup", { group_id: "67890" }]
  ]);
});

test("poke falls back from send_poke to the older split actions", async () => {
  const { calls, postAction } = recorder({
    send_poke: new Error("socket hang up"),
    group_poke: { ok: true, status: 200, body: { status: "ok" } }
  });
  const client = createQqPlatformClient({ backend: "napcat", postAction });
  const result = await client.call("poke", { group_id: "100", user_id: "200" });
  assert.equal(result.ok, true);
  assert.equal(result.attempts.length, 2);
  assert.deepEqual(calls.map((call) => call.action), ["send_poke", "group_poke"]);
  assert.deepEqual(calls[1].payload, { group_id: "100", user_id: "200", target_id: "200" });

  const privateCalls = recorder({ send_poke: { ok: false, status: 200, body: { status: "failed" }, error: "no" } });
  const privateClient = createQqPlatformClient({ backend: "llbot", postAction: privateCalls.postAction });
  const failed = await privateClient.call("poke", { user_id: "200" });
  assert.equal(failed.ok, true);
  assert.deepEqual(privateCalls.calls.map((call) => [call.action, call.payload]), [
    ["send_poke", { user_id: "200", target_id: "200" }],
    ["friend_poke", { user_id: "200", target_id: "200" }]
  ]);
});

test("a thrown write is not retried on another route", async () => {
  const { calls, postAction } = recorder({ fetch_custom_face_detail: new Error("timeout") });
  const client = createQqPlatformClient({ backend: "napcat", postAction });
  // fetchCustomFaces is a read, so it moves on.
  const faces = await client.call("fetchCustomFaces", { count: 5 });
  assert.equal(faces.ok, true);
  assert.deepEqual(calls.map((call) => call.action), ["fetch_custom_face_detail", "fetch_custom_face"]);
});

test("request decisions pick the native action per request kind", async () => {
  const { calls, postAction } = recorder();
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  await client.call("handleRequest", { request_type: "friend", sub_type: "add", flag: "f1", approve: true, note: "hi" });
  await client.call("handleRequest", { request_type: "friend", sub_type: "doubt", flag: "f2", approve: true });
  await client.call("handleRequest", { request_type: "group", sub_type: "invite", flag: "g1", approve: false, note: "no" });
  assert.deepEqual(calls.map((call) => [call.action, call.payload]), [
    ["set_friend_add_request", { flag: "f1", approve: true, remark: "hi" }],
    ["set_doubt_friends_add_request", { flag: "f2", approve: true }],
    ["set_group_add_request", { flag: "g1", sub_type: "invite", approve: false, reason: "no" }]
  ]);

  const plain = createQqPlatformClient({ backend: "onebot11", postAction });
  const doubt = await plain.call("handleRequest", { request_type: "friend", sub_type: "doubt", flag: "f3", approve: true });
  assert.equal(doubt.unsupported, true);
});

test("NapCat request decisions use the bridge and fall back only when its route is missing", async () => {
  const bridgeCalls = [];
  const bridge = (result) => ({
    configured: true,
    request: async (endpoint, payload) => {
      bridgeCalls.push({ endpoint, payload });
      return result;
    }
  });
  const params = { request_type: "friend", sub_type: "add", flag: "f1", approve: true, note: "" };

  const missing = recorder();
  const fallback = createQqPlatformClient({ backend: "napcat", postAction: missing.postAction, socialBridge: bridge({ ok: false, unavailable: true }) });
  const viaOneBot = await fallback.call("handleRequest", params);
  assert.equal(viaOneBot.ok, true);
  assert.deepEqual(missing.calls.map((call) => call.action), ["set_friend_add_request"]);

  const ambiguous = recorder();
  const timedOut = createQqPlatformClient({ backend: "napcat", postAction: ambiguous.postAction, socialBridge: bridge({ ok: false, ambiguous: true, timedOut: true }) });
  const result = await timedOut.call("handleRequest", params);
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(ambiguous.calls.length, 0);
  assert.equal(bridgeCalls[1].endpoint, "handle-request");
  assert.deepEqual(bridgeCalls[1].payload, params);
});

test("bridge-only operations follow the bridge configuration", () => {
  const withBridge = createQqPlatformClient({ backend: "napcat", postAction: async () => ({}), socialBridge: { configured: true, request: async () => ({}) } });
  const withoutBridge = createQqPlatformClient({ backend: "napcat", postAction: async () => ({}), socialBridge: { configured: false, request: async () => ({}) } });
  assert.equal(withBridge.supports("addFriend"), true);
  assert.equal(withoutBridge.supports("addFriend"), false);
  assert.equal(withoutBridge.supports("handleRequest"), true);
  assert.ok(withoutBridge.describe().unsupported.includes("joinGroup"));
});

test("NapCat credentials gain the standard csrf_token field", async () => {
  const { postAction } = recorder({
    get_credentials: { ok: true, status: 200, body: { status: "ok", data: { cookies: "uin=o1", token: 42 } } }
  });
  const client = createQqPlatformClient({ backend: "napcat", postAction });
  const result = await client.call("getCredentials", { domain: "qzone.qq.com" });
  assert.equal(result.body.data.csrf_token, 42);
});

test("LLBot history passes its camelCase order flag", async () => {
  const { calls, postAction } = recorder();
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  await client.call("getGroupHistory", { group_id: 1, message_seq: "0", count: 20, reverse_order: false });
  assert.equal(calls[0].action, "get_group_msg_history");
  assert.equal(calls[0].payload.reverseOrder, false);
  assert.equal(calls[0].payload.message_seq, "0");
});

test("auto mode detects the protocol side once and retries after a back-off", async () => {
  let clock = 1_000;
  let versionCalls = 0;
  let versionResponse = new Error("ECONNREFUSED");
  const calls = [];
  const postAction = async (action, payload) => {
    calls.push(action);
    if (action === "get_version_info") {
      versionCalls += 1;
      if (versionResponse instanceof Error) throw versionResponse;
      return versionResponse;
    }
    return { ok: true, status: 200, body: { status: "ok" } };
  };
  const client = createQqPlatformClient({ backend: "auto", postAction, now: () => clock });
  assert.equal(client.backendId, "onebot11");
  const early = await client.call("shareContact", { user_id: "1" });
  assert.equal(early.unsupported, true);
  assert.equal(versionCalls, 1);
  await client.call("getLoginInfo");
  assert.equal(versionCalls, 1, "no detection inside the back-off");

  clock += 31_000;
  versionResponse = { ok: true, status: 200, body: { status: "ok", data: { app_name: "LLOneBot", app_version: "9.0.11" } } };
  const contact = await client.call("shareContact", { user_id: "1" });
  assert.equal(contact.ok, true);
  assert.equal(client.backendId, "llbot");
  await client.call("getLoginInfo");
  assert.equal(versionCalls, 2);
  assert.deepEqual(client.describe(), {
    configured: "auto",
    active: "llbot",
    label: "LuckyLilliaBot",
    detected: true,
    appName: "LLOneBot",
    appVersion: "9.0.11",
    lastDetectionError: null,
    socialBridge: false,
    unsupported: client.describe().unsupported
  });
  assert.ok(client.describe().unsupported.includes("setCustomFaceDescription"));
});

test("a configured backend never probes the protocol side", async () => {
  const { calls, postAction } = recorder();
  const client = createQqPlatformClient({ backend: "napcat", postAction });
  await client.call("getLoginInfo");
  assert.deepEqual(calls.map((call) => call.action), ["get_login_info"]);
  assert.equal(client.describe().detected, null);
});

test("LLBot friend requests come back in the social bridge's result shape", async () => {
  const { calls, postAction } = recorder({
    send_friend_request: (payload) => payload.user_id === "1001"
      ? { ok: true, status: 200, body: { status: "ok", retcode: 0, data: { target_id: "1001", status: "outgoing_pending", verification_mode: "验证信息后审核" } } }
      : payload.user_id === "1002"
        ? { ok: false, status: 200, body: { status: "failed", retcode: 200, message: "verification_required", data: { questions: ["你是谁"] } }, error: "verification_required" }
        : { ok: false, status: 404, body: { status: "failed", retcode: 404, message: "send_friend_request API 不存在" }, error: "missing" }
  });
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  assert.equal(client.supports("addFriend"), true);
  const sent = await client.call("addFriend", { target_id: "1001", message: "hi", answer: "" });
  assert.equal(sent.ok, true);
  assert.equal(sent.body.status, "outgoing_pending");
  assert.deepEqual(calls[0].payload, { user_id: "1001", message: "hi", answer: "" });
  const question = await client.call("addFriend", { target_id: "1002" });
  assert.equal(question.body.error, "verification_required");
  assert.deepEqual(question.body.questions, ["你是谁"]);
  const missing = await client.call("addFriend", { target_id: "1003" });
  assert.equal(missing.unavailable, true);
});

test("LLBot join requests map the Hub payload and keep the bridge result shape", async () => {
  const { calls, postAction } = recorder({
    join_group_request: { ok: true, status: 200, body: { status: "ok", retcode: 0, data: { status: "pending_approval", target_id: "100200" } } }
  });
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  const result = await client.call("joinGroup", { target_id: "100200", message: "你好", answer: "你好" });
  assert.equal(result.body.status, "pending_approval");
  assert.deepEqual(calls[0], { action: "join_group_request", payload: { group_id: "100200", message: "你好", answer: "你好" }, options: {} });
});

test("friend operations preserve the group, inspect without writing and require a matching receipt", async () => {
  const { calls, postAction } = recorder({
    inspect_friend_request: { ok: true, body: { status: "ok", retcode: 0, data: { status: "ready", target_id: "123456" } } },
    send_friend_request: ({ user_id }) => ({ ok: true, body: user_id === "123456" ? {} :
      { status: "ok", retcode: 0, data: { target_id: "999999", status: "outgoing_pending" } } })
  });
  const client = createQqPlatformClient({ backend: "llbot", postAction });
  const params = { target_id: "123456", group_id: "223456" };
  assert.equal((await client.call("inspectFriend", params)).ok, true);
  assert.equal((await client.call("addFriend", { ...params, allow_add_back: true })).ok, false);
  assert.equal(calls[1].payload.allow_add_back, true);
  assert.equal((await client.call("addFriend", { target_id: "123457" })).ambiguous, true);
  assert.deepEqual(calls.map((item) => item.action), ["inspect_friend_request", "send_friend_request", "send_friend_request"]);
  assert.equal(calls[0].payload.group_id, "223456");
  assert.equal(calls[1].payload.group_id, "223456");
});
