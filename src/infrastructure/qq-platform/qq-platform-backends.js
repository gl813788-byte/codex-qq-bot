// Backends of the internal QQ platform API (see qq-platform-operations.js).
//
// A backend maps operation ids to routes. A route is one of:
//   { action, payload?, response? }   a OneBot HTTP action on the protocol side
//   { bridge, payload?, response? }   a route of the optional social bridge
//   { local }                         answered by the Hub without a request
//   { resolve }                       picks { action, payload } from the params
// An array of routes is tried in order: the next route runs after a failed
// OneBot route or an unavailable bridge route. An ambiguous bridge result
// (timeout, broken connection) stops the chain so a write is never sent twice.
// `false` marks an operation the backend cannot do; callers get a clear
// "unsupported" result instead of a protocol error.
//
// To support a new protocol side: copy the closest backend, change only the
// routes that differ, add it to QQ_PLATFORM_BACKENDS and to detection below.

import { QQ_PLATFORM_OPERATIONS } from "./qq-platform-operations.js";

function standardRoutes() {
  const routes = {};
  for (const [id, operation] of Object.entries(QQ_PLATFORM_OPERATIONS)) {
    routes[id] = operation.action ? { action: operation.action } : false;
  }
  return routes;
}

// Returning null means this backend cannot decide that kind of request.
function standardRequestDecision(params = {}) {
  if (params.request_type === "friend" && params.sub_type === "doubt") return null;
  if (params.request_type === "friend") {
    return {
      action: "set_friend_add_request",
      payload: { flag: params.flag, approve: Boolean(params.approve), remark: params.approve ? String(params.note || "") : "" }
    };
  }
  return {
    action: "set_group_add_request",
    payload: {
      flag: params.flag,
      sub_type: params.sub_type,
      approve: Boolean(params.approve),
      reason: params.approve ? "" : String(params.note || "")
    }
  };
}

function requestDecisionWithDoubt(params = {}) {
  if (params.request_type === "friend" && params.sub_type === "doubt") {
    return { action: "set_doubt_friends_add_request", payload: { flag: params.flag, approve: true } };
  }
  return standardRequestDecision(params);
}

function pokeTarget(params = {}) {
  const userId = String(params.user_id ?? params.target_id ?? "").trim();
  const groupId = String(params.group_id ?? "").trim();
  return { userId, groupId };
}

// send_poke takes both shapes; the older group_poke/friend_poke split is the
// fallback for builds that lack it. A second poke is harmless, so a failed
// request moves on to the fallback.
function pokeRoutes() {
  return [
    {
      action: "send_poke",
      continueOnError: true,
      payload: (params) => {
        const { userId, groupId } = pokeTarget(params);
        return groupId ? { group_id: groupId, user_id: userId, target_id: userId } : { user_id: userId, target_id: userId };
      }
    },
    {
      continueOnError: true,
      resolve: (params) => {
        const { userId, groupId } = pokeTarget(params);
        return groupId
          ? { action: "group_poke", payload: { group_id: groupId, user_id: userId, target_id: userId } }
          : { action: "friend_poke", payload: { user_id: userId, target_id: userId } };
      }
    }
  ];
}

export function extractArkJsonText(data) {
  const inner = data && typeof data === "object" ? data.arkJson || data.ark || data.data || data : data;
  const value = typeof inner === "string" ? inner : inner && typeof inner === "object" ? JSON.stringify(inner) : "";
  const text = String(value || "").trim();
  return text.startsWith("{") ? text.slice(0, 20_000) : "";
}

function arkSegmentResponse(result) {
  const json = result?.ok ? extractArkJsonText(result.body?.data) : "";
  if (!json) return { ...result, ok: false, error: result?.error || "QQ 没有返回名片。" };
  return { ...result, body: { ...result.body, data: { segment: { type: "json", data: { data: json } } } } };
}

// LLBot plugin answers in OneBot shape; the Hub reads add-friend results in
// the NapCat social bridge's shape ({ status, verification_mode, error }).
function bridgeShapedResponse(result) {
  const data = result?.body?.data && typeof result.body.data === "object" ? result.body.data : {};
  const body = result?.ok
    ? { ...data, ok: true }
    : { ...data, ok: false, error: String(result?.body?.message || result?.error || "native_request_failed") };
  return { ...result, body, unavailable: Boolean(result?.unsupported) };
}

function friendTarget(params) {
  return { user_id: params.target_id ?? params.user_id, ...(params.group_id ? { group_id: params.group_id } : {}) };
}

// An HTTP 200 (possibly with a missing body) is insufficient for a write.
function friendResponse(result, params, inspect = false) {
  const response = bridgeShapedResponse(result);
  if (!result.ok) return response;
  const body = response.body;
  if (result.body?.status === "ok" && result.body.retcode === 0 &&
      String(body.target_id) === String(friendTarget(params).user_id) &&
      (["already_friend", "incoming_pending", "outgoing_pending", "add_back_available"].includes(body.status) || (inspect && body.status === "ready"))) return response;
  return { ...response, ok: false, ambiguous: true, body: { ok: false, error: "friend_request_unconfirmed" } };
}

function contactTarget(params = {}) {
  const groupId = String(params.group_id ?? "").trim();
  const userId = String(params.user_id ?? "").trim();
  return { groupId, userId };
}

const onebot11 = Object.freeze({
  id: "onebot11",
  label: "OneBot 11",
  description: "Any OneBot 11 HTTP implementation; only standard actions.",
  routes: Object.freeze({
    ...standardRoutes(),
    handleRequest: { resolve: standardRequestDecision }
  })
});

