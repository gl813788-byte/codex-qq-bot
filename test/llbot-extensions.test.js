import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import {
  apply,
  buildMiniAppShareRequest,
  createActions,
  defineAction,
  parseMiniAppShareResponse,
  resolveLocalFacePath
} from "../modules/llbot-extensions/index.js";
import { decodeProtobuf, encodeVarint, pbBytes, pbMessage, pbVarint } from "../modules/llbot-extensions/protobuf.js";

function fakeCtx(overrides = {}) {
  const effects = [];
  const ctx = {
    effects,
    onebot: { actionMap: new Map() },
    effect(callback) {
      effects.push(callback());
    },
    logger: () => ({ info() {} }),
    qqProtocol: { sendPB: async () => ({ pb: "" }) },
    ntMsgApi: { addCustomFace: async () => ({ retCode: 0, emojiId: "e1" }) },
    ntFriendApi: { getFriendRequests: async () => [], getFriends: async () => ({ friends: [] }) },
    ntUserApi: { getUinByUid: async () => 0 },
    ...overrides
  };
  return ctx;
}

test("protobuf helpers round-trip varints, strings and nested messages", () => {
  assert.deepEqual([...encodeVarint(300)], [0xac, 0x02]);
  const encoded = Buffer.concat([pbVarint(1, 150), pbBytes(2, "测试"), pbMessage(3, [pbVarint(1, 1)])]);
  const decoded = decodeProtobuf(encoded);
  assert.equal(decoded[1][0], 150n);
  assert.equal(decoded[2][0].toString("utf8"), "测试");
  assert.equal(decodeProtobuf(decoded[3][0])[1][0], 1n);
  assert.throws(() => decodeProtobuf(Buffer.from([0x0a, 0x05, 0x01])), /truncated/);
});

test("the Bilibili mini-app request carries the template and the card fields", () => {
  const request = buildMiniAppShareRequest({
    type: "bili",
    title: "标题\n换行",
    desc: "UP 某人",
    picUrl: "https://i0.hdslb.com/cover.jpg",
    jumpUrl: "https://www.bilibili.com/video/BV1xx411c7mD"
  }, 1_700_000_000_000);
  const top = decodeProtobuf(request);
  assert.equal(top[2][0].toString(), "V1_PC_MINISDK_99.99.99_1_APP_A");
  const body = decodeProtobuf(top[4][0]);
  assert.equal(body[2][0].toString(), "1109937557");
  assert.equal(body[3][0].toString(), "标题 换行");
  assert.equal(body[5][0], 1_700_000_000_000n);
  assert.equal(body[9][0].toString(), "https://i0.hdslb.com/cover.jpg");
  assert.equal(body[11][0].toString(), "https://www.bilibili.com/video/BV1xx411c7mD");
  assert.equal(body[15][0].toString(), "cfc5f7b05b44b5956502edaecf9d2240");
  assert.equal(body[17][0].toString(), "https://www.bilibili.com/video/BV1xx411c7mD", "webUrl defaults to jumpUrl");
  assert.equal(body[13][0], 3n);

  assert.throws(() => buildMiniAppShareRequest({ type: "unknown", title: "t", picUrl: "https://a/b", jumpUrl: "https://a/c" }), /unknown mini app type/);
  assert.throws(() => buildMiniAppShareRequest({ type: "bili", title: "t", picUrl: "javascript:alert(1)", jumpUrl: "https://a/c" }), /required/);
});

function shareResponse(code, card) {
  const content = pbMessage(4, [pbBytes(2, typeof card === "string" ? card : JSON.stringify(card))]);
  return Buffer.concat([pbVarint(2, code), pbBytes(3, ""), content]).toString("hex");
}

test("a signed card is converted to the sendable ark form", () => {
  const card = {
    appName: "com.tencent.miniapp_01",
    appView: "view_8C8E89B49BE609866298ADDFF2DBABA4",
    ver: "1.0.0.19",
    desc: "哔哩哔哩",
    prompt: "[QQ小程序]哔哩哔哩",
    metaData: { detail_1: { title: "哔哩哔哩", desc: "标题" } },
    config: { type: "normal", token: "signed-token", ctime: 1 }
  };
  const ark = parseMiniAppShareResponse(shareResponse(0, card));
  assert.deepEqual(ark, {
    ver: "1.0.0.19",
    prompt: "[QQ小程序]哔哩哔哩",
    config: card.config,
    app: "com.tencent.miniapp_01",
    view: card.appView,
    meta: card.metaData,
    miniappShareOrigin: 3,
    miniappOpenRefer: "10002"
  });
  assert.throws(() => parseMiniAppShareResponse(shareResponse(7, card)), /refused/);
  assert.throws(() => parseMiniAppShareResponse(shareResponse(0, { ...card, config: {} })), /unsigned/);
  assert.throws(() => parseMiniAppShareResponse(shareResponse(0, "not json")), /no mini app card/);
});

