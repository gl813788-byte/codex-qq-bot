// Codex Remote Contact extensions for LuckyLilliaBot.
//
// Adds OneBot 11 actions that LLBot's own OneBot plugin lacks but the Hub
// uses (with NapCat-compatible names and payloads), built on LLBot's NTQQ
// protocol services:
//   get_remote_contact_status  live login state and identity without a profile lookup
//   get_mini_app_ark       signed Bilibili/Weibo mini-app cards
//   add_custom_face        add a local picture to the account's favorites
//   get_friend_requests    pending ordinary friend requests (incoming)
//   inspect_friend_request read-only status and verification settings
//   send_friend_request    experimental: QQ's legacy friendlist.addFriend
//                          request; reported honestly when QQ refuses it
//   join_group_request     experimental: QQ's legacy GroupMngReq join request
// Actions LLBot already has are never replaced. Everything runs inside LLBot;
// nothing is exposed beyond its existing OneBot listeners.

import { isAbsolute } from "node:path";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ALLOW_ANYONE, confirmFriendRequest, friendState, groupSource, latestFriendRequests, listed, readFriends } from "./friend-requests.js";
import { decodeUniResponse, encodeUniRequest } from "./jce.js";
import { decodeProtobuf, pbBytes, pbMessage, pbVarint } from "./protobuf.js";

export const name = "codex-remote-contact";
export const inject = ["onebot", "qqProtocol", "ntMsgApi", "ntFriendApi", "ntUserApi", "ntGroupApi"];

const MINI_APP_SDK_ID = "V1_PC_MINISDK_99.99.99_1_APP_A";
const MINI_APP_SHARE_CMD = "LightAppSvc.mini_app_share.AdaptShareInfo";
// Public share templates of the official mini apps (appid, version, icon).
export const MINI_APP_TEMPLATES = Object.freeze({
  bili: Object.freeze({
    appId: "1109937557",
    versionId: "cfc5f7b05b44b5956502edaecf9d2240",
    iconUrl: "https://miniapp.gtimg.cn/public/appicon/51f90239b78a2e4994c11215f4c4ba15_200.jpg"
  }),
  weibo: Object.freeze({
    appId: "1109224783",
    versionId: "e482a3cc4e574d9b772e96ba6eec9ba2",
    iconUrl: "https://miniapp.gtimg.cn/public/appicon/35bbb44dc68e65194cfacfb206b8f1f7_200.jpg"
  })
});
const MAX_FACE_BYTES = 20 * 1024 * 1024;

export function apply(ctx) {
  const logger = typeof ctx.logger === "function" ? ctx.logger(name) : console;
  const actions = createActions(ctx);
  ctx.effect(() => {
    const added = [];
    for (const action of actions) {
      if (ctx.onebot.actionMap.has(action.actionName)) continue;
      ctx.onebot.actionMap.set(action.actionName, action);
      added.push(action.actionName);
    }
    logger.info?.(`已注册 OneBot 扩展动作: ${added.join(", ") || "无（均已由 LLBot 提供）"}`);
    return () => {
      for (const action of actions) {
        if (ctx.onebot.actionMap.get(action.actionName) === action) ctx.onebot.actionMap.delete(action.actionName);
      }
    };
  });
}

export function createActions(ctx) {
  return [
    // LLBot's get_login_info refreshes the nickname over the network and
    // may return a cached UIN after disconnect. Read one protocol snapshot.
    defineAction("get_remote_contact_status", () => {
      const self = ctx.qqProtocol.selfInfo;
      if (self?.online !== true) return { online: false };
      return { online: true, user_id: qqId(self.uin), nickname: text(self.nick, 80) };
    }),
    defineAction("get_mini_app_ark", (payload) => getMiniAppArk(ctx, payload)),
    defineAction("add_custom_face", (payload) => addCustomFace(ctx, payload)),
    defineAction("get_friend_requests", (payload) => getFriendRequests(ctx, payload)),
    defineAction("inspect_friend_request", (payload) => runFriendRequest(ctx, payload, { inspect: true })),
    defineAction("send_friend_request", (payload) => runFriendRequest(ctx, payload)),
    defineAction("join_group_request", (payload) => joinGroupRequest(ctx, payload))
  ];
}

