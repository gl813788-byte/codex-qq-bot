// Pending ordinary friend requests from the protocol side's list
// (`getFriendRequests`), shaped like OneBot `request` events for the request
// store. FriendReqType 1 is PeerInitiator. Decision parameters are not states.
export const PENDING_QQ_FRIEND_REQUEST_STATE = 1;

export function selectPendingQqFriendRequests(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => !item?.isInitiator && (Number(item?.state) === PENDING_QQ_FRIEND_REQUEST_STATE ||
      (item?.state === 9 && item.can_add_back === true)))
    .filter((item) => String(item?.flag || "").trim() && /^[1-9]\d{4,19}$/.test(String(item?.user_id ?? "")))
    .slice(0, 50)
    .sort((a, b) => Number(a.time || 0) - Number(b.time || 0))
    .map((item) => ({
      post_type: "request",
      request_type: "friend",
      sub_type: item.state === 9 ? "add_back" : "add",
      flag: String(item.flag).trim().slice(0, 200),
      user_id: String(item.user_id),
      comment: String(item.comment || "").slice(0, 300),
      source: String(item.source || "").slice(0, 80),
      time: Number(item.time) || undefined
    }));
}

// Keep slash command recognition and dispatch in sync. Native agent calls
// use the same handlers with their existing, separate access checks.
export function friendCommandKey(command) {
  if (/^加好友(?:\s|$)/u.test(command)) return "activeFriendAdd";
  if (/^(?:申请|好友申请|群申请)(?:\s|$)/u.test(command)) return "requests";
  return "";
}

export function parseFriendCommand(command) {
  const inspect = String(command).match(/^加好友\s+查询\s+([1-9]\d{4,12})$/u);
  if (inspect) return { inspect: true, targetId: inspect[1] };
  const match = String(command).match(/^加好友\s+([1-9]\d{4,12})(?:\s+([\s\S]*))?$/u);
  if (!match) return null;
  const rest = (match[2] || "").trim();
  const answer = rest.match(/(?:^|\s)答案[=＝](\S[^\n]*)$/u);
  return {
    inspect: false,
    targetId: match[1],
    message: rest.slice(0, answer?.index ?? rest.length).trim().slice(0, 120),
    answer: (answer?.[1] || "").trim().slice(0, 120)
  };
}

export async function readFriendship(callQqPlatform, targetId) {
  if (!targetId) return null;
  const friends = await callQqPlatform("getFriendList", { no_cache: true }).catch(() => null);
  if (!friends?.ok || !Array.isArray(friends.body?.data)) return null;
  return friends.body.data.some((item) => String(item?.user_id) === targetId);
}

export function friendOutcome(result, { targetId, inspect }) {
  const data = result.body || {};
  const fail = (reply) => ({ ok: false, reply });
  const status = data.status;
  if (result.ok && status === "already_friend") {
    return { ok: true, friendStatus: "friend", reply: targetId + " 已在 QQ 好友列表中。" };
  }
  if (result.ok && status === "outgoing_pending") {
    return {
      ok: true, friendStatus: data.new_request && !inspect ? "requested" : "pending",
      reply: "QQ 显示向 " + targetId + " 的申请正在等待处理，无法确认对方已收到。" +
        (data.new_request && !inspect ? "" : "本次没有再发。")
    };
  }
  if (result.ok && status === "add_back_available") {
    return { ok: inspect, reply: "QQ 有对方免验证添加我的记录，我这边还没加回。可以请有权限的人用 /申请 列表 查看并同意，无需重发。" };
  }
  if (result.ok && status === "incoming_pending") {
    return { ok: inspect, reply: "对方已向我发来申请，请有权限的人用 /申请 列表 查看。本次没有反向申请。" };
  }
  if (result.unavailable) return fail("当前 QQ 协议端或扩展不支持这项好友操作。");
  if (inspect) {
    return result.ok && status === "ready"
      ? { ok: true, reply: "未确认好友关系或待处理申请。验证方式为" + (data.verification_mode || "未知") + "。本次只查询，未发送申请。" }
      : fail("暂时查不到好友申请状态。本次只查询，未发送申请。");
  }
  const error = data.error || result.error;
  if (data.native_code === 1) {
    return fail("QQ 拒绝了好友申请（错误码 1，添加失败），没有发出。请勿反复尝试。可以请对方点我的 QQ 名片加我，再用 /申请 列表 查看。");
  }
  if (error === "friend_requests_disabled") return fail("对方设置了不允许任何人加好友。");
  if (error === "verification_answer_unsupported") return fail("对方设置了验证问题，当前 QQ 协议端无法提交答案。请在 QQ 客户端操作，未发送申请。");
  if (error === "verification_required") {
    const questions = Array.isArray(data.questions) ? data.questions.join("、") : "";
    return fail("对方需要回答验证问题" + (questions ? "（" + questions + "）" : "") + "。知道答案再用“答案=...”提交。");
  }
  if (result.ok || result.ambiguous || result.timedOut ||
      ["friend_request_unconfirmed", "friend_request_in_progress"].includes(error)) {
    return fail("未能确认好友申请是否发出，请勿重发。可用 /加好友 查询 " + targetId + " 回查。");
  }
  if (Number.isInteger(data.native_code)) return fail("QQ 拒绝了好友申请（错误码 " + data.native_code + "），未发送。");
  return fail("好友申请失败，无法确认 QQ 端的状态。请先查询，避免重复提交。");
}

// A successful OneBot decision alone is insufficient. The native action can
// also fail setting a remark *after* accepting the friend. Read back only.
export async function confirmFriendDecision(callQqPlatform, entry, approve, result, delayMs = 650) {
  if (entry.requestType !== "friend" || result.backend !== "llbot") return result;
  for (const delay of [0, delayMs]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (approve && await readFriendship(callQqPlatform, entry.userId)) {
      return { ...result, ok: true, friendshipConfirmed: true, actionUnclear: !result.ok };
    }
    if (!approve) {
      const history = await callQqPlatform("getFriendRequests", { flag: entry.flag, count: 50 }).catch(() => null);
      const rows = history?.ok && Array.isArray(history.body?.data) ? history.body.data : [];
      const latest = rows.filter((item) => item.flag === entry.flag && String(item.user_id) === entry.userId)
        .sort((a, b) => b.time - a.time)[0];
      // MeRefused, not PeerRefused or a missing row.
      if (latest?.state === 7 && latest.time >= (entry.eventTime || 0)) return { ...result, ok: true };
    }
  }
  if (!result.ok) return result;
  return { ...result, ok: false, ambiguous: true, error: "request_action_unconfirmed" };
}

// Approval (or adding back in another client) may leave state 9 intact.
// Never infer a rejection just because a row disappeared from a limited page.
export async function reconcileFriendRequests(store, callQqPlatform) {
  const pending = store.list({ status: "pending", limit: 200 })
    .filter((entry) => entry.requestType === "friend" && entry.userId);
  if (!pending.length) return;
  const result = await callQqPlatform("getFriendList", { no_cache: true }).catch(() => null);
  if (!result?.ok || !Array.isArray(result.body?.data)) return;
  const friends = new Set(result.body.data.map((friend) => String(friend.user_id)));
  for (const entry of pending) {
    if (!friends.has(entry.userId)) continue;
    await store.update(entry.id, {
      status: "approved", handledAt: new Date().toISOString(), handledBy: "qq:friend-list", lastError: ""
    });
  }
}