test("actions answer in OneBot response shape, with echo on WebSocket", async () => {
  const ok = defineAction("x", async (payload) => ({ got: payload.a }));
  assert.deepEqual(await ok.handle({ a: 1 }), { status: "ok", retcode: 0, data: { got: 1 }, message: "", wording: "" });
  assert.equal((await ok.websocketHandle({ a: 2 }, "e-1")).echo, "e-1");
  const failed = defineAction("y", async () => {
    throw new Error("boom");
  });
  const result = await failed.handle({});
  assert.equal(result.status, "failed");
  assert.equal(result.message, "boom");
});

test("the plugin adds only missing actions and removes its own on dispose", () => {
  const ctx = fakeCtx();
  const native = { actionName: "add_custom_face" };
  ctx.onebot.actionMap.set("add_custom_face", native);
  apply(ctx);
  assert.equal(ctx.onebot.actionMap.get("add_custom_face"), native, "LLBot's own action wins");
  assert.ok(ctx.onebot.actionMap.has("get_mini_app_ark"));
  assert.ok(ctx.onebot.actionMap.has("get_friend_requests"));
  ctx.effects[0]();
  assert.equal(ctx.onebot.actionMap.has("get_mini_app_ark"), false);
  assert.equal(ctx.onebot.actionMap.get("add_custom_face"), native);
});

test("the local login probe reads the current account, never a stale offline identity or private fields", async () => {
  const ctx = fakeCtx();
  const probe = createActions(ctx).find((action) => action.actionName === "get_remote_contact_status");
  ctx.qqProtocol.selfInfo = { online: false, uin: "12345", nick: "old" };
  assert.deepEqual((await probe.handle({})).data, { online: false });
  ctx.qqProtocol.selfInfo = { online: true, uin: 54321, nick: "new", uid: "private" };
  assert.deepEqual((await probe.handle({})).data, { online: true, user_id: "54321", nickname: "new" });
  ctx.qqProtocol.selfInfo.online = false;
  assert.deepEqual((await probe.handle({})).data, { online: false });
});

test("get_mini_app_ark signs through the protocol connection", async () => {
  const sent = [];
  const ctx = fakeCtx({
    qqProtocol: {
      sendPB: async (cmd, body) => {
        sent.push({ cmd, body });
        return { pb: shareResponse(0, { appName: "com.tencent.miniapp_01", appView: "v", ver: "1", prompt: "p", metaData: {}, config: { token: "t" } }) };
      }
    }
  });
  const action = createActions(ctx).find((item) => item.actionName === "get_mini_app_ark");
  const result = await action.handle({ type: "bili", title: "t", desc: "d", picUrl: "https://a/b.jpg", jumpUrl: "https://www.bilibili.com/video/BV1" });
  assert.equal(result.status, "ok");
  assert.equal(result.data.app, "com.tencent.miniapp_01");
  assert.equal(sent[0].cmd, "LightAppSvc.mini_app_share.AdaptShareInfo");
  assert.ok(Buffer.isBuffer(sent[0].body));
});