// The object shape LLBot's OneBot HTTP/WebSocket handlers call.
export function defineAction(actionName, handler) {
  const run = async (payload) => {
    try {
      return okResponse(await handler(payload && typeof payload === "object" ? payload : {}));
    } catch (error) {
      return failedResponse(error);
    }
  };
  return {
    actionName,
    handle: (payload) => run(payload),
    websocketHandle: async (payload, echo) => ({ ...(await run(payload)), echo })
  };
}

function okResponse(data) {
  return { status: "ok", retcode: 0, data: data ?? null, message: "", wording: "" };
}

function failedResponse(error) {
  const message = String(error?.message || error || "failed").slice(0, 300);
  const data = error?.details && typeof error.details === "object" ? error.details : null;
  return { status: "failed", retcode: Number.isInteger(error?.retcode) ? error.retcode : 200, data, message, wording: message };
}

function actionError(message, retcode = 200) {
  const error = new Error(message);
  error.retcode = retcode;
  return error;
}

function text(value, max) {
  return String(value ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, max);
}

function httpUrl(value) {
  const url = String(value ?? "").trim();
  return /^https?:\/\/[^\s]+$/i.test(url) ? url.slice(0, 2_000) : "";
}

export function buildMiniAppShareRequest(payload = {}, now = Date.now()) {
  const template = MINI_APP_TEMPLATES[String(payload.type || "").toLowerCase()] || null;
  const appId = text(payload.appId, 32) || template?.appId || "";
  const versionId = text(payload.versionId, 64) || template?.versionId || "";
  const iconUrl = httpUrl(payload.iconUrl) || template?.iconUrl || "";
  const title = text(payload.title, 120);
  const desc = text(payload.desc, 240);
  const picUrl = httpUrl(payload.picUrl);
  const jumpUrl = httpUrl(payload.jumpUrl);
  const webUrl = httpUrl(payload.webUrl) || jumpUrl;
  if (!appId || !versionId) throw actionError("unknown mini app type; use type bili or weibo", 1400);
  if (!title || !picUrl || !jumpUrl) throw actionError("title, picUrl and jumpUrl are required", 1400);
  return Buffer.concat([
    pbBytes(2, text(payload.sdkId, 64) || MINI_APP_SDK_ID),
    pbMessage(4, [
      pbMessage(1, [pbBytes(2, Buffer.alloc(0))]),
      pbBytes(2, appId),
      pbBytes(3, title),
      pbBytes(4, desc),
      pbVarint(5, now),
      pbVarint(6, Number(payload.scene ?? 1)),
      pbVarint(7, Number(payload.templateType ?? 1)),
      pbVarint(8, Number(payload.businessType ?? 0)),
      pbBytes(9, picUrl),
      pbBytes(10, ""),
      pbBytes(11, jumpUrl),
      pbBytes(12, iconUrl),
      pbVarint(13, Number(payload.verType ?? 3)),
      pbVarint(14, Number(payload.shareType ?? 0)),
      pbBytes(15, versionId),
      pbVarint(16, Number(payload.withShareTicket ?? 0)),
      pbBytes(17, webUrl),
      pbBytes(18, Buffer.alloc(0)),
      pbMessage(19, [pbBytes(1, ""), pbBytes(2, "")]),
      pbBytes(20, "")
    ])
  ]);
}

// The signed card QQ returns, in the form a `json` message segment sends.
export function parseMiniAppShareResponse(hex) {
  const top = decodeProtobuf(Buffer.from(String(hex || ""), "hex"));
  const code = top[2]?.[0] ?? 0n;
  if (code !== 0n) throw actionError(`QQ refused the mini app card (${code}): ${top[3]?.[0]?.toString("utf8") || ""}`.trim());
  const content = top[4]?.[0] ? decodeProtobuf(top[4][0]) : {};
  const raw = content[2]?.[0]?.toString("utf8") || "";
  let card;
  try {
    card = JSON.parse(raw);
  } catch {
    throw actionError("QQ returned no mini app card");
  }
  if (!card?.config?.token || !card?.appName) throw actionError("QQ returned an unsigned mini app card");
  return {
    ver: card.ver,
    prompt: card.prompt,
    config: card.config,
    app: card.appName,
    view: card.appView,
    meta: card.metaData,
    miniappShareOrigin: 3,
    miniappOpenRefer: "10002"
  };
}