const napcat = Object.freeze({
  id: "napcat",
  label: "NapCat",
  description: "NapCatQQ OneBot 11 plus its extensions and the optional social bridge.",
  routes: Object.freeze({
    ...onebot11.routes,
    setAccountProfile: { action: "set_qq_profile" },
    setAccountAvatar: { action: "set_qq_avatar" },
    getCredentials: {
      action: "get_credentials",
      // NapCat names the bkn `token`; the contract uses OneBot's `csrf_token`.
      response: (result) => {
        const data = result?.body?.data;
        if (!data || typeof data !== "object" || data.csrf_token != null || data.token == null) return result;
        return { ...result, body: { ...result.body, data: { ...data, csrf_token: data.token } } };
      }
    },
    poke: pokeRoutes(),
    shareContact: {
      resolve: (params) => {
        const { groupId, userId } = contactTarget(params);
        return groupId ? { action: "ArkShareGroup", payload: { group_id: groupId } } : { action: "ArkSharePeer", payload: { user_id: userId } };
      },
      response: arkSegmentResponse
    },
    getMiniAppArk: { action: "get_mini_app_ark" },
    getDoubtFriendRequests: { action: "get_doubt_friends_add_request" },
    handleRequest: [
      { bridge: "handle-request" },
      { resolve: requestDecisionWithDoubt }
    ],
    listPendingRequests: { bridge: "pending-requests" },
    inspectFriend: { bridge: "inspect-friend" },
    addFriend: { bridge: "add-friend" },
    joinGroup: { bridge: "join-group" },
    fetchCustomFaces: [{ action: "fetch_custom_face_detail" }, { action: "fetch_custom_face" }],
    addCustomFace: { action: "add_custom_face" },
    setCustomFaceDescription: { action: "set_custom_face_desc" }
  })
});

const llbot = Object.freeze({
  id: "llbot",
  label: "LuckyLilliaBot",
  description: "LuckyLilliaBot (LLBot, formerly LLOneBot) OneBot 11 plugin plus modules/llbot-extensions.",
  routes: Object.freeze({
    ...onebot11.routes,
    setAccountProfile: { action: "set_qq_profile" },
    setAccountAvatar: { action: "set_qq_avatar" },
    getGroupHistory: { action: "get_group_msg_history", payload: (params) => ({ ...params, reverseOrder: Boolean(params.reverse_order) }) },
    getFriendHistory: { action: "get_friend_msg_history", payload: (params) => ({ ...params, reverseOrder: Boolean(params.reverse_order) }) },
    poke: pokeRoutes(),
    // LLBot sends a native `contact` segment, so no ark signing is needed.
    shareContact: {
      local: (params) => {
        const { groupId, userId } = contactTarget(params);
        return { segment: groupId ? { type: "contact", data: { type: "group", id: groupId } } : { type: "contact", data: { type: "qq", id: userId } } };
      }
    },
    getDoubtFriendRequests: { action: "get_doubt_friends_add_request" },
    handleRequest: { resolve: requestDecisionWithDoubt },
    fetchCustomFaces: { action: "fetch_custom_face" },
    // Added by this project's LLBot plugin (modules/llbot-extensions); without
    // it LLBot answers 404 and the client reports them as unsupported.
    getLoginStatus: { action: "get_remote_contact_status" },
    getMiniAppArk: { action: "get_mini_app_ark" },
    addCustomFace: { action: "add_custom_face" },
    getFriendRequests: { action: "get_friend_requests" },
    inspectFriend: {
      action: "inspect_friend_request", payload: friendTarget,
      response: (result, params) => friendResponse(result, params, true)
    },
    addFriend: {
      action: "send_friend_request",
      payload: (params) => ({
        ...friendTarget(params), message: params.message ?? "", answer: params.answer ?? "",
        ...(params.allow_add_back === true ? { allow_add_back: true } : {})
      }),
      response: friendResponse
    },
    // Experimental: QQ's legacy join request (GroupMngReq).
    joinGroup: {
      action: "join_group_request",
      payload: (params) => ({ group_id: params.target_id ?? params.group_id, message: params.message ?? "", answer: params.answer ?? "" }),
      response: bridgeShapedResponse
    }
  })
});

export const QQ_PLATFORM_BACKENDS = Object.freeze({ onebot11, napcat, llbot });

export const QQ_PLATFORM_BACKEND_IDS = Object.freeze(Object.keys(QQ_PLATFORM_BACKENDS));

export function getQqPlatformBackend(id) {
  return QQ_PLATFORM_BACKENDS[normalizeQqPlatformBackendId(id)] || null;
}

export function normalizeQqPlatformBackendId(value) {
  const id = String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!id) return "";
  if (["napcat", "napcatqq", "napcatonebot"].includes(id)) return "napcat";
  if (["llbot", "llonebot", "luckylillia", "luckylilliabot", "lucky"].includes(id)) return "llbot";
  if (["onebot11", "onebot", "ob11", "standard"].includes(id)) return "onebot11";
  return "";
}

// Picks a backend from get_version_info's data. Unknown names fall back to
// the plain OneBot 11 backend, which uses only standard actions.
export function detectQqPlatformBackendId(versionInfo = {}) {
  const name = String(versionInfo?.app_name || versionInfo?.appName || "").toLowerCase();
  if (!name) return "";
  if (/napcat/.test(name)) return "napcat";
  if (/llonebot|lucky\s*lillia|llbot/.test(name)) return "llbot";
  return "onebot11";
}

// CODEX_REMOTE_CONTACT_QQ_PLATFORM: "auto" (default, detect from
// get_version_info) or one backend id. Unknown values fall back to "auto".
export function parseQqPlatformBackendSetting(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.toLowerCase() === "auto") return "auto";
  return normalizeQqPlatformBackendId(raw) || "auto";
}