test("favorite stickers accept only existing local files", async () => {
  assert.throws(() => resolveLocalFacePath("relative.png"), /absolute/);
  assert.throws(() => resolveLocalFacePath("https://example.com/a.png"), /absolute/);
  assert.throws(() => resolveLocalFacePath(""), /required/);
  const dir = await mkdtemp(join(tmpdir(), "llbot-ext-"));
  try {
    const file = join(dir, "face.png");
    await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    assert.equal(resolveLocalFacePath(pathToFileURL(file).href), file);
    const added = [];
    const ctx = fakeCtx({ ntMsgApi: { addCustomFace: async (path) => (added.push(path), { retCode: 0, emojiId: "abc" }) } });
    const action = createActions(ctx).find((item) => item.actionName === "add_custom_face");
    const ok = await action.handle({ file: pathToFileURL(file).href });
    assert.deepEqual(ok.data, { emoji_id: "abc" });
    assert.deepEqual(added, [file]);
    const missing = await action.handle({ file: join(dir, "missing.png") });
    assert.equal(missing.status, "failed");
    const refusing = createActions(fakeCtx({ ntMsgApi: { addCustomFace: async () => ({ retCode: 5, errMsg: "full" }) } }))
      .find((item) => item.actionName === "add_custom_face");
    assert.equal((await refusing.handle({ file })).message, "full");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("friend requests list only incoming ones with the uid as flag", async () => {
  const ctx = fakeCtx({
    ntFriendApi: {
      getFriendRequests: async (count) => {
        assert.equal(count, 100);
        return [
          { friendUid: "u_in", isInitiator: false, state: 1, comment: "你好", source: "QQ群", timestamp: 1700000000 },
          { friendUid: "u_out", isInitiator: true, state: 1, comment: "", source: "", timestamp: 1 }
        ];
      }
    },
    ntUserApi: { getUinByUid: async (uid) => (uid === "u_in" ? 12345 : 0) }
  });
  const action = createActions(ctx).find((item) => item.actionName === "get_friend_requests");
  const result = await action.handle({ count: 500 });
  assert.deepEqual(result.data, [{ flag: "u_in", user_id: 12345, comment: "你好", source: "QQ群", state: 1, time: 1700000000 }]);
});

import { decodeJce, decodeUniResponse, encodeJce, encodeUniRequest, jceStruct } from "../modules/llbot-extensions/jce.js";
import {
  buildAddFriendRequest,
  buildAddFriendSettingRequest,
  parseAddFriendResponse,
  parseAddFriendSetting
} from "../modules/llbot-extensions/index.js";

function uniResponse(fields) {
  return encodeUniRequest("svc", "Resp", "R", fields).toString("hex");
}

test("JCE values round-trip by tag", () => {
  const encoded = encodeJce([0, 5, 300, 70000, 5_000_000_000n, "文本", Buffer.from([1, 2]), new Map([["k", "v"]]), ["a", 1], jceStruct([7, "x"]), null, -3]);
  const decoded = decodeJce(encoded);
  assert.equal(decoded[0], 0);
  assert.equal(decoded[1], 5);
  assert.equal(decoded[2], 300);
  assert.equal(decoded[3], 70000);
  assert.equal(decoded[4], 5_000_000_000n);
  assert.equal(decoded[5], "文本");
  assert.deepEqual([...decoded[6]], [1, 2]);
  assert.deepEqual(decoded[7], { k: "v" });
  assert.deepEqual(decoded[8], ["a", 1]);
  assert.deepEqual(decoded[9], { 0: 7, 1: "x" });
  assert.equal(decoded[10], undefined);
  assert.equal(decoded[11], -3);
  assert.throws(() => decodeJce(Buffer.from([0x26, 0x05, 0x41])), /truncated/);
});

test("legacy friend requests carry self, target, source and the comment", () => {
  const settingStruct = decodeUniResponse(buildAddFriendSettingRequest("3976210741", "123456"));
  assert.equal(settingStruct[0], 3976210741n);
  assert.equal(settingStruct[1], 123456);
  assert.equal(settingStruct[2], 3999);
  const packet = decodeJce(buildAddFriendSettingRequest("3976210741", "123456"));
  assert.equal(packet[5], "mqq.IMService.FriendListServiceServantObj");
  assert.equal(packet[6], "GetUserAddFriendSettingReq");

  const add = decodeUniResponse(buildAddFriendRequest("3976210741", "123456", { setting: 1, comment: "  你好呀  ", groupId: "100200" }));
  assert.equal(add[2], 1);
  assert.equal(add[5], Buffer.byteLength("你好呀"));
  assert.equal(add[6], "你好呀");
  assert.equal(add[10], 3004);
  assert.deepEqual([...add[14]], [0x08, 0xe8, 0x8e, 0x06]);
  const direct = decodeUniResponse(buildAddFriendRequest("3976210741", "123456", { setting: 0 }));
  assert.equal(direct[2], 0);
  assert.equal(direct[10], 3999);
  assert.equal(direct[14], undefined);
});

test("add-friend settings and results are read from the response struct", () => {
  assert.deepEqual(parseAddFriendSetting(uniResponse([1, 2, 3, ["问题一", ""]])), { setting: 3, questions: ["问题一"] });
  assert.throws(() => parseAddFriendSetting(uniResponse([1, 2])), /no add-friend setting/);
  assert.deepEqual(parseAddFriendResponse(uniResponse([0, 0, 0, 0, 0, 0, 0, 0, ""])), { code: 0, wording: "" });
  assert.deepEqual(parseAddFriendResponse(uniResponse([0, 0, 0, 0, 0, 0, 1, 0, "添加失败，请稍后再试"])), { code: 1, wording: "添加失败，请稍后再试" });
});

test("send_friend_request checks the setting first and reports QQ's answer", async () => {
  const sent = [];
  const answers = {
    "friendlist.getUserAddFriendSetting": [],
    "friendlist.addFriend": []
  };
  const ctx = fakeCtx({
    qqProtocol: {
      selfInfo: { uin: "3976210741" },
      sendPB: async (cmd, body) => {
        sent.push(cmd);
        return { pb: answers[cmd].shift() };
      }
    }
  });
  ctx.ntUserApi.getUinByUid = async () => 123456;
  ctx.ntFriendApi.getFriendRequests = async () => sent.length === 2 ? [{ friendUid: "u_target", state: 13 }] : [];
  const action = createActions(ctx).find((item) => item.actionName === "send_friend_request");

  answers["friendlist.getUserAddFriendSetting"].push(uniResponse([0, 0, 1]));
  answers["friendlist.addFriend"].push(uniResponse([0, 0, 0, 0, 0, 0, 0]));
  const ok = await action.handle({ user_id: "123456", message: "hi" });
  assert.deepEqual(ok.data, { status: "outgoing_pending", target_id: "123456", new_request: true, source: "direct", verification_mode: "验证信息后审核" });
  assert.equal((await action.handle({ user_id: "123456" })).message, "friend_request_in_progress");
  ctx.ntFriendApi.getFriendRequests = async () => [];

  answers["friendlist.getUserAddFriendSetting"].push(uniResponse([0, 0, 3, ["你是谁"]]));
  const question = await action.handle({ target_id: "123457" });
  assert.equal(question.status, "failed");
  assert.equal(question.message, "verification_answer_unsupported");
  assert.deepEqual(question.data.questions, ["你是谁"]);

  answers["friendlist.getUserAddFriendSetting"].push(uniResponse([0, 0, 99]));
  assert.equal((await action.handle({ user_id: "123457" })).message, "friend_requests_disabled");

  answers["friendlist.getUserAddFriendSetting"].push(uniResponse([0, 0, 0]));
  answers["friendlist.addFriend"].push(uniResponse([0, 0, 0, 0, 0, 0, 1, 0, "添加失败，请稍后再试"]));
  assert.match((await action.handle({ user_id: "123457" })).message, /拒绝了好友申请（1：添加失败/);

  assert.equal((await action.handle({ user_id: "3976210741" })).message, "cannot add yourself");
  assert.equal((await action.handle({ user_id: "abc" })).status, "failed");
  assert.deepEqual(sent, [
    "friendlist.getUserAddFriendSetting", "friendlist.addFriend",
    "friendlist.getUserAddFriendSetting",
    "friendlist.getUserAddFriendSetting",
    "friendlist.getUserAddFriendSetting", "friendlist.addFriend"
  ]);
});

import { __testing, buildGroupJoinInfoRequest, buildGroupJoinRequest, parseGroupMngResponse } from "../modules/llbot-extensions/index.js";

test("join requests carry group, own QQ and the message as big-endian fields", () => {
  const packet = decodeJce(buildGroupJoinRequest("3976210741", "1084253274", "你好"));
  assert.equal(packet[5], "KQQ.ProfileService.ProfileServantObj");
  assert.equal(packet[6], "GroupMngReq");
  const join = decodeUniResponse(buildGroupJoinRequest("3976210741", "1084253274", "你好"));
  assert.equal(join[0], 1);
  assert.equal(join[1], 3976210741n);
  const body = join[2];
  assert.equal(body.readUInt32BE(0), 1084253274);
  assert.equal(body.readUInt32BE(4), 3976210741);
  assert.equal(body[8], Buffer.byteLength("你好"));
  assert.equal(body.subarray(9).toString(), "你好");
  assert.equal(join[6], 3);
  const info = decodeUniResponse(buildGroupJoinInfoRequest("3976210741", "1084253274"));
  assert.equal(info[0], 0);
  assert.equal(info[2].readUInt32BE(0), 1084253274);
  assert.equal(info[8], 1);
  assert.equal(info[9], 1);
  assert.deepEqual(parseGroupMngResponse(uniResponse([1, -105, Buffer.alloc(0), "已在群中", 3, 2, null, null, null, "你从哪来"])), {
    reqtype: 1, result: -105, errorString: "已在群中", errorCode: 3, isInGroup: 2, question: "你从哪来"
  });
});

test("join_group_request reports membership, questions and QQ's answer", async () => {
  const sent = [];
  const replies = [];
  const groups = [{ groupCode: 111111 }];
  let joinedAfterRefresh = [];
  const ctx = fakeCtx({
    qqProtocol: {
      selfInfo: { uin: "3976210741" },
      sendPB: async (cmd, body) => {
        sent.push(decodeUniResponse(body)[0]);
        return { pb: replies.shift() };
      }
    },
    ntGroupApi: { getGroups: async (force) => (force ? [...groups, ...joinedAfterRefresh] : groups) }
  });
  const run = (payload) => __testing.joinGroupRequest(ctx, payload, { confirmDelayMs: 0 });

  assert.deepEqual(await run({ group_id: "111111" }), { status: "already_member", target_id: "111111" });
  assert.equal(sent.length, 0);

  replies.push(uniResponse([0, 0, Buffer.alloc(0), "", 0, 0, null, null, null, "暗号？"]));
  await assert.rejects(run({ group_id: "222222" }), (error) => error.message === "verification_required" && error.details.question === "暗号？");

  replies.push(uniResponse([0, 0]), uniResponse([1, 0]));
  assert.equal((await run({ group_id: "222222", message: "hi" })).status, "pending_approval");
  replies.push(uniResponse([0, 0]), uniResponse([1, 0]));
  joinedAfterRefresh = [{ groupCode: 333333 }];
  assert.equal((await run({ group_id: "333333", answer: "暗号" })).status, "joined");
  joinedAfterRefresh = [];
  replies.push(uniResponse([0, 0]), uniResponse([1, 7, Buffer.alloc(0), "群已满", 12]));
  await assert.rejects(run({ group_id: "444444", message: "hi" }), /拒绝了加群申请（7\/12：群已满）/);
  await assert.rejects(run({ group_id: "abc" }), /group number/);
  assert.deepEqual(sent, [0, 0, 1, 0, 1, 0, 1]);
});

test("inspection never submits and a real group source reaches both friend commands", async () => {
  const packets = [];
  const ctx = fakeCtx({
    qqProtocol: {
      selfInfo: { uin: "100001" },
      async sendPB(cmd, packet) {
        packets.push([cmd, decodeUniResponse(packet)]);
        return { pb: cmd === "friendlist.addFriend" ? uniResponse([0, 0, 0, 0, 0, 0, 0]) : uniResponse([0, 0, 1]) };
      }
    },
    ntGroupApi: { getGroupMemberByUin: async () => ({ uid: "u_match", uin: 120001 }) }
  });
  const payload = { user_id: "120001", group_id: "100200", message: "test" };
  const check = createActions(ctx).find((action) => action.actionName === "inspect_friend_request");
  assert.equal((await check.handle(payload)).data.source, "group");
  assert.equal(packets.length, 1);
  assert.equal(packets[0][1][2], 3004);
  ctx.ntFriendApi.getFriendRequests = async () => packets.length === 3
    ? [{ friendUid: "u_match", state: 0, isInitiator: true }] : [];
  const result = await __testing.runFriendRequest(ctx, payload, { delayMs: 0 });
  assert.equal(result.status, "outgoing_pending");
  assert.equal(packets[1][1][2], 3004);
  assert.equal(packets[2][1][10], 3004);
  assert.ok(packets[2][1][14]);
  assert.equal((await check.handle({ ...payload, user_id: "130001" })).data.source, "direct");
  assert.equal(packets[3][1][2], 3999);
});

test("one write at most, including concurrent calls, transport failures and empty receipts", async () => {
  for (const [i, response] of [uniResponse([0, 0, 0, 0, 0, 0, 0]), "", null].entries()) {
    let writes = 0;
    const ctx = fakeCtx({
      qqProtocol: {
        selfInfo: { uin: "100002" },
        async sendPB(cmd) {
          if (cmd === "friendlist.getUserAddFriendSetting") return { pb: uniResponse([0, 0, 1]) };
          writes++;
          if (response === null) throw new Error("timeout");
          return { pb: response };
        }
      }
    });
    ctx.ntUserApi.getUinByUid = async () => 991199;
    ctx.ntFriendApi.getFriendRequests = async () => [{ friendUid: "u_other", state: 13 }];
    const send = () => __testing.runFriendRequest(ctx, { user_id: 210001 + i }, { delayMs: 0 });
    const first = send();
    await assert.rejects(send(), /in_progress/);
    await assert.rejects(first, /unconfirmed/);
    await assert.rejects(send(), /in_progress/);
    assert.equal(writes, 1);
  }
});

test("existing requests and friends never trigger a fresh submission", async () => {
  const ctx = fakeCtx();
  ctx.qqProtocol.selfInfo = { uin: "100003" };
  ctx.qqProtocol.sendPB = async () => assert.fail("must not write");
  ctx.ntUserApi.getUinByUid = async () => 310001;
  const payload = { user_id: "310001" };
  for (const [state, status] of [[1, "incoming_pending"], [0, "outgoing_pending"], [13, "outgoing_pending"]]) {
    ctx.ntFriendApi.getFriendRequests = async () => [{ friendUid: "u_match", state }];
    const result = await __testing.runFriendRequest(ctx, payload);
    assert.equal(result.status, status);
    assert.equal(result.new_request, undefined);
  }
  ctx.ntFriendApi.getFriends = async () => ({ friends: [{ uin: 310001 }] });
  assert.equal((await __testing.runFriendRequest(ctx, payload)).status, "already_friend");
});

test("MeAgreeAnyone is actionable only until listed, and only a privileged add uses that decision", async () => {
  const approvals = [];
  const friends = [{ uid: "u_already", uin: 432123 }];
  const people = { u_peer: 432122, u_already: 432123, u_other: 432124 };
  const ctx = fakeCtx({
    qqProtocol: { selfInfo: { uin: "110022" }, sendPB: async () => assert.fail("must not send legacy request") },
    ntUserApi: { getUinByUid: async (uid) => people[uid] },
    ntFriendApi: {
      getFriends: async (refresh) => { assert.equal(refresh, true); return { friends }; },
      getFriendRequests: async () => [
        { state: 9, friendUid: "u_peer", isInitiator: false, timestamp: 100 },
        { state: 9, friendUid: "u_already", isInitiator: false, timestamp: 120 },
        { state: 9, friendUid: "u_other", isInitiator: true, timestamp: 150 }
      ],
      approvalFriendRequest: async (uid, accept) => {
        approvals.push([uid, accept]);
        friends.push({ uid, uin: people[uid] });
        return { errorCode: 0 };
      }
    }
  });
  const actions = createActions(ctx);
  const invoke = (name, payload) => actions.find((a) => a.actionName === name).handle(payload);
  const pending = await invoke("get_friend_requests", { pending_only: true });
  assert.deepEqual(pending.data.map((p) => [p.user_id,p.state,p.can_add_back]), [[432122,9,true]]);
  const payload = { user_id: "432122", allow_add_back: true };
  assert.equal((await invoke("inspect_friend_request", payload)).data.status, "add_back_available");
  assert.equal((await invoke("send_friend_request", { user_id: "432122" })).data.status, "add_back_available");
  assert.equal(approvals.length, 0);
  assert.equal((await invoke("send_friend_request", payload)).data.added_back, true);
  assert.deepEqual(approvals, [["u_peer", true]]);
  assert.deepEqual((await invoke("get_friend_requests", { pending_only: true })).data, []);
  assert.equal((await invoke("inspect_friend_request", payload)).data.status, "already_friend");
});

test("an unconfirmed add-back never falls through to friendlist.addFriend", async () => {
  let approvals = 0;
  const ctx = fakeCtx();
  ctx.qqProtocol = { selfInfo: { uin: "332211" }, sendPB: async () => assert.fail("unexpected submission") };
  ctx.ntUserApi.getUinByUid = async () => 211233;
  ctx.ntFriendApi.getFriendRequests = async () => [{ state: 9, friendUid: "u_peer", isInitiator: false }];
  ctx.ntFriendApi.approvalFriendRequest = async () => { approvals++; return { errorCode: 0 }; };
  await assert.rejects(__testing.runFriendRequest(ctx, { user_id: "211233", allow_add_back: true }, { delayMs: 0 }), /unconfirmed/);
  assert.equal(approvals, 1);
});