async function getMiniAppArk(ctx, payload) {
  const request = buildMiniAppShareRequest(payload);
  const result = await ctx.qqProtocol.sendPB(MINI_APP_SHARE_CMD, request);
  const card = parseMiniAppShareResponse(result?.pb);
  return String(payload.rawArkData) === "true" ? { ...card, appName: card.app, appView: card.view, metaData: card.meta } : card;
}

export function resolveLocalFacePath(file) {
  const value = String(file ?? "").trim();
  if (!value) throw actionError("file is required", 1400);
  let path = value;
  if (/^file:\/\//i.test(value)) {
    try {
      path = fileURLToPath(value);
    } catch {
      throw actionError("file must be a local path or file:// URI", 1400);
    }
  }
  if (!isAbsolute(path)) throw actionError("file must be an absolute local path or file:// URI", 1400);
  return path;
}

async function addCustomFace(ctx, payload) {
  const path = resolveLocalFacePath(payload.file);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw actionError("file does not exist", 1404);
  if (info.size <= 0 || info.size > MAX_FACE_BYTES) throw actionError("file size is not allowed for a sticker", 1400);
  const result = await ctx.ntMsgApi.addCustomFace(path);
  if (Number(result?.retCode ?? -1) !== 0) throw actionError(result?.errMsg || `addCustomFace failed (${result?.retCode})`);
  return { emoji_id: String(result.emojiId || "") };
}

async function getFriendRequests(ctx, payload) {
  const count = Math.max(1, Math.min(100, Number(payload.count) || 50));
  const requests = await ctx.ntFriendApi.getFriendRequests(count);
  const incoming = latestFriendRequests(requests, payload.flag)
    .filter((item) => !item.isInitiator && (!payload.pending_only || item.state === 1 || item.state === ALLOW_ANYONE));
  const friends = payload.pending_only && incoming.some((item) => item.state === ALLOW_ANYONE)
    ? await readFriends(ctx) : null;
  const out = [];
  for (const item of incoming) {
    const userId = await ctx.ntUserApi.getUinByUid(item.friendUid).catch(() => 0);
    const addBack = friends && item.state === ALLOW_ANYONE;
    if (addBack && listed(friends, String(userId), item.friendUid)) continue;
    out.push({
      ...(addBack ? { can_add_back: true } : {}),
      flag: String(item.friendUid),
      user_id: Number(userId) || 0,
      comment: String(item.comment || ""),
      source: String(item.source || ""),
      state: Number(item.state ?? 0),
      time: Number(item.timestamp || 0)
    });
  }
  return out;
}

const FRIEND_SERVANT = "mqq.IMService.FriendListServiceServantObj";
const FRIEND_SOURCE_ID = 3999;
const FRIEND_GROUP_SOURCE_ID = 3004;

export function friendVerificationMode(setting) {
  return ({
    0: "无需验证",
    1: "验证信息后审核",
    2: "正确答案",
    3: "回答问题后审核",
    4: "验证信息后审核",
    99: "禁止添加"
  })[setting] || `未知验证方式 ${setting}`;
}

function qqId(value) {
  const id = String(value ?? "").trim();
  return /^[1-9]\d{4,12}$/.test(id) ? id : "";
}

export function buildAddFriendSettingRequest(selfUin, targetUin, groupId = "") {
  return encodeUniRequest(FRIEND_SERVANT, "GetUserAddFriendSettingReq", "FS", [
    BigInt(selfUin), BigInt(targetUin), qqId(groupId) ? FRIEND_GROUP_SOURCE_ID : FRIEND_SOURCE_ID, 0, null, 1
  ]);
}

export function parseAddFriendSetting(hex) {
  const response = decodeUniResponse(Buffer.from(String(hex || ""), "hex"));
  const setting = response[2];
  if (!Number.isInteger(setting)) throw actionError("QQ returned no add-friend setting");
  const questions = (Array.isArray(response[3]) ? response[3] : [])
    .map((item) => String(item ?? "").trim().slice(0, 100))
    .filter(Boolean)
    .slice(0, 5);
  return { setting, questions };
}

export function buildAddFriendRequest(selfUin, targetUin, { setting, comment = "", groupId = "" } = {}) {
  const text = String(comment || "").trim().slice(0, 50);
  const group = qqId(groupId);
  return encodeUniRequest(FRIEND_SERVANT, "AddFriendReq", "AF", [
    BigInt(selfUin),
    BigInt(targetUin),
    setting ? 1 : 0,
    1,
    0,
    Buffer.byteLength(text),
    text,
    0,
    1,
    null,
    group ? FRIEND_GROUP_SOURCE_ID : FRIEND_SOURCE_ID,
    11,
    null,
    null,
    group ? Buffer.concat([pbVarint(1, BigInt(group))]) : null,
    0,
    null,
    null,
    0
  ]);
}

export function parseAddFriendResponse(hex) {
  const response = decodeUniResponse(Buffer.from(String(hex || ""), "hex"));
  const code = Number.isInteger(response[6]) ? response[6] : -1;
  const wording = String(response[8] ?? response[7] ?? "").trim().slice(0, 200);
  return { code, wording };
}

// Keep concurrent tool calls and immediate retries from issuing a second
// write while the first receipt is missing. Inspection always stays read-only.
const friendWrites = new Map();

async function runFriendRequest(ctx, payload, { inspect = false, delayMs } = {}) {
  const targetId = qqId(payload.user_id ?? payload.target_id);
  if (!targetId) throw actionError("user_id must be a QQ number", 1400);
  const selfUin = qqId(ctx.qqProtocol?.selfInfo?.uin);
  if (!selfUin) throw actionError("not logged in");
  if (targetId === selfUin) throw actionError("cannot add yourself", 1400);
  const key = selfUin + ":" + targetId;
  for (const [peer, until] of friendWrites) if (until <= Date.now()) friendWrites.delete(peer);
  if (!inspect && friendWrites.has(key)) throw actionError("friend_request_in_progress");
  if (!inspect) friendWrites.set(key, Infinity);
  let attempted = false;
  try {
    const source = await groupSource(ctx, qqId(payload.group_id), targetId);
    const { status, uid } = await friendState(ctx, targetId, source?.uid);
    // For MeAgreeAnyone QQ already has a record. Choose the same native
    // decision as set_friend_add_request, never a second outgoing request.
    if (status === "add_back_available" && !inspect && payload.allow_add_back === true) {
      if (qqId(ctx.qqProtocol.selfInfo.uin) !== selfUin) throw actionError("account_changed");
      attempted = true;
      await ctx.ntFriendApi.approvalFriendRequest(uid, true).catch(() => null);
      const confirmed = await confirmFriendRequest(ctx, targetId, uid, delayMs);
      if (confirmed !== "already_friend") throw actionError("friend_request_unconfirmed");
      return { status: confirmed, target_id: targetId, added_back: true };
    }
    if (status !== "none") return { status, target_id: targetId };
    const settingResult = await ctx.qqProtocol.sendPB("friendlist.getUserAddFriendSetting",
      buildAddFriendSettingRequest(selfUin, targetId, source?.groupId), 5000);
    const { setting, questions } = parseAddFriendSetting(settingResult?.pb);
    const info = { target_id: targetId, verification_mode: friendVerificationMode(setting), source: source ? "group" : "direct" };
    if (inspect) return { ...info, status: "ready", verification_setting: setting, questions };
    if (setting === 99) throw Object.assign(actionError("friend_requests_disabled"), { details: info });
    if (setting === 2 || setting === 3) {
      throw Object.assign(actionError("verification_answer_unsupported"), { details: { ...info, questions } });
    }
    if (![0, 1, 4].includes(setting)) throw actionError("unsupported_verification_" + setting);
    const request = buildAddFriendRequest(selfUin, targetId, {
      setting, comment: payload.message ?? payload.comment, groupId: source?.groupId
    });
    if (qqId(ctx.qqProtocol.selfInfo.uin) !== selfUin) throw actionError("account_changed");
    attempted = true;
    let response;
    try {
      const sent = await ctx.qqProtocol.sendPB("friendlist.addFriend", request, 6000);
      response = parseAddFriendResponse(sent?.pb);
    } catch {
      // A late or malformed response cannot justify a second write.
    }
    if (response && response.code !== 0 && response.code !== -1) {
      const { code, wording } = response;
      throw Object.assign(actionError(`QQ 拒绝了好友申请（${code}${wording ? `：${wording}` : ""}）`), {
        details: { ...info, native_code: code }
      });
    }
    const outcome = await confirmFriendRequest(ctx, targetId, source?.uid, delayMs);
    if (outcome === "unconfirmed") {
      throw Object.assign(actionError("friend_request_unconfirmed"), {
        details: { ...info, native_code: response?.code ?? null, status: outcome }
      });
    }
    return { ...info, status: outcome, new_request: true };
  } finally {
    if (!inspect) {
      if (attempted) friendWrites.set(key, Date.now() + 60_000);
      else friendWrites.delete(key);
    }
  }
}

const PROFILE_SERVANT = "KQQ.ProfileService.ProfileServantObj";
const GROUP_MNG_CMD = "ProfileService.GroupMngReq";

function uint32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(Number(value) >>> 0);
  return bytes;
}

// GroupMngReq (JCE tags 0..16). reqtype 0 reads a group's join settings,
// reqtype 1 applies to join: vecBody = group code, own QQ, message length,
// message (big-endian uint32s), sent from source 3 like a group search.
export function buildGroupJoinInfoRequest(selfUin, groupId) {
  return encodeUniRequest(PROFILE_SERVANT, "GroupMngReq", "GroupMngReq", [
    0, BigInt(selfUin), uint32(groupId), null, "", null, 0, null, 1, 1
  ]);
}

export function buildGroupJoinRequest(selfUin, groupId, message = "") {
  const text = Buffer.from(String(message || "").trim(), "utf8").subarray(0, 255);
  const body = Buffer.concat([uint32(groupId), uint32(selfUin), Buffer.from([text.length]), text]);
  return encodeUniRequest(PROFILE_SERVANT, "GroupMngReq", "GroupMngReq", [
    1, BigInt(selfUin), body, null, "", null, 3, 0, null, null, null, "", null, null, ""
  ]);
}

export function parseGroupMngResponse(hex) {
  const response = decodeUniResponse(Buffer.from(String(hex || ""), "hex"));
  return {
    reqtype: Number(response[0] ?? -1),
    result: Number(response[1] ?? -1),
    errorString: String(response[3] ?? "").trim().slice(0, 200),
    errorCode: Number(response[4] ?? 0),
    isInGroup: Number(response[5] ?? 0),
    question: String(response[9] ?? "").trim().slice(0, 200)
  };
}

const JOIN_CONFIRM_DELAY_MS = 2_000;

async function isGroupMember(ctx, groupId, forceUpdate = false) {
  const groups = await ctx.ntGroupApi.getGroups(forceUpdate).catch(() => []);
  return (Array.isArray(groups) ? groups : []).some((group) => String(group?.groupCode ?? group?.group_id ?? "") === groupId);
}

// Answers in the NapCat social bridge's /join-group shape: data { status }
// with already_member / joined / pending_approval, or an error message such
// as verification_required (with the group's question).
async function joinGroupRequest(ctx, payload, { confirmDelayMs = JOIN_CONFIRM_DELAY_MS } = {}) {
  const groupId = qqId(payload.group_id ?? payload.target_id);
  if (!groupId) throw actionError("group_id must be a group number", 1400);
  const selfUin = qqId(ctx.qqProtocol?.selfInfo?.uin);
  if (!selfUin) throw actionError("not logged in");
  if (await isGroupMember(ctx, groupId)) return { status: "already_member", target_id: groupId };
  const message = String(payload.answer || payload.message || "").trim();
  const info = await ctx.qqProtocol.sendPB(GROUP_MNG_CMD, buildGroupJoinInfoRequest(selfUin, groupId))
    .then((result) => parseGroupMngResponse(result?.pb))
    .catch(() => null);
  if (info?.question && !message) {
    throw Object.assign(actionError("verification_required"), { details: { question: info.question } });
  }
  const sent = await ctx.qqProtocol.sendPB(GROUP_MNG_CMD, buildGroupJoinRequest(selfUin, groupId, message));
  const response = parseGroupMngResponse(sent?.pb);
  if (response.result === 14 || response.result === 15) {
    throw Object.assign(actionError("verification_required"), { details: { question: response.question || info?.question || "" } });
  }
  if (response.result !== 0) {
    const detail = [response.result, response.errorCode || null].filter((item) => item !== null).join("/");
    throw Object.assign(actionError(`QQ 拒绝了加群申请（${detail}${response.errorString ? `：${response.errorString}` : ""}）`), {
      details: { native_code: response.result, native_message: response.errorString }
    });
  }
  if (confirmDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, confirmDelayMs));
  const joined = await isGroupMember(ctx, groupId, true);
  return { status: joined ? "joined" : "pending_approval", target_id: groupId, native_api: GROUP_MNG_CMD };
}

export const __testing = { joinGroupRequest, runFriendRequest };
